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

use crate::broker::{bindings as broker, BrokerProvider, GrantStore};
use crate::component_serve::{
    component_router, serve_capability, serve_interface, serve_resource_drop, ChainSource, Handles,
    Router,
};
use crate::components::{bindings as components, ComponentsProvider};
use crate::peer_owner::PeerOwner;
use crate::{AppSessions, AsOrigin, ReqCtx};
use icanhaz_broker::applications::{bindings as applications, Applications};
use icanhaz_broker::configuration_serve::{bindings as configuration, ConfigurationProvider};
use icanhaz_broker::operator::{bindings as operator, Operator};

use std::collections::{HashMap, HashSet};
use std::io;

use bytes::Bytes;
use tokio::io::{ReadHalf, WriteHalf};
use tokio::sync::oneshot;
use tokio_util::task::AbortOnDropHandle;
use wrpc_websockets::tokio_websockets::WebSocketStream;

/// The shipped capability components the daemon serves over wRPC, each
/// through a router over the raw host layer: the filesystem, process,
/// terminal, watch, workspace and inference, gated by the shared `grants`.
#[derive(Clone)]
pub struct CapabilitiesServe {
    /// The shipped capability components, by name, and their bytes (what
    /// [`crate::shipped::load`] gave the daemon at start).
    pub components: Vec<(String, Arc<[u8]>)>,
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

// ==============================================================================
// Aborting a control-plane handler whose caller reset its stream
// ==============================================================================
//
// The generated `serve` hands back, per function, a stream of futures that
// own the invocation's context: nothing outside them can see which
// invocation a future is. But the generated code maps each item of wRPC's
// decoded stream (`serve_values`) to one future, in order, and the decoded
// stream tells its server each item as it yields it
// (`Serve::decoded_hook`), so a `Serve` in front of the server that notes
// each invocation's reset token there knows, for each future that comes
// out, whose it is. A handler
// waiting a long time for nothing (the `changes` long-poll, a consent prompt)
// is dropped when its caller resets the stream instead of running to its
// own end.

/// The token of each invocation of one function, in the order taken.
type ResetQueue =
    Arc<std::sync::Mutex<std::collections::VecDeque<Option<tokio_util::sync::CancellationToken>>>>;

/// A `Serve` in front of `S` that remembers every invocation's reset token
/// ([`AsOrigin::reset`]) per function, for [`Resets::until_reset`].
struct Resets<'a, S> {
    inner: &'a S,
    queues: std::sync::Mutex<HashMap<(String, String), ResetQueue>>,
}

impl<'a, S> Resets<'a, S>
where
    S: wrpc_transport::Serve,
    S::Context: AsOrigin,
{
    fn new(inner: &'a S) -> Self {
        Self {
            inner,
            queues: std::sync::Mutex::new(HashMap::new()),
        }
    }

    fn queue(&self, instance: &str, func: &str) -> ResetQueue {
        Arc::clone(
            self.queues
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .entry((instance.to_string(), func.to_string()))
                .or_default(),
        )
    }

    /// The next token of `instance#func`: the invocation whose future (or
    /// error) just came out of the generated stream.
    fn next(&self, instance: &str, func: &str) -> Option<tokio_util::sync::CancellationToken> {
        self.queue(instance, func)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pop_front()
            .flatten()
    }

    /// An invocation that failed before it became a future: its token is
    /// not needed.
    fn skip(&self, instance: &str, func: &str) {
        let _ = self.next(instance, func);
    }

    /// `fut`, the handler of the next invocation of `instance#func`, until
    /// it ends or its caller resets the stream.
    fn until_reset<F>(
        &self,
        instance: &str,
        func: &str,
        fut: F,
    ) -> impl std::future::Future<Output = ()> + Send + 'static
    where
        F: std::future::Future + Send + 'static,
    {
        let token = self.next(instance, func);
        async move {
            match token {
                Some(token) => {
                    tokio::select! {
                        _ = fut => {}
                        () = token.cancelled() => {
                            tracing::debug!("a control-plane call was abandoned by its caller");
                        }
                    }
                }
                None => {
                    let _ = fut.await;
                }
            }
        }
    }
}

impl<'a, S> wrpc_transport::Serve for Resets<'a, S>
where
    S: wrpc_transport::Serve,
    S::Context: AsOrigin,
{
    type Context = S::Context;

    async fn serve(
        &self,
        instance: &str,
        func: &str,
        paths: Arc<[Box<[Option<usize>]>]>,
    ) -> anyhow::Result<
        impl futures::Stream<
                Item = anyhow::Result<(
                    Self::Context,
                    wrpc_transport::frame::Outgoing,
                    wrpc_transport::frame::Incoming,
                )>,
            >
            + Send
            + 'static
            + use<'a, S>,
    > {
        self.inner
            .serve(instance, func, paths)
            .await
            .context("serve the function")
    }

    /// Each invocation's token, in the order the decoded stream yields it,
    /// which is the order the generated code makes their futures.
    fn decoded_hook(
        &self,
        instance: &str,
        func: &str,
    ) -> Option<wrpc_transport::DecodedHook<Self::Context>> {
        let queue = self.queue(instance, func);
        Some(Arc::new(move |cx: Option<&S::Context>| {
            queue
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push_back(cx.and_then(AsOrigin::reset));
        }))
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
    provided: crate::provided_serve::ProvidedServe,
    registered: oneshot::Sender<()>,
) -> anyhow::Result<()>
where
    C: AsOrigin + Send + Sync + 'static,
    S: wrpc_transport::Serve<Context = C> + Send + Sync + 'static,
{
    let srv_ref: &S = srv.as_ref();
    // The control plane's handlers are served through `Resets`, which
    // remembers each invocation's reset token in the order the generated
    // code takes them, so each handler below runs until its caller resets
    // the stream, and no longer (review finding A6).
    let resets = Resets::new(srv_ref);
    let broker_invs = broker::serve(&resets, broker_p)
        .await
        .context("failed to serve broker")?;
    // Native applications register, prove a key per connection
    // and hold their grants here, on every transport: the handshake refuses
    // a page or a peer itself, so it needs no transport of its own.
    let app_invs = applications::serve(&resets, apps_p.clone())
        .await
        .context("failed to serve applications")?;
    // The operator's grants and applications (`icanhaz grants`): served on
    // every transport, refused by its one gate on all but the operator's
    // socket. Built over the same registry, so the same grant store.
    let op_invs = operator::serve(&resets, Operator::new(apps_p.clone()))
        .await
        .context("failed to serve the operator interface")?;
    let cfg_invs = configuration::serve(&resets, cfg_p)
        .await
        .context("failed to serve configuration")?;
    let cmp_invs = components::serve(&resets, cmp_p)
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
    for (name, bytes) in &capabilities.components {
        let handlers = serve_capability(
            srv_ref,
            bytes,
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
    // The interfaces applications serve through the daemon: every one
    // declared so far, and every one declared later, before its `declare`
    // replies.
    provided.attach(Arc::clone(&srv)).await;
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
    let mut op_i = select_all(
        op_invs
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
                Ok(fut) => spawn_bounded(&mut tasks, &resets, i, n, fut),
                Err(err) => { resets.skip(i, n); tracing::warn!(?err, instance = i, name = n, "broker invocation") }
            },
            Some((i, n, r)) = app_i.next() => match r {
                Ok(fut) => spawn_bounded(&mut tasks, &resets, i, n, fut),
                Err(err) => { resets.skip(i, n); tracing::warn!(?err, instance = i, name = n, "applications invocation") }
            },
            Some((i, n, r)) = cfg_i.next() => match r {
                Ok(fut) => spawn_bounded(&mut tasks, &resets, i, n, fut),
                Err(err) => { resets.skip(i, n); tracing::warn!(?err, instance = i, name = n, "configuration invocation") }
            },
            Some((i, n, r)) = op_i.next() => match r {
                Ok(fut) => spawn_bounded(&mut tasks, &resets, i, n, fut),
                Err(err) => { resets.skip(i, n); tracing::warn!(?err, instance = i, name = n, "operator invocation") }
            },
            Some((i, n, r)) = cmp_i.next() => match r {
                Ok(fut) => spawn_bounded(&mut tasks, &resets, i, n, fut),
                Err(err) => { resets.skip(i, n); tracing::warn!(?err, instance = i, name = n, "components invocation") }
            },
            Some(_) = tasks.join_next() => {}
            else => break,
        }
    }
    Ok(())
}

/// The most control-plane handlers running at once on one transport. Past
/// it a new invocation is dropped at once (its caller sees the stream end)
/// rather than queued without bound (host review of the iroh stream,
/// item 3: the set was unbounded).
pub const MAX_DRIVEN: usize = 4096;

static DRIVEN_LOG: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn spawn_bounded<S, F>(
    tasks: &mut JoinSet<()>,
    resets: &Resets<'_, S>,
    instance: &str,
    func: &str,
    fut: F,
) where
    S: wrpc_transport::Serve,
    S::Context: AsOrigin,
    F: std::future::Future + Send + 'static,
{
    if tasks.len() >= MAX_DRIVEN {
        resets.skip(instance, func);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or_default();
        if DRIVEN_LOG.swap(now, std::sync::atomic::Ordering::Relaxed) != now {
            tracing::warn!(
                instance,
                func,
                "{MAX_DRIVEN} handlers running: an invocation was dropped"
            );
        }
        return;
    }
    tasks.spawn(resets.until_reset(instance, func, fut));
}

// ==============================================================================
// The WebSocket stream mux
// ==============================================================================
//
// One WebSocket carries EVERY invocation, each as an id-tagged virtual byte
// stream, as the WebTransport server accepts many bidi streams over one QUIC
// session (below): a socket per invocation made the per-call handshake
// dominate. The framing, the id ranges, the reset frame and the bounds are
// `icanhaz_client::wire`'s, shared with the client so both ends agree on
// them. Here: a frame opening a client-range id is a new invocation, handed
// to `srv.accept`; the daemon opens daemon-range ids itself on an
// application's proved socket, to forward calls to it (`provided_serve`).

/// Virtual per-invocation read half (see `icanhaz_client::wire::StreamRx`).
type MuxRx = icanhaz_client::wire::StreamRx;
/// Virtual per-invocation write half (see `icanhaz_client::wire::StreamTx`).
type MuxTx = icanhaz_client::wire::StreamTx;

/// How many streams one WebSocket may have open at once (both directions,
/// until both ended). Each holds a task and a buffer at the daemon; a frame
/// opening one more closes the socket, so one client cannot grow the daemon
/// (or, embedded, the process it is embedded in) without bound.
pub const MAX_STREAMS_PER_SOCKET: usize = 1024;

/// How many streams a socket may have open before a session was proved on
/// it (host review of provided, item 2): anonymous sockets (the command
/// line, a page, a remote caller doing the handshake) need a few at a time,
/// and with the per-socket figure 16 of them could hold every stream of
/// [`MAX_STREAMS_PER_DAEMON`]. Once the socket is bound to an application,
/// [`MAX_STREAMS_PER_SOCKET`].
pub const MAX_STREAMS_UNPROVED: usize = 64;

/// How many streams a **stranger's** socket may have open (host review 25,
/// finding 3): it may only start the application handshake (`hello`, then
/// `prove`), which needs two. With the share of any unproved socket (64),
/// a few hundred strangers' sockets of lingering `hello` streams held
/// every stream of [`MAX_STREAMS_PER_DAEMON`]. Once it proves an
/// application's key, [`MAX_STREAMS_PER_SOCKET`], as anyone.
pub const MAX_STREAMS_STRANGER: usize = 8;

/// How long a connection may take over its WebSocket handshake before it
/// is dropped: a peer that connects and says nothing holds a task and,
/// before this, held it for ever.
pub const HANDSHAKE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(10);

/// How many connections one listener serves at once. Past it a new one is
/// closed unanswered, so connections cannot grow the daemon without bound.
pub const MAX_CONNECTIONS: usize = 1024;

/// How long a stream this daemon answered may wait for its client's `end`
/// before it is forgotten (item 2).
pub const STREAM_LINGER: std::time::Duration = std::time::Duration::from_secs(30);

/// How many invocations one socket may have refused (a remote anonymous
/// caller's, see `anonymous_may_call`) before it is closed (access round 3,
/// E11): a client doing the handshake needs none, a confused one a few.
pub const MAX_REFUSALS_PER_SOCKET: usize = 16;

/// How many streams all of this process's WebSockets may have open at once
/// (review finding D6): past it, a stream a peer opens is reset unanswered,
/// so many sockets together cannot do what one may not.
pub const MAX_STREAMS_PER_DAEMON: usize = 16 * 1024;

/// The count [`MAX_STREAMS_PER_DAEMON`] caps.
fn daemon_streams() -> Arc<std::sync::atomic::AtomicUsize> {
    static COUNT: std::sync::OnceLock<Arc<std::sync::atomic::AtomicUsize>> =
        std::sync::OnceLock::new();
    Arc::clone(COUNT.get_or_init(Default::default))
}

/// The bounds every daemon WebSocket is served under.
fn socket_limits() -> icanhaz_client::wire::Limits {
    icanhaz_client::wire::Limits {
        max_streams: MAX_STREAMS_PER_SOCKET,
        shared: Some((daemon_streams(), MAX_STREAMS_PER_DAEMON)),
        ..Default::default()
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
    sessions.bind(conn, "proxy".to_string());
    assert_eq!(socket_app(None, &sessions, conn).as_deref(), Some("proxy"));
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
// one of three, decided at accept (`admit`, which gives its `Locality`):
// the operator (the daemon's Unix socket from its own uid; in-process), a
// local program (loopback TCP from a socket this user owns: a page's
// surface), or a stranger (anything else: another machine, and since
// mission 11 another account on this one). A stranger is refused on every
// interface; the one thing it may do is start the application handshake,
// so a registered application can establish a session from anywhere and be
// served as itself.

/// Who an anonymous caller is, from what the transport knows (access round
/// 3, the operator's decision, replacing the loopback part of C5):
///
/// - `Operator`: in-process, or the daemon's `0600` Unix socket from a peer
///   whose uid is the daemon's own (`SO_PEERCRED`). Every right the store
///   and the broker give the local user.
/// - `Loopback`: TCP or QUIC from a loopback address, from a socket the
///   kernel says this user owns ([`crate::peer_owner`]; where it keeps no
///   such record, any loopback peer, as before mission 11). A process of
///   this user, anything this user forwards into loopback: a page's
///   surface, asking for grants behind consent as "a local program".
/// - `Remote`: a stranger. TCP from any other address, a loopback socket
///   another account owns, the Unix socket from another uid (possible only
///   if the operator loosened its mode): the application handshake and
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

/// Which listener a caller arrived on, with what that listener can know
/// of who is at the other end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    /// The daemon's Unix socket; `same_uid` from the peer's credentials
    /// (`SO_PEERCRED`).
    Unix { same_uid: bool },
    /// The WebSocket's TCP port. `owner` is the kernel's word on a
    /// loopback peer's socket, and is not read for any other peer.
    Tcp { loopback: bool, owner: PeerOwner },
    /// The WebTransport port (QUIC), likewise.
    WebTransport { loopback: bool, owner: PeerOwner },
}

/// A caller as its listener sees it at accept: all that [`admit`] goes by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Arrival {
    /// The listener it arrived on, and what that knows of its peer.
    pub via: Via,
    /// Its handshake carried an `Origin`: it says it is a page.
    pub origin: bool,
    /// The listener serves pages ([`WsAccess::browsers`]; the WebTransport
    /// listener has no such switch and always says so).
    pub browsers: bool,
}

/// Why [`admit`] turned a caller away before anything was served.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// An `Origin` on a daemon that serves native clients only.
    NoBrowsers,
    /// An `Origin` said by a stranger: from another machine (E5), or from
    /// a socket this user does not own (mission 11, E(a)).
    OriginFromAStranger,
    /// A stranger with no `Origin` where there is no application handshake
    /// to give it (WebTransport): nothing it may call.
    NothingToCall,
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Refusal::NoBrowsers => "this daemon serves native clients only",
            Refusal::OriginFromAStranger => {
                "an origin claimed from another machine or by another account is not identity"
            }
            Refusal::NothingToCall => "anonymous, and not a program of this user",
        })
    }
}

/// **The one decision about who a caller is** (mission 11, E(a), replacing
/// the checks each accept path made for itself): from what the listener
/// saw of a caller (an [`Arrival`]), its [`Locality`] or a [`Refusal`]. Every
/// listener's accept asks this and nothing else decides: the WebSocket over
/// TCP and over the Unix socket ([`serve_ws_connection`]) and WebTransport
/// ([`serve_webtransport_all`]). (iroh proves a key instead, and the
/// in-memory transport names its embedder.)
///
/// What it holds to, in order:
///
/// 1. *Whose is the peer?* This user's when the kernel says so: the Unix
///    socket's peer credentials, or the owner of a loopback peer's socket.
///    A loopback peer on a platform that records no owner is taken as
///    before (the note's residue). Everyone else is a stranger: another
///    machine, another account.
/// 2. *An `Origin` is a claim, true only of a browser this user runs.* So
///    a stranger's is refused outright, and so is any on a daemon that
///    serves no pages. Otherwise the caller is a page: never the operator,
///    whatever socket it came in on.
/// 3. *No `Origin`:* the operator on the daemon's own socket; a local
///    program from a loopback socket of this user's; otherwise a stranger,
///    which gets the application handshake (`anonymous_may_call`) where
///    the transport has one.
pub fn admit(arrival: Arrival) -> Result<Locality, Refusal> {
    /// Whose the peer is, by what its listener can know.
    enum Peer {
        /// On the daemon's `0600` socket, from its own uid.
        OnTheSocket,
        /// A loopback socket this user owns, or one nobody can place here.
        Local,
        Stranger,
    }
    let Arrival {
        via,
        origin,
        browsers,
    } = arrival;
    let peer = match via {
        Via::Unix { same_uid: true } => Peer::OnTheSocket,
        Via::Unix { same_uid: false } => Peer::Stranger,
        Via::Tcp { loopback, owner } | Via::WebTransport { loopback, owner } => {
            match (loopback, owner) {
                (false, _) | (true, PeerOwner::NotThisUser) => Peer::Stranger,
                (true, PeerOwner::ThisUser | PeerOwner::Unattributable) => Peer::Local,
            }
        }
    };
    match (origin, peer) {
        (true, _) if !browsers => Err(Refusal::NoBrowsers),
        (true, Peer::Stranger) => Err(Refusal::OriginFromAStranger),
        (true, Peer::OnTheSocket | Peer::Local) => Ok(Locality::Loopback),
        (false, Peer::OnTheSocket) => Ok(Locality::Operator),
        (false, Peer::Local) => Ok(Locality::Loopback),
        (false, Peer::Stranger) => match via {
            Via::WebTransport { .. } => Err(Refusal::NothingToCall),
            Via::Unix { .. } | Via::Tcp { .. } => Ok(Locality::Remote),
        },
    }
}

/// What every invocation of a caller [`admit`] let in says about who it
/// is: the origin its handshake carried, the application its socket
/// proved (never both: `socket_app`), and its locality as the two flags
/// the handlers read. The transports add what is theirs (a channel, a
/// connection id, a reset). One function, so the property test judges the
/// very context the listeners build.
fn caller_context(locality: Locality, origin: Option<String>, app: Option<String>) -> ReqCtx {
    ReqCtx {
        origin,
        app,
        remote: locality == Locality::Remote,
        operator: locality == Locality::Operator,
        ..Default::default()
    }
}

/// What the Unix socket knows of an accepted peer: whether its uid is the
/// daemon's (fail closed: unreadable credentials are not this user's).
#[cfg(unix)]
fn unix_peer(stream: &tokio::net::UnixStream) -> Via {
    let same_uid = match (stream.peer_cred(), icanhaz_client::own_uid()) {
        (Ok(peer), Ok(own)) if peer.uid() == own => true,
        (peer, own) => {
            tracing::info!(
                peer = ?peer.map(|c| c.uid()).ok(),
                own = ?own.ok(),
                "a Unix-socket peer of another uid: a stranger, not the operator"
            );
            false
        }
    };
    Via::Unix { same_uid }
}

/// What the TCP port knows of an accepted peer: whether it is on loopback
/// and, if so, whose socket the kernel says it is.
///
/// Asked from the connection's own task, on a blocking thread, before its
/// handshake is answered, and never from the accept loop (mission 11, E
/// fix 3): the lookup reads the machine's socket tables, which cost what
/// the machine's socket count costs, and one connection's must not hold up
/// accepting the next.
async fn tcp_peer(peer: SocketAddr, local: SocketAddr) -> Via {
    let loopback = peer.ip().to_canonical().is_loopback();
    let owner = if loopback {
        owner_of(crate::peer_owner::Protocol::Tcp, peer, local).await
    } else {
        // Not read for a peer off loopback (`admit`): its socket is not
        // one of this machine's.
        PeerOwner::NotThisUser
    };
    if loopback && owner == PeerOwner::NotThisUser {
        tracing::info!(%peer, "a loopback peer whose socket is not this user's: a stranger");
    }
    Via::Tcp { loopback, owner }
}

/// How many owner lookups run at once. Each reads the machine's socket
/// tables on a blocking thread; more connections than this wait their
/// turn here, in their own tasks, instead of filling the runtime's
/// blocking pool, where every other blocking call of the daemon would wait
/// behind them (host review 25, finding 3).
const MAX_LOOKUPS: usize = 8;

/// [`crate::peer_owner::peer_owner`] on a blocking thread, [`MAX_LOOKUPS`]
/// at a time. A lookup that did not finish places nobody.
async fn owner_of(
    protocol: crate::peer_owner::Protocol,
    peer: SocketAddr,
    local: SocketAddr,
) -> PeerOwner {
    static LOOKUPS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(MAX_LOOKUPS);
    let Ok(_turn) = LOOKUPS.acquire().await else {
        return PeerOwner::NotThisUser;
    };
    // A test's stand-in for the kernel's answer, by the listener's port.
    #[cfg(test)]
    if let Some(owner) = stand_in::owner_at(local.port()) {
        return owner;
    }
    tokio::task::spawn_blocking(move || crate::peer_owner::peer_owner(protocol, peer, local))
        .await
        .unwrap_or(PeerOwner::NotThisUser)
}

/// For the tests of this crate: say what the kernel "answers" about every
/// peer of one listener, so a test that is not root can show the accept
/// path asks and goes by the answer (host review 25, finding 5: only the
/// root-only daemon tests noticed the lookup dropped from the accept).
#[cfg(test)]
pub(crate) mod stand_in {
    use super::PeerOwner;
    use std::collections::HashMap;
    use std::sync::Mutex;

    static OWNERS: Mutex<Option<HashMap<u16, PeerOwner>>> = Mutex::new(None);

    /// Every peer of the listener on local port `port` is `owner`'s.
    pub(crate) fn set(port: u16, owner: PeerOwner) {
        OWNERS
            .lock()
            .expect("a test's map")
            .get_or_insert_with(HashMap::new)
            .insert(port, owner);
    }

    pub(super) fn owner_at(port: u16) -> Option<PeerOwner> {
        OWNERS
            .lock()
            .expect("a test's map")
            .as_ref()
            .and_then(|owners| owners.get(&port).copied())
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
/// the caller `cx` proves? Everyone but an anonymous stranger, yes (the
/// handlers decide the rest); that one (`cx.remote`: another machine, or
/// another account on this one, as [`admit`] found), only the application
/// handshake.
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

/// Demux one accepted WebSocket into many concurrent wRPC invocations. The
/// writer task serializes every stream's output back onto the socket (the
/// application's own calls ahead of the calls forwarded to it); the read loop
/// routes inbound frames to their streams and spawns `srv.accept` for each
/// stream the client opens. While the socket lives, `links` can reach it, so
/// the provided route can forward calls to the application bound to it.
async fn serve_ws_mux<S>(
    ws: WebSocketStream<S>,
    srv: Arc<wrpc_transport::Server<ReqCtx, MuxRx, MuxTx>>,
    origin: Option<String>,
    channel: String,
    locality: Locality,
    handles: Arc<Handles>,
    sessions: AppSessions,
    links: crate::provided_serve::Links,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    use icanhaz_client::wire::{self, Delivery, Link, Side};
    let mut ws = ws;
    *ws.limits_mut() = wrpc_websockets::tokio_websockets::Limits::default()
        .max_payload_len(Some(wire::MAX_MESSAGE));
    let (sink, mut stream) = ws.split();
    let (link, outbound) = Link::new(Side::Daemon, socket_limits());
    // A small share until a session is proved on the socket (item 2), and
    // a smaller one for a stranger, who may only start the handshake.
    link.set_stream_cap(if locality == Locality::Remote {
        MAX_STREAMS_STRANGER
    } else {
        MAX_STREAMS_UNPROVED
    });
    let mut proved = false;
    // Streams this daemon answered and the client never ended are
    // forgotten after a while, so no client holds slots by never ending.
    let mut sweep = tokio::time::interval(STREAM_LINGER / 2);
    let writer = AbortOnDropHandle::new(tokio::spawn(wire::write_loop(sink, outbound)));

    // One connection id per socket: every invocation multiplexed over it shares
    // it, and the resource handles served to it are bound to it (and released
    // when the socket goes).
    let conn_id = crate::next_connection();
    let conn = Some(conn_id);
    // Reachable for forwarded calls while it lives; whether it is sent any
    // is decided per call, by the application `sessions` bound to it (a
    // page's socket never is: `socket_app`).
    if origin.is_none() {
        links.add_socket(conn_id, Arc::clone(&link));
    }
    // Invocations refused at their first frame (see `anonymous_may_call`).
    let mut refusals = 0usize;
    // Every invocation's task, owned by the socket: they end with it.
    let mut invocations = JoinSet::new();
    loop {
        let msg = tokio::select! {
            msg = stream.next() => msg,
            _ = sweep.tick() => {
                link.expire(STREAM_LINGER);
                continue;
            }
        };
        let Some(msg) = msg else { break };
        let msg = match msg {
            Ok(m) => m,
            Err(_) => break,
        };
        while invocations.try_join_next().is_some() {}
        if !proved && socket_app(origin.as_deref(), &sessions, conn_id).is_some() {
            proved = true;
            link.set_stream_cap(MAX_STREAMS_PER_SOCKET);
        }
        if msg.is_close() {
            break;
        }
        if !msg.is_binary() {
            continue;
        }
        let (stream, first) = match link.deliver(Bytes::from(msg.into_payload())) {
            Delivery::Done => continue,
            Delivery::Opened { stream, first } => (stream, first),
            Delivery::Violation(why) => {
                tracing::warn!(conn = conn_id, "WebSocket closed: {why}");
                break;
            }
        };
        // Read per invocation: a handshake on the socket may bind it after
        // the first calls.
        let cx = ReqCtx {
            channel: Some(channel.clone()),
            conn,
            reset: Some(stream.reset_token()),
            // Who the socket's peer is, as `admit` decided.
            ..caller_context(
                locality,
                origin.clone(),
                socket_app(origin.as_deref(), &sessions, conn_id),
            )
        };
        // A remote anonymous caller gets the handshake and nothing else
        // (C5): the stream is reset unanswered, which its client reads as a
        // failed call, and its later frames are dropped (the link keeps a
        // reset id as a tombstone until the client answers). (Only that caller's invocations are read for their
        // target: everyone else's go to the server untouched.)
        let judged = cx.remote && cx.origin.is_none() && cx.app.is_none();
        let target = judged.then(|| invocation_target(&first)).flatten();
        let admitted = !judged
            || target
                .as_ref()
                .is_some_and(|(instance, name)| anonymous_may_call(&cx, instance, name));
        if !admitted {
            tracing::info!(
                conn = conn_id,
                ?target,
                "refused: an anonymous caller from another machine"
            );
            stream.reset();
            // E11: each refusal costs a tombstone and a frame queued; a
            // socket that keeps asking is closed instead of growing both.
            // (Counted, not the tombstones: a client that answers each
            // reset would keep those few.)
            refusals += 1;
            if refusals > MAX_REFUSALS_PER_SOCKET {
                tracing::warn!(
                    conn = conn_id,
                    "WebSocket closed: more than {MAX_REFUSALS_PER_SOCKET} refused invocations"
                );
                break;
            }
            continue;
        }
        let srv = Arc::clone(&srv);
        let wire::Stream { id, tx, rx } = stream;
        invocations.spawn(async move {
            // The header within a deadline (item 3): a stream that never
            // sends one is given up, its slot freed once it lingers out.
            let accepted = tokio::time::timeout(
                wrpc_transport::serve::PARAMS_DEADLINE,
                srv.accept(cx, tx, rx),
            )
            .await;
            if let Ok(Err(err)) = accepted {
                tracing::error!(?err, id, "WS mux invocation failed");
            }
        });
    }
    link.kill();
    drop(writer);
    links.remove_socket(conn_id);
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
    /// Where each socket is registered while it lives, so calls forwarded to
    /// the application bound to it can be opened on it.
    pub links: crate::provided_serve::Links,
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
    anyhow::ensure!(
        path.file_name().is_some(),
        "{} names no file",
        path.display()
    );
    // A name nobody else is using; `create` (not `create_all`) fails rather
    // than adopt a directory someone made under it first.
    //
    // The name is short on purpose, and the socket inside it is `s`. A
    // Unix socket's path must fit `sun_path` (108 bytes on Linux, 104 on
    // macOS), and the path bound here is a second path beside the one the
    // socket ends at. With the socket's own name, the process id and a
    // nanosecond stamp in the directory's name it was 44 bytes longer, so
    // a socket path over about 64 bytes could not be bound at all (a home
    // directory of twenty characters under an application's per-user
    // --plugins-icanhaz child`). Now it is the socket's directory and
    // twelve bytes: no longer than the final path for a socket name of
    // eleven bytes or more (`icanhazd.sock` is thirteen), so what a client
    // can connect to, the daemon can bind.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or_default();
    let mut attempt = 0u32;
    let private = loop {
        // The process id and the clock, mixed: two daemons starting in one
        // directory at once differ in the first, one daemon retrying in
        // the second. A collision is a refusal to create, and another try.
        let tag = std::process::id()
            .wrapping_mul(0x9e37_79b9)
            .wrapping_add(stamp)
            .wrapping_add(attempt.wrapping_mul(0x85eb_ca6b));
        let candidate = parent.join(format!(".{tag:08x}"));
        match std::fs::DirBuilder::new().mode(0o700).create(&candidate) {
            Ok(()) => break candidate,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && attempt < 16 => {
                attempt += 1;
            }
            Err(e) => {
                return Err(e).with_context(|| format!("create {}", candidate.display()));
            }
        }
    };
    let inside = private.join("s");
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
    /// The stream, its channel's name, and the two addresses whose owner
    /// lookup the connection's task makes ([`tcp_peer`]).
    Tcp(tokio::net::TcpStream, String, SocketAddr, SocketAddr),
    #[cfg(unix)]
    Unix(tokio::net::UnixStream, String, Via),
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
                let local = stream.local_addr()?;
                let channel = icanhaz_client::session::Channel::tcp(peer, local);
                Ok(Accepted::Tcp(stream, channel, peer, local))
            }
            #[cfg(unix)]
            WsListener::Unix { listener, path } => {
                let (stream, _addr) = listener.accept().await?;
                let via = unix_peer(&stream);
                Ok(Accepted::Unix(
                    stream,
                    icanhaz_client::session::Channel::unix(path),
                    via,
                ))
            }
        }
    }
}

/// The WebSocket handshake on one accepted stream, then its mux, for a
/// caller [`admit`] lets in; anyone else is closed unanswered.
async fn serve_ws_connection<S>(
    stream: S,
    channel: String,
    via: Via,
    srv: Arc<wrpc_transport::Server<ReqCtx, MuxRx, MuxTx>>,
    handles: Arc<Handles>,
    access: WsAccess,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let handshake = tokio::time::timeout(
        HANDSHAKE_DEADLINE,
        wrpc_websockets::ServerBuilder::new().accept(stream),
    )
    .await;
    let Ok(handshake) = handshake else {
        tracing::info!(
            ?via,
            "closed: no WebSocket handshake within {HANDSHAKE_DEADLINE:?}"
        );
        return;
    };
    match handshake {
        Ok((req, ws)) => {
            // Browser-attested Origin (page JS can't forge it) → the
            // requesting principal. Absent for non-browser clients.
            let origin = req
                .headers()
                .get("origin")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            // Who this is, in the one place that decides (`admit`). An
            // `Origin` header alone is not identity: a browser's claim is
            // faithful only because a browser this user runs makes it. From
            // another machine (access round 3, E5) or another account
            // (mission 11, E(a)) any client can send an approved origin's
            // name, so there it is refused outright. (E5's brief allowed
            // an option naming origins served off loopback behind a
            // pairing; not built.)
            let arrival = Arrival {
                via,
                origin: origin.is_some(),
                browsers: access.browsers,
            };
            let locality = match admit(arrival) {
                Ok(locality) => locality,
                Err(refusal) => {
                    tracing::info!(?origin, ?via, "refused: {refusal}");
                    drop(ws);
                    return;
                }
            };
            // One socket → many multiplexed invocations.
            serve_ws_mux(
                ws,
                srv,
                origin,
                channel,
                locality,
                handles,
                access.sessions,
                access.links,
            )
            .await;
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
    provided: crate::provided_serve::ProvidedServe,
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
    let srv = Arc::new(
        wrpc_transport::Server::<ReqCtx, MuxRx, MuxTx>::default()
            .with_max_params(crate::component_serve::MAX_CALL_PARAMS),
    );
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
                    Ok(_) if connections.len() >= MAX_CONNECTIONS => {
                        // Dropped, and so closed, unanswered.
                        tracing::warn!("{MAX_CONNECTIONS} connections open: a new one was closed");
                    }
                    Ok(stream) => {
                        let srv = Arc::clone(&srv);
                        let handles = Arc::clone(&handles);
                        let access = access.clone();
                        connections.spawn(async move {
                            match stream {
                                Accepted::Tcp(s, channel, peer, local) => {
                                    let via = tcp_peer(peer, local).await;
                                    serve_ws_connection(s, channel, via, srv, handles, access).await
                                }
                                #[cfg(unix)]
                                Accepted::Unix(s, channel, via) => {
                                    serve_ws_connection(s, channel, via, srv, handles, access).await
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
        provided,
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
    provided: crate::provided_serve::ProvidedServe,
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
    let srv = Arc::new(
        wrpc_transport::Server::<ReqCtx, LocalRx, LocalTx>::default()
            .with_max_params(crate::component_serve::MAX_CALL_PARAMS),
    );
    // The embedder may serve interfaces of its own: calls forwarded to it go
    // back over this pair.
    provided.links().add_local(&app, listener.provider());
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
                    reset: None,
                };
                // Accept off the loop: reading the invocation's header waits
                // on the client, and one slow client must not hold up the next.
                invocations.spawn(async move {
                    // The header within a deadline (item 3): a stream that never
                    // sends one is given up, its slot freed once it lingers out.
                    let accepted = tokio::time::timeout(
                        wrpc_transport::serve::PARAMS_DEADLINE,
                        srv.accept(cx, tx, rx),
                    )
                    .await;
                    if let Ok(Err(err)) = accepted {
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
        provided,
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
    provided: crate::provided_serve::ProvidedServe,
    sessions: AppSessions,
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
    let srv = Arc::new(
        wrpc_transport_iroh::Server::<ReqCtx>::new()
            .with_max_params(crate::component_serve::MAX_CALL_PARAMS),
    );
    let _accept = AbortOnDropHandle::new(tokio::spawn({
        let accept = crate::iroh::accept_iroh::<()>(
            endpoint,
            Arc::clone(&srv),
            Arc::clone(&capabilities.handles),
            sessions,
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
        provided,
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
    provided: crate::provided_serve::ProvidedServe,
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
            // A session is judged by the socket it was established from
            // (`admit`): it does not then move to another address.
            .allow_migration(false)
            .build(),
    )
    .context("failed to create WebTransport endpoint")?;

    // Generic over the origin-bearing context — the `wrpc_webtransport::Server`
    // alias pins `C=()`, so instantiate the generic directly (same codec/handler).
    let srv = Arc::new(
        wrpc_transport::Server::<
            ReqCtx,
            wtransport::RecvStream,
            wtransport::SendStream,
            wrpc_webtransport::ConnHandler,
        >::new()
        // m49/7: a call's parameters are capped on every transport (8 MiB,
        // refused at the frame that would cross it).
        .with_max_params(crate::component_serve::MAX_CALL_PARAMS),
    );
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
                        // Who this is, in the one place that decides
                        // (`admit`): a stranger is refused whatever it
                        // says, since WebTransport runs no application
                        // handshake (C5) and an origin's name from another
                        // machine or account is not identity (E5, E(a)).
                        // This listener has no `browsers` switch: it is
                        // bound for pages.
                        //
                        // Decided on the request, *before* the CONNECT is
                        // answered (host review 25, finding 4): a refusal
                        // is a 403, the page's `ready` rejects, and its
                        // client falls back to the WebSocket. Answered
                        // first and closed after, the page held a session
                        // that looked open and never fell back.
                        let peer = req.remote_address();
                        let loopback = peer.ip().to_canonical().is_loopback();
                        let via = Via::WebTransport {
                            loopback,
                            owner: if loopback {
                                owner_of(crate::peer_owner::Protocol::Udp, peer, bind).await
                            } else {
                                PeerOwner::NotThisUser
                            },
                        };
                        let arrival = Arrival {
                            via,
                            origin: origin.is_some(),
                            browsers: true,
                        };
                        let locality = match admit(arrival) {
                            Ok(locality) => locality,
                            Err(refusal) => {
                                tracing::info!(%peer, ?via, "WebTransport refused: {refusal}");
                                req.forbidden().await;
                                anyhow::bail!("refused: {refusal}");
                            }
                        };
                        let conn = req.accept().await.context("establish WT session")?;
                        // One connection id per session; its streams share it.
                        let id = crate::next_connection();
                        conn_id = Some(id);
                        // Never the operator (access round 3): `admit`
                        // gives this listener no such locality. No
                        // application either: there is no handshake here.
                        let template = ReqCtx {
                            conn: Some(id),
                            ..caller_context(locality, origin.clone(), None)
                        };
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
        provided,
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
            app: Some("proxy".into()),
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

/// [`admit`], against the rule it replaced and the invariant it is for
/// (mission 11, E(a)): **no caller without this user's proof reaches a
/// prompt or a grant as a native client**, and nobody gets more than the
/// old rule gave.
#[cfg(test)]
mod admit_tests {
    use super::*;
    use quickcheck::{Arbitrary, Gen, QuickCheck};

    /// What it then calls, and the application whose key it proved on the
    /// socket, if it did (`applications.prove`).
    #[derive(Clone, Debug)]
    struct Call {
        instance: String,
        func: String,
        session: Option<String>,
    }

    impl Arbitrary for Arrival {
        fn arbitrary(g: &mut Gen) -> Self {
            let owner = *g
                .choose(&[
                    PeerOwner::ThisUser,
                    PeerOwner::NotThisUser,
                    PeerOwner::Unattributable,
                ])
                .expect("three owners");
            let loopback = bool::arbitrary(g);
            let via = *g
                .choose(&[
                    Via::Unix { same_uid: true },
                    Via::Unix { same_uid: false },
                    Via::Tcp { loopback, owner },
                    Via::WebTransport { loopback, owner },
                ])
                .expect("four listeners");
            Arrival {
                via,
                origin: bool::arbitrary(g),
                // The WebTransport listener has no `browsers` switch (it is
                // bound for pages) and always says `true`: so does its
                // caller here, as the old rule never read the switch there.
                browsers: matches!(via, Via::WebTransport { .. }) || bool::arbitrary(g),
            }
        }
    }

    impl Arbitrary for Call {
        fn arbitrary(g: &mut Gen) -> Self {
            // The interfaces a daemon serves and the functions on them that
            // lead to a prompt or a grant, the handshake's two, and noise.
            let instances = [
                "icanhaz:nocap/applications@0.1.0",
                "icanhaz:nocap/broker@0.1.0",
                "icanhaz:nocap/components@0.1.0",
                "icanhaz:nocap/configuration@0.1.0",
                "icanhaz:nocap/operator@0.1.0",
                "icanhaz:nocap/terminal@0.1.0",
                "icanhaz:nocap/applications@9.9.9",
                "icanhaz:nocap/applications",
                "",
            ];
            let funcs = [
                "hello",
                "prove",
                "register",
                "request",
                "request-scoped",
                "request-for",
                "consent",
                "redeem",
                "granted",
                "add",
                "all",
                "open",
                "",
            ];
            let pick = |g: &mut Gen, known: &[&str]| {
                if u8::arbitrary(g) % 8 == 0 {
                    String::arbitrary(g)
                } else {
                    (*g.choose(known).expect("not empty")).to_string()
                }
            };
            Call {
                instance: pick(g, &instances),
                func: pick(g, &funcs),
                session: bool::arbitrary(g).then(|| pick(g, &["notes", "proxy", "icanhaz"])),
            }
        }
    }

    /// The rule as each accept path applied it before mission 11, kept as
    /// the comparison: a loopback address was local whoever held the
    /// socket, and so was any uid on the Unix socket.
    fn before(c: &Arrival) -> Result<Locality, ()> {
        let locality = match c.via {
            Via::Unix { same_uid: true } => Locality::Operator,
            Via::Unix { same_uid: false } => Locality::Loopback,
            Via::Tcp { loopback: true, .. } | Via::WebTransport { loopback: true, .. } => {
                Locality::Loopback
            }
            Via::Tcp { .. } | Via::WebTransport { .. } => Locality::Remote,
        };
        let refused = match c.via {
            // An anonymous or origin-bearing caller from another machine;
            // the listener never read `browsers`.
            Via::WebTransport { .. } => locality == Locality::Remote,
            Via::Unix { .. } | Via::Tcp { .. } => {
                c.origin && (!c.browsers || locality == Locality::Remote)
            }
        };
        if refused {
            Err(())
        } else {
            Ok(locality)
        }
    }

    /// How much a caller is given: refused, a stranger, local, the operator.
    fn rank<E>(standing: &Result<Locality, E>) -> u8 {
        match standing {
            Err(_) => 0,
            Ok(Locality::Remote) => 1,
            Ok(Locality::Loopback) => 2,
            Ok(Locality::Operator) => 3,
        }
    }

    /// The transport proved the peer is this user's process.
    fn this_users(via: Via) -> bool {
        matches!(
            via,
            Via::Unix { same_uid: true }
                | Via::Tcp {
                    loopback: true,
                    owner: PeerOwner::ThisUser
                }
                | Via::WebTransport {
                    loopback: true,
                    owner: PeerOwner::ThisUser
                }
        )
    }

    /// A loopback peer where the kernel keeps no record of its owner: the
    /// note's residue, judged as before.
    fn unplaced(via: Via) -> bool {
        matches!(
            via,
            Via::Tcp {
                loopback: true,
                owner: PeerOwner::Unattributable
            } | Via::WebTransport {
                loopback: true,
                owner: PeerOwner::Unattributable
            }
        )
    }

    fn holds(caller: Arrival, call: Call) -> bool {
        let Arrival { via, origin, .. } = caller;
        let now = admit(caller);
        let was = before(&caller);

        // Nothing is loosened: nobody is given more than before.
        assert!(rank(&now) <= rank(&was), "{now:?} was {was:?}");
        // Only the daemon's socket from its own uid, with no origin, is
        // the operator.
        if now == Ok(Locality::Operator) {
            assert!(via == Via::Unix { same_uid: true } && !origin);
        }
        // A caller the transport placed elsewhere is never local: a page's
        // name from it is refused, and without one it is a stranger.
        if !this_users(via) && !unplaced(via) {
            assert!(matches!(now, Err(_) | Ok(Locality::Remote)), "{now:?}");
            if origin {
                assert!(now.is_err(), "an origin from a stranger: {now:?}");
            }
        }
        // This user loses nothing: its standing is what it was (a page on
        // the socket was never the operator, whatever its locality said).
        if this_users(via) || unplaced(via) {
            let same = now.ok() == was.ok()
                || (origin && was == Ok(Locality::Operator) && now == Ok(Locality::Loopback));
            assert!(same, "{now:?} was {was:?}");
        }

        // And through to what it may call: the context every invocation of
        // an admitted caller carries, judged as the mux judges it.
        let Ok(locality) = now else { return true };
        // A page's socket is never an application (`socket_app`).
        let app = if origin { None } else { call.session.clone() };
        let cx = ReqCtx {
            conn: Some(1),
            ..caller_context(
                locality,
                origin.then(|| "https://notes.example".into()),
                app,
            )
        };
        let handshake = call.instance.starts_with("icanhaz:nocap/applications@")
            && matches!(call.func.as_str(), "hello" | "prove");
        let served = anonymous_may_call(&cx, &call.instance, &call.func);
        let principal = crate::broker::principal_of(&cx);
        let native = matches!(principal.kind, crate::broker::PrincipalKind::Peer);
        // As a native client with no key proved ("a local program", or the
        // operator), anything past the handshake needs this user's proof.
        if native && served && !handshake {
            assert!(
                this_users(via) || unplaced(via),
                "{} reaches {}#{}",
                principal.id,
                call.instance,
                call.func
            );
        }
        if cx.is_operator() {
            assert!(via == Via::Unix { same_uid: true });
        }
        true
    }

    #[test]
    fn no_caller_without_this_users_proof_is_local() {
        QuickCheck::new()
            .tests(5_000)
            .quickcheck(holds as fn(Arrival, Call) -> bool);
    }

    /// The table, case by case, for the reader (the property checks all of
    /// it against the old rule).
    #[test]
    fn who_is_admitted_as_what() {
        use Locality::{Loopback, Operator, Remote};
        use PeerOwner::{NotThisUser, ThisUser, Unattributable};
        let tcp = |loopback, owner| Via::Tcp { loopback, owner };
        let wt = |loopback, owner| Via::WebTransport { loopback, owner };
        let socket = |same_uid| Via::Unix { same_uid };
        // On a daemon that serves pages: a caller with no origin, and one
        // with; then a page where none are served.
        let on = |via, origin, browsers| {
            admit(Arrival {
                via,
                origin,
                browsers,
            })
        };
        let native = |via| on(via, false, true);
        let page = |via| on(via, true, true);
        let unserved_page = |via| on(via, true, false);
        // No origin: a native client.
        assert_eq!(native(socket(true)), Ok(Operator));
        assert_eq!(native(socket(false)), Ok(Remote));
        assert_eq!(native(tcp(true, ThisUser)), Ok(Loopback));
        assert_eq!(native(tcp(true, NotThisUser)), Ok(Remote));
        assert_eq!(native(tcp(true, Unattributable)), Ok(Loopback));
        assert_eq!(native(tcp(false, ThisUser)), Ok(Remote));
        assert_eq!(native(wt(true, ThisUser)), Ok(Loopback));
        assert_eq!(native(wt(true, NotThisUser)), Err(Refusal::NothingToCall));
        assert_eq!(
            native(wt(false, Unattributable)),
            Err(Refusal::NothingToCall)
        );
        // An origin: a page, from this user's browser only.
        assert_eq!(page(tcp(true, ThisUser)), Ok(Loopback));
        assert_eq!(page(wt(true, ThisUser)), Ok(Loopback));
        assert_eq!(page(socket(true)), Ok(Loopback));
        assert_eq!(page(tcp(true, Unattributable)), Ok(Loopback));
        for stranger in [
            tcp(true, NotThisUser),
            tcp(false, ThisUser),
            wt(true, NotThisUser),
            wt(false, Unattributable),
            socket(false),
        ] {
            assert_eq!(
                page(stranger),
                Err(Refusal::OriginFromAStranger),
                "{stranger:?}"
            );
        }
        assert_eq!(unserved_page(tcp(true, ThisUser)), Err(Refusal::NoBrowsers));
        assert_eq!(unserved_page(socket(true)), Err(Refusal::NoBrowsers));
    }
}

#[cfg(test)]
#[path = "mux_tests.rs"]
mod mux_tests;
