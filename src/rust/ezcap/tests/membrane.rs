// SPDX-License-Identifier: AGPL-3.0-only
//! The membrane end to end: dotted declarations type-check, admission binds
//! and evaluates, narrowing never widens, unbound variables deny, counters
//! advance only on admission, revocation cascades.
//
// Test helpers panic on setup failure by design; the workspace's panic lint
// only exempts `#[test]` fns themselves.
#![allow(clippy::panic)]

use ezcap::{Call, CallEnv, Caller, Capability, CapabilityError, Kind, Membrane, Narrowing, Scope};
use std::path::PathBuf;
use wit_parser::Resolve;

fn local_storage() -> Membrane {
    let mut r = Resolve::default();
    let wit = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../apps/witmproxy/wit");
    if let Err(e) = r.push_dir(wit) {
        panic!("resolve: {e:#}");
    }
    let kind = Kind::new("witmproxy:plugin/capabilities.local-storage-client");
    let env = match CallEnv::for_kind(&r, &kind) {
        Ok(e) => e,
        Err(e) => panic!("env: {e}"),
    };
    match Membrane::new(env, &["tokens"]) {
        Ok(m) => m,
        Err(e) => panic!("membrane: {e}"),
    }
}

fn cap(allow: &str) -> Capability {
    Capability::new(
        "witmproxy:plugin/capabilities.local-storage-client",
        Scope::allow(allow),
    )
}

fn mint(m: &mut Membrane, allow: &str) -> ezcap::InstanceId {
    match m.mint(&cap(allow)) {
        Ok(id) => id,
        Err(e) => panic!("mint `{allow}`: {e}"),
    }
}

#[test]
fn dotted_variables_type_check_at_load_time() {
    let m = local_storage();
    assert!(
        m.check(&Scope::allow(r#"call.args.key.startsWith("seen/")"#))
            .is_ok()
    );
    assert!(
        m.check(&Scope::allow(
            r#"call.method == "get" || size(call.args.value) < 1024"#
        ))
        .is_ok()
    );
    // An argument the interface does not have.
    let err = m
        .check(&Scope::allow("call.args.ttl > 0"))
        .err()
        .map(|e| e.to_string());
    assert!(err.is_some(), "expected a compile error");
    // A type error: string compared with int.
    assert!(m.check(&Scope::allow("call.args.key > 3")).is_err());
    // `when` is checked too.
    assert!(
        m.check(&Scope {
            when: "nonsense(".into(),
            allow: "true".into()
        })
        .is_err()
    );
}

#[test]
fn admission_binds_arguments_and_denies_with_a_sentence() {
    let mut m = local_storage();
    let id = mint(&mut m, r#"call.args.key.startsWith("seen/")"#);

    let ok = Call::new("set")
        .arg("key", "seen/abc")
        .arg("value", vec![1u8, 2, 3])
        .bytes(3);
    assert_eq!(m.admit(&id, &ok), Ok(()));

    let bad = Call::new("set")
        .arg("key", "other/abc")
        .arg("value", Vec::<u8>::new());
    assert_eq!(
        m.admit(&id, &bad),
        Err(CapabilityError::Denied(
            "key starts with “seen/”".to_string()
        ))
    );

    // Counters advanced once, for the admitted call only.
    let inst = m.get(&id).map(|i| (i.counter("calls"), i.counter("bytes")));
    assert_eq!(inst, Some((1, 3)));
}

#[test]
fn unrestricted_scope_is_a_plain_grant() {
    let mut m = local_storage();
    let id = match m.mint(&Capability::new(
        "witmproxy:plugin/capabilities.local-storage-client",
        Scope::unrestricted(),
    )) {
        Ok(id) => id,
        Err(e) => panic!("{e}"),
    };
    assert_eq!(
        m.admit(&id, &Call::new("delete").arg("key", "anything")),
        Ok(())
    );
}

#[test]
fn narrowing_never_widens() {
    let mut m = local_storage();
    let parent = mint(&mut m, r#"call.args.key.startsWith("seen/")"#);
    let child = match m.narrow(&parent, &Narrowing::allow("size(call.args.key) < 12")) {
        Ok(id) => id,
        Err(e) => panic!("narrow: {e}"),
    };
    let scope = m.get(&child).map(|i| i.scope.allow.clone());
    assert_eq!(
        scope.as_deref(),
        Some(r#"(call.args.key.startsWith("seen/")) && (size(call.args.key) < 12)"#)
    );

    let keys = [
        "seen/a",
        "seen/abcdefghijklmnop",
        "other/a",
        "",
        "seen/",
        "unseen/short",
    ];
    for key in keys {
        let call = Call::new("get").arg("key", key);
        let child_ok = m.admit(&child, &call).is_ok();
        let parent_ok = m.admit(&parent, &call).is_ok();
        assert!(
            !child_ok || parent_ok,
            "child admitted `{key}` but parent did not"
        );
    }
    // And the child is genuinely narrower somewhere.
    let long = Call::new("get").arg("key", "seen/abcdefghijklmnop");
    assert!(m.admit(&parent, &long).is_ok());
    assert!(m.admit(&child, &long).is_err());
}

#[test]
fn absent_caller_fields_fail_closed() {
    let mut m = local_storage();
    let id = mint(&mut m, r#"caller.plugin == "@ezco/noshorts""#);
    let anonymous = Call::new("get").arg("key", "k");
    assert!(matches!(
        m.admit(&id, &anonymous),
        Err(CapabilityError::Denied(_))
    ));

    let named = Call::new("get").arg("key", "k").caller(Caller {
        plugin: Some("@ezco/noshorts".to_string()),
        ..Default::default()
    });
    assert_eq!(m.admit(&id, &named), Ok(()));

    let other = Call::new("get").arg("key", "k").caller(Caller {
        plugin: Some("@someone/else".to_string()),
        ..Default::default()
    });
    assert!(m.admit(&id, &other).is_err());
}

#[test]
fn state_counters_and_host_charges_are_visible_to_clauses() {
    let mut m = local_storage();
    let id = mint(&mut m, "state.calls < 2 && state.tokens <= 10");
    let call = Call::new("get").arg("key", "k");
    assert!(m.admit(&id, &call).is_ok());
    assert!(m.admit(&id, &call).is_ok());
    assert!(
        m.admit(&id, &call).is_err(),
        "third call exceeds state.calls < 2"
    );

    let id2 = mint(&mut m, "state.tokens + 5 <= 10");
    assert!(m.admit(&id2, &call).is_ok());
    m.charge(&id2, "tokens", 6);
    assert!(m.admit(&id2, &call).is_err(), "budget exhausted");
}

#[test]
fn method_specific_clauses_short_circuit_across_methods() {
    let mut m = local_storage();
    // `value` is only bound on `set`; CEL's absorbing `||` keeps `get` admitted.
    let id = mint(
        &mut m,
        r#"call.method != "set" || size(call.args.value) <= 2"#,
    );
    assert!(m.admit(&id, &Call::new("get").arg("key", "k")).is_ok());
    assert!(
        m.admit(
            &id,
            &Call::new("set").arg("key", "k").arg("value", vec![1u8, 2])
        )
        .is_ok()
    );
    assert!(
        m.admit(
            &id,
            &Call::new("set")
                .arg("key", "k")
                .arg("value", vec![1u8, 2, 3])
        )
        .is_err()
    );
}

#[test]
fn revocation_cascades_to_children() {
    let mut m = local_storage();
    let parent = mint(&mut m, "true");
    let child = match m.narrow(&parent, &Narrowing::allow("true")) {
        Ok(id) => id,
        Err(e) => panic!("{e}"),
    };
    let call = Call::new("get").arg("key", "k");
    assert!(m.admit(&child, &call).is_ok());
    m.revoke(&parent);
    assert_eq!(m.admit(&child, &call), Err(CapabilityError::Unavailable));
    assert_eq!(m.admit(&parent, &call), Err(CapabilityError::Unavailable));
}

#[test]
fn a_narrowing_clause_must_compile_on_its_own() {
    let mut m = local_storage();
    let parent = mint(&mut m, r#"call.args.key.startsWith("seen/")"#);
    let other = Call::new("get").arg("key", "other/a");
    assert!(m.admit(&parent, &other).is_err());
    // Conjoined textually each of these would read
    // `(call.args.key.startsWith("seen/")) && (true) || (true)`: a child that
    // admits what its parent denies.
    for escape in ["true) || (true", r#"true) || ("" == ""#, "(true"] {
        assert!(
            m.narrow(&parent, &Narrowing::allow(escape)).is_err(),
            "`{escape}` must not narrow `allow`"
        );
        assert!(
            m.narrow(&parent, &Narrowing::when(escape)).is_err(),
            "`{escape}` must not narrow `when`"
        );
    }
    // A clause that compiles standalone but is wider than the parent is
    // harmless: the conjunction keeps the parent's bound.
    let child = match m.narrow(&parent, &Narrowing::allow("true || true")) {
        Ok(id) => id,
        Err(e) => panic!("narrow: {e}"),
    };
    assert!(m.admit(&child, &other).is_err());
    assert!(
        m.admit(&child, &Call::new("get").arg("key", "seen/a"))
            .is_ok()
    );
}

#[test]
fn a_revoked_instance_cannot_be_narrowed_into_a_live_child() {
    let mut m = local_storage();
    let parent = mint(&mut m, "true");
    m.revoke(&parent);
    let call = Call::new("get").arg("key", "k");
    assert_eq!(m.admit(&parent, &call), Err(CapabilityError::Unavailable));
    match m.narrow(&parent, &Narrowing::allow("true")) {
        Ok(child) => {
            let admitted = m.admit(&child, &call);
            panic!("a revoked instance was narrowed into a child that answers {admitted:?}");
        }
        Err(e) => assert!(e.to_string().contains("no instance"), "{e}"),
    }
}

#[test]
fn kind_mismatch_is_refused_at_mint() {
    let mut m = local_storage();
    let other = Capability::new(
        "witmproxy:plugin/capabilities.logger",
        Scope::unrestricted(),
    );
    assert!(m.mint(&other).is_err());
}

// Budgets belong to a lineage: a child narrowed from a budgeted parent
// spends the parent's budget, so narrowing never mints a fresh one.

fn narrow(m: &mut Membrane, parent: &ezcap::InstanceId, extra: &Narrowing) -> ezcap::InstanceId {
    match m.narrow(parent, extra) {
        Ok(id) => id,
        Err(e) => panic!("narrow: {e}"),
    }
}

#[test]
fn a_child_cannot_outspend_its_parents_budget() {
    let mut m = local_storage();
    let parent = mint(&mut m, "state.calls < 3");
    // The child's own budget is wider than what the parent has left.
    let child = narrow(&mut m, &parent, &Narrowing::allow("state.calls < 10"));
    let call = Call::new("get").arg("key", "k");
    assert!(m.admit(&parent, &call).is_ok());
    assert!(m.admit(&child, &call).is_ok());
    assert!(m.admit(&child, &call).is_ok());
    // Three calls across the lineage: the parent's budget is spent for both.
    assert!(matches!(
        m.admit(&child, &call),
        Err(CapabilityError::Denied(_))
    ));
    assert!(m.admit(&parent, &call).is_err());
    // Each instance counted what it saw: the parent everyone's, the child its own.
    assert_eq!(m.get(&parent).map(|i| i.counter("calls")), Some(3));
    assert_eq!(m.get(&child).map(|i| i.counter("calls")), Some(2));

    // Host charges flow up the lineage the same way.
    let parent = mint(&mut m, "state.tokens < 10");
    let child = narrow(&mut m, &parent, &Narrowing::default());
    assert!(m.admit(&child, &call).is_ok());
    m.charge(&child, "tokens", 10);
    assert!(
        m.admit(&parent, &call).is_err(),
        "the child's spend is the parent's"
    );
}

#[test]
fn narrowing_with_nothing_does_not_reset_a_budget() {
    let mut m = local_storage();
    let parent = mint(&mut m, "state.calls < 2");
    let call = Call::new("get").arg("key", "k");
    assert!(m.admit(&parent, &call).is_ok());
    assert!(m.admit(&parent, &call).is_ok());
    assert!(m.admit(&parent, &call).is_err());
    // The child's own text is the parent's; its counters start at zero, but
    // the parent's clause still runs against the parent's counters.
    let child = narrow(&mut m, &parent, &Narrowing::default());
    assert!(matches!(
        m.admit(&child, &call),
        Err(CapabilityError::Denied(_))
    ));
}

#[test]
fn rescope_keeps_counters_and_binds_existing_descendants() {
    let mut m = local_storage();
    let parent = mint(&mut m, "state.calls < 5");
    let child = narrow(&mut m, &parent, &Narrowing::default());
    let seen = Call::new("get").arg("key", "seen/a");
    let other = Call::new("get").arg("key", "other/a");
    assert!(m.admit(&parent, &other).is_ok());
    assert!(m.admit(&child, &other).is_ok());

    let scope = match m.rescope(
        &parent,
        &Narrowing::allow(r#"call.args.key.startsWith("seen/")"#),
    ) {
        Ok(s) => s,
        Err(e) => panic!("rescope: {e}"),
    };
    assert_eq!(
        scope.allow,
        r#"(state.calls < 5) && (call.args.key.startsWith("seen/"))"#
    );
    // Same id, counters untouched.
    assert_eq!(m.get(&parent).map(|i| i.counter("calls")), Some(2));
    assert_eq!(m.get(&parent).map(|i| i.scope.clone()), Some(scope.clone()));
    // The new clause binds the instance and the child narrowed before it.
    assert!(m.admit(&parent, &other).is_err());
    assert!(m.admit(&child, &other).is_err());
    assert!(m.admit(&child, &seen).is_ok());
    // The budget carried over: two before, one now, two more and it is spent.
    assert!(m.admit(&parent, &seen).is_ok());
    assert!(m.admit(&parent, &seen).is_ok());
    assert!(m.admit(&child, &seen).is_err());

    // `when` too: an event no longer runs on the child once the parent's
    // `when` is false.
    let p = mint(&mut m, "true");
    let c = narrow(&mut m, &p, &Narrowing::default());
    assert!(m.admit_event(&c, Ok));
    if let Err(e) = m.rescope(&p, &Narrowing::when("false")) {
        panic!("rescope: {e}");
    }
    assert!(!m.admit_event(&c, Ok));
    assert!(!m.admit_event(&p, Ok));
}

#[test]
fn rescope_checks_clauses_like_narrow_and_refuses_the_revoked() {
    let mut m = local_storage();
    let id = mint(&mut m, r#"call.args.key.startsWith("seen/")"#);
    for escape in ["true) || (true", "(true", "call.args.ttl > 0"] {
        assert!(
            m.rescope(&id, &Narrowing::allow(escape)).is_err(),
            "`{escape}` must not rescope"
        );
    }
    // A refused rescope leaves the scope as it was.
    assert_eq!(
        m.get(&id).map(|i| i.scope.allow.clone()).as_deref(),
        Some(r#"call.args.key.startsWith("seen/")"#)
    );
    m.revoke(&id);
    assert!(m.rescope(&id, &Narrowing::allow("true")).is_err());
}

/// Through the public API revocation cascades, so this exercises the
/// cascade; the lineage walk's own refusal (an ancestor revoked, the
/// instance not) is `membrane::tests::the_lineage_walk_refuses_under_a_revoked_ancestor_on_its_own`.
#[test]
fn a_revoked_ancestor_still_denies() {
    let mut m = local_storage();
    let parent = mint(&mut m, "true");
    let child = narrow(&mut m, &parent, &Narrowing::default());
    let grandchild = narrow(&mut m, &child, &Narrowing::default());
    let call = Call::new("get").arg("key", "k");
    assert!(m.admit(&grandchild, &call).is_ok());
    m.revoke(&child);
    assert_eq!(
        m.admit(&grandchild, &call),
        Err(CapabilityError::Unavailable)
    );
    assert!(!m.admit_event(&grandchild, Ok));
    // The parent of what was revoked is untouched.
    assert!(m.admit(&parent, &call).is_ok());
}

// ------------------------------------------------------------------------------
// Host review, item 1: CEL `//` comments against the scope checks
// ------------------------------------------------------------------------------

/// The reviewer's three strings. CEL's lexer skips `//` to the end of the
/// line, so text the scope checks read as brackets and `&&` is not what the
/// parser sees.
mod comments {
    /// Re-requested by a paired origin over an approved `allow`: read as
    /// text it is "approved, and a closed clause"; CEL reads
    /// `((approved) && true) || (true || true)`.
    pub(super) fn widening(approved: &str) -> String {
        format!("({approved}) && (// (\ntrue) || (true\n// )\n|| true)")
    }
    /// A budget the consent prompt would show and CEL never evaluates.
    pub(super) const HIDDEN_BUDGET: &str = r#"call.args.key == "k" // && state.tokens < 1000"#;
    /// Compiles on its own, and comments out whatever is conjoined after it.
    pub(super) const TRAILING: &str = r#"call.args.key == "k" //"#;
}

#[test]
fn a_comment_cannot_widen_containment() {
    let approved = r#"call.args.key.startsWith("seen/")"#;
    let base = Scope::allow(approved);
    let attack = Scope {
        when: "true".to_string(),
        allow: comments::widening(approved),
    };
    assert!(
        !base.contains(&attack),
        "a comment-bearing re-request must not be covered by the approval"
    );
    // And it is not minted under any reading: refused (or, if it ever were
    // accepted, it must not admit what the approved scope denies).
    let mut m = local_storage();
    if let Ok(id) = m.mint(&Capability::new(
        "witmproxy:plugin/capabilities.local-storage-client",
        attack,
    )) {
        let call = Call::new("get").arg("key", "other/a");
        assert!(
            m.admit(&id, &call).is_err(),
            "the comment widened the scope"
        );
    }
}

#[test]
fn a_comment_cannot_hide_a_clause_or_break_later_narrowing() {
    let mut m = local_storage();
    let parent = mint(&mut m, "true");
    for clause in [comments::HIDDEN_BUDGET, comments::TRAILING] {
        assert!(
            m.narrow(&parent, &Narrowing::allow(clause)).is_err(),
            "`{clause}` must not narrow"
        );
        assert!(
            m.rescope(&parent, &Narrowing::allow(clause)).is_err(),
            "`{clause}` must not rescope"
        );
        assert!(m.mint(&cap(clause)).is_err(), "`{clause}` must not mint");
        assert!(
            !Narrowing::allow(clause).is_closed(),
            "`{clause}` is not closed"
        );
    }
}

#[test]
fn a_double_slash_inside_a_string_literal_is_not_a_comment() {
    let mut m = local_storage();
    for literal in [
        r#""seen//""#,
        "'seen//'",
        r#""""seen//""""#,
        "'''seen//'''",
        r#"r"seen//""#,
        "R'seen//'",
    ] {
        let clause = format!("call.args.key == {literal}");
        let id = mint(&mut m, &clause);
        assert!(
            m.admit(&id, &Call::new("get").arg("key", "seen//")).is_ok(),
            "`{clause}` admits its own key"
        );
        assert!(Narrowing::allow(clause.as_str()).is_closed());
    }
}

// ------------------------------------------------------------------------------
// Containment is sound: a property over the real membrane
// ------------------------------------------------------------------------------

/// Small expression trees over the local-storage interface's variables.
#[derive(Debug, Clone)]
enum Clause {
    KeyIs(u8),
    KeyStarts(u8),
    MethodIs(bool),
    CallsBelow(u8),
    Bool(bool),
    /// `1.0 / d > e` over doubles where signed zeros and infinities decide:
    /// the host review's B1 (`-0.0` compared equal to `0.0`).
    DoubleCmp(u8, u8),
    /// Arithmetic over a counter: `state.calls * a - b < c`.
    Arith(u8, u8, u8),
    Not(Box<Clause>),
    And(Box<Clause>, Box<Clause>),
    Or(Box<Clause>, Box<Clause>),
    Cond(Box<Clause>, Box<Clause>, Box<Clause>),
}

const KEYS: [&str; 3] = ["a", "ab", "b"];

const DOUBLES: [&str; 4] = ["0.0", "-0.0", "1.5", "-1.5"];

fn double(d: u8) -> &'static str {
    DOUBLES
        .get(usize::from(d) % DOUBLES.len())
        .copied()
        .unwrap_or("0.0")
}

fn key(k: u8) -> &'static str {
    KEYS.get(usize::from(k) % KEYS.len())
        .copied()
        .unwrap_or("a")
}

impl Clause {
    /// Written the way a person might: minimal parentheses, so precedence
    /// does the grouping and the text is not already canonical.
    fn text(&self) -> String {
        match self {
            Clause::KeyIs(k) => format!("call.args.key == '{}'", key(*k)),
            Clause::KeyStarts(k) => {
                format!("call.args.key.startsWith(\"{}\")", key(*k))
            }
            Clause::MethodIs(get) => {
                format!("call.method == '{}'", if *get { "get" } else { "set" })
            }
            Clause::CallsBelow(n) => format!("state.calls < {}", n % 3),
            Clause::Bool(b) => b.to_string(),
            Clause::DoubleCmp(d, e) => format!("1.0 / {} > {}", double(*d), double(*e)),
            Clause::Arith(a, b, c) => format!("state.calls * {} - {} < {}", a % 3, b % 3, c % 3),
            Clause::Not(c) => format!("!({})", c.text()),
            Clause::And(a, b) => format!("{} && {}", a.text(), b.text()),
            Clause::Or(a, b) => format!("{} || {}", a.text(), b.text()),
            Clause::Cond(c, a, b) => format!("({}) ? ({}) : ({})", c.text(), a.text(), b.text()),
        }
    }
}

/// A deterministic xorshift generator: the property needs a spread of
/// trees, not cryptographic randomness. (quickcheck is in the lockfile, but
/// adding it to `ezcap` changes the feature resolution that cel-cxx-ffi is
/// fingerprinted under, which rebuilds cel-cpp with Bazel from the network.)
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: u8) -> u8 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        u8::try_from(self.0 % u64::from(n)).unwrap_or(0)
    }

    fn clause(&mut self, depth: u8) -> Clause {
        if depth == 0 || self.below(3) == 0 {
            return match self.below(7) {
                5 => Clause::DoubleCmp(self.below(4), self.below(4)),
                6 => Clause::Arith(self.below(3), self.below(3), self.below(3)),
                0 => Clause::KeyIs(self.below(3)),
                1 => Clause::KeyStarts(self.below(3)),
                2 => Clause::MethodIs(self.below(2) == 0),
                3 => Clause::CallsBelow(self.below(3)),
                _ => Clause::Bool(self.below(2) == 0),
            };
        }
        let d = depth - 1;
        match self.below(4) {
            0 => Clause::Not(Box::new(self.clause(d))),
            1 => Clause::And(Box::new(self.clause(d)), Box::new(self.clause(d))),
            2 => Clause::Or(Box::new(self.clause(d)), Box::new(self.clause(d))),
            _ => Clause::Cond(
                Box::new(self.clause(d)),
                Box::new(self.clause(d)),
                Box::new(self.clause(d)),
            ),
        }
    }
}

/// For a parent and an extra clause: the children a requester might send
/// for "covered by the approval": narrowed properly, glued on as text with
/// no parentheses (which precedence may regroup), and unrelated. Whenever
/// `contains` says a child is covered, every call the child admits, the
/// parent admits too, both evaluated by cel-cpp over the canonical text.
fn covered_children_admit_nothing_more(
    parent: &Clause,
    extra: &Clause,
    other: &Clause,
) -> Result<usize, String> {
    let Ok(parent_scope) = Scope::allow(parent.text()).canonical() else {
        return Ok(0); // not a scope anyone could be granted
    };
    let mut checked = 0;
    let candidates = [
        parent_scope.narrowed(&Narrowing::allow(extra.text())),
        Scope::allow(format!("{} && {}", parent.text(), extra.text())),
        Scope::allow(format!("{} || {}", parent.text(), extra.text())),
        Scope::allow(other.text()),
        parent_scope.clone(),
        // The parent with each signed zero flipped: a different literal
        // that a numeric comparison calls equal (B1).
        Scope::allow(
            parent
                .text()
                .replace("-0.0", "NEG")
                .replace("0.0", "-0.0")
                .replace("NEG", "0.0"),
        ),
    ];
    for child in candidates {
        if !parent_scope.contains(&child) {
            continue;
        }
        checked += 1;
        for method in ["get", "set"] {
            for key in ["a", "ab", "abc", "b", ""] {
                // Fresh instances per call, so both see the same counters.
                let mut m = local_storage();
                let (Ok(p), Ok(c)) = (
                    m.mint(&Capability::new(
                        "witmproxy:plugin/capabilities.local-storage-client",
                        parent_scope.clone(),
                    )),
                    m.mint(&Capability::new(
                        "witmproxy:plugin/capabilities.local-storage-client",
                        child.clone(),
                    )),
                ) else {
                    return Err(format!(
                        "`{}` or `{}` did not mint",
                        parent_scope.allow, child.allow
                    ));
                };
                let call = || Call::new(method).arg("key", key);
                if m.admit(&c, &call()).is_ok() && m.admit(&p, &call()).is_err() {
                    return Err(format!(
                        "`{}` is contained in `{}` but admits {method}({key:?})",
                        child.allow, parent_scope.allow
                    ));
                }
            }
        }
    }
    Ok(checked)
}

#[test]
fn containment_never_admits_what_the_parent_refuses() {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let mut covered = 0;
    for _ in 0..200 {
        let (parent, extra, other) = (rng.clause(3), rng.clause(3), rng.clause(3));
        match covered_children_admit_nothing_more(&parent, &extra, &other) {
            Ok(n) => covered += n,
            Err(e) => panic!("{e}"),
        }
    }
    // The generator must actually reach the interesting case often.
    assert!(covered > 200, "only {covered} covered pairs were tried");
}

/// Second host review, B3: a realistic hundred-host allow-list works end to
/// end (mint, admit, refuse), as an `in` list and as an `||` chain, and one
/// grant narrowed a hundred times still compiles: the canonical text each
/// step stores is read back by the next.
#[test]
fn a_hundred_host_allow_list_and_a_hundred_narrowings_work() {
    let hosts: Vec<String> = (0..100).map(|i| format!("cdn{i}.example.org")).collect();
    let listed = format!(
        "call.args.key in [{}]",
        hosts
            .iter()
            .map(|h| format!("\"{h}\""))
            .collect::<Vec<_>>()
            .join(", ")
    );
    let chained = hosts
        .iter()
        .map(|h| format!("call.args.key == '{}'", h.trim_end_matches(".example.org")))
        .collect::<Vec<_>>()
        .join(" || ");
    let mut m = local_storage();
    for (allow, admitted) in [
        (listed.as_str(), "cdn99.example.org"),
        (chained.as_str(), "cdn99"),
    ] {
        let id = mint(&mut m, allow);
        assert!(
            m.admit(&id, &Call::new("get").arg("key", admitted)).is_ok(),
            "{admitted}"
        );
        assert!(
            m.admit(&id, &Call::new("get").arg("key", "evil.example"))
                .is_err()
        );
    }
    // A hundred narrowings of one grant, in place (a lineage is at most
    // `MAX_ANCESTORS` deep since host review m49/5, so a hundred children
    // is no longer possible; the text grows the same way either way).
    let at = mint(&mut m, "true");
    for i in 0..100 {
        if let Err(e) = m.rescope(&at, &Narrowing::allow(format!("call.args.key != 'z{i}'"))) {
            panic!("rescope {i}: {e}");
        }
    }
    assert!(m.admit(&at, &Call::new("get").arg("key", "a")).is_ok());
    assert!(m.admit(&at, &Call::new("get").arg("key", "z42")).is_err());
    // And a chain of children stops at the bound.
    let mut child = mint(&mut m, "true");
    for _ in 0..ezcap::MAX_ANCESTORS {
        child = narrow(&mut m, &child, &Narrowing::allow("true"));
    }
    assert!(m.narrow(&child, &Narrowing::allow("true")).is_err());
}
