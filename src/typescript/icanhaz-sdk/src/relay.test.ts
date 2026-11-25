// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { relayTransport, type RelayPipe, type RelayStream } from './relay'

/** A pipe that records what each stream was sent, and lets a test answer. */
function recordingPipe(delays: number[] = []) {
    const streams: { first: Uint8Array; ended: boolean; sent: number[][]; on: Parameters<RelayPipe['open']>[1]; closed: boolean }[] = []
    const pipe: RelayPipe = {
        async open(first, on, options) {
            const stream = { first, ended: options?.end === true, sent: [] as number[][], on, closed: false }
            streams.push(stream)
            const out: RelayStream = {
                // Later sends may finish sooner: an IPC keeps no order.
                async write(bytes) {
                    await new Promise((resolve) => setTimeout(resolve, delays.shift() ?? 0))
                    stream.sent.push([...bytes])
                },
                async end() {
                    stream.ended = true
                },
                close() {
                    stream.closed = true
                },
            }
            return out
        },
    }
    return { pipe, streams }
}

describe('The relay transport', () => {
    it('sends one call whole and resolves with the whole reply', async () => {
        const { pipe, streams } = recordingPipe()
        const transport = relayTransport(pipe)
        const reply = transport.exchange(new Uint8Array([0, 1, 2]))
        await expect.poll(() => streams.length).toBe(1)
        expect([...streams[0]!.first]).toEqual([0, 1, 2])
        expect(streams[0]!.ended).toBe(true)
        streams[0]!.on.bytes(new Uint8Array([9]))
        streams[0]!.on.bytes(new Uint8Array([8, 7]))
        streams[0]!.on.end()
        expect([...(await reply)]).toEqual([9, 8, 7])
    })

    it('a call whose stream dies is a failure, not an empty reply', async () => {
        const { pipe, streams } = recordingPipe()
        const reply = relayTransport(pipe).exchange(new Uint8Array([0]))
        await expect.poll(() => streams.length).toBe(1)
        streams[0]!.on.error(new Error('the daemon went away'))
        await expect(reply).rejects.toThrow('the daemon went away')
    })

    it('keeps a stream’s sends in order whatever order the shell finishes them in', async () => {
        // The first write after the opening takes longest.
        const { pipe, streams } = recordingPipe([20, 0, 0])
        const duplex = await relayTransport(pipe).openDuplex()
        duplex.write(new Uint8Array([1]))
        duplex.write(new Uint8Array([2]))
        duplex.write(new Uint8Array([3]))
        duplex.write(new Uint8Array([4]))
        duplex.closeWrite()
        await expect.poll(() => streams[0]?.ended).toBe(true)
        // The opening bytes name the call; the rest follow as written.
        expect([...streams[0]!.first]).toEqual([1])
        expect(streams[0]!.sent).toEqual([[2], [3], [4]])
    })

    it('hears the daemon’s bytes, the early ones too, and its end', async () => {
        const { pipe, streams } = recordingPipe()
        const duplex = await relayTransport(pipe).openDuplex()
        duplex.write(new Uint8Array([1]))
        await expect.poll(() => streams.length).toBe(1)
        streams[0]!.on.bytes(new Uint8Array([5]))
        const heard: number[] = []
        let closed = false
        duplex.onBytes((bytes) => heard.push(...bytes))
        duplex.onClose(() => (closed = true))
        streams[0]!.on.bytes(new Uint8Array([6]))
        streams[0]!.on.end()
        expect(heard).toEqual([5, 6])
        expect(closed).toBe(true)
    })
})
