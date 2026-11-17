// SPDX-License-Identifier: AGPL-3.0-only
use crate::db::Migrate as _;
use crate::{
    Db, Runtime,
    cli::load_plugins_from_directory,
    config::{Instance, PluginScopedConfig},
    plugins::{WitmPlugin, registry::PluginRegistry},
    test_utils::test_component_path,
    wasm::bindgen::Event,
};
use anyhow::Result;
use cel_cxx::{Env, EnvBuilder};
use std::path::Path;
use std::sync::Arc;
use tempfile::tempdir;

use super::plugin;

/// Helper function to create a static CEL environment for tests
fn create_static_cel_env() -> Result<&'static Env<'static>> {
    let env = Event::register(EnvBuilder::new())?.build()?;
    // Leak the env to get a static reference since it contains only static data
    // and we want it to live for the program duration
    Ok(Box::leak(Box::new(env)))
}

/// Test helper that creates the plugin-command config scope with test paths
fn create_test_config(temp_path: &Path) -> PluginScopedConfig {
    let mut config = PluginScopedConfig::default();
    config.db.db_path = temp_path.join("test.db");
    config.db.db_password = Some("test_password".into());
    config.tls.cert_dir = temp_path.join("certs");
    config
        .with_resolved_paths(&Instance::default())
        .expect("Failed to resolve paths in test config")
}

#[tokio::test]
async fn test_witm_plugin_add_local_wasm() -> Result<()> {
    // Create a temporary directory for the test config
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();

    let config = create_test_config(temp_path);
    let plugin_handler = plugin::PluginHandler::new(config, Instance::default(), true);

    // Test path to the signed WASM component
    let wasm_path = test_component_path()?;

    // Test adding the plugin
    plugin_handler
        .handle(&plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: wasm_path.clone(),
            public_key: None,
            recovery: None,
            breaker: None,
            clear_limits: false,
        }))
        .await?;

    // Verify the plugin was actually added to the database
    let db_file_path = temp_path.join("test.db");
    let mut db = Db::from_path(db_file_path, "test_password").await.unwrap();

    // Create runtime to check plugins
    let runtime = Runtime::try_default().unwrap();
    let env = create_static_cel_env()?;
    let plugins = WitmPlugin::all(
        &mut db,
        &runtime.engine,
        env,
        &crate::plugins::grants::shared()?,
    )
    .await
    .unwrap();
    assert!(
        !plugins.is_empty(),
        "No plugins found in database after adding"
    );

    // Verify the specific test plugin was added with its expected properties
    let test_plugin = plugins
        .iter()
        .find(|p| p.name.contains("test") || p.namespace.contains("test"))
        .expect("Test plugin not found in database");

    assert!(
        !test_plugin.component_bytes.is_empty(),
        "Plugin component bytes should not be empty"
    );
    assert!(
        !test_plugin.publickey.is_empty(),
        "Plugin should have a public key"
    );
    Ok(())
}

#[tokio::test]
async fn test_witm_plugin_add_nonexistent_file() {
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();

    let config = create_test_config(temp_path);
    let plugin_handler = plugin::PluginHandler::new(config, Instance::default(), true);

    // Test with non-existent file
    let result = plugin_handler
        .handle(&plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: "/nonexistent/file.wasm".to_string(),
            public_key: None,
            recovery: None,
            breaker: None,
            clear_limits: false,
        }))
        .await;

    assert!(result.is_err(), "Should fail for non-existent file");
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("File does not exist")
    );
}

#[tokio::test]
async fn test_witm_plugin_add_non_wasm_file() {
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();
    let dummy_file = temp_path.join("not_a_wasm.txt");

    // Create a dummy non-WASM file
    std::fs::write(&dummy_file, "This is not a WASM file").unwrap();

    let config = create_test_config(temp_path);
    let plugin_handler = plugin::PluginHandler::new(config, Instance::default(), true);

    // Test with non-WASM file
    let result = plugin_handler
        .handle(&plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: dummy_file.to_str().unwrap().to_string(),
            public_key: None,
            recovery: None,
            breaker: None,
            clear_limits: false,
        }))
        .await;

    assert!(result.is_err(), "Should fail for non-WASM file");
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("Only .wasm files are supported")
    );
}

#[tokio::test]
async fn test_witm_plugin_remove_by_name() -> Result<()> {
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();

    let config = create_test_config(temp_path);
    let plugin_handler = plugin::PluginHandler::new(config, Instance::default(), true);

    // Test path to the signed WASM component
    let wasm_path = test_component_path()?;

    // Add the plugin first
    plugin_handler
        .handle(&plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: wasm_path.clone(),
            public_key: None,
            recovery: None,
            breaker: None,
            clear_limits: false,
        }))
        .await?;

    // Verify plugin was added
    let db_file_path = temp_path.join("test.db");
    let mut db = Db::from_path(db_file_path, "test_password").await.unwrap();

    let runtime = Runtime::try_default().unwrap();
    let env = create_static_cel_env()?;
    let plugins_before = WitmPlugin::all(
        &mut db,
        &runtime.engine,
        env,
        &crate::plugins::grants::shared()?,
    )
    .await
    .unwrap();
    assert!(!plugins_before.is_empty(), "No plugins found after adding");

    let test_plugin = &plugins_before[0];
    let plugin_name = &test_plugin.name;

    // Test removing the plugin by name
    plugin_handler
        .handle(&plugin::PluginCommands::Remove(plugin::PluginRemoveArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            plugin_name: plugin_name.clone(),
        }))
        .await?;

    // Verify plugin was removed
    let plugins_after = WitmPlugin::all(
        &mut db,
        &runtime.engine,
        env,
        &crate::plugins::grants::shared()?,
    )
    .await
    .unwrap();
    assert!(
        plugins_after.is_empty(),
        "Plugin was not removed from database"
    );
    Ok(())
}

#[tokio::test]
async fn test_witm_plugin_remove_by_namespace_name() -> Result<()> {
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();

    let config = create_test_config(temp_path);
    let plugin_handler = plugin::PluginHandler::new(config, Instance::default(), true);

    // Test path to the signed WASM component
    let wasm_path = test_component_path()?;

    // Add the plugin first
    plugin_handler
        .handle(&plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: wasm_path.clone(),
            public_key: None,
            recovery: None,
            breaker: None,
            clear_limits: false,
        }))
        .await?;

    // Verify plugin was added and get its full ID
    let db_file_path = temp_path.join("test.db");
    let mut db = Db::from_path(db_file_path, "test_password").await.unwrap();

    let runtime = Runtime::try_default().unwrap();
    let env = create_static_cel_env()?;
    let plugins_before = WitmPlugin::all(
        &mut db,
        &runtime.engine,
        env,
        &crate::plugins::grants::shared()?,
    )
    .await
    .unwrap();
    assert!(!plugins_before.is_empty(), "No plugins found after adding");

    let test_plugin = &plugins_before[0];
    let full_plugin_id = format!("{}/{}", test_plugin.namespace, test_plugin.name);

    // Test removing the plugin by namespace/name
    plugin_handler
        .handle(&plugin::PluginCommands::Remove(plugin::PluginRemoveArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            plugin_name: full_plugin_id.clone(),
        }))
        .await?;

    // Verify plugin was removed
    let plugins_after = WitmPlugin::all(
        &mut db,
        &runtime.engine,
        env,
        &crate::plugins::grants::shared()?,
    )
    .await
    .unwrap();
    assert!(
        plugins_after.is_empty(),
        "Plugin was not removed from database"
    );
    Ok(())
}

#[tokio::test]
async fn test_witm_plugin_remove_nonexistent() {
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();

    let config = create_test_config(temp_path);
    let plugin_handler = plugin::PluginHandler::new(config, Instance::default(), true);

    // Test removing a nonexistent plugin
    let result = plugin_handler
        .handle(&plugin::PluginCommands::Remove(plugin::PluginRemoveArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            plugin_name: "nonexistent_plugin".to_string(),
        }))
        .await;
    assert!(
        result.is_ok(),
        "Should not fail when removing nonexistent plugin"
    );
}

#[tokio::test]
async fn test_plugin_dir_loading() -> Result<()> {
    // Create temporary directories
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();
    let plugin_dir = temp_path.join("plugins");
    std::fs::create_dir_all(&plugin_dir)?;

    // Initialize database
    let db_path = temp_path.join("test.db");
    let db = Db::from_path(db_path, "test_password").await?;
    db.migrate().await?;

    // Create runtime and plugin registry
    let runtime = Runtime::try_default()?;
    let registry = PluginRegistry::new(db, runtime)?;
    let registry = Arc::new(registry);

    // Initially, plugin directory is empty, so no plugins should be loaded
    load_plugins_from_directory(&plugin_dir, registry.clone()).await?;
    assert!(
        registry.plugins().is_empty(),
        "No plugins should be loaded from empty directory"
    );

    // Copy test component to plugin directory
    let wasm_path = test_component_path()?;
    let dest_path = plugin_dir.join("test_plugin.wasm");
    std::fs::copy(&wasm_path, &dest_path)?;

    // Load plugins again - should find the plugin now
    load_plugins_from_directory(&plugin_dir, registry.clone()).await?;
    assert_eq!(
        registry.plugins().len(),
        1,
        "Expected exactly one plugin to be loaded from directory"
    );

    Ok(())
}

#[tokio::test]
async fn test_plugin_dir_invalid_wasm_skipped() -> Result<()> {
    // Create temporary directories
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();
    let plugin_dir = temp_path.join("plugins");
    std::fs::create_dir_all(&plugin_dir)?;

    // Initialize database
    let db_path = temp_path.join("test.db");
    let db = Db::from_path(db_path, "test_password").await?;
    db.migrate().await?;

    // Create runtime and plugin registry
    let runtime = Runtime::try_default()?;
    let registry = PluginRegistry::new(db, runtime)?;
    let registry = Arc::new(registry);

    // Create an invalid wasm file
    let invalid_path = plugin_dir.join("invalid.wasm");
    std::fs::write(&invalid_path, b"not a valid wasm file")?;

    // Also copy a valid plugin
    let wasm_path = test_component_path()?;
    let valid_path = plugin_dir.join("valid_plugin.wasm");
    std::fs::copy(&wasm_path, &valid_path)?;

    // Load plugins - should load valid one and skip invalid
    let result = load_plugins_from_directory(&plugin_dir, registry.clone()).await;
    assert!(
        result.is_ok(),
        "Should not fail even with invalid wasm files"
    );

    assert_eq!(
        registry.plugins().len(),
        1,
        "Should load only the valid plugin, skipping invalid"
    );

    Ok(())
}

#[tokio::test]
async fn test_plugin_dir_non_wasm_files_ignored() -> Result<()> {
    // Create temporary directories
    let temp_dir = tempdir().unwrap();
    let temp_path = temp_dir.path();
    let plugin_dir = temp_path.join("plugins");
    std::fs::create_dir_all(&plugin_dir)?;

    // Initialize database
    let db_path = temp_path.join("test.db");
    let db = Db::from_path(db_path, "test_password").await?;
    db.migrate().await?;

    // Create runtime and plugin registry
    let runtime = Runtime::try_default()?;
    let registry = PluginRegistry::new(db, runtime)?;
    let registry = Arc::new(registry);

    // Create non-wasm files that should be ignored
    std::fs::write(plugin_dir.join("readme.txt"), b"readme content")?;
    std::fs::write(plugin_dir.join("config.json"), b"{}")?;

    // Copy a valid plugin
    let wasm_path = test_component_path()?;
    let valid_path = plugin_dir.join("plugin.wasm");
    std::fs::copy(&wasm_path, &valid_path)?;

    // Load plugins - should only load .wasm files
    load_plugins_from_directory(&plugin_dir, registry.clone()).await?;

    assert_eq!(
        registry.plugins().len(),
        1,
        "Should only load .wasm files, ignoring other extensions"
    );

    Ok(())
}

#[test]
fn admin_credentials_box_is_aligned_and_shows_the_password() {
    let boxed = super::admin_credentials_box("admin@localhost", "s3cret-pa55word-xyz");
    let widths: std::collections::HashSet<usize> =
        boxed.lines().map(|l| l.chars().count()).collect();
    assert_eq!(widths.len(), 1, "every line has the same width:\n{boxed}");
    assert!(boxed.contains("Password: s3cret-pa55word-xyz"));
    assert!(!boxed.contains("REDACTED"));
}

#[tokio::test]
async fn set_password_replaces_the_stored_hash() -> Result<()> {
    use crate::db::tenants::Tenant;
    use crate::web::auth::{hash_password, verify_password};

    let (db, _tmp) = crate::test_utils::create_db().await;
    let old = hash_password("old-password").unwrap();
    Tenant::create(
        &db.pool,
        "t1",
        "Admin",
        Some("admin@localhost"),
        Some(&old),
        None,
        None,
    )
    .await?;

    super::auth::set_password_for_email(&db, "admin@localhost", "new-password").await?;

    let tenant = Tenant::by_email(&db.pool, "admin@localhost")
        .await?
        .unwrap();
    let hash = tenant.password_hash.as_deref().unwrap();
    assert!(verify_password("new-password", hash).unwrap());
    assert!(!verify_password("old-password", hash).unwrap());

    let err = super::auth::set_password_for_email(&db, "nobody@localhost", "x")
        .await
        .unwrap_err();
    assert!(err.to_string().contains("No account"), "{err}");
    Ok(())
}

/// The policy per plugin, by command line, with no proxy running: set at
/// install, changed by `witm plugin recovery`, stored in the `limits` row
/// and read back by a fresh load (what a restart does). Before this build
/// every load path left the `limits` column out of its query, so stored
/// overrides were never read.
#[tokio::test]
async fn recovery_set_by_command_survives_a_restart() -> Result<()> {
    use crate::plugins::limits::{Cooldown, RecoveryPolicy};
    let temp_dir = tempdir()?;
    let temp_path = temp_dir.path();
    let config = create_test_config(temp_path);
    let handler = plugin::PluginHandler::new(config, Instance::default(), true);
    handler
        .handle(&plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: test_component_path()?,
            public_key: None,
            recovery: Some("fail-open".into()),
            breaker: Some("off".into()),
            clear_limits: false,
        }))
        .await?;

    let load = || async {
        let mut db = Db::from_path(temp_path.join("test.db"), "test_password").await?;
        let runtime = Runtime::try_default()?;
        let env = create_static_cel_env()?;
        let plugins = WitmPlugin::all(
            &mut db,
            &runtime.engine,
            env,
            &crate::plugins::grants::shared()?,
        )
        .await?;
        plugins
            .into_iter()
            .next()
            .ok_or_else(|| anyhow::anyhow!("the plugin is installed"))
    };
    let installed = load().await?;
    assert_eq!(installed.limits.recovery, Some(RecoveryPolicy::FailOpen));
    assert_eq!(installed.limits.breaker, Some(false));

    handler
        .handle(&plugin::PluginCommands::Recovery(
            plugin::PluginRecoveryArgs {
                globals: Default::default(),
                config: Default::default(),
                auth: Default::default(),
                plugin_name: installed.id(),
                mode: None,
                buffer_bytes: Some("4096".into()),
                breaker: Some("inherit".into()),
                breaker_failures: None,
                breaker_window_secs: None,
                breaker_cooldown_secs: Some("manual".into()),
                clear_limits: false,
            },
        ))
        .await?;
    let changed = load().await?;
    assert_eq!(
        changed.limits.recovery,
        Some(RecoveryPolicy::FailOpen),
        "kept"
    );
    assert_eq!(changed.limits.breaker, None, "inherit clears it");
    assert_eq!(changed.limits.max_event_recovery_buffer_bytes, Some(4096));
    assert_eq!(changed.limits.breaker_cooldown, Some(Cooldown::Manual));

    let refused = handler
        .handle(&plugin::PluginCommands::Recovery(
            plugin::PluginRecoveryArgs {
                globals: Default::default(),
                config: Default::default(),
                auth: Default::default(),
                plugin_name: installed.id(),
                mode: None,
                buffer_bytes: None,
                breaker: None,
                breaker_failures: Some("0".into()),
                breaker_window_secs: None,
                breaker_cooldown_secs: None,
                clear_limits: false,
            },
        ))
        .await;
    assert!(refused.is_err(), "zero failures is refused");
    Ok(())
}

/// Critique 5: stored limits that do not parse are not written over by a
/// change (which would keep only its own fields); the command says how to
/// clear them, and `--clear-limits` does. At load the plugin runs
/// fail-closed.
#[tokio::test]
async fn a_malformed_row_is_not_written_over_and_loads_fail_closed() -> Result<()> {
    use crate::plugins::limits::RecoveryPolicy;
    let temp_dir = tempdir()?;
    let temp_path = temp_dir.path();
    let handler =
        plugin::PluginHandler::new(create_test_config(temp_path), Instance::default(), true);
    handler
        .handle(&plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: test_component_path()?,
            public_key: None,
            recovery: None,
            breaker: None,
            clear_limits: false,
        }))
        .await?;
    let db = Db::from_path(temp_path.join("test.db"), "test_password").await?;
    sqlx::query("UPDATE plugins SET limits = '{\"recovery\":\"fail-sideways\"}'")
        .execute(&db.pool)
        .await?;
    let mut load_db = db.clone();
    let runtime = Runtime::try_default()?;
    let loaded = WitmPlugin::all(
        &mut load_db,
        &runtime.engine,
        create_static_cel_env()?,
        &crate::plugins::grants::shared()?,
    )
    .await?;
    let plugin = loaded.into_iter().next().expect("installed");
    assert_eq!(plugin.limits.recovery, Some(RecoveryPolicy::FailClosed));

    let args = |clear| plugin::PluginRecoveryArgs {
        globals: Default::default(),
        config: Default::default(),
        auth: Default::default(),
        plugin_name: plugin.id(),
        mode: Some("fail-open".into()),
        buffer_bytes: None,
        breaker: None,
        breaker_failures: None,
        breaker_window_secs: None,
        breaker_cooldown_secs: None,
        clear_limits: clear,
    };
    let refused = handler
        .handle(&plugin::PluginCommands::Recovery(args(false)))
        .await
        .expect_err("refused");
    assert!(
        format!("{refused:#}").contains("--clear-limits"),
        "{refused:#}"
    );
    let (stored,): (String,) = sqlx::query_as("SELECT limits FROM plugins")
        .fetch_one(&db.pool)
        .await?;
    assert!(
        stored.contains("fail-sideways"),
        "nothing written: {stored}"
    );

    handler
        .handle(&plugin::PluginCommands::Recovery(args(true)))
        .await?;
    let stored = crate::plugins::registry::stored_overrides(&db, "ezco", "wasm-test-component")
        .await?
        .expect("a row");
    assert_eq!(stored.recovery, Some(RecoveryPolicy::FailOpen));
    Ok(())
}

/// Critique 7 of item 4's second pass (the host review's R5): an update
/// over stored limits that do not parse is refused (it would write its own
/// fields and wipe the rest), and `--clear-limits` replaces them.
#[tokio::test]
async fn an_update_over_a_malformed_row_is_refused_unless_cleared() -> Result<()> {
    use crate::plugins::limits::RecoveryPolicy;
    let temp_dir = tempdir()?;
    let temp_path = temp_dir.path();
    let handler =
        plugin::PluginHandler::new(create_test_config(temp_path), Instance::default(), true);
    let add = |recovery: Option<&str>, clear: bool| {
        plugin::PluginCommands::Add(plugin::PluginAddArgs {
            globals: Default::default(),
            config: Default::default(),
            auth: Default::default(),
            source: test_component_path().expect("built"),
            public_key: None,
            recovery: recovery.map(str::to_string),
            breaker: None,
            clear_limits: clear,
        })
    };
    handler.handle(&add(None, false)).await?;
    let db = Db::from_path(temp_path.join("test.db"), "test_password").await?;
    sqlx::query("UPDATE plugins SET limits = '{\"recovery\":\"fail-sideways\"}'")
        .execute(&db.pool)
        .await?;
    let refused = handler
        .handle(&add(Some("fail-open"), false))
        .await
        .expect_err("refused");
    assert!(
        format!("{refused:#}").contains("--clear-limits"),
        "{refused:#}"
    );
    let (stored,): (String,) = sqlx::query_as("SELECT limits FROM plugins")
        .fetch_one(&db.pool)
        .await?;
    assert!(stored.contains("fail-sideways"), "untouched: {stored}");

    handler.handle(&add(Some("fail-open"), true)).await?;
    let stored = crate::plugins::registry::stored_overrides(&db, "ezco", "wasm-test-component")
        .await?
        .expect("a row");
    assert_eq!(stored.recovery, Some(RecoveryPolicy::FailOpen));

    let inherit = handler
        .handle(&add(Some("inherit"), false))
        .await
        .expect_err("refused");
    assert!(
        format!("{inherit:#}").contains("witm plugin recovery"),
        "{inherit:#}"
    );
    Ok(())
}
