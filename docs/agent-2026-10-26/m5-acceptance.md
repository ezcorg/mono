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
## history (2026-11-06)

Acceptance pass on `wip/history` at fa812778, as the maintainer: the
plain demo (`test.md`) and two browsers on one share (`sharing.md`,
`t.host()`/`t.peer()` over the relay), the panel by the palette's
*Toggle history panel* or ⌥⌘Y, entries and acts by the mouse, real
typing in bursts (a sentence, a double-click and a word typed over it,
Backspaces). Cases: `history-accept-*` in
`scenarios/accept-history.scenario.mjs`. Last run (`--grep
history-accept --browser both --workers 2 --acceptance`): 12/12 passing
cases pass in both engines; 3 cases are `open` (6 runs), failing the
same way in both. Screenshots: `shots/m5-accept-history-*.png` (light,
50%).

"No other file changed" is checked over the whole vault (every file but
the note, before and after, byte for byte), not only `src/App.tsx`.

### (a) A panel like the comments panel: the history and who made it

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Three bursts in test.md; the palette's *Toggle history panel*: one bubble per burst, newest first, "You", time, "Added 6 words" / "Added 1 word, took out 1 word" / "Took out 2 words", the words quoted, "Created the note" last | pass | pass | `history-accept-a-plain-bursts` | `a-panel-light-{chromium,firefox}` |
| Live: host, peer, host type in turn; both panels list three live entries and name both writers ("You" for oneself, the other by key) | pass | pass | `history-accept-c-live-revert-and-take-back` | `c-peer-restored-light-chromium` |
| Neighbour: reload, panel again: the typed entry still listed (the demo's re-seed listed as a restore) | pass | pass | `history-accept-a-after-reload` | |

### (b) Selecting an entry shows what was added and removed, like suggestions

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Click the replacement's bubble: the copy in the note's place, "garden" drawn as put in, "orchard" struck | pass | pass | `history-accept-a-plain-bursts` | |
| ... and the change is in view | **fails** | **fails** | `history-accept-a-plain-bursts` (open) | `b-replacement-offscreen-light-chromium` |
| Click the deletion's bubble: "for spring" struck, nothing put in | **fails** (drawn as a replacement) | **fails** | `history-accept-a-plain-bursts` (open) | `b-deletion-light-firefox` |
| Live: the host's entry clicked on the peer's side, its words drawn as put in | pass | pass | `history-accept-c-live-revert-and-take-back` | |
| Neighbour: a list typed ("- " and two items): both items drawn as put in; in view | items pass, **not in view** | same | `history-accept-b-list-shown-and-undone` (open) | |

### (c) Reverting to a point; a revert is itself an entry

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Live: the peer clicks the host's first entry, *Restore this version*: both notes read as after it; the restore is the newest entry on both sides (the host's by the peer), every older entry still listed; the peer's ⌘Z in the note brings the later words back on both | pass | pass | `history-accept-c-live-revert-and-take-back` | `c-peer-restored-light-chromium`, `c-host-restored-light-firefox` |
| Neighbour: restore the first point, then the entry before the restore: the note byte for byte as at the end of the typing; two restores listed; no other file changed | pass | pass | `history-accept-c-restore-then-restore-back` | |
| Neighbour, the share's bounds: the host types a secret word, saves, deletes it, saves, then shares to read; the reader's entries and every entry's drawn copy hold no secret; no acts ("Read only: this link may not change the note"); the reader's Ctrl+Z writes nothing | pass | pass | `history-accept-c-reader-bounds` | `c-reader-light-firefox` |

### (d) Undoing one leaf change, and later changes over the same text

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Live: the peer types a sentence; the host double-clicks one of its words and types another; the host undoes the peer's change: refused whole ("Not undone: its text was changed since"), nothing named | **fails** | **fails** | `history-accept-d-live-undo-touched` (open) | `d-touched-refused-light-firefox` |
| Neighbour: the list's entry undone by the mouse: the Markdown exactly as before the list, no stray marker; no other file changed | pass | pass | `history-accept-b-list-shown-and-undone` | |
| Neighbour: "by the wall" deleted, a word typed elsewhere later; undo the deletion: the words back where they were, the later word kept, the Markdown otherwise as before; no other file changed | pass | pass | `history-accept-d-undo-a-deletion` | |
| Neighbour: a line typed into the named fence of `src/App.tsx` (written to the file) and a sentence in the prose; the prose's entry undone, then the undo's own entry undone: words gone then back; the vault (App.tsx with its new line) unchanged by either | pass | pass | `history-accept-d-undo-the-undo-and-fence-file` | |

### What failed or looked wrong, ranked

No data loss, no leak and no security hole found: restores and undos left
every other vault file byte for byte (a named fence's file included, with
an edit of its own in it), never broke the note's Markdown, and the
reader saw nothing outside the share and could write nothing.

1. **(d), the item: a later edit anywhere in the paragraph refuses the
   whole undo, and says nothing of where.** The peer types "Quince …
   ripens late in autumn."; the host replaces "late" by "early"; the host's
   *Undo this change* on the peer's entry answers "Not undone: its text
   was changed since" and writes nothing (both engines). Since the fix
   round, parts are undone all or nothing per block (m5-history.md, fix
   round 2), so one word fixed in another's paragraph makes that
   paragraph's change undoable no more; the README still says "by runs of
   words" with a word named ("Undone in part: … (“Tuesday”)"), which a
   change inside one paragraph never reaches. Expected: the untouched
   words undone and the touched word kept and named, or at least the
   refusal naming what changed. `history-accept-d-live-undo-touched`.
2. **(b), the item: in test.md the entry shown is not scrolled to its
   change.** Clicking the replacement's bubble (or the list's) shows the
   copy with a named fence's code (line ~570 of App.tsx's fence) in view
   and the change off screen; a later click (the deletion) did land on
   it. Likely the copy is scrolled before its named fences' files fill
   in and grow. Not seen in sharing.md (no named fences). Steps: the
   plain demo, type at the end, open the history, click the newest-but-one
   entry. `history-accept-a-plain-bursts`, `history-accept-b-list-shown-and-undone`;
   `b-replacement-offscreen-light-chromium`.
3. **(b), the item: a deletion at a sentence's end is drawn as a
   replacement**: Backspacing " for spring" before the period draws
   "notes for spring." struck and "notes." put in, though the bubble
   rightly says "Took out 2 words" (the word diff takes the punctuation
   with the word). `history-accept-a-plain-bursts`; `b-deletion-light-firefox`.
4. (a), minor: another writer is named by a key fragment ("G-9UBZe5",
   "wMFgzSnd"); the demo gives people no names, the carets show the same.
   Not the history's to fix.
5. Neighbour, minor: a reload of the plain demo re-seeds test.md and the
   panel lists it as "You … Restored the text after … Created the note"
   (correct for what happened; the demo's re-seed, not the history).
6. Incidental (harness): on a reader's page `openPalette` timed out
   waiting for the note to take the focus after a click; the panel's own
   key opened it. Not this item.

The builder's note checked against this: the restore as a new entry, the
log only growing, ⌘Z taking a restore back, the reader's and the
commenter's refusals and the named-fence files left alone all hold as
claimed. The note's "parts are runs of words" (item 5) is superseded by
its own fix round's per-block parts; the README was not brought along.

### Verdicts

- **(a) the panel and who made each change: passes as asked** (a
  neighbour noted, minor).
- **(b) an entry shows what was added and removed: fails** in test.md
  (the change not scrolled into view; a deletion drawn as a
  replacement); passes in sharing.md and live.
- **(c) revert to a point, a revert is a new entry: passes as asked**,
  both neighbours passing (the share's bounds included).
- **(d) undo one leaf change: passes with the item's own hard case
  failing**: isolated undos (a sentence, a deletion, a list, an undo)
  work and keep the Markdown and other files; with a later change in the
  same paragraph the undo is refused whole and names nothing.

## chrome-2 (2026-11-06)

Branch `wip/chrome-2` at `b1e72e9c` (after the stream's fix round),
dev server on 5218, both browsers, 2 workers, light and `--dark`. My
cases: `chrome-2-accept-*` in `scenarios/accept-chrome-2.scenario.mjs`
(appended to the builder's matrix). The builder's 32 cases also ran
first: 32/32 green. Mine: 18/20 light (`tmp/acc-final2`), the same
in dark; the two red ones are one finding. Shots in
`docs/agent-2026-10-26/shots/m5-accept-chrome-2-*.png`.

### Item 1: the stray `s` in the settings file; a broken file said, with the repair

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Device file opened from the dropdown by typing `setting` in the field; a comment typed into the open file; three switches (em dash, ellipsis, double quotes) chosen one after another from the dropdown, by typing in the field, the file still open | ok: parses, no field keys in the file, comment kept, one `typography:` group with the three choices | ok | `chrome-2-accept-settings-open-while-choosing` | `settings-chosen-light-chromium` |
| Neighbour: a stray line (`oops`) typed and saved with ⌘S | ok: red line over the window ("Not read: … line 4, column 1. The settings keep the values last read." + Repair) | ok | `chrome-2-accept-settings-broken-by-hand` | — |
| Neighbour: a switch chosen while the file is broken | refused, file untouched; but the words are the YAML library's ("Settings not saved: Document with errors cannot be stringified") | same | same | `settings-chosen-while-broken-light-chromium` |
| Neighbour: page reloaded with the file broken | ok: dot red, its title says it; settings mode offers "Repair the settings file (…)" third; Repair keeps the broken text in `.bak` | ok | same | `settings-reloaded-dark-firefox` |

### Item 2: "Open the settings file" second

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Settings mode rows read after choosing, and after a reload with a broken file | ok: device scope, then the file, then (broken) Repair | ok | `chrome-2-accept-settings-open-while-choosing`, `-broken-by-hand` | `settings-reloaded-dark-firefox` |

### Item 3: the delete question keeps the name (codeblock)

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| A fence made by typing ```` ``` ```` and a file name; its own field: the file's row, Delete; field keeps `c2-acc-gone.py`, no "Delete?" in it; rows `Delete "c2-acc-gone.py"`, `Cancel`; Escape keeps the file, field editable; again, Enter deletes | ok | ok | `chrome-2-accept-delete-in-codeblock` | `delete-codeblock-light-chromium`, `delete-codeblock-dark-firefox` |

(The title bar's field is the builder's `chrome-2-delete-keeps-the-name`, green.)

### Item 4: the column's place across Markdown files in tabs

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| `?tabs`, 1600 wide: test.md (an outline) then README.md, scratch.md, example.ts, docs/settings.md each in a new tab (⌘⌥N, the field, Enter); back and forward through the tabs (⌘⌥, / ⌘⌥.), the column read on each | ok: every Markdown tab at left 429, width 760, at max | ok | `chrome-2-accept-layout-tabs-1600` | `layout-tabs-light-chromium` |
| Neighbour: the same at 1300 wide | ok: 289 / 760 everywhere | ok | `chrome-2-accept-layout-tabs-1300` | — |
| Neighbour: a code file's tab between Markdown tabs | ok: the Markdown column comes back to the same place | ok | both above | — |

### Item 5: no gap between a list's code block and its tab bar

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| `- an item with code`, Enter, ```` ``` ```` typed in the item, a file named, code typed | gap 0, fence inside the `li`. **But** "Creating c2-acc-list.js…" stays open over the code's first line once it is made and typed in (failure 1) | same | `chrome-2-accept-list-fence-typed` | `list-fence-creating-light-firefox` |
| Control: the same at the note's top level | the same "Creating …" left open | same | same | `fence-creating-top-dark-chromium` |
| Neighbours (pasted): a nested list's fence, an ordered list's, a quote's | gaps 0, 0, 0 | ok | same | `list-fences-dark-chromium` |

### Item 6: front matter hidden; the block action opens it

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| `---` typed on an empty note's first line, "Front matter" chosen; `title: "It's -- here..."` and `tags: [a, b]` typed; Escape | hidden: a blank line, nothing of the YAML drawn, `---` glyph in the gutter | ok | `chrome-2-accept-front-matter-block-action` | `fm-rest-dark-firefox` |
| The gutter's `---` glyph pressed: menu "Edit properties, Add property, Collapse when not editing, Delete"; Edit properties | ok: YAML open, caret in it, note focused | ok | same | `fm-block-menu-light-chromium` |
| Neighbours: no replacements in the YAML as typed; Escape hides it again; the text byte for byte after open and close | ok | ok | same | — |

### Item 7: the code host's editor 100% wide

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| A new short `.ts` file (`let a = 1`), 1600 wide | editor 1552 = host 1552, `max-width: none` | same | `chrome-2-accept-code-host-width` | `code-host-light-chromium` |
| Neighbours: 1000 wide; example.ts in a `?tabs` pane | 952 = 952; 1552 = 1552 | same | same | `code-host-tabs-dark-firefox` |

### Answer 3: replacements on by default, with quotes

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Fresh page: settings mode shows "Typing › Double quotes: on", "Single quotes: on" | ok | ok | `chrome-2-accept-replacements-blocks` | `replacements-light-firefox` |
| Neighbours typed: `## "Quoted" heading's`, `> "she said 'hi'" yes -- ok...`, `- it's "a" list -- item` | `“Quoted” heading’s`, `“she said ‘hi’” yes — ok…`, `it’s “a” list — item` | same | same | same |
| Front matter (in item 6's case) | not replaced | not replaced | `chrome-2-accept-front-matter-block-action` | — |

### Item 9: `"` over a selection; ⌘Z then the same key; something in between

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| `right` double-clicked, `"` | `Pick the “right” word here`, `right` still selected | ok | `chrome-2-accept-wrap-by-mouse` | `wrap-dark-chromium` |
| ⌘Z, then `"` | back to `Pick the right word here` with `right` selected; then a plain `Pick the " word here` | ok | same | — |
| Something in between (Backspace, `right` typed back, ⌘⇧←), `"` | wrapped again | ok | same | — |
| Neighbours: a selection across bold (`Make **this bold** part`); the whole line (Shift+Home); the last word by ⌘⇧←, each with End, Enter and a new line | `Make “**this bold** part”`, bold kept; `“A whole line quoted”`; End goes to the line's end after a wrap | ok | same | same |

Not findings (the harness): a second double-click soon after the first is
a triple click to ProseMirror and takes the paragraph; End then Enter
with no wait in between in Chromium splits at the old selection (the
caret is read a task later). The cases wait (`selectionRead`) or select
by the keyboard.

### What failed or looked wrong, ranked

1. **A fence made by its field leaves "Creating <file>…" open over its
   code** (neighbour of item 5; not list-specific). Both browsers, light
   and dark. Steps: a new note; ```` ``` ````; type `c2-acc-top.js` in
   the fence's field; Enter on the create row; type `const top = 1`;
   wait for idle. The code is in the view, but the field's dropdown
   still shows "Creating c2-acc-top.js…" over the code's first line, so
   the line just typed cannot be seen. Case:
   `chrome-2-accept-list-fence-typed` (the "in the list" step and the
   top-level control). Shots: `list-fence-creating-light-firefox`,
   `fence-creating-top-dark-chromium`. I did not check whether `main`
   does the same; the stream changed codeblock's field (the delete
   question), so it may be a regression from that work.
2. **A switch chosen while the settings file is broken shows the YAML
   library's words** (neighbour of item 1): "Settings not saved:
   Document with errors cannot be stringified", in the title bar's
   popup. The refusal is right (the file is left alone), but it does not
   say the file is broken or offer the Repair that the window's line and
   the settings mode offer. Steps: open the device file, add a line
   `oops`, ⌘S, then choose Typing › Ellipsis from the settings mode.
   Case: `chrome-2-accept-settings-broken-by-hand` (logged, not
   asserted). Shot: `settings-chosen-while-broken-light-chromium`.
3. Minor: the dot's title after a reload with a broken file holds the
   raw parser excerpt (`{}\noops\n^^^^`). The settings mode's Repair
   row says it cleanly. Same case, logged.

### Builder's note against what I saw

I skimmed the note after my runs. What it says it built matches what I
saw for every item I tried. It does not mention the "Creating…"
leftover.

### Verdicts

| Item | Verdict |
|---|---|
| 1. Stray `s`; broken file said with repair | passes, with a neighbour looking wrong (2: raw message when choosing while broken) |
| 2. "Open the settings file" second | passes as asked |
| 3. Delete keeps the filename (title bar, codeblock) | passes as asked |
| 4. Same column across Markdown files; the shift check | passes as asked |
| 5. No gap above a list's code block | passes, with a neighbour failing (1: "Creating…" left over the code) |
| 6. Front matter hidden; block action or caret opens it | passes as asked |
| 7. Code host's `cm-editor` 100% wide | passes as asked |
| Answer 3. Replacements on by default, with quotes | passes as asked |
| 9. `"` wraps a selection; ⌘Z then same key goes plain | passes as asked |


## suggest (2026-11-06)

Acceptance pass on `wip/suggest` at `ef6918e7`, dev server on 5215,
`--browser both --workers 2 --acceptance`, through the browser slot. The
cases are `accept-suggest-*` in `scenarios/accept-suggest.scenario.mjs`
(after the builder's). Runs: `tmp/acc1` (first, harness fixes after it),
`tmp/acc2` (all 22: 16 pass, 6 fail), `tmp/acc3` (item 1 with the host's
✓ step: 4 fail, as before). The two failing cases are marked `open`.
The builder's note was read only after the runs.

Shots: `docs/agent-2026-10-26/shots/m5-accept-suggest-*.png` (50%, under
120 KB each).

### Item 1: leave and return, duplication, own marks, withdrawal

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Whole-vault share (comment and suggest), owner has `sharing.md` open. Peer types one key: marked pending at once. She adds a word in item 1, deletes "already" in item 3, opens `test.md`, comes back. Both sides compared before and after. | pass | pass | `accept-suggest-1-vault-return-two-browsers`, `-peer-page` | `1-back-peer-light-chromium` |
| Same, then the peer selects her added word and deletes it with Backspace (an earlier stretch, after a return) | **fail**: the peer shows `" "` pending; the host still shows the whole word with a ✓ | **fail**, the same | same cases (open) | `1-by-hand-host-light-chromium`, `1-by-hand-peer-light-chromium`, `1-by-hand-host-light-firefox` |
| Leave and return once more | the stale word survives the return (it is stable, but wrong) | same | same | |
| The host presses that ✓ | the word does not land. The ✓ is titled `Accept 2 suggestions by …: deleting “”, with …’s deleting “already” it was made on`, and it commits the deletion of "already" in item 3 plus a double space | same | same | `1-accepted-host-light-chromium` |
| Neighbour: the same deletion by hand without leaving first, then the host's ✓ | pass | pass | `accept-suggest-1n-by-hand-without-leaving` | |
| Neighbour: the owner leaves and comes back while the peer suggests, and the peer types more while the owner is away | pass | pass | `accept-suggest-1n-owner-leaves-and-returns` | |
| Withdrawal in the vault share, after a return: three additions and a struck word. The first withdrawn by its ×, the struck word by its × (the word comes back on both sides), then *Withdraw all my suggestions*. Both notes as before, still so after another return. | pass | pass | `accept-suggest-1-withdraw-in-the-vault` | `1-withdraw-four-peer-light-chromium`, `1-withdraw-all-host-light-chromium` |

No duplication in any run: each word appeared once on each side, before
and after every return.

### Item 2: the author embeds files while live

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Vault share, peer connected, host live. Under the list the host types ```` ``` ````, names `example.ts` in the field and presses Enter, then ``` ~~~ ``` and `README.md`. Each fence holds its file and draws it on both sides. | pass | pass | `accept-suggest-2-embed-backticks-tildes-two-browsers`, `-peer-page` | `2-embedded-peer-light-chromium`, `2-embedded-peer-page-light-firefox` |
| Neighbour: the peer leaves and comes back | pass | pass | same | |
| Neighbour: *Stop editing live*, then *Edit live* | pass | pass | same | |

Dropped neighbour: typing ```` ```test.md ```` with a space in one go is
not the fence rule's own name here. ``` opens the field at once, the rest
goes into the field, and the field offers `test.md` and `Create new file
"test.md "` (the trailing space is kept). Not counted as a failure.

### Item 3: the controls' placement and what they commit

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Peer adds a word to item 1 and replaces a word in item 3 (double-click, type). Host: one control per run, at the end of the run's last piece, in its own item. Pointing at the first ✓ outlines only the first run. ✓ the first, × the second: both notes hold the word and keep the replaced word. | pass | pass | `accept-suggest-3-two-runs-two-controls` | `3-pointed-host-light-chromium` |
| Neighbour: two runs with the note's own words between them commit apart | **fail**: the item-1 × is titled `Reject, with …’s “rowan…” made on it`, and the item-3 ✓ is titled `Accept suggestion by …, with …’s “quince…” it was made on` | **fail**, the same | same case (open) | |

### Item 4: suggested additions against comments, light and dark

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Host comments on "command", peer adds a word and strikes one. Computed styles on both sides: the addition's background and underline differ from the comment's and from the deletion's. Same after ☾ on both pages. | pass | pass | `accept-suggest-4-colours-light-dark` | `4-colours-host-light-firefox`, `4-colours-host-dark-firefox`, `4-colours-peer-dark-chromium` |

The green addition, amber comment and red strike read apart in both
themes. The peer's own addition is the same green at alpha 0.18, the
host's view of it 0.24. That looks deliberate; the case checks the hue
only.

### Item 5: a peer's presence tag over a code window

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Vault share (suggest). Host puts a fence in item 2, the commenter's caret goes at the start of item 3, right under the window. On the host, its tag is hit-tested whole over the window. Then the reverse: the host's caret, seen by the commenter. | pass | pass | `accept-suggest-5-tag-over-window-two-browsers`, `-peer-page` | `5-tag-host-light-firefox`, `5-tag-peer-light-chromium` |

### What failed or looked wrong, ranked

1. **Item 1: after a return, an addition the suggester deletes by hand
   stays offered on the host** (`accept-suggest-1-vault-return-*`, open,
   4/4 runs). Steps:
   1. Make a whole-vault share with comment rights.
   2. The peer adds a word at the end of item 1 and deletes "already" in item 3.
   3. The peer opens `test.md`, then `sharing.md` again.
   4. The peer double-clicks her added word and presses Backspace.

   The peer's note shows only a space pending. The host still draws the
   word with ✓/×, and keeps doing so across later returns. The host's ✓
   on it is titled `deleting “”` and in fact commits the item-3 deletion
   (and a double space): the owner accepts a change in another item than
   the one he points at.
   - Not data loss: the taken-back word never lands.
   - Not a leak.
   - It is a misleading commit. The builder's rebase rule for an edit to
     an earlier stretch holds without a return
     (`accept-suggest-1n-by-hand-without-leaving` passes) but not after
     one.
2. **Item 3, neighbour: runs apart are chained**
   (`accept-suggest-3-two-runs-two-controls`, open). Two separate runs
   (item 1, item 3) are one dependency chain. × on the first drops the
   second, and ✓ on the second takes the first. The titles say so, and
   pointing at the first ✓ outlines only the first run, but a reviewer
   cannot take the later run alone or drop the earlier alone. The
   builder's note calls this by design ("one Automerge chain"). The lead
   decides whether that is acceptable for item 3's "what will be
   committed". Not a security hole.
3. Minor, seen in a Firefox shot (`4-colours-host-light-firefox`): a
   small "⋯" box is drawn over "settings)," in item 1 next to a
   commented word, covering text. Not in a case.

### Verdicts

- Item 1 (leave/return, duplication, own marks, withdraw): **fails**. No
  duplication, marks from the first key and stable across returns, and
  withdrawal of one, several and all all work. But deleting an earlier
  addition by hand after a return leaves the host offering it, with a ✓
  that commits something else.
- Item 2 (embedding files while live): **passes as asked** (```, ~~~,
  return, live off and on).
- Item 3 (controls' placement and what they commit): **passes with a
  neighbour failing** (runs apart are chained).
- Item 4 (colours): **passes as asked**, light and dark.
- Item 5 (presence tag over a code window): **passes as asked**.

## tabs-2 (2026-11-06)

The maintainer's items for `tabs-2`, taken verbatim and done as a person
does them on `?tabs` (the single editor for the save dot), against
`wip/tabs-2` at 66e41791, Chromium and Firefox, light and dark where the
item is visual. Real clicks, keys and the theme toggle; the pane's strip
compared part by part with a `codeblock` window's strip in the same note.
Cases: `scenarios/accept-tabs-2.scenario.mjs`, the ones named
`tabs-2-accept-*` (tag `tabs-2-accept`), appended after the stream's own.
Run: `--grep tabs-2-accept --browser both --workers 2 --acceptance`.
Shots: `docs/agent-2026-10-26/shots/m5-accept-tabs-2-*.png` (50%).

Results are the same in both browsers for every case. The five failing
cases carry `open` markers naming their entry below; the last run
without `--acceptance`: 10/10 pass, 4/10 open fail (`a-tab-is-kept` and
`code-window-dot` pass there, see 2 and 3).

### 1. "Remove the `ezco-mde-save-dot`."

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Single editor: typed with autosave on, then autosave off (palette) and typed: no `.ezco-mde-save-dot`, no gap in the title bar | pass | pass | `tabs-2-accept-no-save-dot` | `no-save-dot-{light,dark}-{chromium,firefox}` |
| Neighbour: autosave off in the single editor: what still says "unsaved"? | nothing (logged, see ranked list, 6) | same | same case | same |

### 2. "Doesn't seem like this copied/reused `cm-toolbar-tabbed` quite right"

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| "+" in the pane against "+" in a note's code window (a second tab added there by its "+"), light and dark, at rest and hovered: border 0/none in both, same padding, radius, height | pass | pass | `tabs-2-accept-strip-as-a-code-window` | `strips-{light,dark}-{chromium,firefox}` |
| The rest of the strip, part by part (a tab, its name, its ×, the shown tab, the bar): same shape and sizes; inks differ (editor chrome vs code theme, logged, not asserted) | fail on one part: "+" glyph is 14.95 px in the pane, 18.4 px in the code window | same | same case | same |
| A tab's icon and name do not move as it is shown, every tab (test.md, example.ts, embeds.md), measured from the window edge in all three states | **fail**: the first tab (test.md, a note) is 7 px wider when shown (100-231 shown, 101-225 not), so every tab after it and "+" jump 7-8 px whenever the first tab is shown or left | same numbers | `tabs-2-accept-tabs-hold-still-as-shown` | `first-shown-light-*`, `second-shown-light-*` |
| New tabs at the end: "+" with the first tab shown | pass | pass | `tabs-2-accept-new-tabs-at-the-end` | — |
| Neighbour: Ctrl+Enter on a row of the first tab's dropdown | pass (fifth tab, last) | pass | same case | — |
| Neighbour: Ctrl+Alt+N in a split's right pane from its first tab | pass | pass | same case | — |

### 3. "[bug] … the clicked tab briefly shows the previously activated tab's title/input text."

| What was done | Chromium | Firefox | Case |
|---|---|---|---|
| Every painted frame from the click on, three clicks: every visible field in the pane head and the number of visible bodies: only the clicked tab's name, one body | pass | pass | `tabs-2-accept-no-flash-of-the-last-title` |
| Neighbour: the next tab by Ctrl+Alt+. | pass | pass | same |
| Neighbour: the shown tab closed by Ctrl+Alt+W: the next one never names the closed one | pass | pass | same |
| Neighbour: a tab opened by Ctrl+Enter, then shown | pass | pass | same |

### 4. "[bug] Activating a tab seems to reload and re-render the entire tab each time"

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| test.md: a code window given a second tab (its "+", example.ts chosen), scrolled there; away to embeds.md and example.ts, back. Its shown tab and the scroll kept, the paragraph the same element | pass | pass | `tabs-2-accept-a-tab-is-kept` | `kept-back-light-*` |
| The same, the code window's element | **fail with `--acceptance`, pass without**: that window is drawn again: 3 `.cm-editor` nodes taken out of test.md's body during the round trip, while at rest (control: idle and two frames) it stays the same element | same | same case | — |
| Neighbour: embeds.md's video, then away and back: same element, no `load` again | pass | pass | same case | — |
| Neighbour: the example.ts tab's caret (its code view's selection) kept | pass (186, 186) | pass | same case | — |

### 5. "[bug] The dirty state of a tab seems to be lost when another tab is activated."

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Autosave off; typed in test.md and in example.ts; embeds.md shown: both dots kept, light and dark | pass | pass | `tabs-2-accept-dirty-kept` | `dirty-behind-{light,dark}-*` |
| Neighbour: Ctrl+S on test.md saves it alone | pass | pass | same | — |
| Neighbour: the dirty example.ts closed by its ×: reopened, the edit is there (written, not asked) | pass | pass | same | — |
| Neighbour: split; typing in the right pane; the left pane's dot stays | pass | pass | same | — |

### 6. "[enhancement] The dirty state indicator looks nice. Copy this into the `codeblock` tabs."

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Autosave off; typed in the note's `example.ts#L9-L11` window: its tab shows the dot, 16×16, radius 4 px, as the pane's (ink differs: code theme's black vs chrome ink) | pass | pass | `tabs-2-accept-code-window-dot` | `code-dot-{light,dark}-*` |
| Neighbour: what became of that edit with autosave off: the example.ts tab | **fail with `--acceptance` (twice), pass without**: the edit is already in example.ts (shown in its own tab, which has no dot) while the note's window still says unsaved; Ctrl+S was never pressed | same | same case | `code-file-written-light-*` |
| Neighbour: the dot on a hidden tab of the window | not reached ("+" then Escape left no second tab); logged only | — | same case | — |
| Neighbour: Ctrl+S clears the window's dot | pass | pass | same case | — |

### 7. "[enhancement] … combine the `mac-titlebar` with the new tabs …"

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Lights left of every tab; bar white (rgb 255) in light, rgb 30 in dark; theme toggle at the single editor's place (15 px from the right, 7 px from the top) | pass | pass | `tabs-2-accept-title-bar` | `titlebar-{light,dark}-*` |
| Neighbour: eight tabs (the strip overflows) | **fail**: "+" is drawn under the theme toggle (half covered); the tabs themselves clip cleanly before the lights | same | same case | `titlebar-many-light-*` |
| Neighbour: split down: the lights and toggle clear, toggle in place | pass | pass | same case | — |
| Neighbour: a window 760 px wide | **fail**: the top pane's "+" under the toggle, as above | same | same case | `titlebar-narrow-light-*` |

### 8. From answer 2: caret, scroll and undo per tab; a key between panes; the RTL strip

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Typed in example.ts (a code tab), then test.md, back: Ctrl+Z undoes example.ts's typing only; test.md keeps its own | pass | pass | `tabs-2-accept-answer-2` | — |
| Ctrl+Alt+O into a split's empty tab focuses its field; again, back into the left note, typing lands there | pass | pass | same | — |
| `dir=rtl`: "+" adds the tab at the inline end (leftmost), light and dark | pass | pass | same | `rtl-{light,dark}-*` |

(Scroll and caret per note tab are also in item 4's case.)

### What failed or looked wrong, ranked

1. **The first tab widens when shown (item 2 itself).** `?tabs`, three
   tabs (test.md, example.ts, embeds.md); click example.ts, then test.md.
   test.md's tab grows from 124 to 131 px, and everything after it,
   "+" included, moves right by 7-8 px; leaving it moves them back. The
   other tabs keep their width shown or not. This is the codeblock
   first-tab gutter shift the maintainer named, still applied to a
   pane's first tab though test.md is a note. The stream note says "a
   pane's tabs never shift": the within-tab icon/name offsets do hold,
   the strip does not. Case `tabs-2-accept-tabs-hold-still-as-shown`.
2. **A code window in a note is drawn again across a tab round trip
   (item 4 itself, partly).** test.md, the first code window's "+",
   choose example.ts; then show embeds.md, then example.ts, then test.md.
   The code window showing example.ts is a new element (3 `.cm-editor`
   nodes taken out of the note during the round trip); its shown tab and
   the note's scroll survive, the paragraph is the same. At rest it holds
   still. Seen only in `--acceptance` runs (a screenshot per step, so
   the round trip takes longer); the fast run passes. So it is likely a
   late redraw (a write or file read landing while the tab is hidden,
   perhaps the example.ts tab on the same file), not the switch itself:
   unconfirmed, ranked here because it would be the item if it is the
   switch. Case `tabs-2-accept-a-tab-is-kept` (open).
3. **With autosave off, a code window's edit is written to its file at
   once (item 6, neighbour).** Palette "stop saving as you type", type in
   the note's `example.ts#L9-L11` window, open the example.ts tab: the
   edit is there and that tab has no dot, while the note's window and
   test.md still show the dot. Either the window should not write while
   saving is off, or its dot is wrong; today the two say different
   things about one file. It shows once a person's pace passes (the
   `--acceptance` run, a screenshot before looking: reproduced twice in
   both browsers); the fast run looks before the write and passes, which
   says `idle` does not wait for the code window's own pending write (a
   test-surface gap as well). Case `tabs-2-accept-code-window-dot` (open).
4. **"+" under the theme toggle when the strip overflows (item 7,
   neighbour).** `?tabs`, eight tabs (or a 760 px wide window): the
   strip scrolls under the toggle and "+" is drawn half under it. Case
   `tabs-2-accept-title-bar`.
5. **"+" glyph smaller in the pane than in a code window (item 2,
   minor).** 14.95 px against 18.4 px (the pane's bar is 13 px type, the
   window's 16 px); same box, same no-border. Case
   `tabs-2-accept-strip-as-a-code-window`.
6. **Single editor, autosave off: nothing says unsaved (item 1,
   neighbour, a question for the lead rather than a failure).** With the
   save dot gone, the single editor shows no unsaved state at all (the
   stream note says so too). Case `tabs-2-accept-no-save-dot`.

Seen in passing, not counted: a press on the shown tab's field puts the
caret inside the name rather than selecting it, so typing a file name
edits the name (the cases select it with Ctrl+A first).

### Verdicts

| Item | Verdict |
|---|---|
| 1. Remove the save dot | passes as asked (neighbour 6 is a question) |
| 2. `cm-toolbar-tabbed` copied right ("+" border, positions, new tabs at the end) | fails (the first tab widens when shown; "+" glyph size minor). "+" border and new tabs at the end pass |
| 3. No flash of the previous title | passes as asked |
| 4. No reload or re-render on activation | passes as asked in the fast run; with screenshots a note's code window is drawn again over a round trip (failure 2, unconfirmed as the switch's) |
| 5. Dirty state kept across switches | passes as asked |
| 6. The dirty dot in codeblock tabs | passes with a neighbour failing (autosave off: the window's file written anyway) |
| 7. The title bar with the tabs | passes with a neighbour failing ("+" under the toggle when the strip overflows) |
| 8. Answer 2 (per-tab caret, scroll, undo; pane key; RTL) | passes as asked |

The builder's note, checked against this: its claims hold except
"a pane's tabs never shift" (failure 1) and that switching "loads
nothing" for a note's code windows (failure 2).

## doodle-2 (2026-11-07)

Acceptance pass on `wip/doodle-2` at af4c3ef4, own dev server (port
5222), every case through the runner in Chromium and Firefox, light and
`--dark`, `--acceptance` shots, two workers. Two browsers (`?ws` and
`?join&ws`, the relay) for everything shared; the off-line cases hold
the peer's WebSocket frames (`partition()`, the builder's helper) while
both sides have stopped editing live. Cases: the stream's matrix
`scenarios/accept-doodle-2.scenario.mjs` (the builder's item cases, run
as the item, plus mine, `doodle-2-accept-*`). Runs: light 15/15 (+2
open), neighbours 13/13 after one set-up fix of my own, dark 28/28 (+2
open). Shots: `shots/m5-accept-doodle-2-*.png`.

### Item 1: a custom brush colour selector as the last option

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| `/doodle` in a new note; the picker is the last swatch after the four inks; a colour picked, a stroke in it (sheet and file), kept as a recent swatch, back after a reload | ok, light and dark | ok, light and dark | `doodle-2-colour-picker` | `colour-picked-light-chromium`, `colour-picked-dark-firefox` |
| Neighbour: live, the host draws in a picked colour, the peer in the chrome ink: the peer sees the picked colour exactly; the ink follows each side's theme | ok | ok | `doodle-2-accept-colour-live` | |
| Neighbour: four colours picked in turn: the three latest offered, newest first, the picker still last | ok | ok | `doodle-2-accept-recent-four` | |
| Neighbour: Tab onto the picker shows a focus ring (the critic's case) | ok | ok | `doodle-2-critic-picker-focus` | |

### Item 2: a configurable brush (size, tip, opacity, stylus, custom tips, boxy like MS Paint)

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Brush panel: square at size 24 (boxy, keeps its angle on the diagonal), the nib in red, round at 50% opacity; each tip declared once in the file, reload draws the same, the fence body is the file | ok | ok | `doodle-2-tips-size-opacity` | `tips-light-firefox`, `tips-dark-chromium` |
| A pen (CDP `pointerType: 'pen'`), light then hard: the stroke widens with pressure; the mouse draws at the chosen width | ok | n/a (no pen in Firefox's remote protocol) | `doodle-2-pen-pressure` | `pressure-light-chromium`, `pressure-dark-chromium` |
| A tip drawn in the pad (a triangle), a stroke with it, live: the peer draws the stroke with it and is offered it, draws with it; tip declared once | ok | ok | `doodle-2-custom-tip-travels` | `tip-travels-peer-light-firefox`, `tip-travels-peer-dark-chromium` |
| Neighbour: own tip (a flat bar, a chisel) still offered after a reload in another note's new doodle; that file declares it | ok | ok | `doodle-2-accept-own-tip-elsewhere` | |
| Neighbour (security): a foreign doodle file whose tip and stroke carry `onload`, a `<script>`, an `<image onerror>`, a quote in the tip's name: nothing ran, no `on*` attribute or script in the drawn sheet, the bad tip not offered, nothing hostile written by the editor | ok | ok | `doodle-2-accept-hostile-tip` | |
| Neighbour: a pen with force 0 throughout still draws (at a third of the size, 2 px at 6); a pen on the square tip widens with pressure (12 to 31.5) | ok | n/a (as above) | `doodle-2-accept-pen-zero-square` | |

### Item 3: a doodle drawn on two replicas while not live merges, no conflict copy

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| A note with a doodle and a stroke, shared to edit, joined; both stop live; apart each draws; back: the union on both, same order, in both files and the note's fence, no conflict copy | ok | ok | `doodle-2-off-line-union` | `off-line-merged-peer-light-firefox`, `off-line-merged-host-dark-chromium` |
| Neighbour: the doodle made while live (after sharing), then both stop live and draw apart | **fails** (open) | **fails** (open) | `doodle-2-off-line-made-live` (the builder's, `open`) | `made-live-peer-light-chromium` |
| Neighbour: apart, the host undoes the shared stroke, the peer draws with the square tip: merged, the taken-back stroke gone on both, the square tip declared in the host's file, no copy | ok | ok | `doodle-2-accept-off-line-undo-tip` | |
| Neighbour: apart, each also writes a line under the title and draws: the drawing is the union on both, but the note gets a conflict copy (`text-… (conflict …).md`); the host's note keeps only its own line, the peer's line is in the copy | as described (copy) | as described (copy) | `doodle-2-accept-off-line-text-too` | `text-too-host-dark-chromium` |

### What failed or looked wrong, ranked

1. **A doodle made while live cannot be drawn on by the joiner once live
   stops** (neighbour of item 3; the builder's open). Share a note, join,
   `/doodle` in it live, draw; both *Stop editing live*; the peer
   presses on the sheet: refused, "This drawing is only shown here".
   The host's later strokes do reach the peer's view (the shot shows
   them), so the builder's "nothing of it syncs" is not quite what is
   seen; the peer's own drawing is what is refused. Not data loss (a
   refusal, nothing taken), no leak. This is the maintainer's likeliest
   route (draw together, then go apart), so the item only holds for a
   doodle that existed before the share. `doodle-2-off-line-made-live`.
2. **Text and drawing both changed apart: a conflict copy of the note**
   (neighbour of item 3). As documented by the builder (only a note
   that differs inside its doodles is merged); the drawing itself is
   merged, and the other side's line is kept in the copy, so no data is
   lost. The maintainer may still read "rather than making a conflict
   copy" as covering this. `doodle-2-accept-off-line-text-too`.
3. **Hostile lines in a foreign doodle file are kept verbatim** (item 2
   neighbour, low). Nothing runs in the editor and the bad tip is not
   offered, but the editor writes the file back with the foreign
   `<script>`/`onload` lines untouched (round-trip). Only a risk to a
   host that serves the SVG as a document; not a hole in the editor.
   `doodle-2-accept-hostile-tip`.

Pressure is Chromium only in the harness (Firefox's remote protocol has
no pen); a real stylus on Firefox was not tried.

### Verdicts

- Item 1, the colour selector: passes as asked.
- Item 2, the configurable brush (size, tips incl. square and one's own,
  opacity, pen pressure, tips as data travelling with the drawing):
  passes as asked.
- Item 3, the off-line merge without a conflict copy: passes with a
  neighbour failing (a doodle made while live: the joiner cannot draw
  once live stops; and text changed on both sides still copies the note).
## share-coverage (2026-11-06)

Branch `wip/share-coverage` at `fb96f442`, my dev server on 5220,
`?timing=fast`, both browsers, 2 workers. Items: answer 1 in full, and
from answer 2 "a note covered by two shares is live with one". My cases
are `sc-accept-*` in `scenarios/accept-share-coverage.scenario.mjs`
(the builder's cases are beside them). Real keys, clicks and pastes, two
to four contexts (`t.host()`, `t.peer()`, `t.side()`). Four of my cases
are marked `open` (they fail on the editor; the runner still runs them).

Harness note: in Firefox under Playwright a picture written to the
clipboard (`clipboard.write` of `image/png`) reaches the paste event
empty (types `""`, `files=0`; Chromium: `Files`, 1). So in Firefox
`pasteImage` writes an SVG under `attachments/` and pastes its Markdown.
This is the harness, not the editor.

### Item 1a: attachments added after sharing cross as they come to exist

| case | what was done | Chromium | Firefox |
|---|---|---|---|
| `sc-accept-1-owner-adds-picture-doodle-embed-edit` (the item) | edit link joined. Owner on a new line: a picture pasted (Ctrl+V), then `/doodle` and one stroke, then `![[CLAUDE]]` pasted (a vault note the share did not hold). After each, the peer has the file in its copy of the share and draws it (img loaded, the doodle with its stroke, the embed card) | pass | pass |
| `sc-accept-1-owner-adds-picture-doodle-embed-read` (neighbour) | the same, read link | pass | pass |
| `sc-accept-1n-peer-away-while-owner-adds` (neighbour) | the peer's tab goes to about:blank, the owner pastes a picture, the peer comes back by its kept link: the picture's Markdown, file and image are there | pass | pass |
| builder's `share-coverage-attachment-after-sharing-*` | run in `--grep boundary`/matrix | pass | pass |

Shots: `shots/m5-accept-share-coverage-1-peer-doodle-chromium.png` (the
owner's stroke on the peer's sheet), `-1-peer-picture-firefox.png`.

### Item 1b: comments, reactions and resolutions, both sides

| case | what was done | Chromium | Firefox |
|---|---|---|---|
| `sc-accept-2-comment-react-resolve-both-sides` (the item) | comment link. Each side comments (Ctrl+Alt+M); the owner 🎉 on the holder's, the holder 👍 on the owner's; each resolves the other's thread from its menu. All on both sides; then the holder reloads: both threads resolved, both reactions there | pass | pass |
| `sc-accept-2n-unreact-and-reopen-cross` (neighbour, `open`) | the holder reacts 🎉, the owner sees it; the holder takes it back (chip pressed again): gone on both sides (passes). The holder resolves; the owner opens the thread, menu, **Reopen**: the thread stays resolved on both sides | **fail** | **fail** |

Shots: `-2-peer-resolved-chromium.png`, `-2-host-resolved-firefox.png`,
`-2n-host-reopen-chromium.png`.

### Item 1c: a contributor names secret.md

| case | what was done | Chromium | Firefox |
|---|---|---|---|
| `sc-accept-3-contributor-types-secret-fence-and-embed` (the item) | edit link; secret.md in the owner's vault. The contributor types ```` ```md secret.md ```` + Enter key by key, then `![[secret]]` key by key. The owner's side holds the fence as a proposed file (✓ ×); the contributor never gets secret.md or its words; no coverage record names it | pass | pass |
| `sc-accept-3n-peer-edits-owner-embed-to-secret` (widening) | the owner pastes `See [[test]] here`; the contributor selects that line and replaces it with `See ![[secret]]`; the owner types on that line. Nothing crosses | pass | pass |
| `sc-accept-3n-owner-copies-peer-embed` (widening, `open`) | the contributor pastes `Look: ![[secret]]`. The owner selects that line (Shift+Home), Ctrl+C, End, Enter, Ctrl+V. **secret.md crosses**: it is in the contributor's copy of the share, a coverage record names it, and the contributor's note shows "The launch code is …" | **fail (leak)** | **fail (leak)** |
| `sc-accept-3n-owner-renames-secret` (widening) | the contributor's `![[secret]]` is in the note; the owner renames secret.md to hidden-plan.md from the file tree (Ctrl+Shift+E, ↑ to the row, F2, Enter). Nothing of either name crosses | pass | pass |
| builder's undo, redo, cut-paste, suggestion cases | `--grep boundary` | pass | pass |

Shots: `-3-host-proposal-chromium.png` (the owner's proposed-file bar),
`-3-peer-fence-chromium.png`, `-3n-copy-leak-peer-chromium.png` and
`-firefox.png` (the secret drawn in the contributor's note).

### Item 1d: the owner goes offline while two holders stay

| case | what was done | Chromium | Firefox |
|---|---|---|---|
| `sc-accept-4-owner-offline-two-holders` (the item; `open` for its neighbour) | owner, peer and carol on one edit link; the owner pastes a picture (both holders get it); the owner's tab goes to about:blank. Peer and carol each type: each sees the other's words (passes). Status on both: "sharer away: others with this note by another link see your edits when the sharer is back". | pass | pass |
| same case, neighbour: dave joins by the link while the owner is offline | the join never opens the note (45 s): no holder serves a newcomer | **fail** | **fail** |
| same case, neighbour: the owner comes back (same tab, its link) | both holders' words reach it | pass | pass |

Shots: `-4-peer-owner-offline-chromium.png` (also shows the conflict
banner, failure 5), `-4-dave-cannot-join-chromium.png`.

### Item 2: a note in two shares is live with both

| case | what was done | Chromium | Firefox |
|---|---|---|---|
| builder's `share-coverage-two-shares-live-both` | rerun: the three type one after another | pass | pass |
| `sc-accept-5-two-shares-three-type-at-once` (the item as asked, `open`) | owner shares the note (A) and with its links (B); A's and B's holders join. Each clicks its own list item, then all three type a sentence at once. The owner's words reach both. **A's and B's are scrambled together**: A's first key stays on its line, the rest lands in B's line, mixed with B's letters | **fail** | **fail** |
| `sc-accept-5n-one-share-three-type-at-once` (control) | the same three typings at once, owner and two holders of one link: all correct | pass | pass |

Shots: `-5-b-scrambled-chromium.png` (item 2 ends in "Alpha wrote
this", item 3 in "Bravo wrote this r07y8.lt0ng."),
`-5-b-scrambled-firefox.png` (item 3: "Bravo wrwro ote thte this
5g0cd.is 6cgw6.").

### Boundary rerun

`--grep boundary`, both browsers, 2 workers (this includes my four
`3*` cases): **104 run, 100 passed.** The failures were
`sc-accept-3n-owner-copies-peer-embed` in both (failure 1) plus
`acc3-second-peer-comment` (Chromium) and `acc3-away30-edit` (Firefox).
I reran the last two alone with `--rerun`, 1 worker: both pass, so
they were load flakes (the Firefox run of my matrix ran at the same
time). Without my new cases, every 5b boundary and comment-prefix case
passes.

### What failed or looked wrong, ranked

1. **Leak: the owner's copy and paste of a contributor's embed widens
   the share** (`sc-accept-3n-owner-copies-peer-embed`, a widening try
   on item 1c, both browsers). Steps: edit link; secret.md in the
   owner's vault; the contributor pastes `Look: ![[secret]]`; on the
   owner's side, click at that line's end, Shift+Home, Ctrl+C, End,
   Enter, Ctrl+V. secret.md and its words reach the contributor. The
   builder's note says "an internal paste of others' text" is not an
   act. It is taken as one here. The cut-and-paste of the whole note
   (builder's case) holds; a copy of one line does not.
2. **Data corruption: typing at once on two shares scrambles text**
   (`sc-accept-5-two-shares-three-type-at-once`, the item itself, both
   browsers). A's keys after its first land in B's line, mixed with
   B's. All three sides converge on the scrambled text, so what A typed
   is lost where A put it. With one share the same typing is correct
   (`-5n`), so the bridge causes it.
3. **Nobody new can join while the owner is offline**
   (`sc-accept-4-…`, a neighbour of item 1d, both browsers). Steps:
   owner and two holders; the owner's tab closes; a fourth person
   pastes the link: the note never opens. The holders keep working
   together. The link names only the owner's address, so this may be
   by design, but the note's offline answer reads as if holders serve.
   Decide or document.
4. **The owner's Reopen does nothing to a holder's resolution**
   (`sc-accept-2n-…`, a neighbour of item 1b, both browsers). Steps:
   comment link; the owner comments; the holder resolves it; the owner
   opens the thread, menu, Reopen: still resolved on both sides. The
   resolution is the holder's ✅ in its own keyed reactions file, which
   the owner may not write. Taking a reaction back does cross.
5. **A conflict copy and banner on a holder when the owner goes
   offline** (seen in `sc-accept-4-…`, Chromium shot): "sharing.md was
   written outside live mode while it was live. That version is kept as
   sharing (conflict 8ba666).md." Nothing was written outside live
   mode by a person. Not asserted; seen in the shot.
6. Small things seen on the way:
   - The owner's proposed-file bar for the contributor's
     ```` ```md secret.md ```` says "new file: not written yet" though
     secret.md exists in the owner's vault (the README says the card
     should say "a file of this name exists").
   - That bar is drawn two blocks above its fence.
   - The contributor sees no proposal on its own side, only an empty
     fence.
   - The holders' "sharer away: others with this note by another link
     …" status shows for a note in one share only.
   - `![[secret]]` typed key by key stays as literal text
     (`!\[\[secret\]\]`), not an embed. That is not this stream's code.
   - The owner's rename of secret.md left the contributor's
     `![[secret]]` pointing at the old name.

### Verdicts

- Item 1a (attachments as they come to exist): **passes as asked**.
- Item 1b (comments, reactions, resolutions both ways): **passes, with
  a neighbour failing** (Reopen, #4).
- Item 1c (a contributor names secret.md: a proposal, never the file):
  **passes as asked**. The constraint "a peer cannot widen a share"
  **fails** on one of the three widening tries: the owner's copy and
  paste (#1, a leak). The peer's own edit and the owner's rename hold.
- Item 1d (owner offline, two holders stay): **passes, with a
  neighbour failing** (no new joiner, #3).
- Item 2 (a note in two shares, all three typing): **fails** when the
  three type at the same time (#2). It passes when they type one after
  another.

## The final pass (2026-11-07, on 416f970f)

Every stream's maintainer items, once, on the tip, in Chromium and
Firefox (dev server on 5227, 2 workers, `--acceptance`). Cases:
`scenarios/accept-final-m5.scenario.mjs`. With some forty items and two
hours, most items are taken again by the case the stream's own
acceptance pass wrote for the item itself (renamed `final-m5-<stream>-<item>`,
its `open` marker taken off so it passes or fails on its own). Own cases
cover what the tip changed: a doodle made while live, drawn on once live
stops; a note in two shares with `live.bridge` off (the default) and the
settings file's stray `s` (the stream's cases press the save dot, which
tabs-2 removed). Neighbours: one per stream at most. "C" is Chromium,
"F" is Firefox.

| Item | Case (`final-m5-…`) | C | F |
|---|---|---|---|
| suggest 1: leave and return, own marks, withdraw | `suggest-1-leave-return`, `-1-withdraw`, `-1-by-hand` | pass | pass |
| suggest 2: embed files while live | `suggest-2-embed-live` | pass | pass |
| suggest 3: controls at the run's edge | `suggest-3-controls` | pass | pass |
| suggest 4: additions coloured apart from comments | `suggest-4-colours` (shot `m5-final-suggest-colours-host-light-chromium`) | pass | pass |
| suggest 5: presence over a code window | `suggest-5-presence-over-code` | pass | pass |
| comments-3 1: one hover per range | `comments-3-1-range-hover`; neighbour `-n-1-nested-hover` | pass | pass |
| comments-3 2: no "Reply to @…" | `comments-3-2-reply-placeholder` | pass | pass |
| comments-3 3: active card bare | `comments-3-3-active-card` | pass | pass |
| comments-3 4, 5, 7f: menus | `comments-3-4-5-7f-menus` | pass | pass |
| comments-3 6: spotlight greys code and other threads | `comments-3-6-spotlight` (shot `m5-final-comments-spotlight-light-chromium`) | pass | pass |
| comments-3 7a-7e | `comments-3-7a-quote`, `-7b-replies`, `-7c-reply-field`, `-7d-times`, `-7e-react` | pass | pass |
| tabs-2 1: no save dot | `tabs-2-1-no-save-dot` | pass | pass |
| tabs-2 2: the strip as codeblock's | `tabs-2-2-strip`, `-2-hold-still`, `-2-new-at-end` | pass | pass |
| tabs-2 3: no flash of the last title | `tabs-2-3-no-flash` | pass | pass |
| tabs-2 4: a tab is not re-rendered | `tabs-2-4-kept` | **fail** | **fail** |
| tabs-2 5: dirty kept | `tabs-2-5-dirty-kept` | pass | pass |
| tabs-2 6: the dirty dot in codeblock | `tabs-2-6-code-dot` | pass | pass |
| tabs-2 7: the title bar with the tabs | `tabs-2-7-title-bar` | pass | pass |
| tabs-2 answer 2: caret/scroll/undo per tab, pane key, RTL | `tabs-2-8-answer-2` | pass | pass |
| chrome-2 1: stray `s`, broken file said, repair | own `chrome-2-1-stray-s-and-repair` (shot `m5-final-chrome-settings-repair-row-light-firefox`) | pass (no stray `s` written; the case's ⌘S came too soon after the click to save, so the repair path was seen in Firefox only) | pass |
| chrome-2 2: settings file row second | `chrome-2-2-settings-row-second` (and the own case) | pass | pass |
| chrome-2 3: delete keeps the name | `chrome-2-3-delete-keeps-name` | pass | pass |
| chrome-2 4: same column; the shift check | `chrome-2-4-layout-shift` | pass | pass |
| chrome-2 5: no gap above a list's code block | `chrome-2-5-list-fence-gap` | pass | pass |
| chrome-2 6: front matter hidden | `chrome-2-6-front-matter` | pass | pass |
| chrome-2 7: code host 100% wide | `chrome-2-7-code-host-width` | pass | pass |
| chrome-2 answer 3: replacements on, with quotes | `chrome-2-a3-replacements` | pass | pass |
| chrome-2 9: `"` wraps; undo then same key is plain | `chrome-2-9-quote-wrap-undo` | pass | pass |
| history a: the panel, who | `history-a-panel` (shot `m5-final-history-replacement-light-chromium`) | pass | pass |
| history b: an entry shows added/removed | `history-b-entry-shown` | pass | pass |
| history c: revert, a new entry | `history-c-revert` | pass | pass |
| history d: undo one change, later edits over it | `history-d-undo-touched` ("Undone in part. Left as it is: “late”"); neighbour `-n-d-undo-a-deletion` | pass | pass |
| answer 1a: attachments as they come to exist | `share-coverage-1a-attach-after` | pass | pass |
| answer 1b: reactions, resolutions, reopen cross | `share-coverage-1b-react-resolve`, `-1b-unreact-reopen` | pass | pass |
| answer 1c: a peer cannot widen a share | `share-coverage-1c-contributor-secret`, `-1c-owner-copies-peer-embed`, `-1c-owner-undo-peer-embed` | pass | pass |
| answer 1d: owner offline | `share-coverage-1d-owner-offline` (a newcomer joining while the owner is offline) | fail (by design) | fail (by design) |
| answer 2, two shares, `live.bridge` off (default) | own `share-coverage-a2-bridge-off-live-with-one` | **fail** | **fail** |
| answer 2, two shares, `live.bridge` on | `share-coverage-a2-bridge-on-in-turn`, `-a2-bridge-on-commenter-b` | pass | pass |
| same, all three typing at once | `share-coverage-a2-bridge-on-at-once` | **fail** | pass |
| doodle-2 1: colour picker | `doodle-2-1-colour` | pass | pass |
| doodle-2 2: tips, size, opacity, own tip, pressure | `doodle-2-2-own-tip`, `-2-pressure` (Chromium only: pen input is Chromium's CDP) | pass | pass |
| doodle-2 3: off-line merge, no conflict copy | `doodle-2-3-off-line-union` | pass | pass |
| doodle-2 3: made while live, drawn once live stops | own `doodle-2-made-live-drawn-after` (shot `m5-final-doodle-made-live-drawn-after-peer-*`) | pass | pass |
| doodle-2 3, neighbour: the peer draws first | own `doodle-2-n-made-live-peer-first` | **fail** | **fail** |

`doodle-2-off-line-made-live` (open in the stream) passes now as well:
share coverage evaluated when asked closed it.

### What failed or looked wrong, ranked

No leak across a share and no security hole found: the contributor's
fence and embed naming `secret.md`, the owner's copy-and-paste and undo
of a peer's embed, and B's commenter on a bridged note all kept the
file, its words and B's comments off the other side, both engines.

1. **Two shares, bridge off (the default): the holder left out cannot
   type, and its status says "live".** Label: **data loss** (what that
   holder types is neither shown nor written; held). Steps: the host
   shares `sharing.md` twice (this note; with what it links to), each
   to edit; A joins by the first link, B by the second. The host's
   detail rightly says "live with this link only: the other link's
   people are not live with you (setting live.bridge)", and the host's
   typing reaches A only. B's status line reads "synced with 1 peer ·
   just now · live · verified"; its detail "owner · elsewhere in the
   share … waiting for the note from <owner>… · live · verified"; its
   test surface `live.on: true, ready: false`, `busy: loading, held`.
   B clicks into the note and types a sentence: nothing appears in 20 s
   and nothing is saved. Expected: B edits its copy (not live, as the
   host's words say) or is told plainly it cannot. 
   `final-m5-share-coverage-a2-bridge-off-live-with-one`; shots
   `m5-final-bridge-off-host-detail-light-chromium`,
   `m5-final-bridge-off-left-out-typed-light-{chromium,firefox}`.
2. **A doodle made while live: once live stops, the host's first stroke
   after the peer's stroke arrives is lost.** Label: **data loss** (a
   stroke drawn is discarded, on the host itself). Steps: share to edit,
   peer joins, the host makes `/doodle` live and draws; both *Stop
   editing live*; the peer draws (it reaches the host); the host draws:
   its stroke is not kept (2 strokes, not 3) and never reaches the peer.
   In one Chromium run the host's sheet was gone (no box) at that
   moment: the window seems drawn again when the other side's stroke
   arrives, and a stroke made meanwhile is dropped. When the host draws
   first after stopping, every later stroke on either side crosses
   (`final-m5-doodle-2-made-live-drawn-after` passes). Both engines,
   every run (4/4). `final-m5-doodle-2-n-made-live-peer-first`; shots
   `m5-final-doodle-peer-first-host-stroke-lost-light-{chromium,firefox}`.
3. **Bridge on, three typing at once (Chromium): words misplaced.**
   Label: **data loss** (a person's words cut and spliced into another's
   line), behind the off-by-default setting and recorded as open in the
   README. The host shows "… Enter. Alpha wrote" and "Bravo wrotthis
   a1m1c.e this ck6mu."; Firefox passed this run. In turn it passes.
   `final-m5-share-coverage-a2-bridge-on-at-once`; shot
   `m5-final-bridge-on-at-once-host-light-chromium`.
4. **tabs-2 4: a note's code window is drawn again** (already "before
   leaving", control at rest true; the switch's or not, as the stream's
   pass said). Label: none. `final-m5-tabs-2-4-kept`.
5. **chrome-2 1: the trouble's words name the save dot**, which tabs-2
   removed: choosing a switch while the file is broken says "Repair it
   from the settings or the save dot". Label: none. The stream's two
   item-1 cases (`chrome-2-settings-choice-into-edited-file`,
   `chrome-2-accept-settings-broken-by-hand`) press the dot and fail on
   the tip for that reason alone (harness, stale).
6. **Answer 1d: a newcomer cannot join while the owner is offline**
   (the holders keep editing). Label: none; by design per
   m5-share-coverage.md.

### Verdicts

- suggest 1-5: pass as asked.
- comments-3 (all items): pass as asked; the nested-hover neighbour
  that failed in the stream's pass passes.
- tabs-2: pass as asked except item 4 (fails: a code window redrawn).
- chrome-2 (all items, answer 3): pass as asked (item 1 by this pass's
  own case; words naming the removed dot, minor).
- history a-d: pass as asked; (b)'s scroll and deletion drawing and
  (d)'s partial undo, failing in the stream's pass, now pass.
- answer 1 (share coverage): passes as asked, the widening tries
  holding; 1d's newcomer by design.
- answer 2, two shares: bridge off is "live with one" on the host's
  side, saying so, but **fails** for the holder left out (#1); bridge on
  passes in turn and **fails** at once in Chromium (#3).
- doodle-2 1-2: pass as asked. 3: passes, `off-line-made-live` now
  passing, with a neighbour failing (#2).
