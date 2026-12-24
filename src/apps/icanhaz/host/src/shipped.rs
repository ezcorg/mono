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
//!
//! **Trust.** Those bytes run as the daemon's own capabilities (annotate
//! holds the user's rubric and the lent inference grants), so who can write
//! them can act as the daemon. The directory and every directory down to an
//! artifact, and the artifact itself (the file as opened), must be owned by
//! this process's uid (or root, who can replace anything this process reads
//! anyway) and writable by no group and no one else, the rule
//! `identity.pub` is read under (`icanhaz_client::session`); and an
//! artifact must not lead out of the directory through a symlink. A
//! directory that fails is refused once and the embedded bytes are used for
//! every component; an artifact that fails, for that component (host review
//! 12, H6).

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
    /// The run-time directory has it, but where it is fails the trust rule
    /// (see the module doc).
    Untrusted { path: PathBuf, why: String },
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
            Missing::Untrusted { path, why } => {
                write!(f, "not trusted at {}: {why}", path.display())
            }
        }
    }
}

/// One shipped component's bytes, from `dir` when given (under the trust
/// rule: [`Missing::Untrusted`] when it fails), else embedded.
pub fn load(dir: Option<&Path>, name: &str) -> Result<Arc<[u8]>, Missing> {
    match dir {
        Some(dir) => read_trusted(dir, name),
        None => embedded(name),
    }
}

/// Every shipped component there is, in [`NAMES`] order: from `dir` when
/// it is given and trusted, else (and for an artifact in it that is not
/// trusted) from this binary. What is refused or missing is said here, at
/// warn, once: a directory that fails the rule once for all of them.
pub fn load_all(dir: Option<&Path>) -> Vec<(&'static str, Arc<[u8]>)> {
    let dir = match dir {
        Some(dir) => match check_dir(dir) {
            Ok(()) => {
                tracing::info!(dir = %dir.display(), "the shipped capabilities are read from this directory, not the binary");
                Some(dir)
            }
            Err(why) => {
                tracing::warn!(dir = %dir.display(), "the capabilities directory is not trusted ({why}); the shipped capabilities in this binary are used instead");
                None
            }
        },
        None => None,
    };
    let mut all = Vec::new();
    for name in NAMES {
        let bytes = match load(dir, name) {
            Ok(bytes) => bytes,
            Err(untrusted @ Missing::Untrusted { .. }) => match embedded(name) {
                Ok(bytes) => {
                    tracing::warn!(capability = %name, "shipped capability {untrusted}; the one in this binary is used instead");
                    bytes
                }
                Err(missing) => {
                    tracing::warn!(capability = %name, "shipped capability {untrusted}, and {missing}");
                    continue;
                }
            },
            Err(missing) => {
                tracing::warn!(capability = %name, "shipped capability {missing}");
                continue;
            }
        };
        all.push((name, bytes));
    }
    all
}

/// `name`'s bytes in this binary.
pub fn embedded(name: &str) -> Result<Arc<[u8]>, Missing> {
    EMBEDDED
        .iter()
        .find(|(embedded, _)| *embedded == name)
        .and_then(|(_, bytes)| *bytes)
        .map(Arc::from)
        .ok_or(Missing::NotShipped)
}

/// The name this binary ships the component `hash` under, if it ships it
/// (its own embedded bytes, hashed). For a client that sees a daemon's
/// components over the wire, where "shipped" is not said: a daemon of
/// another build ships other bytes, and its components then read as not
/// shipped with this one.
pub fn name_of_hash(hash: &str) -> Option<&'static str> {
    use sha2::{Digest as _, Sha256};
    NAMES.into_iter().find(|name| {
        embedded(name).is_ok_and(|bytes| format!("sha256:{:x}", Sha256::digest(&bytes)) == hash)
    })
}

/// Whether `dir` itself may serve the shipped components: why not, when it
/// may not. The daemon asks once, at start; [`load`] checks again below it.
pub fn check_dir(dir: &Path) -> Result<(), String> {
    let meta = std::fs::metadata(dir).map_err(|e| format!("cannot stat it: {e}"))?;
    if !meta.is_dir() {
        return Err("not a directory".to_string());
    }
    trusted(&meta, "the directory")
}

/// The trust rule on one inode: owned by this process's uid or root, and
/// writable by no group and no one else. Off Unix there is no such rule to
/// check and everything passes.
fn trusted(meta: &std::fs::Metadata, what: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let ours = own_uid()?;
        if meta.uid() != ours && meta.uid() != 0 {
            return Err(format!(
                "{what} is owned by uid {}, not {ours} (or root)",
                meta.uid()
            ));
        }
        if meta.mode() & 0o022 != 0 {
            return Err(format!(
                "{what} is writable by its group or by others (mode {:o})",
                meta.mode() & 0o777
            ));
        }
    }
    #[cfg(not(unix))]
    let _ = (meta, what);
    Ok(())
}

/// This process's effective uid. `icanhaz_client::own_uid` reads it from a
/// socket pair's peer credentials, which needs a Tokio reactor; `load` is
/// also called outside one (a test, a tool), and then gets a reactor of its
/// own for that one read.
#[cfg(unix)]
fn own_uid() -> Result<u32, String> {
    let uid = if tokio::runtime::Handle::try_current().is_ok() {
        icanhaz_client::own_uid()
    } else {
        tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .build()
            .and_then(|rt| rt.block_on(async { icanhaz_client::own_uid() }))
    };
    uid.map_err(|e| format!("cannot read this process's uid: {e}"))
}

/// `name`'s artifact under `dir`, read under the trust rule: every
/// directory from `dir` down to it, then the file as opened (`fstat` of
/// the open file, not a second lookup by name).
fn read_trusted(dir: &Path, name: &str) -> Result<Arc<[u8]>, Missing> {
    use std::io::Read as _;
    let path = path_in(dir, name);
    let untrusted = |why: String| Missing::Untrusted {
        path: path.clone(),
        why,
    };
    let not_readable = |error: std::io::Error| Missing::NotReadable {
        path: path.clone(),
        error,
    };
    // Canonical, so a symlink on the way is judged where it leads, and one
    // that leads out of the directory is refused outright.
    let root = dir.canonicalize().map_err(not_readable)?;
    let real = path.canonicalize().map_err(not_readable)?;
    let below = real
        .strip_prefix(&root)
        .map_err(|_| untrusted(format!("it leads out of {} (a symlink)", root.display())))?;
    let mut at = root.clone();
    let parents = below.parent().map(Path::components).into_iter().flatten();
    for step in std::iter::once(None).chain(parents.map(Some)) {
        if let Some(step) = step {
            at.push(step);
        }
        let meta = std::fs::metadata(&at).map_err(not_readable)?;
        trusted(&meta, &format!("the directory {}", at.display())).map_err(untrusted)?;
    }
    let mut file = std::fs::File::open(&real).map_err(not_readable)?;
    let meta = file.metadata().map_err(not_readable)?;
    if !meta.is_file() {
        return Err(untrusted("not a regular file".to_string()));
    }
    trusted(&meta, "the file").map_err(untrusted)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(not_readable)?;
    Ok(Arc::from(bytes))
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
            // Read as a file: whether the checkout's modes are trusted is the
            // other tests' business (a umask of 002 makes them not).
            let built =
                std::fs::read(path_in(&tree, name)).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert!(
                embedded[..] == built[..],
                "{name}: the embedded bytes are stale"
            );
        }
    }

    /// A directory laid out as the source tree, holding `process` (the
    /// tree's own artifact) at the modes `build-wasm.sh` leaves.
    fn laid_out() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let tree = Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities");
        let artifact = path_in(dir.path(), "process");
        std::fs::create_dir_all(artifact.parent().expect("a parent")).expect("mkdir");
        std::fs::copy(path_in(&tree, "process"), &artifact).expect("copy");
        set_mode(&artifact, 0o644);
        for made in artifact
            .ancestors()
            .skip(1)
            .take_while(|p| p.starts_with(dir.path()))
        {
            set_mode(made, 0o755);
        }
        (dir, artifact)
    }

    fn set_mode(path: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
    }

    /// Host review 12, H6: what anyone but this uid could have written is
    /// not run as a shipped capability. Each case is refused as
    /// `Untrusted`, naming what failed; the untouched layout loads.
    #[test]
    fn a_directory_others_can_write_is_not_trusted() {
        let (dir, artifact) = laid_out();
        set_mode(dir.path(), 0o755);
        load(Some(dir.path()), "process").expect("the clean layout loads");
        assert!(check_dir(dir.path()).is_ok());

        // The directory itself.
        set_mode(dir.path(), 0o777);
        let why = check_dir(dir.path()).expect_err("world-writable");
        assert!(why.contains("writable by its group or by others"), "{why}");
        let err = load(Some(dir.path()), "process").expect_err("refused");
        assert!(matches!(err, Missing::Untrusted { .. }), "{err}");
        set_mode(dir.path(), 0o755);

        // A directory on the way down.
        let release = artifact.parent().expect("a parent");
        set_mode(release, 0o775);
        let err = load(Some(dir.path()), "process").expect_err("refused");
        assert!(err.to_string().contains("release"), "{err}");
        set_mode(release, 0o755);

        // The file.
        set_mode(&artifact, 0o666);
        let err = load(Some(dir.path()), "process").expect_err("refused");
        assert!(err.to_string().contains("the file is writable"), "{err}");
        set_mode(&artifact, 0o644);

        // A symlink out of the directory.
        let elsewhere = tempfile::tempdir().expect("tempdir");
        let target = elsewhere.path().join("process_capability.wasm");
        std::fs::copy(&artifact, &target).expect("copy");
        std::fs::remove_file(&artifact).expect("rm");
        std::os::unix::fs::symlink(&target, &artifact).expect("symlink");
        let err = load(Some(dir.path()), "process").expect_err("refused");
        assert!(err.to_string().contains("leads out of"), "{err}");
        std::fs::remove_file(&artifact).expect("rm");
        std::fs::copy(&target, &artifact).expect("copy");

        // Another owner (only root can make one; the gates run as root here).
        if own_uid().expect("a uid") == 0 {
            std::os::unix::fs::chown(&artifact, Some(65534), None).expect("chown");
            let err = load(Some(dir.path()), "process").expect_err("refused");
            assert!(err.to_string().contains("owned by uid 65534"), "{err}");
        }
    }

    /// A refused directory, or a refused artifact in a trusted one, serves
    /// the bytes in this binary instead, never the directory's: here the
    /// directory's `process` is another component's bytes.
    #[test]
    fn what_is_not_trusted_is_served_from_the_binary() {
        let (dir, artifact) = laid_out();
        let hostile = embedded("watch").expect("watch is shipped");
        std::fs::write(&artifact, &hostile).expect("write");
        set_mode(&artifact, 0o644);
        set_mode(dir.path(), 0o755);
        let from = |dir: &Path| {
            load_all(Some(dir))
                .into_iter()
                .find(|(name, _)| *name == "process")
                .map(|(_, bytes)| bytes)
                .expect("process is served")
        };
        assert!(from(dir.path()) == hostile, "trusted: the directory's");

        set_mode(dir.path(), 0o777);
        assert!(from(dir.path()) == embedded("process").expect("shipped"));
        set_mode(dir.path(), 0o755);

        set_mode(&artifact, 0o664);
        assert!(from(dir.path()) == embedded("process").expect("shipped"));
    }

    #[test]
    fn a_directory_without_the_component_says_so() {
        let dir = tempfile::tempdir().expect("tempdir");
        let err = load(Some(dir.path()), "process").expect_err("not there");
        assert!(err.to_string().starts_with("not readable at "), "{err}");
    }
}
