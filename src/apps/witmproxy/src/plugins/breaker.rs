// SPDX-License-Identifier: AGPL-3.0-only
//! The breaker: after repeated failures of one plugin on one host, the
//! outcome those failures have been having is applied without running the
//! plugin (`docs/agent-2026-11-13/recovery.md`, section 3).
//!
//! # What a tripped breaker does
//!
//! It *predicts* failure. For the traffic it covers, a fail-open plugin is
//! skipped and a fail-closed plugin refuses, without being run: the same
//! outcome each failure already had. A breaker never changes what a failure
//! does, only how far one failure is taken to speak for the next.
//!
//! # A pure state machine
//!
//! Every call takes `now`: the module reads no clock, so its tests step
//! time by adding to an `Instant` and need no time to pass. The caller (the
//! registry's chain) decides what is *countable* evidence from what only it
//! knows (the policy, whether the failure was recovered, whether the
//! upstream failed or stalled under the plugin) and passes a verdict; this
//! module applies the one filter that is about time ("one at a time"), the
//! states, the bounds and the log lines.
//!
//! The chain (`PluginRegistry::handle_event_from`) admits each plugin
//! before it runs and reports the outcome after, with the origin the proxy
//! computed from the client's request ([`RequestOrigin`]).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tracing::{info, warn};

use crate::plugins::limits::{Cooldown, RecoveryPolicy};

/// At most this many hosts are tracked per tenant and plugin.
pub const MAX_HOSTS: usize = 256;

/// The longest host name shown, in bytes (DNS's own bound).
pub const MAX_HOST_SHOWN: usize = 253;

// ==============================================================================
// The key, and the request class, from the client's request
// ==============================================================================

/// Whose breaker a failure lands on: (tenant or client, plugin, host).
///
/// The first part is the resolved tenant, else the client's address (an
/// IP, no port: critique 4 of item 4's second pass): anonymous clients are
/// not one trusted party, and one that forges its request class must not
/// trip a fail-open plugin for all the others. The host is the client's
/// request's, normalised, taken once before any plugin runs. `None` is "no
/// request" (timers, a `create` that failed outside one), its own key per
/// party and plugin; a request without a host never reaches the chain (the
/// proxy answers it 400), so it cannot land there.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct BreakerKey {
    pub tenant: Option<String>,
    /// The client's address, when there is no tenant.
    pub client: Option<std::net::IpAddr>,
    pub plugin: String,
    pub host: Option<String>,
}

/// At most this many anonymous clients tracked per plugin; the one that
/// failed longest ago is evicted (forgetting a prediction, as for hosts).
pub const MAX_CLIENTS: usize = 1_024;

/// The table key: (tenant, client, plugin).
type TableKey = (Option<String>, Option<std::net::IpAddr>, String);

impl BreakerKey {
    fn table(&self) -> TableKey {
        (self.tenant.clone(), self.client, self.plugin.clone())
    }
}

/// Whether a request may be evidence against a plugin, read from the
/// client's request before any plugin could strip the header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RequestClass {
    /// `Sec-Fetch-Site: same-origin` or `none`, or no such header (a
    /// client that is not a browser): the site's own or the user's request.
    Countable,
    /// `cross-site`, `same-site`, or anything else: a page elsewhere may
    /// have caused it (scripted navigations to a slow URL of the victim's).
    NotCountable,
    /// No `Sec-Fetch-Site` at all: a client that is not a browser, or an
    /// older browser that sends none (whose users' cross-site navigations
    /// then look like their own). Counted unless
    /// `--plugin-breaker-count same-origin-only` (host review m85, R7).
    Headerless,
}

impl RequestClass {
    /// Whether the class may be evidence, `headerless` saying whether a
    /// request with no `Sec-Fetch-Site` is (`--plugin-breaker-count`).
    pub fn counts(self, headerless: bool) -> bool {
        match self {
            Self::Countable => true,
            Self::Headerless => headerless,
            Self::NotCountable => false,
        }
    }

    /// The class of a request whose `Sec-Fetch-Site` is `sec_fetch_site`.
    /// A page cannot set the header; a proxy client can, and is trusted
    /// with its own tenant's breakers.
    pub fn of(sec_fetch_site: Option<&[u8]>) -> Self {
        match sec_fetch_site {
            None => Self::Headerless,
            Some(v)
                if v.eq_ignore_ascii_case(b"same-origin") || v.eq_ignore_ascii_case(b"none") =>
            {
                Self::Countable
            }
            Some(_) => Self::NotCountable,
        }
    }
}

/// What the breaker reads of the client's request: its host and its class.
/// Computed once, by the proxy, from the request the client sent, before
/// any plugin runs; the request, response and content events of that
/// request all use it. Never from an event a plugin returned: a plugin can
/// rewrite the request context later plugins see, and must not choose
/// whose breaker a failure lands on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RequestOrigin {
    pub host: Option<String>,
    pub class: RequestClass,
}

impl RequestOrigin {
    /// The origin of a request the client sent.
    pub fn of<B>(req: &hyper::Request<B>) -> Self {
        let uri = req.uri();
        let host = uri
            .host()
            .map(str::to_string)
            .or_else(|| {
                req.headers()
                    .get(hyper::header::HOST)
                    .and_then(|h| h.to_str().ok())
                    .map(|h| h.rsplit_once(':').map_or(h, |(host, _)| host).to_string())
            })
            .map(|h| normalise_host(&h, uri.port_u16(), uri.scheme_str().or(Some("https"))));
        Self {
            host,
            class: RequestClass::of(
                req.headers()
                    .get("sec-fetch-site")
                    .map(hyper::header::HeaderValue::as_bytes),
            ),
        }
    }
}

/// A tenant id as shown (escaped and cut as a host is).
pub fn shown_tenant(tenant: Option<&str>) -> String {
    match tenant {
        Some(t) => shown_host(Some(t)),
        None => "(anonymous)".to_string(),
    }
}

/// The host part of a breaker key: lower-cased, a trailing dot removed, the
/// port kept when it is not the scheme's default.
pub fn normalise_host(host: &str, port: Option<u16>, scheme: Option<&str>) -> String {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let default = match scheme {
        Some(s) if s.eq_ignore_ascii_case("http") => Some(80),
        Some(s) if s.eq_ignore_ascii_case("https") => Some(443),
        _ => None,
    };
    match port {
        Some(p) if Some(p) != default => format!("{host}:{p}"),
        _ => host,
    }
}

/// A host as printed anywhere (logs, `witm plugin list`, the API): escaped
/// and cut at [`MAX_HOST_SHOWN`] bytes. `--host` takes it as shown.
pub fn shown_host(host: Option<&str>) -> String {
    let Some(host) = host else {
        return "(no request)".to_string();
    };
    let escaped: String = host.escape_default().collect();
    if escaped.len() <= MAX_HOST_SHOWN {
        return escaped;
    }
    let mut end = MAX_HOST_SHOWN;
    while !escaped.is_char_boundary(end) {
        end -= 1;
    }
    escaped.get(..end).unwrap_or_default().to_string()
}

// ==============================================================================
// Settings, admission and outcomes
// ==============================================================================

/// One plugin's breaker settings, resolved.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BreakerSettings {
    /// Counted failures within `window` that trip it (at least one).
    pub failures: u64,
    pub window: Duration,
    pub cooldown: Cooldown,
    /// What covered traffic gets: skipped (fail-open) or refused.
    pub policy: RecoveryPolicy,
}

/// What the chain does with a plugin for one event.
#[derive(Debug)]
pub enum Admission {
    /// Run the plugin.
    Run,
    /// Run it as the half-open probe; report how it went through the
    /// guard (dropping the guard gives the slot back).
    Probe(ProbeGuard),
    /// Do not run it: apply the plugin's policy (skip under fail-open,
    /// refuse under fail-closed).
    Covered,
}

/// How a run went, as evidence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Success,
    /// A failure the caller judged countable (see the module's docs), and
    /// when its event began.
    CountedFailure {
        began: Instant,
    },
    /// A failure that is not evidence (cross-site, the upstream's, or an
    /// unrecoverable failure of a fail-open plugin).
    UncountedFailure,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Closed,
    /// `until` is `None` for a manual cool-down.
    Open {
        since: Instant,
        until: Option<Instant>,
    },
    HalfOpen {
        probing: bool,
    },
}

#[derive(Debug)]
struct Entry {
    state: State,
    /// When each counted failure in the window ended.
    counted: VecDeque<Instant>,
    /// When the last counted failure ended: a failure counts only if its
    /// event began after this.
    last_counted_end: Option<Instant>,
    /// When the entry last saw a failure, for eviction.
    last_failure: Instant,
    /// Events covered since it opened (counted, not logged).
    covered: u64,
}

impl Entry {
    fn tripped(&self) -> bool {
        !matches!(self.state, State::Closed)
    }
}

/// What a state change says in the log.
enum Said {
    Opened { failures: usize },
    Closed,
}

/// One tenant's and plugin's hosts.
type Table = HashMap<Option<String>, Entry>;

/// What a tripped breaker is, for `witm plugin list` and the API.
#[derive(
    Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize, salvo::oapi::ToSchema,
)]
pub struct TrippedView {
    pub tenant: Option<String>,
    /// The anonymous client's address, when there is no tenant.
    #[serde(default)]
    pub client: Option<String>,
    /// As shown: escaped, at most 253 bytes; `--host` takes it so.
    pub host: String,
    /// `open` or `half-open`.
    pub state: String,
    /// Seconds since it opened, if open.
    pub opened_secs_ago: Option<u64>,
    /// Seconds until a probe may run; `None` for a manual cool-down or
    /// half-open.
    pub closes_in_secs: Option<u64>,
    /// Events covered since it opened.
    pub covered: u64,
}

/// Every breaker of a registry, in memory (a restart closes them all: the
/// safe direction, since a closed breaker means the plugin runs).
#[derive(Debug, Default)]
pub struct Breakers {
    tables: Mutex<HashMap<TableKey, Table>>,
}

impl Breakers {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<TableKey, Table>> {
        // No invariant spans entries; a poisoned lock is a panic elsewhere.
        match self.tables.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Whether `key`'s plugin runs for an event of `class` at `now`.
    pub fn admit(
        self: &Arc<Self>,
        key: &BreakerKey,
        class: RequestClass,
        now: Instant,
    ) -> Admission {
        let mut tables = self.lock();
        let Some(entry) = tables
            .get_mut(&key.table())
            .and_then(|t| t.get_mut(&key.host))
        else {
            return Admission::Run;
        };
        if let State::Open {
            until: Some(until), ..
        } = entry.state
            && now >= until
        {
            entry.state = State::HalfOpen { probing: false };
        }
        match entry.state {
            State::Closed => Admission::Run,
            // Only a countable event probes: a cross-site request as the
            // probe would let another site hold the breaker open for ever.
            State::HalfOpen { probing: false } if class == RequestClass::Countable => {
                entry.state = State::HalfOpen { probing: true };
                Admission::Probe(ProbeGuard {
                    breakers: Arc::clone(self),
                    key: key.clone(),
                    done: false,
                })
            }
            State::Open { .. } | State::HalfOpen { .. } => {
                entry.covered = entry.covered.saturating_add(1);
                Admission::Covered
            }
        }
    }

    /// Record how a run that was admitted with [`Admission::Run`] went,
    /// ending at `now`.
    pub fn record(
        &self,
        key: &BreakerKey,
        settings: &BreakerSettings,
        outcome: Outcome,
        now: Instant,
    ) {
        self.apply(key, settings, outcome, now, false);
    }

    fn apply(
        &self,
        key: &BreakerKey,
        settings: &BreakerSettings,
        outcome: Outcome,
        now: Instant,
        probe: bool,
    ) {
        // The line to log, emitted after the lock is released: a log sink
        // that blocks must not hold up every event's admission.
        let said = self.apply_locked(key, settings, outcome, now, probe);
        match said {
            Some(Said::Opened { failures }) => warn!(
                target: "plugins::breaker",
                tenant = %shown_tenant(key.tenant.as_deref()),
                plugin_id = %key.plugin,
                host = %shown_host(key.host.as_deref()),
                failures,
                window_secs = settings.window.as_secs(),
                cooldown = %settings.cooldown,
                covered_traffic_gets = match settings.policy {
                    RecoveryPolicy::FailOpen => "the plugin skipped",
                    RecoveryPolicy::FailClosed => "a 502, without running the plugin",
                },
                "the plugin's breaker opened for this host; reset with \
                 `witm plugin breaker reset {} --host <host>`",
                key.plugin
            ),
            Some(Said::Closed) => info!(
                target: "plugins::breaker",
                tenant = %shown_tenant(key.tenant.as_deref()),
                plugin_id = %key.plugin,
                host = %shown_host(key.host.as_deref()),
                "the plugin's breaker closed: its probe succeeded"
            ),
            None => {}
        }
    }

    fn apply_locked(
        &self,
        key: &BreakerKey,
        settings: &BreakerSettings,
        outcome: Outcome,
        now: Instant,
        probe: bool,
    ) -> Option<Said> {
        let mut tables = self.lock();
        let table_key = key.table();
        match outcome {
            Outcome::Success | Outcome::UncountedFailure => {
                // Never creates a table: only a counted failure is tracked.
                let entry = tables.get_mut(&table_key)?.get_mut(&key.host)?;
                if !probe {
                    return None;
                }
                if outcome == Outcome::Success {
                    entry.state = State::Closed;
                    entry.counted.clear();
                    entry.covered = 0;
                    return Some(Said::Closed);
                }
                // Not evidence either way: the slot goes back.
                entry.state = State::HalfOpen { probing: false };
                None
            }
            Outcome::CountedFailure { began } => {
                if key.client.is_some() && !tables.contains_key(&table_key) {
                    make_room_for_a_client(&mut tables, &key.plugin);
                }
                let table = tables.entry(table_key).or_default();
                if !table.contains_key(&key.host) {
                    make_room(table);
                    table.insert(
                        key.host.clone(),
                        Entry {
                            state: State::Closed,
                            counted: VecDeque::new(),
                            last_counted_end: None,
                            last_failure: now,
                            covered: 0,
                        },
                    );
                }
                let entry = table.get_mut(&key.host)?;
                entry.last_failure = now;
                // A run that is not the probe while the breaker is tripped was
                // admitted before the trip: its failure is old news, and must
                // not move `last_counted_end` past the probe's start (which
                // would make the probe's own failure look overlapping and be
                // dropped, leaving the breaker half-open).
                if !probe && entry.tripped() {
                    return None;
                }
                // One at a time: thirty requests of one page load failing
                // together in one outage of the plugin's backend are one
                // piece of evidence, not thirty.
                if entry.last_counted_end.is_some_and(|end| began < end) {
                    if probe {
                        entry.state = State::HalfOpen { probing: false };
                    }
                    return None;
                }
                entry.last_counted_end = Some(now);
                entry.counted.push_back(now);
                // Only the last `failures` matter, and only within the window.
                let keep = usize::try_from(settings.failures)
                    .unwrap_or(usize::MAX)
                    .max(1);
                while entry.counted.len() > keep
                    || entry
                        .counted
                        .front()
                        .is_some_and(|t| now.saturating_duration_since(*t) > settings.window)
                {
                    entry.counted.pop_front();
                }
                let trips = probe
                    || (entry.state == State::Closed
                        && entry.counted.len() as u64 >= settings.failures);
                if !trips {
                    return None;
                }
                // A cool-down past what the clock can hold reads as `manual`
                // (open until reset): never a panic, never shorter than asked.
                let until = match settings.cooldown {
                    Cooldown::Secs(s) => now.checked_add(Duration::from_secs(s)),
                    Cooldown::Manual => None,
                };
                entry.state = State::Open { since: now, until };
                entry.covered = 0;
                Some(Said::Opened {
                    failures: entry.counted.len(),
                })
            }
        }
    }

    /// Close breakers of `plugin`: one host's (as shown), or all of them,
    /// for every tenant. Returns how many were closed.
    pub fn reset(&self, plugin: &str, host: Option<&str>) -> usize {
        self.reset_where(plugin, host, |_| true)
    }

    /// [`Breakers::reset`] for the tenants `visible` admits only: what a
    /// caller of the API may see, it may reset.
    pub fn reset_where(
        &self,
        plugin: &str,
        host: Option<&str>,
        visible: impl Fn(Option<&str>) -> bool,
    ) -> usize {
        let mut tables = self.lock();
        let mut closed = 0;
        for ((tenant, _, p), table) in tables.iter_mut() {
            if p != plugin || !visible(tenant.as_deref()) {
                continue;
            }
            table.retain(|h, entry| {
                let matches = host.is_none_or(|wanted| shown_host(h.as_deref()) == wanted);
                if matches && entry.tripped() {
                    closed += 1;
                }
                !matches
            });
        }
        tables.retain(|_, t| !t.is_empty());
        closed
    }

    /// The tripped breakers of `plugin`, at `now`.
    pub fn tripped(&self, plugin: &str, now: Instant) -> Vec<TrippedView> {
        self.tripped_where(plugin, now, |_| true)
    }

    /// [`Breakers::tripped`] for the tenants `visible` admits only. A host
    /// in a tripped breaker is browsing: who visited what.
    pub fn tripped_where(
        &self,
        plugin: &str,
        now: Instant,
        visible: impl Fn(Option<&str>) -> bool,
    ) -> Vec<TrippedView> {
        let tables = self.lock();
        let mut out: Vec<TrippedView> = tables
            .iter()
            .filter(|((tenant, _, p), _)| p == plugin && visible(tenant.as_deref()))
            .flat_map(|((tenant, client, _), table)| {
                table.iter().filter(|(_, e)| e.tripped()).map(|(host, e)| {
                    let (state, opened, closes) = match e.state {
                        State::Open { since, until } => (
                            "open",
                            Some(now.saturating_duration_since(since).as_secs()),
                            until.map(|u| u.saturating_duration_since(now).as_secs()),
                        ),
                        _ => ("half-open", None, None),
                    };
                    TrippedView {
                        tenant: tenant.as_deref().map(|t| shown_tenant(Some(t))),
                        client: client.map(|c| c.to_string()),
                        host: shown_host(host.as_deref()),
                        state: state.to_string(),
                        opened_secs_ago: opened,
                        closes_in_secs: closes,
                        covered: e.covered,
                    }
                })
            })
            .collect();
        out.sort_by(|a, b| (&a.tenant, &a.host).cmp(&(&b.tenant, &b.host)));
        out
    }

    /// Tables (tenant and plugin pairs) tracked (tests: no leak).
    #[cfg(test)]
    fn tables(&self) -> usize {
        self.lock().len()
    }

    /// Hosts tracked for one tenant and plugin (tests: the bound).
    pub fn tracked(&self, tenant: Option<&str>, plugin: &str) -> usize {
        self.lock()
            .get(&(tenant.map(str::to_string), None, plugin.to_string()))
            .map_or(0, HashMap::len)
    }
}

/// Make room for one more anonymous client of `plugin`: evict the one whose
/// last failure is oldest.
fn make_room_for_a_client(tables: &mut HashMap<TableKey, Table>, plugin: &str) {
    let clients: Vec<(TableKey, Instant)> = tables
        .iter()
        .filter(|((_, client, p), _)| client.is_some() && p == plugin)
        .filter_map(|(k, t)| {
            t.values()
                .map(|e| e.last_failure)
                .max()
                .map(|at| (k.clone(), at))
        })
        .collect();
    if clients.len() < MAX_CLIENTS {
        return;
    }
    if let Some((victim, _)) = clients.into_iter().min_by_key(|(_, at)| *at) {
        tables.remove(&victim);
    }
}

/// Make room for one more host: evict the entry that failed longest ago,
/// a tripped one only when every one is tripped. Eviction forgets a
/// prediction, so the plugin runs again there.
fn make_room(table: &mut Table) {
    if table.len() < MAX_HOSTS {
        return;
    }
    let victim = table
        .iter()
        .filter(|(_, e)| !e.tripped())
        .min_by_key(|(_, e)| e.last_failure)
        .or_else(|| table.iter().min_by_key(|(_, e)| e.last_failure))
        .map(|(h, _)| h.clone());
    if let Some(victim) = victim {
        table.remove(&victim);
    }
}

/// The half-open slot, held by the event that probes. Report the outcome
/// with [`ProbeGuard::finish`]; dropped without one (the client went away),
/// it gives the slot back without a new cool-down.
#[derive(Debug)]
pub struct ProbeGuard {
    breakers: Arc<Breakers>,
    key: BreakerKey,
    done: bool,
}

impl ProbeGuard {
    pub fn finish(mut self, settings: &BreakerSettings, outcome: Outcome, now: Instant) {
        self.done = true;
        self.breakers.apply(&self.key, settings, outcome, now, true);
    }
}

impl Drop for ProbeGuard {
    fn drop(&mut self) {
        if self.done {
            return;
        }
        let mut tables = self.breakers.lock();
        if let Some(entry) = tables
            .get_mut(&self.key.table())
            .and_then(|t| t.get_mut(&self.key.host))
            && entry.state == (State::HalfOpen { probing: true })
        {
            entry.state = State::HalfOpen { probing: false };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLUGIN: &str = "ezco/ytfilter";

    fn key(tenant: Option<&str>, host: &str) -> BreakerKey {
        BreakerKey {
            tenant: tenant.map(str::to_string),
            client: None,
            plugin: PLUGIN.to_string(),
            host: Some(host.to_string()),
        }
    }

    fn settings(cooldown: Cooldown) -> BreakerSettings {
        BreakerSettings {
            failures: 5,
            window: Duration::from_secs(120),
            cooldown,
            policy: RecoveryPolicy::FailOpen,
        }
    }

    /// A failure of an event that ran from `began` to `ended` seconds.
    fn fail(
        b: &Arc<Breakers>,
        k: &BreakerKey,
        s: &BreakerSettings,
        t0: Instant,
        began: u64,
        ended: u64,
    ) {
        b.record(
            k,
            s,
            Outcome::CountedFailure {
                began: t0 + Duration::from_secs(began),
            },
            t0 + Duration::from_secs(ended),
        );
    }

    fn admitted(b: &Arc<Breakers>, k: &BreakerKey, t0: Instant, at: u64) -> &'static str {
        match b.admit(k, RequestClass::Countable, t0 + Duration::from_secs(at)) {
            Admission::Run => "run",
            Admission::Probe(_) => "probe",
            Admission::Covered => "covered",
        }
    }

    /// Exactly N counted failures within the window trip it; N-1 do not, and
    /// N spread wider than the window do not.
    #[test]
    fn trips_at_exactly_n_within_the_window_and_not_across_it() {
        let t0 = Instant::now();
        let s = settings(Cooldown::Secs(600));
        let b = Breakers::new();
        let k = key(None, "www.youtube.com");
        for i in 0..4 {
            fail(&b, &k, &s, t0, i * 10, i * 10 + 1);
        }
        assert_eq!(admitted(&b, &k, t0, 45), "run", "four is not five");
        fail(&b, &k, &s, t0, 50, 51);
        assert_eq!(admitted(&b, &k, t0, 52), "covered", "the fifth trips it");

        let b = Breakers::new();
        for i in 0..5 {
            // 40 s apart: the first has left the window by the fifth.
            fail(&b, &k, &s, t0, i * 40, i * 40 + 1);
        }
        assert_eq!(admitted(&b, &k, t0, 200), "run", "not within 120 s");
    }

    /// Thirty overlapping failures (one page load, one outage) are one.
    #[test]
    fn thirty_overlapping_failures_count_once() {
        let t0 = Instant::now();
        let s = BreakerSettings {
            failures: 2,
            ..settings(Cooldown::Secs(600))
        };
        let b = Breakers::new();
        let k = key(None, "www.youtube.com");
        for i in 0..30 {
            // All began at 0..1 s, ending at 10 + i/10 s.
            b.record(
                &k,
                &s,
                Outcome::CountedFailure {
                    began: t0 + Duration::from_millis(i * 30),
                },
                t0 + Duration::from_secs(10) + Duration::from_millis(i * 100),
            );
        }
        assert_eq!(admitted(&b, &k, t0, 20), "run", "one piece of evidence");
        fail(&b, &k, &s, t0, 30, 31);
        assert_eq!(
            admitted(&b, &k, t0, 32),
            "covered",
            "the second in sequence trips it"
        );
    }

    /// Covered traffic is not run; other hosts and other tenants still run
    /// the plugin.
    #[test]
    fn a_trip_covers_its_key_and_nothing_else() {
        let t0 = Instant::now();
        let s = settings(Cooldown::Secs(600));
        let b = Breakers::new();
        let victim = key(Some("alice"), "www.youtube.com");
        for i in 0..5 {
            fail(&b, &victim, &s, t0, i * 2, i * 2 + 1);
        }
        assert_eq!(admitted(&b, &victim, t0, 11), "covered");
        assert_eq!(
            admitted(&b, &key(Some("alice"), "m.youtube.com"), t0, 11),
            "run"
        );
        assert_eq!(
            admitted(&b, &key(Some("bob"), "www.youtube.com"), t0, 11),
            "run"
        );
        assert_eq!(admitted(&b, &key(None, "www.youtube.com"), t0, 11), "run");
        let views = b.tripped(PLUGIN, t0 + Duration::from_secs(11));
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].covered, 1, "covered events are counted");
        assert_eq!(views[0].closes_in_secs, Some(600 - 2));
    }

    /// Half-open: the cool-down ends, one countable event probes while the
    /// rest stay covered; success closes, a counted failure reopens for
    /// another cool-down, a probe with no outcome gives the slot back; a
    /// cross-site event never probes.
    #[test]
    fn half_open_both_ways_and_a_dropped_probe_frees_the_slot() {
        let t0 = Instant::now();
        let s = settings(Cooldown::Secs(600));
        let k = key(None, "www.youtube.com");
        let trip = |b: &Arc<Breakers>| {
            for i in 0..5 {
                fail(b, &k, &s, t0, i * 2, i * 2 + 1);
            }
        };
        let after = t0 + Duration::from_secs(700);

        // Success closes.
        let b = Breakers::new();
        trip(&b);
        assert!(
            matches!(
                b.admit(&k, RequestClass::NotCountable, after),
                Admission::Covered
            ),
            "a cross-site event is never the probe"
        );
        let Admission::Probe(probe) = b.admit(&k, RequestClass::Countable, after) else {
            panic!("the first countable event probes")
        };
        assert!(
            matches!(
                b.admit(&k, RequestClass::Countable, after),
                Admission::Covered
            ),
            "one probe at a time"
        );
        probe.finish(&s, Outcome::Success, after);
        assert!(matches!(
            b.admit(&k, RequestClass::Countable, after),
            Admission::Run
        ));

        // A counted failure reopens for another cool-down.
        let b = Breakers::new();
        trip(&b);
        let Admission::Probe(probe) = b.admit(&k, RequestClass::Countable, after) else {
            panic!("probe")
        };
        probe.finish(
            &s,
            Outcome::CountedFailure { began: after },
            after + Duration::from_secs(1),
        );
        assert!(matches!(
            b.admit(
                &k,
                RequestClass::Countable,
                after + Duration::from_secs(500)
            ),
            Admission::Covered
        ));
        assert!(matches!(
            b.admit(
                &k,
                RequestClass::Countable,
                after + Duration::from_secs(602)
            ),
            Admission::Probe(_)
        ));

        // Dropped: the slot is free again at once, no new cool-down.
        let b = Breakers::new();
        trip(&b);
        let probe = b.admit(&k, RequestClass::Countable, after);
        assert!(matches!(probe, Admission::Probe(_)));
        drop(probe);
        assert!(matches!(
            b.admit(&k, RequestClass::Countable, after),
            Admission::Probe(_)
        ));
    }

    /// Uncounted failures (cross-site, the upstream's, an unrecoverable
    /// fail-open failure) never trip it.
    #[test]
    fn uncounted_failures_never_trip() {
        let t0 = Instant::now();
        let s = BreakerSettings {
            failures: 1,
            ..settings(Cooldown::Secs(600))
        };
        let b = Breakers::new();
        let k = key(None, "www.youtube.com");
        for i in 0..100 {
            b.record(
                &k,
                &s,
                Outcome::UncountedFailure,
                t0 + Duration::from_secs(i),
            );
        }
        assert_eq!(admitted(&b, &k, t0, 200), "run");
        assert_eq!(b.tracked(None, PLUGIN), 0, "nothing tracked either");
        for i in 0..100 {
            b.record(
                &key(Some(&format!("t{i}")), "x.example"),
                &s,
                Outcome::Success,
                t0,
            );
        }
        assert_eq!(
            b.tables(),
            0,
            "successes and uncounted failures create no table"
        );
    }

    /// A run admitted before the trip that fails while the breaker is
    /// half-open is old news: the probe's own failure still reopens it.
    #[test]
    fn a_stale_failure_does_not_swallow_the_probes() {
        let t0 = Instant::now();
        let s = BreakerSettings {
            failures: 1,
            ..settings(Cooldown::Secs(100))
        };
        let b = Breakers::new();
        let k = key(None, "a.example");
        fail(&b, &k, &s, t0, 0, 1);
        let Admission::Probe(probe) =
            b.admit(&k, RequestClass::Countable, t0 + Duration::from_secs(200))
        else {
            panic!("half-open: a probe")
        };
        // Began before the trip, ends after the probe started.
        fail(&b, &k, &s, t0, 0, 210);
        probe.finish(
            &s,
            Outcome::CountedFailure {
                began: t0 + Duration::from_secs(200),
            },
            t0 + Duration::from_secs(220),
        );
        assert_eq!(
            admitted(&b, &k, t0, 230),
            "covered",
            "the probe's failure reopened it"
        );
    }

    /// `manual` stays open until a reset; a reset by host closes that
    /// host's only.
    #[test]
    fn manual_stays_open_until_reset() {
        let t0 = Instant::now();
        let s = BreakerSettings {
            failures: 1,
            ..settings(Cooldown::Manual)
        };
        let b = Breakers::new();
        let a = key(None, "a.example");
        let c = key(None, "c.example");
        fail(&b, &a, &s, t0, 0, 1);
        fail(&b, &c, &s, t0, 0, 1);
        assert_eq!(admitted(&b, &a, t0, 1_000_000), "covered");
        assert_eq!(b.reset(PLUGIN, Some("a.example")), 1);
        assert_eq!(admitted(&b, &a, t0, 1_000_000), "run");
        assert_eq!(admitted(&b, &c, t0, 1_000_000), "covered");
        assert_eq!(b.reset(PLUGIN, None), 1);
        assert_eq!(admitted(&b, &c, t0, 1_000_000), "run");
    }

    /// Ten thousand distinct failing hosts: the table stays at 256, and
    /// the tripped entries are the last to go.
    #[test]
    fn the_table_is_bounded_under_ten_thousand_hosts() {
        let t0 = Instant::now();
        let s = BreakerSettings {
            failures: 1,
            ..settings(Cooldown::Manual)
        };
        let b = Breakers::new();
        let kept = key(None, "tripped.example");
        fail(&b, &kept, &s, t0, 0, 1);
        let s2 = BreakerSettings { failures: 2, ..s };
        for i in 0..10_000u64 {
            fail(
                &b,
                &key(None, &format!("h{i}.example")),
                &s2,
                t0,
                2 + i,
                3 + i,
            );
        }
        assert!(b.tracked(None, PLUGIN) <= MAX_HOSTS);
        assert_eq!(
            admitted(&b, &kept, t0, 10_010),
            "covered",
            "tripped: evicted last"
        );
    }

    /// A cool-down too long for the clock reads as `manual`; the record of
    /// counted failures holds at most `failures` of them.
    #[test]
    fn huge_numbers_neither_panic_nor_grow() {
        let t0 = Instant::now();
        let s = BreakerSettings {
            failures: 3,
            cooldown: Cooldown::Secs(u64::MAX),
            ..settings(Cooldown::Manual)
        };
        let b = Breakers::new();
        let k = key(None, "a.example");
        for i in 0..3 {
            fail(&b, &k, &s, t0, i * 2, i * 2 + 1);
        }
        assert_eq!(admitted(&b, &k, t0, 1_000_000), "covered");
        let tables = b.lock();
        let entry = tables
            .get(&(None, None, PLUGIN.to_string()))
            .and_then(|t| t.get(&k.host))
            .expect("tracked");
        assert!(entry.counted.len() <= 3);
    }

    /// Anonymous clients are parties of their own: one that trips a
    /// plugin's breaker for a host trips it for itself only; and at most
    /// `MAX_CLIENTS` are tracked per plugin.
    #[test]
    fn anonymous_clients_have_their_own_breakers_and_are_bounded() {
        let t0 = Instant::now();
        let s = BreakerSettings {
            failures: 1,
            ..settings(Cooldown::Manual)
        };
        let b = Breakers::new();
        let from = |ip: &str| BreakerKey {
            tenant: None,
            client: Some(ip.parse().expect("an address")),
            plugin: PLUGIN.to_string(),
            host: Some("www.youtube.com".to_string()),
        };
        fail(&b, &from("10.0.0.1"), &s, t0, 0, 1);
        assert_eq!(admitted(&b, &from("10.0.0.1"), t0, 2), "covered");
        assert_eq!(
            admitted(&b, &from("10.0.0.2"), t0, 2),
            "run",
            "another client still runs it"
        );
        for i in 0..2_000u32 {
            let ip = std::net::Ipv4Addr::from(0x0b00_0000 + i).to_string();
            fail(&b, &from(&ip), &s, t0, 3 + u64::from(i), 4 + u64::from(i));
        }
        let clients = b.lock().keys().filter(|(_, c, _)| c.is_some()).count();
        assert!(clients <= MAX_CLIENTS, "{clients}");
    }

    #[test]
    fn hosts_are_normalised_and_shown_escaped_and_cut() {
        assert_eq!(
            normalise_host("WWW.YouTube.COM.", Some(443), Some("https")),
            "www.youtube.com"
        );
        assert_eq!(
            normalise_host("example.com", Some(8443), Some("https")),
            "example.com:8443"
        );
        assert_eq!(
            normalise_host("example.com", Some(80), Some("http")),
            "example.com"
        );
        assert_eq!(shown_host(Some("a\nb")), "a\\nb");
        assert_eq!(shown_host(Some(&"x".repeat(400))).len(), MAX_HOST_SHOWN);
        assert_eq!(shown_host(None), "(no request)");
    }

    #[test]
    fn the_request_class_counts_only_the_sites_own_or_the_users() {
        assert_eq!(RequestClass::of(None), RequestClass::Headerless);
        assert!(RequestClass::Headerless.counts(true));
        assert!(!RequestClass::Headerless.counts(false), "same-origin-only");
        assert_eq!(
            RequestClass::of(Some(b"same-origin")),
            RequestClass::Countable
        );
        assert_eq!(RequestClass::of(Some(b"none")), RequestClass::Countable);
        assert_eq!(
            RequestClass::of(Some(b"cross-site")),
            RequestClass::NotCountable
        );
        assert_eq!(
            RequestClass::of(Some(b"same-site")),
            RequestClass::NotCountable
        );
        assert_eq!(RequestClass::of(Some(b"???")), RequestClass::NotCountable);
    }
}
