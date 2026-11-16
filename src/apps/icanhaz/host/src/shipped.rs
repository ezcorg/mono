// SPDX-License-Identifier: AGPL-3.0-only
//! The shipped capability components, as the daemon loads them at start.
//!
//! They travel **inside the binary**: `build.rs` embeds the seven artifacts
//! `scripts/build-wasm.sh` builds (filesystem, process, terminal, watch,
//! workspace, inference, annotate; about a megabyte together), so an
//! installed `icanhazd` or tray reads no path of the source tree. One file to
//! copy, nothing to find.
//!
//! A directory given at run time (`$ICANHAZ_CAPABILITIES_DIR`, or
//! [`crate::daemon::DaemonConfig::capabilities_dir`]) wins over the embedded
//! bytes, so a capability under development is tried without rebuilding the
//! daemon; it is laid out as the source tree is
//! (`<dir>/<name>/target/wasm32-wasip2/release/<name>_capability.wasm`).

use std::path::{Path, PathBuf};
use std::sync::Arc;

include!(concat!(env!("OUT_DIR"), "/shipped.rs"));

/// The shipped components, in the order the daemon registers them.
pub const NAMES: [&str; 7] = [
    "filesystem",
    "process",
    "terminal",
    "watch",
    "workspace",
    "inference",
    "annotate",
];

/// Where `name`'s artifact is under a capabilities directory laid out as the
/// source tree.
pub fn path_in(dir: &Path, name: &str) -> PathBuf {
    dir.join(name)
        .join("target/wasm32-wasip2/release")
        .join(format!("{name}_capability.wasm"))
}

/// Why a shipped component is not there.
#[derive(Debug)]
pub enum Missing {
    /// It was not built when this binary was (`build.rs` warned).
    NotShipped,
    /// The run-time directory does not have it readable.
    NotReadable {
        path: PathBuf,
        error: std::io::Error,
    },
}

impl std::fmt::Display for Missing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Missing::NotShipped => f.write_str(
                "not shipped in this build (it was not built: \
                 src/apps/icanhaz/scripts/build-wasm.sh, then rebuild the daemon)",
            ),
            Missing::NotReadable { path, error } => {
                write!(f, "not readable at {}: {error}", path.display())
            }
        }
    }
}

/// One shipped component's bytes, from `dir` when given, else embedded.
pub fn load(dir: Option<&Path>, name: &str) -> Result<Arc<[u8]>, Missing> {
    match dir {
        Some(dir) => {
            let path = path_in(dir, name);
            std::fs::read(&path)
                .map(Arc::from)
                .map_err(|error| Missing::NotReadable { path, error })
        }
        None => EMBEDDED
            .iter()
            .find(|(embedded, _)| *embedded == name)
            .and_then(|(_, bytes)| *bytes)
            .map(Arc::from)
            .ok_or(Missing::NotShipped),
    }
}

/// Where the shipped components come from when nothing names a directory:
/// `$ICANHAZ_CAPABILITIES_DIR` if set, else the bytes in this binary
/// (`None`). What `icanhazd` and the tray put in their configuration.
pub fn dir_from_env() -> Option<PathBuf> {
    std::env::var_os("ICANHAZ_CAPABILITIES_DIR")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `build.rs` and this module name the same components in the same
    /// order, so `load` finds each one it was asked for.
    #[test]
    fn the_embedded_table_names_every_shipped_component() {
        let embedded: Vec<&str> = EMBEDDED.iter().map(|(name, _)| *name).collect();
        assert_eq!(embedded, NAMES);
    }

    /// In a tree where `build-wasm.sh` ran (every gate runs it), all seven
    /// are in the binary, and they are the bytes in the tree.
    #[test]
    fn the_shipped_components_are_the_built_ones() {
        let tree = Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities");
        for name in NAMES {
            let embedded = load(None, name).unwrap_or_else(|e| panic!("{name}: {e}"));
            let built = load(Some(&tree), name).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert!(embedded == built, "{name}: the embedded bytes are stale");
        }
    }

    #[test]
    fn a_directory_without_the_component_says_so() {
        let dir = tempfile::tempdir().expect("tempdir");
        let err = load(Some(dir.path()), "process").expect_err("not there");
        assert!(err.to_string().starts_with("not readable at "), "{err}");
    }
}
