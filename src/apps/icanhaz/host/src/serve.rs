// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon's serving layer: one dispatcher ([`Daemon`]) behind every
//! transport (WebSocket, WebTransport, iroh, in memory). Whatever a stream
//! arrives on, its transport says who the caller is ([`ReqCtx`]) and the
//! dispatcher does the rest: reads the call's header, judges whether this
//! caller may make it, and finds who answers. That is the control plane (the
//! broker, configuration and the component store, the daemon's own
//! handlers), a component (the shipped capabilities and the store's novel
//! ones, through `component_serve`), or an application (`provided_serve`).
//! They share one grant store and one handle registry, so a grant minted by
//! `broker.request` is the one a capability's `open` checks, whichever
//! transport either arrived on.

use core::net::SocketAddr;
use std::sync::Arc;

use anyhow::Context as _;
use futures::StreamExt as _;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::broker::{self, BrokerProvider, GrantStore};
use crate::component_serve::{
    component_router, serve_capability, ChainSource, Handles, Router, Routers,
};
use crate::components::ComponentsProvider;
use crate::peer_owner::PeerOwner;
use crate::provided_serve::ProvidedServe;
use crate::{AppSessions, AsOrigin, ReqCtx};
use icanhaz_broker::applications::{self, Applications};
use icanhaz_broker::configuration_serve::{self, ConfigurationProvider};
use icanhaz_broker::operator::{self, Operator};
use icanhaz_broker::Services;
use icanhaz_client::invocation::is_busy;
use icanhaz_client::{Bounds, BoxRx, BoxTx, Invocation};

use std::collections::HashMap;
use std::io;

use bytes::{Bytes, BytesMut};
use tokio::sync::oneshot;
use tokio_util::codec::Decoder as _;
use tokio_util::task::AbortOnDropHandle;
use tokio_websockets::WebSocketStream;
use wrpc_core::{Header, HeaderDecoder};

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
}

/// The novel interfaces store components provide: one [`Router`] per
/// interface, created when the first component providing it is served, chains
/// keyed by the grants' `via`.
#[derive(Clone)]
pub struct ComponentsServe {
    pub components: Arc<crate::components::ComponentStore>,
    pub grants: Arc<std::sync::Mutex<GrantStore>>,
    interfaces: Arc<tokio::sync::Mutex<HashMap<String, Arc<Router>>>>,
    /// The raw host layer the shipped components a novel component composes with import.
    raw: Arc<crate::raw::Raw>,
    /// Everything components serve, shipped ones included.
    routers: Routers,
}

impl ComponentsServe {
    /// Whose each interface is, to share with what applications serve.
    pub fn names(&self) -> &crate::component_serve::Names {
        self.routers.names()
    }

    pub fn new(
        components: Arc<crate::components::ComponentStore>,
        grants: Arc<std::sync::Mutex<GrantStore>>,
        raw: Arc<crate::raw::Raw>,
        routers: Routers,
    ) -> Self {
        Self {
            components,
            grants,
            interfaces: Arc::default(),
            raw,
            routers,
        }
    }

    /// A component landed: give its novel interfaces their admission
    /// environments, then serve them, and only then return, so the `add`
    /// that brought it replies once the component is usable.
    pub async fn added(&self, info: crate::components::ComponentInfo) {
        register_component_envs_for(&self.components, &self.grants, &info);
        self.serve(&info).await;
    }

    /// Serve every novel interface `info` exports that is not served yet.
    /// One that cannot be is left out and logged: it is that component's
    /// failure, not the daemon's.
    async fn serve(&self, info: &crate::components::ComponentInfo) {
        for iface in &info.exports {
            if crate::components::is_native_interface(iface) {
                continue;
            }
            if let Err(err) = self.serve_interface(info, iface).await {
                tracing::warn!(interface = %iface, hash = %info.hash, "store component not served: {err:#}");
            }
        }
    }

    async fn serve_interface(
        &self,
        info: &crate::components::ComponentInfo,
        iface: &str,
    ) -> anyhow::Result<()> {
        // Held across the compilation: two components bringing one interface
        // serve it once.
        let mut interfaces = self.interfaces.lock().await;
        if interfaces.contains_key(iface) {
            return Ok(());
        }
        // Its chains have no preopens; a component sees files only through
        // the descriptor the shipped filesystem capability composed in front
        // of it yields for the grant delegated to it.
        let router = component_router(
            iface,
            Arc::clone(&self.components),
            Arc::clone(&self.grants),
            Arc::clone(&self.raw),
            Arc::clone(self.routers.handles()),
        )
        .context("create the interface's router")?;
        let bytes = self
            .components
            .get(&info.hash)
            .with_context(|| format!("read component {}", info.hash))?;
        let engine = router.engine().clone();
        let component = tokio::task::spawn_blocking(move || {
            wasmtime::component::Component::new(&engine, &bytes)
        })
        .await
        .context("compile the component on its thread")?
        .map_err(anyhow::Error::from)
        .context("compile the component")?;
        self.routers
            .serve(&router, &component.component_type(), Some(iface));
        interfaces.insert(iface.to_string(), router);
        tracing::info!(interface = %iface, hash = %info.hash, "novel capability served from the store");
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
// The dispatcher
// ==============================================================================

/// The most control-plane handlers running at once on one transport. Past
/// it a new invocation is dropped at once (its caller sees the stream end)
/// rather than queued without bound (host review of the iroh stream,
/// item 3: the set was unbounded). A component's or an application's calls
/// are not counted: a terminal is one for as long as it is open, and each
/// has its own bounds (streams per socket and per daemon, handles per store,
/// calls in flight per provider).
///
/// A handler counts from when its parameters are decoded: a call still
/// sending them is bounded by the caps on streams and its deadline, and
/// cannot keep the others' out.
pub const MAX_DRIVEN: usize = 4096;

/// The most bytes of parameters a [`stranger`]'s call may send. The two it
/// may make carry a name, a nonce and a signature.
const MAX_PARAMS_STRANGER: usize = 16 << 10;

static DRIVEN_LOG: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Everything the daemon answers, to anyone, on any transport.
#[derive(Clone)]
pub struct Daemon {
    /// The daemon's own handlers, each made for the one call and its caller.
    control: Services,
    /// What components serve, and the registry of the handles they mint.
    routers: Routers,
    /// What applications serve through the daemon.
    provided: Option<ProvidedServe>,
    /// The control-plane handlers running on this transport.
    driven: Arc<Semaphore>,
}

impl Daemon {
    /// The daemon's whole surface.
    pub async fn new(
        broker_p: BrokerProvider,
        apps_p: Applications,
        cfg_p: ConfigurationProvider,
        cmp_p: ComponentsProvider,
        capabilities: CapabilitiesServe,
        components: &ComponentsServe,
        provided: ProvidedServe,
    ) -> anyhow::Result<Self> {
        // Native applications register, prove a key per connection and hold
        // their grants on every transport: the handshake refuses a page or a
        // peer itself, so it needs no transport of its own. The operator's
        // grants and applications (`icanhaz grants`) are served everywhere
        // too, refused by its one gate on all but the operator's socket.
        let operator_p = Operator::new(apps_p.clone());
        let control = broker::services(broker_p)
            .with(move |cx| applications::bindings::Exports(apps_p.called_by(cx)))
            .with(move |cx| operator::bindings::Exports(operator_p.called_by(cx)))
            .with(move |cx| configuration_serve::bindings::Exports(cfg_p.called_by(cx)))
            .with(move |cx| crate::components::bindings::Exports(cmp_p.called_by(cx)));
        // Every capability is a shipped component served through a router
        // over the raw host layer, its chains composed in front of it. No
        // store has preopens: the filesystem's root comes from the raw
        // `jail.open(grant)`.
        let routers = components.routers.clone();
        for (name, bytes) in &capabilities.components {
            serve_capability(
                &routers,
                bytes,
                Arc::clone(&capabilities.grants),
                capabilities.chains.clone(),
                Arc::clone(&capabilities.raw),
            )
            .await
            .with_context(|| format!("serve the {name} capability"))?;
        }
        // Novel interfaces the store provides: every one present now; one a
        // component adds later is served by `ComponentsServe::added`.
        for info in components.components.list().await {
            components.serve(&info).await;
        }
        Ok(Self::of(control, routers, Some(provided)))
    }

    /// A daemon answering just these: what tests stand up.
    pub fn of(control: Services, routers: Routers, provided: Option<ProvidedServe>) -> Self {
        Self {
            control,
            routers,
            provided,
            driven: Arc::new(Semaphore::new(MAX_DRIVEN)),
        }
    }

    /// The same daemon for a transport of its own, counting its own handlers.
    fn on_a_transport(&self) -> Self {
        Self::of(
            self.control.clone(),
            self.routers.clone(),
            self.provided.clone(),
        )
    }

    /// The registry of the handles served.
    pub fn handles(&self) -> &Arc<Handles> {
        self.routers.handles()
    }

    /// Read the one invocation arriving on `rx` and answer it for `cx`, to
    /// its end. An error is a stream that never became a call: no header, or
    /// a call this caller may not make, or nobody serves. How a call then
    /// went is logged here.
    ///
    /// The calls of one connection must be stopped before its handles are
    /// released ([`Handles::forget_connection`]): one still running could
    /// mint another after.
    pub async fn answer(&self, cx: ReqCtx, tx: BoxTx, rx: BoxRx) -> anyhow::Result<()> {
        let bounds = if stranger(&cx) {
            Bounds {
                max_params: MAX_PARAMS_STRANGER,
                ..Bounds::default()
            }
        } else {
            Bounds::default()
        };
        let accepted = Invocation::accept(tx, rx, cx.reset(), bounds)
            .await
            .context("read the invocation's header")?;
        let Some((Header { instance, name }, call)) = accepted else {
            return Ok(());
        };
        // Judged on the very header that is dispatched on. (The WebSocket
        // judges its strangers a step earlier too, to count refusals.)
        anyhow::ensure!(
            anonymous_may_call(&cx, &instance, &name),
            "refused: an anonymous caller from elsewhere may not call `{instance}#{name}`"
        );
        let conn = cx.connection();
        let call = call.counted_by(Arc::clone(&self.driven));
        let served = match self.control.handle(&cx, &instance, &name, call) {
            Ok(handler) => handler.await,
            // Only the control plane's handlers are counted: see `MAX_DRIVEN`.
            Err(call) => match self
                .routers
                .answer(conn, &instance, &name, call.uncounted())
            {
                Ok(answer) => answer.await,
                Err(call) => {
                    let answer = self
                        .provided
                        .as_ref()
                        .and_then(|provided| provided.answer(&instance, &name, call).ok())
                        .with_context(|| format!("nothing serves `{instance}#{name}`"))?;
                    answer.await
                }
            },
        };
        if let Err(err) = served {
            // Said once a second at most: there may be thousands.
            if is_busy(&err) {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or_default();
                if DRIVEN_LOG.swap(now, std::sync::atomic::Ordering::Relaxed) != now {
                    tracing::warn!(
                        %instance,
                        %name,
                        "{MAX_DRIVEN} handlers running: an invocation was dropped"
                    );
                }
                return Ok(());
            }
            let err = anyhow::Error::from(err);
            #[cfg(test)]
            eprintln!("invocation {instance}#{name} failed: {err:#}");
            tracing::warn!(%instance, %name, conn, "invocation failed: {err:#}");
        }
        Ok(())
    }
}

/// The dispatcher over plain TCP, one connection per call: what the tests of
/// this crate drive components through, no transport's own rules between.
#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use icanhaz_client::Client;

    /// A listener, closed when dropped, and its calls stopped.
    pub(crate) struct Listening(tokio::task::JoinHandle<()>);

    impl Listening {
        pub(crate) fn abort(&self) {
            self.0.abort();
        }
    }

    impl Drop for Listening {
        fn drop(&mut self) {
            self.0.abort();
        }
    }

    /// Serve what `routers` serves; every call is connection `conn`'s.
    pub(crate) async fn serve(routers: &Routers, conn: Option<u64>) -> (Client, Listening) {
        serve_daemon(
            Daemon::of(Services::new(), routers.clone(), None),
            move || ReqCtx {
                conn,
                ..ReqCtx::default()
            },
        )
        .await
    }

    /// Serve `daemon`, each call from whom `caller` says.
    pub(crate) async fn serve_daemon(
        daemon: Daemon,
        caller: impl Fn() -> ReqCtx + Send + 'static,
    ) -> (Client, Listening) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("the listener's address");
        let task = tokio::spawn(async move {
            let mut calls = JoinSet::new();
            while let Ok((stream, _)) = listener.accept().await {
                while calls.try_join_next().is_some() {}
                let (rx, tx) = stream.into_split();
                let (daemon, cx) = (daemon.clone(), caller());
                calls.spawn(async move {
                    if let Err(err) = daemon.answer(cx, Box::new(tx), Box::new(rx)).await {
                        eprintln!("not served: {err:#}");
                    }
                });
            }
        });
        (Client::tcp(addr), Listening(task))
    }

    /// Call `instance#func` without a stub, to its end.
    pub(crate) async fn call<P, R>(
        client: &impl icanhaz_client::Dial,
        instance: &str,
        func: &str,
        params: P,
    ) -> anyhow::Result<R>
    where
        P: wrpc_core::Encode<Encoder: Send + 'static>,
        R: wrpc_core::Decode<Decoder: Send> + Send,
    {
        let (results, io) = wrpc_core::invoke::<P, R, _>(
            client.dial(),
            &icanhaz_client::canonical_instance(instance),
            func,
            params,
        )
        .await
        .context("invoke")?;
        io.await.context("finish the call")?;
        Ok(results)
    }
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
// to [`Daemon::answer`]; the daemon opens daemon-range ids itself on an
// application's proved socket, to forward calls to it (`provided_serve`).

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
        // Nothing the transport proved: it adds what it has.
        peer: None,
        conn: None,
        channel: None,
        reset: None,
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
    !stranger(cx)
        || instance.starts_with("icanhaz:nocap/applications@") && matches!(name, "hello" | "prove")
}

/// Whether `cx` proves nothing: an anonymous caller from another machine, or
/// from another account on this one.
fn stranger(cx: &ReqCtx) -> bool {
    let anonymous = cx.origin.is_none() && cx.peer.is_none() && cx.app.is_none();
    anonymous && cx.remote
}

/// The instance and function a wRPC invocation names, read from its first
/// frame.
/// `None` when the frame does not hold a whole header; the caller then
/// refuses whoever it would have to judge by it.
fn invocation_target(first: &[u8]) -> Option<Header> {
    HeaderDecoder::default()
        .decode(&mut BytesMut::from(first))
        .ok()
        .flatten()
}

/// Demux one accepted WebSocket into many concurrent wRPC invocations. The
/// writer task serializes every stream's output back onto the socket (the
/// application's own calls ahead of the calls forwarded to it); the read loop
/// routes inbound frames to their streams and answers each
/// stream the client opens. While the socket lives, `links` can reach it, so
/// the provided route can forward calls to the application bound to it.
async fn serve_ws_mux<S>(
    ws: WebSocketStream<S>,
    daemon: Daemon,
    origin: Option<String>,
    channel: String,
    locality: Locality,
    sessions: AppSessions,
    links: crate::provided_serve::Links,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    use icanhaz_client::wire::{self, Delivery, Link, Side};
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
                .is_some_and(|Header { instance, name }| anonymous_may_call(&cx, instance, name));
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
        let daemon = daemon.clone();
        let wire::Stream { id, tx, rx } = stream;
        invocations.spawn(async move {
            if let Err(err) = daemon.answer(cx, Box::new(tx), Box::new(rx)).await {
                tracing::info!(conn = conn_id, id, "WebSocket stream not served: {err:#}");
            }
        });
    }
    link.kill();
    drop(writer);
    links.remove_socket(conn_id);
    // Stopped before the handles are released, or one could mint another.
    invocations.shutdown().await;
    // The socket is gone: so is every handle it held, and the application
    // it was bound to (a later socket with a recycled id is nobody).
    sessions.forget(conn_id);
    daemon.handles().forget_connection(conn_id).await;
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
    daemon: Daemon,
    access: WsAccess,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let handshake = tokio::time::timeout(
        HANDSHAKE_DEADLINE,
        tokio_websockets::ServerBuilder::new()
            .limits(
                tokio_websockets::Limits::default()
                    .max_payload_len(Some(icanhaz_client::wire::MAX_MESSAGE)),
            )
            .accept(stream),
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
                daemon,
                origin,
                channel,
                locality,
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
    daemon: Daemon,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
    let daemon = daemon.on_a_transport();
    if let Some(serving) = serving {
        let _ = serving.send(());
    }
    // This future owns every connection's task: when the daemon stops (it
    // returns or is dropped), the listener closes and every open socket with
    // it, so a client sees its daemon go rather than a socket that silently
    // stops answering.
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
                let (daemon, access) = (daemon.clone(), access.clone());
                connections.spawn(async move {
                    match stream {
                        Accepted::Tcp(s, channel, peer, local) => {
                            let via = tcp_peer(peer, local).await;
                            serve_ws_connection(s, channel, via, daemon, access).await
                        }
                        #[cfg(unix)]
                        Accepted::Unix(s, channel, via) => {
                            serve_ws_connection(s, channel, via, daemon, access).await
                        }
                    }
                });
            }
            Err(err) => tracing::error!(?err, "failed to accept a WebSocket connection"),
        }
    }
}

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
    daemon: Daemon,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
    let daemon = daemon.on_a_transport();
    // The embedder may serve interfaces of its own: calls forwarded to it go
    // back over this pair.
    if let Some(provided) = &daemon.provided {
        provided.links().add_local(&app, listener.provider());
    }
    if let Some(serving) = serving {
        let _ = serving.send(());
    }
    let mut invocations = JoinSet::new();
    while let Some(stream) = listener.accept().await {
        while invocations.try_join_next().is_some() {}
        let (rx, tx) = tokio::io::split(stream);
        let daemon = daemon.clone();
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
        invocations.spawn(async move {
            if let Err(err) = daemon.answer(cx, Box::new(tx), Box::new(rx)).await {
                tracing::error!("local stream not served: {err:#}");
            }
        });
    }
    // The embedder let go of its half: what it had asked for is still
    // answered.
    while invocations.join_next().await.is_some() {}
    Ok(())
}

/// Serve every capability over wRPC/iroh on `endpoint`: the peer path, where
/// the QUIC handshake authenticates the caller's endpoint id and every
/// invocation carries it as its context (a certificate's `peer` audience is
/// checked against exactly that).
pub async fn serve_iroh_all(
    endpoint: iroh::Endpoint,
    daemon: Daemon,
    sessions: AppSessions,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
    let daemon = daemon.on_a_transport();
    if let Some(serving) = serving {
        let _ = serving.send(());
    }
    crate::iroh::accept_iroh(endpoint, daemon, sessions).await;
    Ok(())
}

/// Serve every capability over wRPC/WebTransport bound at `bind` with `identity`.
pub async fn serve_webtransport_all(
    bind: SocketAddr,
    identity: wtransport::Identity,
    daemon: Daemon,
    serving: Option<oneshot::Sender<()>>,
) -> anyhow::Result<()> {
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

    let daemon = daemon.on_a_transport();
    if let Some(serving) = serving {
        let _ = serving.send(());
    }
    // Every session's task, owned here: they end with the transport.
    let mut sessions = JoinSet::new();
    loop {
        while sessions.try_join_next().is_some() {}
        let incoming = ep.accept().await;
        let daemon = daemon.clone();
        sessions.spawn(async move {
            // The session's connection id, once it is established: its
            // handles are released when the session ends.
            let mut conn_id = None;
            let mut invocations = JoinSet::new();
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
                    while invocations.try_join_next().is_some() {}
                    let (daemon, cx) = (daemon.clone(), template.clone());
                    invocations.spawn(async move {
                        if let Err(err) = daemon.answer(cx, Box::new(tx), Box::new(rx)).await {
                            tracing::info!(conn = id, "WebTransport stream not served: {err:#}");
                        }
                    });
                }
                #[allow(unreachable_code)]
                anyhow::Ok(())
            }
            .await;
            if let Err(err) = res {
                tracing::debug!(?err, "WebTransport connection ended");
            }
            // Stopped before the handles are released, or one could
            // mint another.
            invocations.shutdown().await;
            if let Some(id) = conn_id {
                daemon.handles().forget_connection(id).await;
            }
        });
    }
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
        use tokio_util::codec::Encoder as _;
        let mut frame = BytesMut::new();
        wrpc_core::HeaderEncoder
            .encode(
                wrpc_core::HeaderRef {
                    instance: "icanhaz:nocap/broker@0.1",
                    name: "granted",
                },
                &mut frame,
            )
            .expect("a header");
        frame.extend_from_slice(b"params");
        let header = invocation_target(&frame).expect("a whole header");
        assert_eq!(&*header.instance, "icanhaz:nocap/broker@0.1");
        assert_eq!(&*header.name, "granted");
        assert!(invocation_target(&frame[..10]).is_none(), "a cut header");
        assert!(
            invocation_target(&[0xff, 0, 0]).is_none(),
            "another version"
        );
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
