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

    // Rerun when git HEAD changes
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

/// Encode the plugin world's WIT (`./wit`, with its dependencies) as a
/// binary WIT package: what witmproxy declares at icanhaz
/// (`applications.declare`), so the daemon builds the same admission
/// environments for the provider kinds that `ezcap_envs` builds here and
/// the tray can type-check a narrowing. Generated here rather than at start:
/// the bytes (and so the declaration's digest) are fixed per build, and a
/// start needs no WIT on disk.
fn plugin_declaration() {
    let wit = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wit");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap_or_default())
        .join("plugin-wit.wasm");
    let mut resolve = wit_parser::Resolve::default();
    let (package, _) = resolve
        .push_dir(&wit)
        .unwrap_or_else(|e| panic!("plugin WIT: resolving {}: {e:#}", wit.display()));
    let bytes = wit_component::encode(&resolve, package)
        .unwrap_or_else(|e| panic!("plugin WIT: encoding the package: {e:#}"));
    std::fs::write(&out, bytes)
        .unwrap_or_else(|e| panic!("plugin WIT: writing {}: {e}", out.display()));
}
