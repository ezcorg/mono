// SPDX-License-Identifier: AGPL-3.0-only
//! The decoder against the `wit-bindgen-wrpc` stubs a provider actually runs
//! (the daemon side's review, open item): a real application's two served
//! interfaces (`fixtures/provided-host`, a plugin host's storage and plugin
//! list) give real stubs, generated here as the caller and as the provider.
//!
//! The daemon's route meets those stubs' bytes twice: it decodes a caller's
//! parameters (encoded by the caller's stubs) to admit the call and
//! forwards them as consumed, and it checks the provider's reply (encoded by
//! the provider's stubs) before relaying it. So for generated inputs, each
//! function, both directions:
//!
//! - the caller's stubs encode the parameters (captured at the transport);
//!   [`wit_value`] decodes exactly those bytes to the values passed, and its
//!   own encoder writes the same bytes;
//! - those bytes, sent to the provider's stubs as the daemon sends them,
//!   decode there to the same arguments;
//! - the provider's stubs encode the handler's result; [`wit_value`]
//!   decodes (and checks) exactly those bytes to the value returned.
//!
//! The wasmtime oracle in `wit_value`'s own tests covers random types; this
//! covers the code a provider ships.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::{Arc, Mutex};

use bytes::Bytes;
use futures::StreamExt as _;
use icanhaz_client::{local_pair, Forwarded, ProvidedServer};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use wrpc_transport::Invoke as _;

use crate::wit_value::{self, FuncSig, Ty, Value};

mod provider {
    wit_bindgen_wrpc::generate!({ world: "provider", path: "fixtures/provided-host" });
}
mod caller {
    wit_bindgen_wrpc::generate!({ world: "caller", path: "fixtures/provided-host" });
}
use caller::proxy::host::{plugin_storage as call_storage, plugins as call_plugins};
use provider::exports::proxy::host::{plugin_storage, plugins};

const STORAGE: &str = "proxy:host/plugin-storage@0.1.0";
const PLUGINS: &str = "proxy:host/plugins@0.1.0";

// ==============================================================================
// Inputs, and what the provider answers for them
// ==============================================================================

/// SplitMix64, seeded (`WIT_VALUE_SEED` replays a failure).
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    /// A string: empty, ASCII, multi-byte, or long.
    fn string(&mut self) -> String {
        let n = match self.below(4) {
            0 => 0,
            1 => 1 + self.below(8),
            2 => 1 + self.below(64),
            _ => 200 + self.below(300),
        };
        (0..n)
            .map(|_| match self.below(4) {
                0 => 'é',
                1 => '鍵',
                2 => '🔑',
                _ => char::from(b'a' + self.below(26) as u8),
            })
            .collect()
    }
    /// Bytes: empty, short, or past a 64 KiB frame.
    fn bytes(&mut self) -> Bytes {
        let n = match self.below(3) {
            0 => 0,
            1 => self.below(100),
            _ => 64 * 1024 + self.below(8 * 1024),
        };
        (0..n).map(|_| self.next() as u8).collect()
    }
}

fn seed() -> u64 {
    std::env::var("WIT_VALUE_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0x57_0B5)
}

/// What the test provider answers: a function of its arguments, so the test
/// knows the reply without a channel to the handler.
fn get_reply(key: &str) -> Result<Option<Bytes>, String> {
    match key.len() % 3 {
        0 => Ok(None),
        1 => Ok(Some(Bytes::from(key.repeat(3).into_bytes()))),
        _ => Err(format!("no `{key}`")),
    }
}

fn keys_reply(prefix: &str) -> Result<Vec<String>, String> {
    if prefix.len() % 5 == 4 {
        return Err(prefix.to_string());
    }
    Ok((0..prefix.len() % 7)
        .map(|i| format!("{prefix}{i}"))
        .collect())
}

fn installed_reply(grant: &str) -> Result<Vec<plugins::Plugin>, String> {
    Ok((0..grant.chars().count() % 4)
        .map(|i| plugins::Plugin {
            id: format!("ns/p{i}"),
            publisher: grant.to_string(),
            version: format!("0.{i}.0"),
            enabled: i % 2 == 0,
            capabilities: (0..i).map(|c| format!("{grant}{c}")).collect(),
        })
        .collect())
}

/// The arguments the provider's stubs decoded, per call, as text.
#[derive(Clone, Default)]
struct Provider {
    seen: Arc<Mutex<Vec<String>>>,
}

impl Provider {
    fn saw(&self, what: String) {
        self.seen.lock().expect("test lock").push(what);
    }
}

impl plugin_storage::Handler<Forwarded> for Provider {
    async fn get(
        &self,
        _cx: Forwarded,
        grant: String,
        key: String,
    ) -> anyhow::Result<Result<Option<Bytes>, String>> {
        self.saw(format!("get {grant:?} {key:?}"));
        Ok(get_reply(&key))
    }
    async fn set(
        &self,
        _cx: Forwarded,
        grant: String,
        key: String,
        value: Bytes,
    ) -> anyhow::Result<Result<(), String>> {
        self.saw(format!("set {grant:?} {key:?} {value:?}"));
        Ok(if value.len().is_multiple_of(2) {
            Ok(())
        } else {
            Err(key)
        })
    }
    async fn delete(
        &self,
        _cx: Forwarded,
        grant: String,
        key: String,
    ) -> anyhow::Result<Result<bool, String>> {
        self.saw(format!("delete {grant:?} {key:?}"));
        Ok(Ok(key.len().is_multiple_of(2)))
    }
    async fn keys(
        &self,
        _cx: Forwarded,
        grant: String,
        prefix: String,
    ) -> anyhow::Result<Result<Vec<String>, String>> {
        self.saw(format!("keys {grant:?} {prefix:?}"));
        Ok(keys_reply(&prefix))
    }
}

impl plugins::Handler<Forwarded> for Provider {
    async fn installed(
        &self,
        _cx: Forwarded,
        grant: String,
    ) -> anyhow::Result<Result<Vec<plugins::Plugin>, String>> {
        self.saw(format!("installed {grant:?}"));
        Ok(installed_reply(&grant))
    }
}

// ==============================================================================
// The two ends
// ==============================================================================

/// A transport that keeps the parameters the caller's stubs encoded and
/// fails the call: the bytes, exactly as they would leave the caller.
#[derive(Clone, Default)]
struct Capture(Arc<Mutex<Option<(String, String, Bytes)>>>);

impl wrpc_transport::Invoke for Capture {
    type Context = ();

    async fn invoke<P>(
        &self,
        (): Self::Context,
        instance: &str,
        func: &str,
        params: Bytes,
        _paths: impl AsRef<[P]> + Send,
    ) -> anyhow::Result<(
        wrpc_transport::frame::Outgoing,
        wrpc_transport::frame::Incoming,
    )>
    where
        P: AsRef<[Option<usize>]> + Send + Sync,
    {
        *self.0.lock().expect("test lock") = Some((instance.into(), func.into(), params));
        anyhow::bail!("captured")
    }
}

impl Capture {
    fn take(&self) -> (String, String, Bytes) {
        self.0
            .lock()
            .expect("test lock")
            .take()
            .expect("the stub invoked")
    }
}

/// The signature of `func` in `iface`, from the WIT the stubs come from.
fn sigs() -> Vec<(String, FuncSig)> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/provided-host");
    let mut resolve = wit_parser::Resolve::default();
    let (pkg, _) = resolve
        .push_dir(&dir)
        .expect("the provided-host fixture's WIT");
    let mut out = Vec::new();
    for (name, iface) in &resolve.packages[pkg].interfaces {
        for func in resolve.interfaces[*iface].functions.values() {
            out.push((
                format!("{name}.{}", func.name),
                wit_value::sig_of(&resolve, func).expect("a value signature"),
            ));
        }
    }
    out
}

fn ok(v: Option<Value>) -> Value {
    Value::Result(Ok(v.map(Box::new)))
}

fn err(why: String) -> Value {
    Value::Result(Err(Some(Box::new(Value::String(why)))))
}

fn strings(v: &[String]) -> Value {
    Value::List(v.iter().cloned().map(Value::String).collect())
}

fn plugin_value(p: &plugins::Plugin) -> Value {
    Value::Record(vec![
        Value::String(p.id.clone()),
        Value::String(p.publisher.clone()),
        Value::String(p.version.clone()),
        Value::Bool(p.enabled),
        strings(&p.capabilities),
    ])
}

#[tokio::test]
async fn the_decoder_reads_what_the_generated_stubs_write_both_ways() {
    let seed = seed();
    let mut rng = Rng(seed);
    let sigs = sigs();
    let sig = |name: &str| -> &FuncSig {
        &sigs
            .iter()
            .find(|(n, _)| n == name)
            .unwrap_or_else(|| panic!("{name} in the WIT"))
            .1
    };

    // The provider's stubs, served over the in-memory transport: the
    // daemon's own path to an embedded application.
    let handler = Provider::default();
    let server = Arc::new(ProvidedServer::default());
    let invocations = provider::serve(server.as_ref(), handler.clone())
        .await
        .expect("serve the stubs");
    let _driver = tokio::spawn(async move {
        let mut all = futures::stream::select_all(invocations.into_iter().map(|(_, _, s)| {
            Box::pin(s) as std::pin::Pin<Box<dyn futures::Stream<Item = _> + Send>>
        }));
        while let Some(Ok(answer)) = all.next().await {
            tokio::spawn(answer);
        }
    });
    let (client, listener) = local_pair();
    let _serving = client.serve(server).expect("serve");
    let to_provider = listener.provider();

    let capture = Capture::default();
    for case in 0..200 {
        let grant = rng.string();
        let key = rng.string();
        let value = rng.bytes();
        let which = rng.below(5);
        // The caller's stubs encode; the expected arguments and reply as
        // values, and what the provider's stubs should have decoded.
        let (name, args, reply, saw) = match which {
            0 => {
                let _ = call_storage::get(&capture, (), &grant, &key).await;
                let reply = match get_reply(&key) {
                    Ok(v) => ok(Some(Value::Option(
                        v.map(|b| Box::new(Value::Bytes(b.to_vec()))),
                    ))),
                    Err(why) => err(why),
                };
                (
                    "plugin-storage.get",
                    vec![Value::String(key.clone())],
                    reply,
                    format!("get {grant:?} {key:?}"),
                )
            }
            1 => {
                let _ = call_storage::set(&capture, (), &grant, &key, &value).await;
                let reply = if value.len().is_multiple_of(2) {
                    ok(None)
                } else {
                    err(key.clone())
                };
                (
                    "plugin-storage.set",
                    vec![Value::String(key.clone()), Value::Bytes(value.to_vec())],
                    reply,
                    format!("set {grant:?} {key:?} {value:?}"),
                )
            }
            2 => {
                let _ = call_storage::delete(&capture, (), &grant, &key).await;
                (
                    "plugin-storage.delete",
                    vec![Value::String(key.clone())],
                    ok(Some(Value::Bool(key.len().is_multiple_of(2)))),
                    format!("delete {grant:?} {key:?}"),
                )
            }
            3 => {
                let _ = call_storage::keys(&capture, (), &grant, &key).await;
                let reply = match keys_reply(&key) {
                    Ok(keys) => ok(Some(strings(&keys))),
                    Err(why) => err(why),
                };
                (
                    "plugin-storage.keys",
                    vec![Value::String(key.clone())],
                    reply,
                    format!("keys {grant:?} {key:?}"),
                )
            }
            _ => {
                let _ = call_plugins::installed(&capture, (), &grant).await;
                let reply = match installed_reply(&grant) {
                    Ok(list) => ok(Some(Value::List(list.iter().map(plugin_value).collect()))),
                    Err(why) => err(why),
                };
                (
                    "plugins.installed",
                    vec![],
                    reply,
                    format!("installed {grant:?}"),
                )
            }
        };
        let at = format!("seed {seed}, case {case}, {name}");
        let sig = sig(name);
        let (instance, func, params) = capture.take();
        assert_eq!(instance, if which == 4 { PLUGINS } else { STORAGE }, "{at}");
        assert_eq!(
            format!("{}.{func}", name.split('.').next().unwrap_or("")),
            name
        );

        // The parameters: decoded to what was passed, exactly the bytes, and
        // our encoder writes the same bytes.
        let tys: Vec<&Ty> = sig.params.iter().map(|(_, t)| t).collect();
        let (values, used) = wit_value::decode_values(&tys, &params)
            .unwrap_or_else(|e| panic!("{at}: the stub's parameters: {e}"));
        assert_eq!(used, params.len(), "{at}: every byte, no more");
        let mut expected = vec![Value::String(grant.clone())];
        expected.extend(args);
        assert_eq!(values, expected, "{at}");
        let mut ours = Vec::new();
        for (ty, v) in tys.iter().zip(&values) {
            wit_value::encode_value(ty, v, &mut ours);
        }
        assert_eq!(ours, params.to_vec(), "{at}: the same encoding");

        // Forwarded as the daemon forwards: the provider's stubs decode the
        // same arguments, and their reply decodes to what the handler said.
        let no_paths: [&[Option<usize>]; 0] = [];
        let (mut outgoing, mut incoming) = to_provider
            .invoke((), &instance, &func, params, no_paths)
            .await
            .unwrap_or_else(|e| panic!("{at}: invoke the provider: {e:#}"));
        outgoing.shutdown().await.expect("end the parameters");
        let mut reply_bytes = Vec::new();
        incoming
            .read_to_end(&mut reply_bytes)
            .await
            .unwrap_or_else(|e| panic!("{at}: the reply: {e}"));
        assert_eq!(
            handler.seen.lock().expect("test lock").pop().as_deref(),
            Some(saw.as_str()),
            "{at}: the provider's stubs decoded the same arguments"
        );
        let result = sig.result.as_ref().expect("a result");
        let (got, used) = wit_value::decode_value(result, &reply_bytes)
            .unwrap_or_else(|e| panic!("{at}: the stub's reply: {e}"));
        assert_eq!(used, reply_bytes.len(), "{at}: the whole reply, one value");
        assert_eq!(got, reply, "{at}");
        assert_eq!(
            wit_value::check_values(&[result], &reply_bytes),
            Ok(reply_bytes.len()),
            "{at}: the daemon's reply check accepts it"
        );
    }
}
