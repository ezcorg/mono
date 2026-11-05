// SPDX-License-Identifier: AGPL-3.0-only
import { decodeCbor, encodeCbor, type Connection, type Transport } from '@joinezco/storage'

// ==============================================================================
// `?ws`: two browsers on one share through the dev server
// ==============================================================================
//
// A storage `Transport` over one WebSocket to the dev server's relay
// (`ws-relay.ts`, `/__ezco_relay`): the page says hello with its device key,
// and every logical connection (a share's sync, its live channel) is a
// number the relay hands out, its messages binary frames on the one socket.
// Two Playwright contexts, or two browsers side by side, on the same dev
// server reach each other without the internet (`?iroh` needs n0's relays).
//
// A connection carries what the memory transport's `MessagePort` carries,
// structured values with `Uint8Array`s in them, encoded with storage's CBOR
// (the codec iroh's framed streams already use, so everything the sync and
// live protocols send survives it; transferables are ignored, as there).
// Backpressure is the socket's own: nothing is held back here, as nothing
// is by a `MessagePort`.
//
// Trust: `remote` here is CLAIMED, NOT PROVEN. Each page tells the relay
// which device key it is and the relay believes it; nothing signs the
// hello, so any local client can hello as a key not yet held (or one whose
// holder has gone) and be that key to everyone it connects to. The editor
// gates access on `remote` (live mode's `roleOf(connection.remote)`,
// presence, storage's share protocol), and "live · verified" in the status
// checks changes' signatures and grants, not this link: it says nothing
// about who is at the other end of a `?ws` connection. Dev only, for two
// browsers on one machine (the relay takes local pages only); iroh proves
// the remote key by its handshake, this transport does not.
//
// An identity already held on the relay is refused (4001) rather than taken
// over; a reloaded page whose old socket has not closed yet retries its
// hello for a few seconds (`HELD_RETRIES`).
//
// TODO: no reconnect. A dev server restart closes the socket and every
// connection on it (each hears `close`); the page is reloaded by Vite then
// anyway.

/** Where the relay answers (ws-relay.ts's `RELAY_PATH`). */
export const RELAY_PATH = '/__ezco_relay'

/** The relay's URL on the server that served `location`. A page on
 *  `?relayDelay=<ms>` asks the relay to hold everything this page sends
 *  for that long (ws-relay.ts's `delay`; with `&relayDelayOn=<prefix>`,
 *  only what it sends on channels of that prefix): a slow host's answer,
 *  made without loading the machine (scenarios/accept-load.scenario.mjs). */
export function relayUrl(location: { protocol: string; host: string; search?: string }): string {
    const params = new URLSearchParams(location.search ?? '')
    const delay = Number(params.get('relayDelay'))
    const on = params.get('relayDelayOn')
    const query = delay > 0 ? `?delay=${Math.round(delay)}${on ? `&delayOn=${encodeURIComponent(on)}` : ''}` : ''
    return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${RELAY_PATH}${query}`
}

/** `ws:<identity>`, or the bare identity (live mode connects by key). */
export function identityIn(address: string): string {
    return address.startsWith('ws:') ? address.slice('ws:'.length) : address
}

type Listener = (event: MessageEvent) => void

interface Line {
    connection: Connection
    receive(payload: Uint8Array): void
    hangUp(): void
}

/** How often, and how far apart, a hello refused because the identity is
 *  held is tried again (a reload's old socket closing). */
const HELD_RETRIES = 10
const HELD_DELAY_MS = 300

/** A socket to the relay that has said hello as `identity` and been
 *  welcomed; rejects when it cannot open, or (`held`) when the relay
 *  refuses the identity as held by another socket. */
function hello(url: string, identity: string): Promise<WebSocket> {
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    return new Promise<WebSocket>((resolve, reject) => {
        const failed = () => reject(new Error(`The relay at ${url} did not answer`))
        const closed = (event: CloseEvent) =>
            event.code === 4001
                ? reject(Object.assign(new Error(`The identity ${identity} is held by another page on the relay`), { held: true }))
                : failed()
        socket.addEventListener('error', failed, { once: true })
        socket.addEventListener('close', closed, { once: true })
        socket.addEventListener('open', () => socket.send(JSON.stringify({ t: 'hello', identity })), { once: true })
        const welcome = (event: MessageEvent) => {
            if (typeof event.data !== 'string' || JSON.parse(event.data).t !== 'welcome') return
            socket.removeEventListener('message', welcome)
            socket.removeEventListener('error', failed)
            socket.removeEventListener('close', closed)
            resolve(socket)
        }
        socket.addEventListener('message', welcome)
    })
}

/**
 * The transport for `device` (its `id` is the identity, as `replicateShare`
 * asks) through the relay at `url`; resolves once the relay has taken the
 * hello, rejects when the socket cannot open.
 */
export async function wsTransport(device: { id: string }, url: string): Promise<Transport> {
    const identity = device.id
    let socket: WebSocket
    for (let attempt = 0; ; attempt++) {
        try {
            socket = await hello(url, identity)
            break
        } catch (error) {
            if (!(error as { held?: boolean }).held || attempt >= HELD_RETRIES) throw error
            await new Promise((resolve) => setTimeout(resolve, HELD_DELAY_MS))
        }
    }

    let closed = false
    const lines = new Map<number, Line>()
    const waiting = new Map<number, { resolve: (id: number) => void; reject: (error: Error) => void }>()
    let nextRef = 1

    /** Connections waiting for a reader, one queue per channel. */
    const inboxes = new Map<string, { queue: Connection[]; wake: (() => void) | null }>()
    const inbox = (channel: string) => {
        let box = inboxes.get(channel)
        if (!box) inboxes.set(channel, (box = { queue: [], wake: null }))
        return box
    }

    const control = (message: object) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }

    /** A logical connection `id` to `remote`: a `PortLike` whose messages
     *  wait, as a `MessagePort`'s do, until it is started (`start`, or a
     *  first `message` listener). */
    const line = (id: number, remote: string, channel: string): Connection => {
        const listeners = { message: new Set<Listener>(), close: new Set<Listener>() }
        let started = false
        let over = false
        const held: unknown[] = []
        const dispatch = (type: 'message' | 'close', data?: unknown) => {
            for (const listener of [...listeners[type]]) listener({ data } as MessageEvent)
        }
        const start = () => {
            if (started) return
            started = true
            for (const message of held.splice(0)) if (!over) dispatch('message', message)
        }
        const hangUp = () => {
            if (over) return
            over = true
            lines.delete(id)
            held.length = 0
            // Closed before anyone took it (its channel's reader not
            // started yet: a joiner's live mode starts after the note
            // opens): out of the queue, so nobody takes a dead line. Taken
            // later, its close had been heard by no one, and live mode held
            // it as the peer's connection for ever: nothing heard on it, the
            // other side's `away` never received (timing-fast-away-stays-
            // counted), and no new connection opened while it stood.
            const box = inboxes.get(channel)
            if (box) box.queue = box.queue.filter((queued) => queued !== connection)
            dispatch('close')
        }
        const connection: Connection = {
            remote,
            channel,
            postMessage(message) {
                if (over || socket.readyState !== WebSocket.OPEN) return
                const payload = encodeCbor(message)
                const frame = new Uint8Array(4 + payload.length)
                new DataView(frame.buffer).setUint32(0, id)
                frame.set(payload, 4)
                socket.send(frame)
            },
            addEventListener(type, listener) {
                listeners[type].add(listener)
                if (type === 'message') start()
            },
            removeEventListener(type, listener) {
                listeners[type].delete(listener)
            },
            start,
            close() {
                if (over) return
                control({ t: 'close', id })
                hangUp()
            },
        }
        lines.set(id, {
            connection,
            receive(payload) {
                if (over) return
                let message: unknown
                try {
                    message = decodeCbor(payload)
                } catch {
                    // Not CBOR: the other end is broken, and so is the line.
                    connection.close?.()
                    return
                }
                if (started) dispatch('message', message)
                else held.push(message)
            },
            hangUp,
        })
        return connection
    }

    const shutDown = () => {
        if (closed) return
        closed = true
        for (const { hangUp } of [...lines.values()]) hangUp()
        for (const { reject } of waiting.values()) reject(Object.assign(new Error('The relay is gone'), { code: 'ECONNREFUSED' }))
        waiting.clear()
        for (const box of inboxes.values()) box.wake?.()
    }

    socket.addEventListener('close', shutDown)
    socket.addEventListener('message', (event: MessageEvent) => {
        if (typeof event.data !== 'string') {
            const bytes = new Uint8Array(event.data as ArrayBuffer)
            if (bytes.length < 4) return
            const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0)
            lines.get(id)?.receive(bytes.subarray(4))
            return
        }
        const message = JSON.parse(event.data) as { t: string; id?: number; ref?: number; from?: string; channel?: string; reason?: string }
        if (message.t === 'incoming' && typeof message.id === 'number') {
            const connection = line(message.id, message.from ?? '', message.channel ?? '')
            const box = inbox(connection.channel)
            box.queue.push(connection)
            box.wake?.()
        } else if (message.t === 'opened' && typeof message.ref === 'number') {
            waiting.get(message.ref)?.resolve(message.id!)
            waiting.delete(message.ref)
        } else if (message.t === 'refused' && typeof message.ref === 'number') {
            waiting.get(message.ref)?.reject(Object.assign(new Error(message.reason ?? 'Refused'), { code: 'ECONNREFUSED' }))
            waiting.delete(message.ref)
        } else if (message.t === 'close' && typeof message.id === 'number') {
            lines.get(message.id)?.hangUp()
        }
    })

    return {
        identity,
        address: `ws:${identity}`,
        async connect(address, channel = '') {
            const to = identityIn(address)
            if (closed) throw Object.assign(new Error(`Nobody answers at ${address}`), { code: 'ECONNREFUSED' })
            const ref = nextRef++
            const id = await new Promise<number>((resolve, reject) => {
                waiting.set(ref, { resolve, reject })
                control({ t: 'open', ref, to, channel })
            })
            return line(id, to, channel)
        },
        async *accept(channel = '') {
            const box = inbox(channel)
            while (!closed) {
                if (box.queue.length) {
                    yield box.queue.shift()!
                    continue
                }
                // One waiter per channel: storage's contract is one reader
                // per channel (live mode's `acceptOn` keeps to it). A second
                // reader would overwrite `wake` and starve the first.
                await new Promise<void>((resolve) => (box.wake = resolve))
                box.wake = null
            }
        },
        close() {
            if (closed) return
            shutDown()
            socket.close()
        },
    }
}
