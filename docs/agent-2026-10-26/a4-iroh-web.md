# A4: `iroh-web`, iroh in the browser as the sync layer's first network transport

Stream A4, branch `wip/a4-iroh` (rebased onto `agent/editor-2026-10-26` at
80c7cdd, after the sync layer landed).

**Result.** It works. Two endpoints, each in its own browser worker, find
each other through n0's public relays from this VM. They connect by a
`iroh:<id>;relay=<url>` address, exchange framed messages both ways, and
replicate two in-memory version logs with the storage package's
`replicate()`.

| Measure | Value |
|---|---|
| wasm (release, `opt-level = "s"`, LTO, no name section) | 3.0 MB, **1.1 MB gzipped** |
| the same with the name section (wasm-bindgen's default) | 5.0 MB, 1.38 MB gzipped |
| `wasm-opt -Os` on top (binaryen 129, measured, not adopted) | 2.75 MB, 1.14 MB gzipped |
| bind until a home relay answers (`online`) | 1.0 to 1.35 s (usw1-1.relay.n0.iroh.link, chosen by latency) |
| `connect` (QUIC handshake through the relay, stream opened, first byte) | 37 to 90 ms, both ends on the same relay |
| 1 MiB message, one way, through the relay | 145 to 490 ms |
| first file replicated by `replicate()` (connect, heads, object) | 200 to 250 ms |
| first release wasm build of iroh (cold) | about 50 s wall, 12 vCPU |

**Was a relay reachable from the VM?** Yes, but only with the proxy
variables unset. Chromium here reads `HTTPS_PROXY` from the environment.
The proxy intercepts TLS with a CA that Chromium does not trust, so every
relay probe failed with `net::ERR_CERT_AUTHORITY_INVALID`, and the first
run timed out with "No relay answered within 15000 ms". With
`env -u HTTPS_PROXY -u https_proxy -u HTTP_PROXY -u http_proxy`, Chromium
goes straight out over the NIC. The HTTPS probes, the relay WebSocket
(`wss://usw1-1.relay.n0.iroh.link./relay`) and, in the first version, the
pkarr publish to `dns.iroh.link` all worked. Publishing is now off by
default (see below). This contradicts the brief, which said
Chromium is not set up to use the proxy. curl, which trusts the proxy's
CA, reaches the relays both ways.

## What was built

- `src/rust/iroh-web`: the crate, a workspace member. The core
  (`src/lib.rs`) is plain Rust: `SyncEndpoint`, `SyncConnection`,
  `PeerAddress`, `alpn`/`channel_of`. It is tested natively. The bindings
  (`src/web.rs`, compiled only for `wasm32-unknown-unknown`) wrap it one to
  one as the JS classes `Endpoint` and `Connection`, plus
  `enableLogging(level)`.
- `src/typescript/iroh-web`: `@joinezco/iroh-web`.
  `irohTransport(options): Promise<IrohTransport>` runs on the main
  thread. The worker `endpoint.worker.ts` owns the endpoint, and
  `protocol.ts` defines what the two say to each other.
  `scripts/build-wasm.sh` runs cargo and `wasm-bindgen` into `src/wasm/`.
  That directory is gitignored and copied into `dist/wasm/`. Build output
  is never committed.
- `flake.nix`: `CC_wasm32_unknown_unknown` and `AR_wasm32_unknown_unknown`
  now point at an unwrapped clang and llvm-ar (see the next section).
  Nothing is added to `PATH`.

## The feature set, and why

`iroh = { version = "1.0.2", default-features = false, features = ["tls-ring"] }`.

- **Version 1.0.2**: the version already in `Cargo.lock` for
  `wrpc-transport-iroh` (which asks for `iroh = "1"`). Cargo resolves one
  version per semver major, so a newer 1.x here (1.4.1 is out) would also
  move `wrpc-transport-iroh` and icanhaz. 1.0.2 builds for wasm as it is,
  so there was no reason to. The lockfile diff only adds `iroh-web` and
  `wasm-tracing`.
- **There is no "browser" feature to turn on.** iroh 1.x switches itself
  on `cfg(all(target_family = "wasm", target_os = "unknown"))`
  (`wasm_browser`). On that target it is relay-only, with no UDP sockets,
  no netmon and no portmapper. DNS goes through pkarr over HTTPS.
  `getrandom` uses `wasm_js` and the runtime is `wasm-bindgen-futures`,
  all through iroh's own target-specific dependencies. Nothing is needed
  on our side.
- **Default features off**: `metrics` is dead weight in a page,
  `portmapper` (UPnP/NAT-PMP over UDP) cannot work in a browser, and
  `fast-apple-datapath` is macOS-only. `tls-ring` is kept: it gives the
  `N0` and `Minimal` presets their rustls crypto provider (ring), as djt's
  M83 did.
- **`Minimal` plus a relay map, not the `N0` preset.** The first version
  used `N0`, which publishes the endpoint id and home relay to n0's pkarr
  DNS at `bind`, before any share exists. The id is also the vault's
  device key, the one that signs versions, so anyone holding a link or a
  signed version could see when the device is online and roughly where.
  The RFC says the link is the only rendezvous. So publishing is off by
  default: the relay map is n0's (or our one `relay` URL), and nothing
  else is configured. `publish: true` adds `N0`'s pkarr publisher and
  resolver, for an address without `relay=`; links always carry `relay=`.
  A native test asserts that a default endpoint runs no lookup service
  and one with `publish` runs two, and the browser suite connects by
  `relay=` with publishing off. A native-only `Network::Local` (no relay)
  exists for the tests.
- **The one thing that failed**: `ring`'s C code, compiled for wasm32 by the
  host's gcc, produced archive members that are "neither Wasm object file
  nor LLVM bitcode", and linking stopped on
  `undefined symbol: ring_core_0_17_14__limbs_mul_add_limb`. ring needs
  clang to build for wasm32. The dev shell had none, so `flake.nix` now
  sets `CC_wasm32_unknown_unknown=${llvmPackages.clang-unwrapped}/bin/clang`
  and the matching `llvm-ar`. It is unwrapped so Nix's cc-wrapper adds no
  host flags, and only the wasm target uses it. The host keeps `cc`, and
  `which cc ar ld` are unchanged. With that change, iroh built for wasm on
  the first try.
- `wasm-bindgen`, `js-sys` and `wasm-bindgen-futures` are wasm-only
  dependencies, pinned to the versions already locked. A plain
  `cargo add` moved wasm-bindgen 0.2.114 to 0.2.129 for every member, so
  I reverted that. `wasm-bindgen-cli` 0.2.114 was installed into
  `~/.cargo/bin` with `cargo install --locked`. The build script refuses
  to run if the CLI and the lock disagree.

## The API

Rust and wasm (`Endpoint`/`Connection`, see `src/rust/iroh-web/README.md`):
`Endpoint.bind(secret?, relay?, publish?, connectTimeoutMs?)`, `id()`, `secret()`, `address()`,
`online()`, `listen(channel)`, `unlisten(channel)`,
`connect(address, channel?)`, `accept()`, `close()`. On a connection:
`remote()`, `channel()`, `write(bytes)` (resolves once QUIC has the
bytes), `read()` (`undefined` at the end), `close()` (finish, then up to
3 s for the peer's acknowledgement, then close).

TypeScript: `irohTransport({ secret?, relay?, publish?, onlineTimeout?,
connectTimeout?, readWindow?, log?, worker? })` resolves to the storage
package's `Transport` plus `secret` and `onlineMs`:
- `identity` and `address`;
- `connect(address, channel)`, giving a `Connection` (`framedPort` over
  the stream, with `remote` and `channel`); any failure, including the
  10 s timeout, rejects with `ECONNREFUSED`;
- `accept(channel)`, which listens from the call itself;
- `close()`, which rejects whatever is pending and returns a promise.

`irohEndpoint(options)` is the same endpoint with raw byte streams.
Errors arrive as one line: a link in the chain that only repeats the
previous one is dropped (no more "timed out: timed out").

Departures from the brief:

- `Endpoint.bind` is a static async factory, not `new Endpoint(secret)`:
  wasm-bindgen constructors cannot be async, and binding is.
- Channels: the interface changed while I worked. A connection now has a
  `channel`, carried as the ALPN suffix `ezco/sync/0/<channel>` (the
  empty channel is the bare `ezco/sync/0`). iroh's `set_alpns` is what
  `listen`/`unlisten` drive. An endpoint answers only channels someone is
  reading, and refuses the rest in the TLS handshake.
- The connecting side writes one byte (`0x00`) on the new stream, because
  QUIC tells the peer about a stream only when data arrives on it. The
  accepting side reads that byte before handing the connection over, and
  it doubles as a framing version.

## The worker design

The worker owns the wasm endpoint, so the main thread never runs QUIC
crypto or the relay socket. Requests (`bind`, `connect`, `listen`,
`unlisten`, `close`) go over the worker's own port and are answered by
`id`. The worker emits an `incoming` event per accepted connection. Each
connection gets a `MessagePort` of its own, transferred with
`connect`'s answer or with `incoming`. It carries `{ write, seq }` →
`{ written: seq }` (write backpressure: QUIC's flow control reaches
`framedPort`'s `ready()`), `{ data }` (reads) with `{ consumed }` (read
credit: the worker stops reading QUIC once `readWindow`, default 8 MiB,
is unacknowledged, so a slow page leaves the peer to QUIC flow control
instead of an unbounded queue ahead of any grant check), `{ close }` and
`{ end, error? }`. In the slow-reader test, a 256 KiB window held a
sender trying to write 6 MiB at 1.25 MiB until the reader started
again. Sustained throughput through n0's relay is about 1 to 1.3 MiB/s
(the reviewer's 10 MiB probe measured 1.3 MiB/s). The Rust side admits each incoming
connection in its own task, with a 20 s limit for the handshake, the
stream and the opening byte, and a backlog of 16. A stalled peer cannot
block the others.

A bug found on the way, now fixed and worth knowing for the sync layer:
the first version of the port stream *transferred* each frame's buffer to
the worker. `framedPort` reads `frame.length` again after the write
resolves (`queued -= frame.length`), and a transferred buffer reads 0
there. So `queued` never dropped, and `ready()` hung on any message over
`HIGH_WATER`, here the 1 MiB one. The fix is in storage:
`framing.ts` now takes the length before the write, there is a test with a
stream that transfers, and storage's suite passes (152). The adapter
transfers again, and copies only a chunk that is a view into a larger
buffer.

## Tests

- Rust, native (`dev cargo test -p iroh-web`, 7 tests): publishing is off
  unless asked (0 lookup services by default, 2 with `publish`); a dead
  peer makes `connect` give up after `connect_timeout`; `Options`' `Debug`
  redacts the secret; the error chain is written once. Also ALPNs and channels
  (including the 255-byte limit and lookalike prefixes), the address
  round trip (with no relay, and with an unknown parameter ignored), and
  two endpoints in one process over loopback with no relay. That one
  covers: a channel that isn't listened on is refused, remote ids and
  channels on both sides, bytes both ways, 200 KiB across several reads,
  close read as the end, and `accept` ending after `close`.
- Browser (`test:run`, Chromium, 8 tests, about 15 s; **skipped, not
  failed**, with a warning saying why, when no relay answers): two
  `irohTransport()`s in two workers through n0's relays. They cover the
  identity, secret and address format; the endpoint id is the Ed25519
  public key of the secret (checked with `@noble/curves`), the same key
  the vault's `deviceKey(seed)` derives; connect on a channel, messages
  both ways, 1 MiB, and close being heard; an unlistened channel gives
  `ECONNREFUSED`; **`replicate()` between two memory `VersionLog`s on a
  share channel, both ways, converging on heads and history**; `close`
  ends `accept`, rejects a connect in flight and refuses new ones; a slow
  reader holds back a fast sender (read credit, then QUIC); and last, after
  alice closes so that no two endpoints share a key, the same identity
  in a new session from the kept secret.
- The brief's "two pages" became two workers in one page: each has its
  own endpoint and its own relay connection, so the network path is the
  same.
- Gates: `cargo fmt --check`, clippy `-D warnings` on wasm32 and native
  (`--all-targets`), `cargo test -p iroh-web`, the package's `tsc --noEmit`
  and browser tests, and shellcheck on the build script. `cargo check
  --workspace --all-targets` could not complete here, for a reason that
  has nothing to do with this crate: `cel-cxx-ffi` (witmproxy, icanhaz,
  ezcap) builds cel-cpp with Bazel, and Bazel's sandbox `execvp`s
  `/bin/bash`, which NixOS does not have. `wasm-test-component` and
  `witmproxy-plugin-noop` also `include_bytes!` an untracked
  `key.public`. With those ten members excluded (`--exclude` ezcap,
  ezfilter-e2e, icanhaz-app, icanhaz-broker, icanhaz-host, witmproxy,
  witmproxy-test, witmproxy-plugin-noshorts, witmproxy-plugin-noop,
  wasm-test-component), the check passes. `cargo fmt --check` across the
  workspace is clean. The lockfile change is additive only.

Untested: a relay of ours (`relay` option); two different home relays
(both ends picked usw1-1); Firefox and Safari; a page left open for long
(relay reconnects, sleep); throughput beyond 1 MiB; behaviour behind a
real NAT, which does not apply anyway since everything goes through the
relay.

## What the sync layer needs from this adapter, and the reverse

- From here: `Transport` exactly as storage declares it (it was imported,
  not copied, once the sync layer landed). `remote` is the peer's hex
  endpoint id. `close` is heard as the port's `close`.
- From the vault: the device key. iroh's secret is an Ed25519 seed, so
  `deviceKey(transport.secret)` gives the vault's signer and the
  endpoint id is its public key. The vault writes the key in base64url
  (`encodeKey`), the transport in hex. A grant check against
  `connection.remote` needs `encodeKey(hexToBytes(remote))`, or the
  vault should accept the hex form. Keeping the secret is the host's job
  (the vault's `KeyStore`).
- From the link: the `peer=` value is `transport.address`. In a URL
  fragment the link layer percent-encodes it (`;`, `:` and `/` in the
  relay URL).
- Not done here: a credit-based read window across the worker port. Reads
  are pushed as fast as the peer sends; `framedPort` bounds a frame at
  4 MiB, and the sender paces on `ready()` (TODO in the worker).

## What icanhaz's daemon would need to join as a replica

Its endpoint (`host/src/daemon.rs`) uses the `Minimal` preset with the
broker's key and its own ALPN. To be reachable from a browser it needs:

1. A relay. `Minimal` sets no relay mode, and a browser can only arrive
   through one. Add `.relay_mode(RelayMode::Default)` (n0's relays).
   Publishing should stay off for the same reason as here.
2. The ALPNs `ezco/sync/0/<share id>` for the shares it pins, added to its
   `set_alpns`, and the storage protocol served on those connections.
   That means a Rust `serveSync` or Node running the storage package next
   to the daemon; either way the frames are a 4-byte big-endian length,
   then CBOR, after the `0x00` opening byte. A Rust `serveSync` is a
   substantial port, not glue: the version log, settling and its
   tie-break, tombstones, moves, chunked objects, signature checks, the
   grant gate. Running the TypeScript under Node next to the daemon is
   the cheaper first step.
3. Its identity: the daemon's endpoint key is the broker key
   (`SecretKey::from_bytes(&broker_key.to_bytes())`), so that is the key
   a share's grants would have to name for it to be served as a replica,
   and its address in links is `iroh:<broker key hex>;relay=<url>`.

## Alternatives weighed

- **WebRTC data channels**: direct browser-to-browser paths (less relay
  load and latency), but they need a signalling party for the offer and
  answer. joinez.co keeps no state, so the signalling would itself go
  through a relay or a link. Identity would be a certificate fingerprint
  bound to a key by our own protocol. It could be a second adapter later,
  under the same interface.
- **A WebSocket relay of our own**: simple, but we would build what
  iroh's relay already is (authenticated by key, end-to-end QUIC TLS that
  the relay cannot read, multi-region) and run it. iroh's `relay` option
  takes one of ours when n0's relays stop being enough, and the code
  above does not change.
- **An older iroh** (djt's M83): unnecessary, since 1.0.2 builds.

## Out of scope

The editor's share UI, link parsing, the vault wiring (key store, grant
by remote), a relay of ours, CI for this package (it has no dependents,
so no existing job builds it), and the RFC (untouched; the lead amends
it).
