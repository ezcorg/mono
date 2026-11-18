// SPDX-License-Identifier: AGPL-3.0-only
//! Reading one feed item out of its renderer: one function per renderer
//! type, each a list of the field paths `fixtures/REPORT.md` documents (and
//! `fixtures/tools/feed.py` reads, which is where `MANIFEST.json` comes
//! from, so the two must agree field for field).

use super::json::{Kind, Node};
use super::{Item, ItemKind};

// ==============================================================================
// A read-only cursor over the tree
// ==============================================================================

/// A possibly-missing node, so that a path through the tree reads as one
/// chain (`r.get("title").get("runs").at(0).get("text")`) with every step
/// allowed to fail quietly: YouTube omits fields all the time, and a
/// hostile payload may put anything anywhere.
#[derive(Clone, Copy)]
pub(crate) struct V<'a> {
    text: &'a str,
    node: Option<&'a Node>,
}

impl<'a> V<'a> {
    pub(crate) fn new(text: &'a str, node: &'a Node) -> Self {
        V {
            text,
            node: Some(node),
        }
    }

    pub(crate) fn node(self) -> Option<&'a Node> {
        self.node
    }

    pub(crate) fn get(self, key: &str) -> Self {
        V {
            text: self.text,
            node: self.node.and_then(|n| n.member(self.text, key)),
        }
    }

    pub(crate) fn at(self, index: usize) -> Self {
        V {
            text: self.text,
            node: self.node.and_then(|n| match &n.kind {
                Kind::Array(elements) => elements.get(index),
                _ => None,
            }),
        }
    }

    pub(crate) fn exists(self) -> bool {
        self.node.is_some()
    }

    /// The elements of an array; nothing for anything else.
    pub(crate) fn elements(self) -> impl Iterator<Item = V<'a>> {
        let elements: &[Node] = match self.node.map(|n| &n.kind) {
            Some(Kind::Array(elements)) => elements,
            _ => &[],
        };
        elements.iter().map(move |n| V::new(self.text, n))
    }

    /// A string value.
    pub(crate) fn string(self) -> Option<String> {
        self.node
            .and_then(|n| n.str_value(self.text))
            .map(|s| s.into_owned())
    }

    pub(crate) fn is(self, want: &str) -> bool {
        self.node.is_some_and(|n| n.str_eq(self.text, want))
    }

    /// One of YouTube's text objects: `{simpleText}`, `{runs:[{text}…]}`
    /// (joined) or `{content}`; or a plain string.
    pub(crate) fn text(self) -> Option<String> {
        if let Some(s) = self.string() {
            return Some(s);
        }
        if let Some(s) = self.get("simpleText").string() {
            return Some(s);
        }
        let runs = self.get("runs");
        if runs.exists() {
            return Some(
                runs.elements()
                    .filter_map(|r| r.get("text").string())
                    .collect(),
            );
        }
        self.get("content").string()
    }

    /// The string node a text object shows first: where a dry run's
    /// prefix goes so that it leads the displayed text.
    pub(crate) fn text_head(self) -> Self {
        if matches!(self.node.map(|n| &n.kind), Some(Kind::String { .. })) {
            return self;
        }
        for candidate in [
            self.get("simpleText"),
            self.get("runs").at(0).get("text"),
            self.get("content"),
        ] {
            if candidate.exists() {
                return candidate;
            }
        }
        V {
            text: self.text,
            node: None,
        }
    }
}

// ==============================================================================
// Which renderers are items
// ==============================================================================

/// Renderer types read as items, in the order the report lists them; the
/// older names (not seen in the 2026-11 captures, still matched because
/// pages served to other clients or regions may use them) come last.
pub(crate) const ITEM_RENDERERS: &[&str] = &[
    "videoRenderer",
    "lockupViewModel",
    "shortsLockupViewModel",
    "videoWithContextRenderer",
    "compactVideoRenderer",
    "gridVideoRenderer",
    "reelItemRenderer",
];

/// Renderer types that sit in feed lists but are not videos this plugin
/// judges: they are recognised as list members (so the walk does not
/// descend into them and mistake their insides for items) and skipped.
//
// TODO: annotate playlists, mixes and courses as collections (their first
// video is `…watchEndpoint.videoId`, their id `playlistId` / `contentId`).
pub(crate) const SKIPPED_RENDERERS: &[&str] = &[
    "adSlotRenderer",
    "searchPyvRenderer",
    "channelRenderer",
    "compactPlaylistRenderer",
    "playlistRenderer",
    "gridPlaylistRenderer",
    "radioRenderer",
    "compactRadioRenderer",
];

/// Containers of Shorts that go when the last of their items does.
pub(crate) const SHELF_RENDERERS: &[&str] = &[
    "gridShelfViewModel",
    "reelShelfRenderer",
    "richShelfRenderer",
];

/// The text object holding an item's title (see [`V::text_head`]).
pub(crate) fn title_of<'a>(renderer: &str, r: V<'a>) -> V<'a> {
    match renderer {
        "lockupViewModel" => r
            .get("metadata")
            .get("lockupMetadataViewModel")
            .get("title"),
        "shortsLockupViewModel" => r.get("overlayMetadata").get("primaryText"),
        "videoWithContextRenderer" | "reelItemRenderer" => r.get("headline"),
        _ => r.get("title"),
    }
}

/// Read one item; `None` when the renderer is not a video (a playlist
/// lockup) or carries no video id.
pub(crate) fn item(renderer: &'static str, r: V<'_>) -> Option<Item> {
    let item = match renderer {
        "videoRenderer" => video_renderer(r),
        "lockupViewModel" => lockup(r),
        "shortsLockupViewModel" => shorts_lockup(r),
        "videoWithContextRenderer" => video_with_context(r),
        "compactVideoRenderer" | "gridVideoRenderer" => compact_video(renderer, r),
        "reelItemRenderer" => reel_item(r),
        _ => None,
    }?;
    (!item.id.is_empty()).then_some(item)
}

/// What every extractor fills in the same way, given its per-type parts.
struct Parts {
    id: Option<String>,
    channel: Option<String>,
    duration: Option<String>,
    snippet: Option<String>,
    views: Option<String>,
    age: Option<String>,
    badges: Vec<String>,
    short: bool,
    live: bool,
}

fn finish(renderer: &'static str, r: V<'_>, parts: Parts) -> Option<Item> {
    let kind = if parts.short {
        ItemKind::Short
    } else if parts.live || parts.duration.as_deref() == Some("LIVE") {
        ItemKind::Live
    } else {
        ItemKind::Video
    };
    Some(Item {
        id: parts.id?,
        title: title_of(renderer, r).text().unwrap_or_default(),
        channel: parts.channel,
        duration_seconds: parts.duration.as_deref().and_then(duration_seconds),
        snippet: parts.snippet,
        kind,
        views: parts.views,
        age: parts.age,
        badges: parts.badges,
        renderer,
    })
}

// ==============================================================================
// Shared field readers
// ==============================================================================

/// Whether `text` reads as a publish time as YouTube shows it (`2mo ago`,
/// `3 years ago`, `Streamed 2 days ago`, `Premiered 4 hours ago`,
/// `Scheduled for …`). English only, as the captures are.
pub(crate) fn is_age(text: &str) -> bool {
    let t = text.trim().to_ascii_lowercase();
    t.ends_with(" ago")
        || t.starts_with("streamed ")
        || t.starts_with("premiered ")
        || t.starts_with("premieres ")
        || t.starts_with("scheduled ")
}

/// Whether `text` reads as a view count (`2.3M`, `723K`, `12,345 views`,
/// `1 view`, `No views`, `13K watching`).
pub(crate) fn is_views(text: &str) -> bool {
    let t = text.trim().to_ascii_lowercase();
    if t == "no views" {
        return true;
    }
    let number = t
        .strip_suffix(" views")
        .or_else(|| t.strip_suffix(" view"))
        .or_else(|| t.strip_suffix(" watching"))
        .unwrap_or(&t);
    let digits = number.trim_end_matches(['k', 'm', 'b']);
    !digits.is_empty()
        && digits.starts_with(|c: char| c.is_ascii_digit())
        && digits
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == ',')
}

/// `H:MM:SS` or `M:SS` to seconds; `None` for anything else (`LIVE`,
/// `SHORTS`, a premiere's date) or for absurd values.
pub(crate) fn duration_seconds(text: &str) -> Option<u32> {
    let mut parts = text.split(':');
    let first = parts.next()?;
    let rest: Vec<&str> = parts.collect();
    if rest.is_empty() || rest.len() > 2 {
        return None;
    }
    let number = |s: &str| -> Option<u32> {
        if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        s.parse().ok()
    };
    let mut seconds = number(first)?;
    for part in rest {
        // Minutes and seconds after the first field are two digits, < 60.
        if part.len() != 2 {
            return None;
        }
        let value = number(part)?;
        if value >= 60 {
            return None;
        }
        seconds = seconds.checked_mul(60)?.checked_add(value)?;
    }
    Some(seconds)
}

/// `badges[*].metadataBadgeRenderer`: the label, or the tooltip, or the
/// style, as `feed.py` reads them.
fn metadata_badges(badges: V<'_>) -> Vec<String> {
    badges
        .elements()
        .filter_map(|b| {
            let m = b.get("metadataBadgeRenderer");
            m.get("label")
                .string()
                .filter(|s| !s.is_empty())
                .or_else(|| m.get("tooltip").string().filter(|s| !s.is_empty()))
                .or_else(|| m.get("style").string())
        })
        .collect()
}

fn has_live_badge(badges: V<'_>) -> bool {
    badges.elements().any(|b| {
        b.get("metadataBadgeRenderer")
            .get("style")
            .is("BADGE_STYLE_TYPE_LIVE_NOW")
    })
}

/// The first run's text of a byline (`ownerText`, `longBylineText`, …).
fn byline(r: V<'_>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|k| r.get(k).get("runs").at(0).get("text").string())
}

/// The Shorts signals a navigation command can carry: a
/// `reelWatchEndpoint`, or a `/shorts/` URL.
fn is_short_command(command: V<'_>) -> bool {
    command.get("reelWatchEndpoint").exists()
        || command
            .get("commandMetadata")
            .get("webCommandMetadata")
            .get("url")
            .string()
            .is_some_and(|u| u.starts_with("/shorts/"))
}

/// The style of `thumbnailOverlays[*].thumbnailOverlayTimeStatusRenderer`
/// (`DEFAULT`, `SHORTS`, `LIVE`), and its text.
fn time_status(r: V<'_>) -> (Option<String>, Option<String>) {
    for overlay in r.get("thumbnailOverlays").elements() {
        let status = overlay.get("thumbnailOverlayTimeStatusRenderer");
        if status.exists() {
            return (status.get("style").string(), status.get("text").text());
        }
    }
    (None, None)
}

// ==============================================================================
// One function per renderer type
// ==============================================================================

/// Desktop search's `videoRenderer`.
fn video_renderer(r: V<'_>) -> Option<Item> {
    let navigation = r.get("navigationEndpoint");
    let (style, status_text) = time_status(r);
    let parts = Parts {
        id: r
            .get("videoId")
            .string()
            .or_else(|| navigation.get("watchEndpoint").get("videoId").string())
            .or_else(|| navigation.get("reelWatchEndpoint").get("videoId").string()),
        channel: byline(r, &["ownerText", "longBylineText", "shortBylineText"]),
        duration: r.get("lengthText").text().or(status_text),
        snippet: r
            .get("detailedMetadataSnippets")
            .at(0)
            .get("snippetText")
            .text(),
        views: r.get("viewCountText").text(),
        age: r.get("publishedTimeText").text(),
        badges: metadata_badges(r.get("badges")),
        short: is_short_command(navigation) || style.as_deref() == Some("SHORTS"),
        live: style.as_deref() == Some("LIVE") || has_live_badge(r.get("badges")),
    };
    finish("videoRenderer", r, parts)
}

/// `lockupViewModel`: desktop watch-next and channel grid. Its fields are
/// positional rows; only video lockups are items (playlists and courses
/// share the type).
fn lockup(r: V<'_>) -> Option<Item> {
    if !r.get("contentType").is("LOCKUP_CONTENT_TYPE_VIDEO") {
        return None;
    }
    let meta = r.get("metadata").get("lockupMetadataViewModel");
    let all_rows = meta
        .get("metadata")
        .get("contentMetadataViewModel")
        .get("metadataRows");
    // The rows of text. A row may hold badges and no text parts ("Members
    // only" under a members-only video): its badges are the item's, and
    // it is not a row of text (Y1: counted, it made the age the channel).
    let mut row_badges = Vec::new();
    let mut rows: Vec<Vec<Option<String>>> = Vec::new();
    for row in all_rows.elements() {
        for badge in row.get("badges").elements() {
            if let Some(text) = badge.get("badgeViewModel").get("badgeText").string() {
                row_badges.push(text);
            }
        }
        let parts: Vec<Option<String>> = row
            .get("metadataParts")
            .elements()
            .map(|part| part.get("text").get("content").string())
            .collect();
        if !parts.is_empty() {
            rows.push(parts);
        }
    }
    // The byline row (the channel) comes first, except on the channel's own
    // grid, where the only row is the stats row: [views, age], [age] for a
    // members-only video, or [watching] when live. A row whose first part
    // links to a channel is the byline, alone or not, whatever its name
    // reads like (m104 H2: channels are named "3M", "1975", "A Long Time
    // Ago"); a row that links none is the byline only when another row
    // follows it and its first part reads as neither an age nor a view
    // count. With no byline, every row's parts are the stats.
    let links_channel = all_rows
        .at(0)
        .get("metadataParts")
        .at(0)
        .get("text")
        .get("commandRuns")
        .at(0)
        .get("onTap")
        .get("innertubeCommand")
        .get("browseEndpoint")
        .exists();
    let first = rows.first().and_then(|row| row.first().cloned().flatten());
    let byline = links_channel
        || (rows.len() >= 2 && !first.as_deref().is_some_and(|f| is_age(f) || is_views(f)));
    let (channel, stats) = if byline {
        (first, rows.get(1).cloned().unwrap_or_default())
    } else {
        (None, rows.concat())
    };
    // The stats by what they say, else by place ([views, age]).
    let stats: Vec<String> = stats.into_iter().flatten().collect();
    let (views, age) = {
        let views = stats.iter().find(|s| is_views(s)).cloned();
        let age = stats.iter().find(|s| is_age(s)).cloned();
        if views.is_none() && age.is_none() {
            (stats.first().cloned(), stats.get(1).cloned())
        } else {
            (views, age)
        }
    };

    // The thumbnail's overlays carry the duration, the LIVE badge and the
    // other badges ("New"), all as `thumbnailBadgeViewModel`s.
    let mut duration = None;
    let mut badges = row_badges;
    let mut live = false;
    let overlays = r
        .get("contentImage")
        .get("thumbnailViewModel")
        .get("overlays");
    for overlay in overlays.elements() {
        let bottom = overlay.get("thumbnailBottomOverlayViewModel").get("badges");
        let list = if bottom.exists() {
            bottom
        } else {
            overlay
                .get("thumbnailOverlayBadgeViewModel")
                .get("thumbnailBadges")
        };
        for badge in list.elements() {
            let badge = badge.get("thumbnailBadgeViewModel");
            let text = badge.get("text").string();
            if badge
                .get("badgeStyle")
                .is("THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE")
            {
                live = true;
                badges.push("LIVE".to_owned());
            } else if let Some(text) = text {
                if duration_seconds(&text).is_some() {
                    duration = Some(text);
                } else if !text.is_empty() {
                    badges.push(text);
                }
            }
        }
    }
    let command = r
        .get("rendererContext")
        .get("commandContext")
        .get("onTap")
        .get("innertubeCommand");
    let parts = Parts {
        id: r.get("contentId").string(),
        channel,
        duration,
        snippet: None,
        views,
        age,
        badges,
        short: is_short_command(command),
        live,
    };
    finish("lockupViewModel", r, parts)
}

/// `shortsLockupViewModel`, inside a `gridShelfViewModel`. Only some (on
/// mobile) carry `belowThumbnailMetadata` with the channel and age.
fn shorts_lockup(r: V<'_>) -> Option<Item> {
    let below = r.get("belowThumbnailMetadata");
    let id = r
        .get("onTap")
        .get("innertubeCommand")
        .get("reelWatchEndpoint")
        .get("videoId")
        .string()
        .or_else(|| {
            r.get("entityId")
                .string()
                .and_then(|e| e.strip_prefix("shorts-shelf-item-").map(str::to_owned))
        });
    let parts = Parts {
        id,
        channel: below.get("primaryText").get("content").string(),
        duration: None,
        snippet: None,
        views: r
            .get("overlayMetadata")
            .get("secondaryText")
            .get("content")
            .string(),
        age: below.get("secondaryText").get("content").string(),
        badges: r
            .get("badge")
            .get("badgeViewModel")
            .get("badgeText")
            .string()
            .filter(|b| !b.is_empty())
            .into_iter()
            .collect(),
        short: true,
        live: false,
    };
    finish("shortsLockupViewModel", r, parts)
}

/// Mobile search and watch-next's `videoWithContextRenderer`.
fn video_with_context(r: V<'_>) -> Option<Item> {
    let (style, _) = time_status(r);
    let parts = Parts {
        id: r.get("videoId").string(),
        channel: byline(r, &["shortBylineText", "longBylineText"]),
        duration: r.get("lengthText").text(),
        snippet: None,
        views: r.get("shortViewCountText").text(),
        age: r.get("publishedTimeText").text(),
        badges: metadata_badges(r.get("badges")),
        short: is_short_command(r.get("navigationEndpoint")) || style.as_deref() == Some("SHORTS"),
        live: style.as_deref() == Some("LIVE") || has_live_badge(r.get("badges")),
    };
    finish("videoWithContextRenderer", r, parts)
}

/// `compactVideoRenderer` (mobile channel grid; older desktop watch-next)
/// and the older `gridVideoRenderer`, which has the same fields.
fn compact_video(renderer: &'static str, r: V<'_>) -> Option<Item> {
    let (style, status_text) = time_status(r);
    let parts = Parts {
        id: r.get("videoId").string(),
        channel: byline(r, &["longBylineText", "shortBylineText"]),
        duration: r.get("lengthText").text().or(status_text),
        snippet: None,
        views: r.get("viewCountText").text(),
        age: r.get("publishedTimeText").text(),
        badges: metadata_badges(r.get("badges")),
        short: is_short_command(r.get("navigationEndpoint")) || style.as_deref() == Some("SHORTS"),
        live: style.as_deref() == Some("LIVE") || has_live_badge(r.get("badges")),
    };
    finish(renderer, r, parts)
}

/// The older Shorts shelf item, `reelItemRenderer` (not seen in 2026-11).
fn reel_item(r: V<'_>) -> Option<Item> {
    let parts = Parts {
        id: r.get("videoId").string(),
        channel: None,
        duration: None,
        snippet: None,
        views: r.get("viewCountText").text(),
        age: None,
        badges: Vec::new(),
        short: true,
        live: false,
    };
    finish("reelItemRenderer", r, parts)
}

#[cfg(test)]
mod tests {
    use super::duration_seconds;

    #[test]
    fn reads_durations() {
        assert_eq!(duration_seconds("2:27"), Some(147));
        assert_eq!(duration_seconds("59:20"), Some(3560));
        assert_eq!(duration_seconds("1:05:56"), Some(3956));
        assert_eq!(duration_seconds("0:09"), Some(9));
        for none in [
            "LIVE",
            "SHORTS",
            "",
            "1:5",
            "1:60",
            ":30",
            "1:2:3:4",
            "99999999999:00",
            "+1:00",
            "1:-1",
        ] {
            assert_eq!(duration_seconds(none), None, "{none:?}");
        }
    }
}
