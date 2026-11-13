# `provided`: capabilities an application registers

Status: design, revised after its critique (see "Critique" at the end).
Last stream of mission 6; builds on grants.md (applications, sessions,
`applications.declare`, the `provided` kind).

## Problem

The daemon serves only components in its own store. Decision 3: an
application registers what it provides as a matter of course, and the
operator decides who else is granted it. `docs/next.md` lists the same
missing mechanism from the other side ("a peer's novel capability used
where it lives": generic forwarding). Build it once.

## Design

### The route

```
caller ──wRPC──▶ daemon: read token, validate grant ─▶ decode args by WIT ─▶ admit
                     ─▶ re-invoke on the provider's socket (daemon-initiated stream)
                     ◀─ reply relayed back through the frame codec
```

- An application calls `applications.declare` with `serve`: interfaces
  in its WIT it will answer calls for. **An application serves only
  interfaces in the WIT namespace equal to its name** (`witmproxy:…` for
  `witmproxy`), so it cannot squat on the daemon's, a store component's
  or another application's.
- **One dispatcher per interface, a routing table per call.** wRPC's
  `Server::serve` cannot unregister a function and fails on duplicates,
  so the daemon registers each served function once and looks up the
  provider (the last session of that application to declare it) at each
  call. A provider that is not connected is a failed call, not a missing
  route. Removing an application revokes its grants (grants.md), so a
  later registrant of the name inherits no callers.
- **The connection is the provider.** Calls are forwarded over the
  application's own multiplexed socket; no listener at the application,
  nothing for the daemon to dial. The in-process transport does the same
  with channels.

### The mux, in both directions

Today any unknown stream id is a new invocation and the client drops
frames for ids it does not know. Specified:

- Client-initiated ids are 1 to `0x7FFF_FFFF`; daemon-initiated ids are
  `0x8000_0000 | n`. Each side's counter wraps within its own range and
  skips ids still open.
- An id is not reused until both directions have ended.
- A frame for a daemon-range id that the receiver did not open or accept
  closes the socket; so does a client opening a daemon-range id.
- A third frame kind, `2` = reset: abandon this stream now (a deadline
  passed, the caller went away). The peer drops its half without
  waiting.
- The application's library accepts daemon-initiated streams only from a
  socket whose `hello` it verified.

### Call shape (v1)

- Flat functions whose first parameter is `grant: string` and whose
  result is `result<_, _>`. Both are checked at `declare`. A function
  with no result would report success to its caller on every failure
  (wRPC decodes a unit from zero bytes); a `result` cannot be decoded
  from a dropped stream.
- Values only: `stream`, `future` and `resource` in a served function are
  refused at `declare` (a body is a `list<u8>`). Value-only signatures
  carry no sub-frames, which is what makes the relay below sound.
  Resources need the handle registry to span two processes; next, not
  now.

### The gate

- Each invocation is handled in its own task from the first byte, under
  one deadline (10 s by default) covering the read of the parameters, the
  forward and the reply. A caller that sends a header and nothing else
  costs one task until the deadline, not the function's accept loop.
- Limits before anything is allocated: token 128 bytes, parameters
  1 MiB, reply 4 MiB (per interface later).
- The grant must be live and of kind `provided` with `app` equal to the
  provider and `kind` parsed (`ezcap::Kind`) to the **same package,
  interface and exact version**, with path empty (the interface) or
  exactly the function. No prefixes, no version-less match.
- The grant must have a membrane instance (never opaque, never restored
  without its environment: grants.md).
- If the interface was declared `pin: required` (per-plugin storage is),
  a grant without `pinned` is refused.
- The parameters are buffered, then decoded by a **WIT-driven decoder**
  (new): synchronous, from the capped buffer, straight into `ezcap::Val`,
  following the same walk as `ezcap::shape::flatten_params` so what a
  clause names is what the decoder binds. Trailing bytes are refused.
  The `grant` parameter is never bound into the environment. (The
  existing decoder needs a wasmtime store, reads `list<u8>` one future
  per byte, allocates from an untrusted length, and its flattening binds
  several shapes wrongly; a dummy component generated from the WIT is the
  differential oracle in tests, not the implementation.)
- Admission through the grant store as for any kind, with the lock not
  held across the forward.

### The forward

- The daemon re-invokes the function on the provider with the first
  argument replaced by a **call context** and the remaining parameter
  bytes exactly as consumed. The context is serialised JSON (never
  formatted), versioned:
  `{"v":1,"pinned":…,"holder":…,"grant":"<16 hex of sha256(token)>"}`.
  The token never reaches the provider. The provider trusts a context
  only on a daemon-initiated stream; on anything else that argument is a
  string from a stranger.
- The reply is relayed through wRPC's `Incoming`/`Outgoing` (never raw
  mux payloads), capped.
- **Failure at the caller.** Not connected, disconnected mid-call, over
  the deadline, over a limit: the daemon ends the caller's stream without
  a complete reply. For a `result`-returning function the caller's stub
  fails to decode ("incomplete results"), which `icanhaz-client` reports
  as `CallError::Unreachable`. A refusal at the gate looks the same on
  the wire today (wRPC has no error frame for a refused route;
  `next.md`); the reason is in the daemon's log. Telling "denied" from
  "unreachable" apart needs that diagnostic channel and is the first
  thing to add after this.
- **Back-pressure.** Per provider: at most 64 calls in flight (the 65th
  fails at once) and a queued-byte budget on its socket; control replies
  (the `changes` long-poll) are written ahead of forwarded calls, so a
  flood of forwarded traffic cannot starve the feed past the lease.

### What witmproxy registers, and why

- **`witmproxy:host/plugin-storage`**: `get`, `set`, `delete`, `keys` on
  one plugin's storage, `pin: required`, the pin being the plugin id.
  Use: the review page of the YouTube plugin, a backup tool, `ezfilter`
  showing what a plugin decided. A caller cannot pass a plugin id; it is
  in the grant.
- **`witmproxy:host/plugins`**: a read-only list of installed plugins
  (id, version, enabled, the capabilities each holds). Meaningful outside
  an event, and what a management surface needs first. Enable and disable
  are a second step with a scope of their own.
- Not the logger (decision 4). Not `handle-event` or `content`: bound to
  an in-flight event, they mean nothing to another process. The clock is
  a kind (grants.md) but not served.

### `when` environments from WIT

`allow` environments are generated from a resource's methods (variables
`call.args.*`). `when` for `handle-event` is hand-written in
`plugins/cel.rs` and is a different animal: clauses call **member
functions** (`request.host()`), which `ezcap` cannot declare (it declares
variables only), and the handler's `ev` argument is a variant, which
flattens to nothing but its tag. So generating it needs three things:
value-typed context records in the plugin WIT (`request-context` exists;
`response-context`, `content-context`, `connect-context` do not); a
declaration, beside the WIT, of which record each event kind binds under
which variable name; and either member-function support in `ezcap`'s
generator or a migration of every installed clause from `request.host()`
to `request.host`. That is a breaking change for plugin authors and not
cheap; not built. Event kinds are held at the daemon as opaque kinds.

## Alternatives

- **The daemon dials the application.** A listener per application, a
  second authentication direction, nothing through NAT.
- **A forwarding component generated from the WIT** (export X, import X,
  the import polyfilled over wRPC by the router's client): reuses the
  router whole, resources included, but needs a guest compiled at
  runtime. Where resources would come from later.
- **Relay raw bytes.** Parameters are frames with arbitrary boundaries,
  delimited only by their types; there is nothing to forward "as
  received" below the codec.

## Hostile parties

- **A hostile provider** serves only interfaces in its own namespace;
  never sees a caller's token; can answer garbage (the grant names the
  application, so the caller chose it) or stall (the deadline, the
  in-flight cap); cannot open streams in the daemon's range; its reply
  lengths are capped before allocation.
- **A hostile caller** needs a grant; consent shows the application, the
  kind and the pin. Without one nothing is forwarded. It cannot stall a
  function for others (a task and a deadline per invocation), cannot
  exhaust the daemon through a slow provider (the cap), cannot send bytes
  that do not decode.
- **A hostile local client or remote peer** cannot declare (no session),
  and cannot receive forwarded calls (they go to the session's socket).
- **A hostile plugin**: unchanged; another process reaching a plugin's
  storage needs a grant the human gave, pinned to that plugin.

## Proof

- the decoder against the dummy-component oracle over generated values
  (quickcheck), and refusing truncated, over-long and trailing input;
- a second client (the `icanhaz` CLI or a Rust example) granted
  `plugin-storage` for one plugin reads what the plugin wrote; a clause
  (`call.args.key.startsWith("seen/")`) denies outside it; a grant with
  no pin, a grant for another application's interface, a version-less
  kind: refused;
- the provider killed mid-call: an error at the caller within the
  deadline; a provider that never answers: the same; the 65th concurrent
  call fails at once while the feed still answers;
- a caller that sends a header and stops does not delay another caller;
- the benchmark (decision 7) includes this path: small call and 64 KiB
  body, through the daemon to the provider.

## Critique

One fresh reviewer attacked the first draft before any code.

| # | finding | change |
|---|---|---|
| 1 | A scoped grant with no environment admits everything (true of today's `admit`). | Fixed in grants.md; the gate requires an instance; `serve` of an opaque kind is refused. |
| 2 | "The interface, a function of it, or a path above it" was undefined; prefix matching would let `…/plugin` cover `…/plugin-storage`. | Parsed, exact match. |
| 3 | A function with no result returns Ok at the caller on every failure. | `result` required at `declare`. |
| 4 | An ungranted caller could stall a function's accept loop (the token read was inline, with no deadline) and force a 4 GiB allocation. | A task and one deadline per invocation; caps before allocation. |
| 5 | No back-pressure on the provider's socket; a flood could starve the feed past the lease. | In-flight cap, byte budget, control replies first. |
| 6 | Stream ids and lifecycle unspecified. | "The mux, in both directions". |
| 7 | Interface ownership was permanent and first-come. | A dispatcher with a routing table; namespace equals name; removal revokes. |
| 8 | "Forward as received" is not sound below the codec. | Buffer, decode, re-invoke; relay through the codec. |
| 9 | Pin and context underspecified; the holder string can be an arbitrary `Origin`. | `pin: required`; serialised, versioned JSON; the token never bound. |
| 10 | The `when` section was wrong about `ezcap`. | Rewritten; not built. |
| 11 | The grant store's lock held across CEL; denied indistinguishable from unreachable. | Lock not held across the forward; the second said plainly as the next thing to add. |

On the decoder the reviewer's advice was taken as given: write the
WIT-driven one, use the dummy component as the oracle.

Existing before this mission and now in SESSION.md: the store-component
path has findings 3 and 4 and the flattening bugs too.
