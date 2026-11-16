// SPDX-License-Identifier: AGPL-3.0-only
//! `witm icanhaz <args>`: the `icanhaz` command line, pointed at the daemon
//! this instance uses (W1). An operator of a `child` or `auto` instance
//! otherwise has to dig the child's socket out of the data directory to ask
//! it anything (`witm icanhaz grants list`).
//!
//! Which daemon: [`crate::plugins::icanhaz::daemon_for_command`], starting
//! nothing. Which `icanhaz`: the one beside this `witm`, else the first on
//! `PATH`. Said in one line on stderr; the exit status is the command
//! line's.
//!
//! The daemon is handed over as `ICANHAZ_DATA_DIR=<its data directory>`
//! when the socket is the one in a data directory, rather than as
//! `--daemon unix:<socket>`: `--daemon` is a flag of each `icanhaz`
//! subcommand (it would have to go after the subcommand's name, and
//! `icanhaz identity` has none), and a socket named with it is dialled as
//! "used as given", without the operator connection's check that the
//! socket's peer is this user. Any other address goes as `ICANHAZ_WS`,
//! which every subcommand's `--daemon` reads.

use anyhow::{Context as _, Result};
use std::path::PathBuf;

use crate::config::{Instance, PluginScopedConfig};

/// The `icanhaz` to run: beside this binary, else on `PATH`.
fn icanhaz_binary() -> Option<PathBuf> {
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("icanhaz")))
        .filter(|path| path.is_file());
    beside.or_else(|| {
        std::env::split_paths(&std::env::var_os("PATH")?)
            .map(|dir| dir.join("icanhaz"))
            .find(|candidate| candidate.is_file())
    })
}

/// Run `icanhaz <args>` against this instance's daemon and exit with its
/// status.
pub(crate) async fn run(
    config: &PluginScopedConfig,
    instance: &Instance,
    args: &[String],
) -> Result<()> {
    let daemon = crate::plugins::icanhaz::daemon_for_command(
        &config.icanhaz(),
        &instance.root(),
        &icanhaz_client::home::home(),
    )
    .await
    .context("find the icanhaz daemon this instance uses")?;
    let bin = icanhaz_binary().context(
        "no `icanhaz` beside witm or on PATH: install the icanhaz command line beside witm",
    )?;
    eprintln!(
        "witm icanhaz: the daemon at {} ({})",
        daemon.url, daemon.why
    );
    let mut cmd = std::process::Command::new(&bin);
    cmd.args(args);
    match &daemon.data_dir {
        Some(dir) => {
            cmd.env("ICANHAZ_DATA_DIR", dir).env_remove("ICANHAZ_WS");
        }
        None => {
            cmd.env("ICANHAZ_WS", &daemon.url);
        }
    }
    let status = cmd
        .status()
        .with_context(|| format!("run {}", bin.display()))?;
    // A signal has no code: 128 + its number would need the platform's
    // number; 1 says it failed.
    std::process::exit(status.code().unwrap_or(1));
}
