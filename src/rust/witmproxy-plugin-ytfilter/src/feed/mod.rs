// SPDX-License-Identifier: AGPL-3.0-only
//! YouTube's feed data: find it in a response, list its items, drop some,
//! and write the response back in the form it came in.
//!
//! Pure and synchronous: no I/O, no clock, no threads, nothing wasm- or
//! WIT-specific, so it runs natively under `cargo test` against the
//! captured fixtures and unchanged inside the plugin.
//!
//! The steps, in the order [`Feed::parse`] takes them:
//!
//! 1. **Locate** the payload: a JSON body is the payload; in an HTML page it
//!    is the `ytInitialData` assignment, desktop's JSON object literal or
//!    mobile's `\x`-escaped string ([`js_string`]). Exactly one value is
//!    read from the assignment, never "up to `</script>`".
//! 2. **Parse** it into a tree that keeps every value's source span
//!    ([`json`]), so whatever is not edited goes back byte for byte.
//! 3. **Walk** the tree generically for feed lists (any array whose
//!    elements are keyed by a known item renderer), not by per-surface
//!    paths: paths have moved under noshorts before; names move less.
//! 4. **Extract** each item's fields ([`extract`], one function per
//!    renderer type).
//!
//! [`Feed::remove`] and [`Feed::mark`] then edit the tree, and
//! [`Feed::encode`] writes it back.

mod extract;
mod js_string;
mod json;

use std::collections::HashSet;
use std::fmt;
use std::hash::BuildHasher;
use std::ops::Range;

use crate::filter::Off;
use extract::{ITEM_RENDERERS, SHELF_RENDERERS, SKIPPED_RENDERERS, V};
use json::{Kind, Node, ParseError, ParseErrorKind};

/// Bodies larger than this are not parsed ([`Feed::parse`] returns
/// `Ok(None)`). The largest capture was a 2.3 MB page with a 0.9 MB
/// payload; the cap bounds the memory and time one response can cost.
pub const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;

/// Past this many items and shelves together a response is not treated
/// as a feed, and passes through untouched: YouTube's largest page holds
/// 45 items and 3 shelves, and each costs a path (an item two, and its
/// strings), which a crafted body could multiply.
pub const MAX_ITEMS: usize = 2000;

/// Every string extracted from an item (title, channel, snippet, views,
/// age, each badge) is cut to this many bytes, on a character boundary.
/// YouTube's titles are at most 100 characters; a page's channel name is
/// copied into every item of its grid.
pub const MAX_TEXT_BYTES: usize = 1024;

// ==============================================================================
// The public surface
// ==============================================================================

/// One feed item as the plugin needs it.
///
/// The first fields are what the item *is* (they are the same on every
/// load and are what a judgement is about); `views`, `age` and `badges`
/// change between loads and are context.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Item {
    /// The video id (`dQw4w9WgXcQ`): `https://www.youtube.com/watch?v=<id>`.
    pub id: String,
    /// The title as displayed (runs joined), after any [`Feed::mark`].
    pub title: String,
    /// The channel's display name. On a channel's own grid the items carry
    /// none; it is then taken from the page (`channelMetadataRenderer`),
    /// so a grid's *continuation*, which has no page around it, has
    /// `None`.
    pub channel: Option<String>,
    /// Parsed from the duration text (`1:05:56`). `None` for live streams,
    /// for Shorts in shelves (`shortsLockupViewModel` carries no duration)
    /// and when absent. A Short posing as an ordinary video renderer does
    /// carry its length (`0:31`), and keeps it.
    pub duration_seconds: Option<u32>,
    /// The description snippet. Only desktop search carries one.
    pub snippet: Option<String>,
    pub kind: ItemKind,
    /// The view count as displayed: `1,964,900 views`, `1.9M views`,
    /// `195K`, or `13K watching` when live. Not normalised.
    pub views: Option<String>,
    /// How long ago it was published, as displayed: `8y ago` (desktop),
    /// `8 years ago` (mobile).
    pub age: Option<String>,
    /// Badges as displayed: `New`, `4K`, `CC`, `LIVE`, `Fundraiser`.
    pub badges: Vec<String>,
    /// The renderer type the item came from (`videoRenderer`,
    /// `lockupViewModel`, …), for logs and for telling surfaces apart.
    pub renderer: &'static str,
}

/// What kind of video an item is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ItemKind {
    Video,
    /// A Short: a `shortsLockupViewModel`, or any renderer whose link is a
    /// `reelWatchEndpoint` or a `/shorts/` URL, or whose time overlay is
    /// styled `SHORTS`. Shorts also pose as ordinary video renderers.
    Short,
    /// A live stream (a `LIVE` badge or time overlay).
    Live,
}

/// Why a response that should have held a feed could not be read. The
/// plugin's answer to all of them is the same: pass the original bytes
/// through (YouTube changed something, or the body is hostile).
///
/// `offset` is a byte offset for debugging: into the body for JSON and
/// desktop pages, into the decoded payload for a mobile page's JSON.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum FeedError {
    /// Not valid JSON, or not a well-formed JavaScript string literal.
    Syntax { offset: usize },
    /// Nested deeper than the parser allows (256 levels; YouTube nests
    /// about 50).
    TooDeep { offset: usize },
    /// The payload is not UTF-8.
    InvalidUtf8 { offset: usize },
}

impl fmt::Display for FeedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FeedError::Syntax { offset } => write!(f, "feed payload is malformed at byte {offset}"),
            FeedError::TooDeep { offset } => {
                write!(f, "feed payload nests too deeply at byte {offset}")
            }
            FeedError::InvalidUtf8 { offset } => {
                write!(f, "feed payload is not UTF-8 at byte {offset}")
            }
        }
    }
}

impl std::error::Error for FeedError {}

/// A parsed feed payload and how to put it back.
///
/// ```
/// use std::collections::HashSet;
/// use witmproxy_plugin_ytfilter::feed::{Feed, ItemKind};
///
/// // A `/youtubei/v1/next` continuation: two related videos, then the
/// // continuation the page uses to ask for more.
/// let body = br#"{"onResponseReceivedEndpoints":[{"appendContinuationItemsAction":{
///   "targetId":"watch-next-feed","continuationItems":[
///   {"videoWithContextRenderer":{"videoId":"dQw4w9WgXcQ",
///     "headline":{"runs":[{"text":"Never Gonna Give You Up"}]},
///     "shortBylineText":{"runs":[{"text":"Rick Astley"}]},
///     "lengthText":{"runs":[{"text":"3:33"}]}}},
///   {"videoWithContextRenderer":{"videoId":"9bZkp7q19f0",
///     "headline":{"runs":[{"text":"PSY - GANGNAM STYLE"}]},
///     "shortBylineText":{"runs":[{"text":"officialpsy"}]}}},
///   {"continuationItemRenderer":{"trigger":"CONTINUATION_TRIGGER_ON_ITEM_SHOWN"}}]}}]}"#;
///
/// let mut feed = Feed::parse("application/json; charset=UTF-8", body)?
///     .expect("a JSON body is a payload");
/// let first = &feed.items()[0];
/// assert_eq!(first.title, "Never Gonna Give You Up");
/// assert_eq!(first.channel.as_deref(), Some("Rick Astley"));
/// assert_eq!(first.duration_seconds, Some(213));
/// assert_eq!(first.kind, ItemKind::Video);
///
/// let not_worth_it = HashSet::from(["9bZkp7q19f0".to_owned()]);
/// assert_eq!(feed.remove(&not_worth_it), 1);
/// let body = feed.encode();
///
/// let again = Feed::parse("application/json", &body)?.expect("still a payload");
/// assert_eq!(again.items().len(), 1);
/// # Ok::<(), witmproxy_plugin_ytfilter::feed::FeedError>(())
/// ```
#[derive(Clone)]
pub struct Feed {
    source: Source,
    /// The payload's JSON text; every span in `root` indexes into it.
    json: String,
    root: Node,
    items: Vec<Item>,
    /// Where each of `items` is, in the same order.
    places: Vec<Place>,
    /// Each Shorts shelf an item sits in.
    shelves: Vec<Shelf>,
    /// The notice to write at the head of a list ([`Feed::insert_notice`]):
    /// the list's path and the entry's JSON text.
    notice: Option<(Vec<u32>, String)>,
    /// Where a notice would go, and in which shape, found at parse
    /// ([`notice_list`]).
    notice_list: Option<(Vec<u32>, NoticeShape)>,
    changed: bool,
}

#[derive(Clone)]
enum Source {
    /// A JSON body: the body is `json`.
    Json,
    /// An HTML page: `span` is where in `original` the payload's text is
    /// (the object literal, or the inside of the string literal).
    Html {
        original: Vec<u8>,
        span: Range<usize>,
        form: Form,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Form {
    /// Desktop: `var ytInitialData = {…};`
    Object,
    /// Mobile: `var ytInitialData = '\x7b…\x7d';`
    JsString,
}

/// A Shorts shelf: the array element that holds it, and the arrays inside
/// it that its items sit in (the parent of every item element the walk
/// found in it, extracted or not).
#[derive(Clone)]
struct Shelf {
    element: Vec<u32>,
    lists: HashSet<Vec<u32>>,
}

/// Paths are child indices from the root: array positions and object
/// member positions. Edits only ever mark nodes, so paths stay valid.
#[derive(Clone)]
struct Place {
    /// The element of the feed list that holds the item (for a grid item,
    /// the `richItemRenderer` wrapper): what [`Feed::remove`] drops.
    element: Vec<u32>,
    /// The renderer object itself: where [`Feed::mark`] looks for titles.
    renderer: Vec<u32>,
    /// The Shorts shelf (an index into `Feed::shelves`) it sits in.
    shelf: Option<usize>,
}

impl fmt::Debug for Feed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let form = match &self.source {
            Source::Json => "json",
            Source::Html {
                form: Form::Object, ..
            } => "html object literal",
            Source::Html {
                form: Form::JsString,
                ..
            } => "html string literal",
        };
        f.debug_struct("Feed")
            .field("form", &form)
            .field("payload_bytes", &self.json.len())
            .field("items", &self.items.len())
            .field("changed", &self.changed)
            .finish_non_exhaustive()
    }
}

impl Feed {
    /// Find and read the feed payload in a response.
    ///
    /// `Ok(None)` when this is not a response the plugin rewrites: a
    /// content type other than JSON or HTML (or a charset other than
    /// UTF-8), an HTML page without `ytInitialData`, a body over
    /// [`MAX_BODY_BYTES`], or a payload listing more than [`MAX_ITEMS`]
    /// items. Every string of an item is cut to [`MAX_TEXT_BYTES`]. A payload with no feed items in it (a player
    /// response, the logged-out home page) is `Ok(Some)` with no items.
    ///
    /// `ytInitialPlayerResponse` and everything else in a page is never
    /// parsed and never touched.
    pub fn parse(content_type: &str, body: &[u8]) -> Result<Option<Feed>, FeedError> {
        if body.len() > MAX_BODY_BYTES {
            return Ok(None);
        }
        match media_type(content_type) {
            None => Ok(None),
            Some(Media::Json) => {
                let text = std::str::from_utf8(body).map_err(|e| FeedError::InvalidUtf8 {
                    offset: e.valid_up_to(),
                })?;
                let root = json::parse_document(text).map_err(FeedError::from)?;
                Ok(Feed::build(Source::Json, text.to_owned(), root))
            }
            Some(Media::Html) => {
                let Some((form, start)) = locate(body) else {
                    return Ok(None);
                };
                let rest = body.get(start..).unwrap_or_default();
                match form {
                    Form::Object => {
                        // The payload ends wherever its JSON value does, so
                        // read as far as the bytes are UTF-8 and let the
                        // parser find the end; a non-UTF-8 byte inside the
                        // payload shows up as the parser running out.
                        let (text, utf8_error) = match std::str::from_utf8(rest) {
                            Ok(text) => (text, None),
                            Err(e) => (
                                std::str::from_utf8(
                                    rest.get(..e.valid_up_to()).unwrap_or_default(),
                                )
                                .unwrap_or_default(),
                                Some(start + e.valid_up_to()),
                            ),
                        };
                        let (root, end) =
                            json::parse_value(text, 0).map_err(|e| match utf8_error {
                                Some(offset) if e.offset == text.len() => {
                                    FeedError::InvalidUtf8 { offset }
                                }
                                _ => FeedError::from(e).shifted(start),
                            })?;
                        let json = text.get(..end).unwrap_or_default().to_owned();
                        let source = Source::Html {
                            original: body.to_vec(),
                            span: start..start + end,
                            form,
                        };
                        Ok(Feed::build(source, json, root))
                    }
                    Form::JsString => {
                        let end = js_string::find_end(rest, 0)
                            .ok_or(FeedError::Syntax { offset: start })?;
                        let literal = std::str::from_utf8(rest.get(..end).unwrap_or_default())
                            .map_err(|e| FeedError::InvalidUtf8 {
                                offset: start + e.valid_up_to(),
                            })?;
                        let json = js_string::decode(literal)
                            .map_err(|at| FeedError::Syntax { offset: start + at })?;
                        let root = json::parse_document(&json).map_err(FeedError::from)?;
                        let source = Source::Html {
                            original: body.to_vec(),
                            span: start..start + end,
                            form,
                        };
                        Ok(Feed::build(source, json, root))
                    }
                }
            }
        }
    }

    /// The feed items, in document order. An id can occur more than once
    /// (the same Short in two shelves); each occurrence is an item.
    pub fn items(&self) -> &[Item] {
        &self.items
    }

    /// Remove every occurrence of these ids, and return how many items
    /// went.
    ///
    /// Each item's element is deleted from its array (a grid item's
    /// `richItemRenderer` wrapper with it): no placeholder is left, which
    /// is what the page handles (REPORT.md, "Removing items"). A Shorts
    /// shelf whose item array is left with no elements goes too (not
    /// counted); one still holding anything (a playlist or a post the walk
    /// does not extract) stays. Sections (`itemSectionRenderer`) and the
    /// trailing `continuationItemRenderer` always stay, even when a section
    /// is left empty: the page asks for its next continuation sooner, which
    /// is fine.
    pub fn remove<S: BuildHasher>(&mut self, ids: &HashSet<String, S>) -> usize {
        let mut removed = 0;
        let mut shelves_hit = Vec::new();
        let mut keep = Vec::with_capacity(self.items.len());
        for (item, place) in self.items.iter().zip(&self.places) {
            let gone = ids.contains(&item.id);
            keep.push(!gone);
            if gone && let Some(element) = json::touch(&mut self.root, &place.element) {
                element.removed = true;
                removed += 1;
                shelves_hit.extend(place.shelf);
            }
        }

        // A shelf goes when the arrays its items sit in have no element
        // left: not when no *extracted* item is left (review finding A8),
        // since the walk skips what it does not judge, and a shelf of one
        // Short and three playlists must keep the playlists.
        shelves_hit.sort_unstable();
        shelves_hit.dedup();
        for shelf in shelves_hit {
            let Some(Shelf { element, lists }) = self.shelves.get(shelf) else {
                continue;
            };
            let empty = lists.iter().all(|list| {
                json::at(&self.root, list).is_some_and(|node| match &node.kind {
                    Kind::Array(elements) => elements.iter().all(|e| e.removed),
                    _ => false,
                })
            });
            if empty && let Some(node) = json::touch(&mut self.root, element) {
                node.removed = true;
            }
        }

        let mut keep_iter = keep.iter();
        self.items.retain(|_| *keep_iter.next().unwrap_or(&true));
        let mut keep_iter = keep.iter();
        self.places.retain(|_| *keep_iter.next().unwrap_or(&true));
        self.changed |= removed > 0;
        removed
    }

    /// Dry run: keep every item with this id, but put `prefix` in front of
    /// its title everywhere the renderer shows it (the title text and the
    /// accessibility labels that begin with it). Returns whether the id
    /// was found. Marking twice prefixes twice.
    pub fn mark(&mut self, id: &str, prefix: &str) -> bool {
        let mut found = false;
        let mut targets: Vec<Vec<u32>> = Vec::new();
        for (item, place) in self.items.iter_mut().zip(&self.places) {
            if item.id != id {
                continue;
            }
            found = true;
            let Some(renderer) = json::at(&self.root, &place.renderer) else {
                continue;
            };
            let r = V::new(&self.json, renderer);
            let title = extract::title_of(item.renderer, r);
            let Some(head) = title.text_head().node() else {
                continue;
            };
            // Labels are matched against the title as YouTube wrote it,
            // so a second mark finds the same places as the first.
            let source_title = title.text().unwrap_or_default();
            let mut relative = Vec::new();
            title_places(
                &self.json,
                renderer,
                head,
                &source_title,
                false,
                &mut relative,
                &mut |rel| {
                    let mut path = place.renderer.clone();
                    path.extend_from_slice(rel);
                    targets.push(path);
                },
            );
            item.title = format!("{prefix}{}", item.title);
            // Capped as parsing caps it, so the marked feed reads back as
            // the items kept here (code critique 8).
            cap_text(&mut item.title);
        }
        if prefix.is_empty() {
            return found;
        }
        let mut escaped = String::new();
        json::escape_into(prefix, &mut escaped);
        for path in &targets {
            if let Some(node) = json::touch(&mut self.root, path)
                && let Kind::String {
                    prefix: existing, ..
                } = &mut node.kind
            {
                let combined = format!("{escaped}{}", existing.as_deref().unwrap_or_default());
                *existing = Some(combined.into_boxed_str());
                self.changed = true;
            }
        }
        found
    }

    /// Put a notice at the head of the list that holds the feed's items:
    ///
    /// ```json
    /// {"messageRenderer":{"text":{"simpleText":"<sentence>"}}}
    /// ```
    ///
    /// at index 0, which YouTube's own client draws as one plain line of
    /// text on every surface tried live
    /// (`docs/agent-2026-11-13/live/notice-probe.md`), and skips without
    /// complaint should it ever stop knowing the renderer. Returns whether
    /// it was put in; [`Feed::encode`] writes it (escaped as the payload's
    /// form needs: JSON, then `\xHH` for mobile's string).
    ///
    /// The list is the array of the first item outside a Shorts shelf (in
    /// the feed as parsed, so removals do not move it), when that array is
    /// one the probe saw draw the entry: `itemSectionRenderer.contents`
    /// (search pages, their continuations, the watch page's related
    /// videos) or `appendContinuationItemsAction.continuationItems` (the
    /// watch page's flat `/next` continuation). In a rich grid
    /// (`richGridRenderer.contents`, a channel's Videos tab and the home
    /// feed, and a grid's continuation of `richItemRenderer` cells) the
    /// entry is instead a full-width row, the only shape that drew there on
    /// desktop and mobile (host review H6-2):
    ///
    /// ```json
    /// {"richSectionRenderer":{"content":{"backgroundPromoRenderer":
    ///   {"title":{"runs":[{"text":"<sentence>"}]}}}}}
    /// ```
    ///
    /// Any other shape gets no notice, and no error.
    ///
    /// Also none when the list already holds this exact entry (the plugin
    /// run again on its own output), or when one was put in already.
    ///
    /// It takes the reason, not text (code critique 7): the sentence is
    /// [`Off::sentence`]'s, chosen by a `match` on a fixed enum, so no
    /// string from the response, the daemon or a model can become a notice.
    /// A string does not compile:
    ///
    /// ```compile_fail
    /// # use witmproxy_plugin_ytfilter::feed::Feed;
    /// # fn with(feed: &mut Feed, title_from_the_page: &'static str) {
    /// // `expected Off, found &str`: only a reason is a notice.
    /// feed.insert_notice(title_from_the_page);
    /// # }
    /// ```
    pub fn insert_notice(&mut self, off: Off) -> bool {
        let sentence = off.sentence();
        if self.notice.is_some() {
            return false;
        }
        let Some((list, shape)) = self.notice_list.clone() else {
            return false;
        };
        let mut text = String::new();
        json::escape_into(sentence, &mut text);
        let entry = match shape {
            NoticeShape::Message => {
                format!(r#"{{"messageRenderer":{{"text":{{"simpleText":"{text}"}}}}}}"#)
            }
            NoticeShape::GridRow => format!(
                r#"{{"richSectionRenderer":{{"content":{{"backgroundPromoRenderer":{{"title":{{"runs":[{{"text":"{text}"}}]}}}}}}}}}}"#
            ),
        };
        let already = json::at(&self.root, &list).is_some_and(|node| match &node.kind {
            Kind::Array(elements) => elements
                .iter()
                .any(|e| !e.removed && e.source(&self.json) == entry),
            _ => true,
        });
        if already || json::touch(&mut self.root, &list).is_none() {
            return false;
        }
        self.notice = Some((list, entry));
        self.changed = true;
        true
    }

    /// [`Feed::encode`], then read back: `None` when the bytes do not parse
    /// as a feed under `content_type`, or list other items than this feed
    /// does now. A removal, a mark and a notice all go through it; `None`
    /// means "send the original bytes": any doubt fails open.
    pub fn encode_checked(self, content_type: &str) -> Option<Vec<u8>> {
        let items = self.items.clone();
        let out = self.encode();
        match Feed::parse(content_type, &out) {
            Ok(Some(again)) if again.items == items => Some(out),
            _ => None,
        }
    }

    /// The body to send: the original bytes, untouched, when nothing was
    /// removed or marked; otherwise the payload written back in its
    /// original form (a JSON body, a desktop object literal with `<>&`
    /// escaped as `\u003c` `\u003e` `\u0026`, or a mobile `\x` string),
    /// with everything outside the payload byte for byte as it came.
    pub fn encode(self) -> Vec<u8> {
        if !self.changed {
            return match self.source {
                Source::Json => self.json.into_bytes(),
                Source::Html { original, .. } => original,
            };
        }
        let mut payload = String::with_capacity(self.json.len());
        payload.push_str(self.json.get(..self.root.start()).unwrap_or_default());
        let insert = self
            .notice
            .as_ref()
            .map(|(path, entry)| (path.as_slice(), entry.as_str()));
        self.root.emit_inserting(&self.json, &mut payload, insert);
        payload.push_str(self.json.get(self.root.end()..).unwrap_or_default());
        match self.source {
            Source::Json => payload.into_bytes(),
            Source::Html {
                original,
                span,
                form,
            } => {
                let before = original.get(..span.start).unwrap_or_default();
                let after = original.get(span.end..).unwrap_or_default();
                let mut out = Vec::with_capacity(original.len());
                out.extend_from_slice(before);
                match form {
                    Form::Object => out.extend_from_slice(payload.as_bytes()),
                    Form::JsString => {
                        let mut literal = String::with_capacity(payload.len() * 3 / 2);
                        js_string::encode(&payload, &mut literal);
                        out.extend_from_slice(literal.as_bytes());
                    }
                }
                out.extend_from_slice(after);
                out
            }
        }
    }

    /// `None` when the payload lists more than [`MAX_ITEMS`] items (counted
    /// as the walk finds them, extracted or not): not a feed this plugin
    /// reads.
    fn build(source: Source, json: String, root: Node) -> Option<Feed> {
        let mut walker = Walker {
            text: &json,
            path: Vec::new(),
            found: Vec::new(),
            shelves: Vec::new(),
            overflow: false,
        };
        walker.walk(&root, None);
        if walker.overflow {
            return None;
        }
        let Walker { found, shelves, .. } = walker;

        // Each shelf's item arrays, from every item found in it (extracted
        // or not, so a shelf's playlists keep it alive).
        let mut shelves: Vec<Shelf> = shelves
            .into_iter()
            .map(|element| Shelf {
                element,
                lists: HashSet::new(),
            })
            .collect();
        for (_, place) in &found {
            // A set: a shelf of a hundred thousand one-item arrays costs a
            // hash each, not a comparison with every array before it
            // (finding 4).
            if let Some(shelf) = place.shelf.and_then(|s| shelves.get_mut(s))
                && let Some((_, list)) = place.element.split_last()
            {
                shelf.lists.insert(list.to_vec());
            }
        }

        // On a channel's own grid the items name no channel: the page does.
        let page_channel = V::new(&json, &root)
            .get("metadata")
            .get("channelMetadataRenderer")
            .get("title")
            .string()
            .filter(|c| !c.is_empty())
            .map(|mut c| {
                cap_text(&mut c);
                c
            });

        let mut items = Vec::new();
        let mut places = Vec::new();
        for (renderer, place) in found {
            let Some(node) = json::at(&root, &place.renderer) else {
                continue;
            };
            let Some(mut item) = extract::item(renderer, V::new(&json, node)) else {
                continue;
            };
            cap_item(&mut item);
            // Capped above, so a copy per item is at most MAX_TEXT_BYTES.
            if item.channel.is_none() {
                item.channel.clone_from(&page_channel);
            }
            items.push(item);
            places.push(place);
        }
        let notice_list = places
            .iter()
            .filter(|place| place.shelf.is_none())
            .find_map(|place| {
                let (_, list) = place.element.split_last()?;
                // An item directly in its list, or a grid cell
                // (`richItemRenderer.content.<renderer>`).
                let wrapped = match place.renderer.len().checked_sub(place.element.len()) {
                    Some(1) => false,
                    Some(3) => true,
                    _ => return None,
                };
                let shape = notice_list(&root, &json, list, wrapped)?;
                Some((list.to_vec(), shape))
            });
        Some(Feed {
            source,
            json,
            root,
            items,
            places,
            shelves,
            notice: None,
            notice_list,
            changed: false,
        })
    }
}

/// The entry the array at `list` takes, if a notice may head it: the
/// value of `contents` in an `itemSectionRenderer` or `richGridRenderer`,
/// or of `continuationItems` in an `appendContinuationItemsAction` (the
/// lists `notice-probe.md` saw draw one; [`Feed::insert_notice`]).
/// `wrapped`: the list's items are grid cells.
fn notice_list(root: &Node, text: &str, list: &[u32], wrapped: bool) -> Option<NoticeShape> {
    // The key under which the value at `path` sits, and its object's path.
    let key_of = |path: &[u32]| -> Option<(Node, Vec<u32>)> {
        let (&member, object) = path.split_last()?;
        match &json::at(root, object)?.kind {
            Kind::Object(members) => {
                Some((members.get(member as usize)?.key.clone(), object.to_vec()))
            }
            _ => None,
        }
    };
    let (key, object) = key_of(list)?;
    let (parent, _) = key_of(&object)?;
    let continuation = key.str_eq(text, "continuationItems")
        && parent.str_eq(text, "appendContinuationItemsAction");
    if wrapped {
        // A rich grid (a channel's Videos tab, the home feed) or its
        // continuation: its elements are all wrapped, and only a wrapped
        // row drew there (`richSectionRenderer`; a `messageRenderer` in it
        // drew on desktop only, a `backgroundPromoRenderer` on both).
        let grid = key.str_eq(text, "contents") && parent.str_eq(text, "richGridRenderer");
        (grid || continuation).then_some(NoticeShape::GridRow)
    } else {
        let section = key.str_eq(text, "contents") && parent.str_eq(text, "itemSectionRenderer");
        (section || continuation).then_some(NoticeShape::Message)
    }
}

/// The entry a list takes (`live/notice-probe.md`, the shapes that drew).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum NoticeShape {
    /// `{"messageRenderer":{"text":{"simpleText":…}}}`, beside the items.
    Message,
    /// `{"richSectionRenderer":{"content":{"backgroundPromoRenderer":
    /// {"title":{"runs":[{"text":…}]}}}}}`, a full-width row of a grid.
    GridRow,
}

/// Cut `s` to [`MAX_TEXT_BYTES`], on a character boundary.
fn cap_text(s: &mut String) {
    if s.len() > MAX_TEXT_BYTES {
        let mut end = MAX_TEXT_BYTES;
        while !s.is_char_boundary(end) {
            end -= 1;
        }
        s.truncate(end);
    }
}

/// Every string of an item capped; at most 16 badges.
fn cap_item(item: &mut Item) {
    cap_text(&mut item.title);
    for s in [
        &mut item.channel,
        &mut item.snippet,
        &mut item.views,
        &mut item.age,
    ]
    .into_iter()
    .flatten()
    {
        cap_text(s);
    }
    item.badges.truncate(16);
    item.badges.iter_mut().for_each(cap_text);
}

impl From<ParseError> for FeedError {
    fn from(e: ParseError) -> Self {
        match e.kind {
            ParseErrorKind::Syntax => FeedError::Syntax { offset: e.offset },
            ParseErrorKind::TooDeep => FeedError::TooDeep { offset: e.offset },
        }
    }
}

impl FeedError {
    fn shifted(self, by: usize) -> Self {
        match self {
            FeedError::Syntax { offset } => FeedError::Syntax {
                offset: offset + by,
            },
            FeedError::TooDeep { offset } => FeedError::TooDeep {
                offset: offset + by,
            },
            FeedError::InvalidUtf8 { offset } => FeedError::InvalidUtf8 {
                offset: offset + by,
            },
        }
    }
}

// ==============================================================================
// Which responses, and where in them the payload is
// ==============================================================================

enum Media {
    Json,
    Html,
}

/// The content types that carry feeds: `application/json` from
/// `/youtubei/v1/*`, `text/html` for pages. Always UTF-8 in the captures;
/// a body declared as anything else is not ours to rewrite.
fn media_type(content_type: &str) -> Option<Media> {
    let mut parts = content_type.split(';');
    let essence = parts.next()?.trim().to_ascii_lowercase();
    for parameter in parts {
        if let Some((name, value)) = parameter.split_once('=')
            && name.trim().eq_ignore_ascii_case("charset")
        {
            let value = value.trim().trim_matches('"');
            if !value.eq_ignore_ascii_case("utf-8") && !value.eq_ignore_ascii_case("utf8") {
                return None;
            }
        }
    }
    if essence == "application/json" || essence.ends_with("+json") {
        Some(Media::Json)
    } else if essence == "text/html" {
        Some(Media::Html)
    } else {
        None
    }
}

/// The spellings of the assignment. YouTube writes `var ytInitialData = `
/// on both hosts today; the `window[…]` forms are what it wrote before.
const ASSIGNMENTS: &[&[u8]] = &[
    b"var ytInitialData",
    b"window[\"ytInitialData\"]",
    b"window['ytInitialData']",
];

/// Where `ytInitialData`'s value starts in an HTML page: the offset of the
/// `{` of an object literal, or of the first byte inside a string literal.
///
/// Only an assignment that *opens* a `<script>` element counts. Inside the
/// payloads YouTube writes `<` as `\u003c` (desktop) or `\x3c` (mobile), so
/// no title or description can fake a `<script>` start, and a hostile title
/// reading `var ytInitialData = {}` cannot make us edit the wrong thing.
/// The serverContract script's `JSON.parse(window['ytInitialData'])` is
/// not an assignment of a literal and is skipped.
fn locate(body: &[u8]) -> Option<(Form, usize)> {
    let mut from = 0;
    while let Some(rel) = body.get(from..)?.iter().position(|&b| b == b'<') {
        let tag = from + rel;
        from = tag + 1;
        let is_script = body
            .get(tag + 1..tag + 7)
            .is_some_and(|name| name.eq_ignore_ascii_case(b"script"))
            && body
                .get(tag + 7)
                .is_some_and(|&b| b == b'>' || b.is_ascii_whitespace());
        if !is_script {
            continue;
        }
        let close = tag + 7 + body.get(tag + 7..)?.iter().position(|&b| b == b'>')?;
        // The next tag is looked for past this one's `>`, so no byte is
        // scanned twice (fix round, finding 3: restarting after the `<`
        // made a page of unclosed `<script ` tags quadratic).
        from = close + 1;
        let mut at = skip_ws(body, close + 1);
        let Some(assignment) = ASSIGNMENTS
            .iter()
            .find(|a| body.get(at..).is_some_and(|rest| rest.starts_with(a)))
        else {
            continue;
        };
        at = skip_ws(body, at + assignment.len());
        if body.get(at) != Some(&b'=') {
            continue;
        }
        at = skip_ws(body, at + 1);
        match body.get(at) {
            Some(b'{') => return Some((Form::Object, at)),
            Some(b'\'') => return Some((Form::JsString, at + 1)),
            // `null`, or a form not seen yet: keep looking.
            _ => continue,
        }
    }
    None
}

fn skip_ws(body: &[u8], mut at: usize) -> usize {
    while body.get(at).is_some_and(|b| b.is_ascii_whitespace()) {
        at += 1;
    }
    at
}

// ==============================================================================
// The walk: where the items are
// ==============================================================================

/// Continuations for comments share `/youtubei/v1/next` with related
/// videos; only this `targetId` tells them apart. Nothing under an object
/// carrying it is looked at.
const COMMENTS_TARGET: &str = "comments-section";

/// Page chrome that is never a feed but is large or holds things that look
/// like items (description panels mention videos; comment panels).
/// Skipping it is for speed and safety, not correctness of the fixtures.
const NOT_FEED: &[&str] = &[
    "engagementPanels",
    "frameworkUpdates",
    "responseContext",
    "topbar",
];

struct Walker<'a> {
    text: &'a str,
    /// The path of the node being visited.
    path: Vec<u32>,
    found: Vec<(&'static str, Place)>,
    shelves: Vec<Vec<u32>>,
    /// Set past [`MAX_ITEMS`] items and shelves together; the walk then stops.
    overflow: bool,
}

/// What an element of an array is.
enum Element {
    /// A known item renderer, directly or under `richItemRenderer.content`:
    /// its name and its path from the element.
    Item(&'static str, Vec<u32>),
    /// A list member that is not ours (an ad, a playlist, a channel).
    Skipped,
    /// A Shorts shelf (directly or under `richSectionRenderer.content`).
    Shelf,
    /// Anything else: a section, a continuation, a wrapper; walk into it.
    Other,
}

impl Walker<'_> {
    /// Visit `node` (at `self.path`). The tree is at most
    /// [`json::MAX_DEPTH`] deep, which bounds this recursion.
    fn walk(&mut self, node: &Node, shelf: Option<usize>) {
        if self.overflow {
            return;
        }
        match &node.kind {
            Kind::Object(members) => {
                if node
                    .member(self.text, "targetId")
                    .is_some_and(|t| t.str_eq(self.text, COMMENTS_TARGET))
                {
                    return;
                }
                // A key that repeats is the page's only in its last
                // occurrence; the earlier ones are not walked.
                let mut later: HashSet<std::borrow::Cow<'_, str>> = HashSet::new();
                let shadowed: Vec<bool> = members
                    .iter()
                    .rev()
                    .map(|m| m.key.str_value(self.text).is_some_and(|k| !later.insert(k)))
                    .collect();
                for (i, member) in members.iter().enumerate() {
                    if shadowed
                        .get(members.len() - 1 - i)
                        .copied()
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    let skip = [SKIPPED_RENDERERS, NOT_FEED]
                        .iter()
                        .any(|names| names.iter().any(|n| member.key.str_eq(self.text, n)));
                    if skip {
                        continue;
                    }
                    self.path.push(json::index(i));
                    self.walk(&member.value, shelf);
                    self.path.pop();
                }
            }
            Kind::Array(elements) => {
                for (i, element) in elements.iter().enumerate() {
                    self.path.push(json::index(i));
                    match self.classify(element) {
                        Element::Item(name, suffix) => {
                            let mut renderer = self.path.clone();
                            renderer.extend(suffix);
                            let place = Place {
                                element: self.path.clone(),
                                renderer,
                                shelf,
                            };
                            self.found.push((name, place));
                            if self.found.len() + self.shelves.len() > MAX_ITEMS {
                                self.overflow = true;
                            }
                        }
                        Element::Skipped => {}
                        Element::Shelf => {
                            // A shelf holds a path like an item does, so
                            // it counts toward the cap too (host review m73,
                            // finding 7).
                            if self.found.len() + self.shelves.len() + 1 > MAX_ITEMS {
                                self.overflow = true;
                                self.path.pop();
                                return;
                            }
                            self.shelves.push(self.path.clone());
                            let index = self.shelves.len() - 1;
                            self.walk(element, Some(index));
                        }
                        Element::Other => self.walk(element, shelf),
                    }
                    self.path.pop();
                }
            }
            Kind::Scalar | Kind::String { .. } => {}
        }
    }

    fn classify(&self, element: &Node) -> Element {
        let Kind::Object(members) = &element.kind else {
            return Element::Other;
        };
        let named = |key: &Node, names: &[&str]| names.iter().any(|n| key.str_eq(self.text, n));
        // Last first: a repeated key is its last occurrence.
        for (i, member) in members.iter().enumerate().rev() {
            let key = &member.key;
            if let Some(name) = ITEM_RENDERERS.iter().find(|n| key.str_eq(self.text, n)) {
                return Element::Item(name, vec![json::index(i)]);
            }
            if named(key, SKIPPED_RENDERERS) {
                return Element::Skipped;
            }
            if named(key, SHELF_RENDERERS) {
                return Element::Shelf;
            }
            // The rich grid wraps each item, and each shelf, once.
            let wrapper = key.str_eq(self.text, "richItemRenderer")
                || key.str_eq(self.text, "richSectionRenderer");
            if !wrapper {
                continue;
            }
            let Some(content_index) = member.value.member_index(self.text, "content") else {
                continue;
            };
            let Some(Kind::Object(inner)) =
                member.value.member(self.text, "content").map(|c| &c.kind)
            else {
                continue;
            };
            for (j, inner_member) in inner.iter().enumerate().rev() {
                let key = &inner_member.key;
                if let Some(name) = ITEM_RENDERERS.iter().find(|n| key.str_eq(self.text, n)) {
                    return Element::Item(
                        name,
                        vec![json::index(i), json::index(content_index), json::index(j)],
                    );
                }
                if named(key, SKIPPED_RENDERERS) {
                    return Element::Skipped;
                }
                if named(key, SHELF_RENDERERS) {
                    return Element::Shelf;
                }
            }
        }
        Element::Other
    }
}

/// Call `found` with the path (relative to `node`) of every string in an
/// item's renderer that displays its title: the title text's first string
/// (`head`), and each accessibility label (`label`, `accessibilityText`)
/// that begins with the title. Labels are what a screen reader shows; a
/// dry run that marked only the visible text would read differently.
fn title_places(
    text: &str,
    node: &Node,
    head: &Node,
    title: &str,
    in_label: bool,
    rel: &mut Vec<u32>,
    found: &mut dyn FnMut(&[u32]),
) {
    match &node.kind {
        Kind::String { .. } => {
            let is_head = std::ptr::eq(node, head);
            let is_label = in_label
                && !title.is_empty()
                && node.str_value(text).is_some_and(|s| s.starts_with(title));
            if is_head || is_label {
                found(rel);
            }
        }
        Kind::Array(elements) => {
            for (i, element) in elements.iter().enumerate() {
                rel.push(json::index(i));
                title_places(text, element, head, title, false, rel, found);
                rel.pop();
            }
        }
        Kind::Object(members) => {
            for (i, member) in members.iter().enumerate() {
                let label = member.key.str_eq(text, "label")
                    || member.key.str_eq(text, "accessibilityText");
                rel.push(json::index(i));
                title_places(text, &member.value, head, title, label, rel, found);
                rel.pop();
            }
        }
        Kind::Scalar => {}
    }
}

#[cfg(test)]
mod tests;
