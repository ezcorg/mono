// SPDX-License-Identifier: AGPL-3.0-only
//! The client side of the daemon's multiplexed WebSocket.
//!
//! The daemon carries every invocation on one socket (`serve_ws_mux` in
//! `icanhaz-host`): binary messages of `[id: u32 LE][kind: u8][payload]`,
//! kind `0` data and `1` end (that direction's EOF). The browser speaks the
//! same framing. `wrpc-websockets` implements one socket per invocation
//! instead, which this daemon does not serve, so this is that framing's
//! native client: one socket, an id per invocation, each invocation a
//! virtual duplex the wRPC frame codec runs over.
//!
//! The socket is a cache, not an identity. It is opened on the first call
//! (or eagerly, by [`MuxClient::connect`]), and when it dies (the daemon
//! restarted, the network blinked) the calls in flight on it see EOF and fail,
//! and the next call opens a fresh one. Nothing is retried behind the
//! caller's back: a failed call stays failed, so a non-idempotent call is
//! never run twice.

use std::collections::HashMap;
use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use anyhow::Context as _;
use bytes::Bytes;
use futures::{SinkExt as _, StreamExt as _};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tokio_stream::wrappers::UnboundedReceiverStream;
use tokio_util::io::StreamReader;
use tokio_websockets::{ClientBuilder, Message};
use wrpc_transport::Invoke;

const MUX_DATA: u8 = 0;
const MUX_END: u8 = 1;

/// How often an idle-or-not socket is pinged, and how long its pong may
/// take: a daemon that keeps the socket open but stops answering (stalled,
/// or a peer gone without a FIN) is found within twice this.
pub const KEEPALIVE: Duration = Duration::from_secs(10);

type Feeder = mpsc::UnboundedSender<io::Result<Bytes>>;

/// A multiplexed WebSocket to a daemon, (re)opened on demand. Clones share
/// the socket.
#[derive(Clone)]
pub struct MuxClient {
    inner: Arc<Inner>,
}

struct Inner {
    url: String,
    /// `host:port`, what the TCP connection is made to.
    authority: String,
    /// The open socket, if any. A `tokio` mutex because opening one awaits;
    /// concurrent first calls queue behind a single connect rather than each
    /// opening a socket of their own.
    conn: tokio::sync::Mutex<Option<Conn>>,
    next_id: AtomicU32,
    /// Set by [`MuxClient::close`]: every call fails, nothing redials.
    closed: AtomicBool,
    /// [`KEEPALIVE`] unless changed, in milliseconds.
    keepalive_ms: AtomicU64,
    /// How many sockets were opened, ever.
    opened: AtomicU64,
}

/// One open socket: where frames go out, and the state its tasks share.
#[derive(Clone)]
struct Conn {
    out: mpsc::UnboundedSender<Message>,
    shared: Arc<Shared>,
}

/// What a socket's reader, writer and keepalive share.
struct Shared {
    demux: Mutex<Demux>,
    /// When the last pong (or anything) came back.
    heard: Mutex<Instant>,
    /// The socket's tasks, aborted when it is declared dead.
    tasks: Mutex<Vec<AbortHandle>>,
}

/// The read loop's routing table. `closed` lives under the same lock as the
/// feeders so an invocation cannot register after the read loop gave up:
/// such an invocation would wait for frames that never come.
#[derive(Default)]
struct Demux {
    feeders: HashMap<u32, Feeder>,
    closed: bool,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    // Plain tables and timestamps: a panic while holding one cannot leave
    // it half-updated in a way later readers would misread.
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Shared {
    /// The socket is dead: every call on it sees EOF, its tasks stop (which
    /// drops the socket), and the next call opens a new one.
    fn kill(&self) {
        {
            let mut d = lock(&self.demux);
            d.closed = true;
            d.feeders.clear();
        }
        for task in lock(&self.tasks).drain(..) {
            task.abort();
        }
    }
}

impl Conn {
    fn is_open(&self) -> bool {
        !self.out.is_closed() && !lock(&self.shared.demux).closed
    }
}

/// Split `ws://host[:port][/path]` into what to dial (`host:port`).
fn authority_of(url: &str) -> anyhow::Result<String> {
    // TODO: `wss://` (TLS) for a daemon reached beyond loopback; today such a
    // daemon sits behind a tailnet or a TLS terminator that speaks `ws://`.
    let rest = url
        .strip_prefix("ws://")
        .with_context(|| format!("`{url}` is not a ws:// url"))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    anyhow::ensure!(!authority.is_empty(), "`{url}` names no host");
    // A port is whatever follows the last `:` outside an IPv6 literal.
    let has_port = match authority.rfind(':') {
        Some(i) => !authority[i..].contains(']'),
        None => false,
    };
    Ok(if has_port {
        authority.to_string()
    } else {
        format!("{authority}:80")
    })
}

impl MuxClient {
    /// A client for the daemon at `url` that connects on its first call.
    pub fn lazy(url: &str) -> anyhow::Result<Self> {
        let authority = authority_of(url)?;
        // Validate the whole URL now, not on the first call.
        ClientBuilder::new()
            .uri(url)
            .with_context(|| format!("parse the daemon url `{url}`"))?;
        Ok(Self {
            inner: Arc::new(Inner {
                url: url.to_string(),
                authority,
                conn: tokio::sync::Mutex::new(None),
                next_id: AtomicU32::new(1),
                closed: AtomicBool::new(false),
                keepalive_ms: AtomicU64::new(KEEPALIVE.as_millis() as u64),
                opened: AtomicU64::new(0),
            }),
        })
    }

    /// Ping every `every` (and give the pong as long) instead of
    /// [`KEEPALIVE`]; applies to sockets opened from now on.
    pub fn with_keepalive(self, every: Duration) -> Self {
        let ms = u64::try_from(every.as_millis()).unwrap_or(u64::MAX).max(1);
        self.inner.keepalive_ms.store(ms, Ordering::Relaxed);
        self
    }

    /// Stop using this daemon for good: the open socket is dropped, calls in
    /// flight fail, and every later call fails at once without dialling.
    /// For a daemon known to be gone (a child that exited), whose address
    /// someone else may now hold.
    pub async fn close(&self) {
        self.inner.closed.store(true, Ordering::Release);
        if let Some(conn) = self.inner.conn.lock().await.take() {
            conn.shared.kill();
        }
    }

    /// How many sockets this client has opened (a reconnect is one more).
    pub fn sockets_opened(&self) -> u64 {
        self.inner.opened.load(Ordering::Relaxed)
    }

    /// Whether [`MuxClient::close`] was called.
    pub fn is_closed(&self) -> bool {
        self.inner.closed.load(Ordering::Acquire)
    }

    /// The invocations waiting for frames on the open socket.
    #[cfg(test)]
    pub(crate) async fn open_streams(&self) -> usize {
        match self.inner.conn.lock().await.as_ref() {
            Some(conn) => lock(&conn.shared.demux).feeders.len(),
            None => 0,
        }
    }

    /// Connect to the daemon at `url` (`ws://127.0.0.1:7777`) now, so a
    /// daemon that is not there is an error here (the command line's use).
    pub async fn connect(url: &str) -> anyhow::Result<Self> {
        let client = Self::lazy(url).context("set up the daemon client")?;
        client
            .conn()
            .await
            .with_context(|| format!("connect to the daemon at {url}"))?;
        Ok(client)
    }

    /// The daemon's URL.
    pub fn url(&self) -> &str {
        &self.inner.url
    }

    /// The open socket, opening one if there is none or the last one died.
    async fn conn(&self) -> anyhow::Result<Conn> {
        anyhow::ensure!(
            !self.is_closed(),
            "the daemon at {} is gone",
            self.inner.url
        );
        let mut slot = self.inner.conn.lock().await;
        if let Some(conn) = slot.as_ref().filter(|c| c.is_open()) {
            return Ok(conn.clone());
        }
        *slot = None;
        let conn = self.open().await?;
        *slot = Some(conn.clone());
        Ok(conn)
    }

    async fn open(&self) -> anyhow::Result<Conn> {
        let url = &self.inner.url;
        // Dial the socket ourselves: to set TCP_NODELAY (every invocation is a
        // few small frames each way, and with Nagle on, Linux holds each
        // behind the peer's delayed ACK, ~40 ms a call on loopback), and so no
        // proxy setting in the environment is ever consulted for it.
        let tcp = TcpStream::connect(&self.inner.authority)
            .await
            .with_context(|| format!("dial {}", self.inner.authority))?;
        tcp.set_nodelay(true).context("set TCP_NODELAY")?;
        self.inner.opened.fetch_add(1, Ordering::Relaxed);
        let (ws, _response) = ClientBuilder::new()
            .uri(url)
            .with_context(|| format!("parse the daemon url `{url}`"))?
            .connect_on(tcp)
            .await
            .with_context(|| format!("open the WebSocket to {url}"))?;
        let (mut sink, mut stream) = ws.split();
        let (out, mut out_rx) = mpsc::unbounded_channel::<Message>();
        let shared = Arc::new(Shared {
            demux: Mutex::new(Demux::default()),
            heard: Mutex::new(Instant::now()),
            tasks: Mutex::new(Vec::new()),
        });

        // The writer: queue every frame that is ready, then flush once, so
        // 32 calls in flight cost one write syscall per burst, not one each.
        let writer = tokio::spawn({
            let shared = Arc::clone(&shared);
            async move {
                'socket: while let Some(msg) = out_rx.recv().await {
                    if sink.feed(msg).await.is_err() {
                        break;
                    }
                    while let Ok(msg) = out_rx.try_recv() {
                        if sink.feed(msg).await.is_err() {
                            break 'socket;
                        }
                    }
                    if sink.flush().await.is_err() {
                        break;
                    }
                }
                // A socket that cannot be written is dead for reading too:
                // fail everything waiting on it rather than let it hang.
                shared.kill();
            }
        });

        // The reader: route each frame to the invocation it belongs to.
        let reader = tokio::spawn({
            let shared = Arc::clone(&shared);
            async move {
                while let Some(Ok(msg)) = stream.next().await {
                    *lock(&shared.heard) = Instant::now();
                    if msg.is_close() {
                        break;
                    }
                    if !msg.is_binary() {
                        continue;
                    }
                    let payload = Bytes::from(msg.into_payload());
                    if payload.len() < 5 {
                        continue;
                    }
                    let id = u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
                    let mut d = lock(&shared.demux);
                    match payload[4] {
                        MUX_DATA => {
                            if let Some(feed) = d.feeders.get(&id) {
                                let _ = feed.send(Ok(payload.slice(5..)));
                            }
                        }
                        // The daemon's end of output: dropping the sender is EOF.
                        MUX_END => {
                            d.feeders.remove(&id);
                        }
                        _ => {}
                    }
                }
                // The socket closed: every open invocation sees EOF, and the
                // next call opens a new socket.
                shared.kill();
            }
        });

        // The keepalive: a ping every interval; no word from the daemon for
        // a whole interval after one, and the socket is dead.
        let every = Duration::from_millis(self.inner.keepalive_ms.load(Ordering::Relaxed));
        let keepalive = tokio::spawn({
            let shared = Arc::clone(&shared);
            let out = out.clone();
            async move {
                loop {
                    tokio::time::sleep(every).await;
                    let pinged = Instant::now();
                    if out.send(Message::ping(Bytes::new())).is_err() {
                        break;
                    }
                    tokio::time::sleep(every).await;
                    if *lock(&shared.heard) < pinged {
                        tracing::warn!("the daemon did not answer a ping within {every:?}; dropping the socket");
                        shared.kill();
                        break;
                    }
                }
            }
        });
        lock(&shared.tasks).extend([
            writer.abort_handle(),
            reader.abort_handle(),
            keepalive.abort_handle(),
        ]);
        Ok(Conn { out, shared })
    }
}

/// The write half of one invocation: each write is a data frame for its id;
/// shutdown (or drop) is the end frame, the daemon's end-of-input signal.
struct MuxTx {
    id: u32,
    sink: mpsc::UnboundedSender<Message>,
    ended: bool,
}

impl MuxTx {
    fn frame(&self, kind: u8, payload: &[u8]) -> Message {
        let mut buf = Vec::with_capacity(5 + payload.len());
        buf.extend_from_slice(&self.id.to_le_bytes());
        buf.push(kind);
        buf.extend_from_slice(payload);
        Message::binary(Bytes::from(buf))
    }

    fn end(&mut self) {
        if !self.ended {
            self.ended = true;
            let _ = self.sink.send(self.frame(MUX_END, &[]));
        }
    }
}

impl AsyncWrite for MuxTx {
    fn poll_write(
        self: Pin<&mut Self>,
        _: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        if this.sink.send(this.frame(MUX_DATA, buf)).is_err() {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "the daemon's websocket closed",
            )));
        }
        Poll::Ready(Ok(buf.len()))
    }

    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.get_mut().end();
        Poll::Ready(Ok(()))
    }
}

impl Drop for MuxTx {
    fn drop(&mut self) {
        self.end();
    }
}

/// The read half of one invocation. Dropped before the daemon ended its
/// output (the call was abandoned at its deadline), it takes its id out of
/// the routing table, so an abandoned call leaves nothing behind.
struct MuxRx {
    inner: StreamReader<UnboundedReceiverStream<io::Result<Bytes>>, Bytes>,
    id: u32,
    shared: Arc<Shared>,
}

impl AsyncRead for MuxRx {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_read(cx, buf)
    }
}

impl Drop for MuxRx {
    fn drop(&mut self) {
        lock(&self.shared.demux).feeders.remove(&self.id);
    }
}

impl Invoke for MuxClient {
    type Context = ();

    async fn invoke<P>(
        &self,
        (): Self::Context,
        instance: &str,
        func: &str,
        params: Bytes,
        paths: impl AsRef<[P]> + Send,
    ) -> anyhow::Result<(
        wrpc_transport::frame::Outgoing,
        wrpc_transport::frame::Incoming,
    )>
    where
        P: AsRef<[Option<usize>]> + Send + Sync,
    {
        let conn = self.conn().await.context("reach the daemon")?;
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (feed, feed_rx) = mpsc::unbounded_channel::<io::Result<Bytes>>();
        {
            let mut d = lock(&conn.shared.demux);
            anyhow::ensure!(!d.closed, "the daemon's websocket closed");
            d.feeders.insert(id, feed);
        }
        let rx = MuxRx {
            inner: StreamReader::new(UnboundedReceiverStream::new(feed_rx)),
            id,
            shared: Arc::clone(&conn.shared),
        };
        let tx = MuxTx {
            id,
            sink: conn.out.clone(),
            ended: false,
        };
        wrpc_transport::frame::invoke(tx, rx, instance, func, params, paths).await
    }
}

#[cfg(test)]
mod authority_tests {
    use super::authority_of;

    #[test]
    fn a_url_names_what_to_dial() {
        assert_eq!(
            authority_of("ws://127.0.0.1:7777").expect("valid"),
            "127.0.0.1:7777"
        );
        assert_eq!(
            authority_of("ws://localhost/x").expect("valid"),
            "localhost:80"
        );
        assert_eq!(authority_of("ws://[::1]:9/").expect("valid"), "[::1]:9");
        assert_eq!(authority_of("ws://[::1]").expect("valid"), "[::1]:80");
        assert!(authority_of("http://127.0.0.1:1").is_err());
        assert!(authority_of("ws:///nohost").is_err());
    }
}
