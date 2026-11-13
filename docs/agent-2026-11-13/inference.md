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
  usage frame, the reservation stands.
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
  (reservation closes the concurrency hole); cannot name a model outside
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
