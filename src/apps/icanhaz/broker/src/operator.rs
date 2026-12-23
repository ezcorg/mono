// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz:nocap/operator` over wRPC: what the tray does with grants and
//! applications (list with spend, narrow, revoke; the remote switch), for a
//! daemon with no tray. `icanhaz grants …` and `icanhaz applications …`
//! call it over the daemon's Unix socket.
//!
//! # Who may call it
//!
//! The operator, and nobody else: every function passes
//! [`crate::operator_only`] first, the one gate the component store's
//! operator functions pass too, whose decision is
//! [`AsOrigin::is_operator`] (access round 3, E3 with E8: the daemon's
//! `0600` socket from its own uid). A page, an iroh peer, an application
//! session and a loopback TCP caller are refused before anything is read.
//! The interface is served on every transport like the rest of the control
//! plane, so the refusal is the gate's, not a transport's absence.
//!
//! # Handles, not tokens
//!
//! A grant's bearer token is its authority; the listing names it by
//! [`grant_handle`] instead, and every function taking a grant resolves a
//! handle (or a unique prefix of one) to the token here, at the daemon. No
//! reply carries a token, so the command line never prints one.

use std::sync::{Arc, Mutex};

use crate::applications::Applications;
use crate::broker::{
    denied_text, grant_handle, lock_store, rescope_and_unpair, revoke_and_unpair, CapabilityKind,
    GrantKind as _, GrantStore, GrantView, ScopeText,
};
use crate::{operator_only, Called};

/// The `operator-wrpc` bindings, generated once in `icanhaz-client`.
pub mod bindings {
    pub use icanhaz_client::bindings::operator::*;
}

/// The generated wRPC **client** stubs (`grants`, `narrow`, `revoke`, …).
pub use bindings::icanhaz::nocap::operator as client;

use crate::broker::bindings::ezco::ezcap::types::Scope as ScopeWire;
use bindings::exports::icanhaz::nocap::operator::{
    ApplicationEntry, Counter, DiscoveredModel, GrantEntry, ScopeView, ServingDeclaration,
};

/// The shortest handle prefix a function accepts: shorter ones would match
/// half a store by accident.
pub const MIN_HANDLE_PREFIX: usize = 4;

/// The operator interface's handler, over an applications registry (which
/// holds the broker, so its grant store and pairings).
#[derive(Clone)]
pub struct Operator {
    apps: Applications,
}

impl Operator {
    pub fn new(apps: Applications) -> Self {
        Self { apps }
    }

    fn grants(&self) -> &Arc<Mutex<GrantStore>> {
        self.apps.broker().grants()
    }

    /// The live grant `handle` names: a full handle, or a prefix of one at
    /// least [`MIN_HANDLE_PREFIX`] long that names exactly one grant.
    pub fn resolve(&self, handle: &str) -> Result<String, String> {
        let wanted = handle.trim().to_ascii_lowercase();
        if wanted.len() < MIN_HANDLE_PREFIX || !wanted.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(format!(
                "`{handle}` is not a grant handle: {MIN_HANDLE_PREFIX} to 16 hex digits, \
                 as `icanhaz grants list` prints them"
            ));
        }
        let store = lock_store(self.grants());
        let mut matching = store
            .active_grants()
            .into_iter()
            .filter(|g| g.handle.starts_with(&wanted));
        match (matching.next(), matching.next()) {
            (Some(one), None) => Ok(one.id),
            (None, _) => Err(format!("no live grant has the handle `{wanted}`")),
            (Some(_), Some(_)) => Err(format!(
                "`{wanted}` names more than one grant: give more of its handle"
            )),
        }
    }

    /// Every live grant, in the tray's order (application, subject, holder,
    /// kind), with no token in any field.
    pub fn list(&self) -> Vec<GrantEntry> {
        let store = lock_store(self.grants());
        let mut out: Vec<GrantEntry> = store
            .active_grants()
            .into_iter()
            .filter_map(|view| {
                // A grant that lapsed between the listing and here is left out.
                let (kind, _, _, _) = store.inspect(&view.id).ok()?;
                Some(entry(view, &kind))
            })
            .collect();
        out.sort_by(|a, b| {
            let key = |g: &GrantEntry| {
                (
                    g.app.clone(),
                    g.subject.clone(),
                    g.holder.clone(),
                    g.kind.clone(),
                    g.what.clone(),
                    g.handle.clone(),
                )
            };
            key(a).cmp(&key(b))
        });
        out
    }

    /// The scope `token`'s grant would have with `clause` conjoined, and
    /// the narrowing that makes it: the tray's `check_grant_narrowing`. The
    /// clause goes to `allow`, or to `when` for an opaque grant (an event
    /// grant's filter, as the tray's window does it), through the one
    /// canonicalising entry ([`ezcap::Narrowing::canonical`]: the parser,
    /// the size and depth caps), then is type-checked against the grant's
    /// kind. The result is checked to be contained in the scope it had
    /// ([`ezcap::types::Scope::contains`]): conjoining cannot widen, and
    /// this says so rather than trusting it.
    fn preview(
        &self,
        token: &str,
        clause: &str,
    ) -> Result<(ezcap::Narrowing, ezcap::types::Scope), String> {
        let store = lock_store(self.grants());
        let (kind, scope, _, _) = store
            .inspect(token)
            .map_err(|_| "that grant is no longer live".to_string())?;
        let clause = clause.trim();
        if clause.is_empty() {
            return Err("nothing to narrow by: give one CEL clause".to_string());
        }
        let opaque = store
            .active_grants()
            .into_iter()
            .find(|g| g.id == token)
            .is_some_and(|g| g.opaque);
        let raw = if opaque {
            ezcap::Narrowing {
                when: Some(clause.to_string()),
                allow: None,
            }
        } else {
            ezcap::Narrowing {
                when: None,
                allow: Some(clause.to_string()),
            }
        };
        let extra = raw.canonical().map_err(|e| e.to_string())?;
        let narrowed = scope.narrowed(&extra);
        store.check_scope(&kind, &narrowed)?;
        if !scope.contains(&narrowed) {
            // Unreachable while narrowing only conjoins; refused if it ever
            // is not, rather than applied.
            return Err("that clause would not leave the scope narrower".to_string());
        }
        Ok((extra, narrowed))
    }

    pub fn check(&self, handle: &str, clause: &str) -> Result<ScopeView, String> {
        let token = self.resolve(handle)?;
        let (_, scope) = self.preview(&token, clause)?;
        Ok(scope_view(&scope))
    }

    /// Narrow in place, as the tray's `narrow_grant`: checked first, then
    /// [`rescope_and_unpair`] (the same token, the lineage's counters
    /// carried on, a site's covering pairing forgotten), answered once
    /// durable with the scope as it now stands.
    pub async fn narrow(&self, handle: &str, clause: &str) -> Result<ScopeView, String> {
        let token = self.resolve(handle)?;
        let (extra, _) = self.preview(&token, clause)?;
        rescope_and_unpair(self.grants(), self.apps.broker().pairings(), &token, &extra)
            .await
            .map_err(|d| denied_text(&d))?;
        let (_, scope, _, _) = lock_store(self.grants())
            .inspect(&token)
            .map_err(|_| "that grant is no longer live".to_string())?;
        tracing::info!(grant = %grant_handle(&token), "narrowed by the operator");
        Ok(scope_view(&scope))
    }

    /// Revoke, as the tray's "Revoke": the grant, its lineage's children
    /// and a site's covering pairing; an application's feed records it.
    pub async fn revoke(&self, handle: &str) -> Result<bool, String> {
        let token = self.resolve(handle)?;
        let revoked = revoke_and_unpair(self.grants(), self.apps.broker().pairings(), &token)
            .await
            .map_err(|e| format!("revoked, but could not persist: {e}"))?;
        tracing::info!(grant = %grant_handle(&token), "revoked by the operator");
        Ok(revoked)
    }

    pub fn applications(&self) -> Vec<ApplicationEntry> {
        self.apps
            .list()
            .into_iter()
            .map(|a| ApplicationEntry {
                name: a.name,
                fingerprint: a.fingerprint,
                configured: a.configured,
                registered_unix: a.registered_unix,
                connected: a.connected,
                remote: a.remote,
                grants: u32::try_from(a.grants).unwrap_or(u32::MAX),
            })
            .collect()
    }
}

/// What a grant is of, without its scope, and who provides it: the
/// kind's own summary, or for a kind an application provides its
/// resource's name in that application's WIT
/// (`proxy:plugin/capabilities.local-storage-client` is
/// `local-storage-client`) and the application. The tray's Grants tab
/// labels a grant the same way (`consent::list_grants_in`).
pub fn what_of(kind: &CapabilityKind) -> (String, Option<String>) {
    match kind {
        CapabilityKind::Provided(p) => {
            let resource = p.kind.rsplit('/').next().unwrap_or(&p.kind);
            let resource = resource
                .split_once('.')
                .map_or(resource, |(_, r)| r)
                .to_string();
            (resource, Some(p.app.clone()))
        }
        other => (other.summarize(), None),
    }
}

fn scope_view(scope: &ezcap::types::Scope) -> ScopeView {
    let text = ScopeText::of(scope);
    ScopeView {
        scope: ScopeWire {
            when: scope.when.clone(),
            allow: scope.allow.clone(),
        },
        when_text: text.when,
        allow_text: text.allow,
    }
}

/// A grant's entry: its view with the token dropped (`id` and `parent`
/// are not carried; their handles are).
fn entry(view: GrantView, kind: &CapabilityKind) -> GrantEntry {
    let (what, provided_by) = what_of(kind);
    GrantEntry {
        handle: view.handle,
        holder: view.holder,
        app: view.app,
        subject: view.subject,
        kind: view.kind,
        what,
        provided_by,
        via: view.via,
        scope: scope_view(&view.scope_cel),
        opaque: view.opaque,
        counters: view
            .counters
            .into_iter()
            .map(|(name, value)| Counter { name, value })
            .collect(),
        day: view.day,
        issued_unix: view.issued_unix,
        parent: view.parent_handle,
        expires_in_secs: view.expires_in_secs,
        forever: view.forever,
    }
}

impl bindings::exports::icanhaz::nocap::operator::Handler for Called<Operator> {
    async fn grants(&self) -> std::io::Result<Result<Vec<GrantEntry>, String>> {
        let cx = &self.cx;
        Ok(operator_only(cx, "listing grants").map(|()| self.list()))
    }

    async fn check_narrowing(
        &self,
        handle: String,
        clause: String,
    ) -> std::io::Result<Result<ScopeView, String>> {
        let cx = &self.cx;
        Ok(operator_only(cx, "narrowing grants").and_then(|()| self.check(&handle, &clause)))
    }

    async fn narrow(
        &self,
        handle: String,
        clause: String,
    ) -> std::io::Result<Result<ScopeView, String>> {
        let cx = &self.cx;
        if let Err(e) = operator_only(cx, "narrowing grants") {
            return Ok(Err(e));
        }
        Ok(Operator::narrow(&self.provider, &handle, &clause).await)
    }

    async fn revoke(&self, handle: String) -> std::io::Result<Result<bool, String>> {
        let cx = &self.cx;
        if let Err(e) = operator_only(cx, "revoking grants") {
            return Ok(Err(e));
        }
        Ok(Operator::revoke(&self.provider, &handle).await)
    }

    async fn applications(&self) -> std::io::Result<Result<Vec<ApplicationEntry>, String>> {
        let cx = &self.cx;
        Ok(operator_only(cx, "listing applications")
            .map(|()| Operator::applications(&self.provider)))
    }

    async fn discover_models(
        &self,
        backend: String,
    ) -> std::io::Result<Result<Vec<DiscoveredModel>, String>> {
        let cx = &self.cx;
        // The backend's key is used and what its account can see is told:
        // the operator's only, like everything here.
        if let Err(e) = operator_only(cx, "discovering a backend's models") {
            return Ok(Err(e));
        }
        Ok(match self.apps.discovery() {
            Some(discover) => discover(backend).await.map(|models| {
                models
                    .into_iter()
                    .map(|(id, lifecycle)| DiscoveredModel { id, lifecycle })
                    .collect()
            }),
            None => Err("this daemon has no inference backends to ask".to_string()),
        })
    }

    async fn declared_wit(
        &self,
        application: String,
        interface: String,
    ) -> std::io::Result<Result<ServingDeclaration, String>> {
        let cx = &self.cx;
        // What an application serves is the operator's to see (the window
        // lists it); a page, a peer or an application learns none of it.
        if let Err(e) = operator_only(cx, "reading what an application serves") {
            return Ok(Err(e));
        }
        Ok(self
            .apps
            .declared_wit(&application, &interface)
            .map(|(interface, digest, wit)| ServingDeclaration {
                interface,
                digest,
                wit: wit.into(),
            }))
    }

    async fn set_application_remote(
        &self,
        name: String,
        remote: bool,
    ) -> std::io::Result<Result<(), String>> {
        let cx = &self.cx;
        if let Err(e) = operator_only(cx, "changing an application's remote binding") {
            return Ok(Err(e));
        }
        Ok(self.apps.set_remote(&name, remote).await)
    }
}

#[cfg(test)]
mod discovery_tests {
    use super::*;
    use crate::broker::{BrokerProvider, Consent, GrantStore, Pairings};
    use crate::{AppSessions, ReqCtx};
    use bindings::exports::icanhaz::nocap::operator::Handler as _;

    fn operator() -> Operator {
        let broker =
            BrokerProvider::new(GrantStore::shared(), Consent::AutoDeny, Pairings::shared());
        Operator::new(Applications::new(broker, AppSessions::new()))
    }

    /// B5: `discover-models` uses a backend's key and tells what its account
    /// sees: a page, a peer, an application and a loopback caller are each
    /// refused before the daemon's discovery runs; the operator's socket
    /// reaches it.
    #[tokio::test]
    async fn only_the_operator_discovers_models() {
        let op = operator();
        let asked = Arc::new(Mutex::new(0usize));
        let count = asked.clone();
        op.apps.set_discovery(Arc::new(move |backend: String| {
            *count.lock().expect("not poisoned") += 1;
            Box::pin(async move {
                Ok(vec![(
                    format!("{backend}-model"),
                    Some("deprecated".to_string()),
                )])
            })
        }));
        let peer = ezcap::Keypair::generate().expect("randomness").public();
        let refused = [
            ReqCtx {
                origin: Some("https://page.example".into()),
                ..ReqCtx::default()
            },
            ReqCtx {
                peer: Some(peer),
                ..ReqCtx::default()
            },
            ReqCtx {
                app: Some("proxy".into()),
                operator: true,
                ..ReqCtx::default()
            },
            ReqCtx::default(),
        ];
        for cx in refused {
            let answer = op
                .called_by(cx)
                .discover_models("work".into())
                .await
                .expect("answered");
            assert!(answer.expect_err("refused").contains("the operator's"));
        }
        assert_eq!(
            *asked.lock().expect("not poisoned"),
            0,
            "nothing was asked for them"
        );
        let operator = ReqCtx {
            operator: true,
            ..ReqCtx::default()
        };
        let answer = op
            .called_by(operator)
            .discover_models("work".into())
            .await
            .expect("answered");
        let models = answer.expect("listed");
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "work-model");
        assert_eq!(models[0].lifecycle.as_deref(), Some("deprecated"));
    }
}
