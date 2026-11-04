# M4, stream `files-collab` (B1): suggested files and `codeblock` in collaboration

Built on `wip/files-collab` from `c99bc398`. The brief:
`/work/wt/briefs/m4-files-collab.md`. Matrix:
`src/typescript/markdown-editor/scenarios/accept-files-collab.scenario.mjs`.

## The analysis: where collaboration stops at the fence, and why

The maintainer: "none of the collaborative editing features considered
how they would interact with `codeblock`. It would have been intuitive to
build the same features into `codeblock`, and have `markdown-editor`
override functionality and restyle components as necessary."

### What a fence is to ProseMirror

`ezcodeBlock` is a textblock (`code: true`, text content) whose node view
(`extensions/codeblock.ts`) is a whole CodeMirror editor with **no
`contentDOM`**. Three facts follow, and every collaborative failure in
the brief is one of them:

1. **The text is visible to the data layer.** The fence's characters are
   ordinary ProseMirror text, so the CRDT binding sees them like any
   paragraph's: `live/index-map.ts` counts one Automerge unit per
   character inside a fence (`amSize`, `amIndex`, `pmPosition` make no
   exception for code), `sync-plugin.ts` turns a peer's patch inside a
   fence into a ProseMirror step, and the node view's `update` diffs the
   new text into CodeMirror. Typing, live edits, presence cursors (an
   Automerge cursor naming a character) and suggestion ranges are all
   *correct as positions* inside a fence.
2. **Nothing drawn by ProseMirror reaches inside.** ProseMirror renders a
   node view's inner content only through `contentDOM`. A decoration at a
   position inside the fence (a widget, an inline decoration) is handed
   to the node view's `update(node, outer, inner)` as `innerDecorations`
   and drawn by no one: the codeblock's `update` read the outer ones
   (tabs, fold) and ignored the third argument. So:
   - a peer's caret in a fence (`workspace.ts` `presence`, a widget at
     the caret) is not drawn (bug 4);
   - a suggestion inside a fence is `shape: 'inline'` (`shapeOf`: the
     change is inside one textblock), drawn as an inline `del` decoration
     and an `ins` widget inside the fence: not drawn (bug 5);
   - a suggestion removing a fence strikes the block (a node decoration
     on the outer element: drawn) but its ✓/× go "at the end of the last
     struck block's text" (`at = pos + node.nodeSize - 1`, inside the
     fence): not drawn (bug 2).
3. **A suggested block is not a node.** A block suggestion is drawn as
   widgets of serialized blocks (`suggestionSerializer`, DOMSerializer):
   a widget runs no node view, so a suggested fence could never be
   CodeMirror, and became a hand-made card (`.ezco-mde-suggestion-fence`:
   a name row and a `<pre>`). Everything the editor does to real fences
   (window chrome keyed off `.cm-editor[data-fence]`, code-runs and
   code-tabs grouping, highlighting, the toolbar's name) is keyed to
   nodes, so adjacent suggested fences are two cards, not one tabbed
   window (bug 1.1). The suggester's caret in such a card is placed by
   `heldCaretPosition`/`offsetInGroup` counting characters across every
   drawn piece of the group (`.ezco-mde-suggestion-ins[data-suggestion]`),
   head rows included, so it lands in the wrong card and column (bug 1.2).

### Where each primitive lives today, and where it stops

| primitive | file | stops at the fence because |
|---|---|---|
| CRDT binding (local change → ops, patch → step) | `live/sync-plugin.ts`, `live/index-map.ts` | does not stop: text is text |
| Position map (note ↔ CRDT) | `live/index-map.ts` (`amIndex`, `pmPosition`) | does not stop |
| Caret drawing (peer bar + name tag) | `live/workspace.ts` `presence().decorate` | a PM widget; inside a fence it is an inner decoration of a node view without `contentDOM` (fact 2) |
| Caret reporting (tests) | `testing.ts` `drawnCarets` (`posAtDOM` of `.ezco-mde-presence`) | only the PM widgets; no line/column, no rect |
| Selection | nowhere: presence sends the head only | B3 does prose; nothing for code |
| Suggestion inline (struck + inserted + ✓/×) | `workspace.ts` `suggestionsPlugin` | inner decorations (fact 2) |
| Suggestion of whole blocks | `workspace.ts` `shapeOf`, `suggestionSerializer` | a widget is not a node (fact 3): fences as cards |
| Proposed file (owner's consent) | `live/fence-files.ts` | applies to *every* name not covered by the share, the owner's own included (bug 3) |
| Fence-file writing | `live/fence-files.ts` (the note's writer) | fine once the path is consented |
| Name ↔ attrs | `codeblock.ts` `syncFileAttrs`, codeblock's `detached` | fine; tabs read node attrs (`code-tabs.ts` `labelOf`) |

### Why it went this way

Each stream solved its feature in ProseMirror terms, where the note's
other blocks live: presence as PM widgets (A5), suggestions as PM
decorations and serialized widgets (m3 live-components), the
consent row as a PM widget above the fence (fence-files). CodeMirror was
treated as an opaque atom whose only collaborative duty was to stay in
step with the note's text (the node view's diff in `update`), which it
does. No API existed for a host to draw *into* a codeblock, so each
feature degraded at the fence (a card, nothing, a button placed where
it cannot show) instead of asking codeblock to draw it. The card was an
explicit choice ("a fence's node view is CodeMirror, which a widget does
not run"), made because the suggestion was a widget, not a node.

### The design: codeblock owns the drawing, the editor feeds it (built)

codeblock (`src/collab.ts`, new, exported from its index, part of
`codeblock()`'s extensions so every host gets it) owns two decoration
APIs on a CodeMirror editor, positions in the editor's own document:

```ts
/** Another person's caret (and selection) in this code. */
interface PeerCaret {
    key: string; name: string
    head: number; anchor?: number       // a selection when anchor ≠ head
    attributes?: Record<string, string> // the host's hooks: data-author-hue …
}
const setPeerCarets: StateEffectType<PeerCaret[]>
function peerCaretsOf(view): { key; head; anchor; line; column; rect }[] // drawn, measured

/** A change someone proposes to this code. */
interface CodeSuggestion {
    id: string
    from: number; to: number            // the code it replaces (struck)
    insert?: string                     // what it proposes there (drawn after)
    lines?: 'inserted' | 'deleted'      // every line proposed, or removed
    attributes?: Record<string, string>
    controls?: () => HTMLElement        // the host's ✓/× after its end
}
const setCodeSuggestions: StateEffectType<CodeSuggestion[]>
```

The classes are codeblock's (`cm-peer-caret`, `-bar`, `-name`,
`cm-peer-selection`, `cm-suggestion-ins`, `cm-suggestion-del`,
`cm-suggestion-line-ins`/`-del`), with a neutral base theme; the editor
restyles them in `styles.ts` with its author hues and meaning colours,
and supplies the controls (the same pill as in prose).

The editor wires them without new plumbing: the presence and suggestion
plugins keep making decorations at the positions they already compute,
and mark the ones meant for code with a spec (`spec.peer`,
`spec.codeSuggestion`). The fence's node view reads its
`innerDecorations` (`forEachSet` → `find()`, both public) at creation and
in every `update` (ProseMirror calls it whenever they change) and
dispatches `setPeerCarets` / `setCodeSuggestions` to its CodeMirror. One
path for every kind of inner drawing; the node view knows no live
module.

A **suggested fence** is drawn by codeblock too: the block widget for a
suggested run of fences builds a read-only, `detached` CodeMirror with
`codeblock()` (its toolbar naming the file, the language highlighted,
the window chrome through `data-fence`), every line marked
`lines: 'inserted'`, and the group's fences as its tabs
(`ToolbarHost.tabs` answered by the widget: a tab press shows that
fence's code); the controls go in through `controls`. The suggester's
caret in it is a `PeerCaret` of that CodeMirror (the group's character
offset mapped to the fence and its offset).

The cursor API (`editor.storage.testing.state().live`): `self` (this
page's caret: note position, and in a fence its index, path, line and
column, and the drawn rect), `carets` (each person's: key, name, note
position, fence/line/column), `drawnCarets` (each drawn: key, the same
position fields, the bar's rect and the x of the character it follows,
from a DOM `Range`), read from the PM widgets in prose and from
`peerCaretsOf` in code. The presence message gains `anchor` (an
Automerge cursor, as `cursor` is) for a selection; B3 draws prose
selections from the same field.

**Bug 3** is not a drawing problem: the consent rule ("a fence a peer
names after any other file is proposed") was applied to the owner's own
names. A name given in this replica's own field by the note's writer is
its person's consent (`consentTo` at naming): created and written as off
line, and `covers` counts consented paths (so the block stays detached
and is not taken for a private 5b file).

### What moves, what stays

- Moves to codeblock: drawing of carets, selections and suggestions
  inside code; the suggested fence's window.
- Stays in the editor: what a suggestion *is* (grouping, `shapeOf`,
  accept/reject, proposals), presence messages and Automerge cursors,
  the controls' look and keys, the styling.
- Out of scope here: prose selections (B3); a suggested fence joining an
  *existing* group's tabs (the suggested run is its own window; joining
  the note's group needs the code-tabs plugin to count widgets);
  persisting consent across sessions (a reload of a consented file
  outside the share falls back to 5b's rules); a suggestion that changes
  a fence's name (attrs) without its text is drawn as a whole-block
  replacement, as before.

## Reproduced (before any fix)

Run: `--grep accept-files-collab --acceptance`, both browsers, on
`c99bc398` (`tmp/fc-before`, `tmp/fc-brisk`).

- **1.1** reproduced, both browsers: the owner draws two cards
  (`.ezco-mde-suggestion-fence`), no window, no tabs
  (`fc-1-suggested-files-*`).
- **1.2** reproduced, both browsers: the commenter's caret, at the end of
  `print("hi")` in the second file, is drawn by the owner inside the
  *first* card after `#` (the character count runs over both cards).
- **1.3** not reproduced: with "+" for the second fence, waiting for each
  name to be sent or typing straight on (`-waited`, `-brisk`), both names
  reach the note, the owner's accepted window and both files. Seen
  instead: the hidden tab's toolbar keeps stale tabs (`[hello, hello]`),
  invisible while hidden.
- **2** reproduced, both browsers: the struck fence on the owner, no ✓/×.
- **3** reproduced, both browsers: off line the file is created
  (`fc-3-new-file-not-live` passes); live the owner gets "new file: not
  written yet" with ✓, nothing written.
- **4** reproduced, both browsers, both directions: no caret drawn in a
  fence.
- **5** reproduced, both browsers: nothing drawn on the owner.

## What was built

### codeblock: `src/collab.ts` (new, in every `codeblock()`)

- `setPeerCarets` / `PeerCaret { key, name, head, anchor?, attributes? }`:
  a caret (an empty inline widget, bar and tag out of the flow, as the
  editor's prose caret) and a selection mark; mapped over local edits.
  On the first line the tag goes under the line (the scroller clips
  above it). `peerCaretsOf(view)` measures each: line, column, the bar's
  rect, and `charEdgeX` (the edge of the character it follows, from a
  DOM `Range` over the line's own text nodes, widgets left out).
- `setCodeSuggestions` / `CodeSuggestion { id, from, to, insert?, lines?,
  attributes?, controls? }`: struck code (`cm-suggestion-del`), proposed
  text after it (`cm-suggestion-ins` widget), every line proposed or
  removed (`cm-suggestion-line-ins/-del`), the host's controls after
  (`cm-suggestion-controls`).
- A neutral base theme with CSS variables; the editor restyles in
  `styles.ts` (author hues, `--ezco-mde-danger`, `--ezco-mde-comment-color`).
- Test: `src/collab.browser.test.ts` (4: columns 0, after a tab, after
  `x`, after wide characters, the bar centred on the edge within 1 px; a
  selection; mapping; suggestions drawn and pressed).

### markdown-editor

- `extensions/code-inner.ts` (new): the spec protocol (`codePeer`,
  `codeSuggestion`), `innerDrawings(inner)`. `extensions/codeblock.ts`: the
  node view reads `innerDecorations` at creation, after its state is
  replaced, and a microtask after every `update` (an `update` can run
  inside a CodeMirror update; a dispatch there throws), and the text
  diff's `updating` guard is reset in a `finally`.
- `live/workspace.ts`: presence draws a caret in a fence as a `codePeer`
  widget, with the selection (`anchor`, a second Automerge cursor in the
  presence message); a suggestion inside a fence is a `codeSuggestion`
  (bug 5); a struck fence gets its code struck and, when it is the last
  block taken out, the controls after its code (bug 2); a run of
  suggested fences is one code window (bug 1.1).
- `live/suggested-code.ts` (new): the suggested window: a read-only
  `detached` CodeMirror per fence with `codeblock()`, tabs for the run
  (the fence a suggester types in shown first), every line proposed, one
  pair of controls (the shown fence's) with the proposed-file tag
  ("new file", "a file of this name exists", "a hidden path") beside it.
  The suggester's caret in it is a peer caret of that window
  (`showHeldCaret`, placed by the suggestion's character count: bug 1.2).
  Without an editor filesystem the old card stays (a fallback only).
- Bug 3, `live/fence-files.ts`, `share-paths.ts` (`nameOwn`), `share.ts`
  (`covers`): a name given in this replica's own field (`NAMED_HERE` meta
  from `syncFileAttrs`) by the note's writer, for a file the vault does
  not have, is the person's own new file: covered, written as off line,
  nothing proposed. An existing file outside the share keeps 5b's rule
  (holes H4: shown from disk, kept out of the note).
- `testing.ts`: the cursor API (`live.carets`, `live.drawnCarets`,
  `live.self`, each a `CaretPlace`; README "The test surface").

### Decisions and alternatives

- **innerDecorations, not a channel of its own.** The plugins already
  compute positions inside fences; ProseMirror maps them and tells the
  node view when they change. A registry keyed by fence position (the
  other way) would have to be mapped and invalidated by hand.
- **A suggested fence as a real codeblock in a widget**, not the
  suggestion put into the host's document: the m3 reason stands (the
  note stays the CRDT's mirror). The cost: a CodeMirror per suggested
  fence while it shows; it is rebuilt when the suggestion's text changes
  (its widget key holds the content), like every suggested block.
- **The window shows the fence being typed in** (where a held caret
  stands): otherwise the owner sees the first tab and no caret.
- **Own names only for new files**: first built for any name, it broke
  holes H4 (the owner picking an existing private file outside the share
  would have made it the note's text); the rule now asks the vault.

## Item by item

| item | reproduced | fixed | scenario | tests |
|---|---|---|---|---|
| 1.1 owner renders suggested files differently, no tabs | yes, both | yes: a codeblock window, tabs for adjacent fences | `fc-1-suggested-files-{waited,brisk}` | components `a commenter’s file, accepted` |
| 1.2 suggester's caret misplaced | yes, both (in the wrong card) | yes: drawn in the fence by codeblock, column equal, bar on the char edge | `fc-1-*` | |
| 1.3 names lost on accept ('text' 'text') | no (both paces, both browsers; each tab pressed on both sides after ✓) | **open**: not reproduced, cause unknown | `fc-1-*` asserts both names on both sides after ✓ and after each tab press | |
| 2 removed fence has no ✓/× | yes, both | yes | `fc-2-fence-removed` | |
| 3 owner prompted for own new file | yes, both | yes (new files; existing ones keep 5b) | `fc-3-new-file-not-live`, `fc-3-new-file-live` | holes H4 still passes |
| 4 peer caret/selection in a fence not drawn | yes, both directions | yes, caret and selection | `fc-4-caret-in-fence` | codeblock `collab.browser.test.ts` |
| 5 suggester's edits in a fence not shown | yes, both | yes; ✓ writes the file | `fc-5-suggested-edit-in-fence` | |
| cursor API | — | `live.self/carets/drawnCarets` | `fc-cursor-api` (prose and fence, columns 0, after a tab, after wide characters, both sides) | codeblock `collab.browser.test.ts` |

Found on the way and fixed: after an accepted suggestion in a fence the
owner's CodeMirror stopped taking the note's text ("first line and mo"
shown, the file written with it): the node view's `updating` stuck true
after a dispatch threw. The throw was this stream's own first version of
the inner drawing (dispatched synchronously inside the node view's
`update`); CodeMirror resets its update state before calling update
listeners, so the base tip's nested dispatches do not throw, and this is
*not* shown to be item 1.3's cause (the critic's reading). The `finally`
stays as a harmless guard.

## Open, and for other streams

- **B3 (presence-selection)**: the presence message now carries `anchor`
  (an Automerge cursor of the selection's other end); `Caret.anchorAt` is
  resolved for every caret. Inside a fence the selection is drawn; in
  prose nothing is drawn yet: B3 draws it from `anchorAt` (and the same
  `drawnCarets[].selection` field can report it).
- A suggested fence beside the note's own group is its own window, not a
  tab of that group (SESSION.md).
- Consent by naming lasts the session (SESSION.md, a TODO in
  share-paths.ts).
- Item 1.3 (open): what was tried: "+" for the second fence, the code
  typed after each name was sent and straight after it, both browsers,
  accepted by ✓, then each tab pressed on the owner and the commenter
  (the critic's probe, now in `fc-1-*`): both names every time. A hidden
  tab's toolbar reads `[hello, hello]` (its field is its own file, its
  tabs the group's with another shown): never drawn, and redrawn right
  when shown (asserted by the tab presses); not the maintainer's symptom
  as far as this shows.
- The cursor API's bar-against-character check is near-circular in code
  (codeblock both draws the bar and measures the character beside it);
  the real check is the two sides reporting the same line and column,
  which `fc-1`, `fc-4` and `fc-cursor-api` assert. The suggested window
  reads dark mode once when built (a TODO: it does not follow a theme
  switch while shown).

## Gates (at the tip)

- `pnpm typecheck` 0 errors; `pnpm build` 0; codeblock `tsc` (dist
  rebuilt) 0; codeblock's suite (unit and browser): 92 passed (with the
  new `collab.browser.test.ts`, 4).
- Matrix `--grep accept-files-collab`, both browsers, 2 workers: 16/16,
  light and dark (`--acceptance`, the shots below).
- `--grep components` (matches the components and accept-live-components
  files, 334 scenarios), both browsers: 325/334; the 9 failures re-run
  alone 16/16 passed (`components-file-suggested` after its reader was
  taught to leave widgets out: it read the peer's caret name as code),
  except `accept-c-suggest-link-preview-ogp` (a fetch of ogp.me through
  the proxy, not run again).
- vitest Chromium, `live/`, `codeblock*`, `code-tabs`, `code-files`,
  `layout`, `visible` together: 361 passed, 9 failed under load; the
  failing files alone: all passed but holes H4 (a real regression: own
  names were taken for any file; fixed, then passed) and the components
  attack case (passes alone, twice).
- vitest Firefox, `components`, `suggestions`, `presence`, `visible`: 90
  passed, 3 failed under load; each file alone: all passed (and the
  base tip's `suggestions` passed alone too).
- `pnpm test:run` (Chromium) once: 1185 passed, 6 expected failures, 135
  skipped, 15 failed under the machine's load (four streams); the 11
  files re-run: 296 of 297 passed, the one (`presence.test.ts`'s 50 ms
  pause case) passed alone twice.

## Shots (`shots/m4-files-collab-*`, 50%)

Looked at: `1-before-suggested-light-*` (two cards, the commenter's
caret in the first card while she types in the second);
`1-after-suggested-{light,dark}-*` (one window, two tabs, the typed-in
`test-….py` shown, the caret after `print("hi")`, "new file" and ✓/×
after the code); `1-after-accepted-*` (the owner's window, both names);
`2-before-removal-light-*` (struck fence, no controls) and
`2-after-removal-*` (struck tabs and code, ✓/× after the code);
`4-after-selection-*` (the peer's selection of line 1 in its hue, its
tag under line 1, the owner's caret at line 2's end);
`5-before-suggested-light-*` (nothing on the owner) and
`5-after-suggested-*` (" and more" tinted after "first line", ✓/×);
`api-peer-caret-*` (the peer's caret after the wide characters).

## Hours (wall clock, from 16:48Z)

About 1.7 h of the 10: the analysis and the reproductions 0.2; codeblock's
`collab.ts` and the node view's wiring 0.3; items 1, 2, 4, 5 on it 0.4;
item 3 0.1; the cursor API 0.2; the gates, docs and shots 0.5.

## Fix round (after the critique, `c2efb886`)

1. **The owner's suggested-file window was rebuilt per keystroke** (its
   widget key held the content and the moving tip): now one window per
   run, kept by the suggestion's first change, its place and its fences'
   names (`win-<first change>-…`); each update sends the window the new
   text as a change of what differs, the new tip and marks
   (`updateSuggestedWindow`, from the suggestions plugin's view after the
   view's update). Until the owner presses a tab the window follows the
   fence being typed in; after, it keeps the owner's choice.
2. **The ✓/× in a fence was recreated per update**: codeblock's controls
   widget compared by a revision per list; it now compares by
   `CodeSuggestion.controlsKey` (the host's: the suggestion's first
   change and its state), so the element is kept; the controls look the
   suggestion up at the press (`now()`), so a kept pair acts on it as it
   is. The inserted words' widget updates its text in place (`updateDOM`).
3. Item 1.3 recorded open, the note's claim corrected (above); the tab
   presses on both sides after ✓ are in `fc-1-*`.
4. `fc-1-*` waits for the accepted windows' tabs (`t.within`), no read
   right after ✓.
5. Notes: the windows and held carets are per editor now (`WeakMap` by
   editor); `fc-4` asserts the selection's range (line 1, columns 0-13,
   the drawn text "const one = 1"); the theme TODO and the circular
   check are recorded above.

Gates: the matrix (22 scenarios: the builder's 8, the critic's 3, both
browsers) twice at 2 workers: 22/22 and 22/22; `fc-critic-no-flash-*`
pass in both browsers. codeblock's suite: 92 passed. vitest
`components` + `suggestions` (Chromium): 80 passed. Hours: 0.4.

## Fix round 2 (the acceptance pass, `6c9b0f79`)

1. **Carets in a fence holding a suggester's pending text** (report 1(2)
   inside an existing fence; `accept-fc-5-suggest-in-fence`,
   `accept-fc-5n-reject`): the owner placed the commenter's caret at the
   base text (1:5) and drew nothing (a ProseMirror widget inside the
   fence). Now the caret goes to codeblock with `inSuggestion: { id,
   offset }` and is drawn inside the proposed words (`PieceWidget`);
   `peerCaretsOf` reports the line and column the proposed text makes,
   and `drawnCarets` takes them. The offset is read from where the cursor
   stands in the suggestion's fork (`LiveSession.suggestedPosition`), not
   `offsetInGroup` (typing order, which is not the code's when the new
   characters follow the note's own). With that, both sides report the
   same line and column with pending text before the caret, in a
   suggested new file and in an existing fence (asserted, with the bar on
   the drawn character's edge, by `accept-fc-5-*`, `accept-fc-1-*`).
2. **A suggested new line drawn inline**: an in-fence suggestion is now
   drawn as the runs a character diff finds (`codeDiff`, an LCS; one run
   when the texts are too long), not the whole stretch struck and
   retyped, and proposed text with newlines is drawn as lines: its first
   line where it goes, each further line a block under the line it goes
   in, classed as a line. Not done: text after the insertion point on the
   same line stays on that line (drawn before the proposed lines, not
   after them). Two edits that do not touch are two suggestions (two
   pills), as the m2 rule has it.
3. **A tab removed struck the kept tab too**: the struck node decoration's
   line-through on the window's element ran through the whole bar. A
   fence's element is no longer struck (styles.ts); its code is (codeblock
   lines) and its own tab's name (`ToolbarTab.struck`, read by code-tabs
   from any plugin's node decoration marked `struckFence`), on whichever
   tab is shown, so Firefox's case (the removed tab hidden) strikes its
   name too.
4. Recorded: once in Chromium the ✓ was redrawn between being found and
   pressed. Two harness causes found this round: the matrix's `acceptAll`
   counted a pill being taken away after the last ✓ (it now stops when
   none is left), and tab locators matched the hidden part of a suggested
   window (now `visible` only). Readers of drawn proposed text leave the
   caret's name tag out.
5. Not tried by the pass: an embed line as the file reference for item 2.
   `![[` opens no note menu, shared or not (the editor's own trigger is
   `[[` after a space or a line's start, `wikilink.ts`), and `[[` opens it
   on both sides of a shared live note: `fc-embed-menu-in-shared-note`
   (lib.mjs's `menuShown` looks for the slash menu only, so the pass's
   probe could not see the note menu: the harness). The embed reference
   removal itself stays untried.

The three cases marked open pass: their markers are gone. Gates:
`--grep accept-files-collab` (31 scenarios, both browsers) twice at 2
workers: 62/62 and 62/62 (one earlier run 61/62: the tab locator, fixed);
codeblock's suite 92 passed; vitest `components`, `suggestions`,
`code-tabs` (Chromium) 93/94, the one the attack case that passes alone
(as before). Hours: 1.0.
