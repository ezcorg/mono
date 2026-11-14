// SPDX-License-Identifier: AGPL-3.0-only
//! The multiplexed socket's framing, the same at both ends.
//!
//! One WebSocket carries every invocation between a client and the daemon,
//! in both directions: the client's calls to the daemon, and (on an
//! application's proved socket) the daemon's forwarded calls to the
//! application (`provided.md`). Every binary message is one frame:
//!
//! ```text
//! [stream id: u32 LE][kind: u8][payload]
//! kind 0 data, 1 end (this direction is done), 2 reset (abandon the stream now)
//! ```
//!
//! **Who opens which ids.** A client opens ids `1..=0x7FFF_FFFF`; the daemon
//! opens `0x8000_0000 | n`. Each side's counter wraps within its own range
//! and skips ids still open, so the two never collide. An id is open until
//! both directions have ended (each side has sent and received an `end` or
//! a `reset`), and only then reused. A frame for a daemon-range id the daemon
//! did not open (a client opening one) closes the socket at the daemon; at
//! the client, an end or reset for a daemon-range id it no longer knows is
//! taken as done (it may have finished that stream already).
//!
//! **Reset.** Either side may abandon a stream: a call past its deadline,
//! a caller that went away, a reader that does not keep up. A reset ends
//! both directions at once: the side receiving it fails its reader with
//! `ConnectionReset` (distinct from a clean end of input), fails every later
//! write, fires the stream's [`StreamRx::reset_token`], and answers with a
//! reset of its own if it had not ended its direction yet, so both sides
//! agree the id is free. A reset may follow the sender's own `end` (a
//! caller that sent its parameters, then gave up on the reply). An initiator that drops its read half before the
//! other side ended its output has abandoned the call: that is a reset
//! (review finding A6: the daemon's handler of an abandoned call used to run
//! to completion). An acceptor dropping its read half early is normal (a
//! server has read its parameters) and resets nothing.
//!
//! **Bounds** (review finding D6). One reader task serves every stream on a
//! socket, so a stream whose consumer is slow cannot be back-pressured
//! without stalling all the others: instead each stream may hold at most
//! [`Limits::stream_backlog`] bytes received and not yet read, past which it
//! is reset. Writes are back-pressured: each of the socket's two lanes (one
//! per id range) admits at most [`Limits::lane_budget`] queued bytes, and a
//! writer waits for room. The writer task drains the client-range lane
//! first, so at the daemon an application's own calls (the `changes`
//! long-poll among them) are answered ahead of the calls forwarded to it.
//! A daemon also caps the streams of one socket and of all its sockets
//! ([`Limits::max_streams`], [`Limits::shared`]).

use std::collections::HashMap;
use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

use bytes::Bytes;
use futures::{Sink, SinkExt as _};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{mpsc, OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::{CancellationToken, PollSemaphore};
use tokio_websockets::Message;

/// A data frame: payload bytes of the stream's current direction.
pub const DATA: u8 = 0;
/// This direction of the stream is done (its EOF).
pub const END: u8 = 1;
/// Abandon the stream, both directions, now.
pub const RESET: u8 = 2;

/// The top bit of a daemon-initiated stream id.
pub const DAEMON_RANGE: u32 = 0x8000_0000;

/// The most payload one data frame carries: writes are split, so one large
/// write does not hold the socket for longer than this takes to send, and a
/// lane's budget is always larger than any one frame.
pub const MAX_CHUNK: usize = 64 * 1024;

/// The bytes of a frame's header.
const HEADER: usize = 5;

/// The largest WebSocket message either end accepts (host review of
/// provided, item 8; tokio-websockets would take 64 MiB). Our writers send
/// at most [`MAX_CHUNK`] a frame; a call's parameters are at most 8 MiB.
pub const MAX_MESSAGE: usize = (8 << 20) + 1024;

/// Control frames (`end`, `reset`) one socket may have queued and not yet
/// written: they take no lane budget, so past this the peer is not reading
/// and the socket is given up (host review of provided, item 8).
pub const MAX_CONTROL_QUEUED: usize = 4096;

/// Which end of the socket this is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// The end that dialled: opens client-range ids.
    Client,
    /// The daemon: opens daemon-range ids.
    Daemon,
}

impl Side {
    /// Whether this side opens stream `id`.
    pub fn opens(self, id: u32) -> bool {
        match self {
            Side::Client => id & DAEMON_RANGE == 0,
            Side::Daemon => id & DAEMON_RANGE != 0,
        }
    }

    /// The first id of this side's range.
    fn first(self) -> u32 {
        match self {
            Side::Client => 1,
            Side::Daemon => DAEMON_RANGE | 1,
        }
    }
}

/// Whether `id` is a daemon-initiated stream.
pub fn is_daemon_id(id: u32) -> bool {
    id & DAEMON_RANGE != 0
}

/// A socket's bounds.
#[derive(Clone, Debug)]
pub struct Limits {
    /// Bytes one stream may have received and not yet read before it is
    /// reset.
    pub stream_backlog: usize,
    /// Bytes each lane may have queued for the socket before writers wait.
    pub lane_budget: usize,
    /// Streams open on this socket at once (both directions); a peer that
    /// opens one more is a violation and loses the socket.
    pub max_streams: usize,
    /// A count shared by every socket of one process and its cap: a stream
    /// the peer opens past it is refused (reset); one this side opens past
    /// it fails.
    pub shared: Option<(Arc<AtomicUsize>, usize)>,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            stream_backlog: 4 << 20,
            lane_budget: 4 << 20,
            max_streams: 1024,
            shared: None,
        }
    }
}

/// A frame on its way to the socket, with the lane budget it holds until the
/// writer has handed it on.
pub struct Out {
    pub msg: Message,
    _permit: Option<OwnedSemaphorePermit>,
    _control: Option<ControlSlot>,
}

/// A queued control frame's place in [`MAX_CONTROL_QUEUED`], given back
/// when the writer is done with it.
struct ControlSlot(Arc<AtomicUsize>);

impl Drop for ControlSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// What a data frame costs against a stream's backlog: its bytes, and at
/// least [`MIN_CHARGE`], so empty frames are not free to queue (item 8).
fn charge(len: usize) -> usize {
    len.max(MIN_CHARGE)
}

/// The least a data frame is charged.
const MIN_CHARGE: usize = 64;

/// The writer's ends of the two lanes ([`Link::new`]).
pub struct Outbound {
    client: mpsc::UnboundedReceiver<Out>,
    daemon: mpsc::UnboundedReceiver<Out>,
}

struct Lane {
    tx: mpsc::UnboundedSender<Out>,
    budget: Arc<Semaphore>,
}

/// One open stream's state at this end.
struct Entry {
    /// Feeds the read half; `None` once the peer ended its direction, the
    /// read half went away, or the stream was reset.
    feed: Option<mpsc::UnboundedSender<io::Result<Bytes>>>,
    /// Bytes received and not yet read.
    backlog: Arc<AtomicUsize>,
    /// This side ended its direction (sent `end` or `reset`).
    sent_end: bool,
    /// The peer ended its direction.
    got_end: bool,
    /// Fired when the stream is reset (either way) or the socket dies.
    reset: CancellationToken,
    /// When this side ended its direction with `end`: a stream the peer
    /// opened whose handler is done and whose peer never ends it is
    /// forgotten after a while ([`Link::expire`]).
    ended_at: Option<tokio::time::Instant>,
}

struct Table {
    streams: HashMap<u32, Entry>,
    /// Streams this side reset and whose peer has not answered yet: not
    /// reused, their late frames dropped, but no longer holding a reader,
    /// a writer or a slot. Bounded ([`MAX_TOMBSTONES`], oldest forgotten),
    /// so a peer that never answers a reset cannot grow this end either.
    tombstones: std::collections::HashSet<u32>,
    tombstone_order: std::collections::VecDeque<u32>,
    next: u32,
    closed: bool,
}

/// How many reset streams awaiting the peer's answer one socket remembers.
const MAX_TOMBSTONES: usize = 4096;

impl Table {
    fn bury(&mut self, id: u32) {
        if self.tombstones.insert(id) {
            self.tombstone_order.push_back(id);
        }
        while self.tombstone_order.len() > MAX_TOMBSTONES {
            if let Some(old) = self.tombstone_order.pop_front() {
                self.tombstones.remove(&old);
            }
        }
    }

    fn unbury(&mut self, id: u32) -> bool {
        if self.tombstones.remove(&id) {
            self.tombstone_order.retain(|t| *t != id);
            true
        } else {
            false
        }
    }
}

/// The state one socket's reader, writer and streams share.
pub struct Link {
    side: Side,
    limits: Limits,
    /// The streams the peer may open now ([`Link::set_stream_cap`]).
    stream_cap: AtomicUsize,
    /// Control frames queued and not yet written ([`MAX_CONTROL_QUEUED`]).
    control_queued: Arc<AtomicUsize>,
    control_overflow: std::sync::atomic::AtomicBool,
    table: Mutex<Table>,
    client_lane: Lane,
    daemon_lane: Lane,
}

/// A frame the reader handed to [`Link::deliver`], and what to do about it.
pub enum Delivery {
    /// Routed (or dropped as late); nothing to do.
    Done,
    /// The peer opened a stream: serve it, or [`Stream::reset`] it to
    /// refuse. `first` is its first frame's payload, already fed to `rx`.
    Opened { stream: Stream, first: Bytes },
    /// The peer broke the protocol: close the socket.
    Violation(String),
}

/// Both halves of one stream.
pub struct Stream {
    pub id: u32,
    pub tx: StreamTx,
    pub rx: StreamRx,
}

impl Stream {
    /// Refuse or abandon the stream: a reset to the peer, and both halves
    /// dropped without an `end`.
    pub fn reset(self) {
        self.tx.link.reset(self.id);
    }

    /// Fired when the stream is reset (either way) or its socket dies.
    pub fn reset_token(&self) -> CancellationToken {
        self.rx.reset.clone()
    }
}

fn lock(m: &Mutex<Table>) -> std::sync::MutexGuard<'_, Table> {
    // A plain table: a panic while holding it cannot leave it half-updated
    // in a way later readers would misread.
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn frame(id: u32, kind: u8, payload: &[u8]) -> Message {
    let mut buf = Vec::with_capacity(HEADER + payload.len());
    buf.extend_from_slice(&id.to_le_bytes());
    buf.push(kind);
    buf.extend_from_slice(payload);
    Message::binary(Bytes::from(buf))
}

fn reset_error() -> io::Error {
    io::Error::new(io::ErrorKind::ConnectionReset, "the stream was reset")
}

impl Link {
    /// A link for one socket at `side`, and the lanes its writer drains
    /// ([`write_loop`]).
    pub fn new(side: Side, limits: Limits) -> (Arc<Self>, Outbound) {
        let (client_tx, client) = mpsc::unbounded_channel();
        let (daemon_tx, daemon) = mpsc::unbounded_channel();
        let budget = limits.lane_budget.max(MAX_CHUNK + HEADER);
        let link = Arc::new(Self {
            side,
            table: Mutex::new(Table {
                streams: HashMap::new(),
                tombstones: Default::default(),
                tombstone_order: Default::default(),
                next: side.first(),
                closed: false,
            }),
            client_lane: Lane {
                tx: client_tx,
                budget: Arc::new(Semaphore::new(budget)),
            },
            daemon_lane: Lane {
                tx: daemon_tx,
                budget: Arc::new(Semaphore::new(budget)),
            },
            stream_cap: AtomicUsize::new(limits.max_streams),
            control_queued: Arc::new(AtomicUsize::new(0)),
            control_overflow: std::sync::atomic::AtomicBool::new(false),
            limits,
        });
        (link, Outbound { client, daemon })
    }

    /// Which end this is.
    pub fn side(&self) -> Side {
        self.side
    }

    fn lane(&self, id: u32) -> &Lane {
        if is_daemon_id(id) {
            &self.daemon_lane
        } else {
            &self.client_lane
        }
    }

    /// Queue a frame outside any stream's budget (`end`, `reset`, a ping).
    /// Frames of one stream stay in order: each id has one lane.
    fn control(&self, id: u32, msg: Message) {
        if self.control_queued.fetch_add(1, Ordering::AcqRel) >= MAX_CONTROL_QUEUED {
            // The peer is not reading what this side answers: the socket
            // is given up at the next frame it sends (`deliver`).
            self.control_overflow.store(true, Ordering::Release);
        }
        let _ = self.lane(id).tx.send(Out {
            msg,
            _permit: None,
            _control: Some(ControlSlot(Arc::clone(&self.control_queued))),
        });
    }

    /// Queue a message that belongs to no stream (a ping) on the client lane.
    pub fn send_raw(&self, msg: Message) -> bool {
        self.client_lane
            .tx
            .send(Out {
                msg,
                _permit: None,
                _control: None,
            })
            .is_ok()
    }

    /// Streams open on this socket (in either direction, until both ended).
    pub fn live(&self) -> usize {
        lock(&self.table).streams.len()
    }

    /// Whether the socket was declared dead ([`Link::kill`]).
    pub fn is_closed(&self) -> bool {
        lock(&self.table).closed || self.client_lane.tx.is_closed()
    }

    /// Take one stream slot from the shared count, if there is one.
    fn take_shared(&self) -> bool {
        let Some((count, max)) = &self.limits.shared else {
            return true;
        };
        count
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < *max).then_some(n + 1)
            })
            .is_ok()
    }

    fn give_shared(&self) {
        if let Some((count, _)) = &self.limits.shared {
            count.fetch_sub(1, Ordering::AcqRel);
        }
    }

    /// Remove `id` once both directions have ended.
    fn settle(&self, table: &mut Table, id: u32) {
        if table
            .streams
            .get(&id)
            .is_some_and(|e| e.sent_end && e.got_end)
        {
            table.streams.remove(&id);
            self.give_shared();
        }
    }

    fn halves(
        self: &Arc<Self>,
        id: u32,
        entry: &Entry,
        rx: mpsc::UnboundedReceiver<io::Result<Bytes>>,
    ) -> Stream {
        Stream {
            id,
            tx: StreamTx {
                id,
                link: Arc::clone(self),
                budget: PollSemaphore::new(Arc::clone(&self.lane(id).budget)),
                reset: entry.reset.clone(),
                ended: false,
            },
            rx: StreamRx {
                id,
                link: Arc::clone(self),
                rx,
                current: Bytes::new(),
                backlog: Arc::clone(&entry.backlog),
                reset: entry.reset.clone(),
                initiator: self.side.opens(id),
            },
        }
    }

    fn entry() -> (Entry, mpsc::UnboundedReceiver<io::Result<Bytes>>) {
        let (feed, rx) = mpsc::unbounded_channel();
        (
            Entry {
                feed: Some(feed),
                backlog: Arc::new(AtomicUsize::new(0)),
                sent_end: false,
                got_end: false,
                reset: CancellationToken::new(),
                ended_at: None,
            },
            rx,
        )
    }

    /// Open a stream in this side's range.
    pub fn open(self: &Arc<Self>) -> io::Result<Stream> {
        let mut table = lock(&self.table);
        if table.closed {
            return Err(io::Error::new(
                io::ErrorKind::NotConnected,
                "the socket closed",
            ));
        }
        if table.streams.len() >= self.limits.max_streams || !self.take_shared() {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "too many streams open",
            ));
        }
        // The next id of this side's range that is not open, wrapping within
        // the range (the table is far smaller than the range, so this ends).
        let range = self.side.first() & DAEMON_RANGE;
        let mut id = table.next;
        while table.streams.contains_key(&id) || table.tombstones.contains(&id) {
            id = next_id(range, id);
        }
        table.next = next_id(range, id);
        let (entry, rx) = Self::entry();
        let stream = self.halves(id, &entry, rx);
        table.streams.insert(id, entry);
        Ok(stream)
    }

    /// Route one frame the socket's reader received.
    pub fn deliver(self: &Arc<Self>, payload: Bytes) -> Delivery {
        if payload.len() < HEADER {
            return Delivery::Done;
        }
        let id = u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
        let kind = payload[4];
        let body = payload.slice(HEADER..);
        if self.control_overflow.load(Ordering::Acquire) {
            return Delivery::Violation(format!(
                "more than {MAX_CONTROL_QUEUED} answers queued: the peer does not read"
            ));
        }
        let mut table = lock(&self.table);
        if table.closed {
            return Delivery::Done;
        }
        if table.tombstones.contains(&id) {
            // A stream this side reset: its data is dropped, and the peer's
            // end or reset is the answer that frees the id.
            if kind != DATA {
                table.unbury(id);
            }
            return Delivery::Done;
        }
        if let Some(entry) = table.streams.get_mut(&id) {
            match kind {
                DATA => {
                    if entry.got_end {
                        // Data after the peer's own end: dropped.
                        return Delivery::Done;
                    }
                    let Some(feed) = &entry.feed else {
                        // Nobody reads this stream any more.
                        return Delivery::Done;
                    };
                    let cost = charge(body.len());
                    let queued = entry.backlog.fetch_add(cost, Ordering::AcqRel) + cost;
                    if queued > self.limits.stream_backlog {
                        tracing::debug!(id, queued, "stream reset: its reader does not keep up");
                        drop(table);
                        self.reset(id);
                        return Delivery::Done;
                    }
                    if feed.send(Ok(body)).is_err() {
                        entry.feed = None;
                    }
                }
                END => {
                    entry.got_end = true;
                    entry.feed = None;
                    self.settle(&mut table, id);
                }
                RESET => {
                    entry.got_end = true;
                    if let Some(feed) = entry.feed.take() {
                        let _ = feed.send(Err(reset_error()));
                    }
                    entry.reset.cancel();
                    if !entry.sent_end {
                        entry.sent_end = true;
                        self.control(id, frame(id, RESET, &[]));
                    }
                    self.settle(&mut table, id);
                }
                // Kinds this end does not know: ignored, for a later revision.
                _ => {}
            }
            return Delivery::Done;
        }
        if self.side.opens(id) {
            // An id of our own range that we do not have open.
            return match self.side {
                // Late frames for a call the client finished with: dropped.
                Side::Client => Delivery::Done,
                Side::Daemon => Delivery::Violation(format!(
                    "a frame for stream {id:#x}, in the daemon's range, which the daemon did not open"
                )),
            };
        }
        if kind != DATA {
            // An end or reset for a stream this side no longer knows: one it
            // finished (the peer's end and reset can arrive in either order
            // when it gives up, host review of provided, item 5) or a refused
            // open answered twice. Harmless either way, so done, not a
            // violation.
            return Delivery::Done;
        }
        // The peer opens a stream.
        if table.streams.len() >= self.stream_cap() {
            return Delivery::Violation(format!("more than {} streams open", self.stream_cap()));
        }
        let (entry, rx) = Self::entry();
        let shared = self.take_shared();
        entry.backlog.store(charge(body.len()), Ordering::Release);
        if let Some(feed) = &entry.feed {
            let _ = feed.send(Ok(body.clone()));
        }
        let stream = self.halves(id, &entry, rx);
        table.streams.insert(id, entry);
        // The opening frame counts too (item 8): past the backlog at once,
        // the stream is refused.
        if charge(body.len()) > self.limits.stream_backlog {
            if !shared {
                // Counted for the moment it exists; `reset` gives it back.
                if let Some((count, _)) = &self.limits.shared {
                    count.fetch_add(1, Ordering::AcqRel);
                }
            }
            drop(table);
            tracing::debug!(id, "stream refused: its first frame is past the backlog");
            stream.reset();
            return Delivery::Done;
        }
        if !shared {
            // Counted as ours for the moment it exists, then refused.
            if let Some((count, _)) = &self.limits.shared {
                count.fetch_add(1, Ordering::AcqRel);
            }
            drop(table);
            tracing::warn!(id, "stream refused: the daemon's stream cap is reached");
            stream.reset();
            return Delivery::Done;
        }
        Delivery::Opened {
            stream,
            first: body,
        }
    }

    /// Reset `id`: the reader fails with `ConnectionReset`, writes fail, the
    /// token fires, and the peer is told unless this side already ended its
    /// direction.
    pub fn reset(&self, id: u32) {
        let mut table = lock(&self.table);
        let Some(entry) = table.streams.get_mut(&id) else {
            return;
        };
        if let Some(feed) = entry.feed.take() {
            let _ = feed.send(Err(reset_error()));
        }
        entry.reset.cancel();
        // Sent even after this side's own `end`: an initiator that finished
        // sending and then gave up on the reply still has to stop the peer
        // producing it. Only a stream whose peer already ended needs no word.
        entry.sent_end = true;
        if !entry.got_end {
            self.control(id, frame(id, RESET, &[]));
            // Out of the table now: the peer's answer only frees the id.
            table.streams.remove(&id);
            self.give_shared();
            table.bury(id);
            return;
        }
        self.settle(&mut table, id);
    }

    /// This side's direction of `id` is done.
    fn end(&self, id: u32) {
        let mut table = lock(&self.table);
        let Some(entry) = table.streams.get_mut(&id) else {
            return;
        };
        if !entry.sent_end {
            entry.sent_end = true;
            entry.ended_at = Some(tokio::time::Instant::now());
            self.control(id, frame(id, END, &[]));
        }
        self.settle(&mut table, id);
    }

    /// How many streams the peer may have open on this socket from now on
    /// (at most [`Limits::max_streams`]): a daemon gives an unproved socket
    /// a small share and raises it once a session is proved.
    pub fn set_stream_cap(&self, cap: usize) {
        self.stream_cap
            .store(cap.min(self.limits.max_streams), Ordering::Release);
    }

    fn stream_cap(&self) -> usize {
        self.stream_cap.load(Ordering::Acquire)
    }

    /// Forget every stream the peer opened whose handler here ended it more
    /// than `linger` ago and whose peer never ended its side: its slot (on
    /// this socket and in the shared count) is free again, its id kept as a
    /// tombstone. A peer that never sends its `end` cannot hold slots for
    /// good (host review of provided, item 2). Returns how many went.
    pub fn expire(&self, linger: std::time::Duration) -> usize {
        let now = tokio::time::Instant::now();
        let mut table = lock(&self.table);
        let stale: Vec<u32> = table
            .streams
            .iter()
            .filter(|(id, e)| {
                !self.side.opens(**id)
                    && e.sent_end
                    && !e.got_end
                    && e.ended_at.is_some_and(|at| at + linger <= now)
            })
            .map(|(id, _)| *id)
            .collect();
        for id in &stale {
            table.streams.remove(id);
            self.give_shared();
            table.bury(*id);
        }
        stale.len()
    }

    /// The read half of `id` went away.
    fn unread(&self, id: u32, initiator: bool) {
        let abandoned = {
            let mut table = lock(&self.table);
            let Some(entry) = table.streams.get_mut(&id) else {
                return;
            };
            entry.feed = None;
            initiator && !entry.got_end
        };
        // An initiator that stops reading before the reply ended has
        // abandoned the call (A6).
        if abandoned {
            self.reset(id);
        }
    }

    /// The socket is dead: every reader sees the end of its input, every
    /// token fires, nothing more is accepted or opened.
    pub fn kill(&self) {
        let mut table = lock(&self.table);
        table.closed = true;
        for (_, entry) in table.streams.drain() {
            entry.reset.cancel();
            self.give_shared();
        }
    }
}

/// The id after `id` in the range whose top bit is `range`, skipping the
/// range's `0`.
fn next_id(range: u32, id: u32) -> u32 {
    let n = (id & !DAEMON_RANGE).wrapping_add(1) & !DAEMON_RANGE;
    range | n.max(1)
}

/// Drain the lanes into `sink` until both close or a write fails: the
/// client-range lane first, and at most a few frames of the daemon-range lane
/// between looks at it, then one flush per burst (many calls in flight cost
/// one write, not one each). Returns when the socket cannot be written.
pub async fn write_loop<S>(mut sink: S, mut out: Outbound)
where
    S: Sink<Message> + Unpin,
{
    /// Daemon-range frames sent before the client lane is looked at again.
    const BURST: usize = 16;
    'socket: loop {
        let first = tokio::select! {
            biased;
            Some(m) = out.client.recv() => m,
            Some(m) = out.daemon.recv() => m,
            else => break,
        };
        if sink.feed(first.msg).await.is_err() {
            break;
        }
        loop {
            let mut fed = false;
            while let Ok(m) = out.client.try_recv() {
                fed = true;
                if sink.feed(m.msg).await.is_err() {
                    break 'socket;
                }
            }
            for _ in 0..BURST {
                let Ok(m) = out.daemon.try_recv() else { break };
                fed = true;
                if sink.feed(m.msg).await.is_err() {
                    break 'socket;
                }
            }
            if !fed {
                break;
            }
        }
        if sink.flush().await.is_err() {
            break;
        }
    }
}

// ==============================================================================
// The halves
// ==============================================================================

/// The write half of one stream: each write is data frames for its id (at
/// most [`MAX_CHUNK`] each), waiting for room in its lane; shutdown (or
/// drop) is its `end`. After a reset every write fails.
pub struct StreamTx {
    id: u32,
    link: Arc<Link>,
    budget: PollSemaphore,
    reset: CancellationToken,
    ended: bool,
}

impl StreamTx {
    /// The stream's id.
    pub fn id(&self) -> u32 {
        self.id
    }
}

impl AsyncWrite for StreamTx {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        if this.reset.is_cancelled() {
            return Poll::Ready(Err(reset_error()));
        }
        if this.ended {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "the stream's output ended",
            )));
        }
        let n = buf.len().min(MAX_CHUNK);
        if n == 0 {
            return Poll::Ready(Ok(0));
        }
        let want = u32::try_from(n + HEADER).expect("a chunk is far below u32::MAX");
        let permit = match this.budget.poll_acquire_many(cx, want) {
            Poll::Pending => return Poll::Pending,
            Poll::Ready(Some(permit)) => permit,
            Poll::Ready(None) => {
                return Poll::Ready(Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "the socket closed",
                )))
            }
        };
        let out = Out {
            msg: frame(this.id, DATA, &buf[..n]),
            _permit: Some(permit),
            _control: None,
        };
        if this.link.lane(this.id).tx.send(out).is_err() || this.link.is_closed() {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "the socket closed",
            )));
        }
        Poll::Ready(Ok(n))
    }

    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if !this.ended {
            this.ended = true;
            this.link.end(this.id);
        }
        Poll::Ready(Ok(()))
    }
}

impl Drop for StreamTx {
    // A handler that errors out (never shuts down cleanly) still owes the
    // peer the end of its output.
    fn drop(&mut self) {
        if !self.ended {
            self.ended = true;
            self.link.end(self.id);
        }
    }
}

/// The read half of one stream. Dropped by the side that opened the stream
/// before the peer ended its output, it resets the stream.
pub struct StreamRx {
    id: u32,
    link: Arc<Link>,
    rx: mpsc::UnboundedReceiver<io::Result<Bytes>>,
    current: Bytes,
    backlog: Arc<AtomicUsize>,
    reset: CancellationToken,
    initiator: bool,
}

impl StreamRx {
    /// Fired when the stream is reset (either way) or its socket dies.
    pub fn reset_token(&self) -> CancellationToken {
        self.reset.clone()
    }
}

impl AsyncRead for StreamRx {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        while this.current.is_empty() {
            match this.rx.poll_recv(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(None) => return Poll::Ready(Ok(())),
                Poll::Ready(Some(Err(e))) => return Poll::Ready(Err(e)),
                Poll::Ready(Some(Ok(chunk))) => {
                    // Taken off the backlog as it leaves the queue: what one
                    // `current` holds is at most one frame.
                    this.backlog
                        .fetch_sub(charge(chunk.len()), Ordering::AcqRel);
                    this.current = chunk;
                }
            }
        }
        let n = this.current.len().min(buf.remaining());
        buf.put_slice(&this.current.split_to(n));
        Poll::Ready(Ok(()))
    }
}

impl Drop for StreamRx {
    fn drop(&mut self) {
        self.link.unread(self.id, self.initiator);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    /// Two links wired back to back through their lanes, without a socket.
    fn pair(limits: Limits) -> (Arc<Link>, Arc<Link>) {
        let (client, client_out) = Link::new(Side::Client, limits.clone());
        let (daemon, daemon_out) = Link::new(Side::Daemon, limits);
        for (out, to) in [
            (client_out, Arc::clone(&daemon)),
            (daemon_out, Arc::clone(&client)),
        ] {
            tokio::spawn(async move {
                let Outbound {
                    mut client,
                    mut daemon,
                } = out;
                loop {
                    let m = tokio::select! {
                        biased;
                        Some(m) = client.recv() => m,
                        Some(m) = daemon.recv() => m,
                        else => break,
                    };
                    if let Delivery::Opened { stream, .. } =
                        to.deliver(Bytes::from(m.msg.into_payload()))
                    {
                        accepted().lock().expect("test lock").push(stream);
                    }
                }
            });
        }
        (client, daemon)
    }

    fn accepted() -> &'static std::sync::Mutex<Vec<Stream>> {
        static ACCEPTED: std::sync::OnceLock<std::sync::Mutex<Vec<Stream>>> =
            std::sync::OnceLock::new();
        ACCEPTED.get_or_init(Default::default)
    }

    #[test]
    fn each_side_opens_its_own_range_and_wraps_within_it() {
        assert!(Side::Client.opens(1) && !Side::Client.opens(DAEMON_RANGE | 1));
        assert!(Side::Daemon.opens(DAEMON_RANGE | 1) && !Side::Daemon.opens(7));
        assert_eq!(next_id(0, 0x7FFF_FFFF), 1, "the client's range wraps to 1");
        assert_eq!(
            next_id(DAEMON_RANGE, 0xFFFF_FFFF),
            DAEMON_RANGE | 1,
            "the daemon's range wraps within itself"
        );
    }

    #[tokio::test]
    async fn an_id_is_not_reused_while_open_and_is_freed_when_both_ends_ended() {
        let (client, _daemon) = pair(Limits::default());
        let a = client.open().expect("open");
        lock(&client.table).next = a.id;
        let b = client.open().expect("open");
        assert_ne!(a.id, b.id, "an open id is skipped");
        assert_eq!(client.live(), 2);
        // Both directions end: the id is free again.
        let Stream { mut tx, rx, id } = a;
        tx.shutdown().await.expect("end");
        drop(tx);
        client.deliver(Bytes::from([id.to_le_bytes().as_slice(), &[END]].concat()));
        drop(rx);
        assert_eq!(client.live(), 1, "the ended stream is gone");
    }

    #[tokio::test]
    async fn a_daemon_id_the_daemon_did_not_open_is_a_violation() {
        let (daemon, _out) = Link::new(Side::Daemon, Limits::default());
        let mut frame = (DAEMON_RANGE | 5).to_le_bytes().to_vec();
        frame.extend_from_slice(&[DATA, 1, 2, 3]);
        assert!(matches!(
            daemon.deliver(Bytes::from(frame)),
            Delivery::Violation(_)
        ));
    }

    #[tokio::test]
    async fn a_reader_that_does_not_keep_up_is_reset() {
        let limits = Limits {
            stream_backlog: 1000,
            ..Limits::default()
        };
        let (daemon, _out) = Link::new(Side::Daemon, limits);
        let mut open = 9u32.to_le_bytes().to_vec();
        open.extend_from_slice(&[DATA; 1]);
        open.extend_from_slice(&[7u8; 600]);
        let Delivery::Opened { stream, .. } = daemon.deliver(Bytes::from(open.clone())) else {
            panic!("opened");
        };
        let token = stream.reset_token();
        assert!(!token.is_cancelled());
        // 600 more unread bytes cross the budget.
        let mut more = 9u32.to_le_bytes().to_vec();
        more.push(DATA);
        more.extend_from_slice(&[7u8; 600]);
        daemon.deliver(Bytes::from(more));
        assert!(token.is_cancelled(), "the stream was reset");
        let Stream { mut rx, .. } = stream;
        let mut buf = vec![0u8; 2000];
        let mut seen = 0;
        let err = loop {
            match rx.read(&mut buf).await {
                Ok(0) => panic!("a reset is not a clean end"),
                Ok(n) => seen += n,
                Err(e) => break e,
            }
        };
        assert_eq!(err.kind(), io::ErrorKind::ConnectionReset);
        assert_eq!(seen, 600, "what arrived before the budget was crossed");
    }

    #[tokio::test]
    async fn the_shared_cap_refuses_streams_past_it() {
        let shared = Arc::new(AtomicUsize::new(0));
        let limits = Limits {
            shared: Some((Arc::clone(&shared), 2)),
            ..Limits::default()
        };
        let (daemon, _out) = Link::new(Side::Daemon, limits);
        let open = |id: u32| {
            let mut f = id.to_le_bytes().to_vec();
            f.extend_from_slice(&[DATA, 0]);
            Bytes::from(f)
        };
        let mut kept = Vec::new();
        for id in [1, 2] {
            match daemon.deliver(open(id)) {
                Delivery::Opened { stream, .. } => kept.push(stream),
                _ => panic!("under the cap"),
            }
        }
        assert!(
            matches!(daemon.deliver(open(3)), Delivery::Done),
            "past the cap the stream is refused, not served"
        );
        assert_eq!(
            shared.load(Ordering::Acquire),
            2,
            "a refused stream holds no slot"
        );
        drop(kept);
    }

    #[tokio::test]
    async fn an_initiator_dropping_its_reader_early_resets_the_acceptor() {
        let (client, _daemon) = pair(Limits::default());
        let Stream { mut tx, rx, .. } = client.open().expect("open");
        tx.write_all(b"hello").await.expect("write");
        // The daemon accepted it.
        let accepted_stream = loop {
            if let Some(s) = accepted().lock().expect("test lock").pop() {
                break s;
            }
            tokio::task::yield_now().await;
        };
        let token = accepted_stream.reset_token();
        drop(rx);
        tokio::time::timeout(std::time::Duration::from_secs(5), token.cancelled())
            .await
            .expect("the acceptor's token fired");
        let Stream { tx: mut atx, .. } = accepted_stream;
        let err = atx.write_all(b"late").await.expect_err("writes fail");
        assert_eq!(err.kind(), io::ErrorKind::ConnectionReset);
    }
}

#[cfg(test)]
mod expiry_tests {
    use super::*;

    /// A stream the peer opened, answered here, and never ended by the
    /// peer: forgotten after the linger, its slot given back.
    #[tokio::test(start_paused = true)]
    async fn an_answered_stream_the_peer_never_ends_is_forgotten() {
        let shared = Arc::new(AtomicUsize::new(0));
        let (daemon, _out) = Link::new(
            Side::Daemon,
            Limits {
                shared: Some((Arc::clone(&shared), 10)),
                ..Limits::default()
            },
        );
        let mut open = 3u32.to_le_bytes().to_vec();
        open.extend_from_slice(&[DATA, 1]);
        let Delivery::Opened { stream, .. } = daemon.deliver(Bytes::from(open)) else {
            panic!("opened");
        };
        // The handler answers and ends; the peer never sends its end.
        drop(stream);
        assert_eq!((daemon.live(), shared.load(Ordering::Acquire)), (1, 1));
        let linger = std::time::Duration::from_secs(30);
        assert_eq!(daemon.expire(linger), 0, "not before the linger");
        tokio::time::advance(linger).await;
        assert_eq!(daemon.expire(linger), 1);
        assert_eq!((daemon.live(), shared.load(Ordering::Acquire)), (0, 0));
        // Its late end is harmless.
        let mut end = 3u32.to_le_bytes().to_vec();
        end.push(END);
        assert!(matches!(daemon.deliver(Bytes::from(end)), Delivery::Done));
    }
}

/// Host review of provided, item 5: when the daemon gives up on a forwarded
/// call, its egress sends END and its read half's drop sends RESET, in no
/// fixed order; if the application had ended its side, the END settled the
/// stream and the RESET then named a daemon-range id the client no longer
/// knew, which was a violation: the application lost its socket, its
/// `changes` feed and its route. A late end or reset for such an id is done.
#[cfg(test)]
mod late_terminal_tests {
    use super::*;

    #[tokio::test]
    async fn a_late_end_or_reset_for_a_finished_daemon_stream_is_harmless() {
        let (client, _out) = Link::new(Side::Client, Limits::default());
        for kind in [END, RESET] {
            let mut frame = (DAEMON_RANGE | 5).to_le_bytes().to_vec();
            frame.push(kind);
            assert!(
                matches!(client.deliver(Bytes::from(frame)), Delivery::Done),
                "kind {kind}"
            );
        }
        assert!(!client.is_closed());
    }
}

/// Host review of provided, item 8: what a peer can make one socket hold.
#[cfg(test)]
mod backlog_tests {
    use super::*;

    fn data(id: u32, body: &[u8]) -> Bytes {
        let mut f = id.to_le_bytes().to_vec();
        f.push(DATA);
        f.extend_from_slice(body);
        Bytes::from(f)
    }

    /// The first frame of a stream counts against its backlog like any
    /// other: one opening frame past the budget is a reset, not a buffer.
    #[tokio::test]
    async fn a_first_frame_past_the_backlog_is_reset() {
        let (daemon, _out) = Link::new(
            Side::Daemon,
            Limits {
                stream_backlog: 500,
                ..Limits::default()
            },
        );
        assert!(
            matches!(daemon.deliver(data(1, &[0u8; 600])), Delivery::Done),
            "refused (reset), not opened"
        );
        assert_eq!(daemon.live(), 0);
    }

    /// Empty data frames cost nothing to send but a slot in the queue to
    /// hold: each is charged a minimum.
    #[tokio::test]
    async fn empty_frames_are_charged_and_reset_past_the_backlog() {
        let (daemon, _out) = Link::new(
            Side::Daemon,
            Limits {
                stream_backlog: 64 * 1024,
                ..Limits::default()
            },
        );
        let Delivery::Opened { stream, .. } = daemon.deliver(data(1, b"x")) else {
            panic!("opened");
        };
        let token = stream.reset_token();
        for _ in 0..100_000 {
            daemon.deliver(data(1, &[]));
            if token.is_cancelled() {
                break;
            }
        }
        assert!(token.is_cancelled(), "a flood of empty frames is reset");
    }

    /// Control frames (ends and resets this side answers with) take no lane
    /// budget, so a peer that never reads could grow the queue with them:
    /// past a bound the socket is closed.
    #[tokio::test]
    async fn queued_control_frames_are_bounded() {
        let (daemon, _out) = Link::new(Side::Daemon, Limits::default());
        let mut closed = false;
        for id in 1..=(MAX_CONTROL_QUEUED as u32 + 10) {
            // Opened and reset by the peer: answered with a reset.
            match daemon.deliver(data(id, b"x")) {
                Delivery::Opened { stream, .. } => drop(stream),
                Delivery::Violation(_) => {
                    closed = true;
                    break;
                }
                Delivery::Done => {}
            }
            let mut reset = id.to_le_bytes().to_vec();
            reset.push(RESET);
            if let Delivery::Violation(_) = daemon.deliver(Bytes::from(reset)) {
                closed = true;
                break;
            }
        }
        assert!(
            closed,
            "the socket is given up once its control queue is full"
        );
    }
}
