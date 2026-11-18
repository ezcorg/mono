# `inference`: icanhaz inference for witmproxy plugins

Status: built (daemon budgets; the plugin's side through witmproxy, 0.0.9).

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

### What a budget counts (m9 M4 C)

**A budget counts every token the provider processed for the call:
prompt tokens whether fresh, written to the cache or read from it, and
output tokens, thinking included.** One token is one token whatever it
cost: a budget is a bound on work, and the conservative reading of
"tokens"; dollars are the cost model's business (annotate.md). It
matters since the Anthropic backend marks the system prompt for the
provider's prompt cache (M4 B): with caching on, Anthropic's
`input_tokens` is only the prompt after the last cache breakpoint, and a
budget charged from it alone would count less than the model read
(`state.day_tokens < 500000` would admit several times the work).

| figure | Anthropic's `usage` | in the usage frame | charged |
|---|---|---|---|
| fresh input | `input_tokens` | part of `input_tokens` | yes |
| written to the cache | `cache_creation_input_tokens` | part of `input_tokens`, and `cache_write_tokens` | yes |
| read from the cache | `cache_read_input_tokens` | part of `input_tokens`, and `cache_read_tokens` | yes |
| output (thinking included) | `output_tokens` | `output_tokens` | yes |

So the usage frame's `input_tokens` is the whole prompt (what an
OpenAI-compatible backend's `prompt_tokens` already means: it includes
cached tokens), and `state.tokens` and `state.day_tokens` are charged
`input_tokens + output_tokens` as before. The two cache figures travel
beside it so the cost can be told afterwards, in the frame's JSON as
`cache_write_tokens` and `cache_read_tokens`, present only when not zero
(every decoder of that payload reads the keys it knows: annotate-core's
`frames.rs`, witmproxy's `usage_of`, the web client, the remote path's
`FrameDecoder`). The daemon logs one debug line a settled call
(`icanhaz_host::inference`): provider, model, fresh input, cache
written, cache read, output, the tokens charged. A stream dropped before
its usage frame is charged at least the whole prompt Anthropic reported
at `message_start`, cached parts included. The reservation is
unchanged: it bounds the whole prompt, cached or not. The `echo`
backend and OpenAI-compatible backends report no cache figures and
count as before.

**A call the provider refused for its own or the operator's reasons is
charged nothing** (M4 D, narrowed by the host's review m102 H1). When a
backend's answer is a status but success and no byte of a stream was
read, the backend says so to the hold (`Progress::refused`, set where
each backend checks the status, not read from the error's words), and
one function decides (`providers::refusal_is_free`):

| status | charged | whose doing |
|---|---|---|
| 429, 529 | nothing | the provider's rate limit, its overload |
| every 5xx | nothing | the provider's outage |
| 401, 403 | nothing | the operator's key or account |
| a redirect (3xx), refused | nothing | the operator's `base_url` |
| every other 4xx (400, 404, 407, 408, 413, 422, …) | the estimate, as before | the request's: an empty message list, a bad tool schema, a body too large |

A refund is the whole reservation: `state.tokens` and `state.day_tokens`
do not move; the debug line says "refused by the provider (HTTP 429):
nothing charged", or that the request's refusal was charged. Everything
else that ends without a usage frame is charged the estimate (a
connection that failed after the request was sent, a stream cut
mid-way, a caller that left, a stream with no usage): the provider may
have billed it. What a token budget does not bound, then: a flood of
calls the provider refuses for rate, or for a bad key, is free in
tokens. Each is still a call: `state.calls` counts every admitted call,
refused or answered, and a clause over it (`state.calls < 1000`) bounds
them; a request the provider calls bad is charged, so a loop of them
runs a token budget out.

**A rate limit is waited out, twice at most** (M4 E). A 429 (rate
limited) or 529 (overloaded) before any output means "again in a
moment", so both backends (`providers::send`) send the same request
again, at most twice: after the `retry-after` header's seconds when it
is a number, at most 3 s, else 0.5 s then 1.5 s, each with up to half
again of jitter (at most 9 s of waits: 3 s and half again, twice; the
annotate component and ytfilter have their own deadlines above it). No
retry for any other status, none once a byte of the stream was read,
and none for a caller that has gone: the wait ends with it, and the
flag that says "refused so far" is cleared before the caller is looked
at again, so a relay that settles after that charges the estimate for
the request sent. A call refused in the end is charged as the table
above says; one that answers is charged its usage, once.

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
- **A hostile plugin, through witmproxy** (verified by the plugin's side,
  "As built (the plugin's side)" below): it cannot name another plugin's
  session, token or subject. Its resource is built by the registry for
  that installed plugin alone, from the token the mirror holds for its
  subject (`Mirror::served_token`), over that subject's sessions; nothing
  the plugin passes names any of them, and the token never crosses into the
  guest (`mirror_tests::a_served_grant_is_handed_only_to_the_plugin_it_is_held_for`).
  An inference grant asked for only to be lent to its annotator is held
  for it and never handed out as a model
  (`a_served_grant_nothing_proposes_is_held_and_not_handed_out`, and the
  annotate test through the proxy). It cannot hold the proxy: every call
  to the daemon, a whole streamed completion included, is bounded by
  `--plugins-inference-timeout-ms`, and its event timeout ends the wait
  first; a background annotation is bounded by the same deadline, and at
  most four run per plugin. It cannot spend past its grant: the daemon
  admits every call, concurrent ones included (the test through the
  proxy: five calls at once under `state.tokens < 2000`, three admitted,
  two refused with the gate's sentence). It cannot offer the model tools:
  the request it can build has none.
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

## As built (the plugin's side)

In `witmproxy:plugin@0.0.9` (`src/apps/witmproxy/wit/world.wit`), the
resources in `src/apps/witmproxy/src/wasm/served.rs`, the registration in
`plugins/icanhaz.rs` (`decide`), the record of what is held in
`plugins/mirror.rs`, the wRPC stubs in `icanhaz-client`
(`icanhaz_client::inference`, `::annotate`, both newly generated there).

- **The WIT** is as designed, plus a doc comment on `inference-client`
  naming the environment `allow` is written in. `capability-kind.inference`
  is appended (existing discriminants keep their values).
- **Daemon-served, not mirrored.** `inference` and `annotator` have no
  membrane in witmproxy (`build.rs` generates none; `grants::tag_of` is
  `None` for them; `grants::served_by_daemon` says so). Registration
  compiles nothing for them; the daemon type-checks the scope at
  `request-for`. The mirror records the grant (`Enforced::Served`) when an
  installed plugin of that subject proposes the kind, and hands out its
  token (`served_token`) until it is revoked or lapses; the lease does not
  apply (the daemon admits every call). The annotator is no longer one of
  witmproxy's declared `provided` kinds, and a `provided` annotator grant
  left from 0.0.8 is not recognised (it enforces nothing; a reinstall asks
  anew).
- **Registration.** `request-for(subject, inference{models: []}, {when:
  true, allow: <manifest allow>}, reason)`. The annotator is decided last:
  `component{provides: "icanhaz:annotate/annotate@0.1.0", provider: none,
  delegated: [<inference token>]}` with `allow: true`. When the plugin
  also asks for `inference`, its own grant is lent, and the annotator's
  `allow` must be `true` (that grant's scope is the budget; another clause
  would mean nothing, so the annotator is refused with a warning). When it
  does not, an inference grant is asked for on its behalf **with the
  annotator capability's `allow` as its scope** (that is how the manifest
  expresses the annotator's budget), held for the plugin, listed and
  revocable at the tray, and never handed to the plugin as a model. A held
  annotator is kept on a reinstall only while it is lent the inference
  grant held now (`Mirror::delegated_of`); a re-asked inference grant
  re-asks the annotator. `request-for`'s reuse, narrowing and
  release-after-approval rules (F1, F5) apply to both.
- **Off.** Neither is granted (`consent_for`), and the provider returns
  `none`.
- **Sessions.** Per plugin subject a `Served` (owned by the registry,
  dropped and its sessions released when the plugin is removed): one
  `inference.open(token)` and one `annotate.open(token)` session, opened
  on first use, reopened when the token changed, when the client's socket
  count moved (a reconnect; a session lives on the socket that opened it)
  or after a call failed in transport. A replaced session is released at
  the daemon (`icanhaz-client`'s new `release_handle`, the
  `icanhaz:nocap/resources.drop` op), best effort.
- **Deadline.** `--plugins-inference-timeout-ms` (both config structs,
  default 60,000) bounds the open, the call, and the whole stream, through
  `Client::call` and a deadline on the relay.
- **The stream.** A relay task decodes the frames: kind 0 to a bounded
  channel (64 deltas), kind 1 resolves the usage, kind 2 is `failed`, kind
  3 (a tool call; none are offered) is ignored. A frame claiming more than
  1 MiB is `failed`. `complete` collects the text (at most 4 MiB);
  `stream` hands the channel to the guest as a `stream<u8>` through the
  producer content bodies use, and the ending as a `future`. The caller
  going away (the guest dropping the stream, or its call cancelled) is
  watched for itself and drops the daemon's stream, which ends the
  provider's request there.
- **Errors, by origin, then by the gate's tagged words** (as corrected by
  the fix round, item 5, below). No answer: `unreachable`. Kind 2:
  `failed`. An `Err` from `open`, `complete` or `models` is the gate's only
  with its tag (`inference denied: `): `out of scope: <s>` and a model the
  grant does not cover are `capability(denied(…))`, exactly `Revoked`,
  `NotAuthorized`, `not authorized` and `no inference grant for this call`
  are `capability(unavailable)`; every other string is `failed`.
- **Differs: a stream ended by revocation.** The daemon ends a revoked
  grant's stream at once with no ending frame (`take_until`), so the end
  alone does not say why. A stream that ends with neither its usage nor an
  error frame is followed by `applications.held()`: a token the daemon no
  longer holds was revoked (`capability(unavailable)`); one it holds, or
  no answer, is `unreachable`. One control call, on that path only.
- **Consent** (as built first: an owned daemon's `auto` refused
  `inference` and component grants; the maintainer decided otherwise, m70:
  see "Owned daemons: the install is the consent" below).
- **Tests** (`plugins/inference_tests.rs`, a child module of
  `modes_tests`, in every mode: `child`, `ws://`, `embedded`, `iroh:`).
  The daemon is configured as its operator would (a `configuration` grant
  over its Unix socket, `configuration-editor.set`; for `embedded` the
  tray's in-process registry) with `echo` and a stand-in Anthropic backend
  on loopback that holds a completion open until released. Through the
  proxy: a completion and a stream against `echo`; five concurrent calls
  under `state.tokens < 2000` that would each pass alone, three admitted
  and two `denied(…)`; calls spent past the limit `denied(…)`; the grant
  revoked at the daemon mid-stream (the stream ends where it was, the
  future is `unavailable`, the provider then hands out `none`); the daemon
  stopped mid-call (`unreachable`, and the next request through the proxy
  answered in a few milliseconds). `off` grants neither. The relay's frame
  handling, the deadline and the error classification have unit tests in
  `served.rs`. The opt-in real-model test,
  `a_real_model_through_the_proxy`, runs only with
  `ICANHAZ_REAL_MODEL_TESTS=1` (a child daemon whose Anthropic backend
  comes from the environment, `claude-haiku-5-5`, the grant scoped
  `state.day_tokens < 200000 && state.tokens < 30000`).
- **An embedded daemon stopped mid-stream** leaves the stream open (the
  tasks writing it outlive the daemon task): the call ends at the
  deadline, as `unreachable`. Recorded in SESSION.md.

## Code critique

A fresh reviewer read `73cae156`. Eight findings, each fixed in the fix
round (branch `inference-fix`) with a test; for 1 to 4 the test was written
first and failed.

| # | Finding | What changed |
| --- | --- | --- |
| 1 | An upgrade could make the annotator's lent inference grant the plugin's own model, without asking, and keep it when the human refused. | The mirror records which inference grants were asked for as a plugin's model (`own_models`, saved with the copy); any other is lent, never handed out as a model. `decide` keeps a daemon-served grant across an upgrade only for a purpose the installed version asked it for, with the new proposal contained, narrowed at the daemon (`restrict`) or asked again; a refusal of a daemon-served kind is ungranted. The lent grant the annotator no longer spends is released. Tests: `an_upgrade_asks_for_its_own_model_even_when_the_lent_grant_fits`, `a_refused_model_leaves_the_upgrade_without_one`. |
| 2 | The in-flight table and the batch's dedup were keyed by subject only. | Keyed as the store keys: canonical subject and content digest (`annotate_core::prepare`). Test: one URL, two titles, two answers. |
| 3 | A plugin that never read its stream blocked the relay for ever; the daemon kept generating. | The delta is handed over under the call's deadline; the plugin dropping the stream, the deadline or the plugin closing ends the relay, which drops the daemon's stream. Tests: a reader that never reads (`unreachable`, and the backend's request dropped), one that drops the stream. |
| 4 | Deadlines stacked: the session lock had none and each open a fresh one; annotate spent up to two before `wait-ms`. | One `until` per call covers the lock, the open and the call; the stored lookup is bounded by `wait-ms` plus `STORED_ALLOWANCE` (2 s). Test: a `SIGSTOP`ped child, three queued calls each within one deadline, `wait-ms 200` within 2.2 s plus slack. |
| 5 | Error mapping read text, and wrongly: any tagged refusal was `unavailable`, any `open` error too, an untagged `out of scope` was the gate's, a remote peer's error passed verbatim. | `classify`: the tag required; an explicit list is `unavailable`; the rest `failed`. The daemon now says a remote peer's refusal as the peer's (`inference: <peer> refused: …`). Unit test over every string the daemon produces. |
| 6 | Removal and replacement left sessions and tasks; `forget` did not release. | A cancellation token per plugin's `Served`: `session()` refuses after it, tasks and streams end on it; `close` on removal and when another publisher's plugin replaces the id; `forget` releases on the socket still open. Test: removal mid-task ends the work, the daemon holds no session, its model call is dropped. |
| 7 | The stream's transport task had no deadline. | Bounded by the call's `until`, aborted when the relay ends. |
| 8 | Inputs were not capped before sending. | Annotate: `annotate_core::check_limits`; inference: 1,024 messages, 1 MiB of text; `failed` with the reason. |

## After the review

- **WIT** (0.0.9, not yet published): `annotation-status` gains
  `unavailable`, so a revocation met by background work reads as on the
  synchronous path.
- **Tests added or made strict**: the overlap is forced (the first call's
  model call is held at the stand-in until both calls wait on the one
  task, `Served::waiting_at_least`); the four-task cap (five calls at
  once, `min(answered, 4)` tasks: the daemon answers some lookups too
  slowly with work held at the model, SESSION.md); the same item twice
  in a call; a model the scope rules out is `denied(…)`, exactly, and one
  no backend serves `failed` with the daemon's sentence; the default `auto`
  consent under `child` and `embedded` hands out `none` for both; two
  plugins (the test component and a twin under another id) start their own
  work; the 10 s poll is a wait on the plugin's work going idle. The stop
  mid-call test needs no deadline for `child`, `ws://` and `iroh:` (the
  stream ends with the daemon); an embedded daemon's stream still only ends
  at the deadline (SESSION.md).
- **Differs.** The daemon does not stop a component call whose caller reset
  its stream until the call next writes: a generating model is stopped (the
  tests use one that keeps generating), a thinking one is not until it
  writes. A removed plugin's sessions are released by the daemon with its
  grants (`release-subject` drops the chain), so witmproxy's own release
  reads `false` there. Both in SESSION.md.
- **Small.** `CapabilityProvider::build` takes a `ProviderOf`;
  `annotate_tasks_started` is test-only. The commit message of `73cae156`
  said errors were mapped "by where the error came from, never by its
  text": they are mapped by origin first, then by the gate's tagged words
  (above), which is a reading of text, held to an exact list.

## Host review (the plugin's side)

The host reviewed `73cae156`, `2fbd9d00` and the tray (`b556d621`):
sound on tokens, keys, budgets, admission and classification; ten
findings, one commit each on `served-fix`, a test first for each fix
(it failed before the fix, except as noted).

1. **Concurrent calls.** Per plugin at most `MAX_CALLS` (8) inference
   calls and 8 synchronous annotate calls at once; past it a call is
   refused at once, `failed("busy: …")`, not queued. Every plugin's calls
   together hold at most `MAX_SERVED_STREAMS` (512) of the daemon's 1,024
   streams per socket, so the grant feed, the settings polls and the
   releases always have the other half: headroom rather than a
   connection of the feed's own, because the feed must ride the session it
   follows (`applications.*` binds per socket, and a new socket is what
   makes it reconcile). Test: twelve calls from one plugin, eight reach
   the model, four are refused; the twin plugin is answered and a
   revocation reaches the mirror within a second meanwhile.
2. **Annotator refusals.** A failed annotate invocation is asked about:
   the mirror, then `held()`. A grant (or the inference grant lent to
   it) that is not held is `capability(unavailable)`; one still held was
   refused for another reason, which the daemon's answer does not name,
   so it is `failed`; only no answer is `unreachable` (and only then is
   the session forgotten). Telling a clause's refusal apart needs the
   router to answer the call with the function's own error
   (`error.denied(sentence)`) instead of failing the invocation. The
   mirror hands an annotator out only while every grant lent to it is
   held. Tests: a resource held past the annotate grant's revocation
   reads `unavailable`; revoking only the lent grant makes the provider
   return `none`.
3. **A deadline releasing a shared session.** A session is shared by the
   slot and every call on it; the slot letting go marks it stale, and it
   is released when the last call ends. A deadline no longer forgets the
   session at all; only a transport failure does. Test: a call past its
   deadline beside another in flight on the same session; the second
   completes and no second session is opened.
4. **The deadline exceeded after a stream.** `why_ended` and `forget`
   run under the call's `until`. Unit test against a daemon that never
   answers.
5. **Host details and tokens.** A plugin is told fixed sentences
   (`icanhaz is unreachable`, `… did not answer within the deadline`);
   the detail goes to the host's log at debug. Tokens are logged by
   `mirror::fingerprint` (the first 16 hex of their SHA-256). Tests: every
   log macro naming a token in `mirror.rs`, `icanhaz.rs`, `registry.rs`
   and `served.rs` passes it through `fingerprint` (a capturing
   subscriber, the first test, failed first as asked, but is not reliable
   beside the suite's parallel tests, `tracing`'s callsite interest being
   process-wide); a plugin's `unreachable` names no address or socket.
6. **Documentation.** `annotate.md` ("Hostile parties") and the README:
   the annotator is a budget-bounded model through `reason`, content can
   steer its own stored labels, `shared-store` serves one sharer's steered
   answer to every other; `reason` is untrusted text.
7. **Budgets between plugins.** Two plugins with `state.tokens < 1000`
   each; the one spends out and is denied, the twin is not; the daemon's
   counters show every call charged to the caller's own grant. No fix
   (nothing was wrong); the test would fail on a shared token by its
   `assert_ne!` and the counters.
8. **What a hostile daemon can make witmproxy hold.** The text backlog
   is bounded in bytes (256 KiB) as well as deltas; a delta past 64 KiB,
   or a chunk past one frame's worth, is `failed` before it is kept; each
   field of an outcome handed to a plugin is cut (subjects 2 KiB, names
   256 bytes, reason and detail 1 KiB, 16 labels, 16 extensions), and
   `models()` to 256 names. `held()` is not handed to a plugin and is
   left to the transport's bound. The tests for this item were written
   with the fix (the new channel type was needed for them to compile).
9. **Kind paths in the tray.** `valid_kind_path` takes the subject's
   character set, `[A-Za-z0-9@/_.:+-]` (all a WIT path needs), and the
   Grants tab renders the kind in `<bdi>`.
10. **Conventions.** `.context()` on the `?`s named (the client's
   `release_handle`, `decide_annotator`'s, and `served.rs`'s resource,
   stream, future and both drops); the tray's commands `expect` their
   locks: sixteen `unwrap()`s outside tests, not four, all of them.

## Owned daemons: the install is the consent (m70, m71)

The maintainer's decision: witmproxy has no consent UI and will not get
one. A standalone icanhaz (the tray, `connect`, iroh) prompts as before. In
an owned mode (`child`, `embedded`) the install is the consent: whoever can
run `witm plugin add`, reach the admin API with its credential, or write
`--plugin-dir` may add a plugin with whatever its manifest asks.

- **What an owned daemon approves.** `Consent::AutoApproveFor(owner)`
  (`auto-for:witmproxy`) now approves, besides what it approved before (a
  foreign want, `owner`'s own `provided` kinds), the native kinds a plugin
  manifest can lead to, `inference` and a `component` grant on the shipped
  annotate interface (no provider or source named), and only when asked by
  `owner`'s `applications.request-for` on a session that proved `owner`'s
  key: `decide` is told the proved asker (`ForApplication.app`), not a
  name. The scope is the manifest's, enforced at the daemon as for any
  grant; the lent grant keeps the plugin's `state.*` clause. Every other
  native kind (process, filesystem, terminal, sockets, configuration, any
  other component) stays refused, the owner included: no manifest can ask
  for one. Broker test:
  `an_owned_daemon_approves_what_its_owners_plugins_can_ask_and_nothing_else`.
- **No key, no model.** Spending is gated by a provider the operator
  configured. An owned daemon reads provider variables from witm's
  environment (`ICANHAZ_ANTHROPIC_API_KEY`, `…_MODELS`, `…_BASE_URL`,
  `ICANHAZ_OPENAI_*`): the child gets them by name (`allowed_in_child`
  already let them through; the daemon passes its environment to what its
  capabilities spawn, but an owned daemon grants no process), the embedded
  daemon reads them in-process. Test:
  `an_owned_daemon_with_no_provider_spends_nothing` (the call fails at once).
- **The operator configures a child** (the operator's decision, m70 b, from
  the locality rule of access round 3): under `auto-for`, a
  `configuration` request (read or write, any of the daemon's own
  declarations) on the operator's connection, the daemon's own `0600` Unix
  socket from its own uid (`ReqCtx::is_operator`, which `serve::Locality`
  sets at accept), is approved: `decide` is told "the operator's
  connection" as it is told the proved asker. So `icanhaz capability
  configure annotate default policy=… --daemon unix:<dir>/icanhazd.sock`
  sets the rubric, and `capability configure inference …` a backend and
  its key (kept in the daemon's store). Refused: an application session
  (witmproxy's included, even on that socket: a plugin host is not the
  operator), a loopback `ws://` caller, an iroh peer (tested in
  `an_owned_daemon_lets_its_operator_configure_and_nobody_else`). End to end:
  `the_operator_configures_an_owned_child_with_the_command_line` (failed
  first against the previous daemon: "obtain a configuration grant").
  Embedded has no socket: its rubric is the default; next.md has rubric
  values through witm's configuration as a later convenience.
- **`witm plugin add`** (and an upgrade) prints one line per capability
  after it installs: granted, refused or not asked, with the canonical
  scope; the admin API's answer carries the same lines.
- **`--plugin-dir`** is full authorisation (m71): a load or an update
  from it goes through the same `consent_for` as `witm plugin add` of that
  file, so under an owned daemon it is granted what its manifest asks,
  wider requests and `inference` included; nothing on the directory's path
  holds a wider request back (a sidecar can only narrow). Every update is
  logged (`decisions::update_line`); the directory's safety is checked at
  start, and `--plugin-dir-restrict` fixes it where witmproxy owns it
  (`cli/plugin_dir.rs`). G3 (a refused capability stays refused across a
  restart) is unchanged: it is about plugins loaded from witmproxy's
  database, which ask nothing; a directory load asks again, which under a
  standalone daemon is the human asked again by an explicit act (the file
  is there), and under an owned daemon is approved (there is no human to
  have refused).
- **Tests moved off `test-yes`**: all of `inference_tests.rs` and
  `ytfilter_tests.rs` run the default consent (the embedded ones
  configured in-process, the child ones by the operator on its socket).
  `test-yes` remains in `provided_tests.rs` only, whose second client is
  an outside requester that needs a yes. New: `an_owned_child_grants_a_plugins_model_and_annotator`,
  `an_owned_embedded_daemon_grants_a_plugins_model_and_annotator`.

### Hostile parties, under the decision

- **A hostile local process.** Of another uid it cannot reach the child's
  `0600` socket, and on loopback (`--plugins-icanhaz-bind`) it is "a local
  program": every native kind, `configuration` included, is refused
  (tested). Of the same uid it can configure the daemon (its backends and
  key, the rubric) through the socket, as the operator: nothing it could
  not already do, since it can read the daemon's store and witm's files
  anyway. It still cannot ask for `inference` or a component (not the
  owner's proved `request-for`).
- **A hostile plugin** gets what its manifest asks, a model and an
  annotator under the manifest's own budget, with no human to narrow it:
  the operator's act of installing is the consent, and `witm plugin add`
  says what was granted. It still cannot spend past that budget, reach
  another plugin's grants, or ask for any other native kind.
- **Whoever can write the plugin directory** can install and update
  plugins with whatever they ask, `inference` included, with no prompt:
  stated, logged on every update, and warned about at start when the
  directory is writable by anyone but witmproxy's user (tested).

## Found by the live run: the day's spend was not persisted

The lead's live run (the YouTube plugin, an owned child, a real model)
logged "could not persist token spend … database is locked" at every
settle. What was wrong: `Store::state_add`, which writes the provider's
day (`budget:<provider>:<day>`), read the counter in a deferred
transaction and then wrote it. At a settle the grant's lineage counters
are written on another connection at the same moment (the persistence
writer, since host review A5), and a deferred SQLite transaction that has
read cannot take the write lock once another connection has committed: it
fails at once, the busy timeout not consulted. Reproduced by
`store::tests::a_counter_add_racing_other_writers_always_lands` (two runs
in three before the fix). Fixed first by `BEGIN IMMEDIATE`, which made
the tray's revoke miss its five seconds in the annotate tests (two runs
in ten of the four together, none on the base): an admission's
`state_add` took the lock at `BEGIN` and its future, an annotate
component's inference call, was not polled again for over five seconds,
so every other write of the daemon waited out the busy timeout behind it
(traced). Fixed instead by one `INSERT … ON CONFLICT DO UPDATE … RETURNING`
with the arithmetic in SQL: no transaction, so no lock is held across the
caller's await. The same read-then-write shape was in witmproxy's
`WitmPlugin::insert_tx` (it read the stored limits, then replaced the
row) against the mirror's saves, now one `INSERT OR REPLACE` reading the
limits in a subquery: the `database is locked`
flakes at `register_plugin` (`mirror_tests::a_plugin_written_beside_the_mirrors_saves_is_never_locked_out`,
155 of 160 writes refused before the fix). The other transactions open
with a write and were safe (annotate's owned state among them, tested).

Since when: `state_add` has read before it wrote since the store's first
version (2026-10-23), but nothing wrote beside it at a settle until A5
persisted the grant's counters there (`1927fdca`, 2026-11-14 05:02); from
then on the settle's day write lost whenever the two met, which in an
owned daemon (two connections, both writes at once) was every time.

What a restart could do before the fix: admission's write of the
reservation went through (nothing writes beside it), and the settle's
correction, a refund of what was reserved and not spent, was lost. So the
stored day was the sum of the reservations, several times the real
spend: after a restart `state.day_tokens` started high, and a day budget
ran out early (fail closed). It never started low, since a reservation is
an upper bound on what a call is charged. The grant's own `state.tokens`
was written correctly throughout.
