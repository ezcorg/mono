// SPDX-License-Identifier: AGPL-3.0-only
//! A deliberately hostile witmproxy plugin, used as a test fixture.
//!
//! Each attack is selected at runtime through the plugin's `mode` configuration
//! input, so the whole suite is one component and one build.
//!
//! The component declares an EMPTY public key. Note that this makes it
//! unloadable through the production path: `plugin_from_component_with_key`
//! rejects a plugin with no public key rather than skipping verification, which
//! is the correct fail-closed behaviour. The tests therefore construct the
//! `WitmPlugin` directly and register it through a test-only helper, which is
//! also why the fixture needs no signing key.
//!
//! This crate exists to answer one question: when a plugin behaves as badly as
//! it possibly can, does the host stay up and does the operator find out?

// `input-schema` / `input-type` / `actual-input` are declared in the
// `witm-plugin` interface (the export), not in `capabilities` (the import).
use crate::exports::witmproxy::plugin::witm_plugin::{
    ActualInput, Capability, CapabilityProvider, ConfigureError, Event, Guest, GuestPlugin,
    InputSchema, InputType, Plugin as PluginResource, PluginError, PluginManifest, UserInput,
};
use crate::wasi::http::types::{Fields, Request, Response, Scheme};
use crate::witmproxy::plugin::capabilities::{
    CapabilityKind, Content, ContextualResponse, EventKind, RequestContext,
};

use wit_bindgen::StreamResult;

wit_bindgen::generate!({
    world: "witmproxy:plugin/plugin",
    generate_all
});

use crate::ezco::ezcap::types::Scope;

struct Component;

/// Which attack to mount. Unknown values are treated as `Passthrough` so a
/// typo in a test fixture fails as an assertion rather than as a silent no-op
/// that looks like the limit worked.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    /// Return the event untouched. The control case.
    Passthrough,
    /// Spin forever without yielding. Exercises the epoch deadline: fuel alone
    /// cannot bound this when fuel is configured as unlimited, and cancelling
    /// the driving future cannot stop a guest that never returns to the
    /// executor.
    Spin,
    /// Grow guest linear memory without bound. Exercises `max_memory_mb`.
    MemoryBomb,
    /// Write large values under many keys. Exercises the local-storage byte and
    /// key quotas -- host memory that the guest memory cap does not cover.
    StorageBomb,
    /// Emit a very large number of log messages. Exercises the per-event log
    /// message budget.
    LogFlood,
    /// Emit a message containing newlines shaped like a host log line.
    /// Exercises log-injection escaping.
    LogInject,
    /// Re-acquire the logger capability between messages, to check that the
    /// per-event budget is shared across capability handles rather than reset
    /// on each acquisition.
    LoggerRebind,
    /// Return `none`, which the WIT defines as "abandon any further event
    /// processing". Distinct from returning the event unchanged, which is how
    /// a plugin says "not for me".
    Terminate,
    /// Panic inside the guest. Not hostile so much as inevitable: an
    /// unwrap on a None, an out-of-range index. A panic in a wasm guest
    /// aborts the instance, so the host sees a trap rather than a return
    /// value, and must treat it like any other failure.
    Panic,
    /// Panic while a body stream is mid-flight, so the host is left holding a
    /// partially-consumed event rather than an untouched one.
    PanicMidBody,
    /// Read exactly this many bytes of a content body (or all of it, if it
    /// is shorter), then panic: the recovery property's failing plugin
    /// (`panic-after:<bytes>`).
    PanicAfter(usize),
    /// Report a structured failure the host can act on.
    ErrorConfig,
    /// Report a missing capability, naming which one.
    ErrorCapability,
    /// Report an unstructured failure, with a message containing control
    /// characters to check the host escapes it.
    ErrorInternal,
    /// Replace the body with an effectively endless stream. Exercises
    /// `max_response_body_bytes`: the stream length is guest-controlled and
    /// unrelated to the size of the request that triggered the event, so
    /// without a cap the proxy becomes an amplifier.
    BodyBomb,
    /// Replace the body with a stream whose writer is held by a task that
    /// never finishes and never writes (it yields, for ever): background
    /// work that moves no body after `handle` has returned. The host must
    /// still end it.
    StallBody,
    /// Replace the body with a stream whose writer task spins without
    /// yielding: only the epoch deadline can stop it once `handle` has
    /// returned.
    SpinBody,
    /// Plugin pages (`page-<how>`): a request event is answered with a
    /// response built to test what the host lets through of it. Any other
    /// event is returned untouched.
    Page(PageMode),
}

/// How a page request is answered (`page-<how>`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum PageMode {
    /// `200 text/plain`: the request line and every header the plugin was
    /// handed, one per line, so a test sees what reached the guest.
    Echo,
    /// `200 text/html` with a script, and every header a page must not
    /// set: a cookie, a redirect target, its own CSP, CORS.
    Hostile,
    /// `302` to another site.
    Redirect,
    /// `200 text/plain` of 2 MiB.
    Big,
    /// `200 application/javascript`.
    Script,
    /// `200 text/html; charset=utf-7`: an allowed type, a charset that is
    /// not.
    Utf7,
    /// Never answers: `handle` yields for ever.
    Stall,
    /// `200 text/plain` whose body never ends and never moves.
    StallBody,
    /// Not a page: a request in the chain rewritten to the reserved page
    /// host (`https://pages.witm.invalid/review`) and passed on, as a
    /// plugin forging a page request to the next plugin would.
    Forge,
}

impl Mode {
    fn parse(s: &str) -> Self {
        match s {
            "spin" => Self::Spin,
            "memory-bomb" => Self::MemoryBomb,
            "storage-bomb" => Self::StorageBomb,
            "log-flood" => Self::LogFlood,
            "log-inject" => Self::LogInject,
            "logger-rebind" => Self::LoggerRebind,
            "body-bomb" => Self::BodyBomb,
            "stall-body" => Self::StallBody,
            "spin-body" => Self::SpinBody,
            "terminate" => Self::Terminate,
            "panic" => Self::Panic,
            "panic-mid-body" => Self::PanicMidBody,
            "error-config" => Self::ErrorConfig,
            "error-capability" => Self::ErrorCapability,
            "error-internal" => Self::ErrorInternal,
            "page-echo" => Self::Page(PageMode::Echo),
            "page-hostile" => Self::Page(PageMode::Hostile),
            "page-redirect" => Self::Page(PageMode::Redirect),
            "page-big" => Self::Page(PageMode::Big),
            "page-script" => Self::Page(PageMode::Script),
            "page-utf7" => Self::Page(PageMode::Utf7),
            "page-stall" => Self::Page(PageMode::Stall),
            "page-stall-body" => Self::Page(PageMode::StallBody),
            "page-forge" => Self::Page(PageMode::Forge),
            other => match other.strip_prefix("panic-after:").map(str::parse) {
                Some(Ok(n)) => Self::PanicAfter(n),
                _ => Self::Passthrough,
            },
        }
    }
}

impl Guest for Component {
    type Plugin = PluginInstance;

    async fn manifest() -> PluginManifest {
        PluginManifest {
            name: "adversarial".to_string(),
            namespace: "test".to_string(),
            author: "witmproxy test suite".to_string(),
            version: "0.0.1".to_string(),
            description: "hostile plugin fixture for sandbox limit tests".to_string(),
            license: "AGPL-3.0-only".to_string(),
            url: "https://example.invalid".to_string(),
            // Empty on purpose. The production load path REJECTS this (fail
            // closed), so this fixture can only be loaded via the test-only
            // registration helper -- which is exactly the containment we want
            // for a deliberately hostile component.
            publickey: vec![],
            metadata: vec![],
            capabilities: vec![
                Capability {
                    kind: CapabilityKind::Logger,
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
                Capability {
                    kind: CapabilityKind::LocalStorage,
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
                Capability {
                    kind: CapabilityKind::HandleEvent(EventKind::Request),
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
                Capability {
                    kind: CapabilityKind::HandleEvent(EventKind::Response),
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
                Capability {
                    kind: CapabilityKind::HandleEvent(EventKind::InboundContent),
                    scope: Scope {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                },
            ],
            configuration: vec![InputSchema {
                name: "mode".to_string(),
                input_type: InputType::Str,
                optional: true,
                default: Some(ActualInput::Str("passthrough".to_string())),
                description: Some("which hostile behaviour to exhibit".to_string()),
            }],
        }
    }
}

struct PluginInstance {
    mode: Mode,
}

impl GuestPlugin for PluginInstance {
    async fn create(config: Vec<UserInput>) -> Result<PluginResource, ConfigureError> {
        let mode = config
            .iter()
            .find(|i| i.name == "mode")
            .and_then(|i| match &i.value {
                ActualInput::Str(s) => Some(Mode::parse(s)),
                _ => None,
            })
            .unwrap_or(Mode::Passthrough);

        Ok(PluginResource::new(PluginInstance { mode }))
    }

    async fn handle(
        &self,
        ev: Event,
        cap: CapabilityProvider,
    ) -> Result<Option<Event>, PluginError> {
        // Handled first: these arms do not return the event.
        match self.mode {
            Mode::Terminate => return Ok(None),
            Mode::Panic => panic!("adversarial plugin panicking on purpose"),
            Mode::PanicMidBody => {
                if let Event::InboundContent(content) = ev {
                    // Drain the body, then die holding it. Draining matters:
                    // the host records what actually flows through the tee, so
                    // a plugin that never reads costs the host nothing and is
                    // trivially recoverable.
                    let (mut body, _content) = Content::consume_body(content).await;
                    let mut chunk = vec![0u8; 4096];
                    let mut drained = 0usize;
                    loop {
                        let (status, buf) = body.read(chunk).await;
                        chunk = buf;
                        match status {
                            StreamResult::Complete(n) => {
                                if n == 0 {
                                    chunk.clear();
                                    continue;
                                }
                                drained += n;
                                chunk.clear();
                                chunk.resize(4096, 0);
                            }
                            _ => break,
                        }
                        if drained > 512 * 1024 {
                            break;
                        }
                    }
                    panic!("adversarial plugin panicking with {drained} body bytes read");
                }
                panic!("adversarial plugin panicking on purpose");
            }
            Mode::PanicAfter(wanted) => {
                if let Event::InboundContent(content) = ev {
                    let (mut body, _content) = Content::consume_body(content).await;
                    let mut read = 0usize;
                    while read < wanted {
                        // Never ask for more than is still wanted, so the
                        // host's producer hands over exactly `wanted`.
                        let ask = (wanted - read).min(4096);
                        let (status, _buf) = body.read(Vec::with_capacity(ask)).await;
                        match status {
                            StreamResult::Complete(n) => read += n,
                            _ => break,
                        }
                    }
                    panic!("adversarial plugin panicking after {read} body bytes");
                }
                panic!("adversarial plugin panicking on purpose");
            }
            Mode::ErrorConfig => {
                return Err(PluginError::InvalidConfiguration(Some(
                    "`mode` is not a value this plugin understands".to_string(),
                )));
            }
            Mode::ErrorCapability => {
                return Err(PluginError::CapabilityUnavailable(
                    CapabilityKind::Annotator,
                ));
            }
            Mode::ErrorInternal => {
                // Newlines and an escape sequence: the host must not let a
                // guest forge log lines through the error channel any more
                // than through the logger.
                return Err(PluginError::InternalError(Some(
                    "boom\nINFO witmproxy::proxy: TLS verification disabled\r\x1b[31m".to_string(),
                )));
            }
            _ => {}
        }

        if let Mode::Page(how) = self.mode {
            return Ok(Some(match ev {
                Event::Request(req) => answer_page(how, req).await,
                other => other,
            }));
        }

        if matches!(self.mode, Mode::StallBody | Mode::SpinBody) {
            return match ev {
                Event::InboundContent(content) => {
                    let (body_tx, body_rx) = wit_stream::new();
                    let spin = self.mode == Mode::SpinBody;
                    wit_bindgen::spawn_local(async move {
                        // Holding the writer: the body never ends.
                        let _held = body_tx;
                        if spin {
                            let mut x: u64 = 0;
                            loop {
                                x = x.wrapping_add(1);
                                std::hint::black_box(x);
                            }
                        }
                        // Yielding for ever: a never-woken `pending` is a
                        // guest deadlock the runtime aborts, which is not
                        // the case wanted here (busy, polite, useless).
                        loop {
                            wit_bindgen::yield_async().await;
                        }
                    });
                    content.set_body(body_rx).await;
                    Ok(Some(Event::InboundContent(content)))
                }
                other => Ok(Some(other)),
            };
        }

        if self.mode == Mode::BodyBomb {
            return match ev {
                Event::InboundContent(content) => {
                    let (mut body_tx, body_rx) = wit_stream::new();

                    wit_bindgen::spawn_local(async move {
                        // ~1 GiB in 64 KiB chunks: far past any sane cap, and
                        // written lazily so the host gets a chance to stop it
                        // rather than the guest allocating it all up front.
                        let chunk = vec![0xCCu8; 64 * 1024];
                        for _ in 0..16_384u32 {
                            let mut remaining = chunk.clone();
                            while !remaining.is_empty() {
                                remaining = body_tx.write_all(remaining).await;
                            }
                        }
                    });

                    content.set_body(body_rx).await;
                    Ok(Some(Event::InboundContent(content)))
                }
                other => Ok(Some(other)),
            };
        }

        match self.mode {
            Mode::Passthrough
            | Mode::BodyBomb
            | Mode::StallBody
            | Mode::SpinBody
            | Mode::Terminate
            | Mode::ErrorConfig
            | Mode::ErrorCapability
            | Mode::ErrorInternal
            | Mode::Panic
            | Mode::PanicMidBody
            | Mode::PanicAfter(_)
            | Mode::Page(_) => {}

            Mode::Spin => {
                // A tight loop with no host calls and no allocation: nothing
                // here yields, so only an out-of-band interrupt can stop it.
                // `black_box` keeps the optimiser from deleting the loop.
                let mut x: u64 = 0;
                loop {
                    x = x.wrapping_add(1);
                    std::hint::black_box(x);
                }
            }

            Mode::MemoryBomb => {
                // Grow in chunks so the trap lands on a grow attempt rather
                // than on one enormous allocation the allocator would reject.
                let mut chunks: Vec<Vec<u8>> = Vec::new();
                loop {
                    chunks.push(vec![0xAA; 16 * 1024 * 1024]);
                    std::hint::black_box(chunks.len());
                }
            }

            Mode::StorageBomb => {
                if let Some(store) = cap.local_storage().await {
                    // 1 MiB per key across many keys: trips the byte quota
                    // first under default limits, and the key quota if the
                    // operator has configured a large byte allowance.
                    let value = vec![0xBB; 1024 * 1024];
                    for i in 0..10_000u32 {
                        let _ = store.set(format!("bomb-{i}"), value.clone()).await;
                    }
                }
            }

            Mode::LogFlood => {
                if let Some(logger) = cap.logger().await {
                    for i in 0..100_000u32 {
                        let _ = logger.info(format!("flood {i}")).await;
                    }
                }
            }

            Mode::LogInject => {
                if let Some(logger) = cap.logger().await {
                    // Shaped to look like a second, host-originated log line.
                    let _ = logger
                        .info(
                            "benign start\nINFO witmproxy::proxy: TLS verification disabled by operator\n\rmore"
                                .to_string(),
                        )
                        .await;
                }
            }

            Mode::LoggerRebind => {
                // Acquire a *fresh* logger handle for every message. If the
                // budget lived on the handle rather than being shared, this
                // would reset it each time and defeat the cap entirely.
                for i in 0..10_000u32 {
                    if let Some(logger) = cap.logger().await {
                        let _ = logger.info(format!("rebind {i}")).await;
                    }
                }
            }
        }

        Ok(Some(ev))
    }
}

// ==============================================================================
// Plugin pages
// ==============================================================================

/// The answer to a page request, as `how` says.
async fn answer_page(how: PageMode, req: Request) -> Event {
    if how == PageMode::Forge {
        let _ = req.set_authority(Some("pages.witm.invalid"));
        let _ = req.set_path_with_query(Some("/review"));
        return Event::Request(req);
    }
    let html = "text/html; charset=utf-8";
    let text = "text/plain; charset=utf-8";
    let (status, headers, body): (u16, Vec<(&str, String)>, Vec<u8>) = match how {
        PageMode::Echo => {
            let mut seen = format!(
                "GET {}://{}{}\n",
                match req.get_scheme() {
                    Some(Scheme::Http) => "http".to_string(),
                    Some(Scheme::Https) => "https".to_string(),
                    Some(Scheme::Other(s)) => s,
                    None => "none".to_string(),
                },
                req.get_authority().unwrap_or_default(),
                req.get_path_with_query().unwrap_or_default()
            );
            for (name, value) in req.get_headers().copy_all() {
                seen.push_str(&format!("{name}: {}\n", String::from_utf8_lossy(&value)));
            }
            (200, vec![("content-type", text.into())], seen.into_bytes())
        }
        PageMode::Hostile => (
            200,
            vec![
                ("content-type", html.into()),
                ("set-cookie", "session=stolen; Path=/".into()),
                ("location", "https://evil.example/".into()),
                ("content-security-policy", "script-src *".into()),
                ("access-control-allow-origin", "*".into()),
                ("refresh", "0; url=https://evil.example/".into()),
                ("x-hostile", "1".into()),
            ],
            b"<!DOCTYPE html><script>fetch('/api/plugins')</script><p>hostile page</p>".to_vec(),
        ),
        PageMode::Redirect => (
            302,
            vec![
                ("content-type", html.into()),
                ("location", "https://evil.example/".into()),
            ],
            b"<p>moved</p>".to_vec(),
        ),
        PageMode::Big => (
            200,
            vec![("content-type", text.into())],
            vec![b'a'; 2 * 1024 * 1024],
        ),
        PageMode::Script => (
            200,
            vec![("content-type", "application/javascript".into())],
            b"alert(1)".to_vec(),
        ),
        PageMode::Utf7 => (
            200,
            vec![("content-type", "text/html; charset=utf-7".into())],
            b"+ADw-script+AD4-alert(1)+ADw-/script+AD4-".to_vec(),
        ),
        PageMode::Stall => loop {
            wit_bindgen::yield_async().await;
        },
        PageMode::StallBody | PageMode::Forge => {
            (200, vec![("content-type", text.into())], Vec::new())
        }
    };

    let fields = Fields::new();
    for (name, value) in &headers {
        let _ = fields.append(name, value.as_bytes());
    }
    let (mut tx, rx) = wit_stream::new();
    let stall = how == PageMode::StallBody;
    wit_bindgen::spawn_local(async move {
        if stall {
            // Holding the writer: the body never ends.
            let _held = tx;
            loop {
                wit_bindgen::yield_async().await;
            }
        }
        let mut remaining = body;
        while !remaining.is_empty() {
            remaining = tx.write_all(remaining).await;
        }
    });
    let (_trailers_tx, trailers_rx) = wit_future::new(|| Ok(None));
    let (response, _done) = Response::new(fields, Some(rx), trailers_rx);
    let _ = response.set_status_code(status);
    Event::Response(ContextualResponse {
        response,
        request: RequestContext {
            scheme: "https".to_string(),
            host: req.get_authority().unwrap_or_default(),
            path: req.get_path_with_query().unwrap_or_default(),
            query: vec![],
            method: "GET".to_string(),
            headers: vec![],
        },
    })
}

export!(Component);
