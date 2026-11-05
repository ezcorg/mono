// SPDX-License-Identifier: AGPL-3.0-only
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { Connection, Transport } from '@joinezco/storage'
import { attachRelay, isLocalRequest, isLoopback, RELAY_PATH, type Relay } from './ws-relay'
import { wsTransport } from './src/demo/ws'

/**
 * The dev server's relay (`ws-relay.ts`) on a server of its own, reached by
 * raw sockets (the wire as it is) and by the page's transport
 * (`src/demo/ws.ts`, over Node's own `WebSocket`, as a page uses the
 * browser's). The scenario suite drives it from two browsers.
 */

let server: Server
let relay: Relay
let url: string
const opened: { close(): void }[] = []

afterEach(async () => {
    for (const thing of opened.splice(0)) thing.close()
    server?.closeAllConnections()
    await new Promise<void>((resolve) => server?.close(() => resolve()))
})

async function start() {
    server = createServer((_, res) => res.writeHead(404).end())
    relay = attachRelay(server)
    // Vite answers its own (HMR) upgrades; here nobody does, so another
    // path's upgrade is turned away rather than left hanging.
    server.on('upgrade', (req, socket) => {
        if (!req.url?.startsWith(RELAY_PATH)) socket.destroy()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${RELAY_PATH}`
}

/** A raw socket that has said hello as `identity`, and what it hears. */
async function raw(identity: string) {
    const socket = new WebSocket(url)
    opened.push({ close: () => socket.close() })
    const heard: { text?: Record<string, unknown>; bytes?: Buffer }[] = []
    socket.on('message', (data, isBinary) => heard.push(isBinary ? { bytes: data as Buffer } : { text: JSON.parse(String(data)) }))
    await new Promise((resolve) => socket.once('open', resolve))
    socket.send(JSON.stringify({ t: 'hello', identity }))
    await until(() => heard.some((h) => h.text?.t === 'welcome'))
    const next = async (t: string) => {
        await until(() => heard.some((h) => h.text?.t === t))
        return heard.splice(heard.findIndex((h) => h.text?.t === t), 1)[0].text!
    }
    const nextBytes = async () => {
        await until(() => heard.some((h) => h.bytes))
        return heard.splice(heard.findIndex((h) => h.bytes), 1)[0].bytes!
    }
    return { socket, heard, next, nextBytes }
}

async function until(condition: () => boolean, timeout = 3000) {
    const t0 = Date.now()
    while (!condition()) {
        if (Date.now() - t0 > timeout) throw new Error('timed out')
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
}

const frame = (id: number, payload: string) => Buffer.concat([Buffer.from([0, 0, 0, id]), Buffer.from(payload)])

describe('the relay, on the wire', () => {
    it('opens a connection to the identity named, forwards bytes both ways untouched, and closes it', async () => {
        await start()
        const alice = await raw('alice')
        const bob = await raw('bob')
        alice.socket.send(JSON.stringify({ t: 'open', ref: 7, to: 'bob', channel: 'share-1' }))
        const incoming = await bob.next('incoming')
        const answer = await alice.next('opened')
        expect(incoming).toEqual({ t: 'incoming', id: answer.id, from: 'alice', channel: 'share-1' })
        expect(answer.ref).toBe(7)
        const id = answer.id as number

        alice.socket.send(frame(id, 'to bob'))
        expect((await bob.nextBytes()).subarray(4).toString()).toBe('to bob')
        bob.socket.send(frame(id, 'to alice'))
        expect((await alice.nextBytes()).subarray(4).toString()).toBe('to alice')
        expect(relay.stats()).toEqual({ sockets: 2, connections: 1 })

        bob.socket.send(JSON.stringify({ t: 'close', id }))
        expect(await alice.next('close')).toEqual({ t: 'close', id })
        expect(relay.stats().connections).toBe(0)
        // Bytes on a closed connection go nowhere.
        alice.socket.send(frame(id, 'late'))
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(bob.heard.some((h) => h.bytes)).toBe(false)
    })

    it('refuses an open to an identity nobody holds, and frames before a hello', async () => {
        await start()
        const alice = await raw('alice')
        alice.socket.send(JSON.stringify({ t: 'open', ref: 1, to: 'carol', channel: '' }))
        expect(await alice.next('refused')).toMatchObject({ t: 'refused', ref: 1 })

        const stranger = new WebSocket(url)
        opened.push({ close: () => stranger.close() })
        await new Promise((resolve) => stranger.once('open', resolve))
        const code = new Promise((resolve) => stranger.once('close', (c) => resolve(c)))
        stranger.send(JSON.stringify({ t: 'open', ref: 1, to: 'alice' }))
        expect(await code).toBe(1008)
    })

    it('closes every connection of a socket that goes, and the other ends hear it', async () => {
        await start()
        const alice = await raw('alice')
        const bob = await raw('bob')
        const carol = await raw('carol')
        alice.socket.send(JSON.stringify({ t: 'open', ref: 1, to: 'bob' }))
        alice.socket.send(JSON.stringify({ t: 'open', ref: 2, to: 'carol' }))
        const toBob = (await bob.next('incoming')).id
        const toCarol = (await carol.next('incoming')).id
        alice.socket.close()
        expect(await bob.next('close')).toEqual({ t: 'close', id: toBob })
        expect(await carol.next('close')).toEqual({ t: 'close', id: toCarol })
        await until(() => relay.stats().sockets === 2)
        expect(relay.stats().connections).toBe(0)
    })

    it('refuses an identity already held, and keeps it with its holder', async () => {
        await start()
        const first = await raw('alice')
        const second = new WebSocket(url)
        opened.push({ close: () => second.close() })
        await new Promise((resolve) => second.once('open', resolve))
        const code = new Promise((resolve) => second.once('close', (c) => resolve(c)))
        second.send(JSON.stringify({ t: 'hello', identity: 'alice' }))
        expect(await code).toBe(4001)
        expect(first.socket.readyState).toBe(WebSocket.OPEN)
        expect(relay.stats().sockets).toBe(1)
    })

    it('does not let a third socket send on, or close, another pair’s connection', async () => {
        await start()
        const alice = await raw('alice')
        const bob = await raw('bob')
        const mallory = await raw('mallory')
        alice.socket.send(JSON.stringify({ t: 'open', ref: 1, to: 'bob', channel: 'c' }))
        const id = (await alice.next('opened')).id as number
        await bob.next('incoming')
        mallory.socket.send(frame(id, 'injected'))
        mallory.socket.send(JSON.stringify({ t: 'close', id }))
        await new Promise((resolve) => setTimeout(resolve, 100))
        expect(alice.heard.some((h) => h.bytes || h.text?.t === 'close')).toBe(false)
        expect(bob.heard.some((h) => h.bytes || h.text?.t === 'close')).toBe(false)
        expect(relay.stats().connections).toBe(1)
        alice.socket.send(frame(id, 'still open'))
        expect((await bob.nextBytes()).subarray(4).toString()).toBe('still open')
    })

    it('refuses an upgrade from another site’s page, or naming another host', async () => {
        await start()
        const refused = (options: WebSocket.ClientOptions) =>
            new Promise<number | 'open'>((resolve) => {
                const socket = new WebSocket(url, options)
                socket.once('open', () => (socket.close(), resolve('open')))
                socket.once('unexpected-response', (_, response) => (resolve(response.statusCode ?? 0), socket.terminate()))
                socket.once('error', () => resolve(0))
            })
        expect(await refused({ origin: 'https://evil.example' })).toBe(403)
        expect(await refused({ headers: { host: 'attacker.example' } })).toBe(403)
        expect(await refused({ headers: { host: 'attacker.example:5173' }, origin: 'http://127.0.0.1:5173' })).toBe(403)
        // The demo's own pages, by each loopback name.
        expect(await refused({ origin: 'http://127.0.0.1:5173' })).toBe('open')
        expect(await refused({ origin: 'http://localhost:5173', headers: { host: 'localhost:5173' } })).toBe('open')
        expect(await refused({ origin: 'http://[::1]:5173', headers: { host: '[::1]:5173' } })).toBe('open')
        expect(isLocalRequest({ host: '127.0.0.1:5173' })).toBe(true)
        expect(isLocalRequest({ host: '127.0.0.1.evil.example' })).toBe(false)
        expect(isLocalRequest({ host: '127.0.0.1:5173', origin: 'http://localhost.evil.example' })).toBe(false)
        expect(isLocalRequest({ host: '127.0.0.1:5173', origin: 'null' })).toBe(false)
        expect(isLocalRequest({})).toBe(false)
    })

    it('takes upgrades from loopback only, and passes other paths by', async () => {
        expect(isLoopback('127.0.0.1')).toBe(true)
        expect(isLoopback('::ffff:127.0.0.1')).toBe(true)
        expect(isLoopback('::1')).toBe(true)
        expect(isLoopback('192.168.1.4')).toBe(false)
        expect(isLoopback('::ffff:10.0.0.1')).toBe(false)
        expect(isLoopback(undefined)).toBe(false)
        await start()
        const elsewhere = new WebSocket(url.replace(RELAY_PATH, '/__other'))
        const failed = await new Promise((resolve) => {
            elsewhere.once('open', () => resolve(false))
            elsewhere.once('error', () => resolve(true))
        })
        elsewhere.terminate()
        expect(failed).toBe(true)
    })
})

describe('the page’s transport over the relay', () => {
    const transports: Transport[] = []
    afterEach(() => {
        for (const t of transports.splice(0)) t.close()
    })
    const make = async (id: string) => {
        const t = await wsTransport({ id }, url)
        transports.push(t)
        return t
    }
    const first = async (t: Transport, channel: string) => {
        for await (const connection of t.accept(channel)) return connection
        throw new Error('accept ended')
    }
    const messages = (connection: Connection) => {
        const got: unknown[] = []
        connection.addEventListener('message', (event) => got.push(event.data))
        return got
    }

    it('connects by address or bare identity, on a channel, and carries structured values with bytes', async () => {
        await start()
        const alice = await make('alice')
        const bob = await make('bob')
        expect(alice.address).toBe('ws:alice')

        const accepted = first(bob, 'share-1')
        const there = await alice.connect('ws:bob', 'share-1')
        const here = await accepted
        expect([there.remote, there.channel, here.remote, here.channel]).toEqual(['bob', 'share-1', 'alice', 'share-1'])

        // Sent before the other end listens: held until it starts, as a
        // MessagePort holds them.
        there.postMessage({ id: 1, method: 'files.read', args: [new Uint8Array([1, 2, 3]), null, { deep: [true, 'x'] }] })
        await new Promise((resolve) => setTimeout(resolve, 30))
        const got = messages(here)
        await until(() => got.length === 1)
        expect(got[0]).toEqual({ id: 1, method: 'files.read', args: [new Uint8Array([1, 2, 3]), null, { deep: [true, 'x'] }] })

        const back = messages(there)
        here.postMessage({ id: 1, result: 'ok' })
        await until(() => back.length === 1)
        expect(back[0]).toEqual({ id: 1, result: 'ok' })

        // Live mode connects by the key alone.
        const live = first(alice, 'live-1')
        await bob.connect('alice', 'live-1')
        expect((await live).remote).toBe('bob')
    })

    it('hands `accept` no connection closed before it was taken', async () => {
        // Bob's reader of the channel starts late (a joiner's live mode
        // starts after the note opens); a connection to him closed meanwhile
        // was taken anyway, its close heard by no one, and live mode held it
        // as Alice's connection for ever (timing-fast-away-stays-counted).
        await start()
        const alice = await make('alice')
        const bob = await make('bob')
        const gone = await alice.connect('bob', 'live-1')
        const kept = await alice.connect('bob', 'live-1')
        gone.close?.()
        // Bob's socket hears the relay in order: once a connection opened
        // after the close is in, so is the close.
        const probe = first(bob, 'probe')
        await alice.connect('bob', 'probe')
        await probe
        const taken = await first(bob, 'live-1')
        const got = messages(taken)
        kept.postMessage('still here')
        await until(() => got.length === 1)
        expect(got).toEqual(['still here'])
    })

    it('refuses a connection nobody answers, or to itself, ECONNREFUSED', async () => {
        await start()
        const alice = await make('alice')
        await expect(alice.connect('ws:nobody', 'x')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
        await expect(alice.connect('ws:alice', 'x')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    })

    it('hands `accept` only its own channel’s connections, and ends it when the transport closes', async () => {
        await start()
        const alice = await make('alice')
        const bob = await make('bob')
        const onA: Connection[] = []
        const reading = (async () => {
            for await (const connection of bob.accept('a')) onA.push(connection)
            return 'ended'
        })()
        await alice.connect('ws:bob', 'b')
        await alice.connect('ws:bob', 'a')
        await until(() => onA.length === 1)
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(onA.map((c) => c.channel)).toEqual(['a'])
        // The 'b' connection waits for its own reader.
        expect((await first(bob, 'b')).channel).toBe('b')
        bob.close()
        expect(await reading).toBe('ended')
    })

    it('says hello again while a reloaded page’s old socket still holds the identity', async () => {
        await start()
        const old = await raw('alice')
        setTimeout(() => old.socket.close(), 400)
        const again = await make('alice')
        expect(again.identity).toBe('alice')
    })

    it('says close to the other end when a connection closes, and when a transport goes', async () => {
        await start()
        const alice = await make('alice')
        const bob = await make('bob')
        const carol = await make('carol')

        const a = first(bob, 'c')
        const there = await alice.connect('ws:bob', 'c')
        const here = await a
        let heard = 0
        here.addEventListener('close', () => heard++)
        there.close?.()
        await until(() => heard === 1)

        const b = first(carol, 'c')
        await alice.connect('ws:carol', 'c')
        const carols = await b
        let carolHeard = 0
        carols.addEventListener('close', () => carolHeard++)
        alice.close()
        await until(() => carolHeard === 1)
        await expect(alice.connect('ws:bob')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    })

    it('rejects when the relay does not answer', async () => {
        await start()
        await expect(wsTransport({ id: 'alice' }, url.replace(RELAY_PATH, '/__nothing'))).rejects.toThrow(/did not answer/)
    })
})
