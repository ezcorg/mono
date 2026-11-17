// SPDX-License-Identifier: AGPL-3.0-only
use anyhow::Result;
use wasmtime::Store;
use wasmtime_wasi_http::WasiHttpView;
use wasmtime_wasi_http::p3::Response;

use crate::events::Event;
use crate::plugins::cel::{CelRequest, CelResponse, CelTime};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::{
    ContextualResponse as WasiContextualResponse, RequestContext,
};
use crate::wasm::{
    Host,
    bindgen::{Event as WasmEvent, witmproxy::plugin::capabilities::EventKind},
};

pub struct ContextualResponse {
    pub request: RequestContext,
    pub response: Response,
}

impl Event for ContextualResponse {
    fn kind(&self) -> EventKind {
        EventKind::Response
    }

    fn requested_hosts(&self) -> Vec<String> {
        vec![self.request.host.clone()]
    }

    fn into_event_data(self: Box<Self>, store: &mut Store<Host>) -> Result<WasmEvent> {
        let handle = store.data_mut().http().table.push(self.response)?;
        let response = WasiContextualResponse {
            request: self.request,
            response: handle,
        };
        Ok(WasmEvent::Response(response))
    }

    fn into_event_data_watched(
        self: Box<Self>,
        store: &mut Store<Host>,
        watch: crate::events::recovery::BodyWatch,
    ) -> Result<WasmEvent> {
        use http_body_util::BodyExt;
        let Self { request, response } = *self;
        // Handle moves, as for the recoverable path: no bytes are copied.
        let res = response
            .into_http(&mut *store, async { Ok(()) })
            .map_err(|e| anyhow::anyhow!("failed to unwrap response to watch it: {e:?}"))?;
        let res = res.map(|body| {
            crate::events::recovery::WatchedBody::wrap(
                body.map_err(crate::proxy::utils::wasi_error_to_code)
                    .boxed_unsync(),
                watch,
            )
        });
        let (wasi, _io) = Response::from_http(wasmtime_wasi_http::default_hooks(), res);
        let handle = store.data_mut().http().table.push(wasi)?;
        Ok(WasmEvent::Response(WasiContextualResponse {
            request,
            response: handle,
        }))
    }

    fn into_event_data_recoverable(
        self: Box<Self>,
        store: &mut Store<Host>,
        terms: crate::events::recovery::RecordingTerms,
    ) -> Result<(WasmEvent, Option<crate::events::recovery::EventShadow>)> {
        use crate::events::recovery::{EventShadow, TeeBody};
        use http_body_util::BodyExt;

        let Self { request, response } = *self;

        // Same round-trip as the request path: the body is inside an opaque
        // `wasi:http` resource, and both conversions are handle moves.
        let res = response
            .into_http(&mut *store, async { Ok(()) })
            .map_err(|e| anyhow::anyhow!("failed to unwrap response for recovery: {e:?}"))?;

        let (parts, body) = res.into_parts();
        let status = parts.status;
        let version = parts.version;
        let headers = parts.headers.clone();

        let body = body
            .map_err(crate::proxy::utils::wasi_error_to_code)
            .boxed_unsync();
        let body = match &terms.watch {
            Some(watch) => crate::events::recovery::WatchedBody::wrap(body, watch.clone()),
            None => body,
        };
        let (teed, recording) = TeeBody::wrap(body, terms);

        let mut rebuilt = hyper::Response::new(teed);
        *rebuilt.status_mut() = parts.status;
        *rebuilt.version_mut() = parts.version;
        *rebuilt.headers_mut() = parts.headers;

        let (wasi, _io) = Response::from_http(wasmtime_wasi_http::default_hooks(), rebuilt);
        let handle = store.data_mut().http().table.push(wasi)?;

        Ok((
            WasmEvent::Response(WasiContextualResponse {
                request: request.clone(),
                response: handle,
            }),
            Some(EventShadow::Response {
                status,
                version,
                headers,
                request,
                recording,
            }),
        ))
    }

    fn register_cel_env<'a>(env: cel_cxx::EnvBuilder<'a>) -> Result<cel_cxx::EnvBuilder<'a>>
    where
        Self: Sized,
    {
        let env = env
            .declare_variable::<CelResponse>("response")?
            .register_member_function("status", CelResponse::status)?
            .register_member_function("headers", CelResponse::headers)?;
        Ok(env)
    }

    fn bind_cel_activation<'a>(
        &'a self,
        activation: cel_cxx::Activation<'a>,
    ) -> Option<cel_cxx::Activation<'a>> {
        activation
            .bind_variable("request", CelRequest::from(&self.request))
            .ok()
            .and_then(|a| {
                a.bind_variable("response", CelResponse::from(&self.response))
                    .ok()
            })
            .and_then(|a| a.bind_variable("time", CelTime::now()).ok())
    }
}
