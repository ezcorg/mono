// SPDX-License-Identifier: AGPL-3.0-only
//! What the plugin keeps in its local storage, and the keys it keeps it
//! under.
//!
//! Two prefixes, which the manifest's `local-storage` scope names and
//! nothing else:
//!
//! * `d2/<rubric version>/<video id>`: [`SEEN`], the mark that icanhaz has
//!   decided this video under that rubric, which is all the fresh-asks cap
//!   needs to know ([`Asks`]): a video seen before is answered from
//!   icanhaz's store at no model cost, so it is always asked about. Since
//!   mission 7 nothing reads a verdict here: with icanhaz unreachable the
//!   feed passes through unfiltered (and says so), so the verdict, labels
//!   and reason that were kept until then are no longer written. Any value
//!   counts as the mark, so the records written before stay "seen".
//! * `s/…`: the plugin's state: [`RUBRIC_KEY`] (the rubric version last seen
//!   in an annotation, which the marks are looked up under: a new rubric
//!   makes every video fresh again, as icanhaz must ask the model anew),
//!   [`ASKS_KEY`] and [`REMOVALS_KEY`] (the last [`MAX_REMOVALS`] removals,
//!   for the review page).
//!
//! **Keys are never built from text YouTube sent** other than a video id of
//! the shape YouTube uses ([`valid_video_id`]), and a rubric version of the
//! shape icanhaz mints ([`valid_rubric`]); a title cannot name a key.
//!
//! TODO: decisions of an old rubric are never deleted (local storage has no
//! listing), and each counts against witmproxy's per-plugin key quota
//! (4,096 by default). Past the quota a write is refused and the plugin
//! counts every video past it as fresh, which the cap then holds to
//! `fresh-asks-per-minute`; bucketing the marks by id prefix would bound
//! the keys.

use serde::{Deserialize, Serialize};

use crate::text;

/// Every decision key starts with this. `d2/`, not the `d/` of before
/// (host review finding 7): the rows under `d/` were written before
/// annotate confirmed a batch's removals alone, and some hold a
/// `not-worth-it` from a batch it would not repeat. Nothing reads `d/`
/// again, not even as "seen before", and the manifest's `local-storage`
/// scope allows nothing under it but `delete` ([`legacy_decision_key`]).
/// A row of a video never seen again stays (storage has no listing).
pub const DECISION_PREFIX: &str = "d2/";
/// The value kept at a decision key: one byte, the smallest record that
/// says "seen". (An empty value would do as well if every host kept empty
/// values apart from missing ones; one byte does not depend on it.)
pub const SEEN: &[u8] = b"1";
/// Every other key starts with this.
pub const STATE_PREFIX: &str = "s/";
/// The rubric version decisions are looked up under.
pub const RUBRIC_KEY: &str = "s/rubric";
/// The bounded list of the last removals ([`Removal`]s, newest first).
pub const REMOVALS_KEY: &str = "s/removals";
/// This minute's count of fresh asks ([`Asks`]).
pub const ASKS_KEY: &str = "s/asks";
/// One byte: how many responses in a row had every asked item `pending`
/// (`filter::pending_streak`).
pub const SLOW_KEY: &str = "s/slow";
/// How many removals the review page can show.
pub const MAX_REMOVALS: usize = 200;

/// The most labels a decision keeps (a rubric declares four by default).
pub const MAX_LABELS: usize = 16;
/// The longest label name kept, in bytes.
pub const MAX_LABEL_BYTES: usize = 64;

/// The longest title, channel or reason kept in storage, in characters: a
/// feed's titles are a hundred or so; a model's reason is two sentences.
pub const MAX_TEXT: usize = 300;

/// A YouTube video id: eleven characters of the URL-safe base64 alphabet.
/// Anything else is not looked up, not annotated and not removed.
pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A rubric version as icanhaz mints it (`r1-` and 16 hex digits); the
/// check allows any short token of that alphabet, so a new template
/// version still works, and nothing that could carry a `/`.
pub fn valid_rubric(version: &str) -> bool {
    (1..=64).contains(&version.len())
        && version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

/// Where a decision about `id` under `rubric` was kept before `d2/` (host
/// review H6-5): deleted when the item is marked under `d2/`, so the old
/// rows give back their slots of the plugin's key quota as the videos come
/// round again. The manifest's scope allows `delete` alone under `d/`.
pub fn legacy_decision_key(rubric: &str, id: &str) -> Option<String> {
    (valid_rubric(rubric) && valid_video_id(id)).then(|| format!("d/{rubric}/{id}"))
}

/// The key a decision about `id` under `rubric` is kept at, when both have
/// the shapes above.
pub fn decision_key(rubric: &str, id: &str) -> Option<String> {
    (valid_rubric(rubric) && valid_video_id(id)).then(|| format!("{DECISION_PREFIX}{rubric}/{id}"))
}

/// The user's verdict on an item, as icanhaz's policy gave it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Verdict {
    WorthIt,
    NotWorthIt,
    Undecided,
}

/// One label and its score (0 to 1000).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Label {
    pub name: String,
    pub score: u16,
}

/// What the annotator said about one video: enough to act on it, to log
/// why and to show it on the review page (as a [`Removal`]). Not kept
/// under its decision key since mission 7 ([`SEEN`] is).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Decision {
    pub verdict: Verdict,
    pub labels: Vec<Label>,
    /// The annotation's reason, [`text::clean`]ed.
    pub reason: String,
}

impl Decision {
    /// A decision from an annotation's parts, cleaned for storage (the
    /// reason is model output and the labels are the user's own words;
    /// both are text that ends up in logs and a page).
    pub fn new(verdict: Verdict, labels: Vec<Label>, reason: &str) -> Decision {
        Decision {
            verdict,
            // Bounded however many and however long the annotator sent
            // (fix round, finding 8).
            labels: labels
                .into_iter()
                .take(MAX_LABELS)
                .map(|l| Label {
                    name: text::cut_bytes(text::clean(&l.name, MAX_LABEL_BYTES), MAX_LABEL_BYTES),
                    score: l.score.min(1000),
                })
                .collect(),
            reason: text::clean(reason, MAX_TEXT),
        }
    }

    /// The labels that made the verdict, for a log line, a title's prefix
    /// and the review page. The policy is the user's and private to icanhaz,
    /// so the plugin cannot know which clause fired: it names the labels
    /// scored at least 500 (the policy's thresholds are well above that in
    /// practice), highest first, or the single highest when none is.
    pub fn deciding_labels(&self) -> Vec<&Label> {
        let mut labels: Vec<&Label> = self.labels.iter().filter(|l| l.score >= 500).collect();
        if labels.is_empty()
            && let Some(top) = self.labels.iter().max_by_key(|l| l.score)
        {
            labels.push(top);
        }
        labels.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.name.cmp(&b.name)));
        labels
    }
}

/// `clickbait=1000, low-effort=800`.
pub fn labels_line(labels: &[&Label]) -> String {
    labels
        .iter()
        .map(|l| format!("{}={}", l.name, l.score))
        .collect::<Vec<_>>()
        .join(", ")
}

/// What was done with a removed item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Action {
    Removed,
    /// `mode` is `mark`: kept, its title prefixed.
    Marked,
}

/// One entry of the review page's list. Every string is
/// [`text::clean`]ed before it is stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Removal {
    pub id: String,
    pub title: String,
    pub channel: Option<String>,
    pub labels: Vec<Label>,
    pub reason: String,
    pub action: Action,
    /// Where it was: `search`, `watch-next`, `channel`, `home`, `browse`.
    pub surface: String,
    /// Unix seconds.
    pub at: u64,
}

/// The stored list, newest first; anything unreadable reads as empty (the
/// list is a convenience, not a record anything depends on).
pub fn decode_removals(bytes: &[u8]) -> Vec<Removal> {
    serde_json::from_slice(bytes).unwrap_or_default()
}

pub fn encode_removals(list: &[Removal]) -> Vec<u8> {
    serde_json::to_vec(list).unwrap_or_default()
}

/// Put `fresh` (one pass's, in feed order) at the front of `list`. An entry for a video already listed
/// is replaced rather than repeated (a reload removes the same items again,
/// and the page should show each once, at its latest), and the list is cut
/// to [`MAX_REMOVALS`].
pub fn push_removals(list: &mut Vec<Removal>, fresh: Vec<Removal>) {
    let mut seen = std::collections::HashSet::new();
    let mut merged: Vec<Removal> = Vec::with_capacity(MAX_REMOVALS);
    for r in fresh.into_iter().chain(std::mem::take(list)) {
        if merged.len() == MAX_REMOVALS {
            break;
        }
        if seen.insert(r.id.clone()) {
            merged.push(r);
        }
    }
    *list = merged;
}

/// The cap on fresh asks (host review m73, finding 1): how many items not
/// seen before were asked about in the current minute. A fixed window
/// (the minute of the clock) rather than a sliding one: it lets through at
/// most twice the cap across a minute's boundary, and needs one small
/// record.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asks {
    /// Unix minutes.
    pub minute: u64,
    pub count: u32,
    /// Whether this minute's "over the cap" line was logged.
    pub warned: bool,
}

impl Asks {
    /// How many of `fresh` items may be asked about at `now` (Unix seconds)
    /// under `per_minute`, counted in; and whether to log, once a minute,
    /// that some were not.
    pub fn admit(&mut self, now: u64, fresh: usize, per_minute: u32) -> (usize, bool) {
        let minute = now / 60;
        if minute != self.minute {
            *self = Asks {
                minute,
                count: 0,
                warned: false,
            };
        }
        let room = per_minute.saturating_sub(self.count);
        let admitted = fresh.min(usize::try_from(room).unwrap_or(usize::MAX));
        self.count = self
            .count
            .saturating_add(u32::try_from(admitted).unwrap_or(u32::MAX));
        let warn = admitted < fresh && !self.warned;
        self.warned |= warn;
        (admitted, warn)
    }

    pub fn encode(&self) -> Vec<u8> {
        serde_json::to_vec(self).unwrap_or_default()
    }

    /// Anything unreadable starts a fresh minute.
    pub fn decode(bytes: &[u8]) -> Asks {
        serde_json::from_slice(bytes).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fix round, finding 8: a decision's labels are bounded however many
    /// and however long the annotator sent.
    #[test]
    fn a_decisions_labels_are_bounded() {
        let labels = (0..100)
            .map(|n| Label {
                name: format!("{n}{}", "é\u{7}".repeat(100)),
                score: 2000,
            })
            .collect();
        let d = Decision::new(Verdict::NotWorthIt, labels, &"x".repeat(10_000));
        assert_eq!(d.labels.len(), MAX_LABELS);
        for l in &d.labels {
            assert!(l.name.len() <= MAX_LABEL_BYTES, "{}", l.name.len());
            assert!(!l.name.chars().any(text::is_unsafe));
            assert_eq!(l.score, 1000);
        }
        assert!(d.reason.chars().count() <= MAX_TEXT);
    }

    fn removal(id: &str, at: u64) -> Removal {
        Removal {
            id: id.to_string(),
            title: format!("title {id}"),
            channel: None,
            labels: vec![],
            reason: String::new(),
            action: Action::Removed,
            surface: "search".to_string(),
            at,
        }
    }

    #[test]
    fn fresh_asks_are_capped_per_minute_and_said_once() {
        let mut asks = Asks::default();
        let t = 1_794_659_640; // a minute's start
        assert_eq!(asks.admit(t, 200, 256), (200, false));
        assert_eq!(
            asks.admit(t + 10, 100, 256),
            (56, true),
            "the 257th is not asked"
        );
        assert_eq!(asks.admit(t + 20, 5, 256), (0, false), "said once a minute");
        assert_eq!(
            asks.admit(t + 30, 0, 256),
            (0, false),
            "seen items cost nothing"
        );
        assert_eq!(asks.admit(t + 60, 5, 256), (5, false), "the next minute");
        assert_eq!(Asks::decode(&asks.encode()), asks);
        assert_eq!(Asks::decode(b"junk"), Asks::default());
    }

    #[test]
    fn keys_come_only_from_well_formed_ids_and_versions() {
        assert_eq!(
            decision_key("r1-0011223344556677", "dQw4w9WgXcQ").as_deref(),
            Some("d2/r1-0011223344556677/dQw4w9WgXcQ")
        );
        for id in [
            "",
            "short",
            "dQw4w9WgXcQx",
            "dQw4w9WgX/Q",
            "dQw4w9WgX\nQ",
            "../../../..",
        ] {
            assert_eq!(decision_key("r1-00", id), None, "{id:?}");
        }
        for rubric in ["", "a/b", "r1 x", &"r".repeat(65)] {
            assert_eq!(decision_key(rubric, "dQw4w9WgXcQ"), None, "{rubric:?}");
        }
    }

    #[test]
    fn a_decisions_reason_is_cleaned() {
        let d = Decision::new(
            Verdict::NotWorthIt,
            vec![Label {
                name: "clickbait".into(),
                score: 1000,
            }],
            "rule: \"shocking\"\n\u{202e}",
        );
        assert_eq!(d.reason, "rule: \"shocking\"");
    }

    #[test]
    fn the_deciding_labels_are_the_high_ones_else_the_highest() {
        let d = |labels: &[(&str, u16)]| {
            Decision::new(
                Verdict::NotWorthIt,
                labels
                    .iter()
                    .map(|(n, s)| Label {
                        name: n.to_string(),
                        score: *s,
                    })
                    .collect(),
                "",
            )
        };
        let names = |d: &Decision| labels_line(&d.deciding_labels());
        assert_eq!(
            names(&d(&[
                ("nourishing", 100),
                ("low-effort", 800),
                ("clickbait", 1000)
            ])),
            "clickbait=1000, low-effort=800"
        );
        assert_eq!(names(&d(&[("a", 300), ("b", 400)])), "b=400");
        assert_eq!(names(&d(&[])), "");
    }

    #[test]
    fn removals_are_newest_first_once_each_and_bounded() {
        let mut list = vec![removal("aaaaaaaaaaa", 1), removal("bbbbbbbbbbb", 1)];
        push_removals(
            &mut list,
            vec![removal("ccccccccccc", 2), removal("aaaaaaaaaaa", 2)],
        );
        let ids: Vec<(&str, u64)> = list.iter().map(|r| (r.id.as_str(), r.at)).collect();
        assert_eq!(
            ids,
            vec![("ccccccccccc", 2), ("aaaaaaaaaaa", 2), ("bbbbbbbbbbb", 1)]
        );

        let many: Vec<Removal> = (0..300).map(|n| removal(&format!("{n:011}"), 3)).collect();
        push_removals(&mut list, many);
        assert_eq!(list.len(), MAX_REMOVALS);
        assert_eq!(list[0].id, format!("{:011}", 0));
        assert_eq!(decode_removals(&encode_removals(&list)), list);
        assert!(decode_removals(b"garbage").is_empty());
    }
}
