// SPDX-License-Identifier: AGPL-3.0-only
//! The strict reply parser. A model's reply is data from a party that read
//! attacker-controlled text, so it is parsed as narrowly as the prompt asks:
//!
//! - one JSON object per line; any other line (prose, a code fence) is
//!   ignored;
//! - `i` must be an integer naming an item of this call, and the first line
//!   for an `i` wins;
//! - `labels` must be an object; names the rubric does not declare are
//!   dropped, scores that are not numbers are dropped, numbers are rounded
//!   and clamped to 0..=1000;
//! - `reason` is cut to 280 characters (absent or not a string: empty);
//! - other keys (the draft's `item`, under `echo`) are ignored.
//!
//! An item with no line gets no answer; the caller marks it failed.

use serde_json::Value;

use crate::record::{Label, REASON_CHARS};

/// One item's answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    /// Sorted by name.
    pub labels: Vec<Label>,
    pub reason: String,
}

fn score(v: &Value) -> Option<u16> {
    let n = v.as_f64()?;
    if !n.is_finite() {
        return None;
    }
    let clamped = n.round().clamp(0.0, 1000.0);
    // In 0..=1000 after the clamp, so the conversion is exact.
    (0..=1000u16).find(|s| f64::from(*s) >= clamped)
}

/// Parse `reply` for a call of `items` items under a rubric declaring
/// `labels`: one slot per item, `None` where no line answered it.
pub fn parse_reply(reply: &str, items: usize, labels: &[String]) -> Vec<Option<Answer>> {
    let mut out: Vec<Option<Answer>> = vec![None; items];
    for line in reply.lines() {
        let line = line.trim();
        if !line.starts_with('{') {
            continue;
        }
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(i) = obj
            .get("i")
            .and_then(Value::as_u64)
            .and_then(|i| usize::try_from(i).ok())
        else {
            continue;
        };
        let Some(slot) = out.get_mut(i) else {
            continue;
        };
        if slot.is_some() {
            continue;
        }
        let Some(Value::Object(scores)) = obj.get("labels") else {
            continue;
        };
        let mut found: Vec<Label> = scores
            .iter()
            .filter(|(name, _)| labels.iter().any(|l| l == *name))
            .filter_map(|(name, v)| {
                score(v).map(|score| Label {
                    name: name.clone(),
                    score,
                })
            })
            .collect();
        found.sort();
        let reason = obj
            .get("reason")
            .and_then(Value::as_str)
            .map(|r| crate::cut(r.trim(), REASON_CHARS))
            .unwrap_or_default();
        *slot = Some(Answer {
            labels: found,
            reason,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels() -> Vec<String> {
        ["clickbait", "low-effort", "addictive", "nourishing"]
            .iter()
            .map(|s| (*s).to_string())
            .collect()
    }

    fn label(name: &str, score: u16) -> Label {
        Label {
            name: name.to_string(),
            score,
        }
    }

    #[test]
    fn prose_around_the_json_is_ignored() {
        let reply = "Sure! Here are the labels:\n```json\n{\"i\":0,\"labels\":{\"clickbait\":900},\"reason\":\"Hype.\"}\n```\nLet me know if you need more.";
        let out = parse_reply(reply, 1, &labels());
        assert_eq!(
            out[0],
            Some(Answer {
                labels: vec![label("clickbait", 900)],
                reason: "Hype.".to_string()
            })
        );
    }

    #[test]
    fn the_first_line_for_an_i_wins() {
        let reply = "{\"i\":0,\"labels\":{\"nourishing\":800},\"reason\":\"first\"}\n{\"i\":0,\"labels\":{\"nourishing\":0},\"reason\":\"second\"}";
        let out = parse_reply(reply, 1, &labels());
        assert_eq!(out[0].as_ref().unwrap().reason, "first");
        assert_eq!(
            out[0].as_ref().unwrap().labels,
            vec![label("nourishing", 800)]
        );
    }

    #[test]
    fn an_i_out_of_range_or_not_an_integer_answers_nothing() {
        let reply = "{\"i\":2,\"labels\":{\"clickbait\":1},\"reason\":\"x\"}\n{\"i\":-1,\"labels\":{},\"reason\":\"x\"}\n{\"i\":0.5,\"labels\":{},\"reason\":\"x\"}\n{\"i\":\"1\",\"labels\":{},\"reason\":\"x\"}";
        assert_eq!(parse_reply(reply, 2, &labels()), vec![None, None]);
    }

    #[test]
    fn unknown_labels_are_dropped_and_scores_clamped() {
        let reply = "{\"i\":0,\"labels\":{\"clickbait\":7000,\"addictive\":-3,\"nourishing\":499.6,\"low-effort\":\"high\",\"secret-goal\":1000},\"reason\":\"x\"}";
        let out = parse_reply(reply, 1, &labels());
        assert_eq!(
            out[0].as_ref().unwrap().labels,
            vec![
                label("addictive", 0),
                label("clickbait", 1000),
                label("nourishing", 500)
            ]
        );
    }

    #[test]
    fn a_long_reason_is_cut_and_a_missing_one_is_empty() {
        let long = "é".repeat(2000);
        let reply = format!(
            "{{\"i\":0,\"labels\":{{}},\"reason\":\"{long}\"}}\n{{\"i\":1,\"labels\":{{\"clickbait\":5}}}}"
        );
        let out = parse_reply(&reply, 2, &labels());
        assert_eq!(out[0].as_ref().unwrap().reason.chars().count(), 280);
        assert_eq!(out[1].as_ref().unwrap().reason, "");
    }

    #[test]
    fn an_empty_or_unparseable_reply_answers_nothing() {
        assert_eq!(parse_reply("", 3, &labels()), vec![None, None, None]);
        assert_eq!(
            parse_reply(
                "{\"i\":0,\"labels\":[1,2]}\n{not json}\n[{\"i\":0}]",
                1,
                &labels()
            ),
            vec![None]
        );
    }

    #[test]
    fn a_draft_echoed_back_parses_to_its_rule_labels() {
        // What `echo` returns: the draft lines, `item` and all.
        let reply = "{\"i\":0,\"labels\":{\"clickbait\":1000},\"reason\":\"rule: \\\"shocking\\\"\",\"item\":{\"medium\":\"video\",\"title\":\"Shocking\"}}\n{\"i\":1,\"labels\":{},\"reason\":\"\",\"item\":{\"medium\":\"video\"}}";
        let out = parse_reply(reply, 2, &labels());
        assert_eq!(
            out[0].as_ref().unwrap().labels,
            vec![label("clickbait", 1000)]
        );
        assert_eq!(out[0].as_ref().unwrap().reason, "rule: \"shocking\"");
        assert_eq!(out[1].as_ref().unwrap().labels, vec![]);
    }
}
