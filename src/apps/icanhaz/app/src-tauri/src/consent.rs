// SPDX-License-Identifier: AGPL-3.0-only
//! The native consent surface's IPC layer: serde DTOs mirroring the NoCap capability
//! types (the generated wRPC types aren't `serde`), plus the Tauri commands the consent
//! window calls — `list_pending` to render, `decide` to resolve.
//!
//! `decide` carries an optional **attenuated** capability the human narrowed to; the
//! broker clamps it to a subset of the request regardless (see `broker::narrow`), so a
//! bug (or a compromised webview) can only ever tighten a grant, never widen it.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

/// Why a lock of the tray's shared state is not poisoned: nothing that
/// holds one panics (the broker's helpers `expect` the same).
const LOCK: &str = "nothing panics while holding the tray's shared state";

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager as _, State};

use icanhaz_host::approve::{Approval, PendingConsent};
use icanhaz_host::broker::{
    CapabilityKind, FsRequest, FsRights, GrantStore, GrantView, Hosts, InferenceRequest, Pairings,
    PathGrant, ProcessRequest, ScopeText, TerminalRequest, Want,
};
use icanhaz_host::configuration::{Declared, Instance, UserInput};
use icanhaz_host::daemon::Services;

/// Reflect the pending-request count on the tray (menubar badge + tooltip). Driven by
/// a backend poll loop (see `lib.rs`) so it stays correct even when the window is hidden
/// and its JS timers are throttled.
pub fn set_tray_badge(app: &AppHandle, pending_count: usize) {
    if let Some(tray) = app.tray_by_id("icanhaz") {
        let _ = tray.set_tooltip(Some(format!("icanhaz — {pending_count} pending")));
        // `Some("")` force-clears the badge at zero — `set_title(None)` doesn't always
        // clear a previously-set title on macOS (the source of the stale count).
        let title = if pending_count > 0 {
            pending_count.to_string()
        } else {
            String::new()
        };
        let _ = tray.set_title(Some(title));
    }
}

/// A capability, as the consent window sees + edits it.
#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum CapabilityDto {
    Filesystem {
        roots: Vec<PathGrantDto>,
    },
    Process {
        image: String,
        args: Vec<String>,
        guest_chooses_argv: bool,
    },
    Terminal {
        shell: Option<String>,
        jailed: bool,
    },
    Sockets {
        endpoints: Vec<String>,
        may_listen: bool,
    },
    /// LLM inference; `models` empty = any model the host has configured. The
    /// human may narrow the list; token budgets live in the grant's scope.
    Inference {
        models: Vec<String>,
    },
    /// A kind another host asked about on behalf of its caller (an application's
    /// plugin capabilities): known by path, narrowed only through the scope.
    Foreign {
        path: String,
        summary: String,
    },
    /// A kind a registered application provides (a plugin host's plugin
    /// capabilities): its path, the application, and what the grant is
    /// pinned to there (a plugin id). Narrowed only through the scope.
    Provided {
        path: String,
        app: String,
        pinned: Option<String>,
    },
    /// A native program asking to be registered as an application: the
    /// name, and the fingerprint of its key, which the program prints too.
    Application {
        name: String,
        fingerprint: String,
        /// Asked over iroh: it will be able to connect from another
        /// machine (the window shows it).
        remote: bool,
    },
    /// A capability a store component provides: the interface, and the
    /// component the requester suggested (a store hash), if any.
    Component {
        provides: String,
        provider: Option<String>,
        /// Grants the requester lends the component for what it imports.
        delegated: Vec<String>,
        /// Where the provider was to be fetched from, if the request said.
        source: Option<String>,
    },
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PathGrantDto {
    pub path: String,
    pub rights: FsRightsDto,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct FsRightsDto {
    pub read: bool,
    pub write: bool,
    pub create: bool,
    pub delete: bool,
    pub watch: bool,
}

impl From<&Want> for CapabilityDto {
    fn from(w: &Want) -> Self {
        match w {
            Want::Native(k) => CapabilityDto::from(k),
            Want::Foreign { kind, summary } => CapabilityDto::Foreign {
                path: kind.clone(),
                summary: summary.clone(),
            },
            Want::Application {
                name,
                fingerprint,
                remote,
            } => CapabilityDto::Application {
                name: name.clone(),
                fingerprint: fingerprint.clone(),
                remote: *remote,
            },
        }
    }
}

impl From<&CapabilityKind> for CapabilityDto {
    fn from(k: &CapabilityKind) -> Self {
        match k {
            CapabilityKind::Filesystem(fs) => CapabilityDto::Filesystem {
                roots: fs
                    .roots
                    .iter()
                    .map(|r| PathGrantDto {
                        path: r.path.clone(),
                        rights: FsRightsDto {
                            read: r.rights.contains(FsRights::READ),
                            write: r.rights.contains(FsRights::WRITE),
                            create: r.rights.contains(FsRights::CREATE),
                            delete: r.rights.contains(FsRights::DELETE),
                            watch: r.rights.contains(FsRights::WATCH),
                        },
                    })
                    .collect(),
            },
            CapabilityKind::Process(p) => CapabilityDto::Process {
                image: p.image.clone(),
                args: p.args.clone(),
                guest_chooses_argv: p.guest_chooses_argv,
            },
            CapabilityKind::Terminal(t) => CapabilityDto::Terminal {
                shell: t.shell.clone(),
                jailed: t.jailed,
            },
            CapabilityKind::Inference(i) => CapabilityDto::Inference {
                models: i.models.clone(),
            },
            CapabilityKind::Sockets(s) => CapabilityDto::Sockets {
                endpoints: s
                    .allow
                    .iter()
                    .map(|e| format!("{}:{}-{} ({:?})", e.host, e.lo_port, e.hi_port, e.proto))
                    .collect(),
                may_listen: s.may_listen,
            },
            CapabilityKind::Component(c) => CapabilityDto::Component {
                provides: c.provides.clone(),
                provider: c.provider.clone(),
                delegated: c.delegated.clone(),
                source: c.source.clone(),
            },
            CapabilityKind::Provided(p) => CapabilityDto::Provided {
                path: p.kind.clone(),
                app: p.app.clone(),
                pinned: p.pinned.clone(),
            },
            // Shown as its sentence ("change the settings of annotate"), with
            // nothing to edit: the declaration is fixed, and approving as
            // requested is the only choice (a read grant is asked for as
            // one). The window renders a foreign kind exactly that way.
            CapabilityKind::Configuration(_) => CapabilityDto::Foreign {
                path: "configuration".to_string(),
                summary: icanhaz_host::broker::GrantKind::summarize(k),
            },
        }
    }
}

impl CapabilityDto {
    /// The attenuated capability the human produced, or `None` to approve as-requested.
    /// Sockets have no editing UI (no provider yet), so they always defer to the original.
    pub fn into_capability(self) -> Option<CapabilityKind> {
        match self {
            CapabilityDto::Filesystem { roots } => Some(CapabilityKind::Filesystem(FsRequest {
                roots: roots
                    .into_iter()
                    .map(|r| {
                        let mut rights = FsRights::empty();
                        if r.rights.read {
                            rights |= FsRights::READ;
                        }
                        if r.rights.write {
                            rights |= FsRights::WRITE;
                        }
                        if r.rights.create {
                            rights |= FsRights::CREATE;
                        }
                        if r.rights.delete {
                            rights |= FsRights::DELETE;
                        }
                        if r.rights.watch {
                            rights |= FsRights::WATCH;
                        }
                        PathGrant {
                            path: r.path,
                            rights,
                        }
                    })
                    .collect(),
            })),
            CapabilityDto::Process {
                image,
                args,
                guest_chooses_argv,
            } => Some(CapabilityKind::Process(ProcessRequest {
                image,
                args,
                guest_chooses_argv,
            })),
            CapabilityDto::Terminal { shell, jailed } => {
                Some(CapabilityKind::Terminal(TerminalRequest { shell, jailed }))
            }
            CapabilityDto::Inference { models } => {
                Some(CapabilityKind::Inference(InferenceRequest { models }))
            }
            CapabilityDto::Component {
                provides,
                provider,
                delegated,
                source,
            } => Some(CapabilityKind::Component(
                icanhaz_host::broker::ComponentRequest {
                    provides,
                    provider,
                    delegated,
                    source,
                },
            )),
            // A provided kind's parameters are the application's and fixed
            // for the grant's life; a registration has none.
            CapabilityDto::Sockets { .. }
            | CapabilityDto::Foreign { .. }
            | CapabilityDto::Provided { .. }
            | CapabilityDto::Application { .. } => None,
        }
    }
}

/// `ezco:ezcap` scope on the IPC: the raw CEL, for the window to show on
/// request, next to its sentences.
#[derive(Serialize, Deserialize, Clone)]
pub struct ScopeDto {
    pub when: String,
    pub allow: String,
}

/// Clauses the human adds to a request's scope. Either field may be blank.
#[derive(Deserialize, Clone, Default)]
pub struct NarrowingDto {
    pub when: Option<String>,
    pub allow: Option<String>,
}

impl NarrowingDto {
    fn into_narrowing(self) -> Option<ezcap::Narrowing> {
        let clean = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let n = ezcap::Narrowing {
            when: clean(self.when),
            allow: clean(self.allow),
        };
        (n.when.is_some() || n.allow.is_some()).then_some(n)
    }
}

/// A request awaiting the human's decision, as the consent window renders it.
#[derive(Serialize, Clone)]
pub struct PendingDto {
    pub id: String,
    pub requester: String,
    pub summary: String,
    pub reason: String,
    pub capability: CapabilityDto,
    pub scope: ScopeDto,
    /// The scope as sentences; both lists empty for an unrestricted request.
    pub text: ScopeText,
    /// Store components that could provide this grant (their exports match
    /// an interface the kind is used through); the human may pick some.
    pub offers: Vec<icanhaz_host::components::ComponentInfo>,
}

/// The requests currently awaiting a decision (the window polls this). Also refreshes
/// the tray badge, so the menubar count tracks the live poll.
#[tauri::command]
pub async fn list_pending(
    app: AppHandle,
    pending: State<'_, PendingConsent>,
) -> Result<Vec<PendingDto>, ()> {
    let store = app
        .try_state::<Services>()
        .map(|s| Arc::clone(&s.components));
    let components = match &store {
        Some(store) => store.list().await,
        None => Vec::new(),
    };
    let mut out: Vec<PendingDto> = Vec::new();
    for r in pending.list() {
        // Store components that can provide this grant: for a native kind,
        // those exporting an interface the kind is used through (derived from
        // the components consuming that kind's gate); for a component kind,
        // those exporting the interface itself.
        let mut offers = Vec::new();
        if let (Some(kind), Some(store)) = (r.want.native(), &store) {
            for c in &components {
                if store.offers(kind, c).await {
                    offers.push(c.clone());
                }
            }
        }
        out.push(PendingDto {
            id: r.id,
            requester: r.requester,
            summary: r.summary,
            reason: r.reason,
            capability: (&r.want).into(),
            text: ScopeText::of(&r.scope),
            scope: ScopeDto {
                when: r.scope.when,
                allow: r.scope.allow,
            },
            offers,
        });
    }
    set_tray_badge(&app, out.len());
    Ok(out)
}

/// A live grant as the Grants tab shows it: the broker's view, plus what
/// the grant is of with its scope left out. The broker's `summary` has the
/// scope's sentences appended (what a consent prompt and the audit log
/// want); the tab shows them as a list under the grant, so it labels the
/// grant with `what` instead.
///
/// `id` (in the flattened view) is the grant's bearer token: the window
/// keeps it only to name the grant to `revoke_grant` and `narrow_grant`,
/// and never shows it.
#[derive(Serialize)]
pub struct GrantDto {
    #[serde(flatten)]
    pub view: GrantView,
    /// The kind's own summary (`process (echo)`, `inference (any model)`),
    /// or for a kind an application provides, its resource's name in that
    /// application's WIT (`local-storage-client`, `handle-event.request`):
    /// the tab lists such a grant under its application and plugin already.
    pub what: String,
    /// The application providing the kind, for a kind one provides: what
    /// the grant is "provided through" when no store component is.
    pub provided_by: Option<String>,
}

/// Every live grant, for the app's audit view, in a stable order (by
/// application, plugin, holder, then kind): the window polls this every
/// second and replaces only what changed, so a reordering would remount
/// rows (and close a "narrow" field mid-edit).
#[tauri::command]
pub fn list_grants(grants: State<'_, Arc<Mutex<GrantStore>>>) -> Vec<GrantDto> {
    list_grants_in(&grants.lock().expect(LOCK))
}

fn list_grants_in(grants: &GrantStore) -> Vec<GrantDto> {
    use icanhaz_host::broker::GrantKind as _;
    let mut out: Vec<GrantDto> = grants
        .active_grants()
        .into_iter()
        .filter_map(|view| {
            // A grant that lapsed between the listing and here is left out.
            let (kind, _, _, _) = grants.inspect(&view.id).ok()?;
            let (what, provided_by) = match &kind {
                CapabilityKind::Provided(p) => {
                    // `proxy:plugin/capabilities.local-storage-client`:
                    // drop the package and the interface.
                    let resource = p.kind.rsplit('/').next().unwrap_or(&p.kind);
                    let resource = resource
                        .split_once('.')
                        .map_or(resource, |(_, r)| r)
                        .to_string();
                    (resource, Some(p.app.clone()))
                }
                other => (other.summarize(), None),
            };
            Some(GrantDto {
                view,
                what,
                provided_by,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        let key = |g: &GrantDto| {
            (
                g.view.app.clone(),
                g.view.subject.clone(),
                g.view.holder.clone(),
                g.view.kind.clone(),
                g.what.clone(),
                g.view.id.clone(),
            )
        };
        key(a).cmp(&key(b))
    });
    out
}

/// Revoke a live grant by id (the "Revoke" button). Also **forgets the site's durable
/// pairing** for that capability, so it must re-consent instead of silently re-pairing
/// on its next request (a page refresh). Returns whether one was live, once the
/// revocation is durable.
#[tauri::command]
pub async fn revoke_grant(
    grants: State<'_, Arc<Mutex<GrantStore>>>,
    pairings: State<'_, Arc<Mutex<Pairings>>>,
    id: String,
) -> Result<bool, String> {
    icanhaz_host::broker::revoke_and_unpair(grants.inner(), pairings.inner(), &id)
        .await
        .map_err(|e| format!("revoked, but could not persist: {e}"))
}

/// What a grant's scope would become with the clauses the human is typing
/// for "narrow": its sentences when the result compiles against the grant's
/// kind (an opaque kind: when each clause is a closed expression), else the
/// error to show. Nothing changes here; `narrow_grant` applies it.
#[tauri::command]
pub fn check_grant_narrowing(
    grants: State<'_, Arc<Mutex<GrantStore>>>,
    id: String,
    narrowing: NarrowingDto,
) -> Result<ScopeText, String> {
    check_grant_narrowing_in(&grants.lock().expect(LOCK), &id, narrowing)
}

fn check_grant_narrowing_in(
    grants: &GrantStore,
    id: &str,
    narrowing: NarrowingDto,
) -> Result<ScopeText, String> {
    let (kind, scope, _, _) = grants
        .inspect(id)
        .map_err(|_| "that grant is no longer live".to_string())?;
    let scope = match narrowing.into_narrowing() {
        // The scope entry: the preview shows the canonical text, which is
        // what `narrow_grant` will store and enforce (see `ezcap::canon`).
        Some(extra) => scope.narrowed(&extra.canonical().map_err(|e| e.to_string())?),
        None => scope,
    };
    grants.check_scope(&kind, &scope)?;
    Ok(ScopeText::of(&scope))
}

/// Narrow a live grant in place (the "Narrow" button beside "Revoke"): the
/// same token, its scope conjoined with the clauses, which are checked
/// first. A site's grant also loses the pairing that covered it, or the
/// site would be issued the wider scope again without asking. Answers once
/// the change is durable, with the scope as it now reads.
#[tauri::command]
pub async fn narrow_grant(
    grants: State<'_, Arc<Mutex<GrantStore>>>,
    pairings: State<'_, Arc<Mutex<Pairings>>>,
    id: String,
    narrowing: NarrowingDto,
) -> Result<ScopeText, String> {
    narrow_grant_in(grants.inner(), pairings.inner(), &id, narrowing).await
}

async fn narrow_grant_in(
    grants: &Arc<Mutex<GrantStore>>,
    pairings: &Arc<Mutex<Pairings>>,
    id: &str,
    narrowing: NarrowingDto,
) -> Result<ScopeText, String> {
    // The same check the window ran while the human typed, again: the
    // window's answer is advice, this one is the gate.
    check_grant_narrowing_in(&grants.lock().expect(LOCK), id, narrowing.clone())?;
    let Some(extra) = narrowing.into_narrowing() else {
        return Err("nothing to narrow by".to_string());
    };
    icanhaz_host::broker::rescope_and_unpair(grants, pairings, id, &extra)
        .await
        .map_err(|d| icanhaz_host::broker::denied_text(&d))?;
    let (_, scope, _, _) = grants
        .lock()
        .expect(LOCK)
        .inspect(id)
        .map_err(|_| "that grant is no longer live".to_string())?;
    Ok(ScopeText::of(&scope))
}

/// The registered native applications, with their key
/// fingerprints and how many grants each holds. Empty until the daemon is up.
#[tauri::command]
pub fn list_applications(app: AppHandle) -> Vec<icanhaz_host::applications::ApplicationView> {
    app.try_state::<Services>()
        .and_then(|s| s.applications.get().map(|a| a.list()))
        .unwrap_or_default()
}

/// Remove an application: every grant it holds is revoked, its
/// declarations and key forgotten, so whoever registers the name next
/// starts from nothing. Returns whether it was registered, once durable.
#[tauri::command]
pub async fn remove_application(app: AppHandle, name: String) -> Result<bool, String> {
    let Some(apps) = app
        .try_state::<Services>()
        .and_then(|s| s.applications.get().cloned())
    else {
        return Err("the daemon is still starting".to_string());
    };
    apps.remove(&name)
        .await
        .map_err(|e| format!("removed, but could not persist: {e}"))
}

/// Allow or forbid an application to connect from another machine (over
/// iroh). Off unless asked for; an application given in the daemon's
/// configuration is changed there (`,remote`). The Hosts tab's switch
/// under each application calls it.
#[tauri::command]
pub async fn set_application_remote(
    app: AppHandle,
    name: String,
    remote: bool,
) -> Result<(), String> {
    let Some(apps) = app
        .try_state::<Services>()
        .and_then(|s| s.applications.get().cloned())
    else {
        return Err("the daemon is still starting".to_string());
    };
    apps.set_remote(&name, remote).await
}

/// An installed capability, for the Capabilities tab.
#[derive(Serialize)]
pub struct CapabilityView {
    pub id: String,
    pub icon: String,
    pub description: String,
    /// The interfaces a grant of this kind is used through, derived from the
    /// components in the store that consume its gate.
    pub interfaces: Vec<String>,
    /// The components that provide it: those exporting its interface
    /// (`icanhaz:nocap/<id>`, or a shipped component's own), the shipped
    /// one first. Empty: no provider installed.
    pub served_by: Vec<icanhaz_host::components::ComponentInfo>,
    /// The grant kind it is used with, when that is not itself: `watch`
    /// and `workspace` are interfaces of a filesystem grant (their
    /// components consume the filesystem gate), not kinds of their own.
    pub granted_as: Option<String>,
    /// Other capabilities its providers ask their questions through (an
    /// import of their interface): `annotate` relies on `inference`.
    pub relies_on: Vec<String>,
    /// The reverse: capabilities whose providers rely on this one.
    pub used_by: Vec<String>,
    /// Whether this capability declares configuration to fill in.
    pub configurable: bool,
}

/// The capability ids whose interface (`icanhaz:nocap/<id>@`, or a shipped
/// component's own export) `imports` names, other than `own`.
fn relied_on(imports: &[String], own: &str, interfaces: &[(String, Vec<String>)]) -> Vec<String> {
    interfaces
        .iter()
        .filter(|(id, _)| id != own)
        .filter(|(_, ifaces)| {
            ifaces.iter().any(|iface| {
                imports
                    .iter()
                    .any(|i| i.split('@').next() == Some(iface.as_str()))
            })
        })
        .map(|(id, _)| id.clone())
        .collect()
}

/// The installed capabilities, described in `lang` (else the host locale),
/// with what the store knows about each: the registry's, then each
/// capability a shipped component provides under a novel interface of its
/// own (`annotate`), so its settings and its provider are shown with the
/// others rather than as another host's.
#[tauri::command]
pub async fn list_capabilities(app: AppHandle, lang: Option<String>) -> Vec<CapabilityView> {
    let services = app.try_state::<Services>();
    let components = match &services {
        Some(s) => s.components.list().await,
        None => Vec::new(),
    };
    let declared = match &services {
        Some(s) => s.registry.declared().await,
        None => Vec::new(),
    };
    let unversioned = |e: &String| e.split('@').next().unwrap_or(e).to_string();
    // (id, icon, description, the interfaces that are it, its providers)
    let mut entries: Vec<(String, String, String, Vec<String>, Vec<_>)> = Vec::new();
    for c in icanhaz_host::capabilities::registry() {
        let mut providers: Vec<_> = components
            .iter()
            .filter(|info| info.provides.iter().any(|p| p == c.id))
            .cloned()
            .collect();
        // The shipped one first: the default provider.
        providers.sort_by_key(|info| info.title != c.id);
        entries.push((
            c.id.to_string(),
            c.icon.to_string(),
            c.describe(lang.as_deref()).to_string(),
            vec![format!("icanhaz:nocap/{}", c.id)],
            providers,
        ));
    }
    for info in &components {
        let novel: Vec<String> = info
            .exports
            .iter()
            .filter(|e| !icanhaz_host::components::is_native_interface(e))
            .map(unversioned)
            .filter(|e| !e.ends_with("/types"))
            .collect();
        let shipped = services
            .as_ref()
            .and_then(|s| s.components.shipped_name(&info.hash));
        let (Some(id), false) = (shipped, novel.is_empty()) else {
            continue;
        };
        if entries.iter().any(|(e, ..)| *e == id) {
            continue;
        }
        let description = declared
            .iter()
            .find(|d| d.capability == id)
            .and_then(|d| d.description.clone())
            .unwrap_or_else(|| {
                format!(
                    "Provided by a component shipped with icanhaz: {}.",
                    novel.join(", ")
                )
            });
        entries.push((id, "🏷️".to_string(), description, novel, vec![info.clone()]));
    }
    let interfaces: Vec<(String, Vec<String>)> = entries
        .iter()
        .map(|(id, _, _, ifaces, _)| (id.clone(), ifaces.clone()))
        .collect();
    let mut out = Vec::new();
    for (id, icon, description, _, providers) in &entries {
        let used_through = match &services {
            Some(s) => s.components.interfaces_of(id).await,
            None => Vec::new(),
        };
        // The gate its providers consume, when it is another kind's.
        let granted_as = providers
            .iter()
            .flat_map(|p| p.imports.iter())
            .find_map(|i| {
                i.strip_prefix("icanhaz:nocap/gate-")
                    .and_then(|rest| rest.split('@').next())
            })
            .filter(|kind| kind != id)
            .map(str::to_string);
        let mut relies_on = Vec::new();
        for p in providers {
            for r in relied_on(&p.imports, id, &interfaces) {
                if !relies_on.contains(&r) {
                    relies_on.push(r);
                }
            }
        }
        out.push(CapabilityView {
            id: id.clone(),
            icon: icon.clone(),
            description: description.clone(),
            interfaces: if used_through.is_empty() {
                providers
                    .iter()
                    .flat_map(|p| p.exports.iter().cloned())
                    .filter(|e| !e.split('@').next().unwrap_or(e).ends_with("/types"))
                    .collect()
            } else {
                used_through
            },
            served_by: providers.clone(),
            granted_as,
            relies_on,
            used_by: Vec::new(),
            configurable: declared.iter().any(|d| d.capability == *id),
        });
    }
    // The reverse of `relies_on`.
    let edges: Vec<(String, String)> = out
        .iter()
        .flat_map(|c| c.relies_on.iter().map(|r| (r.clone(), c.id.clone())))
        .collect();
    for (on, by) in edges {
        if let Some(c) = out.iter_mut().find(|c| c.id == on) {
            c.used_by.push(by);
        }
    }
    out
}

/// Which model annotate asks and which inference backend serves it, as the
/// daemon resolves it now (`icanhaz_host::annotate::resolve_model`, the
/// annotator's own lookup): annotate's page shows it beside its settings.
#[tauri::command]
pub async fn annotate_model(app: AppHandle) -> Option<icanhaz_host::annotate::ModelResolution> {
    let services = app.try_state::<Services>()?;
    Some(icanhaz_host::annotate::resolve_model(services.store.as_ref(), &services.providers).await)
}

/// The models inference backend `instance` lists (B5), asked with its
/// stored key: the operator's only, so it is a tray command and nothing
/// on the wire (a page, a plugin or an application has no route to it).
/// One line on failure.
#[tauri::command]
pub async fn discover_models(app: AppHandle, instance: String) -> Result<Vec<String>, String> {
    let Some(services) = app.try_state::<Services>() else {
        return Err("the daemon is still starting".to_string());
    };
    services
        .providers
        .discover(&instance)
        .await
        .map_err(|e| e.to_string())
}

/// A site with durable pairing trust: origin + the capability kinds it covers.
#[derive(Serialize)]
pub struct SiteView {
    pub origin: String,
    pub kinds: Vec<String>,
}

#[tauri::command]
pub fn list_pairings(pairings: State<'_, Arc<Mutex<Pairings>>>) -> Vec<SiteView> {
    pairings
        .lock()
        .expect(LOCK)
        .list()
        .into_iter()
        .map(|(origin, kinds)| SiteView { origin, kinds })
        .collect()
}

/// Forget all durable trust for a site (the "Sites" section's Forget button).
#[tauri::command]
pub fn forget_pairing(pairings: State<'_, Arc<Mutex<Pairings>>>, origin: String) {
    pairings.lock().expect(LOCK).revoke_origin(&origin);
}

/// The approved-hosts allowlist (origins allowed to initiate requests).
#[tauri::command]
pub fn list_hosts(hosts: State<'_, Arc<Mutex<Hosts>>>) -> Vec<String> {
    hosts.lock().expect(LOCK).list()
}

/// Origins that have requested while unapproved — surfaced (no notification was sent)
/// so the user can approve them here. Each carries the capability kinds it asked for.
#[tauri::command]
pub fn list_unknown_hosts(hosts: State<'_, Arc<Mutex<Hosts>>>) -> Vec<SiteView> {
    hosts
        .lock()
        .expect(LOCK)
        .list_unknown()
        .into_iter()
        .map(|(origin, kinds)| SiteView { origin, kinds })
        .collect()
}

#[tauri::command]
pub fn add_host(hosts: State<'_, Arc<Mutex<Hosts>>>, origin: String) {
    hosts.lock().expect(LOCK).add(origin.trim());
}

#[tauri::command]
pub fn remove_host(hosts: State<'_, Arc<Mutex<Hosts>>>, origin: String) {
    hosts.lock().expect(LOCK).remove(&origin);
}

// ---- in-app error surface --------------------------------------------------

/// A small ring of recent operational errors, surfaced as a dismissible banner in the
/// window (e.g. the daemon failing to bind a port). Managed as Tauri state; pushed to
/// from the backend, read + dismissed by the UI — so failures aren't lost to stderr.
#[derive(Clone)]
pub struct AppErrors(Arc<Mutex<AppErrorsInner>>);

struct AppErrorsInner {
    next_id: u64,
    entries: VecDeque<ErrorEntry>,
}

#[derive(Clone, Serialize)]
pub struct ErrorEntry {
    pub id: u64,
    pub message: String,
}

impl AppErrors {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(AppErrorsInner {
            next_id: 1,
            entries: VecDeque::new(),
        })))
    }

    /// Record an error (also logged); keeps the most recent ~20.
    pub fn push(&self, message: impl Into<String>) {
        let message = message.into();
        eprintln!("icanhaz: {message}");
        let mut inner = self.0.lock().expect(LOCK);
        let id = inner.next_id;
        inner.next_id += 1;
        inner.entries.push_back(ErrorEntry { id, message });
        while inner.entries.len() > 20 {
            inner.entries.pop_front();
        }
    }
}

#[tauri::command]
pub fn list_errors(errors: State<'_, AppErrors>) -> Vec<ErrorEntry> {
    errors
        .0
        .lock()
        .expect(LOCK)
        .entries
        .iter()
        .cloned()
        .collect()
}

#[tauri::command]
pub fn dismiss_error(errors: State<'_, AppErrors>, id: u64) {
    errors.0.lock().expect(LOCK).entries.retain(|e| e.id != id);
}

// ---- settings --------------------------------------------------------------

#[derive(Serialize)]
pub struct AppInfo {
    pub version: String,
    pub ws: String,
    pub wt: String,
    pub root: String,
}

/// Read-only info for the Settings tab (bind addresses + jail root + version).
#[tauri::command]
pub fn app_info() -> AppInfo {
    let env_or = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_string());
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        ws: env_or("ICANHAZ_WS_BIND", "127.0.0.1:7777"),
        wt: env_or("ICANHAZ_WT_BIND", "127.0.0.1:7778"),
        root: std::env::var("ICANHAZ_ROOT").unwrap_or_else(|_| {
            std::env::temp_dir()
                .join("icanhaz-demo-root")
                .display()
                .to_string()
        }),
    }
}

/// One declared configuration and what is configured against it, for the
/// capabilities tab: the schema renders as a form, the instances as rows.
#[derive(Serialize)]
pub struct ConfigurationView {
    #[serde(flatten)]
    pub declared: Declared,
    pub icon: String,
    pub instances: Vec<Instance>,
    /// Whether writes can persist (false while the store is unavailable).
    pub writable: bool,
}

/// Every declared configuration with its instances (secrets masked). Empty
/// until the daemon's services are up.
#[tauri::command]
pub async fn list_configuration(app: AppHandle) -> Result<Vec<ConfigurationView>, String> {
    let Some(services) = app.try_state::<Services>() else {
        return Ok(Vec::new());
    };
    let writable = services.store.is_some();
    let all = services.configuration().await.map_err(|e| e.to_string())?;
    Ok(all
        .into_iter()
        .map(|(declared, instances)| ConfigurationView {
            icon: icanhaz_host::capabilities::icon_for(&declared.capability).to_string(),
            declared,
            instances,
            writable,
        })
        .collect())
}

/// The capability components in the store, by hash (the Capabilities tab).
#[tauri::command]
pub async fn list_components(
    app: AppHandle,
) -> Result<Vec<icanhaz_host::components::ComponentInfo>, String> {
    let Some(services) = app.try_state::<Services>() else {
        return Ok(Vec::new());
    };
    Ok(services.components.list().await)
}

/// A component's visibility (`private`, `shared`), as the store keeps it.
#[tauri::command]
pub async fn component_visibility(app: AppHandle, hash: String) -> Result<String, String> {
    let Some(services) = app.try_state::<Services>() else {
        return Err("the daemon is still starting".to_string());
    };
    services
        .components
        .visibility(&hash)
        .await
        .map(|v| v.as_str().to_string())
        .ok_or_else(|| format!("no component {hash}"))
}

/// Set a component's visibility: the operator's choice, made here
/// in-process (the window is the operator's own channel; no grant is
/// needed, as for every setting the tray edits).
#[tauri::command]
pub async fn set_component_visibility(
    app: AppHandle,
    hash: String,
    visibility: String,
) -> Result<(), String> {
    let Some(services) = app.try_state::<Services>() else {
        return Err("the daemon is still starting".to_string());
    };
    set_visibility_in(&services.components, &hash, &visibility).await
}

/// [`set_component_visibility`] over a store: what the window's choice
/// stores, testable without a window.
async fn set_visibility_in(
    components: &icanhaz_host::components::ComponentStore,
    hash: &str,
    visibility: &str,
) -> Result<(), String> {
    let visibility =
        icanhaz_host::components::Visibility::parse(visibility).map_err(|e| e.to_string())?;
    components
        .set_visibility(hash, visibility)
        .await
        .map_err(|e| e.to_string())
}

/// Create or update one configured instance from the form's inputs.
#[tauri::command]
pub async fn set_configuration(
    app: AppHandle,
    capability: String,
    instance: String,
    inputs: Vec<UserInput>,
) -> Result<(), String> {
    let Some(services) = app.try_state::<Services>() else {
        return Err("the daemon is still starting".to_string());
    };
    services
        .configure(&capability, &instance, &inputs)
        .await
        .map_err(|e| e.to_string())
}

/// Remove one configured instance.
#[tauri::command]
pub async fn remove_configuration(
    app: AppHandle,
    capability: String,
    instance: String,
) -> Result<bool, String> {
    let Some(services) = app.try_state::<Services>() else {
        return Err("the daemon is still starting".to_string());
    };
    services
        .unconfigure(&capability, &instance)
        .await
        .map_err(|e| e.to_string())
}

/// Forget every remembered site (durable pairings).
#[tauri::command]
pub fn clear_pairings(pairings: State<'_, Arc<Mutex<Pairings>>>) {
    pairings.lock().expect(LOCK).clear();
}

/// Remove every approved host.
#[tauri::command]
pub fn clear_hosts(hosts: State<'_, Arc<Mutex<Hosts>>>) {
    hosts.lock().expect(LOCK).clear();
}

/// Resolve a parked request. `allow=false` denies; otherwise approve with the optional
/// attenuated `grant` (null ⇒ as-requested), the "remember this site" choice, and TTL.
/// Returns whether a request matched (false ⇒ it already timed out / was resolved).
#[allow(
    clippy::too_many_arguments,
    reason = "a Tauri command's parameters are its IPC interface: the consent dialog sends each of these by name"
)]
#[tauri::command]
pub fn decide(
    pending: State<'_, PendingConsent>,
    id: String,
    allow: bool,
    grant: Option<CapabilityDto>,
    narrowing: Option<NarrowingDto>,
    via: Option<Vec<String>>,
    remember: bool,
    ttl_secs: u64,
) -> bool {
    let decision = if allow {
        Some(Approval {
            grant: grant.and_then(CapabilityDto::into_capability),
            narrowing: narrowing.and_then(NarrowingDto::into_narrowing),
            via: via.unwrap_or_default(),
            remember,
            ttl_secs,
        })
    } else {
        None
    };
    pending.resolve(&id, decision)
}

/// Check the clauses the human is typing against the pending request's kind:
/// the resulting scope's sentences when it compiles, else the error to show.
/// Nothing is granted here; `decide` applies the narrowing.
#[tauri::command]
pub fn check_narrowing(
    pending: State<'_, PendingConsent>,
    grants: State<'_, Arc<Mutex<GrantStore>>>,
    id: String,
    narrowing: NarrowingDto,
) -> Result<ScopeText, String> {
    let Some(req) = pending.list().into_iter().find(|r| r.id == id) else {
        return Err("that request is no longer pending".to_string());
    };
    let scope = match narrowing.into_narrowing() {
        Some(extra) => req
            .scope
            .narrowed(&extra.canonical().map_err(|e| e.to_string())?),
        None => req.scope,
    };
    // A foreign kind has no environment here: the asking host type-checks
    // the scope when it enforces it; only the sentences can be shown.
    if let Some(kind) = req.want.native() {
        grants.lock().expect(LOCK).check_scope(kind, &scope)?;
    }
    Ok(ScopeText::of(&scope))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The window's visibility choice is what the store keeps.
    #[tokio::test]
    async fn the_windows_visibility_choice_is_what_is_stored() {
        // No database: the store keeps visibility in memory, by the same
        // rules. (A temporary directory by hand: the crate has no tempfile.)
        let dir = std::env::temp_dir().join(format!(
            "icanhaz-app-visibility-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let store = icanhaz_host::components::ComponentStore::new(dir.clone(), None);
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../host/fixtures/greeter.wasm"
        ))
        .expect("greeter fixture");
        let hash = store.add(&greeter, None).await.expect("added").hash;
        use icanhaz_host::components::Visibility;
        assert_eq!(store.visibility(&hash).await, Some(Visibility::Private));
        set_visibility_in(&store, &hash, "shared")
            .await
            .expect("set");
        assert_eq!(store.visibility(&hash).await, Some(Visibility::Shared));
        set_visibility_in(&store, &hash, "private")
            .await
            .expect("set");
        assert_eq!(store.visibility(&hash).await, Some(Visibility::Private));
        assert!(set_visibility_in(&store, &hash, "public").await.is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn fs_dto_round_trips_rights_and_paths() {
        let orig = CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: "/proj".into(),
                rights: FsRights::READ | FsRights::WRITE,
            }],
        });
        let dto: CapabilityDto = (&orig).into();
        match &dto {
            CapabilityDto::Filesystem { roots } => {
                assert_eq!(roots[0].path, "/proj");
                assert!(roots[0].rights.read && roots[0].rights.write);
                assert!(!roots[0].rights.delete && !roots[0].rights.watch);
            }
            _ => panic!("wrong kind"),
        }
        // The editable form converts back faithfully (Phase D relies on this).
        match dto.into_capability().unwrap() {
            CapabilityKind::Filesystem(fs) => {
                assert_eq!(fs.roots[0].path, "/proj");
                assert_eq!(fs.roots[0].rights, FsRights::READ | FsRights::WRITE);
            }
            _ => panic!("wrong kind"),
        }
    }

    #[test]
    fn process_and_terminal_round_trip() {
        let p = CapabilityKind::Process(ProcessRequest {
            image: "rust-analyzer".into(),
            args: vec!["--stdio".into()],
            guest_chooses_argv: true,
        });
        match CapabilityDto::from(&p).into_capability().unwrap() {
            CapabilityKind::Process(got) => {
                assert_eq!(got.image, "rust-analyzer");
                assert_eq!(got.args, vec!["--stdio".to_string()]);
                assert!(got.guest_chooses_argv);
            }
            _ => panic!(),
        }
        let t = CapabilityKind::Terminal(TerminalRequest {
            shell: Some("/bin/zsh".into()),
            jailed: true,
        });
        match CapabilityDto::from(&t).into_capability().unwrap() {
            CapabilityKind::Terminal(got) => {
                assert_eq!(got.shell.as_deref(), Some("/bin/zsh"));
                assert!(got.jailed);
            }
            _ => panic!(),
        }
    }

    fn kv_store() -> Arc<Mutex<GrantStore>> {
        GrantStore::shared()
    }

    fn narrowing(allow: &str) -> NarrowingDto {
        NarrowingDto {
            when: None,
            allow: Some(allow.to_string()),
        }
    }

    #[tokio::test]
    async fn narrowing_a_grant_checks_the_clause_applies_it_in_place_and_lists_it() {
        let grants = kv_store();
        let pairings = Pairings::shared();
        let token = grants.lock().unwrap().issue(
            CapabilityKind::Process(ProcessRequest {
                image: "/bin/echo".into(),
                args: vec![],
                guest_chooses_argv: true,
            }),
            "process (echo)".into(),
            std::time::Duration::from_secs(60),
            icanhaz_host::broker::anonymous_principal(),
        );
        // A clause naming an argument the kind lacks, and one that would
        // escape its parentheses, are refused and change nothing.
        for bad in ["call.args.nope > 1", "true) || (true"] {
            assert!(
                check_grant_narrowing_in(&grants.lock().unwrap(), &token, narrowing(bad)).is_err()
            );
            assert!(narrow_grant_in(&grants, &pairings, &token, narrowing(bad))
                .await
                .is_err());
        }
        let text = narrow_grant_in(
            &grants,
            &pairings,
            &token,
            narrowing("size(call.args.args) < 2"),
        )
        .await
        .expect("narrowed");
        assert_eq!(text.allow.len(), 1);
        // The same token, now narrower, and the audit view says so.
        let view = grants
            .lock()
            .unwrap()
            .active_grants()
            .into_iter()
            .find(|g| g.id == token)
            .expect("still listed");
        assert_eq!(view.kind, "process");
        assert_eq!(view.scope_cel.allow, "size(call.args.args) < 2");
        assert_eq!(view.scope, text);
        assert!(view.app.is_none() && view.subject.is_none());
        let two = icanhaz_host::broker::AdmitCall::new("spawn")
            .arg("args", vec!["a".to_string(), "b".to_string()]);
        assert!(grants.lock().unwrap().admit(&token, two).is_err());
    }

    /// The Grants tab's listing: an application's event grant (an opaque
    /// kind it provides) is labelled by its resource with the application
    /// as what provides it, a native grant by its kind's summary without
    /// the scope; the order is by application then plugin; and the opaque
    /// grant narrows in place through the same commands as any other.
    #[tokio::test]
    async fn the_grants_tab_lists_by_application_and_narrows_an_event_grant() {
        use icanhaz_host::broker::{GrantKind as _, Holder, ProvidedRequest};
        let grants = kv_store();
        let pairings = Pairings::shared();
        let subject = "@ezco/noshorts@00112233445566778899aabbccddeeff";
        let event = CapabilityKind::Provided(ProvidedRequest {
            kind: "proxy:plugin/capabilities.handle-event.request".into(),
            app: "proxy".into(),
            pinned: Some(subject.into()),
            declaration: Some("sha256:00".into()),
        });
        let scope = ezcap::Scope {
            when: r#"request.host == "www.youtube.com""#.into(),
            allow: "true".into(),
        }
        .canonical()
        .expect("a canonical scope");
        let (event_token, local_token) = {
            let mut store = grants.lock().unwrap();
            // What declaring the kind opaque does at the daemon.
            store.add_opaque(&event.env_key());
            let event_token = store
                .issue_for(
                    event.clone(),
                    scope,
                    "an event".into(),
                    std::time::Duration::from_secs(600),
                    Holder::application("proxy", Some(subject)),
                    Vec::new(),
                )
                .expect("issued");
            let local_token = store.issue(
                CapabilityKind::Process(ProcessRequest {
                    image: "/bin/echo".into(),
                    args: vec![],
                    guest_chooses_argv: false,
                }),
                "process (echo) · allow: anything".into(),
                std::time::Duration::from_secs(60),
                icanhaz_host::broker::loopback_principal(),
            );
            (event_token, local_token)
        };

        let listed = list_grants_in(&grants.lock().unwrap());
        assert_eq!(listed.len(), 2);
        // A grant held by no application sorts first (`None` < `Some`).
        assert_eq!(listed[0].view.id, local_token);
        assert_eq!(
            listed[0].what,
            summarize(&listed_kind(&grants, &local_token))
        );
        assert!(listed[0].provided_by.is_none() && listed[0].view.app.is_none());
        assert_eq!(listed[0].view.holder, "a local program");
        let held = &listed[1];
        assert_eq!(held.view.id, event_token);
        assert_eq!(held.what, "handle-event.request");
        assert_eq!(held.provided_by.as_deref(), Some("proxy"));
        assert_eq!(held.view.app.as_deref(), Some("proxy"));
        assert_eq!(held.view.subject.as_deref(), Some(subject));
        assert!(held.view.opaque);
        assert_eq!(held.view.scope.when.len(), 1);

        // The event grant's filter narrows in place: the clause is checked
        // only for being one closed expression (the application type-checks
        // it), and the scope then reads both clauses.
        let when = |w: &str| NarrowingDto {
            when: Some(w.to_string()),
            allow: None,
        };
        assert!(check_grant_narrowing_in(
            &grants.lock().unwrap(),
            &event_token,
            when("true) || (true")
        )
        .is_err());
        let text = narrow_grant_in(
            &grants,
            &pairings,
            &event_token,
            when(r#"request.path.startsWith("/shorts")"#),
        )
        .await
        .expect("narrowed");
        assert_eq!(text.when.len(), 2);
        let after = list_grants_in(&grants.lock().unwrap());
        assert_eq!(after[1].view.id, event_token);
        assert_eq!(after[1].view.scope, text);
    }

    fn listed_kind(grants: &Arc<Mutex<GrantStore>>, token: &str) -> CapabilityKind {
        grants.lock().unwrap().inspect(token).expect("live").0
    }

    fn summarize(kind: &CapabilityKind) -> String {
        icanhaz_host::broker::GrantKind::summarize(kind)
    }

    /// Nothing the Grants tab is sent carries a bearer token except `id`,
    /// which the window only hands back to commands.
    #[test]
    fn a_listed_grant_carries_its_token_only_as_its_id() {
        let grants = kv_store();
        let token = grants.lock().unwrap().issue(
            CapabilityKind::Inference(InferenceRequest { models: vec![] }),
            "inference".into(),
            std::time::Duration::from_secs(60),
            icanhaz_host::broker::anonymous_principal(),
        );
        let listed = list_grants_in(&grants.lock().unwrap());
        let json = serde_json::to_value(&listed).expect("serialisable");
        let row = json.as_array().and_then(|a| a.first()).expect("one row");
        let object = row.as_object().expect("an object");
        for (field, value) in object {
            if field != "id" {
                assert!(
                    !value.to_string().contains(&token),
                    "`{field}` carries the token"
                );
            }
        }
    }

    #[test]
    fn provided_kinds_and_registrations_show_and_defer_to_the_original() {
        let provided = CapabilityKind::Provided(icanhaz_host::broker::ProvidedRequest {
            kind: "proxy:plugin/capabilities.local-storage-client".into(),
            app: "proxy".into(),
            pinned: Some("@ezco/noshorts".into()),
            declaration: Some("sha256:00".into()),
        });
        let dto = CapabilityDto::from(&provided);
        assert!(
            matches!(&dto, CapabilityDto::Provided { app, pinned, .. } if app == "proxy" && pinned.as_deref() == Some("@ezco/noshorts"))
        );
        assert!(dto.into_capability().is_none());
        let dto = CapabilityDto::from(&Want::Application {
            name: "proxy".into(),
            fingerprint: "ab12-cd34-ef56-7890".into(),
            remote: false,
        });
        assert!(matches!(&dto, CapabilityDto::Application { name, .. } if name == "proxy"));
        assert!(dto.into_capability().is_none());
    }

    #[test]
    fn sockets_defer_to_the_original() {
        // No editing UI for sockets ⇒ decide should approve as-requested (None).
        let dto = CapabilityDto::Sockets {
            endpoints: vec![],
            may_listen: false,
        };
        assert!(dto.into_capability().is_none());
    }
}
