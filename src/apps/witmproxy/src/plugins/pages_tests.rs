// SPDX-License-Identifier: AGPL-3.0-only
//! Plugin pages (`crate::web::plugin_pages`) against hostile plugins: the
//! adversarial component's `page-*` modes, through the real web server
//! with authentication on.
//!
//! What each test pins is what a hostile plugin's page can and cannot do
//! (`youtube.md`, "Mission 7: plugin pages on the proxy's own origin"):
//! every header of its own dropped, the host's CSP on every answer, its
//! redirects, oversized and wrongly typed bodies and stalls turned into the
//! fixed 502; and what a caller without the bearer, or a plugin without the
//! grant, or another plugin, gets: nothing.
#![allow(clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::db::tenants::{Group, Tenant};
use crate::plugins::adversarial_tests::register_adversarial_events;
use crate::plugins::limits::{LimitOverrides, RecoveryPolicy};
use crate::plugins::registry::PluginRegistry;
use crate::test_utils::{create_ca_and_config, create_plugin_registry};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind;
use crate::web::WebServer;
use crate::web::auth::{Claims, create_token};
use crate::web::plugin_pages::{PAGE_CSP, PAGE_FAILED, PAGE_NOT_FOUND};

const SECRET: &str = "pages-test-secret";

/// A request scope admitting the plugin's pages under `prefix`.
fn pages_under(prefix: &str) -> String {
    format!("request.host() == 'pages.witm.invalid' && request.path().startsWith('{prefix}')")
}

/// The web server over `registry` with authentication on, an admin who
/// may read every plugin, and a bearer for them.
struct Admin {
    client: reqwest::Client,
    base: String,
    token: String,
    /// A bearer for `t-reader` (`plugins:*:read`) and `t-denied`
    /// (`plugins:*:pages`, denied `plugins:test/a:pages`).
    reader: String,
    denied: String,
    /// `t-scoped`: `plugins:*:*` and its own tenant only; and the local
    /// operator's token (account `t-op`, `plugins:*:pages`).
    scoped: String,
    operator: String,
    _operator: (tempfile::TempDir, crate::web::local_operator::IssuedToken),
    /// The web server's CA, as the CLI trusts the local daemon's, and its
    /// DER for a raw TLS client.
    root: reqwest::Certificate,
    root_der: Vec<u8>,
    _server: WebServer,
}

async fn serve(registry: &Arc<PluginRegistry>) -> Admin {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, mut config) = create_ca_and_config().await;
    config.auth.enabled = true;
    config.auth.jwt_secret = Some(SECRET.into());
    config.auth.jwt_issuer = Some("witmproxy".to_string());
    // The registry's database holds the accounts too.
    let pool = registry.db.pool.clone();
    Tenant::create(
        &pool,
        "t-admin",
        "Admin",
        Some("admin@test.com"),
        None,
        None,
        None,
    )
    .await
    .expect("the test fixture works");
    Group::create(&pool, "g-admin", "admins", "")
        .await
        .expect("the test fixture works");
    Group::add_member(&pool, "g-admin", "t-admin")
        .await
        .expect("the test fixture works");
    Group::add_permission(&pool, "p1", "g-admin", "grant", "plugins:*:pages")
        .await
        .expect("a permission");
    // A page is plugin-wide: reading it needs reading every tenant (H7-2).
    Group::add_permission(&pool, "p1t", "g-admin", "grant", "tenants:*:read")
        .await
        .expect("a permission");
    // One tenant's principal with every plugin right: not the operator.
    for (id, group, perms) in [
        (
            "t-scoped",
            "g-scoped",
            &["plugins:*:*", "tenants:t-scoped:read"][..],
        ),
        // The local operator's account, with `pages` only: it is the
        // operator, so it needs no read on the tenants.
        ("t-op", "g-op", &["plugins:*:pages"][..]),
    ] {
        Tenant::create(&pool, id, id, None, None, None, None)
            .await
            .expect("a tenant");
        Group::create(&pool, group, group, "")
            .await
            .expect("a group");
        Group::add_member(&pool, group, id).await.expect("a member");
        for (n, perm) in perms.iter().enumerate() {
            Group::add_permission(&pool, &format!("{group}-{n}"), group, "grant", perm)
                .await
                .expect("a permission");
        }
    }
    // A reader of plugin metadata, which is not reading their pages.
    Tenant::create(
        &pool,
        "t-reader",
        "Reader",
        Some("reader@test.com"),
        None,
        None,
        None,
    )
    .await
    .expect("a tenant");
    Group::create(&pool, "g-reader", "readers", "")
        .await
        .expect("a group");
    Group::add_member(&pool, "g-reader", "t-reader")
        .await
        .expect("a member");
    Group::add_permission(&pool, "p2", "g-reader", "grant", "plugins:*:read")
        .await
        .expect("a permission");
    // One allowed every page but test/a's.
    Tenant::create(
        &pool,
        "t-denied",
        "Denied",
        Some("denied@test.com"),
        None,
        None,
        None,
    )
    .await
    .expect("a tenant");
    Group::create(&pool, "g-denied", "denied", "")
        .await
        .expect("a group");
    Group::add_member(&pool, "g-denied", "t-denied")
        .await
        .expect("a member");
    Group::add_permission(&pool, "p3", "g-denied", "grant", "plugins:*:pages")
        .await
        .expect("a permission");
    Group::add_permission(&pool, "p4", "g-denied", "deny", "plugins:test/a:pages")
        .await
        .expect("a permission");
    Group::add_permission(&pool, "p5", "g-denied", "grant", "tenants:*:read")
        .await
        .expect("a permission");
    let operator_dir = tempfile::tempdir().expect("a directory");
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(operator_dir.path(), std::fs::Permissions::from_mode(0o700))
            .expect("private");
    }
    let (operator, issued) =
        crate::web::local_operator::issue(operator_dir.path(), "t-op", None).expect("issued");
    let operator_token = crate::web::local_operator::read(operator_dir.path())
        .expect("read")
        .expect("a token");
    let root_der = ca
        .get_root_certificate_der()
        .expect("the test fixture works");
    let root = reqwest::Certificate::from_der(&root_der).expect("the test fixture works");
    let mut server = WebServer::new(ca, Some(Arc::clone(registry)), config)
        .with_db_pool(pool.clone())
        .with_local_operator(operator);
    server.start().await.expect("the test fixture works");
    let base = format!(
        "https://{}",
        server.listen_addr().expect("the test fixture works")
    );
    let claims = Claims::new("t-admin", Some("admin@test.com"), "witmproxy", 3600);
    Admin {
        client: reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .no_proxy()
            .build()
            .expect("the test fixture works"),
        base,
        token: create_token(&claims, SECRET).expect("the test fixture works"),
        reader: create_token(
            &Claims::new("t-reader", Some("reader@test.com"), "witmproxy", 3600),
            SECRET,
        )
        .expect("a token"),
        denied: create_token(
            &Claims::new("t-denied", Some("denied@test.com"), "witmproxy", 3600),
            SECRET,
        )
        .expect("a token"),
        scoped: create_token(&Claims::new("t-scoped", None, "witmproxy", 3600), SECRET)
            .expect("a token"),
        operator: operator_token,
        _operator: (operator_dir, issued),
        root,
        root_der,
        _server: server,
    }
}

/// A page answer: status, headers, body.
struct Got {
    status: u16,
    headers: reqwest::header::HeaderMap,
    body: String,
}

impl Got {
    fn header(&self, name: &str) -> Option<String> {
        self.headers
            .get(name)
            .map(|v| v.to_str().unwrap_or_default().to_string())
    }

    /// The headers every answer of the route carries, the host's own.
    fn assert_confined(&self, what: &str) {
        assert_eq!(
            self.header("content-security-policy").as_deref(),
            Some(PAGE_CSP),
            "{what}"
        );
        for (name, want) in [
            ("x-content-type-options", "nosniff"),
            ("referrer-policy", "no-referrer"),
            ("cache-control", "no-store"),
            ("cross-origin-resource-policy", "same-origin"),
            ("x-dns-prefetch-control", "off"),
        ] {
            assert_eq!(self.header(name).as_deref(), Some(want), "{what}: {name}");
        }
        for name in ["set-cookie", "location", "refresh", "x-hostile"] {
            assert!(self.header(name).is_none(), "{what}: {name} dropped");
        }
        assert_eq!(
            self.headers
                .get_all("content-security-policy")
                .iter()
                .count(),
            1,
            "{what}: the host's CSP only"
        );
    }
}

impl Admin {
    async fn page(&self, plugin: &str, path_and_query: &str) -> Got {
        let resp = self
            .client
            .get(format!(
                "{}/api/plugins/{plugin}/pages{path_and_query}",
                self.base
            ))
            .bearer_auth(&self.token)
            // What a caller has and the plugin must never see.
            .header("cookie", "session=the-callers")
            .header("x-forwarded-for", "203.0.113.7")
            .header("user-agent", "the-callers-browser")
            .send()
            .await
            .expect("the test fixture works");
        Got {
            status: resp.status().as_u16(),
            headers: resp.headers().clone(),
            body: resp.text().await.expect("the test fixture works"),
        }
    }
}

fn runs(registry: &PluginRegistry, id: &str) -> u64 {
    registry
        .runs
        .lock()
        .expect("the test fixture works")
        .get(id)
        .copied()
        .unwrap_or_default()
}

async fn registry() -> (Arc<PluginRegistry>, tempfile::TempDir) {
    let (registry, dir) = create_plugin_registry()
        .await
        .expect("the test fixture works");
    (Arc::new(registry), dir)
}

#[tokio::test]
async fn a_page_reaches_its_plugin_alone_with_none_of_the_callers_headers() {
    let (registry, _dir) = registry().await;
    for (name, prefix) in [("a", "/a/"), ("b", "/b/")] {
        register_adversarial_events(
            &registry,
            name,
            "page-echo",
            LimitOverrides::default(),
            &[(EventKind::Request, &pages_under(prefix))],
        )
        .await
        .expect("the test fixture works");
    }
    let admin = serve(&registry).await;

    let got = admin.page("test/a", "/a/review?since=2026-11-01").await;
    assert_eq!(got.status, 200, "{}", got.body);
    got.assert_confined("echo");
    assert_eq!(
        got.header("content-type").as_deref(),
        Some("text/plain; charset=utf-8")
    );
    let seen = got.body.to_ascii_lowercase();
    assert!(
        seen.starts_with("get https://pages.witm.invalid/a/review?since=2026-11-01\n"),
        "{seen}"
    );
    assert!(
        seen.contains("accept: text/html, text/plain, application/json\n"),
        "{seen}"
    );
    for leaked in [
        "authorization",
        "bearer",
        admin.token.to_ascii_lowercase().as_str(),
        "cookie",
        "the-callers",
        "203.0.113.7",
        "x-forwarded-for",
    ] {
        assert!(!seen.contains(leaked), "{leaked} reached the guest: {seen}");
    }
    // The request line and the one fixed header: nothing else.
    assert_eq!(seen.lines().count(), 2, "{seen}");
    assert_eq!(
        (runs(&registry, "test/a"), runs(&registry, "test/b")),
        (1, 0)
    );

    // A cannot be made to answer for B's path: its own grant does not
    // admit it, so it is not run, and B is not asked either.
    let got = admin.page("test/a", "/b/review").await;
    assert_eq!((got.status, got.body.as_str()), (404, PAGE_NOT_FOUND));
    got.assert_confined("A for B's path");
    assert_eq!(
        (runs(&registry, "test/a"), runs(&registry, "test/b")),
        (1, 0)
    );

    // B's page goes to B; A never sees it.
    let got = admin.page("test/b", "/b/review").await;
    assert_eq!(got.status, 200);
    assert!(
        got.body
            .starts_with("GET https://pages.witm.invalid/b/review\n")
    );
    assert_eq!(
        (runs(&registry, "test/a"), runs(&registry, "test/b")),
        (1, 1)
    );

    // Out of bounds: no plugin is asked.
    let long = format!("/a/{}", "x".repeat(1100));
    let got = admin.page("test/a", &long).await;
    assert_eq!((got.status, got.body.as_str()), (404, PAGE_NOT_FOUND));
    let got = admin
        .page("test/a", &format!("/a/x?{}", "q".repeat(1100)))
        .await;
    assert_eq!((got.status, got.body.as_str()), (404, PAGE_NOT_FOUND));
    assert_eq!(runs(&registry, "test/a"), 1);

    // In the OpenAPI document.
    let doc = admin
        .client
        .get(format!("{}/api/docs/openapi.json", admin.base))
        .send()
        .await
        .expect("the test fixture works")
        .text()
        .await
        .expect("the test fixture works");
    assert!(
        doc.contains("/api/plugins/{namespace}/{name}/pages/"),
        "the page route is documented"
    );
}

/// No bearer: 401, from any origin, with nothing of the page in it, and
/// the plugin not run. The CORS policy lets any origin read the API's
/// answers, so this 401 is what a web page elsewhere gets: a page needs
/// the bearer, which a browser never attaches on its own (cookies are not
/// a credential here).
#[tokio::test]
async fn without_the_bearer_a_page_is_401_from_any_origin() {
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "a",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("the test fixture works");
    let admin = serve(&registry).await;
    let url = format!("{}/api/plugins/test/a/pages/review", admin.base);
    for cookie in [None, Some(format!("token={}", admin.token))] {
        let mut req = admin
            .client
            .get(&url)
            .header("origin", "https://evil.example");
        if let Some(cookie) = cookie {
            req = req.header("cookie", cookie);
        }
        let resp = req.send().await.expect("the test fixture works");
        assert_eq!(resp.status(), 401);
        let body = resp.text().await.expect("the test fixture works");
        assert!(!body.contains("pages.witm.invalid"), "{body}");
    }
    let resp = admin
        .client
        .get(&url)
        .bearer_auth("not-a-token")
        .send()
        .await
        .expect("the test fixture works");
    assert_eq!(resp.status(), 401);
    assert_eq!(runs(&registry, "test/a"), 0, "the plugin never ran");
}

/// No `request` grant admitting the event (one for YouTube only, none at
/// all), or no such plugin: the same fixed 404, the plugin not run.
#[tokio::test]
async fn without_a_grant_admitting_the_page_it_is_404() {
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "youtube",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, "request.host() == 'www.youtube.com'")],
    )
    .await
    .expect("the test fixture works");
    register_adversarial_events(
        &registry,
        "contentonly",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::InboundContent, "true")],
    )
    .await
    .expect("the test fixture works");
    // TODO: a disabled plugin (`deliver_page` checks `enabled`) is not
    // here: the unsigned fixture cannot be reloaded from the database,
    // which `set_plugin_enabled` does.
    let admin = serve(&registry).await;
    for plugin in ["test/youtube", "test/contentonly", "test/absent"] {
        let got = admin.page(plugin, "/review").await;
        assert_eq!(
            (got.status, got.body.as_str()),
            (404, PAGE_NOT_FOUND),
            "{plugin}"
        );
        got.assert_confined(plugin);
        assert_eq!(runs(&registry, plugin), 0, "{plugin} never ran");
    }
}

/// What the host lets through of a hostile plugin's answers.
#[tokio::test]
async fn a_hostile_plugins_page_gets_through_only_a_typed_body() {
    let (registry, _dir) = registry().await;
    let modes = [
        "hostile",
        "redirect",
        "big",
        "script",
        "utf7",
        "stall",
        "stall-body",
    ];
    for mode in modes {
        // The stalls are given a short time; one of them fails open, which
        // a page does not (there is nothing to fail open to). The breaker
        // is on and trips at one failure: a page feeds it nothing.
        let limits = LimitOverrides {
            timeout_ms: Some(500),
            recovery: Some(if mode == "stall" {
                RecoveryPolicy::FailOpen
            } else {
                RecoveryPolicy::FailClosed
            }),
            breaker: Some(true),
            breaker_failures: Some(1),
            ..LimitOverrides::default()
        };
        register_adversarial_events(
            &registry,
            mode,
            &format!("page-{mode}"),
            limits,
            &[(EventKind::Request, &pages_under("/"))],
        )
        .await
        .expect("the test fixture works");
    }
    let admin = serve(&registry).await;

    // Its own headers dropped, the host's CSP the only one; the script is
    // in the body, where `sandbox` keeps it from running.
    let got = admin.page("test/hostile", "/review").await;
    assert_eq!(got.status, 200, "{}", got.body);
    got.assert_confined("hostile");
    assert_eq!(
        got.header("content-type").as_deref(),
        Some("text/html; charset=utf-8")
    );
    assert!(got.body.contains("<p>hostile page</p>"));

    // A redirect, a body over 1 MiB, a type outside the list, a charset
    // other than UTF-8, a `handle` that never returns, a body that never
    // ends: the fixed 502, and nothing of the plugin's.
    for mode in &modes[1..] {
        let started = Instant::now();
        let got = admin.page(&format!("test/{mode}"), "/review").await;
        assert_eq!(
            (got.status, got.body.as_str()),
            (502, PAGE_FAILED),
            "{mode}"
        );
        got.assert_confined(mode);
        if mode.starts_with("stall") {
            // Bounded by the plugin's time, not the client's patience (a
            // generous ceiling: the subject is that it ends).
            assert!(started.elapsed() < Duration::from_secs(30), "{mode}");
        }
        assert_eq!(
            runs(&registry, &format!("test/{mode}")),
            1,
            "{mode} ran once"
        );
    }

    // No page failure was counted toward a breaker, and none is tripped.
    for mode in modes {
        let id = format!("test/{mode}");
        assert_eq!(registry.breakers().tracked(None, &id), 0, "{mode}");
        assert!(
            registry.breakers().tripped(&id, Instant::now()).is_empty(),
            "{mode}"
        );
    }
}

/// A tripped breaker does not stop a page: the operator looking is not
/// traffic.
#[tokio::test]
async fn a_tripped_breaker_does_not_stop_a_page() {
    use crate::plugins::breaker::{BreakerKey, BreakerSettings, Outcome};
    use crate::plugins::limits::Cooldown;
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "a",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("the test fixture works");
    let now = Instant::now();
    let settings = BreakerSettings {
        failures: 1,
        window: Duration::from_secs(60),
        cooldown: Cooldown::Manual,
        policy: RecoveryPolicy::FailClosed,
    };
    for host in [None, Some("pages.witm.invalid".to_string())] {
        registry.breakers().record(
            &BreakerKey {
                tenant: None,
                client: None,
                plugin: "test/a".into(),
                host,
            },
            &settings,
            Outcome::CountedFailure { began: now },
            now,
        );
    }
    assert!(!registry.breakers().tripped("test/a", now).is_empty());
    let admin = serve(&registry).await;
    let got = admin.page("test/a", "/review").await;
    assert_eq!(got.status, 200, "{}", got.body);
}

/// `witm plugin page <id> [<path>]`'s request, through the CLI's
/// `ApiClient` (which never goes through a proxy from the environment):
/// the body as the plugin wrote it.
#[tokio::test]
async fn the_cli_fetches_a_page_through_its_api_client() {
    use crate::cli::api_client::ApiClient;
    use crate::cli::plugin::page_api_path;
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "a",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("the test fixture works");
    let admin = serve(&registry).await;
    let client = ApiClient::new(&admin.base, Some(&admin.token), Some(admin.root.clone()))
        .expect("the test fixture works");
    for (path, line) in [
        (
            Some("review?since=1"),
            "GET https://pages.witm.invalid/review?since=1\n",
        ),
        (Some("/review"), "GET https://pages.witm.invalid/review\n"),
        (None, "GET https://pages.witm.invalid/\n"),
    ] {
        let resp = client
            .get(&page_api_path("test", "a", path))
            .await
            .expect("the test fixture works");
        assert_eq!(resp.status(), 200, "{path:?}");
        let body = client.body(resp).await.expect("the test fixture works");
        assert!(body.starts_with(line), "{path:?}: {body}");
    }
    let resp = ApiClient::new(&admin.base, None, Some(admin.root.clone()))
        .expect("the test fixture works")
        .get(&page_api_path("test", "a", Some("review")))
        .await
        .expect("the test fixture works");
    assert_eq!(resp.status(), 401, "without a credential");
}

/// A ticket opens one page of one plugin in a browser, with no header, and
/// nothing else: a guessed ticket, a ticket past its five minutes, or a
/// 65th alive gets nothing.
#[tokio::test]
async fn a_ticket_opens_one_page_without_a_header() {
    use crate::web::plugin_pages::TicketReply;
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "a",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("the test fixture works");
    let admin = serve(&registry).await;
    let tickets = format!("{}/api/plugins/test/a/pages/tickets", admin.base);
    let body = serde_json::json!({ "path": "review?since=1" });

    // No bearer, or a cookie: no ticket.
    let resp = admin
        .client
        .post(&tickets)
        .header("cookie", format!("token={}", admin.token))
        .json(&body)
        .send()
        .await
        .expect("the test fixture works");
    assert_eq!(resp.status(), 401);

    let resp = admin
        .client
        .post(&tickets)
        .bearer_auth(&admin.token)
        .json(&body)
        .send()
        .await
        .expect("the test fixture works");
    assert_eq!(resp.status(), 200);
    let reply: TicketReply = resp.json().await.expect("the test fixture works");
    assert_eq!(reply.expires_in_secs, 300);
    let ticket = reply
        .url
        .strip_prefix(&format!("{}/plugin-pages/", admin.base))
        .unwrap_or_else(|| panic!("a URL on this origin: {}", reply.url))
        .to_string();
    assert_eq!(ticket.len(), 64, "256 bits, hex");

    // The URL alone opens the page it was issued for, again on a reload,
    // under the same confinement.
    for _ in 0..2 {
        let resp = admin
            .client
            .get(&reply.url)
            .send()
            .await
            .expect("the test fixture works");
        let got = Got {
            status: resp.status().as_u16(),
            headers: resp.headers().clone(),
            body: resp.text().await.expect("the test fixture works"),
        };
        assert_eq!(got.status, 200, "{}", got.body);
        got.assert_confined("ticket");
        assert!(
            got.body
                .starts_with("GET https://pages.witm.invalid/review?since=1\n"),
            "{}",
            got.body
        );
    }

    // Another site's page cannot read it, even with the URL (critique
    // finding 5): no `Access-Control-*` on a ticket's page, where the API
    // has them.
    let resp = admin
        .client
        .get(&reply.url)
        .header("origin", "https://evil.example")
        .send()
        .await
        .expect("sent");
    assert_eq!(resp.status(), 200);
    assert!(
        !resp
            .headers()
            .keys()
            .any(|k| k.as_str().starts_with("access-control-")),
        "{:?}",
        resp.headers()
    );
    let api = admin
        .client
        .get(format!("{}/api/health", admin.base))
        .header("origin", "https://evil.example")
        .send()
        .await
        .expect("sent");
    assert!(
        api.headers().contains_key("access-control-allow-origin"),
        "the control: the API answers any origin"
    );

    // A ticket one character off, and no ticket: the fixed 404.
    let mut near = ticket.clone();
    let last = near.pop().expect("the test fixture works");
    near.push(if last == '0' { '1' } else { '0' });
    for wrong in [near.as_str(), "x"] {
        let resp = admin
            .client
            .get(format!("{}/plugin-pages/{wrong}", admin.base))
            .send()
            .await
            .expect("the test fixture works");
        assert_eq!(resp.status(), 404);
        assert_eq!(
            resp.text().await.expect("the test fixture works"),
            PAGE_NOT_FOUND
        );
    }

    // No such plugin: no ticket.
    let resp = admin
        .client
        .post(format!(
            "{}/api/plugins/test/absent/pages/tickets",
            admin.base
        ))
        .bearer_auth(&admin.token)
        .json(&body)
        .send()
        .await
        .expect("the test fixture works");
    assert_eq!(resp.status(), 404);
    assert_eq!(runs(&registry, "test/a"), 3, "only the three loads ran it");
}

#[test]
fn tickets_expire_and_one_caller_cannot_use_up_the_rest() {
    use crate::web::plugin_pages::{MAX_TICKETS, MAX_TICKETS_PER_CALLER, TICKET_LIFETIME, Tickets};
    let tickets = Tickets::default();
    let now = Instant::now();
    let first = tickets
        .issue("t-mallory", "test/a", "test/a@k", "/review", None, now)
        .expect("room");
    assert_eq!(
        tickets.redeem(&first, now + TICKET_LIFETIME - Duration::from_secs(1)),
        Some(crate::web::plugin_pages::Opened {
            plugin_id: "test/a".to_string(),
            subject: "test/a@k".to_string(),
            path: "/review".to_string(),
            query: None,
        })
    );
    // One caller asking for many: its own oldest give way, and it never
    // holds more than its share (critique finding 4).
    let mut last = first.clone();
    for i in 1..100u64 {
        last = tickets
            .issue(
                "t-mallory",
                "test/a",
                "test/a@k",
                "/review",
                None,
                now + Duration::from_millis(i),
            )
            .expect("a caller's own oldest gives way");
    }
    assert_eq!(tickets.redeem(&first, now), None, "the oldest gave way");
    assert!(tickets.redeem(&last, now).is_some());
    // Everyone else still gets theirs, up to the backstop.
    let callers = (MAX_TICKETS - MAX_TICKETS_PER_CALLER) / MAX_TICKETS_PER_CALLER;
    for caller in 0..callers {
        for _ in 0..MAX_TICKETS_PER_CALLER {
            assert!(
                tickets
                    .issue(
                        &format!("t-{caller}"),
                        "test/a",
                        "test/a@k",
                        "/review",
                        None,
                        now
                    )
                    .is_some(),
                "caller {caller}"
            );
        }
    }
    assert!(
        tickets
            .issue("t-late", "test/a", "test/a@k", "/review", None, now)
            .is_none(),
        "64 alive: the backstop"
    );
    // Five minutes on, every one has expired: none opens, there is room.
    let later = now + Duration::from_secs(1) + TICKET_LIFETIME;
    assert_eq!(tickets.redeem(&last, later), None);
    assert!(
        tickets
            .issue("t-late", "test/a", "test/a@k", "/review", None, later)
            .is_some()
    );
}

/// A request through the chain, as the proxy hands it in.
fn youtube_request() -> Box<dyn crate::events::Event> {
    let req = hyper::Request::builder()
        .method(hyper::Method::GET)
        .uri("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        .header("host", "www.youtube.com")
        .body(http_body_util::Full::new(bytes::Bytes::new()))
        .expect("a static request builds");
    let (req, _io) =
        wasmtime_wasi_http::p3::Request::from_http(wasmtime_wasi_http::default_hooks(), req);
    Box::new(req)
}

/// Critique finding 1: a plugin in the chain rewrites a request to the
/// reserved page host and passes it on. The page-serving plugin after it
/// is never run (the chain matches no plugin to a page request), and the
/// rewrite is the forger's failure: the fixed 502 under fail-closed, the
/// request recovered without it under fail-open.
#[tokio::test]
async fn a_plugin_in_the_chain_cannot_forge_a_page_request() {
    for policy in [RecoveryPolicy::FailClosed, RecoveryPolicy::FailOpen] {
        let (registry, _dir) = registry().await;
        register_adversarial_events(
            &registry,
            "forger",
            "page-forge",
            LimitOverrides {
                recovery: Some(policy),
                ..LimitOverrides::default()
            },
            &[(EventKind::Request, "true")],
        )
        .await
        .expect("the forger registers");
        register_adversarial_events(
            &registry,
            "pages",
            "page-echo",
            LimitOverrides::default(),
            &[(EventKind::Request, &pages_under("/"))],
        )
        .await
        .expect("the page plugin registers");
        let handled = registry.handle_event(youtube_request()).await;
        assert_eq!(
            runs(&registry, "test/forger"),
            1,
            "{policy:?}: the forger ran"
        );
        assert_eq!(
            runs(&registry, "test/pages"),
            0,
            "{policy:?}: no page was answered"
        );
        match policy {
            RecoveryPolicy::FailClosed => assert!(handled.is_err(), "refused: the fixed 502"),
            RecoveryPolicy::FailOpen => assert!(handled.is_ok(), "recovered, without the forger"),
        }
        // And an event that arrives naming the reserved host matches no
        // plugin in the chain, even one whose scope is `true`.
        let page = crate::web::plugin_pages::page_request("/review", None).expect("in bounds");
        registry
            .handle_event(Box::new(page))
            .await
            .expect("no plugin ran, nothing failed");
        assert_eq!(
            runs(&registry, "test/forger"),
            1,
            "{policy:?}: not run for a page"
        );
        assert_eq!(runs(&registry, "test/pages"), 0);
    }
}

/// Critique finding 3: reading plugins' metadata (`plugins:*:read`, the
/// documented group example) is not reading their pages or minting
/// tickets; `pages` is.
#[tokio::test]
async fn a_page_needs_the_pages_action_not_read() {
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "a",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("registers");
    let admin = serve(&registry).await;
    let page = format!("{}/api/plugins/test/a/pages/review", admin.base);
    let tickets = format!("{}/api/plugins/test/a/pages/tickets", admin.base);
    let resp = admin
        .client
        .get(&page)
        .bearer_auth(&admin.reader)
        .send()
        .await
        .expect("sent");
    assert_eq!(resp.status(), 403, "read is not pages");
    let resp = admin
        .client
        .post(&tickets)
        .bearer_auth(&admin.reader)
        .json(&serde_json::json!({"path": "review"}))
        .send()
        .await
        .expect("sent");
    assert_eq!(resp.status(), 403, "nor a ticket");
    let resp = admin
        .client
        .get(&page)
        .bearer_auth(&admin.token)
        .send()
        .await
        .expect("sent");
    assert_eq!(resp.status(), 200, "pages is");
    assert_eq!(runs(&registry, "test/a"), 1, "the reader ran nothing");
}
/// Critique finding 8: the ACL judged the raw path and the router served
/// the decoded one, so a percent-encoded plugin id slipped past a deny
/// rule on it.
#[tokio::test]
async fn a_percent_encoded_plugin_id_does_not_pass_a_deny_rule() {
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "a",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("registers");
    let admin = serve(&registry).await;
    for path in [
        "test/a/pages",
        "te%73t/a/pages",
        "test/%61/pages",
        "%74est/a/pages",
        "test/a/p%61ges",
    ] {
        let resp = admin
            .client
            .get(format!("{}/api/plugins/{path}/review", admin.base))
            .bearer_auth(&admin.denied)
            .send()
            .await
            .expect("sent");
        assert_eq!(resp.status(), 403, "{path}");
    }
    // Nor does `read` reach a page through an encoded route word.
    let resp = admin
        .client
        .get(format!("{}/api/plugins/test/a/p%61ges/review", admin.base))
        .bearer_auth(&admin.reader)
        .send()
        .await
        .expect("sent");
    assert_eq!(resp.status(), 403);
    assert_eq!(runs(&registry, "test/a"), 0);
}

/// Critique finding 12: at most four page runs of one plugin at once; a
/// fifth meanwhile is the fixed 503 and does not run it.
#[tokio::test]
async fn at_most_four_page_runs_of_a_plugin_at_once() {
    use crate::web::plugin_pages::PAGE_BUSY;
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "stall",
        "page-stall",
        LimitOverrides {
            timeout_ms: Some(3000),
            ..LimitOverrides::default()
        },
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("registers");
    let admin = Arc::new(serve(&registry).await);
    let mut running = Vec::new();
    for _ in 0..4 {
        let admin = Arc::clone(&admin);
        running.push(tokio::spawn(async move {
            admin.page("test/stall", "/review").await.status
        }));
    }
    // Wait for the four to be running (a generous outer deadline).
    tokio::time::timeout(Duration::from_secs(30), async {
        while runs(&registry, "test/stall") < 4 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("four page runs started");
    let fifth = admin.page("test/stall", "/review").await;
    assert_eq!((fifth.status, fifth.body.as_str()), (503, PAGE_BUSY));
    fifth.assert_confined("busy");
    for run in running {
        assert_eq!(run.await.expect("joined"), 502, "a stall is the 502");
    }
    assert_eq!(runs(&registry, "test/stall"), 4, "the fifth never ran");
}

/// Host review H7-2: a page is plugin-wide (ytfilter's lists removals
/// from every tenant's traffic), so it is the whole proxy's operator's: a
/// principal scoped to one tenant is refused the page and the ticket even
/// with `plugins:*:*`; `pages` with `tenants:*:read`, or the local
/// operator, is served.
#[tokio::test]
async fn a_tenant_scoped_principal_does_not_read_a_plugin_wide_page() {
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "a",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("registers");
    let admin = serve(&registry).await;
    let page = format!("{}/api/plugins/test/a/pages/review", admin.base);
    let tickets = format!("{}/api/plugins/test/a/pages/tickets", admin.base);
    let body = serde_json::json!({"path": "review"});
    let get = |token: String| {
        let req = admin.client.get(&page).bearer_auth(token);
        async move { req.send().await.expect("sent").status().as_u16() }
    };
    let ticket = |token: String| {
        let req = admin.client.post(&tickets).bearer_auth(token).json(&body);
        async move { req.send().await.expect("sent").status().as_u16() }
    };
    assert_eq!(
        get(admin.scoped.clone()).await,
        403,
        "one tenant's: no page"
    );
    assert_eq!(ticket(admin.scoped.clone()).await, 403, "nor a ticket");
    assert_eq!(runs(&registry, "test/a"), 0);
    assert_eq!(get(admin.token.clone()).await, 200, "every tenant's reader");
    assert_eq!(get(admin.operator.clone()).await, 200, "the local operator");
    assert_eq!(ticket(admin.operator.clone()).await, 200);
}

/// Host review H7-4: with `--timeout-ms 0` the page deadline bounds the
/// whole run, `handle` included: one that yields for ever and one that
/// spins without yielding (fuel unbounded, so only the epoch deadline can
/// stop it) are both the fixed 502 at the page deadline (shortened here
/// from its 60 s for the test).
#[tokio::test]
async fn with_no_timeout_the_page_deadline_bounds_handle() {
    crate::plugins::registry::page_deadline_when_unbounded_for_test(Duration::from_millis(1500));
    let (registry, _dir) = registry().await;
    for (name, mode) in [("stall", "page-stall"), ("spin", "spin")] {
        register_adversarial_events(
            &registry,
            name,
            mode,
            LimitOverrides {
                timeout_ms: Some(0),
                max_fuel: Some(0),
                ..LimitOverrides::default()
            },
            &[(EventKind::Request, &pages_under("/"))],
        )
        .await
        .expect("registers");
    }
    let admin = serve(&registry).await;
    for name in ["stall", "spin"] {
        let got = tokio::time::timeout(
            Duration::from_secs(30),
            admin.page(&format!("test/{name}"), "/review"),
        )
        .await
        .unwrap_or_else(|_| panic!("{name}: the page was never answered"));
        assert_eq!(
            (got.status, got.body.as_str()),
            (502, PAGE_FAILED),
            "{name}"
        );
        assert_eq!(runs(&registry, &format!("test/{name}")), 1, "{name}");
    }
}

// ==============================================================================
// The four tests mission 7's critique asked for (A4 of mission 8)
// ==============================================================================
//
// The fourth, the non-reserved SNI beside the reserved one, is in
// `proxy/reserved.rs` with the transparent proxy's test.

/// The content-type allowlist (`confine`, `allowed_type`), one row per
/// case and the answer beside it. The rule: exactly one `Content-Type`;
/// its media type, trimmed and compared without regard to case, one of
/// `text/html`, `text/plain`, `application/json`; every parameter, if
/// any, `charset=utf-8` (name and value without regard to case, the value
/// quoted or not). What is sent is always the lowercase media type with
/// `; charset=utf-8`. Anything else is the fixed 502, whatever the type
/// claims; a 404 is the fixed 404 whatever its type; any other status the
/// 502.
#[test]
fn the_content_type_allowlist_as_a_table() {
    use crate::plugins::registry::PageDelivery;
    use crate::web::plugin_pages::confine;

    const HTML: Option<&str> = Some("text/html; charset=utf-8");
    const PLAIN: Option<&str> = Some("text/plain; charset=utf-8");
    const JSON: Option<&str> = Some("application/json; charset=utf-8");
    /// The 502 and the 404: `None` here, as the fixed body's own type is
    /// not the plugin's.
    const FAILED: Option<&str> = None;

    // (status the plugin sent, its `Content-Type` values in order, the
    // status sent, the type sent for a 200)
    let rows: &[(u16, &[&[u8]], u16, Option<&str>)] = &[
        // Allowed, as written.
        (200, &[b"text/html"], 200, HTML),
        (200, &[b"text/plain"], 200, PLAIN),
        (200, &[b"application/json"], 200, JSON),
        (200, &[b"text/html; charset=utf-8"], 200, HTML),
        (200, &[b"text/plain; charset=utf-8"], 200, PLAIN),
        (200, &[b"application/json; charset=utf-8"], 200, JSON),
        // Allowed: case and surrounding space do not matter, the charset
        // may be quoted, and the type sent is the canonical spelling.
        (200, &[b"TEXT/HTML"], 200, HTML),
        (200, &[b"Application/JSON; Charset=UTF-8"], 200, JSON),
        (200, &[b"  text/plain  "], 200, PLAIN),
        (200, &[b"text/html;charset=utf-8"], 200, HTML),
        (200, &[b"text/html; charset=\"utf-8\""], 200, HTML),
        // Allowed, oddly: every parameter is `charset=utf-8`, so a repeat
        // of it passes (and the one sent is single).
        (
            200,
            &[b"text/html; charset=utf-8; charset=utf-8"],
            200,
            HTML,
        ),
        // Refused: another charset, or a spelling of UTF-8 that is not
        // `utf-8`, or any other parameter, or an empty one.
        (200, &[b"text/html; charset=iso-8859-1"], 502, FAILED),
        (200, &[b"text/html; charset=utf8"], 502, FAILED),
        (200, &[b"text/html; charset=utf-7"], 502, FAILED),
        (200, &[b"text/html; q=1"], 502, FAILED),
        (200, &[b"text/html; charset"], 502, FAILED),
        (200, &[b"text/html;"], 502, FAILED),
        // Refused: `text/html` spelled as something else.
        (200, &[b"text/htm"], 502, FAILED),
        (200, &[b"text/html5"], 502, FAILED),
        (200, &[b"text /html"], 502, FAILED),
        (200, &[b"text/x-html"], 502, FAILED),
        (200, &[b"application/xhtml+xml"], 502, FAILED),
        (200, &[b"text/html\xc2\xa0"], 502, FAILED),
        // Refused: script, SVG (script inside), multipart, anything else.
        (200, &[b"application/javascript"], 502, FAILED),
        (200, &[b"text/javascript"], 502, FAILED),
        (200, &[b"image/svg+xml"], 502, FAILED),
        (200, &[b"multipart/mixed; boundary=frontier"], 502, FAILED),
        (200, &[b"multipart/form-data"], 502, FAILED),
        (200, &[b"application/octet-stream"], 502, FAILED),
        (200, &[b"*/*"], 502, FAILED),
        // Refused: an empty value, and no header at all (no sniffing).
        (200, &[b""], 502, FAILED),
        (200, &[], 502, FAILED),
        // Refused: two headers, equal or not.
        (200, &[b"text/html", b"text/html"], 502, FAILED),
        (200, &[b"text/plain", b"text/html"], 502, FAILED),
        // Refused: a list in one value (a comma), however it falls.
        (200, &[b"text/html, text/plain"], 502, FAILED),
        (200, &[b"text/html,"], 502, FAILED),
        (
            200,
            &[b"text/html; charset=utf-8, text/javascript"],
            502,
            FAILED,
        ),
        // The status decides first: a 404 is "no such page" whatever its
        // type; any status but 200 and 404 is the 502 even with a good
        // type.
        (404, &[b"text/html"], 404, FAILED),
        (404, &[b"application/javascript"], 404, FAILED),
        (404, &[], 404, FAILED),
        (201, &[b"text/html"], 502, FAILED),
        (204, &[b"text/plain"], 502, FAILED),
        (302, &[b"text/html"], 502, FAILED),
        (500, &[b"text/plain"], 502, FAILED),
    ];
    for (status, values, want_status, want_type) in rows {
        let mut headers = hyper::HeaderMap::new();
        for value in *values {
            headers.append(
                hyper::header::CONTENT_TYPE,
                hyper::header::HeaderValue::from_bytes(value).expect("a valid field value"),
            );
        }
        let what = format!("{status} {values:?}");
        let answer = confine(PageDelivery::Answered {
            status: *status,
            headers,
            body: bytes::Bytes::from_static(b"<p>the plugin's body</p>"),
        });
        assert_eq!(answer.status.as_u16(), *want_status, "{what}");
        match (want_status, want_type) {
            (200, Some(want)) => {
                assert_eq!(answer.content_type, *want, "{what}");
                assert_eq!(&answer.body[..], b"<p>the plugin's body</p>", "{what}");
            }
            (404, _) => assert_eq!(&answer.body[..], PAGE_NOT_FOUND.as_bytes(), "{what}"),
            _ => assert_eq!(&answer.body[..], PAGE_FAILED.as_bytes(), "{what}"),
        }
        if *want_status != 200 {
            assert_eq!(answer.content_type, "text/plain; charset=utf-8", "{what}");
        }
    }
    // A value with a newline (a second header smuggled in) cannot reach
    // the check at all: neither `wasi:http`'s `fields` nor `http`'s
    // `HeaderValue` holds a CR, LF or NUL, so the plugin's `set` of it
    // fails in the guest and the host never sees one.
    for smuggled in [
        &b"text/html\r\nx-hostile: 1"[..],
        b"text/html\nset-cookie: a=b",
        b"text/html\0",
    ] {
        assert!(
            hyper::header::HeaderValue::from_bytes(smuggled).is_err(),
            "{smuggled:?}"
        );
    }
}

/// A plugin whose scopes are `true` (it matches every request and every
/// response) is not run for another plugin's page, in either direction:
/// the page request goes to the named plugin alone, and its answer is
/// written by the host, not passed through the chain's response
/// handlers. The counter that says so is shown to count first: the same
/// plugin runs for a request and a response through the chain.
#[tokio::test]
async fn a_true_scoped_plugin_is_not_run_for_another_plugins_page() {
    use crate::plugins::adversarial_tests::test_request_context;
    let (registry, _dir) = registry().await;
    register_adversarial_events(
        &registry,
        "everything",
        "passthrough",
        LimitOverrides::default(),
        &[(EventKind::Request, "true"), (EventKind::Response, "true")],
    )
    .await
    .expect("the everything plugin registers");
    register_adversarial_events(
        &registry,
        "pages",
        "page-echo",
        LimitOverrides::default(),
        &[(EventKind::Request, &pages_under("/"))],
    )
    .await
    .expect("the page plugin registers");

    // The control: through the chain, `true` matches a request and a
    // response, and each run is counted.
    registry
        .handle_event(youtube_request())
        .await
        .expect("a passthrough run succeeds");
    assert_eq!(runs(&registry, "test/everything"), 1, "ran for a request");
    let (response, _io) = wasmtime_wasi_http::p3::Response::from_http(
        wasmtime_wasi_http::default_hooks(),
        hyper::Response::new(http_body_util::Full::new(bytes::Bytes::from_static(
            b"upstream",
        ))),
    );
    registry
        .handle_event(Box::new(crate::events::response::ContextualResponse {
            request: test_request_context(),
            response,
        }))
        .await
        .expect("a passthrough run succeeds");
    assert_eq!(runs(&registry, "test/everything"), 2, "ran for a response");
    assert_eq!(runs(&registry, "test/pages"), 0, "not a page plugin's");

    // The page: answered by its plugin, and `everything` not run again.
    let admin = serve(&registry).await;
    let got = admin.page("test/pages", "/review").await;
    assert_eq!(got.status, 200, "{}", got.body);
    assert!(
        got.body
            .starts_with("GET https://pages.witm.invalid/review\n"),
        "{}",
        got.body
    );
    assert_eq!(runs(&registry, "test/pages"), 1, "the page's plugin ran");
    assert_eq!(
        runs(&registry, "test/everything"),
        2,
        "neither for the page request nor for its answer"
    );
}

impl Admin {
    /// `GET <raw path>` as written, over TLS with the admin's bearer: no
    /// client-side URL parsing, so `..`, `%2e%2e` and `//` reach the
    /// server as sent (reqwest would resolve them first).
    async fn raw_get(&self, raw_path: &str) -> Got {
        use hyper_util::rt::TokioIo;
        let mut roots = rustls::RootCertStore::empty();
        roots
            .add(self.root_der.clone().into())
            .expect("the root is a certificate");
        let tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let authority = self
            .base
            .strip_prefix("https://")
            .expect("the base is https");
        let addr: std::net::SocketAddr = authority.parse().expect("an address");
        let tcp = tokio::net::TcpStream::connect(addr)
            .await
            .expect("the server accepts");
        let name = rustls::pki_types::ServerName::IpAddress(addr.ip().into());
        let stream = tokio_rustls::TlsConnector::from(Arc::new(tls))
            .connect(name, tcp)
            .await
            .expect("a TLS session with the web server");
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .expect("an HTTP/1.1 connection");
        tokio::spawn(conn);
        let req = hyper::Request::builder()
            .method(hyper::Method::GET)
            .uri(raw_path)
            .header("host", authority)
            .header("authorization", format!("Bearer {}", self.token))
            .body(http_body_util::Empty::<bytes::Bytes>::new())
            .expect("the raw path is a valid request target");
        assert_eq!(
            req.uri().path(),
            raw_path.split('?').next().unwrap_or_default()
        );
        let resp = sender.send_request(req).await.expect("an answer");
        let status = resp.status().as_u16();
        let headers = resp.headers().clone();
        let body = http_body_util::BodyExt::collect(resp.into_body())
            .await
            .expect("the whole body")
            .to_bytes();
        Got {
            status,
            headers,
            body: String::from_utf8_lossy(&body).into_owned(),
        }
    }
}

/// `..`, `%2e%2e`, `%2f`, `//`, a trailing slash, `%00` and a 4 KiB path in
/// a page path, sent raw (critique A 14 rewrote this table: the host used
/// to pass them all through). The rule: the host refuses, with the fixed
/// 404 and no plugin asked, a dot segment (`.` or `..`, raw or with `%2e`
/// in any case), `%2f`, `%5c`, a backslash, `%00`, an empty segment
/// (`//`) and a path over 1024 bytes. Anything else reaches the named
/// plugin with exactly the spelling sent (a trailing slash included). None
/// reaches another route, another plugin or the admin API: every answer
/// carries the page route's CSP, and `b` never runs.
#[tokio::test]
async fn dot_segments_and_encoded_slashes_in_a_page_path() {
    let (registry, _dir) = registry().await;
    for name in ["a", "b"] {
        register_adversarial_events(
            &registry,
            name,
            "page-echo",
            LimitOverrides::default(),
            &[(EventKind::Request, &pages_under("/"))],
        )
        .await
        .expect("registers");
    }
    let admin = serve(&registry).await;
    let long = format!("/{}", "x".repeat(4096));
    // (the page path as sent, what plugin `a` sees as its path, or `None`
    // for the fixed 404 with no plugin asked)
    let rows: &[(&str, Option<&str>)] = &[
        ("/a/b", Some("/a/b")),
        ("/a/", Some("/a/")),
        ("/a%20b", Some("/a%20b")),
        ("/a/../b", None),
        ("/./a", None),
        ("/%2e%2e/x", None),
        ("/%2E%2E/x", None),
        ("/.%2e/x", None),
        ("/a%2fb", None),
        ("/a%2Fb", None),
        ("/a%5cb", None),
        ("//a", None),
        ("/a//b", None),
        ("/a%00b", None),
        // Out of `a`'s pages towards `b`'s, and towards the admin API.
        ("/../../b/pages/x", None),
        ("/%2e%2e/%2e%2e/b/pages/x", None),
        ("/../../../../api/tenants", None),
        ("/..%2f..%2f..%2ftenants", None),
        (long.as_str(), None),
    ];
    let mut ran = 0;
    for (path, seen) in rows {
        let got = admin
            .raw_get(&format!("/api/plugins/test/a/pages{path}"))
            .await;
        let what = if path.len() > 64 {
            format!("{} bytes", path.len())
        } else {
            (*path).to_string()
        };
        got.assert_confined(&what);
        match seen {
            Some(seen) => {
                ran += 1;
                assert_eq!(got.status, 200, "{what}: {}", got.body);
                let first = got.body.lines().next().unwrap_or_default();
                assert_eq!(
                    first,
                    format!("GET https://pages.witm.invalid{seen}"),
                    "{what}"
                );
            }
            None => assert_eq!((got.status, got.body.as_str()), (404, PAGE_NOT_FOUND)),
        }
        assert_eq!(runs(&registry, "test/a"), ran, "{what}: `a` alone ran");
        assert_eq!(runs(&registry, "test/b"), 0, "{what}: never `b`");
    }
}

/// A raw backslash cannot be sent through hyper's request target; the rule
/// that refuses it, directly (critique A 14).
#[test]
fn a_backslash_in_a_page_path_is_refused() {
    assert!(crate::web::plugin_pages::page_request("/a\\b", None).is_none());
    assert!(crate::web::plugin_pages::page_request("/a/b", None).is_some());
    assert!(crate::web::plugin_pages::page_request("/", None).is_some());
}

