# iroh-web

An [iroh](https://docs.rs/iroh) endpoint for the sync layer, built for the
browser (`wasm32-unknown-unknown`) and exposed to JS through `wasm-bindgen`.
Its JS package, worker and `Transport` adapter are
[`@joinezco/iroh-web`](../../typescript/iroh-web).

- **Identity**: the endpoint's Ed25519 public key (hex), from a 32-byte
  secret the host keeps, or one generated and read back.
- **Address**: `iroh:<endpoint id>;relay=<relay url>`, a share link's
  `peer=` entry. Unknown `;key=value` parameters are ignored.
- **Channels**: ALPN `ezco/sync/0` for the empty channel,
  `ezco/sync/0/<channel>` otherwise. An endpoint answers only the channels
  it listens on.
- **One bidirectional stream per connection**: the connecting side opens
  it and writes one byte (`0x00`, the version) so the other side sees it.
  After that the stream carries the caller's bytes.

In a browser iroh is relay-only (no UDP), so all traffic goes through a
relay: n0's public relays by default, or one relay URL of ours.

**Nothing is published by default.** The endpoint is built from iroh's
`Minimal` preset plus a relay map, not from the `N0` preset, because `N0`
publishes the endpoint id and home relay to n0's pkarr DNS at bind. The id
is also the vault's device key, so that would show anyone holding a link
or a signed version when, and roughly where, the device is online.
`publish: true` turns publishing and resolving on, for addresses without
`relay=`.

## JS API (wasm-bindgen)

```ts
class Endpoint {
    static bind(secret?: Uint8Array | null, relay?: string | null,
                publish?: boolean | null, connectTimeoutMs?: number | null): Promise<Endpoint>
    id(): string                       // public key, hex
    secret(): Uint8Array               // 32 bytes, for the host to keep
    address(): string                  // iroh:<id>;relay=<url> (no relay until online)
    online(): Promise<void>            // a home relay answered
    listen(channel: string): void      // answer ezco/sync/0[/<channel>]
    unlisten(channel: string): void
    connect(address: string, channel?: string | null): Promise<Connection>
    accept(): Promise<Connection | undefined>   // undefined once closed
    close(): Promise<void>
}
class Connection {
    remote(): string                   // the peer's id, proven by the handshake
    channel(): string
    write(bytes: Uint8Array): Promise<void>     // resolves once QUIC has the bytes
    read(): Promise<Uint8Array | undefined>     // undefined at the end of the stream
    close(): Promise<void>
}
function enableLogging(level: string): void     // iroh's tracing to the console
```

Errors are JS `Error`s whose message is the whole context chain.

## Building

    dev cargo build --release --target wasm32-unknown-unknown -p iroh-web
    wasm-bindgen --target web --remove-name-section --out-dir <dir> \
        target/wasm32-unknown-unknown/release/iroh_web.wasm

or `pnpm --dir src/typescript/iroh-web build:wasm`, which does both and
checks the versions. You need:

- `clang` for `ring`'s C on wasm32 (gcc can't target it). The dev shell sets
  `CC_wasm32_unknown_unknown` and `AR_wasm32_unknown_unknown` to an
  unwrapped clang and llvm-ar (`flake.nix`).
- `wasm-bindgen-cli` at the version `Cargo.lock` pins for `wasm-bindgen`
  (0.2.114 today): `cargo install wasm-bindgen-cli --version 0.2.114 --locked`.

Size: 3.0 MB of wasm without the name section, 1.1 MB gzipped.

## Tests

    dev cargo test -p iroh-web

These run natively: the address format, the ALPNs, and two endpoints in one
process exchanging bytes directly over loopback, with no relay and no
network. The browser path, through a public relay, is tested by the JS
package.
