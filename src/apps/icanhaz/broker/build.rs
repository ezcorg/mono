// SPDX-License-Identifier: AGPL-3.0-only
//! Generate the `ezco:ezcap` CEL environments for icanhaz's capability kinds
//! from `../wit` at build time and embed them as JSON (see
//! `ezcap::build::write_envs`). One environment per grant *kind* tag (`kind_tag`
//! in broker.rs): a grant is used through every interface its kind serves, so
//! `filesystem` is the union of the descriptor, watch and workspace
//! interfaces.

use std::path::PathBuf;

fn main() {
    let wit = manifest_dir().join("../wit");
    let out =
        PathBuf::from(std::env::var_os("OUT_DIR").unwrap_or_default()).join("ezcap-envs.json");
    ezcap::build::write_envs(
        &wit,
        &out,
        &[
            (
                "filesystem",
                &[
                    "wasi:filesystem/types@0.2.12.descriptor",
                    "icanhaz:nocap/filesystem",
                    "icanhaz:nocap/watch",
                    "icanhaz:nocap/workspace",
                ],
            ),
            ("process", &["icanhaz:nocap/process"]),
            ("terminal", &["icanhaz:nocap/terminal"]),
            ("inference", &["icanhaz:nocap/inference"]),
            ("configuration", &["icanhaz:nocap/configuration-editor"]),
        ],
    );
}

/// This package's directory, as cargo says it when it runs this script, not
/// as it was when the script was compiled (`env!`): one target directory is
/// shared by several checkouts here, and cargo reuses a compiled build
/// script across them, so a path baked in at compile time named another
/// checkout's tree (SESSION.md, mission 8).
fn manifest_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"))
}
