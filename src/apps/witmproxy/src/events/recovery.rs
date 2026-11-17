// SPDX-License-Identifier: AGPL-3.0-only
//! Bounded duplication of event bodies, so a failed guest can be recovered from.
//!
//! # Why this is not free
//!
//! An event's body is a *linear* resource: a stream is readable exactly once,
//! which is why `wasi:http` models taking it as a move. Once a guest has read
//! part of a body, the host no longer holds what it handed over, so continuing
//! the chain would forward something neither peer asked for. That is why
//! [`RecoveryPolicy::FailClosed`] is the default.
//!
//! [`RecoveryPolicy::FailOpen`] buys the ability to continue by having the host
//! keep a copy of whatever the guest actually consumed. The copy is built
//! lazily: bytes are recorded as the guest pulls them, so a plugin that only
//! inspects headers costs nothing, and a plugin that streams a gigabyte is
//! stopped at `max_event_recovery_buffer_bytes` rather than being allowed to
//! turn recovery into a memory-exhaustion vector.
//!
//! # What recovery does and does not restore
//!
//! It restores the *event payload*. It does not undo side effects: a plugin
//! that wrote to local storage or emitted log lines before failing has still
//! done so. Recovery means "the next plugin sees what this one was given", not
//! "nothing happened".
//!
//! [`RecoveryPolicy::FailClosed`]: crate::plugins::limits::RecoveryPolicy::FailClosed
//! [`RecoveryPolicy::FailOpen`]: crate::plugins::limits::RecoveryPolicy::FailOpen

use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

use bytes::Bytes;
// The `http` crate is not a direct dependency; it reaches us through hyper.
use http_body::{Body, Frame};
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, StreamBody};
use hyper::http;
use wasmtime_wasi_http::p3::bindings::http::types::ErrorCode;

use crate::plugins::limits::{BreachRecorder, LimitKind};

/// The body type carried throughout the event pipeline.
pub type EventBody = UnsyncBoxBody<Bytes, ErrorCode>;

// ==============================================================================
// What a recording costs, and the budget all recordings share
// ==============================================================================

/// What one recorded frame costs beyond its bytes: the `Bytes` handle (four
/// words) and its slot in the record, rounded up. Charged so a body sent in
/// one-byte frames cannot make the handles outweigh the bytes they hold.
pub const FRAME_OVERHEAD: u64 = 64;

/// The bytes all recordings hold together, against
/// `--plugin-recovery-total-bytes`: a recording that cannot grow within it
/// becomes unrecoverable, as one past its own cap does. Without it a
/// thousand slow fail-open events could each hold their own cap.
///
/// Each tenant (anonymous traffic counting as one) may hold at most a
/// quarter of the total (critique 4): one site's stalled events, through
/// one tenant's browsing, cannot exhaust it for every other tenant.
#[derive(Debug)]
pub struct RecordingBudget {
    /// `0` means unbounded.
    limit: u64,
    held: AtomicU64,
    /// What each tenant's recordings hold.
    by_tenant: Mutex<std::collections::HashMap<Option<String>, u64>>,
    /// Recordings ever started (tests: a fail-closed plugin starts none).
    started: AtomicU64,
}

/// A tenant's share of the total: a quarter.
const TENANT_SHARE_DIVISOR: u64 = 4;

impl RecordingBudget {
    pub fn new(limit: u64) -> Arc<Self> {
        Arc::new(Self {
            limit,
            held: AtomicU64::new(0),
            by_tenant: Mutex::new(std::collections::HashMap::new()),
            started: AtomicU64::new(0),
        })
    }

    fn tenants(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<Option<String>, u64>> {
        // No invariant spans entries; a poisoned lock is a panic elsewhere.
        match self.by_tenant.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Take `n` bytes for `tenant` if they fit its share and the total; say
    /// which bound refused otherwise.
    fn reserve(&self, tenant: &Option<String>, n: u64) -> Result<(), Unrecoverable> {
        let mut tenants = self.tenants();
        let mine = tenants.get(tenant).copied().unwrap_or(0);
        if self.limit > 0 {
            let share = (self.limit / TENANT_SHARE_DIVISOR).max(1);
            if mine.saturating_add(n) > share {
                return Err(Unrecoverable::TenantShare);
            }
        }
        self.held
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |held| {
                let after = held.saturating_add(n);
                (self.limit == 0 || after <= self.limit).then_some(after)
            })
            .map_err(|_held| Unrecoverable::Total)?;
        tenants.insert(tenant.clone(), mine.saturating_add(n));
        Ok(())
    }

    fn give_back(&self, tenant: &Option<String>, n: u64) {
        if n == 0 {
            return;
        }
        let _ = self
            .held
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |held| {
                Some(held.saturating_sub(n))
            });
        let mut tenants = self.tenants();
        if let Some(mine) = tenants.get_mut(tenant) {
            *mine = mine.saturating_sub(n);
            if *mine == 0 {
                tenants.remove(tenant);
            }
        }
    }

    /// Bytes held by all recordings now.
    pub fn held(&self) -> u64 {
        self.held.load(Ordering::Acquire)
    }

    /// Recordings started so far.
    pub fn started(&self) -> u64 {
        self.started.load(Ordering::Acquire)
    }

    /// The limit (`0`: unbounded).
    pub fn limit(&self) -> u64 {
        self.limit
    }
}

/// What a recording is bounded by: its own cap, the shared budget, and who
/// is told when it outgrows either.
#[derive(Clone)]
pub struct RecordingTerms {
    /// The cap for this plugin's recording of this event (`0`: unbounded).
    pub per_event: u64,
    pub budget: Arc<RecordingBudget>,
    pub breaches: Arc<BreachRecorder>,
    /// Whose traffic the event is (`None`: anonymous): its share of the
    /// budget is what it may hold.
    pub tenant: Option<String>,
    /// What the run learns of the body under the tee (request and
    /// response events).
    pub watch: Option<BodyWatch>,
}

/// Why a recording can no longer rebuild its event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unrecoverable {
    /// It outgrew its own cap (`--plugin-recovery-buffer-bytes`, or the
    /// plugin's).
    Cap,
    /// All recordings together reached `--plugin-recovery-total-bytes`.
    Total,
    /// This tenant's recordings reached their share of it (a quarter).
    TenantShare,
}

impl std::fmt::Display for Unrecoverable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Cap => {
                "the body the plugin read outgrew its recording cap \
                          (--plugin-recovery-buffer-bytes)"
            }
            Self::Total => "all recordings together reached --plugin-recovery-total-bytes",
            Self::TenantShare => {
                "this tenant's recordings reached their share (a quarter) of \
                 --plugin-recovery-total-bytes"
            }
        })
    }
}

/// One frame the guest pulled, kept to be replayed.
enum Recorded {
    Data(Bytes),
    Trailers(http::HeaderMap),
}

/// Shared state behind a [`TeeBody`]: what the guest has consumed so far, plus
/// the not-yet-consumed remainder.
struct Recorder {
    /// Frames the guest has already pulled, retained so they can be replayed.
    recorded: Vec<Recorded>,
    /// What `recorded` is charged: its bytes and [`FRAME_OVERHEAD`] a frame.
    /// The same amount is held in `budget`.
    charged: u64,
    /// `0` means unbounded.
    limit: u64,
    /// Set once the cap or the shared budget is exceeded. Recording stops and
    /// recovery becomes unavailable -- retaining a partial prefix would let us
    /// rebuild a *truncated* event, which is worse than admitting we cannot
    /// rebuild one.
    overflowed: Option<Unrecoverable>,
    /// The body itself. Held here rather than inside the guest's resource so
    /// that a guest dropping the resource does not destroy the remainder.
    remainder: Option<EventBody>,
    /// Set when the plugin's run ended (it succeeded, or the event was
    /// rebuilt): from then on the tee is a pass-through and records nothing.
    /// Without this a plugin that only read headers left a recorder on the
    /// body for whatever pulled it next (the next plugin, the client), which
    /// pinned up to the cap for every large body that followed (the
    /// critique's finding 1).
    released: bool,
    /// The error the body ended in, if the guest saw it end in one. A guest
    /// sees an upstream failure as the end of what it reads; a rebuilt event
    /// must end in the same error, or recovery turns an upstream reset into
    /// a clean, short body (the critique's finding 4).
    terminal: Option<ErrorCode>,
    breaches: Arc<BreachRecorder>,
    budget: Arc<RecordingBudget>,
    tenant: Option<String>,
}

impl Recorder {
    /// Drop what is recorded, giving its charge back to the budget.
    fn drop_record(&mut self) {
        self.recorded = Vec::new();
        self.budget.give_back(&self.tenant, self.charged);
        self.charged = 0;
    }

    /// Keep `frame`, charged `cost`, if both the cap and the budget allow
    /// it; otherwise give up on the whole record, once, and say so.
    fn keep(&mut self, frame: Recorded, cost: u64) {
        if self.overflowed.is_some() {
            return;
        }
        let projected = self.charged.saturating_add(cost);
        let why = if self.limit > 0 && projected > self.limit {
            Some((
                Unrecoverable::Cap,
                LimitKind::EventRecoveryBufferBytes,
                self.limit,
            ))
        } else {
            match self.budget.reserve(&self.tenant, cost) {
                Ok(()) => None,
                Err(why) => Some((why, LimitKind::RecoveryTotalBytes, self.budget.limit())),
            }
        };
        match why {
            None => {
                self.recorded.push(frame);
                self.charged = projected;
            }
            Some((why, kind, limit)) => {
                // Drop what we have: a partial prefix would let us rebuild a
                // truncated event, which is worse than admitting recovery is
                // unavailable. The plugin runs on; if it then fails, the
                // request fails.
                self.overflowed = Some(why);
                self.drop_record();
                self.breaches.record(kind, projected, limit);
            }
        }
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        self.budget.give_back(&self.tenant, self.charged);
    }
}

/// Handle to a body being recorded as a guest consumes it.
#[derive(Clone)]
pub struct BodyRecording(Arc<Mutex<Recorder>>);

impl BodyRecording {
    /// True when the whole body is still recoverable.
    pub fn is_recoverable(&self) -> bool {
        self.lock().overflowed.is_none()
    }

    /// Why the body is no longer recoverable, if it is not.
    pub fn unrecoverable(&self) -> Option<Unrecoverable> {
        self.lock().overflowed
    }

    /// What the recording is charged now: bytes retained plus
    /// [`FRAME_OVERHEAD`] a frame.
    pub fn recorded_bytes(&self) -> u64 {
        self.lock().charged
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Recorder> {
        // The guard is never held across an await -- `poll_frame` is
        // synchronous -- so a poisoned lock can only mean a panic elsewhere
        // left the buffer mid-append. Recovering it is safe because the
        // subsequent `overflowed` check is what gates correctness.
        match self.0.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// The plugin's run ended without a failure: drop what was recorded and
    /// let the body pass through from now on.
    pub fn release(&self) {
        let mut guard = self.lock();
        guard.released = true;
        guard.drop_record();
    }

    /// Whether the body the guest read ended in an error (the upstream's).
    pub fn ended_in_error(&self) -> bool {
        self.lock().terminal.is_some()
    }

    /// Rebuild the body as it was before the guest touched it: everything
    /// recorded, followed by everything not yet consumed, or by the error
    /// the body ended in when the guest saw it end in one.
    ///
    /// Returns `None` when the recording overflowed its budget, in which case
    /// the caller must fail closed.
    pub fn rebuild(&self) -> Option<EventBody> {
        use futures::StreamExt;

        let mut guard = self.lock();
        if guard.overflowed.is_some() {
            return None;
        }
        let recorded = std::mem::take(&mut guard.recorded);
        // The replay owns the frames now; the budget is the record's, and
        // the record is gone.
        guard.drop_record();
        guard.released = true;
        let remainder = guard.remainder.take();
        let terminal = guard.terminal.take();
        drop(guard);

        let replayed = futures::stream::iter(recorded.into_iter().map(|r| {
            Ok::<_, ErrorCode>(match r {
                Recorded::Data(b) => Frame::data(b),
                Recorded::Trailers(t) => Frame::trailers(t),
            })
        }));
        // The error goes where the upstream gave it: after the bytes read
        // before it. Whatever the remainder would yield after an error is
        // not the upstream's body.
        if let Some(error) = terminal {
            return Some(
                StreamBody::new(replayed.chain(futures::stream::iter([Err(error)]))).boxed_unsync(),
            );
        }
        match remainder {
            Some(rest) => Some(
                StreamBody::new(replayed.chain(http_body_util::BodyStream::new(rest)))
                    .boxed_unsync(),
            ),
            None => Some(StreamBody::new(replayed).boxed_unsync()),
        }
    }
}

/// A body that records what passes through it, up to a budget.
pub struct TeeBody {
    shared: BodyRecording,
}

impl TeeBody {
    /// Wrap `body`, returning the tee to hand onward and the recording handle
    /// to keep.
    pub fn wrap(body: EventBody, terms: RecordingTerms) -> (EventBody, BodyRecording) {
        terms.budget.started.fetch_add(1, Ordering::AcqRel);
        let shared = BodyRecording(Arc::new(Mutex::new(Recorder {
            recorded: Vec::new(),
            charged: 0,
            limit: terms.per_event,
            overflowed: None,
            remainder: Some(body),
            released: false,
            terminal: None,
            breaches: terms.breaches,
            budget: terms.budget,
            tenant: terms.tenant,
        })));
        let tee = TeeBody {
            shared: shared.clone(),
        };
        (tee.boxed_unsync(), shared)
    }
}

impl Body for TeeBody {
    type Data = Bytes;
    type Error = ErrorCode;

    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        let mut guard = self.shared.lock();
        let Some(body) = guard.remainder.as_mut() else {
            return Poll::Ready(None);
        };

        let polled = Pin::new(body).poll_frame(cx);
        if guard.released {
            return polled;
        }
        match polled {
            Poll::Ready(Some(Err(error))) => {
                guard.terminal = Some(error.clone());
                Poll::Ready(Some(Err(error)))
            }
            Poll::Ready(Some(Ok(frame))) => {
                // A frame handle is shared, not copied: recording costs the
                // frame's lifetime, not a second copy of its bytes.
                if let Some(data) = frame.data_ref() {
                    let cost = (data.len() as u64).saturating_add(FRAME_OVERHEAD);
                    guard.keep(Recorded::Data(data.clone()), cost);
                } else if let Some(trailers) = frame.trailers_ref() {
                    let cost = trailers
                        .iter()
                        .map(|(k, v)| (k.as_str().len() + v.len()) as u64 + FRAME_OVERHEAD)
                        .sum::<u64>()
                        .saturating_add(FRAME_OVERHEAD);
                    guard.keep(Recorded::Trailers(trailers.clone()), cost);
                }
                Poll::Ready(Some(Ok(frame)))
            }
            other => other,
        }
    }

    fn is_end_stream(&self) -> bool {
        let guard = self.shared.lock();
        match guard.remainder.as_ref() {
            Some(b) => b.is_end_stream(),
            None => true,
        }
    }

    fn size_hint(&self) -> http_body::SizeHint {
        let guard = self.shared.lock();
        match guard.remainder.as_ref() {
            Some(b) => b.size_hint(),
            None => http_body::SizeHint::with_exact(0),
        }
    }
}

// ==============================================================================
// Watching a request's or response's body for the upstream's failure
// ==============================================================================

/// What a plugin's run learns of the body under it, for request and
/// response events (host review m85, R2): whether the upstream's body
/// failed, and whether the guest is waiting on it now. Content events learn
/// both through their own body producer.
#[derive(Clone)]
pub struct BodyWatch {
    pub progress: crate::wasm::BodyProgress,
    pub failed: crate::events::content::UpstreamFailure,
}

/// A body that tells `watch` what happens under it and keeps nothing: an
/// error is recorded as the upstream's failure, a poll that finds nothing
/// yet marks the guest waiting, a frame or the end clears it. Cheap enough
/// for every request and response event a plugin is handed, under either
/// policy.
pub struct WatchedBody {
    inner: EventBody,
    watch: BodyWatch,
}

impl WatchedBody {
    pub fn wrap(inner: EventBody, watch: BodyWatch) -> EventBody {
        Self { inner, watch }.boxed_unsync()
    }
}

impl Body for WatchedBody {
    type Data = Bytes;
    type Error = ErrorCode;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        let polled = Pin::new(&mut self.inner).poll_frame(cx);
        match &polled {
            Poll::Pending => self.watch.progress.waiting_on_upstream(),
            Poll::Ready(Some(Ok(_))) => self.watch.progress.stamp(),
            Poll::Ready(Some(Err(e))) => {
                let _ = self.watch.failed.set(format!("{e:?}"));
                self.watch.progress.not_waiting();
            }
            Poll::Ready(None) => self.watch.progress.not_waiting(),
        }
        polled
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> http_body::SizeHint {
        self.inner.size_hint()
    }
}

/// Enough to rebuild an event after a guest failed part-way through it.
///
/// Holds owned host-side data, never a resource index: the previous
/// implementation captured a table rep and resurrected it with
/// `Resource::new_own`, which could alias a different resource once the guest
/// dropped the original and the table reused the slot.
///
/// Metadata is snapshotted eagerly (it is small and cheap to clone); the body
/// is recorded lazily by [`TeeBody`] as the guest reads it.
pub enum EventShadow {
    Request {
        method: http::Method,
        uri: http::Uri,
        version: http::Version,
        headers: http::HeaderMap,
        recording: BodyRecording,
    },
    Response {
        status: http::StatusCode,
        version: http::Version,
        headers: http::HeaderMap,
        request: crate::wasm::bindgen::witmproxy::plugin::capabilities::RequestContext,
        recording: BodyRecording,
    },
    InboundContent {
        status: http::StatusCode,
        version: http::Version,
        headers: http::HeaderMap,
        content_type: String,
        request: crate::wasm::bindgen::witmproxy::plugin::capabilities::RequestContext,
        recording: BodyRecording,
        /// The content's upstream-failure slot (host review 11, finding 6),
        /// carried over to the rebuilt content so its response still ends
        /// in the upstream's error.
        upstream_failed: crate::events::content::UpstreamFailure,
    },
    /// Timers carry no consumable resource, so recovery is free and always
    /// available.
    Timer { timestamp: u64 },
}

impl EventShadow {
    /// True when the event can still be rebuilt. False once a body recording
    /// has exceeded its budget.
    pub fn is_recoverable(&self) -> bool {
        match self {
            Self::Timer { .. } => true,
            Self::Request { recording, .. }
            | Self::Response { recording, .. }
            | Self::InboundContent { recording, .. } => recording.is_recoverable(),
        }
    }

    fn recording(&self) -> Option<&BodyRecording> {
        match self {
            Self::Timer { .. } => None,
            Self::Request { recording, .. }
            | Self::Response { recording, .. }
            | Self::InboundContent { recording, .. } => Some(recording),
        }
    }

    /// The plugin's run ended without a failure: nothing more is recorded,
    /// and what was is dropped.
    pub fn release(self) {
        if let Some(recording) = self.recording() {
            recording.release();
        }
    }

    /// Why the event can no longer be rebuilt, if it cannot.
    pub fn unrecoverable(&self) -> Option<Unrecoverable> {
        self.recording().and_then(BodyRecording::unrecoverable)
    }

    /// Whether the body under the plugin failed (the upstream's failure,
    /// not the plugin's): the tee saw an error, or the content's slot holds
    /// one.
    pub fn upstream_failed(&self) -> bool {
        let slot = match self {
            Self::InboundContent {
                upstream_failed, ..
            } => upstream_failed.get().is_some(),
            _ => false,
        };
        slot || self.recording().is_some_and(BodyRecording::ended_in_error)
    }

    /// Rebuild the event as the failing plugin received it.
    pub fn rebuild(self) -> anyhow::Result<Box<dyn super::Event>> {
        match self {
            Self::Timer { timestamp } => {
                Ok(Box::new(crate::events::timer::TimerEvent { timestamp }))
            }
            Self::Request {
                method,
                uri,
                version,
                headers,
                recording,
            } => {
                let body = recording
                    .rebuild()
                    .ok_or_else(|| anyhow::anyhow!("request body is no longer recoverable"))?;
                let mut req = http::Request::new(body);
                *req.method_mut() = method;
                *req.uri_mut() = uri;
                *req.version_mut() = version;
                *req.headers_mut() = headers;
                let (wasi, _io) = wasmtime_wasi_http::p3::Request::from_http(
                    wasmtime_wasi_http::default_hooks(),
                    req,
                );
                Ok(Box::new(wasi))
            }
            Self::Response {
                status,
                version,
                headers,
                request,
                recording,
            } => {
                let body = recording
                    .rebuild()
                    .ok_or_else(|| anyhow::anyhow!("response body is no longer recoverable"))?;
                let mut res = http::Response::new(body);
                *res.status_mut() = status;
                *res.version_mut() = version;
                *res.headers_mut() = headers;
                let (wasi, _io) = wasmtime_wasi_http::p3::Response::from_http(
                    wasmtime_wasi_http::default_hooks(),
                    res,
                );
                Ok(Box::new(crate::events::response::ContextualResponse {
                    request,
                    response: wasi,
                }))
            }
            Self::InboundContent {
                status,
                version,
                headers,
                content_type,
                request,
                recording,
                upstream_failed,
            } => {
                let body = recording
                    .rebuild()
                    .ok_or_else(|| anyhow::anyhow!("content body is no longer recoverable"))?;
                let mut res = http::Response::new(());
                *res.status_mut() = status;
                *res.version_mut() = version;
                *res.headers_mut() = headers;
                let (parts, ()) = res.into_parts();
                Ok(Box::new(
                    crate::events::content::InboundContent::from_decoded(
                        parts,
                        content_type,
                        body,
                        request,
                        upstream_failed,
                    ),
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::Full;

    fn terms(per_event: u64, breaches: Arc<BreachRecorder>) -> RecordingTerms {
        RecordingTerms {
            per_event,
            budget: RecordingBudget::new(0),
            breaches,
            tenant: None,
            watch: None,
        }
    }

    fn body(data: &[u8]) -> EventBody {
        Full::new(Bytes::copy_from_slice(data))
            .map_err(|_| ErrorCode::InternalError(None))
            .boxed_unsync()
    }

    async fn drain(b: EventBody) -> Vec<u8> {
        b.collect()
            .await
            .map(|c| c.to_bytes().to_vec())
            .unwrap_or_default()
    }

    #[tokio::test]
    async fn untouched_body_rebuilds_identically() {
        let rec = BreachRecorder::new("t");
        let (tee, recording) = TeeBody::wrap(body(b"hello world"), terms(1024, rec));
        // Nothing consumed the tee: the whole body is still the remainder.
        drop(tee);
        let rebuilt = recording.rebuild().expect("recoverable");
        assert_eq!(drain(rebuilt).await, b"hello world");
    }

    #[tokio::test]
    async fn fully_consumed_body_rebuilds_from_the_recording() {
        let rec = BreachRecorder::new("t");
        let (tee, recording) = TeeBody::wrap(body(b"hello world"), terms(1024, rec));
        assert_eq!(drain(tee).await, b"hello world");
        assert!(recording.is_recoverable());
        let rebuilt = recording.rebuild().expect("recoverable");
        assert_eq!(drain(rebuilt).await, b"hello world");
    }

    /// The budget exists so recovery cannot itself become a memory-exhaustion
    /// vector; exceeding it must give up cleanly rather than retain a prefix.
    #[tokio::test]
    async fn exceeding_the_budget_makes_recovery_unavailable() {
        let rec = BreachRecorder::new("t");
        let (tee, recording) = TeeBody::wrap(body(&[0u8; 4096]), terms(128, Arc::clone(&rec)));
        let _ = drain(tee).await;
        assert!(!recording.is_recoverable(), "must give up past the budget");
        assert!(recording.rebuild().is_none());
        assert_eq!(rec.count(), 1, "the operator must be told");
        assert_eq!(
            recording.recorded_bytes(),
            0,
            "a truncated prefix must not be retained"
        );
    }

    /// Once the plugin's run ended, the tee is a pass-through: whatever
    /// reads the body next costs nothing and trips nothing.
    #[tokio::test]
    async fn a_released_tee_records_nothing() {
        let rec = BreachRecorder::new("t");
        let (tee, recording) = TeeBody::wrap(body(&[1u8; 4096]), terms(128, Arc::clone(&rec)));
        recording.release();
        assert_eq!(drain(tee).await.len(), 4096);
        assert_eq!(recording.recorded_bytes(), 0);
        assert_eq!(rec.count(), 0, "no breach for a plugin that has finished");
    }

    /// A body that ended in an error, rebuilt, ends in that error after
    /// the bytes that came before it.
    #[tokio::test]
    async fn a_body_that_failed_is_rebuilt_failing() {
        let frames = futures::stream::iter([
            Ok(Frame::data(Bytes::from_static(b"half"))),
            Err(ErrorCode::ConnectionTerminated),
        ]);
        let rec = BreachRecorder::new("t");
        let (mut tee, recording) =
            TeeBody::wrap(StreamBody::new(frames).boxed_unsync(), terms(1024, rec));
        while let Some(frame) = tee.frame().await {
            if frame.is_err() {
                break;
            }
        }
        assert!(recording.ended_in_error());
        let mut rebuilt = recording.rebuild().expect("recoverable");
        let first = rebuilt.frame().await.expect("a frame").expect("data");
        assert_eq!(first.into_data().ok(), Some(Bytes::from_static(b"half")));
        assert!(matches!(
            rebuilt.frame().await,
            Some(Err(ErrorCode::ConnectionTerminated))
        ));
    }

    /// `chunks` of `chunk` bytes (a running byte pattern), then trailers.
    fn chunked(len: usize, chunk: usize) -> (EventBody, Vec<u8>, http::HeaderMap) {
        let data: Vec<u8> = (0..=250u8).cycle().take(len).collect();
        let mut trailers = http::HeaderMap::new();
        trailers.insert("x-checksum", http::HeaderValue::from_static("abc"));
        let mut frames: Vec<Result<Frame<Bytes>, ErrorCode>> = data
            .chunks(chunk.max(1))
            .map(|c| Ok(Frame::data(Bytes::copy_from_slice(c))))
            .collect();
        frames.push(Ok(Frame::trailers(trailers.clone())));
        (
            StreamBody::new(futures::stream::iter(frames)).boxed_unsync(),
            data,
            trailers,
        )
    }

    /// The property recovery promises: whatever a guest read (k bytes, in
    /// whatever framing the body came in) and then failed, the rebuilt body
    /// is the original exactly, trailers included. Exhaustive over small
    /// lengths, framings and k, rather than sampled.
    #[tokio::test]
    async fn a_rebuilt_body_is_the_original_for_every_k_and_framing() {
        for len in [0usize, 1, 2, 7, 64, 257] {
            for chunk in [1usize, 3, 7, 64, 4096] {
                for k in 0..=len + 1 {
                    let (body, data, trailers) = chunked(len, chunk);
                    let rec = BreachRecorder::new("t");
                    let (mut tee, recording) = TeeBody::wrap(body, terms(0, rec));
                    // The guest pulls frames until it has k bytes (k past
                    // the end: it reads the trailers too).
                    let mut read = 0usize;
                    while read < k {
                        match tee.frame().await {
                            Some(Ok(f)) => read += f.data_ref().map_or(0, Bytes::len),
                            _ => break,
                        }
                        if read >= len && k > len {
                            let _ = tee.frame().await;
                            break;
                        }
                    }
                    drop(tee);
                    let collected = recording
                        .rebuild()
                        .expect("unbounded: recoverable")
                        .collect()
                        .await
                        .expect("no error");
                    let got_trailers = collected.trailers().cloned();
                    assert_eq!(
                        collected.to_bytes().as_ref(),
                        data.as_slice(),
                        "len {len} chunk {chunk} k {k}"
                    );
                    assert_eq!(
                        got_trailers.as_ref(),
                        Some(&trailers),
                        "len {len} chunk {chunk} k {k}"
                    );
                }
            }
        }
    }

    /// Each frame is charged its length plus [`FRAME_OVERHEAD`]: a body in
    /// one-byte frames reaches the cap long before its bytes would.
    #[tokio::test]
    async fn one_byte_frames_are_charged_their_handles() {
        let (body, _, _) = chunked(4096, 1);
        let rec = BreachRecorder::new("t");
        let (tee, recording) = TeeBody::wrap(body, terms(64 * 1024, Arc::clone(&rec)));
        let _ = drain(tee).await;
        assert_eq!(
            recording.unrecoverable(),
            Some(Unrecoverable::Cap),
            "4096 frames at 65 bytes each outgrow 64 KiB"
        );
        assert_eq!(rec.count(), 1);
    }

    /// One tenant may hold a quarter of the total, so another tenant's
    /// recordings still fit when the first one's stall.
    #[tokio::test]
    async fn one_tenant_cannot_take_the_whole_budget() {
        let budget = RecordingBudget::new(64 * 1024);
        let terms = |tenant: &str| RecordingTerms {
            per_event: 0,
            budget: Arc::clone(&budget),
            breaches: BreachRecorder::new("t"),
            tenant: Some(tenant.to_string()),
            watch: None,
        };
        let mut held = Vec::new();
        for _ in 0..4 {
            let (tee, rec) = TeeBody::wrap(body(&[1u8; 10 * 1024]), terms("alice"));
            let _ = drain(tee).await;
            held.push(rec);
        }
        assert!(held.first().is_some_and(BodyRecording::is_recoverable));
        assert!(
            held.iter()
                .any(|r| r.unrecoverable() == Some(Unrecoverable::TenantShare)),
            "alice is stopped at her quarter"
        );
        let (tee, bob) = TeeBody::wrap(body(&[2u8; 10 * 1024]), terms("bob"));
        let _ = drain(tee).await;
        assert!(bob.is_recoverable(), "bob still records");
    }

    /// All recordings share one budget: a second recording that cannot grow
    /// within it is unrecoverable for that reason, and a record's charge
    /// comes back when it is released or dropped.
    #[tokio::test]
    async fn recordings_share_the_total_budget() {
        // Five tenants' recordings of 9 KiB each under 40 KiB: each fits its
        // quarter (10 KiB), the fifth does not fit the total.
        let budget = RecordingBudget::new(40 * 1024);
        let terms = |tenant: usize| RecordingTerms {
            per_event: 0,
            budget: Arc::clone(&budget),
            breaches: BreachRecorder::new("t"),
            tenant: Some(format!("t{tenant}")),
            watch: None,
        };
        let mut recs = Vec::new();
        for t in 0..5 {
            let (tee, rec) = TeeBody::wrap(body(&[1u8; 9 * 1024]), terms(t));
            let _ = drain(tee).await;
            recs.push(rec);
        }
        assert!(recs.iter().take(4).all(BodyRecording::is_recoverable));
        assert_eq!(recs[4].unrecoverable(), Some(Unrecoverable::Total));
        assert_eq!(budget.held(), 4 * (9 * 1024 + FRAME_OVERHEAD));
        recs[0].release();
        assert_eq!(budget.held(), 3 * (9 * 1024 + FRAME_OVERHEAD), "released");
        recs.truncate(1);
        assert_eq!(budget.held(), 0, "dropped");
        assert_eq!(budget.started(), 5);
    }

    /// The watched body (R2) records the upstream's error, marks the guest
    /// waiting while nothing has arrived, and clears the mark when a frame
    /// arrives or the body ends; it keeps no bytes.
    #[tokio::test]
    async fn a_watched_body_reports_the_upstreams_error_and_waits() {
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Frame<Bytes>, ErrorCode>>(4);
        let inner = StreamBody::new(tokio_stream::wrappers::ReceiverStream::new(rx)).boxed_unsync();
        let watch = BodyWatch {
            progress: crate::wasm::BodyProgress::default(),
            failed: Default::default(),
        };
        let mut body = WatchedBody::wrap(inner, watch.clone());
        let waker = futures::task::noop_waker();
        let mut cx = Context::from_waker(&waker);
        assert!(Pin::new(&mut body).poll_frame(&mut cx).is_pending());
        assert!(watch.progress.is_waiting_on_upstream(), "waiting");
        tx.send(Ok(Frame::data(Bytes::from_static(b"x"))))
            .await
            .expect("open");
        assert!(body.frame().await.is_some());
        assert!(!watch.progress.is_waiting_on_upstream(), "a frame moved");
        tx.send(Err(ErrorCode::ConnectionTerminated))
            .await
            .expect("open");
        assert!(matches!(body.frame().await, Some(Err(_))));
        assert!(
            watch.failed.get().is_some(),
            "the upstream's failure recorded"
        );
        assert!(!watch.progress.is_waiting_on_upstream());
    }

    #[tokio::test]
    async fn zero_budget_means_unbounded() {
        let rec = BreachRecorder::new("t");
        let (tee, recording) = TeeBody::wrap(body(&[7u8; 64 * 1024]), terms(0, Arc::clone(&rec)));
        let _ = drain(tee).await;
        assert!(recording.is_recoverable());
        assert_eq!(rec.count(), 0);
        assert_eq!(drain(recording.rebuild().unwrap()).await.len(), 64 * 1024);
    }
}
