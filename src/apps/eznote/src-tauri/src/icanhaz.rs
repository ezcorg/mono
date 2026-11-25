// SPDX-License-Identifier: AGPL-3.0-only
//! eznote as an application at the user's icanhaz daemon, and the pipe its
//! page reaches that daemon through (`docs/agent-2026-11-13/sdk.md`,
//! "eznote: its Rust side on the daemon's socket"; the page's half is
//! `src/lib/icanhaz.ts`, over `@joinezco/icanhaz-sdk`).
//!
//! Why here and not from the page: a webview cannot open a Unix socket,
//! and its origin (`tauri://localhost`) is every Tauri application's, so
//! it is no identity. This side dials the daemon's `0600` socket, proves a
//! key of eznote's own, and then **only carries byte streams**: the page
//! speaks the daemon's wRPC itself, with the very client a browser page
//! uses. There is no second client here.
//!
//! An inlined plugin, `icanhaz`, beside `terminal`, so its commands have
//! permissions of their own (`icanhaz:default`; build.rs declares them)
//! and only eznote's windows reach them.
//!
//! - `probe()` says whether the user's daemon is there, asking nothing of
//!   anyone and never longer than [`ANSWER_DEADLINE`].
//! - `connect()` binds a session as `eznote` (registering at the first
//!   meeting, which waits on the person at the tray).
//! - `ready()` waits for the window's page to have loaded; `decline()`
//!   says the window stays on this computer.
//! - `files(tree, fresh)` returns the grant over the window's own notes
//!   (the folder is the launch's, placed under the daemon's root here),
//!   and with it the window is on the daemon.
//! - `grant(kind)` returns a terminal's or the model's grant: the one
//!   eznote holds for the editor, else asked for.
//! - `open`, `write`, `end`, `close` carry one stream each way, each for
//!   the window that opened it.
//!
//! One host a window (`src/windows.rs`, [`crate::windows::On`]). The page
//! chooses its host, and a note's script runs in the page, so what the
//! page may ask here follows where this side holds the window to be: a
//! window on this computer is refused every command but `ready`; one on
//! the daemon is refused the notes' grant a second time and the local
//! shell (`src/terminal.rs`). What a question at the tray says, and which
//! folder a files' grant is over, are fixed here: the page passes neither.
//!
//! Security posture. The daemon is found at one path
//! ([`icanhaz_client::home`]) and trusted as `modes.md` trusts it: the
//! identity file beside the socket read with its owner and mode checks,
//! the socket's peer credentials before a byte is sent, then the
//! handshake under the pinned identity. A stream is carried only when its
//! first bytes name an interface a host is made of ([`CARRIED`]): the
//! page cannot use eznote's session to register applications or ask the
//! broker for other grants. Tokens pass through to the page (they are
//! what its calls present) and are never logged or stored here.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use icanhaz_client::bindings::broker::ezco::ezcap::types::Scope;
use icanhaz_client::bindings::broker::icanhaz::nocap::types::{
    CapabilityKind, Denied, FsRequest, FsRights, InferenceRequest, PathGrant, TerminalRequest,
};
use icanhaz_client::{applications, Client, MuxClient, PinStore, Session};
use serde::Serialize;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

// ==============================================================================
// Names, limits and words
// ==============================================================================

/// The name eznote registers under: what the tray shows, with the key's
/// fingerprint.
pub const APPLICATION: &str = "eznote";

/// Whom eznote holds its grants for: the editor in its windows. (A subject
/// is an identifier at the daemon, shown as `editor (eznote)`.)
const SUBJECT: &str = "editor";

/// Shown at the tray when eznote first registers.
const REGISTER_REASON: &str = "eznote, the notes app: to keep its notes, terminals and writing \
     help on this icanhaz when it serves the notes folder (until you remove it)";

/// How long the socket may take to accept: a daemon that is there answers
/// at once. Past it the daemon is "found and not used", never waited for.
pub const ANSWER_DEADLINE: Duration = Duration::from_secs(2);

/// How long a question may wait on the person at the tray. Under the
/// broker's own two minutes on purpose: past those the broker answers
/// "rejected" for a person who was never there, which would be shown,
/// and remembered, as a refusal. Ending the wait first, eznote can say
/// what happened: nobody answered. The page shows the way out meanwhile.
const CONSENT_WAIT: Duration = Duration::from_secs(110);

/// The interfaces a host is made of, and so the only ones carried: files
/// (`wasi:filesystem` on the root `filesystem.open` gives), their watch
/// and their host path, a terminal, the model, and the release of handles.
/// Not carried: `applications`, `broker`, `components`, `configuration`,
/// `operator`. What eznote asks of those it asks here, in Rust.
const CARRIED: &[&str] = &[
    "icanhaz:nocap/filesystem@",
    "wasi:filesystem/types@",
    "icanhaz:nocap/watch@",
    "icanhaz:nocap/workspace@",
    "icanhaz:nocap/terminal@",
    "icanhaz:nocap/inference@",
    "icanhaz:nocap/resources@",
];

/// Why the daemon gave nothing, as the page's SDK names it: `refused` (it
/// is there and said no), `lacking` (it is there and cannot), `away` (it
/// does not answer, or must not be used), `unanswered` (it asked its
/// person, who did not answer in time).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Failure {
    pub outcome: &'static str,
    pub message: String,
    /// The daemon's root, when the failure is about a daemon whose root
    /// is known (it serves another folder than the notes'): the page
    /// names it when it offers that daemon's own files.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub served: Option<String>,
}

impl Failure {
    fn refused(message: impl Into<String>) -> Self {
        Failure {
            outcome: "refused",
            message: message.into(),
            served: None,
        }
    }
    fn lacking(message: impl Into<String>) -> Self {
        Failure {
            outcome: "lacking",
            message: message.into(),
            served: None,
        }
    }
    /// Nobody answered the daemon's question in time: not a host (nobody
    /// said yes) and not a refusal (nobody said no).
    fn unanswered(what: &str, waited: Duration) -> Self {
        Failure {
            outcome: "unanswered",
            message: format!(
                "nobody answered at the tray: icanhaz asked about {what} for eznote and waited {} s",
                waited.as_secs()
            ),
            served: None,
        }
    }
    fn serving(mut self, root: &str) -> Self {
        self.served = Some(root.to_string());
        self
    }
    fn away(message: impl Into<String>) -> Self {
        Failure {
            outcome: "away",
            message: message.into(),
            served: None,
        }
    }
}

/// What a probe found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Probe {
    pub there: bool,
    /// Why not, for a person.
    pub why: String,
    /// Something is there and must not be used (another account's socket,
    /// loose permissions, no identity file).
    pub untrusted: bool,
    /// eznote's key fingerprint, to match against the tray's prompt.
    pub fingerprint: String,
}

// ==============================================================================
// eznote's key and the daemon's pin
// ==============================================================================

const KEY_FILE: &str = "application.key";
const PIN_FILE: &str = "daemon.pin";

/// Create `path` with `contents`, to its owner alone, never over an
/// existing file (two windows starting together keep the first) and never
/// seen half written: the bytes go to a file of another name beside it,
/// which is then linked into place. A reader finds no file or the whole
/// one, where creating then writing left a moment with an empty key.
fn write_new_secret(path: &Path, contents: &[u8]) -> anyhow::Result<()> {
    use anyhow::Context as _;
    use std::io::Write as _;
    let mut nonce = [0u8; 8];
    getrandom::getrandom(&mut nonce)
        .map_err(|e| anyhow::anyhow!("{e}"))
        .context("name the temporary file")?;
    let beside = path.with_extension(format!("{}.tmp", hex::encode(nonce)));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let written = (|| -> anyhow::Result<()> {
        let mut file = options
            .open(&beside)
            .with_context(|| format!("create {}", beside.display()))?;
        file.write_all(contents)
            .with_context(|| format!("write {}", beside.display()))?;
        file.sync_all()
            .with_context(|| format!("sync {}", beside.display()))?;
        // A link fails when `path` is there already: the first is kept.
        std::fs::hard_link(&beside, path)
            .with_context(|| format!("put {} in place", path.display()))
    })();
    let _ = std::fs::remove_file(&beside);
    written
}

/// eznote's Ed25519 key in `dir`, made on first use (`0600`, the directory
/// `0700`). The daemon knows eznote by its public half.
fn application_key(dir: &Path) -> anyhow::Result<ezcap::Keypair> {
    use anyhow::Context as _;
    let path = dir.join(KEY_FILE);
    let read = |path: &Path| -> anyhow::Result<ezcap::Keypair> {
        let text =
            std::fs::read_to_string(path).with_context(|| format!("read {}", path.display()))?;
        let seed = hex::decode(text.trim())
            .ok()
            .and_then(|bytes| <[u8; 32]>::try_from(bytes).ok())
            .with_context(|| format!("{} is not a key (64 hex digits)", path.display()))?;
        Ok(ezcap::Keypair::from_bytes(&seed))
    };
    if path.exists() {
        return read(&path);
    }
    std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .with_context(|| format!("restrict {}", dir.display()))?;
    }
    let key = ezcap::Keypair::generate()
        .map_err(|e| anyhow::anyhow!("{e}"))
        .context("generate eznote's application key")?;
    match write_new_secret(&path, hex::encode(key.to_bytes()).as_bytes()) {
        Ok(()) => Ok(key),
        // Another window wrote one first: that one is eznote's key.
        Err(_) if path.exists() => read(&path),
        Err(err) => Err(err),
    }
}

/// The daemon identity eznote trusts: the one it recorded when a session
/// was first proved, else the daemon's own identity file beside its
/// socket. Recorded, it outranks the file: a daemon that answers as
/// another identity later is refused, not adopted.
struct Pins {
    file: PathBuf,
    home: PathBuf,
}

impl PinStore for Pins {
    fn pinned(&self) -> anyhow::Result<ezcap::PublicKey> {
        use anyhow::Context as _;
        match std::fs::read_to_string(&self.file) {
            Ok(text) => text
                .trim()
                .parse::<ezcap::PublicKey>()
                .map_err(|e| anyhow::anyhow!("{e}"))
                .with_context(|| format!("read the pin in {}", self.file.display())),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                icanhaz_client::session::read_identity_file(&self.home)
                    .context("read the daemon's identity file")
            }
            Err(err) => Err(err).with_context(|| format!("read {}", self.file.display())),
        }
    }

    fn confirm(&self, identity: &ezcap::PublicKey) -> anyhow::Result<()> {
        if self.file.exists() {
            return Ok(());
        }
        match write_new_secret(&self.file, identity.to_string().as_bytes()) {
            Ok(()) => Ok(()),
            Err(_) if self.file.exists() => Ok(()),
            Err(err) => Err(err),
        }
    }
}

// ==============================================================================
// The link: probe, connect, grants
// ==============================================================================

/// eznote's link to the user's daemon: where the daemon is, where eznote
/// keeps its key and pin, and the one socket every window shares.
pub struct Link {
    /// The icanhaz home (`$ICANHAZ_DATA_DIR`, else `~/.icanhaz`).
    home: PathBuf,
    /// eznote's own directory for its key and the daemon's pin.
    keys: PathBuf,
    client: tokio::sync::Mutex<Option<Bound>>,
    /// How long a question waits on the tray's person ([`CONSENT_WAIT`]).
    consent_wait: Duration,
}

/// The session the windows share, and the socket it was proved on.
#[derive(Clone)]
struct Bound {
    client: MuxClient,
    /// How many sockets the client had opened when the session was
    /// proved. The client dials and proves a new one by itself when its
    /// socket dies; one more than this is a connection that ended.
    sockets: u64,
}

/// Where the daemon's root is remembered beside eznote's key, so the
/// glance at it is asked once and not at every start.
const ROOT_FILE: &str = "daemon.root";

// What each question at the tray says: fixed here, per kind. The page
// passes no words of its own, so a note's script cannot have the tray ask
// in eznote's name for something it describes itself.
const LASTING: &str = "(until you revoke it)";
const LOOK_REASON: &str = "see where this icanhaz keeps its files, to know whether your notes \
     folder is among them (read-only, given back at once)";

fn reason(kind: &str, tree: bool) -> String {
    match (kind, tree) {
        ("files", false) => format!("open and save your notes {LASTING}"),
        ("files-read", false) => format!("open your notes, to read them {LASTING}"),
        ("files", true) => format!(
            "show this icanhaz's own files in an eznote window, in place of its notes, and save them {LASTING}"
        ),
        ("files-read", true) => format!(
            "show this icanhaz's own files in an eznote window, in place of its notes, to read them {LASTING}"
        ),
        ("terminal", _) => format!("a terminal block in a note {LASTING}"),
        ("model", _) => {
            format!("writing help in a note: rewrite, summarize, continue, ask {LASTING}")
        }
        _ => LOOK_REASON.to_string(),
    }
}

/// The files a window was given: the grant, the directory it is rooted
/// at, and the daemon's own root.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Files {
    pub token: String,
    pub root: String,
    pub served: String,
}

/// What a window is told once its connection has ended.
const ENDED: &str = "its connection to icanhaz ended (the daemon stopped, or was started again): \
     what this window had open there is gone";

impl Link {
    pub fn new(home: PathBuf, keys: PathBuf) -> Self {
        Link {
            home,
            keys,
            client: tokio::sync::Mutex::new(None),
            consent_wait: CONSENT_WAIT,
        }
    }

    /// The same link, its questions waiting at most `wait` on the tray's
    /// person (a test's seconds for the product's two minutes).
    pub fn waiting_at_most(mut self, wait: Duration) -> Self {
        self.consent_wait = wait;
        self
    }

    fn socket(&self) -> PathBuf {
        icanhaz_client::home::socket_in(&self.home)
    }

    /// eznote's key fingerprint, as the tray shows it at registration.
    pub fn fingerprint(&self) -> String {
        application_key(&self.keys)
            .map(|key| icanhaz_client::session::fingerprint(&key.public()))
            .unwrap_or_default()
    }

    /// Whether the user's daemon is there: its socket exists, is this
    /// user's alone, has its identity file beside it, and accepts within
    /// [`ANSWER_DEADLINE`] from a process of this uid. Nothing is sent.
    pub async fn probe(&self) -> Probe {
        // eznote's key is made (and its fingerprint said) only once a
        // daemon is found to show it to: a machine with no icanhaz gets
        // nothing of it.
        let found = |there: bool, untrusted: bool, why: String| Probe {
            fingerprint: if there {
                self.fingerprint()
            } else {
                String::new()
            },
            there,
            why,
            untrusted,
        };
        #[cfg(not(unix))]
        {
            // TODO: Windows has no Unix socket the daemon serves; a named
            // pipe there would be the daemon's to add first.
            found(
                false,
                false,
                "icanhaz is reached on a Unix socket, which this system has not".to_string(),
            )
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{FileTypeExt as _, MetadataExt as _};
            let socket = self.socket();
            let meta = match std::fs::symlink_metadata(&socket) {
                Ok(meta) => meta,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return found(
                        false,
                        false,
                        format!("no icanhaz socket at {}", socket.display()),
                    );
                }
                Err(err) => {
                    return found(
                        false,
                        true,
                        format!("{} cannot be read ({err})", socket.display()),
                    );
                }
            };
            let own = match icanhaz_client::own_uid() {
                Ok(own) => own,
                Err(err) => {
                    return found(
                        false,
                        true,
                        format!("this process's user cannot be read ({err})"),
                    )
                }
            };
            if !meta.file_type().is_socket() {
                return found(false, true, format!("{} is not a socket", socket.display()));
            }
            if meta.uid() != own {
                return found(
                    false,
                    true,
                    format!(
                        "{} is owned by uid {}, not this user",
                        socket.display(),
                        meta.uid()
                    ),
                );
            }
            if meta.mode() & 0o077 != 0 {
                return found(
                    false,
                    true,
                    format!(
                        "{} gives its group or others access (mode {:o})",
                        socket.display(),
                        meta.mode() & 0o777
                    ),
                );
            }
            // The identity beside it is the pin at a first meeting: a
            // socket without one is not used.
            if let Err(err) = icanhaz_client::session::read_identity_file(&self.home) {
                return found(false, true, format!("{err:#}"));
            }
            let connecting = tokio::net::UnixStream::connect(&socket);
            let stream = match tokio::time::timeout(ANSWER_DEADLINE, connecting).await {
                Ok(Ok(stream)) => stream,
                // A socket nobody serves: a daemon that stopped.
                Ok(Err(err)) if err.kind() == std::io::ErrorKind::ConnectionRefused => {
                    return found(
                        false,
                        false,
                        format!(
                            "nothing serves {} (the daemon is not running)",
                            socket.display()
                        ),
                    );
                }
                Ok(Err(err)) => {
                    return found(
                        false,
                        true,
                        format!("{} cannot be connected to ({err})", socket.display()),
                    )
                }
                Err(_) => {
                    return found(
                        false,
                        true,
                        format!(
                            "{} did not answer within {ANSWER_DEADLINE:?}",
                            socket.display()
                        ),
                    );
                }
            };
            match stream.peer_cred() {
                Ok(cred) if cred.uid() == own => found(true, false, String::new()),
                Ok(cred) => found(
                    false,
                    true,
                    format!(
                        "the process serving {} runs as uid {}, not this user",
                        socket.display(),
                        cred.uid()
                    ),
                ),
                Err(err) => found(
                    false,
                    true,
                    format!("who serves {} cannot be told ({err})", socket.display()),
                ),
            }
        }
    }

    /// Bind a session as `eznote` on the daemon's socket, registering at a
    /// first meeting (the tray asks its person; this waits). A session
    /// already bound is kept. Each call that has none builds a new one, so
    /// "Ask again" after a refusal asks again.
    pub async fn connect(&self) -> Result<(), Failure> {
        let mut slot = self.client.lock().await;
        if slot.as_ref().is_some_and(|bound| {
            !bound.client.is_closed() && bound.client.sockets_opened() == bound.sockets
        }) {
            return Ok(());
        }
        // (A session whose connection ended is not kept: its client is
        // closed below, when it is replaced.)
        if let Some(old) = slot.take() {
            old.client.close().await;
        }
        let key = application_key(&self.keys)
            .map_err(|err| Failure::away(format!("eznote's key cannot be read: {err:#}")))?;
        let fingerprint = icanhaz_client::session::fingerprint(&key.public());
        let pin_file = self.keys.join(PIN_FILE);
        let pins = Pins {
            file: pin_file.clone(),
            home: self.home.clone(),
        };
        let session = Session::new(APPLICATION, key, pins).registering(REGISTER_REASON);
        let url = format!("unix:{}", self.socket().display());
        // Whatever holds the socket must first answer as a daemon does,
        // and soon: the session's own steps are bounded (`hello`, `prove`)
        // or wait on a person (`register`), but the upgrade under them is
        // not, and a socket that accepts and says nothing would hold the
        // window's start for ever. Asked on a connection of its own, with
        // nothing sent on it but the upgrade.
        let answers = async {
            MuxClient::lazy(&url)
                .map_err(|err| format!("{err:#}"))?
                .channel()
                .await
                .map_err(|err| format!("{err:#}"))
        };
        match tokio::time::timeout(ANSWER_DEADLINE, answers).await {
            Ok(Ok(_)) => {}
            Ok(Err(err)) => {
                return Err(Failure::away(format!(
                    "icanhaz stopped answering at this start ({err})"
                )))
            }
            Err(_) => {
                return Err(Failure::away(format!(
                "icanhaz stopped answering at this start (what holds {} accepted and said nothing \
                     for {ANSWER_DEADLINE:?})",
                self.socket().display()
            )))
            }
        }
        let client = MuxClient::authenticated(&url, session)
            .map_err(|err| Failure::away(format!("{err:#}")))?;
        // Bound: a session that is known proves itself in moments; one
        // that registers waits on the tray's person, and no longer than
        // a question may.
        match tokio::time::timeout(self.consent_wait, client.establish()).await {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                client.close().await;
                return Err(session_failure(&err, &fingerprint, &pin_file));
            }
            Err(_) => {
                client.close().await;
                return Err(Failure::unanswered("registering eznote", self.consent_wait));
            }
        }
        let sockets = client.sockets_opened();
        *slot = Some(Bound { client, sockets });
        Ok(())
    }

    /// The bound session, while its connection is the one it was proved
    /// on. A connection that ended is **away for good** for this window:
    /// the daemon forgot every handle the window held (the files' root,
    /// its watch) with the socket, and a client that quietly proved a new
    /// one would have every later call fail while the host read as fine.
    /// Only [`Link::connect`], which a window calls when it starts again,
    /// binds anew.
    async fn bound(&self) -> Result<Bound, Failure> {
        let bound = self
            .client
            .lock()
            .await
            .clone()
            .ok_or_else(|| Failure::away("not connected to icanhaz"))?;
        self.still(&bound).await?;
        Ok(bound)
    }

    /// Whether `bound`'s connection is still the one its session was
    /// proved on; if not, the client is closed (nothing dials again) and
    /// the answer is "away". Asked before a call and after it: the call
    /// itself is what makes the client dial again.
    async fn still(&self, bound: &Bound) -> Result<(), Failure> {
        if bound.client.is_closed() || bound.client.sockets_opened() != bound.sockets {
            bound.client.close().await;
            return Err(Failure::away(format!("eznote says {ENDED}")));
        }
        Ok(())
    }

    async fn client(&self) -> Result<(Client, Bound), Failure> {
        let bound = self.bound().await?;
        Ok((Client::from(bound.client.clone()), bound))
    }

    /// A terminal's or the model's grant (`terminal`, `model`): the one
    /// eznote holds for the editor, else one asked of the person at the
    /// tray, in this side's words. The files' grant is [`Link::files`]'s
    /// alone: the folder it is over is never the caller's to say.
    pub async fn grant(&self, kind: &str) -> Result<String, Failure> {
        if !matches!(kind, "terminal" | "model") {
            return Err(Failure::refused(format!(
                "eznote asks icanhaz for no `{kind}` on its page's word"
            )));
        }
        let (client, bound) = self.client().await?;
        let answer = self
            .grant_on(&client, kind, &reason(kind, false), None)
            .await;
        // A grant asked on a socket the client dialled anew is not handed
        // to a window whose connection ended.
        self.still(&bound).await?;
        answer
    }

    /// The notes of a window through the daemon: the grant over `vault`,
    /// a folder of this machine, if the daemon serves it. With `tree`,
    /// the daemon's whole tree instead (a person chose its files in place
    /// of the notes). `read_only`: to read and follow, not to write.
    ///
    /// Everything that decides which directory is granted happens here:
    /// the daemon's root is learned by a read-only glance (remembered in
    /// [`ROOT_FILE`]; `fresh` looks again), the folder is placed under it
    /// by resolving both on this machine's disk, and what the daemon then
    /// says the grant is rooted at must be the folder itself. A daemon
    /// rooted elsewhere **lacks** the notes.
    pub async fn files(
        &self,
        vault: &Path,
        read_only: bool,
        tree: bool,
        fresh: bool,
    ) -> Result<Files, Failure> {
        let (client, bound) = self.client().await?;
        let answer = self.files_on(&client, vault, read_only, tree, fresh).await;
        self.still(&bound).await?;
        answer
    }

    async fn files_on(
        &self,
        client: &Client,
        vault: &Path,
        read_only: bool,
        tree: bool,
        fresh: bool,
    ) -> Result<Files, Failure> {
        let kind = if read_only { "files-read" } else { "files" };
        if tree {
            let token = self
                .grant_on(client, kind, &reason(kind, true), Some("/"))
                .await?;
            let root = self.root_of(client, &token).await?;
            return Ok(Files {
                token,
                served: root.clone(),
                root,
            });
        }

        // Where the daemon keeps its files. It says so only through a
        // files' grant, so learning it costs one question, once.
        //
        // What is remembered is trusted only while it serves the notes
        // (and is then confirmed by the files' own check below). A
        // remembered root that does not hold the notes' folder says
        // nothing about the daemon running now: a person told "start it
        // with its root above that folder" does so, and the daemon is
        // asked again at every start until it serves them (final pass 1:
        // it was never asked again, and the window stayed on "lacking").
        let memory = self.keys.join(ROOT_FILE);
        let remembered = (!fresh)
            .then(|| std::fs::read_to_string(&memory).ok())
            .flatten()
            .filter(|root| !root.is_empty())
            .filter(|root| within(Path::new(root), vault).is_some());
        let served = match remembered {
            Some(root) => root,
            None => {
                // Through the glance eznote still holds, if it does (no
                // question at the tray), else a new one.
                let held = self.held_look(client).await?;
                let (look, root) = match held {
                    Some(look) => match self.root_of(client, &look).await {
                        Ok(root) => (look, root),
                        // The held one is no good any more: ask anew.
                        Err(_) => {
                            let look = self.grant_on(client, "look", LOOK_REASON, None).await?;
                            let root = self.root_of(client, &look).await;
                            (look, root?)
                        }
                    },
                    None => {
                        let look = self.grant_on(client, "look", LOOK_REASON, None).await?;
                        let root = self.root_of(client, &look).await;
                        if root.is_err() {
                            let _ = self.release_on(client, &look).await;
                        }
                        (look, root?)
                    }
                };
                // (The directory is there: the key was written to it.)
                let _ = std::fs::write(&memory, &root);
                // A daemon that serves the notes: the glance has done its
                // work and is given back. One that does not: it is kept
                // (read-only, on this side only, never the page's), so
                // the next start can ask the daemon where it is rooted
                // now without asking its person again.
                if within(Path::new(&root), vault).is_some() {
                    let _ = self.release_on(client, &look).await;
                }
                root
            }
        };
        let folder = vault.display();
        let Some(relative) = within(Path::new(&served), vault) else {
            return Err(Failure::lacking(format!(
                "icanhaz on this computer serves {served}, not your notes in {folder}: start it \
                 with its root at or above that folder"
            ))
            .serving(&served));
        };
        let token = self
            .grant_on(
                client,
                kind,
                &reason(kind, false),
                Some(&format!("/{relative}")),
            )
            .await
            .map_err(|failure| failure.serving(&served))?;
        // The grant is over the folder asked for: what the daemon says it
        // is rooted at must be the notes' folder itself. A root that
        // moved since it was remembered is found here, before a note is
        // read, and looked at anew at the next start.
        let root = self.root_of(client, &token).await?;
        if within(Path::new(&root), vault).as_deref() != Some("") {
            let _ = std::fs::remove_file(&memory);
            let _ = self.release_on(client, &token).await;
            return Err(Failure::lacking(format!(
                "icanhaz on this computer serves {root} there, not your notes in {folder}"
            )));
        }
        Ok(Files {
            token,
            root,
            served,
        })
    }

    /// The read-only glance at the daemon's root eznote still holds, if
    /// any: a files' grant over `/` with the right to read and no other
    /// (the daemon's whole tree to write is another grant, a person's
    /// explicit choice, and is not taken for a glance).
    async fn held_look(&self, client: &Client) -> Result<Option<String>, Failure> {
        let held = Client::call(
            icanhaz_client::CONTROL_DEADLINE,
            applications::held(client, ()),
        )
        .await
        .map_err(|err| Failure::away(format!("{err}")))?
        .map_err(|denied| denied_failure("look", &denied))?;
        Ok(held
            .grants
            .into_iter()
            .find(|grant| {
                grant.subject.as_deref() == Some(SUBJECT)
                    && matches!(&grant.kind, CapabilityKind::Filesystem(files)
                    if files.roots.first().is_some_and(|root| {
                        root.path.trim_matches('/').is_empty() && root.rights == FsRights::READ
                    }))
            })
            .map(|grant| grant.token))
    }

    /// The directory a files' grant is rooted at, as the daemon says it
    /// (as a person writes a folder: no slash at its end).
    async fn root_of(&self, client: &Client, grant: &str) -> Result<String, Failure> {
        let asked = icanhaz_client::files_root(client, grant);
        let root = tokio::time::timeout(icanhaz_client::CONTROL_DEADLINE, asked)
            .await
            .map_err(|_| Failure::away("icanhaz is not answering (where its files are)"))?
            .map_err(|err| Failure::away(format!("icanhaz is not answering ({err:#})")))?
            .map_err(|why| {
                Failure::refused(format!("icanhaz refused the files for eznote: {why}"))
            })?;
        let trimmed = root.trim_end_matches('/');
        Ok(if trimmed.is_empty() { "/" } else { trimmed }.to_string())
    }

    /// A grant of `kind` over `path` in the words `reason`, whatever the
    /// kind: what the tests of the session and of what is held ask with.
    #[cfg(test)]
    async fn ask(&self, kind: &str, reason: &str, path: Option<&str>) -> Result<String, Failure> {
        let (client, bound) = self.client().await?;
        let answer = self.grant_on(&client, kind, reason, path).await;
        self.still(&bound).await?;
        answer
    }

    /// The grant of `kind` eznote holds for the editor, else one asked of
    /// the person at the tray (`files`, `files-read` for a window that
    /// only reads, `terminal`, `model`, `look`). `path` (files): the
    /// directory under the daemon's root. `look` is never taken from what
    /// is held: it is a read-only glance the caller gives back.
    async fn grant_on(
        &self,
        client: &Client,
        kind: &str,
        reason: &str,
        path: Option<&str>,
    ) -> Result<String, Failure> {
        let path = path.unwrap_or("/");
        let want = match kind {
            // What the editor uses of the files: it reads, writes, makes,
            // deletes and renames, and follows outside changes.
            "files" => CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: path.to_string(),
                    rights: FsRights::READ
                        | FsRights::WRITE
                        | FsRights::CREATE
                        | FsRights::DELETE
                        | FsRights::WATCH,
                }],
            }),
            // A window that only shows its notes (`--read-only`): to read
            // them and follow outside changes, no more. (A writable
            // window's grant over the folder, when one is held, serves.)
            "files-read" => CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: path.to_string(),
                    rights: FsRights::READ | FsRights::WATCH,
                }],
            }),
            "look" => CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ,
                }],
            }),
            // The host's own shell, as eznote's own PTY is: a terminal
            // block is "a shell as you".
            "terminal" => CapabilityKind::Terminal(TerminalRequest {
                shell: None,
                jailed: false,
            }),
            // Any model the daemon has configured; a budget is the
            // person's to set at the tray (narrow).
            "model" => CapabilityKind::Inference(InferenceRequest { models: Vec::new() }),
            other => {
                return Err(Failure::lacking(format!(
                    "eznote asks icanhaz for no `{other}`"
                )))
            }
        };

        // What is held already is used: an application's grants last
        // until revoked, so the tray asks once, not at every start.
        if kind != "look" {
            let held = Client::call(
                icanhaz_client::CONTROL_DEADLINE,
                applications::held(client, ()),
            )
            .await
            .map_err(|err| Failure::away(format!("{err}")))?
            .map_err(|denied| denied_failure(kind, &denied))?;
            let found = held.grants.into_iter().find(|grant| {
                grant.subject.as_deref() == Some(SUBJECT) && covers(&grant.kind, &want)
            });
            if let Some(grant) = found {
                return Ok(grant.token);
            }
        }

        let scope = Scope {
            when: "true".to_string(),
            allow: "true".to_string(),
        };
        let asked = applications::request_for(client, (), SUBJECT, &want, &scope, reason);
        match Client::call(self.consent_wait, asked).await {
            Ok(Ok(grant)) => Ok(grant.token),
            Ok(Err(denied)) => Err(denied_failure(kind, &denied)),
            Err(icanhaz_client::CallError::Deadline(_)) => {
                Err(Failure::unanswered(what(kind), self.consent_wait))
            }
            Err(err) => Err(Failure::away(format!("{err}"))),
        }
    }

    /// Give a grant back (the glance at the root).
    async fn release_on(&self, client: &Client, token: &str) -> Result<(), Failure> {
        Client::call(
            icanhaz_client::CONTROL_DEADLINE,
            applications::release(client, (), token),
        )
        .await
        .map_err(|err| Failure::away(format!("{err}")))?
        .map_err(|denied| denied_failure("look", &denied))?;
        Ok(())
    }

    /// A stream to the daemon for a call whose first bytes are `first`,
    /// refused unless they name an interface in [`CARRIED`].
    pub async fn open_stream(&self, first: &[u8]) -> Result<icanhaz_client::wire::Stream, Failure> {
        match instance_of(first) {
            Some(instance) if CARRIED.iter().any(|carried| instance.starts_with(carried)) => {}
            Some(instance) => {
                return Err(Failure::refused(format!(
                    "eznote carries no calls to `{instance}` for its page"
                )));
            }
            None => {
                return Err(Failure::refused(
                    "eznote carries only whole wRPC calls for its page",
                ))
            }
        }
        let bound = self.bound().await?;
        let opened = bound.client.open_stream().await;
        // Opening is what made the client dial again, if its socket had
        // died: a stream on a new socket is not this window's to use.
        self.still(&bound).await?;
        let mut stream =
            opened.map_err(|err| Failure::away(format!("icanhaz is not answering ({err:#})")))?;
        stream
            .tx
            .write_all(first)
            .await
            .map_err(|err| Failure::away(format!("icanhaz went away mid-call ({err})")))?;
        Ok(stream)
    }
}

fn what(kind: &str) -> &'static str {
    match kind {
        "files" | "files-read" => "the files",
        "look" => "a look at its files",
        "terminal" => "a terminal",
        _ => "a model",
    }
}

/// Whether a held grant of `held` is the grant `want` asks for: the same
/// kind, and for files the same directory with every right wanted (a
/// grant over another folder, or a read-only one, is not it).
fn covers(held: &CapabilityKind, want: &CapabilityKind) -> bool {
    match (held, want) {
        (CapabilityKind::Filesystem(held), CapabilityKind::Filesystem(want)) => {
            match (held.roots.first(), want.roots.first()) {
                (Some(held), Some(want)) => {
                    held.path.trim_matches('/') == want.path.trim_matches('/')
                        && held.rights.contains(want.rights)
                }
                _ => false,
            }
        }
        (CapabilityKind::Terminal(held), CapabilityKind::Terminal(want)) => {
            held.jailed == want.jailed
        }
        (CapabilityKind::Inference(_), CapabilityKind::Inference(_)) => true,
        _ => false,
    }
}

/// A broker's denial of a grant, in the words the page shows.
fn denied_failure(kind: &str, denied: &Denied) -> Failure {
    let what = what(kind);
    match denied {
        Denied::UserRejected => Failure::refused(format!("icanhaz refused {what} for eznote: it was declined at the tray")),
        Denied::Revoked => Failure::refused(format!(
            "icanhaz revoked {what} for eznote: change it under Grants in the tray, then ask again"
        )),
        // On a bound session this is the application gone from the daemon
        // (removed at the tray) since the session was proved.
        Denied::NotAuthorized => Failure::refused(format!(
            "icanhaz no longer knows eznote (it was removed at the tray): {what} cannot be asked for"
        )),
        Denied::NoProvider => Failure::lacking(format!("this icanhaz has nothing that gives {what}")),
        Denied::Unsupported(why) => Failure::lacking(format!("this icanhaz cannot give {what}: {why}")),
        Denied::Quota => Failure::refused(format!("icanhaz refused {what} for eznote: too many grants are held")),
        Denied::InvalidScope(why) | Denied::OutOfScope(why) => {
            Failure::refused(format!("icanhaz refused {what} for eznote: {why}"))
        }
    }
}

/// Why a session could not be bound, in the words the page shows. The
/// client's `Refused` is the daemon's answer (not a daemon that is gone),
/// and its three cases have different remedies, so each is told apart.
fn session_failure(err: &anyhow::Error, fingerprint: &str, pin_file: &Path) -> Failure {
    let refused = err
        .chain()
        .find_map(|e| e.downcast_ref::<icanhaz_client::Refused>());
    match refused {
        // Another daemon answers than the one eznote first met here: not
        // adopted, and not a refusal by anyone. Said, never used.
        Some(refused) if refused.answered.is_some() => Failure::away(format!(
            "icanhaz was found and not used: it is not the daemon eznote first met here ({}). If it \
             was replaced on purpose, delete {} and start eznote again",
            refused.message,
            pin_file.display()
        )),
        Some(refused) if refused.message.contains("the human at the daemon refused") => {
            Failure::refused("icanhaz refused eznote: registering it was declined at the tray")
        }
        // The name is taken under another key (or given to the daemon at
        // its start): asking again cannot help, removing the other can.
        Some(refused) if refused.message.contains("not-authorized") => Failure::refused(format!(
            "this icanhaz already knows an application named eznote under another key than this \
             one ({fingerprint}). If that one is not yours, remove it under Hosts in the tray, then \
             ask again"
        )),
        Some(refused) => Failure::refused(format!("icanhaz refused eznote: {}", refused.message)),
        None => Failure::away(format!("icanhaz stopped answering at this start ({err:#})")),
    }
}

/// The interface a wRPC call is on, read from its first bytes as the
/// daemon reads them: a version byte, then the instance as a
/// length-prefixed string (the function follows).
pub fn instance_of(first: &[u8]) -> Option<&str> {
    let (&version, rest) = first.split_first()?;
    if version != 0 {
        return None;
    }
    // A LEB128 length: instance names are short, two bytes cover them.
    let (length, rest) = match rest {
        [low, rest @ ..] if low & 0x80 == 0 => (usize::from(*low), rest),
        [low, high, rest @ ..] if high & 0x80 == 0 => {
            (usize::from(low & 0x7f) | (usize::from(*high) << 7), rest)
        }
        _ => return None,
    };
    std::str::from_utf8(rest.get(..length)?).ok()
}

/// Where `folder` is under `root`, both directories of this machine: a
/// relative path (empty when they are the same directory), or `None`
/// when `folder` is not inside `root` or either cannot be resolved.
/// Compared after resolving links on both, as the kernel would follow
/// them: a root spelled through a link serves the folder all the same.
pub fn within(root: &Path, folder: &Path) -> Option<String> {
    let root = std::fs::canonicalize(root).ok()?;
    let folder = std::fs::canonicalize(folder).ok()?;
    let relative = folder.strip_prefix(&root).ok()?;
    relative
        .to_str()
        .map(|path| path.replace(std::path::MAIN_SEPARATOR, "/"))
}

// ==============================================================================
// The pipe: streams the page opened, by id
// ==============================================================================

/// A stream's write half as the table holds it: shared with the command
/// that is writing on it, one write at a time.
type WriteHalf = std::sync::Arc<tokio::sync::Mutex<icanhaz_client::wire::StreamTx>>;

/// The write halves of the streams a page has open, each with the label
/// of the webview that opened it: they go with that page.
#[derive(Default)]
struct Streams {
    next: AtomicU32,
    open: Mutex<HashMap<u32, (String, WriteHalf)>>,
}

impl Streams {
    fn table(&self) -> std::sync::MutexGuard<'_, HashMap<u32, (String, WriteHalf)>> {
        // A plain table: a panic while holding it leaves nothing half done.
        self.open.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn insert(&self, webview: &str, tx: icanhaz_client::wire::StreamTx) -> u32 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let half = std::sync::Arc::new(tokio::sync::Mutex::new(tx));
        self.table().insert(id, (webview.to_string(), half));
        id
    }

    /// The stream `id`, for the webview that opened it and no other: a
    /// stream is its window's (another window's terminal is not written
    /// to by guessing its number).
    fn get(&self, id: u32, webview: &str) -> Option<WriteHalf> {
        self.table()
            .get(&id)
            .filter(|(owner, _)| owner == webview)
            .map(|(_, tx)| std::sync::Arc::clone(tx))
    }

    fn remove(&self, id: u32, webview: &str) {
        let mut table = self.table();
        if table.get(&id).is_some_and(|(owner, _)| owner == webview) {
            table.remove(&id);
        }
    }

    /// A page went (a reload, its window closed): its streams with it.
    /// Dropping a write half ends its direction; the read half's task ends
    /// when its channel has nobody left to hear it.
    fn remove_webview(&self, webview: &str) {
        self.table().retain(|_, (owner, _)| owner != webview);
    }
}

/// How a stream ended, told to the page once.
#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase", tag = "how", content = "why")]
enum Ended {
    /// The daemon finished its direction.
    End,
    /// The stream was reset, or the daemon went away.
    Error(String),
}

// ==============================================================================
// The plugin
// ==============================================================================

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::webview::PageLoadEvent;
use tauri::{Manager, Runtime, State, Webview};

use crate::windows::{On, Windows};

/// How long `ready` waits for the window's page to have loaded.
const LOAD_PATIENCE: Duration = Duration::from_secs(10);

/// A window refused what the host it is not on gives.
fn other_host(why: String) -> Failure {
    Failure::refused(format!("eznote: {why}"))
}

/// Wait until this window's page has loaded: before then it has no host
/// to choose (the page before it may still be running a script).
#[tauri::command]
async fn ready<R: Runtime>(webview: Webview<R>, windows: State<'_, Windows>) -> Result<bool, ()> {
    Ok(windows.loaded(webview.label(), LOAD_PATIENCE).await)
}

/// The page stays on this computer: from here to its next load the window
/// is refused everything of the daemon, and may open this computer's
/// shell (`src/terminal.rs`).
#[tauri::command]
fn decline<R: Runtime>(webview: Webview<R>, windows: State<'_, Windows>) -> Result<(), Failure> {
    windows
        .settle(webview.label(), On::Platform)
        .map_err(|held| {
            other_host(format!(
                "this window cannot be put on this computer now ({held:?})"
            ))
        })
}

#[tauri::command]
async fn probe<R: Runtime>(
    webview: Webview<R>,
    windows: State<'_, Windows>,
    link: State<'_, Link>,
) -> Result<Probe, Failure> {
    windows
        .may_reach_daemon(webview.label())
        .map_err(other_host)?;
    Ok(link.probe().await)
}

#[tauri::command]
async fn connect<R: Runtime>(
    webview: Webview<R>,
    windows: State<'_, Windows>,
    link: State<'_, Link>,
) -> Result<(), Failure> {
    windows
        .may_reach_daemon(webview.label())
        .map_err(other_host)?;
    link.connect().await
}

/// The window's notes through the daemon ([`Link::files`]): the folder
/// and whether it is only read are the launch's, not the page's. Asked
/// once a page load, while the window has not chosen; given, the window
/// is on the daemon.
#[tauri::command]
async fn files<R: Runtime>(
    webview: Webview<R>,
    windows: State<'_, Windows>,
    link: State<'_, Link>,
    tree: bool,
    fresh: bool,
) -> Result<Files, Failure> {
    let label = webview.label();
    windows.may_ask_notes(label).map_err(other_host)?;
    let launch = windows
        .launch_of(label)
        .ok_or_else(|| other_host("this window was opened on no notes".to_string()))?;
    let given = link
        .files(&launch.vault, launch.read_only, tree, fresh)
        .await?;
    // (Refused if the page said "this computer" while the tray was asked.)
    windows
        .settle(label, On::Daemon)
        .map_err(|held| other_host(format!("this window chose otherwise meanwhile ({held:?})")))?;
    Ok(given)
}

#[tauri::command]
async fn grant<R: Runtime>(
    webview: Webview<R>,
    windows: State<'_, Windows>,
    link: State<'_, Link>,
    kind: String,
) -> Result<String, Failure> {
    let label = webview.label();
    windows.may_use_daemon(label).map_err(other_host)?;
    // A shell writes: a window that only shows its notes has none.
    if kind == "terminal"
        && windows
            .launch_of(label)
            .is_none_or(|launch| launch.read_only)
    {
        return Err(Failure::refused(
            "eznote: a read-only window opens no terminal",
        ));
    }
    link.grant(&kind).await
}

/// Open a stream whose first bytes are `first`; with `end`, those are the
/// whole call (one command, not three, for the many small calls a file
/// read is). `bytes` hears what the daemon sends, `ended` how it ended.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn open<R: Runtime>(
    webview: Webview<R>,
    windows: State<'_, Windows>,
    link: State<'_, Link>,
    streams: State<'_, Streams>,
    first: Vec<u8>,
    end: bool,
    bytes: Channel<InvokeResponseBody>,
    ended: Channel<Ended>,
) -> Result<u32, Failure> {
    windows
        .may_use_daemon(webview.label())
        .map_err(other_host)?;
    // TODO: `first` and `write`'s `data` arrive as JSON arrays of numbers;
    // a raw request body would spare large saves the encoding.
    let stream = link.open_stream(&first).await?;
    let icanhaz_client::wire::Stream { mut tx, mut rx, .. } = stream;
    let id = if end {
        let _ = tx.shutdown().await;
        drop(tx);
        // Nothing more is written: the id only names the stream to close.
        streams.next.fetch_add(1, Ordering::Relaxed)
    } else {
        streams.insert(webview.label(), tx)
    };
    // The daemon's bytes to the page, in order, until it is done.
    tauri::async_runtime::spawn(async move {
        let mut buffer = vec![0u8; 64 * 1024];
        let how = loop {
            match rx.read(&mut buffer).await {
                Ok(0) => break Ended::End,
                Ok(n) => {
                    if bytes
                        .send(InvokeResponseBody::Raw(buffer[..n].to_vec()))
                        .is_err()
                    {
                        // The page is gone: dropping `rx` resets the call.
                        return;
                    }
                }
                Err(err) => break Ended::Error(err.to_string()),
            }
        };
        let _ = ended.send(how);
    });
    Ok(id)
}

#[tauri::command]
async fn write<R: Runtime>(
    webview: Webview<R>,
    windows: State<'_, Windows>,
    streams: State<'_, Streams>,
    id: u32,
    data: Vec<u8>,
) -> Result<(), Failure> {
    windows
        .may_use_daemon(webview.label())
        .map_err(other_host)?;
    let tx = streams
        .get(id, webview.label())
        .ok_or_else(|| Failure::away("that stream is closed"))?;
    let mut tx = tx.lock().await;
    tx.write_all(&data)
        .await
        .map_err(|err| Failure::away(format!("icanhaz went away mid-call ({err})")))
}

#[tauri::command]
async fn end<R: Runtime>(
    webview: Webview<R>,
    streams: State<'_, Streams>,
    id: u32,
) -> Result<(), ()> {
    if let Some(tx) = streams.get(id, webview.label()) {
        let _ = tx.lock().await.shutdown().await;
    }
    streams.remove(id, webview.label());
    Ok(())
}

#[tauri::command]
fn close<R: Runtime>(webview: Webview<R>, streams: State<'_, Streams>, id: u32) {
    streams.remove(id, webview.label());
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("icanhaz")
        .invoke_handler(tauri::generate_handler![
            ready, decline, probe, connect, files, grant, open, write, end, close
        ])
        .setup(|app, _api| {
            // eznote's key and pin beside its other data; the daemon by
            // the one rule every icanhaz program shares.
            let keys = app
                .path()
                .app_data_dir()
                .map(|dir| dir.join("icanhaz"))
                .unwrap_or_else(|_| PathBuf::from(".eznote-icanhaz"));
            app.manage(Link::new(icanhaz_client::home::home(), keys));
            app.manage(Streams::default());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // A page going takes its streams and its host with it; the
            // next one has a host to choose once it has loaded (by then
            // the last page's scripts have stopped).
            let windows = webview.state::<Windows>();
            match payload.event() {
                PageLoadEvent::Started => {
                    webview.state::<Streams>().remove_webview(webview.label());
                    windows.page_started(webview.label());
                }
                PageLoadEvent::Finished => windows.page_finished(webview.label()),
            }
        })
        .build()
}

#[cfg(test)]
mod tests;
