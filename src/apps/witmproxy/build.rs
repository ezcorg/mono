// SPDX-License-Identifier: AGPL-3.0-only
// A build script's only way to fail the build is to panic; the workspace's
// production-code lints do not apply to it.
#![allow(clippy::panic)]

fn main() {
    // Capture git commit hash at compile time
    if let Ok(output) = std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        && output.status.success()
    {
        let hash = String::from_utf8_lossy(&output.stdout);
        println!("cargo:rustc-env=GIT_COMMIT_HASH={}", hash.trim());
    }

    // Capture build timestamp
    if let Ok(output) = std::process::Command::new("date")
        .args(["-u", "+%Y-%m-%dT%H:%M:%SZ"])
        .output()
        && output.status.success()
    {
        let date = String::from_utf8_lossy(&output.stdout);
        println!("cargo:rustc-env=BUILD_TIMESTAMP={}", date.trim());
    }

    ezcap_envs();
    plugin_declaration();

    // Rerun when the WIT changes (printing any `rerun-if-changed` turns off
    // cargo's default of rerunning on every change in the package), and
    // when git HEAD does.
    println!("cargo:rerun-if-changed=wit");
    // git says where its files are: a worktree keeps them elsewhere. `HEAD`
    // changes with a checkout and its log with a commit. A path that does
    // not exist would rerun this, and rebuild the crate, every time.
    for file in ["HEAD", "logs/HEAD"] {
        if let Ok(output) = std::process::Command::new("git")
            .args(["rev-parse", "--git-path", file])
            .output()
            && output.status.success()
        {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if std::path::Path::new(&path).exists() {
                println!("cargo:rerun-if-changed={path}");
            }
        }
    }
}

/// Generate the `ezco:ezcap` CEL environments for the provider resources
/// witmproxy serves from `./wit` and embed them, keyed by the capability-kind
/// tag (`logger`, `local_storage`, `clock`). A scope clause is type-checked
/// against these at registration time. `inference-client` and
/// `annotator-client` have none: icanhaz serves them and admits their calls
/// in its own inference environment.
fn ezcap_envs() {
    let wit = manifest_dir().join("wit");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap_or_default())
        .join("ezcap-envs.json");
    ezcap::build::write_envs(
        &wit,
        &out,
        &[
            ("logger", &["witmproxy:plugin/capabilities.logger"]),
            (
                "local_storage",
                &["witmproxy:plugin/capabilities.local-storage-client"],
            ),
            ("clock", &["witmproxy:plugin/capabilities.clock-client"]),
        ],
    );
}

/// What witmproxy declares at icanhaz (`applications.declare`): two binary
/// WIT packages, one per world, because the daemon keeps one current
/// declaration per world (provided.md, "Mission 8 (W2)") and a grant on one
/// is not stopped by a change of the other.
///
/// - `declared-plugin-wit.wasm`: the plugin world's capabilities (`./wit`),
///   so the daemon builds the same admission environments for the provider
///   kinds that `ezcap_envs` builds here and the tray can type-check a
///   narrowing. Its digest moves with the plugin WIT (the ABI plugin authors
///   build against). Its world keeps the name the one combined declaration
///   had before (`witmproxy:declaration/declaration`), so the first declare
///   of an upgraded proxy replaces that one in its own slot.
/// - `declared-host-wit.wasm`: the interfaces witmproxy serves to other
///   programs (`./wit/host`, `witmproxy:host`), resolved from `./wit/host`
///   alone, so its digest moves only when `host.wit` does, and another
///   program's grant on them outlives a plugin WIT bump.
///
/// Each is a package of its own, `witmproxy:declaration`, whose one world
/// imports (or exports) what is declared: an encoded package carries what
/// its world names, whole (resources with their methods), so the daemon
/// resolves it from the bytes. Keeping `witmproxy:host` out of the plugin
/// package leaves the plugin world exactly what it was. Generated here
/// rather than at start: the bytes (and so the digests) are fixed per
/// build, and a start needs no WIT on disk.
///
/// Two more, for tests only, are written beside them: the plugin world with
/// other bytes (a marker interface: what a plugin WIT bump looks like to the
/// daemon), and mission 7's one combined declaration (to test the switch
/// from it).
fn plugin_declaration() {
    let wit = manifest_dir().join("wit");
    let host = wit.join("host");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap_or_default());
    let encode = |dirs: &[&std::path::Path], text: &str, file: &str| {
        let mut resolve = wit_parser::Resolve::default();
        for dir in dirs {
            resolve
                .push_dir(dir)
                .unwrap_or_else(|e| panic!("resolving {}: {e:#}", dir.display()));
        }
        let package = resolve
            .push_str("declaration.wit", text)
            .unwrap_or_else(|e| panic!("{file}: {e:#}"));
        let bytes = wit_component::encode(&resolve, package)
            .unwrap_or_else(|e| panic!("{file}: encoding the package: {e:#}"));
        std::fs::write(out.join(file), bytes)
            .unwrap_or_else(|e| panic!("{file}: writing it in {}: {e}", out.display()));
    };
    encode(&[&wit], PLUGIN_WORLD, "declared-plugin-wit.wasm");
    encode(&[&host], HOST_WORLD, "declared-host-wit.wasm");
    encode(
        &[&wit],
        &PLUGIN_WORLD.replace(
            "world declaration",
            "interface test-marker {}\n\nworld declaration",
        ),
        "declared-plugin-wit-other.wasm",
    );
    encode(
        &[&wit, &host],
        COMBINED_FOR_TESTS,
        "declared-combined-wit.wasm",
    );
}

/// The plugin world [`plugin_declaration`] encodes. The version is the
/// plugin world's (a mismatch fails the build here).
const PLUGIN_WORLD: &str = r#"
package witmproxy:declaration@0.1.0;

world declaration {
    import witmproxy:plugin/capabilities@0.0.10;
}
"#;

/// The host world [`plugin_declaration`] encodes: `witmproxy:host`'s
/// version.
const HOST_WORLD: &str = r#"
package witmproxy:declaration@0.1.0;

world host {
    export witmproxy:host/plugin-storage@0.1.0;
    export witmproxy:host/plugins@0.1.0;
}
"#;

/// What witmproxy declared up to mission 7: both in one world. Tests only.
/// At the plugin WIT's version of this build (mission 7's was 0.0.9, which
/// no longer resolves here): it stands for the shape, not the bytes, of
/// that declaration.
const COMBINED_FOR_TESTS: &str = r#"
package witmproxy:declaration@0.1.0;

world declaration {
    import witmproxy:plugin/capabilities@0.0.10;
    export witmproxy:host/plugin-storage@0.1.0;
    export witmproxy:host/plugins@0.1.0;
}
"#;

/// This package's directory, as cargo says it when it runs this script, not
/// as it was when the script was compiled (`env!`): one target directory is
/// shared by several checkouts here, and cargo reuses a compiled build
/// script across them, so a path baked in at compile time named another
/// checkout's tree (SESSION.md, mission 8).
fn manifest_dir() -> std::path::PathBuf {
    std::path::PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR")
            .unwrap_or_else(|| panic!("cargo sets CARGO_MANIFEST_DIR for a build script")),
    )
}
