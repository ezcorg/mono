// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon's own capability implementations, as the host layer a shipped
//! capability component imports (`wit/host.wit`): the consent gate, and the
//! raw operations behind process, terminal, watch, inference and workspace.
//! Linked into every capability store; never served on the wire. Every
//! operation takes the grant token it runs under and validates it itself,
//! resolving a component grant to the grant of the right kind lent to it, so
//! importing this layer is safe for any component.
//!
//! The natives are asynchronous closures the providers supply (a grant held
//! at another broker is forwarded there), and the raw functions bridge their
//! streams into the guest's `stream<u8>`. File authority enters a store only
//! here, through `jail.open(grant)`: no store has WASI preopens.

use std::future::Future;
use std::sync::{Arc, Mutex};

use futures::future::BoxFuture;
use std::path::PathBuf;

use wasmtime::component::{Accessor, Linker, Resource, ResourceTable, StreamReader};
use wasmtime::AsContextMut as _;
use wasmtime_wasi::filesystem::{Descriptor, Dir};
use wasmtime_wasi::{FsPerms, OpenMode};
use wrpc_wasmtime::stream::{drain, BoxStream, BytesProducer};

use crate::broker::{denied_text, AdmitCall, CapabilityKind, GrantStore};

mod bindings {
    wasmtime::component::bindgen!({
        world: "capability-host",
        path: "../wit",
        imports: { default: async | store | trappable },
        with: {
            // The descriptor `jail.open` mints is wasmtime-wasi's, so the
            // guest drives it through the WASI it also imports.
            "wasi": wasmtime_wasi::p2::bindings,
        },
    });
}

pub use bindings::icanhaz::nocap::inference::{
    CompletionRequest as ClientRequest, Message as ClientMessage, ModelInfo, Tool as ClientTool,
    ToolCall as ClientToolCall,
};
use bindings::icanhaz::nocap::types as wire;

/// `process-raw.spawn`: (grant, argv, stdin) → stdout, under the grant.
pub type NativeSpawn = Arc<
    dyn Fn(String, Vec<String>, BoxStream) -> BoxFuture<'static, Result<BoxStream, String>>
        + Send
        + Sync,
>;
/// `pty.open`: (grant, stdin, control, cols, rows) → output.
pub type NativeTerminal = Arc<
    dyn Fn(String, BoxStream, BoxStream, u16, u16) -> BoxFuture<'static, Result<BoxStream, String>>
        + Send
        + Sync,
>;
/// `notify.watch`: (grant, path, recursive) → events.
pub type NativeWatch = Arc<
    dyn Fn(String, String, bool) -> BoxFuture<'static, Result<BoxStream, String>> + Send + Sync,
>;
/// `jail.root`: grant → the granted root's host path.
pub type NativeRoot = Arc<dyn Fn(String) -> Result<String, String> + Send + Sync>;
/// `jail.open`: grant → the granted root's host path and the rights to open
/// it with.
pub type NativeOpenRoot = Arc<dyn Fn(String) -> Result<(PathBuf, FsPerms), String> + Send + Sync>;
/// `providers.complete`: (grant, request) → frames.
pub type NativeComplete = Arc<
    dyn Fn(String, ClientRequest) -> BoxFuture<'static, Result<BoxStream, String>> + Send + Sync,
>;
/// `providers.models`: grant → what it may use.
pub type NativeModels =
    Arc<dyn Fn(String) -> BoxFuture<'static, Result<Vec<ModelInfo>, String>> + Send + Sync>;

/// The raw layer: the gate over the grant store, and whichever natives the
/// daemon's providers registered. A missing native refuses its calls.
pub struct Raw {
    pub grants: Arc<Mutex<GrantStore>>,
    pub spawn: Option<NativeSpawn>,
    pub terminal: Option<NativeTerminal>,
    pub watch: Option<NativeWatch>,
    pub root: Option<NativeRoot>,
    pub open_root: Option<NativeOpenRoot>,
    pub complete: Option<NativeComplete>,
    pub models: Option<NativeModels>,
    /// What `icanhaz:nocap/state` and `settings` run on; `None` refuses
    /// them (a daemon without a store keeps no component state).
    pub state: Option<Arc<crate::owned_state::OwnedState>>,
}

impl Raw {
    /// The gate alone: what a test or a store with no native providers links.
    pub fn new(grants: Arc<Mutex<GrantStore>>) -> Self {
        Self {
            grants,
            spawn: None,
            terminal: None,
            watch: None,
            root: None,
            open_root: None,
            complete: None,
            models: None,
            state: None,
        }
    }
}

/// What a raw function sees of the store: the daemon's [`Raw`], and the
/// store's resource table, for the descriptor `jail.open` mints.
pub struct RawView<'a> {
    pub raw: &'a Arc<Raw>,
    pub table: &'a mut ResourceTable,
    /// The component ids of the chain the store runs, outermost first
    /// (empty for a default chain): `state` and `settings` serve a grant only
    /// when its provider heads this chain.
    pub chain: &'a [String],
}

/// A store state the raw layer can be linked into.
pub trait HasRaw {
    fn raw_view(&mut self) -> RawView<'_>;
}

struct RawData;
impl wasmtime::component::HasData for RawData {
    type Data<'a> = RawView<'a>;
}

/// Link the whole raw layer into `linker`: each interface the daemon
/// implements, one by one (the world also names the type-only interfaces the
/// raw ones `use`, and WASI's clock, which wasmtime-wasi provides).
pub fn link<T: HasRaw + Send + 'static>(linker: &mut Linker<T>) -> anyhow::Result<()> {
    use bindings::icanhaz::nocap as n;
    fn get<T: HasRaw>(s: &mut T) -> RawView<'_> {
        s.raw_view()
    }
    n::gate_filesystem::add_to_linker::<_, RawData>(linker, get::<T>)
        .map_err(anyhow::Error::from)?;
    n::gate_process::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::gate_terminal::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::gate_inference::add_to_linker::<_, RawData>(linker, get::<T>)
        .map_err(anyhow::Error::from)?;
    n::process_raw::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::pty::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::notify::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::providers::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::jail::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::state::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    n::settings::add_to_linker::<_, RawData>(linker, get::<T>).map_err(anyhow::Error::from)?;
    Ok(())
}

fn missing(what: &str) -> String {
    format!("{what}: this daemon has no native provider for it")
}

/// Admit one operation under the grant of kind `tag` that `grant` resolves
/// to: itself when it is of that kind, else the grant of that kind delegated
/// to it (a component's). The delegated grant's scope and life decide, so a
/// clause on it holds per operation and revoking it stops the component.
fn admit_under(
    grants: &Arc<Mutex<GrantStore>>,
    grant: &str,
    tag: &str,
    method: &str,
    args: Vec<(String, String)>,
) -> Result<(), String> {
    let mut call = AdmitCall::new(method);
    for (name, value) in args {
        call = call.arg(&ezcap::shape::cel_ident(&name), value);
    }
    let mut g = grants.lock().unwrap();
    let under = g
        .delegated_for(grant, tag)
        .ok_or_else(|| format!("{tag} denied: not authorized"))?;
    g.admit(&under, call)
        .map_err(|d| format!("{tag} denied: {}", denied_text(&d)))
}

impl bindings::icanhaz::nocap::gate_filesystem::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::gate_filesystem::HostWithStore<T> for RawData {
    fn validate(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
    ) -> impl Future<Output = wasmtime::Result<Result<String, String>>> + Send {
        let grants = access.get().raw.grants.clone();
        let out = {
            let g = grants.lock().unwrap();
            g.delegated_for(&grant, "filesystem")
                .ok_or_else(|| "filesystem grant denied: not authorized".to_string())
                .and_then(|token| {
                    g.validate_filesystem(&token)
                        .and_then(|paths| g.admit_grant(&token).map(|()| paths))
                        .map(|paths| paths.into_iter().next().unwrap_or_default())
                        .map_err(|d| format!("filesystem grant denied: {}", denied_text(&d)))
                })
        };
        std::future::ready(Ok(out))
    }

    fn admit(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
        method: String,
        args: Vec<(String, String)>,
    ) -> impl Future<Output = wasmtime::Result<Result<(), String>>> + Send {
        let grants = access.get().raw.grants.clone();
        std::future::ready(Ok(admit_under(
            &grants,
            &grant,
            "filesystem",
            &method,
            args,
        )))
    }
}

impl bindings::icanhaz::nocap::gate_process::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::gate_process::HostWithStore<T> for RawData {
    fn validate(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
    ) -> impl Future<Output = wasmtime::Result<Result<wire::ProcessRequest, String>>> + Send {
        let grants = access.get().raw.grants.clone();
        let out = {
            let g = grants.lock().unwrap();
            g.delegated_for(&grant, "process")
                .ok_or_else(|| "process denied: not authorized".to_string())
                .and_then(|token| {
                    g.validate_process(&token)
                        .map(|p| wire::ProcessRequest {
                            image: p.image,
                            args: p.args,
                            guest_chooses_argv: p.guest_chooses_argv,
                        })
                        .map_err(|d| format!("process denied: {d:?}"))
                })
        };
        std::future::ready(Ok(out))
    }

    fn admit(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
        method: String,
        args: Vec<(String, String)>,
    ) -> impl Future<Output = wasmtime::Result<Result<(), String>>> + Send {
        let grants = access.get().raw.grants.clone();
        std::future::ready(Ok(admit_under(&grants, &grant, "process", &method, args)))
    }
}

impl bindings::icanhaz::nocap::gate_terminal::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::gate_terminal::HostWithStore<T> for RawData {
    fn validate(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
    ) -> impl Future<Output = wasmtime::Result<Result<wire::TerminalRequest, String>>> + Send {
        let grants = access.get().raw.grants.clone();
        let out = {
            let g = grants.lock().unwrap();
            g.delegated_for(&grant, "terminal")
                .ok_or_else(|| "terminal denied: not authorized".to_string())
                .and_then(|token| {
                    g.validate(&token, |k| matches!(k, CapabilityKind::Terminal(_)))
                        .map_err(|d| format!("terminal denied: {d:?}"))?;
                    match g.kind_of(&token) {
                        Some(CapabilityKind::Terminal(t)) => Ok(wire::TerminalRequest {
                            shell: t.shell,
                            jailed: t.jailed,
                        }),
                        _ => Err("terminal denied: not a terminal grant".to_string()),
                    }
                })
        };
        std::future::ready(Ok(out))
    }

    fn admit(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
        method: String,
        args: Vec<(String, String)>,
    ) -> impl Future<Output = wasmtime::Result<Result<(), String>>> + Send {
        let grants = access.get().raw.grants.clone();
        std::future::ready(Ok(admit_under(&grants, &grant, "terminal", &method, args)))
    }
}

impl bindings::icanhaz::nocap::gate_inference::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::gate_inference::HostWithStore<T> for RawData {
    fn validate(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
    ) -> impl Future<Output = wasmtime::Result<Result<wire::InferenceRequest, String>>> + Send {
        let grants = access.get().raw.grants.clone();
        let out = {
            let g = grants.lock().unwrap();
            g.delegated_for(&grant, "inference")
                .ok_or_else(|| "inference denied: not authorized".to_string())
                .and_then(|token| {
                    g.validate_inference(&token)
                        .map(|i| wire::InferenceRequest { models: i.models })
                        .map_err(|d| format!("inference denied: {d:?}"))
                })
        };
        std::future::ready(Ok(out))
    }

    fn admit(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
        method: String,
        args: Vec<(String, String)>,
    ) -> impl Future<Output = wasmtime::Result<Result<(), String>>> + Send {
        let grants = access.get().raw.grants.clone();
        std::future::ready(Ok(admit_under(&grants, &grant, "inference", &method, args)))
    }
}

/// Read a guest stream as a wRPC byte stream (see `drain`).
fn guest_stream<T, D: wasmtime::component::HasData + ?Sized>(
    accessor: &Accessor<T, D>,
    reader: StreamReader<u8>,
) -> wasmtime::Result<BoxStream> {
    accessor.with(|mut a| drain(a.as_context_mut(), reader).map(|(s, _)| s))
}

/// Hand a wRPC byte stream to the guest as a `stream<u8>`.
fn host_stream<T, D: wasmtime::component::HasData + ?Sized>(
    accessor: &Accessor<T, D>,
    stream: BoxStream,
) -> wasmtime::Result<StreamReader<u8>> {
    accessor.with(|mut a| StreamReader::new(a.as_context_mut(), BytesProducer::new(stream)))
}

impl bindings::icanhaz::nocap::process_raw::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::process_raw::HostWithStore<T> for RawData {
    async fn spawn(
        accessor: &Accessor<T, Self>,
        grant: String,
        args: Vec<String>,
        stdin: StreamReader<u8>,
    ) -> wasmtime::Result<Result<StreamReader<u8>, String>> {
        let native = accessor.with(|mut a| a.get().raw.spawn.clone());
        let Some(native) = native else {
            return Ok(Err(missing("process")));
        };
        let stdin = guest_stream(accessor, stdin)?;
        match native(grant, args, stdin).await {
            Ok(stdout) => Ok(Ok(host_stream(accessor, stdout)?)),
            Err(e) => Ok(Err(e)),
        }
    }
}

impl bindings::icanhaz::nocap::pty::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::pty::HostWithStore<T> for RawData {
    async fn open(
        accessor: &Accessor<T, Self>,
        grant: String,
        stdin: StreamReader<u8>,
        control: StreamReader<u8>,
        cols: u16,
        rows: u16,
    ) -> wasmtime::Result<Result<StreamReader<u8>, String>> {
        let native = accessor.with(|mut a| a.get().raw.terminal.clone());
        let Some(native) = native else {
            return Ok(Err(missing("terminal")));
        };
        let stdin = guest_stream(accessor, stdin)?;
        let control = guest_stream(accessor, control)?;
        match native(grant, stdin, control, cols, rows).await {
            Ok(out) => Ok(Ok(host_stream(accessor, out)?)),
            Err(e) => Ok(Err(e)),
        }
    }
}

impl bindings::icanhaz::nocap::notify::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::notify::HostWithStore<T> for RawData {
    async fn watch(
        accessor: &Accessor<T, Self>,
        grant: String,
        path: String,
        recursive: bool,
    ) -> wasmtime::Result<Result<StreamReader<u8>, String>> {
        let native = accessor.with(|mut a| a.get().raw.watch.clone());
        let Some(native) = native else {
            return Ok(Err(missing("watch")));
        };
        match native(grant, path, recursive).await {
            Ok(out) => Ok(Ok(host_stream(accessor, out)?)),
            Err(e) => Ok(Err(e)),
        }
    }
}

impl bindings::icanhaz::nocap::providers::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::providers::HostWithStore<T> for RawData {
    async fn complete(
        accessor: &Accessor<T, Self>,
        grant: String,
        request: ClientRequest,
    ) -> wasmtime::Result<Result<StreamReader<u8>, String>> {
        let native = accessor.with(|mut a| a.get().raw.complete.clone());
        let Some(native) = native else {
            return Ok(Err(missing("inference")));
        };
        // Diagnostics only: a completion the annotate component asked for is
        // watched on its way back, so that a reply it cannot use is described
        // at debug (`annotate::observe_reply`). Nothing about the call changes.
        let asked = accessor
            .with(|mut a| crate::annotate::is_annotate_grant(&a.get().raw.grants, &grant))
            .then(|| (crate::annotate::items_asked(&request), request.max_tokens));
        match native(grant, request).await {
            Ok(out) => {
                let out = match asked {
                    Some((asked, bound)) => crate::annotate::observe_reply(asked, bound, out),
                    None => out,
                };
                Ok(Ok(host_stream(accessor, out)?))
            }
            Err(e) => Ok(Err(e)),
        }
    }

    async fn models(
        accessor: &Accessor<T, Self>,
        grant: String,
    ) -> wasmtime::Result<Result<Vec<ModelInfo>, String>> {
        let native = accessor.with(|mut a| a.get().raw.models.clone());
        let Some(native) = native else {
            return Ok(Err(missing("inference")));
        };
        Ok(native(grant).await)
    }
}

impl bindings::icanhaz::nocap::jail::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::jail::HostWithStore<T> for RawData {
    fn root(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
    ) -> impl Future<Output = wasmtime::Result<Result<String, String>>> + Send {
        let native = access.get().raw.root.clone();
        let out = match native {
            Some(native) => native(grant),
            None => Err(missing("workspace")),
        };
        std::future::ready(Ok(out))
    }

    /// The granted root, opened on the host with the grant's rights and
    /// pushed into this store's table: the one entry of file authority.
    fn open(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
    ) -> impl Future<Output = wasmtime::Result<Result<Resource<Descriptor>, String>>> + Send {
        let view = access.get();
        let out = (|| {
            let native = view
                .raw
                .open_root
                .clone()
                .ok_or_else(|| missing("filesystem"))?;
            let (path, perms) = native(grant)?;
            let dir =
                cap_primitives::fs::open_ambient_dir(&path, cap_primitives::ambient_authority())
                    .map_err(|e| format!("open the granted root {}: {e}", path.display()))?;
            let open_mode = match perms {
                FsPerms::ReadOnly => OpenMode::READ,
                FsPerms::ReadWrite => OpenMode::READ | OpenMode::WRITE,
            };
            let dir = Dir::new(dir, perms, open_mode, false);
            view.table
                .push(Descriptor::Dir(dir))
                .map_err(|e| format!("descriptor table: {e}"))
        })();
        std::future::ready(Ok(out))
    }
}

// ==============================================================================
// Component state and settings
// ==============================================================================

// Both resolve the owner from the grant on every call (see `owned_state`),
// on the host, before touching the store: what the guest passes is only the
// token, the space and the keys.

/// The owner of a call: the daemon's state backing, and whose the call is.
fn owned(
    raw: &Arc<Raw>,
    chain: &[String],
    grant: &str,
) -> Result<
    (
        Arc<crate::owned_state::OwnedState>,
        crate::owned_state::Owner,
    ),
    String,
> {
    let state = raw
        .state
        .clone()
        .ok_or_else(|| missing("component state"))?;
    let owner = {
        let g = raw
            .grants
            .lock()
            .expect("the grant store lock is not poisoned: no holder panics while holding it");
        state.owner(&g, grant, chain)?
    };
    Ok((state, owner))
}

fn space_of(space: bindings::icanhaz::nocap::state::Space) -> crate::owned_state::Space {
    use bindings::icanhaz::nocap::state::Space;
    match space {
        Space::Provider => crate::owned_state::Space::Provider,
        Space::Holder => crate::owned_state::Space::Holder,
    }
}

impl bindings::icanhaz::nocap::state::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::state::HostWithStore<T> for RawData {
    fn get(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
        space: bindings::icanhaz::nocap::state::Space,
        keys: Vec<String>,
    ) -> impl Future<Output = wasmtime::Result<Result<Vec<Option<Vec<u8>>>, String>>> + Send {
        let view = access.get();
        let owned = owned(view.raw, view.chain, &grant);
        async move {
            let (state, owner) = match owned {
                Ok(o) => o,
                Err(e) => return Ok(Err(e)),
            };
            Ok(state.get(&owner, space_of(space), &keys).await)
        }
    }

    fn set(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
        space: bindings::icanhaz::nocap::state::Space,
        entries: Vec<(String, Vec<u8>)>,
        ttl_secs: Option<u32>,
    ) -> impl Future<Output = wasmtime::Result<Result<(), String>>> + Send {
        let view = access.get();
        let owned = owned(view.raw, view.chain, &grant);
        async move {
            let (state, owner) = match owned {
                Ok(o) => o,
                Err(e) => return Ok(Err(e)),
            };
            Ok(state.set(&owner, space_of(space), &entries, ttl_secs).await)
        }
    }

    fn delete_prefix(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
        space: bindings::icanhaz::nocap::state::Space,
        prefix: String,
    ) -> impl Future<Output = wasmtime::Result<Result<u32, String>>> + Send {
        let view = access.get();
        let owned = owned(view.raw, view.chain, &grant);
        async move {
            let (state, owner) = match owned {
                Ok(o) => o,
                Err(e) => return Ok(Err(e)),
            };
            Ok(state.delete_prefix(&owner, space_of(space), &prefix).await)
        }
    }
}

/// A configured value as the guest's `forms.actual-input`.
fn to_forms(v: crate::configuration::Value) -> bindings::ezco::ezcap::forms::ActualInput {
    use crate::configuration::Value;
    use bindings::ezco::ezcap::forms::{ActualInput as A, FileInput};
    match v {
        Value::Str(s) => A::Str(s),
        Value::Boolean(b) => A::Boolean(b),
        Value::Number(n) => A::Number(n),
        Value::Select(s) => A::Select(s),
        Value::Datetime(s) => A::Datetime(s),
        Value::Daterange(r) => A::Daterange(r),
        Value::File(f) => A::File(FileInput {
            name: f.name,
            content_type: f.content_type,
            data: f.data,
        }),
        Value::Binary(b) => A::Binary(b),
        Value::Secret(s) => A::Secret(s),
    }
}

impl bindings::icanhaz::nocap::settings::Host for RawView<'_> {}

impl<T> bindings::icanhaz::nocap::settings::HostWithStore<T> for RawData {
    fn get(
        mut access: wasmtime::component::Access<'_, T, Self>,
        grant: String,
    ) -> impl Future<
        Output = wasmtime::Result<Result<Vec<bindings::ezco::ezcap::forms::UserInput>, String>>,
    > + Send {
        let view = access.get();
        let owned = owned(view.raw, view.chain, &grant);
        async move {
            let (state, owner) = match owned {
                Ok(o) => o,
                Err(e) => return Ok(Err(e.replacen("state denied", "settings denied", 1))),
            };
            Ok(state.settings(&owner).await.map(|inputs| {
                inputs
                    .into_iter()
                    .map(|i| bindings::ezco::ezcap::forms::UserInput {
                        name: i.name,
                        value: to_forms(i.value),
                    })
                    .collect()
            }))
        }
    }
}
