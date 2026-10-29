# Mission 2, stream `links`: the caret over a preview card, the link popover, iframe embeds

Branch `wip/links` (from `11974bb`). Shots in `shots/m2-links-*.png`
(50%, light and dark, 1400 and 1000 wide).

## 1a. The caret across a link preview card

### Problem

The maintainer (Zen, a Firefox): "Down from above and Up from below do
nothing" around a URL on its own line with its preview card.

### Reproduced, and how

The harness (`vitest.firefox.config.ts`, Playwright's Firefox 155) and the
live demo in Firefox (`/work/wt/ff-demo.mjs`, with a profile of this
stream's own under `tmp/`, since the shared `/work/ff-profile` was locked
by another stream's Firefox). A real click at the end of the paragraph
above `https://ogp.me/`, then ↓ ×4 and ↑ ×4 (`tmp/ff-1a.mjs`).

| Step | Chromium, before (the lead's) and after | Firefox, before | Firefox, after |
|---|---|---|---|
| click | paragraph above @110 | paragraph above @110 | paragraph above @110 |
| ↓ 1 | URL line @15 | URL line @15 | URL line @15 |
| ↓ 2 | card (focused) | **URL line @15** | card (focused) |
| ↓ 3 | paragraph below @0 | **URL line @15** | paragraph below @0 |
| ↓ 4 | paragraph below @84 | **URL line @15** | paragraph below @84 |
| ↑ 1 | paragraph below @0 | paragraph above | paragraph below @0 |
| ↑ 2 | card | paragraph above | card |
| ↑ 3 | URL line @15 | (elsewhere) | URL line @15 |
| ↑ 4 | paragraph above @103 | | paragraph above @103 |

The harness, with `rich-embeds.ts` and `link-preview/extension.ts` as on
`agent/editor-2026-10-26` (a repro test writing each step to `tmp/`; the
first "before" file kept was a copy of the after-state, regenerated for the
review), Firefox: ↓1 URL line @20, ↓2–↓4 **URL line @20** (stuck), ↑1–↑4
the paragraph above; a click at the start of the paragraph below, then ↑:
**still there @0**. Chromium on the same code: ↓2 the card (`A`), ↓3 the
paragraph below, ↑ from below into the card. After the fix both engines:
↓2 the card (`SPAN`), ↓3 below @0, ↑1 the card, ↑2 the URL line @38, ↑
from below the card. The player cards (D's) worked in Firefox
before: only the preview card failed.

### Cause

Firefox will not focus an `<a>` anywhere inside an editing host: with or
without `href`, inside `contenteditable="false"` or not (a probe in both
engines: `<a href tabindex=0>` false, `<span tabindex=0>` true, `<button>`
true; Chromium focuses all of them). The card's target was an `<a>`; the
seam's key handler called `focus()` and took the key anyway, so the
caret neither moved natively nor entered the card.

### Fix

- The card's target is a `span[role="link"][tabindex="0"]` (class
  unchanged, `data-href`), in the note, floating and in the popover. Enter
  and the middle button follow it (`followHref`), as the click does. What
  is lost: the browser's own link gestures (its context menu's "copy
  link"). Weighed against: a wrapper span focusable around a non-focusable
  `<a>` (nested link roles), or `handleKeyDown` placing a TextSelection
  "in" the card (the card is a widget, no position to stand at).
- `enterCard` in `rich-embeds.ts` takes the arrow only when
  `document.activeElement` is then the card; an engine refusing the focus
  gets the native move instead of a dead key.

### Verified

`extensions/own-line-keys.test.ts`, real clicks and arrows, for a preview
card and a player card: ↓ above → URL line → card → below and ↑ back,
the card's box between the URL's line and the block below, ↑ from the
start of the block below into the card, the note's two ends, Enter on the
card (`window.open` spied). Chromium 5/5, Firefox 5/5; on the old code
Firefox fails 3 of them. In the demo, both engines as in the table.

## 1b. The link popover

### Before

`shots/m2-links-before-popover-*`: the input, "Save", "Remove", and a
fourth button lent by the link preview ("Preview", "Hide preview" or "Show
preview").

### Built (the lead's decision)

`ui/link-popover.ts`, `extensions/link-menu.ts`, the seam in
`link-preview/extension.ts` (`popoverPreview`):

- The input, a × inside its right end (clears the target; `tabindex=-1`,
  the pointer's), and one check glyph `aria-label="Apply"`, a submit:
  muted (`is-muted`, `aria-disabled="true"`) while the input says what
  the link says; Enter submits either way. Not `disabled`: a form whose
  default button is disabled does not submit on Enter.
- An empty target is no link: applying it removes the link (text kept);
  Backspace or Delete with the input **already** empty removes it and
  closes the popover. The emptiness is read on `keydown`, before the key
  acts, so the press that empties it only edits (a one-character URL takes
  two presses).
- No "Hide preview" (the card's × in the note does that) and no "Preview"
  row: the preview is in the popover.
- The preview: the same `card()` (`is-in-popover`: the popover's width,
  64px rows, an 88px image) under the input, when a host gives
  `linkPreview` and the note does not show that card already (a link in
  prose; an own-line URL marked `{.nopreview}`; an own-line URL whose
  card the reader's `linkPreviews.cards` hides). It follows the input
  after a 400ms rest (`PREVIEW_DEBOUNCE_MS`), through the cache
  (`peek`, then `request`), the old card kept while the new one loads; no
  fetch for a provider's URL; the popover re-placed when it grows.
- For an own-line URL marked plain, a pin glyph at the card's corner ("Show
  in note"; the × of the note's card, mirrored) takes the marker away; the
  popover then stays shut while the caret is in that link (as after
  Escape), or it would reopen over the card it just put back.
- Tab: input → Apply → the card → the pin. Escape cancels, from the card
  too (the card handles Escape only when given `onEscape`).
- The popover is 320px wide (under tippy's 350 cap).

Decisions:

- **A setting `linkPreviews.popover`** (default on), since showing the
  card there is a reader's choice like `hover`. A note's `previews: false`
  stops it; a link's `{.nopreview}` does not (the popover is where that
  card is seen and put back), so opening the popover on a marked link
  fetches its preview: a request made on the reader's click.
- A URL typed and paused on is fetched; a host answering null for a
  half-typed URL caches that for a day, as for any URL.

### Verified

`link-menu.test.ts` (Chromium 11/11, Firefox 10/11, the 11th a
pre-existing synthetic-paste test): the glyph, its muted state, the ×'s
box inside the input's right end, the width ≤ 350, Tab to Apply; Enter
applies an edit; Escape cancels it; Apply clicked; the × then Apply
removes; select-all + Backspace edits only, the next Backspace removes and
closes and the note has the focus; a one-character URL needs two presses
(Backspace then Delete). `link-preview.test.ts` (Chromium and Firefox
33/33): the card in the popover under the input, inside it, the popover
on its link's side and on screen; the input followed after the pause,
one fetch for the typed URL and none for its prefixes, the card gone for
a page with none, the cache answering a URL again, no fetch for a YouTube
URL; Tab order and Enter on the pin; Escape from the card; `previews:
false`, `linkPreviews.popover` off and no host: no card, no fetch; the
pin on a marked URL puts the card back. `selection-menu.test.ts` updated.
In the demo, Chromium and Firefox (`tmp/ff-1b.mjs`): the card shown, a
GitHub URL typed and previewed, two Backspaces remove the link.

Shots: `m2-links-after-popover-inline-*` (the card under the input over
the sentence's link; the ✓ muted), `m2-links-after-popover-ownline-*`
(the own-line URL: its card is the note's, the popover holds only the
input). Looked at all eight: within the column at 1000, legible in dark.

## 1c. iframe embeds

### The Markdown form (decided by the lead)

`![title](provider-url)` is "the embed form": D's image syntax, the alt
as the card's title. A bare provider URL on its own line stays the
implicit form. No other syntax: raw HTML stays off, no `<iframe>` is ever
written into a note. Round trips byte for byte (`embed-command.test.ts`:
`![](spotify)`, `![A song](spotify)`, the bare URL, a URL in a sentence,
a Loom embed; D's set in `rich-embeds.test.ts` stays green).

### `/embed`

"Embed", "A player or page from YouTube, Spotify, Vimeo, SoundCloud…
loaded when pressed". **A prompt under the caret** (the link popover's
input and Apply glyph, `extensions/embed-command.ts`), not an empty
`![]()` in the note: an empty image is an atom with nothing to type into,
and it would be saved if left; the prompt writes nothing until Enter and
Escape leaves the note as it was. Enter:

| Given | Becomes |
|---|---|
| a provider's URL | `![](url)`, drawn as its card |
| `<iframe … src="…">` a provider knows | `![](canonical url)` |
| `<iframe>` from an unknown host | refused: "No player is known for tracker.example: nothing embedded." (the prompt stays) |
| any other `http(s)` URL | the URL on its own line, a bare link (E's card's place) |
| anything else | "Paste a link (https://…) or a platform’s embed code." |

In an empty paragraph it fills it; in one with text it becomes a
paragraph of its own there. A snippet pasted into the note
(`markdown-paste.ts`) is mapped the same way; an unknown one opens the
prompt with the snippet and its notice (refused, and said why, rather
than pasted as text or dropped silently).

### Providers

Each `match` is pure, from the URL alone. New `canonical(match)`: the URL
a note keeps for a match read from a player's address; `embedSnippet`
maps an `<iframe>`'s `src` through it.

| Provider | URLs | Player | Shape | Embed `src` read back |
|---|---|---|---|---|
| YouTube | as before | `youtube-nocookie.com/embed/ID` | 16:9 | `youtube.com/embed/ID`, `youtube-nocookie.com/embed/ID` → `watch?v=ID` (`&t=` kept) |
| Vimeo | as before | `player.vimeo.com/video/ID` | 16:9 | `player.vimeo.com/video/ID?h=` → `vimeo.com/ID/hash` |
| **Spotify** | `open.spotify.com/[intl-xx/]{track,album,playlist,episode,show,artist}/ID` | `open.spotify.com/embed/<kind>/ID` | 152px track/episode, 352px lists | `open.spotify.com/embed/…` → `open.spotify.com/<kind>/ID` |
| SoundCloud | as before | `w.soundcloud.com/player/?url=` | 166/450px | the page in `url=` → the page; an API URL (`api.soundcloud.com/tracks/N`, names no page) → the widget's address kept |
| Bandcamp | as before | as before | 120px | the `EmbeddedPlayer` URL itself |
| **Apple Music** | `music.apple.com/<cc>/{album,playlist,song,music-video}/…` | `embed.music.apple.com/…` | 175px a song, 450px a list | → `music.apple.com/…` |
| CodePen | as before | `codepen.io/<user>/embed/ID` | 420px | → `codepen.io/<user>/pen/ID` |
| **Loom** | `loom.com/share/ID` | `loom.com/embed/ID` | 16:9 | → `loom.com/share/ID` |
| **Figma** | `figma.com/{file,design,proto,board}/KEY/…` | `figma.com/embed?embed_host=ezco&url=…` | 450px | the `url=` → it |
| PDF | as before | opens a tab | | |

Spotify's frame: `allow="autoplay; clipboard-write; encrypted-media;
fullscreen; picture-in-picture"`, sandbox as YouTube's (scripts,
same-origin, presentation, popups). Without a Spotify login in the frame
(credentialless) it plays 30-second previews: Spotify's rule.
**Twitch is left out**: its player needs `parent=<the embedding page's
domain>`, which only a host knows (a host can add it as its own
provider). Apple Music's `allow-popups-to-escape-sandbox` lets its "Open
in Music" link work.

On the way: a fixed-height player's frame was 2px short (the loaded box's
border came out of it); Spotify at 150px picks its mini layout. The
border now goes on top (`calc(Npx + 2px)`), for every fixed-height
provider (SoundCloud's 166 too); tested with a local provider.

`fetchSoon` still skips provider URLs (`playerCase` first): tested with a
host whose fetch is recorded, a Spotify URL, a Loom `![](…)` and a page:
one fetch, the page's, and its preview card drawn.

### The demo

`embedsNote` (`src/example.ts`): a Spotify track on its own line, the
explicit form (`![Big Buck Bunny, the trailer](youtube…)`), and a line on
`/embed`. README: "Provider embeds" row (the forms, the command, the
mapping), "Embeds: the providers" (the list, why not Twitch,
`canonical`), "Link previews" (the popover).

### Verified

`embed-command.test.ts` (Chromium 39/39; Firefox 37/39, the two
synthetic pastes): each new provider's match, `src`, shape, sandbox; URLs
that are not players; nine snippets mapped (YouTube both hosts, Spotify,
Vimeo with `&amp;`, SoundCloud page and API, Apple Music, Loom, CodePen),
an unknown host refused, a wrapped iframe not taken; round trips; Spotify
as a card with no request to any provider; `/embed` typed with real keys:
the prompt under the caret, a Spotify URL → `![](url)` and its card, an
iframe typed → the YouTube URL, a page URL → a bare line, an unknown
snippet and plain words refused with their lines and nothing written,
Escape back to the note; a pasted known snippet → `![](…)`, an unknown one
→ nothing pasted and the prompt says why; the fixed height. 
`visible.test.ts`: the popover's input, ×, Apply, card, image and pin;
the prompt's input, Apply and notice.

Shots: `m2-links-after-embeds-*` (the Spotify card, the explicit form's
card titled by its alt, the `/embed` line), `m2-links-after-embed-prompt-
{open,refused,inserted}-*` (typed for real in the demo: the prompt under
the new line, the refusal's muted line, the Spotify album's card after
Enter), `m2-links-after-pressed-spotify-1400` (pressed, through the proxy:
Spotify's compact player filling its 152px). "Before" for the embeds is
D's `d-rest-*`.

## Out of scope, open

- Firefox: a pasted snippet is verified in Chromium only (the harness's
  synthetic `ClipboardEvent` carries no data in Firefox; SESSION.md).
- In the demo in Firefox, code blocks' late file reads move the note's
  caret (`ezcoFileRead` transactions set the selection): an edit in the
  link popover made in those first seconds acts on no link. Not this
  stream's; in SESSION.md with the other findings.
- The floating hover card and Tab's card for inline links are unchanged.

## Gates

- `pnpm typecheck`, `pnpm build` (markdown-editor): pass.
- Whole `pnpm test:run` (Chromium): 69 files passed, 2 skipped; 910
  tests passed, 5 expected fails, 135 skipped; the Node route suite 5/5.
  An earlier full run failed `rich-embeds` "asks a case added after the
  player's" once under load (passes alone, the known flake) and
  `selection-menu`'s Link test (it still asked for "Save"; updated).
  The shared surface suites (`layout`, `list-alignment`, `codeblock`,
  `comment-margin`, `rail`, `nav-layout`, `visible`) are in that run.
- Firefox (`vitest.firefox.config.ts --no-file-parallelism`) over
  `link-preview`, `rich-embeds`, `visible`, `link-menu`, `own-line-keys`,
  `embed-command`, `embed`, `image`, `slash-commands`, `selection-menu`:
  161/172. The 11: 4 `rich-embeds` frame loads and 1 `selection-menu`
  arrows test, failing at `11974bb` too; 5 synthetic pastes (1
  `link-menu`, 2 `image` from before, 2 new in `embed-command`); and
  `link-preview`'s × test, whose hover timed out under the run's load
  (3/3 alone). At `11974bb` the same Firefox run of `link-preview` and
  `selection-menu` failed the keyboard test of 1a and the Link test too.

## What the review changed

1. **↑ over stacked cards.** With two own-line URLs one under the other,
   ↑ from the lower card went to the lower URL's end, where
   `endOfTextblock('up')` is false (the widget after the text is part of
   the paragraph's lines), so the next ↑ moved natively to the upper URL
   line, over its card. A URL line with its own card now reads "on the
   first line" from the coordinates (`onFirstLine`). Test: stacks of two
   players, a preview card over a player and the reverse, ↑ ×5 from the
   paragraph below (lower card, lower line, upper card, upper line, the
   paragraph above), ↑ from the middle of the lower URL, ↓ back; fails on
   the old rule (3/3), passes in Chromium and Firefox. In the demo
   (`embeds.md`), both engines: Vimeo card → Vimeo line → **YouTube card**
   → YouTube line.
2. **The popover's fetches.** `LinkPreviewHost.popover` added; the popover
   reads `chosen('linkPreviews.popover') ?? host.popover ?? true`, and
   shows and fetches nothing in a note with `previews: false` or without
   a host. A link marked `{.nopreview}` (own-line or in prose) is shown
   from the cache alone; otherwise the popover offers "Preview", which
   fetches on its press (the pin then puts an own-line card back). A
   plain click on a link the writer marked plain fetches nothing.
   Unmarked links fetch as before. Tests: host `popover: false` (no card,
   no fetch) and the reader's "on" over it; host `cards: false, hover:
   false` with two marked links clicked: zero fetches; a marked link:
   "Preview" shown, no fetch until it is pressed, then the card and pin;
   a marked link already cached shown at once. README's "turned off"
   list and eznote's README say what the popover does.
3. **A real `<a>` outside the note.** The floating card and the popover's
   card are `<a href rel="noopener noreferrer nofollow">` again (appended
   to the body, outside the editing host, where Firefox focuses an
   `<a>`); only the note's card is the `span[role=link]`. Tests: the
   popover's card is an `A` with its `href`, the note's a `SPAN`; Enter
   on the floating card (Tab-opened) calls `window.open` once.
4. **Malformed escapes.** Figma's label and the PDF provider's name decode
   through a guard (`decoded`): `…/My-%E0%A4%A` no longer throws out of
   `matchProvider`. Tests: both providers' match, and a note with such a
   Figma `![](…)` drawing its card.
5. **IME.** The empty-input Backspace/Delete removal is skipped while
   `isComposing` (test: a composing Backspace keydown on the empty input
   leaves the link; no real IME in the harness).
6. **README / `/embed` in a list.** The snippet mapping lists Figma and
   Bandcamp (and both are tested). `/embed` at the end of a list item's
   text now puts the embed in the item (a paragraph after the item's
   text; it went after the list), at the start before the text, in the
   middle between the halves. Tests: a list item, a sentence's middle.
7. **SESSION.md** gains the review's four findings. A web `<iframe src>`
   of a `.pdf` on an unknown host becomes `![](…)`: the PDF provider's
   card, which opens a tab and never frames it (accepted as is).

Gates after the review: `pnpm typecheck` and `pnpm build` pass; the
whole `pnpm test:run` (Chromium) 69 files passed, 2 skipped, 923 tests
passed, 5 expected fails, 135 skipped, and the Node route suite 5/5.
Firefox (`--no-file-parallelism`, the same ten suites as above): 174/185;
the 11 the same as before the review (4 `rich-embeds` frame loads and the
`selection-menu` arrows test, failing on the base too; 5 synthetic
pastes; `link-preview`'s × hover under load, 37/37 when that file runs
alone).

