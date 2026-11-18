// SPDX-License-Identifier: AGPL-3.0-only
//! `--plugins-icanhaz auto`, the default: the user's daemon if there is one,
//! else a child, else none (`docs/agent-2026-11-13/modes.md`, "Mission 7").
//!
//! **Found.** The user's daemon is the one serving the well-known socket of
//! the uid witmproxy runs as, `<icanhaz home>/icanhazd.sock`, the home
//! being what the daemon itself uses ([`icanhaz_client::home`]). Nothing is
//! searched beyond that path.
//!
//! **Trusted.** Before a byte of a request is sent: the directory is owned
//! by witmproxy's uid and not writable by group or others; the socket is a
//! socket, owned by that uid, with no access for group or others; the peer
//! on the other end runs as that uid; `identity.pub` beside it passes the
//! identity file's checks (E9). The session handshake under that pin comes
//! after, in [`crate::plugins::icanhaz`].
//!
//! **Chosen once per start, never down by itself.** A recorded pin for the
//! well-known socket means this data directory has bound to the user's
//! daemon before, and from then on `auto` *is* the user's daemon, running or
//! not: its absence is an outage, never a reason to fall to a child (a
//! revocation at the tray would otherwise last only until the tray was next
//! closed). Without a record, a trusted socket that answers is the user's
//! daemon; else a child when this data directory ran one before (its store
//! exists) or an `icanhazd` is found; else none. Up is allowed: a data
//! directory that ran a child binds to the user's daemon at the first start
//! that finds one (no record was made by the child, whose pin is fixed).
//!
//! **Down for a removal** (`modes.md`, "Mission 8: a daemon that is gone"):
//! a recorded daemon whose socket does not answer and whose home shows it
//! is no longer installed (no home, no `identity.pub`, or an install record
//! none of whose programs exists: [`icanhaz_client::home::installed`]) is
//! gone, and `auto` resolves as a data directory with no record does
//! ([`Resolution::gone`]). Every doubt is an outage, said once.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context as _, Result};

use crate::plugins::icanhaz::{PINS_FILE, PinFile};

/// How long the user's socket has to accept and say who serves it.
pub const ANSWER_DEADLINE: Duration = Duration::from_secs(2);

/// What `auto` resolved to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Resolved {
    /// The user's daemon at this socket (`unix:<socket>`).
    UserDaemon {
        socket: PathBuf,
        /// Whether a pin recorded earlier made it so (then it is the user's
        /// daemon whether or not it answers now).
        recorded: bool,
    },
    /// A child `icanhazd` this process starts; `bin` is `None` when none is
    /// found but the child's store exists (an outage, not `off`).
    Child { bin: Option<PathBuf> },
    /// No icanhaz: as `off`.
    None,
}

/// What `auto` resolved to, why (one line, for the start log), and what was
/// wrong on the way (each said once, at warn).
#[derive(Clone, Debug)]
pub struct Resolution {
    pub to: Resolved,
    pub reason: String,
    pub warnings: Vec<String>,
    /// A user's daemon found by the probe (not recorded before): the
    /// identity its file named when the probe checked it, which the
    /// session then pins. Read once: a file replaced between the probe and
    /// the connection is not believed.
    pub identity: Option<ezcap::PublicKey>,
    /// The user's daemon this data directory bound to is no longer
    /// installed, and `to` is the rest of the table (a child, or none):
    /// the start steps down, or (a one-off command) treats it as an outage
    /// and leaves the step to the proxy's next start.
    pub gone: Option<Gone>,
}

/// A recorded user's daemon that is gone (`modes.md`, "Mission 8").
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Gone {
    /// The well-known socket it served.
    pub socket: PathBuf,
    /// The identity this data directory pinned for it.
    pub pinned: ezcap::PublicKey,
    /// Why it is gone: the missing identity file, or the missing programs
    /// by path ([`icanhaz_client::home::installed`]).
    pub why: String,
}

/// Where `auto` looks, and with what (tests name a temporary home and a
/// `PATH` of their own; `witm` the process's).
pub struct Search<'a> {
    /// The icanhaz home ([`icanhaz_client::home::home`]).
    pub home: &'a Path,
    /// witmproxy's instance root, where the pins are.
    pub instance_root: &'a Path,
    /// The child's data directory (`--plugins-icanhaz-dir`, else
    /// `<instance root>/icanhaz`).
    pub child_dir: &'a Path,
    /// `--plugins-icanhaz-bin`.
    pub bin: Option<&'a Path>,
    /// The `PATH` an `icanhazd` is looked for on.
    pub path: Option<&'a OsStr>,
}

/// The file a child's store is: it exists once a child ran here.
const CHILD_STORE: &str = "icanhaz.db";

/// Resolve `auto` from what is present now.
pub async fn resolve(search: &Search<'_>) -> Result<Resolution> {
    let socket = icanhaz_client::home::socket_in(search.home);
    // A relative home (no `HOME`: `./.icanhaz`) names a different daemon in
    // every directory witm is started in: not the user's, and no pin is
    // looked up or recorded for it.
    if !search.home.is_absolute() {
        let warnings = vec![format!(
            "icanhaz: the icanhaz home {} is relative, so what it names depends on the \
             directory witm was started in: not trusted. witmproxy goes on as if there were no \
             user's daemon (set HOME, or ICANHAZ_DATA_DIR to an absolute path)",
            search.home.display()
        )];
        return without_user_daemon(search, "the icanhaz home is relative".to_string(), warnings)
            .context("resolve the rest of the table");
    }
    // The pin is keyed by the canonical socket path
    // (`icanhaz_client::normalized_address`), so `x/../.icanhaz` or a
    // symlink to the home finds what the plain spelling recorded.
    let url = format!("unix:{}", socket.display());
    let pins = PinFile::new(search.instance_root, &url).context("open witmproxy's pins")?;
    // A home (or an ancestor of it, as spelled) that is a symlink whose
    // target is missing (an unmounted volume) changes the canonical
    // spelling the pin is keyed by (critique A 3): the pin is looked up
    // under the spelling it was recorded with (the links followed by
    // reading them), and the dangling link is a doubt, an outage, never a
    // reason to start a child.
    let dangling = dangling_link(search.home);
    let recorded = match pins.recorded().context("read the recorded pin")? {
        Some(identity) => Some(identity),
        None if dangling.is_some() => {
            let spelled = icanhaz_client::home::socket_in(&followed(search.home));
            PinFile::new(search.instance_root, &format!("unix:{}", spelled.display()))
                .context("open witmproxy's pins under the followed spelling")?
                .recorded()
                .context("read the pin under the followed spelling")?
        }
        None => None,
    };
    if let (Some(link), Some(identity)) = (&dangling, recorded) {
        return Ok(Resolution {
            to: Resolved::UserDaemon {
                socket: socket.clone(),
                recorded: true,
            },
            reason: format!(
                "this data directory bound to the user's daemon at {} before (its pin {} is \
                 recorded in {PINS_FILE}); its home cannot be reached now",
                socket.display(),
                icanhaz_client::session::fingerprint(&identity)
            ),
            warnings: vec![format!(
                "icanhaz: the user's daemon's home {} goes through {}, a symlink that does not \
                 resolve (an unmounted volume?): an outage, as when the daemon is not running; \
                 whether it is still installed is not asked",
                search.home.display(),
                link.display()
            )],
            // The pin found under the followed spelling is what the session
            // will trust when the home is back.
            identity: Some(identity),
            gone: None,
        });
    }
    if let Some(link) = &dangling {
        // Nothing recorded under any spelling: no binding to keep; said.
        let warnings = vec![format!(
            "icanhaz: the icanhaz home {} goes through {}, a symlink that does not resolve: not \
             trusted. witmproxy goes on as if there were no user's daemon",
            search.home.display(),
            link.display()
        )];
        return without_user_daemon(
            search,
            "the icanhaz home goes through a dangling symlink".to_string(),
            warnings,
        )
        .context("resolve the rest of the table");
    }
    if let Some(identity) = recorded {
        // Bound before: that daemon, running or not (an outage), unless it
        // is no longer installed. Asked only when its socket does not
        // answer (no socket, or a stale one), and decided by the home
        // alone: only a definite "no such file" is gone; every doubt is an
        // outage, said once.
        let mut warnings = Vec::new();
        if !answers(&socket).await {
            match icanhaz_client::home::installed(search.home) {
                icanhaz_client::home::Installed::Gone(why) => {
                    let mut resolution = without_user_daemon(
                        search,
                        format!(
                            "the user's daemon this data directory bound to at {} is no longer \
                             installed ({why})",
                            socket.display()
                        ),
                        Vec::new(),
                    )
                    .context("resolve the rest of the table")?;
                    resolution.gone = Some(Gone {
                        socket: socket.clone(),
                        pinned: identity,
                        why,
                    });
                    return Ok(resolution);
                }
                icanhaz_client::home::Installed::Doubt(why) => warnings.push(format!(
                    "icanhaz: the user's daemon at {} does not answer, and whether it is still \
                     installed cannot be told ({why}): an outage, as when it is installed and \
                     not running",
                    socket.display()
                )),
                icanhaz_client::home::Installed::Present
                | icanhaz_client::home::Installed::Unrecorded => {}
            }
        }
        return Ok(Resolution {
            to: Resolved::UserDaemon {
                socket: socket.clone(),
                recorded: true,
            },
            reason: format!(
                "this data directory bound to the user's daemon at {} before (its pin {} is \
                 recorded in {PINS_FILE}): it is that daemon whether or not it runs now",
                socket.display(),
                icanhaz_client::session::fingerprint(&identity)
            ),
            warnings,
            identity: None,
            gone: None,
        });
    }
    let mut warnings = Vec::new();
    match probe(search.home, &socket).await {
        Probe::Trusted(identity) => Ok(Resolution {
            to: Resolved::UserDaemon {
                socket: socket.clone(),
                recorded: false,
            },
            reason: format!(
                "the user's daemon answers at {} and passes the checks",
                socket.display()
            ),
            warnings,
            identity: Some(identity),
            gone: None,
        }),
        Probe::Absent(why) => without_user_daemon(search, why, warnings),
        Probe::Untrusted(why) => {
            warnings.push(format!(
                "icanhaz: the user's daemon at {} is not trusted: {why}. witmproxy goes on as if \
                 there were none",
                socket.display()
            ));
            without_user_daemon(
                search,
                format!("the socket at {} failed a check", socket.display()),
                warnings,
            )
        }
    }
}

/// The rest of the table, once there is no user's daemon to use: a child,
/// else none. `why` says why there is no user's daemon. A
/// `--plugins-icanhaz-bin` that is not a file is an error, as under
/// `child`: the operator named the binary to run, and "none" would quietly
/// run without it.
pub fn without_user_daemon(
    search: &Search<'_>,
    why: String,
    mut warnings: Vec<String>,
) -> Result<Resolution> {
    if let Some(bin) = search.bin {
        anyhow::ensure!(
            bin.is_file(),
            "--plugins-icanhaz-bin {}: not a file ({why}, so `auto` would start it as a child)",
            bin.display()
        );
    }
    let bin = find_daemon_binary(search.bin, search.path);
    let store = search.child_dir.join(CHILD_STORE);
    if let Some(bin) = bin {
        return Ok(Resolution {
            reason: format!("{why}; starting `{}` as a child", bin.display()),
            to: Resolved::Child { bin: Some(bin) },
            warnings,
            identity: None,
            gone: None,
        });
    }
    if store.exists() {
        // Once a child ran here, a missing binary is an outage.
        warnings.push(format!(
            "icanhaz: no `icanhazd` is found (--plugins-icanhaz-bin, beside witm, on PATH), but \
             a child ran in {} before: this is an outage, not `off`. Plugins keep what the saved \
             copy of their grants holds; calls that need the daemon fail. Install icanhazd \
             beside witm or name it with --plugins-icanhaz-bin",
            search.child_dir.display()
        ));
        return Ok(Resolution {
            reason: format!("{why}; the child's store exists but no `icanhazd` is found"),
            to: Resolved::Child { bin: None },
            warnings,
            identity: None,
            gone: None,
        });
    }
    warnings.push(format!(
        "icanhaz: none ({why}, and no `icanhazd` beside witm or on PATH). Plugins get what they \
         propose, and inference and the annotator are not offered. Run the icanhaz tray or \
         `icanhazd` as this user, or install `icanhazd` beside witm (or name it with \
         --plugins-icanhaz-bin), and restart witm"
    ));
    Ok(Resolution {
        reason: format!("{why}; no `icanhazd` to start"),
        to: Resolved::None,
        warnings,
        identity: None,
        gone: None,
    })
}

/// What the well-known socket is.
enum Probe {
    /// Nothing there, or a stale socket (connection refused): no daemon.
    Absent(String),
    /// There, and a check failed: not trusted (said, then as if absent).
    Untrusted(String),
    /// There, every local check passed, and it answered: with the identity
    /// its file names.
    Trusted(ezcap::PublicKey),
}

#[cfg(unix)]
async fn probe(home: &Path, socket: &Path) -> Probe {
    use std::os::unix::fs::{FileTypeExt as _, MetadataExt as _};
    let own = match icanhaz_client::own_uid() {
        Ok(uid) => uid,
        Err(err) => return Probe::Untrusted(format!("this process's uid is unknown ({err})")),
    };
    // Not following a link: the socket itself must be what is checked.
    let meta = match std::fs::symlink_metadata(socket) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Probe::Absent(format!("no daemon's socket at {}", socket.display()));
        }
        Err(err) => return Probe::Untrusted(format!("it cannot be read ({err})")),
    };
    // 1. The directory: whoever can write it can replace the socket and the
    //    identity file beside it.
    let dir = match std::fs::metadata(home) {
        Ok(dir) => dir,
        Err(err) => return Probe::Untrusted(format!("its directory cannot be read ({err})")),
    };
    if dir.uid() != own {
        return Probe::Untrusted(format!(
            "its directory {} is owned by uid {}, not witm's uid {own} (a user's tray is reached \
             from another account with `--plugins-icanhaz unix:<path>` and \
             `--plugins-icanhaz-pin`)",
            home.display(),
            dir.uid()
        ));
    }
    if dir.mode() & 0o022 != 0 {
        return Probe::Untrusted(format!(
            "its directory {} is writable by group or others (mode {:o}); fix: `chmod 700 {}`",
            home.display(),
            dir.mode() & 0o777,
            home.display()
        ));
    }
    // 2. The socket.
    if !meta.file_type().is_socket() {
        return Probe::Untrusted(format!("{} is not a socket", socket.display()));
    }
    if meta.uid() != own {
        return Probe::Untrusted(format!(
            "the socket is owned by uid {}, not witm's uid {own}",
            meta.uid()
        ));
    }
    if meta.mode() & 0o077 != 0 {
        return Probe::Untrusted(format!(
            "the socket gives its group or others access (mode {:o}); fix: restart the daemon, \
             which makes it 0600, or `chmod 600 {}`",
            meta.mode() & 0o777,
            socket.display()
        ));
    }
    // 4. The identity file beside it, which is the pin (read with E9's
    //    checks); read here so a socket without one is not used.
    let identity = match icanhaz_client::session::read_identity_file(home) {
        Ok(identity) => identity,
        Err(err) => return Probe::Untrusted(format!("{err:#}")),
    };
    // It answers, and 3. the peer runs as this uid. A refused connection is
    // a stale socket from a daemon that is gone: absent, not untrusted.
    let stream = match tokio::time::timeout(
        ANSWER_DEADLINE,
        tokio::net::UnixStream::connect(socket),
    )
    .await
    {
        Ok(Ok(stream)) => stream,
        Ok(Err(err)) if err.kind() == std::io::ErrorKind::ConnectionRefused => {
            return Probe::Absent(format!(
                "a stale socket at {} (connection refused)",
                socket.display()
            ));
        }
        Ok(Err(err)) => return Probe::Untrusted(format!("it cannot be connected to ({err})")),
        Err(_) => {
            return Probe::Untrusted(format!("it did not answer within {ANSWER_DEADLINE:?}"));
        }
    };
    match stream.peer_cred() {
        Ok(cred) if cred.uid() == own => Probe::Trusted(identity),
        Ok(cred) => Probe::Untrusted(format!(
            "the process serving it runs as uid {}, not witm's uid {own}",
            cred.uid()
        )),
        Err(err) => Probe::Untrusted(format!("its peer cannot be identified ({err})")),
    }
}

/// The first of `path` and its ancestors (as spelled) that is a symlink
/// whose target does not exist, if any.
fn dangling_link(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .filter(|p| !p.as_os_str().is_empty())
        .find(|p| {
            std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink())
                && std::fs::metadata(p).is_err()
        })
        .map(Path::to_path_buf)
}

/// `path` with its symlinks followed by reading them (not by resolving the
/// target, which may be missing), `..` taken lexically: the spelling
/// `canonicalize` gave while the target was there, for a target that has
/// no links of its own. At most 40 links.
fn followed(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    let mut pending: Vec<std::ffi::OsString> = path
        .components()
        .rev()
        .map(|c| c.as_os_str().to_owned())
        .collect();
    let mut links = 0;
    while let Some(part) = pending.pop() {
        match Path::new(&part).components().next() {
            Some(std::path::Component::RootDir) => out = PathBuf::from("/"),
            Some(std::path::Component::ParentDir) => {
                out.pop();
            }
            Some(std::path::Component::CurDir) | None => {}
            Some(_) => {
                let next = out.join(&part);
                match std::fs::read_link(&next) {
                    Ok(target) if links < 40 => {
                        links += 1;
                        if target.is_absolute() {
                            out = PathBuf::from("/");
                        }
                        pending.extend(target.components().rev().map(|c| c.as_os_str().to_owned()));
                    }
                    _ => out = next,
                }
            }
        }
    }
    out
}

/// Whether something accepts a connection on `socket` within
/// [`ANSWER_DEADLINE`]. `false` only for no such socket and a stale one
/// (connection refused): the two ways a daemon is plainly not there. A
/// socket that is there and does not accept in time, or cannot be opened,
/// is something there: not asked whether it is installed.
#[cfg(unix)]
async fn answers(socket: &Path) -> bool {
    match tokio::time::timeout(ANSWER_DEADLINE, tokio::net::UnixStream::connect(socket)).await {
        Ok(Err(err)) => !matches!(
            err.kind(),
            std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
        ),
        Ok(Ok(_)) | Err(_) => true,
    }
}

/// No Unix sockets here: no user's daemon is recorded, so never asked.
#[cfg(not(unix))]
async fn answers(_socket: &Path) -> bool {
    true
}

/// No Unix sockets here: no user's daemon is found.
// TODO: the tray's loopback port with its identity file, on Windows.
#[cfg(not(unix))]
async fn probe(_home: &Path, _socket: &Path) -> Probe {
    Probe::Absent("no Unix sockets on this platform".to_string())
}

/// The `icanhazd` a child would run: `--plugins-icanhaz-bin` if it is a file,
/// else one beside this binary, else the first on `path`. Absolute (as far as
/// the configuration and `PATH` are), so the start can log which.
pub fn find_daemon_binary(configured: Option<&Path>, path: Option<&OsStr>) -> Option<PathBuf> {
    if let Some(bin) = configured {
        return bin.is_file().then(|| bin.to_path_buf());
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("icanhazd")))
        .filter(|path| path.is_file());
    beside.or_else(|| {
        std::env::split_paths(path?)
            .map(|dir| dir.join("icanhazd"))
            .find(|candidate| is_executable(candidate))
    })
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt as _;
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}
