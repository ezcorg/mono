// SPDX-License-Identifier: AGPL-3.0-only
/**
 * How replicas reach each other: a transport, beneath the port protocol.
 *
 * A transport is an identity, a way to reach another one by address, and
 * the connections others open to it. Each connection is a `PortLike`, so
 * `peer()` (and so `serveSync`) runs over it unchanged, and it knows who is
 * at the other end. That is all the replication above it needs, and all an
 * adapter has to give:
 *
 * - in one page, two stores joined by a `MessageChannel`
 *   (`messageChannelTransport`, `memoryNetwork`), structured clone and all;
 * - iroh (a later slice): an endpoint's `connect(addr, alpn)` and `accept()`
 *   give bidirectional QUIC streams, the endpoint id is the device key and
 *   the identity, the remote's id is proven by the handshake; each stream is
 *   framed into a port by `framedPort` (`./framing.ts`);
 * - WebRTC: a data channel per connection, framed the same way; `connect`
 *   names the signalling party, and the remote's identity is what its
 *   certificate fingerprint was bound to.
 *
 * An address is the adapter's, behind its prefix (`memory:alice`,
 * `iroh:<endpoint id>;relay=<url>`), so a share link's `peer=` entries can
 * stand side by side whatever reaches them.
 *
 * A connection is opened on a **channel** (a share's id, say), so one
 * endpoint serves several shares, each to those who asked for it: iroh
 * carries it as the ALPN's suffix (`ezco/sync/0/<channel>`), a byte stream
 * without one as its first frame. `accept(channel)` hears that channel's
 * connections only.
 */
import type { PortLike } from '../remote.js'

/** A port to another replica, and who it is. */
export interface Connection extends PortLike {
    /** The other end's identity (its device key, for iroh: proven by the
     *  handshake before the connection is handed over). */
    readonly remote: string
    /** What it was opened for ('' when nothing in particular). */
    readonly channel: string
}

export interface Transport {
    /** This end's identity: the device key, as a string. */
    readonly identity: string
    /** How others reach this end (`memory:<identity>`, `iroh:<id>;relay=…`). */
    readonly address: string
    /** Open a connection to `address` on `channel` (default ''); rejects
     *  (`ECONNREFUSED`) when nobody answers there. */
    connect(address: string, channel?: string): Promise<Connection>
    /** The connections others open to this end on `channel` (default ''),
     *  until it closes. One reader per channel. */
    accept(channel?: string): AsyncIterable<Connection>
    /** Close every connection, refuse new ones, end `accept`. */
    close(): void
}

/** A network in memory: transports by identity, each connection a
 *  `MessageChannel`. Addresses are `memory:<identity>` (or the bare
 *  identity). */
export interface MemoryNetwork {
    transport(identity: string): Transport
}

export function memoryNetwork(): MemoryNetwork {
    const endpoints = new Map<string, { deliver(connection: Connection): void }>()

    /** Connections waiting for a reader, one queue per channel. */
    class Inbox {
        queue: Connection[] = []
        wake: (() => void) | null = null
    }

    return {
        transport(identity) {
            if (endpoints.has(identity)) throw new Error(`${identity} is already on this network`)
            let closed = false
            const inboxes = new Map<string, Inbox>()
            const inbox = (channel: string) => {
                let box = inboxes.get(channel)
                if (!box) inboxes.set(channel, (box = new Inbox()))
                return box
            }
            const open = new Set<MessagePort>()

            const wrap = (port: MessagePort, remote: string, channel: string): Connection => {
                open.add(port)
                port.addEventListener('close', () => open.delete(port))
                return {
                    remote,
                    channel,
                    postMessage: (message, transfer) => port.postMessage(message, transfer ?? []),
                    addEventListener: (type, listener) => port.addEventListener(type, listener as EventListener),
                    removeEventListener: (type, listener) => port.removeEventListener(type, listener as EventListener),
                    start: () => port.start(),
                    close: () => {
                        open.delete(port)
                        port.close()
                    },
                }
            }

            const transport: Transport = {
                identity,
                address: `memory:${identity}`,
                async connect(address, channel = '') {
                    const name = address.startsWith('memory:') ? address.slice('memory:'.length) : address
                    const target = endpoints.get(name)
                    if (closed || !target) throw Object.assign(new Error(`Nobody answers at ${address}`), { code: 'ECONNREFUSED' })
                    const { port1, port2 } = new MessageChannel()
                    target.deliver(wrap(port2, identity, channel))
                    return wrap(port1, name, channel)
                },
                async *accept(channel = '') {
                    const box = inbox(channel)
                    while (!closed) {
                        if (box.queue.length) {
                            yield box.queue.shift()!
                            continue
                        }
                        await new Promise<void>((resolve) => (box.wake = resolve))
                        box.wake = null
                    }
                },
                close() {
                    if (closed) return
                    closed = true
                    endpoints.delete(identity)
                    for (const port of open) port.close()
                    open.clear()
                    for (const box of inboxes.values()) box.wake?.()
                },
            }
            endpoints.set(identity, {
                deliver(connection) {
                    const box = inbox(connection.channel)
                    box.queue.push(connection)
                    box.wake?.()
                },
            })
            return transport
        },
    }
}

/** Two transports joined in memory, each reaching the other by address. */
export function messageChannelTransport(a = 'a', b = 'b'): [Transport, Transport] {
    const network = memoryNetwork()
    return [network.transport(a), network.transport(b)]
}
