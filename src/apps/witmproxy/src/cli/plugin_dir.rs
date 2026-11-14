// SPDX-License-Identifier: AGPL-3.0-only
//! How safe `--plugin-dir` is (the maintainer's decision, m71).
//!
//! The directory is full authorisation, like `witm plugin add`: a plugin
//! loaded or updated from it is granted whatever its manifest asks (under a
//! daemon witmproxy owns; a standalone daemon still asks its human). So
//! whoever can write the directory can install and update plugins, and the
//! operator is told when that is anyone but them: at start, a warning for
//! the directory, the target of a symlinked directory, and each plugin file
//! in it, that is not owned by the running user or is writable by group or
//! others, naming the path, what is wrong and the fix. Never a refusal to
//! start. With `--plugin-dir-restrict`, witmproxy applies the fix itself
//! where it owns the path (removing group and other write) and says so;
//! where it does not own it, it warns as above.
//!
//! Unix only: elsewhere no check is made, and one debug line says so.

use std::path::{Path, PathBuf};

/// What is wrong with one path, given its owner and mode and the running
/// user: not owned by the running user, writable by group, writable by
/// others. Pure, so the "not the owner" case is tested as any user (tests
/// run as root here, and cannot make a path they do not own).
pub(crate) fn problems(owner: u32, mode: u32, running: u32) -> Vec<&'static str> {
    let mut wrong = Vec::new();
    if owner != running {
        wrong.push("not owned by the user witmproxy runs as");
    }
    if mode & 0o020 != 0 {
        wrong.push("writable by its group");
    }
    if mode & 0o002 != 0 {
        wrong.push("writable by others");
    }
    wrong
}

/// What `--plugin-dir-restrict` does with a path: `Some(mode)` to set, when
/// witmproxy owns it and it is group- or other-writable; `None` when there
/// is nothing it may do (not the owner) or nothing to do.
pub(crate) fn restricted_mode(owner: u32, mode: u32, running: u32) -> Option<u32> {
    (owner == running && mode & 0o022 != 0).then_some(mode & !0o022)
}

/// The paths whose safety the directory's depends on: the directory, its
/// target when it is a symlink, and the plugin files (`*.wasm` and their
/// `*.toml` sidecars) in it.
#[cfg(unix)]
fn paths(dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![dir.to_path_buf()];
    if std::fs::symlink_metadata(dir).is_ok_and(|m| m.file_type().is_symlink())
        && let Ok(target) = std::fs::canonicalize(dir)
    {
        out.push(target);
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        let mut files: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "wasm" || x == "toml"))
            .collect();
        files.sort();
        out.extend(files);
    }
    out
}

/// Check `dir` (and, with `restrict`, fix what witmproxy may), logging a
/// warning for every path still unsafe and an info line for every fix.
/// Returns the warnings (tests). Call on a tokio runtime (the running user
/// is read with `icanhaz_client::own_uid`).
#[cfg(unix)]
pub fn check(dir: &Path, restrict: bool) -> Vec<String> {
    use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _};
    let running = match icanhaz_client::own_uid() {
        Ok(uid) => uid,
        Err(err) => {
            tracing::warn!(%err, "cannot tell which user witmproxy runs as; the plugin directory is not checked");
            return Vec::new();
        }
    };
    let mut warnings = Vec::new();
    for path in paths(dir) {
        // The path itself for files; what a symlinked directory points at
        // is checked as its own entry.
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let (owner, mode) = (meta.uid(), meta.mode() & 0o7777);
        if restrict && let Some(fixed) = restricted_mode(owner, mode, running) {
            match std::fs::set_permissions(&path, std::fs::Permissions::from_mode(fixed)) {
                Ok(()) => {
                    tracing::info!(
                        path = %path.display(),
                        "--plugin-dir-restrict: removed group and other write ({mode:o} -> {fixed:o})"
                    );
                    continue;
                }
                Err(err) => {
                    tracing::warn!(path = %path.display(), %err, "--plugin-dir-restrict could not change the mode");
                }
            }
        }
        let wrong = problems(owner, mode, running);
        if wrong.is_empty() {
            continue;
        }
        let fix = if owner != running {
            format!(
                "chown {running} {p} && chmod go-w {p} (or run witmproxy as uid {owner})",
                p = path.display()
            )
        } else {
            format!("chmod go-w {}", path.display())
        };
        let warning = format!(
            "the plugin directory's {} is {} (mode {mode:o}, owner uid {owner}): whoever can write it can install and update plugins with whatever they ask; fix: {fix}",
            path.display(),
            wrong.join(", "),
        );
        tracing::warn!("{warning}");
        warnings.push(warning);
    }
    warnings
}

#[cfg(not(unix))]
pub fn check(dir: &Path, _restrict: bool) -> Vec<String> {
    tracing::debug!(dir = %dir.display(), "no permission check of the plugin directory on this platform");
    Vec::new()
}

#[cfg(all(test, unix))]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    #[test]
    fn what_is_wrong_is_said_for_any_user() {
        assert!(problems(1000, 0o755, 1000).is_empty());
        assert_eq!(
            problems(0, 0o777, 1000),
            vec![
                "not owned by the user witmproxy runs as",
                "writable by its group",
                "writable by others"
            ]
        );
        // Not the owner: nothing to fix, only to warn about.
        assert_eq!(restricted_mode(0, 0o777, 1000), None);
        assert_eq!(restricted_mode(1000, 0o777, 1000), Some(0o755));
        assert_eq!(restricted_mode(1000, 0o755, 1000), None);
    }

    // On a runtime, as at start: the running user is read off a socket pair.
    #[tokio::test]
    async fn an_open_directory_and_a_group_writable_file_are_warned_about() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o777)).unwrap();
        let file = dir.path().join("plugin.wasm");
        std::fs::write(&file, b"\0asm").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o664)).unwrap();
        let warnings = check(dir.path(), false);
        assert_eq!(warnings.len(), 2, "{warnings:?}");
        assert!(
            warnings[0].contains("writable by others"),
            "{}",
            warnings[0]
        );
        assert!(
            warnings[0].contains(&format!("chmod go-w {}", dir.path().display())),
            "{}",
            warnings[0]
        );
        assert!(
            warnings[1].contains("plugin.wasm") && warnings[1].contains("writable by its group")
        );
        // A symlink to it: its target is checked too.
        let link_dir = tempfile::tempdir().unwrap();
        let link = link_dir.path().join("plugins");
        std::os::unix::fs::symlink(dir.path(), &link).unwrap();
        let via = check(&link, false);
        assert!(
            via.iter()
                .any(|w| w.contains(&*dir.path().canonicalize().unwrap().to_string_lossy())),
            "{via:?}"
        );
    }

    #[tokio::test]
    async fn restrict_removes_group_and_other_write_where_it_owns_the_path() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o777)).unwrap();
        let file = dir.path().join("plugin.wasm");
        std::fs::write(&file, b"\0asm").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o666)).unwrap();
        assert!(
            check(dir.path(), true).is_empty(),
            "fixed, not warned about"
        );
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(dir.path()), 0o755);
        assert_eq!(mode(&file), 0o644);
        assert!(check(dir.path(), false).is_empty(), "nothing left to say");
    }
}
