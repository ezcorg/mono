# Mission 4, stream `comments-2`: the maintainer's follow-up on the comments landing

Branch `wip/comments-2`, worktree `/work/wt/comments-2`, cut from
`677ff8f2`. Matrix: `src/typescript/markdown-editor/scenarios/accept-comments-2.scenario.mjs`
(7 scenarios, 14 runs). Budget 4 h; spent about 0.9 h by the clock (22:27
to 23:18Z): item 1 about 0.45 h (sketches, build, tests), item 2 0.05 h,
item 3 0.1 h, item 4 0.2 h (with the re-wrap fix), item 5 0.1 h; the
matrix, docs and gates shared among them.

Shots are in `docs/agent-2026-10-26/shots/`, 50%, named
`m4-comments-2-<item>-<what>-<before|after>-<theme>-<width>-<browser>.png`
(the `m4-comments-2-before-*`, `-after-*` and `-reference-*` shots
without an item number are the earlier `comments` stream's item 2; its
`after` shots are this stream's "before" where no newer one was taken).
The reference is study 01 (`m4-comments-2-reference-{open,panel-active}-*`).

## 1. The expanded thread (`ezco-mde-comment-foot-row`)

**Reproduced** (`cm2-1-thread-{1400,1000}`, both browsers, failing
before): every message had a foot row (React ☺ and a reply-count pill
that also started a reply), the chevron's menu had the reactions grid and
Reply again, and under the thread "Reply…" and Resolve. React twice, Reply
three times. The replies stood in a bordered frame grown out of the pill.
Shots: `m4-comments-2-1-open-before-{light,dark}-{1400,1000}-chromium.png`,
`m4-comments-2-1-menu-before-{light,dark}-1400-chromium.png`.

**Sketches** (`m4-comments-2-1-sketches-{light,dark}.png`, static mock-ups
in the chrome's tokens):

- A, tools in the byline: React and (on a reply) Reply as glyphs at the
  byline's end, shown on the message pointed at, beside the menu's chevron;
  reactions given under the text; the comment's reply is the study's field
  at the foot; a reply to a reply is written right under it, indented,
  headed "Reply to @theo".
- B, a line under each message: reactions, then "React" and "Reply" as
  words, on every message; no field at the foot.
- C, one composer, aimed: the study's single field; ↩ on a message aims it
  ("Replying to @theo ×"), the message answered washed.

**Decision: A.** It is the quietest (nothing shows under a message unless
it has reactions; the tools appear on the message reached for, as the
study shows nothing until asked), it keeps study 01's thread foot as is
(avatar and "Reply…"), and the composer always stands where the reply
will appear, which is what makes it read as a reply to the message above
it. B puts a line of words under every message (busy at three messages);
C separates the composer from the message it answers.

**Built** (comment-margin.ts, styles.ts):

- A message: byline (avatar, who, when, [–], then `.ezco-mde-comment-tools`:
  React `.is-react`, Reply `.is-reply` on replies only, the chevron), text,
  reactions given (`.ezco-mde-comment-reactions`, only when there are some).
  The tools are at opacity 0 until the message's bubble is hovered or holds
  the focus (always shown under `@media (hover: none)`).
- The comment's replies flat under it (`.ezco-mde-comment-thread`), as the
  study's conversation; a reply's own replies indented on a neutral rule
  (`.is-nested`), behind "N replies" until opened, "Hide replies" after.
- Under the comment's thread, `.ezco-mde-comment-reply`: the avatar and
  "Reply…"; pressed, the composer takes its place. A reply to a reply opens
  in that reply's thread. Either composer is `.is-reply-composer`: framed in
  the accent, headed "Reply to @who" (`.ezco-mde-comment-reply-to`).
  Cancel on a nested reply only puts its composer away (the thread is still
  being read); on the comment's reply it closes the card as before.
- The menu: Edit, Resolve/Reopen, Open as file, Delete, Show/Hide comments
  panel, Close. No Reply, no reactions grid.
- Gone: the foot row, the count pill, its morphing frame (`grow`,
  `closeThread`, `MORPH`), the reply placeholder's bug (`Reply to @…`: it
  took the first character of the byline).
- Storage unchanged (the same `replyToComment`, `reactToComment`).

Seen after: `m4-comments-2-1-open-after-*`, `-1-nested-after-*`,
`-1-reply-to-after-light-1400-chromium.png` (the nested composer under
theo's reply, "Reply to @theo", the rule on its left),
`-1-menu-after-*` (the menu without Reply or reactions). The card is now
close to the reference's: messages flat, the field at the foot.

Verified: `cm2-1-thread-*` (one React per message, Reply only on
replies, one field, no frame; the menu without Reply or grid; 🎉 on the
reply; a nested reply posted under theo's, drawn at depth 2; a reply to
the thread drawn last at depth 1), both browsers. vitest
`comment-margin.test.ts` (rewritten cases: the tools, the nested composer,
the reactions from the byline, no menu grid), `visible.test.ts` (a new
case: tag, byline, text, the tools pointed at, a reaction, "Reply to",
the field, a panel card).

## 2. No Resolve button

**Reproduced** (`cm2-2-resolve-by-menu`): "Resolve" under the thread.
**Removed.** The other routes, which were there and stay: the chevron
menu's Resolve / Reopen (the same commands), and a ✅ reaction (resolution
is a ✅: `RESOLVED` in comments.ts; React's grid or its full picker gives
it). Nothing else is lost: the tag fades as resolved, the byline's
"Resolved" mark, `comments.showResolved`. Verified: the scenario resolves
and reopens from the menu and resolves by ✅; `accept-comments`'s
`c1-open-resolve-crosses-share` now resolves from the menu too.

## 3. No `ezco-mde-comment-margin-head`

**Reproduced** (`cm2-3-panel-without-head`; before shot
`m4-comments-2-3-panel-before-{light,dark}-1400-chromium.png`: "1 COMMENT"
and the chevron). **Removed**, with its sticky rule and the head key. Where
each switch went:

- "Anchor comments to text" → `comments.anchored` (settings schema; the
  toolbar's settings mode, `settings.yaml`). The panel follows the
  setting as it changes (`settingsChanged`).
- "Show resolved (n)" → `comments.showResolved`, the same way.
- "Hide comments panel" → ⌘⇧M, the palette's "Toggle comments panel", and
  a panel card's menu ("Hide comments panel"; "Show in comments panel" from
  a card under its tag).

No new palette commands were added: the settings mode of the palette is
where settings are switched. Verified: the scenario (no head; anchored off
makes a list, back; a resolved comment leaves and returns with
`showResolved`), `comment-margin.test.ts` (the setting in place of the
menu), `rendering.test.ts` (the panel card's colours in place of the
head's). After: `m4-comments-2-3-panel-after-{light,dark}-{1400,1000}-chromium.png`.

## 4. No automatic sliding panel

**Reproduced** (`cm2-4-narrow-{800,600}`): at 800 and 600 wide, ⌘⇧M laid
the panel over the note's right edge (`.ezco-mde-comment-overlay-frame`,
360 px over the text), which slid in, rested at the edge with a handle
when the pointer left, and slid back by itself when a comment was looked
at (`resting.wake()`). Shots: `m4-comments-2-4-narrow-before-{light,dark}-800-chromium.png`.

**Removed**: the overlay (`placeOver`, `unplaceOver`, `fit`, the handle,
`restable`, `followPage`), its styles, and the `wanted` rule that made a
host-asked panel float instead. The panel opens on request only (⌘⇧M, the
palette, a card's menu, or the host's `layout`/the reader's kept
`comments.panel`) and never by itself.

**What a narrow window shows instead** (`decide`): the panel stands
beside the note whenever it can: at the note's measure; else the note
narrowed to 400 px and the panel 240; else, in a narrow window, the note
to 260 px and the panel 188 (the study's step under 640 px). With less
room (about under 450 px past the rail and gutter, e.g. 600 wide with the
outline shown), there is no panel: a thread opens under its tag as with
the panel put away; the choice is kept, and the panel is back when the
window widens. Shots: `m4-comments-2-4-narrow-after-{light,dark}-800-chromium.png`
(the note narrowed, the card level with its words beside it),
`-4-narrow-after-*-600-chromium.png` (no panel, the card under the tag).

**Found and fixed on the way**: showing the panel re-wraps the note (its
column narrows) and the page jumped elsewhere (at 1000 wide, into a code
block far above the comment; seen in the first after shot). `relayout`
now keeps the line in the middle of the frame where it was. Verified by
`cm2-1-thread-1000`'s last step (the words still in view after ⌘⇧M).
Open: a window resize that switches the panel on or off does not keep the
place (SESSION.md).

Verified: the scenarios (no overlay, no handle; the panel left of nothing,
right of the text; nothing moves when the pointer leaves; ⌥↓ brings no
panel out), `comment-margin.test.ts` (560 wide beside a narrowed note, 380
none), `rendering.test.ts` (1000 wide: beside, the note narrowed, no
overlay).

## 5. Cards at full strength when their words are in view

**Reproduced** (`cm2-5-in-view-full-strength`): every panel card was grey
(`--ezco-mde-comment-quiet`) at opacity 1 wherever its words were;
nothing followed the scroll in the anchored column (`spy` ran for a list
only).

**Built**: `spy` runs for both the column and the list, on every scroll
frame and layout pass, and turns `is-in-view` on a card whose words
intersect the frame (a comment on the whole note always is). A class
turned only when it changes (no element added or removed). Styles: a
panel card rests grey at `--ezco-mde-comment-quiet-opacity` (0.55 light,
0.5 dark, a token); in view, hovered, looked at or focused, ink at
opacity 1 (a 180 ms transition, not a flash).

Verified: the scenario (two comments far apart; at the top the top one at
opacity 1, the other quiet; scrolled by wheel and to the other, they swap;
`watchChrome`: 0 added, 0 removed in the comments panel while scrolling),
both browsers; `comment-margin.test.ts` (new case, list and column:
computed opacity 1 in view, ≤ 0.6 out, a `MutationObserver` on the margin
seeing no child added or removed while scrolling; hovered, full).
Shots: `m4-comments-2-5-strength-{top,scrolled}-after-*`.

## Gates

- typecheck clean; `pnpm build` clean.
- Scenarios, both browsers, 2 workers: `--grep accept-comments-2` 14/14
  (light and `--dark` acceptance runs too); `--grep accept-comments`
  (both matrices) 60/60, the 8 open runs failing as recorded.
- vitest Chromium: comment-margin 43 + 1 expected fail; comments,
  comments-feature, layout, list-alignment, codeblock, rail, nav-layout,
  visible, settings, shortcuts 81/81 (and visible's new case); rendering
  4/4.
- vitest Firefox: comment-margin, comments-feature, comments, visible,
  rendering 70 + 1 expected fail, 1 load flake (visible's terminal case,
  passes alone); layout, list-alignment, rail, nav-layout, settings 54
  pass; failing: the three `codeblock.test.ts` cases that fail on the
  base commit (m4-comments.md) and `shortcuts.test.ts`'s file-tree case
  (the tree's row takes no focus in Firefox; also alone; not comments',
  in SESSION.md).
- `pnpm test:run` (Chromium): 1252 passed, 4 failed. Alone: block-actions
  27/27, presence 8/8, sync-plugin 76/76 (load flakes); comment-margin's
  "lists every comment in a panel…" was this stream's: the place kept on
  re-layout was restored a frame later over the test's own scroll, and
  quieted the spy. Fixed (restored only when the note re-wrapped, and a
  frame later only if nothing scrolled it meanwhile); comment-margin and
  rendering 47/47, Firefox comment-margin 43/43.
- After that fix, `--grep accept-comments` both browsers: 59/60, the one
  (`c1-critic-unshared-note-comment-stays-home`, Chromium: a double click
  selected nothing under the load) 3/3 alone.

## For the lead

- Item 4's narrowest step (no panel under about 450 px of room) is a
  choice: the alternative is a panel squeezing the note below 260 px.
- The tools at the byline are hidden until the message is pointed at; on
  touch they always show. If the maintainer wants React always visible,
  it is one rule (`.ezco-mde-comment-tools` opacity).
- Commit trailers say Claude Opus 5.5 (the model that wrote them), not
  the brief's Fable 5.1.

## Fix round (after the critique, cases at ea29f239)

About 0.1 h by the clock (23:28 to 23:33Z).

1. **Nested replies by keyboard lost the focus.** Enter on a reply's "1
   reply" (or "Hide replies") draws the card again, and the focus fell to
   the body. Now it goes to what the press opened (the nested thread,
   focusable with `tabIndex = -1`, so the next Tab reaches its first
   control) or to the "N replies" toggle that replaces the hidden thread
   (`focusAfter`). `cm2-critic-nested-by-keyboard` green, both browsers.
2. **A window resize with the panel out lost the reading place** (1400 to
   800 put the paragraph off screen in Chromium). Each layout pass with
   the panel out now keeps the place in the middle of the frame and the
   note's width (`kept`, taken again as the reader scrolls); a pass that
   finds the note re-wrapped puts the place back. `cm2-critic-resize-keeps-place`
   green both browsers, its `open` marker dropped; the SESSION.md entry
   removed.
3. Recorded, not done:
   - A thread opened with ⌥↓ is not reachable by Tab from the note (the
     card is outside the note's tab order; likely older than this stream).
   - With about 420 px of room the floating thread card is 64 px wide
     (older: the card's `min(320px, 100%)` against a narrow note).
   - At 800 wide the panel card's byline is cut ("@alice S…"): the 188 px
     panel step is this stream's recorded choice.
   - Reopen removes only the reader's own ✅: a comment someone else
     resolved stays resolved (SESSION.md).

Gates: `--grep accept-comments` (both matrices with the critic's cases),
both browsers, 2 workers: 64/64, the 8 open runs failing as recorded.
vitest comment-margin, rendering, visible: Chromium 55/55, Firefox
(comment-margin, rendering) 47/47.

## Fix round 2 (the acceptance pass, cases at 63526073)

About 0.4 h by the clock (23:53 to 00:16Z).

1. **Reply… put the composer's buttons under the frame** (both browsers,
   the nested composer too). The growth's smooth scroll was cut short by
   the composer's own caret scrolling in Chromium. A reply's composer is
   now brought into the frame a frame after it takes the focus
   (`bringIntoFrame`: the note's end grown where it cannot scroll so far,
   a layout forced, the scroll at once). `accept-c2-1-reply-react-nested`
   green, both browsers, twice.
2. **The panel never came back after a window too narrow for it.** With
   no room the margin floats and is hidden with nothing open, and the
   layout pass returned on `hidden` before deciding again. It now decides
   first. The reading place is kept while the panel is asked for, shown or
   not, so the way back keeps it too. `accept-c2-4n-resize-with-panel`
   green, both browsers, three times.
3. **Ctrl+End left the panel's card at its old place** (Firefox). The
   note's scroll now schedules a layout pass as well as the spy (once a
   frame at most): the cards are placed again and their in-view state
   follows any scroll. `accept-c2-5n-keyboard-scroll` green, both browsers.
4. **⌘⇧M's choice lost over a quick reload** (Chromium 3/6): the setting's
   write was in flight. The write is now counted as busy on the test
   surface (`testing.track('comments-panel-choice', …)`), so `idle` waits
   for it. `accept-c2-4n-reload-keeps-choice` green 3/3, both browsers. (A
   person reloading within the write's few milliseconds could still lose
   it; the write is the settings file's.)
5. **Also**: the card's chevron now acts on the press, as a tag does (a
   card drawn again between press and release lost the click). Still
   seen under load in Firefox, once per full run: the first chevron press
   after resolving opens no menu (`accept-c2-2n-resolved-no-reopen-button`,
   `cm2-2-resolve-by-menu`; 3/3 alone). Cause not found; recorded in
   SESSION.md.
6. Recorded, not done: times cut in nested bylines ("Sep 23, 1…": the
   nested column is narrower and the byline does not wrap).

Gates: `--grep accept-comments` (both matrices, the critic's and the
acceptance cases), both browsers, 2 workers: 96/98, the 8 open runs
failing as recorded; the two failures load flakes, 3/3 alone each
(`cm2-critic-nested-by-keyboard` Chromium: the card drawn again under the
press; `accept-c2-2n-resolved-no-reopen-button` Firefox, item 5). vitest
comment-margin, rendering, visible: Chromium 55/55; Firefox
(comment-margin, rendering) 47/47.
