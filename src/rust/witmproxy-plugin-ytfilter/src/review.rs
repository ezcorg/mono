// SPDX-License-Identifier: AGPL-3.0-only
//! The review page: `GET https://pages.witm.invalid/review`, the request
//! witmproxy builds for `witm plugin page ezco/ytfilter review` (its admin
//! API's page route), answered by the plugin itself from its list of the
//! last removals. Nothing is answered on YouTube's origin.
//!
//! witmproxy writes the response: it keeps the body and the content type
//! and sends them under its own sandboxing CSP, dropping every header set
//! here. The page is still built as if it ran with privileges: every string
//! is HTML-escaped (after it was cleaned of control characters when
//! stored), the only URLs are built from validated video ids, and the page
//! needs no script, which its own [`CSP`] forbids too (for a host that
//! passed it on).

use crate::store::{self, Action, Removal};
use crate::text::html;

/// No script, no frames, no fetches; inline style only.
pub const CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// The page for `removals` (newest first), rendered at `now` (Unix
/// seconds).
pub fn page(removals: &[Removal], now: u64) -> String {
    let mut rows = String::new();
    for r in removals {
        // Never a link to anything but a video: a stored id is checked
        // again, as storage is not proof of anything.
        let link = if store::valid_video_id(&r.id) {
            format!(
                "<a href=\"https://www.youtube.com/watch?v={id}\">{id}</a>",
                id = html(&r.id)
            )
        } else {
            String::new()
        };
        let labels: Vec<&store::Label> = r.labels.iter().collect();
        rows.push_str(&format!(
            "<tr><td>{title}<br><small>{link}</small></td><td>{channel}</td>\
             <td>{labels}</td><td>{reason}</td><td>{action} on {surface}<br><small>{when}</small></td></tr>\n",
            title = html(&r.title),
            channel = html(r.channel.as_deref().unwrap_or("")),
            labels = html(&store::labels_line(&labels)),
            reason = html(&r.reason),
            action = match r.action {
                Action::Removed => "removed",
                Action::Marked => "marked",
            },
            surface = html(&r.surface),
            when = html(&utc(r.at)),
        ));
    }
    let body = if removals.is_empty() {
        "<p>Nothing removed yet.</p>".to_string()
    } else {
        format!(
            "<table><thead><tr><th>Title</th><th>Channel</th><th>Labels</th><th>Reason</th><th>What, when</th></tr></thead>\n\
             <tbody>\n{rows}</tbody></table>"
        )
    };
    format!(
        "<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\
         <title>ytfilter: what was removed</title>\
         <style>body{{font:14px/1.4 system-ui,sans-serif;margin:2em;max-width:72em}}\
         table{{border-collapse:collapse;width:100%}}td,th{{border-bottom:1px solid #ddd;padding:.4em;text-align:left;vertical-align:top}}\
         small{{color:#666}}</style></head>\n<body>\
         <h1>What ytfilter removed</h1>\
         <p>The last {count} items your icanhaz rubric judged not worth it, newest first (as of {now}). \
         The labels and reasons are the annotator's; what counts as not worth it is your policy at icanhaz.</p>\n\
         {body}\n</body></html>\n",
        count = removals.len(),
        now = html(&utc(now)),
    )
}

/// `2026-11-14 12:34Z` for Unix seconds (the civil-from-days algorithm;
/// the guest has no time zone database, and UTC needs none).
pub fn utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (hour, minute) = (rem / 3600, (rem % 3600) / 60);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Label;

    #[test]
    fn utc_dates() {
        assert_eq!(utc(0), "1970-01-01 00:00Z");
        assert_eq!(utc(951_782_400), "2000-02-29 00:00Z");
        assert_eq!(utc(1_794_659_640), "2026-11-14 12:34Z");
    }

    #[test]
    fn the_page_escapes_everything_and_links_only_videos() {
        let hostile = Removal {
            id: "aaaaaaaaaaa".to_string(),
            title: "<script>alert(1)</script> & \"Top 10\"".to_string(),
            channel: Some("<img src=x onerror=alert(1)>".to_string()),
            labels: vec![Label {
                name: "clickbait".to_string(),
                score: 1000,
            }],
            reason: "rule: \"<b>\"".to_string(),
            action: Action::Removed,
            surface: "search".to_string(),
            at: 1_794_659_640,
        };
        let forged = Removal {
            id: "javascript:alert(1)".to_string(),
            ..hostile.clone()
        };
        let page = page(&[hostile, forged], 1_794_659_700);
        assert!(!page.contains("<script>alert"), "{page}");
        assert!(!page.contains("<img"), "{page}");
        assert!(page.contains("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Top 10&quot;"));
        assert!(page.contains("href=\"https://www.youtube.com/watch?v=aaaaaaaaaaa\""));
        assert!(!page.contains("href=\"javascript"), "{page}");
        assert!(page.contains("clickbait=1000"));
        assert!(page.contains("removed on search"));
        assert!(page.contains("2026-11-14 12:34Z"));
        assert!(!page.contains("<script"), "no script at all");
    }

    #[test]
    fn an_empty_list_says_so() {
        assert!(page(&[], 0).contains("Nothing removed yet."));
    }
}
