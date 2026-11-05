// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The demo's two-browser relay: a WebSocket endpoint on Vite's dev server,
 * `/__ezco_relay`, that joins the page's `?ws` transports
 * (`src/demo/ws.ts`), so two browser contexts (two Playwright contexts, two
 * browsers side by side) share a note without the internet.
 *
 * Why a relay in the dev server: a `BroadcastChannel` does not cross
 * Playwright contexts (each is its own profile), and `?iroh` goes through
 * n0's public relays (the internet, the proxy unset). The dev server is
 * the one thing both contexts already reach.
 *
 * The relay knows nothing of the sync protocol. It knows sockets by the
 * identity each says hello with, and logical connections between two of
 * them by a number it hands out:
 *
 *   socket → relay (text, JSON)
 *     { t: 'hello', identity }              this socket is `identity`
 *     { t: 'open', ref, to, channel }       a connection to `to`
 *     { t: 'close', id }                    connection `id` is over
 *   relay → socket (text, JSON)
 *     { t: 'welcome' }                      the hello was taken
 *     { t: 'incoming', id, from, channel }  `from` opened `id` to you
 *     { t: 'opened', ref, id }              your open `ref` is `id`
 *     { t: 'refused', ref, reason }         nobody is `to` here
 *     { t: 'close', id }                    the other end closed `id`
 *   both ways (binary)
 *     [connection id, 4 bytes big-endian][payload]
 *
 * A binary frame is forwarded, payload untouched, to the other end of its
 * connection; the relay refuses nothing by content. A socket that goes
 * closes every connection it is an end of (the other side hears `close`).
 * An identity already held by an open socket is refused to a second one
 * (closed with 4001): a page reloaded while its old socket lingers retries
 * its hello for a few seconds (`ws.ts`), and a duplicated tab (the same
 * device, its sessionStorage copied) is refused rather than taking the
 * first tab's place. Refusing keeps one rule: whoever said hello first
 * holds the identity until its socket goes.
 *
 * Trust: `remote` on this transport is CLAIMED, NOT PROVEN. A socket says
 * which identity it is and the relay believes it; nothing signs the hello.
 * Any local client can hello as a device key that is not yet held, or wait
 * for one to drop and take it. The editor gates access on `remote` (live
 * mode's `roleOf(connection.remote)`, presence, storage's share protocol),
 * and the status's "live · verified" checks changes' signatures and grants,
 * not this link: it says nothing about who is at the other end of a `?ws`
 * connection. This is a dev-only demo transport for two browsers on one
 * machine; iroh proves the remote key by its handshake, this does not.
 *
 * Reach: only as far as Vite's server (`--host 127.0.0.1`), and an upgrade
 * is refused (403) unless the TCP peer is loopback, the `Host` header names
 * a loopback host (`127.0.0.1`, `localhost`, `[::1]`: as Vite's own guard,
 * against DNS rebinding) and the `Origin`, when there is one, is a page on
 * a loopback host (so a site the browser visits cannot reach the relay). A
 * request without `Origin` is taken: browsers always send one on a
 * WebSocket handshake, so its absence means a non-browser client, which
 * runs on this machine already (the loopback check) and could reach the
 * port directly anyway.
 */
import type { Server as HttpServer, IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Plugin } from 'vite'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'

/** Where the relay answers on the dev server. */
export const RELAY_PATH = '/__ezco_relay'

/** A frame larger than this closes the socket: storage's framing caps a
 *  message at 4 MiB, plus the CBOR's own overhead. */
const MAX_PAYLOAD = 8 * 1024 * 1024

interface Link {
    a: WebSocket
    b: WebSocket
    /** The channel it was opened on (a share's sync, its live channel). */
    channel: string
}

export interface Relay {
    /** Take an upgrade if it is for the relay's path; false when not ours. */
    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean
    /** Every socket and connection, for a test to see the relay empty. */
    stats(): { sockets: number; connections: number }
    close(): void
}

/** Whether `host` (a hostname, without port; IPv6 with or without its
 *  brackets) names this machine. */
export function isLoopbackHost(host: string): boolean {
    const name = host.toLowerCase().replace(/^\[(.*)\]$/, '$1')
    return name === 'localhost' || name === '::1' || /^127\.\d+\.\d+\.\d+$/.test(name)
}

/** The hostname of a `Host` header (`127.0.0.1:5173`, `[::1]:5173`). */
function hostOf(header: string): string {
    const bracketed = /^\[([^\]]*)\](?::\d+)?$/.exec(header)
    if (bracketed) return bracketed[1]
    return header.replace(/:\d+$/, '')
}

/** Whether an upgrade's headers say it comes from this machine's pages
 *  (see the trust note above): a loopback `Host`, and an `Origin`, if
 *  any, on a loopback host. */
export function isLocalRequest(headers: { host?: string; origin?: string }): boolean {
    if (!headers.host || !isLoopbackHost(hostOf(headers.host))) return false
    if (headers.origin === undefined) return true
    try {
        return isLoopbackHost(new URL(headers.origin).hostname)
    } catch {
        return false
    }
}

/** Whether `address` (a socket's remote address) is this machine's. */
export function isLoopback(address: string | undefined): boolean {
    if (!address) return false
    return address === '::1' || /^(?:::ffff:)?127\./.test(address)
}

export function createRelay(options: { log?: (line: string) => void } = {}): Relay {
    const log = options.log ?? (() => {})
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD })
    const byIdentity = new Map<string, WebSocket>()
    const identityOf = new Map<WebSocket, string>()
    const links = new Map<number, Link>()
    const linksOf = new Map<WebSocket, Set<number>>()
    let nextId = 1

    const send = (socket: WebSocket, message: object) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
    }

    /** `id` is over: the end that did not say so hears it. */
    const drop = (id: number, from: WebSocket | null) => {
        const link = links.get(id)
        if (!link) return
        links.delete(id)
        linksOf.get(link.a)?.delete(id)
        linksOf.get(link.b)?.delete(id)
        if (from !== link.a) send(link.a, { t: 'close', id })
        if (from !== link.b) send(link.b, { t: 'close', id })
    }

    const gone = (socket: WebSocket) => {
        for (const id of [...(linksOf.get(socket) ?? [])]) drop(id, socket)
        linksOf.delete(socket)
        const identity = identityOf.get(socket)
        identityOf.delete(socket)
        if (identity && byIdentity.get(identity) === socket) byIdentity.delete(identity)
        if (identity) log(`relay: ${identity.slice(0, 8)} left`)
    }

    const control = (socket: WebSocket, text: string) => {
        let message: { t?: string; identity?: unknown; ref?: unknown; to?: unknown; channel?: unknown; id?: unknown }
        try {
            message = JSON.parse(text)
        } catch {
            return socket.close(1003, 'not JSON')
        }
        if (message.t === 'hello' && typeof message.identity === 'string' && message.identity) {
            if (identityOf.has(socket)) return socket.close(1008, 'hello twice')
            const holder = byIdentity.get(message.identity)
            if (holder && holder !== socket && holder.readyState === holder.OPEN) return socket.close(4001, 'the identity is held')
            byIdentity.set(message.identity, socket)
            identityOf.set(socket, message.identity)
            linksOf.set(socket, new Set())
            log(`relay: ${message.identity.slice(0, 8)} joined`)
            return send(socket, { t: 'welcome' })
        }
        const from = identityOf.get(socket)
        if (!from) return socket.close(1008, 'hello first')
        if (message.t === 'open' && typeof message.to === 'string') {
            const ref = message.ref
            const channel = typeof message.channel === 'string' ? message.channel : ''
            const target = byIdentity.get(message.to)
            if (!target || target === socket || target.readyState !== target.OPEN) {
                return send(socket, { t: 'refused', ref, reason: `Nobody answers at ${message.to}` })
            }
            const id = nextId++
            links.set(id, { a: socket, b: target, channel })
            linksOf.get(socket)!.add(id)
            linksOf.get(target)!.add(id)
            // The target hears of it before anything sent on it: one socket,
            // in order.
            send(target, { t: 'incoming', id, from, channel })
            return send(socket, { t: 'opened', ref, id })
        }
        if (message.t === 'close' && typeof message.id === 'number') {
            const link = links.get(message.id)
            if (link && (link.a === socket || link.b === socket)) drop(message.id, socket)
            return
        }
        // Anything else is ignored: a newer page talking to an older relay.
    }

    const data = (socket: WebSocket, bytes: Buffer) => {
        if (bytes.length < 4) return
        const id = bytes.readUInt32BE(0)
        const link = links.get(id)
        if (!link) return
        const other = link.a === socket ? link.b : link.b === socket ? link.a : null
        if (other && other.readyState === other.OPEN) other.send(bytes, { binary: true })
    }

    wss.on('connection', (socket: WebSocket, req?: IncomingMessage) => {
        // `?delay=<ms>` on the socket's URL (a page on `?relayDelay`, a test's):
        // everything it sends is taken that long after it arrived, in order
        // (timers of one delay fire in the order they were set), as a slow
        // or stalled sender's would be.
        // With `delayOn=<prefix>`, only the data on links whose channel
        // starts with it is held (`ezco/live/`: live mode's, not the share's
        // sync), control messages and other channels taken at once.
        const query = new URLSearchParams((req?.url ?? '').split('?')[1] ?? '')
        const delay = Math.min(30_000, Math.max(0, Number(query.get('delay')) || 0))
        const delayOn = query.get('delayOn')
        const held = (isBinary: boolean, bytes: Buffer) => {
            if (delay === 0) return false
            if (delayOn === null) return true
            if (!isBinary || bytes.length < 4) return false
            return links.get(bytes.readUInt32BE(0))?.channel.startsWith(delayOn) ?? false
        }
        socket.on('message', (raw: RawData, isBinary: boolean) => {
            const bytes = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
            const take = () => (isBinary ? data(socket, bytes) : control(socket, bytes.toString('utf8')))
            if (held(isBinary, bytes)) setTimeout(take, delay)
            else take()
        })
        socket.on('close', () => gone(socket))
        socket.on('error', () => socket.close())
    })

    return {
        upgrade(req, socket, head) {
            const path = (req.url ?? '').split('?')[0]
            if (path !== RELAY_PATH) return false
            if (!isLoopback(req.socket.remoteAddress) || !isLocalRequest({ host: req.headers.host, origin: req.headers.origin })) {
                socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
                return true
            }
            wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
            return true
        },
        stats: () => ({ sockets: identityOf.size, connections: links.size }),
        close() {
            for (const socket of wss.clients) socket.terminate()
            wss.close()
        },
    }
}

/** Attach a relay to `server`'s upgrades (Vite's HMR socket is on another
 *  path and protocol, and passes by). */
export function attachRelay(server: HttpServer, options: { log?: (line: string) => void } = {}): Relay {
    const relay = createRelay(options)
    server.on('upgrade', (req, socket, head) => {
        relay.upgrade(req, socket, head)
    })
    server.on('close', () => relay.close())
    return relay
}

/** The Vite plugin: the relay on the dev server (not on `vite preview`,
 *  nor in a build). */
export function wsRelay(): Plugin {
    return {
        name: '@joinezco/ws-relay',
        apply: 'serve',
        configureServer(server) {
            if (!server.httpServer) return
            attachRelay(server.httpServer as HttpServer, { log: (line) => server.config.logger.info(line, { timestamp: true }) })
        },
    }
}
