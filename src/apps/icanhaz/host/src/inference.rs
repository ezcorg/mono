// SPDX-License-Identifier: AGPL-3.0-only
//! The **inference** capability — LLM completions through the host's configured
//! providers, served over wRPC. `complete(grant, request) -> stream<u8>` streams
//! text deltas and ends with a usage record; `models(grant)` lists what the
//! grant may use.
//!
//! Gated twice: the grant must be a live `inference` grant whose `models` list
//! admits the request's model, and the grant's `allow` clause must hold with
//! `call.args.request.model`, `call.args.request.max_tokens`, `caller.*`,
//! `state.tokens` (this grant's spend, and everything narrowed from it) and
//! `state.day_tokens` (today's spend through the chosen provider, across every
//! grant) bound.
//!
//! Budgets are **reserved, then settled**. A clause is evaluated before the
//! call runs, and the real figure is known only at the stream's usage frame;
//! charging only then would let N concurrent calls all pass a nearly spent
//! `state.tokens < limit`. So admission and a reservation happen under one
//! hold of the grant store's lock: the call's ceiling (`max-tokens`, else
//! [`DEFAULT_MAX_TOKENS`], plus an input estimate on the high side) is charged
//! to the grant's lineage and to the provider's day, the clause is evaluated
//! with that charge counted (so one call cannot reserve past the limit
//! either), and a refused call's charge is rolled back, all before the next
//! call is admitted. The usage frame corrects both to the real figure. A stream that
//! ends any other way (the caller gone, the grant revoked, a provider error
//! after output, no usage frame) keeps the reservation as its charge, so
//! dropping a stream never spends less than finishing it. The provider's day
//! total is written back to the store at both steps, so a budget clause holds
//! across restarts.
use std::sync::{Arc, Mutex};

use futures::StreamExt as _;
use tokio_stream::wrappers::UnboundedReceiverStream;
use wit_bindgen_wrpc::bytes::Bytes;

use crate::broker::{denied_text, AdmitCall, GrantStore};
use crate::providers::{Frame, Providers, Request};
use crate::raw::ClientRequest;
use crate::store::today;

pub(crate) mod bindings {
    wit_bindgen_wrpc::generate!({
        world: "inference-client",
        path: "../wit",
    });
}

/// The generated wRPC **client** stub for the inference capability.
pub use bindings::icanhaz::nocap::inference as client;

#[derive(Clone)]
pub struct InferenceProvider {
    store: Arc<Mutex<GrantStore>>,
    providers: Arc<Providers>,
    /// Other brokers, for grants that proxy a remote one.
    remotes: Option<crate::remote::Remotes>,
}

impl InferenceProvider {
    pub fn new(store: Arc<Mutex<GrantStore>>, providers: Arc<Providers>) -> Self {
        Self {
            store,
            providers,
            remotes: None,
        }
    }

    pub fn with_remotes(mut self, remotes: crate::remote::Remotes) -> Self {
        self.remotes = Some(remotes);
        self
    }

    /// Admit a completion on a local grant and reserve its budget, under one
    /// hold of the grant store's lock, so no other call is admitted on the
    /// budget this one is about to spend.
    ///
    /// The reservation is charged *first* and the clause evaluated after:
    /// `state.tokens < N` means "with this call's reservation, still under
    /// N", on every instance of the lineage (the membrane carries the charge
    /// to each ancestor and evaluates each one's clause against its own
    /// counters), and `state.day_tokens` likewise counts it on the
    /// provider's day. Evaluating before the charge let one call at N-1
    /// reserve any amount. A refused call is rolled back, so it leaves no
    /// charge. `state.day_tokens` is set, not charged, on the whole lineage:
    /// it is the provider's figure, not a sum of the lineage's use. The
    /// caller persists the day's change.
    fn admit_and_reserve(
        &self,
        token: &str,
        provider: &str,
        day: i64,
        call: AdmitCall,
        reservation: Reservation,
    ) -> Result<Hold, String> {
        let mut grants = self
            .store
            .lock()
            .expect("the grant store lock is not poisoned: no holder panics while holding it");
        let spent = self.providers.day_spent(provider, day);
        grants.charge(token, "tokens", reservation.total());
        grants.set_counter(
            token,
            "day_tokens",
            spent.saturating_add(reservation.total()),
        );
        if let Err(denied) = grants.admit(token, call) {
            grants.charge(token, "tokens", -reservation.total());
            grants.set_counter(token, "day_tokens", spent);
            return Err(format!("inference denied: {}", denied_text(&denied)));
        }
        self.providers
            .add_day_spent(provider, day, reservation.total());
        Ok(Hold {
            grants: self.store.clone(),
            providers: self.providers.clone(),
            token: token.to_string(),
            provider: provider.to_string(),
            day,
            reservation,
        })
    }

    /// Stream a completion from `provider` under `hold`; the stream ends with
    /// the grant.
    fn native_complete(
        &self,
        hold: Hold,
        provider: &crate::providers::ProviderConfig,
        req: Request,
    ) -> crate::session::ByteStream {
        self.relay(self.providers.complete(provider, req), hold)
    }

    /// Pass a provider's frames on as bytes, settling `hold` as they pass:
    /// the usage frame corrects the reservation to the real figure, and a
    /// provider error before any output gives back its output part (nothing
    /// was generated; the input may still have been read and billed, so its
    /// estimate stays). Leaving the loop any other way keeps the reservation
    /// whole: the caller went away (its next frame fails to send, and the
    /// provider's stream is dropped with the rest unread) or the stream ended
    /// with no usage frame.
    fn relay(
        &self,
        frames: impl futures::Stream<Item = Frame> + Send + 'static,
        hold: Hold,
    ) -> crate::session::ByteStream {
        let revocation = self
            .store
            .lock()
            .expect("the grant store lock is not poisoned: no holder panics while holding it")
            .revocation(&hold.token);
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Bytes>();
        tokio::spawn(async move {
            let mut frames = Box::pin(frames);
            let mut produced = false;
            while let Some(frame) = frames.next().await {
                match &frame {
                    Frame::Text(_) | Frame::ToolCall(_) => produced = true,
                    // Settled before it is passed on, so a caller that has
                    // read the usage frame sees the counters it reports.
                    Frame::Usage { .. } => hold.settle(frame.tokens()).await,
                    Frame::Error(_) if !produced => hold.refund_output().await,
                    Frame::Error(_) => {}
                }
                let done = matches!(frame, Frame::Usage { .. } | Frame::Error(_));
                if tx.send(frame.encode()).is_err() || done {
                    break;
                }
            }
        });
        crate::session::grant_scoped(Box::pin(UnboundedReceiverStream::new(rx)), revocation, ())
    }

    /// The raw completion and model listing (`icanhaz:nocap/providers`): for
    /// any live `inference` grant, or a component grant one was lent to. The
    /// token is resolved, the grant's model list and clauses applied
    /// (`call.args.request.model`, `call.args.request.max_tokens`, today's
    /// spend), and a grant held at another broker forwarded there.
    pub fn native_for_grants(&self) -> (crate::raw::NativeComplete, crate::raw::NativeModels) {
        let me = self.clone();
        let complete: crate::raw::NativeComplete = Arc::new(move |token, request| {
            let me = me.clone();
            Box::pin(async move {
                let (token, allowed) = {
                    let g = me.store.lock().unwrap();
                    let token = g.delegated_for(&token, "inference").ok_or_else(|| {
                        "inference denied: no inference grant for this call".to_string()
                    })?;
                    let allowed = g
                        .validate_inference(&token)
                        .map_err(|d| format!("inference denied: {d:?}"))?;
                    (token, allowed)
                };
                if !allowed.models.is_empty() && !allowed.models.contains(&request.model) {
                    return Err(format!(
                        "inference denied: this grant covers {}, not `{}`",
                        allowed.models.join(", "),
                        request.model
                    ));
                }
                // The clause sees the bound the call runs under: a `0` is
                // the ceiling, else `call.args.request.max_tokens <= 1000`
                // would pass a request that left the bound to the host.
                let admit = AdmitCall::new("complete")
                    .arg("request.model", request.model.clone())
                    .arg(
                        "request.max_tokens",
                        i64::from(effective_max_tokens(request.max_tokens)),
                    );
                let remote = me.store.lock().unwrap().remote_of(&token);
                if let Some(remote) = remote {
                    // The issuing daemon reserves and settles the budget;
                    // here only the proxy grant's own clause is admitted
                    // (see `complete_remote` for its counters).
                    me.store
                        .lock()
                        .unwrap()
                        .admit(&token, admit)
                        .map_err(|d| format!("inference denied: {}", denied_text(&d)))?;
                    return me.complete_remote(&token, remote, request).await;
                }
                let provider = me.providers.resolve(&request.model).ok_or_else(|| {
                    format!(
                        "inference: no configured provider serves `{}`",
                        request.model
                    )
                })?;
                // The provider's spend today is read from the store before
                // the lock is taken (once per day; then it is in memory), so
                // admission itself never waits on the database.
                let day = today();
                me.providers
                    .load_day(&provider.name, day)
                    .await
                    .map_err(|e| {
                        format!(
                            "inference: today's spend through `{}` cannot be read: {e:#}",
                            provider.name
                        )
                    })?;
                let reservation = Reservation::of(&request);
                let hold = me.admit_and_reserve(&token, &provider.name, day, admit, reservation)?;
                hold.persist(reservation.total()).await;
                // A request that leaves the bound to the provider is sent the
                // ceiling it was reserved at: a provider's own default may be
                // far larger, and a caller that drops the stream would then
                // spend past its reservation unseen.
                let mut request = request;
                request.max_tokens = effective_max_tokens(request.max_tokens);
                Ok(me.native_complete(hold, &provider, from_client_request(request)))
            })
        });
        let me = self.clone();
        let models: crate::raw::NativeModels = Arc::new(move |token| {
            let me = me.clone();
            Box::pin(async move {
                let (token, allowed) = {
                    let g = me.store.lock().unwrap();
                    let token = g.delegated_for(&token, "inference").ok_or_else(|| {
                        "inference denied: no inference grant for this call".to_string()
                    })?;
                    let allowed = g
                        .validate_inference(&token)
                        .map_err(|d| format!("inference denied: {d:?}"))?;
                    (token, allowed)
                };
                let remote = me.store.lock().unwrap().remote_of(&token);
                if let Some(remote) = remote {
                    return me.models_remote(remote).await;
                }
                Ok(me
                    .providers
                    .models()
                    .into_iter()
                    .filter(|(_, model)| {
                        allowed.models.is_empty() || allowed.models.contains(model)
                    })
                    .map(|(provider, model)| crate::raw::ModelInfo { provider, model })
                    .collect())
            })
        });
        (complete, models)
    }

    /// Forward a completion to the broker that holds the real grant. The
    /// remote enforces its scope; the frames come back as they are, and the
    /// usage frame is charged here too so local budget clauses see it.
    ///
    /// The issuing daemon is the one that accounts: it reserves at admission
    /// and settles on the usage frame, against the grant it issued and its
    /// own provider's day. Here nothing is reserved, so nothing is charged
    /// twice. On a proxy grant the local counters are only a record of what
    /// the issuer reported for calls through this proxy (and what was
    /// narrowed from it here): `state.tokens` is that sum, and
    /// `state.day_tokens` is the same sum, not any provider's total for the
    /// day (no local provider is involved). A clause narrowed onto a proxy
    /// here sees them after each usage frame, so concurrent calls through
    /// it are bounded by the issuer's reservation, not by that clause.
    async fn complete_remote(
        &self,
        grant: &str,
        remote: crate::broker::Remote,
        request: crate::raw::ClientRequest,
    ) -> Result<crate::session::ByteStream, String> {
        let Some(remotes) = &self.remotes else {
            return Err("inference: no peer transport for a remote grant".to_string());
        };
        let client = remotes
            .client(&remote.locator)
            .await
            .map_err(|e| format!("inference: {}: {e:#}", remote.locator))?;
        let session = client::open(&client, (), &remote.token)
            .await
            .map_err(|e| format!("inference: {}: {e:#}", remote.locator))??;
        let request = to_client(request);
        let (res, io) = client::Session::complete(&client, (), &session.as_borrow(), &request)
            .await
            .map_err(|e| format!("inference: {}: {e:#}", remote.locator))?;
        // The session served one completion; the frames come on their own stream.
        crate::remote::release(&client, AsRef::<Bytes>::as_ref(&session).clone()).await;
        if let Some(io) = io {
            tokio::spawn(async move {
                if let Err(err) = io.await {
                    tracing::debug!(?err, "remote inference io driver ended");
                }
            });
        }
        let upstream = res?;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Bytes>();
        let grants = self.store.clone();
        let token = grant.to_string();
        tokio::spawn(async move {
            let mut upstream = upstream;
            let mut decoder = FrameDecoder::default();
            while let Some(chunk) = upstream.next().await {
                for tokens in decoder.usage_in(&chunk) {
                    let mut g = grants.lock().unwrap();
                    g.charge(&token, "tokens", tokens);
                    g.charge(&token, "day_tokens", tokens);
                }
                if tx.send(chunk).is_err() {
                    break;
                }
            }
        });
        let revocation = self.store.lock().unwrap().revocation(grant);
        Ok(crate::session::grant_scoped(
            Box::pin(UnboundedReceiverStream::new(rx)),
            revocation,
            (),
        ))
    }

    /// The models a grant held at another broker may use, as that broker lists them.
    async fn models_remote(
        &self,
        remote: crate::broker::Remote,
    ) -> Result<Vec<crate::raw::ModelInfo>, String> {
        let Some(remotes) = &self.remotes else {
            return Err("inference: no peer transport for a remote grant".to_string());
        };
        let client = remotes
            .client(&remote.locator)
            .await
            .map_err(|e| format!("inference: {}: {e:#}", remote.locator))?;
        let session = client::open(&client, (), &remote.token)
            .await
            .map_err(|e| format!("inference: {}: {e:#}", remote.locator))??;
        let list = client::Session::models(&client, (), &session.as_borrow()).await;
        crate::remote::release(&client, AsRef::<Bytes>::as_ref(&session).clone()).await;
        let list = list.map_err(|e| format!("inference: {}: {e:#}", remote.locator))??;
        Ok(list
            .into_iter()
            .map(|m| crate::raw::ModelInfo {
                provider: m.provider,
                model: m.model,
            })
            .collect())
    }
}

// ==============================================================================
// Reservations
// ==============================================================================

/// The output a completion is reserved at, and bounded by, when its request
/// leaves `max-tokens` to the provider (`0`).
pub const DEFAULT_MAX_TOKENS: u32 = 4096;

/// The output bound a request is reserved at and sent with.
fn effective_max_tokens(requested: u32) -> u32 {
    if requested == 0 {
        DEFAULT_MAX_TOKENS
    } else {
        requested
    }
}

/// What a completion is charged at admission, before the provider says what
/// it really cost: the most it may generate, and an estimate of what it
/// sends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Reservation {
    /// The request's text in bytes over 3, rounded up. Tokenizers average
    /// around four bytes a token for English and fewer for code or other
    /// scripts; three is deliberately on the high side, since the error the
    /// settlement corrects should be a refund. Counted: the system prompt,
    /// every turn's content and tool calls, and the tools offered (their
    /// schemas are sent as input too). Roles and framing are not.
    input: i64,
    /// `max-tokens`, or [`DEFAULT_MAX_TOKENS`].
    output: i64,
}

impl Reservation {
    fn of(request: &ClientRequest) -> Self {
        let system = request.system.as_deref().map_or(0, str::len);
        let turns: usize = request
            .messages
            .iter()
            .map(|m| {
                m.content.len()
                    + m.tool_calls
                        .iter()
                        .map(|c| c.name.len() + c.arguments.len())
                        .sum::<usize>()
            })
            .sum();
        let tools: usize = request
            .tools
            .iter()
            .map(|t| t.name.len() + t.description.len() + t.parameters.len())
            .sum();
        let bytes = system + turns + tools;
        Self {
            input: i64::try_from(bytes.div_ceil(3)).unwrap_or(i64::MAX),
            output: i64::from(effective_max_tokens(request.max_tokens)),
        }
    }

    fn total(self) -> i64 {
        self.input.saturating_add(self.output)
    }
}

/// What `request` reserves at admission, for a test that sizes a budget by
/// it.
#[cfg(test)]
pub(crate) fn reservation_for(request: &ClientRequest) -> i64 {
    Reservation::of(request).total()
}

/// A completion's reservation, charged to its grant's lineage and its
/// provider's day, until the stream settles it.
struct Hold {
    grants: Arc<Mutex<GrantStore>>,
    providers: Arc<Providers>,
    /// The inference grant charged (a component's lent grant, resolved).
    token: String,
    provider: String,
    /// The day the reservation was made on: a completion running past
    /// midnight settles against the day it was charged to.
    day: i64,
    reservation: Reservation,
}

impl Hold {
    /// The usage frame: correct the reservation to the real figure, which
    /// may be less or more. A frame reporting no tokens at all is a provider
    /// that does not report usage (an OpenAI-compatible server without
    /// `stream_options`), not a free call: the reservation stands.
    async fn settle(&self, real: i64) {
        if real > 0 {
            self.adjust(real - self.reservation.total()).await;
        }
    }

    /// A provider error before any output: give back the output part.
    async fn refund_output(&self) {
        self.adjust(-self.reservation.output).await;
    }

    /// Charge `delta` (negative to give back) to the grant's lineage and the
    /// provider's day, then persist the day's change.
    async fn adjust(&self, delta: i64) {
        if delta == 0 {
            return;
        }
        {
            let mut grants = self
                .grants
                .lock()
                .expect("the grant store lock is not poisoned: no holder panics while holding it");
            grants.charge(&self.token, "tokens", delta);
            if let Some(spent) = self
                .providers
                .add_day_spent(&self.provider, self.day, delta)
            {
                grants.set_counter(&self.token, "day_tokens", spent);
            }
        }
        self.persist(delta).await;
    }

    /// Write a change of the provider's day to the store. A failure is
    /// logged and not retried: the figure in memory, which admission uses,
    /// already has it; only a restart the same day would read the store's
    /// figure short by it. (TODO: retry, or fold failed changes into the
    /// next write.)
    async fn persist(&self, delta: i64) {
        let Some(store) = self.providers.store() else {
            return;
        };
        if let Err(e) = Providers::add_day_tokens(store, &self.provider, self.day, delta).await {
            tracing::warn!(error = %e, provider = %self.provider, "could not persist token spend");
        }
    }
}

/// The raw-layer request as the wRPC client's type, for forwarding.
fn to_client(
    r: crate::raw::ClientRequest,
) -> bindings::icanhaz::nocap::inference::CompletionRequest {
    use bindings::icanhaz::nocap::inference as c;
    c::CompletionRequest {
        model: r.model,
        messages: r
            .messages
            .into_iter()
            .map(|m| c::Message {
                role: m.role,
                content: m.content,
                tool_calls: m
                    .tool_calls
                    .into_iter()
                    .map(|t| c::ToolCall {
                        id: t.id,
                        name: t.name,
                        arguments: t.arguments,
                    })
                    .collect(),
                tool_call_id: m.tool_call_id,
            })
            .collect(),
        tools: r
            .tools
            .into_iter()
            .map(|t| c::Tool {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
            })
            .collect(),
        max_tokens: r.max_tokens,
        temperature: r.temperature,
        system: r.system,
    }
}

/// The raw-layer request as a provider request.
fn from_client_request(r: crate::raw::ClientRequest) -> Request {
    Request {
        model: r.model,
        messages: r
            .messages
            .into_iter()
            .map(|m| crate::providers::Message {
                role: m.role,
                content: m.content,
                tool_calls: m
                    .tool_calls
                    .into_iter()
                    .map(|c| crate::providers::ToolCall {
                        id: c.id,
                        name: c.name,
                        arguments: c.arguments,
                    })
                    .collect(),
                tool_call_id: m.tool_call_id,
            })
            .collect(),
        tools: r
            .tools
            .into_iter()
            .map(|t| crate::providers::Tool {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
            })
            .collect(),
        max_tokens: r.max_tokens,
        temperature: r.temperature,
        system: r.system,
    }
}

/// Finds usage frames (`[1][len u32 BE][json]`) in a byte stream that may
/// split frames across chunks, and yields the tokens they report.
#[derive(Default)]
struct FrameDecoder {
    buf: Vec<u8>,
}

impl FrameDecoder {
    fn usage_in(&mut self, chunk: &[u8]) -> Vec<i64> {
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        loop {
            if self.buf.len() < 5 {
                break;
            }
            let kind = self.buf[0];
            let len =
                u32::from_be_bytes([self.buf[1], self.buf[2], self.buf[3], self.buf[4]]) as usize;
            if self.buf.len() < 5 + len {
                break;
            }
            if kind == 1 {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&self.buf[5..5 + len]) {
                    let n = v.get("input_tokens").and_then(|n| n.as_i64()).unwrap_or(0)
                        + v.get("output_tokens").and_then(|n| n.as_i64()).unwrap_or(0);
                    if n > 0 {
                        out.push(n);
                    }
                }
            }
            self.buf.drain(..5 + len);
        }
        out
    }
}

// ==============================================================================
// Tests: budgets that hold
// ==============================================================================

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::broker::{anonymous_principal, CapabilityKind, InferenceRequest};
    use crate::providers::{ProviderConfig, ProviderKind};
    use crate::raw::ClientMessage;

    /// `"hello there"`: 11 bytes, so an input estimate of 4.
    const HELLO: &str = "hello there";
    /// What `echo` reports for [`HELLO`]: two words in, two out.
    const HELLO_REAL: i64 = 4;
    /// [`HELLO`] reserved with `max-tokens` 10.
    const HELLO_RESERVED: i64 = 4 + 10;

    fn echo() -> Arc<Providers> {
        Arc::new(Providers::new(
            vec![ProviderConfig {
                name: "echo".to_string(),
                kind: ProviderKind::Echo,
                base_url: String::new(),
                api_key: String::new(),
                models: vec!["echo".to_string()],
            }],
            None,
        ))
    }

    fn inference_grant(grants: &Arc<Mutex<GrantStore>>, allow: &str) -> String {
        grants
            .lock()
            .unwrap()
            .issue_scoped(
                CapabilityKind::Inference(InferenceRequest { models: vec![] }),
                ezcap::Scope::allow(allow),
                "inference (echo)".to_string(),
                Duration::from_secs(300),
                anonymous_principal(),
            )
            .expect("the scope compiles")
    }

    fn request(text: &str, max_tokens: u32) -> ClientRequest {
        ClientRequest {
            model: "echo".to_string(),
            messages: vec![ClientMessage {
                role: "user".to_string(),
                content: text.to_string(),
                tool_calls: vec![],
                tool_call_id: None,
            }],
            tools: vec![],
            max_tokens,
            temperature: None,
            system: None,
        }
    }

    fn counter(grants: &Arc<Mutex<GrantStore>>, token: &str, name: &str) -> i64 {
        grants.lock().unwrap().counter(token, name).unwrap_or(0)
    }

    /// Read a completion to its end: by then its relay has settled.
    async fn drain(stream: crate::session::ByteStream) {
        tokio::time::timeout(Duration::from_secs(10), stream.collect::<Vec<_>>())
            .await
            .expect("the completion ends");
    }

    // These tests run on tokio's current-thread runtime (`#[tokio::test]`'s
    // default), where a spawned relay runs only once the test yields. With
    // no store, admission never yields, so completions started together are
    // all admitted, reserved and in flight before any of them settles: the
    // concurrent case, deterministically.

    /// Host review A3: a budget bounds one call's spend too. The clause is
    /// evaluated with the call's own reservation already counted, on every
    /// instance of the lineage and for the day, and a refused call leaves no
    /// charge behind.
    #[tokio::test]
    async fn a_clause_sees_the_calls_own_reservation() {
        let grants = GrantStore::shared();
        let providers = echo();
        let (complete, _) =
            InferenceProvider::new(grants.clone(), providers.clone()).native_for_grants();

        // 0 spent, but this one call would reserve 14: not under 10.
        let small = inference_grant(&grants, "state.tokens < 10");
        let refused = complete(small.clone(), request(HELLO, 10))
            .await
            .err()
            .expect("one call's reservation is over the budget");
        assert!(refused.contains("out of scope"), "{refused}");
        assert_eq!(counter(&grants, &small, "tokens"), 0, "rolled back");
        assert_eq!(counter(&grants, &small, "calls"), 0, "not admitted");

        // A huge `max-tokens` at a budget's edge is refused, not admitted.
        let edge = inference_grant(&grants, "state.tokens < 30");
        let held = complete(edge.clone(), request(HELLO, 10))
            .await
            .expect("14 < 30");
        let refused = complete(edge.clone(), request(HELLO, 100_000))
            .await
            .err()
            .expect("14 + 100,004 is over");
        assert!(refused.contains("out of scope"), "{refused}");
        assert_eq!(counter(&grants, &edge, "tokens"), HELLO_RESERVED);
        drain(held).await;

        // The day: the reservation is counted there too, and rolled back.
        let day = inference_grant(&grants, "state.day_tokens < 10");
        let before = providers.day_spent("echo", today());
        assert!(complete(day.clone(), request(HELLO, 10)).await.is_err());
        assert_eq!(providers.day_spent("echo", today()), before);

        // The lineage: a child with no clause of its own is refused by its
        // parent's, counting the child's reservation.
        let parent = inference_grant(&grants, "state.tokens < 18");
        let child = grants
            .lock()
            .unwrap()
            .narrow_grant(&parent, ezcap::Narrowing::allow("true"))
            .expect("narrowed");
        let first = complete(child.clone(), request(HELLO, 1))
            .await
            .expect("5 < 18");
        // 5 + 14 is not under 18.
        assert!(complete(child.clone(), request(HELLO, 10)).await.is_err());
        assert_eq!(counter(&grants, &parent, "tokens"), 5);
        drain(first).await;
    }

    /// A budget each call would pass alone: with every call in flight at
    /// once, only as many are admitted as their reservations fit, and after
    /// the usage frames the counters hold the real total.
    #[tokio::test]
    async fn concurrent_completions_are_admitted_only_as_far_as_their_reservations_go() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 43");
        let (complete, _) = InferenceProvider::new(grants.clone(), echo()).native_for_grants();

        let calls = (0..5).map(|_| complete(token.clone(), request(HELLO, 10)));
        let results = futures::future::join_all(calls).await;

        // With its own reservation counted, each sees 14, 28, 42 (under 43),
        // then 56.
        let (admitted, refused): (Vec<_>, Vec<_>) = results.into_iter().partition(Result::is_ok);
        assert_eq!(admitted.len(), 3);
        for refusal in refused {
            let sentence = refusal.err().expect("partitioned as refused");
            assert!(sentence.contains("out of scope"), "{sentence}");
        }
        assert_eq!(counter(&grants, &token, "tokens"), 3 * HELLO_RESERVED);

        for stream in admitted {
            drain(stream.expect("partitioned as admitted")).await;
        }
        assert_eq!(counter(&grants, &token, "tokens"), 3 * HELLO_REAL);
    }

    /// `state.day_tokens` is the provider's figure across grants: a call on
    /// one grant is reserved against a day budget another grant's calls
    /// already spent, and settles to the real total for both.
    #[tokio::test]
    async fn the_day_budget_is_the_providers_across_grants() {
        let grants = GrantStore::shared();
        let providers = echo();
        let first = inference_grant(&grants, "state.day_tokens < 20");
        let second = inference_grant(&grants, "state.day_tokens < 20");
        let (complete, _) =
            InferenceProvider::new(grants.clone(), providers.clone()).native_for_grants();

        let held = complete(first.clone(), request(HELLO, 10))
            .await
            .expect("the day is unspent");
        let refused = complete(second.clone(), request(HELLO, 10))
            .await
            .err()
            .expect("the first call's reservation is the day's too");
        assert!(refused.contains("out of scope"), "{refused}");

        drain(held).await;
        assert_eq!(providers.day_spent("echo", today()), HELLO_REAL);
        drain(
            complete(second.clone(), request(HELLO, 10))
                .await
                .expect("settled, the day has room"),
        )
        .await;
        assert_eq!(providers.day_spent("echo", today()), 2 * HELLO_REAL);
        assert_eq!(counter(&grants, &second, "day_tokens"), 2 * HELLO_REAL);
        assert_eq!(counter(&grants, &second, "tokens"), HELLO_REAL);
    }

    /// A request that leaves `max-tokens` to the provider is reserved at the
    /// default ceiling (and sent it).
    #[tokio::test]
    async fn max_tokens_zero_reserves_the_default_ceiling() {
        assert_eq!(
            Reservation::of(&request(HELLO, 0)),
            Reservation {
                input: 4,
                output: i64::from(DEFAULT_MAX_TOKENS)
            }
        );
        assert_eq!(effective_max_tokens(0), DEFAULT_MAX_TOKENS);
        assert_eq!(effective_max_tokens(7), 7);

        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");
        let (complete, _) = InferenceProvider::new(grants.clone(), echo()).native_for_grants();
        let stream = complete(token.clone(), request(HELLO, 0))
            .await
            .expect("admitted");
        assert_eq!(
            counter(&grants, &token, "tokens"),
            4 + i64::from(DEFAULT_MAX_TOKENS)
        );
        drain(stream).await;
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_REAL);

        // A clause bounding the output sees the ceiling, not the `0`.
        let bounded = inference_grant(&grants, "call.args.request.max_tokens <= 1000");
        let refused = complete(bounded.clone(), request(HELLO, 0))
            .await
            .err()
            .expect("0 is the 4,096 ceiling");
        assert!(refused.contains("out of scope"), "{refused}");
        drain(
            complete(bounded, request(HELLO, 1000))
                .await
                .expect("within the bound"),
        )
        .await;
    }

    /// The input estimate counts the system prompt, the turns' tool calls
    /// and the tools offered, and rounds up.
    #[test]
    fn the_input_estimate_counts_everything_sent_and_rounds_up() {
        let mut req = request("abcd", 1);
        assert_eq!(Reservation::of(&req).input, 2);
        req.system = Some("xy".to_string());
        assert_eq!(Reservation::of(&req).input, 2);
        req.messages[0].tool_calls.push(crate::raw::ClientToolCall {
            id: "call-1".to_string(),
            name: "abc".to_string(),
            arguments: "{}".to_string(),
        });
        req.tools.push(crate::raw::ClientTool {
            name: "abc".to_string(),
            description: "d".to_string(),
            parameters: "{}".to_string(),
        });
        // 4 + 2 + (3 + 2) + (3 + 1 + 2) = 17 bytes.
        assert_eq!(Reservation::of(&req).input, 6);
    }

    /// Admit and reserve [`HELLO`] on `token`, then relay frames the test
    /// sends itself: the provider's side under the test's control.
    async fn held(
        grants: &Arc<Mutex<GrantStore>>,
        token: &str,
    ) -> (
        tokio::sync::mpsc::UnboundedSender<Frame>,
        crate::session::ByteStream,
    ) {
        let me = InferenceProvider::new(grants.clone(), echo());
        let day = today();
        me.providers.load_day("echo", day).await.expect("no store");
        let hold = me
            .admit_and_reserve(
                token,
                "echo",
                day,
                AdmitCall::new("complete"),
                Reservation::of(&request(HELLO, 10)),
            )
            .expect("admitted");
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Frame>();
        let out = me.relay(UnboundedReceiverStream::new(rx), hold);
        (tx, out)
    }

    /// A caller that goes away before the usage frame is charged its whole
    /// reservation: the usage frame that follows is never read.
    #[tokio::test]
    async fn a_stream_dropped_before_its_usage_frame_keeps_the_reservation() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");
        let (frames, mut out) = held(&grants, &token).await;
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_RESERVED);

        frames.send(Frame::Text("hello ".to_string())).unwrap();
        out.next().await.expect("the first delta");
        drop(out);
        // The relay finds the caller gone at the next frame and stops
        // reading, dropping the provider's stream.
        let _ = frames.send(Frame::Text("there".to_string()));
        let _ = frames.send(Frame::Usage {
            input_tokens: 2,
            output_tokens: 2,
        });
        tokio::time::timeout(Duration::from_secs(10), frames.closed())
            .await
            .expect("the relay stops");
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_RESERVED);
    }

    /// A stream that ends with no usage frame, or with a usage frame that
    /// reports nothing, keeps the reservation too.
    #[tokio::test]
    async fn a_stream_with_no_usage_keeps_the_reservation() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");

        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::Text("hello".to_string())).unwrap();
        drop(frames);
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_RESERVED);

        let (frames, out) = held(&grants, &token).await;
        frames
            .send(Frame::Usage {
                input_tokens: 0,
                output_tokens: 0,
            })
            .unwrap();
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), 2 * HELLO_RESERVED);
    }

    /// A provider error before any output gives the output part back and
    /// keeps the input estimate; after output, the whole reservation stands.
    #[tokio::test]
    async fn a_provider_error_refunds_the_output_only_before_any_output() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");

        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::Error("HTTP 529".to_string())).unwrap();
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), 4);

        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::Text("hello".to_string())).unwrap();
        frames.send(Frame::Error("reset".to_string())).unwrap();
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), 4 + HELLO_RESERVED);
    }

    /// A narrowed child's calls are reserved against its parent's budget
    /// too: the parent's clause refuses once the lineage's reservations
    /// reach it, though the child's own counter is still under.
    #[tokio::test]
    async fn a_narrowed_childs_call_reserves_against_its_parent() {
        let grants = GrantStore::shared();
        let parent = inference_grant(&grants, "state.tokens < 43");
        let (complete, _) = InferenceProvider::new(grants.clone(), echo()).native_for_grants();
        let first = complete(parent.clone(), request(HELLO, 10))
            .await
            .expect("the parent's own call");
        let child = grants
            .lock()
            .unwrap()
            .narrow_grant(&parent, ezcap::Narrowing::allow("true"))
            .expect("narrowed");

        let second = complete(child.clone(), request(HELLO, 10))
            .await
            .expect("28 < 43 on the parent");
        let third = complete(child.clone(), request(HELLO, 10))
            .await
            .expect("42 < 43 on the parent");
        assert_eq!(counter(&grants, &parent, "tokens"), 3 * HELLO_RESERVED);
        assert_eq!(counter(&grants, &child, "tokens"), 2 * HELLO_RESERVED);
        let refused = complete(child.clone(), request(HELLO, 10))
            .await
            .err()
            .expect("the parent's 56 is over its budget, the child's 42 is not");
        assert!(refused.contains("out of scope"), "{refused}");

        for stream in [first, second, third] {
            drain(stream).await;
        }
        assert_eq!(counter(&grants, &parent, "tokens"), 3 * HELLO_REAL);
        assert_eq!(counter(&grants, &child, "tokens"), 2 * HELLO_REAL);
    }
}
