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
    let capabilities = Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities");
    let mut config = DaemonConfig::embedded(dir, capabilities);
    let (local, listener) = local_pair();
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    config.ws_bind = Some(ws_bind.to_string());
    config.browsers = browsers;
    config.local.push(LocalServe {
        app: "witmproxy".to_string(),
        listener,
    });
    config.ready = Some(ready_tx);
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
        Consent::AutoApprove,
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
    Client::call(Duration::from_secs(10), broker_client::granted(client, ())).await
}

#[tokio::test]
async fn an_embedded_daemon_names_its_application_and_refuses_browsers_and_strangers() {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), "127.0.0.1:0", false).await;

    // The embedder is a registered application (the in-memory transport's
    // name): it may use `applications.*`, and holds nothing there yet.
    let held = Client::call(
        Duration::from_secs(10),
        icanhaz_client::applications::held(&daemon.local, ()),
    )
    .await
    .expect("reachable");
    assert!(held.expect("an application").grants.is_empty());

    // The embedder, over the in-memory transport, is `witmproxy`.
    let reply = Client::call(
        Duration::from_secs(10),
        broker_client::request(&daemon.local, (), &terminal(), "a shell", None),
    )
    .await
    .expect("reachable");
    assert!(reply.is_ok(), "auto-approved");
    let held = granted(&daemon.local).await.expect("reachable");
    assert_eq!(held.len(), 1);
    assert!(matches!(held[0].holder.kind, PrincipalKind::InstalledApp));
    assert_eq!(held[0].holder.id, "witmproxy");

    // A local process on the loopback port is the anonymous `local` peer:
    // it does not see (so cannot present) the application's grant.
    let before = crate::next_connection();
    let stranger = Client::mux(&daemon.ws_url()).expect("ws url");
    assert!(granted(&stranger).await.expect("reachable").is_empty());

    // A socket that has not proved a key is no application. The handshake
    // itself is open to it: `hello` for `witmproxy` is answered (and `prove`
    // would need the key).
    let refused = Client::call(
        Duration::from_secs(10),
        icanhaz_client::applications::held(&stranger, ()),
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
            (),
            "witmproxy",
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
        daemon.config_sessions.bind(conn, "witmproxy".to_string());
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

/// One socket cannot open invocations without bound: past
/// `MAX_STREAMS_PER_SOCKET` open at once, the daemon closes it. (And the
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
    // (version 0, then an instance name of length 5 and no name): it stays
    // open, waiting.
    let open = |id: u32| {
        let mut frame = id.to_le_bytes().to_vec();
        // kind DATA, then the payload.
        frame.extend_from_slice(&[0, 0, 5]);
        tokio_websockets::Message::binary(bytes::Bytes::from(frame))
    };
    let cap = crate::serve::MAX_STREAMS_PER_SOCKET as u32;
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
