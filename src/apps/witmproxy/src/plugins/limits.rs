// SPDX-License-Identifier: AGPL-3.0-only
//! Per-plugin resource limits and quota accounting.
//!
//! # Threat model
//!
//! Plugins are untrusted WASM components supplied by third parties. The host
//! runs them inline on the proxy's request path, so a plugin that misbehaves --
//! maliciously or by accident -- degrades service for every user of the proxy.
//! The wasmtime sandbox contains *memory safety*; it does not by itself bound
//! resource consumption.
//!
//! # Design rules
//!
//! 1. **Every limit is expressible globally and per-plugin.** A global default
//!    with no per-plugin override forces an operator to loosen the limit for
//!    everyone in order to accommodate one plugin, which is how limits end up
//!    disabled entirely. `LimitOverrides` therefore mirrors every dimension.
//! 2. **Every limit breach is observable.** Silent clamping hides both attacks
//!    and honest bugs, so a breach always emits a structured `tracing` warning
//!    naming the plugin, the dimension, the observed value and the configured
//!    ceiling.
//! 3. **`0` means unbounded**, consistently, and is preserved through
//!    resolution so an operator can deliberately opt out per plugin.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

/// What the host does when a plugin fails part-way through handling an event.
///
/// The event payload contains linear resources -- most importantly the body,
/// which `wasi:http` models as a move precisely because a stream can be read
/// exactly once. Once a guest has taken the body, the host cannot reconstruct
/// the original event from what remains, so continuing the chain would forward
/// something neither the client nor the upstream asked for.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecoveryPolicy {
    /// End the event. The request fails with an error rather than proceeding
    /// with state a failed guest may have consumed or half-modified.
    ///
    /// The default, deliberately: forwarding a possibly-corrupt event is the
    /// worse failure mode, and it is silent.
    #[default]
    FailClosed,
    /// Continue the chain with the event as it was before the failing plugin
    /// ran.
    ///
    /// The host installs a bounded tee on the event's body at handover, so
    /// bytes are retained only as the guest actually reads them: a plugin that
    /// inspects headers and returns costs nothing. Past
    /// `max_event_recovery_buffer_bytes` the host gives up and fails closed
    /// rather than rebuilding a truncated event.
    ///
    /// Recovery restores the event *payload*. It does not undo side effects --
    /// a plugin that wrote to local storage or emitted logs before failing has
    /// still done so.
    FailOpen,
}

/// Which plugins have a breaker (`--plugin-breaker`), and, resolved for one
/// plugin, whether it has one: a per-plugin `on` is [`Self::All`], `off` is
/// [`Self::Off`].
///
/// A tripped breaker applies the outcome the plugin's failures have been
/// having without running the plugin (`docs/agent-2026-11-13/recovery.md`,
/// section 3): a fail-open plugin is skipped, a fail-closed one refuses.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BreakerMode {
    /// Fail-open plugins have one; fail-closed plugins do not (there a
    /// breaker would amplify one bad response into ten minutes of
    /// refusals for the host).
    #[default]
    FailOpenOnly,
    /// Every plugin has one.
    All,
    /// No plugin has one.
    Off,
}

impl BreakerMode {
    /// Parse the flag's value. `None` for anything else, which the caller
    /// refuses rather than guessing.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "fail-open-only" => Some(Self::FailOpenOnly),
            "all" => Some(Self::All),
            "off" => Some(Self::Off),
            _ => None,
        }
    }
}

/// The most counted failures a breaker may ask for.
pub const MAX_BREAKER_FAILURES: u64 = 1_000;

/// The longest window and cool-down, in seconds: a day.
pub const MAX_BREAKER_SECS: u64 = 86_400;

/// How long a tripped breaker stays open before it lets a probe through.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "CooldownRepr", into = "CooldownRepr")]
pub enum Cooldown {
    /// This many seconds (at least one).
    Secs(u64),
    /// Until `witm plugin breaker reset`.
    Manual,
}

impl Cooldown {
    /// Parse `<seconds>` or `manual`. Zero is refused: "no cool-down" would
    /// make the breaker a no-op that still costs a probe per event.
    pub fn parse(s: &str) -> Result<Self, String> {
        if s == "manual" {
            return Ok(Self::Manual);
        }
        match s.parse::<u64>() {
            Ok(0) => Err("a cool-down of zero is refused; use `--breaker off`".to_string()),
            Ok(n) if n > MAX_BREAKER_SECS => Err(format!(
                "a cool-down is at most {MAX_BREAKER_SECS} s (a day); for longer, `manual`"
            )),
            Ok(n) => Ok(Self::Secs(n)),
            Err(_) => Err(format!("`{s}` is neither a number of seconds nor `manual`")),
        }
    }
}

impl std::fmt::Display for Cooldown {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Secs(n) => write!(f, "{n}"),
            Self::Manual => f.write_str("manual"),
        }
    }
}

/// The stored form of a [`Cooldown`]: a number, or the word.
#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged)]
enum CooldownRepr {
    Secs(u64),
    Word(String),
}

impl TryFrom<CooldownRepr> for Cooldown {
    type Error = String;
    fn try_from(repr: CooldownRepr) -> Result<Self, String> {
        match repr {
            CooldownRepr::Secs(n) => Cooldown::parse(&n.to_string()),
            CooldownRepr::Word(w) => Cooldown::parse(&w),
        }
    }
}

impl From<Cooldown> for CooldownRepr {
    fn from(c: Cooldown) -> Self {
        match c {
            Cooldown::Secs(n) => Self::Secs(n),
            Cooldown::Manual => Self::Word("manual".to_string()),
        }
    }
}

/// A fully resolved limit set for one plugin.
///
/// A value of `0` in any field means "unbounded" for that dimension.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResolvedLimits {
    /// WASM fuel (instruction budget) per guest call. Bounds pure computation.
    pub max_fuel: u64,
    /// Guest linear-memory ceiling, in MiB.
    pub max_memory_mb: u64,
    /// Wall-clock ceiling for one guest call, in milliseconds. Enforced by
    /// epoch interruption (which can preempt a non-yielding guest) rather than
    /// by future cancellation alone.
    pub timeout_ms: u64,
    /// Ceiling on total table elements across the store. Table growth is host
    /// allocation that the linear-memory cap does not cover.
    pub max_table_elements: u64,
    /// Ceiling on concurrent instances in one store.
    pub max_instances: u64,
    /// Total bytes a plugin may retain in host-side local storage. This is
    /// host memory, not guest memory, so `max_memory_mb` does not bound it.
    pub max_local_storage_bytes: u64,
    /// Distinct keys a plugin may retain in host-side local storage.
    pub max_local_storage_keys: u64,
    /// Bytes a plugin may emit to the log per event.
    pub max_log_bytes_per_event: u64,
    /// Log messages a plugin may emit per event.
    pub max_log_messages_per_event: u64,
    /// Bytes a plugin may write into a replacement body. Bounds the
    /// amplification available from `content.set-body`.
    pub max_response_body_bytes: u64,
    /// Ceiling on host memory used to duplicate event data so a failed guest
    /// can be recovered from. Only consulted under [`RecoveryPolicy::FailOpen`].
    ///
    /// This is host memory with the same exhaustion shape as local storage: a
    /// plugin that streams a large body forces the host to retain it.
    pub max_event_recovery_buffer_bytes: u64,
    /// What to do when a plugin fails mid-event.
    pub recovery: RecoveryPolicy,
    /// Whether the plugin has a breaker; see [`ResolvedLimits::breaker_on`].
    pub breaker: BreakerMode,
    /// Counted failures within `breaker_window_secs` that trip it (at
    /// least one).
    pub breaker_failures: u64,
    /// The window those failures are counted in, in seconds (at least one).
    pub breaker_window_secs: u64,
    /// How long a tripped breaker stays open.
    pub breaker_cooldown: Cooldown,
}

impl ResolvedLimits {
    /// Whether this plugin has a breaker, given its recovery policy.
    pub fn breaker_on(&self) -> bool {
        match self.breaker {
            BreakerMode::All => true,
            BreakerMode::Off => false,
            BreakerMode::FailOpenOnly => self.recovery == RecoveryPolicy::FailOpen,
        }
    }

    /// Conservative defaults, used when no configuration is supplied.
    ///
    /// These are deliberately finite. A default of "unbounded" would mean the
    /// out-of-the-box configuration is the vulnerable one, and most operators
    /// never revisit defaults.
    pub const DEFAULTS: Self = Self {
        // Unbounded by default. `timeout_ms` is the DoS control here: it is
        // enforced by epoch interruption, which preempts even a guest that
        // never yields, and it bounds the thing an operator actually cares
        // about -- wall clock. Fuel bounds an abstract instruction count that
        // nobody can size correctly: the previous default of 1,000,000 could
        // not parse a 400 KB HTML page, so it broke every content-rewriting
        // plugin on a real-world page while adding nothing the timeout did not
        // already cover. Still available for operators who want a
        // deterministic compute bound.
        max_fuel: 0,
        max_memory_mb: 1024,
        timeout_ms: 10_000,
        max_table_elements: 100_000,
        max_instances: 64,
        max_local_storage_bytes: 8 * 1024 * 1024,
        max_local_storage_keys: 4096,
        max_log_bytes_per_event: 64 * 1024,
        max_log_messages_per_event: 256,
        max_response_body_bytes: 128 * 1024 * 1024,
        max_event_recovery_buffer_bytes: 16 * 1024 * 1024,
        recovery: RecoveryPolicy::FailClosed,
        breaker: BreakerMode::FailOpenOnly,
        breaker_failures: 5,
        breaker_window_secs: 120,
        breaker_cooldown: Cooldown::Secs(600),
    };
}

impl Default for ResolvedLimits {
    fn default() -> Self {
        Self::DEFAULTS
    }
}

/// Per-plugin overrides. `None` means "inherit the global value".
///
/// Every dimension in [`ResolvedLimits`] appears here; that symmetry is the
/// escape hatch that keeps an operator from having to relax a global limit in
/// order to accommodate a single plugin.
///
/// Stored as JSON in the `plugins.limits` column, so two directions of
/// version skew matter. A row written by an older version lacks the
/// breaker's fields: `default` reads them as inherited. A row this version
/// writes is read by an older one only if it has no field that version
/// does not know: the breaker's fields are therefore left out when unset
/// (`skip_serializing_if`), so a row that sets only what older versions
/// had stays readable by them. `deny_unknown_fields` was dropped: it made
/// one unknown field (a newer version's) discard *every* override in the
/// row, an operator's memory cap and fail-closed choice with it, which is
/// the wrong direction to fail in.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LimitOverrides {
    pub max_fuel: Option<u64>,
    pub max_memory_mb: Option<u64>,
    pub timeout_ms: Option<u64>,
    pub max_table_elements: Option<u64>,
    pub max_instances: Option<u64>,
    pub max_local_storage_bytes: Option<u64>,
    pub max_local_storage_keys: Option<u64>,
    pub max_log_bytes_per_event: Option<u64>,
    pub max_log_messages_per_event: Option<u64>,
    pub max_response_body_bytes: Option<u64>,
    pub max_event_recovery_buffer_bytes: Option<u64>,
    pub recovery: Option<RecoveryPolicy>,
    /// `Some(true)`: on whatever the global mode; `Some(false)`: off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub breaker: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub breaker_failures: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub breaker_window_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub breaker_cooldown: Option<Cooldown>,
}

impl LimitOverrides {
    /// True when no dimension is overridden (the common case; lets callers skip
    /// storing a row at all).
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// What a stored row that does not parse resolves to: fail-closed, every
    /// other limit inherited (critique 5). Defaulting to "inherit
    /// everything" let a global fail-open make a plugin the operator had set
    /// to fail closed fail open.
    pub const MALFORMED: LimitOverrides = LimitOverrides {
        max_fuel: None,
        max_memory_mb: None,
        timeout_ms: None,
        max_table_elements: None,
        max_instances: None,
        max_local_storage_bytes: None,
        max_local_storage_keys: None,
        max_log_bytes_per_event: None,
        max_log_messages_per_event: None,
        max_response_body_bytes: None,
        max_event_recovery_buffer_bytes: None,
        recovery: Some(RecoveryPolicy::FailClosed),
        breaker: None,
        breaker_failures: None,
        breaker_window_secs: None,
        breaker_cooldown: None,
    };

    /// A stored `limits` value, read for running the plugin: a value that
    /// does not parse is [`Self::MALFORMED`], with one warning naming the
    /// plugin.
    pub fn from_stored(plugin_id: &str, json: &str) -> Self {
        serde_json::from_str(json).unwrap_or_else(|e| {
            tracing::warn!(
                target: "plugins::limits",
                plugin_id = %plugin_id,
                error = %e,
                "the plugin's stored limits do not parse: it runs fail-closed with the global \
                 limits until they are replaced (`witm plugin recovery <id> --clear-limits`)"
            );
            Self::MALFORMED
        })
    }

    /// These overrides, with `base`'s for every dimension these leave
    /// unset: what an install carrying `self` keeps of the stored `base`.
    pub fn over(&self, base: &LimitOverrides) -> LimitOverrides {
        LimitOverrides {
            max_fuel: self.max_fuel.or(base.max_fuel),
            max_memory_mb: self.max_memory_mb.or(base.max_memory_mb),
            timeout_ms: self.timeout_ms.or(base.timeout_ms),
            max_table_elements: self.max_table_elements.or(base.max_table_elements),
            max_instances: self.max_instances.or(base.max_instances),
            max_local_storage_bytes: self
                .max_local_storage_bytes
                .or(base.max_local_storage_bytes),
            max_local_storage_keys: self.max_local_storage_keys.or(base.max_local_storage_keys),
            max_log_bytes_per_event: self
                .max_log_bytes_per_event
                .or(base.max_log_bytes_per_event),
            max_log_messages_per_event: self
                .max_log_messages_per_event
                .or(base.max_log_messages_per_event),
            max_response_body_bytes: self
                .max_response_body_bytes
                .or(base.max_response_body_bytes),
            max_event_recovery_buffer_bytes: self
                .max_event_recovery_buffer_bytes
                .or(base.max_event_recovery_buffer_bytes),
            recovery: self.recovery.or(base.recovery),
            breaker: self.breaker.or(base.breaker),
            breaker_failures: self.breaker_failures.or(base.breaker_failures),
            breaker_window_secs: self.breaker_window_secs.or(base.breaker_window_secs),
            breaker_cooldown: self.breaker_cooldown.or(base.breaker_cooldown),
        }
    }

    /// Apply these overrides on top of a global baseline.
    pub fn resolve(&self, global: &ResolvedLimits) -> ResolvedLimits {
        ResolvedLimits {
            max_fuel: self.max_fuel.unwrap_or(global.max_fuel),
            max_memory_mb: self.max_memory_mb.unwrap_or(global.max_memory_mb),
            timeout_ms: self.timeout_ms.unwrap_or(global.timeout_ms),
            max_table_elements: self.max_table_elements.unwrap_or(global.max_table_elements),
            max_instances: self.max_instances.unwrap_or(global.max_instances),
            max_local_storage_bytes: self
                .max_local_storage_bytes
                .unwrap_or(global.max_local_storage_bytes),
            max_local_storage_keys: self
                .max_local_storage_keys
                .unwrap_or(global.max_local_storage_keys),
            max_log_bytes_per_event: self
                .max_log_bytes_per_event
                .unwrap_or(global.max_log_bytes_per_event),
            max_log_messages_per_event: self
                .max_log_messages_per_event
                .unwrap_or(global.max_log_messages_per_event),
            max_response_body_bytes: self
                .max_response_body_bytes
                .unwrap_or(global.max_response_body_bytes),
            max_event_recovery_buffer_bytes: self
                .max_event_recovery_buffer_bytes
                .unwrap_or(global.max_event_recovery_buffer_bytes),
            recovery: self.recovery.unwrap_or(global.recovery),
            breaker: match self.breaker {
                Some(true) => BreakerMode::All,
                Some(false) => BreakerMode::Off,
                None => global.breaker,
            },
            breaker_failures: self.breaker_failures.unwrap_or(global.breaker_failures),
            breaker_window_secs: self
                .breaker_window_secs
                .unwrap_or(global.breaker_window_secs),
            breaker_cooldown: self.breaker_cooldown.unwrap_or(global.breaker_cooldown),
        }
    }
}

// ==============================================================================
// Changing one plugin's recovery settings
// ==============================================================================
//
// `witm plugin recovery` and `PUT /api/plugins/{ns}/{name}/recovery` take the
// same words and go through the same parser, so the command line and the
// API cannot disagree on what `inherit` or `0` means.

/// What a plugin that is set to fail open is told, on the command line and
/// in the API's answer, and what the README says: an error a plugin returns
/// is a failure, so a plugin that blocks by returning one stops blocking.
pub const FAIL_OPEN_NOTICE: &str = "fail-open: when this plugin fails, its traffic goes on \
     without it. That includes the plugin returning an error: a plugin that blocks a request \
     by returning an error stops blocking (to block, a plugin answers the request).";

/// Why `inherit` is refused at install.
pub const INHERIT_AT_INSTALL: &str = "at install `--recovery` takes `fail-open` or \
     `fail-closed` and `--breaker` takes `on` or `off`; `inherit` is `witm plugin recovery`'s \
     word (`witm plugin recovery <id> --mode inherit`)";

/// A change to one setting.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Setting<T> {
    /// Left as it is.
    #[default]
    Unchanged,
    /// Set here, for this plugin.
    Set(T),
    /// Back to the global value.
    Inherit,
}

impl<T: Copy> Setting<T> {
    fn apply(self, slot: &mut Option<T>) {
        match self {
            Self::Unchanged => {}
            Self::Set(v) => *slot = Some(v),
            Self::Inherit => *slot = None,
        }
    }

    /// Read `word`: `inherit`, or what `parse` makes of it.
    fn parse_with(
        word: Option<&str>,
        parse: impl FnOnce(&str) -> Result<T, String>,
    ) -> Result<Self, String> {
        match word {
            None => Ok(Self::Unchanged),
            Some("inherit") => Ok(Self::Inherit),
            Some(w) => parse(w).map(Self::Set),
        }
    }
}

/// A change to one plugin's recovery settings.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RecoveryChange {
    pub mode: Setting<RecoveryPolicy>,
    pub buffer_bytes: Setting<u64>,
    pub breaker: Setting<bool>,
    pub breaker_failures: Setting<u64>,
    pub breaker_window_secs: Setting<u64>,
    pub breaker_cooldown: Setting<Cooldown>,
}

/// The words of a [`RecoveryChange`], as the command line and the API take
/// them. `None` leaves a setting as it is.
#[derive(Clone, Debug, Default)]
pub struct RecoveryWords<'a> {
    pub mode: Option<&'a str>,
    pub buffer_bytes: Option<&'a str>,
    pub breaker: Option<&'a str>,
    pub breaker_failures: Option<&'a str>,
    pub breaker_window_secs: Option<&'a str>,
    pub breaker_cooldown_secs: Option<&'a str>,
}

impl RecoveryChange {
    /// Parse the words, refusing what they cannot mean: an unknown mode or
    /// switch, and zero for the breaker's numbers (zero has meant three
    /// different things across these flags; here it means nothing).
    pub fn parse(words: &RecoveryWords<'_>) -> Result<Self, String> {
        let positive = |what: &'static str, max: u64| {
            move |w: &str| match w.parse::<u64>() {
                Ok(0) => Err(format!("{what} of zero is refused")),
                Ok(n) if n > max => Err(format!("{what} is at most {max}")),
                Ok(n) => Ok(n),
                Err(_) => Err(format!("{what}: `{w}` is not a number or `inherit`")),
            }
        };
        Ok(Self {
            mode: Setting::parse_with(words.mode, |w| match w {
                "fail-open" => Ok(RecoveryPolicy::FailOpen),
                "fail-closed" => Ok(RecoveryPolicy::FailClosed),
                _ => Err(format!(
                    "the mode is `fail-open`, `fail-closed` or `inherit`, not `{w}`"
                )),
            })?,
            // Zero is the buffer's documented "unbounded", as for every
            // other limit, so it is allowed here.
            buffer_bytes: Setting::parse_with(words.buffer_bytes, |w| {
                w.parse::<u64>()
                    .map_err(|e| format!("the buffer: `{w}` is not a number or `inherit` ({e})"))
            })?,
            breaker: Setting::parse_with(words.breaker, |w| match w {
                "on" => Ok(true),
                "off" => Ok(false),
                _ => Err(format!(
                    "the breaker is `on`, `off` or `inherit`, not `{w}`"
                )),
            })?,
            breaker_failures: Setting::parse_with(
                words.breaker_failures,
                positive("a failure count", MAX_BREAKER_FAILURES),
            )?,
            breaker_window_secs: Setting::parse_with(
                words.breaker_window_secs,
                positive("a window", MAX_BREAKER_SECS),
            )?,
            breaker_cooldown: Setting::parse_with(words.breaker_cooldown_secs, Cooldown::parse)?,
        })
    }

    /// Refuse what an install cannot take: `inherit` is `witm plugin
    /// recovery`'s word (at install there is nothing to go back to; read
    /// as "unset" it silently kept the stored override). Critique 10 of item
    /// 4's second pass, the host review's R6.
    pub fn for_install(self) -> Result<Self, String> {
        if matches!(self.mode, Setting::Inherit) || matches!(self.breaker, Setting::Inherit) {
            return Err(INHERIT_AT_INSTALL.to_string());
        }
        Ok(self)
    }

    /// [`Self::parse`] then [`Self::for_install`], for `witm plugin add`
    /// and the install API: an unknown word is refused with the words an
    /// install takes (`inherit`, which [`Self::parse`] lists, is not one).
    pub fn parse_for_install(words: &RecoveryWords<'_>) -> Result<Self, String> {
        if let Some(w) = words.mode
            && !matches!(w, "fail-open" | "fail-closed" | "inherit")
        {
            return Err(format!(
                "at install `--recovery` is `fail-open` or `fail-closed`, not `{w}`"
            ));
        }
        if let Some(w) = words.breaker
            && !matches!(w, "on" | "off" | "inherit")
        {
            return Err(format!(
                "at install `--breaker` is `on` or `off`, not `{w}`"
            ));
        }
        Self::parse(words).and_then(Self::for_install)
    }

    /// Whether the change asks for nothing.
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// Apply the change to `overrides`.
    pub fn apply(&self, overrides: &mut LimitOverrides) {
        self.mode.apply(&mut overrides.recovery);
        self.buffer_bytes
            .apply(&mut overrides.max_event_recovery_buffer_bytes);
        self.breaker.apply(&mut overrides.breaker);
        self.breaker_failures.apply(&mut overrides.breaker_failures);
        self.breaker_window_secs
            .apply(&mut overrides.breaker_window_secs);
        self.breaker_cooldown.apply(&mut overrides.breaker_cooldown);
    }
}

/// One resolved setting, and whether this plugin sets it or inherits it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, salvo::oapi::ToSchema)]
pub struct PolicyValue {
    pub value: String,
    /// `true`: set for this plugin; `false`: the global value.
    pub set_here: bool,
}

/// A plugin's recovery settings, resolved, each marked set here or
/// inherited: what `witm plugin list` and the plugin resource show.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, salvo::oapi::ToSchema)]
pub struct RecoveryView {
    /// `fail-closed` or `fail-open`.
    pub mode: PolicyValue,
    /// The recording cap for one event, in bytes (`0`: unbounded).
    pub buffer_bytes: PolicyValue,
    /// `on` or `off`.
    pub breaker: PolicyValue,
    pub breaker_failures: PolicyValue,
    pub breaker_window_secs: PolicyValue,
    /// Seconds, or `manual`.
    pub breaker_cooldown_secs: PolicyValue,
}

impl RecoveryView {
    pub fn of(overrides: &LimitOverrides, global: &ResolvedLimits) -> Self {
        let r = overrides.resolve(global);
        let v = |value: String, set_here: bool| PolicyValue { value, set_here };
        Self {
            mode: v(
                match r.recovery {
                    RecoveryPolicy::FailOpen => "fail-open",
                    RecoveryPolicy::FailClosed => "fail-closed",
                }
                .to_string(),
                overrides.recovery.is_some(),
            ),
            buffer_bytes: v(
                r.max_event_recovery_buffer_bytes.to_string(),
                overrides.max_event_recovery_buffer_bytes.is_some(),
            ),
            // The switch resolves against the mode: inherited `fail-open-only`
            // is on for a fail-open plugin and off for a fail-closed one.
            breaker: v(
                if r.breaker_on() { "on" } else { "off" }.to_string(),
                overrides.breaker.is_some(),
            ),
            breaker_failures: v(
                r.breaker_failures.to_string(),
                overrides.breaker_failures.is_some(),
            ),
            breaker_window_secs: v(
                r.breaker_window_secs.to_string(),
                overrides.breaker_window_secs.is_some(),
            ),
            breaker_cooldown_secs: v(
                r.breaker_cooldown.to_string(),
                overrides.breaker_cooldown.is_some(),
            ),
        }
    }

    /// One line per setting, for the command line: `mode: fail-open (set
    /// here)`.
    pub fn lines(&self) -> Vec<String> {
        let line = |name: &str, p: &PolicyValue| {
            format!(
                "{name}: {} ({})",
                p.value,
                if p.set_here { "set here" } else { "inherited" }
            )
        };
        vec![
            line("recovery", &self.mode),
            line("recovery buffer bytes", &self.buffer_bytes),
            line("breaker", &self.breaker),
            line("breaker failures", &self.breaker_failures),
            line("breaker window secs", &self.breaker_window_secs),
            line("breaker cool-down secs", &self.breaker_cooldown_secs),
        ]
    }
}

/// The resource dimension a plugin exceeded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LimitKind {
    Fuel,
    Memory,
    Timeout,
    TableElements,
    Instances,
    LocalStorageBytes,
    LocalStorageKeys,
    LogBytes,
    LogMessages,
    ResponseBodyBytes,
    EventRecoveryBufferBytes,
    /// All recordings together (`--plugin-recovery-total-bytes`): global,
    /// so it has no per-plugin override.
    RecoveryTotalBytes,
}

impl LimitKind {
    /// Stable identifier used as a structured log field, so breaches can be
    /// alerted on without parsing human-readable text.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Fuel => "max_fuel",
            Self::Memory => "max_memory_mb",
            Self::Timeout => "timeout_ms",
            Self::TableElements => "max_table_elements",
            Self::Instances => "max_instances",
            Self::LocalStorageBytes => "max_local_storage_bytes",
            Self::LocalStorageKeys => "max_local_storage_keys",
            Self::LogBytes => "max_log_bytes_per_event",
            Self::LogMessages => "max_log_messages_per_event",
            Self::ResponseBodyBytes => "max_response_body_bytes",
            Self::EventRecoveryBufferBytes => "max_event_recovery_buffer_bytes",
            Self::RecoveryTotalBytes => "plugin_recovery_total_bytes",
        }
    }
}

impl std::fmt::Display for LimitKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Counts limit breaches per plugin and emits a structured warning for each.
///
/// Shared via `Arc` because the capability clients that detect breaches (local
/// storage, logger, body writer) outlive any single guest call.
#[derive(Debug, Default)]
pub struct BreachRecorder {
    plugin_id: String,
    breaches: AtomicU64,
    /// Warnings emitted so far. A plugin hammering a limit in a tight loop must
    /// not be able to turn the *warning* into its own log-flood DoS, so the
    /// count is reported but the emission is capped.
    warnings_emitted: AtomicU64,
}

/// Warnings per recorder before emission is suppressed. The running total is
/// still tracked and reported on the suppression notice.
const MAX_WARNINGS: u64 = 32;

impl BreachRecorder {
    pub fn new(plugin_id: impl Into<String>) -> Arc<Self> {
        Arc::new(Self {
            plugin_id: plugin_id.into(),
            breaches: AtomicU64::new(0),
            warnings_emitted: AtomicU64::new(0),
        })
    }

    /// Total breaches recorded for this plugin.
    pub fn count(&self) -> u64 {
        self.breaches.load(Ordering::Relaxed)
    }

    pub fn plugin_id(&self) -> &str {
        &self.plugin_id
    }

    /// Record a breach and emit a structured warning.
    ///
    /// `observed` and `limit` are reported so an operator can distinguish a
    /// plugin that is marginally over a tight limit (probably a misconfigured
    /// limit) from one that is orders of magnitude over (probably hostile).
    pub fn record(&self, kind: LimitKind, observed: u64, limit: u64) {
        let total = self.breaches.fetch_add(1, Ordering::Relaxed) + 1;
        let emitted = self.warnings_emitted.fetch_add(1, Ordering::Relaxed) + 1;

        if emitted <= MAX_WARNINGS {
            tracing::warn!(
                target: "plugins::limits",
                plugin_id = %self.plugin_id,
                limit = kind.as_str(),
                observed,
                limit_value = limit,
                breach_count = total,
                "plugin exceeded a resource limit; request denied for this dimension"
            );
        }
        if emitted == MAX_WARNINGS {
            tracing::warn!(
                target: "plugins::limits",
                plugin_id = %self.plugin_id,
                breach_count = total,
                "further limit-breach warnings for this plugin will be suppressed; \
                 the breach counter keeps incrementing"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overrides_default_to_global() {
        let global = ResolvedLimits::DEFAULTS;
        let resolved = LimitOverrides::default().resolve(&global);
        assert_eq!(resolved, global);
    }

    #[test]
    fn overrides_win_over_global() {
        let global = ResolvedLimits::DEFAULTS;
        let overrides = LimitOverrides {
            max_fuel: Some(42),
            timeout_ms: Some(5),
            ..Default::default()
        };
        let resolved = overrides.resolve(&global);
        assert_eq!(resolved.max_fuel, 42);
        assert_eq!(resolved.timeout_ms, 5);
        // Untouched dimensions still inherit.
        assert_eq!(resolved.max_memory_mb, global.max_memory_mb);
    }

    /// A per-plugin override of `0` must survive resolution: that is the
    /// documented escape hatch for deliberately unbounding one plugin.
    #[test]
    fn zero_override_is_preserved_as_unbounded() {
        let global = ResolvedLimits {
            max_fuel: 1000,
            ..ResolvedLimits::DEFAULTS
        };
        let overrides = LimitOverrides {
            max_fuel: Some(0),
            ..Default::default()
        };
        assert_eq!(overrides.resolve(&global).max_fuel, 0);
    }

    /// Symmetry between the two structs is the property that guarantees rule 1
    /// (no globally-only limit). If a dimension is added to `ResolvedLimits`
    /// without a matching override, this fails.
    #[test]
    fn every_dimension_has_an_override() {
        let global = ResolvedLimits {
            max_fuel: 1,
            max_memory_mb: 1,
            timeout_ms: 1,
            max_table_elements: 1,
            max_instances: 1,
            max_local_storage_bytes: 1,
            max_local_storage_keys: 1,
            max_log_bytes_per_event: 1,
            max_log_messages_per_event: 1,
            max_response_body_bytes: 1,
            max_event_recovery_buffer_bytes: 1,
            recovery: RecoveryPolicy::FailClosed,
            breaker: BreakerMode::Off,
            breaker_failures: 1,
            breaker_window_secs: 1,
            breaker_cooldown: Cooldown::Secs(1),
        };
        let all = LimitOverrides {
            max_fuel: Some(9),
            max_memory_mb: Some(9),
            timeout_ms: Some(9),
            max_table_elements: Some(9),
            max_instances: Some(9),
            max_local_storage_bytes: Some(9),
            max_local_storage_keys: Some(9),
            max_log_bytes_per_event: Some(9),
            max_log_messages_per_event: Some(9),
            max_response_body_bytes: Some(9),
            max_event_recovery_buffer_bytes: Some(9),
            recovery: Some(RecoveryPolicy::FailOpen),
            breaker: Some(true),
            breaker_failures: Some(9),
            breaker_window_secs: Some(9),
            breaker_cooldown: Some(Cooldown::Manual),
        };
        let r = all.resolve(&global);
        // Every field must have taken the override value.
        assert_eq!(
            r,
            ResolvedLimits {
                max_fuel: 9,
                max_memory_mb: 9,
                timeout_ms: 9,
                max_table_elements: 9,
                max_instances: 9,
                max_local_storage_bytes: 9,
                max_local_storage_keys: 9,
                max_log_bytes_per_event: 9,
                max_log_messages_per_event: 9,
                max_response_body_bytes: 9,
                max_event_recovery_buffer_bytes: 9,
                recovery: RecoveryPolicy::FailOpen,
                breaker: BreakerMode::All,
                breaker_failures: 9,
                breaker_window_secs: 9,
                breaker_cooldown: Cooldown::Manual,
            }
        );
    }

    #[test]
    fn is_empty_detects_no_overrides() {
        assert!(LimitOverrides::default().is_empty());
        assert!(
            !LimitOverrides {
                max_fuel: Some(1),
                ..Default::default()
            }
            .is_empty()
        );
    }

    #[test]
    fn recorder_counts_every_breach_even_when_warnings_are_suppressed() {
        let rec = BreachRecorder::new("ns/name");
        for _ in 0..(MAX_WARNINGS + 50) {
            rec.record(LimitKind::LogBytes, 100, 10);
        }
        assert_eq!(rec.count(), MAX_WARNINGS + 50);
    }

    /// A row an older version wrote (no breaker fields) reads as
    /// inherited, and a row that sets nothing new is written without them,
    /// so an older version can still read it.
    #[test]
    fn rows_stay_readable_across_versions() {
        let old: LimitOverrides =
            serde_json::from_str(r#"{"max_memory_mb":64,"recovery":"fail-open"}"#)
                .expect("an older row reads");
        assert_eq!(old.max_memory_mb, Some(64));
        assert_eq!(old.recovery, Some(RecoveryPolicy::FailOpen));
        assert_eq!(old.breaker, None);
        let written = serde_json::to_string(&old).expect("serialises");
        assert!(!written.contains("breaker"), "{written}");

        // A newer version's field does not discard the ones this one knows.
        let newer: LimitOverrides =
            serde_json::from_str(r#"{"max_memory_mb":64,"some_later_knob":3}"#)
                .expect("a newer row reads");
        assert_eq!(newer.max_memory_mb, Some(64));

        let set = LimitOverrides {
            breaker: Some(false),
            breaker_cooldown: Some(Cooldown::Manual),
            breaker_failures: Some(3),
            ..Default::default()
        };
        let json = serde_json::to_string(&set).expect("serialises");
        assert_eq!(
            serde_json::from_str::<LimitOverrides>(&json).ok(),
            Some(set)
        );
        assert!(
            serde_json::from_str::<LimitOverrides>(r#"{"breaker_cooldown":0}"#).is_err(),
            "zero is refused in storage too"
        );
    }

    /// The breaker defaults: on for fail-open plugins, off for fail-closed
    /// ones; a per-plugin switch wins either way.
    #[test]
    fn the_breaker_resolves_per_plugin() {
        let global = ResolvedLimits::DEFAULTS;
        assert!(!global.breaker_on(), "fail-closed default: off");
        let open = LimitOverrides {
            recovery: Some(RecoveryPolicy::FailOpen),
            ..Default::default()
        };
        assert!(open.resolve(&global).breaker_on());
        let open_off = LimitOverrides {
            breaker: Some(false),
            ..open
        };
        assert!(!open_off.resolve(&global).breaker_on());
        let closed_on = LimitOverrides {
            breaker: Some(true),
            ..Default::default()
        };
        assert!(closed_on.resolve(&global).breaker_on());
    }

    /// The command line's and the API's words: `inherit` clears, zero is
    /// refused for the breaker's numbers, unknown words are refused.
    /// R6: `inherit` is refused at install, with the sentence that names
    /// `witm plugin recovery`.
    /// An unknown word at install lists what install takes, not
    /// `inherit`, which it refuses (final pass, 3).
    #[test]
    fn an_unknown_word_at_install_lists_only_what_install_takes() {
        for words in [
            RecoveryWords {
                mode: Some("bogus"),
                ..Default::default()
            },
            RecoveryWords {
                breaker: Some("bogus"),
                ..Default::default()
            },
        ] {
            let why = RecoveryChange::parse_for_install(&words).expect_err("refused");
            assert!(!why.contains("inherit"), "{why}");
            assert!(why.contains("bogus"), "{why}");
        }
        assert!(
            RecoveryChange::parse_for_install(&RecoveryWords {
                mode: Some("fail-closed"),
                breaker: Some("off"),
                ..Default::default()
            })
            .is_ok()
        );
    }

    #[test]
    fn inherit_is_refused_at_install() {
        let inherit = RecoveryChange::parse(&RecoveryWords {
            mode: Some("inherit"),
            ..Default::default()
        })
        .expect("a word");
        assert_eq!(
            inherit.for_install().err().as_deref(),
            Some(INHERIT_AT_INSTALL)
        );
        let open = RecoveryChange::parse(&RecoveryWords {
            mode: Some("fail-open"),
            breaker: Some("on"),
            ..Default::default()
        })
        .expect("words");
        assert!(open.for_install().is_ok());
    }

    #[test]
    fn recovery_words_parse_and_apply() {
        let change = RecoveryChange::parse(&RecoveryWords {
            mode: Some("fail-open"),
            breaker_cooldown_secs: Some("manual"),
            breaker_failures: Some("3"),
            ..Default::default()
        })
        .expect("valid words");
        let mut o = LimitOverrides {
            max_memory_mb: Some(64),
            ..Default::default()
        };
        change.apply(&mut o);
        assert_eq!(o.recovery, Some(RecoveryPolicy::FailOpen));
        assert_eq!(o.breaker_cooldown, Some(Cooldown::Manual));
        assert_eq!(o.breaker_failures, Some(3));
        assert_eq!(o.max_memory_mb, Some(64), "other limits are untouched");

        let back = RecoveryChange::parse(&RecoveryWords {
            mode: Some("inherit"),
            ..Default::default()
        })
        .expect("inherit is a word");
        back.apply(&mut o);
        assert_eq!(o.recovery, None);
        assert_eq!(o.breaker_failures, Some(3), "left as it was");

        for words in [
            RecoveryWords {
                breaker_failures: Some("0"),
                ..Default::default()
            },
            RecoveryWords {
                breaker_window_secs: Some("0"),
                ..Default::default()
            },
            RecoveryWords {
                breaker_cooldown_secs: Some("0"),
                ..Default::default()
            },
            RecoveryWords {
                mode: Some("fail-sideways"),
                ..Default::default()
            },
            RecoveryWords {
                breaker: Some("maybe"),
                ..Default::default()
            },
            RecoveryWords {
                breaker_failures: Some("1001"),
                ..Default::default()
            },
            RecoveryWords {
                breaker_window_secs: Some("86401"),
                ..Default::default()
            },
            RecoveryWords {
                breaker_cooldown_secs: Some("18446744073709551615"),
                ..Default::default()
            },
        ] {
            assert!(RecoveryChange::parse(&words).is_err(), "{words:?}");
        }

        let view = RecoveryView::of(&o, &ResolvedLimits::DEFAULTS);
        assert_eq!(view.mode.value, "fail-closed");
        assert!(!view.mode.set_here);
        assert_eq!(view.breaker_cooldown_secs.value, "manual");
        assert!(view.breaker_cooldown_secs.set_here);
    }

    #[test]
    fn overrides_roundtrip_through_json() {
        let o = LimitOverrides {
            max_fuel: Some(7),
            max_local_storage_bytes: Some(0),
            ..Default::default()
        };
        let json = serde_json::to_string(&o).unwrap();
        let back: LimitOverrides = serde_json::from_str(&json).unwrap();
        assert_eq!(o, back);
    }
}
