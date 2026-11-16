// SPDX-License-Identifier: AGPL-3.0-only
use crate::db::Db;
use crate::db::Migrate as _;
use crate::plugins::registry::PluginRegistry;
use crate::test_utils::{create_ca_and_config, test_component_path};
use crate::wasm::Runtime;
use crate::web::WebServer;
use anyhow::Result;
use std::sync::Arc;
use tempfile::tempdir;

#[tokio::test]
async fn test_plugin_upsert() -> Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();

    // Create CA and config
    let (ca, config) = create_ca_and_config().await;

    // Create a temporary database for testing
    let temp_dir = tempdir().unwrap();
    let db_path = temp_dir.path().join("test.db");
    let db = Db::from_path(db_path, "test_password").await.unwrap();
    db.migrate().await.unwrap();

    // Create runtime
    let runtime = Runtime::try_default().unwrap();

    // Create plugin registry
    let plugin_registry = Arc::new(PluginRegistry::new(db, runtime)?);

    let mut web_server = WebServer::new(ca.clone(), Some(plugin_registry), config);
    web_server.start().await.unwrap();
    let bind_addr = web_server.listen_addr().unwrap();

    let wasm_path = test_component_path()?;
    let component_bytes = std::fs::read(&wasm_path)?;

    // Create a temporary file with the component bytes for upload
    let temp_file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(temp_file.path(), &component_bytes).unwrap();

    // Create form with file upload
    let form = reqwest::multipart::Form::new()
        .file("file", temp_file.path())
        .await
        .unwrap();

    // Create HTTP client that accepts self-signed certificates
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .build()
        .unwrap();

    let response = client
        .post(format!("https://{}/api/plugins", bind_addr))
        .multipart(form)
        .send()
        .await
        .unwrap();

    assert!(
        response.status().is_success(),
        "Expected successful response, got: {} - {}",
        response.status(),
        response
            .text()
            .await
            .unwrap_or_else(|_| "Unable to read response body".to_string())
    );
    Ok(())
}

/// PUT /api/plugins/{ns}/{name}/config sets a plugin's global configuration:
/// a plugin that is not installed is 404, a setting the plugin does not
/// declare is refused with the declared ones named, and nothing is written.
#[tokio::test]
async fn plugin_config_endpoint_refuses_what_the_plugin_does_not_declare() -> Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let temp_dir = tempdir().unwrap();
    let db = Db::from_path(temp_dir.path().join("test.db"), "test_password")
        .await
        .unwrap();
    db.migrate().await.unwrap();
    let pool = db.pool.clone();
    let runtime = Runtime::try_default().unwrap();
    let plugin_registry = Arc::new(PluginRegistry::new(db, runtime)?);

    let mut web_server = WebServer::new(ca.clone(), Some(plugin_registry), config);
    web_server.start().await.unwrap();
    let bind_addr = web_server.listen_addr().unwrap();
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .build()
        .unwrap();

    // Install the test component, which declares no settings.
    let form = reqwest::multipart::Form::new()
        .file("file", test_component_path()?)
        .await
        .unwrap();
    let response = client
        .post(format!("https://{}/api/plugins", bind_addr))
        .multipart(form)
        .send()
        .await
        .unwrap();
    assert!(response.status().is_success());

    let response = client
        .put(format!(
            "https://{}/api/plugins/ezco/nonexistent/config",
            bind_addr
        ))
        .json(&serde_json::json!({"config": {"rules": "[]"}}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);

    let response = client
        .put(format!(
            "https://{}/api/plugins/ezco/wasm-test-component/config",
            bind_addr
        ))
        .json(&serde_json::json!({"config": {"rules": "[]"}}))
        .send()
        .await
        .unwrap();
    let status = response.status();
    let body = response.text().await.unwrap();
    assert_eq!(status, 400, "{body}");
    assert!(body.contains("no setting named `rules`"), "{body}");
    assert!(body.contains("declares: none"), "{body}");

    let rows: Vec<(String,)> =
        sqlx::query_as("SELECT input_name FROM plugin_configuration WHERE name = ?")
            .bind("wasm-test-component")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(rows.is_empty(), "nothing was written: {rows:?}");
    Ok(())
}

/// PUT /api/manage/config must update the *running* process's config, so a
/// subsequent GET reflects the change (not just persist to disk while the
/// running server keeps serving the startup snapshot).
#[tokio::test]
async fn config_update_is_reflected_in_running_process() -> Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let (ca, mut config) = create_ca_and_config().await;
    config.auth.enabled = false; // reachable without a token for the test
    config.plugins.timeout_ms = 1000;

    let temp_dir = tempdir().unwrap();
    let db_path = temp_dir.path().join("test.db");
    let db = Db::from_path(db_path, "test_password").await.unwrap();
    db.migrate().await.unwrap();
    let pool = db.pool.clone();

    let runtime = Runtime::try_default().unwrap();
    let plugin_registry = Arc::new(PluginRegistry::new(db, runtime).unwrap());

    let cfg_path = temp_dir.path().join("config.toml");
    let mut web_server =
        WebServer::new(ca, Some(plugin_registry), config).with_config_path(cfg_path.clone());
    web_server = web_server.with_db_pool(pool);
    web_server.start().await.unwrap();
    let bind_addr = web_server.listen_addr().unwrap();
    // Keep the server alive for the rest of the test; the process
    // exits at the end, so leaking it is the intent.
    #[allow(clippy::mem_forget, reason = "test fixture outlives the test body")]
    std::mem::forget(web_server);

    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .build()
        .unwrap();
    let base = format!("https://{}", bind_addr);

    // Sanity: GET reports the startup value.
    let got: serde_json::Value = client
        .get(format!("{}/api/manage/config", base))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(got["plugins_timeout_ms"], 1000);

    // Change the value via PUT.
    let mut updated = got.clone();
    updated["plugins_timeout_ms"] = serde_json::json!(7777);
    let put = client
        .put(format!("{}/api/manage/config", base))
        .json(&updated)
        .send()
        .await
        .unwrap();
    assert_eq!(put.status(), 200, "PUT /api/manage/config should succeed");

    // GET again: the running process must reflect the new value.
    let after: serde_json::Value = client
        .get(format!("{}/api/manage/config", base))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        after["plugins_timeout_ms"], 7777,
        "running process config should reflect the PUT update"
    );
    Ok(())
}

/// The policy per plugin, by the admin API: set at install
/// (`?recovery=fail-open`), shown on the plugin resource with each value
/// marked, changed by `PUT .../recovery` (live in the registry and written
/// to the row), zero refused, and both routes in the OpenAPI document.
#[tokio::test]
async fn plugin_recovery_is_set_and_shown_by_the_api() -> Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let temp_dir = tempdir()?;
    let db = Db::from_path(temp_dir.path().join("test.db"), "test_password").await?;
    db.migrate().await?;
    let runtime = Runtime::try_default()?;
    let registry = Arc::new(PluginRegistry::new(db.clone(), runtime)?);
    let mut web_server = WebServer::new(ca.clone(), Some(Arc::clone(&registry)), config);
    web_server.start().await?;
    let base = format!(
        "https://{}",
        web_server.listen_addr().expect("the server is listening")
    );
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .build()?;

    let form = reqwest::multipart::Form::new()
        .file("file", test_component_path()?)
        .await?;
    let response = client
        .post(format!("{base}/api/plugins?recovery=fail-open"))
        .multipart(form)
        .send()
        .await?;
    let status = response.status();
    let text = response.text().await?;
    assert!(status.is_success(), "{status}: {text}");
    assert!(
        text.contains(crate::plugins::limits::FAIL_OPEN_NOTICE),
        "the install says what fail-open means: {text}"
    );

    let listed: serde_json::Value = client
        .get(format!("{base}/api/plugins"))
        .send()
        .await?
        .json()
        .await?;
    let recovery = &listed[0]["recovery"];
    assert_eq!(recovery["mode"]["value"], "fail-open", "{listed}");
    assert_eq!(recovery["mode"]["set_here"], true, "{listed}");
    assert_eq!(recovery["breaker"]["value"], "on", "fail-open-only: on");
    assert_eq!(recovery["breaker"]["set_here"], false);

    let path = format!("{base}/api/plugins/ezco/wasm-test-component/recovery");
    let refused = client
        .put(&path)
        .json(&serde_json::json!({"breaker_failures": 0}))
        .send()
        .await?;
    assert_eq!(refused.status(), 400);
    let unknown = client
        .put(format!("{base}/api/plugins/ezco/nonexistent/recovery"))
        .json(&serde_json::json!({"mode": "fail-closed"}))
        .send()
        .await?;
    assert_eq!(unknown.status(), 404);

    let reply: serde_json::Value = client
        .put(&path)
        .json(&serde_json::json!({"mode": "fail-closed", "breaker_cooldown_secs": "manual"}))
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(reply["recovery"]["mode"]["value"], "fail-closed", "{reply}");
    assert_eq!(reply["recovery"]["breaker"]["value"], "off", "{reply}");
    assert!(reply.get("notice").is_none(), "{reply}");
    let plugin = registry
        .plugins()
        .get("ezco/wasm-test-component")
        .cloned()
        .expect("installed");
    assert_eq!(
        registry.overrides_of(&plugin).recovery,
        Some(crate::plugins::limits::RecoveryPolicy::FailClosed),
        "live at the next event"
    );
    let stored = crate::plugins::registry::stored_overrides(&db, "ezco", "wasm-test-component")
        .await?
        .expect("a row");
    assert_eq!(
        stored.breaker_cooldown,
        Some(crate::plugins::limits::Cooldown::Manual)
    );

    let doc = client
        .get(format!("{base}/api/docs/openapi.json"))
        .send()
        .await?
        .text()
        .await?;
    assert!(
        doc.contains("/api/plugins/{namespace}/{name}/recovery"),
        "the route is documented"
    );
    Ok(())
}
