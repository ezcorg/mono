// SPDX-License-Identifier: AGPL-3.0-only
//! The capabilities icanhaz serves for a plugin: `inference` (a model) and
//! `annotator` (labels under the user's rubric).
//!
//! Neither is served by witmproxy. The grant behind each is held at the
//! daemon *for* the plugin (`applications.request-for`, the plugin's subject),
//! and the daemon admits every call against it: the budget clause
//! (`state.tokens < 30000`) is evaluated there, where the tokens are counted.
//! witmproxy holds the token and carries the call; the plugin holds a handle
//! to a host resource and never sees the token, the key, or the session.
//!
//! **Who can name what.** A resource is built by the registry for one
//! installed plugin, from the token the mirror holds for that plugin's
//! subject ([`crate::plugins::mirror::Mirror::served_token`]), over that
//! subject's [`Served`] (its sessions, its work in flight). Nothing a plugin
//! passes names a token, a session or a subject: every one is bound here from
//! the installed plugin's identity.
//!
//! **Sessions.** Per plugin and kind, one daemon session (`inference.open`,
//! `annotate.open`), opened on first use and reopened when the grant's token
//! changed, when the client reconnected (a session lives on the socket that
//! opened it), or after a call failed in transport. The one replaced is
//! released at the daemon, best effort.
//!
//! **Deadlines.** Every call to the daemon is bounded by
//! `--plugins-inference-timeout-ms` ([`crate::plugins::icanhaz::Icanhaz::inference_timeout`])
//! through [`Client::call`], a whole streamed completion included: a daemon
//! that stalls or dies is `unreachable`, never a hang on the proxy's path.
//!
//! **Errors, by where they came from.** The daemon's words are strings, so
//! the source decides, not a search of the text:
//!
//! - no answer (transport, deadline): `unreachable`;
//! - an `Err` from `open`: the grant could not be used, `capability(unavailable)`,
//!   or `capability(denied(…))` when the gate gave its sentence;
//! - an `Err` from `complete` or `models`: the gate's refusal when it is in
//!   the gate's own words (`inference denied: out of scope: <sentence>` is
//!   `capability(denied(sentence))`, a revoked or unknown grant
//!   `capability(unavailable)`), else `failed`;
//! - a kind-2 frame in the stream (the provider's error): `failed`;
//! - a stream that ends with neither its usage nor an error frame: the
//!   daemon is asked what it holds; a grant it no longer holds was revoked
//!   (`capability(unavailable)`), anything else is `unreachable`.
//!
//! **Annotate's wait.** `annotate(items, wait-ms)` asks the daemon for what
//! is stored first (`mode: stored`, no model call). The misses are annotated
//! (`mode: complete`) in a task that is not cancelled when the wait runs out,
//! so the next call finds them stored. A per-plugin table of subjects in
//! flight makes two overlapping calls for the same items wait on one piece
//! of work, and at most [`MAX_ANNOTATE_TASKS`] run per plugin at once.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use annotate_core::refusal::{GATE_TAG, OUT_OF_SCOPE};
use bytes::Bytes;
use futures::StreamExt as _;
use http_body_util::BodyExt as _;
use icanhaz_client::annotate_types as at;
use icanhaz_client::{CONTROL_DEADLINE, CallError, Client, ResourceBorrow};
use tokio::sync::{Semaphore, mpsc, oneshot, watch};
use tokio::time::Instant;
use wasmtime::AsContextMut as _;
use wasmtime::component::{Accessor, FutureReader, Resource, StreamReader};

use super::bindgen::ezco::ezcap::types::CapabilityError;
use super::bindgen::witmproxy::plugin::capabilities as wit;
use super::bindgen::witmproxy::plugin::capabilities::{
    HostAnnotatorClient, HostAnnotatorClientWithStore, HostInferenceClient,
    HostInferenceClientWithStore, ServiceError,
};
use super::{BodyStreamProducer, WitmProxy, WitmProxyCtxView};
use crate::plugins::icanhaz::Icanhaz;

/// The most annotate tasks one plugin may have running at once. Each is one
/// `annotate(complete)` call of at most 64 items, bounded by the deadline;
/// past four a call answers what is stored and leaves the rest `pending`.
/// Four is a page load's feed or two in flight, with room for a reload,
/// without one plugin holding many of the daemon's model calls.
pub const MAX_ANNOTATE_TASKS: usize = 4;

/// The most text one completion may return to the plugin through `complete`
/// (the provider is sent a token bound, so this is only a backstop against
/// a daemon that sends more).
const MAX_COMPLETION_BYTES: usize = 4 * 1024 * 1024;

/// The largest frame the daemon's completion stream is believed for: a
/// text delta, a usage record or an error message is far smaller.
const MAX_FRAME_BYTES: usize = 1024 * 1024;

/// How many text deltas wait for the plugin to read them before the relay
/// waits too (and so the daemon's stream does).
const TEXT_BACKLOG: usize = 64;

// ==============================================================================
// Per plugin
// ==============================================================================

/// Which daemon session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Which {
    Inference,
    Annotate,
}

/// A session open at the daemon: the token it was opened on, the socket it
/// lives on, and its handle.
struct Opened {
    token: String,
    socket: Option<u64>,
    handle: Bytes,
}

/// What one background annotate task produced: each item's outcome by its
/// canonical subject, or why the call failed.
type Finished = Result<HashMap<String, at::Outcome>, ServiceError>;

/// Who waits on a task: a receiver that holds `Some` once it is done.
type Waiter = watch::Receiver<Option<Arc<Finished>>>;

/// One plugin's side of the daemon-served capabilities. One per installed
/// plugin subject, owned by the registry, shared by every resource built for
/// that plugin, so its sessions and its work in flight outlive an event.
pub struct Served {
    icanhaz: Icanhaz,
    inference: tokio::sync::Mutex<Option<Opened>>,
    annotate: tokio::sync::Mutex<Option<Opened>>,
    /// Subjects being annotated now, with the task's result to wait on.
    in_flight: Mutex<HashMap<String, Waiter>>,
    tasks: Arc<Semaphore>,
    /// How many annotate tasks were started (tests).
    started: AtomicU64,
}

impl std::fmt::Debug for Served {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Served").finish_non_exhaustive()
    }
}

impl Served {
    /// A plugin's served capabilities over the platform client `icanhaz`.
    pub fn new(icanhaz: Icanhaz) -> Arc<Self> {
        Arc::new(Self {
            icanhaz,
            inference: tokio::sync::Mutex::new(None),
            annotate: tokio::sync::Mutex::new(None),
            in_flight: Mutex::new(HashMap::new()),
            tasks: Arc::new(Semaphore::new(MAX_ANNOTATE_TASKS)),
            started: AtomicU64::new(0),
        })
    }

    /// How many background annotate tasks this plugin started so far.
    pub fn annotate_tasks_started(&self) -> u64 {
        self.started.load(Ordering::Acquire)
    }

    fn deadline(&self) -> Duration {
        self.icanhaz.inference_timeout()
    }

    fn client(&self) -> &Client {
        self.icanhaz.client()
    }

    fn slot(&self, which: Which) -> &tokio::sync::Mutex<Option<Opened>> {
        match which {
            Which::Inference => &self.inference,
            Which::Annotate => &self.annotate,
        }
    }

    /// The session for `which` on `token`, opened now if there is none for
    /// this token on this socket.
    async fn session(&self, which: Which, token: &str) -> Result<Bytes, ServiceError> {
        let mut opened = self.slot(which).lock().await;
        let socket = self.icanhaz.sockets_opened();
        if let Some(o) = opened.as_ref()
            && o.token == token
            && o.socket == socket
        {
            return Ok(o.handle.clone());
        }
        // The one it replaces is released where it was opened; on a socket
        // that has gone the daemon released it already.
        if let Some(old) = opened.take()
            && old.socket == socket
        {
            self.release(old.handle);
        }
        let deadline = self.deadline();
        let client = self.client();
        let handle: Result<Bytes, String> = match which {
            Which::Inference => {
                Client::call(deadline, icanhaz_client::inference::open(client, (), token))
                    .await
                    .map_err(unreachable)?
                    .map(|own| AsRef::<Bytes>::as_ref(&own).clone())
            }
            Which::Annotate => {
                Client::call(deadline, icanhaz_client::annotate::open(client, (), token))
                    .await
                    .map_err(unreachable)?
                    .map(|own| AsRef::<Bytes>::as_ref(&own).clone())
            }
        };
        // An `Err` from `open` is about the grant: what the gate said, or
        // (any other words) a grant that cannot be used.
        let handle = handle.map_err(|e| match refusal(&e) {
            Some(err) => err,
            None => ServiceError::Capability(CapabilityError::Unavailable),
        })?;
        // The socket the session was minted on: read after the open, which
        // is what dialled one if the last had gone.
        *opened = Some(Opened {
            token: token.to_string(),
            socket: self.icanhaz.sockets_opened(),
            handle: handle.clone(),
        });
        Ok(handle)
    }

    /// Forget `which`'s session after a call on it failed in transport: the
    /// next call opens another.
    async fn forget(&self, which: Which) {
        self.slot(which).lock().await.take();
    }

    /// Release a session at the daemon, off the caller's path.
    fn release(&self, handle: Bytes) {
        let client = self.client().clone();
        tokio::spawn(async move {
            if let Err(err) = Client::call(
                CONTROL_DEADLINE,
                icanhaz_client::release_handle(&client, handle),
            )
            .await
            {
                tracing::debug!(%err, "a replaced icanhaz session was not released; it goes with its connection");
            }
        });
    }

    /// Release both sessions (the plugin is gone).
    pub async fn close(&self) {
        for which in [Which::Inference, Which::Annotate] {
            if let Some(old) = self.slot(which).lock().await.take() {
                self.release(old.handle);
            }
        }
    }

    /// Why a completion stream ended with neither its usage nor an error
    /// frame: the daemon is asked what it holds. A grant it no longer holds
    /// was revoked mid-stream; one it holds, or no answer, is a stream that
    /// broke.
    async fn why_ended(&self, token: &str) -> ServiceError {
        match self.icanhaz.held().await {
            Ok(holdings) if !holdings.grants.iter().any(|g| g.token == token) => {
                ServiceError::Capability(CapabilityError::Unavailable)
            }
            Ok(_) => ServiceError::Unreachable(
                "the completion ended before icanhaz said how it went".to_string(),
            ),
            Err(err) => ServiceError::Unreachable(format!("{err:#}")),
        }
    }
}

/// No answer from the daemon, as the plugin sees it.
fn unreachable(err: CallError) -> ServiceError {
    ServiceError::Unreachable(err.to_string())
}

/// The gate's refusal, if `error` is in the gate's own words
/// (`annotate_core::refusal`): a call outside the grant's scope is `denied`
/// with the scope's sentence, as is a model or quota the grant does not
/// cover; a revoked, unknown or missing grant is `unavailable`. `None`:
/// someone else's words (the provider, a malformed request).
fn refusal(error: &str) -> Option<ServiceError> {
    let tagged = error.strip_prefix(GATE_TAG);
    let rest = tagged.unwrap_or(error);
    if let Some(sentence) = rest.strip_prefix(OUT_OF_SCOPE) {
        return Some(ServiceError::Capability(CapabilityError::Denied(
            sentence.to_string(),
        )));
    }
    tagged?;
    Some(ServiceError::Capability(
        if rest.starts_with("this grant covers ") || rest == "Quota" {
            CapabilityError::Denied(rest.to_string())
        } else {
            CapabilityError::Unavailable
        },
    ))
}

/// An `Err` from `complete` or `models`: the gate's refusal, else `failed`.
fn call_error(error: String) -> ServiceError {
    refusal(&error).unwrap_or(ServiceError::Failed(error))
}

// ==============================================================================
// Inference
// ==============================================================================

/// The `inference-client` resource: one plugin's model, under the grant the
/// mirror holds for it.
#[derive(Clone)]
pub struct InferenceClient {
    served: Arc<Served>,
    token: String,
}

impl InferenceClient {
    pub fn new(served: Arc<Served>, token: String) -> Self {
        Self { served, token }
    }

    /// Start a completion: the text deltas on the returned receiver, and how
    /// it ended on the other, once. The relay runs on its own task; dropping
    /// the text receiver ends it, and the daemon's stream with it (the
    /// daemon then charges what was generated so far).
    async fn start(
        &self,
        request: wit::CompletionRequest,
    ) -> Result<
        (
            mpsc::Receiver<Bytes>,
            oneshot::Receiver<Result<wit::Usage, ServiceError>>,
        ),
        ServiceError,
    > {
        let served = &self.served;
        let until = Instant::now() + served.deadline();
        let handle = served.session(Which::Inference, &self.token).await?;
        let request = to_wire_request(request);
        let borrowed = ResourceBorrow::from(handle);
        let call =
            icanhaz_client::inference::Session::complete(served.client(), (), &borrowed, &request);
        let (started, io) =
            match Client::call(until.saturating_duration_since(Instant::now()), call).await {
                Ok(answer) => answer,
                Err(err) => {
                    served.forget(Which::Inference).await;
                    return Err(unreachable(err));
                }
            };
        if let Some(io) = io {
            tokio::spawn(async move {
                if let Err(err) = io.await {
                    tracing::debug!(?err, "an inference stream's transport ended");
                }
            });
        }
        let frames = started.map_err(call_error)?;
        let (text_tx, text_rx) = mpsc::channel(TEXT_BACKLOG);
        let (done_tx, done_rx) = oneshot::channel();
        let (served, token) = (Arc::clone(&self.served), self.token.clone());
        tokio::spawn(async move {
            let ended = relay(frames, &text_tx, until).await;
            let ended = match ended {
                Some(ended) => ended,
                None => Err(served.why_ended(&token).await),
            };
            // A caller that went away does not want it.
            let _ = done_tx.send(ended);
        });
        Ok((text_rx, done_rx))
    }

    async fn complete(
        &self,
        request: wit::CompletionRequest,
    ) -> Result<wit::Completion, ServiceError> {
        let (mut text, done) = self.start(request).await?;
        let mut collected = Vec::new();
        while let Some(delta) = text.recv().await {
            if collected.len() + delta.len() > MAX_COMPLETION_BYTES {
                return Err(ServiceError::Failed(format!(
                    "the completion is longer than {MAX_COMPLETION_BYTES} bytes"
                )));
            }
            collected.extend_from_slice(&delta);
        }
        let usage = done.await.unwrap_or_else(|_| {
            Err(ServiceError::Unreachable(
                "the completion's relay ended without a word".to_string(),
            ))
        })?;
        Ok(wit::Completion {
            text: String::from_utf8_lossy(&collected).into_owned(),
            usage,
        })
    }

    async fn models(&self) -> Result<Vec<String>, ServiceError> {
        let served = &self.served;
        let handle = served.session(Which::Inference, &self.token).await?;
        let borrowed = ResourceBorrow::from(handle);
        let listed = match Client::call(
            served.deadline(),
            icanhaz_client::inference::Session::models(served.client(), (), &borrowed),
        )
        .await
        {
            Ok(listed) => listed,
            Err(err) => {
                served.forget(Which::Inference).await;
                return Err(unreachable(err));
            }
        };
        Ok(listed
            .map_err(call_error)?
            .into_iter()
            .map(|m| m.model)
            .collect())
    }
}

/// Relay a completion's frames (`[kind: u8][len: u32 BE][payload]`): text
/// deltas to `text`, until the usage frame (`Ok`), an error frame
/// (`failed`), the deadline (`unreachable`) or the caller going away.
/// `None`: the stream ended with neither frame, for the caller to find out
/// why.
async fn relay(
    frames: impl futures::Stream<Item = Bytes> + Unpin,
    text: &mpsc::Sender<Bytes>,
    until: Instant,
) -> Option<Result<wit::Usage, ServiceError>> {
    let mut frames = frames;
    let mut buf: Vec<u8> = Vec::new();
    loop {
        // The caller going away is watched for itself, not only seen when a
        // delta fails to send: a model that thinks sends nothing for a while,
        // and the daemon is paying for it.
        let next = tokio::select! {
            next = tokio::time::timeout_at(until, frames.next()) => next,
            () = text.closed() => {
                return Some(Err(ServiceError::Failed("the caller went away".to_string())));
            }
        };
        let chunk = match next {
            Err(_) => {
                return Some(Err(ServiceError::Unreachable(
                    "icanhaz did not finish the completion within the deadline".to_string(),
                )));
            }
            Ok(None) => return None,
            Ok(Some(chunk)) => chunk,
        };
        buf.extend_from_slice(&chunk);
        // Every whole frame in what has arrived.
        while let Some(&[kind, a, b, c, d]) = buf.get(..5) {
            let len = u32::from_be_bytes([a, b, c, d]) as usize;
            if len > MAX_FRAME_BYTES {
                return Some(Err(ServiceError::Failed(format!(
                    "icanhaz sent a frame of {len} bytes"
                ))));
            }
            if buf.len() < 5 + len {
                break;
            }
            let payload: Vec<u8> = buf.drain(..5 + len).skip(5).collect();
            match kind {
                0 => {
                    if text.send(Bytes::from(payload)).await.is_err() {
                        // The caller went away: dropping the stream tells the
                        // daemon, which ends the provider's request.
                        return Some(Err(ServiceError::Failed(
                            "the caller went away".to_string(),
                        )));
                    }
                }
                1 => return Some(Ok(usage_of(&payload))),
                2 => {
                    return Some(Err(ServiceError::Failed(
                        String::from_utf8_lossy(&payload).into_owned(),
                    )));
                }
                // A tool call (kind 3): plugins are offered no tools, so
                // none is asked for; anything else is not this version's.
                _ => {}
            }
        }
    }
}

/// The usage frame's JSON (`{"input_tokens": n, "output_tokens": n}`); a
/// field it lacks is zero.
fn usage_of(payload: &[u8]) -> wit::Usage {
    let v: serde_json::Value = serde_json::from_slice(payload).unwrap_or_default();
    let n = |k: &str| v.get(k).and_then(serde_json::Value::as_u64).unwrap_or(0);
    wit::Usage {
        input_tokens: n("input_tokens"),
        output_tokens: n("output_tokens"),
    }
}

fn to_wire_request(r: wit::CompletionRequest) -> icanhaz_client::inference::CompletionRequest {
    icanhaz_client::inference::CompletionRequest {
        model: r.model,
        messages: r
            .messages
            .into_iter()
            .map(|m| icanhaz_client::inference::Message {
                role: match m.role {
                    wit::Role::User => "user",
                    wit::Role::Assistant => "assistant",
                }
                .to_string(),
                content: m.content,
                tool_calls: Vec::new(),
                tool_call_id: None,
            })
            .collect(),
        // Deliberately none: a plugin has nothing to run a tool with.
        tools: Vec::new(),
        max_tokens: r.max_tokens,
        temperature: r.temperature,
        system: r.system,
    }
}

// ==============================================================================
// Annotate
// ==============================================================================

/// The `annotator-client` resource: one plugin's annotator, under the
/// component grant the mirror holds for it.
#[derive(Clone)]
pub struct AnnotatorClient {
    served: Arc<Served>,
    token: String,
}

impl AnnotatorClient {
    pub fn new(served: Arc<Served>, token: String) -> Self {
        Self { served, token }
    }

    /// One `annotate` call on the session: `unreachable` (and the session
    /// forgotten) when the daemon did not answer.
    async fn call(
        served: &Served,
        token: &str,
        items: &[at::Item],
        mode: at::Mode,
        deadline: Duration,
    ) -> Result<Vec<at::Outcome>, ServiceError> {
        let handle = served.session(Which::Annotate, token).await?;
        let borrowed = ResourceBorrow::from(handle);
        let answer = Client::call(
            deadline,
            icanhaz_client::annotate::Session::annotate(
                served.client(),
                (),
                &borrowed,
                items,
                mode,
            ),
        )
        .await;
        let answer = match answer {
            Ok(answer) => answer,
            Err(err) => {
                served.forget(Which::Annotate).await;
                return Err(unreachable(err));
            }
        };
        let outcomes = answer.map_err(|e| match e {
            at::Error::Denied(sentence) => {
                ServiceError::Capability(CapabilityError::Denied(sentence))
            }
            at::Error::Invalid(why) | at::Error::Failed(why) => ServiceError::Failed(why),
        })?;
        if outcomes.len() != items.len() {
            return Err(ServiceError::Failed(format!(
                "the annotator answered {} outcomes for {} items",
                outcomes.len(),
                items.len()
            )));
        }
        Ok(outcomes)
    }

    async fn annotate(
        &self,
        items: Vec<wit::AnnotationItem>,
        wait_ms: u32,
    ) -> Result<Vec<wit::AnnotationOutcome>, ServiceError> {
        let served = &self.served;
        let deadline = served.deadline();
        let items: Vec<at::Item> = items.into_iter().map(to_wire_item).collect();
        // What is stored comes back at once, and costs no tokens.
        let mut outcomes =
            Self::call(served, &self.token, &items, at::Mode::Stored, deadline).await?;
        // The misses, by position: (position, canonical subject, item).
        let misses: Vec<(usize, String, &at::Item)> = outcomes
            .iter()
            .zip(&items)
            .enumerate()
            .filter(|(_, (o, _))| o.status == at::Status::Pending)
            .map(|(i, (o, item))| (i, o.subject.clone(), item))
            .collect();
        if misses.is_empty() {
            return Ok(outcomes.into_iter().map(from_wire_outcome).collect());
        }

        // Each miss waits on the task already annotating its subject, or on
        // the one this call starts for the rest (if this plugin may start
        // another); the table is changed under one hold of its lock, so two
        // calls cannot both start the same subject.
        let mut waits: Vec<(usize, Waiter)> = Vec::new();
        {
            let mut in_flight = served.in_flight.lock().unwrap_or_else(|e| e.into_inner());
            let mut fresh: Vec<&(usize, String, &at::Item)> = Vec::new();
            for miss in &misses {
                match in_flight.get(&miss.1) {
                    Some(waiter) => waits.push((miss.0, waiter.clone())),
                    None => fresh.push(miss),
                }
            }
            if !fresh.is_empty()
                && let Ok(permit) = Arc::clone(&served.tasks).try_acquire_owned()
            {
                let (tx, rx) = watch::channel(None);
                // One item per subject: the same item twice is one piece of work.
                let mut batch: Vec<at::Item> = Vec::new();
                let mut subjects: Vec<String> = Vec::new();
                for (i, subject, item) in fresh {
                    if !subjects.contains(subject) {
                        in_flight.insert(subject.clone(), rx.clone());
                        subjects.push(subject.clone());
                        batch.push((*item).clone());
                    }
                    waits.push((*i, rx.clone()));
                }
                served.started.fetch_add(1, Ordering::AcqRel);
                let (served, token) = (Arc::clone(&self.served), self.token.clone());
                // Not cancelled when this call's wait runs out: the next call
                // finds the result stored. Bounded by the deadline.
                tokio::spawn(async move {
                    let _permit = permit;
                    let done = Self::call(&served, &token, &batch, at::Mode::Complete, deadline)
                        .await
                        .map(|outcomes| {
                            outcomes
                                .into_iter()
                                .map(|o| (o.subject.clone(), o))
                                .collect::<HashMap<_, _>>()
                        });
                    tx.send_replace(Some(Arc::new(done)));
                    let mut in_flight = served.in_flight.lock().unwrap_or_else(|e| e.into_inner());
                    for subject in subjects {
                        // Only this task's entry: a later task may have
                        // taken the subject since.
                        if in_flight.get(&subject).is_some_and(|w| w.same_channel(&rx)) {
                            in_flight.remove(&subject);
                        }
                    }
                });
            }
        }

        // Wait up to `wait-ms` (never past the deadline) for what is waited on;
        // what is not ready is left `pending`.
        let until = Instant::now() + Duration::from_millis(u64::from(wait_ms)).min(deadline);
        for (i, mut waiter) in waits {
            let ready = tokio::time::timeout_at(until, waiter.wait_for(Option::is_some)).await;
            let Ok(Ok(done)) = ready else { continue };
            let Some(done) = done.clone() else { continue };
            let Some(outcome) = outcomes.get_mut(i) else {
                continue;
            };
            match done.as_ref() {
                Ok(by_subject) => {
                    if let Some(answered) = by_subject.get(&outcome.subject) {
                        *outcome = answered.clone();
                    }
                }
                Err(err) => {
                    let (status, detail) = match err {
                        ServiceError::Capability(CapabilityError::Denied(s)) => {
                            (at::Status::Denied, s.clone())
                        }
                        ServiceError::Capability(CapabilityError::Unavailable) => (
                            at::Status::Denied,
                            "the annotator grant is not held".to_string(),
                        ),
                        ServiceError::Unreachable(s) | ServiceError::Failed(s) => {
                            (at::Status::Failed, s.clone())
                        }
                    };
                    outcome.status = status;
                    outcome.detail = Some(detail);
                }
            }
        }
        Ok(outcomes.into_iter().map(from_wire_outcome).collect())
    }
}

fn to_wire_item(item: wit::AnnotationItem) -> at::Item {
    let field = |f: wit::AnnotationField| at::Field {
        name: f.name,
        value: f.value,
    };
    at::Item {
        subject: item.subject,
        medium: item.medium,
        metadata: item.metadata.into_iter().map(field).collect(),
        context: item.context.into_iter().map(field).collect(),
        parts: item
            .parts
            .into_iter()
            .map(|p| at::Part {
                role: p.role,
                media_type: p.media_type,
                data: Bytes::from(p.data),
            })
            .collect(),
    }
}

fn from_wire_outcome(o: at::Outcome) -> wit::AnnotationOutcome {
    wit::AnnotationOutcome {
        subject: o.subject,
        status: match o.status {
            at::Status::Annotated => wit::AnnotationStatus::Annotated,
            at::Status::Pending => wit::AnnotationStatus::Pending,
            at::Status::Denied => wit::AnnotationStatus::Denied,
            at::Status::Failed => wit::AnnotationStatus::Failed,
        },
        annotation: o.annotation.map(|a| wit::Annotation {
            subject: a.subject,
            content: a.content,
            labels: a
                .labels
                .into_iter()
                .map(|l| wit::AnnotationLabel {
                    name: l.name,
                    score: l.score,
                })
                .collect(),
            reason: a.reason,
            producer: wit::AnnotationProducer {
                annotator: a.producer.annotator,
                model: a.producer.model,
                rubric: a.producer.rubric,
            },
            created: a.created,
            extensions: a
                .extensions
                .into_iter()
                .map(|f| wit::AnnotationField {
                    name: f.name,
                    value: f.value,
                })
                .collect(),
        }),
        source: o.source.map(|s| match s {
            at::Source::Model => wit::AnnotationSource::Model,
            at::Source::Rules => wit::AnnotationSource::Rules,
            at::Source::Store => wit::AnnotationSource::Store,
        }),
        verdict: o.verdict.map(|v| match v {
            at::Verdict::WorthIt => wit::AnnotationVerdict::WorthIt,
            at::Verdict::NotWorthIt => wit::AnnotationVerdict::NotWorthIt,
            at::Verdict::Undecided => wit::AnnotationVerdict::Undecided,
        }),
        detail: o.detail,
    }
}

// ==============================================================================
// The host side of the resources
// ==============================================================================

/// The resource behind `self_`, cloned out of the table (a pair of `Arc`s
/// and a token), so the call runs outside the accessor.
fn resource<T, R: Clone + 'static>(
    accessor: &Accessor<T, WitmProxy>,
    self_: &Resource<R>,
) -> wasmtime::Result<R> {
    Ok(accessor.with(|mut access| {
        let state: &mut WitmProxyCtxView = &mut access.get();
        state.table.get(self_).cloned()
    })?)
}

impl<T> HostInferenceClientWithStore<T> for WitmProxy {
    async fn complete(
        accessor: &Accessor<T, Self>,
        self_: Resource<InferenceClient>,
        request: wit::CompletionRequest,
    ) -> wasmtime::Result<Result<wit::Completion, ServiceError>> {
        let client = resource(accessor, &self_)?;
        Ok(client.complete(request).await)
    }

    async fn stream(
        accessor: &Accessor<T, Self>,
        self_: Resource<InferenceClient>,
        request: wit::CompletionRequest,
    ) -> wasmtime::Result<
        Result<
            (
                StreamReader<u8>,
                FutureReader<Result<wit::Usage, ServiceError>>,
            ),
            ServiceError,
        >,
    > {
        let client = resource(accessor, &self_)?;
        let (text, done) = match client.start(request).await {
            Ok(started) => started,
            Err(err) => return Ok(Err(err)),
        };
        // The text as a body, through the producer content bodies use; the
        // ending as a future resolved once, by the relay.
        let body = http_body_util::StreamBody::new(
            tokio_stream::wrappers::ReceiverStream::new(text)
                .map(|delta| Ok(http_body::Frame::data(delta))),
        )
        .boxed_unsync();
        let ended = async move {
            Ok::<_, wasmtime::Error>(done.await.unwrap_or_else(|_| {
                Err(ServiceError::Unreachable(
                    "the completion's relay ended without a word".to_string(),
                ))
            }))
        };
        accessor.with(|mut access| {
            let store = &mut access.as_context_mut();
            let reader = StreamReader::new(&mut *store, BodyStreamProducer::new(body))?;
            let future = FutureReader::new(&mut *store, ended)?;
            Ok(Ok((reader, future)))
        })
    }

    async fn models(
        accessor: &Accessor<T, Self>,
        self_: Resource<InferenceClient>,
    ) -> wasmtime::Result<Result<Vec<String>, ServiceError>> {
        let client = resource(accessor, &self_)?;
        Ok(client.models().await)
    }

    async fn drop(
        accessor: &Accessor<T, Self>,
        rep: Resource<InferenceClient>,
    ) -> wasmtime::Result<()> {
        accessor.with(|mut access| {
            let state: &mut WitmProxyCtxView = &mut access.get();
            state.table.delete(rep)
        })?;
        Ok(())
    }
}

impl<T> HostAnnotatorClientWithStore<T> for WitmProxy {
    async fn annotate(
        accessor: &Accessor<T, Self>,
        self_: Resource<AnnotatorClient>,
        items: Vec<wit::AnnotationItem>,
        wait_ms: u32,
    ) -> wasmtime::Result<Result<Vec<wit::AnnotationOutcome>, ServiceError>> {
        let client = resource(accessor, &self_)?;
        Ok(client.annotate(items, wait_ms).await)
    }

    async fn drop(
        accessor: &Accessor<T, Self>,
        rep: Resource<AnnotatorClient>,
    ) -> wasmtime::Result<()> {
        accessor.with(|mut access| {
            let state: &mut WitmProxyCtxView = &mut access.get();
            state.table.delete(rep)
        })?;
        Ok(())
    }
}

impl HostInferenceClient for WitmProxyCtxView<'_> {}
impl HostAnnotatorClient for WitmProxyCtxView<'_> {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gates_words_decide_and_nothing_else_does() {
        let denied = |e: &str| match refusal(e) {
            Some(ServiceError::Capability(CapabilityError::Denied(s))) => Some(s),
            _ => None,
        };
        assert_eq!(
            denied("inference denied: out of scope: spends fewer than 20 tokens").as_deref(),
            Some("spends fewer than 20 tokens")
        );
        assert!(denied("inference denied: this grant covers echo, not `x`").is_some());
        for gone in [
            "inference denied: Revoked",
            "inference denied: NotAuthorized",
            "inference denied: not authorized",
            "inference denied: no inference grant for this call",
        ] {
            assert!(
                matches!(
                    refusal(gone),
                    Some(ServiceError::Capability(CapabilityError::Unavailable))
                ),
                "{gone}"
            );
        }
        // A provider's "denied" is someone else's word: a failure.
        for other in [
            "anthropic: HTTP 403 Forbidden: access denied",
            "Revoked",
            "inference: no configured provider serves `x`",
        ] {
            assert!(refusal(other).is_none(), "{other}");
            assert!(matches!(
                call_error(other.to_string()),
                ServiceError::Failed(_)
            ));
        }
    }

    fn frame(kind: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![kind];
        out.extend_from_slice(&u32::try_from(payload.len()).expect("small").to_be_bytes());
        out.extend_from_slice(payload);
        out
    }

    #[tokio::test]
    async fn frames_split_anywhere_relay_as_text_then_usage() {
        let mut all = frame(0, b"hello ");
        all.extend(frame(0, b"world"));
        all.extend(frame(1, br#"{"input_tokens":3,"output_tokens":2}"#));
        // One byte at a time: frames split across chunks reassemble.
        let chunks: Vec<Bytes> = all.iter().map(|b| Bytes::from(vec![*b])).collect();
        let (tx, mut rx) = mpsc::channel(TEXT_BACKLOG);
        let until = Instant::now() + Duration::from_secs(5);
        let ended = relay(futures::stream::iter(chunks), &tx, until).await;
        drop(tx);
        let mut text = Vec::new();
        while let Some(delta) = rx.recv().await {
            text.extend_from_slice(&delta);
        }
        assert_eq!(text, b"hello world");
        let usage = ended.expect("ended").expect("usage");
        assert_eq!((usage.input_tokens, usage.output_tokens), (3, 2));
    }

    #[tokio::test]
    async fn an_error_frame_is_failed_and_no_ending_is_none() {
        let (tx, _rx) = mpsc::channel(TEXT_BACKLOG);
        let until = Instant::now() + Duration::from_secs(5);
        let failed = relay(
            futures::stream::iter([Bytes::from(frame(2, b"provider: overloaded"))]),
            &tx,
            until,
        )
        .await;
        assert!(
            matches!(failed, Some(Err(ServiceError::Failed(s))) if s == "provider: overloaded")
        );
        let cut = relay(
            futures::stream::iter([Bytes::from(frame(0, b"half"))]),
            &tx,
            until,
        )
        .await;
        assert!(cut.is_none(), "no ending frame: the caller asks why");
        // A frame larger than any the daemon sends is not waited for.
        let huge = relay(
            futures::stream::iter([Bytes::from(vec![0, 0xff, 0xff, 0xff, 0xff])]),
            &tx,
            until,
        )
        .await;
        assert!(matches!(huge, Some(Err(ServiceError::Failed(_)))));
    }

    #[tokio::test]
    async fn a_stream_past_its_deadline_is_unreachable() {
        let (tx, _rx) = mpsc::channel(TEXT_BACKLOG);
        let until = Instant::now() + Duration::from_millis(20);
        let stalled = relay(futures::stream::pending::<Bytes>(), &tx, until).await;
        assert!(matches!(stalled, Some(Err(ServiceError::Unreachable(_)))));
    }
}
