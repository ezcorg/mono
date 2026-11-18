// SPDX-License-Identifier: AGPL-3.0-only
//! `--plugins-icanhaz auto` (`docs/agent-2026-11-13/modes.md`, "Mission 7",
//! "What tests must show"): what it resolves to with nothing, with only a
//! binary, with a user's daemon in a temporary home (bound, then the same
//! home with the daemon stopped), with a user's daemon that fails each
//! check; and the mission-6 grants body under `auto` resolved both ways.
//!
//! Every test names a temporary icanhaz home and its own `PATH`
//! (`StartOverrides`), so none reads the developer's `~/.icanhaz` or finds
//! an `icanhazd` it did not name.

use std::ffi::OsStr;
use std::path::Path;

use super::*;
use crate::plugins::icanhaz_auto::{self, Resolved, Search};
use crate::plugins::icanhaz_daemon::Daemon;

/// `auto`, the child's binary named or not.
fn auto(bin: Option<PathBuf>) -> IcanhazOptions {
    IcanhazOptions {
        mode: Some("auto".to_string()),
        bin,
        ..Default::default()
    }
}

/// The overrides of every test here: the store key, a temporary home, an
/// empty `PATH`.
fn at(home: &Path) -> StartOverrides {
    StartOverrides {
        home: Some(home.to_path_buf()),
        path: Some("".into()),
        ..overrides()
    }
}

/// What `auto` resolves to for `home` and `root` now.
async fn resolve(home: &Path, root: &Path, bin: Option<&Path>) -> icanhaz_auto::Resolution {
    icanhaz_auto::resolve(&Search {
        home,
        instance_root: root,
        child_dir: &root.join("icanhaz"),
        bin,
        path: Some(OsStr::new("")),
    })
    .await
    .expect("resolves")
}

#[tokio::test]
async fn auto_with_nothing_starts_without_icanhaz_and_says_so_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let resolution = resolve(&home, &root, None).await;
    assert_eq!(resolution.to, Resolved::None);
    assert_eq!(resolution.warnings.len(), 1, "{:?}", resolution.warnings);
    assert!(
        resolution.warnings[0].contains("--plugins-icanhaz-bin"),
        "names the ways out: {:?}",
        resolution.warnings
    );
    let running = icanhaz::start_with(&auto(None), &root, &at(&home))
        .await
        .expect("witm starts");
    assert!(running.is_none(), "as `off`");
}

#[tokio::test]
async fn auto_with_only_a_binary_starts_a_child() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .expect("icanhazd starts")
        .expect("not none");
    let resolution = running.resolution.clone().expect("auto");
    assert!(
        matches!(resolution.to, Resolved::Child { bin: Some(_) }),
        "{resolution:?}"
    );
    assert!(resolution.warnings.is_empty(), "{:?}", resolution.warnings);
    assert!(matches!(running.daemon, Some(Daemon::Child(_))));
    running.daemon.expect("a child").stop().await;
}

#[tokio::test]
async fn embedded_is_refused_naming_child() {
    let dir = tempfile::tempdir().expect("tempdir");
    let options = IcanhazOptions {
        mode: Some("embedded".to_string()),
        ..Default::default()
    };
    let err = icanhaz::start_with(&options, dir.path(), &at(&dir.path().join("home")))
        .await
        .err()
        .expect("refused");
    assert!(format!("{err:#}").contains("use `child`"), "{err:#}");
}

/// A user's daemon in a temporary home: `auto` binds to it (no child, even
/// with a binary at hand), its pin is recorded, and a plugin's grants are
/// held there. Then the same home with the daemon stopped: still the user's
/// daemon (an outage), the plugin served from witmproxy's saved copy, and
/// no child started.
#[tokio::test]
async fn auto_binds_to_the_users_daemon_and_stays_bound_when_it_stops() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let daemon = tray_daemon(&home).await;
    let socket = icanhaz_client::home::socket_in(&home);
    assert_eq!(daemon.ready().unix.as_deref(), Some(socket.as_path()));
    let options = auto(Some(icanhazd()));
    let running = icanhaz::start_with(&options, &root, &at(&home))
        .await
        .expect("bound")
        .expect("not none");
    assert_eq!(
        running.resolution.as_ref().map(|r| r.to.clone()),
        Some(Resolved::UserDaemon {
            socket: socket.clone(),
            recorded: false
        })
    );
    assert!(running.daemon.is_none(), "no child");
    let pins = std::fs::read_to_string(root.join(icanhaz::PINS_FILE)).expect("pinned");
    assert!(
        pins.contains(&daemon.ready().identity.to_string()),
        "the proved identity is recorded for the well-known socket: {pins}"
    );
    // A plugin's grants, held at the user's daemon and saved.
    let (db, _db_dir) = create_db().await;
    let registry_over = |icanhaz: Icanhaz| {
        let mut registry =
            PluginRegistry::new(db.clone(), Runtime::try_default().expect("runtime"))
                .expect("registry");
        registry.set_icanhaz(Some(icanhaz));
        registry
    };
    let first = registry_over(running.icanhaz.clone());
    let id = install(&first, &test_component_path().expect("built"), false).await;
    let subject = first.plugins().get(&id).expect("installed").subject();
    first.mirror().expect("a mirror").save().await;
    drop(first);
    drop(running);
    daemon.stop().await;

    // The same home, the daemon stopped: the recorded pin makes it the
    // user's daemon still, and its absence an outage.
    let resolution = resolve(&home, &root, Some(&icanhazd())).await;
    assert_eq!(
        resolution.to,
        Resolved::UserDaemon {
            socket: socket.clone(),
            recorded: true
        }
    );
    let running = icanhaz::start_with(&options, &root, &at(&home))
        .await
        .expect("an outage is not a failed start")
        .expect("not none");
    assert!(running.daemon.is_none(), "no child started");
    assert!(
        !root.join("icanhaz").join("icanhaz.db").exists(),
        "no child's store either"
    );
    let again = registry_over(running.icanhaz.clone());
    again.load_plugins().await.expect("loaded");
    assert!(again.load_saved_grants().await.expect("loaded") > 0);
    assert!(
        again
            .mirror()
            .expect("a mirror")
            .enforces(&subject, &CapabilityKind::LocalStorage),
        "the plugin is served from the saved copy"
    );
}

/// A user's daemon whose socket or home fails a check, or whose identity
/// file names another key: each refused with its sentence, and a child
/// started in its place (in witmproxy's own `0700` directory, trusting
/// nothing of the path that failed).
#[cfg(unix)]
#[tokio::test]
async fn a_users_daemon_that_fails_a_check_is_refused_and_a_child_starts() {
    use std::os::unix::fs::PermissionsExt as _;
    let chmod = |path: &Path, mode: u32| {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
    };
    let another = ezcap::Keypair::generate().expect("a key").public();
    type Spoil = Box<dyn Fn(&Path)>;
    let cases: [(&str, Spoil, &str); 3] = [
        (
            "a socket with group access",
            Box::new(move |home| chmod(&icanhaz_client::home::socket_in(home), 0o660)),
            "gives its group or others access",
        ),
        (
            "a home writable by others",
            Box::new(move |home| chmod(home, 0o707)),
            "writable by group or others",
        ),
        (
            "an identity file naming another key",
            Box::new(move |home| {
                std::fs::write(home.join("identity.pub"), another.to_string()).expect("write")
            }),
            "does not prove the identity",
        ),
    ];
    for (what, spoil, sentence) in cases {
        let dir = tempfile::tempdir().expect("tempdir");
        let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
        let daemon = tray_daemon(&home).await;
        spoil(&home);
        let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
            .await
            .unwrap_or_else(|e| panic!("{what}: witm starts: {e:#}"))
            .expect("not none");
        let resolution = running.resolution.clone().expect("auto");
        assert!(
            matches!(resolution.to, Resolved::Child { bin: Some(_) }),
            "{what}: {resolution:?}"
        );
        assert_eq!(resolution.warnings.len(), 1, "{what}: {resolution:?}");
        assert!(
            resolution.warnings[0].contains(sentence),
            "{what}: {:?}",
            resolution.warnings
        );
        assert!(
            matches!(running.daemon, Some(Daemon::Child(_))),
            "{what}: a child"
        );
        assert!(
            !std::fs::read_to_string(root.join(icanhaz::PINS_FILE))
                .unwrap_or_default()
                .contains(&daemon.ready().identity.to_string()),
            "{what}: nothing recorded for the daemon that failed"
        );
        running.daemon.expect("a child").stop().await;
        daemon.stop().await;
    }
}

/// `auto` resolved to the user's daemon, as an [`Under`]: the daemon is the
/// stand-in tray in a temporary home.
async fn under_auto_users_daemon() -> Under {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let daemon = tray_daemon(&home).await;
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .expect("bound")
        .expect("not none");
    assert!(running.daemon.is_none(), "the user's daemon, not a child");
    let unix = unix_of(daemon.ready());
    let key = icanhaz::application_key(&root).expect("witmproxy's key");
    let tray = || {
        Client::Mux(
            MuxClient::authenticated(
                &unix,
                Session::new(APPLICATION, key.clone(), FixedPin(daemon.ready().identity)),
            )
            .expect("url"),
        )
    };
    Under {
        icanhaz: running.icanhaz,
        tray: tray(),
        grants: TrayGrants::Wire(tray()),
        stranger: Some(Client::mux(&unix).expect("url")),
        ws: None,
        configure: Configure::Wire(Client::mux(&unix).expect("url")),
        pid: None,
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: dir,
    }
}

/// `auto` resolved to a child (no user's daemon, the binary named), as an
/// [`Under`].
async fn under_auto_child() -> Under {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .expect("icanhazd starts")
        .expect("not none");
    let daemon = running.daemon.expect("a child");
    let ready = daemon.ready().clone();
    let pid = match &daemon {
        Daemon::Child(child) => child.pid(),
    };
    Under {
        icanhaz: running.icanhaz,
        tray: as_witmproxy(&root, &ready),
        grants: TrayGrants::Wire(as_witmproxy(&root, &ready)),
        stranger: Some(Client::mux(&unix_of(&ready)).expect("url")),
        ws: None,
        configure: Configure::Wire(Client::mux(&unix_of(&ready)).expect("url")),
        pid,
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: dir,
    }
}

#[tokio::test]
async fn grants_are_held_under_auto_resolved_to_the_users_daemon() {
    the_daemon_holds_the_plugins_grants(under_auto_users_daemon().await, "auto: user's daemon")
        .await;
}

#[tokio::test]
async fn grants_are_held_under_auto_resolved_to_a_child() {
    the_daemon_holds_the_plugins_grants(under_auto_child().await, "auto: child").await;
}

/// A `--plugins-icanhaz-bin` that is not a file is a failed start under
/// `auto`, as under `child` (critique A2): it used to fall through to
/// "none", and the operator who named a binary got no daemon and a line
/// about installing one.
#[tokio::test]
async fn a_named_binary_that_is_missing_is_a_failed_start() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let missing = dir.path().join("no-such-icanhazd");
    let err = icanhaz::start_with(&auto(Some(missing.clone())), &root, &at(&home))
        .await
        .err()
        .expect("a failed start");
    assert!(
        format!("{err:#}").contains(&missing.display().to_string()),
        "names the binary: {err:#}"
    );
    // A directory where the binary should be is no better.
    let err = icanhaz::start_with(&auto(Some(dir.path().to_path_buf())), &root, &at(&home))
        .await
        .err()
        .expect("a failed start");
    assert!(
        format!("{err:#}").contains("--plugins-icanhaz-bin"),
        "{err:#}"
    );
}

/// "Never down" does not depend on how the home is spelled (critique A3):
/// the pin is keyed by the canonical home joined with the socket's name, so
/// a pin recorded under one spelling is found under another (`x/../home`,
/// a symlink to it), and `auto` treats the daemon as the user's (an outage,
/// here: none runs) instead of starting a child.
#[cfg(unix)]
#[tokio::test]
async fn a_pin_recorded_under_one_spelling_of_the_home_is_found_under_another() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).expect("home");
    // A daemon's home as it leaves it (else, its identity file absent, the
    // daemon would be gone and `auto` step down: `modes.md`, "Mission 8").
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).expect("chmod");
        let identity = home.join(icanhaz_client::session::IDENTITY_FILE);
        std::fs::write(&identity, "a daemon's key").expect("identity");
        std::fs::set_permissions(&identity, std::fs::Permissions::from_mode(0o600)).expect("chmod");
    }
    std::fs::create_dir_all(dir.path().join("x")).expect("x");
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(&home, &link).expect("symlink");
    let dotted = dir.path().join("x").join("..").join("home");
    let identity = ezcap::Keypair::generate().expect("a key").public();
    let spellings = [home.clone(), dotted, link];
    for recorded_as in &spellings {
        let _ = std::fs::remove_file(root.join(icanhaz::PINS_FILE));
        std::fs::create_dir_all(&root).expect("root");
        let url = format!(
            "unix:{}",
            icanhaz_client::home::socket_in(recorded_as).display()
        );
        icanhaz::PinFile::new(&root, &url)
            .expect("pins")
            .set(&identity)
            .expect("pinned");
        for found_as in &spellings {
            let resolution = resolve(found_as, &root, Some(&icanhazd())).await;
            assert!(
                matches!(resolution.to, Resolved::UserDaemon { recorded: true, .. }),
                "recorded as {}, found as {}: {resolution:?}",
                recorded_as.display(),
                found_as.display()
            );
        }
    }
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&spellings[2]))
        .await
        .expect("an outage is not a failed start")
        .expect("not none");
    assert!(running.daemon.is_none(), "no child started");
}

/// A relative icanhaz home is not trusted: what it names depends on the
/// directory witm was started in (critique A3).
#[tokio::test]
async fn a_relative_home_is_not_trusted() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let resolution = resolve(Path::new("relative/.icanhaz"), &root, None).await;
    assert_eq!(resolution.to, Resolved::None, "{resolution:?}");
    assert!(
        resolution
            .warnings
            .iter()
            .any(|w| w.contains("is relative")),
        "{:?}",
        resolution.warnings
    );
}

/// The outage path never deletes the saved grants on an identity it cannot
/// read (critique A11). A child ran here, its plugins' grants were saved;
/// then the binary is gone (an outage) and the child's `identity.pub`
/// cannot be read: the restore is skipped and said, and the saved copy is
/// kept (it used to be discarded as "another daemon's", the unread
/// identity being `""`). With the file readable again, the copy serves.
#[cfg(unix)]
#[tokio::test]
async fn an_unreadable_identity_on_an_outage_keeps_the_saved_grants() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let (db, _db_dir) = create_db().await;
    let registry_over = |icanhaz: Icanhaz| {
        let mut registry =
            PluginRegistry::new(db.clone(), Runtime::try_default().expect("runtime"))
                .expect("registry");
        registry.set_icanhaz(Some(icanhaz));
        registry
    };
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .expect("icanhazd starts")
        .expect("not none");
    let first = registry_over(running.icanhaz.clone());
    install(&first, &test_component_path().expect("built"), false).await;
    first.mirror().expect("a mirror").save().await;
    drop(first);
    running.daemon.expect("a child").stop().await;
    let saved = || async {
        let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM icanhaz_mirror")
            .fetch_one(&db.pool)
            .await
            .expect("count");
        n
    };
    let before = saved().await;
    assert!(before > 0, "the child's grants were saved");

    // The outage, with the identity file closed to this uid's checks
    // (writable by others: not trusted).
    let identity = root
        .join("icanhaz")
        .join(icanhaz_client::session::IDENTITY_FILE);
    let mode = std::fs::metadata(&identity)
        .expect("the child wrote it")
        .permissions()
        .mode();
    std::fs::set_permissions(&identity, std::fs::Permissions::from_mode(0o666)).expect("chmod");
    let outage = icanhaz::start_with(&auto(None), &root, &at(&home))
        .await
        .expect("an outage is not a failed start")
        .expect("not none");
    let again = registry_over(outage.icanhaz.clone());
    again.load_plugins().await.expect("loaded");
    assert_eq!(
        again
            .load_saved_grants()
            .await
            .expect("skipped, not an error"),
        0,
        "nothing restored under an unknown identity"
    );
    assert_eq!(saved().await, before, "the saved copy is kept");
    drop(again);

    // Readable again: the copy serves.
    std::fs::set_permissions(&identity, std::fs::Permissions::from_mode(mode)).expect("chmod");
    let outage = icanhaz::start_with(&auto(None), &root, &at(&home))
        .await
        .expect("an outage is not a failed start")
        .expect("not none");
    let last = registry_over(outage.icanhaz.clone());
    last.load_plugins().await.expect("loaded");
    assert!(last.load_saved_grants().await.expect("loaded") > 0);
}

// ==============================================================================
// The never-down rows (critique A10)
// ==============================================================================

/// A child's store and no binary: an outage, not `off`. witm starts, with
/// a client that fails every call (the saved copy serves), and says it.
#[tokio::test]
async fn a_childs_store_without_a_binary_is_an_outage_not_off() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    std::fs::create_dir_all(root.join("icanhaz")).expect("child dir");
    std::fs::write(root.join("icanhaz").join("icanhaz.db"), b"").expect("a child's store");
    let resolution = resolve(&home, &root, None).await;
    assert_eq!(
        resolution.to,
        Resolved::Child { bin: None },
        "{resolution:?}"
    );
    assert!(
        resolution.warnings.iter().any(|w| w.contains("outage")),
        "{:?}",
        resolution.warnings
    );
    let running = icanhaz::start_with(&auto(None), &root, &at(&home))
        .await
        .expect("an outage is not a failed start")
        .expect("not none: an outage keeps the client");
    assert!(running.daemon.is_none(), "nothing to start");
}

/// A stale socket (its daemon gone: connection refused) is no daemon: the
/// rest of the table runs, here a child.
#[cfg(unix)]
#[tokio::test]
async fn a_stale_socket_is_no_daemon_and_a_child_starts() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    std::fs::create_dir_all(&home).expect("home");
    std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).expect("chmod");
    let identity = home.join(icanhaz_client::session::IDENTITY_FILE);
    let key = ezcap::Keypair::generate().expect("a key").public();
    std::fs::write(&identity, key.to_string()).expect("identity");
    std::fs::set_permissions(&identity, std::fs::Permissions::from_mode(0o600)).expect("chmod");
    let socket = icanhaz_client::home::socket_in(&home);
    drop(std::os::unix::net::UnixListener::bind(&socket).expect("a socket"));
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).expect("chmod");
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .expect("witm starts")
        .expect("not none");
    let resolution = running.resolution.clone().expect("auto");
    assert!(
        matches!(resolution.to, Resolved::Child { bin: Some(_) }),
        "{resolution:?}"
    );
    assert!(resolution.reason.contains("stale"), "{resolution:?}");
    running.daemon.expect("a child").stop().await;
}

/// A recorded pin, and the daemon at the socket answers as another
/// identity: refused, said, and neither a child started nor the pin given
/// up (the operator steps down with `off` or `child`, never witm).
#[tokio::test]
async fn a_recorded_pin_answered_by_another_identity_is_refused_without_a_child() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let daemon = tray_daemon(&home).await;
    std::fs::create_dir_all(&root).expect("root");
    let before = ezcap::Keypair::generate().expect("a key").public();
    let url = format!("unix:{}", icanhaz_client::home::socket_in(&home).display());
    icanhaz::PinFile::new(&root, &url)
        .expect("pins")
        .set(&before)
        .expect("pinned");
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .expect("a refusal of a recorded daemon is said, not a failed start")
        .expect("not none");
    assert!(
        matches!(
            running.resolution.as_ref().map(|r| &r.to),
            Some(Resolved::UserDaemon { recorded: true, .. })
        ),
        "{:?}",
        running.resolution
    );
    assert!(running.daemon.is_none(), "no child behind its back");
    assert_eq!(
        icanhaz::PinFile::new(&root, &url)
            .expect("pins")
            .recorded()
            .expect("readable"),
        Some(before),
        "the recorded pin stands"
    );
    daemon.stop().await;
}

/// A pin store that cannot be read is a failed start: guessing past it
/// could start a child beside the user's daemon.
#[tokio::test]
async fn a_corrupt_pin_store_fails_the_start() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    std::fs::create_dir_all(&root).expect("root");
    std::fs::write(root.join(icanhaz::PINS_FILE), b"{ not json").expect("corrupt");
    let err = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .err()
        .expect("a failed start");
    assert!(format!("{err:#}").contains("pins"), "{err:#}");
}

/// The human at the user's daemon refuses witmproxy's registration: an
/// answer, not an absence. witm starts on that daemon, plugins hold
/// nothing there, and no child is started in its place.
#[tokio::test]
async fn the_human_refusing_registration_starts_no_child() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let daemon = ChildDaemon::start_with(
        &icanhazd(),
        &home,
        Some(crate::plugins::icanhaz_daemon::ANY_LOOPBACK_PORT),
        ConsentMode::Deny,
        None,
        &[
            ("ICANHAZ_DB_KEY", DB_KEY.into()),
            ("ICANHAZ_CONSENT", "deny".into()),
        ],
        crate::test_utils::EVENT_DEADLINE,
    )
    .await
    .expect("icanhazd starts");
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&home))
        .await
        .expect("a refusal is said, not a failed start")
        .expect("not none");
    assert!(
        matches!(
            running.resolution.as_ref().map(|r| &r.to),
            Some(Resolved::UserDaemon { .. })
        ),
        "{:?}",
        running.resolution
    );
    assert!(running.daemon.is_none(), "no child in its place");
    daemon.stop().await;
}

/// The identity `auto`'s probe read from the file beside the socket is the
/// one the session pins (critique A12): resolved once, not read a second
/// time when connecting, where a file replaced in between would be
/// believed.
#[tokio::test]
async fn the_probes_identity_is_the_pin() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let daemon = tray_daemon(&home).await;
    let resolution = resolve(&home, &root, None).await;
    assert_eq!(resolution.identity, Some(daemon.ready().identity));
    daemon.stop().await;
}

// ==============================================================================
// A daemon that is gone: `auto` steps down (`modes.md`, "Mission 8")
// ==============================================================================

/// [`at`], with witmproxy's database, as a proxy's start has it (where a
/// step down removes the old daemon's saved grants).
fn at_with(home: &Path, db: &crate::db::Db) -> StartOverrides {
    StartOverrides {
        db: Some(db.clone()),
        ..at(home)
    }
}

/// A user's daemon as a person runs it: `program` (a link to the built
/// `icanhazd`, so the test can delete it) serving `home`, not tied to a
/// parent, so it writes the install record.
async fn installed_daemon(home: &Path, program: &Path) -> ChildDaemon {
    ChildDaemon::start_with(
        program,
        home,
        Some(ANY_LOOPBACK_PORT),
        ConsentMode::Auto,
        None,
        &[
            ("ICANHAZ_DB_KEY", DB_KEY.into()),
            ("ICANHAZ_CONSENT", "auto".into()),
            // Not a child: lives on its own, as `icanhazd` in a unit.
            ("ICANHAZ_EXIT_WITH_PARENT", "0".into()),
        ],
        crate::test_utils::EVENT_DEADLINE,
    )
    .await
    .expect("icanhazd starts")
}

/// `icanhazd` under a name of the test's own in `dir`: a hard link (a copy
/// across file systems), which the test deletes as an uninstall would.
fn own_program(dir: &Path) -> PathBuf {
    let bin = dir.join("bin");
    std::fs::create_dir_all(&bin).expect("bin");
    let program = bin.join("icanhazd");
    if std::fs::hard_link(icanhazd(), &program).is_err() {
        std::fs::copy(icanhazd(), &program).expect("a copy of icanhazd");
    }
    program
}

/// How many grants witmproxy's saved copy holds.
async fn saved_rows(db: &crate::db::Db) -> i64 {
    let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM icanhaz_mirror")
        .fetch_one(&db.pool)
        .await
        .expect("count");
    n
}

/// The pin recorded for `home`'s socket in `root`.
fn pin_of(root: &Path, home: &Path) -> Option<ezcap::PublicKey> {
    let url = format!("unix:{}", icanhaz_client::home::socket_in(home).display());
    icanhaz::PinFile::new(root, &url)
        .expect("pins")
        .recorded()
        .expect("readable")
}

/// A registry over `icanhaz` and `db`.
fn registry_over(db: &crate::db::Db, icanhaz: Icanhaz) -> PluginRegistry {
    let mut registry = PluginRegistry::new(db.clone(), Runtime::try_default().expect("runtime"))
        .expect("registry");
    registry.set_icanhaz(Some(icanhaz));
    registry
}

/// Bound to the installed daemon in `home` (pin recorded, a plugin's
/// grants held there and saved), then the daemon stopped. Returns the
/// plugin's id and the daemon's identity.
async fn bind_then_stop(
    home: &Path,
    root: &Path,
    program: &Path,
    db: &crate::db::Db,
) -> (String, ezcap::PublicKey) {
    let daemon = installed_daemon(home, program).await;
    let identity = daemon.ready().identity;
    let running = icanhaz::start_with(&auto(Some(icanhazd())), root, &at_with(home, db))
        .await
        .expect("bound")
        .expect("not none");
    assert!(
        matches!(
            running.resolution.as_ref().map(|r| &r.to),
            Some(Resolved::UserDaemon {
                recorded: false,
                ..
            })
        ),
        "{:?}",
        running.resolution
    );
    let registry = registry_over(db, running.icanhaz.clone());
    let id = install(&registry, &test_component_path().expect("built"), false).await;
    registry.mirror().expect("a mirror").save().await;
    drop(registry);
    drop(running);
    daemon.stop().await;
    assert_eq!(pin_of(root, home), Some(identity), "pinned");
    assert!(saved_rows(db).await > 0, "its grants saved");
    (id, identity)
}

/// `icanhazd` run on its own writes the install record when it starts
/// serving (`0600`, naming the program it runs as) and rewrites it at the
/// next start; a child (witmproxy's own, tied to its parent) writes none,
/// in its directory or the home.
#[cfg(unix)]
#[tokio::test]
async fn icanhazd_writes_the_install_record_and_a_child_does_not() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let program = own_program(dir.path());
    let record_path = home.join(icanhaz_client::home::INSTALL_RECORD);
    let mut started = Vec::new();
    for _ in 0..2 {
        let daemon = installed_daemon(&home, &program).await;
        let record = icanhaz_client::home::read_install_record(&home)
            .expect("believed")
            .expect("written");
        assert_eq!(record.kind, "icanhazd");
        assert_eq!(record.programs.first(), Some(&program), "{record:?}");
        let mode = std::fs::metadata(&record_path)
            .expect("there")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        started.push(
            std::fs::metadata(&record_path)
                .expect("there")
                .modified()
                .expect("mtime"),
        );
        daemon.stop().await;
        assert!(record_path.exists(), "kept after it exits");
    }
    assert!(started[1] >= started[0], "rewritten at the next start");
    // A child, in a home of its own and in witmproxy's directory.
    let other = dir.path().join("other-home");
    let child_like = tray_daemon(&other).await;
    assert!(!other.join(icanhaz_client::home::INSTALL_RECORD).exists());
    child_like.stop().await;
    let running = icanhaz::start_with(
        &auto(Some(icanhazd())),
        &root,
        &at(&dir.path().join("no-home")),
    )
    .await
    .expect("a child starts")
    .expect("not none");
    assert!(matches!(running.daemon, Some(Daemon::Child(_))));
    assert!(
        !root
            .join("icanhaz")
            .join(icanhaz_client::home::INSTALL_RECORD)
            .exists()
    );
    running.daemon.expect("a child").stop().await;
}

/// Bound to a user's daemon, the daemon stopped, then gone: its program
/// deleted, or its `identity.pub`. The next start steps down: the warning
/// once (naming why), a child started, the pin and the saved copy removed.
/// The child holds nothing for the installed plugin at first; the start
/// then asks for it again (`rebind`, critique A 6), once.
#[cfg(unix)]
#[tokio::test]
async fn a_daemon_that_is_gone_is_stepped_down_from_to_a_child() {
    for case in ["program deleted", "identity deleted"] {
        let dir = tempfile::tempdir().expect("tempdir");
        let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
        let program = own_program(dir.path());
        let (db, _db_dir) = create_db().await;
        let (id, _identity) = bind_then_stop(&home, &root, &program, &db).await;
        let why = match case {
            "program deleted" => {
                std::fs::remove_file(&program).expect("uninstalled");
                program.display().to_string()
            }
            _ => {
                std::fs::remove_file(home.join(icanhaz_client::session::IDENTITY_FILE))
                    .expect("removed");
                "identity file".to_string()
            }
        };
        let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at_with(&home, &db))
            .await
            .unwrap_or_else(|e| panic!("{case}: witm starts: {e:#}"))
            .expect("not none");
        let resolution = running.resolution.clone().expect("auto");
        assert!(
            matches!(resolution.to, Resolved::Child { bin: Some(_) }),
            "{case}: {resolution:?}"
        );
        let stepped: Vec<&String> = resolution
            .warnings
            .iter()
            .filter(|w| w.contains("no longer installed"))
            .collect();
        assert_eq!(stepped.len(), 1, "{case}: said once: {resolution:?}");
        assert!(
            stepped[0].contains(&why),
            "{case}: says why: {}",
            stepped[0]
        );
        assert!(stepped[0].contains("do not carry over"), "{}", stepped[0]);
        assert!(matches!(running.daemon, Some(Daemon::Child(_))), "{case}");
        assert_eq!(pin_of(&root, &home), None, "{case}: the pin forgotten");
        assert_eq!(saved_rows(&db).await, 0, "{case}: the old copy removed");

        // On the child: the plugin loads holding nothing of the old
        // daemon's, and asked again (installed again) the child grants it.
        let registry = registry_over(&db, running.icanhaz.clone());
        registry.load_plugins().await.expect("loaded");
        assert_eq!(registry.load_saved_grants().await.expect("loads"), 0);
        crate::plugins::mirror::reconcile_once(
            registry.mirror().expect("a mirror"),
            &running.icanhaz,
        )
        .await
        .expect("the child answers");
        let subject = registry.plugins().get(&id).expect("installed").subject();
        let mirror = registry.mirror().expect("a mirror");
        assert!(
            !mirror.enforces(&subject, &CapabilityKind::LocalStorage),
            "{case}: nothing carried over"
        );
        // Critique A 6: the changed binding was recorded, and the start
        // asks the child for the plugin it holds nothing for, without
        // `plugin add`; once.
        assert!(crate::plugins::rebind::pending(&root), "{case}: recorded");
        let asked = crate::plugins::rebind::ask_again(&registry, &root)
            .await
            .expect("asked");
        assert_eq!(asked, vec![id.clone()], "{case}");
        assert!(
            mirror.enforces(&subject, &CapabilityKind::LocalStorage),
            "{case}: the child's grant, from the manifest"
        );
        assert!(!crate::plugins::rebind::pending(&root), "{case}: done");
        let again = crate::plugins::rebind::ask_again(&registry, &root)
            .await
            .expect("nothing to ask");
        assert!(again.is_empty(), "{case}: not asked twice");
        drop(registry);
        running.daemon.expect("a child").stop().await;
    }
}

/// The rows that are an outage, not a removal: the record's program
/// there; no record (a daemon from before it) with the identity there; a
/// malformed record, a record with group access, a home writable by
/// others (each said, once, with its reason). No child, the pin and the
/// saved copy kept.
#[cfg(unix)]
#[tokio::test]
async fn a_daemon_that_is_only_stopped_or_in_doubt_is_an_outage() {
    use std::os::unix::fs::PermissionsExt as _;
    let chmod = |path: &Path, mode: u32| {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
    };
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let program = own_program(dir.path());
    let (db, _db_dir) = create_db().await;
    let (_id, identity) = bind_then_stop(&home, &root, &program, &db).await;
    let saved = saved_rows(&db).await;
    let record_path = home.join(icanhaz_client::home::INSTALL_RECORD);
    let record = std::fs::read(&record_path).expect("the record");
    type Spoil = Box<dyn Fn()>;
    let (rp, hp) = (record_path.clone(), home.clone());
    let cases: Vec<(&str, Spoil, Option<&str>)> = vec![
        ("the program there", Box::new(|| {}), None),
        (
            "no record",
            Box::new({
                let rp = rp.clone();
                move || std::fs::remove_file(&rp).expect("rm")
            }),
            None,
        ),
        (
            "a malformed record",
            Box::new({
                let rp = rp.clone();
                move || std::fs::write(&rp, b"{ not a record").expect("w")
            }),
            Some("not an install record"),
        ),
        (
            "a record with group access",
            Box::new({
                let rp = rp.clone();
                move || chmod(&rp, 0o640)
            }),
            Some("group or others access"),
        ),
        (
            "a home writable by others",
            Box::new(move || chmod(&hp, 0o707)),
            Some("writable by group or others"),
        ),
    ];
    // The program deleted in every case but the first: only the doubt
    // stands between the start and a step down.
    for (n, (case, spoil, sentence)) in cases.into_iter().enumerate() {
        std::fs::write(&record_path, &record).expect("the record back");
        chmod(&record_path, 0o600);
        chmod(&home, 0o700);
        if n == 1 && program.exists() {
            std::fs::remove_file(&program).expect("uninstalled");
        }
        spoil();
        let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at_with(&home, &db))
            .await
            .unwrap_or_else(|e| panic!("{case}: witm starts: {e:#}"))
            .expect("not none");
        let resolution = running.resolution.clone().expect("auto");
        assert!(
            matches!(resolution.to, Resolved::UserDaemon { recorded: true, .. }),
            "{case}: {resolution:?}"
        );
        match sentence {
            None => assert!(resolution.warnings.is_empty(), "{case}: {resolution:?}"),
            Some(sentence) => {
                assert_eq!(resolution.warnings.len(), 1, "{case}: {resolution:?}");
                assert!(
                    resolution.warnings[0].contains(sentence)
                        && resolution.warnings[0].contains("outage"),
                    "{case}: {:?}",
                    resolution.warnings
                );
            }
        }
        assert!(running.daemon.is_none(), "{case}: no child");
        assert_eq!(pin_of(&root, &home), Some(identity), "{case}: pin kept");
        assert_eq!(saved_rows(&db).await, saved, "{case}: copy kept");
    }
    chmod(&home, 0o700);
}

/// Gone with no `icanhazd` in reach: no icanhaz, said (the step down and
/// the way out). Then the daemon installed and serving again: the next
/// start steps up to it (found by the probe, pinned afresh), as to any
/// daemon.
#[cfg(unix)]
#[tokio::test]
async fn gone_with_no_icanhazd_is_none_and_a_daemon_back_is_stepped_up_to() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let program = own_program(dir.path());
    let (db, _db_dir) = create_db().await;
    let (_id, identity) = bind_then_stop(&home, &root, &program, &db).await;
    std::fs::remove_file(&program).expect("uninstalled");
    let running = icanhaz::start_with(&auto(None), &root, &at_with(&home, &db))
        .await
        .expect("witm starts");
    assert!(running.is_none(), "as `off`");
    let resolution = icanhaz_auto::resolve(&Search {
        home: &home,
        instance_root: &root,
        child_dir: &root.join("icanhaz"),
        bin: None,
        path: Some(OsStr::new("")),
    })
    .await
    .expect("resolves");
    assert_eq!(
        resolution.to,
        Resolved::None,
        "no record left: {resolution:?}"
    );
    assert_eq!(pin_of(&root, &home), None);
    assert_eq!(saved_rows(&db).await, 0);

    // Installed again: the same home, the same key in its store.
    let program = own_program(dir.path());
    let daemon = installed_daemon(&home, &program).await;
    assert_eq!(daemon.ready().identity, identity);
    let running = icanhaz::start_with(&auto(None), &root, &at_with(&home, &db))
        .await
        .expect("bound")
        .expect("not none");
    assert!(
        matches!(
            running.resolution.as_ref().map(|r| &r.to),
            Some(Resolved::UserDaemon {
                recorded: false,
                ..
            })
        ),
        "stepped up to: {:?}",
        running.resolution
    );
    assert_eq!(pin_of(&root, &home), Some(identity), "pinned afresh");
    // The returning daemon serves what its own store holds: the plugin's
    // grants were made there and not revoked, so nothing is asked.
    let registry = registry_over(&db, running.icanhaz.clone());
    registry.load_plugins().await.expect("loaded");
    crate::plugins::mirror::reconcile_once(registry.mirror().expect("a mirror"), &running.icanhaz)
        .await
        .expect("held read");
    let asked = crate::plugins::rebind::ask_again(&registry, &root)
        .await
        .expect("nothing to ask");
    assert!(
        asked.is_empty(),
        "the returning daemon holds its grants: {asked:?}"
    );
    drop(registry);
    drop(running);
    daemon.stop().await;
}

/// A one-off command (`witm plugin add`, which serves nothing) does not
/// step down: an outage, said, and the pin and the copy kept for the
/// proxy's next start to decide.
#[cfg(unix)]
#[tokio::test]
async fn a_command_does_not_step_down() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let program = own_program(dir.path());
    let (db, _db_dir) = create_db().await;
    let (_id, identity) = bind_then_stop(&home, &root, &program, &db).await;
    let saved = saved_rows(&db).await;
    std::fs::remove_file(&program).expect("uninstalled");
    let running =
        icanhaz::start_serving(&auto(Some(icanhazd())), &root, &at_with(&home, &db), false)
            .await
            .expect("an outage is not a failed start")
            .expect("not none");
    let resolution = running.resolution.clone().expect("auto");
    assert!(
        matches!(resolution.to, Resolved::UserDaemon { recorded: true, .. }),
        "{resolution:?}"
    );
    assert!(
        resolution
            .warnings
            .iter()
            .any(|w| w.contains("no longer installed") && w.contains("next start")),
        "{resolution:?}"
    );
    assert!(running.daemon.is_none(), "no child");
    assert_eq!(pin_of(&root, &home), Some(identity));
    assert_eq!(saved_rows(&db).await, saved);
}

/// Critique A 3: a home that is a symlink whose target is missing (an
/// unmounted volume) changes the spelling the pin is keyed by. It used to
/// find no pin, probe "absent" and start a child with no word (whose
/// mirror then discards the saved grants as another daemon's). Now the
/// pin is looked up under the spelling it was recorded with too, and the
/// dangling link is a doubt: an outage, said, no child.
#[cfg(unix)]
#[tokio::test]
async fn a_home_behind_a_dangling_symlink_is_an_outage_not_a_child() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let volume = dir.path().join("volume");
    std::fs::create_dir_all(volume.join("home")).expect("the volume's home");
    let link = dir.path().join("home");
    std::os::unix::fs::symlink(volume.join("home"), &link).expect("a symlink");
    std::fs::create_dir_all(&root).expect("root");
    let identity = ezcap::Keypair::generate().expect("a key").public();
    let url = format!("unix:{}", icanhaz_client::home::socket_in(&link).display());
    icanhaz::PinFile::new(&root, &url)
        .expect("pins")
        .set(&identity)
        .expect("pinned while mounted");
    std::fs::remove_dir_all(&volume).expect("unmounted");
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at(&link))
        .await
        .expect("an outage is not a failed start")
        .expect("not none");
    let resolution = running.resolution.clone().expect("auto");
    assert!(
        matches!(resolution.to, Resolved::UserDaemon { recorded: true, .. }),
        "{resolution:?}"
    );
    assert!(running.daemon.is_none(), "no child");
    assert!(
        resolution
            .warnings
            .iter()
            .any(|w| w.contains("does not resolve")),
        "said: {resolution:?}"
    );
}

/// Critique A 8: a socket that is there and does not answer is something
/// there: an outage, never "gone", however its home reads. A listener that
/// never accepts and one that accepts and never speaks, each with a home
/// whose record names only a deleted program, which with no socket would
/// be a step down. (The 2 s timeout itself is not produced here: on Linux
/// a Unix `connect` completes into the backlog or fails at once.)
#[cfg(unix)]
#[tokio::test]
async fn a_socket_that_does_not_answer_is_an_outage_not_gone() {
    use std::os::unix::fs::PermissionsExt as _;
    for case in ["never accepts", "accepts and never speaks"] {
        let dir = tempfile::tempdir().expect("tempdir");
        let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
        std::fs::create_dir_all(&home).expect("home");
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).expect("chmod");
        let identity = ezcap::Keypair::generate().expect("a key").public();
        let file = home.join(icanhaz_client::session::IDENTITY_FILE);
        std::fs::write(&file, identity.to_string()).expect("identity");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).expect("chmod");
        let record = icanhaz_client::home::InstallRecord {
            version: icanhaz_client::home::INSTALL_RECORD_VERSION,
            programs: vec![dir.path().join("removed-icanhazd")],
            kind: "icanhazd".to_string(),
            started: 0,
        };
        let path = home.join(icanhaz_client::home::INSTALL_RECORD);
        std::fs::write(&path, serde_json::to_vec(&record).expect("encodes")).expect("record");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).expect("chmod");
        std::fs::create_dir_all(&root).expect("root");
        let socket = icanhaz_client::home::socket_in(&home);
        icanhaz::PinFile::new(&root, &format!("unix:{}", socket.display()))
            .expect("pins")
            .set(&identity)
            .expect("pinned");
        let listener = std::os::unix::net::UnixListener::bind(&socket).expect("a socket");
        if case == "accepts and never speaks" {
            listener.set_nonblocking(true).expect("nonblocking");
            let tokio_listener =
                tokio::net::UnixListener::from_std(listener.try_clone().expect("a clone"))
                    .expect("tokio listener");
            tokio::spawn(async move {
                let mut kept = Vec::new();
                while let Ok((stream, _)) = tokio_listener.accept().await {
                    kept.push(stream);
                }
            });
        }
        let resolution = resolve(&home, &root, Some(&icanhazd())).await;
        assert!(
            matches!(resolution.to, Resolved::UserDaemon { recorded: true, .. }),
            "{case}: {resolution:?}"
        );
        assert!(resolution.gone.is_none(), "{case}: not gone");
        drop(listener);
    }
}

/// Critique A 10: "copy first, pin last", with the process dying between
/// the two (the saved copy removed, the pin still there). The next start
/// still reads as bound to the gone daemon and finishes the step down: one
/// warning, a child, the pin forgotten; never a child beside a pin.
#[cfg(unix)]
#[tokio::test]
async fn a_step_down_cut_between_copy_and_pin_finishes_at_the_next_start() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let program = own_program(dir.path());
    let (db, _db_dir) = create_db().await;
    let (_id, identity) = bind_then_stop(&home, &root, &program, &db).await;
    std::fs::remove_file(&program).expect("uninstalled");
    // The first half of a step down, then the process is gone.
    crate::plugins::mirror::forget_saved(&db)
        .await
        .expect("the copy removed");
    assert_eq!(
        pin_of(&root, &home),
        Some(identity),
        "the pin survives the cut"
    );
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at_with(&home, &db))
        .await
        .expect("witm starts")
        .expect("not none");
    let resolution = running.resolution.clone().expect("auto");
    assert!(
        matches!(resolution.to, Resolved::Child { bin: Some(_) }),
        "{resolution:?}"
    );
    assert_eq!(
        resolution
            .warnings
            .iter()
            .filter(|w| w.contains("no longer installed"))
            .count(),
        1,
        "{resolution:?}"
    );
    assert_eq!(pin_of(&root, &home), None, "the step down finished");
    assert_eq!(saved_rows(&db).await, 0);
    running.daemon.expect("a child").stop().await;
}

/// Critique A 6, the step up: a data directory that ran a child with a
/// plugin installed binds to a user's daemon that appears. The binding
/// changed, so the start asks the new daemon (its human; here auto
/// consent) for the plugin it holds nothing for: once, not at every start.
/// A plugin the daemon holds anything for is not asked (the returning
/// daemon of `gone_with_no_icanhazd…` keeps its grants: see there).
#[cfg(unix)]
#[tokio::test]
async fn a_step_up_asks_the_new_daemon_once_for_what_it_holds_nothing_for() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (home, root) = (dir.path().join("home"), dir.path().join("witmproxy"));
    let (db, _db_dir) = create_db().await;
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at_with(&home, &db))
        .await
        .expect("a child")
        .expect("not none");
    let registry = registry_over(&db, running.icanhaz.clone());
    let id = install(&registry, &test_component_path().expect("built"), false).await;
    registry.mirror().expect("a mirror").save().await;
    // The first child of this directory recorded a change; nothing is held
    // for nothing: asking clears it without asking anything.
    let _ = crate::plugins::rebind::ask_again(&registry, &root).await;
    drop(registry);
    running.daemon.expect("a child").stop().await;
    assert!(!crate::plugins::rebind::pending(&root));

    let daemon = tray_daemon(&home).await;
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at_with(&home, &db))
        .await
        .expect("bound")
        .expect("not none");
    assert!(running.daemon.is_none(), "the user's daemon");
    assert!(
        crate::plugins::rebind::pending(&root),
        "the change is recorded"
    );
    let registry = registry_over(&db, running.icanhaz.clone());
    registry.load_plugins().await.expect("loaded");
    crate::plugins::mirror::reconcile_once(registry.mirror().expect("a mirror"), &running.icanhaz)
        .await
        .expect("held read");
    let asked = crate::plugins::rebind::ask_again(&registry, &root)
        .await
        .expect("asked");
    assert_eq!(asked, vec![id.clone()], "asked once");
    let subject = registry.plugins().get(&id).expect("installed").subject();
    assert!(
        registry
            .mirror()
            .expect("a mirror")
            .enforces(&subject, &CapabilityKind::LocalStorage)
    );
    drop(registry);
    drop(running);
    // The next start: same binding, nothing recorded, nothing asked.
    let running = icanhaz::start_with(&auto(Some(icanhazd())), &root, &at_with(&home, &db))
        .await
        .expect("bound")
        .expect("not none");
    assert!(!crate::plugins::rebind::pending(&root), "not a change");
    let registry = registry_over(&db, running.icanhaz.clone());
    registry.load_plugins().await.expect("loaded");
    crate::plugins::mirror::reconcile_once(registry.mirror().expect("a mirror"), &running.icanhaz)
        .await
        .expect("held read");
    let asked = crate::plugins::rebind::ask_again(&registry, &root)
        .await
        .expect("nothing");
    assert!(asked.is_empty(), "not at every start");
    drop(registry);
    drop(running);
    daemon.stop().await;
}
