// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon's serving layer: one wRPC `Server` per transport (WebSocket,
//! WebTransport, iroh), serving everything on it. wRPC routes by the instance
//! name in each invocation header, so one port covers the control plane (the
//! broker, configuration and the component store, served by the daemon's own
//! handlers) and every capability (the shipped components and the store's
//! novel components, served through `component_serve`), with one
//! resource-drop op beside them. They share one grant store and one handle
//! registry, so a grant minted by `broker.request` is the one a capability's
//! `open` checks, whichever transport either arrived on.

use core::net::SocketAddr;
use std::sync::Arc;

use anyhow::Context as _;
use futures::stream::select_all;
use futures::StreamExt as _;
use tokio::net::TcpListener;
use tokio::select;
use tokio::task::JoinSet;

use std::path::PathBuf;

use crate::broker::{bindings as broker, BrokerProvider, GrantStore};
use crate::component_serve::{
    component_router, serve_capability, serve_interface, serve_resource_drop, ChainSource, Handles,
    Router,
};
use crate::components::{bindings as components, ComponentsProvider};
use crate::{AppSessions, AsOrigin, ReqCtx};
use icanhaz_broker::applications::{bindings as applications, Applications};
use icanhaz_broker::configuration_serve::{bindings as configuration, ConfigurationProvider};

use core::pin::Pin;
use core::task::{Context, Poll};
use std::collections::{HashMap, HashSet};
use std::io;

use bytes::Bytes;
use futures::SinkExt as _;
use tokio::io::{AsyncWrite, ReadHalf, WriteHalf};
use tokio::sync::{mpsc, oneshot};
use tokio_stream::wrappers::UnboundedReceiverStream;
use tokio_util::io::StreamReader;
use tokio_util::task::AbortOnDropHandle;
use wrpc_websockets::tokio_websockets::{Message, WebSocketStream};

/// The shipped capability components the daemon serves over wRPC, each
/// through a router over the raw host layer: the filesystem, process,
/// terminal, watch, workspace and inference, gated by the shared `grants`.
#[derive(Clone)]
pub struct CapabilitiesServe {
    /// The shipped capability components, by name, and where their bytes are.
    pub components: Vec<(String, PathBuf)>,
    pub grants: Arc<std::sync::Mutex<GrantStore>>,
    /// Composes the chain a grant names in front of the shipped component
    /// providing its interface (see `components::capability_chain`).
    pub chains: Option<ChainSource>,
    /// The raw host layer the components import.
    pub raw: Arc<crate::raw::Raw>,
    /// The daemon's handle registry, shared with the store components' routers.
    pub handles: Arc<Handles>,
}

/// The novel interfaces store components provide, served through routers
/// shared by every transport: one [`Router`] per interface, created when the
/// first transport serves it, chains keyed by the grants' `via`.
#[derive(Clone)]
pub struct ComponentsServe {
    pub components: Arc<crate::components::ComponentStore>,
    pub grants: Arc<std::sync::Mutex<GrantStore>>,
    pub routers:
        Arc<std::sync::Mutex<HashMap<String, Arc<Router<wrpc_transport::tcp::Client<String>>>>>>,
    /// One per transport serving: called with every component added after
    /// the transport came up, so its new interfaces are served there too.
    sinks: Arc<std::sync::Mutex<Vec<crate::components::AfterAdd>>>,
    /// The raw host layer the shipped components a novel component composes with import.
    raw: Arc<crate::raw::Raw>,
    /// The daemon's handle registry.
    handles: Arc<Handles>,
}

impl ComponentsServe {
    pub fn new(
        components: Arc<crate::components::ComponentStore>,
        grants: Arc<std::sync::Mutex<GrantStore>>,
        raw: Arc<crate::raw::Raw>,
        handles: Arc<Handles>,
    ) -> Self {
        Self {
            components,
            grants,
            routers: Arc::new(std::sync::Mutex::new(HashMap::new())),
            sinks: Arc::new(std::sync::Mutex::new(Vec::new())),
            raw,
            handles,
        }
    }

    /// A component landed: give its novel interfaces their admission
    /// environments, then serve them on every transport, and only then return,
    /// so the `add` that brought it replies once the component is usable.
    pub async fn added(&self, info: crate::components::ComponentInfo) {
        register_component_envs_for(&self.components, &self.grants, &info);
        let sinks: Vec<crate::components::AfterAdd> =
            self.sinks.lock().unwrap_or_else(|e| e.into_inner()).clone();
        for sink in sinks {
            sink(info.clone()).await;
        }
    }

    fn add_sink(&self, sink: crate::components::AfterAdd) {
        self.sinks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(sink);
    }

    /// The router for `interface`, created on first use. Its chains have no
    /// preopens; a component sees files only through the descriptor the
    /// shipped filesystem capability composed in front of it yields for the
    /// grant delegated to it.
    fn router_for(
        &self,
        interface: &str,
    ) -> anyhow::Result<Arc<Router<wrpc_transport::tcp::Client<String>>>> {
        let mut routers = self.routers.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(r) = routers.get(interface) {
            return Ok(Arc::clone(r));
        }
        let router = component_router(
            interface,
            Arc::clone(&self.components),
            wrpc_transport::tcp::Client::from("127.0.0.1:1".to_string()),
            (),
            Arc::clone(&self.grants),
            Arc::clone(&self.raw),
            Arc::clone(&self.handles),
        )?;
        routers.insert(interface.to_string(), Arc::clone(&router));
        Ok(router)
    }

    /// Serve every novel interface `info` exports on `srv` that `served` does
    /// not yet list, and remember them there.
    async fn serve_new<S>(
        &self,
        srv: &S,
        info: &crate::components::ComponentInfo,
        served: &mut HashSet<String>,
        handlers: &mut tokio::task::JoinSet<()>,
    ) -> anyhow::Result<()>
    where
        S: wrpc_transport::Serve,
        S::Context: AsOrigin,
    {
        for iface in &info.exports {
            if crate::components::is_native_interface(iface) || served.contains(iface) {
                continue;
            }
            let router = self.router_for(iface)?;
            let bytes = self
                .components
                .get(&info.hash)
                .with_context(|| format!("read component {}", info.hash))?;
            let engine = router.engine().clone();
            let component = tokio::task::spawn_blocking(move || {
                wasmtime::component::Component::new(&engine, &bytes)
            })
            .await
            .context("compile component")?
            .map_err(anyhow::Error::from)?;
            let mut set = serve_interface(srv, &router, &component.component_type(), iface).await?;
            while let Some(task) = set.try_join_next() {
                let _ = task;
            }
            // Move the serving tasks onto the caller's set.
            handlers.spawn(async move {
                let mut set = set;
                while set.join_next().await.is_some() {}
            });
            served.insert(iface.clone());
            tracing::info!(interface = %iface, hash = %info.hash, "novel capability served from the store");
        }
        Ok(())
    }
}

/// Give every novel interface `info` exports an admission environment built
/// from the component's own WIT, so scopes over it type-check and admit like
/// a native kind's.
pub fn register_component_envs_for(
    components: &crate::components::ComponentStore,
    grants: &Arc<std::sync::Mutex<GrantStore>>,
    info: &crate::components::ComponentInfo,
) {
    for iface in &info.exports {
        if crate::components::is_native_interface(iface) {
            continue;
        }
        let env = match components
            .get(&info.hash)
            .and_then(|bytes| crate::components::env_for(&bytes, iface))
        {
            Ok(env) => env,
            Err(e) => {
                tracing::warn!(error = %e, interface = %iface, "no admission environment for a store interface");
                continue;
            }
        };
        if let Err(e) = grants.lock().unwrap().add_environment(iface, env) {
            tracing::warn!(error = %e, interface = %iface, "admission environment rejected");
        }
    }
}

/// Register every capability on a shared server and drive them until idle.
/// `registered` fires once every handler is in place: a transport accepts
/// nothing before it, so an invocation that arrives at start waits rather
/// than finding no handler for its function.
async fn drive<C, S>(
    srv: Arc<S>,
    broker_p: BrokerProvider,
    apps_p: Applications,
    cfg_p: ConfigurationProvider,
    cmp_p: ComponentsProvider,
    capabilities: CapabilitiesServe,
    components: ComponentsServe,
    registered: oneshot::Sender<()>,
) -> anyhow::Result<()>
where
    C: AsOrigin + Send + Sync + 'static,
    S: wrpc_transport::Serve<Context = C> + Send + Sync + 'static,
{
    let srv_ref: &S = srv.as_ref();
    // The control plane: the daemon's own handlers.
    let broker_invs = broker::serve(srv_ref, broker_p)
        .await
        .context("failed to serve broker")?;
    // Native applications (witmproxy) register, prove a key per connection
    // and hold their grants here, on every transport: the handshake refuses
    // a page or a peer itself, so it needs no transport of its own.
    let app_invs = applications::serve(srv_ref, apps_p)
        .await
        .context("failed to serve applications")?;
    let cfg_invs = configuration::serve(srv_ref, cfg_p)
        .await
        .context("failed to serve configuration")?;
    let cmp_invs = components::serve(srv_ref, cmp_p)
        .await
        .context("failed to serve components")?;
    // Every capability is a shipped component served through a router: the
    // filesystem and the process, terminal, watch, workspace and inference
    // components alike, each over the raw host layer, each with its chains
    // composed in front of it. No store has preopens: the filesystem's root
    // comes from the raw `jail.open(grant)`. The placeholder client is never
    // invoked (no polyfill).
    // Every served handle, from any capability or store component, is
    // released through one drop service per server.
    let mut _capability_handlers = Vec::new();
    let mut drop_handlers = JoinSet::new();
    serve_resource_drop(
        srv_ref,
        Arc::clone(&capabilities.handles),
        &mut drop_handlers,
    )
    .await
    .context("failed to serve the resource-drop op")?;
    _capability_handlers.push(drop_handlers);
    for (name, path) in &capabilities.components {
        let bytes = std::fs::read(path).with_context(|| {
            format!(
                "read the {name} capability component {} (build the wasm guests first: \
                     src/apps/icanhaz/scripts/build-wasm.sh)",
                path.display()
            )
        })?;
        let handlers = serve_capability(
            srv_ref,
            &bytes,
            wrpc_transport::tcp::Client::from("127.0.0.1:1".to_string()),
            (),
            Arc::clone(&capabilities.grants),
            capabilities.chains.clone(),
            Arc::clone(&capabilities.raw),
            Arc::clone(&capabilities.handles),
        )
        .await
        .with_context(|| format!("failed to serve the {name} capability"))?;
        _capability_handlers.push(handlers);
    }
    // Novel interfaces the store provides: every one present now, and every
    // one a component adds later, served on this transport through the
    // shared routers.
    let mut served: HashSet<String> = HashSet::new();
    let mut _component_handlers = tokio::task::JoinSet::new();
    for info in components.components.list().await {
        if let Err(e) = components
            .serve_new(srv_ref, &info, &mut served, &mut _component_handlers)
            .await
        {
            tracing::warn!(error = %e, hash = %info.hash, "store component not served");
        }
    }
    // Components added from now on are served here before their `add` replies.
    let sink_state = Arc::new(tokio::sync::Mutex::new((served, _component_handlers)));
    components.add_sink({
        let srv = Arc::clone(&srv);
        let components = components.clone();
        Arc::new(move |info: crate::components::ComponentInfo| {
            let srv = Arc::clone(&srv);
            let components = components.clone();
            let state = Arc::clone(&sink_state);
            Box::pin(async move {
                let mut state = state.lock().await;
                let (served, handlers) = &mut *state;
                if let Err(e) = components
                    .serve_new(srv.as_ref(), &info, served, handlers)
                    .await
                {
                    tracing::warn!(error = %e, hash = %info.hash, "store component not served");
                }
            })
        })
    });
    let _ = registered.send(());
    let mut broker_i = select_all(
        broker_invs
            .into_iter()
            .map(|(i, n, s)| s.map(move |r| (i, n, r))),
    );
    let mut app_i = select_all(
        app_invs
            .into_iter()
            .map(|(i, n, s)| s.map(move |r| (i, n, r))),
    );
    let mut cfg_i = select_all(
        cfg_invs
            .into_iter()
            .map(|(i, n, s)| s.map(move |r| (i, n, r))),
    );
    let mut cmp_i = select_all(
        cmp_invs
            .into_iter()
            .map(|(i, n, s)| s.map(move |r| (i, n, r))),
    );
    let mut tasks = JoinSet::new();
    loop {
        select! {
            Some((i, n, r)) = broker_i.next() => match r {
                Ok(fut) => { tasks.spawn(async move { let _ = fut.await; }); }
                Err(err) => tracing::warn!(?err, instance = i, name = n, "broker invocation"),
            },
            Some((i, n, r)) = app_i.next() => match r {
                Ok(fut) => { tasks.spawn(async move { let _ = fut.await; }); }
                Err(err) => tracing::warn!(?err, instance = i, name = n, "applications invocation"),
            },
            Some((i, n, r)) = cfg_i.next() => match r {
                Ok(fut) => { tasks.spawn(async move { let _ = fut.await; }); }
                Err(err) => tracing::warn!(?err, instance = i, name = n, "configuration invocation"),
            },
            Some((i, n, r)) = cmp_i.next() => match r {
                Ok(fut) => { tasks.spawn(async move { let _ = fut.await; }); }
                Err(err) => tracing::warn!(?err, instance = i, name = n, "components invocation"),
            },
            Some(_) = tasks.join_next() => {}
            else => break,
        }
    }
    Ok(())
}

// ---- WebSocket stream-mux --------------------------------------------------
//
// One WebSocket carries EVERY invocation, each as an id-tagged virtual byte-stream — mirroring
// how the WebTransport server accepts many bidi streams over one QUIC session (below). This
// replaces the old one-socket-per-invocation model whose per-call handshake dominated fs latency
// (worse on Firefox). Wire framing per WS BINARY message: `[stream_id u32 LE][kind u8][payload]`,
// kind 0 = data, 1 = end (that direction's EOF). The demux loop hands each new id a fresh virtual
// `(tx, rx)` and spawns `srv.accept` on it, exactly as the per-connection path used to.
const MUX_DATA: u8 = 0;
const MUX_END: u8 = 1;

/// Virtual per-invocation read half: DATA frames for its id feed the channel; the client's END
/// drops the sender, which the reader sees as EOF (the wRPC end-of-input signal).
type MuxRx = StreamReader<UnboundedReceiverStream<io::Result<Bytes>>, Bytes>;

/// Virtual per-invocation write half: every `poll_write` becomes an `[id][DATA]` frame on the
/// shared socket; `poll_shutdown` (or drop) emits `[id][END]`, the server's end-of-output signal.
struct MuxTx {
    id: u32,
    sink: mpsc::UnboundedSender<Message>,
    ended: bool,
    /// Held while the invocation lives: the socket counts its streams by
    /// the clones of this token (see [`MAX_STREAMS_PER_SOCKET`]).
    _live: Arc<()>,
}

/// How many invocations one WebSocket may have open at once. Each holds a
/// task and a buffer at the daemon; a frame opening one more closes the
/// socket, so one client cannot grow the daemon (or, embedded, the process
/// it is embedded in) without bound.
pub const MAX_STREAMS_PER_SOCKET: usize = 1024;

/// How many invocations one socket may have refused (a remote anonymous
/// caller's, see `anonymous_may_call`) before it is closed (access round 3,
/// E11): a client doing the handshake needs none, a confused one a few.
pub const MAX_REFUSALS_PER_SOCKET: usize = 16;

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
        let msg = this.frame(MUX_DATA, buf);
        if this.sink.send(msg).is_err() {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "websocket closed",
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
    // A handler that errors out (never shuts down cleanly) still owes the client an EOF.
    fn drop(&mut self) {
        self.end();
    }
}

/// The application a WebSocket's invocations are from: whatever the socket
/// was bound to, and never anything for a socket whose handshake carried an
/// `Origin`. A browser page is never an application, whatever it calls and
/// whatever got bound to its connection.
fn socket_app(origin: Option<&str>, sessions: &AppSessions, conn: u64) -> Option<String> {
    match origin {
        Some(_) => None,
        None => sessions.app_of(conn),
    }
}

#[cfg(test)]
#[test]
fn a_socket_with_an_origin_is_never_an_application() {
    let sessions = AppSessions::new();
    let conn = crate::next_connection();
    assert_eq!(socket_app(None, &sessions, conn), None);
    sessions.bind(conn, "witmproxy".to_string());
    assert_eq!(
        socket_app(None, &sessions, conn).as_deref(),
        Some("witmproxy")
    );
    assert_eq!(
        socket_app(Some("https://evil.example"), &sessions, conn),
        None
    );
}

// ==============================================================================
// Who an anonymous caller is (C5, then access round 3)
// ==============================================================================
//
// An anonymous caller (no origin, no peer key, no application session) is
// one of three, decided at accept (`Locality`): the operator (the daemon's
// Unix socket from its own uid; in-process), a local program (loopback TCP,
// or the socket from another uid: a page's surface), or a remote caller
// (anything else). A remote anonymous caller is refused on every interface;
// the one thing it may do is start the application handshake, so a
// registered application can establish a session over a remote socket and
// be served as itself.

/// Who an anonymous caller is, from what the transport knows (access round
/// 3, the operator's decision, replacing the loopback part of C5):
///
/// - `Operator`: in-process, or the daemon's `0600` Unix socket from a peer
///   whose uid is the daemon's own (`SO_PEERCRED`). Every right the store
///   and the broker give the local user.
/// - `Loopback`: TCP from a loopback address, or the Unix socket from
///   another uid (possible only if the operator loosened its mode). Any
///   account on the machine, anything forwarded into loopback: a page's
///   surface, asking for grants behind consent as "a local program".
/// - `Remote`: TCP from any other address: the application handshake and
///   nothing else.
///
/// Only the daemon's own uid is the operator, not root's too: root can
/// become any user anyway, so admitting it adds nothing for root and one
/// more account for everyone else to reason about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Locality {
    Operator,
    Loopback,
    Remote,
}

/// An accepted Unix-socket peer: the operator when its uid is the
/// daemon's, else a loopback caller (fail closed: unreadable credentials
/// are not the operator).
#[cfg(unix)]
fn unix_peer_locality(stream: &tokio::net::UnixStream) -> Locality {
    match (stream.peer_cred(), icanhaz_client::own_uid()) {
        (Ok(peer), Ok(own)) if peer.uid() == own => Locality::Operator,
        (peer, own) => {
            tracing::info!(
                peer = ?peer.map(|c| c.uid()).ok(),
                own = ?own.ok(),
                "a Unix-socket peer of another uid: served as a local program, not the operator"
            );
            Locality::Loopback
        }
    }
}

/// Whether `channel` (`icanhaz_client::session::Channel`'s text) is a
/// connection from this machine: a Unix socket, or TCP from a loopback
/// address (IPv4-mapped IPv6 included). Anything unreadable is remote.
pub fn channel_is_local(channel: &str) -> bool {
    if channel.starts_with("unix:") {
        return true;
    }
    channel
        .strip_prefix("tcp:")
        .and_then(|rest| rest.split_once('>'))
        .and_then(|(peer, _)| peer.parse::<SocketAddr>().ok())
        .is_some_and(|peer| peer.ip().to_canonical().is_loopback())
}

/// The one decision: may this invocation (`instance#name`) be served to
/// the caller `cx` proves? Everyone but a remote anonymous caller, yes (the
/// handlers decide the rest); that one, only the application handshake.
pub fn anonymous_may_call(cx: &ReqCtx, instance: &str, name: &str) -> bool {
    let anonymous = cx.origin.is_none() && cx.peer.is_none() && cx.app.is_none();
    if !(anonymous && cx.remote) {
        return true;
    }
    instance.starts_with("icanhaz:nocap/applications@") && matches!(name, "hello" | "prove")
}

/// The instance and function a wRPC invocation names, read from its first
/// frame (the header: a version byte `0`, then two length-prefixed names).
/// `None` when the frame does not hold a whole header; the caller then
/// refuses whoever it would have to judge by it.
fn invocation_target(first: &[u8]) -> Option<(String, String)> {
    fn leb128(bytes: &[u8]) -> Option<(usize, &[u8])> {
        let mut value = 0usize;
        for (i, b) in bytes.iter().enumerate().take(5) {
            value |= usize::from(b & 0x7f) << (7 * i);
            if b & 0x80 == 0 {
                return Some((value, bytes.get(i + 1..)?));
            }
        }
        None
    }
    fn name(bytes: &[u8]) -> Option<(String, &[u8])> {
        let (len, rest) = leb128(bytes)?;
        let text = std::str::from_utf8(rest.get(..len)?).ok()?;
        Some((text.to_string(), rest.get(len..)?))
    }
    let rest = first.strip_prefix(&[0u8])?;
    let (instance, rest) = name(rest)?;
    let (func, _) = name(rest)?;
    Some((instance, func))
}

/// Demux one accepted WebSocket into many concurrent wRPC invocations. A single writer task
/// serializes every virtual stream's output back onto the socket; the read loop routes inbound
/// frames to per-id channels, spawning `srv.accept` the first time it sees an id.
async fn serve_ws_mux<S>(
    ws: WebSocketStream<S>,
    srv: Arc<wrpc_transport::Server<ReqCtx, MuxRx, MuxTx>>,
    origin: Option<String>,
    channel: String,
    locality: Locality,
    handles: Arc<Handles>,
    sessions: AppSessions,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut sink, mut stream) = ws.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
    // Queue every frame that is ready, then flush once: with many
    // invocations in flight, a burst of replies is one write, not one each.
    let writer = tokio::spawn(async move {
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
    });

    // One connection id per socket: every invocation multiplexed over it shares
    // it, and the resource handles served to it are bound to it (and released
    // when the socket goes).
    let conn_id = crate::next_connection();
    let conn = Some(conn_id);
    // Every live invocation on this socket holds a clone.
    let live = Arc::new(());
    // id -> the sender feeding that invocation's read half.
    let mut feeders: HashMap<u32, mpsc::UnboundedSender<io::Result<Bytes>>> = HashMap::new();
    // Invocations refused at their first frame (see `anonymous_may_call`):
    // their later frames are dropped, not taken for new invocations.
    let mut refused: HashSet<u32> = HashSet::new();
    let mut refusals = 0usize;
    // Who the socket's peer is, as the accept decided (access round 3).
    let remote = locality == Locality::Remote;
    let operator = locality == Locality::Operator;
    while let Some(msg) = stream.next().await {
        let msg = match msg {
            Ok(m) => m,
            Err(_) => break,
        };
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
        let kind = payload[4];
        let body = payload.slice(5..);
        match kind {
            MUX_DATA => {
                if let Some(feed) = feeders.get(&id) {
                    let _ = feed.send(Ok(body));
                } else if refused.contains(&id) {
                    // The rest of a refused invocation: dropped unread.
                } else {
                    // First frame for this id → a new invocation, unless the
                    // socket already has its fill: then the socket goes.
                    // `live` itself is one of the counted clones.
                    if Arc::strong_count(&live) > MAX_STREAMS_PER_SOCKET {
                        tracing::warn!(
                            conn = conn_id,
                            "WebSocket closed: more than {MAX_STREAMS_PER_SOCKET} streams open"
                        );
                        break;
                    }
                    // Read per invocation: a handshake on the socket may bind
                    // it after the first calls.
                    let cx = ReqCtx {
                        channel: Some(channel.clone()),
                        origin: origin.clone(),
                        peer: None,
                        conn,
                        app: socket_app(origin.as_deref(), &sessions, conn_id),
                        remote,
                        operator,
                    };
                    // A remote anonymous caller gets the handshake and
                    // nothing else (C5): the invocation is ended unanswered,
                    // which its client reads as a failed call.
                    // (Only that caller's invocations are read for their
                    // target: everyone else's go to the server untouched.)
                    let judged = cx.remote && cx.origin.is_none() && cx.app.is_none();
                    let target = judged.then(|| invocation_target(&body)).flatten();
                    let admitted = !judged
                        || target.as_ref().is_some_and(|(instance, name)| {
                            anonymous_may_call(&cx, instance, name)
                        });
                    if !admitted {
                        tracing::info!(
                            conn = conn_id,
                            ?target,
                            "refused: an anonymous caller from another machine"
                        );
                        // E11: each refusal costs an id remembered and a
                        // frame queued; a socket that keeps asking is closed
                        // instead of growing both.
                        // (Counted, not the set's size: a client that ends
                        // each refused id would keep the set small.)
                        refusals += 1;
                        if refusals > MAX_REFUSALS_PER_SOCKET {
                            tracing::warn!(
                                conn = conn_id,
                                "WebSocket closed: more than {MAX_REFUSALS_PER_SOCKET} refused invocations"
                            );
                            break;
                        }
                        refused.insert(id);
                        let mut end = Vec::with_capacity(5);
                        end.extend_from_slice(&id.to_le_bytes());
                        end.push(MUX_END);
                        let _ = out_tx.send(Message::binary(Bytes::from(end)));
                        continue;
                    }
                    // Feed it, then spawn accept.
                    let (feed, feed_rx) = mpsc::unbounded_channel::<io::Result<Bytes>>();
                    let _ = feed.send(Ok(body));
                    feeders.insert(id, feed);
                    let rx: MuxRx = StreamReader::new(UnboundedReceiverStream::new(feed_rx));
                    let tx = MuxTx {
                        id,
                        sink: out_tx.clone(),
                        ended: false,
                        _live: Arc::clone(&live),
                    };
                    let srv = Arc::clone(&srv);
                    tokio::spawn(async move {
                        if let Err(err) = srv.accept(cx, tx, rx).await {
                            tracing::error!(?err, id, "WS mux invocation failed");
                        }
                    });
                }
            }
            MUX_END => {
                // Client half-closed its input: drop the feeder → the read half hits EOF.
                feeders.remove(&id);
                refused.remove(&id);
            }
            _ => {}
        }
    }
    writer.abort();
    // The socket is gone: so is every handle it held, and the application
    // it was bound to (a later socket with a recycled id is nobody).
    sessions.forget(conn_id);
    handles.forget_connection(conn_id).await;
}

/// Who the WebSocket port lets in, and how it names them.
#[derive(Clone, Debug, Default)]
pub struct WsAccess {
    /// Accept handshakes that carry an `Origin` (browser pages). A daemon a
    /// native application embeds or starts serves that application and the
    /// command line, not the web: there, any page the user visits could
    /// otherwise open `ws://127.0.0.1:<port>` and ask for grants, so a
    /// handshake with an `Origin` is closed unanswered.
    pub browsers: bool,
    /// Which application each socket was established as.
    pub sessions: AppSessions,
}

/// Where a WebSocket transport accepts: a TCP port, or a Unix domain socket
/// (the daemon a native application starts for itself: reachable only by
/// who the file system lets open the socket, where a loopback port is open
/// to every local user). The WebSocket handshake and the mux are the same
/// over both.
pub enum WsListener {
    Tcp(TcpListener),
    #[cfg(unix)]
    Unix {
        listener: tokio::net::UnixListener,
        /// Its canonical path: how the handshake names a connection on it.
        path: std::path::PathBuf,
    },
}

impl From<TcpListener> for WsListener {
    fn from(listener: TcpListener) -> Self {
        WsListener::Tcp(listener)
    }
}

impl WsListener {
    /// A Unix domain socket at `path` ([`bind_unix`]).
    #[cfg(unix)]
    pub fn unix(path: &std::path::Path) -> anyhow::Result<Self> {
        let listener = bind_unix(path).context("bind the Unix socket")?;
        let path =
            std::fs::canonicalize(path).with_context(|| format!("find {}", path.display()))?;
        Ok(WsListener::Unix { listener, path })
    }
}

/// Bind a Unix domain socket at `path` that only this user can open: the
/// socket file is `0600` from the moment it appears there, and its
/// directory should be `0700` (the daemon's data directory is). A socket
/// file left by a daemon that died is replaced; one a live daemon still
/// answers on is not.
///
/// Bound inside a fresh `0700` directory beside `path`, made `0600`, then
/// renamed into place (re-review D5): binding at `path` and then changing
/// its mode left a moment in which another account could connect, had the
/// directory let it. A process-wide umask would do the same and race every
/// other thread creating files.
#[cfg(unix)]
pub fn bind_unix(path: &std::path::Path) -> anyhow::Result<tokio::net::UnixListener> {
    use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
    if path.exists() {
        anyhow::ensure!(
            std::os::unix::net::UnixStream::connect(path).is_err(),
            "another daemon is serving on {}",
            path.display()
        );
        std::fs::remove_file(path)
            .with_context(|| format!("remove the stale socket {}", path.display()))?;
    }
    let parent = path
        .parent()
        .with_context(|| format!("{} has no directory", path.display()))?;
    let name = path
        .file_name()
        .with_context(|| format!("{} names no file", path.display()))?;
    // A name nobody else is using; `create` (not `create_all`) fails rather
    // than adopt a directory someone made under it first.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let private = parent.join(format!(
        ".{}.{}.{stamp}",
        name.to_string_lossy(),
        std::process::id()
    ));
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&private)
        .with_context(|| format!("create {}", private.display()))?;
    let inside = private.join(name);
    let bound = (|| {
        let listener = tokio::net::UnixListener::bind(&inside)
            .with_context(|| format!("failed to bind WebSocket on {}", path.display()))?;
        std::fs::set_permissions(&inside, std::fs::Permissions::from_mode(0o600))
            .with_context(|| format!("restrict {} to its owner", inside.display()))?;
        std::fs::rename(&inside, path)
            .with_context(|| format!("move the socket to {}", path.display()))?;
        Ok::<_, anyhow::Error>(listener)
    })();
    let removed = std::fs::remove_dir_all(&private);
    let listener = bound?;
    removed.with_context(|| format!("remove {}", private.display()))?;
    Ok(listener)
}

/// One accepted stream, whichever listener it came from, with the
/// connection as the handshake names it.
enum Accepted {
    Tcp(tokio::net::TcpStream, String),
    #[cfg(unix)]
    Unix(tokio::net::UnixStream, String, Locality),
}

impl WsListener {
    async fn accept(&self) -> io::Result<Accepted> {
        match self {
            WsListener::Tcp(l) => {
                let (stream, peer) = l.accept().await?;
                // Every invocation is a few small frames each way; with
                // Nagle on, Linux holds each behind the peer's delayed ACK
                // (~40 ms an op on loopback; macOS hid it).
                if let Err(err) = stream.set_nodelay(true) {
                    tracing::warn!(?err, "TCP_NODELAY");
                }
                // The client's address, then ours: what the client signs as
                // its local and dialled address.
                let channel = icanhaz_client::session::Channel::tcp(peer, stream.local_addr()?);
                Ok(Accepted::Tcp(stream, channel))
            }
            #[cfg(unix)]
            WsListener::Unix { listener, path } => {
                let (stream, _addr) = listener.accept().await?;
                let locality = unix_peer_locality(&stream);
                Ok(Accepted::Unix(
                    stream,
                    icanhaz_client::session::Channel::unix(path),
                    locality,
                ))
            }
        }
    }
}

/// The WebSocket handshake on one accepted stream, then its mux: an
/// `Origin` (a browser page) is closed unanswered unless `access` serves
/// browsers.
async fn serve_ws_connection<S>(
    stream: S,
    channel: String,
    locality: Locality,
    srv: Arc<wrpc_transport::Server<ReqCtx, MuxRx, MuxTx>>,
    handles: Arc<Handles>,
    access: WsAccess,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    match wrpc_websockets::ServerBuilder::new().accept(stream).await {
        Ok((req, ws)) => {
            // Browser-attested Origin (page JS can't forge it) → the
            // requesting principal. Absent for non-browser clients.
            let origin = req
                .headers()
                .get("origin")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            if origin.is_some() && !access.browsers {
                tracing::info!(
                    ?origin,
                    "browser refused: this daemon serves native clients only"
                );
                drop(ws);
                return;
            }
            // Access round 3, E5: off loopback, an `Origin` header alone is
            // not identity. A browser's claim is faithful only because a
            // browser on this machine makes it; from another machine any
            // client can send an approved origin's name and get a page's
            // surface under it. Refused outright. (The brief allowed an
            // option naming origins served off loopback, with the pairing
            // secret required before anything but consent; the daemon has
            // no per-socket pairing state to require it with, so that half
            // is not built.)
            if origin.is_some() && locality == Locality::Remote {
                tracing::info!(
                    ?origin,
                    "browser refused: an origin claimed from another machine is not identity"
                );
                drop(ws);
                return;
            }
            // One socket → many multiplexed invocations.
            serve_ws_mux(ws, srv, origin, channel, locality, handles, access.sessions).await;
        }
        Err(err) => tracing::error!(?err, "WebSocket handshake failed"),
    }
}

/// Serve every capability over wRPC/WebSocket on `listener`.
pub async fn serve_websocket_all(
    listener: WsListener,
    access: WsAccess,
    broker_p: BrokerProvider,
    apps_p: Applications,
    cfg_p: ConfigurationProvider,
    cmp_p: ComponentsProvider,
    capabilities: CapabilitiesServe,
    components: ComponentsServe,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
    // The accept loop waits for every handler to be registered, then says
    // the transport is serving.
    let (registered, gate) = oneshot::channel::<()>();
    let opened = async move {
        let _ = gate.await;
        if let Some(serving) = serving {
            let _ = serving.send(());
        }
    };
    let srv = Arc::new(wrpc_transport::Server::<ReqCtx, MuxRx, MuxTx>::default());
    let handles = Arc::clone(&capabilities.handles);
    // The accept loop owns every connection's task, and this function owns
    // the loop: when the daemon stops (this future returns or is dropped),
    // the listener closes and every open socket with it, so a client sees
    // its daemon go rather than a socket that silently stops answering.
    let _accept = AbortOnDropHandle::new(tokio::spawn({
        let srv = Arc::clone(&srv);
        async move {
            opened.await;
            let mut connections = JoinSet::new();
            loop {
                // Reap the connections that ended, so the set holds live ones.
                while connections.try_join_next().is_some() {}
                match listener.accept().await {
                    Ok(stream) => {
                        let srv = Arc::clone(&srv);
                        let handles = Arc::clone(&handles);
                        let access = access.clone();
                        connections.spawn(async move {
                            match stream {
                                Accepted::Tcp(s, channel) => {
                                    let locality = if channel_is_local(&channel) {
                                        Locality::Loopback
                                    } else {
                                        Locality::Remote
                                    };
                                    serve_ws_connection(s, channel, locality, srv, handles, access)
                                        .await
                                }
                                #[cfg(unix)]
                                Accepted::Unix(s, channel, locality) => {
                                    serve_ws_connection(s, channel, locality, srv, handles, access)
                                        .await
                                }
                            }
                        });
                    }
                    Err(err) => tracing::error!(?err, "failed to accept a WebSocket connection"),
                }
            }
        }
    }));
    drive(
        Arc::clone(&srv),
        broker_p,
        apps_p,
        cfg_p,
        cmp_p,
        capabilities,
        components,
        registered,
    )
    .await
}

/// The server end of the in-memory transport.
type LocalRx = ReadHalf<icanhaz_client::LocalStream>;
type LocalTx = WriteHalf<icanhaz_client::LocalStream>;

/// Serve every capability over the in-memory transport: each invocation a
/// duplex [`icanhaz_client::LocalClient`] in this process handed over.
///
/// Every invocation is from `app`, the embedder's own name: only code in this
/// process holds the client half, so there is nobody else it could be from.
/// Its invocations carry no connection id (the applications provider's sign
/// of the in-process transport), so the resource handles served on it are
/// scoped to "no connection" and live until the daemon stops.
// TODO: a connection id the applications provider can tell from a socket's,
// so in-process handles are released when the embedder lets go.
pub async fn serve_local_all(
    mut listener: icanhaz_client::LocalListener,
    app: String,
    broker_p: BrokerProvider,
    apps_p: Applications,
    cfg_p: ConfigurationProvider,
    cmp_p: ComponentsProvider,
    capabilities: CapabilitiesServe,
    components: ComponentsServe,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
    // The accept loop waits for every handler to be registered, then says
    // the transport is serving.
    let (registered, gate) = oneshot::channel::<()>();
    let opened = async move {
        let _ = gate.await;
        if let Some(serving) = serving {
            let _ = serving.send(());
        }
    };
    let srv = Arc::new(wrpc_transport::Server::<ReqCtx, LocalRx, LocalTx>::default());
    let _accept = AbortOnDropHandle::new(tokio::spawn({
        let srv = Arc::clone(&srv);
        async move {
            opened.await;
            let mut invocations = JoinSet::new();
            while let Some(stream) = listener.accept().await {
                while invocations.try_join_next().is_some() {}
                let (rx, tx) = tokio::io::split(stream);
                let srv = Arc::clone(&srv);
                // No connection id: that is how the applications provider
                // knows the in-process transport (it named the application;
                // there is no socket a handshake could have bound).
                let cx = ReqCtx {
                    channel: None,
                    origin: None,
                    peer: None,
                    conn: None,
                    app: Some(app.clone()),
                    remote: false,
                    operator: false,
                };
                // Accept off the loop: reading the invocation's header waits
                // on the client, and one slow client must not hold up the next.
                invocations.spawn(async move {
                    if let Err(err) = srv.accept(cx, tx, rx).await {
                        tracing::error!(?err, "local invocation failed");
                    }
                });
            }
        }
    }));
    drive(
        Arc::clone(&srv),
        broker_p,
        apps_p,
        cfg_p,
        cmp_p,
        capabilities,
        components,
        registered,
    )
    .await
}

/// Serve every capability over wRPC/iroh on `endpoint`: the peer path, where
/// the QUIC handshake authenticates the caller's endpoint id and every
/// invocation carries it as its context (a certificate's `peer` audience is
/// checked against exactly that).
pub async fn serve_iroh_all(
    endpoint: iroh::Endpoint,
    broker_p: BrokerProvider,
    apps_p: Applications,
    cfg_p: ConfigurationProvider,
    cmp_p: ComponentsProvider,
    capabilities: CapabilitiesServe,
    components: ComponentsServe,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
    // The accept loop waits for every handler to be registered, then says
    // the transport is serving.
    let (registered, gate) = oneshot::channel::<()>();
    let opened = async move {
        let _ = gate.await;
        if let Some(serving) = serving {
            let _ = serving.send(());
        }
    };
    let srv = Arc::new(wrpc_transport_iroh::Server::<ReqCtx>::new());
    let _accept = AbortOnDropHandle::new(tokio::spawn({
        let accept = crate::iroh::accept_iroh::<()>(
            endpoint,
            Arc::clone(&srv),
            Arc::clone(&capabilities.handles),
        );
        async move {
            opened.await;
            accept.await
        }
    }));
    drive(
        Arc::clone(&srv),
        broker_p,
        apps_p,
        cfg_p,
        cmp_p,
        capabilities,
        components,
        registered,
    )
    .await
}

/// Serve every capability over wRPC/WebTransport bound at `bind` with `identity`.
pub async fn serve_webtransport_all(
    bind: SocketAddr,
    identity: wtransport::Identity,
    broker_p: BrokerProvider,
    apps_p: Applications,
    cfg_p: ConfigurationProvider,
    cmp_p: ComponentsProvider,
    capabilities: CapabilitiesServe,
    components: ComponentsServe,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
    // The accept loop waits for every handler to be registered, then says
    // the transport is serving.
    let (registered, gate) = oneshot::channel::<()>();
    let opened = async move {
        let _ = gate.await;
        if let Some(serving) = serving {
            let _ = serving.send(());
        }
    };
    use core::time::Duration;
    use wtransport::{Endpoint, ServerConfig};

    let ep = Endpoint::server(
        ServerConfig::builder()
            .with_bind_address(bind)
            .with_identity(identity)
            .keep_alive_interval(Some(Duration::from_secs(3)))
            .build(),
    )
    .context("failed to create WebTransport endpoint")?;

    // Generic over the origin-bearing context — the `wrpc_webtransport::Server`
    // alias pins `C=()`, so instantiate the generic directly (same codec/handler).
    let srv = Arc::new(wrpc_transport::Server::<
        ReqCtx,
        wtransport::RecvStream,
        wtransport::SendStream,
        wrpc_webtransport::ConnHandler,
    >::new());
    let handles = Arc::clone(&capabilities.handles);
    let _accept = AbortOnDropHandle::new(tokio::spawn({
        let srv = Arc::clone(&srv);
        async move {
            opened.await;
            loop {
                let incoming = ep.accept().await;
                let srv = Arc::clone(&srv);
                let handles = Arc::clone(&handles);
                tokio::spawn(async move {
                    // The session's connection id, once it is established: its
                    // handles are released when the session ends.
                    let mut conn_id = None;
                    let res = async {
                        let req = incoming.await.context("accept WT session")?;
                        // Browser-attested Origin (the WebTransport CONNECT carries it;
                        // page JS can't forge it) → the requesting principal, shared by
                        // every bidi stream on this session.
                        let origin = req.origin().map(str::to_string);
                        let conn = req.accept().await.context("establish WT session")?;
                        // One connection id per session; its streams share it.
                        let id = crate::next_connection();
                        conn_id = Some(id);
                        let template = ReqCtx {
                            channel: None,
                            origin: origin.clone(),
                            peer: None,
                            conn: Some(id),
                            app: None,
                            remote: !conn.remote_address().ip().to_canonical().is_loopback(),
                            // WebTransport runs no peer-credential check: never
                            // the operator (access round 3).
                            operator: false,
                        };
                        // C5: an anonymous caller from another machine is
                        // refused. WebTransport runs no application
                        // handshake, so there is nothing it may call.
                        if !anonymous_may_call(&template, "", "") {
                            tracing::info!(
                                peer = %conn.remote_address(),
                                "WebTransport refused: an anonymous caller from another machine"
                            );
                            anyhow::bail!("refused: anonymous and not local");
                        }
                        // E5: nor an origin claimed from another machine.
                        if template.remote && template.origin.is_some() {
                            tracing::info!(
                                peer = %conn.remote_address(),
                                "WebTransport refused: an origin claimed from another machine"
                            );
                            anyhow::bail!("refused: an origin claimed off loopback");
                        }
                        loop {
                            let (tx, rx) = conn.accept_bi().await.context("accept bidi stream")?;
                            srv.accept(template.clone(), tx, rx)
                                .await
                                .context("serve wRPC stream")?;
                        }
                        #[allow(unreachable_code)]
                        anyhow::Ok(())
                    }
                    .await;
                    if let Err(err) = res {
                        tracing::debug!(?err, "WebTransport connection ended");
                    }
                    if let Some(id) = conn_id {
                        handles.forget_connection(id).await;
                    }
                });
            }
        }
    }));
    drive(
        Arc::clone(&srv),
        broker_p,
        apps_p,
        cfg_p,
        cmp_p,
        capabilities,
        components,
        registered,
    )
    .await
}

#[cfg(test)]
mod locality_tests {
    use super::*;

    /// C5's one decision, case by case, and the readings it rests on.
    #[test]
    fn only_a_local_anonymous_caller_is_the_operator() {
        assert!(channel_is_local("unix:/run/icanhazd.sock"));
        assert!(channel_is_local("tcp:127.0.0.1:5000>127.0.0.1:7777"));
        assert!(channel_is_local("tcp:[::1]:5000>[::1]:7777"));
        assert!(channel_is_local("tcp:[::ffff:127.0.0.1]:5000>[::1]:7777"));
        assert!(!channel_is_local("tcp:10.0.0.2:5000>10.0.0.1:7777"));
        assert!(!channel_is_local("tcp:nonsense"));
        assert!(!channel_is_local(""));
        let remote = ReqCtx {
            remote: true,
            operator: false,
            ..Default::default()
        };
        assert!(!anonymous_may_call(
            &remote,
            "icanhaz:nocap/broker@0.1.0",
            "granted"
        ));
        assert!(!anonymous_may_call(
            &remote,
            "icanhaz:nocap/applications@0.1.0",
            "register"
        ));
        assert!(anonymous_may_call(
            &remote,
            "icanhaz:nocap/applications@0.1.0",
            "hello"
        ));
        assert!(anonymous_may_call(
            &remote,
            "icanhaz:nocap/applications@0.1.0",
            "prove"
        ));
        let app = ReqCtx {
            app: Some("witmproxy".into()),
            ..remote.clone()
        };
        assert!(anonymous_may_call(
            &app,
            "icanhaz:nocap/broker@0.1.0",
            "granted"
        ));
        let page = ReqCtx {
            origin: Some("https://a.example".into()),
            ..remote.clone()
        };
        assert!(
            anonymous_may_call(&page, "icanhaz:nocap/broker@0.1.0", "request"),
            "a page is judged by the handlers"
        );
        assert!(anonymous_may_call(
            &ReqCtx::default(),
            "icanhaz:nocap/broker@0.1.0",
            "granted"
        ));
    }

    #[test]
    fn the_invocation_header_is_read_from_the_first_frame() {
        let mut frame = vec![0u8];
        for name in ["icanhaz:nocap/broker@0.1.0", "granted"] {
            frame.push(u8::try_from(name.len()).expect("short"));
            frame.extend_from_slice(name.as_bytes());
        }
        frame.extend_from_slice(b"params");
        assert_eq!(
            invocation_target(&frame),
            Some((
                "icanhaz:nocap/broker@0.1.0".to_string(),
                "granted".to_string()
            ))
        );
        assert_eq!(invocation_target(&frame[..10]), None, "a cut header");
        assert_eq!(invocation_target(&[1, 0, 0]), None, "another version");
    }
}
