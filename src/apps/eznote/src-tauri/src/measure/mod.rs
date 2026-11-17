// SPDX-License-Identifier: AGPL-3.0-only
//! The scroll measure (m8 D3, `docs/scrolling.md`): with
//! `EZNOTE_MEASURE=scroll` every window's page counts what it does per
//! frame while it is scrolled or a pane's edge dragged (`measure.js`,
//! injected before the page's own scripts), and reports it here, printed
//! on stderr as one JSON line (`scripts/measure-scroll.sh` reads it).
//! Without the variable nothing is injected and the command refuses
//! (prints nothing).

/// The page's instrument.
const SCRIPT: &str = include_str!("measure.js");

/// The instrument, with a variant's style (`EZNOTE_MEASURE_CSS`, rules
/// added to the page to see what something of it costs) when one is given.
/// With `EZNOTE_MEASURE_PX`, a distance: the report is made once the pane
/// has scrolled that far (two ways of scrolling over one distance).
pub fn script() -> String {
    let mut out = String::new();
    if let Ok(css) = std::env::var("EZNOTE_MEASURE_CSS") {
        if !css.is_empty() {
            out.push_str(&format!(
                "window.__EZNOTE_MEASURE_CSS__ = {};\n",
                serde_json::to_string(&css).expect("a string serializes")
            ));
        }
    }
    if let Some(px) = std::env::var("EZNOTE_MEASURE_PX")
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
    {
        out.push_str(&format!("window.__EZNOTE_MEASURE_PX__ = {px};\n"));
    }
    out.push_str(SCRIPT);
    out
}

/// Whether this run measures scrolling.
pub fn wanted() -> bool {
    std::env::var("EZNOTE_MEASURE").is_ok_and(|v| v == "scroll")
}

/// A page's report, on stderr (critique C+D 6): only while this run
/// measures (`EZNOTE_MEASURE=scroll`; otherwise an error and nothing
/// printed, so a page cannot write to the app's stderr), as one line (any
/// line break escaped) of at most 64 KiB.
#[tauri::command]
pub fn measure_report(report: String) -> Result<(), String> {
    eprintln!("{}", report_line(wanted(), &report)?);
    Ok(())
}

/// The most of a report printed.
const MOST: usize = 64 * 1024;

/// What `measure_report` prints for `report`, or why nothing.
fn report_line(measuring: bool, report: &str) -> Result<String, String> {
    if !measuring {
        return Err("not measuring (EZNOTE_MEASURE is not set)".to_string());
    }
    // Every line break and control character escaped (a JSON report has
    // none outside its strings' escapes, so it reads as sent).
    let mut text = String::with_capacity(report.len().min(MOST + 16));
    for c in report.chars() {
        if c.is_control() || c == '\u{2028}' || c == '\u{2029}' {
            text.extend(c.escape_default());
        } else {
            text.push(c);
        }
    }
    if text.len() > MOST {
        let mut cut = MOST;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("… (cut)");
    }
    Ok(format!("eznote: measure: {text}"))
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

#[cfg(test)]
mod tests {
    use super::report_line;

    #[test]
    fn says_nothing_unless_measuring() {
        assert!(report_line(false, "{}").is_err());
        assert_eq!(
            report_line(true, "{\"a\":1}").as_deref(),
            Ok("eznote: measure: {\"a\":1}")
        );
    }

    #[test]
    fn prints_one_line_whatever_the_page_sends() {
        let line = report_line(true, "a\nb\r\nc\u{2028}d").expect("measuring");
        assert!(!line.contains('\n') && !line.contains('\r'), "{line:?}");
        assert!(line.contains("\\n"), "{line:?}");
    }

    #[test]
    fn caps_what_it_prints_at_64_kib() {
        let line = report_line(true, &"x".repeat(1 << 20)).expect("measuring");
        assert!(line.len() <= 64 * 1024 + 64, "{}", line.len());
        assert!(line.ends_with("… (cut)"));
    }
}
