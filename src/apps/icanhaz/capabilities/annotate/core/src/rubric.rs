// SPDX-License-Identifier: AGPL-3.0-only
//! The rubric: the configuration the user edits in the tray (the daemon's
//! builtin `annotate` declaration), parsed from its text forms.
//!
//! Its fields fall in two halves. The **public criteria** (`labels`,
//! `heuristics`, `rules`, `model`) decide what the model is asked and so what
//! a stored label means; only they are in [`Rubric::version`]. The **private**
//! half (`policy`, `goals`) decides the user's verdict over the labels and is
//! never in a prompt or a stored record. `batch` and `shared-store` are cost
//! and storage choices; they change neither.

use sha2::{Digest as _, Sha256};

use crate::lp;
use crate::record::Label;

// ==============================================================================
// Defaults: what the daemon declares and the tray pre-fills
// ==============================================================================

/// The four default labels, one per line, `name: what it means`.
pub const DEFAULT_LABELS: &str = "\
clickbait: the title or thumbnail promises more than the content delivers, or withholds the point to force a click
low-effort: thin, padded, recycled or mass-produced material with little original work behind it
addictive: built to keep you watching or scrolling (outrage, endless hooks, cliffhangers, variable rewards) more than to inform or enrich
nourishing: leaves a thoughtful person better off: they learn something true, gain a skill, see a craft done well, or are genuinely moved";

/// General guidance on what is worth attention: the public half of "is this
/// worth my time", the same for everyone using these criteria.
pub const DEFAULT_HEURISTICS: &str = "\
Judge the content, not its popularity. Something is worth attention when it rewards it: it teaches something accurate, shows real skill or care, offers a perspective worth weighing, or connects a person to something that matters to them. It is not worth attention when it is engineered to capture attention instead: manufactured urgency or outrage, curiosity gaps, exaggerated claims, padding to stretch watch time, or repackaged material with nothing added. Long or demanding is not the same as nourishing, and light entertainment made with craft is not low-effort. When an item gives too little to go on, say so in the reason and keep scores near the middle rather than guessing high or low.";

/// The default verdict policy over the default labels: first match wins.
pub const DEFAULT_POLICY: &str = "\
not-worth-it: clickbait >= 700
not-worth-it: addictive >= 700
not-worth-it: low-effort >= 800
worth-it: nourishing >= 700";

/// The model asked when the rubric names none.
pub const DEFAULT_MODEL: &str = "claude-haiku-5-5";

/// Items per model call.
pub const DEFAULT_BATCH: usize = 20;
/// The most items one model call may carry (also the per-call item limit).
pub const MAX_BATCH: usize = crate::MAX_ITEMS;
/// At most this many labels: every one is scored for every item, and each
/// costs output tokens.
pub const MAX_LABELS: usize = 16;

// ==============================================================================
// The parsed rubric
// ==============================================================================

/// A label the rubric declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LabelDef {
    /// Lowercase ASCII letters, digits and `-`, at most 32 characters.
    pub name: String,
    pub meaning: String,
}

/// `label: phrase, phrase, …`: a case-insensitive match of any phrase in the
/// title or the text drafts `label` at 1000.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rule {
    pub label: String,
    /// Lowercased.
    pub phrases: Vec<String>,
}

/// The user's verdict, from their policy over the labels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    WorthIt,
    NotWorthIt,
    Undecided,
}

/// A comparison in a policy line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cmp {
    Ge,
    Gt,
    Le,
    Lt,
}

impl Cmp {
    fn holds(self, score: u16, threshold: u16) -> bool {
        match self {
            Cmp::Ge => score >= threshold,
            Cmp::Gt => score > threshold,
            Cmp::Le => score <= threshold,
            Cmp::Lt => score < threshold,
        }
    }
}

/// `verdict: label op threshold`, e.g. `not-worth-it: clickbait >= 700`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyLine {
    pub verdict: Verdict,
    pub label: String,
    pub cmp: Cmp,
    pub threshold: u16,
}

/// One configured value, as the daemon's `settings.get` hands it over.
#[derive(Debug, Clone, PartialEq)]
pub enum Setting {
    Text(String),
    Flag(bool),
    Number(f64),
}

/// The rubric in force.
#[derive(Debug, Clone, PartialEq)]
pub struct Rubric {
    pub labels: Vec<LabelDef>,
    pub heuristics: String,
    pub rules: Vec<Rule>,
    pub model: String,
    pub batch: usize,
    pub policy: Vec<PolicyLine>,
    /// Stored and shown; not yet sent anywhere (personal fit is "Next").
    pub goals: String,
    pub shared_store: bool,
}

/// Lines that carry something: trimmed, neither blank nor a `#` comment,
/// with their 1-based line numbers for errors.
fn lines(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.lines()
        .enumerate()
        .map(|(n, l)| (n + 1, l.trim()))
        .filter(|(_, l)| !l.is_empty() && !l.starts_with('#'))
}

fn valid_label_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Parse `labels`: one per line, `name: what it means`.
pub fn parse_labels(text: &str) -> Result<Vec<LabelDef>, String> {
    let mut out: Vec<LabelDef> = Vec::new();
    for (n, line) in lines(text) {
        let (name, meaning) = line
            .split_once(':')
            .ok_or_else(|| format!("labels, line {n}: `name: what it means`"))?;
        let name = name.trim().to_ascii_lowercase();
        if !valid_label_name(&name) {
            return Err(format!(
                "labels, line {n}: `{name}` is not a label name (lowercase letters, digits and `-`, at most 32)"
            ));
        }
        if out.iter().any(|l| l.name == name) {
            return Err(format!("labels, line {n}: `{name}` is declared twice"));
        }
        out.push(LabelDef {
            name,
            meaning: crate::cut(meaning.trim(), 300),
        });
    }
    if out.is_empty() {
        return Err("labels: the rubric declares none".to_string());
    }
    if out.len() > MAX_LABELS {
        return Err(format!(
            "labels: {} declared, at most {MAX_LABELS}",
            out.len()
        ));
    }
    Ok(out)
}

fn known<'a>(labels: &'a [LabelDef], name: &str) -> Option<&'a str> {
    labels
        .iter()
        .find(|l| l.name == name)
        .map(|l| l.name.as_str())
}

/// Parse `rules`: one per line, `label: phrase, phrase, …`, over declared
/// labels.
pub fn parse_rules(text: &str, labels: &[LabelDef]) -> Result<Vec<Rule>, String> {
    let mut out = Vec::new();
    for (n, line) in lines(text) {
        let (label, phrases) = line
            .split_once(':')
            .ok_or_else(|| format!("rules, line {n}: `label: phrase, phrase`"))?;
        let label = label.trim().to_ascii_lowercase();
        let label = known(labels, &label)
            .ok_or_else(|| format!("rules, line {n}: `{label}` is not a declared label"))?;
        let phrases: Vec<String> = phrases
            .split(',')
            .map(|p| p.trim().to_lowercase())
            .filter(|p| !p.is_empty())
            .collect();
        if phrases.is_empty() {
            return Err(format!("rules, line {n}: no phrase for `{label}`"));
        }
        out.push(Rule {
            label: label.to_string(),
            phrases,
        });
    }
    Ok(out)
}

/// Why `policy` does not parse: the line and what is wrong there, never
/// the text. `policy` is the user's own (private: no error, log line or
/// wire reply may carry it), and the label a line names may be the user's
/// even when only the public labels changed, so nothing of a line is
/// quoted, whatever it holds (host review H4: redacting a quoted part
/// after the fact was undone by a backtick in the user's own text).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PolicyError {
    /// The line, counted from 1 as an editor does.
    pub line: usize,
    pub problem: PolicyProblem,
}

/// What is wrong with a policy line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PolicyProblem {
    /// No `:` between the verdict and the condition.
    NoColon,
    /// The verdict is neither `worth-it` nor `not-worth-it`.
    Verdict,
    /// No `>=`, `>`, `<=` or `<`.
    NoComparison,
    /// The label is not among the rubric's declared labels.
    UndeclaredLabel,
    /// The score is not a whole number 0 to 1000.
    Score,
}

impl std::fmt::Display for PolicyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let what = match self.problem {
            PolicyProblem::NoColon => "a line reads `not-worth-it: clickbait >= 700`",
            PolicyProblem::Verdict => "the verdict is not `worth-it` or `not-worth-it`",
            PolicyProblem::NoComparison => "no comparison (`>=`, `>`, `<=`, `<`)",
            PolicyProblem::UndeclaredLabel => "the label is not one of the declared labels",
            PolicyProblem::Score => "the score is not a whole number 0 to 1000",
        };
        write!(f, "policy, line {}: {what}", self.line)
    }
}

impl std::error::Error for PolicyError {}

/// Parse `policy`: one per line, `worth-it|not-worth-it: label op number`
/// with `op` one of `>=`, `>`, `<=`, `<` and the number 0..=1000. Its
/// errors quote nothing ([`PolicyError`]).
pub fn parse_policy(text: &str, labels: &[LabelDef]) -> Result<Vec<PolicyLine>, PolicyError> {
    let mut out = Vec::new();
    for (n, line) in lines(text) {
        let fail = |problem| PolicyError { line: n, problem };
        let (verdict, condition) = line
            .split_once(':')
            .ok_or_else(|| fail(PolicyProblem::NoColon))?;
        let verdict = match verdict.trim() {
            "worth-it" => Verdict::WorthIt,
            "not-worth-it" => Verdict::NotWorthIt,
            _ => return Err(fail(PolicyProblem::Verdict)),
        };
        // Two-character operators first, so `>=` is not read as `>`.
        let (at, cmp, width) = [
            (">=", Cmp::Ge),
            ("<=", Cmp::Le),
            (">", Cmp::Gt),
            ("<", Cmp::Lt),
        ]
        .iter()
        .find_map(|(op, cmp)| condition.find(op).map(|at| (at, *cmp, op.len())))
        .ok_or_else(|| fail(PolicyProblem::NoComparison))?;
        let label = condition
            .get(..at)
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let number = condition.get(at + width..).unwrap_or_default().trim();
        let label = known(labels, &label).ok_or_else(|| fail(PolicyProblem::UndeclaredLabel))?;
        let threshold: u16 = number
            .parse()
            .ok()
            .filter(|t| *t <= 1000)
            .ok_or_else(|| fail(PolicyProblem::Score))?;
        out.push(PolicyLine {
            verdict,
            label: label.to_string(),
            cmp,
            threshold,
        });
    }
    Ok(out)
}

impl Rubric {
    /// The rubric from the configured values (`settings.get`). Text fields
    /// that are absent or blank take the defaults above, except `rules` and
    /// `goals`, which default to none. No settings at all is no rubric: a
    /// component the daemon did not ship has no declaration, so it gets
    /// nothing to label with rather than someone else's criteria.
    pub fn from_settings(settings: &[(String, Setting)]) -> Result<Self, String> {
        if settings.is_empty() {
            return Err("no rubric is configured for this provider".to_string());
        }
        let text = |name: &str| -> Option<&str> {
            settings.iter().find_map(|(n, v)| match v {
                Setting::Text(t) if n == name && !t.trim().is_empty() => Some(t.as_str()),
                _ => None,
            })
        };
        let labels = parse_labels(text("labels").unwrap_or(DEFAULT_LABELS))?;
        let rules = parse_rules(text("rules").unwrap_or(""), &labels)?;
        let policy = parse_policy(text("policy").unwrap_or(DEFAULT_POLICY), &labels)
            .map_err(|e| e.to_string())?;
        let batch = settings
            .iter()
            .find_map(|(n, v)| match v {
                Setting::Number(b) if n == "batch" => Some(*b),
                _ => None,
            })
            .filter(|b| b.is_finite() && *b >= 1.0)
            // The largest whole batch size not above the setting, at most
            // MAX_BATCH (a search, not a float cast that could truncate).
            .map(|b| (1..=MAX_BATCH).rev().find(|n| *n as f64 <= b).unwrap_or(1))
            .unwrap_or(DEFAULT_BATCH);
        let shared_store = settings
            .iter()
            .any(|(n, v)| n == "shared-store" && *v == Setting::Flag(true));
        Ok(Rubric {
            labels,
            heuristics: text("heuristics")
                .unwrap_or(DEFAULT_HEURISTICS)
                .trim()
                .to_string(),
            rules,
            model: text("model").unwrap_or(DEFAULT_MODEL).trim().to_string(),
            batch,
            policy,
            goals: text("goals").unwrap_or("").trim().to_string(),
            shared_store,
        })
    }

    /// The label names, in declared order.
    pub fn label_names(&self) -> Vec<String> {
        self.labels.iter().map(|l| l.name.clone()).collect()
    }

    /// `r1-` and 16 hex of SHA-256 over the public criteria: the prompt
    /// template's version, the canonicaliser's, the labels, the heuristics,
    /// the rules and the model, as parsed (so reformatting a line does not
    /// split the store). Nothing private: `policy`, `goals`, `batch` and
    /// `shared-store` are not in it, so editing them keeps every stored
    /// label valid.
    pub fn version(&self) -> String {
        let mut input = Vec::new();
        lp(&mut input, b"icanhaz-annotate-rubric/1");
        lp(&mut input, crate::prompt::TEMPLATE_VERSION.as_bytes());
        lp(&mut input, crate::subject::CANONICALIZER_VERSION.as_bytes());
        input.extend_from_slice(&(self.labels.len() as u64).to_be_bytes());
        for l in &self.labels {
            lp(&mut input, l.name.as_bytes());
            lp(&mut input, l.meaning.as_bytes());
        }
        lp(&mut input, self.heuristics.as_bytes());
        input.extend_from_slice(&(self.rules.len() as u64).to_be_bytes());
        for r in &self.rules {
            lp(&mut input, r.label.as_bytes());
            input.extend_from_slice(&(r.phrases.len() as u64).to_be_bytes());
            for p in &r.phrases {
                lp(&mut input, p.as_bytes());
            }
        }
        lp(&mut input, self.model.as_bytes());
        let hex = format!("{:x}", Sha256::digest(&input));
        format!("r1-{}", hex.get(..16).unwrap_or(&hex))
    }

    /// The verdict: the first policy line whose label is present and whose
    /// comparison holds, else `undecided`. A label the annotation does not
    /// carry matches no line (absent is not zero).
    pub fn verdict(&self, labels: &[Label]) -> Verdict {
        self.policy
            .iter()
            .find(|line| {
                labels
                    .iter()
                    .find(|l| l.name == line.label)
                    .is_some_and(|l| line.cmp.holds(l.score, line.threshold))
            })
            .map(|line| line.verdict)
            .unwrap_or(Verdict::Undecided)
    }
}

#[cfg(test)]
mod tests {

    /// B1: the three-line value the tray's text area and `@file:` store
    /// (last newline included) is three labels to the annotator.
    #[test]
    fn three_lines_are_three_labels() {
        let three = "clickbait: promises more\nnourishing: worth it\nrage: angers on purpose\n";
        let labels = parse_labels(three).expect("three labels");
        let names: Vec<&str> = labels.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(names, ["clickbait", "nourishing", "rage"]);
    }
    use super::*;

    fn settings(pairs: &[(&str, Setting)]) -> Vec<(String, Setting)> {
        pairs
            .iter()
            .map(|(n, v)| ((*n).to_string(), v.clone()))
            .collect()
    }

    fn text(s: &str) -> Setting {
        Setting::Text(s.to_string())
    }

    fn defaults() -> Rubric {
        Rubric::from_settings(&settings(&[("model", text("echo"))])).unwrap()
    }

    #[test]
    fn the_defaults_parse() {
        let r = defaults();
        assert_eq!(
            r.label_names(),
            ["clickbait", "low-effort", "addictive", "nourishing"]
        );
        assert_eq!(r.policy.len(), 4);
        assert_eq!(r.batch, DEFAULT_BATCH);
        assert!(!r.shared_store);
        assert!(r.version().starts_with("r1-") && r.version().len() == 19);
    }

    #[test]
    fn no_settings_is_no_rubric() {
        assert!(
            Rubric::from_settings(&[])
                .unwrap_err()
                .contains("no rubric")
        );
    }

    #[test]
    fn the_version_covers_the_public_criteria_only() {
        let base = defaults().version();
        let with = |extra: (&str, Setting)| {
            Rubric::from_settings(&settings(&[("model", text("echo")), extra]))
                .unwrap()
                .version()
        };
        assert_ne!(with(("rules", text("clickbait: you won't believe"))), base);
        assert_ne!(with(("heuristics", text("Prefer primary sources."))), base);
        let more = format!("{DEFAULT_LABELS}\nrage-bait: made to anger");
        assert_ne!(with(("labels", text(&more))), base);
        assert_ne!(
            Rubric::from_settings(&settings(&[("model", text("claude-sonnet-4-5"))]))
                .unwrap()
                .version(),
            base
        );
        // The private half and the cost and storage choices do not.
        assert_eq!(with(("policy", text("worth-it: nourishing >= 100"))), base);
        assert_eq!(
            with(("goals", text("learn Rust; less doomscrolling"))),
            base
        );
        assert_eq!(with(("batch", Setting::Number(5.0))), base);
        assert_eq!(with(("shared-store", Setting::Flag(true))), base);
        // Reformatting a rule is the same rule.
        assert_eq!(
            with(("rules", text("clickbait: you won't believe,  shocking"))),
            with(("rules", text("  CLICKBAIT :You Won't Believe, shocking  ")))
        );
    }

    #[test]
    fn rules_policy_and_labels_are_checked_against_each_other() {
        let labels = parse_labels(DEFAULT_LABELS).unwrap();
        assert!(
            parse_rules("rage: grr", &labels)
                .unwrap_err()
                .contains("not a declared")
        );
        assert!(
            parse_rules("clickbait:  , ", &labels)
                .unwrap_err()
                .contains("no phrase")
        );
        assert!(parse_policy("great: nourishing > 5", &labels).is_err());
        assert!(parse_policy("worth-it: nourishing >= 1001", &labels).is_err());
        assert!(parse_policy("worth-it: nourishing 5", &labels).is_err());
        assert!(parse_labels("Bad Name: x").is_err());
        assert!(parse_labels("a: x\na: y").unwrap_err().contains("twice"));
        let many: String = (0..=MAX_LABELS).map(|i| format!("l{i}: x\n")).collect();
        assert!(parse_labels(&many).unwrap_err().contains("at most"));
        let p = parse_policy(
            "# comment\n\nworth-it: nourishing>800\nnot-worth-it: clickbait <= 3",
            &labels,
        )
        .unwrap();
        assert_eq!(p[0].cmp, Cmp::Gt);
        assert_eq!(p[0].threshold, 800);
        assert_eq!(p[1].cmp, Cmp::Le);
    }

    #[test]
    fn the_policy_decides_by_the_first_matching_line() {
        let r = defaults();
        let label = |name: &str, score: u16| Label {
            name: name.to_string(),
            score,
        };
        assert_eq!(r.verdict(&[label("clickbait", 900)]), Verdict::NotWorthIt);
        assert_eq!(
            r.verdict(&[label("nourishing", 900), label("clickbait", 900)]),
            Verdict::NotWorthIt,
            "the first line wins"
        );
        assert_eq!(r.verdict(&[label("nourishing", 900)]), Verdict::WorthIt);
        assert_eq!(r.verdict(&[label("nourishing", 300)]), Verdict::Undecided);
        assert_eq!(r.verdict(&[]), Verdict::Undecided);
        // `<` on an absent label does not match: absent is not zero.
        let low = Rubric {
            policy: parse_policy("worth-it: clickbait < 100", &r.labels).unwrap(),
            ..r
        };
        assert_eq!(low.verdict(&[]), Verdict::Undecided);
        assert_eq!(low.verdict(&[label("clickbait", 0)]), Verdict::WorthIt);
    }

    #[test]
    fn batch_is_clamped() {
        let b = |v: f64| {
            Rubric::from_settings(&settings(&[("batch", Setting::Number(v))]))
                .unwrap()
                .batch
        };
        assert_eq!(b(1.0), 1);
        assert_eq!(b(1e9), MAX_BATCH);
        assert_eq!(b(0.0), DEFAULT_BATCH);
        assert_eq!(b(f64::NAN), DEFAULT_BATCH);
    }
}
