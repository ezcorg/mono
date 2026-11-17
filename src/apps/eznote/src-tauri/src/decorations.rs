// SPDX-License-Identifier: AGPL-3.0-only
//! The window's title bar on Linux (m8 D4, the lead's design; the host
//! review's H4): the page's top row (the panes' heads, the theme toggle,
//! the window's controls) is the title bar, and no mode shows title text
//! unless asked to. Chosen before the window is built:
//!
//! - **client** (GNOME and its relatives, which expect an app to draw its
//!   own header bar): GTK's own frame with an empty title bar. GTK still
//!   decorates the window client-side (its shadow and its resize borders,
//!   on mutter, X11 and Wayland alike) because the window is given an
//!   empty, hidden title bar of its own (`gtk_window_set_titlebar`) before
//!   it is shown; the page draws the window controls, on the sides and in
//!   the order GTK's `gtk-decoration-layout` says, sent at start and when
//!   it changes.
//! - **plain** (anywhere else: KDE, Xfce, sway, i3, Hyprland, unknown): no
//!   frame at all (`decorations: false`); the page draws the controls as
//!   in `client`, and the window is resized from its edges by Tauri's
//!   undecorated resizing (tauri-runtime-wry's `undecorated_resizing`: a
//!   press within a few pixels of an edge of an undecorated window starts
//!   GTK's resize drag). No shadow; square corners.
//! - **system** (only when asked: `EZNOTE_DECORATIONS=system`): the
//!   compositor's own frame and title, no controls of the app's, for a
//!   person who wants their window manager's bar.
//!
//! `EZNOTE_DECORATIONS=client|plain|system` overrides the guess. macOS and
//! Windows are not touched: macOS keeps its overlay title bar
//! (`titleBarStyle: Overlay`), Windows the system's title bar.

// Only Linux reads it outside the tests (the other systems' windows are
// left as they are).
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use serde::Serialize;

/// How the window is decorated (Linux).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// GTK's frame with an empty title bar; the app draws the controls.
    Client,
    /// No frame; the app draws the controls, Tauri resizes by the edges.
    Plain,
    /// The compositor's frame and title; no controls of the app's.
    System,
}

impl Mode {
    /// Whether the page draws the window's controls in this mode.
    pub fn draws_controls(self) -> bool {
        matches!(self, Mode::Client | Mode::Plain)
    }
}

/// Desktops whose own apps draw their header bars (client-side
/// decorations), each with why it is on the list. `XDG_CURRENT_DESKTOP`
/// names them (a colon-separated list: `ubuntu:GNOME`).
pub const CLIENT_DESKTOPS: &[(&str, &str)] = &[
    ("GNOME", "mutter draws no title bar for a window that has its own (GTK's header bars are the norm), and on Wayland none at all"),
    ("Unity", "Ubuntu's GNOME-based desktops: as GNOME"),
    ("Budgie", "built on mutter's conventions: apps draw header bars"),
    ("Pantheon", "elementary's: every app draws a header bar (its close button at the start)"),
    ("COSMIC", "System76's: client-side decorations by default"),
];

/// The mode for a desktop named by `XDG_CURRENT_DESKTOP`, or the
/// `EZNOTE_DECORATIONS` override when it names one.
pub fn choose(current_desktop: Option<&str>, override_: Option<&str>) -> Mode {
    match override_
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("client") => return Mode::Client,
        Some("plain") => return Mode::Plain,
        Some("system") => return Mode::System,
        _ => {}
    }
    let named = current_desktop.unwrap_or_default();
    let client = named.split(':').any(|desktop| {
        CLIENT_DESKTOPS
            .iter()
            .any(|(name, _)| desktop.trim().eq_ignore_ascii_case(name))
    });
    if client {
        Mode::Client
    } else {
        Mode::Plain
    }
}

/// A window control the page draws.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Control {
    Minimize,
    Maximize,
    Close,
}

/// Which controls stand at the start of the row and which at its end, in
/// order.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Layout {
    pub start: Vec<Control>,
    pub end: Vec<Control>,
}

/// GTK's `gtk-decoration-layout` (`"close,minimize,maximize:"`,
/// `"menu:minimize,maximize,close"`): the buttons before the colon go at
/// the start, after it at the end. `menu`, `appmenu`, `icon` and `spacer`
/// are not drawn (the app has no window menu or icon in its row), nor is
/// any name GTK may add later; a control named twice is drawn once. With
/// no colon, everything is at the start (GTK's reading).
pub fn parse_layout(layout: &str) -> Layout {
    let (start, end) = layout.split_once(':').unwrap_or((layout, ""));
    let mut seen = Vec::new();
    let mut side = |names: &str| -> Vec<Control> {
        names
            .split(',')
            .filter_map(|name| match name.trim() {
                "minimize" => Some(Control::Minimize),
                "maximize" => Some(Control::Maximize),
                "close" => Some(Control::Close),
                _ => None,
            })
            .filter(|control| {
                let first = !seen.contains(control);
                seen.push(*control);
                first
            })
            .collect()
    };
    let start = side(start);
    let end = side(end);
    Layout { start, end }
}

/// GTK's own default for `gtk-decoration-layout`, what it draws when the
/// setting is not set: minimize, maximize and close at the end.
pub const GTK_DEFAULT_LAYOUT: &str = "menu:minimize,maximize,close";

/// The controls for GTK's setting as read (`None`: not set, GTK's own
/// default), at start and on every change alike (critique C+D 7).
pub fn layout_or_default(setting: Option<&str>) -> Layout {
    parse_layout(setting.unwrap_or(GTK_DEFAULT_LAYOUT))
}

/// What the page is told before its first paint: the mode (a class on the
/// root, `is-linux-client` / `is-linux-server`) and the controls.
#[derive(Debug, Clone, Serialize)]
pub struct PageDecorations {
    pub mode: Mode,
    pub layout: Layout,
}

/// The event that tells a page the layout changed (GNOME Tweaks).
pub const LAYOUT_CHANGED: &str = "eznote://decoration-layout";

/// The script that runs in the page before anything of it: the root's
/// class and the decorations, so nothing jumps when the page draws.
pub fn initialization_script(decorations: &PageDecorations) -> String {
    let json = serde_json::to_string(decorations).expect("plain data serializes");
    let class = match decorations.mode {
        Mode::Client => "is-linux-client",
        Mode::Plain => "is-linux-plain",
        Mode::System => "is-linux-system",
    };
    format!(
        "window.__EZNOTE_DECORATIONS__ = {json}; \
         document.documentElement.classList.add({class:?});"
    )
}

#[cfg(target_os = "linux")]
mod gtk_side {
    use super::*;
    use gtk::prelude::*;

    /// GTK's decoration layout now (its own default when not set).
    pub fn current_layout() -> Layout {
        let setting = gtk::Settings::default()
            .and_then(|settings| settings.gtk_decoration_layout())
            .map(|layout| layout.to_string());
        layout_or_default(setting.as_deref())
    }

    /// `f` called with the layout whenever GTK's changes.
    pub fn on_layout_change(f: impl Fn(Layout) + 'static) {
        if let Some(settings) = gtk::Settings::default() {
            settings.connect_gtk_decoration_layout_notify(move |settings| {
                let setting = settings
                    .gtk_decoration_layout()
                    .map(|layout| layout.to_string());
                f(layout_or_default(setting.as_deref()));
            });
        }
    }

    /// The window decorated by GTK with an empty title bar: GTK then draws
    /// its client-side frame (shadow, resize borders) and no title or
    /// buttons. Done before the window is first shown (GTK refuses a title
    /// bar on a realized window): false if it was too late.
    pub fn hide_titlebar(window: &gtk::ApplicationWindow) -> bool {
        if window.is_realized() {
            return false;
        }
        let empty = gtk::Box::new(gtk::Orientation::Horizontal, 0);
        // Never shown: no height, nothing drawn, the frame kept.
        empty.set_no_show_all(true);
        window.set_titlebar(Some(&empty));
        true
    }
}

#[cfg(target_os = "linux")]
pub use gtk_side::{current_layout, hide_titlebar, on_layout_change};

#[cfg(test)]
mod tests {
    use super::*;
    use Control::*;

    #[test]
    fn reads_the_decoration_layouts_desktops_ship() {
        let cases: &[(&str, &[Control], &[Control])] = &[
            // GNOME's default (`appmenu` has no button here).
            ("appmenu:close", &[], &[Close]),
            // Ubuntu's.
            (
                "menu:minimize,maximize,close",
                &[],
                &[Minimize, Maximize, Close],
            ),
            // elementary's: close at the start.
            ("close:maximize", &[Close], &[Maximize]),
            // All at the start (a macOS-like Tweaks choice).
            (
                "close,minimize,maximize:",
                &[Close, Minimize, Maximize],
                &[],
            ),
            (
                "close,minimize,maximize:menu",
                &[Close, Minimize, Maximize],
                &[],
            ),
            // None at all.
            (":", &[], &[]),
            ("", &[], &[]),
            // `icon`, `spacer` and names GTK may add later are not drawn.
            (
                "icon,spacer:minimize,frobnicate,close",
                &[],
                &[Minimize, Close],
            ),
            // Spaces, and a control named twice drawn once.
            (" close : close , maximize ", &[Close], &[Maximize]),
            // No colon: GTK reads it as the start.
            ("close", &[Close], &[]),
        ];
        for (layout, start, end) in cases {
            assert_eq!(
                parse_layout(layout),
                Layout {
                    start: start.to_vec(),
                    end: end.to_vec()
                },
                "{layout:?}"
            );
        }
    }

    #[test]
    fn reads_a_missing_setting_as_gtks_own_default_everywhere() {
        // Critique C+D 7: the start read a missing setting as GNOME's
        // `appmenu:close`, the change as `""` (no controls, no close).
        // One function now, at start and on change.
        let cases: &[(Option<&str>, &[Control], &[Control])] = &[
            (None, &[], &[Minimize, Maximize, Close]),
            (Some("appmenu:close"), &[], &[Close]),
            // Set, and empty: no controls, as GTK reads it.
            (Some(""), &[], &[]),
            (Some(":"), &[], &[]),
        ];
        for (setting, start, end) in cases {
            assert_eq!(
                layout_or_default(*setting),
                Layout {
                    start: start.to_vec(),
                    end: end.to_vec()
                },
                "{setting:?}"
            );
        }
    }

    #[test]
    fn chooses_client_for_the_header_bar_desktops_and_plain_otherwise() {
        assert_eq!(choose(Some("GNOME"), None), Mode::Client);
        assert_eq!(choose(Some("ubuntu:GNOME"), None), Mode::Client);
        assert_eq!(choose(Some("Pantheon"), None), Mode::Client);
        assert_eq!(choose(Some("Budgie:GNOME"), None), Mode::Client);
        assert_eq!(choose(Some("COSMIC"), None), Mode::Client);
        assert_eq!(choose(Some("unity"), None), Mode::Client);
        // Anywhere else no title text either: no frame, the app's own
        // controls and resize edges (host review H4).
        for other in ["KDE", "XFCE", "sway", "i3", "Hyprland", "LXQt", ""] {
            assert_eq!(choose(Some(other), None), Mode::Plain, "{other}");
        }
        assert_eq!(choose(None, None), Mode::Plain);
        // The overrides; `system` is the one way to the compositor's own
        // frame and title. Anything else is no override.
        assert_eq!(choose(Some("KDE"), Some("client")), Mode::Client);
        assert_eq!(choose(Some("GNOME"), Some("Plain")), Mode::Plain);
        assert_eq!(choose(Some("GNOME"), Some("system")), Mode::System);
        assert_eq!(choose(Some("KDE"), Some(" SYSTEM ")), Mode::System);
        assert_eq!(choose(Some("GNOME"), Some("server")), Mode::Client);
        assert_eq!(choose(Some("KDE"), Some("maybe")), Mode::Plain);
    }

    #[test]
    fn draws_controls_in_client_and_plain_only() {
        assert!(Mode::Client.draws_controls());
        assert!(Mode::Plain.draws_controls());
        assert!(!Mode::System.draws_controls());
    }

    #[test]
    fn tells_the_page_before_it_draws() {
        let script = initialization_script(&PageDecorations {
            mode: Mode::Client,
            layout: parse_layout("appmenu:minimize,close"),
        });
        assert!(script.contains("\"is-linux-client\""));
        let plain = initialization_script(&PageDecorations {
            mode: Mode::Plain,
            layout: Layout::default(),
        });
        assert!(plain.contains("\"is-linux-plain\""));
        assert!(plain.contains(r#""mode":"plain""#));
        assert!(script.contains(r#""layout":{"start":[],"end":["minimize","close"]}"#));
        assert!(script.contains(r#""mode":"client""#));
    }
}
