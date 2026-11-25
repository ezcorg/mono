// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A page's check that what answers on the daemon's port is the daemon it
 * first met there (host review 24, HF10; sdk.md, "The security statement").
 *
 * The port is loopback TCP: when the tray is down, any program can hold
 * it, and a page that remembered "use icanhaz" would hand that program
 * the note's writes. So the page remembers the daemon's identity (its
 * Ed25519 public key) and uses only a daemon that **proves** it.
 *
 * Asking `broker.identity()` proves nothing: the answer is a public key,
 * and a squatter copies it. A page is also refused the handshake an
 * application gets (`applications.hello`, signed over the connection).
 * What a page *can* have the daemon sign is a certificate over a grant
 * it holds (`broker.certify`), with a clause of the page's own in it. So
 * the challenge is that: the page certifies the grant it was just given
 * with a clause that carries a nonce it just drew, and checks that the
 * certificate's root is signed by the remembered key and carries the
 * nonce. A program without the daemon's private key cannot make one, and
 * an old certificate does not carry this nonce.
 *
 * What this does not stop: a program that holds the port and *relays* to
 * the real daemon while that daemon runs elsewhere. Its certificate is
 * genuine, and nothing a page can see names the connection (the
 * application handshake signs the socket's address pair; a page has no
 * such thing). Then the consent is still the real tray's, for the real
 * daemon's files; the relay reads what passes.
 */
import { brokerCertify, brokerIdentity, type Transport } from '@joinezco/icanhaz-web'
import { HostError } from './link'

/** Where a shell keeps the identity of the daemon it first met, with its
 *  remembered choice of that daemon. */
export interface DaemonPin {
    get(): string | null
    set(identity: string): void
}

/** An identity as a person compares it: its first twelve characters, as
 *  `icanhazd` prints it and the tray shows it. */
export const shortIdentity = (identity: string): string => `${identity.slice(0, 12)}…`

/** What the daemon signs a certificate's root under (`ezcap`'s `cert.rs`). */
const ROOT_DOMAIN = 'ezco:ezcap/cert@1 root\n'
const CERT_PREFIX = 'ezcap1.'
const IDENTITY = /^[A-Za-z0-9_-]{43}$/

const fromBase64Url = (text: string): Uint8Array => {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
}

/** The identity the answerer claims, or null when it gives none (it does
 *  not know this page yet, or is no daemon). Proves nothing by itself. */
export async function claimedIdentity(transport: Transport): Promise<string | null> {
    try {
        const identity = await Promise.race([brokerIdentity(transport), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no answer')), 2000))])
        return IDENTITY.test(identity) ? identity : null
    } catch {
        return null
    }
}

/**
 * Whether `certificate` is a fresh one from the daemon `identity`: its
 * root names that issuer, carries `nonce` in its clause, and is signed by
 * that key. The root's bytes are taken from the text as the daemon wrote
 * them (the signature is over those bytes, not over a re-serialization).
 */
export async function certificateProves(certificate: string, identity: string, nonce: string): Promise<boolean> {
    if (!certificate.startsWith(CERT_PREFIX) || !IDENTITY.test(identity)) return false
    let text: string
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(certificate.slice(CERT_PREFIX.length)))
    } catch {
        return false
    }
    // `{"root":{…},"signature":"<86>","links":[]}`: a certificate nobody
    // has attenuated, which is what was asked for.
    const shape = /^\{"root":(\{.*\}),"signature":"([A-Za-z0-9_-]{86})","links":\[\]\}$/s.exec(text)
    if (!shape) return false
    const [, rootText, signature] = shape
    let root: { issuer?: unknown; extra?: { when?: unknown } }
    try {
        root = JSON.parse(rootText!) as typeof root
    } catch {
        return false
    }
    if (root.issuer !== identity) return false
    if (typeof root.extra?.when !== 'string' || !root.extra.when.includes(nonce)) return false
    const key = await crypto.subtle.importKey('raw', fromBase64Url(identity) as BufferSource, { name: 'Ed25519' }, false, ['verify'])
    const message = new TextEncoder().encode(ROOT_DOMAIN + rootText!)
    return crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64Url(signature!) as BufferSource, message)
}

/**
 * Hold the answerer on `transport` to `pin`, with the grant `token` it
 * just issued: it must claim the remembered identity (or, at a first
 * meeting, any), and prove that claim. Only a proved identity is
 * remembered. Throws a `HostError` (`away`: something is there and is
 * not used; `lacking`: this browser cannot check a signature).
 */
export async function holdToPin(transport: Transport, token: string, pin: DaemonPin, where: { label: string; ws: string; audience: string }): Promise<string> {
    const { label, ws } = where
    const identity = await claimedIdentity(transport)
    if (!identity) throw new HostError('away', `${label} was found and not used: what answers at ${ws} does not say which daemon it is`)
    const pinned = pin.get()
    if (pinned && pinned !== identity) throw mismatch(where, identity, pinned)
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    let proved: boolean
    try {
        // A certificate over the grant just given, for this page's origin,
        // a minute long, with the nonce in a clause that narrows nothing.
        // It is checked and dropped: never redeemed, never kept.
        const reply = await brokerCertify(transport, token, { tag: 'origin', val: where.audience }, 60n, { when: `"pin-${nonce}" != ""`, allow: 'true' })
        proved = reply.tag === 'ok' && (await certificateProves(reply.val, identity, `pin-${nonce}`))
    } catch (error) {
        if (error instanceof DOMException && error.name === 'NotSupportedError') {
            throw new HostError('lacking', `this browser cannot check a daemon's signature (no Ed25519 in its Web Crypto), so ${label} is not used from it`)
        }
        proved = false
    }
    if (!proved) {
        throw new HostError('away', `${label} was found and not used: what answers at ${ws} says it is the daemon ${shortIdentity(identity)} and could not prove it`)
    }
    if (!pinned) pin.set(identity)
    return identity
}

/** The refusal for an answerer that claims another identity than the
 *  remembered one. */
export function mismatch(where: { label: string; ws: string }, claimed: string, pinned: string): HostError {
    return new HostError(
        'away',
        `${where.label} was found and not used: what answers at ${where.ws} is not the daemon this page first met there ` +
            `(it says it is ${shortIdentity(claimed)}; the page met ${shortIdentity(pinned)}). If icanhaz was set up anew on purpose, choose it again from the start`,
    )
}
