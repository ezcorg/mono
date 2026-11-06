# Mission 5: acceptance passes

## eznote-2 (2026-11-06)

Branch `wip/eznote-2` at `eb950e8b`, my dev server on 5219, the demo
(`?timing=fast`, stop delay 500 ms). eznote itself was not built or run
here: the builder measured it (m5-eznote-2.md, "Measured in eznote"), and
the brief said not to. So item 1 is accepted on the demo in Chromium and
Firefox, from the test surface (`state().languageServers`) and the
diagnostics drawn. WebKitGTK's memory after a stop rests on the builder's
numbers alone.

### Item 1: the TypeScript worker stops when its last fence is gone

Matrix: `scenarios/accept-eznote-2.scenario.mjs`. The builder's two
cases and my four all ran in both browsers, light and dark, with 2
workers: 12/12 passed each time.

| case | what was done (real keys and clicks) | Chromium | Firefox |
|---|---|---|---|
| `accept-eznote-2-demo-walk` (the item) | new note, a paragraph, ```` ``` ```` + `ts` typed into the fence's field, `const answer: number = 'forty-two'`: server `running`, 1 view, the error underlined. Click at the end of the paragraph, Ctrl+Shift+End, Backspace: no fence, server gone. A new prose-only note: none. Back to the first note: none. Ctrl+End, Enter, a new ```` ```ts ```` fence with the error: a new server running, the error underlined. | pass | pass |
| `accept-eznote-2-two-fences-delete-one` (neighbour) | two ```` ```ts ```` fences with a paragraph between them: 1 server, 2 views. The second fence deleted (from the end of "Second." to the end): 1 view, still running. A type error typed into the fence that is left: underlined. | pass | pass |
| `accept-eznote-2-fence-in-list-item` (neighbour) | "Intro.", `- an item`, Enter, ```` ```ts ```` in the new item: the fence is in the list (indented in the Markdown), running, the error underlined. From the end of "Intro." to the end deleted: no fence, server gone. | pass | pass |
| `accept-eznote-2-undo-brings-fence-back` (neighbour) | fence with the error, deleted, server gone; Ctrl+Z: the fence is back, a server is running with 1 view, the error underlined again. | pass | pass |

Shots (50%): `shots/m5-accept-eznote-2-walk-diagnostic-{light,dark}-{chromium,firefox}.png`
(the red underline under `answer`), `-walk-new-fence-light-*` (the
new fence's diagnostic after the stop), `-two-fences-one-left-light-*`,
`-list-fence-light-*`, `-undo-light-*`.

### Item 2: icon candidates on a contact sheet

I opened `shots/m5-icon/index.html` from disk in Chromium (1500 px wide,
the full page) and looked at it in parts. I also read the SVGs, checked
the PNG sizes, and checked the history of `src/apps/eznote/src-tauri/icons`.

| what the brief asks | seen |
|---|---|
| five or six directions, as SVG | six (A Note, B Heading, C The e, D Three strokes, E The line being written, F Haiku); an SVG for every PNG in `svg/`, with `make.py` as the source |
| each at 16, 32, 128, 512 px | yes. The PNGs are true size (checked 512x512 and 16x16). The sheet shows 512 at 160 px and adds 4x pixel views of 32 and 16 |
| light and dark | yes: a light and a dark panel for each candidate |
| as an app icon in a dock-sized rounded square, and bare | yes: the tile is macOS's 412/512 grid, a plain `rx` rounded rect (not Apple's continuous-curve squircle); bare is the lines alone |
| on one page | yes |
| a line each on what the lines stand for and how it holds at 16 px | yes, for all six. They match the pixels: e.g. A's 16 px SVG is bars of 8, 8, 4 at x=4, 2 px thick, 2 px apart |
| the app's icon not replaced | yes: `src/apps/eznote/src-tauri/icons` was last touched by `3eea7fe0`, before the stream |

Judged as the maintainer would: the six are clearly different from
each other at 128 and 512. At 16 px, A, C, D and F each keep a
silhouette of their own. B's 1 px hairlines are faint (the sheet says
so). E is A in a monochrome menu bar (the sheet says so). D's brush
strokes are good at 512 and plain bars below 128. All of them are three
horizontal lines, bold, with no branding except C's hidden "e".

Shots: `shots/m5-accept-eznote-2-icon-sheet-chromium.png` (the whole
page, 50%, 64 colours) and `-icon-tofu-chromium.png` (D's section).

### What failed or looked wrong, ranked

None of these is a failure of either item.

1. **Item 2, minor: D's text shows "三" as a missing-glyph box** where
   no CJK font is installed. This machine has none (`fc-list` lists no
   CJK font), and Chromium draws a tofu box twice in D's lines. A Mac
   has the font, so the maintainer will likely see it right. An inline
   SVG of the character, or "the character for three", would not depend
   on fonts. Steps: open the sheet on a machine with no CJK font.
   (`m5-accept-eznote-2-icon-tofu-chromium.png`)
2. **Item 2, minor: the true 512 px render is not on the page.** It is
   shown at 160 px, and the PNG is not linked. To see 512 at size,
   the maintainer has to open `png/*-512.png` by hand. Linking each
   figure to its PNG would fix it. Related: on a Retina screen the 16
   and 32 px figures are upscaled by the browser. The 32 px image is
   the real 16 pt at 2x, and the sheet does not say so.
3. **Neighbour (not the stream's code), Firefox:** after Ctrl+Z restores
   a deleted fence, the restored selection (paragraph end to the end)
   is drawn as the native blue highlight over the code window's chrome.
   That covers the `TS` badge, the tab's x, the `+` and the line
   number, and a "..." button shows below the block. Chromium draws
   nothing there. Case `accept-eznote-2-undo-brings-fence-back`,
   `m5-accept-eznote-2-undo-light-firefox.png`. The server part of the
   case passes. This is the editor's selection drawing around a code
   block, not this stream's.
4. **Neighbour (not the stream's code), both browsers:** ```` ``` ````
   typed in a new, empty list item leaves the item's empty paragraph
   above the fence. The Markdown is `- an item\n-  \n\n  ```ts…`, a
   bullet with nothing on its line and the fence below it. A person
   would expect the fence to take the empty item's place. Case
   `accept-eznote-2-fence-in-list-item`,
   `m5-accept-eznote-2-list-fence-light-firefox.png`. The fence-creation
   input rule predates this stream.

The builder's note checked against what I saw: the stop on the last
view, the restart on a new fence, a server kept through a note switch
while another note's code uses it (their case), and the sheet's 16 px
lines all match. The eznote memory figures were not re-checked
(not run, as briefed).

### Verdicts

- **Item 1 (the TypeScript worker stops when its last fence is gone):
  passes as asked**, in both browsers, with all three neighbours
  passing on the server. On the demo only; eznote was not run.
- **Item 2 (icon candidates on a contact sheet): passes as asked.**
  Two minor presentation points (1, 2 above).

## comments-3 (2026-11-06)

Opus acceptance pass on `wip/comments-3` (tip 8fc846ee), dev server on
:5216. The items taken verbatim from the mission brief; the design
reference (study 01, `/work/handoff/comments-design.html#s1`) opened in
Playwright and looked at beside the editor (rest, hover, thread open,
panel, panel card active, reply pressed; light and dark). Cases are
`comments-3-acc-*` in `scenarios/accept-comments-3.scenario.mjs`: real
drags, clicks and keys, Chromium and Firefox, light (`tmp/acc-l3`) and
`--dark` (`tmp/acc-d1`, reruns `tmp/acc-d2`), panel closed and open. The
builder's own `comments-3-*` cases ran beside mine (light, both
browsers): all green.

Shots are `docs/agent-2026-10-26/shots/m5-accept-comments-3-<name>.png`
(50%).

### Item 1: one hover, one box per range

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Drag over "supports **Markdown** syntax", ⌘⌥M; hover the `<strong>`, then the plain end: whole range lit alike; only the outer pieces carry the -3px margin, no piece starts over the glyphs before it | pass (light, dark) | pass (light, dark) | `comments-3-acc-1-hover-strong` | `1-hover-strong-light-chromium`, `1-hover-strong-dark-firefox` |
| Neighbour: range over two list items ("Paragraphs" to "Headings"); hover one lights both | pass | pass | `comments-3-acc-1n-two-items` | |
| Neighbour: range over two links; hover the link lights all; no overlap at `<a>` seams | pass | pass | `comments-3-acc-1n-links` | |
| Neighbour: comment B on "Bold" inside comment A; B's tag pointed at | **fail**: no visible change (see 2 below) | **fail** | `comments-3-acc-1n-nested` | `1n-nested-inner-tag-light-chromium`, `1n-nested-inner-tag-dark-firefox` |

### Item 2: no "Reply to @…", placeholder

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Host and peer on one share (`?ws`/`?join`); host comments, peer opens by tag, presses Reply…: no `.ezco-mde-comment-reply-to`, no "Reply to @…", placeholder "Reply…"; peer replies; host's field with a reply from someone else in the thread: same | pass (light, dark) | pass (light, dark) | `comments-3-acc-2-two-people` | `2-reply-field-light-firefox` |
| Neighbour: Reply by the peer's reply's byline: the reply-to-reply field names nobody | pass | pass | same case | `2-nested-field-dark-chromium` |

### Item 3: active panel card has no background

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Panel open (⌘⇧M), card clicked: `is-active`, background transparent | pass (light, dark) | pass (light, dark) | `comments-3-acc-3-active-card` | `3-active-dark-chromium`, `3-active-light-firefox` |
| Neighbours: another card pointed at; another card looked at by Tab: both bare | pass | pass | same case | |

### Items 4, 5 and 7f: the menus

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Thread from its tag (panel closed), chevron: `Reply React / Edit Resolve Delete / Show in comments panel Close` (/ a separator); no Open as file; Resolve → menu then reads `Edit Reopen Delete`; Reopen works | pass | pass | `comments-3-acc-4-menus` | `4-menu-floating-light-chromium` |
| 7f: Reply from the menu focuses the thread's field (no chevron on it), reply posted; React from the menu opens the reactions | pass | pass | same case | |
| Neighbours: one's own reply's menu is `Edit Delete`; the panel card's menu (`... / Hide comments panel`) walked with ↓ (React, Edit, Resolve, Delete, Hide, Reply); the palette offers no "Open as file" | pass | pass | same case | `4-menu-panel-dark-firefox` |

### Item 6: spotlight

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Two threads (on "Lazily-loaded", between the JS and Python windows, and on "Reference and change files"); mine opened by its tag: both code windows to opacity 0.4, table cells, headings and the other thread's words to the receding ink, the other thread's tint fainter; my words stay | pass (light, dark) | pass (light, dark) | `comments-3-acc-6-spotlight` | `6-spotlit-floating-light-chromium` |
| Neighbour: panel open, my card looked at: the same, the other card at ≤0.6 opacity | pass | pass | same case | `6-spotlit-panel-dark-firefox` |

### Item 7a: the quote in the first bubble

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| A sentence with a link commented; panel: quote in the comment's own bubble, italic, one line cut; looked at: whole, wrapped | pass | pass | `comments-3-acc-7a-quote` | |
| Neighbour: heading into a table: "Tables Header 1 · Header 2 · Header 3 · Cell 1 · Cell 2", one line, wraps when looked at | pass | pass | `comments-3-acc-7an-table` | `7a-table-rest-dark-firefox` |
| Neighbour: heading over the JS window: "Codeblocks function greet(name) { … TODO: …", the code in monospace | pass | pass | `comments-3-acc-7an-code` | |
| Neighbour: long multi-block range: four lines then "Show more", then whole and "Show less" | pass | pass | `comments-3-acc-7an-long` | `7a-long-open-light-chromium` |

### Item 7b: replies behind their count

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| A comment with two replies; panel: "2 replies", no replies, no field; card clicked: both replies | pass | pass | `comments-3-acc-7b-replies` | `7b-rest-light-chromium` |
| Neighbours: click in the note → count again; ⌥↓ to the thread → replies, Escape → count; Tab focus → replies | pass | pass | same case | |

### Item 7c: the reply field stays itself

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| (Floating card: the builder's `comments-3-2-reply-field`, green both browsers.) Panel card's Reply… pressed: avatar and field keep their place in the card, height unchanged; Reply under it | pass, **but the Reply button is under the window's edge** (see 1) | same | `comments-3-acc-7c-field-panel` | `7c-panel-pressed-light-chromium`, `7c-panel-pressed-dark-firefox` |
| Neighbours: three lines (Shift+Enter) grow the field downward, avatar in place; Escape then pressed again: draft kept | pass | pass | same case | |

### Item 7d: short relative times

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Playwright's clock on the page; a comment posted: "now", quieter than the name; clock moved: "1h", "1d", "1w", updated in place; the seed reads "Sep 23" | pass | pass | `comments-3-acc-7d-times` | `7d-one-week-light-firefox` |
| Neighbour: the panel's card says "1w" too | pass | pass | same case | |

### Item 7e: React in the reactions row

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| React is in `.ezco-mde-comment-reactions`, hidden at rest, shown on hover | pass | pass | `comments-3-acc-7e-react` | `7e-hover-dark-firefox` |
| Neighbours: a reaction given through it, React stays at the row's end; pointer away hides it again (reaction stays); Tab to it shows it | pass | pass | same case | `7e-with-reaction-light-chromium` |

### What failed or looked wrong, ranked

1. **Panel: the Reply button under the last card sits below the window's
   edge** (item 7c, neighbour of the panel case; both browsers, light and
   dark). Steps: the demo's note, ⌘⇧M, click the "travels with the file"
   card, click Reply…. The Reply button appears under the field, but its
   bottom is at 778 px with the window's bottom at 757 px: only a sliver
   shows, and the note does not scroll to reveal it (it is the note's last
   comment, the note is at its end). Typing three lines pushes it fully
   out of sight. ⌘↵ still posts. The README's "a card never runs past the
   note's frame" does not hold here. Case `comments-3-acc-7c-field-panel`
   (the "Reply button in sight" assertion).
2. **An inner comment's hover shows nothing** (item 1, neighbour). Comment
   A on "Italic and Bold text", comment B on "Bold". The overlap is drawn
   at the deeper tint, which is the same colour as the hover tint
   (`rgb(255, 231, 161)` in light). Pointing at B's tag changes nothing on
   screen (B's whole range is already that colour), so B gets no hover
   feedback. Pointing at A lights everything to that one tint, and B's
   part can no longer be told apart (acceptable). Case
   `comments-3-acc-1n-nested`.
3. Looked odd, cause not found (not counted as a failure): a drag that
   ends on the last character of "…document-local filesystem." (the
   paragraph just before the App.tsx code window) makes a comment whose
   range runs on into the next code window in Chromium, and much further
   (up to "Video, audio a…") in Firefox. The shorter drags in my cases
   ended where they should. It could be the harness's drag ending at a
   block's edge. Seen in `comments-3-acc-7an-long`'s logged quote. An
   earlier Firefox run with a drag that ran past the viewport posted a
   comment saying "1" on "Header 1" (the typed "Long …" lost). The case
   now uses a taller window.
4. Design difference, outside the items: study 01 shows panel cards at rest
   in muted grey, rising to ink on hover or when active
   (`.con .mcard{color:var(--muted)}`), with the time right-aligned. In
   the editor, cards in view are full ink at rest and the time follows
   the name.

Harness-only failures, cleared on rerun: a dark-toggle click timeout and
a Firefox `?join` navigation timeout (`tmp/acc-d1`, both green in
`tmp/acc-d2`), and two Chromium "element to be stable" click timeouts
under the 62-scenario run (green alone, `tmp/acc-l4`).

### Verdicts

| Item | Verdict |
|---|---|
| 1. One hover per range, no clipped glyphs | passes, with a neighbour failing (2: nested comment's hover invisible) |
| 2. No "Reply to @…", neutral placeholder | passes as asked |
| 3. Active panel card bare | passes as asked |
| 4. No composer chevron, no "Open as file" | passes as asked |
| 5. Edit, Resolve, Delete grouped | passes as asked |
| 6. Spotlight greys code windows and other threads | passes as asked |
| 7a. Quote in the first bubble | passes as asked |
| 7b. Replies behind their count | passes as asked |
| 7c. Reply field does not change when pressed | passes, with a neighbour failing (1: Reply button below the window in the panel) |
| 7d. Short relative times, quieter | passes as asked |
| 7e. React in the reactions row, on hover/focus | passes as asked |
| 7f. Reply and React in the menu | passes as asked |
