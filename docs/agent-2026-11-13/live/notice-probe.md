# Notice probe: what YouTube's own client draws (2026-11-16)

The live check that `youtube.md`, "How a sentence gets into YouTube's
page", asks for before the code. No proxy and no plugin: `notice-probe.mjs`
(beside this note) has Playwright's `page.route` fetch YouTube's real
responses, insert the candidates at the head of the first item list,
re-serialise, and hand the page the result; then it looks for the sentence
in the rendered DOM (visible, with a box). Headless Playwright Chromium,
logged out, egress proxy unset, `en-US`; YouTube placed the session in
`CA`. No consent wall, no bot check. About 20 page loads in all.

Every candidate went into the same response with its own tag
(`… [doc:msg-simple]`), so one load tried them all; the made-up renderer
and the chosen shape each had loads of their own.

## Result

drawn = a visible line of text; ignored = not in the DOM, results intact;
n/a = no place for it in that response.

| candidate | desktop search: doc / cont / typed search | watch-next: doc / `/next` | mobile search: doc / cont |
|---|---|---|---|
| `messageRenderer` (`simpleText`) | drawn / drawn / drawn | drawn / drawn | drawn / drawn |
| `messageRenderer` (`runs`) | drawn / drawn / drawn | drawn / drawn | drawn / drawn |
| own `itemSectionRenderer` holding a `messageRenderer` | drawn / drawn / drawn | drawn / n/a | drawn / drawn |
| `backgroundPromoRenderer` | drawn ×3 | drawn / drawn | drawn / drawn |
| `infoPanelContainerRenderer` | drawn ×3 | drawn / drawn | drawn / drawn |
| `clarificationRenderer` | drawn ×3 | drawn / drawn | **ignored** / **ignored** |
| `showingResultsForRenderer` | drawn ×3 | drawn / drawn | **ignored** / **ignored** |
| `witmNoticeRendererThatDoesNotExist` | ignored ×3 | ignored / ignored | ignored / ignored |

No surface broke. Desktop draws with `ytd-message-renderer`, mobile with
`ytm-message-renderer`.

**The shape to use: `messageRenderer`**, the first candidate, which draws
on every surface. It renders as one centred grey line (`shots/`):

    {"messageRenderer":{"text":{"simpleText":"ytfilter is off: icanhaz is not reachable."}}}

Inserted at index 0 of the list that holds the items:

| response | where it was inserted (JSON path) |
|---|---|
| desktop search document (`ytInitialData`) | `contents.twoColumnSearchResultsRenderer.primaryContents.sectionListRenderer.contents[0].itemSectionRenderer.contents[0]` |
| desktop typed search (`youtubei/v1/search`, carries `contents`) | the same path |
| desktop search continuation | `onResponseReceivedCommands[0].appendContinuationItemsAction.continuationItems[0].itemSectionRenderer.contents[0]` |
| desktop watch document | `contents.twoColumnWatchNextResults.secondaryResults.secondaryResults.results[0].itemSectionRenderer.contents[0]` |
| desktop `/next`, `watch-next-feed` | `onResponseReceivedEndpoints[0].appendContinuationItemsAction.continuationItems[0]` (a flat list of `lockupViewModel`: the entry sits next to them) |
| mobile search document (`ytInitialData`, the `\xHH` string) | `contents.sectionListRenderer.contents[0].itemSectionRenderer.contents[0]` |
| mobile search continuation | as the desktop continuation |

Notes for the code:

- A notice in a continuation is drawn **at the join**, mid-page, where
  that response's items begin (`notice-probe-desktop-continuation.jpg`),
  not at the top of the page. That is where the unfiltered items start.
- `/next` also serves comments (`comments-section`). The probe inserts
  only into lists that hold feed items, so those were left alone.
- Mobile asked for its first continuation without any scroll.
- The mobile document was re-encoded with every character except
  `[A-Za-z0-9 _.,:;-]` as `\xHH`/`\uHHHH`, and the client accepted it.
  On desktop, `</` has to be written as `<\/` inside the literal.
- YouTube's own text-only entries: a misspelt query
  (`sourdouh bred recipie`) gives `showingResultsForRenderer`
  (`showingResultsFor`, `correctedQuery` as `runs`, and the endpoints).
  A nonsense query still returned videos, so there was no "No results
  found" entry to copy. Mobile ignores `showingResultsForRenderer` in
  the injected form, which is one more reason not to use it.

## The rich grid (host review H6-2, 2026-11-17)

A channel's Videos tab (`https://www.youtube.com/@NASA/videos` and
`m.youtube.com`), the document and its first `youtubei/v1/browse`
continuation, logged out (the home feed is empty then); surfaces
`desktop-grid` and `mobile-grid`. The list is
`…tabRenderer.content.richGridRenderer.contents` in the document and
`onResponseReceivedActions[0].appendContinuationItemsAction.continuationItems`
in the continuation, every element a `richItemRenderer` cell.

| candidate, at index 0 of the grid's list | desktop grid: doc / cont | mobile grid: doc / cont |
|---|---|---|
| bare `messageRenderer` | ignored / ignored | ignored / ignored |
| `richItemRenderer.content.messageRenderer` (a cell) | ignored / ignored | ignored / ignored |
| `richSectionRenderer.content.messageRenderer` (a row) | drawn / drawn | **ignored** / **ignored** |
| `richSectionRenderer.content.backgroundPromoRenderer` (title and body) | drawn / drawn | drawn / drawn |
| **`richSectionRenderer.content.backgroundPromoRenderer` (title only)** | drawn / drawn | drawn / drawn |
| `richItemRenderer.content.backgroundPromoRenderer` | ignored / ignored | ignored / ignored |
| `richSectionRenderer.content.itemSectionRenderer` holding a `messageRenderer` | ignored / ignored | ignored / ignored |
| `richSectionRenderer.content.richShelfRenderer` (a title, no contents) | drawn / drawn | ignored / ignored |
| `richSectionRenderer.content.witmNoticeRendererThatDoesNotExist` | ignored / ignored | ignored / ignored |

The grid's shape is therefore a full-width row holding a promo with a
title only:

    {"richSectionRenderer":{"content":{"backgroundPromoRenderer":{"title":{"runs":[{"text":"ytfilter is off: icanhaz is not reachable."}]}}}}}

drawn as a line of text across the grid above the first row of videos
(desktop: grey, centred; mobile: a band with a grey background).
Screenshots: [desktop](../shots/notice-probe-grid-desktop.jpg),
[desktop continuation](../shots/notice-probe-grid-desktop-continuation.jpg),
[mobile](../shots/notice-probe-grid-mobile.jpg),
[mobile continuation](../shots/notice-probe-grid-mobile-continuation.jpg).
The made-up renderer in a row is skipped on all four, results intact
(desktop 31/61 video links, mobile 30/60), no error text, no
`pageerror`. Rerun: `node docs/agent-2026-11-13/live/notice-probe.mjs
desktop-grid all` (or `mobile-grid`, and `grid-promo` or `unknown`).

## The made-up renderer

`{"witmNoticeRendererThatDoesNotExist":{"text":{"runs":[{"text":"…"}]}}}`
at the same paths, on all seven responses. The client skips it: nothing
of it is in the rendered DOM (the only match is the `ytInitialData`
script text on desktop), and the results render in full (desktop search
78/152/77 video links per check, watch 142/162, mobile 30/53). There is
no error overlay and no `pageerror` (no uncaught exception). Console
errors in these runs are network failures only, the same kinds as in the
runs where the notice drew: `401` from `accounts.google.com/ServiceLogin`,
`403` or DNS failures for `googlevideo.com/videoplayback` (headless
previews), and a CORS refusal for `google.com/pagead/1p-user-list`.

## CSP of the search document

`content-security-policy` (enforced) holds three policies:

    script-src 'unsafe-eval' 'self' 'unsafe-inline' https://*.youtube.com https://*.google.com … (host allowlist); report-uri …/allowlist
    require-trusted-types-for 'script'
    base-uri 'self'; object-src 'none'; script-src 'report-sample' 'nonce-…' 'unsafe-inline' 'strict-dynamic' https: http: 'unsafe-eval'; report-uri …/strict

`content-security-policy-report-only`: `img-src` (a long host allowlist,
`blob:`, `data:`) only.

So an injected `<script>` needs the per-response nonce. Any script that
writes HTML or script through DOM sinks is held to Trusted Types. No
`style-src` is enforced, so injected CSS would not have been refused. The
data route meets none of this: no script or markup of ours enters the
page.

## Rerun

    env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
      node docs/agent-2026-11-13/live/notice-probe.mjs desktop-search all
    # surfaces: desktop-search | watch-next | mobile-search | model
    # variants: all | unknown | none | msg-simple | <candidate name>

Records and the raw responses go to `tmp/notice-probe/`, and screenshots
(single-candidate runs only) to `shots/notice-probe-*`. Besides the four the brief
asked for, `notice-probe-watch-next-continuation.png` and
`notice-probe-mobile-continuation.png` show the continuation notices.
