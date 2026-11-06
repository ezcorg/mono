# Mission 5, stream `comments-3`: the comment marks, cards and panel after study 01

Branch `wip/comments-3`, worktree `/work/wt/comments-3`, cut from
`a4b90929`. Matrix: `src/typescript/markdown-editor/scenarios/accept-comments-3.scenario.mjs`
(11 scenarios, 22 runs). Budget 8 h; spent about 1.0 h by the clock
(18:16 to 19:14Z).

Every scenario was run on the base first (`1be161e2`): 4/22 passed (the two
`look` scenarios, which only take shots); every item's expectations failed
as described below. After: 22/22, light and dark acceptance runs too.

Shots in `docs/agent-2026-10-26/shots/`, 50%: the study
`m5-comments-3-reference-{rest,open,panel,panel-active}-{light,dark}-{1400,1000}.png`,
and beside it `m5-comments-3-look-{open,panel,panel-active}-{1400,1000}-{light,dark}-{chromium,firefox}.png`,
plus one per item, `m5-comments-3-<item>-<what>-{light,dark}-{chromium,firefox}.png`.

## 1. One hover and one box per range

**Reproduced** (`comments-3-1-range-hover`): a comment over
"*Italic* and **Bold** text" is four elements; pointing at " and " lit
that piece alone (`rgb(255,231,161)` against the others' `rgb(255,241,196)`),
and each piece's box started 3.0 px before the previous piece's last glyph
(504.4 vs 507.4: the `margin: 0 -3px` on every piece, whose background then
painted over the italic's last letter).

**Cause**: ProseMirror draws an inline decoration as one element per text
node; `:hover` and the padding/negative margin applied per element.

**Fix** (comments.ts `decorate`, new `comment-hover.ts`, styles.ts):

- One decoration per inline node of the range, each with the comment's
  class (`rangeClass(id)`, a 32-bit hash: ids hold spaces), and
  `is-start`/`is-end` on the range's ends. Only the ends get the 3 px
  padding and negative margin and the rounded corners.
- Pointing at a piece, the tag or the card in the panel lights every piece
  through a sheet of the view's own (`RangeHover`, scoped by
  `data-comments-view` on the editable), as `pointAt` does for
  suggestions: a class set on a piece would be a DOM change ProseMirror
  redraws. `:hover` is gone from the rule.
- Test surface: `state().comments.hovered`.

Alternative weighed: an overlay box per line from client rects (exact, no
seams at all), but it needs a re-layout on every edit, resize and fold;
the pieces approach keeps the browser's own line boxes. What remains: at
a seam inside a line the next piece's background still covers a glyph's
*overhang* past its advance (well under a pixel for the note's face),
not 3 px.

Verified: the scenario (both browsers; box edges read against DOM ranges
over the glyphs; hover from a piece and from the tag), vitest
"draws a range over marks in pieces…".

## 2. No `ezco-mde-comment-reply-to`; the placeholder

**Reproduced** (`comments-3-2-reply-field`): pressing "Reply…" gave
"Reply to @alice…" and a "Reply to @alice" head. **Fixed**: removed (and
`is-reply-composer`'s frame); the placeholder is "Reply…" for every
reply. Whom a reply answers is where its field stands: under the thread,
or inside a reply's own thread for a reply to it.

## 3. No background on the panel's active card

**Reproduced** (`comments-3-3-active-card-bare`: `color(srgb 0.96…)`).
**Removed**; the looked-at card stands out by its ink.

## 4. No menu button where only "Open as file" was; no "Open as file"

**Reproduced** (`comments-3-4-menus`): the reply composer had a chevron
holding "Open as file" only. **Fixed**: "Open as file" is offered nowhere
(menus, reply and new-comment composers); a chevron is drawn only when
there is something in it: a composer has none, and a reader who may not
write comments sees none on a reply (where the maintainer saw only "Open
as file"). A writer still sees Edit and Delete on every reply, anyone's
(the policy of `change` in comments.ts, unchanged; SESSION.md). `openCommentAsNote` and `addComment`/`replyToComment` with
`open` remain commands (TODO in comment-margin.ts until the maintainer
decides where it belongs).

## 5. Edit, Resolve and Delete grouped

**Reproduced** (`Edit | Resolve | Open as file | Delete | …`). **Fixed**:
the comment's menu is `Reply, React | Edit, Resolve, Delete | Show/Hide
comments panel, Close`; a reply's (one's own) `Edit, Delete`.

## 6. The spotlight

**Reproduced** (`comments-3-6-spotlight`): with a thread open, the code
window stayed at opacity 1 with its highlighting, the "embeds" link stayed
blue, and in the panel the other thread's card stayed at full strength
(it was in view).

**Fix** (styles.ts): while `is-spotlit`, links, wikilinks and footnote
marks take the receding mix of their colour; anything drawn in a box of
its own (`[contenteditable="false"]`: code windows, images, embeds,
cards, the front matter's widget; the outermost only, so nothing fades
twice; not tags, which recede by their rule, nor an inline thread's card)
goes to opacity 0.4. The margin carries `has-active` while a thread is
looked at, and its other cards recede (0.45, 0.8 pointed at), in view or
not, as the study's `.popen.spot .mcard:not(.active)`. The other
threads' words were already faint and grey; the scenario asserts them.

## 7. From study 01

### 7a. The quoted range in the first comment (panel)

**Reproduced**: no quote. **Built** (`comment-quote.ts`, the card's
`quoteBox`): in the panel, the comment's first bubble quotes its words
between byline and text, italic in the note's face on an amber rule; one
line with an ellipsis until the thread is looked at; then wrapped and
folded after four lines, with "Show more" / "Show less". The quote is
read from the note as it is and patched in place when the words change
(the card is not drawn again for it). Not in a floating card: it stands
under the words.

**Decision for rich ranges** (each tested once in vitest "quotes each
kind of range in one line"): prose, headings, list items, quotes,
callouts read as their words, marks and syntax left out, blocks joined by
a space; a code block (or front matter) by its first quoted line in
monospace, "…" after it if more; a table by its cells joined with " · ";
an image by its alt text (else its file name) and an embed `![[x]]` by
its name, both set apart in a small chip; links and wikilinks by their
text.

### 7b. Replies behind a count until interacted with

**Reproduced**: the panel card drew the whole thread. **Built**: a panel
card not looked at shows the comment alone and "N replies"
(`.ezco-mde-comment-replies-summary`, all depths counted); pressing it (or
the card, focusing it, ⌥↓) looks at the thread: the replies and the reply
field. Looked away, the count again. Floating cards (opened by their tag)
are always interacted with: whole thread.

### 7c. The reply field does not transform

**Reproduced**: the field and avatar were replaced by a framed bubble
with a head, a chevron and Cancel. **Built**: the foot is a grid (disc,
field); pressed, the composer is written inside the same field (same
border, radius, place and width; placeholder in the same type), 2 px
taller, growing with the text; Reply under it. **No Cancel**: Escape puts
it away (the draft kept, the field back and focused; Escape again closes
the card). The same field in a reply's thread for a nested reply.
Measured from the card's top (the note may scroll to show the button).

### 7d. Relative timestamps

**Reproduced** ("Sep 23, 10:05 AM", the muted menu colour). **Built**
(`ago`, `timeElement`, `refreshTimes` in comment-render.ts): `now`,
`5m`, `1h`, `1d`, `1w` (to four weeks), then the date (`Sep 23`, the year
when not this one); the full time in the title; 11 px in a quieter mix
(42 % ink). The margin's clock (30 s) updates each time's text node in
place: no element added or removed (vitest watches it with a
MutationObserver: character data only).

### 7e. React back in `ezco-mde-comment-reactions`

**Built**: React at the end of the reactions row, shown on the bubble
pointed at or holding the focus (always on coarse pointers). The row
stands whenever one may react, so hovering moves nothing; empty, it is
the button's height and hangs into the gap under the message
(`margin-bottom: -10px`) so threads stay tight. Decision weighed against
showing the row only on hover (moves the cards in an anchored panel) and
an absolutely placed button (covers the last line's end).

### 7f. Reply and React in the comment's menu

**Built**: first group of the comment's menu; React opens the reactions
by the row's React (where the reaction will show).

## Tests

- Matrix: 11 scenarios × 2 browsers, all green; light and dark acceptance
  runs green.
- vitest `comment-margin.test.ts` (44 + 4 new: pieces and hover, quote
  kinds, the panel's quote and count and the quote patched on an edit,
  the clock), `visible.test.ts` (React in the row, the reply field, the
  panel card's quote and count). Cases reading the m4 shapes were moved
  to the new ones (React by the byline, "Reply to @…", Cancel on a reply,
  Open as file through the menus; the long-form cases now call the
  commands).
- The m4 matrices (`accept-comments`, `accept-comments-2`,
  `accept-final-m4` c2-1) encoded the superseded decisions (no Reply in
  the menu, "Reply to @…", React in the byline): their helpers read the
  new shapes, their expectations follow the maintainer's new items.

## Gates

- typecheck clean.
- Scenarios, both browsers, 2 workers: `--grep accept-comments-3` 22/22
  (and light and dark `--acceptance` runs 22/22 each); `--grep
  accept-comments` (the three comments matrices) 117/120 with the 8 open
  runs failing as recorded; the three failures passed alone, both
  browsers (`accept-c2-1-reply-react-nested`, its frame check fixed for
  the new field; `accept-c2-2n-resolved-no-reopen-button` Firefox, the
  load flake m4 recorded); `--grep final-m4-c2` 6/6, `final-m4-b2` 6/6.
- vitest Chromium: comment-margin 47 + 1 expected fail; visible,
  rendering, comments, comments-feature, layout, list-alignment,
  codeblock, rail, nav-layout 66/66. Firefox: comment-margin, visible,
  rendering 61 + 1 expected fail.
- Whole `pnpm test:run` (Chromium, under the lock): 1272 passed, 2 failed
  (`sync-plugin` kitchen-sinks gate, `emoji-picker` ":" grid); both files
  82/82 alone (load flakes).

## For the lead

- Edit and Delete are offered on anyone's comment to anyone who may
  write comments (pre-existing; SESSION.md). Not changed.
- The empty reactions row costs about 10 px per message for React's
  place; the alternative (row on hover) moves anchored cards.
- "Open as file" is gone from the UI only; the commands stay.

## Fix round (after the critique, cases at 25468e02)

About 0.5 h by the clock (19:51 to 20:20Z).

1. **Overlap seams** (`comments-3-critic-overlap-seams`): a piece split by
   another comment kept `is-start`/`is-end` on every part. Now the range
   is one decoration and its reach is two one-character decorations of
   its own (first and last character), which no split can copy; an end
   inside or against another comment's range does not reach at all (it
   would cover that one's glyph). A range's first and last characters are
   now elements of their own: the scenarios' `selectWord` (shared) finds a
   word across the note's text nodes, `markedTextOf` reads pieces
   together, and the vitest cases read a range's words across its pieces.
2. **Show more dropped the focus** (`comments-3-critic-keyboard-focus`):
   the quote's Show more / Show less toggles in place (no render), and any
   render now gives the focus back to the control that held it (found by
   message, class and label), else to the card.
3. **Resolved ranges turned amber on hover** (`comments-3-critic-resolved-hover`):
   the hover rules skip `.is-resolved`.
4. Also: Shift+Tab from a panel card into the one above kept the focus
   there (`comments-3-fix-shift-tab`, the same give-back; not run before
   the fix); the reply field's Escape check now requires the card open,
   the field back in place and focused, then a second Escape closing it;
   the note's sentence on reply menus corrected (a writer sees Edit and
   Delete on anyone's reply); the item-1 hover shots retaken without the
   drag's selection; an image or embed inside the open range keeps full
   strength under the spotlight.

Gates: matrix (now 15 scenarios) green both browsers; `--grep
accept-comments` 125/128 with the 8 open runs failing as recorded, the
three failures (`cm2-critic-nested-by-keyboard`, Firefox
`cm2-2-resolve-by-menu` and `c1-not-live-comment-replicates`, load
flakes m4 recorded) 3/3 on rerun; `final-m4-c2` 6/6, `final-m4-b2` 6/6.
vitest Chromium comment-margin, visible, rendering, comments,
comments-feature, selection-menu, shortcuts all green; Firefox
comment-margin, visible, rendering, comments 75 + 1 expected fail.

## Fix round 2 (the acceptance pass, cases at f913f03b; rebased on c91c2e7b)

About 0.5 h (20:53 to 21:25Z).

1. **The panel's reply field ran past the frame** (`comments-3-acc-7c-field-panel`):
   `bringIntoFrame` acted only for floating cards. Now an anchored panel
   scrolls the note (its cards scroll with it), a list panel scrolls its
   list, and a `ResizeObserver` on the reply composer brings it into the
   frame again as it grows.
2. **An inner comment pointed at showed nothing** (`comments-3-acc-1n-nested`):
   a range wholly inside another's is all overlap, already drawn at rest
   in the hover tint; lit, it now takes the deepest tint. A range pointed
   at elsewhere is lit alike over its whole length, as before.
3. **A drag ending before a code window** (the acceptance's remark):
   the selection's range is trimmed to the characters it holds
   (`trimmedToText` in comments.ts, used by `startComment` and
   `addComment`), so an end at a block's opening or a code window's start
   no longer runs into it (vitest "trims a selection ending at a code
   window's start"). Firefox's "much further" is a selection that really
   reaches further (the harness's drag at a block's edge); not changed.
4. **Panel cards grey at rest (study 01)**: not changed. Full strength in
   view was the maintainer's own m4 item ("cards at full strength when
   their words are in view", m4-comments-2.md item 5); the study's grey
   would undo it. For the lead to ask the maintainer.
