// SPDX-License-Identifier: AGPL-3.0-only
//! The shareable record, and the bytes it is stored as.
//!
//! An annotation is a judgement of *this content* under *these criteria* by
//! *this producer*. Nothing private is in it: not the goals, the policy, the
//! verdict, or who asked. Its stored encoding is canonical (JSON, keys in
//! record order, labels sorted by name, integers only, no whitespace), so
//! the stored bytes are what a signature will cover when exchange is built,
//! and two daemons that agree on an annotation agree on its bytes.

use serde_json::Value;

use crate::{Field, sha256};

/// A label's score: 0 (does not apply) to 1000 (certainly applies).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Label {
    pub name: String,
    pub score: u16,
}

/// Who or what produced an annotation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Producer {
    /// An identifier this daemon minted for annotating: not its broker
    /// identity, which is also its network address.
    pub annotator: String,
    /// The model as the rubric names it; `rules` when no model ran.
    pub model: String,
    /// The rubric version.
    pub rubric: String,
}

/// The record (`types.annotation`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Annotation {
    pub subject: String,
    pub content: String,
    /// Sorted by name, one per name.
    pub labels: Vec<Label>,
    pub reason: String,
    pub producer: Producer,
    /// Unix seconds.
    pub created: u64,
    pub extensions: Vec<Field>,
}

/// The longest `reason` kept, in characters.
pub const REASON_CHARS: usize = 280;

fn json_string(s: &str) -> String {
    // serde_json's string escaping is deterministic, which is all the
    // canonical form needs of it.
    Value::String(s.to_string()).to_string()
}

impl Annotation {
    /// The canonical stored bytes.
    pub fn encode(&self) -> Vec<u8> {
        let mut labels = self.labels.clone();
        labels.sort();
        labels.dedup_by(|a, b| a.name == b.name);
        let labels: Vec<String> = labels
            .iter()
            .map(|l| {
                format!(
                    "{{\"name\":{},\"score\":{}}}",
                    json_string(&l.name),
                    l.score
                )
            })
            .collect();
        let extensions: Vec<String> = self
            .extensions
            .iter()
            .map(|f| {
                format!(
                    "{{\"name\":{},\"value\":{}}}",
                    json_string(&f.name),
                    json_string(&f.value)
                )
            })
            .collect();
        format!(
            "{{\"subject\":{},\"content\":{},\"labels\":[{}],\"reason\":{},\"producer\":{{\"annotator\":{},\"model\":{},\"rubric\":{}}},\"created\":{},\"extensions\":[{}]}}",
            json_string(&self.subject),
            json_string(&self.content),
            labels.join(","),
            json_string(&self.reason),
            json_string(&self.producer.annotator),
            json_string(&self.producer.model),
            json_string(&self.producer.rubric),
            self.created,
            extensions.join(",")
        )
        .into_bytes()
    }

    /// Read stored bytes back, refusing anything that is not exactly the
    /// canonical encoding of an annotation (a row some other code wrote, a
    /// torn write): a store hit must be a record this code would write.
    pub fn decode(bytes: &[u8]) -> Result<Self, String> {
        let v: Value = serde_json::from_slice(bytes).map_err(|e| format!("not JSON: {e}"))?;
        let s = |v: &Value, k: &str| -> Result<String, String> {
            v.get(k)
                .and_then(Value::as_str)
                .map(str::to_string)
                .ok_or_else(|| format!("`{k}` is not a string"))
        };
        let list = |k: &str| -> Result<Vec<Value>, String> {
            v.get(k)
                .and_then(Value::as_array)
                .cloned()
                .ok_or_else(|| format!("`{k}` is not a list"))
        };
        let labels = list("labels")?
            .iter()
            .map(|l| {
                let score = l
                    .get("score")
                    .and_then(Value::as_u64)
                    .and_then(|n| u16::try_from(n).ok())
                    .filter(|n| *n <= 1000)
                    .ok_or("a label's `score` is not 0..=1000")?;
                Ok(Label {
                    name: s(l, "name")?,
                    score,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let extensions = list("extensions")?
            .iter()
            .map(|f| {
                Ok(Field {
                    name: s(f, "name")?,
                    value: s(f, "value")?,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let producer = v.get("producer").ok_or("no `producer`")?;
        let decoded = Annotation {
            subject: s(&v, "subject")?,
            content: s(&v, "content")?,
            labels,
            reason: s(&v, "reason")?,
            producer: Producer {
                annotator: s(producer, "annotator")?,
                model: s(producer, "model")?,
                rubric: s(producer, "rubric")?,
            },
            created: v
                .get("created")
                .and_then(Value::as_u64)
                .ok_or("`created` is not an integer")?,
            extensions,
        };
        if decoded.encode() != bytes {
            return Err("not the canonical encoding".to_string());
        }
        Ok(decoded)
    }
}

// ==============================================================================
// Where things are kept
// ==============================================================================

// Keys in the component's state space. The subject is hashed (a URL can be
// long and holds characters a key prefix should not), and both the subject
// and the content are in the key: a hit needs both, so a caller that lies
// about a subject's content stores an answer to its own lie. Every key
// starts with its kind and the rubric version, so a rubric change deletes
// the previous version's rows with one prefix per kind.

fn tail(subject: &str, content: &str) -> String {
    let subject = sha256(subject.as_bytes());
    let hex = subject.strip_prefix("sha256:").unwrap_or(&subject);
    format!("{hex}/{content}")
}

/// Where an annotation is stored: `a/<rubric>/<sha256(subject)>/<content>`.
pub fn annotation_key(rubric: &str, subject: &str, content: &str) -> String {
    format!("a/{rubric}/{}", tail(subject, content))
}

/// The ten-minute mark of an item the model gave no answer for.
pub fn failed_key(rubric: &str, subject: &str, content: &str) -> String {
    format!("f/{rubric}/{}", tail(subject, content))
}

/// The sixty-second mark of an item a call is paying for now.
pub fn pending_key(rubric: &str, subject: &str, content: &str) -> String {
    format!("p/{rubric}/{}", tail(subject, content))
}

/// The prefixes a rubric version's rows live under, for `delete-prefix`.
pub fn version_prefixes(rubric: &str) -> [String; 3] {
    [
        format!("a/{rubric}/"),
        format!("f/{rubric}/"),
        format!("p/{rubric}/"),
    ]
}

/// The rubric version a space was last used with.
pub const VERSION_KEY: &str = "rubric-version";
/// The annotator id, in the provider space.
pub const ANNOTATOR_KEY: &str = "annotator";

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Annotation {
        Annotation {
            subject: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
            content: "sha256:00".to_string(),
            labels: vec![
                Label {
                    name: "nourishing".to_string(),
                    score: 120,
                },
                Label {
                    name: "clickbait".to_string(),
                    score: 1000,
                },
            ],
            reason: "rule: \"you won't believe\"".to_string(),
            producer: Producer {
                annotator: "an-0123".to_string(),
                model: "echo".to_string(),
                rubric: "r1-0011223344556677".to_string(),
            },
            created: 1_763_000_000,
            extensions: vec![],
        }
    }

    #[test]
    fn the_encoding_is_canonical_and_round_trips() {
        let a = sample();
        let bytes = a.encode();
        assert_eq!(
            String::from_utf8(bytes.clone()).unwrap(),
            r#"{"subject":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","content":"sha256:00","labels":[{"name":"clickbait","score":1000},{"name":"nourishing","score":120}],"reason":"rule: \"you won't believe\"","producer":{"annotator":"an-0123","model":"echo","rubric":"r1-0011223344556677"},"created":1763000000,"extensions":[]}"#
        );
        let back = Annotation::decode(&bytes).unwrap();
        assert_eq!(back.encode(), bytes);
        // Label order in memory does not change the bytes.
        let mut reordered = a.clone();
        reordered.labels.reverse();
        assert_eq!(reordered.encode(), bytes);
    }

    #[test]
    fn non_canonical_bytes_are_refused() {
        let spaced = String::from_utf8(sample().encode())
            .unwrap()
            .replacen(":", ": ", 1);
        assert!(Annotation::decode(spaced.as_bytes()).is_err());
        let float = String::from_utf8(sample().encode())
            .unwrap()
            .replace("\"score\":120", "\"score\":120.0");
        assert!(Annotation::decode(float.as_bytes()).is_err());
        assert!(Annotation::decode(b"[]").is_err());
        assert!(Annotation::decode(b"").is_err());
    }

    #[test]
    fn keys_carry_kind_version_subject_and_content() {
        let k = annotation_key("r1-x", "https://example.org/", "sha256:ab");
        assert!(k.starts_with("a/r1-x/"));
        assert!(k.ends_with("/sha256:ab"));
        assert_ne!(
            k,
            annotation_key("r1-x", "https://example.org/other", "sha256:ab")
        );
        assert!(failed_key("r1-x", "s", "c").starts_with("f/r1-x/"));
        assert!(pending_key("r1-x", "s", "c").starts_with("p/r1-x/"));
    }
}
