# What is next in icanhaz

The design of record is the platform RFC
(`src/typescript/markdown-editor/docs/gap-analysis-and-platform-rfc.md`,
§13 to §16). This is the list of what remains, as of 2026-11-14 (after the sixth
mission, `agent/icanhaz-2026-11-13`), with why each is deferred where it
is. Landed work is described in the README, the RFC's milestone statuses
and the mission's review document (`docs/agent-2026-11-13/README.md` at the
repository root), not here.

## Decided, not started

- ~~**`unreachable` and `budget` in the plugin WIT's `annotation-status`**~~
  Built in mission 8 (A5): `witmproxy:plugin@0.0.10`, W2 first. Left: the
  two as real cases of `icanhaz:annotate` (they travel as `detail`
  prefixes, `annotate_core::refusal::{SPENT, PROVIDER}`) when that
  interface next takes a version for its own reasons; and a whole
  annotate call refused for its budget still reads as a refusal in
  ytfilter (the call's error is the gate's sentence).

- **The MCP front.** `docs/mcp.md`. Deferred on purpose: the waiting model
  (consent, streams, sessions as pollable handles) wants more thought
  before code.
- **An `http` capability.** Deferred deliberately: outbound HTTP is the
  exfiltration channel, and a grant over it needs a scope model (hosts,
  methods, bodies, budgets) that is designed rather than allow-listed.
  wassette's example catalogue (weather, GitHub, arXiv) is the corpus to
  test it against once it exists. `inference` for witmproxy plugins and
  `annotate` were built without it, on purpose: a plugin that called a
  provider itself would hold the key, and its budget could not be enforced.
  The daemon holds the keys and the plugin holds a grant.
- **Scaffolds in other languages** (JavaScript, Python, MoonBit). The Rust
  scaffold handles resources; the others are `icanhaz capability new
  --lang`.
- **Reproducible-build attestation.** The store carries `provenance` and a
  `reproducible` flag nobody sets. The design: a daemon identity rebuilds
  from the provenance and signs a statement over the hash; the consent card
  shows who attested. The store never builds.
- **A share-bundle entry for a component reference.** A bundle today
  carries certificates ("use mine, where it lives"). The other kind of
  sharing, "here is the component, ask your own daemon for it", is a
  bundle entry with the interface, provider hash and source, opened by a
  page as a component request. The request side exists; the bundle format
  and `openBundle` do not. Waits on the editor consuming novel
  capabilities (see the editor brief).
- **A peer's novel capability used where it lives.** Certificates and
  `redeem-at` forward inference and process calls to another daemon; a
  novel interface (`example:links/links`) is not forwarded yet. The
  `provided` route (`docs/agent-2026-11-13/provided.md`) is now the generic
  mechanism, for an interface a connected application serves: the
  application declares it (`applications.declare` with `serve`, in the WIT
  namespace equal to its name), and the daemon gates each call against a
  `provided` grant, decodes the arguments with a WIT-driven decoder (no
  wasmtime store), admits them under the grant's clause and forwards the
  call over the connection the provider opened, the token replaced by a
  call context. It carries flat functions whose first parameter is
  `grant: string` and whose result is a `result`, with values only. What is
  missing for a peer: a route whose provider is a remote daemon (an iroh
  connection rather than an application's session, the remote's certificate
  as the credential), the peer's consent to what a remote may ask of its
  vault, and a diagnostic channel so a caller can tell "denied" from
  "unreachable" (see below). Resources and streams, and serving over iroh,
  are the next two items.
- **Resources and streams over the provided route.** A served function may
  not take or return a `resource`, `stream` or `future` (a body is a
  `list<u8>`); `declare` refuses them. Resources need the handle registry
  to span two processes; streams and futures need the relay to carry
  sub-frames, which it does not (it buffers values). The alternative the
  design weighed is a forwarding component generated from the WIT, which
  reuses the router whole, resources included, but needs a guest compiled
  at run time.
- **Serving a provided interface over iroh.** A remote application can call
  the daemon over iroh but cannot provide an interface: the daemon-initiated
  streams that carry a forwarded call are served on sockets
  (`MuxClient::serving`) and not on the iroh connection, because nothing
  needed it. It is accepting bi-streams on the connection the client opened
  and handing them to the application's `ProvidedServer`.
- **A remote daemon over iroh only.** witmproxy reaches a daemon on another
  machine over iroh, the node id as the pin; plain `ws://` is loopback-only,
  `wss://` is not built, and a forwarded connection (`ssh -L`, a tailnet
  proxy) is refused, since the session handshake signs the connection it
  travels on and a forward is a relay. iroh needs UDP (or n0's relays, when
  the operator enables them): an HTTP-only proxy does not carry it. `wss://`
  with the session bound to the TLS channel would add a second way.
- **Personal fit for `annotate`.** Labels under public criteria are built,
  and the verdict is computed locally from them by the user's policy
  (thresholds). A model-judged fit against the user's free-text goals is a
  second, private call (items' titles and labels plus the goals in, a
  per-item score out, stored per holder under a hash of the goals); it is
  designed and not built, because the policy answers the first consumer's
  question and the call doubles the cost of a feed.
- **Signing and exchanging annotations.** An annotation is built to be
  shareable (self-contained, integer scores, a canonical stored encoding, a
  producer that is not the daemon's network identity, nothing private in
  it), but nothing exports or imports them. The design is `export(subjects)`
  and `import(sealed)`, where `sealed` is the stored bytes and a signature,
  a compatible addition; whose annotations to accept is then a setting
  beside `shared-store`.
- **The decoder's tests, and the forwarded benchmark.** The WIT-driven
  decoder of the provided route is tested against `wrpc-wasmtime`'s codec
  through a dummy component; it is not yet tested against the
  `wit-bindgen-wrpc` stubs a provider runs, with larger generated values, or
  fuzzed with arbitrary bytes. The benchmark's forwarded rows were taken
  under load and are not to be believed; rerun them on a quiet machine.
- **`when` environments from WIT.** An application's event kinds are held
  at the daemon as opaque kinds: the scope is stored, shown and fed back,
  and the application type-checks it. Generating the environment needs
  value-typed context records in the plugin's WIT, a declaration of which
  record each event kind binds, and member-function support in `ezcap` or a
  migration of every installed clause from `request.host()`; the last is a
  breaking change for plugin authors.
  `provided` route (`provided.md`) is now the generic half: the daemon
  serves an interface it does not implement, gates each call against a
  grant with a WIT-driven decoder (no wasmtime store, values only), and
  forwards it over a connection the provider opened, the token replaced by
  a call context. What is missing for a peer: a route whose provider is a
  remote daemon (an iroh connection rather than an application's session,
  the remote's certificate as the credential), interfaces with resources
  (the handle registry spanning two processes), streams and futures (the
  relay buffers values only), the peer's consent to what a remote may ask
  of its vault, and a diagnostic channel so a caller can tell "denied"
  from "unreachable".
- **What applications serve, beyond what witmproxy serves now.** witmproxy
  serves `witmproxy:host` (one plugin's storage, the plugin list) through
  the route, and `witm host …` (witmproxy's own command line) uses it. Next: serving over iroh
  (the daemon forwards nothing on a remote application's connection, so
  witmproxy declares without `serve` there); a generic `icanhaz provided
  call <interface> <function> [json…]` (it needs the served WIT at the
  caller, which the daemon does not hand out, and a JSON-to-WIT encoder);
  plugin storage that survives a witmproxy restart (it is in memory, and a
  caller reads it empty after one); enabling and disabling plugins, with a
  scope of their own. (`witmproxy:host` as a declaration of its own, W2,
  is built: mission 8.)
- *Built in mission 9 (U3):* a world, once declared, never retired
  (host A5 2). Now a world whose latest declaration owns no names and
  that no live grant names is retired, and only live worlds count
  toward the eight (`docs/agent-2026-11-13/provided.md`, "Mission 9: a
  world retires"). Left: a route written after a concurrent forget is
  never removed (memory only).
- **The declarations' encoding** (W2's limit). A digest is the SHA-256 of
  `wit-component`'s encoding of the declared WIT, generated by witmproxy's
  `build.rs`. A `wit-component` bump that encodes the same WIT otherwise
  moves both of witmproxy's digests, and stops every grant other programs
  hold on `witmproxy:host` until they ask again, though nothing they were
  checked against changed. A digest over a canonical form of the resolved
  interfaces would not move; not built.
- **Bounds on the daemon's streams at an application** (host review 11,
  finding 5). witmproxy answers at most 64 forwarded calls at once and
  decodes no parameters past 4 MiB, but the streams a daemon opens are
  accepted by the client library (`MuxClient::serving`) under the
  transport's bounds only (1,024 streams a socket, 4 MiB unread each): a
  cap at accept belongs there.
- **A content plugin cannot see an upstream failure** (host review 11,
  finding 6). The host now fails the client's response when a plugin read
  a failed upstream body, but the guest's stream still just ends: telling
  it (an error it can read, so it can stop rewriting early) is a change to
  the plugin WIT.

- **A files' grant over a directory the requester names.** A
  `filesystem` request names a path under the daemon's root and nothing
  outside it. An application whose files are a folder of the user's own
  (a notes app) can use the daemon for them only when the daemon is
  rooted at or above that folder, and learns the root by asking a
  read-only grant first. A request naming an absolute directory, shown
  at consent ("read and write ~/Documents/notes"), would make that one
  prompt and no configuration. It changes what the jail is, so it is a
  design of its own. Short of it: the root in the install record beside
  the socket, for programs of the daemon's own user.
- **A working directory for a terminal.** `terminal-request` has a
  shell and `jailed`; the session starts in the daemon user's home. A
  `cwd` in the request, shown at consent and held under the root, lets
  an editor open a terminal where the note is. A client must not type a
  `cd` for the person instead.
- **A sandboxed shell.** `terminal-request` can ask for one (`jailed`)
  and the daemon has none, so it refuses the request (`unsupported`)
  before anyone is asked. The SDK's pages ask for it that way, so they
  have no terminal until it is built; a client that means the login
  shell says so (`jailed: false`) and is granted that at consent.
- **Why a session ended.** A terminal session whose grant was revoked
  ends as a shell's exit does; a reason on the stream's end (or the
  kind-2 frame `inference` has) would let a client say "revoked".

- **A daemon a page can check.** An application checks the daemon's
  signature over the connection (`applications.hello`); a page is
  refused that call, and `broker.identity()` is an unsigned answer any
  listener on the port can copy. A page that wants to hold a daemon to
  the identity it first met can only have it certify a grant with a
  nonce in the clause (`broker.certify`) and check the signature
  itself: that proves the key, after a grant was asked, and not the
  connection (a relay to the running daemon passes). A `prove(nonce)`
  on the broker, answered to any caller, signed over the nonce and the
  connection's address pair as `hello` is, would let a page check
  before it asks for anything.
## Small and known

- **Whose a loopback peer is, off Linux.** The daemon reads the owner of
  a loopback peer's socket from `/proc/net/tcp` and `/proc/net/udp`
  (`host/src/peer_owner.rs`; `docs/agent-2026-11-13/loopback.md`). macOS
  and Windows have no such file, so there another account on the machine
  is still taken for the user on the TCP and WebTransport ports: it can
  say an approved page's origin, and reach the tray with `register`.
  macOS has the fact in `sysctl net.inet.tcp.pcblist_n`
  (`xsocket_n.so_uid`); Windows in `GetExtendedTcpTable`. On Linux,
  `sock_diag` would answer by exact lookup instead of reading every row.
- **A page's pairing: what is left.** The proof a page presents does not
  name the capability it is asking for, so within its thirty seconds it
  stands for anything already remembered for its key. A daemon-signed
  challenge would let a page present nothing at all to something that is
  not its daemon (today such a listener gets one signature it cannot
  use). Plain `ws://` is not an authenticated channel: a process of this
  user's that holds the port while the daemon answers elsewhere can
  carry a page's session across and read its tokens.
- **A page checks the daemon it talks to (host review 25, finding 2).**
  `@joinezco/icanhaz-web` takes `identity()` from whatever answers on
  the port: a squatter there while the tray is down is a new daemon to
  it. The SDK's page route has a check that needs no new wire function
  (`icanhaz-sdk/src/pin.ts`: the first identity is remembered, and the
  daemon certifies the grant just given over a fresh nonce), but it
  comes after the first request, works only for a kind with an
  admission environment, and leaves a persisted grant each time. Every
  page needs `broker.attest(nonce)` (a signature under its own domain
  over the nonce and the origin, checked against the identity first met
  at that address, before anything else is sent): a function added to
  the broker's WIT, which every guest vendors. Designed in
  `loopback.md`, not built; the SDK's pin then moves onto it.
- **The owner lookup by exact lookup (`sock_diag`).** Each lookup reads
  every row of the socket table (a third of a second with 60,000
  sockets); they are bounded to eight at once and off the accept loop.
- **The root-only tests in CI.** They are skipped there
  (`ICANHAZ_ALLOW_ROOT_SKIP=1`): `sudo`, or a user namespace with a
  mapped range, would run them.
- **A loopback origin's prompts.** Another account that holds an
  approved `http://localhost:<port>` can still raise prompts under that
  name (nothing is remembered for it). Refusing such a page outright
  would also refuse a development server published from a container.
- **WebTransport for Firefox on Linux.** The daemon places a UDP peer
  only by a socket connected to it; Firefox's QUIC socket is bound and
  not connected, so its pages are refused WebTransport and use the
  WebSocket. Placing an unconnected socket needs something the socket
  table does not say (who sent a datagram that is already delivered).
- **A share of the used-proofs table for each origin.** The daemon
  holds at most 4,096 used pairing proofs for a minute each, by any key
  that verifies. One approved origin can fill it with throwaway keys,
  and no page's remembered approval works until they age out (every
  request is then asked).

- witmproxy recovery (mission 7, fix round C), left open for time: the
  transparent proxy does not carry CONNECT scope errors into the
  connection; the rewritten-context breaker test needs a new adversarial
  mode; a spinning guest is not cancelled by its caller until the epoch
  deadline. Details in `docs/agent-2026-11-13/recovery.md`, "Open".

- The tray's capability descriptors (`broker/src/capabilities.rs`: id,
  icon, descriptions) are presentation metadata kept in the source. Their
  identity is derived from the store; only the words are not.
- The tray has no page for what the registry publishes; `icanhaz
  capability published` is the only view.
- Registry pulls are anonymous-or-basic. Bearer tokens from `docker login`
  are honoured for pulling; the served registry issues none.
- The served registry speaks plain HTTP, so its Basic credential crosses
  the wire in the clear beyond loopback. On a tailnet that is the tailnet's
  encryption; anywhere else put it behind a TLS proxy, or give it a
  certificate the way the WebTransport listener has one. A consumer reaches
  a registry on its own machine over HTTP without being told; a plain-HTTP
  registry elsewhere needs `http` set on its `registries` entry.
- The browser runtime reports a call the daemon refused as `NoReply`
  without the reason, since wRPC carries no error frame for a refused
  route. The reason is in the daemon's log. The same holds for a call to a
  provided interface: a refusal at the gate reaches the caller as
  `CallError::Unreachable`, the same as a provider that is gone. With
  forwarded calls this is more wanted than it was; a diagnostic side channel
  is the first thing to add after `provided`.
- The `icanhaz` CI workflow has not run on a pull request yet; its first
  macOS run exercises the terminal test against the runner's shell.
- The editor has no wikilink syntax; the links example treats `[[name]]`
  as text and markdown links as primary.
- A component package with a separate `types` interface (the shape
  `icanhaz capability new` scaffolds) makes the component import
  `<pkg>/types`, which the validator refuses as "not a capability
  interface". Annotate exports `types` from its world as a workaround. A
  type-only import grants nothing and could be allowed.
- A component's function whose types name a resource the *host* gives it (a
  `descriptor` it imports, say) is not served to callers, and the daemon says
  so when it loads one: wRPC's bridge carries the resources a guest defines.
- Every component store has limits (256 MiB a memory, 32 memories), so one
  store may hold 8 GiB; a memory budget per store is a TODO. A guest that
  traps poisons its store and the router retires the chain, dropping every
  handle minted on it; on a shared chain (the shipped filesystem's default)
  a holder that can make the guest grow past the limit drops everyone's open
  descriptors. Per-grant stores would contain it.
- The daemon does not stop a component's call when its caller resets the
  stream: a completion is dropped when it next writes, so a model that is
  thinking keeps its provider request until then.
- Persistence is partial. A grant's counters reach its row only when an
  inference completion settles, or the row is rewritten; a call in flight
  when the daemon stops is not counted. Pairings and the hosts allowlist
  still persist through detached tasks, so a `forget` can lose to the
  `remember` before it (grant rows have an ordered writer). An approval's
  budget outlives its pairing.
- A headless `icanhazd`'s host list is permissive while empty, so any iroh
  peer may raise ordinary consent prompts; only application registration
  needs approval by name. The `serves` check in `broker.request` runs before
  the hosts gate, so an unapproved origin can learn whether an interface is
  served.
- Consent surfaces return a lifetime whether or not the human chose one, so
  an application's `request-for` grant never lapses (a per-request lifetime
  is a later change), and the consent card shows "remember this site" for
  an application's request, where there is no site.
- The tray's `list_grants` uses a grant's bearer token as its `id`, so the
  window holds every token (it never renders one); `GrantView::handle`
  (what the operator interface and `icanhaz grants` name a grant by) would
  keep tokens out of the webview, with `Operator::resolve` at the commands. When the store will not open the daemon
  runs with an ephemeral identity but leaves the old `identity.pub` in
  place, so an application pins a key the daemon no longer has. The scope
  renderer has no sentence for `size(x) < n`.
- `ezcap::canon` is a second CEL parser, to be kept in step with the CEL
  grammar, and `Scope`'s fields are `pub`, so the canonical form is
  enforced at the entry points and the membrane rather than by
  construction. `ezcap/tests/membrane.rs` (the containment property test)
  is not run by `check-icanhaz.sh`, which runs `--lib` only.
- `scripts/build-wasm.sh` rewrites the committed fixtures
  (`host/fixtures/*.wasm`) with different bytes on another machine or
  toolchain even when nothing changed, so every run of `check-icanhaz.sh`
  leaves the tree dirty.

## Known good, worth keeping in mind

- No store has WASI preopens; file authority enters only through
  `jail.open(grant)`. Keep it that way when adding a capability.
- A novel interface's methods are admitted under their bare name, the way
  the environment generated from the WIT declares them.
- Fixture and example crates vendor the daemon's WIT; `scripts/build-wasm.sh`
  refreshes and rebuilds all of them, and CI runs it.
