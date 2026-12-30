// SPDX-License-Identifier: AGPL-3.0-only
//! A Unix domain socket only this user can open, for a listener that must
//! not be one every local account can reach, as a loopback port is.

#[cfg(unix)]
use anyhow::Context as _;
#[cfg(unix)]
use std::path::Path;

/// Bind a Unix domain socket at `path` that only this user can open. The
/// socket file is `0600` from the moment it has its name, and the kernel
/// checks it: `connect` needs write permission on the socket (Linux, and
/// macOS too), as well as search permission on its directory, which should
/// be `0700` (an instance's root is). A socket left by a process that died
/// is replaced; one a live process still answers on is not, and neither is
/// anything at `path` that is not a socket.
///
/// The method is icanhaz's (`icanhaz-host`'s `serve::bind_unix`, a crate
/// witmproxy does not link). The socket is bound as `s` inside a fresh
/// `0700` directory beside `path`, made `0600`, then renamed into place:
/// binding at `path` and changing the mode after would leave a moment in
/// which another account could connect, and a process-wide umask would race
/// every other thread creating files. The directory's name is nine bytes,
/// so the path bound is twelve bytes past `path`'s directory, no longer than
/// `path` itself for a socket name of eleven bytes or more (`sun_path` holds
/// 104 bytes on macOS and 108 on Linux, its terminating NUL included).
#[cfg(unix)]
pub fn bind_private(path: &Path) -> anyhow::Result<tokio::net::UnixListener> {
    use std::os::unix::fs::{DirBuilderExt as _, FileTypeExt as _, PermissionsExt as _};
    anyhow::ensure!(
        path.is_absolute(),
        "{}: a Unix socket's path must be absolute",
        path.display()
    );
    let parent = path
        .parent()
        .with_context(|| format!("{} has no directory", path.display()))?;
    anyhow::ensure!(
        path.file_name().is_some(),
        "{} names no file",
        path.display()
    );
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            anyhow::ensure!(
                meta.file_type().is_socket(),
                "{} exists and is not a socket; not replacing it",
                path.display()
            );
            anyhow::ensure!(
                std::os::unix::net::UnixStream::connect(path).is_err(),
                "another process is serving on {}",
                path.display()
            );
            std::fs::remove_file(path)
                .with_context(|| format!("remove the stale socket {}", path.display()))?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e).with_context(|| format!("look at {}", path.display())),
    }
    // A name nobody else is using; `create` (not `create_all`) fails rather
    // than adopt a directory someone made there first. The process id and
    // the clock, mixed: two processes starting in one directory at once
    // differ in the first, one process retrying in the second.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or_default();
    let mut attempt = 0u32;
    let private = loop {
        let tag = std::process::id()
            .wrapping_mul(0x9e37_79b9)
            .wrapping_add(stamp)
            .wrapping_add(attempt.wrapping_mul(0x85eb_ca6b));
        let candidate = parent.join(format!(".{tag:08x}"));
        match std::fs::DirBuilder::new().mode(0o700).create(&candidate) {
            Ok(()) => break candidate,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && attempt < 16 => {
                attempt += 1;
            }
            Err(e) => return Err(e).with_context(|| format!("create {}", candidate.display())),
        }
    };
    let inside = private.join("s");
    let bound = (|| {
        let listener = tokio::net::UnixListener::bind(&inside)
            .with_context(|| format!("bind a Unix socket for {}", path.display()))?;
        std::fs::set_permissions(&inside, std::fs::Permissions::from_mode(0o600))
            .with_context(|| format!("restrict {} to its owner", inside.display()))?;
        std::fs::rename(&inside, path)
            .with_context(|| format!("move the socket to {}", path.display()))?;
        Ok::<_, anyhow::Error>(listener)
    })();
    let removed = std::fs::remove_dir_all(&private);
    let listener = bound?;
    removed.with_context(|| format!("remove {}", private.display()))?;
    Ok(listener)
}

#[cfg(all(test, unix))]
mod tests {
    use super::bind_private;
    use std::os::unix::fs::{FileTypeExt as _, PermissionsExt as _};

    #[tokio::test]
    async fn the_socket_is_its_owners_alone_from_the_start() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("proxy.sock");
        let listener = bind_private(&path).unwrap();
        let meta = std::fs::symlink_metadata(&path).unwrap();
        assert!(meta.file_type().is_socket());
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        // Nothing is left beside it: the private directory it was bound in
        // is gone.
        let names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("proxy.sock")]);
        // And it answers where it was moved to.
        let (accepted, connected) =
            tokio::join!(listener.accept(), tokio::net::UnixStream::connect(&path));
        accepted.unwrap();
        connected.unwrap();
    }

    #[tokio::test]
    async fn a_dead_socket_is_replaced_and_a_live_one_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("proxy.sock");
        let live = bind_private(&path).unwrap();
        let err = bind_private(&path).unwrap_err();
        assert!(
            format!("{err:#}").contains("another process is serving"),
            "{err:#}"
        );
        // Its process gone, the file stays behind: the next one takes it.
        drop(live);
        assert!(path.exists());
        bind_private(&path).unwrap();
    }

    #[tokio::test]
    async fn what_is_not_a_socket_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("proxy.sock");
        std::fs::write(&path, "not a socket").unwrap();
        let err = bind_private(&path).unwrap_err();
        assert!(format!("{err:#}").contains("is not a socket"), "{err:#}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "not a socket");

        let err = bind_private(std::path::Path::new("relative.sock")).unwrap_err();
        assert!(format!("{err:#}").contains("must be absolute"), "{err:#}");
    }

    /// A path of 100 bytes binds: under macOS's 104 and Linux's 108, and the
    /// private directory it is bound through is no longer than it for a
    /// socket name of eleven bytes or more (`witmproxy.sock` is fourteen).
    #[tokio::test]
    async fn a_path_near_the_limit_binds() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let name = "witmproxy.sock";
        let pad = 100 - base.as_os_str().len() - 2 - name.len();
        let sub = base.join("d".repeat(pad));
        std::fs::create_dir(&sub).unwrap();
        let path = sub.join(name);
        assert_eq!(path.as_os_str().len(), 100);
        bind_private(&path).unwrap();
    }
}
