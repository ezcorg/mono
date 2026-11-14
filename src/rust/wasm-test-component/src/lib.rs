// SPDX-License-Identifier: AGPL-3.0-only
use crate::{
    exports::witmproxy::plugin::witm_plugin::{
        Capability, CapabilityProvider, ConfigureError, Guest, GuestPlugin,
        Plugin as PluginResource, PluginError, PluginManifest, UserInput,
    },
    witmproxy::plugin::capabilities::{
        CapabilityKind, Content, ContextualResponse, Event, EventKind, Request, Response,
    },
};

wit_bindgen::generate!({
    world: "witmproxy:plugin/plugin",
    path: "../../apps/witmproxy/wit",
    generate_all
});

use crate::ezco::ezcap::types::Scope;

const PUBLIC_KEY_BYTES: &[u8] = include_bytes!("../key.public");

struct Component;

impl Guest for Component {
    type Plugin = PluginInstance;

    async fn manifest() -> PluginManifest {
        PluginManifest {
            name: "wasm-test-component".to_string(),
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
                if let Some(key) = probe_key(&request.headers) {
                    let outcome = probe_storage(&cp, key).await;
                    headers
                        .set("x-witm-storage", &[outcome.into_bytes()])
                        .unwrap();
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

/// The key a request asks the storage probe to write, if it asks.
fn probe_key(headers: &[(String, Vec<String>)]) -> Option<String> {
    headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("x-witm-probe"))
        .and_then(|(_, values)| values.first().cloned())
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
