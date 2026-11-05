// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The worker that owns the iroh endpoint.
 *
 * It loads the wasm, binds one endpoint, waits for a relay to answer (in a
 * browser iroh is relay-only, so an endpoint without one is unreachable),
 * then answers the main thread's requests (`./protocol.ts`) and hands every
 * connection over as a `MessagePort` of its own. Per connection it runs a
 * read loop (bytes to the port, as they arrive) and applies the port's
 * writes in order, answering each once QUIC took it.
 *
 * Reads are credited: the worker stops reading QUIC once `readWindow` bytes
 * are with the main thread unacknowledged (`consumed`), so a page that is
 * slow to take them leaves the rest to QUIC's flow control, i.e. the peer.
 */
import init, { Endpoint, enableLogging, type Connection } from './wasm/iroh_web.js'
import type { Bound, FromWorker, Reply, Request, ToWorker, Wired } from './protocol.js'

// Fetch and compile the module as soon as the worker starts, while the main
// thread is still sending `bind`.
const loaded = init()

let endpoint: Endpoint | undefined
let readWindow = 8 * 1024 * 1024

const send = (reply: Reply, transfer: Transferable[] = []) => postMessage(reply, { transfer })

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A connection's port: its bytes out, its writes in. */
function wire(connection: Connection): Wired {
    const { port1: here, port2: there } = new MessageChannel()
    const post = (data: FromWorker, transfer: Transferable[] = []) => here.postMessage(data, { transfer })
    let open = true

    const end = (error?: string) => {
        if (!open) return
        open = false
        credit?.()
        post(error === undefined ? { end: true } : { end: true, error })
        here.close()
        void connection.close().finally(() => connection.free())
    }

    // Reads: as they arrive, while the main thread has room. Each chunk is
    // a fresh copy out of wasm memory, so its buffer can be transferred.
    let unacknowledged = 0
    let credit: (() => void) | null = null
    void (async () => {
        try {
            for (;;) {
                while (open && unacknowledged >= readWindow) await new Promise<void>((resolve) => (credit = resolve))
                if (!open) return
                const bytes = await connection.read()
                if (!open) return
                if (!bytes) return end()
                unacknowledged += bytes.length
                post({ data: bytes }, [bytes.buffer])
            }
        } catch (error) {
            end(message(error))
        }
    })()

    // Writes: one after another, in the order posted.
    let writing: Promise<void> = Promise.resolve()
    here.onmessage = (event: MessageEvent<ToWorker>) => {
        const data = event.data
        if ('close' in data) return end()
        if ('consumed' in data) {
            unacknowledged -= data.consumed
            const wake = credit
            credit = null
            return wake?.()
        }
        writing = writing.then(
            () =>
                connection.write(data.write).then(
                    () => void (open && post({ written: data.seq })),
                    (error: unknown) => void (open && post({ failed: data.seq, error: message(error) })),
                ),
        )
    }

    return { remote: connection.remote(), channel: connection.channel(), port: there }
}

/** Every incoming connection, handed over, until the endpoint closes. */
async function acceptLoop(endpoint: Endpoint) {
    for (;;) {
        const connection = await endpoint.accept()
        if (!connection) return
        const wired = wire(connection)
        send({ event: 'incoming', ...wired }, [wired.port])
    }
}

async function handle(request: Request): Promise<[unknown, Transferable[]]> {
    if (request.op === 'bind') {
        await loaded
        if (endpoint) throw new Error('This worker already has an endpoint')
        if (request.log) enableLogging(request.log)
        readWindow = request.readWindow
        const started = performance.now()
        const bound = await Endpoint.bind(request.secret ?? null, request.relay ?? null, request.publish, request.connectTimeout)
        // A relay that never answers would leave the endpoint unreachable
        // and its address without `relay=`: give up instead.
        let timer: ReturnType<typeof setTimeout> | undefined
        const timedOut = new Promise<never>((_, reject) => {
            timer = setTimeout(
                () => reject(new Error(`No relay answered within ${request.onlineTimeout} ms`)),
                request.onlineTimeout,
            )
        })
        try {
            await Promise.race([bound.online(), timedOut])
        } catch (error) {
            await bound.close()
            bound.free()
            throw error
        } finally {
            clearTimeout(timer)
        }
        endpoint = bound
        void acceptLoop(bound)
        const value: Bound = {
            identity: bound.id(),
            address: bound.address(),
            secret: bound.secret(),
            onlineMs: Math.round(performance.now() - started),
        }
        return [value, []]
    }
    if (!endpoint) throw new Error('The endpoint is not bound')
    switch (request.op) {
        case 'connect': {
            const wired = wire(await endpoint.connect(request.address, request.channel))
            return [wired, [wired.port]]
        }
        case 'listen':
            endpoint.listen(request.channel)
            return [undefined, []]
        case 'unlisten':
            endpoint.unlisten(request.channel)
            return [undefined, []]
        case 'close':
            await endpoint.close()
            return [undefined, []]
    }
}

addEventListener('message', (event: MessageEvent<Request>) => {
    const request = event.data
    handle(request).then(
        ([value, transfer]) => send({ id: request.id, ok: true, value }, transfer),
        (error: unknown) => send({ id: request.id, ok: false, error: message(error) }),
    )
})
