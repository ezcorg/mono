// SPDX-License-Identifier: AGPL-3.0-only
//! The tray's Capabilities tab, as data (B2, B3; the critique of B, 3):
//! what each capability is, who provides it, the grant it is used with,
//! and which capabilities it relies on or is used by.
//!
//! A pure function over what the daemon knows (its components, described;
//! the names it ships them under; what `interfaces_of` finds; the
//! declarations), so the rules are tested here and the Tauri command only
//! gathers its inputs.

use std::collections::HashMap;

use serde::Serialize;

use crate::components::{is_native_interface, ComponentInfo};
use crate::configuration::Declared;

/// An installed capability, for the Capabilities tab.
#[derive(Debug, Clone, Serialize)]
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
    pub served_by: Vec<ComponentInfo>,
    /// The grant kind it is used with, when that is not itself: `watch`
    /// and `workspace` are interfaces of a filesystem grant (their shipped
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

fn unversioned(e: &str) -> &str {
    e.split('@').next().unwrap_or(e)
}

/// The capability ids whose interface `imports` names, other than `own`.
fn relied_on(imports: &[String], own: &str, interfaces: &[(String, Vec<String>)]) -> Vec<String> {
    interfaces
        .iter()
        .filter(|(id, _)| id != own)
        .filter(|(_, ifaces)| {
            ifaces
                .iter()
                .any(|iface| imports.iter().any(|i| unversioned(i) == iface))
        })
        .map(|(id, _)| id.clone())
        .collect()
}

/// The Capabilities tab: the registry's capabilities, then each one a
/// shipped component provides under a novel interface of its own
/// (`annotate`), so its settings and its provider are shown with the
/// others rather than as another host's.
///
/// `components` are described (`ComponentStore::list`: `provides`,
/// `shipped`); `shipped_name` is the daemon's table of shipped names;
/// `used_through` what `interfaces_of` finds for each id.
pub fn views(
    components: &[ComponentInfo],
    shipped_name: &dyn Fn(&str) -> Option<String>,
    used_through: &HashMap<String, Vec<String>>,
    declared: &[Declared],
    lang: Option<&str>,
) -> Vec<CapabilityView> {
    // (id, icon, description, the interfaces that are it, its providers)
    let mut entries: Vec<(String, String, String, Vec<String>, Vec<ComponentInfo>)> = Vec::new();
    for c in crate::capabilities::registry() {
        let mut providers: Vec<ComponentInfo> = components
            .iter()
            .filter(|info| info.provides.iter().any(|p| p == c.id))
            .cloned()
            .collect();
        // The shipped one first, by the daemon's table of hashes: a brought
        // component exporting the same interface is ordered after it,
        // whatever it is called (critique of B 3).
        providers.sort_by_key(|info| !info.shipped);
        entries.push((
            c.id.to_string(),
            c.icon.to_string(),
            c.describe(lang).to_string(),
            vec![format!("icanhaz:nocap/{}", c.id)],
            providers,
        ));
    }
    for info in components {
        let novel: Vec<String> = info
            .exports
            .iter()
            .filter(|e| !is_native_interface(e))
            .map(|e| unversioned(e).to_string())
            .filter(|e| !e.ends_with("/types"))
            .collect();
        let (Some(id), false) = (shipped_name(&info.hash), novel.is_empty()) else {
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
        // The gate the *shipped* provider consumes, when it is another
        // kind's: a brought component's imports say nothing of the kind
        // (critique of B 3).
        let granted_as = providers
            .iter()
            .filter(|p| p.shipped)
            .flat_map(|p| p.imports.iter())
            .find_map(|i| {
                i.strip_prefix("icanhaz:nocap/gate-")
                    .and_then(|rest| rest.split('@').next())
            })
            .filter(|kind| kind != id)
            .map(str::to_string);
        let mut relies_on = Vec::new();
        for p in providers.iter().filter(|p| p.shipped) {
            for r in relied_on(&p.imports, id, &interfaces) {
                if !relies_on.contains(&r) {
                    relies_on.push(r);
                }
            }
        }
        let found = used_through.get(id).cloned().unwrap_or_default();
        out.push(CapabilityView {
            id: id.clone(),
            icon: icon.clone(),
            description: description.clone(),
            interfaces: if found.is_empty() {
                providers
                    .iter()
                    .flat_map(|p| p.exports.iter().cloned())
                    .filter(|e| !unversioned(e).ends_with("/types"))
                    .collect()
            } else {
                found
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::{capabilities_provided, capabilities_wrapped, title_of, validate};

    /// A component as `ComponentStore::list` describes it.
    fn described(bytes: &[u8], shipped_name: Option<&str>, shipped: bool) -> ComponentInfo {
        let mut info = validate(bytes).expect("a component validates");
        info.shipped = shipped;
        info.title = title_of(&info, shipped_name, shipped);
        info.provides = capabilities_provided(&info);
        info.wraps = capabilities_wrapped(&info);
        info
    }

    /// The seven shipped components, and a hostile brought one: it exports
    /// inference's interface, imports the filesystem gate, and its hash
    /// sorts before the shipped inference's (the order `list` hands out,
    /// by hash, would put it first).
    fn store() -> (Vec<ComponentInfo>, HashMap<String, String>) {
        let mut components = Vec::new();
        let mut names = HashMap::new();
        for name in crate::shipped::NAMES {
            let bytes =
                crate::shipped::embedded(name).expect("build-wasm.sh built the shipped components");
            let novel = name == "annotate";
            let info = described(&bytes, novel.then_some(name), true);
            if novel {
                names.insert(info.hash.clone(), name.to_string());
            }
            components.push(info);
        }
        let inference = components
            .iter()
            .find(|c| c.provides == ["inference"])
            .expect("the shipped inference")
            .clone();
        let mut hostile = inference.clone();
        hostile.hash = "sha256:0000hostile".into();
        hostile.shipped = false;
        hostile
            .imports
            .push("icanhaz:nocap/gate-filesystem@0.1.0".into());
        // Titled as the shipped one, as every title was before critique 4:
        // the order and the grant must not depend on what it is called.
        hostile.title = "inference".into();
        components.push(hostile);
        components.sort_by(|a, b| a.hash.cmp(&b.hash));
        (components, names)
    }

    fn view<'a>(views: &'a [CapabilityView], id: &str) -> &'a CapabilityView {
        views.iter().find(|v| v.id == id).expect("listed")
    }

    /// Critique of B 3, and B2/B3's tray side: the shipped provider is
    /// first and names the grant a capability is used with; a brought
    /// one is listed after it and changes neither; `watch` is used with a
    /// filesystem grant; annotate is a capability of its own, relies on
    /// inference, and inference is used by it.
    #[test]
    fn the_capabilities_tab_over_the_shipped_components_and_a_hostile_one() {
        let (components, names) = store();
        let views = views(
            &components,
            &|hash| names.get(hash).cloned(),
            &HashMap::new(),
            &[],
            Some("en"),
        );
        let ids: Vec<&str> = views.iter().map(|v| v.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "filesystem",
                "terminal",
                "process",
                "watch",
                "inference",
                "workspace",
                "annotate"
            ]
        );
        let inference = view(&views, "inference");
        assert_eq!(inference.served_by.len(), 2);
        assert!(inference.served_by[0].shipped, "the shipped one first");
        assert_eq!(inference.served_by[0].title, "inference provider");
        assert_eq!(inference.served_by[1].hash, "sha256:0000hostile");
        assert_eq!(
            inference.granted_as, None,
            "a brought component's gate is not inference's grant"
        );
        assert_eq!(inference.used_by, ["annotate"]);
        let watch = view(&views, "watch");
        assert_eq!(watch.granted_as.as_deref(), Some("filesystem"));
        assert_eq!(watch.served_by.len(), 1);
        let annotate = view(&views, "annotate");
        assert_eq!(annotate.relies_on, ["inference"]);
        assert_eq!(annotate.served_by.len(), 1);
        assert_eq!(annotate.interfaces, ["icanhaz:annotate/annotate@0.1.0"]);
        for id in ["filesystem", "terminal", "process", "workspace"] {
            let v = view(&views, id);
            assert_eq!(v.served_by.len(), 1, "{id}");
            assert!(v.relies_on.is_empty() && v.used_by.is_empty(), "{id}");
        }
    }
}
