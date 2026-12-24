// SPDX-License-Identifier: AGPL-3.0-only
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use anyhow::{Context as _, Result};
use cel_cxx::Env;
use tracing::{debug, info, warn};
use wasmtime::Store;
use wasmtime::component::{Component, InstancePre, Resource};
use wasmtime_wasi_http::WasiHttpView;
use wasmtime_wasi_http::p3::Request as WasiRequest;

use crate::db::tenants::{Tenant, TenantPluginConfig, TenantPluginOverride};
use crate::plugins::ScopeVerdict;
use crate::plugins::capabilities::Authority;
use crate::plugins::limits::{BreachRecorder, LimitOverrides, RecoveryPolicy, ResolvedLimits};
use crate::plugins::mirror::Mirror;
use crate::proxy::tenant::TenantContext;
use crate::wasm::Logger;
use crate::wasm::bindgen::exports::witmproxy::plugin::witm_plugin::PluginError as GuestPluginError;
use crate::{
    db::{Db, Insert},
    events::{Event, connect::Connect, content::InboundContent, response::ContextualResponse},
    plugins::WitmPlugin,
    wasm::{
        CapabilityProvider, Host, LocalStorageClient, Runtime,
        bindgen::{
            Plugin, UserInput,
            witmproxy::plugin::capabilities::{Event as WasmEvent, EventKind},
        },
    },
};
use std::future;

mod page;
#[cfg(test)]
pub use page::page_deadline_when_unbounded_for_test;
pub use page::{MAX_PAGE_RUNS, PAGE_DEADLINE_WHEN_UNBOUNDED, PageDelivery};

/// What [`PluginRegistry::set_plugin_configuration`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Configured {
    Updated,
    NoSuchPlugin,
    /// A value the plugin's declared inputs do not admit; nothing was written.
    Refused(String),
}

/// How long start-up waits for icanhaz to sync every plugin's settings.
const STARTUP_SYNC: std::time::Duration = std::time::Duration::from_secs(10);

/// What [`PluginRegistry::remove_plugin_reporting`] removed.
#[derive(Debug)]
pub struct Removal {
    /// The plugin ids removed.
    pub removed: Vec<String>,
    /// Their subjects.
    pub subjects: Vec<String>,
    /// Subjects whose grants the daemon could not be told to release or
    /// revoke (it did not answer, or refused): finished at the next
    /// reconcile.
    pub unreleased: Vec<String>,
}

/// Whether to intercept a connection, and whose CONNECT scope errored.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ConnectDecision {
    pub intercept: bool,
    pub errored: HashSet<String>,
}

/// An install refused because the stored row of the same publisher's
/// plugin does not parse: what it says and how to clear it.
#[derive(Debug)]
pub struct MalformedStoredLimits(pub String);

impl std::fmt::Display for MalformedStoredLimits {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for MalformedStoredLimits {}

/// What an install did beyond installing.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Installed {
    /// Another publisher's plugin took the id, and the overrides stored for
    /// the previous one were dropped.
    pub dropped_overrides: bool,
}

/// The sentence an install says when it dropped the previous publisher's
/// overrides.
pub const DROPPED_OVERRIDES_NOTICE: &str = "This plugin is another publisher's than the one \
     installed under its id before: the recovery policy and limits set for that one were \
     dropped; set them again with `witm plugin recovery` if you want them.";

/// The installed plugins by id. Ordered, because an event goes to them in
/// this order: from a hash map it differed from one start to the next.
pub type PluginMap = BTreeMap<String, Arc<WitmPlugin>>;

pub struct PluginRegistry {
    /// Copy-on-write plugin map: readers take an `Arc` snapshot and never hold
    /// a lock across guest execution; mutators clone the map, apply the change,
    /// and swap the `Arc` in. The lock is only held for the instant of the
    /// snapshot/swap — NEVER across an `.await` — so a mutation can't stall
    /// in-flight events and in-flight events can't stall mutations.
    plugins: RwLock<Arc<PluginMap>>,
    pub db: Db,
    pub runtime: Runtime,
    env: &'static Env<'static>,
    /// The grant store every plugin's provider capabilities are issued in (see
    /// [`crate::plugins::grants`]).
    grants: crate::plugins::grants::Grants,
    /// The icanhaz daemon (see [`crate::plugins::icanhaz`]): plugins'
    /// grants are held there and decided at its tray app, and their settings
    /// edited there. `None` grants every wanted capability as proposed in
    /// `grants` and reads settings from witmproxy's own database.
    icanhaz: Option<Arc<crate::plugins::icanhaz::Icanhaz>>,
    /// With a daemon, witmproxy's copy of the grants it holds there, which
    /// admits every call and event of a daemon-held capability (see
    /// [`crate::plugins::mirror`]). `None` without one.
    mirror: Option<Arc<Mirror>>,
    /// The settings revision last applied per plugin id, for the poll.
    settings_seen: Mutex<HashMap<String, u64>>,
    /// One persistent local-storage client per plugin id, so `set` survives
    /// across events (a fresh `Store` is created per event for isolation).
    /// Guarded by a `Mutex` for lazy get-or-create behind a shared `&self`.
    local_storage: Mutex<HashMap<String, LocalStorageClient>>,
    /// With a daemon, each plugin's side of the capabilities icanhaz serves
    /// (its `inference` and `annotate` sessions, its annotation work in
    /// flight), by subject, so they outlive an event.
    served: Mutex<HashMap<String, Arc<crate::wasm::Served>>>,
    /// Cached, pre-resolved `InstancePre` per plugin id. Import resolution /
    /// type-checking is the expensive part of instantiation; caching it means a
    /// plugin's second and subsequent events don't re-pay that cost.
    instance_pre_cache: Mutex<HashMap<String, InstancePre<Host>>>,
    /// Count of import resolutions actually performed (cache misses). A plugin
    /// invoked N times should resolve exactly once. Exposed for tests.
    instance_pre_resolutions: AtomicUsize,
    /// One breach recorder per plugin id, so limit-breach counts accumulate
    /// across events rather than resetting per request.
    breaches: Mutex<HashMap<String, Arc<BreachRecorder>>>,
    /// A plugin's overrides as changed since it was loaded
    /// ([`PluginRegistry::set_plugin_recovery`]), by id; they win over the
    /// copy in the plugin map. Kept apart so a change of policy swaps no
    /// plugin and so touches none of its grants. Cleared when the plugin is
    /// replaced (a reload reads the row the change was written to).
    live_limits: Mutex<HashMap<String, LimitOverrides>>,
    /// What all fail-open recordings hold together, against
    /// `--plugin-recovery-total-bytes`.
    recording_budget: Arc<crate::events::recovery::RecordingBudget>,
    /// One async lock per plugin id, held around everything that reads a
    /// plugin's row and then swaps the plugin or writes its policy (an
    /// install, an enable toggle, a configuration change, a recovery
    /// change): a `PUT .../recovery` landing between another's read and swap
    /// was wiped (host review m85, R4).
    policy_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Run by `set_plugin_enabled` between reading the row and swapping the
    /// plugin (tests: a recovery change forced in between).
    #[cfg(test)]
    pub(crate) reload_gate: Mutex<Option<Arc<(tokio::sync::Notify, tokio::sync::Notify)>>>,
    /// Whether a request with no `Sec-Fetch-Site` is evidence for a
    /// breaker (`--plugin-breaker-count headerless-too`, the default).
    breaker_counts_headerless: bool,
    /// Every plugin's breakers, in memory ([`crate::plugins::breaker`]).
    breakers: Arc<crate::plugins::breaker::Breakers>,
    /// Plugin runs started, by id (tests: covered traffic runs no guest).
    #[cfg(test)]
    pub(crate) runs: Mutex<HashMap<String, u64>>,
    /// Each tenant's plugin policy as last read from the database, kept for
    /// [`TENANT_POLICY_TTL`] so an event costs no queries. An absent policy
    /// (a tenant the database does not know, or has disabled) is cached too.
    tenant_policies: Mutex<HashMap<String, CachedTenantPolicy>>,
    /// Run by [`PluginRegistry::installed_storage`] between finding the
    /// plugin and taking its storage (tests: a removal forced there).
    #[cfg(test)]
    pub(crate) storage_race: Mutex<Option<Box<dyn Fn() + Send + Sync>>>,
}

/// The most a content plugin's body relay may run after its handler
/// returned, however steadily the body moves: ten minutes. Not the upstream
/// client's read timeout (300 s), which is an idle bound like the relay's
/// own, not a total.
pub const RELAY_CAP: Duration = Duration::from_secs(600);

/// `--plugin-recovery-total-bytes`'s default: 256 MiB for all recordings
/// together, sixteen events at the per-event cap.
pub const DEFAULT_RECOVERY_TOTAL_BYTES: u64 = 256 * 1024 * 1024;

/// How long a tenant's plugin policy is reused before the database is read
/// again. Short enough that an edit at the management API is live within a
/// couple of seconds; the handlers that make such edits also drop the entry
/// outright (see [`PluginRegistry::invalidate_tenant_policy`]).
pub const TENANT_POLICY_TTL: Duration = Duration::from_secs(2);

/// What one tenant gets of the plugin set: the overrides that decide which
/// plugins run for it, and the configuration values that replace the global
/// ones when each is created.
struct TenantPolicy {
    overrides: Vec<TenantPluginOverride>,
    config: Vec<TenantPluginConfig>,
}

struct CachedTenantPolicy {
    /// `None` is the anonymous policy: the tenant is unknown or disabled.
    policy: Option<Arc<TenantPolicy>>,
    expires_at: Instant,
}

impl WasmEvent {
    pub fn register<'a>(env: cel_cxx::EnvBuilder<'a>) -> Result<cel_cxx::EnvBuilder<'a>> {
        // TODO: do this better
        let env = WasiRequest::register_cel_env(env)?;
        let env = ContextualResponse::register_cel_env(env)?;
        let env = InboundContent::register_cel_env(env)?;
        let env = Connect::register_cel_env(env)?;
        let env = crate::events::timer::TimerEvent::register_cel_env(env)?;
        let env = crate::plugins::cel::CelTime::register_cel_env(env)?;
        Ok(env)
    }
}

/// Signals how the plugin chain should proceed after one plugin runs.
enum GuestStep {
    /// Continue the chain with the event the guest returned.
    ///
    /// Note this covers "not for me" as well: a plugin that does not care
    /// about an event returns it unchanged, which is a normal `Next`.
    Next(Box<dyn Event>),
    /// The guest returned `none`, which the WIT defines as "abandon any
    /// further event processing". For a timer that is a legitimate
    /// side-effect-only run; for anything else the event ends here.
    Terminate,
}

/// How one plugin's run went, as the breaker reads it. It starts as a
/// failure and only an `Ok` outcome clears it (critique 8 of item 4's second
/// pass): a run that failed before its outcome (a limit that could not be
/// applied, an error handing the event over) was reported as a success,
/// and a half-open probe then closed the breaker on an event that was
/// refused.
#[derive(Clone, Copy, Debug)]
struct RunReport {
    /// The run failed (whatever was then done about it).
    failed: bool,
    /// It failed and the event was rebuilt (fail-open, within the caps).
    recovered: bool,
    /// The failure was the upstream's: the body under the plugin failed, or
    /// the relay was cut while the guest waited on the upstream.
    upstream: bool,
    /// A page run (`registry/page.rs`), whose event is a page request.
    page: bool,
}

impl Default for RunReport {
    fn default() -> Self {
        Self {
            failed: true,
            recovered: false,
            upstream: false,
            page: false,
        }
    }
}

/// What the guest's `handle` returns: either an event decision, or a
/// structured reason it could not handle the event.
type GuestReturn = Result<Option<WasmEvent>, GuestPluginError>;

/// Render a guest-reported error for the operator.
///
/// The message is guest-controlled, so it gets the same treatment as a log
/// message: control characters escaped and length capped. It is reported to the
/// operator only -- it is deliberately NOT reflected to the HTTP client, which
/// would turn a plugin's internal detail into an information leak.
fn describe_plugin_error(err: &GuestPluginError) -> String {
    fn detail(msg: &Option<String>) -> String {
        match msg {
            Some(m) => format!(": {}", Logger::sanitize_for_report(m)),
            None => String::new(),
        }
    }
    match err {
        GuestPluginError::InvalidConfiguration(m) => {
            format!("invalid-configuration{}", detail(m))
        }
        GuestPluginError::CapabilityUnavailable(kind) => {
            format!("capability-unavailable: {kind}")
        }
        GuestPluginError::InternalError(m) => format!("internal-error{}", detail(m)),
    }
}

impl PluginRegistry {
    pub fn new(db: Db, runtime: Runtime) -> Result<Self> {
        let env = WasmEvent::register(Env::builder().with_standard(true))?.build()?;
        // Leak the env to get a static reference since it contains only static data
        // and we want it to live for the program duration
        // TODO: fix this with proper lifetime management
        let env: &'static Env<'static> = Box::leak(Box::new(env));
        Ok(Self {
            plugins: RwLock::new(Arc::new(PluginMap::new())),
            db,
            runtime,
            env,
            grants: crate::plugins::grants::shared()?,
            icanhaz: None,
            mirror: None,
            settings_seen: Mutex::new(HashMap::new()),
            local_storage: Mutex::new(HashMap::new()),
            served: Mutex::new(HashMap::new()),
            instance_pre_cache: Mutex::new(HashMap::new()),
            instance_pre_resolutions: AtomicUsize::new(0),
            breaches: Mutex::new(HashMap::new()),
            live_limits: Mutex::new(HashMap::new()),
            recording_budget: crate::events::recovery::RecordingBudget::new(
                DEFAULT_RECOVERY_TOTAL_BYTES,
            ),
            policy_locks: Mutex::new(HashMap::new()),
            #[cfg(test)]
            reload_gate: Mutex::new(None),
            breaker_counts_headerless: true,
            breakers: crate::plugins::breaker::Breakers::new(),
            #[cfg(test)]
            runs: Mutex::new(HashMap::new()),
            tenant_policies: Mutex::new(HashMap::new()),
            #[cfg(test)]
            storage_race: Mutex::new(None),
        })
    }

    /// Number of import resolutions performed so far (cache misses). Used by
    /// tests to assert that instantiation cost is not re-paid per event.
    pub fn instance_pre_resolutions(&self) -> usize {
        self.instance_pre_resolutions.load(Ordering::Relaxed)
    }

    /// Get the cached `InstancePre` for a plugin, resolving+caching on first use.
    /// Subsequent calls reuse the cached resolution (only the cheap per-event
    /// instantiation is paid).
    fn instance_pre_for(
        &self,
        plugin_id: &str,
        component: &Component,
    ) -> Result<InstancePre<Host>> {
        if let Some(pre) = Self::lock_cache(&self.instance_pre_cache).get(plugin_id) {
            return Ok(pre.clone());
        }
        let pre = self.runtime.build_instance_pre(component)?;
        self.instance_pre_resolutions
            .fetch_add(1, Ordering::Relaxed);
        Self::lock_cache(&self.instance_pre_cache).insert(plugin_id.to_string(), pre.clone());
        Ok(pre)
    }

    /// Set the per-plugin resource limits enforced during guest execution.
    /// A value of `0` for any limit disables that dimension (unlimited).
    /// Set the *global* baseline limits. Per-plugin overrides are resolved
    /// against these at execution time, so tightening a global default never
    /// removes an operator's ability to loosen it for one plugin.
    pub fn set_limits(&mut self, limits: ResolvedLimits) {
        self.runtime.limits = limits;
    }

    /// Bound what all fail-open recordings may hold together (`0`:
    /// unbounded). Before any event runs: recordings in flight keep the
    /// budget they started under.
    pub fn set_recovery_total_bytes(&mut self, total: u64) {
        self.recording_budget = crate::events::recovery::RecordingBudget::new(total);
    }

    /// Whether a request with no `Sec-Fetch-Site` counts for the breakers.
    pub fn set_breaker_counts_headerless(&mut self, counts: bool) {
        self.breaker_counts_headerless = counts;
    }

    /// Every plugin's breakers.
    pub fn breakers(&self) -> &Arc<crate::plugins::breaker::Breakers> {
        &self.breakers
    }

    /// What all recordings hold now, and how many were ever started.
    pub fn recording_budget(&self) -> &crate::events::recovery::RecordingBudget {
        &self.recording_budget
    }

    /// Get (or lazily create) the persistent local-storage client for a plugin.
    /// Take a cache lock, recovering from poisoning.
    ///
    /// A poisoned lock means a panic happened elsewhere while holding it.
    /// These maps are plain caches with no cross-entry invariant, so the data
    /// cannot be half-updated in a way that matters, and propagating the panic
    /// would take down a live connection task instead.
    fn lock_cache<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        match m.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Snapshot the plugin map, recovering from poisoning for the same reason.
    fn read_plugins<T>(l: &RwLock<T>) -> std::sync::RwLockReadGuard<'_, T> {
        match l.read() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Per-plugin breach recorder, created on first use. Shared so the breach
    /// counter accumulates across events rather than resetting each request --
    /// a plugin that trips a limit on every single request is a different
    /// signal from one that tripped it once.
    fn breaches_for(&self, plugin_id: &str) -> Arc<BreachRecorder> {
        let mut map = match self.breaches.lock() {
            Ok(map) => map,
            Err(poisoned) => poisoned.into_inner(),
        };
        Arc::clone(
            map.entry(plugin_id.to_string())
                .or_insert_with(|| BreachRecorder::new(plugin_id)),
        )
    }

    /// The plugin's breach recorder (tests).
    #[cfg(test)]
    pub(crate) fn breaches_for_test(&self, plugin_id: &str) -> Arc<BreachRecorder> {
        self.breaches_for(plugin_id)
    }

    /// A counter of a grant in the registry's store (tests).
    #[cfg(test)]
    pub(crate) fn grants_counter_for_test(&self, token: &str, counter: &str) -> Option<i64> {
        crate::plugins::grants::lock(&self.grants).counter(token, counter)
    }

    /// The storage client a plugin's resources get (tests).
    #[cfg(test)]
    pub(crate) fn storage_for_test(&self, plugin: &WitmPlugin) -> LocalStorageClient {
        self.local_storage_for(&plugin.subject())
    }

    /// The persistent storage of the plugin `subject` names: keyed by its
    /// id *and* its publisher key ([`WitmPlugin::subject`]), so another
    /// publisher's plugin under the same id never reads it (host review F1).
    fn local_storage_for(&self, subject: &str) -> LocalStorageClient {
        let mut map = match self.local_storage.lock() {
            Ok(map) => map,
            // This map is a plain cache with no cross-entry invariant, so a
            // panic elsewhere cannot have left it inconsistent. Recovering
            // beats propagating a panic onto a live connection task.
            Err(poisoned) => poisoned.into_inner(),
        };
        map.entry(subject.to_string())
            .or_insert_with(|| Self::new_storage(subject))
            .clone()
    }

    /// The storage of the installed plugin whose subject is `subject`, its
    /// quotas refreshed from that plugin's limits as an event's are: what
    /// `witmproxy:host/plugin-storage` serves (see
    /// [`crate::plugins::provided`]). An error, and no storage, when no
    /// installed plugin is that subject (a grant pinned to a plugin since
    /// removed, or never installed, reaches nothing, not even an empty
    /// store) or when the plugin holds no local-storage capability (it has
    /// no storage of its own to read, and none is made for a caller to
    /// fill).
    ///
    /// The plugin is looked up while the storage map is locked: a removal
    /// takes the plugin out of the map first and then clears its storage
    /// under this lock, so either this call finds no plugin, or the storage
    /// it hands out is cleared right after (never re-created after the
    /// clear, to greet a reinstall with what a caller wrote meanwhile).
    pub(crate) fn installed_storage(&self, subject: &str) -> Result<LocalStorageClient, String> {
        let mut map = Self::lock_cache(&self.local_storage);
        let plugins = self.plugins();
        let plugin = plugins
            .values()
            .find(|p| p.subject() == subject)
            .ok_or_else(|| format!("no installed plugin is `{subject}`"))?;
        let holds_storage = plugin.capabilities.iter().any(|cap| {
            cap.inner.kind
                == crate::wasm::bindgen::witmproxy::plugin::capabilities::CapabilityKind::LocalStorage
                && self.capability_status(plugin, cap).0
        });
        if !holds_storage {
            return Err(format!(
                "`{subject}` holds no storage capability: it has no storage to serve"
            ));
        }
        #[cfg(test)]
        if let Some(race) = Self::lock_cache(&self.storage_race).as_ref() {
            race();
        }
        let storage = map
            .entry(subject.to_string())
            .or_insert_with(|| Self::new_storage(subject))
            .clone();
        drop(map);
        storage.update_limits(&self.limits_for(&self.overrides_of(plugin)));
        Ok(storage)
    }

    /// A plugin's persistent storage, its quota breaches recorded under its
    /// subject.
    fn new_storage(subject: &str) -> LocalStorageClient {
        LocalStorageClient::with_limits(&ResolvedLimits::DEFAULTS, BreachRecorder::new(subject))
    }

    /// Forget a removed plugin's storage: a later install starts empty.
    /// Its sessions at the daemon go too (released there, best effort).
    fn clear_storage(&self, subject: &str) {
        let mut map = match self.local_storage.lock() {
            Ok(map) => map,
            // A plain cache, as in `local_storage_for`.
            Err(poisoned) => poisoned.into_inner(),
        };
        map.remove(subject);
        drop(map);
        self.close_served(subject);
    }

    /// The plugin `subject` names' side of the capabilities icanhaz serves,
    /// created on first use; `None` without a daemon, where neither exists.
    pub fn served_for(&self, subject: &str) -> Option<Arc<crate::wasm::Served>> {
        let icanhaz = self.icanhaz.as_deref()?;
        Some(Arc::clone(
            Self::lock_cache(&self.served)
                .entry(subject.to_string())
                .or_insert_with(|| {
                    crate::wasm::Served::new(icanhaz.clone(), self.mirror.clone(), subject)
                }),
        ))
    }

    /// A point-in-time snapshot of the plugin map. Cheap (one `Arc` clone);
    /// callers that need a consistent view across several operations should
    /// take one snapshot and reuse it.
    pub fn plugins(&self) -> Arc<PluginMap> {
        Self::read_plugins(&self.plugins).clone()
    }

    /// Apply a mutation copy-on-write: clone the current map, mutate the
    /// clone, swap it in. In-flight readers keep their snapshot.
    fn mutate_plugins(&self, f: impl FnOnce(&mut PluginMap)) {
        let mut guard = match self.plugins.write() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let mut map = (**guard).clone();
        f(&mut map);
        *guard = Arc::new(map);
    }

    /// The one place a plugin enters or leaves the map. `Some(plugin)` swaps
    /// it in under `id` (a register, a reload, an enable toggle); `None`
    /// takes `id` out (a remove). Either way the outgoing plugin's grants are
    /// revoked, every one of them: its authority goes with it, and a call an
    /// in-flight snapshot still makes on an old token is refused. Returns the
    /// outgoing plugin, if there was one.
    fn replace_plugin(&self, id: &str, incoming: Option<WitmPlugin>) -> Option<Arc<WitmPlugin>> {
        // What it proposes is the other side of every meet the mirror makes
        // for its daemon-held grants.
        if let (Some(mirror), Some(plugin)) = (&self.mirror, &incoming) {
            mirror.set_component(&plugin.subject(), &plugin.component_digest());
            mirror.set_proposals(&plugin.subject(), &plugin.capabilities);
        }
        // A plugin update or removal closes its breakers: they predicted the
        // old code's failures. (Closing means the plugin runs again.)
        self.breakers.reset(id, None);
        let mut outgoing = None;
        self.mutate_plugins(|map| {
            outgoing = match incoming {
                Some(plugin) => map.insert(id.to_string(), Arc::new(plugin)),
                None => map.remove(id),
            };
        });
        // After the swap: a policy change racing this replacement either saw
        // the new plugin and did not insert, or inserted for the old one and
        // is cleared here (see `set_plugin_recovery`).
        Self::lock_cache(&self.live_limits).remove(id);
        if let Some(old) = &outgoing {
            self.revoke_grants_of(old);
            // Another publisher's plugin under the id (or none): the old
            // subject's sessions and work in flight at the daemon go with it.
            let subject = old.subject();
            let kept = self
                .plugins()
                .get(id)
                .is_some_and(|now| now.subject() == subject);
            if !kept {
                self.close_served(&subject);
            }
        }
        outgoing
    }

    /// Close and forget `subject`'s side of the capabilities the daemon
    /// serves (see [`crate::wasm::Served::close`]).
    fn close_served(&self, subject: &str) {
        if let Some(served) = Self::lock_cache(&self.served).remove(subject) {
            tokio::spawn(async move { served.close().await });
        }
    }

    /// Revoke every grant `plugin` holds in the registry's store.
    fn revoke_grants_of(&self, plugin: &WitmPlugin) {
        let mut store = crate::plugins::grants::lock(&self.grants);
        for cap in &plugin.capabilities {
            if let Some(token) = &cap.token {
                store.revoke(token);
            }
        }
    }

    /// Let go of a plugin that will not be registered: one whose consent
    /// failed (the daemon did not answer) after
    /// [`PluginRegistry::plugin_from_component`] compiled its scopes. Its
    /// local grants (the logger's, or every grant without a daemon) are
    /// revoked. A *refused* capability is not a failure: such an install
    /// goes on, ungranted there.
    ///
    /// With a daemon: when no plugin of the same subject (id and publisher
    /// key) is installed, everything held for that subject is released
    /// there (`release-subject`, best effort: a daemon that is not
    /// answering is why most installs fail; whatever stays held enforces
    /// nothing here, and a later install of that subject is asked about
    /// again, F1). When one is installed (a failed upgrade), its own
    /// proposals are put back. A grant approved for the upgrade before the
    /// failure replaced the one it was asked for (F5: the old one was
    /// released only after the new one was approved), and is kept, met with
    /// the installed version's proposal, so never wider than that.
    pub async fn discard_plugin(&self, plugin: WitmPlugin) {
        self.revoke_grants_of(&plugin);
        if let Some(mirror) = &self.mirror {
            mirror.installed(&plugin.subject());
        }
        let (Some(icanhaz), Some(mirror)) = (&self.icanhaz, &self.mirror) else {
            return;
        };
        let (id, subject) = (plugin.id(), plugin.subject());
        match self.plugins().get(&id).filter(|p| p.subject() == subject) {
            Some(installed) => mirror.set_proposals(&subject, &installed.capabilities),
            None => {
                mirror.forget_subject(&subject);
                match icanhaz.release_subject(&subject).await {
                    Ok(Ok(n)) => debug!("released {n} grants of {id}, which was not installed"),
                    Ok(Err(denied)) => warn!(
                        "icanhaz refused to release {id}'s grants: {}",
                        icanhaz_broker::broker::denied_text(&denied)
                    ),
                    Err(err) => debug!("could not release {id}'s grants at icanhaz: {err:#}"),
                }
            }
        }
    }

    /// Whether `cap` of `plugin` admits anything now, and with a daemon a
    /// word on why (the API's view): `"held at icanhaz"`, `"not held at
    /// icanhaz"` (revoked at the tray, or never approved), or why the mirror
    /// is not trusted now (its feed is down; host review F2). Without a
    /// daemon, the decision made at install.
    pub fn capability_status(
        &self,
        plugin: &WitmPlugin,
        cap: &crate::plugins::capabilities::Capability,
    ) -> (bool, Option<String>) {
        let Some(mirror) = &self.mirror else {
            return (cap.granted, None);
        };
        if cap.inner.kind
            == crate::wasm::bindgen::witmproxy::plugin::capabilities::CapabilityKind::Logger
        {
            return (cap.granted, Some("granted by witmproxy".to_string()));
        }
        if let Some(why) = mirror.untrusted() {
            return (false, Some(format!("not trusted now: {why}")));
        }
        if !mirror.lease().holds() {
            return (
                false,
                Some("past its lease: icanhaz has not answered".to_string()),
            );
        }
        let held = cap.granted && mirror.enforces(&plugin.subject(), &cap.inner.kind);
        let word = if held {
            "held at icanhaz"
        } else {
            "not held at icanhaz"
        };
        (held, Some(word.to_string()))
    }

    /// Before a one-off install (`witm plugin add` with no proxy to ask):
    /// load what is installed (so an upgrade is recognised as one, and a
    /// failure does not release the installed version's grants) and, with a
    /// daemon, reconcile the mirror once (so what is held is reused, not
    /// asked for and minted again). Host review F6.
    pub async fn prepare_to_install(&self) -> Result<()> {
        self.load_plugins()
            .await
            .context("load the installed plugins")?;
        // The saved copy too, before anything is saved over it: its
        // budgets' counters are the running proxy's (second host review, 5).
        self.load_saved_grants()
            .await
            .context("load the saved copy of the grants")?;
        if let (Some(icanhaz), Some(mirror)) = (&self.icanhaz, &self.mirror) {
            crate::plugins::mirror::reconcile_once(mirror, icanhaz)
                .await
                .context("reconcile with what witmproxy holds at icanhaz")?;
        }
        Ok(())
    }

    /// Start from the copy of the daemon's grants saved in witmproxy's
    /// database (host review F8), once the installed plugins are loaded
    /// (each saved grant is met with what its plugin proposes now). A
    /// no-op without a daemon. Returns how many grants the copy holds.
    pub async fn load_saved_grants(&self) -> Result<usize> {
        match &self.mirror {
            Some(mirror) => mirror
                .load(&self.db)
                .await
                .context("load the saved copy of the grants held at icanhaz"),
            None => Ok(0),
        }
    }

    /// Wait (at most `timeout`) for the feed's first reconcile. Returns
    /// whether it came: when it does not, plugins start from the saved copy
    /// (under the lease), and the log says so.
    pub async fn await_first_reconcile(&self, timeout: Duration) -> bool {
        let Some(mirror) = &self.mirror else {
            return true;
        };
        let mut changes = mirror.subscribe();
        let reconciled = tokio::time::timeout(timeout, async {
            while mirror.reconciles() == 0 {
                if changes.changed().await.is_err() {
                    return;
                }
            }
        })
        .await
        .is_ok()
            && mirror.reconciles() > 0;
        if !reconciled {
            warn!(
                "icanhaz did not answer within {timeout:?}: plugins start from witmproxy's saved copy \
                 of their grants (under --plugins-icanhaz-lease), and the copy is reconciled when \
                 icanhaz answers"
            );
        }
        reconciled
    }

    /// Who holds plugins' grants: the daemon when there is one.
    fn authority(&self) -> Authority {
        match self.mirror {
            Some(_) => Authority::Daemon,
            None => Authority::Proxy,
        }
    }

    /// The mirror of what witmproxy holds at icanhaz, with a daemon.
    pub fn mirror(&self) -> Option<&Arc<Mirror>> {
        self.mirror.as_ref()
    }

    /// Follow what witmproxy holds at the daemon ([`crate::plugins::mirror::follow`]):
    /// the one feed task for the registry's connection. `None` with no
    /// daemon. The task runs until the returned handle is aborted (or the
    /// runtime stops).
    pub fn spawn_grant_feed(&self) -> Option<tokio::task::JoinHandle<()>> {
        let (Some(icanhaz), Some(mirror)) = (&self.icanhaz, &self.mirror) else {
            return None;
        };
        let (mirror, icanhaz) = (Arc::clone(mirror), (**icanhaz).clone());
        Some(tokio::spawn(crate::plugins::mirror::supervise(
            Arc::clone(&mirror),
            move || crate::plugins::mirror::follow(Arc::clone(&mirror), icanhaz.clone()),
        )))
    }

    pub async fn load_plugins(&self) -> Result<()> {
        // `WitmPlugin::all` takes `&mut Db` but only needs the (Clone) pool.
        let mut db = self.db.clone();
        let mut plugins = WitmPlugin::all_under(
            &mut db,
            &self.runtime.engine,
            self.env,
            &self.grants,
            self.authority(),
        )
        .await
        .context("load the installed plugins")?;
        // Every plugin's settings at once, under one deadline: a daemon that
        // stalls holds start-up for `STARTUP_SYNC`, not that per plugin. A
        // plugin not synced by then starts with the values it has, and the
        // settings poll declares and reads it later.
        let syncs = plugins.iter_mut().map(|plugin| async move {
            // Installed before settings were keyed by publisher: declared
            // under the subject first, then moved there (second host review,
            // 2). Best effort; a failure leaves them where they were.
            if let (Some(icanhaz), false) = (self.settings_daemon(), plugin.input_schema.is_empty())
            {
                let subject = plugin.subject();
                let moved = async {
                    icanhaz
                        .declare(&subject, &plugin.description, &plugin.input_schema)
                        .await
                        .context("declare under the subject")?;
                    icanhaz
                        .migrate_settings(&plugin.id(), &subject)
                        .await
                        .context("move the settings")
                };
                if let Err(err) = moved.await {
                    debug!(
                        "settings of {} not moved to its subject: {err:#}",
                        plugin.id()
                    );
                }
            }
            if let Err(err) = self.sync_settings(plugin).await {
                warn!(
                    "could not sync settings for {} from icanhaz: {err:#}",
                    plugin.id()
                );
            }
        });
        if tokio::time::timeout(STARTUP_SYNC, futures::future::join_all(syncs))
            .await
            .is_err()
        {
            warn!(
                "icanhaz did not answer within {STARTUP_SYNC:?}; plugins start with the settings they have"
            );
        }
        for plugin in plugins.into_iter() {
            self.replace_plugin(&plugin.id(), Some(plugin));
        }
        Ok(())
    }

    pub async fn plugin_from_component(&self, component_bytes: Vec<u8>) -> Result<WitmPlugin> {
        self.plugin_from_component_with_key(component_bytes, None)
            .await
    }

    /// Load and verify a plugin from WASM bytes.
    ///
    /// If `expected_public_key` is provided, the plugin's embedded public key
    /// must match it exactly — this lets callers pin trust to a known author
    /// rather than accepting any self-signed component.
    pub async fn plugin_from_component_with_key(
        &self,
        component_bytes: Vec<u8>,
        expected_public_key: Option<&[u8]>,
    ) -> Result<WitmPlugin> {
        // Compiling a component is CPU-heavy (hundreds of ms); run it off the
        // async executor so an upload doesn't stall request handling.
        let engine = self.runtime.engine.clone();
        let (component, component_bytes) = tokio::task::spawn_blocking(move || {
            let component = wasmtime::component::Component::from_binary(&engine, &component_bytes)?;
            Ok::<_, anyhow::Error>((component, component_bytes))
        })
        .await??;
        let (plugin_instance, mut store) = self
            .runtime
            .instantiate_plugin_component(&component)
            .await?;
        let guest_result = store
            .run_concurrent(async move |store| {
                let manifest = match plugin_instance
                    .witmproxy_plugin_witm_plugin()
                    .call_manifest(store)
                    .await
                {
                    Ok(ok) => ok,
                    Err(e) => {
                        warn!("Error calling manifest: {}", e);
                        return Err(e);
                    }
                };

                Ok(manifest)
            })
            .await??;

        // Verify the WASM component signature using wasmsign2
        let public_key_bytes = &guest_result.publickey;
        if !public_key_bytes.is_empty() {
            // If the caller provided an expected public key, verify it matches
            if let Some(expected) = expected_public_key
                && public_key_bytes != expected
            {
                anyhow::bail!(
                    "Plugin '{}' public key does not match the expected key.\n  \
                     expected: {}\n  \
                     got:      {}",
                    guest_result.name,
                    hex::encode(expected),
                    hex::encode(public_key_bytes),
                );
            }

            crate::plugins::verify_signature(
                &component_bytes,
                public_key_bytes,
                &guest_result.name,
            )
            .context("verify the component's signature")?;
        } else {
            anyhow::bail!(
                "Plugin {} does not have a public key for signature verification",
                guest_result.name
            );
        }

        let plugin = WitmPlugin::from(guest_result);
        plugin.check_id().context("check the plugin's id")?;
        let plugin = plugin
            .with_component(component, component_bytes)
            .compile_scopes(self.env, &self.grants, self.authority())
            .context("compile the plugin's scopes")?;
        Ok(plugin)
    }

    /// Register a directly-constructed plugin, compiling its capability scope
    /// expressions the way the real load path does.
    ///
    /// Test-only. Production always arrives through `plugin_from_component`,
    /// which compiles the scopes as part of loading. Without that compilation
    /// `can_handle` finds no CEL program for any capability and silently
    /// returns false, so a test that skips it never executes the plugin it
    /// thinks it is testing.
    #[cfg(test)]
    pub(crate) async fn register_plugin_for_test(&self, plugin: WitmPlugin) -> Result<()> {
        let plugin = plugin
            .compile_scopes(self.env, &self.grants, self.authority())
            .context("compile the plugin's scopes")?;
        self.register_plugin(plugin).await
    }

    /// [`PluginRegistry::register_plugin_for_test`], reporting.
    #[cfg(test)]
    pub(crate) async fn register_plugin_for_test_reporting(
        &self,
        plugin: WitmPlugin,
    ) -> Result<Installed> {
        let plugin = plugin
            .compile_scopes(self.env, &self.grants, self.authority())
            .context("compile the plugin's scopes")?;
        self.register_plugin_reporting(plugin).await
    }

    /// Hold plugins' grants and settings at an icanhaz daemon: from now on
    /// every daemon-held capability admits through a mirror of what the
    /// daemon holds, trusted for the daemon handle's lease. Call before
    /// plugins are loaded, and spawn the feed
    /// ([`PluginRegistry::spawn_grant_feed`]) to keep the mirror current.
    pub fn set_icanhaz(&mut self, icanhaz: Option<crate::plugins::icanhaz::Icanhaz>) {
        self.mirror = icanhaz.as_ref().map(|icanhaz| {
            let mirror = Mirror::new(Arc::clone(&self.grants), self.env, icanhaz.lease());
            // Saved in witmproxy's database (F8), so a start with the daemon
            // away serves what was last known.
            mirror.save_in(self.db.clone());
            mirror.of_daemon(icanhaz.identity().map(str::to_string));
            mirror
        });
        self.icanhaz = icanhaz.map(Arc::new);
    }

    /// Decide what a freshly parsed plugin gets of what it wants: through the
    /// configured daemon (the human, at the tray app; the grants are then
    /// held there and mirrored here), else everything as proposed. Call
    /// before [`PluginRegistry::register_plugin`].
    pub async fn consent_for(&self, plugin: &mut WitmPlugin) -> Result<()> {
        plugin.check_id().context("check the plugin's id")?;
        match (&self.icanhaz, &self.mirror) {
            (Some(icanhaz), Some(mirror)) => {
                // Until it is registered or discarded, what it is granted at
                // the daemon is an install's, not a removed plugin's for the
                // next reconcile to release (`mirror::withdraw_uninstalled`).
                mirror.installing(&plugin.subject());
                // What may be kept without asking (F1): only what this very
                // publisher's installed plugin holds.
                let subject = plugin.subject();
                // witmproxy's words first, then the plugin's (second host
                // review, 6): who publishes it, and whether it replaces an
                // installed plugin of another publisher.
                let fingerprint = subject.rsplit('@').next().unwrap_or_default().to_string();
                let replaces = match self.plugins().get(&plugin.id()) {
                    Some(installed) if installed.subject() != subject => format!(
                        "; replaces {}, different publisher (was {})",
                        plugin.id(),
                        installed.subject().rsplit('@').next().unwrap_or_default()
                    ),
                    _ => String::new(),
                };
                let reason = format!(
                    "publisher key {fingerprint}{replaces}; the plugin says: {}",
                    plugin.description
                );
                let reuse = match self.plugins().get(&plugin.id()) {
                    Some(installed) if installed.subject() == subject => {
                        if installed.component_digest() == plugin.component_digest() {
                            crate::plugins::icanhaz::Reuse::SameComponent
                        } else {
                            crate::plugins::icanhaz::Reuse::Upgrade
                        }
                    }
                    _ => crate::plugins::icanhaz::Reuse::Never,
                };
                let decided = icanhaz
                    .decide(mirror, &subject, reuse, &reason, &mut plugin.capabilities)
                    .await
                    .with_context(|| format!("decide {}'s capabilities at icanhaz", plugin.id()));
                mirror.save().await;
                decided
            }
            _ => {
                // Without a daemon nothing serves `inference` or `annotator`:
                // they are not granted, and the provider returns `none`.
                plugin.capabilities.iter_mut().for_each(|cap| {
                    cap.granted = !crate::plugins::grants::served_by_daemon(&cap.inner.kind)
                });
                Ok(())
            }
        }
    }

    /// Declare the plugin's settings schema at the daemon and take whatever
    /// the user has saved there over witmproxy's own stored values. A
    /// plugin without declared inputs declares nothing. With no daemon
    /// configured this is a no-op.
    pub async fn sync_settings(&self, plugin: &mut WitmPlugin) -> Result<()> {
        let Some(icanhaz) = self.settings_daemon() else {
            return Ok(());
        };
        if plugin.input_schema.is_empty() {
            return Ok(());
        }
        // Keyed by the subject, the id and the publisher key (second host
        // review, 2): another publisher under the same id declares and reads
        // a declaration of its own, never the installed plugin's.
        let subject = plugin.subject();
        icanhaz
            .declare(&subject, &plugin.description, &plugin.input_schema)
            .await
            .context("declare the plugin's settings")?;
        let settings = icanhaz
            .settings(&subject)
            .await
            .context("read the plugin's settings")?;
        if let Some(values) = settings.values {
            plugin.configuration = values;
        }
        Self::lock_seen(&self.settings_seen).insert(subject, settings.revision);
        Ok(())
    }

    /// The daemon plugin settings live at, if there is one: witmproxy is an
    /// application at every daemon it uses, so its plugins' settings are
    /// declared and kept there.
    fn settings_daemon(&self) -> Option<&crate::plugins::icanhaz::Icanhaz> {
        self.icanhaz.as_deref()
    }

    fn lock_seen(
        seen: &Mutex<HashMap<String, u64>>,
    ) -> std::sync::MutexGuard<'_, HashMap<String, u64>> {
        seen.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Pick up settings the user edited at the tray app: every `interval`,
    /// each plugin whose revision moved gets its configuration replaced (a
    /// copy-on-write swap; in-flight events keep their snapshot). Returns
    /// immediately with no daemon configured.
    pub fn spawn_settings_sync(self: Arc<Self>, interval: std::time::Duration) {
        if self.settings_daemon().is_none() {
            return;
        }
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(interval).await;
                self.poll_settings().await;
            }
        });
    }

    /// One pass of the settings poll: every plugin with declared inputs
    /// whose revision at the daemon moved gets the saved values. A daemon
    /// that cannot be reached is logged and skipped (each read is bounded by
    /// the client's deadline); the plugins keep the settings they have.
    pub async fn poll_settings(&self) {
        let Some(icanhaz) = self.settings_daemon() else {
            return;
        };
        let plugins = self.plugins();
        for (id, plugin) in plugins.iter() {
            if plugin.input_schema.is_empty() {
                continue;
            }
            // Never synced (the daemon was not there at start-up, or did not
            // answer in time): declare it and read its values now.
            let subject = plugin.subject();
            if !Self::lock_seen(&self.settings_seen).contains_key(&subject) {
                let mut updated = (**plugin).clone();
                match self.sync_settings(&mut updated).await {
                    Ok(()) => self.mutate_plugins(|map| {
                        map.insert(id.clone(), Arc::new(updated));
                    }),
                    Err(err) => debug!("settings sync for {id} failed: {err:#}"),
                }
                continue;
            }
            let settings = match icanhaz.settings(&subject).await {
                Ok(s) => s,
                Err(err) => {
                    debug!("settings poll for {id} failed: {err:#}");
                    continue;
                }
            };
            let seen = Self::lock_seen(&self.settings_seen).get(&subject).copied();
            if seen == Some(settings.revision) {
                continue;
            }
            if let Some(values) = settings.values {
                info!(
                    "settings for {id} changed at icanhaz (revision {}); applying",
                    settings.revision
                );
                let mut updated = (**plugin).clone();
                updated.configuration = values;
                self.mutate_plugins(|map| {
                    map.insert(id.clone(), Arc::new(updated));
                });
            }
            Self::lock_seen(&self.settings_seen).insert(subject, settings.revision);
        }
    }

    pub async fn register_plugin(&self, plugin: WitmPlugin) -> Result<()> {
        self.register_plugin_reporting(plugin).await.map(|_| ())
    }

    /// [`PluginRegistry::register_plugin`], saying what became of the
    /// overrides stored for the id.
    ///
    /// The plugin's own overrides (what an install asks for) go over the
    /// stored row's when the row is the same publisher's (an update), so the
    /// running plugin has the policy the row has. When another publisher's
    /// plugin takes the id the stored overrides are dropped, as its storage
    /// and consent are: an operator's policy was for that publisher's code.
    pub async fn register_plugin_reporting(&self, plugin: WitmPlugin) -> Result<Installed> {
        self.register_plugin_with(plugin, false).await
    }

    /// [`PluginRegistry::register_plugin_reporting`]; `clear_limits`
    /// replaces a stored row of the same publisher's that does not parse
    /// (which is otherwise refused: [`MalformedStoredLimits`]).
    pub async fn register_plugin_with(
        &self,
        plugin: WitmPlugin,
        clear_limits: bool,
    ) -> Result<Installed> {
        let subject = plugin.subject();
        let registered = self.register_installing(plugin, clear_limits).await;
        // In the database now (or not installed at all): either way no
        // longer an install in progress.
        if let Some(mirror) = &self.mirror {
            mirror.installed(&subject);
        }
        registered
    }

    async fn register_installing(
        &self,
        mut plugin: WitmPlugin,
        clear_limits: bool,
    ) -> Result<Installed> {
        let lock = self.policy_lock(&plugin.id());
        let _held = lock.lock().await;
        let mut installed = Installed::default();
        let stored =
            sqlx::query("SELECT limits, publickey FROM plugins WHERE namespace = ? AND name = ?")
                .bind(&plugin.namespace)
                .bind(&plugin.name)
                .fetch_optional(&self.db.pool)
                .await
                .context("read the stored row of the plugin's id")?;
        if let Some(row) = stored {
            let publickey: Vec<u8> =
                sqlx::Row::try_get(&row, "publickey").context("read the stored publisher key")?;
            let json: String =
                sqlx::Row::try_get(&row, "limits").context("read the stored limits")?;
            let same_publisher =
                crate::plugins::subject_of(&plugin.namespace, &plugin.name, &publickey)
                    == plugin.subject();
            // An update over a row that does not parse is refused: merging
            // over it would write the install's fields and wipe whatever the
            // row meant (critique 7 of item 4's second pass, the host
            // review's R5). `clear_limits` replaces it.
            let parsed = serde_json::from_str::<LimitOverrides>(&json);
            let base = match parsed {
                Ok(base) if !clear_limits => base,
                Ok(_) => LimitOverrides::default(),
                Err(_) if clear_limits || !same_publisher => LimitOverrides::default(),
                Err(e) => {
                    self.revoke_grants_of(&plugin);
                    return Err(anyhow::Error::new(MalformedStoredLimits(format!(
                        "the stored limits of {} do not parse ({e}); the update was not \
                         installed. To replace them (every override) with this install's: \
                         `witm plugin add --clear-limits ...` (the API: `?clear_limits=true`)",
                        plugin.id()
                    ))));
                }
            };
            if same_publisher {
                plugin.limits = plugin.limits.over(&base);
            } else if !base.is_empty() {
                installed.dropped_overrides = true;
                warn!(
                    target: "plugins::limits",
                    plugin_id = %plugin.id(),
                    "another publisher's plugin takes this id: the overrides stored for the \
                     previous one (its recovery policy and limits) are dropped"
                );
            }
        }
        // Its settings live at the daemon when one is configured.
        if let Err(e) = self.sync_settings(&mut plugin).await {
            self.revoke_grants_of(&plugin);
            return Err(e);
        }
        // Compile the scope expressions as they are now. A caller may have
        // edited a scope after `plugin_from_component` compiled the
        // manifest's version; without this the stale program would keep
        // deciding which events the plugin sees. (On failure it revokes
        // whatever it issued.)
        let plugin = plugin
            .compile_scopes(self.env, &self.grants, self.authority())
            .context("compile the plugin's scopes")?;
        // Upsert the given plugin into the database (`Insert` takes `&mut Db`
        // but only needs the Clone pool). A plugin that is not in the
        // database is not installed, so its grants go too.
        let mut db = self.db.clone();
        if let Err(e) = plugin.insert(&mut db).await {
            self.revoke_grants_of(&plugin);
            return Err(e);
        }
        let plugin_id = plugin.id();
        let subject = plugin.subject();
        // Add it to the registry, revoking the grants of the plugin it replaces.
        let replaced = self.replace_plugin(&plugin_id, Some(plugin));
        // Replaced by another publisher's plugin under the same id: the old
        // subject is gone. Its storage goes, and so does every grant other
        // programs hold on it (`witmproxy:host/plugin-storage` pinned to
        // it): nobody asked about this publisher's plugin. (The same
        // publisher's upgrade keeps both: it is the same subject.)
        if let Some(old) = replaced.filter(|old| old.subject() != subject) {
            let old_subject = old.subject();
            self.clear_storage(&old_subject);
            if let Some(icanhaz) = &self.icanhaz {
                icanhaz.withdraw_pin(&old_subject).await;
            }
        }
        // The saved copy binds its grants to the component now installed
        // (second host review, 8): saved again with it.
        if let Some(mirror) = &self.mirror {
            mirror.save().await;
        }
        // An upsert replaces the component, so the cached resolution of the
        // previous one must go with it: otherwise events keep instantiating
        // the old code until the daemon restarts.
        Self::lock_cache(&self.instance_pre_cache).remove(&plugin_id);
        Ok(installed)
    }

    /// Set values in a plugin's global configuration (what anonymous traffic
    /// is handled with, and what a tenant's own values override): each one
    /// typed as the plugin declares the input, persisted, then a freshly
    /// loaded copy of the plugin swapped into the map so the next event sees
    /// it. A value for an input the plugin does not declare refuses the
    /// whole change, and nothing is written.
    pub async fn set_plugin_configuration(
        &self,
        namespace: &str,
        name: &str,
        values: &[(String, String)],
    ) -> Result<Configured> {
        let id = format!("{namespace}/{name}");
        let lock = self.policy_lock(&id);
        let _held = lock.lock().await;
        let Some(plugin) = self.plugins().get(&id).cloned() else {
            return Ok(Configured::NoSuchPlugin);
        };
        let mut typed = Vec::with_capacity(values.len());
        for (input, raw) in values {
            let Some(schema) = plugin.input_schema.iter().find(|s| &s.name == input) else {
                let declared: Vec<&str> = plugin
                    .input_schema
                    .iter()
                    .map(|s| s.name.as_str())
                    .collect();
                return Ok(Configured::Refused(format!(
                    "{id} has no setting named `{input}`; it declares: {}",
                    if declared.is_empty() {
                        "none".to_string()
                    } else {
                        declared.join(", ")
                    }
                )));
            };
            match crate::plugins::inputs::coerce_input(schema, raw) {
                Ok(value) => typed.push((
                    input.clone(),
                    serde_json::to_string(&value).context("serialise the typed value")?,
                )),
                Err(e) => return Ok(Configured::Refused(format!("{id}: `{input}`: {e}"))),
            }
        }
        for (input, value_json) in &typed {
            sqlx::query(
                "INSERT OR REPLACE INTO plugin_configuration (namespace, name, input_name, input_value) VALUES (?, ?, ?, ?)",
            )
            .bind(namespace)
            .bind(name)
            .bind(input)
            .bind(value_json)
            .execute(&self.db.pool)
            .await
            .context("write the plugin's configuration value")?;
        }
        let row = sqlx::query(
            "SELECT component, enabled, limits FROM plugins WHERE namespace = ? AND name = ?",
        )
        .bind(namespace)
        .bind(name)
        .fetch_one(&self.db.pool)
        .await
        .context("read the plugin's row back")?;
        let mut db = self.db.clone();
        let reloaded = WitmPlugin::from_db_row(
            row,
            &mut db,
            &self.runtime,
            self.env,
            &self.grants,
            self.authority(),
        )
        .await
        .context("reload the plugin from the database")?;
        self.replace_plugin(&reloaded.id(), Some(reloaded));
        Ok(Configured::Updated)
    }

    /// Toggle a plugin's enabled flag: persists to the DB, then swaps a
    /// freshly loaded copy of the plugin into the in-memory map. Returns
    /// `Ok(false)` if no such plugin exists.
    pub async fn set_plugin_enabled(
        &self,
        namespace: &str,
        name: &str,
        enabled: bool,
    ) -> Result<bool> {
        let lock = self.policy_lock(&format!("{namespace}/{name}"));
        let _held = lock.lock().await;
        let result = sqlx::query("UPDATE plugins SET enabled = ? WHERE namespace = ? AND name = ?")
            .bind(enabled)
            .bind(namespace)
            .bind(name)
            .execute(&self.db.pool)
            .await
            .context("write the plugin's enabled flag")?;
        if result.rows_affected() == 0 {
            return Ok(false);
        }
        let row = sqlx::query(
            "SELECT component, enabled, limits FROM plugins WHERE namespace = ? AND name = ?",
        )
        .bind(namespace)
        .bind(name)
        .fetch_one(&self.db.pool)
        .await
        .context("read the plugin's row back")?;
        #[cfg(test)]
        {
            let gate = Self::lock_cache(&self.reload_gate).clone();
            if let Some(gate) = gate {
                gate.0.notify_one();
                gate.1.notified().await;
            }
        }
        let mut db = self.db.clone();
        let plugin = WitmPlugin::from_db_row(
            row,
            &mut db,
            &self.runtime,
            self.env,
            &self.grants,
            self.authority(),
        )
        .await
        .context("reload the plugin from the database")?;
        // The cached InstancePre (if any) stays valid: it was resolved from a
        // component compiled from the same bytes on the same engine. The
        // grants are not: the reloaded copy holds fresh ones, and the old
        // copy's are revoked with it.
        self.replace_plugin(&plugin.id(), Some(plugin));
        Ok(true)
    }

    /// Change one plugin's recovery settings: written to its row in the
    /// `limits` column, live at the plugin's next event, its grants
    /// untouched. Says what was written, or why nothing was.
    pub async fn set_plugin_recovery(
        &self,
        namespace: &str,
        name: &str,
        change: &crate::plugins::limits::RecoveryChange,
        clear: bool,
    ) -> Result<StoredChange> {
        let id = format!("{namespace}/{name}");
        let lock = self.policy_lock(&id);
        let _held = lock.lock().await;
        let Some(before) = self.plugins().get(&id).cloned() else {
            return Ok(StoredChange::NoSuchPlugin);
        };
        let was = self.limits_for(&self.overrides_of(&before));
        let overrides = match change_stored_recovery(&self.db, namespace, name, change, clear)
            .await
            .context("write the plugin's recovery settings")?
        {
            StoredChange::Written(overrides) => overrides,
            other => return Ok(other),
        };
        // A change of the plugin's settings closes its breakers, but only a
        // change (critique 9 of item 4's second pass): a PUT that resolves
        // to what ran before must not close every tenant's breakers, which
        // would hand any caller with write on the plugin a reset of
        // tenants it may not see.
        if self.limits_for(&overrides) != was {
            self.breakers.reset(&id, None);
        }
        // Live only for the plugin the change was made to: one installed
        // meanwhile loaded its own limits, and must not get these
        // (critique 12). Checked under the side map's lock, which
        // `replace_plugin` takes after its swap, so a replacement either
        // came first (and is seen here) or clears this entry after.
        let mut live = Self::lock_cache(&self.live_limits);
        if self
            .plugins()
            .get(&id)
            .is_some_and(|now| Arc::ptr_eq(now, &before))
        {
            live.insert(id, overrides);
        }
        Ok(StoredChange::Written(overrides))
    }

    pub async fn remove_plugin(&self, name: &str, namespace: Option<&str>) -> Result<Vec<String>> {
        Ok(self.remove_plugin_reporting(name, namespace).await?.removed)
    }

    /// [`PluginRegistry::remove_plugin`], saying which removed subjects the
    /// daemon could not be told about.
    pub async fn remove_plugin_reporting(
        &self,
        name: &str,
        namespace: Option<&str>,
    ) -> Result<Removal> {
        // Delete from the database, and learn from the deleted rows who each
        // plugin was: its subject is its id and publisher key, so a removal
        // by a process that never loaded the plugins (`witm plugin remove`
        // with no proxy running) still knows whose grants to release.
        let deleted_plugins: Vec<(String, String, Vec<u8>)> = if let Some(namespace) = namespace {
            sqlx::query_as(
                "DELETE FROM plugins WHERE namespace = ? AND name = ? \
                 RETURNING namespace, name, publickey",
            )
            .bind(namespace)
            .bind(name)
            .fetch_all(&self.db.pool)
            .await
            .context("delete the plugin")?
        } else {
            // Every plugin with this name regardless of namespace.
            sqlx::query_as(
                "DELETE FROM plugins WHERE name = ? RETURNING namespace, name, publickey",
            )
            .bind(name)
            .fetch_all(&self.db.pool)
            .await
            .context("delete the plugin")?
        };

        // Out of the in-memory registry (revoking each one's grants there),
        // and its storage with it (F1): a later install, by this publisher
        // or another, starts empty.
        let mut removed_plugin_ids = Vec::new();
        let mut removed_subjects = Vec::new();
        for (ns, n, key) in &deleted_plugins {
            let plugin_id = WitmPlugin::make_id(ns, n);
            self.replace_plugin(&plugin_id, None);
            let subject = crate::plugins::subject_of(ns, n, key);
            self.clear_storage(&subject);
            removed_subjects.push(subject);
            removed_plugin_ids.push(plugin_id);
        }
        // Drop the cached InstancePre so a reloaded component isn't
        // instantiated from a stale resolution.
        {
            let mut cache = Self::lock_cache(&self.instance_pre_cache);
            for plugin_id in &removed_plugin_ids {
                cache.remove(plugin_id);
            }
        }
        // At the daemon: other programs' grants pinned to it are revoked
        // first, then what witmproxy holds for it is released. In that
        // order, a daemon that stops answering between the two still holds
        // something for the subject, which is what the next reconcile looks
        // for (`mirror::withdraw_uninstalled`): a removal the daemon did not
        // hear is finished there, at the next start or reconnect.
        let mut unreleased = Vec::new();
        if let (Some(icanhaz), Some(mirror)) = (&self.icanhaz, &self.mirror) {
            for subject in &removed_subjects {
                mirror.forget_subject(subject);
                let withdrawn = icanhaz.withdraw_pin(subject).await;
                let released = match icanhaz.release_subject(subject).await {
                    Ok(Ok(n)) => {
                        info!("released {n} grants of {subject} at icanhaz");
                        true
                    }
                    Ok(Err(denied)) => {
                        warn!(
                            "icanhaz refused to release {subject}'s grants: {}",
                            icanhaz_broker::broker::denied_text(&denied)
                        );
                        false
                    }
                    Err(err) => {
                        warn!("could not release {subject}'s grants at icanhaz: {err:#}");
                        false
                    }
                };
                if !(withdrawn && released) {
                    unreleased.push(subject.clone());
                }
            }
        }
        // Withdraw its settings form from the tray app. The saved values stay
        // in the daemon's store until removed there: they may hold a key the
        // user wants back on reinstall.
        if let Some(icanhaz) = self.settings_daemon() {
            for plugin_id in &removed_subjects {
                Self::lock_seen(&self.settings_seen).remove(plugin_id);
                if let Err(err) = icanhaz.undeclare(plugin_id).await {
                    warn!("could not withdraw {plugin_id}'s configuration at icanhaz: {err:#}");
                }
            }
        }

        Ok(Removal {
            removed: removed_plugin_ids,
            subjects: removed_subjects,
            unreleased,
        })
    }

    /// A store for host-side event data, carrying the *global* limits: this
    /// store holds the in-flight event, not any one plugin's guest state.
    fn new_store(&self) -> Result<Store<Host>> {
        self.runtime
            .new_store(&self.runtime.limits, BreachRecorder::new("<event>"))
    }

    /// Resolve the effective limits for one plugin: its overrides applied over
    /// the global baseline.
    fn limits_for(&self, overrides: &LimitOverrides) -> ResolvedLimits {
        overrides.resolve(&self.runtime.limits)
    }

    /// The lock that serialises policy writes, installs and reloads of the
    /// plugin `id` (see `policy_locks`).
    fn policy_lock(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        Arc::clone(
            Self::lock_cache(&self.policy_locks)
                .entry(id.to_string())
                .or_default(),
        )
    }

    /// The overrides `plugin` runs with now: a change made since it was
    /// loaded, else its own.
    pub fn overrides_of(&self, plugin: &WitmPlugin) -> LimitOverrides {
        Self::lock_cache(&self.live_limits)
            .get(&plugin.id())
            .copied()
            .unwrap_or(plugin.limits)
    }

    /// The global baseline every plugin's overrides resolve against.
    pub fn global_limits(&self) -> &ResolvedLimits {
        &self.runtime.limits
    }

    /// Run one plugin's `create` + `handle` against `store`, enforcing the
    /// configured fuel/timeout limits and FAILING OPEN: on any create/handle
    /// error, fuel/memory exhaustion, or timeout the plugin is skipped and the
    /// (unmodified) event continues down the chain.
    #[allow(clippy::too_many_arguments)]
    async fn run_plugin_in_store(
        &self,
        plugin_id: &str,
        plugin_instance: Plugin,
        mut store: Store<Host>,
        event_data: WasmEvent,
        cap_resource: Resource<CapabilityProvider>,
        config: Vec<UserInput>,
        kind: EventKind,
        limits: &ResolvedLimits,
        shadow: Option<crate::events::recovery::EventShadow>,
        upstream_slot: Option<crate::events::content::UpstreamFailure>,
        report: &mut RunReport,
    ) -> Result<(GuestStep, Store<Host>)> {
        // Apply the per-call budgets (the memory/table caps are already
        // installed on the store). A `0` limit means unbounded.
        //
        // `apply_call_limits` arms an epoch deadline as well as fuel. That is
        // what makes the wall-clock bound below meaningful: `tokio::time::timeout`
        // can only cancel a future, and cancelling the future that drives a
        // guest does not stop a guest that never yields back to the executor.
        // The epoch deadline preempts it from outside; the timeout remains as a
        // second bound covering time spent in host calls.
        self.runtime.apply_call_limits(&mut store, limits)?;
        let timeout_ms = limits.timeout_ms;
        // When a content body last moved through this store (see the relay
        // phase below).
        let progress = store.data().witmproxy_ctx.progress.clone();
        let handle_progress = progress.clone();
        // The epoch deadline counts the plugin's time too, and a guest that
        // waited on the upstream past it would trap the moment its bytes
        // arrived (R1). So reaching the deadline traps only if nothing moved
        // for `timeout_ms`; otherwise the guest gets what is left of that
        // since the last movement (a stamp is set when bytes reach the guest,
        // before it runs again).
        if timeout_ms > 0 {
            let bound = Duration::from_millis(timeout_ms);
            let moved = progress.clone();
            store.epoch_deadline_callback(move |_store| {
                let idle = moved.idle();
                if idle < bound {
                    Ok(wasmtime::UpdateDeadline::Continue(
                        crate::wasm::epoch_ticks(bound - idle),
                    ))
                } else {
                    Err(wasmtime::Error::msg(format!(
                        "plugin execution exceeded timeout of {timeout_ms}ms"
                    )))
                }
            });
        }
        // Set when the run is cut for time while the guest waits on the
        // upstream (only `RELAY_CAP` cuts then): the upstream's slowness, not
        // the plugin's failure. Any other failure while a read is pending (a
        // trap, an error) is the plugin's (R2, critique 5).
        let cut_while_waiting = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let cut_flag = Arc::clone(&cut_while_waiting);

        let guest = store.run_concurrent(async move |store| {
            let started = Instant::now();
            // ------------------------------------------------------------
            // The plugin's own time: `create` and `handle`, within
            // `timeout_ms`, for every event kind.
            // ------------------------------------------------------------
            let handle = async move {
                // Create the plugin resource with the user-supplied configuration.
                let plugin_resource = match plugin_instance
                    .witmproxy_plugin_witm_plugin()
                    .plugin()
                    .call_create(store, config)
                    .await?
                {
                    Ok(resource) => resource,
                    Err(e) => {
                        // A configure error is a plugin-level failure: surface
                        // it as an error so the caller fails open. (Previously
                        // this silently returned None and aborted the whole
                        // request.)
                        return Err(anyhow::anyhow!(
                            "plugin create returned configure error: {e:?}"
                        ));
                    }
                };

                // Handle the event using the plugin resource.
                let result = plugin_instance
                    .witmproxy_plugin_witm_plugin()
                    .plugin()
                    .call_handle(store, plugin_resource, event_data, cap_resource)
                    .await?;
                Ok::<GuestReturn, anyhow::Error>(result)
            };
            // `timeout_ms` is the plugin's own time, and the plugin's time
            // does not run while the guest waits on the upstream for body
            // bytes (host review m85, R1): a site that pauses before its
            // last bytes would otherwise have the plugin cut, the event
            // rebuilt and the unfiltered page sent on, uncounted. A deadline
            // that falls while a read is pending is re-armed for a whole
            // `timeout_ms` (the epoch deadline with it); the wait is bounded
            // by `RELAY_CAP` and by the upstream client's own read timeout,
            // whose expiry is the upstream's failure.
            let result = if timeout_ms > 0 {
                let bound = Duration::from_millis(timeout_ms);
                let cap_at = started + RELAY_CAP;
                let mut handle = std::pin::pin!(handle);
                loop {
                    match tokio::time::timeout(bound, handle.as_mut()).await {
                        Ok(done) => break done?,
                        Err(_elapsed)
                            if handle_progress.is_waiting_on_upstream()
                                && Instant::now() < cap_at =>
                        {
                            store.with(|mut access| {
                                use wasmtime::AsContextMut as _;
                                access
                                    .as_context_mut()
                                    .set_epoch_deadline(crate::wasm::epoch_ticks(bound))
                            });
                        }
                        Err(_elapsed) => {
                            if handle_progress.is_waiting_on_upstream() {
                                cut_flag.store(true, std::sync::atomic::Ordering::Relaxed);
                            }
                            anyhow::bail!("plugin execution exceeded timeout of {timeout_ms}ms")
                        }
                    }
                }
            } else {
                handle.await?
            };

            // ------------------------------------------------------------
            // What the guest left running
            // ------------------------------------------------------------
            //
            // A plugin may leave background work running after `handle`
            // returns -- the canonical case is spawning a task that streams a
            // rewritten body. Returning here ends the `run_concurrent` event
            // loop, which tears those tasks down along with any streams they
            // hold, truncating the body after a single chunk.
            //
            // wasmtime documents `poll_no_interesting_tasks` for exactly this:
            // "Hosts can use this as a signal that the guest wants to stay
            // alive a little longer, even after a task has returned." Its own
            // `wasi:http` worker loop stays inside `run_concurrent` on the
            // same signal.
            //
            // Wasmtime 43 kept these tasks alive across the boundary without
            // being asked; 48 does not.
            //
            // Only for content and timer events, though. A `wasi:http` body a
            // guest streams itself (a synthesised response, say) is pulled
            // through a one-slot channel that `into_http` installs later and
            // that only moves while the store is driven, so its writer task
            // cannot finish here: waiting for it would block until the
            // timeout. The proxy keeps the store running while the client
            // consumes such a body instead.
            let tasks = future::poll_fn(|cx| store.poll_no_interesting_tasks(cx));
            match kind {
                // A content event's background work is a body's relay, and a
                // body arrives at the upstream's pace, not the plugin's (host
                // review 11, finding 2): the relay is bounded by the body's
                // progress. It ends when the tasks do; it is cut when no
                // chunk has moved (read by the guest from the upstream, or
                // written by it to the body it set) for `timeout_ms`, and in
                // any case after `RELAY_CAP`. A task that spins or idles
                // without moving the body is still cut `timeout_ms` after its
                // last chunk, which is the denial-of-service bound
                // `--timeout-ms` documents. The epoch deadline follows the
                // same rule (it is what stops a task that never yields).
                EventKind::InboundContent if timeout_ms > 0 => {
                    let idle_bound = Duration::from_millis(timeout_ms);
                    let cap_at = Instant::now() + RELAY_CAP;
                    // `handle` returning counts as movement: the relay's idle
                    // clock starts here.
                    progress.stamp();
                    let mut tasks = std::pin::pin!(tasks);
                    loop {
                        let idle = progress.idle();
                        let now = Instant::now();
                        if now >= cap_at {
                            if progress.is_waiting_on_upstream() {
                                cut_flag.store(true, std::sync::atomic::Ordering::Relaxed);
                            }
                            anyhow::bail!("plugin's body relay ran past {RELAY_CAP:?}");
                        }
                        // Idle while the guest waits on the upstream is the
                        // upstream's pace, not the plugin's time (R1): not cut
                        // here; `RELAY_CAP` and the upstream client's read
                        // timeout bound it. Idle otherwise is the plugin's.
                        let waiting = progress.is_waiting_on_upstream();
                        if idle >= idle_bound && !waiting {
                            anyhow::bail!(
                                "plugin's body relay moved nothing for {timeout_ms}ms after \
                                 its handler returned"
                            );
                        }
                        let left = if waiting {
                            idle_bound.min(cap_at - now)
                        } else {
                            (idle_bound - idle).min(cap_at - now)
                        };
                        store.with(|mut access| {
                            use wasmtime::AsContextMut as _;
                            access
                                .as_context_mut()
                                .set_epoch_deadline(crate::wasm::epoch_ticks(left))
                        });
                        if tokio::time::timeout(left, tasks.as_mut()).await.is_ok() {
                            break;
                        }
                    }
                }
                // A timer's work is the plugin's own time: within what is
                // left of `timeout_ms`, as before.
                EventKind::Timer if timeout_ms > 0 => {
                    let left = Duration::from_millis(timeout_ms).saturating_sub(started.elapsed());
                    tokio::time::timeout(left, tasks)
                        .await
                        .map_err(|_elapsed| {
                            anyhow::anyhow!("plugin execution exceeded timeout of {timeout_ms}ms")
                        })?;
                }
                EventKind::InboundContent | EventKind::Timer => tasks.await,
                _ => {}
            }

            Ok::<GuestReturn, anyhow::Error>(result)
        });

        // Each phase is bounded inside (`0` == no timeout); the guest's own
        // errors and traps come out here.
        let outcome: Result<GuestReturn> = match guest.await {
            Ok(inner) => inner,
            Err(e) => Err(e.into()),
        };
        // An error the plugin returned is a failure like a trap, under the
        // plugin's policy. It used to refuse whatever the policy: an error
        // says "I could not do my job", and a plugin that wants to block
        // answers the request instead (a response, or `none`).
        let outcome: Result<Option<WasmEvent>> = match outcome {
            Ok(Ok(decision)) => Ok(decision),
            Ok(Err(plugin_error)) => Err(anyhow::anyhow!(
                "plugin {plugin_id} could not handle a {kind} event ({})",
                describe_plugin_error(&plugin_error)
            )),
            Err(e) => Err(e),
        };

        // A returned event is taken back into the host and checked against
        // the event's kind before the plugin's run counts as a success: a
        // conversion or validation error is the plugin's failure, under its
        // policy, with the record still there to recover from (critique 7:
        // releasing first left fail-open exits that refused anyway).
        let outcome: Result<Option<Box<dyn Event>>> = match outcome {
            Ok(Some(new_event_data)) => kind
                .validate_output(&new_event_data)
                .and_then(|()| Self::wasm_event_into_boxed(&mut store, new_event_data))
                .and_then(|event| page::not_forged(event, report.page))
                .map(Some)
                .map_err(|e| {
                    e.context(format!(
                        "plugin {plugin_id} returned an event the host cannot take back"
                    ))
                }),
            Ok(None) => Ok(None),
            Err(e) => Err(e),
        };

        // Whose failure, for the breaker: the upstream's when the body under
        // the plugin failed, or when the relay was cut while the guest
        // waited on the upstream for bytes ("whose stall").
        report.failed = outcome.is_err();
        if outcome.is_err() {
            report.upstream = upstream_slot
                .as_ref()
                .is_some_and(|slot| slot.get().is_some())
                || shadow.as_ref().is_some_and(|s| s.upstream_failed())
                || cut_while_waiting.load(std::sync::atomic::Ordering::Relaxed);
        }

        // The plugin's run is over. Unless it failed, nothing it read needs
        // keeping: the tee stops recording and drops what it holds, so the
        // body passes through to whatever reads it next (the critique's
        // finding 1).
        let shadow = match (&outcome, shadow) {
            (Err(_), shadow) => shadow,
            (Ok(_), Some(shadow)) => {
                shadow.release();
                None
            }
            (Ok(_), None) => None,
        };

        match outcome {
            Ok(Some(event)) => Ok((GuestStep::Next(event), store)),
            // `none` means "abandon further processing" per the WIT contract.
            // A plugin that simply does not care about an event returns the
            // event unchanged instead, which lands in the `Ok(Some(..))` arm.
            Ok(None) => {
                if kind == EventKind::Timer {
                    debug!(
                        target: "plugins",
                        plugin_id = %plugin_id,
                        "Timer plugin returned none (side-effect only); ending the chain"
                    );
                } else {
                    debug!(
                        target: "plugins",
                        plugin_id = %plugin_id,
                        event_kind = kind.to_string(),
                        "Plugin returned none; terminating event handling as requested"
                    );
                }
                Ok((GuestStep::Terminate, store))
            }
            Err(e) => {
                // The event payload holds linear resources: once a guest has
                // taken a body it cannot be handed back. Continuing the chain
                // would forward something neither peer asked for, so the
                // default is to end the event rather than guess.
                if limits.recovery == RecoveryPolicy::FailOpen {
                    match shadow {
                        Some(shadow) if shadow.is_recoverable() => {
                            warn!(
                                target: "plugins",
                                plugin_id = %plugin_id,
                                event_kind = kind.to_string(),
                                error = %e,
                                "Plugin execution failed; recovering the event and \
                                 continuing the chain. Side effects the plugin \
                                 already performed are NOT undone."
                            );
                            let event = shadow
                                .rebuild()
                                .context("rebuild the event the plugin failed on")?;
                            report.recovered = true;
                            // The rebuilt event is the host's own: nothing in
                            // it lives in the failed plugin's store. That
                            // store (up to `max_memory_mb`, with whatever
                            // tasks the guest left) is dropped here, not
                            // handed on and driven until the client has read
                            // the rest (the critique's finding 9).
                            drop(store);
                            return Ok((
                                GuestStep::Next(event),
                                self.new_store().context("make a fresh store")?,
                            ));
                        }
                        Some(shadow) => {
                            let why = shadow
                                .unrecoverable()
                                .map(|why| why.to_string())
                                .unwrap_or_else(|| "the record was dropped".to_string());
                            warn!(
                                target: "plugins",
                                plugin_id = %plugin_id,
                                event_kind = kind.to_string(),
                                error = %e,
                                unrecoverable = %why,
                                "Plugin failed and the event is no longer recoverable; \
                                 failing closed"
                            );
                            return Err(e.context(format!(
                                "plugin {plugin_id} failed while handling a {kind} event, \
                                 and the event cannot be rebuilt: {why}"
                            )));
                        }
                        None => {
                            warn!(
                                target: "plugins",
                                plugin_id = %plugin_id,
                                event_kind = kind.to_string(),
                                "Plugin failed and this event type cannot be \
                                 duplicated; failing closed"
                            );
                        }
                    }
                }
                warn!(
                    target: "plugins",
                    plugin_id = %plugin_id,
                    event_kind = kind.to_string(),
                    error = %e,
                    "Plugin execution failed (error/limit/timeout); failing closed"
                );
                Err(e.context(format!(
                    "plugin {plugin_id} failed while handling a {kind} event"
                )))
            }
        }
    }

    /// Extract a returned guest [`WasmEvent`] back into an owned, store-independent
    /// [`Event`] for the next iteration of the plugin chain.
    fn wasm_event_into_boxed(store: &mut Store<Host>, ev: WasmEvent) -> Result<Box<dyn Event>> {
        Ok(match ev {
            WasmEvent::Request(r) => {
                let req = store.data_mut().http().table.delete(r)?;
                Box::new(req)
            }
            WasmEvent::Response(r) => {
                let response = store.data_mut().http().table.delete(r.response)?;
                Box::new(ContextualResponse {
                    request: r.request,
                    response,
                })
            }
            WasmEvent::InboundContent(c) => {
                let content = store.data_mut().table.delete(c)?;
                Box::new(content)
            }
            WasmEvent::Timer(ctx) => Box::new(crate::events::timer::TimerEvent {
                timestamp: ctx.timestamp,
            }),
        })
    }

    pub fn find_first_unexecuted_plugin(
        &self,
        event: &dyn Event,
        executed_plugins: &HashSet<String>,
    ) -> Option<Arc<WitmPlugin>> {
        Self::find_first_unexecuted_in(
            &self.plugins(),
            event,
            executed_plugins,
            None,
            self.mirror.as_deref(),
        )
        .map(|(plugin, _verdict)| plugin)
    }

    /// Snapshot-based lookup so a whole event chain sees one consistent view.
    /// `effective` is the tenant's plugin set when the event has a tenant;
    /// `None` means anonymous, for whom the globally enabled plugins run.
    /// A plugin whose scope could not be evaluated is found too, with that
    /// verdict: the chain treats it as the plugin's failure.
    fn find_first_unexecuted_in(
        plugins: &PluginMap,
        event: &dyn Event,
        executed_plugins: &HashSet<String>,
        effective: Option<&HashSet<String>>,
        mirror: Option<&Mirror>,
    ) -> Option<(Arc<WitmPlugin>, ScopeVerdict)> {
        plugins
            .values()
            .filter(|p| !executed_plugins.contains(&p.id()))
            .find_map(|p| match Self::verdict_for(p, event, effective, mirror) {
                ScopeVerdict::NoMatch => None,
                verdict => Some((Arc::clone(p), verdict)),
            })
    }

    /// [`PluginRegistry::find_first_unexecuted_in`], with the plugins whose
    /// CONNECT scope errored for this connection taken as a scope error for
    /// every event they hold a granted capability for.
    fn find_first_unexecuted_with(
        plugins: &PluginMap,
        event: &dyn Event,
        executed_plugins: &HashSet<String>,
        effective: Option<&HashSet<String>>,
        mirror: Option<&Mirror>,
        connect_errored: &HashSet<String>,
    ) -> Option<(Arc<WitmPlugin>, ScopeVerdict)> {
        let kind = event.capability();
        if let Some(p) = plugins.values().find(|p| {
            connect_errored.contains(&p.id())
                && !executed_plugins.contains(&p.id())
                && effective.is_none_or(|set| set.contains(&p.id()))
                && (effective.is_some() || p.enabled)
                && p.capabilities
                    .iter()
                    .any(|c| c.granted && c.inner.kind == kind)
        }) {
            return Some((
                Arc::clone(p),
                ScopeVerdict::Error(
                    "its CONNECT scope could not be evaluated for this host".into(),
                ),
            ));
        }
        Self::find_first_unexecuted_in(plugins, event, executed_plugins, effective, mirror)
    }

    /// What `plugin`'s scope says of `event` for the traffic `effective`
    /// describes. A tenant's set replaces the global enabled flag entirely:
    /// a plugin that is off for everyone runs for a tenant whose override
    /// turns it on, and one that is on for everyone does not run for a
    /// tenant whose override turns it off. The scope is the plugin's own
    /// either way.
    fn verdict_for(
        plugin: &WitmPlugin,
        event: &dyn Event,
        effective: Option<&HashSet<String>>,
        mirror: Option<&Mirror>,
    ) -> ScopeVerdict {
        // A page request never matches in the chain (`proxy::reserved`).
        if crate::proxy::reserved::is_reserved_event(event) {
            return ScopeVerdict::NoMatch;
        }
        let on = match effective {
            Some(set) => set.contains(&plugin.id()),
            None => plugin.enabled,
        };
        if on {
            plugin.scope_verdict_with(event, mirror)
        } else {
            ScopeVerdict::NoMatch
        }
    }

    /// Whether the chain takes `plugin` up for `event`: its scope matches,
    /// or could not be evaluated.
    fn runs_for(
        plugin: &WitmPlugin,
        event: &dyn Event,
        effective: Option<&HashSet<String>>,
        mirror: Option<&Mirror>,
    ) -> bool {
        Self::verdict_for(plugin, event, effective, mirror) != ScopeVerdict::NoMatch
    }

    /// Whether any plugin handles `event` for anonymous traffic: the
    /// globally enabled plugins, as [`PluginRegistry::can_handle_for`] would
    /// answer for [`TenantContext::anonymous`], without a database round trip.
    pub fn can_handle(&self, event: &dyn Event) -> bool {
        let mirror = self.mirror.as_deref();
        self.plugins()
            .values()
            .any(|p| p.enabled && p.scope_verdict_with(event, mirror) != ScopeVerdict::NoMatch)
    }

    /// Whether any plugin handles `event` for `tenant`. For a CONNECT this is
    /// the decision to intercept, so a tenant whose override enables a
    /// globally disabled plugin gets its connections intercepted, and nobody
    /// else does.
    ///
    /// The scopes are evaluated before the returned future is polled, and
    /// the future holds only their verdicts: an event is not `Sync`, and a
    /// future that kept a reference to one across the policy lookup could
    /// not be spawned.
    pub fn can_handle_for<'a>(
        &'a self,
        event: &dyn Event,
        tenant: &'a TenantContext,
    ) -> impl std::future::Future<Output = bool> + Send + 'a {
        let decided = self.connect_decision_for(event, tenant);
        async move { decided.await.intercept }
    }

    /// The decision to intercept a connection for `tenant`, and the plugins
    /// whose CONNECT scope errored for it (carried into the connection: see
    /// `TenantContext::connect_errored`).
    ///
    /// A plugin whose scope matched intercepts. One whose scope errored
    /// intercepts only if it fails closed (the chain then refuses its
    /// events); a fail-open one alone does not, since every event of the
    /// connection would skip it anyway: the connection is tunnelled as
    /// before.
    pub fn connect_decision_for<'a>(
        &'a self,
        event: &dyn Event,
        tenant: &'a TenantContext,
    ) -> impl std::future::Future<Output = ConnectDecision> + Send + 'a {
        let plugins = self.plugins();
        let verdicts: HashMap<String, bool> = plugins
            .values()
            .filter_map(
                |p| match p.scope_verdict_with(event, self.mirror.as_deref()) {
                    ScopeVerdict::NoMatch => None,
                    ScopeVerdict::Match => Some((p.id(), false)),
                    ScopeVerdict::Error(_) => Some((p.id(), true)),
                },
            )
            .collect();
        async move {
            if verdicts.is_empty() {
                return ConnectDecision::default();
            }
            let effective: HashSet<String> = match self.tenant_policy(tenant).await {
                Some(policy) => Self::effective_plugins_in(&plugins, &policy.overrides),
                None => plugins
                    .values()
                    .filter(|p| p.enabled)
                    .map(|p| p.id())
                    .collect(),
            };
            let mut decision = ConnectDecision::default();
            for (id, errored) in verdicts {
                if !effective.contains(&id) {
                    continue;
                }
                if !errored {
                    decision.intercept = true;
                    continue;
                }
                let fails_closed = plugins.get(&id).is_some_and(|p| {
                    self.limits_for(&self.overrides_of(p)).recovery == RecoveryPolicy::FailClosed
                });
                if fails_closed {
                    decision.intercept = true;
                }
                decision.errored.insert(id);
            }
            decision
        }
    }

    /// The plugin policy `tenant` gets: `None` for anonymous traffic, and
    /// for a tenant the database does not know or has disabled, both of
    /// which get the global plugin set and configuration. Read from the
    /// database at most once per [`TENANT_POLICY_TTL`] per tenant. A
    /// database error is logged and treated as anonymous for one TTL, so a
    /// failing database costs one query per tenant per interval rather than
    /// one per event.
    async fn tenant_policy(&self, tenant: &TenantContext) -> Option<Arc<TenantPolicy>> {
        let id = tenant.tenant_id.as_deref()?;
        let now = Instant::now();
        let cached = Self::lock_cache(&self.tenant_policies)
            .get(id)
            .filter(|c| c.expires_at > now)
            .map(|c| c.policy.clone());
        if let Some(policy) = cached {
            return policy;
        }
        let policy = match self.load_tenant_policy(id).await {
            Ok(policy) => policy,
            Err(e) => {
                warn!(
                    tenant = %id,
                    error = %e,
                    "could not read the tenant's plugin policy; using the global one"
                );
                None
            }
        };
        Self::lock_cache(&self.tenant_policies).insert(
            id.to_string(),
            CachedTenantPolicy {
                policy: policy.clone(),
                expires_at: now + TENANT_POLICY_TTL,
            },
        );
        policy
    }

    async fn load_tenant_policy(&self, id: &str) -> Result<Option<Arc<TenantPolicy>>> {
        let pool = &self.db.pool;
        let Some(tenant) = Tenant::by_id(pool, id).await? else {
            debug!(tenant = %id, "unknown tenant; using the global plugin policy");
            return Ok(None);
        };
        if !tenant.enabled {
            debug!(tenant = %id, "disabled tenant; using the global plugin policy");
            return Ok(None);
        }
        let overrides = tenant.plugin_overrides(pool).await?;
        let config = tenant.plugin_config(pool).await?;
        Ok(Some(Arc::new(TenantPolicy { overrides, config })))
    }

    /// Forget the cached plugin policy of one tenant, so the next event it
    /// sends reads the database. For the handlers that edit a tenant's
    /// overrides, configuration or enabled flag.
    pub fn invalidate_tenant_policy(&self, tenant_id: &str) {
        Self::lock_cache(&self.tenant_policies).remove(tenant_id);
    }

    /// Returns the set of plugin IDs that are effective for a given tenant.
    /// Applies per-tenant enable/disable overrides on top of global enabled state.
    pub fn effective_plugins_for_tenant(
        &self,
        overrides: &[TenantPluginOverride],
    ) -> HashSet<String> {
        Self::effective_plugins_in(&self.plugins(), overrides)
    }

    /// [`PluginRegistry::effective_plugins_for_tenant`] over one snapshot of
    /// the plugin map, so an event chain's view is consistent.
    fn effective_plugins_in(
        plugins: &PluginMap,
        overrides: &[TenantPluginOverride],
    ) -> HashSet<String> {
        let mut effective = HashSet::new();
        for (id, plugin) in plugins.iter() {
            let mut enabled = plugin.enabled;
            // Check for tenant-specific override
            for ov in overrides {
                if ov.plugin_namespace == plugin.namespace
                    && ov.plugin_name == plugin.name
                    && let Some(ov_enabled) = ov.enabled
                {
                    enabled = ov_enabled;
                }
            }
            if enabled {
                effective.insert(id.clone());
            }
        }
        effective
    }

    /// Resolve configuration for a plugin, merging tenant-specific config over global defaults.
    ///
    /// A tenant value is stored as the text the management API received. It
    /// is read as a JSON-encoded [`ActualInput`](crate::wasm::bindgen::exports::witmproxy::plugin::witm_plugin::ActualInput) when it is one (the form the
    /// global configuration is stored in), else typed as the plugin's
    /// manifest declares the input (the way `witm plugin configure` types a
    /// command-line value), else passed as a string for the plugin to parse.
    pub fn resolve_config(
        &self,
        plugin: &WitmPlugin,
        tenant_config: &[TenantPluginConfig],
    ) -> Vec<UserInput> {
        use crate::wasm::bindgen::exports::witmproxy::plugin::witm_plugin::ActualInput;

        let mut config = plugin.configuration.clone();
        for tc in tenant_config {
            if tc.plugin_namespace == plugin.namespace && tc.plugin_name == plugin.name {
                let declared = plugin.input_schema.iter().find(|s| s.name == tc.input_name);
                let value = match serde_json::from_str::<ActualInput>(&tc.input_value) {
                    Ok(v) => v,
                    Err(_) => match declared
                        .map(|s| crate::plugins::inputs::coerce_input(s, &tc.input_value))
                    {
                        Some(Ok(v)) => v,
                        Some(Err(e)) => {
                            warn!(
                                tenant = %tc.tenant_id,
                                plugin = %plugin.id(),
                                input = %tc.input_name,
                                "tenant configuration value is not the type the plugin declares ({e}); passing it as a string"
                            );
                            ActualInput::Str(tc.input_value.clone())
                        }
                        None => ActualInput::Str(tc.input_value.clone()),
                    },
                };

                if let Some(existing) = config.iter_mut().find(|c| c.name == tc.input_name) {
                    existing.value = value;
                } else {
                    config.push(UserInput {
                        name: tc.input_name.clone(),
                        value,
                    });
                }
            }
        }
        config
    }

    /// Handle a generic event, passing it through all registered plugins, and returning the final [Event] (whose inner contents implement [Event]) and [Store] (for resolving any resource handles on the host side)
    /// Validates that the final [Event] matches the expected output type for its event kind, returning an error if not
    ///
    /// For anonymous traffic: the globally enabled plugins, each created with
    /// its global configuration. Events with a tenant go through
    /// [`PluginRegistry::handle_event_for`].
    pub async fn handle_event(&self, event: Box<dyn Event>) -> Result<(WasmEvent, Store<Host>)> {
        self.handle_event_for(event, &TenantContext::anonymous())
            .await
    }

    /// [`PluginRegistry::handle_event`] for one tenant's traffic: the plugins
    /// its overrides leave effective run, each created with its configuration
    /// resolved over the global one ([`PluginRegistry::resolve_config`]). An
    /// anonymous, unknown or disabled tenant gets the global policy.
    #[tracing::instrument(
        skip(self, event, tenant),
        fields(event_kind = ?event.kind(), tenant = ?tenant.tenant_id)
    )]
    pub async fn handle_event_for(
        &self,
        event: Box<dyn Event>,
        tenant: &TenantContext,
    ) -> Result<(WasmEvent, Store<Host>)> {
        self.handle_event_from(event, tenant, None).await
    }

    /// [`PluginRegistry::handle_event_for`] for an event of a client's
    /// request, whose `origin` (its host and class) the proxy read from the
    /// request the client sent, before any plugin ran: every plugin's
    /// breaker is keyed and fed by it. `None` for events that belong to no
    /// request (timers), which share one key per tenant and plugin.
    pub async fn handle_event_from(
        &self,
        event: Box<dyn Event>,
        tenant: &TenantContext,
        origin: Option<&crate::plugins::breaker::RequestOrigin>,
    ) -> Result<(WasmEvent, Store<Host>)> {
        use crate::plugins::breaker::{
            Admission, BreakerKey, BreakerSettings, Outcome, RequestClass,
        };
        // One snapshot for the whole event: a consistent view of the plugin
        // set, with no lock held while guests execute. The tenant's policy
        // is read once alongside it, for the same reason.
        let plugins = self.plugins();
        let policy = self.tenant_policy(tenant).await;
        let effective = policy
            .as_ref()
            .map(|p| Self::effective_plugins_in(&plugins, &p.overrides));
        let any_plugins = !tenant.connect_errored.is_empty()
            || plugins
                .values()
                .any(|p| Self::runs_for(p, &*event, effective.as_ref(), self.mirror.as_deref()));
        if !any_plugins {
            debug!(
                "No plugins with matching capability and scope; skipping plugin processing for event of kind: {:?}",
                event.kind()
            );
            let mut store = self.new_store().context("make the event's store")?;
            let event_data = event
                .into_event_data(&mut store)
                .context("hand the event over")?;
            return Ok((event_data, store));
        }

        debug!(
            "Found plugins with matching capability and scope; processing event of kind: {:?} through plugin chain",
            event.kind()
        );

        let mut current_event = event;
        let mut store = self.new_store().context("make the event's store")?;
        let mut executed_plugins = HashSet::new();

        while let Some((plugin, verdict)) = Self::find_first_unexecuted_with(
            &plugins,
            &*current_event,
            &executed_plugins,
            effective.as_ref(),
            self.mirror.as_deref(),
            &tenant.connect_errored,
        ) {
            tracing::info!(
                plugin.id = %plugin.id(),
                plugin.namespace = %plugin.namespace,
                plugin.name = %plugin.name,
                plugin.version = %plugin.version,
                "Executing plugin"
            );

            let plugin_id = plugin.id();
            executed_plugins.insert(plugin_id.clone());
            let kind = current_event.kind();

            // Effective limits for THIS plugin: its overrides applied over the
            // global baseline. Resolved per event rather than cached so an
            // operator's change takes effect on the next request without a
            // restart.
            let plugin_limits = self.limits_for(&self.overrides_of(&plugin));

            // ------------------------------------------------------------
            // The breaker: admitted before anything else is decided
            // ------------------------------------------------------------
            //
            // `began` and every later reading come from one clock. Covered
            // traffic gets the outcome the plugin's failures there have been
            // having, without the plugin: skipped under fail-open (the event
            // untouched), the fixed 502 under fail-closed (never a skip).
            let began = Instant::now();
            // Headerless requests count unless `--plugin-breaker-count
            // same-origin-only`; what counts may also probe.
            let class = match origin.map_or(RequestClass::Countable, |o| o.class) {
                c if c.counts(self.breaker_counts_headerless) => RequestClass::Countable,
                _ => RequestClass::NotCountable,
            };
            let breaker = plugin_limits.breaker_on().then(|| {
                (
                    BreakerKey {
                        tenant: tenant.tenant_id.clone(),
                        client: if tenant.tenant_id.is_none() {
                            tenant.peer
                        } else {
                            None
                        },
                        plugin: plugin_id.clone(),
                        host: origin.and_then(|o| o.host.clone()),
                    },
                    BreakerSettings {
                        failures: plugin_limits.breaker_failures,
                        window: Duration::from_secs(plugin_limits.breaker_window_secs),
                        cooldown: plugin_limits.breaker_cooldown,
                        policy: plugin_limits.recovery,
                    },
                )
            });
            let mut probe = None;
            if let Some((key, _)) = &breaker {
                match self.breakers.admit(key, class, began) {
                    Admission::Run => {}
                    Admission::Probe(guard) => probe = Some(guard),
                    Admission::Covered if plugin_limits.recovery == RecoveryPolicy::FailOpen => {
                        continue;
                    }
                    Admission::Covered => {
                        anyhow::bail!(
                            "plugin {plugin_id}'s breaker is open for this host: refused \
                             without running it"
                        );
                    }
                }
            }
            // What a failure says against the plugin. Under fail-closed every
            // failure of the plugin's own counts (a scope error and a failure
            // to start included); under fail-open only one that was
            // recovered, since an unrecoverable one refused the request and
            // counting it would let padding buy skipping. Never a failure
            // that was the upstream's, nor one on a request another site may
            // have caused.
            let evidence = |report: &RunReport| -> Option<Outcome> {
                if !report.failed {
                    return Some(Outcome::Success);
                }
                let counts = class == RequestClass::Countable
                    && !report.upstream
                    && (plugin_limits.recovery == RecoveryPolicy::FailClosed || report.recovered);
                Some(if counts {
                    Outcome::CountedFailure { began }
                } else {
                    Outcome::UncountedFailure
                })
            };
            let mut feed = |report: RunReport| {
                if let (Some((key, settings)), Some(outcome)) = (&breaker, evidence(&report)) {
                    let now = Instant::now();
                    match probe.take() {
                        Some(guard) => guard.finish(settings, outcome, now),
                        None => self.breakers.record(key, settings, outcome, now),
                    }
                }
            };
            // A failure before the plugin ran: not recovered (nothing was
            // handed to it), its own.
            let failed_before = RunReport::default();

            // A scope that could not be evaluated for this event is the
            // plugin's failure, under its policy: the plugin is not run.
            if let ScopeVerdict::Error(why) = verdict {
                feed(failed_before);
                if plugin_limits.recovery == RecoveryPolicy::FailOpen {
                    warn!(
                        target: "plugins",
                        plugin_id = %plugin_id,
                        event_kind = kind.to_string(),
                        error = %why,
                        "Plugin's scope could not be evaluated; it fails open, so the \
                         event goes on without it"
                    );
                    continue;
                }
                warn!(
                    target: "plugins",
                    plugin_id = %plugin_id,
                    event_kind = kind.to_string(),
                    error = %why,
                    "Plugin's scope could not be evaluated; failing closed"
                );
                anyhow::bail!(
                    "plugin {plugin_id}'s scope could not be evaluated for a {kind} event: {why}"
                );
            }

            // Resolve+cache the component's imports once (InstancePre), then pay
            // only the cheap per-event instantiation on this and future events.
            //
            // A plugin that cannot be started has failed, under its policy
            // like any other failure: it used to be skipped under either, so
            // a fail-closed plugin whose memory limit was set too low was
            // silently absent and its traffic went through unfiltered (the
            // critique's finding 2). Nothing was handed to it, so under
            // fail-open the event goes on as it is.
            let instantiated = match &plugin.component {
                Some(component) => match self.instance_pre_for(&plugin_id, component) {
                    Ok(pre) => {
                        self.runtime
                            .instantiate_from_pre(
                                &pre,
                                &plugin_limits,
                                self.breaches_for(&plugin_id),
                            )
                            .await
                    }
                    Err(e) => Err(e),
                },
                None => Err(anyhow::anyhow!("the plugin's component is missing")),
            };
            if instantiated.is_err() {
                feed(failed_before);
            }
            let (plugin_instance, component_store) = match instantiated {
                Ok(pi) => pi,
                Err(e) if plugin_limits.recovery == RecoveryPolicy::FailOpen => {
                    warn!(
                        target: "plugins",
                        plugin_id = %plugin.id(),
                        event_kind = kind.to_string(),
                        error = %e,
                        "Plugin could not be started; it fails open, so the event \
                         goes on without it"
                    );
                    continue;
                }
                Err(e) => {
                    warn!(
                        target: "plugins",
                        plugin_id = %plugin.id(),
                        event_kind = kind.to_string(),
                        error = %e,
                        "Plugin could not be started; failing closed"
                    );
                    return Err(e.context(format!(
                        "plugin {plugin_id} could not be started for a {kind} event"
                    )));
                }
            };

            store = component_store;
            // Under fail-open, install a bounded tee on the event's body so it
            // can be rebuilt if this plugin fails. Nothing is copied until the
            // guest actually reads, so a plugin that only inspects headers
            // pays nothing.
            //
            // A request's or response's body is watched under either policy
            // (host review m85, R2): the upstream's error, and whether the
            // guest waits on it, are then known for those events as for
            // content, whose own producer reports both.
            let watch = matches!(kind, EventKind::Request | EventKind::Response).then(|| {
                crate::events::recovery::BodyWatch {
                    progress: store.data().witmproxy_ctx.progress.clone(),
                    failed: Default::default(),
                }
            });
            let upstream_slot = current_event
                .upstream_failure_slot()
                .or_else(|| watch.as_ref().map(|w| Arc::clone(&w.failed)));
            let (event_data, shadow) = if plugin_limits.recovery == RecoveryPolicy::FailOpen {
                current_event
                    .into_event_data_recoverable(
                        &mut store,
                        crate::events::recovery::RecordingTerms {
                            per_event: plugin_limits.max_event_recovery_buffer_bytes,
                            budget: Arc::clone(&self.recording_budget),
                            breaches: self.breaches_for(&plugin_id),
                            tenant: tenant.tenant_id.clone(),
                            watch,
                        },
                    )
                    .context("hand the event over with a recording")?
            } else {
                (
                    match watch {
                        Some(watch) => current_event
                            .into_event_data_watched(&mut store, watch)
                            .context("hand the event over, watched")?,
                        None => current_event
                            .into_event_data(&mut store)
                            .context("hand the event over")?,
                    },
                    None,
                )
            };

            // Build the capability provider, handing the plugin its PERSISTENT
            // local-storage client so writes survive across events.
            let subject = plugin.subject();
            let storage = self.local_storage_for(&subject);
            // Refresh the persistent client's quotas from this plugin's
            // currently-effective limits, so a configuration change applies on
            // the next event without discarding stored data.
            storage.update_limits(&plugin_limits);
            let served = self.served_for(&subject);
            let provider = CapabilityProvider::build(crate::wasm::ProviderOf {
                capabilities: &plugin.capabilities,
                local_storage: Some(storage),
                limits: &plugin_limits,
                breaches: self.breaches_for(&plugin_id),
                grants: &self.grants,
                plugin_id: plugin_id.as_str(),
                mirror: self.mirror.as_deref().map(|m| (m, subject.as_str())),
                served: served.as_ref(),
            });
            let cap_resource = store
                .data_mut()
                .table
                .push(provider)
                .context("hand the plugin its capabilities")?;
            // The tenant's values over the global ones; the global ones alone
            // for anonymous traffic.
            let config = match &policy {
                Some(policy) => self.resolve_config(&plugin, &policy.config),
                None => plugin.configuration.clone(),
            };

            #[cfg(test)]
            {
                *Self::lock_cache(&self.runs)
                    .entry(plugin_id.clone())
                    .or_default() += 1;
            }
            let mut report = RunReport::default();
            let ran = self
                .run_plugin_in_store(
                    &plugin_id,
                    plugin_instance,
                    store,
                    event_data,
                    cap_resource,
                    config,
                    kind,
                    &plugin_limits,
                    shadow,
                    upstream_slot,
                    &mut report,
                )
                .await;
            feed(report);
            let (step, next_store) = ran.context("run the plugin")?;
            store = next_store;
            match step {
                GuestStep::Next(event) => current_event = event,
                GuestStep::Terminate => {
                    // The plugin asked for handling to stop. For a timer that
                    // is a normal side-effect-only run, so hand back a fresh
                    // timer event; for anything else the event does not
                    // proceed, and the caller surfaces that as a failure.
                    if kind == EventKind::Timer {
                        let timer_event = crate::events::timer::TimerEvent::now();
                        let event_data = Box::new(timer_event)
                            .into_event_data(&mut store)
                            .context("hand a fresh timer event back")?;
                        return Ok((event_data, store));
                    }
                    anyhow::bail!("plugin {plugin_id} terminated handling of a {kind} event");
                }
            }
        }

        let kind = current_event.kind();
        let event_data = current_event
            .into_event_data(&mut store)
            .context("hand the final event back")?;
        kind.validate_output(&event_data)
            .context("check the final event")?;
        Ok((event_data, store))
    }
}

/// A plugin's stored overrides (`plugins.limits`), or `None` when no such
/// plugin is installed. A malformed value reads as "inherit everything", as
/// at load ([`WitmPlugin::from_db_row`]).
pub async fn stored_overrides(
    db: &Db,
    namespace: &str,
    name: &str,
) -> Result<Option<LimitOverrides>> {
    let row = sqlx::query("SELECT limits FROM plugins WHERE namespace = ? AND name = ?")
        .bind(namespace)
        .bind(name)
        .fetch_optional(&db.pool)
        .await
        .context("read the plugin's limits")?;
    let Some(row) = row else {
        return Ok(None);
    };
    let json: String = sqlx::Row::try_get(&row, "limits").context("read the limits column")?;
    Ok(Some(parse_stored_overrides(
        &format!("{namespace}/{name}"),
        &json,
    )))
}

/// A stored `limits` value, read: see [`LimitOverrides::from_stored`].
fn parse_stored_overrides(plugin_id: &str, json: &str) -> LimitOverrides {
    LimitOverrides::from_stored(plugin_id, json)
}

/// What [`change_stored_recovery`] did.
#[allow(
    clippy::large_enum_variant,
    reason = "returned once per operator command; a box would buy nothing"
)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StoredChange {
    /// No such plugin is installed.
    NoSuchPlugin,
    /// Written: the overrides now stored.
    Written(LimitOverrides),
    /// The stored row does not parse, and the change was not written over
    /// it: what it says, and how to clear it.
    Malformed(String),
}

/// Apply `change` to a plugin's stored overrides and write them back; the
/// direct-database path `witm plugin recovery` takes when no proxy runs,
/// and the write under [`PluginRegistry::set_plugin_recovery`]. Returns the
/// overrides written, or `None` when no such plugin is installed.
///
/// One `UPDATE` with the read inside it would be atomic; this reads then
/// writes, so two changes racing on one plugin may lose one. Both come from
/// the operator, through the admin API or by hand.
pub async fn change_stored_recovery(
    db: &Db,
    namespace: &str,
    name: &str,
    change: &crate::plugins::limits::RecoveryChange,
    clear: bool,
) -> Result<StoredChange> {
    let row = sqlx::query("SELECT limits FROM plugins WHERE namespace = ? AND name = ?")
        .bind(namespace)
        .bind(name)
        .fetch_optional(&db.pool)
        .await
        .context("read the plugin's limits")?;
    let Some(row) = row else {
        return Ok(StoredChange::NoSuchPlugin);
    };
    let json: String = sqlx::Row::try_get(&row, "limits").context("read the limits column")?;
    // A row that does not parse is not written over: the change would keep
    // only its own fields and silently wipe whatever the row meant to say
    // (critique 5). `clear` replaces it, saying so.
    let mut overrides = match serde_json::from_str::<LimitOverrides>(&json) {
        Ok(stored) if !clear => stored,
        Ok(_) => LimitOverrides::default(),
        Err(_) if clear => LimitOverrides::default(),
        Err(e) => {
            return Ok(StoredChange::Malformed(format!(
                "the stored limits of {namespace}/{name} do not parse ({e}); nothing was \
                 written. To replace them (every override, not only the recovery \
                 settings) with this change alone: `witm plugin recovery \
                 {namespace}/{name} --clear-limits ...` (the API: \"clear_limits\": true)"
            )));
        }
    };
    change.apply(&mut overrides);
    let json = serde_json::to_string(&overrides).context("serialise the overrides")?;
    sqlx::query("UPDATE plugins SET limits = ? WHERE namespace = ? AND name = ?")
        .bind(json)
        .bind(namespace)
        .bind(name)
        .execute(&db.pool)
        .await
        .context("write the plugin's limits")?;
    Ok(StoredChange::Written(overrides))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Critique 8: a report nobody filled in is a failure, never a success
    /// that would close a half-open breaker.
    #[test]
    fn an_unfilled_run_report_is_a_failure() {
        let report = RunReport::default();
        assert!(report.failed && !report.recovered && !report.upstream);
    }
    use crate::test_utils::{create_plugin_registry, test_component_path};
    use crate::wasm::bindgen::ezco::ezcap::types::Scope;
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::{CapabilityKind, EventKind};
    use crate::{
        plugins::{WitmPlugin, capabilities::Capability},
        wasm::bindgen::witmproxy::plugin::capabilities::Capability as WitCapability,
    };
    use bytes::Bytes;
    use http_body_util::Full;
    use hyper::{Method, Request};

    /// Create a test plugin with the specific CEL expression for filtering
    async fn register_test_plugin_with_cel_filter(
        registry: &PluginRegistry,
        cel_expression: &str,
    ) -> Result<(), anyhow::Error> {
        let wasm_path = test_component_path()?;
        let component_bytes = std::fs::read(&wasm_path)?;

        // Compile the component from bytes using the registry's runtime engine
        let component = Some(wasmtime::component::Component::from_binary(
            &registry.runtime.engine,
            &component_bytes,
        )?);

        let capabilities = vec![
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Connect),
                    scope: Scope {
                        when: cel_expression.into(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Request),
                    scope: Scope {
                        when: cel_expression.into(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Response),
                    scope: Scope {
                        when: cel_expression.into(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
        ];

        let plugin = WitmPlugin {
            limits: Default::default(),
            name: "test_plugin_with_filter".into(),
            component_bytes,
            namespace: "test".into(),
            version: "0.0.0".into(),
            author: "author".into(),
            description: "description".into(),
            license: "mit".into(),
            enabled: true,
            url: "https://example.com".into(),
            publickey: vec![],
            capabilities,
            configuration: vec![],
            input_schema: vec![],
            metadata: std::collections::HashMap::new(),
            component,
        }
        .compile_capability_scope_expressions(registry.env, &registry.grants)?;
        registry.register_plugin(plugin).await
    }

    #[tokio::test]
    async fn test_find_first_unexecuted_plugin_with_cel_filter() -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;

        // Register a plugin with the specific CEL expression
        let cel_expression = "request.host() != 'donotprocess.com' && !('skipthis' in request.headers() && 'true' in request.headers()['skipthis'])";
        register_test_plugin_with_cel_filter(&registry, cel_expression).await?;

        let executed_plugins = HashSet::new();

        // Test case 1: Request to normal host without skipthis header - should match
        let req = Request::builder()
            .method(Method::GET)
            .uri("https://example.com/test")
            .header("host", "example.com")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_some(),
            "Request to example.com should return one plugin"
        );

        // Test case 2: Request to normal host with skipthis header set to 'false' - should match
        let req = Request::builder()
            .method(Method::GET)
            .uri("https://example.com/test")
            .header("host", "example.com")
            .header("skipthis", "false")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_some(),
            "Request to example.com with skipthis=false should return one plugin"
        );

        // Test case 3: Request to normal host with skipthis header set to 'true' - should not match
        let req = Request::builder()
            .method(Method::GET)
            .uri("https://example.com/test")
            .header("host", "example.com")
            .header("skipthis", "true")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_none(),
            "Request to example.com with skipthis=true should not match"
        );

        // Test case 4: Request to 'donotprocess.com' without skipthis header - should not match
        let req = Request::builder()
            .method(Method::GET)
            .uri("https://donotprocess.com/test")
            .header("host", "donotprocess.com")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_none(),
            "Request to donotprocess.com should not match"
        );

        // Test case 5: Request to 'donotprocess.com' with skipthis header set to 'false' - should not match
        let req = Request::builder()
            .method(Method::GET)
            .uri("https://donotprocess.com/test")
            .header("host", "donotprocess.com")
            .header("skipthis", "false")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_none(),
            "Request to donotprocess.com with skipthis=false should not match"
        );

        // Test case 6: Request to 'donotprocess.com' with skipthis header set to 'true' - should NOT match
        let req = Request::builder()
            .method(Method::GET)
            .uri("https://donotprocess.com/test")
            .header("host", "donotprocess.com")
            .header("skipthis", "true")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_none(),
            "Request to donotprocess.com with skipthis=true should not match"
        );
        Ok(())
    }

    #[tokio::test]
    async fn test_find_first_unexecuted_plugin_no_plugins() -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;

        let req = Request::builder()
            .method(Method::GET)
            .uri("https://example.com/test")
            .header("host", "example.com")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let executed_plugins = HashSet::new();
        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_none(),
            "Should return no plugins when none are registered"
        );
        Ok(())
    }

    #[tokio::test]
    async fn test_find_first_unexecuted_plugin_no_request_capability() -> Result<(), anyhow::Error>
    {
        let (registry, _temp_dir) = create_plugin_registry().await?;

        // Register a plugin without Request capability
        let wasm_path = test_component_path()?;
        let component_bytes = std::fs::read(&wasm_path)?;

        let component = Some(
            wasmtime::component::Component::from_binary(&registry.runtime.engine, &component_bytes)
                .unwrap(),
        );

        let capabilities = vec![
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Connect),
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Response),
                    scope: Scope {
                        when: "true".to_string(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
        ];

        let plugin = WitmPlugin {
            limits: Default::default(),
            name: "response_only_plugin".into(),
            component_bytes,
            namespace: "test".into(),
            version: "0.0.0".into(),
            author: "author".into(),
            description: "description".into(),
            license: "mit".into(),
            enabled: true,
            url: "https://example.com".into(),
            publickey: vec![],
            capabilities,
            configuration: vec![],
            input_schema: vec![],
            metadata: std::collections::HashMap::new(),
            component,
        };
        registry.register_plugin(plugin).await?;

        let req = Request::builder()
            .method(Method::GET)
            .uri("https://example.com/test")
            .header("host", "example.com")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
        let executed_plugins = HashSet::new();

        let event: Box<dyn Event> = Box::new(wasi_req);
        let matching_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        assert!(
            matching_plugin.is_none(),
            "Should return no plugins when plugin doesn't have Request capability"
        );
        Ok(())
    }

    #[tokio::test]
    async fn test_find_first_unexecuted_plugin_excludes_executed_plugins()
    -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;

        // Register first plugin that matches all requests
        let cel_expression1 = "true";
        register_test_plugin_with_cel_filter(&registry, cel_expression1).await?;

        // Create another plugin with a different name to test multiple plugins
        let wasm_path = test_component_path()?;
        let component_bytes = std::fs::read(&wasm_path)?;

        let component = Some(
            wasmtime::component::Component::from_binary(&registry.runtime.engine, &component_bytes)
                .unwrap(),
        );
        let capabilities = vec![
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Connect),
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Request),
                    scope: Scope {
                        when: "true".to_string(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
            Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Response),
                    scope: Scope {
                        when: "true".to_string(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            },
        ];

        let plugin2 = WitmPlugin {
            limits: Default::default(),
            name: "second_test_plugin".into(),
            component_bytes,
            namespace: "test".into(),
            version: "0.0.0".into(),
            author: "author".into(),
            description: "description".into(),
            license: "mit".into(),
            enabled: true,
            url: "https://example.com".into(),
            publickey: vec![],
            capabilities,
            configuration: vec![],
            input_schema: vec![],
            metadata: std::collections::HashMap::new(),
            component,
        }
        .compile_capability_scope_expressions(registry.env, &registry.grants)?;
        registry.register_plugin(plugin2).await?;

        // Test with a request that should match both plugins initially
        let req = Request::builder()
            .method(Method::GET)
            .uri("https://example.com/test")
            .header("host", "example.com")
            .body(Full::new(Bytes::from("test body")))
            .unwrap();
        let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);

        let mut executed_plugins = HashSet::new();

        // First call should return a plugin
        let event: Box<dyn Event> = Box::new(wasi_req);
        let first_plugin = registry
            .find_first_unexecuted_plugin(&*event, &executed_plugins)
            .expect("Should find a plugin when none are executed");

        // Add the first plugin to executed set
        executed_plugins.insert(first_plugin.id());

        // Second call should return a different plugin (if there are multiple)
        let second_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
        if let Some(second_plugin) = second_plugin {
            assert_ne!(
                first_plugin.id(),
                second_plugin.id(),
                "Should return a different plugin"
            );

            // Add the second plugin to executed set
            executed_plugins.insert(second_plugin.id());

            // Third call should return None since all plugins are executed
            let third_plugin = registry.find_first_unexecuted_plugin(&*event, &executed_plugins);
            assert!(
                third_plugin.is_none(),
                "Should return None when all plugins have been executed"
            );
        }
        Ok(())
    }

    #[tokio::test]
    async fn test_remove_plugin_with_namespace() -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;

        // Register a plugin
        let cel_expression = "true";
        register_test_plugin_with_cel_filter(&registry, cel_expression).await?;

        // Verify plugin is registered
        assert_eq!(registry.plugins().len(), 1);
        assert!(
            registry
                .plugins()
                .contains_key("test/test_plugin_with_filter")
        );

        // Remove plugin with specific namespace
        let removed = registry
            .remove_plugin("test_plugin_with_filter", Some("test"))
            .await?;

        // Verify plugin was removed
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0], "test/test_plugin_with_filter");
        assert_eq!(registry.plugins().len(), 0);
        Ok(())
    }

    #[tokio::test]
    async fn test_remove_plugin_without_namespace() -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;

        // Register multiple plugins with same name but different namespaces
        let wasm_path = test_component_path()?;
        let component_bytes = std::fs::read(&wasm_path)?;

        for (namespace, name) in [("ns1", "common_plugin"), ("ns2", "common_plugin")] {
            let component = Some(
                wasmtime::component::Component::from_binary(
                    &registry.runtime.engine,
                    &component_bytes,
                )
                .unwrap(),
            );

            let capabilities = vec![
                Capability {
                    granted: true,
                    inner: WitCapability {
                        kind: CapabilityKind::HandleEvent(EventKind::Connect),
                        scope: Scope {
                            when: "true".into(),
                            allow: "true".into(),
                        },
                    },
                    when: None,
                    token: None,
                },
                Capability {
                    granted: true,
                    inner: WitCapability {
                        kind: CapabilityKind::HandleEvent(EventKind::Request),
                        scope: Scope {
                            when: "true".into(),
                            allow: "true".into(),
                        },
                    },
                    when: None,
                    token: None,
                },
            ];

            let plugin = WitmPlugin {
                limits: Default::default(),
                name: name.to_string(),
                component_bytes: component_bytes.clone(),
                namespace: namespace.to_string(),
                version: "0.0.0".into(),
                author: "author".into(),
                description: "description".into(),
                license: "mit".into(),
                enabled: true,
                url: "https://example.com".into(),
                publickey: vec![],
                capabilities,
                configuration: vec![],
                input_schema: vec![],
                metadata: std::collections::HashMap::new(),
                component,
            };
            registry.register_plugin(plugin).await?;
        }

        // Verify both plugins are registered
        assert_eq!(registry.plugins().len(), 2);
        assert!(registry.plugins().contains_key("ns1/common_plugin"));
        assert!(registry.plugins().contains_key("ns2/common_plugin"));

        // Remove all plugins with name "common_plugin" regardless of namespace
        let removed = registry.remove_plugin("common_plugin", None).await?;

        // Verify both plugins were removed
        assert_eq!(removed.len(), 2);
        assert!(removed.contains(&"ns1/common_plugin".to_string()));
        assert!(removed.contains(&"ns2/common_plugin".to_string()));
        assert_eq!(registry.plugins().len(), 0);
        Ok(())
    }

    /// A plugin with two provider capabilities (logger, local storage) and
    /// the request event, as parsed: its scopes not yet compiled, so no
    /// grants issued.
    fn plugin_with_provider_caps(
        registry: &PluginRegistry,
        namespace: &str,
        name: &str,
    ) -> Result<WitmPlugin, anyhow::Error> {
        let component_bytes = std::fs::read(test_component_path()?)?;
        let component = Some(wasmtime::component::Component::from_binary(
            &registry.runtime.engine,
            &component_bytes,
        )?);
        let cap = |kind| Capability {
            granted: true,
            inner: WitCapability {
                kind,
                scope: Scope {
                    when: "true".into(),
                    allow: "true".into(),
                },
            },
            when: None,
            token: None,
        };
        let plugin = WitmPlugin {
            limits: Default::default(),
            name: name.into(),
            component_bytes,
            namespace: namespace.into(),
            version: "0.0.0".into(),
            author: "author".into(),
            description: "description".into(),
            license: "mit".into(),
            enabled: true,
            url: "https://example.com".into(),
            publickey: vec![],
            capabilities: vec![
                cap(CapabilityKind::Logger),
                cap(CapabilityKind::LocalStorage),
                cap(CapabilityKind::HandleEvent(EventKind::Request)),
            ],
            configuration: vec![],
            input_schema: vec![],
            metadata: std::collections::HashMap::new(),
            component,
        };
        Ok(plugin)
    }

    /// Register it the way a test does: scopes compiled, so grants are
    /// issued for the provider capabilities.
    async fn register_plugin_with_provider_caps(
        registry: &PluginRegistry,
        namespace: &str,
        name: &str,
    ) -> Result<(), anyhow::Error> {
        let plugin = plugin_with_provider_caps(registry, namespace, name)?;
        registry.register_plugin_for_test(plugin).await
    }

    /// The tokens the registered plugin `id` holds.
    fn tokens_of(registry: &PluginRegistry, id: &str) -> Vec<String> {
        registry.plugins()[id]
            .capabilities
            .iter()
            .filter_map(|c| c.token.clone())
            .collect()
    }

    /// Whether the store still lists `token` and admits a call on it.
    fn live(registry: &PluginRegistry, token: &str) -> bool {
        let mut store = crate::plugins::grants::lock(&registry.grants);
        let listed = store.active_grants().iter().any(|g| g.id == token);
        let admitted = store
            .admit(token, ezcap::Call::new("info").arg("message", "x"))
            .is_ok();
        assert_eq!(
            listed, admitted,
            "listing and admission disagree on {token}"
        );
        listed
    }

    /// Second host review, 8. As found, a start trusted the component in
    /// witmproxy's database without verifying its signature again: one
    /// swapped there (by anything that can write the database) ran as the
    /// plugin, under its grants. Now `from_db_row` verifies it as an
    /// install does, and a component that fails is not loaded.
    #[tokio::test]
    async fn a_stored_component_is_verified_again_at_load() -> Result<(), anyhow::Error> {
        let (registry, _dir) = create_plugin_registry().await?;
        let signed = test_component_path()?;
        let plugin = registry
            .plugin_from_component(std::fs::read(&signed)?)
            .await?;
        registry.register_plugin(plugin).await?;
        // The same component without its signature, in its place.
        let unsigned = signed.replace(".signed.wasm", ".wasm");
        sqlx::query("UPDATE plugins SET component = ?")
            .bind(std::fs::read(&unsigned)?)
            .execute(&registry.db.pool)
            .await?;
        let again = PluginRegistry::new(registry.db.clone(), Runtime::try_default()?)?;
        again.load_plugins().await?;
        assert!(again.plugins().is_empty(), "not loaded");
        Ok(())
    }

    #[tokio::test]
    async fn removing_or_replacing_a_plugin_revokes_its_grants() -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;
        let id = "test/with_grants";

        register_plugin_with_provider_caps(&registry, "test", "with_grants").await?;
        let first = tokens_of(&registry, id);
        assert_eq!(first.len(), 2, "one grant per provider capability");
        assert!(first.iter().all(|t| live(&registry, t)));

        // Re-registering (an upgrade, a reload) replaces the plugin: the old
        // plugin's grants are revoked and the new plugin's are live.
        register_plugin_with_provider_caps(&registry, "test", "with_grants").await?;
        let second = tokens_of(&registry, id);
        assert_eq!(second.len(), 2);
        assert!(first.iter().all(|t| !second.contains(t)), "fresh tokens");
        assert!(
            first.iter().all(|t| !live(&registry, t)),
            "old tokens revoked"
        );
        assert!(second.iter().all(|t| live(&registry, t)), "new tokens live");

        // Removing it revokes what it held; nothing of the plugin's is left.
        let removed = registry.remove_plugin("with_grants", Some("test")).await?;
        assert_eq!(removed, vec![id.to_string()]);
        assert!(second.iter().all(|t| !live(&registry, t)));
        let store = crate::plugins::grants::lock(&registry.grants);
        assert!(
            store.active_grants().iter().all(|g| g.holder != id),
            "{:?}",
            store.active_grants()
        );
        Ok(())
    }

    /// A plugin that fails to install (consent refused after its scopes were
    /// compiled) is discarded, and its grants with it.
    #[tokio::test]
    async fn a_discarded_plugin_holds_no_grants() -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;
        // The state `plugin_from_component` hands back: parsed, scopes
        // compiled, grants issued, not yet registered.
        let plugin = plugin_with_provider_caps(&registry, "test", "refused")?
            .compile_capability_scope_expressions(registry.env, &registry.grants)?;
        let tokens: Vec<String> = plugin
            .capabilities
            .iter()
            .filter_map(|c| c.token.clone())
            .collect();
        assert_eq!(tokens.len(), 2);
        assert!(tokens.iter().all(|t| live(&registry, t)));
        registry.discard_plugin(plugin).await;
        assert!(tokens.iter().all(|t| !live(&registry, t)));
        Ok(())
    }

    #[tokio::test]
    async fn test_remove_nonexistent_plugin() -> Result<(), anyhow::Error> {
        let (registry, _temp_dir) = create_plugin_registry().await?;

        // Try to remove a plugin that doesn't exist
        let removed = registry
            .remove_plugin("nonexistent_plugin", Some("test"))
            .await?;

        // Verify nothing was removed
        assert_eq!(removed.len(), 0);
        assert_eq!(registry.plugins().len(), 0);
        Ok(())
    }

    /// `set_plugin_configuration` types each value as the plugin declares
    /// the input, persists it, and swaps a plugin carrying it into the map;
    /// an input the plugin does not declare, or a value its type does not
    /// admit, refuses the change and writes nothing.
    #[tokio::test]
    async fn set_plugin_configuration_types_persists_and_swaps() -> Result<(), anyhow::Error> {
        use crate::wasm::bindgen::exports::witmproxy::plugin::witm_plugin::{
            ActualInput, InputSchema, InputType,
        };

        let (registry, _temp_dir) = create_plugin_registry().await?;
        let component_bytes = std::fs::read(test_component_path()?)?;
        let component = Some(wasmtime::component::Component::from_binary(
            &registry.runtime.engine,
            &component_bytes,
        )?);
        let input = |name: &str, input_type: InputType| InputSchema {
            name: name.into(),
            input_type,
            optional: false,
            default: None,
            description: None,
        };
        // The identity is the component's own: a configuration change reloads
        // the plugin from its component, as an enable toggle does.
        let plugin = WitmPlugin {
            limits: Default::default(),
            name: "wasm-test-component".into(),
            component_bytes,
            namespace: "ezco".into(),
            version: "0.0.0".into(),
            author: "author".into(),
            description: "description".into(),
            license: "mit".into(),
            enabled: true,
            url: "https://example.com".into(),
            publickey: vec![],
            // One capability: the bulk insert of none is refused by sqlx.
            capabilities: vec![Capability {
                granted: true,
                inner: WitCapability {
                    kind: CapabilityKind::HandleEvent(EventKind::Connect),
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
                when: None,
                token: None,
            }],
            configuration: vec![],
            input_schema: vec![
                input("rules", InputType::Secret),
                input("limit", InputType::Number),
            ],
            metadata: std::collections::HashMap::new(),
            component,
        };
        registry.register_plugin_for_test(plugin).await?;

        let set = |values: Vec<(&str, &str)>| {
            let values: Vec<(String, String)> = values
                .into_iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect();
            let registry = &registry;
            async move {
                registry
                    .set_plugin_configuration("ezco", "wasm-test-component", &values)
                    .await
            }
        };
        assert_eq!(
            set(vec![("rules", "[]"), ("limit", "3")]).await?,
            Configured::Updated
        );
        let plugin = registry
            .plugins()
            .get("ezco/wasm-test-component")
            .cloned()
            .expect("still registered");
        let value = |name: &str| {
            plugin
                .configuration
                .iter()
                .find(|c| c.name == name)
                .map(|c| c.value.clone())
        };
        assert!(
            matches!(value("rules"), Some(ActualInput::Secret(ref s)) if s == "[]"),
            "configuration after the set: {:?}",
            plugin.configuration
        );
        assert!(
            matches!(value("limit"), Some(ActualInput::Number(n)) if (n - 3.0).abs() < f64::EPSILON)
        );
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT input_name FROM plugin_configuration WHERE namespace = 'ezco' AND name = 'wasm-test-component' ORDER BY input_name",
        )
        .fetch_all(&registry.db.pool)
        .await?;
        assert_eq!(rows, [("limit".to_string(),), ("rules".to_string(),)]);

        // Refused, and the stored values untouched. (The reloaded plugin's
        // declared inputs are its component's, which declares none, so the
        // second is refused as undeclared rather than mistyped.)
        assert!(matches!(
            set(vec![("nope", "1")]).await?,
            Configured::Refused(_)
        ));
        assert!(matches!(
            set(vec![("limit", "many")]).await?,
            Configured::Refused(_)
        ));
        let plugin = registry
            .plugins()
            .get("ezco/wasm-test-component")
            .cloned()
            .unwrap();
        assert!(matches!(
            plugin.configuration.iter().find(|c| c.name == "limit").map(|c| &c.value),
            Some(ActualInput::Number(n)) if (*n - 3.0).abs() < f64::EPSILON
        ));
        assert_eq!(
            registry
                .set_plugin_configuration("ezco", "missing", &[])
                .await?,
            Configured::NoSuchPlugin
        );
        Ok(())
    }

    /// Review of provided, item 1: a removal that lands between
    /// `installed_storage` finding the plugin and taking its storage must
    /// not leave a storage behind for the removed subject (a reinstall
    /// would start with what a caller wrote meanwhile). The removal is
    /// forced into that gap, on another thread.
    #[tokio::test]
    async fn a_removal_racing_a_served_storage_call_leaves_no_storage_behind() {
        let (registry, _dir) = create_plugin_registry().await.expect("registry");
        let registry = Arc::new(registry);
        let bytes = std::fs::read(test_component_path().expect("built")).expect("read");
        let mut plugin = registry
            .plugin_from_component(bytes)
            .await
            .expect("a plugin");
        registry
            .consent_for(&mut plugin)
            .await
            .expect("granted as proposed");
        let (id, subject) = (plugin.id(), plugin.subject());
        registry.register_plugin(plugin).await.expect("registered");
        let removal: Arc<Mutex<Option<std::thread::JoinHandle<()>>>> = Arc::default();
        *registry.storage_race.lock().expect("test lock") = Some(Box::new({
            let (registry, removal) = (Arc::clone(&registry), Arc::clone(&removal));
            let (id, subject) = (id.clone(), subject.clone());
            move || {
                let (registry, id, subject) = (Arc::clone(&registry), id.clone(), subject.clone());
                // The in-memory half of `remove_plugin`, in its order.
                *removal.lock().expect("test lock") = Some(std::thread::spawn(move || {
                    registry.replace_plugin(&id, None);
                    registry.clear_storage(&subject);
                }));
                // Long enough for the removal to finish unless it waits.
                std::thread::sleep(Duration::from_millis(200));
            }
        }));
        let storage = registry.installed_storage(&subject);
        if let Some(thread) = removal.lock().expect("test lock").take() {
            thread.join().expect("the removal");
        }
        drop(storage);
        *registry.storage_race.lock().expect("test lock") = None;
        assert!(registry.plugins().get(&id).is_none(), "removed");
        assert!(
            !PluginRegistry::lock_cache(&registry.local_storage).contains_key(&subject),
            "the removed subject's storage is gone"
        );
    }
}
