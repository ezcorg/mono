// SPDX-License-Identifier: AGPL-3.0-only
//! The icanhaz daemon witmproxy owns, in the modes that own one.
//!
//! `--plugins-icanhaz` says where the daemon is:
//!
//! - `off` (the default): nowhere; plugins get what they propose.
//! - `embedded`: in this process, on witmproxy's runtime, reached over the
//!   in-memory transport (the `embedded` build feature links the daemon).
//! - `child`: an `icanhazd` this process starts, waits for, connects to over
//!   its loopback WebSocket, and stops on shutdown. The child exits by
//!   itself when its stdin closes, so a witmproxy that crashed does not
//!   leave it behind.
//! - `ws://host:port`: somebody else's (the tray app), connected on first
//!   use; nothing to start or stop.
//!
//! An owned daemon listens on loopback only and serves no browser pages, no
//! WebTransport and no iroh peers: it is witmproxy's, and the command line
//! (`icanhaz`) can reach it. Its consent is the operator's choice
//! (`--plugins-icanhaz-consent`); deciding by itself (`auto`) approves only
//! what witmproxy asks for its own plugins and refuses every native kind,
//! because the loopback port is open to every local process.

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
    /// A daemon somebody else runs, at this `ws://` URL.
    Remote(String),
}

impl Mode {
    /// Read `--plugins-icanhaz`. A bare URL (the flag's only form before
    /// the modes) is still a URL.
    pub fn parse(value: Option<&str>) -> Result<Self> {
        match value.map(str::trim) {
            None | Some("") | Some("off") => Ok(Mode::Off),
            Some("embedded") => Ok(Mode::Embedded),
            Some("child") => Ok(Mode::Child),
            Some(url) if url.starts_with("ws://") => Ok(Mode::Remote(url.to_string())),
            Some(other) => anyhow::bail!(
                "--plugins-icanhaz `{other}`: expected off, embedded, child or a ws:// url"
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
}

impl ConsentMode {
    /// Read `--plugins-icanhaz-consent`; unset is `auto`.
    pub fn parse(value: Option<&str>) -> Result<Self> {
        match value.map(str::trim) {
            None | Some("") | Some("auto") => Ok(ConsentMode::Auto),
            Some("surface") => Ok(ConsentMode::Surface),
            Some("deny") => Ok(ConsentMode::Deny),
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
        }
    }
}

/// A free loopback port: where a child daemon listens unless told otherwise.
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
    /// Its WebSocket, if it serves one.
    pub ws: Option<String>,
    /// Its broker identity (base64url public key), which the next change
    /// pins when witmproxy reconnects.
    pub identity: String,
}

/// Read an `ICANHAZ_READY ws://127.0.0.1:<port> identity=<key>` line.
pub fn parse_ready(line: &str) -> Option<Ready> {
    let mut words = line.split_whitespace();
    if words.next()? != "ICANHAZ_READY" {
        return None;
    }
    let ws = match words.next()? {
        "none" => None,
        url if url.starts_with("ws://") => Some(url.to_string()),
        _ => return None,
    };
    let identity = words.next()?.strip_prefix("identity=")?;
    if identity.is_empty() {
        return None;
    }
    Some(Ready {
        ws,
        identity: identity.to_string(),
    })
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
    name.starts_with("ICANHAZ_")
        && ["_API_KEY", "_BASE_URL", "_MODELS"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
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

impl ChildDaemon {
    /// Start `bin` with its data in `dir`, its WebSocket on `bind`, and wait
    /// (at most [`START_DEADLINE`]) for it to say where it is.
    pub async fn start(
        bin: &Path,
        dir: &Path,
        bind: SocketAddr,
        consent: ConsentMode,
    ) -> Result<Self> {
        Self::start_with(bin, dir, bind, consent, &[]).await
    }

    /// [`ChildDaemon::start`], with `extra` set in the child's environment
    /// after everything else (tests: a `HOME`, an `ICANHAZ_DB_KEY`).
    pub(crate) async fn start_with(
        bin: &Path,
        dir: &Path,
        bind: SocketAddr,
        consent: ConsentMode,
        extra: &[(&str, OsString)],
    ) -> Result<Self> {
        crate::util::fs_secure::create_dir_secure(dir)
            .with_context(|| format!("create the daemon's data directory {}", dir.display()))?;
        let mut cmd = tokio::process::Command::new(bin);
        cmd.env_clear()
            .envs(child_environment(std::env::vars_os()))
            .env("ICANHAZ_DATA_DIR", dir)
            .env("ICANHAZ_WS_BIND", bind.to_string())
            .env("ICANHAZ_WT_BIND", "none")
            .env("ICANHAZ_IROH", "0")
            .env("ICANHAZ_BROWSERS", "0")
            .env("ICANHAZ_EXIT_WITH_PARENT", "1")
            .env("ICANHAZ_CONSENT", consent.icanhazd())
            // Its configuration holds witmproxy's plugins' settings; nobody
            // on the loopback port but an application may read it.
            .env("ICANHAZ_CONFIGURATION_APPLICATIONS_ONLY", "1");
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
        let ws = ready
            .ws
            .clone()
            .context("the icanhaz daemon serves no WebSocket to connect to")?;
        // Keep reading stdout so the child never blocks on a full pipe.
        tokio::spawn(async move {
            while let Ok(Some(line)) = lines.next_line().await {
                debug!(target: "icanhazd", "{line}");
            }
        });
        let client = icanhaz_client::MuxClient::lazy(&ws).context("the daemon's url")?;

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
            ws = %ws,
            identity = %ready.identity,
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

    /// The application name every call over the in-memory transport carries.
    pub(crate) const APPLICATION: &str = "witmproxy";

    /// A daemon running on this process's runtime.
    pub struct EmbeddedDaemon {
        task: tokio_util::task::AbortOnDropHandle<anyhow::Result<()>>,
        client: icanhaz_client::LocalClient,
        ready: Ready,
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
            // TODO: ship the capability components with the binary. Until
            // then an embedded daemon finds them where `icanhazd` does, in
            // the source tree (or `$ICANHAZ_CAPABILITIES_DIR`).
            let capabilities = std::env::var_os("ICANHAZ_CAPABILITIES_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| {
                    Path::new(env!("CARGO_MANIFEST_DIR")).join("../icanhaz/capabilities")
                });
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
            let mut task = tokio_util::task::AbortOnDropHandle::new(tokio::spawn(daemon::run(
                config,
                GrantStore::shared(),
                Pairings::shared(),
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
                identity: ready.identity.to_string(),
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
            })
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
    fn the_ready_line_names_the_socket_and_the_identity() {
        assert_eq!(
            parse_ready("ICANHAZ_READY ws://127.0.0.1:4100 identity=abc_-"),
            Some(Ready {
                ws: Some("ws://127.0.0.1:4100".to_string()),
                identity: "abc_-".to_string(),
            })
        );
        assert_eq!(
            parse_ready("ICANHAZ_READY none identity=k").map(|r| r.ws),
            Some(None)
        );
        assert_eq!(parse_ready("icanhaz — broker"), None);
        assert_eq!(parse_ready("ICANHAZ_READY ws://127.0.0.1:1"), None);
        assert_eq!(parse_ready("ICANHAZ_READY ws://x identity="), None);
    }
}
