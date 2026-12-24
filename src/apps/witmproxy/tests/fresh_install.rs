// SPDX-License-Identifier: AGPL-3.0-only
//! A fresh install, as an operator meets it: the real `witm` binary, one
//! process per command, an empty data directory, no password given and no
//! `witm auth login`. Mission 6's live run found that neither order worked
//! without a dance (`docs/agent-2026-11-13/install.md`):
//!
//! - `witm plugin add`, then `witm run`: the database the first made, `run`
//!   refused to open;
//! - `witm run`, then `witm plugin add`: the running proxy refused the CLI
//!   until it logged in.
//!
//! Each test gets its own `$HOME` and runs a *user* instance (`WITM_USER=1`),
//! so its data directory is `$HOME/.local/state/witmproxy` and nothing of the
//! machine's (`/var/lib/witmproxy`, the keychain) is touched: the
//! environment is cleared, so no D-Bus session reaches a Secret Service and
//! the database key lands in the key file beside the database.

// A test fails by panicking (clippy.toml exempts unit tests, not this file).
#![allow(clippy::panic, clippy::expect_used, clippy::unwrap_used)]

use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

/// How long a `witm run` may take to bind its listeners. Generous: a busy
/// machine starts the binary slowly, and the test is not about speed.
const READY: Duration = Duration::from_secs(90);

/// One operator's machine: a home directory with nothing in it yet.
struct Machine {
    home: tempfile::TempDir,
    /// Set on every command (`DB_KEY_SOURCE=file`, ...).
    env: Vec<(&'static str, &'static str)>,
}

impl Machine {
    fn new() -> Self {
        Self::with_env(&[])
    }

    fn with_env(env: &[(&'static str, &'static str)]) -> Self {
        Self {
            home: tempfile::tempdir().expect("a temp dir can be made"),
            env: env.to_vec(),
        }
    }

    /// The source the database's marker records (`file`, `keychain`).
    fn key_source(&self) -> String {
        std::fs::read_to_string(self.root().join("witmproxy.key-source"))
            .expect("a marker")
            .trim()
            .to_string()
    }

    /// The instance's data directory (a user instance's root).
    fn root(&self) -> PathBuf {
        self.home.path().join(".local/state/witmproxy")
    }

    /// `witm <args>` as this operator: only `PATH` survives from the test's
    /// environment, so no `DB_PASSWORD`, `WITM_TOKEN`, provider key or
    /// session bus leaks in.
    fn witm(&self, args: &[&str]) -> tokio::process::Command {
        let mut cmd = tokio::process::Command::new(env!("CARGO_BIN_EXE_witm"));
        cmd.args(args)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", self.home.path())
            .env("WITM_USER", "1")
            // The harness's icanhaz mode is `off`, as in the library's
            // tests: `auto`, the default, would start the `icanhazd` built
            // beside this `witm`.
            .env("PLUGINS_ICANHAZ", "off")
            // No network: the update checks would reach GitHub.
            .env("UPDATE_CLI_UPDATE_WARNING", "false")
            .env("UPDATE_AUTO_UPDATE", "false")
            .stdin(Stdio::null())
            .kill_on_drop(true);
        for (name, value) in &self.env {
            cmd.env(name, value);
        }
        cmd
    }

    /// Run a short command to completion: its status and what it printed.
    async fn run_to_end(&self, args: &[&str]) -> (ExitStatus, String) {
        run_command(self.witm(args)).await
    }

    /// Start `witm run` and wait until it has bound its listeners (it writes
    /// `services.json` after both are), or fail with what it printed if it
    /// exits first.
    async fn start_proxy(&self) -> RunningProxy {
        self.start_proxy_with(&[]).await
    }

    /// [`Self::start_proxy`] with `env` set on top of the harness's.
    async fn start_proxy_with(&self, env: &[(&str, &str)]) -> RunningProxy {
        let stdout = self.home.path().join("run.stdout");
        let stderr = self.home.path().join("run.stderr");
        let mut cmd = self.witm(&[
            "run",
            "--proxy-bind-addr",
            "127.0.0.1:0",
            "--web-bind-addr",
            "127.0.0.1:0",
        ]);
        for (name, value) in env {
            cmd.env(name, value);
        }
        let mut child = cmd
            .stdout(std::fs::File::create(&stdout).expect("stdout file"))
            .stderr(std::fs::File::create(&stderr).expect("stderr file"))
            .spawn()
            .expect("the witm binary starts");
        let services = self.root().join("services.json");
        let deadline = tokio::time::Instant::now() + READY;
        loop {
            if services.is_file() {
                break;
            }
            if let Some(status) = child.try_wait().expect("the child can be polled") {
                panic!(
                    "`witm run` exited ({status}) before it served:\n{}",
                    output_of(&stdout, &stderr)
                );
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "`witm run` did not bind within {READY:?}:\n{}",
                output_of(&stdout, &stderr)
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        RunningProxy {
            child,
            stdout,
            stderr,
        }
    }
}

/// A `witm run` in the background, stopped (SIGTERM, as a service manager
/// would) by [`RunningProxy::stop`] or killed when dropped.
struct RunningProxy {
    child: tokio::process::Child,
    stdout: PathBuf,
    stderr: PathBuf,
}

impl RunningProxy {
    /// SIGTERM, then wait for the process to exit; what it printed.
    async fn stop(mut self) -> String {
        let pid = self.child.id().expect("the proxy is still running");
        // SAFETY: `kill` with a pid this test spawned and has not reaped.
        let sent = unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
        assert_eq!(sent, 0, "SIGTERM is delivered");
        tokio::time::timeout(READY, self.child.wait())
            .await
            .expect("the proxy stops on SIGTERM")
            .expect("the proxy can be waited for");
        output_of(&self.stdout, &self.stderr)
    }

    /// SIGKILL, as a crash or the OOM killer would: nothing of the
    /// proxy's own cleanup runs.
    async fn kill(mut self) {
        let pid = self.child.id().expect("the proxy is still running");
        // SAFETY: `kill` with a pid this test spawned and has not reaped.
        let sent = unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
        assert_eq!(sent, 0, "SIGKILL is delivered");
        tokio::time::timeout(READY, self.child.wait())
            .await
            .expect("a killed proxy exits")
            .expect("the proxy can be waited for");
    }

    fn output(&self) -> String {
        output_of(&self.stdout, &self.stderr)
    }
}

/// Run `cmd` to completion: its status and what it printed.
async fn run_command(mut cmd: tokio::process::Command) -> (ExitStatus, String) {
    let out = cmd.output().await.expect("the witm binary starts");
    let text = format!(
        "stdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status, text)
}

fn output_of(stdout: &Path, stderr: &Path) -> String {
    format!(
        "stdout:\n{}\nstderr:\n{}",
        std::fs::read_to_string(stdout).unwrap_or_default(),
        std::fs::read_to_string(stderr).unwrap_or_default()
    )
}

/// The signed no-op plugin `src/scripts/check-witmproxy.sh` builds
/// (`make -C src/rust/witmproxy-plugin-noop`), found in the target directory
/// this test binary was built into.
fn noop_plugin() -> String {
    let witm = PathBuf::from(env!("CARGO_BIN_EXE_witm"));
    let target = witm
        .parent()
        .and_then(Path::parent)
        .expect("the binary is in <target>/<profile>/");
    let plugin = target.join("wasm32-wasip2/release/witmproxy_plugin_noop.signed.wasm");
    assert!(
        plugin.is_file(),
        "{} is missing: build it with `make -C src/rust/witmproxy-plugin-noop`",
        plugin.display()
    );
    plugin.to_string_lossy().into_owned()
}

/// Add, then run: the database `plugin add` creates is one `witm run` opens,
/// and `run` still creates the admin account and says its password once.
/// The sources a new database's key can be created in here: the key file
/// chosen with `--db-key-source file`, and `auto` with no keychain
/// reachable (the cleared environment has no session bus), which is what a
/// service started at boot meets. The keychain is not on this machine: its
/// cases are in-process (`config::db_key_tests`, `cli::db`).
const SOURCES: [&[(&str, &str)]; 2] = [&[("DB_KEY_SOURCE", "file")], &[]];

#[tokio::test]
async fn plugin_add_then_run_on_an_empty_data_directory() {
    for env in SOURCES {
        plugin_add_then_run(Machine::with_env(env)).await;
    }
}

async fn plugin_add_then_run(machine: Machine) {
    let plugin = noop_plugin();

    let (status, out) = machine.run_to_end(&["plugin", "add", &plugin]).await;
    assert!(status.success(), "`witm plugin add` failed:\n{out}");
    // The data directory it made is owner-only, as `witm run` makes it.
    use std::os::unix::fs::PermissionsExt as _;
    let mode = std::fs::metadata(machine.root())
        .expect("plugin add made the data directory")
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o700, "the data directory is private");

    let proxy = machine.start_proxy().await;
    let (status, listed) = machine.run_to_end(&["plugin", "list"]).await;
    assert!(status.success(), "`witm plugin list` failed:\n{listed}");
    assert!(
        listed.contains("noop"),
        "the plugin added before the first start is listed:\n{listed}\n{}",
        proxy.output()
    );
    let printed = proxy.stop().await;
    assert!(
        printed.contains("Number of plugins loaded: 1"),
        "the proxy loaded the plugin at start:\n{printed}"
    );
    assert_eq!(
        printed.matches("Password: ").count(),
        1,
        "the generated admin password is said, once:\n{printed}"
    );
    // The key file, whichever way it was chosen; the run that opened what
    // `plugin add` made did not say it again (that is at debug).
    assert_eq!(machine.key_source(), "file");
    assert!(
        !printed.contains("the database's key:"),
        "only the creator says the source:\n{printed}"
    );
}

/// Run, then add: the CLI of the uid that owns the data directory reaches
/// the running proxy's admin API with no login, through the operator token
/// the proxy wrote there; the token is gone when the proxy stops.
#[tokio::test]
async fn run_then_plugin_add_on_an_empty_data_directory() {
    for env in SOURCES {
        run_then_plugin_add(Machine::with_env(env)).await;
    }
}

async fn run_then_plugin_add(machine: Machine) {
    let plugin = noop_plugin();

    let proxy = machine.start_proxy().await;
    // The creator says where the key went, and why, once.
    let said = proxy.output();
    let why = if machine.env.is_empty() {
        "no session bus"
    } else {
        "chosen with --db-key-source file"
    };
    assert_eq!(
        said.matches("the database's key: a key file at").count(),
        1,
        "{said}"
    );
    assert!(said.contains(why), "{said}");
    let (status, out) = machine.run_to_end(&["plugin", "add", &plugin]).await;
    assert!(
        status.success(),
        "`witm plugin add` beside a running proxy failed:\n{out}\n{}",
        proxy.output()
    );
    assert!(
        !out.contains("falling back to direct DB access"),
        "it went through the running proxy, not around it:\n{out}"
    );
    let (status, listed) = machine.run_to_end(&["plugin", "list"]).await;
    assert!(status.success(), "`witm plugin list` failed:\n{listed}");
    assert!(listed.contains("noop"), "the plugin is listed:\n{listed}");
    let token = machine.root().join("operator.token");
    assert!(
        token.is_file(),
        "the running proxy wrote {}",
        token.display()
    );

    proxy.stop().await;
    assert!(
        !token.exists(),
        "the operator token is removed when the proxy stops"
    );
}

/// The CLI talks to its own proxy's admin API directly, never through an
/// HTTP proxy from the environment (H1 of host review 12): with
/// `HTTPS_PROXY` pointing at witm itself (`--auto` sets the system proxy),
/// the request carrying the operator token would go through the MITM that
/// shows traffic to plugins. Here the environment's proxy is a listener that
/// counts the connections it gets and answers none of them.
#[tokio::test]
async fn the_cli_reaches_its_own_proxy_without_the_environments_proxy() {
    let machine = Machine::new();
    let plugin = noop_plugin();
    let proxy = machine.start_proxy().await;

    let decoy = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a loopback port can be bound");
    let decoy_url = format!("http://{}", decoy.local_addr().expect("bound"));
    let dialed = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = std::sync::Arc::clone(&dialed);
    let accepting = tokio::spawn(async move {
        while let Ok((conn, _)) = decoy.accept().await {
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            drop(conn);
        }
    });

    let mut add = machine.witm(&["plugin", "add", &plugin]);
    for var in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        add.env(var, &decoy_url);
    }
    let (status, out) = run_command(add).await;
    accepting.abort();
    assert!(
        status.success(),
        "`witm plugin add` failed:\n{out}\n{}",
        proxy.output()
    );
    assert_eq!(
        dialed.load(std::sync::atomic::Ordering::SeqCst),
        0,
        "the CLI dialed the environment's proxy:\n{out}"
    );
    assert!(
        !out.contains("falling back to direct DB access"),
        "it went to the running proxy, directly:\n{out}"
    );
    proxy.stop().await;
}

/// Two commands at once on an empty data directory (host review 12, H2):
/// `witm run &` then `witm plugin add` is what an operator types. Both used
/// to find no key and no marker and make one each (the database could end
/// up encrypted with a key that was then lost, or the second failed on the
/// key file's `create_new`), and both ran the first migrations at once.
/// Here several `witm plugin list` (each resolves the key, opens the
/// database, migrates) start together on a fresh home, a few times over;
/// every one succeeds, and the database they made opens afterwards.
#[tokio::test]
async fn commands_started_together_on_an_empty_data_directory_agree_on_one_key() {
    const ROUNDS: usize = 6;
    const AT_ONCE: usize = 4;
    let plugin = noop_plugin();
    for round in 0..ROUNDS {
        let machine = Machine::with_env(SOURCES[round % SOURCES.len()]);
        let runs: Vec<_> = (0..AT_ONCE)
            .map(|_| run_command(machine.witm(&["plugin", "list"])))
            .collect();
        for (i, (status, out)) in futures::future::join_all(runs)
            .await
            .into_iter()
            .enumerate()
        {
            assert!(
                status.success(),
                "round {round}, command {i}: `witm plugin list` failed:\n{out}"
            );
        }
        let (status, out) = machine.run_to_end(&["plugin", "add", &plugin]).await;
        assert!(
            status.success(),
            "round {round}: the database the racing commands made does not open:\n{out}"
        );
        let (status, listed) = machine.run_to_end(&["plugin", "list"]).await;
        assert!(
            status.success() && listed.contains("noop"),
            "round {round}: `witm plugin list` after the add:\n{listed}"
        );
    }
}

/// A second `witm run` on a live instance that fails to start (here: the
/// proxy port is taken, by the first) leaves the first's operator token
/// alone (host review 12, H5; critique of item 1, 1). It used to write its
/// own token over the live one before binding anything, then remove it on
/// the way out, and the CLI lost its way into the running proxy.
#[tokio::test]
async fn a_failed_second_run_leaves_the_live_proxys_token() {
    let machine = Machine::new();
    let plugin = noop_plugin();
    let proxy = machine.start_proxy().await;
    let token = machine.root().join("operator.token");
    let live = std::fs::read_to_string(&token).expect("the running proxy wrote its token");
    let services: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(machine.root().join("services.json")).expect("services.json"),
    )
    .expect("services.json is JSON");
    let taken = services["proxy"].as_str().expect("the proxy's address");

    let (status, out) = machine
        .run_to_end(&[
            "run",
            "--proxy-bind-addr",
            taken,
            "--web-bind-addr",
            "127.0.0.1:0",
        ])
        .await;
    assert!(
        !status.success(),
        "a second `witm run` on a taken port started:\n{out}"
    );
    assert_eq!(
        std::fs::read_to_string(&token).ok().as_deref(),
        Some(live.as_str()),
        "the live proxy's token is where it was:\n{out}"
    );
    let (status, out) = machine.run_to_end(&["plugin", "add", &plugin]).await;
    assert!(
        status.success() && !out.contains("falling back to direct DB access"),
        "`witm plugin add` reaches the live proxy:\n{out}\n{}",
        proxy.output()
    );
    proxy.stop().await;
}

/// `witm icanhaz <args>` runs the `icanhaz` command line against the daemon
/// this instance uses (W1): here the child a running `witm run` started,
/// found under `auto` by its socket answering. `identity` reads the child's
/// identity file; `grants list` reaches the child itself.
#[tokio::test]
async fn witm_icanhaz_reaches_the_instances_child() {
    let machine = Machine::new();
    let proxy = machine
        .start_proxy_with(&[("PLUGINS_ICANHAZ", "child")])
        .await;
    let witm_icanhaz = |args: &[&str]| {
        let mut cmd = machine.witm(&[&["icanhaz"], args].concat());
        cmd.env("PLUGINS_ICANHAZ", "auto");
        run_command(cmd)
    };

    let (status, out) = witm_icanhaz(&["identity"]).await;
    assert!(
        status.success(),
        "`witm icanhaz identity` failed:\n{out}\n{}",
        proxy.output()
    );
    let identity = std::fs::read_to_string(machine.root().join("icanhaz/identity.pub"))
        .expect("the child wrote its identity");
    assert!(
        out.contains(identity.trim()),
        "the child's identity is printed:\n{out}"
    );
    let socket = machine.root().join("icanhaz/icanhazd.sock");
    assert!(
        out.contains(&format!(
            "witm icanhaz: the daemon at unix:{}",
            socket.display()
        )),
        "it says which daemon, once:\n{out}"
    );

    let (status, out) = witm_icanhaz(&["grants", "list"]).await;
    assert!(
        status.success(),
        "`witm icanhaz grants list` failed:\n{out}\n{}",
        proxy.output()
    );
    // The command line's own failure is its exit status.
    let (status, _) = witm_icanhaz(&["no-such-subcommand"]).await;
    assert!(!status.success(), "icanhaz's failure is witm icanhaz's");
    proxy.stop().await;
}

/// A stored login does not stand in front of the operator token for this
/// instance's own proxy (critique of item 1, 8): a login is for other
/// machines. Here the login saved for the local proxy is stale (its token
/// refused), and `witm plugin add` still gets in, with the operator token.
#[tokio::test]
async fn a_stale_login_does_not_hide_the_operator_token() {
    let machine = Machine::new();
    let plugin = noop_plugin();
    let proxy = machine.start_proxy().await;
    let services: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(machine.root().join("services.json")).expect("services.json"),
    )
    .expect("services.json is JSON");
    let web = services["web"].as_str().expect("the web address");
    std::fs::write(
        machine.root().join("auth.json"),
        serde_json::json!({ "token": "a-login-that-expired", "server_url": format!("https://{web}") })
            .to_string(),
    )
    .expect("a stored login");
    let (status, out) = machine.run_to_end(&["plugin", "add", &plugin]).await;
    assert!(
        status.success() && !out.contains("falling back to direct DB access"),
        "`witm plugin add` reaches the proxy with the operator token:\n{out}\n{}",
        proxy.output()
    );
    proxy.stop().await;
}

/// A proxy killed outright leaves its token file behind; the next start
/// replaces it (critique of item 1, 10): the old token is refused, the file
/// holds the new one, and `witm plugin add` works.
#[tokio::test]
async fn after_a_sigkill_the_next_start_replaces_the_token() {
    let machine = Machine::new();
    let plugin = noop_plugin();
    let token_file = machine.root().join("operator.token");
    let proxy = machine.start_proxy().await;
    let old = std::fs::read_to_string(&token_file).expect("the proxy wrote its token");
    proxy.kill().await;
    assert_eq!(
        std::fs::read_to_string(&token_file).ok().as_deref(),
        Some(old.as_str()),
        "a killed proxy cannot remove its token"
    );
    // `start_proxy` waits for `services.json`, which the killed proxy left
    // too: gone, it says when the new one serves.
    std::fs::remove_file(machine.root().join("services.json")).expect("stale services.json");
    let proxy = machine.start_proxy().await;
    // The token is written just after `services.json`.
    let deadline = tokio::time::Instant::now() + READY;
    let new = loop {
        let now = std::fs::read_to_string(&token_file).unwrap_or_default();
        if !now.is_empty() && now != old {
            break now;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the new proxy did not replace the token within {READY:?}:\n{}",
            proxy.output()
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_ne!(new.trim(), old.trim());

    let (status, out) = machine
        .run_to_end(&["plugin", "add", &plugin, "--token", old.trim()])
        .await;
    assert!(
        !status.success() && out.contains("rejected the token"),
        "the killed proxy's token is refused:\n{out}"
    );
    let (status, out) = machine.run_to_end(&["plugin", "add", &plugin]).await;
    assert!(
        status.success() && !out.contains("falling back to direct DB access"),
        "`witm plugin add` reaches the new proxy:\n{out}\n{}",
        proxy.output()
    );
    proxy.stop().await;
}

/// A `witm run` refused for a bad value writes nothing (final pass, 1): it
/// used to save its options into `config.toml` (with the JWT secret it
/// generates) before the value was refused, and every later `witm run` on
/// the directory was refused with the same sentence.
#[tokio::test]
async fn a_refused_run_writes_nothing_and_the_next_run_starts() {
    let machine = Machine::new();
    let config = machine.root().join("config.toml");
    for refused in [
        &["--plugins-icanhaz", "embedded"][..],
        &["--plugin-breaker-failures", "0"][..],
    ] {
        let args = [
            &[
                "run",
                "--proxy-bind-addr",
                "127.0.0.1:0",
                "--web-bind-addr",
                "127.0.0.1:0",
            ][..],
            refused,
        ]
        .concat();
        let (status, out) = machine.run_to_end(&args).await;
        assert!(!status.success(), "{refused:?} is refused:\n{out}");
        let saved = std::fs::read_to_string(&config).unwrap_or_default();
        assert!(
            !saved.contains("embedded") && !saved.contains("breaker_failures = 0"),
            "{refused:?}: the refused value was saved:\n{saved}"
        );
    }
    let proxy = machine.start_proxy().await;
    proxy.stop().await;
    // A run that starts keeps its generated secret, and not its flags.
    let saved = std::fs::read_to_string(&config).expect("the secret is saved");
    assert!(saved.contains("jwt_secret"), "{saved}");
    assert!(
        !saved.contains("bind_addr") && !saved.contains("db_path"),
        "a run's options were saved:\n{saved}"
    );
}

/// A `config.toml` that already holds a refused value (written before the
/// fix) is named, with the key to remove.
#[tokio::test]
async fn a_refused_value_in_the_config_file_is_named() {
    let machine = Machine::new();
    std::fs::create_dir_all(machine.root()).expect("root");
    let config = machine.root().join("config.toml");
    std::fs::write(&config, "[config.plugins]\nbreaker_failures = 0\n").expect("config");
    let (status, out) = machine
        .run_to_end(&[
            "run",
            "--proxy-bind-addr",
            "127.0.0.1:0",
            "--web-bind-addr",
            "127.0.0.1:0",
        ])
        .await;
    assert!(!status.success(), "refused:\n{out}");
    assert!(
        out.contains("breaker_failures") && out.contains(&config.display().to_string()),
        "names the key and the file:\n{out}"
    );
}

/// A database recorded as `keychain`, opened by a process with no keychain
/// (a service at boot; here, no session bus): one error that says whose
/// keychain holds the key, why there is none, and the command that fixes
/// it; no second key, nothing changed. (Made here by rewriting the marker
/// of a key-file database: the keychain itself is not on this machine.)
#[tokio::test]
async fn a_keychain_recorded_database_with_no_keychain_fails_with_one_error() {
    let machine = Machine::new();
    let (status, out) = machine.run_to_end(&["plugin", "list"]).await;
    assert!(status.success(), "{out}");
    let root = machine.root();
    let key = std::fs::read(root.join("witmproxy.key")).expect("the key file");
    let db = std::fs::read(root.join("witmproxy.db")).expect("the database");
    std::fs::write(root.join("witmproxy.key-source"), "keychain\n").expect("the marker");
    for args in [&["plugin", "list"][..], &["db", "key", "show"][..]] {
        let (status, out) = machine.run_to_end(args).await;
        if args[0] == "db" {
            // `show` reads the record only.
            assert!(status.success() && out.contains("in the keychain"), "{out}");
            continue;
        }
        assert!(!status.success(), "{out}");
        assert_eq!(out.matches("Error:").count(), 1, "one error:\n{out}");
        for said in [
            "keychain of the session that created it",
            "no session bus",
            "witm db key move --to file",
        ] {
            assert!(out.contains(said), "{said}:\n{out}");
        }
    }
    let proxy_err = machine
        .witm(&[
            "run",
            "--proxy-bind-addr",
            "127.0.0.1:0",
            "--web-bind-addr",
            "127.0.0.1:0",
        ])
        .output()
        .await
        .expect("witm runs");
    let out = String::from_utf8_lossy(&proxy_err.stderr).into_owned()
        + &String::from_utf8_lossy(&proxy_err.stdout);
    assert!(!proxy_err.status.success(), "{out}");
    assert!(
        out.contains("keychain of the session that created it"),
        "{out}"
    );
    assert_eq!(
        std::fs::read(root.join("witmproxy.key")).expect("kept"),
        key
    );
    assert_eq!(std::fs::read(root.join("witmproxy.db")).expect("kept"), db);
    assert_eq!(machine.key_source(), "keychain", "the record untouched");
    let keys = std::fs::read_dir(&root)
        .expect("the root")
        .filter(|e| {
            e.as_ref()
                .is_ok_and(|e| e.file_name().to_string_lossy().ends_with(".key"))
        })
        .count();
    assert_eq!(keys, 1, "no second key file");
}

/// U7: one proxy per instance. A second `witm run` on a live instance,
/// with ports of its own free, is refused before it writes anything: one
/// sentence naming the instance's root and the running proxy's pid, the
/// first's `services.json` and operator token unchanged, and `witm plugin
/// add` (which opens the database while the proxy runs) still works. Once
/// the first stops, the next start succeeds; a `kill -9`'d holder leaves
/// no lock behind (the lock is the kernel's, gone with the process; the
/// pid in the file may be stale, and is only said).
#[tokio::test]
async fn a_second_run_on_a_live_instance_is_refused() {
    let machine = Machine::new();
    let plugin = noop_plugin();
    let proxy = machine.start_proxy().await;
    let pid = proxy.child.id().expect("the proxy runs");
    let token = machine.root().join("operator.token");
    let services = machine.root().join("services.json");
    let live_token = std::fs::read_to_string(&token).expect("the running proxy wrote its token");
    let live_services = std::fs::read_to_string(&services).expect("services.json");

    // Refused at once; one that started instead would run until stopped,
    // so it is given the generous start deadline and no more.
    let (status, out) = tokio::time::timeout(
        READY,
        machine.run_to_end(&[
            "run",
            "--proxy-bind-addr",
            "127.0.0.1:0",
            "--web-bind-addr",
            "127.0.0.1:0",
        ]),
    )
    .await
    .unwrap_or_else(|_| panic!("a second `witm run` started beside the first and kept running"));
    assert!(
        !status.success(),
        "a second `witm run` started beside the first:\n{out}"
    );
    let root = machine.root();
    let root = root.display();
    assert!(
        out.contains(&format!(
            "another witm proxy is running on the instance at {root} (pid {pid})"
        )),
        "the refusal names the root and the holder:\n{out}"
    );
    assert_eq!(
        std::fs::read_to_string(&token).ok().as_deref(),
        Some(live_token.as_str()),
        "the live proxy's token is where it was:\n{out}"
    );
    assert_eq!(
        std::fs::read_to_string(&services).ok().as_deref(),
        Some(live_services.as_str()),
        "the live proxy's services.json is where it was:\n{out}"
    );
    let (status, out) = machine.run_to_end(&["plugin", "add", &plugin]).await;
    assert!(
        status.success(),
        "`witm plugin add` works while the proxy runs:\n{out}\n{}",
        proxy.output()
    );

    // Stopped, the next start succeeds; killed, so does the one after.
    proxy.stop().await;
    let second = machine.start_proxy().await;
    second.kill().await;
    let third = machine.start_proxy().await;
    third.stop().await;
}
