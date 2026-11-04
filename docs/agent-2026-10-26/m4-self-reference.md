# M4, stream `self-reference` (B6): a note that embeds itself

Built on `wip/self-reference` from `5cff84d1`. The brief:
`/work/wt/briefs/m4-self-reference.md`. Matrix:
`src/typescript/markdown-editor/scenarios/accept-self-reference.scenario.mjs`
(six scenarios, both browsers). vitest: `extensions/self-fence.test.ts`.

The maintainer: "A document which references itself ... has always been
possible, but never worked or led to expected behavior. The editor should
either disallow it outright ... or find a way to properly support it ...
It would have been cooler to support it, if possible."

Chosen: **supported**, by the convention the maintainer sketched. A fence
naming the note's own path (a *self-fence*) is a read-only window on the
note's own Markdown.

## 1. Reproduced (before the fix)

The matrix was written first against the rule to come, so its first run
(`tmp/sr-repro`, 0/10) is the reproduction. What it logged on the tip:

| How the self-fence came | What happened |
|---|---|
| named in the fence's field (`sr-search-names-the-note`) | the field offers `sharing.md`; Enter reads the note's file into the fence and the fence's text goes into the note: 629 chars became 1289, the note now holds itself (the copy without the fence, so one level deep the first time) |
| pasted with a body (`sr-paste-with-a-body`) | the body is replaced by the file's text: 1278 chars, written to disk at once |
| a region `sharing.md#L5-L7` (`sr-region-of-the-note`) | the body becomes the file's lines 5-7: the region "works", but it is an editable copy of the note's own lines, written back over them |
| read from the file with a body (`sr-loaded-with-a-body`) | the fence reads the file, which holds the fence: the note held **two** self-fences after one open (665 chars on disk, 1315 in the note), and each open nests it one level more. The note grows without bound, one doubling per open |
| a live share, the peer pastes one (`sr-share-both-sides`) | detached live, so nothing is read: each side shows the pasted body as an ordinary editable fence (no growth live; the host's file is written with the body) |

So the note *eats itself and grows* on every open outside live mode; no
loop within one open (the read happens once per view). Shots:
`shots/m4-self-reference-1-before-loaded-light-{chromium,firefox}.png`
(the window under the list showing the note's front matter and heading:
the note inside itself), `...-1-before-named-light-*`.

## 2. The decision

**Support**, because it costs about what the refusal costs. Both need the
same hooks: recognise the path in the node view, keep the file out, keep
the body out of the note on paste, and do the same for a peer's fence.
The refusal then shows an empty labelled fence; the support shows the
note's Markdown there instead, which is one `getMarkdown()` per change
(cached per document, so several self-fences serialize once).

The rule, as built:

- A fence whose path is the note's own (`namesNote`: the vault path, a
  leading `./` or `/` ignored) is a **detached, read-only** codeblock: the
  field names it, its language is the file's (Markdown), and its text is
  the note's Markdown **as the editor holds it** (never the file), drawn
  again a frame after each change of the note (typed here, a peer's, a
  load). A region fence (`sharing.md#L5-L7`) shows those lines of it,
  numbered as the note numbers them.
- Its **body is never shown and never filled**. One made in this editor is
  empty: typed (```` ```sharing.md ````), named in the field (an ordinary
  fence named for the note is emptied as it becomes one, an undoable
  edit), pasted or dropped (`selfFencePaste` empties the pasted ones). One
  read from the file or arriving from a peer keeps its body as read, so
  the Markdown round-trips and opening the note writes nothing.
- **Keys typed in it are dropped** (CodeMirror read-only: a caret and a
  selection to copy from). Backspace in it never deletes the node (its
  node is empty, the window not).
- **Nesting stops at one level** by construction: the window shows the
  source as text, so its own fence is one line of what it shows.
- Live and shared: each replica's window shows its own copy of the note;
  the fence is the note's empty text like any. `fence-files.ts` already
  never wrote the note itself.
- The field still offers the note's own path: supported, it is a
  legitimate choice.

Alternatives weighed:

- **Refuse** (the path left out of the results, a loaded or pasted one an
  empty read-only fence labelled "this note"): same hooks, less to see;
  the maintainer preferred support if cheap.
- **The rendered note** in the window (prose, not source): a second editor
  inside the note, with its own node views (and its own self-fence to stop).
  Out of budget; the source is what a code window shows anyway.
- **Writing a read body empty on the next save**: simpler rule ("always
  empty"), but opening an older note would rewrite it on the first edit
  anywhere. Kept as read instead.
- **In codeblock** (a `selfPath` option): codeblock does not know which
  note embeds it; the editor's `detached` already gives "a name, no file",
  so the rule lives in the editor. codeblock got two small fixes the
  region window needed (below).

## 3. Built

`src/lib/editor/extensions/codeblock.ts` ("Self-fences"):

- `namesNote`, `noteMarkdown` (cached per doc), `selfText` (a region's
  lines), the `selfFencePaste` plugin (`addProseMirrorPlugins`): the
  ranges a paste or drop landed in, mapped to the new document; a
  self-fence there with a body is emptied in an appended transaction.
- The node view: `self` fixed at creation; `forwardUpdate` forwards
  nothing for it, and drops an ordinary fence's read of the note (the
  moment between picking the path and being made again);
  `syncFileAttrs` makes the block again when the name crosses the line
  (to or from the note); `update` keeps the window whatever the node's
  body says. (As first built, it also claimed to rebuild a view reused by
  a load whose note's path changed: it did not, as ProseMirror calls no
  `update` for an unchanged node; the fix round's node decoration makes
  it true.) `showSelf` on the
  editor's `transaction` (a frame later, `updating`, out of history);
  `data-self-fence` on the window.
- `markdown-paste.ts`: its paste transaction carries `MARKDOWN_PASTE` (not
  ProseMirror's `paste`/`uiEvent`, on which Tiptap's paste rules run:
  they never ran on that route and should not start now).
- `testing.ts`: `blocks.self`, the count of self-fences (README's "The
  test surface").

codeblock (`dist` rebuilt):

- `editor.ts`: a detached block keeps the `range` it was given while it
  shows that path (it set the region to null), so the window numbers the
  note's lines as the note does.
- `panels/toolbar.ts`: a region given at creation is named in the field
  (`sharing.md#L5-L7`); the field said the path alone when no later
  change of region told the core. Ordinary regions were named only after
  their file was read; now from the start too.

Docs: README's "Fenced code" row (one sentence) and a row of its own;
CLAUDE.md, a gotcha; SESSION.md, three findings (a fence pasted at the end
of a paragraph loses its fence, pre-existing; lib.mjs `pasteIntoNote`
waits on doc size; a *suggested* self-fence is not handled).

## Verified

The matrix, after the fix, both browsers, 2 workers: **12/12**
(`tmp/sr-2`; dark: `sr-search-*` and both share scenarios 6/6). Each
scenario asserts the window shows the note's Markdown with its own fence
once (one level), is read-only, the note's self-fence body is empty (or as
read), typing in the window changes nothing, the file is the note's
Markdown with one self-fence, and two reopens leave the file the same
size:

- `sr-search-names-the-note`: the field offers `sharing.md`, Enter makes
  the window; typed in, saved, reopened twice; prose typed shows in it.
- `sr-paste-with-a-body`: the pasted body is dropped.
- `sr-region-of-the-note`: lines 5-7, three lines, the field
  `sharing.md#L5-L7`.
- `sr-loaded-with-a-body`: a body written by another tool is kept, never
  shown; opening writes nothing.
- `sr-share-both-sides`: the peer pastes one with a body: both windows
  show their note, both bodies empty, the peer's keys in it reach no one,
  the host's prose shows in both windows, the host's file one empty
  self-fence.
- `sr-share-host-names-the-note`: the host names one in its field, live:
  the peer's window (`blocks.self` 1) and the host's follow the peer's
  prose.

Shots (looked at): `shots/m4-self-reference-3-named-{light,dark}-*` (the
window under the list with the front matter and the edited heading, line
numbers from 1), `...-3-region-light-*` (lines numbered 5-7, the tab
`sharing.md#L5-L7`), `...-3-share-peer-light-*` (the peer's window with
the peer's own words in the heading), `...-3-share-host-dark-*`.

vitest, `extensions/self-fence.test.ts` (7, Chromium; 6 + 1 skipped in
Firefox: the synthetic paste, CLAUDE.md's harness limit; the scenario
pastes for real there): path spellings, the window and the untouched
file, keys dropped and the window following typed prose, a read body
kept, a region's numbers and field, a paste emptied, naming to the note
and away in the field.

## Gates

- typecheck: clean. Build: codeblock (`tsc`), editor (`pnpm build`).
- vitest, Chromium: `codeblock*`, `region-fence`, `markdown-paste`,
  `code-files`, `visible`, `self-fence`: 86/87 together, the one
  (`codeblock.test.ts` "a plain fence typed with ```") passing alone
  (19/19). Firefox (`--no-file-parallelism`, `codeblock*`, `region-fence`,
  `code-files`, `self-fence`): the three `codeblock.test.ts` cases
  SESSION.md lists as failing on the base fail the same on the base tip
  checked out here; a fourth ("undoes across its boundary") failed once
  under load and passed on two reruns.
- `pnpm test:run` (Chromium, once): 1238 passed, 4 failed, 6 expected
  fail, 135 skipped; the four (`live/components` "a contributor's fences
  named after hidden paths", `live/presence` "stands at the end of their
  text", `live/suggestions` "successive edits", `workspace` "a new empty
  tab by key") each pass alone (62/62, 7/7, 18/18, 7/7): load.
- Matrix again at the end: 12/12 (`tmp/sr-final`).

## Open

- A suggested self-fence (a commenter's, live) is drawn by
  `suggested-code.ts`, which does not know the rule (SESSION.md).
- Comments on text inside the window: the window's text is not the
  node's, so a comment cannot anchor there (none was asked for).

Hours by the machine's clock (20:51 to 21:21): about 0.5 of 3
(reproduce 0.1, decide 0.05, build and verify 0.25, docs and gates 0.1).

## Fix round

The critic's two cases (`sr-critic-save-as-keeps-the-old-name`,
`sr-critic-rename-keeps-the-old-name`, committed at `dbbd296b`, 0/4):
after Save as or Rename from the title bar the window still claimed to be
the note's own under the old name, and reopened became an ordinary fence
of the old file (Save as: the original read into the copy, 660 to 1311
characters; Rename: an empty `sharing.md` made). Cause: `self` was fixed
when the view was made, and ProseMirror calls no `update` for a node that
did not change, so the check in `update` was never reached.

The lead's rule: a self-fence means "this note", so its name follows the
note. Built:

- `noteDecorations` (codeblock.ts): every fence named by a file carries
  the open note's path as a node decoration (`data-note`), read when the
  decorations are drawn (the persistence sets the path before it puts the
  new note in). A path change changes the decoration, so each such view's
  `update` runs, and one that crosses the line is made again.
- `noteMoving` / `followMove`: the note's title bar marks a move (its
  `create` with the note's own Markdown, Save as; its `rename` of the open
  note) in `extensions/toolbar.ts`; when the new path loads, its fences
  naming the old path are named for the new one, in the same tick as the
  load (before any rebuilt view reads a file), out of history, saved like
  any edit. Any other load forgets the mark. The critic's scenarios now
  assert the rule: the window names the new path and shows the note, the
  note and the new file name it once, nothing read in, the original kept
  (Save as) or not made again (Rename), the same after a reopen.
- `proposedFiles` (live/workspace.ts) skips a path that `namesNote` for
  the host: `live/proposed-files.test.ts`. The matrix's
  `sr-commenter-self-fence-is-no-proposed-file` (both sides: no "new
  file" tag, the ✓ asks about no file) is committed `open`: a commenter's
  *empty* fence of any name (`zz-other.md` too, tried) is suggested as an
  empty block, its fence lost, and accepted adds nothing. A self-fence is
  always empty, so the ✓ step fails on that pre-existing bug (SESSION.md).
- The window takes ⌘Z/Ctrl+Z (and redo) and does nothing (README); vitest
  checks the note's last edit survives it. `fence-files.ts` asks
  `namesNote`, now in `extensions/self-fence.ts` (imports nothing; the
  live code imports it, not codeblock.ts).
- Only the title bar's Save as and Rename are followed: a rename from the
  file tree (or another host's) does not mark a move (TODO there).

Gates: the matrix both browsers, 2 workers: 16/16 and 0/2 open (the
commenter case, above). vitest Chromium (`self-fence`, `proposed-files`,
`codeblock*`, `region-fence`, `markdown-paste`, `toolbar`, `fence-files`,
`suggestions`, `visible`): 108/109, the one (`suggestions` "successive
edits", the known load flake) 18/18 alone; Firefox (`self-fence`,
`proposed-files`, `region-fence`, `toolbar`): 25 passed, 1 skipped.
typecheck clean.

Hours (clock, 21:32 to 21:46): about 0.25 of the hour.

## Fix round 2 (the acceptance pass)

The pass on `ee839433` (record and cases at `9f30d742`, `accept-sr-*`)
found two departures from the README's rule, both browsers:

- `accept-sr-nested-in-quote-and-item`: a self-fence in a quote was
  written `> ```sharing.md` / `> ` / `> ```` (in a list item, a line of
  three spaces): a body of one blank line. General and older: *every*
  empty fence in a container wrote it. The fence serializer called
  `state.text('')`, which still puts down the container's prefix (`> `,
  the item's indent) as a line. Fixed there: an empty body writes no line
  (top level unchanged: its prefix is empty). vitest: an empty fence in a
  quote and in an item round-trips (`self-fence.test.ts`); the corpus
  suites pass (174, 5 expected fail).
- `accept-sr-loaded-body-then-edited`: a stale body read from the file
  showed in the window, as part of the note's source. Decided: the window
  shows the note with every self-fence drawn empty (`noteMarkdown`
  serializes a copy with their bodies deleted when any has one), so the
  README's "never shown" holds; the body is still kept in the note and
  written back as read. Trade-off: a region of the note's lines below
  such a body is numbered by the window's text, not the file's (only a
  file another tool wrote has such a body). README says "every self-fence
  in it drawn empty".

SESSION.md: an empty paragraph before a fence started in a new empty list
item; a Ctrl+A selection in a window drawn at full strength after the
focus leaves.

Gates: the matrix both browsers, 2 workers: 36/36, 0/2 open (the
commenter case, as before). vitest Chromium `codeblock*`, `region-fence`,
`markdown-paste`, `self-fence`, corpus: all pass (the plain-fence case
failed once in the group under load, passes alone); Firefox
`self-fence`: 7 passed, 1 skipped. typecheck clean.

Hours (clock, 21:58 to 22:03): about 0.1 of the 45 minutes.
