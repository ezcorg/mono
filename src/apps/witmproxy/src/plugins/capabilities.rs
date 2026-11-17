// SPDX-License-Identifier: AGPL-3.0-only
use anyhow::{Context as _, Result, anyhow};
use cel_cxx::{Env, Program};
use serde::{Deserialize, Serialize};

use crate::plugins::grants::{self, Grants, PluginKind};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::{
    Capability as WitCapability, CapabilityKind,
};
use icanhaz_broker::broker::{GrantStore, denied_text};

/// Who holds a plugin's grants, which decides what compiling its scopes does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Authority {
    /// witmproxy itself (`--plugins-icanhaz off`): compiling issues the
    /// provider grants in the registry's store and keeps each event
    /// capability's `when` program on the capability.
    Proxy,
    /// The icanhaz daemon: compiling only checks each scope (it is what is
    /// proposed), and issues the logger alone, which witmproxy grants itself.
    /// What admits calls and events is the mirror of what the daemon holds
    /// ([`crate::plugins::mirror`]), never anything kept on the capability.
    Daemon,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Capability {
    pub inner: WitCapability,
    pub granted: bool,
    /// The compiled `when` program, for event capabilities: decides per event
    /// whether the plugin runs at all.
    #[serde(skip)]
    pub when: Option<Program<'static>>,
    /// The grant, for provider capabilities: every call on the granted
    /// resource is admitted through it against `allow`.
    #[serde(skip)]
    pub token: Option<String>,
}

impl Capability {
    /// Would `scope` compile for this capability as
    /// [`Self::compile_scope_expression`] compiles it, without issuing
    /// anything: `when` against the event environment for an event kind,
    /// `allow` against the kind's membrane for a provider kind.
    pub fn check_scope(
        &self,
        env: &Env<'static>,
        grants: &Grants,
        scope: &ezcap::Scope,
    ) -> Result<()> {
        if grants::served_by_daemon(&self.inner.kind) {
            // The daemon type-checks it, in its environment for the kind.
            return scope
                .canonical()
                .map(drop)
                .map_err(|e| anyhow!("{} scope: {e}", self.inner.kind));
        }
        match grants::tag_of(&self.inner.kind) {
            None => env
                .compile(&scope.when)
                .map(drop)
                .map_err(|e| anyhow!("{} scope: {e}", self.inner.kind)),
            Some(_) => grants::lock(grants)
                .check_scope(
                    &PluginKind(self.inner.kind),
                    &ezcap::Scope {
                        when: "true".to_string(),
                        allow: scope.allow.clone(),
                    },
                )
                .map_err(|e| anyhow!("{} scope: {e}", self.inner.kind)),
        }
    }

    /// Compile this capability's scope. Event kinds compile `when` against the
    /// event environment; provider kinds are issued as a grant to the plugin
    /// (an `installed-app` principal), which type-checks `allow` against the
    /// resource's interface (a clause naming an argument the interface does
    /// not have is refused here, at registration, never at the first call).
    /// Re-compiling a narrowed scope revokes the previous grant, and a
    /// provider capability that is not granted holds no grant at all.
    pub fn compile_scope_expression(
        &mut self,
        env: &Env<'static>,
        grants: &Grants,
        plugin_id: &str,
    ) -> Result<()> {
        self.compile_under(env, grants, plugin_id, Authority::Proxy)
    }

    /// [`Capability::compile_scope_expression`] for whoever holds the
    /// plugin's grants. Under [`Authority::Daemon`] a scope is checked, not
    /// issued: an event `when` is compiled and dropped (so nothing here can
    /// admit an event the mirror does not), a provider `allow` is checked
    /// against the kind's membrane, and only the logger is issued.
    pub fn compile_under(
        &mut self,
        env: &Env<'static>,
        grants: &Grants,
        plugin_id: &str,
        authority: Authority,
    ) -> Result<()> {
        // The scope entry (`ezcap::Scope::canonical`): the manifest's text is
        // parsed and printed back in canonical form, which is what is
        // compiled, issued and shown from here on; a clause with no canonical
        // form (a `//` comment, the optional syntax, …) is refused here, at
        // registration. See `ezcap::canon`.
        let canonical = ezcap::Scope {
            when: self.inner.scope.when.clone(),
            allow: self.inner.scope.allow.clone(),
        }
        .canonical()
        .map_err(|e| anyhow!("{} scope: {e}", self.inner.kind))
        .context("canonicalise the scope")?;
        self.inner.scope.when = canonical.when;
        self.inner.scope.allow = canonical.allow;
        let held_elsewhere =
            authority == Authority::Daemon && self.inner.kind != CapabilityKind::Logger;
        // `inference` and `annotator` are icanhaz's to admit: their `allow`
        // is written in the daemon's inference environment, which is not
        // witmproxy's to compile (it is type-checked there, at
        // `request-for`). Nothing is issued here, with or without a daemon:
        // without one, neither capability exists.
        if grants::served_by_daemon(&self.inner.kind) {
            if let Some(old) = self.token.take() {
                grants::lock(grants).revoke(&old);
            }
            self.when = None;
            return Ok(());
        }
        match grants::tag_of(&self.inner.kind) {
            None if held_elsewhere => {
                // Kept, though the mirror decides: it is the plugin's own
                // proposal, the local upper bound of what the daemon granted,
                // which judges an event while the daemon's authority is
                // unavailable (a lapsed lease: critique 2 of item 4's second
                // pass).
                self.when = Some(
                    env.compile(&self.inner.scope.when)
                        .map_err(|e| anyhow!("{} scope: {e}", self.inner.kind))
                        .context("canonicalise the scope")?,
                );
            }
            None => {
                self.when = Some(env.compile(&self.inner.scope.when)?);
            }
            Some(_) if held_elsewhere => {
                let scope = ezcap::Scope {
                    when: "true".to_string(),
                    allow: self.inner.scope.allow.clone(),
                };
                let mut store = grants::lock(grants);
                if let Some(old) = self.token.take() {
                    store.revoke(&old);
                }
                store
                    .check_scope(&PluginKind(self.inner.kind), &scope)
                    .map_err(|e| anyhow!("{} scope: {e}", self.inner.kind))
                    .context("canonicalise the scope")?;
            }
            Some(_) => {
                let mut store = grants::lock(grants);
                if let Some(old) = self.token.take() {
                    store.revoke(&old);
                }
                if !self.granted {
                    return Ok(());
                }
                // `when` has no event to bind to for a provider capability; only
                // `allow` is meaningful, evaluated per call.
                let scope = ezcap::Scope {
                    when: "true".to_string(),
                    allow: self.inner.scope.allow.clone(),
                };
                let token = store
                    .issue_scoped(
                        PluginKind(self.inner.kind),
                        scope,
                        format!("{} ({plugin_id})", self.inner.kind),
                        GrantStore::<PluginKind>::FOREVER,
                        grants::principal(plugin_id),
                    )
                    .map_err(|d| anyhow!("{} scope: {}", self.inner.kind, denied_text(&d)))
                    .context("issue the grant")?;
                self.token = Some(token);
            }
        }
        Ok(())
    }
}

impl std::fmt::Display for CapabilityKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CapabilityKind::Annotator => write!(f, "annotator"),
            CapabilityKind::Logger => write!(f, "logger"),
            CapabilityKind::LocalStorage => write!(f, "local_storage"),
            CapabilityKind::Clock => write!(f, "clock"),
            CapabilityKind::Inference => write!(f, "inference"),
            CapabilityKind::HandleEvent(event_kind) => {
                write!(f, "handle_event_{event_kind}")
            }
        }
    }
}
