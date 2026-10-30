# m3 `focus`: a code block's field takes the focus on load

Acceptance F3 (first pass), G4 (second and third). Found on the base.

## The problem

Opening `test.md`, the note scrolled to the *Virtual filesystem* code
block and its tab field took the focus. After a reload, a click at the
end of "This editor supports Markdown syntax.", Enter and typing put the
keys into a code block's field (`src/App.tsxBeta line here`).

## Reproduced (base d793c51)

`scenarios/focus.scenario.mjs`, run on the base sources (dev server on
5179, `?ws` host page sent to the plain demo by `goto`, real clicks, Enter
and `keyboard.type`):

- `focus-on-load`, Chromium: the focus in `INPUT.cm-toolbar-input`, the
  note scrolled 2698–3058 px. Firefox (tmpfs): the same, 2969–14715 px.
  Shots `m3-focus-load-base-stolen-light-{chromium,firefox}` (the page at
  *Virtual filesystem*).
- `focus-reload-then-type`, Firefox, first run: the keys went into the
  `example.ts#L9-L11` block's field (`example.ts#L9-L11Beta 2t6yu line
  here`), the note scrolled to 15022. Chromium: the focus on `BODY`, the
  note at 2800, the typed line not after the clicked one. On the base the
  first step's `Alpha` line was lost too (typed into a field).
- A probe (`tmp/probe.mjs`, `focus()` patched to log stacks) gave the
  path: Tiptap's mount `autofocus` focuses the note, then the code block's
  file read → `forwardUpdate` → `view.dispatch` → `selectionToDOM` →
  the node view's `setSelection` → `toolbarInput.focus()`.

## The cause

Two, in sequence:

1. `codeblock.ts` `forwardUpdate` set the note's selection to
   CodeMirror's whenever the change was a doc change (`cmView.hasFocus ||
   update.docChanged`, "initial file loading"). A file's text arriving
   after the note was shown moved the note's caret into the block. With
   the note focused (the mount's autofocus, or the reader's click),
   ProseMirror called the node view's `setSelection`, which focuses the
   toolbar field when CodeMirror is not focused; the browser scrolled to
   the field.
2. `setContent` leaves the caret at the note's end. The mount's autofocus
   runs a frame later with `scrollIntoView`; in Firefox the load often
   comes first, and the page scrolled to the note's end (3060 px) with
   the caret there, so typing after load went to the end.

## The fix

- `forwardUpdate` sets the note's selection only while CodeMirror holds
  the focus; otherwise the transaction maps the note's selection.
- `loadContent` (filesystem.ts) puts the caret at the start after a
  prose note's `setContent`.

Not touched: `wasCreatedEmpty` (a typed fence still focuses its field:
`codeblock.test.ts` "gives up an empty fence typed with ```" waits for
it), `setSelection` itself, the `outsideShare` paths.

Weighed: guarding `setSelection` (no field focus unless the caret came by
arrow keys) treats the symptom; the caret would still jump into the
block. Turning off the mount autofocus would also stop the scroll, but
`index.ts` documents it as intended, so it is left for the lead (below).

## Round 2 (the critic's two cases)

- **A loaded lone empty fence took the focus.** `wasCreatedEmpty` focused
  the field of any empty fileless block on mount, typed or read. My first
  test's empty fence sat right after the `src/App.tsx` fence, a hidden
  tab, so it never exercised this. Reproduced with scenario
  `focus-empty-fence-reload` (type ``` after the line, back to the note,
  autosave, reload): the focus in the empty fence's field after the
  reload, Chromium and Firefox (shots
  `m3-focus-empty-fence-base-stolen-light-{chromium,firefox}`). Fix:
  blocks built while a note loads (`loadingFile`) or from the editor's
  first content (before Tiptap's `isInitialized`) are not "created".
  Chosen over a marker set by each creation path (input rule, slash
  command, "+"): one place, those paths untouched. Shots
  `m3-focus-empty-fence-fixed-light-{chromium,firefox}`.
- **A note starting with a code block** gave that block's field the
  focus: `setTextSelection(0)` resolved inside it and the mount's focus
  reached its `setSelection`. The caret now goes to the first textblock
  that is not code (front matter skipped as well); a note of code alone
  keeps its selection.
- vitest `codeblock-focus.test.ts` now has a paragraph between the two
  fences, a case for the lone empty fence, one for a note starting with
  a code block, and one that a fence typed with ``` still opens its
  field. On the previous tip 3/5 fail in both engines; now 5/5.
- `comment-margin.test.ts`: an `it.fails` case (panel at 1400, the note
  at its top: the comment looked at loses `is-current`), failing on that
  assertion.
- The mount autofocus (caret at the start, no scroll) is accepted as is.

## Round 3 (the acceptance pass's two neighbours, fada790)

- **A note starting with a code block, opened through the title bar**
  (both browsers): the block's field took the focus, typing went into it
  (`jsHello`). `loadFile` focused `'start'`, inside the block, and its
  node view's `setSelection` focused the field (a reload took the other
  path, the caret rule, and was fine). It now focuses the note's first
  text, the position that rule picks; a note of code alone is not
  focused. Scenario `accept-focus-code-first-note-by-title-bar`; vitest
  "opens a note that starts with a code block …" (fails without the fix).
- **Chromium: a click after a comment card** put the keys where the caret
  was before the card. Traced with `Selection.prototype` patched to log:
  the click's release ran `handleClick` (comments.ts), which closed the
  open comment (`closeAll` → `focusComment(null)`); that transaction ran
  before ProseMirror had read the caret Chromium placed (its
  `selectionchange` is a task later, after input), so `selectionToDOM`
  wrote the old selection back. Firefox reads it in time. Fix: flush
  ProseMirror's DOM observer before closing (internal API
  `view.domObserver.flush()`; setting the selection from `pos` ourselves
  would second-guess the browser and a shift-click). Scenario
  `accept-focus-comment-card-then-click`; vitest "puts the caret where
  the note is clicked after a card was …" with real clicks and keys:
  the page made busy on `mousedown` so the release goes before the
  selectionchange as in the demo, and 600 ms before the press (else
  ProseMirror reads a double click). Fails without the fix in Chromium;
  passes in both engines with it.
- `accept-focus.scenario.mjs` committed as ours.
- SESSION.md: `menu-label`/`commands-actions` with keys 0 ms apart.

## Open, for the lead

- The new start-of-note caret showed a latent `comment-margin` behaviour:
  in a panel, a comment looked at loses `is-current` at once to the spy
  when another's text is nearer the reading line. The panel test relied
  on the load scrolling to the note's end; it now scrolls there itself.
  SESSION.md.
- Chromium: a 0 ms Playwright click right after load does not move the
  selection (base too); the scenario holds clicks 80 ms. SESSION.md.

## Verification

- Scenario `focus.scenario.mjs` (`--grep focus`): `focus-on-load` (focus
  and scroll 3 s after load) and `focus-reload-then-type` (type Alpha,
  reload with the seed stamp kept, check the focus, click the line,
  Enter, type: the line lands after the clicked one, Alpha after it, no
  field took keys, the note near its top). Base: 0/4. Fixed: 4/4 light
  and 4/4 dark, Chromium and Firefox. Shots
  `m3-focus-load-fixed-{light,dark}-{chromium,firefox}`,
  `m3-focus-reload-typed-{light,dark}-{chromium,firefox}`.
- vitest `codeblock-focus.test.ts` (a filesystem whose `readBytes` of
  `src/App.tsx` waits until released; a file-named fence and an unnamed
  empty one below the fold): the focus and scroll unchanged when the read
  lands; a click, the read landing, then typing lands in the paragraph.
  Base: 2/2 fail in both engines. Fixed: 2/2 in both.

## Rebase on a2fccc8 (live-boundary)

- Conflicts only in docs: `SESSION.md` (their "Live boundary" section
  first, then "Focus") and `m3-acceptance.md` (their three live-boundary
  passes first, then the focus pass). codeblock.ts and filesystem.ts
  merged without conflict; checked by hand: `forwardUpdate`'s focus-only
  selection beside their `outsideShare` guards, the loaded-fence rule
  beside `syncFileAttrs`, the first-text caret and focus in `loadContent`
  beside `leaving`/`hold`.
- `acc3-c-fence-live-*` (Chromium) failed after the rebase: its own
  `typeAt` clicks with no hold, Chromium loses the click, and the case had
  passed only because the caret sat at the note's end beside the target.
  The click is now held 80 ms (`test(…)` commit). `acc3-b-1-comment` fails
  on a2fccc8 itself, both browsers (SESSION.md).
- Gates: typecheck, build clean; my vitest files plus boundary, join,
  peer-files, share-open: Chromium 169 passed, 1 expected fail (code-tabs
  failed once with the rest, 14/14 alone twice), Firefox 165 passed, 1
  expected fail, 5 failed (the known base five); scenarios focus 14/14,
  share-join 2/2, type-both-ways 2/2, suggest 2/2, acc3 42/44 (b-1-comment
  ×2, pre-existing); `pnpm test:run` Chromium 85 files, 1094 passed, 6
  expected fail, 0 failed; node 18/18.

## Gates (round 3)

- `typecheck`, `build`: clean.
- Scenarios `--grep focus` (ours and the acceptance pass's): 14/14,
  Chromium and Firefox.
- The ten files, comment-margin, comments, comments-feature: Chromium
  150 passed, 1 expected fail; Firefox 145 passed, 1 expected fail, 5
  failed (the known base failures).
- `pnpm test:run` (Chromium): 1071 passed, 6 expected fail, 2 failed
  (callout, code-tabs: 31/31 when run alone, the round-1 load flakes);
  node config 18/18.

## Gates (round 2, tip after 87f3195)

- `pnpm typecheck`, `pnpm build`: clean.
- Scenarios `--grep focus`: 6/6, Chromium and Firefox.
- The ten files above plus comment-margin: Chromium 133 passed, 1
  expected fail; Firefox 128 passed, 1 expected fail, 5 failed (the
  same known base failures).
- `pnpm test:run` (Chromium): 81 files passed, 1071 tests passed, 6
  expected fail, 0 failed; node config 18/18.

## Gates (round 1)

- `pnpm typecheck`, `pnpm build`: clean.
- Chromium, codeblock, codeblock-focus, -refresh, -shadow, code-tabs,
  layout, visible, autosave, code-files, toolbar: 90/90.
- Firefox, the same ten files: 85/90; the 5 failures (code-tabs ×2,
  codeblock ×3) fail the same on the base (SESSION.md, known).
- Firefox comment-margin 40/40, rail, nav-layout, list-alignment 9/9.
- `pnpm test:run` (Chromium): 1065 passed, 3 failed; callout and
  code-tabs pass alone (load flakes); comment-margin's panel case was
  the latent behaviour above, fixed in the test: 40/40 alone in both
  engines.
