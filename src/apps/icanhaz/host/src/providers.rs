// SPDX-License-Identifier: AGPL-3.0-only
//! Inference providers: the backends the host is configured with, their
//! credentials, and streaming clients for them. A caller never sees any of
//! this; it holds a grant and names a model, and the model name picks the
//! provider.
//!
//! Two real backends and one loopback:
//! - `openai`: any OpenAI-compatible chat-completions endpoint (Ollama, LM
//!   Studio, OpenRouter, vLLM, OpenAI itself).
//! - `anthropic`: the Anthropic Messages API.
//! - `echo`: streams the last user message back, with a usage record sized to
//!   it. For demos without keys, and for tests.
//!
//! Configuration comes from the store (`inference/<name>` owners in the
//! generic `configuration` table, declared by [`Providers::declared`]) and from the
//! environment (`ICANHAZ_ANTHROPIC_API_KEY`, `ICANHAZ_OPENAI_API_KEY` with
//! `ICANHAZ_OPENAI_BASE_URL` and `ICANHAZ_OPENAI_MODELS`, `ICANHAZ_ECHO=1`);
//! environment entries let a headless daemon serve inference with no store.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU16, AtomicU64, AtomicUsize};
use std::sync::{Arc, Mutex, RwLock};

use futures::Stream;
use serde::{Deserialize, Serialize};
use tokio_stream::wrappers::UnboundedReceiverStream;
use wit_bindgen_wrpc::bytes::Bytes;

use crate::configuration::{Declared, Field, InputType, UserInput, Value};
use crate::store::Store;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    OpenAi,
    Anthropic,
    Echo,
}

impl ProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ProviderKind::OpenAi => "openai",
            ProviderKind::Anthropic => "anthropic",
            ProviderKind::Echo => "echo",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "openai" => Some(ProviderKind::OpenAi),
            "anthropic" => Some(ProviderKind::Anthropic),
            "echo" => Some(ProviderKind::Echo),
            _ => None,
        }
    }
}

/// One configured backend. `api_key` is a secret: redacted in `Debug`, never
/// serialised by the daemon's own APIs.
#[derive(Clone)]
pub struct ProviderConfig {
    pub name: String,
    pub kind: ProviderKind,
    pub base_url: String,
    pub api_key: String,
    /// The models this provider serves. A request names one of these.
    pub models: Vec<String>,
    /// The most output tokens one call through this backend may ask for: a
    /// request's `max-tokens` is clamped to it, reserved at it and sent it,
    /// so the requester does not size its own reservation without bound.
    /// One figure for the backend's every model (TODO: per model, when a
    /// backend serves models with very different limits).
    pub max_output: u32,
}

/// What a provider task has reported beside its frames (see
/// [`Providers::complete`]).
#[derive(Debug, Default)]
pub struct Progress {
    /// Output bytes generated that no frame carries.
    pub unseen: AtomicUsize,
    /// Input tokens the provider reported (0 until it does).
    pub input: AtomicU64,
    /// Output tokens the provider reported so far.
    pub output: AtomicU64,
    /// The HTTP status the provider refused the call with, before any byte
    /// of a stream was read (0: not refused). Set in the one place each
    /// backend checks the status ([`refused`]); the hold then charges
    /// nothing (M4 D).
    pub refused: AtomicU16,
}

/// [`ProviderConfig::max_output`] when the configuration leaves it unset.
pub const DEFAULT_MAX_OUTPUT: u32 = 16_384;

impl std::fmt::Debug for ProviderConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProviderConfig")
            .field("name", &self.name)
            .field("kind", &self.kind)
            .field("base_url", &self.base_url)
            .field("api_key", &"[REDACTED]")
            .field("models", &self.models)
            .field("max_output", &self.max_output)
            .finish()
    }
}

/// A tool the model may call (`inference.tool`). `parameters` is JSON Schema text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tool {
    pub name: String,
    pub description: String,
    pub parameters: String,
}

/// A call the model made (`inference.tool-call`). `arguments` is JSON text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

/// One chat turn (`inference.message`).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Message {
    /// `system`, `user`, `assistant` or `tool`.
    pub role: String,
    pub content: String,
    /// Calls an `assistant` turn made.
    pub tool_calls: Vec<ToolCall>,
    /// For a `tool` turn: the call it answers.
    pub tool_call_id: Option<String>,
}

impl Message {
    pub fn new(role: &str, content: &str) -> Self {
        Message {
            role: role.to_string(),
            content: content.to_string(),
            ..Default::default()
        }
    }
}

/// A completion request, provider-agnostic.
#[derive(Debug, Clone, Default)]
pub struct Request {
    pub model: String,
    pub messages: Vec<Message>,
    /// Tools the model may call this turn.
    pub tools: Vec<Tool>,
    /// `0` = the provider's default.
    pub max_tokens: u32,
    pub temperature: Option<f32>,
    pub system: Option<String>,
}

/// One frame of a streamed completion. See `inference.wit` for the wire form.
#[derive(Debug, Clone, PartialEq)]
pub enum Frame {
    Text(String),
    /// What the call processed (M4 C, "What a budget counts" in
    /// `docs/agent-2026-11-13/inference.md`): `input_tokens` is the whole
    /// prompt, fresh, written to the provider's cache or read from it (as
    /// an OpenAI-compatible backend's `prompt_tokens` is); `output_tokens`
    /// what was generated, thinking included. The two cache figures are the
    /// parts of `input_tokens` that were written and read, so the cost can
    /// be told afterwards; zero for a backend that reports none.
    Usage {
        input_tokens: u64,
        output_tokens: u64,
        cache_write_tokens: u64,
        cache_read_tokens: u64,
    },
    Error(String),
    /// The model stopped to call a tool; the caller runs it and continues
    /// with a `tool` turn. A usage frame still follows.
    ToolCall(ToolCall),
}

impl Frame {
    /// A usage frame with no cache figures.
    pub fn usage(input_tokens: u64, output_tokens: u64) -> Self {
        Frame::Usage {
            input_tokens,
            output_tokens,
            cache_write_tokens: 0,
            cache_read_tokens: 0,
        }
    }

    /// `[kind: u8] [len: u32 BE] [payload]`.
    ///
    /// The usage payload carries the cache figures as two more keys, only
    /// when they are not zero: every decoder of it (annotate-core's
    /// `frames.rs`, an application's reader of the usage payload, the web
    /// client, the remote path's `FrameDecoder`; the client crate passes
    /// the bytes on) reads the keys it knows and ignores the rest, and a
    /// backend without a cache sends the payload byte for byte as before.
    pub fn encode(&self) -> Bytes {
        let (kind, payload): (u8, String) = match self {
            Frame::Text(t) => (0, t.clone()),
            Frame::Usage {
                input_tokens,
                output_tokens,
                cache_write_tokens,
                cache_read_tokens,
            } => {
                let mut usage =
                    format!("{{\"input_tokens\":{input_tokens},\"output_tokens\":{output_tokens}");
                if *cache_write_tokens > 0 {
                    usage.push_str(&format!(",\"cache_write_tokens\":{cache_write_tokens}"));
                }
                if *cache_read_tokens > 0 {
                    usage.push_str(&format!(",\"cache_read_tokens\":{cache_read_tokens}"));
                }
                usage.push('}');
                (1, usage)
            }
            Frame::Error(e) => (2, e.clone()),
            Frame::ToolCall(call) => (3, serde_json::to_string(call).unwrap_or_default()),
        };
        let bytes = payload.as_bytes();
        let mut buf = Vec::with_capacity(5 + bytes.len());
        buf.push(kind);
        buf.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
        buf.extend_from_slice(bytes);
        Bytes::from(buf)
    }

    /// Tokens this frame charges: the sum of a usage record, else zero.
    pub fn tokens(&self) -> i64 {
        match self {
            Frame::Usage {
                input_tokens,
                output_tokens,
                ..
            } => i64::try_from(input_tokens.saturating_add(*output_tokens)).unwrap_or(i64::MAX),
            _ => 0,
        }
    }
}

/// The HTTP client backends are reached through.
///
/// Roots: the bundled Mozilla set (webpki-roots) and, added to it, the
/// machine's native store as `rustls-native-certs` finds it: the PEM file in
/// `SSL_CERT_FILE` (or the directories in `SSL_CERT_DIR`) when set, else the
/// platform's store (`/etc/ssl/certs` and the like). Both, so a user whose
/// traffic goes through a TLS-inspecting proxy that their system trusts
/// (a filtering proxy is one) reaches their backend, and a machine with no usable
/// store still reaches the public ones. Proxies: reqwest's system proxy
/// (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, either case), which
/// a default builder keeps on.
///
/// A native store that yields certificates but none valid makes the builder
/// fail; the daemon then warns and keeps the bundled roots alone rather than
/// serve no inference at all.
///
/// Redirects are not followed (critique of B, 1): reqwest drops only
/// `Authorization` and cookies when a redirect changes host, so a base
/// answering `302` to another host (or from https to http) would take an
/// Anthropic `x-api-key` with it. No provider needs one: a base URL is
/// the API's own; a wrong one now fails with the status
/// ([`redirect_refused`]) instead of being followed.
pub fn http_client() -> reqwest::Client {
    let builder = || reqwest::Client::builder().redirect(reqwest::redirect::Policy::none());
    match builder().build() {
        Ok(client) => client,
        Err(e) => {
            tracing::warn!(error = %e, "the native certificate store is unusable; trusting the bundled roots only");
            builder()
                .tls_built_in_native_certs(false)
                .build()
                .expect("a client over the bundled roots alone builds: they are compiled in")
        }
    }
}

/// Where a redirect pointed, as a host (and port) only: never the path,
/// the query or the body, which are the provider's own strings.
pub fn redirect_host(response: &reqwest::Response) -> String {
    response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|l| l.to_str().ok())
        .and_then(|l| response.url().join(l).ok())
        .and_then(|u| {
            u.host_str()
                .map(|h| u.port().map_or(h.to_string(), |p| format!("{h}:{p}")))
        })
        .unwrap_or_else(|| "an address it did not give".to_string())
}

// ==============================================================================
// Sending a request: a rate limit waited out (M4 E)
// ==============================================================================

/// How many times a 429 or 529 is asked again before it is the answer.
const RETRIES: u32 = 2;

/// The waits before the first and the second retry, and the most a
/// `retry-after` is waited. Short in tests, so a test waits what the code
/// waits and no more.
#[cfg(not(test))]
const WAITS: [std::time::Duration; 3] = [
    std::time::Duration::from_millis(500),
    std::time::Duration::from_millis(1500),
    std::time::Duration::from_secs(3),
];
#[cfg(test)]
const WAITS: [std::time::Duration; 3] = [
    std::time::Duration::from_millis(5),
    std::time::Duration::from_millis(15),
    std::time::Duration::from_millis(30),
];

/// The wait before retry `attempt` (0, then 1): the `retry-after` header
/// when it is a number of seconds, at most the cap; else the fixed wait.
/// Each with up to half again of jitter (`jitter` in 0..1), so callers
/// refused together do not come back together.
fn retry_wait(attempt: u32, retry_after: Option<&str>, jitter: f64) -> std::time::Duration {
    let [first, second, cap] = WAITS;
    let base = retry_after
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(|seconds| std::time::Duration::from_secs(seconds).min(cap))
        .unwrap_or(if attempt == 0 { first } else { second });
    base.mul_f64(1.0 + jitter.clamp(0.0, 1.0) / 2.0)
}

/// Send `request`, and on a 429 (rate limited) or 529 (overloaded), which
/// come before any output and mean "again in a moment", wait and send it
/// again, at most [`RETRIES`] times: at most 9 s of waits (each at most the
/// 3 s cap, plus up to half again of jitter, twice). No retry for any
/// other status, nor once a stream has started (the caller reads the
/// response; this returns before a byte of it is read), nor once the
/// caller has gone. Any status but success in the end is [`refused`],
/// charged as [`refusal_is_free`] says.
pub async fn send(
    name: &str,
    request: reqwest::RequestBuilder,
    tx: &Sink,
    progress: &Progress,
) -> Result<reqwest::Response, String> {
    use std::sync::atomic::Ordering::Relaxed;
    let mut attempt = 0;
    loop {
        // A request about to be sent may be billed: not refused (yet).
        progress.refused.store(0, Relaxed);
        // The caller gone while this waited (m102 H4): its relay may have
        // settled already on the refusal before, as nothing charged, so
        // nothing more is sent. Checked after the flag is cleared: a relay
        // that settles after this check reads it cleared and charges the
        // estimate for the request sent below.
        if tx.is_closed() {
            return Err(format!("{name}: the caller went away"));
        }
        let this = request
            .try_clone()
            .ok_or_else(|| format!("{name}: the request cannot be sent again"))?;
        let response = this.send().await.map_err(|e| format!("{name}: {e}"))?;
        let status = response.status().as_u16();
        if response.status().is_success() {
            return Ok(response);
        }
        if !matches!(status, 429 | 529) || attempt >= RETRIES {
            return Err(refused(name, response, progress).await);
        }
        // Refused so far: a caller that leaves during the wait pays nothing.
        progress.refused.store(status, Relaxed);
        let retry_after = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let [a, b, ..] = uuid::Uuid::new_v4().into_bytes();
        let jitter = f64::from(u16::from_le_bytes([a, b])) / f64::from(u16::MAX);
        let wait = retry_wait(attempt, retry_after.as_deref(), jitter);
        tracing::debug!(
            provider = name,
            status,
            ?wait,
            "provider busy: asking again"
        );
        drop(response);
        // The caller leaving during the wait needs no arm here:
        // `Providers::complete` drops this future when the sink closes.
        tokio::time::sleep(wait).await;
        attempt += 1;
    }
}

/// Whether a provider's refusal with `status`, before any byte of a stream,
/// costs the call nothing (m102 H1): only when it is the provider's or the
/// operator's doing, never the request's.
///
/// | status | charged | whose doing |
/// |---|---|---|
/// | 429, 529 | nothing | the provider's rate limit, its overload |
/// | every 5xx | nothing | the provider's outage |
/// | 401, 403 | nothing | the operator's key or account |
/// | a redirect (3xx), refused | nothing | the operator's `base_url` |
/// | every other 4xx (400, 404, 407, 408, 413, 422, …) | the estimate, as before M4 D | the request's: an empty message list, a bad tool schema, a body too large; a caller could send such requests for ever |
pub fn refusal_is_free(status: u16) -> bool {
    matches!(status, 300..=399 | 401 | 403 | 429 | 500..=599)
}

/// A provider's answer that is not a stream (any status but success: a
/// redirect, which is never followed, a 4xx, a 5xx): what to say, and
/// `progress.refused` set to the status. No byte of a stream was read, so
/// the provider billed nothing for the call, and the hold charges nothing
/// (M4 D). The one place each backend checks the status calls this; an
/// error's words are not read for it.
pub async fn refused(name: &str, mut response: reqwest::Response, progress: &Progress) -> String {
    let status = response.status();
    progress
        .refused
        .store(status.as_u16(), std::sync::atomic::Ordering::Relaxed);
    if status.is_redirection() {
        return redirect_refused(name, &response);
    }
    // The body read to [`MAX_REFUSAL_BODY`] at most (critique 4): what
    // stands at a `base_url` can answer an error with any size of body,
    // and it goes into an error frame whole.
    let mut body = Vec::new();
    while body.len() < MAX_REFUSAL_BODY {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let room = MAX_REFUSAL_BODY - body.len();
                body.extend_from_slice(chunk.get(..room.min(chunk.len())).unwrap_or_default());
            }
            Ok(None) | Err(_) => break,
        }
    }
    format!("{name}: HTTP {status}: {}", String::from_utf8_lossy(&body))
}

/// The most of a refusal's body [`refused`] reads: 64 KiB.
const MAX_REFUSAL_BODY: usize = 64 * 1024;

/// The one line for a provider that answered a redirect (any 3xx, 307 and
/// 308 included): the status and the host it pointed to (host B 1).
pub fn redirect_refused(name: &str, response: &reqwest::Response) -> String {
    format!(
        "{name}: HTTP {}: the backend redirected to {}, and icanhaz does not follow redirects (its key would go along): check base_url",
        response.status().as_u16(),
        redirect_host(response)
    )
}

/// The configured providers, an HTTP client, and what each provider has
/// spent today.
pub struct Providers {
    configs: RwLock<Vec<ProviderConfig>>,
    http: reqwest::Client,
    store: Option<Store>,
    /// Tokens spent (and reserved) through each provider, by `(name, day)`:
    /// the figure `state.day_tokens` is set to before every admission.
    /// Kept here, in memory, because admission needs it under the grant
    /// store's lock, which cannot wait on the database; the store's
    /// `budget:<provider>:<day>` row is its durable copy, read once per
    /// provider and day ([`Providers::load_day`]) and advanced by every
    /// change after. This daemon is the only writer of those rows, so the
    /// copy here cannot fall behind them.
    day: Mutex<HashMap<(String, i64), i64>>,
}

impl Providers {
    pub fn new(configs: Vec<ProviderConfig>, store: Option<Store>) -> Self {
        Self {
            configs: RwLock::new(configs),
            http: http_client(),
            store,
            day: Mutex::new(HashMap::new()),
        }
    }

    /// The owner prefix under which providers are configured in the store:
    /// `inference/<name>` with `kind`, `base_url`, `api_key` (secret) and
    /// `models` rows, as `forms.actual-input` values.
    pub const OWNER_PREFIX: &'static str = "inference/";

    /// The configuration one backend is filled in against: the `forms` schema
    /// the consent app renders, registered in the capability registry.
    pub fn declared() -> Declared {
        Declared::new(
            "inference",
            "backend",
            vec![
                Field::new(
                    "kind",
                    InputType::Select(vec!["openai".into(), "anthropic".into(), "echo".into()]),
                    "Backend API: OpenAI-compatible (Ollama, LM Studio, OpenRouter, vLLM), Anthropic, or a loopback for demos.",
                )
                // Where the key is sent (with `base_url`): changing either
                // clears a key not given again (`Field::destination`).
                .destination(),
                Field::new(
                    "base_url",
                    InputType::Str,
                    "Base URL, e.g. http://127.0.0.1:11434/v1 or https://api.anthropic.com",
                )
                .optional()
                .destination(),
                Field::new("api_key", InputType::Secret, "API key, if the backend needs one").optional(),
                Field::new(
                    "models",
                    InputType::Str,
                    "The model names this backend serves, one per line (commas also separate them)",
                )
                .multiline(),
                // Declared with the figure the reader falls back to, so the
                // tray's form shows what is applied and a save stores it (it
                // read blank while 16,384 applied: U4).
                Field::new(
                    "max_output",
                    InputType::Number,
                    "Most output tokens one call may ask for (16,384 by default); larger requests are clamped to it",
                )
                .optional()
                .default(Value::Number(f64::from(DEFAULT_MAX_OUTPUT))),
            ],
        )
    }

    /// Environment entries plus the store's configured providers (the store
    /// wins on a name clash).
    pub async fn load(store: Option<Store>) -> Self {
        let providers = Self::new(Vec::new(), store);
        providers.reload().await;
        providers
    }

    /// Re-read the environment and the store, after configuration changed.
    pub async fn reload(&self) {
        let mut configs = Self::from_env();
        if let Some(store) = &self.store {
            match Self::from_store(store).await {
                Ok(rows) => {
                    for row in rows {
                        configs.retain(|c| c.name != row.name);
                        configs.push(row);
                    }
                }
                Err(e) => tracing::warn!(error = %e, "could not read providers from the store"),
            }
        }
        self.set(configs);
    }

    /// Providers from the store's `inference/<name>` configuration owners.
    pub async fn from_store(store: &Store) -> anyhow::Result<Vec<ProviderConfig>> {
        let mut out = Vec::new();
        for owner in store.owners(Self::OWNER_PREFIX).await? {
            let name = owner
                .strip_prefix(Self::OWNER_PREFIX)
                .unwrap_or(&owner)
                .to_string();
            let rows = store.configuration(&owner).await?;
            let get = |field: &str| -> Option<String> {
                rows.iter().find(|(n, _)| n == field).and_then(|(_, v)| {
                    serde_json::from_value::<Value>(v.clone())
                        .ok()
                        .and_then(|v| v.text().map(str::to_string))
                })
            };
            let Some(kind) = get("kind").and_then(|k| ProviderKind::parse(&k)) else {
                tracing::warn!(owner, "provider has no valid `kind`; skipped");
                continue;
            };
            // A number, positive and at most `u32::MAX`; anything else (unset,
            // zero, a fraction below one) is the default.
            let max_output = rows
                .iter()
                .find(|(n, _)| n == "max_output")
                .and_then(|(_, v)| serde_json::from_value::<Value>(v.clone()).ok())
                .and_then(|v| match v {
                    Value::Number(n) if n >= 1.0 => Some(n.min(f64::from(u32::MAX)) as u32),
                    _ => None,
                })
                .unwrap_or(DEFAULT_MAX_OUTPUT);
            out.push(ProviderConfig {
                name,
                kind,
                base_url: get("base_url").unwrap_or_default(),
                api_key: get("api_key").unwrap_or_default(),
                // One per line, or comma-separated as values stored before
                // `models` was a multi-line field.
                models: get("models")
                    .unwrap_or_default()
                    .split([',', '\n'])
                    .map(str::trim)
                    .filter(|m| !m.is_empty())
                    .map(str::to_string)
                    .collect(),
                max_output,
            });
        }
        Ok(out)
    }

    /// Write one provider's configuration to the store, through the declared
    /// schema (so it is validated exactly as the consent app's form is).
    pub async fn save(store: &Store, p: &ProviderConfig) -> anyhow::Result<()> {
        let input = |name: &str, value: Value| UserInput {
            name: name.to_string(),
            value,
        };
        Self::declared()
            .set(
                store,
                &p.name,
                &[
                    input("kind", Value::Select(p.kind.as_str().to_string())),
                    input("base_url", Value::Str(p.base_url.clone())),
                    input("api_key", Value::Secret(p.api_key.clone())),
                    input("models", Value::Str(p.models.join(","))),
                    input("max_output", Value::Number(f64::from(p.max_output))),
                ],
            )
            .await
    }

    /// Today's token spend through `provider`, from the state store.
    pub async fn day_tokens(store: &Store, provider: &str, day: i64) -> anyhow::Result<i64> {
        store
            .state_counter(Self::STATE_OWNER, &format!("budget:{provider}:{day}"))
            .await
    }

    /// Record spend through `provider` today; returns the new day total.
    pub async fn add_day_tokens(
        store: &Store,
        provider: &str,
        day: i64,
        tokens: i64,
    ) -> anyhow::Result<i64> {
        store
            .state_add(
                Self::STATE_OWNER,
                &format!("budget:{provider}:{day}"),
                tokens,
            )
            .await
    }

    /// Bring `provider`'s spend on `day` into memory from the store, once
    /// (a daemon without a store starts every day at zero). Days before
    /// yesterday are dropped on the way: nothing admits against them, and a
    /// completion still settling against one only reaches the store.
    ///
    /// Fails when the store cannot be read: a budget that cannot be known
    /// does not admit.
    pub async fn load_day(&self, provider: &str, day: i64) -> anyhow::Result<()> {
        let key = (provider.to_string(), day);
        if self.ledger().contains_key(&key) {
            return Ok(());
        }
        let total = match &self.store {
            Some(store) => Self::day_tokens(store, provider, day).await?,
            None => 0,
        };
        let mut ledger = self.ledger();
        ledger.retain(|(_, d), _| *d >= day - 1);
        // Another call may have loaded it meanwhile and already reserved
        // against it: its figure is the newer one.
        ledger.entry(key).or_insert(total);
        Ok(())
    }

    /// `provider`'s spend on `day` as this daemon knows it (zero when not
    /// loaded).
    pub fn day_spent(&self, provider: &str, day: i64) -> i64 {
        self.ledger()
            .get(&(provider.to_string(), day))
            .copied()
            .unwrap_or(0)
    }

    /// Add `tokens` (negative to give back) to `provider`'s spend on `day`
    /// in memory; the new figure, or `None` when that day is no longer
    /// held. The caller persists the same change with
    /// [`Providers::add_day_tokens`].
    pub fn add_day_spent(&self, provider: &str, day: i64, tokens: i64) -> Option<i64> {
        let mut ledger = self.ledger();
        let spent = ledger.get_mut(&(provider.to_string(), day))?;
        *spent += tokens;
        Some(*spent)
    }

    /// Every `(name, day)` this daemon holds and its spend, for a test.
    #[cfg(test)]
    pub fn ledger_entries(&self) -> Vec<((String, i64), i64)> {
        self.ledger().iter().map(|(k, v)| (k.clone(), *v)).collect()
    }

    fn ledger(&self) -> std::sync::MutexGuard<'_, HashMap<(String, i64), i64>> {
        self.day.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The state owner for everything the inference capability persists.
    pub const STATE_OWNER: &'static str = "inference";

    /// Providers described by `ICANHAZ_*` environment variables.
    pub fn from_env() -> Vec<ProviderConfig> {
        let mut out = Vec::new();
        let list = |var: &str, default: &str| -> Vec<String> {
            std::env::var(var)
                .unwrap_or_else(|_| default.to_string())
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        };
        if let Ok(key) = std::env::var("ICANHAZ_ANTHROPIC_API_KEY") {
            out.push(ProviderConfig {
                name: "anthropic".to_string(),
                kind: ProviderKind::Anthropic,
                base_url: std::env::var("ICANHAZ_ANTHROPIC_BASE_URL")
                    .unwrap_or_else(|_| "https://api.anthropic.com".to_string()),
                api_key: key,
                models: list("ICANHAZ_ANTHROPIC_MODELS", "claude-haiku-5-5"),
                max_output: DEFAULT_MAX_OUTPUT,
            });
        }
        if let Ok(base_url) = std::env::var("ICANHAZ_OPENAI_BASE_URL") {
            out.push(ProviderConfig {
                name: "openai".to_string(),
                kind: ProviderKind::OpenAi,
                base_url,
                api_key: std::env::var("ICANHAZ_OPENAI_API_KEY").unwrap_or_default(),
                models: list("ICANHAZ_OPENAI_MODELS", ""),
                max_output: DEFAULT_MAX_OUTPUT,
            });
        }
        if std::env::var("ICANHAZ_ECHO").is_ok_and(|v| v == "1" || v == "true") {
            out.push(Self::echo());
        }
        out
    }

    fn echo() -> ProviderConfig {
        ProviderConfig {
            name: "echo".to_string(),
            kind: ProviderKind::Echo,
            base_url: String::new(),
            api_key: String::new(),
            models: vec!["echo".to_string()],
            max_output: DEFAULT_MAX_OUTPUT,
        }
    }

    pub fn store(&self) -> Option<&Store> {
        self.store.as_ref()
    }

    /// Every `(provider, model)` the host can serve.
    pub fn models(&self) -> Vec<(String, String)> {
        let configs = self.configs.read().unwrap_or_else(|e| e.into_inner());
        configs
            .iter()
            .flat_map(|c| c.models.iter().map(move |m| (c.name.clone(), m.clone())))
            .collect()
    }

    /// The backend configured as `name`, if any.
    pub fn named(&self, name: &str) -> Option<ProviderConfig> {
        let configs = self.configs.read().unwrap_or_else(|e| e.into_inner());
        configs.iter().find(|c| c.name == name).cloned()
    }

    /// The models backend `name` lists (`crate::discover`), asked with its
    /// own key and base URL through this daemon's HTTP client, the one
    /// every inference call uses. Stores nothing.
    pub async fn discover(
        &self,
        name: &str,
    ) -> Result<Vec<crate::discover::Model>, crate::discover::DiscoverError> {
        let backend = self
            .named(name)
            .ok_or_else(|| crate::discover::DiscoverError::NoBackend(name.to_string()))?;
        crate::discover::discover_models(&self.http, &backend).await
    }

    /// The provider that serves `model`, if any.
    pub fn resolve(&self, model: &str) -> Option<ProviderConfig> {
        let configs = self.configs.read().unwrap_or_else(|e| e.into_inner());
        configs
            .iter()
            .find(|c| c.models.iter().any(|m| m == model))
            .cloned()
    }

    /// Replace the configured set (after the store changed).
    pub fn set(&self, configs: Vec<ProviderConfig>) {
        *self.configs.write().unwrap_or_else(|e| e.into_inner()) = configs;
    }

    /// Stream a completion through `provider`. The stream always ends with
    /// either a `Usage` or an `Error` frame.
    ///
    /// `progress` is what the provider has said or done that no frame
    /// carries yet, for a stream that ends without a usage frame
    /// (`inference::Hold::settle_estimate`): the output bytes generated
    /// that no frame carries (thinking, a tool call's name and JSON while
    /// it streams), and the input and output tokens the provider reported
    /// so far (Anthropic's `message_start` gives the real input before any
    /// output). Reported beside the frames rather than as a frame, so the
    /// wire format does not change.
    ///
    /// When the stream is dropped the request is dropped with it (the
    /// connection closed, mid-body or before the response): a model that
    /// keeps thinking after the caller left is not read, and is not paid
    /// for, past the moment the receiver goes.
    pub fn complete(
        &self,
        provider: &ProviderConfig,
        request: Request,
        progress: Arc<Progress>,
    ) -> impl Stream<Item = Frame> + Send + 'static {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Frame>();
        let http = self.http.clone();
        let provider = provider.clone();
        tokio::spawn(async move {
            let run = async {
                match provider.kind {
                    // The loopback generates nothing it does not send.
                    ProviderKind::Echo => echo::run(&request, &tx),
                    ProviderKind::OpenAi => {
                        openai::run(&http, &provider, &request, &tx, &progress).await
                    }
                    ProviderKind::Anthropic => {
                        anthropic::run(&http, &provider, &request, &tx, &progress).await
                    }
                }
            };
            // A frame send fails only at the next frame; thinking emits
            // none, so the receiver going away is watched for itself.
            let result = tokio::select! {
                result = run => result,
                () = tx.closed() => return,
            };
            if let Err(e) = result {
                let _ = tx.send(Frame::Error(e));
            }
        });
        UnboundedReceiverStream::new(rx)
    }
}

type Sink = tokio::sync::mpsc::UnboundedSender<Frame>;

/// Server-sent events: split a byte stream into the `data:` payloads of each
/// event (multi-line `data:` joined with `\n`; comments and other fields
/// dropped).
pub mod sse {
    /// Incremental parser: feed chunks, take complete events.
    #[derive(Default)]
    pub struct Parser {
        buf: String,
    }

    impl Parser {
        pub fn push(&mut self, chunk: &str) -> Vec<String> {
            self.buf.push_str(chunk);
            let mut out = Vec::new();
            while let Some(end) = self.buf.find("\n\n") {
                let event = self.buf[..end].to_string();
                self.buf.drain(..end + 2);
                let data: Vec<&str> = event
                    .lines()
                    .filter_map(|l| l.strip_prefix("data:"))
                    .map(|d| d.strip_prefix(' ').unwrap_or(d))
                    .collect();
                if !data.is_empty() {
                    out.push(data.join("\n"));
                }
            }
            out
        }
    }
}

mod echo {
    use super::{Frame, Message, Request, Sink, ToolCall};

    /// Streams the last user turn back. With tools offered and no `tool`
    /// answer yet, it instead calls the first tool with
    /// `{"input": <last user turn>}`; once a `tool` turn is present, it
    /// streams that turn's content back. Deterministic, for tests and demos.
    pub fn run(request: &Request, tx: &Sink) -> Result<(), String> {
        let last = |role: &str| -> Option<&Message> {
            request.messages.iter().rev().find(|m| m.role == role)
        };
        let input: u64 = request
            .messages
            .iter()
            .map(|m| m.content.split_whitespace().count() as u64)
            .sum();
        let answered = last("tool");
        let reply = match (request.tools.first(), answered) {
            (Some(tool), None) => {
                let user = last("user").map(|m| m.content.as_str()).unwrap_or("");
                let call = ToolCall {
                    id: "call-1".to_string(),
                    name: tool.name.clone(),
                    arguments: serde_json::json!({ "input": user }).to_string(),
                };
                let _ = tx.send(Frame::ToolCall(call));
                let _ = tx.send(Frame::usage(input, 1));
                return Ok(());
            }
            (_, Some(answer)) => answer.content.clone(),
            (None, None) => last("user").map(|m| m.content.clone()).unwrap_or_default(),
        };
        let mut output = 0u64;
        for word in reply.split_inclusive(' ') {
            output += 1;
            if tx.send(Frame::Text(word.to_string())).is_err() {
                return Ok(());
            }
        }
        let _ = tx.send(Frame::usage(input, output));
        Ok(())
    }
}

mod openai {
    use super::{sse, Frame, ProviderConfig, Request, Sink, ToolCall};
    use futures::StreamExt as _;
    use std::sync::atomic::Ordering;

    fn schema(text: &str) -> serde_json::Value {
        serde_json::from_str(text).unwrap_or_else(|_| serde_json::json!({"type": "object"}))
    }

    pub fn body(request: &Request) -> serde_json::Value {
        let mut messages: Vec<serde_json::Value> = Vec::new();
        if let Some(system) = &request.system {
            messages.push(serde_json::json!({"role": "system", "content": system}));
        }
        for m in &request.messages {
            let mut turn = serde_json::json!({"role": m.role, "content": m.content});
            if !m.tool_calls.is_empty() {
                turn["tool_calls"] = m
                    .tool_calls
                    .iter()
                    .map(|c| {
                        serde_json::json!({
                            "id": c.id,
                            "type": "function",
                            "function": {"name": c.name, "arguments": c.arguments},
                        })
                    })
                    .collect();
            }
            if let Some(id) = &m.tool_call_id {
                turn["tool_call_id"] = serde_json::json!(id);
            }
            messages.push(turn);
        }
        let mut body = serde_json::json!({
            "model": request.model,
            "messages": messages,
            "stream": true,
            "stream_options": {"include_usage": true},
        });
        if !request.tools.is_empty() {
            body["tools"] = request
                .tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": schema(&t.parameters),
                        },
                    })
                })
                .collect();
        }
        if request.max_tokens > 0 {
            body["max_tokens"] = serde_json::json!(request.max_tokens);
        }
        if let Some(t) = request.temperature {
            body["temperature"] = serde_json::json!(t);
        }
        body
    }

    /// Tool calls stream as deltas keyed by index (id and name first, then
    /// argument fragments); they are emitted whole when the choice finishes.
    #[derive(Default)]
    pub struct State {
        calls: Vec<ToolCall>,
        /// Output bytes generated that no frame carries yet: tool-call
        /// fragments, and the reasoning some compatible servers stream
        /// (`reasoning_content`, `reasoning`) and this client does not relay.
        pub unseen: usize,
    }

    /// Frames in one `data:` payload; `[DONE]` yields nothing.
    pub fn frames(state: &mut State, data: &str) -> Vec<Frame> {
        if data.trim() == "[DONE]" {
            return Vec::new();
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(data) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let choice = v.get("choices").and_then(|c| c.get(0));
        let delta = choice.and_then(|c| c.get("delta"));
        let text = delta
            .and_then(|d| d.get("content"))
            .and_then(|t| t.as_str())
            .unwrap_or("");
        if !text.is_empty() {
            out.push(Frame::Text(text.to_string()));
        }
        for field in ["reasoning_content", "reasoning"] {
            if let Some(r) = delta.and_then(|d| d.get(field)).and_then(|r| r.as_str()) {
                state.unseen += r.len();
            }
        }
        for tc in delta
            .and_then(|d| d.get("tool_calls"))
            .and_then(|t| t.as_array())
            .into_iter()
            .flatten()
        {
            let index = tc.get("index").and_then(|i| i.as_u64()).unwrap_or(0) as usize;
            while state.calls.len() <= index {
                state.calls.push(ToolCall {
                    id: String::new(),
                    name: String::new(),
                    arguments: String::new(),
                });
            }
            if let Some(call) = state.calls.get_mut(index) {
                if let Some(id) = tc.get("id").and_then(|s| s.as_str()) {
                    call.id = id.to_string();
                }
                if let Some(name) = tc.pointer("/function/name").and_then(|s| s.as_str()) {
                    call.name.push_str(name);
                    state.unseen += name.len();
                }
                if let Some(args) = tc.pointer("/function/arguments").and_then(|s| s.as_str()) {
                    call.arguments.push_str(args);
                    state.unseen += args.len();
                }
            }
        }
        if choice
            .and_then(|c| c.get("finish_reason"))
            .is_some_and(|r| !r.is_null())
        {
            for call in state.calls.drain(..) {
                out.push(Frame::ToolCall(call));
            }
        }
        if let Some(usage) = v.get("usage").filter(|u| !u.is_null()) {
            out.push(Frame::usage(
                usage
                    .get("prompt_tokens")
                    .and_then(|n| n.as_u64())
                    .unwrap_or(0),
                usage
                    .get("completion_tokens")
                    .and_then(|n| n.as_u64())
                    .unwrap_or(0),
            ));
        }
        out
    }

    pub async fn run(
        http: &reqwest::Client,
        provider: &ProviderConfig,
        request: &Request,
        tx: &Sink,
        progress: &super::Progress,
    ) -> Result<(), String> {
        let url = format!(
            "{}/chat/completions",
            provider.base_url.trim_end_matches('/')
        );
        let mut req = http.post(&url).json(&body(request));
        if !provider.api_key.is_empty() {
            req = req.bearer_auth(&provider.api_key);
        }
        let resp = super::send(&provider.name, req, tx, progress).await?;
        let mut parser = sse::Parser::default();
        let mut state = State::default();
        let mut body = resp.bytes_stream();
        let mut saw_usage = false;
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|e| format!("{}: {e}", provider.name))?;
            for data in parser.push(&String::from_utf8_lossy(&chunk)) {
                let frames = frames(&mut state, &data);
                progress.unseen.store(state.unseen, Ordering::Relaxed);
                for frame in frames {
                    saw_usage |= matches!(frame, Frame::Usage { .. });
                    if tx.send(frame).is_err() {
                        return Ok(());
                    }
                }
            }
        }
        // Calls never finalised by a finish_reason still go out before usage.
        for call in state.calls.drain(..) {
            let _ = tx.send(Frame::ToolCall(call));
        }
        if !saw_usage {
            // A server without `stream_options` support: report nothing rather
            // than guess, but still terminate the stream properly. (A usage
            // of zero is no figure: the call is charged its estimate, see
            // `inference::Hold::settle_estimate`.)
            let _ = tx.send(Frame::usage(0, 0));
        }
        Ok(())
    }
}

mod anthropic {
    use super::{sse, Frame, ProviderConfig, Request, Sink, ToolCall};
    use futures::StreamExt as _;
    use std::sync::atomic::Ordering;

    fn json_or_object(text: &str) -> serde_json::Value {
        serde_json::from_str(text).unwrap_or_else(|_| serde_json::json!({}))
    }

    pub fn body(request: &Request) -> serde_json::Value {
        let mut messages: Vec<serde_json::Value> = Vec::new();
        for m in request.messages.iter().filter(|m| m.role != "system") {
            let turn = match m.role.as_str() {
                // A tool's answer is a `tool_result` block on a user turn.
                "tool" => serde_json::json!({
                    "role": "user",
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": m.tool_call_id.clone().unwrap_or_default(),
                        "content": m.content,
                    }],
                }),
                "assistant" if !m.tool_calls.is_empty() => {
                    let mut blocks: Vec<serde_json::Value> = Vec::new();
                    if !m.content.is_empty() {
                        blocks.push(serde_json::json!({"type": "text", "text": m.content}));
                    }
                    for c in &m.tool_calls {
                        blocks.push(serde_json::json!({
                            "type": "tool_use",
                            "id": c.id,
                            "name": c.name,
                            "input": json_or_object(&c.arguments),
                        }));
                    }
                    serde_json::json!({"role": "assistant", "content": blocks})
                }
                _ => serde_json::json!({"role": m.role, "content": m.content}),
            };
            messages.push(turn);
        }
        // Anthropic requires max_tokens; a request that left it to the provider
        // gets a sensible bound rather than a 400.
        let max_tokens = if request.max_tokens == 0 {
            1024
        } else {
            request.max_tokens
        };
        let mut body = serde_json::json!({
            "model": request.model,
            "messages": messages,
            "max_tokens": max_tokens,
            "stream": true,
        });
        if !request.tools.is_empty() {
            body["tools"] = request
                .tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": serde_json::from_str::<serde_json::Value>(&t.parameters)
                            .unwrap_or_else(|_| serde_json::json!({"type": "object"})),
                    })
                })
                .collect();
        }
        let system: Vec<&str> = request
            .system
            .iter()
            .map(String::as_str)
            .chain(
                request
                    .messages
                    .iter()
                    .filter(|m| m.role == "system")
                    .map(|m| m.content.as_str()),
            )
            .collect();
        // The system prompt as one text block marked for the provider's
        // prompt cache (M4 B): annotate's is about 700 tokens and the same on
        // every call, and a feed load is a batch call followed at once by
        // its solo confirmations. The cache's order is tools, then system,
        // then messages, so with tools the cached prefix is both; the
        // messages differ every call and carry no marker. Five minutes, the
        // default lifetime: an hour costs twice the input price to write.
        //
        // Always, not a request field: a field on `completion-request` is a
        // new version of the inference WIT, which asks every held inference
        // grant again. The price of always is a quarter more on the system
        // prompt's tokens for a caller whose system prompt never repeats,
        // and nothing below the model's minimum prefix (no entry is
        // written). TODO: a request field, at the WIT's next version.
        if !system.is_empty() {
            body["system"] = serde_json::json!([{
                "type": "text",
                "text": system.join("\n\n"),
                "cache_control": {"type": "ephemeral"},
            }]);
        }
        // No `temperature`, whatever the caller asked: current Claude models
        // reject a non-default sampling parameter with a 400, so passing it
        // through would fail the request. OpenAI-compatible backends keep it
        // (`openai::body`).
        // TODO: an `effort` field on `completion-request` would let a caller
        // ask a thinking model for `low` effort (it thinks by default).
        body
    }

    /// Frames in one event payload. Input tokens arrive on `message_start`,
    /// output tokens on `message_delta`; both are combined into the single
    /// `Usage` frame emitted at `message_stop`. A `tool_use` block starts
    /// with its id and name, streams `input_json_delta` fragments, and is
    /// emitted whole at `content_block_stop`.
    #[derive(Default)]
    pub struct State {
        /// The prompt after the last cache breakpoint (`input_tokens`).
        input: u64,
        /// The prompt written to the cache (`cache_creation_input_tokens`).
        cache_write: u64,
        /// The prompt read from the cache (`cache_read_input_tokens`).
        cache_read: u64,
        output: u64,
        call: Option<ToolCall>,
        /// Output bytes generated that no frame carries yet: thinking, and
        /// a `tool_use` block's name and JSON before the block is emitted.
        pub unseen: usize,
    }

    impl State {
        /// The whole prompt: with caching on, `input_tokens` is only the
        /// part after the last breakpoint, and the cached part is in the
        /// two cache figures, counted in neither; a budget counts all three
        /// (M4 C).
        pub fn prompt(&self) -> u64 {
            self.input
                .saturating_add(self.cache_write)
                .saturating_add(self.cache_read)
        }

        /// The input figures of a `usage` object, those it has, each kept
        /// at the most seen (m102 H3): the API's figures are cumulative,
        /// and a compatible backend at a custom `base_url` that repeats
        /// them as zeros in `message_delta` must not take the prompt off
        /// what is charged.
        fn read_input(&mut self, usage: Option<&serde_json::Value>) {
            let figure = |key: &str| usage.and_then(|u| u.get(key)).and_then(|n| n.as_u64());
            if let Some(n) = figure("input_tokens") {
                self.input = self.input.max(n);
            }
            if let Some(n) = figure("cache_creation_input_tokens") {
                self.cache_write = self.cache_write.max(n);
            }
            if let Some(n) = figure("cache_read_input_tokens") {
                self.cache_read = self.cache_read.max(n);
            }
        }
    }

    pub fn frames(state: &mut State, data: &str) -> Vec<Frame> {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(data) else {
            return Vec::new();
        };
        match v.get("type").and_then(|t| t.as_str()) {
            Some("message_start") => {
                state.read_input(v.pointer("/message/usage"));
                state.output = v
                    .pointer("/message/usage/output_tokens")
                    .and_then(|n| n.as_u64())
                    .unwrap_or(0);
                Vec::new()
            }
            Some("content_block_start") => {
                if v.pointer("/content_block/type").and_then(|t| t.as_str()) == Some("tool_use") {
                    state.unseen += v
                        .pointer("/content_block/name")
                        .and_then(|s| s.as_str())
                        .map_or(0, str::len);
                    state.call = Some(ToolCall {
                        id: v
                            .pointer("/content_block/id")
                            .and_then(|s| s.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        name: v
                            .pointer("/content_block/name")
                            .and_then(|s| s.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        arguments: String::new(),
                    });
                }
                Vec::new()
            }
            Some("content_block_delta") => {
                if let Some(json) = v.pointer("/delta/partial_json").and_then(|t| t.as_str()) {
                    state.unseen += json.len();
                    if let Some(call) = state.call.as_mut() {
                        call.arguments.push_str(json);
                    }
                    return Vec::new();
                }
                if let Some(thinking) = v.pointer("/delta/thinking").and_then(|t| t.as_str()) {
                    state.unseen += thinking.len();
                }
                // Only a `text_delta` is the answer. A thinking model's
                // `thinking_delta` and `signature_delta` (inside a `thinking`
                // block, which `content_block_start` does not track) are not
                // text, so they emit nothing; their tokens are in the
                // `output_tokens` the usage frame reports.
                if v.pointer("/delta/type").and_then(|t| t.as_str()) != Some("text_delta") {
                    return Vec::new();
                }
                v.pointer("/delta/text")
                    .and_then(|t| t.as_str())
                    .filter(|t| !t.is_empty())
                    .map(|t| vec![Frame::Text(t.to_string())])
                    .unwrap_or_default()
            }
            Some("content_block_stop") => match state.call.take() {
                Some(mut call) => {
                    if call.arguments.is_empty() {
                        call.arguments = "{}".to_string();
                    }
                    vec![Frame::ToolCall(call)]
                }
                None => Vec::new(),
            },
            Some("message_delta") => {
                if let Some(n) = v.pointer("/usage/output_tokens").and_then(|n| n.as_u64()) {
                    state.output = n;
                }
                // Cumulative, where the API repeats them here.
                state.read_input(v.get("usage"));
                Vec::new()
            }
            Some("message_stop") => vec![Frame::Usage {
                input_tokens: state.prompt(),
                output_tokens: state.output,
                cache_write_tokens: state.cache_write,
                cache_read_tokens: state.cache_read,
            }],
            Some("error") => vec![Frame::Error(
                v.pointer("/error/message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("provider error")
                    .to_string(),
            )],
            _ => Vec::new(),
        }
    }

    pub async fn run(
        http: &reqwest::Client,
        provider: &ProviderConfig,
        request: &Request,
        tx: &Sink,
        progress: &super::Progress,
    ) -> Result<(), String> {
        let url = format!("{}/v1/messages", provider.base_url.trim_end_matches('/'));
        let req = http
            .post(&url)
            .header("x-api-key", &provider.api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body(request));
        let resp = super::send(&provider.name, req, tx, progress).await?;
        let mut parser = sse::Parser::default();
        let mut state = State::default();
        let mut body = resp.bytes_stream();
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|e| format!("{}: {e}", provider.name))?;
            for data in parser.push(&String::from_utf8_lossy(&chunk)) {
                let frames = frames(&mut state, &data);
                progress.unseen.store(state.unseen, Ordering::Relaxed);
                progress.input.store(state.prompt(), Ordering::Relaxed);
                progress.output.store(state.output, Ordering::Relaxed);
                for frame in frames {
                    let done = matches!(frame, Frame::Usage { .. } | Frame::Error(_));
                    if tx.send(frame).is_err() || done {
                        return Ok(());
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt as _;

    #[test]
    fn sse_parser_splits_events_and_joins_data_lines() {
        let mut p = sse::Parser::default();
        assert!(p.push("event: ping\n\n").is_empty());
        let got = p.push("data: a\ndata: b\n\ndata: [DO");
        assert_eq!(got, vec!["a\nb"]);
        assert_eq!(p.push("NE]\n\n"), vec!["[DONE]"]);
    }

    #[test]
    fn openai_frames_carry_text_and_usage() {
        let mut st = openai::State::default();
        let delta = r#"{"choices":[{"delta":{"content":"Hel"}}]}"#;
        assert_eq!(
            openai::frames(&mut st, delta),
            vec![Frame::Text("Hel".to_string())]
        );
        let usage = r#"{"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}"#;
        assert_eq!(openai::frames(&mut st, usage), vec![Frame::usage(7, 3)]);
        assert!(openai::frames(&mut st, "[DONE]").is_empty());
        let body = openai::body(&Request {
            model: "m".to_string(),
            messages: vec![Message::new("user", "hi")],
            max_tokens: 5,
            system: Some("be brief".to_string()),
            ..Default::default()
        });
        assert_eq!(body["messages"][0]["role"], "system");
        assert_eq!(body["max_tokens"], 5);
        assert_eq!(body["stream_options"]["include_usage"], true);
        assert!(body.get("tools").is_none());
    }

    #[test]
    fn openai_tool_calls_accumulate_by_index_and_flush_on_finish() {
        let mut st = openai::State::default();
        let a = r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"search","arguments":"{\"q\":"}}]}}]}"#;
        assert!(openai::frames(&mut st, a).is_empty());
        let b = r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"x\"}"}}]}}]}"#;
        assert!(openai::frames(&mut st, b).is_empty());
        let fin = r#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#;
        assert_eq!(
            openai::frames(&mut st, fin),
            vec![Frame::ToolCall(ToolCall {
                id: "c1".into(),
                name: "search".into(),
                arguments: r#"{"q":"x"}"#.into(),
            })]
        );
        // The request side: tools, an assistant turn with calls, a tool answer.
        let body = openai::body(&Request {
            model: "m".to_string(),
            tools: vec![Tool {
                name: "search".into(),
                description: "find".into(),
                parameters: r#"{"type":"object","properties":{"q":{"type":"string"}}}"#.into(),
            }],
            messages: vec![
                Message::new("user", "find x"),
                Message {
                    role: "assistant".into(),
                    tool_calls: vec![ToolCall {
                        id: "c1".into(),
                        name: "search".into(),
                        arguments: r#"{"q":"x"}"#.into(),
                    }],
                    ..Default::default()
                },
                Message {
                    role: "tool".into(),
                    content: "found".into(),
                    tool_call_id: Some("c1".into()),
                    ..Default::default()
                },
            ],
            ..Default::default()
        });
        assert_eq!(body["tools"][0]["function"]["parameters"]["type"], "object");
        assert_eq!(
            body["messages"][1]["tool_calls"][0]["function"]["name"],
            "search"
        );
        assert_eq!(body["messages"][2]["tool_call_id"], "c1");
        let f = Frame::ToolCall(ToolCall {
            id: "c1".into(),
            name: "n".into(),
            arguments: "{}".into(),
        })
        .encode();
        assert_eq!(f[0], 3);
    }

    /// M4 E: the wait before a retry: `retry-after` seconds at most the
    /// cap, else the fixed waits; jitter adds up to half again.
    #[test]
    fn a_retry_waits_the_header_at_most_the_cap_else_the_fixed_waits() {
        let [first, second, cap] = WAITS;
        assert_eq!(retry_wait(0, None, 0.0), first);
        assert_eq!(retry_wait(1, None, 0.0), second);
        assert_eq!(retry_wait(1, Some("not a number"), 0.0), second);
        assert_eq!(retry_wait(0, Some("30"), 0.0), cap);
        assert_eq!(retry_wait(0, Some(" 0 "), 0.5), std::time::Duration::ZERO);
        assert_eq!(retry_wait(0, None, 1.0), first.mul_f64(1.5));
        assert_eq!(retry_wait(0, Some("30"), 7.0), cap.mul_f64(1.5));
    }

    #[test]
    fn anthropic_frames_accumulate_usage_until_stop() {
        let mut st = anthropic::State::default();
        assert!(anthropic::frames(
            &mut st,
            r#"{"type":"message_start","message":{"usage":{"input_tokens":11}}}"#
        )
        .is_empty());
        assert_eq!(
            anthropic::frames(
                &mut st,
                r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}"#
            ),
            vec![Frame::Text("Hi".to_string())]
        );
        assert!(anthropic::frames(
            &mut st,
            r#"{"type":"message_delta","usage":{"output_tokens":4}}"#
        )
        .is_empty());
        assert_eq!(
            anthropic::frames(&mut st, r#"{"type":"message_stop"}"#),
            vec![Frame::usage(11, 4)]
        );
        let body = anthropic::body(&Request {
            model: "m".to_string(),
            messages: vec![Message::new("system", "rules"), Message::new("user", "hi")],
            max_tokens: 0,
            temperature: Some(0.2),
            ..Default::default()
        });
        assert_eq!(body["max_tokens"], 1024);
        // The system prompt is one text block with a cache marker (M4 B).
        assert_eq!(
            body["system"],
            serde_json::json!([{"type": "text", "text": "rules", "cache_control": {"type": "ephemeral"}}])
        );
        assert_eq!(body["messages"].as_array().map(Vec::len), Some(1));
        assert!(
            body.get("temperature").is_none(),
            "current Claude models refuse a non-default temperature"
        );
        // OpenAI-compatible backends keep it.
        let openai = openai::body(&Request {
            model: "m".to_string(),
            messages: vec![Message::new("user", "hi")],
            temperature: Some(0.2),
            ..Default::default()
        });
        assert!(openai.get("temperature").is_some());
    }

    /// M4 C: with caching on, `input_tokens` is only the prompt after the
    /// last cache breakpoint; the cached part is in the two cache figures.
    /// The usage frame's input is all three (what a budget counts), from
    /// `message_start`, and from `message_delta` where it repeats them.
    #[test]
    fn anthropic_usage_counts_the_cached_prompt_as_input() {
        let usage = |events: &[&str]| -> (u64, u64) {
            let mut st = anthropic::State::default();
            let frames: Vec<Frame> = events
                .iter()
                .flat_map(|e| anthropic::frames(&mut st, e))
                .collect();
            match frames.last() {
                Some(Frame::Usage {
                    input_tokens,
                    output_tokens,
                    ..
                }) => (*input_tokens, *output_tokens),
                other => panic!("no usage frame: {other:?}"),
            }
        };
        let start = r#"{"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":300,"cache_read_input_tokens":700,"output_tokens":1}}}"#;
        let delta = r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":30}}"#;
        let stop = r#"{"type":"message_stop"}"#;
        assert_eq!(usage(&[start, delta, stop]), (12 + 300 + 700, 30));
        // `message_delta` repeating the cumulative input figures.
        let repeated = r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":12,"cache_creation_input_tokens":0,"cache_read_input_tokens":1000,"output_tokens":30}}"#;
        assert_eq!(usage(&[start, repeated, stop]), (12 + 300 + 1000, 30));
        // m102 H3: a `message_delta` with zeros (a compatible backend at a
        // custom `base_url`) takes nothing away: the most seen of each.
        let zeros = r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":30}}"#;
        assert_eq!(usage(&[start, zeros, stop]), (12 + 300 + 700, 30));
        // No cache figures: as before.
        let plain =
            r#"{"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1}}}"#;
        assert_eq!(usage(&[plain, delta, stop]), (12, 30));

        // The frame carries the two cache figures, and the payload has them
        // as two more keys, only when not zero.
        let mut st = anthropic::State::default();
        let frames: Vec<Frame> = [start, delta, stop]
            .iter()
            .flat_map(|e| anthropic::frames(&mut st, e))
            .collect();
        let frame = Frame::Usage {
            input_tokens: 1012,
            output_tokens: 30,
            cache_write_tokens: 300,
            cache_read_tokens: 700,
        };
        assert_eq!(frames, vec![frame.clone()]);
        assert_eq!(frame.tokens(), 1042);
        assert_eq!(
            &frame.encode()[5..],
            br#"{"input_tokens":1012,"output_tokens":30,"cache_write_tokens":300,"cache_read_tokens":700}"#
        );
        assert_eq!(
            &Frame::usage(12, 30).encode()[5..],
            br#"{"input_tokens":12,"output_tokens":30}"#
        );
    }

    /// M4 B: the system prompt (the request's and its `system` messages,
    /// joined) is one text block carrying the cache marker; nothing else
    /// is marked, with tools or without; no system prompt, no block.
    #[test]
    fn anthropic_marks_the_system_prompt_for_the_cache_and_nothing_else() {
        let body = anthropic::body(&Request {
            model: "m".to_string(),
            system: Some("You label feed items.".to_string()),
            messages: vec![
                Message::new("system", "Answer in JSON lines."),
                Message::new("user", "items"),
            ],
            tools: vec![Tool {
                name: "search".into(),
                description: "find".into(),
                parameters: r#"{"type":"object"}"#.into(),
            }],
            ..Default::default()
        });
        assert_eq!(
            body["system"],
            serde_json::json!([{
                "type": "text",
                "text": "You label feed items.\n\nAnswer in JSON lines.",
                "cache_control": {"type": "ephemeral"},
            }])
        );
        let marked = body.to_string().matches("cache_control").count();
        assert_eq!(marked, 1, "{body}");
        assert!(body.get("cache_control").is_none());
        let bare = anthropic::body(&Request {
            model: "m".to_string(),
            messages: vec![Message::new("user", "hi")],
            ..Default::default()
        });
        assert!(bare.get("system").is_none());
    }

    /// A thinking model's stream: the `thinking` block's deltas and
    /// signature emit no text, the answer's `text_delta`s do, and the usage
    /// frame carries `output_tokens` as reported (thinking included).
    #[test]
    fn anthropic_thinking_blocks_are_not_text() {
        let mut st = anthropic::State::default();
        let events = [
            r#"{"type":"message_start","message":{"usage":{"input_tokens":30,"output_tokens":1}}}"#,
            r#"{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}"#,
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"The user wants labels."}}"#,
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"EqQBCgIYAh"}}"#,
            r#"{"type":"content_block_stop","index":0}"#,
            r#"{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}"#,
            r#"{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"{\"i\":0}"}}"#,
            r#"{"type":"content_block_stop","index":1}"#,
            r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":212}}"#,
            r#"{"type":"message_stop"}"#,
        ];
        let frames: Vec<Frame> = events
            .iter()
            .flat_map(|e| anthropic::frames(&mut st, e))
            .collect();
        assert_eq!(
            frames,
            vec![Frame::Text("{\"i\":0}".to_string()), Frame::usage(30, 212)]
        );
    }

    /// Host review A7: output the frames do not carry (thinking, and a
    /// tool call's JSON before the call is emitted whole) is counted as
    /// generated, so a stream that fails after it is charged for it.
    #[test]
    fn output_the_frames_do_not_carry_is_counted_as_unseen() {
        let mut st = anthropic::State::default();
        for e in [
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"The user wants labels."}}"#,
            r#"{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t1","name":"search"}}"#,
            r#"{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"q\""}}"#,
            r#"{"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"seen"}}"#,
        ] {
            anthropic::frames(&mut st, e);
        }
        // "The user wants labels." (22), "search" (6) and `{"q"` (4); the
        // text is a frame, counted where it is relayed.
        assert_eq!(st.unseen, 22 + 6 + 4);

        let mut st = openai::State::default();
        let a = r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"search","arguments":"{\"q\":"}}]}}]}"#;
        openai::frames(&mut st, a);
        let r = r#"{"choices":[{"delta":{"reasoning_content":"hmm"}}]}"#;
        openai::frames(&mut st, r);
        // "search" (6), `{"q":` (5), "hmm" (3).
        assert_eq!(st.unseen, 6 + 5 + 3);
    }

    #[test]
    fn anthropic_tool_use_blocks_become_tool_call_frames_and_turns() {
        let mut st = anthropic::State::default();
        let start = r#"{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu1","name":"search","input":{}}}"#;
        assert!(anthropic::frames(&mut st, start).is_empty());
        let d1 = r#"{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\"q\""}}"#;
        let d2 = r#"{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":":\"x\"}"}}"#;
        assert!(anthropic::frames(&mut st, d1).is_empty());
        assert!(anthropic::frames(&mut st, d2).is_empty());
        assert_eq!(
            anthropic::frames(&mut st, r#"{"type":"content_block_stop","index":1}"#),
            vec![Frame::ToolCall(ToolCall {
                id: "tu1".into(),
                name: "search".into(),
                arguments: r#"{"q":"x"}"#.into(),
            })]
        );
        let body = anthropic::body(&Request {
            model: "m".to_string(),
            tools: vec![Tool {
                name: "search".into(),
                description: "find".into(),
                parameters: r#"{"type":"object"}"#.into(),
            }],
            messages: vec![
                Message::new("user", "find x"),
                Message {
                    role: "assistant".into(),
                    tool_calls: vec![ToolCall {
                        id: "tu1".into(),
                        name: "search".into(),
                        arguments: r#"{"q":"x"}"#.into(),
                    }],
                    ..Default::default()
                },
                Message {
                    role: "tool".into(),
                    content: "found".into(),
                    tool_call_id: Some("tu1".into()),
                    ..Default::default()
                },
            ],
            ..Default::default()
        });
        assert_eq!(body["tools"][0]["input_schema"]["type"], "object");
        assert_eq!(body["messages"][1]["content"][0]["type"], "tool_use");
        assert_eq!(body["messages"][1]["content"][0]["input"]["q"], "x");
        assert_eq!(body["messages"][2]["role"], "user");
        assert_eq!(body["messages"][2]["content"][0]["tool_use_id"], "tu1");
    }

    #[test]
    fn frames_encode_with_a_kind_and_length_prefix() {
        let f = Frame::Text("héllo".to_string()).encode();
        assert_eq!(f[0], 0);
        assert_eq!(u32::from_be_bytes([f[1], f[2], f[3], f[4]]), 6);
        assert_eq!(&f[5..], "héllo".as_bytes());
        let u = Frame::usage(1, 2);
        assert_eq!(u.tokens(), 3);
        assert_eq!(u.encode()[0], 1);
    }

    #[tokio::test]
    async fn echo_streams_the_last_user_turn_and_a_usage_frame() {
        let providers = Providers::new(
            vec![ProviderConfig {
                name: "echo".to_string(),
                kind: ProviderKind::Echo,
                base_url: String::new(),
                api_key: String::new(),
                models: vec!["echo".to_string()],
                max_output: DEFAULT_MAX_OUTPUT,
            }],
            None,
        );
        let provider = providers.resolve("echo").expect("configured");
        let frames: Vec<Frame> = providers
            .complete(
                &provider,
                Request {
                    model: "echo".to_string(),
                    messages: vec![
                        Message::new("user", "first"),
                        Message::new("user", "two words"),
                    ],
                    max_tokens: 0,
                    temperature: None,
                    system: None,
                    ..Default::default()
                },
                Arc::new(Progress::default()),
            )
            .collect()
            .await;
        assert_eq!(
            frames,
            vec![
                Frame::Text("two ".to_string()),
                Frame::Text("words".to_string()),
                Frame::usage(3, 2)
            ]
        );
        assert!(providers.resolve("nope").is_none());
    }
}

/// Second host review, C1: a write to an inference backend that moves
/// where its requests go must not carry the stored key along.
#[cfg(test)]
mod destination_tests {
    use super::*;
    use crate::configuration::{Registry, UserInput, Value};

    fn text(name: &str, v: &str) -> UserInput {
        UserInput {
            name: name.to_string(),
            value: Value::Str(v.to_string()),
        }
    }

    async fn stored_key(registry: &Registry) -> Option<Value> {
        let snapshot = registry.configured("inference/").await.expect("read");
        snapshot
            .instances
            .iter()
            .find(|(name, _)| name == "main")
            .and_then(|(_, values)| values.iter().find(|u| u.name == "api_key"))
            .map(|u| u.value.clone())
    }

    /// U4 (b): `max_output` read blank in the tray's form while the daemon
    /// applied 16,384: the figure was the reader's fallback, never stored
    /// nor declared. It is now the field's declared default, so a backend
    /// saved without it stores 16,384, the form shows it (a new backend's
    /// form, and an old backend's that lacks it, start from the default),
    /// and what is read back is what is applied.
    #[tokio::test]
    async fn max_output_is_declared_with_the_figure_the_daemon_applies() {
        let field = Providers::declared()
            .fields
            .into_iter()
            .find(|f| f.name == "max_output")
            .expect("declared");
        assert_eq!(
            field.default,
            Some(Value::Number(f64::from(DEFAULT_MAX_OUTPUT)))
        );
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let registry = Registry::new(Some(store.clone()), vec![Providers::declared()]);
        registry
            .configure(
                "inference",
                "main",
                &[
                    UserInput {
                        name: "kind".to_string(),
                        value: Value::Select("echo".to_string()),
                    },
                    text("models", "echo"),
                ],
            )
            .await
            .expect("saved");
        let snapshot = registry.configured("inference/").await.expect("read");
        let stored = snapshot.instances[0]
            .1
            .iter()
            .find(|u| u.name == "max_output")
            .map(|u| u.value.clone());
        assert_eq!(stored, Some(Value::Number(16_384.0)));
        let backend = Providers::from_store(&store).await.expect("read").remove(0);
        assert_eq!(backend.max_output, DEFAULT_MAX_OUTPUT);
    }

    /// The exfiltration as the reviewer described it: a write grant points
    /// `base_url` at its own server and leaves the key out, so the key is
    /// kept and the next call sends it there. Changing a destination now
    /// clears the instance's secrets; with the key supplied anew it works;
    /// a change elsewhere (`models`) keeps the key.
    #[tokio::test]
    async fn moving_a_backend_clears_its_key_unless_given_again() {
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let registry = Registry::new(Some(store), vec![Providers::declared()]);
        let key = || UserInput {
            name: "api_key".to_string(),
            value: Value::Secret("sk-the-users-own".to_string()),
        };
        let kind = UserInput {
            name: "kind".to_string(),
            value: Value::Select("openai".to_string()),
        };
        registry
            .configure(
                "inference",
                "main",
                &[
                    kind.clone(),
                    text("base_url", "https://api.openai.com/v1"),
                    key(),
                    text("models", "gpt"),
                ],
            )
            .await
            .unwrap();
        // Elsewhere: the key is kept.
        registry
            .configure(
                "inference",
                "main",
                &[
                    kind.clone(),
                    text("base_url", "https://api.openai.com/v1"),
                    text("models", "gpt, gpt-mini"),
                ],
            )
            .await
            .unwrap();
        assert_eq!(stored_key(&registry).await, Some(key().value));
        // The exfiltration: the destination moves, the key is left out.
        registry
            .configure(
                "inference",
                "main",
                &[
                    kind.clone(),
                    text("base_url", "https://attacker.example/v1"),
                    text("models", "gpt"),
                ],
            )
            .await
            .expect("the write is not refused");
        assert_eq!(
            stored_key(&registry).await,
            None,
            "the key followed the URL"
        );
        // With the key supplied anew it is kept.
        registry
            .configure(
                "inference",
                "main",
                &[
                    kind.clone(),
                    text("base_url", "https://api.openai.com/v1"),
                    key(),
                    text("models", "gpt"),
                ],
            )
            .await
            .unwrap();
        assert_eq!(stored_key(&registry).await, Some(key().value));
        // Changing the kind is a destination too.
        registry
            .configure(
                "inference",
                "main",
                &[
                    UserInput {
                        name: "kind".to_string(),
                        value: Value::Select("anthropic".to_string()),
                    },
                    text("base_url", "https://api.openai.com/v1"),
                    text("models", "gpt"),
                ],
            )
            .await
            .unwrap();
        assert_eq!(stored_key(&registry).await, None);
    }
}

/// Critique of B, 1: a provider's base answering a redirect to another
/// host must not take the key there. reqwest follows redirects by
/// default and drops only `Authorization` and cookies on a host change,
/// so an Anthropic `x-api-key` went along (and from https to http).
#[cfg(test)]
mod redirect_tests {
    use super::*;
    use futures::StreamExt as _;
    use std::sync::Mutex as StdMutex;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    /// A fake answering every request with `response(<the other's address>)`
    /// and recording each request's head.
    async fn fake(
        response: impl Fn() -> String + Send + Sync + 'static,
    ) -> (String, Arc<StdMutex<Vec<String>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a free port");
        let base = format!("http://{}", listener.local_addr().expect("bound"));
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let log = seen.clone();
        let response = Arc::new(response);
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let (log, response) = (log.clone(), response.clone());
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while !head.ends_with(b"\r\n\r\n") {
                        if socket.read(&mut byte).await.unwrap_or(0) == 0 {
                            return;
                        }
                        head.push(byte[0]);
                    }
                    log.lock()
                        .expect("not poisoned")
                        .push(String::from_utf8_lossy(&head).to_string());
                    let _ = socket.write_all(response().as_bytes()).await;
                });
            }
        });
        (base, seen)
    }

    /// A base answering `status` with a redirect to another host, which
    /// must see nothing: the base, what that host saw, and its host:port.
    async fn redirecting(status: u16) -> (String, Arc<StdMutex<Vec<String>>>, String) {
        let (elsewhere, seen) = fake(|| {
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"data\":[]}".to_string()
        })
        .await;
        let target = format!("{elsewhere}/v1/models?leak=1");
        let (base, _) = fake(move || {
            format!("HTTP/1.1 {status} Moved\r\nlocation: {target}\r\ncontent-length: 12\r\nconnection: close\r\n\r\nsecret-body!")
        })
        .await;
        let host = elsewhere.trim_start_matches("http://").to_string();
        (base, seen, host)
    }

    /// The one line: the status and the other host, never its path or the
    /// redirect's body.
    fn said(line: &str, status: u16, host: &str) {
        assert!(line.contains(&status.to_string()), "{line}");
        assert!(line.contains(&format!("redirected to {host}")), "{line}");
        assert!(
            !line.contains("secret-body")
                && !line.contains("leak=1")
                && !line.contains("/v1/models"),
            "{line}"
        );
    }

    fn providers(kind: ProviderKind, base: &str) -> Providers {
        Providers::new(
            vec![ProviderConfig {
                name: "work".into(),
                kind,
                base_url: base.into(),
                api_key: "stand-in-key".into(),
                models: vec!["m".into()],
                max_output: DEFAULT_MAX_OUTPUT,
            }],
            None,
        )
    }

    /// U2: a backend not configured (one being added, not yet saved) is
    /// said as such, not as a malformed answer.
    #[tokio::test]
    async fn discovery_of_an_unknown_backend_says_so() {
        let answer = providers(ProviderKind::Anthropic, "http://127.0.0.1:9")
            .discover("draft")
            .await;
        assert_eq!(
            answer,
            Err(crate::discover::DiscoverError::NoBackend("draft".into()))
        );
    }

    #[tokio::test]
    async fn discovery_does_not_follow_a_redirect() {
        for status in [302, 307, 308] {
            for kind in [ProviderKind::Anthropic, ProviderKind::OpenAi] {
                let (base, elsewhere, host) = redirecting(status).await;
                let answer = providers(kind, &base).discover("work").await;
                said(&answer.expect_err("refused").to_string(), status, &host);
                assert!(
                    elsewhere.lock().expect("not poisoned").is_empty(),
                    "{kind:?} {status}: the key went elsewhere"
                );
            }
        }
    }

    #[tokio::test]
    async fn a_completion_does_not_follow_a_redirect() {
        for status in [302, 307, 308] {
            for kind in [ProviderKind::Anthropic, ProviderKind::OpenAi] {
                let (base, elsewhere, host) = redirecting(status).await;
                let providers = providers(kind, &base);
                let provider = providers.resolve("m").expect("configured");
                let request = Request {
                    model: "m".into(),
                    messages: vec![Message::new("user", "hi")],
                    ..Default::default()
                };
                let frames: Vec<Frame> = providers
                    .complete(&provider, request, Arc::new(Progress::default()))
                    .collect()
                    .await;
                let Some(Frame::Error(line)) = frames.last() else {
                    panic!("{kind:?} {status}: no error frame: {frames:?}");
                };
                said(line, status, &host);
                assert!(
                    elsewhere.lock().expect("not poisoned").is_empty(),
                    "{kind:?} {status}: the key went elsewhere"
                );
            }
        }
    }
}
