// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz:nocap/configuration` and `configuration-editor` over wRPC: an
//! application declares a `forms` schema, the tray app renders it, the
//! values land in the store and the application reads them back; the
//! daemon's own declarations are read and changed through the editor by the
//! holder of a `configuration` grant.
//!
//! # Who may call what
//!
//! One gate decides, for every transport and every daemon (an owned one
//! included): [`ConfigurationProvider::caller`] and the ownership checks
//! after it. A context with no origin is *not* thereby trusted: an
//! anonymous local process, a page and an iroh peer are refused every
//! `configuration.*` call. What answers is
//!
//! - an **application session** (an authenticated handshake on a socket, or
//!   the in-process transport), for the declarations that application made:
//!   the daemon records the declaring application, and only it reads them
//!   back (secrets included: it is their consumer) or changes them; and
//! - the holder of a **`configuration` grant** for one of the daemon's own
//!   declarations, through `configuration-editor`: reads leave secret and
//!   private values out, and only a `write` grant changes anything.
//!
//! The tray edits everything in-process, through the registry, and is not
//! affected.

use std::sync::Arc;

use anyhow::Context as _;
use futures::stream::select_all;
use futures::StreamExt as _;
use tokio::net::TcpListener;

use crate::configuration::{Declared, Field, InputType, Registry, UserInput, Value};
use crate::AsOrigin;

/// The `configuration-wrpc` bindings, generated once in `icanhaz-client`.
pub mod bindings {
    pub use icanhaz_client::bindings::configuration::*;
}

/// The generated wRPC **client** stubs (`declare`/`undeclare`/`configured`).
pub use bindings::icanhaz::nocap::configuration as client;

use bindings::exports::icanhaz::nocap::configuration::{
    Declared as DeclaredWire, Instance as InstanceWire, Snapshot as SnapshotWire,
};
use bindings::ezco::ezcap::forms::{
    ActualInput as ActualWire, InputSchema as SchemaWire, InputType as TypeWire,
    UserInput as UserInputWire,
};

/// Told which capability's configuration changed, so what caches it can
/// re-read (the daemon's providers and credentials).
pub type Changed = Arc<dyn Fn(String) -> futures::future::BoxFuture<'static, ()> + Send + Sync>;

/// The grant store `configuration` grants are checked against.
pub type Grants = Arc<std::sync::Mutex<crate::broker::GrantStore>>;

#[derive(Clone)]
pub struct ConfigurationProvider {
    registry: Arc<Registry>,
    changed: Option<Changed>,
    /// Where `configuration` grants live; without one the editor refuses
    /// every call (a serve with no grants, as some tests run).
    grants: Option<Grants>,
}

/// Why a call is refused, as the interface's strings begin.
const NOT_AUTHORIZED: &str = "not-authorized";

fn refuse<T>(why: impl std::fmt::Display) -> Result<T, String> {
    Err(format!("{NOT_AUTHORIZED}: {why}"))
}

impl ConfigurationProvider {
    pub fn new(registry: Arc<Registry>) -> Self {
        Self {
            registry,
            changed: None,
            grants: None,
        }
    }

    /// Check `configuration` grants against `grants`.
    pub fn with_grants(mut self, grants: Grants) -> Self {
        self.grants = Some(grants);
        self
    }

    /// The gate's first half: who the transport proved the caller is, and
    /// whether that is an application. A page (an origin) is refused
    /// outright, even when a connection was also established as an
    /// application; an iroh peer is refused unless its connection proved an
    /// application session; a context with neither is an application only
    /// if a handshake or the in-process transport said so.
    /// "No origin" alone never means trusted: every local process has none.
    fn caller(cx: &impl AsOrigin) -> Result<&str, String> {
        if let Some(origin) = cx.origin() {
            return refuse(format!("configuration is not served to pages ({origin})"));
        }
        // A peer is an application only on a connection that proved it
        // (the iroh transport sets the application after `prove`); without
        // a session it is refused like anyone else.
        if cx.peer().is_some() && cx.application().is_none() {
            return refuse("configuration is not served to peers");
        }
        match cx.application() {
            Some(app) => Ok(app),
            None => refuse(
                "configuration is served to an application session, for its own declarations; \
                 the daemon's own are reached with a `configuration` grant (configuration-editor)",
            ),
        }
    }

    /// The gate's second half: `capability`'s declaration, if `app` made it.
    /// A built-in declaration is no application's; one made before the
    /// declaring application was recorded is no one's until its application
    /// declares it again.
    async fn own(&self, app: &str, capability: &str) -> Result<Declared, String> {
        match self.registry.find(capability).await {
            Some(d) if d.application.as_deref() == Some(app) => Ok(d),
            Some(_) => refuse(format!("`{capability}` is not {app}'s")),
            None => Err(format!("`{capability}` declares no configuration")),
        }
    }

    /// Run `changed` after `configure` or `unconfigure` lands.
    pub fn with_changed(mut self, changed: Changed) -> Self {
        self.changed = Some(changed);
        self
    }

    async fn notify(&self, capability: &str) {
        if let Some(changed) = &self.changed {
            changed(capability.to_string()).await;
        }
    }
}

fn type_from_wire(t: TypeWire) -> InputType {
    match t {
        TypeWire::Str => InputType::Str,
        TypeWire::Boolean => InputType::Boolean,
        TypeWire::Number => InputType::Number,
        TypeWire::Select(options) => InputType::Select(options),
        TypeWire::Datetime => InputType::Datetime,
        TypeWire::Daterange => InputType::Daterange,
        TypeWire::File => InputType::File,
        TypeWire::Binary => InputType::Binary,
        TypeWire::Secret => InputType::Secret,
    }
}

fn type_to_wire(t: InputType) -> TypeWire {
    match t {
        InputType::Str => TypeWire::Str,
        InputType::Boolean => TypeWire::Boolean,
        InputType::Number => TypeWire::Number,
        InputType::Select(options) => TypeWire::Select(options),
        InputType::Datetime => TypeWire::Datetime,
        InputType::Daterange => TypeWire::Daterange,
        InputType::File => TypeWire::File,
        InputType::Binary => TypeWire::Binary,
        InputType::Secret => TypeWire::Secret,
    }
}

/// A declared field as `configuration-editor.fields` answers it: a masked
/// field's default is left out, as its value is.
fn field_to_wire(f: Field) -> SchemaWire {
    let default = if f.masked() {
        None
    } else {
        f.default.map(value_to_wire)
    };
    SchemaWire {
        name: f.name,
        input_type: type_to_wire(f.input_type),
        optional: f.optional,
        default,
        description: f.description,
    }
}

pub fn value_from_wire(v: ActualWire) -> Value {
    match v {
        ActualWire::Str(s) => Value::Str(s),
        ActualWire::Boolean(b) => Value::Boolean(b),
        ActualWire::Number(n) => Value::Number(n),
        ActualWire::Select(s) => Value::Select(s),
        ActualWire::Datetime(s) => Value::Datetime(s),
        ActualWire::Daterange((a, b)) => Value::Daterange((a, b)),
        ActualWire::File(f) => Value::File(crate::configuration::FileInput {
            name: f.name,
            content_type: f.content_type,
            data: f.data.to_vec(),
        }),
        ActualWire::Binary(b) => Value::Binary(b.to_vec()),
        ActualWire::Secret(s) => Value::Secret(s),
    }
}

pub fn value_to_wire(v: Value) -> ActualWire {
    match v {
        Value::Str(s) => ActualWire::Str(s),
        Value::Boolean(b) => ActualWire::Boolean(b),
        Value::Number(n) => ActualWire::Number(n),
        Value::Select(s) => ActualWire::Select(s),
        Value::Datetime(s) => ActualWire::Datetime(s),
        Value::Daterange((a, b)) => ActualWire::Daterange((a, b)),
        Value::File(f) => ActualWire::File(bindings::ezco::ezcap::forms::FileInput {
            name: f.name,
            content_type: f.content_type,
            data: f.data.into(),
        }),
        Value::Binary(b) => ActualWire::Binary(b.into()),
        Value::Secret(s) => ActualWire::Secret(s),
    }
}

fn field_from_wire(s: SchemaWire) -> Field {
    Field {
        name: s.name,
        input_type: type_from_wire(s.input_type),
        optional: s.optional,
        default: s.default.map(value_from_wire),
        description: s.description,
        // Private and destination are the daemon's own attributes; a wire
        // declaration has neither.
        private: false,
        destination: false,
    }
}

fn declared_from_wire(d: DeclaredWire) -> Declared {
    Declared {
        capability: d.capability,
        instance_noun: d.instance_noun,
        owner_prefix: d.owner_prefix,
        single: d.single,
        fields: d.fields.into_iter().map(field_from_wire).collect(),
        description: d.description,
        // Recorded by the gate from the session, never taken from the wire.
        application: None,
    }
}

fn user_input_from_wire(u: UserInputWire) -> UserInput {
    UserInput {
        name: u.name,
        value: value_from_wire(u.value),
    }
}

fn user_input_to_wire(u: UserInput) -> UserInputWire {
    UserInputWire {
        name: u.name,
        value: value_to_wire(u.value),
    }
}

impl<C: AsOrigin + Send + Sync + 'static>
    bindings::exports::icanhaz::nocap::configuration::Handler<C> for ConfigurationProvider
{
    async fn declare(&self, cx: C, declared: DeclaredWire) -> anyhow::Result<Result<(), String>> {
        let app = match Self::caller(&cx) {
            Ok(app) => app.to_string(),
            Err(e) => return Ok(Err(e)),
        };
        let mut declared = declared_from_wire(declared);
        // An application declares under its own name only, so nothing it
        // declares can sit on another's prefix or the daemon's (`annotate/`,
        // `inference/`): `witmproxy:@ezco/noshorts` under `witmproxy/…/`.
        if !declared.capability.starts_with(&format!("{app}:"))
            || !declared.owner_prefix.starts_with(&format!("{app}/"))
        {
            return Ok(refuse(format!(
                "{app} declares under `{app}:` and the owner prefix `{app}/`"
            )));
        }
        if let Some(existing) = self.registry.find(&declared.capability).await {
            match existing.application.as_deref() {
                Some(owner) if owner != app => {
                    return Ok(refuse(format!(
                        "`{}` is another application's",
                        declared.capability
                    )));
                }
                Some(_) => {}
                // Stored before the declaring application was recorded: no
                // one's. Anyone could have made it (and filled in its values)
                // before the gate existed, so it is not adopted: it and its
                // values are dropped, and this declaration starts empty
                // (second host review, C3). An application re-declaring its
                // own pre-gate settings loses them once; the user sets them
                // again.
                None => {
                    tracing::warn!(
                        capability = %declared.capability,
                        %app,
                        "a declaration with no recorded application is dropped, its values with it"
                    );
                    if let Err(e) = self.registry.drop_declaration(&existing).await {
                        return Ok(Err(e.to_string()));
                    }
                }
            }
        }
        declared.application = Some(app.clone());
        tracing::info!(capability = %declared.capability, %app, "configuration declared");
        Ok(self
            .registry
            .declare(&declared)
            .await
            .map_err(|e| e.to_string()))
    }

    async fn undeclare(&self, cx: C, capability: String) -> anyhow::Result<Result<bool, String>> {
        let app = match Self::caller(&cx) {
            Ok(app) => app.to_string(),
            Err(e) => return Ok(Err(e)),
        };
        if let Err(e) = self.own(&app, &capability).await {
            return Ok(Err(e));
        }
        Ok(self
            .registry
            .undeclare(&capability)
            .await
            .map_err(|e| e.to_string()))
    }

    async fn configured(
        &self,
        cx: C,
        owner_prefix: String,
    ) -> anyhow::Result<Result<SnapshotWire, String>> {
        let app = match Self::caller(&cx) {
            Ok(app) => app.to_string(),
            Err(e) => return Ok(Err(e)),
        };
        let owner = self
            .registry
            .declared()
            .await
            .into_iter()
            .find(|d| d.owner_prefix == owner_prefix);
        match owner {
            Some(d) if d.application.as_deref() == Some(app.as_str()) => {}
            Some(_) => return Ok(refuse(format!("`{owner_prefix}` is not {app}'s"))),
            None => return Ok(Err(format!("nothing is declared under `{owner_prefix}`"))),
        }
        Ok(self
            .registry
            .configured(&owner_prefix)
            .await
            .map(snapshot_to_wire)
            .map_err(|e| e.to_string()))
    }

    async fn configure(
        &self,
        cx: C,
        capability: String,
        instance: String,
        inputs: Vec<UserInputWire>,
    ) -> anyhow::Result<Result<(), String>> {
        let app = match Self::caller(&cx) {
            Ok(app) => app.to_string(),
            Err(e) => return Ok(Err(e)),
        };
        if let Err(e) = self.own(&app, &capability).await {
            return Ok(Err(e));
        }
        let inputs: Vec<UserInput> = inputs.into_iter().map(user_input_from_wire).collect();
        let res = self
            .registry
            .configure(&capability, &instance, &inputs)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string());
        if res.is_ok() {
            self.notify(&capability).await;
        }
        Ok(res)
    }

    async fn unconfigure(
        &self,
        cx: C,
        capability: String,
        instance: String,
    ) -> anyhow::Result<Result<bool, String>> {
        let app = match Self::caller(&cx) {
            Ok(app) => app.to_string(),
            Err(e) => return Ok(Err(e)),
        };
        if let Err(e) = self.own(&app, &capability).await {
            return Ok(Err(e));
        }
        let res = self
            .registry
            .unconfigure(&capability, &instance)
            .await
            .map(|(_, removed)| removed)
            .map_err(|e| e.to_string());
        if res.is_ok() {
            self.notify(&capability).await;
        }
        Ok(res)
    }
}

fn snapshot_to_wire(snap: crate::configuration::Snapshot) -> SnapshotWire {
    SnapshotWire {
        revision: snap.revision,
        instances: snap
            .instances
            .into_iter()
            .map(|(name, values)| InstanceWire {
                name,
                values: values.into_iter().map(user_input_to_wire).collect(),
            })
            .collect(),
    }
}

impl ConfigurationProvider {
    /// The editor's gate: `grant` is a live `configuration` grant, its
    /// scope admits `method` (on `instance`), it is a `write` grant when
    /// `write` is asked, and it names one of the daemon's own declarations.
    /// Any transport may present a grant (it is a bearer token, like every
    /// other); whoever was asked at consent decided.
    async fn editor_target(
        &self,
        grant: &str,
        method: &str,
        instance: Option<&str>,
        write: bool,
    ) -> Result<Declared, String> {
        use crate::broker::{denied_text, AdmitCall};
        let Some(grants) = &self.grants else {
            return refuse("this serve checks no grants");
        };
        let request = {
            let mut store = grants.lock().unwrap_or_else(|e| e.into_inner());
            let request = store
                .validate_configuration(grant)
                .map_err(|d| denied_text(&d))?;
            let mut call = AdmitCall::new(method);
            if let Some(instance) = instance {
                call = call.arg("instance", instance);
            }
            store.admit(grant, call).map_err(|d| denied_text(&d))?;
            request
        };
        if write && !request.write {
            return refuse(format!(
                "a grant to read `{}`'s settings does not change them",
                request.capability
            ));
        }
        match self.registry.find(&request.capability).await {
            Some(d) if d.application.is_none() && self.registry.is_builtin(&d.capability) => Ok(d),
            _ => {
                // The grant names something that is not (or no longer) one of
                // the daemon's own declarations: nothing an application
                // declared is reachable through it.
                refuse(format!(
                    "`{}` is not one of this daemon's declarations",
                    request.capability
                ))
            }
        }
    }
}

impl<C: AsOrigin + Send + Sync + 'static>
    bindings::exports::icanhaz::nocap::configuration_editor::Handler<C> for ConfigurationProvider
{
    async fn fields(
        &self,
        _cx: C,
        grant: String,
    ) -> anyhow::Result<Result<Vec<SchemaWire>, String>> {
        Ok(self
            .editor_target(&grant, "fields", None, false)
            .await
            .map(|declared| declared.fields.into_iter().map(field_to_wire).collect()))
    }

    async fn get(&self, _cx: C, grant: String) -> anyhow::Result<Result<SnapshotWire, String>> {
        let declared = match self.editor_target(&grant, "get", None, false).await {
            Ok(d) => d,
            Err(e) => return Ok(Err(e)),
        };
        let Some(store) = self.registry.store() else {
            return Ok(Err("the store is unavailable".to_string()));
        };
        let revision = self.registry.revision(&declared.owner_prefix).await;
        Ok(declared
            .masked_values(store)
            .await
            .map(|instances| {
                snapshot_to_wire(crate::configuration::Snapshot {
                    revision,
                    instances,
                })
            })
            .map_err(|e| e.to_string()))
    }

    async fn set(
        &self,
        _cx: C,
        grant: String,
        instance: String,
        inputs: Vec<UserInputWire>,
    ) -> anyhow::Result<Result<(), String>> {
        let declared = match self
            .editor_target(&grant, "set", Some(&instance), true)
            .await
        {
            Ok(d) => d,
            Err(e) => return Ok(Err(e)),
        };
        let inputs: Vec<UserInput> = inputs.into_iter().map(user_input_from_wire).collect();
        let res = self
            .registry
            .configure(&declared.capability, &instance, &inputs)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string());
        if res.is_ok() {
            self.notify(&declared.capability).await;
        }
        Ok(res)
    }

    async fn remove(
        &self,
        _cx: C,
        grant: String,
        instance: String,
    ) -> anyhow::Result<Result<bool, String>> {
        let declared = match self
            .editor_target(&grant, "remove", Some(&instance), true)
            .await
        {
            Ok(d) => d,
            Err(e) => return Ok(Err(e)),
        };
        let res = self
            .registry
            .unconfigure(&declared.capability, &instance)
            .await
            .map(|(_, removed)| removed)
            .map_err(|e| e.to_string());
        if res.is_ok() {
            self.notify(&declared.capability).await;
        }
        Ok(res)
    }
}

/// Serve the configuration interface alone over wRPC/TCP on `listener`
/// (tests; the daemon serves it beside everything else).
pub async fn serve_tcp(
    listener: TcpListener,
    provider: ConfigurationProvider,
) -> anyhow::Result<()> {
    let srv = Arc::new(wrpc_transport::Server::default());
    let accept = tokio::spawn({
        let srv = Arc::clone(&srv);
        async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _addr)) => {
                        let (rx, tx) = stream.into_split();
                        if let Err(err) = srv.accept((), tx, rx).await {
                            tracing::error!(?err, "failed to serve TCP connection");
                        }
                    }
                    Err(err) => tracing::error!(?err, "failed to accept TCP connection"),
                }
            }
        }
    });
    let invocations = bindings::serve(srv.as_ref(), provider)
        .await
        .context("failed to serve configuration")?;
    let mut invocations = select_all(
        invocations
            .into_iter()
            .map(|(instance, name, invocations)| invocations.map(move |res| (instance, name, res))),
    );
    while let Some((instance, name, res)) = invocations.next().await {
        match res {
            Ok(fut) => {
                tokio::spawn(async move {
                    if let Err(err) = fut.await {
                        tracing::warn!(?err, instance, name, "invocation failed");
                    }
                });
            }
            Err(err) => tracing::warn!(?err, instance, name, "failed to accept invocation"),
        }
    }
    accept.abort();
    Ok(())
}

/// Serve the broker and the configuration interface together over
/// wRPC/TCP on `listener`: what an embedding host's tests talk to, since the
/// daemon serves both on one endpoint. Every invocation carries `cx`: a test
/// standing in for an application session names it there, as the daemon's
/// in-process transport does (configuration answers nobody else).
pub async fn serve_tcp_all(
    listener: TcpListener,
    broker_p: crate::broker::BrokerProvider,
    cfg_p: ConfigurationProvider,
    cx: crate::ReqCtx,
) -> anyhow::Result<()> {
    use futures::FutureExt as _;
    let srv = Arc::new(wrpc_transport::Server::<crate::ReqCtx, _, _>::default());
    let accept = tokio::spawn({
        let srv = Arc::clone(&srv);
        async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _addr)) => {
                        let (rx, tx) = stream.into_split();
                        if let Err(err) = srv.accept(cx.clone(), tx, rx).await {
                            tracing::error!(?err, "failed to serve TCP connection");
                        }
                    }
                    Err(err) => tracing::error!(?err, "failed to accept TCP connection"),
                }
            }
        }
    });
    let broker_invs = crate::broker::bindings::serve(srv.as_ref(), broker_p)
        .await
        .context("failed to serve broker")?;
    let cfg_invs = bindings::serve(srv.as_ref(), cfg_p)
        .await
        .context("failed to serve configuration")?;
    let mut invocations = select_all(
        broker_invs
            .into_iter()
            .map(|(i, n, s)| s.map(move |r| (i, n, r.map(|f| f.boxed()))).boxed())
            .chain(
                cfg_invs
                    .into_iter()
                    .map(|(i, n, s)| s.map(move |r| (i, n, r.map(|f| f.boxed()))).boxed()),
            ),
    );
    while let Some((instance, name, res)) = invocations.next().await {
        match res {
            Ok(fut) => {
                tokio::spawn(async move {
                    if let Err(err) = fut.await {
                        tracing::warn!(?err, instance, name, "invocation failed");
                    }
                });
            }
            Err(err) => tracing::warn!(?err, instance, name, "failed to accept invocation"),
        }
    }
    accept.abort();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::bindings::exports::icanhaz::nocap::configuration::Handler as _;
    use super::*;

    /// A built-in declaration shaped like annotate's: cost-bearing settings
    /// (`model`) beside the user's private criteria (`goals`).
    pub(crate) fn annotate_like() -> Declared {
        Declared::new(
            "annotate",
            "rubric",
            vec![
                Field::new("model", InputType::Str, "the model").optional(),
                Field::new("goals", InputType::Str, "yours")
                    .optional()
                    .private(),
            ],
        )
        .single()
    }

    pub(crate) async fn registry_in(dir: &tempfile::TempDir) -> Arc<Registry> {
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("store opens");
        Arc::new(Registry::new(Some(store), vec![annotate_like()]))
    }

    fn str_input(name: &str, v: &str) -> UserInputWire {
        UserInputWire {
            name: name.to_string(),
            value: ActualWire::Str(v.to_string()),
        }
    }

    /// Host review, item 2 (reproduced first): a local process with no
    /// application session, and an iroh peer, read and write a built-in
    /// declaration (annotate's `goals`, its cost-bearing `model`).
    #[tokio::test]
    async fn a_stranger_or_a_peer_neither_reads_nor_writes_a_builtin_declaration() {
        let dir = tempfile::tempdir().unwrap();
        let registry = registry_in(&dir).await;
        registry
            .configure(
                "annotate",
                "default",
                &[UserInput {
                    name: "goals".into(),
                    value: Value::Str("my private goals".into()),
                }],
            )
            .await
            .expect("the tray saves");
        let provider = ConfigurationProvider::new(Arc::clone(&registry));
        let peer = ezcap::Keypair::generate().expect("key").public();
        for (who, cx) in [
            (
                "local",
                crate::ReqCtx {
                    conn: Some(crate::next_connection()),
                    ..Default::default()
                },
            ),
            (
                "peer",
                crate::ReqCtx {
                    peer: Some(peer),
                    conn: Some(crate::next_connection()),
                    ..Default::default()
                },
            ),
            (
                "origin",
                crate::ReqCtx {
                    origin: Some("https://evil.example".into()),
                    ..Default::default()
                },
            ),
            (
                "an application, on a built-in declaration",
                crate::ReqCtx {
                    app: Some("witmproxy".into()),
                    conn: Some(crate::next_connection()),
                    ..Default::default()
                },
            ),
        ] {
            let read = provider
                .configured(cx.clone(), "annotate/".to_string())
                .await
                .expect("handled");
            assert!(read.is_err(), "{who} read annotate: {read:?}");
            let write = provider
                .configure(
                    cx.clone(),
                    "annotate".to_string(),
                    "default".to_string(),
                    vec![str_input("model", "the-most-expensive-one")],
                )
                .await
                .expect("handled");
            assert!(write.is_err(), "{who} wrote annotate");
            let removed = provider
                .unconfigure(cx.clone(), "annotate".to_string(), "default".to_string())
                .await
                .expect("handled");
            assert!(removed.is_err(), "{who} removed annotate");
        }
        let kept = registry
            .configured("annotate/")
            .await
            .expect("in-process read");
        assert_eq!(kept.instances.len(), 1, "nothing was removed");
        let model = kept.instances[0].1.iter().find(|u| u.name == "model");
        assert!(model.is_none(), "nothing was written: {model:?}");
    }

    use super::bindings::exports::icanhaz::nocap::configuration_editor::Handler as Editor;
    use crate::broker::{anonymous_principal, CapabilityKind, ConfigurationRequest, GrantStore};
    use ezcap::Narrowing;

    fn app(name: &str) -> crate::ReqCtx {
        crate::ReqCtx {
            app: Some(name.into()),
            conn: Some(crate::next_connection()),
            ..Default::default()
        }
    }

    fn declared(capability: &str, prefix: &str) -> DeclaredWire {
        DeclaredWire {
            capability: capability.into(),
            instance_noun: "configuration".into(),
            owner_prefix: prefix.into(),
            single: true,
            fields: vec![SchemaWire {
                name: "css".into(),
                input_type: TypeWire::Str,
                optional: true,
                default: None,
                description: None,
            }],
            description: None,
        }
    }

    /// The gate, for an application's own declarations: only the
    /// application that declared one reads it (secrets included) or changes
    /// it, nothing is declared under another's name or the daemon's prefixes,
    /// and an unbound local caller declares nothing. One rule for every
    /// daemon: what the `modes` stream's owned-daemon flag used to decide.
    #[tokio::test]
    async fn an_application_reaches_its_own_declarations_and_no_one_elses() {
        let dir = tempfile::tempdir().unwrap();
        let provider = ConfigurationProvider::new(registry_in(&dir).await);
        let ok = |r: &Result<(), String>| r.is_ok();
        let mine = declared("witmproxy:@ezco/noshorts", "witmproxy/@ezco/noshorts/");
        assert!(ok(&provider
            .declare(app("witmproxy"), mine.clone())
            .await
            .unwrap()));
        // An unbound local process, a peer and a page declare nothing.
        let local = crate::ReqCtx {
            conn: Some(crate::next_connection()),
            ..Default::default()
        };
        assert!(provider
            .declare(local.clone(), mine.clone())
            .await
            .unwrap()
            .is_err());
        // Nothing under another's name, or over the daemon's own rows.
        for (capability, prefix) in [
            ("other:@ezco/noshorts", "witmproxy/@ezco/noshorts/"),
            ("witmproxy:@ezco/noshorts", "other/x/"),
            ("witmproxy:x", "annotate/"),
            ("annotate", "witmproxy/annotate/"),
        ] {
            let res = provider
                .declare(app("witmproxy"), declared(capability, prefix))
                .await
                .unwrap();
            assert!(res.is_err(), "{capability} under {prefix}");
        }
        // Another application cannot take the name over.
        assert!(provider
            .declare(
                app("other"),
                declared("witmproxy:@ezco/noshorts", "witmproxy/@ezco/noshorts/")
            )
            .await
            .unwrap()
            .is_err());

        let set = provider
            .configure(
                app("witmproxy"),
                "witmproxy:@ezco/noshorts".into(),
                String::new(),
                vec![str_input("css", "on")],
            )
            .await
            .unwrap();
        assert!(set.is_ok(), "{set:?}");
        let read = provider
            .configured(app("witmproxy"), "witmproxy/@ezco/noshorts/".into())
            .await
            .unwrap();
        assert_eq!(read.expect("its own").instances.len(), 1);
        for who in [app("other"), local] {
            assert!(provider
                .configured(who.clone(), "witmproxy/@ezco/noshorts/".into())
                .await
                .unwrap()
                .is_err());
            assert!(provider
                .configure(
                    who.clone(),
                    "witmproxy:@ezco/noshorts".into(),
                    String::new(),
                    vec![str_input("css", "off")]
                )
                .await
                .unwrap()
                .is_err());
            assert!(provider
                .unconfigure(
                    who.clone(),
                    "witmproxy:@ezco/noshorts".into(),
                    String::new()
                )
                .await
                .unwrap()
                .is_err());
            assert!(provider
                .undeclare(who, "witmproxy:@ezco/noshorts".into())
                .await
                .unwrap()
                .is_err());
        }
        // Its own application on a context that also carries an origin is
        // refused: a page is never an application.
        let page = crate::ReqCtx {
            origin: Some("https://evil.example".to_string()),
            ..app("witmproxy")
        };
        assert!(provider
            .configured(page, "witmproxy/@ezco/noshorts/".into())
            .await
            .unwrap()
            .is_err());
        // An iroh peer is an application on a connection that proved it (the
        // transport sets the application only after `prove`): it reaches its
        // own declarations there, and nothing without the session.
        let peer = ezcap::Keypair::generate().expect("key").public();
        let remote = crate::ReqCtx {
            peer: Some(peer),
            remote: true,
            ..app("witmproxy")
        };
        assert!(provider
            .configured(remote, "witmproxy/@ezco/noshorts/".into())
            .await
            .unwrap()
            .is_ok());
        let unproved = crate::ReqCtx {
            peer: Some(peer),
            remote: true,
            ..Default::default()
        };
        assert!(provider
            .configured(unproved, "witmproxy/@ezco/noshorts/".into())
            .await
            .unwrap()
            .is_err());
    }

    /// Second host review, C3: a declaration stored before the declaring
    /// application was recorded (`application: None`) is no one's. It is
    /// not handed, values and all, to whoever declares under its name next
    /// (an anonymous process could have planted it, and its values, before
    /// the gate existed): it is dropped, its values with it, and the new
    /// declaration starts empty.
    #[tokio::test]
    async fn a_legacy_declaration_is_dropped_not_adopted() {
        let dir = tempfile::tempdir().unwrap();
        let registry = registry_in(&dir).await;
        let mut legacy = declared_from_wire(declared(
            "witmproxy:@ezco/noshorts",
            "witmproxy/@ezco/noshorts/",
        ));
        legacy.application = None;
        registry
            .declare(&legacy)
            .await
            .expect("a row from before the gate");
        registry
            .configure(
                "witmproxy:@ezco/noshorts",
                "",
                &[UserInput {
                    name: "css".into(),
                    value: Value::Str("planted".into()),
                }],
            )
            .await
            .unwrap();
        let provider = ConfigurationProvider::new(Arc::clone(&registry));
        provider
            .declare(
                app("witmproxy"),
                declared("witmproxy:@ezco/noshorts", "witmproxy/@ezco/noshorts/"),
            )
            .await
            .unwrap()
            .expect("the application declares its own name");
        let read = provider
            .configured(app("witmproxy"), "witmproxy/@ezco/noshorts/".into())
            .await
            .unwrap()
            .expect("its own now");
        assert!(
            !format!("{read:?}").contains("planted"),
            "the legacy values were adopted: {read:?}"
        );
        let d = registry
            .find("witmproxy:@ezco/noshorts")
            .await
            .expect("declared");
        assert_eq!(d.application.as_deref(), Some("witmproxy"));
    }

    fn grant(store: &Arc<std::sync::Mutex<GrantStore>>, capability: &str, write: bool) -> String {
        store.lock().unwrap().issue(
            CapabilityKind::Configuration(ConfigurationRequest {
                capability: capability.into(),
                write,
            }),
            "test".into(),
            std::time::Duration::from_secs(60),
            anonymous_principal(),
        )
    }

    /// The editor: a `configuration` grant reads its declaration with the
    /// private and secret values left out, changes it only when it is a
    /// `write` grant, keeps what it never read, reaches only the declaration
    /// it names, and stops at revocation.
    #[tokio::test]
    async fn a_configuration_grant_reads_masked_and_writes_only_when_it_may() {
        let dir = tempfile::tempdir().unwrap();
        let registry = registry_in(&dir).await;
        registry
            .configure(
                "annotate",
                "default",
                &[
                    UserInput {
                        name: "model".into(),
                        value: Value::Str("echo".into()),
                    },
                    UserInput {
                        name: "goals".into(),
                        value: Value::Str("my private goals".into()),
                    },
                ],
            )
            .await
            .unwrap();
        let grants = GrantStore::shared();
        let provider =
            ConfigurationProvider::new(Arc::clone(&registry)).with_grants(Arc::clone(&grants));
        let cx = || crate::ReqCtx {
            conn: Some(crate::next_connection()),
            ..Default::default()
        };

        let read = grant(&grants, "annotate", false);
        let snapshot = Editor::get(&provider, cx(), read.clone())
            .await
            .unwrap()
            .expect("a read grant reads");
        let values = &snapshot.instances[0].values;
        assert!(values.iter().any(|u| u.name == "model"), "{values:?}");
        assert!(
            !values.iter().any(|u| u.name == "goals"),
            "the private value is left out: {values:?}"
        );
        let refused = Editor::set(
            &provider,
            cx(),
            read.clone(),
            "default".into(),
            vec![str_input("model", "big")],
        )
        .await
        .unwrap();
        assert!(
            matches!(&refused, Err(e) if e.starts_with("not-authorized")),
            "{refused:?}"
        );
        assert!(
            Editor::remove(&provider, cx(), read.clone(), "default".into())
                .await
                .unwrap()
                .is_err()
        );

        let write = grant(&grants, "annotate", true);
        Editor::set(
            &provider,
            cx(),
            write.clone(),
            "default".into(),
            vec![str_input("model", "small")],
        )
        .await
        .unwrap()
        .expect("a write grant writes");
        let now = registry.configured("annotate/").await.unwrap();
        let value = |name: &str| {
            now.instances[0]
                .1
                .iter()
                .find(|u| u.name == name)
                .map(|u| u.value.clone())
        };
        assert_eq!(value("model"), Some(Value::Str("small".into())));
        assert_eq!(
            value("goals"),
            Some(Value::Str("my private goals".into())),
            "what it never read is kept"
        );

        // A grant for another declaration does not reach annotate, and a
        // grant of another kind, or none, reaches nothing.
        let inference = grant(&grants, "inference", true);
        let other = Editor::get(&provider, cx(), inference).await.unwrap();
        assert!(
            other.is_err(),
            "inference is not declared in this registry: {other:?}"
        );
        let terminal = grants.lock().unwrap().issue(
            CapabilityKind::Terminal(crate::broker::TerminalRequest {
                shell: None,
                jailed: true,
            }),
            "t".into(),
            std::time::Duration::from_secs(60),
            anonymous_principal(),
        );
        assert!(Editor::get(&provider, cx(), terminal)
            .await
            .unwrap()
            .is_err());
        assert!(Editor::get(&provider, cx(), "nonsense".into())
            .await
            .unwrap()
            .is_err());

        // A scope narrows it like any grant's.
        let narrowed = grants
            .lock()
            .unwrap()
            .narrow_grant(&write, Narrowing::allow(r#"call.method == "get""#))
            .expect("narrowed");
        assert!(Editor::get(&provider, cx(), narrowed.clone())
            .await
            .unwrap()
            .is_ok());
        assert!(
            Editor::set(&provider, cx(), narrowed, "default".into(), vec![])
                .await
                .unwrap()
                .is_err()
        );

        // Revoked, it stops.
        assert!(grants.lock().unwrap().revoke(&write));
        assert!(Editor::set(
            &provider,
            cx(),
            write,
            "default".into(),
            vec![str_input("model", "x")]
        )
        .await
        .unwrap()
        .is_err());
    }
}
