# `grants`: an application holds its grants at the daemon

Status: design, revised after its critique (see "Critique" at the end).

A word first. The brief says "a foreign host". The broker already has
`Hosts`, the allowlist of origins that may prompt, so this note and the
code say **application** for a native program that registers with the
daemon (witmproxy), and keep "host" for what it already meant.

## Problem

witmproxy issues a plugin's capability grants in its own in-memory
`GrantStore<PluginKind>`. The tray cannot list, narrow or revoke them, a
restart forgets them, and `broker.consent` (the only thing the daemon does
for witmproxy today) issues nothing. Decision 2 moves the grants to
icanhaz, whichever mode witmproxy reaches it in, and lets witmproxy keep
admitting calls in-process from a copy.

Three things are missing at the daemon:

1. An **application identity**. A native client with no `Origin` is the
   anonymous principal `local`; every local process shares it, and
   `broker.granted` hands back that principal's bearer tokens.
2. A **kind the daemon does not implement**, with a real admission
   environment, so a scope is type-checked at the daemon and the tray can
   validate a narrowing.
3. A **feed**: what changed on the grants an application holds.

## Design

### Identity: keys both ways, no secret on the wire

An application has an Ed25519 key pair (`ezcap::Keypair`, what the broker
already signs certificates with). The daemon knows applications by name
and public key. Nothing secret crosses the connection, in an environment
variable, or into the daemon's store.

- **Session.** After connecting, as ordinary calls on the socket:
  1. `applications.hello(name, nonce-a)` returns `nonce-d`, the daemon's
     public key and its signature over
     `"icanhaz-app-hello-v1" ‖ name ‖ nonce-a ‖ nonce-d`.
     The application verifies it against the daemon key it **pinned**. A
     process squatting on the daemon's port cannot produce it, and the
     application adopts nothing from a connection that fails this.
  2. `applications.prove(signature over "icanhaz-app-prove-v1" ‖ name ‖ nonce-d ‖ nonce-a)`
     binds the *connection* to the application (`AppSessions`, keyed by
     the transport's connection id; `ReqCtx.app` on every later
     invocation on that socket). A handshake that carried `Origin` is a
     browser and can never bind. Nonces are 32 random bytes, single use,
     dropped with the socket.
- **Registration.** `applications.register(name, public-key, reason)`
  raises consent at the daemon, showing the name and the key's
  fingerprint (which witmproxy also prints), and returns the daemon's
  public key for the application to pin. Idempotent for the same name and
  key (a lost reply is retried, not bricked). The same name with another
  key is refused without a prompt: the human removes the application at
  the tray first, and **removing an application revokes every grant it
  holds** and forgets its declarations, so the next registrant of the name
  inherits nothing. Names are `[a-z0-9-]{1,32}` minus `local`, `http`,
  `https`, `ws`, `wss`, `iroh`, `peer`.
- **Child mode.** The parent generates the pair, gives the child its
  *public* key (`ICANHAZ_APPLICATION=<name>=<public key>`; not a secret,
  so a process the daemon spawns under a process or terminal grant learns
  nothing by reading its environment), and pins the identity the child
  prints on its ready line, read from the pipe of the process it started.
- **Embedded.** The in-memory transport names its application; no
  handshake.
- First contact with a daemon somebody else runs is trust on first use:
  the registration reply is where the application learns the key to pin.
  The fingerprints on both sides are for the human who wants to check.

### Principals are structured

A grant records `app: Option<String>` and `subject: Option<String>`
beside its principal, in memory and in its durable row. **Every
authorisation decision compares those fields exactly** (and the principal
*kind* wherever principals are compared); nothing matches a prefix of a
principal id. The principal an application's grant shows is
`installed-app`, id `<app>` or `<app>:<subject>`, display name
`<subject> (<app>)`: for people, not for checks. A subject is 1 to 128
bytes with no control characters.

### A kind an application provides

`capability-kind` gains a case (appended; existing discriminants keep
their wire values):

```wit
provided(provided-request),

record provided-request {
  /// A kind path in the application's declared WIT:
  /// `witmproxy:plugin/capabilities.local-storage-client`.
  kind: string,
  /// The application that declared it.
  app: string,
  /// What the grant is pinned to at the provider (a plugin id for
  /// per-plugin storage). A provider parameter like a filesystem root:
  /// shown at consent, fixed for the grant's life; no clause can widen it
  /// because no clause can name it.
  pinned: option<string>,
  /// The digest of the declaration its scope was checked against. Set by
  /// the daemon; a requester leaves it empty.
  declaration: option<string>,
}
```

- **Declarations are immutable by digest.** `declare` with bytes already
  declared is a no-op. Changed WIT is a new declaration beside the old
  one: environments are keyed `<app>#<digest>#<kind>`, a grant names the
  digest it was checked against, and an old declaration is dropped when
  no grant names it. Nothing ever replaces a membrane under a live grant.
- **Opaque kinds** (event kinds whose `when` runs over witmproxy's own
  event environment) have no environment at the daemon: the scope is
  stored, shown and fed back; a clause is checked only for being a closed
  expression; the application type-checks it. The daemon **denies** any
  call it is itself asked to admit on an opaque grant.
- **No environment, no admission.** A grant with a restricted scope and no
  membrane instance is refused by `admit`, and dropped at restore.
  (Today `admit` returns Ok for it: a persisted grant whose environment
  failed to load would admit everything.)
- Until `provided` lands, only the declaring application may ask for a
  grant of its own provided kinds.

### `icanhaz:nocap/applications`

```wit
interface applications {
  use types.{capability-kind, denied};
  use ezco:ezcap/types@0.1.0.{scope};

  record daemon-hello { nonce: list<u8>, identity: string, signature: list<u8> }
  hello: func(name: string, nonce: list<u8>) -> result<daemon-hello, denied>;
  prove: func(signature: list<u8>) -> result<_, denied>;
  /// Returns the daemon's identity, to pin.
  register: func(name: string, public-key: string, reason: string) -> result<string, denied>;

  /// `wit` is a binary-encoded WIT package with its dependencies. `kinds`
  /// get admission environments; `opaque` kinds do not; `serve` names
  /// interfaces the application answers calls for (provided.md; refused
  /// with `unsupported` until that lands). Returns the declaration's
  /// digest.
  record served { interface: string, pin-required: bool }
  record declaration {
    wit: list<u8>,
    kinds: list<string>,
    opaque: list<string>,
    serve: list<served>,
  }
  declare: func(declaration: declaration) -> result<string, denied>;

  /// A grant this application holds, for itself or for a subject.
  record held-grant {
    token: string,
    subject: option<string>,
    kind: capability-kind,
    scope: scope,
    /// None: until revoked. An application's grants do not lapse on the
    /// consent window's default hour.
    expires-in-secs: option<u64>,
    summary: string,
    /// The position in this daemon's change log at which the grant came
    /// to be as described. A holder applies a state only over an older
    /// one.
    revision: u64,
  }

  /// Ask for a grant on behalf of `subject`. Consent is raised at the
  /// daemon as for `broker.request-scoped`, showing the subject and the
  /// application. `want` may be a `provided` kind of this application's,
  /// or a kind the daemon serves (inference, a store component), which
  /// the application then uses on the subject's behalf with the token.
  /// Delegated tokens in a component request must be held for the same
  /// subject.
  request-for: func(subject: string, want: capability-kind, scope: scope, reason: string) -> result<held-grant, denied>;

  /// Tighten a held grant in place: same token, scope conjoined with
  /// `extra`. (`broker.narrow` mints a child; this does not.)
  restrict: func(token: string, extra: scope) -> result<held-grant, denied>;
  release: func(token: string) -> result<bool, denied>;
  /// Everything held for a subject: a plugin removed.
  release-subject: func(subject: string) -> result<u32, denied>;
  held: func() -> result<holdings, denied>;

  record cursor { epoch: string, revision: u64 }
  record holdings { cursor: cursor, grants: list<held-grant> }
  variant state { revoked, current(held-grant) }
  record change { revision: u64, token: string, state: state }
  record change-batch {
    cursor: cursor,
    changes: list<change>,
    /// The cursor given was from another daemon process or fell off the
    /// log: reconcile from `held`. Answered at once.
    lost: bool,
  }
  /// Long-poll. `none`: the current cursor and no changes, at once.
  /// Otherwise changes after `after` on grants this application holds,
  /// waiting up to `wait-ms` (at most 30 s) when there are none.
  changes: func(after: option<cursor>, wait-ms: u32) -> result<change-batch, denied>;
}
```

Every call but `hello`, `prove` and `register` needs a bound session and
is `not-authorized` without one.

Why a long-poll and not a `stream<change>`: every call across a process
has a deadline (decision 6), reconnecting is the same call with the last
cursor, and the mux and the browser stubs already carry plain calls.

### In the grant store and the membranes

- **Budgets belong to a lineage** (`ezcap::Membrane`). Today a narrowed
  instance starts its counters at zero, so `broker.narrow(token, true)`
  hands back a token with a fresh `state.tokens`: a budget anyone can
  reset. Fix, in `ezcap`: admitting a call on an instance evaluates the
  instance's own clause against its own counters **and every ancestor's
  clause against that ancestor's counters**, and a charge or an admitted
  call advances the instance and all its ancestors. A child's narrower
  budget counts its own use; the parent's counts everyone's.
- **Rescope in place** (`Membrane::rescope`, `GrantStore::rescope`): the
  instance's scope is conjoined and recompiled where it stands, counters
  untouched. Descendants are constrained because admission walks
  ancestors; their displayed scope text is conjoined too, so the tray
  shows what is enforced. Sturdy references keep working and later
  redemptions narrow from the tightened scope.
- **The tray's narrow on a paired origin's grant forgets the pairing that
  covers it**, as revoking does, or the origin would re-request the wider
  scope without consent.
- **A change log per application**: a ring of the last 1,024 changes for
  that application's grants, a `Notify`, and one `revision` counter per
  store. Only changes to application-held grants are logged, so no other
  holder can push an application off its own log. `issue`, `rescope` and
  `revoke` log (`current`, `current`, `revoked`). Expiry is not logged:
  `held-grant` carries the remaining life and the mirror expires it on
  its own monotonic clock.
- **Persistence is ordered.** Application-held grants persist on issue
  and rescope and are deleted on revoke through one writer task that
  applies operations in order. `release`, `restrict` and the tray's
  revoke and narrow answer after their write has landed. (Today each
  write is a detached task: a revoke can lose the race with the issue
  that preceded it and the row comes back at restart.) Declarations
  persist under `broker/appdecl:<app>:<digest>`, applications under
  `broker/app:<name>`; both are restored before grants.
- The tray's `GrantView` gains the application and subject, the kind
  path, and the scope as sentences; the app gains "narrow" beside
  "revoke" (a clause validated with `check_scope` before it is applied),
  and lists applications with "remove".

### In witmproxy

- witmproxy's `GrantStore<PluginKind>` stays, as the **mirror**: every
  resource still admits in-process through it. One function applies a
  state to it, `apply(token, revision, state)`, and it is the only way the
  mirror changes for a daemon-held grant:
  - a state older than what the mirror has for that token (including a
    tombstone) is ignored;
  - `current` for an unknown token adopts it; for a known one, rescopes
    in place to the absolute scope (counters kept);
  - `revoked` revokes and leaves a tombstone until the next full
    reconcile.
  The reply to `request-for` goes through `apply` like any change, so a
  revoke or a narrowing that the feed delivered first wins.
- At registration a provider capability is requested with
  `request-for(plugin id, provided{kind, app: "witmproxy", pinned: plugin
  id}, scope, reason)`; this replaces `broker.consent`. Event capabilities
  are requested the same way as opaque kinds, so the tray lists and
  revokes them too; witmproxy compiles the returned `when` against its
  event environment, and a narrowing from the tray that does not compile
  there disables the capability (fail closed) with a log line.
- The logger is the exception (decision 4): granted by witmproxy in the
  mirror alone, never sent to the daemon.
- **The feed.** One task per connection. Reconcile is `changes(none)`
  for the cursor, then `held()`, applied under one lock, then the
  long-poll from that cursor; replays are harmless because states are
  absolute and carry revisions. A capability witmproxy believes granted
  that the daemon does not hold becomes ungranted. Grants the daemon
  holds for a plugin witmproxy does not know are **left alone** (an
  empty database, or a second instance under the name, must not release
  everything); they are released only when a plugin is removed.
- **The mirror outlives an outage, by default.** The maintainer's
  decision (2026-11-14): `--plugins-icanhaz-lease` defaults to `0`, which
  trusts the mirror for as long as the daemon is away, for local and
  remote daemons alike. The reasoning: the mirror only covers what
  witmproxy serves in-process (event handling, per-plugin storage, the
  clock); what the daemon serves (inference, annotate) is checked there on
  every call and simply fails while it is unreachable. So without a lease
  the worst case is an already trusted plugin keeping its local access
  for the length of an outage, while with one a filter goes silent
  whenever the daemon is unreachable or stalled. A positive lease is the
  opt-in for fail-closed behaviour: past that many seconds since the last
  answered poll, daemon-held grants admit nothing
  (`capability-error::unavailable`) and event capabilities do not match,
  until a reconcile succeeds. (Mission 7: such an event capability, held
  but unavailable, is a failure under the plugin's recovery policy, so a
  fail-closed plugin's traffic is refused and a fail-open one is skipped;
  a grant refused or revoked still means the plugin does not see the
  events. See `recovery.md`.)
- Whatever the lease: on reconnect witmproxy reconciles fully (`held`)
  before it trusts anything new, and a grant that carries an expiry is
  expired by the mirror on its own clock.
- Without a daemon (`off`): the store is authoritative and every wanted
  capability is granted as proposed, as today.

### How late a revocation can be

Connected: the time for the long-poll to return and the mirror to apply
it (the test measures it; loopback is well under ten milliseconds). While
the daemon is unreachable: not until it is back and the mirror has
reconciled (the default), or at most the lease (when one is set). Calls the daemon admits
itself (inference, annotate) have no window.

## Alternatives

- **A bearer secret in the handshake** (the first draft). A process that
  binds the daemon's port while it is down is handed the secret, and the
  child-mode secret sat in an environment the daemon's own spawned
  processes inherit.
- **The daemon admits every call.** One round trip per `logger.info`;
  ruled out for local kinds by decisions 2 and 7, used for daemon-served
  ones.
- **Adopt new grants only from the feed.** Removes one race by adding a
  wait to every install; revisions and tombstones remove it without.
- **OS peer credentials on a Unix socket.** Stronger on one machine,
  nothing for a remote daemon, a second listener. Worth adding for the
  local case later.
- **Replace an application's environment when its WIT changes.** Either
  refuses an upgrade while grants are live or swaps a membrane under
  them; declarations by digest do neither.

## Hostile parties

What each can do now that it could not before; the tests assert "nothing".

- **A hostile plugin** holds no token and no socket, only resources. Its
  subject is bound by the registry from the installed plugin's id, never
  from guest input. The adversarial suite still passes.
- **A hostile local client** (can open the loopback port; cannot read
  witmproxy's files): has no session, so every `applications` call past
  the handshake is `not-authorized`; cannot complete `prove` without the
  key; `register` under an existing name is refused without a prompt;
  `broker.granted` lists only what its own principal *kind and id* hold.
  Squatting on the daemon's port gets it a public key and a failed
  `hello`. It can make the daemon prompt for a registration under a new
  name, as it can already prompt for any grant. (Mission 11: no longer,
  when it is another account's process. `loopback.md`.)
- **A hostile remote peer or browser origin**: a context with an origin
  or a peer key never binds a session.
- **A hostile application** (registered, then malicious) holds only
  grants the human approved for it, names only its own subjects, declares
  environments only under its own name and digest (256 KiB, 64 kinds),
  and reads only its own change log.

- **A requester writing scope text to mean something other than it
  shows** (host review, item 1: a `//` comment that hides a bracket from
  CEL). Every scope now enters through `Scope::canonical`: `ezcap::canon`
  parses it and prints one canonical text back, and that text, never the
  requester's, is what consent shows, the grant stores, a pairing
  remembers, narrowing conjoins and cel-cpp compiles. Containment and the
  consent sentences are decided over the parsed tree. The membrane refuses
  text that is not already canonical, so a path that skips the entry fails
  closed. What remains: containment is structural, not semantic, so a
  request reworded into an equivalent expression (`a && b` for `b && a`,
  `x != 1` for `!(x == 1)`) is a new consent, never a silent widening.
  `ezcap::canon` is a second CEL parser beside cel-cpp's. A disagreement
  between the two cannot make what is enforced differ from what was shown,
  because only the canonical text is compiled. It can only make a scope
  fail to compile, or be refused outright. The canonical text sticks to a
  small, unambiguous subset of CEL for that reason: operators parenthesised
  beyond precedence, double-quoted strings with every non-ASCII character
  escaped, decimal numbers, no comments. Comments, the optional syntax,
  message construction, leading-dot and escaped identifiers have no
  canonical form and are refused.

Not solved here: a process running as the same user can read witmproxy's
key file, as it can already read the daemon's store. A plain `ws://`
beyond loopback is authenticated but not encrypted or bound to the
channel: tokens in `held` cross in the clear and an active attacker on
the path can take over an authenticated socket. Remote means a tailnet or
TLS in front, as the README already says of the registry.

## Proof

- `ezcap`: a child cannot outspend its parent's budget; `narrow(true)`
  does not reset it; rescope keeps counters and binds descendants.
- broker: the session handshake (a wrong daemon key, a wrong application
  key, a replayed nonce, a context with an origin, each refused); every
  `applications` call refused for `local`, an origin and a peer;
  `register` idempotent for a key and refused for another; removal
  revokes; a declaration changed while grants are live leaves them
  admitting under the old one; a restricted grant with no environment is
  denied and dropped at restore; revoke then restart does not bring the
  grant back; the change log resumes, reports `lost`, and is not
  disturbed by other principals' churn.
- end to end, in each mode: a plugin being called in a loop; narrowed at
  the daemon (its next out-of-scope call is `denied` with the sentence),
  then revoked (its next call is `unavailable`); a revoke racing an
  install does not leave the grant mirrored; the daemon killed (calls go
  `unavailable` after the lease; the proxy carries on); restarted
  (reconciled).
- `plugins/adversarial_tests.rs` unchanged and passing.

## Critique

One fresh reviewer attacked the first draft before any code. Ranked as it
ranked them:

| # | finding | change |
|---|---|---|
| 1 | The application never authenticated the daemon: a port squatter was handed the bearer credential and could feed a wide-open `held()`. | Key pairs, a mutual challenge, the daemon's key pinned. |
| 2 | The child-mode credential sat in an environment that processes spawned under process and terminal grants inherit. | Only a public key is passed. |
| 3 | An idempotent `declare` replaced the membrane under live grants, so an old grant's instance id became whatever was minted next. | Declarations immutable by digest. |
| 4 | A revoke or narrowing racing `request-for` was dropped (unknown token), then the wider reply adopted. | Revisions, tombstones, one `apply`. |
| 5 | Principals matched by string prefix: an application named `https` would be fed every web origin's tokens, and `Origin: witmproxy:x` landed in witmproxy's `held()`. | Structured `app`/`subject`; kinds compared; reserved names. |
| 6 | No environment meant admit-everything; opaque kinds could not be issued or narrowed as written. | An explicit opaque state that denies at the daemon; restricted scope with no instance is refused and dropped. |
| 7 | Revocations and narrowings were not durable (detached, unordered writes). | One ordered writer; answers after the write. |
| 8 | Removing an application left its grants for the next registrant; a lost `register` reply bricked the name. | Removal revokes; `register` idempotent per key; fingerprints shown. |
| 9 | Budgets reset on narrow (already true of `broker.narrow` today), and on reconcile. | Lineage budgets in `ezcap`; rescope in place. |
| 10 | A tray narrowing was undone by the origin's pairing. | Narrowing forgets the pairing. |
| 11 | Plugin grants would expire on the consent window's default hour. | `expires-in-secs` optional; none for applications unless the human sets one. |
| 12 | The WIT did not parse (`held` twice); `provided` had no durable form. | `held-grant`; the kind's JSON form. |
| 13 | A lease lapse switches filtering plugins off; "under a millisecond" was the lease on a dead socket. | Said plainly; the lease is configurable; a question for the maintainer. |
| 14 | One shared ring let any holder push every application to `lost`. | A ring per application. |
| 15 | Auto-release at reconcile was destructive. | Release only on removal. |
| 16 | Names and shapes: calls with no `result`, `narrow` meaning two things, a string epoch with no first-call form, `hosts` already taken, `declaration` about to gain a field. | `result` everywhere, `restrict`, `option<cursor>`, `applications`, `serve` present from the start. |

Also recorded from the same review, existing before this mission and now
in SESSION.md: `configuration.configured` is readable by any local
process (plugin settings, secrets included); `process` and `terminal`
spawn with the daemon's environment.

## Code critique (daemon half)

One fresh Opus reviewer read the diff against this note, read-only. All
of it was fixed in one round ("After the review" below has how).

| # | finding | kind |
|---|---|---|
| 1 | A bound session outlived `remove` and passed again once the name was re-registered with another key. | security |
| 2 | Grants held by an application no longer registered survived a restart; the next registrant of the name got them from `held`. | security |
| 3 | A `request-for` waiting at consent still issued after the application was removed. | security |
| 4 | `broker.request` accepted `provided` kinds, with a declaration digest the requester chose. | security |
| 5 | A failed write still answered as durable. | correctness |
| 6 | Budget lineage was lost at restore: each restored child had a budget of its own. | correctness |
| 7 | A configured key differing from the stored one inherited the old registration's grants. | security |
| 8 | A new registrant could read its predecessor's change log. | security |
| 9 | Two identical `declare` calls in parallel could replace a membrane. | correctness |
| 10 | The test helper that gives every TCP connection one connection id was public. | security footgun |
| 11 | The pending-hello table's order list drifted; a closed socket's hello was kept. | correctness |
| 12 | Four tests passed for the wrong reason (the signature check itself was never exercised; the long-poll's wake path could go untested; the lineage test passed through the revoke cascade; the race test was trivially true). | tests |
| 13 | A panic on bad environment input in the tray; stale and missing docs; dropped delete errors. | maintainability |
| 14 | Revisions restarted at zero per process, which would have made a mirror's tombstones swallow restored grants; `held` returned no cursor. | for the next half |

## As built (daemon half)

What differs from the design above, and why.

- **WIT.** `record served { interface: … }` does not parse (`interface` is a
  keyword): it is `%interface` in `wit/applications.wit`, `interface` on the
  wire and in the bindings. `declare` with a non-empty `serve` is
  `unsupported` until `provided.md` lands.
- **Revisions are per process.** The counter starts at 0 in each epoch, and a
  grant restored at start reports revision 0. A mirror must drop what it
  remembers of revisions when it is told `lost` for a new epoch (it
  reconciles from `held` then anyway).
- **Lineage after a restart.** Restored grants are minted as membrane roots
  (each row restores on its own), so a child's spend no longer counts against
  its parent's budget after a restart (counters restart at zero anyway).
  Rescoping therefore rescopes every descendant's instance by the same clause
  as well as its text, so a narrowing binds them either way.
- **Expiry.** `request-for` grants never lapse (`FOREVER`), whatever lifetime
  the consent window returned: the surfaces cannot tell a lifetime the human
  chose from their default. A per-request lifetime is a later change.
- **Handshake details.** `hello` for a name nobody registered is
  `not-authorized`. `register` from a context with an origin or a peer is
  `not-authorized` (a page cannot even prompt for a registration). A pending
  `hello` is not dropped when its socket closes (the transport tells
  `AppSessions`, not this table); the table is bounded (4,096, oldest
  dropped), and a second `hello` on a connection replaces the first. A
  session whose application was removed acts as no one (the registry is
  checked on every call).
- **Declarations.** The digest is `sha256:<hex>` of the bytes. Declaring the
  same bytes with kinds the first declaration lacked adds them beside the
  existing environments (nothing is replaced); a kind cannot move between
  typed and opaque under one digest. The "current" declaration (what
  `request-for` pins a provided grant to) is the most recently declared.
  Old declarations are dropped when a later `declare` runs and at start,
  not at the moment their last grant is revoked.
- **Refusals.** A call on an opaque grant, or on a restricted grant with no
  instance, is `unsupported`. `release` of a token this application does not
  hold answers `false`, like an unknown token (no oracle); `restrict` of one
  is `not-authorized`. Rescoping a grant of a kind with no environment (an
  unrestricted `sockets` grant) is refused.
- **Start-up order.** `daemon::run` now restores grants after the store
  components' environments are registered (and after the applications'
  declarations): before, a restricted grant on a store component's interface
  was restored with no environment and admitted everything; now it would be
  dropped, so the order matters.
- **The seam.** This branch adds `app: None` to the `ReqCtx` literals in the
  host's transports so it compiles after the seam commit; the transport side
  (`app_of(conn)` per invocation, `forget` on close) is the `modes` stream's.
  `daemon::run` creates its own `AppSessions` in one marked line (`SEAM:`).
- **Tests over TCP.** The wRPC TCP client opens a connection per invocation,
  so `applications::serve_tcp_session` stands one listener for one socket:
  every connection to it carries the listener's connection id and whatever
  `AppSessions` has bound to it, as the daemon's transports will.

### After the review (fix round)

- **Sessions are bound to a registration.** Each registration has a
  generation; `prove` records the connection with it, and every call checks
  the connection's generation is the name's current one, so a socket bound
  before a `remove` is no one after the name is registered again.
  `AppSessions` gained `forget_app` (called by `remove`) and `on_forget`
  hooks, through which a closed socket's pending `hello` and binding go. A
  context with an application and no connection id (only the in-process
  transport makes one) is checked for being registered only.
- **Removal is final, also across a restart.** `remove` drops the
  application's change log too. After grants are restored,
  `Applications::settle` revokes every grant held for an application that
  is not registered now. A configured application's key is now recorded
  (`broker/app:<name>` with `configured: true`, which registers nothing by
  itself), so a start can tell the key changed or the application is no
  longer configured; either is a removal of the old registration (its
  declarations dropped, its grants revoked).
- **A removal during consent wins.** `request-for` checks, under the grant
  store's lock at the moment of issue, that the registration that asked is
  still the current one.
- **`provided` only through `request-for`.** `broker.request` and
  `request-scoped` refuse a `provided` kind before any prompt, whoever asks;
  `request-for` always names the daemon's own digest.
- **Failed writes are reported.** The writer remembers a failed write and
  the next `flush` returns it; `request-for`, `restrict`, `release`,
  `release-subject`, `declare`, `register`, the tray's revoke and narrow and
  `remove` answer `unsupported("could not persist: …")` (or an error string
  in the tray). The change itself stands in memory.
- **Lineage survives a restart.** Rows are restored parents first and each
  child is minted under its parent's instance with its stored scope
  (`ezcap::Membrane::mint_child`: safe without re-deriving the clause,
  because admission evaluates the parent too). Counters still start at
  zero. The earlier note that rescope rewrites descendants' instances for
  this reason still holds and is now belt and braces.
- **Revisions are monotonic across processes.** A high-water mark
  (`broker/feed-revision`) is reserved 1,024 ahead and rewritten through
  the ordered writer when half is used; a start resumes above it, and a
  restored grant reports the revision its row was written at. The epoch
  still changes per process (old cursors are `lost`), but a mirror's
  tombstones keep comparing correctly.
- **`held` returns `holdings { cursor, grants }`,** both read under one lock.
- **An application's own grants count as held.** A grant it holds with no
  subject, including one from `broker.request` on its bound session, is in
  its `held()` and its feed. This is deliberate: it is the application's,
  revocable at the tray like the rest, and the mirror must hear of it.
- **Declarations** are checked, installed and recorded under one lock, and
  an environment already installed under a key is never replaced.
- `serve_tcp_session` is behind `cfg(test)` or the `test-helpers` feature.

## Host review (2026-11-14)

An independent review on the maintainer's host found ten items; the
maintainer raised the bar for the first two (an amendment to the round's
brief). What was done for each:

1. **CEL `//` comments defeated the textual scope checks.** Fixed by
   deciding over a parse, not by another textual rule: `ezcap::canon`
   parses every scope and prints one canonical text, which is what is
   shown, stored, remembered, conjoined and compiled (see "Hostile
   parties"). Reproduced first at the `ezcap` level and through
   `request-scoped` with a pairing, `narrow`, `restrict`, `certify` and
   `request-for` (opaque and typed); a table test over every store entry
   point; a property test over the real membrane. What `ezcap::canon`
   refuses (its grammar audit, each with the reason in the error): `//`
   comments; the optional syntax (`.?`, `[?`, `?k: v` map entries);
   message construction (`Type{f: v}`); leading-dot and backtick-escaped
   identifiers; CEL's reserved words as identifiers; escapes outside CEL's
   list (`\u`/`\U` in bytes, malformed digits, surrogates); a newline in a
   single-quoted literal; unterminated literals; whitespace other than
   space, tab, CR, LF and form feed (Unicode spaces are not skipped); an
   integer out of range or a double that overflows; a trailing comma in
   call arguments; nesting deeper than 128. Raw, triple-quoted, bytes, hex
   and `u` literals and macros parse, and print in one canonical spelling.
2. **Configuration over the wire was unauthenticated.** Default deny, and
   explicit grants (the amendment's design; the brief's operator key was
   not built): an application session for its own declarations, a
   `configuration` grant through `configuration-editor` for the daemon's;
   annotate's `goals` and `policy` private. Reproduced first; tested in
   process and against a real `icanhazd` with the `icanhaz` CLI
   (`host/tests/configuration_daemon.rs`).

### Who may call what, by transport

"Local" below means **anonymous local**: no origin, no peer key, not an
application. A context with no origin is not thereby trusted; every
decision is by the principal the transport proved.

| Interface | Function | Who may call it now | What decides |
| --- | --- | --- | --- |
| `configuration` | `declare` | an application session, under `<app>:` / `<app>/` only | `ConfigurationProvider::caller`; the name and prefix rule; no overlap with a built-in prefix |
| `configuration` | `undeclare`, `configured`, `configure`, `unconfigure` | the application that declared it | the recorded `Declared::application` |
| `configuration` | (any) | never a page, a peer or anonymous local | `caller` refuses an origin, a peer key, or no application |
| `configuration-editor` | `get` | a live `configuration` grant for a built-in declaration; secrets and private values left out | `validate_configuration`, the grant's scope (`admit`) |
| `configuration-editor` | `set`, `remove` | the same, a `write` grant | as above, plus `write` |
| `broker` | `request`, `request-scoped` | anyone; pages and peers only from approved hosts | consent; `Hosts` for origins and peers; scopes through `canonical_scope` |
| `broker` | `granted` | anyone, for what its own principal holds | `Holder` (kind and id) |
| `broker` | `narrow`, `certify`, `inspect`, `revoke` | the bearer of the token | the token; narrowing appends canonical clauses only |
| `broker` | `redeem` | the audience the certificate names | `Verified::admits` against what the transport proved |
| `applications` | `hello`, `prove`, `register` | anonymous local (to start a handshake); never a page or a peer | the handshake refuses an origin or a peer key |
| `applications` | everything else | an application session | `AppSessions` |
| `components` | `add`, `fetch` | anonymous local, applications; pages and peers from approved hosts | the install gate over the principal (`Hosts`); with no gate set, `machine_only` (C4) |
| `components` | `remove`, `publish`, `unpublish` | anonymous local, applications; **never a page or a peer** (a peer was let through: fixed) | `machine_only`: no origin **and** no peer key |
| `components` | `all`, `get` | anonymous local and applications: everything; **pages and peers: published components only** (C4) | `shown_to`: no origin and no peer key, or the hash is published in this daemon's registry |
| `components` | `published` | anyone | public by design: published components are shared over iroh by hash |
| capability routers (filesystem, process, terminal, watch, workspace, inference, annotate, store components) | every function | the bearer of a live grant of that kind | the grant token and its membrane |
| `resources` | `drop` | the connection that holds the handle | the handle's connection id |

Anonymous local is allowed where the command line needs it (`components`
add, remove and publish; requesting grants; starting a handshake). A local
process can already write the files these act on, so refusing it would
protect nothing; it cannot reach configuration, an application's grants or
another principal's holdings.

### The re-review of those two commits

"Holds, with gaps; the designs are right." What was done:

- **B1, float equality.** Tree equality compared doubles numerically, so
  `-0.0 == 0.0`: a pairing approved for `k || 1.0 / -0.0 > 0.0` (the
  second disjunct always false) covered `k || 1.0 / 0.0 > 0.0` (always
  true). Literals now compare by identity (doubles by their bits). Every
  double has one printed spelling, and no two doubles share one. The
  property generator gained doubles, arithmetic and a signed-zero
  mutation; it fails on the old equality.
  The maintainer then took containment out of consent altogether. A
  re-request skips consent only when its scope's canonical text is
  byte-identical to an approved scope's (`Approved::covers`). An
  application or an origin that asks for *less* than it was approved for
  gets a prompt, by design: whether consent may be skipped rests on
  equality with what a person was shown, never on a proof about meaning.
  Narrowing a grant already held needs no consent, because the daemon
  builds it itself as `(held) && (extra)`; the property test still holds
  narrowing to "the child never admits what the parent refuses".
  Containment is left deciding which approvals to forget when a grant is
  revoked or narrowed (`relates`), and witmproxy's `Scope::meet`. For
  `meet` only one kind of error is safe (corrected in re-review D3): a
  false negative (containment missed) conjoins both sides, which is never
  wider than either; a false positive (a wider answer taken as contained)
  adopts the wider answer. That is what the signed-zero equality did:
  proposed `x < 1.0 / -0.0`, answered `x < 1.0 / 0.0`, and the answer was
  enforced. The literal-equality fix closed it, and witmproxy's tests keep
  the pair.
- **B2, stack overflow on long chains.** The parser's loops (member
  access, left-associative operators) built trees without counting their
  depth, and the recursive walks over those trees overflowed the stack:
  `x` followed by 50,000 `.a`, or `a&&a&&…`, sent by any page or peer,
  aborted the daemon. A clause is now at most 4 KiB, refused before it is
  read. 4 KiB is already more than anyone reads at consent, a hundred-host
  allow-list fits in it, and it bounds the tree to a couple of thousand
  nodes. Tree depth is counted wherever a node is built and capped at
  128. Parentheses add no level. The parser recurses once per nesting
  level and spends several KiB of stack per level in a debug build, so a
  clause that nests is parsed on a thread with a 16 MiB stack.
- **B3, canonical text was not a fixed point.** Past about 63 nested
  parentheses, a scope could be canonicalised once and then be refused
  when that text was read back. That covered a 70-alternative `||` chain
  and the 64th narrowing of one grant. Now:
  - Depth counts the tree, not the parentheses the printer adds (B2).
  - A canonical form longer than 4 KiB is refused at the first parse, not
    the second.
  - A chain of one connective prints flat (`(a) && (b) && (c)`).
    Narrowing conjoins as a tree, so it produces that form. A nested
    chain had also put a long allow-list past cel-cpp's own recursion
    limit (32).

  A hundred-host allow-list, as an `in` list or as a `||` chain, works
  end to end, and so does a grant narrowed a hundred times.
- **C1, an `inference` write grant could exfiltrate the stored key.** A
  secret left out of a `set` kept its stored value, so a holder could point
  `base_url` at its own server and the next call sent the key there. As
  the maintainer decided, a write that changes a **destination** field (a
  daemon-side attribute, like `private`) *clears* every secret of that
  instance that it does not supply anew. The write goes ahead, and the
  secret must be re-entered. The rule lives in `Declared::resolve`, so the
  tray's in-process path follows it too. The consent text for a write
  grant on `inference` reads "change inference backends, including where
  requests and keys are sent". The audit of every built-in schema for a
  secret paired with where it goes:

  | Declaration | Secret | Destination fields | Marked |
  | --- | --- | --- | --- |
  | `inference` | `api_key` | `kind`, `base_url` | both |
  | `registries` | `password` | the instance name is the host (a new host is a new instance with no secrets); `http` (plain HTTP sends it in the clear) | `http` |
  | `registry` | `password` | none: it is what clients must present to this daemon, not sent anywhere | — |
  | `annotate` | none (`goals`, `policy` are private, not secret) | — | — |
- **C2, `ICANHAZ_CONSENT=auto` approves `configuration` grants.** As the
  maintainer decided, there is no code change: `auto` is for tests and
  trusted networks, and it approves everything from anyone, configuration
  grants included. The README and the consent mode's code say so.
- **C4, the component store's open calls.** Checked both, and both were
  true:
  - `components.all` and `get` served every held component to pages and
    peers, published or not. They now see only what this daemon's
    registry publishes; downloading a published component over iroh is
    what an `iroh:` source is for.
  - With no install gate set, `add` and `fetch` were open to pages and
    peers. They are now this machine's only. The daemon always sets a
    gate; the risk was an embedder that does not.
- **C3, legacy rows.** A declaration stored before the declaring
  application was recorded (`application: None`) was adopted by whoever
  declared under its name next, values and all. It is now dropped, with
  its values and a log line, and the new declaration starts empty. Anyone
  could have planted such a row before the gate existed. An application
  re-declaring its own pre-gate settings loses them once.
- **C6, tests against the real daemon.** A page (an `Origin` in the
  WebSocket handshake, on a daemon that lets browsers in, so that the
  gate refuses it and not the handshake) and an iroh peer (dialled at the
  daemon's own locator; iroh runs in a test process here) are refused
  read and write, on the daemon's declarations and on an application's.
  This is `host/tests/configuration_daemon.rs`, which `check-icanhaz.sh`
  runs together with `ezcap`'s membrane tests (the property test is now
  gated).
- **Style.** The CLI's `?`s carry `.context()`.
- **C5** ("local" meant no origin and no peer key, not loopback; its
  loopback part is superseded by access round 3 below: a loopback TCP
  caller is a local program, not the operator). Fixed,
  as the maintainer decided. The anonymous principal is local only on a
  Unix socket, the in-process transport, or from a loopback peer address.
  `ReqCtx::remote` carries what the transport knows: WebSocket from the
  connection's address pair, WebTransport from the session's peer, iroh
  always remote. A remote anonymous caller may start the application
  handshake (`applications.hello` and `prove`) and nothing else:
  `serve::anonymous_may_call` is the one decision. The WebSocket mux
  reads each such invocation's target from its first frame and ends the
  refused ones unanswered; WebTransport, which runs no handshake, drops
  the session. `components.remove`, `publish` and `unpublish` are the
  operator's: refused to pages, peers and applications. Tested against
  `icanhazd` bound to this machine's own non-loopback interface address.

## Component visibility

A component may hold code its operator wants kept to this machine, so who
can see one in the store is the operator's to restrict (the maintainer's
decision after the host review's C4). Every component has a visibility,
`private` or `shared`, stored with its row in the component store (a field
of `ComponentInfo`; the wire's `component-info` is unchanged, since the
browser's stubs are not regenerated this mission). A private component is
neither listed nor served to anyone but the operator, and the answer is the
same as for a hash the store does not hold (`no component <hash>`, from
`get` and `get-visibility` alike). It is not publication: `publish` means
"served by this daemon's OCI registry under a name and tag, behind the
registry credential", and neither changes the other. The C4 round's interim
rule (pages and peers see only *published* components) is replaced by this
one.

| Caller (as the transport proved it) | `all` / `get` / `get-visibility` | `set-visibility` |
| --- | --- | --- |
| the tray (in-process) | everything | yes, in-process (`set_component_visibility`) |
| anonymous local (Unix socket or loopback; no origin, peer or application) | everything | with a `configuration({capability: "components", write: true})` grant: consent reads "change which components are shared with pages and peers" |
| an application session | `shared` only | never, whatever it holds |
| a page (origin) | `shared` only | never |
| a peer (key) | `shared` only | never |
| a remote anonymous caller | nothing (refused at the transport, C5) | never |

The default is `private` for everything newly installed (`add`, `fetch`, a
component fetched for a request, a registry push): code is the operator's
until they say otherwise, and a component that should be fetchable by a
peer is a deliberate act. Re-adding a held component keeps its visibility.
Shipped components (filesystem, process, …, annotate) are private like any
other: grants resolve their providers inside the daemon, not through `all`
or `get`.

**Migration.** At start, before anything is served, every row from before
visibility (no field) is decided once: `shared` if this daemon's registry
publishes it (the operator deliberately made it available), else `private`.
A row that has a visibility is never changed by the migration.

**Peer fetch** (`iroh:<key>?addr=…#sha256:<hex>`) works only for a
component the source shares; the peer-sharing tests share first.

**What a page now sees less of.** In the browser suite under `web/` (run by
hand, not edited here), `components.browser.test.ts` lists the shipped
passthrough from a page and reads its bytes, and `links.browser.test.ts`
reads back from a page the component its request had fetched. Both are
private now, so both would see nothing. (The first also expects the old
`remove` refusal text.) The editor demo (`mac-demo.ts`) only `add`s, and the
consent flow for a component request by hash and source resolves the
provider inside the daemon, so neither depends on listing.

**Out of scope, known.** A requester that already knows a private
component's hash can still name it in a grant request. The daemon's answers
there differ (a consent prompt, against `no-provider` for a hash it does
not hold), so the existence of a private component can be probed that way.
The human decides at consent.

- **C5** ("local" means no origin and no peer key, not loopback) is
  recorded for the maintainer, with the one-line fix, in SESSION.md.

## As built (witmproxy half)

What differs from "In witmproxy" above, and why.

- **The declaration is built at compile time.** `build.rs` encodes
  `wit/` (the plugin world with its dependencies) as a binary WIT package
  beside the ezcap environments; the bytes, and so the digest, are fixed
  per build and a start needs no WIT on disk. `kinds` are local storage,
  clock and annotator (not the logger); `opaque` the five event kinds
  (`…capabilities.handle-event.<event>`). witmproxy declares on every
  reconcile and before every install (a no-op for the same bytes). A test
  issues the same scopes through the daemon's environments and through
  witmproxy's own and finds them accepted and refused alike.
- **What is asked.** A provider capability is asked with `when: "true"`
  and the manifest's `allow`; an event capability with the manifest's
  `when` and `allow: "true"` (each field is what that kind evaluates). The
  consent reason is the capability's description and the plugin's.
- **A reinstall asks nothing again** (corrected after the host review,
  F1 and F5 below). A grant held for the same subject (id *and* publisher
  key) is kept without asking only for an installed plugin: for the same
  component, or for an upgrade whose proposal the held scope contains (and,
  when narrower, narrowed there with `restrict`, so the tray shows what is
  enforced). Anything else is asked for first, and the grant it replaces is
  released only once the new one is approved. (As first built, reuse was by
  `namespace/name` alone and the old grant was released before asking.)
  witmproxy has no UI or API that edits a capability's scope beyond the
  sidecar file, which narrows the proposal before install, so that is the
  re-scoping path.
- **The mirror binds by subject and kind, not by a token on the
  capability** (the subject is `<id>@<key fingerprint>` since F1). `Capability` and `WitmPlugin` keep their fields (the
  adversarial suite builds them literally and must stay unchanged), and a
  plugin loaded from witmproxy's database after a restart has no token to
  carry: the resource built for each event, and each event match, asks the
  mirror for the grant it holds for (plugin id, kind path). With a daemon,
  compiling a plugin's scopes only checks them and issues the logger;
  nothing kept on the capability can admit a call or an event.
- **`GrantStore::adopt` and `set_scope_in_place`** (broker crate): adopt
  under the daemon's token; move to an absolute scope with counters kept
  (`ezcap::Membrane::set_scope`). The mirror enforces
  `Scope::meet(proposed, daemon's)`, recomputed when either changes; for an
  event the compiled `when` is held in the mirror, and one that does not
  compile against the event environment disables the capability with a
  warning.
- **The reconcile race is closed by a gate, not by revisions.** A
  `request-for` reply applied between `held()` being read and being applied
  would be revoked as not held. The design's answer (compare with the
  cursor's revision) fails open against a daemon whose store was wiped:
  its revisions restart below the mirror's, so stale grants would survive
  the reconcile. Instead a reconcile holds an async gate from before it
  reads `held` until it has applied it, a reply is applied under the same
  gate, and a reconcile then revokes every grant the daemon did not list.
  Tombstones are dropped at each reconcile (its snapshot accounts for them)
  and made again for what it revokes.
- **Reconnects** are seen by the mux client's socket count: a batch that
  arrives on a socket other than the one the reconcile read on is dropped
  and the feed reconciles first. Errors back off from 100 ms to 2 s.
- **The lease.** `--plugins-icanhaz-lease` (both config structs), default
  `0`. The long-poll waits 10 s, or half the lease when that is shorter, so
  an idle daemon answers within it. A batch that arrives after the lease
  lapsed is not applied: the feed reconciles first, and only a reconcile or
  an answered poll within the lease renews it. The check on the admission
  path is one atomic load and a monotonic clock read.
- **Expiry** is the store's own (`adopt` with the remaining life) for
  provider grants and the mirror's monotonic clock for event grants.
- **Removal** is `release-subject`; a failed install of a new plugin
  releases what it was issued, best effort (`discard_plugin` is now async).
- **Tests and the tray.** An embedded daemon's grant store is in the test's
  process, and the test narrows and revokes through it as the tray does
  (`rescope_and_unpair`, `revoke_and_unpair`). A child or `ws://` daemon is
  another process: there the tray's stand-in is a second witmproxy session
  (`restrict`) and the bearer's `broker.revoke`, acting at the daemon. The
  install race is driven from witmproxy's side: a `request-for` reply is
  held back until the feed has delivered the grant's revocation, then
  applied, and mirrors nothing.
- **A child that dies is not restarted** (the modes decision stands), so
  "a restarted child" is witmproxy restarted over the same daemon data:
  reconciled from `held()`, with the daemon now refusing every consent to
  show none is asked. Over a wiped daemon directory nothing is held and
  nothing is granted. A `ws://` daemon restarted on its port is reconciled
  by the running witmproxy.
- **Measured** on this VM, from the change at the daemon to the mirror
  holding it (the plugin's next call sees it), including the tray's own
  call and its write: child 13 to 20 ms, `ws://` 13 to 18 ms on a quiet
  machine; with another build running, child 49 to 67 ms, `ws://` 52 to
  69 ms, embedded 47 to 78 ms. The test asserts under 2 s and prints the
  figures.
- **Host review m49/5, 6, 9, 10** (broker crate, each with a test that
  failed first): a grant is narrowed at most 8 times below its root and the
  membrane allows at most 9 ancestors; a principal holds at most 4,096 live
  grants; every write reports to the operation that made it (a mark taken
  and the writes since it claimed under one hold of the lock), with
  `broker.revoke` awaiting its own write (the WIT returns nothing, so its
  failure is the invocation's error, logged at the daemon); a subject is
  `[A-Za-z0-9@/_.:+-]{1,128}`; `applications.rs` locks through helpers
  that `expect` with the reason, and its `?`s carry context.
- **"A grant narrowed a hundred times"** (re-review B3, above) now means a
  hundred narrowings *in place* (`rescope`, `restrict`, the tray's
  narrow): a chain of a hundred child grants is refused at the ninth by
  m49/5. `ezcap`'s membrane test was changed to say so.
## Access round 3 (the host's review of locality and visibility)

**E3 with E8, the operator's decision.** Operator rights exist only
in-process (the tray) and on the daemon's `0600` Unix socket, with the
peer's uid checked. An anonymous loopback TCP caller gets no more than a
page gets. Three kinds of anonymous caller are decided in one place
(`serve::Locality`, from what the accept knows):

- *operator*: the Unix socket from the daemon's own euid (`SO_PEERCRED`).
  Only that uid, not root's too: root can become any user anyway, so
  admitting it adds nothing for root and one more account for everyone
  else to reason about.
- *loopback*: TCP from a loopback address, or the socket from another
  uid. Its principal is `loopback`, named "a local program" at consent and
  gated by the hosts list like a page.
- *remote*: everything else. As before: the application handshake and
  nothing else.

The client checks the socket's peer credentials before sending anything
and refuses another uid's socket unless the address was named explicitly.

| Function | Who may call it now |
| --- | --- |
| `components.all` / `get` / `get-visibility` | everything: the operator; `shared` only: applications, pages, peers, loopback programs |
| `components.remove` / `publish` / `unpublish` | the operator only |
| `components.set-visibility` | the operator only, with a `components` write grant |
| `components.add` / `fetch` with the install gate | the operator ungated; pages, peers and loopback programs from approved hosts |
| `components.add` / `fetch` with no gate | the operator only |
| `broker.granted` | each principal its own grants; the operator's (`local`) are not a loopback program's (`loopback`) |
| `broker.request*` (consent) | anyone; the hosts list gates pages, peers and loopback programs; the prompt names "a local program", never the operator |
| `configuration.*` | application sessions, their own declarations (unchanged) |
| `configuration-editor.*` | the bearer of a `configuration` grant (unchanged) |
| `applications.hello` / `prove` / `register` | anyone not remote; a remote anonymous caller only `hello` and `prove` |
| WebTransport, iroh | never the operator |

**Mission 11 (item E): who is "loopback".** The table stands, with two
words redefined (`loopback.md`). *Loopback* is a loopback TCP or
WebTransport peer **whose socket this user owns**, by the kernel's
record (Linux); *remote* is everyone else, another account on this
machine and the socket from another uid included. So `register` and a
"local program"'s grant requests no longer reach consent from another
account, and an `Origin` said by one is refused as E5 refuses it from
another machine. The decision is one function, `serve::admit`. Where
the kernel keeps no such record (macOS, Windows) a loopback peer is
taken as this table says. And a page's pairing is no longer a secret it
presents but a key it proves (`Pairings::proved`).

**E5, an `Origin` skipped the non-loopback refusal.** Off loopback, an
`Origin` claim alone is not identity: a WebSocket handshake that carries
one from a non-loopback peer is closed, and so is such a WebTransport
session. The brief allowed an option naming origins served off loopback,
with the pairing secret required before anything but consent. That half
is not built: the daemon has no per-socket pairing state to require the
secret with, so it is refused outright.

**E6, the registry served any stored component by digest.** `blob()` fell
back to the component store for any digest, so whoever held the registry
credential and knew a hash pulled a private component. A manifest by digest
was also served after its tag was gone. Now the registry serves only
`servable` digests: the manifests a tag names for a *shared* component, and
the config and layer each references. Publishing still changes no
visibility, so a published private component is not pulled until it is
shared.

**E7, `components.published` ignored the caller.** It listed every
publication's reference, digest and hash, private components' included, to
pages, peers and applications. It is now filtered by the rule `all`
follows (`shown_to`): the operator sees every tag, anyone else only those
of shared components.

**E11, the refused ids grew without bound.** Each refusal remembered its
id and queued an end frame on the unbounded writer. A socket is now closed
after 16 refused invocations, counted, not measured by the set's size: a
client that ends each refused id would keep the set small. A client doing
the handshake needs none.

**E12.** The visibility migration runs once: a marker row
(`components/migrated:visibility`) says it ran, so a downgrade that rewrites
rows without the field cannot make a later start flip an explicitly private
published component back to shared. The two `unwrap()`s the review named
in `applications.rs` are `expect`s with their reason, and the `?`s in
`bin/icanhaz.rs`, `components.rs` and `serve.rs` carry `.context()`.

## Host review (witmproxy half)

The host reviewed `1ef79ddb` and `bc330851`: "holds with gaps". Each item,
with a test that failed before its fix unless said otherwise.

- **F1. Consent was tied to an id the plugin picks.** Held grants were
  reused by `namespace/name` from the manifest, which the self-signed key
  does not bind: another publisher's plugin under an installed one's name
  was kept with no consent, with its grants and its storage; `--plugin-dir`
  loads were never decided. Now a plugin's grants and storage are keyed by
  its subject, `<namespace>/<name>@<fingerprint>` (the first 16 bytes of
  the SHA-256 of its publisher key, hex), so another publisher is another
  subject at the daemon and at the tray; a held grant is kept without
  asking only for an installed plugin of that subject, for the same
  component digest or a contained upgrade; plugin-dir loads go through
  `consent_for`; a removed plugin's storage is cleared. The mirror test
  that let a newly proposed subject inherit what was held now says it does
  so only for the same subject (a restart's load), not another key's.
- **F2. The feed could die silently.** A large lifetime from the wire
  panicked (`checked_add` now; the other wire numbers are only compared or
  bounded locally). The feed runs under a supervisor that restarts it with
  a backoff and closes the mirror meanwhile (daemon-held grants fail
  closed, the log says why, the plugin API shows `held` per capability
  with `granted` read from the mirror). A poisoned lock closes it too, and
  entries are changed in place, never taken out and put back. The
  supervisor's test drives a feed that panics.
- **F3.** A reconcile's snapshot is authoritative for state and revision.
- **F4.** Tombstones outlive reconciles for ten minutes: tokens are unique,
  no reply arrives later than its request's deadline (130 s for consent),
  and the age bounds what a revoking daemon makes the mirror keep.
- **F5.** An upgrade asks first and releases the old grant only once the
  new one is approved; a refused upgrade keeps the installed version's
  grant, met with the new proposal. `discard_plugin`'s doc says what it
  releases.
- **F6.** `witm plugin add`'s fallback loads the installed plugins and
  reconciles once before deciding. In `embedded` and `child` modes it first
  tries the data directory's socket and, when the running proxy's daemon
  answers there, connects to it as witmproxy (trusting the identity file
  beside it) instead of starting a second daemon over the same store.
  Chosen over talking to the running proxy because the fallback runs
  exactly when the proxy's API did not answer.
- **F7.** A feed round that applied no batch backs off. Tested by reading,
  not by a test: the loop's only observable difference is time.
- **F8** (the operator's decision). The mirror is saved in witmproxy's
  database (`icanhaz_mirror`) after each reconcile, feed round and
  install, and a start loads it after the plugins, through the same checks
  as a reconcile (canonical scopes, the meet with the current proposal,
  the subject), dropping what lapsed; with a lease, a copy older than it is
  not trusted until a reconcile. The proxy waits up to 3 s for the first
  reconcile and logs plainly when it starts from the copy. The test was
  written with the change (nothing existed to fail before).
- **F9.** Admission reads an immutable snapshot by (subject, kind) through
  `arc-swap` (already in the lockfile; a load is a few atomics, and a
  writer never holds a reader up), checking the lock's poison flag; the
  feed compiles a batch's event `when`s before taking the lock; at most
  8,192 tokens, the oldest tombstones making room and a new grant past the
  bound not adopted. `perf_tests::admission_through_the_mirror_is_cheap`
  (fifty plugins, five grants each, a thousand tombstones; an event match
  and a provider admission, debug build): 63 µs before, 14 to 17 µs after.
- **F10.** A mirrored grant's counters (`calls`, `bytes`) are saved with it
  and restored at a start. **The tray shows nothing of a mirrored grant's
  usage**: the counters live only in witmproxy's copy; reporting them to
  the daemon would need a new `applications` call.
- **F11** (broker). The writer drops landed outcomes that no open mark will
  claim as it records each write, so unclaimed writes (`persist_counters`)
  no longer accumulate; one still pending is kept, so a `flush` waits.
- **F12** (broker). An anonymous caller (the operator's `local`, or "a
  local program") holds at most 256 live grants per connection, checked
  before consent and at issue, on the pairing path too: one process can no
  longer fill the shared principal's 4,096.
- **F13.** The delay is measured to the plugin's next call through the
  proxy and asserted under a second (20 to 34 ms here in each mode); the
  install race is driven through `decide`, with a reconcile in between;
  tests added for a refused upgrade, the command's fallback, a command
  beside a running child, and the same id under another key.
- **F14.** `.context()` on every `?` named.

### Second part: the review of the review-round fixes

The host reviewed `334733b6` to `8757fce5`: the subject, the keyed
grants and storage, load-before-feed and snapshot admission sound; ten
findings. Each test failed before its fix unless said.

1. **Removing witmproxy at the tray revoked nothing in a running proxy.**
   A `not-authorized` from the daemon (over a session that proved its
   identity, or in process) is now its word that witmproxy holds nothing
   there: the feed reconciles the mirror to empty, whatever the lease, and
   saves it. At the daemon, a `changes` woken by a removal answers
   `not-authorized`.
2. **Plugin settings were keyed by the plugin-chosen id.** Declared, read,
   polled and withdrawn by subject; an installed plugin's settings kept
   under its id are moved to its subject once, at load (never for a new
   install). witmproxy's own database holds one plugin per id, and an
   install under another key replaces its rows with the newcomer's (none).
3. **A refused capability came back after a restart.** A grant held for a
   subject nothing installed has is released before asking; only granted
   capabilities are proposed to the mirror; `from_db_row` replaces the
   manifest's capabilities with the decided ones instead of appending.
4. **The anonymous per-connection share was bypassed** through `narrow`
   and `redeem`: a grant has at most 64 live children, and children and
   redemptions count against the anonymous caller's connection. Not done:
   reconnecting still gives a fresh share of 256, bounded only by the
   principal's 4,096; closing that needs anonymous grants tied to their
   connection's life, a change of what a command-line grant is.
5. **Mirror saves were unordered** and `witm plugin add` reset budgets: one
   async mutex from before a save's snapshot to its commit; the command
   loads the saved copy before reconciling. (Ordering is not tested apart.)
6. **The prompt could mislead about the publisher.** `@` and `:` are
   refused in a namespace or name; the reason starts with witmproxy's
   words: the publisher key's fingerprint, and "replaces <id>, different
   publisher" when so. The fingerprint is in the reason text: the wire
   record has no field for it without a WIT change.
7. **The saved copy's origin and age were not checked.** It records the
   daemon's identity and is discarded under another; the lease clock is
   back-dated by its age. The test was written with the change.
8. **A start trusted the stored component.** `from_db_row` verifies the
   stored bytes' wasmsign2 signature again (`plugins::verify_signature`,
   the install's check), and a component that fails is not loaded. Each
   saved grant records the digest of the component installed for its
   subject, and a start serves from the copy only the grants whose
   component is the one installed now.
9. **The F6 fix did nothing in embedded mode.** Of the two fixes offered,
   the lock: an embedded daemon holds an exclusive lock on
   `<dir>/embedded.lock` for its life, and a second one over the same store
   is refused, saying to use the running proxy or stop it. The operator
   socket would not have helped: at an embedded daemon witmproxy is
   configured under a key derived from the daemon's identity, which a
   command cannot prove.
10. **Two live grants for one (subject, kind).** Only the newest is in
   force; the older are taken out of force (and stay out on re-proposal)
   and released by the feed, retried each round.

The merge with the main branch's inference and annotate resources moved
item 3's leftover release into `decide_one`, so it holds for the kinds the
daemon serves and the annotator's lent inference; a refused served
capability's leftover grant is handed to no resource (a mirror test).

Conventions: the plugin-dir load's `?`s carry context; the broker's
handlers lock through `lock_store` and `expect`; a reconcile publishes its
snapshot before reopening the mirror.

## The tray's window

What the tray's window shows of the grants an application holds, using
the commands above (`list_grants`, `check_grant_narrowing`, `narrow_grant`,
`list_applications`, `set_application_remote`, `remove_application`).

**Grants, grouped.** The Grants tab groups grants by who holds them: a
site's origin, "a local program", this machine's operator, a peer, or an
application; under an application, by subject, so a plugin's grants sit
under the plugin (`@ezco/noshorts`, with its publisher's fingerprint
shortened beside it). Each grant shows its icon, what it is of, what it is
provided through (store components by name, or the application providing
a provided kind), its scope as sentences, and when it lapses ("until
revoked" for an application's). "Revoke" is unchanged.

`list_grants` now returns a tray DTO (`consent::GrantDto`): the broker's
`GrantView` plus `what`, the kind's summary *without* the scope (the
broker's `summary` has the scope's sentences appended, which the tab lists
under the grant instead; a provided kind is named by its resource,
`local-storage-client`, `handle-event.request`), and `provided_by`. The
list is sorted (application, subject, holder, kind) so the window's
one-second poll does not reorder rows. The window keeps grants in a Solid
store reconciled by `id`, so a poll that only moves the countdowns does
not remount a row and an open "narrow" field survives it. `id` is the
grant's bearer token: the window only hands it back to `revoke_grant` and
`narrow_grant`, and renders it nowhere, not even in an attribute (a test
checks no other field carries it).

**Narrow.** "narrow…" opens a field for one CEL clause. It is checked as
it is typed (`check_grant_narrowing`, 250 ms after the last key): the
scope it would leave is shown in place of the current one, or the
checker's message as it is. "narrow" (or Enter) applies it with
`narrow_grant`; the sentences then include the clause. An application's
event grant (an opaque kind) is narrowed too: its clause goes to `when`,
the event filter witmproxy evaluates, with a hint that the application
runs it and decides whether it makes sense to it, while the daemon only
checks it is one expression. Every other grant's clause goes to `allow`.

![The Grants tab: a local program's grant, then witmproxy's grants under
its two plugins; the storage grant narrowed by a second clause, the event
grant's field open with a clause being checked](shots/tray-grants-by-plugin.png)

**Applications.** A section of the Hosts tab, not a tab of its own: hosts
and applications are both who may ask this machine for grants (a site by
its origin, a program by its key), and a sixth tab does not fit the
window's width. Each registered application shows its name, its key's
fingerprint, how many grants it holds, and a switch "may connect from
another machine" (`set_application_remote`, off by default) with one line
saying what on means. An application given in the daemon's configuration
has the switch disabled, with a line saying to mark it `,remote` there.
"remove" first says that every grant it holds, for itself and its
plugins, is revoked and its key forgotten; "remove and revoke" then calls
`remove_application`.

![The Hosts tab: witmproxy, its fingerprint, three grants, allowed to
connect from another machine, and the removal's confirmation](shots/tray-applications.png)

How the screenshots were made: the tray on display `:1` against Vite,
its data in a fresh directory, iroh off; a throwaway program
(`icanhaz-client`) registered `witmproxy` over the tray's Unix socket,
declared witmproxy's plugin WIT, and asked for a storage grant with a
clause and an event grant for `@ezco/noshorts@…` and an inference grant
for `@ezco/summary@…`; a second asked for a process grant over loopback
TCP. Each was approved in the window.

## Mission 7: the command line

**What.** A headless daemon (`icanhazd` alone, and the child witmproxy
starts by default) had no way to list grants, show what one has spent,
narrow or revoke one: only the tray could, in-process. Now
`icanhaz:nocap/operator` (`wit/operator.wit`) serves what the tray's
Grants tab and applications list do, and the `icanhaz` command line calls
it over the daemon's Unix socket:

| Command | Function | As the tray's |
| --- | --- | --- |
| `icanhaz grants list [--holder] [--subject] [--json]`, `grants show <grant>` | `grants` | `list_grants` (grouped by holder, then subject) |
| `icanhaz grants narrow <grant> '<clause>' --check` | `check-narrowing` | `check_grant_narrowing` |
| `icanhaz grants narrow <grant> '<clause>'` | `narrow` | `narrow_grant` (`rescope_and_unpair`) |
| `icanhaz grants revoke <grant>` | `revoke` | `revoke_grant` (`revoke_and_unpair`) |
| `icanhaz applications list [--json]` | `applications` | `list_applications` |
| `icanhaz applications remote <name> on\|off` | `set-application-remote` | `set_application_remote` |

A listed grant carries its kind, what it is of, its scope as sentences and
canonical text, every counter of its membrane instance (`calls`, `bytes`,
`tokens`, `day_tokens`, …), the UTC day `day_tokens` was set for, when it
was issued, when it lapses, and the handle of the grant it was narrowed
from. The store did not keep the issue time or the day: both are now on
the grant and its durable row (`serde(default)`, so an older row reads
"unknown"); the day is set by `GrantStore::set_day_counter` wherever
inference sets the figure. An application is listed with its fingerprint,
when it registered (none if configured), whether a session is bound to it
now, its grant count and its remote switch. `remove_application` is not
offered: the tray's two-step confirmation has no command-line form yet.

Narrowing goes through the tray's path: the clause (to `allow`, or to
`when` for an opaque grant) passes `Narrowing::canonical` (the parser, the
4 KiB cap, the depth count), is conjoined with the scope the grant has,
type-checked against its kind, and applied in place, so the lineage's
counters carry on. Before applying, the result is also checked to be
contained in the old scope (`Scope::contains`); unreachable while
narrowing only conjoins, a refusal rather than a widening if that ever
changes.

**The handle.** A grant's token is its authority, so the operator
interface never sends one and the command line never prints or accepts
one. A grant is named by `grant_handle(token)`: the first 16 hex digits of
the token's SHA-256, the form witmproxy's log already uses
(`plugins::mirror::fingerprint`). Sixty-four bits keep a store's grants
apart; a unique prefix of four or more digits is accepted, and an unknown
or ambiguous one is refused with a sentence (resolved at the daemon,
never guessed). `--json` carries the same fields.

**Who may call.** The operator only: every function passes
`icanhaz_broker::operator_only`, moved there from the component store so
that its `remove`/`publish`/`unpublish`/`set-visibility` and these share
one gate, whose decision is the existing `AsOrigin::is_operator` (the
daemon's `0600` socket from its own uid, access round 3). The interface is
served on every transport like the rest of the control plane, so the
refusal is the gate's.

**What a hostile party gains: nothing.**

| Who | Can now | Test |
| --- | --- | --- |
| a local process of another uid (socket loosened) | nothing: `grants list` refused | `the_sockets_peer_and_owner_are_checked` (extended) |
| a loopback TCP program (another account, a forward) | nothing: every function refused, the CLI over `ws://` told to use the socket | `only_the_operator_reaches_the_operator_interface` |
| an application session (witmproxy included), on the Unix socket where an anonymous caller would be the operator | nothing: refused; it narrows or releases its own grants through `applications` as before | the same |
| an iroh peer | nothing: refused | the same |
| a web page | nothing: refused (an origin is never the operator) | the same |
| the operator | list, narrow (never wider), revoke, the remote switch | `the_operator_lists_narrows_and_revokes_from_the_command_line` |

And the tests in `host/tests/grants_daemon.rs` against a real `icanhazd`
with the echo model: the listing shows a store component's grant, an
inference grant whose `tokens` and `day_tokens` equal what the usage
frames reported, and an application's `request-for` grant under its
subject; a narrowed grant refuses the next out-of-scope call and admits
one inside, with its spend continuing; `true`, `x || true`, a `//`
comment and an unbalanced `) || (` leave the scope contained in what it
was; `--check` changes nothing; a revoked plugin grant is heard on its
application's feed and refused; no output, `--json` included, contains
any token the test holds.

**`capability configure` types a bare value.** `kind=anthropic` failed
("not a valid value for `kind`") because the command line sent every bare
value as text. `configuration-editor.fields` now answers a grant holder
the declaration's field types (a masked field's default left out), and a
bare `name=value` takes the field's type; a value the type does not admit
is refused naming what it admits (`kind=nonsense`: "one of openai,
anthropic, echo"). `a_bare_value_takes_its_declared_type` failed first.

**Secrets off the command line.** Any value may be `name=@env:VAR` (from
the command's environment) or `name=-` (one line from stdin), read before
the daemon is asked for a grant; the help's `api_key` example uses
`@env:`. A value written on the command line stays in the shell's history,
and every local user reads it from the process list while the command
runs (B7, `a_value_comes_from_the_environment_or_stdin`).

**The remote switch cuts live sessions.** `applications remote <app> off`
(and the tray's) unbinds every session the application bound over iroh:
the connection is no one from its next call, its declared routes go, a
new handshake over iroh is refused; its sessions on this machine stay
(B4, `turning_remote_off_unbinds_a_live_iroh_session`).

**Reviews** (host review 12 and the critique of items 2 and 3):

| finding | what changed |
|---|---|
| H6 (A8): `$ICANHAZ_CAPABILITIES_DIR` was read with no owner or mode check | the directory, every directory down to an artifact, and the artifact must be this uid's (or root's) and writable by no group or others, no symlink out; a refused directory is said once and the embedded bytes serve (`shipped::load_all`); each component's hash was already logged at info |
| H9: `answered(...)?` without `.context()` | every propagated error in `bin/icanhaz.rs` says what it was attempting |
| B4: `remote off` left a live iroh session bound | it unbinds them (above) |
| B9: the application-session refusal test could not fail (loopback TCP) | the session is bound on the Unix socket, and a page-like caller is tried there too; the test now fails with both application checks removed |
| B7: secrets on the command line | `@env:VAR` and `-` (above) |
| A14: a missing capability crate made `build.rs` rerun on every build | the capabilities directory is watched instead |
| S1: the broker logged bearer tokens at warn (`rescope`, four in `restore_row`, the writer's row key) | the grant's handle instead (`no_log_line_names_a_token`) |
