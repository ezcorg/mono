fn main() {
    // The terminal (src/terminal.rs) is an inlined plugin, so its commands
    // get permissions of their own (`terminal:allow-open`, …, and
    // `terminal:default` for all of them) that the capability file grants.
    // Keep the list in step with the plugin's `generate_handler!`.
    tauri_build::try_build(
        tauri_build::Attributes::new().plugin(
            "terminal",
            tauri_build::InlinedPlugin::new()
                .commands(&["open", "write", "resize", "close"])
                .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
        ),
    )
    .expect("the Tauri build step fails only on a broken tauri.conf.json or capability");
}
