// SPDX-License-Identifier: AGPL-3.0-only
//! The install record a user's daemon leaves in its home
//! (`docs/agent-2026-11-13/modes.md`, "Mission 8: a daemon that is gone").
//!
//! Whoever serves the well-known socket as the user's daemon (`icanhazd`
//! run by a person or a unit, the tray) writes `<home>/daemon.json` each
//! time it starts serving ([`crate::daemon::run`], when
//! [`crate::daemon::DaemonConfig::install_record`] names who it is). It
//! names the programs that start this daemon again, so an application that
//! bound to it can tell "installed, not running" (an outage) from "no
//! longer installed" (an application that falls back to a child daemon
//! of its own may do so) by asking
//! whether any of them still exists ([`icanhaz_client::home::installed`]).
//!
//! The record is not removed at exit: it has to outlive the run. A child
//! (an `icanhazd` an application starts for itself, in the application's
//! own directory) and an in-memory daemon write none.

use std::path::{Path, PathBuf};

use anyhow::Context as _;
use icanhaz_client::home::{InstallRecord, INSTALL_RECORD, INSTALL_RECORD_VERSION};

/// The record's `kind` for `icanhazd`.
pub const ICANHAZD: &str = "icanhazd";

/// The record's `kind` for the tray.
pub const TRAY: &str = "tray";

/// Write `<home>/daemon.json` for a daemon of `kind` running now: `0600`,
/// written aside and renamed so a reader never sees half of it.
pub fn write(home: &Path, kind: &str) -> anyhow::Result<InstallRecord> {
    let record = InstallRecord {
        version: INSTALL_RECORD_VERSION,
        programs: programs(&Starts {
            exe: std::env::current_exe().ok(),
            argv0: std::env::args_os().next().map(PathBuf::from),
            path: std::env::var_os("PATH"),
            appimage: std::env::var_os("APPIMAGE").map(PathBuf::from),
            installed_at: std::env::var_os(INSTALLED_AT),
            // The tray and `icanhazd` share one home: the record says what
            // can start *a* daemon here, not only the last starter.
            previous: icanhaz_client::home::read_install_record(home)
                .ok()
                .flatten()
                .map(|record| record.programs)
                .unwrap_or_default(),
        }),
        kind: kind.to_string(),
        started: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or_default(),
    };
    // A record that names no program would read as "cannot tell" anyway;
    // writing it would only replace a good one from an earlier run.
    anyhow::ensure!(
        !record.programs.is_empty(),
        "this process's executable cannot be named"
    );
    let text = serde_json::to_vec_pretty(&record).context("encode the install record")?;
    let path = home.join(INSTALL_RECORD);
    let aside = home.join(format!(".{INSTALL_RECORD}.new"));
    // A leftover from a crash may have any mode; `mode` below applies to a
    // file it creates only.
    let _ = std::fs::remove_file(&aside);
    {
        use std::io::Write as _;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut file = options
            .open(&aside)
            .with_context(|| format!("create {}", aside.display()))?;
        file.write_all(&text)
            .with_context(|| format!("write {}", aside.display()))?;
        file.sync_all()
            .with_context(|| format!("sync {}", aside.display()))?;
    }
    std::fs::rename(&aside, &path).with_context(|| format!("replace {}", path.display()))?;
    Ok(record)
}

/// The variable a unit or launcher sets to name stable paths that start
/// this daemon (colon-separated, absolute; others are ignored), for a
/// daemon started only by a path an upgrade removes: a unit naming a Nix
/// store path, with the program on no `PATH`.
pub const INSTALLED_AT: &str = "ICANHAZ_INSTALLED_AT";

/// The most programs a record names.
pub const MAX_PROGRAMS: usize = 16;

/// What [`programs`] is computed from (the process's, or a test's).
struct Starts {
    exe: Option<PathBuf>,
    argv0: Option<PathBuf>,
    path: Option<std::ffi::OsString>,
    appimage: Option<PathBuf>,
    installed_at: Option<std::ffi::OsString>,
    previous: Vec<PathBuf>,
}

/// The programs any one of which starts a daemon in this home again
/// (`modes.md`, "Mission 8", "After the critique"), absolute, each once,
/// newest first, at most [`MAX_PROGRAMS`]: (a) the running executable;
/// (b) the path it was invoked by, if absolute; (c) every `PATH` entry's
/// spelling of this program, `<dir>/<its file name>` when that exists and
/// canonicalises to the running executable (a profile's
/// `~/.nix-profile/bin/icanhazd`, `/run/current-system/sw/bin/…`: these
/// outlive a store path or a versioned directory, so an upgrade does not
/// read as an uninstall); (d) `$APPIMAGE` (the mounted executable vanishes
/// at exit, the image does not); (e) `$ICANHAZ_INSTALLED_AT`; (f) the
/// programs of the record being replaced that still exist. A relative
/// path depends on the directory it is read in: left out.
fn programs(starts: &Starts) -> Vec<PathBuf> {
    let canonical_exe = starts
        .exe
        .as_ref()
        .and_then(|exe| std::fs::canonicalize(exe).ok());
    let on_path: Vec<PathBuf> = match (&starts.exe, &canonical_exe, &starts.path) {
        (Some(exe), Some(canonical), Some(path)) => exe
            .file_name()
            .map(|name| {
                std::env::split_paths(path)
                    .filter(|dir| dir.is_absolute())
                    .map(|dir| dir.join(name))
                    .filter(|candidate| {
                        std::fs::canonicalize(candidate).is_ok_and(|c| c == *canonical)
                    })
                    .collect()
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let installed_at: Vec<PathBuf> = starts
        .installed_at
        .as_deref()
        .map(|v| std::env::split_paths(v).collect())
        .unwrap_or_default();
    let previous = starts.previous.iter().filter(|p| p.exists()).cloned();
    let mut programs: Vec<PathBuf> = Vec::new();
    let candidates = starts
        .exe
        .iter()
        .cloned()
        .chain(starts.argv0.iter().cloned())
        .chain(on_path)
        .chain(starts.appimage.iter().cloned())
        .chain(installed_at)
        .chain(previous);
    for program in candidates {
        if programs.len() == MAX_PROGRAMS {
            break;
        }
        if program.is_absolute() && !programs.contains(&program) {
            programs.push(program);
        }
    }
    programs
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in executable in `dir`, and `links` to it (a profile's
    /// symlinks on `PATH`).
    #[cfg(unix)]
    fn program_in(dir: &Path) -> PathBuf {
        let store = dir.join("store/abc-icanhaz/bin");
        std::fs::create_dir_all(&store).expect("store");
        let exe = store.join("icanhazd");
        std::fs::write(&exe, b"").expect("a program");
        exe
    }

    #[cfg(unix)]
    #[test]
    fn the_programs_are_the_union_newest_first() {
        let dir = tempfile::tempdir().expect("tempdir");
        let exe = program_in(dir.path());
        // On `PATH`: a profile's link to this executable (kept), one to
        // another program of the same name (not this one: left out), and a
        // relative entry (left out).
        let profile = dir.path().join("profile/bin");
        std::fs::create_dir_all(&profile).expect("profile");
        std::os::unix::fs::symlink(&exe, profile.join("icanhazd")).expect("link");
        let other = dir.path().join("other/bin");
        std::fs::create_dir_all(&other).expect("other");
        std::fs::write(other.join("icanhazd"), b"another").expect("another");
        let path = std::env::join_paths([Path::new("relative"), &other, &profile]).expect("PATH");
        let stable = dir.path().join("opt/icanhazd");
        let installed_at = std::env::join_paths([stable.as_path(), Path::new("not-absolute")])
            .expect("a list");
        let tray = dir.path().join("Applications/icanhaz");
        std::fs::create_dir_all(&tray).expect("the tray's");
        let previous = vec![
            tray.clone(),
            dir.path().join("removed-icanhazd"),
            exe.clone(),
        ];
        let got = programs(&Starts {
            exe: Some(exe.clone()),
            argv0: Some("/home/ada/.local/bin/icanhazd".into()),
            path: Some(path),
            appimage: Some("/home/ada/Downloads/icanhaz.AppImage".into()),
            installed_at: Some(installed_at),
            previous,
        });
        assert_eq!(
            got,
            vec![
                exe.clone(),
                PathBuf::from("/home/ada/.local/bin/icanhazd"),
                profile.join("icanhazd"),
                PathBuf::from("/home/ada/Downloads/icanhaz.AppImage"),
                stable,
                tray,
            ],
            "the removed program is not carried over; each once"
        );
        // A relative invocation and `$APPIMAGE` are left out; at most 16.
        let many: Vec<PathBuf> = (0..40).map(|n| dir.path().join(format!("p{n}"))).collect();
        for p in &many {
            std::fs::write(p, b"").expect("a program");
        }
        let got = programs(&Starts {
            exe: Some(exe.clone()),
            argv0: Some("./target/debug/icanhazd".into()),
            path: None,
            appimage: Some("icanhaz.AppImage".into()),
            installed_at: None,
            previous: many,
        });
        assert_eq!(got.len(), MAX_PROGRAMS);
        assert_eq!(got.first(), Some(&exe));
    }

    #[cfg(unix)]
    #[test]
    fn the_record_is_0600_names_this_executable_and_is_rewritten() {
        use std::os::unix::fs::PermissionsExt as _;
        let home = tempfile::tempdir().expect("tempdir");
        std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700))
            .expect("chmod");
        // A leftover from a crash, world-readable: replaced, not reused.
        let aside = home.path().join(format!(".{INSTALL_RECORD}.new"));
        std::fs::write(&aside, b"stale").expect("a leftover");
        std::fs::set_permissions(&aside, std::fs::Permissions::from_mode(0o644)).expect("chmod");
        let first = write(home.path(), ICANHAZD).expect("written");
        let path = home.path().join(INSTALL_RECORD);
        let mode = std::fs::metadata(&path)
            .expect("there")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        assert!(!aside.exists());
        let exe = std::env::current_exe().expect("this test's executable");
        assert!(first.programs.contains(&exe), "{first:?}");
        let read = icanhaz_client::home::read_install_record(home.path())
            .expect("believed")
            .expect("there");
        assert_eq!(read, first);
        let second = write(home.path(), TRAY).expect("rewritten");
        let read = icanhaz_client::home::read_install_record(home.path())
            .expect("believed")
            .expect("there");
        assert_eq!(read.kind, TRAY);
        assert_eq!(read, second);
    }
}
