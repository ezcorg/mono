// SPDX-License-Identifier: AGPL-3.0-only
use anyhow::Result;

#[tokio::main]
async fn main() -> Result<()> {
    // reqwest is built without a crypto provider of its own (see Cargo.toml),
    // so the process default must be installed before any CLI command builds
    // a client. An `Err` means one is already installed, which is as good.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cli = witmproxy::cli::Cli::parse_args();
    cli.run().await
}
