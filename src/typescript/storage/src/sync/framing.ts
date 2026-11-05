// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The port protocol over a byte stream.
 *
 * `peer()` posts structured messages; a `MessagePort` carries them as they
 * are. A stream of bytes (an iroh bi-stream, a WebRTC data channel, a TCP
 * socket to a daemon) cannot, so each message is framed: a four-byte
 * big-endian length, then the message as CBOR (`../cbor.ts`, the codec
 * snapshots already use). CBOR carries what the protocol sends (objects,
 * arrays, strings, numbers, and bytes without base64), and nothing in it
 * evaluates anything. Ports cannot cross a byte stream, so a message's
 * transferables are ignored: no request kind of the sync protocol sends one.
 *
 * Limits, so a peer cannot make this side spend without bound: a frame is
 * at most `MAX_FRAME` (4 MiB; the sync protocol sends bytes in chunks of
 * 1 MiB), arriving chunks are kept as they came and copied once, into the
 * frame, when it is whole; writes go one after another, and `ready()`
 * holds a stream's sender while more than `HIGH_WATER` is queued.
 */
import { decodeCbor, encodeCbor } from '../cbor.js'
import type { PortLike } from '../remote.js'

/** A bidirectional byte stream, as a transport's connection gives one. */
export interface ByteStream {
    /** May take `chunk` (transfer its buffer): `framedPort` never touches a
     *  frame once written. */
    write(chunk: Uint8Array): void | Promise<void>
    readonly readable: AsyncIterable<Uint8Array>
    close(): void
}

/** The largest frame either side sends or accepts. */
export const MAX_FRAME = 4 * 1024 * 1024

/** Queued bytes above which `ready()` waits. */
const HIGH_WATER = 1024 * 1024

type Listener = (event: MessageEvent) => void

/** A `PortLike` over `stream`. It reads from the stream once started
 *  (`start`, or a first `message` listener), and reports `close` when the
 *  stream ends or a peer breaks the framing. */
export function framedPort(stream: ByteStream): PortLike {
    const listeners = { message: new Set<Listener>(), close: new Set<Listener>() }
    let started = false
    let closed = false
    let writing: Promise<void> = Promise.resolve()
    let queued = 0
    let drained: (() => void)[] = []

    const dispatch = (type: 'message' | 'close', data?: unknown) => {
        for (const listener of [...listeners[type]]) listener({ data } as MessageEvent)
    }

    const hangUp = () => {
        if (closed) return
        closed = true
        stream.close()
        for (const wake of drained) wake()
        drained = []
        dispatch('close')
    }

    const read = async () => {
        // What has arrived, as it arrived, until a whole frame is there.
        const chunks: Uint8Array[] = []
        let held = 0
        /** The first `n` bytes held, removed from the queue, copied once. */
        const take = (n: number): Uint8Array => {
            const out = new Uint8Array(n)
            let at = 0
            while (at < n) {
                const chunk = chunks[0]
                const want = Math.min(n - at, chunk.length)
                out.set(chunk.subarray(0, want), at)
                at += want
                if (want === chunk.length) chunks.shift()
                else chunks[0] = chunk.subarray(want)
            }
            held -= n
            return out
        }
        const peekLength = (): number => {
            const head = new Uint8Array(4)
            let at = 0
            for (const chunk of chunks) {
                const want = Math.min(4 - at, chunk.length)
                head.set(chunk.subarray(0, want), at)
                at += want
                if (at === 4) break
            }
            return new DataView(head.buffer).getUint32(0)
        }
        try {
            for await (const chunk of stream.readable) {
                if (!chunk.length) continue
                chunks.push(chunk)
                held += chunk.length
                while (held >= 4) {
                    const length = peekLength()
                    if (length > MAX_FRAME) return hangUp()
                    if (held < 4 + length) break
                    take(4)
                    const frame = take(length)
                    if (!closed) dispatch('message', decodeCbor(frame))
                }
            }
        } catch {
            // A stream that fails, or a frame that is not CBOR: the end.
        }
        hangUp()
    }

    const start = () => {
        if (started) return
        started = true
        void read()
    }

    return {
        postMessage(message) {
            if (closed) return
            const body = encodeCbor(message)
            if (body.length > MAX_FRAME) throw new RangeError(`A message of ${body.length} bytes is over the frame limit`)
            const frame = new Uint8Array(4 + body.length)
            new DataView(frame.buffer).setUint32(0, body.length)
            frame.set(body, 4)
            // The length is taken now: a stream may transfer the frame's
            // buffer (a worker's port does), after which it reads 0.
            const size = frame.length
            queued += size
            // Writes in the order posted, each after the one before.
            writing = writing
                .then(() => stream.write(frame))
                .then(
                    () => {
                        queued -= size
                        if (queued <= HIGH_WATER) {
                            for (const wake of drained) wake()
                            drained = []
                        }
                    },
                    hangUp,
                )
        },
        ready() {
            if (closed || queued <= HIGH_WATER) return Promise.resolve()
            return new Promise<void>((resolve) => drained.push(resolve))
        },
        addEventListener(type, listener) {
            listeners[type].add(listener)
            if (type === 'message') start()
        },
        removeEventListener(type, listener) {
            listeners[type].delete(listener)
        },
        start,
        close: hangUp,
    }
}
