// SPDX-License-Identifier: AGPL-3.0-only
use super::{AppState, download_certificate, index_page};
use crate::cert::CertificateAuthority;
use crate::config::AppConfig;
use crate::plugins::registry::PluginRegistry;
use crate::proxy::egress::Egress;
use crate::proxy::tenant_resolver::TenantResolver;
use crate::web::local_operator::LocalOperator;
use crate::web::{acl_middleware::acl_check, auth::jwt_auth, auth_endpoints, management};
use anyhow::Result;
use rust_embed::RustEmbed;
use salvo::Writer;
use salvo::conn::rustls::{Keycert, RustlsConfig};
use salvo::cors::{AllowHeaders, AllowMethods, AllowOrigin, Cors};
use salvo::oapi::endpoint;
use salvo::oapi::extract::{FormFile, PathParam, QueryParam};
use salvo::prelude::ForceHttps;
use salvo::serve_static::static_embed;
use salvo::server::ServerHandle;
use salvo::{Depot, Listener, Server, affix_state};
use salvo::{Router, conn::TcpListener, oapi::OpenApi, prelude::SwaggerUi};
use sqlx::SqlitePool;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::fs;
use tokio::sync::{Notify, RwLock};
use tracing::warn;

pub struct WebServer {
    listen_addr: Option<SocketAddr>,
    ca: CertificateAuthority,
    plugin_registry: Option<Arc<PluginRegistry>>,
    config: AppConfig,
    config_path: Option<std::path::PathBuf>,
    db_pool: Option<SqlitePool>,
    /// The proxy's tenant resolver, so a management edit to a tenant or its
    /// addresses reaches the resolver's cache at once rather than when the
    /// cache expires.
    tenant_resolver: Option<Arc<dyn TenantResolver>>,
    /// The proxy's policy stack, which the tenant policy endpoints edit.
    egress: Option<Arc<Egress>>,
    /// The token the local `witm` CLI presents instead of a login, when the
    /// proxy issued one (see [`crate::web::local_operator`]).
    local_operator: Option<LocalOperator>,
    shutdown_notify: Arc<Notify>,
    handle: Option<ServerHandle>,
}

#[derive(RustEmbed)]
#[folder = "web-ui/static"]
struct Assets;

impl WebServer {
    pub fn new(
        ca: CertificateAuthority,
        plugin_registry: Option<Arc<PluginRegistry>>,
        config: AppConfig,
    ) -> Self {
        Self {
            listen_addr: None,
            ca,
            config,
            config_path: None,
            plugin_registry,
            db_pool: None,
            tenant_resolver: None,
            egress: None,
            local_operator: None,
            shutdown_notify: Arc::new(Notify::new()),
            handle: None,
        }
    }

    /// Give the management API the proxy's policy stack, so a tenant policy
    /// set here binds the proxy's next dial.
    pub fn with_egress(mut self, egress: Arc<Egress>) -> Self {
        self.egress = Some(egress);
        self
    }

    /// Set the database pool for management API endpoints.
    pub fn with_db_pool(mut self, pool: SqlitePool) -> Self {
        self.db_pool = Some(pool);
        self
    }

    /// Give the management API the proxy's tenant resolver, so changes to
    /// tenants and their addresses take effect on the next connection.
    pub fn with_tenant_resolver(mut self, resolver: Arc<dyn TenantResolver>) -> Self {
        self.tenant_resolver = Some(resolver);
        self
    }

    /// Accept `operator`'s token as the bearer of its admin account (the
    /// local CLI's way in without a login).
    pub fn with_local_operator(mut self, operator: LocalOperator) -> Self {
        self.local_operator = Some(operator);
        self
    }

    /// Set the config file path so the management API can persist changes.
    pub fn with_config_path(mut self, path: std::path::PathBuf) -> Self {
        self.config_path = Some(path);
        self
    }

    /// Returns the actual bound listen address, if the server has been started
    pub fn listen_addr(&self) -> Option<SocketAddr> {
        self.listen_addr
    }

    /// Starts the server: binds the listener and spawns the accept loop.
    /// Returns immediately once the listener is bound.
    pub async fn start(&mut self) -> Result<()> {
        // Determine the bind address: use configured address or default to OS-assigned port
        let bind_addr: SocketAddr = if let Some(ref addr_str) = self.config.web.web_bind_addr {
            addr_str
                .parse()
                .map_err(|e| anyhow::anyhow!("Invalid web bind address: {}", e))?
        } else {
            std::net::SocketAddr::from(([127, 0, 0, 1], 0))
        };

        let state = AppState {
            ca: self.ca.clone(),
            plugin_registry: self.plugin_registry.clone(),
        };

        // Cap request bodies at 64 MiB. The largest legitimate body is a plugin
        // upload (a WASM component, a few MB); the previous 1 GiB ceiling let a
        // single unauthenticated client exhaust memory.
        salvo::http::request::set_global_secure_max_size(64 * 1024 * 1024);

        // Build TLS config: use user-provided cert/key if available,
        // otherwise generate one from our CA (e.g. for localhost dev).
        // User-provided certs are useful with `tailscale cert` which
        // produces publicly-trusted certs for your Tailscale hostname.
        let rustls = if let (Some(cert_path), Some(key_path)) = (
            &self.config.web.web_tls_cert_path,
            &self.config.web.web_tls_key_path,
        ) {
            let cert_pem = std::fs::read(cert_path)
                .map_err(|e| anyhow::anyhow!("Failed to read TLS cert {:?}: {}", cert_path, e))?;
            let key_pem = std::fs::read(key_path)
                .map_err(|e| anyhow::anyhow!("Failed to read TLS key {:?}: {}", key_path, e))?;
            RustlsConfig::new(Keycert::new().cert(cert_pem).key(key_pem))
        } else {
            let server_cert = self.ca.get_certificate_for_domain("127.0.0.1").await?;
            let ca_cert_pem = self.ca.get_root_certificate_pem()?;
            let cert_chain = format!("{}\n{}", server_cert.pem_cert, ca_cert_pem);
            RustlsConfig::new(
                Keycert::new()
                    .cert(cert_chain.as_bytes().to_vec())
                    .key(server_cert.pem_key.as_bytes().to_vec()),
            )
        };

        let acceptor = TcpListener::new(bind_addr).rustls(rustls).bind().await;
        // Store the actual bound address
        let listen_addr = acceptor.inner().local_addr()?;
        self.listen_addr = Some(listen_addr);
        let cors = Cors::new()
            .allow_origin(AllowOrigin::any())
            .allow_methods(AllowMethods::any())
            .allow_headers(AllowHeaders::any())
            .into_handler();

        let mut app = Router::new()
            .hoop(ForceHttps::new().https_port(listen_addr.port()))
            // Not on a ticket's page (critique finding 5): a leaked ticket
            // URL must not be readable by a web page of any origin.
            .hoop_when(cors, |req, _| {
                !req.uri()
                    .path()
                    .starts_with(crate::web::plugin_pages::TICKET_PREFIX)
            })
            .hoop(affix_state::inject(state))
            .push(Router::with_path("/").get(index_page))
            .push(Router::with_path("/cert").get(download_certificate))
            .push(
                Router::with_path("/api/health")
                    .get(health_check)
                    .options(preflight),
            )
            // Static assets
            .push(Router::with_path("/static/{*path}").get(static_embed::<Assets>()));

        // Auth + app config are always available (unlike the optional DB pool) and
        // are needed by the JWT/ACL hoops, so inject them unconditionally. This
        // lets plugin management work even when the web server has no DB pool of
        // its own — the plugin registry carries its own database.
        //
        // The AppConfig is injected as a shared `Arc<RwLock<_>>` so the management
        // API's GET/PUT operate on the *running* process's config: PUT updates it
        // in place (and persists), and a subsequent GET reflects the change,
        // rather than each request seeing a private startup snapshot.
        let shared_config = Arc::new(RwLock::new(self.config.clone()));
        app = app
            .hoop(affix_state::inject(self.config.auth.clone()))
            .hoop(affix_state::inject(shared_config))
            .hoop(affix_state::inject(management::ConfigPath(
                self.config_path.clone().unwrap_or_default(),
            )));
        if let Some(ref pool) = self.db_pool {
            app = app.hoop(affix_state::inject(pool.clone()));
        }
        if let Some(ref resolver) = self.tenant_resolver {
            app = app.hoop(affix_state::inject(Arc::clone(resolver)));
        }
        if let Some(ref egress) = self.egress {
            app = app.hoop(affix_state::inject(Arc::clone(egress)));
        }
        if let Some(ref operator) = self.local_operator {
            app = app.hoop(affix_state::inject(operator.clone()));
        }

        // Global plugin-management routes only need the plugin registry (already
        // in AppState), not the web DB pool — register them whenever the plugin
        // system is enabled, regardless of whether a DB pool was provided.
        if self.plugin_registry.is_some() {
            // Plugin pages in a browser: their tickets, alive in memory
            // only, and the route a ticket's URL opens (`plugin_pages`).
            app = app
                .hoop(affix_state::inject(Arc::new(
                    crate::web::plugin_pages::Tickets::default(),
                )))
                .push(crate::web::plugin_pages::ticket_route());
            let plugin_router = Router::new()
                .hoop(jwt_auth)
                .hoop(acl_check)
                .push(
                    Router::with_path("/api/plugins")
                        .get(list_plugins)
                        .post(upsert_plugin)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/plugins/{namespace}/{name}/enabled")
                        .put(set_plugin_enabled)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/plugins/{namespace}/{name}/config")
                        .put(set_plugin_config)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/plugins/{namespace}/{name}/recovery")
                        .put(set_plugin_recovery)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/plugins/{namespace}/{name}/breaker/reset")
                        .post(reset_plugin_breaker)
                        .options(preflight),
                )
                // A plugin's pages (`plugin_pages`): an admin resource like
                // the rest, so behind the same hoops.
                .push(crate::web::plugin_pages::authenticated_routes())
                .push(
                    Router::with_path("/api/plugins/{namespace}/{name}")
                        .delete(delete_plugin)
                        .options(preflight),
                );
            app = app.push(plugin_router);
        }

        // Auth endpoints and tenant/group/config management need the DB pool.
        if self.db_pool.is_some() {
            // Auth endpoints (unauthenticated, but need db pool + auth config)
            app = app
                .push(
                    Router::with_path("/api/auth/register")
                        .post(auth_endpoints::register)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/auth/login")
                        .post(auth_endpoints::login)
                        .options(preflight),
                );

            // Management endpoints (JWT + ACL protected)
            // Routes ordered most-specific first to avoid prefix-matching issues
            let manage_router = Router::new()
                .hoop(jwt_auth)
                .hoop(acl_check)
                .push(
                    Router::with_path("/api/manage/groups/{id}/permissions/{permission_id}")
                        .delete(management::remove_group_permission)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/groups/{id}/permissions")
                        .get(management::list_group_permissions)
                        .post(management::add_group_permission)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/groups/{id}/members")
                        .get(management::list_group_members)
                        .post(management::add_group_member)
                        .delete(management::remove_group_member)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/tenants/{id}/plugins/{ns}/{name}/enabled")
                        .put(management::set_tenant_plugin_enabled)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/tenants/{id}/plugins/{ns}/{name}/config")
                        .put(management::set_tenant_plugin_config)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/tenants/{id}/ip-mappings")
                        .get(management::list_ip_mappings)
                        .post(management::add_ip_mapping)
                        .delete(management::remove_ip_mapping)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/tenants/{id}/policy")
                        .get(management::get_tenant_policy)
                        .put(management::set_tenant_policy)
                        .delete(management::delete_tenant_policy)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/groups/{id}")
                        .delete(management::delete_group)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/tenants/{id}")
                        .get(management::get_tenant)
                        .put(management::update_tenant)
                        .delete(management::delete_tenant)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/groups")
                        .get(management::list_groups)
                        .post(management::create_group)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/tenants")
                        .get(management::list_tenants)
                        .post(management::create_tenant)
                        .options(preflight),
                )
                .push(
                    Router::with_path("/api/manage/config")
                        .get(management::get_config)
                        .put(management::update_config)
                        .options(preflight),
                );

            app = app.push(manage_router);
        }

        let doc = OpenApi::new("witmproxy", env!("CARGO_PKG_VERSION"))
            .merge_router(&app)
            .add_security_scheme(
                "bearer",
                salvo::oapi::security::SecurityScheme::Http(
                    salvo::oapi::security::Http::new(salvo::oapi::security::HttpAuthScheme::Bearer)
                        .bearer_format("JWT")
                        .description(
                            "JWT token obtained from /api/auth/login or /api/auth/register",
                        ),
                ),
            );
        let app = app
            .unshift(doc.into_router("/api/docs/openapi.json"))
            .unshift(SwaggerUi::new("/api/docs/openapi.json").into_router("/swagger"));

        let did_shutdown = self.shutdown_notify.clone();
        let server = Server::new(acceptor);
        self.handle = Some(server.handle());

        tokio::spawn(async move {
            server.serve(app).await;
            did_shutdown.notify_waiters();
        });

        Ok(())
    }

    /// Returns a future that resolves when the server stops.
    pub async fn join(&self) {
        self.shutdown_notify.notified().await;
    }

    pub async fn shutdown(&self) {
        self.shutdown_notify.notify_waiters();

        if let Some(handle) = &self.handle {
            handle.stop_graceful(None);
        }
    }
}

/// Responds to CORS preflight OPTIONS requests with 204 No Content.
/// The CORS hoop adds the Access-Control-Allow-* headers automatically.
#[endpoint]
pub(crate) async fn preflight(res: &mut salvo::Response) {
    res.status_code(salvo::http::StatusCode::NO_CONTENT);
}

#[endpoint(status_codes(200))]
async fn health_check() -> &'static str {
    "OK"
}

// Plugin management endpoints

#[derive(serde::Serialize)]
struct PluginSummary {
    namespace: String,
    name: String,
    version: String,
    author: String,
    description: String,
    license: String,
    url: String,
    enabled: bool,
    capabilities: Vec<PluginCapSummary>,
    /// What happens when the plugin fails: each setting resolved, and
    /// marked set for this plugin or inherited.
    recovery: crate::plugins::limits::RecoveryView,
    /// The plugin's tripped breakers the caller may see (its own tenant's,
    /// or those of tenants it may read).
    breaker: Vec<crate::plugins::breaker::TrippedView>,
}

#[derive(serde::Serialize)]
struct PluginCapSummary {
    kind: String,
    /// The scope's event clause (`ezco:ezcap/types.scope.when`).
    when: String,
    /// The scope's per-call clause (`ezco:ezcap/types.scope.allow`).
    allow: String,
    /// Whether it admits anything now: with icanhaz, what witmproxy's copy
    /// of the daemon's grants says at this moment.
    granted: bool,
    /// With icanhaz: where the decision stands (`held at icanhaz`, `not held
    /// at icanhaz`, or why witmproxy's copy is not trusted now).
    #[serde(skip_serializing_if = "Option::is_none")]
    held: Option<String>,
}

#[endpoint(security(("bearer" = [])), status_codes(200, 401, 403, 500))]
async fn list_plugins(depot: &mut Depot, res: &mut salvo::Response) {
    let registry = if let Ok(state) = depot.obtain::<AppState>() {
        state.plugin_registry.clone()
    } else {
        warn!("Failed to obtain AppState in list_plugins");
        res.status_code(salvo::http::StatusCode::INTERNAL_SERVER_ERROR);
        res.render(salvo::writing::Text::Plain("Internal server error"));
        return;
    };

    let visible = BreakerScope::of(depot);
    if let Some(registry) = registry {
        let plugins = registry.plugins();
        let plugins: Vec<PluginSummary> = plugins
            .values()
            .map(|p| PluginSummary {
                namespace: p.namespace.clone(),
                name: p.name.clone(),
                version: p.version.clone(),
                author: p.author.clone(),
                description: p.description.clone(),
                license: p.license.clone(),
                url: p.url.clone(),
                enabled: p.enabled,
                capabilities: p
                    .capabilities
                    .iter()
                    .map(|c| {
                        let (granted, held) = registry.capability_status(p, c);
                        PluginCapSummary {
                            kind: c.inner.kind.to_string(),
                            when: c.inner.scope.when.clone(),
                            allow: c.inner.scope.allow.clone(),
                            granted,
                            held,
                        }
                    })
                    .collect(),
                recovery: crate::plugins::limits::RecoveryView::of(
                    &registry.overrides_of(p),
                    registry.global_limits(),
                ),
                breaker: registry.breakers().tripped_where(
                    &p.id(),
                    std::time::Instant::now(),
                    |tenant| visible.sees(tenant),
                ),
            })
            .collect();
        res.status_code(salvo::http::StatusCode::OK);
        res.render(salvo::writing::Json(plugins));
    } else {
        res.status_code(salvo::http::StatusCode::OK);
        res.render(salvo::writing::Json(Vec::<PluginSummary>::new()));
    }
}

/// POST /api/plugins -- install or update a plugin from its signed
/// component. `recovery` (`fail-open`, `fail-closed`) and `breaker` (`on`,
/// `off`) set its recovery policy from the start, over whatever it had
/// (an update keeps its other settings).
#[endpoint(security(("bearer" = [])), status_codes(200, 400, 401, 403, 409, 500))]
async fn upsert_plugin(
    file: FormFile,
    recovery: QueryParam<String, false>,
    breaker: QueryParam<String, false>,
    clear_limits: QueryParam<bool, false>,
    req: &mut salvo::Request,
    depot: &mut Depot,
    res: &mut salvo::Response,
) {
    let change = match crate::plugins::limits::RecoveryChange::parse_for_install(
        &crate::plugins::limits::RecoveryWords {
            mode: recovery.as_deref(),
            breaker: breaker.as_deref(),
            ..Default::default()
        },
    ) {
        Ok(change) => change,
        Err(why) => {
            res.status_code(salvo::http::StatusCode::BAD_REQUEST);
            res.render(salvo::writing::Text::Plain(why));
            return;
        }
    };
    let registry = if let Ok(state) = depot.obtain::<AppState>() {
        state.plugin_registry.clone()
    } else {
        warn!("Failed to obtain AppState in upsert_plugin");
        res.status_code(salvo::http::StatusCode::INTERNAL_SERVER_ERROR);
        res.render(salvo::writing::Text::Plain("Internal server error"));
        return;
    };

    let registry = if let Some(r) = registry {
        r
    } else {
        res.status_code(salvo::http::StatusCode::BAD_REQUEST);
        res.render(salvo::writing::Text::Plain("Plugin system is disabled"));
        return;
    };

    // Extract optional expected public key from header (hex-encoded)
    let expected_key = req
        .headers()
        .get("X-Expected-Public-Key")
        .and_then(|v| v.to_str().ok())
        .and_then(|hex_str| hex::decode(hex_str).ok());

    let bytes = match fs::read(file.path()).await {
        Ok(b) => b,
        Err(e) => {
            warn!("Failed to read uploaded file: {}", e);
            res.status_code(salvo::http::StatusCode::INTERNAL_SERVER_ERROR);
            res.render(salvo::writing::Text::Plain(format!(
                "Failed to read uploaded file: {}",
                e
            )));
            return;
        }
    };

    let mut plugin = match registry
        .plugin_from_component_with_key(bytes, expected_key.as_deref())
        .await
    {
        Ok(p) => p,
        Err(e) => {
            // `{:#}`: the cause too, which for a signature is the one
            // sentence that says what is wrong with it.
            warn!("Failed to parse plugin: {:#}", e);
            res.status_code(salvo::http::StatusCode::BAD_REQUEST);
            res.render(salvo::writing::Text::Plain(format!(
                "Failed to parse plugin: {:#}",
                e
            )));
            return;
        }
    };
    // What it gets of what it wants: the human's call at the icanhaz tray app
    // when one is configured, everything as proposed otherwise.
    if let Err(e) = registry.consent_for(&mut plugin).await {
        warn!("Consent for plugin failed: {}", e);
        // Parsing compiled its scopes into the grant store; a plugin that is
        // not installed holds nothing there.
        registry.discard_plugin(plugin).await;
        res.status_code(salvo::http::StatusCode::BAD_GATEWAY);
        res.render(salvo::writing::Text::Plain(format!(
            "Could not decide the plugin's capabilities: {}",
            e
        )));
        return;
    }

    // The policy asked for goes over what an earlier install of the same
    // publisher stored (the registry merges it), in the row the install
    // writes: no event runs under the global policy first.
    change.apply(&mut plugin.limits);
    let plugin_id = plugin.id();

    // What was granted, said (m70): in a daemon witmproxy owns the install
    // is the consent, so the operator sees what that consent was.
    let decided = crate::plugins::decisions::decision_lines(&plugin, registry.mirror().is_some());
    let clear_limits = clear_limits.into_inner().unwrap_or(false);
    let result = registry.register_plugin_with(plugin, clear_limits).await;
    match result {
        Ok(installed) => {
            let mut said = format!("Plugin added/updated successfully\n{}", decided.join("\n"));
            if installed.dropped_overrides {
                said.push('\n');
                said.push_str(crate::plugins::registry::DROPPED_OVERRIDES_NOTICE);
            }
            let fails_open = registry.plugins().get(&plugin_id).is_some_and(|p| {
                registry
                    .overrides_of(p)
                    .resolve(registry.global_limits())
                    .recovery
                    == crate::plugins::limits::RecoveryPolicy::FailOpen
            });
            if fails_open {
                said.push('\n');
                said.push_str(crate::plugins::limits::FAIL_OPEN_NOTICE);
            }
            res.status_code(salvo::http::StatusCode::OK);
            res.render(salvo::writing::Text::Plain(said));
        }
        Err(e) => {
            if let Some(malformed) =
                e.downcast_ref::<crate::plugins::registry::MalformedStoredLimits>()
            {
                res.status_code(salvo::http::StatusCode::CONFLICT);
                res.render(salvo::writing::Text::Plain(malformed.0.clone()));
                return;
            }
            warn!("Failed to add/update plugin: {e:#}");
            res.status_code(salvo::http::StatusCode::INTERNAL_SERVER_ERROR);
            res.render(salvo::writing::Text::Plain("Failed to add/update plugin"));
        }
    }
}

#[endpoint(security(("bearer" = [])), status_codes(200, 401, 403, 404, 500))]
async fn delete_plugin(
    namespace: PathParam<String>,
    name: PathParam<String>,
    depot: &mut Depot,
    res: &mut salvo::Response,
) {
    let registry = if let Ok(state) = depot.obtain::<AppState>() {
        state.plugin_registry.clone()
    } else {
        warn!("Failed to obtain AppState in delete_plugin");
        res.status_code(salvo::http::StatusCode::INTERNAL_SERVER_ERROR);
        res.render(salvo::writing::Text::Plain("Internal server error"));
        return;
    };

    let registry = if let Some(r) = registry {
        r
    } else {
        res.status_code(salvo::http::StatusCode::BAD_REQUEST);
        res.render(salvo::writing::Text::Plain("Plugin system is disabled"));
        return;
    };

    match registry
        .remove_plugin(&name.into_inner(), Some(&namespace.into_inner()))
        .await
    {
        Ok(removed) => {
            if removed.is_empty() {
                res.status_code(salvo::http::StatusCode::NOT_FOUND);
                res.render(salvo::writing::Text::Plain("Plugin not found"));
            } else {
                res.status_code(salvo::http::StatusCode::OK);
                res.render(salvo::writing::Text::Plain("Plugin removed successfully"));
            }
        }
        Err(e) => {
            warn!("Failed to remove plugin: {}", e);
            res.status_code(salvo::http::StatusCode::INTERNAL_SERVER_ERROR);
            res.render(salvo::writing::Text::Plain(format!(
                "Failed to remove plugin: {}",
                e
            )));
        }
    }
}

#[derive(serde::Deserialize, salvo::oapi::ToSchema)]
struct SetPluginEnabledBody {
    enabled: bool,
}

/// PUT /api/plugins/{namespace}/{name}/enabled -- toggle global plugin enabled state.
#[endpoint(security(("bearer" = [])), status_codes(200, 400, 401, 403, 404, 500))]
async fn set_plugin_enabled(
    namespace: PathParam<String>,
    name: PathParam<String>,
    body: salvo::oapi::extract::JsonBody<SetPluginEnabledBody>,
    depot: &mut Depot,
) -> Result<&'static str, salvo::http::StatusError> {
    let registry = depot
        .obtain::<AppState>()
        .map(|s| s.plugin_registry.clone())
        .map_err(|e| crate::web::internal_error("Internal server error", e))?;

    let registry = registry.ok_or_else(|| {
        salvo::http::StatusError::bad_request().brief("Plugin system is disabled")
    })?;

    let ns = namespace.into_inner();
    let plugin_name = name.into_inner();
    let enabled = body.into_inner().enabled;

    match registry
        .set_plugin_enabled(&ns, &plugin_name, enabled)
        .await
    {
        Ok(true) => Ok(if enabled {
            "Plugin enabled"
        } else {
            "Plugin disabled"
        }),
        Ok(false) => Err(salvo::http::StatusError::not_found().brief("Plugin not found")),
        Err(e) => {
            warn!("Failed to set plugin enabled state: {}", e);
            Err(salvo::http::StatusError::internal_server_error()
                .brief("Failed to update plugin enabled state"))
        }
    }
}

/// PUT /api/plugins/{namespace}/{name}/config -- set the plugin's
/// configuration for everyone: the values its anonymous (untenanted) traffic
/// is handled with, and what a tenant's own configuration overrides. Each
/// value is typed as the plugin declares the input; one it does not declare
/// is refused. Takes effect on the next event.
#[endpoint(security(("bearer" = [])), status_codes(200, 400, 401, 403, 404, 500))]
async fn set_plugin_config(
    namespace: PathParam<String>,
    name: PathParam<String>,
    body: salvo::oapi::extract::JsonBody<management::SetPluginConfigRequest>,
    depot: &mut Depot,
) -> Result<&'static str, salvo::http::StatusError> {
    let registry = depot
        .obtain::<AppState>()
        .map(|s| s.plugin_registry.clone())
        .map_err(|e| crate::web::internal_error("Internal server error", e))?;
    let registry = registry.ok_or_else(|| {
        salvo::http::StatusError::bad_request().brief("Plugin system is disabled")
    })?;

    let ns = namespace.into_inner();
    let plugin_name = name.into_inner();
    let values: Vec<(String, String)> = body.into_inner().config.into_iter().collect();

    match registry
        .set_plugin_configuration(&ns, &plugin_name, &values)
        .await
    {
        Ok(crate::plugins::registry::Configured::Updated) => Ok("Plugin configuration updated"),
        Ok(crate::plugins::registry::Configured::NoSuchPlugin) => {
            Err(salvo::http::StatusError::not_found().brief("Plugin not found"))
        }
        Ok(crate::plugins::registry::Configured::Refused(why)) => {
            Err(salvo::http::StatusError::bad_request().brief(why))
        }
        Err(e) => {
            warn!("Failed to set plugin configuration: {}", e);
            Err(salvo::http::StatusError::internal_server_error()
                .brief("Failed to update plugin configuration"))
        }
    }
}

/// The body of `PUT /api/plugins/{namespace}/{name}/recovery`. Each field
/// is optional: absent leaves the setting as it is, `inherit` returns it to
/// the global value. Numbers may be given as numbers or strings.
#[derive(Debug, Default, serde::Deserialize, salvo::oapi::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct SetPluginRecoveryBody {
    /// `fail-open`, `fail-closed` or `inherit`.
    #[serde(default, deserialize_with = "word")]
    mode: Option<String>,
    /// Bytes of one event a recording may hold (`0`: unbounded), or `inherit`.
    #[serde(default, deserialize_with = "word")]
    buffer_bytes: Option<String>,
    /// `on`, `off` or `inherit`.
    #[serde(default, deserialize_with = "word")]
    breaker: Option<String>,
    /// At least 1, or `inherit`.
    #[serde(default, deserialize_with = "word")]
    breaker_failures: Option<String>,
    /// At least 1, or `inherit`.
    #[serde(default, deserialize_with = "word")]
    breaker_window_secs: Option<String>,
    /// At least 1, `manual`, or `inherit`.
    #[serde(default, deserialize_with = "word")]
    breaker_cooldown_secs: Option<String>,
    /// Replace the stored overrides with this change alone: for a stored
    /// row that does not parse, which is otherwise not written over (409).
    #[serde(default)]
    clear_limits: Option<bool>,
}

/// A string, or a number read as its digits.
fn word<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    #[derive(serde::Deserialize)]
    #[serde(untagged)]
    enum Word {
        Text(String),
        Number(u64),
    }
    Ok(
        <Option<Word> as serde::Deserialize>::deserialize(d)?.map(|w| match w {
            Word::Text(t) => t,
            Word::Number(n) => n.to_string(),
        }),
    )
}

/// What `PUT .../recovery` answers: the settings now in force and, for a
/// plugin that now fails open, what that means.
#[derive(serde::Serialize, salvo::oapi::ToSchema)]
struct PluginRecoveryReply {
    recovery: crate::plugins::limits::RecoveryView,
    #[serde(skip_serializing_if = "Option::is_none")]
    notice: Option<&'static str>,
}

/// PUT /api/plugins/{namespace}/{name}/recovery -- set what happens when
/// the plugin fails (its recovery mode, recording cap and breaker). Live
/// at the plugin's next event; the plugin's grants are untouched.
#[endpoint(security(("bearer" = [])), status_codes(200, 400, 401, 403, 404, 409, 500))]
async fn set_plugin_recovery(
    namespace: PathParam<String>,
    name: PathParam<String>,
    body: salvo::oapi::extract::JsonBody<SetPluginRecoveryBody>,
    depot: &mut Depot,
    res: &mut salvo::Response,
) -> Result<(), salvo::http::StatusError> {
    use crate::plugins::limits::{RecoveryChange, RecoveryPolicy, RecoveryView, RecoveryWords};
    let registry = depot
        .obtain::<AppState>()
        .map(|s| s.plugin_registry.clone())
        .map_err(|e| crate::web::internal_error("Internal server error", e))?;
    let registry = registry.ok_or_else(|| {
        salvo::http::StatusError::bad_request().brief("Plugin system is disabled")
    })?;
    let body = body.into_inner();
    let change = RecoveryChange::parse(&RecoveryWords {
        mode: body.mode.as_deref(),
        buffer_bytes: body.buffer_bytes.as_deref(),
        breaker: body.breaker.as_deref(),
        breaker_failures: body.breaker_failures.as_deref(),
        breaker_window_secs: body.breaker_window_secs.as_deref(),
        breaker_cooldown_secs: body.breaker_cooldown_secs.as_deref(),
    })
    .map_err(|why| salvo::http::StatusError::bad_request().brief(why))?;
    let ns = namespace.into_inner();
    let plugin_name = name.into_inner();
    use crate::plugins::registry::StoredChange;
    match registry
        .set_plugin_recovery(
            &ns,
            &plugin_name,
            &change,
            body.clear_limits.unwrap_or(false),
        )
        .await
    {
        Ok(StoredChange::Written(overrides)) => {
            let fails_open =
                overrides.resolve(registry.global_limits()).recovery == RecoveryPolicy::FailOpen;
            res.render(salvo::writing::Json(PluginRecoveryReply {
                recovery: RecoveryView::of(&overrides, registry.global_limits()),
                notice: fails_open.then_some(crate::plugins::limits::FAIL_OPEN_NOTICE),
            }));
            Ok(())
        }
        Ok(StoredChange::NoSuchPlugin) => {
            Err(salvo::http::StatusError::not_found().brief("Plugin not found"))
        }
        Ok(StoredChange::Malformed(why)) => Err(salvo::http::StatusError::conflict().brief(why)),
        Err(e) => Err(crate::web::internal_error(
            "Failed to update the plugin's recovery settings",
            e,
        )),
    }
}

/// Whose breakers a caller of the API may see and reset. A tripped breaker
/// names a host a tenant's users visited: browsing. Its own tenant's, the
/// tenants it may read, and the anonymous traffic's only with read on every
/// tenant. With authentication off (one operator) everything.
struct BreakerScope {
    caller: Option<String>,
    permissions: Option<Vec<crate::acl::Permission>>,
}

impl BreakerScope {
    fn of(depot: &Depot) -> Self {
        Self {
            caller: depot.get::<String>("tenant_id").ok().cloned(),
            permissions: depot
                .get::<Vec<crate::acl::Permission>>("acl_permissions")
                .ok()
                .cloned(),
        }
    }

    fn sees(&self, tenant: Option<&str>) -> bool {
        use crate::acl::{Action, Kind, Resource};
        let Some(permissions) = &self.permissions else {
            return true;
        };
        match tenant {
            Some(t) => {
                self.caller.as_deref() == Some(t)
                    || crate::acl::evaluate(
                        permissions,
                        &Resource::new(Kind::Tenants, Some(t), Action::Read),
                    )
            }
            None => crate::acl::evaluate(permissions, &Resource::all(Kind::Tenants, Action::Read)),
        }
    }
}

/// The body of `POST .../breaker/reset`: one host (as listed), or all.
#[derive(Debug, Default, serde::Deserialize, salvo::oapi::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ResetBreakerBody {
    /// The host as `GET /api/plugins` lists it; absent: every host.
    #[serde(default)]
    host: Option<String>,
}

/// What `POST .../breaker/reset` answers.
#[derive(serde::Serialize, salvo::oapi::ToSchema)]
struct ResetBreakerReply {
    /// Tripped breakers closed (the plugin runs there again).
    closed: usize,
}

/// POST /api/plugins/{namespace}/{name}/breaker/reset -- close the plugin's
/// tripped breakers the caller may see: one host's, or all. The state is
/// in memory; closing means the plugin runs there again.
#[endpoint(security(("bearer" = [])), status_codes(200, 400, 401, 403, 404, 500))]
async fn reset_plugin_breaker(
    namespace: PathParam<String>,
    name: PathParam<String>,
    body: salvo::oapi::extract::JsonBody<ResetBreakerBody>,
    depot: &mut Depot,
    res: &mut salvo::Response,
) -> Result<(), salvo::http::StatusError> {
    let registry = depot
        .obtain::<AppState>()
        .map(|s| s.plugin_registry.clone())
        .map_err(|e| crate::web::internal_error("Internal server error", e))?;
    let registry = registry.ok_or_else(|| {
        salvo::http::StatusError::bad_request().brief("Plugin system is disabled")
    })?;
    let id = format!("{}/{}", namespace.into_inner(), name.into_inner());
    if !registry.plugins().contains_key(&id) {
        return Err(salvo::http::StatusError::not_found().brief("Plugin not found"));
    }
    let scope = BreakerScope::of(depot);
    let host = body.into_inner().host;
    let closed = registry
        .breakers()
        .reset_where(&id, host.as_deref(), |tenant| scope.sees(tenant));
    res.render(salvo::writing::Json(ResetBreakerReply { closed }));
    Ok(())
}

#[cfg(test)]
mod breaker_scope_tests {
    use super::BreakerScope;
    use crate::acl::Permission;

    /// A tripped breaker names a host a tenant's users visited: a caller
    /// sees its own tenant's, those of tenants it may read, and the
    /// anonymous traffic's only with read on every tenant; with
    /// authentication off, everything.
    #[test]
    fn a_caller_sees_only_the_breakers_of_tenants_it_may_read() {
        let alice = BreakerScope {
            caller: Some("alice".into()),
            permissions: Some(vec![
                Permission::parse("grant", "plugins:*:*").expect("a pattern"),
            ]),
        };
        assert!(alice.sees(Some("alice")));
        assert!(!alice.sees(Some("bob")));
        assert!(!alice.sees(None), "anonymous traffic is not alice's");

        let admin = BreakerScope {
            caller: Some("root".into()),
            permissions: Some(vec![
                Permission::parse("grant", "tenants:*:read").expect("a pattern"),
            ]),
        };
        assert!(admin.sees(Some("bob")));
        assert!(admin.sees(None));

        let no_auth = BreakerScope {
            caller: None,
            permissions: None,
        };
        assert!(no_auth.sees(Some("bob")) && no_auth.sees(None));
    }
}
