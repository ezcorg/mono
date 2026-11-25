// SPDX-License-Identifier: AGPL-3.0-only

/// The version `Cargo.lock` locks `package` at, if it names it once.
fn locked(lock: &str, package: &str) -> Option<String> {
    let mut versions = lock.split("[[package]]").filter_map(|entry| {
        let mut lines = entry.lines().map(str::trim);
        let name = lines.find_map(|l| l.strip_prefix("name = "))?;
        if name.trim_matches('"') != package {
            return None;
        }
        let version = entry
            .lines()
            .map(str::trim)
            .find_map(|l| l.strip_prefix("version = "))?;
        Some(version.trim_matches('"').to_string())
    });
    let first = versions.next()?;
    versions.next().is_none().then_some(first)
}

fn main() {
    // The versions of the crates whose web-view handlers `bare` takes off
    // (src/decorations.rs, `detach_edge_resizing`), as this build locks
    // them: the shape it looks for was read from given versions, and a
    // build of others leaves the handlers alone (m100 H6).
    let lock = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../Cargo.lock");
    println!("cargo:rerun-if-changed={}", lock.display());
    let text = std::fs::read_to_string(&lock).unwrap_or_default();
    for (package, variable) in [
        ("tauri-runtime-wry", "EZNOTE_LOCKED_TAURI_RUNTIME_WRY"),
        ("wry", "EZNOTE_LOCKED_WRY"),
    ] {
        let version = locked(&text, package).unwrap_or_else(|| "unknown".to_string());
        println!("cargo:rustc-env={variable}={version}");
    }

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
                    .commands(&["open", "write", "resize", "close", "cwd", "secure"])
                    .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
            )
            // The icanhaz link (src/icanhaz.rs), the same way.
            .plugin(
                "icanhaz",
                tauri_build::InlinedPlugin::new()
                    .commands(&[
                        "probe",
                        "connect",
                        "grant",
                        "release",
                        "within_root",
                        "open",
                        "write",
                        "end",
                        "close",
                    ])
                    .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
            )
            .app_manifest(tauri_build::AppManifest::new().commands(&[
                "link_preview",
                "launch",
                "note_shown",
                "host_chosen",
                "measure_report",
            ])),
    )
    .expect("the Tauri build step fails only on a broken tauri.conf.json or capability");
}
