// SPDX-License-Identifier: AGPL-3.0-only
//! A start whose icanhaz binding changed asks again for installed plugins
//! the daemon holds nothing for (`docs/agent-2026-11-13/modes.md`, "Mission
//! 8", "After the critique": the lead's decision on A3's step 4).
//!
//! The binding changes when `auto` steps down from a daemon that is gone,
//! steps up to (or binds for the first time) a user's daemon, or starts a
//! child in a directory that never had one. Then a start loads its
//! installed plugins from the database, but nothing ever asked the new
//! daemon for their capabilities (only `witm plugin add` asks), so each
//! held nothing there. Now, once the session is proved and `held` is read,
//! every installed plugin for which the daemon holds **nothing** is asked
//! for its manifest's capabilities as `plugin add` asks: a child answers
//! as an owned daemon does (the install is the consent), the user's
//! daemon asks its human. A plugin the daemon holds anything for is left
//! exactly as the daemon has it.
//!
//! The change is remembered in a marker beside the pins, written before
//! the binding is changed and removed once every plugin was asked, so a
//! process that dies between the two asks at the next start, once.
//!
//! Known edge, said and not solved: the daemon keeps no record of a
//! revocation (a revoked grant leaves `held`), so a plugin *all* of whose
//! grants were revoked there holds nothing and is asked again.
// TODO: honour a revocation record if the daemon ever keeps one.

use std::path::Path;

use anyhow::{Context as _, Result};
use tracing::{info, warn};

use crate::plugins::registry::PluginRegistry;

/// The marker in the instance root: a start's binding changed and its
/// plugins have not all been asked again yet.
pub const MARKER: &str = "icanhaz-rebound";

/// Remember that the binding changed (written aside and renamed).
pub fn mark(instance_root: &Path, why: &str) -> Result<()> {
    if !instance_root.exists() {
        crate::util::fs_secure::create_dir_secure(instance_root)
            .context("create the instance's directory")?;
    }
    let path = instance_root.join(MARKER);
    let aside = instance_root.join(format!("{MARKER}.new"));
    crate::util::fs_secure::write_secret(&aside, format!("{why}\n"))
        .with_context(|| format!("write {}", aside.display()))?;
    std::fs::rename(&aside, &path).with_context(|| format!("replace {}", path.display()))?;
    Ok(())
}

/// Whether a changed binding still waits for its plugins to be asked.
pub fn pending(instance_root: &Path) -> bool {
    instance_root.join(MARKER).exists()
}

/// Ask the daemon, as `plugin add` does, for the capabilities of every
/// installed plugin it holds nothing for, then clear the marker if every
/// one was asked. Returns the ids asked. Call after the first reconcile.
pub async fn ask_again(registry: &PluginRegistry, instance_root: &Path) -> Result<Vec<String>> {
    let Some(mirror) = registry.mirror() else {
        return Ok(Vec::new());
    };
    let installed: Vec<_> = registry.plugins().values().cloned().collect();
    let mut asked = Vec::new();
    let mut failed = 0;
    for plugin in installed {
        let subject = plugin.subject();
        if mirror.holds_anything_for(&subject) {
            continue;
        }
        let id = plugin.id();
        // The manifest's capabilities, from the stored component (its
        // signature checked again against the installed publisher's key).
        let fresh = registry
            .plugin_from_component_with_key(plugin.component_bytes.clone(), Some(&plugin.publickey))
            .await;
        let mut fresh = match fresh {
            Ok(fresh) => fresh,
            Err(err) => {
                warn!("icanhaz: {id} could not be asked for again ({err:#})");
                failed += 1;
                continue;
            }
        };
        match registry.consent_for(&mut fresh).await {
            Ok(()) => {
                info!("icanhaz: asked the daemon again for {id}'s capabilities (it held none)");
                asked.push(id);
            }
            Err(err) => {
                warn!("icanhaz: {id} could not be asked for again ({err:#}); the next start asks");
                failed += 1;
            }
        }
        // The install ended: what it got is held at the daemon and in the
        // mirror; the installed plugin (its settings, limits, enabled
        // flag) stays as it is.
        mirror.installed(&subject);
    }
    if failed == 0 {
        match std::fs::remove_file(instance_root.join(MARKER)) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(err).context("clear the changed-binding marker"),
        }
    }
    Ok(asked)
}
