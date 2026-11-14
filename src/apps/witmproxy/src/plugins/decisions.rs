// SPDX-License-Identifier: AGPL-3.0-only
//! What an install or an update decided, said in words: what `witm plugin
//! add` prints after it installs (the maintainer's decision, m70: in a
//! daemon witmproxy owns the install is the consent, so the operator is
//! told what that consent was), and the log line a plugin replaced from
//! `--plugin-dir` leaves (m71).

use std::collections::BTreeMap;

use super::WitmPlugin;
use crate::plugins::capabilities::Capability;
use crate::plugins::grants::served_by_daemon;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::CapabilityKind;

/// The scope a capability is decided on, as the canonical text it was
/// asked with: `when` for an event (what decides whether the plugin runs),
/// `allow` for a resource (what every call is admitted against).
fn scope_text(cap: &Capability) -> String {
    match cap.inner.kind {
        CapabilityKind::HandleEvent(_) => format!("when {}", cap.inner.scope.when),
        _ => format!("allow {}", cap.inner.scope.allow),
    }
}

/// One line per capability of `plugin` as decided: granted, refused, or
/// not asked (a kind icanhaz serves, with no daemon to serve it), with
/// its scope.
pub fn decision_lines(plugin: &WitmPlugin, with_daemon: bool) -> Vec<String> {
    plugin
        .capabilities
        .iter()
        .map(|cap| {
            let state = if cap.granted {
                "granted"
            } else if !with_daemon && served_by_daemon(&cap.inner.kind) {
                "not asked (no icanhaz serves it)"
            } else {
                "refused"
            };
            format!("  {state}: {} ({})", cap.inner.kind, scope_text(cap))
        })
        .collect()
}

/// The capabilities `plugin` was granted, by kind, with their scope.
fn granted(plugin: &WitmPlugin) -> BTreeMap<String, String> {
    plugin
        .capabilities
        .iter()
        .filter(|c| c.granted)
        .map(|c| (c.inner.kind.to_string(), scope_text(c)))
        .collect()
}

/// The info line for a plugin `new` replacing `old` (an update from the
/// plugin directory): its subject, the old and new component digests, and
/// every capability granted, dropped or changed in scope. `None` when
/// nothing was installed before, or the component is the same.
pub fn update_line(old: Option<&WitmPlugin>, new: &WitmPlugin) -> Option<String> {
    let old = old?;
    let (was, now) = (old.component_digest(), new.component_digest());
    if was == now {
        return None;
    }
    let (before, after) = (granted(old), granted(new));
    let mut changes = Vec::new();
    for (kind, scope) in &after {
        match before.get(kind) {
            None => changes.push(format!("+{kind} ({scope})")),
            Some(earlier) if earlier != scope => {
                changes.push(format!("~{kind} ({earlier} -> {scope})"));
            }
            Some(_) => {}
        }
    }
    for (kind, scope) in &before {
        if !after.contains_key(kind) {
            changes.push(format!("-{kind} ({scope})"));
        }
    }
    let changes = if changes.is_empty() {
        "no capability changed".to_string()
    } else {
        changes.join(", ")
    };
    Some(format!(
        "plugin {} updated from the plugin directory: component {} -> {}; {changes}",
        new.subject(),
        &was[..16.min(was.len())],
        &now[..16.min(now.len())],
    ))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]
    use super::*;
    use crate::wasm::bindgen::ezco::ezcap::types::Scope as ScopeWire;
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::{
        Capability as WitCapability, EventKind,
    };

    fn cap(kind: CapabilityKind, when: &str, allow: &str, granted: bool) -> Capability {
        Capability {
            inner: WitCapability {
                kind,
                scope: ScopeWire {
                    when: when.to_string(),
                    allow: allow.to_string(),
                },
            },
            granted,
            when: None,
            token: None,
        }
    }

    fn plugin(bytes: &[u8], caps: Vec<Capability>) -> WitmPlugin {
        let mut p = WitmPlugin::from(crate::wasm::bindgen::PluginManifest {
            name: "labeller".into(),
            namespace: "ezco".into(),
            author: String::new(),
            version: "0.1.0".into(),
            description: String::new(),
            license: String::new(),
            url: String::new(),
            publickey: vec![1, 2, 3],
            capabilities: vec![],
            metadata: vec![],
            configuration: vec![],
        });
        p.component_bytes = bytes.to_vec();
        p.capabilities = caps;
        p
    }

    #[test]
    fn what_was_decided_is_one_line_a_capability() {
        let p = plugin(
            b"one",
            vec![
                cap(
                    CapabilityKind::HandleEvent(EventKind::Request),
                    "request.host() == 'www.youtube.com'",
                    "true",
                    true,
                ),
                cap(
                    CapabilityKind::Inference,
                    "true",
                    "state.tokens < 30000",
                    true,
                ),
                cap(CapabilityKind::LocalStorage, "true", "true", false),
            ],
        );
        assert_eq!(
            decision_lines(&p, true),
            vec![
                "  granted: handle_event_request (when request.host() == 'www.youtube.com')",
                "  granted: inference (allow state.tokens < 30000)",
                "  refused: local_storage (allow true)",
            ]
        );
        let mut off = p.clone();
        off.capabilities[1].granted = false;
        assert_eq!(
            decision_lines(&off, false)[1],
            "  not asked (no icanhaz serves it): inference (allow state.tokens < 30000)"
        );
    }

    #[test]
    fn an_update_says_what_it_changed() {
        let old = plugin(
            b"one",
            vec![
                cap(CapabilityKind::LocalStorage, "true", "true", true),
                cap(CapabilityKind::Clock, "true", "state.calls < 10", true),
            ],
        );
        let new = plugin(
            b"two",
            vec![
                cap(CapabilityKind::LocalStorage, "true", "true", true),
                cap(CapabilityKind::Clock, "true", "true", true),
                cap(
                    CapabilityKind::Inference,
                    "true",
                    "state.tokens < 30000",
                    true,
                ),
            ],
        );
        let line = update_line(Some(&old), &new).expect("an update");
        assert!(line.contains(&new.subject()), "{line}");
        assert!(line.contains(&old.component_digest()[..16]), "{line}");
        assert!(line.contains(&new.component_digest()[..16]), "{line}");
        assert!(
            line.contains("+inference (allow state.tokens < 30000)"),
            "{line}"
        );
        assert!(
            line.contains("~clock (allow state.calls < 10 -> allow true)"),
            "{line}"
        );
        assert!(!line.contains("local_storage"), "{line}");
        assert!(
            update_line(None, &new).is_none(),
            "a first load is no update"
        );
        assert!(
            update_line(Some(&new), &new).is_none(),
            "the same component"
        );
    }
}
