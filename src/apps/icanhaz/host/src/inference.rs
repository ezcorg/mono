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
//! call is admitted. `max-tokens` is clamped to the backend's `max_output`,
//! so a requester cannot size its own reservation without bound. The usage
//! frame corrects both counters to the real figure. A stream that ends any
//! other way (the caller gone, the grant revoked, a provider error, no usage
//! frame) is charged its input estimate and the output generated until
//! then: near what the provider billed, rather than a reservation nothing
//! was spent on. The provider's day total is written back to the store at
//! both steps, so `state.day_tokens` holds across restarts; a grant's own
//! counters are written with the grant at settlement when the grant
//! persists (`GrantStore::persist_counters`), so its `state.tokens` does
//! too. A daemon stopped mid-call loses that call's charge.
use std::sync::{Arc, Mutex};

use futures::StreamExt as _;
use tokio_stream::wrappers::UnboundedReceiverStream;
use wit_bindgen_wrpc::bytes::Bytes;

use crate::broker::{denied_text, AdmitCall, GrantStore};
use crate::providers::{Frame, Providers, Request, DEFAULT_MAX_OUTPUT};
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
        let unseen = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let frames = self.providers.complete(provider, req, unseen.clone());
        self.relay(frames, unseen, hold)
    }

    /// Pass a provider's frames on as bytes, settling `hold` exactly once:
    /// a usage frame with a real figure corrects the reservation to it;
    /// every other ending (a provider error, a usage frame reporting
    /// nothing, the caller gone, the stream ended with no usage frame) is
    /// charged the input estimate and the output generated so far
    /// ([`Hold::settle_estimate`]). The caller going away is seen at the next
    /// frame, which fails to send; the provider's stream is then dropped with
    /// the rest unread, and that frame, generated and billed all the same,
    /// is counted.
    ///
    /// What was generated is the text relayed plus `unseen`, which the
    /// provider advances for output no frame carries (thinking, a tool
    /// call's JSON as it streams; see `Providers::complete`). A tool-call
    /// frame is not counted again: its bytes were counted as they streamed.
    fn relay(
        &self,
        frames: impl futures::Stream<Item = Frame> + Send + 'static,
        unseen: Arc<std::sync::atomic::AtomicUsize>,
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
            // Output bytes relayed as text; `unseen` has the rest.
            let mut relayed = 0usize;
            let generated = |relayed: usize| {
                relayed.saturating_add(unseen.load(std::sync::atomic::Ordering::Relaxed))
            };
            let mut settled = false;
            while let Some(frame) = frames.next().await {
                // Settled before the ending frame is passed on, so a caller
                // that has read it sees the counters it implies.
                match &frame {
                    Frame::Text(text) => relayed += text.len(),
                    Frame::ToolCall(_) => {}
                    Frame::Usage { .. } if frame.tokens() > 0 => {
                        hold.settle(frame.tokens()).await;
                        settled = true;
                    }
                    // No real figure: a server that does not report usage.
                    Frame::Usage { .. } | Frame::Error(_) => {
                        hold.settle_estimate(generated(relayed)).await;
                        settled = true;
                    }
                }
                let done = matches!(frame, Frame::Usage { .. } | Frame::Error(_));
                if tx.send(frame.encode()).is_err() || done {
                    break;
                }
            }
            if !settled {
                hold.settle_estimate(generated(relayed)).await;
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
                    let g = me.store.lock().expect(POISON);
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
                // would pass a request that left the bound to the host; and
                // a request over the backend's `max_output` is clamped.
                let admit_under = |max_output: u32| {
                    AdmitCall::new("complete")
                        .arg("request.model", request.model.clone())
                        .arg(
                            "request.max_tokens",
                            i64::from(effective_max_tokens(request.max_tokens, max_output)),
                        )
                };
                let remote = me.store.lock().expect(POISON).remote_of(&token);
                if let Some(remote) = remote {
                    // No local backend: the issuer clamps to its own; the
                    // local clause sees the default ceiling's clamp.
                    let admit = admit_under(DEFAULT_MAX_OUTPUT);
                    // The issuing daemon reserves and settles the budget;
                    // here only the proxy grant's own clause is admitted,
                    // with `state.day_tokens` set to today's spend through
                    // proxies to that peer (see `complete_remote`).
                    let peer = peer_ledger(&remote.locator);
                    let day = today();
                    me.providers.load_day(&peer, day).await.map_err(|e| {
                        format!("inference: today's spend through {peer} cannot be read: {e:#}")
                    })?;
                    {
                        let mut grants = me.store.lock().expect(POISON);
                        grants.set_counter(
                            &token,
                            "day_tokens",
                            me.providers.day_spent(&peer, day),
                        );
                        grants
                            .admit(&token, admit)
                            .map_err(|d| format!("inference denied: {}", denied_text(&d)))?;
                    }
                    return me.complete_remote(&token, remote, request, peer, day).await;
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
                let admit = admit_under(provider.max_output);
                let reservation = Reservation::of(&request, provider.max_output);
                let hold = me.admit_and_reserve(&token, &provider.name, day, admit, reservation)?;
                hold.persist(reservation.total()).await;
                // The request is sent the bound it was reserved at: a
                // provider's own default may be far larger than the ceiling,
                // and a request over `max_output` is clamped to it, so the
                // reservation is a real bound on what the call can generate.
                let mut request = request;
                request.max_tokens = effective_max_tokens(request.max_tokens, provider.max_output);
                Ok(me.native_complete(hold, &provider, from_client_request(request)))
            })
        });
        let me = self.clone();
        let models: crate::raw::NativeModels = Arc::new(move |token| {
            let me = me.clone();
            Box::pin(async move {
                let (token, allowed) = {
                    let g = me.store.lock().expect(POISON);
                    let token = g.delegated_for(&token, "inference").ok_or_else(|| {
                        "inference denied: no inference grant for this call".to_string()
                    })?;
                    let allowed = g
                        .validate_inference(&token)
                        .map_err(|d| format!("inference denied: {d:?}"))?;
                    (token, allowed)
                };
                let remote = me.store.lock().expect(POISON).remote_of(&token);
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
    /// twice. On a proxy grant the local counters are a record of what the
    /// issuer reported for calls through this proxy (and what was narrowed
    /// from it here): `state.tokens` is that sum; `state.day_tokens` is
    /// today's spend through this daemon's proxies to that peer (`peer`,
    /// a ledger entry beside the providers' days, persisted and reset each
    /// day like theirs). No local provider is involved, so it is not a
    /// provider's total: the peer's own clause holds that. A clause narrowed
    /// onto a proxy here sees them after each usage frame, so concurrent
    /// calls through it are bounded by the issuer's reservation, not by that
    /// clause.
    async fn complete_remote(
        &self,
        grant: &str,
        remote: crate::broker::Remote,
        request: crate::raw::ClientRequest,
        peer: String,
        day: i64,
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
        let providers = self.providers.clone();
        let token = grant.to_string();
        tokio::spawn(async move {
            let mut upstream = upstream;
            let mut decoder = FrameDecoder::default();
            while let Some(chunk) = upstream.next().await {
                for tokens in decoder.usage_in(&chunk) {
                    {
                        let mut g = grants.lock().expect(POISON);
                        g.charge(&token, "tokens", tokens);
                        if let Some(spent) = providers.add_day_spent(&peer, day, tokens) {
                            g.set_counter(&token, "day_tokens", spent);
                        }
                        g.persist_counters(&token);
                    }
                    if let Some(store) = providers.store() {
                        if let Err(e) = Providers::add_day_tokens(store, &peer, day, tokens).await {
                            tracing::warn!(error = %e, %peer, "could not persist token spend");
                        }
                    }
                }
                if tx.send(chunk).is_err() {
                    break;
                }
            }
        });
        let revocation = self.store.lock().expect(POISON).revocation(grant);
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

/// Why the grant store's lock is never poisoned.
const POISON: &str = "the grant store lock is not poisoned: no holder panics while holding it";

/// The ledger entry (beside the providers' days) for spend through proxies
/// to the peer at `locator`.
fn peer_ledger(locator: &str) -> String {
    format!("peer:{locator}")
}

/// The output a completion is reserved at, and bounded by, when its request
/// leaves `max-tokens` to the provider (`0`).
pub const DEFAULT_MAX_TOKENS: u32 = 4096;

/// The output bound a request is reserved at and sent with: what it asked
/// for ([`DEFAULT_MAX_TOKENS`] for `0`), at most the backend's `max_output`.
/// The requester does not size its own reservation without bound: a huge
/// `max-tokens` would otherwise hold that much of the provider's day until
/// it settles.
fn effective_max_tokens(requested: u32, max_output: u32) -> u32 {
    let asked = if requested == 0 {
        DEFAULT_MAX_TOKENS
    } else {
        requested
    };
    asked.min(max_output.max(1))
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
    /// `max-tokens`, or [`DEFAULT_MAX_TOKENS`], clamped to the backend's
    /// `max_output` ([`effective_max_tokens`]).
    output: i64,
}

impl Reservation {
    fn of(request: &ClientRequest, max_output: u32) -> Self {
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
            output: i64::from(effective_max_tokens(request.max_tokens, max_output)),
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
    Reservation::of(request, DEFAULT_MAX_OUTPUT).total()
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
    /// may be less or more.
    async fn settle(&self, real: i64) {
        self.adjust(real - self.reservation.total()).await;
    }

    /// A stream that ends with no real figure (the caller went away, the
    /// grant was revoked, the provider failed, or it reported no usage):
    /// charge the input estimate and the output generated so far,
    /// `generated` bytes over 3 rounded up (the input's rule, on the high
    /// side), at most the output reserved. Keeping the whole reservation
    /// instead let a holder pin the provider's day for every other grant by
    /// asking for a large `max-tokens` and dropping each stream at once.
    async fn settle_estimate(&self, generated: usize) {
        let output = i64::try_from(generated.div_ceil(3))
            .unwrap_or(i64::MAX)
            .min(self.reservation.output);
        let charge = self.reservation.input.saturating_add(output);
        self.adjust(charge - self.reservation.total()).await;
    }

    /// Settle: charge `delta` (negative to give back) to the grant's lineage
    /// and the provider's day, write the lineage's rows so the grant's
    /// counters survive a restart (for grants that persist; one write per
    /// row per completion, coalesced here rather than per charge), then
    /// persist the day's change.
    async fn adjust(&self, delta: i64) {
        {
            let mut grants = self
                .grants
                .lock()
                .expect("the grant store lock is not poisoned: no holder panics while holding it");
            if delta != 0 {
                grants.charge(&self.token, "tokens", delta);
                if let Some(spent) = self
                    .providers
                    .add_day_spent(&self.provider, self.day, delta)
                {
                    grants.set_counter(&self.token, "day_tokens", spent);
                }
            }
            grants.persist_counters(&self.token);
        }
        if delta != 0 {
            self.persist(delta).await;
        }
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

    fn echo_config() -> ProviderConfig {
        ProviderConfig {
            name: "echo".to_string(),
            kind: ProviderKind::Echo,
            base_url: String::new(),
            api_key: String::new(),
            models: vec!["echo".to_string()],
            max_output: crate::providers::DEFAULT_MAX_OUTPUT,
        }
    }

    fn echo() -> Arc<Providers> {
        Arc::new(Providers::new(vec![echo_config()], None))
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
            Reservation::of(&request(HELLO, 0), DEFAULT_MAX_OUTPUT),
            Reservation {
                input: 4,
                output: i64::from(DEFAULT_MAX_TOKENS)
            }
        );
        assert_eq!(
            effective_max_tokens(0, DEFAULT_MAX_OUTPUT),
            DEFAULT_MAX_TOKENS
        );
        assert_eq!(effective_max_tokens(7, DEFAULT_MAX_OUTPUT), 7);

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

    /// Host review A4: the backend's `max_output` clamps what a request
    /// may reserve (and what the clause sees, and what is sent).
    #[tokio::test]
    async fn max_tokens_is_clamped_to_the_backends_max_output() {
        assert_eq!(effective_max_tokens(100_000, 50), 50);
        assert_eq!(effective_max_tokens(0, 50), 50);
        assert_eq!(effective_max_tokens(20, 50), 20);
        assert_eq!(
            effective_max_tokens(u32::MAX, DEFAULT_MAX_OUTPUT),
            DEFAULT_MAX_OUTPUT
        );

        let providers = Arc::new(Providers::new(
            vec![ProviderConfig {
                max_output: 50,
                ..echo_config()
            }],
            None,
        ));
        let grants = GrantStore::shared();
        let token = inference_grant(
            &grants,
            "state.tokens < 100000 && call.args.request.max_tokens <= 50",
        );
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        let stream = complete(token.clone(), request(HELLO, 1_000_000))
            .await
            .expect("clamped to 50, under the clause");
        assert_eq!(counter(&grants, &token, "tokens"), 4 + 50);
        drain(stream).await;
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_REAL);

        // The declaration carries the setting, so a backend can set it.
        assert!(Providers::declared()
            .fields
            .iter()
            .any(|f| f.name == "max_output"));
    }

    /// The input estimate counts the system prompt, the turns' tool calls
    /// and the tools offered, and rounds up.
    #[test]
    fn the_input_estimate_counts_everything_sent_and_rounds_up() {
        let mut req = request("abcd", 1);
        assert_eq!(Reservation::of(&req, DEFAULT_MAX_OUTPUT).input, 2);
        req.system = Some("xy".to_string());
        assert_eq!(Reservation::of(&req, DEFAULT_MAX_OUTPUT).input, 2);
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
        assert_eq!(Reservation::of(&req, DEFAULT_MAX_OUTPUT).input, 6);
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
        let (frames, out, _) = held_counting(grants, token).await;
        (frames, out)
    }

    /// [`held`], with the counter the provider reports unseen output on.
    async fn held_counting(
        grants: &Arc<Mutex<GrantStore>>,
        token: &str,
    ) -> (
        tokio::sync::mpsc::UnboundedSender<Frame>,
        crate::session::ByteStream,
        Arc<std::sync::atomic::AtomicUsize>,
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
                Reservation::of(&request(HELLO, 10), DEFAULT_MAX_OUTPUT),
            )
            .expect("admitted");
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Frame>();
        let unseen = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let out = me.relay(UnboundedReceiverStream::new(rx), unseen.clone(), hold);
        (tx, out, unseen)
    }

    /// Host review A4: a caller that goes away before the usage frame is
    /// charged its input estimate and the output generated so far, not the
    /// whole reservation, so dropping streams cannot pin a provider's day
    /// with reservations nothing was spent on. The usage frame that follows
    /// is never read.
    #[tokio::test]
    async fn a_stream_dropped_before_its_usage_frame_is_charged_what_was_generated() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");
        let (frames, mut out) = held(&grants, &token).await;
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_RESERVED);

        frames.send(Frame::Text("hello ".to_string())).unwrap();
        out.next().await.expect("the first delta");
        drop(out);
        // The relay finds the caller gone at the next frame and stops
        // reading, dropping the provider's stream. That frame was generated
        // (and billed) all the same, so it counts.
        let _ = frames.send(Frame::Text("there".to_string()));
        let _ = frames.send(Frame::Usage {
            input_tokens: 2,
            output_tokens: 2,
        });
        tokio::time::timeout(Duration::from_secs(10), frames.closed())
            .await
            .expect("the relay stops");
        // Settling runs as the relay ends; wait for it.
        tokio::task::yield_now().await;
        // The input estimate (4) and "hello there" (11 bytes: 4).
        assert_eq!(counter(&grants, &token, "tokens"), 4 + 4);
    }

    /// A stream that ends with no usage frame, or with a usage frame that
    /// reports nothing, is charged the same estimate.
    #[tokio::test]
    async fn a_stream_with_no_usage_is_charged_what_was_generated() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");

        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::Text("hello".to_string())).unwrap();
        drop(frames);
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), 4 + 2);

        let (frames, out) = held(&grants, &token).await;
        frames
            .send(Frame::Usage {
                input_tokens: 0,
                output_tokens: 0,
            })
            .unwrap();
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), 4 + 2 + 4);
    }

    /// A provider error is charged the input estimate and what was
    /// generated before it; the estimate never exceeds the reservation.
    #[tokio::test]
    async fn a_provider_error_is_charged_the_input_and_what_was_generated() {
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
        assert_eq!(counter(&grants, &token, "tokens"), 4 + 4 + 2);

        // 300 bytes would be 100 tokens, but only 10 were reserved.
        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::Text("x".repeat(300))).unwrap();
        drop(frames);
        drain(out).await;
        assert_eq!(
            counter(&grants, &token, "tokens"),
            4 + 4 + 2 + HELLO_RESERVED
        );
    }

    /// Host review A7: a provider error after thinking (output the frames
    /// do not carry) is charged that output, not refunded it.
    #[tokio::test]
    async fn a_provider_error_after_thinking_is_charged_the_thinking() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");
        let (frames, out, unseen) = held_counting(&grants, &token).await;
        // 21 bytes of thinking: 7 tokens.
        unseen.fetch_add(21, std::sync::atomic::Ordering::Relaxed);
        frames.send(Frame::Error("overloaded".to_string())).unwrap();
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), 4 + 7);
    }

    /// Host review A5: a settled completion's charge on a grant that
    /// persists (an application's) is written with the grant, so the
    /// daemon's next run starts from it rather than from zero.
    #[tokio::test]
    async fn a_settled_charge_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store opens");
        let before = GrantStore::shared();
        GrantStore::restore(&before, &db).await;
        let token = before
            .lock()
            .unwrap()
            .issue_for(
                CapabilityKind::Inference(InferenceRequest { models: vec![] }),
                ezcap::Scope::allow("state.tokens < 100000"),
                "inference (echo)".to_string(),
                GrantStore::<CapabilityKind>::FOREVER,
                crate::broker::Holder::application("witmproxy", None),
                Vec::new(),
            )
            .expect("issued");
        let (complete, _) = InferenceProvider::new(before.clone(), echo()).native_for_grants();
        drain(
            complete(token.clone(), request(HELLO, 10))
                .await
                .expect("admitted"),
        )
        .await;
        GrantStore::flushed(&before)
            .await
            .expect("the store takes writes");

        let after = GrantStore::shared();
        GrantStore::restore(&after, &db).await;
        assert_eq!(counter(&after, &token, "tokens"), HELLO_REAL);
    }

    /// m49/3: a parent with `state.day_tokens < N` and the day just under N;
    /// several children narrowed from it. Narrowing alone denies nothing
    /// and moves no counter; the first call on each child is admitted only
    /// while the day (with its reservation) stays under N, so none pushes
    /// the parent over; after the UTC day changes, parent and children see
    /// the new day's figure.
    #[tokio::test]
    async fn children_of_a_day_budget_see_the_providers_day_and_its_change() {
        let grants = GrantStore::shared();
        let me = InferenceProvider::new(grants.clone(), echo());
        let day = today();
        me.providers.load_day("echo", day).await.expect("no store");
        me.providers.add_day_spent("echo", day, 980);
        let parent = inference_grant(&grants, "state.day_tokens < 1000");
        let children: Vec<String> = (0..3)
            .map(|_| {
                grants
                    .lock()
                    .unwrap()
                    .narrow_grant(&parent, ezcap::Narrowing::default())
                    .expect("narrowing denies nothing")
            })
            .collect();
        assert_eq!(counter(&grants, &parent, "day_tokens"), 0, "nothing moved");
        let call = |token: &str, day: i64| {
            me.admit_and_reserve(
                token,
                "echo",
                day,
                AdmitCall::new("complete"),
                Reservation::of(&request(HELLO, 10), DEFAULT_MAX_OUTPUT),
            )
        };

        // 980 + 14 is under 1000; the second child's 994 + 14 is not.
        let first = call(&children[0], day).expect("994 < 1000");
        assert!(call(&children[1], day).is_err());
        assert!(call(&children[2], day).is_err());
        assert_eq!(me.providers.day_spent("echo", day), 994);
        assert!(counter(&grants, &parent, "day_tokens") < 1000);
        drop(first);

        // The next UTC day starts from its own figure, on every instance.
        let next = day + 1;
        me.providers.load_day("echo", next).await.expect("no store");
        let _second = call(&children[1], next).expect("a new day");
        assert_eq!(counter(&grants, &parent, "day_tokens"), 14);
        assert_eq!(counter(&grants, &children[1], "day_tokens"), 14);
        let _third = call(&children[2], next).expect("28 < 1000");
        assert_eq!(counter(&grants, &parent, "day_tokens"), 28);
        assert_eq!(counter(&grants, &children[2], "day_tokens"), 28);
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
