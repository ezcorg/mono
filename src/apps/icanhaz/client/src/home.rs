// SPDX-License-Identifier: AGPL-3.0-only
//! The icanhaz home: where the user's daemon keeps its data and serves its
//! socket, found by one rule that the daemon (`icanhazd`, the tray), the
//! `icanhaz` command line and an application looking for the user's daemon all
//! share, so that what one serves is where the others look.
//!
//! The rule: `$ICANHAZ_DATA_DIR` when set, else the directory of
//! `$ICANHAZ_DB` (the store's own override), else `~/.icanhaz`. Nothing is
//! searched beyond it: no port, no other user's home, no `/run`.

use std::path::{Path, PathBuf};

/// The Unix domain socket a daemon serves in its data directory.
pub const SOCKET: &str = "icanhazd.sock";

/// The icanhaz home of this process: `$ICANHAZ_DATA_DIR`, else
/// [`default_home`].
pub fn home() -> PathBuf {
    data_dir_override().unwrap_or_else(default_home)
}

/// `$ICANHAZ_DATA_DIR`, when it is set and not empty: a daemon told to
/// keep its data there rather than in the user's home. The only reading
/// of the variable, so that [`home`], `icanhazd` and the tray agree on
/// what an empty one means (unset).
///
/// A daemon given one is another program's (an application that started it) or a
/// second instance: it keeps its store and its jail there and touches
/// nothing of the user's daemon (no demo tree, no legacy trust files).
pub fn data_dir_override() -> Option<PathBuf> {
    std::env::var_os("ICANHAZ_DATA_DIR")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
}

/// The home without `$ICANHAZ_DATA_DIR`: the directory of `$ICANHAZ_DB`,
/// else `$HOME/.icanhaz` (`./.icanhaz` with no `HOME`).
pub fn default_home() -> PathBuf {
    if let Some(db) = std::env::var_os("ICANHAZ_DB").filter(|db| !db.is_empty()) {
        if let Some(dir) = Path::new(&db).parent() {
            return dir.to_path_buf();
        }
    }
    PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| ".".into())).join(".icanhaz")
}

/// The well-known socket of the user's daemon: `<home>/icanhazd.sock`.
pub fn socket_in(home: &Path) -> PathBuf {
    home.join(SOCKET)
}
