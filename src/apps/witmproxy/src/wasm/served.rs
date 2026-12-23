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
//! released at the daemon when it lives on the socket still open, best
//! effort. A plugin removed or replaced closes its `Served`: its sessions
//! are released, its work in flight is dropped (the daemon's calls are
//! reset, so nothing more is generated for it), and nothing reopens one.
//!
//! **Deadlines.** One instant per call (`until`,
//! `--plugins-inference-timeout-ms` from the call's start;
//! [`crate::plugins::icanhaz::Icanhaz::inference_timeout`]) bounds all of
//! it: the wait for the session's lock, its opening, the call, and for a
//! stream every frame and every delta handed to the plugin, and the
//! stream's transport. A daemon that stalls or dies is `unreachable`, never
//! a hang on the proxy's path, and calls queued behind each other do not
//! add up their deadlines. `annotate`'s stored lookup is bounded by
//! `wait-ms` plus [`STORED_ALLOWANCE`].
//!
//! **Errors, by where they came from, then by the gate's own words.** The
//! daemon's errors are strings. No answer (transport, deadline) is
//! `unreachable`; a kind-2 frame in the stream (the provider's) is
//! `failed`. An `Err` from `open`, `complete` or `models` is read as the
//! gate's only when it carries the gate's tag (`inference denied: `, from
//! `annotate_core::refusal`): then `out of scope: <s>` and a model the grant
//! does not cover are `capability(denied(…))`, and exactly the gate's words
//! for a grant that is gone (revoked, not authorized, no inference grant)
//! are `capability(unavailable)`. Every other string is `failed`, whatever
//! it says (an unrecognised refusal is not taken to mean the grant is
//! gone). A stream that ends with neither its usage nor an error frame: the
//! daemon is asked what it holds; a grant it no longer holds was revoked
//! (`capability(unavailable)`), anything else is `unreachable`.
//!
//! **Annotate's wait.** `annotate(items, wait-ms)` asks the daemon for what
//! is stored first (`mode: stored`, no model call). The misses are annotated
//! (`mode: complete`) in a task that is not cancelled when the wait runs out,
//! so the next call finds them stored. A per-plugin table of the items in
//! flight, keyed as the store keys them (canonical subject and content
//! digest, `annotate_core::prepare`), makes two overlapping calls for the
//! same items wait on one piece of work, and at most [`MAX_ANNOTATE_TASKS`]
//! run per plugin at once.
//!
//! **Limits.** What the daemon would refuse is refused here first, with the
//! reason, as `failed`: an annotate call over the component's limits
//! (`annotate_core::check_limits`: 64 items, 16 KiB a part, 256 KiB a call),
//! a completion of more than [`MAX_MESSAGES`] messages or [`MAX_REQUEST_BYTES`]
//! of text.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use annotate_core::refusal::{GATE_TAG, OUT_OF_SCOPE, SPENT, is_provider_error, is_spent};
use bytes::Bytes;
use futures::StreamExt as _;
use http_body_util::BodyExt as _;
use icanhaz_client::annotate_types as at;
use icanhaz_client::{CONTROL_DEADLINE, CallError, Client, ResourceBorrow};
use tokio::sync::{Semaphore, mpsc, oneshot, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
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

/// The most inference calls one plugin may have in flight at once, and the
/// most synchronous annotate calls (stored lookups). Past it a call is
/// refused at once (`failed("busy: …")`), not queued: a plugin's event has
/// a few seconds, and a queue would only hold its share of the daemon's
/// socket longer. Eight is more than a page's worth of calls at once.
pub const MAX_CALLS: usize = 8;

/// The most of the daemon's streams all plugins' calls together may hold
/// at once (host review, 1). The daemon caps one socket at 1,024 streams
/// (`MAX_STREAMS_PER_SOCKET`), and witmproxy's grant feed, its settings
/// polls and its session releases ride the same socket as every plugin's
/// calls: half of it is reserved for them, so no number of plugins can
/// starve the feed of a stream. Reserved headroom rather than a
/// connection of the feed's own: the feed must see the same session
/// (`applications.*` binds per socket, and a reconnect is what makes it
/// reconcile), and a second socket per daemon would be a second session to
/// prove and keep. Each plugin holds at most `2 × MAX_CALLS +
/// MAX_ANNOTATE_TASKS` of these, so twenty-five plugins at their share fit.
pub const MAX_SERVED_STREAMS: usize = 512;

/// The process's share of the daemon's streams for plugins' calls.
fn served_streams() -> &'static Arc<Semaphore> {
    static STREAMS: std::sync::OnceLock<Arc<Semaphore>> = std::sync::OnceLock::new();
    STREAMS.get_or_init(|| Arc::new(Semaphore::new(MAX_SERVED_STREAMS)))
}

/// A call's right to run: one of its plugin's `MAX_CALLS` of its kind, and
/// one of the process's `MAX_SERVED_STREAMS`, held until the call (for a
/// stream: the relay) ends.
struct Permit {
    _plugin: tokio::sync::OwnedSemaphorePermit,
    _stream: tokio::sync::OwnedSemaphorePermit,
}

/// Take a permit from `plugin` and the shared streams at once, or refuse.
fn permit(plugin: &Arc<Semaphore>, what: &str) -> Result<Permit, ServiceError> {
    let busy = || {
        ServiceError::Failed(format!(
            "busy: this plugin has {MAX_CALLS} {what} in flight at icanhaz; try again when one ends"
        ))
    };
    let plugin = Arc::clone(plugin)
        .try_acquire_owned()
        .map_err(|_none| busy())?;
    let stream = Arc::clone(served_streams())
        .try_acquire_owned()
        .map_err(|_none| busy())?;
    Ok(Permit {
        _plugin: plugin,
        _stream: stream,
    })
}

/// How much longer than `wait-ms` the stored lookup of an `annotate` call
/// may take: two seconds, for one control call that reads the store and
/// asks no model. A daemon slower than that is `unreachable` for the call
/// (the plugin asked to wait `wait-ms`, not a deadline). Two, not one: a
/// daemon with annotate work of this plugin's in flight, on a loaded
/// machine, was seen to take over a second for the lookup.
pub const STORED_ALLOWANCE: Duration = Duration::from_secs(2);

/// The most messages a completion may carry, and the most text (content,
/// roles, the system prompt) across them: the daemon's own limits
/// (`host/src/inference.rs`, `MAX_MESSAGES`, `MAX_REQUEST_BYTES`), checked
/// here so the plugin is told why before anything is sent.
pub const MAX_MESSAGES: usize = 1024;
/// See [`MAX_MESSAGES`].
pub const MAX_REQUEST_BYTES: usize = 1024 * 1024;

/// The most text one completion may return to the plugin through `complete`
/// (the provider is sent a token bound, so this is only a backstop against
/// a daemon that sends more).
const MAX_COMPLETION_BYTES: usize = 4 * 1024 * 1024;

/// The largest frame the daemon's completion stream is believed for: a
/// text delta, a usage record or an error message is far smaller.
const MAX_FRAME_BYTES: usize = 1024 * 1024;

/// How many text deltas wait for the plugin to read them before the relay
/// waits too (and so the daemon's stream does), until the deadline.
const TEXT_BACKLOG: usize = 64;

/// The most bytes of text waiting for the plugin to read them (host review,
/// 8): a hostile daemon's deltas cannot make witmproxy hold more than this
/// per completion, however few deltas carry it.
const TEXT_BACKLOG_BYTES: usize = 256 * 1024;

/// The largest text delta handed on: a provider streams words, not pages.
const MAX_DELTA_BYTES: usize = 64 * 1024;

/// One delta, and its share of the byte budget, returned when it is read.
type Delta = (Bytes, tokio::sync::OwnedSemaphorePermit);

/// The relay's end of the text channel: deltas, bounded in count and bytes.
struct TextTx {
    tx: mpsc::Sender<Delta>,
    budget: Arc<Semaphore>,
}

/// The text channel of one completion.
fn text_channel() -> (TextTx, mpsc::Receiver<Delta>) {
    let (tx, rx) = mpsc::channel(TEXT_BACKLOG);
    (
        TextTx {
            tx,
            budget: Arc::new(Semaphore::new(TEXT_BACKLOG_BYTES)),
        },
        rx,
    )
}

/// `text` cut to at most `n` bytes, at a character boundary: what a plugin
/// is handed of a field a daemon fills (host review, 8).
fn cut(mut text: String, n: usize) -> String {
    if text.len() > n {
        let mut at = n;
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        text.truncate(at);
    }
    text
}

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
    session: Arc<SessionInner>,
}

/// A session open at the daemon, shared by the slot and by every call
/// using it (host review, 3). A session the slot lets go of (replaced, its
/// socket failed, the plugin closed) is marked stale and released at the
/// daemon when the last call using it ends, never under a call still on
/// it; one on a socket that has gone is not released (the daemon did).
struct SessionInner {
    handle: Bytes,
    /// The socket it was minted on.
    socket: Option<u64>,
    stale: std::sync::atomic::AtomicBool,
    icanhaz: Icanhaz,
    released: watch::Sender<u64>,
}

/// A call's hold on a session: the session is not released while it lives.
type SessionUse = Arc<SessionInner>;

impl SessionInner {
    fn handle(&self) -> Bytes {
        self.handle.clone()
    }
}

impl Drop for SessionInner {
    fn drop(&mut self) {
        if !self.stale.load(Ordering::Acquire) || self.icanhaz.sockets_opened() != self.socket {
            return;
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let client = self.icanhaz.client().clone();
        let (handle, settled) = (self.handle.clone(), self.released.clone());
        runtime.spawn(async move {
            match Client::call(
                CONTROL_DEADLINE,
                icanhaz_client::release_handle(&client, handle),
            )
            .await
            {
                Ok(released) => {
                    if !released {
                        tracing::debug!("an icanhaz session was gone already");
                    }
                    settled.send_modify(|n| *n += 1);
                }
                Err(err) => {
                    tracing::debug!(%err, "an icanhaz session was not released; it goes with its connection");
                }
            }
        });
    }
}

/// An item as the daemon's store keys it: its canonical subject and the
/// digest of its content (`annotate_core::prepare`). Two items with one
/// address and different metadata or parts are two keys.
type Key = (String, String);

/// What one background annotate task produced: each item's outcome by its
/// key, or why the call failed.
type Finished = Result<HashMap<Key, at::Outcome>, ServiceError>;

/// Who waits on a task: a receiver that holds `Some` once it is done.
type Waiter = watch::Receiver<Option<Arc<Finished>>>;

/// One plugin's side of the daemon-served capabilities. One per installed
/// plugin subject, owned by the registry, shared by every resource built for
/// that plugin, so its sessions and its work in flight outlive an event.
pub struct Served {
    icanhaz: Icanhaz,
    /// The mirror of what witmproxy holds, and this plugin's subject in it:
    /// what says whether a refused call's grant is still held.
    mirror: Option<Arc<crate::plugins::mirror::Mirror>>,
    subject: String,
    inference: tokio::sync::Mutex<Option<Opened>>,
    annotate: tokio::sync::Mutex<Option<Opened>>,
    /// Items being annotated now, with the task's result to wait on.
    in_flight: Mutex<HashMap<Key, Waiter>>,
    /// How the last background task for an item ended when it did not
    /// annotate it ([`Endings`]).
    endings: Mutex<Endings>,
    tasks: Arc<Semaphore>,
    /// The plugin's inference calls in flight (`MAX_CALLS`).
    calls: Arc<Semaphore>,
    /// The plugin's synchronous annotate calls in flight (`MAX_CALLS`).
    lookups: Arc<Semaphore>,
    /// Fired when the plugin is removed or replaced: nothing opens a session
    /// after it, and every call and task in flight ends.
    closed: CancellationToken,
    /// How many annotate tasks were started (tests).
    started: AtomicU64,
    /// How many sessions were opened (tests).
    opened: AtomicU64,
    /// How many annotate calls the plugin made, answered or not (tests).
    #[cfg(test)]
    annotate_count: AtomicU64,
    /// How many sessions the daemon confirmed it no longer holds (tests).
    released: watch::Sender<u64>,
    /// How many annotate calls are waiting on work in flight (tests).
    waiting: watch::Sender<usize>,
}

impl std::fmt::Debug for Served {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Served").finish_non_exhaustive()
    }
}

/// What is left of `until`, for a call bounded by it.
fn left(until: Instant) -> Duration {
    until.saturating_duration_since(Instant::now())
}

/// No answer from the daemon, as the plugin sees it.
///
/// A fixed sentence (host review, 5): the transport's own text names the
/// daemon's address, its socket's path or its iroh locator, which a plugin
/// could copy into its traffic. The detail goes to the host's log.
fn unreachable(err: CallError) -> ServiceError {
    tracing::debug!(%err, "a plugin's call on icanhaz got no answer");
    ServiceError::Unreachable(
        match err {
            CallError::Unreachable(_) => "icanhaz is unreachable",
            CallError::Deadline(_) => "icanhaz did not answer within the deadline",
        }
        .to_string(),
    )
}

/// `held` failed: the same, for the plugin.
fn held_failed(err: &anyhow::Error) -> ServiceError {
    tracing::debug!(error = %format!("{err:#}"), "icanhaz did not say what it holds");
    ServiceError::Unreachable("icanhaz is unreachable".to_string())
}

/// The deadline passed before the daemon answered.
fn too_late(what: &str) -> ServiceError {
    ServiceError::Unreachable(format!("icanhaz did not answer {what} within the deadline"))
}

/// What a call answers once the plugin is gone.
fn gone() -> ServiceError {
    ServiceError::Capability(CapabilityError::Unavailable)
}

impl Served {
    /// A plugin's served capabilities over the platform client `icanhaz`.
    /// A plugin's served capabilities over the platform client `icanhaz`,
    /// for the plugin `subject` names in `mirror`.
    pub fn new(
        icanhaz: Icanhaz,
        mirror: Option<Arc<crate::plugins::mirror::Mirror>>,
        subject: &str,
    ) -> Arc<Self> {
        Arc::new(Self {
            icanhaz,
            mirror,
            subject: subject.to_string(),
            inference: tokio::sync::Mutex::new(None),
            annotate: tokio::sync::Mutex::new(None),
            in_flight: Mutex::new(HashMap::new()),
            endings: Mutex::new(Endings::default()),
            tasks: Arc::new(Semaphore::new(MAX_ANNOTATE_TASKS)),
            calls: Arc::new(Semaphore::new(MAX_CALLS)),
            lookups: Arc::new(Semaphore::new(MAX_CALLS)),
            closed: CancellationToken::new(),
            started: AtomicU64::new(0),
            opened: AtomicU64::new(0),
            #[cfg(test)]
            annotate_count: AtomicU64::new(0),
            released: watch::channel(0).0,
            waiting: watch::channel(0).0,
        })
    }

    /// How many background annotate tasks this plugin started so far.
    #[cfg(test)]
    pub(crate) fn annotate_tasks_started(&self) -> u64 {
        self.started.load(Ordering::Acquire)
    }

    /// How many annotate calls this plugin made so far, including those
    /// answered from the store without a task.
    #[cfg(test)]
    pub(crate) fn annotate_calls(&self) -> u64 {
        self.annotate_count.load(Ordering::Acquire)
    }

    /// Wait until no annotate task of this plugin is in flight (tests).
    #[cfg(test)]
    pub(crate) async fn idle(&self) {
        let _all = self
            .tasks
            .acquire_many(u32::try_from(MAX_ANNOTATE_TASKS).expect("four"))
            .await
            .expect("the semaphore is never closed");
    }

    /// How many sessions this plugin opened so far (tests).
    #[cfg(test)]
    pub(crate) fn sessions_opened(&self) -> u64 {
        self.opened.load(Ordering::Acquire)
    }

    /// Wait until at most `n` annotate tasks are in flight (tests).
    #[cfg(test)]
    pub(crate) async fn tasks_at_most(&self, n: usize) {
        let _free = self
            .tasks
            .acquire_many(u32::try_from(MAX_ANNOTATE_TASKS - n).expect("small"))
            .await
            .expect("the semaphore is never closed");
    }

    /// Wait until `n` annotate calls are waiting on work in flight (tests).
    #[cfg(test)]
    pub(crate) async fn waiting_at_least(&self, n: usize) {
        let mut seen = self.waiting.subscribe();
        seen.wait_for(|w| *w >= n)
            .await
            .expect("the sender lives in `self`");
    }

    /// Wait until the daemon confirmed it holds `n` of this plugin's
    /// sessions no longer (tests).
    #[cfg(test)]
    pub(crate) async fn released_at_least(&self, n: u64) {
        let mut seen = self.released.subscribe();
        seen.wait_for(|r| *r >= n)
            .await
            .expect("the sender lives in `self`");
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
    /// this token on this socket. The wait for the lock and the open are
    /// both bounded by `until`, the calling call's own deadline.
    async fn session(
        &self,
        which: Which,
        token: &str,
        until: Instant,
    ) -> Result<SessionUse, ServiceError> {
        if self.closed.is_cancelled() {
            return Err(gone());
        }
        let mut opened = tokio::time::timeout_at(until, self.slot(which).lock())
            .await
            .map_err(|_elapsed| too_late("the session"))?;
        // Checked again under the lock: `close` takes it too, so nothing
        // opens a session after the plugin is gone.
        if self.closed.is_cancelled() {
            return Err(gone());
        }
        let socket = self.icanhaz.sockets_opened();
        if let Some(o) = opened.as_ref()
            && o.token == token
            && o.session.socket == socket
        {
            return Ok(Arc::clone(&o.session));
        }
        // The one it replaces is released once no call uses it.
        if let Some(old) = opened.take() {
            old.session.stale.store(true, Ordering::Release);
        }
        let client = self.client();
        let handle: Result<Bytes, String> = match which {
            Which::Inference => {
                Client::call(left(until), icanhaz_client::inference::open(client, token))
                    .await
                    .map_err(unreachable)?
                    .map(|own| AsRef::<Bytes>::as_ref(&own).clone())
            }
            Which::Annotate => {
                match Client::call(left(until), icanhaz_client::annotate::open(client, token)).await
                {
                    Ok(opened) => opened.map(|own| AsRef::<Bytes>::as_ref(&own).clone()),
                    // The router refuses a token it cannot resolve by
                    // failing the invocation: asked why, not taken as a
                    // daemon that is away.
                    Err(CallError::Unreachable(_)) => {
                        return Err(self.annotate_refused(token, until).await);
                    }
                    Err(err) => return Err(unreachable(err)),
                }
            }
        };
        let handle = handle.map_err(classify)?;
        self.opened.fetch_add(1, Ordering::AcqRel);
        // The socket the session was minted on: read after the open, which
        // is what dialled one if the last had gone.
        let session = Arc::new(SessionInner {
            handle,
            socket: self.icanhaz.sockets_opened(),
            stale: std::sync::atomic::AtomicBool::new(false),
            icanhaz: self.icanhaz.clone(),
            released: self.released.clone(),
        });
        *opened = Some(Opened {
            token: token.to_string(),
            session: Arc::clone(&session),
        });
        Ok(session)
    }

    /// Forget `which`'s session after a call on it failed in transport:
    /// the next call opens another. Not after a call ran past its deadline
    /// (host review, 3): the session is fine, and other calls of the plugin
    /// may be on it. Released when the last call using it ends, if its
    /// socket still stands.
    ///
    /// Within the call's deadline (host review, 4): a slot another call
    /// holds (opening a session on a stalled daemon) is left as it is; that
    /// call finds out for itself.
    async fn forget(&self, which: Which, until: Instant) {
        let Ok(mut opened) = tokio::time::timeout_at(until, self.slot(which).lock()).await else {
            return;
        };
        if let Some(old) = opened.take() {
            old.session.stale.store(true, Ordering::Release);
        }
    }

    /// The plugin is gone (removed, or replaced by another publisher's):
    /// every call and annotate task in flight ends (dropping its daemon
    /// call, which the transport resets, so no more is generated for it),
    /// nothing opens a session from now on, and both sessions are
    /// released.
    pub async fn close(&self) {
        self.closed.cancel();
        for which in [Which::Inference, Which::Annotate] {
            if let Some(old) = self.slot(which).lock().await.take() {
                old.session.stale.store(true, Ordering::Release);
            }
        }
    }

    /// Why the daemon failed an annotate invocation on `token` (host
    /// review, 2). The component router refuses a revoked or unknown token
    /// (`resolve_token`) and a call outside the grant's clause (`admit`) by
    /// failing the invocation, which reads here as a transport error. So it
    /// is asked: the mirror first (the feed has usually delivered the
    /// revocation), then the daemon's own list (`held`). A grant, or the
    /// inference grant lent to it, that is not held is
    /// `capability(unavailable)`. One still held was refused for another
    /// reason, its clause most likely: the daemon's answer does not say
    /// which, so it is `failed`. To tell a clause's refusal apart (and give
    /// its sentence), the router would have to answer the call with the
    /// function's own error (`annotate`'s `error.denied(sentence)`) rather
    /// than fail the invocation. No answer to `held` is `unreachable`.
    async fn annotate_refused(&self, token: &str, until: Instant) -> ServiceError {
        if let Some(mirror) = &self.mirror
            && mirror
                .served_token(&self.subject, &wit::CapabilityKind::Annotator)
                .as_deref()
                != Some(token)
        {
            return gone();
        }
        let lent = self
            .mirror
            .as_ref()
            .and_then(|m| m.delegated_of(token))
            .unwrap_or_default();
        match tokio::time::timeout_at(until, self.icanhaz.held()).await {
            Ok(Ok(holdings)) => {
                let holds = |t: &str| holdings.grants.iter().any(|g| g.token == t);
                if !holds(token) || !lent.iter().all(|t| holds(t)) {
                    gone()
                } else {
                    ServiceError::Failed("icanhaz refused the annotate call".to_string())
                }
            }
            Ok(Err(err)) => held_failed(&err),
            Err(_elapsed) => too_late("why it refused"),
        }
    }

    /// Why a completion stream ended with neither its usage nor an error
    /// frame: the daemon is asked what it holds. A grant it no longer holds
    /// was revoked mid-stream; one it holds, or no answer, is a stream that
    /// broke.
    ///
    /// Asked within the call's own deadline (host review, 4): the call
    /// takes no longer than it may, whatever happens after its stream.
    async fn why_ended(&self, token: &str, until: Instant) -> ServiceError {
        match tokio::time::timeout_at(until, self.icanhaz.held()).await {
            Ok(Ok(holdings)) if !holdings.grants.iter().any(|g| g.token == token) => gone(),
            Ok(Ok(_)) => ServiceError::Unreachable(
                "the completion ended before icanhaz said how it went".to_string(),
            ),
            Ok(Err(err)) => held_failed(&err),
            Err(_elapsed) => too_late("how the completion ended"),
        }
    }
}

// ==============================================================================
// The gate's words
// ==============================================================================

/// The gate's exact words for a grant that is gone: `Denied`'s debug form
/// for a revoked or unauthorised grant (`host/src/raw.rs`,
/// `host/src/inference.rs`: `format!("inference denied: {d:?}")`), and the
/// gate's own sentences for a token that names no live inference grant.
const GONE: &[&str] = &[
    "Revoked",
    "NotAuthorized",
    "not authorized",
    "no inference grant for this call",
];

/// What an `Err` string from `open`, `complete` or `models` means. Only the
/// gate's tagged words are a refusal (`inference denied: `,
/// `annotate_core::refusal::GATE_TAG`): a call out of the grant's scope, or
/// a model its list does not cover, is `denied` with the gate's sentence; a
/// grant that is gone, in exactly the words above, is `unavailable`.
/// Everything else (an unrecognised refusal, `Unsupported`, `invalid
/// scope`, a provider's or a remote peer's words, an untagged `out of
/// scope`) is `failed`, with the text, so nothing is taken to mean more
/// than it says. (`annotate_core::refusal::is_refusal` does not fit as is:
/// it accepts an untagged `out of scope` and does not tell `denied` from
/// `unavailable`; its constants are shared.)
fn classify(error: String) -> ServiceError {
    let Some(rest) = error.strip_prefix(GATE_TAG) else {
        return ServiceError::Failed(error);
    };
    if let Some(sentence) = rest.strip_prefix(OUT_OF_SCOPE) {
        return ServiceError::Capability(CapabilityError::Denied(sentence.to_string()));
    }
    if rest.starts_with("this grant covers ") {
        return ServiceError::Capability(CapabilityError::Denied(rest.to_string()));
    }
    if GONE.contains(&rest) {
        return gone();
    }
    ServiceError::Failed(error)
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

/// What a started completion hands its caller: the text deltas, and how it
/// ended, once.
type Started = (
    mpsc::Receiver<Delta>,
    oneshot::Receiver<Result<wit::Usage, ServiceError>>,
);

impl InferenceClient {
    pub fn new(served: Arc<Served>, token: String) -> Self {
        Self { served, token }
    }

    /// Start a completion. The relay runs on its own task, bounded by the
    /// call's deadline: the plugin not reading, or letting go of the
    /// stream, ends it, and the daemon's call with it (the daemon then
    /// charges what was generated so far, and stops the provider).
    async fn start(&self, request: wit::CompletionRequest) -> Result<Started, ServiceError> {
        check_request(&request)?;
        let served = &self.served;
        let permit = permit(&served.calls, "inference calls")?;
        let until = Instant::now() + served.deadline();
        let session = served.session(Which::Inference, &self.token, until).await?;
        let request = to_wire_request(request);
        let borrowed = ResourceBorrow::from(session.handle());
        // Dialled here: the stream's transport, spawned below, then borrows
        // nothing of this client.
        let dialled = icanhaz_client::Dial::dial(served.client());
        let call = icanhaz_client::inference::Session::complete(dialled, &borrowed, &request);
        let (started, io) = match Client::call(left(until), call).await {
            Ok(answer) => answer,
            Err(err) => {
                if matches!(err, CallError::Unreachable(_)) {
                    served.forget(Which::Inference, until).await;
                }
                return Err(unreachable(err));
            }
        };
        // The stream's transport, bounded by the deadline and ended with
        // the relay.
        let over = tokio_util::sync::CancellationToken::new();
        let ended = over.clone().drop_guard();
        let io = tokio::spawn(async move {
            let _ended = ended;
            match tokio::time::timeout_at(until, io).await {
                Ok(Err(err)) => tracing::debug!(?err, "an inference stream's transport ended"),
                Err(_) => {
                    tracing::debug!("an inference stream's transport ran past its deadline")
                }
                Ok(Ok(())) => {}
            }
        });
        let frames = match started {
            // Ended with the transport, or a daemon gone mid-stream would be
            // noticed only at the deadline.
            Ok(frames) => Box::pin(icanhaz_client::until_over(frames, over)),
            Err(refused) => {
                io.abort();
                return Err(classify(refused));
            }
        };
        let (text_tx, text_rx) = text_channel();
        let (done_tx, done_rx) = oneshot::channel();
        let (served, token) = (Arc::clone(&self.served), self.token.clone());
        tokio::spawn(async move {
            // The call's share, and its session, held until its stream ends.
            let _held = (permit, session);
            let ended = relay(frames, &text_tx, until, &served.closed).await;
            // The daemon's stream is dropped by now (it was moved into the
            // relay): its transport goes too.
            io.abort();
            let ended = match ended {
                Some(ended) => ended,
                None => Err(served.why_ended(&token, until).await),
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
        while let Some((delta, _budget)) = text.recv().await {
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
        let _permit = permit(&served.calls, "inference calls")?;
        let until = Instant::now() + served.deadline();
        let session = served.session(Which::Inference, &self.token, until).await?;
        let borrowed = ResourceBorrow::from(session.handle());
        let listed = match Client::call(
            left(until),
            icanhaz_client::inference::Session::models(served.client(), &borrowed),
        )
        .await
        {
            Ok(listed) => listed,
            Err(err) => {
                if matches!(err, CallError::Unreachable(_)) {
                    served.forget(Which::Inference, until).await;
                }
                return Err(unreachable(err));
            }
        };
        // Capped (host review, 8): a daemon cannot hand a plugin an
        // unbounded list.
        Ok(listed
            .map_err(classify)?
            .into_iter()
            .take(MAX_MODELS)
            .map(|m| cut(m.model, MAX_NAME))
            .collect())
    }
}

/// Refuse a completion the daemon would refuse, before anything is sent.
fn check_request(request: &wit::CompletionRequest) -> Result<(), ServiceError> {
    if request.messages.len() > MAX_MESSAGES {
        return Err(ServiceError::Failed(format!(
            "{} messages: at most {MAX_MESSAGES} per completion",
            request.messages.len()
        )));
    }
    let bytes = request
        .messages
        .iter()
        .map(|m| {
            m.content.len()
                + match m.role {
                    wit::Role::User => "user".len(),
                    wit::Role::Assistant => "assistant".len(),
                }
        })
        .chain(request.system.iter().map(String::len))
        .fold(0usize, usize::saturating_add);
    if bytes > MAX_REQUEST_BYTES {
        return Err(ServiceError::Failed(format!(
            "{bytes} bytes of text: at most {MAX_REQUEST_BYTES} per completion"
        )));
    }
    Ok(())
}

/// Relay a completion's frames (`[kind: u8][len: u32 BE][payload]`): text
/// deltas to `text`, until the usage frame (`Ok`), an error frame
/// (`failed`), the deadline (`unreachable`, for the daemon not finishing
/// and for the plugin not reading alike), the caller going away or the
/// plugin closed. `None`: the stream ended with neither frame, for the
/// caller to find out why. Returning drops `frames`, which resets the
/// daemon's call.
async fn relay(
    frames: impl futures::Stream<Item = Bytes> + Unpin,
    text: &TextTx,
    until: Instant,
    closed: &CancellationToken,
) -> Option<Result<wit::Usage, ServiceError>> {
    let mut frames = frames;
    let mut buf: Vec<u8> = Vec::new();
    let went_away = || {
        Some(Err(ServiceError::Failed(
            "the caller went away".to_string(),
        )))
    };
    loop {
        // The caller going away is watched for itself, not only seen when a
        // delta fails to send: a model that thinks sends nothing for a while,
        // and the daemon is paying for it.
        let next = tokio::select! {
            next = tokio::time::timeout_at(until, frames.next()) => next,
            () = text.tx.closed() => return went_away(),
            () = closed.cancelled() => return Some(Err(gone())),
        };
        let chunk = match next {
            Err(_) => return Some(Err(too_late("the completion"))),
            Ok(None) => return None,
            Ok(Some(chunk)) => chunk,
        };
        // Checked before it is kept: no chunk makes the buffer more than
        // one frame of the largest kind.
        if buf.len() + chunk.len() > 5 + MAX_FRAME_BYTES {
            return Some(Err(ServiceError::Failed(
                "icanhaz sent more than a frame's worth at once".to_string(),
            )));
        }
        buf.extend_from_slice(&chunk);
        // Every whole frame in what has arrived.
        while let Some(&[kind, a, b, c, d]) = buf.get(..5) {
            let len = u32::from_be_bytes([a, b, c, d]) as usize;
            if len > MAX_FRAME_BYTES || (kind == 0 && len > MAX_DELTA_BYTES) {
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
                    // Handed to the plugin under the same deadline: a plugin
                    // that does not read holds the relay (and the daemon's
                    // stream) no longer than the call may take.
                    let bytes = u32::try_from(payload.len()).unwrap_or(u32::MAX);
                    let send = async {
                        let budget = Arc::clone(&text.budget)
                            .acquire_many_owned(bytes)
                            .await
                            .map_err(|_closed| ())?;
                        text.tx
                            .send((Bytes::from(payload), budget))
                            .await
                            .map_err(|_gone| ())
                    };
                    let sent = tokio::select! {
                        sent = tokio::time::timeout_at(until, send) => sent,
                        () = closed.cancelled() => return Some(Err(gone())),
                    };
                    match sent {
                        Ok(Ok(())) => {}
                        Ok(Err(_)) => return went_away(),
                        Err(_) => {
                            return Some(Err(ServiceError::Unreachable(
                                "the plugin did not read the completion within the deadline"
                                    .to_string(),
                            )));
                        }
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

    /// One `annotate` call on the session, all of it by `until`:
    /// `unreachable` (and the session forgotten) when the daemon did not
    /// answer.
    async fn call(
        served: &Served,
        token: &str,
        items: &[at::Item],
        mode: at::Mode,
        until: Instant,
    ) -> Result<Vec<at::Outcome>, ServiceError> {
        let session = served.session(Which::Annotate, token, until).await?;
        let borrowed = ResourceBorrow::from(session.handle());
        let answer = Client::call(
            left(until),
            icanhaz_client::annotate::Session::annotate(served.client(), &borrowed, items, mode),
        )
        .await;
        let answer = match answer {
            Ok(answer) => answer,
            Err(CallError::Unreachable(_)) => {
                // Refused by the router, or the daemon is away: asked which.
                let why = served.annotate_refused(token, until).await;
                if matches!(why, ServiceError::Unreachable(_)) {
                    served.forget(Which::Annotate, until).await;
                }
                return Err(why);
            }
            // Past the deadline: the session stays (others may be on it).
            Err(err) => return Err(unreachable(err)),
        };
        drop(session);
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

    /// [`AnnotatorClient::annotate`], for tests that hold a resource past
    /// a change at the daemon.
    #[cfg(test)]
    pub(crate) async fn annotate_for_test(
        &self,
        items: Vec<wit::AnnotationItem>,
        wait_ms: u32,
    ) -> Result<Vec<wit::AnnotationOutcome>, ServiceError> {
        self.annotate(items, wait_ms).await
    }

    async fn annotate(
        &self,
        items: Vec<wit::AnnotationItem>,
        wait_ms: u32,
    ) -> Result<Vec<wit::AnnotationOutcome>, ServiceError> {
        let served = &self.served;
        #[cfg(test)]
        served.annotate_count.fetch_add(1, Ordering::AcqRel);
        let _permit = permit(&served.lookups, "annotate calls")?;
        let start = Instant::now();
        let deadline = served.deadline();
        let wait = Duration::from_millis(u64::from(wait_ms)).min(deadline);
        let items: Vec<at::Item> = items.into_iter().map(to_wire_item).collect();
        // The component's limits, and each item's key as its store keys it.
        let core: Vec<annotate_core::Item> = items.iter().map(to_core_item).collect();
        annotate_core::check_limits(&core).map_err(ServiceError::Failed)?;
        let keys: Vec<Key> = core
            .iter()
            .map(|item| {
                let prepared = annotate_core::prepare(item);
                (prepared.subject, prepared.content)
            })
            .collect();
        // What is stored comes back at once, and costs no tokens: bounded by
        // the wait the plugin asked for, and a small allowance.
        let stored_until = start + (wait + STORED_ALLOWANCE).min(deadline);
        let stored =
            Self::call(served, &self.token, &items, at::Mode::Stored, stored_until).await?;
        let mut outcomes: Vec<wit::AnnotationOutcome> =
            stored.iter().cloned().map(from_wire_outcome).collect();
        let misses: Vec<usize> = stored
            .iter()
            .enumerate()
            .filter(|(_, o)| o.status == at::Status::Pending)
            .map(|(i, _)| i)
            .collect();
        if misses.is_empty() {
            return Ok(outcomes);
        }

        // Each miss waits on the task already annotating its key, or on the
        // one this call starts for the rest (if this plugin may start
        // another); the table is changed under one hold of its lock, so two
        // calls cannot both start the same item.
        let mut waits: Vec<(usize, Waiter)> = Vec::new();
        {
            let mut in_flight = served.in_flight.lock().unwrap_or_else(|e| e.into_inner());
            let mut fresh: Vec<usize> = Vec::new();
            for &i in &misses {
                let Some(key) = keys.get(i) else { continue };
                match in_flight.get(key) {
                    Some(waiter) => waits.push((i, waiter.clone())),
                    None => fresh.push(i),
                }
            }
            if !fresh.is_empty()
                && !served.closed.is_cancelled()
                && let Ok(permit) = Arc::clone(&served.tasks).try_acquire_owned()
                && let Ok(stream) = Arc::clone(served_streams()).try_acquire_owned()
            {
                let (tx, rx) = watch::channel(None);
                // One item per key: the same item twice is one piece of work.
                let mut batch: Vec<at::Item> = Vec::new();
                let mut batch_keys: Vec<Key> = Vec::new();
                for &i in &fresh {
                    let (Some(key), Some(item)) = (keys.get(i), items.get(i)) else {
                        continue;
                    };
                    if !batch_keys.contains(key) {
                        in_flight.insert(key.clone(), rx.clone());
                        batch_keys.push(key.clone());
                        batch.push(item.clone());
                    }
                    waits.push((i, rx.clone()));
                }
                served.started.fetch_add(1, Ordering::AcqRel);
                let (served, token) = (Arc::clone(&self.served), self.token.clone());
                // Not cancelled when this call's wait runs out: the next call
                // finds the result stored. Bounded by its own deadline, and
                // ended (its daemon call dropped) when the plugin is gone.
                tokio::spawn(async move {
                    let _permit = (permit, stream);
                    let until = Instant::now() + served.deadline();
                    let done = tokio::select! {
                        done = Self::call(&served, &token, &batch, at::Mode::Complete, until) => done,
                        () = served.closed.cancelled() => Err(gone()),
                    };
                    let done = done.map(|outcomes| {
                        batch_keys
                            .iter()
                            .cloned()
                            .zip(outcomes)
                            .collect::<HashMap<_, _>>()
                    });
                    served
                        .endings
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .record(&batch_keys, &done, Instant::now());
                    tx.send_replace(Some(Arc::new(done)));
                    let mut in_flight = served.in_flight.lock().unwrap_or_else(|e| e.into_inner());
                    for key in batch_keys {
                        // Only this task's entry: a later task may have
                        // taken the key since.
                        if in_flight.get(&key).is_some_and(|w| w.same_channel(&rx)) {
                            in_flight.remove(&key);
                        }
                    }
                });
            }
        }

        // Wait until `wait-ms` from the call's start for what is waited on;
        // what is not ready is left `pending`.
        let until = start + wait;
        let counted = !waits.is_empty();
        if counted {
            served.waiting.send_modify(|w| *w += 1);
        }
        for (i, mut waiter) in waits {
            let ready = tokio::time::timeout_at(until, waiter.wait_for(Option::is_some)).await;
            let Ok(Ok(done)) = ready else { continue };
            let Some(done) = done.clone() else { continue };
            let (Some(outcome), Some(key)) = (outcomes.get_mut(i), keys.get(i)) else {
                continue;
            };
            match done.as_ref() {
                Ok(by_key) => {
                    if let Some(answered) = by_key.get(key) {
                        *outcome = from_wire_outcome(answered.clone());
                    }
                }
                Err(err) => {
                    let (status, detail) = background_ending(err);
                    outcome.status = status;
                    outcome.detail = Some(detail);
                }
            }
        }
        if counted {
            served.waiting.send_modify(|w| *w -= 1);
        }
        // Still `pending`: how the last task for the item ended, if it
        // refused or failed it (host review H6-3). A denial is not stored
        // at icanhaz, so without this the next load's stored lookup says
        // `pending` and the page is silent while nothing will ever come.
        {
            let endings = served.endings.lock().unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            for (outcome, key) in outcomes.iter_mut().zip(&keys) {
                if outcome.status == wit::AnnotationStatus::Pending
                    && let Some((status, detail)) = endings.get(key, now)
                {
                    outcome.status = status;
                    outcome.detail = Some(detail);
                }
            }
        }
        Ok(outcomes)
    }
}

/// How long an ending is told: past the next load or two, short enough
/// that a raised budget or a provider back up is asked again soon (each
/// load still starts a fresh task for a pending item; its answer, when it
/// comes within the wait, is what the plugin gets).
const ENDING_LIFE: Duration = Duration::from_secs(120);
/// The most endings one plugin keeps: two minutes of feeds at the
/// fresh-asks cap's default (256 a minute) twice over. Each is a key (a
/// canonical subject and a content digest) and a detail of at most
/// `MAX_DETAIL` bytes, so a few MB at most.
const MAX_ENDINGS: usize = 1024;

/// The endings of background annotate tasks that did not annotate an item
/// (host review H6-3): `denied`, `budget`, `unavailable`, `failed` or
/// `unreachable`, per item, from the task's own outcomes or its call's
/// error; never `pending`. An item annotated since is forgotten. Bounded
/// by [`MAX_ENDINGS`] and [`ENDING_LIFE`].
#[derive(Default)]
struct Endings {
    by_key: HashMap<Key, (Instant, wit::AnnotationStatus, String)>,
}

impl Endings {
    fn record(&mut self, keys: &[Key], done: &Finished, now: Instant) {
        for key in keys {
            let ending = match done {
                Ok(by_key) => match by_key.get(key).map(|o| (o.status, o.detail.clone())) {
                    Some((at::Status::Annotated, _)) => {
                        self.by_key.remove(key);
                        continue;
                    }
                    Some((status @ (at::Status::Denied | at::Status::Failed), detail)) => (
                        wire_status(status, detail.as_deref()),
                        detail.unwrap_or_default(),
                    ),
                    Some((at::Status::Pending, _)) | None => continue,
                },
                Err(err) => background_ending(err),
            };
            if self.by_key.len() >= MAX_ENDINGS && !self.by_key.contains_key(key) {
                self.by_key
                    .retain(|_, (at, _, _)| now.duration_since(*at) < ENDING_LIFE);
                if self.by_key.len() >= MAX_ENDINGS
                    && let Some(oldest) = self
                        .by_key
                        .iter()
                        .min_by_key(|(_, (at, _, _))| *at)
                        .map(|(k, _)| k.clone())
                {
                    self.by_key.remove(&oldest);
                }
            }
            let (status, detail) = ending;
            self.by_key
                .insert(key.clone(), (now, status, cut(detail, MAX_DETAIL)));
        }
    }

    fn get(&self, key: &Key, now: Instant) -> Option<(wit::AnnotationStatus, String)> {
        let (at, status, detail) = self.by_key.get(key)?;
        (now.duration_since(*at) < ENDING_LIFE).then(|| (*status, detail.clone()))
    }
}

/// What an item waiting on a background annotate task that ended in `err`
/// is told. Always an ending (plugin WIT 0.0.10): before `unreachable`
/// existed a lost icanhaz left the item `pending`, which never ends.
fn background_ending(err: &ServiceError) -> (wit::AnnotationStatus, String) {
    match err {
        // `classify` took the gate's tag and `out of scope: ` off already:
        // what is left begins with the spent tag when it is a budget.
        ServiceError::Capability(CapabilityError::Denied(s)) if s.starts_with(SPENT) => {
            (wit::AnnotationStatus::Budget, s.clone())
        }
        ServiceError::Capability(CapabilityError::Denied(s)) => {
            (wit::AnnotationStatus::Denied, s.clone())
        }
        // Read the same as on the synchronous path.
        ServiceError::Capability(CapabilityError::Unavailable) => (
            wit::AnnotationStatus::Unavailable,
            "the annotator grant is not held".to_string(),
        ),
        ServiceError::Failed(s) => (wit::AnnotationStatus::Failed, s.clone()),
        // icanhaz lost mid-task (its deadline, a reset): no answer could be
        // had, which is neither `failed` (code critique 2: it read as "the
        // model's replies could not be used") nor `pending` for ever.
        ServiceError::Unreachable(s) => (wit::AnnotationStatus::Unreachable, s.clone()),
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

/// The item as the annotate component's core crate reads it: for its
/// limits and its key.
fn to_core_item(item: &at::Item) -> annotate_core::Item {
    let field = |f: &at::Field| annotate_core::Field {
        name: f.name.clone(),
        value: f.value.clone(),
    };
    annotate_core::Item {
        subject: item.subject.clone(),
        medium: item.medium.clone(),
        metadata: item.metadata.iter().map(field).collect(),
        context: item.context.iter().map(field).collect(),
        parts: item
            .parts
            .iter()
            .map(|p| annotate_core::Part {
                role: p.role.clone(),
                media_type: p.media_type.clone(),
                data: p.data.to_vec(),
            })
            .collect(),
    }
}

/// The most a plugin is handed of each field of an outcome (host review,
/// 8), whatever the daemon sent: well above what the annotate component
/// writes (a 280-character reason, a `sha256:` digest, a rubric's sixteen
/// labels), so only a hostile daemon is cut.
const MAX_SUBJECT: usize = 2048;
const MAX_NAME: usize = 256;
const MAX_REASON: usize = 1024;
const MAX_DETAIL: usize = 1024;
const MAX_LABELS: usize = 16;
const MAX_EXTENSIONS: usize = 16;
/// The most model names `models()` hands a plugin.
const MAX_MODELS: usize = 256;

/// The plugin's status for a daemon outcome: `icanhaz:annotate`'s four,
/// and the two its `detail` tags carry (annotate.md, "Mission 8"): a
/// `denied` whose detail is the spent tag is `budget`, a `failed` whose
/// detail is the provider tag (an error frame: the provider answered an
/// error, or none) is `unreachable`. The one place the tags are read.
fn wire_status(status: at::Status, detail: Option<&str>) -> wit::AnnotationStatus {
    let detail = detail.unwrap_or_default();
    match status {
        at::Status::Annotated => wit::AnnotationStatus::Annotated,
        at::Status::Pending => wit::AnnotationStatus::Pending,
        at::Status::Denied if is_spent(detail) => wit::AnnotationStatus::Budget,
        at::Status::Denied => wit::AnnotationStatus::Denied,
        at::Status::Failed if is_provider_error(detail) => wit::AnnotationStatus::Unreachable,
        at::Status::Failed => wit::AnnotationStatus::Failed,
    }
}

fn from_wire_outcome(o: at::Outcome) -> wit::AnnotationOutcome {
    wit::AnnotationOutcome {
        subject: cut(o.subject, MAX_SUBJECT),
        status: wire_status(o.status, o.detail.as_deref()),
        annotation: o.annotation.map(|a| wit::Annotation {
            subject: cut(a.subject, MAX_SUBJECT),
            content: cut(a.content, MAX_NAME),
            labels: a
                .labels
                .into_iter()
                .take(MAX_LABELS)
                .map(|l| wit::AnnotationLabel {
                    name: cut(l.name, MAX_NAME),
                    score: l.score,
                })
                .collect(),
            reason: cut(a.reason, MAX_REASON),
            producer: wit::AnnotationProducer {
                annotator: cut(a.producer.annotator, MAX_NAME),
                model: cut(a.producer.model, MAX_NAME),
                rubric: cut(a.producer.rubric, MAX_NAME),
            },
            created: a.created,
            extensions: a
                .extensions
                .into_iter()
                .take(MAX_EXTENSIONS)
                .map(|f| wit::AnnotationField {
                    name: cut(f.name, MAX_NAME),
                    value: cut(f.value, MAX_NAME),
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
        detail: o.detail.map(|d| cut(d, MAX_DETAIL)),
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
    use wasmtime::error::Context as _;
    accessor
        .with(|mut access| {
            let state: &mut WitmProxyCtxView = &mut access.get();
            state.table.get(self_).cloned()
        })
        .context("find the plugin's resource")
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
                .map(|(delta, _budget)| Ok(http_body::Frame::data(delta))),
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
            use wasmtime::error::Context as _;
            let reader = StreamReader::new(&mut *store, BodyStreamProducer::new(body))
                .context("make the completion's text stream")?;
            let future =
                FutureReader::new(&mut *store, ended).context("make the completion's ending")?;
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
        use wasmtime::error::Context as _;
        accessor
            .with(|mut access| {
                let state: &mut WitmProxyCtxView = &mut access.get();
                state.table.delete(rep)
            })
            .context("drop the plugin's resource")?;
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
        use wasmtime::error::Context as _;
        accessor
            .with(|mut access| {
                let state: &mut WitmProxyCtxView = &mut access.get();
                state.table.delete(rep)
            })
            .context("drop the plugin's resource")?;
        Ok(())
    }
}

impl HostInferenceClient for WitmProxyCtxView<'_> {}
impl HostAnnotatorClient for WitmProxyCtxView<'_> {}

#[cfg(test)]
mod tests {
    use super::*;

    fn denied(e: &str) -> Option<String> {
        match classify(e.to_string()) {
            ServiceError::Capability(CapabilityError::Denied(s)) => Some(s),
            _ => None,
        }
    }

    fn failed(e: &str) -> bool {
        matches!(classify(e.to_string()), ServiceError::Failed(s) if s == e)
    }

    /// Every string the daemon's inference gate and providers can answer an
    /// `open`, `complete` or `models` with (`host/src/raw.rs`,
    /// `host/src/inference.rs`, `capabilities/inference`), and what each is.
    #[test]
    fn each_string_the_daemon_produces_reads_as_what_it_is() {
        // Out of the grant's scope (`denied_text` of `OutOfScope`).
        assert_eq!(
            denied("inference denied: out of scope: spends fewer than 20 tokens").as_deref(),
            Some("spends fewer than 20 tokens")
        );
        // A spent budget (mission 8): still the gate's refusal, read as
        // before, its sentences after the spent tag.
        assert_eq!(
            denied("inference denied: out of scope: budget spent: spends fewer than 20 tokens")
                .as_deref(),
            Some("budget spent: spends fewer than 20 tokens")
        );
        // A model the grant's list does not cover.
        assert_eq!(
            denied("inference denied: this grant covers echo, not `x`").as_deref(),
            Some("this grant covers echo, not `x`")
        );
        // Gone: exactly these.
        for gone in [
            "inference denied: Revoked",
            "inference denied: NotAuthorized",
            "inference denied: not authorized",
            "inference denied: no inference grant for this call",
        ] {
            assert!(
                matches!(
                    classify(gone.to_string()),
                    ServiceError::Capability(CapabilityError::Unavailable)
                ),
                "{gone}"
            );
        }
        // Refusals that do not mean the grant is gone: `failed`, with the text.
        for other in [
            "inference denied: Unsupported(\"no environment\")",
            "inference denied: invalid scope: no such field",
            "inference denied: UserRejected",
            "inference denied: NoProvider",
            "inference denied: Quota",
            "inference denied: Revoked and more",
            // Untagged: not the gate's words.
            "out of scope: spends fewer than 20 tokens",
            "Revoked",
            // A provider's, a remote peer's, the daemon's own.
            "anthropic: HTTP 403 Forbidden: access denied",
            "inference: no configured provider serves `x`",
            "inference: today's spend through `anthropic` cannot be read: locked",
            "inference: no peer transport for a remote grant",
            "inference: iroh:abc refused: inference denied: Revoked",
            "inference: 1025 messages: at most 1024",
            "",
        ] {
            assert!(failed(other), "{other}");
        }
    }

    fn frame(kind: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![kind];
        out.extend_from_slice(&u32::try_from(payload.len()).expect("small").to_be_bytes());
        out.extend_from_slice(payload);
        out
    }

    fn open() -> CancellationToken {
        CancellationToken::new()
    }

    #[tokio::test]
    async fn frames_split_anywhere_relay_as_text_then_usage() {
        let mut all = frame(0, b"hello ");
        all.extend(frame(0, b"world"));
        all.extend(frame(1, br#"{"input_tokens":3,"output_tokens":2}"#));
        // One byte at a time: frames split across chunks reassemble.
        let chunks: Vec<Bytes> = all.iter().map(|b| Bytes::from(vec![*b])).collect();
        let (tx, mut rx) = text_channel();
        let until = Instant::now() + Duration::from_secs(5);
        let ended = relay(futures::stream::iter(chunks), &tx, until, &open()).await;
        drop(tx);
        let mut text = Vec::new();
        while let Some((delta, _)) = rx.recv().await {
            text.extend_from_slice(&delta);
        }
        assert_eq!(text, b"hello world");
        let usage = ended.expect("ended").expect("usage");
        assert_eq!((usage.input_tokens, usage.output_tokens), (3, 2));
    }

    /// Mission 8: `icanhaz:annotate`'s four statuses, and the two cases
    /// its `detail` tags carry, read in one place; text that only looks
    /// like a tag in another position is not one.
    #[test]
    fn the_details_tags_are_budget_and_unreachable() {
        use annotate_core::refusal::PROVIDER;
        let spent = format!("{GATE_TAG}{OUT_OF_SCOPE}{SPENT}spends fewer than 20 tokens");
        for (status, detail, expected) in [
            (
                at::Status::Denied,
                spent.as_str(),
                wit::AnnotationStatus::Budget,
            ),
            (
                at::Status::Denied,
                "inference denied: out of scope: spends fewer than 20 tokens",
                wit::AnnotationStatus::Denied,
            ),
            (
                at::Status::Failed,
                &format!("{PROVIDER}HTTP 500") as &str,
                wit::AnnotationStatus::Unreachable,
            ),
            (
                at::Status::Failed,
                "the reply had 3 lines for 4 items",
                wit::AnnotationStatus::Failed,
            ),
            // A tag under the other status means nothing.
            (
                at::Status::Failed,
                spent.as_str(),
                wit::AnnotationStatus::Failed,
            ),
            (
                at::Status::Denied,
                &format!("{PROVIDER}HTTP 500") as &str,
                wit::AnnotationStatus::Denied,
            ),
            (
                at::Status::Annotated,
                spent.as_str(),
                wit::AnnotationStatus::Annotated,
            ),
            (at::Status::Pending, "", wit::AnnotationStatus::Pending),
        ] {
            let got = from_wire_outcome(at::Outcome {
                subject: "s".into(),
                status,
                annotation: None,
                source: None,
                verdict: None,
                detail: Some(detail.to_string()),
            });
            assert_eq!(got.status, expected, "{status:?} {detail}");
        }
    }

    #[tokio::test]
    async fn an_error_frame_is_failed_and_no_ending_is_none() {
        let (tx, _rx) = text_channel();
        let until = Instant::now() + Duration::from_secs(5);
        let failed = relay(
            futures::stream::iter([Bytes::from(frame(2, b"provider: overloaded"))]),
            &tx,
            until,
            &open(),
        )
        .await;
        assert!(
            matches!(failed, Some(Err(ServiceError::Failed(s))) if s == "provider: overloaded")
        );
        let cut = relay(
            futures::stream::iter([Bytes::from(frame(0, b"half"))]),
            &tx,
            until,
            &open(),
        )
        .await;
        assert!(cut.is_none(), "no ending frame: the caller asks why");
        // A frame larger than any the daemon sends is not waited for.
        let huge = relay(
            futures::stream::iter([Bytes::from(vec![0, 0xff, 0xff, 0xff, 0xff])]),
            &tx,
            until,
            &open(),
        )
        .await;
        assert!(matches!(huge, Some(Err(ServiceError::Failed(_)))));
    }

    #[tokio::test]
    async fn a_stream_past_its_deadline_is_unreachable() {
        let (tx, _rx) = text_channel();
        let until = Instant::now() + Duration::from_millis(20);
        let stalled = relay(futures::stream::pending::<Bytes>(), &tx, until, &open()).await;
        assert!(matches!(stalled, Some(Err(ServiceError::Unreachable(_)))));
    }

    /// A reader that never reads holds the relay only until the deadline,
    /// with deltas still coming.
    #[tokio::test]
    async fn a_reader_that_never_reads_is_let_go_at_the_deadline() {
        let (tx, _unread) = text_channel();
        let until = Instant::now() + Duration::from_millis(50);
        let deltas =
            futures::stream::iter((0..TEXT_BACKLOG * 2).map(|_| Bytes::from(frame(0, b"word "))))
                .chain(futures::stream::pending());
        let held = relay(Box::pin(deltas), &tx, until, &open()).await;
        assert!(
            matches!(held, Some(Err(ServiceError::Unreachable(_)))),
            "{held:?}"
        );
    }

    #[tokio::test]
    async fn a_closed_plugin_ends_its_stream() {
        let (tx, _rx) = text_channel();
        let closed = CancellationToken::new();
        closed.cancel();
        let until = Instant::now() + Duration::from_secs(5);
        let ended = relay(futures::stream::pending::<Bytes>(), &tx, until, &closed).await;
        assert!(matches!(
            ended,
            Some(Err(ServiceError::Capability(CapabilityError::Unavailable)))
        ));
    }

    /// Host review, 5: what a plugin is told of a daemon that is away
    /// names no address, socket or locator; the detail is the host's log's.
    #[test]
    fn a_plugin_is_told_nothing_of_where_the_daemon_is() {
        let detail = "connecting to ws://127.0.0.1:7777 (unix:/run/user/0/icanhazd.sock): refused";
        for told in [
            unreachable(CallError::Unreachable(anyhow::anyhow!(detail))),
            unreachable(CallError::Deadline(Duration::from_secs(60))),
        ] {
            let ServiceError::Unreachable(text) = told else {
                panic!("unreachable")
            };
            for leak in ["127.0.0.1", "icanhazd.sock", "ws://", "unix:"] {
                assert!(!text.contains(leak), "{text}");
            }
        }
    }

    /// Host review, 8: a delta past 64 KiB, or a chunk past what any frame
    /// may be, is not buffered or handed on.
    #[tokio::test]
    async fn a_hostile_daemons_large_frames_are_refused() {
        let until = Instant::now() + Duration::from_secs(5);
        let (tx, mut rx) = text_channel();
        let big = relay(
            futures::stream::iter([Bytes::from(frame(0, &vec![b'a'; 100 * 1024]))]),
            &tx,
            until,
            &open(),
        )
        .await;
        assert!(matches!(big, Some(Err(ServiceError::Failed(_)))), "{big:?}");
        assert!(rx.try_recv().is_err(), "nothing handed on");
        let (tx, _rx) = text_channel();
        let chunk = relay(
            futures::stream::iter([Bytes::from(vec![0u8; 3 * 1024 * 1024])]),
            &tx,
            until,
            &open(),
        )
        .await;
        assert!(
            matches!(chunk, Some(Err(ServiceError::Failed(_)))),
            "{chunk:?}"
        );
    }

    /// Host review, 8: what waits for the plugin is bounded in bytes, not
    /// only in deltas.
    #[tokio::test]
    async fn the_backlog_is_bounded_in_bytes() {
        let (tx, mut unread) = text_channel();
        let until = Instant::now() + Duration::from_millis(100);
        let deltas =
            futures::stream::iter((0..10).map(|_| Bytes::from(frame(0, &vec![b'a'; 60 * 1024]))))
                .chain(futures::stream::pending());
        let held = relay(Box::pin(deltas), &tx, until, &open()).await;
        assert!(matches!(held, Some(Err(ServiceError::Unreachable(_)))));
        let mut waiting = 0;
        while unread.try_recv().is_ok() {
            waiting += 1;
        }
        assert!(
            waiting * 60 * 1024 <= TEXT_BACKLOG_BYTES + 60 * 1024,
            "{waiting} deltas of 60 KiB waiting"
        );
    }

    /// Host review, 8: an outcome's fields are capped before a plugin sees
    /// them, and a model list too.
    #[test]
    fn what_a_plugin_is_handed_is_capped() {
        let huge = "x".repeat(1024 * 1024);
        let outcome = at::Outcome {
            subject: huge.clone(),
            status: at::Status::Annotated,
            annotation: Some(at::Annotation {
                subject: huge.clone(),
                content: huge.clone(),
                labels: (0..1000)
                    .map(|i| at::Label {
                        name: format!("{i}{huge}"),
                        score: 1,
                    })
                    .collect(),
                reason: huge.clone(),
                producer: at::Producer {
                    annotator: huge.clone(),
                    model: huge.clone(),
                    rubric: huge.clone(),
                },
                created: 0,
                extensions: (0..1000)
                    .map(|_| at::Field {
                        name: huge.clone(),
                        value: huge.clone(),
                    })
                    .collect(),
            }),
            source: None,
            verdict: None,
            detail: Some(huge.clone()),
        };
        let handed = from_wire_outcome(outcome);
        let a = handed.annotation.expect("an annotation");
        let mut total = handed.subject.len() + handed.detail.map_or(0, |d| d.len());
        total += a.subject.len() + a.content.len() + a.reason.len();
        total += a.producer.annotator.len() + a.producer.model.len() + a.producer.rubric.len();
        total += a.labels.iter().map(|l| l.name.len()).sum::<usize>();
        total += a
            .extensions
            .iter()
            .map(|f| f.name.len() + f.value.len())
            .sum::<usize>();
        assert!(total <= 64 * 1024, "{total} bytes handed on");
    }

    /// Code critique 2: icanhaz lost in the middle of a background task
    /// (its deadline, a reset connection) is not "the model's replies could
    /// not be used": the answer is just not here. The item stays `pending`,
    /// and the next load's own call says `unreachable` if icanhaz is still
    /// away. A refusal and the provider's error are what they are.
    #[test]
    /// Plugin WIT 0.0.10: a background task that lost icanhaz ends its
    /// items `unreachable` (before, they stayed `pending`, which never
    /// ends); a spent budget is `budget`, any other refusal `denied`.
    fn a_background_task_that_lost_icanhaz_ends_its_items_unreachable() {
        let lost = ServiceError::Unreachable("icanhaz did not answer within the deadline".into());
        assert!(matches!(
            background_ending(&lost),
            (wit::AnnotationStatus::Unreachable, _)
        ));
        let failed = ServiceError::Failed("the provider answered 501".into());
        assert!(matches!(
            background_ending(&failed),
            (wit::AnnotationStatus::Failed, _)
        ));
        let denied = ServiceError::Capability(CapabilityError::Denied("out of scope".into()));
        assert!(matches!(
            background_ending(&denied),
            (wit::AnnotationStatus::Denied, _)
        ));
        let spent = ServiceError::Capability(CapabilityError::Denied(format!(
            "{SPENT}spends fewer than 20 tokens"
        )));
        assert!(matches!(
            background_ending(&spent),
            (wit::AnnotationStatus::Budget, _)
        ));
        let gone = ServiceError::Capability(CapabilityError::Unavailable);
        assert!(matches!(
            background_ending(&gone),
            (wit::AnnotationStatus::Unavailable, _)
        ));
    }

    /// Host review H6-3: a background task's refusal or failure is told to
    /// the next lookup of the same items, for a while; an annotation since
    /// forgets it; losing icanhaz is recorded as `unreachable` (plugin WIT
    /// 0.0.10); the record is bounded.
    #[test]
    fn a_background_tasks_ending_is_told_to_the_next_lookup() {
        let key = |n: usize| {
            (
                format!("https://www.youtube.com/watch?v={n:011}"),
                "c".to_string(),
            )
        };
        let outcome = |status: at::Status| at::Outcome {
            subject: key(0).0,
            status,
            annotation: None,
            source: None,
            verdict: None,
            detail: Some("inference denied: out of scope".into()),
        };
        let t = Instant::now();
        let mut endings = Endings::default();
        let denied: Finished = Ok(HashMap::from([(key(0), outcome(at::Status::Denied))]));
        endings.record(&[key(0)], &denied, t);
        assert!(matches!(
            endings.get(&key(0), t + Duration::from_secs(60)),
            Some((wit::AnnotationStatus::Denied, _))
        ));
        assert_eq!(endings.get(&key(0), t + ENDING_LIFE), None, "a short life");
        // Annotated since: forgotten.
        let annotated: Finished = Ok(HashMap::from([(key(0), outcome(at::Status::Annotated))]));
        endings.record(&[key(0)], &annotated, t);
        assert_eq!(endings.get(&key(0), t), None);
        // A call's error, for every item of the task, `unreachable` too.
        let failed: Finished = Err(ServiceError::Failed("the provider answered 501".into()));
        endings.record(&[key(1), key(2)], &failed, t);
        assert!(matches!(
            endings.get(&key(2), t),
            Some((wit::AnnotationStatus::Failed, _))
        ));
        let lost: Finished = Err(ServiceError::Unreachable("the deadline".into()));
        endings.record(&[key(3)], &lost, t);
        assert!(matches!(
            endings.get(&key(3), t),
            Some((wit::AnnotationStatus::Unreachable, _))
        ));
        // The tags, through a task's own outcomes.
        let tagged = |status: at::Status, detail: String| -> Finished {
            Ok(HashMap::from([(
                key(4),
                at::Outcome {
                    detail: Some(detail),
                    ..outcome(status)
                },
            )]))
        };
        endings.record(
            &[key(4)],
            &tagged(
                at::Status::Denied,
                format!("{GATE_TAG}{OUT_OF_SCOPE}{SPENT}x"),
            ),
            t,
        );
        assert!(matches!(
            endings.get(&key(4), t),
            Some((wit::AnnotationStatus::Budget, _))
        ));
        endings.record(
            &[key(4)],
            &tagged(at::Status::Failed, "provider: HTTP 500".into()),
            t,
        );
        assert!(matches!(
            endings.get(&key(4), t),
            Some((wit::AnnotationStatus::Unreachable, _))
        ));
        // Bounded: the oldest goes first.
        for n in 10..10 + 2 * MAX_ENDINGS {
            endings.record(&[key(n)], &failed, t + Duration::from_millis(n as u64));
        }
        assert_eq!(endings.by_key.len(), MAX_ENDINGS);
        assert_eq!(endings.get(&key(10), t + Duration::from_secs(1)), None);
        assert!(
            endings
                .get(&key(9 + 2 * MAX_ENDINGS), t + Duration::from_secs(1))
                .is_some()
        );
    }

    /// A daemon that accepts and never answers.
    async fn silent() -> (Arc<Served>, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let held = tokio::spawn(async move {
            let mut kept = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                kept.push(socket);
            }
        });
        (Served::new(Icanhaz::tcp(addr), None, "@ezco/test@0"), held)
    }

    /// Host review, 4: asking why a stream ended, and forgetting a session,
    /// are bounded by the call's own deadline, not one of their own.
    #[tokio::test]
    async fn the_aftermath_of_a_call_keeps_to_its_deadline() {
        let (served, _held) = silent().await;
        let t = Instant::now();
        let why = served.why_ended("t", t + Duration::from_millis(100)).await;
        assert!(matches!(why, ServiceError::Unreachable(_)), "{why:?}");
        assert!(t.elapsed() < Duration::from_secs(1), "{:?}", t.elapsed());
        // The slot held (by a call opening a session on a stalled daemon).
        let _locked = served.annotate.lock().await;
        let t = Instant::now();
        served
            .forget(Which::Annotate, t + Duration::from_millis(100))
            .await;
        assert!(t.elapsed() < Duration::from_secs(1), "{:?}", t.elapsed());
    }

    #[test]
    fn a_request_past_the_daemons_limits_is_refused_here() {
        let message = |content: &str| wit::Message {
            role: wit::Role::User,
            content: content.to_string(),
        };
        let request = |messages: Vec<wit::Message>| wit::CompletionRequest {
            model: "echo".to_string(),
            system: None,
            messages,
            max_tokens: 0,
            temperature: None,
        };
        assert!(check_request(&request(vec![message("hi")])).is_ok());
        assert!(matches!(
            check_request(&request((0..=MAX_MESSAGES).map(|_| message("a")).collect())),
            Err(ServiceError::Failed(_))
        ));
        assert!(matches!(
            check_request(&request(vec![message(&"a".repeat(MAX_REQUEST_BYTES))])),
            Err(ServiceError::Failed(_))
        ));
    }
}
