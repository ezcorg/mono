// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon's multiplexed WebSocket against hostile and careless peers: a
//! call abandoned at its deadline (review finding A6), a peer that floods a
//! stream nobody reads (D6), streams in the daemon's range opened by a
//! client, and the reset frame both ways.
//!
//! Each test stands up `serve_ws_mux` on a loopback port over functions
//! written here, so what is asserted is the mux,
//! not a capability's behaviour.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures::SinkExt as _;
use tokio::net::TcpListener;
use wrpc_core::{Exports, Serve, ServeError};

use super::*;

/// The transport's half of a call, held and never read.
async fn never<T: Serve + Send>(srv: T) -> Result<T::Output, ServeError> {
    let _held = srv;
    loop {
        futures::future::pending::<()>().await;
    }
}

/// `$name`: serves `$func` of `$instance` with `$body`, whatever the types a
/// stub would have (what `wit-bindgen-wrpc` generates for an interface).
macro_rules! serves {
    ($name:ident($state:ty), $instance:literal, $func:literal, |$s:ident, $srv:ident| $body:expr) => {
        #[derive(Clone)]
        struct $name($state);

        impl Exports for $name {
            fn handle<T>(
                &self,
                instance: &str,
                func: &str,
                $srv: T,
            ) -> Result<impl Future<Output = Result<T::Output, ServeError>> + Send + use<T>, T>
            where
                T: Serve + Send,
            {
                if instance != $instance || func != $func {
                    return Err($srv);
                }
                let $s = self.0.clone();
                Ok($body)
            }
        }
    };
}

serves!(Echo(()), "test:mux/echo@0.1", "echo", |_unit, srv| {
    wrpc_core::serve::<(String,), (String,), _, _>(srv, |(x,)| async move { Ok((x,)) })
});

/// A daemon mux on a loopback port, serving `control`.
async fn mux_daemon(control: Services) -> core::net::SocketAddr {
    let daemon = Daemon::of(
        control,
        Routers::new(crate::component_serve::Handles::new()),
        None,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        while let Ok((stream, peer)) = listener.accept().await {
            let daemon = daemon.clone();
            tokio::spawn(async move {
                let local = stream.local_addr().expect("local");
                let channel = icanhaz_client::session::Channel::tcp(peer, local);
                let (_req, ws) = tokio_websockets::ServerBuilder::new()
                    .limits(
                        tokio_websockets::Limits::default()
                            .max_payload_len(Some(icanhaz_client::wire::MAX_MESSAGE)),
                    )
                    .accept(stream)
                    .await
                    .expect("upgrade");
                serve_ws_mux(
                    ws,
                    daemon,
                    None,
                    channel,
                    Locality::Loopback,
                    AppSessions::new(),
                    crate::provided_serve::Links::default(),
                )
                .await;
            });
        }
    });
    addr
}

/// Call `instance#func` through a client's mux.
async fn call<P, R>(
    addr: core::net::SocketAddr,
    within: Duration,
    instance: &str,
    func: &str,
    params: P,
) -> Result<R, icanhaz_client::CallError>
where
    P: wrpc_core::Encode<Encoder: Send + 'static>,
    R: wrpc_core::Decode<Decoder: Send> + Send,
{
    let client = icanhaz_client::MuxClient::lazy(&format!("ws://{addr}")).expect("url");
    icanhaz_client::Client::call(within, testing::call(&client, instance, func, params)).await
}

/// Fires when dropped.
struct OnDrop(Option<tokio::sync::oneshot::Sender<()>>);

impl Drop for OnDrop {
    fn drop(&mut self) {
        if let Some(tx) = self.0.take() {
            let _ = tx.send(());
        }
    }
}

/// Something each handler takes for itself, once.
type Once<T> = Arc<std::sync::Mutex<Option<T>>>;

fn once<T>(value: T) -> Once<T> {
    Arc::new(std::sync::Mutex::new(Some(value)))
}

fn take<T>(once: &Once<T>) -> Option<T> {
    once.lock().expect("test lock").take()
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

/// The wRPC invocation header for `instance#func`: what a stub's first
/// frame starts with.
fn header(instance: &str, func: &str) -> Vec<u8> {
    let mut buf = vec![1u8];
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
    type Tokens = std::pin::Pin<Box<dyn futures::Stream<Item = Bytes> + Send>>;
    serves!(
        Slow(Once<OnDrop>),
        "test:mux/slow@0.1",
        "go",
        |guard, srv| wrpc_core::serve::<(), (Tokens,), _, _>(srv, move |()| async move {
            // A reply that is never complete, trickled out the way a
            // model's tokens are.
            let guard = take(&guard);
            let tokens = futures::stream::unfold(guard, |guard| async move {
                // The generation's pace, not a wait for a state.
                tokio::time::sleep(Duration::from_millis(5)).await;
                Some((Bytes::from_static(b"x"), guard))
            });
            Ok((Box::pin(tokens) as Tokens,))
        })
    );
    let (stopped_tx, stopped) = tokio::sync::oneshot::channel();
    let slow = Slow(once(OnDrop(Some(stopped_tx))));
    let addr = mux_daemon(Services::new().with(move |_cx| slow.clone())).await;
    // Its reply's stream is held, unread, for as long as the call runs.
    let client = icanhaz_client::MuxClient::lazy(&format!("ws://{addr}")).expect("url");
    let abandoned = icanhaz_client::Client::call(Duration::from_millis(300), async {
        let ((mut tokens,), io) = wrpc_core::invoke::<(), (Tokens,), _>(
            icanhaz_client::Dial::dial(&client),
            "test:mux/slow@0.1",
            "go",
            (),
        )
        .await?;
        let (_, io) = tokio::join!(async { while tokens.next().await.is_some() {} }, io);
        io
    })
    .await;
    assert!(
        matches!(abandoned, Err(icanhaz_client::CallError::Deadline(_))),
        "the caller gave up at its deadline"
    );
    tokio::time::timeout(Duration::from_secs(10), stopped)
        .await
        .expect("the daemon's handler is stopped, not left generating")
        .expect("dropped once");
}

/// D6. A stream whose reader does not keep up cannot grow the daemon's
/// memory without bound: past a byte budget the daemon resets the stream.
/// Before, every frame went into an unbounded channel, so a peer could make
/// the daemon hold as much as it cared to send within a call's deadline.
#[tokio::test]
async fn a_flooded_stream_is_reset_not_buffered() {
    // The handler takes the invocation and never reads it.
    serves!(Hold(()), "test:mux/hold@0.1", "hold", |_unit, srv| never(
        srv
    ));
    let addr = mux_daemon(Services::new().with(|_cx| Hold(()))).await;
    let mut ws = raw_socket(addr).await;
    ws.send(frame(1, 0, &header("test:mux/hold@0.1", "hold")))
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
    let addr = mux_daemon(Services::new()).await;
    let mut ws = raw_socket(addr).await;
    ws.send(frame(0x8000_0001, 0, &header("x:y/z@0.1", "f")))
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

/// The reset frame from the client: the daemon's side of that stream ends
/// in `ConnectionReset`, not in a clean end of input, and the parameters
/// received until then are never handed to the function.
#[tokio::test]
async fn a_reset_reaches_the_handler_as_a_reset() {
    type Seen = Once<tokio::sync::oneshot::Sender<Result<(), ServeError>>>;
    serves!(
        Read(Seen),
        "test:mux/read@0.1",
        "read",
        |seen, srv| async move {
            let codec = wrpc_core::Codec {
                enc: wrpc_core::RawCodec,
                dec: wrpc_core::RawCodec,
            };
            let served = srv
                .serve_with(codec, |_params: Bytes| async {
                    panic!("half a call was taken for a whole one");
                    #[allow(unreachable_code)]
                    Ok(Bytes::new())
                })
                .await;
            if let (Some(tx), Err(err)) = (take(&seen), served) {
                let _ = tx.send(Err(err));
            }
            loop {
                futures::future::pending::<()>().await;
            }
        }
    );
    let (seen_tx, seen) = tokio::sync::oneshot::channel();
    let read = Read(once(seen_tx));
    let addr = mux_daemon(Services::new().with(move |_cx| read.clone())).await;
    let mut ws = raw_socket(addr).await;
    let mut first = header("test:mux/read@0.1", "read");
    first.extend_from_slice(&[0, 1, b'x']);
    ws.send(frame(7, 0, &first)).await.expect("open");
    ws.send(frame(7, 2, &[])).await.expect("reset");
    let err = tokio::time::timeout(Duration::from_secs(10), seen)
        .await
        .expect("the handler saw the reset")
        .expect("reported")
        .expect_err("an error");
    let err = anyhow::Error::from(err);
    assert!(
        err.chain().any(|e| e
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| e.kind() == std::io::ErrorKind::ConnectionReset)),
        "{err:?}"
    );
}

/// A6 for the control plane: a handler whose caller resets the stream is
/// dropped, instead of waiting out its own end (a `changes` long-poll's
/// 30 s, a consent prompt's two minutes).
#[tokio::test]
async fn a_control_plane_handler_whose_caller_reset_is_dropped() {
    serves!(
        Poll(Once<OnDrop>),
        "test:mux/poll@0.1",
        "wait",
        |guard, srv| {
            wrpc_core::serve::<(String,), (String,), _, _>(srv, move |(_param,)| async move {
                let _guard = take(&guard);
                // A handler that waits for nothing in particular.
                futures::future::pending::<()>().await;
                Ok(("never".to_string(),))
            })
        }
    );
    let (dropped_tx, dropped) = tokio::sync::oneshot::channel();
    let poll = Poll(once(OnDrop(Some(dropped_tx))));
    let addr = mux_daemon(Services::new().with(move |_cx| poll.clone())).await;
    let reply = call::<(String,), (String,)>(
        addr,
        Duration::from_millis(300),
        "test:mux/poll@0.1",
        "wait",
        ("x".to_string(),),
    )
    .await;
    assert!(matches!(reply, Err(icanhaz_client::CallError::Deadline(_))));
    tokio::time::timeout(Duration::from_secs(10), dropped)
        .await
        .expect("the handler was dropped when its caller reset")
        .expect("dropped once");
}

/// Host review of provided, item 2: the daemon-wide stream cap could be
/// hoarded by anonymous sockets (sixteen of them holding 1,024 streams
/// each, never ending them). A socket nobody proved a session on gets a
/// small share: one stream past it closes the socket.
#[tokio::test]
async fn an_unproved_socket_has_a_small_share_of_streams() {
    let addr = mux_daemon(Services::new()).await;
    let mut ws = raw_socket(addr).await;
    let share = MAX_STREAMS_UNPROVED as u32;
    // Each frame opens a stream whose invocation header never completes.
    for id in 1..=share {
        ws.feed(frame(id, 0, &[1, 5])).await.expect("send");
    }
    ws.flush().await.expect("flush");
    assert!(
        tokio::time::timeout(Duration::from_millis(300), ws.next())
            .await
            .is_err(),
        "at its share the socket is still served"
    );
    ws.send(frame(share + 1, 0, &[1, 5])).await.expect("send");
    let next = tokio::time::timeout(Duration::from_secs(10), ws.next())
        .await
        .expect("closed promptly");
    assert!(
        matches!(next, None | Some(Err(_))) || next.is_some_and(|m| m.is_ok_and(|m| m.is_close())),
        "one more closes it"
    );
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
    let addr = mux_daemon(Services::new().with(|_cx| Echo(()))).await;
    let mut ws = raw_socket(addr).await;
    ws.send(stalled(1, "test:mux/echo@0.1", "echo"))
        .await
        .expect("send");
    let (reply,) = call::<(String,), (String,)>(
        addr,
        Duration::from_secs(3),
        "test:mux/echo@0.1",
        "echo",
        ("hi".to_string(),),
    )
    .await
    .expect("answered while another invocation stalls");
    assert_eq!(reply, "hi");
    drop(ws);
}

/// Item 3, the other half: `accept` held the handlers' lock while it waited
/// for room in a function's full channel, so stalled invocations of one
/// function froze every other function on every socket. Now a full channel
/// refuses the invocation and other functions are served.
#[tokio::test]
async fn a_full_function_does_not_hold_up_the_others() {
    // A function whose invocations are never read at all.
    serves!(Full(()), "test:mux/full@0.1", "f", |_unit, srv| never(srv));
    let addr = mux_daemon(Services::new().with(|_cx| Full(())).with(|_cx| Echo(()))).await;
    // More invocations than a function's channel used to hold, over sockets within their
    // share of streams.
    let mut sockets = Vec::new();
    for s in 0..20u32 {
        let mut ws = raw_socket(addr).await;
        for i in 1..=60u32 {
            ws.feed(stalled(i, "test:mux/full@0.1", "f"))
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
    let (reply,) = call::<(String,), (String,)>(
        addr,
        Duration::from_secs(5),
        "test:mux/echo@0.1",
        "echo",
        ("hi".to_string(),),
    )
    .await
    .expect("another function is served");
    assert_eq!(reply, "hi");
    drop(sockets);
}

/// Host review of provided, item 8: a WebSocket message could be 64 MiB
/// (tokio-websockets' default); it is now at most `wire::MAX_MESSAGE`.
#[tokio::test]
async fn a_message_past_the_cap_closes_the_socket() {
    let addr = mux_daemon(Services::new()).await;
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
