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
  `ICANHAZ_ECHO`, `ICANHAZ_DB_KEY`, `RUST_LOG`) plus what the supervisor
  sets (not `ICANHAZ_CAPABILITIES_DIR`: a child serves the components
  embedded in its binary, H6); witmproxy's secrets never reach it, nor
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
  `request-for` can ask for one); since the maintainer's decision (m70),
  also `inference` and the shipped annotate component asked by `owner`'s
  proved `request-for` (what a plugin manifest can lead to); every other
  native kind is refused, `owner`'s requests included, and registering an
  application is refused.
- Each in-memory listener's application is registered at start as
  configured, under a key derived from the broker's identity (stable, so no
  start looks like a removal; provable by nobody outside the process). Its
  invocations carry no connection id, the applications provider's sign of
  the in-process transport, so its resource handles live until the daemon
  stops (TODO in `serve_local_all`).

## Host review 2 (A1, A2)

Two HIGH findings from the second review on the maintainer's host, each
reproduced by a test first and fixed in its own commit.

### A1. Any local process could become `witmproxy` at a child daemon

**Found.** `Consent::AutoApproveFor(owner)` approved `Want::Application`
for the owner's name from any caller, witmproxy never registered itself,
and the child listened on a loopback port. A local process of any user
connected, called `register("witmproxy", its own key)`, proved it, and was
witmproxy: it declared, read and rewrote plugin settings, the
`app:witmproxy` row persisted, and witmproxy's own later registration would
have been refused. The reproduction (exactly that, against a child
`icanhaz::start` brought up) passed before the fix.

**Done.**

- witmproxy has an `ezcap::Keypair`, `<instance root>/icanhaz-application.key`,
  `0600`, generated once. A file, not the database: witmproxy's encrypted
  database has no table for a secret of its own, `start` runs where no
  database is open (`witm plugin add` falls back to it), and the CA's private
  key is already a `0600` file in the same directory, so this adds no new
  kind of exposure.
- The child is started with `ICANHAZ_APPLICATION=witmproxy=<public key>`.
  `register` of a configured name is refused with no prompt in every consent
  mode, the owner's own key included; `AutoApproveFor` refuses every
  `Want::Application`.
- `icanhaz-client` has a session layer: `Session` (name, key, a `PinStore`),
  `MuxClient::authenticated`. Every socket the mux client opens runs
  `hello`/`prove` while it holds the lock that hands sockets out, so no other
  call goes out on a socket before the daemon proved the pinned identity and
  the socket is bound; a socket that fails is dropped with nothing else sent.
  The handshake moved here from the broker (which re-exports it), so an
  application links it without cel-cpp. witmproxy pins the identity on the
  child's ready line (now parsed into an `ezcap::PublicKey`) and proves its
  key at start; a child killed and started again is pinned from its new line.
- Embedded mode is unchanged (the in-memory transport names `witmproxy`).

**The transport.** A child serves its WebSocket on a Unix domain socket,
`<dir>/icanhazd.sock` (`ICANHAZ_WS_UNIX`): the directory `0700`, the socket
`0600`, a stale file from a killed child replaced, a live one refused. A TCP
listener exists only when the operator names `--plugins-icanhaz-bind`. The
WebSocket handshake and the mux are unchanged over it (tokio-websockets runs
over any stream); the ready line lists `unix:<path>` first, then `ws://…`
when there is one. `icanhaz-client` and the `icanhaz` CLI take `unix:/path`
beside `ws://`. Why a Unix socket rather than an inherited socketpair: a
socketpair would admit witmproxy alone, but the command line could not reach
the daemon at all, and every reconnect would need a new pair passed down;
the socket's file permissions give the same exclusion from other accounts
and keep `icanhaz --daemon unix:…` working for the same user. Not built:
Windows has no Unix sockets in tokio; there a child stays on a loopback TCP
port and relies on the key check (anyone local can connect and probe the
anonymous surface, but cannot be witmproxy, read its settings, or pass for
the daemon). Paths longer than a socket address (103 bytes) are refused at
start with a hint to shorten `--plugins-icanhaz-dir`.

What a local user of another account can reach now: nothing of a child on
Unix (the kernel refuses `connect` on a `0600` socket in a `0700`
directory); on a TCP listener the operator named, the anonymous surface
only (the handshake, `broker` requests that `auto` refuses, the public
component list), never configuration and never witmproxy's name.

### A2. witmproxy adopted whatever scope the daemon returned

**Found.** `decide` replaced the plugin's scope with the reply's, and in
`ws://` mode nothing authenticated the daemon: an unauthenticated daemon, a
process on the tray's port while the tray was down, or a man in the middle
answered `allow: "true"` and every capability was wide. `MuxClient::conn`
checked `closed` before taking the slot lock, so a call racing the
watcher's `close` could redial a dead child's freed port. Both reproductions
(a stand-in daemon that approves everything `true`/`true`; a race test that
holds the slot lock and closes between the check and the lock) failed before
the fix: the wide scope was adopted, and the racing call dialled.

**Done.**

- **Never wider than proposed.** What witmproxy enforces is
  `ezcap::Scope::meet(proposed, answered)`: both through `Scope::canonical`,
  then per field over the parse, the contained clause when one contains the
  other (a human's narrowing keeps the text consent showed), otherwise
  `(proposed) && (answered)`. An answer that is not its own canonical text,
  or whose meet `Capability::check_scope` will not compile (the compile
  registration does, issuing nothing), leaves the capability ungranted.
- **`ws://` authenticates the daemon.** First contact registers witmproxy
  (consent at the tray) and pins the identity in
  `<instance root>/icanhaz-pins.json` (by address, written aside and renamed),
  logging both fingerprints. Every connect and reconnect proves against the
  pin first. Another identity is refused, the error naming it and the remedy,
  `--plugins-icanhaz-repin <identity>`; nothing re-pins by itself. A pinned
  address whose daemon does not know witmproxy is refused at `hello` with
  nothing more sent, because re-registering there would hand a registration
  to whoever answers; right after an explicit re-pin it registers once, and
  takes the answer only if it is the re-pinned identity. A refusal at start
  is fatal; a daemon not reachable at start is not (the first call connects).
- **Beyond loopback is refused** (`127.0.0.0/8`, `::1`, `localhost` and
  `unix:` paths pass; any other name or address is refused before anything is
  dialled), naming an SSH or tailnet forward. No
  `--plugins-icanhaz-insecure-remote`: a forward is one command, and an
  escape hatch would leave plugin settings and secrets readable, and the bound
  socket rideable, by anyone on the path. TODO: `wss://` with the pin.
- **The mux client** re-checks `closed` under the slot lock.
- With a session in `child` and `ws://` modes, plugin settings are declared
  and kept at the daemon in every mode with one; a local socket on the same
  daemon reads and writes none of them (asserted in the modes test body).

**Differs from the brief.** `register` of a configured name is refused even
with the configured key (the brief's "refused" read literally; nothing
legitimate registers a configured name). Re-registering at a pinned daemon
that forgot witmproxy is not automatic (see above). `--plugins-icanhaz` also
accepts `unix:/path` for a daemon somebody else runs.

### The host's re-review (D1 to D8)

"A1 holds. A2 holds with gaps." Each fixed with its test, D1 and D2 in
commits of their own, reproduced first.

- **D1. First-contact pinning trusted whoever held the port.** With nothing
  pinned, witmproxy pinned whatever a `register` reply named, before any
  handshake had succeeded: another local user on 127.0.0.1:7777 while the
  tray was down was pinned for good. Now there is no blind first use. A
  daemon with a persisted identity writes `identity.pub` (`0600`, directory
  `0700`) in its data directory, and `icanhaz identity` prints it from the
  file. witmproxy trusts exactly one identity, known before it dials:
  `--plugins-icanhaz-pin`, else the pin it recorded for the address once a
  daemon proved it, else the local daemon's identity file. One rule finds
  the file: `--plugins-icanhaz-dir`, else the `unix:` socket's directory,
  else `~/.icanhaz`; a file others can read or write is refused. With none,
  connect mode refuses to start and says to run `icanhaz identity`.
  `register` now takes a nonce and its reply is signed (domain
  `icanhaz-app-register-v1`, over the name, the key and the nonce), so
  registering is safe at any daemon: the reply counts only under the pinned
  key. I chose extending `register` over a separate daemon-proof call
  because a registration is the one place an unregistered application
  needs the daemon's word, and signing it there costs no extra round trip.
  Nothing is recorded (`PinStore::confirm`) until a session is bound. Pins
  are keyed by `normalized_address`. `--plugins-icanhaz-repin` is gone:
  `--plugins-icanhaz-pin` does its job.
- **D2. `localhost` and an unbound handshake allowed a relay.** `ws://` takes
  IP literals only, dialled exactly. Both handshake signatures cover the
  connection (`tcp:<client>><daemon>` as each end sees it, or
  `unix:<canonical path>`; domains `v2`). The WebSocket transport carries
  the pair it sees in `ReqCtx.channel`, and a context without one
  (in-process, WebTransport, iroh) cannot run the handshake. A relayed
  `hello` fails the application's check, and a relayed `prove` names
  another socket and binds nobody. The tray and `icanhazd` serve
  `<data dir>/icanhazd.sock` beside their TCP port, which is how witmproxy
  should reach a tray on the same machine; `ws://` loopback is the
  fallback. A consequence: a forwarded connection (`ssh -L`, a tailnet) is a
  relay too, and is refused (see "What this costs" below).
- **D3.** `Scope::meet` is only as sound as containment: a missed
  containment costs a conjunction (safe), but a false one adopts the wider
  side. With float literals compared as numbers, proposed `x < 1.0 / -0.0`
  and answered `x < 1.0 / 0.0` adopted the answer. The literal-equality fix
  closed it; witmproxy's tests keep the pair, and the claim that containment
  errors are safe at the meet (`grants.md`) is corrected: only false
  negatives are.
- **D4.** A flood of more than 4,096 `hello("witmproxy")` evicted
  witmproxy's pending entry, and its refused `prove` read as "another key
  registered", fatal at start. Now there is one pending `hello` per
  connection, dropped with it; a full table refuses a new `hello` (`quota`)
  instead of evicting; entries expire after 10 s; a `prove` with no pending
  `hello` is `revoked`. The client takes `revoked` as transient (a fresh
  `hello`, one retry), and `quota` too; neither is a refusal.
- **D5.** `bind_unix` binds in a fresh `0700` directory beside the path,
  sets `0600`, then renames into place: the socket never appears with a
  wider mode. A process-wide umask would race other threads.
- **D7.** The meet against a real `icanhazd` (`a_local_tray_is_reached_over_its_unix_socket`);
  the test that took `localhost` for loopback is gone.
- **D8.** The bare `?`s and the uncontexted `map_err`s are gone.
- Not done: D6 (unbounded mux feeders), which goes with the mux's reset
  frame later.

### Hostile parties after these changes

- **A local process of the same user** can read witmproxy's key file, as it
  can read the CA key and the database password: same-user processes are
  inside the trust boundary, as before. It could also rewrite the tray's
  `identity.pub` or witmproxy's pins; that is the same boundary. Short of
  that it connects as an anonymous client and gets what anonymous local
  gets ("Who may call what" in `grants.md`). It cannot register `witmproxy`
  at a child, prove witmproxy's key, read or write plugin settings, or be
  pinned: if it takes a dead child's socket or a down tray's port,
  witmproxy sends it a `hello`, and at most a registration carrying
  witmproxy's public key, and refuses whatever comes back.
- **A local process of another user** cannot open a Unix socket of a child
  or of the tray. On a TCP port (an operator-named bind, the tray's `ws://`
  fallback, Windows) it gets the anonymous surface, and as above cannot be
  pinned or pass for the daemon. It also cannot relay witmproxy's handshake
  from another address (`[::1]` in front of `127.0.0.1`): the signatures
  name the connection, and host names are not dialled at all.
- **A process on the network path** sees nothing: witmproxy refuses `ws://`
  beyond loopback, so its traffic to icanhaz never leaves the machine.

**What this costs.** A forward is a relay. Through `ssh -L` or a tailnet
proxy, each end sees a different address pair, so the handshake refuses
the session, and a daemon on another machine cannot be used at all until
`wss://` binds the session to its TLS channel instead (TODO). The A2 note
above recommended such a forward; that advice no longer holds, and the
start-up refusal now says so.

## Review 5, the session code (E4, E9, E10)

Each reproduced by a test that failed first.

- **E4. The pending-hello table was one table for every transport**, capped
  at 4,096 and filled before anyone was refused: a local program on
  loopback TCP (or a remote peer) held every slot, and witmproxy's `hello`
  on its private socket got `quota`. Now each live connection holds at most
  its own entry (replaced by its next `hello`, gone with the connection or
  after 10 s) and there is no table-wide cap: the table is bounded by the
  live connections, each of which costs its holder far more than its entry.
- **E9. The identity file was believed on its mode alone**, which proves
  nothing to a reader running as root. Now the open file is checked
  (`fstat`): a regular file, owned by the effective uid (or an owner named
  through `read_identity_file_owned_by`), not group- or world-writable, in
  a directory that is not either. witmproxy names no other owner, so a root
  witmproxy needs `--plugins-icanhaz-pin`.
- **E10. `Channel::tcp` wrote addresses as each end saw them**: a daemon on
  `[::]` sees `[::ffff:127.0.0.1]` where the client writes `127.0.0.1`, and
  the session was refused as a relay. Both ends now write each address
  through `IpAddr::to_canonical`, in the one function that builds the
  channel.

## A remote daemon, over iroh (decided by the maintainer 2026-11-14)

Status: built (`711c429e`, and the ninth review's fixes ending
`85484a5a`); the design as written first, then "As built" below.

**The decision.** A daemon on another machine is reached over the iroh
transport the daemon already serves: authenticated and encrypted by
QUIC, with the daemon's node id as the pin, given by the operator and
never learned on first use. No `wss://`, no forwards. Plain `ws://`
stays loopback-only.

**Shape.**

- `--plugins-icanhaz iroh:<node id>[?addr=<ip:port>,…]`, the locator a
  daemon already prints and `broker.locator` returns. The node id in it
  *is* the pin: dialling a node id succeeds only against the holder of
  that key, and the daemon's node id is its broker identity (the same
  key signs certificates and the session handshake). If
  `--plugins-icanhaz-pin` or a recorded pin is also present it must be
  that id, or witmproxy refuses to start.
- witmproxy's iroh endpoint uses its application key as its node key, so
  the peer key QUIC proves to the daemon is the application's key.
- The session is the same `hello`/`prove` as on a socket, over the iroh
  connection, with the channel in the signed transcript being
  `iroh:<application node id>><daemon node id>`. The daemon checks the
  first against the peer key the handshake proved and the second against
  its own, so a proof relayed from any other connection binds nobody.
  Only after `prove` does the daemon treat the connection as the
  application (`ReqCtx.app`, set by the iroh accept path from the same
  `AppSessions`); before it, and for every other iroh peer, the caller
  has a peer's rights and nothing more.
- Registration. A peer cannot prompt at a daemon that has not approved
  it: the daemon's host allowlist applies as it does to every peer
  request (the first attempt is recorded for the human to approve in the
  tray, with the key's fingerprint; no prompt fires). Once the peer is
  an approved host, `applications.register(name, key, …)` raises consent
  there, and the key registered must be the peer key that asked. The
  reply is signed as on a socket. An operator who prefers no prompts at
  all gives the daemon the application up front
  (`ICANHAZ_APPLICATION=witmproxy=<key>`).
- An application over iroh is still **never local**: the locality rule
  is unchanged, so whatever is reserved to the local operator
  (`components.remove`, `publish`, visibility) stays out of reach, and
  configuration answers it only for its own declarations, as for any
  application.
- Everything above the transport is unchanged: grants (`request-for`,
  `held`, `changes`), the mirror, settings, inference and annotate calls
  all travel as they do over a socket. `icanhaz-client` gains the iroh
  transport behind a cargo feature (it links iroh; the binary cost is
  measured and recorded), with the same `Client` type above it.
- UDP is required (or n0's relays when the operator enables them); an
  HTTP-only proxy does not carry it. A daemon that cannot be reached is
  an `Unreachable` result within the deadline, as in every mode.

**Hostile peer.** What an iroh peer that is not the application can do:
dial the daemon (it is a public endpoint by design), be refused every
`applications` call but `hello`, fail `prove` without the application's
key, and otherwise act as the peer it is (behind the host allowlist, as
today). It cannot relay the application's proof (the transcript names
the node ids QUIC proved on *that* connection), cannot register the
application's name (taken, and registration binds the asking peer's own
key), and cannot make witmproxy talk to it (witmproxy dials one node id
and QUIC proves it). A hostile *daemon* at another node id is never
dialled; one that somehow holds the pinned key is the daemon, and is
bounded as every daemon is by the meet of what a plugin proposed. What
an observer on the path sees: that two node ids talk, and how much; not
tokens, settings or prompts.

**Proof.** Tests first: two real processes (`icanhazd` with iroh on, and
witmproxy or the client) on loopback UDP with direct addresses and
relays off: the session binds and `held()` answers; a second peer with
another key gets peer rights only and its `prove` is refused; a proof
captured on one connection does not bind another; a wrong node id is
never connected to; an unapproved peer's `register` raises no prompt;
the daemon stopped mid-call is `Unreachable`.

### As built

What differs from the design above, and why.

- **The transport is not the mux.** `icanhaz_client::remote::IrohClient`
  (feature `iroh`) carries each invocation on its own QUIC bi-stream
  (`wrpc-transport-iroh`, what the daemon serves), under the same `Client`
  type (`Client::Iroh`). The new `wire.rs` mux engine is for sockets, which
  lack streams of their own; QUIC has them, and resets them. Connections are
  made on first use and again after one ended, the session (`hello`/`prove`
  over `Channel::iroh(application, daemon)`) running first on each while
  the connection slot is held, as the mux does. Dialled without relays or
  discovery, at the locator's addresses.
- **Unreachable within the deadline.** QUIC does not notice a daemon that
  went away without closing until its idle timeout. The client's endpoint
  pings every second and drops a connection silent for 3 s; a dial gives up
  after 3 s; and after a dial failed or a connection ended, calls fail at
  once for 5 s (`REDIAL_AFTER`) instead of each waiting out another dial.
  So a stopped daemon is `Unreachable` within about 3 s, every call after
  the first at once. (The daemon closing its endpoint on shutdown would
  shorten the first; not done.)
- **Daemon-initiated streams are not served over iroh.** Serving them is
  accepting bi-streams on the connection the client opened and handing
  them to a `wrpc_transport::Server`, as `MuxClient::serving` does for a
  socket; nothing needs it yet (no remote application provides an
  interface), and witmproxy's mirror reads the change feed by long-poll.
- **The daemon's accept path** is its own loop now (`host/src/iroh.rs`):
  each stream's context reads the connection's application from the
  daemon's `AppSessions` (set by `prove`), the channel is
  `iroh:<peer>><own node id>` from what QUIC proved, and a connection that
  ends forgets its session, its pending `hello` and its handles.
- **`prove` over iroh binds only the application whose key the peer is.**
  Beyond the design's channel check, the registered key must equal the peer
  key QUIC proved: witmproxy's node key is its application key, so this
  costs nothing and means a peer holding another key cannot be any
  application whatever proof it carries.
- **Registration from a peer needs approval by name.** The design says
  "through the host allowlist"; a headless `icanhazd` keeps that list
  permissive while it is empty, which would let any peer prompt. Here a
  peer's `register` needs its id on the list explicitly (`Hosts::is_approved`);
  otherwise it is recorded for review and refused with no prompt. And it
  registers only the peer's own key.
- **witmproxy**: `--plugins-icanhaz iroh:<node id>[?addr=…]` behind the
  feature `remote` (= `icanhaz-client/iroh`); `embedded` turns `remote` on,
  since it links iroh already. The recorded pin is keyed `iroh:<node id>`.
  The mirror's reconcile-on-reconnect counts the iroh client's
  connections as it counts the mux's sockets.
- **The sweep** of every gate that said "an origin or a peer is never an
  application", now "a peer is an application only on a connection that
  proved it":
  - `applications::handshake_conn`: a peer may run `hello`/`prove`, on the
    channel `iroh:<its key>><this daemon>` only;
  - `applications::prove`: and only as the application whose key it is;
  - `applications::session` (every call past the handshake): a peer needs a
    connection bound by `prove`, like any socket;
  - `applications::register`: a peer only with its own key, only once
    approved as a host;
  - `configuration_serve::caller`: a peer is refused unless its context
    carries an application (set only after `prove`);
  - `broker::principal_of`: unchanged, an application already outranks the
    peer key, and the application is set only after `prove`;
  - `components::operator_only` and the locality rule: unchanged, an iroh
    peer, application or not, is never local and never the operator.
- **Binary cost** (this VM, the workspace's release profile, unstripped):
  a release `witm` is 60,295,784 bytes, and 67,991,112 with
  `--features remote` (+7.7 MB, +12.8%; the second build, over the first's
  cache, took 314 s). Debug builds without debug info: 178,796,504 and
  199,401,576 bytes. `embedded` already links iroh, so `remote` adds
  nothing to it.

**Hostile peer, as built.** An iroh peer that is not the application can
dial the daemon (a public endpoint by design), say `hello` (answered:
open handshake), and nothing more as an application: its `prove` fails
without the application's key, and with it would still fail unless the peer
key is that key; a proof captured from the application's connection names
the application's node id and that connection's nonces, and binds nobody
elsewhere. It cannot register a name for another key, and cannot register
at all, or prompt, until the human approved it by name. Without a session it
holds nothing, reads no configuration, and is never local. It cannot make
witmproxy talk to it: witmproxy dials one node id and QUIC proves it, and a
wrong node id is never connected to. An observer on the path sees two node
ids and how much they exchange.

**Proof, as built.** `host/tests/remote_daemon.rs`: `icanhazd` with iroh
on, the client in the test process, loopback UDP, no relays: the session
binds and `held()` answers; a second peer gets no holdings, no
configuration, and its `prove` as `notes` is refused; a proof captured on
one connection does not bind another; a wrong node id is never connected
to; an unapproved peer's `register` is refused before consent (`deny`
would have said `user-rejected`); the daemon killed mid-call is
`Unreachable`. In witmproxy (`--features remote`): the modes test body and
the grants test body over `iroh:`, and a pin that disagrees with the
locator refusing to start.

### Host review

The host reviewed `711c429e`: daemon pinning, the peer-to-application
binding and locality held; ten findings, each verified and fixed with a
test that failed first (items 8 and 10 are themselves about tests and
conventions).

1. **One silent peer blocked every iroh connection**: the accept loop
   awaited each QUIC handshake. Each handshake now runs in its own task,
   under 5 s, at most 64 at once (past that a new attempt is refused at
   once).
2. **Local applications were bindable over iroh with no opt-in**: a copy
   of witmproxy's key file bound from anywhere. Remote binding is now
   opt-in per application, default no (the operator's decision): set by
   registering over iroh (the prompt says "to connect from another
   machine"), by `ICANHAZ_APPLICATION=<name>=<key>,remote`, or at the tray
   (`Applications::set_remote`, the command `set_application_remote`; the
   window's switch is later). Rows from before read local-only. `prove`
   from a peer also passes the host allowlist on its node id. A remote
   session's prompts read `witmproxy (remote)`, `noshorts (witmproxy, remote)`.
3. **No resource bounds on the iroh path.** The daemon's endpoint: 8
   streams per connection before its session binds, 64 after; no
   unidirectional streams; 1 MiB per stream and 8 MiB per connection in
   flight; a 30 s idle timeout. At most 256 connections, 4 per peer. Each
   stream's header read under the parameters' deadline (10 s). A reset
   token per stream, fired when the caller stops the stream or the
   connection goes, so `drive` drops the handler; at most 4,096 handlers
   per transport. The hosts review list keeps 256 hosts. Connection,
   refusal and bad-stream logs at most once a second.
4. **Both endpoints asked the router to open a port.** One builder for
   both (`icanhaz_client::remote::endpoint_builder`): `Minimal` (no relays,
   no address lookup) and the port mapper disabled in configuration (not
   by building iroh without `portmapper`: the vendored
   `wrpc-transport-iroh` depends on iroh with default features, and
   feature unification would turn it back on). `ICANHAZ_IROH_BIND` and
   `--plugins-icanhaz-iroh-bind` pin each endpoint to one address. iroh's
   net report still exists and, with no relays, does nothing.
5. **A hostile pinned daemon could exhaust the client.** The client's
   endpoint admits no incoming streams, caps 1 MiB per stream and 8 MiB
   per connection in flight; any establish error counts as a failed dial
   (no new dial for 5 s); a connection is counted (for the mirror's
   reconcile) only once its session binds. No cap per decoded result: the
   windows and the call's deadline bound it.
6. **A peer's `hello` enumerated names.** It is answered only for the
   application whose key the peer is and that may bind remotely; every
   other name gets the same `not-authorized` as an unknown one.
7. **A remote session skipped the host gate to register more names.** The
   gate is on the peer principal from the peer key, and the prompt names
   the peer.
8. **The tests did not isolate the new checks.** The two-process test now
   gives the stranger a name of its own (`other`): `hello` for `notes`
   under its key is refused; a proof right in all but the channel is
   refused, and the same over its own channel binds. Since item 6, "the
   peer is the application's key" is checked at `hello` first; the check
   in `prove` remains, and no test can reach it alone any more.
9. **The recorded-pin check could never fire.** The record is one slot,
   `iroh` ("the remote daemon"), so a locator changed to another node id
   is refused until `--plugins-icanhaz-pin` names it.
10. Each host gate (`is_allowed`/`is_approved`, `host_allows`/`host_admits`)
    has its own doc comment; the test file uses `expect`.

Also from the stream's own list: a daemon that stops (`DaemonConfig::shutdown`,
which `icanhazd` cancels when its parent goes) closes its iroh endpoint
first, so a remote application learns at once rather than at its 3 s
idle timeout.

**Hostile peer, after the review.** A peer that is not an application
allowed to bind remotely can dial the daemon (a public endpoint), finish at
most a bounded number of handshakes and connections (64 handshakes in all,
4 connections of its own, 8 streams on each), and learns nothing from
`hello`: it is refused the same for every name. It cannot bind with a copy
of a local application's key (local-only unless the operator said
otherwise), cannot register without being approved by name (unapproved
attempts are recorded, 256 at most, with no prompt), and once it holds a
session still cannot register further names without that approval. Its
abandoned calls are dropped, its silent streams closed at 10 s, its silent
handshakes at 5 s. Neither end asks a router for a port, so a daemon is
reachable only where its own address is.

## Consent by mode (the maintainer's decision, m70 and m71)

| Mode | Who decides a plugin's capabilities | `inference`, annotator |
| --- | --- | --- |
| `off`, and `auto` resolved to none | witmproxy: everything as proposed | not offered |
| `child`, and `auto` resolved to a child (consent `auto`, the default) | the install: what the manifest asks, approved for witmproxy's proved `request-for` | approved as the manifest asks; a model only with a provider (witm's environment, or `icanhaz capability configure inference …` on the child's socket) |
| the operator's configuration of an owned daemon | the child's own `0600` socket from its uid, approved (m70 b) | |
| `child` with `--plugins-icanhaz-consent surface` | a human, on the loopback approval page | asked |
| `auto` resolved to the user's daemon; `unix:`, `ws://`, `iroh:` (a daemon somebody else runs) | its human (the tray) | asked |

`--plugin-dir` is full authorisation in every mode, like `witm plugin add`:
a load or update from it is decided like an install of that file (so
approved under an owned daemon, asked under a standalone one). Updates are
logged; the directory's safety is checked at start (warned about when not
owned by witm's user or writable by group or others), and
`--plugin-dir-restrict` fixes it where witm owns it. Unix only.

## Mission 7: `embedded` goes; the default finds the user's daemon

Status: design (2026-11-16), written before the code; built (item 2: "As built" at the end). The maintainer's
decision after reading mission 6's review: icanhaz is always a separate
program. Question 1 of mission 6 is answered by removing its subject.

### What goes

`--plugins-icanhaz embedded`, the cargo feature `embedded`, its tests, its
gate run, its rows in the docs, and the rustls crypto-provider workaround
it forced if nothing else needs it. `icanhaz-host` keeps `daemon::run` and
the in-memory transport: the tray embeds the daemon and the benchmark
measures it. `embedded` as a flag value is refused with a sentence that
names `child`.

### The modes that remain

```
--plugins-icanhaz auto | off | child | unix:<socket> | ws://<ip>:<port> | iroh:<node id>[?addr=…]
```

`auto` is the default (unset means `auto`). `off`, `child`, an explicit
locator and `iroh:` behave as before.

### `auto`: the user's daemon if there is one, else a child

**Found.** The user's daemon is the one serving the well-known socket of
the uid witm runs as: `<icanhaz home>/icanhazd.sock`, where the home is
what the daemon itself uses (`$ICANHAZ_DATA_DIR`, else `~/.icanhaz`), by
one function in `icanhaz-client` that the daemon, the CLI and witm share.
The tray and a standalone `icanhazd` both serve it. Nothing is searched
beyond that path: no TCP port, no other user's home, no `/run`.

**Trusted.** Four checks before a byte of a request is sent, and the
handshake after:

1. the directory: owned by witm's effective uid, not writable by group or
   others (what E9 already asks of the identity file's directory);
2. the socket: a socket, owned by that uid, no access for group or others;
3. the connected peer: `SO_PEERCRED` (`getpeereid` on macOS) says the
   process on the other end runs as that uid;
4. the identity: `identity.pub` beside the socket, read with the checks
   E9 put on it, is the pin; a pin witm recorded earlier for this socket
   outranks the file, as in `unix:` mode (one function resolves the pin
   in both);
5. the session handshake of mission 6 (`hello`, `prove`, both signatures
   over `unix:<canonical path>`) under that pin.

A root witm therefore finds root's daemon only; a user's tray is reached
from a root witm with `unix:<path>` and `--plugins-icanhaz-pin`, as
before.

**Chosen once per start, from what is present.** At start `auto` resolves
to one of three and logs which, once, at info, with the reason:

| what is there | resolves to | who decides a plugin's capabilities |
|---|---|---|
| this data directory has bound to the user's daemon before (a recorded pin for the well-known socket) | the user's daemon, **whether or not it is running now** | its human |
| no such record; the socket is there, passes checks 1 to 4 and answers within 2 s | the user's daemon | its human |
| no such record; no socket, or a stale one (connection refused); and this data directory has a child's store, or an `icanhazd` is found (`--plugins-icanhaz-bin`, beside `witm`, on `PATH`) | a child | the install (m70) |
| none of the above | no icanhaz: as `off`, said once at warn with the two ways out | witm grants what it serves itself; inference and the annotator are not offered |

A socket that is there and fails a check is not "absent": the warning
names the check and the fix, and the start goes on as if there were no
user daemon (a child, or none). Falling to a child there is safe: the
child lives in witm's own `0700` directory and trusts nothing of the
path that failed.

**Never down by itself.** The order user's daemon, child, none is an
order of who controls a plugin's grants: a human at the tray, the
operator on the child's socket, nobody. If `auto` stepped down whenever
the stronger daemon was missing, a revocation would last until the tray
was next closed: revoke the annotator at the tray, restart the proxy with
the tray off, and a child approves the manifest again. So:

- Once a session with the user's daemon has been proved, the pin is
  recorded (it already is: `PinStore::confirm`), and from then on `auto`
  on this data directory *is* "the user's daemon". Its absence is an
  outage, handled as connect mode handles one: the saved mirror serves
  under the lease (`--plugins-icanhaz-lease`, default 0: trust the copy),
  calls that need the daemon fail as results, new grants wait.
- Once a child has run in this data directory (its store exists), a
  missing `icanhazd` binary is an outage too, not a reason to run as
  `off`.
- Up is allowed: a data directory that ran a child binds to the user's
  daemon at the first start that finds one. Installed plugins it holds
  nothing for are asked for there, of the human (built in mission 8's
  fix round: `rebind`; before it, nothing asked); the child's store stays
  on disk, unused and unmigrated.
- The operator steps down on purpose with `--plugins-icanhaz child` (or
  `off`), which is theirs to do; the log line says the recorded daemon is
  being ignored.

**While the proxy runs.** The choice does not change until the next
start.

- *The user's daemon goes away:* as connect mode today. Calls redial on
  use; every reconnect proves both identities again; the mirror and the
  lease decide what plugins may do meanwhile; a daemon that returns with
  another identity is refused, said once, and waits for
  `--plugins-icanhaz-pin`.
- *The user's daemon appears while a child serves:* nothing. Moving
  grants between daemons under running plugins would need a consent round
  at the tray and an atomic swap of the mirror; a restart does it
  plainly. witm does not watch the socket.
- *The child dies:* as before (not restarted; the mirror and the lease).
- *The human refuses witm's registration at the tray:* that is an answer,
  not an absence. Plugins hold nothing at the daemon and the log says so;
  no child is started behind the human's back. `child` is the way out.

### The shipped components travel with the binary

`icanhaz-host` embeds the seven shipped components (filesystem, process,
terminal, watch, workspace, inference, annotate: about 950 KiB together)
with `include_bytes!`, from the files `scripts/build-wasm.sh` builds. Its
build script copies each into `OUT_DIR` and tells cargo to rerun when one
changes; a component that is not built yet is embedded as absent with a
`cargo:warning`, and the daemon then says "not shipped in this build" for
it at start, as it says "not readable" today. At run time
`$ICANHAZ_CAPABILITIES_DIR` still wins (developing a capability without
rebuilding the daemon); with it unset the embedded bytes are used and no
path of the build tree is read. Embedded, not installed beside the
binary: one file to copy, nothing to find, and a megabyte.

The tray takes the same `Option<PathBuf>`.

Proof: `src/scripts/check-packaged.sh` copies the built `witm`,
`icanhazd` and `icanhaz` to a fresh directory outside the repository,
enters a mount namespace with an empty tmpfs over the repository (and
over the builder's worktree), and there: starts `icanhazd`, sees every
shipped component register, annotates one item under `echo`; then runs
`witm run` with no icanhaz flag and no user daemon, sees it resolve to a
child that serves the annotator; then with neither daemon nor binary,
sees it start and say so.

### Hostile parties

- **A local process of another uid** cannot create or replace anything
  under a `0700` home of the user's, cannot pass the peer-uid check, and
  cannot make `auto` step down: making the user's daemon unreachable only
  makes it an outage. If the home is writable by others the path is not
  trusted at all.
- **A local process of the same uid** is inside the boundary, as before:
  it can read witm's key and the daemon's store.
- **A web page, a remote peer, a plugin**: nothing new listens anywhere;
  `auto` makes one outbound connect to a Unix socket. The child is
  mission 6's child.
- **A hostile site that can make the tray crash** (it cannot reach it,
  but suppose): no step down, by the rule above.
- **Whoever sets witm's environment** (`HOME`, `ICANHAZ_DATA_DIR`,
  `PATH`) chooses the daemon and the child binary: that is the operator.
  The resolved binary path is logged absolutely at start.

### What tests must show

`auto` with: nothing (resolves to none, starts, one warning); only a
binary (child); a running daemon in a temporary home (bound, pin
recorded); then the same home with the daemon stopped (still "the user's
daemon", plugins served from the mirror, no child process started); a
socket with group access, a directory writable by others, an identity
file that does not match the daemon (each refused with its sentence, a
child started); `embedded` refused. The mission-6 body
(`grants_are_held_at_…`) runs in `auto` resolved both ways. No test
reads the developer's real `~/.icanhaz`: the test harness's default mode
stays `off`, and tests of `auto` name a temporary home.

### As built

What differs from the design above, and why (item 2 of the mission).

- **What went with `embedded`.** The mode (refused with "use `child`"), the
  cargo feature and its optional `icanhaz-host` dependency (`remote` is
  `icanhaz-client/iroh` alone and never needed it), `EmbeddedDaemon` and
  its lock on the data directory (second host review, 9), the in-memory
  serve `provided::Serving` held for it, `providers::ignore_provider_environment`
  (only the embedded daemon in witmproxy's tests used it), the embedded
  test variants and the gate's two `--features embedded` runs.
  `two_plugins_spend_two_budgets` read the grant store in-process; it runs
  under a child now and shows the same property by when each plugin is
  refused. `icanhaz-host` keeps `daemon::run`, `DaemonConfig::embedded`
  and the in-memory transport (the tray, the benchmark).
- **The crypto-provider workaround stays** (`web/auth.rs`): a `witm` built
  alone has one jsonwebtoken provider now, but a build of the whole
  workspace unifies `aws_lc_rs` in through `icanhaz-host`'s OCI client,
  and with two every login panics.
- **The table, plus the handshake.** With no record, a socket that passes
  checks 1 to 4 is used only if the session handshake under its identity
  file then succeeds; a daemon that answers as another identity is treated
  as a failed check (said, then a child or none). That is the case the
  test list names ("an identity file that does not match the daemon"),
  which no local check can see. A refusal by the human, or a recorded
  daemon answering as another identity, is not stepped down from: said,
  the start goes on, nothing held there.
- **Once a child ran but no `icanhazd` is found**, witm starts with a closed
  client (calls fail at once) bound to the child's last identity file, so
  the saved grants serve under the lease: the outage the design names.
  A binary that is there and fails to start is still a failed start.
- **The home** is `icanhaz_client::home::home()`: `$ICANHAZ_DATA_DIR`, else
  the directory of `$ICANHAZ_DB` (the store's own override, which the
  design's rule did not mention and the daemon already honoured), else
  `~/.icanhaz`. `icanhazd`, the CLI and witm use it; the tray keeps its
  default directory (SESSION.md).
- **Peer credentials** are tokio's `UnixStream::peer_cred` (no new
  dependency); the mux client already checked them on every dial, so the
  probe's check is the same rule once more before the first byte.
- **The tests' default** is pinned where every test config becomes
  `IcanhazOptions` (unset reads `off` in a test build) and in
  `tests/fresh_install.rs` (`PLUGINS_ICANHAZ=off`); tests of `auto` name a
  temporary home and an empty `PATH` through `StartOverrides`.
- **Shipped components.** `icanhaz-host/build.rs` copies the seven artifacts
  into `OUT_DIR` and writes an `include_bytes!` table (`shipped.rs`);
  `DaemonConfig::capabilities_dir: Option<PathBuf>`, `None` for the
  embedded bytes. Its cost: unchanged, a second build is fresh (0.4 s);
  a touched artifact recompiles `icanhaz-host` alone. A component not
  built yet watches the nearest existing directory towards it, since a
  missing watched path would rerun the script on every build. The
  scaffold's WIT is still read from the tree (SESSION.md).
- **Binary size.** Not measured again: neither `witm` nor `witm --features
  remote` linked `icanhaz-host` before, and their dependency graphs are
  unchanged (the lockfile only drops `icanhaz-host` from witmproxy's
  `embedded`-only dependencies), so the iroh stream's figures stand:
  60,295,784 and 67,991,112 bytes (release, unstripped). The 81.9 MB
  `--features embedded` build no longer exists.
- **`check-packaged.sh`** runs in about ten seconds on what the gate builds,
  so `check-witmproxy.sh` runs it last. No `strace` in the dev shell: the
  hidden trees are the proof. Without root it uses a user namespace; where
  there is none it fails, unless `CHECK_PACKAGED_ALLOW_SKIP=1`.

### Reviews

Host review 12 (H) and the critique of items 2 and 3 (A), fix round A.
One commit each on `wip/m7a`; the daemon-side halves of H6 and H9 are the
other builder's.

| Finding | What changed |
|---|---|
| H6 = A8: `ICANHAZ_CAPABILITIES_DIR` reached the child | dropped from the child's environment allowlist |
| H8 = A5, A6: `check-packaged.sh` | copies in the repository's `tmp/`, run from a tmpfs over the namespace's own `/tmp`; a `trap` kills the daemons (which `clean … &` had never killed: `$!` was a subshell) and removes the homes; no namespace fails unless `CHECK_PACKAGED_ALLOW_SKIP=1` |
| H9: the refusal `warn!` lost its `\` continuations | restored |
| A1: a test read the developer's `~/.icanhaz` | it names `off`; `start_mode` asserts under `cfg(test)` that `auto` comes with a home |
| A2: a missing `--plugins-icanhaz-bin` became "none" | a failed start under `auto`, as under `child` |
| A3: the pin depended on the home's spelling | `normalized_address` keys `unix:` by the canonical directory plus the socket's name; a relative path is refused, a relative home untrusted |
| A10: the never-down rows were untested | outage with no binary, stale socket, recorded pin answered by another identity, corrupt pin store, the human refusing |
| A11: an unreadable identity deleted the saved grants | warned; `Mirror::load` neither restores nor deletes under an unknown identity |
| A12: the probe's identity was read twice | `Probe::Trusted` carries it, and the session pins it |
| W1: `witm icanhaz …` | runs the `icanhaz` beside `witm` against this instance's daemon (starting none), as `ICANHAZ_DATA_DIR=<dir>` rather than `--daemon` (a per-subcommand flag, dialled without the operator check) |


## Mission 8: a daemon that is gone (`auto` steps down)

Status: design (2026-11-17), written before the code; built (mission 8,
A3): "As built" at the end. The maintainer's
answer to question 12: a daemon that is installed but not running is an
outage, as now. A daemon that is **no longer installed** is gone, and at
its next start the proxy goes back to a child. Mission 7's "never down by
itself" becomes "never down for an absence; down for a removal".

### What "no longer installed" means

The proxy cannot list the ways a person runs a daemon (a package, an
app bundle, an AppImage in Downloads, a Nix profile, `cargo run`), so it
does not look for one. It asks one thing it can answer exactly: **does
the program that served this socket still exist?** The daemon says which
program that was.

**The install record.** Whoever serves the well-known socket (`icanhazd`,
the tray) writes `<home>/daemon.json` each time it starts serving, `0600`,
by a temporary file and a rename:

```json
{ "version": 1, "programs": ["/usr/bin/icanhazd"], "kind": "icanhazd", "started": 1794000000 }
```

`programs` are absolute paths, any one of which starts this daemon again:
the running executable (`current_exe`); the path it was invoked by, when
that differs and is absolute or resolves on `PATH` (a profile's symlink
outlives the store path it points at); `$APPIMAGE` when set (the mounted
executable vanishes at exit, the image does not). On macOS the
executable is inside the bundle, so moving the app to the Trash moves it.
The record is not removed at exit: it has to outlive the run. An
in-memory daemon (the benchmark) and a child (witm's own, in witm's
directory) write none.

**Gone** is decided only at the proxy's start, only when `auto` resolves
to "the user's daemon" by a recorded pin, and only when the socket does
not answer (absent, or refusing). Then, with the home passing the checks
`auto` already makes of it (owned by witm's uid, not writable by group or
others):

| what the home shows | means |
|---|---|
| the home, or the daemon's `identity.pub` in it, does not exist | **gone**: the identity this proxy pinned can never answer again |
| `daemon.json` is there, well formed, and none of its `programs` exists | **gone**: the program that served the socket was removed |
| `daemon.json` is there and one of its programs exists | installed, not running: an outage, as now |
| no `daemon.json` (a daemon from before this mission) and the identity is there | cannot tell: an outage, as now |
| anything that is not a plain "no such file" (permission denied, an I/O error, a malformed record, a record that is not a regular `0600` file of this uid, a home that fails the checks) | cannot tell: an outage, said once with the reason |

Only a definite absence counts. Every doubt resolves to "outage", which
is the side where no grant is approved again.

Considered and not used: **a unit or an autostart entry** (neither
necessary nor sufficient: a person starts the tray by hand with no entry,
and an entry outlives the program it names; the program is what an entry
would start, so its existence is the test); **searching known install
paths** (misses an AppImage or a Nix profile, and a miss would step down
on every restart with the tray closed: the hole mission 7 closed);
**the socket file** (it is the absence, not the reason); **the proxy
recording the peer's executable itself** (`/proc/<pid>/exe`: Linux only,
and it races the daemon's exit).

### What stepping down does

At that start, once:

1. One line at warn: the daemon this proxy was bound to is no longer
   installed, why (the missing identity file, or the missing programs by
   path), that it goes back to a child, and that grants and revocations
   made at the old daemon do not carry over.
2. The binding is forgotten: the recorded pin for the well-known socket
   and the saved mirror of that daemon's grants are removed (a child must
   not serve from another daemon's grants). Not kept "in case it comes
   back": a daemon that returns is found by the next start, as stepping
   up finds any daemon, and serves what its own store holds (the human
   granted it there and did not revoke it); only a plugin it holds
   nothing for is asked for.
3. `auto` resolves as a data directory with no record does: a child if an
   `icanhazd` is found or a child's store exists, else no icanhaz, said.
4. On the child, each installed plugin it holds nothing for is asked for
   its manifest's capabilities, as `plugin add` asks (corrected after the
   critique: see "After the critique"); the child answers as an owned
   daemon does (the install is the consent, m70). A child's store from
   before the step up is its own record and is used as it stands: what
   its operator narrowed or revoked there is still narrowed or revoked.

Nothing changes while the proxy runs, as before.

### Hostile parties

- **A plugin, a web page, a remote peer**: none can remove a file under
  the user's home or witm's directory; none can make a daemon "gone".
  Making it unreachable is still only an outage.
- **A local process of another uid**: cannot write the home (checked
  before the record is read: a home it could write proves nothing and is
  "cannot tell"), cannot remove the user's program unless it is root.
- **A local process of the same uid** can delete the record's program or
  the identity and so move the proxy to a child at its next start. It is
  inside the boundary already: it can start `witm run --plugins-icanhaz
  child` itself, or read witm's key.
- **The revocation hole mission 7 closed** (revoke at the tray, restart
  the proxy with the tray closed, a child approves again) stays closed:
  a closed tray leaves its program on disk, so it is an outage. It opens
  only for a person who uninstalls the daemon, which is the maintainer's
  rule: what was revoked at a daemon that no longer exists is not
  remembered by the child.

### What tests must show

Bound to a daemon in a temporary home, then the daemon stopped, then
`witm` started again with: the record's program present (outage: no
child process, the mirror serves, no warning of removal); the record's
program deleted (the warning once, a child started, the pin and the old
mirror gone, the plugin's grant issued by the child); `identity.pub`
deleted (the same); the record deleted and the identity present
(outage); a malformed record, a record with group access, a home
writable by others (outage, each said); gone and no `icanhazd` in reach
(no icanhaz, said); after a step down, a daemon serving again is stepped
up to at the next start. `icanhazd` writes the record at start (`0600`,
its own executable in `programs`) and rewrites it at the next; the tray
writes it through the same function; a child and the in-memory daemon
write none.

### As built

Steps 1 to 3 as designed; step 4 is not what the code does (below, for
the lead).

- **The record** (`icanhaz-host/src/install_record.rs`): written by
  `daemon::run` right after the Unix socket is bound, into the socket's
  directory, when `DaemonConfig::install_record` names who it is
  (`icanhazd`, `tray`); `None` (the default of `DaemonConfig::embedded`)
  writes none. `icanhazd` sets it unless started with
  `ICANHAZ_EXIT_WITH_PARENT` (a daemon that lives and dies with its parent
  is a child: witmproxy starts its own so), so no new variable. The tray
  sets it in `daemon_config` (one line). A failure to write is a warning,
  not a failed start (a missing record reads as an outage). Format as
  designed, written aside (`create_new`, `0600`, a stale aside removed
  first) and renamed.
- **The table** (`icanhaz_client::home::installed`, beside `home()`):
  the rows exactly, in order: the home (gone if absent; a doubt if
  unreadable, another uid's, writable by group or others, or not a
  directory); `identity.pub` (gone if absent); the record (none: no
  word; anything else that cannot be believed: a doubt). The record is
  read with E9's checks on the open file and stricter mode (no group or
  other access at all), at most 64 KiB, version 1, at least one program,
  all absolute. Programs are looked up following links (a profile's
  dangling link is gone); a lookup that fails other than "no such file"
  is a doubt.
- **When it is asked** (`icanhaz_auto::resolve`): with a recorded pin, and
  only when the socket does not answer (no socket, or connection refused
  within 2 s; a socket that is there and slow is not asked). Gone:
  the rest of the table, with `Resolution::gone` set. A doubt: the
  user's daemon (the outage) and one warning with the reason.
- **Stepping down** (`icanhaz::step_down`): only at a proxy's start
  (`serve`, with witm's database, which `icanhaz::start` now takes); a
  one-off command (`witm plugin add`) says it and stays at the outage,
  leaving the step to the proxy. Then: the warning (the socket, the old
  identity's fingerprint, why, what it goes back to, that grants and
  revocations do not carry over); the saved copy removed
  (`mirror::forget_saved`: both mirror tables, one transaction), then the
  pin (`PinFile::forget`); a failure of either is an outage, said, and
  the next start tries again. Copy first, pin last: a crash between them
  leaves the pin, so the next start steps down again.
- **Step 4 was not true of the code** (built since: "After the critique"). The design says witm "requests each
  plugin's manifest afresh" on the child, "as stepping up asks them of the
  human". Neither happens: a start loads installed plugins from the
  database and the mirror says what is held; nothing asks a daemon for an
  installed plugin's grants (`consent_for` runs at `witm plugin add` and
  for `--plugin-dir` components only). So after a step down (and after a
  step up, already) an installed plugin holds nothing at the new daemon
  until it is added again (`witm plugin add`), when the child grants it as
  an owned daemon does. The test shows exactly that. Not changed here:
  re-asking at start is a design decision (a start that asks a human at
  a tray for every plugin, or a child that approves silently) for the
  lead.
- **`own_uid` outside a runtime**: `installed` is synchronous, and
  `icanhaz_client::own_uid` needed a Tokio reactor; it now makes a
  throwaway current-thread one when there is none.

Tests (`witmproxy/src/plugins/auto_tests.rs`, the "Mission 8" section;
`icanhaz-client` `home::install_tests`; `icanhaz-host`
`install_record::tests`): `icanhazd` writes the record (`0600`, its
program first, kept after exit, rewritten), a child and witm's child
none; bound, stopped, then the program deleted or `identity.pub` deleted
(the warning once, a child, the pin and the copy gone, the installed
plugin holding nothing until added again, then the child's grant); the
program there, no record, a malformed record, one with group access, a
home others can write (an outage, the doubts said, pin and copy kept);
gone with no `icanhazd` (none; pin and copy gone), then the daemon back
(stepped up to, pinned afresh); a command (an outage, said, nothing
removed); every row of the table on its own. The step-down test failed
before the change (the start resolved to the recorded daemon).
Mission 7's spelling test wrote a pin with no `identity.pub` in the
home, which is now "gone": it writes one.

**How to try it** (run 2026-11-17 on the VM; scripts in the builder's
`tmp/a3try2/`): a copy of `icanhazd` as the user's daemon of a temporary
home, and `witm run --user` with `HOME` and `ICANHAZ_DATA_DIR` pointing
at temporary directories (`--user`, or a root `witm` uses
`/var/lib/witmproxy`):

```sh
cp target/debug/icanhazd bin/icanhazd
ICANHAZ_DATA_DIR=$PWD/home ICANHAZ_CONSENT=auto ICANHAZ_DB_KEY=try \
  ICANHAZ_WS_BIND=127.0.0.1:0 ICANHAZ_WT_BIND=none ICANHAZ_IROH=0 bin/icanhazd &
cat home/daemon.json          # "programs": [".../bin/icanhazd"], "kind": "icanhazd"
HOME=$PWD/h ICANHAZ_DATA_DIR=$PWD/home witm run --user   # then Ctrl-C
#   auto resolved to the user's daemon: the user's daemon answers at .../home/icanhazd.sock
kill %1                       # the daemon stopped
HOME=$PWD/h ICANHAZ_DATA_DIR=$PWD/home witm run --user
#   auto resolved to the user's daemon: this data directory bound to the user's daemon
#   at .../icanhazd.sock before (its pin 44f6-… is recorded …): it is that daemon whether
#   or not it runs now
rm bin/icanhazd               # uninstalled
HOME=$PWD/h ICANHAZ_DATA_DIR=$PWD/home witm run --user
#   WARN icanhaz: the user's daemon this data directory bound to (at …/icanhazd.sock,
#   identity 44f6-…) is no longer installed: the program that served it
#   (…/bin/icanhazd) no longer exists. witmproxy goes back to a child; …
#   INFO starting icanhazd bin=…/target/debug/icanhazd
cat h/.local/state/witmproxy/icanhaz-pins.json   # {}
```

**Hostile parties, as built.** A plugin, a web page, a remote peer: no
new listener, nothing they can delete; nothing. A local process of
another uid: cannot write the `0700` home or the `0600` record; if the
home is writable by others, that is a doubt (an outage), never a step
down; tested (`a home writable by others`). The same uid is inside the
boundary, as the design says.

### After the critique (mission 8, fix round A)

- **An upgrade must not look like an uninstall** (the lead's amendment
  of "The install record"). `programs` is now, newest first, each once,
  at most 16: (a) the running executable; (b) the path it was invoked
  by, if absolute; (c) every `PATH` entry's spelling of this program
  (`<dir>/<file name>` that exists and canonicalises to the running
  executable: a profile's `~/.nix-profile/bin/icanhazd`,
  `/run/current-system/sw/bin/…`, `/usr/local/bin/…`, which outlive a
  store path or a versioned directory); (d) `$APPIMAGE`; (e)
  `ICANHAZ_INSTALLED_AT` (colon-separated absolute paths a unit names);
  (f) the programs of the record being replaced that still exist (the
  tray and `icanhazd` share one home: the record says what can start *a*
  daemon here). The limit that remains: a daemon started only by a path
  an upgrade removes (a unit naming a Nix store path, the program on no
  `PATH`), stopped and garbage-collected before it next starts, reads as
  gone, unless its unit sets `ICANHAZ_INSTALLED_AT`.
- **A home behind a dangling symlink** (critique A 3) is a doubt: the pin
  is also looked up under the spelling it was recorded with, and the
  binding stands as an outage.
- **A missing home** (critique A 4) is gone only under a parent that
  exists, is a directory, is this uid's and writable by no one else.
- **What "asked again" means** (the lead's decision on A3's step 4). At
  a start whose binding changed (stepped down, stepped up, a first bind
  to the user's daemon, a first child), recorded first in
  `icanhaz-rebound` beside the pins, `witm run` asks the new daemon, in
  the background after the first reconcile, for each installed plugin it
  holds **nothing** for, as `plugin add` does (`plugins/rebind.rs`); a
  plugin it holds anything for is left as the daemon has it. The marker
  is cleared once every plugin was asked, so a crash between asks at the
  next start, once. Edge, said and not solved: the daemon keeps no record
  of a revocation, so a plugin all of whose grants were revoked there is
  asked again.

## Mission 11: who a `ws://` daemon on loopback answers

`--plugins-icanhaz ws://127.0.0.1:<port>` and `icanhaz --daemon ws://…`
reach the daemon's TCP port. Since item E of mission 11 the daemon asks
the kernel whose socket each loopback connection comes from
(`loopback.md`): witm and the command line run by the daemon's own user
are "a local program" as before, and register, ask and list as before.
Run by another account they are strangers: the handshake of an
application the daemon already knows still works (`hello`, `prove`),
and nothing else does, `register` included. `auto`, `child` and `unix:`
go by the socket and are unchanged. Off Linux nothing changes.
