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

## Code critique

One fresh Opus reviewer read the diff against this note, read-only. All
of it was fixed in one round ("After the review" below has how).

| # | finding | kind |
|---|---|---|
| 1 | A daemon witmproxy owns listened on loopback by default, and `configuration.*` refused only browsers: any local process could read and rewrite plugin settings, which in `off` mode sit behind witmproxy's authenticated API. In embedded mode a local client could also grow memory inside witmproxy's process. | security |
| 2 | The child inherited witmproxy's whole environment (`AUTH_JWT_SECRET`, `DB_PASSWORD`, …), and the daemon passes its own on to processes it spawns. | security |
| 3 | Child mode imported, and then deleted, the user's legacy `~/.icanhaz-pairings.json` and hosts file. Running the tests on a developer's machine did the same. | data |
| 4 | If the child died, the client redialled the port and trusted whoever answered. | security |
| 5 | `icanhazd` could hang on exit while reading stdin, so a failed start took 30 s to report "not ready". | correctness |
| 6 | The mux client leaked an entry per call dropped at its deadline and never noticed a stalled socket. | correctness |
| 7 | Start-up talked to the daemon per plugin, serially, before the proxy started. | correctness |
| 8 | The child and embedded branches of `start` were never run by a test; the child tests used the real keychain; one test rebound a freed port. | tests |
| 9 | Options validated in modes that do not use them; the child shared witmproxy's process group; wrong docs on the consent mode; undocumented public items. | maintainability |
| 10 | The benchmark's grant had a trivial scope. | measurement |

## As built

What differs from the design above, and why.

- **No host credential.** A design critique found the bearer credential
  (`Authorization: Bearer <host>.<secret>`) unsafe, and the lead withdrew it
  mid-build. In its place, the seam the next stream builds on: `ReqCtx.app`
  (the concept is an *application*; "host" already names the broker's
  allowlist), `AsOrigin::application`, and `AppSessions`, a connection id to
  application table the WebSocket mux reads for every invocation and forgets
  when the socket closes, never for a socket whose handshake carried an
  `Origin`. Nothing binds over the wire yet. The in-memory transport names
  its application directly. `principal_of` makes an application an
  `installed-app` principal; an origin outranks it. Child mode connects as
  an ordinary local client, and `ICANHAZ_READY` carries the broker's
  identity (`identity=<base64url key>`) for the next stream to pin.
- **The stubs are generated once, in `icanhaz-client`**, and `icanhaz-broker`
  re-exports them as `broker::bindings` and `configuration_serve::bindings`.
  Generating twice would give the client and the broker two sets of
  structurally equal, nominally different types (witmproxy uses `Denied`
  and `Principal` from both sides); depending on the broker from the client
  would pull cel-cpp and SQLCipher into every client.
- **The data directory is the caller's `Services`**: `Services::open_in(dir,
  key)` puts the store and the component store under `dir`, and
  `DaemonConfig::embedded(dir, capabilities)` the jail at `dir/root`.
  `Services` is built by the caller and handed to `run` (the tray holds it),
  so the directory belongs there rather than in `DaemonConfig`.
- **`auto` consent in an owned daemon approves foreign wants only**
  (`Consent::AutoApproveForeign`, `ICANHAZ_CONSENT=auto-foreign`): what
  witmproxy asks on its plugins' behalf is approved as proposed, as before;
  a native kind (a process, a filesystem root) is refused. The design's
  "grant as proposed" would have auto-approved native grants for any local
  process that opens the loopback port.
- **An owned daemon closes browser handshakes** (`WsAccess::browsers`,
  `ICANHAZ_BROWSERS=0`): any page the user visits can open
  `ws://127.0.0.1:<port>`, and the daemon is not for pages. The bind is
  checked loopback-only.
- **Ready means serving.** Each transport registers every handler before its
  accept loop starts (an invocation arriving at start used to find no
  handler), and `ready` fires once all of them serve. Every accept loop and
  the WebSocket connections are owned by the transport's future, so a daemon
  that stops closes its sockets; clients see EOF at once, not a socket that
  stops answering. (WebTransport sessions are still detached.)
- **The mux client** dials `ws://` only (`wss://` is a TODO) and never
  retries a failed call: a socket that died fails the calls on it, and the
  next call opens a new one.
- **The benchmark's body** is a 64 KiB string through the `greeter`
  (`list<u8>` and `string` are both a length and the bytes on the wire); a
  `list<u8>` would have needed a new guest fixture. Running it found the
  one thing in the way: with no `tracing` subscriber installed, `tracing`'s
  `log` feature records every span's fields, and wRPC's frame writer's span
  field is its buffer in hex. The 64 KiB call went from ~1,100 a second to
  ~18,000 (in-memory) and ~9,000 (WebSocket) with a subscriber, which every
  real embedder has; the benchmark installs one and the client's docs say
  so. Small calls were already 15,000 to 85,000 a second. Calls on one
  component share its store's single task, so 32 in flight overlap their
  transport but not their execution.
- **An embedded daemon finds the shipped components in the source tree**
  (or `$ICANHAZ_CAPABILITIES_DIR`), as `icanhazd` does; shipping them with
  the binary is a TODO.
- **Binary cost** (release, LTO, unstripped, warm dependency cache, this
  12-core VM): `witm` 59,178,264 bytes, built in 207 s; with
  `--features embedded` 81,948,808 bytes (+22.8 MB, +38%), built in 277 s.

### After the review

A fresh reviewer's round, fixed on the same branch:

- **An owned daemon's configuration is for its application.**
  `ConfigurationProvider::applications_only` refuses every caller the
  transport did not establish as an application, so a local process on the
  loopback port reads and rewrites no plugin settings (secrets included).
  Embedded mode declares as before (the in-memory transport names
  `witmproxy`) and serves no listener unless `--plugins-icanhaz-bind` names
  one. Child mode keeps plugin settings in witmproxy's own database, as
  `off` does, and declares nothing at the child, until the next stream's
  authenticated handshake makes witmproxy an application on the socket
  (TODO in `plugins/icanhaz.rs`); consent still goes to the child. A
  daemon somebody else runs (`ws://`, the tray) keeps its configuration
  open as before.
- **One socket, at most 1,024 streams** (`MAX_STREAMS_PER_SOCKET`): a frame
  opening one more closes the socket.
- **The child's environment is an allowlist** (`PATH`, `HOME`, `LANG`,
  `LC_*`, `TMPDIR`, certificates, proxies, `ICANHAZ_*_API_KEY|BASE_URL|MODELS`,
  `ICANHAZ_ECHO`, `ICANHAZ_DB_KEY`, `ICANHAZ_CAPABILITIES_DIR`, `RUST_LOG`)
  plus what the supervisor sets; witmproxy's secrets never reach it, nor
  the processes its capabilities spawn. With `ICANHAZ_DATA_DIR`, `icanhazd`
  keeps pairings and hosts in its own store and never imports (and so
  deletes) the user's `~/.icanhaz-*.json`.
- **A child that dies is not redialled**: a watcher owns it, and when it
  exits closes its client (`MuxClient::close`), so calls fail at once and
  nobody else on the freed port is trusted. Pinning the identity is the next
  stream's. The child runs in its own process group, so Ctrl-C reaches
  witmproxy, whose shutdown stops it in order; its stderr goes to
  witmproxy's log, and its last lines are in the error when it fails to
  start.
- **`icanhazd` reads stdin on a detached thread**: a daemon that failed no
  longer waits for its parent to close stdin before exiting.
- **The mux client** forgets a call abandoned at its deadline (its read
  half's drop removes the id), and pings every 10 s: no word for 10 s after
  a ping and the socket is dropped, the next call redialling.
- **Start-up syncs every plugin's settings at once, under one 10 s
  deadline**; what did not sync is declared and read by the settings poll.
- The bind and consent options are read only in the owned modes.
- The benchmark adds a row under a grant with a clause
  (`size(call.args.name) < 64`) and says it runs with a no-op subscriber.

### After the merge with the grants stream

- One `AppSessions`, `DaemonConfig::app_sessions`: the transports read it
  for every invocation and forget a closed socket; `applications.prove`
  binds in it.
- `applications.*` is reachable by an unbound socket (`hello`, `prove`,
  `register` gate themselves); only `configuration.*` is
  applications-only in an owned daemon.
- `auto` in an owned daemon is `Consent::AutoApproveFor(owner)`
  (`ICANHAZ_CONSENT=auto-for:<name>`): foreign wants from anyone (they
  issue nothing), a `provided` kind `owner` declared (only `owner`'s own
  `request-for` can ask for one), and registering the name `owner`; every
  native kind is refused, `owner`'s requests included.
- Each in-memory listener's application is registered at start as
  configured, under a key derived from the broker's identity (stable, so no
  start looks like a removal; provable by nobody outside the process). Its
  invocations carry no connection id, the applications provider's sign of
  the in-process transport, so its resource handles live until the daemon
  stops (TODO in `serve_local_all`).
