// SPDX-License-Identifier: AGPL-3.0-only
//! Each shipped capability, served on its own the way the daemon serves it
//! (`serve_capability` over the raw layer built from its provider) and driven
//! from its generated wRPC client: the smallest test that localizes a
//! regression to one component.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures::StreamExt as _;

use crate::broker::{
    anonymous_principal, CapabilityKind, FsRequest, FsRights, GrantStore, InferenceRequest,
    PathGrant, ProcessRequest, TerminalRequest,
};
use crate::component_serve::{serve_capability, Handles, Routers};
use crate::raw::Raw;
use crate::serve::testing::Listening;

use icanhaz_client::Client;

/// A shipped capability component, as the daemon finds it.
fn shipped(name: &str) -> Vec<u8> {
    let path = format!(
        "{}/../capabilities/{name}/target/wasm32-wasip2/release/{name}_capability.wasm",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(&path).unwrap_or_else(|e| panic!("build capabilities/{name} first ({path}): {e}"))
}

/// One capability on its own server: its component over `raw`, the drop op
/// beside it. Returns a client and what keeps the server alive.
async fn serve(
    name: &str,
    raw: Raw,
    grants: Arc<std::sync::Mutex<GrantStore>>,
) -> (Client, Listening) {
    let routers = Routers::new(Handles::new());
    serve_capability(&routers, &shipped(name), grants, None, Arc::new(raw))
        .await
        .unwrap_or_else(|e| panic!("serve the {name} capability: {e:#}"));
    crate::serve::testing::serve(&routers, None).await
}

fn filesystem_grant(grants: &Arc<std::sync::Mutex<GrantStore>>) -> String {
    grants.lock().unwrap().issue(
        CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: "/".to_string(),
                rights: FsRights::READ | FsRights::WRITE | FsRights::WATCH,
            }],
        }),
        "filesystem (/)".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    )
}

/// Everything a byte stream carries until it ends, within `secs`.
async fn collect(stream: crate::session::ByteStream, secs: u64) -> Vec<u8> {
    tokio::time::timeout(Duration::from_secs(secs), async {
        let chunks: Vec<Bytes> = stream.collect().await;
        chunks.concat()
    })
    .await
    .expect("the stream ended in time")
}

/// The next bytes of a stream that satisfy `done`, within `secs`.
async fn read_until(
    mut stream: crate::session::ByteStream,
    secs: u64,
    done: impl Fn(&[u8]) -> bool,
) -> Vec<u8> {
    tokio::time::timeout(Duration::from_secs(secs), async {
        let mut out = Vec::new();
        while let Some(chunk) = stream.next().await {
            out.extend_from_slice(&chunk);
            if done(&out) {
                break;
            }
        }
        out
    })
    .await
    .expect("the stream produced what was expected in time")
}

#[tokio::test]
async fn process_runs_the_pinned_program_with_piped_stdio() {
    use crate::process::client::{self as process, Process};

    let grants = GrantStore::shared();
    let provider = crate::process::ProcessProvider::new(grants.clone());
    let mut raw = Raw::new(grants.clone());
    raw.spawn = Some(provider.native_for_grants());
    let (client, _served) = serve("process", raw, grants.clone()).await;

    let grant = grants.lock().unwrap().issue(
        CapabilityKind::Process(ProcessRequest {
            image: "cat".to_string(),
            args: vec![],
            guest_chooses_argv: false,
        }),
        "process (cat)".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let opened = process::open(&client, &grant)
        .await
        .unwrap()
        .expect("the token once, at open");
    let stdin = futures::stream::iter(vec![
        Bytes::from_static(b"piped "),
        Bytes::from_static(b"through\n"),
    ]);
    let (res, io) = Process::spawn(
        icanhaz_client::Dial::dial(&client),
        &opened.as_borrow(),
        &[],
        Box::pin(stdin),
    )
    .await
    .unwrap();
    tokio::spawn(async move {
        let _ = io.await;
    });
    let stdout = res.expect("spawned");
    assert_eq!(collect(stdout, 20).await, b"piped through\n");

    // The grant pins the argv: anything else is refused before the spawn.
    let stdin = futures::stream::iter(Vec::<Bytes>::new());
    let (res, _) = Process::spawn(&client, &opened.as_borrow(), &["-n"], Box::pin(stdin))
        .await
        .unwrap();
    let err = res.err().expect("refused");
    assert!(err.contains("denied"), "{err}");

    // A token of another kind never yields an object.
    let refused = process::open(&client, &filesystem_grant(&grants))
        .await
        .unwrap();
    assert!(refused.unwrap_err().contains("denied"));
}

/// A caller that vanishes with its stdin open takes the child with it, also
/// one that would print nothing more: `cat` ends at the end of its input, so
/// that end has to come though the caller never sent it.
#[tokio::test]
async fn a_quiet_child_ends_when_its_caller_vanishes() {
    use crate::process::client::{self as process, Process};

    let grants = GrantStore::shared();
    let provider = crate::process::ProcessProvider::new(grants.clone());
    let mut raw = Raw::new(grants.clone());
    raw.spawn = Some(provider.native_for_grants());
    let (client, _served) = serve("process", raw, grants.clone()).await;
    let grant = grants.lock().unwrap().issue(
        CapabilityKind::Process(ProcessRequest {
            image: "sh".to_string(),
            args: vec!["-c".to_string(), "echo $$; exec cat".to_string()],
            guest_chooses_argv: false,
        }),
        "process (cat)".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let opened = process::open(&client, &grant)
        .await
        .expect("open is answered")
        .expect("the grant is for a process");
    let (res, io) = Process::spawn(
        icanhaz_client::Dial::dial(&client),
        &opened.as_borrow(),
        &[],
        Box::pin(futures::stream::pending()),
    )
    .await
    .expect("spawn is answered");
    let io = tokio::spawn(io);
    let stdout = res.expect("spawned");
    let mut stdout = stdout;
    let said = tokio::time::timeout(Duration::from_secs(20), stdout.next())
        .await
        .expect("the child says its pid in time")
        .expect("the child says its pid");
    let pid = std::str::from_utf8(&said).expect("digits").trim();
    let child = Path::new("/proc").join(pid);
    assert!(child.exists(), "the child runs: {}", child.display());

    // The connection goes, neither stream ended.
    io.abort();
    let _ = io.await;
    drop(stdout);
    tokio::time::timeout(Duration::from_secs(10), async {
        while child.exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the child went with its caller");
}

/// A grant kept from when a sandboxed shell was granted without a sandbox.
#[tokio::test]
async fn a_grant_for_a_sandboxed_shell_opens_none() {
    use crate::terminal::client::{self as terminal, Terminal};

    let grants = GrantStore::shared();
    let provider = crate::terminal::TerminalProvider::new(grants.clone());
    let mut raw = Raw::new(grants.clone());
    raw.terminal = Some(provider.native_for_grants());
    let (client, _served) = serve("terminal", raw, grants.clone()).await;

    let grant = grants.lock().unwrap().issue(
        CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: true,
        }),
        "terminal".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let opened = terminal::open(&client, &grant)
        .await
        .unwrap()
        .expect("opened");
    let (res, _io) = Terminal::attach(
        icanhaz_client::Dial::dial(&client),
        &opened.as_borrow(),
        Box::pin(futures::stream::pending::<Bytes>()),
        Box::pin(futures::stream::pending::<Bytes>()),
        80,
        24,
    )
    .await
    .unwrap();
    let Err(why) = res else {
        panic!("a shell was opened")
    };
    assert!(why.contains("there is no sandbox"), "{why}");
}

#[tokio::test]
async fn terminal_attaches_the_login_shell_in_a_pty() {
    use crate::terminal::client::{self as terminal, Terminal};

    let grants = GrantStore::shared();
    let provider = crate::terminal::TerminalProvider::new(grants.clone());
    let mut raw = Raw::new(grants.clone());
    raw.terminal = Some(provider.native_for_grants());
    let (client, _served) = serve("terminal", raw, grants.clone()).await;

    let grant = grants.lock().unwrap().issue(
        CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: false,
        }),
        "terminal".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let opened = terminal::open(&client, &grant)
        .await
        .unwrap()
        .expect("opened");
    // Keystrokes arrive a little after the shell starts, as from a person.
    let stdin = futures::stream::unfold(0u8, |step| async move {
        match step {
            0 => {
                tokio::time::sleep(Duration::from_millis(800)).await;
                Some((Bytes::from_static(b"echo pty-attached\n"), 1))
            }
            1 => {
                tokio::time::sleep(Duration::from_millis(300)).await;
                Some((Bytes::from_static(b"exit\n"), 2))
            }
            _ => None,
        }
    });
    let control = futures::stream::pending::<Bytes>();
    let (res, io) = Terminal::attach(
        icanhaz_client::Dial::dial(&client),
        &opened.as_borrow(),
        Box::pin(stdin),
        Box::pin(control),
        80,
        24,
    )
    .await
    .unwrap();
    tokio::spawn(async move {
        let _ = io.await;
    });
    let output = res.expect("attached");
    let seen = read_until(output, 20, |b| {
        String::from_utf8_lossy(b).matches("pty-attached").count() >= 2
    })
    .await;
    // Echoed by the tty as typed, then printed by the shell.
    assert!(
        String::from_utf8_lossy(&seen)
            .matches("pty-attached")
            .count()
            >= 2,
        "{}",
        String::from_utf8_lossy(&seen)
    );
}

#[tokio::test]
async fn watch_streams_a_change_under_the_grant() {
    use crate::watch::client::{self as watch, Watcher};

    let dir = tempfile::tempdir().unwrap();
    let grants = GrantStore::shared();
    let provider = crate::watch::WatchProvider::new(dir.path().to_path_buf(), grants.clone());
    let mut raw = Raw::new(grants.clone());
    raw.watch = Some(provider.native_for_grants());
    let (client, _served) = serve("watch", raw, grants.clone()).await;

    let grant = filesystem_grant(&grants);
    let opened = watch::open(&client, &grant).await.unwrap().expect("opened");
    let (res, io) = Watcher::watch(
        icanhaz_client::Dial::dial(&client),
        &opened.as_borrow(),
        ".",
        true,
    )
    .await
    .unwrap();
    tokio::spawn(async move {
        let _ = io.await;
    });
    let events = res.expect("watching");
    // Arm, then change something under the jail.
    let writer = {
        let path = dir.path().join("changed.txt");
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            std::fs::write(path, "hello watcher").unwrap();
        })
    };
    let seen = read_until(events, 15, |b| {
        String::from_utf8_lossy(b).contains("changed.txt")
    })
    .await;
    writer.await.unwrap();
    // Frames are `[kind u8][len u16 BE][path]`: a rename (create) or a change.
    assert!(seen.len() >= 3, "{seen:?}");
    assert!(seen[0] == 0 || seen[0] == 1, "kind {}", seen[0]);
    assert!(String::from_utf8_lossy(&seen).contains("changed.txt"));
}

/// A grant to read files is not one to watch them.
#[tokio::test]
async fn watching_needs_the_watch_right() {
    let dir = tempfile::tempdir().expect("a directory");
    let grants = GrantStore::shared();
    let provider = crate::watch::WatchProvider::new(dir.path().to_path_buf(), grants.clone());
    let mut raw = Raw::new(grants.clone());
    raw.watch = Some(provider.native_for_grants());
    let (client, _served) = serve("watch", raw, grants.clone()).await;
    let grant = grants.lock().expect("not poisoned").issue(
        CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: "/".to_string(),
                rights: FsRights::READ,
            }],
        }),
        "filesystem (/)".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let opened = crate::watch::client::open(&client, &grant)
        .await
        .expect("answered")
        .expect("opened: the grant is a live files grant");
    let (watching, _io) = crate::watch::client::Watcher::watch(
        icanhaz_client::Dial::dial(&client),
        &opened.as_borrow(),
        ".",
        true,
    )
    .await
    .expect("answered");
    let refused = watching.map(drop).expect_err("watched without the right");
    assert!(refused.contains("no right to watch"), "{refused}");
}

#[tokio::test]
async fn workspace_reports_the_grant_root_on_the_host() {
    use crate::workspace::client::{self as workspace, Workspace};

    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("project")).unwrap();
    let grants = GrantStore::shared();
    let provider =
        crate::workspace::WorkspaceProvider::new(dir.path().to_path_buf(), grants.clone());
    let mut raw = Raw::new(grants.clone());
    raw.root = Some(provider.native_for_grants());
    let (client, _served) = serve("workspace", raw, grants.clone()).await;

    let grant = grants.lock().unwrap().issue(
        CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: "/project".to_string(),
                rights: FsRights::READ,
            }],
        }),
        "filesystem (/project)".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let opened = workspace::open(&client, &grant)
        .await
        .unwrap()
        .expect("opened");
    let root = Workspace::root_path(&client, &opened.as_borrow())
        .await
        .unwrap()
        .expect("a host path");
    assert_eq!(
        Path::new(&root),
        dir.path().join("project"),
        "the grant's root on the host"
    );
    // Released through the drop op, the object answers no more.
    let handle: Bytes = AsRef::<Bytes>::as_ref(&opened).clone();
    let (removed,) = crate::serve::testing::call::<(Bytes,), (bool,)>(
        &client,
        crate::component_serve::RESOURCES_INSTANCE,
        "drop",
        (handle,),
    )
    .await
    .expect("drop invocation");
    assert!(removed);
    assert!(Workspace::root_path(&client, &opened.as_borrow())
        .await
        .is_err());
}

#[tokio::test]
async fn inference_lists_models_and_streams_a_completion() {
    use crate::inference::client::{self as inference, CompletionRequest, Message, Session};

    let grants = GrantStore::shared();
    let providers = Arc::new(crate::providers::Providers::new(
        vec![crate::providers::ProviderConfig {
            name: "echo".to_string(),
            kind: crate::providers::ProviderKind::Echo,
            base_url: String::new(),
            api_key: String::new(),
            models: vec!["echo".to_string()],
            max_output: crate::providers::DEFAULT_MAX_OUTPUT,
        }],
        None,
    ));
    let provider = crate::inference::InferenceProvider::new(grants.clone(), providers);
    let (complete, models) = provider.native_for_grants();
    let mut raw = Raw::new(grants.clone());
    raw.complete = Some(complete);
    raw.models = Some(models);
    let (client, _served) = serve("inference", raw, grants.clone()).await;

    let grant = grants.lock().unwrap().issue(
        CapabilityKind::Inference(InferenceRequest {
            models: vec!["echo".to_string()],
        }),
        "inference (echo)".to_string(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let opened = inference::open(&client, &grant)
        .await
        .unwrap()
        .expect("opened");
    let listed = Session::models(&client, &opened.as_borrow())
        .await
        .unwrap()
        .expect("models");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].model, "echo");

    let request = CompletionRequest {
        model: "echo".to_string(),
        messages: vec![Message {
            role: "user".to_string(),
            content: "hello component".to_string(),
            tool_calls: vec![],
            tool_call_id: None,
        }],
        tools: vec![],
        max_tokens: 0,
        temperature: None,
        system: None,
    };
    let (res, io) = Session::complete(
        icanhaz_client::Dial::dial(&client),
        &opened.as_borrow(),
        &request,
    )
    .await
    .unwrap();
    tokio::spawn(async move {
        let _ = io.await;
    });
    let frames = collect(res.expect("admitted"), 20).await;
    // `[kind u8][len u32 BE][payload]`: the echo's text deltas, then usage.
    let mut text = String::new();
    let mut usage = false;
    let mut i = 0;
    while i + 5 <= frames.len() {
        let kind = frames[i];
        let len = u32::from_be_bytes([frames[i + 1], frames[i + 2], frames[i + 3], frames[i + 4]])
            as usize;
        let payload = &frames[i + 5..i + 5 + len];
        match kind {
            0 => text.push_str(&String::from_utf8_lossy(payload)),
            1 => usage = true,
            _ => {}
        }
        i += 5 + len;
    }
    assert_eq!(text, "hello component");
    assert!(usage, "a usage frame ends the completion");
    // A model outside the grant is refused by the raw layer.
    let other = CompletionRequest {
        model: "nope".to_string(),
        ..request
    };
    let (res, _) = Session::complete(&client, &opened.as_borrow(), &other)
        .await
        .unwrap();
    let err = res.err().expect("refused");
    assert!(err.contains("denied"), "{err}");
}
