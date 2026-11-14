// SPDX-License-Identifier: AGPL-3.0-only
//! The peer path: wRPC over iroh. The daemon's endpoint id *is* the broker's
//! identity, and the QUIC handshake proves the caller's, which every
//! invocation carries as its context.

use std::sync::Arc;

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
        reset: None,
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
    while let Some(incoming) = endpoint.accept().await {
        let Ok(permit) = Arc::clone(&handshakes).try_acquire_owned() else {
            tracing::debug!("iroh connection refused: {MAX_HANDSHAKES} handshakes in progress");
            incoming.refuse();
            continue;
        };
        let srv = Arc::clone(&srv);
        let handles = Arc::clone(&handles);
        let sessions = sessions.clone();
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
            serve_connection(conn, own, srv, handles, sessions).await;
        });
    }
}

/// Serve one established iroh connection until it ends.
async fn serve_connection(
    conn: iroh::endpoint::Connection,
    own: iroh::EndpointId,
    srv: Arc<wrpc_transport_iroh::Server<crate::ReqCtx>>,
    handles: Arc<Handles>,
    sessions: crate::AppSessions,
) {
    let cx = iroh_ctx(&conn, &own);
    let conn_id = cx.conn;
    tracing::info!(peer = %cx.peer.map(|p| p.to_string()).unwrap_or_default(), "iroh peer connected");
    loop {
        match conn.accept_bi().await {
            Ok((tx, rx)) => {
                let mut cx = cx.clone();
                cx.app = conn_id.and_then(|id| sessions.app_of(id));
                if let Err(err) = srv.accept(cx, tx, rx).await {
                    tracing::warn!(?err, "failed to accept an iroh invocation stream");
                }
            }
            Err(err) => {
                tracing::debug!(?err, "iroh connection ended");
                break;
            }
        }
    }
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
