// SPDX-License-Identifier: AGPL-3.0-only
use crate::config::{AppConfig, Instance, UpdateConfig};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tracing::{debug, error, info, warn};

// ---------------------------------------------------------------------------
// 4a. Current version
// ---------------------------------------------------------------------------

pub fn current_version() -> semver::Version {
    #[allow(
        clippy::expect_used,
        reason = "our own crate version; cargo guarantees it is valid semver"
    )]
    env!("CARGO_PKG_VERSION").parse().expect("valid semver")
}

// ---------------------------------------------------------------------------
// 4b. Version cache
// ---------------------------------------------------------------------------

const CACHE_FILE_NAME: &str = "update_cache.json";
/// How long the CLI considers the cache fresh before re-checking (1 hour).
const CLI_CACHE_TTL_SECS: u64 = 3600;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VersionCache {
    pub latest_version: String,
    pub checked_at: chrono::DateTime<chrono::Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_modified: Option<String>,
}

/// The cache in `dir`, the instance's own state directory
/// ([`Instance::root`]): the host's is root's to write.
fn read_cache(dir: &Path) -> Option<VersionCache> {
    let data = std::fs::read_to_string(dir.join(CACHE_FILE_NAME)).ok()?;
    serde_json::from_str(&data).ok()
}

fn write_cache(dir: &Path, cache: &VersionCache) -> Result<()> {
    std::fs::create_dir_all(dir).context("create the state directory")?;
    let data = serde_json::to_string_pretty(cache).context("write the version cache as JSON")?;
    std::fs::write(dir.join(CACHE_FILE_NAME), data).context("write the version cache")
}

// ---------------------------------------------------------------------------
// 4c. Version check via crates.io sparse index
// ---------------------------------------------------------------------------

/// Fetch the latest non-yanked version from the crates.io sparse index.
/// Sends conditional headers when `cache` is provided so the server can
/// respond with 304 Not Modified.
async fn fetch_latest_version(
    cache: Option<&VersionCache>,
) -> Result<Option<(semver::Version, Option<String>, Option<String>)>> {
    let url = "https://index.crates.io/wi/tm/witmproxy";

    let client = reqwest::Client::builder()
        .user_agent("witmproxy/autoupdate")
        .build()?;

    let mut req = client.get(url);

    // Conditional request headers
    if let Some(c) = cache {
        if let Some(ref etag) = c.etag {
            req = req.header("If-None-Match", etag);
        }
        if let Some(ref lm) = c.last_modified {
            req = req.header("If-Modified-Since", lm);
        }
    }

    let resp = req
        .send()
        .await
        .context("failed to reach crates.io sparse index")?;

    if resp.status() == reqwest::StatusCode::NOT_MODIFIED {
        // Nothing changed — return the cached version if available
        if let Some(c) = cache {
            let ver: semver::Version = c.latest_version.parse()?;
            return Ok(Some((ver, c.etag.clone(), c.last_modified.clone())));
        }
        return Ok(None);
    }

    if !resp.status().is_success() {
        anyhow::bail!("crates.io sparse index returned status {}", resp.status());
    }

    let etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    let last_modified = resp
        .headers()
        .get("last-modified")
        .and_then(|v| v.to_str().ok())
        .map(String::from);

    let body = resp.text().await?;

    // Each line is a JSON object for a published version
    let mut max_version: Option<semver::Version> = None;
    for line in body.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        // Minimal struct for the fields we care about
        #[derive(Deserialize)]
        struct IndexEntry {
            vers: String,
            #[serde(default)]
            yanked: bool,
        }
        if let Ok(entry) = serde_json::from_str::<IndexEntry>(line) {
            if entry.yanked {
                continue;
            }
            if let Ok(ver) = entry.vers.parse::<semver::Version>()
                && max_version.as_ref().is_none_or(|m| ver > *m)
            {
                max_version = Some(ver);
            }
        }
    }

    match max_version {
        Some(v) => Ok(Some((v, etag, last_modified))),
        None => Ok(None),
    }
}

// ---------------------------------------------------------------------------
// 4d. Cached check (for CLI startup)
// ---------------------------------------------------------------------------

/// Check whether an update is available. Uses the on-disk cache when it is
/// fresh (< 1 hour) and `force` is false.
pub async fn check_for_update_cached(dir: &Path, force: bool) -> Result<Option<semver::Version>> {
    let current = current_version();
    let cache = read_cache(dir);

    // If cache is fresh and not forced, use it directly
    if !force && let Some(ref c) = cache {
        let age = chrono::Utc::now()
            .signed_duration_since(c.checked_at)
            .num_seconds();
        if age >= 0 && (age as u64) < CLI_CACHE_TTL_SECS {
            let cached_ver: semver::Version = c.latest_version.parse()?;
            if cached_ver > current {
                return Ok(Some(cached_ver));
            }
            return Ok(None);
        }
    }

    // Fetch from sparse index (may 304 when nothing changed)
    let result = fetch_latest_version(cache.as_ref()).await?;
    if let Some((latest, etag, last_modified)) = result {
        let new_cache = VersionCache {
            latest_version: latest.to_string(),
            checked_at: chrono::Utc::now(),
            etag,
            last_modified,
        };
        let _ = write_cache(dir, &new_cache);
        if latest > current {
            return Ok(Some(latest));
        }
    }

    Ok(None)
}

// ---------------------------------------------------------------------------
// 4e. GitHub release binary download
// ---------------------------------------------------------------------------

fn asset_name() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "witm-macos-arm64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "witm-macos-x64"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "witm-linux-x64"
    }
    // Fallback for unsupported platforms — callers should handle None from download
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
    )))]
    {
        "witm-unknown"
    }
}

async fn download_release_binary(version: &semver::Version) -> Result<Vec<u8>> {
    let name = asset_name();
    let url = format!(
        "https://github.com/ezcorg/mono/releases/download/witmproxy-v{}/{}",
        version, name
    );

    info!("Downloading release binary from {}", url);
    let client = reqwest::Client::builder()
        .user_agent("witmproxy-updater")
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()?;

    let resp = client
        .get(&url)
        .send()
        .await
        .context("failed to download release binary")?;

    if !resp.status().is_success() {
        anyhow::bail!(
            "GitHub release download returned status {} for {}",
            resp.status(),
            url
        );
    }

    let bytes = resp.bytes().await?.to_vec();

    if !looks_like_executable(&bytes) {
        anyhow::bail!("Downloaded binary has invalid magic bytes — not a valid executable");
    }

    Ok(bytes)
}

/// True if `bytes` begins with a plausible executable magic number for the
/// current platform (Mach-O / fat binary on macOS, ELF otherwise).
fn looks_like_executable(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    let Some(magic) = bytes.get(..4) else {
        return false;
    };
    if cfg!(target_os = "macos") {
        // Mach-O (thin, either endianness/width) or fat binary (0xCAFEBABE).
        matches!(
            magic,
            [0xFE, 0xED, 0xFA, 0xCE]
                | [0xFE, 0xED, 0xFA, 0xCF]
                | [0xCF, 0xFA, 0xED, 0xFE]
                | [0xCE, 0xFA, 0xED, 0xFE]
                | [0xCA, 0xFE, 0xBA, 0xBE]
        )
    } else {
        magic == [0x7F, b'E', b'L', b'F']
    }
}

// ---------------------------------------------------------------------------
// 4e-2. Delta patch download and apply (bidiff)
// ---------------------------------------------------------------------------

/// Try to download a delta patch and apply it to the current binary.
/// Returns Ok(Some(bytes)) with the new binary if successful, or Ok(None) if
/// no patch is available for this version transition.
async fn try_delta_update(
    current: &semver::Version,
    target: &semver::Version,
) -> Result<Option<Vec<u8>>> {
    let name = asset_name();
    let patch_name = format!("{}.bidiff-from-{}", name, current);
    let url = format!(
        "https://github.com/ezcorg/mono/releases/download/witmproxy-v{}/{}",
        target, patch_name
    );

    info!("Checking for delta patch: {}", url);
    let client = reqwest::Client::builder()
        .user_agent("witmproxy-updater")
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()?;

    let resp = client.get(&url).send().await?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        info!("No delta patch available for {} -> {}", current, target);
        return Ok(None);
    }

    if !resp.status().is_success() {
        info!("Delta patch download returned status {}", resp.status());
        return Ok(None);
    }

    let patch_bytes = resp.bytes().await?.to_vec();
    info!(
        "Downloaded delta patch ({} bytes), applying...",
        patch_bytes.len()
    );

    // Read the current binary
    let current_exe = std::env::current_exe().context("failed to get current executable path")?;
    let old_binary = std::fs::read(&current_exe).context("failed to read current binary")?;

    // Apply the patch
    let patch_cursor = std::io::Cursor::new(&patch_bytes);
    let old_cursor = std::io::Cursor::new(&old_binary);

    let mut reader =
        bipatch::Reader::new(patch_cursor, old_cursor).context("failed to parse delta patch")?;

    let mut new_binary = Vec::new();
    std::io::Read::read_to_end(&mut reader, &mut new_binary)
        .context("failed to apply delta patch")?;

    // Validate the patched binary
    if !looks_like_executable(&new_binary) {
        anyhow::bail!("Patched binary has invalid magic bytes — patch may be corrupt");
    }

    info!(
        "Delta patch applied successfully ({} -> {} bytes)",
        old_binary.len(),
        new_binary.len()
    );

    Ok(Some(new_binary))
}

// ---------------------------------------------------------------------------
// 4f. Binary replacement
// ---------------------------------------------------------------------------

fn replace_binary(new_binary: &[u8]) -> Result<()> {
    let current_exe = std::env::current_exe().context("failed to get current executable path")?;
    let current_exe = current_exe.canonicalize().unwrap_or(current_exe);

    let dir = current_exe
        .parent()
        .context("executable has no parent directory")?;
    let pid = std::process::id();
    let temp_path = dir.join(format!(".witm.update.{}", pid));
    let old_path = current_exe.with_extension("old");

    // Write new binary to temp file
    std::fs::write(&temp_path, new_binary).context("failed to write temp binary")?;

    // Set executable permissions
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temp_path, std::fs::Permissions::from_mode(0o755))?;
    }

    // Rename current → .old, temp → current
    if let Err(e) = std::fs::rename(&current_exe, &old_path) {
        if let Err(cleanup) = std::fs::remove_file(&temp_path) {
            debug!(
                "could not remove temp binary {}: {cleanup}",
                temp_path.display()
            );
        }
        return Err(e).context("failed to rename current binary to .old");
    }

    if let Err(e) = std::fs::rename(&temp_path, &current_exe) {
        // The current binary has already been moved aside, so a failed restore
        // leaves NO executable at `current_exe`. That is a broken install, and
        // the error must say so and say where the old binary is -- reporting
        // only the original failure would send the user looking in the wrong
        // place while their `witm` is missing.
        if let Err(restore) = std::fs::rename(&old_path, &current_exe) {
            error!(
                "update failed AND rollback failed: {} is missing; the previous \
                 binary is at {}. Restore it manually.",
                current_exe.display(),
                old_path.display()
            );
            return Err(e).context(format!(
                "failed to install the new binary, and rolling back also failed \
                 ({restore}). {} is missing; the previous binary is at {}",
                current_exe.display(),
                old_path.display()
            ));
        }
        return Err(e).context("failed to rename new binary into place (rolled back)");
    }

    // Clean up .old. A leftover file is harmless, so this is best effort.
    if let Err(e) = std::fs::remove_file(&old_path) {
        debug!("could not remove {}: {e}", old_path.display());
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 4g. Cargo install fallback
// ---------------------------------------------------------------------------

async fn update_via_cargo_install(version: &semver::Version) -> Result<()> {
    info!(
        "Falling back to `cargo install witmproxy@{} --force`",
        version
    );
    let status = tokio::process::Command::new("cargo")
        .args(["install", &format!("witmproxy@{}", version), "--force"])
        .status()
        .await
        .context("failed to run cargo install")?;

    if !status.success() {
        anyhow::bail!("cargo install exited with status {}", status);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 4h. UpdateHandler
// ---------------------------------------------------------------------------

pub struct UpdateHandler {
    update: UpdateConfig,
    /// The instance whose daemon the restart hint is about.
    instance: Instance,
}

impl UpdateHandler {
    pub fn new(update: UpdateConfig, instance: Instance) -> Self {
        Self { update, instance }
    }

    pub async fn handle(&self, force: bool, from_source: bool) -> Result<()> {
        let current = current_version();
        eprintln!("Current version: {}", current);
        eprintln!("Checking for updates...");

        // Always bypass cache for the explicit `witm update` command
        let result = fetch_latest_version(read_cache(&self.instance.root()).as_ref()).await?;

        let latest = match result {
            Some((v, etag, last_modified)) => {
                // Update cache
                let _ = write_cache(
                    &self.instance.root(),
                    &VersionCache {
                        latest_version: v.to_string(),
                        checked_at: chrono::Utc::now(),
                        etag,
                        last_modified,
                    },
                );
                v
            }
            None => {
                eprintln!("Could not determine latest version from crates.io.");
                return Ok(());
            }
        };

        if latest <= current && !force {
            eprintln!("Already on the latest version ({}).", current);
            return Ok(());
        }

        eprintln!("Updating witm from {} to {}...", current, latest);

        let mut updated = false;

        if !from_source && self.update.prefer_prebuilt {
            // Try delta patch first (much smaller download)
            match try_delta_update(&current, &latest).await {
                Ok(Some(binary)) => match replace_binary(&binary) {
                    Ok(()) => {
                        eprintln!("Applied delta patch successfully.");
                        updated = true;
                    }
                    Err(e) => {
                        warn!("Delta patch binary replacement failed: {:#}", e);
                    }
                },
                Ok(None) => {
                    info!("No delta patch available, falling back to full download");
                }
                Err(e) => {
                    warn!("Delta update failed: {:#}", e);
                }
            }

            // Fall back to full binary download
            if !updated {
                match download_release_binary(&latest).await {
                    Ok(binary) => match replace_binary(&binary) {
                        Ok(()) => {
                            updated = true;
                        }
                        Err(e) => {
                            warn!(
                                "Binary replacement failed: {:#}. Trying cargo install...",
                                e
                            );
                        }
                    },
                    Err(e) => {
                        warn!("Prebuilt download failed: {:#}. Trying cargo install...", e);
                    }
                }
            }
        }

        if !updated {
            update_via_cargo_install(&latest).await?;
        }

        eprintln!("Successfully updated witm to {}.", latest);

        // Hint about daemon restart
        if crate::cli::service::is_daemon_running(&self.instance.root()) {
            let flag = match self.instance.name() {
                None => self.instance.scope_flag().to_string(),
                Some(name) => format!("{} --instance {name}", self.instance.scope_flag()),
            };
            eprintln!("Note: The witmproxy daemon is running. Restart it to use the new version:");
            eprintln!("  witm service restart{flag}");
        }

        Ok(())
    }
}

// ---------------------------------------------------------------------------
// 4i. Daemon auto-update loop
// ---------------------------------------------------------------------------

/// The daemon auto-update loop takes the full [`AppConfig`] and the instance
/// it runs as: after swapping the binary it re-runs `service install` for
/// that instance, which persists the config file and rewrites the unit.
pub async fn auto_update_loop(interval_seconds: u64, config: AppConfig, instance: Instance) {
    // Wait 60s after startup to avoid startup churn
    tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;

    let interval = tokio::time::Duration::from_secs(interval_seconds);
    loop {
        info!("Auto-update: checking for new version...");
        let current = current_version();

        match fetch_latest_version(read_cache(&instance.root()).as_ref()).await {
            Ok(Some((latest, etag, last_modified))) => {
                // Update cache regardless
                let _ = write_cache(
                    &instance.root(),
                    &VersionCache {
                        latest_version: latest.to_string(),
                        checked_at: chrono::Utc::now(),
                        etag,
                        last_modified,
                    },
                );

                if latest > current {
                    info!(
                        "Auto-update: new version {} available (current: {})",
                        latest, current
                    );

                    if config.update.prefer_prebuilt {
                        let mut did_update = false;

                        // Try delta patch first
                        match try_delta_update(&current, &latest).await {
                            Ok(Some(binary)) => match replace_binary(&binary) {
                                Ok(()) => {
                                    info!(
                                        "Auto-update: delta patch applied for version {}",
                                        latest
                                    );
                                    did_update = true;
                                }
                                Err(e) => {
                                    warn!("Auto-update: delta patch replacement failed: {:#}", e);
                                }
                            },
                            Ok(None) => {}
                            Err(e) => {
                                warn!("Auto-update: delta update failed: {:#}", e);
                            }
                        }

                        // Fall back to full binary download
                        if !did_update {
                            match download_release_binary(&latest).await {
                                Ok(binary) => match replace_binary(&binary) {
                                    Ok(()) => {
                                        did_update = true;
                                    }
                                    Err(e) => {
                                        warn!("Auto-update: binary replacement failed: {:#}", e);
                                    }
                                },
                                Err(e) => {
                                    warn!("Auto-update: prebuilt download failed: {:#}", e);
                                }
                            }
                        }

                        if did_update {
                            info!(
                                "Auto-update: binary replaced with version {}. Reinstalling service and restarting...",
                                latest
                            );

                            // Reinstall and restart the service so the new binary is used.
                            // The service manager will kill this process when the service restarts.
                            let handler = crate::cli::service::ServiceHandler::new(
                                config.clone(),
                                instance.clone(),
                                false,
                                None,
                                false,
                            );
                            if let Err(e) = handler.install_service(true).await {
                                warn!("Auto-update: failed to reinstall service: {:#}", e);
                            }
                            if let Err(e) = handler.restart_service().await {
                                warn!("Auto-update: failed to restart service: {:#}", e);
                            }
                            // The restart should kill this process; if it didn't,
                            // just continue the loop.
                            return;
                        }
                    }
                    // No cargo install fallback for daemon — prebuilt only
                } else {
                    info!("Auto-update: already on latest version ({})", current);
                }
            }
            Ok(None) => {
                info!("Auto-update: could not determine latest version");
            }
            Err(e) => {
                warn!("Auto-update: version check failed: {:#}", e);
            }
        }

        tokio::time::sleep(interval).await;
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cache_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        // The instance's own directory, which need not exist yet.
        let dir = dir.path().join("state");
        assert!(read_cache(&dir).is_none());

        let cache = VersionCache {
            latest_version: "0.1.0".to_string(),
            checked_at: chrono::Utc::now(),
            etag: Some("\"abc123\"".to_string()),
            last_modified: Some("Sat, 14 Mar 2026 10:00:00 GMT".to_string()),
        };

        write_cache(&dir, &cache).expect("written");
        let loaded = read_cache(&dir).expect("read back");
        assert_eq!(loaded.latest_version, "0.1.0");
        assert_eq!(loaded.etag.as_deref(), Some("\"abc123\""));
        assert_eq!(
            loaded.last_modified.as_deref(),
            Some("Sat, 14 Mar 2026 10:00:00 GMT")
        );
    }

    #[test]
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    fn test_asset_name_macos_arm64() {
        assert_eq!(asset_name(), "witm-macos-arm64");
    }

    #[test]
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    fn test_asset_name_macos_x64() {
        assert_eq!(asset_name(), "witm-macos-x64");
    }

    #[test]
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    fn test_asset_name_linux_x64() {
        assert_eq!(asset_name(), "witm-linux-x64");
    }
}
