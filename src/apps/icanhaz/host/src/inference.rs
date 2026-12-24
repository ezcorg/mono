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
//! [`DEFAULT_MAX_TOKENS`], plus the input counted a token a byte with each
//! message's and tool's framing, an upper bound on what it can be billed;
//! a request past [`MAX_MESSAGES`] or [`MAX_REQUEST_BYTES`] is refused
//! first) is charged
//! to the grant's lineage and to the provider's day, the clause is evaluated
//! with that charge counted (so one call cannot reserve past the limit
//! either), and a refused call's charge is rolled back, all before the next
//! call is admitted. `max-tokens` is clamped to the backend's `max_output`,
//! so a requester cannot size its own reservation without bound. The usage
//! frame corrects both counters to the real figure. A stream that ends any
//! other way (the caller gone, the grant revoked, a provider error, no usage
//! frame) is charged, for input and output each, the most of its estimate
//! and what the provider reported so far, and a caller going away ends the
//! provider's request at once: not less than the provider billed, rather
//! than a reservation nothing was spent on. The provider's day total is
//! written back to the store at both steps, so `state.day_tokens` holds across restarts; a grant's own
//! counters are written with the grant at settlement when the grant
//! persists (`GrantStore::persist_counters`), so its `state.tokens` does
//! too. A daemon stopped mid-call loses that call's charge.
use icanhaz_client::Dial as _;
use std::sync::{Arc, Mutex};

use futures::StreamExt as _;
use tokio_stream::wrappers::UnboundedReceiverStream;
use wit_bindgen_wrpc::bytes::Bytes;

use crate::broker::{denied_text, AdmitCall, GrantStore};
use crate::providers::{Frame, Progress, Providers, Request, DEFAULT_MAX_OUTPUT};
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
        grants.set_day_counter(
            token,
            "day_tokens",
            spent.saturating_add(reservation.total()),
            day,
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
            model: String::new(),
            day,
            reservation,
        })
    }

    /// Stream a completion from `provider` under `hold`; the stream ends with
    /// the grant.
    fn native_complete(
        &self,
        hold: Hold,
        reservation: Reservation,
        provider: &crate::providers::ProviderConfig,
        req: Request,
    ) -> crate::session::ByteStream {
        let progress = Arc::new(Progress::default());
        let frames = {
            let (providers, provider) = (self.providers.clone(), provider.clone());
            let progress = progress.clone();
            move || providers.complete(&provider, req, progress)
        };
        self.relay(frames, progress, hold, Some(reservation))
    }

    /// Pass a provider's frames on as bytes, settling `hold` exactly once:
    /// a usage frame with a real figure corrects the reservation to it;
    /// every other ending (a provider error, a usage frame reporting
    /// nothing, the caller gone, the stream ended with no usage frame) is
    /// charged the most of the estimate and what the provider reported so
    /// far ([`Hold::settle_estimate`]).
    ///
    /// The caller going away is watched for itself, not only seen when a
    /// frame fails to send: thinking emits no frames, so a relay waiting
    /// for the next one would wait while the model is paid to think. On
    /// it, the provider's stream is dropped first (its task then drops the
    /// HTTP request, see `Providers::complete`), and the hold settled with
    /// what had been reported by then.
    ///
    /// What was generated is the text relayed plus `progress.unseen`, which
    /// the provider advances for output no frame carries (thinking, a tool
    /// call's JSON as it streams). A tool-call frame is not counted again:
    /// its bytes were counted as they streamed.
    ///
    /// `reserved` is stored first, before `start` sends the request, and in
    /// the relay's own task: a caller gone while the store writes would
    /// otherwise leave the reservation charged, with nobody to settle it.
    /// It is not raced against that caller, since a write cut short and then
    /// settled would leave the stored figure under the real one.
    fn relay<S: futures::Stream<Item = Frame> + Send + 'static>(
        &self,
        start: impl FnOnce() -> S + Send + 'static,
        progress: Arc<Progress>,
        hold: Hold,
        reserved: Option<Reservation>,
    ) -> crate::session::ByteStream {
        let revocation = self.store.lock().expect(POISON).revocation(&hold.token);
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Bytes>();
        tokio::spawn(async move {
            if let Some(reserved) = reserved {
                hold.persist(reserved.total()).await;
            }
            let mut frames = Box::pin(start());
            // Output bytes relayed as text; `progress.unseen` has the rest.
            let mut relayed = 0usize;
            let mut settled = false;
            loop {
                let frame = tokio::select! {
                    frame = frames.next() => frame,
                    () = tx.closed() => break,
                };
                let Some(frame) = frame else { break };
                // Settled before the ending frame is passed on, so a caller
                // that has read it sees the counters it implies.
                match &frame {
                    Frame::Text(text) => relayed += text.len(),
                    Frame::ToolCall(_) => {}
                    Frame::Usage { .. } if frame.tokens() > 0 => {
                        hold.settle(&frame).await;
                        settled = true;
                    }
                    // No real figure: a server that does not report usage.
                    Frame::Usage { .. } | Frame::Error(_) => {
                        hold.settle_estimate(relayed, &progress).await;
                        settled = true;
                    }
                }
                let done = matches!(frame, Frame::Usage { .. } | Frame::Error(_));
                if tx.send(frame.encode()).is_err() || done {
                    break;
                }
            }
            drop(frames);
            if !settled {
                hold.settle_estimate(relayed, &progress).await;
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
                // Capped before anything is admitted or reserved.
                within_caps(&request)?;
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
                        grants.set_day_counter(
                            &token,
                            "day_tokens",
                            me.providers.day_spent(&peer, day),
                            day,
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
                let mut hold =
                    me.admit_and_reserve(&token, &provider.name, day, admit, reservation)?;
                hold.model.clone_from(&request.model);
                // The request is sent the bound it was reserved at: a
                // provider's own default may be far larger than the ceiling,
                // and a request over `max_output` is clamped to it, so the
                // reservation is a real bound on what the call can generate.
                let mut request = request;
                request.max_tokens = effective_max_tokens(request.max_tokens, provider.max_output);
                Ok(me.native_complete(hold, reservation, &provider, from_client_request(request)))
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
        // The peer's own refusal is the peer's word, not this daemon's
        // gate's: said as from the peer, so a client reading the gate's
        // words (an application) does not take it for this daemon's.
        let session = client::open(&client, &remote.token)
            .await
            .map_err(|e| {
                format!(
                    "inference: {}: {:#}",
                    remote.locator,
                    anyhow::Error::from(e)
                )
            })?
            .map_err(|e| format!("inference: {} refused: {e}", remote.locator))?;
        let request = to_client(request);
        let (res, io) = client::Session::complete(client.dial(), &session.as_borrow(), &request)
            .await
            .map_err(|e| {
                format!(
                    "inference: {}: {:#}",
                    remote.locator,
                    anyhow::Error::from(e)
                )
            })?;
        // The session served one completion; the frames come on their own stream.
        crate::remote::release(&client, AsRef::<Bytes>::as_ref(&session).clone()).await;
        // The frames end with the call: a peer that goes away mid-stream must
        // not leave the caller waiting. A cut completion is known by the
        // last frame it lacks.
        let over = tokio_util::sync::CancellationToken::new();
        let ended = over.clone().drop_guard();
        tokio::spawn(async move {
            let _ended = ended;
            if let Err(err) = io.await {
                tracing::debug!(?err, "remote inference io driver ended");
            }
        });
        let upstream = res.map_err(|e| format!("inference: {} refused: {e}", remote.locator))?;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Bytes>();
        let grants = self.store.clone();
        let providers = self.providers.clone();
        let token = grant.to_string();
        tokio::spawn(async move {
            let mut upstream = Box::pin(icanhaz_client::until_over(upstream, over));
            let mut decoder = FrameDecoder::default();
            while let Some(chunk) = upstream.next().await {
                for tokens in decoder.usage_in(&chunk) {
                    {
                        let mut g = grants.lock().expect(POISON);
                        g.charge(&token, "tokens", tokens);
                        if let Some(spent) = providers.add_day_spent(&peer, day, tokens) {
                            g.set_day_counter(&token, "day_tokens", spent, day);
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
        // The peer's own refusal is the peer's word, not this daemon's
        // gate's: said as from the peer, so a client reading the gate's
        // words (an application) does not take it for this daemon's.
        let session = client::open(&client, &remote.token)
            .await
            .map_err(|e| {
                format!(
                    "inference: {}: {:#}",
                    remote.locator,
                    anyhow::Error::from(e)
                )
            })?
            .map_err(|e| format!("inference: {} refused: {e}", remote.locator))?;
        let list = client::Session::models(&client, &session.as_borrow()).await;
        crate::remote::release(&client, AsRef::<Bytes>::as_ref(&session).clone()).await;
        let list = list
            .map_err(|e| {
                format!(
                    "inference: {}: {:#}",
                    remote.locator,
                    anyhow::Error::from(e)
                )
            })?
            .map_err(|e| format!("inference: {} refused: {e}", remote.locator))?;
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

/// The most messages one request may carry. Far above what a conversation
/// or an annotate batch sends; a cap so that per-message framing, which no
/// byte count sees, cannot be multiplied without bound.
pub const MAX_MESSAGES: usize = 1024;

/// The most bytes one request may carry, counted as [`Reservation::of`]
/// counts them (1 MiB): a token a byte, this is a reservation of about a
/// million tokens, above any model's context.
pub const MAX_REQUEST_BYTES: usize = 1024 * 1024;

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

// The input a request can be billed is bounded by counting it the way the
// most hostile tokenizer could: a token for every byte of every string sent,
// plus each provider's fixed framing. The figures are at or above what the
// providers document or bill:
//
// - per message, 8: OpenAI documents 3 framing tokens a message (4 with a
//   name), Anthropic's turn markers are of the same order; twice that.
// - per request, 16: OpenAI primes every reply with 3; the system prompt's
//   own framing is a message's.
// - per tool definition, 32: the wrapping each tool's name, description and
//   schema are rendered in (the strings themselves are counted a token a
//   byte, above what any rendering of them bills).
// - per tool call in a turn, 16: the same for a call's id, name, arguments.
// - once, when tools are offered, 1,024: Anthropic's tool-use system prompt
//   (documented at 264 to 530 tokens depending on model and `tool_choice`);
//   OpenAI's is smaller.

const PER_MESSAGE: usize = 8;
const PER_REQUEST: usize = 16;
const PER_TOOL: usize = 32;
const PER_TOOL_CALL: usize = 16;
const TOOL_PREAMBLE: usize = 1024;

/// The bytes a request sends, as reserved and capped: every string that
/// reaches the provider. With the number of messages, for the caps.
fn request_bytes(request: &ClientRequest) -> usize {
    let system = request.system.as_deref().map_or(0, str::len);
    let turns: usize = request
        .messages
        .iter()
        .map(|m| {
            m.role.len()
                + m.content.len()
                + m.tool_call_id.as_deref().map_or(0, str::len)
                + m.tool_calls
                    .iter()
                    .map(|c| c.id.len() + c.name.len() + c.arguments.len())
                    .sum::<usize>()
        })
        .sum();
    let tools: usize = request
        .tools
        .iter()
        .map(|t| t.name.len() + t.description.len() + t.parameters.len())
        .sum();
    system + turns + tools
}

/// Refuse a request past [`MAX_MESSAGES`] or [`MAX_REQUEST_BYTES`], before
/// anything is admitted or reserved.
fn within_caps(request: &ClientRequest) -> Result<(), String> {
    if request.messages.len() > MAX_MESSAGES {
        return Err(format!(
            "inference: a request may carry at most 1,024 messages (this one has {})",
            request.messages.len()
        ));
    }
    let bytes = request_bytes(request);
    if bytes > MAX_REQUEST_BYTES {
        return Err(format!(
            "inference: a request may carry at most 1 MiB of text (this one has {bytes} bytes)"
        ));
    }
    Ok(())
}

/// What a completion is charged at admission: an upper bound on what it
/// can be billed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Reservation {
    /// A token a byte of everything sent ([`request_bytes`]) and the
    /// framing above: no tokenizer bills more for the same text, so the
    /// input part is at least the provider's `input_tokens`. Generous for
    /// ordinary prose (three or four bytes a token); the settlement gives
    /// the difference back.
    input: i64,
    /// `max-tokens`, or [`DEFAULT_MAX_TOKENS`], clamped to the backend's
    /// `max_output` ([`effective_max_tokens`]); the provider is sent this
    /// bound, so it does not generate past it.
    output: i64,
}

impl Reservation {
    fn of(request: &ClientRequest, max_output: u32) -> Self {
        let framing = PER_REQUEST
            + PER_MESSAGE * (request.messages.len() + usize::from(request.system.is_some()))
            + PER_TOOL_CALL
                * request
                    .messages
                    .iter()
                    .map(|m| m.tool_calls.len())
                    .sum::<usize>()
            + PER_TOOL * request.tools.len()
            + if request.tools.is_empty() {
                0
            } else {
                TOOL_PREAMBLE
            };
        let input = request_bytes(request).saturating_add(framing);
        Self {
            input: i64::try_from(input).unwrap_or(i64::MAX),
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
    /// The model asked for, for the settle's log line (empty where the
    /// caller did not say).
    model: String,
    /// The day the reservation was made on: a completion running past
    /// midnight settles against the day it was charged to.
    day: i64,
    reservation: Reservation,
}

impl Hold {
    /// The usage frame: correct the reservation to the real figure, which
    /// may be less or more. The figure is [`Frame::tokens`]: every token
    /// the provider processed, the prompt whether fresh, written to its
    /// cache or read from it, and the output (M4 C).
    async fn settle(&self, usage: &Frame) {
        let real = usage.tokens();
        // The one place a call's real cost is known: said in the log (when
        // tracing is on) so that spend, and what the cache saved, can be
        // read without the tray (the soak reads it). No grant token and
        // nothing of the request but its model: the provider's figures.
        if let Frame::Usage {
            input_tokens,
            output_tokens,
            cache_write_tokens,
            cache_read_tokens,
        } = usage
        {
            tracing::debug!(
                provider = %self.provider,
                model = %self.model,
                fresh_input = input_tokens
                    .saturating_sub(*cache_write_tokens)
                    .saturating_sub(*cache_read_tokens),
                cache_written = cache_write_tokens,
                cache_read = cache_read_tokens,
                output = output_tokens,
                tokens = real,
                reserved = self.reservation.total(),
                "inference call settled on the provider's usage"
            );
        }
        self.adjust(real - self.reservation.total()).await;
    }

    /// A stream that ends with no real figure (the caller went away, the
    /// grant was revoked, the provider failed, or it reported no usage):
    /// charge, for input and for output each, the most of the estimate and
    /// what the provider reported so far. The input estimate is the
    /// reservation's (an upper bound, see [`Reservation`]); the output
    /// estimate is a token a byte of what was generated (`relayed` text
    /// and `progress.unseen`), at most the output reserved. The provider's
    /// figures (Anthropic's `message_start` input, any output reported)
    /// count even where they pass the reservation: they are what it bills.
    /// Keeping the whole reservation instead let a holder pin the
    /// provider's day by asking for a large `max-tokens` and dropping each
    /// stream at once.
    ///
    /// Except a call the provider refused with an HTTP status before any
    /// byte of a stream was read (`progress.refused`, M4 D): it gave the
    /// call nothing and billed nothing, so the whole reservation is given
    /// back. Not a hole: the reservation still bounds what is in flight,
    /// a caller cannot make the provider refuse, and a budget bounds work
    /// done. Everything else that ends without a usage frame (a connection
    /// that failed after the request was sent, a stream cut mid-way, a
    /// caller that left, a stream with no usage) is charged as above: the
    /// provider may have billed it.
    async fn settle_estimate(&self, relayed: usize, progress: &Progress) {
        use std::sync::atomic::Ordering::Relaxed;
        let refused = progress.refused.load(Relaxed);
        if refused != 0 && crate::providers::refusal_is_free(refused) {
            tracing::debug!(
                provider = %self.provider,
                model = %self.model,
                status = refused,
                reserved = self.reservation.total(),
                "inference call refused by the provider (HTTP {refused}): nothing charged"
            );
            self.adjust(-self.reservation.total()).await;
            return;
        }
        if refused != 0 {
            // The request's doing (m102 H1): charged the estimate below.
            tracing::debug!(
                provider = %self.provider,
                model = %self.model,
                status = refused,
                "inference call refused by the provider (HTTP {refused}): the request's doing, the estimate charged"
            );
        }
        let generated = relayed.saturating_add(progress.unseen.load(Relaxed));
        let estimated_output = i64::try_from(generated)
            .unwrap_or(i64::MAX)
            .min(self.reservation.output);
        let reported = |n: u64| i64::try_from(n).unwrap_or(i64::MAX);
        let input = self
            .reservation
            .input
            .max(reported(progress.input.load(Relaxed)));
        let output = estimated_output.max(reported(progress.output.load(Relaxed)));
        self.adjust(input.saturating_add(output) - self.reservation.total())
            .await;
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
                    grants.set_day_counter(&self.token, "day_tokens", spent, self.day);
                }
            }
            grants.persist_counters(&self.token);
        }
        if delta != 0 {
            self.persist(delta).await;
        }
    }

    /// Write a change of the provider's day to the store (`state_add`, one
    /// statement, so it waits for the grant counters written at the same
    /// settle, up to the store's busy timeout: until the live run found it,
    /// it lost to them every time). A failure
    /// now means the store did not take a write within that timeout, or
    /// refuses writes: it is logged and not retried; the figure in memory,
    /// which admission uses, already has it, and only a restart the same day
    /// would read the store's figure short by it. (TODO: fold a failed
    /// change into the next write.)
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

    /// `"hello there"`, one `user` turn.
    const HELLO: &str = "hello there";
    /// Its input reservation: 11 bytes, the role's 4, a message's framing
    /// (8) and the request's (16).
    const HELLO_INPUT: i64 = 11 + 4 + 8 + 16;
    /// What `echo` reports for [`HELLO`]: two words in, two out.
    const HELLO_REAL: i64 = 4;
    /// [`HELLO`] reserved with `max-tokens` 10.
    const HELLO_RESERVED: i64 = HELLO_INPUT + 10;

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

        // 0 spent, but this one call would reserve 49: not under 49.
        let small = inference_grant(&grants, &format!("state.tokens < {HELLO_RESERVED}"));
        let refused = complete(small.clone(), request(HELLO, 10))
            .await
            .err()
            .expect("one call's reservation is over the budget");
        assert!(refused.contains("out of scope"), "{refused}");
        assert_eq!(counter(&grants, &small, "tokens"), 0, "rolled back");
        assert_eq!(counter(&grants, &small, "calls"), 0, "not admitted");

        // A huge `max-tokens` at a budget's edge is refused, not admitted.
        let edge = inference_grant(&grants, &format!("state.tokens < {}", HELLO_RESERVED + 16));
        let held = complete(edge.clone(), request(HELLO, 10))
            .await
            .expect("49 < 65");
        let refused = complete(edge.clone(), request(HELLO, 100_000))
            .await
            .err()
            .expect("49 + 100,039 is over");
        assert!(refused.contains("out of scope"), "{refused}");
        assert_eq!(counter(&grants, &edge, "tokens"), HELLO_RESERVED);
        drain(held).await;

        // The day: the reservation is counted there too, and rolled back.
        let day = inference_grant(&grants, &format!("state.day_tokens < {HELLO_RESERVED}"));
        let before = providers.day_spent("echo", today());
        assert!(complete(day.clone(), request(HELLO, 10)).await.is_err());
        assert_eq!(providers.day_spent("echo", today()), before);

        // The lineage: a child with no clause of its own is refused by its
        // parent's, counting the child's reservation.
        let parent = inference_grant(&grants, "state.tokens < 60");
        let child = grants
            .lock()
            .unwrap()
            .narrow_grant(&parent, ezcap::Narrowing::allow("true"))
            .expect("narrowed");
        let first = complete(child.clone(), request(HELLO, 1))
            .await
            .expect("40 < 60");
        // 40 + 49 is not under 60.
        assert!(complete(child.clone(), request(HELLO, 10)).await.is_err());
        assert_eq!(counter(&grants, &parent, "tokens"), HELLO_INPUT + 1);
        drain(first).await;
    }

    /// A budget each call would pass alone: with every call in flight at
    /// once, only as many are admitted as their reservations fit, and after
    /// the usage frames the counters hold the real total.
    #[tokio::test]
    async fn concurrent_completions_are_admitted_only_as_far_as_their_reservations_go() {
        let grants = GrantStore::shared();
        let token = inference_grant(
            &grants,
            &format!("state.tokens < {}", 3 * HELLO_RESERVED + 1),
        );
        let (complete, _) = InferenceProvider::new(grants.clone(), echo()).native_for_grants();

        let calls = (0..5).map(|_| complete(token.clone(), request(HELLO, 10)));
        let results = futures::future::join_all(calls).await;

        // With its own reservation counted, each sees 49, 98, 147 (under
        // 148), then 196.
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
        // 49 fits, 98 does not; settled (4), 53 does.
        let day_budget = format!("state.day_tokens < {}", HELLO_RESERVED + 6);
        let first = inference_grant(&grants, &day_budget);
        let second = inference_grant(&grants, &day_budget);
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
                input: HELLO_INPUT,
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
            HELLO_INPUT + i64::from(DEFAULT_MAX_TOKENS)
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
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_INPUT + 50);
        drain(stream).await;
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_REAL);

        // The declaration carries the setting, so a backend can set it.
        assert!(Providers::declared()
            .fields
            .iter()
            .any(|f| f.name == "max_output"));
    }

    /// The input reservation counts a token a byte of everything sent, and
    /// each message's, tool's and tool call's framing.
    #[test]
    fn the_input_reservation_counts_everything_sent_and_its_framing() {
        let mut req = request("abcd", 1);
        // "abcd" and "user", a message, the request.
        assert_eq!(Reservation::of(&req, DEFAULT_MAX_OUTPUT).input, 8 + 8 + 16);
        req.system = Some("xy".to_string());
        assert_eq!(Reservation::of(&req, DEFAULT_MAX_OUTPUT).input, 32 + 2 + 8);
        req.messages[0].tool_calls.push(crate::raw::ClientToolCall {
            id: "call-1".to_string(),
            name: "abc".to_string(),
            arguments: "{}".to_string(),
        });
        req.messages[0].tool_call_id = Some("c".to_string());
        req.tools.push(crate::raw::ClientTool {
            name: "abc".to_string(),
            description: "d".to_string(),
            parameters: "{}".to_string(),
        });
        // The call (6 + 3 + 2, framing 16), the id (1), the tool (3 + 1 +
        // 2, framing 32) and the tool-use preamble (1,024).
        assert_eq!(
            Reservation::of(&req, DEFAULT_MAX_OUTPUT).input,
            42 + 11 + 16 + 1 + 6 + 32 + 1024
        );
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
        Arc<Progress>,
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
        let progress = Arc::new(Progress::default());
        let out = me.relay(
            move || UnboundedReceiverStream::new(rx),
            progress.clone(),
            hold,
            None,
        );
        (tx, out, progress)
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
        // The relay sees the caller go (not only at the next frame) and
        // drops the provider's stream; nothing after is read.
        tokio::time::timeout(Duration::from_secs(10), frames.closed())
            .await
            .expect("the relay stops");
        let _ = frames.send(Frame::usage(2, 2));
        // Settling runs as the relay ends; wait for it.
        tokio::time::timeout(Duration::from_secs(10), async {
            while counter(&grants, &token, "tokens") == HELLO_RESERVED {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("settled");
        // The input reservation and "hello " (6 bytes, a token a byte).
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_INPUT + 6);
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
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_INPUT + 5);

        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::usage(0, 0)).unwrap();
        drain(out).await;
        assert_eq!(
            counter(&grants, &token, "tokens"),
            HELLO_INPUT + 5 + HELLO_INPUT
        );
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
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_INPUT);

        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::Text("hello".to_string())).unwrap();
        frames.send(Frame::Error("reset".to_string())).unwrap();
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), 2 * HELLO_INPUT + 5);

        // 300 bytes would be 300 tokens, but only 10 were reserved.
        let (frames, out) = held(&grants, &token).await;
        frames.send(Frame::Text("x".repeat(300))).unwrap();
        drop(frames);
        drain(out).await;
        assert_eq!(
            counter(&grants, &token, "tokens"),
            2 * HELLO_INPUT + 5 + HELLO_RESERVED
        );
    }

    /// Host review A7: a provider error after thinking (output the frames
    /// do not carry) is charged that output, not refunded it.
    #[tokio::test]
    async fn a_provider_error_after_thinking_is_charged_the_thinking() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");
        let (frames, out, unseen) = held_counting(&grants, &token).await;
        // 7 bytes of thinking: 7 tokens.
        unseen
            .unseen
            .fetch_add(7, std::sync::atomic::Ordering::Relaxed);
        frames.send(Frame::Error("overloaded".to_string())).unwrap();
        drain(out).await;
        assert_eq!(counter(&grants, &token, "tokens"), HELLO_INPUT + 7);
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
                crate::broker::Holder::application("proxy", None),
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

    /// Found by the live run: at a settle, the grant's counters (written by
    /// the persistence writer) and the provider's day (`state_add`) were
    /// written at the same moment, and the day's write lost every time
    /// (`database is locked`): after a restart `state.day_tokens` started
    /// short. A persisted grant under a narrowed child, several calls: the
    /// provider's day in the store is what was spent, read back from the
    /// store.
    #[tokio::test]
    async fn the_providers_day_is_in_the_store_after_a_settle() {
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store opens");
        let grants = GrantStore::shared();
        GrantStore::restore(&grants, &db).await;
        let parent = grants
            .lock()
            .unwrap()
            .issue_for(
                CapabilityKind::Inference(InferenceRequest { models: vec![] }),
                ezcap::Scope::allow("state.day_tokens < 1000000"),
                "inference (echo)".to_string(),
                GrantStore::<CapabilityKind>::FOREVER,
                crate::broker::Holder::application("proxy", Some("@ezco/p@0")),
                Vec::new(),
            )
            .expect("issued");
        let child = grants
            .lock()
            .unwrap()
            .narrow_grant(&parent, ezcap::Narrowing::default())
            .expect("narrowed");
        let providers = Arc::new(Providers::new(vec![echo_config()], Some(db.clone())));
        let (complete, _) =
            InferenceProvider::new(grants.clone(), Arc::clone(&providers)).native_for_grants();
        let calls = 8;
        for token in [&parent, &child].iter().cycle().take(calls) {
            drain(
                complete((*token).clone(), request(HELLO, 10))
                    .await
                    .expect("admitted"),
            )
            .await;
        }
        GrantStore::flushed(&grants)
            .await
            .expect("the store takes writes");
        let stored = Providers::day_tokens(&db, "echo", today())
            .await
            .expect("the day reads");
        assert_eq!(
            stored,
            HELLO_REAL * calls as i64,
            "the day's spend, as stored"
        );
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
        me.providers
            .add_day_spent("echo", day, 1000 - 6 - HELLO_RESERVED);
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

        // 945 + 49 is under 1000; the second child's 994 + 49 is not.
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
        assert_eq!(counter(&grants, &parent, "day_tokens"), HELLO_RESERVED);
        assert_eq!(counter(&grants, &children[1], "day_tokens"), HELLO_RESERVED);
        let _third = call(&children[2], next).expect("98 < 1000");
        assert_eq!(counter(&grants, &parent, "day_tokens"), 2 * HELLO_RESERVED);
        assert_eq!(
            counter(&grants, &children[2], "day_tokens"),
            2 * HELLO_RESERVED
        );
    }

    /// A narrowed child's calls are reserved against its parent's budget
    /// too: the parent's clause refuses once the lineage's reservations
    /// reach it, though the child's own counter is still under.
    #[tokio::test]
    async fn a_narrowed_childs_call_reserves_against_its_parent() {
        let grants = GrantStore::shared();
        let parent = inference_grant(
            &grants,
            &format!("state.tokens < {}", 3 * HELLO_RESERVED + 1),
        );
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
            .expect("98 < 148 on the parent");
        let third = complete(child.clone(), request(HELLO, 10))
            .await
            .expect("147 < 148 on the parent");
        assert_eq!(counter(&grants, &parent, "tokens"), 3 * HELLO_RESERVED);
        assert_eq!(counter(&grants, &child, "tokens"), 2 * HELLO_RESERVED);
        let refused = complete(child.clone(), request(HELLO, 10))
            .await
            .err()
            .expect("the parent's 196 is over its budget, the child's 147 is not");
        assert!(refused.contains("out of scope"), "{refused}");

        for stream in [first, second, third] {
            drain(stream).await;
        }
        assert_eq!(counter(&grants, &parent, "tokens"), 3 * HELLO_REAL);
        assert_eq!(counter(&grants, &child, "tokens"), 2 * HELLO_REAL);
    }

    // --------------------------------------------------------------------------
    // A stand-in provider (host review, second round)
    // --------------------------------------------------------------------------

    /// What the stand-in backend does with one request.
    enum Script {
        /// Answer with these SSE `data:` payloads, then close.
        Answer(Vec<String>),
        /// Send these, then repeat the last one every 10 ms until the client
        /// goes away (a model that keeps thinking).
        Keep(Vec<String>),
        /// Answer with this HTTP status and no stream, with a `retry-after`
        /// of so many seconds when given (M4 D, E).
        Refuse(u16, Option<u64>),
        /// Answer 400 with this body.
        RefuseWith(String),
    }

    /// An Anthropic Messages backend on loopback, for what `echo` never
    /// does: bill more than was reserved, report input at `message_start`
    /// and keep generating after the caller left. `script` sees each
    /// request's JSON body. `closed` is set once a `Keep` answer's client
    /// has gone away.
    struct StandIn {
        config: ProviderConfig,
        closed: Arc<std::sync::atomic::AtomicBool>,
    }

    async fn stand_in(
        script: impl Fn(&serde_json::Value) -> Script + Send + Sync + 'static,
    ) -> StandIn {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let closed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let script = Arc::new(script);
        let flag = closed.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let script = script.clone();
                let flag = flag.clone();
                tokio::spawn(async move {
                    // The request: headers, then a body of Content-Length.
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 8192];
                    let head_end = loop {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(at) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break at + 4;
                        }
                    };
                    let head = String::from_utf8_lossy(&buf[..head_end]).to_lowercase();
                    let length: usize = head
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:"))
                        .and_then(|v| v.trim().parse().ok())
                        .unwrap_or(0);
                    while buf.len() < head_end + length {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let body: serde_json::Value =
                        serde_json::from_slice(&buf[head_end..head_end + length])
                            .unwrap_or_default();
                    let answer = script(&body);
                    if let Script::RefuseWith(text) = &answer {
                        let refusal = format!(
                            "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}",
                            text.len()
                        );
                        let _ = socket.write_all(refusal.as_bytes()).await;
                        return;
                    }
                    if let Script::Refuse(status, retry_after) = &answer {
                        let text = r#"{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}"#;
                        let retry =
                            retry_after.map_or(String::new(), |s| format!("retry-after: {s}\r\n"));
                        let refusal = format!(
                            "HTTP/1.1 {status} Refused\r\ncontent-type: application/json\r\n{retry}content-length: {}\r\nconnection: close\r\n\r\n{text}",
                            text.len()
                        );
                        let _ = socket.write_all(refusal.as_bytes()).await;
                        return;
                    }
                    let header = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n";
                    if socket.write_all(header.as_bytes()).await.is_err() {
                        return;
                    }
                    let event = |data: &str| format!("data: {data}\n\n");
                    match answer {
                        Script::Answer(events) => {
                            for e in events {
                                let _ = socket.write_all(event(&e).as_bytes()).await;
                            }
                        }
                        Script::Refuse(..) | Script::RefuseWith(_) => {}
                        Script::Keep(events) => {
                            for e in &events {
                                let _ = socket.write_all(event(e).as_bytes()).await;
                            }
                            let last = events.last().cloned().unwrap_or_default();
                            // Until a write fails: the client closed. Bounded,
                            // so a client that never closes ends the test.
                            for _ in 0..1000 {
                                tokio::time::sleep(Duration::from_millis(10)).await;
                                if socket.write_all(event(&last).as_bytes()).await.is_err()
                                    || socket.flush().await.is_err()
                                {
                                    flag.store(true, std::sync::atomic::Ordering::SeqCst);
                                    return;
                                }
                            }
                        }
                    }
                });
            }
        });
        StandIn {
            config: ProviderConfig {
                name: "stand-in".to_string(),
                kind: ProviderKind::Anthropic,
                base_url: format!("http://{addr}"),
                api_key: "not a key".to_string(),
                models: vec!["stand-in".to_string()],
                max_output: crate::providers::DEFAULT_MAX_OUTPUT,
            },
            closed,
        }
    }

    /// An Anthropic answer: `message_start` with `input`, one text delta,
    /// `message_delta` with `output`, `message_stop`.
    fn answer(input: u64, output: u64) -> Script {
        Script::Answer(vec![
            format!(
                r#"{{"type":"message_start","message":{{"usage":{{"input_tokens":{input},"output_tokens":1}}}}}}"#
            ),
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}"#
                .to_string(),
            format!(
                r#"{{"type":"message_delta","delta":{{"stop_reason":"end_turn"}},"usage":{{"output_tokens":{output}}}}}"#
            ),
            r#"{"type":"message_stop"}"#.to_string(),
        ])
    }

    /// A tokenizer as hostile as the review assumes: a token for every byte
    /// of the text and of the role, and four for each message's framing
    /// (OpenAI documents three or four), plus three to prime the reply.
    fn hostile_bill(body: &serde_json::Value) -> u64 {
        let messages = body["messages"].as_array().cloned().unwrap_or_default();
        let text: usize = messages
            .iter()
            .map(|m| {
                m["role"].as_str().map_or(0, str::len) + m["content"].as_str().map_or(0, str::len)
            })
            .sum::<usize>()
            + body["system"][0]["text"].as_str().map_or(0, str::len);
        (text + 4 * messages.len() + 3) as u64
    }

    /// About a thousand alternating one-byte turns, `max-tokens` 1: the
    /// review's case (it used 3,000, which the message cap now refuses).
    fn alternating(turns: usize) -> ClientRequest {
        ClientRequest {
            model: "stand-in".to_string(),
            messages: (0..turns)
                .map(|i| ClientMessage {
                    role: if i % 2 == 0 { "user" } else { "assistant" }.to_string(),
                    content: "a".to_string(),
                    tool_calls: vec![],
                    tool_call_id: None,
                })
                .collect(),
            tools: vec![],
            max_tokens: 1,
            temperature: None,
            system: None,
        }
    }

    /// Host review E1: a reservation is at least what the call is billed,
    /// even by a tokenizer that charges a token a byte, so under
    /// `state.tokens < 100000` the calls admitted at once are bounded by
    /// what they will be billed, not by a third of their bytes.
    #[tokio::test]
    async fn a_reservation_covers_what_a_hostile_tokenizer_bills() {
        let backend = stand_in(|body| answer(hostile_bill(body), 1)).await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();

        let request = alternating(1000);
        let billed = i64::try_from(hostile_bill(&serde_json::json!({
            "messages": request.messages.iter().map(|m| serde_json::json!({"role": m.role, "content": m.content})).collect::<Vec<_>>(),
        })))
        .unwrap()
            + 1;
        let reserved = Reservation::of(&request, DEFAULT_MAX_OUTPUT).total();
        assert!(reserved >= billed, "reserved {reserved}, billed {billed}");

        let calls = (0..30).map(|_| complete(token.clone(), alternating(1000)));
        let admitted: Vec<_> = futures::future::join_all(calls)
            .await
            .into_iter()
            .filter_map(Result::ok)
            .collect();
        assert!(!admitted.is_empty());
        let in_flight = i64::try_from(admitted.len()).unwrap();
        assert!(
            in_flight * billed < 100_000,
            "{in_flight} admitted at once, each billed {billed}"
        );
        for stream in admitted {
            drain(stream).await;
        }
        assert_eq!(counter(&grants, &token, "tokens"), in_flight * billed);
    }

    /// Host review E1: the host caps a request before anything is reserved:
    /// at most [`MAX_MESSAGES`] messages and [`MAX_REQUEST_BYTES`] bytes.
    #[tokio::test]
    async fn requests_past_the_caps_are_refused_before_reserving() {
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), echo()).native_for_grants();

        let mut many = alternating(MAX_MESSAGES + 1);
        many.model = "echo".to_string();
        let refused = complete(token.clone(), many).await.err().expect("too many");
        assert!(refused.contains("at most 1,024 messages"), "{refused}");

        let big = request(&"x".repeat(MAX_REQUEST_BYTES + 1), 1);
        let refused = complete(token.clone(), big).await.err().expect("too big");
        assert!(refused.contains("at most 1 MiB"), "{refused}");
        assert_eq!(counter(&grants, &token, "tokens"), 0, "nothing reserved");
        assert_eq!(counter(&grants, &token, "calls"), 0, "nothing admitted");

        let mut at_cap = alternating(MAX_MESSAGES);
        at_cap.model = "echo".to_string();
        drain(complete(token.clone(), at_cap).await.expect("at the cap")).await;
    }

    /// M4 C: a budget counts every token the provider processed: the
    /// prompt fresh, written to the cache or read from it, and the output.
    /// A completion answered with 12 fresh input tokens, 700 read from the
    /// cache and 30 output moves `state.tokens` and `state.day_tokens` by
    /// 742; and the request's system prompt went out marked for the cache.
    #[tokio::test]
    async fn a_budget_counts_the_prompt_read_from_the_cache() {
        let seen = Arc::new(Mutex::new(serde_json::Value::Null));
        let saw = seen.clone();
        let backend = stand_in(move |body| {
            *saw.lock().unwrap() = body.clone();
            Script::Answer(vec![
                r#"{"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":0,"cache_read_input_tokens":700,"output_tokens":1}}}"#.to_string(),
                r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}"#.to_string(),
                r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":30}}"#.to_string(),
                r#"{"type":"message_stop"}"#.to_string(),
            ])
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        let request = ClientRequest {
            system: Some("You label feed items.".to_string()),
            ..stand_in_request(64)
        };
        drain(complete(token.clone(), request).await.expect("admitted")).await;
        assert_eq!(counter(&grants, &token, "tokens"), 12 + 700 + 30);
        assert_eq!(counter(&grants, &token, "day_tokens"), 12 + 700 + 30);
        assert_eq!(
            seen.lock().unwrap()["system"],
            serde_json::json!([{"type": "text", "text": "You label feed items.", "cache_control": {"type": "ephemeral"}}])
        );
    }

    /// The kinds of the frames a completion's stream carried, in order.
    async fn kinds(stream: crate::session::ByteStream) -> Vec<u8> {
        tokio::time::timeout(Duration::from_secs(30), stream.collect::<Vec<_>>())
            .await
            .expect("the completion ends")
            .iter()
            .filter_map(|frame| frame.first().copied())
            .collect()
    }

    /// M4 D: a call the provider refused with an HTTP status, no byte of a
    /// stream read, is charged nothing: `state.tokens` and
    /// `state.day_tokens` do not move, and a following call under a budget
    /// that fits one call is admitted. (A 429 is waited out twice first,
    /// E, and refused in the end.)
    #[tokio::test]
    async fn a_call_the_provider_refused_with_a_status_is_charged_nothing() {
        for status in [429, 500, 401] {
            let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let seen = asked.clone();
            let backend = stand_in(move |_| {
                if seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) < 3 {
                    Script::Refuse(status, None)
                } else {
                    answer(5, 5)
                }
            })
            .await;
            let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
            let grants = GrantStore::shared();
            // Room for one call's reservation, not for two.
            let token =
                inference_grant(&grants, &format!("state.tokens < {}", HELLO_RESERVED + 10));
            let (complete, _) =
                InferenceProvider::new(grants.clone(), providers).native_for_grants();
            let refused = kinds(
                complete(token.clone(), stand_in_request(10))
                    .await
                    .expect("admitted"),
            )
            .await;
            assert_eq!(refused, vec![2], "HTTP {status}: an error frame");
            assert_eq!(counter(&grants, &token, "tokens"), 0, "HTTP {status}");
            assert_eq!(counter(&grants, &token, "day_tokens"), 0, "HTTP {status}");
            // Asked until it answers: 429 three times (E), the others once.
            while asked.load(std::sync::atomic::Ordering::SeqCst) < 3 {
                drain(
                    complete(token.clone(), stand_in_request(10))
                        .await
                        .expect("admitted"),
                )
                .await;
                assert_eq!(counter(&grants, &token, "tokens"), 0, "HTTP {status}");
            }
            let answered = complete(token.clone(), stand_in_request(10))
                .await
                .expect("a call that fits is admitted");
            drain(answered).await;
            assert_eq!(counter(&grants, &token, "tokens"), 10, "HTTP {status}");
        }
    }

    /// m102 H1: a refusal that is the request's doing (every 4xx but 401,
    /// 403 and 429: an empty message list, a bad tool schema, a body too
    /// large) is charged the estimate, as before M4: free, a caller with a
    /// tiny budget could send such requests for ever. Those of the
    /// provider or the operator (401, 403, 429, 529, every 5xx, a refused
    /// redirect) are free. Each refused call is still counted in
    /// `state.calls`.
    #[tokio::test]
    async fn a_request_the_provider_refuses_as_bad_is_charged_the_estimate() {
        for (status, free) in [
            (400, false),
            (413, false),
            (422, false),
            (404, false),
            (401, true),
            (403, true),
            (407, false),
            (408, false),
            (500, true),
            (503, true),
            (302, true),
        ] {
            let backend = stand_in(move |_| Script::Refuse(status, None)).await;
            let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
            let grants = GrantStore::shared();
            let token = inference_grant(&grants, "state.tokens < 100000000");
            let (complete, _) =
                InferenceProvider::new(grants.clone(), providers).native_for_grants();
            let frames = kinds(
                complete(token.clone(), stand_in_request(10))
                    .await
                    .expect("admitted"),
            )
            .await;
            assert_eq!(frames, vec![2], "HTTP {status}: an error frame");
            let want = if free {
                0
            } else {
                Reservation::of(&stand_in_request(10), DEFAULT_MAX_OUTPUT).input
            };
            assert_eq!(counter(&grants, &token, "tokens"), want, "HTTP {status}");
            assert_eq!(
                counter(&grants, &token, "day_tokens"),
                want,
                "HTTP {status}"
            );
            assert_eq!(
                counter(&grants, &token, "calls"),
                1,
                "HTTP {status}: counted as a call"
            );
        }
    }

    /// m9 M4 fix 4: a refusal's body is read to 64 KiB at most: a provider
    /// (or what stands at a custom `base_url`) answering a 400 with a
    /// megabyte gives an error frame of the cap and the status line.
    #[tokio::test]
    async fn a_refusals_body_is_read_to_64_kib_at_most() {
        let backend = stand_in(|_| Script::RefuseWith("x".repeat(1 << 20))).await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        let frames: Vec<Bytes> = tokio::time::timeout(
            Duration::from_secs(30),
            complete(token, stand_in_request(10))
                .await
                .expect("admitted")
                .collect::<Vec<_>>(),
        )
        .await
        .expect("the completion ends");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0][0], 2, "an error frame");
        let len = frames[0].len() - 5;
        assert!((64 * 1024..64 * 1024 + 200).contains(&len), "{len} bytes");
    }

    /// m102 H1, the host's test: a loop of 400s (a request the provider
    /// calls bad) runs a budget of a few calls' estimates out, and the
    /// gate then refuses for the budget.
    #[tokio::test]
    async fn a_loop_of_bad_requests_runs_the_budget_out() {
        let backend = stand_in(|_| Script::Refuse(400, None)).await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let each = Reservation::of(&stand_in_request(10), DEFAULT_MAX_OUTPUT);
        let token = inference_grant(&grants, &format!("state.tokens < {}", 4 * each.total()));
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        let mut admitted = 0;
        let refused = loop {
            match complete(token.clone(), stand_in_request(10)).await {
                Ok(stream) => {
                    drain(stream).await;
                    admitted += 1;
                    assert!(admitted < 100, "a budget of four estimates never ran out");
                }
                Err(refused) => break refused,
            }
        };
        assert!(admitted >= 4, "{admitted} admitted");
        assert!(refused.contains("budget spent"), "{refused}");
    }

    /// m9 M4 fix 1: free in tokens, a call refused for rate is still a
    /// call: `state.calls` bounds a flood of them.
    #[tokio::test]
    async fn a_flood_of_free_refusals_is_bounded_by_calls() {
        let backend = stand_in(|_| Script::Refuse(401, None)).await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.calls < 2");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        for _ in 0..2 {
            drain(
                complete(token.clone(), stand_in_request(10))
                    .await
                    .expect("admitted"),
            )
            .await;
        }
        assert_eq!(counter(&grants, &token, "tokens"), 0);
        assert!(
            complete(token.clone(), stand_in_request(10)).await.is_err(),
            "the third is past the clause"
        );
    }

    /// m9 M4 fix 2: a 429 marks the call refused while it waits; the resend
    /// that then streams must clear it, or a stream cut after
    /// `message_start` would be charged nothing.
    #[tokio::test]
    async fn a_retried_call_cut_after_message_start_is_charged_the_reported_input() {
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = asked.clone();
        let backend = stand_in(move |_| {
            if seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                Script::Refuse(429, None)
            } else {
                Script::Answer(vec![
                    r#"{"type":"message_start","message":{"usage":{"input_tokens":5000,"output_tokens":1}}}"#.to_string(),
                ])
            }
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        drain(
            complete(token.clone(), stand_in_request(10))
                .await
                .expect("admitted"),
        )
        .await;
        let charged = counter(&grants, &token, "tokens");
        assert!((5000..=5010).contains(&charged), "charged {charged}");
        assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    /// M4 D, what stays: a stream the provider cut after `message_start`
    /// (the provider may have billed) is charged its estimate, at least
    /// the input it reported.
    #[tokio::test]
    async fn a_stream_cut_after_message_start_is_still_charged() {
        let backend = stand_in(|_| {
            Script::Answer(vec![
                r#"{"type":"message_start","message":{"usage":{"input_tokens":5000,"output_tokens":1}}}"#.to_string(),
            ])
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        drain(
            complete(token.clone(), stand_in_request(10))
                .await
                .expect("admitted"),
        )
        .await;
        let charged = counter(&grants, &token, "tokens");
        assert!((5000..=5010).contains(&charged), "charged {charged}");
    }

    /// M4 E: a 429 before any output is asked again; the call that then
    /// answers is one completion, charged its usage once.
    #[tokio::test]
    async fn a_rate_limit_then_an_answer_is_one_completion_charged_once() {
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = asked.clone();
        let backend = stand_in(move |_| {
            if seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                Script::Refuse(429, None)
            } else {
                answer(12, 30)
            }
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        let frames = kinds(
            complete(token.clone(), stand_in_request(64))
                .await
                .expect("admitted"),
        )
        .await;
        assert_eq!(frames, vec![0, 1], "text, then usage");
        assert_eq!(counter(&grants, &token, "tokens"), 42);
        assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    /// M4 E: three 429s (a `retry-after` of 30 s each, waited at most the
    /// cap): the error frame, nothing charged, three requests seen.
    #[tokio::test]
    async fn a_rate_limit_that_holds_is_asked_three_times_and_charged_nothing() {
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = asked.clone();
        let backend = stand_in(move |_| {
            seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Script::Refuse(529, Some(30))
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        let started = std::time::Instant::now();
        let frames = kinds(
            complete(token.clone(), stand_in_request(64))
                .await
                .expect("admitted"),
        )
        .await;
        // Two waits of 30 s would be a minute; the cap makes it seconds.
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(frames, vec![2]);
        assert_eq!(counter(&grants, &token, "tokens"), 0);
        assert_eq!(counter(&grants, &token, "day_tokens"), 0);
        assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 3);
    }

    /// What was true and untested: a thinking model's thinking is in its
    /// `output_tokens`, with no text frame for it, and is charged.
    #[tokio::test]
    async fn thinking_is_charged_though_no_text_carries_it() {
        let backend = stand_in(|_| {
            Script::Answer(vec![
                r#"{"type":"message_start","message":{"usage":{"input_tokens":30,"output_tokens":1}}}"#.to_string(),
                r#"{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}"#.to_string(),
                r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"The user wants labels."}}"#.to_string(),
                r#"{"type":"content_block_stop","index":0}"#.to_string(),
                r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":212}}"#.to_string(),
                r#"{"type":"message_stop"}"#.to_string(),
            ])
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        drain(
            complete(token.clone(), stand_in_request(512))
                .await
                .expect("admitted"),
        )
        .await;
        assert_eq!(counter(&grants, &token, "tokens"), 30 + 212);
        assert_eq!(counter(&grants, &token, "day_tokens"), 30 + 212);
    }

    fn stand_in_request(max_tokens: u32) -> ClientRequest {
        ClientRequest {
            model: "stand-in".to_string(),
            ..request(HELLO, max_tokens)
        }
    }

    /// Host review E2: a stream dropped after `message_start` is charged the
    /// input the provider reported there, not the (smaller) reservation's
    /// estimate; and dropping it stops the provider's body, so a model that
    /// keeps thinking is not paid for after the caller left.
    #[tokio::test]
    async fn a_stream_dropped_after_message_start_is_charged_the_reported_input_and_stops() {
        let backend = stand_in(|_| {
            Script::Keep(vec![
                r#"{"type":"message_start","message":{"usage":{"input_tokens":50000,"output_tokens":1}}}"#.to_string(),
                r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}"#.to_string(),
                r#"{"type":"content_block_delta","index":1,"delta":{"type":"thinking_delta","thinking":"and more"}}"#.to_string(),
            ])
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();

        let mut out = complete(token.clone(), stand_in_request(10))
            .await
            .expect("admitted");
        tokio::time::timeout(Duration::from_secs(10), out.next())
            .await
            .expect("the first delta comes")
            .expect("a frame");
        drop(out);

        // The provider's body is dropped: the stand-in sees its client go.
        tokio::time::timeout(Duration::from_secs(5), async {
            while !backend.closed.load(std::sync::atomic::Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the provider stopped being read");
        // Settled at the reported input, and at most the output reserved.
        tokio::time::timeout(Duration::from_secs(5), async {
            while counter(&grants, &token, "tokens") == HELLO_RESERVED {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("settled");
        let charged = counter(&grants, &token, "tokens");
        assert!(
            (50_000..=50_000 + 10).contains(&charged),
            "charged {charged}"
        );
    }

    /// Host review E2: a provider error after `message_start` is charged
    /// the input reported there when it is more than the reservation's.
    #[tokio::test]
    async fn a_provider_error_after_message_start_is_charged_the_reported_input() {
        let backend = stand_in(|_| {
            Script::Answer(vec![
                r#"{"type":"message_start","message":{"usage":{"input_tokens":5000,"output_tokens":3}}}"#.to_string(),
                r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#.to_string(),
            ])
        })
        .await;
        let providers = Arc::new(Providers::new(vec![backend.config.clone()], None));
        let grants = GrantStore::shared();
        let token = inference_grant(&grants, "state.tokens < 100000000");
        let (complete, _) = InferenceProvider::new(grants.clone(), providers).native_for_grants();
        drain(
            complete(token.clone(), stand_in_request(10))
                .await
                .expect("admitted"),
        )
        .await;
        assert_eq!(counter(&grants, &token, "tokens"), 5000 + 3);
    }
}
