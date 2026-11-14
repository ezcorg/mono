"""Turn raw/ captures into small, anonymous fixtures/ plus MANIFEST.json.

    python3 -I /work/wt/youtube-capture/scrub.py

Reproducible: the output depends only on raw/ and this file. raw/ holds
cookies and visitor identifiers and is never committed; fixtures/ holds
nothing tied to the capturing session or machine (verify.py checks).

The fixtures keep what a feed-filtering plugin walks: the renderer tree
from the page root down to each feed item, item order, the item renderers
themselves with their titles, channels, durations, view counts, publish
times, badges, ids, snippets and thumbnails, and the continuation markers.
They drop page chrome, player state, menus, logging and ads' payloads (an
ad keeps its slot in the item order but loses its content), and replace
anything session-bound with a placeholder of the same JSON type.
"""

import json
import os
import re
import sys
from urllib.parse import urlsplit

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)
import feed  # noqa: E402
import ytlib  # noqa: E402

# In the plugin crate these tools live in `fixtures/tools/`: the fixtures are
# the parent directory, and raw/ (never committed) is wherever the capture
# was written, `fixtures/raw/` by default.
OUT = os.path.dirname(ROOT)
RAW = os.environ.get("YT_CAPTURE_RAW", os.path.join(OUT, "raw"))

# ==============================================================================
# Which captures become fixtures
# ==============================================================================

# (raw number, fixture name, surface). Picked so each surface has its HTML
# document and one `youtubei/v1/*` continuation; the remaining raw
# continuations (further scrolls) add nothing structurally new. Comment
# continuations (also `youtubei/v1/next`) are deliberately not kept: they
# are not a feed and carry third-party names and text.
FIXTURES = [
    ("001", "desktop-home.html", "desktop home (logged out)"),
    ("003", "desktop-search-knife.html", "desktop search: how to sharpen a kitchen knife"),
    ("005", "desktop-search-knife.continuation.json", "desktop search continuation: how to sharpen a kitchen knife"),
    ("007", "desktop-search-rust.html", "desktop search: rust programming tutorial"),
    ("010", "desktop-search-rust.continuation.json", "desktop search continuation: rust programming tutorial"),
    ("012", "desktop-search-shocking.html", "desktop search: top 10 shocking moments"),
    ("014", "desktop-search-shocking.continuation.json", "desktop search continuation: top 10 shocking moments"),
    ("016", "desktop-watch.html", "desktop watch page (6avJHaC3C2U) with watch-next list"),
    ("018", "desktop-watch-next.continuation.json", "desktop watch-next continuation"),
    ("023", "desktop-watch-next-live.continuation.json", "desktop watch-next continuation (contains a LIVE item)"),
    ("026", "desktop-channel-videos.html", "desktop channel Videos tab (@veritasium)"),
    ("028", "desktop-channel-videos.continuation.json", "desktop channel Videos continuation"),
    ("009", "desktop-player.json", "desktop youtubei/v1/player (search hover preview); no endscreen"),
    ("032", "mobile-home.html", "mobile home (logged out)"),
    ("034", "mobile-search-knife.html", "mobile search: how to sharpen a kitchen knife"),
    ("037", "mobile-search-knife.continuation.json", "mobile search continuation"),
    ("040", "mobile-watch.html", "mobile watch page (6avJHaC3C2U) with watch-next list"),
    ("041", "mobile-watch-next.continuation.json", "mobile watch-next continuation"),
    ("044", "mobile-channel-videos.html", "mobile channel Videos tab (@veritasium)"),
    ("046", "mobile-channel-videos.continuation.json", "mobile channel Videos continuation"),
]

# ==============================================================================
# JSON: what is dropped to shrink
# ==============================================================================

# Removed outright wherever they occur. None of them is on the path from a
# page root to a feed item, and none is read by feed.py.
DROP_KEYS = {
    # page chrome and side data
    "topbar", "frameworkUpdates", "engagementPanels", "playerOverlays", "pageVisualEffects", "overlay",
    "cinematicContainerRenderer", "survey", "sidebar",
    # per-item interaction affordances
    "menu", "menuOnTap", "menuButton", "menuOnTapA11yLabel", "overflowMenuOnTap", "themedPalette",
    "inlinePlaybackEndpoint", "inlinePlayerData", "itemPlayback", "richThumbnail", "lottieData",
    "expandableMetadata", "searchVideoResultEntityKey", "showActionMenu", "unifiedSharePanelRenderer",
    "channelThumbnailSupportedRenderers", "thumbnailHoverOverlayToggleActionsViewModel",
    "watchEndpointSupportedOnesieConfig", "subscribeButton", "signInEndpoint",
    # comment teasers and the schema.org-style microformat, which embeds
    # top comments (third-party names and text; not a feed)
    "teasers", "commentsEntryPointHeaderRenderer", "microformatDataRenderer",
    # logging
    "loggingDirectives", "loggingContext",
    # player response: streams, tracking, ads, captions, storyboards
    "streamingData", "playbackTracking", "captions", "storyboards", "playerConfig", "adPlacements",
    "playerAds", "adSlots", "annotations", "attestation", "cards", "messages", "heartbeatParams",
    "playerSettingsMenuData", "adBreakHeartbeatParams",
}

# Entries of these arrays that are dropped by renderer type (hover buttons,
# "now playing" markers); the timestamp overlay and badges stay.
DROP_ARRAY_ENTRIES = {
    "thumbnailOverlayToggleButtonRenderer", "thumbnailOverlayNowPlayingRenderer",
    "thumbnailOverlayLoadingPreviewRenderer", "thumbnailHoverOverlayToggleActionsViewModel",
    "animatedThumbnailOverlayViewModel", "thumbnailOverlayHoverTextRenderer", "thumbnailOverlayInlineUnplayableRenderer",
}

# ==============================================================================
# JSON: what is neutralised because it is tied to the session
# ==============================================================================

# Replaced by a placeholder of the same JSON type.
SCRUB_KEYS = {
    "clickTrackingParams", "trackingParams", "trackingParam", "visitorData", "feedbackToken", "continueAction",
    "sequenceParams", "playerParams", "params", "serializedSlotAdServingDataEntry", "serializedAdServingDataEntry",
    "slotId", "layoutId", "responseId", "adSlotLoggingData", "adLayoutLoggingData", "ustreamerConfig", "csn",
    "rootVe_", "token", "continuationToken", "nextPageToken", "contextParams", "entityKey", "eventId", "ei",
    "serializedShareEntity", "dismissalToken", "impressionEndpoints", "animationActivationEntityKey",
    "videoSessionId", "cpn", "obfuscatedData", "botguardData", "offlineability", "playerResponseToken",
}
PLACEHOLDER = "SCRUBBED"

# Long opaque strings (protobuf blobs in base64) are scrubbed wherever they
# are, whatever the key: they may embed the visitor id or session.
OPAQUE_RE = re.compile(r"^[A-Za-z0-9_\-+/=%.]{60,}$")

TOKEN_KEYS = {"token", "continuationToken", "nextPageToken"}


def scrub_url(u):
    """Drop query and fragment from YouTube image/stream URLs: the query
    carries signatures (`rs=`, `sqp=`), expiries and, for googlevideo, the
    client IP. Avatar and stream paths are opaque, so they become fixed."""
    if u.startswith("//"):
        u = "https:" + u
    try:
        parts = urlsplit(u)
    except ValueError:
        return PLACEHOLDER
    host = parts.netloc
    if host.endswith("googlevideo.com"):
        return "https://redirector.googlevideo.com/videoplayback"
    if host.endswith("ggpht.com") or host.endswith("googleusercontent.com"):
        return "https://yt3.ggpht.com/avatar"
    if host.endswith("ytimg.com") or host.endswith("gstatic.com"):
        return f"https://{host}{parts.path}"
    if host.endswith("youtube.com") and parts.path.startswith(("/api/", "/pagead/", "/ptracking", "/youtubei/")):
        return f"https://{host}{parts.path}"
    if host.endswith(("doubleclick.net", "googleadservices.com", "googlesyndication.com", "google.com")):
        return f"https://{host}/"
    if parts.query:
        # Outbound links (`/redirect?...&redir_token=...`) and watch URLs
        # carry per-session tokens; keep the parameters that say where to go.
        kept = [kv for kv in parts.query.split("&")
                if kv.split("=", 1)[0] not in {"redir_token", "ei", "ip", "sig", "signature", "expire",
                                               "sparams", "lsig", "cpn", "pp", "si", "feature"}]
        return f"{parts.scheme}://{host}{parts.path}" + (f"?{'&'.join(kept)}" if kept else "")
    return u


def scrub_json(node, key=None):
    """Return a scrubbed copy of a JSON value."""
    if isinstance(node, dict):
        out = {}
        for k, v in node.items():
            if k in DROP_KEYS:
                continue
            if k == "responseContext":
                # A parser needs nothing from here; keep only the logged-out flag.
                out[k] = {"mainAppWebResponseContext": {"loggedOut": True}}
                continue
            if k == "serviceTrackingParams":
                out[k] = []
                continue
            if k == "adSlotRenderer":
                out[k] = shrink_ad(v)
                continue
            # `*Params` strings (likeParams, removeLikeParams, ...) and the
            # chip-bar `continuation` are serialised protobufs that can
            # carry timestamps or session state.
            if k in SCRUB_KEYS or (isinstance(v, str) and (k.endswith("Params") or k == "continuation")):
                out[k] = placeholder_like(v, k)
                continue
            out[k] = scrub_json(v, k)
        return out
    if isinstance(node, list):
        kept = []
        for v in node:
            if isinstance(v, dict) and len(v) == 1 and next(iter(v)) in DROP_ARRAY_ENTRIES:
                continue
            kept.append(scrub_json(v, key))
        return kept
    if isinstance(node, str):
        if re.match(r"^(https?:)?//", node):
            return scrub_url(node)
        if OPAQUE_RE.match(node) and not node.startswith(("UC", "PL", "VL", "RD", "UU")):
            return PLACEHOLDER
        if re.search(r"[?&]ip=", node):
            return PLACEHOLDER
        return node
    return node


def placeholder_like(v, key):
    if isinstance(v, str):
        return "CONTINUATION_TOKEN" if key in TOKEN_KEYS else PLACEHOLDER
    if isinstance(v, bool):
        return False
    if isinstance(v, (int, float)):
        return 0
    if isinstance(v, list):
        return []
    if isinstance(v, dict):
        return {}
    return None


def shrink_ad(ad):
    """An ad keeps its slot (and so its position in the feed) and the name
    of its layout, which is how a filter would recognise it; its creative,
    landing URLs and serving blobs go."""
    meta = ad.get("adSlotMetadata", {})
    layout = feed.dig(ad, "fulfillmentContent", "fulfilledLayout") or {}
    shrunk_layout = {}
    for lk, lv in layout.items():
        rc = lv.get("renderingContent", {}) if isinstance(lv, dict) else {}
        shrunk_layout[lk] = {
            "adLayoutMetadata": {"layoutType": feed.dig(lv, "adLayoutMetadata", "layoutType")},
            "renderingContent": {rk: {} for rk in rc},
        }
    return {
        "adSlotMetadata": {"slotId": PLACEHOLDER, "slotType": meta.get("slotType"),
                           "slotPhysicalPosition": meta.get("slotPhysicalPosition")},
        "fulfillmentContent": {"fulfilledLayout": shrunk_layout},
    }


# Player responses: keep the facts about the current video (a filter might
# want them) and the endscreen if present; everything else goes.
def shrink_player(p):
    vd = p.get("videoDetails", {})
    mf = feed.dig(p, "microformat", "playerMicroformatRenderer") or {}
    out = {
        "responseContext": {},
        "playabilityStatus": {"status": feed.dig(p, "playabilityStatus", "status")},
        "videoDetails": {k: vd[k] for k in ("videoId", "title", "lengthSeconds", "channelId", "author",
                                             "viewCount", "isLiveContent", "isPrivate") if k in vd},
        "microformat": {"playerMicroformatRenderer": {k: mf[k] for k in (
            "title", "lengthSeconds", "ownerChannelName", "externalChannelId", "viewCount", "category",
            "publishDate", "uploadDate", "isFamilySafe", "isShortsEligible") if k in mf}},
    }
    if "shortDescription" in vd:
        out["videoDetails"]["shortDescription"] = vd["shortDescription"][:300]
    if "endscreen" in p:
        out["endscreen"] = p["endscreen"]
    return scrub_json(out)


# ==============================================================================
# HTML
# ==============================================================================

def scrub_js_text(js):
    """Scrub the serverContract script, which is JS, not JSON: its
    `ytCommand` object carries clickTrackingParams and playerParams."""
    js = re.sub(r'"(clickTrackingParams|playerParams|params)":"[^"]*"', r'"\1":"%s"' % PLACEHOLDER, js)
    js = re.sub(r"\\u0026pp=[A-Za-z0-9_%\-]+", "", js)
    return js


def scrub_html(html, name):
    payloads = {p["script"]: p for p in ytlib.find_payloads(html)}
    out = []
    pos = 0
    # Walk every <script> and <style>; keep markup between them verbatim.
    for m in re.finditer(r"<(script|style)\b[^>]*>.*?</\1>", html, flags=re.S):
        out.append(html[pos:m.start()])
        pos = m.end()
        tag = m.group(0)
        body_start = m.start() + tag.index(">") + 1
        span = (m.start(), m.end() - len("</script>"))
        if m.group(1) == "style":
            continue
        if span in payloads:
            p = payloads[span]
            value = p["value"]
            if value is not None:
                value = shrink_player(value) if p["name"] == "ytInitialPlayerResponse" else scrub_json(value)
            a, b = p["span"]
            new = html[m.start():a] + ytlib.encode_payload(value, p["form"]) + html[b:m.end()]
            out.append(new)
            continue
        body = html[body_start:span[1]]
        if "serverContract" in body:
            out.append(scrub_js_text(tag))
            continue
        # Every other script (ytcfg with INNERTUBE_CONTEXT and visitor data,
        # player bootstrap, CSI timing, polyfills, external bundles) is
        # dropped: none carries feed data.
    out.append(html[pos:])
    s = "".join(out)
    # Per-response CSP nonces; constant so fixtures diff cleanly.
    s = re.sub(r'nonce="[^"]*"', 'nonce="NONCE"', s)
    # Preload/stylesheet links point at versioned bundles; harmless but noisy.
    s = re.sub(r'<link\b[^>]*rel="(preload|stylesheet|modulepreload)"[^>]*>', "", s)
    s = re.sub(r'<link\b[^>]*as="script"[^>]*>', "", s)
    s = re.sub(r'<meta http-equiv="origin-trial"[^>]*>', "", s)
    return s


# ==============================================================================
# Main
# ==============================================================================

def manifest_entry(name, surface, meta, text):
    trees = ytlib.load_text(text)
    items, census = [], {}
    for pname, tree in trees:
        if pname == "ytInitialPlayerResponse":
            continue
        for k, v in feed.census(tree).items():
            census[k] = census.get(k, 0) + v
        items += feed.items_of(tree)
    u = urlsplit(meta["url"])
    hdr = meta["responseHeaders"]
    return {
        "file": name,
        "surface": surface,
        "host": u.netloc,
        "path": u.path,
        "query": u.query,
        "method": meta["method"],
        "status": meta["status"],
        "content_type": hdr.get("content-type"),
        "content_encoding_on_wire": hdr.get("content-encoding"),
        "payloads": [p for p, _ in trees],
        "renderer_counts": census,
        "feed_items": len(items),
        "items": [{k: it.get(k) for k in ("type", "video_id", "content_id", "title", "channel", "channel_id",
                                           "duration", "views", "published", "badges", "owner_badges", "is_short",
                                           "path") if it.get(k) not in (None, [])}
                  for it in items],
    }


def main():
    os.makedirs(OUT, exist_ok=True)
    manifest = []
    for n, name, surface in FIXTURES:
        meta = json.load(open(os.path.join(RAW, f"{n}.meta.json")))
        text = open(os.path.join(RAW, f"{n}.body"), "rb").read().decode("utf-8")
        if name.endswith(".html"):
            out = scrub_html(text, name)
        else:
            value = json.loads(text)
            value = shrink_player(value) if "/player" in meta["url"] else scrub_json(value)
            out = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as fh:
            fh.write(out)
        entry = manifest_entry(name, surface, meta, out)
        entry["bytes"] = len(out.encode("utf-8"))
        manifest.append(entry)
        print(f"{name:48s} {entry['bytes']:>8d} B  items={entry['feed_items']}")
    with open(os.path.join(OUT, "MANIFEST.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    total = sum(e["bytes"] for e in manifest)
    print(f"total {total} B")


if __name__ == "__main__":
    main()
