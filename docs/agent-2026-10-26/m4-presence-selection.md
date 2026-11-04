# M4, stream `presence-selection` (B3): peers' selections, and Footnote in the selection menu

Built on `wip/presence-selection` from `63b07a90` (the files-collab
landing). The brief: `/work/wt/briefs/m4-presence-selection.md`. Matrix:
`src/typescript/markdown-editor/scenarios/accept-presence-selection.scenario.mjs`.

## 1. Peers' selected ranges

**The problem.** "Live editor cursor should render peers' selected
ranges (currently doesn't)."

**Reproduced** (before the fix: the matrix run with the base tip's
`live/workspace.ts`, `tmp/ps-before`), both browsers: in prose nothing of
a peer's selection is drawn, only the caret at its head, both directions,
in a paragraph, a list item and across blocks (`ps-1-paragraph-shift-arrows`,
`ps-1-list-item-drag`, `ps-1-across-blocks`: 6/6 failed, "the other draws
the selection over …: not within 6000 ms"). Inside a fence it was already
drawn (`ps-1-in-fence` passed: files-collab's codeblock selection). Shots
`m4-presence-selection-1-before-paragraph-light-{chromium,firefox}`: the
peer's tag and bar after "the", "rest" not shaded.

**The cause.** Presence already sent the selection's other end (`anchor`,
an Automerge cursor, added by files-collab) and resolved it on receipt
(`Caret.anchorAt`); only the fence branch used it. In prose nothing drew a
range.

**The approach** (`live/workspace.ts`, `presence().decorate`): on the
same surface files-collab built, no second one.

- Prose: one `Decoration.inline(from, to)` over the range,
  `.ezco-mde-presence-selection` with the caret's `data-author-hue`;
  ProseMirror splits it per text node, so a range across blocks needs
  nothing more. The caret widget stays at the head. Styled in
  `styles.ts` by the same mix as codeblock's `--cm-peer-selection` (the
  hue at 25 %), so prose and code read as one selection.
- The caret's own fence: its part of the selection, the far end clamped
  to the fence (before, a selection with one end outside a fence drew
  only the caret there).
- A fence the selection runs through (its caret elsewhere): a `codePeer`
  widget with `caret: false`, which codeblock draws as the selection
  mark alone (`PeerCaret.caret`, new in `collab.ts`; `peerCaretsOf`
  leaves such entries out, they are no caret).
- Sending is unchanged: the selection goes with the caret on every
  selection change at presence's throttle, and a collapsed selection is
  sent without `anchor`, which clears it.

**Alternatives weighed.** A node decoration shading a whole fence the
range runs through: cheaper, but a different look from the code's own
selection and wrong when only part of the fence is covered. Drawing the
prose range as a widget layer of rects (as some editors do): survives
nothing ProseMirror redraws and would have to be measured on every
layout change; the inline decoration is mapped and redrawn by
ProseMirror for free.

**The test surface.** `live.drawnSelections` (`testing.ts`, README "The
test surface"): per person, `from`/`to` read from the drawing
(ProseMirror's `posAtDOM` of the prose marks, CodeMirror's of the code's
marks, mapped to note positions), the `text` under it, and its `rects`.
The matrix checks: one selection drawn, its range equal to the mover's
(`selection.from/to`), its text the mover's, its first box starting at
the other page's `coordsAtPos(from)` and its last ending at `to` (within
1.5 px; CodeMirror's `coordsAtPos` inside a fence), the caret drawn at the
head, and the drawing gone when the mover collapses.

**Verified** (after): `ps-1-paragraph-shift-arrows` (peer selects "rest"
backwards by Shift+←, host selects a word forwards by Shift+→),
`ps-1-list-item-drag` (drags in items 1 and 3, the second backwards),
`ps-1-across-blocks` (Shift+↓ from item 2 into item 3; a drag from the
heading into item 1), `ps-1-in-fence` (Shift+→ on line 1, a drag on line
2), `ps-1-through-fence` (a drag from a paragraph above a fence to one
below it, both ways: the fence's code shaded whole, no caret in it), each
both directions, both browsers, light and dark. Vitest: `presence.test.ts`
"A peer’s selection" (real Shift+arrows: drawn in the hue, caret at the
head, across two paragraphs, gone on collapse, the Markdown untouched);
`visible.test.ts` (a peer's selection has a box and a tint); codeblock
`collab.browser.test.ts` (`caret: false`: the mark, no caret, none
reported).

Shots (`shots/m4-presence-selection-*`, 50 %): `1-after-paragraph-*` (the
host sees "rest" shaded in the peer's hue, the caret before it, light
and dark), `1-after-fence-*` ("first" shaded in the fence, the tag under
line 1), `1-after-through-fence-*` (the light ones: "words." above, both
code lines, "Below … words" shaded, the caret before "."; the dark ones:
the backwards drag, the caret at "words" above).

A peer's select-all (Ctrl+A, an `AllSelection`: its anchor is the
CRDT's `start`) is drawn over the whole note (`ps-1-across-blocks`'s last
step, checked by the text under the drawing: its ends lie before the
hidden front matter and after the trailing empty paragraph, where nothing
is drawn).

**Open.** None of the brief's. Not done: a selection whose end lies in a
commenter's pending suggestion is drawn as a caret alone (as before: the
anchor is not resolved inside held text; TODO in the code's terms:
`anchorAt` is null whenever the caret is `inSuggestion`).

## 2. Footnote in the selection menu

**The problem.** "`Footnote` (and/or maybe a `Citation` method, since
these seem the same/fairly similar) option within the text selection
menu (currently only available as a slash command)."

**Not a reproduction, a missing feature**: the menu had no such item
(`selection-menu.test.ts`'s order test pinned it).

**Footnote and citation are not one thing here.** A footnote (`[^1]` and
`[^1]: …`) is a syntax the editor reads, numbers and round-trips
(`footnote.ts`). A citation in Markdown is Pandoc's `[@key]`, a key into a
bibliography the note does not hold; the editor reads none of it (the
README's "What it understands" lists no citation, and `[@key]` is plain
text). A "Citation" item that wrote a footnote would be a footnote by
another name, so there is only **Footnote**. A real citation feature
needs a bibliography source (a host option) and the `[@key]` syntax
parsed: a separate item (TODO in the README row: "Citations … are not
read").

**What it does** (`footnoteFromSelection` in `footnote.ts`, the menu item
in `selection-menu.ts`, section "More" beside Comment, icon `¹`, the
slash command's): the selected text, its marks kept, moves into a new
numbered definition at the note's end (after the last definition, else
after the last block with content: the slash command's place, now one
helper `definitionPlace`), a reference takes its place, numbered after
the note's footnotes (`nextLabel`). Whitespace at the selection's ends is
not the note's text: a space selected before the text goes with it (the
reference sits on the word before: `blue[^1].`), one after it stays (the
next word keeps its space). Offered only within one textblock of prose:
not in code (the menu never shows there), not inside a definition (a
footnote in a footnote is not Pandoc syntax), not over a reference, not
across blocks (what would a definition of two half-paragraphs be).

**Where the caret goes: after the moved text, in the definition.** The
slash command leaves the caret in the new definition; a person who made
a footnote of "(Smith 2020)" next adds to it (", p. 4") or reads where it
went; the reference is one ← from where they were if they want back
(the definition's label is a link back to it). The page scrolls to it.

**Keyboard**: Tab from the selection to the menu's button, Enter, ↑ (the
last item), Enter; the item is a `ContextMenu` row like every other.

**Verified.** Vitest (`selection-menu.test.ts`, "Footnote", real keys and
clicks): by keys alone, " (Smith 2020)" becomes `blue[^1].` and `[^1]:
(Smith 2020), p. 4` after typing, and that Markdown reads back as
written (a new editor, byte for byte, drawn as footnote 1); marks kept
(`*two words*`), numbered after an existing `[^1]`, a trailing space
left; not offered over a reference, in a definition, across blocks. The
order test now ends with Footnote. Scenario `ps-2-footnote-from-selection`
(both browsers, live: the peer does it by keys, the host and the peer
both hold and draw reference 1 and its note). Shots
`2-footnote-menu-*` (the menu with Footnote focused, under the "More"
line), `2-footnote-made-*` (the host: "blue¹." and the note "(Smith 2020),
p. 4" with the peer's caret after it).

**Open.** None.

## Files

- codeblock: `src/collab.ts` (`PeerCaret.caret`), `src/collab.browser.test.ts`.
- markdown-editor: `live/workspace.ts` (presence draws selections),
  `extensions/code-inner.ts` (`CodePeerSpec.caret`), `styles.ts`,
  `testing.ts` (`drawnSelections`), `extensions/footnote.ts`
  (`footnoteFromSelection`, `definitionPlace`, `nextLabel`),
  `extensions/selection-menu.ts`, the tests (`presence`, `visible`,
  `selection-menu`), the matrix, README, CLAUDE.md.

## Gates (at the tip)

- `pnpm typecheck` 0 errors; `pnpm build` 0; codeblock `tsc` (dist
  rebuilt) 0; codeblock unit and browser projects: 93 passed (the e2e
  project needs `/usr/bin/google-chrome`, absent here: SESSION.md).
- Matrix `--grep accept-presence-selection`, both browsers, 2 workers:
  12/12 (light, `tmp/ps-final`), 12/12 dark (`--dark --acceptance`).
  Before the fix: 2/8 (only the fence case passed).
- `--grep presence` (the matrix and files-collab's presence cases), both
  browsers: 24/24 (before the select-all step was added; the matrix ran
  again after it).
- vitest Chromium, `live/`, `selection-menu`, `footnote`, `visible`,
  `layout` together: 331 passed, 7 failed under the machine's load; each
  failing file alone: all passed, except `components`' "a fence named by
  a file" (1 of 13 runs alone failed: typing ``` made no fence; the base
  tip's drawing passed 6/6; recorded in SESSION.md as a known load flake)
  and its attack case (passes alone, as files-collab found).
- vitest Firefox (`--no-file-parallelism`), `presence`, `selection-menu`,
  `footnote`, `visible`, `layout`: 50/50.
- `pnpm test:run` (Chromium) once: 1207 passed, 6 expected failures, 135
  skipped, 5 failed; the five files alone: all passed (components: the
  attack case alone, twice).

## Hours

About 0.75 h of the 4 (19:53Z to 20:38Z): item 1 0.35 (drawing, test
surface, matrix, reproduction), item 2 0.15, gates, docs and shots 0.25.

## Fix round (after the critique, `52f69172`)

1. **A peer's caret and selection vanished for a frame or more**
   (`ps-critic-tint-steady`, about half the runs, both browsers, prose and
   fence). Cause: presence keyed a caret by its connection: `prune`
   dropped it whenever its port left `session.peers()`, and the next
   presence message drew it again. The probe showed the peers going to 0
   for a frame (a connection closed, then a new one), not two twins side
   by side, so moving the caret to a successor port alone did not fix it
   (still 5 of 7 runs failing). Built:
   - `prune` moves a caret to another connection to the same `remote`
     when one stands; with none, the caret outlives its connection by
     `PresenceTiming.grace` (500 ms) and goes then unless the person is
     heard again (a fresh `receive` takes it over). A `bye` or `away`
     still removes it at once, except a `bye` on a connection replaced
     by another to the same person.
   - live.ts's twin handling (in `take` and `connectPeers`) drops the
     replaced connection after its successor is connected, not before,
     with the away state kept as it was.
   - The churn's cause (a connection replaced about every 0.5 s under
     fast timing) was not found in the hour: in SESSION.md.
   `ps-critic-tint-steady`: 7 of 7 runs, both browsers; the open marker
   is gone.
2. **Firefox `selection-menu.test.ts` "the arrows move the focused item,
   Enter runs it"**: pre-existing. With the base tip's `selection-menu.ts`,
   test and `footnote.ts` (`git show 63b07a90:…` copied in, mine kept
   under `tmp/base/`), it failed 4 of 5 runs alone, on the same
   `expect(editor.isFocused).toBe(true)`. At my tip it failed 2 of 3. In
   SESSION.md.
3. Recorded:
   - A reader's (read-link holder's) selection is drawn for the others:
     a policy choice, consistent with their caret being drawn.
   - A selection in a table is drawn as the linear range ProseMirror has
     (a cell range's `from`-`to`, cell after cell), not as the rectangle
     of the cells.
   - An end in a commenter's pending text degrades to a caret alone:
     the TODO is now in `presence().decorate`.

Gates: `--grep presence` both browsers, 2 workers: 26/26; the matrix
(`--grep accept-presence-selection`, 7 scenarios with the critic's):
14/14; vitest Chromium presence, peer-files, status, join, boundary,
live: 77/78, the one (peer-files' "draw each other's carets at once")
passes alone twice (it failed under load before this round too); vitest
Firefox presence 8/8. Hours: about 0.3 (20:56Z to 21:14Z).

## Fix round 2 (the acceptance pass, `39115ad4`)

1. **Chromium: Shift+Up/Down stopped at a fence** (`accept-ps-1-fence`).
   Cause: Chromium's native selection extension does not enter or pass a
   `contenteditable="false"` node view (the fence's CodeMirror); no
   handler of the editor's took the key. Fix: the code block's node takes
   Shift+ArrowUp/Down from prose at a textblock's edge with a fence (or a
   group of them) beside it, and moves the head over every fence there
   to the near edge of the next prose block (`addKeyboardShortcuts` in
   `codeblock.ts`). The head is never put inside the code, because the
   node view's `setSelection` would focus its field. Firefox, which went
   line by line into the code, now takes the fence whole too, as a drag
   does. Where no prose lies beyond (a fence that starts or ends the
   note), the native key is left alone. The drawing side effect the pass
   saw (a range ending at the fence's first position drawn as ending at
   the paragraph's end) no longer arises from keys: no head stops there.
   Passes in both browsers; the open marker is gone.
2. **Two people in one colour for a third** (`accept-ps-1n-three-people`).
   The six tints are three pairs of near kin (0/3, 1/4, 2/5), and the hue
   came from the key alone. Now the people present (this replica and the
   carets it draws: `setPresent` in live.ts, called on every presence
   redraw) get their tints spread. In key order, each keeps its own tint
   unless an earlier person's is in the same pair, else takes the first
   tint of an unused pair. This is deterministic: replicas that see the
   same people agree. `hueOf` is that spread everywhere (carets, status
   circles, author tints). Passed 5 of 5 runs, both browsers; the open
   marker is gone. Trade-off: a person's tint can change when someone
   joins whose key sorts earlier and shares their pair.
3. **The reference attaches to the word before**: the spaces before the
   moved text go, selected or not (`day[^1] and falls.`), and a space
   after it stays. The README rule, the vitest (`One[^1] and[^2] here.`)
   and the pass's two expectations (`accept-ps-2-footnote`,
   `accept-ps-2n-list-item-live`) follow it.
4. **Definitions in text order**: a footnote made earlier in the text
   than an existing one gets its definition put before that one's, so
   they are listed 1, 2 as numbered (the labels stay as made: `[^2]`
   first). Tested in vitest.
5. The pass's three incidental findings are in SESSION.md, with a Firefox
   `code-tabs.test.ts` pair that fails at the base tip too.

Gates: the matrix (18 scenarios with the pass's 11) both browsers, 2
workers: 36/36; `--grep presence` 48/48. vitest Chromium: presence,
status, live, visible, codeblock, code-tabs 82/82; selection-menu and
footnote 28/28. vitest Firefox: presence and footnote passed, code-tabs
failed the two pre-existing cases. Hours: about 0.4 (21:27Z to 21:52Z).
