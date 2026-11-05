// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What the main thread and the endpoint's worker say to each other.
 *
 * The worker owns the wasm endpoint, so nothing the endpoint does (QUIC's
 * crypto, the relay's WebSocket, the handshake) runs on the main thread.
 * Two kinds of channel join them:
 *
 * - **The worker itself** carries requests, each answered once by `id`
 *   (`bind`, `connect`, `listen`, `unlisten`, `close`), and one event,
 *   `incoming`, for a connection another endpoint opened.
 * - **A `MessagePort` per connection**, transferred with `connect`'s answer
 *   or with `incoming`, carries that connection's bytes, so connections never
 *   share a queue and closing one is closing its port.
 */

/** Main thread to worker. */
export type Request =
    | {
          id: number
          op: 'bind'
          secret?: Uint8Array
          relay?: string
          publish: boolean
          onlineTimeout: number
          connectTimeout: number
          readWindow: number
          log?: string
      }
    | { id: number; op: 'connect'; address: string; channel: string }
    | { id: number; op: 'listen'; channel: string }
    | { id: number; op: 'unlisten'; channel: string }
    | { id: number; op: 'close' }

/** A request before it is numbered. */
export type Ask = Request extends infer R ? (R extends Request ? Omit<R, 'id'> : never) : never

/** What `bind` answers. */
export interface Bound {
    identity: string
    address: string
    secret: Uint8Array
    /** How long the relay took to answer, from bind. */
    onlineMs: number
}

/** A connection handed over: `connect`'s answer, and `incoming`'s. */
export interface Wired {
    remote: string
    channel: string
    port: MessagePort
}

/** Worker to main thread. */
export type Reply =
    | { id: number; ok: true; value: unknown }
    | { id: number; ok: false; error: string }
    | ({ event: 'incoming' } & Wired)

/** On a connection's port, main thread to worker. `write` is answered by
 *  `written` (or `failed`) with its `seq`, once QUIC has taken the bytes:
 *  that is the write's backpressure. `consumed` returns read credit: the
 *  worker has at most `readWindow` bytes in flight to the main thread that
 *  it has not been told were taken, and stops reading QUIC at that, so the
 *  peer's own flow control holds the rest. */
export type ToWorker = { write: Uint8Array; seq: number } | { consumed: number } | { close: true }

/** On a connection's port, worker to main thread. `end` is the last
 *  message: the peer finished, the connection closed or failed (`error`). */
export type FromWorker =
    | { data: Uint8Array }
    | { written: number }
    | { failed: number; error: string }
    | { end: true; error?: string }
