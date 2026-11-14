// SPDX-License-Identifier: AGPL-3.0-only
use anyhow::Result;

#[tokio::main]
async fn main() -> Result<()> {
    // reqwest is built without a crypto provider of its own (see Cargo.toml),
    // so the process default must be installed before any CLI command builds
    // a client. An `Err` means one is already installed, which is as good.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cli = witmproxy::cli::Cli::parse_args();
    // Boxed: the CLI's future holds every mode's start-up, and on the stack
    // it is larger than clippy's `large_futures` bound.
    Box::pin(cli.run()).await
}
