// SPDX-License-Identifier: AGPL-3.0-only
//! The command line: `eznote [OPTIONS] [PATH]`.
//!
//! One command, parsed before the app starts (and again in the running
//! eznote, when a second launch hands its arguments over). It decides two
//! things: which vault the window shows, and which note it opens first.
//!
//! **A vault** is a folder eznote (or any `@joinezco/vault` host) has kept
//! state in: it has a `.vault/` directory (the vault package's own state,
//! `Vault.open(fs, { dir: '.vault' })`) or a `.settings/` directory (the
//! editor's settings for the folder). The default vault,
//! `~/Documents/eznote`, is one even before either exists. A path is in the
//! nearest vault among its ancestors, itself included.
//!
//! The cases, for `eznote PATH`:
//!
//! | PATH                         | without options                     | `--create`                  | `--no-create` |
//! |------------------------------|-------------------------------------|-----------------------------|---------------|
//! | exists, inside a vault       | that vault, that note               | same                        | same          |
//! | a folder outside any vault   | the folder, made a vault            | same                        | same          |
//! | a file outside any vault     | its folder, made a vault            | same                        | same          |
//! | missing, inside a vault      | the note, created (`.md` added, see below) | same                 | refused       |
//! | missing, outside any vault   | refused                             | a new vault (see below)     | refused       |
//!
//! "Made a vault" means eznote writes an empty `.vault/` into the folder, so
//! the next launch finds it again. Naming a folder or a file is taken as the
//! ask; the one exception is the home folder and `/`: a vault is indexed in
//! full, so eznote makes neither one implicitly (`--vault` may still name
//! them). Missing outside a vault, `--create` makes a vault: a path with an
//! extension is a note, its folder the new vault; one without is the new
//! vault's folder.
//!
//! A missing note gets `.md` when its name has no extension, or one with
//! no letter in it (`v1.2`, `2026.11.04`: a version or a date, not a file
//! type); `notes/data.json` stays as typed.
//!
//! A missing note inside a vault is created without `--create` because that
//! is what opening a new note is (`eznote ~/notes/standup.md`), as in any
//! editor; `--no-create` is there for scripts that must not.
//!
//! What is deliberately not here: `--config-file`. The settings live in the
//! vault's `.settings/` (shared by every device that opens it, edited in the
//! app); a file on the command line would be a second source of truth for
//! one launch, and nothing in the app reads a config file today.

use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::path::{Component, Path, PathBuf};

use clap::Parser;
use serde::Serialize;

// ==============================================================================
// The arguments
// ==============================================================================

/// eznote: Markdown notes in a folder.
///
/// Opens PATH, a note or a folder, in the vault it belongs to. With no PATH,
/// opens the default vault (~/Documents/eznote). If eznote is already
/// running, the running app opens it: in the window that already shows that
/// vault, or in a new window.
#[derive(Parser, Debug, Clone, Default, PartialEq, Eq)]
#[command(name = "eznote", version, about, long_about)]
pub struct Args {
    /// A note or a folder to open.
    pub path: Option<PathBuf>,

    /// Open PATH in this vault (PATH must be inside it; a relative PATH is
    /// from the current directory, as everywhere else, not from DIR).
    /// Without PATH, open this vault. The folder is made a vault if it is
    /// not one.
    #[arg(long, value_name = "DIR")]
    pub vault: Option<PathBuf>,

    /// Create what PATH names if it is missing, a new vault included.
    #[arg(long, overrides_with = "no_create")]
    pub create: bool,

    /// Never create anything: a missing PATH is an error.
    #[arg(long = "no-create", overrides_with = "create")]
    pub no_create: bool,

    /// Open a new window even if one already shows the vault.
    #[arg(long)]
    pub new_window: bool,

    /// Open the vault without editing: nothing is written to its notes.
    #[arg(long)]
    pub read_only: bool,

    /// Say what is opened, and why, on standard error.
    #[arg(short, long)]
    pub verbose: bool,

    /// Linux: how the window is decorated, instead of the guess from the
    /// desktop (client: GTK's frame and the app's controls; plain: no
    /// frame, the app's controls; bare: no frame, no controls, for tiling
    /// compositors; system: the compositor's title bar). Wins over
    /// EZNOTE_DECORATIONS. Read when the app starts; a running eznote keeps
    /// its mode.
    #[arg(long, value_name = "MODE", ignore_case = true)]
    pub decorations: Option<crate::decorations::Mode>,
}

/// How a missing PATH is treated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Create {
    /// Notes inside a vault, nothing else.
    Notes,
    /// Anything, a new vault included (`--create`).
    Always,
    /// Nothing (`--no-create`).
    Never,
}

impl Args {
    fn create(&self) -> Create {
        match (self.create, self.no_create) {
            (true, _) => Create::Always,
            (_, true) => Create::Never,
            _ => Create::Notes,
        }
    }

    /// Parse `argv` (the program name first). macOS once passed a
    /// `-psn_…` process serial number to apps opened from the Finder; it
    /// is dropped so such a launch is not an argument error.
    pub fn parse_from_argv<I, T>(argv: I) -> Result<Self, clap::Error>
    where
        I: IntoIterator<Item = T>,
        T: Into<OsString> + Clone,
    {
        let argv = argv
            .into_iter()
            .map(Into::into)
            .filter(|arg: &OsString| !arg.to_string_lossy().starts_with("-psn_"));
        Self::try_parse_from(argv)
    }
}

// ==============================================================================
// What a launch opens
// ==============================================================================

/// A window's vault and first note, as the page asks for them (`launch`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    /// The vault's folder, absolute.
    pub vault: PathBuf,
    /// The note to open, relative to the vault, `/`-separated; `None` for
    /// the vault's most recent note.
    pub note: Option<String>,
    /// No edits, no files written.
    pub read_only: bool,
    /// The vault is another folder than eznote's own notes: one the
    /// command line named. Such a window is on this computer's own host
    /// whatever host the notes' windows are on (docs/agent-2026-11-13/
    /// sdk.md: a folder named here is a folder of this computer).
    pub named: bool,
    /// A window of its own, even if one shows the vault.
    #[serde(skip)]
    pub new_window: bool,
    /// What resolving did, for `--verbose`.
    #[serde(skip)]
    pub notes: Vec<String>,
}

/// Why a launch is refused, said on standard error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal(pub String);

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refusal {}

/// Where the launch happens: the directory relative paths start from, the
/// default vault, and the home folder (never made a vault implicitly).
pub struct Context<'a> {
    pub cwd: &'a Path,
    pub default_vault: &'a Path,
    pub home: Option<&'a Path>,
}

/// The default vault, `~/Documents/eznote`: the folder the page's
/// `documentDir()` names (both come from `dirs`), or `~/eznote` where the
/// platform has no documents folder.
pub fn default_vault() -> PathBuf {
    dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("eznote")
}

/// Decide what `args` open, creating what the cases above say to create.
/// Running it twice (the second launch, then the running app on its
/// arguments) does the same thing once: everything it creates, it finds
/// the second time.
pub fn resolve(args: &Args, ctx: &Context) -> Result<Launch, Refusal> {
    let create = args.create();
    let mut notes = Vec::new();
    let launch = |vault: PathBuf, note: Option<String>, notes: Vec<String>| Launch {
        named: vault != ctx.default_vault,
        vault,
        note,
        read_only: args.read_only,
        new_window: args.new_window,
        notes,
    };

    // A path as typed: relative to where eznote was launched, with `.` and
    // `..` taken lexically (the path may not exist yet), then with the
    // symlinks of its folders resolved, so a vault found through a link is
    // the same vault as found directly. Not its last part: a note that is
    // a link to a file elsewhere is a note of the vault it sits in, not a
    // reason to make the target's folder a vault.
    let path = args
        .path
        .as_ref()
        .map(|p| real_folder(&lexical(&ctx.cwd.join(p))));
    let wants_folder = args.path.as_ref().is_some_and(|p| {
        let s = p.as_os_str().to_string_lossy();
        s.ends_with('/') || s.ends_with(std::path::MAIN_SEPARATOR)
    });
    let default_vault = real(&lexical(ctx.default_vault));
    // `notes/plan.md/`: a folder was asked for, and it is a file.
    if let Some(path) = &path {
        if wants_folder && path.is_file() {
            return Err(Refusal(format!(
                "{} is a file, not a folder (drop the trailing /)",
                path.display()
            )));
        }
    }

    // ------------------------------------------------------------------
    // `--vault DIR`: the vault is given; PATH, if any, must be inside it.
    // ------------------------------------------------------------------
    if let Some(dir) = &args.vault {
        let dir = real(&lexical(&ctx.cwd.join(dir)));
        if !dir.exists() {
            if create != Create::Always {
                return Err(Refusal(format!(
                    "{} does not exist (pass --create to make it a new vault)",
                    dir.display()
                )));
            }
            make_dir(&dir)?;
            notes.push(format!("created the folder {}", dir.display()));
        } else if !dir.is_dir() {
            return Err(Refusal(format!("{} is not a folder", dir.display())));
        }
        mark_vault(&dir, args.read_only, &mut notes)?;
        let note = match &path {
            None => None,
            Some(path) => {
                if !path.starts_with(&dir) {
                    return Err(Refusal(format!(
                        "{} is not inside the vault {}",
                        path.display(),
                        dir.display()
                    )));
                }
                note_in_vault(&dir, path, wants_folder, create, args.read_only, &mut notes)?
            }
        };
        return Ok(launch(dir, note, notes));
    }

    // ------------------------------------------------------------------
    // No PATH: the default vault, as eznote has always opened.
    // ------------------------------------------------------------------
    let Some(path) = path else {
        if !args.read_only {
            make_dir(&default_vault)?;
        }
        return Ok(launch(default_vault, None, notes));
    };

    // ------------------------------------------------------------------
    // PATH inside a vault: that vault.
    // ------------------------------------------------------------------
    if let Some(vault) = vault_of(&path, &default_vault) {
        let note = note_in_vault(
            &vault,
            &path,
            wants_folder,
            create,
            args.read_only,
            &mut notes,
        )?;
        return Ok(launch(vault, note, notes));
    }

    // ------------------------------------------------------------------
    // PATH outside any vault.
    // ------------------------------------------------------------------
    let implicit = |dir: &Path| -> Result<(), Refusal> {
        let home = ctx.home.map(|h| real(&lexical(h)));
        if dir.parent().is_none() || home.as_deref() == Some(dir) {
            return Err(Refusal(format!(
                "{} is not a vault, and eznote does not make it one by itself \
                 (it would index all of it); pass --vault {} to open it anyway",
                dir.display(),
                dir.display()
            )));
        }
        Ok(())
    };
    if path.is_dir() {
        implicit(&path)?;
        mark_vault(&path, args.read_only, &mut notes)?;
        return Ok(launch(path, None, notes));
    }
    if path.exists() {
        let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
        implicit(&dir)?;
        mark_vault(&dir, args.read_only, &mut notes)?;
        let note = relative_note(&dir, &path);
        return Ok(launch(dir, note, notes));
    }
    if create != Create::Always || args.read_only {
        return Err(Refusal(format!(
            "{} does not exist, and is in no vault (pass --create to make a new vault there)",
            path.display()
        )));
    }
    // `--create` outside a vault: a new vault. With an extension, PATH is a
    // note and its folder the vault; without, PATH is the vault's folder.
    if path.extension().is_none() || wants_folder {
        implicit(&path)?;
        make_dir(&path)?;
        notes.push(format!("created the folder {}", path.display()));
        mark_vault(&path, false, &mut notes)?;
        return Ok(launch(path, None, notes));
    }
    let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
    implicit(&dir)?;
    make_dir(&dir)?;
    mark_vault(&dir, false, &mut notes)?;
    create_note(&path, &mut notes)?;
    let note = relative_note(&dir, &path);
    Ok(launch(dir, note, notes))
}

// ==============================================================================
// The pieces
// ==============================================================================

/// The note PATH names inside `vault`, creating it when the cases say so.
/// A folder opens the vault (its most recent note).
fn note_in_vault(
    vault: &Path,
    path: &Path,
    wants_folder: bool,
    create: Create,
    read_only: bool,
    notes: &mut Vec<String>,
) -> Result<Option<String>, Refusal> {
    if path.is_dir() {
        return Ok(None);
    }
    if path.exists() {
        return Ok(relative_note(vault, path));
    }
    if create == Create::Never || read_only {
        return Err(Refusal(format!("{} does not exist", path.display())));
    }
    if wants_folder {
        // A folder only with `--create`: a typo'd folder is not a new note.
        if create != Create::Always {
            return Err(Refusal(format!(
                "the folder {} does not exist (pass --create to make it)",
                path.display()
            )));
        }
        make_dir(path)?;
        notes.push(format!("created the folder {}", path.display()));
        return Ok(None);
    }
    // A note without an extension is a Markdown note; so is one whose
    // "extension" has no letter in it (`v1.2`, `2026.11.04`: a version or
    // a date, not a file type).
    let typed = path
        .extension()
        .is_some_and(|e| e.to_string_lossy().chars().any(char::is_alphabetic));
    let path = if !typed {
        // Appended, not `with_extension`, which would make `v1.2` `v1.md`.
        let mut name = path.as_os_str().to_os_string();
        name.push(".md");
        PathBuf::from(name)
    } else {
        path.to_path_buf()
    };
    if !path.exists() {
        create_note(&path, notes)?;
    }
    Ok(relative_note(vault, &path))
}

/// The nearest vault holding `path`: itself or an ancestor with `.vault/`
/// or `.settings/`, or the default vault.
pub fn vault_of(path: &Path, default_vault: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|dir| {
            dir == &default_vault || dir.join(".vault").is_dir() || dir.join(".settings").is_dir()
        })
        .map(Path::to_path_buf)
}

/// Write `.vault/` into a folder opened as a new vault, so the next launch
/// finds it. Not when read-only: nothing is written then.
fn mark_vault(dir: &Path, read_only: bool, notes: &mut Vec<String>) -> Result<(), Refusal> {
    let marker = dir.join(".vault");
    if read_only || marker.is_dir() || dir.join(".settings").is_dir() {
        return Ok(());
    }
    make_dir(&marker)?;
    notes.push(format!("made {} a vault (created .vault/)", dir.display()));
    Ok(())
}

fn make_dir(dir: &Path) -> Result<(), Refusal> {
    fs::create_dir_all(dir).map_err(|e| Refusal(format!("cannot create {}: {e}", dir.display())))
}

fn create_note(path: &Path, notes: &mut Vec<String>) -> Result<(), Refusal> {
    if let Some(parent) = path.parent() {
        make_dir(parent)?;
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| Refusal(format!("cannot create {}: {e}", path.display())))?;
    notes.push(format!("created the note {}", path.display()));
    Ok(())
}

/// `path` relative to `vault`, `/`-separated, as the page's filesystem
/// names files.
fn relative_note(vault: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(vault).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// `.` and `..` taken out without asking the filesystem.
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// `path` with its folder resolved (`real`) and its last part as written.
fn real_folder(path: &Path) -> PathBuf {
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => real(parent).join(name),
        _ => real(path),
    }
}

/// The longest existing prefix of `path` with its symlinks resolved, and
/// the rest as written.
fn real(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut base = path;
    loop {
        if let Ok(found) = base.canonicalize() {
            return rest
                .iter()
                .rev()
                .fold(found, |acc: PathBuf, part| acc.join(part));
        }
        match (base.parent(), base.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                base = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

impl Launch {
    /// One line for `--verbose`, and for the running app's log.
    pub fn describe(&self) -> String {
        format!(
            "vault {}, {}{}{}",
            self.vault.display(),
            match &self.note {
                Some(note) => format!("note {note}"),
                None => "its most recent note".to_string(),
            },
            if self.read_only { ", read-only" } else { "" },
            if self.new_window { ", new window" } else { "" },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A fresh folder under the system's temporary directory, removed when
    /// dropped. (No `tempfile` dependency for this one use.)
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            static N: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "eznote-cli-{}-{}",
                std::process::id(),
                N.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&dir).expect("the temporary directory is writable");
            Self(dir.canonicalize().expect("the folder was just made"))
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn args(argv: &[&str]) -> Args {
        Args::parse_from_argv(std::iter::once("eznote").chain(argv.iter().copied()))
            .expect("the test's arguments parse")
    }

    /// `home/` (not a vault), `home/notes/` (a vault), `home/Documents/eznote`
    /// (the default vault, not yet made).
    fn world() -> (Scratch, PathBuf, PathBuf) {
        let s = Scratch::new();
        let home = s.0.join("home");
        let notes = home.join("notes");
        fs::create_dir_all(notes.join(".vault")).expect("writable");
        fs::write(notes.join("plan.md"), "# Plan\n").expect("writable");
        let default = home.join("Documents").join("eznote");
        (s, home, default)
    }

    fn run(argv: &[&str], cwd: &Path, home: &Path, default: &Path) -> Result<Launch, Refusal> {
        resolve(
            &args(argv),
            &Context {
                cwd,
                default_vault: default,
                home: Some(home),
            },
        )
    }

    #[test]
    fn no_path_opens_the_default_vault_and_makes_its_folder() {
        let (_s, home, default) = world();
        let launch = run(&[], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, default);
        assert_eq!(launch.note, None);
        assert!(default.is_dir());
    }

    #[test]
    fn a_note_inside_a_vault_opens_that_vault_and_note() {
        let (_s, home, default) = world();
        let launch = run(&["notes/plan.md"], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, home.join("notes"));
        assert_eq!(launch.note.as_deref(), Some("plan.md"));
        // From inside, with `..`.
        let launch = run(
            &["../notes/./plan.md"],
            &home.join("notes"),
            &home,
            &default,
        )
        .expect("opens");
        assert_eq!(launch.note.as_deref(), Some("plan.md"));
    }

    #[test]
    fn a_vault_is_found_by_settings_too_and_the_nearest_wins() {
        let (_s, home, default) = world();
        let inner = home.join("notes").join("work");
        fs::create_dir_all(inner.join(".settings")).expect("writable");
        fs::write(inner.join("todo.md"), "").expect("writable");
        let launch = run(&["notes/work/todo.md"], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, inner);
        assert_eq!(launch.note.as_deref(), Some("todo.md"));
    }

    #[test]
    fn a_missing_note_inside_a_vault_is_created_with_md_unless_no_create() {
        let (_s, home, default) = world();
        let refused = run(&["--no-create", "notes/new"], &home, &home, &default);
        assert!(refused.is_err());
        assert!(!home.join("notes/new.md").exists());
        let launch = run(&["notes/v1.2"], &home, &home, &default).expect("opens");
        assert_eq!(launch.note.as_deref(), Some("v1.2.md"));
        let launch = run(&["notes/data.json"], &home, &home, &default).expect("opens");
        assert_eq!(launch.note.as_deref(), Some("data.json"));
        let launch = run(&["notes/sub/new"], &home, &home, &default).expect("opens");
        assert_eq!(launch.note.as_deref(), Some("sub/new.md"));
        assert!(home.join("notes/sub/new.md").is_file());
        // The second resolution (the running app's) finds it and creates nothing.
        let again = run(&["notes/sub/new"], &home, &home, &default).expect("opens");
        assert_eq!(again.note, launch.note);
        assert!(again.notes.is_empty());
    }

    #[test]
    fn a_folder_outside_any_vault_is_made_one() {
        let (_s, home, default) = world();
        fs::create_dir_all(home.join("loose")).expect("writable");
        let launch = run(&["loose"], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, home.join("loose"));
        assert!(home.join("loose/.vault").is_dir());
    }

    #[test]
    fn a_file_outside_any_vault_opens_its_folder_as_one_but_never_home() {
        let (_s, home, default) = world();
        fs::create_dir_all(home.join("loose")).expect("writable");
        fs::write(home.join("loose/a.md"), "").expect("writable");
        let launch = run(&["loose/a.md"], &home, &home, &default).expect("opens");
        assert_eq!(
            (launch.vault, launch.note.as_deref()),
            (home.join("loose"), Some("a.md"))
        );
        fs::write(home.join("b.md"), "").expect("writable");
        let refused = run(&["b.md"], &home, &home, &default).expect_err("home is refused");
        assert!(refused.0.contains("--vault"), "{refused}");
        assert!(!home.join(".vault").exists());
        // Named with --vault, home is opened.
        let launch = run(&["--vault", ".", "b.md"], &home, &home, &default).expect("opens");
        assert_eq!(
            (launch.vault, launch.note.as_deref()),
            (home.clone(), Some("b.md"))
        );
    }

    #[test]
    fn a_missing_path_outside_any_vault_is_refused_unless_create() {
        let (_s, home, default) = world();
        assert!(run(&["elsewhere/idea.md"], &home, &home, &default).is_err());
        assert!(!home.join("elsewhere").exists());
        let launch =
            run(&["--create", "elsewhere/idea.md"], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, home.join("elsewhere"));
        assert_eq!(launch.note.as_deref(), Some("idea.md"));
        assert!(home.join("elsewhere/.vault").is_dir());
        let launch = run(&["--create", "journal"], &home, &home, &default).expect("opens");
        assert_eq!((launch.vault, launch.note), (home.join("journal"), None));
        assert!(home.join("journal/.vault").is_dir());
    }

    #[test]
    fn vault_option_requires_the_path_inside_it_and_an_existing_folder() {
        let (_s, home, default) = world();
        fs::create_dir_all(home.join("other")).expect("writable");
        let refused = run(
            &["--vault", "other", "notes/plan.md"],
            &home,
            &home,
            &default,
        )
        .expect_err("outside");
        assert!(refused.0.contains("not inside"), "{refused}");
        assert!(run(&["--vault", "missing"], &home, &home, &default).is_err());
        let launch =
            run(&["--vault", "missing", "--create"], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, home.join("missing"));
        assert!(home.join("missing/.vault").is_dir());
    }

    #[test]
    fn read_only_writes_nothing_and_refuses_what_it_would_create() {
        let (_s, home, default) = world();
        fs::create_dir_all(home.join("loose")).expect("writable");
        let launch = run(&["--read-only", "loose"], &home, &home, &default).expect("opens");
        assert!(launch.read_only);
        assert!(!home.join("loose/.vault").exists());
        assert!(run(&["--read-only", "notes/new.md"], &home, &home, &default).is_err());
        assert!(!home.join("notes/new.md").exists());
        // Its own window, and the default vault's folder is not made.
        run(&["--read-only"], &home, &home, &default).expect("opens");
        assert!(!default.exists());
    }

    #[test]
    fn a_file_named_as_a_folder_is_refused() {
        let (_s, home, default) = world();
        let refused = run(&["notes/plan.md/"], &home, &home, &default).expect_err("a file");
        assert!(refused.0.contains("not a folder"), "{refused}");
    }

    #[cfg(unix)]
    #[test]
    fn a_note_linked_from_outside_is_the_vaults_and_makes_no_vault_elsewhere() {
        let (_s, home, default) = world();
        fs::create_dir_all(home.join("outside")).expect("writable");
        fs::write(home.join("outside/x.md"), "").expect("writable");
        std::os::unix::fs::symlink(home.join("outside/x.md"), home.join("notes/ext.md"))
            .expect("symlinks can be made here");
        let launch = run(&["notes/ext.md"], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, home.join("notes"));
        assert_eq!(launch.note.as_deref(), Some("ext.md"));
        assert!(!home.join("outside/.vault").exists());
        // A linked folder still finds the vault it leads to.
        std::os::unix::fs::symlink(home.join("notes"), home.join("shortcut")).expect("symlinks");
        let launch = run(&["shortcut/plan.md"], &home, &home, &default).expect("opens");
        assert_eq!(launch.vault, home.join("notes"));
    }

    #[test]
    fn the_last_of_create_and_no_create_wins_and_finder_serials_are_dropped() {
        assert_eq!(args(&["--create", "--no-create"]).create(), Create::Never);
        assert_eq!(args(&["--no-create", "--create"]).create(), Create::Always);
        assert_eq!(args(&["-psn_0_12345"]), Args::default());
    }

    #[test]
    fn decorations_take_a_mode_name_in_any_case_and_nothing_else() {
        use crate::decorations::Mode;
        assert_eq!(args(&[]).decorations, None);
        assert_eq!(
            args(&["--decorations", "bare"]).decorations,
            Some(Mode::Bare)
        );
        assert_eq!(
            args(&["--decorations=Plain"]).decorations,
            Some(Mode::Plain)
        );
        assert_eq!(
            args(&["--decorations", "SYSTEM", "notes/plan.md"]).decorations,
            Some(Mode::System)
        );
        // Not a mode: a usage error (clap's, status 2), naming the modes.
        let refused =
            Args::parse_from_argv(["eznote", "--decorations", "tiling"]).expect_err("not a mode");
        assert_eq!(refused.kind(), clap::error::ErrorKind::InvalidValue);
        assert!(
            refused.to_string().contains("client, plain, bare, system"),
            "{refused}"
        );
    }
}
