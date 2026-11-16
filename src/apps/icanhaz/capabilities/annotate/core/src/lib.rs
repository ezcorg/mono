// SPDX-License-Identifier: AGPL-3.0-only
//! The `annotate` capability's logic, apart from its glue (see
//! `docs/agent-2026-11-13/annotate.md` for the design).
//!
//! The capability labels content under **public criteria** (a rubric's
//! labels, heuristics, rules and model) and computes the user's **private
//! verdict** from those labels by their policy. The split decides what is in
//! which value here: everything that reaches the model, the stored record or
//! the rubric version is public; the policy and goals are only ever read by
//! [`rubric::Rubric::verdict`].
//!
//! The pieces, in the order a call uses them:
//!
//! - [`subject`]: the canonical key for what is being judged.
//! - [`prepare`]: an item cut to what the prompt shows, and the digest of
//!   exactly that ([`Prepared::content`]).
//! - [`rubric`]: the configuration, parsed from its text forms, and its
//!   version.
//! - [`prompt`]: the system prompt and the draft lines (one per item).
//! - [`frames`] and [`reply`]: the inference stream read into text, and the
//!   text parsed strictly into answers.
//! - [`record`]: the shareable annotation and its canonical stored bytes.
//! - [`confirm`]: which verdicts are judged again alone before they act.

pub mod confirm;
pub mod frames;
pub mod prompt;
pub mod record;
pub mod refusal;
pub mod reply;
pub mod rubric;
pub mod subject;

use sha2::{Digest as _, Sha256};

// ==============================================================================
// Items, as the capability receives them
// ==============================================================================

/// One piece of an item's content (`types.part`). `role` is `text`,
/// `transcript` or `image`; a role this version does not use is ignored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    pub role: String,
    pub media_type: String,
    pub data: Vec<u8>,
}

/// A named value (`types.field`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Field {
    pub name: String,
    pub value: String,
}

impl Field {
    pub fn new(name: &str, value: &str) -> Self {
        Field {
            name: name.to_string(),
            value: value.to_string(),
        }
    }
}

/// What is being judged (`types.item`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Item {
    pub subject: String,
    pub medium: String,
    /// What identifies the content: part of the digest.
    pub metadata: Vec<Field>,
    /// What changes between loads: shown to the model, not digested.
    pub context: Vec<Field>,
    pub parts: Vec<Part>,
}

// ==============================================================================
// Hard limits
// ==============================================================================

// A scope clause on the annotate grant sees `call.args.mode` but cannot see
// inside the item list, so nothing but the component bounds a call. Over a
// limit is `invalid`, before any state is read or any model is asked.

/// Items per call.
pub const MAX_ITEMS: usize = 64;
/// Bytes per part.
pub const MAX_PART_BYTES: usize = 16 * 1024;
/// Bytes per call: every string and part, summed.
pub const MAX_CALL_BYTES: usize = 256 * 1024;

/// Refuse a call over a hard limit, naming the limit.
pub fn check_limits(items: &[Item]) -> Result<(), String> {
    if items.len() > MAX_ITEMS {
        return Err(format!(
            "{} items: at most {MAX_ITEMS} per call",
            items.len()
        ));
    }
    let mut total = 0usize;
    for (i, item) in items.iter().enumerate() {
        total = total
            .saturating_add(item.subject.len())
            .saturating_add(item.medium.len());
        for f in item.metadata.iter().chain(item.context.iter()) {
            total = total
                .saturating_add(f.name.len())
                .saturating_add(f.value.len());
        }
        for p in &item.parts {
            if p.data.len() > MAX_PART_BYTES {
                return Err(format!(
                    "item {i}: a `{}` part of {} bytes: at most {MAX_PART_BYTES} per part",
                    p.role,
                    p.data.len()
                ));
            }
            total = total
                .saturating_add(p.role.len())
                .saturating_add(p.media_type.len())
                .saturating_add(p.data.len());
        }
    }
    if total > MAX_CALL_BYTES {
        return Err(format!("{total} bytes: at most {MAX_CALL_BYTES} per call"));
    }
    Ok(())
}

// ==============================================================================
// Preparing an item: what the prompt shows, and its digest
// ==============================================================================

// The digest covers exactly what the model is shown of the content, cut the
// same way, so two items that look the same to the model share an answer
// and two that do not, do not. `context` (view counts, "3 days ago") is
// shown and not digested: it changes on every load, and a digest over it
// would never hit.

/// Characters of `text` parts the prompt shows (and the digest covers).
pub const TEXT_CHARS: usize = 2_000;
/// Characters of `transcript` parts.
pub const TRANSCRIPT_CHARS: usize = 8_000;
/// Characters of a metadata value.
pub const METADATA_VALUE_CHARS: usize = 1_000;
/// Characters of a context value (not digested; shown only).
pub const CONTEXT_VALUE_CHARS: usize = 200;
/// Characters of a field name.
pub const NAME_CHARS: usize = 64;

/// The first `n` characters of `s`.
pub fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// An item as the capability uses it: its canonical subject, its content
/// digest, and the normalised, cut view the prompt shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prepared {
    /// The canonical subject (see [`subject::canonical_subject`]); the
    /// content digest when the caller gave none.
    pub subject: String,
    /// `sha256:<hex>` over the canonical encoding of what was judged.
    pub content: String,
    /// Trimmed, ASCII-lowercased.
    pub medium: String,
    /// Names normalised like `medium`, values trimmed and cut; sorted by name
    /// with duplicates kept in the order given.
    pub metadata: Vec<Field>,
    /// Normalised like `metadata`, in the order given.
    pub context: Vec<Field>,
    /// The `text` and `transcript` parts, in order, each cut.
    pub parts: Vec<(Role, String)>,
}

/// The part roles this version reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Text,
    Transcript,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Text => "text",
            Role::Transcript => "transcript",
        }
    }
}

fn norm_name(name: &str) -> String {
    cut(&name.trim().to_ascii_lowercase(), NAME_CHARS)
}

/// Normalise and cut `item`, digest it, and canonicalise its subject.
pub fn prepare(item: &Item) -> Prepared {
    let medium = cut(&item.medium.trim().to_ascii_lowercase(), NAME_CHARS);
    let mut metadata: Vec<Field> = item
        .metadata
        .iter()
        .map(|f| Field {
            name: norm_name(&f.name),
            value: cut(f.value.trim(), METADATA_VALUE_CHARS),
        })
        .collect();
    // Stable: duplicates keep the order the caller gave them in.
    metadata.sort_by(|a, b| a.name.cmp(&b.name));
    let context = item
        .context
        .iter()
        .map(|f| Field {
            name: norm_name(&f.name),
            value: cut(f.value.trim(), CONTEXT_VALUE_CHARS),
        })
        .collect();
    let parts: Vec<(Role, String)> = item
        .parts
        .iter()
        .filter_map(|p| {
            let (role, limit) = match p.role.trim() {
                "text" => (Role::Text, TEXT_CHARS),
                "transcript" => (Role::Transcript, TRANSCRIPT_CHARS),
                // `image` and roles from later versions: not read, not digested.
                _ => return None,
            };
            Some((role, cut(&String::from_utf8_lossy(&p.data), limit)))
        })
        .collect();
    let content = digest(&medium, &metadata, &parts);
    let subject = subject::canonical_subject(&item.subject).unwrap_or_else(|| content.clone());
    Prepared {
        subject,
        content,
        medium,
        metadata,
        context,
        parts,
    }
}

/// Append `bytes` with its length in front (u64, big-endian), so no value
/// can pose as a separator or as the next field.
pub(crate) fn lp(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
    out.extend_from_slice(bytes);
}

/// `sha256:<hex>` of `bytes`.
pub fn sha256(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

/// The content digest over the prepared (normalised, cut) view: a domain
/// tag, `medium`, the sorted metadata, then the read parts in order, every
/// value and every count length-prefixed.
fn digest(medium: &str, metadata: &[Field], parts: &[(Role, String)]) -> String {
    let mut input = Vec::new();
    lp(&mut input, b"icanhaz-annotate-content/1");
    lp(&mut input, medium.as_bytes());
    input.extend_from_slice(&(metadata.len() as u64).to_be_bytes());
    for f in metadata {
        lp(&mut input, f.name.as_bytes());
        lp(&mut input, f.value.as_bytes());
    }
    input.extend_from_slice(&(parts.len() as u64).to_be_bytes());
    for (role, text) in parts {
        lp(&mut input, role.as_str().as_bytes());
        lp(&mut input, text.as_bytes());
    }
    sha256(&input)
}

impl Prepared {
    /// The value of the first metadata field named `name`.
    pub fn meta(&self, name: &str) -> Option<&str> {
        self.metadata
            .iter()
            .find(|f| f.name == name)
            .map(|f| f.value.as_str())
    }

    /// The text parts, joined: what a rule matches against beside the title.
    pub fn text(&self) -> String {
        self.joined(Role::Text)
    }

    /// The parts of `role`, joined by a blank line.
    pub fn joined(&self, role: Role) -> String {
        self.parts
            .iter()
            .filter(|(r, _)| *r == role)
            .map(|(_, t)| t.as_str())
            .collect::<Vec<_>>()
            .join("\n\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use quickcheck::QuickCheck;

    fn video(title: &str, views: &str) -> Item {
        Item {
            subject: "https://youtu.be/dQw4w9WgXcQ?si=share".to_string(),
            medium: "video".to_string(),
            metadata: vec![
                Field::new("title", title),
                Field::new("channel", "Rick Astley"),
            ],
            context: vec![
                Field::new("views", views),
                Field::new("published", "3 days ago"),
            ],
            parts: vec![Part {
                role: "text".to_string(),
                media_type: "text/plain".to_string(),
                data: b"The official video.".to_vec(),
            }],
        }
    }

    #[test]
    fn the_digest_ignores_context_and_sees_a_title_change() {
        let a = prepare(&video("Never Gonna Give You Up", "1.2M"));
        let b = prepare(&video("Never Gonna Give You Up", "1.3M"));
        let c = prepare(&video("Never Gonna Give You Up (Remastered)", "1.2M"));
        assert_eq!(a.content, b.content);
        assert_ne!(a.content, c.content);
        assert_eq!(a.subject, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert!(a.content.starts_with("sha256:") && a.content.len() == 7 + 64);
    }

    #[test]
    fn the_digest_ignores_metadata_order_and_unread_roles_but_not_text() {
        let a = prepare(&video("T", "1"));
        let mut reordered = video("T", "1");
        reordered.metadata.reverse();
        reordered.parts.push(Part {
            role: "image".to_string(),
            media_type: "image/png".to_string(),
            data: vec![0, 1, 2],
        });
        assert_eq!(a.content, prepare(&reordered).content);
        let mut other_text = video("T", "1");
        other_text.parts[0].data = b"A different video.".to_vec();
        assert_ne!(a.content, prepare(&other_text).content);
    }

    #[test]
    fn the_digest_covers_text_only_as_far_as_the_prompt_shows_it() {
        let long = |tail: &str| Item {
            medium: "article".to_string(),
            parts: vec![Part {
                role: "text".to_string(),
                media_type: "text/plain".to_string(),
                data: format!("{}{tail}", "a".repeat(TEXT_CHARS)).into_bytes(),
            }],
            ..Item::default()
        };
        assert_eq!(prepare(&long("x")).content, prepare(&long("y")).content);
    }

    #[test]
    fn length_prefixes_keep_fields_apart() {
        // "ab" + "c" and "a" + "bc" must not digest alike.
        let item = |name: &str, value: &str| Item {
            metadata: vec![Field::new(name, value)],
            ..Item::default()
        };
        assert_ne!(
            prepare(&item("ab", "c")).content,
            prepare(&item("a", "bc")).content
        );
    }

    #[test]
    fn an_item_with_no_subject_is_keyed_by_its_content() {
        let mut item = video("T", "1");
        item.subject = String::new();
        let p = prepare(&item);
        assert_eq!(p.subject, p.content);
    }

    #[test]
    fn the_digest_ignores_any_context() {
        fn prop(context: Vec<(String, String)>) -> bool {
            let base = video("A title", "1");
            let mut with = base.clone();
            with.context = context
                .into_iter()
                .map(|(name, value)| Field { name, value })
                .collect();
            prepare(&base).content == prepare(&with).content
        }
        QuickCheck::new()
            .tests(500)
            .quickcheck(prop as fn(Vec<(String, String)>) -> bool);
    }

    #[test]
    fn limits_are_enforced() {
        let many = vec![Item::default(); MAX_ITEMS + 1];
        assert!(check_limits(&many).unwrap_err().contains("at most 64"));
        let big_part = Item {
            parts: vec![Part {
                role: "text".to_string(),
                media_type: "text/plain".to_string(),
                data: vec![b'a'; MAX_PART_BYTES + 1],
            }],
            ..Item::default()
        };
        assert!(check_limits(&[big_part]).unwrap_err().contains("per part"));
        let part = Part {
            role: "text".to_string(),
            media_type: "text/plain".to_string(),
            data: vec![b'a'; MAX_PART_BYTES],
        };
        let heavy = Item {
            parts: vec![part; 4],
            ..Item::default()
        };
        assert!(
            check_limits(&vec![heavy; 5])
                .unwrap_err()
                .contains("per call")
        );
        assert!(check_limits(&[video("T", "1")]).is_ok());
    }
}
