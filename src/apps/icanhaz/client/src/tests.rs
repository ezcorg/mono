// SPDX-License-Identifier: AGPL-3.0-only
//! The transports' failure modes, which are the crate's promise: a daemon
//! that is not there, goes away or stalls is a [`CallError`], promptly.
//! (The mux client against the daemon's real mux server, including
//! reconnecting after a restart, is tested in `icanhaz-host`, where that
//! server lives.)

use std::sync::Arc;
use std::time::Duration;

use futures::StreamExt as _;
use tokio::io::{ReadHalf, WriteHalf};
use tokio::net::TcpListener;
use wrpc_transport::{InvokeExt as _, ServeExt as _};

use super::*;

type LocalServer = wrpc_transport::Server<(), ReadHalf<LocalStream>, WriteHalf<LocalStream>>;

/// Serve `test.echo(string) -> string` on `listener` until it closes.
fn serve_echo(mut listener: LocalListener) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let srv = Arc::new(LocalServer::default());
        let invocations = srv
            .serve_values::<(String,), (String,)>("test", "echo", Arc::from([]))
            .await
            .expect("serve echo");
        let handler = tokio::spawn(async move {
            let mut invocations = std::pin::pin!(invocations);
            while let Some(Ok(((), (s,), _rx, reply))) = invocations.next().await {
                tokio::spawn(async move {
                    let _ = reply((s,)).await;
                });
            }
        });
        while let Some(stream) = listener.accept().await {
            let (rx, tx) = tokio::io::split(stream);
            let srv = Arc::clone(&srv);
            tokio::spawn(async move {
                let _ = srv.accept((), tx, rx).await;
            });
        }
        handler.abort();
    })
}

async fn echo(client: &Client, s: &str) -> Result<String, CallError> {
    let no_paths: [&[Option<usize>]; 0] = [];
    Client::call(Duration::from_secs(2), async {
        client
            .invoke_values_blocking::<_, (String,), (String,)>(
                (),
                "test",
                "echo",
                (s.to_string(),),
                no_paths,
            )
            .await
            .map(|(r,)| r)
    })
    .await
}

#[tokio::test]
async fn the_local_transport_carries_calls_and_fails_once_the_daemon_is_gone() {
    let (client, listener) = local_pair();
    let client = Client::from(client);
    let daemon = serve_echo(listener);
    assert_eq!(echo(&client, "hello").await.expect("served"), "hello");
    // Many calls in flight, each on its own duplex.
    let calls = (0..32).map(|i| {
        let client = client.clone();
        async move { echo(&client, &format!("call {i}")).await }
    });
    for (i, r) in futures::future::join_all(calls)
        .await
        .into_iter()
        .enumerate()
    {
        assert_eq!(r.expect("served"), format!("call {i}"));
    }
    // The daemon stops: its listener is dropped, and the next call is an
    // error at once (not a deadline).
    daemon.abort();
    let _ = daemon.await;
    let Client::Local(local) = &client else {
        unreachable!("built from a LocalClient")
    };
    assert!(!local.is_connected());
    assert!(matches!(
        echo(&client, "anyone?").await,
        Err(CallError::Unreachable(_))
    ));
}

#[tokio::test]
async fn a_daemon_that_is_not_there_is_unreachable() {
    // Bind and drop: a loopback port with nothing behind it.
    let addr = {
        let l = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        l.local_addr().expect("addr")
    };
    let mux = Client::mux(&format!("ws://{addr}")).expect("a ws url");
    assert!(matches!(
        echo(&mux, "x").await,
        Err(CallError::Unreachable(_))
    ));
    assert!(matches!(
        echo(&Client::tcp(addr), "x").await,
        Err(CallError::Unreachable(_))
    ));
    // The eager form says so at connect.
    assert!(MuxClient::connect(&format!("ws://{addr}")).await.is_err());
}

#[tokio::test]
async fn a_daemon_that_stalls_is_a_deadline() {
    // Accepts the TCP connection and never answers the WebSocket handshake.
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let (held_tx, mut held_rx) = tokio::sync::mpsc::unbounded_channel();
    let stall = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let _ = held_tx.send(stream);
        }
    });
    let mux = Client::mux(&format!("ws://{addr}")).expect("a ws url");
    let no_paths: [&[Option<usize>]; 0] = [];
    let r = Client::call(
        Duration::from_millis(200),
        mux.invoke_values_blocking::<_, (String,), (String,)>(
            (),
            "test",
            "echo",
            ("x".to_string(),),
            no_paths,
        ),
    )
    .await;
    assert!(matches!(r, Err(CallError::Deadline(_))), "{r:?}");
    // The connection was made (and is being held), so the deadline, not a
    // refusal, is what ended the call.
    assert!(held_rx.recv().await.is_some());
    stall.abort();
}

#[test]
fn only_ws_urls_are_accepted() {
    assert!(Client::mux("http://127.0.0.1:7777").is_err());
    assert!(Client::mux("ws://127.0.0.1:7777").is_ok());
}

/// A daemon stand-in that completes the WebSocket upgrade and then never
/// reads the socket again: open, and silent. Counts the sockets it took.
async fn silent_daemon() -> (
    std::net::SocketAddr,
    Arc<std::sync::atomic::AtomicUsize>,
    tokio::task::JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let taken = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let task = tokio::spawn({
        let taken = Arc::clone(&taken);
        async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                if let Ok((_req, ws)) = tokio_websockets::ServerBuilder::new().accept(stream).await
                {
                    taken.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    held.push(ws);
                }
            }
        }
    });
    (addr, taken, task)
}

#[tokio::test]
async fn a_call_abandoned_at_its_deadline_leaves_nothing_behind() {
    let (addr, _taken, daemon) = silent_daemon().await;
    let mux = MuxClient::lazy(&format!("ws://{addr}")).expect("url");
    let client = Client::from(mux.clone());
    for _ in 0..3 {
        let no_paths: [&[Option<usize>]; 0] = [];
        let r = Client::call(
            Duration::from_millis(100),
            client.invoke_values_blocking::<_, (String,), (String,)>(
                (),
                "test",
                "echo",
                ("x".to_string(),),
                no_paths,
            ),
        )
        .await;
        assert!(matches!(r, Err(CallError::Deadline(_))), "{r:?}");
    }
    // The abandoned calls' I/O tasks are aborted when their futures drop,
    // and the runtime drops them (and their read halves) as it gets to it.
    let drained = tokio::time::timeout(Duration::from_secs(2), async {
        while mux.open_streams().await != 0 {
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert!(drained.is_ok(), "no feeder outlives its call");
    daemon.abort();
}

#[tokio::test]
async fn a_socket_that_stops_answering_pings_is_dropped_and_the_next_call_redials() {
    let (addr, taken, daemon) = silent_daemon().await;
    let every = Duration::from_millis(100);
    let mux = MuxClient::lazy(&format!("ws://{addr}"))
        .expect("url")
        .with_keepalive(every);
    let client = Client::from(mux.clone());
    let no_paths: [&[Option<usize>]; 0] = [];
    let call = || {
        Client::call(
            Duration::from_secs(5),
            client.invoke_values_blocking::<_, (String,), (String,)>(
                (),
                "test",
                "echo",
                ("x".to_string(),),
                no_paths,
            ),
        )
    };
    // A call waiting on the silent socket fails once the keepalive gives
    // up on it (EOF), well before its own deadline.
    let t = std::time::Instant::now();
    assert!(matches!(call().await, Err(CallError::Unreachable(_))));
    assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
    assert_eq!(mux.sockets_opened(), 1);
    // The next call opens a new socket.
    assert!(call().await.is_err());
    assert_eq!(mux.sockets_opened(), 2);
    assert_eq!(taken.load(std::sync::atomic::Ordering::SeqCst), 2);
    daemon.abort();
}

#[tokio::test]
async fn a_closed_client_fails_at_once_and_never_dials() {
    let (addr, taken, daemon) = silent_daemon().await;
    let mux = MuxClient::lazy(&format!("ws://{addr}")).expect("url");
    mux.close().await;
    assert!(mux.is_closed());
    assert!(matches!(
        echo(&Client::from(mux.clone()), "x").await,
        Err(CallError::Unreachable(_))
    ));
    assert_eq!(mux.sockets_opened(), 0);
    assert_eq!(taken.load(std::sync::atomic::Ordering::SeqCst), 0);
    daemon.abort();
}

/// A session's handshake abandoned at the caller's deadline (the daemon
/// accepted the WebSocket and never answered `hello`) closes its socket:
/// nothing unproved stays open, and nothing else was sent on it.
#[tokio::test]
async fn a_handshake_abandoned_at_its_deadline_closes_its_socket() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let (gone, gone_rx) = tokio::sync::oneshot::channel::<usize>();
    let daemon = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept");
        let (_req, mut ws) = tokio_websockets::ServerBuilder::new()
            .accept(stream)
            .await
            .expect("upgrade");
        // Read, never answer, until the client goes; count its invocations.
        let mut ids = std::collections::HashSet::new();
        while let Some(Ok(msg)) = ws.next().await {
            let payload = msg.into_payload();
            if payload.len() >= 4 {
                ids.insert([payload[0], payload[1], payload[2], payload[3]]);
            }
        }
        let _ = gone.send(ids.len());
    });
    let key = ezcap::Keypair::generate().expect("a key");
    let pin = FixedPin(key.public());
    let mux = MuxClient::authenticated(&format!("ws://{addr}"), Session::new("notes", key, pin))
        .expect("url");
    let r = Client::call(Duration::from_millis(300), mux.establish()).await;
    assert!(matches!(r, Err(CallError::Deadline(_))), "{r:?}");
    let invocations = tokio::time::timeout(Duration::from_secs(5), gone_rx)
        .await
        .expect("the socket was closed")
        .expect("the daemon saw it");
    assert_eq!(invocations, 1, "`hello` alone was sent");
    daemon.abort();
}

/// Re-review D1, at the session layer: a stand-in on the daemon's address
/// that does not know the application (`hello`: not-authorized) and answers
/// `register` naming the pinned identity it does not hold (a bad signature),
/// or its own key. Either reply is refused, and nothing is confirmed.
#[tokio::test]
async fn a_registration_reply_the_pinned_key_did_not_sign_is_refused() {
    use crate::bindings::broker::icanhaz::nocap::types::Denied;
    use crate::session::{is_refused, PinStore};

    struct Recording(ezcap::PublicKey, std::sync::Mutex<Vec<ezcap::PublicKey>>);
    impl PinStore for Recording {
        fn pinned(&self) -> anyhow::Result<ezcap::PublicKey> {
            Ok(self.0)
        }
        fn confirm(&self, identity: &ezcap::PublicKey) -> anyhow::Result<()> {
            self.1.lock().expect("lock").push(*identity);
            Ok(())
        }
    }

    let pinned = ezcap::Keypair::generate().expect("a key").public();
    let squatter = ezcap::Keypair::generate().expect("a key");
    for answer_as in [pinned, squatter.public()] {
        let (client, mut listener) = local_pair();
        let srv = Arc::new(LocalServer::default());
        let instance = "icanhaz:nocap/applications@0.1.0";
        let hellos = srv
            .serve_values::<(String, Bytes), (Result<applications::DaemonHello, Denied>,)>(
                instance,
                "hello",
                Arc::from([]),
            )
            .await
            .expect("serve hello");
        let registers = srv
            .serve_values::<(String, String, String, Bytes), (
                Result<applications::Registration, Denied>,
            )>(instance, "register", Arc::from([]))
            .await
            .expect("serve register");
        let registered = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let handlers = tokio::spawn({
            let registered = Arc::clone(&registered);
            let squatter = squatter.clone();
            async move {
                let mut hellos = std::pin::pin!(hellos);
                let mut registers = std::pin::pin!(registers);
                loop {
                    tokio::select! {
                        Some(Ok(((), _, _rx, reply))) = hellos.next() => {
                            let _ = reply((Err(Denied::NotAuthorized),)).await;
                        }
                        Some(Ok(((), (name, key, _reason, nonce), _rx, reply))) = registers.next() => {
                            registered.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                            // Signed with the squatter's key whatever it names.
                            let signature = squatter.sign_message(
                                crate::session::REGISTER_DOMAIN,
                                &[name.as_bytes(), key.as_bytes(), &nonce],
                            );
                            let _ = reply((Ok(applications::Registration {
                                identity: answer_as.to_string(),
                                signature: Bytes::copy_from_slice(&signature),
                            }),))
                            .await;
                        }
                        else => break,
                    }
                }
            }
        });
        let accept = tokio::spawn({
            let srv = Arc::clone(&srv);
            async move {
                while let Some(stream) = listener.accept().await {
                    let (rx, tx) = tokio::io::split(stream);
                    let srv = Arc::clone(&srv);
                    tokio::spawn(async move {
                        let _ = srv.accept((), tx, rx).await;
                    });
                }
            }
        });
        let key = ezcap::Keypair::generate().expect("a key");
        let pins = Arc::new(Recording(pinned, std::sync::Mutex::new(Vec::new())));
        struct Shared(Arc<Recording>);
        impl PinStore for Shared {
            fn pinned(&self) -> anyhow::Result<ezcap::PublicKey> {
                self.0.pinned()
            }
            fn confirm(&self, identity: &ezcap::PublicKey) -> anyhow::Result<()> {
                self.0.confirm(identity)
            }
        }
        let session = Session::new("witmproxy", key, Shared(Arc::clone(&pins))).registering("r");
        let err = session
            .establish(&client, "test")
            .await
            .expect_err("the reply is not the pinned key's");
        assert!(is_refused(&err), "{err:#}");
        assert_eq!(registered.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(pins.1.lock().expect("lock").is_empty(), "nothing confirmed");
        handlers.abort();
        accept.abort();
    }
}

/// Review E9: the identity file is believed only when it is a regular file
/// owned by whom it should be (this process's uid, or an owner named
/// explicitly), writable by nobody else, in a directory nobody else can
/// write. As found only the mode was checked, and a root witmproxy can read
/// a `0600` file of anyone's.
#[cfg(unix)]
#[tokio::test]
async fn an_identity_file_is_believed_only_from_its_owner() {
    use crate::session::{read_identity_file_owned_by, IDENTITY_FILE};
    use std::os::unix::fs::PermissionsExt as _;
    let mode = |p: &std::path::Path, m: u32| {
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).expect("chmod")
    };
    let key = ezcap::Keypair::generate().expect("a key").public();
    let me = crate::own_uid().expect("own uid");
    let fresh = || {
        let dir = tempfile::tempdir().expect("tempdir");
        mode(dir.path(), 0o700);
        let file = dir.path().join(IDENTITY_FILE);
        std::fs::write(&file, format!("{key}\n")).expect("write");
        mode(&file, 0o600);
        (dir, file)
    };
    // As the daemon writes it: believed.
    let (dir, _file) = fresh();
    assert_eq!(
        read_identity_file_owned_by(dir.path(), None).expect("believed"),
        key
    );
    // Owned by someone else than expected.
    let (dir, _file) = fresh();
    let err = read_identity_file_owned_by(dir.path(), Some(me.wrapping_add(1)))
        .expect_err("another owner");
    assert!(format!("{err:#}").contains("owned by"), "{err:#}");
    // Writable by its group or by anyone.
    for m in [0o620, 0o602] {
        let (dir, file) = fresh();
        mode(&file, m);
        let err = read_identity_file_owned_by(dir.path(), None).expect_err("writable");
        assert!(format!("{err:#}").contains("writable"), "{err:#}");
    }
    // In a directory others can write (and so replace the file in).
    for m in [0o770, 0o777] {
        let (dir, _file) = fresh();
        mode(dir.path(), m);
        let err = read_identity_file_owned_by(dir.path(), None).expect_err("directory");
        assert!(format!("{err:#}").contains("directory"), "{err:#}");
    }
    // Not a regular file.
    let dir = tempfile::tempdir().expect("tempdir");
    mode(dir.path(), 0o700);
    std::fs::create_dir(dir.path().join(IDENTITY_FILE)).expect("mkdir");
    let err = read_identity_file_owned_by(dir.path(), None).expect_err("a directory");
    assert!(format!("{err:#}").contains("regular file"), "{err:#}");
}
