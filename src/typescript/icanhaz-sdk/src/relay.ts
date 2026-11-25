// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The daemon's transport over a pipe a shell provides (sdk.md, "eznote:
 * its Rust side on the daemon's socket").
 *
 * A webview cannot open a Unix socket, and its origin is no identity. So
 * a native shell's own side connects, proves who it is, and then only
 * carries byte streams: one per call, as the daemon's WebSocket and
 * WebTransport do. This is the page's end of that pipe as a `Transport`,
 * so everything above it (the files, the terminals, the model) is the
 * very code a browser page runs.
 */
import { Unreachable, type Duplex, type Transport } from '@joinezco/icanhaz-web'

/** One stream to the daemon, as the shell's side carries it. */
export interface RelayStream {
    /** Send bytes. Calls may be in flight together: the transport sends
     *  one at a time, in order. */
    write(bytes: Uint8Array): Promise<void>
    /** This direction is done (the call's parameters are sent). */
    end(): Promise<void>
    /** Abandon the stream. */
    close(): void
}

export interface RelayPipe {
    /** Open a stream with its first bytes, which name the interface the
     *  call is on: the shell's side reads them and carries only the
     *  interfaces a host is made of. With `end`, they are the whole call
     *  (one trip to the shell's side, not three, for the many small calls
     *  a file read is). `bytes` hears what the daemon sends,
     *  `end` that it is done, `error` that the stream (or the daemon) is
     *  gone. */
    open(first: Uint8Array, on: { bytes(bytes: Uint8Array): void; end(): void; error(error: Error): void }, options?: { end?: boolean }): Promise<RelayStream>
    /** The shell is closing. */
    close?(): void
}

export function relayTransport(pipe: RelayPipe): Transport {
    /** A stream whose sends go out one at a time, in the order asked: an
     *  IPC's calls in flight together may land in either order, and a
     *  wRPC frame cut in two the wrong way round is a broken call. The
     *  stream is opened by its first send. */
    const ordered = (on: Parameters<RelayPipe['open']>[1]) => {
        let stream: Promise<RelayStream> | null = null
        let tail: Promise<unknown> = Promise.resolve()
        const then = (send: (stream: RelayStream) => Promise<void>) => {
            const opened = stream
            if (!opened) return
            tail = tail.then(() => opened.then(send)).catch((error) => on.error(error instanceof Error ? error : new Unreachable(String(error))))
        }
        return {
            write(bytes: Uint8Array) {
                if (!stream) {
                    stream = pipe.open(bytes, on)
                    // A stream that does not open is the daemon not there.
                    stream.catch((error) => on.error(error instanceof Error ? error : new Unreachable(String(error))))
                    return
                }
                then((s) => s.write(bytes))
            },
            end: () => then((s) => s.end()),
            close: () => void stream?.then((s) => s.close()).catch(() => {}),
        }
    }

    return {
        kind: 'relay',
        // One call: its request out, its whole reply back.
        exchange(frame) {
            return new Promise<Uint8Array>((resolve, reject) => {
                const chunks: Uint8Array[] = []
                const failed = (error: unknown) => reject(error instanceof Error ? error : new Unreachable(String(error)))
                pipe.open(
                    frame,
                    {
                        bytes: (bytes) => void chunks.push(bytes),
                        end() {
                            const whole = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
                            let at = 0
                            for (const chunk of chunks) {
                                whole.set(chunk, at)
                                at += chunk.length
                            }
                            resolve(whole)
                        },
                        error: failed,
                    },
                    { end: true },
                ).catch(failed)
            })
        },
        // A streaming call: bytes both ways until either side is done.
        async openDuplex(): Promise<Duplex> {
            let onBytes: ((bytes: Uint8Array) => void) | undefined
            let onClose: (() => void) | undefined
            const early: Uint8Array[] = []
            let closed = false
            const close = () => {
                if (closed) return
                closed = true
                onClose?.()
            }
            const out = ordered({
                bytes(bytes) {
                    if (onBytes) onBytes(bytes)
                    else early.push(bytes)
                },
                end: close,
                error: close,
            })
            return {
                write: (bytes) => out.write(bytes),
                onBytes(cb) {
                    onBytes = cb
                    for (const bytes of early.splice(0)) cb(bytes)
                },
                onClose(cb) {
                    onClose = cb
                    if (closed) cb()
                },
                closeWrite: () => out.end(),
                close() {
                    out.close()
                    close()
                },
            }
        },
        close() {
            pipe.close?.()
        },
    }
}
