// SPDX-License-Identifier: AGPL-3.0-only
//! Where the database key comes from.

use std::path::PathBuf;

use rand::RngCore as _;
use zeroize::Zeroize;

/// A passphrase: zeroed on drop, redacted in `Debug`.
#[derive(Clone)]
pub struct Key(String);

impl Key {
    pub fn expose(&self) -> &str {
        &self.0
    }

    /// 32 random bytes as hex.
    pub fn generate() -> Key {
        let mut bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut bytes);
        Key(bytes.iter().map(|b| format!("{b:02x}")).collect())
    }
}

impl From<String> for Key {
    fn from(s: String) -> Self {
        Key(s)
    }
}

impl From<&str> for Key {
    fn from(s: &str) -> Self {
        Key(s.to_string())
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[REDACTED]")
    }
}

#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    #[error("environment variable `{0}` is not set")]
    EnvUnset(String),
    #[error("key file {path}: {source}")]
    File {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("keychain `{service}/{account}`: {source}")]
    Keychain {
        service: String,
        account: String,
        #[source]
        source: keyring::Error,
    },
    #[error("no key source succeeded:\n{0}")]
    Exhausted(String),
    /// The marker beside the database that records which source holds the
    /// key could not be read or written.
    #[error("key-source marker {path}: {source}")]
    Marker {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    /// The marker names a source this application does not resolve from.
    #[error(
        "key-source marker {path} says the database key is held by `{recorded}`, \
         which is not one of this application's key sources (it may hold `keychain` or \
         `file`). Nothing was created. Put back what it recorded: the key itself is in the \
         keychain or in the key file beside the database"
    )]
    UnknownRecordedSource { path: PathBuf, recorded: String },
    /// The marker names a source that no longer holds the key. A fresh key
    /// is deliberately not created: the database was encrypted with the one
    /// that is gone, and a new key would only make it unopenable in a
    /// quieter way.
    #[error(
        "the database key was recorded (in {path}) as held by the {recorded}, but it is \
         not there: {detail}\n  \
         Restore the {recorded}, or delete the database together with its key-source marker \
         to start over with a fresh key."
    )]
    RecordedKeyMissing {
        path: PathBuf,
        recorded: String,
        detail: String,
    },
    /// A step of moving the key failed ([`move_key`]).
    #[error("moving the database key failed at {step:?}: {detail}")]
    Move { step: MoveStep, detail: String },
}

/// How to obtain the key. `Keychain` and `File` create a fresh random key on
/// first use; `Env` and `Provided` only read.
#[derive(Debug, Clone)]
pub enum KeySource {
    /// A passphrase the caller already holds (a `--db-password`).
    Provided(Key),
    /// Read from an environment variable.
    Env(String),
    /// A key file, created with `0600` permissions if missing.
    File(PathBuf),
    /// An OS keychain item (macOS Keychain, Windows Credential Manager,
    /// Secret Service on Linux), created if missing.
    Keychain { service: String, account: String },
    /// The first source that resolves wins; every failure is reported if
    /// none does.
    Chain(Vec<KeySource>),
    /// A chain that remembers its choice. The first resolve tries the sources
    /// in order (one that already holds a key wins over creating one
    /// anywhere) and writes the winner's name (`keychain`, `file`, ...) to
    /// `marker`, a small file beside the database. Every later resolve reads
    /// the marker and uses that source alone, never creating a key in another:
    /// a database opened headless (the file) and later from the desktop (the
    /// keychain) keeps the one key it was encrypted with. A marker naming a
    /// source that no longer has the key is an error that says so, not a
    /// silent fresh key.
    Recorded {
        marker: PathBuf,
        sources: Vec<KeySource>,
    },
}

impl KeySource {
    /// The default for an application: its keychain item, then a key file in
    /// `dir`, with the choice recorded in `dir/<app>.key-source`. A machine
    /// without a keychain (a headless Linux box, CI) lands on the file
    /// without anyone configuring anything, and stays on it if a keychain
    /// turns up later.
    pub fn default_for(app: &str, dir: impl Into<PathBuf>) -> KeySource {
        let dir = dir.into();
        KeySource::Recorded {
            marker: dir.join(format!("{app}.key-source")),
            sources: vec![
                KeySource::Keychain {
                    service: app.to_string(),
                    account: "database".to_string(),
                },
                KeySource::File(dir.join(format!("{app}.key"))),
            ],
        }
    }

    /// The name a `Recorded` marker records this source under.
    pub fn label(&self) -> &'static str {
        match self {
            KeySource::Provided(_) => "provided",
            KeySource::Env(_) => "env",
            KeySource::File(_) => "file",
            KeySource::Keychain { .. } => "keychain",
            KeySource::Chain(_) => "chain",
            KeySource::Recorded { .. } => "recorded",
        }
    }

    pub fn resolve(&self) -> Result<Key, KeyError> {
        match self {
            KeySource::Provided(key) => Ok(key.clone()),
            KeySource::Env(var) => std::env::var(var)
                .map(Key::from)
                .map_err(|_unset| KeyError::EnvUnset(var.clone())),
            KeySource::File(path) => resolve_file(path, Create::IfMissing),
            KeySource::Keychain { service, account } => {
                resolve_keychain(service, account, Create::IfMissing)
            }
            KeySource::Chain(sources) => {
                let mut failures = Vec::new();
                for source in sources {
                    match source.resolve() {
                        Ok(key) => return Ok(key),
                        Err(e) => failures.push(format!("  - {e}")),
                    }
                }
                Err(KeyError::Exhausted(failures.join("\n")))
            }
            KeySource::Recorded { marker, sources } => {
                resolve_recorded(marker, sources, Create::IfMissing)
            }
        }
    }

    /// Resolve a key that already exists, creating none anywhere: `Ok(None)`
    /// when no source holds one. For a database that exists while nothing
    /// records where its key is: a fresh key could never open it. A
    /// `Recorded` source still records the one that held the key, as
    /// [`Self::resolve`] does; `File` and `Keychain` only read.
    pub fn resolve_existing(&self) -> Result<Option<Key>, KeyError> {
        match self {
            KeySource::Recorded { marker, sources } => {
                match resolve_recorded(marker, sources, Create::Never) {
                    Ok(key) => Ok(Some(key)),
                    Err(KeyError::Exhausted(_)) => Ok(None),
                    Err(other) => Err(other),
                }
            }
            other => other.lookup(),
        }
    }

    /// Resolve without creating: `Ok(None)` when the source is reachable but
    /// holds no key.
    fn lookup(&self) -> Result<Option<Key>, KeyError> {
        match self {
            KeySource::Provided(key) => Ok(Some(key.clone())),
            KeySource::Env(var) => Ok(std::env::var(var).ok().map(Key::from)),
            KeySource::File(path) => resolve_file(path, Create::Never).map(Some),
            KeySource::Keychain { service, account } => {
                resolve_keychain(service, account, Create::Never).map(Some)
            }
            // A nested chain is resolved as itself; it decides its own creation.
            KeySource::Chain(_) | KeySource::Recorded { .. } => self.resolve().map(Some),
        }
        .or_else(|e| match e {
            KeyError::RecordedKeyMissing { .. } => Ok(None),
            other => Err(other),
        })
    }
}

/// Whether a `File` or `Keychain` source may create a key on a miss.
#[derive(Clone, Copy, PartialEq)]
enum Create {
    IfMissing,
    /// A miss is `KeyError::RecordedKeyMissing` with an empty `path` and
    /// `recorded`, which the caller fills in.
    Never,
}

fn missing(detail: impl Into<String>) -> KeyError {
    KeyError::RecordedKeyMissing {
        path: PathBuf::new(),
        recorded: String::new(),
        detail: detail.into(),
    }
}

/// Take an exclusive lock on `<path>.lock`, creating it (`0600`) and its
/// directory if missing; held until the returned file is dropped. Blocks
/// while another process (or another open in this one) holds it.
///
/// Two commands started together on an empty data directory (`witm run &`
/// then `witm plugin add`) would otherwise both find no marker and no key
/// and make one each: the database could be encrypted with a key that is
/// then overwritten in the marker's account, or the second failed on the
/// key file's `create_new`. The lock file stays behind; removing it would
/// race with a process about to take it.
pub(crate) fn lock_beside(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    let mut name = path.as_os_str().to_owned();
    name.push(".lock");
    let lock_path = PathBuf::from(name);
    if let Some(parent) = lock_path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let file = options.open(&lock_path)?;
    file.lock()?;
    Ok(file)
}

fn resolve_recorded(
    marker: &PathBuf,
    sources: &[KeySource],
    create: Create,
) -> Result<Key, KeyError> {
    let marker_io = |source: std::io::Error| KeyError::Marker {
        path: marker.clone(),
        source,
    };
    // One process at a time from here to the marker's write: the marker is
    // read (again) only once the lock is held, so the second of two racing
    // processes finds what the first recorded and uses its key.
    let _serialised = lock_beside(marker).map_err(marker_io)?;
    let recorded = match std::fs::read_to_string(marker) {
        Ok(s) => Some(s.trim().to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(marker_io(e)),
    };
    if let Some(recorded) = recorded {
        // The marker decides. Only the recorded source is consulted, and it
        // is never asked to create: the database is encrypted with the key
        // it is supposed to hold.
        let source = sources
            .iter()
            .find(|s| s.label() == recorded)
            .ok_or_else(|| KeyError::UnknownRecordedSource {
                path: marker.clone(),
                recorded: recorded.clone(),
            })?;
        return match source.lookup() {
            Ok(Some(key)) => Ok(key),
            Ok(None) => Err(KeyError::RecordedKeyMissing {
                path: marker.clone(),
                recorded,
                detail: format!("{source:?} holds no key"),
            }),
            Err(KeyError::RecordedKeyMissing { detail, .. }) => Err(KeyError::RecordedKeyMissing {
                path: marker.clone(),
                recorded,
                detail,
            }),
            Err(other) => Err(other),
        };
    }
    // No marker yet: a source that already holds a key wins over creating
    // one anywhere (a database made before markers existed keeps its key),
    // then the first source that can create one. Either way the winner is
    // recorded, and from now on it is the only one consulted.
    let record = |source: &KeySource, key: Key| -> Result<Key, KeyError> {
        if let Some(parent) = marker.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).map_err(marker_io)?;
        }
        write_marker(marker, source.label()).map_err(marker_io)?;
        Ok(key)
    };
    for source in sources {
        if let Ok(Some(key)) = source.lookup() {
            return record(source, key);
        }
    }
    if create == Create::Never {
        return Err(KeyError::Exhausted(
            "  - no source holds a key, and none was to be created".to_string(),
        ));
    }
    let mut failures = Vec::new();
    for source in sources {
        match source.resolve() {
            Ok(key) => return record(source, key),
            Err(e) => failures.push(format!("  - {e}")),
        }
    }
    Err(KeyError::Exhausted(failures.join("\n")))
}

fn resolve_file(path: &PathBuf, create: Create) -> Result<Key, KeyError> {
    let io = |source: std::io::Error| KeyError::File {
        path: path.clone(),
        source,
    };
    match std::fs::read_to_string(path) {
        Ok(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Err(io(std::io::Error::other("key file is empty")));
            }
            Ok(Key::from(trimmed))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if create == Create::Never {
                return Err(missing(format!(
                    "key file {} does not exist",
                    path.display()
                )));
            }
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(io)?;
            }
            let key = Key::generate();
            write_private(path, key.expose()).map_err(io)?;
            Ok(key)
        }
        Err(e) => Err(io(e)),
    }
}

#[cfg(unix)]
fn write_private(path: &PathBuf, contents: &str) -> std::io::Result<()> {
    use std::io::Write as _;
    use std::os::unix::fs::OpenOptionsExt as _;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(contents.as_bytes())?;
    file.write_all(b"\n")
}

#[cfg(not(unix))]
fn write_private(path: &PathBuf, contents: &str) -> std::io::Result<()> {
    std::fs::write(path, format!("{contents}\n"))
}

fn resolve_keychain(service: &str, account: &str, create: Create) -> Result<Key, KeyError> {
    let kc = |source: keyring::Error| KeyError::Keychain {
        service: service.to_string(),
        account: account.to_string(),
        source,
    };
    let keychain = keychain();
    match bounded_get(service, account).map_err(kc)? {
        Some(existing) => Ok(Key::from(existing)),
        None => {
            if create == Create::Never {
                return Err(missing(format!(
                    "keychain item `{service}/{account}` does not exist"
                )));
            }
            let key = Key::generate();
            keychain.set(service, account, key.expose()).map_err(kc)?;
            Ok(key)
        }
    }
}

/// [`Keychain::get`] within [`PROBE_DEADLINE`] (critique A 1): a keychain
/// that would wait on a prompt (a locked collection; a service started at
/// boot reading a login keychain) is "not reachable" after 2 s, never a
/// start that hangs. The thread left waiting is abandoned, never joined.
fn bounded_get(service: &str, account: &str) -> Result<Option<String>, keyring::Error> {
    let keychain = keychain();
    let (service, account) = (service.to_string(), account.to_string());
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(keychain.get(&service, &account));
    });
    match rx.recv_timeout(PROBE_DEADLINE) {
        Ok(read) => read,
        Err(_) => Err(keyring::Error::NoStorageAccess(
            format!("the keychain did not answer within {PROBE_DEADLINE:?}").into(),
        )),
    }
}

// ==============================================================================
// The keychain, behind a seam
// ==============================================================================
//
// Every keychain read and write of this crate goes through [`keychain()`]:
// the platform's (`keyring`: macOS Keychain, Windows Credential Manager,
// the Secret Service on Linux) unless a test put a fake in its place with
// [`set_keychain`]. The real one is not reachable on a build machine (no
// session bus), so a fake is how the keychain paths are tested at all.

/// A keychain: items by service and account.
pub trait Keychain: Send + Sync {
    /// The item's secret; `None` when there is no such item.
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, keyring::Error>;
    /// Create or replace the item.
    fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), keyring::Error>;
    /// Remove the item; no such item is not an error.
    fn delete(&self, service: &str, account: &str) -> Result<(), keyring::Error>;
    /// Why this keychain cannot be reached without trying it, when that is
    /// known (on Linux: no session bus to find a Secret Service on).
    fn unreachable_reason(&self) -> Option<String> {
        None
    }
    /// Why a write would wait on a prompt, when that can be asked without
    /// writing (on Linux: the Secret Service's default collection is
    /// locked). Asked by the probe before it writes (critique A 13).
    fn locked_reason(&self) -> Option<String> {
        None
    }
}

/// The platform's keychain, through `keyring`.
pub struct PlatformKeychain;

impl Keychain for PlatformKeychain {
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, keyring::Error> {
        match keyring::Entry::new(service, account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), keyring::Error> {
        keyring::Entry::new(service, account)?.set_password(secret)
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), keyring::Error> {
        match keyring::Entry::new(service, account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e),
        }
    }

    fn unreachable_reason(&self) -> Option<String> {
        // The Secret Service is found on the session bus; with no address
        // for one, `keyring` would only fail after trying to autolaunch.
        let linux = cfg!(all(unix, not(target_os = "macos")));
        let no_bus = std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none_or(|a| a.is_empty());
        (linux && no_bus).then(|| "no session bus (DBUS_SESSION_BUS_ADDRESS is unset)".to_string())
    }

    #[cfg(target_os = "linux")]
    fn locked_reason(&self) -> Option<String> {
        use dbus_secret_service::{EncryptionType, SecretService};
        let service = SecretService::connect(EncryptionType::Plain).ok()?;
        let collection = service.get_default_collection().ok()?;
        match collection.is_locked() {
            Ok(true) => Some(
                "its default collection is locked (unlocking it would show a prompt)".to_string(),
            ),
            _ => None,
        }
    }
}

fn keychain_slot() -> &'static std::sync::RwLock<std::sync::Arc<dyn Keychain>> {
    static SLOT: std::sync::OnceLock<std::sync::RwLock<std::sync::Arc<dyn Keychain>>> =
        std::sync::OnceLock::new();
    SLOT.get_or_init(|| std::sync::RwLock::new(std::sync::Arc::new(PlatformKeychain)))
}

/// The keychain this process uses: the platform's, or a test's.
pub fn keychain() -> std::sync::Arc<dyn Keychain> {
    keychain_slot()
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

/// Use `keychain` in place of the platform's, for the rest of the process
/// (tests: [`MemoryKeychain`]).
pub fn set_keychain(keychain: std::sync::Arc<dyn Keychain>) {
    *keychain_slot()
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = keychain;
}

/// An in-memory keychain for tests: every service unreachable (as on a
/// machine with no keychain) until [`MemoryKeychain::reachable`] opens it,
/// so tests that share the process-wide slot and expect no keychain still
/// see none.
#[derive(Default)]
pub struct MemoryKeychain {
    items: std::sync::Mutex<std::collections::HashMap<(String, String), String>>,
    open: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Services whose `set` fails (a step of a move made to fail).
    failing_writes: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Services whose `get` does not return while they are in it (a
    /// keychain waiting on a prompt).
    stalled: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Services whose `database` item reads back another secret.
    lying: std::sync::Mutex<std::collections::HashSet<String>>,
    /// The collection is locked: a write would prompt.
    locked: std::sync::atomic::AtomicBool,
}

impl MemoryKeychain {
    /// Make `service` reachable (`true`) or not.
    pub fn reachable(&self, service: &str, reachable: bool) {
        let mut open = self
            .open
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if reachable {
            open.insert(service.to_string());
        } else {
            open.remove(service);
        }
    }

    /// Make every `get` on `service` wait (`true`) until released (`false`).
    pub fn stall_reads(&self, service: &str, stall: bool) {
        let mut stalled = self
            .stalled
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if stall {
            stalled.insert(service.to_string());
        } else {
            stalled.remove(service);
        }
    }

    /// Make `get` of `service`'s `database` item return another secret than
    /// it holds (the probe's own items read back true).
    pub fn lie_on_reads(&self, service: &str, lie: bool) {
        let mut lying = self
            .lying
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if lie {
            lying.insert(service.to_string());
        } else {
            lying.remove(service);
        }
    }

    /// Make the fake's collection locked (`true`) or not, for every service.
    pub fn lock_collection(&self, locked: bool) {
        self.locked
            .store(locked, std::sync::atomic::Ordering::SeqCst);
    }

    /// Make every `set` on `service` fail (`true`) or not.
    pub fn fail_writes(&self, service: &str, fail: bool) {
        let mut failing = self
            .failing_writes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if fail {
            failing.insert(service.to_string());
        } else {
            failing.remove(service);
        }
    }

    /// The items of `service`, by account (tests: nothing left behind).
    pub fn accounts(&self, service: &str) -> Vec<String> {
        let items = self
            .items
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut accounts: Vec<String> = items
            .keys()
            .filter(|(s, _)| s == service)
            .map(|(_, a)| a.clone())
            .collect();
        accounts.sort();
        accounts
    }

    fn check(&self, service: &str) -> Result<(), keyring::Error> {
        let open = self
            .open
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if open.contains(service) {
            Ok(())
        } else {
            Err(keyring::Error::NoStorageAccess(
                "the test's keychain is not reachable for this service".into(),
            ))
        }
    }
}

impl Keychain for MemoryKeychain {
    fn locked_reason(&self) -> Option<String> {
        self.locked
            .load(std::sync::atomic::Ordering::SeqCst)
            .then(|| "its default collection is locked".to_string())
    }

    fn get(&self, service: &str, account: &str) -> Result<Option<String>, keyring::Error> {
        self.check(service)?;
        // A prompt nobody answers: held until the test releases it.
        while self
            .stalled
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains(service)
        {
            std::thread::park_timeout(std::time::Duration::from_millis(20));
        }
        let items = self
            .items
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let lying = self
            .lying
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains(service)
            && account == "database";
        Ok(items
            .get(&(service.to_string(), account.to_string()))
            .map(|secret| {
                if lying {
                    format!("{secret}-not")
                } else {
                    secret.clone()
                }
            }))
    }

    fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), keyring::Error> {
        self.check(service)?;
        let failing = self
            .failing_writes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains(service);
        if failing {
            return Err(keyring::Error::PlatformFailure(
                "a write made to fail".into(),
            ));
        }
        self.items
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(
                (service.to_string(), account.to_string()),
                secret.to_string(),
            );
        Ok(())
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), keyring::Error> {
        self.check(service)?;
        self.items
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(service.to_string(), account.to_string()));
        Ok(())
    }
}

/// How long [`probe_keychain`] waits for the keychain.
pub const PROBE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(2);

/// Whether the keychain accepts a write for `service` and reads it back,
/// within [`PROBE_DEADLINE`]: `Err(why)` when not. The probe item (a fresh
/// account under `service`) is removed again; one that cannot be removed
/// makes the keychain count as not reachable. A keychain that would show a
/// prompt (a locked collection) does not answer in time: not reachable, and
/// the thread left waiting on it is abandoned, never joined.
pub fn probe_keychain(service: &str) -> Result<(), String> {
    let keychain = keychain();
    if let Some(why) = keychain.unreachable_reason() {
        return Err(why);
    }
    let service = service.to_string();
    let account = format!(
        "probe-{}",
        Key::generate().expose().get(..16).unwrap_or("x")
    );
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let secret = Key::generate();
        let tried = (|| -> Result<(), String> {
            // A locked collection would prompt on the write: not reachable,
            // and nothing written.
            if let Some(why) = keychain.locked_reason() {
                return Err(why);
            }
            keychain
                .set(&service, &account, secret.expose())
                .map_err(|e| format!("it refused a write ({e})"))?;
            let read = keychain.get(&service, &account);
            let removed = keychain.delete(&service, &account);
            match read {
                Ok(Some(back)) if back == secret.expose() => {}
                Ok(_) => return Err("it did not read back what it was given".to_string()),
                Err(e) => return Err(format!("it refused a read ({e})")),
            }
            removed.map_err(|e| format!("its probe item could not be removed ({e})"))
        })();
        let _ = tx.send(tried);
    });
    match rx.recv_timeout(PROBE_DEADLINE) {
        Ok(tried) => tried,
        Err(_) => Err(format!(
            "it did not answer within {PROBE_DEADLINE:?} (a locked collection waiting on a prompt?)"
        )),
    }
}

// ==============================================================================
// A new database's source, chosen under the lock
// ==============================================================================

/// What [`resolve_or_create`] found.
#[derive(Debug)]
pub struct Resolution {
    pub key: Key,
    /// The source that holds the key now (`keychain`, `file`).
    pub label: &'static str,
    /// `Some(why)` when this call created the key (and the marker), with
    /// why that source was chosen; `None` when it opened what was there.
    pub created: Option<String>,
}

/// The key of the database `db` whose marker is `marker`, every step under
/// the marker's lock, so racing processes agree:
///
/// - a marker: the source it records, from `recorded`, alone, never
///   created in;
/// - no marker and the database there (from before markers): a key one of
///   `recorded` already holds, recorded; none is created;
/// - neither: `choose()` names the source to create in and why (a probe of
///   the keychain may run here, under the lock), the key is created there,
///   then the marker written, before anything opens the database.
pub fn resolve_or_create(
    marker: &std::path::Path,
    db: &std::path::Path,
    recorded: &[KeySource],
    choose: impl FnOnce() -> Result<(KeySource, String), KeyError>,
) -> Result<Resolution, KeyError> {
    let marker_io = |source: std::io::Error| KeyError::Marker {
        path: marker.to_path_buf(),
        source,
    };
    let lock = lock_beside(marker).map_err(marker_io)?;
    let marker_exists = marker.exists();
    if marker_exists || db.exists() {
        // As before: the marker decides, or what already holds a key.
        drop(lock);
        let source = KeySource::Recorded {
            marker: marker.to_path_buf(),
            sources: recorded.to_vec(),
        };
        let key = if marker_exists {
            source.resolve()?
        } else {
            source.resolve_existing()?.ok_or_else(|| {
                KeyError::Exhausted(
                    "  - the database exists, no marker records its key's source, and no \
                     source holds a key"
                        .to_string(),
                )
            })?
        };
        let label = std::fs::read_to_string(marker)
            .ok()
            .and_then(|l| recorded.iter().find(|s| s.label() == l.trim()))
            .map_or("recorded", KeySource::label);
        return Ok(Resolution {
            key,
            label,
            created: None,
        });
    }
    let (source, why) = choose()?;
    let key = source.resolve()?;
    if let Some(parent) = marker.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent).map_err(marker_io)?;
    }
    write_marker(marker, source.label()).map_err(marker_io)?;
    drop(lock);
    Ok(Resolution {
        key,
        label: source.label(),
        created: Some(why),
    })
}

// ==============================================================================
// Moving a key between sources
// ==============================================================================

/// The steps of [`move_key`], in order; a test makes one fail.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveStep {
    /// The key written to the other source.
    Write,
    /// The database opened with the key read back from it.
    Verify,
    /// The marker updated to name it.
    Marker,
    /// The old copy removed.
    RemoveOld,
}

/// Move the key recorded in `marker` from its source in `sources` to the
/// one labelled `to`, under the marker's lock (so no command reads the
/// marker mid-move): read it from the recorded source; write it to `to`
/// (a key file `0600`, created new; a keychain item); read it back from
/// there and check it with `verify` (open the database with it); write the
/// marker; remove the old copy last. Before the marker is written, any
/// failure leaves the old source recorded and holding the key (the new
/// copy is removed again when it can be); after, the new one is recorded
/// and holds it. `fail_at` makes a step fail (tests). Returns the labels
/// moved from and to.
pub fn move_key(
    marker: &std::path::Path,
    sources: &[KeySource],
    to: &str,
    verify: impl Fn(&Key) -> Result<(), String>,
    fail_at: Option<MoveStep>,
) -> Result<(&'static str, &'static str), KeyError> {
    let marker_io = |source: std::io::Error| KeyError::Marker {
        path: marker.to_path_buf(),
        source,
    };
    let failed = |step: MoveStep, detail: String| KeyError::Move { step, detail };
    let _lock = lock_beside(marker).map_err(marker_io)?;
    let recorded = std::fs::read_to_string(marker).map_err(marker_io)?;
    let recorded = recorded.trim();
    let from = sources
        .iter()
        .find(|s| s.label() == recorded)
        .ok_or_else(|| KeyError::UnknownRecordedSource {
            path: marker.to_path_buf(),
            recorded: recorded.to_string(),
        })?;
    let target = sources.iter().find(|s| s.label() == to).ok_or_else(|| {
        KeyError::UnknownRecordedSource {
            path: marker.to_path_buf(),
            recorded: to.to_string(),
        }
    })?;
    if from.label() == target.label() {
        return Err(failed(
            MoveStep::Write,
            format!("the key is already held by the {to}"),
        ));
    }
    let key = from.lookup()?.ok_or_else(|| KeyError::RecordedKeyMissing {
        path: marker.to_path_buf(),
        recorded: recorded.to_string(),
        detail: format!("{from:?} holds no key"),
    })?;
    // 0. The recorded source's key must open the database before anything
    //    is written (critique A 7): a hand-edited or stale record would
    //    otherwise move a wrong key over, and remove the place the real
    //    one was.
    verify(&key).map_err(|detail| {
        failed(
            MoveStep::Verify,
            format!(
                "{} (recorded) does not open the database: {detail}; nothing was changed",
                describe(from)
            ),
        )
    })?;
    // What the target holds already is never overwritten: the same key is
    // adopted, another is refused, and only a copy this call created is
    // ever undone.
    let created = match target.lookup()? {
        Some(existing) if existing.expose() == key.expose() => false,
        Some(_) => {
            return Err(failed(
                MoveStep::Write,
                format!(
                    "{} already holds another key; the database's is in {}. Nothing was \
                     changed: if that other key is stale, remove it by hand and move again",
                    describe(target),
                    describe(from)
                ),
            ));
        }
        None => true,
    };
    let undo = |target: &KeySource| {
        if created {
            let _ = remove(target);
        }
    };
    let inject = |step: MoveStep| -> Result<(), KeyError> {
        if fail_at == Some(step) {
            return Err(failed(step, "made to fail".to_string()));
        }
        Ok(())
    };
    // 1. Write (a key file is created new: one that appeared since the
    //    look above is not overwritten, and not removed either).
    inject(MoveStep::Write)?;
    if created {
        store(target, &key).map_err(|e| failed(MoveStep::Write, e))?;
    }
    // 2. Verify with what reads back.
    let verified = inject(MoveStep::Verify).and_then(|()| {
        let back = target
            .lookup()?
            .ok_or_else(|| failed(MoveStep::Verify, "nothing reads back".to_string()))?;
        verify(&back).map_err(|detail| failed(MoveStep::Verify, detail))
    });
    if let Err(e) = verified {
        undo(target);
        return Err(e);
    }
    // 3. The marker: from here the new source is the database's.
    if let Err(e) = inject(MoveStep::Marker)
        .and_then(|()| write_marker(marker, target.label()).map_err(marker_io))
    {
        undo(target);
        return Err(e);
    }
    // 4. The old copy, last.
    inject(MoveStep::RemoveOld)?;
    remove(from).map_err(|e| failed(MoveStep::RemoveOld, e))?;
    Ok((from.label(), target.label()))
}

/// Where `source` keeps its key, for a sentence.
fn describe(source: &KeySource) -> String {
    match source {
        KeySource::File(path) => format!("the key file {}", path.display()),
        KeySource::Keychain { service, account } => {
            format!("the keychain item `{service}/{account}`")
        }
        other => format!("the {} source", other.label()),
    }
}

/// Write the marker naming `label`: aside, then renamed over it, so a
/// reader never sees an empty or half-written marker.
fn write_marker(marker: &std::path::Path, label: &str) -> std::io::Result<()> {
    let mut aside = marker.as_os_str().to_owned();
    aside.push(".new");
    let aside = PathBuf::from(aside);
    std::fs::write(&aside, format!("{label}\n"))?;
    std::fs::rename(&aside, marker)
}

/// Write `key` to `source` (a key file created new, a keychain item).
fn store(source: &KeySource, key: &Key) -> Result<(), String> {
    match source {
        KeySource::File(path) => write_private(path, key.expose())
            .map_err(|e| format!("key file {}: {e}", path.display())),
        KeySource::Keychain { service, account } => keychain()
            .set(service, account, key.expose())
            .map_err(|e| format!("keychain `{service}/{account}`: {e}")),
        other => Err(format!("{} cannot be written to", other.label())),
    }
}

/// Remove what `source` holds.
fn remove(source: &KeySource) -> Result<(), String> {
    match source {
        KeySource::File(path) => match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("key file {}: {e}", path.display())),
        },
        KeySource::Keychain { service, account } => keychain()
            .delete(service, account)
            .map_err(|e| format!("keychain `{service}/{account}`: {e}")),
        other => Err(format!("{} cannot be removed from", other.label())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keychain(app: &str) -> KeySource {
        KeySource::Keychain {
            service: app.to_string(),
            account: "database".to_string(),
        }
    }

    fn recorded(marker: &std::path::Path, sources: Vec<KeySource>) -> KeySource {
        KeySource::Recorded {
            marker: marker.to_path_buf(),
            sources,
        }
    }

    #[test]
    fn the_source_that_held_the_key_is_recorded_and_used_from_then_on() -> Result<(), KeyError> {
        let dir = tempfile::tempdir().map_err(|e| KeyError::Marker {
            path: PathBuf::new(),
            source: e,
        })?;
        let marker = dir.path().join("app.key-source");
        let file = dir.path().join("app.key");

        // Headless first: only the file is available.
        let headless = recorded(&marker, vec![KeySource::File(file.clone())]);
        let first = headless.resolve()?;
        assert!(file.exists(), "the file created the key");
        assert_eq!(
            std::fs::read_to_string(&marker).expect("marker written"),
            "file\n"
        );

        // Later from the desktop, with a chain that would prefer the
        // keychain: the marker says the file holds the key, so the keychain
        // is never consulted (this test must not touch the real one) and
        // no second key is made.
        let desktop = recorded(
            &marker,
            vec![
                keychain("ezdb-test-never-touched"),
                KeySource::File(file.clone()),
            ],
        );
        let again = desktop.resolve()?;
        assert_eq!(first.expose(), again.expose());
        assert_eq!(std::fs::read_to_string(&marker).expect("marker"), "file\n");
        Ok(())
    }

    #[test]
    fn default_for_records_beside_the_database() {
        let dir = tempfile::tempdir().expect("tempdir");
        match KeySource::default_for("app", dir.path()) {
            KeySource::Recorded { marker, sources } => {
                assert_eq!(marker, dir.path().join("app.key-source"));
                assert_eq!(
                    sources.iter().map(KeySource::label).collect::<Vec<_>>(),
                    ["keychain", "file"]
                );
            }
            other => panic!("expected a recorded chain, got {other:?}"),
        }
    }

    #[test]
    fn a_missing_key_at_the_recorded_source_is_an_error_not_a_new_key() {
        let dir = tempfile::tempdir().expect("tempdir");
        let marker = dir.path().join("app.key-source");
        let file = dir.path().join("app.key");
        let source = recorded(
            &marker,
            vec![
                keychain("ezdb-test-never-touched"),
                KeySource::File(file.clone()),
            ],
        );
        std::fs::write(&marker, "file\n").expect("marker");

        match source.resolve() {
            Err(KeyError::RecordedKeyMissing { path, recorded, .. }) => {
                assert_eq!(path, marker);
                assert_eq!(recorded, "file");
            }
            other => panic!("expected RecordedKeyMissing, got {other:?}"),
        }
        assert!(!file.exists(), "no key was created in the file's place");
        let text = source.resolve().unwrap_err().to_string();
        assert!(text.contains("recorded"), "{text}");
        assert!(text.contains("not there"), "{text}");
    }

    #[test]
    fn a_marker_naming_an_unknown_source_is_refused() {
        let dir = tempfile::tempdir().expect("tempdir");
        let marker = dir.path().join("app.key-source");
        std::fs::write(&marker, "floppy\n").expect("marker");
        let source = recorded(&marker, vec![KeySource::File(dir.path().join("app.key"))]);
        assert!(matches!(
            source.resolve(),
            Err(KeyError::UnknownRecordedSource { recorded, .. }) if recorded == "floppy"
        ));
    }

    #[test]
    fn without_a_marker_a_source_that_already_holds_the_key_wins_over_creating() {
        // A database made before markers existed: the key file is there, the
        // marker is not. The keychain (first in the chain) must not create
        // a second key; the existing file is recorded.
        let dir = tempfile::tempdir().expect("tempdir");
        let marker = dir.path().join("app.key-source");
        let file = dir.path().join("app.key");
        let existing = KeySource::File(file.clone()).resolve().expect("create");
        let source = recorded(
            &marker,
            vec![
                // An unset variable stands in for the keychain: it would win
                // the creating pass if creation were tried first.
                KeySource::Env("EZDB_TEST_KEY_THAT_IS_NOT_SET".to_string()),
                KeySource::File(file),
            ],
        );
        let key = source.resolve().expect("resolves");
        assert_eq!(key.expose(), existing.expose());
        assert_eq!(std::fs::read_to_string(&marker).expect("marker"), "file\n");
    }

    #[test]
    fn resolve_existing_creates_nothing_and_finds_what_is_there() {
        let dir = tempfile::tempdir().expect("tempdir");
        let marker = dir.path().join("app.key-source");
        let file = dir.path().join("app.key");
        let source = recorded(&marker, vec![KeySource::File(file.clone())]);
        assert!(source.resolve_existing().expect("no error").is_none());
        assert!(!file.exists() && !marker.exists(), "nothing created");
        let made = KeySource::File(file).resolve().expect("create");
        let found = source.resolve_existing().expect("no error").expect("found");
        assert_eq!(found.expose(), made.expose());
        assert_eq!(std::fs::read_to_string(&marker).expect("marker"), "file\n");
    }

    #[test]
    fn racing_first_resolves_agree_on_one_key() {
        // The lock beside the marker serialises first use: every thread
        // gets the key the first one made, and none fails on the key
        // file's `create_new`.
        for _ in 0..20 {
            let dir = tempfile::tempdir().expect("tempdir");
            let source = recorded(
                &dir.path().join("app.key-source"),
                vec![KeySource::File(dir.path().join("app.key"))],
            );
            let keys: Vec<String> = std::thread::scope(|scope| {
                let racing: Vec<_> = (0..8)
                    .map(|_| scope.spawn(|| source.resolve().map(|k| k.expose().to_string())))
                    .collect();
                racing
                    .into_iter()
                    .map(|t| t.join().expect("no panic").expect("resolves"))
                    .collect()
            });
            assert!(keys.windows(2).all(|w| w[0] == w[1]), "one key: {keys:?}");
        }
    }

    /// Touches the real keychain, so it only runs on request:
    /// `cargo test -p ezdb -- --ignored keychain`.
    #[test]
    #[ignore]
    fn keychain_round_trip() -> Result<(), KeyError> {
        let source = KeySource::Keychain {
            service: "ezdb-test".to_string(),
            account: "database".to_string(),
        };
        let a = source.resolve()?;
        let b = source.resolve()?;
        assert_eq!(a.expose(), b.expose());
        let _ = keyring::Entry::new("ezdb-test", "database").and_then(|e| e.delete_credential());
        Ok(())
    }

    /// Critique A 13: a locked collection is not reachable, and the probe
    /// writes nothing to find that out.
    #[test]
    fn a_locked_collection_is_not_reachable_and_nothing_is_written() {
        let fake = std::sync::Arc::new(MemoryKeychain::default());
        fake.reachable("probe-locked", true);
        fake.lock_collection(true);
        set_keychain(fake.clone());
        let why = probe_keychain("probe-locked").expect_err("not reachable");
        assert!(why.contains("locked"), "{why}");
        assert!(fake.accounts("probe-locked").is_empty(), "nothing written");
        fake.lock_collection(false);
        probe_keychain("probe-locked").expect("reachable once unlocked");
        set_keychain(std::sync::Arc::new(PlatformKeychain));
    }
}
