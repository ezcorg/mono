# Mission 3, stream `links`: a preview when its target is edited, removing a player, the caret and an embed

Branch `wip/links` (rebased onto the landed harness, 822c6f4). Items 3,
4 and 6 of the maintainer's report. Shots in `shots/m3-links-*.png` (50%).
"Before" shots are light only (taken before the fix, from the scenarios'
first runs); "after" ones light and dark, Chromium and Firefox.

Every item was reproduced first with the scenario suite
(`scenarios/links.scenario.mjs`: real clicks, `keyboard.type/press`, a
real paste with `navigator.clipboard.writeText` + Ctrl+V, granted in
Chromium and allowed after the click in Firefox; both runs said `paste`),
on the host side only: none of the three is live or shared. The files
were opened through the title bar's search.

## 3. Link previews when the target is edited

### Reproduced (both browsers, same result)

`preview-target-edited` on test.md's `https://ogp.me/`: the card shows; a
click into the link opens the popover (`https://ogp.me/`, no card in it,
the note has it); click into the input, End, Backspace: after the 400 ms
rest the popover shows **a second card of the same page** (fetched as a
new URL); Enter: the line becomes `[https://ogp.me/](https://ogp.me)`
and **the card is gone** (shots `m3-links-3-before-editing-*`,
`-before-applied-*`). `preview-hidden-offered-back`: the card hidden by
its × (`[https://ogp.me/]{.nopreview}`), the popover shows the cached card
with its pin "Show in note"; one Backspace in the input and **the pin is
gone** (`-before-pin-editing-*`).

### Cause

- Apply only changed the mark's `href`; the text stayed `https://ogp.me/`.
  A paragraph is "a URL on its own line" only while its link's text is
  its target (`ownLineUrl`), so the line became a link in prose: no card.
- The popover compared the input to the link with `===`, so
  `https://ogp.me` was "another URL": a card of its own (the cache key
  only dropped the fragment), and no pin (the pin was offered only while
  the input said exactly the link's href).

### Fix

- `previewKey` (`link-preview/key.ts`, no imports so the seam uses it
  too) folds one page's spellings; `samePage(a, b)`. The cache stores
  under the key and fetches the URL as written (less its fragment), so a
  site on `http` alone is still reached.

  | URL | key |
  |---|---|
  | `https://ogp.me/`, `https://ogp.me`, `https://ogp.me/#types` | `https://ogp.me` |
  | `https://ogp.me/docs/` | `https://ogp.me/docs` |
  | `HTTPS://OGP.ME/`, `https://ogp.me:443/`, `http://ogp.me:80/` | `https://ogp.me` |
  | `http://ogp.me/` | `https://ogp.me` (http/https one site: decided) |
  | `https://ogp.me/docs/?a=1#x` | `https://ogp.me/docs?a=1` |
  | `https://user:pw@ogp.me/` | `https://ogp.me` (userinfo folded) |
  | `https://ogp.me/Docs` | kept (path case) |
  | `https://ogp.me/?lang=fr` | `https://ogp.me?lang=fr` (query kept) |
  | `https://www.ogp.me/` | `https://www.ogp.me` (another host) |
  | `https://ogp.me:8443/` | kept (another port) |
  | `mailto:a@b.c`, `not a url#x` | itself, less the fragment |

- `retargetLink` (link-menu.ts), used by Apply: a link whose text is its
  target (bare, `<url>`, `[url](url)`, or text naming the same page) gets
  the new target as its text too, keeping its `form` and its other marks;
  other links keep their text. So the edited line stays a bare URL on its
  own line and keeps its card (from the cache: same key, no fetch).
- `ownLineUrl` also takes `[https://ogp.me/](https://ogp.me)` (text and
  target the same page), so such a line written by hand has its card.
- The popover: the input naming the link's page shows no second card while
  the note shows it; for an own-line URL marked plain the pin stays while
  the target is edited and, pressed, applies the edited target and takes
  the marker away (`pin(href)` gets the input's value).

Alternatives weighed: keeping the text and widening `ownLineUrl` alone
(the note would then say `[https://ogp.me/](https://ogp.me)`, which the
maintainer did not write); counting `www.` as the same host (it is not).
The card is drawn again when the text changes (same key, from the cache;
see SESSION.md for what that means for a loaded player).

### Verified

Scenarios `preview-target-edited`, `preview-hidden-offered-back`: ok in
Chromium and Firefox, light and dark (`m3-links-3-after-editing-*`: no
card in the popover; `-after-applied-*`: `https://ogp.me` with its card;
`-after-pin-editing-*`: the pin while editing). Tests:
`link-preview/key.test.ts` (the table, 16), `link-preview/edited-target.test.ts`
(4, real keys: the exact sequence with no refetch, another page, `<url>`
and a link in prose keeping their form and text, the pin while editing):
Chromium 20/20, Firefox 20/20.

## 4. Removing an auto-inserted player

### Reproduced

`embed-removed`: `https://soundcloud.com/mogotvibez/gangsta-1` pasted on a
new line at the end of embeds.md: its SoundCloud card; hovered: **no
control at all** (`controls: []`); the popover on the link: the input and
Apply only (`m3-links-4-before-card-light-firefox`). Same in Chromium (its
before shot is of a run whose click missed the line, not kept).

### Decisions

- **The marker**: the preview's `{.nopreview}`, already "the link as it
  is, whatever a case would draw" (`markedPlain` stops every own-line
  case, the player's too). One marker to learn for "this link, plain";
  no new syntax to round-trip. The line is written
  `[https://soundcloud.com/…]{.nopreview}` (`bareInSpan`).
- **The ×**: at the card's corner, shown on hover or focus (the preview
  card's ×, same look), only on an own-line URL's card (the auto-embed).
  `![](url)` is the writer's explicit embed: no ×, Delete removes it.
- **A loaded player**: the controls moved off the frame into a bar above
  it (the provider, the label, *Stop*, *Remove*), as a code block's
  window has one. The old × floated over the frame's top-right corner,
  where YouTube and SoundCloud keep their own controls. *Stop* (Escape)
  is the old ×'s job: back to the card.
- **The way back**: the popover on a plain own-line provider URL offers
  *Show player* (link-menu's, so it works without a link preview host),
  which takes the marker away, with the target as edited.

### Verified

Scenario `embed-removed` (both browsers, light and dark): the × on the
hovered card (`m3-links-4-after-card-x-*`), pressed: `[url]{.nopreview}`,
the link kept (`-after-removed-*`); another note and back: still no
player; the popover's *Show player* (`-after-show-player-*`), pressed: the
bare URL and its player; pressed, the bar with Stop and Remove, the
bar's bottom at the frame's top (`-after-loaded-bar-*`), Remove: plain
again; undo; ↓ onto the card, Delete: the line gone. Tests in
`extensions/embed-keys.test.ts` (× → marker → a note read again has no
player → Show player; the loaded bar's controls above the frame, 16:9
kept, Remove; round trips of `[url]{.nopreview}`, in text and with an
id) and `visible.test.ts` (the ×, the bar's parts, *Show player*).

## 6. The caret and an embed

### Reproduced (both browsers)

`caret-and-embed` on embeds.md:

| Step | Seen before |
|---|---|
| ↓ from the paragraph above the YouTube URL | URL line, then the card focused (outlined), then the Vimeo line: worked |
| Backspace / Delete on the focused card | nothing |
| Backspace at the start of the Vimeo line under the player | **joined**: `<https://www.youtube.com/…><https://vimeo.com/…>`, both players gone |
| → at the YouTube URL's end | Chromium: past the card to the Vimeo line; Firefox: **back to the URL's start** |
| ← at the start of the line below | past the card to the URL's end |
| ↓ from the paragraph above `![Big Buck Bunny…](youtube)` | **skipped the embed** to the paragraph below (`m3-links-6-before-explicit-skipped-light-firefox`) |

The last row is the maintainer's report: the demo's titled YouTube embed
is the explicit form, an inline atom alone in its paragraph, which the
browsers' vertical motion steps over.

### Decision (Delete)

An embed is a block to the keys. Every arrow from the blocks beside it
lands on it (an own-line card takes the focus, its accent outline;
`![](url)` alone in its paragraph is a `NodeSelection`, outlined by a new
`.ProseMirror-selectednode` rule), every arrow leaves it, and Backspace or
Delete on it removes **the embed's whole paragraph** (the URL line and its
player, or the `![](…)`), as a selected code block goes; the undo brings
it back. The × is the other removal (the player only, the link kept).
Backspace at the start of the block after an embed, or Delete at the end
of the block before a `![](…)`, selects the embed first (ProseMirror's
rule beside an atom), never joins. Backspace and Delete are asked by
`RichEmbedKeys` (priority 120) ahead of the core keymap; the arrows stay at
the seam's priority, after the menus.

### Verified

Scenario `caret-and-embed` (both browsers, light and dark): ↓↓ onto the
card, Backspace removes the line, undo; ↑ from the Vimeo line onto the
YouTube card; Backspace at the Vimeo line's start selects the card
(`m3-links-6-after-backspace-below-*`), → at the URL's end onto the card
(`-after-right-card-*`), ← back; ↓ onto the explicit embed, selected and
outlined (`-after-explicit-selected-*`), Delete removes it. Tests in
`extensions/embed-keys.test.ts`: → → ← ← around a card, Backspace and
Delete on it with the undo, Backspace below two stacked players, the
explicit embed by ↓ ↑ → ←, Delete and Backspace-twice; Chromium 10/10,
Firefox 10/10. `own-line-keys.test.ts` unchanged and green.

### The COEP finding (Firefox)

The demo served `Cross-Origin-Embedder-Policy: credentialless` and COOP
`same-origin` (vite.config.ts, from the first commits of the package,
copied from codeblock's). Pressing the YouTube card in Firefox: the frame
shows Firefox's "Be careful. Something doesn't look right … Error Code:
NS_ERROR_DOM_COEP_FAILED" (`m3-links-6-coep-before-player-light-firefox`):
YouTube's page sends no COEP, and Firefox has no `<iframe credentialless>`
to let it in (Chromium has, so it played there). Nothing in the demo
needs isolation: no `SharedArrayBuffer` is used by the editor, codeblock,
storage, vault, iroh-web or automerge (the only one in the bundle is
vscode-jsonrpc's optional `SharedArraySenderStrategy`, unused).
**Fixed in the demo's config, not the editor**: the headers are gone;
`crossOriginIsolated` is false; the player plays in Firefox
(`-coep-after-player-light-firefox`, the trailer playing) and Chromium.
For hosts that do isolate themselves the editor now copes:
`playerBlockedHere()` (isolated, no `credentialless` frame) makes a
cross-origin player's card say "This page blocks embedded players: opens
… in a new tab" and open it there (test in `embed-keys.test.ts`, which
takes that branch in Firefox under vitest's COEP). The tests' own COEP
(vitest.config.ts) is kept: it stands for such a host. eznote's,
codeblock's and icanhaz's dev servers still send it (SESSION.md).

## Open

- Two arrows in one event loop turn can skip a card (SESSION.md). The
  critic's case of the same race: Home then Backspace with no gap at the
  start of the line under a player joins the URL lines in Chromium (5/5
  at 0 ms between the keys, 0/5 at 16 ms). A person will not hit it.

## After the critic

- The player's × is a button the keyboard reaches, as the preview card's
  is: Tab from the focused card, Enter (or Space) on it removes the
  player and keeps the link. It was `tabindex=-1`, leaving pressing the
  card (which loads the provider) and Tab to Remove as the only way.
- Backspace or Delete on an embed that is a list item's only content
  removes the item (and a list of that one item), not just the paragraph,
  which left an empty bullet (`- item one\n-  \n- item three`).
- Tests (embed-keys, both engines): Tab to the ×, Enter; Delete in a list
  of three and in a list of one, each undone byte for byte. key.test:
  the userinfo row.
- Gates after: typecheck and build pass; Chromium 244/244 over the
  touched suites (14 files); Firefox 233/244, the 10 known plus
  link-preview's × hover under load (37/37 alone); links scenarios 4/4 in
  each browser.
- The harness's live scenarios ran against this dev server (no COEP):
  `type-both-ways` and `suggest` pass in both browsers, so sharing needs
  no isolation; `share-join` fails on the peer's title bar as in
  m3-harness.md (known, not this stream's).

## Files

`link-preview/key.ts` (new), `link-preview/cache.ts`,
`link-preview/extension.ts`, `extensions/rich-embeds.ts`,
`extensions/link-menu.ts`, `ui/link-popover.ts`, `styles.ts`,
`src/example.ts` (the embeds note's line), `vite.config.ts`; tests
`link-preview/key.test.ts`, `link-preview/edited-target.test.ts`,
`extensions/embed-keys.test.ts`, `visible.test.ts`; scenario
`scenarios/links.scenario.mjs`; README, CLAUDE.md, SESSION.md.

## Gates

- `pnpm typecheck`, `pnpm build`: pass.
- Whole `pnpm test:run` (Chromium): 75 files passed, 4 failed, 2
  skipped; 1032 tests passed, 4 failed, 5 expected fails, 135 skipped.
  The four (`own-line-keys` player ↑, `rich-embeds` keyboard press,
  `live/presence`, `live/suggestions`) pass alone: 56/56 (load flakes; the
  first two are native arrow moves racing `selectionchange` under load).
  The shared-surface suites (`layout`, `list-alignment`, `codeblock`,
  `comment-margin`, `rail`, `nav-layout`, `visible`) passed in that run.
- Firefox (`--no-file-parallelism`) over link-preview (4 files),
  rich-embeds, visible, link-menu, own-line-keys, embed-command, embed,
  image, selection-menu, embed-keys: 216/227, then rich-embeds' card text
  fixed for the blocked notice (217/227). The 10 left are m2's known
  ones: 4 rich-embeds frame loads, 5 synthetic pastes (2 embed-command,
  2 image, 1 link-menu), the selection-menu arrows test.
- New tests: key 16, edited-target 4, embed-keys 10, visible +1: Chromium
  and Firefox all pass.
- Scenarios (`pnpm scenarios --url http://127.0.0.1:5178/`): the four
  links scenarios ok in Chromium and Firefox, light and dark (16/16).

## After the acceptance pass (e82923f)

The acceptance pass tried the SoundCloud player in Firefox (it loads) but
could not load YouTube's content behind the sandbox's proxy.

1. **A bare URL's text edited in the note** (Backspace at the end of
   `https://ogp.me/`) wrote `[https://ogp.me](https://ogp.me/)` and the
   card kept the old target. Fixed (item 3's rule, the other way): an
   `appendTransaction` in `ExtendedLink` (link.ts) retargets a link whose
   text *was* its target before the edit and is still a URL after it, for
   every form but `inline` (`[text](href)` keeps its target). So the line
   stays bare and its card follows by `previewKey` (no fetch). A link
   whose text stops being a URL keeps its target. Test
   (`edited-target.test.ts`, Chromium and Firefox, real keys): the
   own-line URL, `<url>` in a sentence, and `[the protocol](…)` whose text
   edit leaves its target, the Markdown checked after each.
2. **The inline link's hover card** is the harness, not the editor. With
   a real mouse move to the link's centre (and with `locator.hover()`) the
   floating card is there at 500 ms, 1 s, 3 s and 8 s, in both browsers,
   on top at its point (`elementFromPoint`). What takes it away is the
   screenshot: right after `page.screenshot()` (or an element's), the card
   is gone (count 1 before, 0 after), so a shot never shows it.
   Recorded in SESSION.md; nothing changed.
3. **The Firefox gutter ¶ under a loaded player**: not reproduced. A short
   note (`A track I like:` / the SoundCloud URL / `And after it, a line.`),
   the caret on the last line, the card pressed: the ¶ of the line under
   the player is at that line at +200 ms, +1 s, +4 s in Firefox and
   Chromium (and in embeds.md). A re-measure on the player's load was tried
   and dropped, as nothing showed it did anything. Recorded in SESSION.md.
4. **A letter typed on a selected card** (decided: replace, as on a
   selected image or code block): the embed's paragraph becomes the letter
   typed, the caret after it (Space stays the card's press). Test
   (`embed-keys.test.ts`, both engines): ↓↓ onto the card, `x` `y` →
   `Above.\n\nxy\n\nBelow.`.

Gates after: typecheck and build pass; the whole `pnpm test:run`
(Chromium) 78 files passed, 1 failed, 2 skipped: 1041 passed, 1 failed (the
new list-item test, whose click into the link raced its popover: it now
clicks at the URL's end and checks the caret before ↓; 4/4 runs pass, and
2/2 in Firefox), 5 expected fails, 135 skipped. Firefox over the touched
suites plus markdown-paste: 236/263; the 27 are the 10 known ones,
link-preview's × hover under load (37/37 alone) and markdown-paste's 16
synthetic pastes (Firefox drops a synthetic ClipboardEvent's data).
Links scenarios 4/4 in Chromium and in Firefox.
