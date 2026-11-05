// SPDX-License-Identifier: AGPL-3.0-only
use super::{CertError, CertResult, Certificate, CertificateCache};
use anyhow::{Result, anyhow};
use rcgen::{CertificateParams, DistinguishedName, DnType, Issuer, KeyPair, SanType};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use std::io;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use tokio::fs;
use tracing::{debug, error, info, warn};

#[derive(Clone)]
pub struct CertificateAuthority {
    root_cert_pem: Arc<String>,
    root_cert_der: Arc<Vec<u8>>,
    root_issuer: Arc<Issuer<'static, KeyPair>>,
    cert_cache: Arc<CertificateCache>,
    cert_dir: PathBuf,
}

impl std::fmt::Debug for CertificateAuthority {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CertificateAuthority")
            .field("cert_dir", &self.cert_dir)
            .field("cert_cache", &"<CertificateCache>")
            .finish()
    }
}

pub fn get_root_cert_path(cert_dir: &Path) -> PathBuf {
    cert_dir.join("ca.crt")
}

pub fn get_root_key_path(cert_dir: &Path) -> PathBuf {
    cert_dir.join("ca.key")
}

impl CertificateAuthority {
    pub async fn new<P: AsRef<Path>>(cert_dir: P) -> Result<Self> {
        let cert_dir = cert_dir.as_ref().to_path_buf();

        // Create certificate directory if it doesn't exist
        fs::create_dir_all(&cert_dir).await?;

        let root_cert_path = get_root_cert_path(&cert_dir);
        let root_key_path = get_root_key_path(&cert_dir);
        let (root_cert_pem, root_cert_der, root_issuer) =
            if root_cert_path.exists() && root_key_path.exists() {
                info!("Loading existing root certificate");
                Self::load_root_certificate(&root_cert_path, &root_key_path).await?
            } else {
                info!("Generating new root certificate");
                let (cert, key, params) = Self::generate_root_certificate().await?;
                Self::save_root_certificate(&cert, &key, &root_cert_path, &root_key_path).await?;
                let pem = cert.pem();
                let der = cert.der().to_vec();
                let issuer = Issuer::new(params, key);
                (pem, der, issuer)
            };

        let cert_cache = Arc::new(CertificateCache::new(1000));

        Ok(Self {
            root_cert_pem: Arc::new(root_cert_pem),
            root_cert_der: Arc::new(root_cert_der),
            root_issuer: Arc::new(root_issuer),
            cert_cache,
            cert_dir,
        })
    }

    async fn generate_root_certificate()
    -> CertResult<(rcgen::Certificate, KeyPair, CertificateParams)> {
        let mut params = CertificateParams::default();

        let mut distinguished_name = DistinguishedName::new();
        distinguished_name.push(DnType::CommonName, "witmproxy Root CA");
        distinguished_name.push(DnType::OrganizationName, "witmproxy");
        distinguished_name.push(DnType::CountryName, "US");

        params.distinguished_name = distinguished_name;
        params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        params.key_usages = vec![
            rcgen::KeyUsagePurpose::KeyCertSign,
            rcgen::KeyUsagePurpose::CrlSign,
        ];

        let not_before = time::OffsetDateTime::now_utc() - time::Duration::days(1);
        let not_after = not_before + time::Duration::days(365 * 10);
        params.not_before = not_before;
        params.not_after = not_after;

        let key_pair = KeyPair::generate()?;
        let cert = params.self_signed(&key_pair)?;
        Ok((cert, key_pair, params))
    }
    async fn load_root_certificate(
        cert_path: &Path,
        key_path: &Path,
    ) -> CertResult<(String, Vec<u8>, Issuer<'static, KeyPair>)> {
        let cert_pem = fs::read_to_string(cert_path).await?;
        let key_pem = fs::read_to_string(key_path).await?;

        let key_pair = KeyPair::from_pem(&key_pem)?;

        // Load the issuer from the saved certificate so its identity (serial, DN
        // encoding) exactly matches what's on disk. Previously this regenerated
        // the cert from scratch, producing a different serial each time, which
        // caused leaf cert signatures to not verify.
        let issuer = Issuer::from_ca_cert_pem(&cert_pem, key_pair)?;

        // Extract DER from the saved PEM for get_root_certificate_der()
        let cert_der = CertificateDer::from_pem_slice(cert_pem.as_bytes())
            .map_err(|e| CertError::InvalidFormat(e.to_string()))?
            .to_vec();

        Ok((cert_pem, cert_der, issuer))
    }

    async fn save_root_certificate(
        cert: &rcgen::Certificate,
        key: &KeyPair,
        cert_path: &Path,
        key_path: &Path,
    ) -> CertResult<()> {
        let cert_pem = cert.pem();
        let key_pem = key.serialize_pem();

        fs::write(cert_path, cert_pem).await?;
        fs::write(key_path, key_pem).await?;

        // The CA private key can mint certificates trusted by the user's browser,
        // so restrict it to the owner (0o600) — otherwise any other local user
        // could read it and transparently MITM the victim's HTTPS traffic.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(key_path, std::fs::Permissions::from_mode(0o600))?;
        }

        info!("Root certificate saved to {:?}", cert_path);
        Ok(())
    }

    pub async fn get_certificate_for_domain(&self, domain: &str) -> CertResult<Certificate> {
        // Check cache first
        if let Some(cert) = self.cert_cache.get(domain).await {
            debug!("Certificate cache hit for domain: {}", domain);
            return Ok(cert);
        }

        debug!("Generating new certificate for domain: {}", domain);

        // Generate new certificate
        let cert = self.generate_domain_certificate(domain).await?;

        // Cache the certificate
        self.cert_cache
            .insert(domain.to_string(), cert.clone())
            .await;

        Ok(cert)
    }
    async fn generate_domain_certificate(&self, domain: &str) -> CertResult<Certificate> {
        let mut params = CertificateParams::default();

        // Add subject alternative names
        if let Ok(ip) = domain.parse::<IpAddr>() {
            params.subject_alt_names.push(rcgen::SanType::IpAddress(ip));
        } else {
            params.subject_alt_names.push(rcgen::SanType::DnsName(
                rcgen::string::Ia5String::try_from(domain.to_string())
                    .map_err(|e| CertError::InvalidFormat(e.to_string()))?,
            ));
        }

        // If it's a wildcard domain, add the base domain too
        if let Some(base_domain) = domain.strip_prefix("*.") {
            params.subject_alt_names.push(SanType::DnsName(
                rcgen::string::Ia5String::try_from(base_domain)
                    .map_err(|e| CertError::InvalidFormat(e.to_string()))?,
            ));
        }

        let mut distinguished_name = DistinguishedName::new();
        distinguished_name.push(DnType::CommonName, domain);
        params.distinguished_name = distinguished_name;

        // Set as end-entity certificate
        params.is_ca = rcgen::IsCa::NoCa;
        params.key_usages = vec![
            rcgen::KeyUsagePurpose::DigitalSignature,
            rcgen::KeyUsagePurpose::KeyEncipherment,
        ];
        params.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ServerAuth];

        // Set validity period (1 year)
        let not_before = time::OffsetDateTime::now_utc() - time::Duration::days(1);
        let not_after = not_before + time::Duration::days(365);
        params.not_before = not_before;
        params.not_after = not_after;

        // Generate key pair and create certificate
        let key_pair = KeyPair::generate()?;

        let cert = params.signed_by(&key_pair, &self.root_issuer)?;
        let pem_cert = cert.pem();
        let cert_der = cert.der();

        let key_der = key_pair.serialize_der();
        let pem_key = key_pair.serialize_pem();

        Ok(Certificate {
            cert_der: CertificateDer::from(cert_der.to_vec()),
            key_der: PrivateKeyDer::try_from(key_der)
                .map_err(|e| CertError::InvalidFormat(e.to_string()))?,
            pem_cert,
            pem_key,
        })
    }

    pub fn get_root_certificate_pem(&self) -> CertResult<String> {
        Ok((*self.root_cert_pem).clone())
    }

    pub fn get_root_certificate_der(&self) -> CertResult<Vec<u8>> {
        Ok((*self.root_cert_der).clone())
    }

    pub async fn clear_cache(&self) {
        self.cert_cache.clear().await;
        info!("Certificate cache cleared");
    }

    pub async fn cache_stats(&self) -> (usize, usize) {
        let size = self.cert_cache.size().await;
        (size, 1000) // (current_size, max_size)
    }

    /// Install the root CA certificate to the system trust store
    pub async fn install_root_certificate(&self, yes: bool, dry_run: bool) -> Result<()> {
        let root_cert_path = get_root_cert_path(&self.cert_dir);
        let platform = detect_platform()?;
        debug!("Detected platform: {:?}", platform);

        if dry_run {
            info!(
                "DRY RUN: Would install root certificate for platform: {:?}",
                platform
            );
            info!("DRY RUN: Certificate path: {:?}", root_cert_path);
            return Ok(());
        }

        if !yes {
            info!(
                "This command will install the witmproxy root CA certificate to your system's trust store."
            );
            info!("This will allow the system to trust certificates issued by witmproxy.");
            info!("Certificate location: {:?}", root_cert_path);
            info!("Do you want to continue? [y/N]");

            let mut input = String::new();
            io::stdin().read_line(&mut input)?;
            if !input.trim().to_lowercase().starts_with('y') {
                info!("Installation cancelled.");
                return Ok(());
            }
        }

        match platform {
            Platform::MacOS => self.install_macos(&root_cert_path).await,
            Platform::Linux => self.install_linux(&root_cert_path).await,
            Platform::Windows => self.install_windows(&root_cert_path).await,
            Platform::Unknown(os) => {
                warn!(
                    "Unsupported platform: {}. Manual installation required.",
                    os
                );
                self.print_manual_instructions(&root_cert_path).await
            }
        }
    }

    /// Remove the root CA certificate from the system trust store
    pub async fn remove_root_certificate(&self, yes: bool, dry_run: bool) -> Result<()> {
        let platform = detect_platform()?;
        info!("Detected platform: {:?}", platform);

        if dry_run {
            info!(
                "DRY RUN: Would remove root certificate for platform: {:?}",
                platform
            );
            return Ok(());
        }

        if !yes {
            info!(
                "This command will remove the witmproxy root CA certificate from your system's trust store."
            );
            info!("Do you want to continue? [y/N]");

            let mut input = String::new();
            io::stdin().read_line(&mut input)?;
            if !input.trim().to_lowercase().starts_with('y') {
                info!("Removal cancelled.");
                return Ok(());
            }
        }

        match platform {
            Platform::MacOS => self.remove_macos().await,
            Platform::Linux => self.remove_linux().await,
            Platform::Windows => self.remove_windows().await,
            Platform::Unknown(os) => {
                warn!("Unsupported platform: {}. Manual removal required.", os);
                self.print_manual_removal_instructions().await
            }
        }
    }

    /// Check the status of the root CA certificate in the system trust store
    pub async fn check_root_certificate_status(&self) -> Result<()> {
        let root_cert_path = get_root_cert_path(&self.cert_dir);
        let platform = detect_platform()?;

        info!("Certificate Authority Status");
        info!("============================");
        info!("Platform: {:?}", platform);
        info!("Certificate path: {:?}", root_cert_path);
        info!("Certificate exists: {}", root_cert_path.exists());

        if root_cert_path.exists() {
            match platform {
                Platform::MacOS => self.check_macos_status().await,
                Platform::Linux => self.check_linux_status().await,
                Platform::Windows => self.check_windows_status().await,
                Platform::Unknown(os) => {
                    info!("Trust status: Unknown (unsupported platform: {})", os);
                    Ok(())
                }
            }
        } else {
            info!("Trust status: Certificate not found");
            Ok(())
        }
    }

    // Platform-specific installation methods
    async fn install_macos(&self, cert_path: &Path) -> Result<()> {
        info!("Installing root certificate on macOS via Keychain");

        info!("Installing certificate to system keychain...");
        info!("You may be prompted for your password to access the System keychain.");

        let output = Command::new("sudo")
            .args([
                "security",
                "add-trusted-cert",
                "-d",
                "-r",
                "trustRoot",
                "-k",
                "/Library/Keychains/System.keychain",
            ])
            .arg(cert_path)
            .output()?;

        if output.status.success() {
            info!("✓ Certificate successfully installed to System keychain");
        } else {
            error!(
                "Failed to install certificate: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            return Err(anyhow!("Failed to install certificate to macOS keychain"));
        }

        Ok(())
    }

    async fn install_linux(&self, cert_path: &Path) -> Result<()> {
        info!("Installing root certificate on Linux");

        // 1. System trust store
        if Path::new("/usr/local/share/ca-certificates").exists() {
            // Ubuntu/Debian approach
            info!("Installing certificate via ca-certificates...");
            info!("You may be prompted for your password (sudo access required).");

            let cert_name = "witmproxy-root-ca.crt";
            let dest_path = format!("/usr/local/share/ca-certificates/{}", cert_name);

            let output = Command::new("sudo")
                .args(["cp"])
                .arg(cert_path)
                .arg(&dest_path)
                .output()?;

            if !output.status.success() {
                return Err(anyhow!(
                    "Failed to copy certificate: {}",
                    String::from_utf8_lossy(&output.stderr)
                ));
            }

            let output = Command::new("sudo")
                .args(["update-ca-certificates"])
                .output()?;

            if output.status.success() {
                info!("✓ Certificate installed to system trust store (ca-certificates)");
            } else {
                error!(
                    "Failed to update certificates: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
                return Err(anyhow!("Failed to update ca-certificates"));
            }
        } else if Path::new("/etc/pki/ca-trust/source/anchors").exists() {
            // RHEL/CentOS/Fedora approach
            info!("Installing certificate via ca-trust...");
            info!("You may be prompted for your password (sudo access required).");

            let cert_name = "witmproxy-root-ca.crt";
            let dest_path = format!("/etc/pki/ca-trust/source/anchors/{}", cert_name);

            let output = Command::new("sudo")
                .args(["cp"])
                .arg(cert_path)
                .arg(&dest_path)
                .output()?;

            if !output.status.success() {
                return Err(anyhow!(
                    "Failed to copy certificate: {}",
                    String::from_utf8_lossy(&output.stderr)
                ));
            }

            let output = Command::new("sudo").args(["update-ca-trust"]).output()?;

            if output.status.success() {
                info!("✓ Certificate installed to system trust store (ca-trust)");
            } else {
                error!(
                    "Failed to update certificates: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
                return Err(anyhow!("Failed to update ca-trust"));
            }
        } else {
            warn!("No supported certificate installation method found");
            self.print_manual_instructions(cert_path).await?;
        }

        // 2. Browser NSS databases (Chrome, Firefox, Zen, etc.)
        // Use the world-readable system copy since the original cert_path may be
        // behind a root-only directory (e.g., /var/lib/witmproxy/ with 0o700).
        // certutil runs as the invoking user, not root.
        let nss_cert_path = [
            "/usr/local/share/ca-certificates/witmproxy-root-ca.crt",
            "/etc/pki/ca-trust/source/anchors/witmproxy-root-ca.crt",
        ]
        .iter()
        .map(Path::new)
        .find(|p| p.exists())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| cert_path.to_path_buf());

        self.install_nss_databases(&nss_cert_path);

        Ok(())
    }

    /// Install the CA certificate into browser NSS databases.
    /// Chrome/Chromium on Linux uses ~/.pki/nssdb.
    /// Firefox-based browsers (Firefox, Zen, LibreWolf, etc.) use per-profile cert9.db.
    fn install_nss_databases(&self, cert_path: &Path) {
        if !Self::has_certutil() {
            info!("Note: 'certutil' (libnss3-tools) not found — skipping browser NSS databases.");
            info!("  Install it for automatic browser trust:");
            info!("    sudo apt install libnss3-tools   # Debian/Ubuntu");
            info!("    sudo dnf install nss-tools       # Fedora/RHEL");
            info!("    sudo pacman -S nss               # Arch");
            info!("  Then re-run: witm ca install");
            return;
        }

        let nss_dbs = Self::find_nss_databases();
        if nss_dbs.is_empty() {
            debug!("No browser NSS databases found");
            return;
        }

        let cert_name = "witmproxy-ca";
        for (browser, db_path) in &nss_dbs {
            let db_arg = format!("sql:{}", db_path.display());

            // Remove existing cert with same nickname (ignore errors — may not exist)
            let _ = Self::run_certutil_as_user(&["-D", "-d", &db_arg, "-n", cert_name]);

            // Add the new cert as a trusted CA
            let cert_path_str = cert_path.to_string_lossy();
            let result = Self::run_certutil_as_user(&[
                "-A",
                "-d",
                &db_arg,
                "-t",
                "C,,",
                "-n",
                cert_name,
                "-i",
                &cert_path_str,
            ]);

            match result {
                Ok(output) if output.status.success() => {
                    info!("✓ Certificate installed for {}", browser);
                }
                Ok(output) => {
                    warn!(
                        "Failed to install certificate for {}: {}",
                        browser,
                        String::from_utf8_lossy(&output.stderr)
                    );
                }
                Err(e) => {
                    warn!("Failed to run certutil for {}: {}", browser, e);
                }
            }
        }
    }

    /// Remove the CA certificate from browser NSS databases.
    fn remove_nss_databases(&self) {
        if !Self::has_certutil() {
            return;
        }

        let cert_name = "witmproxy-ca";
        for (browser, db_path) in &Self::find_nss_databases() {
            let db_arg = format!("sql:{}", db_path.display());
            match Self::run_certutil_as_user(&["-D", "-d", &db_arg, "-n", cert_name]) {
                Ok(output) if output.status.success() => {
                    info!("✓ Certificate removed from {}", browser);
                }
                _ => {
                    // Cert may not have been installed — not an error
                }
            }
        }
    }

    /// Check NSS database trust status.
    fn check_nss_databases(&self) {
        if !Self::has_certutil() {
            info!("NSS databases: certutil not available (install libnss3-tools)");
            return;
        }

        let cert_name = "witmproxy-ca";
        let nss_dbs = Self::find_nss_databases();
        if nss_dbs.is_empty() {
            info!("NSS databases: none found");
            return;
        }

        for (browser, db_path) in &nss_dbs {
            let db_arg = format!("sql:{}", db_path.display());
            match Self::run_certutil_as_user(&["-L", "-d", &db_arg, "-n", cert_name]) {
                Ok(output) if output.status.success() => {
                    info!("NSS: ✓ Trusted by {}", browser);
                }
                _ => {
                    info!("NSS: ✗ Not trusted by {}", browser);
                }
            }
        }
    }

    /// Check if certutil (from libnss3-tools / nss-tools) is available.
    fn has_certutil() -> bool {
        Command::new("certutil")
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok()
    }

    /// Run certutil as the invoking user (not root) to avoid ownership issues
    /// with user-owned NSS databases.
    fn run_certutil_as_user(args: &[&str]) -> io::Result<std::process::Output> {
        if let Ok(user) = std::env::var("SUDO_USER") {
            Command::new("sudo")
                .args(["-u", &user, "certutil"])
                .args(args)
                .output()
        } else {
            Command::new("certutil").args(args).output()
        }
    }

    /// Find NSS certificate databases for browsers owned by the invoking user.
    /// Searches native installs, Flatpak (~/.var/app/), and Snap (~/snap/) data directories.
    fn find_nss_databases() -> Vec<(String, PathBuf)> {
        let Some(home) = Self::get_invoking_user_home() else {
            return vec![];
        };

        let mut dbs = Vec::new();

        // Chrome/Chromium shared NSS database (native)
        let chrome_nss = home.join(".pki/nssdb");
        if chrome_nss.join("cert9.db").exists() {
            dbs.push(("Chrome/Chromium".to_string(), chrome_nss));
        }

        // Firefox-family browsers — each has per-profile NSS databases.
        // profile_rel_dir is the path within the browser's data root where profiles live.
        let browser_dirs: &[(&str, &str)] = &[
            (".mozilla/firefox", "Firefox"),
            (".zen", "Zen"),
            (".librewolf", "LibreWolf"),
            (".waterfox", "Waterfox"),
            (".floorp", "Floorp"),
        ];

        // Native installs: ~/.<browser_dir>/<profile>/cert9.db
        for (rel_dir, browser_name) in browser_dirs {
            Self::collect_nss_profiles(&home.join(rel_dir), browser_name, &mut dbs);
        }

        // Flatpak installs: ~/.var/app/<app-id>/<profile_rel_dir>/<profile>/cert9.db
        let flatpak_apps: &[(&str, &str, &str)] = &[
            (
                "org.mozilla.firefox",
                ".mozilla/firefox",
                "Firefox (Flatpak)",
            ),
            ("app.zen_browser.zen", ".zen", "Zen (Flatpak)"),
            (
                "io.gitlab.librewolf-community",
                ".librewolf",
                "LibreWolf (Flatpak)",
            ),
            ("net.waterfox.waterfox", ".waterfox", "Waterfox (Flatpak)"),
            (
                "one.nickel.nickel-browser",
                ".nickel",
                "nickel-browser (Flatpak)",
            ),
        ];

        let flatpak_base = home.join(".var/app");
        for (app_id, profile_rel, browser_name) in flatpak_apps {
            let profile_dir = flatpak_base.join(app_id).join(profile_rel);
            Self::collect_nss_profiles(&profile_dir, browser_name, &mut dbs);
        }

        // Snap installs: ~/snap/<snap-name>/common/<profile_rel_dir>/<profile>/cert9.db
        let snap_apps: &[(&str, &str, &str)] = &[("firefox", ".mozilla/firefox", "Firefox (Snap)")];

        let snap_base = home.join("snap");
        for (snap_name, profile_rel, browser_name) in snap_apps {
            let profile_dir = snap_base.join(snap_name).join("common").join(profile_rel);
            Self::collect_nss_profiles(&profile_dir, browser_name, &mut dbs);
        }

        // Snap Chromium-based: ~/snap/<name>/<revision>/.pki/nssdb
        let snap_chromium_apps: &[&str] = &["chromium", "brave"];
        for snap_name in snap_chromium_apps {
            let snap_dir = snap_base.join(snap_name);
            let Ok(entries) = std::fs::read_dir(&snap_dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let nssdb = entry.path().join(".pki/nssdb");
                if nssdb.join("cert9.db").exists() {
                    dbs.push((format!("{} (Snap)", snap_name), nssdb));
                    break; // Only need one revision
                }
            }
        }

        dbs
    }

    /// Scan a directory for subdirectories containing cert9.db (Firefox-style profiles).
    fn collect_nss_profiles(dir: &Path, browser_name: &str, dbs: &mut Vec<(String, PathBuf)>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && path.join("cert9.db").exists() {
                let profile = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string();
                dbs.push((format!("{} ({})", browser_name, profile), path));
            }
        }
    }

    /// Get the home directory of the user who invoked sudo (not root).
    fn get_invoking_user_home() -> Option<PathBuf> {
        std::env::var("SUDO_USER")
            .ok()
            .and_then(|user| {
                std::fs::read_to_string("/etc/passwd")
                    .ok()
                    .and_then(|passwd| {
                        passwd
                            .lines()
                            .find(|line| line.starts_with(&format!("{}:", user)))
                            .and_then(|line| line.split(':').nth(5))
                            .map(PathBuf::from)
                    })
            })
            .or_else(dirs::home_dir)
    }

    async fn install_windows(&self, cert_path: &Path) -> Result<()> {
        info!("Installing root certificate on Windows");

        info!("Installing certificate to Windows certificate store...");
        info!("You may see a User Account Control prompt.");

        let output = Command::new("certutil")
            .args(["-addstore", "-f", "Root"])
            .arg(cert_path)
            .output()?;

        if output.status.success() {
            info!("✓ Certificate successfully installed using certutil");
        } else {
            error!(
                "Failed to install certificate: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            return Err(anyhow!("Failed to install certificate to Windows store"));
        }

        Ok(())
    }

    // Platform-specific removal methods
    async fn remove_macos(&self) -> Result<()> {
        info!("Removing root certificate from macOS Keychain");

        info!("Searching for witmproxy certificates in keychain...");

        let output = Command::new("sudo")
            .args([
                "security",
                "delete-certificate",
                "-c",
                "witmproxy Root CA",
                "/Library/Keychains/System.keychain",
            ])
            .output()?;

        if output.status.success() {
            info!("✓ Certificate successfully removed from macOS System keychain");
        } else {
            warn!(
                "⚠ Certificate may not have been installed or already removed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }

        Ok(())
    }

    async fn remove_linux(&self) -> Result<()> {
        info!("Removing root certificate from Linux");

        let mut removed = false;

        // Try Ubuntu/Debian approach
        let cert_path = "/usr/local/share/ca-certificates/witmproxy-root-ca.crt";
        if Path::new(cert_path).exists() {
            info!("Removing certificate from ca-certificates...");

            let output = Command::new("sudo").args(["rm", cert_path]).output()?;

            if output.status.success() {
                let _ = Command::new("sudo")
                    .args(["update-ca-certificates"])
                    .output()?;
                removed = true;
                info!("✓ Certificate removed from system trust store (ca-certificates)");
            }
        }

        // Try RHEL/CentOS/Fedora approach
        let cert_path = "/etc/pki/ca-trust/source/anchors/witmproxy-root-ca.crt";
        if Path::new(cert_path).exists() {
            info!("Removing certificate from ca-trust...");

            let output = Command::new("sudo").args(["rm", cert_path]).output()?;

            if output.status.success() {
                let _ = Command::new("sudo").args(["update-ca-trust"]).output()?;
                removed = true;
                info!("✓ Certificate removed from system trust store (ca-trust)");
            }
        }

        if !removed {
            info!("⚠ Certificate not found in standard locations (may already be removed)");
        }

        // Also remove from browser NSS databases
        self.remove_nss_databases();

        Ok(())
    }

    async fn remove_windows(&self) -> Result<()> {
        info!("Removing root certificate from Windows");

        let output = Command::new("certutil")
            .args(["-delstore", "Root", "witmproxy Root CA"])
            .output()?;

        if output.status.success() || output.stderr.is_empty() {
            info!("✓ Certificate removal attempted (may already be removed)");
        } else {
            warn!(
                "⚠ Certificate removal failed or certificate not found: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }

        Ok(())
    }

    // Platform-specific status checking methods
    async fn check_macos_status(&self) -> Result<()> {
        let output = Command::new("security")
            .args([
                "find-certificate",
                "-c",
                "witmproxy Root CA",
                "/Library/Keychains/System.keychain",
            ])
            .output()?;

        if output.status.success() {
            info!("Trust status: ✓ Installed in System keychain");
        } else {
            info!("Trust status: ✗ Not found in System keychain");
        }

        Ok(())
    }

    async fn check_linux_status(&self) -> Result<()> {
        let ubuntu_path = Path::new("/usr/local/share/ca-certificates/witmproxy-root-ca.crt");
        let rhel_path = Path::new("/etc/pki/ca-trust/source/anchors/witmproxy-root-ca.crt");

        if ubuntu_path.exists() {
            info!("System trust store: ✓ Installed (ca-certificates)");
        } else if rhel_path.exists() {
            info!("System trust store: ✓ Installed (ca-trust)");
        } else {
            info!("System trust store: ✗ Not found");
        }

        self.check_nss_databases();

        Ok(())
    }

    async fn check_windows_status(&self) -> Result<()> {
        let output = Command::new("certutil")
            .args(["-store", "Root", "witmproxy Root CA"])
            .output()?;

        if output.status.success() && !String::from_utf8_lossy(&output.stdout).contains("ERROR") {
            info!("Trust status: ✓ Installed in Root certificate store");
        } else {
            info!("Trust status: ✗ Not found in Root certificate store");
        }

        Ok(())
    }

    async fn print_manual_instructions(&self, cert_path: &Path) -> Result<()> {
        info!("\nManual Installation Instructions");
        info!("===============================");
        info!("Please manually install the certificate located at:");
        info!("{:?}", cert_path);
        info!("\nInstructions:");
        info!("1. Open the certificate file in your system's certificate manager");
        info!("2. Install it to the 'Trusted Root Certification Authorities' store");
        info!("3. Ensure it's marked as trusted for all purposes");
        Ok(())
    }

    async fn print_manual_removal_instructions(&self) -> Result<()> {
        info!("\nManual Removal Instructions");
        info!("==========================");
        info!("Please manually remove the 'witmproxy Root CA' certificate from:");
        info!("- Certificate Manager / Trusted Root Certification Authorities");
        info!("- Or your system's equivalent certificate trust store");
        Ok(())
    }
}

#[derive(Debug)]
enum Platform {
    MacOS,
    Linux,
    Windows,
    Unknown(String),
}

fn detect_platform() -> Result<Platform> {
    if cfg!(target_os = "macos") {
        Ok(Platform::MacOS)
    } else if cfg!(target_os = "linux") {
        Ok(Platform::Linux)
    } else if cfg!(target_os = "windows") {
        Ok(Platform::Windows)
    } else {
        Ok(Platform::Unknown(std::env::consts::OS.to_string()))
    }
}
