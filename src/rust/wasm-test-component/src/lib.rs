// SPDX-License-Identifier: AGPL-3.0-only
use crate::{
    exports::witmproxy::plugin::witm_plugin::{
        Capability, CapabilityProvider, ConfigureError, Guest, GuestPlugin,
        Plugin as PluginResource, PluginError, PluginManifest, UserInput,
    },
    witmproxy::plugin::capabilities::{
        AnnotationField, AnnotationItem, AnnotationSource, AnnotationStatus, AnnotationVerdict,
        CapabilityKind, CompletionRequest, Content, ContextualResponse, Event, EventKind, Message,
        Request, Response, Role, ServiceError, Usage,
    },
};

wit_bindgen::generate!({
    world: "witmproxy:plugin/plugin",
    path: "../../apps/witmproxy/wit",
    generate_all
});

use crate::ezco::ezcap::types::Scope;
use crate::wasi::http::types::Fields;

const PUBLIC_KEY_BYTES: &[u8] = include_bytes!("../key.public");

/// The plugin's name, one literal: the tests' twin of this plugin is this
/// component with these bytes patched, so the twin knows its own name too
/// (read through `black_box`, so the comparison reads the patched bytes
/// rather than constants the compiler folded in).
const NAME: &str = "wasm-test-component";

struct Component;

impl Guest for Component {
    type Plugin = PluginInstance;

    async fn manifest() -> PluginManifest {
        PluginManifest {
            name: NAME.to_string(),
            namespace: "ezco".to_string(),
            author: "theo".to_string(),
            version: "0.0.1".to_string(),
            description: "A test plugin".to_string(),
            metadata: vec![],
            capabilities: vec![
                Capability {
                    kind: CapabilityKind::HandleEvent(EventKind::Connect),
                    scope: Scope {
                        when: "true".to_string(),
                        allow: "true".into(),
                    }
                },
                Capability {
                    kind: CapabilityKind::HandleEvent(EventKind::Request),
                    scope: Scope {
                        when: "request.host() != 'donotprocess.com' && !('skipthis' in request.headers() && 'true' in request.headers()['skipthis'])".to_string(),
                        allow: "true".into(),
                    }
                },
                Capability {
                    kind: CapabilityKind::HandleEvent(EventKind::Response),
                    scope: Scope {
                        when: "request.host() != 'donotprocess.com' && !('skipthis' in request.headers() && 'true' in request.headers()['skipthis'])".to_string(),
                        allow: "true".into(),
                    }
                },
                Capability {
                    kind: CapabilityKind::HandleEvent(EventKind::InboundContent),
                    scope: Scope {
                        when: "content.content_type() == 'text/html'".to_string(),
                        allow: "true".into(),
                    }
                },
                // For the grant tests: a response to a request carrying
                // `x-witm-probe: <key>` writes that key, and says how the
                // call went in `x-witm-storage`.
                Capability {
                    kind: CapabilityKind::LocalStorage,
                    scope: Scope {
                        when: "true".to_string(),
                        allow: "true".into(),
                    }
                }
            ],
            license: "MIT".to_string(),
            url: "https://example.com".to_string(),
            publickey: PUBLIC_KEY_BYTES.to_vec(),
            configuration: vec![],
        }
    }
}

struct PluginInstance {
    _config: Vec<UserInput>,
}

impl GuestPlugin for PluginInstance {
    async fn create(config: Vec<UserInput>) -> Result<PluginResource, ConfigureError> {
        Ok(PluginResource::new(PluginInstance { _config: config }))
    }

    async fn handle(
        &self,
        ev: Event,
        cp: CapabilityProvider,
    ) -> Result<Option<Event>, PluginError> {
        match ev {
            Event::Request(req) => {
                let authority = req.get_authority();
                let path_with_query = req.get_path_with_query();
                let scheme = req.get_scheme();
                let old_headers = req.get_headers();

                // Clone to get mutable headers
                let headers = old_headers.clone();
                let val = "req".as_bytes().to_vec();
                headers.set("witmproxy", &[val]).unwrap();

                let (_, result_rx) = wit_future::new(|| Ok(()));
                let (body, trailers) = Request::consume_body(req, result_rx);
                let (new_req, _) = Request::new(headers, Some(body), trailers, None);
                let _ = new_req.set_authority(authority.as_deref());
                let _ = new_req.set_path_with_query(path_with_query.as_deref());
                let _ = new_req.set_scheme(scheme.as_ref());
                Ok(Some(Event::Request(new_req)))
            }
            Event::Response(ContextualResponse { response, request }) => {
                let old_headers = response.get_headers();

                // Clone to get mutable headers
                let headers = old_headers.clone();
                let val = "res".as_bytes().to_vec();
                headers.set("witmproxy", &[val]).unwrap();
                // `x-witm-only: <name>`: only that plugin runs the probes.
                let mine = header(&request.headers, "x-witm-only")
                    .is_none_or(|n| n == std::hint::black_box(NAME));
                if mine {
                    probes(&cp, &request.headers, &headers).await;
                }
                let (_, result_rx) = wit_future::new(|| Ok(()));
                let (body, trailers) = Response::consume_body(response, result_rx);
                let (new_res, _) = Response::new(headers, Some(body), trailers);
                Ok(Some(Event::Response(ContextualResponse {
                    response: new_res,
                    request,
                })))
            }
            Event::InboundContent(content) => {
                let (mut tx, rx) = wit_stream::new();
                // Consumes `content` and hands back a body-less one; the old
                // handle is gone, so a second take is a compile error rather
                // than a silent empty read.
                let (data, content) = Content::consume_body(content).await;

                // Spawn a task to prepend new_html to the original content
                // Because writing to `tx` will block until `rx` is read
                wit_bindgen::spawn_local(async move {
                    let new_html = "<!-- Processed by `wasm-test-component` plugin -->\n"
                        .as_bytes()
                        .to_vec();
                    let _ = tx.write_all(new_html).await;
                    let collected = data.collect().await;
                    let _ = tx.write_all(collected).await;
                });

                // Return the modified stream
                content.set_body(rx).await;
                Ok(Some(Event::InboundContent(content)))
            }
            Event::Timer(ctx) => Ok(Some(Event::Timer(ctx))),
        }
    }
}

/// The storage and served-capability probes a request asks for, each
/// reported in a header of the response `out`.
async fn probes(cp: &CapabilityProvider, headers: &[(String, Vec<String>)], out: &Fields) {
    if let Some(key) = probe_key(headers) {
        let outcome = probe_storage(cp, key).await;
        out.set("x-witm-storage", &[outcome.into_bytes()]).unwrap();
    }
    // The capabilities icanhaz serves, for the inference tests:
    // each reports how its call went in a response header.
    if let Some(prompt) = header(headers, "x-witm-infer") {
        let outcome = probe_complete(cp, headers, prompt).await;
        out.set("x-witm-inference", &[outcome.into_bytes()])
            .unwrap();
    }
    if let Some(prompt) = header(headers, "x-witm-infer-stream") {
        let (text, outcome) = probe_stream(cp, headers, prompt).await;
        out.set("x-witm-stream-text", &[text.into_bytes()]).unwrap();
        out.set("x-witm-inference", &[outcome.into_bytes()])
            .unwrap();
    }
    if let Some(items) = header(headers, "x-witm-annotate") {
        let outcome = probe_annotate(cp, headers, items).await;
        out.set("x-witm-annotations", &[outcome.into_bytes()])
            .unwrap();
    }
}

/// The key a request asks the storage probe to write, if it asks.
fn probe_key(headers: &[(String, Vec<String>)]) -> Option<String> {
    header(headers, "x-witm-probe")
}

/// A request header's first value.
fn header(headers: &[(String, Vec<String>)], name: &str) -> Option<String> {
    headers
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .and_then(|(_, values)| values.first().cloned())
}

/// What a `service-error` reads as in a probe's header.
fn service_error(err: ServiceError) -> String {
    use crate::ezco::ezcap::types::CapabilityError;
    match err {
        ServiceError::Capability(CapabilityError::Denied(sentence)) => {
            format!("denied: {sentence}")
        }
        ServiceError::Capability(CapabilityError::Unavailable) => "unavailable".to_string(),
        ServiceError::Unreachable(why) => format!("unreachable: {why}"),
        ServiceError::Failed(why) => format!("failed: {why}"),
    }
}

/// The completion a probe asks for: `prompt` as the one user turn, the
/// model `x-witm-model` names (`echo` unless it says), at most
/// `x-witm-max-tokens` tokens (the daemon's ceiling unless it says).
fn completion_request(headers: &[(String, Vec<String>)], prompt: String) -> CompletionRequest {
    CompletionRequest {
        model: header(headers, "x-witm-model").unwrap_or_else(|| "echo".to_string()),
        system: None,
        messages: vec![Message {
            role: Role::User,
            content: prompt,
        }],
        max_tokens: header(headers, "x-witm-max-tokens")
            .and_then(|n| n.parse().ok())
            .unwrap_or(0),
        temperature: None,
    }
}

/// Complete `prompt` through the inference capability: `ok <in>/<out>:
/// <text>`, the error as [`service_error`] writes it, or `none` when the
/// provider handed out no model.
async fn probe_complete(
    cp: &CapabilityProvider,
    headers: &[(String, Vec<String>)],
    prompt: String,
) -> String {
    let Some(model) = cp.inference().await else {
        return "none".to_string();
    };
    match model.complete(completion_request(headers, prompt)).await {
        Ok(done) => format!(
            "ok {}/{}: {}",
            done.usage.input_tokens, done.usage.output_tokens, done.text
        ),
        Err(err) => service_error(err),
    }
}

/// Stream `prompt`'s completion: the text read off the stream, and how the
/// future said it ended (as [`probe_complete`] writes it, without the text).
async fn probe_stream(
    cp: &CapabilityProvider,
    headers: &[(String, Vec<String>)],
    prompt: String,
) -> (String, String) {
    let Some(model) = cp.inference().await else {
        return (String::new(), "none".to_string());
    };
    match model.stream(completion_request(headers, prompt)).await {
        Ok((text, ended)) => {
            // `x-witm-stream-read`: `none` keeps the stream and never reads
            // it; `drop` lets go of it unread; anything else reads it all.
            let text = match header(headers, "x-witm-stream-read").as_deref() {
                Some("none") => {
                    let ended = ended.await;
                    drop(text);
                    return (String::new(), ended_text(ended));
                }
                Some("drop") => {
                    drop(text);
                    return (String::new(), ended_text(ended.await));
                }
                _ => String::from_utf8_lossy(&text.collect().await).into_owned(),
            };
            (text, ended_text(ended.await))
        }
        Err(err) => (String::new(), service_error(err)),
    }
}

/// How a stream's future said it ended.
fn ended_text(ended: Result<Usage, ServiceError>) -> String {
    match ended {
        Ok(usage) => format!("ok {}/{}", usage.input_tokens, usage.output_tokens),
        Err(err) => service_error(err),
    }
}

/// Annotate the items `x-witm-annotate` lists (`<url>|<title>` separated by
/// `;`, each a video), waiting `x-witm-wait-ms` (default 5000): one
/// `<status>,<source>,<verdict>,<label>=<score> ...` per outcome, separated
/// by `;`, `-` for what an outcome lacks; the error as [`service_error`]
/// writes it; or `none` when the provider handed out no annotator.
async fn probe_annotate(
    cp: &CapabilityProvider,
    headers: &[(String, Vec<String>)],
    items: String,
) -> String {
    let Some(annotator) = cp.annotator().await else {
        return "none".to_string();
    };
    let items: Vec<AnnotationItem> = items
        .split(';')
        .filter(|item| !item.is_empty())
        .map(|item| {
            let (url, title) = item.split_once('|').unwrap_or((item, ""));
            AnnotationItem {
                subject: url.to_string(),
                medium: "video".to_string(),
                metadata: vec![AnnotationField {
                    name: "title".to_string(),
                    value: title.to_string(),
                }],
                context: vec![],
                parts: vec![],
            }
        })
        .collect();
    let wait_ms = header(headers, "x-witm-wait-ms")
        .and_then(|n| n.parse().ok())
        .unwrap_or(5000);
    match annotator.annotate(items, wait_ms).await {
        Ok(outcomes) => outcomes
            .iter()
            .map(|o| {
                let status = match o.status {
                    AnnotationStatus::Annotated => "annotated",
                    AnnotationStatus::Pending => "pending",
                    AnnotationStatus::Denied => "denied",
                    AnnotationStatus::Failed => "failed",
                    AnnotationStatus::Unavailable => "unavailable",
                    AnnotationStatus::Budget => "budget",
                    AnnotationStatus::Unreachable => "unreachable",
                };
                let source = match o.source {
                    Some(AnnotationSource::Model) => "model",
                    Some(AnnotationSource::Rules) => "rules",
                    Some(AnnotationSource::Store) => "store",
                    None => "-",
                };
                let verdict = match o.verdict {
                    Some(AnnotationVerdict::WorthIt) => "worth-it",
                    Some(AnnotationVerdict::NotWorthIt) => "not-worth-it",
                    Some(AnnotationVerdict::Undecided) => "undecided",
                    None => "-",
                };
                let labels: Vec<String> = o
                    .annotation
                    .iter()
                    .flat_map(|a| a.labels.iter())
                    .map(|l| format!("{}={}", l.name, l.score))
                    .collect();
                format!("{status},{source},{verdict},{}", labels.join(" "))
            })
            .collect::<Vec<_>>()
            .join(";"),
        Err(err) => service_error(err),
    }
}

/// Write `key` through the local-storage capability and say how it went:
/// `ok`, `denied: <the scope as sentences>`, `unavailable`, or `none` when
/// the provider handed out no storage at all.
async fn probe_storage(cp: &CapabilityProvider, key: String) -> String {
    use crate::ezco::ezcap::types::CapabilityError;
    let Some(storage) = cp.local_storage().await else {
        return "none".to_string();
    };
    match storage.set(key, b"1".to_vec()).await {
        Ok(()) => "ok".to_string(),
        Err(CapabilityError::Denied(sentences)) => format!("denied: {sentences}"),
        Err(CapabilityError::Unavailable) => "unavailable".to_string(),
    }
}

export!(Component);
