// SPDX-License-Identifier: AGPL-3.0-only
//! The **consent broker** — the NoCap gate. Authority is never ambient: a caller
//! must `request` a capability, which raises a **consent decision** on the host;
//! on approval it is issued an unforgeable bearer **grant token** (a secret +
//! its caveats, recorded host-side). The capability interfaces then require that
//! token — [`GrantStore::validate`] is the gate every one of them calls before
//! acting. Grants are scoped (kind · expiry) and revocable.
//!
//! Consent is **pluggable** ([`Consent`]): the gate calls `decide`, so the
//! protocol + grant machinery are identical whether approval comes from a test
//! stub, a CLI prompt, or (later) a permission-dialog UI. This module proves the
//! request → consent → scoped-grant flow; wiring the capabilities to *demand* a
//! grant is the next layer.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

#[cfg(any(test, feature = "test-helpers"))]
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

use crate::{AsOrigin, Called};

/// The `broker-wrpc` bindings, generated once in `icanhaz-client` so the
/// handler here and every client share their types.
pub mod bindings {
    pub use icanhaz_client::bindings::broker::*;
}

/// The generated wRPC **client** stub for the broker (`request`/`granted`/`revoke`).
pub use bindings::icanhaz::nocap::broker as client;

/// The `grant` record the handler returns (`{ token, pairing }`) — aliased so it
/// doesn't collide with the internal [`Grant`] (a stored grant's authority).
use bindings::exports::icanhaz::nocap::broker::Grant as GrantReply;

// Re-exported for the capability gate: a provider names `CapabilityKind` to say
// which kind a presented grant must authorise. `TerminalRequest` is re-exported
// for constructing terminal wants (tests, the daemon).
use bindings::exports::icanhaz::nocap::broker::Approval;
use bindings::exports::icanhaz::nocap::broker::Audience as AudienceWire;
/// The wire form of `ezco:ezcap/types.scope` (the generated record), distinct
/// from [`ezcap::Scope`], which the store works with.
use bindings::ezco::ezcap::types::Scope as ScopeWire;
pub use bindings::icanhaz::nocap::types::{
    CapabilityKind, ComponentRequest, ConfigurationRequest, FsRequest, FsRights, InferenceRequest,
    PathGrant, ProcessRequest, ProvidedRequest, TerminalRequest,
};
use bindings::icanhaz::nocap::types::{Denied, GrantInfo};
use bindings::icanhaz::nocap::types::{Endpoint, SocketRequest, Transport};
pub use bindings::icanhaz::nocap::types::{Principal, PrincipalKind};
/// The call a native handler submits for admission (`ezcap::Call`).
pub use ezcap::Call as AdmitCall;
use ezcap::{Audience, Certificate, Keypair, Membranes, Narrowing, Presented, Scope as EzScope};

/// The outcome of asking a human (or a stand-in) for consent.
pub enum Decision {
    /// Grant `grant` — the possibly-**attenuated** capability the human approved (a
    /// subset of what was requested; the auto/CLI paths approve as-requested) — valid
    /// for `ttl`. `remember` ⇒ pair the origin (durable consent — skip the prompt next
    /// time); else a one-time grant.
    Approve {
        /// For a native want: the possibly-narrowed provider parameters. For
        /// a foreign one, `None`: the asking host owns those.
        grant: Option<CapabilityKind>,
        /// Clauses the human added. Applied as `requested && extra`, so a
        /// surface can only ever tighten a scope, never rewrite it.
        narrowing: Option<Narrowing>,
        /// Store components the human chose to provide the grant through,
        /// outermost first (`GrantStore::via_of`).
        via: Vec<String>,
        ttl: Duration,
        remember: bool,
    },
    /// Refuse it, with the reason the requestor sees.
    Deny(Denied),
}

/// What a consent decision is about: one of this broker's own kinds (with
/// its provider parameters, which a surface may narrow), or a kind another
/// host asked about on behalf of its caller, known here only by path.
#[derive(Debug, Clone)]
pub enum Want {
    Native(CapabilityKind),
    Foreign {
        /// The WIT path (`proxy:plugin/capabilities.logger`).
        kind: String,
        /// The asking host's one-liner for the prompt.
        summary: String,
    },
    /// A native program asks to be registered as an application: from then
    /// on, whoever proves the key may hold grants under the name. The
    /// fingerprint is what the program prints, for the human to compare.
    Application {
        name: String,
        fingerprint: String,
        /// Asked over iroh: the application will be able to bind from
        /// another machine.
        remote: bool,
    },
}

impl Want {
    /// A human-legible one-liner.
    pub fn summarize(&self) -> String {
        match self {
            Want::Native(k) => summarize(k),
            Want::Foreign { summary, .. } => summary.clone(),
            Want::Application {
                name,
                fingerprint,
                remote,
            } => {
                if *remote {
                    format!(
                        "register the application “{name}” (key {fingerprint}), to connect from another machine"
                    )
                } else {
                    format!("register the application “{name}” (key {fingerprint})")
                }
            }
        }
    }

    /// The kind tag (native) or path (foreign).
    pub fn tag(&self) -> String {
        match self {
            Want::Native(k) => kind_tag(k).to_string(),
            Want::Foreign { kind, .. } => kind.clone(),
            Want::Application { .. } => "application".to_string(),
        }
    }

    pub fn native(&self) -> Option<&CapabilityKind> {
        match self {
            Want::Native(k) => Some(k),
            Want::Foreign { .. } | Want::Application { .. } => None,
        }
    }
}

/// Default grant lifetime. (A richer consent UI would let the human choose.)
const GRANT_TTL: Duration = Duration::from_secs(600);

/// How long the approval surface waits for a human before giving up (⇒ deny).
const CONSENT_TIMEOUT: Duration = Duration::from_secs(120);

/// How the host decides on a request. `decide` is `async` so a real prompt can
/// await a human; the auto variants resolve immediately (tests / headless runs).
/// New mechanisms (a permission-dialog UI, a paired device) slot in as variants
/// without touching the protocol or the grant store.
#[derive(Clone)]
pub enum Consent {
    /// Approve everything (dev / tests / headless), from any requester: a
    /// page, an iroh peer, any local process. That includes `configuration`
    /// grants, so a write grant on `inference` (where requests and keys are
    /// sent) is anyone's for the asking. For tests and trusted networks only
    /// (`ICANHAZ_CONSENT=auto`); a host serving anything else wants
    /// `surface` or `auto-for:<application>`.
    AutoApprove,
    /// Refuse everything (tests).
    AutoDeny,
    /// Decide by itself for a daemon application `owner` embeds or started
    /// (`proxy`), approving as proposed only:
    ///
    /// - a foreign want (`broker.consent`, from any caller): a kind this
    ///   broker does not implement, asked about so the asker can enforce the
    ///   answer; approving it issues nothing here, so it hands a stranger
    ///   nothing;
    /// - a `provided` kind `owner` declared, asked for by `owner`'s own
    ///   `applications.request-for` (which pins it to the asker's own
    ///   declaration; `broker.request` of a served one is refused before
    ///   this is asked): what `owner` implements for its plugins;
    ///
    /// Registering an application is refused outright, `owner`'s name
    /// included: the daemon was told its owner at start
    /// (`ICANHAZ_APPLICATION`), so nobody has a reason to register over the
    /// wire, and the port is open to every local process (host review 2,
    /// A1: approving `owner`'s name let a stranger take it).
    ///
    /// - the native kinds a plugin manifest can lead to, asked for by
    ///   `owner`'s own `applications.request-for` on a session that proved
    ///   `owner`'s key (`ForApplication`; in-process, the embedder): `inference`
    ///   (its scope is the manifest's, enforced here as for any grant), and a
    ///   `component` grant on the shipped annotate interface
    ///   ([`owner_plugins_may_ask`]), lent grants the owner holds. The
    ///   maintainer's decision (m70): in a daemon an application owns
    ///   (`child`, `embedded`), the install is the consent; spending is gated
    ///   by the operator configuring a provider, not by a prompt.
    ///
    /// - a `configuration` grant (read or write, any of the daemon's own
    ///   declarations: the inference backends, the annotate rubric), asked
    ///   for on the operator's connection: the daemon's own `0600` Unix
    ///   socket from its own uid (`ReqCtx::is_operator`, decided at accept
    ///   by `serve::Locality`, access round 3), anonymous, with no
    ///   application session on it. The operator's decision (m70, b):
    ///   whoever holds the operator's access may configure, as the tray's
    ///   human could. Never loopback TCP, never iroh, never an application
    ///   session (`owner`'s included: a plugin host is not the operator).
    ///   In practice a `child` (an embedded daemon serves no socket).
    ///
    /// Every other native kind (a process, a filesystem root, a terminal, a
    /// workspace, a watch, configuration, components, any other component
    /// interface) is refused, whoever asks, `owner` included: no plugin
    /// manifest can ask for one, so a request for one is not what the
    /// installed plugins ask, and a confused or compromised `owner` must not
    /// mint one. And every native kind, the two above included, is refused
    /// to anyone but the proved owner: the daemon's socket is reachable by
    /// local processes, and its name is not proof. A human decides those
    /// (`surface`).
    AutoApproveFor(String),
    /// Ask a human at the daemon's console — a real per-request decision. The
    /// `Mutex` serializes prompts so concurrent requests don't interleave on the
    /// shared tty; a closed/absent stdin (a detached daemon) reads EOF ⇒ deny.
    CliPrompt(Arc<tokio::sync::Mutex<()>>),
    /// Ask a human via the **approval surface** (notification + the daemon's own
    /// loopback page) — the path for a backgrounded daemon. See [`crate::approve`].
    Surface(crate::approve::PendingConsent),
}

impl Consent {
    /// A console consent prompt — the default for an interactively-run daemon.
    pub fn cli_prompt() -> Self {
        Consent::CliPrompt(Arc::new(tokio::sync::Mutex::new(())))
    }

    /// `asker` is the application whose proved session made the request
    /// (`applications.request-for`), `None` for any other caller: what
    /// `auto-for:<owner>` trusts, never the requester's name. `operator`:
    /// the request came on the operator's connection
    /// ([`crate::AsOrigin::is_operator`]). `rememberable`: whether choosing
    /// "remember" would be kept for this request
    /// ([`crate::approve::PendingRequest::rememberable`]); a surface is told,
    /// and a choice made where it would not be kept is dropped.
    /// `fixed_lifetime`: [`crate::approve::PendingRequest::fixed_lifetime`].
    #[allow(clippy::too_many_arguments)] // each is one fact of the request
    pub async fn decide(
        &self,
        want: &Want,
        scope: &EzScope,
        reason: &str,
        requester: &str,
        asker: Option<&str>,
        operator: bool,
        rememberable: bool,
        fixed_lifetime: bool,
    ) -> Decision {
        match self {
            Consent::AutoApprove => Decision::Approve {
                grant: want.native().cloned(),
                narrowing: None,
                via: Vec::new(),
                ttl: GRANT_TTL,
                remember: true,
            },
            Consent::AutoDeny => Decision::Deny(Denied::UserRejected),
            Consent::AutoApproveFor(owner) => {
                let approved = match want {
                    Want::Foreign { .. } => true,
                    Want::Native(CapabilityKind::Provided(p)) => p.app == *owner,
                    Want::Native(CapabilityKind::Configuration(_)) => operator && asker.is_none(),
                    Want::Native(kind) => {
                        asker == Some(owner.as_str()) && owner_plugins_may_ask(kind)
                    }
                    Want::Application { .. } => false,
                };
                if approved {
                    Decision::Approve {
                        grant: want.native().cloned(),
                        narrowing: None,
                        via: Vec::new(),
                        ttl: GRANT_TTL,
                        remember: false,
                    }
                } else {
                    Decision::Deny(Denied::NotAuthorized)
                }
            }
            Consent::CliPrompt(lock) => cli_decide(lock, want, scope, reason, requester).await,
            Consent::Surface(pending) => {
                surface_decide(
                    pending,
                    want,
                    scope,
                    reason,
                    requester,
                    rememberable,
                    fixed_lifetime,
                )
                .await
            }
        }
    }
}

/// The native kinds an application's plugin manifest can lead its owner to ask
/// for at an owned daemon: `inference` (a plugin's model, or the one lent
/// to its annotator), and the shipped annotate interface's component grant
/// (the annotator), with no provider or source named, so it is the
/// daemon's own shipped component. Nothing else: see
/// [`Consent::AutoApproveFor`].
pub fn owner_plugins_may_ask(kind: &CapabilityKind) -> bool {
    match kind {
        CapabilityKind::Inference(_) => true,
        CapabilityKind::Component(c) => {
            c.provides == icanhaz_client::ANNOTATE_INTERFACE
                && c.provider.is_none()
                && c.source.is_none()
        }
        _ => false,
    }
}

/// Map a human's typed reply to a decision — **fail-closed**: only an explicit
/// `y`/`yes` approves; everything else (incl. empty / EOF) denies.
fn decision_from_reply(reply: &str, want: &Want) -> Decision {
    match reply.trim().to_ascii_lowercase().as_str() {
        "y" | "yes" => Decision::Approve {
            grant: want.native().cloned(),
            narrowing: None,
            via: Vec::new(),
            ttl: GRANT_TTL,
            remember: true,
        },
        _ => Decision::Deny(Denied::UserRejected),
    }
}

/// Prompt the human at the daemon's console and await their decision. Serialized
/// on `lock` so concurrent requests queue rather than interleave on the tty.
async fn cli_decide(
    lock: &Arc<tokio::sync::Mutex<()>>,
    want: &Want,
    scope: &EzScope,
    reason: &str,
    requester: &str,
) -> Decision {
    use std::io::Write as _;
    use tokio::io::AsyncBufReadExt as _;

    let _guard = lock.lock().await;
    let text = ScopeText::of(scope);
    let mut lines = String::new();
    for w in &text.when {
        lines.push_str(&format!("│ when      : {w}\n"));
    }
    for a in &text.allow {
        lines.push_str(&format!("│ only if   : {a}\n"));
    }
    eprint!(
        "\n┌─ icanhaz consent ──────────────────────────────\n\
         │ requester : {}\n\
         │ wants     : {}\n\
         {}\
         │ reason    : {}\n\
         └ approve? [y/N] ",
        requester,
        want.summarize(),
        lines,
        reason,
    );
    let _ = std::io::stderr().flush();

    // One line from the console. (Interactive use only — a fresh reader per
    // prompt may drop type-ahead, which a human at a prompt won't produce.)
    let mut line = String::new();
    let mut stdin = tokio::io::BufReader::new(tokio::io::stdin());
    match stdin.read_line(&mut line).await {
        Ok(0) | Err(_) => Decision::Deny(Denied::UserRejected), // EOF / no tty ⇒ deny
        Ok(_) => decision_from_reply(&line, want),
    }
}

/// Ask via the approval surface: notify, park the request, and await the human's
/// decision (deny on timeout). The decision is delivered by [`crate::approve`]
/// when the human clicks Approve/Deny on the daemon's own loopback page.
async fn surface_decide(
    pending: &crate::approve::PendingConsent,
    want: &Want,
    scope: &EzScope,
    reason: &str,
    requester: &str,
    rememberable: bool,
    fixed_lifetime: bool,
) -> Decision {
    let id = mint_token();
    let req = crate::approve::PendingRequest {
        id: id.clone(),
        requester: requester.to_string(),
        summary: want.summarize(),
        reason: reason.to_string(),
        want: want.clone(),
        scope: scope.clone(),
        rememberable,
        fixed_lifetime,
    };
    pending.alert(&req);
    let rx = pending.park(req);
    match tokio::time::timeout(CONSENT_TIMEOUT, rx).await {
        Ok(Ok(Some(approval))) => {
            // The surface may return an attenuated grant; `narrow` clamps it to a
            // subset of `want` regardless (a surface can only ever *narrow*). `None`
            // ⇒ approve as-requested (the loopback page does no attenuation).
            let grant = match (want, approval.grant) {
                (Want::Native(orig), Some(g)) => Some(narrow(orig, &g)),
                (Want::Native(orig), None) => Some(orig.clone()),
                (Want::Foreign { .. } | Want::Application { .. }, _) => None,
            };
            Decision::Approve {
                grant,
                narrowing: approval.narrowing,
                via: approval.via,
                ttl: Duration::from_secs(approval.ttl_secs),
                // Decided here, not by what the surface sends back: a
                // surface that offered "remember" where nothing would be
                // kept (or a decision posted by hand) remembers nothing.
                remember: approval.remember && rememberable,
            }
        }
        // Timed out, denied, or the surface dropped the sender ⇒ fail closed.
        _ => {
            pending.remove(&id);
            Decision::Deny(Denied::UserRejected)
        }
    }
}

/// The authority behind a token: what was granted, to whom, and when it lapses.
/// What a grant is *of*: the host's capability kinds. icanhaz's are the
/// `nocap` variants; an application's are its own kinds (a plugin host's capability kinds). The store
/// needs only a membrane tag, a one-liner and a durable form.
pub trait GrantKind: Clone + Send + Sync + 'static {
    /// The membrane tag (`filesystem`, `logger`, …): which environment
    /// admits calls on grants of this kind.
    fn tag(&self) -> &'static str;
    /// The key its admission environment and its pairings live under: the
    /// tag, unless one tag covers many interfaces (a store component's kind
    /// is keyed by the interface it provides).
    fn env_key(&self) -> String {
        self.tag().to_string()
    }
    /// The interface path a person reads the kind by in the tray: the tag
    /// for a native kind, the interface for a store component's, the
    /// declared kind path for an application's.
    fn path(&self) -> String {
        self.env_key()
    }
    /// Whether grants of this kind are only meaningful while a declaration
    /// (an application's WIT) backs their environment: such a grant whose
    /// declaration is gone is dropped at restore, whatever its scope.
    fn declared(&self) -> bool {
        false
    }
    /// A human-legible one-liner for consent prompts and the audit view.
    fn summarize(&self) -> String;
    /// The durable form, for grants that persist.
    fn to_json(&self) -> serde_json::Value;
    fn from_json(v: &serde_json::Value) -> Option<Self>;
}

impl GrantKind for CapabilityKind {
    fn tag(&self) -> &'static str {
        kind_tag(self)
    }
    fn env_key(&self) -> String {
        match self {
            CapabilityKind::Component(c) => c.provides.clone(),
            CapabilityKind::Provided(p) => provided_env_key(
                &p.app,
                p.declaration.as_deref().unwrap_or_default(),
                &p.kind,
            ),
            _ => self.tag().to_string(),
        }
    }
    fn path(&self) -> String {
        match self {
            CapabilityKind::Provided(p) => p.kind.clone(),
            _ => self.env_key(),
        }
    }
    fn declared(&self) -> bool {
        matches!(self, CapabilityKind::Provided(_))
    }
    fn summarize(&self) -> String {
        summarize(self)
    }
    fn to_json(&self) -> serde_json::Value {
        kind_to_json(self)
    }
    fn from_json(v: &serde_json::Value) -> Option<Self> {
        kind_from_json(v)
    }
}

/// Where an application's declared kind keeps its admission environment:
/// `<app>#<digest>#<kind>`. The digest is part of the key because a
/// declaration is immutable: changed WIT is a new declaration beside the old
/// one, and a grant keeps admitting under the one it was checked against.
pub fn provided_env_key(app: &str, digest: &str, kind: &str) -> String {
    format!("{app}#{digest}#{kind}")
}

/// Who a grant is held by, as every authorisation decision compares it: the
/// principal (kind and id), and for a native application's grants the
/// application and the subject it holds the grant for (a plugin id). All
/// four are compared exactly; nothing matches on a prefix of a principal id,
/// which a person reads but no check does.
#[derive(Debug, Clone)]
pub struct Holder {
    /// Who the transport proved (or, for an application's subject, the
    /// `installed-app` principal [`Holder::application`] names): kind and id
    /// are compared, the display name is for people.
    pub principal: Principal,
    /// The registered application the grant is held at the daemon for.
    pub app: Option<String>,
    /// What within the application it is for (`@ezco/noshorts`).
    pub subject: Option<String>,
}

impl Holder {
    /// A holder that is only a principal: a web origin, a peer, `local`.
    pub fn principal(principal: Principal) -> Self {
        Holder {
            principal,
            app: None,
            subject: None,
        }
    }

    /// What a transport context proves: its principal, and the application
    /// the connection was established as.
    pub fn of(cx: &impl AsOrigin) -> Self {
        let principal = principal_of(cx);
        // An origin outranks an application (see `principal_of`): only an
        // `installed-app` principal carries the application's name.
        let app = match principal.kind {
            PrincipalKind::InstalledApp => cx.application().map(str::to_string),
            _ => None,
        };
        Holder {
            principal,
            app,
            subject: None,
        }
    }

    /// An application's grant for `subject` (or for itself): principal
    /// `installed-app`, id `<app>` or `<app>:<subject>`, display name
    /// `<subject> (<app>)`. The id and name are for people.
    pub fn application(app: &str, subject: Option<&str>) -> Self {
        let (id, display) = match subject {
            Some(s) => (format!("{app}:{s}"), format!("{s} ({app})")),
            None => (app.to_string(), app.to_string()),
        };
        Holder {
            principal: Principal {
                kind: PrincipalKind::InstalledApp,
                id,
                display_name: Some(display),
            },
            app: Some(app.to_string()),
            subject: subject.map(str::to_string),
        }
    }

    fn holds<K>(&self, grant: &Grant<K>) -> bool {
        same_principal(&grant.principal, &self.principal)
            && grant.app == self.app
            && grant.subject == self.subject
    }
}

/// Principals compared as authorisation needs: kind and id, exactly.
fn same_principal(a: &Principal, b: &Principal) -> bool {
    a.id == b.id && principal_kind_str(a.kind) == principal_kind_str(b.kind)
}

/// Whether `p` is the anonymous local peer (no identity at all).
fn is_anonymous(p: &Principal) -> bool {
    matches!(p.kind, PrincipalKind::Peer) && p.id == "local"
}

struct Grant<K> {
    kind: K,
    /// How calls on this grant may be used (`ezco:ezcap/types.scope`). The
    /// provider parameters in `kind` say what was instantiated; this says how
    /// it may be called. Narrowing only ever conjoins clauses.
    scope: EzScope,
    /// The membrane instance evaluating `scope` (see [`Membranes`]); `None`
    /// for a kind with no admission environment, which only an unrestricted
    /// scope may have (`admit` refuses any other), or for an opaque grant.
    instance: Option<ezcap::InstanceId>,
    /// A grant of a kind its application declared *opaque*: one whose
    /// clauses run over the application's own environment (a plugin host's
    /// event `when`), which the daemon does not have. Its scope is stored,
    /// shown and fed back, each clause checked only for being a closed
    /// expression; the daemon admits nothing on it.
    opaque: bool,
    /// The application holding it at the daemon, and for what (see
    /// [`Holder`]). Application-held grants persist, are logged in the
    /// application's change feed, and never lapse unless asked to.
    app: Option<String>,
    subject: Option<String>,
    /// The change-log position at which the grant came to be as it is
    /// (application-held grants only; 0 otherwise).
    revision: u64,
    /// The grant this one was narrowed from, if any.
    parent: Option<String>,
    /// The approval whose budget this grant (a root) was minted under, if
    /// any ([`Account`]).
    account: Option<String>,
    summary: String,
    expires: Instant,
    /// Who holds it — the requesting principal at consent time.
    principal: Principal,
    /// Fired when the grant is revoked. Streaming capabilities (terminal / process /
    /// watch) await this (via [`Revocation`]) to tear their live session down; the
    /// filesystem re-validates per op. Both observe the same grant lifetime.
    cancel: CancellationToken,
    /// Set when this grant proxies one held at another broker: calls on it
    /// are forwarded there with the remote token.
    remote: Option<Remote>,
    /// Components from the store the human chose to provide this grant
    /// through, outermost first: a provider whose interface one of them
    /// exports runs it in front of the native implementation.
    via: Vec<String>,
    /// When it was issued (seconds since the Unix epoch): for the operator's
    /// listing. A rescope keeps it; a narrowed child has its own. 0 for a
    /// row persisted before it was kept.
    issued_unix: u64,
    /// The UTC day (days since the epoch, [`crate::store::today`]) its
    /// `state.day_tokens` figure was last set for, so a listing can say
    /// which day the figure belongs to ([`GrantStore::set_day_counter`]).
    day: Option<i64>,
}

/// A grant held at another broker on this daemon's behalf.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Remote {
    /// `iroh:<identity>?addr=…`, as the issuer's `locator()` gave it.
    pub locator: String,
    /// The token the remote broker issued to this daemon.
    pub token: String,
}

/// What a remote broker says a token is (`grant-detail` on the wire).
#[derive(Debug, Clone)]
pub struct RemoteDetail {
    pub kind: CapabilityKind,
    pub scope: EzScope,
    pub expires_in: Duration,
    pub summary: String,
}

/// How the daemon reaches other brokers: the host supplies this over its
/// peer transport, the broker crate stays transport-free.
pub trait RemoteBroker: Send + Sync {
    /// Redeem `cert` at `locator` as this daemon and describe the result.
    fn redeem_at(
        &self,
        locator: String,
        cert: String,
    ) -> futures::future::BoxFuture<'static, anyhow::Result<Result<(String, RemoteDetail), Denied>>>;
}

/// What a store holds of a component, for a request that names one.
#[derive(Debug, Clone, PartialEq)]
pub struct ComponentSummary {
    pub hash: String,
    pub name: Option<String>,
    /// Where it came from, and the revision or digest there.
    pub source: Option<String>,
    pub revision: Option<String>,
    pub reproducible: bool,
}

/// The component store, as the broker needs it: make sure a component a
/// request names is held, fetching it from the request's `source` when it
/// is not. Transport-free; the daemon implements it over its store.
pub trait ComponentResolver: Send + Sync {
    fn ensure(
        &self,
        hash: String,
        source: Option<String>,
    ) -> futures::future::BoxFuture<'static, Result<ComponentSummary, String>>;
}

/// A signal that fires when a grant becomes invalid — explicitly **revoked**, or
/// **expired**. A streaming capability awaits [`Revocation::cancelled`] to end its
/// output stream + release its resource (kill the child / PTY shell, stop the fs
/// watcher). Obtained from [`GrantStore::revocation`] at session start.
pub struct Revocation {
    cancel: CancellationToken,
    expires: Instant,
}

impl Revocation {
    /// Resolves the instant the grant is no longer valid (revoked or expired).
    pub async fn cancelled(self) {
        tokio::select! {
            _ = self.cancel.cancelled() => {}
            _ = tokio::time::sleep_until(tokio::time::Instant::from_std(self.expires)) => {}
        }
    }
}

/// The per-kind admission membranes (`ezcap::Membranes`), over the CEL
/// environments `build.rs` generated from `../wit`: a scope is type-checked
/// against the real interface when a grant is issued, and its `allow` clause
/// is evaluated before every native operation on that grant. A kind with no
/// environment (`sockets`, until it has an interface) admits only
/// unrestricted scopes.
fn builtin_membranes() -> Membranes {
    static ENVS_JSON: &str = include_str!(concat!(env!("OUT_DIR"), "/ezcap-envs.json"));
    // `tokens` / `day_tokens`: the inference capability's spend counters
    // (this grant's, and today's through the provider). Declared on every
    // kind, since a scope names only what its holder uses.
    Membranes::from_json(ENVS_JSON, &["tokens", "day_tokens"])
        .unwrap_or_else(|e| panic!("ezcap environments generated by build.rs: {e}"))
}

fn is_unrestricted(scope: &EzScope) -> bool {
    scope.when.trim() == "true" && scope.allow.trim() == "true"
}

// ==============================================================================
// The scope entry
// ==============================================================================
//
// Every scope the broker takes in passes through `canonical_scope` (or, for
// an appended clause, `canonical_narrowing`) before it is shown at consent,
// stored, remembered by a pairing, compared or compiled: the wire
// conversions below return its result, and the store's own entry points
// (`admission_for`, `check_scope`, `rescope`, `narrow_grant_as`, `certify`,
// `restore_row`) call it themselves. What a caller wrote is never used past
// it: see `ezcap::canon` for why the canonical text, printed from the
// parse, is what is enforced. The membrane refuses any text that is not
// already canonical, so a path that forgot the door fails closed.

/// A scope in canonical form, or `invalid-scope` with the parser's reason.
pub fn canonical_scope(scope: &EzScope) -> Result<EzScope, Denied> {
    scope
        .canonical()
        .map_err(|e| Denied::InvalidScope(e.to_string()))
}

/// [`canonical_scope`] for an appended clause.
pub fn canonical_narrowing(extra: &Narrowing) -> Result<Narrowing, Denied> {
    extra
        .canonical()
        .map_err(|e| Denied::InvalidScope(e.to_string()))
}

/// `ezco:ezcap/types.scope` off the wire, through [`canonical_scope`].
pub fn scope_from_wire(s: &ScopeWire) -> Result<EzScope, Denied> {
    canonical_scope(&EzScope {
        when: s.when.clone(),
        allow: s.allow.clone(),
    })
}

/// A `narrow` argument off the wire, through [`canonical_narrowing`]: a
/// field of `"true"` (or empty) leaves that field of the parent's scope
/// unchanged.
fn narrowing_from_wire(s: &ScopeWire) -> Result<Narrowing, Denied> {
    let opt = |v: &str| match v.trim() {
        "" | "true" => None,
        other => Some(other.to_string()),
    };
    canonical_narrowing(&Narrowing {
        when: opt(&s.when),
        allow: opt(&s.allow),
    })
}

/// The caller a native handler binds for `caller.*` clauses: today only the
/// transport-attested origin; the peer key joins when the iroh transport does.
pub fn caller_of(cx: &impl AsOrigin) -> ezcap::Caller {
    ezcap::Caller {
        origin: cx.origin().map(str::to_string),
        ..Default::default()
    }
}

/// What an out-of-scope denial's sentences begin with when the call would
/// have been admitted had nothing been spent (`state.*` at zero: a budget
/// clause refused it, not the request): [`GrantStore::admit`]. So
/// its text is `out of scope: budget spent: <the scope's sentences>`, which
/// every reader of `out of scope: ` still reads as a refusal. Part of the
/// `icanhaz:nocap@0.1` contract: `annotate_core::refusal::SPENT` is the
/// same words, and the annotator's readers rely on them. A tag, not a
/// field: `denied` is `icanhaz:nocap`'s variant, and a field would be a new
/// version of it for every application.
pub const SPENT: &str = "budget spent: ";

/// A denial as the string the capability interfaces return. An out-of-scope
/// denial carries the scope as sentences, which is what the guest should show.
pub fn denied_text(denied: &Denied) -> String {
    match denied {
        Denied::OutOfScope(sentences) => format!("out of scope: {sentences}"),
        Denied::InvalidScope(msg) => format!("invalid scope: {msg}"),
        other => format!("{other:?}"),
    }
}

/// Lock a shared grant store. A poisoned lock (a panic while it was held) is
/// not recovered: the grants and their membrane instances may then disagree,
/// and admitting from them is not safe, so the caller's task fails instead.
pub fn lock_store<K: GrantKind>(
    store: &Arc<Mutex<GrantStore<K>>>,
) -> std::sync::MutexGuard<'_, GrantStore<K>> {
    store
        .lock()
        .expect("nothing panics while holding the grant store's lock")
}

/// The most times a grant's lineage may be narrowed (host review m49/5): a
/// grant is at most this many `narrow`s, `redeem`s or child mints below its
/// root. Admission evaluates every ancestor's clause under the store's lock,
/// so an unbounded chain made every call on its last grant (and everyone
/// waiting on the lock) as slow as its holder liked. Eight is room for a
/// pledge, a certificate and its redemption several times over.
pub const MAX_LINEAGE_DEPTH: usize = 8;

/// The most live grants one principal (kind and id) may hold (host review
/// m49/5): past it a new grant is `quota` until one goes. A plugin's grants
/// are a handful; this bounds what one holder can make the store keep.
pub const MAX_GRANTS_PER_PRINCIPAL: usize = 4096;

/// The most live grants one *connection* of an anonymous caller may hold
/// (host review F12): every anonymous local program is the one principal
/// `local`, so without a share per connection one of them could fill that
/// principal's [`MAX_GRANTS_PER_PRINCIPAL`] and leave the rest refused.
/// 256 is far more than a command-line session holds, and sixteen
/// connections' worth fit in the principal's quota.
pub const MAX_ANONYMOUS_GRANTS_PER_CONNECTION: usize = 256;

/// The most live children one grant may have (second host review, 4):
/// depth is capped by [`MAX_LINEAGE_DEPTH`], and this caps breadth, so one
/// approved grant cannot be narrowed into thousands. Sixty-four is room for
/// a pledge per task and a certificate per recipient.
pub const MAX_CHILDREN_PER_GRANT: usize = 64;

/// The live set of issued grants, keyed by their (secret) token. Shared between
/// the broker (which mints into it) and the capabilities (which `validate`
/// against it, and `admit` each call through the grant's membrane instance).
pub struct GrantStore<K: GrantKind = CapabilityKind> {
    grants: HashMap<String, Grant<K>>,
    membranes: Membranes,
    /// Sturdy references: the unguessable id a certificate names → the grant
    /// it was issued on. A certificate never carries the bearer token.
    sturdy: HashMap<String, String>,
    /// This broker's signing key: certificates are issued under it and only
    /// ones it issued are redeemed here. Ephemeral until the daemon installs
    /// the persisted one ([`GrantStore::set_identity`]).
    identity: Keypair,
    /// The one ordered writer for durable grant rows (`broker/grant:<token>`):
    /// certified grants, so certificates survive a restart, and every
    /// application-held grant. `None` = in memory.
    writer: Option<Writer>,
    /// Where peers reach this broker, once the daemon knows.
    locator: Option<String>,
    /// The environment keys (`<app>#<digest>#<kind>`) declared opaque: their
    /// grants are issued without a membrane and never admitted here.
    opaque_keys: HashSet<String>,
    /// The change feed: one log per application, one revision counter for
    /// the store, one epoch for the process.
    feed: Feed<K>,
    /// Budgets that belong to an approval rather than to one grant (see
    /// [`Account`]), by [`account_key`].
    accounts: HashMap<String, Account>,
    /// The connection each anonymous caller's grant was issued on (F12):
    /// what [`MAX_ANONYMOUS_GRANTS_PER_CONNECTION`] is counted over.
    anonymous_on: HashMap<String, u64>,
}

/// The budget of a remembered approval (a pairing's `(origin, want,
/// scope)`): a membrane instance under the approved scope that no token
/// names, which every grant issued under the approval is minted beneath.
/// Its counters are the approval's: what every grant under it spent, so a
/// paired re-request (which mints a new grant without asking anyone)
/// continues from them instead of from zero, while the earlier grants live
/// and after they are gone. Its clause is the approved scope, evaluated
/// against those counters on every call of every grant under it.
///
/// Never revoked with a grant (revocation reaches descendants, not
/// ancestors). Persisted as `broker/account:<key>` with its counters,
/// whenever a grant under it is (`persist_counters`), so it survives a
/// restart too. TODO: drop it when its pairing is forgotten (today a later
/// approval of the very same scope continues from it, which errs on the
/// side of the budget).
struct Account {
    /// The environment key its instance lives under.
    tag: String,
    scope: EzScope,
    instance: ezcap::InstanceId,
}

/// The durable form of an [`Account`].
#[derive(Serialize, Deserialize)]
struct DurableAccount {
    tag: String,
    scope: EzScope,
    #[serde(default)]
    counters: HashMap<String, i64>,
}

/// The key an approval's budget is kept under: a digest of the origin, the
/// want as approved (its canonical JSON) and the scope's canonical text,
/// so the row names no origin in the clear and the same approval always
/// finds the same account.
pub fn account_key(origin: &str, want: &serde_json::Value, scope: &EzScope) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    for part in [origin, &want.to_string(), &scope.when, &scope.allow] {
        hasher.update((part.len() as u64).to_be_bytes());
        hasher.update(part.as_bytes());
    }
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

// ==============================================================================
// Ordered persistence
// ==============================================================================

// Every durable grant row goes through one task that applies writes in the
// order they were made. A detached task per write (what this replaced) let a
// revoke's delete land before the issue's insert, and the grant came back at
// the next restart.
//
// Each write reports its own outcome (host review m49/6). A caller takes a
// mark ([`GrantStore::write_mark`]), makes its change, and claims the
// outcomes of the writes made since the mark ([`GrantStore::writes_since`]),
// all under one hold of the grant store's lock, so the writes it claims are
// exactly its own: a reply must not claim durability for a change the store
// refused, nor report another caller's failure. (One shared "first failure
// since the last flush" slot, what this replaced, told whoever flushed next:
// `broker.revoke` never flushed, so its failure reached the next caller, and
// `request-for` flushed in a second lock acquisition, so it could hear of
// someone else's write.) Outcomes nobody claims are dropped once a later
// mark is claimed; the writer has logged them.

/// Where a write reports how it went.
type Outcome = tokio::sync::oneshot::Sender<Result<(), String>>;

enum WriteOp {
    Set(String, Vec<u8>, Outcome),
    Delete(String, Outcome),
}

/// The writes enqueued and not yet claimed, by sequence number.
#[derive(Default)]
struct Unclaimed {
    next: u64,
    waiting: Vec<(u64, tokio::sync::oneshot::Receiver<Result<(), String>>)>,
    /// The mark taken and not yet claimed, if any: its writes' outcomes are
    /// kept until claimed, resolved or not.
    open: Option<u64>,
}

#[derive(Clone)]
struct Writer {
    tx: tokio::sync::mpsc::UnboundedSender<WriteOp>,
    unclaimed: Arc<Mutex<Unclaimed>>,
}

/// A row key as a log line may show it: a grant's row is keyed by its
/// bearer token (`grant:<token>`), a credential no log line names (S1), so
/// it shows as `grant:<handle>`; any other key as it is.
fn logged_key(key: &str) -> String {
    match key.strip_prefix("grant:") {
        Some(token) => format!("grant:{}", grant_handle(token)),
        None => key.to_string(),
    }
}

/// What a reply says when its write did not land: the change stands in
/// memory but would not survive a restart.
pub fn not_persisted(reason: &str) -> Denied {
    Denied::Unsupported(format!("could not persist: {reason}"))
}

/// The outcome of the writes one operation made: resolves once they have
/// all landed, with the first failure among them.
pub type Written = futures::future::BoxFuture<'static, Result<(), String>>;

impl Writer {
    /// Start the writer on the current runtime, over `store`'s `broker` owner.
    fn spawn(store: crate::store::Store) -> Self {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<WriteOp>();
        tokio::spawn(async move {
            while let Some(op) = rx.recv().await {
                let (outcome, done) = match op {
                    WriteOp::Set(key, value, done) => {
                        let res = store.state_set("broker", &key, &value).await;
                        if let Err(err) = &res {
                            tracing::warn!(?err, key = %logged_key(&key), "could not persist a grant");
                        }
                        (res.map(drop), done)
                    }
                    WriteOp::Delete(key, done) => {
                        let res = store.state_delete("broker", &key).await;
                        if let Err(err) = &res {
                            tracing::warn!(?err, key = %logged_key(&key), "could not delete a persisted grant");
                        }
                        (res.map(drop), done)
                    }
                };
                // Nobody waiting is fine: the outcome was not claimed, and
                // the warning above is all there is to say.
                let _ = done.send(outcome.map_err(|e| format!("{e:#}")));
            }
        });
        Writer {
            tx,
            unclaimed: Arc::new(Mutex::new(Unclaimed::default())),
        }
    }

    fn unclaimed(&self) -> std::sync::MutexGuard<'_, Unclaimed> {
        // A plain list: a panic while holding it cannot leave it half-updated
        // in a way that matters (at worst an outcome goes unclaimed).
        self.unclaimed.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, key: String, value: Vec<u8>) {
        self.send(|done| WriteOp::Set(key, value, done));
    }

    fn delete(&self, key: String) {
        self.send(|done| WriteOp::Delete(key, done));
    }

    fn send(&self, op: impl FnOnce(Outcome) -> WriteOp) {
        let (done, outcome) = tokio::sync::oneshot::channel();
        {
            let mut unclaimed = self.unclaimed();
            // Outcomes that landed and that no open mark will claim are
            // dropped here (host review F11): writes nobody claims (an
            // inference usage frame's counters) would otherwise grow this
            // list for the life of the daemon. One still pending is kept, so
            // a `flush` still waits for it.
            let open = unclaimed.open;
            unclaimed.waiting.retain_mut(|(seq, rx)| {
                open.is_some_and(|mark| *seq >= mark)
                    || matches!(
                        rx.try_recv(),
                        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
                    )
            });
            let seq = unclaimed.next;
            unclaimed.next += 1;
            unclaimed.waiting.push((seq, outcome));
        }
        // The task ends only with its runtime; a write after that has nowhere
        // to land: its outcome's sender is dropped with the op, which the
        // claimer hears as "the grant writer is gone".
        if self.tx.send(op(done)).is_err() {
            tracing::warn!("grant writer is gone; a grant change was not persisted");
        }
    }

    fn mark(&self) -> u64 {
        let mut unclaimed = self.unclaimed();
        let mark = unclaimed.next;
        unclaimed.open = Some(mark);
        mark
    }

    /// The outcomes of every write from `mark` on, which the caller claims.
    /// Earlier unclaimed ones belong to a lock hold that ended without
    /// claiming them, and are dropped.
    fn claim(&self, mark: u64) -> Written {
        use futures::FutureExt as _;
        let mine: Vec<_> = {
            let mut unclaimed = self.unclaimed();
            unclaimed.open = None;
            unclaimed.waiting.retain(|(seq, _)| *seq >= mark);
            std::mem::take(&mut unclaimed.waiting)
        };
        async move {
            let mut first = Ok(());
            for (_, outcome) in mine {
                let res = outcome
                    .await
                    .unwrap_or_else(|_| Err("the grant writer is gone".to_string()));
                if first.is_ok() {
                    first = res;
                }
            }
            first
        }
        .boxed()
    }
}

// ==============================================================================
// The change feed
// ==============================================================================

/// How many changes each application's log keeps. A holder further behind
/// than this is told it `lost` its place and reconciles from `held`.
pub const FEED_RING: usize = 1024;

/// What a grant became at one revision: `None` is revoked.
#[derive(Clone, Debug)]
pub struct Change<K> {
    pub revision: u64,
    pub token: String,
    pub state: Option<HeldGrant<K>>,
}

/// A grant an application holds, as the feed and `held` describe it.
#[derive(Clone, Debug)]
pub struct HeldGrant<K> {
    pub token: String,
    pub subject: Option<String>,
    pub kind: K,
    pub scope: EzScope,
    /// `None`: until revoked.
    pub expires: Option<Instant>,
    pub summary: String,
    pub revision: u64,
}

impl<K> HeldGrant<K> {
    /// The remaining life, `None` for a grant that does not lapse.
    pub fn expires_in(&self) -> Option<Duration> {
        self.expires
            .map(|e| e.saturating_duration_since(Instant::now()))
    }
}

/// A position in the feed: the process it is from and a revision in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cursor {
    pub epoch: String,
    pub revision: u64,
}

/// What reading the feed after a cursor found.
#[derive(Debug)]
pub struct ChangeRead<K> {
    /// Where the reader is now.
    pub cursor: Cursor,
    pub changes: Vec<Change<K>>,
    /// The cursor was from another process, from the future, or older than
    /// this application's log reaches: reconcile from `held`.
    pub lost: bool,
}

struct AppLog<K> {
    ring: std::collections::VecDeque<Change<K>>,
    /// The highest revision pushed off the ring: a cursor below it may have
    /// missed something.
    dropped_upto: u64,
    notify: Arc<tokio::sync::Notify>,
}

impl<K> Default for AppLog<K> {
    fn default() -> Self {
        AppLog {
            ring: std::collections::VecDeque::new(),
            dropped_upto: 0,
            notify: Arc::new(tokio::sync::Notify::new()),
        }
    }
}

/// How far ahead the store reserves revisions on disk: the high-water mark
/// written is this far above the current revision, rewritten (through the
/// ordered writer) once half of it is used. A restart starts above the mark,
/// so revisions never repeat across processes and a mirror's tombstones stay
/// comparable with what a new process says.
const REVISION_RESERVE: u64 = 1024;

/// Where the high-water mark persists, under the `broker` owner.
const REVISION_KEY: &str = "feed-revision";

struct Feed<K> {
    /// Minted per process, so a cursor from before a restart is recognised.
    epoch: String,
    revision: u64,
    /// The high-water mark last written: no revision at or below it is
    /// handed out again by a later process.
    reserved: u64,
    /// One log per application: a holder's churn cannot push another
    /// application off its own log.
    logs: HashMap<String, AppLog<K>>,
}

impl<K> Feed<K> {
    fn new() -> Self {
        Feed {
            epoch: mint_token(),
            revision: 0,
            reserved: 0,
            logs: HashMap::new(),
        }
    }
}

/// A certified grant's durable form. Bearer tokens are the row key; the
/// store is encrypted, and these rows are what pairings already were.
#[derive(Serialize, Deserialize)]
struct DurableGrant {
    kind: serde_json::Value,
    scope: EzScope,
    parent: Option<String>,
    summary: String,
    expires_unix: u64,
    principal: (String, String, Option<String>),
    /// The sturdy ids certificates on this grant name.
    sturdy: Vec<String>,
    #[serde(default)]
    via: Vec<String>,
    /// Who holds it at the daemon for which application (see [`Holder`]).
    #[serde(default)]
    app: Option<String>,
    #[serde(default)]
    subject: Option<String>,
    /// The feed revision it was persisted at, which it reports again after a
    /// restart (revisions are monotonic across processes).
    #[serde(default)]
    revision: u64,
    /// Its membrane instance's own counters (`calls`, `bytes`, `tokens`,
    /// …) when the row was written, put back on restore so a budget does
    /// not restart at zero with the daemon. A row from before counters were
    /// kept has none, and starts at zero as it always did.
    #[serde(default)]
    counters: HashMap<String, i64>,
    /// The approval whose budget it was minted under ([`Account`]).
    #[serde(default)]
    account: Option<String>,
    /// When it was issued; 0 in a row written before it was kept.
    #[serde(default)]
    issued_unix: u64,
    /// The day its `day_tokens` counter belongs to ([`Grant::day`]).
    #[serde(default)]
    day: Option<i64>,
}

fn kind_to_json(k: &CapabilityKind) -> serde_json::Value {
    use serde_json::json;
    match k {
        CapabilityKind::Filesystem(fs) => {
            json!({"filesystem": {"roots": fs.roots.iter().map(|r| json!({"path": r.path, "rights": r.rights.bits()})).collect::<Vec<_>>()}})
        }
        CapabilityKind::Sockets(s) => {
            json!({"sockets": {"may_listen": s.may_listen, "allow": s.allow.iter().map(|e| json!({"host": e.host, "lo": e.lo_port, "hi": e.hi_port, "udp": matches!(e.proto, Transport::Udp)})).collect::<Vec<_>>()}})
        }
        CapabilityKind::Process(p) => {
            json!({"process": {"image": p.image, "args": p.args, "guest_chooses_argv": p.guest_chooses_argv}})
        }
        CapabilityKind::Terminal(t) => json!({"terminal": {"shell": t.shell, "jailed": t.jailed}}),
        CapabilityKind::Inference(i) => json!({"inference": {"models": i.models}}),
        CapabilityKind::Component(c) => {
            json!({"component": {"provides": c.provides, "provider": c.provider, "delegated": c.delegated, "source": c.source}})
        }
        CapabilityKind::Provided(p) => {
            json!({"provided": {"kind": p.kind, "app": p.app, "pinned": p.pinned, "declaration": p.declaration}})
        }
        CapabilityKind::Configuration(c) => {
            json!({"configuration": {"capability": c.capability, "write": c.write}})
        }
    }
}

fn kind_from_json(v: &serde_json::Value) -> Option<CapabilityKind> {
    let str_of =
        |v: &serde_json::Value, k: &str| v.get(k).and_then(|s| s.as_str()).map(str::to_string);
    let strings = |v: &serde_json::Value, k: &str| -> Vec<String> {
        v.get(k)
            .and_then(|a| a.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    };
    if let Some(fs) = v.get("filesystem") {
        let roots = fs
            .get("roots")
            .and_then(|a| a.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|r| {
                        Some(PathGrant {
                            path: str_of(r, "path")?,
                            rights: FsRights::from_bits_truncate(
                                r.get("rights").and_then(|b| b.as_u64()).unwrap_or(0) as u8,
                            ),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        return Some(CapabilityKind::Filesystem(FsRequest { roots }));
    }
    if let Some(s) = v.get("sockets") {
        let allow = s
            .get("allow")
            .and_then(|a| a.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        Some(Endpoint {
                            host: str_of(e, "host")?,
                            lo_port: e.get("lo")?.as_u64()? as u16,
                            hi_port: e.get("hi")?.as_u64()? as u16,
                            proto: if e.get("udp").and_then(|b| b.as_bool()).unwrap_or(false) {
                                Transport::Udp
                            } else {
                                Transport::Tcp
                            },
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        return Some(CapabilityKind::Sockets(SocketRequest {
            allow,
            may_listen: s
                .get("may_listen")
                .and_then(|b| b.as_bool())
                .unwrap_or(false),
        }));
    }
    if let Some(p) = v.get("process") {
        return Some(CapabilityKind::Process(ProcessRequest {
            image: str_of(p, "image")?,
            args: strings(p, "args"),
            guest_chooses_argv: p
                .get("guest_chooses_argv")
                .and_then(|b| b.as_bool())
                .unwrap_or(false),
        }));
    }
    if let Some(t) = v.get("terminal") {
        return Some(CapabilityKind::Terminal(TerminalRequest {
            shell: str_of(t, "shell"),
            jailed: t.get("jailed").and_then(|b| b.as_bool()).unwrap_or(true),
        }));
    }
    if let Some(i) = v.get("inference") {
        return Some(CapabilityKind::Inference(InferenceRequest {
            models: strings(i, "models"),
        }));
    }
    if let Some(c) = v.get("component") {
        return Some(CapabilityKind::Component(ComponentRequest {
            provides: str_of(c, "provides")?,
            provider: str_of(c, "provider"),
            delegated: strings(c, "delegated"),
            source: str_of(c, "source"),
        }));
    }
    if let Some(p) = v.get("provided") {
        return Some(CapabilityKind::Provided(ProvidedRequest {
            kind: str_of(p, "kind")?,
            app: str_of(p, "app")?,
            pinned: str_of(p, "pinned"),
            declaration: str_of(p, "declaration"),
        }));
    }
    if let Some(c) = v.get("configuration") {
        return Some(CapabilityKind::Configuration(ConfigurationRequest {
            capability: str_of(c, "capability")?,
            write: c.get("write").and_then(|b| b.as_bool()).unwrap_or(false),
        }));
    }
    None
}

fn principal_kind_str(k: PrincipalKind) -> &'static str {
    match k {
        PrincipalKind::WebOrigin => "web-origin",
        PrincipalKind::InstalledApp => "installed-app",
        PrincipalKind::Peer => "peer",
    }
}

fn principal_kind_parse(s: &str) -> PrincipalKind {
    match s {
        "web-origin" => PrincipalKind::WebOrigin,
        "installed-app" => PrincipalKind::InstalledApp,
        _ => PrincipalKind::Peer,
    }
}

/// What the route for an application's served interface needs of a grant
/// before it forwards a call ([`GrantStore::provided_grant`]).
#[derive(Debug, Clone)]
pub struct ProvidedGrant {
    /// The kind, the application, the pin and the declaration, as issued.
    pub request: ProvidedRequest,
    /// The holder's principal kind, as the store names it: `web-origin`,
    /// `installed-app` or `peer` (the anonymous operator is `peer`, id
    /// `local`; another local program `peer`, id `loopback`). For the
    /// provider's call context.
    pub holder_kind: String,
    /// The holder's principal id (an origin, a peer key, `<app>` or
    /// `<app>:<subject>`).
    pub holder_id: String,
}

impl GrantStore<CapabilityKind> {
    /// A live `provided` grant the daemon can admit calls on: of kind
    /// `provided`, not opaque, held here (not a proxy for another broker's)
    /// and with a membrane instance. Every provided grant whose kind has an
    /// environment has one, whatever its scope (`admission_for` mints for
    /// any scope there); this refuses the rest rather than trusting that.
    /// Admission itself is [`GrantStore::admit`], under the same lock if
    /// the caller needs the two to agree.
    pub fn provided_grant(&self, token: &str) -> Result<ProvidedGrant, Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        let CapabilityKind::Provided(request) = &grant.kind else {
            return Err(Denied::NotAuthorized);
        };
        if grant.opaque {
            return Err(opaque_denied());
        }
        if grant.remote.is_some() {
            return Err(Denied::Unsupported(
                "a grant held at another broker is used there".to_string(),
            ));
        }
        if grant.instance.is_none() {
            return Err(no_environment(&grant.kind.env_key()));
        }
        Ok(ProvidedGrant {
            request: request.clone(),
            holder_kind: principal_kind_str(grant.principal.kind).to_string(),
            holder_id: grant.principal.id.clone(),
        })
    }
}

impl Default for GrantStore<CapabilityKind> {
    fn default() -> Self {
        Self::with_membranes(builtin_membranes())
    }
}

impl GrantStore<CapabilityKind> {
    pub fn shared() -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self::default()))
    }

    /// Every live grant of a `provided` kind of `app` pinned to `pin`,
    /// whoever holds it (`applications.revoke-pinned`): what the provider
    /// revokes when the thing pinned (a plugin) goes, so a later thing of
    /// the same name inherits no caller.
    pub fn tokens_pinned(&self, app: &str, pin: &str) -> Vec<String> {
        self.grants
            .iter()
            .filter(|(_, g)| {
                matches!(&g.kind, CapabilityKind::Provided(p)
                    if p.app == app && p.pinned.as_deref() == Some(pin))
            })
            .map(|(t, _)| t.clone())
            .collect()
    }
    /// Validate a token is a live **filesystem** grant and return the root it
    /// opens, with that root's own rights: the first of its `fs-request`
    /// roots, the only one served. Unknown/expired ⇒ the matching denial;
    /// wrong kind ⇒ not-authorized, and so is a grant with no root left (one
    /// is never issued now): "no path" must not read as "the whole jail".
    pub fn validate_filesystem(&self, token: &str) -> Result<PathGrant, Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        match &grant.kind {
            CapabilityKind::Filesystem(req) => {
                served_root(req).cloned().ok_or(Denied::NotAuthorized)
            }
            _ => Err(Denied::NotAuthorized),
        }
    }

    /// Validate a token is a live **process** grant and return its `process-request`
    /// — the `image` the grant pinned at consent time plus whether the caller may
    /// choose argv. The provider spawns *that* image (never a caller-named one), so
    /// a grant for `rust-analyzer` can't be turned into `rm`. Unknown/expired ⇒ the
    /// matching denial; wrong kind ⇒ not-authorized.
    /// The grant a call from a component runs under: `token` itself when it is
    /// a live grant of the `tag` kind, else the delegated grant of that kind
    /// on the component grant `token` names. `None` when neither.
    pub fn delegated_for(&self, token: &str, tag: &str) -> Option<String> {
        let live = |t: &str| {
            self.grants
                .get(t)
                .is_some_and(|g| g.expires > Instant::now() && !g.cancel.is_cancelled())
        };
        let grant = self.grants.get(token)?;
        if !live(token) {
            return None;
        }
        if grant.kind.tag() == tag {
            return Some(token.to_string());
        }
        match &grant.kind {
            CapabilityKind::Component(c) => c
                .delegated
                .iter()
                .find(|d| live(d) && self.grants.get(*d).is_some_and(|g| g.kind.tag() == tag))
                .cloned(),
            _ => None,
        }
    }

    pub fn validate_process(&self, token: &str) -> Result<ProcessRequest, Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        match &grant.kind {
            CapabilityKind::Process(req) => Ok(req.clone()),
            _ => Err(Denied::NotAuthorized),
        }
    }

    /// Validate a token is a live **inference** grant and return its
    /// `inference-request` (the models it may use; empty = any configured).
    /// The gate for `configuration-editor`: a live `configuration` grant,
    /// and which declaration it names, read-only or writable.
    pub fn validate_configuration(&self, token: &str) -> Result<ConfigurationRequest, Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        match &grant.kind {
            CapabilityKind::Configuration(req) => Ok(req.clone()),
            _ => Err(Denied::NotAuthorized),
        }
    }

    pub fn validate_inference(&self, token: &str) -> Result<InferenceRequest, Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        match &grant.kind {
            CapabilityKind::Inference(req) => Ok(req.clone()),
            _ => Err(Denied::NotAuthorized),
        }
    }
}

/// A live grant projected for the app's audit/management view — serde-friendly
/// (unlike the wRPC `grant-info`), with a countdown to expiry.
#[derive(Debug, Clone, Serialize)]
pub struct GrantView {
    pub id: String,
    pub holder: String,
    pub summary: String,
    /// Store components the grant is provided through, outermost first.
    pub via: Vec<String>,
    /// The capability's emoji (from the registry), for the audit view.
    pub icon: String,
    pub expires_in_secs: u64,
    /// The grant does not lapse on its own (`expires_in_secs` is then a
    /// century and not worth showing).
    pub forever: bool,
    /// The registered application holding it, and what for (a plugin id).
    pub app: Option<String>,
    pub subject: Option<String>,
    /// The kind's interface path (`process`, `example:greeter/greeter@0.1.0`,
    /// `proxy:plugin/capabilities.local-storage-client`).
    pub kind: String,
    /// The scope as sentences: what is enforced, for the tray to show beside
    /// its "narrow".
    pub scope: ScopeText,
    /// The scope as CEL, for a narrowing to be validated against.
    pub scope_cel: EzScope,
    /// Scoped by clauses the daemon cannot evaluate (its application does).
    pub opaque: bool,
    /// The grant's name where its token must not appear: [`grant_handle`].
    pub handle: String,
    /// The bearer token of the grant it was narrowed from. Never serialised:
    /// a webview or a wire reply gets `parent_handle`.
    #[serde(skip)]
    pub parent: Option<String>,
    /// The handle of the grant it was narrowed from, if any.
    pub parent_handle: Option<String>,
    /// Its membrane instance's counters (`state.calls`, `state.bytes`,
    /// `state.tokens`, `state.day_tokens`, …), by name; empty for a grant
    /// with no instance (opaque, unrestricted with no environment).
    pub counters: std::collections::BTreeMap<String, i64>,
    /// The UTC day (days since the epoch) `day_tokens` was last set for.
    pub day: Option<i64>,
    /// When it was issued (seconds since the epoch), if known.
    pub issued_unix: Option<u64>,
}

/// A grant's name wherever its bearer token must not appear (a log line,
/// the operator's command line): the first 16 hex digits of the token's
/// SHA-256. Sixty-four bits tell a store's grants apart (a collision among
/// a million live grants is a one-in-thirty-million event, and the
/// operator interface refuses an ambiguous handle rather than guess) and
/// say nothing about the token. An application that logs a grant should
/// name it the same way, so its log, the daemon's and the listing agree.
pub fn grant_handle(token: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(token.as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// How a new grant is admitted: through a membrane instance, not at all here
/// (opaque), or without clauses (a kind with no environment, unrestricted).
enum Admission {
    Instance(ezcap::InstanceId),
    Opaque,
    Unrestricted,
}

/// An opaque scope's only check here: each field in canonical form (it
/// parsed, so it conjoins as one expression wherever the application
/// compiles it, and the text the application compiles is the text that was
/// shown). The application type-checks it.
fn opaque_scope_ok(scope: &EzScope) -> Result<(), String> {
    let canonical = scope.canonical().map_err(|e| e.to_string())?;
    if canonical != *scope {
        return Err("the scope is not in canonical form".to_string());
    }
    Ok(())
}

/// Whether a grant's expiry is the "until revoked" idiom ([`GrantStore::FOREVER`]).
fn lapses_never(expires: Instant) -> bool {
    expires.saturating_duration_since(Instant::now()) > GrantStore::<CapabilityKind>::FOREVER / 2
}

impl<K: GrantKind> GrantStore<K> {
    /// A grant that does not lapse on its own (a plugin's, for as long as it
    /// is installed): a century.
    pub const FOREVER: Duration = Duration::from_secs(100 * 365 * 24 * 60 * 60);

    /// A store over `membranes`: one environment per kind tag, generated from
    /// the host's WIT by its build script (see `ezcap::build::write_envs`).
    /// Add an admission environment at runtime, under `key` (a kind's
    /// `env_key`): how a store component's interface gets scopes type-checked
    /// and admitted like a native kind's.
    pub fn add_environment(&self, key: &str, env: ezcap::CallEnv) -> Result<(), String> {
        self.membranes
            .insert(key, env, &["tokens", "day_tokens"])
            .map_err(|e| e.to_string())
    }

    pub fn with_membranes(membranes: Membranes) -> Self {
        Self {
            grants: HashMap::new(),
            membranes,
            sturdy: HashMap::new(),
            identity: Keypair::generate().unwrap_or_else(|e| panic!("no randomness: {e}")),
            writer: None,
            locator: None,
            opaque_keys: HashSet::new(),
            feed: Feed::new(),
            accounts: HashMap::new(),
            anonymous_on: HashMap::new(),
        }
    }

    /// Whether `key` (an [`GrantKind::env_key`]) has an admission environment.
    pub fn has_environment(&self, key: &str) -> bool {
        self.membranes.has(key)
    }

    /// Forget the environment under `key`: an application's old declaration
    /// no live grant names any more. Grants still naming it would be refused
    /// from then on, which is why callers check [`GrantStore::names_key`].
    pub fn remove_environment(&mut self, key: &str) {
        self.membranes.remove(key);
        self.opaque_keys.remove(key);
    }

    /// Declare `key` opaque: its grants are issued and rescoped with only the
    /// closed-expression check and never admitted here.
    pub fn add_opaque(&mut self, key: &str) {
        self.opaque_keys.insert(key.to_string());
    }

    /// Whether `key` was declared opaque.
    pub fn is_opaque_key(&self, key: &str) -> bool {
        self.opaque_keys.contains(key)
    }

    /// Whether any live grant's kind lives under `key`.
    pub fn names_key(&self, key: &str) -> bool {
        self.grants.values().any(|g| g.kind.env_key() == key)
    }

    /// How a grant of `kind` under `scope` would be admitted, minting its
    /// instance when it has an environment. The single place the rules are:
    /// an environment checks and mints; an opaque key takes closed clauses;
    /// a declared kind with neither has lost its declaration; anything else
    /// with no environment takes only an unrestricted scope.
    fn admission_for(&self, kind: &K, scope: &EzScope) -> Result<Admission, Denied> {
        // The entry: only a canonical scope is admitted, whatever the kind.
        // The callers canonicalise (and summarise the canonical text); one
        // that did not is refused, not quietly fixed, so what was shown and
        // what is stored cannot differ.
        if canonical_scope(scope)? != *scope {
            return Err(Denied::InvalidScope(
                "the scope is not in canonical form".to_string(),
            ));
        }
        let key = kind.env_key();
        if self.membranes.has(&key) {
            return self
                .membranes
                .mint(&key, scope)
                .map(Admission::Instance)
                .map_err(|e| Denied::InvalidScope(e.to_string()));
        }
        if self.opaque_keys.contains(&key) {
            return opaque_scope_ok(scope)
                .map(|()| Admission::Opaque)
                .map_err(Denied::InvalidScope);
        }
        if kind.declared() {
            return Err(Denied::InvalidScope(format!(
                "`{}` is not declared (or no longer is)",
                kind.path()
            )));
        }
        if is_unrestricted(scope) {
            Ok(Admission::Unrestricted)
        } else {
            Err(Denied::InvalidScope(format!(
                "no admission environment for `{key}` capabilities"
            )))
        }
    }

    pub fn shared_with(membranes: Membranes) -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self::with_membranes(membranes)))
    }

    /// Mint a fresh grant for `principal` over `kind` (valid for `ttl`) and return
    /// its bearer token. The broker calls this once consent is given; tests call
    /// it to stand in for a prior consented request.
    pub fn issue(
        &mut self,
        kind: K,
        summary: String,
        ttl: Duration,
        principal: Principal,
    ) -> String {
        // An unrestricted scope always compiles, so this cannot fail.
        self.issue_scoped(kind, EzScope::unrestricted(), summary, ttl, principal)
            .unwrap_or_else(|d| panic!("unrestricted scope refused: {d:?}"))
    }

    /// [`GrantStore::issue`] with an admission scope. The scope is compiled
    /// against the kind's generated environment now, so a clause that names an
    /// argument the interface does not have is refused at grant time
    /// (`denied::invalid-scope`), never discovered at the first call.
    /// Would `scope` be accepted for a `kind` grant? Compiles it against the
    /// kind's interface (a clause naming an argument it lacks, or a type
    /// error, is refused) without minting anything. For consent surfaces to
    /// validate a human's narrowing before it is applied.
    pub fn check_scope(&self, kind: &K, scope: &EzScope) -> Result<(), String> {
        let scope = &scope.canonical().map_err(|e| e.to_string())?;
        let tag = kind.env_key();
        let tag = tag.as_str();
        if self.membranes.has(tag) {
            self.membranes.check(tag, scope).map_err(|e| e.to_string())
        } else if self.opaque_keys.contains(tag) {
            opaque_scope_ok(scope)
        } else if kind.declared() {
            Err(format!("`{}` is not declared", kind.path()))
        } else if is_unrestricted(scope) {
            Ok(())
        } else {
            Err(format!("no admission environment for `{tag}` capabilities"))
        }
    }

    pub fn issue_scoped(
        &mut self,
        kind: K,
        scope: EzScope,
        summary: String,
        ttl: Duration,
        principal: Principal,
    ) -> Result<String, Denied> {
        self.issue_for(
            kind,
            scope,
            summary,
            ttl,
            Holder::principal(principal),
            Vec::new(),
        )
    }

    /// Issue a grant to `holder`, provided through `via`. The general form
    /// the others call. An application-held grant is logged in its
    /// application's feed and persisted (through the ordered writer; await
    /// [`GrantStore::flush`] for it to land).
    pub fn issue_for(
        &mut self,
        kind: K,
        scope: EzScope,
        summary: String,
        ttl: Duration,
        holder: Holder,
        via: Vec<String>,
    ) -> Result<String, Denied> {
        self.issue_under(kind, scope, summary, ttl, holder, via, None)
    }

    /// [`GrantStore::issue_for`], under the budget of the approval keyed
    /// `account` when given ([`Account`]): the grant's instance is minted
    /// beneath the account's (created on first use), so the approval's
    /// counters bind it. A grant with no instance (an unrestricted scope of
    /// a kind with no environment, an opaque one) has no counters to share
    /// and is issued as usual.
    #[allow(clippy::too_many_arguments)]
    pub fn issue_under(
        &mut self,
        kind: K,
        scope: EzScope,
        summary: String,
        ttl: Duration,
        holder: Holder,
        via: Vec<String>,
        account: Option<&str>,
    ) -> Result<String, Denied> {
        self.within_quota(&holder.principal)?;
        let (instance, opaque) = match self.admission_for(&kind, &scope)? {
            Admission::Instance(id) => (Some(id), false),
            Admission::Opaque => (None, true),
            Admission::Unrestricted => (None, false),
        };
        let tag = kind.env_key();
        let (instance, account) = match (instance, account) {
            (Some(root), Some(key)) => {
                let under = match self.accounts.get(key) {
                    // The approval's budget exists: the root minted for the
                    // check goes, and the grant is minted beneath it.
                    Some(a) if a.tag == tag => {
                        self.membranes.revoke(&tag, &root);
                        a.instance.clone()
                    }
                    // The first grant under the approval: the root minted
                    // for the check becomes the approval's budget.
                    _ => {
                        self.accounts.insert(
                            key.to_string(),
                            Account {
                                tag: tag.clone(),
                                scope: scope.clone(),
                                instance: root.clone(),
                            },
                        );
                        root
                    }
                };
                let child = self
                    .membranes
                    .mint_child(&tag, &under, &scope)
                    .map_err(|e| Denied::InvalidScope(e.to_string()))?;
                self.persist_account(key);
                (Some(child), Some(key.to_string()))
            }
            (instance, _) => (instance, None),
        };
        let token = mint_token();
        let app_held = holder.app.is_some();
        self.grants.insert(
            token.clone(),
            Grant {
                kind,
                scope,
                instance,
                opaque,
                app: holder.app,
                subject: holder.subject,
                revision: 0,
                parent: None,
                account,
                summary,
                expires: Instant::now() + ttl,
                principal: holder.principal,
                cancel: CancellationToken::new(),
                remote: None,
                via,
                issued_unix: unix_now(),
                day: None,
            },
        );
        if app_held {
            self.record(&token);
            self.persist_grant(&token);
        }
        Ok(token)
    }

    /// Log the grant's current state in its application's feed (a no-op for
    /// a grant no application holds): a new revision, stamped on the grant.
    fn record(&mut self, token: &str) {
        let Some(app) = self.grants.get(token).and_then(|g| g.app.clone()) else {
            return;
        };
        let revision = self.next_revision();
        if let Some(g) = self.grants.get_mut(token) {
            g.revision = revision;
        }
        let state = self.held_grant(token);
        self.push_change(&app, token, revision, state);
    }

    /// Log that an application's grant is gone.
    fn record_revoked(&mut self, app: &str, token: &str) {
        let revision = self.next_revision();
        self.push_change(app, token, revision, None);
    }

    /// The next revision, re-reserving on disk once half the reservation is
    /// used, so the mark written is always ahead of what was handed out (the
    /// write is queued before any reply that carries a later revision is
    /// flushed).
    fn next_revision(&mut self) -> u64 {
        self.feed.revision += 1;
        if self.feed.revision + REVISION_RESERVE / 2 >= self.feed.reserved {
            self.reserve_revisions();
        }
        self.feed.revision
    }

    fn reserve_revisions(&mut self) {
        let Some(writer) = &self.writer else { return };
        self.feed.reserved = self.feed.revision + REVISION_RESERVE;
        writer.set(
            REVISION_KEY.to_string(),
            self.feed.reserved.to_string().into_bytes(),
        );
    }

    /// Forget `app`'s change log (the application was removed). A reader
    /// still holding a cursor into it is told `lost` on its next read.
    pub fn forget_feed(&mut self, app: &str) {
        if let Some(log) = self.feed.logs.remove(app) {
            // Wake anyone waiting so they read again, and find nothing.
            log.notify.notify_waiters();
        }
    }

    fn push_change(&mut self, app: &str, token: &str, revision: u64, state: Option<HeldGrant<K>>) {
        let log = self.feed.logs.entry(app.to_string()).or_default();
        if log.ring.len() == FEED_RING {
            if let Some(old) = log.ring.pop_front() {
                log.dropped_upto = old.revision;
            }
        }
        log.ring.push_back(Change {
            revision,
            token: token.to_string(),
            state,
        });
        log.notify.notify_waiters();
    }

    /// A live grant as the application holding it sees it.
    pub fn held_grant(&self, token: &str) -> Option<HeldGrant<K>> {
        let g = self.grants.get(token)?;
        if g.expires <= Instant::now() || g.cancel.is_cancelled() {
            return None;
        }
        Some(HeldGrant {
            token: token.to_string(),
            subject: g.subject.clone(),
            kind: g.kind.clone(),
            scope: g.scope.clone(),
            expires: (!lapses_never(g.expires)).then_some(g.expires),
            summary: g.summary.clone(),
            revision: g.revision,
        })
    }

    /// Every live grant `app` holds and the feed's cursor, read together: a
    /// holder reconciling from this and then following the feed from the
    /// cursor misses nothing and applies nothing twice out of order.
    pub fn holdings(&self, app: &str) -> (Cursor, Vec<HeldGrant<K>>) {
        (self.cursor(), self.held(app))
    }

    /// Every live grant `app` holds, for itself or any subject.
    pub fn held(&self, app: &str) -> Vec<HeldGrant<K>> {
        let mut held: Vec<HeldGrant<K>> = self
            .grants
            .iter()
            .filter(|(_, g)| g.app.as_deref() == Some(app))
            .filter_map(|(t, _)| self.held_grant(t))
            .collect();
        held.sort_by_key(|h| h.revision);
        held
    }

    /// The live tokens `app` holds: for `subject` exactly when one is given,
    /// for anything when not.
    pub fn tokens_held(&self, app: &str, subject: Option<&str>) -> Vec<String> {
        self.grants
            .iter()
            .filter(|(_, g)| g.app.as_deref() == Some(app))
            .filter(|(_, g)| subject.is_none() || g.subject.as_deref() == subject)
            .map(|(t, _)| t.clone())
            .collect()
    }

    /// The application holding `token` (live or not), if one does.
    pub fn app_of(&self, token: &str) -> Option<String> {
        self.grants.get(token).and_then(|g| g.app.clone())
    }

    /// Where the feed is now.
    pub fn cursor(&self) -> Cursor {
        Cursor {
            epoch: self.feed.epoch.clone(),
            revision: self.feed.revision,
        }
    }

    /// The changes to `app`'s grants after `after`, oldest first, or `lost`
    /// when the cursor cannot be trusted to have seen everything before it:
    /// another process's epoch, a revision this process has not reached, or
    /// one older than the log still holds for `app`.
    pub fn changes_after(&self, app: &str, after: &Cursor) -> ChangeRead<K> {
        let cursor = self.cursor();
        let log = self.feed.logs.get(app);
        // A cursor from another process was for a log this one never had;
        // an application with no log here (removed, or never logged) has
        // nothing a cursor into the past could have seen.
        let lost = after.epoch != self.feed.epoch
            || after.revision > self.feed.revision
            || log.is_some_and(|l| after.revision < l.dropped_upto);
        let changes = if lost {
            Vec::new()
        } else {
            log.map(|l| {
                l.ring
                    .iter()
                    .filter(|c| c.revision > after.revision)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
        };
        ChangeRead {
            cursor,
            changes,
            lost,
        }
    }

    /// Notified whenever `app`'s log grows: what a long-poll waits on.
    pub fn feed_notify(&mut self, app: &str) -> Arc<tokio::sync::Notify> {
        Arc::clone(&self.feed.logs.entry(app.to_string()).or_default().notify)
    }

    /// Where the writes the caller is about to make begin: take it, make
    /// the change, and claim with [`GrantStore::writes_since`], all under
    /// one hold of the lock (see "Ordered persistence").
    pub fn write_mark(&self) -> u64 {
        self.writer.as_ref().map_or(0, Writer::mark)
    }

    /// Resolves once every grant write made since `mark` has landed (at
    /// once when nothing persists), with the first of *those* writes'
    /// failures. Take it under the lock that made the writes and await it
    /// after releasing the lock.
    pub fn writes_since(&self, mark: u64) -> Written {
        use futures::FutureExt as _;
        match &self.writer {
            Some(writer) => writer.claim(mark),
            None => futures::future::ready(Ok(())).boxed(),
        }
    }

    /// Every write not yet claimed, landed: for a caller that made all of
    /// them itself (a restore, a test). A caller sharing the store with
    /// others takes a mark instead.
    pub fn flush(&self) -> Written {
        self.writes_since(0)
    }

    /// Lock `this`, take a [`GrantStore::flush`], release, and await it.
    pub async fn flushed(this: &Arc<Mutex<Self>>) -> Result<(), String> {
        let flush = lock_store(this).flush();
        flush.await
    }

    /// Tighten a live grant where it stands: same token, its scope conjoined
    /// with `extra` and recompiled, its counters kept. Descendants are bound
    /// too: their instances are rescoped by the same clause (admission also
    /// walks ancestors, but a grant restored after a restart is minted as a
    /// root) and their scope text is conjoined, so what the tray shows is
    /// what is enforced. An opaque grant takes the clause after the
    /// closed-expression check. A grant with no environment cannot be
    /// rescoped to anything but itself. Logged and persisted for what an
    /// application holds or a certificate names.
    pub fn rescope(&mut self, token: &str, extra: &Narrowing) -> Result<(), Denied> {
        let (kind, instance, opaque, scope) = {
            let g = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
            if g.expires <= Instant::now() || g.cancel.is_cancelled() {
                return Err(Denied::Revoked);
            }
            (
                g.kind.clone(),
                g.instance.clone(),
                g.opaque,
                g.scope.clone(),
            )
        };
        let extra = &canonical_narrowing(extra)?;
        if extra.is_empty() {
            return Ok(());
        }
        let key = kind.env_key();
        let scope = match (&instance, opaque) {
            (Some(id), _) => self
                .membranes
                .rescope(&key, id, extra)
                .map_err(|e| Denied::InvalidScope(e.to_string()))?,
            (None, true) => {
                let narrowed = scope.narrowed(extra);
                opaque_scope_ok(&narrowed).map_err(Denied::InvalidScope)?;
                narrowed
            }
            (None, false) => {
                return Err(Denied::InvalidScope(format!(
                    "no admission environment for `{key}` capabilities"
                )))
            }
        };
        let mut changed = vec![token.to_string()];
        self.set_scope(token, scope);
        // Every descendant, nearest first.
        let mut frontier = vec![token.to_string()];
        let mut fail_closed = Vec::new();
        while let Some(parent) = frontier.pop() {
            let children: Vec<String> = self
                .grants
                .iter()
                .filter(|(_, g)| g.parent.as_deref() == Some(parent.as_str()))
                .map(|(t, _)| t.clone())
                .collect();
            for child in children {
                let (c_instance, c_scope) = match self.grants.get(&child) {
                    Some(g) => (g.instance.clone(), g.scope.clone()),
                    None => continue,
                };
                let next = match &c_instance {
                    Some(id) => self.membranes.rescope(&key, id, extra).ok(),
                    None => Some(c_scope.narrowed(extra)),
                };
                match next {
                    Some(next) => {
                        self.set_scope(&child, next);
                        changed.push(child.clone());
                        frontier.push(child);
                    }
                    // The clause compiled for the parent, so it compiles for
                    // the child; if it somehow does not, the child must not
                    // stay wider than its parent.
                    None => fail_closed.push(child),
                }
            }
        }
        for t in &changed {
            self.record(t);
            if self.persists(t) {
                self.persist_grant(t);
            }
        }
        for t in fail_closed {
            tracing::warn!(grant = %grant_handle(&t), "a descendant could not be rescoped; revoked");
            self.revoke(&t);
        }
        Ok(())
    }

    /// How many grants `token` was narrowed from (0 for a root), counted up
    /// its `parent` links. Bounded: a chain longer than the store allows (or
    /// a cycle, which no path writes) counts as too deep.
    fn depth_of(&self, token: &str) -> usize {
        let mut depth = 0;
        let mut at = self.grants.get(token).and_then(|g| g.parent.as_deref());
        while let Some(parent) = at {
            depth += 1;
            if depth > MAX_LINEAGE_DEPTH {
                break;
            }
            at = self.grants.get(parent).and_then(|g| g.parent.as_deref());
        }
        depth
    }

    /// `quota` when `principal` already holds [`MAX_GRANTS_PER_PRINCIPAL`]
    /// live grants. A scan: issuing is rare next to admitting, and a count
    /// kept beside the map would have to follow every removal path.
    fn within_quota(&self, principal: &Principal) -> Result<(), Denied> {
        let now = Instant::now();
        let held = self
            .grants
            .values()
            .filter(|g| g.expires > now && !g.cancel.is_cancelled())
            .filter(|g| same_principal(&g.principal, principal))
            .count();
        if held >= MAX_GRANTS_PER_PRINCIPAL {
            tracing::info!(principal = %principal.id, held, "grant refused: the principal's quota is full");
            return Err(Denied::Quota);
        }
        Ok(())
    }

    /// `quota` when connection `conn` of an anonymous caller already holds
    /// [`MAX_ANONYMOUS_GRANTS_PER_CONNECTION`] live grants. Forgets the
    /// tokens that are no longer live as it counts.
    fn within_connection_quota(&mut self, conn: u64) -> Result<(), Denied> {
        let now = Instant::now();
        let grants = &self.grants;
        self.anonymous_on.retain(|token, _| {
            grants
                .get(token)
                .is_some_and(|g| g.expires > now && !g.cancel.is_cancelled())
        });
        let held = self.anonymous_on.values().filter(|c| **c == conn).count();
        if held >= MAX_ANONYMOUS_GRANTS_PER_CONNECTION {
            tracing::info!(
                conn,
                held,
                "grant refused: the anonymous connection's share is full"
            );
            return Err(Denied::Quota);
        }
        Ok(())
    }

    /// Hold a copy of a grant issued elsewhere, under the token it has
    /// there: what a holder that admits calls in-process from a mirror of
    /// what a daemon holds does (an application's plugin grants). The rules are
    /// [`GrantStore::issue_for`]'s (a canonical scope that compiles against
    /// the kind's environment, the principal's quota); the token is the
    /// caller's, and a token already in the store is refused rather than
    /// replaced. Nothing is logged in a feed or persisted: the copy's
    /// authority is the original, wherever it lives.
    pub fn adopt(
        &mut self,
        token: &str,
        kind: K,
        scope: EzScope,
        summary: String,
        ttl: Duration,
        principal: Principal,
    ) -> Result<(), Denied> {
        if self.grants.contains_key(token) {
            return Err(Denied::Unsupported(
                "a grant under that token is already held".to_string(),
            ));
        }
        self.within_quota(&principal)?;
        let (instance, opaque) = match self.admission_for(&kind, &scope)? {
            Admission::Instance(id) => (Some(id), false),
            Admission::Opaque => (None, true),
            Admission::Unrestricted => (None, false),
        };
        self.grants.insert(
            token.to_string(),
            Grant {
                kind,
                scope,
                instance,
                opaque,
                app: None,
                subject: None,
                revision: 0,
                parent: None,
                account: None,
                summary,
                expires: Instant::now() + ttl,
                principal,
                cancel: CancellationToken::new(),
                remote: None,
                via: Vec::new(),
                issued_unix: unix_now(),
                day: None,
            },
        );
        Ok(())
    }

    /// Move a live grant to `scope` where it stands: same token, recompiled,
    /// counters kept ([`ezcap::Membrane::set_scope`]). Unlike
    /// [`GrantStore::rescope`] the scope is absolute, not conjoined, so it
    /// is for a mirror following the original's state (see
    /// [`GrantStore::adopt`]), never for a caller narrowing a grant it holds.
    /// A scope that is not canonical or does not compile changes nothing;
    /// a grant with no instance takes only an unrestricted scope.
    pub fn set_scope_in_place(&mut self, token: &str, scope: &EzScope) -> Result<(), Denied> {
        let (kind, instance) = {
            let g = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
            if g.expires <= Instant::now() || g.cancel.is_cancelled() {
                return Err(Denied::Revoked);
            }
            (g.kind.clone(), g.instance.clone())
        };
        if canonical_scope(scope)? != *scope {
            return Err(Denied::InvalidScope(
                "the scope is not in canonical form".to_string(),
            ));
        }
        match &instance {
            Some(id) => self
                .membranes
                .set_scope(&kind.env_key(), id, scope)
                .map_err(|e| Denied::InvalidScope(e.to_string()))?,
            None if is_unrestricted(scope) => {}
            None => return Err(no_environment(&kind.env_key())),
        }
        self.set_scope(token, scope.clone());
        Ok(())
    }

    fn set_scope(&mut self, token: &str, scope: EzScope) {
        if let Some(g) = self.grants.get_mut(token) {
            g.summary = summarize_scoped(&g.kind, &scope);
            g.scope = scope;
        }
    }

    /// Whether a grant has a durable row: an application holds it, or a
    /// certificate names it.
    fn persists(&self, token: &str) -> bool {
        self.grants.get(token).is_some_and(|g| g.app.is_some())
            || self.sturdy.values().any(|t| t == token)
    }

    /// Persist certified and application-held grants in `store` from now
    /// on, and bring back the ones a previous run persisted (expired rows are
    /// dropped), with their sturdy references, so certificates issued before
    /// a restart still redeem. Membrane instances are re-minted from the
    /// stored scopes, parents before children and each child under its
    /// parent, so a lineage's budgets still bind together after a restart.
    /// The feed resumes above the revisions a previous run handed out.
    pub async fn restore(this: &Arc<Mutex<Self>>, store: &crate::store::Store) {
        // The writer exists before anything is read, so the stale-row deletes
        // below are ordered with every later write.
        let writer = Writer::spawn(store.clone());
        let rows = match store.state_list("broker", "grant:").await {
            Ok(rows) => rows,
            Err(err) => {
                tracing::warn!(?err, "could not read persisted grants");
                Vec::new()
            }
        };
        let account_rows = match store.state_list("broker", "account:").await {
            Ok(rows) => rows,
            Err(err) => {
                tracing::warn!(?err, "could not read persisted approval budgets");
                Vec::new()
            }
        };
        let high_water: u64 = match store.state_get("broker", REVISION_KEY).await {
            Ok(Some(bytes)) => String::from_utf8_lossy(&bytes).trim().parse().unwrap_or(0),
            Ok(None) => 0,
            Err(err) => {
                tracing::warn!(?err, "could not read the feed's high-water mark");
                0
            }
        };
        let now_unix = unix_now();
        let mut stale = Vec::new();
        // Parse every row first: a child can only be minted under its parent
        // once the parent is.
        let mut pending: HashMap<String, (String, DurableGrant)> = HashMap::new();
        for (key, bytes) in rows {
            let token = key.trim_start_matches("grant:").to_string();
            match serde_json::from_slice::<DurableGrant>(&bytes) {
                Ok(row) if row.expires_unix > now_unix => {
                    pending.insert(token, (key, row));
                }
                _ => stale.push(key),
            }
        }
        {
            let mut me = this.lock().unwrap();
            // Approvals' budgets first: the grants under them are minted
            // beneath them. One whose scope no longer mints is dropped (its
            // grants then come back as roots, as they were before accounts).
            for (key, bytes) in account_rows {
                let name = key.trim_start_matches("account:").to_string();
                let Ok(row) = serde_json::from_slice::<DurableAccount>(&bytes) else {
                    stale.push(key);
                    continue;
                };
                match me.membranes.mint(&row.tag, &row.scope) {
                    Ok(instance) => {
                        me.membranes
                            .restore_counters(&row.tag, &instance, &row.counters);
                        me.accounts.insert(
                            name,
                            Account {
                                tag: row.tag,
                                scope: row.scope,
                                instance,
                            },
                        );
                    }
                    Err(err) => {
                        tracing::warn!(
                            ?err,
                            "a persisted approval budget no longer mints; dropped"
                        );
                        stale.push(key);
                    }
                }
            }
            let mut max_revision = high_water;
            // Tokens whose rows were dropped: their children go too, as a
            // revocation would have taken them.
            let mut dropped: HashSet<String> = HashSet::new();
            while !pending.is_empty() {
                // Every row whose parent is not still waiting: a root, a
                // child of a restored or dropped grant, or one whose parent
                // was never persisted (minted as a root, as before).
                let ready: Vec<String> = pending
                    .iter()
                    .filter(|(_, (_, row))| {
                        row.parent.as_ref().is_none_or(|p| !pending.contains_key(p))
                    })
                    .map(|(t, _)| t.clone())
                    .collect();
                if ready.is_empty() {
                    // A cycle of parents cannot be written; drop what is left.
                    for (_, (key, _)) in pending.drain() {
                        stale.push(key);
                    }
                    break;
                }
                for token in ready {
                    let Some((key, row)) = pending.remove(&token) else {
                        continue;
                    };
                    if row.parent.as_ref().is_some_and(|p| dropped.contains(p)) {
                        dropped.insert(token);
                        stale.push(key);
                        continue;
                    }
                    let parent_instance = match (&row.parent, &row.account) {
                        (Some(p), _) => me.grants.get(p).and_then(|g| g.instance.clone()),
                        (None, Some(key)) => me.accounts.get(key).map(|a| a.instance.clone()),
                        (None, None) => None,
                    };
                    match me.restore_row(&token, row, parent_instance, now_unix) {
                        Some(revision) => max_revision = max_revision.max(revision),
                        None => {
                            dropped.insert(token);
                            stale.push(key);
                        }
                    }
                }
            }
            for key in stale {
                writer.delete(key);
            }
            me.writer = Some(writer);
            me.feed.revision = max_revision;
            me.reserve_revisions();
        }
        if let Err(err) = GrantStore::flushed(this).await {
            tracing::warn!(%err, "restoring grants: a write did not land");
        }
    }

    /// Bring one persisted row back (under its parent's instance when it has
    /// one), with the rules issuing uses. Returns its revision, or `None`
    /// when it can no longer be admitted and is dropped.
    fn restore_row(
        &mut self,
        token: &str,
        row: DurableGrant,
        parent_instance: Option<ezcap::InstanceId>,
        now_unix: u64,
    ) -> Option<u64> {
        let kind = K::from_json(&row.kind)?;
        // A lineage deeper than issuing allows (written before the bound) is
        // dropped, never restored at a length admission must then walk.
        if row
            .parent
            .as_deref()
            .is_some_and(|p| self.depth_of(p) >= MAX_LINEAGE_DEPTH)
        {
            tracing::warn!(grant = %grant_handle(token), "a persisted grant is narrowed too deep; dropped");
            return None;
        }
        // The scope entry, as for issuing: a persisted scope with no
        // canonical form (written before the parser, with a comment, say) is
        // dropped, never admitted. One that has a different canonical text
        // is kept as that text, summarised again.
        let mut row = row;
        match row.scope.canonical() {
            Ok(scope) if scope == row.scope => {}
            Ok(scope) => {
                row.summary = summarize_scoped(&kind, &scope);
                row.scope = scope;
            }
            Err(err) => {
                tracing::warn!(%err, grant = %grant_handle(token), "a persisted scope has no canonical form; dropped");
                return None;
            }
        }
        // The same rules as issuing: a scope that no longer compiles, a
        // declared kind whose declaration is gone, and a restricted scope
        // with no environment are all dropped, never kept with nothing to
        // admit them (which would admit everything).
        let admission = match self.admission_for(&kind, &row.scope) {
            Ok(Admission::Instance(id)) => match parent_instance {
                // The lineage, restored: the root minted for the check goes,
                // and the child is minted under its parent, scope as stored.
                Some(parent) => {
                    let key = kind.env_key();
                    self.membranes.revoke(&key, &id);
                    match self.membranes.mint_child(&key, &parent, &row.scope) {
                        Ok(child) => Admission::Instance(child),
                        Err(err) => {
                            tracing::warn!(
                                ?err,
                                grant = %grant_handle(token),
                                "a persisted child no longer mints under its parent; dropped"
                            );
                            return None;
                        }
                    }
                }
                None => Admission::Instance(id),
            },
            Ok(other) => other,
            Err(denied) => {
                tracing::warn!(
                    ?denied,
                    grant = %grant_handle(token),
                    "a persisted grant can no longer be admitted; dropped"
                );
                return None;
            }
        };
        let (instance, opaque) = match admission {
            Admission::Instance(id) => (Some(id), false),
            Admission::Opaque => (None, true),
            Admission::Unrestricted => (None, false),
        };
        // Its own counters, on its own instance: its parent's row carries
        // the parent's, which already count this one's spend.
        if let Some(id) = &instance {
            self.membranes
                .restore_counters(&kind.env_key(), id, &row.counters);
        }
        let (kind_s, id, display_name) = row.principal;
        self.grants.insert(
            token.to_string(),
            Grant {
                kind,
                scope: row.scope,
                instance,
                opaque,
                app: row.app,
                subject: row.subject,
                revision: row.revision,
                parent: row.parent,
                account: row.account,
                summary: row.summary,
                expires: Instant::now() + Duration::from_secs(row.expires_unix - now_unix),
                principal: Principal {
                    kind: principal_kind_parse(&kind_s),
                    id,
                    display_name,
                },
                cancel: CancellationToken::new(),
                remote: None,
                via: row.via,
                issued_unix: row.issued_unix,
                day: row.day,
            },
        );
        for sturdy in row.sturdy {
            self.sturdy.insert(sturdy, token.to_string());
        }
        Some(row.revision)
    }

    /// Revoke every grant held for an application `registered` does not
    /// accept: one removed, or given by configuration last run and not this
    /// one. Called once applications, declarations and grants are restored;
    /// answers once the revocations are durable.
    pub async fn revoke_unregistered(
        this: &Arc<Mutex<Self>>,
        registered: impl Fn(&str) -> bool,
    ) -> Result<usize, String> {
        let (count, flush) = {
            let mut me = lock_store(this);
            let mark = me.write_mark();
            let orphans: Vec<String> = me
                .grants
                .iter()
                .filter(|(_, g)| g.app.as_deref().is_some_and(|a| !registered(a)))
                .map(|(t, _)| t.clone())
                .collect();
            let mut count = 0;
            for token in orphans {
                if me.revoke(&token) {
                    count += 1;
                }
            }
            (count, me.writes_since(mark))
        };
        flush.await.map(|()| count)
    }

    /// Write (or rewrite) a grant's durable row, in order behind every
    /// earlier write.
    fn persist_grant(&self, token: &str) {
        let Some(writer) = &self.writer else { return };
        let Some(grant) = self.grants.get(token) else {
            return;
        };
        let remaining = grant.expires.saturating_duration_since(Instant::now());
        let row = DurableGrant {
            kind: grant.kind.to_json(),
            scope: grant.scope.clone(),
            parent: grant.parent.clone(),
            summary: grant.summary.clone(),
            expires_unix: unix_now().saturating_add(remaining.as_secs()),
            principal: (
                principal_kind_str(grant.principal.kind).to_string(),
                grant.principal.id.clone(),
                grant.principal.display_name.clone(),
            ),
            sturdy: self
                .sturdy
                .iter()
                .filter(|(_, t)| t.as_str() == token)
                .map(|(s, _)| s.clone())
                .collect(),
            via: grant.via.clone(),
            app: grant.app.clone(),
            subject: grant.subject.clone(),
            revision: grant.revision,
            counters: grant
                .instance
                .as_ref()
                .and_then(|id| self.membranes.counters(&grant.kind.env_key(), id))
                .unwrap_or_default(),
            account: grant.account.clone(),
            issued_unix: grant.issued_unix,
            day: grant.day,
        };
        let Ok(json) = serde_json::to_vec(&row) else {
            return;
        };
        writer.set(format!("grant:{token}"), json);
    }

    /// Write the durable rows of a grant and of every grant it was narrowed
    /// from (those that persist), so their counters as they stand now
    /// survive a restart. The membrane advances every ancestor's counters
    /// with a child's spend, so a charge on a child changes each of those
    /// rows. Called when a charge is final (an inference settlement), not
    /// per admission: one write per row per completion.
    pub fn persist_counters(&self, token: &str) {
        let mut at = Some(token.to_string());
        while let Some(t) = at {
            if self.persists(&t) {
                self.persist_grant(&t);
            }
            // An approval's budget is above the root: written whether or not
            // the grants under it persist, since a re-request after a
            // restart continues from it.
            if let Some(key) = self.grants.get(&t).and_then(|g| g.account.as_deref()) {
                self.persist_account(key);
            }
            at = self.grants.get(&t).and_then(|g| g.parent.clone());
        }
    }

    /// Write an approval's budget row, in order behind every earlier write.
    fn persist_account(&self, key: &str) {
        let Some(writer) = &self.writer else { return };
        let Some(account) = self.accounts.get(key) else {
            return;
        };
        let row = DurableAccount {
            tag: account.tag.clone(),
            scope: account.scope.clone(),
            counters: self
                .membranes
                .counters(&account.tag, &account.instance)
                .unwrap_or_default(),
        };
        let Ok(json) = serde_json::to_vec(&row) else {
            return;
        };
        writer.set(format!("account:{key}"), json);
    }

    /// Drop the durable rows of revoked grants (every one, persisted or not:
    /// a delete of an absent row is harmless, and this way none is missed).
    fn unpersist(&self, tokens: Vec<String>) {
        let Some(writer) = &self.writer else { return };
        for token in tokens {
            writer.delete(format!("grant:{token}"));
        }
    }

    /// Admit one call on a grant: the grant must be live, and its `allow`
    /// clause must hold for `call` (with `call.method`, `call.args.*`,
    /// `caller.*` and `state.*` bound). On admission the instance's counters
    /// advance. A denial carries the scope rendered as sentences, after
    /// [`SPENT`] when the call would have been admitted had nothing been
    /// spent.
    pub fn admit(&mut self, token: &str, call: AdmitCall) -> Result<(), Denied> {
        let (tag, instance) = {
            let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
            if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
                return Err(Denied::Revoked);
            }
            if grant.opaque {
                return Err(opaque_denied());
            }
            if grant.instance.is_none() && !is_unrestricted(&grant.scope) {
                return Err(no_environment(&grant.kind.env_key()));
            }
            (grant.kind.env_key(), grant.instance.clone())
        };
        // No environment and an unrestricted scope: a plain grant.
        let Some(id) = instance else { return Ok(()) };
        match self.membranes.admit(&tag, &id, &call) {
            Ok(()) => Ok(()),
            Err(ezcap::CapabilityError::Denied(sentences)) => {
                // The refusal path only: one more evaluation, to tell a
                // spent budget from any other clause.
                if self.membranes.admits_unspent(&tag, &id, &call) {
                    Err(Denied::OutOfScope(format!("{SPENT}{sentences}")))
                } else {
                    Err(Denied::OutOfScope(sentences))
                }
            }
            Err(ezcap::CapabilityError::Unavailable) => Err(Denied::Revoked),
        }
    }

    /// The grant-level check (`when`) for a capability whose per-call gate does
    /// not yet carry the call's arguments (the filesystem passthrough's
    /// `gate.authorize(grant)`): live, and `when` holds with nothing bound.
    pub fn admit_grant(&self, token: &str) -> Result<(), Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        if grant.opaque {
            return Err(opaque_denied());
        }
        let Some(id) = &grant.instance else {
            return if is_unrestricted(&grant.scope) {
                Ok(())
            } else {
                Err(no_environment(&grant.kind.env_key()))
            };
        };
        if self.membranes.admit_event(&grant.kind.env_key(), id) {
            Ok(())
        } else {
            Err(Denied::OutOfScope(ezcap::profile::render_line(
                &grant.scope.when,
            )))
        }
    }

    /// Pledge-style self-narrowing: a child grant over the same provider
    /// parameters, principal and expiry, whose scope is the parent's conjoined
    /// with `extra`. Revoking the parent revokes the child (its cancellation is
    /// a child token of the parent's), and the membrane cascades likewise.
    pub fn narrow_grant(&mut self, token: &str, extra: Narrowing) -> Result<String, Denied> {
        // A child of an anonymous connection's grant counts against that
        // connection (second host review, 4).
        let conn = self.root_connection(token);
        self.narrow_grant_as(token, extra, None, None, conn)
    }

    /// The connection an anonymous caller's grant lineage was issued on:
    /// its root's.
    fn root_connection(&self, token: &str) -> Option<u64> {
        let mut at = token.to_string();
        for _ in 0..=MAX_LINEAGE_DEPTH {
            if let Some(conn) = self.anonymous_on.get(&at) {
                return Some(*conn);
            }
            at = self.grants.get(&at).and_then(|g| g.parent.clone())?;
        }
        None
    }

    /// [`GrantStore::narrow_grant`] for a different holder and a shorter life:
    /// what redeeming a certificate does. `None` keeps the parent's.
    fn narrow_grant_as(
        &mut self,
        token: &str,
        extra: Narrowing,
        holder: Option<Holder>,
        until: Option<Instant>,
        anonymous_connection: Option<u64>,
    ) -> Result<String, Denied> {
        let extra = canonical_narrowing(&extra)?;
        let now = Instant::now();
        let children = self
            .grants
            .values()
            .filter(|g| g.parent.as_deref() == Some(token))
            .filter(|g| g.expires > now && !g.cancel.is_cancelled())
            .count();
        if children >= MAX_CHILDREN_PER_GRANT {
            return Err(Denied::Quota);
        }
        if let Some(conn) = anonymous_connection {
            self.within_connection_quota(conn)?;
        }
        if self.depth_of(token) >= MAX_LINEAGE_DEPTH {
            return Err(Denied::Unsupported(format!(
                "too deep: a grant is narrowed at most {MAX_LINEAGE_DEPTH} times below its root"
            )));
        }
        let (kind, scope, instance, opaque, holder, expires, cancel, via, remote) = {
            let parent = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
            if parent.expires <= Instant::now() || parent.cancel.is_cancelled() {
                return Err(Denied::Revoked);
            }
            (
                parent.kind.clone(),
                parent.scope.narrowed(&extra),
                parent.instance.clone(),
                parent.opaque,
                holder.unwrap_or_else(|| Holder {
                    principal: parent.principal.clone(),
                    app: parent.app.clone(),
                    subject: parent.subject.clone(),
                }),
                until.map_or(parent.expires, |u| u.min(parent.expires)),
                parent.cancel.child_token(),
                parent.via.clone(),
                // A child of a grant held at another broker is held there too:
                // its calls forward like the parent's. Without this, narrowing
                // or redeeming a proxy would yield a token the providers run
                // *locally*, executing the remote's pinned program or opening
                // its paths on this machine, which nobody here consented to.
                parent.remote.clone(),
            )
        };
        self.within_quota(&holder.principal)?;
        let tag = kind.env_key();
        let tag = tag.as_str();
        let instance = match instance {
            Some(parent_id) => Some(
                self.membranes
                    .narrow(tag, &parent_id, &extra)
                    .map_err(|e| Denied::InvalidScope(e.to_string()))?,
            ),
            None if opaque => {
                opaque_scope_ok(&scope).map_err(Denied::InvalidScope)?;
                None
            }
            None if is_unrestricted(&scope) => None,
            None => {
                return Err(Denied::InvalidScope(format!(
                    "no admission environment for `{tag}` capabilities"
                )));
            }
        };
        let summary = summarize_scoped(&kind, &scope);
        let child = mint_token();
        let app_held = holder.app.is_some();
        self.grants.insert(
            child.clone(),
            Grant {
                kind,
                scope,
                instance,
                opaque,
                app: holder.app,
                subject: holder.subject,
                revision: 0,
                parent: Some(token.to_string()),
                account: None,
                summary,
                expires,
                principal: holder.principal,
                cancel,
                remote,
                via,
                issued_unix: unix_now(),
                day: None,
            },
        );
        if app_held {
            self.record(&child);
            self.persist_grant(&child);
        }
        if let Some(conn) = anonymous_connection {
            self.anonymous_on.insert(child.clone(), conn);
        }
        Ok(child)
    }

    /// This broker's public key.
    pub fn identity(&self) -> ezcap::PublicKey {
        self.identity.public()
    }

    /// Sign `domain ‖ parts…` with this broker's key: the daemon's half of
    /// an application handshake (see [`crate::applications`]).
    pub fn sign_message(&self, domain: &[u8], parts: &[&[u8]]) -> [u8; 64] {
        self.identity.sign_message(domain, parts)
    }

    /// Install the daemon's persisted signing key (certificates issued before
    /// this call were signed by the ephemeral one and will not redeem).
    pub fn set_identity(&mut self, identity: Keypair) {
        self.identity = identity;
    }

    /// Issue a certificate on `token`: a sturdy reference bound to `audience`,
    /// good for `ttl` (capped at the grant's remaining life), narrowed by
    /// `extra`, signed by this broker. See `broker.wit`.
    pub fn certify(
        &mut self,
        token: &str,
        audience: Audience,
        ttl: Duration,
        extra: Narrowing,
    ) -> Result<String, Denied> {
        let (kind, scope, remaining) = {
            let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
            let now = Instant::now();
            if grant.expires <= now || grant.cancel.is_cancelled() {
                return Err(Denied::Revoked);
            }
            (grant.kind.clone(), grant.scope.clone(), grant.expires - now)
        };
        // The chain's clauses must compile against the kind now, so a holder
        // learns of a bad clause when sharing rather than the recipient when
        // redeeming; and the clause signed into the certificate is the
        // canonical one.
        let extra = canonical_narrowing(&extra)?;
        self.check_scope(&kind, &scope.narrowed(&extra))
            .map_err(Denied::InvalidScope)?;
        let ttl = ttl.min(remaining);
        let expires = unix_now().saturating_add(ttl.as_secs().max(1));
        let sturdy = mint_token();
        self.sturdy.insert(sturdy.clone(), token.to_string());
        // A certified grant outlives the daemon: its certificates may be
        // redeemed after a restart.
        self.persist_grant(token);
        Ok(Certificate::issue(&self.identity, sturdy, audience, expires, extra).encode())
    }

    /// Redeem a certificate presented by `presented` (what the transport
    /// proved) for `holder`: a grant narrowed by the chain, living no longer
    /// than the certificate or its source grant.
    pub fn redeem(
        &mut self,
        cert: &str,
        presented: &Presented,
        holder: Holder,
    ) -> Result<String, Denied> {
        self.redeem_on(cert, presented, holder, None)
    }

    /// [`GrantStore::redeem`] for an anonymous caller on `anonymous_connection`,
    /// whose share the redeemed grant counts against (second host review, 4).
    pub fn redeem_on(
        &mut self,
        cert: &str,
        presented: &Presented,
        holder: Holder,
        anonymous_connection: Option<u64>,
    ) -> Result<String, Denied> {
        let cert = Certificate::decode(cert).map_err(|e| {
            tracing::info!(error = %e, "certificate refused");
            Denied::NotAuthorized
        })?;
        let verified = cert.verify(unix_now()).map_err(|e| {
            tracing::info!(error = %e, "certificate refused");
            match e {
                ezcap::CertError::Expired => Denied::Revoked,
                _ => Denied::NotAuthorized,
            }
        })?;
        verified
            .admits(&self.identity.public(), presented)
            .map_err(|e| {
                tracing::info!(error = %e, "certificate refused");
                Denied::NotAuthorized
            })?;
        let token = self
            .sturdy
            .get(&verified.instance)
            .cloned()
            .ok_or(Denied::Revoked)?;
        let until =
            Instant::now() + Duration::from_secs(verified.expires.saturating_sub(unix_now()));
        self.narrow_grant_as(
            &token,
            verified.narrowing,
            Some(holder),
            Some(until),
            anonymous_connection,
        )
    }

    /// The capability gate: confirm a presented `token` is live and authorises
    /// `kind_ok`. Unknown ⇒ `not-authorized`; lapsed ⇒ `revoked`; wrong kind ⇒
    /// `not-authorized`. A capability calls this before doing anything.
    pub fn validate(&self, token: &str, kind_ok: impl Fn(&K) -> bool) -> Result<(), Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        if grant.expires <= Instant::now() || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        if !kind_ok(&grant.kind) {
            return Err(Denied::NotAuthorized);
        }
        Ok(())
    }

    /// [`GrantStore::issue_scoped`] with the components the human chose to
    /// provide the grant through, outermost first.
    pub fn issue_scoped_via(
        &mut self,
        kind: K,
        scope: EzScope,
        summary: String,
        ttl: Duration,
        principal: Principal,
        via: Vec<String>,
    ) -> Result<String, Denied> {
        self.issue_for(kind, scope, summary, ttl, Holder::principal(principal), via)
    }

    /// The components a grant is provided through, outermost first; empty
    /// for the native implementation alone.
    /// Whether `token` is a live grant held by `holder`: the same principal
    /// kind and id, application and subject.
    pub fn held_by(&self, token: &str, holder: &Holder) -> bool {
        self.grants.get(token).is_some_and(|g| {
            g.expires > Instant::now() && !g.cancel.is_cancelled() && holder.holds(g)
        })
    }

    /// The kind a live grant was issued for.
    pub fn kind_of(&self, token: &str) -> Option<K>
    where
        K: Clone,
    {
        self.grants.get(token).map(|g| g.kind.clone())
    }

    /// The principal a live grant is held by (kind and id decide; the
    /// display name is for people): what a component's per-holder state is
    /// keyed by.
    pub fn principal_of_grant(&self, token: &str) -> Option<Principal> {
        self.grants
            .get(token)
            .filter(|g| g.expires > Instant::now() && !g.cancel.is_cancelled())
            .map(|g| g.principal.clone())
    }

    pub fn via_of(&self, token: &str) -> Vec<String> {
        self.grants
            .get(token)
            .map(|g| g.via.clone())
            .unwrap_or_default()
    }

    /// Hold a grant another broker issued to this daemon, on `holder`'s
    /// behalf: a local token whose calls the providers forward to `remote`.
    /// The remote's scope is minted locally too, so admission here mirrors
    /// what the issuer will enforce.
    pub fn adopt_remote(
        &mut self,
        kind: K,
        scope: EzScope,
        summary: String,
        ttl: Duration,
        holder: Holder,
        remote: Remote,
    ) -> Result<String, Denied> {
        let token = self.issue_for(kind, scope, summary, ttl, holder, Vec::new())?;
        if let Some(grant) = self.grants.get_mut(&token) {
            grant.remote = Some(remote);
        }
        Ok(token)
    }

    /// Where a token's calls go, if it proxies a remote grant.
    pub fn remote_of(&self, token: &str) -> Option<Remote> {
        self.grants.get(token).and_then(|g| g.remote.clone())
    }

    /// What a live token is: its kind, scope, remaining life and summary.
    pub fn inspect(&self, token: &str) -> Result<(K, EzScope, Duration, String), Denied> {
        let grant = self.grants.get(token).ok_or(Denied::NotAuthorized)?;
        let now = Instant::now();
        if grant.expires <= now || grant.cancel.is_cancelled() {
            return Err(Denied::Revoked);
        }
        Ok((
            grant.kind.clone(),
            grant.scope.clone(),
            grant.expires.saturating_duration_since(now),
            grant.summary.clone(),
        ))
    }

    /// Where peers reach this broker (`iroh:<identity>?addr=…`), set by the
    /// daemon once its peer transport is up.
    pub fn locator(&self) -> String {
        self.locator
            .clone()
            .unwrap_or_else(|| format!("iroh:{}", self.identity.public()))
    }

    pub fn set_locator(&mut self, locator: String) {
        self.locator = Some(locator);
    }

    /// Advance a host-defined counter (`tokens`, `day_tokens`) on a grant's
    /// membrane instance after a call, so later `allow` evaluations see it.
    pub fn charge(&mut self, token: &str, counter: &str, amount: i64) {
        if let Some(grant) = self.grants.get(token) {
            if let Some(id) = &grant.instance {
                self.membranes
                    .charge(&grant.kind.env_key(), id, counter, amount);
            }
        }
    }

    /// Set a host-kept counter (`day_tokens`, a provider's spend today) on a
    /// grant's instance and its ancestors, so the next `allow` evaluation on
    /// any of them sees that figure rather than a sum of their own use.
    pub fn set_counter(&mut self, token: &str, counter: &str, value: i64) {
        if let Some(grant) = self.grants.get(token) {
            if let Some(id) = &grant.instance {
                self.membranes
                    .set_counter(&grant.kind.env_key(), id, counter, value);
            }
        }
    }

    /// [`GrantStore::set_counter`] for a figure that belongs to one UTC
    /// `day` (`day_tokens`): also records the day on the grant and the
    /// grants it was narrowed from (whose instances the figure is set on
    /// too), so the operator's listing says which day the figure is for.
    pub fn set_day_counter(&mut self, token: &str, counter: &str, value: i64, day: i64) {
        self.set_counter(token, counter, value);
        let mut at = Some(token.to_string());
        while let Some(t) = at {
            at = match self.grants.get_mut(&t) {
                Some(g) => {
                    g.day = Some(day);
                    g.parent.clone()
                }
                None => None,
            };
        }
    }

    /// A counter's current value on a grant's instance.
    pub fn counter(&self, token: &str, counter: &str) -> Option<i64> {
        let grant = self.grants.get(token)?;
        let id = grant.instance.as_ref()?;
        self.membranes.counter(&grant.kind.env_key(), id, counter)
    }

    /// Every live grant, projected for the app's audit view (the native tray/window).
    pub fn active_grants(&self) -> Vec<GrantView> {
        let now = Instant::now();
        self.grants
            .iter()
            .filter(|(_, g)| g.expires > now)
            .map(|(id, g)| GrantView {
                id: id.clone(),
                holder: principal_label(&g.principal),
                summary: g.summary.clone(),
                via: g.via.clone(),
                icon: crate::capabilities::icon_for(g.kind.tag()).to_string(),
                expires_in_secs: g.expires.saturating_duration_since(now).as_secs(),
                forever: lapses_never(g.expires),
                app: g.app.clone(),
                subject: g.subject.clone(),
                kind: g.kind.path(),
                scope: ScopeText::of(&g.scope),
                scope_cel: g.scope.clone(),
                opaque: g.opaque,
                handle: grant_handle(id),
                parent: g.parent.clone(),
                parent_handle: g.parent.as_deref().map(grant_handle),
                counters: g
                    .instance
                    .as_ref()
                    .and_then(|i| self.membranes.counters(&g.kind.env_key(), i))
                    .unwrap_or_default()
                    .into_iter()
                    .collect(),
                day: g.day,
                issued_unix: (g.issued_unix != 0).then_some(g.issued_unix),
            })
            .collect()
    }

    /// Revoke a grant by id (the app's "Revoke" button). Fires the grant's signal so
    /// any live streaming session tears down, then drops it. Returns whether one was live.
    pub fn revoke(&mut self, id: &str) -> bool {
        match self.grants.remove(id) {
            Some(grant) => {
                let mut logged: Vec<(String, String)> = grant
                    .app
                    .iter()
                    .map(|app| (app.clone(), id.to_string()))
                    .collect();
                grant.cancel.cancel();
                if let Some(instance) = &grant.instance {
                    self.membranes.revoke(&grant.kind.env_key(), instance);
                }
                // Everything narrowed from it goes too (their cancel tokens are
                // children of this one and have already fired).
                let mut removed = vec![id.to_string()];
                let mut gone = vec![id.to_string()];
                while let Some(parent) = gone.pop() {
                    let children: Vec<String> = self
                        .grants
                        .iter()
                        .filter(|(_, g)| g.parent.as_deref() == Some(parent.as_str()))
                        .map(|(t, _)| t.clone())
                        .collect();
                    for child in children {
                        if let Some(g) = self.grants.remove(&child) {
                            if let Some(app) = g.app {
                                logged.push((app, child.clone()));
                            }
                        }
                        removed.push(child.clone());
                        gone.push(child);
                    }
                }
                // Certificates on a revoked grant are void: forget their references.
                let grants = &self.grants;
                self.sturdy.retain(|_, token| grants.contains_key(token));
                self.unpersist(removed);
                for (app, token) in logged {
                    self.record_revoked(&app, &token);
                }
                true
            }
            None => false,
        }
    }

    /// The revocation signal for a live grant — a streaming capability awaits it at
    /// session start to end its stream + release its resource on revoke/expiry.
    pub fn revocation(&self, token: &str) -> Option<Revocation> {
        self.grants.get(token).map(|g| Revocation {
            cancel: g.cancel.clone(),
            expires: g.expires,
        })
    }

    /// The origin a live grant is bound to (`None` for a non-browser peer: no
    /// pairing to forget) with the capability it is for — its kind's durable
    /// form and its scope — so revoking it can also forget the site's durable
    /// pairing covering that capability.
    pub fn grant_target(&self, id: &str) -> Option<(Option<String>, serde_json::Value, EzScope)> {
        self.grants.get(id).map(|g| {
            let origin = match g.principal.kind {
                PrincipalKind::WebOrigin => Some(g.principal.id.clone()),
                _ => None,
            };
            (origin, g.kind.to_json(), g.scope.clone())
        })
    }
}

/// Revoke a grant AND forget the site's durable pairing covering that capability, so
/// the origin must re-consent instead of silently re-pairing on its next request. This
/// is what the consent app's "Revoke" button should do — otherwise revocation only
/// drops the live token and a remembered site re-acquires the grant on the next page
/// load. Returns whether a grant was live, once the revocation is durable,
/// or the write's failure.
pub async fn revoke_and_unpair<K: GrantKind>(
    grants: &Arc<Mutex<GrantStore<K>>>,
    pairings: &Arc<Mutex<Pairings>>,
    id: &str,
) -> Result<bool, String> {
    let (revoked, flush) = {
        let mut g = lock_store(grants);
        let mark = g.write_mark();
        let target = g.grant_target(id);
        let revoked = g.revoke(id);
        if let Some((Some(origin), want, scope)) = target {
            pairings
                .lock()
                .unwrap()
                .revoke_capability(&origin, &want, &scope);
        }
        (revoked, g.writes_since(mark))
    };
    // The grant is gone either way; a failed write means it would come
    // back at a restart, which the caller must hear.
    flush.await.map(|()| revoked)
}

/// Narrow a grant in place (the tray's "narrow"): [`GrantStore::rescope`],
/// and for a web origin's grant, forget the pairing that covers it, as
/// revoking does. Otherwise the origin's next request would present the
/// pairing for the wider scope and be issued it again without anyone being
/// asked. Answers once the change is durable.
pub async fn rescope_and_unpair<K: GrantKind>(
    grants: &Arc<Mutex<GrantStore<K>>>,
    pairings: &Arc<Mutex<Pairings>>,
    id: &str,
    extra: &Narrowing,
) -> Result<(), Denied> {
    let flush = {
        let mut g = lock_store(grants);
        let mark = g.write_mark();
        let target = g.grant_target(id);
        g.rescope(id, extra)?;
        if let Some((Some(origin), want, scope)) = target {
            pairings
                .lock()
                .unwrap()
                .revoke_capability(&origin, &want, &scope);
        }
        g.writes_since(mark)
    };
    flush.await.map_err(|e| not_persisted(&e))
}

/// What admitting a call on an opaque grant answers: its clauses run over
/// an environment only its application has.
fn opaque_denied() -> Denied {
    Denied::Unsupported(
        "this grant is scoped by its application, which admits its calls".to_string(),
    )
}

/// What admitting a call on a restricted grant with no environment answers.
fn no_environment(key: &str) -> Denied {
    Denied::Unsupported(format!("no admission environment for `{key}` capabilities"))
}

/// Where broker state (pairings, hosts) persists. The store is the durable
/// home: one JSON blob per key under the `broker` owner of the generic state
/// table, like any capability's state. A JSON file is the legacy form, read
/// once and imported when a store is attached ([`Pairings::restore`]).
#[derive(Clone)]
enum Persist {
    /// In memory only (tests).
    None,
    /// The legacy dotfile, written with owner-only permissions.
    File(PathBuf),
    /// The daemon's store, through one task ([`Persist::store`]).
    Store(tokio::sync::mpsc::UnboundedSender<String>),
}

impl Persist {
    /// `key` under the store's `broker` owner, written by one task in the
    /// order the changes were made. With a task per change, a pairing just
    /// forgotten could be written over by the change before it, and be back
    /// at the next start.
    fn store(store: crate::store::Store, key: &'static str) -> Self {
        let (tx, mut changes) = tokio::sync::mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(mut json) = changes.recv().await {
                // Each is the whole value: only the last of a burst matters.
                while let Ok(newer) = changes.try_recv() {
                    json = newer;
                }
                if let Err(err) = store.state_set("broker", key, json.as_bytes()).await {
                    tracing::warn!(?err, key, "failed to persist to the store");
                }
            }
        });
        Persist::Store(tx)
    }

    fn save(&self, json: String, what: &'static str) {
        match self {
            Persist::None => {}
            Persist::File(path) => write_private(path, &json, what),
            // Closed only when the runtime is gone, and the daemon with it.
            Persist::Store(changes) => {
                if changes.send(json).is_err() {
                    tracing::warn!(what, "not persisted: the daemon is stopping");
                }
            }
        }
    }

    /// The legacy file this backend reads from, if it is one.
    fn legacy_file(&self) -> Option<&PathBuf> {
        match self {
            Persist::File(p) => Some(p),
            _ => None,
        }
    }
}

/// Load `key` from the store's `broker` owner as JSON, else import the legacy
/// file (deleting it once the import is stored: it held bearer secrets in
/// plain text), else `T::default()`.
async fn restore_json<T: serde::de::DeserializeOwned + Serialize + Default>(
    store: &crate::store::Store,
    key: &'static str,
    legacy: Option<&PathBuf>,
) -> T {
    match store.state_get("broker", key).await {
        Ok(Some(bytes)) => match serde_json::from_slice(&bytes) {
            Ok(v) => return v,
            Err(err) => tracing::warn!(?err, key, "stored broker state is malformed; ignoring"),
        },
        Ok(None) => {}
        Err(err) => tracing::warn!(?err, key, "could not read broker state"),
    }
    if let Some(path) = legacy {
        if let Some(v) = std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<T>(&s).ok())
        {
            match serde_json::to_vec(&v) {
                Ok(json) => match store.state_set("broker", key, &json).await {
                    Ok(()) => {
                        if let Err(err) = std::fs::remove_file(path) {
                            tracing::warn!(?err, path = %path.display(), "imported into the store, but could not remove the legacy file");
                        } else {
                            tracing::info!(path = %path.display(), key, "imported into the store; legacy file removed");
                        }
                        return v;
                    }
                    Err(err) => tracing::warn!(?err, key, "could not import into the store"),
                },
                Err(err) => tracing::warn!(?err, key, "could not serialise for import"),
            }
            return v;
        }
    }
    T::default()
}

/// Durable, per-origin trust: a page that proves it holds the key an
/// approval was remembered for skips the consent prompt for the
/// **capabilities** that key was approved for ([`Pairings::proved`]; mission
/// 11, E(b)). A pairing
/// covers each approved capability by identity — the want as it was approved
/// (its canonical parameters: the program resolved to an absolute path, the
/// roots and rights, the interface with its provider hash and source) together
/// with the approved scope — and a later request is covered only when its want
/// is that capability and its scope's canonical text is the approved one's,
/// byte for byte (see `Approved::covers`; a narrower scope prompts, by
/// design). So an origin paired for
/// `process(/usr/bin/rust-analyzer --stdio)` still prompts for
/// `process(/bin/rm …)`, and one paired for a scoped grant prompts for a wider
/// one.
///
/// **What a pairing is.** Not a secret on the wire: it was one, a bearer
/// string the page sent in its first `request` to whatever answered on the
/// port, and anyone who heard it could say it again. Now the page keeps an
/// Ed25519 key for *this daemon* (non-extractable, in origin-partitioned
/// storage) and each request carries a fresh signature by it
/// ([`pairing_proof`] spells the bytes). What is recorded here is the public
/// key, with the origin and the capabilities it covers.
pub struct Pairings {
    /// The approvals each page key holds, by the key's text.
    by_key: HashMap<String, Pairing>,
    /// The proofs already used, each until it is too old to be taken
    /// again: `(page key, nonce)`, with the time the proof named and the
    /// origin it came from (whose share of the table it counts against).
    used: HashMap<(String, [u8; PROOF_NONCE]), (u64, String)>,
    /// The latest time a proof was judged at, in milliseconds since the
    /// epoch: the clock proofs are held to. It never goes back, so setting
    /// the machine's clock back does not make a used proof fresh again.
    latest_ms: u64,
    /// Where pairings persist across restarts.
    persist: Persist,
}

/// The row pairings persist under in the daemon's store. Not the row
/// bearer secrets were kept in (`pairings`): an older daemon reading this
/// one's rows as its own would take a public key for a secret.
const PAIRING_KEYS: &str = "pairing-keys";

/// The domain a page's pairing signature is made under.
pub const PAIRING_DOMAIN: &[u8] = b"icanhaz-pairing-proof-v1";

/// How old the time a proof names may be by the daemon's clock. The page
/// and the daemon read one clock (a page is served on loopback only), so
/// this is how long a proof that never reached the daemon stays usable by
/// whoever was sent it instead.
pub const PROOF_WINDOW: Duration = Duration::from_secs(30);

/// How far *ahead* of the daemon's clock a proof may be dated: nothing to
/// speak of, since the two read one clock. A signer that could date a
/// proof thirty seconds ahead had it for sixty (host review 25, finding 8).
pub const PROOF_AHEAD: Duration = Duration::from_secs(2);

/// The random bytes that make each proof its own.
pub const PROOF_NONCE: usize = 16;

/// How many used proofs are remembered at once. Each is forgotten when it
/// is too old to be taken anyway; with this many still fresh, no further
/// proof is taken until some age out (the request is asked at the tray
/// instead), so remembering them cannot grow the daemon.
const MAX_USED_PROOFS: usize = 4096;

/// How many of them one origin may hold. A proof by any key that verifies
/// is remembered as used (a key is paired only later, at an approval, and
/// its proof must not be good a second time then), so without a share an
/// origin with throwaway keys filled the whole table and no other page's
/// proof was taken until they aged out (host review 25, finding 6). A page
/// asks a few times a minute; past its share its own proofs go unheard.
const MAX_USED_PROOFS_PER_ORIGIN: usize = 64;

/// What `grant.pairing` says when the approval was remembered for the key
/// that asked. A marker, not a secret: saying it proves nothing.
pub const PAIRED: &str = "paired";

/// The proof a page presents in `request`'s `pairing` field: that this
/// request is from the holder of `key`, made for the daemon whose identity
/// is `daemon`, from `origin`, at `at`.
///
/// ```text
/// v1.<page public key>.<milliseconds since the epoch>.<nonce>.<signature>
/// ```
///
/// (base64url without padding, as keys are written everywhere). The
/// signature is over [`PAIRING_DOMAIN`], then four fields of fixed width,
/// so no two readings share a spelling: the daemon's identity as text (43
/// bytes), the SHA-256 of the origin, the time as eight big-endian bytes,
/// the nonce. The web client makes the same bytes with WebCrypto; this is
/// for a test or a native program standing in for a page.
pub fn pairing_proof(
    key: &Keypair,
    daemon: &ezcap::PublicKey,
    origin: &str,
    at: std::time::SystemTime,
    nonce: [u8; PROOF_NONCE],
) -> String {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let at_ms = unix_ms(at);
    let signature = key.sign_message(
        PAIRING_DOMAIN,
        &proof_fields(daemon, origin, at_ms, &nonce)
            .iter()
            .map(Vec::as_slice)
            .collect::<Vec<_>>(),
    );
    format!(
        "v1.{}.{at_ms}.{}.{}",
        key.public(),
        b64.encode(nonce),
        b64.encode(signature)
    )
}

/// The four signed fields of a pairing proof (see [`pairing_proof`]).
fn proof_fields(
    daemon: &ezcap::PublicKey,
    origin: &str,
    at_ms: u64,
    nonce: &[u8; PROOF_NONCE],
) -> [Vec<u8>; 4] {
    use sha2::{Digest, Sha256};
    [
        daemon.to_string().into_bytes(),
        Sha256::digest(origin.as_bytes()).to_vec(),
        at_ms.to_be_bytes().to_vec(),
        nonce.to_vec(),
    ]
}

/// `at` in milliseconds since the epoch (0 for a time before it, which no
/// proof is fresh against).
fn unix_ms(at: std::time::SystemTime) -> u64 {
    at.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or_default()
}

#[derive(Serialize, Deserialize)]
struct Pairing {
    origin: String,
    /// The capabilities this pairing covers.
    approved: Vec<Approved>,
}

/// One capability a pairing covers: the want as approved, in the durable form
/// [`GrantKind::to_json`] gives (canonical parameters), and the scope it was
/// approved with.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct Approved {
    /// The key the want's environment lives under ([`GrantKind::env_key`]): its
    /// tag, or the interface for a component kind. For the app's "Sites" view.
    kind: String,
    want: serde_json::Value,
    scope: EzScope,
}

impl Approved {
    /// Whether a request for `want` under `scope` is covered by this
    /// approval: the same want, and the scope's canonical text
    /// byte-identical to the approved scope's. Nothing else skips consent,
    /// not even a scope provably narrower: the maintainer's decision after
    /// the second host review, which found a consent bypass in deciding
    /// containment (B1, `-0.0` equal to `0.0`). A decision that a person's
    /// consent may be skipped rests on equality of what they were shown,
    /// never on a proof about meaning. (Narrowing a *held* grant needs no
    /// consent anyway: the daemon builds it as `(held) && (extra)`.)
    fn covers(&self, want: &serde_json::Value, scope: &EzScope) -> bool {
        self.want == *want
            && matches!(
                (self.scope.canonical(), scope.canonical()),
                (Ok(approved), Ok(asked)) if approved == asked
            )
    }

    /// Whether forgetting this approval is due when a grant for `want`
    /// under `scope` is revoked or narrowed: it covers it, or its scope
    /// contains it. Forgetting more trust than strictly needed is safe, so
    /// containment may decide here; it never decides to skip consent.
    fn relates(&self, want: &serde_json::Value, scope: &EzScope) -> bool {
        self.covers(want, scope) || (self.want == *want && self.scope.contains(scope))
    }
}

impl Pairings {
    /// No pairing yet, persisting nowhere.
    fn empty() -> Self {
        Self {
            by_key: HashMap::new(),
            used: HashMap::new(),
            latest_ms: 0,
            persist: Persist::None,
        }
    }

    /// In-memory only (tests, or a daemon told not to persist).
    pub fn shared() -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self::empty()))
    }

    /// The pairings of a daemon whose legacy JSON file is `path`: none, and
    /// in memory until [`Pairings::restore`] attaches the store.
    ///
    /// The file is where a daemon from before mission 11 kept bearer
    /// secrets. Nothing in it is a pairing any more (E(b)), and left in
    /// place it would be one again to an older daemon started on the same
    /// home: it is removed. A file at `path` that does not read as that
    /// one is left alone.
    pub fn load(path: PathBuf) -> Arc<Mutex<Self>> {
        // Looked at before it is removed: the path is whatever
        // `ICANHAZ_PAIRINGS` names, and only a file that reads as what an
        // older daemon wrote there (its pairings, by secret) is that file.
        // Any JSON object: an older daemon's file may not read as today's
        // rows, and its keys are bearer secrets all the same (host review
        // 25, finding 10). Anything else at the path is not that file.
        let legacy = std::fs::read_to_string(&path).ok().map(|text| {
            serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&text).is_ok()
        });
        match legacy {
            Some(true) => match std::fs::remove_file(&path) {
                Ok(()) => tracing::info!(
                    path = %path.display(),
                    "removed the bearer pairings an older daemon stored: pages are asked again"
                ),
                Err(err) => tracing::warn!(
                    ?err,
                    path = %path.display(),
                    "could not remove the bearer pairings an older daemon stored"
                ),
            },
            Some(false) => tracing::warn!(
                path = %path.display(),
                "not a pairings file of an older daemon: left as it is"
            ),
            // Nothing there (or nothing this daemon can read).
            None => {}
        }
        Self::shared()
    }

    /// Attach the daemon's store: pairings come from its
    /// `broker/pairing-keys` row from now on and every change persists
    /// there. The row an older daemon kept bearer secrets in
    /// (`broker/pairings`) is deleted, for the reason [`Pairings::load`]
    /// gives.
    ///
    /// An error when that row cannot be deleted (tried three times): the
    /// daemon does not start serving over bearer secrets it could not
    /// remove, which an older daemon on the same store would take up again.
    pub async fn restore(
        this: &Arc<Mutex<Self>>,
        store: &crate::store::Store,
    ) -> anyhow::Result<()> {
        let mut tries = 0;
        loop {
            tries += 1;
            match store.state_delete("broker", "pairings").await {
                Ok(true) => {
                    tracing::info!(
                        "removed the bearer pairings an older daemon stored: pages are asked again"
                    );
                    break;
                }
                Ok(false) => break,
                Err(err) if tries < 3 => {
                    tracing::warn!(
                        ?err,
                        "could not remove an older daemon's pairings: trying again"
                    );
                }
                Err(err) => {
                    return Err(err.context("remove the bearer pairings an older daemon stored"));
                }
            }
        }
        let mut by_key: HashMap<String, Pairing> = restore_json(store, PAIRING_KEYS, None).await;
        // Only what is a key can ever be proved; anything else is not kept.
        by_key.retain(|key, _| key.parse::<ezcap::PublicKey>().is_ok());
        let mut me = this.lock().unwrap();
        me.by_key = by_key;
        me.persist = Persist::store(store.clone(), PAIRING_KEYS);
        Ok(())
    }

    /// Best-effort persist. Called after every mutation.
    fn save(&self) {
        match serde_json::to_string_pretty(&self.by_key) {
            Ok(json) => self.persist.save(json, "pairings"),
            Err(err) => tracing::warn!(?err, "failed to serialize pairings"),
        }
    }

    /// **The one place a string offered as a pairing becomes "this request
    /// is from the key that was paired"** (mission 11, E(b)). Everything
    /// that rides an earlier approval, the skip and the remembering both,
    /// goes by the key this returns and by nothing else a request says.
    ///
    /// `Some(key)` only when `presented` is a proof ([`pairing_proof`])
    /// that:
    ///
    /// - names **this** daemon (`identity`): a proof made for another
    ///   daemon, whoever heard it, is nothing here;
    /// - names the origin of the connection it arrived on (`origin`, from
    ///   the handshake, never from the request);
    /// - comes from an origin somebody can be held to. An origin on a
    ///   loopback port (`http://localhost:5173`) is whoever listens on
    ///   that port now, and the page's key is whatever script that
    ///   listener serves: `server` says who holds the port
    ///   ([`crate::peer_owner::port_holder`]), and unless it is this user
    ///   (every listener; or a platform with no record) no proof is taken
    ///   (host review 25, finding 1). Not another account's listener, and
    ///   not nobody's either: a page whose server has stopped is asked;
    ///   `None` for an origin that is not a loopback port's;
    /// - is no older than [`PROOF_WINDOW`] and dated no further ahead than
    ///   [`PROOF_AHEAD`], by this daemon's clock;
    /// - carries a signature by the key it names;
    /// - was not presented before. It is used up here, whatever the
    ///   request then turns out to ask for.
    ///
    /// Anything else is `None` and the request is asked at the consent
    /// surface as if it had presented nothing: a bearer secret an older
    /// client stored, noise, a stale or replayed proof. Whether the key
    /// holds an approval for what is asked is [`Pairings::check`]'s to say.
    ///
    /// A proof does not name the want (the page cannot spell it as the
    /// store does): within its window it stands for any capability already
    /// remembered for its key.
    pub(crate) fn proved(
        &mut self,
        presented: Option<&str>,
        origin: Option<&str>,
        server: Option<crate::peer_owner::PortHolder>,
        identity: &ezcap::PublicKey,
        now: std::time::SystemTime,
    ) -> Option<String> {
        use base64::Engine as _;
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let (presented, origin) = (presented?, origin?);
        if server == Some(crate::peer_owner::PortHolder::NotThisUser) {
            tracing::info!(%origin, "a pairing from a loopback origin whose port this user does not hold: asking");
            return None;
        }
        let mut fields = presented.split('.');
        let (Some("v1"), Some(key), Some(at), Some(nonce), Some(signature), None) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
        ) else {
            tracing::info!(%origin, "a pairing that is not a proof was presented: asking");
            return None;
        };
        let key: ezcap::PublicKey = key.parse().ok()?;
        let at_ms: u64 = at.parse().ok()?;
        let nonce: [u8; PROOF_NONCE] = b64.decode(nonce).ok()?.try_into().ok()?;
        let signature = b64.decode(signature).ok()?;

        // The clock proofs are held to: this daemon's, never going back.
        self.latest_ms = self.latest_ms.max(unix_ms(now));
        let now_ms = self.latest_ms;
        let window = u64::try_from(PROOF_WINDOW.as_millis()).unwrap_or(u64::MAX);
        let ahead = u64::try_from(PROOF_AHEAD.as_millis()).unwrap_or(0);
        if at_ms.saturating_add(window) < now_ms || at_ms > now_ms.saturating_add(ahead) {
            tracing::info!(%origin, "a pairing proof outside its window was presented: asking");
            return None;
        }
        let signed = proof_fields(identity, origin, at_ms, &nonce);
        if !key.verify_message(
            PAIRING_DOMAIN,
            &signed.iter().map(Vec::as_slice).collect::<Vec<_>>(),
            &signature,
        ) {
            tracing::info!(%origin, "a pairing proof that does not verify was presented: asking");
            return None;
        }
        // Once. A used proof is remembered until it is too old to pass the
        // window above, so the table holds only what could still be taken.
        self.used
            .retain(|_, (named, _)| named.saturating_add(window) >= now_ms);
        let key = key.to_string();
        let of_this_origin = self.used.values().filter(|(_, o)| o == origin).count();
        if self.used.len() >= MAX_USED_PROOFS
            || of_this_origin >= MAX_USED_PROOFS_PER_ORIGIN
            || self.used.contains_key(&(key.clone(), nonce))
        {
            tracing::info!(%origin, "a pairing proof was presented again (or too many at once): asking");
            return None;
        }
        self.used
            .insert((key.clone(), nonce), (at_ms, origin.to_string()));
        Some(key)
    }

    /// Does the page key `key` pair `origin` for `want` under `scope`: was
    /// that very capability approved for it, under this very scope?
    fn check<K: GrantKind>(&self, key: &str, origin: &str, want: &K, scope: &EzScope) -> bool {
        let want = want.to_json();
        self.by_key.get(key).is_some_and(|p| {
            p.origin == origin && p.approved.iter().any(|a| a.covers(&want, scope))
        })
    }

    /// Record that the page key `key` (proved, [`Pairings::proved`]) is
    /// trusted at `origin` for `want` under `scope`, as approved. `false`
    /// when the key is already another origin's: a key is one page's.
    /// Persists the change.
    fn remember<K: GrantKind>(
        &mut self,
        key: &str,
        origin: &str,
        want: &K,
        scope: &EzScope,
    ) -> bool {
        let approved = Approved {
            kind: want.env_key(),
            want: want.to_json(),
            scope: scope.clone(),
        };
        let pairing = self
            .by_key
            .entry(key.to_string())
            .or_insert_with(|| Pairing {
                origin: origin.to_string(),
                approved: Vec::new(),
            });
        if pairing.origin != origin {
            return false;
        }
        if !pairing.approved.contains(&approved) {
            pairing.approved.push(approved);
        }
        self.save();
        true
    }

    /// Forget ALL remembered sites (the Settings "forget all sites" action).
    pub fn clear(&mut self) {
        self.by_key.clear();
        self.save();
    }

    /// Revoke every pairing for an origin. Persists the change.
    pub fn revoke_origin(&mut self, origin: &str) {
        self.by_key.retain(|_, p| p.origin != origin);
        self.save();
    }

    /// Forget durable trust for one capability of `origin`: drop every approval
    /// that covers a grant for `want` under `scope` from every pairing of
    /// `origin`, and drop any pairing left covering nothing. So revoking a grant
    /// makes the site re-consent for *that* capability without disturbing its
    /// other approvals.
    pub fn revoke_capability(&mut self, origin: &str, want: &serde_json::Value, scope: &EzScope) {
        self.by_key.retain(|_, p| {
            if p.origin == origin {
                p.approved.retain(|a| !a.relates(want, scope));
                !p.approved.is_empty()
            } else {
                true
            }
        });
        self.save();
    }

    /// The sites with durable trust, each with the capability kinds it covers
    /// (aggregated across page keys and approvals) — for the app's "Sites" view.
    pub fn list(&self) -> Vec<(String, Vec<String>)> {
        let mut by_origin: std::collections::BTreeMap<String, std::collections::BTreeSet<String>> =
            std::collections::BTreeMap::new();
        for p in self.by_key.values() {
            let kinds = by_origin.entry(p.origin.clone()).or_default();
            for a in &p.approved {
                kinds.insert(a.kind.clone());
            }
        }
        by_origin
            .into_iter()
            .map(|(o, ks)| (o, ks.into_iter().collect()))
            .collect()
    }
}

/// The set of origins allowed to initiate consent requests, plus the origins seen
/// requesting while **unapproved**. In `strict` mode (the native app) an unapproved
/// origin is refused with **no prompt or notification** and merely recorded in `seen`,
/// so the user can review + approve it in the UI. In non-strict mode (the headless
/// default) an empty allowlist is permissive — any origin may prompt — which keeps the
/// existing tests/demo working. Only `allowed` is persisted (JSON, like [`Pairings`]).
pub struct Hosts {
    allowed: HashSet<String>,
    /// origin → kinds it requested while unapproved (in-memory; re-collected on demand).
    seen: HashMap<String, std::collections::BTreeSet<String>>,
    strict: bool,
    persist: Persist,
}

/// Persist `data` to `path` with **owner-only** perms (0600) — these files can hold
/// bearer secrets (pairing tokens), so they must never be group/world readable.
fn write_private(path: &std::path::Path, data: &str, what: &str) {
    if let Err(err) = std::fs::write(path, data) {
        tracing::warn!(?err, path = %path.display(), what, "failed to persist");
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
}

/// Resolve a program name to an **absolute** executable path (searching `PATH`), so a
/// `process` grant pins the exact binary at consent time — a later `PATH` change can't
/// swap it between consent and spawn. A name containing a slash is treated as a path.
fn resolve_program(image: &str) -> Option<std::path::PathBuf> {
    let candidate = std::path::Path::new(image);
    if candidate.is_absolute() || image.contains('/') {
        return is_executable(candidate).then(|| candidate.to_path_buf());
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).find_map(|dir| {
        let full = dir.join(image);
        is_executable(&full).then_some(full)
    })
}

fn is_executable(p: &std::path::Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p)
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        p.is_file()
    }
}

/// The most hosts the review list (requesters seen while unapproved) keeps.
pub const MAX_SEEN_HOSTS: usize = 256;

impl Hosts {
    /// Permissive (an empty allowlist allows all) and in memory until
    /// [`Hosts::restore`] attaches the store.
    pub fn shared() -> Arc<Mutex<Self>> {
        Self::in_memory(false)
    }

    /// No legacy file, in memory until [`Hosts::restore`] attaches the
    /// store: a daemon with a data directory of its own. `strict` as in
    /// [`Hosts::load`] (the tray is strict wherever its data is).
    pub fn in_memory(strict: bool) -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self {
            allowed: HashSet::new(),
            seen: HashMap::new(),
            strict,
            persist: Persist::None,
        }))
    }

    /// Load the allowlist from the legacy JSON `path`. `strict` ⇒ only approved
    /// requesters may prompt (the app); otherwise an empty allowlist is
    /// permissive (headless default). [`Hosts::restore`] attaches the store.
    pub fn load(path: PathBuf, strict: bool) -> Arc<Mutex<Self>> {
        let allowed = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Arc::new(Mutex::new(Self {
            allowed,
            seen: HashMap::new(),
            strict,
            persist: Persist::File(path),
        }))
    }

    /// Attach the daemon's store (`broker/hosts`), importing the legacy file once.
    pub async fn restore(this: &Arc<Mutex<Self>>, store: &crate::store::Store) {
        let legacy = this.lock().unwrap().persist.legacy_file().cloned();
        let allowed: HashSet<String> = restore_json(store, "hosts", legacy.as_ref()).await;
        let mut me = this.lock().unwrap();
        me.allowed = allowed;
        me.persist = Persist::store(store.clone(), "hosts");
    }

    fn save(&self) {
        match serde_json::to_string_pretty(&self.allowed) {
            Ok(json) => self.persist.save(json, "hosts"),
            Err(err) => tracing::warn!(?err, "failed to serialize hosts"),
        }
    }

    /// Whether the human approved `origin` by name: unlike
    /// [`Hosts::is_allowed`], an empty list approves nobody.
    pub fn is_approved(&self, origin: &str) -> bool {
        self.allowed.contains(origin)
    }

    /// May `origin` initiate requests? Strict ⇒ must be approved; else empty allowlist
    /// is permissive.
    pub fn is_allowed(&self, origin: &str) -> bool {
        if self.strict {
            self.allowed.contains(origin)
        } else {
            self.allowed.is_empty() || self.allowed.contains(origin)
        }
    }

    /// Record an origin that requested while unapproved — for the app's review list. No
    /// notification is posted (the broker refuses it before reaching the consent surface).
    ///
    /// At most [`MAX_SEEN_HOSTS`] hosts are kept, the first seen first: a
    /// stream of fresh keys (an iroh peer costs nothing to mint) neither
    /// grows the list without end nor pushes out the entries already there.
    /// What one host asked for is bounded the same way.
    pub fn record_seen(&mut self, origin: &str, kind: &str) {
        if !self.seen.contains_key(origin) && self.seen.len() >= MAX_SEEN_HOSTS {
            return;
        }
        let kinds = self.seen.entry(origin.to_string()).or_default();
        if kinds.len() < MAX_SEEN_HOSTS {
            kinds.insert(kind.to_string());
        }
    }

    /// Origins seen requesting but not (yet) approved, with the kinds they asked for.
    pub fn list_unknown(&self) -> Vec<(String, Vec<String>)> {
        self.seen
            .iter()
            .filter(|(o, _)| !self.allowed.contains(*o))
            .map(|(o, ks)| (o.clone(), ks.iter().cloned().collect()))
            .collect()
    }

    pub fn list(&self) -> Vec<String> {
        let mut v: Vec<String> = self.allowed.iter().cloned().collect();
        v.sort();
        v
    }

    pub fn add(&mut self, origin: &str) {
        self.allowed.insert(origin.to_string());
        self.seen.remove(origin); // approved ⇒ no longer "unknown"
        self.save();
    }

    pub fn remove(&mut self, origin: &str) {
        self.allowed.remove(origin);
        self.save();
    }

    /// Remove ALL approved hosts + the seen list (the Settings "clear hosts" action).
    pub fn clear(&mut self) {
        self.allowed.clear();
        self.seen.clear();
        self.save();
    }
}

/// The capability *kind* a pairing covers (the variant tag, not its parameters).
fn kind_tag(want: &CapabilityKind) -> &'static str {
    match want {
        CapabilityKind::Filesystem(_) => "filesystem",
        CapabilityKind::Sockets(_) => "sockets",
        CapabilityKind::Process(_) => "process",
        CapabilityKind::Terminal(_) => "terminal",
        CapabilityKind::Inference(_) => "inference",
        CapabilityKind::Component(_) => "component",
        CapabilityKind::Provided(_) => "provided",
        CapabilityKind::Configuration(_) => "configuration",
    }
}

/// The broker handler — issues grants under consent, against a shared store, and
/// records per-origin pairings so trusted origins skip re-consent.
#[derive(Clone)]
pub struct BrokerProvider {
    store: Arc<Mutex<GrantStore>>,
    consent: Consent,
    pairings: Arc<Mutex<Pairings>>,
    hosts: Arc<Mutex<Hosts>>,
    /// The peer transport, for `redeem-at`; `None` = no peers reachable.
    remote: Option<Arc<dyn RemoteBroker>>,
    /// The component store, for a request naming a provider; `None` = a
    /// provider must already be held (nothing is fetched).
    components: Option<Arc<dyn ComponentResolver>>,
    /// Which `provided` kinds are served, for a request outside
    /// `request-for` ([`ServesHook`]). Shared by every clone, so the
    /// applications registry built on one clone answers for all of them.
    serves: Arc<Mutex<Option<ServesHook>>>,
    /// Who holds a loopback TCP port: the kernel's listeners
    /// ([`crate::peer_owner::port_holder`]), or a test's stand-in for them
    /// ([`BrokerProvider::with_port_holder`]).
    port_holder: fn(u16) -> crate::peer_owner::PortHolder,
}

/// Asked by `broker.request` and `request-scoped` for a `provided` kind
/// (anyone may ask for one an application serves): `Ok(digest)`, the
/// application's current declaration serving the kind, which the grant then
/// names whatever the request said; or the refusal, before any prompt. Set by
/// [`crate::applications::Applications::new`]: the registry holds the
/// broker, so the broker cannot hold the registry, only this.
pub type ServesHook = Arc<dyn Fn(&ProvidedRequest) -> Result<String, Denied> + Send + Sync>;

impl BrokerProvider {
    /// The host allowlist as every peer request meets it
    /// ([`Hosts::is_allowed`]: permissive while the list is empty and the
    /// daemon is not strict), recording a refused attempt for review: what
    /// an application session over iroh passes at `prove`.
    pub fn host_allows(&self, principal: &Principal, what: &str) -> bool {
        let mut hosts = self.hosts.lock().unwrap_or_else(|e| e.into_inner());
        if hosts.is_allowed(&principal.id) {
            return true;
        }
        hosts.record_seen(&principal.id, what);
        tracing::info!(requester = %principal.id, what, "request from an unapproved host: recorded, refused");
        false
    }

    /// The host allowlist's gate, for a requester that is not a broker
    /// request (an application registering over iroh): `true` when the
    /// principal is not gated (the anonymous local peer, an application) or
    /// the human approved it **by name** (an empty, permissive list approves
    /// no one here: registering an application from another machine is
    /// never a default); otherwise its attempt is recorded for the review
    /// list, with `what` it asked for, and no prompt fires.
    pub fn host_admits(&self, principal: &Principal, what: &str) -> bool {
        if !matches!(
            principal.kind,
            PrincipalKind::WebOrigin | PrincipalKind::Peer
        ) || is_anonymous(principal)
        {
            return true;
        }
        let mut hosts = self.hosts.lock().unwrap_or_else(|e| e.into_inner());
        if hosts.is_approved(&principal.id) {
            return true;
        }
        hosts.record_seen(&principal.id, what);
        tracing::info!(requester = %principal.id, what, "request from an unapproved host: recorded, not prompted");
        false
    }
}

impl BrokerProvider {
    pub fn new(
        store: Arc<Mutex<GrantStore>>,
        consent: Consent,
        pairings: Arc<Mutex<Pairings>>,
    ) -> Self {
        // Empty host allowlist ⇒ permissive (any origin may prompt) until `with_hosts`.
        Self {
            store,
            consent,
            pairings,
            hosts: Hosts::shared(),
            remote: None,
            components: None,
            serves: Arc::new(Mutex::new(None)),
            port_holder: crate::peer_owner::port_holder,
        }
    }

    /// Answer which `provided` kinds are served ([`ServesHook`]); the last
    /// call wins.
    pub fn set_serves(&self, hook: ServesHook) {
        *self
            .serves
            .lock()
            .expect("the serves hook is one slot: a panic cannot leave it torn") = Some(hook);
    }

    /// Reach other brokers over the daemon's peer transport (`redeem-at`).
    pub fn with_remote(mut self, remote: Arc<dyn RemoteBroker>) -> Self {
        self.remote = Some(remote);
        self
    }

    /// Resolve a component request's provider through the store: held, or
    /// fetched from the request's source.
    pub fn with_components(mut self, components: Arc<dyn ComponentResolver>) -> Self {
        self.components = Some(components);
        self
    }

    /// Gate which origins may initiate requests at all (see [`Hosts`]).
    pub fn with_hosts(mut self, hosts: Arc<Mutex<Hosts>>) -> Self {
        self.hosts = hosts;
        self
    }

    /// Answer "who holds this loopback port" with `holder` instead of the
    /// kernel's socket table: for a test of what a loopback origin's
    /// request is given under each answer, without another account to
    /// bind the port.
    pub fn with_port_holder(mut self, holder: fn(u16) -> crate::peer_owner::PortHolder) -> Self {
        self.port_holder = holder;
        self
    }

    /// Who serves the origin a request came from, when that origin is a
    /// loopback port's (`http://localhost:5173`): what [`Pairings::proved`]
    /// goes by for such an origin (host review 25, finding 1). `None` for
    /// any other origin, and when nothing was presented (no proof, nothing
    /// to ask the socket table about). Read on a blocking thread, at each
    /// request: the port's holder changes while a page's socket lives.
    async fn origin_server(
        &self,
        origin: Option<&str>,
        pairing: Option<&str>,
    ) -> Option<crate::peer_owner::PortHolder> {
        pairing?;
        let port = crate::peer_owner::loopback_origin_port(origin?)?;
        let holder = self.port_holder;
        // A lookup that did not finish vouches for nobody.
        Some(
            tokio::task::spawn_blocking(move || holder(port))
                .await
                .unwrap_or(crate::peer_owner::PortHolder::NotThisUser),
        )
    }
}

/// The root a files grant opens: the first with any right to it.
fn served_root(req: &FsRequest) -> Option<&PathGrant> {
    req.roots.iter().find(|r| !r.rights.is_empty())
}

/// Refuse a terminal that asks for a sandbox (`jailed`). Nothing here
/// sandboxes a shell, and the login shell in its place would give the holder
/// everything the flag says it must not have. Refused rather than granted
/// with a warning: the program that asked sees the grant, not the prompt.
// TODO: build the sandbox (docs/next.md, "A sandboxed shell"), and grant it.
pub(crate) fn no_sandboxed_shell(want: &CapabilityKind) -> Result<(), Denied> {
    match want {
        CapabilityKind::Terminal(t) if t.jailed => Err(Denied::Unsupported(
            "it has no sandbox to run a shell in, and opens no other shell in its place"
                .to_string(),
        )),
        _ => Ok(()),
    }
}

/// A human-legible one-liner for the consent UI + audit view.
fn summarize(want: &CapabilityKind) -> String {
    match want {
        // Never a sandboxed one: that request is refused.
        CapabilityKind::Terminal(_) => "terminal (your login shell)".to_string(),
        CapabilityKind::Filesystem(fs) => format!("filesystem ({} path(s))", fs.roots.len()),
        CapabilityKind::Sockets(s) => format!("sockets ({} endpoint(s))", s.allow.len()),
        CapabilityKind::Process(p) => format!("process ({})", p.image),
        CapabilityKind::Inference(i) => {
            if i.models.is_empty() {
                "inference (any configured model)".to_string()
            } else {
                format!("inference ({})", i.models.join(", "))
            }
        }
        CapabilityKind::Component(c) => format!("{} (a component from the store)", c.provides),
        CapabilityKind::Provided(p) => match &p.pinned {
            Some(pinned) => format!("{} for {pinned} (provided by {})", p.kind, p.app),
            None => format!("{} (provided by {})", p.kind, p.app),
        },
        // What the consent prompt says the grant does, in those words. A
        // write to a declaration that holds secrets says where they could
        // be sent (the second host review, C1): a person approving
        // "settings" should know it includes the destination of a key.
        CapabilityKind::Configuration(c) if c.write => match c.capability.as_str() {
            "inference" => {
                "change inference backends, including where requests and keys are sent".to_string()
            }
            "registries" => "change registry credentials, including which registries they are \
                             sent to and whether in the clear"
                .to_string(),
            "registry" => "change the credential this daemon's own registry requires".to_string(),
            "components" => "change which components are shared with pages and peers".to_string(),
            other => format!("change the settings of {other}"),
        },
        CapabilityKind::Configuration(c) => format!("read the settings of {}", c.capability),
    }
}

/// A scope rendered for a human: one sentence per clause, empty when the
/// field is unrestricted. What every consent surface shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct ScopeText {
    pub when: Vec<String>,
    pub allow: Vec<String>,
}

impl ScopeText {
    pub fn of(scope: &EzScope) -> Self {
        let render = |expr: &str| -> Vec<String> {
            if expr.trim() == "true" {
                Vec::new()
            } else {
                ezcap::profile::render(expr)
                    .iter()
                    .map(ToString::to_string)
                    .collect()
            }
        };
        ScopeText {
            when: render(&scope.when),
            allow: render(&scope.allow),
        }
    }
}

/// [`summarize`] plus the scope as sentences, when it restricts anything.
fn summarize_scoped<K: GrantKind>(want: &K, scope: &EzScope) -> String {
    let mut s = want.summarize();
    if scope.when.trim() != "true" {
        s.push_str(" · when: ");
        s.push_str(&ezcap::profile::render_line(&scope.when));
    }
    if scope.allow.trim() != "true" {
        s.push_str(" · allow: ");
        s.push_str(&ezcap::profile::render_line(&scope.allow));
    }
    s
}

/// Clamp `requested` to be a **subset** of `original` — the monotonic property the
/// whole model rests on: the consent surface (even a compromised one) can only ever
/// *narrow* a grant, never widen it. Anything in `requested` beyond what `original`
/// offered is dropped or clamped; the capability *category* is never negotiable, so a
/// kind mismatch falls back to `original` unchanged.
fn narrow(original: &CapabilityKind, requested: &CapabilityKind) -> CapabilityKind {
    use CapabilityKind::*;
    match (original, requested) {
        (Filesystem(orig), Filesystem(req)) => {
            let roots = req
                .roots
                .iter()
                // Keep only paths the original offered; intersect their rights. A
                // root the human left with no rights is dropped entirely.
                .filter_map(|r| {
                    orig.roots
                        .iter()
                        .find(|o| o.path == r.path)
                        .map(|o| PathGrant {
                            path: r.path.clone(),
                            rights: r.rights & o.rights,
                        })
                })
                .filter(|r| !r.rights.is_empty())
                .collect();
            Filesystem(FsRequest { roots })
        }
        (Process(orig), Process(req)) => Process(ProcessRequest {
            // The image + pinned args come from the request — never swapped, only kept.
            image: orig.image.clone(),
            args: orig.args.clone(),
            // Letting the guest choose argv can only be turned OFF, never on.
            guest_chooses_argv: req.guest_chooses_argv && orig.guest_chooses_argv,
        }),
        (Terminal(orig), Terminal(req)) => Terminal(TerminalRequest {
            // The shell isn't a subset relation; keep what was requested. The only
            // terminal attenuation is forcing the sandbox on (never off).
            shell: orig.shell.clone(),
            jailed: req.jailed || orig.jailed,
        }),
        (Inference(orig), Inference(req)) => Inference(InferenceRequest {
            // An empty original means any model, so the human's list stands;
            // otherwise keep only models the original offered. An empty
            // request keeps the original (it cannot widen to "any").
            models: if req.models.is_empty() {
                orig.models.clone()
            } else if orig.models.is_empty() {
                req.models.clone()
            } else {
                req.models
                    .iter()
                    .filter(|m| orig.models.contains(m))
                    .cloned()
                    .collect()
            },
        }),
        // The declaration is fixed; writing can be turned off, never on.
        (Configuration(orig), Configuration(req)) => Configuration(ConfigurationRequest {
            capability: orig.capability.clone(),
            write: orig.write && req.write,
        }),
        // Sockets aren't served yet (no provider); pass through unchanged. Any
        // kind mismatch ⇒ the original — the category can't be changed here.
        _ => original.clone(),
    }
}

/// Wall-clock seconds, for certificate expiries (which travel).
fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// An unforgeable bearer token. 122 bits of randomness — you can't guess one,
/// only be issued it; presenting it *is* the authority.
fn mint_token() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Map the transport-supplied origin to a principal. A browser-attested origin →
/// a `web-origin` principal; its absence (loopback, a non-browser peer, or
/// WebTransport for now) → an anonymous local `peer`.
fn principal_from_origin(origin: Option<&str>) -> Principal {
    match origin {
        Some(o) => Principal {
            kind: PrincipalKind::WebOrigin,
            id: o.to_string(),
            display_name: None,
        },
        None => anonymous_principal(),
    }
}

/// The principal a transport context proves: a browser-attested origin, a
/// QUIC-authenticated peer key, an established native application, or —
/// with none — the anonymous local peer.
///
/// An origin wins over an application. The transports never produce both
/// (a socket whose handshake carried an `Origin` is never bound to an
/// application), and if one ever did, the page is the weaker claim to
/// authority, so it is the one that is honoured.
pub fn principal_of(cx: &impl AsOrigin) -> Principal {
    if let (None, Some(app)) = (cx.origin(), cx.application()) {
        return Principal {
            kind: PrincipalKind::InstalledApp,
            id: app.to_string(),
            display_name: Some(app.to_string()),
        };
    }
    match (cx.origin(), cx.peer()) {
        (Some(o), _) => principal_from_origin(Some(o)),
        (None, Some(peer)) => peer_principal(peer),
        // Anonymous: the operator only on the operator's connection
        // (access round 3); any other anonymous caller is "a local
        // program", gated and labelled like a page, never the operator.
        (None, None) if cx.is_operator() => anonymous_principal(),
        (None, None) => loopback_principal(),
    }
}

/// The principal of an iroh peer: its key, whatever application its
/// connection proved.
pub fn peer_principal(peer: &ezcap::PublicKey) -> Principal {
    Principal {
        kind: PrincipalKind::Peer,
        id: peer.to_string(),
        display_name: Some(format!("peer {}", &peer.to_string()[..8])),
    }
}

/// The principal of an anonymous caller that is not the operator: a
/// program of this user's on loopback TCP (another account's, there or on
/// the Unix socket, is a stranger and is served nothing past the
/// application handshake: `icanhaz_host::serve::admit`).
/// Its own principal (not the operator's `local`), so it holds and lists
/// only its own grants, goes through the hosts list like a page, and the
/// consent prompt names it "a local program".
pub fn loopback_principal() -> Principal {
    Principal {
        kind: PrincipalKind::Peer,
        id: "loopback".to_string(),
        display_name: Some("a local program".to_string()),
    }
}

/// The stand-in principal for a peer the transport didn't (yet) identify.
pub fn anonymous_principal() -> Principal {
    Principal {
        kind: PrincipalKind::Peer,
        id: "local".to_string(),
        display_name: Some("this machine's operator".to_string()),
    }
}

/// The consent prompt's label for whoever a context proves; an
/// application's session over iroh is marked remote.
pub(crate) fn principal_label_of(cx: &impl AsOrigin) -> String {
    let principal = principal_of(cx);
    let remote = cx.peer().is_some() && matches!(principal.kind, PrincipalKind::InstalledApp);
    marked(principal_label(&principal), remote)
}

/// `label`, marked as a remote application's when `remote`:
/// `proxy` reads `proxy (remote)`, `noshorts (proxy)` reads
/// `noshorts (proxy, remote)`.
pub(crate) fn marked(label: String, remote: bool) -> String {
    if !remote {
        return label;
    }
    match label.strip_suffix(')') {
        Some(open) if open.contains('(') => format!("{open}, remote)"),
        _ => format!("{label} (remote)"),
    }
}

/// A narrowing off the wire (see `narrowing_from_wire`), for the other
/// interfaces in this crate.
pub(crate) fn narrowing_of_wire(s: &ScopeWire) -> Result<Narrowing, Denied> {
    narrowing_from_wire(s)
}

/// A human-legible label for the consent prompt + audit log.
fn principal_label(p: &Principal) -> String {
    match p.kind {
        PrincipalKind::WebOrigin => p.id.clone(),
        _ => p.display_name.clone().unwrap_or_else(|| p.id.clone()),
    }
}

/// A grant [`BrokerProvider::consent_and_issue`] issued: its token, a fresh
/// pairing secret when one was minted, and the grant as its holder sees it,
/// read under the same lock it was issued under (so its revision is the
/// issue's, and anything later in the feed is later than it).
pub(crate) struct Issued {
    pub token: String,
    pub pairing: Option<String>,
    pub held: Option<HeldGrant<CapabilityKind>>,
    /// The issue's own writes landing, claimed under the lock it was issued
    /// under: what a reply that promises durability awaits.
    pub written: Written,
}

/// What `applications.request-for` adds to the consent path: the lifetime
/// its grants get, and a check, run under the grant store's lock at the
/// moment of issue, that the application is still the registration that
/// asked (a removal while the human was deciding must not let the grant
/// through). It must not take the grant store's lock itself.
pub(crate) struct ForApplication {
    /// The application whose proved session asks.
    pub app: String,
    /// The application's session is over iroh: its prompts say so.
    pub remote: bool,
    pub lifetime: Duration,
    pub still_registered: Box<dyn Fn() -> bool + Send + Sync>,
}

impl BrokerProvider {
    /// The consent path every request takes, whoever asks: `broker.request`
    /// for the transport's principal, `applications.request-for` for an
    /// application's subject (`application`). Resolves a `process` image,
    /// checks delegated tokens are `holder`'s, gates unapproved hosts before
    /// any prompt, fetches a named provider, honours a pairing, asks, and
    /// issues what was approved to `holder`. A `provided` kind is asked for
    /// through `request-for` (a kind its application declared), or by anyone
    /// when its application serves it ([`ServesHook`]); either way the
    /// daemon names the declaration itself.
    pub(crate) async fn consent_and_issue(
        &self,
        holder: Holder,
        origin: Option<String>,
        mut want: CapabilityKind,
        scope: EzScope,
        reason: String,
        pairing: Option<String>,
        application: Option<ForApplication>,
        anonymous_connection: Option<u64>,
        remote_session: bool,
        operator: bool,
    ) -> Result<Issued, Denied> {
        // Files at no path, or with no right to any, are nothing to ask for.
        if matches!(&want, CapabilityKind::Filesystem(req) if served_root(req).is_none()) {
            return Err(Denied::Unsupported(
                "a files request names a path and at least one right to it".to_string(),
            ));
        }
        // An anonymous caller's share, before anyone is asked (and again at
        // issue, under the lock, for requests racing each other).
        if let Some(conn) = anonymous_connection {
            lock_store(&self.store).within_connection_quota(conn)?;
        }
        let principal = holder.principal.clone();
        // Host allowlist, before anything that answers by what this daemon
        // serves or has installed: an unapproved requester — a web origin, or a peer the
        // transport identified by key — is refused *before* the consent surface,
        // so no prompt or OS notification fires; it's only recorded for the app's
        // review list, where the user can approve it (see `Hosts`). The
        // anonymous local peer (loopback, no identity) is not gated here.
        if matches!(
            principal.kind,
            PrincipalKind::WebOrigin | PrincipalKind::Peer
        ) && !is_anonymous(&principal)
        {
            let mut hosts = self
                .hosts
                .lock()
                .expect("nothing panics while holding the hosts list");
            if !hosts.is_allowed(&principal.id) {
                let kind = want.env_key();
                hosts.record_seen(&principal.id, &kind);
                tracing::info!(requester = %principal.id, %kind, "request from an unapproved host — recorded, not prompted");
                return Err(Denied::NotAuthorized);
            }
        }

        // A sandboxed shell, which this daemon has none of: said before
        // anyone is asked, and before an earlier approval of one is honoured.
        no_sandboxed_shell(&want)?;

        // A `provided` kind outside `request-for`: only one an application
        // serves (provided.md), anyone may ask for, and the daemon names the
        // serving declaration itself. Everything else (a typed kind it does
        // not serve, an opaque one, another application's) is refused here,
        // before any prompt, as it always was.
        if let (CapabilityKind::Provided(p), None) = (&mut want, &application) {
            let serves = self
                .serves
                .lock()
                .expect("the serves hook is one slot: a panic cannot leave it torn")
                .clone();
            let Some(serves) = serves else {
                return Err(Denied::Unsupported(
                    "a provided kind is asked for by the application that provides it".to_string(),
                ));
            };
            p.declaration = Some(serves(p)?);
            // `auto-for:<owner>` approves `owner`'s provided kinds for
            // `owner`'s own `request-for` only. A grant of a served
            // interface to anyone else (any local process can reach this
            // port) is a human's decision.
            if matches!(self.consent, Consent::AutoApproveFor(_)) {
                return Err(Denied::NotAuthorized);
            }
        }
        let lifetime = application.as_ref().map(|a| a.lifetime);
        // Pin `process` to an absolute program path at grant time, so a later `PATH`
        // change can't swap the binary between consent and spawn. A program not found on
        // `PATH` now is refused outright.
        if let CapabilityKind::Process(p) = &mut want {
            match resolve_program(&p.image) {
                Some(abs) => p.image = abs.to_string_lossy().into_owned(),
                None => {
                    tracing::info!(image = %p.image, "process request refused — program not on PATH");
                    return Err(Denied::Unsupported(format!(
                        "program not found: {}",
                        p.image
                    )));
                }
            }
        }

        let origin = origin.as_deref();
        // A component may be lent grants the requester holds, for what it
        // imports: each must be live and the requester's own.
        if let CapabilityKind::Component(c) = &want {
            let store = lock_store(&self.store);
            for token in &c.delegated {
                if !store.held_by(token, &holder) {
                    return Err(Denied::Unsupported(
                        "a delegated grant is not one you hold".to_string(),
                    ));
                }
            }
        }
        // Pairings and the hosts list are keyed the way environments are: by
        // tag, or by interface for a component kind.
        let kind_key = want.env_key();
        let kind = kind_key.as_str();
        let summary = summarize_scoped(&want, &scope);

        // A component request names its provider by hash; the daemon must hold
        // it before the human can be shown what they would be approving. When
        // it does not, and the request says where to fetch it, it is fetched
        // now (after the host gate, so an unapproved requester cannot make the
        // daemon fetch anything) and checked against the hash. A fetched
        // component is inert until the consent below approves a grant on it.
        if let CapabilityKind::Component(c) = &want {
            if let Some(hash) = &c.provider {
                match &self.components {
                    Some(components) => {
                        if let Err(e) = components.ensure(hash.clone(), c.source.clone()).await {
                            tracing::info!(%hash, source = ?c.source, "component request refused: {e}");
                            return Err(Denied::NoProvider);
                        }
                    }
                    None if c.source.is_some() => {
                        return Err(Denied::Unsupported(
                            "this daemon does not fetch components".to_string(),
                        ));
                    }
                    None => {}
                }
            }
        }

        // Whose request this is, as far as an earlier approval goes: the
        // page key the presented pairing proves, or nobody (E(b); the one
        // place that says so is `Pairings::proved`). Asked once, after the
        // host gate, so an unapproved origin's proof is not even read.
        let identity = lock_store(&self.store).identity();
        let server = self.origin_server(origin, pairing.as_deref()).await;
        let paired = self
            .pairings
            .lock()
            .expect("nothing panics while holding the pairings")
            .proved(
                pairing.as_deref(),
                origin,
                server,
                &identity,
                std::time::SystemTime::now(),
            );
        // Fast path: a page key holding an approval for this very
        // capability (the same want, under the approved scope, byte for
        // byte) skips the consent prompt entirely; that is the durable,
        // origin-bound trust. Another want of the same kind, or another
        // scope, is a different capability and prompts.
        if let (Some(o), Some(key)) = (origin, paired.as_deref()) {
            if self
                .pairings
                .lock()
                .expect("nothing panics while holding the pairings")
                .check(key, o, &want, &scope)
            {
                tracing::info!(origin = %o, kind, "paired — consent skipped");
                // Under the approval's budget, so re-requesting is no way
                // to fresh counters (host review B4).
                let account = account_key(o, &want.to_json(), &scope);
                return self.issue_now(
                    want,
                    scope,
                    summary,
                    lifetime.unwrap_or(GRANT_TTL),
                    holder,
                    Vec::new(),
                    None,
                    application.as_ref(),
                    Some(account),
                    anonymous_connection,
                );
            }
        }

        let remote = application.as_ref().is_some_and(|a| a.remote) || remote_session;
        let requester = marked(principal_label(&principal), remote);
        let asked = Want::Native(want.clone());
        match self
            .consent
            .decide(
                &asked,
                &scope,
                &reason,
                &requester,
                application.as_ref().map(|a| a.app.as_str()),
                operator && application.is_none(),
                // "Remember" keeps an approval for the page key this
                // request proved (below): with none there is nothing to
                // keep it for, and the prompt must not offer it.
                paired.is_some(),
                lifetime.is_some(),
            )
            .await
        {
            Decision::Deny(denied) => {
                tracing::info!(%requester, %summary, %reason, "consent denied");
                Err(denied)
            }
            Decision::Approve {
                grant,
                narrowing,
                via,
                ttl,
                remember,
            } => {
                // The human's added clauses conjoin onto the request's scope:
                // append-only, so the surface can tighten but never widen.
                // They enter through the same door as every scope.
                let scope = match narrowing {
                    Some(extra) => scope.narrowed(&canonical_narrowing(&extra)?),
                    None => scope,
                };
                // The (possibly attenuated) grant the human actually approved —
                // its summary, not the original request's, is what the audit view
                // shows, and it is the capability a pairing covers.
                let grant = grant.unwrap_or(want);
                // An approver may ask for the sandbox the request did not.
                no_sandboxed_shell(&grant)?;
                // Every right unticked is a no.
                if matches!(&grant, CapabilityKind::Filesystem(req) if served_root(req).is_none()) {
                    tracing::info!(%requester, %reason, "approved with no rights: denied");
                    return Err(Denied::UserRejected);
                }
                // Pair the page key that asked (if the request proved one AND
                // the human chose to remember) for exactly this capability
                // under this scope, so its future requests for it skip
                // consent. What goes back is a marker that it was remembered,
                // never a secret: a request that proved no key (an older web
                // client, a page that keeps none) is remembered for nobody.
                let new_secret = match (remember, origin, paired.as_deref()) {
                    (true, Some(o), Some(key)) => self
                        .pairings
                        .lock()
                        .expect("nothing panics while holding the pairings")
                        .remember(key, o, &grant, &scope)
                        .then(|| PAIRED.to_string()),
                    _ => None,
                };
                let granted_summary = summarize_scoped(&grant, &scope);
                tracing::info!(%requester, summary = %granted_summary, %reason, remember, paired = new_secret.is_some(), "consent granted");
                // A remembered approval's first grant is already under its
                // budget: what it spends, the re-requests continue from.
                let account = match (remember, origin) {
                    (true, Some(o)) => Some(account_key(o, &grant.to_json(), &scope)),
                    _ => None,
                };
                self.issue_now(
                    grant,
                    scope,
                    granted_summary,
                    lifetime.unwrap_or(ttl),
                    holder,
                    via,
                    new_secret,
                    application.as_ref(),
                    account,
                    anonymous_connection,
                )
            }
        }
    }

    /// Issue under one lock and read the holder's view under the same.
    fn issue_now(
        &self,
        kind: CapabilityKind,
        scope: EzScope,
        summary: String,
        ttl: Duration,
        holder: Holder,
        via: Vec<String>,
        pairing: Option<String>,
        application: Option<&ForApplication>,
        account: Option<String>,
        anonymous_connection: Option<u64>,
    ) -> Result<Issued, Denied> {
        let mut store = lock_store(&self.store);
        if application.is_some_and(|a| !(a.still_registered)()) {
            return Err(Denied::NotAuthorized);
        }
        if let Some(conn) = anonymous_connection {
            store.within_connection_quota(conn)?;
        }
        let mark = store.write_mark();
        let token =
            store.issue_under(kind, scope, summary, ttl, holder, via, account.as_deref())?;
        let held = store.held_grant(&token);
        if let Some(conn) = anonymous_connection {
            store.anonymous_on.insert(token.clone(), conn);
        }
        Ok(Issued {
            token,
            pairing,
            held,
            written: store.writes_since(mark),
        })
    }

    /// Ask the human about `want` for `requester` and say whether they
    /// approved: for a decision that issues nothing here (registering an
    /// application).
    pub(crate) async fn ask(&self, want: &Want, reason: &str, requester: &str) -> bool {
        matches!(
            self.consent
                .decide(
                    want,
                    &EzScope::unrestricted(),
                    reason,
                    requester,
                    None,
                    false,
                    // A registration is not remembered: it is kept, until
                    // it is removed.
                    false,
                    true,
                )
                .await,
            Decision::Approve { .. }
        )
    }

    /// The grant store this broker issues into.
    pub fn grants(&self) -> &Arc<Mutex<GrantStore>> {
        &self.store
    }

    /// The pairings this broker records: what revoking or narrowing a
    /// site's grant also forgets ([`revoke_and_unpair`]).
    pub fn pairings(&self) -> &Arc<Mutex<Pairings>> {
        &self.pairings
    }
}

impl bindings::exports::icanhaz::nocap::broker::Handler for Called<BrokerProvider> {
    async fn request(
        &self,
        want: CapabilityKind,
        reason: String,
        pairing: Option<String>,
    ) -> std::io::Result<Result<GrantReply, Denied>> {
        let unrestricted = ScopeWire {
            when: "true".to_string(),
            allow: "true".to_string(),
        };
        self.request_scoped(want, unrestricted, reason, pairing)
            .await
    }

    async fn request_scoped(
        &self,
        want: CapabilityKind,
        scope: ScopeWire,
        reason: String,
        pairing: Option<String>,
    ) -> std::io::Result<Result<GrantReply, Denied>> {
        let cx = &self.cx;
        // The requesting principal comes from the transport, not the request body:
        // the browser-attested `Origin` (which page JS can't forge), never a value
        // the caller hands us. `None` ⇒ a non-browser / loopback peer.
        let scope = match scope_from_wire(&scope) {
            Ok(scope) => scope,
            Err(denied) => return Ok(Err(denied)),
        };
        let holder = Holder::of(cx);
        // Every anonymous caller is one of two shared principals (the
        // operator's `local`, "a local program"): its share is counted per
        // connection too (F12).
        let anonymous_connection = cx.connection().filter(|_| {
            matches!(holder.principal.kind, PrincipalKind::Peer)
                && [anonymous_principal().id, loopback_principal().id]
                    .contains(&holder.principal.id)
        });
        let issued = self
            .consent_and_issue(
                holder,
                cx.origin().map(str::to_string),
                want,
                scope,
                reason,
                pairing,
                None,
                anonymous_connection,
                cx.peer().is_some() && cx.application().is_some(),
                cx.is_operator(),
            )
            .await;
        Ok(issued.map(|i| GrantReply {
            token: i.token,
            pairing: i.pairing,
        }))
    }

    async fn certify(
        &self,
        token: String,
        audience: AudienceWire,
        ttl_secs: u64,
        extra: ScopeWire,
    ) -> std::io::Result<Result<String, Denied>> {
        let audience = match audience {
            AudienceWire::Any => Audience::Any,
            AudienceWire::Origin(o) => Audience::Origin(o),
            AudienceWire::Peer(key) => match key.parse() {
                Ok(key) => Audience::Peer(key),
                Err(e) => return Ok(Err(Denied::Unsupported(format!("peer audience: {e}")))),
            },
        };
        let extra = match narrowing_from_wire(&extra) {
            Ok(extra) => extra,
            Err(denied) => return Ok(Err(denied)),
        };
        Ok(lock_store(&self.store).certify(&token, audience, Duration::from_secs(ttl_secs), extra))
    }

    async fn redeem(&self, cert: String) -> std::io::Result<Result<GrantReply, Denied>> {
        let cx = &self.cx;
        // The redeemer is whoever the transport proved: the certificate's
        // audience is checked against exactly that, and the grant binds to it.
        let presented = cx.presented();
        let holder = Holder::of(cx);
        let anonymous_connection = cx.connection().filter(|_| {
            matches!(holder.principal.kind, PrincipalKind::Peer)
                && [anonymous_principal().id, loopback_principal().id]
                    .contains(&holder.principal.id)
        });
        let issued =
            lock_store(&self.store).redeem_on(&cert, &presented, holder, anonymous_connection);
        Ok(issued.map(|token| GrantReply {
            token,
            pairing: None,
        }))
    }

    async fn consent(
        &self,
        capability: bindings::ezco::ezcap::types::Capability,
        summary: String,
        reason: String,
        requester: String,
    ) -> std::io::Result<Result<Approval, Denied>> {
        let cx = &self.cx;
        // Another host asks on behalf of its caller; the human decides here,
        // the asker enforces. The asker itself is gated like any requester.
        let principal = principal_of(cx);
        if matches!(
            principal.kind,
            PrincipalKind::WebOrigin | PrincipalKind::Peer
        ) && !is_anonymous(&principal)
        {
            let mut hosts = self
                .hosts
                .lock()
                .expect("nothing panics while holding the hosts list");
            if !hosts.is_allowed(&principal.id) {
                hosts.record_seen(&principal.id, "consent");
                return Ok(Err(Denied::NotAuthorized));
            }
        }
        let scope = match scope_from_wire(&capability.scope) {
            Ok(scope) => scope,
            Err(denied) => return Ok(Err(denied)),
        };
        let want = Want::Foreign {
            kind: capability.kind.clone(),
            summary,
        };
        let requester = if requester.is_empty() {
            principal_label(&principal)
        } else {
            requester
        };
        match self
            .consent
            // The asker is told the choice and keeps it itself.
            .decide(&want, &scope, &reason, &requester, None, false, true, false)
            .await
        {
            Decision::Deny(denied) => {
                tracing::info!(%requester, kind = %capability.kind, %reason, "consent denied (foreign)");
                Ok(Err(denied))
            }
            Decision::Approve {
                narrowing,
                ttl,
                remember,
                ..
            } => {
                let scope = match narrowing.as_ref().map(canonical_narrowing) {
                    Some(Ok(extra)) => scope.narrowed(&extra),
                    Some(Err(denied)) => return Ok(Err(denied)),
                    None => scope,
                };
                tracing::info!(%requester, kind = %capability.kind, %reason, "consent granted (foreign)");
                Ok(Ok(Approval {
                    scope: ScopeWire {
                        when: scope.when,
                        allow: scope.allow,
                    },
                    ttl_secs: ttl.as_secs(),
                    remember,
                }))
            }
        }
    }

    async fn inspect(
        &self,
        token: String,
    ) -> std::io::Result<Result<bindings::exports::icanhaz::nocap::broker::GrantDetail, Denied>>
    {
        let inspected = lock_store(&self.store).inspect(&token);
        Ok(inspected.map(|(kind, scope, expires_in, summary)| {
            bindings::exports::icanhaz::nocap::broker::GrantDetail {
                kind,
                scope: ScopeWire {
                    when: scope.when,
                    allow: scope.allow,
                },
                expires_in_secs: expires_in.as_secs(),
                summary,
            }
        }))
    }

    async fn locator(&self) -> std::io::Result<String> {
        Ok(lock_store(&self.store).locator())
    }

    async fn redeem_at(
        &self,
        locator: String,
        cert: String,
    ) -> std::io::Result<Result<GrantReply, Denied>> {
        let cx = &self.cx;
        let Some(remote) = &self.remote else {
            return Ok(Err(Denied::Unsupported(
                "no peer transport: this daemon cannot reach other brokers".to_string(),
            )));
        };
        let holder = Holder::of(cx);
        let (token, detail) = match remote.redeem_at(locator.clone(), cert).await {
            Ok(Ok(v)) => v,
            Ok(Err(denied)) => return Ok(Err(denied)),
            Err(err) => {
                tracing::info!(%locator, error = %err, "remote redemption failed");
                return Ok(Err(Denied::Unsupported(format!("{locator}: {err:#}"))));
            }
        };
        let summary = format!("{} @ {}", detail.summary, locator);
        let adopted = lock_store(&self.store).adopt_remote(
            detail.kind,
            detail.scope,
            summary,
            detail.expires_in,
            holder,
            Remote { locator, token },
        );
        Ok(adopted.map(|token| GrantReply {
            token,
            pairing: None,
        }))
    }

    async fn identity(&self) -> std::io::Result<String> {
        Ok(lock_store(&self.store).identity().to_string())
    }

    async fn granted(&self) -> std::io::Result<Vec<GrantInfo>> {
        let cx = &self.cx;
        // `grant-info.id` is the bearer token, so this lists only what the
        // caller's own principal holds: every principal's grants together
        // would hand any connected page every other origin's tokens.
        let caller = Holder::of(cx);
        let store = lock_store(&self.store);
        let now = Instant::now();
        Ok(store
            .grants
            .iter()
            .filter(|(_, g)| g.expires > now && !g.cancel.is_cancelled())
            .filter(|(_, g)| caller.holds(g))
            .map(|(id, g)| GrantInfo {
                id: id.clone(),
                holder: g.principal.clone(),
                summary: g.summary.clone(),
            })
            .collect())
    }

    async fn narrow(
        &self,
        token: String,
        extra: ScopeWire,
    ) -> std::io::Result<Result<GrantReply, Denied>> {
        let extra = match narrowing_from_wire(&extra) {
            Ok(extra) => extra,
            Err(denied) => return Ok(Err(denied)),
        };
        let child = lock_store(&self.store).narrow_grant(&token, extra);
        Ok(child.map(|token| GrantReply {
            token,
            pairing: None,
        }))
    }

    async fn revoke(&self, grant: String) -> std::io::Result<()> {
        // Fires the grant's cancellation (tearing down live sessions) and drops
        // everything narrowed from it, like the app's "Revoke" button. Then
        // waits for its own deletes (m49/6): a revoke whose delete did not
        // land would bring the grant back at the next restart, and the caller
        // must hear it. `revoke` returns nothing on the wire, so the failure
        // is the invocation's error.
        let written = {
            let mut store = lock_store(&self.store);
            let mark = store.write_mark();
            store.revoke(&grant);
            store.writes_since(mark)
        };
        written.await.map_err(|e| {
            std::io::Error::other(format!(
                "the grant is revoked, but {}",
                denied_text(&not_persisted(&e))
            ))
        })
    }
}

/// The broker, answering each invocation for its caller.
pub fn services(provider: BrokerProvider) -> crate::Services {
    crate::Services::new().with(move |cx| bindings::Exports(provider.called_by(cx)))
}

/// Serve the broker over wRPC/TCP on `listener` until cancelled, to
/// anonymous local callers: the roundtrip tests' serve. (The daemon serves
/// it beside the capabilities on its own transports.)
#[cfg(any(test, feature = "test-helpers"))]
pub async fn serve_tcp(listener: TcpListener, provider: BrokerProvider) -> anyhow::Result<()> {
    crate::serve_tcp_as(listener, services(provider), crate::ReqCtx::default).await
}

#[cfg(test)]
mod grant_tests;

#[cfg(test)]
mod pairing_tests;

#[cfg(test)]
mod tests {
    use super::pairing_tests::{page_key, Page};
    use super::*;

    fn terminal_want() -> CapabilityKind {
        CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: false,
        })
    }

    /// Access round 3: the anonymous principal is the operator only on the
    /// operator's connection; any other anonymous caller is "a local
    /// program" with its own principal, which the consent prompt names so
    /// and which the hosts list gates like a page.
    #[test]
    fn only_the_operators_connection_is_the_operator() {
        let operator = principal_of(&crate::ReqCtx::operator());
        assert_eq!(operator.id, "local");
        assert!(is_anonymous(&operator));
        let loopback = principal_of(&crate::ReqCtx::default());
        assert_eq!(loopback.id, "loopback");
        assert!(
            !is_anonymous(&loopback),
            "a loopback program is gated like a page"
        );
        assert_eq!(principal_label(&loopback), "a local program");
        assert_ne!(principal_label(&operator), principal_label(&loopback));
        // An operator flag on a context that also carries an origin, a peer
        // or an application is ignored.
        let page = crate::ReqCtx {
            origin: Some("https://a.example".into()),
            ..crate::ReqCtx::operator()
        };
        assert_eq!(principal_of(&page).id, "https://a.example");
    }

    #[tokio::test]
    async fn grant_binds_to_browser_origin() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let provider = BrokerProvider::new(store, Consent::AutoApprove, Pairings::shared());

        // A request arriving with a browser-attested origin → a web-origin grant.
        let ctx = crate::ReqCtx {
            channel: None,
            origin: Some("https://notes.example.com".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };
        provider
            .called_by(ctx.clone())
            .request(terminal_want(), "open a shell".to_string(), None)
            .await
            .unwrap()
            .expect("granted");
        // A request with no origin (loopback / non-browser) → an anonymous peer.
        provider
            .called_by(crate::ReqCtx::default())
            .request(terminal_want(), "open a shell".to_string(), None)
            .await
            .unwrap()
            .expect("granted");

        // Each principal sees its own grant and nobody else's: `grant-info.id`
        // is the bearer token, so the audit list must never cross principals.
        let mine = provider.called_by(ctx.clone()).granted().await.unwrap();
        assert_eq!(mine.len(), 1);
        assert!(
            matches!(mine[0].holder.kind, PrincipalKind::WebOrigin)
                && mine[0].holder.id == "https://notes.example.com"
        );
        let local = provider
            .called_by(crate::ReqCtx::default())
            .granted()
            .await
            .unwrap();
        assert_eq!(local.len(), 1);
        assert!(matches!(local[0].holder.kind, PrincipalKind::Peer));
        let stranger = crate::ReqCtx {
            channel: None,
            origin: Some("https://evil.example.com".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };
        assert!(provider
            .called_by(stranger)
            .granted()
            .await
            .unwrap()
            .is_empty());
    }

    /// An application the transport established is an `installed-app`
    /// principal of its own: its grants are not the anonymous `local`
    /// peer's, so a local process without the application's connection
    /// cannot list (and so cannot use) them. A context carrying an origin as
    /// well, which no transport produces, is the web origin.
    #[tokio::test]
    async fn an_application_is_its_own_principal_and_an_origin_outranks_it() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let app = crate::ReqCtx {
            app: Some("proxy".to_string()),
            ..Default::default()
        };
        let p = principal_of(&app);
        assert!(matches!(p.kind, PrincipalKind::InstalledApp));
        assert_eq!(p.id, "proxy");
        assert_eq!(p.display_name.as_deref(), Some("proxy"));

        let both = crate::ReqCtx {
            origin: Some("https://evil.example".to_string()),
            app: Some("proxy".to_string()),
            ..Default::default()
        };
        let p = principal_of(&both);
        assert!(matches!(p.kind, PrincipalKind::WebOrigin));
        assert_eq!(p.id, "https://evil.example");

        let provider = BrokerProvider::new(
            GrantStore::shared(),
            Consent::AutoApprove,
            Pairings::shared(),
        );
        provider
            .called_by(app.clone())
            .request(terminal_want(), "a shell".to_string(), None)
            .await
            .unwrap()
            .expect("granted");
        let held = provider.called_by(app).granted().await.unwrap();
        assert_eq!(held.len(), 1);
        assert!(matches!(held[0].holder.kind, PrincipalKind::InstalledApp));
        assert!(provider
            .called_by(crate::ReqCtx::default())
            .granted()
            .await
            .unwrap()
            .is_empty());
        assert!(provider.called_by(both).granted().await.unwrap().is_empty());
    }

    /// A grant held at another broker stays remote through `narrow` and
    /// `redeem`: the child forwards like its parent, rather than running the
    /// remote's pinned program on this machine.
    #[tokio::test]
    async fn narrowing_or_redeeming_a_remote_grant_keeps_it_remote() {
        let store = GrantStore::shared();
        let remote = Remote {
            locator: "iroh:abc?addr=127.0.0.1:1".to_string(),
            token: "remote-token".to_string(),
        };
        let proxy = store
            .lock()
            .unwrap()
            .adopt_remote(
                CapabilityKind::Process(ProcessRequest {
                    image: "/usr/bin/cargo".into(),
                    args: vec!["test".into()],
                    guest_chooses_argv: false,
                }),
                EzScope::unrestricted(),
                "process (cargo) @ theo-laptop".into(),
                Duration::from_secs(600),
                Holder::principal(anonymous_principal()),
                remote.clone(),
            )
            .expect("adopted");
        let child = store
            .lock()
            .unwrap()
            .narrow_grant(&proxy, Narrowing::allow("size(call.args.args) < 3"))
            .expect("narrowed");
        assert_eq!(
            store.lock().unwrap().remote_of(&child),
            Some(remote.clone())
        );
        let cert = store
            .lock()
            .unwrap()
            .certify(
                &proxy,
                Audience::Any,
                Duration::from_secs(60),
                Narrowing::default(),
            )
            .expect("certified");
        let redeemed = store
            .lock()
            .unwrap()
            .redeem(
                &cert,
                &Presented::default(),
                Holder::principal(anonymous_principal()),
            )
            .expect("redeemed");
        assert_eq!(store.lock().unwrap().remote_of(&redeemed), Some(remote));
    }

    #[tokio::test]
    async fn pairing_skips_consent_for_the_origin() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let pairings = Pairings::shared();
        let page = Page::new(&store, "https://notes.example.com");
        let origin = crate::ReqCtx {
            channel: None,
            origin: Some("https://notes.example.com".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };

        // Approve once to pair the page's key for `terminal`; a marker comes back.
        let approver = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
        let paired = approver
            .called_by(origin.clone())
            .request(terminal_want(), "first".to_string(), page.proof())
            .await
            .unwrap()
            .expect("granted")
            .pairing
            .expect("remembered for the page's key");
        assert_eq!(paired, PAIRED, "a marker, never a secret");

        // A deny-everything broker sharing the same pairings: the paired origin
        // still gets a grant (consent skipped), proving the key carries trust.
        let denier = BrokerProvider::new(store, Consent::AutoDeny, pairings);
        let g = denier
            .called_by(origin.clone())
            .request(terminal_want(), "second".to_string(), page.proof())
            .await
            .unwrap()
            .expect("a paired request must skip the (denying) consent");
        assert!(g.pairing.is_none(), "already paired: nothing new to say");

        // Without a proof, the denier denies (consent runs).
        assert!(denier
            .called_by(origin.clone())
            .request(terminal_want(), "n".to_string(), None)
            .await
            .unwrap()
            .is_err());
        // Another capability with a proof: a pairing covers only what was
        // approved ⇒ consent ⇒ denied.
        let fs = CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: "/".to_string(),
                rights: FsRights::READ,
            }],
        });
        assert!(denier
            .called_by(origin.clone())
            .request(fs, "n".to_string(), page.proof())
            .await
            .unwrap()
            .is_err());
        // Wrong origin with a proof made for the right one: the signature
        // names the origin, and the key is that origin's ⇒ denied.
        let other = crate::ReqCtx {
            channel: None,
            origin: Some("https://evil.example.com".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };
        assert!(denier
            .called_by(other)
            .request(terminal_want(), "n".to_string(), page.proof())
            .await
            .unwrap()
            .is_err());
    }

    /// A filesystem want over `roots`, read-only.
    fn fs_roots(roots: &[&str]) -> CapabilityKind {
        CapabilityKind::Filesystem(FsRequest {
            roots: roots
                .iter()
                .map(|r| PathGrant {
                    path: r.to_string(),
                    rights: FsRights::READ,
                })
                .collect(),
        })
    }

    /// A process want for `image` (as a client sends it: unresolved).
    fn process_want(image: &str) -> CapabilityKind {
        CapabilityKind::Process(ProcessRequest {
            image: image.to_string(),
            args: vec![],
            guest_chooses_argv: false,
        })
    }

    fn wire_scope(allow: &str) -> ScopeWire {
        ScopeWire {
            when: "true".to_string(),
            allow: allow.to_string(),
        }
    }

    /// A pairing covers the capability that was approved, not its kind: the
    /// same want skips consent; another program, or other roots, of the same
    /// kind prompts.
    #[tokio::test]
    async fn pairing_covers_only_the_approved_capability() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let pairings = Pairings::shared();
        let page = Page::new(&store, "https://notes.example.com");
        let origin = crate::ReqCtx {
            channel: None,
            origin: Some("https://notes.example.com".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };
        let approver = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
        let denier = BrokerProvider::new(store, Consent::AutoDeny, pairings.clone());

        // Paired for `process(sh)`.
        let paired = approver
            .called_by(origin.clone())
            .request(process_want("sh"), "lsp".to_string(), page.proof())
            .await
            .unwrap()
            .expect("granted")
            .pairing
            .expect("remembered for the page's key");
        assert_eq!(paired, PAIRED, "a marker, never a secret");
        // The same want (resolved the same way) skips the denying consent.
        denier
            .called_by(origin.clone())
            .request(process_want("sh"), "again".to_string(), page.proof())
            .await
            .unwrap()
            .expect("the approved capability skips consent");
        // Another program of the same kind prompts: denied here.
        assert!(
            denier
                .called_by(origin.clone())
                .request(process_want("ls"), "rm -rf".to_string(), page.proof(),)
                .await
                .unwrap()
                .is_err(),
            "a pairing for process(sh) must not cover process(ls)"
        );

        // Filesystem: the same roots skip; other roots, or more rights, prompt.
        let g = approver
            .called_by(origin.clone())
            .request(fs_roots(&["/a"]), "read /a".to_string(), page.proof())
            .await
            .unwrap()
            .expect("granted");
        assert_eq!(
            g.pairing.as_deref(),
            Some(PAIRED),
            "this approval too is remembered, for the same key"
        );
        denier
            .called_by(origin.clone())
            .request(fs_roots(&["/a"]), "again".to_string(), page.proof())
            .await
            .unwrap()
            .expect("the approved roots skip consent");
        assert!(denier
            .called_by(origin.clone())
            .request(fs_roots(&["/b"]), "other roots".to_string(), page.proof(),)
            .await
            .unwrap()
            .is_err());
        assert!(denier
            .called_by(origin.clone())
            .request(
                fs_roots(&["/a", "/b"]),
                "more roots".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .is_err());
        let rw = CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: "/a".to_string(),
                rights: FsRights::READ | FsRights::WRITE,
            }],
        });
        assert!(denier
            .called_by(origin.clone())
            .request(rw, "more rights".to_string(), page.proof())
            .await
            .unwrap()
            .is_err());
    }

    /// A pairing covers the approved scope's canonical text and nothing
    /// else: the approved scope (however spelled) skips; a narrower, a
    /// wider or an unrelated scope prompts.
    #[tokio::test]
    async fn pairing_covers_the_approved_scope_and_nothing_else() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let pairings = Pairings::shared();
        let page = Page::new(&store, "https://notes.example.com");
        let origin = crate::ReqCtx {
            channel: None,
            origin: Some("https://notes.example.com".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };
        let approver = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
        let denier = BrokerProvider::new(store, Consent::AutoDeny, pairings.clone());

        let approved = r#"call.method == "x""#;
        let paired = approver
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(approved),
                "scoped".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .expect("granted")
            .pairing
            .expect("remembered for the page's key");
        assert_eq!(paired, PAIRED, "a marker, never a secret");

        // The same scope skips.
        denier
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(approved),
                "same".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .expect("the approved scope skips consent");
        // So does the same scope spelled otherwise: it is compared as
        // canonical text, which is the same.
        denier
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope("(call.method=='x')"),
                "respelled".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .expect("the same canonical text skips consent");
        // A narrowing of it prompts (denied here), by design: only the
        // approved text rides a pairing (second host review, B1).
        let narrower =
            EzScope::allow(approved).narrowed(&Narrowing::allow(r#"call.method != "y""#));
        assert!(
            denier
                .called_by(origin.clone())
                .request_scoped(
                    terminal_want(),
                    wire_scope(&narrower.allow),
                    "narrower".to_string(),
                    page.proof(),
                )
                .await
                .unwrap()
                .is_err(),
            "a narrower scope prompts"
        );
        // Wider (unrestricted) prompts: denied here.
        assert!(
            denier
                .called_by(origin.clone())
                .request(terminal_want(), "wider".to_string(), page.proof(),)
                .await
                .unwrap()
                .is_err(),
            "an unrestricted request must not ride a scoped pairing"
        );
        // An unrelated clause prompts too.
        assert!(denier
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(r#"call.method == "z""#),
                "other".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .is_err());
    }

    /// Second host review, C1: the consent text for a write grant on a
    /// declaration holding secrets says where they could be sent.
    #[test]
    fn a_write_grant_on_inference_says_it_moves_requests_and_keys() {
        let want = |capability: &str, write: bool| {
            summarize(&CapabilityKind::Configuration(ConfigurationRequest {
                capability: capability.to_string(),
                write,
            }))
        };
        assert_eq!(
            want("inference", true),
            "change inference backends, including where requests and keys are sent"
        );
        assert_eq!(want("inference", false), "read the settings of inference");
        assert_eq!(want("annotate", true), "change the settings of annotate");
        assert!(want("registries", true).contains("which registries"));
    }

    /// Second host review, B2: a page sends a scope built to be one long
    /// chain (`x.a.a…`, `a&&a&&…`). It reaches the scope entry before the
    /// host allow-list, so it must be refused there, quickly, without the
    /// daemon's stack overflowing.
    #[tokio::test]
    async fn a_page_cannot_overflow_the_stack_with_a_long_scope() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let provider = BrokerProvider::new(
            GrantStore::shared(),
            Consent::AutoApprove,
            Pairings::shared(),
        );
        let page = crate::ReqCtx {
            origin: Some("https://evil.example".to_string()),
            ..Default::default()
        };
        let started = std::time::Instant::now();
        for allow in [
            format!("x{}", ".a".repeat(50_000)),
            format!("a{}", "&&a".repeat(50_000)),
        ] {
            let res = provider
                .called_by(page.clone())
                .request_scoped(
                    terminal_want(),
                    wire_scope(&allow),
                    "deep".to_string(),
                    None,
                )
                .await
                .unwrap();
            assert!(
                matches!(res, Err(Denied::InvalidScope(_))),
                "{} bytes",
                allow.len()
            );
        }
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }

    /// Second host review, B1 (as amended): `-0.0 == 0.0` as doubles, so tree equality
    /// said a re-request with `1.0 / 0.0 > 0.0` (always true) was the
    /// approved `1.0 / -0.0 > 0.0` (always false), and the pairing skipped
    /// consent for a scope that admits everything. It must prompt (denied
    /// here).
    #[tokio::test]
    async fn a_negative_zero_does_not_ride_a_pairing() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let pairings = Pairings::shared();
        let page = Page::new(&store, "https://notes.example.com");
        let origin = crate::ReqCtx {
            origin: Some("https://notes.example.com".to_string()),
            ..Default::default()
        };
        let approver = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
        let denier = BrokerProvider::new(store, Consent::AutoDeny, pairings.clone());
        let approved = r#"call.method == "x" || 1.0 / -0.0 > 0.0"#;
        let paired = approver
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(approved),
                "scoped".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .expect("granted")
            .pairing
            .expect("remembered for the page's key");
        assert_eq!(paired, PAIRED, "a marker, never a secret");
        let res = denier
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(r#"call.method == "x" || 1.0 / 0.0 > 0.0"#),
                "again".to_string(),
                page.proof(),
            )
            .await
            .unwrap();
        assert!(
            res.is_err(),
            "`1.0 / 0.0` rode the pairing for `1.0 / -0.0`"
        );
        // The approved scope itself still rides it.
        let same = denier
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(approved),
                "same".to_string(),
                page.proof(),
            )
            .await
            .unwrap();
        assert!(same.is_ok(), "{same:?}");
        // A provably narrower re-request prompts too: no consent decision
        // rests on containment.
        let narrower = denier
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(&format!(r#"({approved}) && (call.method != "y")"#)),
                "narrower".to_string(),
                page.proof(),
            )
            .await
            .unwrap();
        assert!(narrower.is_err(), "a narrower scope rode the pairing");
    }

    /// Host review B4: a paired re-request of an approved scope continues
    /// the approval's budget: the grant it mints counts what the earlier
    /// grants under that approval spent, while they live and after they
    /// are gone, so re-requesting is no way to a fresh `state.tokens`.
    #[tokio::test]
    async fn a_paired_re_request_continues_the_approvals_budget() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let pairings = Pairings::shared();
        let page = Page::new(&store, "https://notes.example.com");
        let origin = crate::ReqCtx {
            origin: Some("https://notes.example.com".to_string()),
            ..Default::default()
        };
        let approver = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
        let denier = BrokerProvider::new(store.clone(), Consent::AutoDeny, pairings.clone());
        let want = || CapabilityKind::Inference(InferenceRequest { models: vec![] });
        let budget = "state.tokens < 100";
        let first = approver
            .called_by(origin.clone())
            .request_scoped(
                want(),
                wire_scope(budget),
                "first".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .expect("granted");
        assert_eq!(first.pairing.as_deref(), Some(PAIRED));
        store.lock().unwrap().charge(&first.token, "tokens", 60);

        let again = |reason: &'static str| {
            let denier = &denier;
            let origin = origin.clone();
            let proof = page.proof();
            async move {
                denier
                    .called_by(origin)
                    .request_scoped(want(), wire_scope(budget), reason.to_string(), proof)
                    .await
                    .unwrap()
                    .expect("the pairing covers it")
                    .token
            }
        };
        // While the first lives: 60 spent there, 50 here is over 100.
        let second = again("second").await;
        store.lock().unwrap().charge(&second, "tokens", 30);
        assert!(
            store
                .lock()
                .unwrap()
                .admit(&second, AdmitCall::new("complete"))
                .is_ok(),
            "90 < 100"
        );
        store.lock().unwrap().charge(&second, "tokens", 20);
        assert!(
            store
                .lock()
                .unwrap()
                .admit(&second, AdmitCall::new("complete"))
                .is_err(),
            "60 + 50 is over the approval's 100"
        );
        // Once both are gone, a third still starts from their 110.
        assert!(store.lock().unwrap().revoke(&first.token));
        assert!(store.lock().unwrap().revoke(&second));
        let third = again("third").await;
        assert!(store
            .lock()
            .unwrap()
            .admit(&third, AdmitCall::new("complete"))
            .is_err());
    }

    /// Host review, item 1: a paired origin re-requests its approved scope
    /// with a `//` comment that CEL reads as `((approved) && true) || …`.
    /// Containment over the text saw "approved, and a closed clause" and
    /// skipped consent; it must prompt (denied here) or be refused.
    #[tokio::test]
    async fn a_comment_does_not_ride_a_pairing() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let pairings = Pairings::shared();
        let page = Page::new(&store, "https://notes.example.com");
        let origin = crate::ReqCtx {
            origin: Some("https://notes.example.com".to_string()),
            ..Default::default()
        };
        let approver = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
        let denier = BrokerProvider::new(store, Consent::AutoDeny, pairings.clone());
        let approved = r#"call.method == "x""#;
        let paired = approver
            .called_by(origin.clone())
            .request_scoped(
                terminal_want(),
                wire_scope(approved),
                "scoped".to_string(),
                page.proof(),
            )
            .await
            .unwrap()
            .expect("granted")
            .pairing
            .expect("remembered for the page's key");
        assert_eq!(paired, PAIRED, "a marker, never a secret");
        let widening = format!("({approved}) && (// (\ntrue) || (true\n// )\n|| true)");
        for allow in [
            widening.as_str(),
            r#"call.method == "x" // && state.tokens < 1000"#,
            r#"call.method == "x" //"#,
        ] {
            let res = denier
                .called_by(origin.clone())
                .request_scoped(
                    terminal_want(),
                    wire_scope(allow),
                    "again".to_string(),
                    page.proof(),
                )
                .await
                .unwrap();
            assert!(res.is_err(), "`{allow}` rode the pairing past consent");
        }
        // The pairing's own check, directly.
        let p = pairings.lock().unwrap();
        assert!(!p.check(
            &page.key(),
            "https://notes.example.com",
            &terminal_want(),
            &EzScope {
                when: "true".into(),
                allow: widening.clone()
            }
        ));
    }

    /// What a pairing is bound to: the key, its origin, the capability and
    /// the scope. (Across a restart it lives in the store: see
    /// `pairings_and_hosts_persist_in_the_store_and_drop_legacy_secrets`.)
    #[test]
    fn a_pairing_is_one_keys_at_one_origin_for_one_capability() {
        let scope = EzScope::allow(r#"call.method == "read""#);
        let secret = page_key();
        let pairings = Pairings::shared();
        let mut p = pairings.lock().unwrap();
        assert!(p.remember(
            &secret,
            "https://notes.example.com",
            &fs_roots(&["/a"]),
            &scope,
        ));
        assert!(
            p.check(
                &secret,
                "https://notes.example.com",
                &fs_roots(&["/a"]),
                &scope
            ),
            "the pairing just made is lost"
        );
        assert!(
            !p.check(
                &page_key(),
                "https://notes.example.com",
                &fs_roots(&["/a"]),
                &scope
            ),
            "another key rode it"
        );
        // A key is one page's: another origin cannot take it over, nor
        // add approvals under it.
        assert!(!p.remember(
            &secret,
            "https://evil.example.com",
            &fs_roots(&["/a"]),
            &scope,
        ));
        assert!(
            !p.check(
                &secret,
                "https://evil.example.com",
                &fs_roots(&["/a"]),
                &scope
            ),
            "pairing must stay origin-bound"
        );
        assert!(
            !p.check(
                &secret,
                "https://notes.example.com",
                &fs_roots(&["/b"]),
                &scope
            ),
            "pairing must stay bound to the approved capability"
        );
        assert!(
            !p.check(
                &secret,
                "https://notes.example.com",
                &fs_roots(&["/a"]),
                &EzScope::unrestricted()
            ),
            "pairing must stay bound to the approved scope"
        );
        assert_eq!(
            p.list(),
            vec![(
                "https://notes.example.com".to_string(),
                vec!["filesystem".to_string()]
            )]
        );
    }

    fn files(roots: &[(&str, FsRights)]) -> CapabilityKind {
        CapabilityKind::Filesystem(FsRequest {
            roots: roots
                .iter()
                .map(|(path, rights)| PathGrant {
                    path: path.to_string(),
                    rights: *rights,
                })
                .collect(),
        })
    }

    /// A files grant opens one root, with that root's own rights: the
    /// rights of another it names do not add to it, and one with nothing
    /// ticked is passed over.
    #[test]
    fn a_files_grant_opens_one_root_with_its_own_rights() {
        let mut store = GrantStore::default();
        let mut opened = |kind: CapabilityKind| {
            let summary = summarize(&kind);
            let token = store.issue(kind, summary, GRANT_TTL, anonymous_principal());
            store.validate_filesystem(&token)
        };
        let both = [("/notes", FsRights::READ), ("/drafts", FsRights::WRITE)];
        let root = opened(files(&both)).expect("a root");
        assert_eq!(
            (root.path.as_str(), root.rights),
            ("/notes", FsRights::READ)
        );
        let cleared = [("/notes", FsRights::empty()), ("/drafts", FsRights::READ)];
        assert_eq!(opened(files(&cleared)).expect("a root").path, "/drafts");
        // No path left is no path, never the whole jail.
        for none in [&[][..], &[("/notes", FsRights::empty())][..]] {
            assert!(matches!(opened(files(none)), Err(Denied::NotAuthorized)));
        }
    }

    /// Files at no path, or with no right to one, are refused before anyone
    /// is asked (here everything asked is approved), and an approval with
    /// every right unticked is a denial.
    #[tokio::test]
    async fn files_with_nothing_granted_are_never_issued() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;

        let store = GrantStore::shared();
        let broker = BrokerProvider::new(store.clone(), Consent::AutoApprove, Pairings::shared());
        for want in [files(&[]), files(&[("/notes", FsRights::empty())])] {
            let answer = broker
                .called_by(crate::ReqCtx::default())
                .request(want, "why".to_string(), None)
                .await
                .expect("answered");
            assert!(matches!(answer, Err(Denied::Unsupported(_))), "{answer:?}");
        }

        let surface = crate::approve::PendingConsent::with_notifier(|_| {});
        let broker = BrokerProvider::new(
            store.clone(),
            Consent::Surface(surface.clone()),
            Pairings::shared(),
        );
        let broker = broker.called_by(crate::ReqCtx::default());
        let request = broker.request(
            files(&[("/notes", FsRights::READ)]),
            "why".to_string(),
            None,
        );
        let person = async {
            let parked = tokio::time::timeout(Duration::from_secs(30), async {
                loop {
                    if let Some(parked) = surface.list().pop() {
                        break parked;
                    }
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("the request reaches the surface");
            assert!(surface.resolve(
                &parked.id,
                Some(crate::approve::Approval {
                    grant: Some(files(&[("/notes", FsRights::empty())])),
                    narrowing: None,
                    via: Vec::new(),
                    remember: false,
                    ttl_secs: 600,
                }),
            ));
        };
        let (answer, ()) = tokio::join!(request, person);
        assert!(matches!(
            answer.expect("answered"),
            Err(Denied::UserRejected)
        ));
        assert!(lock_store(&store).grants.is_empty(), "nothing was issued");
    }

    /// Nothing sandboxes a shell: a request for one is refused whoever asks,
    /// under a policy that approves everything, and nothing is issued. The
    /// plain terminal beside it is granted.
    #[tokio::test]
    async fn a_sandboxed_shell_is_refused_and_a_login_shell_is_not() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let provider = BrokerProvider::new(store.clone(), Consent::AutoApprove, Pairings::shared());
        let ask = |cx: crate::ReqCtx, jailed: bool| {
            let provider = provider.clone();
            async move {
                let want = CapabilityKind::Terminal(TerminalRequest {
                    shell: None,
                    jailed,
                });
                provider
                    .called_by(cx)
                    .request(want, "a shell".to_string(), None)
                    .await
                    .expect("answered")
            }
        };
        for cx in [crate::ReqCtx::default(), crate::ReqCtx::operator()] {
            let refused = ask(cx, true).await;
            assert!(
                matches!(&refused, Err(Denied::Unsupported(why)) if why.contains("no sandbox")),
                "{:?}",
                refused.map(|g| g.token)
            );
        }
        assert!(lock_store(&store).grants.is_empty(), "nothing was issued");
        assert!(ask(crate::ReqCtx::default(), false).await.is_ok());
    }

    #[tokio::test]
    async fn revoking_a_grant_forgets_its_pairing() {
        // Pair an origin for filesystem (as approve-with-remember does) + issue a grant
        // bound to it; `revoke_and_unpair` must drop BOTH, so the page's key
        // no longer skips consent (a page refresh re-prompts instead of re-granting).
        let grants = GrantStore::shared();
        let pairings = Pairings::shared();
        let origin = "https://site.example";
        let fs = CapabilityKind::Filesystem(FsRequest { roots: vec![] });
        let unrestricted = EzScope::unrestricted();
        let secret = page_key();
        assert!(pairings
            .lock()
            .unwrap()
            .remember(&secret, origin, &fs, &unrestricted));
        // Another approval on the same pairing survives the revocation below.
        assert!(pairings.lock().unwrap().remember(
            &secret,
            origin,
            &terminal_want(),
            &unrestricted
        ));

        let principal = Principal {
            kind: PrincipalKind::WebOrigin,
            id: origin.to_string(),
            display_name: None,
        };
        let token = grants.lock().unwrap().issue(
            fs.clone(),
            "filesystem".to_string(),
            Duration::from_secs(60),
            principal,
        );

        assert!(
            pairings
                .lock()
                .unwrap()
                .check(&secret, origin, &fs, &unrestricted),
            "pairing should be live pre-revoke"
        );
        assert!(
            revoke_and_unpair(&grants, &pairings, &token)
                .await
                .expect("in memory"),
            "grant should have been live"
        );
        assert!(
            !pairings
                .lock()
                .unwrap()
                .check(&secret, origin, &fs, &unrestricted),
            "revoke must forget the pairing so the site re-consents"
        );
        assert!(
            pairings
                .lock()
                .unwrap()
                .check(&secret, origin, &terminal_want(), &unrestricted),
            "revoking one capability leaves the site's other approvals"
        );
    }

    #[tokio::test]
    async fn strict_hosts_record_unapproved_and_gate_them() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let path = std::env::temp_dir().join(format!("ic-hosts-{}.json", uuid::Uuid::new_v4()));
        let hosts = Hosts::load(path.clone(), true); // strict + empty ⇒ everything unapproved
        let store = GrantStore::shared();
        let provider = BrokerProvider::new(store, Consent::AutoApprove, Pairings::shared())
            .with_hosts(hosts.clone());
        let ctx = crate::ReqCtx {
            channel: None,
            origin: Some("https://site.example".to_string()),
            peer: None,
            conn: None,
            app: None,
            remote: false,
            operator: false,
            reset: None,
        };

        // Unapproved: refused *before* consent (even AutoApprove can't grant), and recorded.
        let denied = provider
            .called_by(ctx.clone())
            .request(terminal_want(), "hi".to_string(), None)
            .await
            .unwrap();
        assert!(
            denied.is_err(),
            "an unapproved host must be refused before consent runs"
        );
        assert!(
            hosts
                .lock()
                .unwrap()
                .list_unknown()
                .iter()
                .any(|(o, _)| o == "https://site.example"),
            "the unapproved host must be recorded for review"
        );

        // Approve it → the request now proceeds (AutoApprove grants), and it's no longer unknown.
        hosts.lock().unwrap().add("https://site.example");
        let granted = provider
            .called_by(ctx)
            .request(terminal_want(), "hi".to_string(), None)
            .await
            .unwrap();
        assert!(granted.is_ok(), "an approved host may request");
        assert!(
            hosts.lock().unwrap().list_unknown().is_empty(),
            "approving clears the unknown entry"
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn resolve_program_pins_an_absolute_executable() {
        // `sh` is on PATH on every unix → resolves to an absolute executable.
        let sh = resolve_program("sh").expect("sh should resolve");
        assert!(
            sh.is_absolute(),
            "resolved program must be absolute: {sh:?}"
        );
        assert!(sh.ends_with("sh"));
        // A non-existent program resolves to nothing (the request will be refused).
        assert!(resolve_program("definitely-not-a-real-program-xyz").is_none());
        // A real file that isn't executable is not a valid program either.
        assert!(resolve_program("/etc/hosts").is_none());
    }

    #[test]
    fn cli_reply_is_fail_closed() {
        let want = terminal_want();
        for yes in ["y", "yes", "  Y \n", "YES"] {
            assert!(
                matches!(
                    decision_from_reply(yes, &Want::Native(want.clone())),
                    Decision::Approve { .. }
                ),
                "{yes:?} should approve"
            );
        }
        for no in ["n", "no", "", "\n", "nope", "yeah", "1", "sure"] {
            assert!(
                matches!(
                    decision_from_reply(no, &Want::Native(want.clone())),
                    Decision::Deny(_)
                ),
                "{no:?} must deny"
            );
        }
    }

    fn fs_want(path: &str, rights: FsRights) -> CapabilityKind {
        CapabilityKind::Filesystem(FsRequest {
            roots: vec![PathGrant {
                path: path.to_string(),
                rights,
            }],
        })
    }

    #[test]
    fn narrow_clamps_fs_rights_to_a_subset() {
        let original = fs_want("/proj", FsRights::READ | FsRights::WRITE);
        // The surface tries to *widen* to include delete — clamped back to read+write.
        let widened = fs_want("/proj", FsRights::READ | FsRights::WRITE | FsRights::DELETE);
        let CapabilityKind::Filesystem(got) = narrow(&original, &widened) else {
            panic!("kind changed")
        };
        assert_eq!(got.roots.len(), 1);
        assert_eq!(got.roots[0].rights, FsRights::READ | FsRights::WRITE);

        // Narrowing to read-only is honoured.
        let readonly = fs_want("/proj", FsRights::READ);
        let CapabilityKind::Filesystem(got) = narrow(&original, &readonly) else {
            panic!()
        };
        assert_eq!(got.roots[0].rights, FsRights::READ);
    }

    #[test]
    fn narrow_drops_unoffered_paths_and_empty_roots() {
        let original = fs_want("/proj", FsRights::READ | FsRights::WRITE);
        // A path never offered can't be smuggled in.
        let smuggled = fs_want("/etc", FsRights::READ);
        let CapabilityKind::Filesystem(got) = narrow(&original, &smuggled) else {
            panic!()
        };
        assert!(got.roots.is_empty(), "unoffered path must be dropped");

        // A root the human cleared of all rights is dropped.
        let empty = fs_want("/proj", FsRights::empty());
        let CapabilityKind::Filesystem(got) = narrow(&original, &empty) else {
            panic!()
        };
        assert!(
            got.roots.is_empty(),
            "a root with no rights must be dropped"
        );
    }

    #[test]
    fn narrow_cannot_widen_process_or_change_image() {
        let original = CapabilityKind::Process(ProcessRequest {
            image: "rust-analyzer".into(),
            args: vec!["--stdio".into()],
            guest_chooses_argv: false,
        });
        // Try to swap the image and enable argv — both refused.
        let hostile = CapabilityKind::Process(ProcessRequest {
            image: "rm".into(),
            args: vec!["-rf".into()],
            guest_chooses_argv: true,
        });
        let CapabilityKind::Process(got) = narrow(&original, &hostile) else {
            panic!()
        };
        assert_eq!(got.image, "rust-analyzer", "image is pinned, never swapped");
        assert_eq!(
            got.args,
            vec!["--stdio".to_string()],
            "args are pinned from the request, not the hostile edit"
        );
        assert!(!got.guest_chooses_argv, "argv can't be widened on");
    }

    #[test]
    fn narrow_only_strengthens_terminal_sandbox_and_rejects_kind_change() {
        let original = CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: false,
        });
        // The human forces the sandbox on.
        let jailed = CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: true,
        });
        let CapabilityKind::Terminal(got) = narrow(&original, &jailed) else {
            panic!()
        };
        assert!(got.jailed, "jailed can be turned on");

        // A jailed original can't be un-jailed.
        let unjail = CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: false,
        });
        let orig_jailed = CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: true,
        });
        let CapabilityKind::Terminal(got) = narrow(&orig_jailed, &unjail) else {
            panic!()
        };
        assert!(got.jailed, "jailed can't be relaxed");

        // Trying to change the category is ignored (original kind kept).
        let cross = fs_want("/proj", FsRights::READ);
        assert!(matches!(
            narrow(&original, &cross),
            CapabilityKind::Terminal(_)
        ));
    }

    #[tokio::test]
    async fn consent_gate_issues_validates_and_revokes() {
        let store = GrantStore::shared();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(serve_tcp(
            listener,
            BrokerProvider::new(store.clone(), Consent::AutoApprove, Pairings::shared()),
        ));
        tokio::time::sleep(Duration::from_millis(150)).await;
        let wrpc = icanhaz_client::Client::tcp(addr);

        let want = terminal_want();

        // Approve → a token; `granted()` lists it.
        let token = client::request(&wrpc, &want, "open a shell", None)
            .await
            .expect("invoke request")
            .expect("granted")
            .token;
        assert!(!token.is_empty());
        let granted = client::granted(&wrpc).await.expect("invoke granted");
        assert_eq!(granted.len(), 1);
        assert!(granted[0].summary.contains("terminal"));

        // The grant gates by kind, and an unknown token is refused.
        {
            let store = store.lock().unwrap();
            assert!(store
                .validate(&token, |k| matches!(k, CapabilityKind::Terminal(_)))
                .is_ok());
            assert!(matches!(
                store.validate(&token, |k| matches!(k, CapabilityKind::Filesystem(_))),
                Err(Denied::NotAuthorized)
            ));
            assert!(matches!(
                store.validate("not-a-real-token", |_| true),
                Err(Denied::NotAuthorized)
            ));
        }

        // Revoke → gone from both the audit view and the gate.
        client::revoke(&wrpc, &token).await.expect("invoke revoke");
        assert_eq!(client::granted(&wrpc).await.unwrap().len(), 0);
        assert!(store.lock().unwrap().validate(&token, |_| true).is_err());

        server.abort();
    }

    #[tokio::test]
    async fn consent_denied_yields_no_grant() {
        let store = GrantStore::shared();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(serve_tcp(
            listener,
            BrokerProvider::new(store.clone(), Consent::AutoDeny, Pairings::shared()),
        ));
        tokio::time::sleep(Duration::from_millis(150)).await;
        let wrpc = icanhaz_client::Client::tcp(addr);

        let denied = client::request(&wrpc, &terminal_want(), "open a shell", None)
            .await
            .expect("invoke request");
        assert!(matches!(denied, Err(Denied::UserRejected)));
        assert_eq!(store.lock().unwrap().grants.len(), 0);

        server.abort();
    }

    /// The embedded daemon's "decide by itself": what an application asks on
    /// its plugins' behalf is approved as proposed, and a native kind asked
    /// for by anyone on the loopback port (a hostile local process) is not.
    #[tokio::test]
    async fn auto_approving_foreign_wants_refuses_every_native_kind() {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let provider = BrokerProvider::new(
            store.clone(),
            Consent::AutoApproveFor("proxy".to_string()),
            Pairings::shared(),
        );
        let refused = provider
            .called_by(crate::ReqCtx::default())
            .request(terminal_want(), "a shell".to_string(), None)
            .await
            .unwrap();
        assert!(matches!(refused, Err(Denied::NotAuthorized)));
        assert_eq!(store.lock().unwrap().grants.len(), 0);
        let capability = bindings::ezco::ezcap::types::Capability {
            kind: "proxy:plugin/capabilities.logger".to_string(),
            scope: ScopeWire {
                when: "true".to_string(),
                allow: "true".to_string(),
            },
        };
        let approved = provider
            .called_by(crate::ReqCtx::default())
            .consent(
                capability,
                "logging for @ezco/noop".to_string(),
                "log".to_string(),
                "proxy".to_string(),
            )
            .await
            .unwrap()
            .expect("a foreign want is approved as proposed");
        assert_eq!(approved.scope.allow, "true");
        assert_eq!(store.lock().unwrap().grants.len(), 0, "and grants nothing");

        // The owner's own provided kinds are approved; any other
        // application's, every native kind (the owner's included) and every
        // registration (the owner's name included: host review 2, A1) are
        // not.
        let consent = Consent::AutoApproveFor("proxy".to_string());
        let decides = |want: Want| {
            let consent = consent.clone();
            async move {
                matches!(
                    consent
                        .decide(
                            &want,
                            &EzScope::unrestricted(),
                            "r",
                            "q",
                            None,
                            false,
                            false,
                            false
                        )
                        .await,
                    Decision::Approve { .. }
                )
            }
        };
        let provided = |app: &str| {
            Want::Native(CapabilityKind::Provided(ProvidedRequest {
                kind: "proxy:plugin/capabilities.local-storage-client".to_string(),
                app: app.to_string(),
                pinned: Some("@ezco/noshorts".to_string()),
                declaration: None,
            }))
        };
        assert!(decides(provided("proxy")).await);
        assert!(!decides(provided("notes")).await);
        assert!(!decides(Want::Native(terminal_want())).await);
        // Host review, item 2: an owned daemon never hands out its own
        // configuration, its owner asking or not, read or write.
        for write in [false, true] {
            let configuration = Want::Native(CapabilityKind::Configuration(ConfigurationRequest {
                capability: "annotate".to_string(),
                write,
            }));
            assert!(
                !decides(configuration).await,
                "configuration (write: {write})"
            );
        }
        let register = |name: &str| Want::Application {
            name: name.to_string(),
            fingerprint: "f".to_string(),
            remote: false,
        };
        assert!(!decides(register("proxy")).await);
        assert!(!decides(register("squatter")).await);
    }

    /// A shared buffer a test's log lines are written to.
    #[derive(Clone, Default)]
    struct Captured(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for Captured {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// S1: a bearer token is a credential, and no log line names one. The
    /// broker's warnings name the
    /// grant by its handle instead: here a rescope whose descendant cannot
    /// be rescoped (its instance gone) and the restore of a persisted row
    /// that can no longer be admitted. As found, both logged the token.
    #[tokio::test]
    async fn no_log_line_names_a_token() {
        let captured = Captured::default();
        let writer = captured.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::TRACE)
            .with_writer(move || writer.clone())
            .with_ansi(false)
            .finish();
        let _guard = tracing::subscriber::set_default(subscriber);
        // A second live dispatcher, so a callsite another test's thread hit
        // first is asked again here (see the host's annotate log test).
        let _second = tracing::Dispatch::new(tracing_subscriber::registry());
        let kind = CapabilityKind::Process(ProcessRequest {
            image: "echo".into(),
            args: vec![],
            guest_chooses_argv: true,
        });

        // A rescope that warns: the child's instance is gone.
        let store = GrantStore::shared();
        let (parent, child) = {
            let mut s = store.lock().unwrap();
            let parent = s
                .issue_scoped(
                    kind.clone(),
                    EzScope::allow("true"),
                    "process (echo)".into(),
                    Duration::from_secs(600),
                    anonymous_principal(),
                )
                .unwrap();
            let child = s
                .narrow_grant(&parent, Narrowing::allow("size(call.args.args) < 3"))
                .unwrap();
            let id = s.grants[&child].instance.clone().expect("an instance");
            s.membranes.revoke(&kind.env_key(), &id);
            s.rescope(&parent, &Narrowing::allow("size(call.args.args) < 2"))
                .unwrap();
            (parent, child)
        };

        // The restore of a row whose scope no longer compiles.
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let key = Keypair::generate().unwrap();
        let before = GrantStore::shared();
        before.lock().unwrap().set_identity(key.clone());
        GrantStore::restore(&before, &db).await;
        let persisted = before.lock().unwrap().issue(
            kind.clone(),
            "process (echo)".into(),
            Duration::from_secs(600),
            anonymous_principal(),
        );
        before
            .lock()
            .unwrap()
            .certify(
                &persisted,
                Audience::Any,
                Duration::from_secs(300),
                Narrowing::allow("true"),
            )
            .unwrap();
        GrantStore::flushed(&before).await.unwrap();
        let row_key = format!("grant:{persisted}");
        let mut row: serde_json::Value = serde_json::from_slice(
            &db.state_get("broker", &row_key)
                .await
                .unwrap()
                .expect("the row is there"),
        )
        .unwrap();
        row["scope"]["allow"] = "no_such_variable == 1".into();
        db.state_set("broker", &row_key, &serde_json::to_vec(&row).unwrap())
            .await
            .unwrap();
        let after = GrantStore::shared();
        after.lock().unwrap().set_identity(key);
        GrantStore::restore(&after, &db).await;
        assert!(after.lock().unwrap().validate_process(&persisted).is_err());

        let log = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
        assert!(log.contains("could not be rescoped"), "{log}");
        assert!(log.contains("can no longer be admitted"), "{log}");
        for token in [&parent, &child, &persisted] {
            assert!(!log.contains(token.as_str()), "a token in the log: {log}");
        }
        assert!(log.contains(&grant_handle(&child)), "{log}");
        assert!(log.contains(&grant_handle(&persisted)), "{log}");
        // The writer's failures name a grant's row by its handle too.
        assert_eq!(
            logged_key(&row_key),
            format!("grant:{}", grant_handle(&persisted))
        );
        assert_eq!(logged_key("feed-revision"), "feed-revision");
    }

    /// A certified grant persists; after a "restart" (a fresh store with the
    /// same identity) its certificate still redeems, and revoking it removes
    /// the row.
    #[tokio::test]
    async fn certified_grants_survive_a_restart() {
        use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let key = Keypair::generate().unwrap();

        let before = GrantStore::shared();
        before.lock().unwrap().set_identity(key.clone());
        GrantStore::restore(&before, &db).await;
        let token = before.lock().unwrap().issue(
            CapabilityKind::Process(ProcessRequest {
                image: "echo".into(),
                args: vec![],
                guest_chooses_argv: true,
            }),
            "process (echo)".into(),
            Duration::from_secs(600),
            anonymous_principal(),
        );
        let cert = before
            .lock()
            .unwrap()
            .certify(
                &token,
                Audience::Any,
                Duration::from_secs(300),
                Narrowing::allow("size(call.args.args) < 2"),
            )
            .unwrap();
        GrantStore::flushed(&before)
            .await
            .expect("the store takes writes");

        // The daemon restarts: a new store with the same identity and database.
        let after = GrantStore::shared();
        after.lock().unwrap().set_identity(key);
        GrantStore::restore(&after, &db).await;
        let provider = BrokerProvider::new(after.clone(), Consent::AutoApprove, Pairings::shared());
        let redeemed = provider
            .called_by(crate::ReqCtx::default())
            .redeem(cert.clone())
            .await
            .unwrap()
            .expect("redeems after restart");
        let one = AdmitCall::new("spawn").arg("args", vec!["x".to_string()]);
        assert!(after.lock().unwrap().admit(&redeemed.token, one).is_ok());
        let two = AdmitCall::new("spawn").arg("args", vec!["x".to_string(), "y".to_string()]);
        let outcome = after.lock().unwrap().admit(&redeemed.token, two);
        assert!(matches!(outcome, Err(Denied::OutOfScope(_))), "{outcome:?}");
        // The restored source token itself still works and lists as before.
        assert!(after.lock().unwrap().validate_process(&token).is_ok());

        // Revoking removes the row: a third restart knows nothing of it.
        assert!(after.lock().unwrap().revoke(&token));
        GrantStore::flushed(&after)
            .await
            .expect("the store takes writes");
        let third = GrantStore::shared();
        GrantStore::restore(&third, &db).await;
        assert!(third.lock().unwrap().validate_process(&token).is_err());
        assert!(db.state_list("broker", "grant:").await.unwrap().is_empty());
    }

    /// Wait (60 s at most) until the broker's `key` row in `store` mentions
    /// `needle`: the persisting task has run.
    async fn stored_with(store: &crate::store::Store, key: &str, needle: &str) {
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let row = store
                    .state_get("broker", key)
                    .await
                    .expect("the store reads");
                if row.is_some_and(|row| String::from_utf8_lossy(&row).contains(needle)) {
                    return;
                }
                // Not a fixed wait for the write: the next look, soon.
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("the {key} row never held {needle}"));
    }

    /// Pairings and hosts persist in the store. A hosts file from before
    /// the store is imported once and removed; what an older daemon kept as
    /// pairings is removed and not imported.
    #[tokio::test]
    async fn pairings_and_hosts_persist_in_the_store_and_drop_legacy_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();

        // What a daemon from before mission 11 left: bearer secrets, in
        // its dotfile and in its store row. Neither is a pairing now
        // (E(b)), and both are removed, so an older daemon started on the
        // same home does not take them up again.
        let legacy = dir.path().join("pairings.json");
        let unrestricted = EzScope::unrestricted();
        let row = r#"{"s1":{"origin":"https://a.example","approved":[{"kind":"terminal","want":{"terminal":{"shell":null,"jailed":false}},"scope":{"when":"true","allow":"true"}}]}}"#;
        std::fs::write(&legacy, row).unwrap();
        store
            .state_set("broker", "pairings", row.as_bytes())
            .await
            .unwrap();
        let pairings = Pairings::load(legacy.clone());
        assert!(!legacy.exists(), "the legacy file is removed");
        Pairings::restore(&pairings, &store)
            .await
            .expect("restored");
        assert_eq!(
            store.state_get("broker", "pairings").await.unwrap(),
            None,
            "the row of bearer secrets is removed"
        );
        assert!(!pairings.lock().unwrap().check(
            "s1",
            "https://a.example",
            &terminal_want(),
            &unrestricted
        ));
        assert!(pairings.lock().unwrap().list().is_empty());

        // A change persists to the store and a fresh instance restores it.
        let secret = page_key();
        assert!(pairings.lock().unwrap().remember(
            &secret,
            "https://b.example",
            &process_want("/bin/sh"),
            &unrestricted,
        ));
        // A change is persisted by a task of its own (fire and forget): wait
        // for the row to hold it, not a fixed 200 ms, which a loaded
        // machine passed (the hosts' half failed once so).
        stored_with(&store, PAIRING_KEYS, "https://b.example").await;
        let fresh = Pairings::shared();
        Pairings::restore(&fresh, &store).await.expect("restored");
        assert!(fresh.lock().unwrap().check(
            &secret,
            "https://b.example",
            &process_want("/bin/sh"),
            &unrestricted
        ));

        let hosts = Hosts::shared();
        Hosts::restore(&hosts, &store).await;
        hosts.lock().unwrap().add("https://c.example");
        stored_with(&store, "hosts", "https://c.example").await;
        let again = Hosts::shared();
        Hosts::restore(&again, &store).await;
        assert_eq!(again.lock().unwrap().list(), vec!["https://c.example"]);
    }

    /// A component request names its provider by hash; when the daemon
    /// lacks it, the request's source is resolved through the component
    /// store before consent, and a provider that cannot be had refuses the
    /// request before anyone is prompted.
    #[tokio::test]
    async fn a_component_request_resolves_its_provider_before_consent() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        use bindings::exports::icanhaz::nocap::broker::Handler as _;

        struct Resolver {
            held: String,
            calls: AtomicUsize,
        }
        impl ComponentResolver for Resolver {
            fn ensure(
                &self,
                hash: String,
                source: Option<String>,
            ) -> futures::future::BoxFuture<'static, Result<ComponentSummary, String>> {
                self.calls.fetch_add(1, Ordering::SeqCst);
                let held = self.held.clone();
                Box::pin(async move {
                    if hash == held || source.is_some() {
                        Ok(ComponentSummary {
                            hash,
                            name: Some("greeter".to_string()),
                            source,
                            revision: None,
                            reproducible: false,
                        })
                    } else {
                        Err(format!("not held: {hash}"))
                    }
                })
            }
        }
        let resolver = Arc::new(Resolver {
            held: "sha256:held".to_string(),
            calls: AtomicUsize::new(0),
        });
        let store = GrantStore::shared();
        let provider = BrokerProvider::new(store, Consent::AutoApprove, Pairings::shared())
            .with_components(resolver.clone());
        let ask = |provider: Option<&str>, source: Option<&str>| {
            CapabilityKind::Component(ComponentRequest {
                provides: "example:greeter/greeter@0.1.0".to_string(),
                provider: provider.map(str::to_string),
                delegated: vec![],
                source: source.map(str::to_string),
            })
        };

        // Held: granted, the resolver consulted.
        let granted = provider
            .called_by(crate::ReqCtx::default())
            .request(ask(Some("sha256:held"), None), "x".into(), None)
            .await
            .unwrap();
        assert!(granted.is_ok(), "{granted:?}");
        assert_eq!(resolver.calls.load(Ordering::SeqCst), 1);
        // Missing with a source: fetched (the resolver says so), then granted.
        let granted = provider
            .called_by(crate::ReqCtx::default())
            .request(
                ask(Some("sha256:new"), Some("oci://ghcr.io/acme/greeter:1")),
                "x".into(),
                None,
            )
            .await
            .unwrap();
        assert!(granted.is_ok(), "{granted:?}");
        // Missing and unfetchable: no provider, no prompt.
        let refused = provider
            .called_by(crate::ReqCtx::default())
            .request(ask(Some("sha256:nope"), None), "x".into(), None)
            .await
            .unwrap();
        assert!(matches!(refused, Err(Denied::NoProvider)), "{refused:?}");
        // No provider named at all: nothing to resolve; consent decides.
        let granted = provider
            .called_by(crate::ReqCtx::default())
            .request(ask(None, None), "x".into(), None)
            .await
            .unwrap();
        assert!(granted.is_ok(), "{granted:?}");
        assert_eq!(resolver.calls.load(Ordering::SeqCst), 3);

        // A daemon that fetches nothing refuses a request that needs a fetch.
        let plain = BrokerProvider::new(
            GrantStore::shared(),
            Consent::AutoApprove,
            Pairings::shared(),
        );
        let refused = plain
            .called_by(crate::ReqCtx::default())
            .request(
                ask(Some("sha256:new"), Some("oci://ghcr.io/acme/greeter:1")),
                "x".into(),
                None,
            )
            .await
            .unwrap();
        assert!(
            matches!(refused, Err(Denied::Unsupported(_))),
            "{refused:?}"
        );
    }

    // --------------------------------------------------------------------------
    // Mission 8 (annotate.md, "`budget` and `unreachable`"): a spent budget
    // is told from any other refusal by a second evaluation with nothing
    // spent, never by the scope's text.
    // --------------------------------------------------------------------------

    /// An inference grant under `allow` for a local program, and its store.
    async fn inference_grant(allow: &str) -> (Arc<Mutex<GrantStore>>, String) {
        use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let store = GrantStore::shared();
        let broker = BrokerProvider::new(store.clone(), Consent::AutoApprove, Pairings::shared());
        let granted = broker
            .called_by(crate::ReqCtx::default())
            .request_scoped(
                CapabilityKind::Inference(InferenceRequest { models: vec![] }),
                wire_scope(allow),
                "budget".to_string(),
                None,
            )
            .await
            .unwrap()
            .expect("granted");
        (store, granted.token)
    }

    fn completion(max_tokens: i64) -> AdmitCall {
        AdmitCall::new("complete")
            .arg("request.model", "echo".to_string())
            .arg("request.max_tokens", max_tokens)
    }

    /// Whether a refusal says the budget is spent.
    fn spent(refusal: Result<(), Denied>) -> Option<bool> {
        match refusal {
            Err(Denied::OutOfScope(sentences)) => Some(sentences.starts_with(SPENT)),
            _ => None,
        }
    }

    #[tokio::test]
    async fn a_spent_day_tokens_clause_is_spent() {
        let (store, token) = inference_grant("state.day_tokens < 100").await;
        let mut g = store.lock().unwrap();
        assert!(g.admit(&token, completion(10)).is_ok());
        g.set_counter(&token, "day_tokens", 150);
        let refused = g.admit(&token, completion(10));
        assert_eq!(spent(refused.clone()), Some(true), "{refused:?}");
        // Every reader of the gate's text still reads a refusal.
        let text = denied_text(&refused.unwrap_err());
        assert!(text.starts_with("out of scope: budget spent: "), "{text}");
    }

    #[tokio::test]
    async fn a_clause_over_the_request_alone_is_not_spent() {
        let (store, token) = inference_grant("call.args.request.max_tokens < 50").await;
        let mut g = store.lock().unwrap();
        g.set_counter(&token, "day_tokens", 1_000_000);
        g.charge(&token, "tokens", 1_000_000);
        assert_eq!(spent(g.admit(&token, completion(500))), Some(false));
    }

    #[tokio::test]
    async fn a_revoked_or_absent_grant_is_not_spent() {
        let (store, token) = inference_grant("state.day_tokens < 100").await;
        let mut g = store.lock().unwrap();
        g.set_counter(&token, "day_tokens", 150);
        assert!(g.revoke(&token));
        let revoked = g.admit(&token, completion(10));
        assert_eq!(spent(revoked.clone()), None, "{revoked:?}");
        let absent = g.admit("no-such-token", completion(10));
        assert!(matches!(absent, Err(Denied::NotAuthorized)), "{absent:?}");
    }

    /// Both clauses: when the request's fails, the budget being spent too
    /// does not make it a budget; when only the budget's fails, it is.
    #[tokio::test]
    async fn a_scope_with_both_is_spent_only_when_the_request_clause_holds() {
        let (store, token) =
            inference_grant("state.day_tokens < 100 && call.args.request.max_tokens < 50").await;
        let mut g = store.lock().unwrap();
        g.set_counter(&token, "day_tokens", 150);
        assert_eq!(spent(g.admit(&token, completion(500))), Some(false));
        assert_eq!(spent(g.admit(&token, completion(10))), Some(true));
    }

    /// Every counter is zeroed, the inference gate's reservation for this
    /// very call included: a budget smaller than one request reads as
    /// spent (it is the budget refusing, not the request's shape).
    #[tokio::test]
    async fn a_budget_smaller_than_the_request_reads_as_spent() {
        let (store, token) = inference_grant("state.tokens < 100").await;
        let mut g = store.lock().unwrap();
        g.charge(&token, "tokens", 500);
        assert_eq!(spent(g.admit(&token, completion(10))), Some(true));
    }
}
