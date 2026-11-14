// SPDX-License-Identifier: AGPL-3.0-only
//! The plugin's decisions, apart from the WIT: its settings, which
//! responses and paths are its, what it asks the annotator about an item,
//! and what it does with a feed once every item it could decide is
//! decided. Pure, so it is tested natively; `guest` does the I/O around it.

use std::collections::{HashMap, HashSet};

use crate::feed::{Feed, Item, ItemKind};
use crate::store::{self, Action, Decision, Removal, Verdict};
use crate::text;

// ==============================================================================
// Settings
// ==============================================================================

/// What happens to an item judged not worth it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Deleted from the feed.
    Remove,
    /// Kept, its title prefixed with the labels that judged it: a dry run.
    Mark,
}

/// The plugin's declared configuration, as `create` received it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settings {
    pub mode: Mode,
    /// How long a response waits for annotations it does not have yet
    /// (`wait-ms`); what is not ready by then passes through.
    pub deadline_ms: u32,
}

pub const DEFAULT_DEADLINE_MS: u32 = 1500;

/// The longest wait the setting accepts. witmproxy gives a plugin ten
/// seconds an event (past that the page is lost, not filtered), and an
/// annotate call may take up to two seconds more than its wait to read
/// what is stored; this leaves room for the rest of the event.
pub const MAX_DEADLINE_MS: u32 = 6000;

impl Default for Settings {
    fn default() -> Self {
        Settings {
            mode: Mode::Remove,
            deadline_ms: DEFAULT_DEADLINE_MS,
        }
    }
}

/// One configured value, whatever form the host gave it in (the command
/// line carries strings; the tray carries the declared type).
#[derive(Debug, Clone, PartialEq)]
pub enum Input {
    Text(String),
    Number(f64),
}

impl Settings {
    /// Read the configuration; unknown names are ignored, and a value that
    /// does not parse is an error naming it (the host shows it to the user).
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the wait is checked to be within 0..=MAX_DEADLINE_MS before the cast"
    )]
    pub fn from_inputs(inputs: &[(String, Input)]) -> Result<Settings, String> {
        let mut settings = Settings::default();
        for (name, value) in inputs {
            match (name.as_str(), value) {
                ("mode", Input::Text(mode)) => {
                    settings.mode = match mode.trim() {
                        "remove" => Mode::Remove,
                        "mark" => Mode::Mark,
                        other => {
                            return Err(format!(
                                "mode: `{}` is not `remove` or `mark`",
                                text::for_log(other, 40)
                            ));
                        }
                    }
                }
                ("deadline-ms", value) => {
                    let ms = match value {
                        Input::Number(n) => *n,
                        Input::Text(t) => t.trim().parse::<f64>().map_err(|e| {
                            format!(
                                "deadline-ms: `{}` is not a number ({e})",
                                text::for_log(t, 40)
                            )
                        })?,
                    };
                    if !(0.0..=f64::from(MAX_DEADLINE_MS)).contains(&ms) {
                        return Err(format!(
                            "deadline-ms: {ms} is not between 0 and {MAX_DEADLINE_MS}"
                        ));
                    }
                    settings.deadline_ms = ms as u32;
                }
                ("mode", Input::Number(_)) => return Err("mode: a word, not a number".into()),
                _ => {}
            }
        }
        Ok(settings)
    }
}

// ==============================================================================
// Which responses
// ==============================================================================

/// The page the plugin serves itself, on both YouTube hosts.
pub const REVIEW_PATH: &str = "/__witm/ytfilter/review";

/// The hosts, as the CEL clause every event scope starts with. One string,
/// so a test can swap it for a loopback stand-in's.
pub const HOSTS_CLAUSE: &str =
    "(request.host() == 'www.youtube.com' || request.host() == 'm.youtube.com')";

/// `inbound-content`'s `when`: the hosts, and the paths and content types
/// that carry feeds (`fixtures/REPORT.md`, "Request matching").
pub fn content_scope() -> String {
    format!(
        "{HOSTS_CLAUSE} && \
         ((content.content_type().startsWith('text/html') && \
           (request.path() == '/' || request.path() == '/results' || request.path() == '/watch' || \
            request.path().startsWith('/@') || request.path().startsWith('/channel/') || \
            request.path().startsWith('/c/') || request.path().startsWith('/user/'))) || \
          (content.content_type().startsWith('application/json') && \
           (request.path() == '/youtubei/v1/browse' || request.path() == '/youtubei/v1/search' || \
            request.path() == '/youtubei/v1/next')))"
    )
}

/// `request`'s `when`: the review page only.
pub fn request_scope() -> String {
    format!("{HOSTS_CLAUSE} && request.path() == '{REVIEW_PATH}'")
}

/// `local-storage`'s `allow`: the two prefixes ([`store`]).
pub fn storage_scope() -> String {
    format!(
        "call.args.key.startsWith('{}') || call.args.key.startsWith('{}')",
        store::DECISION_PREFIX,
        store::STATE_PREFIX
    )
}

/// The annotator's `allow`, which is the scope of the inference grant
/// asked for on the plugin's behalf: its budget, in icanhaz's inference
/// environment. Half a million tokens a day is some hundreds of feed pages
/// under a small model.
pub const ANNOTATOR_BUDGET: &str = "state.day_tokens < 500000";

/// Which surface a path is, for the annotator's context and the review
/// page.
pub fn surface_of(path: &str) -> &'static str {
    match path {
        "/results" | "/youtubei/v1/search" => "search",
        "/watch" | "/youtubei/v1/next" => "watch-next",
        "/" => "home",
        "/youtubei/v1/browse" => "browse",
        _ => "channel",
    }
}

// ==============================================================================
// What is asked
// ==============================================================================

/// Titles and channel names sent to the annotator are cut to this many
/// characters, descriptions to [`MAX_DESCRIPTION`]: far above YouTube's own
/// limits (100 and a snippet), so only a hostile payload is cut.
pub const MAX_TITLE: usize = 300;
pub const MAX_DESCRIPTION: usize = 1000;

/// One item as the annotator is asked about it: the WIT's
/// `annotation-item`, minus `parts` (a feed item has no body to send).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ask {
    pub subject: String,
    pub medium: &'static str,
    /// What identifies the content: part of its digest at icanhaz.
    pub metadata: Vec<(&'static str, String)>,
    /// What changes between loads: shown to the model, not digested.
    pub context: Vec<(&'static str, String)>,
}

/// The subject icanhaz canonicalises every YouTube address to, so a video
/// seen on `m.` and on `www.` is one subject.
pub fn subject_of(id: &str) -> String {
    format!("https://www.youtube.com/watch?v={id}")
}

/// What the annotator is asked about `item`. Every string from YouTube is
/// [`text::clean`]ed: the model should see the text, not its control
/// characters.
pub fn ask_for(item: &Item, surface: &str) -> Ask {
    let mut metadata = vec![("title", text::clean(&item.title, MAX_TITLE))];
    if let Some(channel) = &item.channel {
        metadata.push(("channel", text::clean(channel, MAX_TITLE)));
    }
    if let Some(seconds) = item.duration_seconds {
        metadata.push(("duration-seconds", seconds.to_string()));
    }
    if let Some(snippet) = &item.snippet {
        metadata.push(("description", text::clean(snippet, MAX_DESCRIPTION)));
    }
    let mut context = Vec::new();
    if let Some(views) = &item.views {
        context.push(("views", text::clean(views, 64)));
    }
    if let Some(age) = &item.age {
        context.push(("published", text::clean(age, 64)));
    }
    if !item.badges.is_empty() {
        let badges: Vec<String> = item.badges.iter().map(|b| text::clean(b, 32)).collect();
        context.push(("badges", badges.join(", ")));
    }
    context.push(("surface", surface.to_string()));
    Ask {
        subject: subject_of(&item.id),
        medium: match item.kind {
            ItemKind::Video => "video",
            ItemKind::Short => "short",
            ItemKind::Live => "live",
        },
        metadata,
        context,
    }
}

/// The most items one annotate call may carry (the annotate component's
/// limit; witmproxy refuses a larger call whole). A feed response holds 20
/// to 45; past this the rest are kept unasked and asked about on the next
/// load, rather than spending a second wait on the same response.
pub const MAX_ASK: usize = 64;

/// The items to look up and ask about: one per video id (an id can occur
/// twice in a feed, a Short in two shelves), in feed order, and only ids of
/// the shape YouTube uses (anything else is kept and never asked about).
pub fn distinct_items(items: &[Item]) -> Vec<&Item> {
    let mut seen = HashSet::new();
    items
        .iter()
        .filter(|item| store::valid_video_id(&item.id) && seen.insert(item.id.as_str()))
        .collect()
}

// ==============================================================================
// What is done
// ==============================================================================

/// What a pass did to a feed: the items acted on (for the log and the
/// review list), and whether the body changed.
#[derive(Debug, Default)]
pub struct Applied {
    pub removals: Vec<Removal>,
    pub changed: bool,
}

/// Act on every item whose decision is `not-worth-it`: remove it, or in
/// [`Mode::Mark`] prefix its title with its deciding labels. Items with no
/// decision (not asked, pending, failed, denied, unavailable) and any other
/// verdict are kept: the plugin fails open.
pub fn apply(
    feed: &mut Feed,
    decisions: &HashMap<String, Decision>,
    mode: Mode,
    surface: &str,
    now: u64,
) -> Applied {
    let mut applied = Applied::default();
    let mut gone = HashSet::new();
    let mut listed = HashSet::new();
    let targets: Vec<(String, String, Option<String>)> = feed
        .items()
        .iter()
        .filter(|item| {
            decisions
                .get(&item.id)
                .is_some_and(|d| d.verdict == Verdict::NotWorthIt)
        })
        .map(|item| (item.id.clone(), item.title.clone(), item.channel.clone()))
        .collect();
    for (id, title, channel) in targets {
        let Some(decision) = decisions.get(&id) else {
            continue;
        };
        if !listed.insert(id.clone()) {
            continue;
        }
        let labels = decision.deciding_labels();
        let action = match mode {
            Mode::Remove => {
                gone.insert(id.clone());
                Action::Removed
            }
            Mode::Mark => {
                // The prefix is the labels' names, which are the user's
                // rubric's words (not ASCII necessarily) cleaned and capped
                // when stored, and their scores; `mark` JSON-escapes it, so
                // it cannot break out of the title's string.
                let prefix = format!(
                    "[{}] ",
                    labels
                        .iter()
                        .map(|l| format!("{} {}", l.name, l.score))
                        .collect::<Vec<_>>()
                        .join(", ")
                );
                applied.changed |= feed.mark(&id, &prefix);
                Action::Marked
            }
        };
        applied.removals.push(Removal {
            id,
            title: text::clean(&title, store::MAX_TEXT),
            channel: channel.map(|c| text::clean(&c, store::MAX_TEXT)),
            labels: labels.into_iter().cloned().collect(),
            reason: decision.reason.clone(),
            action,
            surface: surface.to_string(),
            at: now,
        });
    }
    if !gone.is_empty() {
        applied.changed |= feed.remove(&gone) > 0;
    }
    applied
}

/// The log line for one removal: every string escaped for a log.
pub fn log_line(r: &Removal) -> String {
    let verb = match r.action {
        Action::Removed => "removed",
        Action::Marked => "marked",
    };
    let labels: Vec<&store::Label> = r.labels.iter().collect();
    format!(
        "{verb} {} \"{}\" ({}) on {}: {}",
        r.id,
        text::for_log(&r.title, 120),
        text::for_log(&store::labels_line(&labels), 120),
        r.surface,
        text::for_log(&r.reason, 200)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Label;

    fn settings(pairs: &[(&str, Input)]) -> Result<Settings, String> {
        let inputs: Vec<(String, Input)> = pairs
            .iter()
            .map(|(n, v)| (n.to_string(), v.clone()))
            .collect();
        Settings::from_inputs(&inputs)
    }

    #[test]
    fn settings_default_and_parse_every_form() {
        assert_eq!(settings(&[]), Ok(Settings::default()));
        let s = settings(&[
            ("mode", Input::Text("mark".into())),
            ("deadline-ms", Input::Text(" 0 ".into())),
        ])
        .expect("valid");
        assert_eq!(
            s,
            Settings {
                mode: Mode::Mark,
                deadline_ms: 0
            }
        );
        assert_eq!(
            settings(&[("deadline-ms", Input::Number(2500.0))])
                .expect("valid")
                .deadline_ms,
            2500
        );
        for bad in [
            ("mode", Input::Text("hide".into())),
            ("deadline-ms", Input::Text("soon".into())),
            ("deadline-ms", Input::Number(-1.0)),
            ("deadline-ms", Input::Number(60000.0)),
            ("deadline-ms", Input::Number(f64::NAN)),
        ] {
            assert!(settings(std::slice::from_ref(&bad)).is_err(), "{bad:?}");
        }
    }

    fn item(id: &str, title: &str) -> Item {
        Item {
            id: id.to_string(),
            title: title.to_string(),
            channel: Some("Chan\u{202e}nel".to_string()),
            duration_seconds: Some(147),
            snippet: Some("A\nsnippet".to_string()),
            kind: ItemKind::Video,
            views: Some("1,964,900 views".to_string()),
            age: Some("8y ago".to_string()),
            badges: vec!["CC".to_string(), "4K".to_string()],
            renderer: "videoRenderer",
        }
    }

    #[test]
    fn an_ask_carries_the_cleaned_text_and_the_context() {
        let ask = ask_for(&item("h6faatE8b9Q", "Bell\u{7} rings"), "search");
        assert_eq!(ask.subject, "https://www.youtube.com/watch?v=h6faatE8b9Q");
        assert_eq!(ask.medium, "video");
        assert_eq!(
            ask.metadata,
            vec![
                ("title", "Bell rings".to_string()),
                ("channel", "Channel".to_string()),
                ("duration-seconds", "147".to_string()),
                ("description", "A snippet".to_string()),
            ]
        );
        assert_eq!(
            ask.context,
            vec![
                ("views", "1,964,900 views".to_string()),
                ("published", "8y ago".to_string()),
                ("badges", "CC, 4K".to_string()),
                ("surface", "search".to_string()),
            ]
        );
    }

    #[test]
    fn only_well_formed_ids_are_asked_about_once_each() {
        let items = vec![
            item("aaaaaaaaaaa", "one"),
            item("not an id", "two"),
            item("aaaaaaaaaaa", "one again"),
            item("bbbbbbbbbbb", "three"),
        ];
        let ids: Vec<&str> = distinct_items(&items)
            .iter()
            .map(|i| i.id.as_str())
            .collect();
        assert_eq!(ids, vec!["aaaaaaaaaaa", "bbbbbbbbbbb"]);
    }

    #[test]
    fn the_scopes_name_the_hosts_paths_and_prefixes() {
        assert!(content_scope().starts_with(HOSTS_CLAUSE));
        assert!(content_scope().contains("'/youtubei/v1/next'"));
        assert!(request_scope().ends_with("request.path() == '/__witm/ytfilter/review'"));
        assert_eq!(
            storage_scope(),
            "call.args.key.startsWith('d/') || call.args.key.startsWith('s/')"
        );
        assert_eq!(surface_of("/youtubei/v1/next"), "watch-next");
        assert_eq!(surface_of("/@veritasium/videos"), "channel");
    }

    fn feed() -> Feed {
        let body = br#"{"onResponseReceivedEndpoints":[{"appendContinuationItemsAction":{
          "targetId":"watch-next-feed","continuationItems":[
          {"videoWithContextRenderer":{"videoId":"aaaaaaaaaaa",
            "headline":{"runs":[{"text":"SHOCKING \u0007 truth"}]},
            "shortBylineText":{"runs":[{"text":"Bait"}]}}},
          {"videoWithContextRenderer":{"videoId":"bbbbbbbbbbb",
            "headline":{"runs":[{"text":"A calm lecture"}]},
            "shortBylineText":{"runs":[{"text":"Calm"}]}}},
          {"continuationItemRenderer":{"trigger":"CONTINUATION_TRIGGER_ON_ITEM_SHOWN"}}]}}]}"#;
        Feed::parse("application/json", body)
            .expect("parses")
            .expect("a payload")
    }

    fn decisions() -> HashMap<String, Decision> {
        let label = |name: &str, score| Label {
            name: name.to_string(),
            score,
        };
        HashMap::from([
            (
                "aaaaaaaaaaa".to_string(),
                Decision::new(
                    Verdict::NotWorthIt,
                    vec![label("clickbait", 1000), label("nourishing", 0)],
                    "rule: \"shocking\"",
                ),
            ),
            (
                "bbbbbbbbbbb".to_string(),
                Decision::new(Verdict::Undecided, vec![label("nourishing", 300)], ""),
            ),
        ])
    }

    #[test]
    fn not_worth_it_is_removed_and_the_rest_kept() {
        let mut feed = feed();
        let applied = apply(&mut feed, &decisions(), Mode::Remove, "watch-next", 7);
        assert!(applied.changed);
        assert_eq!(applied.removals.len(), 1);
        let r = &applied.removals[0];
        assert_eq!(
            (r.id.as_str(), r.title.as_str(), r.action),
            ("aaaaaaaaaaa", "SHOCKING truth", Action::Removed)
        );
        assert_eq!(
            log_line(r),
            r#"removed aaaaaaaaaaa "SHOCKING truth" (clickbait=1000) on watch-next: rule: \"shocking\""#
        );
        let body = feed.encode();
        let again = Feed::parse("application/json", &body)
            .expect("parses")
            .expect("a payload");
        let ids: Vec<&str> = again.items().iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["bbbbbbbbbbb"]);
        assert!(String::from_utf8_lossy(&body).contains("continuationItemRenderer"));
    }

    #[test]
    fn mark_keeps_everything_and_prefixes_the_title() {
        let mut feed = feed();
        let applied = apply(&mut feed, &decisions(), Mode::Mark, "watch-next", 7);
        assert!(applied.changed);
        assert_eq!(applied.removals[0].action, Action::Marked);
        let again = Feed::parse("application/json", &feed.encode())
            .expect("parses")
            .expect("a payload");
        let titles: Vec<&str> = again.items().iter().map(|i| i.title.as_str()).collect();
        assert_eq!(
            titles,
            vec!["[clickbait 1000] SHOCKING \u{7} truth", "A calm lecture"]
        );
    }

    #[test]
    fn nothing_decided_leaves_the_bytes_alone() {
        let original = feed().encode();
        let mut feed = feed();
        let applied = apply(&mut feed, &HashMap::new(), Mode::Remove, "search", 7);
        assert!(!applied.changed && applied.removals.is_empty());
        assert_eq!(feed.encode(), original);
    }
}
