// SPDX-License-Identifier: AGPL-3.0-only
mod cli;
mod decorations;
// eznote as an application at the user's icanhaz daemon (a Unix socket:
// desktop only, like the terminal).
// (Public for `examples/icanhaz-link.rs`, the harness that lets the SDK's
// tests drive this link from outside the app.)
#[cfg(desktop)]
pub mod icanhaz;
mod link_preview;
mod measure;
// The terminal's PTY is desktop-only (portable-pty has no mobile backend).
#[cfg(desktop)]
mod terminal;
mod windows;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Install ring as rustls's process-wide provider before anything builds
    // an HTTP client. eznote's `reqwest` takes `rustls-no-provider` (see
    // Cargo.toml), and features unify, so every `reqwest` 0.13 in the
    // process, Tauri's own included (its mobile dev-server asset proxy),
    // panics building a client when no provider is installed. An `Err`
    // means one is installed already, which is as good.
    let _ = rustls::crypto::ring::default_provider().install_default();

    // The command line (src/cli.rs), before anything else: what to open,
    // or why not (said here, on this terminal, with exit status 1; clap's
    // own errors are 2, `--help` and `--version` 0).
    let args = cli::Args::parse_from_argv(std::env::args_os()).unwrap_or_else(|e| e.exit());
    let launch = {
        let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
        let home = dirs::home_dir();
        let default_vault = cli::default_vault();
        let ctx = cli::Context {
            cwd: &cwd,
            default_vault: &default_vault,
            home: home.as_deref(),
        };
        match cli::resolve(&args, &ctx) {
            Ok(launch) => launch,
            Err(refusal) => {
                eprintln!("eznote: {refusal}");
                std::process::exit(1);
            }
        }
    };
    if args.verbose {
        for note in &launch.notes {
            eprintln!("eznote: {note}");
        }
        eprintln!("eznote: opening {}", launch.describe());
    }

    // Without a display GTK panics on start; say so instead. (A launch that
    // would only hand over needs one too: the hand-over runs in the app's
    // setup, after GTK.)
    #[cfg(target_os = "linux")]
    if std::env::var_os("DISPLAY").is_none_or(|d| d.is_empty())
        && std::env::var_os("WAYLAND_DISPLAY").is_none_or(|d| d.is_empty())
    {
        eprintln!("eznote: no display to open a window on (DISPLAY and WAYLAND_DISPLAY are unset)");
        std::process::exit(1);
    }

    // The title bar's mode, chosen now from this launch's command line and
    // environment (src/decorations.rs), before anything can ask for it: the
    // single-instance plugin serves a second launch before `setup`, and its
    // handler reads the mode, which, chosen there first, would ignore this
    // launch's `--decorations` (m100 H4).
    #[cfg(target_os = "linux")]
    decorations::chosen(args.decorations);

    let mut builder = tauri::Builder::default();

    // One eznote at a time: a second launch hands its arguments to this one
    // (src/windows.rs) and exits. Registered first, as the plugin asks, so
    // the second process stops before it makes anything. On Linux it needs
    // a D-Bus session bus; without one, every launch is its own app.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            windows::second_launch(app, argv, cwd)
        }));
    }

    builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .manage(windows::Windows::default());

    // Global (system-wide) shortcut support is desktop-only. The actual hotkey
    // is registered from the frontend (src/App.tsx) so its handler can drive
    // the editor.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
        // The login shell in a PTY, for the editor's terminal blocks.
        builder = builder.plugin(terminal::init());
        // The user's icanhaz daemon, when one is there: the editor's host
        // is chosen in the page (`src/lib/icanhaz.ts`), this carries it.
        builder = builder.plugin(icanhaz::init());
    }

    builder
        // The editor's link previews: a page's Open Graph tags, fetched here
        // (a webview cannot fetch other origins). Allowed by the capability
        // file's `allow-link-preview` (build.rs declares the command).
        .invoke_handler(tauri::generate_handler![
            link_preview::link_preview,
            windows::launch,
            windows::note_shown,
            windows::host_chosen,
            measure::measure_report
        ])
        .setup(move |app| {
            windows::set_verbose(app.handle(), args.verbose);
            // The title bar's mode, chosen once for the app, the command
            // line's first (src/decorations.rs). GTK's decoration layout
            // changed (GNOME Tweaks): every page told, for the controls it
            // draws.
            #[cfg(target_os = "linux")]
            {
                use tauri::Emitter;
                let mode = decorations::chosen(args.decorations).mode;
                let handle = app.handle().clone();
                decorations::on_layout_change(mode, move |layout| {
                    let _ = handle.emit(decorations::LAYOUT_CHANGED, layout);
                });
            }
            windows::open(app.handle(), launch)?;
            Ok(())
        })
        // Keep the app resident: closing the first window hides it instead
        // of quitting, so the global "new scratch pad" hotkey can always
        // summon it back. The windows later launches opened close.
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                let _ = window.hide();
                api.prevent_close();
            }
            tauri::WindowEvent::Destroyed => {
                windows::forget(tauri::Manager::app_handle(window), window.label())
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
