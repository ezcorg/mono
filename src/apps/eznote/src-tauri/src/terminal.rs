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
//! - `open(cols, rows, cwd?, output, exit) -> id` spawns the shell. `output`
//!   is a `tauri::ipc::Channel` the PTY's bytes are sent through as raw
//!   (binary) messages; `exit` hears the shell's exit code, once.
//! - `write(id, data)` types into it, `resize(id, cols, rows)` reshapes the
//!   tty (the kernel then sends the shell `SIGWINCH`), `close(id)` kills it.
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
//! passwd entry, see `login_shell`), never one the page names. What the page can choose is the size and the directory. Only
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

    fn get(&self, id: u32) -> Result<Arc<S>, String> {
        self.open
            .lock()
            .map_err(|_| {
                "while attempting to find the terminal: its table is poisoned".to_string()
            })?
            .get(&id)
            .map(|(_, session)| Arc::clone(session))
            .ok_or_else(|| format!("no terminal {id} (it has exited or was closed)"))
    }

    /// Ends one session. One already gone is no error.
    fn remove(&self, id: u32) {
        // Dropped (and its shell killed) outside the lock.
        let removed = self.open.lock().ok().and_then(|mut open| open.remove(&id));
        drop(removed);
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
    output: Channel<InvokeResponseBody>,
    exit: Channel<u32>,
) -> Result<u32, String> {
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
    if let Some(dir) = cwd.filter(|dir| dir.is_dir()) {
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
        let _ = reader_finished.recv_timeout(Duration::from_millis(500));
        let _ = exit.send(code);
        app.state::<Sessions>().remove(id);
    });

    Ok(id)
}

#[tauri::command]
async fn write(sessions: State<'_, Sessions>, id: u32, data: String) -> Result<(), String> {
    let session = sessions.get(id)?;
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
async fn resize(
    sessions: State<'_, Sessions>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = sessions.get(id)?;
    let master = session
        .master
        .lock()
        .map_err(|_| "while attempting to resize the terminal: its pty is poisoned".to_string())?;
    master
        .resize(size(cols, rows))
        .map_err(|e| format!("while attempting to resize the terminal: {e}"))
}

#[tauri::command]
async fn close(sessions: State<'_, Sessions>, id: u32) -> Result<(), String> {
    // Closing one already gone is no error: the block and the shell may
    // both be ending at once.
    sessions.remove(id);
    Ok(())
}

// ==============================================================================
// The plugin
// ==============================================================================

/// The `terminal` plugin. A webview's sessions are killed when it loads a
/// page or its window goes, and every session when the app exits.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("terminal")
        .invoke_handler(tauri::generate_handler![open, write, resize, close])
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
        assert!(table.get(a).is_ok());

        // Closed by id: that one ended, a second close is no error.
        table.remove(a);
        table.remove(a);
        assert_eq!(ended.load(Ordering::SeqCst), 1);
        assert!(table.get(a).is_err());

        // A session held by a command in flight ends when that lets go.
        let held = table.get(b).expect("b is open");
        // A page reload in "main": its sessions go, "other"'s stay.
        assert_eq!(table.remove_webview("main"), 1);
        assert_eq!(ended.load(Ordering::SeqCst), 1);
        drop(held);
        assert_eq!(ended.load(Ordering::SeqCst), 2);
        assert!(table.get(c).is_ok());
        assert_eq!(table.remove_webview("main"), 0);

        // The app exits: everything ends.
        table.clear();
        assert_eq!(ended.load(Ordering::SeqCst), 3);
        assert!(table.get(c).is_err());
    }

    #[test]
    fn tooling_variables_are_not_inherited() {
        assert!(inherited_from_tooling("npm_config_user_agent"));
        assert!(inherited_from_tooling("IN_NIX_SHELL"));
        assert!(!inherited_from_tooling("PATH"));
        assert!(!inherited_from_tooling("HOME"));
    }
}
