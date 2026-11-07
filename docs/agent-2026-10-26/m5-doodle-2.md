# Mission 5, stream doodle-2: the brush, pressure, the conflict copy

The maintainer: "For `/doodle`, include a custom brush color selector
widget as the last option. Do something similar for the brush itself as
well (ideally something fairly configurable — customizing size/thickness,
tip, opacity, etc., if it could work with a stylus and also allow creating
custom tips — I specifically want to be able to do something boxy like in
MS Paint — that would be very cool)." Pressure from pointer events where
the device gives it; tips as data in the file so a custom tip travels with
the drawing. And answer 2's leftover: "a doodle drawn on two replicas while
not live gives a conflict copy (decide the merge)."

Budget 3 h (brought forward from 4). Matrix:
`scenarios/accept-doodle-2.scenario.mjs` (`doodle-2-*`).

## 1. The colour widget

- **Problem**: four fixed inks only.
- **Done**: after the inks, up to three colours picked lately, then the
  picker as the last swatch: a native `<input type=color>` laid unseen
  over a swatch (a dot of the last colour picked, in a ring: the swatch
  that opens something). The platform's own dialog (with its eyedropper
  where there is one) was taken over a picker of our own: nothing to
  build or keep, and it is what a person knows. While it moves the brush
  follows (`input`); once chosen (`change`) the colour joins the reader's
  setting `doodle.colours` (newest first, eight kept, three shown), so a
  recent colour is a press away in every drawing, after a reload too. A
  picked colour is a literal in the file and in the editor (it does not
  follow the theme, as the four inks do).
- **Scenario**: `doodle-2-colour-picker` (the picker last; `fill` on the
  colour input, as Playwright drives one; the stroke in the colour in the
  editor and in the file; the recent swatch, an ink, the recent swatch
  again; a reload keeps the swatch and the stroke's colour).
- Shots: `m5-doodle-2-1-picker-{light,dark}-{chromium,firefox}.png`.

## 2. The brush: tips, size, opacity, pressure, a tip of one's own

- **Done**: *Brush* in the tools opens a panel under them (on request,
  in flow, so nothing floats over the sheet): the tips, *Size* (1-64),
  *Opacity* (10-100%, steps of 5), and a 44px pad to draw a tip in.
  Escape closes it. The three widths stay (quick sizes; the slider shows
  theirs too).
- **Tips** (`TIPS` in doodle.ts): round; **square** (MS Paint's); a
  **nib** (a thin ellipse at 45°: thick one way, thin the other); every
  tip the file declares; one's own.
- **The format** (decided first). A round stroke at one width is an SVG
  line as before (compact, every earlier file's form). Any other stroke is
  its **outline**: for each step of the line, the convex hull of the tip
  stamped at both ends, all in one filled path. Hulls turn one way, so the
  `nonzero` fill paints their union once (opacity stays even where they
  overlap). The stroke names its tip and size (`data-tip="square"
  data-size="24" fill="#…"`), and the tip is declared once in the file,
  with the first stroke that uses it:

      <defs><path id="tip-square" data-tip="square" d="M-1 -1L1 -1 1 1 -1 1Z"/></defs>
      <path data-author="…" data-t="…" data-ink="ink" data-tip="square" data-size="24" fill="#1e1e1e" d="M4 4L16 4 106 34 106 46 94 46 4 16Z…"/>

  So the file renders anywhere an SVG does, the same everywhere (the
  outline is the drawing; nothing depends on a renderer stamping a
  marker), and a tip travels: whoever opens the drawing is offered its
  tips. Opacity is `opacity` on the path.
- **Square: which looks right.** `stroke-linecap: square` +
  `stroke-linejoin: miter` turns the square with the line (a diagonal is
  as thin as a horizontal, its ends cut at 45°) and mitres the corners:
  not Paint's. A stamped square keeps its angle, so a diagonal is as wide
  as the square's diagonal and the ends are square-cornered: what Paint's
  square brush draws. Taken (shot `m5-doodle-2-2-tips-*`: the left stroke).
- **A tip of one's own**: a stroke in the pad; its hull, centred and
  scaled into the box from -1 to 1, is the tip (`customTip`), named by its
  shape (`c` and a short hash: the same shape drawn twice is one tip), kept
  as the setting `doodle.customTip` for the next drawing, and declared in
  the file with the first stroke. TODO (in the code): a concave tip (a
  ring, a star) is taken as its hull; stamping one needs its convex parts.
- **Pressure**: each point keeps the pen's pressure as the tip's scale
  (`pressureScale`: 0.5, a mouse's and a pen at rest, is the size; from a
  third to half again more). Taken from a pen (`pointerType: 'pen'`), and
  from a touch that reports a pressure of its own; a mouse draws at the
  size. A round stroke with varying pressure becomes an outline of the
  round tip (a 16-gon).
- **Scenarios**: `doodle-2-tips-size-opacity` (the panel hidden until
  asked, the tips offered; square at 24, the nib in red, round in blue at
  50% by the sliders' keys; the file declares each tip, each stroke its
  tip, size, colour, opacity; the note's Markdown holds the file as the
  fence's body byte for byte; a reload draws the same and leaves the file
  unchanged), `doodle-2-custom-tip-travels` (live: the host draws a
  triangle in the pad, strokes with it; the peer sees the stroke drawn
  with that tip, is offered the tip, draws with it; the file declares it
  once, both strokes name it), `doodle-2-pen-pressure` (Chromium:
  Playwright's mouse has no pressure and only Chromium's own input,
  `Input.dispatchMouseEvent` with `pointerType: 'pen'` and `force`, sends
  a pen; Firefox's remote protocol has none: the harness's limit. Light
  then hard: the outline's last steps over twice its first's height; a
  mouse stroke after is a line of the chosen width).
- **vitest** (`doodle.test.ts`, "The brush in the file"): every attribute
  round-trips (`parseDoodle` gives back what was written, each line
  written again is itself, `cleanDoodle` of the file is the file) for a
  picked colour with opacity, square, nib and a custom tip; the square's
  outline on a diagonal (six corners, the box); one turning sense for
  every hull; a custom tip normalised and named by its shape; pressure's
  scale; storage's merge of two sides with tips. In the editor, with real
  pointer input: the picker is the last swatch, a picked colour becomes
  the setting and a recent swatch, the panel's square tip draws a filled
  outline in that colour, and a pen's rising pressure (synthetic pointer
  events in vitest) widens the outline. `visible.test.ts` covers the
  Brush button, the tips, the sliders and the pad.
- Shots: `m5-doodle-2-2-panel-*` (the panel open), `m5-doodle-2-2-tips-*`
  (square, nib in red, round in blue at 50%), `m5-doodle-2-2-custom-tip-*`
  (the peer's side: the triangle tip offered, both strokes with it),
  `m5-doodle-2-2-pressure-*` (Chromium).

## 3. The conflict copy (answer 2's leftover)

- **Reproduced first**: `doodle-2-off-line-union`. The way to be apart
  took two tries: `context.setOffline(true)` does not close a WebSocket
  already open in Chromium (the host's "off line" stroke reached the
  peer), and the demo's relay client has no reconnect (ws.ts's TODO), so
  the scenario routes the peer's sockets through Playwright
  (`context.routeWebSocket`) and holds the frames both ways while apart,
  delivering them in order after (`partition`). To each side the other
  went quiet and catches up, as two replicas apart do. Seen before the
  fix (with storage's merge only): both disks held the merged files, no
  copy, but neither window showed the other's stroke (see the second
  finding below).
- **The decision: storage's merge**, not the editor's. Two replicas'
  versions fork in the version log, and the log's tie-break (`settle`) is
  where a conflict copy is made; a merge there runs on every replica
  (vault, share stores, eznote), with nothing to wire. A small generic
  hook, `VersionLogOptions.merge` (default `defaultMerge`, `null` for
  none), takes a fork's three sides (the version forked from, the winner,
  the loser) and returns merged bytes or null (the copy). The log records
  the merge as a version with both tips as parents, **sorted**, so its id
  (a hash of bytes, path and parents) is the same on every replica that
  makes it: two replicas merging apart make one version, not a new fork.
  A stale `put` the merge takes is merged with the head and written on it.
  A merge `admit` refuses is not made (a reader's replica keeps the copy).
- **The doodle merge** (`mergeDoodle`, line-level: storage knows the keys,
  not SVG): the union of the strokes (`data-author`/`data-t`) and tips
  (`id`), less what one side took back since the fork; strokes in time
  order, then author. Deletions are honoured by the **fork**, not by a
  tombstone in the file: a stroke the fork held that one side no longer
  has was taken back (Undo). Weighed: a tombstone line per undone stroke
  (the file grows with every undo, and a reader sees dead lines) against
  the three-way merge (the log already keeps the fork). Taken: three-way.
  With no fork (the file made on both sides apart), the plain union.
- **The note too**: a doodle's fence holds the SVG as its body, so the
  note forks with its drawing; without more, the note would get the copy.
  `mergeNoteDoodles`: when two versions of a `.md` differ only inside
  ```` ```doodle <file>.svg ```` fences (or the rest changed on one side
  alone), the bodies are merged as doodles and the note with them; any
  other difference is a person's and keeps the copy.
- **Second finding, fixed**: codeblock's windows hear only one another's
  saves (`fileChangeBus`), never a log's; the note was read again, the
  doodle's window kept its own text (and would have saved it back). A
  doodle now follows its file's log while not live (`followDoodleFile`,
  codeblock.ts): unsaved strokes are written first (`persistFile`: a stale
  write is merged by the log), then the head's text is given to the window
  as a file's change (`fileChangeBus.notify`, no edit, the next save on
  that version). Codeblock's `notify` takes a null source view now (types
  only). The same gap for text fences is left (TODO in the code: unsaved
  typing would need mapping, as `refreshCode` does; SESSION.md).
- **Verified**: `doodle-2-off-line-union`, both browsers: a doodle drawn
  and shared, both live then both stop, apart each draws (each sees only
  its own), back: both show the three strokes in the same order, the host's
  file and the peer's copy hold the three, the note's fence on disk holds
  them too, no conflict copy on either side. storage `merge.test.ts` (11):
  the merge's rules; two memory replicas drawing apart (one takes back a
  stroke) sync to the same merge version (two parents) with no copy; a
  doodle made on both apart; the copy kept with `merge: null`; a stale put
  merged. The existing storage suite (sync, settle, versions) unchanged:
  167 passed in node. The vault's: 115.
- Shots: `m5-doodle-2-3-apart-*`, `m5-doodle-2-3-merged-*`.

## Open

- **A doodle made while live**, after the note was shared, names a file
  outside the share's paths (the share's closure is taken when it is
  made; the live writer writes the new file to the sharer's vault alone).
  Once live stops the joiner's window on it is read-only ("This drawing is
  only shown here", `outsideShare()` in codeblock.ts): the joiner's own
  strokes are refused. The host's later strokes do still reach the peer's
  view (the note's fence carries them; the acceptance pass's shot shows
  them). It waits for share-coverage, landing next. It is the share's scope (a share following the files its notes
  come to name), the same for any fence naming a file made while live, not
  the doodle's. Scenario `doodle-2-off-line-made-live` (`open`).
- **Text and drawing both changed apart** keep the note's conflict copy,
  as designed: the drawing itself is merged (its file), but a note whose
  text outside its doodles changed on both sides is a person's to
  reconcile; the other side's line is in the copy, nothing lost
  (`doodle-2-accept-off-line-text-too`).
- A concave custom tip is stamped as its hull (TODO in `customTip`).
- Text fences do not follow their file's log (above, SESSION.md).
- A file written before this stream keeps its older `<style>` line (ink
  turns light under a dark scheme as a stroke only); live mode's writer
  (`cleanDoodle`) writes the new one.

## Fix round (after the critique, 00:21Z to 01:00Z)

- **A note's doodle fence read past its end** (critic): `DOODLE_FENCE`'s
  lazy match did not know a fence closed by a longer run or an indented
  one, ran on to the next ```` ``` ```` fence, and merged and sorted a
  person's prose into the SVG with no copy. The fences are now read line by
  line as CommonMark closes them (the same character, at least as long, at
  most three spaces in, nothing after but spaces), and a doodle's body must
  end in `</svg>`. Anything unsure (never closed, closed by the other
  character or a shorter run, a body ending otherwise): no merge, the copy
  as before. storage `merge.test.ts`: the critic's case for both closers,
  and each unsure case (13 tests now).
- **A stroke during `followDoodleFile`'s awaits** (critic): the head's
  notify overwrote a stroke or an Undo made between the persist and the
  read. The doc is now taken before persisting, and the head given only if
  the view still holds it; otherwise that edit is persisted too (merged by
  the log) and the head read again.
- **The picker's focus** (critic's `doodle-2-critic-picker-focus`): the
  unseen input's focus showed nothing; the swatch takes the chrome's ring
  (`:focus-within`, `--ezco-mde-accent`).
- **The lead's decision on finding 3** (could a merge widen a share?):
  share-coverage (landing soon) grows a share's coverage only from the
  owner's explicit acts in the editor, never from note versions, so a merge
  version signed by the owner cannot widen a share. No change here.
- **Said plainly**, the merge's limits:
  - A stroke line edited by hand on both sides keeps the leaf's line (the
    side the tie-break chose): the key is `author/t`, the first line seen
    with it wins.
  - Hand-made multi-line SVG in a doodle file (an element over several
    lines, a group) is merged as lines and sorted: other lines keep their
    text but come after the tips and before the strokes, in text order.
    The editor writes one element per line, so its own files never do
    this.
  - The three-way base is the version the branches forked from (the
    tie-break's fork), not a computed common ancestor: after earlier
    merges, a stroke taken back on one side may come back in a later
    merge where the fork predates it.
  - The tip pad is pointer-only (no keyboard way to draw a tip; the
    built-in tips are buttons).

Gates after the rebase onto b3ac1591: `--grep accept-doodle` both browsers, 2 workers: 37/37 (the critic's picker focus included) and the open made-live case failing as recorded; storage (node) 169/169; vitest `doodle`, `visible`, `codeblock`, `layout` 55/55; typecheck green. About 0.35 h.

## Post-acceptance round (00:40Z to 00:55Z)

- **A foreign doodle file's hostile lines survived a save**
  (`doodle-2-accept-hostile-tip`): a stroke was one inserted line, so a
  `<script>` or an `onload` the file came with stayed. Every write of a
  doodle file is now its clean form: the editor's change (the node view's
  `change`, codeblock.ts: when the text after the change is not
  `cleanDoodle` of itself, the whole text is replaced by it; a file this
  editor made gets the change alone, so live insertions still merge),
  live mode's writer (`cleanDoodle`, as before), and storage's merge
  (`merge.ts`: a root with the sheet's attributes only, the editor's
  dark-scheme `<style>`, and paths with the doodle's attributes, every
  value checked and the line written again; any other line is dropped, and
  a root with anything else on it is no merge). A foreign file's own
  viewBox is written as the sheet's (the editor draws it at 960×480
  anyway). Tests: `doodle.test.ts` (a foreign file's first stroke writes
  the clean file, nothing ran), storage `merge.test.ts` (script, `on*`,
  `javascript:`, `<image>`, `<foreignObject>`, `@import` from either side:
  none in the merge).
- `doodle-2-accept-own-tip-elsewhere` failed in Chromium on the rerun: the
  scenario reloaded the page before the tip's setting was written (the
  write is part of `idle`); it waits on `idle` now. Found beside it: a
  very flat drawn tip, its rounded corners on one line, was drawn again
  through the hull on reading the setting and lost (two points); the kept
  shape is now taken as it was made (`customTipOf`; `doodle.test.ts`).
- Text and drawing both changed apart keep the note's copy, as designed
  (Open, above); `doodle-2-off-line-made-live` waits for share-coverage.

Gates: `--grep accept-doodle` both browsers, 2 workers: 50/50, the open
made-live case failing as recorded (2/2); storage (node) 170/170; vitest
`doodle` 18/18; typecheck green. About 0.3 h.

## Final-pass fix (01:49Z to 02:05Z)

- **The finding** (data loss, `final-m5-doodle-2-n-made-live-peer-first`,
  4 of 4): a doodle made while live, both stop, the peer draws (it reaches
  the host), and the host's next stroke was kept nowhere, not even on the
  host.
- **Seen** (logged in the run): the host's pointerdown reached the sheet,
  then the doodle's node view was destroyed and made again before the
  pointerup, which the new sheet ignored (it never saw the pen go down).
  Not `followDoodleFile`, nor codeblock's whole-document notify: both had
  already given the host the peer's stroke. The rebuild came from the note
  being read again (`refresh` → `takeExternal` → `setContent`): host and
  peer both wrote the peer's stroke into the note (the peer drew it, the
  host's fence forwarded it), the log merged the two (`mergeNoteDoodles`),
  and the merge wrote the fence's body at column 0. The doodle sits in a
  list item, so its body left the list's indentation: the list was read
  with other markup and ProseMirror built it, and the doodle, anew.
- **Fixed, the cause** (storage `merge.ts`): a doodle fence's body is
  merged without its fence's indentation and given it back after, every
  line (an empty one too, as the editor writes it), and the empty lines
  before the closing fence kept as the winning side had them (the doodle
  merge ends on `</svg>`). A body line short of the indentation is not a
  body the merge is sure of: the copy. So a merged note is the note both
  sides wrote, and taking it changes the fence's body alone.
- **Fixed, the fragility** (`filesystem.ts`, `refresh`): while a stroke is
  being drawn in the note (`.ezco-mde-doodle[data-drawing]`), the note's
  new version is taken once the pen is up (pointerup or pointercancel, then
  a task): by then the stroke is an edit, the note is unsaved and saves
  first (merged by the log). Live mode's start and stop rebuild fences
  too (SESSION.md).
- **Tests**: storage `merge.test.ts` "keeps a fence in a list item
  indented as the item" (fails before the fix: the body at column 0);
  `doodle.test.ts` "keeps a stroke being drawn when the note is read again
  meanwhile" (a list's start changed under a stroke; fails before: the
  sheet was made again).
- **Gates**: the case passes in both browsers; `--grep final-m5-doodle`
  both browsers, 2 workers: 11/11; `--grep accept-doodle` both browsers:
  50/50, and the open `doodle-2-off-line-made-live` now passes (2/2: share
  coverage landed; its `open` mark is the lead's to lift); storage (node)
  172/172; vitest Chromium `doodle`, `codeblock-refresh`, `autosave`,
  `codeblock` 55/55, Firefox `doodle` 19/19; typecheck green. About 0.3 h.

## Dependencies

None added.

## Gates (wip/doodle-2)

- typecheck, the editor's library build, storage's and codeblock's builds: green.
- `--grep accept-doodle` (the m4 doodle group and this matrix), both
  browsers, 2 workers, `--acceptance`: 35/35, and the open
  `doodle-2-off-line-made-live` failing as recorded (2/2). Dark,
  `--grep accept-doodle-2`: 13/13 (and the open one).
- vitest Chromium: `doodle`, `visible`, `layout`, `list-alignment`,
  `codeblock`, `comment-margin`, `rail`, `nav-layout`, `settings`,
  `slash-commands`: 134 passed, 1 expected fail. Firefox: `doodle`,
  `visible` 28/28.
- storage (node): 167 passed (`merge.test.ts` 11 new); its browser project
  was not run (no change there). vault (node): 115/115.
- `pnpm test:run` once (under the lock): 1328 passed, 8 failed in 7 files
  (embed-keys, emoji-picker, link-menu, link-preview, suggestions,
  sync-plugin, workspace); each rerun alone passes (16, 6, 11, 37, 18, 76, 7).

## Hours

About 0.9 h of the 3 h budget (23:16Z to 00:06Z wall): the format and
storage's merge 0.3 h, the tools 0.2 h, the off-line scenario (the
partition, the window following its file) 0.3 h, gates and docs 0.2 h.
