// SPDX-License-Identifier: AGPL-3.0-only
//! One-call daemon bring-up, shared by the headless `icanhazd` binary and the
//! native (Tauri) app. Seeds the demo jail, builds every capability provider against
//! a shared grant store + consent, generates (or loads) the WebTransport identity,
//! and serves the whole NoCap surface over WebSocket + WebTransport until a transport
//! errors.
//!
//! The shared stores + [`Consent`] are passed in (not built here) so a caller — the
//! native app in particular — can also hold them: the tray/audit view lists the same
//! `grants`, and the app injects its own native consent surface.

use core::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use anyhow::Context as _;
use tokio::net::TcpListener;

use crate::broker::{BrokerProvider, Consent, GrantStore, Hosts, Pairings};
use crate::configuration::{Declared, Instance, Registry, UserInput};
use crate::configuration_serve::ConfigurationProvider;
use crate::process::ProcessProvider;
use crate::providers::Providers;
use crate::serve::{
    serve_iroh_all, serve_local_all, serve_websocket_all, serve_webtransport_all,
    CapabilitiesServe, ComponentsServe, Daemon, WsAccess,
};
use crate::store::Store;
use crate::terminal::TerminalProvider;
use crate::watch::WatchProvider;
use crate::workspace::WorkspaceProvider;
use crate::AppSessions;
use icanhaz_broker::applications::Applications;

/// Whether a bind variable (`ICANHAZ_WS_BIND`, `ICANHAZ_WT_BIND`) says "do
/// not listen": the one rule `icanhazd` and the tray share.
pub fn bind_is_off(value: &str) -> bool {
    matches!(value, "none" | "off" | "0")
}

/// Where the daemon binds and finds its bits.
pub struct DaemonConfig {
    /// WebSocket bind, e.g. `127.0.0.1:7777` (`127.0.0.1:0`: a free port,
    /// reported through `ready`). `None` serves no WebSocket.
    pub ws_bind: Option<String>,
    /// A Unix domain socket to serve the same WebSocket on (Unix only):
    /// what a daemon a native application starts for itself listens on, so
    /// only that user can reach it (the socket is made `0600`; its directory
    /// should be `0700`). `None` serves none.
    pub ws_unix: Option<PathBuf>,
    /// WebTransport bind, e.g. `127.0.0.1:7778`. `None` serves none.
    pub wt_bind: Option<SocketAddr>,
    /// The jail: the directory filesystem grants are rooted under.
    pub root: std::path::PathBuf,
    /// Where the shipped capability components are read from at start:
    /// `None` (the default) for the bytes embedded in this binary
    /// ([`crate::shipped`]); a directory laid out as the source tree
    /// (`<dir>/<name>/target/wasm32-wasip2/release/<name>_capability.wasm`)
    /// to use other builds without rebuilding the daemon
    /// (`$ICANHAZ_CAPABILITIES_DIR`, [`crate::shipped::dir_from_env`]).
    pub capabilities_dir: Option<std::path::PathBuf>,
    /// Serve the daemon's own OCI registry here (`ICANHAZ_REGISTRY_BIND`);
    /// `None` serves none.
    pub registry_bind: Option<SocketAddr>,
    /// WebTransport TLS: PEM cert/key paths; a self-signed cert is generated if either
    /// is absent.
    pub cert: Option<String>,
    pub key: Option<String>,
    /// Human-legible consent mode, for the startup banner.
    pub consent_label: String,
    /// Also serve over iroh (the peer path). The endpoint's id *is* the
    /// broker's identity: the same key signs certificates and authenticates
    /// the QUIC handshake, so a certificate's issuer is its locator.
    pub iroh: bool,
    /// Where the iroh endpoint binds (`ICANHAZ_IROH_BIND`): one address, an
    /// interface or a fixed port; `None` binds any.
    pub iroh_bind: Option<SocketAddr>,
    /// Cancelled to stop the daemon in order: its iroh endpoint is closed
    /// first (so remote applications learn at once rather than at their
    /// idle timeout), then [`run`] returns. `None`: it runs until dropped.
    pub shutdown: Option<tokio_util::sync::CancellationToken>,
    /// Seed the demo tree under `root` (a file inside the jail, one outside,
    /// a small crate). The standalone daemon does, for the browser demo; an
    /// embedded one does not.
    pub seed_demo: bool,
    /// Print the startup banner to stderr.
    pub banner: bool,
    /// Let browser pages in on the WebSocket port (see
    /// [`crate::serve::WsAccess::browsers`]).
    pub browsers: bool,
    /// In-memory transports, each served with every invocation from the
    /// application it names (see [`crate::serve::serve_local_all`]).
    pub local: Vec<LocalServe>,
    /// Told where the daemon can be reached once it is serving.
    pub ready: Option<tokio::sync::oneshot::Sender<Ready>>,
    /// Which application each WebSocket connection was established as;
    /// shared with whatever binds them (the authenticated handshake).
    pub app_sessions: AppSessions,
    /// Native applications registered from configuration
    /// (`ICANHAZ_APPLICATION=<name>=<public key>,…`): known without a
    /// prompt, and not persisted, so the configuration stays the authority.
    pub applications: Vec<(String, icanhaz_client::ApplicationKey)>,
    /// The configured applications allowed to bind over iroh
    /// (`ICANHAZ_APPLICATION=<name>=<key>,remote`); every other one is
    /// local-only.
    pub remote_applications: Vec<String>,
    /// The key each configured application's key succeeds
    /// (`ICANHAZ_APPLICATION=<name>=<key>,succeeds:<old key>`): a
    /// registration stored under the old key goes on under the new one, its
    /// grants and declarations kept, where another stored key's is revoked.
    pub succeeding_applications: Vec<(String, icanhaz_client::ApplicationKey)>,
    /// Who this daemon is, when it is the user's daemon (`icanhazd` run by
    /// a person or a unit, the tray: [`crate::install_record::ICANHAZD`],
    /// [`crate::install_record::TRAY`]): it then writes the install record
    /// beside its Unix socket each time it starts serving it
    /// ([`crate::install_record`]). `None` for a child (one an application
    /// starts for itself, which lives and dies with it) and an in-memory
    /// daemon: neither is an install.
    pub install_record: Option<&'static str>,
}

/// One in-memory transport the daemon serves.
pub struct LocalServe {
    /// The application every invocation on it is from.
    pub app: String,
    /// The daemon half of the embedder's `icanhaz_client::local_pair()`.
    pub listener: icanhaz_client::LocalListener,
}

/// What a started daemon tells its embedder.
#[derive(Clone, Debug)]
pub struct Ready {
    /// Where the WebSocket port was bound, if one was.
    pub ws: Option<SocketAddr>,
    /// The Unix domain socket the WebSocket is served on, if one is.
    pub unix: Option<PathBuf>,
    /// The broker's public key: what certificates are issued under, and
    /// what a client that started this daemon can pin.
    pub identity: ezcap::PublicKey,
}

impl DaemonConfig {
    /// A daemon for a native application to embed or start: its data under
    /// `data_dir` (the jail at `<data_dir>/root`), no WebTransport, no iroh,
    /// no demo seeding, no banner, no browsers, no WebSocket until the
    /// embedder names a bind, and configuration for applications only.
    /// Consent is the embedder's [`Consent`].
    pub fn embedded(data_dir: &Path, capabilities_dir: Option<PathBuf>) -> Self {
        Self {
            ws_bind: None,
            ws_unix: None,
            wt_bind: None,
            root: data_dir.join("root"),
            capabilities_dir,
            registry_bind: None,
            cert: None,
            key: None,
            consent_label: String::new(),
            iroh: false,
            iroh_bind: None,
            shutdown: None,
            seed_demo: false,
            banner: false,
            browsers: false,
            local: Vec::new(),
            ready: None,
            app_sessions: AppSessions::new(),
            applications: Vec::new(),
            remote_applications: Vec::new(),
            succeeding_applications: Vec::new(),
            install_record: None,
        }
    }
}

/// Parse `ICANHAZ_APPLICATION`: `<name>=<public key>`, comma-separated for
/// several, each optionally followed by flags: `,remote` (allowed to bind
/// over iroh, from another machine; default local-only) and
/// `,succeeds:<old key>` (the key it replaces, whose stored registration it
/// goes on with): `proxy=<key>,remote,notes=<key>,succeeds:<key>`. A key is
/// Ed25519 or SLH-DSA (`slh-dsa-sha2-128f:…`; see
/// [`icanhaz_client::ApplicationKey`]). Only public keys: the variable is
/// not a secret, so a process the daemon spawns learns nothing by reading
/// it.
pub fn parse_applications(
    spec: &str,
) -> anyhow::Result<Vec<(String, icanhaz_client::ApplicationKey)>> {
    Ok(parse_application_spec(spec)
        .context("read the applications")?
        .into_iter()
        .map(|entry| (entry.name, entry.key))
        .collect())
}

/// The names `ICANHAZ_APPLICATION` marks `,remote` (see
/// [`parse_applications`]).
pub fn parse_remote_applications(spec: &str) -> anyhow::Result<Vec<String>> {
    Ok(parse_application_spec(spec)
        .context("read the applications")?
        .into_iter()
        .filter(|entry| entry.remote)
        .map(|entry| entry.name)
        .collect())
}

/// The keys `ICANHAZ_APPLICATION` says its applications' keys succeed
/// (`,succeeds:<key>`; see [`parse_applications`]).
pub fn parse_succeeding_applications(
    spec: &str,
) -> anyhow::Result<Vec<(String, icanhaz_client::ApplicationKey)>> {
    Ok(parse_application_spec(spec)
        .context("read the applications")?
        .into_iter()
        .filter_map(|entry| entry.succeeds.map(|previous| (entry.name, previous)))
        .collect())
}

/// One application `ICANHAZ_APPLICATION` names, with its flags.
struct ApplicationEntry {
    name: String,
    key: icanhaz_client::ApplicationKey,
    remote: bool,
    succeeds: Option<icanhaz_client::ApplicationKey>,
}

fn parse_application_spec(spec: &str) -> anyhow::Result<Vec<ApplicationEntry>> {
    let mut entries: Vec<ApplicationEntry> = Vec::new();
    for entry in spec.split(',').map(str::trim).filter(|e| !e.is_empty()) {
        if !entry.contains('=') {
            let last = entries
                .last_mut()
                .with_context(|| format!("`{entry}` follows no application"))?;
            if entry == "remote" {
                last.remote = true;
            } else if let Some(previous) = entry.strip_prefix("succeeds:") {
                anyhow::ensure!(last.succeeds.is_none(), "`{}` succeeds two keys", last.name);
                last.succeeds = Some(
                    previous
                        .trim()
                        .parse()
                        .with_context(|| format!("the key `{}` succeeds", last.name))?,
                );
            } else {
                anyhow::bail!(
                    "`{entry}` is neither `<name>=<public key>` nor a flag (`remote`, \
                     `succeeds:<public key>`)"
                );
            }
            continue;
        }
        let (name, key) = entry
            .split_once('=')
            .with_context(|| format!("`{entry}` is not `<name>=<public key>`"))?;
        icanhaz_broker::applications::valid_name(name.trim())
            .map_err(|e| anyhow::anyhow!("`{name}`: {e}"))
            .context("check the application's name")?;
        let key = key
            .trim()
            .parse()
            .with_context(|| format!("the public key for `{name}`"))?;
        entries.push(ApplicationEntry {
            name: name.trim().to_string(),
            key,
            remote: false,
            succeeds: None,
        });
    }
    Ok(entries)
}

/// Seed the demo tree under `root`: one file inside the jail, one outside, plus a
/// minimal Cargo crate so a native LSP (rust-analyzer) has a real workspace when the
/// browser edits Rust under the grant.
fn seed_jail(root: &Path) -> anyhow::Result<()> {
    std::fs::create_dir_all(root.join("jail")).context("create demo root")?;
    std::fs::write(root.join("jail/hello.txt"), b"hello from inside the jail\n")?;
    std::fs::create_dir_all(root.join("jail/src")).context("create jail crate")?;
    std::fs::write(
        root.join("jail/Cargo.toml"),
        b"[package]\nname = \"jail-demo\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[workspace]\n",
    )?;
    std::fs::write(
        root.join("jail/src/main.rs"),
        "fn main() {\n    println!(\"edit me over wRPC — rust-analyzer runs on the host\");\n}\n"
            .as_bytes(),
    )?;
    std::fs::write(root.join("secret.txt"), b"this file is OUTSIDE the jail\n")?;
    Ok(())
}

/// The daemon's durable services: the store (declared configuration + per-owner
/// state) and everything configured through it. Built by the caller with
/// [`Services::open`] so the native app can hold it too: its settings surface
/// lists and edits the same configuration the capabilities read.
#[derive(Clone)]
pub struct Services {
    /// `None` when the store could not be opened: the daemon still runs, with
    /// providers from the environment only and no persisted budgets.
    pub store: Option<Store>,
    /// Where the store, its components and the identity file live.
    pub data_dir: PathBuf,
    pub providers: Arc<Providers>,
    /// The broker's signing key: persisted in the store (`broker/identity`)
    /// so certificates outlive a restart; ephemeral without one.
    pub identity: ezcap::Keypair,
    /// Everything declared on this machine: the daemon's own schemas and the
    /// ones other local hosts registered over `icanhaz:nocap/configuration`.
    pub registry: Arc<Registry>,
    /// Capability components by hash (`<store dir>/components/`).
    pub components: Arc<crate::components::ComponentStore>,
    /// How this daemon signs in to other registries (`registries/<host>`).
    pub credentials: Arc<crate::fetch::Credentials>,
    /// The credential this daemon's own registry requires (`registry`).
    pub registry_access: Arc<crate::registry::RegistryAccess>,
    /// The registered native applications, once [`run`] has built them: the
    /// tray lists and removes them through this.
    pub applications: Arc<std::sync::OnceLock<Applications>>,
}

impl Services {
    /// Open the default store (warning, not failing, when it cannot be) and
    /// load everything configured through it.
    pub async fn open() -> Self {
        let store = match Store::open(Store::default_path()).await {
            Ok(store) => Some(store),
            Err(e) => {
                tracing::warn!(error = %e, "store unavailable; running without persistence");
                None
            }
        };
        Self::with_store(store).await
    }

    /// Open the store at `<dir>/icanhaz.db`, with its components beside it
    /// (`<dir>/components`): a daemon an application embeds or starts, kept
    /// apart from the user's own. The key is `source`'s, or with `None` found
    /// as [`Store::open`] finds it (`$ICANHAZ_DB_KEY`, the keychain, a key
    /// file in `dir`). Unlike [`Services::open`], a store that will not open
    /// is an error: an embedder asked for this one.
    pub async fn open_in(dir: &Path, source: Option<&ezdb::KeySource>) -> anyhow::Result<Self> {
        std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
        let path = dir.join("icanhaz.db");
        let store = match source {
            Some(source) => Store::open_with(&path, source).await,
            None => Store::open(&path).await,
        }
        .with_context(|| format!("open the store in {}", dir.display()))?;
        Ok(Self::with_store_in(Some(store), dir.join("components")).await)
    }

    pub async fn with_store(store: Option<Store>) -> Self {
        let components_dir = Store::default_path()
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default()
            .join("components");
        Self::with_store_in(store, components_dir).await
    }

    async fn with_store_in(store: Option<Store>, components_dir: PathBuf) -> Self {
        let providers = Arc::new(Providers::load(store.clone()).await);
        let identity = match &store {
            Some(store) => load_identity(store).await,
            None => None,
        };
        let identity = identity.unwrap_or_else(|| {
            tracing::warn!("broker identity is ephemeral: certificates will not survive a restart");
            ezcap::Keypair::generate().unwrap_or_else(|e| panic!("no randomness: {e}"))
        });
        // The data directory: the store's, which holds the components too.
        let data_dir = components_dir
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        // The public half where a local application reads it to pin, before
        // it connects (re-review D1: no blind first use). Only a persisted
        // identity: an ephemeral one is nothing to pin.
        if store.is_some() {
            if let Err(e) = write_identity_file(&data_dir, &identity.public()) {
                tracing::warn!(error = %format!("{e:#}"), "could not write the identity file");
            }
        }
        let registry = Arc::new(Registry::new(store.clone(), Self::declared()));
        let components = Arc::new(crate::components::ComponentStore::new(
            components_dir,
            store.clone(),
        ));
        let credentials = crate::fetch::Credentials::shared();
        let registry_access = crate::registry::RegistryAccess::shared();
        if let Some(store) = &store {
            credentials.reload(store).await;
            registry_access.reload(store).await;
        }
        Self {
            store,
            data_dir,
            providers,
            identity,
            registry,
            components,
            credentials,
            registry_access,
            applications: Arc::new(std::sync::OnceLock::new()),
        }
    }

    /// Every configuration the daemon's own capabilities declare.
    pub fn declared() -> Vec<Declared> {
        vec![
            Providers::declared(),
            crate::fetch::Credentials::declared(),
            crate::registry::RegistryAccess::declared(),
            crate::annotate::declared(),
        ]
    }

    /// The wRPC provider other local hosts declare through.
    pub fn configuration_provider(&self) -> ConfigurationProvider {
        let providers = Arc::clone(&self.providers);
        let store = self.store.clone();
        let credentials = Arc::clone(&self.credentials);
        let registry_access = Arc::clone(&self.registry_access);
        ConfigurationProvider::new(Arc::clone(&self.registry)).with_changed(Arc::new(
            move |capability: String| {
                let providers = Arc::clone(&providers);
                let store = store.clone();
                let credentials = Arc::clone(&credentials);
                let registry_access = Arc::clone(&registry_access);
                Box::pin(async move {
                    reload(
                        &capability,
                        &providers,
                        store.as_ref(),
                        &credentials,
                        &registry_access,
                    )
                    .await
                })
            },
        ))
    }

    /// The wRPC provider components are added and fetched through.
    pub fn components_provider(&self) -> crate::components::ComponentsProvider {
        crate::components::ComponentsProvider::new(Arc::clone(&self.components))
    }

    /// Every declared configuration (the daemon's and other hosts') with its
    /// configured instances, secrets masked. Without a store, each schema
    /// lists no instances.
    pub async fn configuration(&self) -> anyhow::Result<Vec<(Declared, Vec<Instance>)>> {
        self.registry.configuration().await
    }

    /// Create or update one configured instance of `capability`'s schema, then
    /// let that capability pick the change up.
    pub async fn configure(
        &self,
        capability: &str,
        instance: &str,
        inputs: &[UserInput],
    ) -> anyhow::Result<()> {
        self.registry
            .configure(capability, instance, inputs)
            .await?;
        self.reload(capability).await;
        Ok(())
    }

    /// Remove one configured instance. `Ok(false)` if there was none.
    pub async fn unconfigure(&self, capability: &str, instance: &str) -> anyhow::Result<bool> {
        let (_, removed) = self.registry.unconfigure(capability, instance).await?;
        self.reload(capability).await;
        Ok(removed)
    }

    /// The capabilities that cache their configuration re-read it here.
    async fn reload(&self, capability: &str) {
        reload(
            capability,
            &self.providers,
            self.store.as_ref(),
            &self.credentials,
            &self.registry_access,
        )
        .await
    }
}

/// The capabilities that cache their configuration re-read it here, after
/// the tray or the command line changed it.
async fn reload(
    capability: &str,
    providers: &Arc<Providers>,
    store: Option<&Store>,
    credentials: &Arc<crate::fetch::Credentials>,
    registry_access: &Arc<crate::registry::RegistryAccess>,
) {
    match capability {
        "inference" => providers.reload().await,
        "registries" => {
            if let Some(store) = store {
                credentials.reload(store).await;
            }
        }
        "registry" => {
            if let Some(store) = store {
                registry_access.reload(store).await;
            }
        }
        _ => {}
    }
}

/// The Unix domain socket a daemon serves in its data directory.
pub const UNIX_SOCKET: &str = icanhaz_client::home::SOCKET;

/// The data directory a daemon with no other told uses: the store's
/// (`~/.icanhaz`, or the directory of `$ICANHAZ_DB`).
pub fn default_data_dir() -> PathBuf {
    // The one rule every program shares (`icanhaz_client::home`), and the
    // directory of `Store::default_path()`.
    icanhaz_client::home::default_home()
}

/// Where a daemon with its data in `data_dir` serves its Unix socket:
/// `$ICANHAZ_WS_UNIX` when set (`none` serves none), else
/// `<data_dir>/icanhazd.sock`, beside its TCP listener. A local application
/// (an application) reaches it there by `unix:<path>`, which only this user can
/// open and nobody can relay (re-review D2); the identity file it pins is in
/// the same directory. None where there are no Unix sockets.
pub fn unix_socket_for(data_dir: &Path) -> Option<PathBuf> {
    if !cfg!(unix) {
        return None;
    }
    match std::env::var_os("ICANHAZ_WS_UNIX") {
        Some(v) if matches!(v.to_str(), Some("none" | "off" | "0")) => None,
        Some(path) => Some(PathBuf::from(path)),
        None => Some(data_dir.join(UNIX_SOCKET)),
    }
}

/// Write the daemon's public identity to `<dir>/identity.pub`
/// ([`icanhaz_client::session::IDENTITY_FILE`]): `0600` in a `0700`
/// directory, written aside and renamed so a reader never sees half of it.
/// The file is what a local application pins before it ever connects, and
/// what `icanhaz identity` prints.
pub fn write_identity_file(dir: &Path, identity: &ezcap::PublicKey) -> anyhow::Result<()> {
    std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .with_context(|| format!("restrict {} to its owner", dir.display()))?;
    }
    let path = dir.join(icanhaz_client::session::IDENTITY_FILE);
    let aside = dir.join(format!(".{}.new", icanhaz_client::session::IDENTITY_FILE));
    {
        use std::io::Write as _;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut file = options
            .open(&aside)
            .with_context(|| format!("create {}", aside.display()))?;
        writeln!(file, "{identity}").with_context(|| format!("write {}", aside.display()))?;
        file.sync_all()
            .with_context(|| format!("sync {}", aside.display()))?;
    }
    std::fs::rename(&aside, &path).with_context(|| format!("replace {}", path.display()))?;
    Ok(())
}

/// The broker's persisted signing key, generated on first run. Lives in the
/// generic state table under the `broker` owner, like any other capability's
/// durable state.
async fn load_identity(store: &Store) -> Option<ezcap::Keypair> {
    match store.state_get("broker", "identity").await {
        Ok(Some(bytes)) => {
            let seed: Option<[u8; 32]> = bytes.try_into().ok();
            match seed {
                Some(seed) => return Some(ezcap::Keypair::from_bytes(&seed)),
                None => tracing::warn!("stored broker identity is malformed; regenerating"),
            }
        }
        Ok(None) => {}
        Err(e) => {
            tracing::warn!(error = %e, "could not read the broker identity");
            return None;
        }
    }
    let key = ezcap::Keypair::generate().ok()?;
    if let Err(e) = store.state_set("broker", "identity", &key.to_bytes()).await {
        tracing::warn!(error = %e, "could not persist the broker identity");
        return None;
    }
    Some(key)
}

/// The applications registry: the configured ones, then what the store
/// holds, restored **before** the grants, so a persisted grant of a provided
/// kind finds its declaration's environment (and one whose declaration is
/// gone is dropped); then grants of applications no longer registered are
/// revoked and the declarations no grant names any more go.
/// The key an in-process application is registered under. It is never used
/// to prove anything (the in-memory transport names its application, no
/// handshake): it exists because a registration has one, and it is derived
/// from the broker's own secret so it is the same at every start (a changed
/// key would be a removal, revoking what the application held), and nobody
/// outside this process can prove it over a socket.
fn in_process_key(broker: &ezcap::Keypair, app: &str) -> ezcap::PublicKey {
    use sha2::Digest as _;
    let mut h = sha2::Sha256::new();
    h.update(b"icanhaz in-process application\0");
    h.update(broker.to_bytes());
    h.update(app.as_bytes());
    let seed: [u8; 32] = h.finalize().into();
    ezcap::Keypair::from_bytes(&seed).public()
}

async fn build_applications(
    broker: BrokerProvider,
    sessions: icanhaz_broker::AppSessions,
    configured: &[(String, icanhaz_client::ApplicationKey)],
    remote: &[String],
    succeeding: &[(String, icanhaz_client::ApplicationKey)],
    grants: &Arc<Mutex<GrantStore>>,
    store: Option<&Store>,
) -> Applications {
    let applications = Applications::new(broker, sessions);
    for (name, key) in configured {
        let succeeds = succeeding
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, previous)| *previous);
        let configured =
            applications.configure_application(name, *key, remote.contains(name), succeeds);
        if let Err(e) = configured {
            tracing::warn!(error = %e, %name, "configured application refused");
        }
    }
    if let Some(store) = store {
        applications.restore(store).await;
        // Certified grants (and their sturdy references) and application
        // grants come back; then what an application no longer registered
        // (or registered under another key) held is revoked.
        GrantStore::restore(grants, store).await;
        if let Err(err) = applications.settle().await {
            tracing::warn!(%err, "revoking unregistered applications' grants: a write did not land");
        }
    }
    applications
}

/// Bring the whole NoCap surface up and serve it until a transport errors. `grants`,
/// `pairings`, `consent` and `services` are supplied by the caller (see the module docs).
pub async fn run(
    config: DaemonConfig,
    grants: Arc<Mutex<GrantStore>>,
    pairings: Arc<Mutex<Pairings>>,
    hosts: Arc<Mutex<Hosts>>,
    consent: Consent,
    services: Services,
) -> anyhow::Result<()> {
    if config.seed_demo {
        seed_jail(&config.root).context("seed the demo jail")?;
    } else {
        std::fs::create_dir_all(&config.root)
            .with_context(|| format!("create the jail root {}", config.root.display()))?;
    }

    // Every capability shares one grant store: a token from `broker.request` is the
    // same one fs + terminal validate. `hosts` gates which origins may even prompt.
    let broker =
        BrokerProvider::new(grants.clone(), consent, pairings.clone()).with_hosts(hosts.clone());
    let terminal = TerminalProvider::new(grants.clone());
    let process = ProcessProvider::new(grants.clone());
    let workspace = WorkspaceProvider::new(config.root.clone(), grants.clone());
    let watch = WatchProvider::new(config.root.clone(), grants.clone());
    // One gate for configuration on every daemon, owned or not (see
    // `configuration_serve`): an application session for its own
    // declarations, a `configuration` grant for the daemon's.
    let configuration = services
        .configuration_provider()
        .with_grants(grants.clone());
    let components = services.components_provider();
    let registry_store = services.store.clone();
    let Services {
        providers,
        identity: broker_key,
        store,
        ..
    } = services;
    grants.lock().unwrap().set_identity(broker_key.clone());
    // The connection → application table: one instance, the configuration's,
    // shared by the transports (which read it for every invocation's
    // context and forget a closed socket) and the applications provider
    // (whose `prove` binds a socket in it).
    let sessions = config.app_sessions.clone();
    // Pairings and the hosts allowlist live in the store from here on (their
    // legacy JSON files are imported once, then removed).
    if let Some(store) = &store {
        Pairings::restore(&pairings, store)
            .await
            .context("attach the pairings to the store")?;
        Hosts::restore(&hosts, store).await;
    }

    let iroh_ep = if config.iroh {
        match crate::iroh::bind_endpoint(&broker_key, config.iroh_bind).await {
            Ok(ep) => Some(ep),
            Err(e) => {
                tracing::warn!(error = %e, "iroh endpoint unavailable; serving WebSocket + WebTransport only");
                None
            }
        }
    } else {
        None
    };
    let mut broker = broker;
    let mut process = process;
    let mut inference = crate::inference::InferenceProvider::new(grants.clone(), providers.clone());
    let mut remotes = None;
    if let Some(ep) = &iroh_ep {
        let peers = crate::remote::Remotes::new(ep.clone());
        let locator = crate::remote::locator_of(ep, &broker_key.public());
        grants.lock().unwrap().set_locator(locator);
        broker = broker.with_remote(Arc::new(peers.clone()));
        process = process.with_remotes(peers.clone());
        inference = inference.with_remotes(peers.clone());
        remotes = Some(peers);
    }
    // Components fetched from an OCI registry or from a peer land in the
    // store with their source as provenance.
    let fetcher = crate::fetch::Fetcher::shared(remotes, Arc::clone(&services.credentials));
    // The raw host layer every shipped component imports: the gate over the
    // grant store, and the providers' native implementations.
    let (inference_complete, inference_models) = inference.native_for_grants();
    // Component state and settings (`icanhaz:nocap/state`, `settings`): rows
    // in the store, owners resolved from grants, expired rows swept daily.
    let owned_state = store.clone().map(|db| {
        Arc::new(crate::owned_state::OwnedState::new(
            db,
            Arc::clone(&services.components),
            Some(Arc::clone(&services.registry)),
        ))
    });
    if let Some(owned) = &owned_state {
        owned.spawn_sweeper();
    }
    let raw = Arc::new(crate::raw::Raw {
        grants: grants.clone(),
        spawn: Some(process.native_for_grants()),
        terminal: Some(terminal.native_for_grants()),
        watch: Some(watch.native_for_grants()),
        root: Some(workspace.native_for_grants()),
        open_root: Some(workspace.native_open_root()),
        complete: Some(inference_complete),
        models: Some(inference_models),
        state: owned_state,
    });
    // The shipped capability components: embedded in this binary, or read
    // from the directory the operator named (`crate::shipped`); registered in
    // the store (so a chain or a novel component can be composed with them
    // by hash) and served. One that is missing is said once
    // (`shipped::load_all`) and left out: the daemon serves the others. A
    // directory or an artifact that fails the trust rule (owner, mode;
    // host review 12, H6) is refused there, and the binary's bytes serve.
    let mut shipped: Vec<(String, Arc<[u8]>)> = Vec::new();
    for (name, bytes) in crate::shipped::load_all(config.capabilities_dir.as_deref()) {
        let info = match services.components.add(&bytes, None).await {
            Ok(info) => info,
            Err(e) => {
                tracing::warn!(error = %e, capability = %name, "shipped capability did not validate");
                continue;
            }
        };
        if name == crate::annotate::NAME {
            // A shipped component that provides a novel interface
            // (annotate): stored like any component and served through the
            // store's routers, but recorded as shipped under its name (the
            // owner of its state and settings) and as its interface's
            // default provider.
            services
                .components
                .register_shipped_provider(crate::annotate::NAME, &info);
            tracing::info!(hash = %info.hash, "annotate registered in the component store");
        } else {
            services.components.register_shipped(&info);
            tracing::info!(hash = %info.hash, capability = %name, "shipped capability registered in the component store");
            shipped.push((name.to_string(), bytes));
        }
    }
    // A grant provided through a chain (`via`, chosen at consent) is acquired
    // on that chain: composed here from the store, in front of the shipped
    // component providing its interface, the first time a grant names it.
    let chains: Option<crate::component_serve::ChainSource> = {
        let components = Arc::clone(&services.components);
        Some(Arc::new(move |via: Vec<String>| {
            let components = Arc::clone(&components);
            Box::pin(async move {
                tokio::task::spawn_blocking(move || components.capability_chain(&via))
                    .await
                    .context("compose capability chain")?
            })
                as std::pin::Pin<
                    Box<dyn std::future::Future<Output = anyhow::Result<Vec<u8>>> + Send>,
                >
        }))
    };
    // One registry of served handles for the whole daemon: a handle is scoped
    // to the connection that minted it, whichever transport and capability.
    let handles = crate::component_serve::Handles::new();
    let capabilities = CapabilitiesServe {
        components: shipped,
        grants: grants.clone(),
        chains,
        raw: Arc::clone(&raw),
    };
    // Novel interfaces store components provide: their admission environments
    // come from the components' own WIT, and the transports serve them
    // through shared routers.
    let components_serve = ComponentsServe::new(
        Arc::clone(&services.components),
        grants.clone(),
        Arc::clone(&raw),
        crate::component_serve::Routers::new(handles),
    );
    for info in services.components.list().await {
        crate::serve::register_component_envs_for(&services.components, &grants, &info);
    }
    // `components.add` replies only once the component's interfaces are
    // served everywhere: a page can use what it added as soon as it hears back.
    let components = components
        .with_after_add({
            let components_serve = components_serve.clone();
            Arc::new(move |info| {
                let components_serve = components_serve.clone();
                Box::pin(async move { components_serve.added(info).await })
            })
        })
        .with_fetcher(Arc::clone(&fetcher));
    // Who may put code in the store: the local user, and the hosts the human
    // approved (the same gate as asking for a grant). A component request
    // naming a provider this daemon lacks is resolved through the store
    // before it reaches the consent window.
    let components = components.with_install_gate({
        let hosts = Arc::clone(&hosts);
        Arc::new(move |principal: &crate::broker::Principal| {
            let gated = matches!(
                principal.kind,
                crate::broker::PrincipalKind::WebOrigin | crate::broker::PrincipalKind::Peer
            ) && !(matches!(principal.kind, crate::broker::PrincipalKind::Peer)
                && principal.id == "local");
            if gated && !hosts.lock().unwrap().is_allowed(&principal.id) {
                return Err(format!(
                    "{} is not an approved host: adding components is for the local user and approved hosts",
                    principal.id
                ));
            }
            Ok(())
        })
    });
    // The daemon's own registry, when a bind is configured: the store behind
    // the distribution API, gated by the `registry` credential.
    let registry_index =
        crate::registry::RegistryIndex::new(Arc::clone(&services.components), registry_store);
    // Components installed before visibility existed keep what they
    // effectively had if the operator deliberately made them available (a
    // publication in this registry), and are private otherwise. Before
    // anything is served.
    let published: std::collections::HashSet<String> = registry_index
        .published()
        .await
        .into_iter()
        .map(|p| p.hash)
        .collect();
    services.components.migrate_visibility(&published).await;
    let components = components
        .with_registry(Arc::clone(&registry_index))
        .with_grants(grants.clone());
    if let Some(bind) = config.registry_bind {
        match tokio::net::TcpListener::bind(bind).await {
            Ok(listener) => {
                let registry = crate::registry::Registry::new(
                    Arc::clone(&registry_index),
                    Arc::clone(&services.registry_access),
                );
                tokio::spawn(registry.serve(listener));
                tracing::info!(%bind, "registry serving the component store (credential required)");
            }
            Err(e) => tracing::warn!(error = %e, %bind, "registry not served: bind failed"),
        }
    }
    let broker = broker.with_components(Arc::new(components.clone()));
    // Grants come back only now, once every environment they may name is
    // registered: the shipped kinds', the store components' (above), and the
    // applications' declarations (restored first, inside). A grant whose
    // environment is missing is dropped rather than kept admitting nothing
    // in particular.
    // Every in-memory transport's application is registered as configured,
    // so its calls (`app: Some(name)`, no connection) are a registered
    // application's, and nobody else can register its name.
    let mut configured = config.applications.clone();
    for local in &config.local {
        configured.push((
            local.app.clone(),
            in_process_key(&broker_key, &local.app).into(),
        ));
    }
    let applications = build_applications(
        broker.clone(),
        sessions,
        &configured,
        &config.remote_applications,
        &config.succeeding_applications,
        &grants,
        store.as_ref(),
    )
    .await;
    let _ = services.applications.set(applications.clone());
    // The operator's `discover-models` (`icanhaz capability models`), with
    // the same providers the tray's "discover" asks.
    let asked = providers.clone();
    applications.set_discovery(Arc::new(move |backend: String| {
        let providers = asked.clone();
        Box::pin(async move {
            providers
                .discover(&backend)
                .await
                .map(|models| models.into_iter().map(|m| (m.id, m.lifecycle)).collect())
                .map_err(|e| e.to_string())
        })
    }));

    // TLS identity for WebTransport (when served): user-supplied cert/key,
    // else self-signed.
    let wt = match config.wt_bind {
        Some(bind) => {
            let identity = match (&config.cert, &config.key) {
                (Some(cert), Some(key)) => wtransport::Identity::load_pemfiles(cert, key)
                    .await
                    .with_context(|| format!("failed to load cert `{cert}` / key `{key}`"))?,
                _ => wtransport::Identity::self_signed(["localhost", "127.0.0.1", "::1"])
                    .context("failed to generate self-signed certificate")?,
            };
            Some((bind, identity))
        }
        None => None,
    };

    let ws_listener = match &config.ws_bind {
        Some(bind) => Some(
            TcpListener::bind(bind)
                .await
                .with_context(|| format!("failed to bind WebSocket on {bind}"))?,
        ),
        None => None,
    };
    let ws_addr = match &ws_listener {
        Some(l) => Some(
            l.local_addr()
                .context("read the WebSocket's bound address")?,
        ),
        None => None,
    };

    #[cfg(unix)]
    let unix_listener = match &config.ws_unix {
        Some(path) => Some(
            crate::serve::WsListener::unix(path)
                .with_context(|| format!("serve the WebSocket on {}", path.display()))?,
        ),
        None => None,
    };
    // The user's daemon says which program serves this socket, now that it
    // does: written at every start (a moved or upgraded program is named
    // afresh) and never removed (it has to outlive the run). A daemon that
    // cannot write it still serves: an application that finds no record
    // reads it as "cannot tell", an outage, which is the safe side.
    #[cfg(unix)]
    if let (Some(kind), Some(home)) = (
        config.install_record,
        config.ws_unix.as_deref().and_then(Path::parent),
    ) {
        if let Err(e) = crate::install_record::write(home, kind) {
            tracing::warn!(error = %format!("{e:#}"), "could not write the install record");
        }
    }
    #[cfg(not(unix))]
    if let Some(path) = &config.ws_unix {
        anyhow::bail!(
            "a Unix domain socket ({}) is not available on this platform",
            path.display()
        );
    }

    if config.banner {
        eprintln!(
            "icanhaz — broker (consent gate) + the shipped capabilities ({}) + the component store:",
            crate::shipped::NAMES.join(", ")
        );
        eprintln!(
            "  inference    : {} model(s) configured",
            providers.models().len()
        );
        match ws_addr {
            Some(addr) => eprintln!("  WebSocket    : ws://{addr}"),
            None => eprintln!("  WebSocket    : off"),
        }
        if let Some(path) = &config.ws_unix {
            eprintln!("  WebSocket    : unix:{}", path.display());
        }
        match &wt {
            Some((bind, identity)) => {
                let cert_hashes = identity.certificate_chain().as_slice()[0]
                    .hash()
                    .fmt(wtransport::tls::Sha256DigestFmt::BytesArray);
                eprintln!("  WebTransport : https://{bind}");
                eprintln!("  cert hashes  : {cert_hashes}");
                eprintln!(
                    "                 ^ paste into the browser demo (serverCertificateHashes)"
                );
            }
            None => eprintln!("  WebTransport : off"),
        }
        eprintln!("  identity     : {}", broker_key.public());
        match &iroh_ep {
            Some(ep) => {
                let addrs: Vec<String> = ep.addr().ip_addrs().map(ToString::to_string).collect();
                eprintln!("  iroh         : {} [{}]", ep.id(), addrs.join(", "));
            }
            None => eprintln!("  iroh         : off"),
        }
        eprintln!("  consent      : {}", config.consent_label);
        eprintln!("  root (jail)  : {}", config.root.display());
    }

    // One dispatcher behind every transport. Each transport is optional, so
    // they are collected and run together: the first to fail stops the rest.
    let mut transports: Vec<futures::future::BoxFuture<'static, anyhow::Result<()>>> = Vec::new();
    // Every connection a call forwarded to an application could go out on,
    // and the route that forwards them (`provided.md`).
    let links = crate::provided_serve::Links::default();
    let provided = crate::provided_serve::ProvidedServe::new(
        applications.clone(),
        grants.clone(),
        config.app_sessions.clone(),
        links.clone(),
        components_serve.names().clone(),
    );
    let daemon = Daemon::new(
        broker.clone(),
        applications.clone(),
        configuration.clone(),
        components.clone(),
        capabilities,
        &components_serve,
        provided,
    )
    .await
    .context("serve the daemon's capabilities")?;
    // Each transport says when it is serving; "ready" is all of them.
    let mut serving = Vec::new();
    let mut signal = || {
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        serving.push(rx);
        Some(tx)
    };
    #[cfg(unix)]
    if let Some(listener) = unix_listener {
        transports.push(Box::pin(serve_websocket_all(
            listener,
            WsAccess {
                browsers: config.browsers,
                sessions: config.app_sessions.clone(),
                links: links.clone(),
            },
            daemon.clone(),
            signal(),
        )));
    }
    if let Some(listener) = ws_listener {
        transports.push(Box::pin(serve_websocket_all(
            listener.into(),
            WsAccess {
                browsers: config.browsers,
                sessions: config.app_sessions.clone(),
                links: links.clone(),
            },
            daemon.clone(),
            signal(),
        )));
    }
    if let Some((bind, identity)) = wt {
        transports.push(Box::pin(serve_webtransport_all(
            bind,
            identity,
            config.browsers,
            daemon.clone(),
            signal(),
        )));
    }
    let iroh_to_close = iroh_ep.clone();
    let shutdown = config.shutdown.clone();
    if let Some(ep) = iroh_ep {
        transports.push(Box::pin(serve_iroh_all(
            ep,
            daemon.clone(),
            config.app_sessions.clone(),
            signal(),
        )));
    }
    for LocalServe { app, listener } in config.local {
        transports.push(Box::pin(serve_local_all(
            listener,
            app,
            daemon.clone(),
            signal(),
        )));
    }
    if transports.is_empty() {
        // Nothing to serve on: an embedder with no transport is a
        // configuration mistake, not a daemon to keep running.
        anyhow::bail!("no transport configured: name a WebSocket bind or a local listener");
    }
    // Ready once every transport has its handlers registered and accepts.
    if let Some(ready) = config.ready {
        let identity = broker_key.public();
        let unix = config.ws_unix.clone();
        transports.push(Box::pin(async move {
            for rx in serving {
                // A transport that failed before serving drops its sender;
                // its error ends `try_join_all` below, so nothing waits here.
                if rx.await.is_err() {
                    return Ok(());
                }
            }
            let _ = ready.send(Ready {
                ws: ws_addr,
                unix,
                identity,
            });
            Ok(())
        }));
    }
    let served = futures::future::try_join_all(transports);
    let Some(shutdown) = shutdown else {
        served.await.context("serve the daemon's transports")?;
        return Ok(());
    };
    tokio::select! {
        res = served => {
            res.context("serve the daemon's transports")?;
        }
        () = shutdown.cancelled() => {
            // Close the iroh endpoint while the runtime still runs: each
            // remote peer is told the connection is closed, instead of
            // finding out at its idle timeout.
            if let Some(ep) = iroh_to_close {
                if tokio::time::timeout(std::time::Duration::from_secs(1), ep.close())
                    .await
                    .is_err()
                {
                    tracing::debug!("the iroh endpoint did not close within a second");
                }
            }
        }
    }
    Ok(())
}
