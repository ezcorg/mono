// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The sync layer's `Transport` over an iroh endpoint in a worker.
 *
 * Two layers. `irohEndpoint()` starts the worker (`./endpoint.worker.ts`),
 * binds the endpoint there and waits for a relay to answer; its connections
 * are byte streams (`IrohStream`), each a `MessagePort` from the worker
 * carrying the QUIC stream's bytes. `irohTransport()` is the same endpoint
 * with every stream framed by `framedPort` into the `PortLike` the sync
 * protocol runs over: the storage package's `Transport`, whose identity is
 * the endpoint id and whose address is `iroh:<id>;relay=<url>`.
 *
 * Channels (a share's id) are the ALPN's suffix on the wire
 * (`ezco/sync/0/<channel>`): `accept(channel)` has the worker listen on that
 * ALPN from the call until the reader stops, so an endpoint answers only the
 * channels someone here is serving, and refuses the rest in the handshake.
 */
import { framedPort, type ByteStream, type Connection, type Transport } from '@joinezco/storage'
import type { Ask, Bound, FromWorker, Reply, ToWorker, Wired } from './protocol.js'

export interface IrohTransportOptions {
    /** The device's 32-byte secret key; generated when absent (read it back
     *  from `secret` and keep it, or the identity changes every session). */
    secret?: Uint8Array
    /** A relay URL of ours, in place of n0's public relays. */
    relay?: string
    /** Publish the endpoint id and home relay to n0's pkarr DNS, so an
     *  address without `relay=` reaches it (default false). Off because the
     *  id is also the device key that signs versions: publishing would tell
     *  anyone holding a link or a signed version when, and roughly where,
     *  this device is online. Links carry `relay=`. */
    publish?: boolean
    /** How long to wait for a relay to answer, in ms (default 15 000). */
    onlineTimeout?: number
    /** How long `connect` waits for the handshake, in ms (default 10 000). */
    connectTimeout?: number
    /** Bytes a connection may have read from QUIC and not yet taken here
     *  (default 8 MiB); beyond it the peer is held by QUIC flow control. */
    readWindow?: number
    /** Log iroh's events at this level and above to the worker's console
     *  (`'error'` … `'trace'`); off by default. */
    log?: 'error' | 'warn' | 'info' | 'debug' | 'trace'
    /** The worker to run the endpoint in (default: this package's own). */
    worker?: Worker
}

/** A connection's stream, and who and what it is for. */
export interface IrohStream extends ByteStream {
    /** The other end's endpoint id, proven by the handshake. */
    readonly remote: string
    readonly channel: string
}

/** What both layers share: who this end is, and how to stop. */
export interface IrohIdentity {
    readonly identity: string
    readonly address: string
    /** The device's secret key, for the host to keep. */
    readonly secret: Uint8Array
    /** How long the relay took to answer, from bind, in ms. */
    readonly onlineMs: number
    /** Close every connection, refuse new ones, end `accept`, reject what
     *  is pending; resolves once the worker has closed the endpoint. */
    close(): Promise<void>
}

export interface IrohEndpoint extends IrohIdentity {
    connect(address: string, channel?: string): Promise<IrohStream>
    accept(channel?: string): AsyncIterable<IrohStream>
}

export interface IrohTransport extends Transport, IrohIdentity {
    close(): Promise<void>
}

/** An error a closed endpoint or a failed connect rejects with. */
const refused = (message: string, cause?: unknown) => Object.assign(new Error(message), { code: 'ECONNREFUSED', cause })

/** An iroh endpoint in a worker, its connections byte streams. */
export async function irohEndpoint(options: IrohTransportOptions = {}): Promise<IrohEndpoint> {
    const worker =
        options.worker ?? new Worker(new URL('./endpoint.worker.js', import.meta.url), { type: 'module', name: 'ezco-iroh' })
    const readWindow = options.readWindow ?? 8 * 1024 * 1024

    // ==========================================================================
    // Requests to the worker, each answered once
    // ==========================================================================

    let nextId = 0
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
    const call = <T>(request: Ask, transfer: Transferable[] = []): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            const id = nextId++
            pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
            worker.postMessage({ ...request, id }, transfer)
        })

    // Connections others open arrive as events, queued per channel until
    // that channel's reader takes them.
    const inboxes = new Map<string, { queue: IrohStream[]; wake: (() => void) | null }>()
    const inbox = (channel: string) => {
        let box = inboxes.get(channel)
        if (!box) inboxes.set(channel, (box = { queue: [], wake: null }))
        return box
    }
    const open = new Set<IrohStream>()
    let closed = false

    const streamOver = ({ remote, channel, port }: Wired): IrohStream => {
        const stream: IrohStream = { ...portStream(port, () => open.delete(stream)), remote, channel }
        open.add(stream)
        return stream
    }

    worker.addEventListener('message', (event: MessageEvent<Reply>) => {
        const reply = event.data
        if ('event' in reply) {
            const stream = streamOver(reply)
            if (closed) return stream.close()
            const box = inbox(stream.channel)
            box.queue.push(stream)
            box.wake?.()
            return
        }
        const waiting = pending.get(reply.id)
        pending.delete(reply.id)
        if (reply.ok) waiting?.resolve(reply.value)
        else waiting?.reject(new Error(reply.error))
    })
    worker.addEventListener('error', (event) => {
        const error = new Error(`The iroh worker failed: ${event.message}`)
        for (const waiting of pending.values()) waiting.reject(error)
        pending.clear()
    })

    // ==========================================================================
    // Bind, then the endpoint
    // ==========================================================================

    let bound: Bound
    try {
        bound = await call<Bound>({
            op: 'bind',
            secret: options.secret,
            relay: options.relay,
            publish: options.publish ?? false,
            onlineTimeout: options.onlineTimeout ?? 15_000,
            connectTimeout: options.connectTimeout ?? 10_000,
            readWindow,
            log: options.log,
        })
    } catch (error) {
        worker.terminate()
        throw error
    }

    const readers = new Set<string>()
    let closing: Promise<void> | undefined

    return {
        identity: bound.identity,
        address: bound.address,
        secret: bound.secret,
        onlineMs: bound.onlineMs,

        async connect(address, channel = '') {
            if (closed) throw refused('The endpoint is closed')
            let wired: Wired
            try {
                wired = await call<Wired>({ op: 'connect', address, channel })
            } catch (error) {
                // Whatever failed (nobody at the relay, a channel not
                // listened on, a bad address, a timeout), nobody answers there.
                throw refused(`Nobody answers at ${address}: ${(error as Error).message}`, error)
            }
            return streamOver(wired)
        },

        accept(channel = '') {
            if (readers.has(channel)) throw new Error(`Channel ${JSON.stringify(channel)} already has a reader`)
            if (closed) return (async function* () {})()
            readers.add(channel)
            // Listening starts now, at the call, not at the first read: a
            // peer told this end's address may connect before anyone iterates.
            const listening = call({ op: 'listen', channel })
            const box = inbox(channel)
            return (async function* () {
                try {
                    // A close before the worker answered ends this quietly.
                    await listening.catch((error: unknown) => {
                        if (!closed) throw error
                    })
                    while (!closed) {
                        const next = box.queue.shift()
                        if (next) {
                            yield next
                            continue
                        }
                        await new Promise<void>((resolve) => (box.wake = resolve))
                        box.wake = null
                    }
                } finally {
                    readers.delete(channel)
                    if (!closed) await call({ op: 'unlisten', channel }).catch(() => {})
                }
            })()
        },

        close() {
            if (closing) return closing
            closed = true
            for (const stream of [...open]) stream.close()
            open.clear()
            for (const box of inboxes.values()) box.wake?.()
            // What is in flight will not be answered usefully now.
            for (const waiting of pending.values()) waiting.reject(refused('The endpoint is closed'))
            pending.clear()
            // The worker closes the endpoint (QUIC tells every peer), then goes.
            closing = call({ op: 'close' })
                .then(
                    () => {},
                    () => {},
                )
                .finally(() => worker.terminate())
            return closing
        },
    }
}

/** An iroh endpoint, in a worker, as the sync layer's `Transport`: each
 *  connection a `framedPort` over its stream. */
export async function irohTransport(options: IrohTransportOptions = {}): Promise<IrohTransport> {
    const endpoint = await irohEndpoint(options)
    const framed = (stream: IrohStream): Connection => ({ ...framedPort(stream), remote: stream.remote, channel: stream.channel })
    return {
        identity: endpoint.identity,
        address: endpoint.address,
        secret: endpoint.secret,
        onlineMs: endpoint.onlineMs,
        connect: async (address, channel) => framed(await endpoint.connect(address, channel)),
        accept(channel) {
            const streams = endpoint.accept(channel)
            return (async function* () {
                for await (const stream of streams) yield framed(stream)
            })()
        },
        close: () => endpoint.close(),
    }
}

/**
 * A connection's port from the worker as a `ByteStream`.
 *
 * - `write` takes the chunk: its buffer is transferred to the worker when the
 *   chunk spans all of it (as `framedPort`'s frames do), copied otherwise.
 *   It resolves when QUIC took the bytes, so `framedPort`'s `ready()` follows
 *   the peer's window.
 * - `readable` yields what arrived until the stream ends, and returns read
 *   credit (`consumed`) for each chunk as it is taken, so the worker keeps
 *   reading only while this side keeps up.
 */
function portStream(port: MessagePort, onEnd: () => void): ByteStream {
    let seq = 0
    const writes = new Map<number, { resolve(): void; reject(error: Error): void }>()
    const arrived: Uint8Array[] = []
    let ended = false
    let failure: Error | undefined
    let wake: (() => void) | null = null
    const post = (message: ToWorker, transfer: Transferable[] = []) => port.postMessage(message, transfer)

    const finish = (error?: Error) => {
        if (ended) return
        ended = true
        failure = error
        const gone = error ?? new Error('The connection is closed')
        for (const write of writes.values()) write.reject(gone)
        writes.clear()
        wake?.()
        onEnd()
    }

    port.onmessage = (event: MessageEvent<FromWorker>) => {
        const data = event.data
        if ('data' in data) {
            arrived.push(data.data)
            wake?.()
        } else if ('written' in data) {
            writes.get(data.written)?.resolve()
            writes.delete(data.written)
        } else if ('failed' in data) {
            writes.get(data.failed)?.reject(new Error(data.error))
            writes.delete(data.failed)
        } else {
            finish(data.error === undefined ? undefined : new Error(data.error))
            port.close()
        }
    }

    return {
        write(chunk) {
            if (ended) return Promise.reject(new Error('The connection is closed'))
            return new Promise<void>((resolve, reject) => {
                const id = seq++
                writes.set(id, { resolve, reject })
                const whole = chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength
                post({ write: chunk, seq: id }, whole ? [chunk.buffer as ArrayBuffer] : [])
            })
        },
        readable: {
            async *[Symbol.asyncIterator]() {
                for (;;) {
                    const next = arrived.shift()
                    if (next) {
                        if (!ended) post({ consumed: next.length })
                        yield next
                        continue
                    }
                    if (ended) {
                        if (failure) throw failure
                        return
                    }
                    await new Promise<void>((resolve) => (wake = resolve))
                    wake = null
                }
            },
        },
        close() {
            if (ended) return
            post({ close: true })
            finish()
            // The worker answers `close` with `end`, which closes the port;
            // this is for a worker that is already gone.
            setTimeout(() => port.close(), 5_000)
        },
    }
}
