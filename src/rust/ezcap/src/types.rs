// SPDX-License-Identifier: AGPL-3.0-only
//! Rust mirrors of `ezco:ezcap/types`.

use crate::canon;
use serde::{Deserialize, Serialize};
use std::fmt;

/// How a capability may be used: two CEL expressions. See `wit/ezcap.wit`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Scope {
    /// Evaluated once per event: should the holder run at all.
    pub when: String,
    /// Evaluated per call on the minted resource: may this call proceed.
    pub allow: String,
}

/// Why a scope or a narrowing was refused at the canonical entry
/// ([`Scope::canonical`], [`Narrowing::canonical`]): which field, and the
/// parser's reason.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("`{field}` {error}")]
pub struct ScopeError {
    pub field: &'static str,
    pub error: canon::ParseError,
}

/// The canonical text of one clause, or why it has none.
fn canonical_field(field: &'static str, text: &str) -> Result<String, ScopeError> {
    canon::canonical(text).map_err(|error| ScopeError { field, error })
}

/// `text`'s canonical form when it has one, else `text` as given (which
/// every entry point then refuses): what the convenience constructors build.
fn canonical_or_raw(text: String) -> String {
    canon::canonical(&text).unwrap_or(text)
}

impl Scope {
    /// A scope that admits everything: a plain grant.
    pub fn unrestricted() -> Self {
        Scope {
            when: "true".to_string(),
            allow: "true".to_string(),
        }
    }

    /// Scope with only a call clause (the common case for non-event
    /// capabilities), in canonical form when it parses. A clause that does
    /// not parse is kept as given, and refused wherever it is used.
    pub fn allow(expr: impl Into<String>) -> Self {
        Scope {
            when: "true".to_string(),
            allow: canonical_or_raw(expr.into()),
        }
    }

    /// The entry every scope passes through before it is shown, stored,
    /// compared or compiled: both fields parsed and printed back in the one
    /// canonical form (see [`crate::canon`]). What a caller wrote is never
    /// used past this point; anything without a canonical form (a comment,
    /// an unbalanced bracket, the optional syntax, …) is refused here with
    /// the reason.
    pub fn canonical(&self) -> Result<Scope, ScopeError> {
        Ok(Scope {
            when: canonical_field("when", &self.when)?,
            allow: canonical_field("allow", &self.allow)?,
        })
    }

    /// Whether both fields are already their canonical text: what the
    /// membrane requires of anything it compiles, so a path that skipped
    /// [`Scope::canonical`] fails closed instead of compiling raw text.
    pub fn is_canonical(&self) -> bool {
        self.canonical().is_ok_and(|c| c == *self)
    }

    /// The scope a child instance gets when this one is narrowed: every field
    /// is conjoined with the extra clause. Appending is the *only* way a scope
    /// changes, which is what makes containment structural. Over canonical
    /// fields the result is canonical: `(parent) && (extra)` is how the
    /// printer writes `And(parent, extra)`.
    pub fn narrowed(&self, extra: &Narrowing) -> Scope {
        Scope {
            when: conjoin(&self.when, extra.when.as_deref()),
            allow: conjoin(&self.allow, extra.allow.as_deref()),
        }
    }

    /// Whether `other` admits no more than this scope: field by field, the
    /// same tree, or this field with clauses conjoined onto it the way
    /// [`Scope::narrowed`] conjoins them, decided over the parsed
    /// expressions ([`canon::contains`]), never over their text. An
    /// unrestricted field (`true`) contains every field. A field that does
    /// not parse is contained by nothing. Nothing is inferred about the
    /// expressions' meaning: a clause rewritten to an equivalent one is not
    /// recognised as contained, and needs a fresh decision.
    pub fn contains(&self, other: &Scope) -> bool {
        clause_contains(&self.when, &other.when) && clause_contains(&self.allow, &other.allow)
    }
}

impl Scope {
    /// The scope that admits only what both admit: what an application
    /// enforces when it proposed `self` and a decider (a daemon, a human)
    /// answered `other`, so no answer can make a grant wider than what was
    /// proposed, nor wider than what was answered.
    ///
    /// Both scopes pass the one entry first ([`Scope::canonical`]): a field
    /// with no canonical form refuses the whole meet. Then, field by field,
    /// over the parsed expressions ([`canon::contains`], [`canon::and`]):
    /// when one field is contained in the other (the usual answer: the
    /// proposal with the human's clauses appended, or the proposal as is),
    /// the contained one is the result, so the text is the one consent
    /// showed; otherwise their conjunction, `(self) && (other)`. The result
    /// is canonical.
    ///
    /// The meet is as sound as [`canon::contains`]: a containment it
    /// misses only costs a conjunction (safe), but one it wrongly reports
    /// would adopt the wider side. Literal equality is exact for that reason
    /// (`-0.0` is not `0.0`; re-review D3).
    pub fn meet(&self, other: &Scope) -> Result<Scope, ScopeError> {
        let mine = self.canonical()?;
        let theirs = other.canonical()?;
        Ok(Scope {
            when: meet_field("when", &mine.when, &theirs.when)?,
            allow: meet_field("allow", &mine.allow, &theirs.allow)?,
        })
    }
}

/// See [`Scope::meet`]: two canonical clauses' meet, as canonical text.
fn meet_field(field: &'static str, mine: &str, theirs: &str) -> Result<String, ScopeError> {
    let parse = |text: &str| canon::parse(text).map_err(|error| ScopeError { field, error });
    let (mine, theirs) = (parse(mine)?, parse(theirs)?);
    let met = if canon::contains(&mine, &theirs) {
        theirs
    } else if canon::contains(&theirs, &mine) {
        mine
    } else {
        canon::and(mine, theirs)
    };
    Ok(met.to_string())
}

/// See [`Scope::contains`].
fn clause_contains(base: &str, other: &str) -> bool {
    match (canon::parse(base), canon::parse(other)) {
        (Ok(base), Ok(other)) => canon::contains(&base, &other),
        _ => false,
    }
}

/// What a narrowing adds. `None` leaves that field as the parent's.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Narrowing {
    pub when: Option<String>,
    pub allow: Option<String>,
}

impl Narrowing {
    /// A call clause, canonical when it parses (see [`Scope::allow`]).
    pub fn allow(expr: impl Into<String>) -> Self {
        Narrowing {
            when: None,
            allow: Some(canonical_or_raw(expr.into())),
        }
    }
    /// An event clause, canonical when it parses (see [`Scope::allow`]).
    pub fn when(expr: impl Into<String>) -> Self {
        Narrowing {
            when: Some(canonical_or_raw(expr.into())),
            allow: None,
        }
    }

    /// Nothing added.
    pub fn is_empty(&self) -> bool {
        self.when.as_deref().is_none_or(|s| s.trim().is_empty())
            && self.allow.as_deref().is_none_or(|s| s.trim().is_empty())
    }

    /// [`Scope::canonical`] for a narrowing: each clause parsed and printed
    /// back, an empty one dropped. A clause that parses on its own is one
    /// expression, so conjoined as `(parent) && (clause)` it stays inside
    /// its parentheses.
    pub fn canonical(&self) -> Result<Narrowing, ScopeError> {
        let one = |field: &'static str, c: Option<&str>| -> Result<Option<String>, ScopeError> {
            match c.map(str::trim).filter(|c| !c.is_empty()) {
                None => Ok(None),
                Some(c) => canonical_field(field, c).map(Some),
            }
        };
        Ok(Narrowing {
            when: one("when", self.when.as_deref())?,
            allow: one("allow", self.allow.as_deref())?,
        })
    }

    /// Whether every clause is a *closed* expression: one that parses on its
    /// own, so conjoining it cannot reach outside its own parentheses. See
    /// [`clause_is_closed`].
    pub fn is_closed(&self) -> bool {
        self.canonical().is_ok()
    }

    /// Both narrowings, in order: what a chain of appended clauses adds up to.
    pub fn and(&self, other: &Narrowing) -> Narrowing {
        let both = |a: Option<&str>, b: Option<&str>| -> Option<String> {
            match (
                a.map(str::trim).filter(|s| !s.is_empty()),
                b.map(str::trim).filter(|s| !s.is_empty()),
            ) {
                (None, None) => None,
                (Some(a), None) => Some(a.to_string()),
                (None, Some(b)) => Some(b.to_string()),
                (Some(a), Some(b)) => Some(conjoin(a, Some(b))),
            }
        };
        Narrowing {
            when: both(self.when.as_deref(), other.when.as_deref()),
            allow: both(self.allow.as_deref(), other.allow.as_deref()),
        }
    }
}

/// Whether `expr` is a closed CEL expression: empty, or one that parses on
/// its own (see [`crate::canon`]). Conjunction appends `(base) && (extra)`,
/// so an `extra` such as `true) || (true` would escape its parentheses and
/// widen the result; one that parses is a single expression, which a pair of
/// parentheses keeps whole. This used to be a bracket count over the text,
/// which a `//` comment defeated (CEL skips the rest of the line, brackets
/// and all); the parser refuses comments outright.
pub fn clause_is_closed(expr: &str) -> bool {
    expr.trim().is_empty() || canon::parse(expr).is_ok()
}

/// `base && extra` in canonical form: built as a tree and printed, so a
/// chain of narrowings prints the way the printer prints a chain (flat), and
/// the result is what [`Scope::canonical`] would make of it. A side that does
/// not parse is conjoined as text, and refused wherever the result is used.
fn conjoin(base: &str, extra: Option<&str>) -> String {
    match extra.map(str::trim) {
        None | Some("") => base.to_string(),
        Some(extra) => match (canon::parse(base), canon::parse(extra)) {
            // `true && x` is `x` (see `canon::and`).
            (Ok(b), Ok(e)) => canon::and(b, e).to_string(),
            _ if base.trim() == "true" => extra.to_string(),
            _ => format!("({base}) && ({extra})"),
        },
    }
}

/// A WIT path naming an interface, a resource, or a method:
/// `ns:pkg/iface`, `ns:pkg/iface@0.1.0`, `ns:pkg/iface.resource`,
/// `ns:pkg/iface.resource.method`, `ns:pkg/iface.function`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Kind(pub String);

/// The parsed parts of a [`Kind`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KindParts {
    /// `ns:pkg`
    pub package: String,
    /// `iface`
    pub interface: String,
    /// `0.1.0`, if given.
    pub version: Option<String>,
    /// Dotted path after the interface: `[]`, `[resource]`, `[resource, method]`, `[function]`.
    pub path: Vec<String>,
}

impl Kind {
    pub fn new(s: impl Into<String>) -> Self {
        Kind(s.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Split the path. Errors on anything that is not `ns:pkg/iface[@ver][.a[.b]]`.
    pub fn parse(&self) -> Result<KindParts, KindError> {
        let s = self.0.as_str();
        let (package, rest) = s.split_once('/').ok_or(KindError::MissingInterface)?;
        if !package.contains(':') || package.starts_with(':') || package.ends_with(':') {
            return Err(KindError::BadPackage);
        }
        // `iface`, then an optional `@MAJOR.MINOR.PATCH` (digits and dots; a
        // `-pre`/`+build` suffix is allowed only when nothing follows), then
        // an optional dotted path.
        let iface_end = rest.find(['@', '.']).unwrap_or(rest.len());
        let interface = &rest[..iface_end];
        if interface.is_empty() {
            return Err(KindError::MissingInterface);
        }
        let mut tail = &rest[iface_end..];
        let mut version = None;
        if let Some(v) = tail.strip_prefix('@') {
            let core_end = v
                .find(|c: char| !(c.is_ascii_digit() || c == '.'))
                .unwrap_or(v.len());
            let (core, after) = v.split_at(core_end);
            // The core may not end with a `.` that belongs to the path.
            let core = core.trim_end_matches('.');
            if core.is_empty() {
                return Err(KindError::BadPath);
            }
            if after.starts_with(['-', '+']) {
                version = Some(v.to_string());
                tail = "";
            } else {
                version = Some(core.to_string());
                tail = &v[core.len()..];
            }
        }
        let path: Vec<String> = match tail {
            "" => Vec::new(),
            t => t
                .strip_prefix('.')
                .ok_or(KindError::BadPath)?
                .split('.')
                .map(str::to_string)
                .collect(),
        };
        if path.len() > 2 || path.iter().any(String::is_empty) {
            return Err(KindError::BadPath);
        }
        Ok(KindParts {
            package: package.to_string(),
            interface: interface.to_string(),
            version,
            path,
        })
    }
}

impl fmt::Display for Kind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum KindError {
    #[error("kind must start with `ns:pkg/`")]
    BadPackage,
    #[error("kind names no interface")]
    MissingInterface,
    #[error("kind path may be `iface`, `iface.item` or `iface.resource.method`")]
    BadPath,
}

/// A request for, or description of, one capability.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Capability {
    pub kind: Kind,
    pub scope: Scope,
}

impl Capability {
    pub fn new(kind: impl Into<String>, scope: Scope) -> Self {
        Capability {
            kind: Kind::new(kind),
            scope,
        }
    }
}

/// Why a call on a capability did not proceed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
pub enum CapabilityError {
    /// Never granted, or revoked.
    #[error("capability unavailable")]
    Unavailable,
    /// Granted, but outside `allow`. Carries the scope rendered as a sentence.
    #[error("denied: {0}")]
    Denied(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_meet_is_never_wider_than_either_side() {
        let scope = |when: &str, allow: &str| Scope {
            when: when.to_string(),
            allow: allow.to_string(),
        };
        let proposed = scope("true", r#"call.args.key.startsWith("seen/")"#);
        // A wide answer leaves the proposal.
        assert_eq!(
            proposed.meet(&Scope::unrestricted()).expect("canonical"),
            proposed.canonical().expect("canonical")
        );
        // A narrowing of the proposal is kept as it is.
        let narrowed = proposed.narrowed(&Narrowing::allow("size(call.args.key) < 64"));
        assert_eq!(proposed.meet(&narrowed).expect("canonical"), narrowed);
        // An unrelated answer is conjoined, the proposal first.
        let other = scope("request.host() == \"a.example\"", "call.args.key == \"x\"");
        let met = proposed.meet(&other).expect("canonical");
        assert_eq!(met.when, r#"request.host() == "a.example""#);
        assert_eq!(
            met.allow,
            r#"(call.args.key.startsWith("seen/")) && (call.args.key == "x")"#
        );
        assert!(proposed.contains(&met) && met.is_canonical());
        // An answer with no canonical form refuses the meet.
        assert!(proposed.meet(&scope("true", "true // ) || (true")).is_err());
        assert!(proposed.meet(&scope("true) || (true", "true")).is_err());
    }

    #[test]
    fn kind_parses_paths() {
        let k = Kind::new("witmproxy:plugin/capabilities.local-storage-client.set");
        let p = match k.parse() {
            Ok(p) => p,
            Err(e) => panic!("{e}"),
        };
        assert_eq!(p.package, "witmproxy:plugin");
        assert_eq!(p.interface, "capabilities");
        assert_eq!(p.version, None);
        assert_eq!(p.path, vec!["local-storage-client", "set"]);

        let k = Kind::new("icanhaz:nocap/fs@0.1.0");
        let p = match k.parse() {
            Ok(p) => p,
            Err(e) => panic!("{e}"),
        };
        assert_eq!(p.version.as_deref(), Some("0.1.0"));
        assert!(p.path.is_empty());

        let k = Kind::new("icanhaz:nocap/process@0.1.0.spawn");
        let p = match k.parse() {
            Ok(p) => p,
            Err(e) => panic!("{e}"),
        };
        assert_eq!(p.version.as_deref(), Some("0.1.0"));
        assert_eq!(p.path, vec!["spawn"]);

        let k = Kind::new("a:b/c@1.0.0-rc.1");
        let p = match k.parse() {
            Ok(p) => p,
            Err(e) => panic!("{e}"),
        };
        assert_eq!(p.version.as_deref(), Some("1.0.0-rc.1"));

        assert_eq!(Kind::new("nope").parse(), Err(KindError::MissingInterface));
        assert_eq!(Kind::new("a/b.c.d.e").parse(), Err(KindError::BadPackage));
        assert_eq!(Kind::new("a:b/c.d.e.f").parse(), Err(KindError::BadPath));
    }

    #[test]
    fn closed_clauses_balance_outside_string_literals() {
        for ok in [
            "true",
            "",
            r#"call.args.key.startsWith("seen/")"#,
            r#"call.args.key == ")" || call.args.key == "(""#,
            "call.args.key == ')'",
            r#"call.args.key == r"\)""#,
            r#"call.args.key == b"(""#,
            r#"call.args.key in ["a", "b"]"#,
            r#"{"a": 1}["a"] == 1"#,
            r#"call.args.key == """)""""#,
            r#"call.args.key == "\")""#,
            "size(call.args.key) < (1 + 2)",
            "b == 1 && r == 2",
        ] {
            assert!(clause_is_closed(ok), "{ok:?} should be closed");
        }
        for bad in [
            "true) || (true",
            "(true",
            "true)",
            r#"true) || ("" == ""#,
            r#"true) || (1 == 1 || "" == ""#,
            "[1, 2)",
            r#"call.args.key == "unterminated"#,
            "a(]",
        ] {
            assert!(!clause_is_closed(bad), "{bad:?} should not be closed");
        }
        assert!(Narrowing::allow("x").is_closed());
        assert!(!Narrowing::allow("x) || (true").is_closed());
        assert!(!Narrowing::when("x) || (true").is_closed());
        assert!(Narrowing::default().is_closed());
    }

    /// Host review, item 1: CEL skips `//` to the end of the line, so a
    /// comment hides text the scope checks counted.
    #[test]
    fn comments_are_not_closed_and_widen_nothing() {
        let approved = r#"call.args.key == "k""#;
        let widening = format!("({approved}) && (// (\ntrue) || (true\n// )\n|| true)");
        assert!(!Scope::allow(approved).contains(&Scope {
            when: "true".into(),
            allow: widening.clone(),
        }));
        for bad in [
            widening.as_str(),
            r#"x // && state.tokens < 1000"#,
            "x //",
            "x //\n",
        ] {
            assert!(!clause_is_closed(bad), "{bad:?} should not be closed");
            assert!(!Narrowing::allow(bad).is_closed());
        }
        // `//` inside every literal form is text, not a comment.
        for ok in [
            r#"x == "a//b""#,
            "x == 'a//b'",
            r#"x == """a//b""""#,
            "x == '''a//b'''",
            r#"x == r"a//b""#,
            "x == R'a//b'",
            r#"x == b"a//b""#,
            "x == br'a//b'",
            r#"x == """a
//b""""#,
        ] {
            assert!(clause_is_closed(ok), "{ok:?} should be closed");
        }
    }

    #[test]
    fn narrowing_appends_only() {
        let s = Scope::allow("a");
        let child = s.narrowed(&Narrowing::allow("b"));
        assert_eq!(child.allow, "(a) && (b)");
        assert_eq!(child.when, "true");
        let grandchild = child.narrowed(&Narrowing::when("w"));
        assert_eq!(grandchild.when, "w");
        assert_eq!(grandchild.allow, "(a) && (b)");
        let same = grandchild.narrowed(&Narrowing::default());
        assert_eq!(same, grandchild);
    }

    #[test]
    fn containment_is_by_appended_clauses() {
        let base = Scope::allow(r#"call.args.path.startsWith("/a")"#);
        assert!(base.contains(&base), "a scope contains itself");
        assert!(
            Scope::unrestricted().contains(&base),
            "unrestricted contains everything"
        );
        assert!(
            !base.contains(&Scope::unrestricted()),
            "nothing else contains unrestricted"
        );

        let child = base.narrowed(&Narrowing::allow(r#"call.method == "read""#));
        assert!(base.contains(&child), "a narrowed scope is contained");
        assert!(!child.contains(&base), "containment is not symmetric");
        let grandchild = child.narrowed(&Narrowing::when("caller.id == 'x'"));
        assert!(base.contains(&grandchild));
        assert!(child.contains(&grandchild));
        assert!(!grandchild.contains(&child));

        // An unrelated clause, or an equivalent rewrite, is not recognised.
        assert!(!base.contains(&Scope::allow(r#"call.method == "read""#)));
        assert!(!base.contains(&Scope::allow(r#"call.args.path.startsWith("/a") || false"#)));
        // Redundant parentheses are the same tree, and print the same text.
        assert!(base.contains(&Scope::allow(r#"(call.args.path.startsWith("/a"))"#)));

        // Text that only looks like a conjunction: the right side escapes its
        // parentheses and widens, so it is not contained.
        let widened = Scope::allow(format!("({}) && (true) || (true)", base.allow));
        assert!(!base.contains(&widened));
        let literal = Scope::allow(format!(r#"({}) && (") && (true"#, base.allow));
        assert!(!base.contains(&literal));
    }
}
