// SPDX-License-Identifier: AGPL-3.0-only
//! icanhaz, as witmproxy uses it: its plugins' capability grants and their
//! configuration, both held and edited at the daemon.
//!
//! **Grants.**
//! A plugin's manifest says what it *wants* (its capabilities and the scopes
//! it proposes); whether it *gets* them is a human's decision. With an
//! icanhaz daemon configured (`--plugins-icanhaz`), witmproxy is an
//! *application* there: it declares its plugin kinds by WIT
//! ([`Icanhaz::declare_kinds`]) and asks for every wanted capability on the
//! plugin's behalf ([`Icanhaz::decide`], `applications.request-for`), so the
//! human decides where every other grant on the machine is decided (the
//! kind by path, the scope as sentences, the reason from the manifest), and
//! the daemon *holds* what was approved: the tray lists, narrows and revokes
//! it, and it outlives a restart of either side. witmproxy keeps a copy and
//! admits calls from it in-process ([`crate::plugins::mirror`]), never wider
//! than the plugin proposed. The logger is granted by witmproxy itself and
//! never asked for.
//!
//! Without a daemon (`off`), every wanted capability is granted as
//! proposed, in witmproxy's own store: a single-user proxy that trusts what
//! it installs.
//!
//! **Configuration.** A plugin's manifest declares its settings as an
//! `ezco:ezcap/forms` schema. With a daemon, witmproxy declares that schema
//! there (`icanhaz:nocap/configuration`), the tray app (or `icanhaz config`)
//! renders the form beside every other capability's, the values land in the
//! daemon's store, and witmproxy reads them back, polling the revision so an
//! edit reaches the plugin on its next event. Without one, the values come
//! from witmproxy's own database as before.
//!
//! **Who witmproxy is.** witmproxy has an SLH-DSA-SHA2-128f key pair of its
//! own ([`application_keys`]), kept as a `0600` file in its data directory
//! beside the CA's private key. A daemon knows witmproxy by its public half
//! (a child is told it at start), and every socket witmproxy opens proves it
//! (`applications.hello`/`prove`) against the daemon identity witmproxy
//! pinned, before anything else is sent: a process squatting on the
//! daemon's address gets nothing and is believed in nothing. The Ed25519
//! key witmproxy had before is kept beside it: a daemon that knew witmproxy
//! by that key is moved to the new one, keeping what it granted, and over
//! iroh, where an endpoint's key is Ed25519, witmproxy is still that key.
//!
//! **Where the daemon is** does not matter here: [`Icanhaz`] is one
//! [`Client`], whichever transport it rides ([`start`] picks it from the
//! mode, and [`crate::plugins::icanhaz_daemon`] runs the daemons witmproxy
//! owns). Every call is bounded by a deadline, so a daemon that is not
//! there, has gone, or stalls is an error the caller handles, never a wait
//! on the proxy's path.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, Result};
use icanhaz_broker::broker::denied_text;
use icanhaz_client::applications::{
    self as apps, ChangeBatch, Cursor, Declaration, HeldGrant, Holdings,
};
use icanhaz_client::bindings::broker::ezco::ezcap::types::Scope;
use icanhaz_client::bindings::broker::icanhaz::nocap::types::{
    CapabilityKind as WireKind, ComponentRequest, Denied, InferenceRequest, ProvidedRequest,
};
use icanhaz_client::{
    ANNOTATE_INTERFACE, Algorithm, ApplicationKey, ApplicationKeypair, CONTROL_DEADLINE, Client,
    configuration,
};
use tracing::{info, warn};

use crate::config::IcanhazOptions;
use crate::plugins::capabilities::Capability as PluginCapability;
use crate::plugins::grants;
use crate::plugins::icanhaz_auto;
use crate::plugins::icanhaz_daemon::{self as daemons, ConsentMode, Daemon, Mode};
use crate::plugins::mirror::{Mirror, proposal_of};
use crate::plugins::provided;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::CapabilityKind;
use crate::wasm::bindgen::{ActualInput, InputSchema, InputType, UserInput};

/// How long a consent question may wait for its answer: past the broker's
/// own two minutes for a human at the approval surface, so the broker's
/// refusal, not our deadline, is what a human who walked away produces.
const CONSENT_DEADLINE: Duration = Duration::from_secs(130);

/// `--plugins-inference-timeout-ms` unset: a minute for one completion or
/// one annotate call, streamed or not. The plugin's own event timeout (ten
/// seconds by default) usually ends the wait first; the bound is what keeps
/// a background annotation from waiting on a stalled daemon for ever.
pub const DEFAULT_INFERENCE_TIMEOUT: Duration = Duration::from_secs(60);

/// witmproxy's handle on the icanhaz daemon, wherever it runs. Cheap to clone.
/// witmproxy is an application at that daemon (by its key on every socket),
/// so plugin grants and settings live there.
#[derive(Clone, Debug)]
pub struct Icanhaz {
    client: Client,
    /// `--plugins-icanhaz-lease`: how long the mirror is trusted after the
    /// daemon last answered (zero: for as long as it is away).
    lease: Duration,
    /// The daemon's identity, when it was pinned or read at start: what the
    /// mirror's saved copy is bound to (second host review, 7).
    identity: Option<String>,
    /// `--plugins-inference-timeout-ms`: the bound on one call a plugin
    /// makes on a capability the daemon serves (see [`crate::wasm::served`]).
    inference_timeout: Duration,
    /// What witmproxy serves other programs through this daemon
    /// ([`crate::plugins::provided`]), when it does: the handlers answer from
    /// the registry once [`Icanhaz::serve`] attaches it. `None` over iroh
    /// (the daemon forwards nothing there yet) and for one-off commands,
    /// which must not take the route from a running proxy.
    provided: Option<Arc<provided::Serving>>,
    /// Run with a `request-for` reply's token before the reply is applied
    /// (tests: a revocation racing an install, driven through `decide`).
    #[cfg(test)]
    reply_hook: Option<ReplyHook>,
}

/// See [`Icanhaz::with_reply_hook`].
#[cfg(test)]
#[derive(Clone)]
pub(crate) struct ReplyHook(
    pub(crate) Arc<dyn Fn(String) -> futures::future::BoxFuture<'static, ()> + Send + Sync>,
);

#[cfg(test)]
impl std::fmt::Debug for ReplyHook {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ReplyHook")
    }
}

/// A configured daemon: the handle, and the daemon itself when witmproxy
/// owns it (child), to stop on shutdown.
pub struct Running {
    pub icanhaz: Icanhaz,
    pub daemon: Option<Daemon>,
    /// What `auto` resolved to and why, when the mode was `auto` (what the
    /// start logged).
    pub resolution: Option<crate::plugins::icanhaz_auto::Resolution>,
}

/// What tests set when they bring a daemon up through [`start`]: the store
/// key, so no test touches the machine's keychain.
#[derive(Clone, Default)]
pub(crate) struct StartOverrides {
    pub(crate) db_key: Option<String>,
    /// Variables a child gets beside what it inherits (tests: a provider
    /// the operator would have set in witmproxy's environment).
    pub(crate) child_env: Vec<(String, String)>,
    /// The icanhaz home `auto` looks in, instead of the process's
    /// ([`icanhaz_client::home::home`]): no test reads the developer's own.
    pub(crate) home: Option<std::path::PathBuf>,
    /// The `PATH` `auto` looks for an `icanhazd` on, instead of the
    /// process's.
    pub(crate) path: Option<std::ffi::OsString>,
    /// How long a child may take to say it is ready, instead of
    /// [`daemons::START_DEADLINE`] (tests: a debug `icanhazd` on a loaded
    /// machine).
    pub(crate) start_deadline: Option<std::time::Duration>,
    /// witmproxy's database, where the saved copy of the grants is: a
    /// proxy's start that steps down from a daemon that is gone removes
    /// that daemon's copy from it. Without it (a test that does not save a
    /// copy) a gone daemon is an outage, as for a one-off command.
    pub(crate) db: Option<crate::db::Db>,
    /// The keys a child is started for, instead of the instance's key files
    /// (tests: a witmproxy from before SLH-DSA, known by its Ed25519 key).
    pub(crate) application_keys: Option<ApplicationKeys>,
}

/// Bring up what `--plugins-icanhaz` names: nothing for `off`, a client for
/// a URL (connected on first use, so a daemon not running yet is not fatal
/// here), or the daemon itself, with its data under `instance_root/icanhaz`
/// unless `--plugins-icanhaz-dir` says otherwise.
///
/// `db` is witmproxy's database: `auto` stepping down from a daemon that is
/// no longer installed removes that daemon's saved grants from it.
pub async fn start(
    options: &IcanhazOptions,
    instance_root: &Path,
    db: &crate::db::Db,
) -> Result<Option<Running>> {
    let overrides = StartOverrides {
        db: Some(db.clone()),
        ..StartOverrides::default()
    };
    start_with(options, instance_root, &overrides).await
}

// ==============================================================================
// witmproxy's key
// ==============================================================================

/// The file holding witmproxy's application key, in its data directory.
pub const APPLICATION_KEY_FILE: &str = "icanhaz-application.key";

/// The file holding witmproxy's Ed25519 key, beside [`APPLICATION_KEY_FILE`]:
/// the key it had before its key was SLH-DSA, if it had one, and its iroh
/// node key (an iroh endpoint's key is Ed25519).
pub const ED25519_KEY_FILE: &str = "icanhaz-application.ed25519.key";

/// Held while a key file is moved on ([`application_keys`]), so that one
/// start at a time moves it. Its own file: the instance lock is `run`'s and
/// `serve`'s alone, and a `witm plugin add` with the proxy down starts
/// icanhaz too.
pub const KEY_MOVE_LOCK_FILE: &str = "icanhaz-application.key.lock";

/// How long start-up waits for the first session with an owned daemon: it
/// answers at once when it is there.
const SESSION_DEADLINE: Duration = Duration::from_secs(10);

/// witmproxy's application keys ([`application_keys`]).
#[derive(Clone, Debug)]
pub struct ApplicationKeys {
    /// The key witmproxy is known by: SLH-DSA-SHA2-128f, post-quantum.
    pub current: ApplicationKeypair,
    /// Its Ed25519 key, if it has one ([`ED25519_KEY_FILE`]): the key it had
    /// before, which a daemon may still know it by.
    pub ed25519: Option<ezcap::Keypair>,
}

impl ApplicationKeys {
    /// The key [`ApplicationKeys::current`] succeeds, as a daemon's
    /// configuration names it (`ICANHAZ_APPLICATION=…,succeeds:<key>`).
    pub fn succeeds(&self) -> Option<ApplicationKey> {
        self.ed25519
            .as_ref()
            .map(|key| ApplicationKey::from(key.public()))
            .filter(|key| *key != self.current.public())
    }
}

/// witmproxy's application key pair, [`ApplicationKeys::current`].
pub fn application_key(instance_root: &Path) -> Result<ApplicationKeypair> {
    Ok(application_keys(instance_root)?.current)
}

/// witmproxy's application keys: read from
/// `<instance root>/icanhaz-application.key`, generated there (`0600`,
/// SLH-DSA-SHA2-128f) on first use, and the Ed25519 key beside it if there
/// is one. A key file holding an Ed25519 key (every witmproxy's, before
/// SLH-DSA) is moved on: that key goes to [`ED25519_KEY_FILE`], kept, and a
/// new SLH-DSA key takes its place, which a daemon that knew the old one is
/// moved to (`applications.rekey`; a child is told it succeeds the old one).
/// The move survives a crash at any step: the old key is written first, and
/// the new one is renamed over the key file whole. Starts that find the old
/// key together move it one at a time ([`KEY_MOVE_LOCK_FILE`]): the first
/// makes the new key, the rest read it.
///
/// Why a file and not the database: witmproxy's encrypted database has no
/// place for a secret of its own (its tables are plugins, their settings
/// and tenants), `start` runs where no database is open (`witm plugin add`
/// falls back to it), and the CA's private key, which can already mint
/// certificates every browser here trusts, is a `0600` file in the same
/// directory: this key adds no new kind of exposure. Only the public half
/// ever leaves the file (to a child's environment, to a tray at
/// registration).
pub fn application_keys(instance_root: &Path) -> Result<ApplicationKeys> {
    let path = instance_root.join(APPLICATION_KEY_FILE);
    let current = match read_key_file(&path)? {
        Some(ApplicationKeypair::Ed25519(_)) => move_to_slh_dsa(instance_root, &path)?,
        Some(key) => key,
        None => {
            std::fs::create_dir_all(instance_root)
                .with_context(|| format!("create {}", instance_root.display()))?;
            let key = ApplicationKeypair::generate(Algorithm::SlhDsaSha2_128f)
                .context("generate witmproxy's application key")?;
            match write_new_secret(&path, key.to_secret_text().as_bytes()) {
                Ok(()) => {
                    info!(
                        path = %path.display(),
                        fingerprint = %key.public().fingerprint(),
                        algorithm = %key.public().algorithm(),
                        "generated witmproxy's icanhaz application key"
                    );
                    key
                }
                // Another start wrote one first: its key is witmproxy's.
                Err(err) if already_exists(&err) => read_key_file(&path)?
                    .with_context(|| format!("{} went away", path.display()))?,
                Err(err) => return Err(err),
            }
        }
    };
    let ed25519 = match read_key_file(&instance_root.join(ED25519_KEY_FILE))? {
        Some(ApplicationKeypair::Ed25519(key)) => Some(key),
        Some(other) => anyhow::bail!(
            "{} holds an {} key, not an Ed25519 one",
            instance_root.join(ED25519_KEY_FILE).display(),
            other.public().algorithm()
        ),
        None => None,
    };
    Ok(ApplicationKeys { current, ed25519 })
}

/// witmproxy's Ed25519 key, for iroh (whose endpoint key is Ed25519, and is
/// the application's key there): the one it had before SLH-DSA, or one
/// generated into [`ED25519_KEY_FILE`] on first use.
pub fn ed25519_key(instance_root: &Path) -> Result<ezcap::Keypair> {
    if let Some(key) = application_keys(instance_root)?.ed25519 {
        return Ok(key);
    }
    let path = instance_root.join(ED25519_KEY_FILE);
    let key = ezcap::Keypair::generate()
        .map_err(|e| anyhow::anyhow!("{e}"))
        .context("generate witmproxy's Ed25519 key")?;
    match write_new_secret(&path, hex::encode(key.to_bytes()).as_bytes()) {
        Ok(()) => {
            info!(
                path = %path.display(),
                fingerprint = %icanhaz_client::session::fingerprint(&key.public()),
                "generated witmproxy's Ed25519 key, for iroh"
            );
            Ok(key)
        }
        Err(err) if already_exists(&err) => match read_key_file(&path)? {
            Some(ApplicationKeypair::Ed25519(key)) => Ok(key),
            _ => anyhow::bail!("{} is not an Ed25519 key", path.display()),
        },
        Err(err) => Err(err),
    }
}

/// The key in `path`, or `None` if there is no file. An existing key file
/// is kept to its owner, whoever made it.
fn read_key_file(path: &Path) -> Result<Option<ApplicationKeypair>> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err).with_context(|| format!("read {}", path.display())),
    };
    crate::util::fs_secure::restrict_file(path)
        .with_context(|| format!("restrict {}", path.display()))?;
    ApplicationKeypair::from_secret_text(&text)
        .map(Some)
        .with_context(|| format!("{} is not a key", path.display()))
}

/// Move witmproxy from the Ed25519 key in `path` to a new SLH-DSA key: the
/// old key into [`ED25519_KEY_FILE`] first, then the new key written beside
/// `path` and renamed over it, all under [`KEY_MOVE_LOCK_FILE`]. A start cut
/// short anywhere finds either the old key in `path` (and does this again,
/// keeping the copy and the new key it made) or the new one.
fn move_to_slh_dsa(instance_root: &Path, path: &Path) -> Result<ApplicationKeypair> {
    // Two starts that both found the old key would each make a new one, and
    // one would go on with a key the file no longer holds.
    let _moving = hold_key_move_lock(instance_root)?;
    let old = match read_key_file(path)? {
        Some(ApplicationKeypair::Ed25519(old)) => old,
        // Moved by the start this one waited for.
        Some(moved) => return Ok(moved),
        None => anyhow::bail!("{} went away", path.display()),
    };
    let kept = instance_root.join(ED25519_KEY_FILE);
    let same = |key: &Option<ApplicationKeypair>| match key {
        Some(ApplicationKeypair::Ed25519(k)) => k.public() == old.public(),
        _ => false,
    };
    let existing = read_key_file(&kept)?;
    if existing.is_none() {
        write_new_secret(&kept, hex::encode(old.to_bytes()).as_bytes())?;
    } else if !same(&existing) {
        anyhow::bail!(
            "{} holds an Ed25519 key, and {} another: witmproxy cannot tell which it was; move \
             one of them aside",
            path.display(),
            kept.display()
        );
    }
    let next = path.with_file_name(format!("{APPLICATION_KEY_FILE}.new"));
    let key = match read_key_file(&next) {
        // A move cut short after it wrote this: the key it made.
        Ok(Some(key @ ApplicationKeypair::SlhDsaSha2_128f(_))) => key,
        // None yet, or a write cut short: made (again).
        _ => {
            match std::fs::remove_file(&next) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    return Err(err).with_context(|| format!("remove {}", next.display()));
                }
            }
            let key = ApplicationKeypair::generate(Algorithm::SlhDsaSha2_128f)
                .context("generate witmproxy's application key")?;
            write_new_secret(&next, key.to_secret_text().as_bytes())?;
            key
        }
    };
    std::fs::rename(&next, path)
        .with_context(|| format!("rename {} to {}", next.display(), path.display()))?;
    info!(
        path = %path.display(),
        from = %icanhaz_client::session::fingerprint(&old.public()),
        to = %key.public().fingerprint(),
        algorithm = %key.public().algorithm(),
        kept = %kept.display(),
        "moved witmproxy's icanhaz application key to SLH-DSA; the Ed25519 key is kept for the \
         daemons that know witmproxy by it"
    );
    Ok(key)
}

/// [`KEY_MOVE_LOCK_FILE`], held until the file returned is dropped. A
/// start holds it for as long as a key takes to write, and the system
/// releases it with a process that dies holding it.
fn hold_key_move_lock(instance_root: &Path) -> Result<std::fs::File> {
    let path = instance_root.join(KEY_MOVE_LOCK_FILE);
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let file = options
        .open(&path)
        .with_context(|| format!("open {}", path.display()))?;
    file.lock()
        .with_context(|| format!("lock {}", path.display()))?;
    Ok(file)
}

/// Whether `err` is [`write_new_secret`] finding its file there already.
fn already_exists(err: &anyhow::Error) -> bool {
    err.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| e.kind() == std::io::ErrorKind::AlreadyExists)
    })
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

    /// The pins of `instance_root` under `address` as given (an iroh
    /// daemon's `iroh:<node id>`, whose node id is the address).
    pub fn keyed(instance_root: &Path, address: &str) -> Self {
        Self {
            path: instance_root.join(PINS_FILE),
            address: address.to_string(),
            identity: None,
        }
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

    /// Remove what is recorded for this address (the binding forgotten,
    /// when `auto` steps down from a daemon that is gone). `false` when
    /// nothing was.
    pub fn forget(&self) -> Result<bool> {
        let mut pins = self.all().context("read the pins to update them")?;
        if pins.remove(&self.address).is_none() {
            return Ok(false);
        }
        let text = serde_json::to_vec_pretty(&pins).context("encode the pins")?;
        let aside = self.path.with_extension("json.new");
        crate::util::fs_secure::write_secret(&aside, text)
            .with_context(|| format!("write {}", aside.display()))?;
        std::fs::rename(&aside, &self.path)
            .with_context(|| format!("replace {}", self.path.display()))?;
        Ok(true)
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
/// directory), else the icanhaz home (`~/.icanhaz`, the tray's and a plain
/// `icanhazd`'s; [`icanhaz_client::home`]).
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
    icanhaz_client::home::home()
}

/// A client for the daemon at `url` that somebody else runs (the tray), as
/// witmproxy: refused beyond loopback; refused without an identity to pin
/// (see [`PinFile`]); every socket proves witmproxy's key against the pin
/// before anything else, registering first (consent at the daemon, the
/// reply checked against the pin) where the daemon does not know witmproxy.
///
/// A daemon that is not there yet is not fatal (the first call connects); a
/// daemon that is there and fails the check, or refuses witmproxy, is.
///
/// `read` is the daemon's identity file as the caller already read it
/// (`auto`'s probe): used in its place, so the file is not read twice.
#[allow(
    clippy::too_many_arguments,
    reason = "each says where the daemon is or how it is trusted; one call site each"
)]
async fn connect_remote(
    url: &str,
    pin: Option<&str>,
    read: Option<ezcap::PublicKey>,
    dir: Option<&Path>,
    instance_root: &Path,
    serve: bool,
    refusal: OnRefusal,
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
        None => match (pins.recorded().context("read the recorded pin")?, read) {
            (Some(recorded), _) => (recorded, format!("the pin recorded in {PINS_FILE}")),
            (None, Some(read)) => (
                read,
                format!(
                    "{}, as auto's probe read it",
                    identity_dir
                        .join(icanhaz_client::session::IDENTITY_FILE)
                        .display()
                ),
            ),
            (None, None) => match icanhaz_client::session::read_identity_file(&identity_dir) {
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
    let keys = application_keys(instance_root).context("load witmproxy's key")?;
    let mut session =
        icanhaz_client::Session::new(daemons::APPLICATION, keys.current, pins.trusting(identity))
            .registering(REGISTER_REASON)
            .with_repin_hint(
                "If that daemon was replaced or reset on purpose, start witmproxy once with \
                 `--plugins-icanhaz-pin {identity}` (after checking it with `icanhaz identity` \
                 there) to trust it",
            );
    // A daemon that knows witmproxy by the key it had is moved to this one
    // on the first socket (`applications.rekey`).
    if let Some(previous) = keys.ed25519 {
        session = session.moving_from(previous);
    }
    let client = icanhaz_client::MuxClient::authenticated(url, session)
        .with_context(|| format!("icanhaz url `{url}`"))?;
    // Serving: declared (with `serve`) on every socket, right after its
    // session, so the daemon's route follows each reconnect.
    let provided = if serve {
        Some(Arc::new(provided::Serving::new()))
    } else {
        None
    };
    let client = match &provided {
        Some(serving) => declarations(true)
            .into_iter()
            .fold(client.serving(serving.server()), |client, declaration| {
                client.declaring(declaration)
            }),
        None => client,
    };
    // Registration may wait on the human at the tray.
    match Client::call(CONSENT_DEADLINE, client.establish()).await {
        Ok(()) => info!(
            url,
            "witmproxy's session with the icanhaz daemon is established"
        ),
        Err(icanhaz_client::CallError::Unreachable(err))
            if icanhaz_client::session::is_refused(&err) =>
        {
            match refusal {
                OnRefusal::Fatal => {
                    return Err(err).with_context(|| format!("the icanhaz daemon at {url}"));
                }
                // Not a daemon `auto` has bound to before, and not the one
                // its identity file names: the caller goes on as if there
                // were no user's daemon.
                OnRefusal::Auto { recorded: false } if answered_as(&err).is_some() => {
                    return Err(err).with_context(|| format!("the icanhaz daemon at {url}"));
                }
                // An answer, not an absence (the human refused witmproxy,
                // or the daemon this data directory bound to came back as
                // another identity): no child is started behind its back,
                // and plugins hold nothing at it until that changes.
                OnRefusal::Auto { .. } => warn!(
                    url,
                    "the user's icanhaz daemon refused witmproxy ({err:#}): plugins hold \
                     nothing there until that changes, and no child is started in its place \
                     (`--plugins-icanhaz child` is the way out)"
                ),
            }
        }
        Err(err) => tracing::warn!(
            url,
            "the icanhaz daemon is not reachable yet ({err}); witmproxy connects on first use"
        ),
    }
    Ok(Icanhaz::new(Client::Mux(client))
        .with_identity(&identity)
        .with_provided(provided))
}

/// What [`connect_remote`] does when the daemon refuses witmproxy at start.
#[derive(Clone, Copy, Debug)]
enum OnRefusal {
    /// The start fails (a daemon named explicitly).
    Fatal,
    /// `auto`'s user's daemon: an identity that is not the identity file's
    /// fails (`recorded: false`, so the caller falls to a child); anything
    /// else is said and the start goes on.
    Auto { recorded: bool },
}

/// The identity a refusing daemon answered as, when that was the refusal.
fn answered_as(err: &anyhow::Error) -> Option<ezcap::PublicKey> {
    err.chain()
        .find_map(|e| e.downcast_ref::<icanhaz_client::Refused>())
        .and_then(|refused| refused.answered)
}

/// [`start`], for a one-off command (`witm plugin add`) beside a proxy that
/// may be running: in the modes that may own a daemon (`child`, `auto`),
/// when a daemon already answers on the data directory's socket (the
/// running proxy's), this command connects to it as witmproxy, trusting the
/// identity in that directory, rather than start a second daemon over the
/// same store (host review F6). With nothing answering there it starts its
/// own, as [`start`] does (`auto` resolving as at a proxy's start, by the
/// same function).
pub async fn start_for_command(
    options: &IcanhazOptions,
    instance_root: &Path,
) -> Result<Option<Running>> {
    let mode = Mode::parse(options.mode.as_deref()).context("read --plugins-icanhaz")?;
    #[cfg(unix)]
    if matches!(mode, Mode::Child | Mode::Auto) {
        let dir = options
            .dir
            .clone()
            .unwrap_or_else(|| instance_root.join("icanhaz"));
        let socket = dir.join(daemons::CHILD_SOCKET);
        if tokio::net::UnixStream::connect(&socket).await.is_ok() {
            info!(socket = %socket.display(), "an icanhaz daemon already serves this data directory; using it");
            let url = format!("unix:{}", socket.display());
            // Not serving: the running proxy serves, and a declare with
            // `serve` from here would move the daemon's route to this
            // short-lived socket.
            let running = connect_remote(
                &url,
                None,
                None,
                Some(&dir),
                instance_root,
                false,
                OnRefusal::Fatal,
            )
            .await
            .context("connect to the running icanhaz daemon")?;
            let lease = Duration::from_secs(options.lease.unwrap_or(0));
            return Ok(Some(Running {
                icanhaz: running.with_lease(lease),
                daemon: None,
                resolution: None,
            }));
        }
    }
    #[cfg(not(unix))]
    let _ = mode;
    // Nor here: a command serves nothing (see `connect_remote` above).
    start_serving(options, instance_root, &StartOverrides::default(), false).await
}

/// The daemon `witm icanhaz` hands the `icanhaz` command line: the one this
/// instance uses, found without starting anything.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandDaemon {
    /// Its address (`unix:<socket>`, `ws://…`).
    pub url: String,
    /// Its data directory when the socket is the one there
    /// (`<dir>/icanhazd.sock`): the command line is pointed at the
    /// directory, so it takes the operator's connection (the socket's peer
    /// checked to be this user) and `icanhaz identity` reads the identity
    /// file there.
    pub data_dir: Option<std::path::PathBuf>,
    /// Why this one, for the one line `witm icanhaz` says.
    pub why: String,
}

/// Which daemon this instance uses, for `witm icanhaz` (W1): resolved as
/// `witm plugin add` resolves it with the proxy down, starting nothing.
/// A proxy running with a child: that child's socket (it answers). Else
/// `--plugins-icanhaz`: a URL as given; `child` the child's socket, running
/// or not; `auto` what [`icanhaz_auto::resolve`] says now (the user's
/// daemon by its recorded pin or its socket, else the child's socket).
/// `off`, `auto` resolving to none, and iroh are errors that say so.
pub async fn daemon_for_command(
    options: &IcanhazOptions,
    instance_root: &Path,
    home: &Path,
) -> Result<CommandDaemon> {
    let mode = Mode::parse(options.mode.as_deref()).context("read --plugins-icanhaz")?;
    let dir = options
        .dir
        .clone()
        .unwrap_or_else(|| instance_root.join("icanhaz"));
    let child_socket = daemons::child_socket(&dir).context("place the child's socket")?;
    let child = |why: String| CommandDaemon {
        url: format!("unix:{}", child_socket.display()),
        data_dir: Some(dir.clone()),
        why,
    };
    #[cfg(unix)]
    if matches!(mode, Mode::Child | Mode::Auto)
        && tokio::net::UnixStream::connect(&child_socket).await.is_ok()
    {
        return Ok(child("the running proxy's child".to_string()));
    }
    match mode {
        Mode::Off => anyhow::bail!(
            "this instance runs with --plugins-icanhaz off: it uses no icanhaz daemon"
        ),
        Mode::Iroh(locator) => anyhow::bail!(
            "this instance's daemon is reached over iroh ({locator}), which the icanhaz \
             command line does not dial; run it where that daemon runs"
        ),
        Mode::Remote(url) => {
            let data_dir = url
                .strip_prefix("unix:")
                .map(Path::new)
                .filter(|socket| {
                    socket.file_name() == Some(std::ffi::OsStr::new(daemons::CHILD_SOCKET))
                })
                .and_then(Path::parent)
                .map(Path::to_path_buf);
            Ok(CommandDaemon {
                url,
                data_dir,
                why: "--plugins-icanhaz".to_string(),
            })
        }
        Mode::Child => Ok(child(
            "--plugins-icanhaz child (not running now: `witm run` starts it)".to_string(),
        )),
        Mode::Auto => {
            let path = std::env::var_os("PATH");
            let resolution = icanhaz_auto::resolve(&icanhaz_auto::Search {
                home,
                instance_root,
                child_dir: &dir,
                bin: options.bin.as_deref(),
                path: path.as_deref(),
            })
            .await
            .context("resolve --plugins-icanhaz auto")?;
            match resolution.to {
                icanhaz_auto::Resolved::UserDaemon { socket, .. } => Ok(CommandDaemon {
                    url: format!("unix:{}", socket.display()),
                    data_dir: socket.parent().map(Path::to_path_buf),
                    why: format!("auto: the user's daemon; {}", resolution.reason),
                }),
                // Not `resolution.reason`: that says what a start would do
                // ("starting … as a child"), and this starts nothing.
                icanhaz_auto::Resolved::Child { .. } => Ok(child(
                    "auto: this instance's child's socket; no daemon is running for this \
                     instance now (`witm run` starts one)"
                        .to_string(),
                )),
                icanhaz_auto::Resolved::None => anyhow::bail!(
                    "--plugins-icanhaz auto resolves to none here ({}): there is no daemon to \
                     talk to",
                    resolution.reason
                ),
            }
        }
    }
}

/// A client for the daemon on another machine at `locator`
/// (`iroh:<node id>[?addr=…]`), over iroh, as witmproxy (the maintainer's
/// decision; `modes.md`, "A remote daemon, over iroh").
///
/// The node id in the locator **is** the pin: dialling it succeeds only
/// against the holder of that key. A `--plugins-icanhaz-pin`, or a pin
/// recorded for that node id, must be the same id, or start is refused;
/// nothing is learned on first use. witmproxy's iroh endpoint uses its
/// application key as its node key, so the peer key QUIC proves to the
/// daemon is the key witmproxy proves in `prove`. A daemon that is not
/// there yet is not fatal (the first call connects); one that refuses
/// witmproxy is.
/// The one record, in [`PINS_FILE`], of the identity of the daemon
/// witmproxy reaches over iroh.
#[cfg(feature = "remote")]
pub const IROH_PIN_SLOT: &str = "iroh";

#[cfg(feature = "remote")]
async fn connect_iroh(
    locator: &str,
    pin: Option<&str>,
    bind: Option<&str>,
    instance_root: &Path,
) -> Result<Icanhaz> {
    let bind: Option<std::net::SocketAddr> = bind
        .map(|b| {
            b.trim()
                .parse()
                .with_context(|| format!("read --plugins-icanhaz-iroh-bind `{b}`"))
        })
        .transpose()?;
    let identity = icanhaz_client::remote::locator_identity(locator)
        .with_context(|| format!("read --plugins-icanhaz `{locator}`"))?;
    // One slot for "the remote daemon", whatever its locator says: a record
    // keyed by the node id itself could only ever hold that node id, so a
    // locator changed to another one would be trusted silently (host review
    // of the iroh stream, item 9). Keyed so, a changed node id is refused
    // until the operator names it with `--plugins-icanhaz-pin`.
    let pins = PinFile::keyed(instance_root, IROH_PIN_SLOT);
    if let Some(pin) = pin {
        let pin: ezcap::PublicKey = pin
            .trim()
            .parse()
            .map_err(|e| anyhow::anyhow!("{e}"))
            .with_context(|| format!("read --plugins-icanhaz-pin `{pin}`"))?;
        anyhow::ensure!(
            pin == identity,
            "--plugins-icanhaz-pin {pin} is not the node id of {locator}: the locator's node \
             id is the daemon's identity, and both must name the same daemon"
        );
    } else if let Some(recorded) = pins.recorded().context("read the recorded pin")? {
        anyhow::ensure!(
            recorded == identity,
            "--plugins-icanhaz {locator}: witmproxy recorded {recorded} for this daemon, not \
             the locator's node id; if the daemon was replaced on purpose, start once with \
             `--plugins-icanhaz-pin {identity}`"
        );
    }
    info!(
        locator,
        identity = %identity,
        fingerprint = %icanhaz_client::session::fingerprint(&identity),
        "trusting the icanhaz daemon over iroh as its node id"
    );
    // Over iroh the endpoint's key is the application's: an Ed25519 one.
    let key = ed25519_key(instance_root).context("load witmproxy's Ed25519 key")?;
    let endpoint = icanhaz_client::remote::bind_endpoint(&key, bind)
        .await
        .context("bind witmproxy's iroh endpoint")?;
    let session = icanhaz_client::Session::new(daemons::APPLICATION, key, pins.trusting(identity))
        .registering(REGISTER_REASON);
    let client = icanhaz_client::remote::IrohClient::new(endpoint, locator, Some(session))
        .with_context(|| format!("read --plugins-icanhaz `{locator}`"))?;
    // TODO: serve over iroh once the daemon forwards calls on a remote
    // application's connection; until then the kinds are declared there
    // without `serve` (`Icanhaz::declare_kinds`).
    info!(
        locator,
        "witmproxy's provided interfaces ({}, {}) are served to a local daemon only, not over iroh",
        provided::PLUGIN_STORAGE,
        provided::PLUGINS
    );
    match Client::call(CONSENT_DEADLINE, client.establish()).await {
        Ok(()) => info!(
            locator,
            "witmproxy's session with the icanhaz daemon is established over iroh"
        ),
        Err(icanhaz_client::CallError::Unreachable(err))
            if icanhaz_client::session::is_refused(&err) =>
        {
            return Err(err).with_context(|| format!("the icanhaz daemon at {locator}"));
        }
        Err(err) => tracing::warn!(
            locator,
            "the icanhaz daemon is not reachable yet ({err}); witmproxy connects on first use"
        ),
    }
    Ok(Icanhaz::new(Client::Iroh(client)))
}

pub(crate) async fn start_with(
    options: &IcanhazOptions,
    instance_root: &Path,
    overrides: &StartOverrides,
) -> Result<Option<Running>> {
    start_serving(options, instance_root, overrides, true).await
}

/// [`start_with`], serving `witmproxy:host` through the daemon or not
/// ([`crate::plugins::provided`]): the proxy serves; a one-off command
/// (`witm plugin add`) must not, since the daemon routes each served
/// interface to the last session to declare it, and a command's socket
/// closes when it exits, leaving the running proxy's route pointing at it.
pub(crate) async fn start_serving(
    options: &IcanhazOptions,
    instance_root: &Path,
    overrides: &StartOverrides,
    serve: bool,
) -> Result<Option<Running>> {
    let lease = Duration::from_secs(options.lease.unwrap_or(0));
    let inference_timeout = options
        .inference_timeout_ms
        .map_or(DEFAULT_INFERENCE_TIMEOUT, Duration::from_millis);
    Ok(start_mode(options, instance_root, overrides, serve)
        .await
        .context("bring up the configured mode")?
        .map(|running| Running {
            icanhaz: running
                .icanhaz
                .with_lease(lease)
                .with_inference_timeout(inference_timeout),
            daemon: running.daemon,
            resolution: running.resolution,
        }))
}

async fn start_mode(
    options: &IcanhazOptions,
    instance_root: &Path,
    overrides: &StartOverrides,
    serve: bool,
) -> Result<Option<Running>> {
    let mode = Mode::parse(options.mode.as_deref()).context("read --plugins-icanhaz")?;
    let dir = options
        .dir
        .clone()
        .unwrap_or_else(|| instance_root.join("icanhaz"));
    // A test that resolves `auto` names a temporary home: the default is
    // the developer's `~/.icanhaz`, whose daemon a test would otherwise
    // find, probe and pin (critique A1).
    #[cfg(test)]
    assert!(
        !matches!(mode, Mode::Auto) || overrides.home.is_some(),
        "a test started `--plugins-icanhaz auto` without `StartOverrides::home`: it would \
         read the developer's ~/.icanhaz"
    );
    let home = overrides
        .home
        .clone()
        .unwrap_or_else(icanhaz_client::home::home);
    match mode {
        Mode::Auto => start_auto(options, instance_root, overrides, serve, &home, &dir).await,
        Mode::Off => {
            stepping_down(instance_root, &home, "off");
            Ok(None)
        }
        Mode::Remote(url) => Ok(Some(Running {
            icanhaz: connect_remote(
                &url,
                options.pin.as_deref(),
                None,
                options.dir.as_deref(),
                instance_root,
                serve,
                OnRefusal::Fatal,
            )
            .await
            .context("connect to the icanhaz daemon")?,
            daemon: None,
            resolution: None,
        })),
        #[cfg(feature = "remote")]
        Mode::Iroh(locator) => Ok(Some(Running {
            icanhaz: connect_iroh(
                &locator,
                options.pin.as_deref(),
                options.iroh_bind.as_deref(),
                instance_root,
            )
            .await
            .context("connect to the icanhaz daemon over iroh")?,
            daemon: None,
            resolution: None,
        })),
        #[cfg(not(feature = "remote"))]
        Mode::Iroh(locator) => anyhow::bail!(
            "--plugins-icanhaz {locator}: this witm was built without the `remote` feature \
             (rebuild with --features remote)"
        ),
        Mode::Child => {
            stepping_down(instance_root, &home, "child");
            let bin = icanhaz_auto::find_daemon_binary(
                options.bin.as_deref(),
                path_of(overrides).as_deref(),
            )
            .unwrap_or_else(|| daemons::daemon_binary(options.bin.as_deref()));
            start_child(options, instance_root, overrides, serve, &bin, &dir)
                .await
                .map(Some)
        }
    }
}

/// The `PATH` an `icanhazd` is looked for on.
fn path_of(overrides: &StartOverrides) -> Option<std::ffi::OsString> {
    overrides.path.clone().or_else(|| std::env::var_os("PATH"))
}

/// An operator who names `off` or `child` steps down on purpose from a user's
/// daemon this data directory bound to before: theirs to do, and said.
fn stepping_down(instance_root: &Path, home: &Path, mode: &str) {
    let socket = icanhaz_client::home::socket_in(home);
    let recorded = PinFile::new(instance_root, &format!("unix:{}", socket.display()))
        .and_then(|pins| pins.recorded());
    if let Ok(Some(_)) = recorded {
        info!(
            socket = %socket.display(),
            "--plugins-icanhaz {mode}: ignoring the user's icanhaz daemon this data directory \
             bound to before (`auto` would use it)"
        );
    }
}

/// `auto` (`docs/agent-2026-11-13/modes.md`, "Mission 7"): resolved once,
/// here, by [`icanhaz_auto::resolve`], and said in one line; then the
/// user's daemon, a child, or none. The choice holds until the next start.
async fn start_auto(
    options: &IcanhazOptions,
    instance_root: &Path,
    overrides: &StartOverrides,
    serve: bool,
    home: &Path,
    dir: &Path,
) -> Result<Option<Running>> {
    let path = path_of(overrides);
    let search = icanhaz_auto::Search {
        home,
        instance_root,
        child_dir: dir,
        bin: options.bin.as_deref(),
        path: path.as_deref(),
    };
    let mut resolution = icanhaz_auto::resolve(&search)
        .await
        .context("resolve --plugins-icanhaz auto")?;
    if let Some(gone) = resolution.gone.take() {
        resolution = step_down(resolution, gone, instance_root, overrides, serve).await;
    }
    // The user's daemon: the session under the pin (the recorded one, else
    // the identity file beside the socket; `connect_remote` resolves it as
    // for `unix:`). A daemon this data directory never bound to that
    // answers as another identity than its file names is not the user's
    // daemon: said, and the start goes on without it.
    if let icanhaz_auto::Resolved::UserDaemon { socket, recorded } = &resolution.to {
        let url = format!("unix:{}", socket.display());
        match connect_remote(
            &url,
            options.pin.as_deref(),
            resolution.identity,
            Some(home),
            instance_root,
            serve,
            OnRefusal::Auto {
                recorded: *recorded,
            },
        )
        .await
        {
            Ok(icanhaz) => {
                // Bound to a daemon this data directory had no pin for: a
                // changed binding, whose plugins are asked for again
                // (critique A 6).
                if !*recorded && serve {
                    crate::plugins::rebind::mark(instance_root, "bound to the user's daemon")
                        .context("record the changed binding")?;
                }
                say(&resolution, "the user's daemon");
                return Ok(Some(Running {
                    icanhaz,
                    daemon: None,
                    resolution: Some(resolution.clone()),
                }));
            }
            Err(err) if !*recorded && answered_as(&err).is_some() => {
                let mut warnings = std::mem::take(&mut resolution.warnings);
                warnings.push(format!(
                    "icanhaz: the user's daemon at {} is not trusted: it does not prove the \
                     identity in its {} ({err:#}). witmproxy goes on as if there were none",
                    socket.display(),
                    icanhaz_client::session::IDENTITY_FILE
                ));
                resolution = icanhaz_auto::without_user_daemon(
                    &search,
                    format!("the daemon at {} failed the handshake", socket.display()),
                    warnings,
                )
                .context("resolve --plugins-icanhaz auto")?;
            }
            Err(err) => return Err(err).context("connect to the user's icanhaz daemon"),
        }
    }
    match &resolution.to {
        icanhaz_auto::Resolved::Child { bin: Some(bin) } => {
            // A child in a directory that never had one: a changed binding
            // (critique A 6). `plugin add` on a fresh install made the store
            // and asked already, so this is a start after `off` or a step
            // down (marked there).
            if serve && !dir.join("icanhaz.db").exists() {
                crate::plugins::rebind::mark(instance_root, "a first child")
                    .context("record the changed binding")?;
            }
            say(&resolution, "a child");
            let running = start_child(options, instance_root, overrides, serve, bin, dir)
                .await
                .context("start the child `auto` resolved to")?;
            Ok(Some(Running {
                resolution: Some(resolution.clone()),
                ..running
            }))
        }
        icanhaz_auto::Resolved::Child { bin: None } => {
            say(&resolution, "a child (not found: an outage)");
            // The outage: a client that fails every call at once, bound to
            // the child's identity as it was, so the saved copy of the
            // plugins' grants serves under the lease.
            let socket = daemons::child_socket(dir).context("place the daemon's socket")?;
            let client = icanhaz_client::MuxClient::lazy(&format!("unix:{}", socket.display()))
                .context("the child's address")?;
            client.close().await;
            let mut icanhaz = Icanhaz::new(Client::Mux(client));
            // Without the identity the saved copy cannot be matched to this
            // daemon: said, and the copy is kept unrestored (`Mirror::load`).
            match icanhaz_client::session::read_identity_file(dir) {
                Ok(identity) => icanhaz = icanhaz.with_identity(&identity),
                Err(err) => warn!(
                    "icanhaz: the child's identity cannot be read ({err:#}): the saved copy of \
                     the plugins' grants is not restored until it can"
                ),
            }
            Ok(Some(Running {
                icanhaz,
                daemon: None,
                resolution: Some(resolution.clone()),
            }))
        }
        // `UserDaemon` returned above, or was replaced by the rest of the
        // table, which never resolves to it.
        icanhaz_auto::Resolved::None | icanhaz_auto::Resolved::UserDaemon { .. } => {
            say(&resolution, "none");
            Ok(None)
        }
    }
}

/// `auto` found the user's daemon this data directory bound to no longer
/// installed (`modes.md`, "Mission 8: a daemon that is gone", "What
/// stepping down does"): at a proxy's start, once, (1) said at warn, with
/// why and what does not carry over; (2) the binding forgotten, the saved
/// copy of that daemon's grants first and the pin last, so a failure
/// between them leaves the pin and the next start tries again; (3) the
/// rest of the table, already in `resolution`; (4) the changed binding
/// is recorded (`rebind::mark`, first of all), and once the new daemon's
/// session is proved and `held` read, installed plugins it holds nothing
/// for are asked for again (`rebind::ask_again`).
///
/// Not at a one-off command's start (`serve` false: `witm plugin add`
/// beside a proxy that may be running), nor without the database: then it
/// is an outage, said, and the proxy's next start steps down. Nor when
/// forgetting fails: an outage, said with the reason.
async fn step_down(
    resolution: icanhaz_auto::Resolution,
    gone: icanhaz_auto::Gone,
    instance_root: &Path,
    overrides: &StartOverrides,
    serve: bool,
) -> icanhaz_auto::Resolution {
    let outage = |why: String| icanhaz_auto::Resolution {
        to: icanhaz_auto::Resolved::UserDaemon {
            socket: gone.socket.clone(),
            recorded: true,
        },
        reason: format!(
            "this data directory bound to the user's daemon at {} before; it is no longer \
             installed, but {why}: an outage",
            gone.socket.display()
        ),
        warnings: vec![format!(
            "icanhaz: the user's daemon at {} is no longer installed ({}), but {why}. Until \
             then it is an outage: plugins keep what the saved copy of their grants holds",
            gone.socket.display(),
            gone.why
        )],
        identity: None,
        gone: None,
    };
    let Some(db) = overrides.db.as_ref().filter(|_| serve) else {
        return outage("this command does not step down; the proxy's next start does".into());
    };
    let pins = match PinFile::new(instance_root, &format!("unix:{}", gone.socket.display())) {
        Ok(pins) => pins,
        Err(err) => return outage(format!("its pin cannot be forgotten ({err:#})")),
    };
    // The binding changes here: remembered first, so a process that dies
    // between this and asking still asks at the next start (critique A 6).
    if let Err(err) = crate::plugins::rebind::mark(instance_root, "stepped down") {
        return outage(format!("the change cannot be recorded ({err:#})"));
    }
    if let Err(err) = crate::plugins::mirror::forget_saved(db).await {
        return outage(format!(
            "the saved copy of its grants cannot be removed ({err:#})"
        ));
    }
    if let Err(err) = pins.forget() {
        return outage(format!("its pin cannot be forgotten ({err:#})"));
    }
    let goes_to = match &resolution.to {
        icanhaz_auto::Resolved::Child { .. } => "a child",
        _ => "no icanhaz",
    };
    let mut warnings = vec![format!(
        "icanhaz: the user's daemon this data directory bound to (at {}, identity {}) is no \
         longer installed: {}. witmproxy goes back to {goes_to}; its pin and the saved copy of \
         its grants are removed, and grants and revocations made at that daemon do not carry \
         over: grants made at the old daemon are that daemon's; a plugin the new one knows \
         nothing of is asked for again",
        gone.socket.display(),
        icanhaz_client::session::fingerprint(&gone.pinned),
        gone.why
    )];
    warnings.extend(resolution.warnings);
    icanhaz_auto::Resolution {
        warnings,
        ..resolution
    }
}

/// The start's one line on what `auto` resolved to and why, and its
/// warnings, each once.
fn say(resolution: &icanhaz_auto::Resolution, to: &str) {
    info!("icanhaz: auto resolved to {to}: {}", resolution.reason);
    for warning in &resolution.warnings {
        warn!("{warning}");
    }
}

/// Start `bin` as a child with its data in `dir`, prove witmproxy's key to
/// it, and hand back the client and the daemon.
async fn start_child(
    options: &IcanhazOptions,
    instance_root: &Path,
    overrides: &StartOverrides,
    serve: bool,
    bin: &Path,
    dir: &Path,
) -> Result<Running> {
    // The bind and the consent are an owned daemon's: read (and refused if
    // malformed) only when there is one. witmproxy itself connects over the
    // child's Unix socket; a TCP port is served only when the operator names
    // one, for the command line.
    let tcp = daemons::parse_bind(options.bind.as_deref(), None)
        .context("read --plugins-icanhaz-bind")?;
    let consent =
        ConsentMode::parse(options.consent.as_deref()).context("read --plugins-icanhaz-consent")?;
    let keys = match &overrides.application_keys {
        Some(keys) => keys.clone(),
        None => application_keys(instance_root).context("load witmproxy's key")?,
    };
    // Whoever sets witmproxy's environment chooses the binary: said, by
    // its full path.
    info!(bin = %std::path::absolute(bin).unwrap_or_else(|_| bin.to_path_buf()).display(), "starting icanhazd");
    let extra: Vec<(&str, std::ffi::OsString)> = overrides
        .db_key
        .iter()
        .map(|key| ("ICANHAZ_DB_KEY", key.into()))
        .chain(
            overrides
                .child_env
                .iter()
                .map(|(name, value)| (name.as_str(), value.into())),
        )
        .collect();
    let serving = if serve {
        Some(Arc::new(provided::Serving::new()))
    } else {
        None
    };
    let child = daemons::ChildDaemon::start_serving(
        bin,
        dir,
        tcp,
        consent,
        Some(&keys),
        &extra,
        serving.as_ref().map(|s| (s.server(), declarations(true))),
        overrides.start_deadline.unwrap_or(daemons::START_DEADLINE),
    )
    .await
    .context("start the icanhaz daemon as a child")?;
    // The first session now: a child that is not the one started, or will
    // not have witmproxy's key, is a failed start, not a surprise at the
    // first plugin.
    let client = child.client();
    if let Err(err) = Client::call(SESSION_DEADLINE, client.establish()).await {
        child.stop().await;
        return Err(anyhow::Error::new(err))
            .context("prove witmproxy's key to the icanhaz daemon it started");
    }
    // witmproxy is an application on this socket, so plugin settings are
    // declared and kept at the child, where only witmproxy's own session
    // reaches them.
    Ok(Running {
        icanhaz: Icanhaz::new(Client::Mux(client))
            .with_identity(&child.ready().identity)
            .with_provided(serving),
        daemon: Some(Daemon::Child(child)),
        resolution: None,
    })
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
    /// A handle over `client`; plugin grants and settings live at that
    /// daemon. No lease: the mirror is trusted while the daemon is away.
    pub fn new(client: Client) -> Self {
        Self {
            client,
            lease: Duration::ZERO,
            identity: None,
            inference_timeout: DEFAULT_INFERENCE_TIMEOUT,
            provided: None,
            #[cfg(test)]
            reply_hook: None,
        }
    }

    /// The same handle, serving what `provided` registers (see the field).
    pub fn with_provided(mut self, provided: Option<Arc<provided::Serving>>) -> Self {
        self.provided = provided;
        self
    }

    /// Answer the daemon's forwarded calls from `registry`: the installed
    /// plugins and their storage. A no-op where nothing is served. Until
    /// this is called, a forwarded call is an error result.
    pub fn serve(&self, registry: &Arc<crate::plugins::registry::PluginRegistry>) {
        if let Some(serving) = &self.provided {
            serving.attach(registry);
        }
    }

    /// What serves the daemon's forwarded calls, if anything does (tests).
    #[cfg(test)]
    pub(crate) fn provided(&self) -> Option<&Arc<provided::Serving>> {
        self.provided.as_ref()
    }

    /// The same handle, with calls on the capabilities the daemon serves
    /// bounded by `timeout` (`--plugins-inference-timeout-ms`).
    pub fn with_inference_timeout(mut self, timeout: Duration) -> Self {
        self.inference_timeout = timeout;
        self
    }

    /// The bound on one call a plugin makes on `inference` or `annotator`.
    pub fn inference_timeout(&self) -> Duration {
        self.inference_timeout
    }

    /// The same handle, running `hook` with each `request-for` reply's
    /// token before the reply is applied (tests).
    #[cfg(test)]
    pub(crate) fn with_reply_hook(mut self, hook: ReplyHook) -> Self {
        self.reply_hook = Some(hook);
        self
    }

    /// The same handle, with the mirror trusted for `lease` after the
    /// daemon last answered (`--plugins-icanhaz-lease`; zero for always).
    pub fn with_lease(mut self, lease: Duration) -> Self {
        self.lease = lease;
        self
    }

    /// The same handle, knowing the daemon's identity.
    pub fn with_identity(mut self, identity: &ezcap::PublicKey) -> Self {
        self.identity = Some(identity.to_string());
        self
    }

    /// The daemon's identity, when known.
    pub fn identity(&self) -> Option<&str> {
        self.identity.as_deref()
    }

    /// The mirror's lease (zero: none).
    pub fn lease(&self) -> Duration {
        self.lease
    }

    /// How many sockets the client opened so far, for a mux client: the
    /// feed reconciles whenever this moves. `None` for a transport that
    /// does not reconnect.
    pub fn sockets_opened(&self) -> Option<u64> {
        match &self.client {
            Client::Mux(mux) => Some(mux.sockets_opened()),
            #[cfg(feature = "remote")]
            Client::Iroh(iroh) => Some(iroh.connections_opened()),
            _ => None,
        }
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
            configuration::declare(&self.client, &declared),
        )
        .await
        .with_context(|| format!("declaring {plugin_id}'s configuration at icanhaz"))?;
        res.map_err(|e| anyhow::anyhow!("icanhaz refused the declaration: {e}"))
    }

    /// Move an installed plugin's settings from where they were kept before
    /// they were keyed by publisher (its id) to its subject (second host
    /// review, 2), once: only when the subject has none and the id has
    /// some, which are then written under the subject and the id's
    /// declaration withdrawn. For plugins loaded from witmproxy's database
    /// (the ones installed before), never for a new install, which may be
    /// another publisher's. Returns whether anything moved.
    pub async fn migrate_settings(&self, old_id: &str, subject: &str) -> Result<bool> {
        let current = self
            .settings(subject)
            .await
            .context("read the settings under the subject")?;
        if current.values.is_some() {
            return Ok(false);
        }
        // Nothing declared under the id is the usual case: nothing to move.
        let Ok(old) = self.settings(old_id).await else {
            return Ok(false);
        };
        let Some(values) = old.values else {
            return Ok(false);
        };
        let wire: Vec<WireUserInput> = values
            .iter()
            .map(|u| WireUserInput {
                name: u.name.clone(),
                value: input_to_wire(&u.value),
            })
            .collect();
        Client::call(
            CONTROL_DEADLINE,
            configuration::configure(&self.client, &capability_name(subject), "", &wire),
        )
        .await
        .context("write the settings under the subject")?
        .map_err(|e| anyhow::anyhow!("icanhaz refused: {e}"))
        .context("move the settings")?;
        self.undeclare(old_id)
            .await
            .context("withdraw the settings kept under the id")?;
        info!(plugin = old_id, %subject, "moved the plugin's settings to its publisher's key");
        Ok(true)
    }

    /// Withdraw a plugin's schema (when it is deleted).
    pub async fn undeclare(&self, plugin_id: &str) -> Result<()> {
        let name = capability_name(plugin_id);
        let res = Client::call(
            CONTROL_DEADLINE,
            configuration::undeclare(&self.client, &name),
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
            configuration::configured(&self.client, &prefix),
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

    // --------------------------------------------------------------------------
    // Grants held at the daemon
    // --------------------------------------------------------------------------

    /// Declare witmproxy's worlds at the daemon ([`declarations`]: the
    /// host world when this handle serves, then the plugin world): a no-op
    /// when these very bytes are declared already. Returns the plugin
    /// world's digest, the one witmproxy's own kinds are checked against.
    /// When serving, asks once whether the daemon serves the host world for
    /// it, and says at warn, once a process, when it does not (a daemon
    /// from before W2).
    pub async fn declare_kinds(&self) -> Result<String> {
        let mut plugin_digest = None;
        for declaration in declarations(self.provided.is_some()) {
            let digest = Client::call(CONTROL_DEADLINE, apps::declare(&self.client, &declaration))
                .await
                .context("declare witmproxy's plugin kinds at icanhaz")?
                .map_err(refusal)
                .context("declare witmproxy's plugin kinds")?;
            plugin_digest = Some(digest);
        }
        if self.provided.is_some()
            && self.host_world_unserved().await
            && !OLD_DAEMON_SAID.swap(true, std::sync::atomic::Ordering::Relaxed)
        {
            warn!(
                "this icanhaz daemon is older than this proxy: it keeps one declaration per \
                 application, so `witmproxy:host` is not served through it (plugins are \
                 unaffected); upgrade icanhaz"
            );
        }
        plugin_digest.context("declare at least the plugin world (`declarations` always has it)")
    }

    /// Whether the daemon, right after [`declarations`], does not count a
    /// served interface of the host world among witmproxy's kinds: what a
    /// daemon from before W2 does, keeping only the last declaration (the
    /// plugin world) current. Asked with a call such a daemon answers: a
    /// `request-for` of `witmproxy:host/plugins` under a scope that is
    /// never valid. Both daemons check the kind before the scope and the
    /// scope before any consent, so no human is asked and nothing is
    /// granted: an old one refuses the kind (`unsupported`), a W2 one the
    /// scope (`invalid-scope`). Anything else (no answer) is not taken as
    /// old: nothing is said.
    pub(crate) async fn host_world_unserved(&self) -> bool {
        let want = WireKind::Provided(ProvidedRequest {
            kind: provided::PLUGINS.to_string(),
            app: daemons::APPLICATION.to_string(),
            pinned: None,
            declaration: None,
        });
        // An escape out of the clause's parentheses: refused by every
        // daemon's canonical form, before consent.
        let never = Scope {
            when: "true) || (true".to_string(),
            allow: "true".to_string(),
        };
        matches!(
            Client::call(
                CONTROL_DEADLINE,
                apps::request_for(
                    &self.client,
                    "witmproxy-probe",
                    &want,
                    &never,
                    "does this daemon serve witmproxy:host for witmproxy?",
                ),
            )
            .await,
            Ok(Err(Denied::Unsupported(_)))
        )
    }

    /// Ask for `kind` on `subject`'s behalf under `scope`: consent at the
    /// daemon, which may wait on a human. The daemon's refusal is the inner
    /// `Err`; no answer at all is the outer. `kind` is asked for as one of
    /// witmproxy's provided kinds pinned to the subject, or, for
    /// `inference`, as the daemon's own kind.
    pub async fn request_for(
        &self,
        subject: &str,
        kind: &CapabilityKind,
        scope: &ezcap::Scope,
        reason: &str,
    ) -> Result<Result<HeldGrant, Denied>> {
        self.request_wire(subject, &wanted(subject, kind), scope, reason)
            .await
            .with_context(|| format!("ask icanhaz for {} for {subject}", kind_path(kind)))
    }

    /// [`Icanhaz::request_for`] for any kind on the wire: a provided kind,
    /// or one the daemon serves (`inference`, a component grant).
    async fn request_wire(
        &self,
        subject: &str,
        want: &WireKind,
        scope: &ezcap::Scope,
        reason: &str,
    ) -> Result<Result<HeldGrant, Denied>> {
        let scope = Scope {
            when: scope.when.clone(),
            allow: scope.allow.clone(),
        };
        Client::call(
            CONSENT_DEADLINE,
            apps::request_for(&self.client, subject, want, &scope, reason),
        )
        .await
        .with_context(|| format!("ask icanhaz on {subject}'s behalf"))
    }

    /// Tighten a held grant in place (`applications.restrict`): what a
    /// narrowing from witmproxy's own UI or API is.
    pub async fn restrict(
        &self,
        token: &str,
        extra: &ezcap::Scope,
    ) -> Result<Result<HeldGrant, Denied>> {
        let extra = Scope {
            when: extra.when.clone(),
            allow: extra.allow.clone(),
        };
        Client::call(
            CONTROL_DEADLINE,
            apps::restrict(&self.client, token, &extra),
        )
        .await
        .context("narrow a grant at icanhaz")
    }

    /// Release one held grant.
    pub async fn release(&self, token: &str) -> Result<Result<bool, Denied>> {
        Client::call(CONTROL_DEADLINE, apps::release(&self.client, token))
            .await
            .context("release a grant at icanhaz")
    }

    /// Release everything held for `subject` (a plugin removed).
    pub async fn release_subject(&self, subject: &str) -> Result<Result<u32, Denied>> {
        Client::call(
            CONTROL_DEADLINE,
            apps::release_subject(&self.client, subject),
        )
        .await
        .with_context(|| format!("release {subject}'s grants at icanhaz"))
    }

    /// Revoke every grant of witmproxy's own `provided` kinds pinned to
    /// `subject`, whoever holds it (`applications.revoke-pinned`): the
    /// plugin is gone (removed, or replaced by another publisher's), and a
    /// later plugin of that subject is asked about again by whoever wants
    /// its storage. Best effort, logged: a daemon that does not answer
    /// keeps those grants, which then reach no storage (no installed plugin
    /// is that subject) until the plugin is installed again, and the tray
    /// can revoke them.
    /// Whether the daemon did it.
    pub async fn withdraw_pin(&self, subject: &str) -> bool {
        match Client::call(CONTROL_DEADLINE, apps::revoke_pinned(&self.client, subject)).await {
            Ok(Ok(0)) => true,
            Ok(Ok(n)) => {
                info!("revoked {n} grants other programs held on {subject}");
                true
            }
            Ok(Err(denied)) => {
                warn!(
                    "icanhaz refused to revoke the grants pinned to {subject}: {}",
                    denied_text(&denied)
                );
                false
            }
            Err(err) => {
                warn!(
                    "could not revoke the grants pinned to {subject} at icanhaz: {err:#}; they \
                     reach nothing until it is installed again, and the next reconcile revokes \
                     them"
                );
                false
            }
        }
    }

    /// Everything witmproxy holds, with the feed's cursor read with it.
    pub async fn held(&self) -> Result<Holdings> {
        Client::call(CONTROL_DEADLINE, apps::held(&self.client))
            .await
            .context("read what witmproxy holds at icanhaz")?
            .map_err(refusal)
            .context("read what witmproxy holds")
    }

    /// The changes after `after`, waiting up to `wait` for one.
    pub async fn changes(&self, after: &Cursor, wait: Duration) -> Result<ChangeBatch> {
        let wait_ms = u32::try_from(wait.as_millis()).unwrap_or(u32::MAX);
        Client::call(
            wait + CONTROL_DEADLINE,
            apps::changes(&self.client, Some(after.clone()), wait_ms),
        )
        .await
        .context("follow witmproxy's grants at icanhaz")?
        .map_err(refusal)
        .context("follow witmproxy's grants")
    }

    /// Get the plugin `subject` names (its id and its publisher key, see
    /// [`crate::plugins::WitmPlugin::subject`]) what it wants, as far as the
    /// human at the daemon approves, one capability at a time, and record
    /// what was decided in each capability's `granted`.
    ///
    /// - The logger is witmproxy's own to grant (decision 4): granted, and
    ///   never sent.
    /// - A grant the daemon already holds for the subject is kept without
    ///   asking only as `reuse` allows (host review F1): for the very
    ///   component installed again, or for an upgrade whose proposal the
    ///   held scope contains (narrowed at the daemon to the proposal). A
    ///   subject nothing installed has (a first install, grants left by a
    ///   release that failed) is always asked.
    /// - Otherwise `request-for`, and only once the new grant is approved
    ///   is the one it replaces released (F5); a refused upgrade keeps what
    ///   the installed version held of a kind witmproxy serves, met with the
    ///   new proposal. The reply goes through [`Mirror::apply_reply`] like
    ///   any change, so a revocation the feed delivered first wins.
    /// - A kind the daemon serves (`inference`, `annotator`) is admitted
    ///   there, so nothing here can narrow a held grant to a new proposal:
    ///   one is kept across an upgrade only if the installed version asked
    ///   for it for the same purpose and its scope contains the new
    ///   proposal, narrowed at the daemon (`restrict`) when wider; a refusal
    ///   leaves it ungranted. An inference grant lent to the annotator is
    ///   never the plugin's model, nor the reverse (fix round, item 1).
    /// - A refusal leaves the capability ungranted; a daemon that does not
    ///   answer is an error, and nothing is granted by accident.
    pub async fn decide(
        &self,
        mirror: &Mirror,
        subject: &str,
        reuse: Reuse,
        reason: &str,
        capabilities: &mut [PluginCapability],
    ) -> Result<()> {
        // What the installed version was granted (proposals are only what
        // was granted), read before this ask replaces it: a grant the daemon
        // serves is kept only for a purpose it was asked and granted for.
        let installed = Installed {
            model: mirror.proposes(subject, &CapabilityKind::Inference),
            annotator: mirror.proposes(subject, &CapabilityKind::Annotator),
        };
        mirror.set_asked(subject, capabilities);
        self.declare_kinds()
            .await
            .context("declare the plugin kinds before asking")?;
        // The annotator last: it is lent an inference grant, decided first.
        let mut annotator = None;
        for (at, cap) in capabilities.iter_mut().enumerate() {
            let kind = cap.inner.kind;
            if kind == CapabilityKind::Annotator {
                annotator = Some(at);
                continue;
            }
            let proposed = match proposal_of(cap) {
                None => {
                    cap.granted = true;
                    continue;
                }
                Some(Ok(proposed)) => proposed,
                Some(Err(err)) => {
                    warn!(plugin = subject, kind = %kind_path(&kind), %err, "capability not asked for: its proposed scope has no canonical form");
                    cap.granted = false;
                    continue;
                }
            };
            let why = format!("{} ({reason})", describe(&kind));
            let want = wanted(subject, &kind);
            let purpose = match kind {
                CapabilityKind::Inference => Purpose::Model,
                _ => Purpose::Plain,
            };
            let one = One {
                kind: &kind,
                purpose,
                want: &want,
                proposed: &proposed,
                why: &why,
            };
            cap.granted = self
                .decide_one(mirror, subject, reuse, &installed, one, |_| true)
                .await
                .with_context(|| format!("decide {}", kind_path(&kind)))?;
        }
        if let Some(at) = annotator {
            let granted = self
                .decide_annotator(mirror, subject, reuse, &installed, reason, capabilities, at)
                .await
                .context("decide the annotator")?;
            if let Some(cap) = capabilities.get_mut(at) {
                cap.granted = granted;
            }
        }
        // What is proposed from now on is what was granted.
        mirror.set_proposals(subject, capabilities);
        Ok(())
    }

    /// One wanted capability (`one.kind`, for `one.purpose`, asked for as
    /// `one.want` under `one.proposed`): kept if held for that purpose and
    /// `reuse` allows it (and `keep` says the held grant is still the right
    /// one), else asked for, with the grant it replaces released only once
    /// the new one is approved. Returns whether the capability is granted
    /// now (for a lent grant: whether one is held to lend).
    async fn decide_one(
        &self,
        mirror: &Mirror,
        subject: &str,
        reuse: Reuse,
        installed: &Installed,
        one: One<'_>,
        keep: impl Fn(&str) -> bool,
    ) -> Result<bool> {
        let One {
            kind,
            purpose,
            want,
            proposed,
            why,
        } = one;
        let served = grants::served_by_daemon(kind);
        let mut held = match purpose {
            Purpose::Plain => mirror.held_for(subject, kind),
            Purpose::Model => mirror.inference_held_for(subject, true),
            Purpose::Lent => mirror.inference_held_for(subject, false),
        };
        let granted_now = |mirror: &Mirror| match purpose {
            Purpose::Lent => mirror.inference_held_for(subject, false).is_some(),
            _ => mirror.enforces(subject, kind),
        };
        // Nothing of this subject is installed: what is held (for this
        // purpose) is left over (a removal whose release did not reach the
        // daemon), and goes before anything is asked, so a refusal leaves
        // nothing (second host review, 3).
        if reuse == Reuse::Never
            && let Some((old, _)) = held.take()
        {
            match self
                .release(&old)
                .await
                .context("release a leftover grant")?
            {
                Ok(_) => mirror.released(&old),
                Err(denied) => {
                    warn!(plugin = subject, kind = %kind_path(kind), why = %denied_text(&denied), "icanhaz refused to release a leftover grant")
                }
            }
        }
        // Kept without asking (F1): only what an installed plugin of
        // this very publisher holds, for the same component, or for an
        // upgrade whose proposal it contains. For a kind the daemon serves,
        // also only for a purpose the installed version asked it for.
        if let Some((token, held)) = &held {
            let asked_for = !served
                || match purpose {
                    Purpose::Model => installed.model,
                    Purpose::Lent | Purpose::Plain => installed.annotator,
                };
            let kept = asked_for
                && keep(token)
                && match reuse {
                    Reuse::SameComponent => true,
                    Reuse::Upgrade => held.contains(proposed),
                    Reuse::Never => false,
                };
            if kept {
                let fits = if held != proposed && held.contains(proposed) {
                    self.narrow_held(mirror, subject, kind, token, held, proposed)
                        .await
                        .context("narrow the held grant to the proposal")?
                } else {
                    true
                };
                // Nothing here enforces a narrower proposal on what the
                // daemon serves: it is kept only once the daemon holds it so.
                if fits || !served {
                    let granted = granted_now(mirror);
                    info!(plugin = subject, kind = %kind_path(kind), granted, "capability already held at icanhaz");
                    return Ok(granted);
                }
            }
        }
        // Asked first; what was held is released only once the new one
        // is approved (F5), so a refusal leaves the installed version
        // what it had.
        match self
            .request_wire(subject, want, proposed, why)
            .await
            .with_context(|| format!("ask icanhaz about {}", kind_path(kind)))?
        {
            Ok(granted) => {
                let new = granted.token.clone();
                #[cfg(test)]
                if let Some(hook) = &self.reply_hook {
                    (hook.0)(new.clone()).await;
                }
                match purpose {
                    Purpose::Model => mirror.apply_model_reply(granted).await,
                    _ => mirror.apply_reply(granted).await,
                };
                let enforced = granted_now(mirror);
                if enforced {
                    info!(plugin = subject, kind = %kind_path(kind), "capability approved and held at icanhaz");
                } else {
                    warn!(plugin = subject, kind = %kind_path(kind), "capability approved with a scope witmproxy cannot enforce, or revoked already; left ungranted");
                }
                if let Some((old, _)) = held
                    && old != new
                {
                    self.release_replaced(mirror, subject, kind, &old)
                        .await
                        .context("release the grant the new one replaces")?;
                }
                Ok(enforced)
            }
            Err(denied) => {
                info!(plugin = subject, kind = %kind_path(kind), why = %denied_text(&denied), "capability refused");
                // A refused upgrade keeps what the installed version holds
                // of a kind witmproxy serves, enforced as the meet with the
                // new proposal: never wider than the new proposal, nor than
                // what the daemon holds. What the daemon serves cannot be
                // narrowed here: refused, it is not granted.
                Ok(!served
                    && held.is_some()
                    && reuse != Reuse::Never
                    && mirror.enforces(subject, kind))
            }
        }
    }

    /// Release `old` at the daemon (a new grant replaced it) and here.
    async fn release_replaced(
        &self,
        mirror: &Mirror,
        subject: &str,
        kind: &CapabilityKind,
        old: &str,
    ) -> Result<()> {
        match self.release(old).await.context("release at icanhaz")? {
            Ok(_) => mirror.released(old),
            Err(denied) => {
                warn!(plugin = subject, kind = %kind_path(kind), why = %denied_text(&denied), "icanhaz refused to release the replaced grant")
            }
        }
        Ok(())
    }

    /// The annotator: a component grant for the shipped annotate interface,
    /// lent the inference grant its model calls spend. That is the plugin's
    /// own when it asks for `inference` too (and then the annotator's
    /// `allow` must be `true`: the inference grant's scope is the budget);
    /// otherwise an inference grant is asked for on the plugin's behalf,
    /// with the annotator's `allow` as its scope, in the daemon's inference
    /// environment (`state.tokens < 30000`). That grant is held for the
    /// plugin like any other (the tray lists and revokes it) but recorded
    /// as lent, so it is never handed to the plugin as a model, now or
    /// after an upgrade. A held annotator is kept only while it is lent the
    /// inference grant it should be; a lent grant nothing spends any more
    /// (the plugin now lends its own model) is released.
    #[allow(clippy::too_many_arguments)]
    async fn decide_annotator(
        &self,
        mirror: &Mirror,
        subject: &str,
        reuse: Reuse,
        installed: &Installed,
        reason: &str,
        capabilities: &[PluginCapability],
        at: usize,
    ) -> Result<bool> {
        let Some(cap) = capabilities.get(at) else {
            return Ok(false);
        };
        let budget = match proposal_of(cap) {
            Some(Ok(scope)) => scope,
            _ => {
                warn!(
                    plugin = subject,
                    "the annotator not asked for: its `allow` has no canonical form"
                );
                return Ok(false);
            }
        };
        let own = capabilities
            .iter()
            .find(|c| c.inner.kind == CapabilityKind::Inference);
        let inference = CapabilityKind::Inference;
        let lent = match own {
            Some(own) if !own.granted => {
                info!(
                    plugin = subject,
                    "the annotator not asked for: the inference it would spend was not granted"
                );
                return Ok(false);
            }
            Some(_) if budget.allow != "true" => {
                warn!(plugin = subject, allow = %budget.allow, "the annotator not asked for: with the plugin's own inference grant lent to it, its budget is that grant's scope, so its `allow` must be `true`");
                return Ok(false);
            }
            Some(_) => mirror.inference_held_for(subject, true),
            None => {
                let why = format!("{} ({reason})", describe_lent());
                let want = wanted(subject, &inference);
                let one = One {
                    kind: &inference,
                    purpose: Purpose::Lent,
                    want: &want,
                    proposed: &budget,
                    why: &why,
                };
                let held = self
                    .decide_one(mirror, subject, reuse, installed, one, |_| true)
                    .await
                    .context("decide the annotator's inference grant")?;
                if !held {
                    info!(
                        plugin = subject,
                        "the annotator not asked for: its inference grant was refused"
                    );
                    return Ok(false);
                }
                mirror.inference_held_for(subject, false)
            }
        };
        let Some((lent, _)) = lent else {
            info!(
                plugin = subject,
                "the annotator not asked for: no inference grant is held to lend it"
            );
            return Ok(false);
        };
        let want = WireKind::Component(ComponentRequest {
            provides: ANNOTATE_INTERFACE.to_string(),
            provider: None,
            delegated: vec![lent.clone()],
            source: None,
        });
        let proposed = ezcap::Scope {
            when: "true".to_string(),
            allow: "true".to_string(),
        };
        let annotator = CapabilityKind::Annotator;
        let why = format!("{} ({reason})", describe(&annotator));
        let one = One {
            kind: &annotator,
            purpose: Purpose::Plain,
            want: &want,
            proposed: &proposed,
            why: &why,
        };
        let granted = self
            .decide_one(mirror, subject, reuse, installed, one, |token| {
                mirror.delegated_of(token).as_deref() == Some(std::slice::from_ref(&lent))
            })
            .await
            .context("decide the annotator's component grant")?;
        // The plugin now lends its own model: a grant held only to be lent
        // is spent by nothing.
        if granted
            && own.is_some()
            && let Some((stale, _)) = mirror.inference_held_for(subject, false)
        {
            self.release_replaced(mirror, subject, &inference, &stale)
                .await
                .context("release the inference grant no longer lent")?;
        }
        Ok(granted)
    }

    /// Narrow a held grant to a proposal it contains, at the daemon, so the
    /// tray shows what is enforced. Returns whether the daemon narrowed it.
    async fn narrow_held(
        &self,
        mirror: &Mirror,
        subject: &str,
        kind: &CapabilityKind,
        token: &str,
        held: &ezcap::Scope,
        proposed: &ezcap::Scope,
    ) -> Result<bool> {
        let extra = ezcap::Scope {
            when: if held.when == proposed.when {
                "true".to_string()
            } else {
                proposed.when.clone()
            },
            allow: if held.allow == proposed.allow {
                "true".to_string()
            } else {
                proposed.allow.clone()
            },
        };
        match self.restrict(token, &extra).await.context("restrict")? {
            Ok(narrowed) => {
                mirror.apply_reply(narrowed).await;
                Ok(true)
            }
            Err(denied) => {
                warn!(plugin = subject, kind = %kind_path(kind), why = %denied_text(&denied), "could not narrow the held grant at icanhaz; a kind witmproxy serves is enforced at the proposal regardless, one the daemon serves is asked for again");
                Ok(false)
            }
        }
    }
}

/// What a grant was asked for (fix round, item 1): an inference grant is
/// the plugin's own model or lent to its annotator, never both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Purpose {
    /// Not an inference grant: its kind says what it is for.
    Plain,
    /// The plugin's own model.
    Model,
    /// Lent to the plugin's annotator, never its model.
    Lent,
}

/// One capability as [`Icanhaz::decide_one`] decides it.
struct One<'a> {
    kind: &'a CapabilityKind,
    purpose: Purpose,
    want: &'a WireKind,
    proposed: &'a ezcap::Scope,
    why: &'a str,
}

/// Which kinds the daemon serves the installed version proposed, read
/// before a new proposal replaces them.
struct Installed {
    model: bool,
    annotator: bool,
}

/// Which grants already held for a subject an install may keep without
/// asking (host review F1). The subject already names the publisher key,
/// so these are all the same publisher's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reuse {
    /// Nothing of this subject is installed (a first install, or grants
    /// left behind by a release that did not reach the daemon): ask.
    Never,
    /// An installed plugin of this subject, another component: keep a held
    /// grant whose scope contains the new proposal.
    Upgrade,
    /// The very component installed again: keep what is held, as the tray
    /// may have narrowed it.
    SameComponent,
}

/// The daemon, over a session that proved its identity (or in process),
/// said witmproxy is not an application there (`not-authorized`): it was
/// removed at the tray, or its key changed. That is the daemon's word on
/// what witmproxy holds, nothing, not a transient error (second host
/// review, 1).
#[derive(Debug)]
pub struct NotAnApplication;

impl std::fmt::Display for NotAnApplication {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("icanhaz says witmproxy is not an application there (removed at the tray?)")
    }
}

impl std::error::Error for NotAnApplication {}

impl NotAnApplication {
    /// Whether `err` (anywhere in its chain) is this.
    pub fn is(err: &anyhow::Error) -> bool {
        err.chain().any(|e| e.is::<NotAnApplication>())
    }
}

/// A refusal as an error: [`NotAnApplication`] for `not-authorized`.
fn refusal(denied: Denied) -> anyhow::Error {
    match denied {
        Denied::NotAuthorized => anyhow::Error::new(NotAnApplication),
        other => anyhow::anyhow!("icanhaz refused: {}", denied_text(&other)),
    }
}

/// witmproxy's plugin world as it declares it, a binary WIT package with its
/// dependencies: the plugin capabilities, generated by `build.rs` from
/// `./wit`. Its digest moves with the plugin WIT.
pub const PLUGIN_DECLARED_WIT: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/declared-plugin-wit.wasm"));

/// witmproxy's host world as it declares it: the interfaces it serves other
/// programs (`witmproxy:host`), generated by `build.rs` from `./wit/host`
/// alone, so its digest moves only with `host.wit` (provided.md, W2).
pub const HOST_DECLARED_WIT: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/declared-host-wit.wasm"));

/// The plugin world with other bytes (a marker interface): what a plugin
/// WIT bump looks like to the daemon. Tests only.
#[cfg(test)]
pub(crate) const PLUGIN_DECLARED_WIT_OTHER: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/declared-plugin-wit-other.wasm"));

/// What witmproxy declared up to mission 7: the plugin world and
/// `witmproxy:host` in one world. Tests only (the switch from it).
#[cfg(test)]
pub(crate) const COMBINED_DECLARED_WIT: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/declared-combined-wit.wasm"));

/// The provider resources witmproxy serves that a plugin can be granted at
/// the daemon, by kind path: every one but the logger, which witmproxy
/// grants itself, and the two the daemon serves (`inference`, `annotator`),
/// which are asked for as the daemon's own kinds (`wanted`). Each gets an
/// admission environment at the daemon, built from [`PLUGIN_DECLARED_WIT`].
pub fn provider_kinds() -> Vec<String> {
    [CapabilityKind::LocalStorage, CapabilityKind::Clock]
        .iter()
        .map(kind_path)
        .collect()
}

/// What witmproxy asks the daemon for, for `subject`'s capability `kind`:
/// one of its provided kinds, pinned to the subject; `inference` itself
/// (any model the scope allows: `models` is left empty and the scope's
/// `call.args.request.model` says which); for the annotator, see
/// `Icanhaz::decide_annotator`, which names the lent grant.
fn wanted(subject: &str, kind: &CapabilityKind) -> WireKind {
    match kind {
        CapabilityKind::Inference => WireKind::Inference(InferenceRequest { models: Vec::new() }),
        _ => WireKind::Provided(ProvidedRequest {
            kind: kind_path(kind),
            app: daemons::APPLICATION.to_string(),
            pinned: Some(subject.to_string()),
            declaration: None,
        }),
    }
}

/// The event kinds, by kind path: opaque at the daemon (their `when` runs
/// over witmproxy's event environment, which the daemon does not have).
pub fn event_kinds() -> Vec<String> {
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind;
    [
        EventKind::Connect,
        EventKind::Request,
        EventKind::Response,
        EventKind::InboundContent,
        EventKind::Timer,
    ]
    .into_iter()
    .map(|event| kind_path(&CapabilityKind::HandleEvent(event)))
    .collect()
}

/// witmproxy's plugin world as declared at the daemon
/// (`applications.declare`): its plugin kinds, the provider kinds typed and
/// the event kinds opaque. It serves nothing: what it serves is the host
/// world's ([`host_declaration`]).
pub fn declaration() -> Declaration {
    Declaration {
        wit: bytes::Bytes::from_static(PLUGIN_DECLARED_WIT),
        kinds: provider_kinds(),
        opaque: event_kinds(),
        serve: Vec::new(),
    }
}

/// witmproxy's host world as declared at the daemon: the interfaces it
/// serves ([`provided::served`]), and no kind of its own.
pub fn host_declaration() -> Declaration {
    Declaration {
        wit: bytes::Bytes::from_static(HOST_DECLARED_WIT),
        kinds: Vec::new(),
        opaque: Vec::new(),
        serve: provided::served(),
    }
}

/// Whether [`Icanhaz::declare_kinds`] has said the daemon is older than W2:
/// once a process.
static OLD_DAEMON_SAID: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// What one connection declares, in order: with `serving` the host world,
/// and the plugin world last. One-off commands and iroh sessions serve
/// nothing, so they declare the plugin world alone and leave the host
/// world, and its route, to the running proxy.
///
/// The plugin world last (host A5 1): a daemon from before W2 keeps one
/// current declaration per application, the last declared, so against one
/// the plugin world stays current and every plugin keeps its grants; only
/// `witmproxy:host` is then unserved ([`Icanhaz::declare_kinds`] says so).
/// On a W2 daemon the order changes nothing: at the switch from the one
/// combined declaration the host world takes the served interfaces first
/// (the daemon says so once), then the plugin world replaces the combined
/// one in its slot.
pub fn declarations(serving: bool) -> Vec<Declaration> {
    let mut all = Vec::new();
    if serving {
        all.push(host_declaration());
    }
    all.push(declaration());
    all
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
        CapabilityKind::Inference => "witmproxy:plugin/capabilities.inference-client".to_string(),
        CapabilityKind::HandleEvent(event) => {
            format!("witmproxy:plugin/capabilities.handle-event.{event}")
        }
    }
}

fn describe(kind: &CapabilityKind) -> &'static str {
    match kind {
        CapabilityKind::Logger => "logging",
        CapabilityKind::Annotator => "labelling content under your rubric",
        CapabilityKind::LocalStorage => "local storage",
        CapabilityKind::Clock => "the clock",
        CapabilityKind::Inference => "a model",
        CapabilityKind::HandleEvent(_) => "handling proxy events",
    }
}

/// The reason shown for an inference grant asked for on a plugin's behalf,
/// to be lent to its annotator.
fn describe_lent() -> &'static str {
    "the model calls its content labelling makes"
}

#[cfg(test)]
mod tests {
    use super::*;
    use icanhaz_broker::broker::{BrokerProvider, Consent, GrantStore, Pairings};
    use icanhaz_broker::configuration::{Registry, Value};
    use icanhaz_broker::configuration_serve::{ConfigurationProvider, serve_tcp_all};
    use icanhaz_broker::store::Store;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    use crate::plugins::grants::{self, PluginKind};
    use crate::wasm::bindgen::ezco::ezcap::types::Scope as ScopeWire;
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::Capability as WitCapability;
    use icanhaz_broker::applications::{Applications, serve_tcp_session};
    use icanhaz_broker::approve::{Approval, PendingConsent};
    use icanhaz_broker::broker::Want;

    // --------------------------------------------------------------------------
    // witmproxy's key files
    // --------------------------------------------------------------------------

    #[cfg(unix)]
    fn mode_of(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::metadata(path).expect("there").permissions().mode() & 0o777
    }

    #[test]
    fn a_new_instance_gets_an_slh_dsa_key_and_keeps_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("instance");
        let keys = application_keys(&root).expect("generated");
        assert_eq!(
            keys.current.public().algorithm(),
            Algorithm::SlhDsaSha2_128f
        );
        assert!(keys.ed25519.is_none() && keys.succeeds().is_none());
        #[cfg(unix)]
        assert_eq!(mode_of(&root.join(APPLICATION_KEY_FILE)), 0o600);
        let again = application_keys(&root).expect("read");
        assert_eq!(again.current.public(), keys.current.public());
        assert!(!root.join(ED25519_KEY_FILE).exists());

        // iroh wants an Ed25519 key: one is made beside it, once.
        let ed = ed25519_key(&root).expect("generated");
        assert_eq!(ed25519_key(&root).expect("read").public(), ed.public());
        let keys = application_keys(&root).expect("read");
        assert_eq!(
            keys.current.public(),
            again.current.public(),
            "the key is the same"
        );
        assert_eq!(keys.ed25519.map(|k| k.public()), Some(ed.public()));
        #[cfg(unix)]
        assert_eq!(mode_of(&root.join(ED25519_KEY_FILE)), 0o600);
    }

    #[test]
    fn an_ed25519_key_file_is_moved_on_and_the_old_key_kept() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        let old = ezcap::Keypair::generate().expect("a key");
        // As an older witmproxy wrote it (and as someone may have copied it,
        // world-readable).
        std::fs::write(root.join(APPLICATION_KEY_FILE), hex::encode(old.to_bytes()))
            .expect("written");
        let keys = application_keys(root).expect("moved");
        assert_eq!(
            keys.current.public().algorithm(),
            Algorithm::SlhDsaSha2_128f
        );
        assert_eq!(
            keys.ed25519.as_ref().map(|k| k.public()),
            Some(old.public())
        );
        assert_eq!(keys.succeeds(), Some(ApplicationKey::from(old.public())));
        assert!(!root.join(format!("{APPLICATION_KEY_FILE}.new")).exists());
        #[cfg(unix)]
        {
            assert_eq!(mode_of(&root.join(APPLICATION_KEY_FILE)), 0o600);
            assert_eq!(mode_of(&root.join(ED25519_KEY_FILE)), 0o600);
        }
        // Moved once: the next start reads the same keys, and iroh's key is
        // the old one.
        let again = application_keys(root).expect("read");
        assert_eq!(again.current.public(), keys.current.public());
        assert_eq!(ed25519_key(root).expect("kept").public(), old.public());
    }

    /// Starts that find the old key together move it once: each ends with
    /// the key the file holds, the first having made it.
    #[test]
    fn starts_that_move_a_key_together_agree_on_the_new_one() {
        const STARTS: usize = 8;
        for _ in 0..20 {
            let dir = tempfile::tempdir().expect("tempdir");
            let root = dir.path().to_path_buf();
            let old = ezcap::Keypair::generate().expect("a key");
            std::fs::write(root.join(APPLICATION_KEY_FILE), hex::encode(old.to_bytes()))
                .expect("written");
            let together = std::sync::Arc::new(std::sync::Barrier::new(STARTS));
            let starts: Vec<_> = (0..STARTS)
                .map(|_| {
                    let (root, together) = (root.clone(), std::sync::Arc::clone(&together));
                    std::thread::spawn(move || {
                        together.wait();
                        application_keys(&root).expect("moved")
                    })
                })
                .collect();
            let ended: Vec<ApplicationKeys> = starts
                .into_iter()
                .map(|start| start.join().expect("a start"))
                .collect();
            let on_file = application_key(&root).expect("read").public();
            for keys in ended {
                assert_eq!(keys.current.public(), on_file);
                assert_eq!(keys.ed25519.map(|k| k.public()), Some(old.public()));
            }
            assert!(!root.join(format!("{APPLICATION_KEY_FILE}.new")).exists());
        }
    }

    #[test]
    fn a_move_cut_short_is_finished_with_what_it_wrote() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        let old = ezcap::Keypair::generate().expect("a key");
        let write_old = || {
            std::fs::write(root.join(APPLICATION_KEY_FILE), hex::encode(old.to_bytes()))
                .expect("written")
        };
        let next = root.join(format!("{APPLICATION_KEY_FILE}.new"));

        // Cut short after the old key was kept and the new one written:
        // that new key is the one.
        write_old();
        std::fs::write(root.join(ED25519_KEY_FILE), hex::encode(old.to_bytes())).expect("kept");
        let made = ApplicationKeypair::generate(Algorithm::SlhDsaSha2_128f).expect("a key");
        std::fs::write(&next, made.to_secret_text()).expect("written");
        let keys = application_keys(root).expect("moved");
        assert_eq!(keys.current.public(), made.public());
        assert!(!next.exists());

        // Cut short in the middle of writing the new key: made again.
        write_old();
        std::fs::write(&next, "slh-dsa-sha2-128f:0123").expect("written");
        let keys = application_keys(root).expect("moved");
        assert_eq!(
            keys.current.public().algorithm(),
            Algorithm::SlhDsaSha2_128f
        );
        assert_ne!(keys.current.public(), made.public());
        assert_eq!(keys.ed25519.map(|k| k.public()), Some(old.public()));

        // Another Ed25519 key kept already: witmproxy cannot tell which is
        // its own, and says so rather than guess.
        write_old();
        let other = ezcap::Keypair::generate().expect("a key");
        std::fs::write(root.join(ED25519_KEY_FILE), hex::encode(other.to_bytes()))
            .expect("written");
        let err = application_keys(root).expect_err("two Ed25519 keys");
        assert!(
            format!("{err:#}").contains("move one of them aside"),
            "{err:#}"
        );
    }

    /// A daemon in this process, over loopback TCP, where witmproxy is a
    /// configured application with a session bound (the listener stands for
    /// one socket; see `serve_tcp_session`), deciding by `consent`.
    struct InProcess {
        icanhaz: Icanhaz,
        grants: Arc<std::sync::Mutex<GrantStore>>,
        /// The daemon's applications registry, as the tray holds it.
        apps: Applications,
        task: tokio::task::JoinHandle<()>,
    }

    async fn in_process(consent: Consent) -> InProcess {
        const CHANNEL: &str = "in-process-test-socket";
        let grants = GrantStore::shared();
        let broker = BrokerProvider::new(grants.clone(), consent, Pairings::shared());
        let sessions = icanhaz_broker::AppSessions::new();
        let apps = Applications::new(broker.clone(), sessions.clone());
        let key = ezcap::Keypair::generate().expect("a key");
        apps.configure(daemons::APPLICATION, key.public())
            .expect("configured");
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let template = icanhaz_broker::ReqCtx {
            conn: Some(icanhaz_broker::next_connection()),
            channel: Some(CHANNEL.to_string()),
            ..Default::default()
        };
        let tray_apps = apps.clone();
        let task = tokio::spawn(async move {
            let _ = serve_tcp_session(listener, template, sessions, broker, apps).await;
        });
        let socket = Client::tcp(addr);
        let identity = grants.lock().expect("lock").identity();
        // The serve registers its handlers before it accepts: retry the
        // handshake until it answers.
        let mut last = None;
        for _ in 0..200 {
            match icanhaz_broker::applications::session(
                &socket,
                daemons::APPLICATION,
                &key,
                &identity,
                CHANNEL,
            )
            .await
            {
                Ok(()) => {
                    return InProcess {
                        icanhaz: Icanhaz::tcp(addr),
                        grants,
                        apps: tray_apps,
                        task,
                    };
                }
                Err(err) => last = Some(err),
            }
            tokio::task::yield_now().await;
        }
        panic!("the in-process daemon never came up: {last:?}");
    }

    fn cap(kind: CapabilityKind, when: &str, allow: &str) -> PluginCapability {
        PluginCapability {
            inner: WitCapability {
                kind,
                scope: ScopeWire {
                    when: when.to_string(),
                    allow: allow.to_string(),
                },
            },
            granted: false,
            when: None,
            token: None,
        }
    }

    /// The daemon type-checks provider scopes against environments it built
    /// from the WIT witmproxy declared; witmproxy against the ones its build
    /// script generated. The same scopes, issued both ways, are accepted and
    /// refused alike.
    #[tokio::test]
    async fn the_daemons_environments_accept_exactly_the_scopes_witmproxys_own_accept() {
        let daemon = in_process(Consent::AutoApprove).await;
        daemon.icanhaz.declare_kinds().await.expect("declared");
        let local = grants::builtin().expect("the built-in environments");
        let cases: &[(CapabilityKind, &[&str])] = &[
            (
                CapabilityKind::LocalStorage,
                &[
                    r#"call.args.key.startsWith("seen/")"#,
                    "size(call.args.value) < 1024",
                    r#"call.method == "get""#,
                    "state.calls < 10 && state.bytes < 4096",
                    r#"caller.plugin == "@ezco/noshorts""#,
                    "call.bytes < 100",
                    "call.args.nope == 1",
                    "call.args.key > 3",
                    r#"call.args.message == "x""#,
                    "state.nope < 1",
                ],
            ),
            (
                CapabilityKind::Clock,
                &[
                    "state.calls < 10",
                    r#"call.method == "now-seconds""#,
                    r#"call.args.key == "x""#,
                ],
            ),
        ];
        let (mut accepted, mut refused) = (0, 0);
        for (kind, scopes) in cases {
            for allow in *scopes {
                let scope = ezcap::Scope::allow(*allow);
                let here = local.check_scope(&PluginKind(*kind), &scope);
                let there = daemon
                    .icanhaz
                    .request_for("@ezco/agreement", kind, &scope, "agreement")
                    .await
                    .expect("the daemon answers");
                assert_eq!(
                    here.is_ok(),
                    there.is_ok(),
                    "{kind} `{allow}`: here {here:?}, at the daemon {there:?}"
                );
                if here.is_ok() {
                    accepted += 1;
                } else {
                    refused += 1;
                    assert!(
                        matches!(there, Err(Denied::InvalidScope(_))),
                        "{kind} `{allow}`: {there:?}"
                    );
                }
            }
        }
        assert!(
            accepted >= 5 && refused >= 4,
            "{accepted} accepted, {refused} refused"
        );
        daemon.task.abort();
    }

    /// A kind the daemon serves has no environment here: its scope is
    /// type-checked there, in the daemon's inference environment, when it
    /// is asked for.
    #[tokio::test]
    async fn the_daemon_type_checks_what_it_serves() {
        let daemon = in_process(Consent::AutoApprove).await;
        let ask = |allow: &str| {
            let icanhaz = daemon.icanhaz.clone();
            let scope = ezcap::Scope::allow(allow);
            async move {
                icanhaz
                    .request_wire(
                        "@ezco/agreement",
                        &wanted("@ezco/agreement", &CapabilityKind::Inference),
                        &scope,
                        "agreement",
                    )
                    .await
                    .expect("the daemon answers")
            }
        };
        for ok in [
            "state.tokens < 30000",
            "state.day_tokens < 200000 && state.tokens < 30000",
            r#"call.args.request.model == "echo""#,
        ] {
            assert!(ask(ok).await.is_ok(), "{ok}");
        }
        for bad in ["call.args.key == \"x\"", "state.tokens < \"many\""] {
            assert!(
                matches!(ask(bad).await, Err(Denied::InvalidScope(_))),
                "{bad}"
            );
        }
        let local = grants::builtin().expect("the built-in environments");
        for kind in [CapabilityKind::Inference, CapabilityKind::Annotator] {
            assert!(
                grants::tag_of(&kind).is_none(),
                "{kind}: no environment here"
            );
            assert!(
                local
                    .check_scope(&PluginKind(kind), &ezcap::Scope::allow("state.tokens < 5"))
                    .is_err(),
                "{kind}"
            );
        }
        daemon.task.abort();
    }

    /// The human at the daemon approves one capability with a clause of
    /// their own and refuses another; the logger is never asked for. What
    /// the daemon issued is held there, and the mirror enforces the
    /// narrowed scope.
    #[tokio::test]
    async fn the_human_approves_narrows_or_refuses_each_wanted_capability() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let human = {
            let pending = pending.clone();
            tokio::spawn(async move {
                let mut seen = Vec::new();
                while seen.len() < 2 {
                    let Some(req) = pending.list().pop() else {
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                        continue;
                    };
                    let Want::Native(icanhaz_broker::broker::CapabilityKind::Provided(p)) =
                        &req.want
                    else {
                        panic!("expected a provided kind, got {:?}", req.want)
                    };
                    assert_eq!(p.app, "witmproxy");
                    assert_eq!(p.pinned.as_deref(), Some("@ezco/noshorts"));
                    let decision = p.kind.ends_with("local-storage-client").then(|| Approval {
                        grant: None,
                        narrowing: Some(ezcap::Narrowing::allow("size(call.args.key) < 64")),
                        via: Vec::new(),
                        remember: false,
                        ttl_secs: 60,
                    });
                    seen.push(p.kind.clone());
                    pending.resolve(&req.id, decision);
                }
                seen
            })
        };
        let mirror = crate::plugins::mirror::for_tests();
        let mut caps = vec![
            cap(
                CapabilityKind::LocalStorage,
                "true",
                r#"call.args.key.startsWith("seen/")"#,
            ),
            cap(CapabilityKind::Clock, "true", "true"),
            cap(CapabilityKind::Logger, "true", "true"),
        ];
        daemon
            .icanhaz
            .decide(
                &mirror,
                "@ezco/noshorts",
                Reuse::Never,
                "remember seen posts",
                &mut caps,
            )
            .await
            .expect("the daemon answers");
        let asked = human.await.expect("the human");
        assert!(!asked.iter().any(|k| k.ends_with("logger")), "{asked:?}");
        assert!(caps[0].granted);
        assert_eq!(
            mirror
                .enforced_scope("@ezco/noshorts", &CapabilityKind::LocalStorage)
                .expect("enforced")
                .allow,
            r#"(call.args.key.startsWith("seen/")) && (size(call.args.key) < 64)"#
        );
        assert!(!caps[1].granted, "refused");
        assert!(caps[2].granted, "the logger is witmproxy's to grant");
        let held = daemon.icanhaz.held().await.expect("held");
        assert_eq!(held.grants.len(), 1, "one grant held at the daemon");
        assert!(daemon.grants.lock().expect("lock").active_grants().len() == 1);
        daemon.task.abort();
    }

    /// The same manifest installed again is not asked about again; a wider
    /// proposal is a new consent, after the narrower grant is released.
    #[tokio::test]
    async fn a_reinstall_reuses_what_is_held_and_a_wider_proposal_asks_again() {
        let daemon = in_process(Consent::AutoApprove).await;
        let mirror = crate::plugins::mirror::for_tests();
        let storage = || {
            cap(
                CapabilityKind::LocalStorage,
                "true",
                r#"call.args.key.startsWith("seen/")"#,
            )
        };
        let mut caps = vec![storage()];
        daemon
            .icanhaz
            .decide(&mirror, "@ezco/noshorts", Reuse::Never, "r", &mut caps)
            .await
            .expect("answers");
        let first = mirror
            .held_for("@ezco/noshorts", &CapabilityKind::LocalStorage)
            .expect("held")
            .0;
        let mut again = vec![storage()];
        daemon
            .icanhaz
            .decide(
                &mirror,
                "@ezco/noshorts",
                Reuse::SameComponent,
                "r",
                &mut again,
            )
            .await
            .expect("answers");
        assert!(again[0].granted);
        assert_eq!(
            mirror
                .held_for("@ezco/noshorts", &CapabilityKind::LocalStorage)
                .expect("held")
                .0,
            first,
            "the same grant"
        );
        // Proposed narrower than held: narrowed at the daemon, in place.
        let mut narrower = vec![cap(
            CapabilityKind::LocalStorage,
            "true",
            r#"(call.args.key.startsWith("seen/")) && (size(call.args.key) < 9)"#,
        )];
        daemon
            .icanhaz
            .decide(
                &mirror,
                "@ezco/noshorts",
                Reuse::Upgrade,
                "r",
                &mut narrower,
            )
            .await
            .expect("answers");
        assert!(narrower[0].granted);
        let held = daemon.icanhaz.held().await.expect("held");
        assert_eq!(held.grants.len(), 1);
        assert_eq!(
            held.grants[0].token, first,
            "the same grant, narrowed in place"
        );
        assert!(
            held.grants[0]
                .scope
                .allow
                .contains("size(call.args.key) < 9"),
            "{:?}",
            held.grants[0].scope
        );
        let mut wider = vec![cap(CapabilityKind::LocalStorage, "true", "true")];
        daemon
            .icanhaz
            .decide(&mirror, "@ezco/noshorts", Reuse::Upgrade, "r", &mut wider)
            .await
            .expect("answers");
        let (second, _) = mirror
            .held_for("@ezco/noshorts", &CapabilityKind::LocalStorage)
            .expect("held");
        assert_ne!(second, first, "asked again");
        assert!(mirror.is_revoked(&first), "the narrower one released");
        assert_eq!(daemon.icanhaz.held().await.expect("held").grants.len(), 1);
        daemon.task.abort();
    }

    #[tokio::test]
    async fn an_unreachable_daemon_is_an_error_and_grants_nothing() {
        let dead: std::net::SocketAddr = "127.0.0.1:1".parse().expect("addr");
        let mirror = crate::plugins::mirror::for_tests();
        let mut caps = vec![cap(CapabilityKind::LocalStorage, "true", "true")];
        assert!(
            Icanhaz::tcp(dead)
                .decide(&mirror, "@ezco/noop", Reuse::Never, "store", &mut caps)
                .await
                .is_err()
        );
        assert!(!caps[0].granted);
        assert!(!mirror.enforces("@ezco/noop", &CapabilityKind::LocalStorage));
    }

    #[test]
    fn witmproxy_declares_every_provider_but_the_logger_and_every_event_kind() {
        let declared = declaration();
        assert!(declared.serve.is_empty(), "the plugin world serves nothing");
        assert_eq!(
            declared.kinds,
            [
                "witmproxy:plugin/capabilities.local-storage-client",
                "witmproxy:plugin/capabilities.clock-client",
            ]
        );
        // The kinds the daemon serves are asked for as its own.
        assert!(
            !declared
                .kinds
                .iter()
                .any(|k| k.ends_with("annotator-client"))
        );
        assert!(
            !declared
                .kinds
                .iter()
                .any(|k| k.ends_with("inference-client"))
        );
        assert!(!declared.kinds.iter().any(|k| k.ends_with("logger")));
        assert_eq!(declared.opaque.len(), 5);
        assert!(
            declared
                .opaque
                .iter()
                .all(|k| k.starts_with("witmproxy:plugin/capabilities.handle-event."))
        );
        let resolve = ezcap::env::resolve_package(&declared.wit).expect("a WIT package");
        // The plugin capabilities, whole: the resources' methods are what
        // the daemon's environments are built from.
        let capabilities = ezcap::env::find_interface(
            &resolve,
            "witmproxy:plugin",
            "capabilities",
            Some("0.0.10"),
        )
        .expect("the plugin capabilities");
        assert!(
            resolve.interfaces[capabilities]
                .functions
                .contains_key("[method]local-storage-client.set"),
            "with its methods"
        );
        // The served interfaces are the host world's, and only there (W2:
        // the plugin world's digest moves without them).
        let host = host_declaration();
        assert!(host.kinds.is_empty() && host.opaque.is_empty());
        let host_resolve = ezcap::env::resolve_package(&host.wit).expect("a WIT package");
        assert!(
            ezcap::env::find_interface(&host_resolve, "witmproxy:plugin", "capabilities", None)
                .is_none(),
            "the host world carries nothing of the plugin WIT"
        );
        for (served, pin) in [(provided::PLUGIN_STORAGE, true), (provided::PLUGINS, false)] {
            let parts = ezcap::Kind::new(served).parse().expect("a kind");
            assert!(
                ezcap::env::find_interface(
                    &host_resolve,
                    &parts.package,
                    &parts.interface,
                    parts.version.as_deref()
                )
                .is_some(),
                "{served} is in the host world"
            );
            assert!(
                ezcap::env::find_interface(&resolve, &parts.package, &parts.interface, None)
                    .is_none(),
                "{served} is not in the plugin world"
            );
            assert!(
                host.serve
                    .iter()
                    .any(|s| s.interface == served && s.pin_required == pin)
            );
        }
        // One connection declares the host world when it serves, then the
        // plugin world; a command or an iroh session the plugin world alone.
        let serving: Vec<Vec<u8>> = declarations(true).iter().map(|d| d.wit.to_vec()).collect();
        // The host world first, the plugin world last (host A5 1).
        assert_eq!(serving, [HOST_DECLARED_WIT, PLUGIN_DECLARED_WIT]);
        let alone: Vec<Vec<u8>> = declarations(false).iter().map(|d| d.wit.to_vec()).collect();
        assert_eq!(alone, [PLUGIN_DECLARED_WIT]);
        // Each world is the one the design names: the plugin world under
        // the combined declaration's old name, so it replaces it.
        let world = |wit: &[u8]| {
            let resolve = ezcap::env::resolve_package(wit).expect("a WIT package");
            resolve
                .packages
                .iter()
                .find(|(_, p)| p.name.namespace == "witmproxy" && p.name.name == "declaration")
                .map(|(_, p)| p.worlds.keys().cloned().collect::<Vec<_>>())
                .expect("the declaration's own package")
        };
        assert_eq!(world(PLUGIN_DECLARED_WIT), ["declaration"]);
        assert_eq!(world(HOST_DECLARED_WIT), ["host"]);
    }

    // --------------------------------------------------------------------------
    // Host review (witmproxy half), F1: consent is bound to the publisher
    // --------------------------------------------------------------------------

    /// A human at the daemon who approves everything and counts what they
    /// were asked.
    fn counting_human(pending: PendingConsent) -> Arc<std::sync::atomic::AtomicUsize> {
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = Arc::clone(&asked);
        tokio::spawn(async move {
            loop {
                for req in pending.list() {
                    counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    pending.resolve(
                        &req.id,
                        Some(Approval {
                            grant: None,
                            narrowing: None,
                            via: Vec::new(),
                            remember: false,
                            ttl_secs: 60,
                        }),
                    );
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        });
        asked
    }

    fn asked(n: &std::sync::atomic::AtomicUsize) -> usize {
        n.load(std::sync::atomic::Ordering::SeqCst)
    }

    async fn registry_at(daemon: &InProcess) -> (crate::PluginRegistry, tempfile::TempDir) {
        let (mut registry, dir) = crate::test_utils::create_plugin_registry()
            .await
            .expect("a registry");
        registry.set_icanhaz(Some(daemon.icanhaz.clone()));
        (registry, dir)
    }

    async fn test_component(registry: &crate::PluginRegistry) -> crate::plugins::WitmPlugin {
        let bytes =
            std::fs::read(crate::test_utils::test_component_path().expect("built")).expect("read");
        registry
            .plugin_from_component(bytes)
            .await
            .expect("a plugin")
    }

    /// F1. As found, held grants were reused by `namespace/name`, which the
    /// guest's manifest chooses: another publisher's plugin under an
    /// installed plugin's name was kept with no consent and got its grants
    /// and its storage. Now the grant's subject carries the publisher key,
    /// so the same name under another key is asked about afresh and reads
    /// nothing the installed plugin stored.
    #[tokio::test]
    async fn the_same_id_under_another_key_is_asked_again_and_sees_no_storage() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let human = counting_human(pending);
        let (registry, _dir) = registry_at(&daemon).await;
        let mut installed = test_component(&registry).await;
        registry.consent_for(&mut installed).await.expect("decided");
        let first = asked(&human);
        assert!(first > 0, "the first install asks");
        let impostor_base = installed.clone();
        registry
            .register_plugin(installed)
            .await
            .expect("registered");
        let id = impostor_base.id();
        let plugin = registry.plugins().get(&id).cloned().expect("installed");
        assert!(
            registry
                .storage_for_test(&plugin)
                .set("seen/secret".to_string(), b"1".to_vec())
                .await
        );

        // Another publisher's component, under the very same id.
        let mut impostor = impostor_base;
        impostor.publickey = vec![7; 32];
        registry.consent_for(&mut impostor).await.expect("decided");
        assert!(
            asked(&human) > first,
            "another key under the same id is asked about"
        );
        assert!(
            registry
                .storage_for_test(&impostor)
                .get("seen/secret")
                .await
                .is_none(),
            "and reads nothing the installed plugin stored"
        );
        daemon.task.abort();
    }

    /// F1: the same component installed again, or an upgrade signed by the
    /// same key that asks for no more than is held, is not asked about; an
    /// upgrade that asks for more is.
    #[tokio::test]
    async fn an_upgrade_by_the_same_key_within_scope_is_not_asked_again() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let human = counting_human(pending);
        let (registry, _dir) = registry_at(&daemon).await;
        let mut plugin = test_component(&registry).await;
        registry.consent_for(&mut plugin).await.expect("decided");
        let template = plugin.clone();
        registry.register_plugin(plugin).await.expect("registered");
        let after_install = asked(&human);

        let mut again = template.clone();
        registry.consent_for(&mut again).await.expect("decided");
        assert_eq!(asked(&human), after_install, "the same component");

        let mut upgrade = template.clone();
        upgrade.component_bytes.push(0);
        for cap in upgrade.capabilities.iter_mut() {
            if cap.inner.kind == CapabilityKind::LocalStorage {
                cap.inner.scope.allow = r#"call.args.key.startsWith("seen/")"#.to_string();
            }
        }
        registry.consent_for(&mut upgrade).await.expect("decided");
        assert_eq!(
            asked(&human),
            after_install,
            "a narrower upgrade by the same key"
        );
        assert!(upgrade.capabilities.iter().all(|c| c.granted));
        daemon.task.abort();
    }

    /// F5. As found, an upgrade asking for more released the installed
    /// version's grant first, and a refusal then left it with nothing. Now
    /// the new grant is asked for first, and a refusal keeps the old one.
    #[tokio::test]
    async fn a_refused_upgrade_keeps_what_the_installed_version_held() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        // Approve the first question, refuse every later one.
        tokio::spawn(async move {
            let mut n = 0;
            loop {
                for req in pending.list() {
                    n += 1;
                    let approve = (n == 1).then(|| Approval {
                        grant: None,
                        narrowing: None,
                        via: Vec::new(),
                        remember: false,
                        ttl_secs: 60,
                    });
                    pending.resolve(&req.id, approve);
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        });
        let mirror = crate::plugins::mirror::for_tests();
        let seen = r#"call.args.key.startsWith("seen/")"#;
        let mut caps = vec![cap(CapabilityKind::LocalStorage, "true", seen)];
        daemon
            .icanhaz
            .decide(&mirror, "@ezco/noshorts", Reuse::Never, "r", &mut caps)
            .await
            .expect("answers");
        assert!(caps[0].granted);
        let (held, _) = mirror
            .held_for("@ezco/noshorts", &CapabilityKind::LocalStorage)
            .expect("held");
        let mut wider = vec![cap(CapabilityKind::LocalStorage, "true", "true")];
        daemon
            .icanhaz
            .decide(&mirror, "@ezco/noshorts", Reuse::Upgrade, "r", &mut wider)
            .await
            .expect("answers");
        assert!(
            !mirror.is_revoked(&held),
            "the installed version's grant stays"
        );
        assert!(wider[0].granted, "kept, as the meet with the new proposal");
        assert_eq!(
            mirror
                .enforced_scope("@ezco/noshorts", &CapabilityKind::LocalStorage)
                .expect("enforced")
                .allow,
            seen
        );
        assert_eq!(daemon.icanhaz.held().await.expect("held").grants.len(), 1);
        daemon.task.abort();
    }

    /// F6. As found, `witm plugin add`'s direct-database fallback decided
    /// over an empty mirror: every re-add asked again and minted a second
    /// grant, and an error then released the installed version's grants.
    /// Now the command loads what is installed and reconciles first.
    #[tokio::test]
    async fn the_commands_fallback_reconciles_before_deciding() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let human = counting_human(pending);
        let (db, _db_dir) = crate::test_utils::create_db().await;
        let registry_over = |db: crate::db::Db| {
            let mut registry =
                crate::PluginRegistry::new(db, crate::Runtime::try_default().expect("runtime"))
                    .expect("registry");
            registry.set_icanhaz(Some(daemon.icanhaz.clone()));
            registry
        };
        // The running proxy installed it once.
        let proxy = registry_over(db.clone());
        let mut plugin = test_component(&proxy).await;
        proxy.consent_for(&mut plugin).await.expect("decided");
        proxy.register_plugin(plugin).await.expect("registered");
        let asked_once = asked(&human);
        let held_once = daemon.icanhaz.held().await.expect("held").grants.len();
        drop(proxy);

        // `witm plugin add` of the same component, through the fallback.
        let command = registry_over(db);
        command.prepare_to_install().await.expect("prepared");
        let mut again = test_component(&command).await;
        command.consent_for(&mut again).await.expect("decided");
        assert_eq!(asked(&human), asked_once, "nothing asked again");
        assert_eq!(
            daemon.icanhaz.held().await.expect("held").grants.len(),
            held_once,
            "no second grant minted"
        );
        daemon.task.abort();
    }

    /// F8, F10. As found, nothing of the mirror was saved: a start with the
    /// daemon away ran no daemon-held capability at all (defeating the
    /// default lease), and a budget's counters started from zero. Now the
    /// copy is saved in witmproxy's database and a start serves from it
    /// (under the lease), counters included.
    #[tokio::test]
    async fn a_start_with_the_daemon_away_serves_from_the_saved_copy() {
        let daemon = in_process(Consent::AutoApprove).await;
        let (db, _db_dir) = crate::test_utils::create_db().await;
        let registry_over = |db: crate::db::Db, icanhaz: Icanhaz| {
            let mut registry =
                crate::PluginRegistry::new(db, crate::Runtime::try_default().expect("runtime"))
                    .expect("registry");
            registry.set_icanhaz(Some(icanhaz));
            registry
        };
        let first = registry_over(db.clone(), daemon.icanhaz.clone());
        let mut plugin = test_component(&first).await;
        let subject = plugin.subject();
        first.consent_for(&mut plugin).await.expect("decided");
        first.register_plugin(plugin).await.expect("registered");
        let mirror = first.mirror().expect("a mirror");
        let admission = mirror.provider_admission(&subject, &CapabilityKind::LocalStorage, "x");
        for _ in 0..3 {
            crate::wasm::admit_for_test(&admission, "get", vec![("key", "a".into())], 0)
                .expect("admitted");
        }
        mirror.save().await;
        let token = mirror
            .held_for(&subject, &CapabilityKind::LocalStorage)
            .expect("held")
            .0;
        drop(first);
        daemon.task.abort();

        // witmproxy starts again, and icanhaz is not there.
        let dead: std::net::SocketAddr = "127.0.0.1:1".parse().expect("addr");
        let again = registry_over(db.clone(), Icanhaz::tcp(dead));
        again.load_plugins().await.expect("loaded");
        assert!(again.load_saved_grants().await.expect("loaded") > 0);
        let mirror = again.mirror().expect("a mirror");
        assert!(mirror.enforces(&subject, &CapabilityKind::LocalStorage));
        let admission = mirror.provider_admission(&subject, &CapabilityKind::LocalStorage, "x");
        assert!(
            crate::wasm::admit_for_test(&admission, "get", vec![("key", "b".into())], 0).is_ok()
        );
        assert_eq!(
            again.grants_counter_for_test(&token, "calls"),
            Some(4),
            "three before the restart, one after"
        );

        // With a lease shorter than the copy's age, it is not trusted.
        let leased = registry_over(
            db,
            Icanhaz::tcp(dead).with_lease(std::time::Duration::from_secs(1)),
        );
        sqlx::query("UPDATE icanhaz_mirror_meta SET value = '1' WHERE key = 'answered_unix'")
            .execute(&leased.db.pool)
            .await
            .expect("aged");
        leased.load_plugins().await.expect("loaded");
        leased.load_saved_grants().await.expect("loaded");
        let mirror = leased.mirror().expect("a mirror");
        assert!(mirror.untrusted().is_some());
        let admission = mirror.provider_admission(&subject, &CapabilityKind::LocalStorage, "x");
        assert!(
            crate::wasm::admit_for_test(&admission, "get", vec![("key", "c".into())], 0).is_err()
        );
    }

    /// Second host review, 1. As found, removing witmproxy at the tray
    /// revoked nothing in a running proxy: the waiting `changes` woke with
    /// an empty batch, and every later call's `not-authorized` was an
    /// ordinary error the feed retried for ever, the mirror (lease 0)
    /// keeping every grant. A refusal from the proved daemon is now its
    /// word: what witmproxy holds there is nothing.
    #[tokio::test]
    async fn removing_witmproxy_at_the_tray_revokes_what_the_proxy_mirrors() {
        let daemon = in_process(Consent::AutoApprove).await;
        let (registry, _dir) = registry_at(&daemon).await;
        let mut plugin = test_component(&registry).await;
        let subject = plugin.subject();
        registry.consent_for(&mut plugin).await.expect("decided");
        registry.register_plugin(plugin).await.expect("registered");
        let feed = registry.spawn_grant_feed().expect("a feed");
        let mirror = Arc::clone(registry.mirror().expect("a mirror"));
        let storage = CapabilityKind::LocalStorage;
        let response = CapabilityKind::HandleEvent(
            crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind::Response,
        );
        let mut changes = mirror.subscribe();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while mirror.reconciles() == 0 {
                changes.changed().await.expect("lives");
            }
        })
        .await
        .expect("reconciled");
        assert!(mirror.enforces(&subject, &storage));

        daemon
            .apps
            .remove(daemons::APPLICATION)
            .await
            .expect("removed");
        let gone = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while mirror.enforces(&subject, &storage) || mirror.enforces(&subject, &response) {
                changes.changed().await.expect("lives");
            }
        })
        .await;
        assert!(gone.is_ok(), "the removal reached the mirror");
        let admission = mirror.provider_admission(&subject, &storage, "x");
        assert!(matches!(
            crate::wasm::admit_for_test(&admission, "get", vec![("key", "a".into())], 0),
            Err(crate::wasm::bindgen::ezco::ezcap::types::CapabilityError::Unavailable)
        ));
        feed.abort();
        daemon.task.abort();
    }

    /// Second host review, 2. As found, plugin settings were keyed by the
    /// plugin-chosen id: another publisher's plugin under an installed id
    /// received the installed one's saved settings (secrets included) and
    /// overwrote its schema at the tray. Settings are keyed by the subject.
    #[tokio::test]
    async fn settings_are_the_publishers_not_the_ids() {
        let dir = tempfile::tempdir().expect("tempdir");
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store");
        let config = Arc::new(Registry::new(Some(store), Vec::new()));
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
            ConfigurationProvider::new(Arc::clone(&config)),
            icanhaz_broker::ReqCtx {
                app: Some("witmproxy".to_string()),
                ..Default::default()
            },
        ));
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let (mut registry, _rdir) = crate::test_utils::create_plugin_registry()
            .await
            .expect("a registry");
        registry.set_icanhaz(Some(Icanhaz::tcp(addr)));
        let bytes =
            std::fs::read(crate::test_utils::noshorts_plugin_path().expect("built")).expect("read");
        let mut installed = registry
            .plugin_from_component(bytes)
            .await
            .expect("a plugin");
        assert!(
            !installed.input_schema.is_empty(),
            "noshorts declares settings"
        );
        registry
            .sync_settings(&mut installed)
            .await
            .expect("declared");
        let declared = config.declared().await;
        let victims = declared
            .iter()
            .find(|d| d.capability.starts_with("witmproxy:"))
            .expect("declared")
            .capability
            .clone();
        config
            .configure(
                &victims,
                "",
                &[icanhaz_broker::configuration::UserInput {
                    name: "hide_shorts_ui".into(),
                    value: Value::Boolean(false),
                }],
            )
            .await
            .expect("the tray saves");

        // Another publisher, the same id.
        let mut impostor = installed.clone();
        impostor.publickey = vec![7; 32];
        impostor.configuration = Vec::new();
        registry.sync_settings(&mut impostor).await.expect("synced");
        assert!(
            impostor.configuration.is_empty(),
            "the installed plugin's settings are not the impostor's: {:?}",
            impostor.configuration.len()
        );
        let after = config.declared().await;
        assert!(
            after.iter().any(|d| d.capability == victims),
            "the installed plugin's declaration stands"
        );
        assert_eq!(
            after
                .iter()
                .filter(|d| d.capability.starts_with("witmproxy:"))
                .count(),
            2,
            "one declaration per publisher"
        );
        server.abort();
    }

    /// Second host review, 3. As found, a refused capability could come
    /// back: under `Reuse::Never` a leftover grant (from a removal whose
    /// release did not reach the daemon) was neither released nor kept out
    /// of the proposals, and a plugin loaded from witmproxy's database had
    /// every capability twice, one copy always granted. Install with the
    /// leftover there, refuse, restart: nothing admits.
    #[tokio::test]
    async fn a_refused_capability_stays_refused_across_a_restart() {
        let daemon = in_process(Consent::AutoDeny).await;
        let digest = daemon.icanhaz.declare_kinds().await.expect("declared");
        let (db, _db_dir) = crate::test_utils::create_db().await;
        let registry_over = |db: crate::db::Db| {
            let mut registry =
                crate::PluginRegistry::new(db, crate::Runtime::try_default().expect("runtime"))
                    .expect("registry");
            registry.set_icanhaz(Some(daemon.icanhaz.clone()));
            registry
        };
        let first = registry_over(db.clone());
        let mut plugin = test_component(&first).await;
        let subject = plugin.subject();
        // What an earlier install left at the daemon.
        let leftover = daemon
            .grants
            .lock()
            .expect("lock")
            .issue_for(
                icanhaz_broker::broker::CapabilityKind::Provided(ProvidedRequest {
                    kind: kind_path(&CapabilityKind::LocalStorage),
                    app: daemons::APPLICATION.to_string(),
                    pinned: Some(subject.clone()),
                    declaration: Some(digest),
                }),
                ezcap::Scope::unrestricted(),
                String::new(),
                GrantStore::<icanhaz_broker::broker::CapabilityKind>::FOREVER,
                icanhaz_broker::broker::Holder::application(daemons::APPLICATION, Some(&subject)),
                Vec::new(),
            )
            .expect("issued");
        first.prepare_to_install().await.expect("reconciled");
        first.consent_for(&mut plugin).await.expect("decided");
        assert!(
            plugin
                .capabilities
                .iter()
                .filter(|c| c.inner.kind == CapabilityKind::LocalStorage)
                .all(|c| !c.granted),
            "refused"
        );
        first.register_plugin(plugin).await.expect("registered");
        let mirror = first.mirror().expect("a mirror");
        assert!(!mirror.enforces(&subject, &CapabilityKind::LocalStorage));
        assert!(
            daemon
                .icanhaz
                .held()
                .await
                .expect("held")
                .grants
                .iter()
                .all(|g| g.token != leftover),
            "the leftover was released"
        );
        drop(first);

        // Restarted over the same database.
        let again = registry_over(db);
        again
            .prepare_to_install()
            .await
            .expect("loaded and reconciled");
        let loaded = again
            .plugins()
            .values()
            .find(|p| p.subject() == subject)
            .cloned()
            .expect("installed");
        let storage: Vec<_> = loaded
            .capabilities
            .iter()
            .filter(|c| c.inner.kind == CapabilityKind::LocalStorage)
            .collect();
        assert_eq!(storage.len(), 1, "each capability once");
        assert!(!storage[0].granted);
        let admission = again.mirror().expect("a mirror").provider_admission(
            &subject,
            &CapabilityKind::LocalStorage,
            "x",
        );
        assert!(
            crate::wasm::admit_for_test(&admission, "get", vec![("key", "a".into())], 0).is_err()
        );
        daemon.task.abort();
    }

    /// Second host review, 5. As found, `witm plugin add`'s fallback never
    /// loaded the saved copy, so its save wrote fresh counters over the
    /// running proxy's budgets.
    #[tokio::test]
    async fn the_commands_save_keeps_the_budgets() {
        let daemon = in_process(Consent::AutoApprove).await;
        let (db, _db_dir) = crate::test_utils::create_db().await;
        let registry_over = |db: crate::db::Db| {
            let mut registry =
                crate::PluginRegistry::new(db, crate::Runtime::try_default().expect("runtime"))
                    .expect("registry");
            registry.set_icanhaz(Some(daemon.icanhaz.clone()));
            registry
        };
        let proxy = registry_over(db.clone());
        let mut plugin = test_component(&proxy).await;
        let subject = plugin.subject();
        proxy.consent_for(&mut plugin).await.expect("decided");
        proxy.register_plugin(plugin).await.expect("registered");
        let mirror = proxy.mirror().expect("a mirror");
        let admission = mirror.provider_admission(&subject, &CapabilityKind::LocalStorage, "x");
        for _ in 0..3 {
            crate::wasm::admit_for_test(&admission, "get", vec![("key", "a".into())], 0)
                .expect("admitted");
        }
        mirror.save().await;
        let token = mirror
            .held_for(&subject, &CapabilityKind::LocalStorage)
            .expect("held")
            .0;
        drop(proxy);

        let command = registry_over(db.clone());
        command.prepare_to_install().await.expect("prepared");
        let mut again = test_component(&command).await;
        command.consent_for(&mut again).await.expect("decided");
        drop(command);

        let later = registry_over(db);
        later.load_plugins().await.expect("loaded");
        later.load_saved_grants().await.expect("loaded");
        assert_eq!(later.grants_counter_for_test(&token, "calls"), Some(3));
        daemon.task.abort();
    }

    /// Second host review, 6. As found, a plugin named `noshorts@<the
    /// victim's fingerprint>` got a subject beginning with the victim's, the
    /// prompt's reason was the plugin's own text, and nothing said another
    /// publisher was replacing an installed plugin. Now `@` and `:` are
    /// refused in a namespace or name, and witmproxy's own words come first
    /// in the reason: the publisher key, and "replaces <id>, different
    /// publisher" when that is so.
    #[tokio::test]
    async fn the_prompt_says_who_publishes_and_what_it_replaces() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let reasons = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        {
            let reasons = Arc::clone(&reasons);
            tokio::spawn(async move {
                loop {
                    for req in pending.list() {
                        reasons.lock().expect("lock").push(req.reason.clone());
                        pending.resolve(
                            &req.id,
                            Some(Approval {
                                grant: None,
                                narrowing: None,
                                via: Vec::new(),
                                remember: false,
                                ttl_secs: 60,
                            }),
                        );
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                }
            });
        }
        let (registry, _dir) = registry_at(&daemon).await;
        let mut lookalike = test_component(&registry).await;
        lookalike.name = format!("{}@{}", lookalike.name, "0".repeat(32));
        assert!(
            registry.consent_for(&mut lookalike).await.is_err(),
            "`@` in a name"
        );
        let mut colon = test_component(&registry).await;
        colon.namespace = "ez:co".to_string();
        assert!(
            registry.consent_for(&mut colon).await.is_err(),
            "`:` in a namespace"
        );

        let mut installed = test_component(&registry).await;
        registry.consent_for(&mut installed).await.expect("decided");
        let mut impostor = installed.clone();
        registry
            .register_plugin(installed)
            .await
            .expect("registered");
        reasons.lock().expect("lock").clear();
        impostor.publickey = vec![7; 32];
        let fingerprint = impostor
            .subject()
            .rsplit('@')
            .next()
            .expect("a fingerprint")
            .to_string();
        registry.consent_for(&mut impostor).await.expect("decided");
        let asked = reasons.lock().expect("lock").clone();
        assert!(!asked.is_empty());
        for reason in &asked {
            assert!(reason.contains(&fingerprint), "{reason}");
            assert!(reason.contains("different publisher"), "{reason}");
        }
        daemon.task.abort();
    }

    /// Second host review, 7. As found, the saved copy named no daemon, so
    /// after a switch of daemon the old one's grants were served until the
    /// new one reconciled; and its age was not carried over, so an opt-in
    /// lease trusted an old copy for another full lease.
    #[tokio::test]
    async fn a_saved_copy_is_its_daemons_and_ages() {
        let daemon = in_process(Consent::AutoApprove).await;
        let (db, _db_dir) = crate::test_utils::create_db().await;
        let one = ezcap::Keypair::generate().expect("a key").public();
        let other = ezcap::Keypair::generate().expect("a key").public();
        let registry_over = |db: crate::db::Db, icanhaz: Icanhaz| {
            let mut registry =
                crate::PluginRegistry::new(db, crate::Runtime::try_default().expect("runtime"))
                    .expect("registry");
            registry.set_icanhaz(Some(icanhaz));
            registry
        };
        let first = registry_over(db.clone(), daemon.icanhaz.clone().with_identity(&one));
        let mut plugin = test_component(&first).await;
        let subject = plugin.subject();
        first.consent_for(&mut plugin).await.expect("decided");
        first.register_plugin(plugin).await.expect("registered");
        drop(first);
        daemon.task.abort();
        let dead: std::net::SocketAddr = "127.0.0.1:1".parse().expect("addr");

        // The same daemon, its copy aged 5 s under a 60 s lease: trusted,
        // and its age carried over (not restarted at zero). The lease is
        // long so that nothing after the ageing competes with it: it was
        // 6 s, and one second for the loads below failed on a loaded
        // machine. That a copy older than its lease is not trusted is
        // `a_start_with_the_daemon_away_serves_from_the_saved_copy`'s.
        sqlx::query("UPDATE icanhaz_mirror_meta SET value = ? WHERE key = 'answered_unix'")
            .bind((super::super::mirror::unix_now_for_test() - 5).to_string())
            .execute(&db.pool)
            .await
            .expect("aged");
        let same = registry_over(
            db.clone(),
            Icanhaz::tcp(dead)
                .with_identity(&one)
                .with_lease(std::time::Duration::from_secs(60)),
        );
        same.load_plugins().await.expect("loaded");
        assert!(same.load_saved_grants().await.expect("loaded") > 0);
        let lease = Arc::clone(same.mirror().expect("a mirror").lease());
        assert!(lease.holds());
        assert!(
            lease.answered_age() >= std::time::Duration::from_secs(5),
            "the copy's age carried over: {:?}",
            lease.answered_age()
        );
        drop(same);

        // Another daemon: the copy is not its word, and is discarded.
        let switched = registry_over(db, Icanhaz::tcp(dead).with_identity(&other));
        switched.load_plugins().await.expect("loaded");
        assert_eq!(switched.load_saved_grants().await.expect("loaded"), 0);
        assert!(
            !switched
                .mirror()
                .expect("a mirror")
                .enforces(&subject, &CapabilityKind::LocalStorage)
        );
    }

    /// F1: a `.wasm` in `--plugin-dir` is decided like any install.
    #[tokio::test]
    async fn a_plugin_dir_load_is_asked_about() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let human = counting_human(pending);
        let (registry, _dir) = registry_at(&daemon).await;
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::copy(
            crate::test_utils::test_component_path().expect("built"),
            dir.path().join("test.wasm"),
        )
        .expect("copied");
        crate::cli::load_plugins_from_directory(&dir.path().to_path_buf(), Arc::new(registry))
            .await
            .expect("loaded");
        assert!(asked(&human) > 0, "the plugin-dir load asked");
        daemon.task.abort();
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

    // --------------------------------------------------------------------------
    // The kinds the daemon serves, across an upgrade (fix round, item 1)
    // --------------------------------------------------------------------------

    /// A human at the daemon who records every question (its reason) and
    /// refuses those `refuse` picks, approving the rest as asked.
    fn scripted_human(
        pending: PendingConsent,
        refuse: fn(&icanhaz_broker::approve::PendingRequest) -> bool,
    ) -> Arc<std::sync::Mutex<Vec<String>>> {
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = Arc::clone(&asked);
        tokio::spawn(async move {
            loop {
                for req in pending.list() {
                    seen.lock().expect("lock").push(req.reason.clone());
                    let decision = (!refuse(&req)).then(|| Approval {
                        grant: None,
                        narrowing: None,
                        via: Vec::new(),
                        remember: false,
                        ttl_secs: 60,
                    });
                    pending.resolve(&req.id, decision);
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        });
        asked
    }

    /// An ask for the plugin's own model (not the one lent to its annotator).
    fn asks_for_a_model(req: &icanhaz_broker::approve::PendingRequest) -> bool {
        req.reason.starts_with(describe(&CapabilityKind::Inference))
    }

    const SUBJECT: &str = "@ezco/labeller@0123456789abcdef";

    /// Version 1 asks only for the annotator, under a budget: the inference
    /// grant lent to it is asked for on its behalf.
    async fn version_one(daemon: &InProcess, mirror: &Mirror) -> String {
        let mut v1 = vec![cap(
            CapabilityKind::Annotator,
            "true",
            "state.tokens < 30000",
        )];
        daemon
            .icanhaz
            .decide(mirror, SUBJECT, Reuse::Never, "labels", &mut v1)
            .await
            .expect("decided");
        assert!(v1[0].granted, "the annotator is granted");
        let (lent, _) = mirror
            .held_for(SUBJECT, &CapabilityKind::Inference)
            .expect("an inference grant lent to the annotator");
        assert_eq!(
            mirror.served_token(SUBJECT, &CapabilityKind::Inference),
            None,
            "lent, not the plugin's model"
        );
        lent
    }

    /// Version 2 by the same publisher adds `inference` with a proposal the
    /// lent grant's scope contains: it is asked for (it is another purpose),
    /// and what the plugin gets as its model is that new grant, never the
    /// one lent to its annotator.
    #[tokio::test]
    async fn an_upgrade_asks_for_its_own_model_even_when_the_lent_grant_fits() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let asked = scripted_human(pending, |_| false);
        let mirror = crate::plugins::mirror::for_tests();
        let lent = version_one(&daemon, &mirror).await;
        let before = asked.lock().expect("lock").len();
        // (With its own model lent to it, the annotator's budget is that
        // grant's: its `allow` is `true`.)
        let mut v2 = vec![
            cap(CapabilityKind::Annotator, "true", "true"),
            cap(CapabilityKind::Inference, "true", "state.tokens < 30000"),
        ];
        daemon
            .icanhaz
            .decide(&mirror, SUBJECT, Reuse::Upgrade, "labels", &mut v2)
            .await
            .expect("decided");
        let asked_now: Vec<String> = asked.lock().expect("lock")[before..].to_vec();
        assert!(
            asked_now
                .iter()
                .any(|r| r.starts_with(describe(&CapabilityKind::Inference))),
            "the plugin's own model is asked about: {asked_now:?}"
        );
        let model = mirror
            .served_token(SUBJECT, &CapabilityKind::Inference)
            .expect("its own model, approved");
        assert_ne!(model, lent, "never the grant lent to its annotator");
        assert!(v2.iter().all(|c| c.granted));
        // The annotator now spends the plugin's own model; the grant held
        // only to be lent is released.
        let annotator = mirror
            .served_token(SUBJECT, &CapabilityKind::Annotator)
            .expect("the annotator");
        assert_eq!(mirror.delegated_of(&annotator), Some(vec![model]));
        assert!(mirror.is_revoked(&lent), "the lent grant is released");
        daemon.task.abort();
    }

    /// The same upgrade with a wider proposal, refused by the human: the
    /// plugin gets no model, whatever it held for another purpose.
    #[tokio::test]
    async fn a_refused_model_leaves_the_upgrade_without_one() {
        let pending = PendingConsent::with_notifier(|_| {});
        let daemon = in_process(Consent::Surface(pending.clone())).await;
        let asked = scripted_human(pending, asks_for_a_model);
        let mirror = crate::plugins::mirror::for_tests();
        version_one(&daemon, &mirror).await;
        let mut v2 = vec![
            cap(CapabilityKind::Annotator, "true", "state.tokens < 30000"),
            cap(CapabilityKind::Inference, "true", "state.tokens < 50000"),
        ];
        daemon
            .icanhaz
            .decide(&mirror, SUBJECT, Reuse::Upgrade, "labels", &mut v2)
            .await
            .expect("decided");
        assert!(
            asked
                .lock()
                .expect("lock")
                .iter()
                .any(|r| r.starts_with(describe(&CapabilityKind::Inference))),
            "asked, and refused"
        );
        let model = v2
            .iter()
            .find(|c| c.inner.kind == CapabilityKind::Inference)
            .expect("asked for");
        assert!(!model.granted, "refused: not granted");
        assert_eq!(
            mirror.served_token(SUBJECT, &CapabilityKind::Inference),
            None,
            "no model handed out"
        );
        daemon.task.abort();
    }
}
