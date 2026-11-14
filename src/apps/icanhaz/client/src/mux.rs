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
//!
//! The identity is the [`Session`]'s, when the client has one
//! ([`MuxClient::authenticated`]): every socket it opens runs the
//! application handshake first, under the lock that hands sockets out, so
//! no other call goes out on a socket before the daemon behind it proved
//! the pinned identity and the socket is bound to the application. A socket
//! that fails the handshake is dropped; nothing else was sent on it.
//!
//! Two addresses: `ws://host:port[/path]`, a TCP connection, and
//! `unix:/path/to/socket`, a Unix domain socket (a daemon a native
//! application started for itself, reachable only through the file
//! system's permissions). The WebSocket handshake and the framing are the
//! same over both.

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
use tokio_websockets::WebSocketStream;
use tokio_websockets::{ClientBuilder, Message};
use wrpc_transport::Invoke;

use crate::session::Session;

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
    /// What the connection is made to.
    dial: Dial,
    /// Run on every socket before anything else is sent on it.
    session: Option<Arc<Session>>,
    /// An `Origin` header to present in the WebSocket handshake, as a
    /// browser page does ([`MuxClient::as_page`]).
    origin: Option<String>,
    /// Dial a Unix socket another uid serves: only when the address was
    /// named explicitly ([`MuxClient::connect_any_owner`]). By default a
    /// socket whose peer is another account is refused before anything is
    /// sent on it (access round 3, E8).
    any_owner: bool,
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
    /// Told when a call has passed `conn`'s first `closed` check (the
    /// close race's test forces its ordering with this).
    #[cfg(test)]
    checked: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

/// One open socket: where frames go out, and the state its tasks share.
#[derive(Clone)]
struct Conn {
    out: mpsc::UnboundedSender<Message>,
    shared: Arc<Shared>,
    /// The connection as the session's handshake names it
    /// ([`crate::session::Channel`]).
    channel: String,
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

/// A socket opened and not yet handed out: killed when this is dropped
/// unless [`Unadopted::adopt`] was called.
struct Unadopted(Option<Arc<Shared>>);

impl Unadopted {
    fn adopt(mut self) {
        self.0 = None;
    }
}

impl Drop for Unadopted {
    fn drop(&mut self) {
        if let Some(shared) = self.0.take() {
            shared.kill();
        }
    }
}

impl Conn {
    fn is_open(&self) -> bool {
        !self.out.is_closed() && !lock(&self.shared.demux).closed
    }
}

/// Where a socket is opened.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Dial {
    /// The address of a `ws://` URL: an IP literal, dialled exactly (a name
    /// could resolve to several addresses, `localhost` to `::1` before
    /// `127.0.0.1`, any of them held by someone else).
    Tcp(std::net::SocketAddr),
    /// A Unix domain socket's path, from a `unix:` address.
    Unix(std::path::PathBuf),
}

/// The URI the WebSocket handshake names over a Unix socket: the request
/// needs one, and nothing routes by it.
const UNIX_HANDSHAKE_URI: &str = "ws://localhost/";

/// What a daemon address says to dial, and the URI the WebSocket handshake
/// names: `ws://host[:port][/path]` or `unix:/path`.
fn dial_of(url: &str) -> anyhow::Result<(Dial, String)> {
    if let Some(path) = url.strip_prefix("unix:") {
        anyhow::ensure!(
            cfg!(unix),
            "`{url}`: Unix domain sockets are not available on this platform"
        );
        anyhow::ensure!(!path.is_empty(), "`{url}` names no socket");
        return Ok((
            Dial::Unix(std::path::PathBuf::from(path)),
            UNIX_HANDSHAKE_URI.to_string(),
        ));
    }
    Ok((
        Dial::Tcp(ip_literal(url).context("read the daemon's ws:// url")?),
        url.to_string(),
    ))
}

/// The address of `ws://<ip>[:port][/path]`: an IP literal or a refusal.
fn ip_literal(url: &str) -> anyhow::Result<std::net::SocketAddr> {
    let authority = authority_of(url).context("split the url")?;
    authority.parse().map_err(|_| {
        anyhow::anyhow!(
            "`{url}`: a daemon is named by an IP address (`ws://127.0.0.1:7777`, \
             `ws://[::1]:7777`), not a host name, which could resolve to an address someone \
             else holds"
        )
    })
}

/// One spelling per daemon address, for what is keyed by address (an
/// application's pins): `ws://<ip>:<port>` with the port explicit, an IPv6
/// address in its canonical form and brackets, no path and no trailing
/// `/`; `unix:<path>` as given.
pub fn normalized_address(url: &str) -> anyhow::Result<String> {
    Ok(match dial_of(url).context("read the daemon's address")?.0 {
        Dial::Unix(path) => format!("unix:{}", path.display()),
        Dial::Tcp(addr) => format!("ws://{addr}"),
    })
}

/// Whether the daemon address `url` stays on this machine: a `unix:` socket,
/// or a `ws://` URL whose IP is a loopback address. (A host name is not an
/// address here at all.)
pub fn is_loopback(url: &str) -> anyhow::Result<bool> {
    Ok(match dial_of(url).context("read the daemon's address")?.0 {
        Dial::Unix(_) => true,
        Dial::Tcp(addr) => addr.ip().is_loopback(),
    })
}

/// Split `ws://host[:port][/path]` into what to dial (`host:port`).
fn authority_of(url: &str) -> anyhow::Result<String> {
    // TODO: `wss://` (TLS, with the daemon's identity pinned) for a daemon
    // reached beyond loopback, which witmproxy refuses until then; today such a
    // daemon sits behind a tailnet or a TLS terminator that speaks `ws://`.
    let rest = url
        .strip_prefix("ws://")
        .with_context(|| format!("`{url}` is not a ws:// url or a unix: path"))?;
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
    /// A client for the daemon at `url` (`ws://…` or `unix:/…`) that
    /// connects on its first call, as an anonymous local client.
    pub fn lazy(url: &str) -> anyhow::Result<Self> {
        Self::build(url, None)
    }

    /// A client that is `session`'s application on every socket it opens:
    /// each one runs the handshake ([`Session::establish`]) before anything
    /// else is sent on it, and is dropped if the daemon fails it.
    pub fn authenticated(url: &str, session: Session) -> anyhow::Result<Self> {
        Self::build(url, Some(Arc::new(session)))
    }

    /// A client that presents `origin` in every WebSocket handshake, as a
    /// browser page's does: what a test of what a page may do dials with.
    /// (A program has no reason to claim an origin; the daemon treats one
    /// as a page whatever else the socket is.)
    pub fn as_page(url: &str, origin: &str) -> anyhow::Result<Self> {
        let mut client = Self::build(url, None)?;
        if let Some(inner) = Arc::get_mut(&mut client.inner) {
            inner.origin = Some(origin.to_string());
        }
        Ok(client)
    }

    fn build(url: &str, session: Option<Arc<Session>>) -> anyhow::Result<Self> {
        let (dial, uri) = dial_of(url).context("read the daemon's address")?;
        // Validate the whole URL now, not on the first call.
        ClientBuilder::new()
            .uri(&uri)
            .with_context(|| format!("parse the daemon url `{url}`"))?;
        Ok(Self {
            inner: Arc::new(Inner {
                url: url.to_string(),
                dial,
                session,
                origin: None,
                any_owner: false,
                conn: tokio::sync::Mutex::new(None),
                next_id: AtomicU32::new(1),
                closed: AtomicBool::new(false),
                keepalive_ms: AtomicU64::new(KEEPALIVE.as_millis() as u64),
                opened: AtomicU64::new(0),
                #[cfg(test)]
                checked: Mutex::new(None),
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

    /// [`MuxClient::connect`], to an address the user named explicitly:
    /// a `unix:` socket another account serves is dialled too (E8).
    pub async fn connect_any_owner(url: &str) -> anyhow::Result<Self> {
        let mut client = Self::lazy(url).context("set up the daemon client")?;
        if let Some(inner) = Arc::get_mut(&mut client.inner) {
            inner.any_owner = true;
        }
        client
            .conn()
            .await
            .with_context(|| format!("connect to the daemon at {url}"))?;
        Ok(client)
    }

    /// Connect to the daemon at `url` (`ws://127.0.0.1:7777`,
    /// `unix:/run/icanhaz.sock`) now, so a daemon that is not there is an
    /// error here (the command line's use).
    pub async fn connect(url: &str) -> anyhow::Result<Self> {
        let client = Self::lazy(url).context("set up the daemon client")?;
        client
            .conn()
            .await
            .with_context(|| format!("connect to the daemon at {url}"))?;
        Ok(client)
    }

    /// Open a socket now if there is none (running the session's handshake
    /// on it), so a daemon that is not there, or not the pinned one, is an
    /// error here rather than at the first call.
    pub async fn establish(&self) -> anyhow::Result<()> {
        self.conn()
            .await
            .with_context(|| format!("connect to the daemon at {}", self.inner.url))?;
        Ok(())
    }

    /// The open socket's connection as the handshake names it
    /// ([`crate::session::Channel`]), opening one if there is none: for an
    /// anonymous client that runs a handshake of its own.
    pub async fn channel(&self) -> anyhow::Result<String> {
        Ok(self.conn().await.context("open a socket")?.channel)
    }

    /// The session this client proves on every socket, if any.
    pub fn session(&self) -> Option<&Session> {
        self.inner.session.as_deref()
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
        #[cfg(test)]
        if let Some(checked) = lock(&self.inner.checked).take() {
            let _ = checked.send(());
        }
        let mut slot = self.inner.conn.lock().await;
        // Again, under the lock: `close` sets the flag before it waits for
        // the slot, so a call that passed the check above while `close` ran
        // sees it here, and does not redial an address whose daemon is
        // known gone (host review 2, A2).
        anyhow::ensure!(
            !self.is_closed(),
            "the daemon at {} is gone",
            self.inner.url
        );
        if let Some(conn) = slot.as_ref().filter(|c| c.is_open()) {
            return Ok(conn.clone());
        }
        *slot = None;
        // Boxed, this and the handshake below: every call's future nests
        // them, and unboxed they make each caller's future deep enough to
        // exceed the compiler's layout depth in a large crate.
        let conn = Box::pin(self.open())
            .await
            .context("open a socket to the daemon")?;
        // The session first, on this socket alone, while the slot is still
        // held: no other call can be handed a socket that has not proved who
        // is at the other end and whom it carries.
        // Until it is handed out, the socket dies with this future: a
        // handshake that failed, or a call abandoned at its deadline in the
        // middle of one, leaves no unproved socket running.
        let pending = Unadopted(Some(Arc::clone(&conn.shared)));
        if let Some(session) = &self.inner.session {
            let on_socket = OnSocket {
                conn: conn.clone(),
                inner: Arc::clone(&self.inner),
            };
            let established: Pin<
                Box<dyn std::future::Future<Output = anyhow::Result<()>> + Send + '_>,
            > = Box::pin(session.establish(&on_socket, &conn.channel));
            if let Err(err) = established.await {
                return Err(err.context(format!(
                    "establish `{}`'s session with the daemon at {}",
                    session.name(),
                    self.inner.url
                )));
            }
        }
        pending.adopt();
        *slot = Some(conn.clone());
        Ok(conn)
    }

    async fn open(&self) -> anyhow::Result<Conn> {
        match &self.inner.dial {
            Dial::Tcp(addr) => {
                // Dial the socket ourselves: exactly the address that was
                // checked (no resolution), with TCP_NODELAY (every
                // invocation is a few small frames each way, and with Nagle
                // on, Linux holds each behind the peer's delayed ACK, ~40 ms
                // a call on loopback), and no proxy setting in the
                // environment ever consulted for it.
                let tcp = TcpStream::connect(addr)
                    .await
                    .with_context(|| format!("dial {addr}"))?;
                tcp.set_nodelay(true).context("set TCP_NODELAY")?;
                // The connection as both ends name it, for the handshake.
                let channel = crate::session::Channel::tcp(
                    tcp.local_addr()
                        .context("read the socket's local address")?,
                    tcp.peer_addr().context("read the socket's peer address")?,
                );
                self.inner.opened.fetch_add(1, Ordering::Relaxed);
                self.handshake(tcp, &self.inner.url, channel).await
            }
            #[cfg(unix)]
            Dial::Unix(path) => {
                // The canonical path, as the daemon names its own socket.
                let path = std::fs::canonicalize(path)
                    .with_context(|| format!("find {}", path.display()))?;
                let unix = tokio::net::UnixStream::connect(&path)
                    .await
                    .with_context(|| format!("dial {}", path.display()))?;
                // Whose socket this is, from the connected socket's peer
                // credentials (not the path's owner: that would race a
                // swap), before anything is sent on it: a socket another
                // account serves (a squatter in a directory it could
                // write) gets nothing, unless the caller named it.
                if !self.inner.any_owner {
                    let peer = unix
                        .peer_cred()
                        .context("read the socket's peer credentials")?
                        .uid();
                    let own = own_uid().context("read this process's uid")?;
                    anyhow::ensure!(
                        peer == own,
                        "{} is served by uid {peer}, not this user (uid {own}): \
                         name it explicitly to connect anyway",
                        path.display()
                    );
                }
                self.inner.opened.fetch_add(1, Ordering::Relaxed);
                let channel = crate::session::Channel::unix(&path);
                self.handshake(unix, UNIX_HANDSHAKE_URI, channel).await
            }
            // `dial_of` refuses a `unix:` address where there are none.
            #[cfg(not(unix))]
            Dial::Unix(path) => {
                anyhow::bail!("cannot dial {}: no Unix sockets here", path.display())
            }
        }
    }

    /// The WebSocket handshake over a dialled stream, then the socket's tasks.
    async fn handshake<S>(&self, stream: S, uri: &str, channel: String) -> anyhow::Result<Conn>
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let url = &self.inner.url;
        let mut builder = ClientBuilder::new()
            .uri(uri)
            .with_context(|| format!("parse the daemon url `{url}`"))?;
        if let Some(origin) = &self.inner.origin {
            builder = builder
                .add_header(
                    http::header::ORIGIN,
                    http::HeaderValue::from_str(origin).context("read the origin as a header")?,
                )
                .context("add the origin header")?;
        }
        let (ws, _response) = builder
            .connect_on(stream)
            .await
            .with_context(|| format!("open the WebSocket to {url}"))?;
        Ok(self.spawn_socket(ws, channel))
    }

    /// Start a socket's writer, reader and keepalive.
    fn spawn_socket<S>(&self, ws: WebSocketStream<S>, channel: String) -> Conn
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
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
        Conn {
            out,
            shared,
            channel,
        }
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
        invoke_on(&conn, &self.inner, instance, func, params, paths).await
    }
}

/// One invocation on `conn`: an id, a routing entry, the frame codec.
async fn invoke_on<P>(
    conn: &Conn,
    inner: &Inner,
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
    let id = inner.next_id.fetch_add(1, Ordering::Relaxed);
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

/// The socket being established, as an [`Invoke`] for the session's
/// handshake alone: its calls go on this socket, never through the slot
/// (which the handshake holds) and never on a socket it has not checked.
struct OnSocket {
    conn: Conn,
    inner: Arc<Inner>,
}

impl Invoke for OnSocket {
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
        invoke_on(&self.conn, &self.inner, instance, func, params, paths).await
    }
}

#[cfg(test)]
mod authority_tests {
    use super::{authority_of, dial_of, Dial};

    #[test]
    fn a_unix_address_names_a_socket() {
        let (dial, uri) = dial_of("unix:/run/icanhaz/icanhazd.sock").expect("valid");
        if cfg!(unix) {
            assert_eq!(
                dial,
                Dial::Unix(std::path::PathBuf::from("/run/icanhaz/icanhazd.sock"))
            );
            assert_eq!(uri, "ws://localhost/");
        }
        assert!(dial_of("unix:").is_err());
        // Re-review D2: an IP literal or nothing; a name could resolve to
        // an address someone else holds.
        for named in ["ws://localhost:7777", "ws://tray.example:7777"] {
            assert!(crate::MuxClient::lazy(named).is_err(), "{named}");
        }
        // One address, one spelling.
        for (spelled, normal) in [
            ("ws://127.0.0.1:7777", "ws://127.0.0.1:7777"),
            ("ws://127.0.0.1:7777/", "ws://127.0.0.1:7777"),
            ("ws://127.0.0.1:7777/x?y", "ws://127.0.0.1:7777"),
            ("ws://127.0.0.1", "ws://127.0.0.1:80"),
            ("ws://[0:0::1]:7777", "ws://[::1]:7777"),
            ("unix:/run/x.sock", "unix:/run/x.sock"),
        ] {
            assert_eq!(super::normalized_address(spelled).expect("valid"), normal);
        }
        for (url, loopback) in [
            ("unix:/run/x.sock", true),
            ("ws://127.0.0.1:7777", true),
            ("ws://127.8.0.1:7777/x", true),
            ("ws://[::1]:7777", true),
            ("ws://192.168.1.2:7777", false),
            ("ws://[2001:db8::1]:7777", false),
        ] {
            assert_eq!(super::is_loopback(url).expect("valid"), loopback, "{url}");
        }
        // A name is no address at all (re-review D7: `localhost` used to be
        // taken as loopback here).
        assert!(super::is_loopback("ws://localhost:7777").is_err());
        assert_eq!(
            dial_of("ws://127.0.0.1:9").expect("valid").0,
            Dial::Tcp("127.0.0.1:9".parse().expect("an address"))
        );
    }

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

/// Host review 2, A2: the race between a call and [`MuxClient::close`]. As
/// found, `conn()` checked `closed` before it took the slot lock; a call
/// that passed the check, then waited on the lock while the watcher closed
/// the client (the child had exited, its address free for anyone), went on
/// to dial. The ordering is forced, not timed: the test holds the slot,
/// waits until the call has passed the first check, closes, then lets go.
#[cfg(test)]
mod close_race_tests {
    use super::*;

    #[tokio::test]
    async fn a_call_that_raced_close_never_dials() {
        // Whoever took the freed address: accepts, never answers.
        let squatter = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = squatter.local_addr().expect("addr");
        let mux = MuxClient::lazy(&format!("ws://{addr}")).expect("url");
        let (passed, passed_rx) = tokio::sync::oneshot::channel();
        *lock(&mux.inner.checked) = Some(passed);
        let slot = mux.inner.conn.lock().await;
        let call = tokio::spawn({
            let mux = mux.clone();
            async move { mux.conn().await.map(|_| ()) }
        });
        passed_rx.await.expect("the call passed the first check");
        // What `close` does before it waits for the slot.
        mux.inner.closed.store(true, Ordering::Release);
        drop(slot);
        let res = tokio::time::timeout(Duration::from_secs(10), call)
            .await
            .expect("the call ends (it would hang on the squatter)")
            .expect("the call's task");
        assert!(res.is_err(), "the closed client refused the call");
        assert_eq!(mux.sockets_opened(), 0, "and dialled nothing");
    }
}

/// This process's effective uid, as the kernel reports it for a socket
/// pair this process holds both ends of (`SO_PEERCRED`): no `libc`, no
/// `unsafe`, and the same call the daemon's and the client's checks make.
#[cfg(unix)]
pub fn own_uid() -> std::io::Result<u32> {
    static UID: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    if let Some(uid) = UID.get() {
        return Ok(*uid);
    }
    let (ours, _theirs) = std::os::unix::net::UnixStream::pair()?;
    ours.set_nonblocking(true)?;
    let uid = tokio::net::UnixStream::from_std(ours)?.peer_cred()?.uid();
    Ok(*UID.get_or_init(|| uid))
}
