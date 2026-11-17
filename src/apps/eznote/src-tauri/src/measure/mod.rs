// SPDX-License-Identifier: AGPL-3.0-only
//! The scroll measure (m8 D3, `docs/scrolling.md`): with
//! `EZNOTE_MEASURE=scroll` every window's page counts what it does per
//! frame while it is scrolled or a pane's edge dragged (`measure.js`,
//! injected before the page's own scripts), and reports it here, printed
//! on stderr as one JSON line (`scripts/measure-scroll.sh` reads it).
//! Without the variable nothing is injected and the command prints only
//! what a page sends it.

/// The page's instrument.
const SCRIPT: &str = include_str!("measure.js");

/// The instrument, with a variant's style (`EZNOTE_MEASURE_CSS`, rules
/// added to the page to see what something of it costs) when one is given.
pub fn script() -> String {
    match std::env::var("EZNOTE_MEASURE_CSS") {
        Ok(css) if !css.is_empty() => format!(
            "window.__EZNOTE_MEASURE_CSS__ = {};\n{SCRIPT}",
            serde_json::to_string(&css).expect("a string serializes")
        ),
        _ => SCRIPT.to_string(),
    }
}

/// Whether this run measures scrolling.
pub fn wanted() -> bool {
    std::env::var("EZNOTE_MEASURE").is_ok_and(|v| v == "scroll")
}

/// A page's report, on stderr.
#[tauri::command]
pub fn measure_report(report: String) {
    eprintln!("eznote: measure: {report}");
}

/// `EZNOTE_WEBKIT_SMOOTH_SCROLLING=0|1`: WebKitGTK's smooth scrolling
/// (on by default) off or on for this run's windows, to compare the two
/// on one instrument. Unset: WebKit's default, untouched.
#[cfg(target_os = "linux")]
pub fn apply_webkit_settings<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let smooth = match std::env::var("EZNOTE_WEBKIT_SMOOTH_SCROLLING").as_deref() {
        Ok("0") => false,
        Ok("1") => true,
        _ => return,
    };
    let _ = window.with_webview(move |webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = WebViewExt::settings(&webview.inner()) {
            settings.set_enable_smooth_scrolling(smooth);
        }
    });
}
