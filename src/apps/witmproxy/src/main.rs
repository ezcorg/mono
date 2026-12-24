// SPDX-License-Identifier: AGPL-3.0-only
use anyhow::Result;

#[tokio::main]
async fn main() -> Result<()> {
    // Before any CLI command builds a client: the libraries that take the
    // process's provider then use witmproxy's.
    witmproxy::crypto::install_default();
    let cli = witmproxy::cli::Cli::parse_args();
    // Boxed: the CLI's future holds every mode's start-up, and on the stack
    // it is larger than clippy's `large_futures` bound.
    Box::pin(cli.run()).await
}
