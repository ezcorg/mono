// SPDX-License-Identifier: AGPL-3.0-only
use crate::cert::CertificateAuthority;
use crate::config::AppConfig;
use crate::events::Event;
use crate::events::connect::Connect;
use crate::events::content::InboundContent;
use crate::events::response::ContextualResponse;
use crate::http::utils::ContentTyped;
use crate::plugins::cel::CelRequest;
use crate::plugins::registry::PluginRegistry;
use crate::proxy::tenant::TenantContext;
use crate::proxy::tenant_resolver::{AnonymousResolver, TenantResolver};
use crate::proxy::utils::convert_hyper_boxed_body_to_reqwest_request;
use crate::wasm::bindgen::Event as WasmEvent;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::ContextualResponse as WasiContextualResponse;

use bytes::Bytes;
use http_body_util::BodyExt;

use crate::proxy::utils::wasi_error_to_code;
use http_body_util::Full;
use http_body_util::combinators::UnsyncBoxBody;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, StatusCode};
use hyper::{Response, upgrade};
use tokio::sync::Notify;
use wasmtime_wasi_http::WasiHttpView;
use wasmtime_wasi_http::p3::bindings::http::types::ErrorCode;
use wasmtime_wasi_http::p3::{Request as WasiRequest, Response as WasiResponse};

use std::path::{Path, PathBuf};
use std::{net::SocketAddr, sync::Arc};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tracing::{debug, error, warn};

use hyper_util::server::conn::auto::Builder as AutoServer;
use hyper_util::{rt::TokioExecutor, rt::TokioIo};

pub mod egress;
pub mod netfilter;
pub mod own;
pub mod reserved;
pub mod tenant;
pub mod tenant_resolver;
pub mod transparent;

pub(crate) mod utils;
pub use utils::{
    ProxyError, ProxyResult, UpstreamClient, build_server_tls_for_host, build_upstream_client,
    client, convert_hyper_incoming_to_reqwest_request, convert_reqwest_to_hyper_response,
    is_closed, parse_authority_host_port, strip_proxy_headers,
};

#[cfg(test)]
mod tests;

/// Build a plaintext `Response` with the given status and body.
///
/// Centralizes the `Response::builder().status(..).body(Full::new(..)..boxed_unsync())`
/// construction used throughout this module and removes the inconsistent
/// `unwrap()`/`expect()` calls: the builder can only fail here if given an invalid
/// status or header, and we set neither, so the `expect` is unreachable.
fn plain_response(
    status: StatusCode,
    msg: impl Into<Bytes>,
) -> Response<UnsyncBoxBody<Bytes, ErrorCode>> {
    #[allow(
        clippy::expect_used,
        reason = "static status and body; the builder cannot fail on these"
    )]
    Response::builder()
        .status(status)
        .body(
            Full::new(msg.into())
                .map_err(|_| ErrorCode::InternalError(Some("conversion error".to_string())))
                .boxed_unsync(),
        )
        .expect("plain_response builder cannot fail with a valid status and static body")
}

/// The body of the 502 a client gets when a plugin's failure refuses its
/// request. One fixed text: the plugin's id and its error go to the log,
/// not to the page, where they would tell whoever wrote the page which
/// filter it tripped and how.
pub(crate) const PLUGIN_REFUSAL_BODY: &str =
    "witmproxy: a plugin could not handle this request, so the request was refused.\n";

/// The response for a chain that failed at `stage` (`request`, `response`
/// or `content`): the error logged, the fixed body sent.
pub(crate) fn plugin_refusal(
    stage: &'static str,
    error: &anyhow::Error,
) -> Response<UnsyncBoxBody<Bytes, ErrorCode>> {
    error!(
        target: "plugins",
        stage,
        error = %format!("{error:#}"),
        "a plugin's failure refused the request"
    );
    plain_response(StatusCode::BAD_GATEWAY, PLUGIN_REFUSAL_BODY)
}

/// The body of the 403 a CONNECT to the proxy's own proxy port gets.
pub(crate) const SELF_PROXY_REFUSAL: &str =
    "witmproxy: a tunnel to this proxy's own proxy port is refused.\n";

/// Say once per client (by peer address) that its tunnel to the proxy port
/// was refused: a client that retries must not flood the log.
pub(crate) fn refuse_self_proxy_once(peer: Option<std::net::IpAddr>) {
    static WARNED: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashSet<Option<std::net::IpAddr>>>,
    > = std::sync::OnceLock::new();
    let warned = WARNED.get_or_init(Default::default);
    let first = match warned.lock() {
        Ok(mut set) => set.len() < 4096 && set.insert(peer),
        Err(_) => false,
    };
    if first {
        warn!(
            peer = ?peer,
            "refused a CONNECT to this proxy's own proxy port (a proxy does not proxy to \
             itself); said once per client"
        );
    }
}

/// Where the proxy accepts clients ([`ProxyServer::bind`]).
enum ProxyListener {
    Tcp(TcpListener),
    #[cfg(unix)]
    Unix(tokio::net::UnixListener),
}

/// One accepted client, with its address where it has one.
enum Accepted {
    Tcp(tokio::net::TcpStream, SocketAddr),
    #[cfg(unix)]
    Unix(tokio::net::UnixStream),
}

impl ProxyListener {
    /// The next client. Cancel-safe, as each listener's own `accept` is.
    async fn accept(&self) -> std::io::Result<Accepted> {
        match self {
            ProxyListener::Tcp(l) => l.accept().await.map(|(io, peer)| Accepted::Tcp(io, peer)),
            #[cfg(unix)]
            ProxyListener::Unix(l) => l.accept().await.map(|(io, _)| Accepted::Unix(io)),
        }
    }
}

#[derive(Clone)]
pub struct ProxyServer {
    listen_addr: Option<SocketAddr>,
    /// The Unix socket it listens on instead, with `--proxy-bind-addr
    /// unix:<path>`.
    listen_path: Option<PathBuf>,
    ca: Arc<CertificateAuthority>,
    plugin_registry: Option<Arc<PluginRegistry>>,
    /// Who a connection belongs to, from its peer address. Decides which
    /// plugins see its events and with what configuration; anonymous (the
    /// default, [`AnonymousResolver`]) gets the global set.
    tenant_resolver: Arc<dyn TenantResolver>,
    config: Arc<AppConfig>,
    /// The upstream HTTP clients, one per (client, port), each applying the
    /// policy in its resolver.
    upstream: Arc<egress::UpstreamClients>,
    /// Who may dial what: the instance's policy and the tenants'.
    egress: Arc<egress::Egress>,
    shutdown_notify: Arc<Notify>,
    /// Where this witm's own listeners are bound: traffic to them is
    /// tunnelled blind, never intercepted ([`own`]).
    own: Arc<own::OwnListeners>,
}

impl ProxyServer {
    pub fn new(
        ca: CertificateAuthority,
        plugin_registry: Option<Arc<PluginRegistry>>,
        config: AppConfig,
    ) -> ProxyResult<Self> {
        let egress = Arc::new(
            egress::Egress::from_config(&config.proxy)
                .map_err(|e| ProxyError::Generic(format!("{e:#}")))?,
        );
        let upstream = Arc::new(egress::UpstreamClients::new(
            ca.clone(),
            Arc::clone(&egress),
        ));
        Ok(Self {
            listen_addr: None,
            listen_path: None,
            ca: Arc::new(ca),
            plugin_registry,
            tenant_resolver: Arc::new(AnonymousResolver),
            config: Arc::new(config),
            upstream,
            egress,
            shutdown_notify: Arc::new(Notify::new()),
            own: Arc::new(own::OwnListeners::default()),
        })
    }

    /// Judge dials with `egress` instead of the one built from the
    /// configuration: the one the management API edits tenants' policies in.
    pub fn with_egress(mut self, egress: Arc<egress::Egress>) -> Self {
        self.upstream = Arc::new(egress::UpstreamClients::new(
            (*self.ca).clone(),
            Arc::clone(&egress),
        ));
        self.egress = egress;
        self
    }

    pub fn egress(&self) -> Arc<egress::Egress> {
        Arc::clone(&self.egress)
    }

    /// Resolve each connection's tenant with `resolver` instead of treating
    /// every client as anonymous.
    pub fn with_tenant_resolver(mut self, resolver: Arc<dyn TenantResolver>) -> Self {
        self.tenant_resolver = resolver;
        self
    }

    /// Returns the actual bound listen address, if the server has been started
    /// on a TCP address
    pub fn listen_addr(&self) -> Option<SocketAddr> {
        self.listen_addr
    }

    /// The Unix socket the proxy listens on, with `--proxy-bind-addr
    /// unix:<path>` (after `start()`).
    pub fn listen_path(&self) -> Option<&Path> {
        self.listen_path.as_deref()
    }

    /// Where the proxy accepts clients, as `--proxy-bind-addr` names it:
    /// `host:port`, or `unix:<path>` (after `start()`).
    pub fn listener(&self) -> Option<String> {
        match (&self.listen_path, self.listen_addr) {
            (Some(path), _) => Some(format!("unix:{}", path.display())),
            (None, Some(addr)) => Some(addr.to_string()),
            (None, None) => None,
        }
    }

    /// Tell the proxy where its own management web server is listening:
    /// a tunnel to it is blind and dials it directly ([`own`]), so the
    /// management UI works through the proxy, under a public host name of
    /// this machine too, and no plugin sees the admin API's traffic.
    pub fn set_management_addr(&self, addr: SocketAddr) {
        self.own.set_web(addr);
    }

    /// This proxy's own listeners (shared with the transparent proxy, which
    /// passes traffic to them through blind as well).
    pub fn own_listeners(&self) -> Arc<own::OwnListeners> {
        Arc::clone(&self.own)
    }

    /// Starts the server: binds the listener and spawns the accept loop.
    /// Returns immediately once the listener is bound.
    pub async fn start(&mut self) -> ProxyResult<()> {
        let listener = self.bind().await?;
        let shutdown = self.shutdown_notify.clone();
        let server = self.clone();

        // Spawn the timer scheduler (checks every 30 seconds for timer-capable plugins)
        if let Some(ref registry) = self.plugin_registry {
            let timer_registry = Arc::clone(registry);
            let timer_shutdown = self.shutdown_notify.clone();
            tokio::spawn(async move {
                use crate::events::timer::TimerEvent;
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(30));
                loop {
                    tokio::select! {
                        _ = timer_shutdown.notified() => break,
                        _ = interval.tick() => {
                            let timer_event = TimerEvent::now();
                            let registry = &timer_registry;
                            if registry.can_handle(&timer_event) {
                                debug!("Timer tick: dispatching timer event to plugins");
                                if let Err(e) = registry.handle_event(Box::new(timer_event)).await {
                                    warn!("Timer event handling error: {}", e);
                                }
                            }
                        }
                    }
                }
            });
        }

        // Spawn the accept loop
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown.notified() => break,
                    accepted = listener.accept() => {
                        match accepted {
                            Ok(Accepted::Tcp(io, peer)) => {
                                debug!("Accepted connection from {}", peer);
                                let shared = server.clone();
                                tokio::spawn(async move {
                                    // Who this connection belongs to, decided once
                                    // per connection: every request in it, and the
                                    // tunnel a CONNECT opens, carries the answer.
                                    let tenant_ctx = shared
                                        .tenant_resolver
                                        .resolve(&peer)
                                        .await
                                        .with_peer(peer.ip());
                                    if let Some(id) = &tenant_ctx.tenant_id {
                                        debug!("Connection from {} is tenant {}", peer, id);
                                    }
                                    shared.serve_client(io, tenant_ctx).await;
                                });
                            }
                            // No address to resolve a tenant from: anonymous,
                            // and `unix` to the policy.
                            #[cfg(unix)]
                            Ok(Accepted::Unix(io)) => {
                                debug!("Accepted connection on the Unix socket");
                                let shared = server.clone();
                                tokio::spawn(async move {
                                    let tenant_ctx = TenantContext::anonymous().over_unix();
                                    shared.serve_client(io, tenant_ctx).await;
                                });
                            }
                            Err(e) => error!("Accept error: {}", e),
                        }
                    }
                }
            }
        });

        Ok(())
    }

    /// Bind the configured listener: `--proxy-bind-addr` as an address (by
    /// default loopback, on a port chosen at bind), or `unix:<path>`, a Unix
    /// socket only this user can open ([`crate::util::unix_listener`]),
    /// whose clients the policy names `unix`. The socket is then the proxy's
    /// only listener: nothing reaches it over TCP.
    async fn bind(&mut self) -> ProxyResult<ProxyListener> {
        let configured = self.config.proxy.proxy_bind_addr.clone();
        if let Some(path) = configured.as_deref().and_then(|a| a.strip_prefix("unix:")) {
            #[cfg(unix)]
            {
                let path = PathBuf::from(path);
                let listener = crate::util::unix_listener::bind_private(&path)
                    .map_err(|e| ProxyError::Generic(format!("{e:#}")))?;
                self.listen_path = Some(path);
                return Ok(ProxyListener::Unix(listener));
            }
            #[cfg(not(unix))]
            {
                return Err(ProxyError::Generic(format!(
                    "--proxy-bind-addr unix:{path}: this system has no Unix sockets"
                )));
            }
        }
        let bind_addr: SocketAddr = match configured.as_deref() {
            Some(addr_str) => addr_str.parse().map_err(|e| {
                ProxyError::Io(std::io::Error::new(std::io::ErrorKind::InvalidInput, e))
            })?,
            None => SocketAddr::from(([127, 0, 0, 1], 0)),
        };
        let listener = TcpListener::bind(bind_addr).await?;
        let bound = listener.local_addr()?;
        self.listen_addr = Some(bound);
        self.own.set_proxy(bound);
        Ok(ProxyListener::Tcp(listener))
    }

    /// Serve one client's connection: HTTP/1 with upgrades (CONNECT), every
    /// request in it on behalf of `tenant_ctx`.
    async fn serve_client<IO>(self, io: IO, tenant_ctx: TenantContext)
    where
        IO: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let shared = self;
        let svc = service_fn(move |req: Request<Incoming>| {
            let shared = shared.clone();
            let tenant_ctx = tenant_ctx.clone();
            async move {
                shared
                    .handle_plain_http(req, &tenant_ctx)
                    .await
                    .map_err(|e| std::io::Error::other(e.to_string()))
            }
        });
        if let Err(e) = http1::Builder::new()
            .preserve_header_case(true)
            .title_case_headers(true)
            .serve_connection(TokioIo::new(io), svc)
            .with_upgrades()
            .await
        {
            if is_closed(&e) {
                debug!("client closed: {}", e);
            } else {
                error!("conn error: {}", e);
            }
        }
    }

    /// Returns a future that resolves when the server stops.
    pub async fn join(&self) {
        self.shutdown_notify.notified().await;
    }

    /// Signal the server to shutdown.
    pub async fn shutdown(&self) {
        self.shutdown_notify.notify_waiters();
    }

    /// Determine whether any plugins want to handle this connection for
    /// `tenant`. Returns true if MITM should be performed, false if the
    /// connection should be forwarded transparently.
    #[tracing::instrument(skip(self, tenant), fields(authority = %authority, tenant = ?tenant.tenant_id))]
    async fn handle_connect(
        &self,
        authority: &str,
        tenant: &TenantContext,
    ) -> crate::plugins::registry::ConnectDecision {
        let Some(plugin_registry) = &self.plugin_registry else {
            debug!("No plugin registry, skipping MITM for {}", authority);
            return Default::default();
        };

        let (host, port) = match parse_authority_host_port(authority, 443) {
            Ok((h, p)) => (h, p),
            Err(e) => {
                warn!("Failed to parse authority '{}': {}", authority, e);
                return Default::default();
            }
        };

        let connect_event: Box<dyn Event> = Box::new(Connect::new(host, port));
        let decision = plugin_registry
            .connect_decision_for(&*connect_event, tenant)
            .await;

        if decision.intercept {
            debug!(
                "Found plugin(s) that can handle connection to {}, performing MITM",
                authority
            );
        } else {
            debug!(
                "No plugins match connection to {}, forwarding transparently",
                authority
            );
        }
        decision
    }

    /// Forward a connection transparently without MITM, to the addresses the
    /// policy already resolved for it, or by name when there was no policy
    /// to resolve against.
    async fn forward_connection_transparently(
        &self,
        upgraded: upgrade::Upgraded,
        authority: String,
        client: egress::Client,
        resolved: Option<Vec<SocketAddr>>,
    ) -> ProxyResult<()> {
        debug!("Forwarding connection transparently to {}", authority);

        // Parse host and port
        let (host, port) = parse_authority_host_port(&authority, 443)?;

        // Connect to the upstream server, by an address this proxy may dial.
        let upstream = match resolved {
            Some(addrs) => egress::connect_any(&addrs).await?,
            None => self.egress.connect(&client, &host, port).await?,
        };
        // The name was resolved for the own-listener check and again for
        // the dial: a name that answers a public address first and loopback
        // next would reach the proxy port from loopback here (critique 3 of
        // item 4's second pass). What was actually connected is checked
        // before a byte is relayed.
        if let Ok(peer) = upstream.peer_addr()
            && self.own.is_own_proxy(peer)
        {
            refuse_self_proxy_once(None);
            return Ok(());
        }
        debug!("Connected to upstream {}:{}", host, port);

        // Wrap the upgraded connection with TokioIo for compatibility
        let mut client_io = TokioIo::new(upgraded);
        let mut upstream_io = upstream;

        // Use bidirectional copy to tunnel the connection
        match tokio::io::copy_bidirectional(&mut client_io, &mut upstream_io).await {
            Ok((client_to_upstream_bytes, upstream_to_client_bytes)) => {
                debug!(
                    "Transparent forwarding completed for {}: {} bytes client->upstream, {} bytes upstream->client",
                    authority, client_to_upstream_bytes, upstream_to_client_bytes
                );
            }
            Err(e) => {
                debug!("Transparent forwarding error for {}: {}", authority, e);
                return Err(ProxyError::Io(e));
            }
        }

        Ok(())
    }

    /// Handles requests received on the cleartext proxy port.
    /// - Normal HTTP requests are proxied with the upstream client.
    /// - CONNECT is acknowledged, then we either:
    ///   - Run TLS MITM with an auto (h1/h2) server if plugins want to handle the connection
    ///   - Forward the connection transparently if no plugins match
    async fn handle_plain_http(
        &self,
        mut req: Request<Incoming>,
        tenant_ctx: &TenantContext,
    ) -> Result<Response<UnsyncBoxBody<Bytes, ErrorCode>>, ProxyError> {
        // The reserved name (`*.witm.invalid`, plugin pages' own) is never
        // carried, a CONNECT or not: refused before any plugin's scope is
        // consulted or any name resolved ([`reserved`]).
        if reserved::names_reserved(&req) {
            debug!("refusing a request for the reserved name");
            return Ok(plain_response(
                StatusCode::FORBIDDEN,
                reserved::RESERVED_REFUSAL,
            ));
        }
        if req.method() == Method::CONNECT {
            debug!("Handling CONNECT request");

            // Host:port lives in the request-target for CONNECT (authority-form)
            let mut authority = req
                .uri()
                .authority()
                .map(|a| a.as_str().to_string())
                .unwrap_or_default();
            debug!("CONNECT request authority: {}", authority);
            if authority.is_empty() {
                return Ok::<_, ProxyError>(plain_response(
                    StatusCode::BAD_REQUEST,
                    "CONNECT missing authority",
                ));
            }

            // A CONNECT to one of this proxy's own listeners is tunnelled
            // blind to it, never intercepted ([`own`]): the CLI's requests
            // to the admin API carry the operator token, and a browser on
            // another device reaches the admin API and the CA download this
            // way. The web server is dialed whatever the policy says, as it
            // always was (the management UI must stay reachable); a tunnel
            // to the proxy port is judged like any other.
            let client = egress::Client::from(tenant_ctx);
            let own = match parse_authority_host_port(&authority, 443) {
                Ok((host, port)) => self.own.find(&host, port).await,
                Err(_) => None,
            };
            let mut resolved: Option<Vec<SocketAddr>> = None;
            // A tunnel to the proxy port is refused: a proxy has no business
            // proxying to itself, and the inner connection arrives from
            // loopback, so a tenant resolver keyed by the peer's address
            // would see `127.0.0.1` and a tenant's client could launder its
            // identity (its tenant's plugins and egress policy) through it.
            // Only the web port is tunnelled blind.
            if let Some((own::OwnListener::Proxy, _)) = own {
                refuse_self_proxy_once(tenant_ctx.peer);
                return Ok(plain_response(StatusCode::FORBIDDEN, SELF_PROXY_REFUSAL));
            }
            if let Some((which, dial)) = own {
                debug!(
                    "CONNECT {authority} is to this proxy's {which:?} listener: blind to {dial}"
                );
                authority = dial.to_string();
                resolved = Some(vec![dial]);
            }

            // A tunnel the policy forbids is refused here, before the 200,
            // as a 403 the client can read: the name is resolved now and
            // each address judged, and the addresses that may be dialed are
            // handed to the tunnel. With no policy in force there is nothing
            // to judge and the dial happens as it always did.
            let port = parse_authority_host_port(&authority, 443)
                .map(|(_, p)| p)
                .unwrap_or(443);
            if own.is_none()
                && !self.egress.is_permissive()
                && let Ok((host, port)) = parse_authority_host_port(&authority, 443)
            {
                match self.egress.resolve(&client, &host, port).await {
                    Ok(addrs) => resolved = Some(addrs),
                    Err(e) => {
                        warn!("Refusing CONNECT {}: {}", authority, e);
                        return Ok(plain_response(StatusCode::FORBIDDEN, e.to_string()));
                    }
                }
            }

            // Check if any plugins want to handle this connection; never
            // for our own listeners, whose bytes no plugin may see.
            let decision = if own.is_some() {
                Default::default()
            } else {
                self.handle_connect(&authority, tenant_ctx).await
            };
            let should_mitm = decision.intercept;

            let on_upgrade = upgrade::on(&mut req);

            if should_mitm {
                // Perform MITM - existing behavior
                let ca = self.ca.clone();
                let upstream = self.upstream.client_for(tenant_ctx, port)?;
                let plugin_registry = self.plugin_registry.clone();
                let tenant = tenant_ctx.clone().with_connect_errored(decision.errored);

                tokio::spawn(async move {
                    match on_upgrade.await {
                        Ok(upgraded) => {
                            if let Err(e) = run_tls_mitm(
                                upstream,
                                TokioIo::new(upgraded),
                                authority.clone(),
                                ca,
                                plugin_registry,
                                tenant,
                            )
                            .await
                            {
                                match &e {
                                    ProxyError::Io(ioe) if is_closed(ioe) => {
                                        debug!("tls tunnel closed")
                                    }
                                    _ => warn!("tls mitm error for upstream {}: {}", authority, e),
                                }
                            }
                        }
                        Err(e) => warn!("upgrade error (CONNECT): {}", e),
                    }
                });
            } else {
                // Forward transparently - new behavior
                let server = self.clone();
                tokio::spawn(async move {
                    match on_upgrade.await {
                        Ok(upgraded) => {
                            if let Err(e) = server
                                .forward_connection_transparently(
                                    upgraded,
                                    authority.clone(),
                                    client,
                                    resolved,
                                )
                                .await
                            {
                                match &e {
                                    ProxyError::Io(ioe) if is_closed(ioe) => {
                                        debug!("Transparent tunnel closed")
                                    }
                                    _ => warn!(
                                        "Transparent forwarding error for upstream {}: {}",
                                        authority, e
                                    ),
                                }
                            }
                        }
                        Err(e) => warn!("upgrade error (CONNECT): {}", e),
                    }
                });
            }

            // Return 200 Connection Established for CONNECT
            return Ok(plain_response(StatusCode::OK, Bytes::new()));
        }

        // ----- Plain HTTP proxying (request line is absolute-form from clients) -----
        debug!(
            "Handling plain HTTP request: {} {} (tenant {:?})",
            req.method(),
            req.uri(),
            tenant_ctx.tenant_id
        );
        strip_proxy_headers(req.headers_mut());
        // TODO: plugin: on_request(&mut req, &conn).await, for tenant_ctx.

        // A plain HTTP request for our own management server, under any
        // address of this machine ([`own`]): the authority is rewritten to
        // the listener so the upstream client talks to ourselves instead of
        // trying to resolve a public host name. (No plugin sees plain HTTP
        // requests yet, see the TODO above; this path has none to skip.)
        let own_web = match req.uri().authority() {
            Some(a) => match self
                .own
                .find(
                    a.host(),
                    a.port_u16()
                        .unwrap_or(if req.uri().scheme_str() == Some("https") {
                            443
                        } else {
                            80
                        }),
                )
                .await
            {
                Some((own::OwnListener::Web, dial)) => Some((a.as_str().to_string(), dial)),
                _ => None,
            },
            None => None,
        };
        if let Some((authority, dial)) = own_web {
            let path_and_query = req
                .uri()
                .path_and_query()
                .map(|p| p.as_str().to_string())
                .unwrap_or_else(|| "/".to_string());
            let scheme = req.uri().scheme_str().unwrap_or("http").to_string();
            let loopback = dial.to_string();
            if let Ok(new_uri) = hyper::Uri::builder()
                .scheme(scheme.as_str())
                .authority(loopback.as_str())
                .path_and_query(path_and_query.as_str())
                .build()
            {
                debug!(
                    "Rewriting plain HTTP authority {} -> {} (management loopback)",
                    authority, loopback
                );
                *req.uri_mut() = new_uri;
            }
        }

        // A request for an address the policy forbids. A name goes through
        // the upstream client's resolver, which drops forbidden addresses.
        let client = egress::Client::from(tenant_ctx);
        let port = req
            .uri()
            .port_u16()
            .unwrap_or(match req.uri().scheme_str() {
                Some("https") => 443,
                _ => 80,
            });
        if let Some(host) = req.uri().host()
            && let Err(e) = self.egress.check_literal(&client, host, port)
        {
            warn!("Refusing {} {}: {}", req.method(), req.uri(), e);
            return Ok(plain_response(StatusCode::FORBIDDEN, e.to_string()));
        }

        // Convert hyper request to reqwest request
        let upstream = self.upstream.client_for(tenant_ctx, port)?;
        let reqwest_req = convert_hyper_incoming_to_reqwest_request(req, &upstream)?;
        let resp = upstream.execute(reqwest_req).await?;

        // Convert reqwest response back to hyper response
        let mut response = convert_reqwest_to_hyper_response(resp).await?;

        // Strip hop-by-hop headers from the response
        strip_proxy_headers(response.headers_mut());

        Ok(response)
    }
}

// --- Extracted helpers from run_tls_mitm ---

/// Wraps a body that a guest may still be producing so the guest's store
/// keeps running until the body has been consumed or dropped.
///
/// A `wasi:http` body the guest authored (a synthesised response, a rewritten
/// request) is pulled through a pipe that only makes progress while the store
/// is inside `run_concurrent`. Dropping the store right after `into_http`, as
/// this path used to, ended the guest's writer with the body unread.
fn keep_store_driven(
    mut store: wasmtime::Store<crate::wasm::Host>,
    body: http_body_util::combinators::UnsyncBoxBody<Bytes, ErrorCode>,
) -> http_body_util::combinators::UnsyncBoxBody<Bytes, ErrorCode> {
    let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
    let body = crate::proxy::utils::BodyWithSignal::new(body, done_tx);
    tokio::spawn(async move {
        let driven = store
            .run_concurrent(async move |_| {
                let _ = done_rx.await;
            })
            .await;
        if let Err(err) = driven {
            warn!("a plugin failed while its body was being sent: {err:#}");
        }
    });
    body.boxed_unsync()
}

pub(crate) async fn perform_upstream(
    upstream: &reqwest::Client,
    req: reqwest::Request,
) -> Response<UnsyncBoxBody<Bytes, ErrorCode>> {
    match upstream.execute(req).await {
        Ok(resp) => {
            debug!("Upstream response status: {}", resp.status());
            match convert_reqwest_to_hyper_response(resp).await {
                Ok(mut response) => {
                    strip_proxy_headers(response.headers_mut());
                    response
                }
                Err(err) => {
                    error!("Failed to convert response: {}", err);
                    plain_response(
                        StatusCode::BAD_GATEWAY,
                        "Failed to convert upstream response",
                    )
                }
            }
        }
        Err(err) => {
            error!("Upstream request failed with detailed error: {:?}", err);
            plain_response(StatusCode::BAD_GATEWAY, err.to_string())
        }
    }
}

/// Whether a request inside an intercepted connection names a host other
/// than the one the connection is to. Case does not matter in a host name,
/// nor a trailing dot; a request with no host at all is left to fail
/// downstream for that reason.
pub(crate) fn misdirected(request_host: Option<&str>, tunnel_host: &str) -> bool {
    let norm = |h: &str| h.trim().trim_end_matches('.').to_ascii_lowercase();
    match request_host {
        Some(h) => norm(h) != norm(tunnel_host),
        None => false,
    }
}

/// Fix origin-form requests by adding authority from Host header to URI
fn fix_origin_form_request(mut req: Request<Incoming>) -> Request<Incoming> {
    // Check if URI has no authority but has a Host header (origin-form request)
    if req.uri().authority().is_none()
        && let Some(host_header) = req.headers().get(hyper::header::HOST)
        && let Ok(host_str) = host_header.to_str()
    {
        // Clone the host string to avoid borrowing conflicts
        let host_string = host_str.to_string();

        // Reconstruct URI with authority from Host header
        let original_uri = req.uri();
        let mut uri_builder = hyper::Uri::builder();

        // Preserve scheme (default to https for TLS connections)
        if let Some(scheme) = original_uri.scheme() {
            uri_builder = uri_builder.scheme(scheme.clone());
        } else {
            uri_builder = uri_builder.scheme("https");
        }

        // Add authority from Host header
        uri_builder = uri_builder.authority(host_string.as_str());

        // Preserve path and query
        if let Some(path_and_query) = original_uri.path_and_query() {
            uri_builder = uri_builder.path_and_query(path_and_query.clone());
        } else {
            uri_builder = uri_builder.path_and_query("/");
        }

        // Build new URI and update request
        if let Ok(new_uri) = uri_builder.build() {
            *req.uri_mut() = new_uri;
            debug!(
                "Fixed origin-form request: added authority '{}' to URI",
                host_string
            );
        }
    }
    req
}

/// Performs TLS MITM on a connection, then serves the *client-facing* side
/// with a Hyper auto server (h1 or h2) and forwards each request to the real upstream via `upstream`.
///
/// Generic over the IO type so it can be used from both the standard proxy
/// (with `TokioIo<Upgraded>`) and the transparent proxy (with `TcpStream`).
///
/// `tenant` is whose connection this is: every event it raises is dispatched
/// to that tenant's plugins with that tenant's configuration.
#[tracing::instrument(
    skip(upstream, stream, ca, plugin_registry, tenant),
    fields(authority = %authority, tenant = ?tenant.tenant_id)
)]
pub(crate) async fn run_tls_mitm<IO>(
    upstream: reqwest::Client,
    stream: IO,
    authority: String,
    ca: Arc<CertificateAuthority>,
    plugin_registry: Option<Arc<PluginRegistry>>,
    tenant: TenantContext,
) -> ProxyResult<()>
where
    IO: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    debug!("Running TLS interception for {}", authority);

    // Extract host + port, default :443
    let (host, _port) = parse_authority_host_port(&authority, 443)?;
    let tunnel_host = host.clone();

    // --- Build a server TLS config for the client side (fake cert for `host`) ---
    let server_tls = build_server_tls_for_host(&ca, &host).await?;
    let acceptor = TlsAcceptor::from(Arc::new(server_tls));

    let tls = acceptor.accept(stream).await?;
    debug!("TLS established with client for {}", host);

    // Auto (h1/h2) Hyper server over the client TLS stream
    let executor = TokioExecutor::new();
    let auto: AutoServer<TokioExecutor> = AutoServer::new(executor);

    // Service that proxies each decrypted request to the real upstream host
    let svc = {
        service_fn(move |req: Request<Incoming>| {
            let upstream = upstream.clone();
            let plugin_registry = plugin_registry.clone();
            let tunnel_host = tunnel_host.clone();
            let tenant = tenant.clone();

            async move {
                let service_fn_start = std::time::Instant::now();
                let method = req.method().clone();
                let uri = req.uri().clone();
                let req = fix_origin_form_request(req);
                debug!("Handling TLS request: {} {}", method, uri);
                // The connection was intercepted for one host: the one the
                // client named in its ClientHello, or in its CONNECT. A
                // request inside it for some other host would have this
                // proxy fetch, on the client's behalf, from wherever the
                // client cares to write in a header, which is how a client
                // that may reach only this proxy reaches everything the
                // proxy can. 421 is HTTP's word for exactly this.
                if misdirected(req.uri().host(), &tunnel_host) {
                    warn!(
                        "Refusing request for {:?} inside a connection to {}",
                        req.uri().host(),
                        tunnel_host
                    );
                    return Ok::<_, hyper::http::Error>(plain_response(
                        StatusCode::MISDIRECTED_REQUEST,
                        format!(
                            "this connection is to {}; a request for another host does not belong in it",
                            tunnel_host
                        ),
                    ));
                }
                debug!("🕐 SERVICE_FN START: {} {}", method, uri);
                let mut request_ctx = CelRequest::from(&req);
                // Whose breaker a failure of this request's events lands on,
                // and whether it may count: read here, once, from the request
                // the client sent, before any plugin could rewrite the
                // context later plugins see or strip `Sec-Fetch-Site`.
                let origin = crate::plugins::breaker::RequestOrigin::of(&req);
                // A request with no host names nothing a plugin's scope or
                // breaker could be about: refused before any plugin runs
                // (critique 4 of item 4's second pass), so "no host" in a
                // breaker key only ever means "no request".
                if origin.host.is_none() {
                    return Ok(plain_response(
                        StatusCode::BAD_REQUEST,
                        "witmproxy: a request needs a host.\n",
                    ));
                }

                let request_event_result = if let Some(registry) = &plugin_registry {
                    let (request, _io) =
                        WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
                    let event: Box<dyn Event> = Box::new(request);

                    registry
                        .handle_event_from(event, &tenant, Some(&origin))
                        .await
                } else {
                    let request_result = convert_hyper_incoming_to_reqwest_request(req, &upstream);
                    match request_result {
                        // Annotating the error type here pins the whole service
                        // closure's return type to `hyper::http::Error` now that the
                        // other arms build responses via `plain_response`.
                        Ok(rq) => {
                            return Ok::<_, hyper::http::Error>(
                                perform_upstream(&upstream, rq).await,
                            );
                        }
                        Err(err) => {
                            error!("Failed to convert request: {err}");
                            return Ok(plain_response(
                                StatusCode::BAD_REQUEST,
                                "witmproxy: the request could not be forwarded.\n",
                            ));
                        }
                    }
                };

                let request_event_elapsed = service_fn_start.elapsed();
                debug!(
                    "🕐 REQUEST_EVENT handled in {:?}, checking result and performing upstream call if needed",
                    request_event_elapsed
                );

                let upstream_start = std::time::Instant::now();
                let initial_response = match request_event_result {
                    Err(e) => plugin_refusal("request", &e),
                    Ok((event_data, mut store)) => match event_data {
                        WasmEvent::Request(rq) => {
                            let rq = match store.data_mut().http().table.delete(rq) {
                                Ok(rq) => rq,
                                Err(e) => {
                                    error!("Failed to take request from plugin table: {}", e);
                                    return Ok(plain_response(
                                        StatusCode::INTERNAL_SERVER_ERROR,
                                        "Failed to process plugin request",
                                    ));
                                }
                            };
                            request_ctx = CelRequest::from(&rq);
                            let (rq, _io) = match rq.into_http(&mut store, async { Ok(()) }) {
                                Ok(v) => v,
                                Err(e) => {
                                    error!("Failed to convert plugin request to http: {}", e);
                                    return Ok(plain_response(
                                        StatusCode::INTERNAL_SERVER_ERROR,
                                        "Failed to process plugin request",
                                    ));
                                }
                            };

                            let rq = rq.map(|b| {
                                keep_store_driven(
                                    store,
                                    b.map_err(wasi_error_to_code).boxed_unsync(),
                                )
                            });
                            let rq: Result<reqwest::Request, ProxyError> =
                                convert_hyper_boxed_body_to_reqwest_request(rq, &upstream);
                            match rq {
                                Ok(rq) => perform_upstream(&upstream, rq).await,
                                // The request a plugin returned: its error
                                // text is the plugin's, so it goes to the
                                // log, not to the page.
                                Err(err) => {
                                    error!("Failed to convert a plugin's request: {err}");
                                    plain_response(
                                        StatusCode::BAD_REQUEST,
                                        "witmproxy: the request could not be forwarded.\n",
                                    )
                                }
                            }
                        }
                        WasmEvent::Response(WasiContextualResponse { response, .. }) => {
                            let response = match store.data_mut().http().table.delete(response) {
                                Ok(r) => r,
                                Err(e) => {
                                    error!("Failed to take response from plugin table: {}", e);
                                    return Ok(plain_response(
                                        StatusCode::INTERNAL_SERVER_ERROR,
                                        "Failed to process plugin response",
                                    ));
                                }
                            };
                            match response.into_http(&mut store, async { Ok(()) }) {
                                Ok(response) => response.map(|b| {
                                    keep_store_driven(
                                        store,
                                        b.map_err(wasi_error_to_code).boxed_unsync(),
                                    )
                                }),
                                Err(e) => {
                                    error!("Failed to convert plugin response to http: {}", e);
                                    return Ok(plain_response(
                                        StatusCode::INTERNAL_SERVER_ERROR,
                                        "Failed to process plugin response",
                                    ));
                                }
                            }
                        }
                        _ => plain_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "Unexpected event data type from plugin",
                        ),
                    },
                };

                let upstream_elapsed = upstream_start.elapsed();
                debug!(
                    "🕐 INITIAL_RESPONSE obtained in {:?}, proceeding to response event handling",
                    upstream_elapsed
                );

                let response_event_start = std::time::Instant::now();
                let handled_response = if let Some(registry) = &plugin_registry {
                    let (response, _io) = WasiResponse::from_http(
                        wasmtime_wasi_http::default_hooks(),
                        initial_response,
                    );
                    let contextual_response = ContextualResponse {
                        request: request_ctx.clone().into(),
                        response,
                    };
                    registry
                        .handle_event_from(Box::new(contextual_response), &tenant, Some(&origin))
                        .await
                } else {
                    // No plugin registry, just return the initial response
                    return Ok(initial_response);
                };

                let response_event_elapsed = response_event_start.elapsed();
                debug!(
                    "🕐 RESPONSE_EVENT handled in {:?}, checking for specific content-type handling",
                    response_event_elapsed
                );

                // Check response content-type for content-specific handling
                let (content, plugin_store) = if let Some(registry) = &plugin_registry {
                    let (response, mut store) = match handled_response {
                        Ok((event_data, store)) => match event_data {
                            WasmEvent::Response(WasiContextualResponse { response, .. }) => {
                                (response, store)
                            }
                            _ => {
                                return Ok(plain_response(
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    "Unexpected event data type from plugin",
                                ));
                            }
                        },
                        Err(e) => return Ok(plugin_refusal("response", &e)),
                    };
                    let response = match store.data_mut().http().table.delete(response) {
                        Ok(r) => r,
                        Err(e) => {
                            error!("Failed to take response from plugin table: {}", e);
                            return Ok(plain_response(
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "Failed to process plugin response",
                            ));
                        }
                    };
                    let content_type = response.content_type();

                    // Check if this response should have content that plugins should process
                    // Only process 2xx success responses (except 204 No Content)
                    // Skip: 1xx informational, 204 No Content, 3xx redirects, 4xx client errors, 5xx server errors
                    let should_process_content = matches!(
                        response.status.as_u16(),
                        // Only 2xx success responses (except 204 No Content)
                        200..=203 | 205..=299
                    );

                    debug!("Content type for InboundContent: {}", content_type);
                    let response = match response.into_http(&mut store, async { Ok(()) }) {
                        Ok(r) => r,
                        Err(e) => {
                            error!("Failed to convert plugin response to http: {}", e);
                            return Ok(plain_response(
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "Failed to process plugin response",
                            ));
                        }
                    };
                    let (parts, body) = response.into_parts();
                    let body = body.map_err(wasi_error_to_code).boxed_unsync();
                    let content = match InboundContent::new(
                        parts,
                        content_type.clone(),
                        body,
                        request_ctx.into(),
                    ) {
                        Ok(c) => c,
                        Err(e) => {
                            error!("Failed to build inbound content: {}", e);
                            return Ok(plain_response(
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "Failed to process response content",
                            ));
                        }
                    };
                    // Skip content event processing if:
                    // 1. The body was passed through untouched because its
                    //    Content-Encoding is unsupported (forward it unmodified
                    //    rather than tearing down the connection).
                    // 2. Content-type is unknown (no Content-Type header).
                    // 3. Response status indicates content should not be processed by
                    //    plugins (only 2xx success responses, excluding 204 No Content).
                    if content.is_passthrough()
                        || content_type.eq("unknown")
                        || !should_process_content
                    {
                        debug!(
                            "Skipping InboundContent event processing (passthrough={}, content_type={}, should_process_content={})",
                            content.is_passthrough(),
                            content_type,
                            should_process_content
                        );
                        (content, None)
                    } else {
                        let content = Box::new(content) as Box<dyn Event>;
                        debug!(
                            "Created InboundContent event with content-type: {}",
                            content_type
                        );
                        let start_handle = std::time::Instant::now();
                        let (event, mut store) = match registry
                            .handle_event_from(content, &tenant, Some(&origin))
                            .await
                        {
                            Ok(v) => v,
                            Err(e) => return Ok(plugin_refusal("content", &e)),
                        };
                        debug!(
                            "InboundContent event handled in {:?}",
                            start_handle.elapsed()
                        );

                        match event {
                            WasmEvent::InboundContent(content_resource) => {
                                let content = match store.data_mut().table.delete(content_resource)
                                {
                                    Ok(c) => c,
                                    Err(e) => {
                                        error!("Failed to take content from plugin table: {}", e);
                                        return Ok(plain_response(
                                            StatusCode::INTERNAL_SERVER_ERROR,
                                            "Failed to process response content",
                                        ));
                                    }
                                };
                                (content, Some(store))
                            }
                            _ => {
                                return Ok(plain_response(
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    "Unexpected event data type from plugin",
                                ));
                            }
                        }
                    }
                } else {
                    // No plugin registry: nothing to hand the content to.
                    return Ok(plain_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Content handling reached without a plugin registry",
                    ));
                };

                let content_handling_elapsed = service_fn_start.elapsed()
                    - request_event_elapsed
                    - upstream_elapsed
                    - response_event_elapsed;
                debug!(
                    "🕐 CONTENT_HANDLING completed in {:?}",
                    content_handling_elapsed
                );
                debug!("Converting final InboundContent to HTTP response");

                match content.into_response() {
                    Ok(response) => {
                        // If plugins processed content, their WASM subtasks may still
                        // be streaming body data. Keep the store alive in a background
                        // run_concurrent context so subtasks can make progress until
                        // the response body is fully consumed.
                        if let Some(mut store) = plugin_store {
                            let (body_done_tx, body_done_rx) =
                                tokio::sync::oneshot::channel::<()>();
                            let (parts, body) = response.into_parts();
                            let wrapped_body =
                                crate::proxy::utils::BodyWithSignal::new(body, body_done_tx);
                            let response = Response::from_parts(parts, wrapped_body.boxed_unsync());
                            tokio::spawn(async move {
                                let driven = store
                                    .run_concurrent(async move |_| {
                                        let _ = body_done_rx.await;
                                    })
                                    .await;
                                if let Err(err) = driven {
                                    warn!("a plugin failed while its body was being sent: {err:#}");
                                }
                            });
                            Ok(response)
                        } else {
                            Ok(response)
                        }
                    }
                    Err(err) => {
                        error!("Error getting streaming response: {}", err);
                        Ok(plain_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "witmproxy: the response could not be built.\n",
                        ))
                    }
                }
            }
        })
    };

    // Serve the single TLS connection
    if let Err(e) = auto.serve_connection(TokioIo::new(tls), svc).await {
        if is_closed(&e) {
            debug!("TLS connection closed: {}", e);
        } else {
            warn!("TLS connection error: {}", e);
        }
    }

    Ok(())
}
