// SPDX-License-Identifier: AGPL-3.0-only
fn main() {
    // The terminal (src/terminal.rs) is an inlined plugin, so its commands
    // get permissions of their own (`terminal:allow-open`, …, and
    // `terminal:default` for all of them) that the capability file grants.
    // Keep the list in step with the plugin's `generate_handler!`. The
    // app's own commands are declared too, so each needs a permission
    // (`allow-link-preview`) rather than being open to every window.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .plugin(
                "terminal",
                tauri_build::InlinedPlugin::new()
                    .commands(&["open", "write", "resize", "close"])
                    .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
            )
            .app_manifest(tauri_build::AppManifest::new().commands(&[
                "link_preview",
                "launch",
                "note_shown",
                "measure_report",
            ])),
    )
    .expect("the Tauri build step fails only on a broken tauri.conf.json or capability");
}
