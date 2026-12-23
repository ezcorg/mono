// SPDX-License-Identifier: AGPL-3.0-only
//! icanhaz broker — the consent gate as a library.
//!
//! Authority is never ambient: a caller `request`s a capability, which raises
//! a consent decision, and is issued a grant: a minted instance over an
//! `ezco:ezcap` membrane, narrowable, revocable, certifiable. Everything a
//! host needs to *be* a broker lives here; serving capabilities over
//! transports is the daemon's job (`icanhaz-host`), and an application may embed this
//! crate so its plugin capabilities are grants too.
//!
//!   - [`broker`]: the grant store, consent, pairings, hosts, certificates,
//!     the wRPC broker handler and client stubs.
//!   - [`applications`]: `icanhaz:nocap/applications`, the native
//!     applications that register a key, prove it per connection, declare
//!     the kinds they provide, and hold their grants here.
//!   - [`approve`]: the consent surface (notification + loopback approval page).
//!   - [`store`]: the durable store (encrypted SQLite): declared configuration
//!     and per-owner state, so no capability owns a table.
//!   - [`configuration`]: `forms`-typed schemas capabilities declare, and the
//!     generic list/set/remove operations over the store.
//!   - [`capabilities`]: the registry of installed capabilities (id, emoji,
//!     localizable description).

pub mod applications;
pub mod approve;
pub mod broker;
pub mod capabilities;
pub mod configuration;
/// `icanhaz:nocap/configuration` over wRPC: other local hosts declare and read back.
pub mod configuration_serve;
pub mod operator;
/// Whose socket is at the far end of a loopback connection: what every
/// loopback listener of the daemon asks before it answers (the WebSocket
/// and WebTransport ports in `icanhaz-host`, the consent page here).
pub mod peer_owner;
#[cfg(test)]
mod scoped_tests;
pub mod store;
#[cfg(test)]
mod wit_tests;

/// Per-connection request context the transports attach at accept time and every
/// handler receives per invocation. It carries the browser-attested `Origin`
/// (which web app is asking) and, on the iroh path, the peer key the QUIC
/// handshake proved. **Trust caveat:** the `Origin` header is faithful *only
/// because a browser sets it* (page JS can't forge it): it labels the
/// requester, it does not authenticate that the peer is a browser. It feeds
/// the consent decision; it is not itself the gate.
#[derive(Clone, Debug)]
pub struct ReqCtx {
    pub origin: Option<String>,
    /// The peer's Ed25519 key when the transport authenticated one (the iroh
    /// path: the QUIC handshake proves the remote endpoint id). `None` on
    /// WebSocket and WebTransport.
    pub peer: Option<ezcap::PublicKey>,
    /// The transport connection this invocation arrived on, minted by
    /// [`next_connection`] when the transport accepted it. Resource handles a
    /// served component hands out are bound to it: a handle is only ever
    /// honored on the connection it was minted for. `None` where a transport
    /// carries no connection (the loopback test serves).
    pub conn: Option<u64>,
    /// The native application this invocation is from, when the transport
    /// established one: the in-process transport names its embedder
    /// directly, and a socket carries one once an authenticated handshake
    /// bound it ([`AppSessions`]). Never set on a connection whose handshake
    /// carried an `Origin`: a browser page is never an application.
    pub app: Option<String>,
    /// The connection as the application handshake names it
    /// (`icanhaz_client::session::Channel`): `tcp:<peer>><local>` for a TCP
    /// socket, `unix:<path>` for a Unix domain socket. `applications.hello`
    /// signs it and `prove` checks it, so a proof relayed from another
    /// socket binds nobody. `None` where the transport has none to give
    /// (in-process, WebTransport, iroh): no handshake binds there.
    pub channel: Option<String>,
    /// The connection is a stranger's: a TCP or QUIC peer address that is
    /// not loopback, and since mission 11 (E(a)) a loopback peer whose
    /// socket this user does not own, or the Unix socket from another uid
    /// (`icanhaz_host::serve::admit` decides). The daemon's own socket from
    /// its own uid, the in-process transport and a loopback peer of this
    /// user's are not. Every network transport sets it from what it knows;
    /// `false` (the default) is what in-process callers and tests
    /// construct. The anonymous principal (no origin, no peer key, no
    /// application) is local only when this is `false`: the host review's
    /// C5, decided in one place
    /// (`icanhaz_host::serve::anonymous_may_call`).
    pub remote: bool,
    /// The connection is the operator's own: the daemon's `0600` Unix
    /// socket, from a peer whose uid is the daemon's (checked with
    /// `SO_PEERCRED` at accept). Access round 3, the operator's decision:
    /// operator rights (every component, `remove`/`publish`/visibility, the
    /// operator's own grants) exist only there and in-process (the tray,
    /// which calls the services directly). An anonymous caller on loopback
    /// TCP from a socket this user owns is a *loopback* caller with no
    /// more than a page's surface; from anyone else's socket, a stranger
    /// (see `remote`). `false` (the default) is the safe reading; tests
    /// standing in for the operator use [`ReqCtx::operator`].
    pub operator: bool,
    /// Fired when the invocation's stream is reset (its caller gave up, or
    /// the socket died): the multiplexed WebSocket sets it, and iroh when
    /// the caller stops the QUIC stream or the connection goes; the daemon
    /// aborts the invocation's handler on it (review finding A6). `None`
    /// where the transport has no reset (in-process, WebTransport).
    pub reset: Option<tokio_util::sync::CancellationToken>,
}

impl ReqCtx {
    /// What the operator's connection carries: anonymous, local, the
    /// operator (see [`ReqCtx::operator`]).
    pub fn operator() -> Self {
        ReqCtx {
            origin: None,
            peer: None,
            conn: None,
            app: None,
            channel: None,
            remote: false,
            operator: true,
            reset: None,
        }
    }
}

/// **Tests only** (and an embedding host's, with `test-helpers`). The
/// default is an anonymous program on this machine: a caller with rights. In
/// the daemon every field is written out where a transport builds the
/// context, so one that is forgotten does not compile, rather than making a
/// stranger local.
#[cfg(any(test, feature = "test-helpers"))]
#[allow(clippy::derivable_impls)] // Derived, it would be there in production.
impl Default for ReqCtx {
    fn default() -> Self {
        ReqCtx {
            operator: false,
            ..Self::operator()
        }
    }
}

/// A provider answering one invocation, for the caller `cx`: what the
/// generated handlers are implemented for. There is no way to reach a
/// handler without saying who is calling, and one made for a caller answers
/// nobody else.
#[derive(Clone, Debug)]
pub struct Called<P> {
    pub provider: P,
    pub cx: ReqCtx,
}

macro_rules! called_by {
    ($($provider:ty),+ $(,)?) => {$(
        impl $provider {
            /// This provider, answering `cx`.
            pub fn called_by(&self, cx: ReqCtx) -> Called<Self> {
                Called {
                    provider: self.clone(),
                    cx,
                }
            }
        }
    )+};
}
called_by!(
    broker::BrokerProvider,
    applications::Applications,
    configuration_serve::ConfigurationProvider,
    operator::Operator,
);

impl<P> std::ops::Deref for Called<P> {
    type Target = P;
    fn deref(&self) -> &P {
        &self.provider
    }
}

/// The interfaces a server answers for its callers.
pub type Services = icanhaz_client::Services<ReqCtx>;

/// Serve `services` over wRPC/TCP on `listener`, one invocation a
/// connection, each for the caller `caller` returns when it arrives.
///
/// **Tests only** (here, and an embedding host's with `test-helpers`): a
/// caller is whoever the test says, not anything a transport proved.
#[cfg(any(test, feature = "test-helpers"))]
pub async fn serve_tcp_as(
    listener: tokio::net::TcpListener,
    services: Services,
    caller: impl Fn() -> ReqCtx,
) -> anyhow::Result<()> {
    use anyhow::Context as _;
    // Owned here, so what is being answered ends with the server.
    let mut calls = tokio::task::JoinSet::new();
    loop {
        let (stream, _addr) = listener.accept().await.context("accept a connection")?;
        while calls.try_join_next().is_some() {}
        stream.set_nodelay(true).context("set TCP_NODELAY")?;
        let (rx, tx) = stream.into_split();
        let (services, cx) = (services.clone(), caller());
        calls.spawn(async move {
            if let Err(err) = services.serve(cx, Box::new(tx), Box::new(rx), None).await {
                tracing::warn!("invocation failed: {err:#}");
            }
        });
    }
}

/// The operator's, and nobody else's (access round 3, the operator's
/// decision): the tray in-process, or an anonymous caller on the daemon's
/// `0600` Unix socket from the daemon's own uid ([`AsOrigin::is_operator`]).
/// A page, a peer, an application and an anonymous program on loopback TCP
/// (another account, anything forwarded into loopback) are refused, the
/// last with the hint that the operator's connection is the socket.
///
/// The one entry every operator-only function passes (E3 with E8): the
/// component store's `remove`, `publish`, `unpublish`, `set-visibility` and
/// ungated `add`, and every function of `icanhaz:nocap/operator`. The
/// decision is [`AsOrigin::is_operator`]; the rest only words the refusal.
pub fn operator_only(cx: &impl AsOrigin, what: &str) -> Result<(), String> {
    if let Some(o) = cx.origin() {
        return Err(format!("{what} is the operator's, not pages' ({o})"));
    }
    if cx.peer().is_some() {
        return Err(format!("{what} is the operator's, not peers'"));
    }
    if let Some(app) = cx.application() {
        return Err(format!(
            "{what} is the operator's, not applications' ({app})"
        ));
    }
    if !cx.is_operator() {
        return Err(format!(
            "{what} is the operator's: connect over the daemon's Unix socket \
             (`icanhazd.sock` in its data directory, the `icanhaz` default); \
             a loopback TCP connection has a local program's rights"
        ));
    }
    Ok(())
}

/// A fresh connection id for a `ReqCtx`, unique for the life of the process.
pub fn next_connection() -> u64 {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// Lets a handler read what the transport proved about the caller out of
/// whatever context it supplies: `ReqCtx` on the origin-bearing WebSocket
/// path and the peer-authenticated iroh path, `()` elsewhere (the loopback
/// test serves, and WebTransport until it carries one).
pub trait AsOrigin {
    fn origin(&self) -> Option<&str>;
    /// The transport-authenticated peer key, if any.
    fn peer(&self) -> Option<&ezcap::PublicKey> {
        None
    }
    /// The transport connection the invocation arrived on, if the transport
    /// identifies one; what served resource handles are bound to.
    fn connection(&self) -> Option<u64> {
        None
    }
    /// The native application the transport established the caller as, if
    /// any (see [`ReqCtx::app`]).
    fn application(&self) -> Option<&str> {
        None
    }
    /// The connection as the application handshake names it (see
    /// [`ReqCtx::channel`]), if the transport gives one.
    fn channel(&self) -> Option<&str> {
        None
    }
    /// Whether the connection is known to be from another machine (see
    /// [`ReqCtx::remote`]).
    fn remote(&self) -> bool {
        false
    }
    /// Whether the transport established the caller as the operator (see
    /// [`ReqCtx::operator`]). Only meaningful for an anonymous caller: an
    /// origin, a peer key or an application is never the operator.
    fn is_operator(&self) -> bool {
        false
    }
    /// Fired when the invocation's stream was reset (see [`ReqCtx::reset`]).
    fn reset(&self) -> Option<tokio_util::sync::CancellationToken> {
        None
    }
    /// Both, as a certificate's audience is checked against them.
    fn presented(&self) -> ezcap::Presented {
        ezcap::Presented {
            origin: self.origin().map(str::to_string),
            peer: self.peer().copied(),
        }
    }
}
impl AsOrigin for () {
    fn origin(&self) -> Option<&str> {
        None
    }
}
impl AsOrigin for ReqCtx {
    fn channel(&self) -> Option<&str> {
        self.channel.as_deref()
    }
    fn remote(&self) -> bool {
        self.remote
    }
    fn is_operator(&self) -> bool {
        self.operator
            && !self.remote
            && self.origin.is_none()
            && self.peer.is_none()
            && self.app.is_none()
    }
    fn origin(&self) -> Option<&str> {
        self.origin.as_deref()
    }
    fn peer(&self) -> Option<&ezcap::PublicKey> {
        self.peer.as_ref()
    }
    fn connection(&self) -> Option<u64> {
        self.conn
    }
    fn application(&self) -> Option<&str> {
        self.app.as_deref()
    }
    fn reset(&self) -> Option<tokio_util::sync::CancellationToken> {
        self.reset.clone()
    }
}

/// Which native application each live connection was established as.
///
/// A socket is anonymous (`local`) when it opens. The authenticated
/// handshake (`applications.hello` and `prove`: the daemon's signature over
/// the application's nonce, then the application's over the daemon's, as
/// ordinary wRPC calls on the socket; see [`applications`]) binds the
/// connection to the application it proved; every invocation the transport
/// accepts after that carries the name in [`ReqCtx::app`]. The transport
/// forgets the binding when the socket closes, so a connection id is never
/// reused with someone else's name, and removing an application forgets
/// every connection bound to it. Clones share one table.
///
/// Whoever keeps per-connection state of its own beside this table (the
/// applications registry's pending handshakes) registers a hook with
/// [`AppSessions::on_forget`], run whenever a connection is forgotten.
#[derive(Clone, Default)]
pub struct AppSessions {
    by_conn: std::sync::Arc<std::sync::Mutex<std::collections::HashMap<u64, String>>>,
    hooks: std::sync::Arc<std::sync::Mutex<Vec<ForgetHook>>>,
}

/// Run with a connection id when [`AppSessions::forget`] drops it.
pub type ForgetHook = std::sync::Arc<dyn Fn(u64) + Send + Sync>;

impl std::fmt::Debug for AppSessions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppSessions")
            .field("by_conn", &*self.table())
            .finish_non_exhaustive()
    }
}

impl AppSessions {
    /// An empty table.
    pub fn new() -> Self {
        Self::default()
    }

    fn table(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<u64, String>> {
        // A plain map: a panic while holding it cannot leave it inconsistent.
        self.by_conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// From now on, invocations on `conn` are from `app`. Rebinding a
    /// connection replaces its name.
    pub fn bind(&self, conn: u64, app: String) {
        self.table().insert(conn, app);
    }

    /// The application `conn` was bound to, if any.
    pub fn app_of(&self, conn: u64) -> Option<String> {
        self.table().get(&conn).cloned()
    }

    /// `conn` closed: drop its binding, and run every [`ForgetHook`].
    pub fn forget(&self, conn: u64) {
        self.table().remove(&conn);
        // Cloned out so a hook can use this table without deadlocking.
        let hooks: Vec<ForgetHook> = self.hooks.lock().unwrap_or_else(|e| e.into_inner()).clone();
        for hook in hooks {
            hook(conn);
        }
    }

    /// `app` was removed: every connection bound to it is anonymous again.
    pub fn forget_app(&self, app: &str) {
        self.table().retain(|_, bound| bound != app);
    }

    /// Run `hook` with each connection id [`AppSessions::forget`] drops.
    pub fn on_forget(&self, hook: ForgetHook) {
        self.hooks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(hook);
    }
}

#[cfg(test)]
mod app_sessions_tests {
    use super::*;

    #[test]
    fn a_connection_is_anonymous_until_bound_and_again_once_forgotten() {
        let sessions = AppSessions::new();
        let (a, b) = (next_connection(), next_connection());
        assert_eq!(sessions.app_of(a), None);
        sessions.bind(a, "proxy".to_string());
        assert_eq!(sessions.app_of(a).as_deref(), Some("proxy"));
        // Another connection is not touched by the binding.
        assert_eq!(sessions.app_of(b), None);
        // Clones share the table: the transport and the handshake handler
        // each hold one.
        let shared = sessions.clone();
        shared.bind(b, "notes".to_string());
        assert_eq!(sessions.app_of(b).as_deref(), Some("notes"));
        sessions.bind(a, "other".to_string());
        assert_eq!(sessions.app_of(a).as_deref(), Some("other"));
        sessions.forget(a);
        assert_eq!(sessions.app_of(a), None);
        assert_eq!(shared.app_of(b).as_deref(), Some("notes"));
        // Forgetting what was never bound is a no-op.
        sessions.forget(u64::MAX);
    }

    #[test]
    fn forgetting_an_application_unbinds_its_connections_and_hooks_hear_of_closes() {
        let sessions = AppSessions::new();
        let heard = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        sessions.on_forget({
            let heard = std::sync::Arc::clone(&heard);
            std::sync::Arc::new(move |conn| heard.lock().unwrap().push(conn))
        });
        let (a, b, c) = (next_connection(), next_connection(), next_connection());
        sessions.bind(a, "proxy".to_string());
        sessions.bind(b, "proxy".to_string());
        sessions.bind(c, "notes".to_string());
        sessions.forget_app("proxy");
        assert_eq!(sessions.app_of(a), None);
        assert_eq!(sessions.app_of(b), None);
        assert_eq!(sessions.app_of(c).as_deref(), Some("notes"));
        sessions.forget(c);
        assert_eq!(*heard.lock().unwrap(), vec![c]);
    }
}
