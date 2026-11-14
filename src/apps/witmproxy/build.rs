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
    println!("cargo:rerun-if-changed=../../.git/HEAD");
    println!("cargo:rerun-if-changed=../../.git/refs");
}

/// Generate the `ezco:ezcap` CEL environments for the provider resources
/// witmproxy serves from `./wit` and embed them, keyed by the capability-kind
/// tag (`logger`, `local_storage`, `clock`). A scope clause is type-checked
/// against these at registration time. `inference-client` and
/// `annotator-client` have none: icanhaz serves them and admits their calls
/// in its own inference environment.
fn ezcap_envs() {
    let wit = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wit");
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

/// What witmproxy declares at icanhaz (`applications.declare`), as one
/// binary WIT package: the plugin world's capabilities (`./wit`), so the
/// daemon builds the same admission environments for the provider kinds
/// that `ezcap_envs` builds here and the tray can type-check a narrowing,
/// and the interfaces witmproxy serves to other programs (`./wit/host`,
/// `witmproxy:host`). Generated here rather than at start: the bytes (and
/// so the declaration's digest) are fixed per build, and a start needs no
/// WIT on disk.
///
/// A declaration is one package, and these are two: the plugin world's
/// (versioned with the plugin ABI, which plugin authors build against) and
/// `witmproxy:host` (its own version, for callers). So the package encoded
/// is a third, `witmproxy:declaration`, whose one world imports the plugin
/// capabilities and exports the served interfaces; an encoded package
/// carries what its worlds name, whole (resources with their methods), so
/// the daemon resolves both from it. Keeping `witmproxy:host` out of the
/// plugin package leaves the plugin world exactly what it was.
fn plugin_declaration() {
    let wit = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wit");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap_or_default())
        .join("declared-wit.wasm");
    let mut resolve = wit_parser::Resolve::default();
    resolve
        .push_dir(&wit)
        .unwrap_or_else(|e| panic!("plugin WIT: resolving {}: {e:#}", wit.display()));
    let host = wit.join("host");
    resolve
        .push_dir(&host)
        .unwrap_or_else(|e| panic!("host WIT: resolving {}: {e:#}", host.display()));
    let package = resolve
        .push_str("declaration.wit", DECLARATION_WIT)
        .unwrap_or_else(|e| panic!("declaration WIT: {e:#}"));
    let bytes = wit_component::encode(&resolve, package)
        .unwrap_or_else(|e| panic!("declaration WIT: encoding the package: {e:#}"));
    std::fs::write(&out, bytes)
        .unwrap_or_else(|e| panic!("declaration WIT: writing {}: {e}", out.display()));
}

/// The package [`plugin_declaration`] encodes. The versions are the plugin
/// world's and `witmproxy:host`'s (a mismatch fails the build here).
const DECLARATION_WIT: &str = r#"
package witmproxy:declaration@0.1.0;

world declaration {
    import witmproxy:plugin/capabilities@0.0.9;
    export witmproxy:host/plugin-storage@0.1.0;
    export witmproxy:host/plugins@0.1.0;
}
"#;
