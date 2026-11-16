// SPDX-License-Identifier: AGPL-3.0-only
//! The `icanhaz` command line against a real daemon process:
//! `capability configure inference … kind=anthropic` types a bare value
//! by the declaration, and `kind=nonsense` is refused naming the values.
//!
//! Needs the shipped capability components built
//! (`src/apps/icanhaz/scripts/build-wasm.sh`), as the daemon serves them.
#![allow(clippy::panic, clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt as _, BufReader};

const DB_KEY: &str = "grants-daemon-test-key";

#[allow(dead_code)] // `url` and `identity`: for the operator tests to come.
struct Daemon {
    child: tokio::process::Child,
    url: String,
    /// `unix:<data dir>/icanhazd.sock`.
    unix: String,
    identity: ezcap::PublicKey,
}

/// Start `icanhazd` in `dir` with the echo model, knowing `applications`
/// by their keys, `extra` set in its environment last. The provider key a
/// developer's shell may hold is never passed on.
async fn start(
    dir: &Path,
    applications: &[(&str, &ezcap::Keypair)],
    extra: &[(&str, &str)],
) -> Daemon {
    let spec = applications
        .iter()
        .map(|(name, key)| format!("{name}={}", key.public()))
        .collect::<Vec<_>>()
        .join(",");
    let mut cmd = tokio::process::Command::new(env!("CARGO_BIN_EXE_icanhazd"));
    cmd.env("ICANHAZ_DATA_DIR", dir)
        .env("ICANHAZ_WS_BIND", "127.0.0.1:0")
        .env("ICANHAZ_WT_BIND", "none")
        .env("ICANHAZ_IROH", "0")
        .env("ICANHAZ_BROWSERS", "0")
        .env("ICANHAZ_CONSENT", "auto")
        .env("ICANHAZ_ECHO", "1")
        .env("ICANHAZ_DB_KEY", DB_KEY)
        .env("ICANHAZ_PAIRINGS", dir.join("pairings.json"))
        .env("ICANHAZ_HOSTS", dir.join("hosts.json"))
        .env("HOME", dir)
        .env_remove("ICANHAZ_ANTHROPIC_API_KEY")
        .env_remove("ICANHAZ_OPENAI_BASE_URL")
        .env(
            "ICANHAZ_CAPABILITIES_DIR",
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities"),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if !spec.is_empty() {
        cmd.env("ICANHAZ_APPLICATION", spec);
    }
    for (name, value) in extra {
        cmd.env(name, value);
    }
    let mut child = cmd.spawn().expect("icanhazd starts");
    let stdout = child.stdout.take().expect("piped");
    let mut lines = BufReader::new(stdout).lines();
    let ready = tokio::time::timeout(Duration::from_secs(120), async {
        while let Some(line) = lines.next_line().await.expect("read stdout") {
            if let Some(rest) = line.strip_prefix("ICANHAZ_READY ") {
                return rest.to_string();
            }
        }
        panic!("icanhazd exited before it was ready");
    })
    .await
    .expect("icanhazd ready within two minutes");
    // Keep draining stdout so the daemon never blocks on a full pipe.
    tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    let (endpoints, identity) = ready.split_once(" identity=").expect("ready line");
    let url = endpoints
        .split_whitespace()
        .rfind(|e| e.starts_with("ws://"))
        .expect("a ws:// endpoint");
    let unix = endpoints
        .split_whitespace()
        .find(|e| e.starts_with("unix:"))
        .expect("a unix: endpoint in the data directory")
        .to_string();
    Daemon {
        child,
        url: url.to_string(),
        unix,
        identity: identity.parse().expect("identity"),
    }
}

/// What the command line printed, both streams.
struct Ran {
    ok: bool,
    stdout: String,
    stderr: String,
}

/// The command line against `daemon` (an address), every output kept in
/// `seen` for the no-token check.
fn icanhaz(daemon: &str, args: &[&str], seen: &mut String) -> Ran {
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_icanhaz"))
        .args(args)
        .arg("--daemon")
        .arg(daemon)
        .env_remove("ICANHAZ_ANTHROPIC_API_KEY")
        .output()
        .expect("icanhaz runs");
    let ran = Ran {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    };
    seen.push_str(&ran.stdout);
    seen.push_str(&ran.stderr);
    ran
}

/// The bug the brief names: `capability configure … kind=anthropic` failed
/// ("not a valid value for `kind`") because a bare value was sent as text
/// to a select field. Against the real declared `inference` configuration.
#[tokio::test(flavor = "multi_thread")]
async fn a_bare_value_takes_its_declared_type() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut daemon = start(dir.path(), &[], &[]).await;
    let mut seen = String::new();
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind=anthropic",
            "base_url=http://127.0.0.1:9",
            "api_key=sk-test-not-a-key",
            "models=claude-haiku-5-5",
        ],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let ran = icanhaz(
        &daemon.unix,
        &["capability", "settings", "inference"],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    assert!(
        ran.stdout
            .lines()
            .any(|l| l.starts_with("spare\tkind") && l.contains("anthropic")),
        "{}",
        ran.stdout
    );
    assert!(!ran.stdout.contains("sk-test"), "a secret was shown");
    // A value the select does not admit: refused, naming what it admits.
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind=nonsense",
        ],
        &mut seen,
    );
    assert!(!ran.ok);
    for value in ["openai", "anthropic", "echo"] {
        assert!(ran.stderr.contains(value), "{}", ran.stderr);
    }
    // The explicit form still works, and is checked by the daemon, which
    // names the values too.
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind:select=openai",
            "models=local-model",
        ],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind:select=nonsense",
        ],
        &mut seen,
    );
    assert!(
        !ran.ok && ran.stderr.contains("anthropic"),
        "{}",
        ran.stderr
    );
    daemon.child.kill().await.expect("stop icanhazd");
}
