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
