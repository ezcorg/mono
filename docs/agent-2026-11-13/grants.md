# `grants`: a host holds its grants at the daemon

Status: design, before critique. Stream of mission 6 (see README.md).

## Problem

witmproxy issues a plugin's capability grants in its own in-memory
`GrantStore<PluginKind>`. The tray cannot list, narrow or revoke them, a
restart forgets them, and `broker.consent` (the only thing the daemon does
for witmproxy today) issues nothing. Decision 2 moves the grants to
icanhaz, whichever mode witmproxy reaches it in, and lets witmproxy keep
admitting calls in-process from a copy.

Three things are missing at the daemon:

1. A **host identity**. A native client with no `Origin` is the anonymous
   principal `local`; every local process shares it, and `broker.granted`
   hands back that principal's bearer tokens. Plugin grants held as `local`
   would be readable by any process that can open the loopback port.
2. A **kind the daemon does not implement**, with a real admission
   environment, so a scope is type-checked at the daemon and the tray can
   validate a narrowing.
3. A **feed**: what changed on the grants a host holds.

## Design

### Host identity

- `ReqCtx` gains `host: Option<String>`: set only by the transport, when it
  proved a registered host.
  - WebSocket: the handshake carries `Authorization: Bearer <host>.<secret>`.
    A handshake that also carries `Origin` is a browser: the credential is
    ignored. A wrong credential closes the handshake (401), it does not fall
    back to `local`.
  - In-process transport (`modes`): the embedder names the host directly.
  - Child mode: the parent mints the secret and hands it to `icanhazd` in
    its environment (`ICANHAZ_HOST_CREDENTIAL=<host>.<secret>`); the daemon
    keeps only its SHA-256.
- `hosts.register(name, reason)` is how a host gets a credential from a
  daemon it did not start: it raises consent at the daemon ("witmproxy asks
  to register as a host: it will hold grants for its own plugins and may
  offer capabilities"), and returns the secret once. The daemon stores
  `sha256(secret)` under `broker/host:<name>`. Registering a name that
  exists is refused without a prompt (`not-authorized`): the human removes
  the host at the tray first. This stops a local process prompting its way
  into witmproxy's name.
- Host names are `[a-z0-9-]{1,32}`.
- `principal_of`: a host context is `installed-app` with id `<host>`. A
  grant held for one of the host's own subjects (a plugin) has principal id
  `<host>:<subject>` and display name `<subject> (<host>)`. A host can only
  name subjects under its own prefix, so host A cannot touch host B's.

### A kind a host provides

`capability-kind` gains a case (appended, so existing discriminants keep
their wire values):

```wit
/// A capability a registered host implements itself. The daemon holds the
/// grant, type-checks its scope against the WIT the host declared, and
/// tells the host when it changes; the host enforces it (and, for a served
/// interface, the daemon gates and forwards calls: see provided.md).
provided(provided-request),

record provided-request {
  /// A kind path in the host's declared WIT:
  /// `witmproxy:plugin/capabilities.local-storage-client`.
  kind: string,
  /// The host that declared it.
  host: string,
  /// What the grant is pinned to at the provider (a plugin id for
  /// per-plugin storage). A provider parameter like a filesystem root:
  /// shown at consent, fixed for the grant's life, and no clause can widen
  /// it because no clause can name it.
  pinned: option<string>,
}
```

Its environment key is `<host>#<kind>`, so a host cannot shadow a native
kind's environment, a store component's or another host's.

### `icanhaz:nocap/hosts`

```wit
interface hosts {
  use types.{capability-kind, denied};
  use ezco:ezcap/types@0.1.0.{scope};

  record credential { host: string, secret: string }
  /// Consent-gated; see above. The only call that needs no host context.
  register: func(name: string, reason: string) -> result<credential, denied>;

  /// Declare kinds by WIT. `wit` is a binary-encoded WIT package with its
  /// dependencies (what `wasm-tools component wit --wasm` writes); `kinds`
  /// are paths in it (interface, resource or method). The daemon generates
  /// one admission environment per kind, as it does for a store component.
  /// `opaque` kinds get no environment: their scope is stored, shown and
  /// fed back, but only the host can type-check it (event kinds whose
  /// `when` runs over the host's event environment). Idempotent; persisted,
  /// so grants of these kinds restore after a daemon restart.
  record declaration { wit: list<u8>, kinds: list<string>, opaque: list<string> }
  declare: func(declaration: declaration) -> result<_, string>;

  /// A grant this host holds, for itself (`subject` none) or for a subject.
  record held {
    token: string,
    subject: option<string>,
    kind: capability-kind,
    scope: scope,
    expires-in-secs: u64,
    summary: string,
  }

  /// Ask for a grant on behalf of `subject`. Consent is raised at the
  /// daemon as for `broker.request-scoped`, showing the subject and the
  /// host; the grant is issued at the daemon, held by `<host>:<subject>`.
  /// `want` may be any kind: a `provided` one of this host's, or a kind the
  /// daemon serves (inference, a store component), which the host then
  /// uses on the subject's behalf with the returned token.
  request-for: func(subject: string, want: capability-kind, scope: scope, reason: string) -> result<held, denied>;

  /// Tighten a held grant in place: same token, scope conjoined with
  /// `extra`. No consent (a holder may always give authority away).
  narrow: func(token: string, extra: scope) -> result<held, denied>;
  /// Drop one grant, or everything held for a subject (a plugin removed).
  release: func(token: string) -> bool;
  release-subject: func(subject: string) -> u32;

  /// Everything this host holds, itself and its subjects.
  held: func() -> list<held>;

  variant change {
    revoked(string),
    /// The grant as it is now: the full scope, never a delta.
    narrowed(held),
  }
  record change-batch {
    /// Identifies this daemon process. A different epoch than the caller's
    /// means the log restarted: reconcile from `held`.
    epoch: string,
    /// Pass back as `after`.
    cursor: u64,
    changes: list<change>,
    /// `after` fell off the daemon's bounded log: reconcile from `held`.
    lost: bool,
  }
  /// Long-poll: changes after `after` on grants this host holds, waiting
  /// up to `wait-ms` (capped at 30 s) when there are none.
  changes: func(epoch: string, after: u64, wait-ms: u32) -> result<change-batch, denied>;
}
```

Why a long-poll and not a `stream<change>`: every call across a process
must have a deadline (decision 6), reconnecting is the same call again with
the last cursor, and the browser stubs and the mux already carry plain
calls. A stream would need its own liveness and resume protocol to reach
the same place.

### In the grant store

- `GrantStore::rescope(token, extra)`: conjoin `extra` onto the grant's
  scope **and onto every grant narrowed from it** (a holder could otherwise
  mint a child with `narrow(token, true)` before the human tightens the
  parent, and keep the old scope). Each affected grant gets a new membrane
  instance narrowed from its current one; counters (`state.calls`,
  `state.tokens`) are copied to the new instance, since a reset would turn a
  narrowing into a widened budget.
- A change log: `seq`, a ring of the last 4096 `(seq, holder id, change)`,
  a `tokio::sync::Notify`. `revoke` and `rescope` append; `changes` filters
  by the caller's host prefix. Revocation by expiry is not logged: `held`
  carries the remaining life and the mirror expires it on its own
  monotonic clock.
- Persistence: a grant held by a host principal is persisted like a
  certified one (`broker/grant:<token>`), on issue and on rescope. Host
  declarations persist under `broker/hostdecl:<host>` and are restored
  before grants, so a `provided` grant's scope compiles on restore.
- The tray's `GrantView` gains the holder's host and subject, the kind
  path, and the scope as sentences; the app gains "narrow" beside "revoke"
  (a clause, validated with `check_scope` before it is applied).

### In witmproxy

- witmproxy's `GrantStore<PluginKind>` stays, as the **mirror**: every
  resource still admits in-process through it. A grant from the daemon is
  adopted under the daemon's token (`GrantStore::adopt`), a `narrowed`
  change replaces its scope (`rescope` to the absolute scope), a `revoked`
  change revokes it.
- At registration a provider capability is requested with
  `hosts.request-for(plugin id, provided{kind, host: "witmproxy", pinned:
  plugin id}, scope, reason)`; this replaces `broker.consent`. Event
  capabilities are requested the same way as **opaque** kinds, so the tray
  lists and revokes them too; witmproxy compiles the returned `when` against
  its event environment, and a narrowing from the tray that does not
  compile there disables the capability (fail closed) with a log line.
- The logger is the exception (decision 4): granted by witmproxy in the
  mirror alone, never sent to the daemon.
- The feed: one task per connection. Reconcile is `changes(epoch, cursor,
  0)` for the current cursor, then `held()`, then the long-poll from that
  cursor; replayed changes are idempotent because they carry absolute
  state. On reconcile, a capability witmproxy believes granted that the
  daemon does not hold becomes ungranted; a grant held for a plugin that is
  no longer installed is released.
- **Lease.** The mirror is trusted for 30 s after the last answered poll
  (poll wait 10 s). Past that, daemon-held grants admit nothing
  (`capability-error::unavailable`) until a reconcile succeeds. A daemon
  that is gone cannot revoke, so the copy must not outlive it for long.
  Plugins see unavailable capabilities; the proxy keeps carrying traffic.
- Without a daemon (`standalone`, the default when the `embedded` feature
  is off and nothing is configured): the store is authoritative and every
  wanted capability is granted as proposed, as today.

### The race that remains

A call admitted in-process in the instant after a revocation at the tray
and before the long-poll returns it (loopback: under a millisecond; the
test bounds it) runs. Calls admitted at the daemon (inference, annotate)
have no such window. The alternative, asking the daemon per call, is what
decision 2 says not to do for local kinds.

## Alternatives

- **Tokens stay at witmproxy, the daemon only lists them.** No revocation
  at the daemon; rejected by decision 2.
- **The daemon admits every call.** One round trip per `logger.info`;
  rejected by decisions 2 and 7 for local kinds, used for daemon-served
  ones.
- **A `stream<change>` feed.** See above.
- **Host identity by OS peer credentials (SO_PEERCRED on a Unix socket).**
  Stronger on one machine, nothing for a remote daemon, and a second
  listener. Worth doing later for the local case.
- **Per-plugin principals without a host prefix.** A second host could
  claim `@ezco/noshorts`.

## Hostile parties

What each can do now that it could not before; the tests assert "nothing".

- **A hostile plugin** holds no token and no socket, only resources. Its
  subject is bound by the registry from the installed plugin's id, never
  from guest input, so it cannot ask for or use another plugin's grant. The
  adversarial suite still passes.
- **A hostile local client** (can open the loopback port; cannot read
  witmproxy's files or environment) has no host context: every `hosts`
  call but `register` is `not-authorized`; `register` under an existing
  name is refused without a prompt; `broker.granted` lists only `local`'s
  grants, never a host's. It cannot guess a token (122 bits).
- **A hostile remote peer** (iroh, a browser origin) is refused every
  `hosts` call: a context with an origin or a peer key is never a host.
- **A hostile host** (registered, then malicious) holds only grants the
  human approved for it, names only its own subjects, declares environments
  only under its own key, and its declared WIT is size-capped (256 KiB, 64
  kinds).

Not solved here: a process running as the same user can read witmproxy's
key file and so its credential, as it can already read the daemon's
store. Plain `ws://` beyond loopback carries the credential in the clear
(as the README already says of the registry's): use a tailnet or TLS in
front.

## Proof

- broker: rescope cascades to children and keeps counters; the change log
  resumes, reports `lost` and a new epoch; a restart restores declarations
  then grants; every `hosts` call is refused for `local`, an origin and a
  peer; a second `register` of a name is refused.
- end to end, in each mode: a plugin being called in a loop; narrowed at
  the daemon (its next out-of-scope call is `denied` with the sentence),
  then revoked (its next call is `unavailable`); the daemon killed (calls
  go `unavailable` after the lease; the proxy carries on); restarted
  (reconciled).
- `plugins/adversarial_tests.rs` unchanged and passing.

## Critique

(to be filled in)
