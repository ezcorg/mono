// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The page route's transport when the daemon dies (seen in the demo in a
 * real browser: the daemon killed under a save, and every call from then
 * on hung, neither failing nor done, so nothing was said over the note).
 *
 * A browser tells a failed connection in two events, `error` and then
 * `close` in a task of its own; a call made between the two starts the
 * next attempt. The sockets here are driven by hand to that order, which
 * Node's own WebSocket does not produce (the tests against a real daemon
 * passed all along).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Unreachable, WebSocketTransport } from '@joinezco/icanhaz-web'

class Socket extends EventTarget {
    static readonly OPEN = 1
    static made: Socket[] = []
    readyState = 0
    binaryType = ''
    sent = 0
    constructor(readonly url: string) {
        super()
        Socket.made.push(this)
    }
    send() {
        this.sent++
    }
    close() {
        this.readyState = 3
    }
    opens() {
        this.readyState = 1
        this.dispatchEvent(new Event('open'))
    }
    errors() {
        this.dispatchEvent(new Event('error'))
    }
    closes() {
        this.readyState = 3
        this.dispatchEvent(new Event('close'))
    }
}

/** Let what is queued run (a call reaches its socket). */
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
/** How a call stands now: `pending`, or how it settled. */
const standing = (call: Promise<unknown>) => Promise.race([call.then(() => 'done', (error) => (error instanceof Unreachable ? 'unreachable' : `failed: ${error}`)), turn().then(() => 'pending')])
const frame = new Uint8Array([0])

describe('The page route’s transport, when the daemon dies', () => {
    beforeEach(() => {
        Socket.made = []
        vi.stubGlobal('WebSocket', Socket)
    })
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.useRealTimers()
    })

    it('a call made between a failed attempt’s error and its close fails too: it does not hang', async () => {
        const transport = new WebSocketTransport('ws://127.0.0.1:7777')
        const first = transport.exchange(frame)
        await turn()
        Socket.made[0]!.errors()
        expect(await standing(first)).toBe('unreachable')

        // The next call starts the next attempt; only then does the first
        // attempt's `close` arrive.
        const second = transport.exchange(frame)
        await turn()
        expect(Socket.made).toHaveLength(2)
        Socket.made[0]!.closes()
        Socket.made[1]!.errors()
        Socket.made[1]!.closes()
        expect(await standing(second)).toBe('unreachable')
    })

    it('a call in flight fails when its socket closes, and a failed attempt’s late close fails nobody else’s', async () => {
        const transport = new WebSocketTransport('ws://127.0.0.1:7777')
        const lost = transport.exchange(frame)
        await turn()
        Socket.made[0]!.errors()
        await standing(lost)

        const carried = transport.exchange(frame)
        await turn()
        Socket.made[1]!.opens()
        await turn()
        expect(Socket.made[1]!.sent).toBeGreaterThan(0)
        // The first attempt's close, late: the open socket's call stands.
        Socket.made[0]!.closes()
        expect(await standing(carried)).toBe('pending')
        // Its own socket closing is what fails it.
        Socket.made[1]!.closes()
        expect(await standing(carried)).toBe('unreachable')
    })

    it('a port that accepts and never answers the upgrade fails the call after a bound', async () => {
        vi.useFakeTimers()
        const transport = new WebSocketTransport('ws://127.0.0.1:7777')
        const call = transport.exchange(frame)
        const outcome = call.then(() => 'done', (error) => (error instanceof Unreachable ? error.message : `failed: ${error}`))
        await vi.advanceTimersByTimeAsync(4000)
        expect(Socket.made[0]!.readyState).toBe(0)
        await vi.advanceTimersByTimeAsync(1500)
        expect(await outcome).toContain('nothing answered the WebSocket upgrade')
        // And the next call tries again, on a new socket.
        void transport.exchange(frame).catch(() => {})
        await vi.advanceTimersByTimeAsync(0)
        expect(Socket.made).toHaveLength(2)
    })
})
