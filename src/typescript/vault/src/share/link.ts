// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A share's link (RFC §3.1): everything is in the fragment, which never
 * reaches a server (the path and query do, and travel in Referer headers).
 *
 *     https://notes.joinez.co/#v=1&share=<share id>&r=<read secret>
 *         &peer=iroh:<endpoint id>;relay=<relay url>    (repeatable)
 *         &open=notes/plan.md:~:text=ship%20it
 *         &at=<version id>&name=Plan
 *         [&w=<write secret> | &c=<comment secret>]     (in place of r=)
 *         [&cap=ezcap1.…]
 *
 * Readable `key=value` pairs behind a version; unknown keys are ignored.
 * `open` is written as given: it is already a path and the fragments the
 * editor reads (`:~:text=…` holds its own percent escapes). Every other
 * value is percent-encoded except for `:`, `;`, `/`, `@` and `=` (a pair
 * splits at its first `=`), which keep a peer's address readable. The link
 * is the only rendezvous: nothing in it resolves to anyone's machine but
 * the peer entries.
 */
import type { Role } from './keys.js'

/** What a link lets its holder do. */
export type Rights = 'read' | 'comment' | 'edit'

/** The link key for each, and the tier its secret is. */
export const RIGHTS: Record<Rights, { key: 'r' | 'c' | 'w'; role: Role }> = {
    read: { key: 'r', role: 'read' },
    comment: { key: 'c', role: 'comment' },
    edit: { key: 'w', role: 'contribute' },
}

export interface ShareLink {
    v: 1
    /** The share id (its public key). */
    share: string
    rights: Rights
    /** The tier secret the link carries, base64url. */
    secret: string
    /** Where holders are, as their transports write addresses
     *  (`iroh:<id>;relay=<url>`, `memory:<name>`). */
    peers: string[]
    /** Where the editor opens (a path, with the fragments it reads). */
    open?: string
    /** The entry's version the sharer saw. */
    at?: string
    /** A title to show before any bytes arrive. */
    name?: string
    /** A capability certificate, for a client with a broker (§9). */
    cap?: string
}

/** The base a link is made on by default. */
export const SHARE_ORIGIN = 'https://notes.joinez.co/'

const encodeValue = (value: string) =>
    encodeURIComponent(value).replace(/%3A/gi, ':').replace(/%3B/gi, ';').replace(/%2F/gi, '/').replace(/%40/gi, '@').replace(/%3D/gi, '=')

/** The link's text. */
export function formatShareLink(link: Omit<ShareLink, 'v'> & { v?: 1 }, base = SHARE_ORIGIN): string {
    const pairs: string[] = ['v=1', `share=${encodeValue(link.share)}`, `${RIGHTS[link.rights].key}=${encodeValue(link.secret)}`]
    for (const peer of link.peers) pairs.push(`peer=${encodeValue(peer)}`)
    if (link.open !== undefined) pairs.push(`open=${link.open.replace(/[&#\s]/g, (c) => encodeURIComponent(c))}`)
    if (link.at !== undefined) pairs.push(`at=${encodeValue(link.at)}`)
    if (link.name !== undefined) pairs.push(`name=${encodeValue(link.name)}`)
    if (link.cap !== undefined) pairs.push(`cap=${encodeValue(link.cap)}`)
    return `${base.split('#')[0]}#${pairs.join('&')}`
}

/** A link read back; null when it is not a share link (no version 1, no
 *  share id, or no secret: a certificate alone is not a share link). */
export function parseShareLink(url: string): ShareLink | null {
    const hash = url.indexOf('#')
    if (hash < 0) return null
    const peers: string[] = []
    const values = new Map<string, string>()
    for (const pair of url.slice(hash + 1).split('&')) {
        const eq = pair.indexOf('=')
        if (eq <= 0) continue
        const key = pair.slice(0, eq)
        const raw = pair.slice(eq + 1)
        let value: string
        try {
            value = key === 'open' ? raw : decodeURIComponent(raw)
        } catch {
            continue
        }
        if (key === 'peer') peers.push(value)
        else if (!values.has(key)) values.set(key, value)
    }
    if (values.get('v') !== '1') return null
    const share = values.get('share')
    if (!share) return null
    const held = (Object.keys(RIGHTS) as Rights[]).filter((rights) => values.has(RIGHTS[rights].key))
    // The strongest secret the link carries, if it carries several.
    const rights = held.includes('edit') ? 'edit' : held.includes('comment') ? 'comment' : held[0]
    if (!rights) return null
    const link: ShareLink = { v: 1, share, rights, secret: values.get(RIGHTS[rights].key)!, peers }
    for (const key of ['open', 'at', 'name', 'cap'] as const) {
        const value = values.get(key)
        if (value !== undefined) link[key] = value
    }
    return link
}
