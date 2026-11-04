mod link_preview;
// The terminal's PTY is desktop-only (portable-pty has no mobile backend).
#[cfg(desktop)]
mod terminal;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Install ring as rustls's process-wide provider before anything builds
    // an HTTP client. eznote's `reqwest` takes `rustls-no-provider` (see
    // Cargo.toml), and features unify, so every `reqwest` 0.13 in the
    // process, Tauri's own included (its mobile dev-server asset proxy),
    // panics building a client when no provider is installed. An `Err`
    // means one is installed already, which is as good.
    let _ = rustls::crypto::ring::default_provider().install_default();

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init());

    // Global (system-wide) shortcut support is desktop-only. The actual hotkey
    // is registered from the frontend (src/App.tsx) so its handler can drive
    // the editor.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
        // The login shell in a PTY, for the editor's terminal blocks.
        builder = builder.plugin(terminal::init());
    }

    builder
        // The editor's link previews: a page's Open Graph tags, fetched here
        // (a webview cannot fetch other origins). Allowed by the capability
        // file's `allow-link-preview` (build.rs declares the command).
        .invoke_handler(tauri::generate_handler![link_preview::link_preview])
        // Keep the app resident: closing the window hides it instead of
        // quitting, so the global "new scratch pad" hotkey can always summon
        // it back.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
