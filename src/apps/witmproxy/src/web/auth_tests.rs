// SPDX-License-Identifier: AGPL-3.0-only
use crate::db::Db;
use crate::db::Migrate as _;
use crate::db::tenants::{Group, Tenant};
use crate::policy::{Effect, Origin, Policy, PolicyDoc};
use crate::proxy::egress::{Client as EgressClient, Egress};
use crate::test_utils::create_ca_and_config;
use crate::wasm::Runtime;
use crate::web::WebServer;
use crate::web::auth::{Claims, create_token};
use crate::web::local_operator::{self, LocalOperator};
use std::sync::Arc;
use tempfile::tempdir;

/// Helper to create a web server with auth enabled and a DB pool.
async fn setup_auth_server() -> (reqwest::Client, String, sqlx::SqlitePool, tempfile::TempDir) {
    setup_auth_server_with(Arc::new(Egress::permissive())).await
}

/// [`setup_auth_server`] with the policy stack the management API edits.
async fn setup_auth_server_with(
    egress: Arc<Egress>,
) -> (reqwest::Client, String, sqlx::SqlitePool, tempfile::TempDir) {
    setup_auth_server_full(egress, None).await
}

/// [`setup_auth_server_with`], accepting `operator`'s local token too.
async fn setup_auth_server_full(
    egress: Arc<Egress>,
    operator: Option<LocalOperator>,
) -> (reqwest::Client, String, sqlx::SqlitePool, tempfile::TempDir) {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let (ca, mut config) = create_ca_and_config().await;
    config.auth.enabled = true;
    config.auth.jwt_secret = Some("test-secret-key".into());
    config.auth.jwt_issuer = Some("witmproxy".to_string());

    let temp_dir = tempdir().unwrap();
    let db_path = temp_dir.path().join("test.db");
    let db = Db::from_path(db_path, "test_password").await.unwrap();
    db.migrate().await.unwrap();
    let pool = db.pool.clone();

    let runtime = Runtime::try_default().unwrap();
    let plugin_registry =
        Arc::new(crate::plugins::registry::PluginRegistry::new(db, runtime).unwrap());

    let mut web_server = WebServer::new(ca, Some(plugin_registry), config);
    web_server = web_server.with_db_pool(pool.clone()).with_egress(egress);
    if let Some(operator) = operator {
        web_server = web_server.with_local_operator(operator);
    }
    web_server.start().await.unwrap();
    let bind_addr = web_server.listen_addr().unwrap();

    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .build()
        .unwrap();

    let base_url = format!("https://{}", bind_addr);

    // Leak web_server so it stays alive for the test
    // Keep the server alive for the rest of the test; the process
    // exits at the end, so leaking it is the intent.
    #[allow(clippy::mem_forget, reason = "test fixture outlives the test body")]
    std::mem::forget(web_server);

    (client, base_url, pool, temp_dir)
}

fn make_token(tenant_id: &str, secret: &str) -> String {
    let claims = Claims::new(tenant_id, Some("test@test.com"), "witmproxy", 86400);
    create_token(&claims, secret).unwrap()
}

fn make_expired_token(tenant_id: &str, secret: &str) -> String {
    let claims = Claims {
        sub: tenant_id.to_string(),
        email: Some("test@test.com".to_string()),
        iat: 1000,
        exp: 1001, // Expired long ago
        iss: "witmproxy".to_string(),
    };
    create_token(&claims, secret).unwrap()
}

// ---------------------------------------------------------------------------
// Register + Login flow
// ---------------------------------------------------------------------------

/// Self-registration is gated behind admin approval: it creates a disabled
/// tenant and returns 202 Accepted with no usable token.
#[tokio::test]
async fn register_creates_pending_tenant() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    let resp = client
        .post(format!("{}/api/auth/register", base_url))
        .json(&serde_json::json!({
            "email": "alice@test.com",
            "password": "securepassword",
            "display_name": "Alice"
        }))
        .send()
        .await
        .unwrap();

    assert_eq!(
        resp.status(),
        202,
        "Register should return 202 Accepted (pending admin approval)"
    );
    let body: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(
        body["token"], "",
        "No token should be issued until approval"
    );
    assert!(
        body["tenant_id"].is_string(),
        "Response should contain tenant_id"
    );

    // The new tenant must exist but be disabled pending approval.
    let tenant = Tenant::by_email(&pool, "alice@test.com")
        .await
        .unwrap()
        .expect("tenant should have been created");
    assert!(
        !tenant.enabled,
        "self-registered tenant should be disabled pending approval"
    );
}

/// Approve a pending self-registration by enabling the tenant.
async fn approve_tenant(pool: &sqlx::SqlitePool, email: &str) {
    let tenant = Tenant::by_email(pool, email).await.unwrap().unwrap();
    Tenant::update_enabled(pool, &tenant.id, true)
        .await
        .unwrap();
}

#[tokio::test]
async fn login_with_valid_credentials() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    // Register first (creates a disabled tenant), then an admin approves it.
    client
        .post(format!("{}/api/auth/register", base_url))
        .json(&serde_json::json!({
            "email": "bob@test.com",
            "password": "mypassword",
            "display_name": "Bob"
        }))
        .send()
        .await
        .unwrap();
    approve_tenant(&pool, "bob@test.com").await;

    // Login
    let resp = client
        .post(format!("{}/api/auth/login", base_url))
        .json(&serde_json::json!({
            "email": "bob@test.com",
            "password": "mypassword"
        }))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 200, "Login should return 200 after approval");
    let body: serde_json::Value = resp.json().await.unwrap();
    assert!(body["token"].is_string());
}

#[tokio::test]
async fn login_with_invalid_credentials_returns_401() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    // Register + approve so we exercise the password check (not the disabled check).
    client
        .post(format!("{}/api/auth/register", base_url))
        .json(&serde_json::json!({
            "email": "charlie@test.com",
            "password": "rightpassword",
            "display_name": "Charlie"
        }))
        .send()
        .await
        .unwrap();
    approve_tenant(&pool, "charlie@test.com").await;

    // Login with wrong password
    let resp = client
        .post(format!("{}/api/auth/login", base_url))
        .json(&serde_json::json!({
            "email": "charlie@test.com",
            "password": "wrongpassword"
        }))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 401);
}

#[tokio::test]
async fn login_nonexistent_email_returns_401() {
    let (client, base_url, _pool, _dir) = setup_auth_server().await;

    let resp = client
        .post(format!("{}/api/auth/login", base_url))
        .json(&serde_json::json!({
            "email": "nobody@test.com",
            "password": "password"
        }))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 401);
}

#[tokio::test]
async fn register_duplicate_email_returns_409() {
    let (client, base_url, _pool, _dir) = setup_auth_server().await;

    let body = serde_json::json!({
        "email": "dup@test.com",
        "password": "password",
        "display_name": "Dup"
    });

    client
        .post(format!("{}/api/auth/register", base_url))
        .json(&body)
        .send()
        .await
        .unwrap();

    let resp = client
        .post(format!("{}/api/auth/register", base_url))
        .json(&body)
        .send()
        .await
        .unwrap();

    assert_eq!(
        resp.status(),
        409,
        "Duplicate email should return 409 Conflict"
    );
}

// ---------------------------------------------------------------------------
// JWT validation on management endpoints
// ---------------------------------------------------------------------------

#[tokio::test]
async fn management_api_without_token_returns_401() {
    let (client, base_url, _pool, _dir) = setup_auth_server().await;

    let resp = client
        .get(format!("{}/api/manage/tenants", base_url))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 401, "No token should get 401");
}

#[tokio::test]
async fn management_api_with_malformed_token_returns_401() {
    let (client, base_url, _pool, _dir) = setup_auth_server().await;

    let resp = client
        .get(format!("{}/api/manage/tenants", base_url))
        .header("Authorization", "Bearer not-a-valid-jwt")
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 401);
}

#[tokio::test]
async fn management_api_with_expired_token_returns_401() {
    let (client, base_url, _pool, _dir) = setup_auth_server().await;

    let token = make_expired_token("some-tenant", "test-secret-key");

    let resp = client
        .get(format!("{}/api/manage/tenants", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 401);
}

#[tokio::test]
async fn management_api_with_wrong_secret_returns_401() {
    let (client, base_url, _pool, _dir) = setup_auth_server().await;

    let token = make_token("some-tenant", "wrong-secret");

    let resp = client
        .get(format!("{}/api/manage/tenants", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 401);
}

// ---------------------------------------------------------------------------
// ACL enforcement on management endpoints
// ---------------------------------------------------------------------------

#[tokio::test]
async fn management_api_with_valid_token_but_no_permissions_returns_403() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    // Create a tenant directly in DB (no permissions)
    Tenant::create(
        &pool,
        "t-noperm",
        "NoPerms",
        Some("noperm@test.com"),
        None,
        None,
        None,
    )
    .await
    .unwrap();

    let token = make_token("t-noperm", "test-secret-key");

    let resp = client
        .get(format!("{}/api/manage/tenants", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();

    assert_eq!(
        resp.status(),
        403,
        "Tenant without permissions should get 403"
    );
}

#[tokio::test]
async fn management_api_with_permissions_succeeds() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    // Create tenant + group + permission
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
    .unwrap();
    Group::create(&pool, "g-admin", "admins", "").await.unwrap();
    Group::add_member(&pool, "g-admin", "t-admin")
        .await
        .unwrap();
    Group::add_permission(&pool, "p1", "g-admin", "grant", "tenants:*:read")
        .await
        .unwrap();

    let token = make_token("t-admin", "test-secret-key");

    let resp = client
        .get(format!("{}/api/manage/tenants", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();

    assert_eq!(
        resp.status(),
        200,
        "Tenant with read permission should succeed"
    );
    let body: serde_json::Value = resp.json().await.unwrap();
    assert!(body.is_array());
}

#[tokio::test]
async fn management_api_denied_for_wrong_action() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    // Tenant with only read permission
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
    .unwrap();
    Group::create(&pool, "g-read", "readers", "").await.unwrap();
    Group::add_member(&pool, "g-read", "t-reader")
        .await
        .unwrap();
    Group::add_permission(&pool, "p1", "g-read", "grant", "tenants:*:read")
        .await
        .unwrap();

    let token = make_token("t-reader", "test-secret-key");

    // DELETE requires "delete" action, tenant only has "read"
    let resp = client
        .delete(format!("{}/api/manage/tenants/some-id", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();

    assert_eq!(
        resp.status(),
        403,
        "Tenant with only read permission should be denied delete"
    );
}

// ---------------------------------------------------------------------------
// Tenant management CRUD via API
// ---------------------------------------------------------------------------

#[tokio::test]
async fn management_tenant_crud_flow() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    // Create admin tenant with broad permissions
    Tenant::create(
        &pool,
        "t-super",
        "Super",
        Some("super@test.com"),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    Group::create(&pool, "g-super", "superadmins", "")
        .await
        .unwrap();
    Group::add_member(&pool, "g-super", "t-super")
        .await
        .unwrap();
    Group::add_permission(&pool, "p1", "g-super", "grant", "tenants:*:read")
        .await
        .unwrap();
    Group::add_permission(&pool, "p2", "g-super", "grant", "tenants:*:write")
        .await
        .unwrap();
    Group::add_permission(&pool, "p3", "g-super", "grant", "tenants:*:delete")
        .await
        .unwrap();
    Group::add_permission(&pool, "p4", "g-super", "grant", "tenants:*:configure")
        .await
        .unwrap();

    let token = make_token("t-super", "test-secret-key");

    // List tenants
    let resp = client
        .get(format!("{}/api/manage/tenants", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);

    // Get specific tenant
    let resp = client
        .get(format!("{}/api/manage/tenants/t-super", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();
    let status = resp.status();
    let body_text = resp.text().await.unwrap();
    assert_eq!(
        status.as_u16(),
        200,
        "GET tenant by id failed: status={}, body={}",
        status,
        body_text
    );
    let body: serde_json::Value = serde_json::from_str(&body_text).unwrap();
    assert_eq!(body["display_name"], "Super");

    // Update tenant
    let resp = client
        .put(format!("{}/api/manage/tenants/t-super", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .json(&serde_json::json!({"display_name": "SuperAdmin"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let body: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(body["display_name"], "SuperAdmin");

    // Get non-existent tenant
    let resp = client
        .get(format!("{}/api/manage/tenants/nonexistent", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 404);
}

// ---------------------------------------------------------------------------
// Group management via API
// ---------------------------------------------------------------------------

#[tokio::test]
async fn management_group_crud_flow() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    // Create admin with group permissions
    Tenant::create(&pool, "t-ga", "GroupAdmin", None, None, None, None)
        .await
        .unwrap();
    Group::create(&pool, "g-ga", "groupadmins", "")
        .await
        .unwrap();
    Group::add_member(&pool, "g-ga", "t-ga").await.unwrap();
    Group::add_permission(&pool, "p1", "g-ga", "grant", "groups:*:read")
        .await
        .unwrap();
    Group::add_permission(&pool, "p2", "g-ga", "grant", "groups:*:write")
        .await
        .unwrap();
    Group::add_permission(&pool, "p3", "g-ga", "grant", "groups:*:delete")
        .await
        .unwrap();
    Group::add_permission(&pool, "p4", "g-ga", "grant", "groups:*:manage")
        .await
        .unwrap();

    let token = make_token("t-ga", "test-secret-key");

    // Create group via API
    let resp = client
        .post(format!("{}/api/manage/groups", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .json(&serde_json::json!({"name": "testgroup", "description": "A test group"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 201);
    let body: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(body["name"], "testgroup");
    let group_id = body["id"].as_str().unwrap().to_string();

    // List groups
    let resp = client
        .get(format!("{}/api/manage/groups", base_url))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);

    // Delete group
    let resp = client
        .delete(format!("{}/api/manage/groups/{}", base_url, group_id))
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
}

// ---------------------------------------------------------------------------
// Health check (unauthenticated)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn health_check_no_auth_required() {
    let (client, base_url, _pool, _dir) = setup_auth_server().await;

    let resp = client
        .get(format!("{}/api/health", base_url))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 200);
}

// ---------------------------------------------------------------------------
// Tenant creation via the management API
// ---------------------------------------------------------------------------

/// `POST /api/manage/tenants` is an operator creating a tenant: enabled at
/// once, with the id given or a generated one, and 409 for an id already
/// taken. The write permission on tenants is what it takes.
#[tokio::test]
async fn management_create_tenant() {
    let (client, base_url, pool, _dir) = setup_auth_server().await;

    Tenant::create(&pool, "t-admin", "Admin", None, None, None, None)
        .await
        .unwrap();
    Group::create(&pool, "g-admin", "admins", "").await.unwrap();
    Group::add_member(&pool, "g-admin", "t-admin")
        .await
        .unwrap();
    Group::add_permission(&pool, "p1", "g-admin", "grant", "tenants:*:write")
        .await
        .unwrap();
    Group::add_permission(
        &pool,
        "p1-configure",
        "g-admin",
        "grant",
        "tenants:*:configure",
    )
    .await
    .unwrap();
    let token = make_token("t-admin", "test-secret-key");
    let post = |body: serde_json::Value| {
        client
            .post(format!("{}/api/manage/tenants", base_url))
            .header("Authorization", format!("Bearer {}", token))
            .json(&body)
            .send()
    };

    // An explicit id.
    let resp = post(serde_json::json!({"id": "vm-1", "display_name": "VM one"}))
        .await
        .unwrap();
    assert_eq!(resp.status(), 201);
    let body: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(body["id"], "vm-1");
    assert_eq!(body["display_name"], "VM one");
    assert_eq!(body["enabled"], true);
    assert!(body["email"].is_null());
    let created = Tenant::by_id(&pool, "vm-1").await.unwrap().unwrap();
    assert!(created.enabled && created.password_hash.is_none());

    // The same id again.
    let resp = post(serde_json::json!({"id": "vm-1", "display_name": "Again"}))
        .await
        .unwrap();
    assert_eq!(resp.status(), 409);

    // No id: one is generated.
    let resp = post(serde_json::json!({"display_name": "Generated"}))
        .await
        .unwrap();
    assert_eq!(resp.status(), 201);
    let body: serde_json::Value = resp.json().await.unwrap();
    let id = body["id"].as_str().unwrap();
    assert!(
        uuid::Uuid::parse_str(id).is_ok(),
        "generated id is a UUID: {id}"
    );
    assert!(Tenant::by_id(&pool, id).await.unwrap().is_some());

    // A name is required.
    // A colon in an id is part of the id (a Tailscale tenant is ts:<login>:<node>),
    // and the tenant is as manageable as any other.
    let resp = post(serde_json::json!({"id": "ts:me:laptop", "display_name": "Colon"}))
        .await
        .unwrap();
    assert_eq!(resp.status(), 201);
    let resp = client
        .post(format!(
            "{}/api/manage/tenants/ts:me:laptop/ip-mappings",
            base_url
        ))
        .bearer_auth(&token)
        .json(&serde_json::json!({"ip_address": "10.0.0.9"}))
        .send()
        .await
        .unwrap();
    assert_eq!(
        resp.status(),
        201,
        "a tenant whose id holds colons must be configurable"
    );

    let resp = post(serde_json::json!({"display_name": "  "}))
        .await
        .unwrap();
    assert_eq!(resp.status(), 400);

    // Reading is not writing.
    Tenant::create(&pool, "t-reader", "Reader", None, None, None, None)
        .await
        .unwrap();
    Group::create(&pool, "g-read", "readers", "").await.unwrap();
    Group::add_member(&pool, "g-read", "t-reader")
        .await
        .unwrap();
    Group::add_permission(&pool, "p2", "g-read", "grant", "tenants:*:read")
        .await
        .unwrap();
    let resp = client
        .post(format!("{}/api/manage/tenants", base_url))
        .header(
            "Authorization",
            format!("Bearer {}", make_token("t-reader", "test-secret-key")),
        )
        .json(&serde_json::json!({"display_name": "Nope"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 403);
}

/// A tenant's egress policy is set, read back and removed at the API, is in
/// force on the proxy's policy stack the moment it is set, and a document
/// that fails to compile or fails its checks is refused without touching
/// the policy the tenant had.
#[tokio::test]
async fn management_tenant_policy_flow() {
    let floor = Policy::from_toml(
        "[sets]\nprivate = [\"10.0.0.0/8\"]\n[[rules]]\neffect = \"forbid\"\ndst = [\"@private:*\"]\n",
        Origin::Instance,
    )
    .unwrap();
    let egress = Arc::new(Egress::new(floor));
    let (client, base_url, pool, _dir) = setup_auth_server_with(Arc::clone(&egress)).await;

    Tenant::create(&pool, "t-admin", "Admin", None, None, None, None)
        .await
        .unwrap();
    Group::create(&pool, "g-admin", "admins", "").await.unwrap();
    Group::add_member(&pool, "g-admin", "t-admin")
        .await
        .unwrap();
    for (id, resource) in [
        ("p-conf", "tenants:*:configure"),
        ("p-read", "tenants:*:read"),
    ] {
        Group::add_permission(&pool, id, "g-admin", "grant", resource)
            .await
            .unwrap();
    }
    Tenant::create(&pool, "vm", "A guest", None, None, None, None)
        .await
        .unwrap();
    let token = make_token("t-admin", "test-secret-key");
    let url = format!("{}/api/manage/tenants/vm/policy", base_url);
    let public: std::net::IpAddr = "93.184.216.34".parse().unwrap();
    let vm = EgressClient {
        tenant: Some("vm".into()),
        ip: None,
    };
    let put = |body: serde_json::Value| client.put(&url).bearer_auth(&token).json(&body).send();

    // Nothing yet: the floor alone.
    assert!(
        egress
            .decide(&vm, Some("www.example.com"), Some(public), 443)
            .is_permit()
    );
    let resp = client.get(&url).bearer_auth(&token).send().await.unwrap();
    assert_eq!(resp.status(), 404);

    let good = serde_json::json!({
        "default": "forbid",
        "rules": [{"effect": "permit", "dst": ["api.example.com:443"], "comment": "the API"}],
        "checks": [{"permit": ["api.example.com:443"],
                    "forbid": ["api.example.com:80", "www.example.com:443", "10.0.0.5:443"]}]
    });
    let resp = put(good).await.unwrap();
    let status = resp.status();
    let body = resp.text().await.unwrap();
    assert_eq!(status, 200, "{body}");
    // In force at once.
    assert!(
        egress
            .decide(&vm, Some("api.example.com"), Some(public), 443)
            .is_permit()
    );
    assert!(
        !egress
            .decide(&vm, Some("www.example.com"), Some(public), 443)
            .is_permit()
    );
    assert!(
        !egress
            .decide(&vm, Some("api.example.com"), Some(public), 80)
            .is_permit()
    );
    // For this tenant only.
    assert!(
        egress
            .decide(
                &EgressClient::default(),
                Some("www.example.com"),
                Some(public),
                443
            )
            .is_permit()
    );

    // Read back as written.
    let got: PolicyDoc = client
        .get(&url)
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(got.default, Some(Effect::Forbid));
    assert_eq!(got.rules.len(), 1);
    assert_eq!(got.rules[0].dst, ["api.example.com:443"]);
    assert_eq!(got.checks.len(), 1);

    // A tenant's rules are about its own traffic.
    let resp =
        put(serde_json::json!({"rules": [{"effect": "permit", "src": ["*"], "dst": ["*:*"]}]}))
            .await
            .unwrap();
    let status = resp.status();
    let body = resp.text().await.unwrap();
    assert_eq!(status, 400, "{body}");
    assert!(body.contains("src is `self`"), "{body}");
    // A check that does not hold refuses the document.
    let resp = put(
        serde_json::json!({"default": "forbid", "checks": [{"permit": ["api.example.com:443"]}]}),
    )
    .await
    .unwrap();
    let status = resp.status();
    let body = resp.text().await.unwrap();
    assert_eq!(status, 400, "{body}");
    assert!(
        body.contains("check 1: expected permit for api.example.com:443, got forbid"),
        "{body}"
    );
    // So does a set nobody defines, and a destination without a port.
    let resp = put(serde_json::json!({"rules": [{"effect": "forbid", "dst": ["@nowhere:*"]}]}))
        .await
        .unwrap();
    assert_eq!(resp.status(), 400);
    let resp =
        put(serde_json::json!({"rules": [{"effect": "permit", "dst": ["api.example.com"]}]}))
            .await
            .unwrap();
    assert_eq!(resp.status(), 400);
    // And the policy the tenant had is untouched by all of that.
    assert!(
        egress
            .decide(&vm, Some("api.example.com"), Some(public), 443)
            .is_permit()
    );
    assert!(
        !egress
            .decide(&vm, Some("www.example.com"), Some(public), 443)
            .is_permit()
    );

    // A tenant that does not exist.
    let resp = client
        .put(format!("{}/api/manage/tenants/nobody/policy", base_url))
        .bearer_auth(&token)
        .json(&serde_json::json!({"default": "forbid"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 404);

    // Reading is not configuring.
    Tenant::create(&pool, "t-reader", "Reader", None, None, None, None)
        .await
        .unwrap();
    Group::create(&pool, "g-read", "readers", "").await.unwrap();
    Group::add_member(&pool, "g-read", "t-reader")
        .await
        .unwrap();
    Group::add_permission(&pool, "p2", "g-read", "grant", "tenants:*:read")
        .await
        .unwrap();
    let resp = client
        .put(&url)
        .bearer_auth(make_token("t-reader", "test-secret-key"))
        .json(&serde_json::json!({"default": "permit"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 403);

    // Removed: the floor alone again.
    let resp = client
        .delete(&url)
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    assert!(
        egress
            .decide(&vm, Some("www.example.com"), Some(public), 443)
            .is_permit()
    );
    assert!(egress.tenant("vm").is_none());
    let resp = client
        .delete(&url)
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 404);
    let resp = client.get(&url).bearer_auth(&token).send().await.unwrap();
    assert_eq!(resp.status(), 404);
}

// ---------------------------------------------------------------------------
// The local operator token (mission 7): the bearer of the token the proxy
// wrote for the uid that owns its data directory acts as the admin account;
// nothing else gains anything from it existing.
// ---------------------------------------------------------------------------

/// A server that accepts a local operator token for `t-admin` (an account
/// that may read tenants), and the token as the CLI would read it.
async fn setup_operator_server() -> (reqwest::Client, String, String, OperatorFixture) {
    use std::os::unix::fs::PermissionsExt as _;
    let data_dir = tempdir().unwrap();
    std::fs::set_permissions(data_dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let (operator, issued) =
        local_operator::issue(data_dir.path(), "t-admin", Some("admin@test.com")).unwrap();
    let token = local_operator::read(data_dir.path()).unwrap().unwrap();

    let (client, base_url, pool, dir) =
        setup_auth_server_full(Arc::new(Egress::permissive()), Some(operator)).await;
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
    .unwrap();
    Group::create(&pool, "g-admin", "admins", "").await.unwrap();
    Group::add_member(&pool, "g-admin", "t-admin")
        .await
        .unwrap();
    Group::add_permission(&pool, "p1", "g-admin", "grant", "tenants:*:read")
        .await
        .unwrap();
    (client, base_url, token, (data_dir, issued, dir))
}

/// What must live as long as the test: the data directory, the token file
/// and the database directory.
type OperatorFixture = (
    tempfile::TempDir,
    local_operator::IssuedToken,
    tempfile::TempDir,
);

#[tokio::test]
async fn the_local_operator_token_acts_as_the_admin_account() {
    let (client, base_url, token, _dir) = setup_operator_server().await;
    let resp = client
        .get(format!("{base_url}/api/manage/tenants"))
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
}

#[tokio::test]
async fn without_the_token_or_with_another_nothing_is_gained() {
    let (client, base_url, token, _dir) = setup_operator_server().await;
    let url = format!("{base_url}/api/manage/tenants");

    // No credential at all: a remote client, a plugin, another uid.
    let resp = client.get(&url).send().await.unwrap();
    assert_eq!(resp.status(), 401, "no credential");

    // A wrong one, and one that differs in its last character only.
    let mut near = token.clone();
    let last = near.pop().unwrap();
    near.push(if last == '0' { '1' } else { '0' });
    for wrong in ["not-the-token".to_string(), near, format!("{token}0")] {
        let resp = client
            .get(&url)
            .header("Authorization", format!("Bearer {wrong}"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 401, "a wrong token");
    }
}

/// CSRF: what a browser attaches on its own for a page (cookies) carries no
/// authority, even if it held the token's value; only the bearer header,
/// which a page cannot set without knowing the token, does.
#[tokio::test]
async fn a_browser_style_request_gains_nothing() {
    let (client, base_url, token, _dir) = setup_operator_server().await;
    let resp = client
        .get(format!("{base_url}/api/manage/tenants"))
        .header("Cookie", format!("token={token}; operator.token={token}"))
        .header("Origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 401, "a cookie is not a credential");
    let resp = client
        .post(format!("{base_url}/api/plugins"))
        .header("Cookie", format!("token={token}"))
        .header("Origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 401, "nor for a plugin upload");
}

/// A plugin's recovery policy is the admin API's like plugin install: no
/// credential gets nothing, and a credential without write on plugins
/// (here the operator's, granted only `tenants:*:read`) cannot switch a
/// plugin to fail open.
#[tokio::test]
async fn setting_a_plugins_recovery_needs_the_admin_api() {
    let (client, base_url, token, _dir) = setup_operator_server().await;
    let url = format!("{base_url}/api/plugins/ezco/ytfilter/recovery");
    let body = serde_json::json!({"mode": "fail-open"});
    let resp = client.put(&url).json(&body).send().await.unwrap();
    assert_eq!(resp.status(), 401, "no credential");
    let resp = client
        .put(&url)
        .header("Cookie", format!("token={token}"))
        .header("Origin", "https://evil.example")
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 401, "a cookie is not a credential");
    let resp = client
        .put(&url)
        .header("Authorization", format!("Bearer {token}"))
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(
        resp.status(),
        403,
        "read on tenants is not write on plugins"
    );
}
