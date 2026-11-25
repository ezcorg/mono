// SPDX-License-Identifier: AGPL-3.0-only
//! The terminal: the user's login shell in a PTY, for the editor's
//! ```` ```terminal ```` blocks (`@joinezco/markdown-editor`'s `terminal`
//! option; the frontend half is `src/lib/terminal.ts`).
//!
//! A small inlined plugin, `terminal`, so its four commands have their own
//! permissions (`terminal:allow-open`, …, `terminal:default` for all four;
//! build.rs declares them) and the capability file names what the window may
//! do instead of every app command being callable by default.
//!
//! - `open(cols, rows, cwd?, host_cwd?, vault?, output, exit) -> id` spawns the
//!   shell. `output` is a `tauri::ipc::Channel` the PTY's bytes are sent
//!   through as raw (binary) messages; `exit` hears the shell's exit code,
//!   once.
//! - `write(id, data)` types into it, `resize(id, cols, rows)` reshapes the
//!   tty (the kernel then sends the shell `SIGWINCH`), `close(id)` kills it.
//! - `cwd(id) -> path?` says where the shell is now, for the editor's
//!   terminal history (`docs/terminal-history.md` in the markdown editor):
//!   the editor keeps it with what the terminal showed, and hands it back
//!   as `host_cwd` when the note is reopened, so the new shell starts where
//!   the last one was.
//!
//! Channels, not events: a channel belongs to the one `open` call that made
//! it, so a session's bytes reach only the block that asked for them (an
//! event is broadcast to every listener of its name), arrive in order, and
//! are sent as bytes rather than a JSON array of numbers.
//!
//! A session belongs to the webview that opened it, and goes with that
//! page: when the webview starts loading a page (a reload, a dev server's
//! full reload, a navigation), when its window is destroyed, and when the
//! app exits, its sessions are killed. (A failed `Channel::send` is no
//! sign: a reloaded webview still exists, and the send succeeds into a
//! page that no longer listens.) The page also closes its sessions itself
//! on `pagehide` (`src/lib/terminal.ts`).
//!
//! Security posture: the shell runs as the app's own user with the app's own
//! environment (plus `TERM`, less a dev server's `npm_*` and the like),
//! never as anyone else; the program is always the user's login shell (the
//! passwd entry, see `login_shell`), never one the page names. What the page
//! can choose is the size and the directory (`cwd`, or `host_cwd`, which the
//! page read from a file of the vault: no more trusted, and no more
//! powerful, than `cwd`). What it can learn is where its own shells are
//! (`cwd`), which it could have asked the shell itself. Only
//! windows granted `terminal:default` in `capabilities/default.json` (the
//! main window, on the app's own origin) can call it. A shell can do anything
//! the user can, so nothing further is gated here: the gate is that only the
//! app's own frontend reaches these commands.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, Runtime, State, Webview};

// ==============================================================================
// Sessions
// ==============================================================================

/// A running shell: what `write`, `resize` and `close` reach it through.
/// Dropped (closed, its page gone, the app quitting), it kills the shell.
struct Session {
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    /// The shell's process id, where the platform gave one: how `cwd`
    /// finds the shell's working directory. Taken out the moment the shell
    /// is reaped: the session stays in the table a little longer (its last
    /// output is let through), and the number is then free for the kernel
    /// to give another process, whose directory is not this shell's.
    pid: Mutex<Option<u32>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Ok(mut killer) = self.killer.lock() {
            // Already gone when the shell exited on its own: nothing to do.
            let _ = killer.kill();
        }
    }
}

/// Open sessions by the id `open` returned, each with the label of the
/// webview that opened it. Generic over what it holds so the table can be
/// tested without a PTY: dropping an entry is what ends a session.
struct Table<S> {
    next: AtomicU32,
    open: Mutex<HashMap<u32, (String, Arc<S>)>>,
}

impl<S> Default for Table<S> {
    fn default() -> Self {
        Self {
            next: AtomicU32::new(0),
            open: Mutex::new(HashMap::new()),
        }
    }
}

impl<S> Table<S> {
    fn insert(&self, webview: &str, session: S) -> Result<u32, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.open
            .lock()
            .map_err(|_| {
                "while attempting to keep the terminal: its table is poisoned".to_string()
            })?
            .insert(id, (webview.to_string(), Arc::new(session)));
        Ok(id)
    }

    /// Session `id`, for the webview that opened it. Another webview's id
    /// is answered as one that does not exist: ids count up from 0, and
    /// every window of the app may call the plugin, so a window of one
    /// vault could otherwise type into, close, or ask the directory of a
    /// shell another vault's window opened.
    fn get(&self, webview: &str, id: u32) -> Result<Arc<S>, String> {
        self.open
            .lock()
            .map_err(|_| {
                "while attempting to find the terminal: its table is poisoned".to_string()
            })?
            .get(&id)
            .filter(|(label, _)| label == webview)
            .map(|(_, session)| Arc::clone(session))
            .ok_or_else(|| format!("no terminal {id} (it has exited or was closed)"))
    }

    /// Ends session `id` if `webview` opened it. One already gone, or
    /// another webview's, is no error and ends nothing.
    fn remove(&self, webview: &str, id: u32) {
        // Dropped (and its shell killed) outside the lock.
        let removed = self.open.lock().ok().and_then(|mut open| {
            let ours = open.get(&id).is_some_and(|(label, _)| label == webview);
            ours.then(|| open.remove(&id)).flatten()
        });
        drop(removed);
    }

    /// Ends session `id` whoever opened it: the app's own doing (the shell
    /// exited), never a page's.
    fn end(&self, id: u32) -> Option<Arc<S>> {
        self.open
            .lock()
            .ok()
            .and_then(|mut open| open.remove(&id))
            .map(|(_, session)| session)
    }

    /// Session `id` whoever opened it, for the app's own use.
    fn find(&self, id: u32) -> Option<Arc<S>> {
        self.open
            .lock()
            .ok()
            .and_then(|open| open.get(&id).map(|(_, session)| Arc::clone(session)))
    }

    /// Ends every session `webview` opened; how many there were.
    fn remove_webview(&self, webview: &str) -> usize {
        let removed: Vec<(String, Arc<S>)> = self
            .open
            .lock()
            .map(|mut open| {
                let ids: Vec<u32> = open
                    .iter()
                    .filter(|(_, (label, _))| label == webview)
                    .map(|(id, _)| *id)
                    .collect();
                ids.iter().filter_map(|id| open.remove(id)).collect()
            })
            .unwrap_or_default();
        removed.len()
    }

    /// Ends every session.
    fn clear(&self) {
        let removed: Vec<(String, Arc<S>)> = self
            .open
            .lock()
            .map(|mut open| open.drain().map(|(_, entry)| entry).collect())
            .unwrap_or_default();
        drop(removed);
    }
}

type Sessions = Table<Session>;

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

// ==============================================================================
// The shell
// ==============================================================================

/// The user's login shell: the passwd entry (`getpwuid`, through `nix`;
/// on macOS that is Directory Services, the shell Terminal.app runs), else
/// `$SHELL` if `/etc/shells` lists it, else portable-pty's own choice.
///
/// `$SHELL` is not first: a host started from a development environment
/// inherits that environment's `$SHELL` (a Nix dev shell's bash, built
/// without readline: no line editing, a `PS1` drawn with its `\[ \]`
/// escapes showing), not the shell the user logs in with.
#[cfg(unix)]
fn login_shell() -> Option<String> {
    let passwd = nix::unistd::User::from_uid(nix::unistd::getuid())
        .ok()
        .flatten()
        .map(|user| user.shell.to_string_lossy().into_owned())
        .filter(|shell| !shell.is_empty());
    passwd.or_else(|| {
        let shell = std::env::var("SHELL").ok()?;
        let listed = std::fs::read_to_string("/etc/shells").ok()?;
        listed
            .lines()
            .map(str::trim)
            .any(|line| line == shell)
            .then_some(shell)
    })
}

/// Where a new shell starts: the directory the last session of this
/// terminal was in (`restored`, from the editor's record of it), else the
/// note's folder (`cwd`), each only if it is a directory now. Neither: the
/// shell starts where portable-pty puts it (home).
///
/// `restored` first, since that is the point of restoring; it falls back
/// rather than failing because a record can outlive its directory (a
/// checkout deleted, a volume not mounted).
///
/// `restored` comes from a file of the vault, and a vault can be cloned
/// or synced from anywhere: a record could name any directory on the
/// disk, and a shell that starts in one runs what that directory's
/// tooling runs at a prompt (a git-aware prompt reads `.git/config`). So
/// it is taken only if it is absolute (a relative one would be read from
/// the app's own directory) and, links resolved, inside one of `within`:
/// the vault's folder and the user's home, where a shell the user opened
/// in a note could plausibly have been. Anything else: the note's folder.
fn start_dir(
    restored: Option<PathBuf>,
    cwd: Option<PathBuf>,
    within: &[PathBuf],
) -> Option<PathBuf> {
    let inside = |dir: &PathBuf| {
        let Ok(real) = dir.canonicalize() else {
            return false;
        };
        within
            .iter()
            .filter_map(|root| root.canonicalize().ok())
            .any(|root| real.starts_with(root))
    };
    restored
        .filter(|dir| dir.is_absolute() && dir.is_dir() && inside(dir))
        .or_else(|| cwd.filter(|dir| dir.is_dir()))
}

/// The user's home folder, as the environment names it.
fn home_dir() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
}

/// The working directory of process `pid`, if the platform can say.
///
/// Linux: the `/proc/<pid>/cwd` link. It is the shell's own directory, not
/// that of a program running in it (a `cd` inside a subshell or an editor
/// is not the shell's).
#[cfg(target_os = "linux")]
fn cwd_of(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

/// TODO: macOS (`proc_pidinfo` with `PROC_PIDVNODEPATHINFO`) and Windows
/// (reading the process's PEB, or a shell integration sequence, OSC 7).
/// Until then a restored terminal starts in the note's folder there.
#[cfg(not(target_os = "linux"))]
fn cwd_of(_pid: u32) -> Option<PathBuf> {
    None
}

/// Variables a development server sets for its own children, which a
/// shell started from the app would otherwise inherit (a released app has
/// none of them).
fn inherited_from_tooling(name: &str) -> bool {
    name.starts_with("npm_")
        || name.starts_with("PNPM_")
        || matches!(name, "NODE_PATH" | "NODE_ENV" | "INIT_CWD" | "IN_NIX_SHELL")
}

// ==============================================================================
// Commands
// ==============================================================================

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn open<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    sessions: State<'_, Sessions>,
    cols: u16,
    rows: u16,
    cwd: Option<PathBuf>,
    host_cwd: Option<PathBuf>,
    vault: Option<PathBuf>,
    output: Channel<InvokeResponseBody>,
    exit: Channel<u32>,
) -> Result<u32, String> {
    // One host a window (src/windows.rs): a shell of this computer's own
    // is the platform host's. A window on the user's icanhaz daemon has
    // that daemon's terminals, behind its consent, and none from here.
    app.state::<crate::windows::Windows>()
        .may_use_platform(webview.label())
        .map_err(|why| format!("eznote: {why}"))?;
    let pair = native_pty_system()
        .openpty(size(cols, rows))
        .map_err(|e| format!("while attempting to open a pty: {e}"))?;

    // portable-pty's default program, run as a login shell (a `-` argv0),
    // is whatever its `SHELL` names: set to the login shell.
    let mut cmd = CommandBuilder::new_default_prog();
    #[cfg(unix)]
    if let Some(shell) = login_shell() {
        cmd.env("SHELL", shell);
    }
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(inherited_from_tooling) {
            cmd.env_remove(name);
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "eznote");
    // A directory that is not one is left out: the shell starts at home.
    let within: Vec<PathBuf> = vault.into_iter().chain(home_dir()).collect();
    if let Some(dir) = start_dir(host_cwd, cwd, &within) {
        cmd.cwd(dir);
    }

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("while attempting to start the shell: {e}"))?;
    // The slave end is the shell's now: ours closed, the master reads EOF
    // once the shell and whatever it started have exited.
    drop(pair.slave);
    let killer = child.clone_killer();
    let pid = child.process_id();
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("while attempting to read the pty: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("while attempting to write the pty: {e}"))?;

    let id = sessions.insert(
        webview.label(),
        Session {
            writer: Mutex::new(writer),
            master: Mutex::new(pair.master),
            killer: Mutex::new(killer),
            pid: Mutex::new(pid),
        },
    )?;

    // The PTY's output, on a thread of its own (portable-pty's reads block),
    // to the channel.
    // TODO: a job the shell left in the background keeps the tty open after
    // the shell exits, and this thread (blocked in `read`) with it, until the
    // job ends; closing the master's last fd would end it, but the reader
    // holds a dup of it.
    let (read_done, reader_finished) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if output
                        .send(InvokeResponseBody::Raw(buf[..n].to_vec()))
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
        let _ = read_done.send(());
    });

    // The shell's end. Its last output is let through first (the reader
    // reaching EOF), for a moment at most: a job it left running in the
    // background can hold the tty open for as long as it runs.
    std::thread::spawn(move || {
        let code = child.wait().map(|status| status.exit_code()).unwrap_or(1);
        // Reaped: its pid may be another process's from here on.
        if let Some(session) = app.state::<Sessions>().find(id) {
            if let Ok(mut pid) = session.pid.lock() {
                *pid = None;
            }
        }
        let _ = reader_finished.recv_timeout(Duration::from_millis(500));
        let _ = exit.send(code);
        drop(app.state::<Sessions>().end(id));
    });

    Ok(id)
}

#[tauri::command]
async fn write<R: Runtime>(
    webview: Webview<R>,
    sessions: State<'_, Sessions>,
    id: u32,
    data: String,
) -> Result<(), String> {
    let session = sessions.get(webview.label(), id)?;
    // A blocking write, off the async runtime: a paste into a program that
    // is not reading fills the pty's buffer and waits for it.
    tauri::async_runtime::spawn_blocking(move || {
        let mut writer = session.writer.lock().map_err(|_| {
            "while attempting to type into the terminal: its writer is poisoned".to_string()
        })?;
        writer
            .write_all(data.as_bytes())
            .and_then(|()| writer.flush())
            .map_err(|e| format!("while attempting to type into the terminal: {e}"))
    })
    .await
    .map_err(|e| format!("while attempting to type into the terminal: {e}"))?
}

#[tauri::command]
async fn resize<R: Runtime>(
    webview: Webview<R>,
    sessions: State<'_, Sessions>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = sessions.get(webview.label(), id)?;
    let master = session
        .master
        .lock()
        .map_err(|_| "while attempting to resize the terminal: its pty is poisoned".to_string())?;
    master
        .resize(size(cols, rows))
        .map_err(|e| format!("while attempting to resize the terminal: {e}"))
}

#[tauri::command]
async fn close<R: Runtime>(
    webview: Webview<R>,
    sessions: State<'_, Sessions>,
    id: u32,
) -> Result<(), String> {
    // Closing one already gone is no error: the block and the shell may
    // both be ending at once.
    sessions.remove(webview.label(), id);
    Ok(())
}

/// Where the shell of terminal `id` is now: `None` when the platform cannot
/// say (see `cwd_of`), the path is not UTF-8, or the shell has gone.
#[tauri::command]
async fn cwd<R: Runtime>(
    webview: Webview<R>,
    sessions: State<'_, Sessions>,
    id: u32,
) -> Result<Option<String>, String> {
    // A terminal already closed is no error: the editor asks as it writes
    // its record, and the shell may have just exited. Nor is another
    // webview's: it is answered as one that is not there.
    let Ok(session) = sessions.get(webview.label(), id) else {
        return Ok(None);
    };
    // No pid: the platform gave none, or the shell has been reaped.
    let pid = session.pid.lock().ok().and_then(|pid| *pid);
    Ok(pid
        .and_then(cwd_of)
        .and_then(|dir| dir.into_os_string().into_string().ok()))
}

/// The name of the folder the editor keeps terminal records in, at a
/// vault's root (the markdown editor's `HISTORY_DIR`).
const HISTORY_DIR: &str = ".terminal";

/// Make a vault's `.terminal` folder the user's alone: the folder `0700`,
/// each record in it `0600`.
///
/// The records hold whatever a terminal printed, secrets included, and
/// the fs plugin creates files with the process's umask (usually `0644`
/// in a `0755` folder): readable by anyone who can reach the vault (a
/// vault outside a private home, a shared mount). The page creates new
/// ones with these modes itself; this tightens what is already there (a
/// folder from an earlier build, a file a sync tool brought).
///
/// Refuses anything that is not a real directory named `.terminal`: the
/// page names the path, and this must not be a way to change the mode of
/// another folder, nor to follow a link out of the vault. A link inside
/// the folder is left alone (never followed); the page refuses to write
/// through one.
#[cfg(unix)]
fn secure_history(dir: &std::path::Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    if !dir.is_absolute() || dir.file_name().and_then(|name| name.to_str()) != Some(HISTORY_DIR) {
        return Err(format!(
            "while attempting to keep terminal records private: {} is not a vault's {HISTORY_DIR} folder",
            dir.display()
        ));
    }
    let meta = std::fs::symlink_metadata(dir)
        .map_err(|e| format!("while attempting to look at {}: {e}", dir.display()))?;
    if !meta.file_type().is_dir() {
        return Err(format!(
            "while attempting to keep terminal records private: {} is a link or a file, not a folder",
            dir.display()
        ));
    }
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|e| format!("while attempting to make {} private: {e}", dir.display()))?;
    let entries = std::fs::read_dir(dir)
        .map_err(|e| format!("while attempting to list {}: {e}", dir.display()))?;
    for entry in entries.flatten() {
        // Regular files only, by the entry itself (a link is not followed).
        if entry.file_type().is_ok_and(|kind| kind.is_file()) {
            std::fs::set_permissions(entry.path(), std::fs::Permissions::from_mode(0o600))
                .map_err(|e| {
                    format!(
                        "while attempting to make {} private: {e}",
                        entry.path().display()
                    )
                })?;
        }
    }
    Ok(())
}

/// TODO: Windows has no modes; an ACL for the user alone would be the
/// same promise there. Nothing is changed.
#[cfg(not(unix))]
fn secure_history(_dir: &std::path::Path) -> Result<(), String> {
    Ok(())
}

/// See `secure_history`: asked by the page before it first writes a
/// terminal record in a vault.
#[tauri::command]
async fn secure(dir: PathBuf) -> Result<(), String> {
    secure_history(&dir)
}

// ==============================================================================
// The plugin
// ==============================================================================

/// The `terminal` plugin. A webview's sessions are killed when it loads a
/// page or its window goes, and every session when the app exits.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("terminal")
        .invoke_handler(tauri::generate_handler![
            open, write, resize, close, cwd, secure
        ])
        .setup(|app, _api| {
            app.manage(Sessions::default());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                webview.state::<Sessions>().remove_webview(webview.label());
            }
        })
        .on_event(|app, event| match event {
            tauri::RunEvent::Exit => app.state::<Sessions>().clear(),
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                // The main window's webview has the window's label.
                app.state::<Sessions>().remove_webview(label);
            }
            _ => {}
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    /// A stand-in session that counts its drops (a real one kills its shell).
    struct Counted(Arc<AtomicUsize>);
    impl Drop for Counted {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn sessions_end_when_closed_by_webview_and_all_at_once() {
        let ended = Arc::new(AtomicUsize::new(0));
        let table: Table<Counted> = Table::default();
        let a = table
            .insert("main", Counted(ended.clone()))
            .expect("fresh table");
        let b = table
            .insert("main", Counted(ended.clone()))
            .expect("fresh table");
        let c = table
            .insert("other", Counted(ended.clone()))
            .expect("fresh table");
        assert_ne!(a, b);
        assert!(table.get("main", a).is_ok());

        // Closed by id: that one ended, a second close is no error.
        table.remove("main", a);
        table.remove("main", a);
        assert_eq!(ended.load(Ordering::SeqCst), 1);
        assert!(table.get("main", a).is_err());

        // A session held by a command in flight ends when that lets go.
        let held = table.get("main", b).expect("b is open");
        // A page reload in "main": its sessions go, "other"'s stay.
        assert_eq!(table.remove_webview("main"), 1);
        assert_eq!(ended.load(Ordering::SeqCst), 1);
        drop(held);
        assert_eq!(ended.load(Ordering::SeqCst), 2);
        assert!(table.get("other", c).is_ok());
        assert_eq!(table.remove_webview("main"), 0);

        // The app exits: everything ends.
        table.clear();
        assert_eq!(ended.load(Ordering::SeqCst), 3);
        assert!(table.get("other", c).is_err());
    }

    #[test]
    fn a_session_answers_only_the_webview_that_opened_it() {
        let ended = Arc::new(AtomicUsize::new(0));
        let table: Table<Counted> = Table::default();
        let first = table
            .insert("main", Counted(ended.clone()))
            .expect("fresh table");
        // Another vault's window, guessing the id (they count up from 0).
        assert!(table.get("main-2", first).is_err());
        let said = table.get("main-2", first).err().expect("refused above");
        // Answered as an id that does not exist: no word that it is another's.
        assert_eq!(
            said,
            table
                .get("main-2", first + 100)
                .err()
                .expect("no such id")
                .replace(&(first + 100).to_string(), &first.to_string())
        );
        // Its close ends nothing.
        table.remove("main-2", first);
        assert_eq!(ended.load(Ordering::SeqCst), 0);
        assert!(table.get("main", first).is_ok());
        // The opener's does; and the app's own end (the shell exited) asks no one.
        table.remove("main", first);
        assert_eq!(ended.load(Ordering::SeqCst), 1);
        let second = table
            .insert("main", Counted(ended.clone()))
            .expect("the table still takes sessions");
        assert!(table.find(second).is_some());
        drop(table.end(second));
        assert_eq!(ended.load(Ordering::SeqCst), 2);
        assert!(table.find(second).is_none());
    }

    /// A fresh directory under the system's temporary one, removed on drop.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "eznote-terminal-{name}-{}-{:?}",
                std::process::id(),
                std::thread::current().id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("the temporary directory is writable");
            // Canonical: /proc reports the real path (macOS's /tmp is a link).
            Self(dir.canonicalize().expect("the directory was just made"))
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_restored_shell_starts_where_the_last_one_was_if_that_is_still_a_directory() {
        let scratch = Scratch::new("start");
        let vault = scratch.0.join("vault");
        let restored = vault.join("api");
        let note = vault.join("notes");
        std::fs::create_dir_all(&restored).expect("the scratch directory is writable");
        std::fs::create_dir_all(&note).expect("the scratch directory is writable");
        let within = [vault.clone()];

        // The restored directory wins over the note's folder.
        assert_eq!(
            start_dir(Some(restored.clone()), Some(note.clone()), &within),
            Some(restored.clone())
        );
        // Gone since (a checkout deleted): the note's folder.
        std::fs::remove_dir(&restored).expect("the directory is empty");
        assert_eq!(
            start_dir(Some(restored.clone()), Some(note.clone()), &within),
            Some(note.clone())
        );
        // A file where the directory was is no directory either.
        std::fs::write(&restored, b"not a directory").expect("the scratch directory is writable");
        assert_eq!(
            start_dir(Some(restored.clone()), Some(note.clone()), &within),
            Some(note.clone())
        );
        // No record: the note's folder, as before; neither: the shell's own choice.
        assert_eq!(start_dir(None, Some(note.clone()), &within), Some(note));
        assert_eq!(start_dir(Some(restored), None, &within), None);
        assert_eq!(start_dir(None, None, &within), None);
    }

    #[test]
    fn a_record_cannot_start_a_shell_outside_the_vault_and_the_home() {
        let scratch = Scratch::new("confine");
        let vault = scratch.0.join("vault");
        let note = vault.join("notes");
        let home = scratch.0.join("home");
        let project = home.join("src/api");
        // A checkout from somewhere, beside neither.
        let elsewhere = scratch.0.join("cloned-repo");
        for dir in [&note, &project, &elsewhere] {
            std::fs::create_dir_all(dir).expect("the scratch directory is writable");
        }
        let within = [vault.clone(), home.clone()];

        // Inside the vault or the home: taken.
        assert_eq!(
            start_dir(Some(project.clone()), Some(note.clone()), &within),
            Some(project.clone())
        );
        // A real directory, but outside both: the note's folder.
        assert_eq!(
            start_dir(Some(elsewhere.clone()), Some(note.clone()), &within),
            Some(note.clone())
        );
        assert_eq!(
            start_dir(Some(PathBuf::from("/")), Some(note.clone()), &within),
            Some(note.clone())
        );
        // Relative (read from wherever the app was started): never.
        assert_eq!(
            start_dir(Some(PathBuf::from(".")), Some(note.clone()), &within),
            Some(note.clone())
        );
        // Inside by its name, outside by where it leads: a link is resolved first.
        #[cfg(unix)]
        {
            let way_out = vault.join("way-out");
            std::os::unix::fs::symlink(&elsewhere, &way_out).expect("links can be made");
            assert_eq!(
                start_dir(Some(way_out), Some(note.clone()), &within),
                Some(note.clone())
            );
            let dotted = vault.join("notes/../../cloned-repo");
            assert_eq!(
                start_dir(Some(dotted), Some(note.clone()), &within),
                Some(note.clone())
            );
        }
        // With nowhere named, nothing from a record is taken.
        assert_eq!(
            start_dir(Some(project), Some(note.clone()), &[]),
            Some(note)
        );
    }

    /// The whole path the editor relies on, with a real PTY: a shell told to
    /// start in a directory is found there, and found again after a `cd`.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_working_directory_of_a_running_shell_is_read_and_follows_cd() {
        let scratch = Scratch::new("cwd");
        let inner = scratch.0.join("deeper");
        std::fs::create_dir_all(&inner).expect("the scratch directory is writable");

        let pair = native_pty_system()
            .openpty(size(80, 24))
            .expect("a pty can be opened in the test environment");
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.cwd(&scratch.0);
        let mut child = pair
            .slave
            .spawn_command(cmd)
            .expect("/bin/sh exists and starts");
        drop(pair.slave);
        let pid = child.process_id().expect("a spawned child has a pid");
        let mut writer = pair.master.take_writer().expect("the master has a writer");

        // No fixed sleep: the directory is asked for until it is the one
        // expected, under a generous deadline (a busy machine starts slowly).
        let until = |want: &PathBuf| {
            let deadline = std::time::Instant::now() + Duration::from_secs(30);
            loop {
                let now = cwd_of(pid);
                if now.as_ref() == Some(want) {
                    return now;
                }
                if std::time::Instant::now() > deadline {
                    return now;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        assert_eq!(until(&scratch.0), Some(scratch.0.clone()));
        writer
            .write_all(b"cd deeper\n")
            .expect("the shell reads its tty");
        assert_eq!(until(&inner), Some(inner.clone()));

        child.kill().expect("the shell is still running");
        let _ = child.wait();
        // A process that has gone has no directory: asked, not assumed.
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while cwd_of(pid).is_some() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(cwd_of(pid), None);
    }

    #[cfg(unix)]
    #[test]
    fn the_records_folder_and_its_records_are_made_the_users_alone() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &std::path::Path| {
            std::fs::symlink_metadata(path)
                .expect("the path was just made")
                .permissions()
                .mode()
                & 0o777
        };
        let scratch = Scratch::new("secure");
        let dir = scratch.0.join(".terminal");
        std::fs::create_dir_all(&dir).expect("the scratch directory is writable");
        let record = dir.join("k3x9qa7b.log");
        std::fs::write(&record, b"{}\nsecret").expect("the folder is writable");
        // As an earlier build left them: readable by anyone.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755))
            .expect("our own folder");
        std::fs::set_permissions(&record, std::fs::Permissions::from_mode(0o644))
            .expect("our own file");
        // A link in the folder, to a file outside it: never followed.
        let outside = scratch.0.join("plan.md");
        std::fs::write(&outside, b"# Plan").expect("the scratch directory is writable");
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o644))
            .expect("our own file");
        std::os::unix::fs::symlink(&outside, dir.join("linked.log")).expect("links can be made");

        secure_history(&dir).expect("a real .terminal folder");
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&record), 0o600);
        assert_eq!(mode(&outside), 0o644);

        // Not a way to change another folder's mode, by name or by a link.
        let other = scratch.0.join("notes");
        std::fs::create_dir_all(&other).expect("the scratch directory is writable");
        std::fs::set_permissions(&other, std::fs::Permissions::from_mode(0o755))
            .expect("our own folder");
        assert!(secure_history(&other).is_err());
        assert_eq!(mode(&other), 0o755);
        let vault = scratch.0.join("vault");
        std::fs::create_dir_all(&vault).expect("the scratch directory is writable");
        std::os::unix::fs::symlink(&other, vault.join(".terminal")).expect("links can be made");
        assert!(secure_history(&vault.join(".terminal")).is_err());
        assert_eq!(mode(&other), 0o755);
        assert!(secure_history(std::path::Path::new(".terminal")).is_err());
    }

    #[test]
    fn tooling_variables_are_not_inherited() {
        assert!(inherited_from_tooling("npm_config_user_agent"));
        assert!(inherited_from_tooling("IN_NIX_SHELL"));
        assert!(!inherited_from_tooling("PATH"));
        assert!(!inherited_from_tooling("HOME"));
    }
}
