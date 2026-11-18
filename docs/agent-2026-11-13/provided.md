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

## As built (daemon side)

What landed, and what differs from the design above.

### The mux

- **One engine, both ends.** The framing is `icanhaz_client::wire`, used by
  the client's `MuxClient` and the daemon's `serve_ws_mux` alike, so the
  two cannot disagree on ids, reset or bounds. Kinds `0` data, `1` end,
  `2` reset. Client ids `1..=0x7FFF_FFFF`, daemon ids `0x8000_0000 | n`,
  each counter wrapping within its range and skipping open ids. A frame for
  a daemon-range id the daemon did not open closes the socket at the
  daemon; an end or reset for a daemon-range id the client never accepted
  closes it at the client. A late frame for a client-range id the client
  finished with is dropped (it used to be, too).
- **Reset.** A reset ends both directions: the reader fails with
  `ConnectionReset` (not a clean end: the vendored wRPC now hands a read
  error to the `Incoming` reader with its kind, so a handler can tell a
  caller that reset from one that finished sending), writes fail, and the
  stream's token fires (`Forwarded::reset` at an application). A reset may
  follow its sender's own `end` (a caller that sent its parameters, then
  gave up). An **initiator** dropping its read half before the peer ended is
  a reset (A6: the client's call abandoned at its deadline); an **acceptor**
  dropping its read half is normal (a server has read its parameters). The
  side that resets keeps the id as a tombstone until the peer answers, not
  reused and its late frames dropped, but holding no slot; at most 4,096
  per socket, oldest forgotten, so a peer that never answers grows nothing.
- **A6, as fixed.** The daemon's handler of an abandoned call is told: its
  next write fails, so wRPC's egress ends and a streaming handler (the
  inference relay) stops at its next chunk; the provided route stops at
  once (it watches the caller's read half). The generated control-plane
  handlers (broker, applications, configuration, components) are dropped
  when their caller resets: `ReqCtx.reset` carries the stream's token, and
  `serve::Resets`, a `Serve` in front of the server, notes each
  invocation's token in the order the generated code takes them (the
  generated stream is in order and one to one), so `drive` runs each
  future until it ends or its token fires
  (`a_control_plane_handler_whose_caller_reset_is_dropped`, which fails
  without it). Transports with no reset frame carry no token.
- **D6, as fixed.** One reader serves every stream on a socket, so a
  stream cannot be back-pressured alone: each holds at most 4 MiB received
  and unread, past which it is reset. Writes are back-pressured: each of a
  socket's two lanes (one per id range) admits 4 MiB queued, a writer
  waiting for room, and writes are split into frames of at most 64 KiB. The
  writer drains the client-range lane first and at most 16 daemon-range
  frames between looks at it: at the daemon an application's own calls
  (the `changes` long-poll) are answered ahead of the calls forwarded to it,
  and the daemon-range lane is the per-provider queued-byte budget. Beside
  the 1,024 streams per socket (one more closes it), 16,384 per daemon
  across sockets (one more is reset unanswered). In the vendored wRPC a
  frame's data is read as it arrives (it used to be allocated, and zeroed,
  from the frame's 32-bit length) and a frame over 16 MiB is refused at its
  length.
- **Tests first.** `mux_tests.rs`: `an_abandoned_call_stops_the_daemons_handler`
  (A6) and `a_flooded_stream_is_reset_not_buffered` (D6) failed on the old
  mux (the handler wrote on for good; the flood was buffered with no reset),
  as did `a_client_opening_a_daemon_id_loses_the_socket` and
  `a_reset_reaches_the_handler_as_a_reset`; all four pass now.

### The application's side

- `ProvidedServer` (`icanhaz-client`) is a plain `wrpc_transport::Server`
  over boxed halves, with `Forwarded` as its context; its handlers are the
  ones `wit-bindgen-wrpc` generates from the application's WIT.
  `MuxClient::serving(server)` accepts the daemon's streams only on a socket
  whose session was established (anonymous clients and sockets still in
  their handshake reset them); `LocalClient::serve(server)` takes the
  in-memory transport's reverse channel (`LocalListener::provider`). The
  in-memory transport has no reset frame: `Forwarded::reset` never fires
  there (TODO).
- `MuxClient::declaring(declaration)` declares on every socket the client
  opens, right after its session is established and before anything else
  goes out on it. The route follows the last declaring session, so this is
  what keeps a serving application reachable after a reconnect. A socket is
  opened by a call, not by a daemon wanting one: an application that only
  serves keeps a call going (witmproxy's `changes` long-poll does) or calls
  `establish()` when it sees its socket go
  (`a_reconnected_provider_is_served_again_without_declaring_by_hand`:
  across a daemon restart, the route comes back with the new socket).
- `CallContext` is the first argument's format, `{"v":1,"pinned":…,
  "holder":{"kind":…,"id":…},"grant":"<16 hex>"}`: the holder is the
  grant's principal kind (`web-origin`, `installed-app`, `peer`) and id,
  as an object so no id can be mistaken for a field.

### The route (`host/src/provided_serve.rs`)

- **Registration.** `applications.declare` awaits the route's hook before
  it replies: every served function is registered once per transport, then
  the declare answers, so a call right after it finds its dispatcher. A
  transport that comes up later registers what is known.
- **Per call**, on its own task, under one deadline (10 s): the token
  (refused past 128 bytes at its length prefix), the route
  (`Applications::provider`), the gate, the parameters (buffered to 1 MiB,
  decoded by `wit_value` from the declared WIT, at most 32 decode attempts
  as bytes arrive, trailing bytes refused), admission (`GrantStore::admit`,
  the lock taken for that alone, the arguments after the token bound as the
  environment declares them), a slot among the provider's 64, the forward,
  and the reply (to 4 MiB, checked to decode as exactly one value of the
  result type before it is relayed).
- **The gate, stricter than designed in one point:** besides live,
  `provided`, not opaque, held here, a membrane instance, `app` the
  provider, the same package, interface and exact version, path empty or
  the function, and a pin where required, the grant's `declaration` must be
  the digest being served. A grant consented against an older declaration
  of the interface would otherwise have its clause read arguments laid out
  by other WIT; such a grant stops forwarding until it is asked for again.
- **Who is sent a call:** the declaring session's socket, looked up by its
  connection id, only while `AppSessions` still binds it to the provider
  (an unproved or rebound socket is not), and only sockets without an
  `Origin` are reachable at all; or the in-memory embedder of that name.
  Nothing else.
- **In flight** is counted per application, across its transports.
- **Failure at the caller** is as designed: the caller's stream ends with
  no reply (its stub's "incomplete results", `CallError::Unreachable`);
  the reason is in the daemon's log. The provider's stream is reset when
  the daemon gives up on it (tested: the stalled handler hears the reset).

### `declare` with `serve` (broker)

- Refusals as designed, each tested (`serve_refuses_every_shape_the_route_cannot_relay`):
  the namespace is the application's name; a version, an empty path; the
  interface exists; every function freestanding, first parameter
  `grant: string`, result `result<_, _>`; no resources, streams, futures,
  handles, `error-context`, maps or fixed-length lists anywhere; not
  opaque; at most 8 interfaces of at most 32 functions. A served interface
  and each `iface@ver.func` become typed kinds with environments (and so
  persist with the declaration); routes do not persist.
- `broker.request` and `request-scoped` take a `provided` kind of a served
  interface from anyone (the daemon fills in the serving digest), with a
  pin where required; consent shows the application, the kind and the pin.
- **Found and fixed on the way:** `Consent::AutoApproveFor(owner)` approved
  every `provided` kind of the owner, safe only while nobody but the owner
  could ask; under it, a served kind asked for outside `request-for` is now
  `not-authorized`.

### Limits outside the guest (m49/7)

- Every transport's server caps a call's synchronous parameters at 8 MiB
  (`Server::with_max_params`), refused at the frame whose length would
  cross it: that is the router's cap and every other function's (a
  component over 8 MiB can no longer be `add`ed over the wire; today's are
  well under 1 MiB).
- Every component store has `StoreLimits`: 256 MiB per memory, 100,000
  table elements, 256 instances, 256 tables, 32 memories, and a grow past
  them traps. A trap poisons the store, so the router retires the chain and
  rebuilds it (a default chain from its stored component), and the other
  calls go on (`a_component_growing_past_the_memory_limit_traps_and_the_router_recovers`).
  Both tests failed before (a 9 MiB call was served; 512 MiB was
  allocated). TODO: one memory budget per store (32 × 256 MiB is 8 GiB).

### The decoder (`host/src/wit_value.rs`)

As designed, with the dummy-component oracle (`wit-component`'s dummy
module, decoded by wrpc-wasmtime) over generated types and values, both
directions, plus mutations. It refuses two things the oracle accepts: flag
bits beyond the declared flags (the provider's generated stubs refuse
them), and a string cut short (the oracle returns the shorter string).

### Proof

`host/src/provided_tests.rs` (embedded daemon; the provider on a proved
WebSocket session, and embedded over the in-memory transport) and
`host/tests/provided_daemon.rs` (a real `icanhazd`): a grant reads what the
provider holds, for its pin only; a clause on `call.args.key` denies outside
it; a function grant covers no other function; the provider sees a context,
never a token; no pin, a version-less kind, another application's
interface, a non-token, an over-long token, a revoked grant: refused; the
provider killed mid-call fails the call at once; a provider that never
answers fails it at the deadline and is reset; the 65th concurrent call
fails at once while the provider's `changes` answers; eight callers that
send a header and a token length and stop delay nobody; a socket that
serves but proved nothing is never sent a call.

### Not built

- witmproxy's two interfaces (`plugin-storage`, `plugins`): the other
  stream's.
- A diagnostic channel telling "denied" from "unreachable" at the caller.
- The store-component router still reads a call's token inline in the
  function's accept loop (critique 4 there; SESSION.md).

### The benchmark

`bench_calls` (release) gained the forwarded rows: the test key-value
interface, served by an embedded application over the in-memory transport
and by an application on a proved WebSocket session, called through the
daemon by a second client with an unrestricted `provided` grant (`get`, and
`put` of a 64 KiB `list<u8>`; `put` answers a `u32`, so its reply is small,
unlike the store's 64 KiB `greet`, which answers as much). Each forwarded
call is two wRPC invocations.

Re-measured on 2026-11-14 for witmproxy's side, on a quiet machine (load
average 1.5 at the start, 1.6 at the end, 12 cores, normal priority). The
earlier table was taken under load 21 and is replaced. The 32-in-flight
forwarded rows had stopped running at all since host review item 9 (16
calls per grant): the 17th call of one grant failed at once and the
benchmark with it. Its 32 workers now hold a grant per eight.

| transport | call | in flight | calls/s | p50 | p99 |
|---|---|---|---|---|---|
| in-memory | store small | 1 | 41,014 | 22 µs | 52 µs |
| in-memory | store small | 32 | 80,595 | 325 µs | 1.40 ms |
| in-memory | store clause | 1 | 41,113 | 22 µs | 44 µs |
| in-memory | store clause | 32 | 82,344 | 334 µs | 1.45 ms |
| in-memory | store 64 KiB | 1 | 15,682 | 60 µs | 108 µs |
| in-memory | store 64 KiB | 32 | 19,073 | 1.17 ms | 6.86 ms |
| WebSocket | store small | 1 | 15,218 | 63 µs | 101 µs |
| WebSocket | store small | 32 | 82,154 | 359 µs | 744 µs |
| WebSocket | store clause | 1 | 14,803 | 65 µs | 101 µs |
| WebSocket | store clause | 32 | 78,957 | 380 µs | 729 µs |
| WebSocket | store 64 KiB | 1 | 8,083 | 120 µs | 168 µs |
| WebSocket | store 64 KiB | 32 | 23,891 | 1.22 ms | 2.86 ms |
| in-memory | forwarded small | 1 | 29,663 | 31 µs | 56 µs |
| in-memory | forwarded small | 32 | 73,172 | 421 µs | 884 µs |
| in-memory | forwarded 64 KiB | 1 | 15,570 | 62 µs | 102 µs |
| in-memory | forwarded 64 KiB | 32 | 48,366 | 610 µs | 1.25 ms |
| WebSocket | forwarded small | 1 | 8,905 | 110 µs | 150 µs |
| WebSocket | forwarded small | 32 | 63,539 | 483 µs | 851 µs |
| WebSocket | forwarded 64 KiB | 1 | 5,476 | 180 µs | 229 µs |
| WebSocket | forwarded 64 KiB | 32 | 27,794 | 1.02 ms | 4.49 ms |

Read so: a forwarded call costs about one more invocation than a store
call (in-memory small, one at a time: 31 µs against 22 µs; over the
WebSocket 110 µs against 63 µs, the forward being a second round trip on a
socket), and under 32 in flight the route keeps within 10 to 25 % of the
store's throughput for small calls. The 64 KiB forwarded rows beat the
store's because only the parameters are large there. The "forwarded small
beats store small" row of the earlier table is gone: it was the load.

### After the merge with the main branch

The access round's refusal lives on the shared frame engine: a remote
anonymous caller's invocation is still judged at its first frame
(`invocation_target`, `anonymous_may_call`), then reset (the link keeps the
id as a tombstone, so its later frames are dropped, never taken for a new
invocation) and counted; past `MAX_REFUSALS_PER_SOCKET` (16) the socket is
closed. Every invocation's `ReqCtx` carries the accept's `remote` and
`operator`, and now `reset`. An anonymous caller over loopback TCP is a
local program (`peer`/`loopback`), not the operator: the provider's call
context names it so.

## Host review

The host reviewed the daemon side (`07f600e1`) and its wRPC commit: the
gate and the forward sound, twelve findings. Each verified, tested first
(each test failed before its fix), one commit per finding, on
`wip/provided-fix`.

**What a scope constrains.** A clause sees a call's *arguments*
(`call.args.*`), never its result: the daemon checks that a reply decodes
as the result type and relays it as the provider sent it. A grant on
`get` lets the provider answer anything it likes for an admitted key.

1. **Types expanded exponentially** (`ed2ec8e6`). A node budget of 4,096
   per signature at `declare` and in the decoder (a named type expanded at
   every use is counted at every use; within the budget the type stays a
   tree, so no memoised DAG was needed); a list's least element size cached
   per type for the decode; a decode's work at most 64 visits per input
   byte.
2. **The daemon-wide stream cap could be hoarded** (`9db1adb0`). 64
   streams per socket until a session is proved on it, then 1,024; a stream
   the daemon answered and whose client never ends it is forgotten after
   30 s (`Link::expire`).
3. **One stalled invocation froze every function** (`12ddceb9`, wRPC
   `3e3b7283`). wRPC decodes each invocation's parameters on its own, at
   most 1,024 at once per function, each within 10 s, and a full queue
   refuses rather than waits with the handlers' lock held; the mux and the
   in-memory transport give a header 10 s; store-component calls are routed
   on a task each within 10 s. The control plane's reset bookkeeping now
   hears each decoded invocation through `Serve::decoded_hook`, since items
   leave in the order they finish.
4. **Duplicate map keys** (`dff87d12`). A call whose bound maps carry a key
   twice is refused before admission, on the forwarded route and in the
   store-component router. Not in `ezcap`'s binding itself: witmproxy binds
   request headers there, where a repeated header is ordinary HTTP.
5. **A reset racing an end killed the provider's socket** (`0f270f97`). An
   end or reset for a daemon-range id the client no longer knows is done.
6. **Values over 16 MiB** (`426aacb2`, wRPC `ca31bfd1`; the round's wRPC range is `8a625245..ed8b83c6`):
   writes are split at the frame limit.
7. **Memory before admission** (`f44cbc86`). The provider's slot is taken
   right after the gate, before the parameters are read; names in a served
   interface are at most 64 bytes (what binding can multiply); a reply is
   checked to decode without building its tree. Case names stay copied into
   bound values (CEL binds strings); the 64-byte cap bounds the factor.
8. **The backlog did not cap memory** (`feee59f4`). The opening frame
   counts, a WebSocket message is at most 8 MiB at both ends, a data frame
   costs at least 64 bytes, and past 4,096 queued answers the socket goes.
9. **One holder could take all 64 slots** (`bafbc268`). 16 per grant, and
   the slot is given back once the provider has answered (the "release"
   half is not separately tested).
10. **Namespace squatting** (`79d20ad8`, `7fbff261`). `icanhaz`, `wasi` and
    `ezco` are reserved; a served hook returns a result, and a declare
    whose functions cannot be registered fails (its route dropped).
11. **Pins** (`f7a0ef1a`) follow the subject grammar.
12. **Calls reset while a provider reconnects** (`88256719`). The socket
    is proved as soon as its session is established, before its declare.

Conventions: the hooks' locks `expect` with a reason (`7fbff261`);
`.context()` on the router's propagations (`022cc5dc`).

Tests asked for: `tests/provided_daemon.rs` now runs the daemon, the
provider (this test binary run again) and the caller in processes of their
own (served, refusals, the deadline, the 65th call, the provider's process
killed mid-call) (`db0140de`). **Not done:** the decoder against the
`wit-bindgen-wrpc` stubs a provider runs, larger generated values and
arbitrary-byte fuzzing (the oracle is still wrpc-wasmtime's codec); the
benchmark was not re-measured (its rows, above, say they were taken under
load; the "forwarded small beats store small" row is not to be believed).
All three were done on witmproxy's side (below); the table above is the
new one.

## As built (witmproxy's side)

witmproxy registers the two interfaces of "What witmproxy registers, and
why" with the daemon, serves them over its own connection in every mode
with a daemon that forwards, and a second client (the `icanhaz` command
line, or any program with a grant) uses them.

### The WIT

`src/apps/witmproxy/wit/host/host.wit`, package `witmproxy:host@0.1.0`, beside
the plugin world and outside its directory's package (`wit/` resolves as
before; plugin authors see nothing new):

- `plugin-storage`: `get(grant, key) -> result<option<list<u8>>, string>`,
  `set(grant, key, value) -> result<_, string>`,
  `delete(grant, key) -> result<bool, string>`,
  `keys(grant, prefix) -> result<list<string>, string>`, declared
  pin-required;
- `plugins`: `installed(grant) -> result<list<plugin>, string>`, `plugin`
  being `{id, publisher, version, enabled, capabilities}`, no pin;
- worlds `provider` (exports both) and `caller` (imports both).

**One declaration, two packages.** A declaration is one binary WIT package
and the daemon resolves served interfaces and declared kinds from it. The
plugin world (`witmproxy:plugin@0.0.9`) and `witmproxy:host` are kept apart
(their versions move for different readers), so `build.rs` encodes a third,
`witmproxy:declaration@0.1.0`, whose one world imports
`witmproxy:plugin/capabilities@0.0.9` and exports both served interfaces: an
encoded package carries what its worlds name, whole, resources with their
methods, so the daemon builds the plugin kinds' environments exactly as
before (`the_daemons_environments_accept_exactly_the_scopes_witmproxys_own_accept`
still passes, and a unit test checks the methods and the served interfaces
are in it). The bytes are fixed per build: the same digest on every start,
with or without `serve`.

### Serving

- `plugins/provided.rs`: the handlers, generated by `wit-bindgen-wrpc` from
  `wit/host` (`Handler<icanhaz_client::Forwarded>`), on a `ProvidedServer`
  whose invocations each run on a task (`Serving`). The registry is attached
  after it exists (`Icanhaz::serve`, called by `witm run` right after the
  registry is built); a call before then is an error result.
- **Child and socket modes** (`child`, `ws://`, `unix:`): the client is
  built `.serving(server).declaring(declaration(true))`, so every socket
  declares (with `serve`) right after its session, and the route follows a
  reconnect; witmproxy's `changes` long-poll keeps a socket open.
- **Embedded**: `LocalClient::serve(server)` and one declare at start (the
  pair never reconnects).
- **iroh**: not served (the daemon forwards nothing on a remote
  application's connection yet); the kinds are declared without `serve`,
  and start logs once that the provided interfaces are local-only. TODO.
- **`off`**: no daemon, nothing served.
- **One-off commands** (`witm plugin add`) serve nothing and declare
  without `serve`: the route follows the last declaring session, so a
  command's short-lived socket would otherwise take the running proxy's
  route and leave it pointing at a closed socket.

**What a handler trusts:** the first argument only, parsed as the daemon's
`CallContext`; the plugin a storage call acts on is its pin, which must be
the subject of an installed plugin (`<namespace>/<name>@<fingerprint>`),
else an error result, never an empty store. Storage calls go through the
plugin's own `LocalStorageClient` (the one its resource uses), its quotas
refreshed from the plugin's effective limits as for an event; a `set` over
quota is an error result, as the plugin's own `set` is `denied("local
storage quota exceeded")`, and the breach is recorded under the plugin's
subject (fix round, item 5). `keys` is new to the
storage client (sorted, under the read lock only for the copy). A value or
key list near the daemon's 4 MiB reply cap is refused with a reason rather
than dropped by the daemon. Each call stops when the daemon resets its
stream (`Forwarded::reset`, selected on); the daemon bounds what is in
flight and for how long.

`plugins.installed` lists every installed plugin: its id, the publisher
fingerprint (the subject's suffix), version, whether enabled, and the kind
paths of the capabilities it holds now (`capability_status`: held at the
daemon, within the mirror's lease).

**Consent.** `--plugins-icanhaz-consent auto` (the default for an owned
daemon) approves only what witmproxy proposes for its own plugins, so it
refuses every other program's request for `witmproxy:host` (the broker's
fix for `AutoApproveFor`, above). Another program is granted these only
under `surface` (the human) or at a daemon somebody else runs (the tray).
The tests use the test-only `test-yes`.

### The second client

`witm host storage get|set|delete|keys --plugin <subject> …` and
`witm host plugins` (until mission 8 `icanhaz witmproxy …`), from stubs generated from witmproxy's own WIT.
Each asks for a grant of the one function (`…plugin-storage@0.1.0.get`,
pinned to the plugin; `--allow` adds a clause), calls through the daemon,
prints the result (a value's bytes as stored; keys one JSON string a line; plugins one
JSON line each, with the `subject` to pin), and revokes the grant. Specific
rather than `icanhaz provided call <interface> <function> [json…]`: a
generic caller needs the served interface's WIT at the client (the daemon
gives a caller no application's declaration) and a JSON-to-WIT encoder, and
these two interfaces are all there is to call today.

### Proof

`plugins/provided_tests.rs`, witmproxy (registry, proxy, the
`wasm-test-component` storage probe) in the test process, a real `icanhazd`:

- one body under a child daemon, a daemon somebody else runs, and (feature
  `embedded`) the embedded daemon over the in-memory transport: the plugin
  writes `seen/a` through the proxy; the second client, granted
  `plugin-storage` pinned to it, reads `1` back through the daemon, `keys`
  lists it, `set` lands in the plugin's own storage, `delete` says whether
  it was there; a grant pinned to another installed plugin reads that
  plugin's (empty) storage; a pin with the plugin's id under another
  publisher names no installed plugin (an error result); no function has a
  parameter but `grant` and a key, value or prefix (read from the declared
  WIT); a forged call context passed as the token is refused; a grant with
  no pin is refused at the request; a `get` grant under
  `call.args.key.startsWith("seen/")` serves `seen/a`, refuses `other`, and
  covers no `keys`; `plugins.installed` lists the plugin with its
  publisher, version and held capabilities; a `plugins` grant reads no
  storage; a grant revoked at the daemon is refused at its next call;
- witmproxy's socket closed while a call is held in its handler: the
  caller fails at once (well within the 10 s deadline) and the handler
  hears the reset; witmproxy started again over the same database: the
  same grant is served with no step by anyone;
- a one-off command (`start_for_command`) beside the serving proxy declares
  its kinds and closes, and the proxy is still the one served (with the
  command declaring `serve`, the call fails: the route had moved to the
  closed socket);
- the command line, against a daemon somebody else runs: `get`, `keys`,
  `plugins`, and a refusal outside its `--allow`, said as such;
- `plugins/adversarial_tests.rs` unchanged and passing.

Not tested: the provider gone mid-call in embedded mode (the in-memory
pair cannot be cut from witmproxy's side, and has no reset frame).

The decoder's open item (`host/src/wit_value_stubs_tests.rs`, and
`arbitrary_bytes_never_panic_and_cost_linear_work` in `wit_value.rs`): the
caller stubs generated from `witmproxy:host` encode generated arguments
(captured at the transport), `wit_value` decodes exactly those bytes to
the arguments and re-encodes them identically; the same bytes, sent to the
provider stubs over the in-memory transport as the daemon sends them,
decode there to the same arguments; the provider stubs' replies (records,
lists, options, errors, bodies past 64 KiB) decode and check as exactly the
value returned. And 4,000 hostile inputs (random, mutated encodings, huge
length prefixes; up to 16 KiB) over random signatures: no panic, the reply
check agrees with the decode, a decode reads nothing past what it consumed,
and each finishes within a budget linear in its input.

### What hostile parties can now do that they could not before

- **A hostile plugin:** nothing new it does. `witmproxy:host` is not in the
  plugin world and not a kind a manifest can ask for. What changed is that
  its storage is reachable by another process with a grant the human gave,
  pinned to it: whatever the plugin writes, that process reads (and a
  plugin cannot tell). It cannot reach another plugin's storage this way.
- **A hostile local client:** with a grant the human gave (consent shows
  witmproxy, the kind and the plugin's subject), it can read, write, delete
  and list that one plugin's storage within the grant's clause, including
  filling the plugin's quota (the plugin's own writes are then denied,
  "local storage quota exceeded", as when it fills its quota itself) and
  writing values the plugin
  will believe; with a `plugins` grant, learn which plugins are installed,
  their publishers, versions and held capability kinds. Without a grant:
  nothing (refused at the daemon's gate, nothing forwarded); it cannot name
  another plugin, forge the call context, or reach witmproxy's server (no
  listener; the daemon's streams only, on witmproxy's proved socket).
- **A hostile remote peer:** the daemon registers served functions on every
  transport it runs, iroh included, so a paired peer granted the same by
  the human can do what a local client can, from another machine; an
  anonymous remote caller is refused at its first frame, as before.
  witmproxy itself serves nothing over iroh.
- **A hostile daemon** (the one witmproxy pinned, compromised or
  malicious; host review 11, finding 5): witmproxy trusts its call
  context, `pinned` included, so it can read, write, delete and list the
  storage of every installed plugin that holds the storage capability,
  and list the plugins, with no human asked. That follows from who it is:
  it is the party that decides every grant, plugins' included, so it could
  grant itself the same. What it cannot do through this route: reach a
  plugin without the storage capability, exceed a plugin's quota, or
  reach anything but storage and the list. witmproxy caps it itself, not
  trusting its bounds: at most 64 forwarded calls answered at once (the
  65th is refused with an error result) and 4 MiB of parameters a call
  (past it the call is not decoded and ends with no reply). Not capped
  here: how many streams it opens and how much each buffers before
  decoding, which the transport bounds (1,024 streams a socket, 4 MiB
  unread each); a cap at accept is in the client library, `next.md`.

### Limits of this design, said plainly

- **A change under `wit/` stops every held storage grant.** The daemon
  forwards a call only when the grant's declaration digest is the one
  served now (the gate's "stricter than designed" point, above), and
  witmproxy's one declaration covers the plugin world as well as
  `witmproxy:host`. So any edit under `wit/` (a plugin-ABI bump, a doc
  comment) changes the digest, and after the upgrade every grant another
  program holds on these interfaces fails at its next call, as
  "unreachable" to the caller, until it is asked for again. The fix is to
  declare `witmproxy:host` as a declaration of its own, whose digest moves
  only with `host.wit`; that needs the daemon to keep more than one current
  declaration per application (today a declare makes its digest *the*
  current one, and a route serves only while its digest is current). Not
  built this round (`next.md`).
- **Two proxies against one daemon** (two witmproxy instances registered as
  the same application, or a second one started by hand on the same data):
  the route follows whichever declared last, so calls reach that process
  only, and storage is per process (in memory), so a caller sees that
  process's plugins' storage and none of the other's. When the last
  declarer's socket closes, calls fail until the other reconnects and
  declares again (it does so on its next socket only). One-off commands do
  not declare `serve` for exactly this reason.
- **A grant the command line did not give back** (the command killed
  between asking and revoking): the request path takes no lifetime, so it
  lives for the broker's default (ten minutes for a local program) or what
  the human chose at consent; the tray lists and revokes it.

## Code critique (witmproxy's side)

A fresh reviewer read `cf06b88c`: no way around the pin or out of a
plugin's storage. Ten findings, fixed on `wip/provided-w-fix`; the tests
marked so failed before their fix.

| # | finding | change |
|---|---|---|
| 1 | Another program's storage grant survived its plugin's removal and reached a reinstall under the same key; a removal racing `installed_storage` could re-create the cleared storage. | New `applications.revoke-pinned(pin)`: an application revokes every grant of its own `provided` kinds pinned to a value, whoever holds it (broker test: another application reaches none of them; nothing else is touched). witmproxy calls it on removal and on replacement by another publisher (whose old storage is cleared too). The plugin is looked up under the storage map's lock. Tests (failed first): remove with a call held in the handler (it finds no plugin), reinstall, the old grant refused, a fresh one reads empty storage; the race forced on another thread. |
| 2 | Any change under `wit/` silently stops every held storage grant (one digest for the plugin world and `witmproxy:host`). | Said plainly above, in the README and `next.md`; the fix (a declaration of its own) needs several current declarations per application at the daemon: not this round. |
| 3 | The default consent's refusal was untested. | A child with witmproxy's default consent refuses an outside request for both interfaces (`not-authorized`); the CLI says it asks no human and names `--plugins-icanhaz-consent surface` (failed first: the CLI's sentence). |
| 4 | Refusal checks could not tell refused from not connected. | Every refusal in the tests is followed by an admitted call on a `plugins` grant (`refused`); the provider-gone case keeps the bare check (`unanswered`). This strengthened passing tests; none failed. |
| 5 | Docs said the plugin's own `set` hides quota refusals; breaches were recorded as `<unknown>`. | Texts corrected (here twice, `wasm/mod.rs`, `provided.rs`); a persistent storage's breach recorder is named by the plugin's subject. |
| 6 | The CLI printed keys raw (newlines, terminal escapes). | One JSON string a line (failed first). |
| 7 | The plugin list had no size bound. | Manifest strings cut to 1 KiB with `…`, and the whole checked against the reply cap (failed first: a 5 MiB version made the list unreachable). |
| 8 | A plugin holding no storage capability could have storage filled through this route. | Refused unless the plugin holds the local-storage capability now (failed first: the noop plugin's `set` succeeded). The body's "another plugin" is now noshorts, which holds one. |
| 9 | CLI calls without a deadline, a `?` without context. | Consent bounded at 130 s, revocation at 10 s, each call at 15 s, every `?` with context; a grant left by a killed command, above. |
| 10 | Two proxies against one daemon, undocumented. | Above. |

Also added, from the reviewer's missing tests: a write over a plugin's
quota through this route; `get` and `keys` past the reply size (an error
with a reason, the route up); a pin removed before and during a call;
iroh declaring without `serve` (the daemon then grants nothing of
`witmproxy:host`); `start_for_command` reusing a child (serving nothing,
the proxy still served). Not added: the reuse branch for embedded, which
serves no socket a command could find, so a command beside an embedded
daemon is refused by the data directory's lock, not reused.

## Host review 11 (m73)

The operator's last host review read witmproxy's side as landed with the
fix round. Each finding verified first, with a test that failed before its
fix, one commit each, on `wip/m73-provided`.

| # | finding | verified | change |
|---|---|---|---|
| 4 | `witm plugin remove` through the database fallback released nothing at the daemon and revoked no grant pinned to the plugin; a failed revoke was never retried. | Yes: the fallback's registry had no daemon client and no loaded plugins (it did not even report what it removed). | The fallback reaches the daemon as `witm plugin add` does; a removal learns each subject from the deleted row, revokes other programs' pinned grants first, then releases witmproxy's own; a daemon that cannot be reached leaves the removal done here and said on stderr. Every reconcile (each start and reconnect) finishes removals the daemon did not hear: a subject witmproxy holds grants for (`applications.held`) that is not in the plugin table, nor being installed in this process, is withdrawn, released and left out of the copy. The daemon has no call listing the pins of other programs' grants, so a subject whose own grants were released but whose pin was not is not found; the order above is what keeps an absent daemon from leaving one so. Tests: removed with the proxy down, its own grants gone, the old storage grant refused at the reinstall, a fresh one empty; removed with the daemon unreachable, reconciled at the next start, then the same. |
| 5 | A hostile daemon reaches every storage-holding plugin's storage, and witmproxy capped nothing itself. | Yes (access by design; no bound at witmproxy). | Said under "What hostile parties can now do". witmproxy answers at most 64 forwarded calls at once (the 65th is an error result at once) and decodes no call's parameters past 4 MiB (no reply). Tests drive witmproxy's server directly, as such a daemon would. The streams before decoding are the transport's to bound (`next.md`). |
| 6 | An upstream body error reached the browser as a clean, truncated 200 behind a rewriting plugin. | Yes: the test plugin's rewritten page arrived complete-looking. | Built in the host's content plumbing, no WIT change: the body producer records the failure on the content it was read from, and the content's response ends in an error after whatever the guest wrote. Test: a stand-in upstream failing mid-body behind the buffering test plugin fails the client's read; without a plugin, as before (a 200, then the body fails). The guest still sees only an end (`next.md`). |
| conv. | Bare `?` in `bench_calls.rs`. | Yes. | `.context()` before every `?` in the file. |


## Mission 8: several current declarations per application (W2)

Status: design (2026-11-17), written before the code. The limit said
plainly above ("a change under `wit/` stops every held storage grant")
is removed, so that the plugin WIT can gain two cases (annotate.md,
"Mission 8") without stopping what other programs hold.

### What is true today

A declaration is a WIT world, encoded; its digest is the SHA-256 of
those bytes. The daemon keeps an application's declarations by digest
and calls one of them current: the one declared last
(`State::current`). A kind is checked against the current declaration
(`request_for`), an interface is served only by the current declaration
(`serving`, `provider`), and a call is forwarded only when the grant's
recorded digest is the digest served now (`provided_serve::gate`).
witmproxy declares one world that imports its plugin capabilities and
exports `witmproxy:host`, so one digest stands for both.

### The rule

**An application has one current declaration per world.** The world is
the declaration's own: the qualified name of the world the bytes encode
(`witmproxy:declaration/host`), its version left out. No wire change:
`declare` takes what it took and returns the digest.

- Declaring a world again (other bytes) replaces that world's current
  declaration and no other's. A declaration of another world stands
  beside it.
- A kind, or a served interface, belongs to the current declaration that
  names it. If two current declarations of one application name the
  same one, it belongs to the one declared last, and the daemon says so
  once at warn (an application reorganising its worlds, as witmproxy
  does once below; nothing is refused, so nothing depends on the order
  two declares arrive in).
- Withdrawing is what it was: declare the same world without the kind
  or the export. The older declaration of that world is then not
  current for anything.
- A declaration that is not current is kept, as now, only while a live
  grant names it, and admits for that grant as now.
- Bounds: the existing bound on declarations per application stands; at
  most 8 current worlds per application, the ninth refused.
- A stored row has no world written in it: the world is read from the
  row's own bytes at restore, so rows from before this mission load and
  land in their world. Bytes that encode no world, or more than one in
  the declaration's package, take the package's name alone as their
  world (they are their own slot; none is known to exist).

**The gate does not move.** A call is forwarded only when the grant's
recorded digest equals the digest of the declaration serving that
interface now. What changed is only which declaration that is: the
current one *of the world that names the interface*, not the
application's last declare. `request_for`, `serving`, `provider` and the
host's `(interface, digest)` routes all ask one function,
`current_for(app, name)`.

### witmproxy

Two worlds, built by `build.rs` as two encodings:

| world | bytes | names | moves when |
|---|---|---|---|
| `witmproxy:declaration/declaration` (the name the combined one had) | `wit/` (the plugin world) | the capability kinds and the opaque event kinds | the plugin WIT moves |
| `witmproxy:declaration/host` | `wit/host/` alone | `witmproxy:host/plugin-storage`, `witmproxy:host/plugins`, served | `host.wit` moves |

Keeping the old name for the plugin half means the upgraded proxy's
first declare replaces the combined declaration in its own slot; the
host world is new beside it. Every connection that declared the one
declares the two (as built: the host world first, host A5 1); one-off commands and iroh
sessions, which serve nothing, declare only the plugin world.

**The switch, once.** A grant another program holds on `witmproxy:host`
from before the upgrade recorded the combined digest; the host world's
digest is another, so that grant stops at its first call after the
upgrade, as any did at every plugin WIT change before, and is asked
again. From then on a plugin WIT bump does not touch it. witmproxy's own
plugins' grants are not forwarded calls and keep admitting, as before.

Not solved by this: the bytes are `wit-component`'s encoding, so a
toolchain bump that changes the encoding moves both digests. Said in
next.md.

### Hostile parties

- **An application** can still only declare under its own name, and a
  second world gives it nothing a second declare did not: kinds and
  interfaces are still its own, pins and consent are per grant. It can
  move one of its own names between its own worlds; the daemon says so.
- **Another application** cannot name a world of this one (declarations
  are kept per registered application, as before).
- **A holder of an old grant** gets no call forwarded against WIT it was
  not checked against: the gate's equality is unchanged, and the test
  below is a property over arbitrary declare orders.

### What tests must show

On the daemon: two worlds current at once, each replaced alone; a kind
asked for after the *other* world moved names the unchanged digest; a
held grant on an interface of world B forwards before and after world A
is declared with other bytes (failing first: today it stops); a later
declaration of B that does not serve the interface leaves no provider
(as now); a name in two current worlds goes to the later; the ninth
world refused; rows written by mission 7 load, and a restart keeps both
worlds current. A property test: for any sequence of declares by one
application (worlds, bytes, serve lists drawn at random), a grant's call
is forwarded if and only if its digest is that of the latest declare of
the world that last named its interface and that declare serves it.
Through witmproxy: `witm host storage get` holds a grant, the
proxy restarts declaring a plugin world with other bytes (a test build
of the declaration), the grant still reads; and the one-time stop at
the switch from the combined declaration.

### As built (mission 8, A5 part 1)

The rule as designed, in `broker/src/applications.rs`:
`State::current_worlds` (the latest declared of each world) and
`State::current_for(app, name)`, which `request_for`, `serving` and
`provider` (and so the host's `(interface, digest)` routes) ask. The
gate (`provided_serve::gate`) is unchanged. The world is `world_of`
(the bytes decoded, `ns:pkg/world`); a row's `world` is
`#[serde(skip)]` and read from its bytes at restore. At most
`MAX_CURRENT_WORLDS` (8) worlds. Where the code met the rule:

- **Bytes that are no WIT package.** A declaration of opaque kinds
  alone was never decoded, so its bytes may be anything (a test sends
  `b"not wasm"`). They share one slot, the empty world. No application
  in the tree does this.
- **Routes per world.** The daemon kept one route per interface; with
  two worlds naming one interface, the route of the world it belongs to
  could have been overwritten by the other's. Routes are now kept per
  interface and world (`State::routes`), so `provider` finds the
  current declaration's own route. The property test found nothing
  else.
- **The same bytes again.** Unchanged and owning every name they name,
  they record nothing (a reconnect, as before); if another world took a
  name meanwhile, they become the latest again and take it back.
- **The existing bound on declarations per application** is not a
  count: non-current declarations are kept while a grant names them,
  as before. The new bound is on worlds.
- `MuxClient::declaring` adds one declaration per call; a socket
  declares them all, in order.

witmproxy (`build.rs`): `declared-plugin-wit.wasm` (world
`witmproxy:declaration/declaration`, `wit/` only) and
`declared-host-wit.wasm` (world `witmproxy:declaration/host`,
`wit/host/` only), plus two test encodings (the plugin world with other
bytes, and mission 7's combined one). `icanhaz::declarations(serving)`
is what a connection declares: the host world first and the plugin world last
(host A5 1, below); `declare_kinds`
returns the plugin world's digest.

Tests: `broker/src/applications_worlds_tests.rs` (each point above,
failing first where it could: the held grant across a change of the
other world; the property, 200 random cases);
`host/src/provided_tests.rs`
`a_held_grant_is_forwarded_across_a_change_of_another_world` (real
forwarding, failing first); witmproxy
`a_storage_grant_stops_once_at_the_switch_and_then_outlives_the_plugin_world`
(a real daemon: the stop at the switch, then a witmproxy session
declaring other plugin bytes and a proxy restart, the grant reading
throughout). The design asked for `icanhaz witmproxy storage get` (now
`witm host storage get`) as the holder; that command asks and releases a
grant per call, so it holds
nothing across a restart: the holder is a program with its own grant,
as `served_through_*` use.

### After the host review (m95, A5 fix round)

- **The order** is the host world first, the plugin world last (host A5
  1). A daemon from before W2 keeps one current declaration per
  application, the last declared; with the plugin world last, a new proxy
  against such a daemon (a remote one, or the tray still on its old
  binary) keeps every plugin's grants, and only `witmproxy:host` is
  unserved. On a W2 daemon the order changes nothing: at the switch the
  host world takes the served interfaces from the combined declaration
  (said once at warn), then the plugin world replaces it in its slot
  (`a_storage_grant_stops_once_at_the_switch_…` holds).
- **Telling an old daemon**: after declaring, a serving proxy asks
  `request-for` of `witmproxy:host/plugins` under a scope no daemon
  accepts (`true) || (true`). Both daemons check the kind before the
  scope and the scope before consent, so nobody is asked: an old daemon
  refuses the kind (only the plugin world is current), a W2 one the
  scope. On the first, once a process, at warn: "this icanhaz daemon is
  older than this proxy: it keeps one declaration per application, so
  `witmproxy:host` is not served through it (plugins are unaffected);
  upgrade icanhaz". Tested: the probe's two answers at the broker, and no
  warning against a W2 daemon; not against a real mission-7 daemon.
- **A function kind** resolves through its interface (critique A5 3), and
  the gate's equality is one function, `Served::admits_grant_of`
  (critique A5 1).

### Mission 9: a world retires (U3, m95 H2)

Status: design (2026-11-18), written before the code.

Until now a world, once declared, stayed one of the application's for
good: `prune` keeps each world's latest declaration, and the bound of
eight counts every world with a declaration. An application that moves
its names to new worlds over its life is refused at its ninth, though it
never uses more than a few at once.

**The rule.** A world of an application is **retired** when its latest
declaration owns none of the names it names, and no live grant names any
declaration of that world. One function decides it
(`State::retired`), and two things read it: `prune`, which forgets a
retired world's declarations (their rows and environments), and the
bound at `declare`, which counts the worlds that are not retired.

- **Owns no names.** A name (a kind, an opaque kind, a served interface)
  belongs to one current declaration, `current_for`'s: of the current
  declarations naming it, the one declared last. A world owns no names
  when every name its latest declaration names belongs to a later
  declaration of another world: the application declared another world
  that took them all. A world that the application merely stopped
  declaring keeps the names nobody took, stays live and stays counted
  (it may come back; nothing says it will not). Withdrawing a name is
  what it was: declare the world again without it.
- **No live grant.** A grant names a declaration by its digest (its
  environment's key). If any declaration of the world, its latest or an
  older one kept for that grant, is named by a live grant, the world is
  live. So a retired world has no live grant by construction, and none
  can be made on it later: `request-for` and `broker.request` check a
  new grant against `current_for`'s declaration, which a world that owns
  nothing never is. Its names are granted against the bytes that took
  them, never the retired bytes.
- **When.** At every `declare`, first, under the declarations' lock and
  before it decides anything: every world retired by then is forgotten
  (`forget_unused`, what `prune` does), so the bound counts the worlds
  kept, all of them live, whichever arm the declare takes (the same bytes
  of a world forgotten are a new world's), and nothing this declare
  withdraws can make a world that retired since the last prune own a
  name again (fixes 1 and 2 of the critique: a world retired by a revoke
  came back that way, and its exact bytes could be declared again past
  the bound). The prune after the declare records forgets what the
  declare itself retired. At restore: `settle` prunes every application
  once grants are restored, so a world whose last grant went while the
  daemon was down retires then. A grant's release or revocation does not
  prune: revocations end in the grant store, which knows no
  applications, and nothing reads a retired world in between (it owns no
  names, so no lookup finds it, and a name can only move at a declare,
  which forgets it first). So a released grant frees its world's slot for
  that very declare.
- **Nothing a name resolves to changes when a world retires.** Retiring
  removes only declarations that own no name and that no grant names:
  `current_for` answers the same for every name before and after, and
  the gate's equality (`Served::admits_grant_of`) is untouched. **And a
  retired world does not come back**: if the world that took its names
  later withdraws one, nothing serves that name until it is declared
  again (before, the stale declaration of the old world became its owner
  again, bytes the application had stopped declaring). So a name now
  resolves to fewer declarations, never to more, and never to retired
  bytes. A world that a grant keeps live is not retired, and it does
  regain a name the taker withdraws, as before.
- **The restore case next.md names.** A superseded mission-7 declaration
  that a grant still holds, whose bytes encode another world than its
  successor's, is the latest of its world at restore and so current;
  it owns none of the names its successor took (the successor was
  declared later), and its grant keeps it live. When that grant goes,
  the world retires at the next prune. It counts toward the eight while
  it is held, as it should: it is a declaration the daemon keeps.

**Bounds.** At most eight worlds not retired per application, the ninth
refused, as before; the bound on declarations per application stands. An
application can now declare more than eight worlds over its life, never
more than eight at once.

**Hostile parties.** An application can retire only its own worlds, and
only by declaring its own names elsewhere (which it could always do) or
by losing its last grant. It gains nothing: a retired world's names
resolve to the declaration that took them, a grant on them is checked
against those bytes, and a grant on the retired bytes cannot exist.
Churning worlds costs a declare each, as any declare did.

**Tests.** The property test grows steps that stop declaring a world
(its names taken by others) and revoke held grants, and checks after
each: a name resolves to at most one current declaration, the one the
model says; a live grant's declaration is never forgotten; a world is
kept if and only if the model says it is live. An application that
rotates through twenty world names, never more than three owning names
at once, is never refused, with a held grant keeping one old world live
until it is revoked. A retired world's names are granted against the
bytes that took them. A hostile application still meets the ninth world
refused when its worlds all own names.
