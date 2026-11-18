// SPDX-License-Identifier: AGPL-3.0-only
//! The plugin's decisions, apart from the WIT: its settings, which
//! responses and paths are its, what it asks the annotator about an item,
//! and what it does with a feed once every item it could decide is
//! decided. Pure, so it is tested natively; `guest` does the I/O around it.

use std::collections::{HashMap, HashSet};

use crate::feed::{Feed, Item, ItemKind};
use crate::store::{self, Action, Decision, Removal, Verdict};
use crate::text;

// ==============================================================================
// Settings
// ==============================================================================

/// What happens to an item judged not worth it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Deleted from the feed.
    Remove,
    /// Kept, its title prefixed with the labels that judged it: a dry run.
    Mark,
}

/// The plugin's declared configuration, as `create` received it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settings {
    pub mode: Mode,
    /// How long a response waits for annotations it does not have yet
    /// (`wait-ms`); what is not ready by then passes through.
    pub deadline_ms: u32,
    /// What the log says of a removal.
    pub log_removals: LogRemovals,
    /// At most this many items not seen before are asked about a minute
    /// (`fresh-asks-per-minute`).
    pub fresh_per_minute: u32,
}

/// A person's browsing: a search page and its continuations are 20 to 45
/// items each, so 256 fresh items a minute is five or six pages of new
/// results a minute. A page looping requests at the user's YouTube is held
/// to that.
pub const DEFAULT_FRESH_PER_MINUTE: u32 = 256;
pub const MAX_FRESH_PER_MINUTE: u32 = 10_000;

/// What one removal's log line carries (`log-removals`). A title and the
/// model's reason say what the user was shown; the log is read by
/// whoever operates witmproxy, so the default names only the video.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogRemovals {
    /// The id, the title, the labels, the surface and the reason.
    Full,
    /// The id, the labels and the surface: no title, no reason.
    Ids,
    /// Nothing.
    Off,
}

pub const DEFAULT_DEADLINE_MS: u32 = 1500;

/// The longest wait the setting accepts. witmproxy gives a plugin ten
/// seconds an event (past that the page is lost, not filtered), and an
/// annotate call may take up to two seconds more than its wait to read
/// what is stored; this leaves room for the rest of the event.
pub const MAX_DEADLINE_MS: u32 = 6000;

impl Default for Settings {
    fn default() -> Self {
        Settings {
            mode: Mode::Remove,
            deadline_ms: DEFAULT_DEADLINE_MS,
            log_removals: LogRemovals::Ids,
            fresh_per_minute: DEFAULT_FRESH_PER_MINUTE,
        }
    }
}

/// One configured value, whatever form the host gave it in (the command
/// line carries strings; the tray carries the declared type).
#[derive(Debug, Clone, PartialEq)]
pub enum Input {
    Text(String),
    Number(f64),
}

impl Settings {
    /// Read the configuration; unknown names are ignored, and a value that
    /// does not parse is an error naming it (the host shows it to the user).
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the wait and the cap are checked to be in range before the casts"
    )]
    pub fn from_inputs(inputs: &[(String, Input)]) -> Result<Settings, String> {
        let mut settings = Settings::default();
        for (name, value) in inputs {
            match (name.as_str(), value) {
                ("mode", Input::Text(mode)) => {
                    settings.mode = match mode.trim() {
                        "remove" => Mode::Remove,
                        "mark" => Mode::Mark,
                        other => {
                            return Err(format!(
                                "mode: `{}` is not `remove` or `mark`",
                                text::for_log(other, 40)
                            ));
                        }
                    }
                }
                ("deadline-ms", value) => {
                    let ms = match value {
                        Input::Number(n) => *n,
                        Input::Text(t) => t.trim().parse::<f64>().map_err(|e| {
                            format!(
                                "deadline-ms: `{}` is not a number ({e})",
                                text::for_log(t, 40)
                            )
                        })?,
                    };
                    if !(0.0..=f64::from(MAX_DEADLINE_MS)).contains(&ms) {
                        return Err(format!(
                            "deadline-ms: {ms} is not between 0 and {MAX_DEADLINE_MS}"
                        ));
                    }
                    settings.deadline_ms = ms as u32;
                }
                ("log-removals", Input::Text(what)) => {
                    settings.log_removals = match what.trim() {
                        "full" => LogRemovals::Full,
                        "ids" => LogRemovals::Ids,
                        "off" => LogRemovals::Off,
                        other => {
                            return Err(format!(
                                "log-removals: `{}` is not `full`, `ids` or `off`",
                                text::for_log(other, 40)
                            ));
                        }
                    }
                }
                ("fresh-asks-per-minute", value) => {
                    let n = match value {
                        Input::Number(n) => *n,
                        Input::Text(t) => t.trim().parse::<f64>().map_err(|e| {
                            format!(
                                "fresh-asks-per-minute: `{}` is not a number ({e})",
                                text::for_log(t, 40)
                            )
                        })?,
                    };
                    if !(0.0..=f64::from(MAX_FRESH_PER_MINUTE)).contains(&n) {
                        return Err(format!(
                            "fresh-asks-per-minute: {n} is not between 0 and {MAX_FRESH_PER_MINUTE}"
                        ));
                    }
                    settings.fresh_per_minute = n as u32;
                }
                ("mode" | "log-removals", Input::Number(_)) => {
                    return Err(format!("{name}: a word, not a number"));
                }
                _ => {}
            }
        }
        Ok(settings)
    }
}

// ==============================================================================
// Which responses
// ==============================================================================

/// The host of the plugin pages witmproxy serves on its own origin
/// (`witm plugin page ezco/ytfilter review`): a name the proxy never
/// carries, so a request for it is one witmproxy built for the operator.
pub const PAGES_HOST: &str = "pages.witm.invalid";

/// The review page's path, on [`PAGES_HOST`].
pub const REVIEW_PATH: &str = "/review";

/// The hosts, as the CEL clause every event scope starts with. One string,
/// so a test can swap it for a loopback stand-in's.
pub const HOSTS_CLAUSE: &str =
    "(request.host() == 'www.youtube.com' || request.host() == 'm.youtube.com')";

/// Who asked, as the CEL clause of the content scope: the same condition
/// as [`requested_by_user`], so a response nobody on YouTube asked for
/// does not even wake the plugin (the guest checks it again: a scope can
/// be widened at the tray).
pub const USER_CLAUSE: &str = "('sec-fetch-site' in request.headers() && \
     ('same-origin' in request.headers()['sec-fetch-site'] || \
      'none' in request.headers()['sec-fetch-site'] || \
      ('sec-fetch-mode' in request.headers() && 'navigate' in request.headers()['sec-fetch-mode'] && \
       'sec-fetch-dest' in request.headers() && 'document' in request.headers()['sec-fetch-dest'])) && \
     !('sec-fetch-dest' in request.headers() && 'iframe' in request.headers()['sec-fetch-dest']) && \
     !('x-youtube-client-name' in request.headers() && '56' in request.headers()['x-youtube-client-name']) && \
     !('referer' in request.headers() && \
       request.headers()['referer'].exists(r, r.matches('^[A-Za-z][A-Za-z0-9+.-]*://[^/]+/embed/'))))";

/// The `x-youtube-client-name` of YouTube's embedded player
/// (`WEB_EMBEDDED_PLAYER`), as `live/embed-probe.mjs` saw it.
const EMBEDDED_CLIENT: &str = "56";

/// Whether the request a response answers was made by the user's own
/// YouTube page or by the user (host review m73, finding 1): a
/// `sec-fetch-site` of `same-origin` (YouTube's own scripts: the
/// continuations) or `none` (typed, a bookmark), or a top-level navigation
/// from another site (a link the user followed: `sec-fetch-mode:
/// navigate`, `sec-fetch-dest: document`). Anything else, a cross-site
/// `fetch`, `<img>`, `<iframe>` or `no-cors` request, could be any page
/// spending the user's annotate budget, and is not asked about.
///
/// Nor is YouTube's embedded player (host review H6-1, seen live in
/// Chromium: `youtube.md`, "The embedded player"): another site's
/// `<iframe src="https://www.youtube.com/embed/…">` runs YouTube's own
/// script, whose `/youtubei/v1/next` is `same-origin` (fetch metadata does
/// not look at the frame's ancestors). It is told by its referer (a path
/// under `/embed/`) or its client name (`56`), either one; and any
/// document requested into a frame (`sec-fetch-dest: iframe`) is not the
/// user's page either.
///
/// No `sec-fetch-site` at all (an old browser, a non-browser client): not
/// asked about either. A client that does not say who is asking gets
/// YouTube as it is; every browser of the last five years sends it.
pub fn requested_by_user(header: impl Fn(&str) -> Option<String>) -> bool {
    let is =
        |name: &str, want: &str| header(name).is_some_and(|v| v.trim().eq_ignore_ascii_case(want));
    let asked = is("sec-fetch-site", "same-origin")
        || is("sec-fetch-site", "none")
        || (header("sec-fetch-site").is_some()
            && is("sec-fetch-mode", "navigate")
            && is("sec-fetch-dest", "document"));
    let embedded = is("sec-fetch-dest", "iframe")
        || is("x-youtube-client-name", EMBEDDED_CLIENT)
        || header("referer").is_some_and(|r| referer_path(&r).starts_with("/embed/"));
    asked && !embedded
}

/// The path of an absolute URL (`https://host/path?query`): everything from
/// the first `/` after `://`; empty when there is none.
fn referer_path(url: &str) -> &str {
    let Some((_, rest)) = url.trim().split_once("://") else {
        return "";
    };
    rest.find('/')
        .and_then(|at| rest.get(at..))
        .unwrap_or_default()
}

/// `inbound-content`'s `when`: the hosts, who asked ([`USER_CLAUSE`]), and
/// the paths and content types that carry feeds (`fixtures/REPORT.md`,
/// "Request matching").
pub fn content_scope() -> String {
    format!(
        "{HOSTS_CLAUSE} && {USER_CLAUSE} && \
         ((content.content_type().startsWith('text/html') && \
           (request.path() == '/' || request.path() == '/results' || request.path() == '/watch' || \
            request.path().startsWith('/@') || request.path().startsWith('/channel/') || \
            request.path().startsWith('/c/') || request.path().startsWith('/user/'))) || \
          (content.content_type().startsWith('application/json') && \
           (request.path() == '/youtubei/v1/browse' || request.path() == '/youtubei/v1/search' || \
            request.path() == '/youtubei/v1/next')))"
    )
}

/// `request`'s `when`: the review page only, on witmproxy's own origin.
/// Nothing on YouTube's: no request of YouTube's wakes the plugin.
pub fn request_scope() -> String {
    format!("request.host() == '{PAGES_HOST}' && request.path() == '{REVIEW_PATH}'")
}

/// `local-storage`'s `allow`: the two prefixes ([`store`]), and `delete`
/// alone under the old `d/` (host review H6-5: `call.method` names the
/// storage function), so the plugin can give back the slots its old rows
/// hold but never read one.
pub fn storage_scope() -> String {
    format!(
        "call.args.key.startsWith('{}') || call.args.key.startsWith('{}') || \
         (call.method == 'delete' && call.args.key.startsWith('d/'))",
        store::DECISION_PREFIX,
        store::STATE_PREFIX
    )
}

/// The annotator's `allow`, which is the scope of the inference grant
/// asked for on the plugin's behalf: its budget, in icanhaz's inference
/// environment. Half a million tokens a day is some hundreds of feed pages
/// under a small model.
pub const ANNOTATOR_BUDGET: &str = "state.day_tokens < 500000";

/// Which surface a path is, for the annotator's context and the review
/// page.
pub fn surface_of(path: &str) -> &'static str {
    match path {
        "/results" | "/youtubei/v1/search" => "search",
        "/watch" | "/youtubei/v1/next" => "watch-next",
        "/" => "home",
        "/youtubei/v1/browse" => "browse",
        _ => "channel",
    }
}

// ==============================================================================
// The event's time
// ==============================================================================

/// witmproxy's event timeout, which the plugin cannot read: its default.
/// The whole event counts, the body's download included (host review m73,
/// finding 2), and past it the page is lost (witmproxy fails closed).
pub const EVENT_MS: u64 = 10_000;
/// Left for the rewrite, the storage writes and the host's own work.
pub const MARGIN_MS: u64 = 1_500;
/// What an annotate call may take over its wait to read what is stored
/// (witmproxy's `STORED_ALLOWANCE`).
pub const STORED_ALLOWANCE_MS: u64 = 2_000;
/// A body still arriving after this long is relayed unparsed.
pub const BUFFER_CUTOFF_MS: u64 = 5_000;
/// A wait shorter than this is not worth a call: the response passes
/// through unasked.
pub const FLOOR_MS: u64 = 100;

/// Whether a body that has taken `elapsed_ms` of the event to buffer (and
/// is not complete) should be relayed as it is, unparsed.
pub fn relay_unparsed(elapsed_ms: u64) -> bool {
    elapsed_ms > BUFFER_CUTOFF_MS
}

/// How long the annotate call may wait, `elapsed_ms` into the event: the
/// setting, or what is left of the event after the margin and the call's
/// own allowance, whichever is less; `None` when what is left is under
/// [`FLOOR_MS`] (do not ask). Never more than the event allows, so the plugin's own time never
/// loses the page.
pub fn annotate_wait(elapsed_ms: u64, deadline_ms: u32) -> Option<u32> {
    let left = EVENT_MS
        .saturating_sub(MARGIN_MS)
        .saturating_sub(STORED_ALLOWANCE_MS)
        .saturating_sub(elapsed_ms);
    // Under the floor nothing is asked, even for a setting of 0 (which
    // waits for nothing but still takes the stored lookup's allowance).
    if left < FLOOR_MS {
        return None;
    }
    u32::try_from(left.min(u64::from(deadline_ms))).ok()
}

// ==============================================================================
// What is asked
// ==============================================================================

/// Titles and channel names sent to the annotator are cut to this many
/// characters, descriptions to [`MAX_DESCRIPTION`]: far above YouTube's own
/// limits (100 and a snippet), so only a hostile payload is cut.
pub const MAX_TITLE: usize = 300;
pub const MAX_DESCRIPTION: usize = 1000;

/// One item as the annotator is asked about it: the WIT's
/// `annotation-item`, minus `parts` (a feed item has no body to send).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ask {
    pub subject: String,
    pub medium: &'static str,
    /// What identifies the content: part of its digest at icanhaz.
    pub metadata: Vec<(&'static str, String)>,
    /// What changes between loads: shown to the model, not digested.
    pub context: Vec<(&'static str, String)>,
}

/// The subject icanhaz canonicalises every YouTube address to, so a video
/// seen on `m.` and on `www.` is one subject.
pub fn subject_of(id: &str) -> String {
    format!("https://www.youtube.com/watch?v={id}")
}

/// What the annotator is asked about `item`. Every string from YouTube is
/// [`text::clean`]ed: the model should see the text, not its control
/// characters.
pub fn ask_for(item: &Item, surface: &str) -> Ask {
    let mut metadata = vec![("title", text::clean(&item.title, MAX_TITLE))];
    if let Some(channel) = &item.channel {
        metadata.push(("channel", text::clean(channel, MAX_TITLE)));
    }
    if let Some(seconds) = item.duration_seconds {
        metadata.push(("duration-seconds", seconds.to_string()));
    }
    if let Some(snippet) = &item.snippet {
        metadata.push(("description", text::clean(snippet, MAX_DESCRIPTION)));
    }
    let mut context = Vec::new();
    if let Some(views) = &item.views {
        context.push(("views", text::clean(views, 64)));
    }
    if let Some(age) = &item.age {
        context.push(("published", text::clean(age, 64)));
    }
    if !item.badges.is_empty() {
        let badges: Vec<String> = item.badges.iter().map(|b| text::clean(b, 32)).collect();
        context.push(("badges", badges.join(", ")));
    }
    context.push(("surface", surface.to_string()));
    Ask {
        subject: subject_of(&item.id),
        medium: match item.kind {
            ItemKind::Video => "video",
            ItemKind::Short => "short",
            ItemKind::Live => "live",
        },
        metadata,
        context,
    }
}

/// The most items one response asks about, and so the most it can act on:
/// one annotate call's worth (the annotate component refuses a call of
/// more, whole). A feed response holds 20 to 45. The cap is applied before
/// any storage or annotate call (fix round, finding 6), so a crafted
/// response costs at most this many reads; items past it pass through.
///
/// Decided against: up to four calls of 64. Each may wait its deadline
/// and then two seconds more for the stored lookup, which four in a row
/// would take past witmproxy's ten seconds an event.
pub const MAX_ASK: usize = 64;

/// The items to ask about: one per video id (an id can occur twice in a
/// feed, a Short in two shelves), in feed order, only ids of the shape
/// YouTube uses (anything else is kept and never asked about), and at most
/// [`MAX_ASK`].
pub fn distinct_items(items: &[Item]) -> Vec<&Item> {
    let mut seen = HashSet::new();
    items
        .iter()
        .filter(|item| store::valid_video_id(&item.id) && seen.insert(item.id.as_str()))
        .take(MAX_ASK)
        .collect()
}

/// The most bytes one annotate call carries, counted as icanhaz counts
/// them (`annotate_core::check_limits`: every subject, medium, field name
/// and value, summed): its `MAX_CALL_BYTES`, which witmproxy's suite checks
/// this equals. A call over it is refused whole.
pub const MAX_CALL_BYTES: usize = 256 * 1024;

/// One ask's bytes, as [`MAX_CALL_BYTES`] counts them.
pub fn ask_bytes(ask: &Ask) -> usize {
    ask.subject.len()
        + ask.medium.len()
        + ask
            .metadata
            .iter()
            .chain(&ask.context)
            .map(|(name, value)| name.len() + value.len())
            .sum::<usize>()
}

/// How many of `asks`, from the first, fit in one call's
/// [`MAX_CALL_BYTES`] (code critique 8: a crafted feed of 64 items at every
/// string's cap is about 600 KiB, and icanhaz refused it whole, which read
/// as "the model's replies could not be used"). The rest pass through
/// unasked, as items past [`MAX_ASK`] do; YouTube's own feeds are about
/// 1 KiB an item.
pub fn asks_that_fit(asks: &[Ask]) -> usize {
    let mut total = 0usize;
    asks.iter()
        .take_while(|ask| {
            total = total.saturating_add(ask_bytes(ask));
            total <= MAX_CALL_BYTES
        })
        .count()
}

// ==============================================================================
// What came back
// ==============================================================================

/// One item's outcome, as the plugin acts on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Annotated: icanhaz's verdict, under the rubric version its
    /// annotation names.
    Decided { rubric: String, decision: Decision },
    /// Not ready within the wait: the item passes through (a pending item
    /// is one the rubric in force has not judged yet).
    Pending,
    /// `denied`, `failed`, `unavailable`: the item passes through; the
    /// status, and the outcome's detail.
    Kept(Kept, Option<String>),
}

/// Why an item was neither decided nor pending: the WIT's
/// `annotation-status` cases other than `annotated` and `pending`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kept {
    /// Inference refused the item's batch: a model, a clause over the
    /// request, a grant the gate no longer lets through.
    Denied,
    /// The reply could not be used (also an `annotated` outcome that
    /// carries no annotation).
    Failed,
    /// The annotator grant is gone.
    Unavailable,
    /// The grant's budget is spent (`budget`, plugin WIT 0.0.10).
    Budget,
    /// No answer could be had from the model: the provider answered an
    /// error or none, or the host lost icanhaz (`unreachable`, 0.0.10).
    Unreachable,
}

impl Kept {
    /// The WIT's name for it, for the log.
    pub fn name(self) -> &'static str {
        match self {
            Kept::Denied => "denied",
            Kept::Failed => "failed",
            Kept::Unavailable => "unavailable",
            Kept::Budget => "budget",
            Kept::Unreachable => "unreachable",
        }
    }
}

/// An outcome and the canonical subject it names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub subject: String,
    pub outcome: Outcome,
}

/// Each answer matched to the item whose subject it names (fix round,
/// finding 7: they were matched by position). The whole batch is refused,
/// with the reason, when the count differs from the items asked, when a
/// subject is not one that was asked, or when one is answered twice:
/// whatever came back is then not about these items.
pub fn match_answers(
    asked: &[&Item],
    answers: Vec<Answer>,
) -> Result<HashMap<String, Outcome>, String> {
    if answers.len() != asked.len() {
        return Err(format!(
            "{} outcomes for {} items",
            answers.len(),
            asked.len()
        ));
    }
    let by_subject: HashMap<String, &str> = asked
        .iter()
        .map(|item| (subject_of(&item.id), item.id.as_str()))
        .collect();
    let mut matched = HashMap::with_capacity(asked.len());
    for answer in answers {
        let Some(id) = by_subject.get(&answer.subject) else {
            return Err(format!(
                "an outcome for `{}`, which was not asked about",
                text::for_log(&answer.subject, 80)
            ));
        };
        if matched.insert((*id).to_string(), answer.outcome).is_some() {
            return Err(format!("two outcomes for {id}"));
        }
    }
    Ok(matched)
}

// ==============================================================================
// What the page is told (mission 7)
// ==============================================================================

/// Why the filter was not in force on a response the user asked for: the
/// reason a notice at the head of its feed gives ([`Feed::insert_notice`],
/// `docs/agent-2026-11-13/youtube.md`, mission 7). Declared in precedence
/// order, which `Ord` follows: when several hold, the least is said.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Off {
    /// The annotate call could not reach icanhaz.
    Unreachable,
    /// No annotator or no local storage was handed out, or the call or an
    /// item was denied or revoked.
    Refused,
    /// An item was `budget` (plugin WIT 0.0.10): the grant's budget is
    /// spent, and nothing was decided. A whole call refused for its budget
    /// still reads as [`Off::Refused`]: the call's error is the gate's
    /// sentence, daemon text the plugin does not parse.
    Budget,
    /// An item was `unreachable` (0.0.10): no answer could be had from the
    /// model (the provider answered an error or none), and nothing was
    /// decided.
    ModelUnreachable,
    /// The model's replies could not be used (`failed`, or a call that
    /// failed, or outcomes that are not about the items asked).
    Unusable,
    /// Every asked item `pending`, on the third response in a row or later
    /// ([`pending_streak`]): answers are coming slower than the wait, or
    /// not at all (a hung provider; host review H6-3). One `pending`
    /// response is a cold page, and says nothing.
    Slow,
    /// Some asked items were decided, and others `denied` or
    /// `unavailable`: the filter was in force for part of the response.
    PartlyRefused,
    /// Some asked items were decided, and others `budget`.
    PartlyBudget,
    /// Some asked items were decided, and others `unreachable`.
    PartlyModelUnreachable,
    /// Some asked items were decided, and others `failed`. An uploader
    /// whose title makes the model skip its line can cause this one, for
    /// as long as icanhaz keeps the item's failure (code critique 1), and
    /// no "off" sentence.
    PartlyUnusable,
    /// Fresh items were left unasked by `fresh-asks-per-minute`.
    AsksCap,
}

impl Off {
    pub const ALL: [Off; 11] = [
        Off::Unreachable,
        Off::Refused,
        Off::Budget,
        Off::ModelUnreachable,
        Off::Unusable,
        Off::Slow,
        Off::PartlyRefused,
        Off::PartlyBudget,
        Off::PartlyModelUnreachable,
        Off::PartlyUnusable,
        Off::AsksCap,
    ];

    /// The notice's sentence. Fixed text, chosen here and nowhere else: no
    /// byte from the daemon, the model or the page is ever part of it.
    pub fn sentence(self) -> &'static str {
        match self {
            Off::Unreachable => "ytfilter is off: icanhaz is not reachable.",
            Off::Refused => "ytfilter is off: its grant at icanhaz was refused or revoked.",
            Off::Budget => "ytfilter is off: its budget at icanhaz is spent.",
            Off::ModelUnreachable => "ytfilter is off: the model cannot be reached.",
            Off::Unusable => "ytfilter is off: the model's replies could not be used.",
            Off::Slow => "ytfilter: videos here have not been checked yet (answers are slow).",
            Off::PartlyRefused => {
                "ytfilter: some videos here were not checked (its grant at icanhaz was refused or revoked)."
            }
            Off::PartlyBudget => {
                "ytfilter: some videos here were not checked (its budget at icanhaz is spent)."
            }
            Off::PartlyModelUnreachable => {
                "ytfilter: some videos here were not checked (the model cannot be reached)."
            }
            Off::PartlyUnusable => {
                "ytfilter: some videos here were not checked (the model's replies could not be used)."
            }
            Off::AsksCap => {
                "ytfilter: some new videos here were not checked (too many this minute)."
            }
        }
    }
}

/// How the annotate call went, as far as the notice is concerned. The
/// guest maps the WIT onto it; nothing in it carries text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Call {
    /// `capability-provider.annotator` handed out none: not granted, or
    /// revoked.
    NoAnnotator,
    /// `capability-provider.local-storage` handed out none: without it the
    /// plugin cannot tell a fresh video from one icanhaz decided, nor keep
    /// the fresh-asks cap, so nothing fresh is asked and the filter is off
    /// for every new video. Said as a refusal: a grant the plugin needs was
    /// refused or revoked.
    NoStorage,
    /// No call was made: every item left to ask was fresh and kept back by
    /// the cap, or the event had no time left to ask in (a body that took
    /// most of the event to arrive: no reason of its own, like `pending`).
    NotMade,
    /// `service-error.unreachable`: icanhaz could not be reached, or did
    /// not answer within the call's deadline.
    Unreachable,
    /// `service-error.capability`: `denied` (a budget, a model, a scope)
    /// or `unavailable` (the grant gone).
    Refused,
    /// `service-error.failed`: the provider answered with an error.
    Failed,
    /// Outcomes came back that are not about the items asked
    /// ([`match_answers`] refused the batch).
    Unmatched,
    /// Outcomes came back, one per item asked.
    Answered,
}

/// The reason to give, if any, for a response whose items were asked
/// about with `call` (the matched `outcomes` are read only when it is
/// [`Call::Answered`]); `capped` when the fresh-asks cap left at least one
/// fresh item unasked in this response; `slow` when this response's
/// [`pending_streak`] [`is_slow`] (read only when every outcome is
/// `pending`).
///
/// `None` when the filter was in force: every item decided, or `pending`
/// (the answer is on its way and the next load has it; a notice on every
/// cold page would be noise). An item `denied` or `unavailable` is
/// [`Off::Refused`] and one `failed` is [`Off::Unusable`] when no asked
/// item was decided: the filter was off for the whole response. Beside a
/// decided item they are [`Off::PartlyRefused`] and
/// [`Off::PartlyUnusable`] (code critique 1, and seen live: five videos
/// removed under "ytfilter is off"): one item's failure says "some".
pub fn off<'a>(
    call: Call,
    outcomes: impl IntoIterator<Item = &'a Outcome>,
    capped: bool,
    slow: bool,
) -> Option<Off> {
    let mut reasons: Vec<Off> = Vec::new();
    match call {
        Call::NoAnnotator | Call::NoStorage | Call::Refused => reasons.push(Off::Refused),
        Call::Unreachable => reasons.push(Off::Unreachable),
        Call::Failed | Call::Unmatched => reasons.push(Off::Unusable),
        Call::NotMade => {}
        Call::Answered => {
            let mut decided = false;
            let mut kept: Vec<Kept> = Vec::new();
            let mut all_pending = true;
            for outcome in outcomes {
                all_pending &= *outcome == Outcome::Pending;
                match outcome {
                    Outcome::Decided { .. } => decided = true,
                    Outcome::Pending => {}
                    Outcome::Kept(why, _) => kept.push(*why),
                }
            }
            // Each kind of kept item, whole or partial: the response's own
            // reason when nothing was decided, "some videos" beside one.
            for why in kept {
                reasons.push(match (why, decided) {
                    (Kept::Denied | Kept::Unavailable, false) => Off::Refused,
                    (Kept::Denied | Kept::Unavailable, true) => Off::PartlyRefused,
                    (Kept::Budget, false) => Off::Budget,
                    (Kept::Budget, true) => Off::PartlyBudget,
                    (Kept::Unreachable, false) => Off::ModelUnreachable,
                    (Kept::Unreachable, true) => Off::PartlyModelUnreachable,
                    (Kept::Failed, false) => Off::Unusable,
                    (Kept::Failed, true) => Off::PartlyUnusable,
                });
            }
            if all_pending && slow {
                reasons.push(Off::Slow);
            }
        }
    }
    if capped {
        reasons.push(Off::AsksCap);
    }
    reasons.into_iter().min()
}

/// From this many responses in a row whose every asked item was
/// `pending`, the page says answers are slow ([`Off::Slow`]).
pub const SLOW_AFTER: u8 = 3;

/// Whether a streak of all-`pending` responses is long enough to say so.
pub fn is_slow(streak: u8) -> bool {
    streak >= SLOW_AFTER
}

/// The count of consecutive responses in which every asked item came back
/// `pending` (kept in one byte at `store::SLOW_KEY`), after this one: one
/// more when every outcome is `pending`, back to 0 when any is not (a
/// decided item, or a refusal or failure, which says so itself). Left as
/// it is when no outcomes came back (no call, or the call failed: that
/// says so itself), and when the wait was 0: with `deadline-ms` at 0 every
/// fresh item is `pending` by the user's choice, not by slowness.
pub fn pending_streak<'a>(
    previous: u8,
    wait_ms: u32,
    call: Call,
    outcomes: impl IntoIterator<Item = &'a Outcome>,
) -> u8 {
    if call != Call::Answered || wait_ms == 0 {
        return previous;
    }
    let mut any = false;
    for outcome in outcomes {
        any = true;
        if *outcome != Outcome::Pending {
            return 0;
        }
    }
    if any {
        previous.saturating_add(1)
    } else {
        previous
    }
}

// ==============================================================================
// The review page's requests
// ==============================================================================

/// Whether a request is one the plugin answers with the review page: a
/// `GET` of [`REVIEW_PATH`] on [`PAGES_HOST`], which witmproxy builds
/// only for its admin API's page route (it never carries that name for a
/// client). The host is checked here as well as in the scope, which can
/// be widened at the tray: the page is never answered on YouTube's
/// origin, whatever the scope admits.
pub fn serves_review(method: &str, authority: &str, path: &str) -> bool {
    method.eq_ignore_ascii_case("GET")
        && authority.eq_ignore_ascii_case(PAGES_HOST)
        && path == REVIEW_PATH
}

// ==============================================================================
// What is done
// ==============================================================================

/// What a pass did to a feed: the items acted on (for the log and the
/// review list), and whether the body changed.
#[derive(Debug, Default)]
pub struct Applied {
    pub removals: Vec<Removal>,
    pub changed: bool,
}

/// Act on every item whose decision is `not-worth-it`: remove it, or in
/// [`Mode::Mark`] prefix its title with its deciding labels. Items with no
/// decision (not asked, pending, failed, denied, unavailable) and any other
/// verdict are kept: the plugin fails open.
pub fn apply(
    feed: &mut Feed,
    decisions: &HashMap<String, Decision>,
    mode: Mode,
    surface: &str,
    now: u64,
) -> Applied {
    let mut applied = Applied::default();
    let mut gone = HashSet::new();
    let mut listed = HashSet::new();
    let targets: Vec<(String, String, Option<String>)> = feed
        .items()
        .iter()
        .filter(|item| {
            decisions
                .get(&item.id)
                .is_some_and(|d| d.verdict == Verdict::NotWorthIt)
        })
        .map(|item| (item.id.clone(), item.title.clone(), item.channel.clone()))
        .collect();
    for (id, title, channel) in targets {
        let Some(decision) = decisions.get(&id) else {
            continue;
        };
        if !listed.insert(id.clone()) {
            continue;
        }
        let labels = decision.deciding_labels();
        let action = match mode {
            Mode::Remove => {
                gone.insert(id.clone());
                Action::Removed
            }
            Mode::Mark => {
                // The prefix is the labels' names, which are the user's
                // rubric's words (not ASCII necessarily) cleaned and capped
                // when stored, and their scores; `mark` JSON-escapes it, so
                // it cannot break out of the title's string.
                let prefix = format!(
                    "[{}] ",
                    labels
                        .iter()
                        .map(|l| format!("{} {}", l.name, l.score))
                        .collect::<Vec<_>>()
                        .join(", ")
                );
                applied.changed |= feed.mark(&id, &prefix);
                Action::Marked
            }
        };
        applied.removals.push(Removal {
            id,
            title: text::clean(&title, store::MAX_TEXT),
            channel: channel.map(|c| text::clean(&c, store::MAX_TEXT)),
            labels: labels.into_iter().cloned().collect(),
            reason: decision.reason.clone(),
            action,
            surface: surface.to_string(),
            at: now,
        });
    }
    if !gone.is_empty() {
        applied.changed |= feed.remove(&gone) > 0;
    }
    applied
}

/// The log line for one removal, as `log-removals` says: every string
/// escaped for a log; `None` when nothing is logged.
pub fn log_line(r: &Removal, what: LogRemovals) -> Option<String> {
    let verb = match r.action {
        Action::Removed => "removed",
        Action::Marked => "marked",
    };
    let labels: Vec<&store::Label> = r.labels.iter().collect();
    let labels = text::for_log(&store::labels_line(&labels), 120);
    match what {
        LogRemovals::Off => None,
        LogRemovals::Ids => Some(format!("{verb} {} ({labels}) on {}", r.id, r.surface)),
        LogRemovals::Full => Some(format!(
            "{verb} {} \"{}\" ({labels}) on {}: {}",
            r.id,
            text::for_log(&r.title, 120),
            r.surface,
            text::for_log(&r.reason, 200)
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Label;

    fn settings(pairs: &[(&str, Input)]) -> Result<Settings, String> {
        let inputs: Vec<(String, Input)> = pairs
            .iter()
            .map(|(n, v)| (n.to_string(), v.clone()))
            .collect();
        Settings::from_inputs(&inputs)
    }

    #[test]
    fn settings_default_and_parse_every_form() {
        assert_eq!(settings(&[]), Ok(Settings::default()));
        let s = settings(&[
            ("mode", Input::Text("mark".into())),
            ("deadline-ms", Input::Text(" 0 ".into())),
        ])
        .expect("valid");
        assert_eq!(
            s,
            Settings {
                mode: Mode::Mark,
                deadline_ms: 0,
                ..Settings::default()
            }
        );
        assert_eq!(
            settings(&[("deadline-ms", Input::Number(2500.0))])
                .expect("valid")
                .deadline_ms,
            2500
        );
        assert_eq!(
            settings(&[("log-removals", Input::Text("full".into()))])
                .expect("valid")
                .log_removals,
            LogRemovals::Full
        );
        for bad in [
            ("log-removals", Input::Text("all".into())),
            ("mode", Input::Text("hide".into())),
            ("deadline-ms", Input::Text("soon".into())),
            ("deadline-ms", Input::Number(-1.0)),
            ("deadline-ms", Input::Number(60000.0)),
            ("deadline-ms", Input::Number(f64::NAN)),
        ] {
            assert!(settings(std::slice::from_ref(&bad)).is_err(), "{bad:?}");
        }
    }

    fn item(id: &str, title: &str) -> Item {
        Item {
            id: id.to_string(),
            title: title.to_string(),
            channel: Some("Chan\u{202e}nel".to_string()),
            duration_seconds: Some(147),
            snippet: Some("A\nsnippet".to_string()),
            kind: ItemKind::Video,
            views: Some("1,964,900 views".to_string()),
            age: Some("8y ago".to_string()),
            badges: vec!["CC".to_string(), "4K".to_string()],
            renderer: "videoRenderer",
        }
    }

    #[test]
    fn an_ask_carries_the_cleaned_text_and_the_context() {
        let ask = ask_for(&item("h6faatE8b9Q", "Bell\u{7} rings"), "search");
        assert_eq!(ask.subject, "https://www.youtube.com/watch?v=h6faatE8b9Q");
        assert_eq!(ask.medium, "video");
        assert_eq!(
            ask.metadata,
            vec![
                ("title", "Bell rings".to_string()),
                ("channel", "Channel".to_string()),
                ("duration-seconds", "147".to_string()),
                ("description", "A snippet".to_string()),
            ]
        );
        assert_eq!(
            ask.context,
            vec![
                ("views", "1,964,900 views".to_string()),
                ("published", "8y ago".to_string()),
                ("badges", "CC, 4K".to_string()),
                ("surface", "search".to_string()),
            ]
        );
    }

    #[test]
    fn only_well_formed_ids_are_asked_about_once_each() {
        let items = vec![
            item("aaaaaaaaaaa", "one"),
            item("not an id", "two"),
            item("aaaaaaaaaaa", "one again"),
            item("bbbbbbbbbbb", "three"),
        ];
        let ids: Vec<&str> = distinct_items(&items)
            .iter()
            .map(|i| i.id.as_str())
            .collect();
        assert_eq!(ids, vec!["aaaaaaaaaaa", "bbbbbbbbbbb"]);
    }

    fn answer(id: &str, outcome: Outcome) -> Answer {
        Answer {
            subject: subject_of(id),
            outcome,
        }
    }

    fn decided(verdict: Verdict) -> Outcome {
        Outcome::Decided {
            rubric: "r1-00".to_string(),
            decision: Decision::new(verdict, vec![], ""),
        }
    }

    #[test]
    fn answers_are_matched_by_subject_or_refused_whole() {
        let items = [
            item("aaaaaaaaaaa", "a"),
            item("bbbbbbbbbbb", "b"),
            item("ccccccccccc", "c"),
        ];
        let asked: Vec<&Item> = items.iter().collect();
        // A reordered pair: each to its own item.
        let matched = match_answers(
            &asked,
            vec![
                answer("bbbbbbbbbbb", decided(Verdict::NotWorthIt)),
                answer("aaaaaaaaaaa", Outcome::Pending),
                answer("ccccccccccc", decided(Verdict::WorthIt)),
            ],
        )
        .expect("matched");
        assert_eq!(matched["aaaaaaaaaaa"], Outcome::Pending);
        assert_eq!(matched["bbbbbbbbbbb"], decided(Verdict::NotWorthIt));

        // One missing in the middle; one extra; a foreign subject; one twice.
        let missing = vec![
            answer("aaaaaaaaaaa", Outcome::Pending),
            answer("ccccccccccc", Outcome::Pending),
        ];
        let mut extra: Vec<Answer> = asked
            .iter()
            .map(|i| answer(&i.id, Outcome::Pending))
            .collect();
        extra.push(answer("ddddddddddd", Outcome::Pending));
        let foreign = vec![
            answer("aaaaaaaaaaa", Outcome::Pending),
            answer("ddddddddddd", decided(Verdict::NotWorthIt)),
            answer("ccccccccccc", Outcome::Pending),
        ];
        let twice = vec![
            answer("aaaaaaaaaaa", Outcome::Pending),
            answer("aaaaaaaaaaa", decided(Verdict::NotWorthIt)),
            answer("ccccccccccc", Outcome::Pending),
        ];
        for (what, answers) in [
            ("missing", missing),
            ("extra", extra),
            ("foreign", foreign),
            ("twice", twice),
        ] {
            assert!(match_answers(&asked, answers).is_err(), "{what}");
        }
    }

    /// Code critique 8: icanhaz refuses a call over 256 KiB whole, which
    /// read as "the model's replies could not be used". A crafted feed of
    /// 64 items at every string's cap is cut to what fits; the rest pass
    /// unasked, as past `MAX_ASK`.
    #[test]
    fn one_call_carries_at_most_its_bytes() {
        let mut big = item("aaaaaaaaaaa", &"\u{1F600}".repeat(400));
        big.channel = Some("\u{1F600}".repeat(400));
        big.snippet = Some("\u{1F600}".repeat(1200));
        big.views = Some("\u{1F600}".repeat(100));
        big.age = Some("\u{1F600}".repeat(100));
        big.badges = vec!["\u{1F600}".repeat(40); 16];
        let asks: Vec<Ask> = (0..MAX_ASK).map(|_| ask_for(&big, "search")).collect();
        let fit = asks_that_fit(&asks);
        assert!(fit < MAX_ASK, "{fit}");
        let bytes: usize = asks.iter().take(fit).map(ask_bytes).sum();
        assert!(bytes <= MAX_CALL_BYTES, "{bytes}");
        let one_more: usize = asks.iter().take(fit + 1).map(ask_bytes).sum();
        assert!(one_more > MAX_CALL_BYTES, "as many as fit");
        // An ordinary feed: all of it.
        let plain: Vec<Ask> = (0..MAX_ASK)
            .map(|_| ask_for(&item("bbbbbbbbbbb", "A calm lecture"), "search"))
            .collect();
        assert_eq!(asks_that_fit(&plain), MAX_ASK);
    }

    #[test]
    fn at_most_one_calls_worth_of_items_is_asked_about() {
        let items: Vec<Item> = (0..300).map(|n| item(&format!("{n:011}"), "t")).collect();
        let wanted = distinct_items(&items);
        assert_eq!(wanted.len(), MAX_ASK);
        assert_eq!(wanted[0].id, format!("{:011}", 0));
    }

    #[test]
    fn the_review_page_is_answered_on_the_proxys_origin_only() {
        assert!(serves_review("GET", PAGES_HOST, REVIEW_PATH));
        assert!(serves_review("get", "Pages.Witm.Invalid", REVIEW_PATH));
        for host in ["www.youtube.com", "m.youtube.com", "127.0.0.1:443", ""] {
            assert!(!serves_review("GET", host, REVIEW_PATH), "{host}");
        }
        for method in ["POST", "HEAD"] {
            assert!(!serves_review(method, PAGES_HOST, REVIEW_PATH), "{method}");
        }
        assert!(!serves_review("GET", PAGES_HOST, "/other"));
        assert!(!serves_review("GET", PAGES_HOST, "/__witm/ytfilter/review"));
        // The request scope names the reserved host alone, no YouTube host.
        assert!(request_scope().contains("'pages.witm.invalid'"));
        assert!(!request_scope().contains("youtube"));
    }

    fn headers(pairs: &[(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        let pairs = pairs.to_vec();
        move |name: &str| {
            pairs
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| v.to_string())
        }
    }

    #[test]
    fn only_what_the_user_or_their_youtube_page_asked_for_is_annotated() {
        for asked in [
            &[
                ("sec-fetch-site", "same-origin"),
                ("sec-fetch-mode", "cors"),
                ("sec-fetch-dest", "empty"),
            ][..],
            &[
                ("sec-fetch-site", "none"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "document"),
            ][..],
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "document"),
            ][..],
        ] {
            assert!(requested_by_user(headers(asked)), "{asked:?}");
        }
        for not in [
            &[][..],
            &[
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "document"),
            ][..],
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "no-cors"),
                ("sec-fetch-dest", "image"),
            ][..],
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "cors"),
                ("sec-fetch-dest", "empty"),
            ][..],
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "iframe"),
            ][..],
            &[
                ("sec-fetch-site", "same-site"),
                ("sec-fetch-mode", "cors"),
                ("sec-fetch-dest", "empty"),
            ][..],
        ] {
            assert!(!requested_by_user(headers(not)), "{not:?}");
        }
        assert!(content_scope().contains(USER_CLAUSE));
    }

    /// Host review H6-1, seen live (`live/embed-probe.mjs`): YouTube's
    /// embedded player, in another site's iframe, calls
    /// `/youtubei/v1/next` as `sec-fetch-site: same-origin` (fetch metadata
    /// does not look at the frame's ancestors), with the embed as its
    /// referer and client 56. Not the user's YouTube page: not asked about.
    #[test]
    fn the_embedded_player_is_not_the_users_page() {
        let embed_next = [
            ("sec-fetch-site", "same-origin"),
            ("sec-fetch-mode", "same-origin"),
            ("sec-fetch-dest", "empty"),
            ("referer", "https://www.youtube.com/embed/dQw4w9WgXcQ"),
            ("x-youtube-client-name", "56"),
        ];
        assert!(
            !requested_by_user(headers(&embed_next)),
            "the embed's /next"
        );
        // Either sign alone is enough: the referer (a page may strip the
        // client name) or the client name (a referrer policy may strip
        // the path).
        assert!(!requested_by_user(headers(&embed_next[..4])), "by referer");
        let mut by_client = embed_next;
        by_client[3] = ("referer", "https://www.youtube.com/");
        assert!(!requested_by_user(headers(&by_client)), "by client name");
        // A document framed anywhere, the user's own YouTube included.
        let framed = [
            ("sec-fetch-site", "same-origin"),
            ("sec-fetch-mode", "navigate"),
            ("sec-fetch-dest", "iframe"),
        ];
        assert!(!requested_by_user(headers(&framed)), "a framed document");
        // The user's own page: a continuation from a search, and a watch
        // page's `/next` (client 1, the desktop web client).
        for page in [
            &[
                ("sec-fetch-site", "same-origin"),
                ("sec-fetch-mode", "same-origin"),
                ("sec-fetch-dest", "empty"),
                (
                    "referer",
                    "https://www.youtube.com/results?search_query=embed",
                ),
                ("x-youtube-client-name", "1"),
            ][..],
            &[
                ("sec-fetch-site", "same-origin"),
                ("sec-fetch-mode", "same-origin"),
                ("sec-fetch-dest", "empty"),
                (
                    "referer",
                    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=/embed/",
                ),
            ][..],
        ] {
            assert!(requested_by_user(headers(page)), "{page:?}");
        }
        assert!(USER_CLAUSE.contains("/embed/") && USER_CLAUSE.contains("'56'"));
        assert!(USER_CLAUSE.contains("'iframe'"));
    }

    #[test]
    fn the_wait_fits_in_what_is_left_of_the_event() {
        // At the start: the setting, up to the most the event allows.
        assert_eq!(annotate_wait(0, 1500), Some(1500));
        assert_eq!(annotate_wait(0, MAX_DEADLINE_MS), Some(MAX_DEADLINE_MS));
        assert_eq!(
            annotate_wait(0, 0),
            Some(0),
            "a wait of 0 is the user's choice"
        );
        // Later: what is left after the margin and the stored allowance.
        assert_eq!(annotate_wait(4_000, 6_000), Some(2_500));
        assert_eq!(annotate_wait(6_400, 1_500), Some(100));
        assert_eq!(annotate_wait(6_401, 1_500), None, "under the floor");
        assert_eq!(
            annotate_wait(6_401, 0),
            None,
            "a 0 wait still costs the allowance"
        );
        assert_eq!(annotate_wait(20_000, 1_500), None);
        // Every answer leaves the margin.
        for elapsed in (0..12_000).step_by(250) {
            if let Some(wait) = annotate_wait(elapsed, MAX_DEADLINE_MS) {
                assert!(elapsed + u64::from(wait) + STORED_ALLOWANCE_MS + MARGIN_MS <= EVENT_MS);
            }
        }
        assert!(u64::from(MAX_DEADLINE_MS) + STORED_ALLOWANCE_MS + MARGIN_MS <= EVENT_MS);
        assert!(!relay_unparsed(BUFFER_CUTOFF_MS));
        assert!(relay_unparsed(BUFFER_CUTOFF_MS + 1));
    }

    #[test]
    fn the_scopes_name_the_hosts_paths_and_prefixes() {
        assert!(content_scope().starts_with(HOSTS_CLAUSE));
        assert!(content_scope().contains("'/youtubei/v1/next'"));
        assert!(request_scope().ends_with("request.path() == '/review'"));
        assert_eq!(
            storage_scope(),
            "call.args.key.startsWith('d2/') || call.args.key.startsWith('s/') || \
             (call.method == 'delete' && call.args.key.startsWith('d/'))"
        );
        assert_eq!(surface_of("/youtubei/v1/next"), "watch-next");
        assert_eq!(surface_of("/@veritasium/videos"), "channel");
    }

    fn feed() -> Feed {
        let body = br#"{"onResponseReceivedEndpoints":[{"appendContinuationItemsAction":{
          "targetId":"watch-next-feed","continuationItems":[
          {"videoWithContextRenderer":{"videoId":"aaaaaaaaaaa",
            "headline":{"runs":[{"text":"SHOCKING \u0007 truth"}]},
            "shortBylineText":{"runs":[{"text":"Bait"}]}}},
          {"videoWithContextRenderer":{"videoId":"bbbbbbbbbbb",
            "headline":{"runs":[{"text":"A calm lecture"}]},
            "shortBylineText":{"runs":[{"text":"Calm"}]}}},
          {"continuationItemRenderer":{"trigger":"CONTINUATION_TRIGGER_ON_ITEM_SHOWN"}}]}}]}"#;
        Feed::parse("application/json", body)
            .expect("parses")
            .expect("a payload")
    }

    fn decisions() -> HashMap<String, Decision> {
        let label = |name: &str, score| Label {
            name: name.to_string(),
            score,
        };
        HashMap::from([
            (
                "aaaaaaaaaaa".to_string(),
                Decision::new(
                    Verdict::NotWorthIt,
                    vec![label("clickbait", 1000), label("nourishing", 0)],
                    "rule: \"shocking\"",
                ),
            ),
            (
                "bbbbbbbbbbb".to_string(),
                Decision::new(Verdict::Undecided, vec![label("nourishing", 300)], ""),
            ),
        ])
    }

    #[test]
    fn not_worth_it_is_removed_and_the_rest_kept() {
        let mut feed = feed();
        let applied = apply(&mut feed, &decisions(), Mode::Remove, "watch-next", 7);
        assert!(applied.changed);
        assert_eq!(applied.removals.len(), 1);
        let r = &applied.removals[0];
        assert_eq!(
            (r.id.as_str(), r.title.as_str(), r.action),
            ("aaaaaaaaaaa", "SHOCKING truth", Action::Removed)
        );
        // The three `log-removals` modes (m73, privacy): the title and the
        // reason only in `full`.
        assert_eq!(
            log_line(r, LogRemovals::Full).as_deref(),
            Some(
                r#"removed aaaaaaaaaaa "SHOCKING truth" (clickbait=1000) on watch-next: rule: \"shocking\""#
            )
        );
        assert_eq!(
            log_line(r, LogRemovals::Ids).as_deref(),
            Some("removed aaaaaaaaaaa (clickbait=1000) on watch-next")
        );
        assert_eq!(log_line(r, LogRemovals::Off), None);
        assert_eq!(Settings::default().log_removals, LogRemovals::Ids);
        let body = feed.encode();
        let again = Feed::parse("application/json", &body)
            .expect("parses")
            .expect("a payload");
        let ids: Vec<&str> = again.items().iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["bbbbbbbbbbb"]);
        assert!(String::from_utf8_lossy(&body).contains("continuationItemRenderer"));
    }

    #[test]
    fn mark_keeps_everything_and_prefixes_the_title() {
        let mut feed = feed();
        let applied = apply(&mut feed, &decisions(), Mode::Mark, "watch-next", 7);
        assert!(applied.changed);
        assert_eq!(applied.removals[0].action, Action::Marked);
        let again = Feed::parse("application/json", &feed.encode())
            .expect("parses")
            .expect("a payload");
        let titles: Vec<&str> = again.items().iter().map(|i| i.title.as_str()).collect();
        assert_eq!(
            titles,
            vec!["[clickbait 1000] SHOCKING \u{7} truth", "A calm lecture"]
        );
    }

    #[test]
    fn the_sentences_are_the_designs_table() {
        let table = [
            (
                Off::Unreachable,
                "ytfilter is off: icanhaz is not reachable.",
            ),
            (
                Off::Refused,
                "ytfilter is off: its grant at icanhaz was refused or revoked.",
            ),
            (
                Off::Budget,
                "ytfilter is off: its budget at icanhaz is spent.",
            ),
            (
                Off::ModelUnreachable,
                "ytfilter is off: the model cannot be reached.",
            ),
            (
                Off::Unusable,
                "ytfilter is off: the model's replies could not be used.",
            ),
            (
                Off::Slow,
                "ytfilter: videos here have not been checked yet (answers are slow).",
            ),
            (
                Off::PartlyRefused,
                "ytfilter: some videos here were not checked (its grant at icanhaz was refused or revoked).",
            ),
            (
                Off::PartlyBudget,
                "ytfilter: some videos here were not checked (its budget at icanhaz is spent).",
            ),
            (
                Off::PartlyModelUnreachable,
                "ytfilter: some videos here were not checked (the model cannot be reached).",
            ),
            (
                Off::PartlyUnusable,
                "ytfilter: some videos here were not checked (the model's replies could not be used).",
            ),
            (
                Off::AsksCap,
                "ytfilter: some new videos here were not checked (too many this minute).",
            ),
        ];
        assert_eq!(table.map(|(off, _)| off), Off::ALL, "in precedence order");
        for (off, sentence) in table {
            assert_eq!(off.sentence(), sentence);
        }
        let mut sorted = Off::ALL;
        sorted.sort();
        assert_eq!(sorted, Off::ALL, "`Ord` is the precedence");
    }

    #[test]
    fn the_reason_from_every_combination_of_outcomes() {
        let pending = Outcome::Pending;
        let decided = decided(Verdict::NotWorthIt);
        let denied = Outcome::Kept(Kept::Denied, Some("out of scope".into()));
        let unavailable = Outcome::Kept(Kept::Unavailable, None);
        let failed = Outcome::Kept(Kept::Failed, None);
        // (the call, the outcomes, capped) -> the reason.
        let cases: Vec<(Call, Vec<&Outcome>, bool, Option<Off>)> = vec![
            // The filter in force: nothing to say, `pending` included.
            (Call::Answered, vec![&decided], false, None),
            (Call::Answered, vec![&decided, &pending], false, None),
            (Call::Answered, vec![&pending, &pending], false, None),
            (Call::Answered, vec![], false, None),
            (Call::NotMade, vec![], false, None),
            // Nothing could be asked.
            (Call::NoAnnotator, vec![], false, Some(Off::Refused)),
            (Call::NoAnnotator, vec![], true, Some(Off::Refused)),
            // No local-storage grant: nothing fresh is ever asked, so the
            // filter is off for every new video, and the page says so.
            (Call::NoStorage, vec![], false, Some(Off::Refused)),
            (Call::NotMade, vec![], true, Some(Off::AsksCap)),
            // The call failed before any item was judged; its outcomes,
            // were there any, are not read.
            (Call::Unreachable, vec![], false, Some(Off::Unreachable)),
            (Call::Unreachable, vec![], true, Some(Off::Unreachable)),
            (
                Call::Unreachable,
                vec![&failed],
                false,
                Some(Off::Unreachable),
            ),
            (Call::Refused, vec![], false, Some(Off::Refused)),
            (Call::Refused, vec![], true, Some(Off::Refused)),
            (Call::Failed, vec![], false, Some(Off::Unusable)),
            (Call::Failed, vec![], true, Some(Off::Unusable)),
            (Call::Unmatched, vec![], false, Some(Off::Unusable)),
            (Call::Unmatched, vec![], true, Some(Off::Unusable)),
            // Per item. With nothing decided the filter is off for the
            // response; beside a decided item only part of it is (code
            // critique 1: one uploader's title must not say "off").
            (
                Call::Answered,
                vec![&decided, &denied],
                false,
                Some(Off::PartlyRefused),
            ),
            (Call::Answered, vec![&denied], false, Some(Off::Refused)),
            (
                Call::Answered,
                vec![&pending, &denied],
                false,
                Some(Off::Refused),
            ),
            (Call::Answered, vec![&failed], false, Some(Off::Unusable)),
            (
                Call::Answered,
                vec![&decided, &unavailable],
                true,
                Some(Off::PartlyRefused),
            ),
            (
                Call::Answered,
                vec![&decided, &failed],
                true,
                Some(Off::PartlyUnusable),
            ),
            (
                Call::Answered,
                vec![&unavailable],
                false,
                Some(Off::Refused),
            ),
            (
                Call::Answered,
                vec![&decided, &failed],
                false,
                Some(Off::PartlyUnusable),
            ),
            (Call::Answered, vec![&pending], true, Some(Off::AsksCap)),
            (Call::Answered, vec![&decided], true, Some(Off::AsksCap)),
            // Precedence: Refused over Off::Unusable over Off::AsksCap.
            (
                Call::Answered,
                vec![&failed, &denied],
                true,
                Some(Off::Refused),
            ),
            (
                Call::Answered,
                vec![&failed, &pending],
                true,
                Some(Off::Unusable),
            ),
            (
                Call::Answered,
                vec![&unavailable, &failed, &decided],
                false,
                Some(Off::PartlyRefused),
            ),
            (
                Call::Answered,
                vec![&failed, &decided, &pending],
                false,
                Some(Off::PartlyUnusable),
            ),
        ];
        for (call, outcomes, capped, want) in cases {
            assert_eq!(
                off(call, outcomes.iter().copied(), capped, false),
                want,
                "{call:?} {outcomes:?} capped={capped}"
            );
        }
        // Plugin WIT 0.0.10: `budget` and `unreachable` items, whole and
        // partial, in the table's precedence.
        let budget = Outcome::Kept(Kept::Budget, None);
        let unreachable = Outcome::Kept(Kept::Unreachable, None);
        for (outcomes, want) in [
            (vec![&budget], Off::Budget),
            (vec![&budget, &pending], Off::Budget),
            (vec![&decided, &budget], Off::PartlyBudget),
            (vec![&unreachable], Off::ModelUnreachable),
            (vec![&decided, &unreachable], Off::PartlyModelUnreachable),
            // Refused over a budget over the model over the replies.
            (vec![&denied, &budget], Off::Refused),
            (vec![&budget, &unreachable, &failed], Off::Budget),
            (vec![&unreachable, &failed], Off::ModelUnreachable),
            (
                vec![&decided, &unreachable, &failed],
                Off::PartlyModelUnreachable,
            ),
            (vec![&decided, &budget, &failed], Off::PartlyBudget),
        ] {
            assert_eq!(
                off(Call::Answered, outcomes.iter().copied(), false, false),
                Some(want),
                "{outcomes:?}"
            );
        }
    }

    /// Host review H6-3, the plugin's half: answers that never come.
    #[test]
    fn three_responses_all_pending_in_a_row_say_answers_are_slow() {
        let pending = Outcome::Pending;
        let decided = decided(Verdict::WorthIt);
        let failed = Outcome::Kept(Kept::Failed, None);
        // The streak: every asked item pending adds one; anything else
        // ends it; a wait of 0 (the user's choice: never wait) and no call
        // leave it as it is.
        let all_pending = [&pending, &pending];
        assert_eq!(pending_streak(0, 1500, Call::Answered, all_pending), 1);
        assert_eq!(pending_streak(2, 1500, Call::Answered, all_pending), 3);
        assert_eq!(pending_streak(255, 1500, Call::Answered, all_pending), 255);
        assert_eq!(
            pending_streak(5, 1500, Call::Answered, [&pending, &decided]),
            0
        );
        assert_eq!(
            pending_streak(5, 1500, Call::Answered, [&failed, &pending]),
            0
        );
        assert_eq!(pending_streak(2, 0, Call::Answered, all_pending), 2);
        assert_eq!(pending_streak(2, 1500, Call::Answered, []), 2);
        assert_eq!(pending_streak(2, 1500, Call::Unreachable, []), 2);
        assert_eq!(pending_streak(2, 1500, Call::NotMade, []), 2);
        // From the third on, the sixth sentence; it yields to the "off"
        // ones and comes before the cap's.
        assert!(!is_slow(2) && is_slow(3) && is_slow(200));
        assert_eq!(
            off(Call::Answered, all_pending, false, true),
            Some(Off::Slow)
        );
        assert_eq!(
            off(Call::Answered, all_pending, true, true),
            Some(Off::Slow)
        );
        assert_eq!(
            off(Call::Answered, all_pending, true, false),
            Some(Off::AsksCap)
        );
        assert_eq!(off(Call::Answered, all_pending, false, false), None);
        assert_eq!(
            off(Call::Unreachable, [], false, true),
            Some(Off::Unreachable)
        );
    }

    #[test]
    fn nothing_decided_leaves_the_bytes_alone() {
        let original = feed().encode();
        let mut feed = feed();
        let applied = apply(&mut feed, &HashMap::new(), Mode::Remove, "search", 7);
        assert!(!applied.changed && applied.removals.is_empty());
        assert_eq!(feed.encode(), original);
    }
}
