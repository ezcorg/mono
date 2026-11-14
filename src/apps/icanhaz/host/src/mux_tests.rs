// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon's multiplexed WebSocket against hostile and careless peers: a
//! call abandoned at its deadline (review finding A6), a peer that floods a
//! stream nobody reads (D6), streams in the daemon's range opened by a
//! client, and the reset frame both ways.
//!
//! Each test stands up `serve_ws_mux` on a loopback port with a bare wRPC
//! server whose handlers are written here, so what is asserted is the mux,
//! not a capability's behaviour.

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures::SinkExt as _;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use wrpc_transport::{InvokeExt as _, Serve as _};

use super::*;

type MuxServer = wrpc_transport::Server<ReqCtx, MuxRx, MuxTx>;

/// A daemon mux on a loopback port, serving `srv`.
async fn mux_daemon(srv: Arc<MuxServer>) -> core::net::SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        while let Ok((stream, peer)) = listener.accept().await {
            let srv = Arc::clone(&srv);
            tokio::spawn(async move {
                let local = stream.local_addr().expect("local");
                let channel = icanhaz_client::session::Channel::tcp(peer, local);
                let (_req, ws) = wrpc_websockets::ServerBuilder::new()
                    .accept(stream)
                    .await
                    .expect("upgrade");
                serve_ws_mux(
                    ws,
                    srv,
                    None,
                    channel,
                    Locality::Loopback,
                    Handles::new(),
                    AppSessions::new(),
                    crate::provided_serve::Links::default(),
                )
                .await;
            });
        }
    });
    addr
}

/// A raw WebSocket to `addr`: what a hostile peer speaks.
async fn raw_socket(
    addr: core::net::SocketAddr,
) -> tokio_websockets::WebSocketStream<tokio::net::TcpStream> {
    let tcp = tokio::net::TcpStream::connect(addr).await.expect("dial");
    let (ws, _) = tokio_websockets::ClientBuilder::new()
        .uri(&format!("ws://{addr}/"))
        .expect("uri")
        .connect_on(tcp)
        .await
        .expect("upgrade");
    ws
}

fn frame(id: u32, kind: u8, payload: &[u8]) -> tokio_websockets::Message {
    let mut buf = id.to_le_bytes().to_vec();
    buf.push(kind);
    buf.extend_from_slice(payload);
    tokio_websockets::Message::binary(Bytes::from(buf))
}

/// The wRPC invocation header for `instance#func`, then an empty root frame
/// header's worth of nothing: what a stub's first frame starts with.
fn header(instance: &str, func: &str) -> Vec<u8> {
    let mut buf = vec![0u8];
    for name in [instance, func] {
        buf.push(u8::try_from(name.len()).expect("short name"));
        buf.extend_from_slice(name.as_bytes());
    }
    buf
}

/// A6. A call abandoned at its caller's deadline: the daemon's handler is
/// told (its writes fail) instead of writing into a socket that drops every
/// frame for good, and its task ends, freeing its slot. Before the reset
/// frame, the client forgot the id and the daemon's handler wrote on: an
/// inference call generated to completion at the operator's cost.
#[tokio::test]
async fn an_abandoned_call_stops_the_daemons_handler() {
    let srv = Arc::new(MuxServer::default());
    let invocations = srv
        .serve("test:mux/slow@0.1.0", "go", Arc::from([]))
        .await
        .expect("serve");
    let (stopped_tx, stopped) = tokio::sync::oneshot::channel::<String>();
    tokio::spawn(async move {
        let mut invocations = std::pin::pin!(invocations);
        let Some(Ok((_cx, mut tx, _rx))) = invocations.next().await else {
            return;
        };
        // A reply that is never complete: a string of a million bytes,
        // trickled out the way a model's tokens are.
        let mut len = Vec::new();
        let mut n: u32 = 1_000_000;
        loop {
            let byte = (n & 0x7f) as u8;
            n >>= 7;
            if n == 0 {
                len.push(byte);
                break;
            }
            len.push(byte | 0x80);
        }
        let mut result = tx.write_all(&len).await;
        while result.is_ok() {
            // The generation's pace, not a wait for a state.
            tokio::time::sleep(Duration::from_millis(5)).await;
            result = tx.write_all(b"x").await;
        }
        let _ = stopped_tx.send(format!("{result:?}"));
    });
    let addr = mux_daemon(Arc::clone(&srv)).await;
    let client = icanhaz_client::MuxClient::lazy(&format!("ws://{addr}")).expect("url");
    let paths: &[&[Option<usize>]] = &[];
    let call = icanhaz_client::Client::call(
        Duration::from_millis(300),
        client.invoke_values::<_, (), (String,), _>((), "test:mux/slow@0.1.0", "go", (), paths),
    )
    .await;
    assert!(
        matches!(call, Err(icanhaz_client::CallError::Deadline(_))),
        "the caller gave up at its deadline"
    );
    let stopped = tokio::time::timeout(Duration::from_secs(10), stopped)
        .await
        .expect("the daemon's handler is stopped, not left writing")
        .expect("the handler reported");
    assert!(stopped.contains("Err"), "its write failed: {stopped}");
}

/// D6. A stream whose reader does not keep up cannot grow the daemon's
/// memory without bound: past a byte budget the daemon resets the stream.
/// Before, every frame went into an unbounded channel, so a peer could make
/// the daemon hold as much as it cared to send within a call's deadline.
#[tokio::test]
async fn a_flooded_stream_is_reset_not_buffered() {
    let srv = Arc::new(MuxServer::default());
    let invocations = srv
        .serve("test:mux/hold@0.1.0", "hold", Arc::from([]))
        .await
        .expect("serve");
    // The handler takes the invocation and never reads it.
    tokio::spawn(async move {
        let mut held = Vec::new();
        let mut invocations = std::pin::pin!(invocations);
        while let Some(inv) = invocations.next().await {
            held.push(inv);
        }
    });
    let addr = mux_daemon(Arc::clone(&srv)).await;
    let mut ws = raw_socket(addr).await;
    ws.send(frame(1, 0, &header("test:mux/hold@0.1.0", "hold")))
        .await
        .expect("open");
    // Many tiny, valid root frames (`[path 0][len 1][byte]`) per message: the
    // framing layer reads its fill and stops, and the rest waits at the mux.
    let chunk: Vec<u8> = std::iter::repeat_n([0u8, 1, b'x'], 21_000)
        .flatten()
        .collect();
    // Sent while the daemon's answers are read on the same socket: split.
    let (mut sink, mut stream) = ws.split();
    let send = async {
        for _ in 0..1_000 {
            if sink.send(frame(1, 0, &chunk)).await.is_err() {
                break;
            }
        }
        // Keep the socket open while the reset is awaited.
        futures::future::pending::<()>().await;
    };
    let reset = async {
        while let Some(Ok(msg)) = stream.next().await {
            let payload = msg.into_payload();
            if payload.len() >= 5 && payload[..4] == 1u32.to_le_bytes() && payload[4] == 2 {
                return true;
            }
        }
        false
    };
    let got = tokio::time::timeout(Duration::from_secs(20), async {
        tokio::select! {
            got = reset => got,
            () = send => false,
        }
    })
    .await
    .expect("the daemon reset the flooded stream within the flood");
    assert!(got, "a reset frame for the flooded stream");
}

/// A client may not open a stream in the daemon's range: the socket closes.
#[tokio::test]
async fn a_client_opening_a_daemon_id_loses_the_socket() {
    let srv = Arc::new(MuxServer::default());
    let addr = mux_daemon(srv).await;
    let mut ws = raw_socket(addr).await;
    ws.send(frame(0x8000_0001, 0, &header("x:y/z@0.1.0", "f")))
        .await
        .expect("send");
    let next = tokio::time::timeout(Duration::from_secs(10), ws.next())
        .await
        .expect("closed promptly");
    assert!(
        matches!(next, None | Some(Err(_))) || next.is_some_and(|m| m.is_ok_and(|m| m.is_close())),
        "the socket is closed"
    );
}

/// The reset frame from the client: the daemon's handler for that stream
/// sees its input fail with `ConnectionReset`, not a clean end of input.
#[tokio::test]
async fn a_reset_reaches_the_handler_as_a_reset() {
    let srv = Arc::new(MuxServer::default());
    let invocations = srv
        .serve("test:mux/read@0.1.0", "read", Arc::from([]))
        .await
        .expect("serve");
    let (seen_tx, seen) = tokio::sync::oneshot::channel::<std::io::ErrorKind>();
    tokio::spawn(async move {
        let mut invocations = std::pin::pin!(invocations);
        let Some(Ok((_cx, _tx, mut rx))) = invocations.next().await else {
            return;
        };
        let mut buf = [0u8; 64];
        let kind = loop {
            match rx.read(&mut buf).await {
                Ok(0) => break std::io::ErrorKind::UnexpectedEof,
                Ok(_) => continue,
                Err(e) => break e.kind(),
            }
        };
        let _ = seen_tx.send(kind);
    });
    let addr = mux_daemon(srv).await;
    let mut ws = raw_socket(addr).await;
    let mut first = header("test:mux/read@0.1.0", "read");
    first.extend_from_slice(&[0, 1, b'x']);
    ws.send(frame(7, 0, &first)).await.expect("open");
    ws.send(frame(7, 2, &[])).await.expect("reset");
    let kind = tokio::time::timeout(Duration::from_secs(10), seen)
        .await
        .expect("the handler saw the reset")
        .expect("reported");
    assert_eq!(kind, std::io::ErrorKind::ConnectionReset);
}

/// A6 for the control plane: a generated handler (here one shaped the way
/// `wit-bindgen-wrpc` shapes them: `serve_values`, one future per
/// invocation) whose caller resets the stream is dropped, through
/// `Resets`, instead of waiting out its own end (a `changes` long-poll's
/// 30 s, a consent prompt's two minutes).
#[tokio::test]
async fn a_control_plane_handler_whose_caller_reset_is_dropped() {
    use futures::TryStreamExt as _;
    use wrpc_transport::ServeExt as _;
    let srv = Arc::new(MuxServer::default());
    let (dropped_tx, dropped) = tokio::sync::oneshot::channel::<()>();
    struct OnDrop(Option<tokio::sync::oneshot::Sender<()>>);
    impl Drop for OnDrop {
        fn drop(&mut self) {
            if let Some(tx) = self.0.take() {
                let _ = tx.send(());
            }
        }
    }
    let mut guard = Some(OnDrop(Some(dropped_tx)));
    let resets = Resets::new(srv.as_ref());
    let invocations = resets
        .serve_values::<(String,), (String,)>("test:mux/poll@0.1.0", "wait", Arc::from([]))
        .await
        .expect("serve");
    // As the generated code maps each invocation to its handler's future.
    let futures = invocations.map_ok(|(_cx, (_param,), _rx, reply)| {
        let guard = guard.take();
        async move {
            let _guard = guard;
            // A handler that waits for nothing in particular.
            futures::future::pending::<()>().await;
            let _ = reply(("never".to_string(),)).await;
        }
    });
    let addr = mux_daemon(Arc::clone(&srv)).await;
    // What `drive` does with each future.
    let drive = async {
        let mut futures = std::pin::pin!(futures);
        let mut tasks = tokio::task::JoinSet::new();
        while let Some(Ok(fut)) = futures.next().await {
            tasks.spawn(resets.until_reset("test:mux/poll@0.1.0", "wait", fut));
        }
        futures::future::pending::<()>().await;
    };
    let check = async {
        let client = icanhaz_client::MuxClient::lazy(&format!("ws://{addr}")).expect("url");
        let paths: &[&[Option<usize>]] = &[];
        let call = icanhaz_client::Client::call(
            Duration::from_millis(300),
            client.invoke_values::<_, (String,), (String,), _>(
                (),
                "test:mux/poll@0.1.0",
                "wait",
                ("x".to_string(),),
                paths,
            ),
        )
        .await;
        assert!(matches!(call, Err(icanhaz_client::CallError::Deadline(_))));
        tokio::time::timeout(Duration::from_secs(10), dropped)
            .await
            .expect("the handler was dropped when its caller reset")
            .expect("dropped once");
    };
    tokio::select! {
        () = drive => unreachable!("the driver never ends"),
        () = check => {}
    }
}

/// Host review of provided, item 2: the daemon-wide stream cap could be
/// hoarded by anonymous sockets (sixteen of them holding 1,024 streams
/// each, never ending them). A socket nobody proved a session on gets a
/// small share: one stream past it closes the socket.
#[tokio::test]
async fn an_unproved_socket_has_a_small_share_of_streams() {
    let srv = Arc::new(MuxServer::default());
    let addr = mux_daemon(srv).await;
    let mut ws = raw_socket(addr).await;
    let share = MAX_STREAMS_UNPROVED as u32;
    // Each frame opens a stream whose invocation header never completes.
    for id in 1..=share {
        ws.feed(frame(id, 0, &[0, 5])).await.expect("send");
    }
    ws.flush().await.expect("flush");
    assert!(
        tokio::time::timeout(Duration::from_millis(300), ws.next())
            .await
            .is_err(),
        "at its share the socket is still served"
    );
    ws.send(frame(share + 1, 0, &[0, 5])).await.expect("send");
    let next = tokio::time::timeout(Duration::from_secs(10), ws.next())
        .await
        .expect("closed promptly");
    assert!(
        matches!(next, None | Some(Err(_))) || next.is_some_and(|m| m.is_ok_and(|m| m.is_close())),
        "one more closes it"
    );
}

/// `f(x: string) -> string` served the way the generated code serves a
/// function (`serve_values`), answering at once; returns when serving.
async fn echo_function(srv: &Arc<MuxServer>, instance: &'static str, func: &'static str) {
    use futures::TryStreamExt as _;
    use wrpc_transport::ServeExt as _;
    let invocations = srv
        .serve_values::<(String,), (String,)>(instance, func, Arc::from([]))
        .await
        .expect("serve");
    tokio::spawn(async move {
        let mut invocations =
            std::pin::pin!(invocations.map_ok(|(_cx, (x,), _rx, reply)| async move {
                let _ = reply((x,)).await;
            }));
        while let Some(inv) = invocations.next().await {
            if let Ok(fut) = inv {
                tokio::spawn(fut);
            }
        }
    });
}

/// The first frame of an invocation of `instance#func` whose parameters
/// never come: the header, and nothing.
fn stalled(id: u32, instance: &str, func: &str) -> tokio_websockets::Message {
    frame(id, 0, &header(instance, func))
}

/// Host review of provided, item 3: wRPC decoded one invocation's
/// parameters after another with no deadline, so a header and nothing more
/// froze the function for everyone. Now another caller of the same
/// function is answered meanwhile.
#[tokio::test]
async fn a_stalled_invocation_does_not_hold_up_its_function() {
    let srv = Arc::new(MuxServer::default());
    echo_function(&srv, "test:mux/echo@0.1.0", "echo").await;
    let addr = mux_daemon(Arc::clone(&srv)).await;
    let mut ws = raw_socket(addr).await;
    ws.send(stalled(1, "test:mux/echo@0.1.0", "echo"))
        .await
        .expect("send");
    let client = icanhaz_client::MuxClient::lazy(&format!("ws://{addr}")).expect("url");
    let paths: &[&[Option<usize>]] = &[];
    let reply = icanhaz_client::Client::call(
        Duration::from_secs(3),
        client.invoke_values::<_, (String,), (String,), _>(
            (),
            "test:mux/echo@0.1.0",
            "echo",
            ("hi".to_string(),),
            paths,
        ),
    )
    .await
    .expect("answered while another invocation stalls");
    assert_eq!(reply.0 .0, "hi");
    drop(ws);
}

/// Item 3, the other half: `accept` held the handlers' lock while it waited
/// for room in a function's full channel, so stalled invocations of one
/// function froze every other function on every socket. Now a full channel
/// refuses the invocation and other functions are served.
#[tokio::test]
async fn a_full_function_does_not_hold_up_the_others() {
    let srv = Arc::new(MuxServer::default());
    // A function whose invocations are never taken at all.
    let _never = srv
        .serve("test:mux/full@0.1.0", "f", Arc::from([]))
        .await
        .expect("serve");
    echo_function(&srv, "test:mux/echo@0.1.0", "echo").await;
    let addr = mux_daemon(Arc::clone(&srv)).await;
    // More invocations than its channel holds, over sockets within their
    // share of streams.
    let mut sockets = Vec::new();
    for s in 0..20u32 {
        let mut ws = raw_socket(addr).await;
        for i in 1..=60u32 {
            ws.feed(stalled(i, "test:mux/full@0.1.0", "f"))
                .await
                .expect("send");
        }
        // A ping behind them: its pong says the daemon read every frame
        // before it (and spawned their accepts).
        ws.send(tokio_websockets::Message::ping(Bytes::from_static(b"p")))
            .await
            .expect("ping");
        sockets.push(ws);
        let _ = s;
    }
    for ws in &mut sockets {
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(10), ws.next())
                .await
                .expect("the daemon reads the socket")
                .expect("open")
                .expect("a message");
            if msg.is_pong() {
                break;
            }
        }
    }
    // The accepts themselves run on tasks of their own: let them.
    for _ in 0..100 {
        tokio::task::yield_now().await;
    }
    let client = icanhaz_client::MuxClient::lazy(&format!("ws://{addr}")).expect("url");
    let paths: &[&[Option<usize>]] = &[];
    let reply = icanhaz_client::Client::call(
        Duration::from_secs(5),
        client.invoke_values::<_, (String,), (String,), _>(
            (),
            "test:mux/echo@0.1.0",
            "echo",
            ("hi".to_string(),),
            paths,
        ),
    )
    .await
    .expect("another function is served");
    assert_eq!(reply.0 .0, "hi");
    drop(sockets);
}

/// Host review of provided, item 8: a WebSocket message could be 64 MiB
/// (tokio-websockets' default); it is now at most `wire::MAX_MESSAGE`.
#[tokio::test]
async fn a_message_past_the_cap_closes_the_socket() {
    let srv = Arc::new(MuxServer::default());
    let addr = mux_daemon(srv).await;
    let mut ws = raw_socket(addr).await;
    let big = vec![0u8; icanhaz_client::wire::MAX_MESSAGE + 1024];
    let _ = ws.send(frame(1, 0, &big)).await;
    let next = tokio::time::timeout(Duration::from_secs(10), ws.next())
        .await
        .expect("closed promptly");
    assert!(
        matches!(next, None | Some(Err(_))) || next.is_some_and(|m| m.is_ok_and(|m| m.is_close())),
        "the socket is closed"
    );
}
