// SPDX-License-Identifier: AGPL-3.0-only
//! The icanhaz home: where the user's daemon keeps its data and serves its
//! socket, found by one rule that the daemon (`icanhazd`, the tray), the
//! `icanhaz` command line and an application looking for the user's daemon all
//! share, so that what one serves is where the others look.
//!
//! The rule: `$ICANHAZ_DATA_DIR` when set, else the directory of
//! `$ICANHAZ_DB` (the store's own override), else `~/.icanhaz`. Nothing is
//! searched beyond it: no port, no other user's home, no `/run`.

use std::path::{Path, PathBuf};

/// The Unix domain socket a daemon serves in its data directory.
pub const SOCKET: &str = "icanhazd.sock";

/// The icanhaz home of this process: `$ICANHAZ_DATA_DIR`, else
/// [`default_home`].
pub fn home() -> PathBuf {
    data_dir_override().unwrap_or_else(default_home)
}

/// `$ICANHAZ_DATA_DIR`, when it is set and not empty: a daemon told to
/// keep its data there rather than in the user's home. The only reading
/// of the variable, so that [`home`], `icanhazd` and the tray agree on
/// what an empty one means (unset).
///
/// A daemon given one is another program's (an application that started it) or a
/// second instance: it keeps its store and its jail there and touches
/// nothing of the user's daemon (no demo tree, no legacy trust files).
pub fn data_dir_override() -> Option<PathBuf> {
    std::env::var_os("ICANHAZ_DATA_DIR")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
}

/// The home without `$ICANHAZ_DATA_DIR`: the directory of `$ICANHAZ_DB`,
/// else `$HOME/.icanhaz` (`./.icanhaz` with no `HOME`).
pub fn default_home() -> PathBuf {
    if let Some(db) = std::env::var_os("ICANHAZ_DB").filter(|db| !db.is_empty()) {
        if let Some(dir) = Path::new(&db).parent() {
            return dir.to_path_buf();
        }
    }
    PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| ".".into())).join(".icanhaz")
}

/// The well-known socket of the user's daemon: `<home>/icanhazd.sock`.
pub fn socket_in(home: &Path) -> PathBuf {
    home.join(SOCKET)
}

// ==============================================================================
// The install record: is the user's daemon still installed?
// ==============================================================================
//
// `docs/agent-2026-11-13/modes.md`, "Mission 8: a daemon that is gone".
// Whoever serves the well-known socket as the user's daemon (`icanhazd`
// started by a person or a unit, the tray) writes `<home>/daemon.json` each
// time it starts serving, naming the programs that start it again. An
// application that bound to that daemon and finds it not answering asks
// one question it can answer exactly: does any of those programs still
// exist? Only a definite "no such file" counts as gone; every doubt is an
// outage, the side on which no grant is approved again.

/// The install record's file name in the home.
pub const INSTALL_RECORD: &str = "daemon.json";

/// The install record's format version this code reads and writes.
pub const INSTALL_RECORD_VERSION: u32 = 1;

/// The most an install record may be: it names a few paths.
const MAX_INSTALL_RECORD: u64 = 64 * 1024;

/// `<home>/daemon.json`: which programs serve this home's socket.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct InstallRecord {
    /// [`INSTALL_RECORD_VERSION`].
    pub version: u32,
    /// Absolute paths, any one of which starts this daemon again: the
    /// running executable, the path it was invoked by (a profile's
    /// symlink outlives the store path it points at), `$APPIMAGE`.
    pub programs: Vec<PathBuf>,
    /// Who wrote it: `icanhazd`, `tray`.
    pub kind: String,
    /// When it started serving, in seconds since the Unix epoch.
    pub started: u64,
}

/// Whether the daemon that served `home`'s socket is still installed, as
/// [`installed`] reads the home.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Installed {
    /// No longer installed, and why (the missing identity file, or every
    /// program the record names, by path).
    Gone(String),
    /// A program the record names exists: installed, not running.
    Present,
    /// No record (a daemon from before the record existed) and the
    /// identity is there: cannot tell, and nothing worth saying.
    Unrecorded,
    /// Cannot tell, and why: anything that is not a plain "no such file".
    Doubt(String),
}

/// Read `<home>/daemon.json`: `Ok(None)` when there is no such file, an
/// error when it cannot be believed. Believed only (on Unix) as a regular
/// file of this process's uid with no access for group or others (checked
/// on the open file), at most 64 KiB, of this version, naming at least one
/// program, every one absolute. The home's own checks are the caller's
/// ([`installed`] makes them).
pub fn read_install_record(home: &Path) -> anyhow::Result<Option<InstallRecord>> {
    use anyhow::Context as _;
    use std::io::Read as _;
    let path = home.join(INSTALL_RECORD);
    let file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err).with_context(|| format!("open {}", path.display())),
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let opened = file
            .metadata()
            .with_context(|| format!("stat the open {}", path.display()))?;
        anyhow::ensure!(
            opened.file_type().is_file(),
            "{} is not a regular file",
            path.display()
        );
        let own = crate::own_uid().context("read this process's uid")?;
        anyhow::ensure!(
            opened.uid() == own,
            "{} is owned by uid {}, not {own}",
            path.display(),
            opened.uid()
        );
        anyhow::ensure!(
            opened.mode() & 0o077 == 0,
            "{} gives its group or others access (mode {:o})",
            path.display(),
            opened.mode() & 0o777
        );
    }
    let mut text = String::new();
    file.take(MAX_INSTALL_RECORD + 1)
        .read_to_string(&mut text)
        .with_context(|| format!("read {}", path.display()))?;
    anyhow::ensure!(
        text.len() as u64 <= MAX_INSTALL_RECORD,
        "{} is longer than {MAX_INSTALL_RECORD} bytes",
        path.display()
    );
    let record: InstallRecord = serde_json::from_str(&text)
        .with_context(|| format!("{} is not an install record", path.display()))?;
    anyhow::ensure!(
        record.version == INSTALL_RECORD_VERSION,
        "{} is version {}, not {INSTALL_RECORD_VERSION}",
        path.display(),
        record.version
    );
    anyhow::ensure!(
        !record.programs.is_empty(),
        "{} names no program",
        path.display()
    );
    if let Some(relative) = record.programs.iter().find(|p| !p.is_absolute()) {
        anyhow::bail!(
            "{} names a relative program {}",
            path.display(),
            relative.display()
        );
    }
    Ok(Some(record))
}

/// Whether `home`'s parent can vouch for the home's absence: it exists, is
/// a directory, is this uid's and is writable by no group and no one else.
fn parent_passes(home: &Path) -> Result<(), String> {
    let Some(parent) = home.parent().filter(|p| !p.as_os_str().is_empty()) else {
        return Err("it has no parent directory".to_string());
    };
    let meta = std::fs::metadata(parent)
        .map_err(|err| format!("its parent {} cannot be read ({err})", parent.display()))?;
    if !meta.is_dir() {
        return Err(format!(
            "its parent {} is not a directory",
            parent.display()
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let own =
            crate::own_uid().map_err(|err| format!("this process's uid is unknown ({err})"))?;
        if meta.uid() != own {
            return Err(format!(
                "its parent {} is owned by uid {}, not {own}",
                parent.display(),
                meta.uid()
            ));
        }
        if meta.mode() & 0o022 != 0 {
            return Err(format!(
                "its parent {} is writable by group or others (mode {:o})",
                parent.display(),
                meta.mode() & 0o7777
            ));
        }
    }
    Ok(())
}

/// Whether the daemon that served `home`'s socket is still installed
/// (the table in `modes.md`, "What 'no longer installed' means"):
///
/// | the home shows | |
/// |---|---|
/// | no home under a parent that passes the checks, or no `identity.pub` in a home that does | [`Installed::Gone`] |
/// | a record none of whose programs exists | [`Installed::Gone`] |
/// | a record one of whose programs exists | [`Installed::Present`] |
/// | no record, the identity there | [`Installed::Unrecorded`] |
/// | anything but a plain "no such file" (permission denied, an I/O error, a malformed record, a record with group access or another owner, a home another uid owns or others can write) | [`Installed::Doubt`] |
///
/// The caller asks only when the daemon does not answer: this reads the
/// disk, not the socket.
pub fn installed(home: &Path) -> Installed {
    use crate::session::IDENTITY_FILE;
    let not_found = |err: &std::io::Error| err.kind() == std::io::ErrorKind::NotFound;
    // The home: gone if it is not there at all; else it must pass the
    // checks `auto` makes of it, since whoever can write it could remove
    // the record's evidence or forge it.
    let meta = match std::fs::metadata(home) {
        Ok(meta) => meta,
        // No such file is a removal only where it can only be one: under
        // a parent that exists, is a directory and passes the same checks
        // (critique A 4). A missing parent (an unmounted volume), or one
        // others can write (`/tmp`: anyone could have removed the home, or
        // never made it), cannot tell.
        Err(err) if not_found(&err) => {
            return match parent_passes(home) {
                Ok(()) => Installed::Gone(format!("its home {} no longer exists", home.display())),
                Err(why) => Installed::Doubt(format!(
                    "its home {} does not exist, and {why}",
                    home.display()
                )),
            };
        }
        Err(err) => {
            return Installed::Doubt(format!(
                "its home {} cannot be read ({err})",
                home.display()
            ));
        }
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let own = match crate::own_uid() {
            Ok(uid) => uid,
            Err(err) => return Installed::Doubt(format!("this process's uid is unknown ({err})")),
        };
        if meta.uid() != own {
            return Installed::Doubt(format!(
                "its home {} is owned by uid {}, not {own}",
                home.display(),
                meta.uid()
            ));
        }
        if meta.mode() & 0o022 != 0 {
            return Installed::Doubt(format!(
                "its home {} is writable by group or others (mode {:o})",
                home.display(),
                meta.mode() & 0o777
            ));
        }
    }
    if !meta.is_dir() {
        return Installed::Doubt(format!("its home {} is not a directory", home.display()));
    }
    // The identity this application pinned can never answer again once its
    // file is gone (the daemon's key lives in its store beside it; a
    // removed `identity.pub` is a removed daemon).
    let identity = home.join(IDENTITY_FILE);
    match std::fs::symlink_metadata(&identity) {
        Ok(_) => {}
        Err(err) if not_found(&err) => {
            return Installed::Gone(format!(
                "its identity file {} no longer exists",
                identity.display()
            ));
        }
        Err(err) => {
            return Installed::Doubt(format!("{} cannot be read ({err})", identity.display()));
        }
    }
    let record = match read_install_record(home) {
        Ok(Some(record)) => record,
        Ok(None) => return Installed::Unrecorded,
        Err(err) => return Installed::Doubt(format!("{err:#}")),
    };
    // Any one program that exists (following links: a profile's symlink
    // to a collected store path is gone) is an install; every one a plain
    // "no such file" is a removal; anything else is a doubt.
    let mut doubts = Vec::new();
    for program in &record.programs {
        match std::fs::metadata(program) {
            Ok(_) => return Installed::Present,
            Err(err) if not_found(&err) => {}
            Err(err) => doubts.push(format!("{} cannot be read ({err})", program.display())),
        }
    }
    if !doubts.is_empty() {
        return Installed::Doubt(doubts.join("; "));
    }
    let programs: Vec<String> = record
        .programs
        .iter()
        .map(|p| p.display().to_string())
        .collect();
    Installed::Gone(format!(
        "the program that served it ({}) no longer exists",
        programs.join(", ")
    ))
}

#[cfg(all(test, unix))]
mod install_tests {
    //! The "gone" table, row by row, on a temporary home.
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    fn chmod(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
    }

    /// A home as a daemon leaves it: `0700`, its identity file, and a
    /// record naming `programs`.
    fn home_with(programs: &[&Path]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        chmod(dir.path(), 0o700);
        let identity = dir.path().join(crate::session::IDENTITY_FILE);
        std::fs::write(&identity, "not read here").expect("identity");
        chmod(&identity, 0o600);
        let record = InstallRecord {
            version: INSTALL_RECORD_VERSION,
            programs: programs.iter().map(|p| p.to_path_buf()).collect(),
            kind: "icanhazd".to_string(),
            started: 1_794_000_000,
        };
        let path = dir.path().join(INSTALL_RECORD);
        std::fs::write(&path, serde_json::to_vec(&record).expect("encodes")).expect("record");
        chmod(&path, 0o600);
        dir
    }

    #[test]
    fn the_gone_table() {
        let programs = tempfile::tempdir().expect("tempdir");
        let present = programs.path().join("icanhazd");
        std::fs::write(&present, b"#!/bin/sh\n").expect("a program");
        let missing = programs.path().join("removed-icanhazd");
        let dangling = programs.path().join("profile-link");
        std::os::unix::fs::symlink(programs.path().join("collected"), &dangling).expect("link");

        // A program there: installed, not running.
        let home = home_with(&[&missing, &present]);
        assert_eq!(installed(home.path()), Installed::Present);

        // None there (a dangling profile link counts as not there): gone,
        // naming them.
        let home = home_with(&[&missing, &dangling]);
        match installed(home.path()) {
            Installed::Gone(why) => {
                assert!(why.contains("removed-icanhazd"), "{why}");
                assert!(why.contains("profile-link"), "{why}");
            }
            other => panic!("{other:?}"),
        }

        // No identity file: gone, whatever the record says.
        let home = home_with(&[&present]);
        std::fs::remove_file(home.path().join(crate::session::IDENTITY_FILE)).expect("rm");
        assert!(matches!(installed(home.path()), Installed::Gone(why) if why.contains("identity")));

        // No home at all: gone.
        let home = home_with(&[&present]);
        let path = home.path().join("nothing-here");
        assert!(
            matches!(installed(&path), Installed::Gone(why) if why.contains("no longer exists"))
        );

        // No record, the identity there: cannot tell, nothing said.
        let home = home_with(&[&missing]);
        std::fs::remove_file(home.path().join(INSTALL_RECORD)).expect("rm");
        assert_eq!(installed(home.path()), Installed::Unrecorded);

        // Every doubt: an outage, with its reason.
        type Spoil = Box<dyn Fn(&Path)>;
        let doubts: [(&str, Spoil); 7] = [
            (
                "not an install record",
                Box::new(|home| std::fs::write(home.join(INSTALL_RECORD), b"{ no").expect("w")),
            ),
            (
                "group or others access",
                Box::new(|home| chmod(&home.join(INSTALL_RECORD), 0o640)),
            ),
            (
                "writable by group or others",
                Box::new(|home| chmod(home, 0o770)),
            ),
            (
                "not a regular file",
                Box::new(|home| {
                    std::fs::remove_file(home.join(INSTALL_RECORD)).expect("rm");
                    std::fs::create_dir(home.join(INSTALL_RECORD)).expect("dir");
                }),
            ),
            (
                "names no program",
                Box::new(|home| {
                    std::fs::write(
                        home.join(INSTALL_RECORD),
                        br#"{"version":1,"programs":[],"kind":"icanhazd","started":0}"#,
                    )
                    .expect("w")
                }),
            ),
            (
                "relative program",
                Box::new(|home| {
                    std::fs::write(
                        home.join(INSTALL_RECORD),
                        br#"{"version":1,"programs":["icanhazd"],"kind":"icanhazd","started":0}"#,
                    )
                    .expect("w")
                }),
            ),
            (
                "version 2",
                Box::new(|home| {
                    std::fs::write(
                        home.join(INSTALL_RECORD),
                        br#"{"version":2,"programs":["/x"],"kind":"icanhazd","started":0}"#,
                    )
                    .expect("w")
                }),
            ),
        ];
        for (sentence, spoil) in doubts {
            let home = home_with(&[&missing]);
            spoil(home.path());
            match installed(home.path()) {
                Installed::Doubt(why) => assert!(why.contains(sentence), "{sentence}: {why}"),
                other => panic!("{sentence}: {other:?}"),
            }
            chmod(home.path(), 0o700);
        }
    }

    /// A program behind a directory this uid cannot search is not "no such
    /// file": a doubt (only without root, which searches everything).
    #[test]
    fn a_program_that_cannot_be_looked_up_is_a_doubt() {
        if crate::own_uid().expect("uid") == 0 {
            // TODO: root reads past every mode; this row needs a non-root
            // test user, which the gate's machine does not have.
            return;
        }
        let programs = tempfile::tempdir().expect("tempdir");
        let closed = programs.path().join("closed");
        std::fs::create_dir(&closed).expect("dir");
        chmod(&closed, 0o000);
        let home = home_with(&[&closed.join("icanhazd")]);
        let got = installed(home.path());
        chmod(&closed, 0o700);
        assert!(matches!(got, Installed::Doubt(_)), "{got:?}");
    }
}

#[cfg(all(test, unix))]
mod install_doubt_tests {
    //! Critique A 4: the rows where "no such file" is not a removal.
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    fn chmod(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
    }

    fn is_doubt(got: &Installed, what: &str) {
        assert!(matches!(got, Installed::Doubt(_)), "{what}: {got:?}");
    }

    #[test]
    fn a_missing_home_is_gone_only_under_a_parent_that_passes_the_checks() {
        let dir = tempfile::tempdir().expect("tempdir");
        chmod(dir.path(), 0o700);
        // The parent passes: gone.
        assert!(matches!(
            installed(&dir.path().join("home")),
            Installed::Gone(_)
        ));
        // A sticky world-writable parent (`/tmp`): anyone could have removed
        // it, or never made it.
        let tmp = dir.path().join("tmp");
        std::fs::create_dir(&tmp).expect("dir");
        chmod(&tmp, 0o1777);
        is_doubt(
            &installed(&tmp.join("home")),
            "a sticky world-writable parent",
        );
        // A parent writable by its group.
        let shared = dir.path().join("shared");
        std::fs::create_dir(&shared).expect("dir");
        chmod(&shared, 0o770);
        is_doubt(&installed(&shared.join("home")), "a group-writable parent");
        // No parent either (an unmounted volume's mount point is gone too).
        is_doubt(
            &installed(&dir.path().join("volume").join("home")),
            "a missing parent",
        );
        // The parent is not a directory: ENOTDIR on the home.
        let file = dir.path().join("a-file");
        std::fs::write(&file, b"").expect("a file");
        is_doubt(&installed(&file.join("home")), "ENOTDIR on the home");
        // A symlink loop: ELOOP on the home.
        let a = dir.path().join("loop-a");
        let b = dir.path().join("loop-b");
        std::os::unix::fs::symlink(&b, &a).expect("link");
        std::os::unix::fs::symlink(&a, &b).expect("link");
        is_doubt(&installed(&a), "ELOOP on the home");
    }

    /// A home as a daemon leaves it, its record naming `program`.
    fn home_naming(program: &Path) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        chmod(dir.path(), 0o700);
        let identity = dir.path().join(crate::session::IDENTITY_FILE);
        std::fs::write(&identity, "a key").expect("identity");
        chmod(&identity, 0o600);
        let record = InstallRecord {
            version: INSTALL_RECORD_VERSION,
            programs: vec![program.to_path_buf()],
            kind: "icanhazd".to_string(),
            started: 0,
        };
        let path = dir.path().join(INSTALL_RECORD);
        std::fs::write(&path, serde_json::to_vec(&record).expect("encodes")).expect("record");
        chmod(&path, 0o600);
        dir
    }

    #[test]
    fn enotdir_and_eloop_on_a_program_and_another_owner_are_doubts() {
        let programs = tempfile::tempdir().expect("tempdir");
        let file = programs.path().join("a-file");
        std::fs::write(&file, b"").expect("a file");
        let home = home_naming(&file.join("icanhazd"));
        is_doubt(&installed(home.path()), "ENOTDIR on a program");
        let a = programs.path().join("loop-a");
        let b = programs.path().join("loop-b");
        std::os::unix::fs::symlink(&b, &a).expect("link");
        std::os::unix::fs::symlink(&a, &b).expect("link");
        let home = home_naming(&a);
        is_doubt(&installed(home.path()), "ELOOP on a program");
        // A record owned by another uid (as root: `chown`).
        if crate::own_uid().expect("uid") == 0 {
            let home = home_naming(&programs.path().join("gone"));
            std::os::unix::fs::chown(home.path().join(INSTALL_RECORD), Some(4242), None)
                .expect("chown");
            match installed(home.path()) {
                Installed::Doubt(why) => assert!(why.contains("owned by uid 4242"), "{why}"),
                other => panic!("another owner: {other:?}"),
            }
        }
        // TODO: without root, the other-owner row needs a second account.
    }
}
