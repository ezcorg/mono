# `inference`: icanhaz inference for witmproxy plugins

Status: design; not started (waits on `grants`).

## Problem

A plugin that wants a model has two bad options today: carry its own key
and HTTP client (witmproxy has no `http-client` capability, by design), or
go without. icanhaz already has `inference` as a capability: the daemon
holds the keys, a grant says which models and how many tokens. The plugin
should hold that grant like any other and never see a key.

## Design

### The plugin's side (`witmproxy:plugin@0.0.9`)

```wit
/// A chat turn. Tools are not offered: a plugin has an event's worth of
/// time and nothing to run a tool with. TODO when plugins gain capabilities
/// worth calling from a model.
enum role { user, assistant }
record message { role: role, content: string }

record completion-request {
    /// One the grant allows and icanhaz has configured.
    model: string,
    system: option<string>,
    messages: list<message>,
    /// 0: the provider's default.
    max-tokens: u32,
    temperature: option<f32>,
}

record usage { input-tokens: u64, output-tokens: u64 }
record completion { text: string, usage: usage }

/// Shared by every capability icanhaz serves for a plugin.
variant service-error {
    /// Not granted, revoked, or outside the grant's scope (a budget, a
    /// model the grant does not allow): the sentence is the gate's.
    capability(capability-error),
    /// icanhaz could not be reached, or did not answer within the deadline.
    unreachable(string),
    /// The provider answered with an error.
    failed(string),
}

resource inference-client {
    /// The whole answer as a string: the common case.
    complete: async func(request: completion-request) -> result<completion, service-error>;
    /// The answer as it is generated: UTF-8 text on the stream; the
    /// future resolves when it ends, with the usage or what went wrong.
    %stream: async func(request: completion-request) -> result<tuple<stream<u8>, future<result<usage, service-error>>>, service-error>;
    /// The models this grant may use.
    models: async func() -> result<list<string>, service-error>;
}
```

`capability-kind` gains `inference`; `capability-provider` gains
`inference`. The capability's `scope.allow` is not checked by witmproxy:
it is the inference grant's scope **at the daemon**, type-checked there
against icanhaz's inference environment
(`call.args.request.model == "claude-haiku-4-5"`, `state.tokens < 50000`,
`state.day_tokens < 200000`), and admitted there on every call. There is
no mirror for it and so no revocation window.

### witmproxy's side

- At registration: `applications.request-for(plugin id,
  inference{models: []}, scope, reason)`. Consent at the daemon shows the
  plugin, the scope as sentences.
- Per plugin, a lazily opened `inference.open(token)` session over the
  platform client; reopened after a reconnect. Calls carry a deadline
  (`--plugins-inference-timeout-ms`, default 60 000; the plugin's own
  event timeout usually ends first).
- Errors: the daemon's `out of scope: <sentence>` is
  `capability(denied(sentence))`; a revoked or unknown grant is
  `capability(unavailable)`; a transport error or deadline is
  `unreachable`; a kind-2 frame or a provider error is `failed`.
- The daemon dying mid-call is an `unreachable` result; the plugin
  decides; the proxy carries on.

### The daemon's side: budgets that hold

Found by the annotate critique, fixed here because every budget stands on
it:

- **Reserve, then settle.** Admission happens before the charge, so N
  concurrent calls all pass a nearly spent `state.tokens < limit`. At
  admission the provider charges a reservation (`max-tokens` when given,
  else the provider's default ceiling, plus an estimate of the input) to
  `tokens` and `day_tokens`; when the usage frame arrives the charge is
  corrected to the real figure.
- **A dropped stream is charged.** If the caller goes away before the
  usage frame, it is charged the input estimate and the output generated
  until then (corrected by the host review, A4: keeping the whole
  reservation let a dropper pin the provider's day).
- **Lineage** (from `grants`): a narrowed grant shares its parent's
  budget; narrowing does not reset it.
- `state.day_tokens` is the provider-wide total for the day ("this key
  spends at most N today"); `state.tokens` is the grant's own. Both are
  documented as such in `inference.wit`.

### The HTTP client's trust

`reqwest` is built with `rustls-tls`: bundled webpki roots only, the
system store and `SSL_CERT_FILE` ignored. Behind a TLS-inspecting proxy
(this VM's; witmproxy itself for a user who runs both) every provider call
fails certificate verification. Fix: trust the platform's store and
`SSL_CERT_FILE` in addition to the bundled roots, and honour
`HTTPS_PROXY`. (Done in the `annotate` builder's pass, since its opt-in
real-model test is the first thing that needs it.)

## Alternatives

- **An `http-client` capability and let plugins call the provider.** The
  key would be the plugin's; the budget unenforceable; and outbound HTTP
  is the exfiltration channel `docs/next.md` defers on purpose.
- **Mirror the inference grant and admit locally.** The counters
  (`state.tokens`) live at the daemon, where the usage is known.
- **Expose icanhaz's frame stream as is.** A plugin would parse
  `[kind][len][payload]`; a text stream and a future for the ending is
  what the component model has for this (as `wasi:http` does bodies and
  trailers).

## Hostile parties

- **A hostile plugin** can spend up to its grant's budget and no more
  (reservation closes the concurrency hole, and since the host review's A3
  the clause counts the call's own reservation, so one large call cannot
  pass it either; `max-tokens` is clamped to the backend's `max_output`;
  counters persist and a paired re-request continues them); cannot name a model outside
  its scope; cannot learn the key (it never leaves the daemon); cannot
  hold the proxy (deadline; its event timeout).
- **A hostile local client / remote peer**: nothing new; the inference
  capability and its consent are as before.
- **A hostile model reply** reaches the plugin as text. What the plugin
  does with it is the plugin's.

## Proof

- a test plugin completes against `echo` through each mode's transport;
- a budget clause (`state.tokens < N`) denies past its limit as
  `capability(denied(…))`, including N concurrent calls that would each
  have passed alone;
- the daemon killed mid-call: `unreachable`, and the next request through
  the proxy is carried;
- the grant revoked at the daemon mid-stream: the stream ends and the
  future resolves `capability(unavailable)`;
- opt-in, real model: one completion with Haiku, usage in the ledger.

## Critique

(the code critique, when built)

## As built (daemon budgets)

In `host/src/inference.rs`, with a ledger in `host/src/providers.rs` and a
counter setter in `ezcap` (`Membrane::set_counter`) and the broker
(`GrantStore::set_counter`).

- **Reserve, then settle.** `admit_and_reserve` takes the grant store's
  lock once: it sets `state.day_tokens` to the provider's figure, admits,
  charges the reservation to `tokens` (the membrane carries it to every
  ancestor) and to the provider's day. Reservation: `max-tokens`, or
  `DEFAULT_MAX_TOKENS` (4,096) for `0`, plus the request's bytes over 3
  rounded up (system prompt, turns, tool calls, and tool definitions,
  which are input too). `Hold::settle` corrects both counters on the
  usage frame, before the frame is passed on.
- **The provider's day lives in memory.** `Providers` keeps
  `(provider, day) -> tokens`, loaded from the store's
  `budget:<provider>:<day>` row once per day (`load_day`, before the lock)
  and advanced by every reservation and settlement, each also written to
  the store as an increment. Admission cannot wait on the database under
  the lock, and the old read-then-admit (`sync_day_tokens`) let two grants
  pass on the same remaining day. A store that cannot be read refuses the
  call. `day_tokens` is *set* on the lineage, not charged: the old delta
  charge shifted each ancestor by the child's difference.
- **What stands.** (Superseded by the host review, A4 and A7, below: every
  ending without a usage figure is now charged the input estimate and the
  output generated so far.) As first built: a dropped caller, a revoked
  grant, a stream with no usage frame, a provider error after output kept
  the reservation as the charge; a provider error before any output
  refunded the output part.
- **Differs from the design.** A usage frame of zero tokens (the OpenAI
  path's stand-in when a server does not report usage) settles nothing:
  the reservation stands, where it used to charge zero. A request with
  `max-tokens` `0` is *sent* the 4,096 ceiling (Anthropic's own fallback
  was 1,024; OpenAI-compatible servers got none), so a dropped stream
  cannot run past its reservation unseen; and the clause binds
  `call.args.request.max_tokens` as 4,096 too, so `max_tokens <= N`
  cannot be passed with `0`.
- **Remote grants.** Unchanged: the issuer reserves and settles; the local
  proxy is admitted and charged the reported usage after the fact. Its
  local counters record that, and `day_tokens` there is the same sum, not
  a provider's day.
- **Tests** (`inference::tests`, `echo`, no network): concurrent calls past
  a budget each would pass alone; the counter is the real total after the
  usage frames (admission counted the in-flight reservations, but not, until
  A3, the call's own); the day budget across two grants; `max-tokens` 0 and the
  clause on it; the input estimate; a dropped stream, no usage, a zero
  usage, provider errors before and after output; a narrowed child
  reserving against its parent. Annotate's exact `state.tokens`
  assertions pass unchanged.

## Host review (token accounting)

The host's review found the reserve/settle mechanics sound and five
things in the accounting wrong. Each was fixed with a test that failed
first.

- **A3 (high): one call was not bounded by the budget.** `admit` ran
  before the reservation was charged, so at N-1 a call with any
  `max_tokens` or prompt was admitted. Now `admit_and_reserve` charges the
  reservation to the lineage's `tokens` and sets the day with it, then
  evaluates, and rolls both back on denial, under the one lock:
  `state.tokens < N` means "after this call's reservation, still under N"
  on every instance and for the day. `call.reservation` is not bound
  (`state.*` already includes it; a new call variable needs the generated
  environment to declare it). The annotate budget test now sizes its
  budget from recorded reservations; the remote test bounds `max_tokens`
  to fit its `state.tokens < 100`.
- **A4 (medium): the requester sized the reservation, and a drop kept
  it.** `max_tokens` is clamped to the backend's `max_output` (a new
  optional field of the backend declaration, default 16,384), and the
  clamped value is reserved, bound for the clause and sent. Every ending
  without a usage figure (drop, revocation, provider error, no or zero
  usage) settles to the input estimate plus generated output (bytes over
  3, at most the output reserved). Differs: the ceiling is per backend,
  not per model (TODO), and the estimate applies to all such endings, not
  only drops.
- **A5 (medium): counters were not persisted.** A durable grant row now
  carries its instance's own counters; restore puts them back on that
  instance only, under the restored lineage. Rows are written at
  settlement (for the charged grant and each persisted ancestor), one
  write per row per completion. A call in flight when the daemon stops
  is not counted.
- **A7 (low): thinking did not count as progress.** The Anthropic and
  OpenAI-compatible parsers count output no frame carries (thinking,
  reasoning fields, tool-call names and JSON as they stream) into a
  counter shared with the hold; no wire frame was added.
- **B4: a paired re-request got a fresh budget.** A remembered approval
  `(origin, want, canonical scope)` now has an account: a membrane
  instance no token names, under which every grant issued for the
  approval is minted (the first consented one included), so its counters
  are the approval's while the grants live and after. Accounts persist as
  `broker/account:<digest>` and are restored before grants. Differs:
  persisted in the grant store, not with the pairing; an account outlives
  a forgotten pairing (TODO).
- **Also.** The lineage-with-`day_tokens` case (children of a nearly
  spent day budget, narrowing denying nothing, a UTC day change) and 30
  parallel annotate calls under a small budget have tests. Proxy grants'
  `state.day_tokens` now means today's spend through this daemon's
  proxies to that peer (a `peer:<locator>` ledger entry beside the
  providers' days, reset daily), not a lifetime sum. The `unwrap()`s on
  the grant store's lock in `inference.rs` are `expect`s.


### Second round: a reservation is an upper bound (E1, E2)

The host's second review: "the mechanics are right but a reservation is
not an upper bound on spend". Both fixed test first.

- **E1: a reservation undercounted input.** It counted a third of the
  content, tool and system bytes; framing, roles and tool-call ids were
  not counted, and hostile text costs a token a byte (3,000 alternating
  one-byte turns reserved about 1k and were billed 10 to 15k). Now the
  input is reserved at a token a byte of every string sent (content,
  roles, system, tool names, descriptions, schemas, tool-call ids and
  arguments) plus framing: 16 a request, 8 a message, 32 a tool, 16 a
  tool call, 1,024 once when tools are offered. Those are at or above
  what the providers document (OpenAI 3 to 4 a message, Anthropic's
  tool-use prompt 264 to 530). A request of more than 1,024 messages or
  1 MiB of that text is refused before anything is reserved.
  `inference.wit` states the bound and what could still pass it (a
  provider billing more than a token a byte, or generating past the
  `max-tokens` it was sent). Ordinary prose now reserves three to four
  times its bill; settlement returns the rest. The earlier "bytes over 3,
  on the high side" in this note and in "As built" is no longer how input
  is reserved.
- **E2: an early ending was under-charged.** The provider task now
  reports the input and output tokens the provider gave so far (Anthropic's
  `message_start` input among them) beside the unseen output bytes, in
  one shared `Progress`. The relay watches its receiver and, when the
  caller goes, drops the provider's stream; the provider task watches its
  own and drops the HTTP request, so generation stops being read and paid
  for. An ending without a usage figure is charged, for input and output
  each, the most of the estimate and what was reported; the output
  estimate is now a token a byte of what was generated (at most the
  output reserved), not a third.
- **Tests** run against a stand-in Anthropic backend on loopback (a
  small HTTP server in the test): it bills the alternating-turns request
  a token a byte plus framing, reports 50,000 input at `message_start`
  and keeps thinking until its client goes, or fails after
  `message_start`.
