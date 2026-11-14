"""Find feed items in a YouTube innertube tree and read their fields.

This is the reference reading of the captured responses that REPORT.md
documents: each `extract_*` function names, in code, the exact path of
each field for one renderer type. scrub.py uses it to write MANIFEST.json;
`python3 -I feed.py <file>...` prints the items and per-field coverage.
"""

import collections
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ytlib  # noqa: E402
from ytlib import text_of  # noqa: E402

# ==============================================================================
# Which renderers are feed items, and where we refuse to look
# ==============================================================================

# Leaf items: one recommended thing the user could click (or an ad).
ITEM_TYPES = {
    "videoRenderer",  # desktop search
    "lockupViewModel",  # desktop watch-next, channel grid, search playlists/courses
    "shortsLockupViewModel",  # Shorts, inside gridShelfViewModel (search)
    "reelItemRenderer",  # older Shorts shelf item (not seen in this capture)
    "videoWithContextRenderer",  # mobile search and watch-next
    "compactVideoRenderer",  # mobile channel grid (older desktop watch-next)
    "gridVideoRenderer",  # older channel grids (not seen)
    "playlistRenderer",  # older search playlists (not seen)
    "compactPlaylistRenderer",  # mobile watch-next mix/playlist
    "channelRenderer",  # search: a channel result
    "adSlotRenderer",  # ads, in every feed
    "searchPyvRenderer",  # search "promoted video" wrapper around adSlotRenderers
}

# Groups of items that a filter might drop wholesale or descend into.
SHELF_TYPES = {"gridShelfViewModel", "reelShelfRenderer", "shelfRenderer", "richShelfRenderer",
               "horizontalCardListRenderer"}

# Subtrees that never hold the feed (they hold page chrome, comments,
# chapters, player state). Not descending into them keeps chapter cards,
# comment authors and menu items from being mistaken for feed items.
NOT_FEED = {"topbar", "header", "frameworkUpdates", "responseContext", "engagementPanels", "playerOverlays",
            "menu", "sidebar", "microformat", "metadata", "onResponseReceivedEndpoints_comments",
            "videoPrimaryInfoRenderer", "videoSecondaryInfoRenderer", "slimVideoMetadataSectionRenderer",
            "commentThreadRenderer", "commentsHeaderRenderer", "expandableMetadata", "cards", "pageVisualEffects",
            "companionSlotRenderer", "videoMetadataCarouselViewModel", "playerAds", "adPlacements", "adSlots",
            "annotations", "messages", "attestation", "playbackTracking", "streamingData", "storyboards",
            "captions", "videoDetails", "playerConfig", "endscreen_"}


def generalise(path):
    return re.sub(r"\.(\d+)(?=\.|$)", "[*]", "." + ".".join(map(str, path)))[1:]


def find_items(tree):
    """Yield (path, type, renderer) for every feed item, shelf, wrapper and
    continuation marker, in document order. Items inside a shelf are
    yielded after the shelf itself, with the shelf in their path."""
    def rec(node, path):
        if isinstance(node, list):
            for i, v in enumerate(node):
                yield from rec(v, path + (i,))
            return
        if not isinstance(node, dict):
            return
        for k, v in node.items():
            if k in NOT_FEED:
                continue
            p = path + (k,)
            if k in ITEM_TYPES:
                yield p, k, v
                if k == "searchPyvRenderer":
                    continue  # its ads are counted as the wrapper
                continue
            if k == "continuationItemRenderer":
                yield p, k, v
                continue
            if k in SHELF_TYPES or k in ("richItemRenderer", "richSectionRenderer"):
                yield p, k, v
            yield from rec(v, p)
    yield from rec(tree, ())


# ==============================================================================
# Field readers, one per item type
# ==============================================================================

def dig(node, *path):
    for p in path:
        if isinstance(node, dict):
            node = node.get(p)
        elif isinstance(node, list) and isinstance(p, int) and -len(node) <= p < len(node):
            node = node[p]
        else:
            return None
    return node


def seconds_of(duration):
    """'1:05:56' -> 3956. None for 'LIVE', 'SHORTS', None."""
    if not duration or not re.fullmatch(r"\d+(:\d\d){1,2}", duration):
        return None
    s = 0
    for part in duration.split(":"):
        s = s * 60 + int(part)
    return s


def metadata_badges(lst, attr="label"):
    out = []
    for b in lst or []:
        m = b.get("metadataBadgeRenderer", {})
        out.append(m.get(attr) or m.get("label") or m.get("tooltip") or m.get("style"))
    return out


def thumb_url(thumbs):
    return (thumbs or [{}])[0].get("url")


def extract_video_renderer(r):
    """Desktop search `videoRenderer` (also used for older feeds)."""
    owner = dig(r, "ownerText", "runs", 0) or dig(r, "longBylineText", "runs", 0) or {}
    duration = text_of(r.get("lengthText"))
    for o in r.get("thumbnailOverlays", []):
        ts = o.get("thumbnailOverlayTimeStatusRenderer")
        if ts and not duration:
            duration = text_of(ts.get("text"))
    return dict(
        video_id=r.get("videoId"),
        title=text_of(r.get("title")),
        channel=owner.get("text"),
        channel_id=dig(owner, "navigationEndpoint", "browseEndpoint", "browseId"),
        duration=duration,
        duration_label=dig(r, "lengthText", "accessibility", "accessibilityData", "label"),
        views=text_of(r.get("viewCountText")),
        views_short=text_of(r.get("shortViewCountText")),
        published=text_of(r.get("publishedTimeText")),
        badges=metadata_badges(r.get("badges")),
        owner_badges=metadata_badges(r.get("ownerBadges"), "tooltip"),
        snippet=text_of(dig(r, "detailedMetadataSnippets", 0, "snippetText")),
        thumbnail=thumb_url(dig(r, "thumbnail", "thumbnails")),
        is_short=bool(dig(r, "navigationEndpoint", "reelWatchEndpoint")),
    )


def extract_video_with_context(r):
    """Mobile (m.youtube.com) `videoWithContextRenderer`."""
    owner = dig(r, "shortBylineText", "runs", 0) or {}
    return dict(
        video_id=r.get("videoId"),
        title=text_of(r.get("headline")),
        channel=owner.get("text"),
        channel_id=dig(owner, "navigationEndpoint", "browseEndpoint", "browseId"),
        duration=text_of(r.get("lengthText")),
        duration_label=dig(r, "lengthText", "accessibility", "accessibilityData", "label"),
        views=text_of(r.get("shortViewCountText")),
        published=text_of(r.get("publishedTimeText")),
        badges=metadata_badges(r.get("badges")),
        owner_badges=metadata_badges(r.get("ownerBadges"), "tooltip"),
        snippet=None,
        thumbnail=thumb_url(dig(r, "thumbnail", "thumbnails")),
        is_short=bool(dig(r, "navigationEndpoint", "reelWatchEndpoint")),
    )


def extract_compact_video(r):
    """`compactVideoRenderer` (mobile channel grid, inside richItemRenderer)."""
    owner = dig(r, "longBylineText", "runs", 0) or dig(r, "shortBylineText", "runs", 0) or {}
    return dict(
        video_id=r.get("videoId"),
        title=text_of(r.get("title")),
        channel=owner.get("text"),
        channel_id=dig(owner, "navigationEndpoint", "browseEndpoint", "browseId"),
        duration=text_of(r.get("lengthText")),
        duration_label=dig(r, "lengthText", "accessibility", "accessibilityData", "label"),
        views=text_of(r.get("viewCountText")),
        views_short=text_of(r.get("shortViewCountText")),
        published=text_of(r.get("publishedTimeText")),
        badges=metadata_badges(r.get("badges")),
        owner_badges=metadata_badges(r.get("ownerBadges"), "tooltip"),
        snippet=None,
        thumbnail=thumb_url(dig(r, "thumbnail", "thumbnails")),
    )


def extract_lockup(r):
    """`lockupViewModel` (desktop watch-next, channel grid, search playlist)."""
    meta = dig(r, "metadata", "lockupMetadataViewModel") or {}
    rows = dig(meta, "metadata", "contentMetadataViewModel", "metadataRows") or []
    parts = [[dig(p, "text", "content") for p in row.get("metadataParts", [])] for row in rows]
    # The byline row (channel name) is present except on the channel's own
    # grid; it is the row whose first part links to a channel, or, on
    # watch-next, simply the first of two rows. The stats row is the one
    # whose parts are [views, published] (or [watching] when live).
    channel = channel_id = None
    stats = []
    first = dig(rows, 0, "metadataParts", 0) or {}
    cmd_cid = dig(first, "text", "commandRuns", 0, "onTap", "innertubeCommand", "browseEndpoint", "browseId")
    if len(rows) >= 2 or cmd_cid:
        channel = parts[0][0] if parts and parts[0] else None
        channel_id = cmd_cid
        stats = parts[1] if len(parts) > 1 else []
    elif parts:
        stats = parts[0]
    channel_id = channel_id or dig(meta, "image", "decoratedAvatarViewModel", "rendererContext", "commandContext",
                                   "onTap", "innertubeCommand", "browseEndpoint", "browseId")
    image = dig(r, "contentImage", "thumbnailViewModel") or dig(
        r, "contentImage", "collectionThumbnailViewModel", "primaryThumbnail", "thumbnailViewModel") or {}
    duration = duration_label = None
    badges = []
    for o in image.get("overlays", []):
        for b in dig(o, "thumbnailBottomOverlayViewModel", "badges") or dig(
                o, "thumbnailOverlayBadgeViewModel", "thumbnailBadges") or []:
            t = b.get("thumbnailBadgeViewModel", {})
            if t.get("badgeStyle") == "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE":
                badges.append("LIVE")
            elif seconds_of(t.get("text")) is not None:
                duration = t.get("text")
                duration_label = dig(t, "rendererContext", "accessibilityContext", "label")
            elif t.get("text"):
                badges.append(t.get("text"))
    owner_badges = [dig(p, "icon", "accessibilityLabel") for row in rows[:1] for p in row.get("metadataParts", [])
                    if dig(p, "icon", "accessibilityLabel")]
    return dict(
        video_id=r.get("contentId") if r.get("contentType") == "LOCKUP_CONTENT_TYPE_VIDEO" else dig(
            r, "rendererContext", "commandContext", "onTap", "innertubeCommand", "watchEndpoint", "videoId"),
        content_id=r.get("contentId"),
        content_type=r.get("contentType"),
        title=dig(meta, "title", "content"),
        channel=channel,
        channel_id=channel_id,
        duration=duration,
        duration_label=duration_label,
        views=stats[0] if stats else None,
        published=stats[1] if len(stats) > 1 else None,
        badges=badges,
        owner_badges=owner_badges,
        snippet=None,
        thumbnail=thumb_url(image.get("image", {}).get("sources")),
    )


def extract_shorts_lockup(r):
    """`shortsLockupViewModel` (Shorts in a gridShelfViewModel). Only some
    (mobile) carry `belowThumbnailMetadata`, with the channel and age."""
    below = r.get("belowThumbnailMetadata") or {}
    return dict(
        video_id=dig(r, "onTap", "innertubeCommand", "reelWatchEndpoint", "videoId"),
        title=dig(r, "overlayMetadata", "primaryText", "content"),
        channel=dig(below, "primaryText", "content"),
        channel_id=dig(below, "avatar", "avatarViewModel", "endpoint", "innertubeCommand", "browseEndpoint",
                       "browseId"),
        duration=None,
        views=dig(r, "overlayMetadata", "secondaryText", "content"),
        published=dig(below, "secondaryText", "content"),
        badges=[b for b in [dig(r, "badge", "badgeViewModel", "badgeText")] if b],
        owner_badges=[],
        snippet=None,
        thumbnail=thumb_url(dig(r, "thumbnailViewModel", "thumbnailViewModel", "image", "sources")),
        is_short=True,
    )


def extract_compact_playlist(r):
    owner = dig(r, "shortBylineText", "runs", 0) or dig(r, "longBylineText", "runs", 0) or {}
    return dict(
        video_id=dig(r, "navigationEndpoint", "watchEndpoint", "videoId"),
        content_id=r.get("playlistId"),
        title=text_of(r.get("title")),
        channel=owner.get("text"),
        channel_id=dig(owner, "navigationEndpoint", "browseEndpoint", "browseId"),
        views=text_of(r.get("videoCountShortText")) or text_of(r.get("videoCountText")),
        thumbnail=thumb_url(dig(r, "thumbnail", "thumbnails")),
    )


def extract_channel(r):
    return dict(
        video_id=None,
        content_id=r.get("channelId"),
        title=text_of(r.get("title")),
        channel=text_of(r.get("title")),
        channel_id=r.get("channelId"),
        # Logged out, YouTube puts the subscriber count in `videoCountText`
        # and the @handle in `subscriberCountText`.
        views=text_of(r.get("videoCountText")),
        owner_badges=metadata_badges(r.get("ownerBadges"), "tooltip"),
        snippet=text_of(r.get("descriptionSnippet")),
        thumbnail=thumb_url(dig(r, "thumbnail", "thumbnails")),
    )


EXTRACT = {
    "videoRenderer": extract_video_renderer,
    "videoWithContextRenderer": extract_video_with_context,
    "compactVideoRenderer": extract_compact_video,
    "gridVideoRenderer": extract_compact_video,
    "lockupViewModel": extract_lockup,
    "shortsLockupViewModel": extract_shorts_lockup,
    "compactPlaylistRenderer": extract_compact_playlist,
    "channelRenderer": extract_channel,
}


def items_of(tree):
    """Feed items with fields, skipping wrappers, shelves and ads."""
    out = []
    for path, kind, r in find_items(tree):
        if kind in EXTRACT:
            f = EXTRACT[kind](r)
            f = {k: v for k, v in f.items() if v not in (None, [], False)}
            out.append(dict(type=kind, path=generalise(path), **f))
    return out


def census(tree):
    """{type: count} over find_items, plus `itemSectionRenderer` etc."""
    c = collections.Counter(kind for _, kind, _ in find_items(tree))
    return dict(c)


if __name__ == "__main__":
    cov = collections.defaultdict(collections.Counter)
    for f in sys.argv[1:]:
        for name, tree in ytlib.load(f):
            its = items_of(tree)
            print(f"=== {f} {name}: {census(tree)}")
            for it in its:
                cov[it["type"]]["_n"] += 1
                for k in it:
                    cov[it["type"]][k] += 1
                print("  ", {k: (v[:60] if isinstance(v, str) else v) for k, v in it.items()
                             if k not in ("path", "thumbnail", "snippet")})
    print("\ncoverage (items having each field):")
    for t, c in cov.items():
        print(" ", t, dict(c))
