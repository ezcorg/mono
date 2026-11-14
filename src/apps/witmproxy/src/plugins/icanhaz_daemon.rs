// SPDX-License-Identifier: AGPL-3.0-only
//! The icanhaz daemon witmproxy owns, in the modes that own one.
//!
//! `--plugins-icanhaz` says where the daemon is:
//!
//! - `off` (the default): nowhere; plugins get what they propose.
//! - `embedded`: in this process, on witmproxy's runtime, reached over the
//!   in-memory transport (the `embedded` build feature links the daemon).
//! - `child`: an `icanhazd` this process starts, waits for, connects to over
//!   a Unix domain socket in the daemon's data directory, and stops on
//!   shutdown. The child exits by itself when its stdin closes, so a
//!   witmproxy that crashed does not leave it behind.
//! - `ws://host:port`: somebody else's (the tray app), on loopback; nothing
//!   to start or stop.
//!
//! **Who is who.** witmproxy has a key pair of its own
//! ([`crate::plugins::icanhaz::application_key`]). A child is started
//! knowing it (`ICANHAZ_APPLICATION=witmproxy=<public key>`), so the name
//! `witmproxy` is never registrable at the child over the wire, and every
//! socket witmproxy opens to it proves the key (`applications.hello` and
//! `prove`) against the identity the child printed on its ready line,
//! before anything else goes out on it ([`icanhaz_client::Session`]).
//!
//! An owned daemon serves no browser pages, no WebTransport and no iroh
//! peers, and a child serves no TCP port unless the operator names one
//! (`--plugins-icanhaz-bind`, for the command line): its socket is `0600` in
//! a `0700` directory, so another account on the machine cannot open it.
//! Its consent is the operator's choice (`--plugins-icanhaz-consent`);
//! deciding by itself (`auto`) approves only what witmproxy asks for its own
//! plugins and refuses every native kind and every registration.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context as _, Result};
use tokio::io::{AsyncBufReadExt as _, BufReader};
use tracing::{debug, info, warn};

/// How long an owned daemon may take to say it is serving.
pub const START_DEADLINE: Duration = Duration::from_secs(30);

/// How long a child gets to exit once its stdin closed, before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(5);

/// The application name witmproxy is at every daemon: over the in-memory
/// transport (embedded), configured at a child, registered at a tray.
pub const APPLICATION: &str = "witmproxy";

/// The file an embedded daemon locks in its data directory.
pub const EMBEDDED_LOCK: &str = "embedded.lock";

/// The Unix domain socket a child serves, in its data directory.
pub const CHILD_SOCKET: &str = "icanhazd.sock";

/// The longest socket path every Unix accepts (`sun_path` is 108 bytes on
/// Linux, 104 on macOS and the BSDs, with the terminating NUL).
const MAX_SOCKET_PATH: usize = 103;

/// Where the daemon is (`--plugins-icanhaz`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Mode {
    /// No daemon: plugins get what they propose, settings stay in
    /// witmproxy's database.
    Off,
    /// A daemon in this process, over the in-memory transport.
    Embedded,
    /// An `icanhazd` this process starts, connects to and stops.
    Child,
    /// A daemon somebody else runs, at this `ws://` URL (or `unix:` socket).
    Remote(String),
    /// A daemon on another machine, at this iroh locator
    /// (`iroh:<node id>[?addr=<ip:port>&…]`; the `remote` build feature).
    Iroh(String),
}

impl Mode {
    /// Read `--plugins-icanhaz`. A bare URL (the flag's only form before
    /// the modes) is still a URL.
    pub fn parse(value: Option<&str>) -> Result<Self> {
        match value.map(str::trim) {
            None | Some("") | Some("off") => Ok(Mode::Off),
            Some("embedded") => Ok(Mode::Embedded),
            Some("child") => Ok(Mode::Child),
            Some(url) if url.starts_with("ws://") || url.starts_with("unix:") => {
                Ok(Mode::Remote(url.to_string()))
            }
            Some(locator) if locator.starts_with("iroh:") => Ok(Mode::Iroh(locator.to_string())),
            Some(other) => anyhow::bail!(
                "--plugins-icanhaz `{other}`: expected off, embedded, child, a ws:// url, a \
                 unix: socket path or an iroh: locator"
            ),
        }
    }
}

/// How an owned daemon decides (`--plugins-icanhaz-consent`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsentMode {
    /// Approve what witmproxy proposes for its plugins; refuse the rest.
    Auto,
    /// Ask a human on a loopback approval page.
    Surface,
    /// Refuse everything.
    Deny,
    /// Approve every question, as a human at the tray who says yes to all
    /// (tests: `auto` refuses the kinds the daemon serves, `inference` and
    /// a component grant, by design, and the operator's `configuration`).
    #[cfg(test)]
    Yes,
}

impl ConsentMode {
    /// Read `--plugins-icanhaz-consent`; unset is `auto`.
    pub fn parse(value: Option<&str>) -> Result<Self> {
        match value.map(str::trim) {
            None | Some("") | Some("auto") => Ok(ConsentMode::Auto),
            Some("surface") => Ok(ConsentMode::Surface),
            Some("deny") => Ok(ConsentMode::Deny),
            #[cfg(test)]
            Some("test-yes") => Ok(ConsentMode::Yes),
            Some(other) => {
                anyhow::bail!("--plugins-icanhaz-consent `{other}`: expected auto, surface or deny")
            }
        }
    }

    /// The value `icanhazd` reads from `ICANHAZ_CONSENT`.
    fn icanhazd(self) -> &'static str {
        match self {
            ConsentMode::Auto => "auto-for:witmproxy",
            ConsentMode::Surface => "surface",
            ConsentMode::Deny => "deny",
            #[cfg(test)]
            ConsentMode::Yes => "auto",
        }
    }
}

/// A free loopback port: where a child daemon's TCP listener goes when one
/// is asked for (`--plugins-icanhaz-bind`), and where it listens without one
/// on a platform with no Unix sockets.
pub const ANY_LOOPBACK_PORT: SocketAddr =
    SocketAddr::new(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST), 0);

/// Where an owned daemon's WebSocket listens (`--plugins-icanhaz-bind`):
/// `None` for no listener, `default` when unset. Loopback only: the
/// daemon's surface is not for the network.
pub fn parse_bind(value: Option<&str>, default: Option<SocketAddr>) -> Result<Option<SocketAddr>> {
    match value.map(str::trim) {
        Some("none") => Ok(None),
        None | Some("") => Ok(default),
        Some(addr) => {
            let addr: SocketAddr = addr
                .parse()
                .with_context(|| format!("parse --plugins-icanhaz-bind `{addr}`"))?;
            anyhow::ensure!(
                addr.ip().is_loopback(),
                "--plugins-icanhaz-bind {addr}: an owned daemon listens on loopback only"
            );
            Ok(Some(addr))
        }
    }
}

/// What a daemon said when it was ready.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ready {
    /// Its TCP WebSocket, if it serves one.
    pub ws: Option<String>,
    /// Its Unix domain socket, if it serves one.
    pub unix: Option<PathBuf>,
    /// Its broker identity: what witmproxy pins for a child, read from the
    /// pipe of the process it started (no other process can write there).
    pub identity: ezcap::PublicKey,
}

/// Read an `ICANHAZ_READY [unix:<path>] [ws://127.0.0.1:<port>] identity=<key>`
/// line (`none` in place of both endpoints when neither is served).
pub fn parse_ready(line: &str) -> Option<Ready> {
    let rest = line.strip_prefix("ICANHAZ_READY ")?;
    let (endpoints, identity) = rest.rsplit_once(" identity=")?;
    let identity = identity.trim().parse().ok()?;
    let mut endpoints = endpoints.trim();
    let mut ws = None;
    let mut unix = None;
    if endpoints != "none" {
        // A `ws://` URL has no spaces and comes last; what is before it is
        // the Unix socket's path, which may have spaces.
        match endpoints.rsplit_once(' ') {
            Some((before, last)) if last.starts_with("ws://") => {
                ws = Some(last.to_string());
                endpoints = before.trim();
            }
            None if endpoints.starts_with("ws://") => {
                ws = Some(endpoints.to_string());
                endpoints = "";
            }
            _ => {}
        }
        if !endpoints.is_empty() {
            unix = Some(PathBuf::from(endpoints.strip_prefix("unix:")?));
        }
    }
    Some(Ready { ws, unix, identity })
}

// ==============================================================================
// Child mode
// ==============================================================================

/// An `icanhazd` this process started.
pub struct ChildDaemon {
    /// Held open for the child's life: closing it is how the child is told
    /// to exit (`ICANHAZ_EXIT_WITH_PARENT`).
    stdin: Option<tokio::process::ChildStdin>,
    ready: Ready,
    pid: Option<u32>,
    /// The client for this child, closed by the watcher when the child
    /// exits: its port is free then, and whoever binds it next is not the
    /// daemon witmproxy started.
    client: icanhaz_client::MuxClient,
    /// Tells the watcher to kill the child.
    kill: Option<tokio::sync::oneshot::Sender<()>>,
    /// Set by `stop`, so the watcher reports an expected exit quietly.
    stopping: Arc<AtomicBool>,
    /// The watcher: owns the child, waits for it to exit.
    watcher: Option<tokio::task::JoinHandle<()>>,
}

/// The `icanhazd` to start: the configured one, else the one installed
/// beside this binary, else whichever `PATH` finds.
pub fn daemon_binary(configured: Option<&Path>) -> PathBuf {
    if let Some(bin) = configured {
        return bin.to_path_buf();
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("icanhazd")));
    match beside {
        Some(path) if path.is_file() => path,
        _ => PathBuf::from("icanhazd"),
    }
}

/// The variables of witmproxy's own environment the child gets; everything
/// else (`AUTH_JWT_SECRET`, `DB_PASSWORD`, `WITM_TOKEN`, ...) stays here.
/// The daemon passes its environment on to the processes and terminals its
/// capabilities spawn, so what is not on this list never reaches them
/// either. What the supervisor sets itself is added after.
fn allowed_in_child(name: &str) -> bool {
    const EXACT: &[&str] = &[
        "PATH",
        "HOME",
        "LANG",
        "TMPDIR",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
        "https_proxy",
        "http_proxy",
        "no_proxy",
        "ICANHAZ_ECHO",
        "ICANHAZ_DB_KEY",
        "ICANHAZ_CAPABILITIES_DIR",
        "RUST_LOG",
    ];
    if EXACT.contains(&name) || name.starts_with("LC_") {
        return true;
    }
    // An inference provider's settings: `ICANHAZ_<PROVIDER>_API_KEY`, ...
    is_provider_setting(name)
}

/// Whether `name` is an inference provider's setting
/// (`ICANHAZ_<PROVIDER>_API_KEY`, `_BASE_URL`, `_MODELS`).
fn is_provider_setting(name: &str) -> bool {
    name.starts_with("ICANHAZ_")
        && ["_API_KEY", "_BASE_URL", "_MODELS"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

/// What a child inherits of this process's environment (then filtered by
/// [`child_environment`]). In witmproxy's own tests, never the provider
/// settings of the shell they run in (where a real key may be exported):
/// a test names any provider it wants in the child's `extra` environment,
/// and only `ICANHAZ_REAL_MODEL_TESTS=1` lets the shell's through.
fn inherited() -> Vec<(OsString, OsString)> {
    let vars = std::env::vars_os();
    #[cfg(test)]
    let vars = {
        let real = std::env::var("ICANHAZ_REAL_MODEL_TESTS").as_deref() == Ok("1");
        vars.filter(move |(name, _)| real || !name.to_str().is_some_and(is_provider_setting))
    };
    vars.collect()
}

/// The child's environment, from the parent's.
fn child_environment(
    parent: impl IntoIterator<Item = (OsString, OsString)>,
) -> Vec<(OsString, OsString)> {
    parent
        .into_iter()
        .filter(|(name, _)| name.to_str().is_some_and(allowed_in_child))
        .collect()
}

/// The last lines the child wrote to stderr, for the error when it fails to
/// start.
const STDERR_TAIL: usize = 20;

/// The Unix domain socket a child with its data in `dir` serves, checked to
/// fit in a socket address.
pub fn child_socket(dir: &Path) -> Result<PathBuf> {
    let path = dir.join(CHILD_SOCKET);
    anyhow::ensure!(
        path.as_os_str().len() <= MAX_SOCKET_PATH,
        "the icanhaz daemon's socket path {} is longer than a Unix socket address allows \
         ({MAX_SOCKET_PATH} bytes): name a shorter --plugins-icanhaz-dir",
        path.display()
    );
    Ok(path)
}

impl ChildDaemon {
    /// Start `bin` with its data in `dir` and wait (at most
    /// [`START_DEADLINE`]) for it to say where it is. It serves a Unix domain
    /// socket in `dir` (on Unix), and a TCP port only on `tcp`. With `owner`,
    /// it is told witmproxy's public key at start, and the client proves that
    /// key on every socket against the identity on the ready line.
    pub async fn start(
        bin: &Path,
        dir: &Path,
        tcp: Option<SocketAddr>,
        consent: ConsentMode,
        owner: Option<&ezcap::Keypair>,
    ) -> Result<Self> {
        Self::start_with(bin, dir, tcp, consent, owner, &[]).await
    }

    /// [`ChildDaemon::start`], with `extra` set in the child's environment
    /// after everything else (tests: a `HOME`, an `ICANHAZ_DB_KEY`).
    pub(crate) async fn start_with(
        bin: &Path,
        dir: &Path,
        tcp: Option<SocketAddr>,
        consent: ConsentMode,
        owner: Option<&ezcap::Keypair>,
        extra: &[(&str, OsString)],
    ) -> Result<Self> {
        Self::start_serving(bin, dir, tcp, consent, owner, extra, None).await
    }

    /// [`ChildDaemon::start_with`], its client answering the daemon's
    /// forwarded calls with `serving`'s server and declaring its declaration
    /// on every socket it opens ([`icanhaz_client::MuxClient::serving`],
    /// [`icanhaz_client::MuxClient::declaring`]). Only with an `owner`: an
    /// anonymous socket is never sent a call.
    pub(crate) async fn start_serving(
        bin: &Path,
        dir: &Path,
        tcp: Option<SocketAddr>,
        consent: ConsentMode,
        owner: Option<&ezcap::Keypair>,
        extra: &[(&str, OsString)],
        serving: Option<(
            Arc<icanhaz_client::ProvidedServer>,
            icanhaz_client::applications::Declaration,
        )>,
    ) -> Result<Self> {
        // The directory is `0700` (made so if it was not): it holds the
        // store and the socket, and is what keeps other accounts from the
        // socket whatever its own mode.
        crate::util::fs_secure::create_dir_secure(dir)
            .with_context(|| format!("create the daemon's data directory {}", dir.display()))?;
        #[cfg(unix)]
        let unix = Some(child_socket(dir).context("place the daemon's socket")?);
        // No Unix sockets here: TCP on loopback, with the key check alone.
        #[cfg(not(unix))]
        let (unix, tcp): (Option<PathBuf>, _) = (None, tcp.or(Some(ANY_LOOPBACK_PORT)));
        let mut cmd = tokio::process::Command::new(bin);
        cmd.env_clear()
            .envs(child_environment(inherited()))
            .env("ICANHAZ_DATA_DIR", dir)
            .env(
                "ICANHAZ_WS_BIND",
                tcp.map_or_else(|| "none".to_string(), |a| a.to_string()),
            )
            .env("ICANHAZ_WT_BIND", "none")
            .env("ICANHAZ_IROH", "0")
            .env("ICANHAZ_BROWSERS", "0")
            .env("ICANHAZ_EXIT_WITH_PARENT", "1")
            // Its configuration holds witmproxy's plugins' settings; every
            // daemon serves it to the declaring application's session alone.
            .env("ICANHAZ_CONSENT", consent.icanhazd());
        if let Some(path) = &unix {
            cmd.env("ICANHAZ_WS_UNIX", path);
        }
        // The owner by its public key (not a secret: a process the daemon
        // spawns learns nothing by reading it): `witmproxy` is configured,
        // so no socket can register the name.
        if let Some(owner) = owner {
            cmd.env(
                "ICANHAZ_APPLICATION",
                format!("{APPLICATION}={}", owner.public()),
            );
        }
        for (name, value) in extra {
            cmd.env(name, value);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // The last resort: a child whose watcher is gone (a start that
            // failed half-way, a runtime shutting down) is killed.
            .kill_on_drop(true);
        // Its own process group: a Ctrl-C at the terminal reaches witmproxy,
        // whose shutdown then stops the child in order, rather than both at
        // once.
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = cmd
            .spawn()
            .with_context(|| format!("start the icanhaz daemon `{}`", bin.display()))?;
        let pid = child.id();
        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .context("take the daemon's stdout (it was piped)")?;
        let stderr = child
            .stderr
            .take()
            .context("take the daemon's stderr (it was piped)")?;
        // Its stderr goes to witmproxy's log; the last lines are kept for
        // the error should it not start.
        let tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
        tokio::spawn({
            let tail = Arc::clone(&tail);
            async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    info!(target: "icanhazd", "{line}");
                    let mut tail = tail.lock().unwrap_or_else(|e| e.into_inner());
                    if tail.len() == STDERR_TAIL {
                        tail.pop_front();
                    }
                    tail.push_back(line);
                }
            }
        });
        let said = || {
            let tail = tail.lock().unwrap_or_else(|e| e.into_inner());
            tail.iter().cloned().collect::<Vec<_>>().join("\n")
        };
        let mut lines = BufReader::new(stdout).lines();
        let ready = tokio::time::timeout(START_DEADLINE, async {
            while let Some(line) = lines
                .next_line()
                .await
                .context("read the daemon's stdout")?
            {
                if let Some(ready) = parse_ready(&line) {
                    return Ok(ready);
                }
                debug!(target: "icanhazd", "{line}");
            }
            anyhow::bail!("the daemon exited before it was ready")
        })
        .await
        .with_context(|| format!("wait {START_DEADLINE:?} for the icanhaz daemon to be ready"));
        let ready = match ready {
            Ok(Ok(ready)) => ready,
            Ok(Err(err)) | Err(err) => {
                // Let the stderr task read what the child said last.
                let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
                tokio::task::yield_now().await;
                return Err(err.context(format!("start the icanhaz daemon; it said:\n{}", said())));
            }
        };
        // Where to connect: the socket it was told to serve (and said it
        // does), else its TCP port.
        let url = match (&unix, &ready.unix, &ready.ws) {
            (Some(asked), Some(served), _) if asked == served => {
                format!("unix:{}", served.display())
            }
            (Some(asked), _, _) => anyhow::bail!(
                "the icanhaz daemon did not serve {} as it was told",
                asked.display()
            ),
            (None, _, Some(ws)) => ws.clone(),
            (None, _, None) => {
                anyhow::bail!("the icanhaz daemon serves no WebSocket to connect to")
            }
        };
        // Keep reading stdout so the child never blocks on a full pipe.
        tokio::spawn(async move {
            while let Ok(Some(line)) = lines.next_line().await {
                debug!(target: "icanhazd", "{line}");
            }
        });
        // The pin is the identity on the ready line, which only the process
        // this one started can have written: whoever answers on the socket
        // later must sign as that key.
        let client = match owner {
            Some(owner) => icanhaz_client::MuxClient::authenticated(
                &url,
                icanhaz_client::Session::new(
                    APPLICATION,
                    owner.clone(),
                    icanhaz_client::FixedPin(ready.identity),
                ),
            )
            .map(|client| match serving {
                Some((server, declaration)) => client.serving(server).declaring(declaration),
                None => client,
            }),
            None => icanhaz_client::MuxClient::lazy(&url),
        }
        .context("the daemon's address")?;

        // The watcher: when the child exits, for whatever reason, its client
        // is closed, so calls fail at once and nothing redials its port.
        let (kill, kill_rx) = tokio::sync::oneshot::channel::<()>();
        let stopping = Arc::new(AtomicBool::new(false));
        let watcher = tokio::spawn({
            let client = client.clone();
            let stopping = Arc::clone(&stopping);
            async move {
                let status = tokio::select! {
                    status = child.wait() => status,
                    _ = kill_rx => {
                        if let Err(err) = child.kill().await {
                            warn!("killing the icanhaz daemon: {err}");
                        }
                        child.wait().await
                    }
                };
                client.close().await;
                match status {
                    Ok(status) if stopping.load(Ordering::Acquire) => {
                        debug!(%status, "icanhaz daemon exited")
                    }
                    Ok(status) => warn!(
                        %status,
                        "the icanhaz daemon exited; icanhaz calls fail until witmproxy restarts"
                    ),
                    Err(err) => warn!("waiting for the icanhaz daemon: {err}"),
                }
            }
        });
        info!(
            at = %url,
            ws = ready.ws.as_deref().unwrap_or("none"),
            identity = %ready.identity,
            fingerprint = %icanhaz_client::session::fingerprint(&ready.identity),
            "icanhaz daemon started as a child"
        );
        Ok(Self {
            stdin,
            ready,
            pid,
            client,
            kill: Some(kill),
            stopping,
            watcher: Some(watcher),
        })
    }

    /// What the child said when it was ready: its WebSocket and identity.
    pub fn ready(&self) -> &Ready {
        &self.ready
    }

    /// The client for this child (closed once the child exits).
    pub fn client(&self) -> icanhaz_client::MuxClient {
        self.client.clone()
    }

    /// The child's process id.
    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    /// Close the child's stdin (its signal to exit), give it five seconds
    /// (`STOP_GRACE`), then kill it.
    pub async fn stop(mut self) {
        self.stopping.store(true, Ordering::Release);
        drop(self.stdin.take());
        let Some(mut watcher) = self.watcher.take() else {
            return;
        };
        if tokio::time::timeout(STOP_GRACE, &mut watcher)
            .await
            .is_err()
        {
            warn!("the icanhaz daemon did not exit within {STOP_GRACE:?}; killing it");
            if let Some(kill) = self.kill.take() {
                // An `Err` is a watcher already gone: nothing left to kill.
                if kill.send(()).is_err() {
                    debug!("the icanhaz daemon's watcher was already gone");
                }
            }
            if let Err(err) = watcher.await {
                warn!("the icanhaz daemon's watcher failed: {err}");
            }
        }
    }
}

// ==============================================================================
// Embedded mode
// ==============================================================================

#[cfg(feature = "embedded")]
pub use embedded::EmbeddedDaemon;

#[cfg(feature = "embedded")]
mod embedded {
    use super::*;
    use icanhaz_host::broker::{Consent, GrantStore, Hosts, Pairings};
    use icanhaz_host::daemon::{self, DaemonConfig, LocalServe, Services};

    /// A daemon running on this process's runtime.
    pub struct EmbeddedDaemon {
        task: tokio_util::task::AbortOnDropHandle<anyhow::Result<()>>,
        client: icanhaz_client::LocalClient,
        ready: Ready,
        /// The exclusive lock on the data directory, held for the daemon's
        /// life (second host review, 9).
        _lock: std::fs::File,
        /// The daemon's grant store and pairings: what a tray in this
        /// process lists, narrows and revokes through.
        grants: std::sync::Arc<std::sync::Mutex<GrantStore>>,
        pairings: std::sync::Arc<std::sync::Mutex<Pairings>>,
        /// What the tray in this process configures through (tests): the
        /// declared configuration and the inference providers it reloads.
        #[cfg(test)]
        configuration: (
            std::sync::Arc<icanhaz_host::configuration::Registry>,
            std::sync::Arc<icanhaz_host::providers::Providers>,
        ),
    }

    impl EmbeddedDaemon {
        /// Bring the daemon up with its data in `dir` and wait (at most
        /// [`START_DEADLINE`]) until it serves. `key` overrides how its
        /// store's key is found (tests); `None` is the daemon's own rule
        /// (`$ICANHAZ_DB_KEY`, the keychain, a key file in `dir`).
        pub async fn start(
            dir: &Path,
            bind: Option<SocketAddr>,
            consent: ConsentMode,
            key: Option<&ezdb::KeySource>,
        ) -> Result<Self> {
            crate::util::fs_secure::create_dir_secure(dir)
                .with_context(|| format!("create the daemon's data directory {}", dir.display()))?;
            // One daemon per store (second host review, 9): an embedded
            // daemon serves no socket a command could reach it on, so one
            // started beside a running proxy (`witm plugin add`) would be a
            // second daemon over the same store. An exclusive lock on the
            // directory, held while the daemon runs, refuses that instead,
            // saying what to do. (Serving the operator socket instead would
            // not help: witmproxy's key is not the embedded application's.)
            let lock_path = dir.join(EMBEDDED_LOCK);
            let lock = std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(&lock_path)
                .with_context(|| format!("open {}", lock_path.display()))?;
            match lock.try_lock() {
                Ok(()) => {}
                Err(std::fs::TryLockError::WouldBlock) => anyhow::bail!(
                    "an icanhaz daemon is already embedded over {} (a running witmproxy's): \
                     use that proxy (its web API, which `witm plugin add` tries first), or \
                     stop it first",
                    dir.display()
                ),
                Err(std::fs::TryLockError::Error(err)) => {
                    return Err(err).with_context(|| format!("lock {}", lock_path.display()));
                }
            }
            // TODO: ship the capability components with the binary. Until
            // then an embedded daemon finds them where `icanhazd` does, in
            // the source tree (or `$ICANHAZ_CAPABILITIES_DIR`).
            let capabilities = std::env::var_os("ICANHAZ_CAPABILITIES_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| {
                    Path::new(env!("CARGO_MANIFEST_DIR")).join("../icanhaz/capabilities")
                });
            // In witmproxy's own tests, the daemon in this process reads no
            // provider settings from the environment either (see
            // `inherited`).
            #[cfg(test)]
            if std::env::var("ICANHAZ_REAL_MODEL_TESTS").as_deref() != Ok("1") {
                icanhaz_host::providers::ignore_provider_environment();
            }
            let (client, listener) = icanhaz_client::local_pair();
            let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
            let mut config = DaemonConfig::embedded(dir, capabilities);
            config.ws_bind = bind.map(|b| b.to_string());
            config.local.push(LocalServe {
                app: APPLICATION.to_string(),
                listener,
            });
            config.ready = Some(ready_tx);
            let (consent, label) = consent_of(consent).await?;
            config.consent_label = label;
            let services = Services::open_in(dir, key)
                .await
                .context("open the embedded daemon's store")?;
            let (grants, pairings) = (GrantStore::shared(), Pairings::shared());
            #[cfg(test)]
            let configuration = (
                std::sync::Arc::clone(&services.registry),
                std::sync::Arc::clone(&services.providers),
            );
            let mut task = tokio_util::task::AbortOnDropHandle::new(tokio::spawn(daemon::run(
                config,
                std::sync::Arc::clone(&grants),
                std::sync::Arc::clone(&pairings),
                Hosts::shared(),
                consent,
                services,
            )));
            let ready = tokio::select! {
                ready = ready_rx => ready,
                // The daemon stopped before it was ready: say why.
                res = &mut task => {
                    let why = match res {
                        Ok(Ok(())) => anyhow::anyhow!("it returned"),
                        Ok(Err(err)) => err,
                        Err(join) => anyhow::anyhow!("its task failed: {join}"),
                    };
                    return Err(why.context("the embedded icanhaz daemon stopped before it was ready"));
                }
                () = tokio::time::sleep(START_DEADLINE) => {
                    anyhow::bail!("the embedded icanhaz daemon was not ready within {START_DEADLINE:?}")
                }
            }
            .context("wait for the embedded icanhaz daemon")?;
            let ready = Ready {
                ws: ready.ws.map(|addr| format!("ws://{addr}")),
                unix: ready.unix,
                identity: ready.identity,
            };
            info!(
                ws = ready.ws.as_deref().unwrap_or("none"),
                identity = %ready.identity,
                "icanhaz daemon embedded"
            );
            Ok(Self {
                task,
                client,
                ready,
                _lock: lock,
                grants,
                pairings,
                #[cfg(test)]
                configuration,
            })
        }

        /// The daemon's grant store, as a tray in this process holds it.
        pub fn grants(&self) -> &std::sync::Arc<std::sync::Mutex<GrantStore>> {
            &self.grants
        }

        /// The declared configuration and the inference providers, as the
        /// tray in this process edits them (tests).
        #[cfg(test)]
        pub fn configuration(
            &self,
        ) -> &(
            std::sync::Arc<icanhaz_host::configuration::Registry>,
            std::sync::Arc<icanhaz_host::providers::Providers>,
        ) {
            &self.configuration
        }

        /// The daemon's pairings, which the tray's narrow and revoke forget.
        pub fn pairings(&self) -> &std::sync::Arc<std::sync::Mutex<Pairings>> {
            &self.pairings
        }

        pub fn client(&self) -> icanhaz_client::LocalClient {
            self.client.clone()
        }

        pub fn ready(&self) -> &Ready {
            &self.ready
        }

        /// Stop the daemon: its transports close, and every call on its
        /// clients fails from now on.
        pub async fn stop(self) {
            self.task.abort();
            let mut task = self.task;
            if let Ok(Err(err)) = (&mut task).await {
                warn!("the embedded icanhaz daemon stopped with an error: {err:#}");
            }
        }
    }

    /// The broker's consent for a `--plugins-icanhaz-consent`.
    async fn consent_of(mode: ConsentMode) -> Result<(Consent, String)> {
        Ok(match mode {
            ConsentMode::Auto => (
                Consent::AutoApproveFor(APPLICATION.to_string()),
                "auto: witmproxy's plugins as proposed, nothing else".to_string(),
            ),
            ConsentMode::Deny => (Consent::AutoDeny, "deny".to_string()),
            #[cfg(test)]
            ConsentMode::Yes => (
                Consent::AutoApprove,
                "yes to everything (tests)".to_string(),
            ),
            ConsentMode::Surface => {
                use icanhaz_host::approve::{PendingConsent, open_approval_page, serve_approval};
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                    .await
                    .context("bind the approval page")?;
                let url = format!(
                    "http://{}",
                    listener
                        .local_addr()
                        .context("read the approval page's address")?
                );
                let pending = PendingConsent::new(url.clone());
                tokio::spawn(serve_approval(
                    listener,
                    pending.clone(),
                    uuid::Uuid::new_v4().to_string(),
                ));
                info!("icanhaz consent: approve at {url}");
                open_approval_page(&url);
                (Consent::Surface(pending), format!("approve at {url}"))
            }
        })
    }
}

/// A daemon witmproxy owns: started with it, stopped with it.
pub enum Daemon {
    Child(ChildDaemon),
    #[cfg(feature = "embedded")]
    Embedded(EmbeddedDaemon),
}

impl Daemon {
    /// What the daemon said when it was ready.
    pub fn ready(&self) -> &Ready {
        match self {
            Daemon::Child(c) => c.ready(),
            #[cfg(feature = "embedded")]
            Daemon::Embedded(e) => e.ready(),
        }
    }

    /// Stop the daemon (see [`ChildDaemon::stop`]; an embedded one is
    /// aborted, which closes its transports).
    pub async fn stop(self) {
        match self {
            Daemon::Child(c) => c.stop().await,
            #[cfg(feature = "embedded")]
            Daemon::Embedded(e) => e.stop().await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_modes_parse_and_an_old_url_is_still_a_url() {
        assert_eq!(Mode::parse(None).ok(), Some(Mode::Off));
        assert_eq!(Mode::parse(Some("off")).ok(), Some(Mode::Off));
        assert_eq!(Mode::parse(Some("embedded")).ok(), Some(Mode::Embedded));
        assert_eq!(Mode::parse(Some("child")).ok(), Some(Mode::Child));
        assert_eq!(
            Mode::parse(Some("ws://127.0.0.1:7777")).ok(),
            Some(Mode::Remote("ws://127.0.0.1:7777".to_string()))
        );
        assert!(Mode::parse(Some("http://127.0.0.1:7777")).is_err());
        assert_eq!(ConsentMode::parse(None).ok(), Some(ConsentMode::Auto));
        assert!(ConsentMode::parse(Some("yes")).is_err());
    }

    #[test]
    fn an_owned_daemon_binds_loopback_only() {
        let any = Some(ANY_LOOPBACK_PORT);
        assert_eq!(parse_bind(None, any).ok().flatten(), any);
        assert_eq!(parse_bind(None, None).ok(), Some(None));
        assert_eq!(parse_bind(Some("none"), any).ok(), Some(None));
        assert!(parse_bind(Some("[::1]:7777"), None).is_ok());
        assert!(parse_bind(Some("0.0.0.0:7777"), None).is_err());
        assert!(parse_bind(Some("192.168.1.2:7777"), None).is_err());
    }

    #[test]
    fn the_child_gets_an_allowlist_of_the_parent_environment() {
        let parent = [
            ("PATH", "/bin"),
            ("HOME", "/home/u"),
            ("LC_ALL", "C"),
            ("HTTPS_PROXY", "http://proxy"),
            ("ICANHAZ_ANTHROPIC_API_KEY", "k"),
            ("ICANHAZ_OPENAI_BASE_URL", "u"),
            ("ICANHAZ_DB_KEY", "d"),
            ("AUTH_JWT_SECRET", "s"),
            ("AUTH_ADMIN_PASSWORD", "p"),
            ("DB_PASSWORD", "p"),
            ("WITM_TOKEN", "t"),
            ("ICANHAZ_PAIRINGS", "/home/u/.icanhaz-pairings.json"),
            ("ICANHAZ_HOSTS", "/home/u/.icanhaz-hosts.json"),
            ("ICANHAZ_ROOT", "/"),
        ]
        .map(|(k, v)| (OsString::from(k), OsString::from(v)));
        let kept: Vec<String> = child_environment(parent)
            .into_iter()
            .map(|(k, _)| k.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            kept,
            [
                "PATH",
                "HOME",
                "LC_ALL",
                "HTTPS_PROXY",
                "ICANHAZ_ANTHROPIC_API_KEY",
                "ICANHAZ_OPENAI_BASE_URL",
                "ICANHAZ_DB_KEY"
            ]
        );
    }

    #[test]
    fn the_ready_line_names_the_sockets_and_the_identity() {
        let key = ezcap::Keypair::generate().expect("a key").public();
        assert_eq!(
            parse_ready(&format!("ICANHAZ_READY ws://127.0.0.1:4100 identity={key}")),
            Some(Ready {
                ws: Some("ws://127.0.0.1:4100".to_string()),
                unix: None,
                identity: key,
            })
        );
        assert_eq!(
            parse_ready(&format!(
                "ICANHAZ_READY unix:/run/a dir/icanhazd.sock ws://127.0.0.1:1 identity={key}"
            )),
            Some(Ready {
                ws: Some("ws://127.0.0.1:1".to_string()),
                unix: Some(PathBuf::from("/run/a dir/icanhazd.sock")),
                identity: key,
            })
        );
        assert_eq!(
            parse_ready(&format!("ICANHAZ_READY unix:/run/x.sock identity={key}"))
                .map(|r| (r.ws, r.unix)),
            Some((None, Some(PathBuf::from("/run/x.sock"))))
        );
        assert_eq!(
            parse_ready(&format!("ICANHAZ_READY none identity={key}")).map(|r| (r.ws, r.unix)),
            Some((None, None))
        );
        assert_eq!(parse_ready("icanhaz — broker"), None);
        assert_eq!(parse_ready("ICANHAZ_READY ws://127.0.0.1:1"), None);
        assert_eq!(parse_ready("ICANHAZ_READY ws://x identity="), None);
        // The identity is a key, or the line is not a ready line.
        assert_eq!(parse_ready("ICANHAZ_READY ws://x identity=abc_-"), None);
        assert_eq!(
            parse_ready(&format!("ICANHAZ_READY /no/scheme identity={key}")),
            None
        );
    }

    #[test]
    fn a_child_socket_fits_a_socket_address() {
        assert!(child_socket(Path::new("/var/lib/witmproxy/icanhaz")).is_ok());
        let long = PathBuf::from("/").join("d".repeat(MAX_SOCKET_PATH));
        assert!(child_socket(&long).is_err());
    }
}
