// SPDX-License-Identifier: AGPL-3.0-only
//! A stand-in for a page asking the daemon for a terminal, so that a prompt
//! is raised wherever this daemon's prompts are decided (the tray).
//!
//!     cargo run -p icanhaz-host --example page_prompt -- <ws url> <origin> [--key]
//!
//! With `--key` the request proves a pairing key, made here for the daemon
//! that answers, as the web client does; without, it presents nothing, as
//! an older web client would. It waits for the decision and prints it.
//!
//! What the capture script for the prompt's "remember" box runs
//! (`docs/agent-2026-11-13/shots-11/E-remember.sh`): the box is on offer
//! only for a request that proved a key.

use anyhow::Context as _;
use icanhaz_host::broker::{client as broker, pairing_proof, CapabilityKind, TerminalRequest};
use icanhaz_host::ws_client::MuxClient;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (Some(url), Some(origin)) = (args.first(), args.get(1)) else {
        anyhow::bail!("usage: page_prompt <ws url> <origin> [--key]");
    };
    let page = MuxClient::as_page(url, origin).context("read the daemon's address")?;
    let pairing = if args.iter().any(|arg| arg == "--key") {
        let identity: ezcap::PublicKey = broker::identity(&page, ())
            .await
            .context("ask the daemon who it is")?
            .parse()
            .context("read the daemon's identity")?;
        let key = ezcap::Keypair::generate().context("make a pairing key")?;
        Some(pairing_proof(
            &key,
            &identity,
            origin,
            std::time::SystemTime::now(),
            *uuid::Uuid::new_v4().as_bytes(),
        ))
    } else {
        None
    };
    let want = CapabilityKind::Terminal(TerminalRequest {
        shell: None,
        jailed: true,
    });
    let reply = broker::request(
        &page,
        (),
        &want,
        "open a terminal beside the note",
        pairing.as_deref(),
    )
    .await
    .context("ask for the grant")?;
    match reply {
        Ok(grant) => println!("approved (pairing: {:?})", grant.pairing),
        Err(denied) => println!("denied: {denied:?}"),
    }
    Ok(())
}
