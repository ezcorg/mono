// SPDX-License-Identifier: AGPL-3.0-only
//! The browser bindings: [`SyncEndpoint`] and [`SyncConnection`] as JS
//! classes, `Endpoint` and `Connection`.
//!
//! Each method that waits returns a `Promise`. wasm-bindgen cannot export an
//! `async fn` borrowing `&self` (the future must be `'static`), so the
//! classes hold an `Rc` of the core type and each such method moves a clone
//! into `future_to_promise`. The TypeScript types those promises resolve to
//! are given with `unchecked_return_type`, so the generated `.d.ts` reads
//! `Promise<Connection>` rather than `Promise<any>`.
//!
//! Errors reach JS as `Error`s whose message is the whole context chain
//! (`connect to …: …`), the way the core reports them.

use std::rc::Rc;
use std::str::FromStr;

use iroh::RelayUrl;
use js_sys::{Promise, Uint8Array};
use n0_future::time::Duration;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;

use crate::{Network, Options, SyncConnection, SyncEndpoint};

/// Sends iroh's `tracing` events at `level` and above (`"error"`, `"warn"`,
/// `"info"`, `"debug"`, `"trace"`) to the console. Once per worker, before
/// `bind`; a browser build has nowhere else to put them.
#[wasm_bindgen(js_name = enableLogging)]
pub fn enable_logging(level: &str) -> Result<(), JsValue> {
    let level = tracing::Level::from_str(level)
        .map_err(|error| JsError::new(&format!("parse the log level: {error}")))?;
    let config = wasm_tracing::WasmLayerConfig::new()
        .set_max_level(level)
        .set_report_logs_in_timings(false)
        .to_owned();
    wasm_tracing::set_as_global_default_with_config(config)
        .map_err(|error| JsError::new(&format!("start logging: {error}")).into())
}

/// An `anyhow` error as a JS `Error`, context chain and all.
fn js_error(error: anyhow::Error) -> JsValue {
    JsError::new(&crate::describe(&error)).into()
}

/// An iroh endpoint for the sync protocol (`ezco/sync/0`, a channel per
/// ALPN suffix), relay-only in a browser.
#[wasm_bindgen]
pub struct Endpoint {
    inner: Rc<SyncEndpoint>,
}

#[wasm_bindgen]
impl Endpoint {
    /// Binds an endpoint with the device's 32-byte `secret` (generated when
    /// absent; read it back with `secret()` and keep it) on n0's public
    /// relays, or on `relay` (a URL) alone. `publish` (default false)
    /// announces the id and home relay to n0's pkarr DNS (see the crate's
    /// `Options::publish` for why it is off); `connect_timeout_ms` bounds
    /// `connect` (default 10 000). Resolves once bound, before a relay
    /// answers: await `online()` before handing out `address()`.
    #[wasm_bindgen(unchecked_return_type = "Promise<Endpoint>")]
    pub fn bind(
        secret: Option<Vec<u8>>,
        relay: Option<String>,
        publish: Option<bool>,
        connect_timeout_ms: Option<u32>,
    ) -> Promise {
        future_to_promise(async move {
            let secret = match secret {
                Some(bytes) => Some(
                    <[u8; 32]>::try_from(bytes.as_slice())
                        .map_err(|_wrong_length| JsError::new("a secret key is 32 bytes"))?,
                ),
                None => None,
            };
            let network = match relay {
                Some(url) => Network::Relay(
                    RelayUrl::from_str(&url)
                        .map_err(|error| JsError::new(&format!("parse the relay url: {error}")))?,
                ),
                None => Network::N0,
            };
            let inner = SyncEndpoint::bind(Options {
                secret,
                network,
                publish: publish.unwrap_or(false),
                connect_timeout: connect_timeout_ms.map(|ms| Duration::from_millis(ms.into())),
            })
            .await
            .map_err(js_error)?;
            Ok(Endpoint {
                inner: Rc::new(inner),
            }
            .into())
        })
    }

    /// The endpoint id (the public key, lowercase hex): the identity.
    pub fn id(&self) -> String {
        self.inner.id()
    }

    /// The 32-byte secret key, for the host to keep.
    pub fn secret(&self) -> Uint8Array {
        Uint8Array::from(self.inner.secret().as_slice())
    }

    /// `iroh:<id>;relay=<url>`; without `;relay=` until a relay answers.
    pub fn address(&self) -> String {
        self.inner.address().to_string()
    }

    /// Resolves once a home relay answers (never, when none does: time it
    /// out).
    #[wasm_bindgen(unchecked_return_type = "Promise<void>")]
    pub fn online(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            inner.online().await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Answers connections on `channel` (`""` for none) from now on.
    pub fn listen(&self, channel: &str) -> Result<(), JsValue> {
        self.inner.listen(channel).map_err(js_error)
    }

    /// Stops answering connections on `channel`.
    pub fn unlisten(&self, channel: &str) {
        self.inner.unlisten(channel);
    }

    /// Connects to `address` on `channel` (default `""`).
    #[wasm_bindgen(unchecked_return_type = "Promise<Connection>")]
    pub fn connect(&self, address: String, channel: Option<String>) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let connection = inner
                .connect(&address, channel.as_deref().unwrap_or_default())
                .await
                .map_err(js_error)?;
            Ok(Connection {
                inner: Rc::new(connection),
            }
            .into())
        })
    }

    /// The next connection opened to this endpoint on a channel it listens
    /// on, or `undefined` once it is closed.
    #[wasm_bindgen(unchecked_return_type = "Promise<Connection | undefined>")]
    pub fn accept(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            Ok(match inner.accept().await {
                Some(connection) => Connection {
                    inner: Rc::new(connection),
                }
                .into(),
                None => JsValue::UNDEFINED,
            })
        })
    }

    /// Closes every connection and the endpoint.
    #[wasm_bindgen(unchecked_return_type = "Promise<void>")]
    pub fn close(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            inner.close().await;
            Ok(JsValue::UNDEFINED)
        })
    }
}

/// A connection to another endpoint: its one bidirectional stream.
#[wasm_bindgen]
pub struct Connection {
    inner: Rc<SyncConnection>,
}

#[wasm_bindgen]
impl Connection {
    /// The other end's endpoint id, proven by the handshake.
    pub fn remote(&self) -> String {
        self.inner.remote()
    }

    /// The channel it was opened on (`""` for none).
    pub fn channel(&self) -> String {
        self.inner.channel().to_owned()
    }

    /// Writes all of `bytes`; resolves when QUIC took them (the peer's
    /// window had room), which is the backpressure.
    #[wasm_bindgen(unchecked_return_type = "Promise<void>")]
    pub fn write(&self, bytes: Vec<u8>) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            inner.write(&bytes).await.map_err(js_error)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// The next bytes that arrived, or `undefined` at the end of the stream.
    #[wasm_bindgen(unchecked_return_type = "Promise<Uint8Array | undefined>")]
    pub fn read(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            Ok(match inner.read().await.map_err(js_error)? {
                Some(bytes) => Uint8Array::from(bytes.as_slice()).into(),
                None => JsValue::UNDEFINED,
            })
        })
    }

    /// Finishes the stream and closes the connection.
    #[wasm_bindgen(unchecked_return_type = "Promise<void>")]
    pub fn close(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            inner.close().await;
            Ok(JsValue::UNDEFINED)
        })
    }
}
