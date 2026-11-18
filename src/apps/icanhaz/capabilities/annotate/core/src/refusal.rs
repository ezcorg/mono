// SPDX-License-Identifier: AGPL-3.0-only
//! Telling a refusal by the inference gate (the grant said no: `denied`)
//! from a failure (anything else: `failed`), by where the error came from
//! rather than by searching it for a word. A provider's "HTTP 403: access
//! denied" arrives as a kind-2 frame in the stream and is a failure; only
//! an `Err` from `inference.open` or `inference.complete` can be a refusal,
//! and only when it is in the gate's own words.

/// What the daemon's inference gate puts before every refusal it writes
/// (`host/src/inference.rs`, `host/src/raw.rs`: `inference denied: …`).
pub const GATE_TAG: &str = "inference denied: ";

/// What `icanhaz_broker::broker::denied_text` writes for a call outside the
/// grant's `allow` clause, before the scope's sentences. Keep the two in
/// step: the host's annotate tests check a real refusal against this.
pub const OUT_OF_SCOPE: &str = "out of scope: ";

/// What follows [`OUT_OF_SCOPE`] when the call would have been admitted had
/// nothing been spent: a budget clause refused it, not the request
/// (`icanhaz_broker::broker::SPENT`, the same words; keep the two in step).
/// A `denied` outcome whose detail reads `[GATE_TAG]OUT_OF_SCOPE SPENT …`
/// is a spent budget (annotate.md, "Mission 8"). Part of the
/// `icanhaz:annotate@0.1` contract, as a prefix of `detail`.
pub const SPENT: &str = "budget spent: ";

/// What the annotator puts before a `failed` outcome's detail when
/// inference ended in an error frame: the provider answered an error, or
/// did not answer (the frame's kind says so, never its words). A `failed`
/// without it is a reply that came and could not be used. Part of the
/// `icanhaz:annotate@0.1` contract, as a prefix of `detail`.
pub const PROVIDER: &str = "provider: ";

/// Whether a `denied` outcome's detail is a spent budget ([`SPENT`]).
pub fn is_spent(detail: &str) -> bool {
    let rest = detail.strip_prefix(GATE_TAG).unwrap_or(detail);
    rest.strip_prefix(OUT_OF_SCOPE)
        .is_some_and(|sentences| sentences.starts_with(SPENT))
}

/// Whether a `failed` outcome's detail is the provider's error
/// ([`PROVIDER`]).
pub fn is_provider_error(detail: &str) -> bool {
    detail.starts_with(PROVIDER)
}

/// The gate's bare refusals: `Denied` variants as their `Debug` form
/// writes them, and the gate's own sentence for a call with no live
/// inference grant behind it.
const BARE: &[&str] = &[
    "Revoked",
    "NotAuthorized",
    "Quota",
    "not authorized",
    "no inference grant for this call",
];

/// The gate's refusal of a model outside the grant's list
/// (`this grant covers a, b, not `c``).
const MODEL_REFUSED: &str = "this grant covers ";

/// Whether an `Err` from `inference.open`/`inference.complete` is the gate
/// refusing (`denied`) rather than anything failing (`failed`).
pub fn is_refusal(error: &str) -> bool {
    let rest = error.strip_prefix(GATE_TAG).unwrap_or(error);
    if rest.starts_with(OUT_OF_SCOPE) {
        return true;
    }
    // The bare forms and the model refusal only in the gate's tagged words.
    error.starts_with(GATE_TAG) && (BARE.contains(&rest) || rest.starts_with(MODEL_REFUSED))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gates_words_are_refusals() {
        assert!(is_refusal(
            "inference denied: out of scope: spends fewer than 20 tokens"
        ));
        assert!(is_refusal("out of scope: only `echo`"));
        assert!(is_refusal("inference denied: Revoked"));
        assert!(is_refusal("inference denied: NotAuthorized"));
        assert!(is_refusal("inference denied: Quota"));
        assert!(is_refusal("inference denied: not authorized"));
        assert!(is_refusal(
            "inference denied: no inference grant for this call"
        ));
        assert!(is_refusal(
            "inference denied: this grant covers echo, not `claude-haiku-5-5`"
        ));
        // A spent budget is still a refusal, and says it is a budget.
        let spent = format!("{GATE_TAG}{OUT_OF_SCOPE}{SPENT}spends fewer than 20 tokens");
        assert!(is_refusal(&spent));
        assert!(is_spent(&spent));
        assert!(is_spent(&format!("{OUT_OF_SCOPE}{SPENT}x")));
        assert!(!is_spent(
            "inference denied: out of scope: spends fewer than 20 tokens"
        ));
        assert!(!is_spent("inference denied: Revoked"));
        // A provider's text cannot pass for the gate's: it is never a
        // refusal, whatever it says, so it never reaches `is_spent` as one.
        assert!(!is_refusal(&format!("{PROVIDER}{OUT_OF_SCOPE}{SPENT}x")));
        assert!(!is_spent(&format!("{PROVIDER}{OUT_OF_SCOPE}{SPENT}x")));
    }

    #[test]
    fn a_provider_error_is_tagged_and_nothing_else_is() {
        assert!(is_provider_error("provider: anthropic: HTTP 500"));
        assert!(!is_provider_error("the reply had 3 lines for 4 items"));
        assert!(!is_provider_error("inference denied: Revoked"));
    }

    #[test]
    fn anything_else_is_a_failure() {
        assert!(!is_refusal("anthropic: HTTP 403 Forbidden: access denied"));
        assert!(!is_refusal("permission denied"));
        assert!(!is_refusal("Revoked"));
        assert!(!is_refusal("inference: no configured provider serves `x`"));
        assert!(!is_refusal("inference denied: Unsupported(\"x\")"));
        assert!(!is_refusal("iroh:abc: connection refused, access denied"));
        assert!(!is_refusal(""));
    }
}
