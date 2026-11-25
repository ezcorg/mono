// SPDX-License-Identifier: AGPL-3.0-only
//! The window's title bar on Linux (m8 D4; m9 E1): the page's top row (the
//! panes' heads, the theme toggle, the window's controls where the app draws
//! them) is the title bar, and no mode shows title text unless asked to.
//! Chosen before the window is built:
//!
//! - **client** (GNOME and its relatives, which expect an app to draw its
//!   own header bar): GTK's own frame with an empty title bar. GTK still
//!   decorates the window client-side (its shadow and its resize borders,
//!   on mutter, X11 and Wayland alike) because the window is given an
//!   empty, hidden title bar of its own (`gtk_window_set_titlebar`) before
//!   it is shown; the page draws the window controls, on the sides and in
//!   the order GTK's `gtk-decoration-layout` says, sent at start and when
//!   it changes.
//! - **plain** (stacking desktops that are not GNOME's: KDE, Xfce, labwc,
//!   unknown): no frame at all (`decorations: false`); the page draws the
//!   controls as in `client`, and the window is resized from its edges by
//!   Tauri's undecorated resizing (tauri-runtime-wry's
//!   `undecorated_resizing`: a press within a few pixels of an edge of an
//!   undecorated window starts GTK's resize drag). No shadow; square
//!   corners.
//! - **bare** (tiling compositors: Hyprland, sway, i3, niri, …): no frame
//!   and no controls (a tiled window is closed, sized and moved by the
//!   compositor's keys), and no edge resizing of the app's either (see
//!   `detach_edge_resizing`). The row keeps its tabs and the theme toggle.
//! - **system** (only when asked): the compositor's own frame and title, no
//!   controls of the app's, for a person who wants their window manager's
//!   bar. (On Wayland GTK 3 asks the compositor for no frame, and the frame
//!   is a GTK header bar tao puts on every Wayland window, its buttons
//!   fixed at minimize, maximize and close.)
//!
//! The guess is overridden by `eznote --decorations <mode>` (for one run of
//! the app: a launcher's command line or a key binding keeps it) and by
//! `EZNOTE_DECORATIONS=<mode>` (for a session: a compositor's `env` line);
//! the command line wins over the variable, being the nearer and the more
//! deliberate of the two. macOS and Windows are not touched: macOS keeps its
//! overlay title bar (`titleBarStyle: Overlay`), Windows the system's title
//! bar.

// Only Linux reads it outside the tests (the other systems' windows are
// left as they are).
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::str::FromStr;

use serde::Serialize;

/// How the window is decorated (Linux).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// GTK's frame with an empty title bar; the app draws the controls.
    Client,
    /// No frame; the app draws the controls, Tauri resizes by the edges.
    Plain,
    // The compositor sizes it (tiled: by its layout; floating: by its own
    // binding, a modifier and a drag, or Hyprland's `resize_on_border`);
    // an edge of the app's would only take presses from the scrollbar and
    // the row's ends (`detach_edge_resizing`). (Not in the doc comment:
    // clap prints that in `--help`.)
    /// No frame, no controls, no edge resizing: the compositor's window.
    Bare,
    /// The compositor's frame and title; no controls of the app's.
    System,
}

impl Mode {
    /// Every mode, in the order the help and the README name them.
    pub const ALL: [Mode; 4] = [Mode::Client, Mode::Plain, Mode::Bare, Mode::System];

    /// The mode's name, as the override and the page's class spell it.
    pub fn name(self) -> &'static str {
        match self {
            Mode::Client => "client",
            Mode::Plain => "plain",
            Mode::Bare => "bare",
            Mode::System => "system",
        }
    }

    /// Whether the page draws the window's controls in this mode.
    pub fn draws_controls(self) -> bool {
        matches!(self, Mode::Client | Mode::Plain)
    }
}

/// A mode's name, without regard to case or surrounding spaces.
impl FromStr for Mode {
    type Err = ();

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        let name = name.trim();
        Mode::ALL
            .into_iter()
            .find(|mode| mode.name().eq_ignore_ascii_case(name))
            .ok_or(())
    }
}

// ==============================================================================
// Which mode a session gets
// ==============================================================================

/// Desktops `XDG_CURRENT_DESKTOP` names (a colon-separated list, in order of
/// preference: `ubuntu:GNOME`, `Hyprland:wlroots`), each with its mode and
/// why. The first name in the list that is here decides; a desktop not here
/// is `plain`. The `plain` rows are here to say they were decided, not
/// forgotten.
pub const DESKTOPS: &[(&str, Mode, &str)] = &[
    ("GNOME", Mode::Client, "mutter draws no title bar for a window that has its own (GTK's header bars are the norm), and on Wayland none at all"),
    ("Unity", Mode::Client, "Ubuntu's GNOME-based desktops: as GNOME"),
    ("Budgie", Mode::Client, "built on mutter's conventions: apps draw header bars"),
    ("Pantheon", Mode::Client, "elementary's: every app draws a header bar (its close button at the start)"),
    ("COSMIC", Mode::Client, "System76's: client-side decorations by default (its tiling is a toggle, its windows keep their header bars)"),
    ("Hyprland", Mode::Bare, "a tiling Wayland compositor: windows are tiled by default, closed and moved by its keys; it draws no buttons and needs none"),
    ("sway", Mode::Bare, "i3's Wayland twin: tiled by default, managed from the keyboard"),
    ("river", Mode::Bare, "a tiling Wayland compositor (its layout is a separate program)"),
    ("niri", Mode::Bare, "a scrollable-tiling Wayland compositor: every window is a column"),
    ("i3", Mode::Bare, "the X11 tiling window manager: tiled by default, managed from the keyboard"),
    ("bspwm", Mode::Bare, "an X11 tiling window manager (binary space partitioning), driven by sxhkd's keys"),
    ("dwm", Mode::Bare, "suckless's dynamic tiling window manager for X11"),
    ("dwl", Mode::Bare, "dwm for Wayland"),
    ("awesome", Mode::Bare, "a dynamic window manager: its default configuration floats windows but draws its own title bar, with its buttons, around each (the app's would be a second set), and resizes by a modifier and a drag"),
    ("xmonad", Mode::Bare, "a tiling window manager for X11, configured in Haskell; no title bars"),
    ("qtile", Mode::Bare, "a tiling window manager (X11 and Wayland) configured in Python"),
    ("herbstluftwm", Mode::Bare, "a manual tiling window manager for X11"),
    ("KDE", Mode::Plain, "a stacking desktop: windows float and are resized by their edges, so the app's own controls and edges stay"),
    ("XFCE", Mode::Plain, "a stacking desktop, as KDE"),
    ("labwc", Mode::Plain, "a stacking Wayland compositor (openbox-like), not a tiling one: windows float and need their controls"),
    ("wayfire", Mode::Plain, "a stacking Wayland compositor; its tiling is an optional plugin"),
];

/// What a bare window-manager session sets when it sets no
/// `XDG_CURRENT_DESKTOP` (started from a TTY, or by a display manager that
/// does not export it): each variable is the compositor's own IPC socket or
/// instance, set for every process it starts. Read only when
/// `XDG_CURRENT_DESKTOP` is empty or unset, so a nested session (sway run
/// inside GNOME) is judged by the desktop it says it is.
pub const SESSION_HINTS: &[(&str, &str)] = &[
    ("HYPRLAND_INSTANCE_SIGNATURE", "Hyprland"),
    ("SWAYSOCK", "sway"),
    // sway sets it too, for i3's tools: tiling either way.
    ("I3SOCK", "i3"),
    ("NIRI_SOCKET", "niri"),
];

/// What the choice is made from.
#[derive(Debug, Clone, Copy, Default)]
pub struct Session<'a> {
    /// `eznote --decorations <mode>` (clap has refused a name that is not
    /// a mode already).
    pub flag: Option<Mode>,
    /// `EZNOTE_DECORATIONS`, as set.
    pub env_override: Option<&'a str>,
    /// `XDG_CURRENT_DESKTOP`, as set.
    pub current_desktop: Option<&'a str>,
    /// `XDG_SESSION_DESKTOP` and `DESKTOP_SESSION`, as set: what a display
    /// manager names the session it started (the second sometimes as the
    /// path of its session file), read when no desktop is current.
    pub session_desktop: Option<&'a str>,
    pub desktop_session: Option<&'a str>,
    /// The variables of `SESSION_HINTS` that are set and not empty.
    pub hints: &'a [&'a str],
}

/// The mode, why it was chosen (said on standard error once), and an
/// override that named no mode (said with it, and ignored).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub mode: Mode,
    pub why: String,
    pub ignored: Option<String>,
}

/// The mode for this session: the command line's, else the variable's,
/// else the desktop's (`DESKTOPS`), else a hint's (`SESSION_HINTS`), else
/// `plain`.
pub fn choose(session: &Session<'_>) -> Choice {
    let mut ignored = None;
    let decided = |mode: Mode, why: String, ignored: Option<String>| Choice { mode, why, ignored };
    if let Some(mode) = session.flag {
        return decided(mode, "--decorations".into(), None);
    }
    if let Some(value) = session
        .env_override
        .filter(|value| !value.trim().is_empty())
    {
        match value.parse::<Mode>() {
            Ok(mode) => return decided(mode, "EZNOTE_DECORATIONS".into(), None),
            Err(()) => {
                let names: Vec<&str> = Mode::ALL.iter().map(|mode| mode.name()).collect();
                ignored = Some(format!(
                    "EZNOTE_DECORATIONS={value:?} is not a mode ({}): ignored",
                    names.join(", ")
                ))
            }
        }
    }
    let named = session.current_desktop.unwrap_or_default();
    for desktop in named.split(':').map(str::trim) {
        if let Some((name, mode, _)) = DESKTOPS
            .iter()
            .find(|(name, _, _)| desktop.eq_ignore_ascii_case(name))
        {
            return decided(*mode, format!("XDG_CURRENT_DESKTOP names {name}"), ignored);
        }
    }
    if named.trim().is_empty() {
        // The session's own name (m100 H3), its last path component: a
        // display manager that sets no `XDG_CURRENT_DESKTOP` still names
        // the session it started. Before the hints, which only the
        // compositors that have a socket set. (From `startx` or a TTY none
        // of these is set: such a session is `plain` but for the override.)
        for (variable, value) in [
            ("XDG_SESSION_DESKTOP", session.session_desktop),
            ("DESKTOP_SESSION", session.desktop_session),
        ] {
            let Some(value) = value.map(str::trim).filter(|v| !v.is_empty()) else {
                continue;
            };
            let value = value.rsplit('/').next().unwrap_or(value);
            if let Some((name, mode, _)) = DESKTOPS
                .iter()
                .find(|(name, _, _)| value.eq_ignore_ascii_case(name))
            {
                return decided(
                    *mode,
                    format!("XDG_CURRENT_DESKTOP is empty and {variable} names {name}"),
                    ignored,
                );
            }
        }
        if let Some((hint, _)) = SESSION_HINTS
            .iter()
            .find(|(hint, _)| session.hints.contains(hint))
        {
            return decided(
                Mode::Bare,
                format!("XDG_CURRENT_DESKTOP is empty and {hint} is set"),
                ignored,
            );
        }
        return decided(Mode::Plain, "no desktop named".into(), ignored);
    }
    decided(
        Mode::Plain,
        format!("XDG_CURRENT_DESKTOP={named:?} is not a tiling or header-bar desktop"),
        ignored,
    )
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

/// Where GTK's `gtk-decoration-layout` came from, as far as `plain` cares.
///
/// On Wayland GTK 3 reads the setting from GSettings, the GNOME key
/// `org.gnome.desktop.wm.preferences button-layout`
/// (`gdk/wayland/gdkscreen-wayland.c`, its `translations` table), whatever
/// the desktop; the key's schema default is `appmenu:close`, and a distro's
/// own default may apply to its desktop only (GLib's per-desktop overrides,
/// `[schema:desktop]`, matched against `XDG_CURRENT_DESKTOP`: Ubuntu's
/// three buttons are `:ubuntu`'s). On X11 it reads XSETTINGS
/// (`Gtk/DecorationLayout`, from the desktop's settings daemon), else its
/// own default, all three at the end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LayoutSource {
    /// X11, or a GSettings value someone set (GNOME Tweaks, KDE's GTK
    /// settings module, `gsettings set`): a choice made for this session.
    Chosen,
    /// Wayland, and the GNOME key at its default (or no schema at all):
    /// GNOME's choice, made for GNOME, read outside it.
    GnomeDefault,
}

/// The controls a mode draws, from GTK's setting and where it came from.
/// `client` follows GTK's setting as read (on GNOME's desktops the GNOME
/// key is the desktop's own). `plain` (not GNOME) follows it where it was
/// chosen for this session, and otherwise draws GTK's own default, all
/// three at the end, as an X11 session with no settings daemon does: a
/// stacking window needs its minimize and maximize. `bare` and `system`
/// draw none.
pub fn layout_for(mode: Mode, setting: Option<&str>, source: LayoutSource) -> Layout {
    if !mode.draws_controls() {
        return Layout::default();
    }
    match (mode, source) {
        (Mode::Plain, LayoutSource::GnomeDefault) => parse_layout(GTK_DEFAULT_LAYOUT),
        _ => layout_or_default(setting),
    }
}

/// What the page is told before its first paint: the mode (a class on the
/// root, `is-linux-client`, `is-linux-plain`, `is-linux-bare`,
/// `is-linux-system`) and the controls.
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
    let class = format!("is-linux-{}", decorations.mode.name());
    format!(
        "window.__EZNOTE_DECORATIONS__ = {json}; \
         document.documentElement.classList.add({class:?});"
    )
}

/// The app's mode, chosen once, at the first launch, from its command line
/// and its environment: every window it opens has it (the app stays
/// resident when its window closes, so a later `eznote --decorations …`
/// reaches a running app, which says it keeps its mode).
static CHOSEN: std::sync::OnceLock<Choice> = std::sync::OnceLock::new();

/// Choose the mode (the first call decides; `flag` is the first launch's
/// `--decorations`), and say once on standard error what was chosen and
/// why, and an override that was ignored.
///
/// TODO: a setting in the app as a third override (the mode was asked
/// for one where it fits). Not now: the mode is needed before the first
/// window and the vault it shows exist, and a vault's `.settings/` follows
/// it to other machines, whose desktops differ. It would take an app-wide
/// settings file of the Rust side's (the platform's config folder), read
/// here before the flag and the variable are weighed, and a page to edit
/// it; the mode would still apply from the next start.
pub fn chosen(flag: Option<Mode>) -> &'static Choice {
    CHOSEN.get_or_init(|| {
        let set = |name: &str| std::env::var_os(name).is_some_and(|value| !value.is_empty());
        let hints: Vec<&str> = SESSION_HINTS
            .iter()
            .map(|(hint, _)| *hint)
            .filter(|hint| set(hint))
            .collect();
        let desktop = std::env::var("XDG_CURRENT_DESKTOP").ok();
        let session_desktop = std::env::var("XDG_SESSION_DESKTOP").ok();
        let desktop_session = std::env::var("DESKTOP_SESSION").ok();
        let wanted = std::env::var("EZNOTE_DECORATIONS").ok();
        let choice = choose(&Session {
            flag,
            env_override: wanted.as_deref(),
            current_desktop: desktop.as_deref(),
            session_desktop: session_desktop.as_deref(),
            desktop_session: desktop_session.as_deref(),
            hints: &hints,
        });
        if let Some(ignored) = &choice.ignored {
            eprintln!("eznote: {ignored}");
        }
        choice
    })
}

#[cfg(target_os = "linux")]
mod gtk_side {
    use super::*;
    use gtk::gdk::prelude::*;
    use gtk::prelude::*;

    /// GTK's decoration layout now, as `mode` draws it.
    ///
    /// GTK answers on its main thread alone, and panics elsewhere ("GTK may
    /// only be used from the main thread"). The first window is opened
    /// there; a second launch's is opened from the thread the
    /// single-instance plugin hears the session bus on, where this read
    /// took that thread down and no window opened. So off the main thread
    /// the setting is asked for *on* it and waited for a moment; with no
    /// answer (the main loop is busy, or gone) the layout is the default.
    pub fn current_layout(mode: Mode) -> Layout {
        fn read(mode: Mode) -> Layout {
            let setting = gtk::Settings::default()
                .and_then(|settings| settings.gtk_decoration_layout())
                .map(|layout| layout.to_string());
            layout_for(mode, setting.as_deref(), layout_source())
        }
        if gtk::is_initialized_main_thread() {
            return read(mode);
        }
        let (answer, heard) = std::sync::mpsc::channel();
        gtk::glib::MainContext::default().invoke(move || {
            let _ = answer.send(read(mode));
        });
        heard
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap_or_else(|_| layout_or_default(None))
    }

    /// `f` called with the layout `mode` draws whenever GTK's changes.
    pub fn on_layout_change(mode: Mode, f: impl Fn(Layout) + 'static) {
        if let Some(settings) = gtk::Settings::default() {
            settings.connect_gtk_decoration_layout_notify(move |settings| {
                let setting = settings
                    .gtk_decoration_layout()
                    .map(|layout| layout.to_string());
                f(layout_for(mode, setting.as_deref(), layout_source()));
            });
        }
    }

    /// The GNOME schema GTK reads the layout from on Wayland.
    const WM_PREFERENCES: &str = "org.gnome.desktop.wm.preferences";

    /// Where GTK's layout came from now (`LayoutSource`).
    pub fn layout_source() -> LayoutSource {
        let wayland =
            gtk::gdk::Display::default().is_some_and(|display| display.backend().is_wayland());
        if !wayland {
            return LayoutSource::Chosen;
        }
        // No schema: GTK reads its own stand-in (`menu:close`, or its
        // default when it found no GNOME schema at all); nobody's choice.
        let Some(schema) = gtk::gio::SettingsSchemaSource::default()
            .and_then(|source| source.lookup(WM_PREFERENCES, true))
        else {
            return LayoutSource::GnomeDefault;
        };
        if !schema.has_key("button-layout") {
            return LayoutSource::GnomeDefault;
        }
        let settings =
            gtk::gio::Settings::new_full(&schema, None::<&gtk::gio::SettingsBackend>, None);
        // A value set in the user's database (dconf) is a choice; the
        // schema's default, or a distro's override of it, is not.
        if settings.user_value("button-layout").is_some() {
            LayoutSource::Chosen
        } else {
            LayoutSource::GnomeDefault
        }
    }

    /// Take Tauri's undecorated resizing off a window's web view (`bare`).
    ///
    /// tauri-runtime-wry (2.10, `undecorated_resizing.rs`) connects a
    /// `button-press-event` and a `touch-event` handler to every window's
    /// web view: a press within 5px (times the scale) of an edge of an
    /// undecorated window starts GTK's resize drag. In a tiling session
    /// that fights the compositor: a tiled window's size is its layout's
    /// (sway's `handle_request_resize` acts for a floating window only),
    /// and GDK drops its own grab of the press on asking
    /// (`gdk_seat_ungrab` in `gdk_wayland_window_begin_resize_drag`), all
    /// for a press on the scrollbar's outer pixels or a tab's top. A
    /// floating window is resized by the compositor's own binding.
    ///
    /// Tauri has no switch for it, nor does it keep the handlers' ids, so
    /// they are found by connection order: wry's handler for the back and
    /// forward mouse buttons (`synthetic_mouse_events.rs`) is connected
    /// when the web view is made, Tauri's right after it is built, and
    /// nothing else connects either signal on it (WebKit's own handling is
    /// its class's, not a connected handler). Found in any other shape (a
    /// Tauri upgrade), nothing is taken off and the reason is returned.
    /// The versions the handlers' shape was read from, and the ones this
    /// build locks (build.rs reads `Cargo.lock`). A build of others leaves
    /// the handlers alone and says so: a release that reordered handlers
    /// but kept their counts would otherwise lose the wrong one silently.
    /// TODO: at each bump of tauri-runtime-wry or wry, read
    /// `undecorated_resizing.rs` and `synthetic_mouse_events.rs` again and
    /// move these.
    pub const READ_FROM: [(&str, &str, &str); 2] = [
        (
            "tauri-runtime-wry",
            "2.10.1",
            env!("EZNOTE_LOCKED_TAURI_RUNTIME_WRY"),
        ),
        ("wry", "0.54.0", env!("EZNOTE_LOCKED_WRY")),
    ];

    /// What was taken off: each signal's handler ids in connection order,
    /// and the one disconnected (for `--verbose`).
    pub type Detached = Vec<(&'static str, Vec<std::ffi::c_ulong>, std::ffi::c_ulong)>;

    pub fn detach_edge_resizing(webview: &webkit2gtk::WebView) -> Result<Detached, String> {
        for (package, read, locked) in READ_FROM {
            if read != locked {
                return Err(format!(
                    "its handlers were read from {package} {read}, and this build has {locked}"
                ));
            }
        }
        use gtk::glib::{
            gobject_ffi, subclass::SignalId, translate::IntoGlib, ObjectType, StaticType,
        };
        let instance = webview.as_ptr() as *mut gobject_ffi::GObject;
        // The handlers connected to `signal` on the web view, in the order
        // they were connected.
        let handlers = |signal: &str| -> Result<Vec<std::ffi::c_ulong>, String> {
            let id = SignalId::lookup(signal, gtk::Widget::static_type())
                .ok_or_else(|| format!("GTK has no `{signal}` signal"))?
                .into_glib();
            let mut found = Vec::new();
            // SAFETY: `instance` is a live GObject (the web view, borrowed
            // for the call) and `id` one of its class's signals; handlers
            // are only matched by signal, blocked so the next search finds
            // the next one, and unblocked again, on the main thread that
            // owns the widget (`with_webview` runs there).
            unsafe {
                let unblocked =
                    gobject_ffi::G_SIGNAL_MATCH_ID | gobject_ffi::G_SIGNAL_MATCH_UNBLOCKED;
                loop {
                    let handler = gobject_ffi::g_signal_handler_find(
                        instance,
                        unblocked,
                        id,
                        0,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                    );
                    if handler == 0 {
                        break;
                    }
                    gobject_ffi::g_signal_handler_block(instance, handler);
                    found.push(handler);
                }
                for handler in &found {
                    gobject_ffi::g_signal_handler_unblock(instance, *handler);
                }
            }
            Ok(found)
        };
        // Each signal, and how many handlers precede Tauri's on it: both
        // checked before either is touched.
        let mut tauris = Vec::new();
        let mut detached: Detached = Vec::new();
        for (signal, before) in [("button-press-event", 1), ("touch-event", 0)] {
            let found = handlers(signal)?;
            if found.len() != before + 1 {
                return Err(format!(
                    "the web view has {} `{signal}` handlers where Tauri's edge resizing makes {}",
                    found.len(),
                    before + 1
                ));
            }
            tauris.push(found[before]);
            detached.push((signal, found.clone(), found[before]));
        }
        for handler in tauris {
            // SAFETY: a handler id found on `instance` just now.
            unsafe { gobject_ffi::g_signal_handler_disconnect(instance, handler) };
        }
        Ok(detached)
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
pub use gtk_side::{current_layout, detach_edge_resizing, hide_titlebar, on_layout_change};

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

    /// The mode for a session with this desktop, these hints and these
    /// overrides.
    fn mode(desktop: Option<&str>, hints: &[&str], env: Option<&str>, flag: Option<Mode>) -> Mode {
        choose(&Session {
            flag,
            env_override: env,
            current_desktop: desktop,
            hints,
            ..Session::default()
        })
        .mode
    }

    #[test]
    fn chooses_each_listed_desktop_by_its_row_in_any_case_and_in_a_list() {
        for (name, want, _) in DESKTOPS {
            for spelled in [
                name.to_string(),
                name.to_ascii_lowercase(),
                name.to_ascii_uppercase(),
            ] {
                assert_eq!(mode(Some(&spelled), &[], None, None), *want, "{spelled}");
                // In a list, after a name the table does not know (Ubuntu's
                // `ubuntu:GNOME`), and before one (`Hyprland:wlroots`).
                assert_eq!(
                    mode(Some(&format!("ubuntu:{spelled}")), &[], None, None),
                    *want,
                    "ubuntu:{spelled}"
                );
                assert_eq!(
                    mode(Some(&format!("{spelled}:wlroots")), &[], None, None),
                    *want,
                    "{spelled}:wlroots"
                );
            }
        }
        // Hyprland, as it sets the variable.
        assert_eq!(mode(Some("Hyprland"), &[], None, None), Mode::Bare);
        assert_eq!(mode(Some("Hyprland:wlroots"), &[], None, None), Mode::Bare);
        assert_eq!(mode(Some(" sway "), &[], None, None), Mode::Bare);
        assert_eq!(mode(Some("ubuntu:GNOME"), &[], None, None), Mode::Client);
        // The first known name in the list decides.
        assert_eq!(mode(Some("GNOME:sway"), &[], None, None), Mode::Client);
        assert_eq!(mode(Some("sway:GNOME"), &[], None, None), Mode::Bare);
        // labwc stacks: decided `plain`, with a reason in the table.
        assert_eq!(mode(Some("labwc:wlroots"), &[], None, None), Mode::Plain);
        // Not in the table: `plain`.
        for other in ["LXQt", "openbox", "MATE", "X-Cinnamon", "wlroots"] {
            assert_eq!(mode(Some(other), &[], None, None), Mode::Plain, "{other}");
        }
    }

    #[test]
    fn reads_the_session_hints_only_when_no_desktop_is_named() {
        for (hint, desktop) in SESSION_HINTS {
            for empty in [None, Some(""), Some("  ")] {
                assert_eq!(mode(empty, &[hint], None, None), Mode::Bare, "{hint}");
            }
            // Each hint's compositor is a tiling one in the table too.
            assert_eq!(
                DESKTOPS
                    .iter()
                    .find(|row| row.0 == *desktop)
                    .map(|row| row.1),
                Some(Mode::Bare),
                "{desktop}"
            );
            // A named desktop is believed over a hint (sway nested in GNOME).
            assert_eq!(
                mode(Some("GNOME"), &[hint], None, None),
                Mode::Client,
                "{hint}"
            );
            assert_eq!(
                mode(Some("KDE"), &[hint], None, None),
                Mode::Plain,
                "{hint}"
            );
        }
        // No desktop, no hint.
        assert_eq!(mode(None, &[], None, None), Mode::Plain);
        let why = choose(&Session {
            hints: &["SWAYSOCK"],
            ..Session::default()
        })
        .why;
        assert_eq!(why, "XDG_CURRENT_DESKTOP is empty and SWAYSOCK is set");
    }

    /// m100 H3: a session a display manager starts without
    /// `XDG_CURRENT_DESKTOP` (river, dwl, bspwm, dwm, xmonad, herbstluftwm
    /// sessions often are) says what it is in `XDG_SESSION_DESKTOP` or
    /// `DESKTOP_SESSION` (sometimes a path to its session file): read
    /// against the table, before the socket hints.
    #[test]
    fn reads_the_session_desktop_names_when_no_desktop_is_current() {
        let with = |current: Option<&str>,
                    session_desktop: Option<&str>,
                    desktop_session: Option<&str>| {
            choose(&Session {
                current_desktop: current,
                session_desktop,
                desktop_session,
                ..Session::default()
            })
        };
        for wm in [
            "river",
            "dwl",
            "bspwm",
            "dwm",
            "xmonad",
            "herbstluftwm",
            "Hyprland",
        ] {
            assert_eq!(
                with(None, Some(wm), None).mode,
                Mode::Bare,
                "XDG_SESSION_DESKTOP={wm}"
            );
            assert_eq!(
                with(Some(""), None, Some(wm)).mode,
                Mode::Bare,
                "DESKTOP_SESSION={wm}"
            );
            // Lower case, and as a path to the session file.
            let lower = wm.to_ascii_lowercase();
            assert_eq!(with(None, None, Some(&lower)).mode, Mode::Bare, "{lower}");
            let path = format!("/usr/share/xsessions/{lower}");
            assert_eq!(with(None, None, Some(&path)).mode, Mode::Bare, "{path}");
        }
        assert_eq!(
            with(None, Some("river"), None).why,
            "XDG_CURRENT_DESKTOP is empty and XDG_SESSION_DESKTOP names river"
        );
        // `XDG_SESSION_DESKTOP` before `DESKTOP_SESSION`; a stacking one is
        // `plain`; one not in the table falls through to the hints.
        assert_eq!(with(None, Some("KDE"), Some("sway")).mode, Mode::Plain);
        assert_eq!(with(None, Some("frobwm"), Some("sway")).mode, Mode::Bare);
        let hinted = choose(&Session {
            session_desktop: Some("frobwm"),
            hints: &["SWAYSOCK"],
            ..Session::default()
        });
        assert_eq!(hinted.mode, Mode::Bare);
        // A current desktop is believed over both.
        assert_eq!(
            with(Some("GNOME"), Some("river"), Some("river")).mode,
            Mode::Client
        );
        assert_eq!(with(None, None, None).mode, Mode::Plain);
    }

    /// m100 H6: the handlers' shape is read from the versions this build
    /// locks; a bump fails here first (and leaves the handlers alone at run
    /// time) until the shape is read again.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_handlers_shape_was_read_from_the_locked_versions() {
        for (package, read, locked) in gtk_side::READ_FROM {
            assert_eq!(
                read, locked,
                "{package}: read the handlers again (decorations.rs, `detach_edge_resizing`)"
            );
        }
    }

    /// m100 H4: the first call decides for the app, whatever a later one
    /// passes (`run` makes the first, with the launch's flag, before the
    /// single-instance plugin can serve a second launch). The only test
    /// that touches `CHOSEN`: it is the process's.
    #[test]
    fn the_first_choice_is_the_apps() {
        assert_eq!(chosen(Some(Mode::Bare)).mode, Mode::Bare);
        assert_eq!(chosen(None).mode, Mode::Bare);
        assert_eq!(chosen(Some(Mode::Client)).mode, Mode::Bare);
    }

    #[test]
    fn overrides_both_ways_the_command_line_first() {
        // The variable, either way: a tiling desktop given the controls
        // back, a stacking one made bare; any case, spaces around.
        assert_eq!(
            mode(Some("Hyprland"), &[], Some("plain"), None),
            Mode::Plain
        );
        assert_eq!(
            mode(Some("Hyprland"), &[], Some(" SYSTEM "), None),
            Mode::System
        );
        assert_eq!(mode(Some("KDE"), &[], Some("Bare"), None), Mode::Bare);
        assert_eq!(mode(Some("GNOME"), &[], Some("plain"), None), Mode::Plain);
        assert_eq!(
            mode(None, &["SWAYSOCK"], Some("client"), None),
            Mode::Client
        );
        // The command line, either way, and over the variable.
        assert_eq!(
            mode(Some("Hyprland"), &[], None, Some(Mode::Plain)),
            Mode::Plain
        );
        assert_eq!(mode(Some("KDE"), &[], None, Some(Mode::Bare)), Mode::Bare);
        assert_eq!(
            mode(Some("KDE"), &[], Some("system"), Some(Mode::Bare)),
            Mode::Bare
        );
        let flag = choose(&Session {
            flag: Some(Mode::Bare),
            env_override: Some("frobnicate"),
            ..Session::default()
        });
        // The variable is not read at all then (nothing to say of it).
        assert_eq!(
            (flag.mode, flag.why.as_str(), flag.ignored),
            (Mode::Bare, "--decorations", None)
        );
    }

    #[test]
    fn ignores_an_unknown_override_and_says_so() {
        // The old name `server`, a typo: the guess stands, and the reason
        // is said.
        for (desktop, value, want) in [
            (Some("GNOME"), "server", Mode::Client),
            (Some("Hyprland"), "tiling", Mode::Bare),
            (Some("KDE"), "maybe", Mode::Plain),
        ] {
            let choice = choose(&Session {
                env_override: Some(value),
                current_desktop: desktop,
                ..Session::default()
            });
            assert_eq!(choice.mode, want, "{value}");
            assert_eq!(
                choice.ignored.as_deref(),
                Some(format!("EZNOTE_DECORATIONS={value:?} is not a mode (client, plain, bare, system): ignored").as_str())
            );
        }
        // Set and empty is not set.
        let empty = choose(&Session {
            env_override: Some(""),
            current_desktop: Some("sway"),
            ..Session::default()
        });
        assert_eq!((empty.mode, empty.ignored), (Mode::Bare, None));
    }

    #[test]
    fn parses_the_mode_names_and_nothing_else() {
        for mode in Mode::ALL {
            assert_eq!(mode.name().parse::<Mode>(), Ok(mode));
            assert_eq!(
                format!(" {} ", mode.name().to_uppercase()).parse::<Mode>(),
                Ok(mode)
            );
            // clap's names are the same.
            assert_eq!(
                clap::ValueEnum::to_possible_value(&mode)
                    .expect("no mode is skipped")
                    .get_name(),
                mode.name()
            );
        }
        for not in ["", "server", "tiling", "none"] {
            assert_eq!(not.parse::<Mode>(), Err(()), "{not:?}");
        }
    }

    #[test]
    fn draws_controls_in_client_and_plain_only() {
        assert!(Mode::Client.draws_controls());
        assert!(Mode::Plain.draws_controls());
        assert!(!Mode::Bare.draws_controls());
        assert!(!Mode::System.draws_controls());
    }

    #[test]
    fn draws_gnomes_default_layout_outside_gnome_as_gtks_own() {
        use LayoutSource::*;
        // Outside GNOME on Wayland the GNOME key holds GNOME's default,
        // `appmenu:close` (Ubuntu's three are its `:ubuntu` override):
        // `plain` draws GTK's own three instead of a lone close.
        assert_eq!(
            layout_for(Mode::Plain, Some("appmenu:close"), GnomeDefault),
            parse_layout(GTK_DEFAULT_LAYOUT)
        );
        assert_eq!(
            layout_for(Mode::Plain, None, GnomeDefault).end,
            vec![Minimize, Maximize, Close]
        );
        // Chosen (X11's settings daemon, KDE's GTK module, `gsettings set`):
        // followed.
        assert_eq!(
            layout_for(Mode::Plain, Some("appmenu:close"), Chosen).end,
            vec![Close]
        );
        assert_eq!(
            layout_for(Mode::Plain, Some("close:"), Chosen).start,
            vec![Close]
        );
        // GNOME's own desktops follow the GNOME key whatever its source.
        for source in [Chosen, GnomeDefault] {
            assert_eq!(
                layout_for(Mode::Client, Some("appmenu:close"), source).end,
                vec![Close]
            );
            assert_eq!(
                layout_for(Mode::Client, None, source).end,
                vec![Minimize, Maximize, Close]
            );
            // `bare` and `system` draw none.
            assert_eq!(
                layout_for(Mode::Bare, Some("appmenu:close"), source),
                Layout::default()
            );
            assert_eq!(layout_for(Mode::System, None, source), Layout::default());
        }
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
        let bare = initialization_script(&PageDecorations {
            mode: Mode::Bare,
            layout: Layout::default(),
        });
        assert!(bare.contains("\"is-linux-bare\""));
        assert!(bare.contains(r#""mode":"bare""#));
    }
}
