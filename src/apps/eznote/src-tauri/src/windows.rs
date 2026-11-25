// SPDX-License-Identifier: AGPL-3.0-only
//! eznote's windows: one per vault (or per `--new-window`), each told its
//! vault and first note by the `launch` command, and a second launch of
//! the binary handed to the running app (the single-instance plugin).
//!
//! The first window is `main`, made from `tauri.conf.json`'s window (which
//! is not created by itself: `"create": false`), so its size and macOS
//! title bar stay in the config. Later windows are `main-1`, `main-2`, …,
//! made from the same config; the capability file grants `main*`.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::CapabilityBuilder;
use tauri::{
    AppHandle, Emitter, EventTarget, Manager, Runtime, WebviewWindow, WebviewWindowBuilder,
};

use crate::cli::{self, Launch};

/// What each window was opened on, by label, and whether its page has
/// asked yet (a note sent before then waits in `pending`, so a launch
/// that arrives while the page loads is not lost).
#[derive(Default)]
pub struct Windows {
    inner: Mutex<Registry>,
}

#[derive(Default)]
struct Registry {
    next: usize,
    windows: HashMap<String, Opened>,
    /// `--verbose` on the first launch: the running app logs what later
    /// launches open.
    verbose: bool,
}

struct Opened {
    /// The order windows were made in: of two on one vault, the first
    /// made takes a note sent to the vault (a map's order is no order).
    seq: usize,
    launch: Launch,
    ready: bool,
    pending: Vec<String>,
}

/// The answer to the page's `launch`: its vault, its first note, and the
/// notes asked for since it was made.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLaunch {
    #[serde(flatten)]
    launch: Launch,
    /// The window's label (`main` registers the global hotkey).
    label: String,
    more: Vec<String>,
}

/// The event a window's page hears when the running app is asked to open
/// a note in it.
pub const OPEN_NOTE: &str = "eznote://open-note";

/// The page's first question: what this window shows.
#[tauri::command]
pub fn launch<R: Runtime>(
    window: WebviewWindow<R>,
    windows: tauri::State<'_, Windows>,
) -> Result<PageLaunch, String> {
    let mut registry = windows
        .inner
        .lock()
        .map_err(|_| "the window registry is poisoned".to_string())?;
    if registry.verbose {
        eprintln!(
            "eznote: running app: the window {} has loaded",
            window.label()
        );
    }
    let opened = registry
        .windows
        .get_mut(window.label())
        .ok_or_else(|| format!("no launch for the window {}", window.label()))?;
    opened.ready = true;
    Ok(PageLaunch {
        launch: opened.launch.clone(),
        label: window.label().to_string(),
        more: std::mem::take(&mut opened.pending),
    })
}

/// The page has shown a note the command line sent, in the tab that held
/// it (`reused`) or a new one: logged under `--verbose` (the CLI's tests
/// read it).
#[tauri::command]
pub fn note_shown<R: Runtime>(
    window: WebviewWindow<R>,
    windows: tauri::State<'_, Windows>,
    note: String,
    reused: bool,
) {
    if windows.inner.lock().is_ok_and(|r| r.verbose) {
        let how = if reused { "in its tab" } else { "in a new tab" };
        eprintln!(
            "eznote: running app: the window {} shows {note} {how}",
            window.label()
        );
    }
}

/// The page has chosen its host (docs/agent-2026-11-13/sdk.md): logged
/// under `--verbose`, with how long the probe held the start and how long
/// the vault took to open over that host's files. The words are from
/// fixed sets, the numbers bounded: a page cannot write what it likes on
/// the app's terminal.
#[tauri::command]
pub fn host_chosen<R: Runtime>(
    window: WebviewWindow<R>,
    windows: tauri::State<'_, Windows>,
    on: String,
    why: String,
    probe_ms: f64,
    open_ms: Option<f64>,
) {
    if !windows.inner.lock().is_ok_and(|r| r.verbose) {
        return;
    }
    let on = ["icanhaz", "platform", "none"]
        .into_iter()
        .find(|known| *known == on)
        .unwrap_or("unknown");
    let why = [
        "chosen",
        "no-daemon",
        "refused",
        "lacking",
        "unavailable",
        "pinned",
    ]
    .into_iter()
    .find(|known| *known == why)
    .unwrap_or("unknown");
    let ms = |value: f64| value.clamp(0.0, 3_600_000.0).round();
    let opened = open_ms.map_or_else(String::new, |open| {
        format!(", its vault opened in {} ms", ms(open))
    });
    eprintln!(
        "eznote: running app: the window {} is on the host {on} ({why}); the probe took {} ms{opened}",
        window.label(),
        ms(probe_ms)
    );
}

/// Open `launch`: in the window that already shows its vault (same
/// read-only-ness, and not asked for a new window), else in a new one.
pub fn open<R: Runtime>(app: &AppHandle<R>, launch: Launch) -> tauri::Result<()> {
    let windows = app.state::<Windows>();
    let mut registry = windows
        .inner
        .lock()
        .expect("no code panics while holding the registry");

    let verbose = registry.verbose;
    if !launch.new_window {
        let existing = registry
            .windows
            .iter_mut()
            .filter(|(_, o)| {
                o.launch.vault == launch.vault && o.launch.read_only == launch.read_only
            })
            .min_by_key(|(_, o)| o.seq);
        if let Some((label, opened)) = existing {
            if let Some(window) = app.get_webview_window(label) {
                if let Some(note) = &launch.note {
                    if opened.ready {
                        // To this window only: `emit` goes to every
                        // target, so every window opened the note (and
                        // two on one vault both gave a new note its id).
                        window.emit_to(
                            EventTarget::webview_window(label.clone()),
                            OPEN_NOTE,
                            note,
                        )?;
                    } else {
                        opened.pending.push(note.clone());
                    }
                }
                if verbose {
                    eprintln!(
                        "eznote: running app: {} in the window {label}",
                        launch.describe()
                    );
                }
                window.show()?;
                window.unminimize()?;
                window.set_focus()?;
                return Ok(());
            }
        }
    }

    let label = if registry.windows.is_empty() && app.get_webview_window("main").is_none() {
        "main".to_string()
    } else {
        registry.next += 1;
        format!("main-{}", registry.next)
    };
    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    config.label = label.clone();
    // The window title names the vault (and says read-only): the window
    // menus and switchers show it, and the CLI's tests find windows by it.
    let name = launch
        .vault
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| launch.vault.display().to_string());
    config.title = window_title(&name, launch.read_only);
    // Linux: the title bar's mode (src/decorations.rs), chosen before the
    // window is built. A window the app decorates itself is built hidden,
    // so GTK takes its empty title bar before it is first shown.
    #[cfg(target_os = "linux")]
    let decorations = page_decorations();
    #[cfg(target_os = "linux")]
    match decorations.mode {
        crate::decorations::Mode::Client => config.visible = false,
        // No frame: the app's controls, Tauri's undecorated resizing.
        crate::decorations::Mode::Plain => config.decorations = false,
        // No frame and no controls; the edge resizing is taken off below.
        crate::decorations::Mode::Bare => config.decorations = false,
        crate::decorations::Mode::System => {}
    }
    if registry.verbose {
        eprintln!(
            "eznote: running app: {} in a new window {label}",
            launch.describe()
        );
    }
    let vault = launch.vault.clone();
    let seq = registry.next;
    registry.windows.insert(
        label.clone(),
        Opened {
            seq,
            launch,
            ready: false,
            pending: Vec::new(),
        },
    );
    // Built with the lock released: building a window runs the event loop's
    // callbacks, which may ask the registry.
    drop(registry);
    // The window's page may read and write its vault's folder (besides the
    // default vault, which the capability file names for every window). A
    // capability of its own, not `fs_scope().allow_directory`: that scope
    // matches `**` against no dot-file (`.vault/`, `.settings/`, a fence's
    // hidden stand-in), where the capability file's scopes follow the
    // plugin's `requireLiteralLeadingDot: false`.
    let dir = glob_escape(&vault.to_string_lossy());
    let made = app
        .add_capability(
            CapabilityBuilder::new(format!("vault-{label}"))
                .window(label.clone())
                .permission_scoped(
                    "fs:scope",
                    vec![
                        serde_json::json!({ "path": dir }),
                        serde_json::json!({ "path": format!("{dir}/**") }),
                    ],
                    Vec::<serde_json::Value>::new(),
                ),
        )
        .and_then(|()| {
            let builder = WebviewWindowBuilder::from_config(app, &config)?;
            // `EZNOTE_MEASURE=scroll`: the page's per-frame measure (D3).
            let builder = if crate::measure::wanted() {
                builder.initialization_script(crate::measure::script())
            } else {
                builder
            };
            // The page told its title bar's mode before it draws.
            #[cfg(target_os = "linux")]
            let builder = builder
                .initialization_script(crate::decorations::initialization_script(&decorations));
            let window = builder.build()?;
            #[cfg(target_os = "linux")]
            crate::measure::apply_webkit_settings(&window);
            #[cfg(target_os = "linux")]
            if decorations.mode == crate::decorations::Mode::Client {
                decorate_by_app(&window)?;
            }
            #[cfg(target_os = "linux")]
            if decorations.mode == crate::decorations::Mode::Bare {
                // Best effort (m100 H7): the window is made and registered;
                // failing `open` here would forget a live window.
                if let Err(e) = leave_resizing_to_the_compositor(&window, verbose) {
                    eprintln!("eznote: the window keeps Tauri's edge resizing: {e}");
                }
            }
            Ok(window)
        });
    if let Err(e) = made {
        // No window: its launch must not be found by the next one.
        forget(app, &label);
        return Err(e);
    }
    Ok(())
}

/// The window's title (what a task switcher shows; no mode draws it in
/// the window): the vault's name and nothing else, read-only said.
fn window_title(vault: &str, read_only: bool) -> String {
    format!("{vault}{}", if read_only { " (read-only)" } else { "" })
}

/// The decorations the page is told of: the app's mode (chosen at its first
/// launch: `decorations::chosen`) and the controls GTK's layout gives it.
#[cfg(target_os = "linux")]
fn page_decorations() -> crate::decorations::PageDecorations {
    use crate::decorations::{chosen, current_layout, PageDecorations};
    let choice = chosen(None);
    let layout = current_layout(choice.mode);
    // Said once, at the first window (host review H5: a shot labelled
    // GNOME's layout showed GTK's own default; m9 E1: the lone close under
    // Hyprland): the mode, why, and the controls drawn.
    static SAID: std::sync::Once = std::sync::Once::new();
    SAID.call_once(|| {
        eprintln!(
            "eznote: window decorations: {:?} ({}), controls at the start {:?}, at the end {:?}",
            choice.mode, choice.why, layout.start, layout.end
        )
    });
    PageDecorations {
        mode: choice.mode,
        layout,
    }
}

/// A `bare` window: Tauri's undecorated resizing taken off its web view
/// (`decorations::detach_edge_resizing` says why and how). On the main
/// thread, where the web view lives; a shape not found is said and left.
#[cfg(target_os = "linux")]
fn leave_resizing_to_the_compositor<R: Runtime>(
    window: &WebviewWindow<R>,
    verbose: bool,
) -> tauri::Result<()> {
    window.with_webview(move |webview| {
        match crate::decorations::detach_edge_resizing(&webview.inner()) {
            Ok(detached) if verbose => {
                for (signal, ids, taken) in detached {
                    eprintln!("eznote: {signal}: handlers {ids:?}, Tauri's edge resizing ({taken}) taken off");
                }
            }
            Ok(_) => {}
            Err(why) => eprintln!("eznote: the window keeps Tauri's edge resizing: {why}"),
        }
    })
}

/// A window the app decorates (the `client` mode), built hidden: GTK given
/// an empty title bar (it draws the frame, no title or buttons), then shown.
/// Too late for that (the window realized already): no decorations at all,
/// said on standard error, as the `plain` mode (no shadow; Tauri's
/// undecorated resizing by the edges, which it attaches to every web view
/// and which acts only while the window is undecorated).
#[cfg(target_os = "linux")]
fn decorate_by_app<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let gtk_window = window.gtk_window()?;
    if !crate::decorations::hide_titlebar(&gtk_window) {
        eprintln!("eznote: the window was drawn before its title bar could be hidden: undecorated instead");
        window.set_decorations(false)?;
    }
    window.show()
}

/// A folder's path as a glob pattern that matches only it: the scope's
/// paths are patterns, and a folder may be named `[draft]`.
/// (TODO: a vault path starting with `$` would be read as a variable,
/// `$HOME/…`, by the scope's parser; not escaped.)
fn glob_escape(path: &str) -> String {
    path.chars()
        .map(|c| match c {
            '*' | '?' | '[' | ']' => format!("[{c}]"),
            c => c.to_string(),
        })
        .collect()
}

/// Log the first launch's `--verbose` into the registry.
pub fn set_verbose<R: Runtime>(app: &AppHandle<R>, verbose: bool) {
    if let Ok(mut registry) = app.state::<Windows>().inner.lock() {
        registry.verbose = verbose;
    }
}

/// A window is gone: forget it (its vault opens a new one next time).
pub fn forget<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Ok(mut registry) = app.state::<Windows>().inner.lock() {
        registry.windows.remove(label);
    }
}

/// A second `eznote …` while this one runs: the single-instance plugin
/// hands over its arguments and directory. That process has already
/// resolved them (and said what was wrong, if anything, on its own
/// terminal), so a refusal here is only logged.
pub fn second_launch<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    let args = match cli::Args::parse_from_argv(&argv) {
        Ok(args) => args,
        Err(e) => {
            eprintln!("eznote: running app: ignoring a launch with bad arguments: {e}");
            return;
        }
    };
    let home = dirs::home_dir();
    let default_vault = cli::default_vault();
    let ctx = cli::Context {
        cwd: std::path::Path::new(&cwd),
        default_vault: &default_vault,
        home: home.as_deref(),
    };
    // The mode is the app's, chosen when it started (its windows share
    // GTK's settings, and its first window may be hidden, not closed).
    #[cfg(target_os = "linux")]
    if let Some(wanted) = args.decorations {
        let mode = crate::decorations::chosen(None).mode;
        if wanted != mode {
            eprintln!(
                "eznote: running app: --decorations {} ignored: the running app keeps {} (quit it to change)",
                wanted.name(),
                mode.name()
            );
        }
    }
    match cli::resolve(&args, &ctx) {
        Ok(launch) => {
            if let Err(e) = open(app, launch) {
                eprintln!("eznote: running app: cannot open the window: {e}");
            }
        }
        Err(refusal) => eprintln!("eznote: running app: {refusal}"),
    }
}

#[cfg(test)]
mod tests {
    use super::window_title;

    #[test]
    fn names_the_vault_alone() {
        // The vault's name and nothing else (host review H4): no
        // "eznote — " before it, no special case for a folder `eznote`.
        assert_eq!(window_title("eznote", false), "eznote");
        assert_eq!(window_title("notes", false), "notes");
        assert_eq!(window_title("notes", true), "notes (read-only)");
    }
}
