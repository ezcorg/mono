// SPDX-License-Identifier: AGPL-3.0-only
// The `Conf` / `Subcommands` derives generate public interfaces over these
// types, so they must stay `pub` even though this module is private and
// nothing outside the crate can name them. `pub(crate)` fails with E0446.
#![allow(unreachable_pub)]

use super::{GlobalArgs, Services};
use crate::config::{Instance, TlsScopedConfig};
use anyhow::Result;
use conf::{Conf, Subcommands};
use std::process::Command;
#[cfg(target_os = "macos")]
use tracing::error;
use tracing::{info, warn};

#[derive(Subcommands)]
#[conf(serde)]
pub enum ProxyCommands {
    /// Enable system HTTP proxy to route through this instance's proxy
    /// address. The OS has one system-proxy setting, so only one instance
    /// can be the system proxy at a time; enabling another replaces it.
    #[conf(serde(rename = "config"))]
    Enable(ProxyDryRunArgs),
    /// Disable system HTTP proxy
    #[conf(serde(rename = "config"))]
    Disable(ProxyDryRunArgs),
    /// Show current proxy status
    #[conf(serde(rename = "config"))]
    Status(ProxyStatusArgs),
}

impl ProxyCommands {
    /// The config scope + shared flags carried by whichever leaf was invoked.
    pub(crate) fn scope(&self) -> (&TlsScopedConfig, &GlobalArgs) {
        match self {
            ProxyCommands::Enable(a) | ProxyCommands::Disable(a) => (&a.config, &a.globals),
            ProxyCommands::Status(a) => (&a.config, &a.globals),
        }
    }
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct ProxyDryRunArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: TlsScopedConfig,

    /// Show what would be done without actually doing it
    #[arg(short = 'n', long)]
    pub dry_run: bool,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct ProxyStatusArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: TlsScopedConfig,
}

/// Points the OS system-proxy setting at one instance's proxy address.
pub struct ProxyHandler {
    instance: Instance,
}

impl ProxyHandler {
    pub fn new(instance: Instance) -> Self {
        Self { instance }
    }

    pub async fn handle(&self, command: &ProxyCommands) -> Result<()> {
        match command {
            ProxyCommands::Enable(a) => self.enable_proxy(a.dry_run).await,
            ProxyCommands::Disable(a) => self.disable_proxy(a.dry_run).await,
            ProxyCommands::Status(_) => self.show_proxy_status().await,
        }
    }

    async fn enable_proxy(&self, dry_run: bool) -> Result<()> {
        let proxy_url = self.get_proxy_url().await?;

        if dry_run {
            println!("Would enable system proxy with URL: {}", proxy_url);
            return Ok(());
        }

        println!(
            "This will configure your system to proxy HTTP traffic through: {} (instance {})",
            proxy_url, self.instance
        );
        if !self.instance.is_default() {
            println!("The system has one proxy setting; this replaces whichever instance held it.");
        }
        warn!("This action requires administrator privileges and may prompt for your password.");

        info!("Enabling system proxy: {}", proxy_url);
        self.set_system_proxy(&proxy_url, true).await?;
        println!("System proxy enabled: {}", proxy_url);
        Ok(())
    }

    async fn disable_proxy(&self, dry_run: bool) -> Result<()> {
        if dry_run {
            println!("Would disable system proxy");
            return Ok(());
        }

        println!("This will disable your system HTTP proxy settings.");
        warn!("This action requires administrator privileges and may prompt for your password.");

        info!("Disabling system proxy");
        self.set_system_proxy("", false).await?;
        println!("System proxy disabled");
        Ok(())
    }

    /// Internal method for enabling proxy without warning messages (used by --auto mode)
    pub async fn enable_proxy_internal(&self, dry_run: bool) -> Result<()> {
        let proxy_url = self.get_proxy_url().await?;

        if dry_run {
            info!("Would enable system proxy with URL: {}", proxy_url);
            return Ok(());
        }

        info!("Enabling system proxy: {}", proxy_url);
        self.set_system_proxy(&proxy_url, true).await?;
        info!("System proxy enabled: {}", proxy_url);
        Ok(())
    }

    /// Internal method for disabling proxy without warning messages (used by --auto mode)
    pub async fn disable_proxy_internal(&self, dry_run: bool) -> Result<()> {
        if dry_run {
            info!("Would disable system proxy");
            return Ok(());
        }

        info!("Disabling system proxy");
        self.set_system_proxy("", false).await?;
        info!("System proxy disabled");
        Ok(())
    }

    async fn show_proxy_status(&self) -> Result<()> {
        match self.get_current_system_proxy().await {
            Ok(Some(proxy)) => {
                println!("System proxy is enabled: {}", proxy);
                // Check if it matches our proxy
                if let Ok(our_proxy) = self.get_proxy_url().await {
                    if proxy.contains(&our_proxy) {
                        println!("✓ Currently using witmproxy (instance {})", self.instance);
                    } else {
                        println!(
                            "⚠ Using a different proxy (not witmproxy instance {})",
                            self.instance
                        );
                    }
                }
            }
            Ok(None) => println!("System proxy is disabled"),
            Err(e) => {
                warn!("Could not determine proxy status: {}", e);
                println!("Proxy status unknown");
            }
        }
        Ok(())
    }

    async fn get_proxy_url(&self) -> Result<String> {
        let services_path = self.instance.services_file();

        if !services_path.exists() {
            anyhow::bail!(
                "Services file not found at {:?}. Is witmproxy instance {} running?",
                services_path,
                self.instance
            );
        }

        let services_content = std::fs::read_to_string(&services_path)?;
        let services: Services = serde_json::from_str(&services_content)?;
        if services.proxy.starts_with("unix:") {
            anyhow::bail!(
                "instance {} listens on a Unix socket ({}), which a system proxy setting cannot name",
                self.instance,
                services.proxy
            );
        }

        // Format as HTTP proxy URL
        let proxy_url = if services.proxy.starts_with("http://") {
            services.proxy
        } else {
            format!("http://{}", services.proxy)
        };

        Ok(proxy_url)
    }

    async fn set_system_proxy(&self, proxy_url: &str, enable: bool) -> Result<()> {
        #[cfg(target_os = "macos")]
        {
            self.set_macos_proxy(proxy_url, enable).await
        }
        #[cfg(target_os = "linux")]
        {
            self.set_linux_proxy(proxy_url, enable).await
        }
        #[cfg(target_os = "windows")]
        {
            self.set_windows_proxy(proxy_url, enable).await
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            anyhow::bail!("Proxy configuration not supported on this platform")
        }
    }

    async fn get_current_system_proxy(&self) -> Result<Option<String>> {
        #[cfg(target_os = "macos")]
        {
            self.get_macos_proxy().await
        }
        #[cfg(target_os = "linux")]
        {
            self.get_linux_proxy().await
        }
        #[cfg(target_os = "windows")]
        {
            self.get_windows_proxy().await
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            anyhow::bail!("Proxy status check not supported on this platform")
        }
    }

    #[cfg(target_os = "macos")]
    async fn set_macos_proxy(&self, proxy_url: &str, enable: bool) -> Result<()> {
        // Get network services
        let output = Command::new("networksetup")
            .args(["-listallnetworkservices"])
            .output()?;

        if !output.status.success() {
            anyhow::bail!("Failed to list network services");
        }

        let services_output = String::from_utf8(output.stdout)?;
        let services: Vec<&str> = services_output
            .lines()
            .skip(1) // Skip header line
            .filter(|line| !line.starts_with('*')) // Skip disabled services
            .collect();

        if services.is_empty() {
            anyhow::bail!("No active network services found");
        }

        for service in services {
            info!("Configuring proxy for network service: {}", service);

            if enable {
                // Parse proxy URL to get host and port

                use anyhow::anyhow;
                let url_without_protocol = proxy_url.strip_prefix("http://").unwrap_or(proxy_url);
                let parts: Vec<&str> = url_without_protocol.split(':').collect();
                // `split` always yields at least one element; use `first` so the
                // compiler checks that rather than an index relying on it.
                let host = *parts.first().ok_or_else(|| anyhow!("Empty proxy URL"))?;
                let port = parts
                    .get(1)
                    .ok_or_else(|| anyhow!("Missing port in proxy URL"))?
                    .to_string();

                // Enable HTTP proxy
                let status = Command::new("sudo")
                    .args(["networksetup", "-setwebproxy", service, host, &port])
                    .status()?;

                if !status.success() {
                    error!("Failed to set HTTP proxy for {}", service);
                    continue;
                }

                // Enable HTTPS proxy
                let status = Command::new("sudo")
                    .args(["networksetup", "-setsecurewebproxy", service, host, &port])
                    .status()?;

                if !status.success() {
                    error!("Failed to set HTTPS proxy for {}", service);
                    continue;
                }

                info!("Enabled proxy for {}", service);
            } else {
                // Disable HTTP proxy
                let status = Command::new("sudo")
                    .args(["networksetup", "-setwebproxystate", service, "off"])
                    .status()?;

                if !status.success() {
                    error!("Failed to disable HTTP proxy for {}", service);
                }

                // Disable HTTPS proxy
                let status = Command::new("sudo")
                    .args(["networksetup", "-setsecurewebproxystate", service, "off"])
                    .status()?;

                if !status.success() {
                    error!("Failed to disable HTTPS proxy for {}", service);
                }

                info!("Disabled proxy for {}", service);
            }
        }

        Ok(())
    }

    #[cfg(target_os = "macos")]
    async fn get_macos_proxy(&self) -> Result<Option<String>> {
        let output = Command::new("networksetup")
            .args(["-getwebproxy", "Wi-Fi"]) // Try Wi-Fi first
            .output()?;

        if !output.status.success() {
            return Ok(None);
        }

        let proxy_output = String::from_utf8(output.stdout)?;

        // Parse networksetup output
        let mut enabled = false;
        let mut server = String::new();
        let mut port = String::new();

        for line in proxy_output.lines() {
            if line.starts_with("Enabled: Yes") {
                enabled = true;
            } else if line.starts_with("Server: ") {
                server = line.strip_prefix("Server: ").unwrap_or("").to_string();
            } else if line.starts_with("Port: ") {
                port = line.strip_prefix("Port: ").unwrap_or("").to_string();
            }
        }

        if enabled && !server.is_empty() {
            Ok(Some(format!("http://{}:{}", server, port)))
        } else {
            Ok(None)
        }
    }

    #[cfg(target_os = "linux")]
    async fn set_linux_proxy(&self, proxy_url: &str, enable: bool) -> Result<()> {
        if enable {
            let host = proxy_url
                .split("://")
                .last()
                .unwrap_or(proxy_url)
                .split(':')
                .next()
                .unwrap_or("");
            let port = proxy_url.split(':').next_back().unwrap_or("8080");

            let _ = Self::gsettings_cmd()
                .args(["set", "org.gnome.system.proxy.http", "host", host])
                .status();

            let _ = Self::gsettings_cmd()
                .args(["set", "org.gnome.system.proxy.http", "port", port])
                .status();

            let _ = Self::gsettings_cmd()
                .args(["set", "org.gnome.system.proxy.https", "host", host])
                .status();

            let _ = Self::gsettings_cmd()
                .args(["set", "org.gnome.system.proxy.https", "port", port])
                .status();

            let _ = Self::gsettings_cmd()
                .args(["set", "org.gnome.system.proxy", "mode", "manual"])
                .status();

            println!("Note: You may also need to set these environment variables:");
            println!("export http_proxy={}", proxy_url);
            println!("export https_proxy={}", proxy_url);
            println!("export HTTP_PROXY={}", proxy_url);
            println!("export HTTPS_PROXY={}", proxy_url);
        } else {
            let _ = Self::gsettings_cmd()
                .args(["set", "org.gnome.system.proxy", "mode", "none"])
                .status();

            println!("Note: You may also need to unset these environment variables:");
            println!("unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY");
        }

        Ok(())
    }

    /// Returns a configured `Command` for running gsettings.
    /// When running as root (e.g. via sudo), uses `sudo -u <user>` and
    /// passes through the D-Bus session address so gsettings can reach
    /// the user's dconf database.
    #[cfg(target_os = "linux")]
    fn gsettings_cmd() -> Command {
        if let Ok(sudo_user) = std::env::var("SUDO_USER") {
            let mut cmd = Command::new("sudo");
            cmd.arg("-u").arg(&sudo_user);

            // Forward DBUS_SESSION_BUS_ADDRESS so gsettings can connect.
            // Try the env var first (preserved by some sudo configs),
            // then fall back to the well-known user socket path.
            if let Ok(addr) = std::env::var("DBUS_SESSION_BUS_ADDRESS") {
                cmd.arg(format!("DBUS_SESSION_BUS_ADDRESS={}", addr));
            } else if let Ok(uid) = std::env::var("SUDO_UID") {
                cmd.arg(format!(
                    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/{}/bus",
                    uid
                ));
            }

            cmd.arg("gsettings");
            cmd
        } else {
            Command::new("gsettings")
        }
    }

    #[cfg(target_os = "linux")]
    async fn get_linux_proxy(&self) -> Result<Option<String>> {
        let output = Self::gsettings_cmd()
            .args(["get", "org.gnome.system.proxy", "mode"])
            .output();

        if let Ok(output) = output {
            let mode = String::from_utf8_lossy(&output.stdout);
            if mode.trim().contains("manual") {
                let host_output = Self::gsettings_cmd()
                    .args(["get", "org.gnome.system.proxy.http", "host"])
                    .output()?;
                let port_output = Self::gsettings_cmd()
                    .args(["get", "org.gnome.system.proxy.http", "port"])
                    .output()?;

                let host = String::from_utf8_lossy(&host_output.stdout)
                    .trim()
                    .trim_matches('\'')
                    .to_string();
                let port = String::from_utf8_lossy(&port_output.stdout)
                    .trim()
                    .to_string();

                if !host.is_empty() && host != "''" {
                    return Ok(Some(format!("http://{}:{}", host, port)));
                }
            }
        }

        // Also check environment variables
        if let Ok(proxy) = std::env::var("http_proxy") {
            return Ok(Some(proxy));
        }

        Ok(None)
    }

    #[cfg(target_os = "windows")]
    async fn set_windows_proxy(&self, proxy_url: &str, enable: bool) -> Result<()> {
        if enable {
            let proxy_server = proxy_url.strip_prefix("http://").unwrap_or(proxy_url);

            // Enable proxy via registry
            let status = Command::new("reg")
                .args([
                    "add",
                    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
                    "/v",
                    "ProxyEnable",
                    "/t",
                    "REG_DWORD",
                    "/d",
                    "1",
                    "/f",
                ])
                .status()?;

            if !status.success() {
                anyhow::bail!("Failed to enable proxy in registry");
            }

            let status = Command::new("reg")
                .args([
                    "add",
                    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
                    "/v",
                    "ProxyServer",
                    "/t",
                    "REG_SZ",
                    "/d",
                    proxy_server,
                    "/f",
                ])
                .status()?;

            if !status.success() {
                anyhow::bail!("Failed to set proxy server in registry");
            }
        } else {
            let status = Command::new("reg")
                .args([
                    "add",
                    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
                    "/v",
                    "ProxyEnable",
                    "/t",
                    "REG_DWORD",
                    "/d",
                    "0",
                    "/f",
                ])
                .status()?;

            if !status.success() {
                anyhow::bail!("Failed to disable proxy in registry");
            }
        }

        Ok(())
    }

    #[cfg(target_os = "windows")]
    async fn get_windows_proxy(&self) -> Result<Option<String>> {
        let output = Command::new("reg")
            .args([
                "query",
                "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
                "/v",
                "ProxyEnable",
            ])
            .output()?;

        if output.status.success() {
            let reg_output = String::from_utf8_lossy(&output.stdout);
            if reg_output.contains("0x1") {
                // Proxy is enabled, get the server
                let server_output = Command::new("reg")
                    .args([
                        "query",
                        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
                        "/v",
                        "ProxyServer",
                    ])
                    .output()?;

                if server_output.status.success() {
                    let server_reg = String::from_utf8_lossy(&server_output.stdout);
                    // Parse the registry output to extract proxy server
                    for line in server_reg.lines() {
                        if line.contains("ProxyServer") && line.contains("REG_SZ") {
                            if let Some(server) = line.split_whitespace().last() {
                                return Ok(Some(format!("http://{}", server)));
                            }
                        }
                    }
                }
            }
        }

        Ok(None)
    }
}
