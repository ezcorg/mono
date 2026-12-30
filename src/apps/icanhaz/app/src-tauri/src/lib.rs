// SPDX-License-Identifier: AGPL-3.0-only
//! icanhaz — the native (tray) app. It *is* the daemon: the whole NoCap surface
//! (broker + capabilities served over WebSocket + WebTransport) runs inside this
//! process, spawned from the Tauri `setup` hook onto Tauri's async runtime.
//!
//! Consent is **native**: a request parks in a shared registry, which shows + focuses
//! this app's window and posts a notification. The window polls `list_pending` to
//! render each request and calls `decide` to resolve it — with an optional narrowed
//! grant (the broker clamps it to a subset of the request regardless).

mod consent;

use std::path::{Path, PathBuf};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};
use tauri_plugin_notification::NotificationExt as _;

use icanhaz_host::approve::{PendingConsent, PendingRequest};
use icanhaz_host::broker::{Consent, GrantStore, Hosts, Pairings};
use icanhaz_host::daemon::{DaemonConfig, Services};

/// Show + focus the consent window (it exists, possibly hidden behind the tray).
fn show_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn pairings_path() -> PathBuf {
    std::env::var("ICANHAZ_PAIRINGS")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".to_string()))
                .join(".icanhaz-pairings.json")
        })
}

fn hosts_path() -> PathBuf {
    std::env::var("ICANHAZ_HOSTS")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".to_string()))
                .join(".icanhaz-hosts.json")
        })
}

/// Read the same `ICANHAZ_*` env the headless binary does, with sensible
/// defaults. `data_dir` is `$ICANHAZ_DATA_DIR`
/// ([`icanhaz_client::home::data_dir_override`]), and does here what it
/// does to `icanhazd` (`src/apps/icanhaz/host/src/bin/icanhazd.rs`): the
/// socket and the jail move into it, and no demo tree is seeded.
///
/// An address that does not parse is an error for the window, not a panic
/// (which took the tray down with nothing on screen) and not another
/// address, which would listen where nobody asked.
fn daemon_config(data_dir: Option<&Path>) -> Result<DaemonConfig, String> {
    config_from(data_dir, |name| std::env::var(name).ok())
}

/// [`daemon_config`] over any set of variables.
fn config_from(
    data_dir: Option<&Path>,
    var: impl Fn(&str) -> Option<String>,
) -> Result<DaemonConfig, String> {
    let off = icanhaz_host::daemon::bind_is_off;
    let address = |name: &str| match var(name) {
        None => Ok(None),
        Some(value) if off(&value) => Ok(None),
        Some(value) => value
            .parse()
            .map(Some)
            .map_err(|e| format!("daemon not started: {name} is `{value}`: {e}")),
    };
    let root = std::env::var("ICANHAZ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| match data_dir {
            Some(dir) => dir.join("root"),
            None => std::env::temp_dir().join("icanhaz-demo-root"),
        });
    // The icanhaz home ([`icanhaz_client::home::home`]): the data
    // directory when there is one, else the user's.
    let home = data_dir.map_or_else(icanhaz_host::daemon::default_data_dir, Path::to_path_buf);
    Ok(DaemonConfig {
        ws_bind: Some(var("ICANHAZ_WS_BIND").unwrap_or_else(|| "127.0.0.1:7777".to_string()))
            .filter(|v| !off(v)),
        // Beside the TCP port, where a local application reaches the tray
        // (`--plugins-icanhaz unix:~/.icanhaz/icanhazd.sock`), pinning the
        // `identity.pub` in the same directory.
        ws_unix: icanhaz_host::daemon::unix_socket_for(&home),
        wt_bind: match var("ICANHAZ_WT_BIND") {
            Some(_) => address("ICANHAZ_WT_BIND")?,
            None => Some(std::net::SocketAddr::from(([127, 0, 0, 1], 7778))),
        },
        root,
        // The shipped components are in the daemon library; the variable
        // names a directory of other builds of them.
        capabilities_dir: icanhaz_host::shipped::dir_from_env(),
        registry_bind: address("ICANHAZ_REGISTRY_BIND")?,
        cert: std::env::var("ICANHAZ_CERT").ok(),
        key: std::env::var("ICANHAZ_KEY").ok(),
        consent_label: "native consent window".to_string(),
        iroh: std::env::var("ICANHAZ_IROH")
            .map(|v| v != "0")
            .unwrap_or(true),
        shutdown: None,
        iroh_bind: address("ICANHAZ_IROH_BIND")?,
        // As before the embedding options existed: the demo tree (unless
        // the data is elsewhere, as `icanhazd`), the banner, browsers on the
        // WebSocket port, no in-memory transport.
        seed_demo: data_dir.is_none(),
        banner: true,
        browsers: true,
        local: Vec::new(),
        ready: None,
        app_sessions: icanhaz_host::AppSessions::new(),
        // Filled in by `run`, which can report a malformed variable in the
        // window rather than crash.
        applications: Vec::new(),
        remote_applications: Vec::new(),
        succeeding_applications: Vec::new(),
        // The tray is the user's daemon: it says which program serves the
        // socket (`icanhaz_host::install_record`).
        install_record: Some(icanhaz_host::install_record::TRAY),
    })
}

type Shared<T> = std::sync::Arc<std::sync::Mutex<T>>;

/// Pairings and the hosts allowlist. The tray's allowlist is strict
/// (unapproved hosts are recorded, not prompted) wherever its data is.
/// With a data directory nothing of the user's own daemon is touched, as
/// with `icanhazd`: no legacy file is imported (and so deleted), and both
/// live in the daemon's store alone, attached when it opens.
fn trust_stores(data_dir: Option<&Path>) -> (Shared<Pairings>, Shared<Hosts>) {
    match data_dir {
        Some(_) => (Pairings::shared(), Hosts::in_memory(true)),
        None => (
            Pairings::load(pairings_path()),
            Hosts::load(hosts_path(), true),
        ),
    }
}

/// `ICANHAZ_APPLICATION`, parsed: the applications configuration names, or
/// why the variable could not be read (the daemon then starts without them).
fn configured_applications() -> Result<Vec<(String, icanhaz_client::ApplicationKey)>, String> {
    match std::env::var("ICANHAZ_APPLICATION") {
        Ok(spec) => icanhaz_host::daemon::parse_applications(&spec)
            .map_err(|e| format!("ICANHAZ_APPLICATION ignored: {e:#}")),
        Err(_) => Ok(Vec::new()),
    }
}

/// The configured applications marked `,remote` (allowed to bind over iroh).
fn configured_remote_applications() -> Vec<String> {
    std::env::var("ICANHAZ_APPLICATION")
        .ok()
        .and_then(|spec| icanhaz_host::daemon::parse_remote_applications(&spec).ok())
        .unwrap_or_default()
}

/// The keys configured applications' keys succeed (`,succeeds:<key>`).
fn configured_succeeding_applications() -> Vec<(String, icanhaz_client::ApplicationKey)> {
    std::env::var("ICANHAZ_APPLICATION")
        .ok()
        .and_then(|spec| icanhaz_host::daemon::parse_succeeding_applications(&spec).ok())
        .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            consent::list_pending,
            consent::decide,
            consent::check_narrowing,
            consent::list_grants,
            consent::revoke_grant,
            consent::narrow_grant,
            consent::check_grant_narrowing,
            consent::list_applications,
            consent::remove_application,
            consent::set_application_remote,
            consent::list_capabilities,
            consent::annotate_model,
            consent::discover_models,
            consent::list_pairings,
            consent::forget_pairing,
            consent::list_hosts,
            consent::list_unknown_hosts,
            consent::add_host,
            consent::remove_host,
            consent::list_errors,
            consent::dismiss_error,
            consent::app_info,
            consent::clear_pairings,
            consent::clear_hosts,
            consent::list_configuration,
            consent::list_components,
            consent::component_visibility,
            consent::set_component_visibility,
            consent::set_configuration,
            consent::remove_configuration
        ])
        .setup(|app| {
            // Tray: left-click summons the window; the menu offers Show + Quit.
            let show_i = MenuItem::with_id(app, "show", "Show icanhaz", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit icanhaz", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;
            let _tray = TrayIconBuilder::with_id("icanhaz")
                .tooltip("icanhaz")
                .icon(
                    app.default_window_icon()
                        .cloned()
                        .expect("bundled default icon"),
                )
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_window(tray.app_handle());
                    }
                })
                .build(app)?;

            // Native consent surface: a freshly-parked request shows + focuses the
            // window and posts a notification. The window polls `list_pending`.
            let handle = app.handle().clone();
            let pending = PendingConsent::with_notifier(move |req: &PendingRequest| {
                show_window(&handle);
                let _ = handle
                    .notification()
                    .builder()
                    .title("icanhaz")
                    .body(format!("{} wants {}", req.requester, req.summary))
                    .show();
            });
            app.manage(pending.clone());

            // The daemon = the whole NoCap surface, gated by that consent.
            let grants = GrantStore::shared();
            app.manage(grants.clone()); // for the audit view's list_grants / revoke_grant
                                        // `$ICANHAZ_DATA_DIR`: the store, the socket and the jail
                                        // there, as `icanhazd` does with it.
            let data_dir = icanhaz_client::home::data_dir_override();
            let (pairings, hosts) = trust_stores(data_dir.as_deref());
            app.manage(pairings.clone()); // so revoke_grant can also forget the pairing
            app.manage(hosts.clone()); // for the Hosts allowlist section + gating
            let consent = Consent::Surface(pending);
            // In-app error surface (banner in the window) — so a daemon failure (e.g. a
            // port already in use) is visible instead of vanishing to stderr.
            let errors = consent::AppErrors::new();
            app.manage(errors.clone());
            let mut config = match daemon_config(data_dir.as_deref()) {
                Ok(config) => config,
                // The window still opens, and says why nothing is served.
                Err(message) => {
                    errors.push(message);
                    return Ok(());
                }
            };
            match configured_applications() {
                Ok(applications) => config.applications = applications,
                Err(message) => errors.push(message),
            }
            config.remote_applications = configured_remote_applications();
            config.succeeding_applications = configured_succeeding_applications();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // The store + configured capabilities: opened here so the
                // settings surface (list/set/remove configuration) shares them
                // with the daemon.
                let services = match &data_dir {
                    // A data directory the store will not open in is an
                    // error, as `icanhazd` makes it: running on without
                    // persistence would lose what the user grants there.
                    Some(dir) => match Services::open_in(dir, None).await {
                        Ok(services) => services,
                        Err(err) => {
                            errors.push(format!(
                                "daemon not started: open the data directory {}: {err:#}",
                                dir.display()
                            ));
                            return;
                        }
                    },
                    None => Services::open().await,
                };
                handle.manage(services.clone());
                if let Err(err) =
                    icanhaz_host::daemon::run(config, grants, pairings, hosts, consent, services)
                        .await
                {
                    errors.push(format!("daemon stopped: {err}"));
                }
            });

            // Keep the tray badge in sync from the backend, independent of the window
            // (a hidden window's JS timers get throttled, so the count could go stale).
            let tray_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let n = tray_handle.state::<PendingConsent>().list().len();
                    consent::set_tray_badge(&tray_handle, n);
                    tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
                }
            });
            Ok(())
        })
        // Close = hide to the tray, keeping the daemon resident in the background.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running icanhaz");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `$ICANHAZ_DATA_DIR` moves the tray's socket, jail and store as it
    /// moves `icanhazd`'s, and seeds no demo tree. (Assumes no
    /// `ICANHAZ_WS_UNIX` or `ICANHAZ_ROOT` in the test's environment.)
    #[test]
    fn a_data_directory_holds_the_socket_and_the_jail() {
        let dir = Path::new("/srv/icanhaz-second");
        let config = daemon_config(Some(dir)).expect("the configuration parses");
        assert_eq!(
            config.ws_unix.as_deref(),
            Some(dir.join("icanhazd.sock").as_path())
        );
        assert_eq!(config.root, dir.join("root"));
        assert!(!config.seed_demo, "a data directory is not the demo");
    }

    /// Fix round B, item 0 (`modes.md`, "Mission 8: a daemon that is
    /// gone"): the tray writes the install record through the same
    /// function as `icanhazd`, where the daemon does (beside its socket):
    /// with a data directory, `daemon.json` there, `0600`, kind `tray`,
    /// naming this process's own executable.
    #[test]
    fn the_tray_leaves_its_install_record_beside_its_socket() {
        // A temporary directory by hand: the crate has no tempfile.
        let dir = std::env::temp_dir().join(format!("icanhaz-tray-record-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a scratch directory");
        let config = daemon_config(Some(&dir)).expect("the configuration parses");
        let kind = config.install_record.expect("the tray names itself");
        assert_eq!(kind, icanhaz_host::install_record::TRAY);
        // Where `daemon::run` writes it: the socket's directory.
        let home = config
            .ws_unix
            .as_deref()
            .and_then(Path::parent)
            .expect("a socket in the data directory");
        assert_eq!(home, dir.as_path());
        icanhaz_host::install_record::write(home, kind).expect("written");
        let path = dir.join("daemon.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path)
                .expect("written")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let record: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).expect("readable")).expect("JSON");
        assert_eq!(record["kind"], "tray");
        let exe = std::env::current_exe().expect("this test's executable");
        let named = record["programs"]
            .as_array()
            .expect("a list of programs")
            .iter()
            .any(|p| p.as_str() == exe.to_str());
        assert!(named, "{record}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Without one, the tray is the user's daemon: the socket in the
    /// default home, the demo tree seeded, as before.
    #[test]
    fn without_a_data_directory_the_tray_is_the_users_daemon() {
        let config = daemon_config(None).expect("the configuration parses");
        assert_eq!(
            config.ws_unix,
            icanhaz_host::daemon::unix_socket_for(&icanhaz_host::daemon::default_data_dir())
        );
        assert!(config.seed_demo);
    }

    /// The documented ways to turn a listener off, and an address that does
    /// not parse: named, where it used to be a panic.
    #[test]
    fn a_listener_can_be_off_and_a_bad_address_is_named() {
        let with = |name: &'static str, value: &'static str| {
            config_from(None, move |n| (n == name).then(|| value.to_string()))
        };
        for off in ["none", "off", "0"] {
            assert_eq!(with("ICANHAZ_WT_BIND", off).expect("parses").wt_bind, None);
            assert_eq!(with("ICANHAZ_WS_BIND", off).expect("parses").ws_bind, None);
        }
        for name in [
            "ICANHAZ_WT_BIND",
            "ICANHAZ_REGISTRY_BIND",
            "ICANHAZ_IROH_BIND",
        ] {
            let why = with(name, "localhost")
                .map(drop)
                .expect_err("no such address");
            assert!(why.contains(name) && why.contains("localhost"), "{why}");
        }
    }

    /// The tray's hosts allowlist is strict either way: a data directory
    /// must not turn it into the headless daemon's permissive one, where
    /// any page may prompt.
    #[test]
    fn the_hosts_allowlist_is_strict_with_or_without_a_data_directory() {
        for data_dir in [None, Some(Path::new("/srv/icanhaz-second"))] {
            let (_, hosts) = trust_stores(data_dir);
            assert!(
                !hosts
                    .lock()
                    .expect("not poisoned")
                    .is_allowed("https://example.com"),
                "an unapproved page may prompt ({data_dir:?})"
            );
        }
    }
}
