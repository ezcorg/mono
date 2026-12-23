// SPDX-License-Identifier: AGPL-3.0-only
//! The component store (Tier 3 of authoring, §14 of the RFC): capability
//! components a user brings, validated and kept by hash. Code is fetched and
//! stored freely; authority is granted separately, when a component is
//! linked to a provider.
//!
//! Bytes live on disk beside the daemon's database (`components/<hash>.wasm`);
//! their metadata in the generic state table under the `components` owner.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{bail, Context as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use wit_bindgen_wrpc::bytes::Bytes;

use crate::broker::GrantKind as _;
use crate::store::Store;
use crate::AsOrigin;
use icanhaz_broker::Called;
// The operator's, and nobody else's: the broker's one gate for every
// operator function (this store's and the operator interface's).
use icanhaz_broker::operator_only;

pub mod bindings {
    wit_bindgen_wrpc::generate!({
        world: "components-wrpc",
        path: "../wit",
    });
}

use bindings::exports::icanhaz::nocap::components::{
    ComponentInfo as InfoWire, Provenance as ProvenanceWire, Publication as PublishedWire,
    Visibility as VisibilityWire,
};
pub use bindings::icanhaz::nocap::components as client;

/// The packages whose interfaces a capability component may import or
/// export. Anything else is a library and must be composed in.
pub const CAPABILITY_PACKAGES: &[&str] = &[
    "wasi:filesystem",
    "wasi:io",
    "wasi:clocks",
    "wasi:random",
    "wasi:cli",
    "icanhaz:nocap",
    "ezco:ezcap",
];

/// Where a component came from, as its author states it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Provenance {
    pub source: String,
    pub revision: Option<String>,
    pub build: Option<String>,
    pub builder: Option<String>,
}

// ==============================================================================
// Visibility
// ==============================================================================
//
// A component may hold code its operator wants kept to this machine, so who
// can see one in the store is the operator's to restrict (the maintainer's
// decision after the host review). Every component has a visibility,
// `private` or `shared`, stored with its row:
//
// - `private` (the default for everything newly installed): listed and
//   served to the operator only (the tray; the anonymous local caller,
//   which since C5 means a Unix socket or a loopback peer). Anyone else
//   asking for it is answered as for a hash the store does not hold.
// - `shared`: listed and served to pages, peers and applications too, which
//   is what fetching it from another daemon (`iroh:…#sha256:…`) needs.
//
// It is not publication. `publish` serves a component from this daemon's
// OCI registry under a name, behind the registry credential; neither
// changes the other. Only the operator sets visibility: in-process from the
// tray, or over a local connection with a `configuration` grant for
// `components`.

/// Who besides the operator may see a component (`components.get-visibility`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Visibility {
    #[default]
    Private,
    Shared,
}

impl Visibility {
    pub fn as_str(self) -> &'static str {
        match self {
            Visibility::Private => "private",
            Visibility::Shared => "shared",
        }
    }

    pub fn parse(text: &str) -> anyhow::Result<Self> {
        match text {
            "private" => Ok(Visibility::Private),
            "shared" => Ok(Visibility::Shared),
            other => bail!("`{other}` is not a visibility (private, shared)"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ComponentInfo {
    pub hash: String,
    pub name: Option<String>,
    pub size: u64,
    pub imports: Vec<String>,
    pub exports: Vec<String>,
    pub added: u64,
    #[serde(default)]
    pub provenance: Option<Provenance>,
    /// True only once a rebuild from `provenance` matched `hash`.
    #[serde(default)]
    pub reproducible: bool,
    /// See [`Visibility`]. `None` only on a row written before visibility
    /// existed, until [`ComponentStore::migrate_visibility`] decides it;
    /// read as private meanwhile.
    #[serde(default)]
    pub visibility: Option<Visibility>,
    /// What a person reads it by ([`title_of`]). Filled in by
    /// [`ComponentStore::list`], never trusted from a stored row.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    /// The registry capabilities whose interface it exports
    /// ([`capabilities_provided`]); filled in with `title`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub provides: Vec<String>,
    /// The registry capabilities whose interface it both imports and
    /// exports: a wrapper in front of another provider
    /// ([`capabilities_wrapped`]); filled in with `title`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub wraps: Vec<String>,
    /// Whether the daemon ships it (one of the seven built into it); filled
    /// in with `title`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shipped: bool,
}

// ==============================================================================
// What a component is called, and what it provides
// ==============================================================================

// A component's decoded world name (`inspect`) is not the author's: the
// world's name is not kept in a component's binary, and the decoder names
// every decoded world `root`. It says nothing about what the component is
// for, so a person reads a component by what it provides instead.

/// The world name the decoder gives every component.
pub const DEFAULT_WORLD: &str = "root";

/// The interface a registry capability is used through:
/// `icanhaz:nocap/<id>@…`. Every registry capability has one, served by a
/// shipped component (for the grant kinds, behind the daemon's
/// `gate-<kind>`; `watch` and `workspace` with a filesystem grant).
fn capability_interface(id: &str) -> String {
    format!("icanhaz:nocap/{id}@")
}

/// The registry capabilities `info` exports the interface of, in registry
/// order.
pub fn capabilities_provided(info: &ComponentInfo) -> Vec<String> {
    crate::capabilities::registry()
        .iter()
        .filter(|c| {
            let iface = capability_interface(c.id);
            info.exports.iter().any(|e| e.starts_with(&iface))
        })
        .map(|c| c.id.to_string())
        .collect()
}

/// The registry capabilities `info` wraps: it imports their interface (the
/// provider it stands in front of) and exports it again, and consumes no
/// gate itself. A provider may import its own interface too (the shipped
/// `inference` does, for the interface's types), but it holds the gate.
pub fn capabilities_wrapped(info: &ComponentInfo) -> Vec<String> {
    if info
        .imports
        .iter()
        .any(|i| i.starts_with("icanhaz:nocap/gate-"))
    {
        return Vec::new();
    }
    capabilities_provided(info)
        .into_iter()
        .filter(|id| {
            let iface = capability_interface(id);
            info.imports.iter().any(|i| i.starts_with(&iface))
        })
        .collect()
}

/// What a person reads `info` by, everywhere a component is named (the
/// tray's lists, a grant's "via", the consent prompt's providers, the
/// command line). In order: "<name> provider" for the name the daemon
/// ships it under (`shipped`); else the capabilities whose interface it
/// exports ("<capability> provider" when shipped); else its
/// first servable export, without the version (`icanhaz:annotate/annotate`);
/// else the hash's first twelve digits. Never the decoded world's name:
/// the decoder names every component's world `root` (the name is not in
/// the binary), so it says nothing.
///
/// A component the daemon does not ship (`is_shipped` false) never reads
/// as one that it does (critique of B 4): a title taken from the
/// capabilities it provides says so, `inference (not shipped, 3f2a…)`,
/// so a brought wrapper of inference cannot pass for the shipped one in
/// a grant's "via" or a consent prompt.
pub fn title_of(info: &ComponentInfo, shipped: Option<&str>, is_shipped: bool) -> String {
    // A shipped component is the provider of a capability of the same
    // name: titled "<capability> provider" (host B 3), so a capability and
    // the code behind it never read alike.
    if let Some(name) = shipped.filter(|n| !n.is_empty()) {
        return format!("{name} provider");
    }
    let hash12: String = info
        .hash
        .trim_start_matches("sha256:")
        .chars()
        .take(12)
        .collect();
    let provides = capabilities_provided(info);
    if !provides.is_empty() {
        let names = provides.join(", ");
        return if is_shipped {
            format!("{names} provider")
        } else {
            format!("{names} (not shipped, {hash12})")
        };
    }
    // A `types` interface only carries the others' records: the one after
    // it is what the component is for (`icanhaz:annotate/annotate`).
    let servable = || info.exports.iter().filter(|e| is_servable_export(e));
    let unversioned = |e: &String| e.split('@').next().unwrap_or(e).to_string();
    if let Some(export) = servable()
        .find(|e| !unversioned(e).ends_with("/types"))
        .or_else(|| servable().next())
    {
        return unversioned(export);
    }
    hash12
}

fn package_of(interface: &str) -> &str {
    interface.split('/').next().unwrap_or(interface)
}

fn is_capability_package(interface: &str) -> bool {
    let pkg = package_of(interface);
    let pkg = pkg.split('@').next().unwrap_or(pkg);
    CAPABILITY_PACKAGES.contains(&pkg)
}

/// The Tier 3 rule over a component's interfaces, by name.
pub fn check_interfaces(imports: &[String], exports: &[String]) -> anyhow::Result<()> {
    for import in imports {
        if !is_capability_package(import) {
            bail!(
                "import `{import}` is not a capability interface: compose your libraries in at build time (wac), the daemon links only capabilities"
            );
        }
    }
    if exports.is_empty() {
        bail!("the component exports nothing a capability could be served from");
    }
    // An export is a capability interface: one of the daemon's own, or a
    // novel one an author brings. WASI's own interfaces are the host's to
    // provide, not a component's to offer, except the filesystem the
    // passthrough re-exports.
    if !exports.iter().any(|e| is_servable_export(e)) {
        bail!("the component exports only WASI interfaces; a capability component exports the interface it provides");
    }
    Ok(())
}

fn is_servable_export(interface: &str) -> bool {
    let pkg = package_of(interface);
    !pkg.starts_with("wasi:") || pkg.starts_with("wasi:filesystem")
}

/// Whether `interface` is one the daemon provides natively (served by its own
/// providers), as opposed to a novel one only a store component can serve.
pub fn is_native_interface(interface: &str) -> bool {
    is_capability_package(interface)
}

/// The `ezco:ezcap` admission environment for `interface`, from the WIT the
/// component itself carries: what lets a scope over a novel interface be
/// type-checked and admitted like a native kind's.
pub fn env_for(bytes: &[u8], interface: &str) -> anyhow::Result<ezcap::CallEnv> {
    // ezcap resolves the WIT with its own wit-parser, so the environment is
    // built against the version its evaluator was compiled with.
    let resolve = ezcap::env::resolve_component(bytes).map_err(|e| anyhow::anyhow!(e))?;
    ezcap::CallEnv::for_kind(&resolve, &ezcap::Kind::new(interface))
        .map_err(|e| anyhow::anyhow!("environment for `{interface}`: {e}"))
}

/// Decode a component's world: its name and qualified import/export names.
pub fn inspect(bytes: &[u8]) -> anyhow::Result<(Option<String>, Vec<String>, Vec<String>)> {
    let decoded = wit_parser::decoding::decode(bytes).context("not a WebAssembly component")?;
    let (resolve, world) = match decoded {
        wit_parser::decoding::DecodedWasm::Component(resolve, world) => (resolve, world),
        wit_parser::decoding::DecodedWasm::WitPackage(..) => {
            bail!("a WIT package, not a component")
        }
    };
    let world = &resolve.worlds[world];
    let name = |key: &wit_parser::WorldKey| -> String {
        match key {
            wit_parser::WorldKey::Name(n) => n.clone(),
            wit_parser::WorldKey::Interface(id) => resolve
                .id_of(*id)
                .unwrap_or_else(|| format!("<anonymous {id:?}>")),
        }
    };
    let imports = world.imports.keys().map(name).collect();
    let exports = world.exports.keys().map(name).collect();
    Ok((Some(world.name.clone()), imports, exports))
}

/// The raw host interface that hands out file authority. A shipped component
/// (the filesystem passthrough, `workspace`) imports it and mediates every
/// operation on what it yields through the gate; a component a user brings
/// reaches files through `icanhaz:nocap/filesystem`, which composes that
/// passthrough in front of it. Importing `jail` directly would yield the
/// delegated grant's root as a bare descriptor, so the grant's `allow`
/// clause (`call.args.path.startsWith("src/")`) would hold for `open` and
/// nothing after.
pub const JAIL_INTERFACE: &str = "icanhaz:nocap/jail@";

/// The rule for a component arriving from outside (the wire, a fetch, a
/// registry push), on top of [`check_interfaces`]: the raw jail is the
/// daemon's own.
///
/// `icanhaz:nocap/state` and `icanhaz:nocap/settings` are deliberately not
/// refused here although they are raw host interfaces too: they are safe by
/// construction for any component. Whose state and settings a call reaches
/// is decided by the daemon from the grant (the provider it was consented
/// for, and only when that provider is the component making the call), never
/// by anything the component says, so a brought component reaches only its
/// own, empty, space and no settings.
pub fn check_brought_imports(imports: &[String]) -> anyhow::Result<()> {
    if let Some(import) = imports.iter().find(|i| i.starts_with(JAIL_INTERFACE)) {
        bail!(
            "import `{import}` is the daemon's raw jail: a component reaches files through `icanhaz:nocap/filesystem` (the shipped capability is composed in front of it), so the grant's clauses hold on every operation"
        );
    }
    Ok(())
}

/// Validate and describe `bytes` without storing them.
pub fn validate(bytes: &[u8]) -> anyhow::Result<ComponentInfo> {
    let (name, imports, exports) = inspect(bytes)?;
    check_interfaces(&imports, &exports)?;
    Ok(ComponentInfo {
        hash: format!("sha256:{:x}", Sha256::digest(bytes)),
        name,
        size: bytes.len() as u64,
        imports,
        exports,
        added: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        provenance: None,
        reproducible: false,
        visibility: None,
        title: String::new(),
        provides: Vec::new(),
        wraps: Vec::new(),
        shipped: false,
    })
}

/// Compose components with wac: each later component's imports are
/// satisfied by earlier ones' exports (so `parts` runs inner to outer),
/// what remains is imported, and the last component's exports are exported.
/// Returns the composition's bytes.
pub fn compose(parts: &[Vec<u8>]) -> anyhow::Result<Vec<u8>> {
    use wac_graph::{CompositionGraph, EncodeOptions};
    use wac_types::Package;
    if parts.is_empty() {
        bail!("nothing to compose");
    }
    let mut graph = CompositionGraph::new();
    let mut instances: Vec<(wac_graph::NodeId, Vec<String>)> = Vec::new();
    for (i, bytes) in parts.iter().enumerate() {
        validate(bytes).with_context(|| format!("component {i} is not a capability component"))?;
        let package = Package::from_bytes(
            &format!("compose:c{i}"),
            None,
            bytes.clone(),
            graph.types_mut(),
        )
        .with_context(|| format!("parse component {i}"))?;
        let world = &graph.types()[package.ty()];
        let imports: Vec<String> = world.imports.keys().cloned().collect();
        let exports: Vec<String> = world.exports.keys().cloned().collect();
        let pid = graph.register_package(package)?;
        let inst = graph.instantiate(pid);
        for import in &imports {
            if let Some((src, _)) = instances.iter().rev().find(|(_, ex)| ex.contains(import)) {
                let alias = graph.alias_instance_export(*src, import)?;
                graph.set_instantiation_argument(inst, import, alias)?;
            }
        }
        instances.push((inst, exports));
    }
    let Some((last, exports)) = instances.last() else {
        bail!("nothing to compose");
    };
    for e in exports {
        let alias = graph.alias_instance_export(*last, e)?;
        graph.export(alias, e.as_str())?;
    }
    let bytes = graph.encode(EncodeOptions::default())?;
    validate(&bytes).context("the composition is not a capability component")?;
    Ok(bytes)
}

/// The composition a grant's chain names: `via` (outermost first), composed
/// in front of the shipped component providing the interface the outermost
/// wrapper exports, with any native capability imports satisfied the same
/// way (see [`ComponentStore::provide_imports`]).
impl ComponentStore {
    pub fn capability_chain(&self, via: &[String]) -> anyhow::Result<Vec<u8>> {
        let mut parts = Vec::new();
        for hash in via.iter().rev() {
            parts.push(
                self.get(hash)
                    .with_context(|| format!("chain component {hash}"))?,
            );
        }
        let bytes = if parts.len() == 1 {
            parts.remove(0)
        } else {
            compose(&parts)?
        };
        let bytes = self.provide_imports(bytes)?;
        let info = validate(&bytes)?;
        tracing::info!(hash = %info.hash, ?via, "capability chain composed");
        Ok(bytes)
    }
}

const OWNER: &str = "components";

/// The row that says the visibility migration ran (not under `sha256:`, so
/// no listing takes it for a component).
const VISIBILITY_MIGRATED: &str = "migrated:visibility";

/// Components on disk, by hash, with metadata in the store.
pub struct ComponentStore {
    dir: PathBuf,
    store: Option<Store>,
    /// The shipped component providing each native capability interface
    /// (by qualified interface name → hash): what satisfies a component's
    /// import of one.
    shipped: std::sync::Mutex<HashMap<String, String>>,
    /// Components the daemon ships that provide a *novel* interface (the
    /// annotate capability), by hash → the name the daemon ships them under.
    /// The name is the owner of their state and settings (see
    /// `icanhaz:nocap/state`): an upgrade (a new hash under the same name)
    /// keeps both, and a brought component, whatever it exports, is never
    /// one of these.
    shipped_names: std::sync::Mutex<HashMap<String, String>>,
    /// The provider a `component` grant naming neither `via` nor `provider`
    /// resolves to, by interface: the shipped component exporting it.
    defaults: std::sync::Mutex<HashMap<String, String>>,
    /// Visibility for a store with no database (tests), by hash.
    memory_visibility: std::sync::Mutex<HashMap<String, Visibility>>,
}

impl ComponentStore {
    pub fn new(dir: PathBuf, store: Option<Store>) -> Self {
        Self {
            dir,
            store,
            memory_visibility: std::sync::Mutex::new(HashMap::new()),
            shipped: std::sync::Mutex::new(HashMap::new()),
            shipped_names: std::sync::Mutex::new(HashMap::new()),
            defaults: std::sync::Mutex::new(HashMap::new()),
        }
    }

    /// Note that the daemon ships the component `info` under `name` and that
    /// it is the default provider of every novel interface it exports. Only
    /// the daemon calls this, at start, for bytes it found in its own
    /// capabilities directory; nothing on the wire reaches it.
    pub fn register_shipped_provider(&self, name: &str, info: &ComponentInfo) {
        self.shipped_names
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(info.hash.clone(), name.to_string());
        let mut defaults = self.defaults.lock().unwrap_or_else(|e| e.into_inner());
        for e in &info.exports {
            if !is_native_interface(e) {
                defaults.insert(e.clone(), info.hash.clone());
            }
        }
    }

    /// `info` with its [`title_of`], `provides` and `wraps` filled in from
    /// what it is now (a stored row's are not trusted: the daemon may ship
    /// it under a name only this run knows).
    pub fn described(&self, mut info: ComponentInfo) -> ComponentInfo {
        let shipped = self.shipped_name(&info.hash);
        // The six native providers are registered by interface
        // (`register_shipped`), annotate by name (`register_shipped_provider`).
        info.shipped = shipped.is_some()
            || self
                .shipped
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .values()
                .any(|h| *h == info.hash);
        info.title = title_of(&info, shipped.as_deref(), info.shipped);
        info.provides = capabilities_provided(&info);
        info.wraps = capabilities_wrapped(&info);
        info
    }

    /// The name the daemon ships the component `hash` under, if it does.
    pub fn shipped_name(&self, hash: &str) -> Option<String> {
        self.shipped_names
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(hash)
            .cloned()
    }

    /// The default provider of the novel `interface`, if the daemon ships one.
    pub fn default_provider(&self, interface: &str) -> Option<String> {
        self.defaults
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(interface)
            .cloned()
    }

    /// Note that the component `hash` is the daemon's provider of every
    /// capability interface it exports.
    pub fn register_shipped(&self, info: &ComponentInfo) {
        let mut shipped = self.shipped.lock().unwrap_or_else(|e| e.into_inner());
        for e in &info.exports {
            if is_native_interface(e) {
                shipped.insert(e.clone(), info.hash.clone());
            }
        }
    }

    /// The shipped component providing `interface`, if any.
    pub fn shipped(&self, interface: &str) -> Option<String> {
        self.shipped
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(interface)
            .cloned()
    }

    /// Satisfy a component's imports of native capability interfaces by
    /// composing the shipped components providing them in front of it, so
    /// what remains imported is only the raw host layer and WASI. A component
    /// that builds on inference imports `icanhaz:nocap/inference`; the
    /// shipped inference component exports it and imports the raw layer.
    pub fn provide_imports(&self, bytes: Vec<u8>) -> anyhow::Result<Vec<u8>> {
        let info = validate(&bytes)?;
        let mut providers = Vec::new();
        for import in &info.imports {
            if let Some(hash) = self.shipped(import) {
                if !providers.contains(&hash) {
                    providers.push(hash);
                }
            }
        }
        if providers.is_empty() {
            return Ok(bytes);
        }
        let mut parts = Vec::new();
        for hash in providers {
            parts.push(
                self.get(&hash)
                    .with_context(|| format!("shipped provider {hash}"))?,
            );
        }
        parts.push(bytes);
        compose(&parts)
    }

    /// Where the bytes of `hash` live. `hash` must be `sha256:<64 hex>`: it
    /// arrives off the wire (`components.get`, a registry blob path), so
    /// anything else would be a path under the daemon's user, not a name.
    pub fn path(&self, hash: &str) -> anyhow::Result<PathBuf> {
        let hex = hash
            .strip_prefix("sha256:")
            .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
            .with_context(|| format!("`{hash}` is not a component hash (`sha256:<64 hex>`)"))?;
        Ok(self.dir.join(hex).with_extension("wasm"))
    }

    /// Validate, hash and keep `bytes`. Adding what is already there keeps
    /// its info, taking a newly supplied provenance over none.
    pub async fn add(
        &self,
        bytes: &[u8],
        provenance: Option<Provenance>,
    ) -> anyhow::Result<ComponentInfo> {
        let mut info = validate(bytes)?;
        if let Some(existing) = self.find(&info.hash).await {
            info.added = existing.added;
            info.reproducible = existing.reproducible;
            info.provenance = provenance.or(existing.provenance);
            // Re-adding keeps what the operator chose (or, for a row from
            // before visibility, what the migration will decide).
            info.visibility = existing.visibility;
        } else {
            info.provenance = provenance;
            // Newly installed: private, until the operator says otherwise.
            info.visibility = Some(Visibility::Private);
        }
        std::fs::create_dir_all(&self.dir)
            .with_context(|| format!("create {}", self.dir.display()))?;
        let path = self.path(&info.hash)?;
        if !path.exists() {
            std::fs::write(&path, bytes).with_context(|| format!("write {}", path.display()))?;
        }
        if let Some(store) = &self.store {
            store
                .state_set(OWNER, &info.hash, &serde_json::to_vec(&info)?)
                .await?;
        }
        Ok(info)
    }

    pub async fn find(&self, hash: &str) -> Option<ComponentInfo> {
        self.list().await.into_iter().find(|c| c.hash == hash)
    }

    pub async fn list(&self) -> Vec<ComponentInfo> {
        let Some(store) = &self.store else {
            return Vec::new();
        };
        match store.state_list(OWNER, "sha256:").await {
            Ok(rows) => rows
                .into_iter()
                .filter_map(|(_, bytes)| serde_json::from_slice(&bytes).ok())
                .map(|info| self.described(info))
                .collect(),
            Err(err) => {
                tracing::warn!(?err, "could not list components");
                Vec::new()
            }
        }
    }

    pub fn get(&self, hash: &str) -> anyhow::Result<Vec<u8>> {
        let path = self.path(hash)?;
        std::fs::read(&path).with_context(|| format!("no component {hash}"))
    }

    /// `hash`'s visibility, or `None` when the store does not hold it. A
    /// store with no database (tests) keeps visibility in memory.
    pub async fn visibility(&self, hash: &str) -> Option<Visibility> {
        if self.store.is_none() {
            let held = self.path(hash).is_ok_and(|p| p.exists());
            let memory = self
                .memory_visibility
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            return held.then(|| memory.get(hash).copied().unwrap_or_default());
        }
        self.find(hash)
            .await
            .map(|info| info.visibility.unwrap_or_default())
    }

    /// Set `hash`'s visibility (the operator's decision; the callers
    /// check who is asking). An error when the store does not hold it.
    pub async fn set_visibility(&self, hash: &str, visibility: Visibility) -> anyhow::Result<()> {
        let Some(store) = &self.store else {
            if !self.path(hash)?.exists() {
                bail!("no component {hash}");
            }
            self.memory_visibility
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(hash.to_string(), visibility);
            return Ok(());
        };
        let Some(mut info) = self.find(hash).await else {
            bail!("no component {hash}");
        };
        info.visibility = Some(visibility);
        store
            .state_set(OWNER, &info.hash, &serde_json::to_vec(&info)?)
            .await
            .with_context(|| format!("store {hash}'s visibility"))?;
        tracing::info!(%hash, visibility = visibility.as_str(), "component visibility set");
        Ok(())
    }

    /// Decide the visibility of every row written before visibility
    /// existed: `shared` if this daemon's registry publishes it (the
    /// operator deliberately made it available), else `private`. Rows that
    /// have one are untouched. Returns how many were decided.
    ///
    /// Once (access round 3, E12): a marker row says it ran, and a later
    /// start decides nothing. A downgrade that rewrites rows without the
    /// field must not let the next start flip a component the operator
    /// made private back to shared because it is published; after the
    /// marker, a row without the field reads as private.
    pub async fn migrate_visibility(&self, published: &std::collections::HashSet<String>) -> usize {
        let Some(store) = &self.store else {
            return 0;
        };
        match store.state_get(OWNER, VISIBILITY_MIGRATED).await {
            Ok(Some(_)) => return 0,
            Ok(None) => {}
            Err(err) => {
                // Unreadable: decide nothing rather than risk a second run.
                tracing::warn!(
                    ?err,
                    "visibility migration marker unreadable; not migrating"
                );
                return 0;
            }
        }
        let mut decided = 0;
        for mut info in self.list().await {
            if info.visibility.is_some() {
                continue;
            }
            let visibility = if published.contains(&info.hash) {
                Visibility::Shared
            } else {
                Visibility::Private
            };
            info.visibility = Some(visibility);
            match serde_json::to_vec(&info) {
                Ok(row) => match store.state_set(OWNER, &info.hash, &row).await {
                    Ok(()) => decided += 1,
                    Err(err) => tracing::warn!(?err, hash = %info.hash, "visibility not migrated"),
                },
                Err(err) => tracing::warn!(?err, hash = %info.hash, "visibility not migrated"),
            }
        }
        if decided > 0 {
            tracing::info!(decided, "component visibility migrated");
        }
        if let Err(err) = store.state_set(OWNER, VISIBILITY_MIGRATED, b"1").await {
            tracing::warn!(?err, "visibility migration marker not written");
        }
        decided
    }

    pub async fn remove(&self, hash: &str) -> anyhow::Result<bool> {
        let path = self.path(hash)?;
        let existed = path.exists();
        if existed {
            std::fs::remove_file(&path).with_context(|| format!("remove {}", path.display()))?;
        }
        if let Some(store) = &self.store {
            store
                .state_delete(OWNER, hash)
                .await
                .with_context(|| format!("forget {hash}'s row"))?;
        }
        Ok(existed)
    }
}

/// What a hash the store does not hold is answered with, and so a private
/// component asked for by anyone but the operator.
fn not_found(hash: &str) -> String {
    format!("no component {hash}")
}

fn visibility_to_wire(v: Visibility) -> VisibilityWire {
    match v {
        Visibility::Private => VisibilityWire::Private,
        Visibility::Shared => VisibilityWire::Shared,
    }
}

fn visibility_from_wire(v: VisibilityWire) -> Visibility {
    match v {
        VisibilityWire::Private => Visibility::Private,
        VisibilityWire::Shared => Visibility::Shared,
    }
}

fn to_wire(i: ComponentInfo) -> InfoWire {
    InfoWire {
        hash: i.hash,
        name: i.name,
        size: i.size,
        imports: i.imports,
        exports: i.exports,
        added: i.added,
        provenance: i.provenance.map(|p| ProvenanceWire {
            source: p.source,
            revision: p.revision,
            build: p.build,
            builder: p.builder,
        }),
        reproducible: i.reproducible,
    }
}

pub fn provenance_from_wire(p: ProvenanceWire) -> Provenance {
    Provenance {
        source: p.source,
        revision: p.revision,
        build: p.build,
        builder: p.builder,
    }
}

/// What runs once a component has landed, before `add` replies: the daemon
/// registers the interfaces it brings (their admission environments, their
/// serving on every transport), so a page that adds a component can use it
/// the moment the call returns.
pub type AfterAdd = Arc<
    dyn Fn(ComponentInfo) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
        + Send
        + Sync,
>;

/// Who may put code in the store: decides for the requesting principal.
/// Adding grants nothing, but it takes disk and a name on the offers list,
/// so it is for the local user and the hosts the human approved.
pub type InstallGate = Arc<dyn Fn(&crate::broker::Principal) -> Result<(), String> + Send + Sync>;

#[derive(Clone)]
pub struct ComponentsProvider {
    components: Arc<ComponentStore>,
    after_add: Option<AfterAdd>,
    fetcher: Option<Arc<crate::fetch::Fetcher>>,
    install: Option<InstallGate>,
    /// The daemon's registry index, for `publish`; without one, publishing is refused.
    registry: Option<Arc<crate::registry::RegistryIndex>>,
    /// Where `configuration` grants live, for `set-visibility`; without
    /// one, it is refused over the wire.
    grants: Option<Arc<std::sync::Mutex<crate::broker::GrantStore>>>,
}

impl ComponentsProvider {
    pub fn new(components: Arc<ComponentStore>) -> Self {
        Self {
            components,
            after_add: None,
            fetcher: None,
            install: None,
            registry: None,
            grants: None,
        }
    }

    /// Where `publish` puts tags: the served registry's index.
    pub fn with_registry(mut self, registry: Arc<crate::registry::RegistryIndex>) -> Self {
        self.registry = Some(registry);
        self
    }

    /// Gate `add` and `fetch` by requester; without one, anyone may install.
    pub fn with_install_gate(mut self, gate: InstallGate) -> Self {
        self.install = Some(gate);
        self
    }

    /// This provider answering one call, from `cx`.
    pub fn called_by(&self, cx: crate::ReqCtx) -> Called<Self> {
        Called {
            provider: self.clone(),
            cx,
        }
    }

    fn may_install(&self, cx: &impl AsOrigin) -> Result<(), String> {
        match &self.install {
            Some(gate) => gate(&crate::broker::principal_of(cx)),
            // No gate set: this machine only (the daemon always sets one;
            // an embedder that forgot must not get a store any page or
            // peer can put code in). The second host review's C4.
            None => operator_only(cx, "adding components"),
        }
    }

    /// Whether `cx` may see `hash`: the operator sees everything the store
    /// holds; anyone else (a page, a peer, an application, a loopback
    /// program) only a `shared` component.
    async fn shown_to(&self, cx: &impl AsOrigin, hash: &str) -> bool {
        if operator_only(cx, "").is_ok() {
            // The operator sees everything the store holds.
            return true;
        }
        self.components.visibility(hash).await == Some(Visibility::Shared)
    }

    /// Check `configuration` grants against `grants` (`set-visibility`).
    pub fn with_grants(mut self, grants: Arc<std::sync::Mutex<crate::broker::GrantStore>>) -> Self {
        self.grants = Some(grants);
        self
    }

    /// The gate of `set-visibility`: the operator (this machine's
    /// anonymous caller, see `operator_only`) presenting a live
    /// `configuration` grant for `components` with `write`. Pages, peers
    /// and applications are refused whatever they hold: visibility is the
    /// operator's to set.
    fn may_set_visibility(
        &self,
        cx: &impl AsOrigin,
        grant: &str,
        hash: &str,
    ) -> Result<(), String> {
        operator_only(cx, "setting a component's visibility")?;
        let Some(grants) = &self.grants else {
            return Err("not-authorized: this serve checks no grants".to_string());
        };
        let mut store = grants.lock().unwrap_or_else(|e| e.into_inner());
        let request = store
            .validate_configuration(grant)
            .map_err(|d| crate::broker::denied_text(&d))?;
        if request.capability != "components" {
            return Err(format!(
                "not-authorized: a grant for `{}` does not set visibility (it needs `components`)",
                request.capability
            ));
        }
        if !request.write {
            return Err("not-authorized: a read grant does not change visibility".to_string());
        }
        // Admitted like a write through `configuration-editor`: `set` on
        // the component's hash, so a scope can bound which components.
        store
            .admit(
                grant,
                crate::broker::AdmitCall::new("set").arg("instance", hash),
            )
            .map_err(|d| crate::broker::denied_text(&d))
    }

    /// Make sure `hash` is held, fetching it from `source` when not; what
    /// lands must hash to `hash`, whatever the source served.
    pub async fn ensure(
        &self,
        hash: &str,
        source: Option<&str>,
    ) -> Result<crate::broker::ComponentSummary, String> {
        if let Some(info) = self.components.find(hash).await {
            return Ok(summary(&info));
        }
        let Some(source) = source else {
            return Err(format!(
                "this daemon does not hold {hash} and the request names no source"
            ));
        };
        let Some(fetcher) = &self.fetcher else {
            return Err("this daemon fetches nothing: no OCI or peer client".to_string());
        };
        let source = crate::fetch::ComponentSource::parse(source).map_err(|e| format!("{e:#}"))?;
        let (bytes, provenance) = fetcher.fetch(&source).await.map_err(|e| format!("{e:#}"))?;
        let fetched = validate(&bytes).map_err(|e| format!("{e:#}"))?;
        if fetched.hash != hash {
            return Err(format!(
                "{source} serves {}, not the {hash} the request names",
                fetched.hash
            ));
        }
        let info = self.land(&bytes, Some(provenance)).await?;
        Ok(crate::broker::ComponentSummary {
            hash: info.hash,
            name: info.name,
            source: info.provenance.as_ref().map(|p| p.source.clone()),
            revision: info.provenance.as_ref().and_then(|p| p.revision.clone()),
            reproducible: info.reproducible,
        })
    }

    pub fn with_after_add(mut self, hook: AfterAdd) -> Self {
        self.after_add = Some(hook);
        self
    }

    /// What `fetch` pulls with; without it, `fetch` refuses.
    pub fn with_fetcher(mut self, fetcher: Arc<crate::fetch::Fetcher>) -> Self {
        self.fetcher = Some(fetcher);
        self
    }

    /// Keep `bytes` with `provenance` and tell the daemon it landed.
    async fn land(&self, bytes: &[u8], provenance: Option<Provenance>) -> Result<InfoWire, String> {
        let checked = validate(bytes).map_err(|e| format!("{e:#}"))?;
        check_brought_imports(&checked.imports).map_err(|e| format!("{e:#}"))?;
        let info = self
            .components
            .add(bytes, provenance)
            .await
            .map_err(|e| format!("{e:#}"))?;
        if let Some(hook) = &self.after_add {
            hook(info.clone()).await;
        }
        Ok(to_wire(info))
    }
}

fn summary(info: &ComponentInfo) -> crate::broker::ComponentSummary {
    crate::broker::ComponentSummary {
        hash: info.hash.clone(),
        name: info.name.clone(),
        source: info.provenance.as_ref().map(|p| p.source.clone()),
        revision: info.provenance.as_ref().and_then(|p| p.revision.clone()),
        reproducible: info.reproducible,
    }
}

impl crate::broker::ComponentResolver for ComponentsProvider {
    fn ensure(
        &self,
        hash: String,
        source: Option<String>,
    ) -> futures::future::BoxFuture<'static, Result<crate::broker::ComponentSummary, String>> {
        let me = self.clone();
        Box::pin(async move { me.ensure(&hash, source.as_deref()).await })
    }
}

impl bindings::exports::icanhaz::nocap::components::Handler for Called<ComponentsProvider> {
    async fn add(
        &self,
        bytes: Bytes,
        provenance: Option<ProvenanceWire>,
    ) -> std::io::Result<Result<InfoWire, String>> {
        let cx = &self.cx;
        if let Err(e) = self.may_install(cx) {
            return Ok(Err(e));
        }
        Ok(self
            .land(&bytes, provenance.map(provenance_from_wire))
            .await)
    }

    async fn fetch(&self, source: String) -> std::io::Result<Result<InfoWire, String>> {
        let cx = &self.cx;
        if let Err(e) = self.may_install(cx) {
            return Ok(Err(e));
        }
        let Some(fetcher) = &self.fetcher else {
            return Ok(Err(
                "this daemon fetches nothing: no OCI or peer client".to_string()
            ));
        };
        let source = match crate::fetch::ComponentSource::parse(&source) {
            Ok(s) => s,
            Err(e) => return Ok(Err(format!("{e:#}"))),
        };
        let (bytes, provenance) = match fetcher.fetch(&source).await {
            Ok(fetched) => fetched,
            Err(e) => return Ok(Err(format!("{e:#}"))),
        };
        Ok(self.land(&bytes, Some(provenance)).await)
    }

    async fn all(&self) -> std::io::Result<Vec<InfoWire>> {
        let cx = &self.cx;
        let mut shown = Vec::new();
        for info in self.components.list().await {
            if self.shown_to(cx, &info.hash).await {
                shown.push(to_wire(info));
            }
        }
        Ok(shown)
    }

    async fn get(&self, hash: String) -> std::io::Result<Result<Bytes, String>> {
        let cx = &self.cx;
        // A private component, to anyone but the operator, is answered
        // exactly as a hash the store does not hold.
        if !self.shown_to(cx, &hash).await || self.components.visibility(&hash).await.is_none() {
            return Ok(Err(not_found(&hash)));
        }
        Ok(self
            .components
            .get(&hash)
            .map(Bytes::from)
            .map_err(|e| format!("{e:#}")))
    }

    async fn get_visibility(
        &self,
        hash: String,
    ) -> std::io::Result<Result<VisibilityWire, String>> {
        let cx = &self.cx;
        if !self.shown_to(cx, &hash).await {
            return Ok(Err(not_found(&hash)));
        }
        Ok(match self.components.visibility(&hash).await {
            Some(v) => Ok(visibility_to_wire(v)),
            None => Err(not_found(&hash)),
        })
    }

    async fn set_visibility(
        &self,
        grant: String,
        hash: String,
        visibility: VisibilityWire,
    ) -> std::io::Result<Result<(), String>> {
        let cx = &self.cx;
        if let Err(e) = self.may_set_visibility(cx, &grant, &hash) {
            return Ok(Err(e));
        }
        Ok(self
            .components
            .set_visibility(&hash, visibility_from_wire(visibility))
            .await
            .map_err(|_| not_found(&hash)))
    }

    async fn remove(&self, hash: String) -> std::io::Result<Result<bool, String>> {
        let cx = &self.cx;
        if let Err(e) = operator_only(cx, "removing components") {
            return Ok(Err(e));
        }
        Ok(self
            .components
            .remove(&hash)
            .await
            .map_err(|e| format!("{e:#}")))
    }

    async fn publish(
        &self,
        hash: String,
        reference: String,
    ) -> std::io::Result<Result<PublishedWire, String>> {
        let cx = &self.cx;
        if let Err(e) = operator_only(cx, "publishing") {
            return Ok(Err(e));
        }
        let Some(registry) = &self.registry else {
            return Ok(Err(
                "this daemon serves no registry (set ICANHAZ_REGISTRY_BIND)".to_string(),
            ));
        };
        Ok(registry
            .publish(&hash, &reference)
            .await
            .map(published_to_wire)
            .map_err(|e| format!("{e:#}")))
    }

    async fn unpublish(&self, reference: String) -> std::io::Result<Result<bool, String>> {
        let cx = &self.cx;
        if let Err(e) = operator_only(cx, "publishing") {
            return Ok(Err(e));
        }
        let Some(registry) = &self.registry else {
            return Ok(Err("this daemon serves no registry".to_string()));
        };
        Ok(registry
            .unpublish(&reference)
            .await
            .map_err(|e| format!("{e:#}")))
    }

    async fn published(&self) -> std::io::Result<Vec<PublishedWire>> {
        let cx = &self.cx;
        let Some(registry) = &self.registry else {
            return Ok(Vec::new());
        };
        // Filtered by the rule `all` follows (access round 3, E7): a tag
        // names its component's hash, so listing a private component's
        // tags would reveal it to whoever may not see the component.
        let mut shown = Vec::new();
        for p in registry.published().await {
            if self.shown_to(cx, &p.hash).await {
                shown.push(published_to_wire(p));
            }
        }
        Ok(shown)
    }
}

fn published_to_wire(p: crate::registry::Published) -> PublishedWire {
    PublishedWire {
        reference: p.reference,
        digest: p.digest,
        hash: p.hash,
    }
}

/// The gate interface a component imports to consume a grant of `kind`
/// (`icanhaz:nocap/gate-<kind>@…`): how a component names the kind it serves.
fn gate_for(kind: &str) -> String {
    format!("icanhaz:nocap/gate-{kind}@")
}

impl ComponentStore {
    /// The interfaces a grant of `kind` is used through: whatever the
    /// registered components consuming that kind's gate export, wrappers
    /// included (a wrapper exports the interface it wraps). Derived from the
    /// store, so a capability's identity lives in its component, not here.
    pub async fn interfaces_of(&self, kind: &str) -> Vec<String> {
        let gate = gate_for(kind);
        let mut out = Vec::new();
        for info in self.list().await {
            if info.imports.iter().any(|i| i.starts_with(&gate)) {
                for e in &info.exports {
                    if !out.contains(e) {
                        out.push(e.clone());
                    }
                }
            }
        }
        out
    }

    /// Whether `component` can provide a grant of `kind`: for a native kind,
    /// it exports an interface the kind is used through; for a component
    /// kind, it exports the interface itself.
    pub async fn offers(
        &self,
        kind: &crate::broker::CapabilityKind,
        component: &ComponentInfo,
    ) -> bool {
        match kind {
            crate::broker::CapabilityKind::Component(c) => component.exports.contains(&c.provides),
            other => {
                let used_through = self.interfaces_of(other.tag()).await;
                component.exports.iter().any(|e| used_through.contains(e))
            }
        }
    }
}

#[cfg(test)]
mod title_tests {
    use super::*;

    /// One shipped component, as the daemon describes it.
    fn shipped(name: &str) -> ComponentInfo {
        let bytes =
            crate::shipped::embedded(name).expect("build-wasm.sh built the shipped components");
        validate(&bytes).expect("a shipped component validates")
    }

    /// B3's table: every shipped component's world is the toolchain's
    /// `root`, its title is what it provides, and each registry capability
    /// (`watch` and `workspace` included, though they are used through a
    /// filesystem grant) has exactly its shipped component as provider.
    #[test]
    fn the_shipped_components_are_titled_by_what_they_provide() {
        // (component, title without the shipped name, provides)
        let table: [(&str, &str, &[&str]); 7] = [
            ("filesystem", "filesystem provider", &["filesystem"]),
            ("process", "process provider", &["process"]),
            ("terminal", "terminal provider", &["terminal"]),
            ("watch", "watch provider", &["watch"]),
            ("workspace", "workspace provider", &["workspace"]),
            ("inference", "inference provider", &["inference"]),
            ("annotate", "icanhaz:annotate/annotate", &[]),
        ];
        let infos: Vec<(&str, ComponentInfo)> = table
            .iter()
            .map(|(name, _, _)| (*name, shipped(name)))
            .collect();
        for ((name, title, provides), (_, info)) in table.iter().zip(&infos) {
            assert_eq!(info.name.as_deref(), Some(DEFAULT_WORLD), "{name}'s world");
            assert_eq!(
                title_of(info, Some(name), true),
                format!("{name} provider"),
                "{name} by its shipped name"
            );
            assert_eq!(title_of(info, None, true), *title, "{name} without one");
            assert_eq!(capabilities_provided(info), *provides, "{name} provides");
            assert!(
                capabilities_wrapped(info).is_empty(),
                "{name} wraps nothing"
            );
        }
        // Each registry capability's provider, by its interface: one, the
        // shipped component of the same name.
        for capability in crate::capabilities::registry() {
            let providers: Vec<&str> = infos
                .iter()
                .filter(|(_, info)| {
                    capabilities_provided(info)
                        .iter()
                        .any(|p| p == capability.id)
                })
                .map(|(name, _)| *name)
                .collect();
            assert_eq!(providers, [capability.id], "{}'s providers", capability.id);
        }
    }

    /// A component is never titled by its decoded world's name (`root`
    /// for every one), even with nothing else to go by.
    #[test]
    fn a_root_world_is_never_a_title() {
        let mut info = shipped("filesystem");
        info.exports = vec!["wasi:cli/run@0.2.0".into()];
        assert_eq!(
            title_of(&info, None, false),
            info.hash.trim_start_matches("sha256:")[..12]
        );
    }

    /// Critique of B 4: a component the daemon does not ship never reads as
    /// a shipped one. A brought component exporting inference's interface
    /// (here the shipped bytes, as if brought) is "inference (not shipped,
    /// <hash>)", so a grant's "via" cannot pass it off as the shipped one.
    #[test]
    fn a_brought_component_never_takes_a_shipped_title() {
        let info = shipped("inference");
        let hash = &info.hash.trim_start_matches("sha256:")[..12];
        assert_eq!(title_of(&info, None, true), "inference provider");
        assert_eq!(
            title_of(&info, None, false),
            format!("inference (not shipped, {hash})")
        );
    }

    /// Critique of B 7: `shipped` is the daemon's table of hashes, both
    /// registrations (by interface for the native six, by name for a
    /// novel one), and nothing else.
    #[test]
    fn shipped_is_the_daemons_table() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = ComponentStore::new(dir.path().to_path_buf(), None);
        let inference = shipped("inference");
        let annotate = shipped("annotate");
        assert!(
            !store.described(inference.clone()).shipped,
            "not registered yet"
        );
        store.register_shipped(&inference);
        store.register_shipped_provider("annotate", &annotate);
        let described = store.described(inference.clone());
        assert!(described.shipped);
        assert_eq!(described.title, "inference provider");
        assert!(store.described(annotate.clone()).shipped);
        let mut brought = inference;
        brought.hash = "sha256:0000brought".into();
        let brought = store.described(brought);
        assert!(!brought.shipped);
        assert!(brought.title.starts_with("inference (not shipped, "));
    }

    /// A wrapper: imports a capability's interface and exports it again.
    #[test]
    fn a_wrapper_reads_as_wrapping() {
        let mut info = shipped("filesystem");
        info.imports = vec!["icanhaz:nocap/filesystem@0.1.0".into()];
        assert_eq!(capabilities_wrapped(&info), ["filesystem"]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn passthrough() -> Option<Vec<u8>> {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../capabilities/filesystem/target/wasm32-wasip2/release/filesystem_capability.wasm"
        );
        std::fs::read(path).ok()
    }

    /// A hash names a file under the store's directory and nothing else: a
    /// wire-supplied "hash" with path components must not resolve to a path.
    #[tokio::test]
    async fn a_hash_off_the_wire_cannot_name_a_path_outside_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("secret.wasm");
        std::fs::write(&outside, b"not yours").unwrap();
        let store = ComponentStore::new(dir.path().join("components"), None);
        for bad in [
            "../secret",
            "sha256:../secret",
            "sha256:../../etc/passwd",
            "/etc/passwd",
            "sha256:abc",
            &format!("sha256:{}", "zz".repeat(32)),
        ] {
            assert!(store.path(bad).is_err(), "{bad} must not be a path");
            assert!(store.get(bad).is_err(), "{bad} must not read");
            assert!(store.remove(bad).await.is_err(), "{bad} must not remove");
        }
        assert!(outside.exists(), "nothing outside the store was touched");
        let good = format!("sha256:{}", "ab".repeat(32));
        assert_eq!(
            store.path(&good).unwrap(),
            dir.path()
                .join("components")
                .join(format!("{}.wasm", "ab".repeat(32)))
        );
    }

    /// A component brought from outside may not import the raw jail: the
    /// shipped workspace component does (it is the daemon's own), so adding
    /// its bytes over the wire is refused, while the same bytes still seed the
    /// store through the daemon's own `add`.
    #[tokio::test]
    async fn a_brought_component_may_not_import_the_raw_jail() {
        use bindings::exports::icanhaz::nocap::components::Handler as _;
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../capabilities/workspace/target/wasm32-wasip2/release/workspace_capability.wasm"
        );
        let Ok(workspace) = std::fs::read(path) else {
            eprintln!("skipped: build capabilities/workspace first");
            return;
        };
        let info = validate(&workspace).expect("the shipped component validates");
        assert!(info.imports.iter().any(|i| i.starts_with(JAIL_INTERFACE)));
        let err = check_brought_imports(&info.imports).expect_err("the raw jail is refused");
        assert!(
            err.to_string().contains("icanhaz:nocap/filesystem"),
            "{err}"
        );

        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(ComponentStore::new(dir.path().join("components"), None));
        let provider = ComponentsProvider::new(Arc::clone(&store));
        let refused = provider
            .called_by(crate::ReqCtx::operator())
            .add(Bytes::from(workspace.clone()), None)
            .await
            .expect("wrpc ok");
        assert!(refused.is_err(), "{refused:?}");
        assert!(store.get(&info.hash).is_err(), "nothing landed");
        // A component that reaches files through the shipped capability is fine.
        let reader = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/reader.wasm"))
            .expect("reader.wasm fixture");
        assert!(check_brought_imports(&validate(&reader).unwrap().imports).is_ok());
        assert!(provider
            .called_by(crate::ReqCtx::operator())
            .add(Bytes::from(reader), None)
            .await
            .expect("wrpc ok")
            .is_ok());
        // The daemon's own seeding path still takes it.
        assert!(store.add(&workspace, None).await.is_ok());
    }

    #[test]
    fn the_tier_3_rule_names_the_stray_import() {
        let ok = check_interfaces(
            &[
                "wasi:filesystem/types@0.2.12".into(),
                "icanhaz:nocap/gate-filesystem@0.1.0".into(),
            ],
            &[
                "wasi:filesystem/types@0.2.12".into(),
                "icanhaz:nocap/filesystem@0.1.0".into(),
            ],
        );
        assert!(ok.is_ok());
        let err = check_interfaces(
            &[
                "wasi:io/streams@0.2.12".into(),
                "acme:regex/engine@1.0.0".into(),
            ],
            &["icanhaz:nocap/inference@0.1.0".into()],
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("acme:regex/engine@1.0.0"), "{err}");
        assert!(err.contains("compose"), "{err}");
        assert!(check_interfaces(&[], &[]).is_err());
        // A novel interface is a capability an author brings; WASI alone is not.
        assert!(check_interfaces(&[], &["acme:thing/x".into()]).is_ok());
        assert!(check_interfaces(&[], &["wasi:cli/run@0.2.12".into()]).is_err());
        assert!(!is_native_interface("acme:thing/x@1.0.0"));
        assert!(is_native_interface("icanhaz:nocap/process@0.1.0"));
        assert!(!is_capability_package("acme:regex/engine@1.0.0"));
        assert!(is_capability_package("wasi:clocks/wall-clock@0.2.0"));
    }

    #[test]
    fn a_filesystem_wrapper_composes_in_front_of_the_passthrough() {
        let Some(bytes) = passthrough() else {
            eprintln!("filesystem_capability.wasm not built; skipping");
            return;
        };
        let wrapper = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/fs_wrap.wasm"
        ))
        .expect("fs_wrap.wasm fixture");
        // The wrapper imports types and mount from the passthrough and
        // re-exports both; the passthrough's own roots stay the composition's.
        // This is what `filesystem_chain` builds for a grant naming the wrapper.
        let composed = compose(&[bytes, wrapper]).expect("composes");
        let info = validate(&composed).expect("a capability component");
        assert!(
            info.exports
                .iter()
                .any(|e| e.starts_with("wasi:filesystem/types@")),
            "{:?}",
            info.exports
        );
        assert!(
            info.exports
                .iter()
                .any(|e| e.starts_with("icanhaz:nocap/filesystem@")),
            "{:?}",
            info.exports
        );
        assert!(
            info.imports
                .iter()
                .any(|i| i.starts_with("icanhaz:nocap/gate-filesystem@")),
            "{:?}",
            info.imports
        );
        assert!(
            info.imports
                .iter()
                .any(|i| i.starts_with("icanhaz:nocap/jail@")),
            "{:?}",
            info.imports
        );
        assert!(
            !info
                .imports
                .iter()
                .any(|i| i.starts_with("icanhaz:nocap/filesystem@")),
            "the inner mount is wired, not imported: {:?}",
            info.imports
        );
    }

    /// A request naming a provider this daemon lacks, with a source: the
    /// provider resolves through the store, fetching and keeping the bytes
    /// with their provenance; bytes that do not hash as the request names
    /// are refused and never kept.
    #[tokio::test]
    async fn a_missing_provider_is_fetched_from_its_source_and_checked_against_its_hash() {
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let hash = validate(&greeter).unwrap().hash;
        let (addr, manifest_digest) =
            crate::fetch::tests::registry("acme/greeter", &greeter, greeter.clone()).await;
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let store = Arc::new(ComponentStore::new(dir.path().join("components"), Some(db)));
        let provider = ComponentsProvider::new(Arc::clone(&store)).with_fetcher(Arc::new(
            crate::fetch::Fetcher::with_protocol(
                crate::fetch::tests::plain_http(),
                None,
                crate::fetch::Credentials::shared(),
            ),
        ));
        let oci = format!("oci://{addr}/acme/greeter:latest");

        // Not held, no source: refused.
        let err = provider.ensure(&hash, None).await.unwrap_err();
        assert!(err.contains("names no source"), "{err}");
        // Wrong hash for what the source serves: refused, nothing kept.
        let other = format!("sha256:{}", "11".repeat(32));
        let err = provider.ensure(&other, Some(&oci)).await.unwrap_err();
        assert!(err.contains(&hash) && err.contains(&other), "{err}");
        assert!(store.find(&other).await.is_none());
        assert!(store.find(&hash).await.is_none());
        // The right hash: fetched, kept with its provenance, described.
        let summary = provider.ensure(&hash, Some(&oci)).await.expect("resolved");
        assert_eq!(summary.hash, hash);
        assert_eq!(summary.source.as_deref(), Some(oci.as_str()));
        assert_eq!(summary.revision.as_deref(), Some(manifest_digest.as_str()));
        assert!(!summary.reproducible);
        assert_eq!(
            store.find(&hash).await.unwrap().provenance.unwrap().source,
            oci
        );
        // Held now: resolved without a source, and through the broker's trait.
        assert_eq!(provider.ensure(&hash, None).await.unwrap().hash, hash);
        assert_eq!(
            crate::broker::ComponentResolver::ensure(&provider, hash.clone(), None)
                .await
                .unwrap()
                .hash,
            hash
        );
    }

    /// Installing is for the local user and approved hosts: a page from an
    /// unapproved origin cannot add or fetch, and a local caller can.
    /// (Removing and publishing: `a_peer_neither_removes_nor_publishes`.)
    /// Host review, item 2's audit: "local hosts only" was decided by the
    /// absence of an origin, which an iroh peer has too. A peer and a page
    /// are refused `remove`, `publish` and `unpublish`; a local caller is
    /// not.
    #[tokio::test]
    async fn a_peer_neither_removes_nor_publishes() {
        use bindings::exports::icanhaz::nocap::components::Handler as _;
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(ComponentStore::new(dir.path().to_path_buf(), None));
        let provider = ComponentsProvider::new(store);
        let peer = crate::ReqCtx {
            peer: Some(ezcap::Keypair::generate().expect("key").public()),
            ..Default::default()
        };
        let page = crate::ReqCtx {
            origin: Some("https://evil.example".to_string()),
            ..Default::default()
        };
        // C5: an application session is not the operator either.
        let application = crate::ReqCtx {
            app: Some("proxy".to_string()),
            conn: Some(crate::next_connection()),
            ..Default::default()
        };
        let refused =
            |r: &Result<bool, String>| matches!(r, Err(e) if e.contains("the operator's"));
        // Access round 3: nor an anonymous program on loopback TCP.
        let loopback = crate::ReqCtx::default();
        for cx in [peer, page, application, loopback] {
            assert!(refused(
                &provider
                    .called_by(cx.clone())
                    .remove("sha256:00".into())
                    .await
                    .unwrap()
            ));
            assert!(refused(
                &provider
                    .called_by(cx.clone())
                    .unpublish("a:b".into())
                    .await
                    .unwrap()
            ));
            let published = provider
                .called_by(cx)
                .publish("sha256:00".into(), "a:b".into())
                .await
                .unwrap();
            assert!(matches!(&published, Err(e) if e.contains("the operator's")));
        }
        let local = provider
            .called_by(crate::ReqCtx::operator())
            .remove("sha256:00".into())
            .await
            .unwrap();
        assert!(
            !refused(&local),
            "a local caller gets past the gate: {local:?}"
        );
    }

    /// A store over a real database (visibility lives in the rows), its
    /// provider over a grant store, and the greeter added as a local caller.
    async fn visible_store() -> (
        tempfile::TempDir,
        Arc<ComponentStore>,
        ComponentsProvider,
        Arc<std::sync::Mutex<crate::broker::GrantStore>>,
        String,
    ) {
        use bindings::exports::icanhaz::nocap::components::Handler as _;
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store opens");
        let store = Arc::new(ComponentStore::new(dir.path().join("components"), Some(db)));
        let grants = crate::broker::GrantStore::shared();
        let provider = ComponentsProvider::new(Arc::clone(&store)).with_grants(Arc::clone(&grants));
        let hash = provider
            .called_by(crate::ReqCtx::operator())
            .add(greeter.into(), None)
            .await
            .unwrap()
            .expect("the local user adds")
            .hash;
        (dir, store, provider, grants, hash)
    }

    fn callers() -> [(&'static str, crate::ReqCtx); 4] {
        [
            // An anonymous program on loopback TCP (or on the socket from
            // another uid): a page's surface, not the operator's (access
            // round 3).
            ("loopback program", crate::ReqCtx::default()),
            (
                "page",
                crate::ReqCtx {
                    origin: Some("https://notes.example.com".to_string()),
                    ..Default::default()
                },
            ),
            (
                "peer",
                crate::ReqCtx {
                    peer: Some(ezcap::Keypair::generate().expect("key").public()),
                    remote: true,
                    operator: false,
                    ..Default::default()
                },
            ),
            (
                "application",
                crate::ReqCtx {
                    app: Some("proxy".to_string()),
                    conn: Some(crate::next_connection()),
                    ..Default::default()
                },
            ),
        ]
    }

    fn components_grant(
        grants: &Arc<std::sync::Mutex<crate::broker::GrantStore>>,
        capability: &str,
        write: bool,
    ) -> String {
        grants.lock().unwrap().issue(
            crate::broker::CapabilityKind::Configuration(crate::broker::ConfigurationRequest {
                capability: capability.to_string(),
                write,
            }),
            "test".to_string(),
            std::time::Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        )
    }

    /// Visibility: a newly installed component is private. A private one is
    /// neither listed nor served to a page, a peer or an application, and
    /// the answer is exactly the one for a hash the store does not hold; the
    /// local operator sees it. Shared, all of them see it. Each change
    /// takes effect for the next call. Publication plays no part.
    #[tokio::test]
    async fn visibility_decides_who_lists_and_gets_a_component() {
        use bindings::exports::icanhaz::nocap::components::Handler as _;
        let (_dir, store, provider, grants, hash) = visible_store().await;
        let absent = "sha256:0000000000000000000000000000000000000000000000000000000000000000";
        let listed = |all: Vec<InfoWire>| all.iter().any(|i| i.hash == hash);
        assert_eq!(
            store.visibility(&hash).await,
            Some(Visibility::Private),
            "private by default"
        );
        let operator = crate::ReqCtx::operator();
        let check = |shared: bool| {
            let provider = provider.clone();
            let hash = hash.clone();
            async move {
                for (who, cx) in callers() {
                    let all = provider.called_by(cx.clone()).all().await.unwrap();
                    assert_eq!(listed(all), shared, "{who} listing, shared: {shared}");
                    let got = provider
                        .called_by(cx.clone())
                        .get(hash.clone())
                        .await
                        .unwrap();
                    assert_eq!(got.is_ok(), shared, "{who} get, shared: {shared}");
                    let seen = provider
                        .called_by(cx.clone())
                        .get_visibility(hash.clone())
                        .await
                        .unwrap();
                    assert_eq!(
                        seen.is_ok(),
                        shared,
                        "{who} get-visibility, shared: {shared}"
                    );
                    if !shared {
                        // Not told apart from a hash the store does not hold.
                        let none = provider
                            .called_by(cx.clone())
                            .get(absent.to_string())
                            .await
                            .unwrap();
                        assert_eq!(
                            got.err().map(|e| e.replace(&hash, "H")),
                            none.err().map(|e| e.replace(absent, "H")),
                            "{who}"
                        );
                        let none = provider
                            .called_by(cx)
                            .get_visibility(absent.to_string())
                            .await
                            .unwrap();
                        assert_eq!(
                            seen.err().map(|e| e.replace(&hash, "H")),
                            none.err().map(|e| e.replace(absent, "H")),
                        );
                    }
                }
            }
        };
        check(false).await;
        assert!(
            listed(provider.called_by(operator.clone()).all().await.unwrap()),
            "the operator sees it"
        );
        assert!(provider
            .called_by(operator.clone())
            .get(hash.clone())
            .await
            .unwrap()
            .is_ok());

        let write = components_grant(&grants, "components", true);
        provider
            .called_by(operator.clone())
            .set_visibility(write.clone(), hash.clone(), VisibilityWire::Shared)
            .await
            .unwrap()
            .expect("the operator shares it");
        check(true).await;
        provider
            .called_by(operator.clone())
            .set_visibility(write, hash.clone(), VisibilityWire::Private)
            .await
            .unwrap()
            .expect("and makes it private again");
        check(false).await;
        assert!(listed(provider.called_by(operator).all().await.unwrap()));
    }

    /// Access round 3, E7: `published` lists a publication only to whoever
    /// may see its component (the rule `all` follows): a page, a peer, an
    /// application and a loopback program see the shared ones' tags; the
    /// operator sees every tag.
    #[tokio::test]
    async fn published_lists_only_what_the_caller_may_see() {
        use bindings::exports::icanhaz::nocap::components::Handler as _;
        let (_dir, store, provider, _grants, hash) = visible_store().await;
        let index = crate::registry::RegistryIndex::new(Arc::clone(&store), None);
        let provider = provider.with_registry(Arc::clone(&index));
        index
            .publish(&hash, "acme/private:v1")
            .await
            .expect("published");
        let shared = store
            .add(
                &std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/oracle.wasm"))
                    .expect("oracle fixture"),
                None,
            )
            .await
            .expect("added");
        store
            .set_visibility(&shared.hash, Visibility::Shared)
            .await
            .unwrap();
        index
            .publish(&shared.hash, "acme/shared:v1")
            .await
            .expect("published");
        let tags = |list: Vec<PublishedWire>| {
            let mut tags: Vec<String> = list.into_iter().map(|p| p.reference).collect();
            tags.sort();
            tags
        };
        for (who, cx) in callers() {
            assert_eq!(
                tags(provider.called_by(cx).published().await.unwrap()),
                vec!["acme/shared:v1".to_string()],
                "{who}"
            );
        }
        assert_eq!(
            tags(
                provider
                    .called_by(crate::ReqCtx::operator())
                    .published()
                    .await
                    .unwrap()
            ),
            vec!["acme/private:v1".to_string(), "acme/shared:v1".to_string()]
        );
    }

    /// Only the operator sets visibility, and only with a `components`
    /// write grant: a page, a peer and an application are refused even
    /// holding one; the operator is refused without one, with a read grant,
    /// or with a grant for another declaration. Nothing changes.
    #[tokio::test]
    async fn only_the_operator_with_a_write_grant_sets_visibility() {
        use bindings::exports::icanhaz::nocap::components::Handler as _;
        let (_dir, store, provider, grants, hash) = visible_store().await;
        let write = components_grant(&grants, "components", true);
        for (who, cx) in callers() {
            let res = provider
                .called_by(cx)
                .set_visibility(write.clone(), hash.clone(), VisibilityWire::Shared)
                .await
                .unwrap();
            assert!(res.is_err(), "{who} set visibility");
        }
        let operator = crate::ReqCtx::operator();
        for (why, grant) in [
            ("no grant", "nonsense".to_string()),
            (
                "a read grant",
                components_grant(&grants, "components", false),
            ),
            (
                "another declaration",
                components_grant(&grants, "annotate", true),
            ),
        ] {
            let res = provider
                .called_by(operator.clone())
                .set_visibility(grant, hash.clone(), VisibilityWire::Shared)
                .await
                .unwrap();
            assert!(res.is_err(), "the operator with {why}");
        }
        // A remote anonymous caller (never past the transport since C5) is
        // refused here too.
        let remote = crate::ReqCtx {
            remote: true,
            operator: false,
            ..Default::default()
        };
        assert!(provider
            .called_by(remote)
            .set_visibility(write, hash.clone(), VisibilityWire::Shared)
            .await
            .unwrap()
            .is_err());
        assert_eq!(store.visibility(&hash).await, Some(Visibility::Private));
    }

    /// The migration: a store from before visibility, with one published
    /// and one unpublished component, comes up shared and private; a row
    /// that already has a visibility is left alone; re-adding keeps it.
    #[tokio::test]
    async fn the_migration_shares_what_was_published_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store opens");
        let store = ComponentStore::new(dir.path().join("components"), Some(db.clone()));
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let other = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/oracle.wasm"))
            .expect("oracle.wasm fixture");
        let mut hashes = Vec::new();
        for bytes in [&greeter, &other] {
            let info = store.add(bytes, None).await.expect("added");
            // Rewrite the row as a daemon before visibility wrote it.
            let mut row = serde_json::to_value(&info).unwrap();
            row.as_object_mut().unwrap().remove("visibility");
            db.state_set(OWNER, &info.hash, &serde_json::to_vec(&row).unwrap())
                .await
                .unwrap();
            hashes.push(info.hash);
        }
        assert_eq!(
            store.find(&hashes[0]).await.unwrap().visibility,
            None,
            "a legacy row"
        );
        let published: std::collections::HashSet<String> = [hashes[0].clone()].into();
        assert_eq!(store.migrate_visibility(&published).await, 2);
        assert_eq!(store.visibility(&hashes[0]).await, Some(Visibility::Shared));
        assert_eq!(
            store.visibility(&hashes[1]).await,
            Some(Visibility::Private)
        );
        // Decided once: a later run (or a later publication) changes nothing.
        let all: std::collections::HashSet<String> = hashes.iter().cloned().collect();
        assert_eq!(store.migrate_visibility(&all).await, 0);
        assert_eq!(
            store.visibility(&hashes[1]).await,
            Some(Visibility::Private)
        );
        store.add(&greeter, None).await.expect("re-added");
        assert_eq!(
            store.visibility(&hashes[0]).await,
            Some(Visibility::Shared),
            "re-adding keeps it"
        );
    }

    /// Access round 3, E12: the migration runs once. A downgrade that
    /// rewrites rows without the field (an older daemon re-adding a
    /// component writes none) must not let the next start flip a component
    /// the operator made private back to shared because it is published.
    #[tokio::test]
    async fn the_migration_runs_once() {
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store opens");
        let store = ComponentStore::new(dir.path().join("components"), Some(db.clone()));
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let info = store.add(&greeter, None).await.expect("added");
        let published: std::collections::HashSet<String> = [info.hash.clone()].into();
        // The first start migrates (nothing to decide here: the row is new).
        store.migrate_visibility(&published).await;
        // The operator made it private explicitly; then a downgraded daemon
        // rewrote the row without the field.
        store
            .set_visibility(&info.hash, Visibility::Private)
            .await
            .unwrap();
        let mut row = serde_json::to_value(store.find(&info.hash).await.unwrap()).unwrap();
        row.as_object_mut().unwrap().remove("visibility");
        db.state_set(OWNER, &info.hash, &serde_json::to_vec(&row).unwrap())
            .await
            .unwrap();
        // The next start does not decide it again.
        assert_eq!(store.migrate_visibility(&published).await, 0);
        assert_eq!(
            store.visibility(&info.hash).await,
            Some(Visibility::Private)
        );
    }

    /// Second host review, C4 (b): with no install gate set, a page and a
    /// peer may not add or fetch (the daemon always sets one; an embedder
    /// that forgets must not get an open store).
    #[tokio::test]
    async fn without_an_install_gate_pages_and_peers_add_nothing() {
        use bindings::exports::icanhaz::nocap::components::Handler as _;
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let provider =
            ComponentsProvider::new(Arc::new(ComponentStore::new(dir.path().join("c"), None)));
        let peer = crate::ReqCtx {
            peer: Some(ezcap::Keypair::generate().expect("key").public()),
            ..Default::default()
        };
        let page = crate::ReqCtx {
            origin: Some("https://evil.example".to_string()),
            ..Default::default()
        };
        for cx in [peer, page] {
            assert!(provider
                .called_by(cx.clone())
                .add(greeter.clone().into(), None)
                .await
                .unwrap()
                .is_err());
            let fetched = provider
                .called_by(cx)
                .fetch("oci://ghcr.io/acme/greeter:latest".to_string())
                .await
                .unwrap();
            assert!(
                matches!(&fetched, Err(e) if e.contains("the operator's")),
                "{fetched:?}"
            );
        }
        assert!(provider
            .called_by(crate::ReqCtx::operator())
            .add(greeter.into(), None)
            .await
            .unwrap()
            .is_ok());
    }

    #[tokio::test]
    async fn installing_is_gated_by_requester() {
        use bindings::exports::icanhaz::nocap::components::Handler as _;

        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(ComponentStore::new(dir.path().join("components"), None));
        let provider = ComponentsProvider::new(store).with_install_gate(Arc::new(|p| {
            if p.id == "https://stranger.example" {
                Err(format!("{} is not an approved host", p.id))
            } else {
                Ok(())
            }
        }));
        let page = crate::ReqCtx {
            channel: None,
            origin: Some("https://stranger.example".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };
        let refused = provider
            .called_by(page.clone())
            .add(greeter.clone().into(), None)
            .await
            .unwrap()
            .unwrap_err();
        assert!(refused.contains("not an approved host"), "{refused}");
        let refused = provider
            .called_by(page)
            .fetch("oci://ghcr.io/acme/greeter:latest".to_string())
            .await
            .unwrap()
            .unwrap_err();
        assert!(refused.contains("not an approved host"), "{refused}");
        let added = provider
            .called_by(crate::ReqCtx::operator())
            .add(greeter.into(), None)
            .await
            .unwrap()
            .expect("the local user may add");
        assert!(added.hash.starts_with("sha256:"));
    }

    #[test]
    fn garbage_is_not_a_component() {
        assert!(validate(b"not wasm").is_err());
    }

    #[tokio::test]
    async fn the_shipped_passthrough_validates_and_round_trips_through_the_store() {
        let Some(bytes) = passthrough() else {
            eprintln!("filesystem_capability.wasm not built; skipping");
            return;
        };
        let info = validate(&bytes).expect("a capability component");
        assert!(info.hash.starts_with("sha256:"));
        assert!(
            info.imports
                .iter()
                .any(|i| i.starts_with("icanhaz:nocap/gate-filesystem")),
            "{:?}",
            info.imports
        );
        assert!(
            info.exports
                .iter()
                .any(|e| e.starts_with("icanhaz:nocap/filesystem")),
            "{:?}",
            info.exports
        );

        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let components = ComponentStore::new(dir.path().join("components"), Some(store));
        let added = components.add(&bytes, None).await.unwrap();
        assert_eq!(added.hash, info.hash);
        assert_eq!(components.list().await.len(), 1);
        assert_eq!(components.get(&info.hash).unwrap().len(), bytes.len());
        // Adding again is idempotent; provenance is kept once supplied.
        components.add(&bytes, None).await.unwrap();
        assert_eq!(components.list().await.len(), 1);
        let with = components
            .add(
                &bytes,
                Some(Provenance {
                    source: "https://github.com/ezco/mono".into(),
                    revision: Some("abc123".into()),
                    build: Some("cargo build --target wasm32-wasip2".into()),
                    builder: None,
                }),
            )
            .await
            .unwrap();
        assert_eq!(
            with.provenance.as_ref().map(|p| p.source.as_str()),
            Some("https://github.com/ezco/mono")
        );
        assert!(!with.reproducible);
        let again = components.add(&bytes, None).await.unwrap();
        assert_eq!(again.provenance, with.provenance);
        assert_eq!(components.list().await.len(), 1);
        assert!(components.remove(&info.hash).await.unwrap());
        assert!(components.get(&info.hash).is_err());
        assert!(components.list().await.is_empty());
    }
}
