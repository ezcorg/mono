# `icanhaz`

> a system-wide capability daemon: web apps, editors and agents reach the
> **real** capabilities a machine has (its files, processes, shell, models,
> change notifications), each one consented, scoped, revocable and shareable.

Built on **NoCap** (Negotiated Object-Capability Protocol): a requester asks
for a capability by kind, a human grants it with a scope, and what comes back
is an object that *is* the capability. `icanhazd` is the daemon; the tray app
in `app/` embeds it and is the consent surface; `web/` is the browser client
the markdown editor uses.

What remains, and the designs not yet built (an MCP front), are in
`docs/next.md` and `docs/mcp.md`. The design of record is the platform RFC (`src/typescript/markdown-editor/docs/gap-analysis-and-platform-rfc.md`,
§13 scoping, §14 authoring, §15 import resolution, §16 work plan). This file
is the map of what is built.

## Everything is a component

Every capability the daemon serves is a **WebAssembly component** served over
**wRPC**, and every capability interface is **resource-shaped**: the grant
token is presented once, at `open(grant)`, and the object returned carries no
token in its methods. The daemon keeps that object for the connection that
acquired it and admits each method under the grant it was opened with.

```
browser / editor / agent ──wRPC──▶ router ──▶ [wrapper …] ──▶ shipped capability ──▶ raw host layer
                                     │                                                 (icanhaz:nocap/gate-*,
                                     └─ handle registry, one per daemon                 process-raw, pty, notify,
                                        (icanhaz:nocap/resources.drop)                  providers, jail)
```

- **Shipped capabilities** live in `capabilities/<name>/`, one crate each:
  `filesystem` (real `wasi:filesystem@0.2` over wRPC, jailed to the daemon's
  root), `process`, `terminal`, `watch`, `workspace`, `inference`. Each imports
  only WASI and the raw host layer declared in `wit/host.wit`, which the daemon
  implements in `host/src/raw.rs` from its native providers. One more,
  `annotate`, provides a novel interface (`icanhaz:annotate/annotate`) and is
  served like a store component (see "Annotate" below).
- **Wrappers and chains.** A grant can be *provided through* components chosen
  at consent (`via`). The daemon composes them with `wac` in front of the
  shipped capability and instantiates the composition in its own store; the
  chain lives while a grant names it. A wrapper refuses, rewrites or audits
  without the capability knowing.
- **Novel capabilities** are components added to the store (`icanhaz
  capability add`) exporting an interface nothing native provides. They are
  served through the same router, and their imports of native capabilities
  are satisfied by composing the shipped components in, running under grants
  the requester **delegates** to them.
- **Getting components.** The store is content-addressed. A component can be
  added from a file, pulled from an OCI registry (`oci://ghcr.io/org/name:tag`,
  the tag resolved to a digest once and recorded as provenance), or fetched
  from another daemon by hash over iroh. A request may name its provider by
  hash together with a source; a daemon that lacks it fetches it, checks the
  bytes against the hash, and only then shows the consent card, where the
  component's origin is visible. Fetching grants nothing: installing is for
  the local user and approved hosts, and authority comes only from consent.
  Pulls sign in with the credential configured for the registry host
  (`registries` in the tray's settings), else the one the Docker client keeps
  for it, else anonymously. A registry on this machine is reached over plain
  HTTP; any other over HTTPS unless its `registries` entry says `http`.
- **Who sees a component.** Every component has a visibility, `private`
  (the default for anything newly installed, however it arrived) or
  `shared`. A private component is listed and served by `components.all`
  and `get` to the operator only: the tray, and the command line over the
  daemon's Unix socket from the daemon's own account. To a page, a peer,
  an application or a program on loopback TCP it
  is answered exactly as a hash the store does not hold. A shared one is
  visible to all of them, which is what another daemon fetching it by hash
  over iroh needs. Only the operator sets it: in the tray's component page
  (and on the consent card for a component a request had fetched), or with
  `icanhaz capability add --visibility` / `icanhaz capability visibility`,
  which ask the daemon for a `configuration` grant on `components`.
  Visibility is not publication: publishing serves a component from the
  registry below, behind its credential, and changes no visibility.
- **Serving components.** With `ICANHAZ_REGISTRY_BIND` set, the daemon serves
  its store as an OCI registry: `icanhaz capability publish <hash> name:tag`
  makes a held component pullable as `oci://<bind>/name:tag` by `wkg`, `oras`,
  wassette or another icanhaz, and a push lands in the store like `add`. It
  holds capability components and nothing else: a pushed layer must validate
  under the same rule as `add`. Every request, pull or push, needs the
  `registry` credential from the tray's settings, since a component's bytes
  are their author's; the registry serves nothing until it is set. It
  serves only what a published tag names for a `shared` component (its
  manifest, config and layer); a published private component is not
  pulled until its operator shares it.
- **Scopes** are CEL clauses (`ezco:ezcap`) over an environment generated from
  the interface's WIT: `call.method`, `call.args.*`, `state.*`, `time`. They
  narrow only, render as sentences in the consent window, and are checked at
  the gate on every operation.
- **Sharing.** A grant travels as a signed certificate bound to an audience;
  redeemed at the issuing broker (locally, or over **iroh** from another
  machine) it becomes a grant of the recipient's own, and calls on it are
  forwarded to the broker that holds the source.
- **Applications.** A native program (an application) registers a name and a
  public key (Ed25519, or SLH-DSA-SHA2-128f, which is post-quantum) over
  `icanhaz:nocap/applications` (consent shows the key's fingerprint), then on
  each connection answers a signed challenge and checks the daemon's
  signature against the key it pinned. That binds the connection: it can
  move its registration to a new key (`rekey`, signed by that key) and keep
  what it holds, it declares the kinds it provides as WIT (each gets an
  admission environment, or is *opaque* and admitted only by the program;
  the daemon keeps one current declaration per WIT world the bytes encode,
  up to 8 worlds, so an application with two worlds moves one without
  stopping the grants checked against the other),
  asks for grants on behalf of subjects (its plugins), and follows a change
  feed (`changes`, a long-poll) to mirror them. The grants live here: the
  tray lists, narrows in place and revokes them, and they survive a restart.
  A page or a peer never binds a session. A subject is an identifier,
  `[A-Za-z0-9@/_.:+-]{1,128}` (what a plugin id is), never free text.
  An application holds its plugins' grants here this way in every mode with a
  daemon (see its README).

## Repository layout

```
src/apps/icanhaz/
  wit/            the daemon's WIT: broker, components, configuration, the
                  capability interfaces, host.wit (raw layer), nocap.wit (types,
                  resources.drop); deps/ committed, refreshed by `wkg wit fetch`
  broker/         icanhaz-broker: grant store, scopes, certificates, consent,
                  pairings, durable state (also linked by applications)
  client/         icanhaz-client: what a native application links to reach a
                  daemon (multiplexed WebSocket, in-memory, TCP), call
                  deadlines, the generated broker and configuration stubs
  host/           icanhaz-host: the daemon (serving layer, router, raw layer,
                  providers, component store, scaffold) and the binaries
    src/bin/icanhazd.rs   the headless daemon
    src/bin/icanhaz.rs    the CLI (capability inspect|add|list|get|compose|new|wrap; annotate)
    fixtures/             test fixtures and the crates they are built from
    templates/            what `icanhaz capability new|wrap` scaffolds
  capabilities/   the shipped capability components (wasm32-wasip2 crates);
                  annotate/core is the annotate logic as a plain library in
                  the mono workspace (native tests; compiled into the guest)
  examples/       capabilities authored the way a user would (links: backlinks
                  for a vault of notes, over a delegated filesystem grant)
  app/            the tray app (Tauri): embeds the daemon, consent window,
                  grants, configuration, the component store
  web/            @joinezco/icanhaz-web: the browser client (wRPC over one
                  multiplexed WebSocket or WebTransport, or a transport a
                  native program carries), generated stubs, the VFS over
                  the filesystem capability, the terminal block, the remote
                  LSP provider, share bundles; a refusal (`Refused`) is told
                  from a daemon that is not there (`Unreachable`) by type;
                  browser tests
```

## Running it

Build the wasm guests once (the shipped capabilities and the test fixtures,
from the daemon's WIT; needs the `wasm32-wasip2` target):

```sh
src/apps/icanhaz/scripts/build-wasm.sh
```

The daemon's build embeds the seven shipped components it built
(`host/build.rs`, `host/src/shipped.rs`): an installed `icanhazd` or tray is
one file and reads nothing of the source tree. A component not built yet is
a build warning and "not shipped in this build" at start; the daemon
serves the others. Rebuild the daemon after `build-wasm.sh` changes a
component (cargo notices), or point `ICANHAZ_CAPABILITIES_DIR` at a tree
laid out as `capabilities/` to try other builds without rebuilding.

Then either the tray app (`cd src/apps/icanhaz/app && pnpm tauri dev`) or the
headless daemon:

```sh
ICANHAZ_CONSENT=auto cargo run --bin icanhazd
```

`icanhazd` reads `ICANHAZ_WS_BIND`, `ICANHAZ_WT_BIND` (`none` for either
serves none; `127.0.0.1:0` a free port), `ICANHAZ_ROOT` (the
filesystem jail), `ICANHAZ_CAPABILITIES_DIR` (other builds of the shipped
components than the embedded ones), `ICANHAZ_CONSENT`
(`auto` | `deny` | `auto-for:<application>` | `surface` over `ICANHAZ_APPROVE_BIND`; `auto`
approves **everything** from anyone who can reach the daemon, `configuration`
grants included, so it is for tests and trusted networks only), `ICANHAZ_PAIRINGS`,
`ICANHAZ_HOSTS`, `ICANHAZ_DB` and `ICANHAZ_DB_KEY`, `ICANHAZ_IROH` (`0` to skip
the peer endpoint), `ICANHAZ_REGISTRY_BIND` to serve the daemon's own OCI
registry (off unless set), `ICANHAZ_CERT` and `ICANHAZ_KEY` for WebTransport
TLS, `ICANHAZ_ECHO=1` for a loopback inference model, and
`ICANHAZ_APPLICATION=<name>=<public key>` (comma-separated) for applications
known without registering (not persisted; public keys, so not a secret), each
optionally followed by `,succeeds:<old key>` when its key replaces one whose
registration it goes on with.

Inference backends are reached over HTTPS trusting the bundled Mozilla roots
and, beside them, the machine's own store, or the PEM file `SSL_CERT_FILE`
names (`SSL_CERT_DIR` for directories) when set: a TLS-inspecting proxy the
machine trusts (a filtering proxy, say) works. `HTTPS_PROXY`, `HTTP_PROXY`,
`ALL_PROXY` and `NO_PROXY` are honoured. The trust applies to every HTTP
client in the daemon, registry pulls (`oci://…`) included: cargo unifies the
`reqwest` feature across the crates that use it. The Anthropic backend never
sends `temperature` (current Claude models refuse a non-default one).

Grants persist when a certificate names them or an application holds them,
through one ordered writer: a revocation lands after the issue it revokes,
and the tray's revoke and narrow answer once the change is on disk. Each
operation hears whether its own writes landed, and only its own: a failure
is never reported to whoever wrote next. A grant is narrowed at most eight
times below its root (`narrow`, `redeem`), and one principal holds at most
4,096 live grants (`quota` past that). A
persisted grant whose environment is gone (a declaration removed, a scope
that no longer compiles) is dropped at restore, never kept unscoped.

## Embedding it

A native application reaches a daemon through `icanhaz-client`: one
`Client` over the daemon's multiplexed WebSocket (reconnected on the next
call after the socket died), an in-memory transport to a daemon in the same
process, or plain TCP, with every call bounded (`Client::call(deadline,
fut)`: a daemon that is not there, went away or stalls is a `CallError`).
A program that carries another wRPC client's calls to the daemon as
itself (a native shell, for its page) opens a raw stream per call on its
proved socket with `MuxClient::open_stream`; what it carries is its own
to check, since the daemon takes it as that program's.

To run the daemon itself, `daemon::run` takes a `DaemonConfig`:
`DaemonConfig::embedded(dir, None)` (the shipped components from the
binary; `Some(dir)` reads them from a directory) keeps the jail under the
application's own directory and serves no WebTransport, no iroh, no demo
tree and no browsers; push a `LocalServe` (an application name and the
`LocalListener` of `icanhaz_client::local_pair()`) for in-process calls, set
`ws_bind` for other local clients, and `ready` to hear the bound address and
the broker's identity once every transport serves. `Services::open_in(dir,
key)` keeps the store and the component store there too. Calls on a local
listener are from the named application (`installed-app` principal); calls
on a socket are from `local` unless the socket was bound to an application
(`AppSessions`).

Started by another program, `icanhazd` takes the same shape from its
environment: `ICANHAZ_DATA_DIR`, `ICANHAZ_WS_BIND=127.0.0.1:0`,
`ICANHAZ_BROWSERS=0`, and `ICANHAZ_EXIT_WITH_PARENT=1` (it exits when its
stdin closes). Once serving it prints one line on stdout:
`ICANHAZ_READY [unix:<path>] [ws://127.0.0.1:<port>] identity=<base64url key>`.

Every daemon with a data directory (the tray's and a plain `icanhazd`'s is
`~/.icanhaz`, or `ICANHAZ_DATA_DIR`) keeps two things there for the
applications on the same machine: `identity.pub` (`0600`, the directory
`0700`), its public key, which `icanhaz identity` prints and an application
pins before it ever connects; and `icanhazd.sock` (`0600`, beside the TCP
port; `ICANHAZ_WS_UNIX` names another path or `none`), the WebSocket only
this user can open. The application handshake (`applications.hello` and
`prove`) signs the connection it runs on (the address pair as each end sees
it, or the socket's path), so a process relaying it from another address
binds nobody; `register` replies are signed too, over the name, the key and
a nonce of the application's. The command line takes `--daemon
unix:<path>` beside `ws://<ip>:<port>`; `ws://` takes IP literals only.

The user's daemon (the tray, or an `icanhazd` not started with
`ICANHAZ_EXIT_WITH_PARENT`) also writes `daemon.json` beside its socket
each time it starts serving (`0600`, kept after it exits): the absolute
paths of the programs that start it again (its executable, the path it was
invoked by, every `PATH` entry's spelling of it, `$APPIMAGE`, the paths in
`ICANHAZ_INSTALLED_AT`, and those of the record it replaces that still
exist; at most 16). A unit that starts the daemon by a path an upgrade
removes (a Nix store path, with the program on no `PATH`) should set
`ICANHAZ_INSTALLED_AT` to colon-separated stable absolute paths that
start it: otherwise, stopped and garbage-collected before it next starts,
the daemon reads as no longer installed. An application that bound to the user's daemon
and finds it not answering reads it (`icanhaz_client::home::installed`)
to tell "installed, not running" (an outage) from "no longer installed".
A child (an `icanhazd` an application starts for itself, in the
application's own directory) and an in-memory daemon write none.

An application on **another machine** reaches the daemon over iroh (with
`icanhaz-client`'s `iroh` feature: `icanhaz_client::remote::IrohClient`,
dialling the daemon's locator `iroh:<node id>?addr=…` from an endpoint
whose node key is the application's key). The application handshake runs
on that connection with the channel `iroh:<application>><daemon>`, both node
ids QUIC proved, so a proof made on another connection binds nobody; the
daemon reads the session per stream from the same `AppSessions` as its
sockets. An iroh peer without a session keeps a peer's rights only (no
holdings, no configuration, no `prove` under another key), may register
only its own key, and only once the human approved it as a host (an
unapproved attempt is recorded for review, with no prompt); an
application over iroh is never local (nothing reserved to the operator).
Binding over iroh is **opt-in per application**, default no: an
application registered over iroh may (the prompt says so), one given at
start may with `ICANHAZ_APPLICATION=<name>=<key>,remote`, any other only
once allowed at the tray; so a copy of a local application's key file is
no network credential. The iroh endpoint uses no relays, no address lookup
and no port mapper (`ICANHAZ_IROH_BIND` pins its address), and bounds what a
peer may hold: 64 handshakes in progress, 256 connections (4 per peer), 8
streams per connection before a session (64 after), 1 MiB per stream and
8 MiB per connection in flight.

An application can also **serve** an interface through the daemon
(`docs/agent-2026-11-13/provided.md`): it declares, in
`applications.declare`'s `serve`, interfaces of the WIT namespace equal to
its name (flat functions whose first parameter is `grant: string` and whose
result is a `result`, values only), and answers them with an
`icanhaz_client::ProvidedServer` carrying its `wit-bindgen-wrpc` handlers,
handed to `MuxClient::serving` (on its proved session) or
`LocalClient::serve` (in process, as the tray could). Anyone may then ask for a `provided` grant
of such an interface (consent shows the application, the kind and the
pin); the daemon serves the interface itself, gates each call against the
grant (its clause sees `call.args.*` as for any kind), and forwards admitted
calls over the application's own connection, the token replaced by an
`icanhaz_client::CallContext`. A failed or refused call ends without a
reply at the caller. Limits: a 128-byte token, 1 MiB of parameters, a 4 MiB
reply, 64 calls in flight per application and 16 per grant, 10 s per call,
names in a served interface at most 64 bytes and its signatures at most
4,096 type nodes. A scope constrains a call's arguments, never its result. The multiplexed
socket's framing, both ways, is `icanhaz_client::wire` (data, end and a
reset frame; client ids in the low half, the daemon's in the high half).

How fast a capability call is (`cargo run --release -p icanhaz-host
--example bench_calls`: the `greeter` store component through the whole
path, grant validated and call admitted; a 64 KiB argument answered with as
much; "clause" is the small call under a grant whose scope is
`size(call.args.name) < 64`, admitted per call; a no-op tracing subscriber
installed; 12-core VM):

| transport | call | in flight | calls/s | p50 | p99 |
|---|---|---|---|---|---|
| in-memory | small | 1 | 44,000–51,000 | 18–21 µs | 34–45 µs |
| in-memory | small | 32 | 82,000–84,000 | 284–304 µs | 1.4–1.6 ms |
| in-memory | clause | 1 | 49,000 | 20 µs | 33 µs |
| in-memory | clause | 32 | 92,000 | 271 µs | 1.4 ms |
| in-memory | 64 KiB | 1 | 18,000–19,000 | 48–50 µs | 98–114 µs |
| in-memory | 64 KiB | 32 | 13,000–14,000 | 1.7–2.0 ms | 8–10 ms |
| WebSocket | small | 1 | 15,000–17,000 | 56–60 µs | 84–107 µs |
| WebSocket | small | 32 | 81,000–85,000 | 330–338 µs | 0.9–1.3 ms |
| WebSocket | clause | 1 | 16,000 | 59 µs | 91 µs |
| WebSocket | clause | 32 | 81,000 | 360 µs | 0.8 ms |
| WebSocket | 64 KiB | 1 | 7,300–8,900 | 107–132 µs | 149–221 µs |
| WebSocket | 64 KiB | 32 | 11,000 | 2.7–2.8 ms | 5.9–6.9 ms |

The same example measures the forwarded path (an application serving an
interface through the daemon, `fwd` rows); its figures so far were taken on
a loaded machine and are in `docs/agent-2026-11-13/provided.md`.

Calls on one component share its store, which runs on one task: many in
flight overlap their transport, not their execution. A process with no
`tracing` subscriber pays for every span's fields (`tracing`'s `log`
feature records them for the `log` crate), and wRPC's frame writer records
its buffer in hex: install one, as `icanhazd` and the tray do, and an application should.
Without it the 64 KiB call is ~1,100 a second.

## Tests

```sh
src/scripts/check-icanhaz.sh                      # what CI runs: lint, the wasm guests, host + broker tests
cargo test -p icanhaz-host -p icanhaz-broker -p icanhaz-client   # each capability, routing, chains, handles, iroh, scaffold, the transports
cd src/apps/icanhaz/web && pnpm test:browser      # browser: starts its own daemon on free ports
```

The gate's tests of another account on the loopback ports act as that
account, which needs root. Run as anyone else they are skipped, the last
line says how many (`ROOT_TESTS: 0 ran as another account, 7 skipped for
want of root`), and **the gate fails**, so that a green run is never one
that did not try them. `ICANHAZ_ALLOW_ROOT_SKIP=1` lets the skips through
(CI sets it: its jobs are not root).

The browser suite builds `icanhazd`, launches it with auto consent, a
throwaway jail and the echo model, and exercises every capability end to end
from a real page. Fixture components under `host/fixtures/` are committed;
see the README there.

## Who is the operator

Operator rights (every component in the store, `remove`, `publish`,
`unpublish`, visibility, the operator's own grants) exist only in the tray
(in-process) and on the daemon's `0600` Unix socket, `icanhazd.sock` in its
data directory, from the daemon's own account: the daemon reads the peer's
credentials on accept. An anonymous program on loopback TCP **that this
user runs** has a page's surface: it may ask for grants behind consent,
named "a local program" in the prompt, and sees only shared components.
A stranger (an anonymous caller from another machine, another account on
this one, the socket from another uid) gets the application handshake
and nothing else. Applications are identified by their session, wherever
they connect.

**Whose a loopback connection is.** A loopback port is open to every
account on the machine, so the daemon asks the kernel who owns the
socket at the other end of each loopback TCP connection and WebTransport
session (Linux: `/proc/net/tcp`, `/proc/net/udp`). Only a socket this
user's process made is local; over WebTransport, only a UDP socket
connected to the daemon, as Chromium's is. A client that binds without
connecting is not placed, and its page then uses the WebSocket:
Firefox's QUIC socket is one (seen with 155), so on Linux a page in
Firefox gets no WebTransport from the daemon. The page
of `ICANHAZ_CONSENT=surface` asks the same before it answers. Another
account's socket is a stranger's: with an
`Origin` it is closed unanswered (a page's name said by another account
is not that page, as from another machine), without one it has the
handshake only, so it cannot register an application or raise a prompt.
What this does not cover, plainly:

- a process of this user's can say any origin and is that page (it can
  read the daemon's store too);
- whatever this user runs that forwards into loopback (`ssh -L`, a port
  proxy) makes the far end this user;
- **macOS and Windows keep no record the daemon reads**: there a
  loopback peer is taken as before, another account included. It can
  say an approved page's origin, and if the prompt it raises under that
  page's name is approved with "remember", it is *its* key that is
  remembered. The `surface` page answers it too. On a
  shared Mac, run `icanhazd` with neither port bound
  (`ICANHAZ_WS_BIND=none`, `ICANHAZ_WT_BIND=none`) and use the socket,
  which serves no pages. The tray always binds both;
- on Linux without `/proc`, every loopback TCP peer is a stranger.

**Pages and remembered approvals.** A browser sets `Origin` and page
script cannot change it; pages are approved by origin under Hosts. An
origin on a loopback port (`http://localhost:5173`) is whoever listens on
that port: its approvals are remembered, and ridden, only while every
listener there is this user's (Linux); otherwise the page is asked each
time. An
approval a person chooses to remember is kept for a **key** the page
holds for this daemon, never a secret string: the page signs this
daemon's identity, its origin and the time, and the daemon takes that
signature once, within thirty seconds. Something else listening on the
port learns nothing it can use later or elsewhere. A secret an older
daemon stored is dropped at start; a page that still sends one is asked
at the tray like any other, and its prompt does not offer "remember"
(there is no key to remember it for). (`docs/agent-2026-11-13/loopback.md` has
both designs and what remains.)

The `icanhaz` command line talks to the socket by default (it finds it in
`$ICANHAZ_DATA_DIR`, else `~/.icanhaz`, as it finds `identity.pub`). It
checks the socket's peer credentials before sending anything and refuses
a socket another account serves, unless named with `--daemon unix:…`.
`--daemon ws://127.0.0.1:7777` still works for this user, with a local
program's rights; an operator-only call over it says to use the socket.

### Grants and applications from the command line

What the tray's Grants tab and applications list do, for a daemon with no
tray (a headless `icanhazd`, or the child an application starts: name its
socket with `--daemon unix:<its data directory>/icanhazd.sock`). The
operator's only: from loopback TCP, an application session or an iroh
peer every one of these is refused (`icanhaz:nocap/operator`).

```sh
icanhaz grants list [--holder <application>] [--subject <plugin>] [--json]
icanhaz grants show <grant>
icanhaz grants narrow <grant> '<clause>' [--check]   # --check: show the result, change nothing
icanhaz grants revoke <grant>                        # and what was narrowed from it
icanhaz applications list [--json]
icanhaz applications remote <application> on|off     # may it bind from another machine (iroh); refused on a child an application owns, where it is given in the daemon's configuration
```

A grant is named by its **handle**, 16 hex digits (a unique prefix of four
or more will do), never its bearer token: no output carries a token. The
listing groups grants by holder and, under an application, by plugin, and
shows each one's scope as sentences and as canonical text, what it has
spent (every `state.*` counter it has, `day_tokens` with its UTC day),
when it was issued and the handle it was narrowed from. `tokens` and
`day_tokens` count every token the provider processed for a call: the
prompt whether fresh, written to the provider's cache or read from it,
and the output, thinking included; one token is one token whatever it
cost (`docs/agent-2026-11-13/inference.md`, "What a budget counts").

Capping the YouTube plugin's labelling budget, then reading what it spent:

```console
$ icanhaz grants list --subject ezco/ytfilter@3f9a0c1e7b2d4a6f8e1c5b9d0a7f3e2c
proxy (application)
  ezco/ytfilter@3f9a0c1e7b2d4a6f8e1c5b9d0a7f3e2c
    6e7d4827accf0646  inference  [inference (any configured model)]
        allow: day tokens so far is below 200000
          allow state.day_tokens < 200000
        spent: bytes 0, calls 41, day_tokens 18230 (on 2026-11-16), tokens 18230
        issued 2026-11-14 09:12 UTC; until revoked
    b04c19e2d7a35f18  icanhaz:annotate/annotate@0.1.0  [annotate]
        scope: unrestricted
        spent: calls 41
        issued 2026-11-14 09:12 UTC; until revoked
$ icanhaz grants narrow 6e7d 'state.tokens < 50000' --check
would become (nothing changed):
  allow: day tokens so far is below 200000
  allow: tokens so far is below 50000
    allow (state.day_tokens < 200000) && (state.tokens < 50000)
$ icanhaz grants narrow 6e7d 'state.tokens < 50000'
narrowed; now: …
```

The clause is conjoined with the scope the grant has (to `allow`; to
`when` for a grant its application scopes, an event grant), so the result
is never wider whatever the clause says; the grant keeps its token and its
spend, and the application's copy follows on its change feed. A clause that does
not parse, is too large, or names nothing the grant's calls bind is refused
with the daemon's sentence.

## Authoring a capability

```sh
icanhaz capability wrap icanhaz:nocap/process@0.1.0   # a wrapper: forwards every method, ready to refuse or rewrite
icanhaz capability new mine --export example:mine/mine@0.1.0 --wit ./wit   # a novel capability
cargo build --release --target wasm32-wasip2 --target-dir target
icanhaz capability inspect target/wasm32-wasip2/release/<crate>.wasm
icanhaz capability add     target/wasm32-wasip2/release/<crate>.wasm   # private: only you see it
icanhaz capability add     target/…/<crate>.wasm --visibility shared   # pages, peers and applications see it too
icanhaz capability add     oci://ghcr.io/org/name:tag        # pulled by the daemon; the tag resolves to a digest once
icanhaz capability add     'iroh:<key>?addr=…#sha256:<hex>'  # a component another daemon holds (and shares)
icanhaz capability visibility <hash>                    # private or shared
icanhaz capability visibility <hash> shared             # set it (asks for a `components` grant)
icanhaz capability list                                 # every component, with its visibility
icanhaz capability publish <hash> acme/name:v1          # served by this daemon's registry (ICANHAZ_REGISTRY_BIND)
icanhaz capability published                            # the tags it serves
```

A scaffold vendors the daemon's WIT, generates the `Guest` impls (resource
wrappers included) and an `AGENTS.md` with the rules: imports are capabilities
only, authority comes from the grant, keep the WIT's asyncness. Once added,
the component is offered in the consent window for every grant kind it gates.
`examples/links` is a complete one: a backlinks index the editor's demo
drives, tested from a page through the real daemon.

The realistic path, with a second daemon as the publisher: it serves its
registry with the component published, the daemon behind the demo has a
credential for that registry, and the page names the component by hash and
source. Nothing of the publisher's is used remotely; the index runs on the
consumer over its own vault.

```sh
src/apps/icanhaz/scripts/demo-publisher.sh      # starts the publisher, publishes links, configures the consumer, prints the demo URL
```

The URL it prints is the editor demo (`web/editor-demo.html`, served by
`pnpm dev` in `web/`) with `links-provider` (the hash) and `links-source`
(the `oci://` reference); the consumer fetches the component, checks the
hash, and shows the consent card with where it came from. The browser suite
runs the same flow: its harness starts a publisher beside the test daemon.

### Configuration

The tray edits every declared configuration in-process. Over the wire,
configuration is **default deny**: a page, an iroh peer and an anonymous
local process are refused every `icanhaz:nocap/configuration` call, however
they connect. What answers:

- an **application session** (the `applications` handshake on a socket, or
  the in-process transport), for the declarations *that application* made:
  it declares under its own name (`<application>:…`, owner prefix `<application>/…`),
  and only it reads them back (secrets included: it is their consumer) or
  changes them;
- the holder of a **`configuration` grant** for one of the daemon's own
  declarations (`annotate`, `inference`, `registries`, `registry`), through
  `icanhaz:nocap/configuration-editor`. It is requested like any grant
  (`capability-kind::configuration({capability, write})`; consent reads
  "read the settings of annotate" or "change the settings of annotate"),
  listed, narrowed (`call.method`, `call.args.instance`) and revoked like
  any grant. A read leaves secret and private values out (annotate's
  `goals` and `policy` are private); only a `write` grant changes anything,
  and a secret or private value it leaves out is kept, unless the write
  moves where the secret is sent (inference's `kind` or `base_url`, a
  registry's `http`): then the instance's secrets are cleared and must be
  entered again, in the tray as over the wire. An owned daemon's
  `AutoApproveFor(owner)` never grants one; `ICANHAZ_CONSENT=auto` grants
  it to anyone, as it grants everything (tests and trusted networks only).

From the command line, for scripts and headless daemons, `icanhaz` asks the
daemon for the grant it needs (the daemon's consent decides, as for any
request), uses it once and gives it back:

```sh
icanhaz capability configure registry default username=me password=-          # the served registry's credential, one line from stdin
icanhaz capability configure inference spare kind=openai base_url=http://127.0.0.1:11434/v1 models=llama3   # a bare value takes the field's type
icanhaz capability configure inference default kind=anthropic api_key=@env:ANTHROPIC_API_KEY models=claude-haiku-5-5   # a secret from this shell's environment (`models` is required)
icanhaz capability configure registries ghcr.io username=me password:secret=@env:GHCR_TOKEN # a credential for another registry
icanhaz capability unconfigure registries ghcr.io
icanhaz capability settings annotate                                            # a read grant: secrets and private values left out
icanhaz capability configure annotate default labels=@file:labels.txt          # text of several lines, the whole file byte for byte
icanhaz capability settings annotate --field labels > labels.txt               # one stored value exactly, no newline added
icanhaz capability models work                                                 # the models backend `work` lists (the operator's only)
```

Any value may be `name=@env:VAR` (from the command's environment),
`name=-` (one line from stdin) or `name=@file:PATH` (a file of several
lines byte for byte; a file of one line, such as a key from `echo … >
key`, without its last newline). Give a secret that way: a value written on the command line stays
in the shell's history, and every local user can read it from the
process list while the command runs.

Some fields are text of several lines (annotate's `labels`, `heuristics`,
`rules`, `policy`, `goals`; inference's `models`, one per line, commas
still accepted): the tray shows a text area and keeps the value exactly
as typed, the last newline included; at most 64 KiB. They are `str`
values like any other, so values stored before read the same.

**Model discovery.** `icanhaz capability models <backend>`, and the
tray's "discover" beside a backend's `models`, ask the backend which
models its account lists, with its stored key and base URL: Anthropic's
`GET /v1/models` (paginated) and an OpenAI-compatible backend's
`GET <base>/models`; `echo` has none. Bounded (10 s, 5 pages, 500 ids,
1 MiB a page, ids of plain characters only); it stores nothing. A model
keeps the lifecycle its provider gives (Anthropic's `active`,
`deprecated`): `--long` (`-l`) prints a tab and the lifecycle after an
id when it is not `active`, and the tray shows the word after the id;
plain output is ids alone. Asked against the real endpoint on
2026-11-18: 15 models, `claude-sonnet-4-5-20250929` deprecated. The
tray asks the *saved* backend, so its button waits for a save while the
form changes the kind, the base URL or the key. Refusals read as the
daemon says them, in the tray and on the command line alike: "this
backend has no API key", "the provider refused the key", "there is no
inference backend `x`: save the backend first".

```sh
icanhaz capability configure inference work kind=anthropic base_url=https://api.anthropic.com api_key=@env:ANTHROPIC_API_KEY models=claude-haiku-5-5
icanhaz capability models --long work
```

The `icanhaz` command talks to a daemon over its multiplexed WebSocket, the
same framing a page uses.

## Annotate

`capabilities/annotate` labels content (a feed item, an article) under
**public criteria** and gives the user's **private verdict** over the labels
(design: `docs/agent-2026-11-13/annotate.md`). It exports
`icanhaz:annotate/annotate@0.1.0`: `open(grant)` yields a session whose
`annotate(items, mode)` returns one outcome per item (`annotated`, `pending`,
`denied`, `failed`; the source `model`, `rules` or `store`; the verdict) and
whose `rubric()` names the criteria in force. The logic is the plain library
`capabilities/annotate/core`; the component is glue over three imports:

- `icanhaz:nocap/inference`, opened with the session's own grant: the daemon
  runs it under the inference grant the requester **delegated** to the
  annotate grant, so that grant's model list and budget clauses hold and its
  `state.tokens` pays. A refusal (`out of scope: …`) is `denied` on that
  batch's items; stored hits in the same call still come back. Two fixed
  prefixes of `detail` say more, structurally (mission 8,
  `annotate_core::refusal`): a `denied` whose detail is `out of scope:
  budget spent: …` is a spent budget (the gate found the clause would
  admit with every `state.*` counter at zero), and a `failed` whose detail
  starts with `provider: ` ended in the provider's error frame, not in a
  reply that could not be used.
- `icanhaz:nocap/settings`: the rubric, a builtin declaration of the daemon's
  (`annotate`, one instance, edited in the tray or with `icanhaz capability
  configure annotate default …`): `labels`, `heuristics`, `rules`, `model`
  (the public criteria, hashed into `rubric.version`), `batch`, `policy` and
  `goals` (private: never in a prompt or a stored record, and left out of
  every wire reply, a `configuration` grant's included), `shared-store`.
  A save whose rubric does not parse (three labels with the default
  policy, which names a fourth) is refused with the parser's line, at the
  tray, the command line and a `configuration` grant alike, and nothing
  is stored; one stored before that check still loads, and the tray warns.
- `icanhaz:nocap/state`: annotations stored canonically under
  `a/<rubric version>/<sha256(subject)>/<content digest>` in the caller's
  `holder` space (or, with `shared-store` on, the provider's), a sixty-second
  in-flight mark so two concurrent calls pay once, a ten-minute mark for an
  item the model did not answer, and the previous version's rows deleted when
  the rubric's criteria change.

Items are asked `batch` (default 20) to a model call. An answer from a call
of more than one item whose verdict would remove the item is not used: the
item is asked again alone and that answer stands, so one item's text cannot
get its neighbours removed. That is one more call (a single-item one) per
removal, at most twenty a call (`MAX_CONFIRMATIONS`), all at once; past
twenty, or when the second
call fails, the item is `pending` and kept. Each stored annotation says how it
was judged (the `batch` extension: items in its model call, 0 for the rules).

The daemon registers the component at start (from
`capabilities/annotate/target/…/annotate_capability.wasm`) as **shipped**
under the name `annotate` and as the **default provider** of its interface:
a `component` request naming neither `via` nor `provider` resolves to it, and
follows an upgrade of it.

### `icanhaz:nocap/state` and `icanhaz:nocap/settings`

Two raw host interfaces (`wit/host.wit`, `host/src/owned_state.rs`) any
component may import, brought ones included: they are safe by construction.
Every call takes the grant the component was opened with; the daemon
resolves its **owner** from the grant alone: a live `component` grant, its
provider (the `via` chain's head, else `provider`, else the default), which
must head the chain the call runs on (a token learned as data opens nothing
elsewhere), named by its shipped name when the daemon shipped that hash and
by the hash otherwise. The provider must be running **alone**: a chain
(wrappers chosen at consent, or components wired in as its imports, which
are handed its token) shares one store, so a chained provider has no state
and no settings at all. A wrapped or chained annotate therefore has no
rubric and no store; it says so (`denied: … running alone …`). Never by the interface name: a component exporting
`icanhaz:annotate/annotate` under another hash gets its own empty space and
no settings. `state` has a `provider` space per owner and a `holder` space
per owner and principal; 64 MiB and 200,000 keys in the provider space,
16 MiB and 50,000 in each holder space, 4 MiB per `set`, all checked before
anything is written; rows with `ttl-secs` expire (absent on read, swept daily). `settings`
returns the owner's declared configuration with unset fields at their
defaults; empty for a component the daemon did not ship.

### From the command line

```sh
icanhaz annotate --url https://youtu.be/dQw4w9WgXcQ --title "Never Gonna Give You Up" \
                 --medium video --field channel="Rick Astley" --context views=1.5B
icanhaz annotate --items feed.jsonl            # {"url", "medium", "title", "fields", "context", "text", "transcript"} per line
icanhaz annotate --items feed.jsonl --stored   # the store only: misses are `pending`, no tokens
icanhaz annotate --rubric                      # version, labels, model
icanhaz annotate --items feed.jsonl --inference-allow 'state.tokens < 20000'
```

It asks the broker for an inference grant and an annotate grant lent it
(consent decides both), prints one JSON line per outcome, and revokes both.
The default tests run the capability under `echo` (the prompt's draft lines
come back, so the labels are the rules' and the real parser runs); one test
asks a real model only with `ICANHAZ_REAL_MODEL_TESTS=1`
(`ICANHAZ_ANTHROPIC_API_KEY`, `ICANHAZ_TEST_MODEL`):

```sh
ICANHAZ_REAL_MODEL_TESTS=1 cargo test -p icanhaz-host -p icanhaz-broker -p ezcap -p annotate-core --lib five_items_through_a_real_model -- --nocapture
```

### What applications serve

An application can serve interfaces of its own through the daemon
(`applications.declare` with `serve`; `docs/agent-2026-11-13/provided.md`).
Another program calls them with a `provided` grant of the one function
(consent shows the application, the kind and what it is pinned to),
through the daemon. From the command line, `icanhaz call` calls any of
them with no stubs compiled in (`docs/call.md`): the types are the
application's own declaration, read from the daemon as the operator;
arguments and results are WAVE, the component model's value notation;
the grant is asked for like any caller's and given back after.

```sh
icanhaz call notes example:notes/store@0.1.0 get '"shopping"'
icanhaz call notes example:notes/store put '"shopping"' '{title: "Shopping", tags: ["home"], body: some("milk")}'
icanhaz call notes example:notes/store get '"shopping"' --pin alice     # an interface granted only pinned
```

It exits 2 when the daemon refuses the grant and 3 on a deadline
(`--consent-timeout`, 120 s; `--timeout`, 30 s). Functions that take or
return a resource or a stream are refused: the command calls value-only
functions.

## The tray

The tray is the daemon with a window: it reads the variables `icanhazd`
does, `ICANHAZ_DATA_DIR` included (its store, socket and jail there, no
demo tree, the user's legacy trust files untouched; its hosts allowlist
stays strict). A release build, after `build-wasm.sh` (the tray embeds
the shipped components as `icanhazd` does):

```sh
src/scripts/release-tauri.sh tray   # target/release/icanhaz-app; the bundles in dist/release/tray/
```

That is `pnpm tauri build` in `src/apps/icanhaz/app` (arguments after
`tray` go to it, e.g. `--bundles deb,rpm`), then the bundles it made
copied to `dist/release/tray/`. Ship those copies, not
`target/release/bundle/`: the tray and eznote share that directory (one
cargo workspace), and either app's AppImage step clears
`bundle/appimage/`, the other's AppImage with it.

`src/scripts/check-release.sh` builds it with `witm`, `icanhazd`,
`icanhaz` and eznote from a clean tree, starts each once, and fails if
the tree is dirty after or a bundle a build reported is gone.

Capabilities are a list; opening one shows the interfaces a grant of that
kind is used through (derived from the store), the components that can
provide it, and its settings. A store component's page shows its hash,
origin, what it provides, and its exports and imports. The daemon's own
registry credential and the credentials for other registries live under
Settings.

Grants are grouped by who holds them: a site's origin, "a local program",
this machine's operator, a peer, or an application, and under an
application by the plugin (subject) it holds them for. Each grant shows
what it is of (a provided kind by its resource name, with the application
providing it), what it is provided through, its scope as sentences and when
it lapses ("until revoked" for an application's). Beside "revoke",
"narrow…" opens a field for one CEL clause: it is checked as it is typed
(`check_grant_narrowing`; the scope it would leave is shown, or the
checker's message), and applied in place (`narrow_grant`), which for a site
also forgets the pairing that covered the wider scope. An application's
event grant (an opaque kind) is narrowed on its `when`, which the
application evaluates; every other grant on its `allow`.

Registered applications are listed under Hosts with their key
fingerprints, how many grants each holds, and a switch for whether it may
connect from another machine (`set_application_remote`, off by default;
an application given in the daemon's configuration is changed there).
"Remove" first says that every grant it holds is revoked and its key
forgotten. See `docs/agent-2026-11-13/grants.md`, "The tray's window".
