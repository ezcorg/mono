// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Two endpoints, each in a worker of its own, reaching each other through
 * n0's public relays: what two browsers holding a share link do. These need
 * the network (HTTPS and a WebSocket to n0's relays); without it, the suite
 * is skipped, not failed, with the reason (no CI job runs it).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { deviceTransport, irohEndpoint, irohTransport, type IrohTransport } from './index.js'
import { ed25519 } from '@noble/curves/ed25519'
import { bytesToHex } from '@noble/hashes/utils'
import { memoryVfs, replicate, VersionLog, type Connection } from '@joinezco/storage'

/** The next message on `port`. */
const nextMessage = (port: Connection) =>
    new Promise<unknown>((resolve) => {
        const listener = (event: MessageEvent) => {
            port.removeEventListener('message', listener)
            resolve(event.data)
        }
        port.addEventListener('message', listener)
    })

const closed = (port: Connection) => new Promise<void>((resolve) => port.addEventListener('close', () => resolve()))

// Two endpoints, bound before the suite is declared, so that a machine
// without a route to a relay skips it.
const [first, second] = await Promise.allSettled([irohTransport(), irohTransport()])
const unreachable = [first, second].find((result) => result.status === 'rejected')?.reason as Error | undefined
if (unreachable) {
    for (const result of [first, second]) if (result.status === 'fulfilled') void result.value.close()
    console.warn(
        `Skipping the iroh relay suite: no relay answered (${unreachable.message}). ` +
            'It needs HTTPS and WebSockets to n0.iroh.link; behind a TLS-intercepting proxy, unset HTTPS_PROXY and HTTP_PROXY.',
    )
}

describe.skipIf(!!unreachable)('irohTransport, two workers through a public relay', () => {
    const alice = (first as PromiseFulfilledResult<IrohTransport>).value
    const bob = (second as PromiseFulfilledResult<IrohTransport>).value
    console.log(`relay answered: alice in ${alice?.onlineMs} ms, bob in ${bob?.onlineMs} ms; bob at ${bob?.address}`)

    afterAll(async () => {
        await Promise.all([alice?.close(), bob?.close()])
    })

    it('has an identity, a secret and an address with a relay', () => {
        expect(alice.identity).toMatch(/^[0-9a-f]{64}$/)
        expect(alice.secret).toBeInstanceOf(Uint8Array)
        expect(alice.secret.length).toBe(32)
        expect(alice.address).toMatch(new RegExp(`^iroh:${alice.identity};relay=https?://`))
        expect(bob.identity).not.toBe(alice.identity)
    })

    it('is the Ed25519 key of its secret, as the vault’s device key is', () => {
        // iroh's secret is an Ed25519 seed and its id the public key in hex,
        // so one 32-byte secret is both the endpoint and the vault's
        // `deviceKey(seed)` (whose id is the same key in base64url).
        expect(bytesToHex(ed25519.getPublicKey(alice.secret))).toBe(alice.identity)
    })

    it('connects by address on a channel, and carries messages both ways', async () => {
        // Listening starts with the call to `accept`.
        const incoming = bob.accept('share-1')[Symbol.asyncIterator]()
        const accepted = incoming.next()

        const started = performance.now()
        const toBob = await alice.connect(bob.address, 'share-1')
        const connectMs = Math.round(performance.now() - started)
        const { value: fromAlice } = await accepted
        console.log(`connect (QUIC handshake through the relay, stream opened): ${connectMs} ms`)
        if (!fromAlice) throw new Error('bob accepted nothing')

        expect(toBob.remote).toBe(bob.identity)
        expect(toBob.channel).toBe('share-1')
        expect(fromAlice.remote).toBe(alice.identity)
        expect(fromAlice.channel).toBe('share-1')

        // Structured messages both ways (framed as CBOR on the stream).
        const heardByBob = nextMessage(fromAlice)
        toBob.postMessage({ id: 1, method: 'heads', args: ['notes/plan.md'] })
        expect(await heardByBob).toEqual({ id: 1, method: 'heads', args: ['notes/plan.md'] })

        const heardByAlice = nextMessage(toBob)
        fromAlice.postMessage({ id: 1, value: { hello: 'alice' } })
        expect(await heardByAlice).toEqual({ id: 1, value: { hello: 'alice' } })

        // A megabyte of bytes: many QUIC chunks, one frame, intact.
        const big = new Uint8Array(1024 * 1024).map((_, i) => i % 251)
        const bigStarted = performance.now()
        const heardBig = nextMessage(fromAlice)
        toBob.postMessage({ bytes: big })
        await toBob.ready?.()
        const got = (await heardBig) as { bytes: Uint8Array }
        console.log(`1 MiB through the relay: ${Math.round(performance.now() - bigStarted)} ms`)
        expect(got.bytes.length).toBe(big.length)
        expect(got.bytes).toEqual(big)

        // Alice hangs up; bob hears it.
        const bobHearsClose = closed(fromAlice)
        toBob.close?.()
        await bobHearsClose
        await incoming.return?.()
    })

    it('refuses a channel nobody listens on', async () => {
        await expect(alice.connect(bob.address, 'not-served')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    })

    it('replicates two version logs over it, both ways, on a share’s channel', async () => {
        const waitFor = async (check: () => Promise<boolean>, ms = 30_000) => {
            const until = performance.now() + ms
            while (!(await check())) {
                if (performance.now() > until) throw new Error('timed out waiting')
                await new Promise((resolve) => setTimeout(resolve, 50))
            }
        }
        // Two memory vaults, each log signed as its endpoint (unsigned
        // versions here: the device key's signature is the vault's concern).
        const a = new VersionLog(memoryVfs({ 'notes/plan.md': 'ship it' }))
        const b = new VersionLog(memoryVfs())
        await a.head('notes/plan.md')

        const started = performance.now()
        const ra = replicate(a, alice, { channel: 'share-2' })
        const rb = replicate(b, bob, { channel: 'share-2', peers: [alice.address] })
        try {
            await waitFor(async () => (await b.fs.exists('notes/plan.md')) && (await b.fs.readFile('notes/plan.md')) === 'ship it')
            console.log(`first file replicated through the relay: ${Math.round(performance.now() - started)} ms`)

            // Bob's write reaches alice over the same connection.
            await b.put('notes/plan.md', (await b.head('notes/plan.md'))!.id, 'ship it on Friday')
            await waitFor(async () => (await a.fs.readFile('notes/plan.md')) === 'ship it on Friday')
            await ra.idle()
            await rb.idle()
            expect((await a.head('notes/plan.md'))?.id).toBe((await b.head('notes/plan.md'))?.id)
            expect((await a.history('notes/plan.md')).map((v) => v.id)).toEqual((await b.history('notes/plan.md')).map((v) => v.id))
        } finally {
            ra.close()
            rb.close()
        }
    })

    it('ends accept and refuses connect once closed', async () => {
        const carol = await irohTransport()
        const incoming = carol.accept()[Symbol.asyncIterator]()
        const next = incoming.next()
        // A connect in flight when it closes is rejected, not left hanging.
        const inFlight = expect(carol.connect(bob.address, 'nobody-here')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
        await carol.close()
        expect(await next).toEqual({ value: undefined, done: true })
        await inFlight
        await expect(carol.connect(bob.address)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    })

    it('holds a fast sender while the reader is slow (read credit, then QUIC flow control)', async () => {
        const MiB = 1024 * 1024
        const reader = await irohEndpoint({ readWindow: MiB / 4 })
        const writer = await irohEndpoint()
        try {
            const incoming = reader.accept('slow')[Symbol.asyncIterator]()
            const outgoing = await writer.connect(reader.address, 'slow')
            const stream = (await incoming.next()).value
            if (!stream) throw new Error('nothing accepted')

            // 6 MiB offered, nothing read: the writer's writes stop
            // resolving once the window and QUIC's are full.
            const total = 6 * MiB
            const chunk = MiB / 4
            let sent = 0
            const sending = (async () => {
                while (sent < total) {
                    await outgoing.write(new Uint8Array(chunk).fill(sent / chunk))
                    sent += chunk
                }
            })()
            await new Promise((resolve) => setTimeout(resolve, 3_000))
            const held = sent
            console.log(`with nobody reading, the writer stalled after ${(held / MiB).toFixed(2)} MiB of ${total / MiB}`)
            expect(held).toBeLessThan(total / 2)

            // Reading again lets all of it through, in order.
            let got = 0
            for await (const bytes of stream.readable) {
                expect(bytes[0]).toBe(Math.floor(got / chunk))
                got += bytes.length
                if (got >= total) break
            }
            await sending
            expect(got).toBe(total)
        } finally {
            await Promise.all([reader.close(), writer.close()])
        }
    })

    it('is named by the device key (deviceTransport), and reached back by the key alone', async () => {
        // Bob connects by Carol's address; Carol, who never saw Bob's
        // address, connects back by his device key: iroh holds his path
        // from his connection, or he is homed on her relay.
        const carol = deviceTransport(await irohTransport())
        const dave = deviceTransport(await irohTransport())
        try {
            const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
            expect(carol.identity).toBe(base64url(ed25519.getPublicKey(carol.iroh.secret)))
            const incoming = carol.accept('keyed')[Symbol.asyncIterator]()
            const back = dave.accept('keyed-back')[Symbol.asyncIterator]()
            const toCarol = await dave.connect(carol.address, 'keyed')
            const fromDave = (await incoming.next()).value!
            expect(toCarol.remote).toBe(carol.identity)
            expect(fromDave.remote).toBe(dave.identity)
            const toDave = await carol.connect(fromDave.remote, 'keyed-back')
            const fromCarol = (await back.next()).value!
            expect(fromCarol.remote).toBe(carol.identity)
            const heard = nextMessage(fromCarol)
            toDave.postMessage({ hello: 'dave' })
            expect(await heard).toEqual({ hello: 'dave' })
            await Promise.all([incoming.return?.(), back.return?.()])
        } finally {
            await Promise.all([carol.close(), dave.close()])
        }
    })

    // Last: it closes alice, so that no two endpoints hold one key at once.
    it('keeps an identity across sessions with the secret the host kept', async () => {
        const secret = alice.secret
        await alice.close()
        const again = await irohTransport({ secret })
        try {
            expect(again.identity).toBe(alice.identity)
            expect(again.address.startsWith(`iroh:${alice.identity};relay=`)).toBe(true)
        } finally {
            await again.close()
        }
    })
})
