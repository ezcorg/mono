// SPDX-License-Identifier: AGPL-3.0-only
//! eznote's link against a real `icanhazd` (a built one:
//! `src/scripts/check-icanhaz-sdk.sh` builds it first), each test with a
//! daemon of its own in a temporary home, the echo model, and the consent
//! the test is about. No Tauri: the link is plain Rust under the plugin.

use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt as _, BufReader};

use super::*;

// ==============================================================================
// A daemon for one test
// ==============================================================================

/// Where cargo put `icanhazd` (`CARGO_TARGET_DIR`, else the workspace's
/// `target`).
fn icanhazd() -> PathBuf {
    let target = std::env::var_os("CARGO_TARGET_DIR").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../target"),
        PathBuf::from,
    );
    let bin = target.join("debug/icanhazd");
    assert!(
        bin.exists(),
        "{} is not built: run src/scripts/check-icanhaz-sdk.sh, which builds it first",
        bin.display()
    );
    bin
}

struct Daemon {
    child: tokio::process::Child,
    /// Its home: the socket, the identity file and its root are in it.
    home: PathBuf,
}

impl Daemon {
    /// Start `icanhazd` in `home` with `consent` (`auto`, `deny`) and wait
    /// for its ready line. Never the real model: the provider's key is
    /// taken out of its environment.
    async fn start(home: &Path, consent: &str) -> Daemon {
        Daemon::start_with(home, consent, &[]).await
    }

    /// [`Daemon::start`], with more of the daemon's environment.
    async fn start_with(home: &Path, consent: &str, more: &[(&str, &str)]) -> Daemon {
        let mut child = tokio::process::Command::new(icanhazd())
            .env_remove("ICANHAZ_ANTHROPIC_API_KEY")
            .env_remove("ICANHAZ_DATA_DIR")
            // The home is the directory of the store (`icanhaz_client::home`).
            .env("HOME", home)
            .env("ICANHAZ_DB", home.join("icanhaz.db"))
            .env("ICANHAZ_DB_KEY", "test")
            .env("ICANHAZ_ROOT", home.join("root"))
            .env("ICANHAZ_PAIRINGS", home.join("pairings.json"))
            .env("ICANHAZ_HOSTS", home.join("hosts.json"))
            .env("ICANHAZ_WS_BIND", "127.0.0.1:0")
            .env("ICANHAZ_WT_BIND", "none")
            .env("ICANHAZ_IROH", "0")
            .env("ICANHAZ_ECHO", "1")
            .env("ICANHAZ_CONSENT", consent)
            // (Last: a test may root its daemon elsewhere.)
            .envs(more.iter().copied())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .expect("icanhazd starts");
        let stdout = child.stdout.take().expect("stdout is piped");
        let ready = async {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.starts_with("ICANHAZ_READY") {
                    return;
                }
            }
            panic!("icanhazd ended before it was ready");
        };
        tokio::time::timeout(Duration::from_secs(60), ready)
            .await
            .expect("icanhazd is ready within a minute");
        Daemon {
            child,
            home: home.to_path_buf(),
        }
    }

    fn link(&self, keys: &str) -> Link {
        Link::new(self.home.clone(), self.home.join(keys))
    }

    async fn stop(mut self) {
        let _ = self.child.kill().await;
    }
}

fn temp() -> tempfile::TempDir {
    tempfile::tempdir().expect("a temporary directory")
}

/// A whole wRPC call for `instance.func(grant)`, as the page's client
/// frames it: version, instance, function, then the parameters on the root
/// path and the empty frame that ends it.
fn call(instance: &str, func: &str, grant: &str) -> Vec<u8> {
    let string = |s: &str| {
        let mut out = vec![u8::try_from(s.len()).expect("a short string")];
        out.extend_from_slice(s.as_bytes());
        out
    };
    let params = string(grant);
    let mut out = vec![1u8];
    out.extend(string(instance));
    out.extend(string(func));
    out.push(0);
    out.push(u8::try_from(params.len()).expect("short parameters"));
    out.extend(params);
    out.extend([0, 0]);
    out
}

// ==============================================================================
// No daemon
// ==============================================================================

#[tokio::test]
async fn no_daemon_is_absent_at_once_and_nothing_is_asked() {
    let home = temp();
    let link = Link::new(home.path().to_path_buf(), home.path().join("keys"));
    let started = Instant::now();
    let probe = link.probe().await;
    // The first paint waits on this: a missing socket is one `stat`.
    assert!(
        started.elapsed() < Duration::from_millis(250),
        "the probe took {:?}",
        started.elapsed()
    );
    assert!(!probe.there && !probe.untrusted, "{probe:?}");
    assert!(probe.why.contains("no icanhaz socket"), "{probe:?}");
    // On a machine with no icanhaz nothing of it is made: no key, no
    // directory for one.
    assert!(
        !home.path().join("keys").exists(),
        "a key was made with no daemon to show it to"
    );
    assert_eq!(probe.fingerprint, "");
}

#[test]
fn a_key_is_never_seen_half_written() {
    let dir = temp();
    let path = dir.path().join("secret");
    write_new_secret(&path, b"first").expect("written");
    // The file appears whole and to its owner alone, nothing is left
    // beside it, and a second writer keeps the first.
    assert_eq!(std::fs::read(&path).expect("read"), b"first");
    assert_eq!(
        std::fs::metadata(&path).expect("stat").permissions().mode() & 0o777,
        0o600
    );
    assert!(write_new_secret(&path, b"second").is_err());
    assert_eq!(std::fs::read(&path).expect("read"), b"first");
    let beside: Vec<_> = std::fs::read_dir(dir.path())
        .expect("list")
        .flatten()
        .map(|e| e.file_name())
        .collect();
    assert_eq!(beside, vec![std::ffi::OsString::from("secret")]);
}

#[tokio::test]
async fn a_socket_nobody_serves_is_absent_not_distrusted() {
    let home = temp();
    // A daemon that ran here and stopped: its socket's file is left.
    let daemon = Daemon::start(home.path(), "auto").await;
    let link = daemon.link("keys");
    assert!(link.probe().await.there);
    daemon.stop().await;
    let probe = link.probe().await;
    assert!(!probe.there && !probe.untrusted, "{probe:?}");
    assert!(probe.why.contains("the daemon is not running"), "{probe:?}");
}

#[tokio::test]
async fn a_socket_open_to_other_accounts_is_found_and_not_used() {
    let home = temp();
    let daemon = Daemon::start(home.path(), "auto").await;
    let socket = icanhaz_client::home::socket_in(home.path());
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o666)).expect("chmod");
    let probe = daemon.link("keys").probe().await;
    assert!(!probe.there && probe.untrusted, "{probe:?}");
    assert!(
        probe.why.contains("gives its group or others access"),
        "{probe:?}"
    );
    daemon.stop().await;
}

/// These two need another account to exist: they run as root (as the gate
/// does on this machine) and say so otherwise.
fn another_uid() -> Option<u32> {
    (icanhaz_client::own_uid().ok()? == 0).then_some(65534)
}

#[tokio::test]
async fn a_socket_another_account_owns_is_found_and_not_used() {
    let Some(other) = another_uid() else {
        eprintln!("skipped: not root, so no socket can be given to another account");
        return;
    };
    let home = temp();
    let daemon = Daemon::start(home.path(), "auto").await;
    let socket = icanhaz_client::home::socket_in(home.path());
    std::os::unix::fs::chown(&socket, Some(other), None).expect("chown");
    let probe = daemon.link("keys").probe().await;
    assert!(!probe.there && probe.untrusted, "{probe:?}");
    assert!(
        probe
            .why
            .contains(&format!("is owned by uid {other}, not this user")),
        "{probe:?}"
    );
    daemon.stop().await;
}

#[tokio::test]
async fn a_socket_served_by_another_account_is_found_and_not_used() {
    let Some(other) = another_uid() else {
        eprintln!("skipped: not root, so nothing can be run as another account");
        return;
    };
    // A daemon ran here once: its identity file is beside the socket.
    // (Under `/tmp` itself: the other account must be able to walk to
    // the home, which a temporary directory of this user's own is not.)
    let home = tempfile::Builder::new()
        .prefix("eznote-peer-")
        .tempdir_in("/tmp")
        .expect("a temporary directory under /tmp");
    Daemon::start(home.path(), "auto").await.stop().await;
    let socket = icanhaz_client::home::socket_in(home.path());
    let _ = std::fs::remove_file(&socket);
    // Another account's program listens where the daemon's socket was
    // (let into the directory for the moment it binds), and the socket is
    // then made to look right: this user's, to this user alone. Only the
    // peer's credentials tell.
    std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o777))
        .expect("open the home");
    let mut squatter = tokio::process::Command::new("socat")
        .arg(format!("UNIX-LISTEN:{},fork", socket.display()))
        .arg("EXEC:cat")
        .uid(other)
        .kill_on_drop(true)
        .spawn()
        .expect("socat is in the dev shell");
    let bound = async {
        while !socket.exists() {
            tokio::task::yield_now().await;
        }
    };
    tokio::time::timeout(Duration::from_secs(30), bound)
        .await
        .expect("the squatter binds");
    std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700))
        .expect("close the home");
    std::os::unix::fs::chown(&socket, Some(0), Some(0)).expect("chown");
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).expect("chmod");

    let link = Link::new(home.path().to_path_buf(), home.path().join("keys"));
    let probe = link.probe().await;
    assert!(!probe.there && probe.untrusted, "{probe:?}");
    assert!(
        probe
            .why
            .contains(&format!("runs as uid {other}, not this user")),
        "{probe:?}"
    );
    let _ = squatter.kill().await;
}

// ==============================================================================
// Consent given
// ==============================================================================

#[tokio::test]
async fn eznote_registers_once_and_finds_its_grants_again() {
    let home = temp();
    std::fs::create_dir_all(home.path().join("root/notes")).expect("the notes folder");
    let daemon = Daemon::start(home.path(), "auto").await;
    let link = daemon.link("keys");
    assert!(link.probe().await.there);
    link.connect().await.expect("a session as eznote");
    // The key was made on first use, to its owner alone.
    let key = home.path().join("keys").join(KEY_FILE);
    assert_eq!(
        std::fs::metadata(&key)
            .expect("the key")
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(
        link.fingerprint().len(),
        19,
        "a fingerprint: {}",
        link.fingerprint()
    );

    // The files of the notes' folder, asked once: the second ask is the
    // grant already held, not a new prompt.
    let files = link
        .ask("files", "open and save your notes", Some("/notes"))
        .await
        .expect("the files");
    let again = link
        .ask("files", "open and save your notes", Some("/notes"))
        .await
        .expect("the files");
    assert_eq!(files, again);
    // Another folder is another grant; a glance is never one that is held.
    let other = link
        .ask("files", "the whole root", Some("/"))
        .await
        .expect("the root");
    assert_ne!(files, other);
    let look = link
        .ask("look", "see where the files are", None)
        .await
        .expect("a glance");
    assert_ne!(look, other);
    {
        let (client, _) = link.client().await.expect("bound");
        link.release_on(&client, &look).await.expect("given back");
    }

    // A later start of eznote (a new link, the same key) proves the same
    // key and holds the same grant: the tray asked once.
    let later = daemon.link("keys");
    later.connect().await.expect("the same application");
    assert_eq!(
        later
            .ask("files", "open and save your notes", Some("/notes"))
            .await
            .expect("held"),
        files
    );
    daemon.stop().await;
}

// ==============================================================================
// Denied
// ==============================================================================

#[tokio::test]
async fn a_registration_declined_at_the_tray_is_a_refusal_and_asking_again_asks() {
    let home = temp();
    let daemon = Daemon::start(home.path(), "deny").await;
    let link = daemon.link("keys");
    let first = link.connect().await.expect_err("declined");
    assert_eq!(first.outcome, "refused");
    assert_eq!(
        first.message,
        "icanhaz refused eznote: registering it was declined at the tray"
    );
    // "Ask again" is a new request, not this process remembering the no.
    let second = link.connect().await.expect_err("declined again");
    assert_eq!(second, first);
    // Nothing is carried for a page that has no session.
    let refused = link
        .open_stream(&call("icanhaz:nocap/workspace@0.1", "open", "x"))
        .await;
    assert_eq!(refused.err().map(|f| f.outcome), Some("away"));
    daemon.stop().await;
}

#[tokio::test]
async fn a_question_nobody_answers_is_not_a_refusal() {
    // A daemon whose consent waits on a surface nobody is at.
    let home = temp();
    let daemon = Daemon::start_with(
        home.path(),
        "surface",
        &[("ICANHAZ_APPROVE_BIND", "127.0.0.1:0")],
    )
    .await;
    let link = daemon.link("keys").waiting_at_most(Duration::from_secs(2));
    let started = Instant::now();
    let unanswered = link.connect().await.expect_err("nobody answers");
    // Its own outcome, in its own words, well before the broker's two
    // minutes would have answered "rejected" for the person.
    assert_eq!(unanswered.outcome, "unanswered");
    assert!(
        unanswered.message.contains("nobody answered at the tray"),
        "{unanswered:?}"
    );
    assert!(!unanswered.message.contains("declined"), "{unanswered:?}");
    assert!(
        started.elapsed() < Duration::from_secs(30),
        "{:?}",
        started.elapsed()
    );
    daemon.stop().await;
}

#[tokio::test]
async fn a_name_held_by_another_key_is_told_from_a_refusal() {
    let home = temp();
    let daemon = Daemon::start(home.path(), "auto").await;
    daemon
        .link("keys")
        .connect()
        .await
        .expect("the first eznote");
    // Another program (another key) that calls itself eznote.
    let other = daemon.link("other-keys");
    let refused = other.connect().await.expect_err("the name is taken");
    assert_eq!(refused.outcome, "refused");
    assert!(
        refused.message.contains("under another key than this one"),
        "{refused:?}"
    );
    assert!(
        refused.message.contains(&other.fingerprint()),
        "{refused:?}"
    );
    daemon.stop().await;
}

#[tokio::test]
async fn another_daemon_at_the_socket_is_said_and_never_adopted() {
    let home = temp();
    let daemon = Daemon::start(home.path(), "auto").await;
    daemon
        .link("keys")
        .connect()
        .await
        .expect("the first meeting records the pin");
    daemon.stop().await;
    // The daemon's home wiped and a new daemon started in it: another
    // identity at the same socket. eznote's key and pin are kept.
    for entry in std::fs::read_dir(home.path()).expect("the home") {
        let path = entry.expect("an entry").path();
        if path.file_name().is_some_and(|name| name == "keys") {
            continue;
        }
        if path.is_dir() {
            std::fs::remove_dir_all(&path).expect("removed");
        } else {
            std::fs::remove_file(&path).expect("removed");
        }
    }
    let replaced = Daemon::start(home.path(), "auto").await;
    let link = replaced.link("keys");
    let failure = link.connect().await.expect_err("not the pinned daemon");
    assert_eq!(failure.outcome, "away");
    assert!(
        failure.message.starts_with(
            "icanhaz was found and not used: it is not the daemon eznote first met here"
        ),
        "{failure:?}"
    );
    assert!(failure.message.contains(PIN_FILE), "{failure:?}");
    replaced.stop().await;
}

// ==============================================================================
// The pipe
// ==============================================================================

#[tokio::test]
async fn the_pipe_carries_a_hosts_interfaces_and_refuses_the_rest() {
    let home = temp();
    let daemon = Daemon::start(home.path(), "auto").await;
    let link = daemon.link("keys");
    link.connect().await.expect("a session");
    let files = link
        .ask("files", "open and save your notes", Some("/"))
        .await
        .expect("the files");

    // A call on the workspace capability, carried whole: the daemon's
    // reply says `ok` for the grant eznote holds.
    let read = |mut stream: icanhaz_client::wire::Stream| async move {
        stream.tx.shutdown().await.expect("end of the call");
        let mut reply = Vec::new();
        stream.rx.read_to_end(&mut reply).await.expect("the reply");
        reply
    };
    let stream = link
        .open_stream(&call("icanhaz:nocap/workspace@0.1", "open", &files))
        .await
        .expect("carried");
    let reply = read(stream).await;
    // `[paths: 0][length][result: 0 = ok, the handle…]`
    assert_eq!(reply.get(2), Some(&0), "ok for a held grant: {reply:?}");
    let stream = link
        .open_stream(&call("icanhaz:nocap/workspace@0.1", "open", "not-a-token"))
        .await
        .expect("carried");
    assert_eq!(
        read(stream).await.get(2),
        Some(&1),
        "an error for a token nobody issued"
    );

    // What only eznote's own side may ask as eznote is not carried: the
    // page cannot register applications or ask the broker by this pipe.
    for instance in [
        "icanhaz:nocap/applications@0.1",
        "icanhaz:nocap/broker@0.1",
        "icanhaz:nocap/configuration@0.1",
        "icanhaz:nocap/operator@0.1",
        "icanhaz:nocap/components@0.1",
    ] {
        let refused = link
            .open_stream(&call(instance, "anything", "x"))
            .await
            .err()
            .expect("refused");
        assert_eq!(refused.outcome, "refused", "{instance}");
        assert!(refused.message.contains(instance), "{refused:?}");
    }
    // Nor bytes that are no call at all.
    assert!(link.open_stream(b"\x00garbage").await.is_err());
    assert!(link.open_stream(b"").await.is_err());
    daemon.stop().await;
}

// ==============================================================================
// The daemon stopped and started again under an open window
// ==============================================================================

#[tokio::test]
async fn a_connection_that_ended_is_away_for_good_until_the_window_connects_again() {
    let home = temp();
    let daemon = Daemon::start(home.path(), "auto").await;
    let link = daemon.link("keys");
    link.connect().await.expect("a session");
    let files = link
        .ask("files", "open and save your notes", Some("/"))
        .await
        .expect("the files");
    let opening = call("icanhaz:nocap/filesystem@0.1", "open", &files);
    assert!(
        link.open_stream(&opening).await.is_ok(),
        "the files open on the first daemon"
    );

    // The tray is restarted under the window, with nothing asked of it
    // meanwhile. The application and its grant outlive the restart, and
    // the client would dial and prove a new socket by itself: but
    // everything the window had open (the files' root, its watch) died
    // with the old one, so the link does not carry on as if nothing
    // happened.
    daemon.stop().await;
    let again = Daemon::start(home.path(), "auto").await;
    let ended = link
        .open_stream(&opening)
        .await
        .err()
        .expect("the connection ended");
    assert_eq!(ended.outcome, "away");
    assert!(
        ended.message.contains("its connection to icanhaz ended"),
        "{ended:?}"
    );
    // For good: the daemon is there and would answer, and the link still
    // says away, for a stream and for a grant alike.
    assert_eq!(
        link.open_stream(&opening).await.err().map(|f| f.outcome),
        Some("away")
    );
    let grant = link
        .ask("files", "open and save your notes", Some("/"))
        .await;
    assert_eq!(grant.err().map(|f| f.outcome), Some("away"));

    // A window that starts again connects again, and holds the same grant.
    link.connect().await.expect("a new session");
    assert_eq!(
        link.ask("files", "open and save your notes", Some("/"))
            .await
            .expect("held"),
        files
    );
    assert!(link.open_stream(&opening).await.is_ok());
    again.stop().await;
}

#[test]
fn a_held_grant_is_the_one_wanted_only_with_its_folder_and_every_right() {
    let files = |path: &str, rights: FsRights| {
        CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: path.to_string(),
                rights,
            }],
        })
    };
    let all =
        FsRights::READ | FsRights::WRITE | FsRights::CREATE | FsRights::DELETE | FsRights::WATCH;
    let want = files("/notes", all);
    assert!(covers(&files("/notes", all), &want));
    assert!(
        covers(&files("notes/", all), &want),
        "the same folder, spelled otherwise"
    );
    // Fewer rights (a grant narrowed to reading, the glance's own) is not
    // the files' grant; nor is another folder's, or the whole root's.
    assert!(!covers(&files("/notes", FsRights::READ), &want));
    assert!(!covers(&files("/notes", all - FsRights::DELETE), &want));
    assert!(!covers(&files("/other", all), &want));
    assert!(!covers(&files("/", all), &want));
    // A read-only window's want is met by the full grant, and by its own.
    let reading = files("/notes", FsRights::READ | FsRights::WATCH);
    assert!(covers(&files("/notes", all), &reading));
    assert!(covers(&reading, &reading));
    // Another kind is never it; a jailed terminal is not the login shell.
    let shell = |jailed| {
        CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed,
        })
    };
    assert!(!covers(&shell(false), &want));
    assert!(covers(&shell(false), &shell(false)));
    assert!(!covers(&shell(true), &shell(false)));
}

#[test]
fn the_interface_of_a_call_is_read_from_its_first_bytes() {
    let instance_of = |first: &[u8]| called(first).map(|header| header.instance);
    assert_eq!(
        instance_of(&call("icanhaz:nocap/terminal@0.1", "open", "t")),
        Some("icanhaz:nocap/terminal@0.1".to_string())
    );
    assert_eq!(
        instance_of(&[1, 3, b'a', b'b']),
        None,
        "a length past the bytes"
    );
    assert_eq!(instance_of(&[7, 1, b'a']), None, "another protocol version");
    // A two-byte length, for a name of 130 bytes.
    let long = "x".repeat(130);
    let mut bytes = vec![1u8, 0x82, 0x01];
    bytes.extend_from_slice(long.as_bytes());
    assert_eq!(instance_of(&bytes), None, "no function yet");
    bytes.extend_from_slice(b"\x01f");
    assert_eq!(instance_of(&bytes), Some(long));
}

// ==============================================================================
// Where the notes are under the daemon's root
// ==============================================================================

#[test]
fn a_folder_is_placed_under_the_daemons_root_or_not_at_all() {
    let dir = temp();
    let root = dir.path().join("Documents");
    let notes = root.join("eznote");
    let elsewhere = dir.path().join("demo-root");
    std::fs::create_dir_all(&notes).expect("the notes");
    std::fs::create_dir_all(&elsewhere).expect("another root");
    assert_eq!(within(&root, &notes).as_deref(), Some("eznote"));
    assert_eq!(within(&notes, &notes).as_deref(), Some(""));
    assert_eq!(
        within(dir.path(), &notes).as_deref(),
        Some("Documents/eznote")
    );
    // A daemon rooted elsewhere does not serve the notes.
    assert_eq!(within(&elsewhere, &notes), None);
    assert_eq!(
        within(&notes, &root),
        None,
        "the root inside the notes is not the notes"
    );
    // A sibling whose name starts the same is not inside.
    let sibling = dir.path().join("Documents-old");
    std::fs::create_dir_all(&sibling).expect("a sibling");
    assert_eq!(within(&root, &sibling), None);
    // A root spelled through a link serves the folder all the same.
    let link = dir.path().join("docs-link");
    std::os::unix::fs::symlink(&root, &link).expect("a link");
    assert_eq!(within(&link, &notes).as_deref(), Some("eznote"));
    // A folder that is not there is not served.
    assert_eq!(within(&root, &root.join("missing")), None);
}

// ==============================================================================
// One host a window: what the page cannot say (host review 24, HF7)
// ==============================================================================

/// A daemon rooted at `<home>/root`, with a notes folder in it; the
/// folder's path as the kernel resolves it.
async fn daemon_with_notes(home: &Path) -> (Daemon, PathBuf) {
    let notes = home.join("root/notes");
    std::fs::create_dir_all(&notes).expect("the notes folder");
    let daemon = Daemon::start(home, "auto").await;
    let notes = std::fs::canonicalize(notes).expect("the folder is there");
    (daemon, notes)
}

#[tokio::test]
async fn the_notes_grant_is_over_the_windows_own_folder_placed_here() {
    let home = temp();
    let (daemon, notes) = daemon_with_notes(home.path()).await;
    let link = daemon.link("keys");
    link.connect().await.expect("a session");

    // The caller names a folder of this machine (the launch's vault), no
    // path under the daemon's root: that is worked out here.
    let given = link
        .files(&notes, false, false, false)
        .await
        .expect("the notes");
    assert_eq!(Path::new(&given.root), notes, "rooted at the notes' folder");
    assert_eq!(
        Path::new(&given.served),
        notes.parent().expect("the daemon's root")
    );
    // The root is remembered beside the key, and the grant is held: a
    // second asking is the same grant.
    assert_eq!(
        std::fs::read_to_string(home.path().join("keys").join(ROOT_FILE)).expect("remembered"),
        given.served
    );
    let again = link
        .files(&notes, false, false, false)
        .await
        .expect("the notes");
    assert_eq!(again, given);

    // A folder the daemon does not serve is lacking, with the root it
    // does serve for the page's words; nothing is granted for it.
    let elsewhere = home.path().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).expect("another folder");
    let lacking = link
        .files(&elsewhere, false, false, false)
        .await
        .expect_err("not served");
    assert_eq!(lacking.outcome, "lacking");
    assert_eq!(lacking.served.as_deref(), Some(given.served.as_str()));
    assert!(lacking.message.contains("not your notes in"), "{lacking:?}");

    // The daemon's whole tree is another grant, asked only by `tree`.
    let tree = link
        .files(&notes, false, true, false)
        .await
        .expect("the tree");
    assert_ne!(tree.token, given.token);
    assert_eq!(tree.root, given.served);
    daemon.stop().await;
}

#[tokio::test]
async fn a_window_that_only_reads_is_given_no_right_to_write() {
    let home = temp();
    let (daemon, notes) = daemon_with_notes(home.path()).await;
    let link = daemon.link("keys");
    link.connect().await.expect("a session");
    let reading = link
        .files(&notes, true, false, false)
        .await
        .expect("to read");
    let writing = link
        .files(&notes, false, false, false)
        .await
        .expect("to write");
    // Asked first, the reading grant is its own: it is not the writing
    // one under another name.
    assert_ne!(reading.token, writing.token);
    let (client, _) = link.client().await.expect("bound");
    let held = Client::call(
        icanhaz_client::CONTROL_DEADLINE,
        applications::held(&client),
    )
    .await
    .expect("answered")
    .expect("held");
    let rights = |token: &str| {
        held.grants
            .iter()
            .find(|grant| grant.token == token)
            .and_then(|grant| match &grant.kind {
                CapabilityKind::Filesystem(files) => files.roots.first().map(|root| root.rights),
                _ => None,
            })
            .expect("a files' grant")
    };
    assert!(!rights(&reading.token).contains(FsRights::WRITE));
    assert!(rights(&writing.token).contains(FsRights::WRITE));
    daemon.stop().await;
}

#[tokio::test]
async fn a_remembered_root_that_moved_is_found_before_a_note_is_read() {
    let home = temp();
    let (daemon, notes) = daemon_with_notes(home.path()).await;
    let link = daemon.link("keys");
    link.connect().await.expect("a session");
    // What was remembered says the daemon is rooted at the notes' folder
    // itself (it was, once): the grant would be over its root, which is
    // now the folder above.
    let memory = home.path().join("keys").join(ROOT_FILE);
    std::fs::write(&memory, notes.to_str().expect("a utf-8 path")).expect("written");
    let moved = link
        .files(&notes, false, false, false)
        .await
        .expect_err("not the notes' folder");
    assert_eq!(moved.outcome, "lacking");
    assert!(moved.message.contains("there, not your notes"), "{moved:?}");
    assert!(!memory.exists(), "forgotten, to be looked at anew");
    // The grant over the wrong directory was given back, not kept.
    let (client, _) = link.client().await.expect("bound");
    let held = Client::call(
        icanhaz_client::CONTROL_DEADLINE,
        applications::held(&client),
    )
    .await
    .expect("answered")
    .expect("held");
    assert!(held.grants.is_empty(), "{} held", held.grants.len());
    // The next asking looks again and finds the folder.
    let given = link
        .files(&notes, false, false, false)
        .await
        .expect("the notes");
    assert_eq!(Path::new(&given.root), notes);
    daemon.stop().await;
}

#[tokio::test]
async fn the_page_names_a_terminal_or_the_model_and_nothing_else() {
    // No daemon is needed to refuse: the kind is judged first.
    let home = temp();
    let link = Link::new(home.path().to_path_buf(), home.path().join("keys"));
    for kind in ["files", "files-read", "look", "process", ""] {
        let refused = link.grant(kind).await.expect_err("not the page's to name");
        assert_eq!(refused.outcome, "refused", "{kind}");
    }
    // The two it may name get as far as the daemon (there is none here).
    for kind in ["terminal", "model"] {
        assert_eq!(
            link.grant(kind).await.expect_err("no daemon").outcome,
            "away"
        );
    }
}

#[test]
fn what_the_tray_is_told_is_fixed_here_per_kind() {
    // The page passes no reason: each kind has one sentence, and the
    // daemon's own files in place of the notes are never asked for in the
    // notes' words.
    assert!(reason("files", false).starts_with("open and save your notes"));
    assert!(reason("files-read", false).starts_with("open your notes, to read them"));
    assert!(reason("files", true).contains("this icanhaz's own files"));
    assert!(reason("files-read", true).contains("to read them"));
    assert!(reason("terminal", false).starts_with("a terminal block in a note"));
    assert!(reason("model", false).starts_with("writing help in a note"));
    assert_eq!(reason("look", false), LOOK_REASON);
}

#[tokio::test]
async fn a_stream_is_written_and_closed_only_by_the_window_that_opened_it() {
    let home = temp();
    let daemon = Daemon::start(home.path(), "auto").await;
    let link = daemon.link("keys");
    link.connect().await.expect("a session");
    let stream = link
        .open_stream(&call("icanhaz:nocap/workspace@0.1", "open", "x"))
        .await
        .expect("carried");
    let streams = Streams::default();
    let id = streams.insert("main", stream.tx);
    // Another window guessing the number gets nothing, and closes nothing.
    assert!(streams.get(id, "main-1").is_none());
    streams.remove(id, "main-1");
    assert!(streams.get(id, "main").is_some());
    streams.remove(id, "main");
    assert!(streams.get(id, "main").is_none());
    daemon.stop().await;
}

// ==============================================================================
// A daemon started again with its root above the notes (final pass 1)
// ==============================================================================

#[tokio::test]
async fn a_daemon_started_again_above_the_notes_is_found_at_the_next_start() {
    // The maintainer's own path: a tray started with no root serves
    // another tree; eznote says "start it with its root at or above that
    // folder"; he does; eznote is started again.
    let home = temp();
    let notes = home.path().join("root/notes");
    let elsewhere = home.path().join("elsewhere");
    std::fs::create_dir_all(&notes).expect("the notes folder");
    std::fs::create_dir_all(&elsewhere).expect("another folder");
    let notes = std::fs::canonicalize(notes).expect("the folder is there");
    let elsewhere = std::fs::canonicalize(elsewhere).expect("the folder is there");

    // Step 1: the daemon rooted elsewhere lacks the notes.
    let rooted_elsewhere = [("ICANHAZ_ROOT", elsewhere.to_str().expect("utf-8"))];
    let daemon = Daemon::start_with(home.path(), "auto", &rooted_elsewhere).await;
    let link = daemon.link("keys");
    link.connect().await.expect("a session");
    let lacking = link
        .files(&notes, false, false, false)
        .await
        .expect_err("not served");
    assert_eq!(lacking.outcome, "lacking");
    assert_eq!(lacking.served.as_deref(), elsewhere.to_str());
    // What that cost: the read-only glance is kept (to ask again at the
    // next start without a question at the tray), and nothing else.
    {
        let (client, _) = link.client().await.expect("bound");
        let held = Client::call(
            icanhaz_client::CONTROL_DEADLINE,
            applications::held(&client),
        )
        .await
        .expect("answered")
        .expect("held");
        assert_eq!(held.grants.len(), 1, "the glance alone");
        match &held.grants[0].kind {
            CapabilityKind::Filesystem(files) => {
                assert_eq!(files.roots[0].rights, FsRights::READ, "to read, no more");
            }
            other => panic!("a files' grant: {other:?}"),
        }
        // Asked again while it still lacks them: the same glance, no new
        // one (under a tray, no new question).
        let again = link
            .files(&notes, false, false, false)
            .await
            .expect_err("still not served");
        assert_eq!(again.outcome, "lacking");
        let held = Client::call(
            icanhaz_client::CONTROL_DEADLINE,
            applications::held(&client),
        )
        .await
        .expect("answered")
        .expect("held");
        assert_eq!(held.grants.len(), 1, "no second glance");
    }
    daemon.stop().await;

    // Step 2: the same daemon (its home, eznote's key and what eznote
    // remembered) started again with its root above the notes; eznote
    // started again, nothing pressed.
    let daemon = Daemon::start(home.path(), "auto").await;
    let link = daemon.link("keys");
    link.connect().await.expect("the same application");
    let given = link
        .files(&notes, false, false, false)
        .await
        .expect("the notes, now that the daemon serves them");
    assert_eq!(Path::new(&given.root), notes);
    assert_eq!(
        Path::new(&given.served),
        notes.parent().expect("the daemon's root")
    );
    // The glance kept while the daemon lacked the notes is given back:
    // what eznote holds is the notes' folder and nothing of the tree.
    let (client, _) = link.client().await.expect("bound");
    let held = Client::call(
        icanhaz_client::CONTROL_DEADLINE,
        applications::held(&client),
    )
    .await
    .expect("answered")
    .expect("held");
    assert_eq!(held.grants.len(), 1, "the notes' grant alone");
    assert_eq!(held.grants[0].token, given.token);
    daemon.stop().await;
}
