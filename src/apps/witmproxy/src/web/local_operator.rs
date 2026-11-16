// SPDX-License-Identifier: AGPL-3.0-only
//! The local operator token: how `witm` run by the uid that owns a data
//! directory reaches that directory's running proxy without `witm auth
//! login`.
//!
//! The rule is icanhaz's: operator rights in-process, or for the same uid on
//! the same machine through something only that uid can open. Here that is
//! `operator.token` in the instance's root (`0700`), written `0600` by the
//! proxy at each start (a fresh random value every time), once its listeners
//! are bound and `services.json` says where, and removed when it stops. A
//! `witm run` that fails before then writes nothing and removes nothing: the
//! file of a proxy already running on the instance is left alone. The CLI believes the file only when it and its directory are its
//! own uid's and closed to group and others.
//!
//! What the token is not, on purpose:
//! - not a cookie, and the API reads it only from `Authorization: Bearer`,
//!   so a web page the operator visits has nothing its browser attaches;
//! - not a JWT and not derived from the signing secret, so it is worth
//!   nothing to another server and nothing once its proxy restarts;
//! - not new authority: it acts as the instance's admin account (the one
//!   `witm run` creates at first start), through the same ACL as a login.
//!
//! Anyone who can read the file can already read the database key and the
//! config beside it, so the token gives the owner of the directory nothing
//! they could not take; it gives everyone else nothing they can read.

use anyhow::{Context as _, Result};
use std::path::{Path, PathBuf};

/// The token's file name in the instance's root.
pub const TOKEN_FILE: &str = "operator.token";

/// The running proxy's side: the token it accepts, and the account it acts
/// as. Injected into the web server's depot; [`crate::web::auth::jwt_auth`]
/// asks it before the JWT check.
#[derive(Clone)]
pub struct LocalOperator {
    token: String,
    tenant_id: String,
    email: Option<String>,
}

impl std::fmt::Debug for LocalOperator {
    // The token is a credential: never in a log line.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LocalOperator")
            .field("tenant_id", &self.tenant_id)
            .finish_non_exhaustive()
    }
}

impl LocalOperator {
    /// A fresh random token for the account `tenant_id`, in memory only:
    /// the web server is given it before it starts, and [`Self::publish`]
    /// writes it for the CLI once the proxy serves.
    pub fn generate(tenant_id: &str, email: Option<&str>) -> Self {
        use argon2::password_hash::rand_core::{OsRng, RngCore};
        let mut bytes = [0u8; 32];
        OsRng.fill_bytes(&mut bytes);
        Self {
            token: hex::encode(bytes),
            tenant_id: tenant_id.to_string(),
            email: email.map(str::to_string),
        }
    }

    /// Write the token to `root/operator.token`: `0600` from its first byte
    /// (a temp file created with that mode, then renamed over any stale one
    /// a killed proxy left). Removed when the returned value drops.
    pub fn publish(&self, root: &Path) -> Result<IssuedToken> {
        let path = root.join(TOKEN_FILE);
        let tmp = root.join(format!("{TOKEN_FILE}.{}", std::process::id()));
        // A temp file of a crashed proxy that had this pid would block
        // `create_new`; nobody else writes this name.
        let _ = std::fs::remove_file(&tmp);
        write_private(&tmp, &self.token).with_context(|| format!("write {}", tmp.display()))?;
        std::fs::rename(&tmp, &path)
            .with_context(|| format!("rename {} to {}", tmp.display(), path.display()))?;
        Ok(IssuedToken {
            path,
            token: self.token.clone(),
        })
    }

    /// The account a request bearing the token acts as.
    pub fn tenant_id(&self) -> &str {
        &self.tenant_id
    }

    pub fn email(&self) -> Option<&str> {
        self.email.as_deref()
    }

    /// Whether `presented` is the token, compared in constant time so a
    /// remote client learns nothing from how long a refusal takes.
    pub fn admits(&self, presented: &str) -> bool {
        let (ours, theirs) = (self.token.as_bytes(), presented.as_bytes());
        ours.len() == theirs.len()
            && ours
                .iter()
                .zip(theirs)
                .fold(0u8, |diff, (a, b)| diff | (a ^ b))
                == 0
    }
}

/// The file a running proxy keeps; removed when this is dropped (the
/// proxy stopping, or failing after it was written).
pub struct IssuedToken {
    path: PathBuf,
    token: String,
}

impl Drop for IssuedToken {
    fn drop(&mut self) {
        // Only our own token: a second proxy started on the same instance
        // since may have replaced it with its own, and that one is live.
        if std::fs::read_to_string(&self.path).is_ok_and(|s| s.trim() == self.token) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// [`LocalOperator::generate`] and [`LocalOperator::publish`] at once (for
/// tests, which have no listeners to wait for).
pub fn issue(
    root: &Path,
    tenant_id: &str,
    email: Option<&str>,
) -> Result<(LocalOperator, IssuedToken)> {
    let operator = LocalOperator::generate(tenant_id, email);
    let issued = operator.publish(root)?;
    Ok((operator, issued))
}

#[cfg(unix)]
fn write_private(path: &Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write as _;
    use std::os::unix::fs::OpenOptionsExt as _;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(contents.as_bytes())?;
    file.write_all(b"\n")
}

#[cfg(not(unix))]
fn write_private(path: &Path, contents: &str) -> std::io::Result<()> {
    // TODO: an owner-only ACL on Windows; the profile directory's is all
    // that protects it there.
    std::fs::write(path, format!("{contents}\n"))
}

/// The CLI's side: the token of the proxy running on `root`, if one is
/// running and the file is believable. `Ok(None)` when there is no token
/// (no proxy running, or one from before tokens existed); an error that
/// names the fix when there is one but it, or its directory, is not
/// private to this uid.
#[cfg(unix)]
pub fn read(root: &Path) -> Result<Option<String>> {
    use std::io::Read as _;
    use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};

    let path = root.join(TOKEN_FILE);
    // `O_NOFOLLOW`: a symlink put in the token's place is not followed to
    // some other file of ours.
    let mut file = match std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e).with_context(|| format!("open {}", path.display())),
    };
    // SAFETY: `geteuid` has no preconditions and cannot fail.
    let me = unsafe { libc::geteuid() };

    // The directory first: a token in a directory others can enter or
    // write could have been planted or read there.
    let dir = std::fs::metadata(root).with_context(|| format!("stat {}", root.display()))?;
    anyhow::ensure!(
        dir.uid() == me,
        "not using the local operator token: {} is owned by uid {}, not {me}. Run `witm` as \
         the uid that runs the proxy, or log in with `witm auth login`.",
        root.display(),
        dir.uid(),
    );
    anyhow::ensure!(
        dir.mode() & 0o077 == 0,
        "not using the local operator token: {} is open to its group or others (mode {:o}). \
         Fix it with `chmod 700 {}`, or log in with `witm auth login`.",
        root.display(),
        dir.mode() & 0o777,
        root.display(),
    );
    // Then the file as opened, so what is checked is what is read.
    let meta = file
        .metadata()
        .with_context(|| format!("stat the open {}", path.display()))?;
    anyhow::ensure!(
        meta.file_type().is_file() && meta.uid() == me && meta.mode() & 0o077 == 0,
        "not using the local operator token: {} is not a 0600 file of uid {me} (uid {}, mode \
         {:o}). The running proxy writes it so at start: restart it, or log in with \
         `witm auth login`.",
        path.display(),
        meta.uid(),
        meta.mode() & 0o777,
    );
    let mut token = String::new();
    file.read_to_string(&mut token)
        .with_context(|| format!("read {}", path.display()))?;
    let token = token.trim();
    Ok((!token.is_empty()).then(|| token.to_string()))
}

/// TODO: owner and ACL checks on Windows. Until then the CLI there does not
/// use the token, and `witm auth login` stays the way in.
#[cfg(not(unix))]
pub fn read(_root: &Path) -> Result<Option<String>> {
    Ok(None)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    #[allow(clippy::expect_used, reason = "a test fixture; failing is panicking")]
    fn private_dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700))
            .expect("chmod 700");
        dir
    }

    #[test]
    fn an_issued_token_is_read_back_and_removed_on_drop() {
        let dir = private_dir();
        let (operator, issued) = issue(dir.path(), "admin-id", None).expect("issued");
        let path = dir.path().join(TOKEN_FILE);
        let mode = std::fs::metadata(&path).expect("stat").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let on_disk = read(dir.path()).expect("believed").expect("present");
        assert!(operator.admits(&on_disk));
        assert!(!operator.admits(&format!("{on_disk}0")));
        assert!(!operator.admits(""));
        drop(issued);
        assert!(!path.exists(), "removed when the proxy stops");
        assert_eq!(read(dir.path()).expect("no file is no token"), None);
    }

    #[test]
    fn each_start_has_a_new_token() {
        let dir = private_dir();
        let (first, _a) = issue(dir.path(), "admin-id", None).expect("issued");
        let (second, _b) = issue(dir.path(), "admin-id", None).expect("issued");
        let on_disk = read(dir.path()).expect("believed").expect("present");
        assert!(second.admits(&on_disk));
        assert!(!first.admits(&on_disk), "the old token is dead");
    }

    #[test]
    fn a_token_file_others_can_read_is_not_believed() {
        let dir = private_dir();
        let (_operator, _issued) = issue(dir.path(), "admin-id", None).expect("issued");
        let path = dir.path().join(TOKEN_FILE);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).expect("chmod");
        let err = read(dir.path()).expect_err("refused");
        assert!(format!("{err:#}").contains("0600"), "{err:#}");
    }

    #[test]
    fn a_data_directory_others_can_enter_is_refused_with_the_fix() {
        let dir = private_dir();
        let (_operator, _issued) = issue(dir.path(), "admin-id", None).expect("issued");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o750))
            .expect("chmod");
        let err = format!("{:#}", read(dir.path()).expect_err("refused"));
        assert!(
            err.contains(&format!("chmod 700 {}", dir.path().display())),
            "{err}"
        );
    }

    #[test]
    fn a_symlink_in_the_tokens_place_is_not_followed() {
        let dir = private_dir();
        let elsewhere = dir.path().join("elsewhere");
        std::fs::write(&elsewhere, "not-a-token\n").expect("write");
        std::fs::set_permissions(&elsewhere, std::fs::Permissions::from_mode(0o600))
            .expect("chmod");
        std::os::unix::fs::symlink(&elsewhere, dir.path().join(TOKEN_FILE)).expect("symlink");
        assert!(read(dir.path()).is_err(), "a symlink is refused");
    }
}
