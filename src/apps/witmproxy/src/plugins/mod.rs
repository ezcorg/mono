// SPDX-License-Identifier: AGPL-3.0-only
use std::collections::HashMap;

use anyhow::{Context as _, Result};
use cel_cxx::Activation;
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Row, Sqlite, Transaction, query, sqlite::SqliteRow};
use tracing::{error, warn};
use wasmtime::component::Component;

use crate::events::Event;
use crate::{
    Runtime,
    db::{Db, Insert},
    plugins::capabilities::{Authority, Capability},
    wasm::bindgen::{
        InputSchema, PluginManifest, UserInput, exports::witmproxy::plugin::witm_plugin::Tag,
        witmproxy::plugin::capabilities::Capability as WitCapability,
    },
};

pub mod breaker;
pub mod capabilities;
pub mod cel;
pub mod decisions;
pub mod grants;
pub mod icanhaz;
pub mod icanhaz_auto;
pub mod icanhaz_daemon;
pub mod limits;
pub mod mirror;
pub mod provided;
pub mod rebind;
pub mod registry;

#[cfg(test)]
mod tenant_tests;

pub mod inputs;

#[cfg(test)]
mod perf_tests;

#[cfg(test)]
pub(crate) mod adversarial_tests;

#[cfg(test)]
mod pages_tests;

#[cfg(test)]
mod recovery_tests;

#[cfg(test)]
mod modes_tests;

#[cfg(test)]
mod provided_tests;

/// [`WitmPlugin::subject`] of the plugin `namespace`/`name` signed by
/// `publickey`, from its database row alone.
pub fn subject_of(namespace: &str, name: &str, publickey: &[u8]) -> String {
    format!(
        "{}@{}",
        WitmPlugin::make_id(namespace, name),
        fingerprint_of(publickey)
    )
}

fn fingerprint_of(publickey: &[u8]) -> String {
    use sha2::Digest as _;
    let digest = sha2::Sha256::digest(publickey);
    hex::encode(digest).chars().take(32).collect()
}

/// The subjects of every plugin in `db`'s plugin table: what is installed,
/// whether or not it loaded in this process (a plugin that failed to load
/// is still installed, and keeps what it holds at the daemon).
pub async fn installed_subjects(db: &Db) -> Result<std::collections::HashSet<String>> {
    let rows: Vec<(String, String, Vec<u8>)> =
        sqlx::query_as("SELECT namespace, name, publickey FROM plugins")
            .fetch_all(&db.pool)
            .await
            .context("read the installed plugins")?;
    Ok(rows
        .iter()
        .map(|(namespace, name, key)| subject_of(namespace, name, key))
        .collect())
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WitmPlugin {
    pub namespace: String,
    pub name: String,
    pub version: String,
    pub author: String,
    pub description: String,
    pub license: String,
    pub url: String,
    pub publickey: Vec<u8>,
    pub enabled: bool,
    // Plugin capabilities
    pub capabilities: Vec<Capability>,
    // Plugin metadata
    pub metadata: HashMap<String, String>,
    // User-supplied configuration values passed to plugin on each event
    pub configuration: Vec<UserInput>,
    /// The inputs the plugin's manifest declares, with types and defaults.
    /// Populated when a plugin is loaded from its component (the manifest is
    /// the only source); not persisted, so a plugin loaded from the database
    /// has an empty schema until its component is instantiated again.
    #[serde(default)]
    pub input_schema: Vec<InputSchema>,
    // Compiled WASM component implementing the Plugin interface
    #[serde(skip)]
    pub component: Option<Component>,
    // Raw bytes of the WASM component for storage
    // TODO: stream this when receiving from API
    pub component_bytes: Vec<u8>,
    // Operator-supplied per-plugin resource limit overrides. Empty means
    // "inherit every dimension from the global configuration"; see
    // `crate::plugins::limits`.
    #[serde(default)]
    pub limits: crate::plugins::limits::LimitOverrides,
}

/// Verify `component` was signed by `public_key` (wasmsign2): at install,
/// and again whenever a stored component is loaded (second host review, 8),
/// since whatever can write witmproxy's database could swap it.
pub fn verify_signature(component: &[u8], public_key: &[u8], name: &str) -> Result<()> {
    let key = wasmsign2::PublicKey::from_bytes(public_key)
        .map_err(|e| anyhow::anyhow!("{e}"))
        .with_context(|| format!("parse {name}'s public key"))?;
    let mut reader = std::io::Cursor::new(component);
    key.verify(&mut reader, None)
        .map_err(|e| anyhow::anyhow!("{e}"))
        .with_context(|| format!("verify {name}'s signature"))?;
    tracing::debug!("WASM component signature verified for plugin: {name}");
    Ok(())
}

impl WitmPlugin {
    fn make_id(namespace: &str, name: &str) -> String {
        format!("{}/{}", namespace, name)
    }

    pub fn id(&self) -> String {
        Self::make_id(&self.namespace, &self.name)
    }

    /// Who the plugin is for its grants and its storage:
    /// `<namespace>/<name>@<fingerprint>`, the fingerprint being the first
    /// 16 bytes of the SHA-256 of its publisher key, in hex (host review
    /// F1). The id alone is what the guest's manifest says; the key is what
    /// signed the component. So another publisher's plugin under an
    /// installed plugin's name is another subject at the daemon and at the
    /// tray, holds none of its grants and reads none of its storage. Within
    /// the daemon's subject grammar when the id is.
    pub fn subject(&self) -> String {
        subject_of(&self.namespace, &self.name, &self.publickey)
    }

    /// The publisher half of [`WitmPlugin::subject`]: the first 16 bytes of
    /// the SHA-256 of the key that signed the component, in hex.
    pub fn publisher_fingerprint(&self) -> String {
        fingerprint_of(&self.publickey)
    }

    /// Refuse a namespace or name with `@` or `:` (second host review, 6):
    /// the subject is `<id>@<fingerprint>`, so a name ending in
    /// `@<someone's fingerprint>` would make a subject that begins with
    /// theirs, and `:` separates the application from the subject in a
    /// principal's id.
    pub fn check_id(&self) -> Result<()> {
        for (what, part) in [("namespace", &self.namespace), ("name", &self.name)] {
            anyhow::ensure!(
                !part.contains('@') && !part.contains(':'),
                "a plugin's {what} has no `@` or `:`: `{part}`"
            );
        }
        Ok(())
    }

    /// The SHA-256 of the component's bytes, in hex: which component a held
    /// grant was decided for.
    pub fn component_digest(&self) -> String {
        use sha2::Digest as _;
        hex::encode(sha2::Sha256::digest(&self.component_bytes))
    }

    pub fn with_component(mut self, component: Component, component_bytes: Vec<u8>) -> Self {
        self.component = Some(component);
        self.component_bytes = component_bytes;
        self
    }

    /// Compile every capability's scope: event capabilities get their `when`
    /// program (against the event environment), provider capabilities are
    /// minted as membrane instances (type-checking `allow` against their
    /// interface). A scope that does not compile refuses the whole plugin.
    pub fn compile_capability_scope_expressions(
        self,
        env: &'static cel_cxx::Env,
        grants: &grants::Grants,
    ) -> Result<Self> {
        self.compile_scopes(env, grants, Authority::Proxy)
    }

    /// [`WitmPlugin::compile_capability_scope_expressions`] for whoever
    /// holds the plugin's grants (see [`Authority`]).
    pub fn compile_scopes(
        mut self,
        env: &'static cel_cxx::Env,
        grants: &grants::Grants,
        authority: Authority,
    ) -> Result<Self> {
        let id = self.id();
        let compiled = self
            .capabilities
            .iter_mut()
            .try_for_each(|c| c.compile_under(env, grants, &id, authority));
        if let Err(e) = compiled {
            // A plugin whose scopes do not compile is not installed, and
            // holds none of the grants issued for the capabilities before
            // the one that failed.
            let mut store = grants::lock(grants);
            for c in self.capabilities.iter_mut() {
                if let Some(token) = c.token.take() {
                    store.revoke(&token);
                }
            }
            return Err(e);
        }
        Ok(self)
    }

    /// Needs the `component`, `enabled` and `limits` columns. (Every caller
    /// used to select only the first two, so the stored overrides were never
    /// read: `limits` fell back to `{}`, inherit everything.)
    ///
    /// Takes a shared `&Runtime` (borrowing its engine + linker) instead of
    /// building a fresh `Runtime` (new Engine + linker) per row.
    pub async fn from_db_row(
        plugin_row: SqliteRow,
        db: &mut Db,
        runtime: &Runtime,
        env: &'static cel_cxx::Env<'static>,
        grants: &grants::Grants,
        authority: Authority,
    ) -> Result<Self> {
        // TODO: consider failure modes (invalid/non-compiling component, etc.)
        let component_bytes: Vec<u8> = plugin_row.try_get("component")?;
        let enabled: bool = plugin_row.try_get("enabled")?;
        let component = Component::from_binary(&runtime.engine, &component_bytes)?;
        let (plugin_instance, mut store) = runtime.instantiate_plugin_component(&component).await?;
        let guest_result = store
            .run_concurrent(async move |store| {
                let manifest = match plugin_instance
                    .witmproxy_plugin_witm_plugin()
                    .call_manifest(store)
                    .await
                {
                    Ok(ok) => ok,
                    Err(e) => {
                        error!("Error calling manifest: {}", e);
                        return Err(e);
                    }
                };
                Ok(manifest)
            })
            .await??;

        // Verified again, as at install: the stored bytes are only as
        // trustworthy as the database (second host review, 8).
        verify_signature(
            &component_bytes,
            &guest_result.publickey,
            &guest_result.name,
        )
        .context("verify the stored component")?;
        let mut plugin = WitmPlugin::from(guest_result).with_component(component, component_bytes);
        // Reflect the stored enabled flag (the manifest defaults it to `true`).
        plugin.enabled = enabled;

        // Per-plugin limit overrides. A malformed value must not take the
        // plugin (or the daemon) down, but it must not silently fall back to
        // "unbounded" either: defaulting inherits the global limits, which is
        // the safe direction, and the operator is told their override is being
        // ignored.
        let limits_json: String = plugin_row
            .try_get("limits")
            .unwrap_or_else(|_| "{}".to_string());
        plugin.limits =
            crate::plugins::limits::LimitOverrides::from_stored(&plugin.id(), &limits_json);
        let capabilities = query(
            "
            SELECT capability, config, granted
            FROM plugin_capabilities
            WHERE namespace = ? AND name = ?
            ",
        )
        .bind(&plugin.namespace)
        .bind(&plugin.name)
        .fetch_all(&db.pool)
        .await?;

        // What was decided at install replaces what the manifest says (it
        // is the same list, decided): appended, every capability was there
        // twice and the manifest's copy was always granted (second host
        // review, 3).
        if !capabilities.is_empty() {
            plugin.capabilities.clear();
        }
        for row in capabilities {
            let config_str: String = row.try_get("config")?;
            let granted_flag: bool = row.try_get("granted")?;
            let config: WitCapability = serde_json::from_str(&config_str)?;
            let capability = Capability {
                inner: config,
                granted: granted_flag,
                when: None,
                token: None,
            };
            plugin.capabilities.push(capability);
        }

        let config_rows = query(
            "
            SELECT input_name, input_value
            FROM plugin_configuration
            WHERE namespace = ? AND name = ?
            ",
        )
        .bind(&plugin.namespace)
        .bind(&plugin.name)
        .fetch_all(&db.pool)
        .await?;

        for row in config_rows {
            let input_name: String = row.try_get("input_name")?;
            let input_value_str: String = row.try_get("input_value")?;
            let value = serde_json::from_str(&input_value_str)?;
            plugin.configuration.push(UserInput {
                name: input_name,
                value,
            });
        }

        plugin = plugin
            .compile_scopes(env, grants, authority)
            .context("compile the plugin's scopes")?;
        Ok(plugin)
    }

    pub async fn all(
        db: &mut Db,
        engine: &wasmtime::Engine,
        env: &'static cel_cxx::Env<'static>,
        grants: &grants::Grants,
    ) -> Result<Vec<Self>> {
        Self::all_under(db, engine, env, grants, Authority::Proxy).await
    }

    /// [`WitmPlugin::all`] for whoever holds the plugins' grants.
    pub async fn all_under(
        db: &mut Db,
        engine: &wasmtime::Engine,
        env: &'static cel_cxx::Env<'static>,
        grants: &grants::Grants,
        authority: Authority,
    ) -> Result<Vec<Self>> {
        let rows = query(
            "
            SELECT component, enabled, limits, namespace, name
            FROM plugins
            ",
        )
        .fetch_all(&db.pool)
        .await?;

        // Reuse the caller's engine (cheap Arc clone) and build the linker once
        // here, instead of constructing a fresh Runtime (new Engine + linker)
        // per row inside `from_db_row`.
        let runtime = Runtime::from_engine(engine.clone())?;

        let mut plugins = Vec::new();
        for row in rows {
            let who = format!(
                "`{}/{}`",
                row.try_get::<String, _>("namespace").unwrap_or_default(),
                row.try_get::<String, _>("name").unwrap_or_default()
            );
            match WitmPlugin::from_db_row(row, db, &runtime, env, grants, authority).await {
                Ok(plugin) => plugins.push(plugin),
                // Built for another plugin WIT: named, and what to do said
                // (critique A5 5). Its row stays, and what the daemon holds
                // for it is not withdrawn (SESSION.md).
                Err(e) if e.downcast_ref::<crate::wasm::ForeignPluginWit>().is_some() => {
                    let foreign = e
                        .downcast_ref::<crate::wasm::ForeignPluginWit>()
                        .expect("matched just above");
                    warn!("{}", foreign.sentence(&who));
                }
                Err(e) => {
                    error!(
                        "Failed to load plugin {who} from database row, dropping and continuing: {}",
                        e
                    );
                }
            }
        }
        Ok(plugins)
    }

    pub async fn delete(&self, db: &mut Db) -> Result<()> {
        let mut tx = db.pool.begin().await?;
        // Delete from plugins table
        sqlx::query("DELETE FROM plugins WHERE namespace = ? AND name = ?")
            .bind(&self.namespace)
            .bind(&self.name)
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;
        Ok(())
    }

    /// Whether this plugin handles `event` for anonymous traffic: it is
    /// globally enabled and [`WitmPlugin::matches_scope`].
    pub fn can_handle(&self, event: &dyn Event) -> bool {
        self.can_handle_with(event, None)
    }

    /// [`WitmPlugin::can_handle`], deciding through `mirror` when the
    /// plugin's grants are held at icanhaz.
    pub fn can_handle_with(&self, event: &dyn Event, mirror: Option<&mirror::Mirror>) -> bool {
        self.enabled && self.matches_scope_with(event, mirror)
    }

    /// [`WitmPlugin::matches_scope`], deciding through `mirror` when the
    /// plugin's grants are held at icanhaz: an event capability matches when
    /// the mirror holds a grant for it in force, under its lease, whose
    /// compiled `when` (the meet of the proposal and the daemon's scope)
    /// admits the event. Without a mirror, the capability's own program.
    pub fn matches_scope_with(&self, event: &dyn Event, mirror: Option<&mirror::Mirror>) -> bool {
        self.scope_verdict_with(event, mirror) == ScopeVerdict::Match
    }

    /// [`WitmPlugin::matches_scope_with`], telling "does not match" from
    /// "could not be evaluated". The chain treats the second as the
    /// plugin's failure, under its recovery policy: a scope that errors
    /// used to read as "no match", so a site that could make it error (a
    /// header the scope indexes, left out) switched the plugin off for its
    /// pages, fail-closed or not.
    pub fn scope_verdict_with(
        &self,
        event: &dyn Event,
        mirror: Option<&mirror::Mirror>,
    ) -> ScopeVerdict {
        let kind = event.capability();
        let granted = self
            .capabilities
            .iter()
            .filter(|cap| cap.inner.kind == kind && cap.granted);
        let own = |cap: &Capability| -> ScopeVerdict {
            let Some(program) = cap.when.as_ref() else {
                return ScopeVerdict::NoMatch;
            };
            match event.bind_cel_activation(Activation::new()) {
                Some(activation) => ScopeVerdict::of(program.evaluate(activation)),
                None => ScopeVerdict::Error("the event could not be bound for its scope".into()),
            }
        };
        let verdicts: Vec<ScopeVerdict> = match mirror {
            Some(mirror) => {
                let subject = self.subject();
                granted
                    .map(
                        |cap| match mirror.event_state(&subject, &cap.inner.kind, event) {
                            Ok(verdict) => verdict,
                            // Held but unavailable: an error only where the
                            // plugin's own proposal would match or error.
                            Err(why) => match own(cap) {
                                ScopeVerdict::NoMatch => ScopeVerdict::NoMatch,
                                _ => ScopeVerdict::Error(why),
                            },
                        },
                    )
                    .collect()
            }
            None => granted.map(own).collect(),
        };
        ScopeVerdict::any(verdicts)
    }

    /// Whether `event` falls within a granted event capability's scope,
    /// regardless of whether the plugin is globally enabled. The registry
    /// decides who a plugin runs for (a tenant override can switch on a
    /// plugin that is off for everyone else); this answers only whether the
    /// plugin asked for events like this one.
    pub fn matches_scope(&self, event: &dyn Event) -> bool {
        self.scope_verdict_with(event, None) == ScopeVerdict::Match
    }
}

/// What a plugin's scope says of an event.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScopeVerdict {
    /// Some granted capability's scope admits it.
    Match,
    /// None does, and every one could be evaluated.
    NoMatch,
    /// None admits it and at least one could not be evaluated (an error,
    /// or a value that is not a boolean): the plugin's failure.
    Error(String),
}

impl ScopeVerdict {
    /// The verdict of one evaluation.
    pub fn of(evaluated: Result<cel_cxx::Value, cel_cxx::Error>) -> Self {
        match evaluated {
            Ok(cel_cxx::Value::Bool(true)) => Self::Match,
            Ok(cel_cxx::Value::Bool(false)) => Self::NoMatch,
            Ok(other) => Self::Error(format!("the scope is not a boolean: {other:?}")),
            Err(e) => {
                error!("Error evaluating CEL filter: {}", e);
                Self::Error(e.to_string())
            }
        }
    }

    /// Several capabilities' verdicts: a match wins, then an error.
    fn any(verdicts: impl IntoIterator<Item = Self>) -> Self {
        let mut out = Self::NoMatch;
        for v in verdicts {
            match v {
                Self::Match => return Self::Match,
                Self::Error(_) if out == Self::NoMatch => out = v,
                _ => {}
            }
        }
        out
    }
}

impl From<PluginManifest> for WitmPlugin {
    fn from(manifest: PluginManifest) -> Self {
        let metadata = manifest
            .metadata
            .iter()
            .cloned()
            .map(|Tag { key, value }| (key, value))
            .collect::<HashMap<String, String>>();

        let capabilities = manifest
            .capabilities
            .iter()
            .cloned()
            .map(|c| Capability {
                inner: c,
                granted: true,
                when: None,
                token: None,
            })
            .collect::<Vec<Capability>>();

        WitmPlugin {
            namespace: manifest.namespace,
            name: manifest.name,
            version: manifest.version,
            author: manifest.author,
            description: manifest.description,
            license: manifest.license,
            url: manifest.url,
            publickey: manifest.publickey,
            enabled: true,
            configuration: vec![],
            input_schema: manifest.configuration,
            component: None,
            component_bytes: vec![],
            metadata,
            capabilities,
            // A manifest cannot ask for its own limits: overrides are the
            // operator's decision, and are loaded from the database.
            limits: crate::plugins::limits::LimitOverrides::default(),
        }
    }
}

// Schema:
// `plugins` (namespace, name, version, author, description, license, url, publickey, component)
// `plugin_capabilities` (namespace, name, capability, granted)
// `plugin_metadata` (namespace, name, key, value)

impl Insert for WitmPlugin {
    async fn insert_tx(&self, db: &mut Db) -> Result<Transaction<'_, Sqlite>> {
        // Deferred, and safe so: the first statement is the write. The
        // stored limits are read inside it (the `COALESCE` below), not by a
        // `SELECT` first: a deferred transaction that has read cannot take
        // the write lock once another connection (the mirror saving its
        // copy) has committed, so the install failed at once with `database
        // is locked`, busy timeout or not. A first statement that writes
        // takes the lock under the busy timeout. (Not `BEGIN IMMEDIATE`: the
        // lock would then be held from the `BEGIN` on, for as long as the
        // caller takes to poll the next statement.)
        let mut tx: Transaction<'_, Sqlite> =
            db.pool.begin().await.context("begin writing the plugin")?;

        // The limits are written as they are: the registry has already
        // carried a same-publisher row's overrides over into them (or dropped
        // another publisher's), see `PluginRegistry::register_plugin`. An
        // insert that kept the old row's value regardless left the running
        // plugin with none (it was built with none) and handed one
        // publisher's policy to another's plugin.
        let limits =
            serde_json::to_string(&self.limits).context("serialize the plugin's limits")?;

        // Insert or replace into plugins table (triggers on delete for related tables)
        query(
            "
            INSERT OR REPLACE INTO plugins (namespace, name, version, author, description, license, url, publickey, enabled, component, limits)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
        )
        .bind(self.namespace.clone())
        .bind(self.name.clone())
        .bind(self.version.clone())
        .bind(self.author.clone())
        .bind(self.description.clone())
        .bind(self.license.clone())
        .bind(self.url.clone())
        .bind(self.publickey.clone())
        .bind(self.enabled)
        .bind(self.component_bytes.clone())
        .bind(limits)
        .execute(&mut *tx)
        .await
        .context("write the plugin's row")?;

        let mut plugin_capabilities: Vec<(String, String, String, String, bool)> = vec![];

        self.capabilities.iter().for_each(|cap| {
            let cap_str = cap.inner.kind.to_string();
            let config_str = match serde_json::to_string(&cap.inner) {
                Ok(s) => s,
                Err(e) => {
                    error!(
                        "Failed to serialize capability config for plugin {}/{} capability {}: {}",
                        self.namespace, self.name, cap_str, e
                    );
                    "".to_string()
                }
            };
            plugin_capabilities.push((
                self.namespace.clone(),
                self.name.clone(),
                cap_str,
                config_str,
                cap.granted,
            ));
        });

        let mut query_builder: QueryBuilder<Sqlite> = QueryBuilder::new(
            "INSERT INTO plugin_capabilities (namespace, name, capability, config, granted) ",
        );

        query_builder.push_values(
            &plugin_capabilities,
            |mut b, (namespace, name, capability, config, granted)| {
                b.push_bind(namespace)
                    .push_bind(name)
                    .push_bind(capability)
                    .push_bind(config)
                    .push_bind(granted);
            },
        );

        query_builder.build().execute(&mut *tx).await?;

        // Bulk insert configuration
        if !self.configuration.is_empty() {
            let mut query_builder: QueryBuilder<Sqlite> = QueryBuilder::new(
                "INSERT INTO plugin_configuration (namespace, name, input_name, input_value) ",
            );

            query_builder.push_values(&self.configuration, |mut b, input| {
                let value_str = serde_json::to_string(&input.value).unwrap_or_default();
                b.push_bind(&self.namespace)
                    .push_bind(&self.name)
                    .push_bind(&input.name)
                    .push_bind(value_str);
            });

            query_builder.build().execute(&mut *tx).await?;
        }

        // Bulk insert metadata
        if !self.metadata.is_empty() {
            let mut query_builder: QueryBuilder<Sqlite> =
                QueryBuilder::new("INSERT INTO plugin_metadata (namespace, name, key, value) ");

            query_builder.push_values(&self.metadata, |mut b, (key, value)| {
                b.push_bind(&self.namespace)
                    .push_bind(&self.name)
                    .push_bind(key)
                    .push_bind(value);
            });

            query_builder.build().execute(&mut *tx).await?;
        }

        Ok(tx)
    }
}
