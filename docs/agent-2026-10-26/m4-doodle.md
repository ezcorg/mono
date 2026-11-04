# Mission 4, stream doodle (B8): a collaborative drawing in the note

The maintainer: "A `/doodle` or `/draw` component (a simple collaborative
drawing canvas, where content is synchronized to a file — choose an
appropriate type given the use case — on the filesystem/vault)."

Budget 5 h. Matrix: `scenarios/accept-doodle.scenario.mjs`.

## 1. The file format (decided first)

**One file, an SVG**: `attachments/doodle-<id>.svg`, a `<path>` per
stroke, one per line, keyed by its author and time:

    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 480" width="960" height="480" data-doodle="1">
    <style>@media (prefers-color-scheme: dark) { [data-ink="ink"] { stroke: #e6edf3 } }</style>
    <path data-author="q7Hk2mZ0aB1c" data-t="1730757000123" data-ink="blue" stroke="#2f6fdf" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round" d="M120 80L131 84 140 92"/>
    </svg>

- Readable: a person reads who drew what and when; a stroke is a line,
  so a diff of two versions is a stroke added or taken away.
- Renderable without the editor: any browser, GitHub, an `<img>`. The
  ink colour is a literal (the file must render where the editor's
  variables are not) and turns light under a dark scheme (the `<style>`);
  in the editor each ink is drawn from the chrome's palette instead
  (`data-ink`), so it follows the theme.
- A union under merge: strokes are only appended (and an author takes
  back only their own); the identity of a stroke is `data-author` +
  `data-t`, so two sets of strokes merge by keeping both.

Weighed and not taken:

- A bitmap: two peers' pixels cannot be merged, and it reads as nothing.
- `.doodle.json` of strokes and an SVG render beside it: two files for
  one thing (the maintainer asked for one type), the render a copy that
  can disagree with its source; the SVG already carries the strokes.
- A file per author (`doodle/<name>/<author>.svg`) composed on read: no
  single picture renders elsewhere, and a reader of the vault sees a
  folder, not a drawing.
- A second Automerge document per doodle in the share: a sync channel,
  signing and roles of its own to build. The note's live document
  already carries fence bodies with all of that (below).

### How the merge works

The doodle is a **fence naming its file**, ```` ```doodle attachments/doodle-x1y2z3.svg ````,
so it is exactly a named fence of the note (codeblock opens the file;
its body in the note is the file's text, as every named fence's is) whose
code is hidden and drawn as a picture, as a terminal's is drawn as a
shell (`extensions/doodle.ts`, the node view in `codeblock.ts`).

- **Live** (the case of two people drawing at once): the fence's body is
  text in the note's Automerge document. A stroke is one line inserted
  before `</svg>`; two strokes made at once are two insertions at the
  same place, and Automerge keeps both (each insertion's characters stay
  together, the two ordered by actor). An undo deletes one's own line.
  The file is the note's render: the note's writer (one replica, the
  sharer while live) writes the fence through to its file
  (`live/fence-files.ts`, unchanged), so no two replicas ever write the
  file and the version log never splits it into a conflict copy. Signing,
  roles, the writer's election and the "only files the share covers"
  rule are the live note's, for free.
- **Not live**: the file is the source, read and written by codeblock
  through the version log as any named fence. Two replicas drawing apart
  and syncing later get the log's conflict copy, as any file does.
  TODO: a stroke union of two SVG versions (trivial given the keys) as
  the log's merge for `data-doodle` files.
- **Sharing**: a share of a note takes what it embeds; a doodle fence's
  file counts as embedded (the vault's `parseNote` reports it,
  `shareClosure` takes it), so a share made after drawing carries the
  file and covers it for the live writer.

### The Markdown

```` ```doodle <path> ```` (the info string's first word the kind, the
second the file), not `![[sketch.svg]]` with a draw mode: an image is an
inline atom with no text in the live document, so concurrent strokes
would have nothing to merge in (the file would come by the share's sync,
as versions, and split into conflict copies). The cost, said plainly:
the note holds the SVG as the fence's body, as any named fence holds its
file's text, so another Markdown viewer shows the note's doodle as SVG
source in a code block, while the file itself renders anywhere.
TODO: the image syntax as the doodle's form once a doodle has a document
of its own.

## 2. The block

- **Markdown**: ```` ```doodle <file> ```` parsed through `keepFenceInfo`
  (markdown-it renders only a fence's first info word; the whole info is
  kept as `data-info` for `fenceInfo`), serialized back as written
  (`codeblock.ts`). Round trip: `doodle.test.ts` (the note's Markdown is
  byte for byte the text it was read from) and the scenarios (the note's
  file on disk holds the fence with the file's text as its body).
- **The node view** (`codeblock.ts`, beside the terminal's): the code is
  hidden (the terminal's `hiddenCode` and its zero-height scroller), the
  sheet (`mountDoodle`, `doodle.ts`) appended to the `.cm-editor`. A
  stroke is a change dispatched to the hidden CodeMirror, so codeblock
  saves the file (off line) and the change reaches the note (live: the
  document) as any edit of a named fence. Redraws keep each stroke's
  element by `author/t`: nothing flashes.
- **Drawing**: pointer events on an SVG sheet in fixed 960×480 units
  (`getScreenCTM` maps the pointer), pointer capture, points closer than
  1.5 units dropped, coalesced events taken. Four inks (the chrome's ink,
  accent, danger, warning) and three widths, Undo (⌘Z / Ctrl+Z on the
  sheet, or the button) takes away the author's last stroke only.
- **`/doodle`** (and `/draw`, matched by the description's "drawing"):
  a fence naming `attachments/doodle-<6 random>.svg`, its body the
  empty sheet, `NAMED_HERE` set (live, the writer's own new file). A
  doodle whose file is missing has it written from the fence before
  codeblock opens it (codeblock would create it empty and empty the
  fence).
- **Security**: a peer's file is drawn from path attributes alone (`d`
  only moves and lines in numbers, colours `#hex`, authors a word); never
  its markup. Codeblock's own SVG preview, which imports the markup, is
  off for doodles (new `CodeblockConfig.svgPreview`; SESSION.md records
  the preview's risk for other `.svg` fences).
- **Test surface**: `state().doodles` (file, strokes `author/t`,
  `drawing`, `refused`). vitest's real pointer: `commands.pointerStroke`
  (vitest.config.ts).

Found on the way and fixed: a stroke's line was inserted with a blank
line before it (`addStroke`); the tools hid for good when the host's
access was asked while codeblock still read the file (codeblock's
`fileReadOnly`): loading is no refusal now, a press waits for it, and
access is asked again after every transaction.

## 3. Two peers drawing at once

- `accept-doodle-3-two-peers-at-once`: the host draws, shares to edit,
  the peer joins; both hold the button down and move, then both release
  (Chromium); both end with the same three strokes in the same order,
  two authors, **two heads on both replicas** (the strokes were
  concurrent changes, merged), the host's vault file holds the three; a
  reload of the peer and then of the host shows them; the peer's Undo
  takes its own stroke only, on both sides and in the file. Shots
  `m4-doodle-3-both-strokes-{light,dark}-{chromium,firefox}.png` (the
  peer's side: ink, blue and amber lines; in dark the ink is light).
- Firefox: Playwright's Firefox has one pointer for all pages of a
  browser; with the host's button held, the peer's moves landed on the
  host's sheet (the host's stroke zigzagged between both lines, the peer
  drew none: seen in the first run's shots). There the two strokes are
  made one after the other with no wait; the merge is asserted, the
  two-heads proof is Chromium's. The harness's limit, said in the
  scenario.
- `accept-doodle-3-made-while-live`: the note shared first, the doodle
  made live by the sharer, both draw, the live writer writes the file
  (no proposal: the sharer's own new file).
- **A commenter who draws: refused with a word.** Decided against a
  suggestion: a stroke has no text a contributor reads to judge, and a
  suggested stroke would need its own drawing (dashed, ✓/× per stroke)
  in a sheet that is not text. The commenter's sheet shows no tools, and
  a press says "Drawing needs edit rights: you may comment on this note"
  under it; nothing changes on either side, no suggestion is held, the
  file is unchanged (`accept-doodle-3-commenter-refused`; shots
  `m4-doodle-3-commenter-refused-*`). A read link's holder and a note
  only shown are refused the same way.
- Shots `m4-doodle-2-two-inks-*`: the host's ink and red strokes.

## Open

- Off line, two replicas drawing apart get the version log's conflict
  copy (TODO: a stroke union as the log's merge for `data-doodle` files).
- A peer's `/doodle` while live: the sharer is shown a proposed file (✓
  writes it), files-collab's rule for any fence a peer names.
- Another Markdown viewer shows the note's doodle as SVG source in a
  code block (the file itself renders).
- No eraser, no resize of the sheet, no touch-specific tuning.

## Dependencies

None added.

## Gates (on wip/doodle, 22:47Z)

- typecheck, the editor's build, codeblock's and the vault's builds: green.
- `--grep accept-doodle`, both browsers, 2 workers: 10/10 (an earlier
  run under the whole vitest suite's load, load average 84, lost two
  Firefox browsers and timed one out; rerun when quieter, all pass).
- `--grep accept-files-collab` (the code fences' group): 62/62.
- vitest: `doodle` 8/8 in Chromium and Firefox; `visible`, `layout`,
  `slash-commands`, `codeblock`, `terminal`, `code-tabs`, `code-files`,
  `peer-files` together 89/89 (the link preview card in `visible` fails
  now and then beside them under load, passes alone: SESSION.md);
  `visible`, `slash-commands` in Firefox 16/16.
- The vault's suite: 114/114 (node; one closure test added).
- Codeblock's suite: 94 passed (its e2e project wants `/usr/bin/google-chrome`,
  absent here, as before).
- `pnpm test:run` once: 1228 passed, 27 failed in 12 files under the
  machine's load; each of the 12 files rerun alone passes (embed-keys,
  palette, selection-menu, terminal, link-preview, boundary, components,
  live, presence, suggestions, sync-plugin, visible).

## Hours

Item 1 (format) 0.1 h, item 2 (the block) 0.3 h, item 3 (two peers,
commenter) 0.2 h, tests, docs and gates 0.3 h: about 0.9 h of the 5 h
budget (21:53Z to 22:47Z wall, with the whole suite's run).

## Fix round (after the critique, 22:55Z to 23:02Z, 0.15 h)

The critic's blocker: a hostile editor's client writes lines into a
doodle's text; the live writer wrote them verbatim into the sharer's own
file, and codeblock's SVG preview, opening that file later, imported the
markup into the page (`<foreignObject><img onerror>` ran in Chromium,
`<image onerror>` in Firefox); the same for any `.svg` fence a peer names
and the host accepts. Reproduced by the critic's
`accept-doodle-critic-hostile-doodle-file` and
`accept-doodle-critic-svg-fence-script` (fa5cc0b6).

- Codeblock's preview of every `.svg` is now an `<img>` of a `blob:` URL
  of type `image/svg+xml` (`renderSvgInto`): an image runs no script or
  handler and loads nothing outside itself. Test:
  `codeblock/src/svg-preview.browser.test.ts` (a hostile SVG: `onload`,
  `<image onerror>`, `<foreignObject>`, `<script>`, `javascript:`,
  external `<use>`; nothing of it in the page, nothing run).
- Live mode's writer writes a doodle's file in its clean form
  (`cleanDoodle`: the sheet and each stroke rewritten from its checked
  attributes; a file the editor wrote is unchanged by it); a missing file
  is written the same way. The hostile scenario now also asserts the
  host's file holds none of the peer's other lines.
- Cheap notes taken: a doodle is a doodle only for an `.svg` file
  (`isDoodle`), and the share's closure takes only a non-hidden `.svg`
  for a doodle fence (a `doodle private.md` fence took the private note
  into the share; vault test added); the info string past the file is
  kept and written back (`infoRest`, ```` ```doodle a.svg x ````). Left:
  the tab label's 28ch cap (codeblock's, every named fence: SESSION.md).

Gates: `--grep accept-doodle` both browsers, 2 workers: 14/14 (the two
critic cases included); `doodle` vitest 10/10 in Chromium and Firefox;
`visible`, `slash-commands`, `codeblock`, `peer-files` 41/41; codeblock's
suite 95 passed (e2e wants google-chrome, as before); the vault's share
tests 25/25; typecheck and builds green.

## Fix round 2 (the acceptance pass, 23:08Z to 23:25Z, 0.3 h)

- **A press under a doodle ending the note focused its file-name field
  (Chromium).** Reproduced by `accept-dd-n-two-doodles-one-note`: the
  press lands on the empty paragraph after the window; ProseMirror
  resolves it to that paragraph, but Chromium's caret goes to the
  nearest text, the window's bar, and read back it is the fence's, so the
  node view's `setSelection` focused the field (typing there offered to
  rename the file). Fixed in the code block extension, so for every
  fence: a capturing mousedown on the editable takes a press on an empty
  textblock right after a window, and a press on the note's own box under
  a window (the next textblock's start, or a new paragraph when the
  window ends the note), and puts the caret there. vitest in a frame did
  not reproduce the native placement for a doodle or a plain fence, so
  the scenario is the proof; whether a plain fence did it in the demo
  was not tried.
- The scenario `accept-dd-draw-two-peers-at-once` took the first
  stroke's author for the host; two strokes made at once are ordered by
  actor, so it failed when the peer's came first. It reads the host's key
  now.
- The title bar's bare-name Enter creating a new `.svg` instead of
  opening `attachments/doodle-<id>.svg` is the title bar's ranking:
  SESSION.md.
- File names: `attachments/doodle-<id>.svg` (one id; the note's name is
  no longer in it, which repeated "doodle" for a note named after one; 26
  characters, so the tab shows it whole).
- An `.svg` opened by itself is drawn as an image at its own size, at the
  window's top left (codeblock's preview since the first fix round): fine
  as an image.

Gates: `--grep accept-d` both browsers, 2 workers: 26/26; vitest
`codeblock`, `doodle`, `slash-commands`, `code-tabs`, `terminal`,
`visible` 72/72 and `codeblock-focus`, `code-files`, `own-line-keys`,
`layout` 27/27 in Chromium; `doodle` in Firefox green, `codeblock` in
Firefox 3 of 19 failing at the previous tip as here (SESSION.md);
typecheck and build green.
