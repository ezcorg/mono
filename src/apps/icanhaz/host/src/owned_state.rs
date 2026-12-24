// SPDX-License-Identifier: AGPL-3.0-only
//! What `icanhaz:nocap/state` and `icanhaz:nocap/settings` run on: whose a
//! call is, decided from the grant alone, and the store and declarations
//! behind it (`wit/host.wit` has the contract; `raw.rs` the bindings).
//!
//! The whole security of these two interfaces is in [`OwnedState::owner`].
//! A component presents a token; the daemon decides whose state that is:
//!
//! 1. the token must be a live `component` grant;
//! 2. its provider is the head of its `via` chain, else its `provider`, else
//!    the daemon's default provider of its interface;
//! 3. that provider must head the chain the call is running on, so a
//!    component handed some other component's token (as data, through an
//!    argument) cannot read that component's state with it;
//! 4. the owner is the name the daemon ships that hash under, else the hash.
//!
//! Never the interface name: any component can claim to export
//! `icanhaz:annotate/annotate`, and one that does gets its own empty space
//! and no settings.

use std::sync::Arc;

use crate::broker::{CapabilityKind, GrantStore, PrincipalKind};
use crate::components::ComponentStore;
use crate::configuration::{Registry, UserInput, SINGLE};
use crate::store::{unix_now, Quota, Store};

/// The owner's own space (`provider`): shared by everyone using the
/// component, so the larger of the two.
pub const PROVIDER_QUOTA: Quota = Quota {
    bytes: 64 * 1024 * 1024,
    keys: 200_000,
};
/// Each principal's space (`holder`). Per space, not per owner: one
/// principal filling its own space cannot starve another's.
pub const HOLDER_QUOTA: Quota = Quota {
    bytes: 16 * 1024 * 1024,
    keys: 50_000,
};
/// Bytes (keys and values) one `set` may carry: checked before anything is
/// written, so no call lifts more than this into a transaction.
pub const MAX_SET_BYTES: usize = 4 * 1024 * 1024;
/// The longest key, in bytes.
pub const MAX_KEY_BYTES: usize = 512;
/// The largest value, in bytes.
pub const MAX_VALUE_BYTES: usize = 1024 * 1024;
/// Keys or entries in one call.
pub const MAX_PER_CALL: usize = 1024;
/// How often expired rows are swept.
pub const SWEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// Which of an owner's spaces a call names (`state.space`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Space {
    Provider,
    Holder,
}

/// Whose a call is: the owner, and the holder space of the principal
/// holding the grant.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Owner {
    /// A shipped name (`annotate`) or a component hash.
    pub name: String,
    /// `holder/<principal kind>/<principal id>`.
    holder: String,
    /// Whether the daemon ships the owner (only then has it settings).
    shipped: bool,
}

impl Owner {
    fn space(&self, space: Space) -> &str {
        match space {
            Space::Provider => "provider",
            Space::Holder => &self.holder,
        }
    }
}

fn kind_str(kind: PrincipalKind) -> &'static str {
    match kind {
        PrincipalKind::WebOrigin => "web-origin",
        PrincipalKind::InstalledApp => "installed-app",
        PrincipalKind::Peer => "peer",
    }
}

/// The state and settings host functions' backing: the daemon's store, the
/// component store (for shipped names and default providers) and the
/// declarations (for settings).
pub struct OwnedState {
    pub store: Store,
    pub components: Arc<ComponentStore>,
    pub registry: Option<Arc<Registry>>,
    /// Per provider space; [`PROVIDER_QUOTA`] unless a test lowers it.
    pub provider_quota: Quota,
    /// Per holder space; [`HOLDER_QUOTA`] unless a test lowers it.
    pub holder_quota: Quota,
}

impl OwnedState {
    pub fn new(
        store: Store,
        components: Arc<ComponentStore>,
        registry: Option<Arc<Registry>>,
    ) -> Self {
        Self {
            store,
            components,
            registry,
            provider_quota: PROVIDER_QUOTA,
            holder_quota: HOLDER_QUOTA,
        }
    }

    /// Whose a call presenting `token` on the chain `chain` (component ids,
    /// outermost first) is. See the module docs for the rule.
    pub fn owner(
        &self,
        grants: &GrantStore,
        token: &str,
        chain: &[String],
    ) -> Result<Owner, String> {
        let not_authorized = || "state denied: not authorized".to_string();
        let Some(CapabilityKind::Component(c)) = grants.kind_of(token) else {
            return Err(not_authorized());
        };
        grants
            .validate(token, |k| matches!(k, CapabilityKind::Component(_)))
            .map_err(|d| format!("state denied: {}", crate::broker::denied_text(&d)))?;
        let provider = grants
            .via_of(token)
            .into_iter()
            .next()
            .or(c.provider)
            .or_else(|| self.components.default_provider(&c.provides))
            .ok_or_else(not_authorized)?;
        // Exactly the provider, alone. A chain composes other components
        // into the same store (a wrapper around it, a component wired in as
        // one of its imports, which is handed its token): any of them could
        // present the token here, so a chained provider has no state and no
        // settings at all rather than sharing them with what it is composed
        // with.
        if chain.len() > 1 && chain.first() == Some(&provider) {
            return Err(
                "state denied: owned state and settings are for a component running alone, and this grant's provider is composed with other components (a chain); it has no store and no rubric there"
                    .to_string(),
            );
        }
        if chain != std::slice::from_ref(&provider) {
            return Err("state denied: the grant is not for this component".to_string());
        }
        let principal = grants
            .principal_of_grant(token)
            .ok_or_else(not_authorized)?;
        let shipped = self.components.shipped_name(&provider);
        Ok(Owner {
            holder: format!("holder/{}/{}", kind_str(principal.kind), principal.id),
            shipped: shipped.is_some(),
            name: shipped.unwrap_or(provider),
        })
    }

    pub async fn get(
        &self,
        owner: &Owner,
        space: Space,
        keys: &[String],
    ) -> Result<Vec<Option<Vec<u8>>>, String> {
        if keys.len() > MAX_PER_CALL {
            return Err(format!(
                "state: {} keys, at most {MAX_PER_CALL} per call",
                keys.len()
            ));
        }
        self.store
            .owned_get(&owner.name, owner.space(space), keys, unix_now())
            .await
            .map_err(|e| format!("state: {e:#}"))
    }

    pub async fn set(
        &self,
        owner: &Owner,
        space: Space,
        entries: &[(String, Vec<u8>)],
        ttl_secs: Option<u32>,
    ) -> Result<(), String> {
        if entries.len() > MAX_PER_CALL {
            return Err(format!(
                "state: {} entries, at most {MAX_PER_CALL} per call",
                entries.len()
            ));
        }
        for (key, value) in entries {
            if key.is_empty() || key.len() > MAX_KEY_BYTES {
                return Err(format!("state: a key is 1 to {MAX_KEY_BYTES} bytes"));
            }
            if value.len() > MAX_VALUE_BYTES {
                return Err(format!("state: a value is at most {MAX_VALUE_BYTES} bytes"));
            }
        }
        let total = entries.iter().fold(0usize, |n, (k, v)| {
            n.saturating_add(k.len()).saturating_add(v.len())
        });
        if total > MAX_SET_BYTES {
            return Err(format!(
                "state: {total} bytes in one set, at most {MAX_SET_BYTES}"
            ));
        }
        let now = unix_now();
        let expires = ttl_secs.map(|t| now.saturating_add(i64::from(t)));
        self.store
            .owned_set(
                &owner.name,
                owner.space(space),
                entries,
                expires,
                now,
                match space {
                    Space::Provider => self.provider_quota,
                    Space::Holder => self.holder_quota,
                },
            )
            .await
            .map_err(|e| format!("state: {e:#}"))?
    }

    pub async fn delete_prefix(
        &self,
        owner: &Owner,
        space: Space,
        prefix: &str,
    ) -> Result<u32, String> {
        let n = self
            .store
            .owned_delete_prefix(&owner.name, owner.space(space), prefix)
            .await
            .map_err(|e| format!("state: {e:#}"))?;
        Ok(u32::try_from(n).unwrap_or(u32::MAX))
    }

    /// The configured values of the owner's declaration, each field left
    /// unset at its declared default. Only an owner the daemon ships has a
    /// declaration (its builtin one, by its shipped name): a brought
    /// component gets nothing, and so does a hash someone declared
    /// configuration under over `icanhaz:nocap/configuration`.
    pub async fn settings(&self, owner: &Owner) -> Result<Vec<UserInput>, String> {
        if !owner.shipped {
            return Ok(Vec::new());
        }
        let Some(registry) = &self.registry else {
            return Ok(Vec::new());
        };
        let Some(declared) = registry.find(&owner.name).await else {
            return Ok(Vec::new());
        };
        let configured = declared
            .values(&self.store)
            .await
            .map_err(|e| format!("settings: {e:#}"))?;
        // A `single` declaration has one instance; a named set takes the
        // first, which is all a component's settings can mean.
        let instance = configured
            .iter()
            .find(|(name, _)| name == SINGLE)
            .or_else(|| configured.first())
            .map(|(_, values)| values.clone())
            .unwrap_or_default();
        Ok(declared
            .fields
            .iter()
            .filter_map(|field| {
                instance
                    .iter()
                    .find(|i| i.name == field.name)
                    .map(|i| i.value.clone())
                    .or_else(|| field.default.clone())
                    .map(|value| UserInput {
                        name: field.name.clone(),
                        value,
                    })
            })
            .collect())
    }

    /// Sweep expired rows now and then every [`SWEEP_EVERY`], for the
    /// daemon's life.
    pub fn spawn_sweeper(self: &Arc<Self>) {
        let me = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                let Some(state) = me.upgrade() else { break };
                match state.store.owned_sweep(unix_now()).await {
                    Ok(n) if n > 0 => tracing::info!(rows = n, "expired component state swept"),
                    Ok(_) => {}
                    Err(e) => tracing::warn!(error = %e, "component state sweep failed"),
                }
                drop(state);
                tokio::time::sleep(SWEEP_EVERY).await;
            }
        });
    }
}

#[cfg(test)]
mod private_tests {
    use super::*;
    use crate::broker::{anonymous_principal, ConfigurationRequest};
    use crate::configuration::Value;
    use crate::configuration_serve::bindings::exports::icanhaz::nocap::configuration_editor::Handler as _;
    use crate::configuration_serve::ConfigurationProvider;

    /// Every log line, at every level, from every crate, in one buffer.
    #[derive(Clone, Default)]
    struct Captured(Arc<std::sync::Mutex<Vec<u8>>>);

    impl std::io::Write for Captured {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// Host review, item 2: annotate's `goals` and `policy` are the user's.
    /// Saving them (the tray), loading them (the tray's listing, the
    /// component's `settings.get`, a `configuration` grant's read) and a
    /// refused save put none of them in a log line or an error string; the
    /// grant's read leaves them out; the tray and the component see them.
    #[tokio::test]
    async fn saving_and_loading_the_goals_logs_none_of_them() {
        const GOALS: &str = "goals-only-i-should-know-7c1f";
        // A policy that parses (U4: saving checks the rubric), the marker in
        // its comment line.
        const POLICY: &str = "# policy-only-i-should-know-9b2e\nworth-it: nourishing >= 1";
        const BAD_POLICY: &str = "worth-it: policy-only-i-should-know-9b2e >= 1";
        let captured = Captured::default();
        let writer = captured.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::TRACE)
            .with_writer(move || writer.clone())
            .finish();
        let _guard = tracing::subscriber::set_default(subscriber);
        // Else a line another test's thread reaches first is never seen here
        // (`an_unusable_reply_is_logged_bounded_at_debug` says why).
        let _second = tracing::Dispatch::new(tracing_subscriber::registry());

        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let registry = Arc::new(crate::configuration::Registry::new(
            Some(store.clone()),
            vec![crate::annotate::declared()],
        ));
        let text = |s: &str| Value::Str(s.to_string());
        registry
            .configure(
                crate::annotate::NAME,
                "default",
                &[
                    UserInput {
                        name: "goals".into(),
                        value: text(GOALS),
                    },
                    UserInput {
                        name: "policy".into(),
                        value: text(POLICY),
                    },
                    UserInput {
                        name: "model".into(),
                        value: text("echo"),
                    },
                ],
            )
            .await
            .expect("the tray saves");
        // A refused save does not echo the value.
        let refused = registry
            .configure(
                crate::annotate::NAME,
                "default",
                &[UserInput {
                    name: "goals".into(),
                    value: Value::Secret(GOALS.into()),
                }],
            )
            .await
            .expect_err("a secret is not a goal");
        assert!(!format!("{refused:#}").contains(GOALS), "{refused:#}");
        // A policy that does not parse is refused without quoting it (U4).
        let refused = registry
            .configure(
                crate::annotate::NAME,
                "default",
                &[UserInput {
                    name: "policy".into(),
                    value: text(BAD_POLICY),
                }],
            )
            .await
            .expect_err("a policy over an undeclared label");
        assert!(
            !format!("{refused:#}").contains("policy-only-i-should-know"),
            "{refused:#}"
        );

        // The tray's own listing shows them (the user's channel).
        let listing = format!("{:?}", registry.configuration().await.unwrap());
        assert!(listing.contains(GOALS));
        // The component's `settings.get` reads them.
        let owned = OwnedState::new(
            store,
            Arc::new(ComponentStore::new(dir.path().join("components"), None)),
            Some(Arc::clone(&registry)),
        );
        let owner = Owner {
            name: crate::annotate::NAME.to_string(),
            holder: "holder/peer/local".to_string(),
            shipped: true,
        };
        let settings = owned.settings(&owner).await.unwrap();
        assert!(settings.iter().any(|u| u.value == text(GOALS)));
        // A grant's read leaves them out.
        let grants = GrantStore::shared();
        let token = grants.lock().unwrap().issue(
            CapabilityKind::Configuration(ConfigurationRequest {
                capability: crate::annotate::NAME.into(),
                write: false,
            }),
            "t".into(),
            std::time::Duration::from_secs(60),
            anonymous_principal(),
        );
        let provider = ConfigurationProvider::new(Arc::clone(&registry)).with_grants(grants);
        let read = provider
            .called_by(crate::ReqCtx::default())
            .get(token)
            .await
            .unwrap()
            .expect("a read grant reads");
        let shown = format!("{read:?}");
        assert!(
            shown.contains("echo") && !shown.contains(GOALS) && !shown.contains("policy-only"),
            "{shown}"
        );

        let logs = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
        assert!(
            !logs.contains(GOALS) && !logs.contains("policy-only"),
            "{logs}"
        );
    }
}
