# 1. Code block tabs nested in lists

Built by the lead (Claude Fable 5.1), alone, as the proof that the
build, test and screenshot loop works here. No subagent; no critique
round (the streams get one).

## Problem

The code-block window with tabs (`extensions/code-tabs.ts`, runs from
`code-runs.ts`) drew only for fences at the top level of the note:
`codeRuns()` walked `doc.forEach`. A fence inside a list item, a quote or
a callout was in no run, so it kept codeblock's plain rendering (a sticky
bar, no tabs, no "+", no ×), two adjacent fences there were two blocks,
and `keepApartFromCodeAbove`, `blockOfSelection` and folding's
`blockRange` all assumed depth 1.

Before (light, 1400; dark, 1000):

![before, light](shots/1-before-nested-light-1400.png)
![before, dark](shots/1-before-nested-dark-1000.png)

Note the top-level `ts` fence in the "before" shots: it shows `export
const b = 2`, the *nested* `ts` fence's text. That is a second bug the
work found (below).

## Approach

- **Runs per parent, at any depth.** `codeRuns` walks every node with
  block children and groups consecutive `ezcodeBlock` siblings. Runs
  never nest (a fence has no blocks inside it), so `codeRunAt` is
  unchanged. A fence in a list item and one right after the list are not
  siblings and are not one window, however the Markdown reads: that is
  the deliberate rule from the top level ("adjacency is the rule, and it
  is kept deliberate") applied per parent.
- **The caret rules at depth.** `blockOfSelection` is now the code block
  the selection is in or on, at any depth. Leaving a group past its end
  uses `Selection.findFrom(…, dir, true)` with a fallback to the shown
  block's edge: `Selection.near` would turn back into the hidden block
  when a nested group ends the note.
- **Keep-apart at depth.** `keepApartFromCodeAbove` checks the sibling
  before the new fence in its own parent; the empty paragraph is
  inserted there, written as a non-breaking space indented with the item.
  The typed fence and the slash command both reach it already.
- **The fold.** `blockRange` keeps a range that already runs from one
  block's start to a sibling's end at any depth (a nested group), and
  widens to top-level blocks otherwise, as before. The fold's decorations
  and `hiddenBlocks` returned `false` for every node from `nodesBetween`,
  which never descends into a nested range's ancestors: they now enter a
  node that starts before the range.
- **The chrome.** Every window rule was `.ezco-mde .ezco-mde-body >
  .cm-editor …` (35 of them) and every fold rule `.ezco-mde-body > …`.
  A descendant selector would take the front matter's editor (CodeMirror
  too). The code block's node view now sets `data-fence` on its
  `.cm-editor` (CodeMirror rewrites the element's class, never that
  attribute) and the rules key off `.cm-editor[data-fence]`.
- **The focus after a tab press.** Found by the new caret test under
  load, and present at the top level too: a tab pressed while the caret
  was in the group moved the note's caret to the block shown, but the
  focus stayed in the block just hidden, so typing went into a block the
  reader could not see; and that hidden block's CodeMirror, asked to draw
  its tabs again (with a focus change batched into the same update),
  forwarded its stale selection into the note, which the group's caret
  rule read as "leaving the group" and sent the caret above or below it.
  Two fixes in `codeblock.ts` and `code-tabs.ts`: a hidden block never
  moves the note's caret (its view keeps the hidden state from the
  decoration, since the attribute reaches the element only after
  `update`), and `activateCodeTab` hands the focus to the block shown
  when the caret was in the group (a frame later, once it is drawn). The
  two caret tests now type a character after the tab press and check it
  landed in the shown block.
- **Stand-ins.** `shadowPath` numbered a note's unnamed fences by
  `doc.forEach`, so a nested `ts` fence took the same number as the first
  top-level one and the two shared `.note.1.ts`: whichever wrote last
  overwrote the other, and the note's round trip broke with `standIns`
  on (the demo and eznote both have it on). Numbered by `descendants` now.

After:

![after, light](shots/1-after-nested-light-1400.png)
![after, dark](shots/1-after-nested-dark-1000.png)

## Tests

`code-tabs.test.ts`, "Code tabs inside a list item" (five cases, all
driven by presses and keys where a person would):

- the window chrome on a nested fence (a close button on its tab, "+",
  the bar static in the block's flow where the plain bar is sticky), two
  adjacent nested fences one window with tabs, the hidden one not drawn
  (display none, zero height), the first tab's glyph's right edge level
  with the line numbers' (within 1px, as `layout.test.ts` measures it at
  the top level), the window inside the item right of its number, the
  runs `[1, 2]`, the note written back byte for byte;
- the caret: ArrowDown out of the shown nested block lands in the
  paragraph after it, ArrowUp from there enters the shown block, a tab
  chosen with the caret in the group moves the caret to the block shown;
- "+" adds a fence inside the item, shown, its field focused; × deletes
  the shown block and then another, and the note is written without it;
- a fence typed right after a nested group gets the empty paragraph
  (written as `    `), the slash command's fence too; runs `[1, 2, 1]`;
- `foldBlock` on a nested group folds the group alone (not the list),
  the second fence hidden, the first's scroller hidden under its bar, the
  item's next paragraph still drawn, the ellipsis absolutely placed and
  opening the fold again.

`codeblock-shadow.test.ts`: a nested `ts` fence gets `.plan.1.ts` and
the top-level one after it `.plan.2.ts`, each with its own text, the
note unchanged.

`context-menu.test.ts` now parks the pointer before every case (one case
did): with the new tests pressing tabs, the pointer was left where that
menu opens, and two cases failed under the whole suite by the rows'
`mouseenter` focus. SESSION.md had the rule already.

## Alternatives weighed

- `.ezco-mde-body .cm-editor:not(.ezco-mde-front-matter > .cm-editor)`
  for the chrome: works in Chromium and WebKit, but it names the front
  matter in thirty-five rules and would need a second exclusion for any
  future CodeMirror in the note. A marker the node view owns is one line.
- Keying the chrome off `data-tab-hidden` (the tabs decoration, which
  every fence in a run now carries): would tie the window chrome to the
  `CodeTabs` extension, which `minimalSetup` lacks.

## Out of scope

- The gutter and its menu know top-level blocks only
  (`resolveActiveBlock`): a nested fence's Fold, Comment, Delete are the
  list's. In SESSION.md.
- The serializer's list indent (three spaces under `1.`): a note with
  four is written with three; not this change's. In SESSION.md.

## Gates

`pnpm typecheck`; `pnpm test:run` (the whole suite, 505 tests); shots
before and after, light and dark, 1400 and 1000, looked at.
