// SPDX-License-Identifier: AGPL-3.0-only
// The `Conf` / `Subcommands` derives generate public interfaces over these
// types, so they must stay `pub` even though this module is private and
// nothing outside the crate can name them. `pub(crate)` fails with E0446.
#![allow(unreachable_pub)]

use super::GlobalArgs;
use crate::cli::api_client::{ApiClient, DaemonAuthArgs, LocalDaemon};
use crate::db::Migrate as _;
use crate::{
    config::{Instance, PluginScopedConfig},
    db::Db,
    plugins::registry::PluginRegistry,
    wasm::Runtime,
};
use anyhow::{Context as _, Result};
use conf::{Conf, Subcommands};
use std::path::{Path, PathBuf};
use tracing::{debug, info, warn};

/// Every leaf reads its config subset from the `[config]` file section: the
/// variants are all `serde(rename = "config")` and `Cli::parse_args` mirrors
/// the `[config]` table under this command's doc key (see
/// `mirror_config_for_nested_commands`).
#[derive(Subcommands)]
#[conf(serde)]
pub enum PluginCommands {
    /// List all installed plugins
    #[conf(serde(rename = "config"))]
    List(PluginListArgs),
    /// Create a new plugin from a template
    #[conf(serde(rename = "config"))]
    New(PluginNewArgs),
    /// Add a plugin from a local path or URL
    #[conf(serde(rename = "config"))]
    Add(PluginAddArgs),
    /// Remove a plugin by name or namespace/name
    #[conf(serde(rename = "config"))]
    Remove(PluginRemoveArgs),
    /// View or set configuration values for an installed plugin
    #[conf(serde(rename = "config"))]
    Configure(PluginConfigureArgs),
    /// View or set what happens when a plugin fails: fail closed (refuse
    /// the request) or fail open (go on without the plugin), its recording
    /// cap, and its breaker
    #[conf(serde(rename = "config"))]
    Recovery(PluginRecoveryArgs),
    /// Close a plugin's tripped breakers (`witm plugin breaker reset <id>
    /// [--host <host as listed>]`), at the running proxy
    #[conf(serde(rename = "config"))]
    Breaker(PluginBreakerArgs),
    /// Print a page the plugin serves (`witm plugin page <id> [<path>]`),
    /// fetched from the running proxy with this CLI's credential
    #[conf(serde(rename = "config"))]
    Page(PluginPageArgs),
}

impl PluginCommands {
    /// The config scope + shared flags carried by whichever leaf was invoked.
    pub(crate) fn scope(&self) -> (&PluginScopedConfig, &GlobalArgs) {
        match self {
            PluginCommands::List(a) => (&a.config, &a.globals),
            PluginCommands::New(a) => (&a.config, &a.globals),
            PluginCommands::Add(a) => (&a.config, &a.globals),
            PluginCommands::Remove(a) => (&a.config, &a.globals),
            PluginCommands::Configure(a) => (&a.config, &a.globals),
            PluginCommands::Recovery(a) => (&a.config, &a.globals),
            PluginCommands::Breaker(a) => (&a.config, &a.globals),
            PluginCommands::Page(a) => (&a.config, &a.globals),
        }
    }
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginListArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    #[conf(flatten)]
    pub auth: DaemonAuthArgs,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginNewArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,

    /// Name of the plugin
    #[arg(pos)]
    pub plugin_name: String,
    /// Programming language for the plugin
    #[arg(short, long, default_value = "rust")]
    pub language: String,
    /// Destination directory for the generated plugin
    #[arg(short, long)]
    pub dest: Option<PathBuf>,
    /// Plugin namespace (used to scope the plugin's identity)
    #[arg(long)]
    pub namespace: Option<String>,
    /// Plugin author; defaults to `git config user.name`
    #[arg(long)]
    pub author: Option<String>,
    /// Short description of what the plugin does
    #[arg(long)]
    pub description: Option<String>,
    /// SPDX license identifier for the generated project
    #[arg(long)]
    pub license: Option<String>,
    /// Homepage URL for the plugin
    #[arg(long)]
    pub url: Option<String>,
    /// Overwrite files that already exist in the destination
    #[arg(long)]
    pub force: bool,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginAddArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    #[conf(flatten)]
    pub auth: DaemonAuthArgs,

    /// Local .wasm file path or URL (https://...)
    #[arg(pos)]
    pub source: String,
    /// Path to a trusted public key file to verify the plugin was signed
    /// by a known author (not just self-signed)
    #[arg(short, long)]
    pub public_key: Option<PathBuf>,
    /// What happens when the plugin fails: `fail-closed` (refuse the
    /// request) or `fail-open` (go on without it). Unset: the proxy's
    /// `--plugin-recovery`, or what an earlier install set.
    #[arg(long)]
    pub recovery: Option<String>,
    /// The plugin's breaker, `on` or `off`. Unset: the proxy's
    /// `--plugin-breaker`.
    #[arg(long)]
    pub breaker: Option<String>,
    /// Replace the stored limits of an earlier install that do not parse
    /// (an update over them is otherwise refused)
    #[arg(long)]
    pub clear_limits: bool,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginRecoveryArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    #[conf(flatten)]
    pub auth: DaemonAuthArgs,

    /// Plugin namespace/name (e.g. "ezco/ytfilter")
    #[arg(pos)]
    pub plugin_name: String,
    /// `fail-closed`, `fail-open` or `inherit` (the proxy's
    /// `--plugin-recovery`)
    #[arg(long)]
    pub mode: Option<String>,
    /// The most one event's recording may hold, in bytes (0: unbounded),
    /// or `inherit`
    #[arg(long)]
    pub buffer_bytes: Option<String>,
    /// The breaker: `on`, `off` or `inherit`
    #[arg(long)]
    pub breaker: Option<String>,
    /// Counted failures that trip the breaker (at least 1), or `inherit`
    #[arg(long)]
    pub breaker_failures: Option<String>,
    /// The window they are counted in, in seconds (at least 1), or
    /// `inherit`
    #[arg(long)]
    pub breaker_window_secs: Option<String>,
    /// How long a tripped breaker stays open, in seconds (at least 1),
    /// `manual` (until `witm plugin breaker reset`), or `inherit`
    #[arg(long)]
    pub breaker_cooldown_secs: Option<String>,
    /// Replace every stored override with this change alone (for stored
    /// limits that do not parse, which are otherwise not written over)
    #[arg(long)]
    pub clear_limits: bool,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginBreakerArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    #[conf(flatten)]
    pub auth: DaemonAuthArgs,

    /// What to do: `reset`
    #[arg(pos)]
    pub action: String,
    /// Plugin namespace/name (e.g. "ezco/ytfilter")
    #[arg(pos)]
    pub plugin_name: String,
    /// Only this host's breaker, as `witm plugin list` shows it
    #[arg(long)]
    pub host: Option<String>,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginPageArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    #[conf(flatten)]
    pub auth: DaemonAuthArgs,

    /// Plugin namespace/name (e.g. "ezco/ytfilter")
    #[arg(pos)]
    pub plugin_name: String,
    /// The page's path, with its query if it takes one (e.g. "review");
    /// the plugin's root page when left out
    #[arg(pos)]
    pub path: Option<String>,
    /// Print a URL that opens the page in a browser instead (a ticket:
    /// good for five minutes, for this page only; anyone with the URL can
    /// open it until then)
    #[arg(long)]
    pub open: bool,
    /// Print the page as served even to a terminal (by default its
    /// control characters but newline and tab are shown as `\x..`)
    #[arg(long)]
    pub raw: bool,
}

/// `text` for a terminal: every C0 and C1 control character but newline
/// and tab (and DEL) shown as `\x..`, so a page cannot move the cursor,
/// set the title or write escape sequences.
pub(crate) fn for_terminal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let code = u32::from(c);
        let control = (code < 0x20 && c != '\n' && c != '\t') || (0x7f..=0x9f).contains(&code);
        if control {
            out.push_str(&format!("\\x{code:02x}"));
        } else {
            out.push(c);
        }
    }
    out
}

/// The admin API path of `path` (with its query, if any) of the plugin
/// `namespace/name`'s pages.
pub(crate) fn page_api_path(namespace: &str, name: &str, path: Option<&str>) -> String {
    let path = path.unwrap_or_default().trim_start_matches('/');
    format!("/api/plugins/{namespace}/{name}/pages/{path}")
}

impl PluginRecoveryArgs {
    fn words(&self) -> crate::plugins::limits::RecoveryWords<'_> {
        crate::plugins::limits::RecoveryWords {
            mode: self.mode.as_deref(),
            buffer_bytes: self.buffer_bytes.as_deref(),
            breaker: self.breaker.as_deref(),
            breaker_failures: self.breaker_failures.as_deref(),
            breaker_window_secs: self.breaker_window_secs.as_deref(),
            breaker_cooldown_secs: self.breaker_cooldown_secs.as_deref(),
        }
    }
}

/// A plugin's entry in `GET /api/plugins`, as far as the list reads it.
#[derive(serde::Deserialize)]
struct ListedPlugin {
    namespace: String,
    name: String,
    recovery: crate::plugins::limits::RecoveryView,
    #[serde(default)]
    breaker: Vec<crate::plugins::breaker::TrippedView>,
}

/// Split `namespace/name`; a bare name is in `default`.
fn split_plugin_id(id: &str) -> (String, String) {
    match id.split_once('/') {
        Some((ns, n)) => (ns.to_string(), n.to_string()),
        None => ("default".to_string(), id.to_string()),
    }
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginRemoveArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    #[conf(flatten)]
    pub auth: DaemonAuthArgs,

    /// Plugin name or namespace/name to remove
    #[arg(pos)]
    pub plugin_name: String,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginConfigureArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,

    /// Plugin name or namespace/name (e.g. "@ezco/noop")
    #[arg(pos)]
    pub plugin_name: String,
    /// Set a configuration value (format: key=value), may be repeated
    #[arg(repeat, short = 's', long = "set")]
    pub set_values: Vec<String>,
}

/// Plugin command handler: the resolved configuration and the instance whose
/// daemon and database it works on.
pub struct PluginHandler {
    pub config: PluginScopedConfig,
    instance: Instance,
}

impl PluginHandler {
    pub fn new(config: PluginScopedConfig, instance: Instance, _verbose: bool) -> Self {
        Self { config, instance }
    }

    pub async fn handle(&self, command: &PluginCommands) -> Result<()> {
        match command {
            PluginCommands::List(a) => self.list_plugins(&a.auth).await,
            PluginCommands::New(a) => self.create_new_plugin(a).await,
            PluginCommands::Add(a) => {
                let change = crate::plugins::limits::RecoveryChange::parse_for_install(
                    &crate::plugins::limits::RecoveryWords {
                        mode: a.recovery.as_deref(),
                        breaker: a.breaker.as_deref(),
                        ..Default::default()
                    },
                )
                .map_err(|why| anyhow::anyhow!("{why}"))?;
                self.add_plugin(
                    &a.source,
                    a.public_key.as_deref(),
                    &a.auth,
                    &change,
                    a.clear_limits,
                )
                .await
            }
            PluginCommands::Recovery(a) => self.plugin_recovery(a).await,
            PluginCommands::Breaker(a) => self.plugin_breaker(a).await,
            PluginCommands::Page(a) => self.plugin_page(a).await,
            PluginCommands::Remove(a) => self.remove_plugin(&a.plugin_name, &a.auth).await,
            PluginCommands::Configure(a) => {
                self.configure_plugin(&a.plugin_name, &a.set_values).await
            }
        }
    }

    /// The management API client for this command, or `None` when no server
    /// is known (no login, no local daemon): callers then work on the
    /// database directly.
    fn daemon_client(&self, auth: &DaemonAuthArgs) -> Result<Option<ApiClient>> {
        ApiClient::resolve(
            auth,
            LocalDaemon::new(&self.instance, &self.config.tls.cert_dir),
        )
    }

    /// Turn a daemon reply into a result: `Ok(true)` on success, `Ok(false)`
    /// when the daemon could not be reached, and an error with a usable hint
    /// when it refused.
    async fn daemon_outcome(
        client: &ApiClient,
        sent: std::result::Result<reqwest::Response, anyhow::Error>,
        done: &str,
    ) -> Result<bool> {
        match sent {
            Ok(resp) if resp.status().is_success() => {
                info!("{done} via {}", client.base_url());
                Ok(true)
            }
            Ok(resp) => {
                let status = resp.status();
                if let Some(hint) = client.auth_hint(status) {
                    anyhow::bail!("{hint}");
                }
                let body = resp.text().await.unwrap_or_default();
                anyhow::bail!("Daemon returned {}: {}", status, body);
            }
            Err(e) => {
                let reqwest_err = e.downcast_ref::<reqwest::Error>();
                // Only a refused connection means "no proxy here": a timeout
                // is a proxy that is there and slow, and writing the
                // database under it would race the running proxy.
                if reqwest_err.is_some_and(|e| e.is_connect() && !e.is_timeout()) {
                    debug!("Daemon unreachable: {}", e);
                    Ok(false)
                } else {
                    Err(e.context("reach the running proxy"))
                }
            }
        }
    }

    /// Try to add plugin via the running daemon's web API.
    /// Returns Ok(true) if successful, Ok(false) if the daemon is unreachable.
    async fn try_add_via_web(
        &self,
        wasm_bytes: &[u8],
        expected_key: Option<&[u8]>,
        auth: &DaemonAuthArgs,
        recovery: &[(&str, &str)],
    ) -> Result<bool> {
        let Some(client) = self.daemon_client(auth)? else {
            return Ok(false);
        };
        let part = reqwest::multipart::Part::bytes(wasm_bytes.to_vec())
            .file_name("plugin.wasm")
            .mime_str("application/wasm")?;
        let form = reqwest::multipart::Form::new().part("file", part);
        let headers: Vec<(&str, String)> = expected_key
            .map(|key| vec![("X-Expected-Public-Key", hex::encode(key))])
            .unwrap_or_default();

        let query: Vec<String> = recovery.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let path = if query.is_empty() {
            "/api/plugins".to_string()
        } else {
            format!("/api/plugins?{}", query.join("&"))
        };
        let sent = client.post_multipart(&path, form, &headers).await;
        // On success the daemon's answer says what was granted (m70).
        match sent {
            Ok(resp) if resp.status().is_success() => {
                info!("Plugin added via {}", client.base_url());
                let said = resp.text().await.context("read what the daemon granted")?;
                println!("{}", said.trim_end());
                Ok(true)
            }
            other => Self::daemon_outcome(&client, other, "Plugin added").await,
        }
    }

    /// Try to remove plugin via the running daemon's web API.
    /// Returns Ok(true) if successful, Ok(false) if the daemon is unreachable.
    async fn try_remove_via_web(
        &self,
        name: &str,
        namespace: Option<&str>,
        auth: &DaemonAuthArgs,
    ) -> Result<bool> {
        let Some(client) = self.daemon_client(auth)? else {
            return Ok(false);
        };
        let ns = namespace.unwrap_or("default");
        let sent = client
            .delete(&format!("/api/plugins/{}/{}", ns, name))
            .await;
        Self::daemon_outcome(&client, sent, "Plugin removed").await
    }

    /// What the running proxy says of each plugin's recovery (resolved
    /// against its global configuration) and breakers, by plugin id; `None`
    /// when no proxy answers.
    async fn running_plugin_views(
        &self,
        auth: &DaemonAuthArgs,
    ) -> Result<Option<std::collections::HashMap<String, ListedPlugin>>> {
        let Some(client) = self.daemon_client(auth)? else {
            return Ok(None);
        };
        match client.get("/api/plugins").await {
            Ok(resp) if resp.status().is_success() => {
                let listed: Vec<ListedPlugin> =
                    resp.json().await.context("read the proxy's plugin list")?;
                Ok(Some(
                    listed
                        .into_iter()
                        .map(|p| (format!("{}/{}", p.namespace, p.name), p))
                        .collect(),
                ))
            }
            other => {
                // Unreachable is `Ok(false)`; a refusal is said, then the
                // list goes on from the database.
                if let Err(e) = Self::daemon_outcome(&client, other, "Listed").await {
                    eprintln!("warning: the running proxy refused the list: {e:#}");
                }
                Ok(None)
            }
        }
    }

    async fn list_plugins(&self, auth: &DaemonAuthArgs) -> Result<()> {
        let running = self
            .running_plugin_views(auth)
            .await
            .context("ask the running proxy for its plugins")?;
        let db_password = self
            .config
            .db
            .resolve_password(&self.instance)
            .context("resolve the database password")?;
        let db = Db::from_path(self.config.db.db_path.clone(), db_password.expose())
            .await
            .context("open the database")?;
        drop(db_password);
        db.migrate().await.context("migrate the database")?;

        let rows = sqlx::query(
            "SELECT namespace, name, version, author, description, license, url, enabled, limits, component FROM plugins ORDER BY namespace, name",
        )
        .fetch_all(&db.pool)
        .await
        .context("read the installed plugins")?;

        if rows.is_empty() {
            println!("No plugins installed.");
            return Ok(());
        }

        println!("Installed plugins:\n");
        for row in &rows {
            let namespace: String =
                sqlx::Row::try_get(row, "namespace").context("read the namespace column")?;
            let name: String = sqlx::Row::try_get(row, "name").context("read the name column")?;
            let version: String =
                sqlx::Row::try_get(row, "version").context("read the version column")?;
            let author: String =
                sqlx::Row::try_get(row, "author").context("read the author column")?;
            let description: String =
                sqlx::Row::try_get(row, "description").context("read the description column")?;
            let license: String =
                sqlx::Row::try_get(row, "license").context("read the license column")?;
            let url: String = sqlx::Row::try_get(row, "url").context("read the url column")?;
            let enabled: bool =
                sqlx::Row::try_get(row, "enabled").context("read the enabled column")?;

            println!("  {}/{} v{}", namespace, name, version);
            if !description.is_empty() {
                println!("    {}", description);
            }
            if !author.is_empty() {
                println!("    Author:  {}", author);
            }
            if !license.is_empty() {
                println!("    License: {}", license);
            }
            if !url.is_empty() {
                println!("    URL:     {}", url);
            }
            println!("    Enabled: {}", if enabled { "yes" } else { "no" });
            // Built for another plugin WIT: the proxy does not load it, and
            // says so at start; the list reads the same off the stored
            // component's imports, running proxy or none (host A5 4).
            let component: Vec<u8> = sqlx::Row::try_get(row, "component").unwrap_or_default();
            if let Some(foreign) = crate::wasm::ForeignPluginWit::in_bytes(&component) {
                println!("    not loaded: built for {}", foreign.built_for());
            }

            // Show capabilities
            let cap_rows = sqlx::query(
                "SELECT capability, granted FROM plugin_capabilities WHERE namespace = ? AND name = ?",
            )
            .bind(&namespace)
            .bind(&name)
            .fetch_all(&db.pool)
            .await
            .context("read the plugin's capabilities")?;
            if !cap_rows.is_empty() {
                let caps: Vec<String> = cap_rows
                    .iter()
                    .map(|r| {
                        let cap: String = sqlx::Row::try_get(r, "capability").unwrap_or_default();
                        let granted: bool = sqlx::Row::try_get(r, "granted").unwrap_or(false);
                        if granted {
                            cap
                        } else {
                            format!("{} (denied)", cap)
                        }
                    })
                    .collect();
                println!("    Capabilities: {}", caps.join(", "));
            }

            // What happens when it fails: from the running proxy when there
            // is one (resolved against its global flags), else what this
            // plugin sets itself.
            let id = format!("{namespace}/{name}");
            match running.as_ref().and_then(|views| views.get(&id)) {
                Some(listed) => {
                    for line in listed.recovery.lines() {
                        println!("    {line}");
                    }
                    if listed.breaker.is_empty() {
                        println!("    breakers: none tripped");
                    }
                    for b in &listed.breaker {
                        println!(
                            "    breaker {}: tenant {}, host {}, {} events covered{}",
                            b.state,
                            b.tenant.as_deref().unwrap_or("(anonymous)"),
                            b.host,
                            b.covered,
                            match b.closes_in_secs {
                                Some(n) => format!(", probes again in {n}s"),
                                None if b.state == "open" => {
                                    ", until `witm plugin breaker reset`".to_string()
                                }
                                None => String::new(),
                            }
                        );
                    }
                }
                None => {
                    let json: String = sqlx::Row::try_get(row, "limits").unwrap_or_default();
                    let overrides: crate::plugins::limits::LimitOverrides =
                        serde_json::from_str(&json).unwrap_or_default();
                    let view = crate::plugins::limits::RecoveryView::of(
                        &overrides,
                        &crate::plugins::limits::ResolvedLimits::DEFAULTS,
                    );
                    for line in view.lines() {
                        if line.ends_with("(inherited)") {
                            let setting = line.split(':').next().unwrap_or_default();
                            println!("    {setting}: inherited (the proxy's global value)");
                        } else {
                            println!("    {line}");
                        }
                    }
                }
            }
            println!();
        }

        println!("{} plugin(s) installed.", rows.len());
        Ok(())
    }

    /// Scaffold a new plugin project from the templates embedded in this binary.
    ///
    /// Previously this shelled out to `cargo-generate` to clone a template repo
    /// over git. That pulled libgit2, libssh2 and a second vendored OpenSSL into
    /// the dependency tree (behind the `plugin-new` feature) to do work that is,
    /// in substance, variable substitution over a handful of files. It also let
    /// the template drift from the host: the generated project got whatever WIT
    /// was on the template repo's `main`, which is not necessarily the WIT world
    /// this binary implements. The embedded templates vendor `wit/` from this
    /// build, so a scaffolded plugin always matches its host.
    async fn create_new_plugin(&self, args: &PluginNewArgs) -> Result<()> {
        use crate::cli::template::{ScaffoldOptions, scaffold};

        let destination = match &args.dest {
            Some(path) => std::fs::canonicalize(path).unwrap_or_else(|_| path.clone()),
            None => std::env::current_dir()?,
        };

        let opts = ScaffoldOptions {
            plugin_name: args.plugin_name.clone(),
            language: args.language.clone(),
            destination,
            namespace: args.namespace.clone(),
            author: args.author.clone(),
            description: args.description.clone(),
            license: args.license.clone(),
            url: args.url.clone(),
            force: args.force,
        };

        let root = scaffold(&opts)?;

        info!(
            plugin_name = %args.plugin_name,
            language = %args.language,
            path = %root.display(),
            "created new plugin project"
        );

        println!(
            "Created plugin `{}` at {}",
            args.plugin_name,
            root.display()
        );
        println!();
        println!("Next steps:");
        println!("  cd {}", root.display());
        println!("  make                 # generate signing keys, build, and sign");
        println!(
            "  witm plugin add target/wasm32-wasip2/release/{}.signed.wasm",
            args.plugin_name.replace('-', "_")
        );

        Ok(())
    }

    /// Fetch WASM bytes from a URL or local file path.
    async fn read_wasm_source(&self, source: &str) -> Result<Vec<u8>> {
        if source.starts_with("https://") || source.starts_with("http://") {
            eprintln!("Downloading plugin from {}...", source);
            let client = reqwest::Client::builder()
                .user_agent("witmproxy")
                .redirect(reqwest::redirect::Policy::limited(10))
                .build()?;
            let resp = client.get(source).send().await?;
            if !resp.status().is_success() {
                anyhow::bail!("Download failed: HTTP {}", resp.status());
            }
            let bytes = resp.bytes().await?.to_vec();
            // Sanity check: WASM files start with \0asm
            if !bytes.starts_with(&[0x00, b'a', b's', b'm']) {
                anyhow::bail!("Downloaded file does not appear to be a valid WASM component");
            }
            eprintln!("Downloaded {} bytes.", bytes.len());
            Ok(bytes)
        } else {
            let path = Path::new(source);
            if !path.exists() {
                anyhow::bail!("File does not exist: {}", source);
            }
            if path.extension().is_none_or(|ext| ext != "wasm") {
                anyhow::bail!("Only .wasm files are supported");
            }
            Ok(std::fs::read(path)?)
        }
    }

    async fn add_plugin(
        &self,
        source: &str,
        public_key_path: Option<&Path>,
        auth: &DaemonAuthArgs,
        recovery: &crate::plugins::limits::RecoveryChange,
        clear_limits: bool,
    ) -> Result<()> {
        use crate::plugins::limits::{RecoveryPolicy, Setting};
        // The words again, for the API's query (already validated). Only
        // `fail-open`, `fail-closed`, `on` and `off` reach here.
        let mut query: Vec<(&str, &str)> = Vec::new();
        match recovery.mode {
            Setting::Set(RecoveryPolicy::FailOpen) => query.push(("recovery", "fail-open")),
            Setting::Set(RecoveryPolicy::FailClosed) => query.push(("recovery", "fail-closed")),
            _ => {}
        }
        match recovery.breaker {
            Setting::Set(true) => query.push(("breaker", "on")),
            Setting::Set(false) => query.push(("breaker", "off")),
            _ => {}
        }
        if clear_limits {
            query.push(("clear_limits", "true"));
        }
        let component_bytes = self.read_wasm_source(source).await?;

        // Read expected public key if provided
        let expected_key = match public_key_path {
            Some(path) => {
                let key_bytes = std::fs::read(path)
                    .map_err(|e| anyhow::anyhow!("Failed to read public key {:?}: {}", path, e))?;
                Some(key_bytes)
            }
            None => None,
        };

        // Try the web API first (daemon may be running)
        match self
            .try_add_via_web(&component_bytes, expected_key.as_deref(), auth, &query)
            .await
        {
            Ok(true) => return Ok(()),
            Ok(false) => {
                warn!("Daemon not reachable, falling back to direct DB access");
            }
            Err(e) => return Err(e),
        }

        // Fall back to direct DB access
        let db_password = self.config.db.resolve_password(&self.instance)?;
        let db = Db::from_path(self.config.db.db_path.clone(), db_password.expose()).await?;
        drop(db_password);
        db.migrate().await?;

        // Create runtime and registry
        let runtime = Runtime::try_default()?;
        let mut registry = PluginRegistry::new(db, runtime)?;
        // Never a second daemon on the running proxy's store (F6): when its
        // owned daemon answers on its socket, this command uses that one.
        let icanhaz = crate::plugins::icanhaz::start_for_command(
            &self.config.icanhaz(),
            &self.instance.root(),
        )
        .await
        .context("bring up icanhaz")?;
        if let Some(running) = &icanhaz {
            registry.set_icanhaz(Some(running.icanhaz.clone()));
        }
        // What is installed and what is held, before deciding anything
        // (host review F6).
        registry
            .prepare_to_install()
            .await
            .context("prepare to install")?;

        // Create plugin from component bytes (including signature verification)
        let mut plugin = registry
            .plugin_from_component_with_key(component_bytes, expected_key.as_deref())
            .await?;
        // What it gets of what it wants: the human's call at the icanhaz tray
        // app when one is configured, everything as proposed otherwise.
        if let Err(e) = registry.consent_for(&mut plugin).await {
            registry.discard_plugin(plugin).await;
            return Err(e);
        }

        debug!(
            "Received plugin: {}/{}:{}",
            plugin.namespace, plugin.name, plugin.version
        );

        // The policy asked for goes over what an earlier install of the
        // same publisher stored (the registry merges it).
        recovery.apply(&mut plugin.limits);
        let plugin_id = plugin.id();

        // What was granted, said (m70): in a daemon witmproxy owns the
        // install is the consent, so the operator sees what it was.
        let decided = granted_report(&plugin, registry.mirror().is_some());
        // Register the plugin
        let installed = registry
            .register_plugin_with(plugin, clear_limits)
            .await
            .context("register the plugin")?;
        let mut notice = Vec::new();
        if installed.dropped_overrides {
            notice.push(crate::plugins::registry::DROPPED_OVERRIDES_NOTICE);
        }
        if registry
            .plugins()
            .get(&plugin_id)
            .is_some_and(|p| registry.overrides_of(p).recovery == Some(RecoveryPolicy::FailOpen))
        {
            notice.push(crate::plugins::limits::FAIL_OPEN_NOTICE);
        }
        // A daemon started for this command stops with it (on an error
        // above, dropping it kills or aborts it instead).
        if let Some(daemon) = icanhaz.and_then(|running| running.daemon) {
            daemon.stop().await;
        }

        info!("Plugin successfully added from {}", source);
        println!("{decided}");
        for line in notice {
            println!("{line}");
        }
        Ok(())
    }

    /// `witm plugin breaker reset`: at the running proxy, the only place
    /// breakers exist. With no proxy there is nothing to reset, and it says
    /// so.
    async fn plugin_breaker(&self, args: &PluginBreakerArgs) -> Result<()> {
        if args.action != "reset" {
            anyhow::bail!("`witm plugin breaker` knows `reset`, not `{}`", args.action);
        }
        let (namespace, name) = split_plugin_id(&args.plugin_name);
        let not_running = || {
            println!(
                "No proxy is running: breakers live in its memory, so none is tripped \
                 (a restart closes them all)."
            );
            Ok(())
        };
        let Some(client) = self.daemon_client(&args.auth)? else {
            return not_running();
        };
        let path = format!("/api/plugins/{namespace}/{name}/breaker/reset");
        let body = serde_json::json!({ "host": args.host });
        match client.post_json(&path, &body).await {
            Ok(resp) if resp.status().is_success() => {
                #[derive(serde::Deserialize)]
                struct Reply {
                    closed: usize,
                }
                let reply: Reply = resp.json().await.context("read the proxy's answer")?;
                println!(
                    "{namespace}/{name}: {} tripped breaker(s) closed; the plugin runs there again.",
                    reply.closed
                );
                Ok(())
            }
            other => {
                if Self::daemon_outcome(&client, other, "Breaker reset").await? {
                    return Ok(());
                }
                not_running()
            }
        }
    }

    /// `witm plugin page`: the page from the running proxy (the only place
    /// a plugin runs), printed as it came. The local operator token or a
    /// login is the credential, as for every admin call; with no proxy
    /// running there is no page, and it says so.
    async fn plugin_page(&self, args: &PluginPageArgs) -> Result<()> {
        let (namespace, name) = split_plugin_id(&args.plugin_name);
        let not_running = || {
            anyhow::anyhow!("no proxy is running: a plugin's pages are served by the running proxy")
        };
        let Some(client) = self
            .daemon_client(&args.auth)
            .context("find the running proxy")?
        else {
            return Err(not_running());
        };
        if args.open {
            // A ticket: the URL is printed, never opened from here (which
            // browser, and whether at all, is the user's to choose).
            let path = format!("/api/plugins/{namespace}/{name}/pages/tickets");
            let body = serde_json::json!({ "path": args.path });
            return match client.post_json(&path, &body).await {
                Ok(resp) if resp.status().is_success() => {
                    let reply: crate::web::plugin_pages::TicketReply =
                        resp.json().await.context("read the proxy's answer")?;
                    println!("{}", reply.url);
                    eprintln!(
                        "Open it in a browser within {} minutes; anyone with this URL can \
                         open the page until then.",
                        reply.expires_in_secs / 60
                    );
                    Ok(())
                }
                other => {
                    if Self::daemon_outcome(&client, other, "Ticket issued")
                        .await
                        .context("ask the running proxy for a ticket")?
                    {
                        return Ok(());
                    }
                    Err(not_running())
                }
            };
        }
        let path = page_api_path(&namespace, &name, args.path.as_deref());
        match client.get(&path).await {
            Ok(resp) if resp.status().is_success() => {
                let body = resp.text().await.context("read the page")?;
                // The plugin's bytes, to a terminal: its controls could
                // drive the terminal (critique finding 6). Piped, as served.
                use std::io::IsTerminal as _;
                if std::io::stdout().is_terminal() && !args.raw {
                    print!("{}", for_terminal(&body));
                } else {
                    print!("{body}");
                }
                Ok(())
            }
            other => {
                // A refusal, with its hint; or no proxy there.
                if Self::daemon_outcome(&client, other, "Page fetched")
                    .await
                    .context("fetch the page from the running proxy")?
                {
                    return Ok(());
                }
                Err(not_running())
            }
        }
    }

    /// `witm plugin recovery`: through the running proxy's API when there is
    /// one (the change is live at the plugin's next event), else in the
    /// database (read at the proxy's next start). With no flags, shows the
    /// settings.
    async fn plugin_recovery(&self, args: &PluginRecoveryArgs) -> Result<()> {
        use crate::plugins::limits::{
            FAIL_OPEN_NOTICE, RecoveryChange, RecoveryPolicy, RecoveryView,
        };
        let change =
            RecoveryChange::parse(&args.words()).map_err(|why| anyhow::anyhow!("{why}"))?;
        let (namespace, name) = split_plugin_id(&args.plugin_name);

        if let Some(client) = self.daemon_client(&args.auth)? {
            let path = format!("/api/plugins/{namespace}/{name}/recovery");
            let body = serde_json::json!({
                "mode": args.mode,
                "buffer_bytes": args.buffer_bytes,
                "breaker": args.breaker,
                "breaker_failures": args.breaker_failures,
                "breaker_window_secs": args.breaker_window_secs,
                "breaker_cooldown_secs": args.breaker_cooldown_secs,
                "clear_limits": args.clear_limits,
            });
            match client.put_json(&path, &body).await {
                Ok(resp) if resp.status().is_success() => {
                    #[derive(serde::Deserialize)]
                    struct Reply {
                        recovery: RecoveryView,
                        notice: Option<String>,
                    }
                    let reply: Reply = resp.json().await.context("read the proxy's answer")?;
                    println!("{namespace}/{name}, at the running proxy:");
                    for line in reply.recovery.lines() {
                        println!("  {line}");
                    }
                    if let Some(notice) = reply.notice {
                        println!("{notice}");
                    }
                    return Ok(());
                }
                other => {
                    if Self::daemon_outcome(&client, other, "Recovery set").await? {
                        return Ok(());
                    }
                    warn!("Daemon not reachable, falling back to direct DB access");
                }
            }
        }

        let db_password = self
            .config
            .db
            .resolve_password(&self.instance)
            .context("resolve the database password")?;
        let db = Db::from_path(self.config.db.db_path.clone(), db_password.expose())
            .await
            .context("open the database")?;
        drop(db_password);
        db.migrate().await.context("migrate the database")?;
        use crate::plugins::registry::StoredChange;
        let changed = if change.is_empty() && !args.clear_limits {
            match crate::plugins::registry::stored_overrides(&db, &namespace, &name)
                .await
                .context("read the plugin's stored overrides")?
            {
                Some(o) => StoredChange::Written(o),
                None => StoredChange::NoSuchPlugin,
            }
        } else {
            crate::plugins::registry::change_stored_recovery(
                &db,
                &namespace,
                &name,
                &change,
                args.clear_limits,
            )
            .await
            .context("write the plugin's recovery settings")?
        };
        let overrides = match changed {
            StoredChange::Written(o) => o,
            StoredChange::NoSuchPlugin => {
                anyhow::bail!("no plugin {namespace}/{name} is installed")
            }
            StoredChange::Malformed(why) => anyhow::bail!("{why}"),
        };
        // Without a proxy there is no global configuration to resolve
        // against: what is set here is shown, the rest is the proxy's.
        println!("{namespace}/{name} (no proxy running; read at its next start):");
        let view = RecoveryView::of(
            &overrides,
            &crate::plugins::limits::ResolvedLimits::DEFAULTS,
        );
        for line in view.lines() {
            if line.ends_with("(inherited)") {
                let setting = line.split(':').next().unwrap_or_default();
                println!("  {setting}: inherited (the proxy's global value)");
            } else {
                println!("  {line}");
            }
        }
        if overrides.recovery == Some(RecoveryPolicy::FailOpen) {
            println!("{FAIL_OPEN_NOTICE}");
        }
        Ok(())
    }

    /// Load the plugin's declared inputs by instantiating its stored component.
    ///
    /// The manifest is the only place the schema lives; it is not persisted.
    /// Instantiation costs a component compile (well under a second), which
    /// is fine for a command a person runs by hand.
    async fn input_schema_for(
        &self,
        db: &Db,
        namespace: &str,
        name: &str,
    ) -> Result<Option<Vec<crate::wasm::bindgen::InputSchema>>> {
        let row = sqlx::query("SELECT component FROM plugins WHERE namespace = ? AND name = ?")
            .bind(namespace)
            .bind(name)
            .fetch_optional(&db.pool)
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let component: Vec<u8> = sqlx::Row::try_get(&row, "component")?;
        let runtime = Runtime::try_default()?;
        let registry = PluginRegistry::new(db.clone(), runtime)?;
        let plugin = registry.plugin_from_component(component).await?;
        Ok(Some(plugin.input_schema))
    }

    async fn configure_plugin(&self, plugin_name: &str, set_values: &[String]) -> Result<()> {
        use crate::plugins::inputs::{coerce_input, display_input, display_type};
        use crate::wasm::bindgen::ActualInput;

        let (name, namespace) = match plugin_name.split_once("/") {
            Some((ns, n)) => (n.to_string(), ns.to_string()),
            None => (plugin_name.to_string(), "default".to_string()),
        };

        // A running proxy is told through its management API
        // (`PUT /api/plugins/{ns}/{name}/config`): it types the values as
        // the plugin declares them, writes the database, and its next event
        // has them. Written here, the database changed under a running
        // proxy that never read it again until a restart (the live run of
        // the notice). Only when no proxy answers is the database written
        // here, for the next start. The server comes from the stored login
        // or the local daemon, as for `add` and `remove`; `WITM_SERVER` and
        // `WITM_TOKEN` are read as those commands' flags read them.
        // TODO: `--server`/`--token` flags on `configure` itself.
        if !set_values.is_empty() {
            let auth = DaemonAuthArgs {
                server: std::env::var("WITM_SERVER").ok(),
                token: std::env::var("WITM_TOKEN").ok(),
            };
            if let Some(client) = self.daemon_client(&auth)? {
                let mut config = std::collections::HashMap::new();
                for kv in set_values {
                    let (key, value) = kv.split_once('=').ok_or_else(|| {
                        anyhow::anyhow!("Invalid format '{}': expected key=value", kv)
                    })?;
                    config.insert(key.to_string(), value.to_string());
                }
                let sent = client
                    .put_json(
                        &format!("/api/plugins/{namespace}/{name}/config"),
                        &serde_json::json!({ "config": config }),
                    )
                    .await;
                if Self::daemon_outcome(&client, sent, "Configuration updated").await? {
                    println!(
                        "Configuration updated for {namespace}/{name}: the running proxy uses it from its next event."
                    );
                    return Ok(());
                }
            }
        }

        let db_password = self.config.db.resolve_password(&self.instance)?;
        let db = Db::from_path(self.config.db.db_path.clone(), db_password.expose()).await?;
        drop(db_password);
        db.migrate().await?;

        let Some(schema) = self.input_schema_for(&db, &namespace, &name).await? else {
            anyhow::bail!(
                "Plugin {}/{} is not installed (see `witm plugin list`)",
                namespace,
                name
            );
        };

        if set_values.is_empty() {
            // Describe: what the plugin declares, and what is currently set.
            let rows = sqlx::query(
                "SELECT input_name, input_value FROM plugin_configuration WHERE namespace = ? AND name = ?",
            )
            .bind(&namespace)
            .bind(&name)
            .fetch_all(&db.pool)
            .await?;
            let current: Vec<(String, String)> = rows
                .iter()
                .map(|row| {
                    let input_name: String =
                        sqlx::Row::try_get(row, "input_name").unwrap_or_default();
                    let input_value: String =
                        sqlx::Row::try_get(row, "input_value").unwrap_or_default();
                    let rendered = serde_json::from_str::<ActualInput>(&input_value)
                        .map(|v| display_input(&v))
                        .unwrap_or(input_value);
                    (input_name, rendered)
                })
                .collect();

            if schema.is_empty() {
                println!("{}/{} declares no configuration inputs.", namespace, name);
            } else {
                println!("Settings declared by {}/{}:\n", namespace, name);
                for input in &schema {
                    let set = current
                        .iter()
                        .find(|(n, _)| *n == input.name)
                        .map(|(_, v)| v);
                    let default = input.default.as_ref().map(display_input);
                    println!("  {} ({})", input.name, display_type(&input.input_type));
                    if let Some(desc) = &input.description {
                        println!("    {}", desc);
                    }
                    match (set, default) {
                        (Some(v), Some(d)) => println!("    current: {}  (default: {})", v, d),
                        (Some(v), None) => println!("    current: {}", v),
                        (None, Some(d)) => println!("    default: {}", d),
                        (None, None) => {}
                    }
                }
                println!();
            }
            let stray: Vec<&(String, String)> = current
                .iter()
                .filter(|(n, _)| !schema.iter().any(|s| s.name == *n))
                .collect();
            if !stray.is_empty() {
                println!("Stored values the plugin does not declare:");
                for (n, v) in stray {
                    println!("  {} = {}", n, v);
                }
                println!();
            }
            println!(
                "Change a value with: witm plugin configure {}/{} --set <name>=<value>",
                namespace, name
            );
        } else {
            // Set configuration values, typed as the plugin declared them.
            for kv in set_values {
                let (key, value) = kv.split_once('=').ok_or_else(|| {
                    anyhow::anyhow!("Invalid format '{}': expected key=value", kv)
                })?;

                let typed = match schema.iter().find(|s| s.name == key) {
                    Some(input) => coerce_input(input, value)?,
                    None if schema.is_empty() => {
                        // A plugin with no declared inputs can still read
                        // ad-hoc strings; there is nothing to check against.
                        warn!(
                            "{}/{} declares no inputs; storing `{}` as a string",
                            namespace, name, key
                        );
                        ActualInput::Str(value.to_string())
                    }
                    None => anyhow::bail!(
                        "{}/{} has no setting named `{}`. Declared settings: {}",
                        namespace,
                        name,
                        key,
                        schema
                            .iter()
                            .map(|s| s.name.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                };
                let value_json = serde_json::to_string(&typed)?;

                sqlx::query(
                    "INSERT OR REPLACE INTO plugin_configuration (namespace, name, input_name, input_value) VALUES (?, ?, ?, ?)",
                )
                .bind(&namespace)
                .bind(&name)
                .bind(key)
                .bind(&value_json)
                .execute(&db.pool)
                .await?;

                info!(
                    "Set {}/{} config: {} = {}",
                    namespace,
                    name,
                    key,
                    display_input(&typed)
                );
            }
            println!(
                "Configuration updated for {}/{}. No proxy answered: it takes effect when the proxy starts.",
                namespace, name
            );
        }

        Ok(())
    }

    async fn remove_plugin(&self, plugin_name: &str, auth: &DaemonAuthArgs) -> Result<()> {
        let (name, namespace) = match plugin_name.split_once("/") {
            Some((ns, n)) => (n.to_string(), Some(ns.to_string())),
            None => (plugin_name.to_string(), None),
        };

        // Try the web API first (daemon may be running)
        match self
            .try_remove_via_web(&name, namespace.as_deref(), auth)
            .await
        {
            Ok(true) => return Ok(()),
            Ok(false) => {
                warn!("Daemon not reachable, falling back to direct DB access");
            }
            Err(e) => return Err(e),
        }

        // Fall back to direct DB access
        let db_password = self.config.db.resolve_password(&self.instance)?;
        let db = Db::from_path(self.config.db.db_path.clone(), db_password.expose()).await?;
        drop(db_password);
        db.migrate().await?;

        let removal = remove_directly(
            &self.config.icanhaz(),
            &self.instance.root(),
            db,
            &name,
            namespace.as_deref(),
        )
        .await
        .context("remove the plugin")?;
        for subject in &removal.unreleased {
            eprintln!(
                "{subject} was removed here, but icanhaz could not be told: its grants there \
                 (and other programs' grants on its storage) could not be released, and will \
                 be when the proxy next starts or reconnects to icanhaz"
            );
        }
        if removal.removed.is_empty() {
            eprintln!("no plugin named {plugin_name} is installed");
        }
        Ok(())
    }
}

/// What [`remove_directly`] did.
#[derive(Debug)]
pub(crate) struct DirectRemoval {
    /// The plugin ids removed.
    pub(crate) removed: Vec<String>,
    /// Subjects whose grants the daemon could not be told about: the next
    /// start (or reconnect) of the proxy finishes them there.
    pub(crate) unreleased: Vec<String>,
}

/// `witm plugin remove` with no proxy to ask: the plugin goes from `db`,
/// and from the daemon too (host review 11, finding 4), reached as `witm
/// plugin add` reaches it ([`crate::plugins::icanhaz::start_for_command`]):
/// what witmproxy holds for it is released and other programs' grants
/// pinned to it are revoked, so a later install of the same subject is
/// asked about again. A daemon that cannot be reached does not stop the
/// removal: it happens here, the subjects it could not finish are returned
/// (and said on stderr by the command), and the proxy's next reconcile
/// finishes them.
pub(crate) async fn remove_directly(
    icanhaz: &crate::config::IcanhazOptions,
    instance_root: &std::path::Path,
    db: Db,
    name: &str,
    namespace: Option<&str>,
) -> Result<DirectRemoval> {
    let runtime = Runtime::try_default().context("make the plugin runtime")?;
    let mut registry = PluginRegistry::new(db, runtime).context("open the plugin registry")?;
    let running = match crate::plugins::icanhaz::start_for_command(icanhaz, instance_root).await {
        Ok(running) => running,
        Err(err) => {
            warn!("icanhaz cannot be reached: {err:#}");
            // A daemon is configured and could not even be set up.
            return remove_locally(&registry, name, namespace, true).await;
        }
    };
    let Some(running) = running else {
        // `off`: there is no daemon to tell.
        return remove_locally(&registry, name, namespace, false).await;
    };
    registry.set_icanhaz(Some(running.icanhaz.clone()));
    let removal = registry
        .remove_plugin_reporting(name, namespace)
        .await
        .context("remove the plugin")?;
    // A daemon started for this command stops with it.
    if let Some(daemon) = running.daemon {
        daemon.stop().await;
    }
    Ok(DirectRemoval {
        removed: removal.removed,
        unreleased: removal.unreleased,
    })
}

/// The removal with no daemon client: every removed subject is unreleased
/// when a daemon is configured (`daemon_configured`).
async fn remove_locally(
    registry: &PluginRegistry,
    name: &str,
    namespace: Option<&str>,
    daemon_configured: bool,
) -> Result<DirectRemoval> {
    let removal = registry
        .remove_plugin_reporting(name, namespace)
        .await
        .context("remove the plugin")?;
    Ok(DirectRemoval {
        removed: removal.removed,
        unreleased: if daemon_configured {
            removal.subjects
        } else {
            Vec::new()
        },
    })
}

/// What `witm plugin add` prints once a plugin is installed: the plugin,
/// then one line per capability as decided (granted, refused, not asked)
/// with its scope's canonical text (the maintainer's decision, m70: in a
/// daemon witmproxy owns, the install is the consent; no prompt, so it says
/// what it granted).
pub(crate) fn granted_report(plugin: &crate::plugins::WitmPlugin, with_daemon: bool) -> String {
    let mut out = format!("Installed {} {}:", plugin.id(), plugin.version);
    for line in crate::plugins::decisions::decision_lines(plugin, with_daemon) {
        out.push('\n');
        out.push_str(&line);
    }
    out
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]
    use super::*;

    #[test]
    fn a_page_shown_on_a_terminal_carries_no_controls() {
        assert_eq!(
            for_terminal("a\x1b]0;pwned\x07b\r\nc\td\u{9b}2J\u{7f}"),
            "a\\x1b]0;pwned\\x07b\\x0d\nc\td\\x9b2J\\x7f"
        );
        assert_eq!(for_terminal("plain é ü\n"), "plain é ü\n");
    }
    use crate::plugins::capabilities::Capability;
    use crate::wasm::bindgen::ezco::ezcap::types::Scope as ScopeWire;
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::{
        Capability as WitCapability, CapabilityKind,
    };

    #[test]
    fn add_says_what_it_granted() {
        let mut p = crate::plugins::WitmPlugin::from(crate::wasm::bindgen::PluginManifest {
            name: "ytfilter".into(),
            namespace: "ezco".into(),
            author: String::new(),
            version: "0.3.0".into(),
            description: String::new(),
            license: String::new(),
            url: String::new(),
            publickey: vec![],
            capabilities: vec![],
            metadata: vec![],
            configuration: vec![],
        });
        let cap = |kind, allow: &str, granted| Capability {
            inner: WitCapability {
                kind,
                scope: ScopeWire {
                    when: "true".into(),
                    allow: allow.into(),
                },
            },
            granted,
            when: None,
            token: None,
        };
        p.capabilities = vec![
            cap(CapabilityKind::Annotator, "state.tokens < 50000", true),
            cap(CapabilityKind::Clock, "true", false),
        ];
        assert_eq!(
            granted_report(&p, true),
            "Installed ezco/ytfilter 0.3.0:\n  granted: annotator (allow state.tokens < 50000)\n  refused: clock (allow true)"
        );
    }
}
