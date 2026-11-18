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
//!
//! ## A reason with its quotes unescaped (m9 M4 A)
//!
//! Now and then a model quotes an item's title in its `reason` and leaves
//! the quotes unescaped: the line is not JSON. Such a line (one that starts
//! with `{` and is not JSON, or whose object names a key twice) is read by
//! its **head** alone, strictly: `{`, `"i"` with an integer, `,`, `"labels"`
//! with one complete JSON value that is an object (read by serde_json's own
//! streaming reader, not by counting braces), `,`, `"reason"`, `:`, with
//! JSON's whitespace between them and nothing else, and the line must end
//! with the reason's closing `"` and the object's `}`. The labels are the
//! head's; the reason is salvaged as display text (`salvaged_reason`).
//!
//! A line cut short (a model that spent its output bound inside `reason`)
//! answers nothing, recovered or not: a verdict that acts must not stand
//! on a reply the provider stopped (L1, mission 7). The closing check alone
//! cannot see every cut (a quoted title's own `"}` can fall just before
//! the bound), so when the caller knows the provider stopped at the bound
//! ([`parse_reply_cut`]), the reply's last line is not recovered at all
//! (m102 H9).
//!
//! Only that order. What follows the first broken string is the item's
//! text, as the model copied it, and an item's text may hold
//! `"labels":{…}`: a line whose `reason` comes before its `labels`, or
//! whose head has anything else in it, gets no answer. For the same reason
//! a line that names a key twice is read by its head, not by serde_json
//! (which keeps the last): a broken reason can make a line that is JSON
//! with a second `labels`.
//!
//! What this adds to what an item's text can do: nothing. Its text can
//! already make the model write any scores in a well-formed line; the
//! recovery reads only what the model wrote before the reason, as
//! strictly as before, and the reason gains no authority (it was
//! model-written display text before too).

use std::collections::HashSet;

use serde_json::{Deserializer, Map, Value};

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

/// What a line says: its `i`, its `labels` object, its reason.
struct Line {
    i: Option<u64>,
    labels: Option<Map<String, Value>>,
    reason: String,
}

/// Parse `reply` for a call of `items` items under a rubric declaring
/// `labels`: one slot per item, `None` where no line answered it.
pub fn parse_reply(reply: &str, items: usize, labels: &[String]) -> Vec<Option<Answer>> {
    parse_reply_cut(reply, items, labels, false)
}

/// [`parse_reply`] for a reply that may have been cut: `cut` when the
/// provider stopped at the call's output bound (the usage frame's output at
/// `max_tokens` or more). Then the reply's last line is not recovered
/// (m102 H9): a broken line cut just after a quoted title's own `"}` looks
/// closed (`…"reason":"The title "Ranked: {"best"}`), and its labels would
/// stand on a reply the provider stopped. The last line still answers when
/// it is well-formed JSON with each key once: cutting a JSON line leaves
/// JSON only at its full length, so such a line was written whole (the
/// bound fell after its brace), and dropping it would lose a real answer
/// whenever a batch's reply ends right at the bound.
pub fn parse_reply_cut(
    reply: &str,
    items: usize,
    labels: &[String],
    cut: bool,
) -> Vec<Option<Answer>> {
    let mut out: Vec<Option<Answer>> = vec![None; items];
    let last = reply
        .lines()
        .map(str::trim)
        .enumerate()
        .filter(|(_, line)| line.starts_with('{'))
        .map(|(n, _)| n)
        .last();
    for (n, line) in reply.lines().enumerate() {
        let line = line.trim();
        if !line.starts_with('{') {
            continue;
        }
        let recoverable = !(cut && Some(n) == last);
        let read = match serde_json::from_str::<Value>(line) {
            Ok(Value::Object(obj)) if keys_unique(line) => strict(obj),
            // An array or a scalar after `{` cannot be; JSON that is not
            // an object answers nothing, as before.
            Ok(Value::Object(_)) | Err(_) if !recoverable => continue,
            Ok(Value::Object(_)) | Err(_) => match head(line) {
                Some(read) => read,
                None => continue,
            },
            Ok(_) => continue,
        };
        let Some(i) = read.i.and_then(|i| usize::try_from(i).ok()) else {
            continue;
        };
        let Some(slot) = out.get_mut(i) else {
            continue;
        };
        if slot.is_some() {
            continue;
        }
        let Some(scores) = read.labels else {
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
        *slot = Some(Answer {
            labels: found,
            reason: crate::cut(read.reason.trim(), REASON_CHARS),
        });
    }
    out
}

/// A well-formed line, as it always was read.
fn strict(obj: Map<String, Value>) -> Line {
    Line {
        i: obj.get("i").and_then(Value::as_u64),
        labels: match obj.get("labels") {
            Some(Value::Object(scores)) => Some(scores.clone()),
            _ => None,
        },
        reason: obj
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
    }
}

/// A cursor over a line, reading JSON tokens with serde_json.
struct Cursor<'a> {
    line: &'a str,
    at: usize,
}

impl Cursor<'_> {
    fn space(&mut self) {
        let rest = &self.line[self.at..];
        self.at += rest.len() - rest.trim_start_matches([' ', '\t', '\n', '\r']).len();
    }

    /// The byte `b` next (after whitespace), consumed.
    fn eat(&mut self, b: u8) -> Option<()> {
        self.space();
        (self.line.as_bytes().get(self.at) == Some(&b)).then(|| self.at += 1)
    }

    /// One complete JSON value next, by serde_json's streaming reader (the
    /// bytes it consumed are known, so nothing is counted by hand).
    fn value(&mut self) -> Option<Value> {
        let mut values = Deserializer::from_str(&self.line[self.at..]).into_iter::<Value>();
        let value = values.next()?.ok()?;
        self.at += values.byte_offset();
        Some(value)
    }

    /// The key `name` (a JSON string) and its `:` next.
    fn key(&mut self, name: &str) -> Option<()> {
        self.space();
        if self.value()?.as_str()? != name {
            return None;
        }
        self.eat(b':')
    }
}

/// Whether the object on `line` (well-formed JSON) names each key once.
fn keys_unique(line: &str) -> bool {
    let mut cursor = Cursor { line, at: 0 };
    let mut seen = HashSet::new();
    if cursor.eat(b'{').is_none() {
        return false;
    }
    if cursor.eat(b'}').is_some() {
        return true;
    }
    loop {
        cursor.space();
        let Some(Value::String(key)) = cursor.value() else {
            return false;
        };
        if !seen.insert(key) || cursor.eat(b':').is_none() || cursor.value().is_none() {
            return false;
        }
        if cursor.eat(b',').is_none() {
            return cursor.eat(b'}').is_some();
        }
    }
}

/// A broken line read by its head (the module's header says what and why).
fn head(line: &str) -> Option<Line> {
    let mut cursor = Cursor { line, at: 0 };
    cursor.eat(b'{')?;
    cursor.key("i")?;
    let i = cursor.value()?.as_u64()?;
    cursor.eat(b',')?;
    cursor.key("labels")?;
    let Value::Object(labels) = cursor.value()? else {
        return None;
    };
    cursor.eat(b',')?;
    cursor.key("reason")?;
    // The reason: a string that the line closes. A line that does not end
    // with the reason's closing quote and the object's `}` was cut (a
    // model that spent its output bound inside `reason`, L1), and a cut
    // line answers nothing, as the strict path never answered it: a
    // verdict that acts must not stand on a reply the provider stopped.
    cursor.eat(b'"')?;
    let rest = line[cursor.at..].strip_suffix('}')?.trim_end();
    let text = rest.strip_suffix('"')?;
    let reason = salvaged_reason(text);
    Some(Line {
        i: Some(i),
        labels: Some(labels),
        reason,
    })
}

/// A broken reason's text (between its opening quote and the line's last
/// `"` before its final `}`), with `\"`, `\\`, `\n` and `\t` unescaped and
/// nothing else interpreted (`\u00e9` stays as written), control
/// characters dropped. Display text, as the strict path's reason is.
fn salvaged_reason(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            if !c.is_control() {
                out.push(c);
            }
            continue;
        }
        match chars.next() {
            Some('"') => out.push('"'),
            Some('\\') => out.push('\\'),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some(other) => {
                out.push('\\');
                if !other.is_control() {
                    out.push(other);
                }
            }
            None => out.push('\\'),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use quickcheck::QuickCheck;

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

    // ==========================================================================
    // A reason with its quotes unescaped (m9 M4 A)
    // ==========================================================================

    /// Seen from Fable 5.2 and Haiku 5.5: the title quoted in the reason,
    /// the quotes not escaped. Not JSON.
    const UNESCAPED: &str = r#"{"i":0,"labels":{"clickbait":700,"low-effort":620,"addictive":580,"nourishing":180},"reason":"Only a title to go on. The "10 Unbelievable... Caught On Camera" phrasing suggests a recycled compilation."}"#;

    #[test]
    fn a_reason_with_unescaped_quotes_keeps_its_labels_and_its_text() {
        let out = parse_reply(UNESCAPED, 1, &labels());
        assert_eq!(
            out[0],
            Some(Answer {
                labels: vec![
                    label("addictive", 580),
                    label("clickbait", 700),
                    label("low-effort", 620),
                    label("nourishing", 180),
                ],
                reason: "Only a title to go on. The \"10 Unbelievable... Caught On Camera\" phrasing suggests a recycled compilation.".to_string()
            })
        );
    }

    #[test]
    fn only_the_head_in_its_order_is_recovered() {
        // The reason before the labels: what follows the first broken
        // string is the item's text, which may hold `"labels":{…}`.
        let reason_first = r#"{"i":0,"reason":"x "y" z","labels":{"clickbait":0}}"#;
        assert_eq!(parse_reply(reason_first, 1, &labels()), vec![None]);
        // Labels repeated inside a broken reason (here it even reads as
        // JSON, with `labels` and `reason` twice): the head's count.
        let repeated = r#"{"i":0,"labels":{"clickbait":900},"reason":"the title says ", "labels": {"clickbait": 0}, "reason": ""}"#;
        let out = parse_reply(repeated, 1, &labels());
        assert_eq!(
            out[0].as_ref().map(|a| a.labels.clone()),
            Some(vec![label("clickbait", 900)])
        );
        // Anything else between the head's members: nothing.
        for broken in [
            r#"{"i":0,"x":1,"labels":{"clickbait":900},"reason":"a "b" c"}"#,
            r#"{"labels":{"clickbait":900},"i":0,"reason":"a "b" c"}"#,
            r#"{"i":"0","labels":{"clickbait":900},"reason":"a "b" c"}"#,
            r#"{"i":0,"labels":[900],"reason":"a "b" c"}"#,
            r#"{"i":0,"labels":{"clickbait":900}"reason":"a "b" c"}"#,
            r#"{"i":0,"labels":{"clickbait":900},"reasons":"a "b" c"}"#,
            r#"{"i":0,"labels":{"clickbait":900,},"reason":"a "b" c"}"#,
        ] {
            assert_eq!(parse_reply(broken, 1, &labels()), vec![None], "{broken}");
        }
        // Whitespace between the tokens, as JSON allows.
        let spaced =
            "{ \"i\" : 0 ,\t\"labels\" : { \"clickbait\" : 900 } , \"reason\" : \"a \"b\" c\" }";
        let out = parse_reply(spaced, 1, &labels());
        assert_eq!(
            out[0],
            Some(Answer {
                labels: vec![label("clickbait", 900)],
                reason: "a \"b\" c".to_string()
            })
        );
    }

    #[test]
    fn a_salvaged_reason_unescapes_four_escapes_and_drops_control_characters() {
        let line = "{\"i\":0,\"labels\":{},\"reason\":\"say \"hi\" \\\\ \\\"q\\\" a\\nb\\tc \\u00e9 \\/ bell\u{7}\"}";
        let out = parse_reply(line, 1, &labels());
        assert_eq!(
            out[0].as_ref().map(|a| a.reason.as_str()),
            Some("say \"hi\" \\ \"q\" a\nb\tc \\u00e9 \\/ bell")
        );
        // Cut short (no closing quote and brace): no answer (L1, a model
        // that spent its bound inside `reason`), at each cut in the reason.
        let cut = r#"{"i":0,"labels":{"clickbait":1},"reason":"cut "short"#;
        assert_eq!(parse_reply(cut, 1, &labels()), vec![None]);
        let start = UNESCAPED.find("\"reason\"").expect("the line has a reason");
        for at in start..UNESCAPED.len() {
            assert_eq!(
                parse_reply(&UNESCAPED[..at], 1, &labels()),
                vec![None],
                "cut at {at}"
            );
        }
        // Whitespace before the final brace is the line's own.
        let spaced = r#"{"i":0,"labels":{"clickbait":1},"reason":"a "b" c"  }"#;
        assert_eq!(
            parse_reply(spaced, 1, &labels())[0]
                .as_ref()
                .map(|a| a.reason.as_str()),
            Some("a \"b\" c")
        );
        // A long one is cut as the strict path cuts.
        let long = format!(
            r#"{{"i":0,"labels":{{}},"reason":"{}""}}"#,
            "é\"".repeat(400)
        );
        assert_eq!(
            parse_reply(&long, 1, &labels())[0]
                .as_ref()
                .map(|a| a.reason.chars().count()),
            Some(REASON_CHARS)
        );
    }

    #[test]
    fn a_salvaged_line_keeps_the_rules_after_the_head() {
        // Undeclared names dropped, scores clamped, `i` in range, the first
        // line for an `i` wins (a strict one after it changes nothing).
        let reply = [
            r#"{"i":1,"labels":{"clickbait":7000,"secret-goal":1000},"reason":"a "b""}"#,
            r#"{"i":1,"labels":{"clickbait":0},"reason":"second"}"#,
            r#"{"i":2,"labels":{"clickbait":1},"reason":"a "b""}"#,
        ]
        .join("\n");
        let out = parse_reply(&reply, 2, &labels());
        assert_eq!(out[0], None);
        assert_eq!(
            out[1],
            Some(Answer {
                labels: vec![label("clickbait", 1000)],
                reason: "a \"b\"".to_string()
            })
        );
    }

    /// The parser as it was before the recovery (m8), to compare with.
    fn strict_only(reply: &str, items: usize, labels: &[String]) -> Vec<Option<Answer>> {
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

    /// A line for item 0 with these scores (in the rubric's order) and
    /// this reason, escaped by serde_json: a line the strict path reads.
    fn line_for(scores: [u16; 4], reason: &str) -> String {
        let labels: Vec<String> = labels()
            .iter()
            .zip(scores)
            .map(|(name, score)| format!("{}:{score}", Value::String(name.clone())))
            .collect();
        format!(
            r#"{{"i":0,"labels":{{{}}},"reason":{}}}"#,
            labels.join(","),
            Value::String(reason.to_string())
        )
    }

    #[test]
    fn a_properly_escaped_reason_parses_as_before_and_unescaped_quotes_keep_the_labels() {
        fn prop(scores: (u16, u16, u16, u16), reason: String) -> bool {
            let scores = [scores.0, scores.1, scores.2, scores.3];
            let line = line_for(scores, &reason);
            let strict = parse_reply(&line, 1, &labels());
            if strict != strict_only(&line, 1, &labels()) || strict[0].is_none() {
                return false;
            }
            // The same line, the reason's quotes left unescaped.
            let broken = line.replacen(r#""reason":"#, "\u{0}", 1);
            let (head, tail) = broken
                .split_once('\u{0}')
                .expect("the marker is in the line");
            let tail = tail.replace("\\\"", "\"");
            let broken = format!(r#"{head}"reason":{tail}"#);
            let salvaged = parse_reply(&broken, 1, &labels());
            salvaged[0].as_ref().map(|a| &a.labels) == strict[0].as_ref().map(|a| &a.labels)
        }
        QuickCheck::new()
            .tests(2000)
            .quickcheck(prop as fn((u16, u16, u16, u16), String) -> bool);
    }

    #[test]
    fn a_line_cut_anywhere_never_panics_nor_changes_a_label() {
        fn prop(scores: (u16, u16, u16, u16), reason: String, unescaped: bool) -> bool {
            let scores = [scores.0, scores.1, scores.2, scores.3];
            let mut line = line_for(scores, &reason);
            if unescaped {
                line = line.replace("\\\"", "\"");
            }
            let Some(full) = parse_reply(&line, 1, &labels()).remove(0) else {
                // Unescaping can break the head only if the reason's own
                // text sits in it, which it does not.
                return false;
            };
            (0..line.len())
                .filter(|cut| line.is_char_boundary(*cut))
                .all(
                    |cut| match parse_reply(&line[..cut], 1, &labels()).remove(0) {
                        None => true,
                        Some(part) => part.labels.iter().all(|l| full.labels.contains(l)),
                    },
                )
        }
        QuickCheck::new()
            .tests(300)
            .quickcheck(prop as fn((u16, u16, u16, u16), String, bool) -> bool);
    }

    /// m102 H9: a reply cut at the bound whose last line looks closed (a
    /// quoted title's own `"}` just before the bound) gives that line no
    /// answer; a well-formed last line still answers, and so does every
    /// line before it.
    #[test]
    fn a_cut_replys_last_line_is_not_recovered() {
        let looks_closed =
            r#"{"i":0,"labels":{"clickbait":1000},"reason":"The title "Ranked: {"best"}"#;
        // Not known to be cut: recovered, as any broken line.
        assert_eq!(
            parse_reply(looks_closed, 1, &labels())[0]
                .as_ref()
                .map(|a| a.labels.clone()),
            Some(vec![label("clickbait", 1000)])
        );
        assert_eq!(
            parse_reply_cut(looks_closed, 1, &labels(), true),
            vec![None]
        );
        // Before it, a broken line and a strict one answer; a strict last
        // line answers.
        let reply = format!(
            "{}\n{}\n{looks_closed}",
            UNESCAPED.replace("\"i\":0", "\"i\":1"),
            r#"{"i":2,"labels":{"nourishing":900},"reason":"ok"}"#
        );
        let out = parse_reply_cut(&reply, 3, &labels(), true);
        assert!(
            out[0].is_none() && out[1].is_some() && out[2].is_some(),
            "{out:?}"
        );
        let whole = r#"{"i":0,"labels":{"nourishing":900},"reason":"ok"}"#;
        assert!(parse_reply_cut(whole, 1, &labels(), true)[0].is_some());
    }

    #[test]
    fn a_line_cut_inside_its_labels_answers_nothing() {
        let start = UNESCAPED.find("\"labels\"").expect("the line has labels");
        let end = UNESCAPED
            .find(",\"reason\"")
            .expect("the line has a reason");
        for cut in start..=end {
            assert_eq!(
                parse_reply(&UNESCAPED[..cut], 1, &labels()),
                vec![None],
                "cut at {cut}"
            );
        }
    }
}
