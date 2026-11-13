# `modes`: how witmproxy reaches icanhaz

Status: design; building. Decision 1 of the brief.

## Problem

`plugins.icanhaz: Option<String>` is a WebSocket URL or nothing, and the
client behind it (`wrpc_websockets::Client`, one socket per invocation)
does not speak the framing the daemon's port serves (one multiplexed
socket), so it only ever worked against the TCP loopback the tests use.
witmproxy should reach icanhaz embedded in its own process, as a child it
starts and stops, or by connecting to a daemon somebody else runs, with
one code path above the transport.

## Design

### `icanhaz-client`, a new crate

`src/apps/icanhaz/client`: what a native application embeds to use
icanhaz without being a component. Light on purpose (wRPC, a WebSocket
client, the generated stubs; no wasmtime, no iroh):

- `Client`: one concrete, cloneable type implementing
  `wrpc_transport::Invoke` over one of
  - **mux**: the daemon's multiplexed WebSocket (`MuxClient`, moved here
    from `icanhaz-host`, which re-exports it), reconnecting on the next
    call when the socket has gone, `TCP_NODELAY` set, and presenting a
    host credential in the handshake when it has one;
  - **local**: an in-memory transport, one `tokio::io::duplex` pair per
    invocation handed to the daemon over a channel: what "embedded
    in-process" calls travel on, with no socket and no serialisation of
    the connection itself;
  - **tcp**: the plain wRPC/TCP loopback the existing tests serve.
- `CallError { Unreachable, Deadline }` and `Client::call(deadline, fut)`:
  every call across the boundary is bounded (decision 6). Defaults: 5 s
  for control calls; the caller names longer ones (inference).
- The typed stubs (`broker`, `configuration`; `hosts`, `inference` and
  `annotate` as their streams land) re-exported, so a consumer depends on
  this crate alone.

### The daemon side

- `DaemonConfig` gains what an embedder needs: the data directory (store,
  components, jail) instead of `Store::default_path()`; WebTransport and
  the WebSocket listener optional; the demo-jail seeding and the banner
  optional; a list of local listeners, each with the host name its calls
  carry; a readiness signal (the bound WebSocket address).
- `serve_local_all`: a `wrpc_transport::Server` over the duplex halves,
  driven by the same `drive` as every other transport.
- `icanhazd`: `ICANHAZ_WS_BIND=127.0.0.1:0` binds a free port; a line
  `ICANHAZ_READY ws://127.0.0.1:<port>` on stdout says where; with
  `ICANHAZ_EXIT_WITH_PARENT=1` it exits when its stdin closes, so a
  crashed parent does not leave it behind.
- `ReqCtx.host` (grants.md): set by the local transport from the
  embedder's name, by the WebSocket handshake from a verified credential.

### In witmproxy

```
--plugins-icanhaz off | embedded | child | ws://host:port
--plugins-icanhaz-dir <path>        embedded, child: the daemon's data (default: <witmproxy data>/icanhaz)
--plugins-icanhaz-bin <path>        child: the daemon binary (default: icanhazd beside witm, else on PATH)
--plugins-icanhaz-bind <addr>       embedded, child: where other clients (the icanhaz CLI) reach it (default: 127.0.0.1:0)
--plugins-icanhaz-consent auto|surface|deny   embedded, child (default: auto, today's "grant as proposed")
```

- `embedded`: behind the cargo feature `embedded` (it links
  `icanhaz-host`: wasmtime is shared, but iroh, WebTransport, a PTY and
  OCI clients come with it; the binary cost is in the README). Runs
  `daemon::run` on witmproxy's runtime and talks to it over the local
  transport.
- `child`: starts `icanhazd`, waits for `ICANHAZ_READY` (30 s), connects
  over the mux with a credential it minted, and on shutdown closes the
  child's stdin and waits, then kills.
- `ws://…`: connects. A daemon that is not there is not fatal at start:
  the connection is made on first use and every use is a result.
- `off` (the default until the maintainer chooses otherwise): no daemon;
  the embedded broker library grants as proposed, as before.

A URL in the old flag keeps working. `plugins/icanhaz.rs` becomes one
`Platform` over a `Client`; nothing above it knows the mode.

### The benchmark

`cargo run --release -p icanhaz-host --example bench_calls`: a capability
call through the daemon (a store component: the `greeter` fixture for the
small call, a 64 KiB `list<u8>` for the body), over the local transport
and over the loopback WebSocket, sequential and at 32 in flight: calls per
second, p50, p99. `provided` adds its path. Numbers in the README.

## Alternatives

- **Embedded always goes through a loopback socket.** One transport fewer,
  but "in-process" would pay the socket for nothing and the benchmark
  would have no baseline.
- **Link the handlers directly (no wRPC in-process).** Fastest, but two
  code paths above the transport, which decision 1 rules out.
- **The child found by a fixed port.** Races with whatever else is on the
  machine; the ready line carries the port the kernel chose.

## Hostile parties

- **A hostile local client** gains one thing to probe: an embedded or
  child daemon listens on loopback where before there was none in those
  setups. It is the same daemon surface as `icanhazd`'s, bound to
  loopback, and `--plugins-icanhaz-bind` can be left unreachable
  (`embedded` needs no listener at all: `none`).
- **A hostile remote peer**: iroh and WebTransport are off in the
  embedded and child daemons; nothing listens beyond loopback.
- **A hostile plugin**: unchanged; the transport is not reachable from a
  guest.

## Proof

One test body (install a plugin whose capabilities are decided at the
daemon; declare its settings, change them at the daemon, see the plugin's
next event get them; stop the daemon and see calls fail as results while
the proxy answers) run with `off` excluded and each of `embedded`,
`child`, `ws://`.

## Critique

(to be filled in after the code critique)
