# @joinezco/iroh-web

An iroh endpoint running in a browser worker, wrapped as the sync layer's
`Transport` (`@joinezco/storage`). Two browsers that hold a share link
reach each other through it, via a relay.

```ts
import { irohTransport } from '@joinezco/iroh-web'
import { replicate } from '@joinezco/storage'

const transport = await irohTransport({ secret: keptSecret }) // waits for a relay
keep(transport.secret)               // 32 bytes: the device key, both for iroh and for the vault
transport.identity                   // the endpoint id: Ed25519 public key, hex
transport.address                    // 'iroh:<id>;relay=https://…' : a link's peer= entry

replicate(log, transport, { channel: shareId, peers: linkPeers })
```

- `connect(address, channel)` opens a QUIC connection on ALPN
  `ezco/sync/0/<channel>` and returns a `Connection`: a `framedPort` (CBOR
  frames with a length prefix) over the connection's one bidirectional
  stream. `remote` is the peer's endpoint id, proven by the handshake. If
  the connect fails for any reason, the promise rejects with
  `code: 'ECONNREFUSED'`.
- `accept(channel)` listens on that channel's ALPN from the call until
  its reader stops, and yields the connections others open on it. A
  channel nobody is accepting is refused during the handshake.
- `close()` closes every connection, ends every `accept`, rejects pending
  calls with `ECONNREFUSED`, closes the endpoint and terminates the
  worker. The promise it returns resolves when all of that is done.
- `irohEndpoint(options)` is the same endpoint with its connections left
  as byte streams (`IrohStream`: `write`, `readable`, `close`, `remote`,
  `channel`), for callers that do their own framing.

Options:
- `secret`: 32 bytes; generated if absent.
- `relay`: one relay URL of ours instead of n0's public ones.
- `publish`: default false. If true, the endpoint id and home relay are
  published to n0's pkarr DNS at bind, so an address without `relay=`
  can reach it. It is off because the id is also the device key that
  signs versions: publishing would tell anyone holding a link or a signed
  version when, and roughly where, the device is online. Links always
  carry `relay=`.
- `onlineTimeout`: ms to wait for a relay, default 15 000. Without a relay
  the endpoint can't be reached, so the promise rejects.
- `connectTimeout`: ms, default 10 000.
- `readWindow`: bytes a connection may read from QUIC before the main
  thread takes them, default 8 MiB.
- `log`: iroh's tracing to the worker's console.
- `worker`: bring your own.

## Design

The worker (`src/endpoint.worker.ts`) owns the wasm endpoint, so QUIC, TLS
and the relay WebSocket never run on the main thread. Requests and replies
use the worker's own port (`src/protocol.ts`). Each connection gets a
`MessagePort` of its own, transferred to the main thread, which carries
that connection's bytes. A write resolves when QUIC has accepted the
bytes, which gives `framedPort`'s `ready()` the peer's flow control as
backpressure. Reads are credited: the worker keeps reading QUIC only while
fewer than `readWindow` bytes are waiting on the main thread. The main
thread returns credit as it takes each chunk, so a slow page leaves the
peer held back by QUIC's own flow control.

## Building

`build` (and `typecheck`, `test`) first run `scripts/build-wasm.sh`. It
builds the `iroh-web` crate for `wasm32-unknown-unknown` and runs
`wasm-bindgen` into `src/wasm/`. That directory is gitignored and copied
into `dist/wasm/`. This needs a Rust toolchain, so the package has to be
built inside the dev shell (`dev pnpm …`), with:

- the wasm target and clang for `ring` (the dev shell sets
  `CC_wasm32_unknown_unknown`);
- `wasm-bindgen-cli` at the version `Cargo.lock` pins
  (`cargo install wasm-bindgen-cli --version 0.2.114 --locked`); the
  script checks this.

Without `cargo` or `wasm-bindgen` on PATH, or with `IROH_WEB_SKIP_WASM=1`,
`build` skips the wasm, says so, and emits the TypeScript only (no worker,
no wasm: `irohTransport` rejects), so a workspace build that includes this
package (the editor's demo depends on it) passes without Rust.

The first build takes about a minute. After that, cargo has nothing to do
and the step takes under a second.

## Tests

    CHROMIUM_BIN=… dev pnpm --dir src/typescript/iroh-web test:run

These are browser tests (`*.browser.test.ts`, Chromium through Playwright)
with two transports, each in its own worker, talking through n0's public
relays. They need the network. Behind an HTTPS proxy that intercepts TLS,
Chromium rejects the relay's certificate (`ERR_CERT_AUTHORITY_INVALID`).
Run them with the proxy variables unset (`env -u HTTPS_PROXY -u
https_proxy -u HTTP_PROXY -u http_proxy …`) wherever the machine has a
direct route out. If no relay answers, the suite is skipped rather than
failed, and a warning says why.
