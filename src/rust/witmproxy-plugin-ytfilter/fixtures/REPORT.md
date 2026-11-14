# YouTube feeds, logged out: what a response-rewriting plugin sees

Captured 2026-11-13 with headless Chromium (Playwright), no account, no
proxy, from a VM whose egress YouTube geolocates to Canada. Desktop
(`www.youtube.com`, Chrome 142 Linux UA) and mobile (`m.youtube.com`,
Playwright's Pixel 7 profile).

No consent interstitial appeared on any load (`consent.youtube.com` was
never reached; Canada is outside the EU consent flow). The capture
script would have clicked "Reject all".

## Files

| Path | What |
|---|---|
| `fixtures/*.html`, `fixtures/*.json` | 20 scrubbed fixtures, 1.58 MB together, largest 134 KB |
| `fixtures/MANIFEST.json` | per fixture: surface, host, path, query, method, status, content type, wire encoding, renderer counts, feed-item count, and every item (type, ids, title, channel, duration, views, age, badges, JSON path) |
| `capture.js` | the capture (`node capture.js desktop\|mobile`); writes `raw/` |
| `scrub.py` | `raw/` to `fixtures/` + MANIFEST; deterministic (re-running gives identical bytes) |
| `verify.py` | the scrub check (step 4 below) and a check that every fixture yields the same item sequence as its raw response |
| `feed.py` | reference reader: finds feed items and pulls each field; the paths below are the paths in this code |
| `ytlib.py` | finds and decodes `ytInitialData` / `ytInitialPlayerResponse` in HTML, re-encodes them exactly as YouTube does |
| `explore.py`, `flat.py` | exploration helpers (renderer census; flattened leaf paths of one renderer) |
| `removal-test.js` | real-browser experiment: serve YouTube's pages with items removed, check the page still works |
| `raw/` | unscrubbed captures (cookies, visitor ids). Git-ignored. Never commit. |

All Python is standard library; run with `python3 -I`.

## Request matching

What carries feed items:

| Surface | Request | Response |
|---|---|---|
| home | `GET /` | `text/html; charset=utf-8` |
| search | `GET /results?search_query=…` | HTML |
| search, more | `POST /youtubei/v1/search?prettyPrint=false` | `application/json; charset=UTF-8` |
| watch | `GET /watch?v=…` | HTML |
| watch-next, more (and comments) | `POST /youtubei/v1/next?prettyPrint=false` | JSON |
| channel tab | `GET /@handle/videos` (also `/channel/UC…/videos`, `/c/…`, `/user/…`) | HTML |
| channel tab, more; home, more | `POST /youtubei/v1/browse?prettyPrint=false` | JSON |
| in-app navigation (any of the above without a page load) | the same `youtubei/v1/{browse,search,next}` endpoints | JSON |

Hosts: `www.youtube.com` and `m.youtube.com`. Bare `youtube.com` redirects
to `www.`. Every response came with `content-encoding: br`. The WIT
`content` resource hands plugins a decompressed body, so the plugin never
has to decode brotli. The plugin does have to handle the charset: always
UTF-8 here.

Requests are POSTs with a **gzip-compressed JSON body**
(`\x1f\x8b…`). You do not need to read it: the response tells you which
list it extends (see `targetId` below).

Also seen, but they do not hold feeds: `/youtubei/v1/guide` (sidebar),
`/youtubei/v1/player` (player state; from search hover previews), and
telemetry (`log_event`, `att/get`), which the capture filtered out.

A possible `when` scope:

    (request.host() == 'www.youtube.com' || request.host() == 'm.youtube.com') &&
    ((content.content_type().startsWith('text/html') &&
      (request.path() == '/' || request.path() == '/results' || request.path() == '/watch' ||
       request.path().startsWith('/@') || request.path().startsWith('/channel/') ||
       request.path().startsWith('/c/') || request.path().startsWith('/user/'))) ||
     (content.content_type().startsWith('application/json') &&
      (request.path() == '/youtubei/v1/browse' || request.path() == '/youtubei/v1/search' ||
       request.path() == '/youtubei/v1/next')))

## Transports: where the JSON is

### HTML: desktop (`www.`)

The document is 0.9 to 2.3 MB and has 38 to 48 `<script>` elements. Three
of them matter:

1. `<script nonce="…">var ytInitialData = {…};</script>`: a JSON object
   literal. It is compact, keeps non-ASCII as is, and writes `&` `<` `>` as
   `\u0026` `\u003c` `\u003e`. It is the whole script body, ending in `};`.
   Size: 16 KB (home) to 0.9 MB (watch). It comes after `ytcfg` (about
   770 KB, also inline).
2. Watch pages only: `<script nonce="…">var ytInitialPlayerResponse = {…};var meta = document.createElement('meta'); …</script>`.
   The JSON is **not** the end of the script, so stop at the end of the
   JSON value, not at `;</script>`. It precedes `ytInitialData`.
3. `(function serverContract() {…})(a.ytPageType, a.ytCommand, a.ytInitialData, …)`:
   hands the globals to the app. Leave it alone.

`ytlib.encode_payload` re-serialises (1) byte-identically to YouTube for
every capture. The one exception is heatmap floats in the watch page's
`ytInitialData` (Python prints `0.2619760039976096` where YouTube printed
`…0962`).

### HTML: mobile (`m.`)

`ytInitialData` is a **single-quoted JS string**, not an object:

    var ytInitialData = '\x7b\x22responseContext\x22:\x7b…\x7d';

In it `" { } [ ] = '` are written `\xHH`, `/` is `\/`, a JSON backslash is
`\\`, and non-ASCII is literal. A later script (the serverContract one)
starts `window['ytInitialData'] = JSON.parse(window['ytInitialData']);`.

To rewrite it: find the literal, JS-unescape it, parse, edit, serialise,
re-escape, and put it back in the quotes (`ytlib.decode_js_string` /
`encode_js_string` do the round trip exactly).

`ytInitialPlayerResponse` is `null` in a small script of its own, except
on watch pages, where a second, plain-object assignment follows later.

### `youtubei/v1/*` JSON

A plain JSON object, minified. Feed items sit under
`onResponseReceivedCommands` (search), `onResponseReceivedActions`
(browse), or `onResponseReceivedEndpoints` (next). Search continuations
also repeat the full `header` (filter chips) and `topbar`.

## Per surface: where the feed lists are

Paths are relative to the payload root. `[*]` is any array index. Counts
are for the fixture.

### Desktop search (`/results`; `ytInitialData`)

    contents.twoColumnSearchResultsRenderer.primaryContents.sectionListRenderer.contents[*]
      .itemSectionRenderer.contents[*]      <- the feed
    contents…sectionListRenderer.contents[-1].continuationItemRenderer

`sectionListRenderer.contents` is 1 to 3 `itemSectionRenderer`s followed
by one `continuationItemRenderer`. Each `itemSectionRenderer.contents`
mixes these types:

- `videoRenderer`: 14 to 20 per page
- `gridShelfViewModel`: Shorts shelves, 2 to 3 per page. Its
  `contents[*].shortsLockupViewModel` holds 5 or 20 Shorts. The header is
  `header.sectionHeaderViewModel.headline.content` = "Shorts", or a topic
  such as "Sharpen Kitchen Knives✨".
- `lockupViewModel`: playlists and courses (`contentType`
  `LOCKUP_CONTENT_TYPE_PLAYLIST` / `_COURSE`), 6 for "rust programming
  tutorial"
- `channelRenderer`: one, in a continuation
- `adSlotRenderer`: 0 to 5. Some are bare; some are wrapped in
  `searchPyvRenderer.ads[*]`.

Shorts **also** appear as plain `videoRenderer`s: 2 in the rust results.
Their `navigationEndpoint.reelWatchEndpoint` is present, the
`navigationEndpoint.commandMetadata.webCommandMetadata.url` is
`/shorts/ID`, and the
`thumbnailOverlays[*].thumbnailOverlayTimeStatusRenderer.style` is
`SHORTS`.

`/youtubei/v1/search` continuation:

    onResponseReceivedCommands[*].appendContinuationItemsAction        (targetId "search-feed")
      .continuationItems[*].itemSectionRenderer.contents[*]            <- same mix as above
      .continuationItems[-1].continuationItemRenderer

`onResponseReceivedCommands` also holds an
`adsControlFlowOpportunityReceivedCommand`.

### Desktop watch (`/watch`; `ytInitialData`)

    contents.twoColumnWatchNextResults.secondaryResults.secondaryResults.results[*]
      .itemSectionRenderer.contents[*]      <- watch-next ("related"), targetId "watch-next-feed"

The list holds 1 `adSlotRenderer` first, then 20 `lockupViewModel`
(`LOCKUP_CONTENT_TYPE_VIDEO`), then a `continuationItemRenderer`. The
primary column, `contents.twoColumnWatchNextResults.results.results.contents`,
holds `videoPrimaryInfoRenderer`, `videoSecondaryInfoRenderer` and an
`itemSectionRenderer` (sectionIdentifier `comment-item-section`) holding
only a continuation for comments. Not a feed.

`/youtubei/v1/next` serves **both** related items and comments. Tell
them apart by `targetId`:

    onResponseReceivedEndpoints[*].appendContinuationItemsAction  targetId "watch-next-feed"
      .continuationItems[*].lockupViewModel                       (20, then a continuationItemRenderer)
    onResponseReceivedEndpoints[*].reloadContinuationItemsCommand targetId "comments-section"
      slot RELOAD_CONTINUATION_SLOT_HEADER / _BODY: commentsHeaderRenderer, commentThreadRenderer×20
    onResponseReceivedEndpoints[*].appendContinuationItemsAction  targetId "comments-section"
      .continuationItems[*].commentThreadRenderer

One scroll triggered 3 related continuations and 6 comment continuations.
Comment fixtures were deliberately not kept.

### Desktop channel Videos tab (`/@veritasium/videos`; `ytInitialData`)

    contents.twoColumnBrowseResultsRenderer.tabs[*].tabRenderer      (the tab with selected: true, "Videos")
      .content.richGridRenderer.contents[*].richItemRenderer.content.lockupViewModel   (30)
      .content.richGridRenderer.contents[-1].continuationItemRenderer

`/youtubei/v1/browse` continuation:

    onResponseReceivedActions[*].appendContinuationItemsAction       (targetId = richGridRenderer.targetId, a UUID)
      .continuationItems[*].richItemRenderer.content.lockupViewModel (30, then continuationItemRenderer)

There are no row containers (`richGridRowRenderer` does not occur in any
capture): `richGridRenderer.contents` is a flat list and the client lays
out the rows.

### Home (`/`; desktop and mobile)

Logged out, it is **empty**:

    contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents =
      [ { richSectionRenderer: { content: { feedNudgeRenderer: { title: "Try searching to get started",
          subtitle: "Start watching videos to help us build a feed of videos you'll love." } } } } ]

There is no continuation item, so scrolling fetched nothing (no
`/youtubei/v1/browse`). Mobile has the same nudge plus a
`richSectionRenderer.content.searchBarEntryPointViewModel`, under
`contents.singleColumnBrowseResultsRenderer…`.

### Mobile (`m.youtube.com`)

| Surface | List | Items |
|---|---|---|
| search HTML | `contents.sectionListRenderer.contents[*].itemSectionRenderer.contents[*]` | `videoWithContextRenderer` 19, `gridShelfViewModel` 3 (→ `shortsLockupViewModel` 12); no ads seen |
| search continuation | `onResponseReceivedCommands[*].appendContinuationItemsAction.continuationItems[*].itemSectionRenderer.contents[*]` | `videoWithContextRenderer` 20, `gridShelfViewModel` 2 (8 Shorts) |
| watch HTML | `contents.singleColumnWatchNextResults.results.results.contents[*].itemSectionRenderer.contents[*]` (the section with `sectionIdentifier` `related-items`, `targetId` `watch-next-feed`; the other section holds the comment teaser) | `videoWithContextRenderer` 11, `compactPlaylistRenderer` 1 |
| watch continuation | `onResponseReceivedEndpoints[*].appendContinuationItemsAction.continuationItems[*]` | `videoWithContextRenderer` 12 |
| channel HTML | `contents.singleColumnBrowseResultsRenderer.tabs[*].tabRenderer.content.richGridRenderer.contents[*].richItemRenderer.content` | `compactVideoRenderer` 30 |
| channel continuation | `onResponseReceivedActions[*].appendContinuationItemsAction.continuationItems[*].richItemRenderer.content` | `compactVideoRenderer` 30 |

In mobile search, 19 of 62 `videoWithContextRenderer`s were Shorts
(`navigationEndpoint.reelWatchEndpoint`, TimeStatus style `SHORTS`, no
`publishedTimeText`).

## Field paths per item type

Paths are relative to the renderer object. A text object is
`{simpleText}`, `{runs:[{text}…]}` (join the runs), or `{content}`. No
feed renderer carries a duration in seconds. The only duration is text:
parse `H:MM:SS`, or read the accessibility label ("1 hour, 5 minutes, 56
seconds"). The player response's `videoDetails.lengthSeconds` exists, but
only for the video being watched.

### `videoRenderer` (desktop search): 96 in fixtures

| Field | Path |
|---|---|
| video id | `videoId` (also `navigationEndpoint.watchEndpoint.videoId`, or `.reelWatchEndpoint.videoId` for Shorts) |
| title | `title.runs[*].text` |
| channel name | `ownerText.runs[0].text` (same in `longBylineText`, `shortBylineText`) |
| channel id / handle | `ownerText.runs[0].navigationEndpoint.browseEndpoint.browseId` / `.canonicalBaseUrl` |
| duration | `lengthText.simpleText` "2:27"; `lengthText.accessibility.accessibilityData.label` "2 minutes, 27 seconds"; also `thumbnailOverlays[*].thumbnailOverlayTimeStatusRenderer.text.simpleText`, whose `.style` is `DEFAULT` / `SHORTS` (and `LIVE` for streams) |
| views | `viewCountText.simpleText` "1,964,900 views"; `shortViewCountText.simpleText` "1.9M" |
| published | `publishedTimeText.simpleText` "8y ago" (abbreviated on desktop) |
| badges | `badges[*].metadataBadgeRenderer.{style,label}`: `BADGE_STYLE_TYPE_SIMPLE` "New" / "4K" / "3 products"; `BADGE_STYLE_TYPE_MEDIA` "CC" / "4K"; `BADGE_STYLE_TYPE_YPC` "Fundraiser". No live video showed up in search. |
| verified | `ownerBadges[*].metadataBadgeRenderer.{style: BADGE_STYLE_TYPE_VERIFIED, tooltip: "Verified"}` |
| description snippet | `detailedMetadataSnippets[0].snippetText.runs[*].text` (matched words carry `bold: true`) |
| thumbnail | `thumbnail.thumbnails[*].url` (`i.ytimg.com/vi/ID/hq720.jpg?sqp=…&rs=…`) |

### `lockupViewModel` (desktop watch-next, desktop channel grid, search playlists/courses): 129

Let `M = metadata.lockupMetadataViewModel`,
`rows = M.metadata.contentMetadataViewModel.metadataRows`, and
`T = contentImage.thumbnailViewModel`. For playlists and courses, `T` is
`contentImage.collectionThumbnailViewModel.primaryThumbnail.thumbnailViewModel`.

| Field | Path |
|---|---|
| kind | `contentType`: `LOCKUP_CONTENT_TYPE_VIDEO` / `_PLAYLIST` / `_COURSE` (absent inside ads) |
| video id | `contentId` for videos; for collections `contentId` is the playlist id, and the first video is `rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint.videoId` |
| title | `M.title.content` |
| channel name | `rows[0].metadataParts[0].text.content` (watch-next, search). **Absent on the channel's own grid**, where `rows[0]` is the stats row. |
| channel id | watch-next: `M.image.decoratedAvatarViewModel.rendererContext.commandContext.onTap.innertubeCommand.browseEndpoint.browseId`; search collections: `rows[0].metadataParts[0].text.commandRuns[0].onTap.innertubeCommand.browseEndpoint.browseId`; channel grid: the page's `metadata.channelMetadataRenderer.externalId` |
| verified / artist | `rows[0].metadataParts[0].icon.accessibilityLabel` "Verified" / "Official Artist Channel" |
| views | the stats row (`rows[1]`, or `rows[0]` on the channel grid) `.metadataParts[0].text.content` "195K", with `.accessibilityLabel` "195 thousand views". Live: "13K watching". |
| published | stats row `.metadataParts[1].text.content` "4y ago" (`.accessibilityLabel` "4 years ago") |
| duration | `T.overlays[*].thumbnailBottomOverlayViewModel.badges[*].thumbnailBadgeViewModel.text` "59:20"; `….rendererContext.accessibilityContext.label` "59 minutes, 20 seconds" |
| live | the same badge with `badgeStyle: THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE`, `text: "LIVE"` |
| "New" | `T.overlays[*].thumbnailOverlayBadgeViewModel.thumbnailBadges[*].thumbnailBadgeViewModel` with `text: "New"`, `badgeStyle: THUMBNAIL_OVERLAY_BADGE_STYLE_SPECIAL` |
| collection size | same `thumbnailOverlayBadgeViewModel` path, text "44 videos" / "9 lessons" |
| description | videos: none. Collections: the row whose `lockupContentMetadataRowExtension.contentType` is `METADATA_ROW_CONTENT_TYPE_DESCRIPTION`. |
| thumbnail | `T.image.sources[*].url` |

Desktop watch-next views drop the word "views": the number has a
`leadingIcon` `PLAY_ARROW_OUTLINED`. Use `accessibilityLabel` to tell
views from other counts.

### `shortsLockupViewModel` (inside `gridShelfViewModel.contents[*]`): 125

| Field | Path |
|---|---|
| video id | `onTap.innertubeCommand.reelWatchEndpoint.videoId` (also `entityId` = `shorts-shelf-item-<id>`) |
| title | `overlayMetadata.primaryText.content` |
| views | `overlayMetadata.secondaryText.content` "2M views" |
| channel, published | desktop: absent. Mobile, sometimes: `belowThumbnailMetadata.primaryText.content` / `.secondaryText.content` "8 hours ago" (20 of 125) |
| "New" | `badge.badgeViewModel.badgeText` "New" |
| thumbnail | `thumbnailViewModel.thumbnailViewModel.image.sources[*].url` (nested twice) |
| a11y summary | `accessibilityText` "title, 2 million views - play Short" |

### `videoWithContextRenderer` (mobile search and watch-next): 62

| Field | Path |
|---|---|
| video id | `videoId` |
| title | `headline.runs[0].text` |
| channel / id | `shortBylineText.runs[0].text` / `.navigationEndpoint.browseEndpoint.browseId` |
| duration | `lengthText.runs[0].text`, `lengthText.accessibility.accessibilityData.label` |
| views | `shortViewCountText.runs[0].text` "1.9M views" (no full count) |
| published | `publishedTimeText.runs[0].text` "8 years ago" (absent on Shorts) |
| badges | `badges[*].metadataBadgeRenderer.label` ("New", "4K") |
| Shorts | `navigationEndpoint.reelWatchEndpoint` present; `shouldDisplayAsBigShortsSingleton` sometimes |
| thumbnail | `thumbnail.thumbnails[*].url` |
| snippet | none |

### `compactVideoRenderer` (mobile channel grid, inside `richItemRenderer.content`): 60

Fields: `videoId`, `title.runs[0].text`, `viewCountText.runs[0].text`
"18,654,763 views", `shortViewCountText`, `publishedTimeText.runs[0].text`
"9 days ago", `lengthText.runs[0].text`,
`ownerBadges[*].metadataBadgeRenderer.tooltip`, and
`thumbnail.thumbnails[*].url`. There is no byline: it is the channel's
own page.

### Others

- `channelRenderer` (desktop search): `channelId`, `title.simpleText`.
  Logged out, `videoCountText.simpleText` holds the **subscriber count**
  ("70.5K subscribers") and `subscriberCountText.simpleText` holds the
  **@handle**.
- `compactPlaylistRenderer` (mobile watch-next): `playlistId`,
  `title.runs[0].text`, `shortBylineText.runs[0]`, `videoCountShortText`,
  `navigationEndpoint.watchEndpoint.videoId`.
- `adSlotRenderer`: `adSlotMetadata.slotType` is `SLOT_TYPE_IN_FEED`.
  The layout is
  `fulfillmentContent.fulfilledLayout.inFeedAdLayoutRenderer.renderingContent.<…>`,
  where `<…>` is `compactLandscapeNoButtonLayoutViewModel` (13),
  `videoDisplayCompactButtonGroupLayoutViewModel` (6),
  `videoDisplayCompactCarouselButtonGroupLayoutViewModel` (2), or
  `squareImageLayoutViewModel` (1, watch-next). In the fixtures, ads are
  cut down to these markers.
- `continuationItemRenderer`: `trigger`
  (`CONTINUATION_TRIGGER_ON_ITEM_SHOWN`),
  `continuationEndpoint.commandMetadata.webCommandMetadata.apiUrl`
  (`/youtubei/v1/search|next|browse`), and
  `continuationEndpoint.continuationCommand.{token, request}`. The fixtures
  replace the token with `"CONTINUATION_TOKEN"`. In search it is the last
  element of `sectionListRenderer.contents` (initial page) or of
  `continuationItems` (continuations), a sibling of the `itemSectionRenderer`.
  Elsewhere it is the last element of the item list itself.

Not seen at all in these logged-out captures: `reelShelfRenderer`,
`reelItemRenderer`, `shelfRenderer` ("People also watched" / "For you"),
`richShelfRenderer`, `playlistRenderer`, `gridVideoRenderer`, and
desktop `compactVideoRenderer`. Desktop watch-next and the channel grid
have moved to `lockupViewModel`, so a plugin should still match the old
names but must handle the view-model forms.

## Continuations

| Surface | Wrapper | Action | `targetId` |
|---|---|---|---|
| search | `onResponseReceivedCommands[*]` | `appendContinuationItemsAction.continuationItems` = `[itemSectionRenderer, continuationItemRenderer]` | `search-feed` |
| watch-next | `onResponseReceivedEndpoints[*]` | `appendContinuationItemsAction.continuationItems` = `[lockupViewModel…, continuationItemRenderer]` (mobile: `videoWithContextRenderer…`) | `watch-next-feed` |
| comments (same endpoint) | `onResponseReceivedEndpoints[*]` | first `reloadContinuationItemsCommand` (slots `RELOAD_CONTINUATION_SLOT_HEADER`, `_BODY`), then `appendContinuationItemsAction` | `comments-section` |
| channel grid | `onResponseReceivedActions[*]` | `appendContinuationItemsAction.continuationItems` = `[richItemRenderer…, continuationItemRenderer]` | the `richGridRenderer.targetId` (UUID) |

`reloadContinuationItemsCommand` only showed up for comments here.
Logged-in home and filter-chip changes are known to use it for feeds too.
Handle it the same way as `appendContinuationItemsAction`: it has the
same `continuationItems` array.

## Removing items

What noshorts does: it does **not** touch the JSON. It injects CSS
(`assets/hide.css`: `ytd-reel-shelf-renderer`, `grid-shelf-view-model:has(…shorts…)`,
`ytd-rich-item-renderer:has(a[href^="/shorts/"])`, ad slots, …). It also
injects a same-origin iframe agent that scans rendered DOM items
(`ITEM_SELECTOR` in `src/pages.rs`), posts titles to `/__witm/noshorts/score`,
and sets `display:none` on the bait. Its only server-side actions are
blocking `/shorts/*` and `/youtubei/v1/reel/*`. A JSON-rewriting plugin
would be the first to edit the renderer tree.

Tested in a real browser (`removal-test.js`): live YouTube, responses
rewritten through Playwright interception. Every second video item and
every `gridShelfViewModel` was **removed from its array** in the HTML
`ytInitialData` and in every continuation:

| Page | Removed (initial + continuations) | Removed ids in DOM | Kept ids in DOM | Page errors |
|---|---|---|---|---|
| desktop search "top 10 shocking moments" | 28 videos + 6 Shorts shelves | 0 | all 10 initial; 29 items after scroll | none |
| desktop `@veritasium/videos` | 105 | 0 | all; 105 grid items after scroll | none |

So:

- **Drop the element from the array.** No placeholder, no empty
  `richItemRenderer`, no re-numbering. The rich grid has no rows in the
  JSON and re-flows by itself. `itemSectionRenderer`s with fewer items
  render fine.
- **Keep the trailing `continuationItemRenderer`** and the wrappers
  (`itemSectionRenderer`, `richItemRenderer` around a kept item).
- To drop a Shorts shelf, remove the `gridShelfViewModel` element from
  `itemSectionRenderer.contents`.
- Thinner pages pull continuations sooner. The channel test fetched 6
  continuations in one scroll where the unfiltered page fetched 4. Heavy
  filtering raises the request rate, and an all-removed continuation just
  triggers the next one.
- Stale indices (`shortsLockupViewModel.indexInCollection`,
  `adSlotMetadata.slotPhysicalPosition`) did not matter.
- Not tested: leaving `{}` or an empty `richItemRenderer` in place.
  Avoid it.
- The rewritten desktop HTML was re-serialised with plain
  `JSON.stringify` plus `<` → `\u003c`, and that was enough. Mobile needs
  the `\x` string form back (see Transports).

## Desktop vs mobile

| | desktop `www.` | mobile `m.` |
|---|---|---|
| `ytInitialData` | JSON object literal | `'\x7b…'` JS string, parsed by a later script |
| search item | `videoRenderer` (full view count, snippet, owner badges) | `videoWithContextRenderer` (short count only, no snippet) |
| watch-next item | `lockupViewModel` | `videoWithContextRenderer` |
| channel grid item | `richItemRenderer.content.lockupViewModel` | `richItemRenderer.content.compactVideoRenderer` |
| Shorts in search | `gridShelfViewModel` of `shortsLockupViewModel`, plus some `videoRenderer` with `reelWatchEndpoint` | same shelves (with `belowThumbnailMetadata` channel/age on some), plus many `videoWithContextRenderer` Shorts |
| root containers | `twoColumn{Search,Watch,Browse}Results*` | `sectionListRenderer`, `singleColumn{Watch,Browse}Results*` |
| ads in feed | yes (search, watch-next) | none seen |
| relative times | "8y ago" | "8 years ago" |
| size | HTML 0.9 to 2.3 MB | HTML 0.35 to 1.1 MB |

## Logged-out home, and what to demo on

Home returns only a "Try searching to get started" nudge on both
desktop and mobile, so there is nothing to filter. To demonstrate
filtering logged out, use:

1. **Search results.** About 20 videos plus 2 to 3 Shorts shelves per
   page and per continuation; the query controls the bait level. "top 10
   shocking moments" is rich in all-caps and "SHOCKING" titles.
2. **Watch-next** on any video (20 per page and per continuation).
3. **A channel's Videos tab.** Its titles are from one creator, so it is
   less varied.

## Surprises

- Mobile's `\x`-escaped string form of `ytInitialData` (see above). A
  scanner looking for `ytInitialData = {` misses mobile entirely.
- The desktop watch page's player-response script continues after the
  JSON (`;var meta = …`).
- Huge single text nodes. The search HTML is 1.7 MB with an 860 KB
  `ytInitialData` script, and the watch HTML's is 900 KB. A streaming
  rewriter (lol_html) delivers script text in chunks, so it must buffer
  the whole element before parsing.
- Every feed item's watch endpoint carries
  `watchEndpointSupportedOnesieConfig.html5PlaybackOnesieConfig.commonConfig.url`,
  a googlevideo `initplayback` URL with the **client IP** (`ip=…`) in it.
  `responseContext.serviceTrackingParams[GFEEDBACK].visitor_data` embeds
  the visitor id and the country code.
- `/youtubei/v1/next` mixes related items and comments. Only `targetId`
  separates them.
- Request bodies are gzip.
- Logged-out channel results swap subscriber count and handle into the
  "wrong" fields.
- A hover-preview `/youtubei/v1/player` response carried a
  `clearCookieAction`.
- No `endscreen` in any player response: the watch page's
  `ytInitialPlayerResponse` and the two `/player` calls had none.
  End-screen data apparently arrives later (near the end of playback).
  It was not captured.

## What the fixtures changed (scrub.py)

The structure from the payload root to every feed item is kept: order,
and every field in the tables above.

Dropped:

- page chrome: `topbar`, `frameworkUpdates`, `engagementPanels`,
  `microformatDataRenderer` (it embeds top comments), comment teasers
- per-item `menu`, hover/inline-playback data, `richThumbnail`,
  `expandableMetadata` (chapters), the onesie URLs, toggle/now-playing
  overlays
- logging
- in player responses: everything except `videoDetails` (title, length,
  channel, views, 300-character description) and selected `microformat`
  facts
- all inline scripts except the `ytInitialData`,
  `ytInitialPlayerResponse` and serverContract ones (ytcfg with
  `INNERTUBE_CONTEXT` went), all `<style>`, preload/stylesheet links

Ads keep their slot and layout name only.

Neutralised, with a same-type placeholder (`"SCRUBBED"`,
`"CONTINUATION_TOKEN"`, `"NONCE"`, `{}`, `[]`):

- `clickTrackingParams`, `trackingParams`, `serviceTrackingParams`,
  `visitorData`, continuation tokens
- `*Params` strings, feedback/redirect tokens, ad serving blobs, event
  and response ids, CSP nonces
- any opaque string of 60 characters or more
- `responseContext`, reduced to `{mainAppWebResponseContext:{loggedOut:true}}`

URLs:

- i.ytimg.com: the query (`sqp`, `rs` signatures) is removed
- yt3.ggpht.com: fixed to `https://yt3.ggpht.com/avatar`
- googlevideo: fixed to `https://redirector.googlevideo.com/videoplayback`
- `youtube.com/redirect`: `redir_token` is removed

Fixture HTML parses with Python's `html.parser`. The payloads are in the
exact original form (object literal / `\x` string), so `ytlib.find_payloads`
and a plugin's own scanner both find them.

## Scrub verification (`python3 -I verify.py`: PASS)

- **Session values.** It searched for 5,200 session values from `raw/`:
  - every Set-Cookie value (`VISITOR_INFO1_LIVE`,
    `VISITOR_PRIVACY_METADATA`, `YSC`, `__Secure-YEC`, `__Secure-YNID`,
    `__Secure-ROLLOUT_TOKEN`)
  - all 10 `visitorData` values and the visitor id decoded from them
  - the client IP
  - 73 event/response ids, 20 nonces, and 5,083 tracking params

  It checked each fixture both as stored and with its inline JSON
  decoded. **No match.**
- **Generic markers: none** for any of these:
  - `ip=`, `visitorData`, `VISITOR_INFO`, `Set-Cookie` / `__Secure-`
  - a non-placeholder `trackingParams`, a non-empty
    `serviceTrackingParams`
  - `INNERTUBE_CONTEXT` / API keys, `gl` / `countryCode`
  - googlevideo URLs with a query, signed ytimg URLs
  - any base64 run over 100 characters
- **Item sequences.** Every fixture's item sequence (type, id, title,
  channel, duration, views, age, badges) equals its raw response's.

What remains, and why it is harmless:

- Public data: video and channel ids, channel handles, titles, counts.
- Short base64-ish values under 60 characters: `entityKey`-style keys
  were scrubbed; what is left is enum strings and playlist ids.
- `targetId` / `sectionIdentifier` UUIDs on the channel grid. They are
  per-response layout ids. Nothing ties them to the visitor in what
  remains.
- `availableCountries` lists on the channel page: the whole world, not
  a hint.
- **The results themselves are localised to Canada.** For example, a
  "Nella Cutlery Canada" channel and "#canada" tags turn up in the knife
  search. Removing that would mean removing results. Country-level only.

## Not captured

- A non-empty logged-out home feed: YouTube returns none.
- Shelves of the "People also watched" / `shelfRenderer` /
  `reelShelfRenderer` kind: they never appeared logged out.
- End-screen data.
- Mobile search for the second and third queries, skipped to keep loads
  low. Desktop covers them.
- Live items in search (one live item appeared, in desktop watch-next).
- Comments, captured but not kept as fixtures (third-party names and
  text).

Further `next`, `browse` and comment continuations are in `raw/` but not
fixtures: they add nothing structurally.

Loads made: 6 desktop pages, 4 mobile pages, and 2 more for the removal
experiment. Each had one scroll burst, which fetched 1 to 9
continuations.
