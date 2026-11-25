// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The page's pin over a faked answerer (host review 24, HF10): what a
 * program holding the daemon's port can say, and that none of it passes
 * for the daemon the page first met. Certificates here are made as the
 * daemon makes them (`ezcap`'s `cert.rs`), by keys of the test's own;
 * that the format is the real daemon's is `pin.daemon.test.ts`'s to show.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Transport } from '@joinezco/icanhaz-web'

/** What the answerer says to the two calls the pin makes. */
const answerer = {
    identity: async (): Promise<string> => '',
    certify: async (_token: string, _when: string): Promise<{ tag: 'ok'; val: string } | { tag: 'err'; val: { tag: 'not-authorized' } }> => ({ tag: 'err', val: { tag: 'not-authorized' } }),
}
vi.mock('@joinezco/icanhaz-web', () => ({
    brokerIdentity: () => answerer.identity(),
    brokerCertify: (_t: unknown, token: string, _audience: unknown, _ttl: bigint, extra: { when: string }) => answerer.certify(token, extra.when),
}))
const { certificateProves, holdToPin } = await import('./pin')

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** A daemon's key, and certificates signed by it as the daemon signs them. */
async function daemonKey() {
    const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const identity = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
    /** A certificate whose root says `issuer` and carries `when`. */
    const certify = async (when: string, issuer = identity) => {
        const root = JSON.stringify({ instance: 'grant-1', issuer, audience: { origin: 'http://localhost:5184' }, expires: 0, extra: { when, allow: null } })
        const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(`ezco:ezcap/cert@1 root\n${root}`)))
        return `ezcap1.${b64url(new TextEncoder().encode(`{"root":${root},"signature":"${b64url(signature)}","links":[]}`))}`
    }
    return { identity, certify }
}

const where = { label: 'icanhaz on this computer', ws: 'ws://127.0.0.1:7777', audience: 'http://localhost:5184' }
const transport = {} as Transport
function memory(first: string | null = null) {
    let kept = first
    return { get: () => kept, set: (identity: string) => void (kept = identity) }
}

describe('A page holds the daemon to the identity it first met', () => {
    let real: Awaited<ReturnType<typeof daemonKey>>
    beforeEach(async () => {
        real = await daemonKey()
        answerer.identity = async () => real.identity
        answerer.certify = async (_token, when) => ({ tag: 'ok', val: await real.certify(when) })
    })

    it('the first daemon met is remembered once it has proved its key, and accepted again', async () => {
        const pin = memory()
        expect(await holdToPin(transport, 'token', pin, where)).toBe(real.identity)
        expect(pin.get()).toBe(real.identity)
        expect(await holdToPin(transport, 'token', pin, where)).toBe(real.identity)
    })

    it('an answerer that says it is another daemon is not used, and not remembered in its place', async () => {
        const pin = memory(real.identity)
        const other = await daemonKey()
        answerer.identity = async () => other.identity
        answerer.certify = async (_token, when) => ({ tag: 'ok', val: await other.certify(when) })
        await expect(holdToPin(transport, 'token', pin, where)).rejects.toMatchObject({ outcome: 'away', message: expect.stringContaining('is not the daemon this page first met there') })
        expect(pin.get()).toBe(real.identity)
    })

    it('a squatter that copies the daemon’s identity cannot prove it, whatever it answers', async () => {
        // The identity is public (the daemon prints it, and says it to
        // anyone who asks): saying it is not being it.
        const squatter = await daemonKey()
        const old = await real.certify('"pin-0000" != ""')
        const answers: Record<string, (when: string) => Promise<{ tag: 'ok'; val: string } | { tag: 'err'; val: { tag: 'not-authorized' } }>> = {
            'refuses to certify': async () => ({ tag: 'err', val: { tag: 'not-authorized' } }),
            'answers with no certificate': async () => ({ tag: 'ok', val: 'ezcap1.e30' }),
            'signs with its own key under the daemon’s name': async (when) => ({ tag: 'ok', val: await squatter.certify(when, real.identity) }),
            'signs as itself': async (when) => ({ tag: 'ok', val: await squatter.certify(when) }),
            'replays a certificate the daemon once made': async () => ({ tag: 'ok', val: old }),
        }
        for (const [what, certify] of Object.entries(answers)) {
            for (const pin of [memory(real.identity), memory()]) {
                const before = pin.get()
                answerer.certify = (_token, when) => certify(when)
                await expect(holdToPin(transport, 'token', pin, where), what).rejects.toMatchObject({ outcome: 'away', message: expect.stringContaining('could not prove it') })
                // Nothing is remembered of it, at a first meeting either.
                expect(pin.get(), what).toBe(before)
            }
        }
    })

    it('an answerer that names no daemon is not used', async () => {
        answerer.identity = async () => 'not a key'
        await expect(holdToPin(transport, 'token', memory(), where)).rejects.toMatchObject({ outcome: 'away', message: expect.stringContaining('does not say which daemon it is') })
        answerer.identity = () => Promise.reject(new Error('closed'))
        await expect(holdToPin(transport, 'token', memory(real.identity), where)).rejects.toMatchObject({ outcome: 'away' })
    })

    it('a certificate proves only its issuer, its nonce, and an unattenuated root', async () => {
        const cert = await real.certify('"pin-abc" != ""')
        expect(await certificateProves(cert, real.identity, 'pin-abc')).toBe(true)
        expect(await certificateProves(cert, real.identity, 'pin-abd')).toBe(false)
        const other = await daemonKey()
        expect(await certificateProves(cert, other.identity, 'pin-abc')).toBe(false)
        // A root changed after signing (the nonce swapped in).
        const text = atob(cert.slice(7).replace(/-/g, '+').replace(/_/g, '/'))
        const forged = `ezcap1.${b64url(new TextEncoder().encode(text.replace('pin-abc', 'pin-xyz')))}`
        expect(await certificateProves(forged, real.identity, 'pin-xyz')).toBe(false)
        // Links appended by anyone prove nothing about the root's nonce
        // being this page's: not accepted.
        const linked = `ezcap1.${b64url(new TextEncoder().encode(text.replace('"links":[]', '"links":[{"extra":{"when":"\\"pin-abc\\" != \\"\\"","allow":null},"by":"x","signature":"y"}]')))}`
        expect(await certificateProves(linked, real.identity, 'pin-abc')).toBe(false)
        expect(await certificateProves('not a certificate', real.identity, 'pin-abc')).toBe(false)
    })
})
