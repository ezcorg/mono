// SPDX-License-Identifier: AGPL-3.0-only
//! The database key's source (`docs/agent-2026-11-13/install.md`, "Mission
//! 8: the database key"), in process, against an in-memory keychain
//! (`ezdb::MemoryKeychain`) in the process-wide seam: the real Secret
//! Service and the macOS Keychain are not on this machine.
//!
//! The fake starts with every service unreachable, so the other tests of
//! this binary, which expect no keychain, still see none; each test here
//! opens its own instance's service (`witmproxy@<test>`).

use std::path::Path;
use std::sync::Arc;

use super::{DbConfig, Instance, KeySourceChoice, choice_ignored, key_marker, resolve_key};

/// The process's fake keychain, installed once.
pub(crate) fn fake() -> Arc<ezdb::MemoryKeychain> {
    static FAKE: std::sync::OnceLock<Arc<ezdb::MemoryKeychain>> = std::sync::OnceLock::new();
    FAKE.get_or_init(|| {
        let fake = Arc::new(ezdb::MemoryKeychain::default());
        ezdb::set_keychain(fake.clone());
        fake
    })
    .clone()
}

/// An instance of this test's own, its keychain reachable or not.
fn instance_of(name: &str, reachable: bool) -> (Instance, String) {
    let instance = Instance::named(name).expect("a name");
    let app = instance.keychain_app();
    fake().reachable(&app, reachable);
    (instance, app)
}

fn db(dir: &Path, source: Option<&str>) -> DbConfig {
    DbConfig {
        db_path: dir.join("witmproxy.db"),
        db_password: None,
        db_key_source: source.map(str::to_string),
    }
}

fn marker(dir: &Path, app: &str) -> Option<String> {
    std::fs::read_to_string(key_marker(dir, app))
        .ok()
        .map(|m| m.trim().to_string())
}

/// A keychain item of `app`'s database, if any.
fn item(app: &str) -> Option<String> {
    use ezdb::Keychain as _;
    fake().get(app, "database").ok().flatten()
}

/// `auto` with a keychain reachable: the keychain, and no key file; the
/// probe left nothing behind; a second command (`run` after `plugin add`,
/// or the other way) opens the same key from the record.
#[test]
fn auto_with_a_keychain_reachable_uses_it_and_a_second_command_agrees() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (instance, app) = instance_of("dbkey-auto-reachable", true);
    let first = db(dir.path(), None)
        .resolve_password(&instance)
        .expect("a key");
    assert_eq!(marker(dir.path(), &app).as_deref(), Some("keychain"));
    assert_eq!(item(&app).as_deref(), Some(first.expose()));
    assert!(
        !dir.path().join(format!("{app}.key")).exists(),
        "no key file"
    );
    assert_eq!(
        fake().accounts(&app),
        vec!["database".to_string()],
        "no probe item left"
    );
    // The other command, with another choice even: the record decides.
    let second = db(dir.path(), Some("file"))
        .resolve_password(&instance)
        .expect("the same key");
    assert_eq!(first.expose(), second.expose());
}

/// `auto` with none reachable (the service at boot): the key file, said.
#[test]
fn auto_with_no_keychain_uses_the_key_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (instance, app) = instance_of("dbkey-auto-none", false);
    let key = db(dir.path(), None)
        .resolve_password(&instance)
        .expect("a key");
    assert_eq!(marker(dir.path(), &app).as_deref(), Some("file"));
    let file = std::fs::read_to_string(dir.path().join(format!("{app}.key"))).expect("the file");
    assert_eq!(file.trim(), key.expose());
    assert_eq!(item(&app), None);
}

/// `file` with a keychain reachable: the file; `keychain` with none: an
/// error naming `--db-key-source file`, nothing created.
#[test]
fn an_explicit_choice_is_kept_or_refused() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (instance, app) = instance_of("dbkey-explicit-file", true);
    db(dir.path(), Some("file"))
        .resolve_password(&instance)
        .expect("a key");
    assert_eq!(marker(dir.path(), &app).as_deref(), Some("file"));
    assert_eq!(item(&app), None, "not the keychain");

    let dir = tempfile::tempdir().expect("tempdir");
    let (instance, app) = instance_of("dbkey-explicit-keychain", false);
    let err = db(dir.path(), Some("keychain"))
        .resolve_password(&instance)
        .expect_err("refused");
    assert!(
        format!("{err:#}").contains("--db-key-source file"),
        "{err:#}"
    );
    assert_eq!(marker(dir.path(), &app), None, "no marker");
    assert!(
        !dir.path().join(format!("{app}.key")).exists(),
        "no key file"
    );

    let err = db(dir.path(), Some("vault"))
        .resolve_password(&instance)
        .expect_err("refused");
    assert!(
        format!("{err:#}").contains("auto, keychain, file"),
        "{err:#}"
    );
}

/// A database recorded as `keychain`, opened where no keychain is
/// reachable: the one error (whose keychain, why, the command that fixes
/// it), no second key, no file, the record untouched.
#[test]
fn a_keychain_recorded_database_with_no_keychain_is_one_error() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (instance, app) = instance_of("dbkey-recorded-gone", true);
    let key = db(dir.path(), Some("keychain"))
        .resolve_password(&instance)
        .expect("a key");
    std::fs::write(dir.path().join("witmproxy.db"), b"the database").expect("a db");
    fake().reachable(&app, false);
    for choice in [None, Some("file"), Some("auto")] {
        let err = db(dir.path(), choice)
            .resolve_password(&instance)
            .expect_err("refused");
        let err = format!("{err:#}");
        assert!(
            err.contains("keychain of the session that created it"),
            "{err}"
        );
        assert!(err.contains("witm db key move --to file"), "{err}");
        assert!(err.contains("cannot reach a keychain"), "{err}");
    }
    assert!(
        !dir.path().join(format!("{app}.key")).exists(),
        "no second key"
    );
    assert_eq!(marker(dir.path(), &app).as_deref(), Some("keychain"));
    assert_eq!(
        std::fs::read(dir.path().join("witmproxy.db")).expect("the db"),
        b"the database"
    );
    fake().reachable(&app, true);
    assert_eq!(item(&app).as_deref(), Some(key.expose()), "still there");
}

/// Commands racing on an empty directory agree on one key, under each
/// source (H2's test, in process: threads).
#[test]
fn racing_commands_agree_under_each_source() {
    for (name, choice, reachable) in [
        ("dbkey-race-file", KeySourceChoice::File, true),
        ("dbkey-race-keychain", KeySourceChoice::Keychain, true),
        ("dbkey-race-auto-none", KeySourceChoice::Auto, false),
    ] {
        for _round in 0..4 {
            let dir = tempfile::tempdir().expect("tempdir");
            let (_instance, app) = instance_of(name, reachable);
            {
                use ezdb::Keychain as _;
                let _ = fake().delete(&app, "database");
            }
            let keys: Vec<String> = std::thread::scope(|scope| {
                let handles: Vec<_> = (0..6)
                    .map(|_| {
                        let (dir, app) = (dir.path(), app.clone());
                        scope.spawn(move || {
                            resolve_key(dir, &dir.join("witmproxy.db"), &app, choice)
                                .expect("a key")
                                .expose()
                                .to_string()
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .map(|h| h.join().expect("joined"))
                    .collect()
            });
            assert!(keys.windows(2).all(|w| w[0] == w[1]), "{name}: one key");
        }
    }
}

/// Critique A 1: a keychain that never answers a read (waiting on a
/// prompt, as a login keychain read by a service at boot can) is the one
/// error within the bound, not a start that hangs.
#[test]
fn a_keychain_read_that_never_answers_is_the_one_error() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (instance, app) = instance_of("dbkey-stalled-read", true);
    db(dir.path(), Some("keychain"))
        .resolve_password(&instance)
        .expect("a key");
    std::fs::write(dir.path().join("witmproxy.db"), b"the database").expect("a db");
    fake().stall_reads(&app, true);
    let started = std::time::Instant::now();
    let err = db(dir.path(), None)
        .resolve_password(&instance)
        .expect_err("refused");
    fake().stall_reads(&app, false);
    assert!(
        started.elapsed() < std::time::Duration::from_secs(30),
        "bounded"
    );
    let err = format!("{err:#}");
    assert!(
        err.contains("keychain of the session that created it"),
        "{err}"
    );
    assert!(err.contains("did not answer"), "{err}");
}

/// Critique A 1: `witm service install` provisions in the installing
/// session, which may reach a keychain the service at boot cannot: it
/// creates a new database's key in the file unless `--db-key-source`
/// says otherwise.
#[test]
fn a_service_install_creates_the_key_in_the_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (instance, app) = instance_of("dbkey-service-install", true);
    let mut config = crate::config::AppConfig {
        db: db(dir.path(), None),
        ..Default::default()
    };
    assert!(
        crate::cli::service::for_a_service(&mut config),
        "said: the file"
    );
    config.db.resolve_password(&instance).expect("a key");
    assert_eq!(marker(dir.path(), &app).as_deref(), Some("file"));
    assert_eq!(item(&app), None, "not the keychain");
    // An explicit choice stands.
    let mut config = crate::config::AppConfig {
        db: db(dir.path(), Some("keychain")),
        ..Default::default()
    };
    assert!(!crate::cli::service::for_a_service(&mut config));
    assert_eq!(config.db.db_key_source.as_deref(), Some("keychain"));
}

/// Critique A 11: an empty or unknown marker is an error that says what a
/// marker may hold, never advises a password, and makes no key.
#[test]
fn an_empty_or_unknown_marker_says_what_it_may_hold() {
    for (n, content) in ["", "vault\n"].into_iter().enumerate() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (instance, app) = instance_of(&format!("dbkey-marker-{n}"), false);
        std::fs::write(dir.path().join("witmproxy.db"), b"the database").expect("a db");
        std::fs::write(key_marker(dir.path(), &app), content).expect("a marker");
        let err = db(dir.path(), None)
            .resolve_password(&instance)
            .expect_err("refused");
        let err = format!("{err:#}");
        assert!(err.contains("`keychain` or `file`"), "{content:?}: {err}");
        assert!(
            !err.contains("DB_PASSWORD"),
            "{content:?}: no password advice: {err}"
        );
        assert!(
            !dir.path().join(format!("{app}.key")).exists(),
            "no key made"
        );
    }
}

/// Critique A 12: `--db-key-source` naming another source than the record
/// is said (naming `witm db key move`); the same source, or `auto`, is not.
#[test]
fn an_explicit_choice_against_the_record_is_said() {
    let said = choice_ignored(KeySourceChoice::Keychain, "file").expect("said");
    assert!(said.contains("witm db key move --to keychain"), "{said}");
    assert!(choice_ignored(KeySourceChoice::File, "file").is_none());
    assert!(choice_ignored(KeySourceChoice::Auto, "keychain").is_none());
}
