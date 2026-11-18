// SPDX-License-Identifier: AGPL-3.0-only
//! `witm host storage get|set|delete|keys --plugin <subject>` and `witm host
//! plugins`: what this witmproxy serves to other programs through its
//! icanhaz daemon (`witmproxy:host`, `wit/host`), called as a program of
//! its own would call it.
//!
//! Each command asks the daemon for a `provided` grant of the one function
//! (pinned to the plugin for storage, under `--allow`), so the daemon's
//! consent decides as for any program; calls through the daemon; and gives
//! the grant back. This used to be `icanhaz witmproxy …`: it moved here
//! because icanhaz does not know witmproxy (mission 8, host review of B,
//! 8), and witmproxy's own WIT is this crate's.
//!
//! Which daemon: the one this instance uses, found as `witm icanhaz` finds
//! it ([`crate::plugins::icanhaz::daemon_for_command`]), or `--daemon`.

use anyhow::{Context as _, Result, bail};
use conf::{Conf, Subcommands};
use std::io::Write;

use super::GlobalArgs;
use crate::config::PluginScopedConfig;

/// Pure dispatcher: `witm host --help` lists only the subcommands.
#[derive(Conf)]
#[conf(serde)]
pub struct HostArgs {
    #[arg(subcommands)]
    pub command: HostCommands,
}

#[derive(Subcommands)]
#[conf(serde)]
pub enum HostCommands {
    /// One installed plugin's storage (`witmproxy:host/plugin-storage`)
    Storage(HostStorageArgs),
    /// The installed plugins, one JSON line each (`witmproxy:host/plugins`)
    #[conf(serde(rename = "config"))]
    Plugins(HostTarget),
}

#[derive(Conf)]
#[conf(serde)]
pub struct HostStorageArgs {
    #[arg(subcommands)]
    pub command: StorageCommands,
}

#[derive(Subcommands)]
#[conf(serde)]
pub enum StorageCommands {
    /// Print the value at `key` (its bytes as stored); none is an error
    #[conf(serde(rename = "config"))]
    Get(StorageKeyArgs),
    /// Write `value` at `key`
    #[conf(serde(rename = "config"))]
    Set(StorageSetArgs),
    /// Remove `key`; prints whether it was there
    #[conf(serde(rename = "config"))]
    Delete(StorageKeyArgs),
    /// Print every key under `prefix`, one JSON string a line (a key may
    /// hold newlines or escapes)
    #[conf(serde(rename = "config"))]
    Keys(StorageKeysArgs),
}

/// Where the daemon is, and the clause to ask for.
#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct HostTarget {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    /// The `allow` clause to ask for on the grant, e.g.
    /// `call.args.key.startsWith("seen/")`
    #[arg(long, serde(skip))]
    pub allow: Option<String>,
    /// The daemon's address (`unix:<socket>`, `ws://…`); by default the
    /// one this instance uses
    #[arg(long, serde(skip))]
    pub daemon: Option<String>,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct StorageKeyArgs {
    #[conf(flatten, serde(flatten))]
    pub target: HostTarget,
    /// The plugin, as its subject `<namespace>/<name>@<publisher>` (`witm
    /// host plugins` lists them): the grant's pin
    #[arg(long, serde(skip))]
    pub plugin: String,
    #[arg(pos, serde(skip))]
    pub key: String,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct StorageSetArgs {
    #[conf(flatten, serde(flatten))]
    pub target: HostTarget,
    #[arg(long, serde(skip))]
    pub plugin: String,
    #[arg(pos, serde(skip))]
    pub key: String,
    #[arg(pos, serde(skip))]
    pub value: String,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct StorageKeysArgs {
    #[conf(flatten, serde(flatten))]
    pub target: HostTarget,
    #[arg(long, serde(skip))]
    pub plugin: String,
    #[arg(pos, serde(skip))]
    pub prefix: Option<String>,
}

impl HostCommands {
    /// The daemon and clause flags of whichever leaf was invoked.
    pub(crate) fn target(&self) -> &HostTarget {
        match self {
            HostCommands::Plugins(t) => t,
            HostCommands::Storage(s) => match &s.command {
                StorageCommands::Get(a) | StorageCommands::Delete(a) => &a.target,
                StorageCommands::Set(a) => &a.target,
                StorageCommands::Keys(a) => &a.target,
            },
        }
    }
}

/// One call, as the command line names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Call {
    Get {
        plugin: String,
        key: String,
    },
    Set {
        plugin: String,
        key: String,
        value: String,
    },
    Delete {
        plugin: String,
        key: String,
    },
    Keys {
        plugin: String,
        prefix: String,
    },
    Plugins,
}

impl From<&HostCommands> for Call {
    fn from(command: &HostCommands) -> Self {
        match command {
            HostCommands::Plugins(_) => Call::Plugins,
            HostCommands::Storage(s) => match &s.command {
                StorageCommands::Get(a) => Call::Get {
                    plugin: a.plugin.clone(),
                    key: a.key.clone(),
                },
                StorageCommands::Set(a) => Call::Set {
                    plugin: a.plugin.clone(),
                    key: a.key.clone(),
                    value: a.value.clone(),
                },
                StorageCommands::Delete(a) => Call::Delete {
                    plugin: a.plugin.clone(),
                    key: a.key.clone(),
                },
                StorageCommands::Keys(a) => Call::Keys {
                    plugin: a.plugin.clone(),
                    prefix: a.prefix.clone().unwrap_or_default(),
                },
            },
        }
    }
}

/// Run `witm host …`: find the daemon, call, print.
pub(crate) async fn run(command: &HostCommands) -> Result<()> {
    let target = command.target();
    let instance = target.globals.instance();
    let url = match &target.daemon {
        Some(url) => url.clone(),
        None => {
            let config = target
                .config
                .clone()
                .with_resolved_paths(&instance)
                .context("resolve the instance's paths")?;
            let daemon = crate::plugins::icanhaz::daemon_for_command(
                &config.icanhaz(),
                &instance.root(),
                &icanhaz_client::home::home(),
            )
            .await
            .context("find the icanhaz daemon this instance uses")?;
            eprintln!("witm host: the daemon at {} ({})", daemon.url, daemon.why);
            daemon.url
        }
    };
    let allow = target.allow.clone().unwrap_or_else(|| "true".to_string());
    let mut out = std::io::stdout().lock();
    call(&url, &Call::from(command), &allow, &mut out).await?;
    out.flush().context("flush the output")
}

// ==============================================================================
// The call: a grant of the one function, the call through the daemon, the
// grant given back
// ==============================================================================

mod stubs {
    wit_bindgen_wrpc::generate!({ world: "caller", path: "wit/host" });
}

const STORAGE: &str = "witmproxy:host/plugin-storage@0.1.0";
const PLUGINS: &str = "witmproxy:host/plugins@0.1.0";

/// How long one forwarded call may take here: past the daemon's own
/// deadline (10 s), so its failure is what a stalled witmproxy produces.
const FORWARDED_CALL: std::time::Duration = std::time::Duration::from_secs(15);
/// How long consent may take: past the broker's own two minutes for a
/// human at the approval surface.
const CONSENT_CALL: std::time::Duration = std::time::Duration::from_secs(130);
/// How long giving a grant back may take.
const RELEASE_CALL: std::time::Duration = std::time::Duration::from_secs(10);

/// Call `call` at the daemon at `url` and write its answer to `out`.
pub(crate) async fn call(url: &str, call: &Call, allow: &str, out: &mut dyn Write) -> Result<()> {
    use stubs::witmproxy::host::{plugin_storage, plugins};
    // The narrowest grant: the one function, pinned to the plugin for
    // storage.
    let (kind, pinned, reason) = match call {
        Call::Plugins => (
            format!("{PLUGINS}.installed"),
            None,
            "witm host plugins".to_string(),
        ),
        Call::Get { plugin, .. } => storage(plugin, "get"),
        Call::Set { plugin, .. } => storage(plugin, "set"),
        Call::Delete { plugin, .. } => storage(plugin, "delete"),
        Call::Keys { plugin, .. } => storage(plugin, "keys"),
    };
    let client = icanhaz_client::MuxClient::connect_any_owner(url)
        .await
        .with_context(|| format!("reach the daemon at {url}"))?;
    let grant = provided_grant(&client, &kind, pinned, allow, &reason)
        .await
        .with_context(|| format!("obtain a grant of {kind}"))?;
    let outcome: Result<()> = async {
        match call {
            Call::Get { key, .. } => {
                match forwarded("get", plugin_storage::get(&client, (), &grant, key))
                    .await
                    .context("read the value")?
                {
                    Some(value) => out.write_all(&value).context("write the value")?,
                    None => bail!("no value at `{key}`"),
                }
            }
            Call::Set { key, value, .. } => {
                let value = bytes::Bytes::from(value.clone().into_bytes());
                forwarded("set", plugin_storage::set(&client, (), &grant, key, &value))
                    .await
                    .context("write the value")?;
            }
            Call::Delete { key, .. } => {
                let was = forwarded("delete", plugin_storage::delete(&client, (), &grant, key))
                    .await
                    .context("delete the key")?;
                writeln!(out, "{was}").context("write the answer")?;
            }
            Call::Keys { prefix, .. } => {
                let keys = forwarded("keys", plugin_storage::keys(&client, (), &grant, prefix))
                    .await
                    .context("list the keys")?;
                // A key is whatever the plugin wrote: newlines, terminal
                // escapes. One JSON string a line, so none reaches the
                // terminal raw or splits a line.
                for key in keys {
                    let line = serde_json::to_string(&key).context("encode a key")?;
                    writeln!(out, "{line}").context("write a key")?;
                }
            }
            Call::Plugins => {
                let installed = forwarded("installed", plugins::installed(&client, (), &grant))
                    .await
                    .context("list the plugins")?;
                for p in installed {
                    let line = serde_json::json!({
                        "id": p.id,
                        "publisher": p.publisher,
                        "subject": format!("{}@{}", p.id, p.publisher),
                        "version": p.version,
                        "enabled": p.enabled,
                        "capabilities": p.capabilities,
                    });
                    writeln!(out, "{line}").context("write a plugin")?;
                }
            }
        }
        Ok(())
    }
    .await;
    release(&client, &grant).await;
    outcome
}

fn storage(plugin: &str, function: &str) -> (String, Option<String>, String) {
    (
        format!("{STORAGE}.{function}"),
        Some(plugin.to_string()),
        format!("witm host storage {function}"),
    )
}

/// One call forwarded to witmproxy through the daemon, bounded by
/// [`FORWARDED_CALL`]: its answer, or why there is none. A refusal at the
/// daemon's gate and a witmproxy that is not connected look the same to a
/// caller today (the call ends with no reply); the daemon's log says which.
async fn forwarded<T>(
    function: &str,
    call: impl std::future::Future<Output = anyhow::Result<Result<T, String>>>,
) -> Result<T> {
    let reply = tokio::time::timeout(FORWARDED_CALL, call)
        .await
        .map_err(|_elapsed| anyhow::anyhow!("no answer within {FORWARDED_CALL:?}"))
        .with_context(|| format!("wait for witmproxy's `{function}`"))?;
    let answer = reply.context(
        "the daemon did not forward the call (refused at its gate, or witmproxy is not \
         connected: its log says which)",
    )?;
    answer
        .map_err(|why| anyhow::anyhow!("{why}"))
        .with_context(|| format!("witmproxy answered `{function}` with an error"))
}

/// Ask the daemon for a `provided` grant of `kind` (an interface or one of
/// its functions) at witmproxy, pinned to `pinned`, under `allow`: consent
/// at the daemon decides, showing the application, the kind and the pin.
async fn provided_grant(
    client: &icanhaz_client::MuxClient,
    kind: &str,
    pinned: Option<String>,
    allow: &str,
    reason: &str,
) -> Result<String> {
    use icanhaz_broker::broker::bindings::ezco::ezcap::types::Scope;
    use icanhaz_broker::broker::{CapabilityKind, ProvidedRequest, client as broker_client};
    let want = CapabilityKind::Provided(ProvidedRequest {
        kind: kind.to_string(),
        app: "witmproxy".to_string(),
        pinned,
        declaration: None,
    });
    let scope = Scope {
        when: "true".to_string(),
        allow: allow.to_string(),
    };
    let asked = tokio::time::timeout(
        CONSENT_CALL,
        broker_client::request_scoped(client, (), &want, &scope, reason, None),
    )
    .await
    .map_err(|_elapsed| anyhow::anyhow!("no answer within {CONSENT_CALL:?}"))
    .context("wait for the daemon's consent")?;
    match asked.context("ask the daemon for the grant")? {
        Ok(grant) => Ok(grant.token),
        // The consent of a daemon witmproxy owns, by default, approves
        // witmproxy's own plugins only and asks nobody about the rest.
        Err(icanhaz_broker::broker::bindings::icanhaz::nocap::types::Denied::NotAuthorized) => {
            bail!(
                "the daemon did not grant {kind}: it asks no human about other programs' requests \
             (witmproxy's default consent, `auto`, approves its own plugins only). Run \
             witmproxy with `--plugins-icanhaz-consent surface` so a human is asked, or reach \
             a daemon whose consent asks (the tray's)"
            )
        }
        Err(denied) => bail!(
            "the daemon did not grant {kind}: {}",
            icanhaz_broker::broker::denied_text(&denied)
        ),
    }
}

/// Give the grant back; one that is not revoked lapses on its own.
async fn release(client: &icanhaz_client::MuxClient, grant: &str) {
    match tokio::time::timeout(
        RELEASE_CALL,
        icanhaz_broker::broker::client::revoke(client, (), grant),
    )
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(e)) => tracing::warn!(error = %e, "the grant was not revoked; it lapses on its own"),
        Err(_) => {
            tracing::warn!("the daemon did not answer the revocation; the grant lapses on its own")
        }
    }
}
