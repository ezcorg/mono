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
`put` of a 64 KiB `list<u8>`). Each forwarded call is two wRPC invocations.
**Measured under load** (another build on the machine, load average 21 on
12 cores, the benchmark at nice -15), so the absolute figures are low for
every row, the store-component rows included (compare the README's, taken
on a quiet machine); the WebSocket-to-in-memory ratios of the store rows are
what they were (small, one at a time: 0.77 now, 0.33 then; 64 KiB: 0.38,
0.43), so the new mux costs nothing visible. Rerun on a quiet machine.

| transport | call | in flight | calls/s | p50 | p99 |
|---|---|---|---|---|---|
| in-memory | store small | 1 | 10,580 | 22 µs | 92 µs |
| in-memory | store small | 32 | 25,359 | 810 µs | 5.04 ms |
| in-memory | store 64 KiB | 1 | 10,736 | 81 µs | 225 µs |
| WebSocket | store small | 1 | 8,159 | 78 µs | 1.10 ms |
| WebSocket | store small | 32 | 21,380 | 1.01 ms | 5.74 ms |
| WebSocket | store 64 KiB | 1 | 4,039 | 228 µs | 373 µs |
| in-memory | forwarded small | 1 | 17,889 | 44 µs | 257 µs |
| in-memory | forwarded small | 32 | 19,428 | 1.30 ms | 10.47 ms |
| in-memory | forwarded 64 KiB | 1 | 9,910 | 86 µs | 224 µs |
| in-memory | forwarded 64 KiB | 32 | 4,247 | 6.91 ms | 18.18 ms |
| WebSocket | forwarded small | 1 | 8,062 | 119 µs | 253 µs |
| WebSocket | forwarded small | 32 | 10,371 | 3.39 ms | 5.11 ms |
| WebSocket | forwarded 64 KiB | 1 | 4,920 | 170 µs | 477 µs |
| WebSocket | forwarded 64 KiB | 32 | 4,978 | 5.74 ms | 17.96 ms |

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
