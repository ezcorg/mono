// SPDX-License-Identifier: AGPL-3.0-only
//! icanhazd — serve the NoCap surface (the consent **broker** plus the real
//! `wasi:filesystem`, **terminal**, **process**, **workspace**, and **watch**
//! capabilities) over BOTH WebTransport (QUIC, the primary browser transport) and
//! WebSocket (the fallback), so any browser can request a grant and exercise a
//! consented capability over a real socket.
//!
//! ```text
//! browser ──WebTransport/QUIC─┐                 ┌─ broker   (consent → grant token)
//!                             ├─▶ icanhazd ──▶──┤─ wasi:filesystem · terminal · process
//! browser ──WebSocket─────────┘                 └─ workspace · watch  (all grant-gated)
//! ```
//!
//! Consent defaults to a **console prompt** (`[y/N]` per request, fail-closed);
//! `ICANHAZ_CONSENT=surface` instead serves a loopback **approval page**
//! (`ICANHAZ_APPROVE_BIND`, default `127.0.0.1:7779`) + a notification — the path
//! for a backgrounded daemon. `=auto` / `=deny` skip the human (dev/tests).
//!
//! Env: `ICANHAZ_WS_BIND` (default `127.0.0.1:7777`), `ICANHAZ_WT_BIND` (default
//! `127.0.0.1:7778`), `ICANHAZ_ROOT` (the fs root the jail lives under),
//! `ICANHAZ_CAPABILITIES_DIR` (other builds of the shipped capability components
//! than the ones in this binary), `ICANHAZ_CERT` +
//! `ICANHAZ_KEY` (PEM paths; a self-signed cert is generated if either is
//! absent), `ICANHAZ_CONSENT` (`prompt` default · `surface` · `auto` · `deny`),
//! `ICANHAZ_APPROVE_BIND` (the approval page, default `127.0.0.1:7779`), and
//! `ICANHAZ_APPLICATION` (`<name>=<public key>`, comma-separated, each
//! optionally followed by `,remote` to let it bind over iroh from another
//! machine (default local-only) and `,succeeds:<old key>` for a key that
//! replaces another, whose registration it goes on with: native
//! applications known without registering, such as an application this
//! daemon's parent started; public keys only, so it is not a secret).
//!
//! Started by another program (an application that starts its own daemon), it is told where to
//! keep its data and how to report back:
//!
//! - `ICANHAZ_DATA_DIR`: the store (`icanhaz.db`), the component store and
//!   the jail (`root/`) all under this directory instead of the user's
//!   (`ICANHAZ_ROOT` still overrides the jail), and no demo tree is seeded;
//! - the WebSocket is served on a Unix domain socket too, beside the TCP
//!   port: `<data dir>/icanhazd.sock` (the data directory is
//!   `ICANHAZ_DATA_DIR`, else `~/.icanhaz`), or `ICANHAZ_WS_UNIX=<path>`
//!   (`none`: no socket). It is `0600` from the moment it appears (a stale
//!   one is replaced), beside `identity.pub`, the daemon's public key a
//!   local application pins. `ICANHAZ_WS_BIND=none` serves no TCP port at
//!   all: a daemon only its user can reach;
//! - `ICANHAZ_WS_BIND=127.0.0.1:0` binds a free port, and once every
//!   transport serves, one line on stdout says where and under which key:
//!   `ICANHAZ_READY [unix:<path>] [ws://127.0.0.1:<port>] identity=<base64url key>`
//!   (`none` in place of both when no WebSocket is served);
//! - `ICANHAZ_WT_BIND=none` and `ICANHAZ_IROH=0` serve neither;
//!   `ICANHAZ_IROH_BIND=<ip:port>` binds the iroh endpoint to one address
//!   (an interface, a fixed port) instead of any. The endpoint uses no
//!   relays, no address lookup and no port mapper: it asks no router to open
//!   a port, and is reachable where its own address is;
//!   `ICANHAZ_BROWSERS=0` closes WebSocket handshakes that carry an `Origin`;
//! - `ICANHAZ_EXIT_WITH_PARENT=1`: exit when stdin closes, so a parent that
//!   crashed does not leave the daemon behind (incompatible with the console
//!   prompt, which reads stdin);
//! - `ICANHAZ_CONSENT=auto-for:<application>`: decide for the parent
//!   application: approve what it asks on its plugins' behalf, its own
//!   `provided` kinds and registering its own name; refuse every native
//!   kind (`auto-foreign`: the same with no application, foreign wants only).

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::Context as _;
use icanhaz_host::approve::{open_approval_page, serve_approval, PendingConsent};
use icanhaz_host::broker::{Consent, GrantStore, Hosts, Pairings};
use icanhaz_host::daemon::{parse_applications, run, DaemonConfig, Services};
use icanhaz_host::AppSessions;
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Tracing off unless RUST_LOG is set (e.g. `wrpc_core=trace`).
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("off")),
        )
        .with_writer(std::io::stderr)
        .init();

    let off = icanhaz_host::daemon::bind_is_off;
    let ws_bind = std::env::var("ICANHAZ_WS_BIND").unwrap_or_else(|_| "127.0.0.1:7777".to_string());
    let ws_bind = (!off(&ws_bind)).then_some(ws_bind);
    let wt_bind = std::env::var("ICANHAZ_WT_BIND").unwrap_or_else(|_| "127.0.0.1:7778".to_string());
    let wt_bind: Option<SocketAddr> = if off(&wt_bind) {
        None
    } else {
        Some(wt_bind.parse().context("parse ICANHAZ_WT_BIND")?)
    };
    let data_dir = icanhaz_client::home::data_dir_override();
    // The home every program finds the user's daemon by
    // (`icanhaz_client::home`): `ICANHAZ_DATA_DIR`, else the default.
    let ws_unix = icanhaz_host::daemon::unix_socket_for(&icanhaz_client::home::home());
    let root = std::env::var("ICANHAZ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| match &data_dir {
            Some(dir) => dir.join("root"),
            None => std::env::temp_dir().join("icanhaz-demo-root"),
        });
    let flag = |name: &str, default: bool| std::env::var(name).map(|v| !off(&v)).unwrap_or(default);
    let exit_with_parent = flag("ICANHAZ_EXIT_WITH_PARENT", false);

    // The grant store the broker mints into and every gated capability checks.
    let grants = GrantStore::shared();
    // Durable, origin-bound trust. Pairings live in the daemon's store; the JSON
    // dotfile (ICANHAZ_PAIRINGS, default in $HOME) is the legacy location,
    // imported once and removed when the store opens.
    let pairings_path = std::env::var("ICANHAZ_PAIRINGS")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".to_string()))
                .join(".icanhaz-pairings.json")
        });
    // With a data directory (another program's daemon) nothing of the
    // user's own daemon is touched: no legacy file is imported (and so
    // deleted); pairings and hosts live in this daemon's store alone.
    let pairings = if data_dir.is_some() {
        Pairings::shared()
    } else {
        Pairings::load(pairings_path)
    };
    // Approved-hosts allowlist (who may initiate requests). Empty ⇒ allow all.
    // Same store-with-legacy-file arrangement as pairings.
    let hosts_path = std::env::var("ICANHAZ_HOSTS")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".to_string()))
                .join(".icanhaz-hosts.json")
        });
    // headless: permissive (empty ⇒ allow all)
    let hosts = if data_dir.is_some() {
        Hosts::shared()
    } else {
        Hosts::load(hosts_path, false)
    };
    let (consent, consent_label) = match std::env::var("ICANHAZ_CONSENT").as_deref() {
        // Approves *everything*, from anyone who can reach a transport:
        // configuration grants included (a page or a peer could take a write
        // grant on `inference`). Tests and trusted networks only.
        Ok("auto") => (
            Consent::AutoApprove,
            "auto-approve (ICANHAZ_CONSENT=auto)".to_string(),
        ),
        Ok("deny") => (
            Consent::AutoDeny,
            "auto-deny (ICANHAZ_CONSENT=deny)".to_string(),
        ),
        Ok(owned) if owned.starts_with("auto-for:") => {
            let owner = owned.trim_start_matches("auto-for:").to_string();
            icanhaz_host::applications::valid_name(&owner)
                .map_err(|e| anyhow::anyhow!("ICANHAZ_CONSENT `{owned}`: {e}"))?;
            (
                Consent::AutoApproveFor(owner.clone()),
                format!(
                    "decide for {owner}: its plugins' and its own provided kinds as proposed, \
                     native kinds refused (ICANHAZ_CONSENT={owned})"
                ),
            )
        }
        Ok("auto-foreign") => (
            Consent::AutoApproveFor(String::new()),
            "approve what an application asks for its own callers, refuse native kinds (ICANHAZ_CONSENT=auto-foreign)"
                .to_string(),
        ),
        Ok("surface") => {
            let approve_bind = std::env::var("ICANHAZ_APPROVE_BIND")
                .unwrap_or_else(|_| "127.0.0.1:7779".to_string());
            let approve_url = format!("http://{approve_bind}");
            let pending = PendingConsent::new(approve_url.clone());
            let approve_listener = TcpListener::bind(&approve_bind)
                .await
                .with_context(|| format!("failed to bind approval surface on {approve_bind}"))?;
            tokio::spawn(serve_approval(
                approve_listener,
                pending.clone(),
                uuid::Uuid::new_v4().to_string(),
            ));
            // Bring the approval page up now, so it's already polling `/pending` when
            // a request (and its notification) arrives on this backgrounded daemon.
            open_approval_page(&approve_url);
            (
                Consent::Surface(pending),
                format!("approve at {approve_url} (loopback page)"),
            )
        }
        _ if exit_with_parent => anyhow::bail!(
            "ICANHAZ_EXIT_WITH_PARENT watches stdin, which the console consent prompt reads: \
             set ICANHAZ_CONSENT to auto, auto-for:<application>, deny or surface"
        ),
        _ => (
            Consent::cli_prompt(),
            "prompt — approve each request at this console [y/N]".to_string(),
        ),
    };

    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    // Cancelled when the parent goes (stdin closed): the daemon closes its
    // iroh endpoint before it exits, so remote applications learn at once.
    let shutdown = tokio_util::sync::CancellationToken::new();
    let config = DaemonConfig {
        ws_bind,
        ws_unix,
        wt_bind,
        root,
        // The shipped components are in this binary; the variable names a
        // directory of other builds of them (developing a capability).
        capabilities_dir: icanhaz_host::shipped::dir_from_env(),
        registry_bind: match std::env::var("ICANHAZ_REGISTRY_BIND") {
            Ok(bind) => Some(bind.parse().context("invalid ICANHAZ_REGISTRY_BIND")?),
            Err(_) => None,
        },
        cert: std::env::var("ICANHAZ_CERT").ok(),
        key: std::env::var("ICANHAZ_KEY").ok(),
        consent_label,
        iroh: flag("ICANHAZ_IROH", true),
        shutdown: exit_with_parent.then(|| shutdown.clone()),
        iroh_bind: match std::env::var("ICANHAZ_IROH_BIND") {
            Ok(bind) => Some(bind.parse().context("invalid ICANHAZ_IROH_BIND")?),
            Err(_) => None,
        },
        seed_demo: data_dir.is_none(),
        banner: true,
        browsers: flag("ICANHAZ_BROWSERS", true),
        local: Vec::new(),
        ready: Some(ready_tx),
        app_sessions: AppSessions::new(),
        applications: match std::env::var("ICANHAZ_APPLICATION") {
            Ok(spec) => parse_applications(&spec).context("invalid ICANHAZ_APPLICATION")?,
            Err(_) => Vec::new(),
        },
        // `<name>=<key>,remote`: that one may bind over iroh too.
        remote_applications: match std::env::var("ICANHAZ_APPLICATION") {
            Ok(spec) => icanhaz_host::daemon::parse_remote_applications(&spec)
                .context("invalid ICANHAZ_APPLICATION")?,
            Err(_) => Vec::new(),
        },
        // `<name>=<key>,succeeds:<old key>`: that registration goes on.
        succeeding_applications: match std::env::var("ICANHAZ_APPLICATION") {
            Ok(spec) => icanhaz_host::daemon::parse_succeeding_applications(&spec)
                .context("invalid ICANHAZ_APPLICATION")?,
            Err(_) => Vec::new(),
        },
        // A daemon that lives and dies with its parent (an application's
        // own child, started with `ICANHAZ_EXIT_WITH_PARENT`) is not an
        // install: only
        // one a person or a unit runs on its own writes the record.
        install_record: (!exit_with_parent).then_some(icanhaz_host::install_record::ICANHAZD),
    };
    let services = match &data_dir {
        Some(dir) => Services::open_in(dir, None)
            .await
            .context("open the daemon's data directory")?,
        None => Services::open().await,
    };

    // The ready line: whoever started this process reads stdout for it.
    tokio::spawn(async move {
        if let Ok(ready) = ready_rx.await {
            // The Unix socket first: what a parent that asked for one
            // connects to; the TCP port (for the command line) after.
            let mut endpoints: Vec<String> = Vec::new();
            if let Some(path) = &ready.unix {
                endpoints.push(format!("unix:{}", path.display()));
            }
            if let Some(addr) = ready.ws {
                endpoints.push(format!("ws://{addr}"));
            }
            if endpoints.is_empty() {
                endpoints.push("none".to_string());
            }
            println!(
                "ICANHAZ_READY {} identity={}",
                endpoints.join(" "),
                ready.identity
            );
            use std::io::Write as _;
            let _ = std::io::stdout().flush();
        }
    });

    let daemon = run(config, grants, pairings, hosts, consent, services);
    if !exit_with_parent {
        return daemon.await;
    }
    // Stdin closing is the parent going away (exited, crashed, killed): the
    // daemon goes with it. Read on a thread of its own, detached: a blocking
    // read cannot be cancelled, and `tokio::io::stdin` would hold the
    // runtime's shutdown (and so this process) until the parent closed it,
    // even after the daemon failed.
    let (gone_tx, gone_rx) = tokio::sync::oneshot::channel::<()>();
    std::thread::spawn(move || {
        use std::io::Read as _;
        let mut stdin = std::io::stdin();
        let mut buf = [0u8; 64];
        while matches!(stdin.read(&mut buf), Ok(n) if n > 0) {}
        let _ = gone_tx.send(());
    });
    let mut daemon = std::pin::pin!(daemon);
    tokio::select! {
        res = &mut daemon => res,
        _ = gone_rx => {
            tracing::info!("stdin closed: the parent is gone, exiting");
            // In order: the daemon closes its iroh endpoint, then returns
            // (at most two seconds, then this process exits regardless).
            shutdown.cancel();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), &mut daemon).await;
            Ok(())
        }
    }
}
