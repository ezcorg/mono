// SPDX-License-Identifier: AGPL-3.0-only
/**
 * An iroh transport named by the vault's device key.
 *
 * iroh names an endpoint by its Ed25519 public key in hex; the vault names
 * a device by the same key in unpadded base64url (`deviceKey(seed).id`,
 * what grants name and `replicateShare` checks the transport's identity
 * against). Given the device's seed as the endpoint's `secret`, the two are
 * one key written two ways, and this wrapper writes it the vault's way:
 * `identity` and every connection's `remote` in base64url, and `connect`
 * taking either an address (`iroh:<hex>;relay=…`, a link's `peer=`) or a
 * bare device key (what live mode and replication know a holder by).
 *
 * A bare key carries no relay. The wrapper keeps the relay of every address
 * it has connected to; for a key it has none for, it tries the key alone
 * (iroh reaches an endpoint it holds a path to, as after that endpoint
 * connected here) and then this end's own home relay (where two browsers
 * near each other are homed alike). Neither is guaranteed: a peer homed on
 * another relay that never gave its address is unreachable by key, which
 * is why the lower key opening a live connection may fail where the
 * higher one would not.
 * TODO: carry the holder's address in its grant or the share's hello, so a
 * key always resolves to an address.
 */
import type { Connection, Transport } from '@joinezco/storage'
import type { IrohTransport } from './transport.js'

/** Hex (an endpoint id) to unpadded base64url (a device key). */
export function keyOfEndpoint(hex: string): string {
    const bytes = new Uint8Array(hex.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Unpadded base64url (a device key) to hex (an endpoint id). */
export function endpointOfKey(key: string): string {
    const binary = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (key.length % 4)) % 4))
    return Array.from(binary, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
}

/** An address's endpoint id and relay (`iroh:<hex>;relay=<url>`), or null. */
function parseAddress(address: string): { hex: string; relay: string | null } | null {
    if (!address.startsWith('iroh:')) return null
    const [hex, ...parts] = address.slice('iroh:'.length).split(';')
    const relay = parts.find((part) => part.startsWith('relay='))?.slice('relay='.length) ?? null
    return { hex: hex.toLowerCase(), relay }
}

export interface DeviceTransport extends Transport {
    /** The iroh transport underneath (its `identity` is the hex id). */
    readonly iroh: IrohTransport
    /** Remember where the device `key` is reached (an `iroh:` address). */
    learn(address: string): void
    close(): Promise<void>
}

export function deviceTransport(iroh: IrohTransport): DeviceTransport {
    const relays = new Map<string, string>()
    const own = parseAddress(iroh.address)?.relay ?? null
    const learn = (address: string) => {
        const parsed = parseAddress(address)
        if (parsed?.relay) relays.set(parsed.hex, parsed.relay)
    }
    // The framed port's methods are closures, so a copy keeps them (as
    // `irohTransport` itself builds its connections).
    const named = (connection: Connection): Connection => ({ ...connection, remote: keyOfEndpoint(connection.remote) })
    return {
        iroh,
        identity: keyOfEndpoint(iroh.identity),
        address: iroh.address,
        learn,
        async connect(address, channel) {
            if (address.startsWith('iroh:')) {
                learn(address)
                return named(await iroh.connect(address, channel))
            }
            // A bare device key: the relay it was last seen at, else the
            // key alone, else this end's own relay.
            const hex = endpointOfKey(address)
            const tries = [relays.get(hex), null, own].filter((relay, i, all) => relay !== undefined && all.indexOf(relay) === i)
            let last: unknown
            for (const relay of tries) {
                try {
                    return named(await iroh.connect(relay ? `iroh:${hex};relay=${relay}` : `iroh:${hex}`, channel))
                } catch (error) {
                    last = error
                }
            }
            throw last
        },
        accept(channel) {
            const connections = iroh.accept(channel)
            return (async function* () {
                for await (const connection of connections) yield named(connection)
            })()
        },
        close: () => iroh.close(),
    }
}
