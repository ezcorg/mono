// SPDX-License-Identifier: AGPL-3.0-only
//! The peer path: wRPC over iroh. The daemon's endpoint id *is* the broker's
//! identity, and the QUIC handshake proves the caller's, which every
//! invocation carries as its context.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use anyhow::Context as _;

use crate::broker::{drive_broker, BrokerProvider};
use crate::component_serve::Handles;

/// The ALPN icanhaz serves wRPC under on iroh: the one the client dials.
pub const IROH_ALPN: &[u8] = icanhaz_client::remote::ALPN;

/// The context an iroh connection proves: the remote endpoint id the QUIC
/// handshake authenticated, as the caller's peer key, and the connection as
/// the application handshake names it (`iroh:<peer>><this endpoint>`, both
/// node ids QUIC proved), so a remote application can bind a session on it.
/// No origin: a peer is not a browser page. No application: that is read
/// per stream, once `prove` bound the connection (see [`accept_iroh`]).
pub fn iroh_ctx(conn: &iroh::endpoint::Connection, own: &iroh::EndpointId) -> crate::ReqCtx {
    let peer = ezcap::PublicKey::from_bytes(*conn.remote_id().as_bytes());
    let own = ezcap::PublicKey::from_bytes(*own.as_bytes());
    crate::ReqCtx {
        channel: Some(icanhaz_client::session::Channel::iroh(&peer, &own)),
        origin: None,
        peer: Some(peer),
        conn: Some(crate::next_connection()),
        app: None,
        // An iroh connection may be direct or relayed, and its address says
        // nothing reliable about the machine: a peer is never the local
        // operator. (It always carries a peer key, so it is never the
        // anonymous principal either.)
        remote: true,
        operator: false,
        // Set per stream by `serve_connection`.
        reset: None,
    }
}

// ==============================================================================
// Bounds (host review of the iroh stream, item 3)
// ==============================================================================
//
// The mux has its bounds (streams per socket, a header deadline, a reset per
// stream); the iroh path had QUIC's defaults: 100 bidirectional and 100
// unidirectional streams per connection, a 1.25 MB window per stream and no
// connection-wide one, no limit on connections, no deadline on an
// invocation's header, and no reset. These are its figures now.

/// The most connections at once, from everyone.
pub const MAX_CONNECTIONS: usize = 256;

/// The most connections one peer (one node id) may hold at once.
pub const MAX_CONNECTIONS_PER_PEER: usize = 4;

/// Streams a connection may have open at once before its session binds:
/// enough for a peer's calls and the handshake, not for a flood.
pub const STREAMS_BEFORE_SESSION: u32 = 8;

/// Streams a connection may have open at once once an application's
/// session is bound on it (the mirror's long-poll, settings, consent,
/// inference and annotate side by side).
pub const STREAMS_IN_SESSION: u32 = 64;

/// What one stream may have in flight towards the daemon (QUIC's window;
/// a call's parameters may be larger, they just arrive in turns).
pub const STREAM_WINDOW: u32 = 1 << 20;

/// What one connection may have in flight towards the daemon, all streams
/// together.
pub const CONNECTION_WINDOW: u32 = 8 << 20;

/// A connection silent this long is closed.
pub const IDLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// The daemon's iroh endpoint: its node key is the broker's identity, its
/// connections bounded as above, its address `bind` when given
/// (`ICANHAZ_IROH_BIND`), no relays, no address lookup and no port mapper
/// ([`icanhaz_client::remote::endpoint_builder`]).
pub async fn bind_endpoint(
    key: &ezcap::Keypair,
    bind: Option<std::net::SocketAddr>,
) -> anyhow::Result<iroh::Endpoint> {
    use iroh::endpoint::{QuicTransportConfig, VarInt};
    let transport = QuicTransportConfig::builder()
        .max_concurrent_bidi_streams(VarInt::from_u32(STREAMS_BEFORE_SESSION))
        .max_concurrent_uni_streams(VarInt::from_u32(0))
        .stream_receive_window(VarInt::from_u32(STREAM_WINDOW))
        .receive_window(VarInt::from_u32(CONNECTION_WINDOW))
        .max_idle_timeout(Some(
            IDLE_TIMEOUT
                .try_into()
                .map_err(|e| anyhow::anyhow!("{e:?}"))
                .context("express the idle timeout")?,
        ))
        .build();
    // No relays, no address lookup, no port mapper (the client's builder;
    // host review of the iroh stream, item 4).
    icanhaz_client::remote::endpoint_builder(key, bind)
        .context("configure the iroh endpoint")?
        .alpns(vec![IROH_ALPN.to_vec()])
        .transport_config(transport)
        .bind()
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))
        .context("bind the iroh endpoint")
}

/// At most one log line a second for `slot`'s kind of event: a peer that
/// opens connections or bad streams in a loop cannot fill the log.
fn now_and_then(slot: &AtomicU64) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();
    slot.swap(now, Ordering::Relaxed) != now
}

static CONNECTED_LOG: AtomicU64 = AtomicU64::new(0);
static REFUSED_LOG: AtomicU64 = AtomicU64::new(0);
static STREAM_LOG: AtomicU64 = AtomicU64::new(0);

/// The live connections, in total and per peer.
#[derive(Default)]
struct Connections {
    total: usize,
    by_peer: std::collections::HashMap<ezcap::PublicKey, usize>,
}

/// A connection's place in [`Connections`], given back when it ends.
struct Admitted {
    table: Arc<std::sync::Mutex<Connections>>,
    peer: ezcap::PublicKey,
}

impl Admitted {
    fn new(table: &Arc<std::sync::Mutex<Connections>>, peer: ezcap::PublicKey) -> Option<Self> {
        let mut t = table.lock().unwrap_or_else(|e| e.into_inner());
        let mine = t.by_peer.get(&peer).copied().unwrap_or_default();
        if t.total >= MAX_CONNECTIONS || mine >= MAX_CONNECTIONS_PER_PEER {
            return None;
        }
        t.total += 1;
        t.by_peer.insert(peer, mine + 1);
        Some(Self {
            table: Arc::clone(table),
            peer,
        })
    }
}

impl Drop for Admitted {
    fn drop(&mut self) {
        let mut t = self.table.lock().unwrap_or_else(|e| e.into_inner());
        t.total = t.total.saturating_sub(1);
        if let Some(n) = t.by_peer.get_mut(&self.peer) {
            *n -= 1;
            if *n == 0 {
                t.by_peer.remove(&self.peer);
            }
        }
    }
}

/// The most QUIC handshakes in progress at once. Past it a new connection
/// attempt is refused at once (the peer may try again), rather than queued
/// behind hosts that may never finish.
pub const MAX_HANDSHAKES: usize = 64;

/// How long a QUIC handshake may take. A host that starts one and goes
/// silent is dropped after this, instead of holding its slot for the
/// connection's idle timeout.
pub const HANDSHAKE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(5);

/// Accept iroh connections on `endpoint` and serve every wRPC stream on them
/// against `srv`, each invocation carrying [`iroh_ctx`] and, once `prove`
/// bound the connection in `sessions`, the application it proved (read per
/// stream, as the WebSocket mux reads it per invocation). When a connection
/// ends, its session and the handles served on it are released. Runs until
/// the endpoint closes.
///
/// Every handshake runs in a task of its own, under [`HANDSHAKE_DEADLINE`],
/// at most [`MAX_HANDSHAKES`] at once (host review of the iroh stream,
/// item 1: the loop awaited each handshake itself, so one host that sent a
/// ClientHello and went silent held every later connection for 30 s).
/// Connections are bounded in total and per peer (item 3).
pub async fn accept_iroh<C>(
    endpoint: iroh::Endpoint,
    srv: Arc<wrpc_transport_iroh::Server<crate::ReqCtx>>,
    handles: Arc<Handles>,
    sessions: crate::AppSessions,
) where
    C: Send,
{
    let own = endpoint.id();
    let handshakes = Arc::new(tokio::sync::Semaphore::new(MAX_HANDSHAKES));
    let connections = Arc::new(std::sync::Mutex::new(Connections::default()));
    while let Some(incoming) = endpoint.accept().await {
        let Ok(permit) = Arc::clone(&handshakes).try_acquire_owned() else {
            if now_and_then(&REFUSED_LOG) {
                tracing::info!("iroh connection refused: {MAX_HANDSHAKES} handshakes in progress");
            }
            incoming.refuse();
            continue;
        };
        let srv = Arc::clone(&srv);
        let handles = Arc::clone(&handles);
        let sessions = sessions.clone();
        let connections = Arc::clone(&connections);
        tokio::spawn(async move {
            let conn = match tokio::time::timeout(HANDSHAKE_DEADLINE, incoming).await {
                Ok(Ok(conn)) => conn,
                Ok(Err(err)) => {
                    tracing::debug!(?err, "iroh connection failed to establish");
                    return;
                }
                Err(_) => {
                    tracing::debug!("iroh handshake not finished within {HANDSHAKE_DEADLINE:?}");
                    return;
                }
            };
            drop(permit);
            let peer = ezcap::PublicKey::from_bytes(*conn.remote_id().as_bytes());
            let Some(admitted) = Admitted::new(&connections, peer) else {
                if now_and_then(&REFUSED_LOG) {
                    tracing::info!(%peer, "iroh connection closed: too many connections ({MAX_CONNECTIONS} in all, {MAX_CONNECTIONS_PER_PEER} per peer)");
                }
                conn.close(1u32.into(), b"too many connections");
                return;
            };
            serve_connection(conn, own, srv, handles, sessions).await;
            drop(admitted);
        });
    }
}

/// Serve one established iroh connection until it ends. Each stream is
/// handed to the server in a task of its own, its header read under the
/// parameters' deadline, with a reset token that fires when the caller
/// stops the stream or the connection goes, so an abandoned call's handler
/// is dropped. Once the connection's session binds, it may open more
/// streams at once.
async fn serve_connection(
    conn: iroh::endpoint::Connection,
    own: iroh::EndpointId,
    srv: Arc<wrpc_transport_iroh::Server<crate::ReqCtx>>,
    handles: Arc<Handles>,
    sessions: crate::AppSessions,
) {
    let cx = iroh_ctx(&conn, &own);
    let conn_id = cx.conn;
    if now_and_then(&CONNECTED_LOG) {
        tracing::info!(peer = %cx.peer.map(|p| p.to_string()).unwrap_or_default(), "iroh peer connected");
    }
    let gone = tokio_util::sync::CancellationToken::new();
    let mut widened = false;
    loop {
        match conn.accept_bi().await {
            Ok((tx, rx)) => {
                let mut cx = cx.clone();
                cx.app = conn_id.and_then(|id| sessions.app_of(id));
                if cx.app.is_some() && !widened {
                    conn.set_max_concurrent_bi_streams(STREAMS_IN_SESSION.into());
                    widened = true;
                }
                let reset = gone.child_token();
                cx.reset = Some(reset.clone());
                let stopped = tx.stopped();
                tokio::spawn({
                    let reset = reset.clone();
                    async move {
                        tokio::select! {
                            // Read to completion (`None`): the call ended
                            // as it should. Stopped by the caller, or the
                            // connection lost: abandoned.
                            r = stopped => if !matches!(r, Ok(None)) { reset.cancel() },
                            () = reset.cancelled() => {}
                        }
                    }
                });
                let srv = Arc::clone(&srv);
                tokio::spawn(async move {
                    match tokio::time::timeout(
                        wrpc_transport::serve::PARAMS_DEADLINE,
                        srv.accept(cx, tx, rx),
                    )
                    .await
                    {
                        Ok(Ok(())) => {}
                        Ok(Err(err)) => {
                            if now_and_then(&STREAM_LOG) {
                                tracing::info!(?err, "an iroh invocation stream was refused");
                            }
                            reset.cancel();
                        }
                        Err(_) => {
                            if now_and_then(&STREAM_LOG) {
                                tracing::info!("an iroh invocation sent no header in time");
                            }
                            reset.cancel();
                        }
                    }
                });
            }
            Err(err) => {
                tracing::debug!(?err, "iroh connection ended");
                break;
            }
        }
    }
    gone.cancel();
    if let Some(id) = conn_id {
        // The connection is gone: so is the application it was bound to,
        // its pending `hello`, and its handles.
        sessions.forget(id);
        handles.forget_connection(id).await;
    }
}

/// Serve the broker alone over iroh (tests; the daemon uses [`crate::serve`]).
/// The broker serves no handles, so a registry of its own suffices.
pub async fn serve_iroh(endpoint: iroh::Endpoint, provider: BrokerProvider) -> anyhow::Result<()> {
    let srv = Arc::new(wrpc_transport_iroh::Server::<crate::ReqCtx>::new());
    let accept = tokio::spawn(accept_iroh::<()>(
        endpoint,
        Arc::clone(&srv),
        Handles::new(),
        crate::AppSessions::new(),
    ));
    let res = drive_broker(srv.as_ref(), provider).await;
    accept.abort();
    res
}
