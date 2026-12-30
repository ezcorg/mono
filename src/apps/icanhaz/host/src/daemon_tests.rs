// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon as an application embeds it: brought up by [`daemon::run`] in
//! this process, reached over the in-memory transport and its loopback
//! WebSocket. What these hold to:
//!
//! - a call on the in-memory transport is from the embedder's application,
//!   whose grants a local process on the WebSocket cannot see;
//! - a browser page cannot get in where browsers are not served;
//! - a daemon that stops is an error to its clients at once, and the mux
//!   client is back the call after a daemon is there again.
//!
//! These need the shipped capability components built
//! (`src/apps/icanhaz/scripts/build-wasm.sh`), as the daemon serves them.

use std::path::Path;
use std::time::{Duration, Instant};

use futures::StreamExt as _;
use icanhaz_client::{broker as broker_client, local_pair, CallError, Client, MuxClient};

use crate::broker::{
    CapabilityKind, Consent, GrantStore, Hosts, Pairings, PrincipalKind, TerminalRequest,
};
use crate::daemon::{self, DaemonConfig, LocalServe, Ready, Services};

/// How long a daemon may take to come up: it compiles the six shipped
/// components first.
const START: Duration = Duration::from_secs(120);

struct Daemon {
    task: tokio::task::JoinHandle<anyhow::Result<()>>,
    ready: Ready,
    local: Client,
    config_sessions: crate::AppSessions,
}

impl Daemon {
    async fn stop(self) {
        self.task.abort();
        let _ = self.task.await;
    }

    fn ws_url(&self) -> String {
        format!("ws://{}", self.ready.ws.expect("a WebSocket was bound"))
    }
}

async fn start(dir: &Path, ws_bind: &str, browsers: bool) -> Daemon {
    start_with(dir, ws_bind, browsers, Consent::AutoApprove, |_| {}).await
}

/// [`start`], deciding with `consent`, `configure` adjusting the config.
async fn start_with(
    dir: &Path,
    ws_bind: &str,
    browsers: bool,
    consent: Consent,
    configure: impl FnOnce(&mut DaemonConfig),
) -> Daemon {
    // The shipped components as an installed daemon has them: embedded.
    let mut config = DaemonConfig::embedded(dir, None);
    let (local, listener) = local_pair();
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    config.ws_bind = Some(ws_bind.to_string());
    config.browsers = browsers;
    config.local.push(LocalServe {
        app: "proxy".to_string(),
        listener,
    });
    config.ready = Some(ready_tx);
    configure(&mut config);
    let config_sessions = config.app_sessions.clone();
    let source = ezdb::KeySource::File(dir.join("test.key"));
    let services = Services::open_in(dir, Some(&source))
        .await
        .expect("open the data directory");
    let task = tokio::spawn(daemon::run(
        config,
        GrantStore::shared(),
        Pairings::shared(),
        Hosts::shared(),
        consent,
        services,
    ));
    let ready = match tokio::time::timeout(START, ready_rx).await {
        Ok(Ok(ready)) => ready,
        Ok(Err(_)) => panic!(
            "the daemon stopped before it was ready: {:?}",
            task.await.expect("daemon task")
        ),
        Err(_) => panic!("the daemon was not ready within {START:?}"),
    };
    Daemon {
        task,
        ready,
        local: Client::from(local),
        config_sessions,
    }
}

fn terminal() -> CapabilityKind {
    CapabilityKind::Terminal(TerminalRequest {
        shell: None,
        jailed: false,
    })
}

async fn granted(
    client: &Client,
) -> Result<Vec<crate::broker::bindings::icanhaz::nocap::types::GrantInfo>, CallError> {
    Client::call(Duration::from_secs(10), broker_client::granted(client)).await
}

#[tokio::test]
async fn an_embedded_daemon_names_its_application_and_refuses_browsers_and_strangers() {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), "127.0.0.1:0", false).await;

    // The embedder is a registered application (the in-memory transport's
    // name): it may use `applications.*`, and holds nothing there yet.
    let held = Client::call(
        Duration::from_secs(10),
        icanhaz_client::applications::held(&daemon.local),
    )
    .await
    .expect("reachable");
    assert!(held.expect("an application").grants.is_empty());

    // The embedder, over the in-memory transport, is `proxy`.
    let reply = Client::call(
        Duration::from_secs(10),
        broker_client::request(&daemon.local, &terminal(), "a shell", None),
    )
    .await
    .expect("reachable");
    assert!(reply.is_ok(), "auto-approved");
    let held = granted(&daemon.local).await.expect("reachable");
    assert_eq!(held.len(), 1);
    assert!(matches!(held[0].holder.kind, PrincipalKind::InstalledApp));
    assert_eq!(held[0].holder.id, "proxy");

    // A local process on the loopback port is the anonymous `local` peer:
    // it does not see (so cannot present) the application's grant.
    let before = crate::next_connection();
    let stranger = Client::mux(&daemon.ws_url()).expect("ws url");
    assert!(granted(&stranger).await.expect("reachable").is_empty());

    // A socket that has not proved a key is no application. The handshake
    // itself is open to it: `hello` for `proxy` is answered (and `prove`
    // would need the key).
    let refused = Client::call(
        Duration::from_secs(10),
        icanhaz_client::applications::held(&stranger),
    )
    .await
    .expect("reachable");
    assert!(
        refused.is_err(),
        "a socket that proved nothing holds nothing"
    );
    let hello = Client::call(
        Duration::from_secs(10),
        icanhaz_client::applications::hello(
            &stranger,
            "proxy",
            &bytes::Bytes::from_static(&[7; 32]),
        ),
    )
    .await
    .expect("reachable");
    assert!(
        hello.is_ok(),
        "the handshake is open to an unbound socket: {hello:?}"
    );

    // A browser page is closed unanswered: no invocation reaches a handler.
    let addr = daemon.ready.ws.expect("bound");
    let tcp = tokio::net::TcpStream::connect(addr).await.expect("dial");
    let (mut page, _) = tokio_websockets::ClientBuilder::new()
        .uri(&daemon.ws_url())
        .expect("uri")
        .add_header(
            http::header::ORIGIN,
            http::HeaderValue::from_static("https://evil.example"),
        )
        .expect("header")
        .connect_on(tcp)
        .await
        .expect("the upgrade itself completes");
    let next = tokio::time::timeout(Duration::from_secs(10), page.next())
        .await
        .expect("closed promptly");
    assert!(
        matches!(next, None | Some(Err(_))) || next.is_some_and(|m| m.is_ok_and(|m| m.is_close())),
        "the page's socket is closed"
    );

    // Binding the stranger's connection (what the authenticated handshake
    // will do) makes its calls the application's.
    let after = crate::next_connection();
    for conn in before..after {
        daemon.config_sessions.bind(conn, "proxy".to_string());
    }
    assert_eq!(granted(&stranger).await.expect("reachable").len(), 1);

    daemon.stop().await;
}

/// A loopback port the test holds for the whole test, forwarding each
/// connection to wherever `target` points now: a daemon that restarts on a
/// port of its own is still at the same address, without rebinding a port
/// someone else may have taken meanwhile.
struct Forward {
    addr: std::net::SocketAddr,
    target: std::sync::Arc<std::sync::Mutex<std::net::SocketAddr>>,
    task: tokio::task::JoinHandle<()>,
}

impl Forward {
    async fn to(target: std::net::SocketAddr) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let target = std::sync::Arc::new(std::sync::Mutex::new(target));
        let task = tokio::spawn({
            let target = std::sync::Arc::clone(&target);
            async move {
                while let Ok((mut inbound, _)) = listener.accept().await {
                    let to = *target.lock().expect("target");
                    tokio::spawn(async move {
                        if let Ok(mut outbound) = tokio::net::TcpStream::connect(to).await {
                            let _ =
                                tokio::io::copy_bidirectional(&mut inbound, &mut outbound).await;
                        }
                    });
                }
            }
        });
        Self { addr, target, task }
    }

    fn point_at(&self, target: std::net::SocketAddr) {
        *self.target.lock().expect("target") = target;
    }
}

#[tokio::test]
async fn a_stopped_daemon_fails_calls_at_once_and_the_mux_client_is_back_after_a_restart() {
    let first = tempfile::tempdir().expect("tempdir");
    let daemon = start(first.path(), "127.0.0.1:0", false).await;
    let forward = Forward::to(daemon.ready.ws.expect("bound")).await;
    let mux = Client::from(MuxClient::lazy(&format!("ws://{}", forward.addr)).expect("ws url"));
    let local = daemon.local.clone();
    assert!(granted(&mux).await.is_ok());
    assert!(granted(&local).await.is_ok());

    daemon.stop().await;
    // Both transports: an error, and long before the deadline.
    let t = Instant::now();
    assert!(matches!(
        granted(&mux).await,
        Err(CallError::Unreachable(_))
    ));
    assert!(matches!(
        granted(&local).await,
        Err(CallError::Unreachable(_))
    ));
    assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());

    // Another daemon behind the same address: the same client reconnects.
    let second = tempfile::tempdir().expect("tempdir");
    let again = start(second.path(), "127.0.0.1:0", false).await;
    forward.point_at(again.ready.ws.expect("bound"));
    assert!(granted(&mux).await.expect("reconnected").is_empty());
    again.stop().await;
    forward.task.abort();
}

/// One socket cannot open invocations without bound: past its share
/// (`MAX_STREAMS_UNPROVED` for an anonymous socket, `MAX_STREAMS_PER_SOCKET`
/// once a session is proved) open at once, the daemon closes it. (And the
/// daemon answers the mux client's keepalive pings: a socket idle across
/// several of them is still the same socket.)
#[tokio::test]
async fn a_socket_opening_too_many_streams_is_closed() {
    use futures::SinkExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), "127.0.0.1:0", true).await;

    let every = Duration::from_millis(50);
    let mux = MuxClient::lazy(&daemon.ws_url())
        .expect("url")
        .with_keepalive(every);
    let client = Client::from(mux.clone());
    assert!(granted(&client).await.is_ok());
    // Time passing is the point here: several ping/pong rounds.
    tokio::time::sleep(every * 8).await;
    assert!(granted(&client).await.is_ok());
    assert_eq!(mux.sockets_opened(), 1, "the daemon answered every ping");
    let addr = daemon.ready.ws.expect("bound");
    let tcp = tokio::net::TcpStream::connect(addr).await.expect("dial");
    let (mut ws, _) = tokio_websockets::ClientBuilder::new()
        .uri(&daemon.ws_url())
        .expect("uri")
        .connect_on(tcp)
        .await
        .expect("upgrade");
    // Each frame opens a stream whose invocation header never completes
    // (wRPC's version, then an instance name of length 5 and no name): it stays
    // open, waiting.
    let open = |id: u32| {
        let mut frame = id.to_le_bytes().to_vec();
        // kind DATA, then the payload.
        frame.extend_from_slice(&[0, 1, 5]);
        tokio_websockets::Message::binary(bytes::Bytes::from(frame))
    };
    // An anonymous socket's share (host review of provided, item 2); a
    // socket bound to an application gets `MAX_STREAMS_PER_SOCKET`.
    let cap = crate::serve::MAX_STREAMS_UNPROVED as u32;
    for id in 1..=cap {
        ws.feed(open(id)).await.expect("send");
    }
    ws.flush().await.expect("flush");
    // At the cap, the socket is still served.
    assert!(
        tokio::time::timeout(Duration::from_millis(500), ws.next())
            .await
            .is_err(),
        "nothing arrives and nothing closes at the cap"
    );
    // One more and it is closed.
    ws.send(open(cap + 1)).await.expect("send");
    let next = tokio::time::timeout(Duration::from_secs(10), ws.next())
        .await
        .expect("closed promptly");
    assert!(
        matches!(next, None | Some(Err(_))) || next.is_some_and(|m| m.is_ok_and(|m| m.is_close())),
        "the socket is closed"
    );
    daemon.stop().await;
}

/// The session layer against the daemon's real mux server: an application's
/// client proves its key on every socket it opens (a reconnect after the
/// daemon restarted is a new socket, proved again before anything else), and
/// a daemon with another identity at the same address is refused at the
/// handshake: nothing past `hello` reaches it, so nothing reaches its
/// consent. The address is a Unix socket path, which a restarted daemon
/// takes again (a TCP relay in front would now be refused, rightly: see
/// `a_relayed_handshake_binds_nobody`).
#[cfg(unix)]
#[tokio::test]
async fn every_socket_proves_again_and_a_daemon_that_fails_the_check_gets_nothing() {
    use icanhaz_client::{FixedPin, Session};
    let key = ezcap::Keypair::generate().expect("a key");
    let sockets = tempfile::tempdir().expect("tempdir");
    let socket = sockets.path().join("d.sock");
    let configure = |config: &mut DaemonConfig| {
        config.applications = vec![("notes".to_string(), key.public().into())];
        config.ws_unix = Some(socket.clone());
    };
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start_with(dir.path(), "none", false, Consent::AutoApprove, |c| {
        c.ws_bind = None;
        configure(c)
    })
    .await;
    let pinned = daemon.ready.identity;
    let mux = MuxClient::authenticated(
        &format!("unix:{}", socket.display()),
        Session::new("notes", key.clone(), FixedPin(pinned)),
    )
    .expect("url");
    let client = Client::from(mux.clone());
    let held = |client: Client| async move {
        Client::call(
            Duration::from_secs(10),
            icanhaz_client::applications::held(&client),
        )
        .await
    };
    assert!(matches!(held(client.clone()).await, Ok(Ok(_))), "bound");
    assert_eq!(mux.sockets_opened(), 1);
    daemon.stop().await;

    // The same daemon (its data directory, so its identity) again, at the
    // same path: the next call opens a socket and proves on it (`held`
    // answers only a bound session).
    let again = start_with(dir.path(), "none", false, Consent::AutoApprove, |c| {
        c.ws_bind = None;
        configure(c)
    })
    .await;
    assert!(
        matches!(held(client.clone()).await, Ok(Ok(_))),
        "proved again"
    );
    assert_eq!(mux.sockets_opened(), 2);
    again.stop().await;

    // A daemon with another identity at the path, whose consent would
    // record anything that reached it: the call is refused at the handshake
    // and nothing is asked.
    let pending = crate::approve::PendingConsent::with_notifier(|_| {});
    let other = tempfile::tempdir().expect("tempdir");
    let impostor = start_with(
        other.path(),
        "none",
        false,
        Consent::Surface(pending.clone()),
        |c| {
            c.ws_bind = None;
            configure(c)
        },
    )
    .await;
    assert_ne!(impostor.ready.identity, pinned);
    let asked = Client::call(
        Duration::from_secs(10),
        broker_client::request(&client, &terminal(), "a shell", None),
    )
    .await;
    let Err(CallError::Unreachable(err)) = asked else {
        panic!("refused at the handshake: {asked:?}")
    };
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    assert!(format!("{err:#}").contains("pinned"), "{err:#}");
    assert!(pending.list().is_empty(), "nothing reached its consent");
    impostor.stop().await;
}

/// The WebSocket on a Unix domain socket: the same mux, reachable by
/// `unix:<path>`, the socket file `0600`, and a stale file from a daemon
/// that died replaced at the next start.
#[cfg(unix)]
#[tokio::test]
async fn the_websocket_is_served_on_a_unix_socket_only_its_owner_opens() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("d.sock");
    // A stale socket file: bound, then its listener dropped.
    drop(std::os::unix::net::UnixListener::bind(&path).expect("bind"));
    assert!(path.exists());
    let daemon = start_with(dir.path(), "none", false, Consent::AutoApprove, |config| {
        config.ws_bind = None;
        config.ws_unix = Some(path.clone());
    })
    .await;
    assert_eq!(daemon.ready.ws, None);
    assert_eq!(daemon.ready.unix.as_deref(), Some(path.as_path()));
    let mode = std::fs::metadata(&path).expect("stat").permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let mux = Client::from(MuxClient::lazy(&format!("unix:{}", path.display())).expect("url"));
    assert!(granted(&mux).await.expect("served").is_empty());
    // A second daemon on the same live socket is refused, not swapped in.
    assert!(crate::serve::bind_unix(&path).is_err());
    // Re-review D5: in a directory others may enter, the socket is `0600`
    // the moment it has its name (bound in a private directory, renamed into
    // place), and the private directory is gone.
    {
        use std::os::unix::fs::PermissionsExt as _;
        let shared = tempfile::tempdir().expect("tempdir");
        std::fs::set_permissions(shared.path(), std::fs::Permissions::from_mode(0o755))
            .expect("chmod");
        let at = shared.path().join("s.sock");
        let _listener = crate::serve::bind_unix(&at).expect("bound");
        let mode = std::fs::metadata(&at).expect("stat").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "at first sight");
        let left: Vec<_> = std::fs::read_dir(shared.path())
            .expect("list")
            .map(|e| e.expect("entry").file_name())
            .collect();
        assert_eq!(left, vec![std::ffi::OsString::from("s.sock")]);
    }
    daemon.stop().await;
}

/// A socket whose path is near the limit of `sun_path` binds. The private
/// directory the socket is first bound in used to carry the socket's name,
/// the process id and a nanosecond stamp, 44 bytes more than the path the
/// socket ends at: under a home directory of twenty characters,
/// An application starting its own daemon (as a child) could not start it
/// ("path must be shorter than SUN_LEN"; found by the mission's final pass).
#[cfg(unix)]
#[tokio::test]
async fn a_socket_path_near_the_limit_binds() {
    const SOCKET: &str = "icanhazd.sock";
    // 100 bytes in all: under Linux's 108 and macOS's 104, over the 64 that
    // was the most the old directory name left room for.
    const PATH_BYTES: usize = 100;
    let dir = tempfile::tempdir().expect("tempdir");
    let base = dir.path().as_os_str().len();
    let padding = PATH_BYTES
        .checked_sub(base + 1 + 1 + SOCKET.len())
        .filter(|n| *n > 0)
        .expect("the temporary directory's own path leaves room to pad to 100 bytes");
    let parent = dir.path().join("p".repeat(padding));
    std::fs::create_dir(&parent).expect("the padded directory");
    let path = parent.join(SOCKET);
    assert_eq!(path.as_os_str().len(), PATH_BYTES);

    let _listener = crate::serve::bind_unix(&path).expect("bound");
    std::os::unix::net::UnixStream::connect(&path).expect("a client reaches it");
    // Nothing is left beside the socket.
    let left: Vec<_> = std::fs::read_dir(&parent)
        .expect("list")
        .map(|e| e.expect("entry").file_name())
        .collect();
    assert_eq!(left, vec![std::ffi::OsString::from(SOCKET)]);
}

/// `ICANHAZ_APPLICATION`: keys of either kind, each entry's flags after
/// it, and nothing it cannot read taken for something else.
#[test]
fn the_application_variable_names_keys_their_flags_and_the_keys_they_succeed() {
    use icanhaz_client::{Algorithm, ApplicationKeypair};
    let ed = ezcap::Keypair::generate().expect("a key").public();
    let slh = ApplicationKeypair::generate(Algorithm::SlhDsaSha2_128f)
        .expect("a key")
        .public();
    let spec = format!("proxy={slh},succeeds:{ed},notes={ed},remote");
    assert_eq!(
        daemon::parse_applications(&spec).expect("parses"),
        vec![("proxy".to_string(), slh), ("notes".to_string(), ed.into())]
    );
    assert_eq!(
        daemon::parse_remote_applications(&spec).expect("parses"),
        vec!["notes".to_string()]
    );
    assert_eq!(
        daemon::parse_succeeding_applications(&spec).expect("parses"),
        vec![("proxy".to_string(), ed.into())]
    );
    for bad in [
        format!("remote,proxy={ed}"),
        format!("succeeds:{ed},proxy={slh}"),
        format!("proxy={ed},sometimes"),
        format!("proxy={slh},succeeds:{ed},succeeds:{ed}"),
        format!("proxy={slh},succeeds:nope"),
        "proxy=slh-dsa-sha2-128f:AAAA".to_string(),
        format!("proxy=ed448:{ed}"),
    ] {
        assert!(daemon::parse_applications(&bad).is_err(), "{bad}");
    }
}

/// An application moving to an SLH-DSA key from the Ed25519 one a daemon
/// knows it by (`Session::moving_from`): at a daemon it registered with, its
/// first socket binds with the old key and moves the daemon to the new one,
/// after which only the new key binds. A daemon given the old key in its
/// configuration does not move it, and the application goes on binding
/// there with the old key; given the new key with `succeeds:`, it binds the
/// new key at once.
#[cfg(unix)]
#[tokio::test]
async fn an_application_moves_a_daemon_to_its_new_key_where_the_daemon_may() {
    use icanhaz_client::{Algorithm, ApplicationKeypair, FixedPin, Session};
    let old = ezcap::Keypair::generate().expect("a key");
    let new = ApplicationKeypair::generate(Algorithm::SlhDsaSha2_128f).expect("a key");
    let held = |client: Client| async move {
        Client::call(
            Duration::from_secs(30),
            icanhaz_client::applications::held(&client),
        )
        .await
    };
    let sockets = tempfile::tempdir().expect("tempdir");

    // Registered by the application, with its old key.
    let socket = sockets.path().join("registered.sock");
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start_with(dir.path(), "none", false, Consent::AutoApprove, |c| {
        c.ws_bind = None;
        c.ws_unix = Some(socket.clone());
    })
    .await;
    let url = format!("unix:{}", socket.display());
    let pin = FixedPin(daemon.ready.identity);
    let registering = MuxClient::authenticated(
        &url,
        Session::new("notes", old.clone(), pin).registering("a test"),
    )
    .expect("url");
    assert!(
        matches!(held(Client::from(registering)).await, Ok(Ok(_))),
        "registered"
    );
    let moving = MuxClient::authenticated(
        &url,
        Session::new("notes", new.clone(), pin).moving_from(old.clone()),
    )
    .expect("url");
    assert!(
        matches!(held(Client::from(moving)).await, Ok(Ok(_))),
        "moved"
    );
    let moved =
        MuxClient::authenticated(&url, Session::new("notes", new.clone(), pin)).expect("url");
    moved.establish().await.expect("the new key alone binds");
    let stale =
        MuxClient::authenticated(&url, Session::new("notes", old.clone(), pin)).expect("url");
    let err = stale.establish().await.expect_err("the old key");
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    daemon.stop().await;

    // Given the old key in its configuration: the move is refused, and the
    // application binds with the old key, on every socket it opens.
    let socket = sockets.path().join("configured.sock");
    let dir = tempfile::tempdir().expect("tempdir");
    let configured = |c: &mut DaemonConfig| {
        c.ws_bind = None;
        c.ws_unix = Some(socket.clone());
        c.applications = vec![("notes".to_string(), old.public().into())];
    };
    let daemon = start_with(dir.path(), "none", false, Consent::AutoApprove, configured).await;
    let url = format!("unix:{}", socket.display());
    let pin = FixedPin(daemon.ready.identity);
    let moving = MuxClient::authenticated(
        &url,
        Session::new("notes", new.clone(), pin).moving_from(old.clone()),
    )
    .expect("url");
    moving.establish().await.expect("bound with the old key");
    daemon.stop().await;
    // Restarted, so the next call opens another socket.
    let daemon = start_with(dir.path(), "none", false, Consent::AutoApprove, configured).await;
    assert!(
        matches!(held(Client::from(moving.clone())).await, Ok(Ok(_))),
        "bound again"
    );
    assert_eq!(moving.sockets_opened(), 2);
    let moved =
        MuxClient::authenticated(&url, Session::new("notes", new.clone(), pin)).expect("url");
    let err = moved.establish().await.expect_err("not moved");
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    daemon.stop().await;

    // Given the new key, succeeding the old: it binds at once.
    let daemon = start_with(dir.path(), "none", false, Consent::AutoApprove, |c| {
        c.ws_bind = None;
        c.ws_unix = Some(socket.clone());
        c.applications = vec![("notes".to_string(), new.public())];
        c.succeeding_applications = vec![("notes".to_string(), old.public().into())];
    })
    .await;
    let moving = MuxClient::authenticated(
        &url,
        Session::new("notes", new.clone(), FixedPin(daemon.ready.identity)).moving_from(old),
    )
    .expect("url");
    moving.establish().await.expect("bound with the new key");
    assert_eq!(moving.sockets_opened(), 1);
    daemon.stop().await;
}

/// Re-review D2: a relay. A process holding another loopback address
/// passes every frame through to the real daemon unchanged; proxy
/// dials the relay. The handshake names the connection it runs on, so the
/// daemon's `hello` names the relay's socket, proxy refuses it, and a
/// proof made for proxy's socket binds no other.
#[tokio::test]
async fn a_relayed_handshake_binds_nobody() {
    use icanhaz_client::{FixedPin, Session};
    let key = ezcap::Keypair::generate().expect("a key");
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start_with(
        dir.path(),
        "127.0.0.1:0",
        false,
        Consent::AutoApprove,
        |config: &mut DaemonConfig| {
            config.applications = vec![("notes".to_string(), key.public().into())];
        },
    )
    .await;
    let relay = Forward::to(daemon.ready.ws.expect("bound")).await;
    let through = MuxClient::authenticated(
        &format!("ws://{}", relay.addr),
        Session::new("notes", key.clone(), FixedPin(daemon.ready.identity)),
    )
    .expect("url");
    let err = through
        .establish()
        .await
        .expect_err("the relay's socket is not proxy's");
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    // At the daemon: a proof made for the socket the application sees (its
    // own address to the relay's), relayed onto the relay's socket, binds
    // nothing, whoever skipped the client's check.
    let relayed = MuxClient::lazy(&format!("ws://{}", relay.addr)).expect("url");
    let seen = relayed.channel().await.expect("a socket");
    let nonce_a = [3u8; 32];
    let hello = icanhaz_client::applications::hello(
        &relayed,
        "notes",
        &bytes::Bytes::copy_from_slice(&nonce_a),
    )
    .await
    .expect("invoke")
    .expect("answered");
    let proof = key.sign_message(
        icanhaz_client::session::PROVE_DOMAIN,
        &[b"notes", hello.nonce.as_ref(), &nonce_a, seen.as_bytes()],
    );
    let proved =
        icanhaz_client::applications::prove(&relayed, &bytes::Bytes::copy_from_slice(&proof))
            .await
            .expect("invoke");
    assert!(
        proved.is_err(),
        "the relay's socket is not bound: {proved:?}"
    );
    assert!(icanhaz_client::applications::held(&relayed)
        .await
        .expect("invoke")
        .is_err());
    // The direct path works: it is the relay, not the key.
    let direct = MuxClient::authenticated(
        &format!("ws://{}", daemon.ready.ws.expect("bound")),
        Session::new("notes", key, FixedPin(daemon.ready.identity)),
    )
    .expect("url");
    direct.establish().await.expect("bound directly");
    relay.task.abort();
    daemon.stop().await;
}

/// Review E10: a daemon bound to `[::]` (dual stack) sees an IPv4 client as
/// `[::ffff:127.0.0.1]`, which the client writes as `127.0.0.1`. Both ends
/// canonicalise the addresses before the channel is written, so the
/// legitimate session binds and is not taken for a relay.
#[tokio::test]
async fn a_dual_stack_daemon_binds_an_ipv4_client() {
    use icanhaz_client::{FixedPin, Session};
    let key = ezcap::Keypair::generate().expect("a key");
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start_with(
        dir.path(),
        "[::]:0",
        false,
        Consent::AutoApprove,
        |config: &mut DaemonConfig| {
            config.applications = vec![("notes".to_string(), key.public().into())];
        },
    )
    .await;
    let port = daemon.ready.ws.expect("bound").port();
    let mux = MuxClient::authenticated(
        &format!("ws://127.0.0.1:{port}"),
        Session::new("notes", key, FixedPin(daemon.ready.identity)),
    )
    .expect("url");
    mux.establish()
        .await
        .expect("bound over IPv4 to a dual-stack listener");
    daemon.stop().await;
}

/// Host review 25, finding 5: the accept path asks whose socket a loopback
/// peer's is, and goes by the answer. The tests of another account need
/// root; this one does not: the kernel's answer for this daemon's port is
/// replaced by a stand-in (`serve::stand_in`), so a change that drops the
/// lookup from the accept fails here, in every run.
#[tokio::test(flavor = "multi_thread")]
async fn the_accept_goes_by_the_owner_of_the_peers_socket() {
    use crate::peer_owner::PeerOwner;
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), "127.0.0.1:0", true).await;
    let port = daemon.ready.ws.expect("bound").port();
    let wait = Duration::from_secs(30);
    let asked = |client: MuxClient| async move {
        tokio::time::timeout(
            wait,
            broker_client::request(&client, &terminal(), "a shell", None),
        )
        .await
        .expect("answered")
    };
    let local = || MuxClient::lazy(&daemon.ws_url()).expect("url");
    let page = || MuxClient::as_page(&daemon.ws_url(), "https://notes.example.com").expect("url");

    // The kernel says "another account's" of every peer of this port.
    crate::serve::stand_in::set(port, PeerOwner::NotThisUser);
    // No origin: a stranger. Its calls are reset unanswered, all but the
    // application handshake.
    let refused = anyhow::Error::from(
        asked(local())
            .await
            .expect_err("a stranger's call was served"),
    );
    assert!(
        format!("{refused:#}").contains("reset"),
        "not the refusal of a stranger's call: {refused:#}"
    );
    let hello = tokio::time::timeout(
        wait,
        icanhaz_client::applications::hello(
            &local(),
            "proxy",
            &bytes::Bytes::from_static(&[7; 32]),
        ),
    )
    .await
    .expect("answered");
    assert!(
        hello.is_ok(),
        "the handshake is a stranger's too: {hello:?}"
    );
    // An origin: closed after the WebSocket handshake, nothing served.
    assert!(
        asked(page()).await.is_err(),
        "an origin said by another account's socket was served"
    );

    // The kernel says "this user's": a local program and a page, as ever.
    crate::serve::stand_in::set(port, PeerOwner::ThisUser);
    assert!(asked(local()).await.expect("served").is_ok());
    assert!(asked(page()).await.expect("served").is_ok());
    daemon.stop().await;
}
