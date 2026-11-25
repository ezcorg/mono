// SPDX-License-Identifier: AGPL-3.0-only
//! eznote's link to an icanhaz daemon, driven over stdin and stdout: a
//! test harness, not a tool (`docs/agent-2026-11-13/sdk.md`, "Tests").
//!
//! The page's half of eznote on icanhaz is TypeScript (the SDK's chooser,
//! its daemon host, the relay's transport) and its Rust half is
//! `eznotelib::icanhaz::Link`; in the app Tauri's IPC joins them. This
//! joins them with a pipe instead, so the SDK's tests can run eznote's
//! real path (the socket, the application's session, grants held, the
//! pipe's filter) against a real daemon from Node, with no window.
//!
//!   icanhaz-link <the daemon's home> <a directory for eznote's key>
//!                <the notes' folder> [read-only]
//!
//! The notes' folder and whether it is only read are the launch's in the
//! app, never the page's: here they are the command line's, never a
//! request's. (Which window may ask what, `src/windows.rs`, is not here:
//! this is one window that chose the daemon; the Rust tests hold that.)
//!
//! One JSON object a line each way. A request is `{"id", "op", …}` and is
//! answered `{"id", "ok": …}` or `{"id", "err": {"outcome", "message"}}`;
//! a stream's bytes and its end arrive unasked as `{"stream", "bytes"}`
//! and `{"stream", "ended", "why"?}`. Bytes are hex. The operations are
//! the plugin's commands (`src/icanhaz.rs`): `probe`, `connect`, `files`,
//! `grant`, `open`, `write`, `end`, `close`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use eznotelib::icanhaz::{Failure, Link};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::sync::{mpsc, Mutex};

type WriteHalf = Arc<Mutex<icanhaz_client::wire::StreamTx>>;

/// What every request's task shares.
struct Shared {
    link: Link,
    /// The window's launch: its notes' folder, and whether it only reads.
    vault: PathBuf,
    read_only: bool,
    streams: Mutex<HashMap<u64, WriteHalf>>,
    next: AtomicU64,
    out: mpsc::UnboundedSender<Value>,
}

fn text<'a>(request: &'a Value, name: &str) -> &'a str {
    request
        .get(name)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn bytes(request: &Value, name: &str) -> Vec<u8> {
    hex::decode(text(request, name)).unwrap_or_default()
}

fn failed(failure: Failure) -> Value {
    serde_json::to_value(failure).expect("a failure serializes")
}

/// One request, answered as `Ok(value)` or `Err(failure as JSON)`.
async fn answer(shared: &Arc<Shared>, request: &Value) -> Result<Value, Value> {
    match text(request, "op") {
        "probe" => Ok(serde_json::to_value(shared.link.probe().await).expect("a probe serializes")),
        "connect" => shared
            .link
            .connect()
            .await
            .map(|()| Value::Null)
            .map_err(failed),
        "files" => {
            let flag = |name: &str| request.get(name).and_then(Value::as_bool) == Some(true);
            shared
                .link
                .files(&shared.vault, shared.read_only, flag("tree"), flag("fresh"))
                .await
                .map(|files| serde_json::to_value(files).expect("the files serialize"))
                .map_err(failed)
        }
        "grant" => shared
            .link
            .grant(text(request, "kind"))
            .await
            .map(Value::from)
            .map_err(failed),
        "open" => {
            let stream = shared
                .link
                .open_stream(&bytes(request, "first"))
                .await
                .map_err(failed)?;
            let icanhaz_client::wire::Stream { mut tx, mut rx, .. } = stream;
            let id = shared.next.fetch_add(1, Ordering::Relaxed);
            if request.get("end").and_then(Value::as_bool) == Some(true) {
                let _ = tx.shutdown().await;
            } else {
                shared
                    .streams
                    .lock()
                    .await
                    .insert(id, Arc::new(Mutex::new(tx)));
            }
            // The daemon's bytes to the page, in order, until it is done.
            let out = shared.out.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0u8; 64 * 1024];
                let ended = loop {
                    match rx.read(&mut buffer).await {
                        Ok(0) => break json!({ "stream": id, "ended": "end" }),
                        Ok(n) => {
                            let _ = out
                                .send(json!({ "stream": id, "bytes": hex::encode(&buffer[..n]) }));
                        }
                        Err(err) => {
                            break json!({ "stream": id, "ended": "error", "why": err.to_string() })
                        }
                    }
                };
                let _ = out.send(ended);
            });
            Ok(json!(id))
        }
        "write" => {
            let id = request
                .get("stream")
                .and_then(Value::as_u64)
                .unwrap_or_default();
            let Some(tx) = shared.streams.lock().await.get(&id).cloned() else {
                return Err(json!({ "outcome": "away", "message": "that stream is closed" }));
            };
            let written = tx.lock().await.write_all(&bytes(request, "data")).await;
            written
                .map(|()| Value::Null)
                .map_err(|err| json!({ "outcome": "away", "message": format!("icanhaz went away mid-call ({err})") }))
        }
        "end" | "close" => {
            let id = request
                .get("stream")
                .and_then(Value::as_u64)
                .unwrap_or_default();
            let tx = shared.streams.lock().await.remove(&id);
            if let (Some(tx), "end") = (tx, text(request, "op")) {
                let _ = tx.lock().await.shutdown().await;
            }
            Ok(Value::Null)
        }
        other => Err(json!({ "outcome": "lacking", "message": format!("no operation `{other}`") })),
    }
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(home), Some(keys), Some(vault)) = (args.next(), args.next(), args.next()) else {
        eprintln!(
            "usage: icanhaz-link <the daemon's home> <a directory for eznote's key> <the notes' folder> [read-only]"
        );
        std::process::exit(64);
    };
    let read_only = args.next().as_deref() == Some("read-only");
    let (out, mut lines_out) = mpsc::unbounded_channel::<Value>();
    // One writer: a line is never cut by another.
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(line) = lines_out.recv().await {
            if stdout
                .write_all(format!("{line}\n").as_bytes())
                .await
                .is_err()
            {
                break;
            }
            let _ = stdout.flush().await;
        }
    });
    let shared = Arc::new(Shared {
        link: Link::new(PathBuf::from(home), PathBuf::from(keys)),
        vault: PathBuf::from(vault),
        read_only,
        streams: Mutex::new(HashMap::new()),
        next: AtomicU64::new(1),
        out,
    });
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(request) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        // Each in a task of its own: a grant waits on a person while
        // streams go on. (The page sends a stream's writes one at a time.)
        let shared = Arc::clone(&shared);
        tokio::spawn(async move {
            let id = request.get("id").cloned().unwrap_or(Value::Null);
            let reply = match answer(&shared, &request).await {
                Ok(value) => json!({ "id": id, "ok": value }),
                Err(failure) => json!({ "id": id, "err": failure }),
            };
            let _ = shared.out.send(reply);
        });
    }
    // Stdin closed: the test is done.
    drop(shared);
    writer.abort();
}
