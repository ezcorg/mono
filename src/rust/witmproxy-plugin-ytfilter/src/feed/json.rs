// SPDX-License-Identifier: AGPL-3.0-only
//! A JSON tree that remembers where every value came from.
//!
//! The plugin edits YouTube's payloads in two small ways (drop array
//! elements, put a prefix in front of a string) and must hand back
//! everything else exactly as YouTube wrote it: key order, the spelling of
//! every number (the watch page's heatmap floats do not survive a
//! parse-and-print), every string escape. Rather than re-serialising a
//! parsed tree and hoping the printer agrees with YouTube's, each node here
//! keeps the byte span of its source text, and [`Node::emit`] copies the
//! source of every subtree that was not edited. Only the containers on the
//! path to an edit are re-written, compactly, from their kept parts.
//!
//! This is why the crate has no `serde_json` at run time: getting the same
//! guarantees from it would take its `preserve_order` and
//! `arbitrary_precision` features, and Cargo unifies features across a
//! workspace build, so every other member's `serde_json` would change
//! behaviour with them (`arbitrary_precision` breaks numbers under
//! `#[serde(flatten)]`, which witmproxy's CLI uses).
//!
//! Strings are not decoded while parsing: a string node is a span, and
//! [`Node::str_value`] decodes it on demand (most strings are never read).

use std::borrow::Cow;

/// How deeply arrays and objects may nest. YouTube's payloads nest about 50
/// deep; the limit bounds the recursion in the parser, in the walks over the
/// tree and in its `Drop`, so hostile input cannot overflow the stack (a
/// wasm guest's stack is 1 MiB).
pub(crate) const MAX_DEPTH: usize = 256;

/// An offset or a child's index as the tree stores it. They always fit:
/// `Feed::parse` refuses bodies over 8 MiB, and a decoded mobile payload is
/// never longer than its literal; a value that did not would saturate (and
/// so point nowhere) rather than wrap.
pub(crate) fn index(i: usize) -> u32 {
    u32::try_from(i).unwrap_or(u32::MAX)
}

/// One JSON value and where its text is in the payload.
#[derive(Debug, Clone)]
pub(crate) struct Node {
    /// Byte offsets of the value's text in the payload, `start..end`.
    /// `u32` keeps nodes small; payloads are capped far below 4 GiB.
    start: u32,
    end: u32,
    /// An array element the plugin dropped. Only meaningful for elements.
    pub(crate) removed: bool,
    /// Something at or below this node was edited, so [`Node::emit`] cannot
    /// copy its source.
    dirty: bool,
    pub(crate) kind: Kind,
}

#[derive(Debug, Clone)]
pub(crate) enum Kind {
    /// `null`, `true`, `false` or a number: its text is its span, verbatim.
    Scalar,
    String {
        /// Whether the source has a backslash escape, i.e. whether reading
        /// it needs decoding rather than a borrow.
        escaped: bool,
        /// JSON-escaped text to emit right after the opening quote (a dry
        /// run's title prefix). The original characters follow untouched.
        prefix: Option<Box<str>>,
    },
    Array(Vec<Node>),
    Object(Vec<Member>),
}

#[derive(Debug, Clone)]
pub(crate) struct Member {
    /// Always a [`Kind::String`] node.
    pub(crate) key: Node,
    pub(crate) value: Node,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParseErrorKind {
    Syntax,
    TooDeep,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ParseError {
    pub(crate) kind: ParseErrorKind,
    /// Byte offset in the text where parsing stopped.
    pub(crate) offset: usize,
}

// ==============================================================================
// Parsing
// ==============================================================================

/// Parse exactly one JSON value starting at `start` (leading whitespace
/// allowed) and return it with the offset just past its last byte. What
/// follows is not looked at: the caller decides whether trailing text is
/// allowed (a JSON body: only whitespace; an HTML script: anything, since
/// the desktop watch page's player script continues after its JSON).
///
/// The text must already be valid UTF-8 (it is a `&str`), so the parser
/// only checks JSON's grammar; it works on bytes because every structural
/// character is ASCII.
pub(crate) fn parse_value(text: &str, start: usize) -> Result<(Node, usize), ParseError> {
    let mut parser = Parser {
        bytes: text.as_bytes(),
        pos: start,
    };
    parser.skip_ws();
    let node = parser.value(0)?;
    Ok((node, parser.pos))
}

/// Parse a whole document: one value, surrounded by nothing but whitespace.
pub(crate) fn parse_document(text: &str) -> Result<Node, ParseError> {
    let (node, end) = parse_value(text, 0)?;
    let rest = text.as_bytes().get(end..).unwrap_or_default();
    match rest.iter().position(|b| !is_ws(*b)) {
        None => Ok(node),
        Some(at) => Err(ParseError {
            kind: ParseErrorKind::Syntax,
            offset: end + at,
        }),
    }
}

fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r')
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn fail<T>(&self, kind: ParseErrorKind) -> Result<T, ParseError> {
        Err(ParseError {
            kind,
            offset: self.pos,
        })
    }

    fn skip_ws(&mut self) {
        while self.peek().is_some_and(is_ws) {
            self.pos += 1;
        }
    }

    fn node(&self, start: usize, kind: Kind) -> Node {
        // Offsets fit: `Feed::parse` refuses bodies over 8 MiB, and a
        // decoded mobile payload is never longer than its literal.
        Node {
            start: index(start),
            end: index(self.pos),
            removed: false,
            dirty: false,
            kind,
        }
    }

    /// One value at `self.pos` (no leading whitespace), nested `depth` deep.
    fn value(&mut self, depth: usize) -> Result<Node, ParseError> {
        let start = self.pos;
        match self.peek() {
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => self.string(),
            Some(b't') => self.literal(start, b"true"),
            Some(b'f') => self.literal(start, b"false"),
            Some(b'n') => self.literal(start, b"null"),
            Some(b'-' | b'0'..=b'9') => self.number(start),
            _ => self.fail(ParseErrorKind::Syntax),
        }
    }

    fn literal(&mut self, start: usize, word: &[u8]) -> Result<Node, ParseError> {
        if self.bytes.get(start..start + word.len()) != Some(word) {
            return self.fail(ParseErrorKind::Syntax);
        }
        self.pos = start + word.len();
        Ok(self.node(start, Kind::Scalar))
    }

    /// `-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?`, kept as written.
    fn number(&mut self, start: usize) -> Result<Node, ParseError> {
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => self.digits(),
            _ => return self.fail(ParseErrorKind::Syntax),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !self.peek().is_some_and(|b| b.is_ascii_digit()) {
                return self.fail(ParseErrorKind::Syntax);
            }
            self.digits();
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !self.peek().is_some_and(|b| b.is_ascii_digit()) {
                return self.fail(ParseErrorKind::Syntax);
            }
            self.digits();
        }
        Ok(self.node(start, Kind::Scalar))
    }

    fn digits(&mut self) {
        while self.peek().is_some_and(|b| b.is_ascii_digit()) {
            self.pos += 1;
        }
    }

    /// A string, validated (escapes well-formed, no raw control characters,
    /// UTF-16 surrogates paired) so that decoding it later cannot fail.
    fn string(&mut self) -> Result<Node, ParseError> {
        let start = self.pos;
        self.pos += 1; // the opening quote
        let mut escaped = false;
        loop {
            match self.peek() {
                None => return self.fail(ParseErrorKind::Syntax),
                Some(b'"') => break,
                Some(b'\\') => {
                    escaped = true;
                    self.pos += 1;
                    match self.peek() {
                        Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => {
                            self.pos += 1;
                        }
                        Some(b'u') => {
                            self.pos += 1;
                            let unit = self.hex4()?;
                            if (0xDC00..0xE000).contains(&unit) {
                                return self.fail(ParseErrorKind::Syntax);
                            }
                            if (0xD800..0xDC00).contains(&unit) {
                                // A high surrogate must be followed by `\u`
                                // and a low one: Rust strings cannot hold a
                                // lone half.
                                if self.bytes.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                    return self.fail(ParseErrorKind::Syntax);
                                }
                                self.pos += 2;
                                let low = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&low) {
                                    return self.fail(ParseErrorKind::Syntax);
                                }
                            }
                        }
                        _ => return self.fail(ParseErrorKind::Syntax),
                    }
                }
                Some(0x00..=0x1F) => return self.fail(ParseErrorKind::Syntax),
                Some(_) => self.pos += 1,
            }
        }
        self.pos += 1; // the closing quote
        Ok(self.node(
            start,
            Kind::String {
                escaped,
                prefix: None,
            },
        ))
    }

    fn hex4(&mut self) -> Result<u32, ParseError> {
        let Some(digits) = self.bytes.get(self.pos..self.pos + 4) else {
            return self.fail(ParseErrorKind::Syntax);
        };
        let mut unit = 0;
        for &b in digits {
            let Some(d) = (b as char).to_digit(16) else {
                return self.fail(ParseErrorKind::Syntax);
            };
            unit = unit * 16 + d;
        }
        self.pos += 4;
        Ok(unit)
    }

    fn array(&mut self, depth: usize) -> Result<Node, ParseError> {
        if depth >= MAX_DEPTH {
            return self.fail(ParseErrorKind::TooDeep);
        }
        let start = self.pos;
        self.pos += 1;
        let mut elements = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(self.node(start, Kind::Array(elements)));
        }
        loop {
            self.skip_ws();
            elements.push(self.value(depth + 1)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => break,
                _ => return self.fail(ParseErrorKind::Syntax),
            }
        }
        self.pos += 1;
        Ok(self.node(start, Kind::Array(elements)))
    }

    fn object(&mut self, depth: usize) -> Result<Node, ParseError> {
        if depth >= MAX_DEPTH {
            return self.fail(ParseErrorKind::TooDeep);
        }
        let start = self.pos;
        self.pos += 1;
        let mut members = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(self.node(start, Kind::Object(members)));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return self.fail(ParseErrorKind::Syntax);
            }
            let key = self.string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return self.fail(ParseErrorKind::Syntax);
            }
            self.pos += 1;
            self.skip_ws();
            let value = self.value(depth + 1)?;
            members.push(Member { key, value });
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => break,
                _ => return self.fail(ParseErrorKind::Syntax),
            }
        }
        self.pos += 1;
        Ok(self.node(start, Kind::Object(members)))
    }
}

// ==============================================================================
// Reading
// ==============================================================================

impl Node {
    pub(crate) fn start(&self) -> usize {
        self.start as usize
    }

    pub(crate) fn end(&self) -> usize {
        self.end as usize
    }

    /// The value's source text.
    pub(crate) fn source<'t>(&self, text: &'t str) -> &'t str {
        // Spans come from parsing this very text and sit on ASCII
        // delimiters, so `get` cannot miss; the fallback only keeps a bug
        // here from becoming a panic on someone's page.
        text.get(self.start()..self.end()).unwrap_or_default()
    }

    /// A string node's value, decoded; `None` for other kinds. Borrows when
    /// the source has no escapes, which is nearly always.
    pub(crate) fn str_value<'t>(&self, text: &'t str) -> Option<Cow<'t, str>> {
        let Kind::String { escaped, .. } = self.kind else {
            return None;
        };
        let inner = text
            .get(self.start() + 1..self.end().saturating_sub(1))
            .unwrap_or_default();
        Some(if escaped {
            Cow::Owned(unescape(inner))
        } else {
            Cow::Borrowed(inner)
        })
    }

    /// Whether a string node's value equals `want`, without allocating for
    /// unescaped strings (all of YouTube's keys).
    pub(crate) fn str_eq(&self, text: &str, want: &str) -> bool {
        self.str_value(text).is_some_and(|s| s == want)
    }

    /// The value of the member named `key`, for an object. Where the key
    /// repeats, the last: what a browser's `JSON.parse` keeps, so what the
    /// page shows (fix round, finding 10).
    pub(crate) fn member(&self, text: &str, key: &str) -> Option<&Node> {
        match &self.kind {
            Kind::Object(members) => members
                .iter()
                .rev()
                .find(|m| m.key.str_eq(text, key))
                .map(|m| &m.value),
            _ => None,
        }
    }

    /// The index, among an object's members, of the (last) member named
    /// `key`.
    pub(crate) fn member_index(&self, text: &str, key: &str) -> Option<usize> {
        match &self.kind {
            Kind::Object(members) => members.iter().rposition(|m| m.key.str_eq(text, key)),
            _ => None,
        }
    }
}

/// Decode the inside of a JSON string the parser has validated.
fn unescape(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('b') => out.push('\u{8}'),
            Some('f') => out.push('\u{c}'),
            Some('n') => out.push('\n'),
            Some('r') => out.push('\r'),
            Some('t') => out.push('\t'),
            Some('u') => {
                let hi = hex4(&mut chars);
                let code = if (0xD800..0xDC00).contains(&hi) {
                    // Validated: `\u` and a low surrogate follow.
                    chars.next();
                    chars.next();
                    let lo = hex4(&mut chars);
                    0x10000 + ((hi - 0xD800) << 10) + (lo.wrapping_sub(0xDC00) & 0x3FF)
                } else {
                    hi
                };
                out.push(char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER));
            }
            // `"`, `\` and `/` stand for themselves.
            Some(other) => out.push(other),
            None => {}
        }
    }
    out
}

fn hex4(chars: &mut std::str::Chars<'_>) -> u32 {
    (0..4).fold(0, |acc, _| {
        acc * 16 + chars.next().and_then(|c| c.to_digit(16)).unwrap_or(0)
    })
}

// ==============================================================================
// Editing and writing back
// ==============================================================================

/// The node at `path` (child indices: array positions, or object member
/// positions), marking every node on the way, and the node itself, as
/// dirty. `None` when the path does not lead anywhere.
pub(crate) fn touch<'n>(root: &'n mut Node, path: &[u32]) -> Option<&'n mut Node> {
    let mut node = root;
    for &step in path {
        node.dirty = true;
        node = match &mut node.kind {
            Kind::Array(elements) => elements.get_mut(step as usize)?,
            Kind::Object(members) => &mut members.get_mut(step as usize)?.value,
            _ => return None,
        };
    }
    node.dirty = true;
    Some(node)
}

/// The node at `path`, read-only.
pub(crate) fn at<'n>(root: &'n Node, path: &[u32]) -> Option<&'n Node> {
    let mut node = root;
    for &step in path {
        node = match &node.kind {
            Kind::Array(elements) => elements.get(step as usize)?,
            Kind::Object(members) => &members.get(step as usize)?.value,
            _ => return None,
        };
    }
    Some(node)
}

impl Node {
    /// Append this value's text, with its edits, to `out`. A subtree nobody
    /// edited is its source, byte for byte; an edited container is written
    /// compactly (`[a,b]`, `{"k":v}`) from its kept parts, each of which is
    /// again its source unless edited; member keys keep their source
    /// spelling, including whatever sat between the key and the value.
    #[cfg(test)] // `Feed::encode` always goes through `emit_inserting`.
    pub(crate) fn emit(&self, text: &str, out: &mut String) {
        self.emit_inserting(text, out, None);
    }

    /// [`Node::emit`], with `insert`: the path (relative to this node) of
    /// an array, and JSON text to write as that array's first element (the
    /// plugin's notice). Kept beside the tree rather than in it, so no
    /// node grows and no element's index shifts under the paths that
    /// [`super::Feed`] keeps; the path must have been [`touch`]ed, so the
    /// walk down to it re-writes rather than copies.
    pub(crate) fn emit_inserting(
        &self,
        text: &str,
        out: &mut String,
        insert: Option<(&[u32], &str)>,
    ) {
        if !self.dirty {
            out.push_str(self.source(text));
            return;
        }
        // The part of `insert` that lies under child `i`.
        let below = |i: usize| {
            insert.and_then(|(path, entry)| match path.split_first() {
                Some((&step, rest)) if step as usize == i => Some((rest, entry)),
                _ => None,
            })
        };
        match &self.kind {
            Kind::Scalar => out.push_str(self.source(text)),
            Kind::String { prefix, .. } => {
                let source = self.source(text);
                match (prefix, source.strip_prefix('"')) {
                    (Some(prefix), Some(rest)) => {
                        out.push('"');
                        out.push_str(prefix);
                        out.push_str(rest);
                    }
                    _ => out.push_str(source),
                }
            }
            Kind::Array(elements) => {
                out.push('[');
                let mut first = true;
                if let Some(([], entry)) = insert {
                    out.push_str(entry);
                    first = false;
                }
                for (i, element) in elements.iter().enumerate().filter(|(_, e)| !e.removed) {
                    if !first {
                        out.push(',');
                    }
                    first = false;
                    element.emit_inserting(text, out, below(i));
                }
                out.push(']');
            }
            Kind::Object(members) => {
                out.push('{');
                for (i, member) in members.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    // `"key"`, then the colon and any whitespace, verbatim.
                    out.push_str(
                        text.get(member.key.start()..member.value.start())
                            .unwrap_or_default(),
                    );
                    member.value.emit_inserting(text, out, below(i));
                }
                out.push('}');
            }
        }
    }
}

/// Escape `value` as the inside of a JSON string, the way YouTube's
/// serializer writes it: compact, non-ASCII literal, `"` and `\` and
/// control characters escaped, and `<`, `>`, `&` as `\u003c`, `\u003e`,
/// `\u0026` so the text can never close the `<script>` it sits in.
pub(crate) fn escape_into(value: &str, out: &mut String) {
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '<' | '>' | '&' => out.push_str(&format!("\\u{:04x}", c as u32)),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use quickcheck::{Arbitrary, Gen, QuickCheck};

    /// The tree as a `serde_json::Value`, through the decoding readers, to
    /// compare against `serde_json`'s reading of the same text.
    fn to_value(node: &Node, text: &str) -> serde_json::Value {
        match &node.kind {
            Kind::Scalar => {
                serde_json::from_str(node.source(text)).expect("scalars are valid JSON")
            }
            Kind::String { .. } => {
                serde_json::Value::String(node.str_value(text).expect("a string").into_owned())
            }
            Kind::Array(elements) => elements
                .iter()
                .filter(|e| !e.removed)
                .map(|e| to_value(e, text))
                .collect(),
            Kind::Object(members) => serde_json::Value::Object(
                members
                    .iter()
                    .map(|m| {
                        (
                            m.key
                                .str_value(text)
                                .expect("keys are strings")
                                .into_owned(),
                            to_value(&m.value, text),
                        )
                    })
                    .collect(),
            ),
        }
    }

    /// Arbitrary JSON, biased towards what makes parsers and escapers
    /// trip: nesting, `<>&`, quotes, controls, astral characters, floats.
    #[derive(Debug, Clone)]
    struct Json(serde_json::Value);

    impl Arbitrary for Json {
        fn arbitrary(g: &mut Gen) -> Self {
            fn gen_value(g: &mut Gen, depth: usize) -> serde_json::Value {
                use serde_json::Value;
                let pick = u8::arbitrary(g) % if depth > 4 { 4 } else { 6 };
                match pick {
                    0 => Value::Null,
                    1 => Value::Bool(bool::arbitrary(g)),
                    2 => {
                        if bool::arbitrary(g) {
                            Value::from(i64::arbitrary(g))
                        } else {
                            serde_json::Number::from_f64(f64::arbitrary(g))
                                .map(Value::Number)
                                .unwrap_or(Value::Null)
                        }
                    }
                    3 => {
                        let mut s = String::arbitrary(g);
                        if bool::arbitrary(g) {
                            s.push_str("</script><&>\"\\\u{1}\u{1F600}'");
                        }
                        Value::String(s)
                    }
                    4 => (0..usize::arbitrary(g) % 5)
                        .map(|_| gen_value(g, depth + 1))
                        .collect(),
                    _ => Value::Object(
                        (0..usize::arbitrary(g) % 5)
                            .map(|_| (String::arbitrary(g), gen_value(g, depth + 1)))
                            .collect(),
                    ),
                }
            }
            Json(gen_value(g, 0))
        }
    }

    #[test]
    fn reads_what_serde_json_writes() {
        fn prop(json: Json) -> bool {
            let text = serde_json::to_string(&json.0).expect("a Value serialises");
            let pretty = serde_json::to_string_pretty(&json.0).expect("a Value serialises");
            // Compared with serde_json's own reading of the text, not with
            // `json.0`: without its `float_roundtrip` feature serde_json
            // may read a float back one ulp off what it wrote.
            [text, pretty].iter().all(|text| {
                let node = parse_document(text).expect("serde_json writes valid JSON");
                let mut out = String::new();
                node.emit(text, &mut out);
                let read: serde_json::Value = serde_json::from_str(text).expect("valid");
                to_value(&node, text) == read && out == *text
            })
        }
        QuickCheck::new()
            .tests(500)
            .quickcheck(prop as fn(Json) -> bool);
    }

    #[test]
    fn dropping_elements_emits_what_serde_json_would() {
        // Drop every other element of every array, here and in a
        // `serde_json` copy, and compare the two readings.
        fn drop_odd(v: &mut serde_json::Value) {
            match v {
                serde_json::Value::Array(a) => {
                    let mut i = 0;
                    a.retain(|_| {
                        i += 1;
                        i % 2 == 1
                    });
                    a.iter_mut().for_each(drop_odd);
                }
                serde_json::Value::Object(m) => m.values_mut().for_each(drop_odd),
                _ => {}
            }
        }
        fn drop_odd_nodes(node: &mut Node) {
            match &mut node.kind {
                Kind::Array(elements) => {
                    for (i, e) in elements.iter_mut().enumerate() {
                        e.removed = i % 2 == 1;
                        drop_odd_nodes(e);
                    }
                }
                Kind::Object(members) => members
                    .iter_mut()
                    .for_each(|m| drop_odd_nodes(&mut m.value)),
                _ => {}
            }
            node.dirty = true;
        }
        fn prop(json: Json) -> bool {
            let text = serde_json::to_string(&json.0).expect("a Value serialises");
            let mut node = parse_document(&text).expect("serde_json writes valid JSON");
            drop_odd_nodes(&mut node);
            let mut out = String::new();
            node.emit(&text, &mut out);
            let mut want: serde_json::Value = serde_json::from_str(&text).expect("valid");
            drop_odd(&mut want);
            serde_json::from_str::<serde_json::Value>(&out).ok() == Some(want)
        }
        QuickCheck::new()
            .tests(300)
            .quickcheck(prop as fn(Json) -> bool);
    }

    #[test]
    fn numbers_keep_their_spelling() {
        // The float from REPORT.md that a parse-and-print shortens.
        let text = r#"{"heat":[0.26197600399760962,1E+2,-0,1.50]}"#;
        let mut node = parse_document(text).expect("valid");
        let heat = index(node.member_index(text, "heat").expect("present"));
        touch(&mut node, &[heat, 1]).expect("present").removed = true;
        let mut out = String::new();
        node.emit(text, &mut out);
        assert_eq!(out, r#"{"heat":[0.26197600399760962,-0,1.50]}"#);
    }

    #[test]
    fn rejects_what_json_does_not_allow() {
        for bad in [
            "",
            "{",
            "[1,]",
            "{\"a\"}",
            "01",
            "1.",
            "-",
            "\"\\x41\"",
            "\"\u{1}\"",
            "\"\\ud800\"",
            "\"\\udc00\"",
            "\"\\ud800\\u0041\"",
            "[1] x",
            "tru",
            "{1:2}",
        ] {
            assert!(parse_document(bad).is_err(), "accepted {bad:?}");
        }
    }

    #[test]
    fn nesting_is_bounded_without_overflowing_the_stack() {
        let deep = "[".repeat(1_000_000);
        let err = parse_document(&deep).expect_err("too deep");
        assert_eq!(err.kind, ParseErrorKind::TooDeep);
        let ok = format!("{}{}", "[".repeat(MAX_DEPTH), "]".repeat(MAX_DEPTH));
        assert!(parse_document(&ok).is_ok());
    }

    #[test]
    fn escapes_like_youtube() {
        let mut out = String::new();
        escape_into("a<b>&\"\\\n\u{1}é😀/", &mut out);
        assert_eq!(out, "a\\u003cb\\u003e\\u0026\\\"\\\\\\n\\u0001é😀/");
    }
}
