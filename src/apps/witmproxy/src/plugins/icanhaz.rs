// SPDX-License-Identifier: AGPL-3.0-only
//! icanhaz, as witmproxy uses it: install-time consent and plugin
//! configuration, both decided and edited at the daemon.
//!
//! **Consent.**
//! A plugin's manifest says what it *wants* (its capabilities and the scopes
//! it proposes); whether it *gets* them is a human's decision. With an
//! icanhaz daemon configured (`--plugins-icanhaz`), every wanted capability
//! is put to the human there, where every other grant on the machine is
//! decided: the kind by path, the scope as sentences, the reason from the
//! manifest. The human may append clauses. icanhaz issues nothing; the
//! approved scope comes back and witmproxy enforces it in its own grant
//! store, type-checking it against the capability's interface as it does
//! any scope.
//!
//! Without a daemon (`off`), every wanted capability is granted as
//! proposed: a single-user proxy that trusts what it installs.
//!
//! **Configuration.** A plugin's manifest declares its settings as an
//! `ezco:ezcap/forms` schema. With a daemon, witmproxy declares that schema
//! there (`icanhaz:nocap/configuration`), the tray app (or `icanhaz config`)
//! renders the form beside every other capability's, the values land in the
//! daemon's store, and witmproxy reads them back, polling the revision so an
//! edit reaches the plugin on its next event. Without one, the values come
//! from witmproxy's own database as before.
//!
//! **Who witmproxy is.** witmproxy has an Ed25519 key pair of its own
//! ([`application_key`]), kept as a `0600` file in its data directory beside
//! the CA's private key. A daemon knows witmproxy by that key's public half
//! (a child is told it at start), and every socket witmproxy opens proves it
//! (`applications.hello`/`prove`) against the daemon identity witmproxy
//! pinned, before anything else is sent: a process squatting on the
//! daemon's address gets nothing and is believed in nothing.
//!
//! **Where the daemon is** does not matter here: [`Icanhaz`] is one
//! [`Client`], whichever transport it rides ([`start`] picks it from the
//! mode, and [`crate::plugins::icanhaz_daemon`] runs the daemons witmproxy
//! owns). Every call is bounded by a deadline, so a daemon that is not
//! there, has gone, or stalls is an error the caller handles, never a wait
//! on the proxy's path.

use std::path::Path;
use std::time::Duration;

use anyhow::{Context as _, Result};
use icanhaz_broker::broker::denied_text;
use icanhaz_client::bindings::broker::ezco::ezcap::types::{Capability, Scope};
use icanhaz_client::{CONTROL_DEADLINE, Client, broker as client, configuration};
use tracing::{info, warn};

use crate::config::IcanhazOptions;
use crate::plugins::capabilities::Capability as PluginCapability;
use crate::plugins::icanhaz_daemon::{self as daemons, ConsentMode, Daemon, Mode};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::CapabilityKind;
use crate::wasm::bindgen::{ActualInput, InputSchema, InputType, UserInput};

/// How long a consent question may wait for its answer: past the broker's
/// own two minutes for a human at the approval surface, so the broker's
/// refusal, not our deadline, is what a human who walked away produces.
const CONSENT_DEADLINE: Duration = Duration::from_secs(130);

/// witmproxy's handle on the icanhaz daemon, wherever it runs. Cheap to clone.
/// witmproxy is an application at that daemon (in-process, or by its key on
/// every socket), so plugin settings live there.
#[derive(Clone, Debug)]
pub struct Icanhaz {
    client: Client,
}

/// A configured daemon: the handle, and the daemon itself when witmproxy
/// owns it (embedded, child), to stop on shutdown.
pub struct Running {
    pub icanhaz: Icanhaz,
    pub daemon: Option<Daemon>,
}

/// What tests set when they bring a daemon up through [`start`]: the store
/// key, so no test touches the machine's keychain.
#[derive(Clone, Debug, Default)]
pub(crate) struct StartOverrides {
    pub(crate) db_key: Option<String>,
}

/// Bring up what `--plugins-icanhaz` names: nothing for `off`, a client for
/// a URL (connected on first use, so a daemon not running yet is not fatal
/// here), or the daemon itself, with its data under `instance_root/icanhaz`
/// unless `--plugins-icanhaz-dir` says otherwise.
pub async fn start(options: &IcanhazOptions, instance_root: &Path) -> Result<Option<Running>> {
    start_with(options, instance_root, &StartOverrides::default()).await
}

// ==============================================================================
// witmproxy's key
// ==============================================================================

/// The file holding witmproxy's application key, in its data directory.
pub const APPLICATION_KEY_FILE: &str = "icanhaz-application.key";

/// How long start-up waits for the first session with an owned daemon: it
/// answers at once when it is there.
const SESSION_DEADLINE: Duration = Duration::from_secs(10);

/// witmproxy's application key pair: read from
/// `<instance root>/icanhaz-application.key`, generated there (`0600`) on
/// first use.
///
/// Why a file and not the database: witmproxy's encrypted database has no
/// place for a secret of its own (its tables are plugins, their settings
/// and tenants), `start` runs where no database is open (`witm plugin add`
/// falls back to it), and the CA's private key, which can already mint
/// certificates every browser here trusts, is a `0600` file in the same
/// directory: this key adds no new kind of exposure. Only the public half
/// ever leaves the file (to a child's environment, to a tray at
/// registration).
pub fn application_key(instance_root: &Path) -> Result<ezcap::Keypair> {
    let path = instance_root.join(APPLICATION_KEY_FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) => {
            // An existing key file is kept to its owner, whoever made it.
            crate::util::fs_secure::restrict_file(&path)
                .with_context(|| format!("restrict {}", path.display()))?;
            let seed = hex::decode(text.trim())
                .ok()
                .and_then(|bytes| <[u8; 32]>::try_from(bytes).ok())
                .with_context(|| format!("{} is not a key (64 hex digits)", path.display()))?;
            Ok(ezcap::Keypair::from_bytes(&seed))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(instance_root)
                .with_context(|| format!("create {}", instance_root.display()))?;
            let key = ezcap::Keypair::generate()
                .map_err(|e| anyhow::anyhow!("{e}"))
                .context("generate witmproxy's application key")?;
            write_new_secret(&path, hex::encode(key.to_bytes()).as_bytes())
                .with_context(|| format!("write {}", path.display()))?;
            info!(
                path = %path.display(),
                fingerprint = %icanhaz_client::session::fingerprint(&key.public()),
                "generated witmproxy's icanhaz application key"
            );
            Ok(key)
        }
        Err(err) => Err(err).with_context(|| format!("read {}", path.display())),
    }
}

/// Create `path` with `contents`, `0600` from the first byte on Unix, and
/// never over an existing file (two starts racing keep the first key).
fn write_new_secret(path: &Path, contents: &[u8]) -> Result<()> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .with_context(|| format!("create {}", path.display()))?;
    file.write_all(contents)
        .with_context(|| format!("write {}", path.display()))?;
    file.sync_all()
        .with_context(|| format!("sync {}", path.display()))?;
    Ok(())
}

// ==============================================================================
// A daemon somebody else runs
// ==============================================================================

/// The daemon identities witmproxy pinned, by address, beside its key.
pub const PINS_FILE: &str = "icanhaz-pins.json";

/// What witmproxy says when it registers at a daemon it does not own: the
/// tray shows it, with witmproxy's key's fingerprint, at consent.
const REGISTER_REASON: &str = "witmproxy: put its plugins' capabilities to you and keep \
     their settings here";

/// The pin for one daemon address in [`PINS_FILE`], keyed by its
/// normalised spelling ([`icanhaz_client::normalized_address`]).
///
/// No blind first use (re-review D1): what is trusted is known before
/// connecting, from exactly one source, in this order: the operator's
/// `--plugins-icanhaz-pin`; the pin recorded for this address, once a daemon
/// proved it; the identity file a local daemon writes in its data
/// directory ([`identity_dir`]). Nothing is recorded until a session under
/// it was bound: a daemon that cannot sign as the identity gets nothing
/// beyond witmproxy's public key and is never pinned.
pub struct PinFile {
    path: std::path::PathBuf,
    address: String,
    identity: Option<ezcap::PublicKey>,
}

impl PinFile {
    /// The pins of `instance_root` for the daemon at `url`.
    pub fn new(instance_root: &Path, url: &str) -> Result<Self> {
        Ok(Self {
            path: instance_root.join(PINS_FILE),
            address: icanhaz_client::normalized_address(url)
                .with_context(|| format!("normalise the address `{url}`"))?,
            identity: None,
        })
    }

    fn all(&self) -> Result<std::collections::BTreeMap<String, String>> {
        match std::fs::read_to_string(&self.path) {
            Ok(text) => serde_json::from_str(&text)
                .with_context(|| format!("read the pins in {}", self.path.display())),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(err) => Err(err).with_context(|| format!("read {}", self.path.display())),
        }
    }

    /// The identity recorded for this address, if a daemon proved one.
    pub fn recorded(&self) -> Result<Option<ezcap::PublicKey>> {
        self.all()
            .context("read the pins")?
            .get(&self.address)
            .map(|identity| {
                identity
                    .parse()
                    .map_err(|e| anyhow::anyhow!("{e}"))
                    .with_context(|| {
                        format!("the pin for {} in {}", self.address, self.path.display())
                    })
            })
            .transpose()
    }

    /// Record `identity` for this address, replacing what was recorded.
    pub fn set(&self, identity: &ezcap::PublicKey) -> Result<()> {
        let mut pins = self.all().context("read the pins to update them")?;
        pins.insert(self.address.clone(), identity.to_string());
        let text = serde_json::to_vec_pretty(&pins).context("encode the pins")?;
        // Written aside and renamed: a crash mid-write leaves the old pins,
        // never a truncated file (which would refuse every start).
        let aside = self.path.with_extension("json.new");
        crate::util::fs_secure::write_secret(&aside, text)
            .with_context(|| format!("write {}", aside.display()))?;
        std::fs::rename(&aside, &self.path)
            .with_context(|| format!("replace {}", self.path.display()))?;
        Ok(())
    }

    /// Trust `identity` for this session.
    fn trusting(mut self, identity: ezcap::PublicKey) -> Self {
        self.identity = Some(identity);
        self
    }
}

impl icanhaz_client::PinStore for PinFile {
    fn pinned(&self) -> Result<ezcap::PublicKey> {
        self.identity
            .context("no identity was chosen to trust (a bug: `connect_remote` sets one)")
    }

    fn confirm(&self, identity: &ezcap::PublicKey) -> Result<()> {
        if self.recorded().context("read the recorded pin")?.as_ref() == Some(identity) {
            return Ok(());
        }
        self.set(identity).context("record the proved pin")?;
        info!(
            address = %self.address,
            identity = %identity,
            fingerprint = %icanhaz_client::session::fingerprint(identity),
            "pinned the icanhaz daemon's identity (it proved it)"
        );
        Ok(())
    }
}

/// Where the identity file of the daemon at `url` is looked for when it
/// runs on this machine, one rule: `--plugins-icanhaz-dir` when given, else
/// the directory of a `unix:` socket (a daemon serves its socket in its data
/// directory), else icanhaz's default data directory (`~/.icanhaz`, the
/// tray's and a plain `icanhazd`'s).
pub fn identity_dir(url: &str, dir: Option<&Path>) -> std::path::PathBuf {
    if let Some(dir) = dir {
        return dir.to_path_buf();
    }
    if let Some(parent) = url
        .strip_prefix("unix:")
        .and_then(|socket| Path::new(socket).parent())
    {
        return parent.to_path_buf();
    }
    icanhaz_broker::store::Store::default_path()
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_default()
}

/// A client for the daemon at `url` that somebody else runs (the tray), as
/// witmproxy: refused beyond loopback; refused without an identity to pin
/// (see [`PinFile`]); every socket proves witmproxy's key against the pin
/// before anything else, registering first (consent at the daemon, the
/// reply checked against the pin) where the daemon does not know witmproxy.
///
/// A daemon that is not there yet is not fatal (the first call connects); a
/// daemon that is there and fails the check, or refuses witmproxy, is.
async fn connect_remote(
    url: &str,
    pin: Option<&str>,
    dir: Option<&Path>,
    instance_root: &Path,
) -> Result<Icanhaz> {
    // Plain WebSocket is neither encrypted nor bound to the session the
    // handshake proves: beyond this machine, anyone on the path reads the
    // plugin settings (secrets included) and can ride the bound socket.
    // TODO: `wss://` with the identity pinned, and then allow it.
    anyhow::ensure!(
        icanhaz_client::is_loopback(url).with_context(|| format!("icanhaz url `{url}`"))?,
        "--plugins-icanhaz {url}: a daemon beyond loopback is refused (plain ws:// is not \
         encrypted). Run witmproxy on the daemon's machine and reach it over its Unix socket \
         (`unix:~/.icanhaz/icanhazd.sock`) or `ws://127.0.0.1:<port>`. A forward (ssh -L, a \
         tailnet) does not help: the handshake names the connection it runs on, and refuses a \
         relayed one"
    );
    let pins = PinFile::new(instance_root, url).context("open witmproxy's pins")?;
    let identity_dir = identity_dir(url, dir);
    let (identity, source) = match pin {
        Some(pin) => (
            pin.trim()
                .parse::<ezcap::PublicKey>()
                .map_err(|e| anyhow::anyhow!("{e}"))
                .with_context(|| format!("read --plugins-icanhaz-pin `{pin}`"))?,
            "--plugins-icanhaz-pin".to_string(),
        ),
        None => match pins.recorded().context("read the recorded pin")? {
            Some(recorded) => (recorded, format!("the pin recorded in {PINS_FILE}")),
            None => match icanhaz_client::session::read_identity_file(&identity_dir) {
                Ok(identity) => (
                    identity,
                    format!(
                        "{}",
                        identity_dir
                            .join(icanhaz_client::session::IDENTITY_FILE)
                            .display()
                    ),
                ),
                Err(err) => anyhow::bail!(
                    "--plugins-icanhaz {url}: witmproxy has no identity to trust for this daemon \
                     ({err:#}). Run `icanhaz identity` where the daemon runs (or read its \
                     `{}`) and start witmproxy with `--plugins-icanhaz-pin <identity>`, or name \
                     the daemon's data directory with `--plugins-icanhaz-dir`",
                    icanhaz_client::session::IDENTITY_FILE
                ),
            },
        },
    };
    info!(
        url,
        identity = %identity,
        fingerprint = %icanhaz_client::session::fingerprint(&identity),
        from = %source,
        "trusting the icanhaz daemon as this identity"
    );
    let key = application_key(instance_root).context("load witmproxy's key")?;
    let session = icanhaz_client::Session::new(daemons::APPLICATION, key, pins.trusting(identity))
        .registering(REGISTER_REASON)
        .with_repin_hint(
            "If that daemon was replaced or reset on purpose, start witmproxy once with \
             `--plugins-icanhaz-pin {identity}` (after checking it with `icanhaz identity` \
             there) to trust it",
        );
    let client = icanhaz_client::MuxClient::authenticated(url, session)
        .with_context(|| format!("icanhaz url `{url}`"))?;
    // Registration may wait on the human at the tray.
    match Client::call(CONSENT_DEADLINE, client.establish()).await {
        Ok(()) => info!(
            url,
            "witmproxy's session with the icanhaz daemon is established"
        ),
        Err(icanhaz_client::CallError::Unreachable(err))
            if icanhaz_client::session::is_refused(&err) =>
        {
            return Err(err).with_context(|| format!("the icanhaz daemon at {url}"));
        }
        Err(err) => tracing::warn!(
            url,
            "the icanhaz daemon is not reachable yet ({err}); witmproxy connects on first use"
        ),
    }
    Ok(Icanhaz::new(Client::Mux(client)))
}

pub(crate) async fn start_with(
    options: &IcanhazOptions,
    instance_root: &Path,
    overrides: &StartOverrides,
) -> Result<Option<Running>> {
    let mode = Mode::parse(options.mode.as_deref()).context("read --plugins-icanhaz")?;
    let dir = options
        .dir
        .clone()
        .unwrap_or_else(|| instance_root.join("icanhaz"));
    // The bind and the consent are an owned daemon's: read (and refused if
    // malformed) only when there is one.
    let consent =
        || ConsentMode::parse(options.consent.as_deref()).context("read --plugins-icanhaz-consent");
    let bind = |default| {
        daemons::parse_bind(options.bind.as_deref(), default).context("read --plugins-icanhaz-bind")
    };
    match mode {
        Mode::Off => Ok(None),
        Mode::Remote(url) => Ok(Some(Running {
            icanhaz: connect_remote(
                &url,
                options.pin.as_deref(),
                options.dir.as_deref(),
                instance_root,
            )
            .await
            .context("connect to the icanhaz daemon")?,
            daemon: None,
        })),
        Mode::Child => {
            // witmproxy itself connects over the child's Unix socket; a TCP
            // port is served only when the operator names one, for the
            // command line.
            let tcp = bind(None).context("read the child's TCP listener")?;
            let key = application_key(instance_root).context("load witmproxy's key")?;
            let bin = daemons::daemon_binary(options.bin.as_deref());
            let extra: Vec<(&str, std::ffi::OsString)> = overrides
                .db_key
                .iter()
                .map(|key| ("ICANHAZ_DB_KEY", key.into()))
                .collect();
            let child = daemons::ChildDaemon::start_with(
                &bin,
                &dir,
                tcp,
                consent().context("read the child's consent")?,
                Some(&key),
                &extra,
            )
            .await
            .context("start the icanhaz daemon as a child")?;
            // The first session now: a child that is not the one started, or
            // will not have witmproxy's key, is a failed start, not a
            // surprise at the first plugin.
            let client = child.client();
            if let Err(err) = Client::call(SESSION_DEADLINE, client.establish()).await {
                child.stop().await;
                return Err(anyhow::Error::new(err))
                    .context("prove witmproxy's key to the icanhaz daemon it started");
            }
            // witmproxy is an application on this socket, so plugin settings
            // are declared and kept at the child, where only witmproxy's own
            // session reaches them.
            Ok(Some(Running {
                icanhaz: Icanhaz::new(Client::Mux(client)),
                daemon: Some(Daemon::Child(child)),
            }))
        }
        #[cfg(feature = "embedded")]
        Mode::Embedded => {
            let key = overrides
                .db_key
                .clone()
                .map(|key| ezdb::KeySource::Provided(ezdb::Key::from(key)));
            let bind = bind(None).context("read the embedded daemon's listener")?;
            let consent = consent().context("read the embedded daemon's consent")?;
            let embedded = daemons::EmbeddedDaemon::start(&dir, bind, consent, key.as_ref())
                .await
                .context("embed the icanhaz daemon")?;
            Ok(Some(Running {
                icanhaz: Icanhaz::new(Client::Local(embedded.client())),
                daemon: Some(Daemon::Embedded(embedded)),
            }))
        }
        #[cfg(not(feature = "embedded"))]
        Mode::Embedded => {
            let _ = (dir, bind, consent, overrides);
            anyhow::bail!(
                "--plugins-icanhaz embedded: this witm was built without the `embedded` feature \
                 (use `child` with icanhazd, or rebuild with --features embedded)"
            )
        }
    }
}

/// The configuration prefix a plugin's settings live under in the store.
pub fn owner_prefix(plugin_id: &str) -> String {
    format!("witmproxy/{plugin_id}/")
}

/// What the tray shows a plugin's settings as.
pub fn capability_name(plugin_id: &str) -> String {
    format!("witmproxy:{plugin_id}")
}

/// A plugin's settings, as the daemon reads them back.
#[derive(Debug, Clone)]
pub struct Settings {
    pub revision: u64,
    /// `None` until the user set them up in the tray app.
    pub values: Option<Vec<UserInput>>,
}

impl Icanhaz {
    /// A handle over `client`; plugin settings live at that daemon.
    pub fn new(client: Client) -> Self {
        Self { client }
    }

    /// A plain wRPC/TCP serve (tests).
    pub fn tcp(addr: std::net::SocketAddr) -> Self {
        Self::new(Client::tcp(addr))
    }

    /// The transport, for callers that make their own calls (tests, the
    /// next stream's grant feed).
    pub fn client(&self) -> &Client {
        &self.client
    }

    async fn ask(
        &self,
        capability: &Capability,
        summary: &str,
        reason: &str,
        requester: &str,
    ) -> Result<Result<client::Approval, client::Denied>> {
        Client::call(
            CONSENT_DEADLINE,
            client::consent(&self.client, (), capability, summary, reason, requester),
        )
        .await
        .context("ask icanhaz for consent")
    }

    /// Declare a plugin's settings schema at the daemon, so the tray app
    /// renders it. Idempotent; re-declaring refreshes the schema.
    pub async fn declare(
        &self,
        plugin_id: &str,
        description: &str,
        schema: &[InputSchema],
    ) -> Result<()> {
        let declared = configuration::Declared {
            capability: capability_name(plugin_id),
            instance_noun: "configuration".to_string(),
            owner_prefix: owner_prefix(plugin_id),
            single: true,
            fields: schema.iter().map(schema_to_wire).collect(),
            description: (!description.is_empty()).then(|| description.to_string()),
        };
        let res = Client::call(
            CONTROL_DEADLINE,
            configuration::declare(&self.client, (), &declared),
        )
        .await
        .with_context(|| format!("declaring {plugin_id}'s configuration at icanhaz"))?;
        res.map_err(|e| anyhow::anyhow!("icanhaz refused the declaration: {e}"))
    }

    /// Withdraw a plugin's schema (when it is deleted).
    pub async fn undeclare(&self, plugin_id: &str) -> Result<()> {
        let name = capability_name(plugin_id);
        let res = Client::call(
            CONTROL_DEADLINE,
            configuration::undeclare(&self.client, (), &name),
        )
        .await
        .with_context(|| format!("withdrawing {plugin_id}'s configuration at icanhaz"))?;
        res.map(|_| ())
            .map_err(|e| anyhow::anyhow!("icanhaz refused: {e}"))
    }

    /// A plugin's settings as the user last saved them, with the revision.
    pub async fn settings(&self, plugin_id: &str) -> Result<Settings> {
        let prefix = owner_prefix(plugin_id);
        let res = Client::call(
            CONTROL_DEADLINE,
            configuration::configured(&self.client, (), &prefix),
        )
        .await
        .with_context(|| format!("reading {plugin_id}'s configuration from icanhaz"))?;
        let snapshot = res
            .map_err(|e| anyhow::anyhow!("icanhaz refused: {e}"))
            .with_context(|| format!("read {plugin_id}'s settings"))?;
        let values = snapshot
            .instances
            .into_iter()
            .find(|i| i.name == "default")
            .map(|i| i.values.into_iter().map(input_from_wire).collect());
        Ok(Settings {
            revision: snapshot.revision,
            values,
        })
    }

    /// Put every capability `plugin_id` wants to the human, one by one. A
    /// denial leaves it ungranted. An approval grants it with the scope
    /// witmproxy can enforce of the answer: the **meet** of what the plugin
    /// proposed and what came back ([`ezcap::Scope::meet`]), for `when` and
    /// `allow` alike, so no answer, from a human who narrowed it or from a
    /// daemon that is not what it should be, makes a grant wider than the
    /// plugin asked. An answer with no canonical form, or whose meet `check`
    /// (compiling it as witmproxy will) refuses, leaves it ungranted. A
    /// daemon that cannot be reached is an error: nothing is granted by
    /// accident.
    pub async fn decide(
        &self,
        plugin_id: &str,
        reason: &str,
        capabilities: &mut [PluginCapability],
        check: impl Fn(&PluginCapability, &ezcap::Scope) -> Result<()>,
    ) -> Result<()> {
        for cap in capabilities.iter_mut() {
            // What is asked is the proposal's canonical text, as it is what
            // the answer is met with.
            let proposed = match (ezcap::Scope {
                when: cap.inner.scope.when.clone(),
                allow: cap.inner.scope.allow.clone(),
            })
            .canonical()
            {
                Ok(proposed) => proposed,
                Err(err) => {
                    warn!(plugin = plugin_id, kind = %kind_path(&cap.inner.kind), %err, "capability not asked for: its proposed scope has no canonical form");
                    cap.granted = false;
                    continue;
                }
            };
            let capability = Capability {
                kind: kind_path(&cap.inner.kind),
                scope: Scope {
                    when: proposed.when.clone(),
                    allow: proposed.allow.clone(),
                },
            };
            let summary = format!("{} for {plugin_id}", describe(&cap.inner.kind));
            match self
                .ask(&capability, &summary, reason, daemons::APPLICATION)
                .await
                .with_context(|| format!("ask icanhaz about {}", capability.kind))?
            {
                Ok(approval) => {
                    let answered = ezcap::Scope {
                        when: approval.scope.when,
                        allow: approval.scope.allow,
                    };
                    match enforceable(&proposed, &answered)
                        .and_then(|scope| check(cap, &scope).map(|()| scope))
                    {
                        Ok(scope) => {
                            info!(plugin = plugin_id, kind = %capability.kind, "capability approved");
                            cap.granted = true;
                            cap.inner.scope.when = scope.when;
                            cap.inner.scope.allow = scope.allow;
                        }
                        Err(err) => {
                            warn!(plugin = plugin_id, kind = %capability.kind, err = %format!("{err:#}"), "capability approved with a scope witmproxy cannot enforce; left ungranted");
                            cap.granted = false;
                        }
                    }
                }
                Err(denied) => {
                    info!(plugin = plugin_id, kind = %capability.kind, why = %denied_text(&denied), "capability refused");
                    cap.granted = false;
                }
            }
        }
        Ok(())
    }
}

/// What witmproxy enforces of an approval: the meet of the proposal and the
/// answer, once the answer is its own canonical text (a daemon's broker
/// answers in canonical text; anything else is not a broker's answer).
fn enforceable(proposed: &ezcap::Scope, answered: &ezcap::Scope) -> Result<ezcap::Scope> {
    anyhow::ensure!(
        answered.is_canonical(),
        "the answered scope is not canonical: when `{}`, allow `{}`",
        answered.when,
        answered.allow
    );
    proposed
        .meet(answered)
        .context("meet the proposed scope with the answered one")
}

use icanhaz_client::bindings::configuration::ezco::ezcap::forms as wire_forms;
type WireSchema = wire_forms::InputSchema;
type WireType = wire_forms::InputType;
type WireInput = wire_forms::ActualInput;
type WireUserInput = wire_forms::UserInput;
type WireFile = wire_forms::FileInput;

fn type_to_wire(t: &InputType) -> WireType {
    match t {
        InputType::Str => WireType::Str,
        InputType::Boolean => WireType::Boolean,
        InputType::Number => WireType::Number,
        InputType::Select(options) => WireType::Select(options.clone()),
        InputType::Datetime => WireType::Datetime,
        InputType::Daterange => WireType::Daterange,
        InputType::File => WireType::File,
        InputType::Binary => WireType::Binary,
        InputType::Secret => WireType::Secret,
    }
}

fn input_to_wire(v: &ActualInput) -> WireInput {
    match v {
        ActualInput::Str(s) => WireInput::Str(s.clone()),
        ActualInput::Boolean(b) => WireInput::Boolean(*b),
        ActualInput::Number(n) => WireInput::Number(*n),
        ActualInput::Select(s) => WireInput::Select(s.clone()),
        ActualInput::Datetime(s) => WireInput::Datetime(s.clone()),
        ActualInput::Daterange((a, b)) => WireInput::Daterange((a.clone(), b.clone())),
        ActualInput::File(f) => WireInput::File(WireFile {
            name: f.name.clone(),
            content_type: f.content_type.clone(),
            data: f.data.clone().into(),
        }),
        ActualInput::Binary(b) => WireInput::Binary(b.clone().into()),
        ActualInput::Secret(s) => WireInput::Secret(s.clone()),
    }
}

fn input_from_wire(u: WireUserInput) -> UserInput {
    use crate::wasm::bindgen::ezco::ezcap::forms::FileInput;
    let value = match u.value {
        WireInput::Str(s) => ActualInput::Str(s),
        WireInput::Boolean(b) => ActualInput::Boolean(b),
        WireInput::Number(n) => ActualInput::Number(n),
        WireInput::Select(s) => ActualInput::Select(s),
        WireInput::Datetime(s) => ActualInput::Datetime(s),
        WireInput::Daterange((a, b)) => ActualInput::Daterange((a, b)),
        WireInput::File(f) => ActualInput::File(FileInput {
            name: f.name,
            content_type: f.content_type,
            data: f.data.to_vec(),
        }),
        WireInput::Binary(b) => ActualInput::Binary(b.to_vec()),
        WireInput::Secret(s) => ActualInput::Secret(s),
    };
    UserInput {
        name: u.name,
        value,
    }
}

fn schema_to_wire(s: &InputSchema) -> WireSchema {
    WireSchema {
        name: s.name.clone(),
        input_type: type_to_wire(&s.input_type),
        optional: s.optional,
        default: s.default.as_ref().map(input_to_wire),
        description: s.description.clone(),
    }
}

/// The WIT path of a plugin capability kind, as the broker names it.
pub fn kind_path(kind: &CapabilityKind) -> String {
    match kind {
        CapabilityKind::Logger => "witmproxy:plugin/capabilities.logger".to_string(),
        CapabilityKind::Annotator => "witmproxy:plugin/capabilities.annotator-client".to_string(),
        CapabilityKind::LocalStorage => {
            "witmproxy:plugin/capabilities.local-storage-client".to_string()
        }
        CapabilityKind::Clock => "witmproxy:plugin/capabilities.clock-client".to_string(),
        CapabilityKind::HandleEvent(event) => {
            format!("witmproxy:plugin/capabilities.handle-event.{event}")
        }
    }
}

fn describe(kind: &CapabilityKind) -> &'static str {
    match kind {
        CapabilityKind::Logger => "logging",
        CapabilityKind::Annotator => "content annotation",
        CapabilityKind::LocalStorage => "local storage",
        CapabilityKind::Clock => "the clock",
        CapabilityKind::HandleEvent(_) => "handling proxy events",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wasm::bindgen::ezco::ezcap::types::Scope as ScopeWire;
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::{
        Capability as WitCapability, EventKind,
    };
    use icanhaz_broker::approve::{Approval, PendingConsent};
    use icanhaz_broker::broker::{BrokerProvider, Consent, GrantStore, Pairings, Want, serve_tcp};
    use icanhaz_broker::configuration::{Registry, Value};
    use icanhaz_broker::configuration_serve::{ConfigurationProvider, serve_tcp_all};
    use icanhaz_broker::store::Store;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    fn cap(kind: CapabilityKind, allow: &str) -> PluginCapability {
        PluginCapability {
            inner: WitCapability {
                kind,
                scope: ScopeWire {
                    when: "true".to_string(),
                    allow: allow.to_string(),
                },
            },
            granted: false,
            when: None,
            token: None,
        }
    }

    async fn broker(consent: Consent) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let provider = BrokerProvider::new(GrantStore::shared(), consent, Pairings::shared());
        let task = tokio::spawn(async move {
            let _ = serve_tcp(listener, provider).await;
        });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        (addr, task)
    }

    /// A stand-in daemon whose `consent` approves everything it is asked,
    /// with the scope `allow` (and `when` `true`), whatever was proposed:
    /// an unauthenticated daemon, a squatter on the tray's port, a man in
    /// the middle. Plain wRPC/TCP, served by hand: no broker would answer
    /// wider than it was asked.
    async fn stand_in(
        when: &'static str,
        allow: &'static str,
    ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        use futures::StreamExt as _;
        use wrpc_transport::ServeExt as _;
        type Srv = wrpc_transport::Server<
            (),
            tokio::net::tcp::OwnedReadHalf,
            tokio::net::tcp::OwnedWriteHalf,
        >;
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let srv = Arc::new(Srv::default());
        let invocations = srv
            .serve_values::<(Capability, String, String, String), (Result<client::Approval, client::Denied>,)>(
                "icanhaz:nocap/broker@0.1.0",
                "consent",
                Arc::from([]),
            )
            .await
            .expect("serve consent");
        let task = tokio::spawn(async move {
            let answer = tokio::spawn(async move {
                let mut invocations = std::pin::pin!(invocations);
                while let Some(Ok(((), _asked, _rx, reply))) = invocations.next().await {
                    tokio::spawn(async move {
                        let _ = reply((Ok(client::Approval {
                            scope: Scope {
                                when: when.to_string(),
                                allow: allow.to_string(),
                            },
                            ttl_secs: 60,
                            remember: true,
                        }),))
                        .await;
                    });
                }
            });
            while let Ok((stream, _)) = listener.accept().await {
                let (rx, tx) = stream.into_split();
                let _ = srv.accept((), tx, rx).await;
            }
            answer.abort();
        });
        (addr, task)
    }

    /// No local check: what `decide` does with the reply alone.
    fn anything(_: &PluginCapability, _: &ezcap::Scope) -> Result<()> {
        Ok(())
    }

    /// Host review 2, A2. As found, `decide` replaced the plugin's scope with
    /// the reply's: a daemon answering `true` for everything turned a plugin
    /// that proposed `seen/` keys only into one with every key. Now what is
    /// enforced is the meet of the proposal and the reply.
    #[tokio::test]
    async fn a_reply_wider_than_the_proposal_yields_the_proposal() {
        let (addr, server) = stand_in("true", "true").await;
        let mut caps = vec![
            cap(
                CapabilityKind::LocalStorage,
                r#"call.args.key.startsWith("seen/")"#,
            ),
            cap(CapabilityKind::HandleEvent(EventKind::Request), "true"),
        ];
        caps[1].inner.scope.when = r#"request.host() == "a.example""#.to_string();
        Icanhaz::tcp(addr)
            .decide("@ezco/noshorts", "remember seen posts", &mut caps, anything)
            .await
            .expect("reachable");
        assert!(caps.iter().all(|c| c.granted));
        assert_eq!(
            caps[0].inner.scope.allow, r#"call.args.key.startsWith("seen/")"#,
            "not the wide `true`"
        );
        assert_eq!(caps[1].inner.scope.when, r#"request.host() == "a.example""#);
        server.abort();
    }

    #[tokio::test]
    async fn a_narrower_or_unrelated_reply_is_met_and_a_bad_one_grants_nothing() {
        let proposed = || {
            vec![cap(
                CapabilityKind::LocalStorage,
                r#"call.args.key.startsWith("seen/")"#,
            )]
        };
        // Narrower: the reply, as the human appended to the proposal.
        let (addr, server) = stand_in(
            "true",
            r#"(call.args.key.startsWith("seen/")) && (size(call.args.key) < 64)"#,
        )
        .await;
        let mut caps = proposed();
        Icanhaz::tcp(addr)
            .decide("@ezco/noshorts", "r", &mut caps, anything)
            .await
            .expect("reachable");
        assert!(caps[0].granted);
        assert_eq!(
            caps[0].inner.scope.allow,
            r#"(call.args.key.startsWith("seen/")) && (size(call.args.key) < 64)"#
        );
        server.abort();

        // Unrelated: both, conjoined.
        let (addr, server) = stand_in("true", r#"call.args.key == "x""#).await;
        let mut caps = proposed();
        Icanhaz::tcp(addr)
            .decide("@ezco/noshorts", "r", &mut caps, anything)
            .await
            .expect("reachable");
        assert_eq!(
            caps[0].inner.scope.allow,
            r#"(call.args.key.startsWith("seen/")) && (call.args.key == "x")"#
        );
        server.abort();

        // Not canonical (a comment that would hide a disjunction from a
        // textual check): ungranted, the proposal kept.
        let (addr, server) = stand_in("true", "true // ) || (true").await;
        let mut caps = proposed();
        Icanhaz::tcp(addr)
            .decide("@ezco/noshorts", "r", &mut caps, anything)
            .await
            .expect("reachable");
        assert!(!caps[0].granted);
        assert_eq!(
            caps[0].inner.scope.allow,
            r#"call.args.key.startsWith("seen/")"#
        );
        server.abort();

        // Canonical but not compiling locally (the check refuses it):
        // ungranted.
        let (addr, server) = stand_in("true", "call.args.nonsense == 1").await;
        let mut caps = proposed();
        Icanhaz::tcp(addr)
            .decide("@ezco/noshorts", "r", &mut caps, |_, scope| {
                anyhow::ensure!(!scope.allow.contains("nonsense"), "no such argument");
                Ok(())
            })
            .await
            .expect("reachable");
        assert!(!caps[0].granted);
        server.abort();
    }

    /// Re-review D3: the meet is only as sound as containment. With float
    /// literals compared as numbers, `1.0 / 0.0` "contained" `1.0 / -0.0`
    /// and the wider answer (`x < +inf`, against the proposed `x < -inf`)
    /// was enforced. Both sides are kept now.
    #[tokio::test]
    async fn a_signed_zero_does_not_make_a_wider_answer_contained() {
        let (addr, server) = stand_in("true", "x < 1.0 / 0.0").await;
        let mut caps = vec![cap(CapabilityKind::LocalStorage, "x < 1.0 / -0.0")];
        Icanhaz::tcp(addr)
            .decide("@ezco/noshorts", "r", &mut caps, anything)
            .await
            .expect("reachable");
        assert!(caps[0].granted);
        let proposed = ezcap::canon::parse("x < 1.0 / -0.0").expect("parses");
        let enforced = ezcap::canon::parse(&caps[0].inner.scope.allow).expect("parses");
        assert!(
            ezcap::canon::contains(&proposed, &enforced),
            "never wider than proposed: {}",
            caps[0].inner.scope.allow
        );
        assert_ne!(
            caps[0].inner.scope.allow,
            ezcap::canon::canonical("x < 1.0 / 0.0").expect("parses")
        );
        server.abort();
    }

    #[tokio::test]
    async fn the_human_approves_narrows_or_refuses_each_wanted_capability() {
        let pending = PendingConsent::with_notifier(|_| {});
        let (addr, server) = broker(Consent::Surface(pending.clone())).await;
        // The human: approve storage with an extra clause, refuse the clock.
        let human = {
            let pending = pending.clone();
            tokio::spawn(async move {
                let mut seen = 0;
                while seen < 2 {
                    let Some(req) = pending.list().pop() else {
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                        continue;
                    };
                    seen += 1;
                    let Want::Foreign { kind, summary } = &req.want else {
                        panic!("expected a foreign want")
                    };
                    assert_eq!(req.requester, "witmproxy");
                    assert!(summary.ends_with("for @ezco/noshorts"), "{summary}");
                    let decision = if kind.ends_with("local-storage-client") {
                        Some(Approval {
                            grant: None,
                            narrowing: Some(ezcap::Narrowing::allow("size(call.args.key) < 64")),
                            via: Vec::new(),
                            remember: false,
                            ttl_secs: 60,
                        })
                    } else {
                        None
                    };
                    pending.resolve(&req.id, decision);
                }
            })
        };
        let consent = Icanhaz::tcp(addr);
        let mut caps = vec![
            cap(
                CapabilityKind::LocalStorage,
                r#"call.args.key.startsWith("seen/")"#,
            ),
            cap(CapabilityKind::Clock, "true"),
        ];
        consent
            .decide("@ezco/noshorts", "remember seen posts", &mut caps, anything)
            .await
            .expect("broker reachable");
        human.await.expect("human task");
        assert!(caps[0].granted);
        assert_eq!(
            caps[0].inner.scope.allow,
            r#"(call.args.key.startsWith("seen/")) && (size(call.args.key) < 64)"#
        );
        assert!(!caps[1].granted);
        server.abort();
    }

    #[tokio::test]
    async fn an_auto_approving_broker_grants_as_proposed_and_an_unreachable_one_is_an_error() {
        let (addr, server) = broker(Consent::AutoApprove).await;
        let mut caps = vec![cap(CapabilityKind::HandleEvent(EventKind::Request), "true")];
        Icanhaz::tcp(addr)
            .decide("@ezco/noop", "see requests", &mut caps, anything)
            .await
            .expect("reachable");
        assert!(caps[0].granted);
        server.abort();
        assert_eq!(
            kind_path(&caps[0].inner.kind),
            "witmproxy:plugin/capabilities.handle-event.request"
        );

        let dead: std::net::SocketAddr = "127.0.0.1:1".parse().expect("addr");
        let mut caps = vec![cap(CapabilityKind::Logger, "true")];
        assert!(
            Icanhaz::tcp(dead)
                .decide("@ezco/noop", "log", &mut caps, anything)
                .await
                .is_err()
        );
        assert!(
            !caps[0].granted,
            "nothing granted when the broker is unreachable"
        );
    }

    #[tokio::test]
    async fn a_plugin_declares_its_settings_and_reads_back_what_the_tray_saved() {
        let dir = tempfile::tempdir().expect("tempdir");
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store");
        let registry = Arc::new(Registry::new(Some(store), Vec::new()));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let provider = BrokerProvider::new(
            GrantStore::shared(),
            Consent::AutoApprove,
            Pairings::shared(),
        );
        let server = tokio::spawn(serve_tcp_all(
            listener,
            provider,
            ConfigurationProvider::new(Arc::clone(&registry)),
            // witmproxy as an application session: configuration answers
            // only the application that declared.
            icanhaz_broker::ReqCtx {
                app: Some("witmproxy".to_string()),
                ..Default::default()
            },
        ));
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let icanhaz = Icanhaz::tcp(addr);
        let schema = vec![
            InputSchema {
                name: "limit".to_string(),
                input_type: InputType::Number,
                optional: false,
                default: Some(ActualInput::Number(5.0)),
                description: Some("how many".to_string()),
            },
            InputSchema {
                name: "token".to_string(),
                input_type: InputType::Secret,
                optional: true,
                default: None,
                description: None,
            },
        ];
        icanhaz
            .declare("@ezco/noshorts", "Hides shorts", &schema)
            .await
            .expect("declared");
        // Nothing saved yet.
        let before = icanhaz.settings("@ezco/noshorts").await.expect("settings");
        assert!(before.values.is_none());

        // The tray saves the form (a single declaration ignores the name).
        registry
            .configure(
                "witmproxy:@ezco/noshorts",
                "",
                &[
                    icanhaz_broker::configuration::UserInput {
                        name: "limit".into(),
                        value: Value::Number(3.0),
                    },
                    icanhaz_broker::configuration::UserInput {
                        name: "token".into(),
                        value: Value::Secret("hunter2".into()),
                    },
                ],
            )
            .await
            .expect("saved");
        let after = icanhaz.settings("@ezco/noshorts").await.expect("settings");
        assert!(after.revision > before.revision);
        let values = after.values.expect("set up");
        assert!(values.iter().any(|v| v.name == "limit"
            && matches!(v.value, ActualInput::Number(n) if (n - 3.0).abs() < f64::EPSILON)));
        assert!(
            values.iter().any(|v| v.name == "token"
                && matches!(&v.value, ActualInput::Secret(s) if s == "hunter2"))
        );

        icanhaz
            .undeclare("@ezco/noshorts")
            .await
            .expect("withdrawn");
        assert!(icanhaz.settings("@ezco/noshorts").await.is_err());
        server.abort();
    }
}
