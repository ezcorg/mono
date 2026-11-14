// SPDX-License-Identifier: AGPL-3.0-only
//! What witmproxy serves to other programs through the icanhaz daemon
//! (`witmproxy:host`, `wit/host/host.wit`; `provided.md`, "What witmproxy
//! registers, and why"):
//!
//! - `plugin-storage`: one installed plugin's storage, the plugin being the
//!   grant's pin;
//! - `plugins`: the installed plugins, read-only.
//!
//! **The route.** witmproxy declares both interfaces (`applications.declare`
//! with `serve`) on every socket it opens to the daemon
//! ([`icanhaz_client::MuxClient::declaring`]); the daemon gates each call
//! against the caller's grant and forwards the admitted ones over
//! witmproxy's own socket, where [`Serving`]'s server answers them
//! ([`icanhaz_client::MuxClient::serving`]; embedded, over the in-memory
//! transport, [`icanhaz_client::LocalClient::serve`]). Nothing listens at
//! witmproxy and nothing dials it. Over iroh the daemon forwards nothing yet,
//! so witmproxy declares its kinds there without `serve`; with no daemon
//! (`off`) nothing is served at all.
//!
//! **What a handler trusts.** Only the first argument, the daemon's call
//! context ([`CallContext`]): the server is fed by the daemon's streams on a
//! socket whose session witmproxy proved, and by nothing else, so on this
//! path that argument is the daemon's word. The plugin a storage call acts
//! on is the context's pin, fixed when the human consented; no argument
//! names a plugin. The daemon has already admitted the call against the
//! grant's scope (a clause sees `call.args.key`), so a handler does not
//! check a scope again.
//!
//! **The proxy's path.** Every call runs on its own task, touches the
//! plugin storage's lock as a plugin's own call does (briefly, never across
//! anything slow), and stops when the daemon resets the stream. The daemon
//! bounds what is in flight (64 per provider, 16 per grant) and how long a
//! call may take (10 s).

use std::sync::{Arc, RwLock, Weak};

use anyhow::{Context as _, Result};
use bytes::Bytes;
use futures::StreamExt as _;
use icanhaz_client::applications::Served as ServedWire;
use icanhaz_client::{CallContext, Forwarded, ProvidedServer};
use tracing::debug;

use crate::plugins::registry::PluginRegistry;

/// The handlers' bindings, generated from `wit/host` (world `provider`).
pub mod bindings {
    wit_bindgen_wrpc::generate!({ world: "provider", path: "wit/host" });
}

use bindings::exports::witmproxy::host::plugin_storage;
use bindings::exports::witmproxy::host::plugins;

/// The kind of one plugin's storage, as a grant names it.
pub const PLUGIN_STORAGE: &str = "witmproxy:host/plugin-storage@0.1.0";
/// The kind of the read-only plugin list.
pub const PLUGINS: &str = "witmproxy:host/plugins@0.1.0";

/// What witmproxy declares it serves: storage needs a pin (the plugin), the
/// plugin list does not.
pub fn served() -> Vec<ServedWire> {
    vec![
        ServedWire {
            interface: PLUGIN_STORAGE.to_string(),
            pin_required: true,
        },
        ServedWire {
            interface: PLUGINS.to_string(),
            pin_required: false,
        },
    ]
}

/// The most bytes one reply may carry: the daemon relays at most 4 MiB and
/// drops a larger reply, which a caller would see as an unreachable
/// provider. A value or key list near that is refused here instead, with a
/// reason the caller can read. The margin covers the result's framing.
const MAX_REPLY: usize = 4 * 1024 * 1024 - 64 * 1024;

// witmproxy's own bounds (host review 11, finding 5). The daemon bounds
// what it forwards (64 calls per provider, 1 MiB of parameters), but the
// daemon is trusted, not obeyed: a compromised one sends what it likes.

/// The most forwarded calls served at once: past it a call is refused at
/// once with an error result.
pub const MAX_IN_FLIGHT: usize = 64;

/// The most bytes one forwarded call's parameters may have: past it the
/// call is not decoded and ends with no reply (the route's failure). The
/// size of a reply, the daemon's own bound the other way; legitimate calls
/// are a quarter of it (the daemon forwards 1 MiB at most).
pub const MAX_PARAMS: usize = 4 * 1024 * 1024;

/// The longest manifest string `plugins.installed` passes on.
const MAX_FIELD: usize = 1024;

/// `text`, cut to at most [`MAX_FIELD`] bytes at a character boundary and
/// marked with `…` when cut.
fn bounded(text: String) -> String {
    if text.len() <= MAX_FIELD {
        return text;
    }
    let mut end = MAX_FIELD - '…'.len_utf8();
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

// ==============================================================================
// Serving
// ==============================================================================

/// witmproxy's server for the daemon's forwarded calls: the generated
/// handlers registered on a [`ProvidedServer`], their invocations driven on
/// a task, and the slot the plugin registry is attached to once it exists.
/// Dropped with the last [`crate::plugins::icanhaz::Icanhaz`] holding it,
/// which stops the task (and, embedded, the in-memory serve).
pub struct Serving {
    server: Arc<ProvidedServer>,
    handlers: Handlers,
    _driver: tokio_util::task::AbortOnDropHandle<()>,
    /// Embedded: the in-memory transport's serve, held for its life.
    local: std::sync::Mutex<Option<tokio_util::task::AbortOnDropHandle<()>>>,
}

impl std::fmt::Debug for Serving {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Serving")
    }
}

impl Serving {
    /// Register the handlers and start driving their invocations. The
    /// registry is attached later ([`Serving::attach`]): the daemon's client
    /// exists before the registry does, and a call before then is an error
    /// result ("witmproxy is starting").
    pub async fn start() -> Result<Self> {
        let server = Arc::new(ProvidedServer::default().with_max_params(MAX_PARAMS));
        let handlers = Handlers::default();
        let invocations = bindings::serve(server.as_ref(), handlers.clone())
            .await
            .context("register witmproxy's served interfaces")?;
        // One stream per function; each item is one invocation whose
        // parameters were read, to be answered on its own task so a slow
        // call delays no other.
        let mut all = futures::stream::select_all(invocations.into_iter().map(|(_, _, s)| {
            Box::pin(s) as std::pin::Pin<Box<dyn futures::Stream<Item = _> + Send>>
        }));
        let driver = tokio::spawn(async move {
            while let Some(invocation) = all.next().await {
                match invocation {
                    Ok(answer) => {
                        tokio::spawn(async move {
                            if let Err(err) = answer.await {
                                debug!(?err, "a forwarded call was not answered");
                            }
                        });
                    }
                    Err(err) => debug!(?err, "a forwarded call did not decode"),
                }
            }
        });
        Ok(Self {
            server,
            handlers,
            _driver: tokio_util::task::AbortOnDropHandle::new(driver),
            local: std::sync::Mutex::new(None),
        })
    }

    /// The server to hand the daemon's client.
    pub fn server(&self) -> Arc<ProvidedServer> {
        Arc::clone(&self.server)
    }

    /// Answer from `registry` from now on.
    pub fn attach(&self, registry: &Arc<PluginRegistry>) {
        *self
            .handlers
            .registry
            .write()
            .unwrap_or_else(|e| e.into_inner()) = Arc::downgrade(registry);
    }

    /// Keep the in-memory transport's serve (embedded) for this server's life.
    pub fn hold_local(&self, serve: tokio_util::task::AbortOnDropHandle<()>) {
        *self.local.lock().unwrap_or_else(|e| e.into_inner()) = Some(serve);
    }

    /// Hold every call before it acts until the returned guard is dropped
    /// (tests: a call in flight when witmproxy goes).
    #[cfg(test)]
    pub(crate) async fn stall(&self) -> tokio::sync::OwnedRwLockWriteGuard<()> {
        Arc::clone(&self.handlers.stall).write_owned().await
    }

    /// How many calls are held by [`Serving::stall`] now (tests).
    #[cfg(test)]
    pub(crate) fn stalled(&self) -> usize {
        self.handlers
            .stalled
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// How many held calls heard the daemon's reset (tests).
    #[cfg(test)]
    pub(crate) fn resets(&self) -> usize {
        self.handlers
            .resets
            .load(std::sync::atomic::Ordering::SeqCst)
    }
}

// ==============================================================================
// The handlers
// ==============================================================================

/// What every handler shares: where the plugins are. A weak reference, so
/// the registry (which holds the daemon's client, which holds this) is not
/// kept alive by its own server.
#[derive(Clone)]
struct Handlers {
    registry: Arc<RwLock<Weak<PluginRegistry>>>,
    /// [`MAX_IN_FLIGHT`] permits, one per call being answered.
    in_flight: Arc<tokio::sync::Semaphore>,
    #[cfg(test)]
    stall: Arc<tokio::sync::RwLock<()>>,
    #[cfg(test)]
    stalled: Arc<std::sync::atomic::AtomicUsize>,
    #[cfg(test)]
    resets: Arc<std::sync::atomic::AtomicUsize>,
}

impl Default for Handlers {
    fn default() -> Self {
        Self {
            registry: Arc::default(),
            in_flight: Arc::new(tokio::sync::Semaphore::new(MAX_IN_FLIGHT)),
            #[cfg(test)]
            stall: Arc::default(),
            #[cfg(test)]
            stalled: Arc::default(),
            #[cfg(test)]
            resets: Arc::default(),
        }
    }
}

impl Handlers {
    fn registry(&self) -> Result<Arc<PluginRegistry>, String> {
        self.registry
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .upgrade()
            .ok_or_else(|| "witmproxy is starting or stopping: no plugins to serve".to_string())
    }

    /// Run one call's work, unless the daemon resets the stream first (its
    /// caller went, its deadline passed): then the work is dropped where it
    /// stands and nothing more is done for it.
    async fn run<T>(
        &self,
        cx: &Forwarded,
        function: &str,
        work: impl Future<Output = Result<T, String>>,
    ) -> anyhow::Result<Result<T, String>> {
        // A permit for the call's life, or a refusal now: never a queue a
        // sender could grow.
        let Ok(_permit) = self.in_flight.try_acquire() else {
            debug!(
                function,
                "a forwarded call refused: {MAX_IN_FLIGHT} in flight"
            );
            return Ok(Err(format!(
                "witmproxy is busy: {MAX_IN_FLIGHT} forwarded calls in flight"
            )));
        };
        // Tests hold calls here (`Serving::stall`), before they act.
        #[cfg(test)]
        let work = async {
            self.stalled
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _held = self.stall.read().await;
            self.stalled
                .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            work.await
        };
        tokio::select! {
            biased;
            () = cx.reset() => {
                #[cfg(test)]
                self.resets.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                debug!(function, "a forwarded call was reset by the daemon");
                Ok(Err("reset by the daemon".to_string()))
            }
            answer = work => {
                if let Err(why) = &answer {
                    debug!(function, %why, "a forwarded call failed");
                }
                Ok(answer)
            }
        }
    }

    /// The storage the call's pin names: the context's, never an argument's.
    fn storage(&self, grant: &str) -> Result<crate::wasm::LocalStorageClient, String> {
        let cx = context(grant)?;
        let Some(pin) = cx.pinned else {
            // The daemon refuses such a grant (the interface is declared
            // pin-required); this is the same rule, held here too.
            return Err("the grant names no plugin".to_string());
        };
        self.registry()?.installed_storage(&pin)
    }
}

/// The daemon's call context, from the first argument.
fn context(grant: &str) -> Result<CallContext, String> {
    CallContext::parse(grant).map_err(|e| format!("not a call context from the daemon: {e:#}"))
}

impl plugin_storage::Handler<Forwarded> for Handlers {
    async fn get(
        &self,
        cx: Forwarded,
        grant: String,
        key: String,
    ) -> anyhow::Result<Result<Option<Bytes>, String>> {
        self.run(&cx, "plugin-storage.get", async {
            let value = self.storage(&grant)?.get(&key).await;
            match value {
                Some(v) if v.len() > MAX_REPLY => Err(format!(
                    "the value is {} bytes, more than a call can carry",
                    v.len()
                )),
                v => Ok(v),
            }
        })
        .await
    }

    async fn set(
        &self,
        cx: Forwarded,
        grant: String,
        key: String,
        value: Bytes,
    ) -> anyhow::Result<Result<(), String>> {
        self.run(&cx, "plugin-storage.set", async {
            let storage = self.storage(&grant)?;
            // The plugin's own quotas, as for its own `set`: a refusal is
            // recorded as a breach under the plugin's subject and said to
            // the caller, as the plugin's own `set` says it to the plugin.
            if storage.set(key, value.to_vec()).await {
                Ok(())
            } else {
                Err("refused: over the plugin's storage quota".to_string())
            }
        })
        .await
    }

    async fn delete(
        &self,
        cx: Forwarded,
        grant: String,
        key: String,
    ) -> anyhow::Result<Result<bool, String>> {
        self.run(&cx, "plugin-storage.delete", async {
            Ok(self.storage(&grant)?.delete(&key).await)
        })
        .await
    }

    async fn keys(
        &self,
        cx: Forwarded,
        grant: String,
        prefix: String,
    ) -> anyhow::Result<Result<Vec<String>, String>> {
        self.run(&cx, "plugin-storage.keys", async {
            let keys = self.storage(&grant)?.keys(&prefix).await;
            let bytes: usize = keys.iter().map(|k| k.len() + 5).sum();
            if bytes > MAX_REPLY {
                return Err(format!(
                    "{} keys under `{prefix}`, more than a call can carry: name a longer prefix",
                    keys.len()
                ));
            }
            Ok(keys)
        })
        .await
    }
}

impl plugins::Handler<Forwarded> for Handlers {
    async fn installed(
        &self,
        cx: Forwarded,
        grant: String,
    ) -> anyhow::Result<Result<Vec<plugins::Plugin>, String>> {
        self.run(&cx, "plugins.installed", async {
            // Any well-formed context: this interface has no pin, and the
            // daemon admitted the call.
            context(&grant)?;
            let registry = self.registry()?;
            // A manifest's strings are the plugin's to choose: each is cut
            // to `MAX_FIELD` bytes, so one plugin cannot make the list too
            // large to carry (the daemon would drop it, for every caller).
            // The capability kinds are witmproxy's own paths.
            let mut list: Vec<plugins::Plugin> = registry
                .plugins()
                .values()
                .map(|plugin| plugins::Plugin {
                    id: bounded(plugin.id()),
                    publisher: plugin.publisher_fingerprint(),
                    version: bounded(plugin.version.clone()),
                    enabled: plugin.enabled,
                    capabilities: plugin
                        .capabilities
                        .iter()
                        .filter(|cap| registry.capability_status(plugin, cap).0)
                        .map(|cap| crate::plugins::icanhaz::kind_path(&cap.inner.kind))
                        .collect(),
                })
                .collect();
            list.sort_by(|a, b| a.id.cmp(&b.id));
            // And the whole, as for `keys`: past what a call carries, said.
            let bytes: usize = list
                .iter()
                .map(|p| {
                    p.id.len()
                        + p.publisher.len()
                        + p.version.len()
                        + p.capabilities.iter().map(|c| c.len() + 5).sum::<usize>()
                        + 32
                })
                .sum();
            if bytes > MAX_REPLY {
                return Err(format!(
                    "{} plugins, more than a call can carry",
                    list.len()
                ));
            }
            Ok(list)
        })
        .await
    }
}
