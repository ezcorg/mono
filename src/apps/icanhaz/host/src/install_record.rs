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
        programs: programs(
            std::env::current_exe().ok(),
            std::env::args_os().next().map(PathBuf::from),
            std::env::var_os("PATH").as_deref(),
            std::env::var_os("APPIMAGE").map(PathBuf::from),
        ),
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

/// The programs any one of which starts this daemon again, absolute and
/// each once: the running executable (`exe`); the path it was invoked by
/// (`argv0`), when that is absolute, or a bare name found on `path` (not
/// resolved further: a profile's symlink outlives the store path it points
/// at, and is what starts the daemon after an upgrade); `appimage` (the
/// mounted executable vanishes at exit, the image does not). A relative
/// `argv0` with a slash depends on the directory it was started in: left
/// out.
fn programs(
    exe: Option<PathBuf>,
    argv0: Option<PathBuf>,
    path: Option<&std::ffi::OsStr>,
    appimage: Option<PathBuf>,
) -> Vec<PathBuf> {
    let invoked = argv0.and_then(|argv0| {
        if argv0.is_absolute() {
            return Some(argv0);
        }
        if argv0.components().count() != 1 {
            return None;
        }
        std::env::split_paths(path?)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(&argv0))
            .find(|candidate| candidate.is_file())
    });
    let mut programs: Vec<PathBuf> = Vec::new();
    for program in [exe, invoked, appimage.filter(|p| p.is_absolute())]
        .into_iter()
        .flatten()
    {
        if program.is_absolute() && !programs.contains(&program) {
            programs.push(program);
        }
    }
    programs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_programs_are_absolute_and_each_once() {
        let dir = tempfile::tempdir().expect("tempdir");
        let on_path = dir.path().join("icanhazd");
        std::fs::write(&on_path, b"").expect("a program");
        let exe = PathBuf::from("/nix/store/abc-icanhaz/bin/icanhazd");
        let path = std::env::join_paths([Path::new("relative"), dir.path()]).expect("a PATH");
        // A bare name found on `PATH` (its relative entry skipped).
        assert_eq!(
            programs(
                Some(exe.clone()),
                Some("icanhazd".into()),
                Some(&path),
                None
            ),
            vec![exe.clone(), on_path.clone()]
        );
        // An absolute invocation, kept as written; `$APPIMAGE`.
        assert_eq!(
            programs(
                Some(exe.clone()),
                Some("/home/ada/.nix-profile/bin/icanhazd".into()),
                None,
                Some("/home/ada/Downloads/icanhaz.AppImage".into()),
            ),
            vec![
                exe.clone(),
                PathBuf::from("/home/ada/.nix-profile/bin/icanhazd"),
                PathBuf::from("/home/ada/Downloads/icanhaz.AppImage"),
            ]
        );
        // The same path twice is once; a relative path with a slash, a
        // name not on `PATH` and a relative `$APPIMAGE` are left out.
        assert_eq!(
            programs(Some(exe.clone()), Some(exe.clone()), None, None),
            vec![exe.clone()]
        );
        assert_eq!(
            programs(
                Some(exe.clone()),
                Some("./target/debug/icanhazd".into()),
                Some(&path),
                Some("icanhaz.AppImage".into()),
            ),
            vec![exe.clone()]
        );
        assert_eq!(
            programs(
                Some(exe.clone()),
                Some("not-there".into()),
                Some(&path),
                None
            ),
            vec![exe]
        );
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
