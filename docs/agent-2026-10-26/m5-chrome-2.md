# Mission 5, stream `chrome-2`

Built by an Opus subagent for the lead on `wip/chrome-2` (from a4b90929).
Budget 8 h. Matrix: `scenarios/accept-chrome-2.scenario.mjs` (9
scenarios, `chrome-2-*`). Shots: `shots/m5-chrome-2-*` (50%, light and
dark, both browsers).

## 1. The stray `s` in the device settings file

**Problem.** Opening the settings file showed `Settings file not read:
… Implicit map keys need to be followed by map values at line 6, column 1:
anchored: true s ^` in the title bar's dropdown.

**Reproduced.** The device file a chrome choice writes (⌘⇧M) is exactly
five lines (`# yaml-language-server…`, blank, `comments:`, `panel`,
`anchored: true`): line 6 column 1 is the file's end, so a lone `s` was
added after the last line. A keystroke reaching the field or a
synthetic key did not do it (tried in the scenario: the settings mode,
Ctrl+Shift+M in the file, keys after Escape: nothing reached the file).
What did produce it: a half-typed key at the file's end.

- With autosave on, a key typed in the settings file before its `:` (a
  line `s`, starting `showResolved`) was written at the 500 ms pause, and
  the settings said "not read" while one typed; leaving the file wrote it
  too.
- A choice from the chrome made meanwhile was laid into the view under
  the half-typed line by line (`refreshCode`): the exploration scenario
  ended with `files:` twice and a lone `s` in the view, saved broken on
  leaving.

**Cause (inferred, the most likely of what reproduces):** a key half
typed in the open settings file, written as you type or on leaving, with
a choice from the chrome taken in around it.

**Fixed (the writer):**
- A settings file is written as you type only while it parses
  (`settings.parses`, filesystem.ts's autosave pause:
  `codeSaveWithheld`). ⌘S and leaving still write it (a person's text is
  never dropped), and a file so saved says so.
- A choice from the chrome while the view's unsaved text does not parse
  waits (the existing retries while typing) and is then refused, saying
  why ("…as edited does not parse (finish the line, or save it and repair
  it)"). Text that parses takes the choice under its edits, which stay
  unsaved, as m3/m4 built (the maintainer's "holds Save as you type off…"
  case).
- Tried first and reverted: setting the choice into the view's own text
  (YAML over the person's text) and saving the view. It broke the
  maintainer's rule that unsaved edits stay unsaved, and G1's random
  typing test cut lines (YAML's `toString` redraws the text).

**Said where a person looks, with the repair:**
- The settings mode: "Repair the settings file (what the parser said)",
  third, after the scope and the file; Enter repairs. The rows are drawn
  again when the file starts or stops parsing (only then: on every change
  a row being pressed was replaced under the press).
- The file's own window: a line over the code ("Not read: … The settings
  keep the values last read.", danger colour, chrome face) with Repair
  (`settings-file.ts`, a CodeMirror panel, made once and patched).
- The save dot and the field's status line, as before.
- Repair with the file open and edited saves the view first, so the
  repair is of the text shown; the broken text goes to `<file>.bak`.

Test surface: `state().settings` (`writing`, busy as `settings` while a
choice is being written; `trouble`). Scenario
`chrome-2-settings-choice-into-edited-file`; vitest `settings.test.ts`
(13). Shots `m5-chrome-2-1-settings-broken-{rows,window}-*`,
`…-1-settings-repaired-*`. Seen: the red line over the code with Repair at
its end; the Repair row third with the parser's words; after Repair the
file without the `s` and no line.

Open: a duplicate key in text that parses (a `files:` typed unsaved, then
"Save as you type" flipped) is still laid in by lines (SESSION.md).

## 2. "Open the settings file" second

The row follows the scope row (`settingsEntries`). Scenario (rows[1]);
`settings.test.ts`. Shot `m5-chrome-2-2-settings-rows-*`.

## 3. The delete question keeps the file's name

Codeblock's `ToolbarCore.askInList` takes a `keep` value: for a delete,
the field keeps the file's path, read-only while asked (a key typed
cannot change which file it names), no "Delete?" placeholder;
Enter/arrows/Escape answer, and Backspace is the "no" (it was the empty
field's). The question still stands in `data-asking`. One change serves
the title bar and every code window's toolbar (the same core). Replace
and Clear keep their one-word field. Scenario
`chrome-2-delete-keeps-the-name` (Cancel, Backspace, Enter);
codeblock `toolbar-core.test.ts` (14), `palette.test.ts`. Shot
`m5-chrome-2-3-delete-after-*` (the m4 shots `m4-text-and-chrome-7-delete-after-*`
are the before).

## 4. The content column's place, and the layout-shift check

**Reproduced** by the table (`chrome-2-layout-shift`, at 1600 wide): the
note moved 110 px opening a note with an outline (the rail is 220 px and
the row was centred as one), folding and unfolding the rail, and in
`?tabs` switching between the two notes; the comments panel moved it 53 px.

**Fix** (styles.ts): `.ezco-mde-content::before`/`::after` balance the
sides, the difference of the rail's width while it shows
(`--ezco-mde-rail-shown`, by `:has`) and the comments panel's
(`--ezco-mde-comments-balance`, set on the row by comment-margin.ts as it
sizes the panel), on the lighter side. They shrink first (`flex-shrink`
100000), so a row without room lays out as before and the panel's room
(`room()`, children only) is unchanged. The body host's flex basis is the
measure: with `auto` its base was its content's one-line width, and the
note narrowed beside a panel that had room (comment-margin.test caught
it). `--ezco-mde-rail-width` (220px) names the rail's panels' width.

**The check:** `scenarios/lib.mjs` `columnOf`, `layoutShifts(t, page,
table, { threshold })` (README "Helpers"). The table in the matrix: a note
without and with an outline, the file tree shown and put away, the rail
folded and unfolded, the demo's note, the comments panel shown and put
away, and `?tabs` tab switches (for `tabs-2` to rerun). Every row: 0 px.
Shots `m5-chrome-2-4-*` (the plain note looks the same before and after;
the numbers are the evidence).

## 5. The list rule's margin on nested code blocks

`li > div > * + *` reached inside a fence's window (`.cm-editor`, a div)
and parted its bar from its code by 0.35em. Now `li > div:not(.cm-editor)`.
`list-alignment.test.ts` (a fence in an item and in a task, gaps equal to
a top-level fence's, margin 0; failed before); scenario
`chrome-2-list-fence-one-card` (6 px before, 0 after). Shots
`m5-chrome-2-5-list-fence-{before,after}-*`.

## 6. Front matter hidden at rest

`frontMatter.summary` gains `hidden`, the new default: a blank line (the
resting line's height, nothing in it) above the title, the block's `---`
glyph in the gutter the subtle sign. ↑ from the first line, a press on
the blank line, Tab and Enter, or the block menu open it; Escape hides it.
The other values (`properties`, `count`, `none`) stay for those who want
them. `front-matter.test.ts` (a new case; the words' cases set
`properties`), `visible.test.ts`; scenario
`chrome-2-front-matter-hidden`. Shots `m5-chrome-2-6-front-matter-{before,after}-*`.

## 7. `cm-editor` in the code host at 100% width

`width: 100%; min-width: 0` (was `max-width: 100%`): a short file's editor
was 680 px in a 1552 px host. Scenario `chrome-2-code-host-full-width`.
Shots `m5-chrome-2-7-code-file-{before,after}-*`.

## 8. Typing replacements on by default, with quotes

`typography.emDash`, `ellipsis`, `doubleQuotes`, `singleQuotes`, each on.
Quotes open after the start, a space, an opening bracket, a dash or an
opening quote, otherwise close; an apostrophe in a word is ’. The dash
fires between words or between spaces, never on `---`, `-->`, `<!--`,
`<--` or a flag (`--verbose`). Never in code (inline, a code span being
typed, fences, the front matter); the field, code windows and the
settings file are not ProseMirror. The platform's substitution of curly
quotes is refused too. `typography.test.ts` (12), scenario
`chrome-2-typing-replacements` (prose, flag/arrow/comment, code span, the
title bar's field, a fence). The m4 scenarios updated to the new defaults
and undo (`tc-typography-undo-sticks`, `accept-tc-typography-*`,
`final-m4-b5-1-typography`). Shot `m5-chrome-2-8-typed-*`.

## 9. `"` over a selection wraps it

`wrap-selection.ts`: “selection” (straight while `doubleQuotes` is off),
the text kept selected, within one textblock. Undone by ⌘Z, the next `"`
replaces the selection as typing does. Shot `m5-chrome-2-9-quote-wrap-*`.

## 10. One mechanism: an undone automatic transaction is not made again by the same next key

`extensions/automatic.ts`. Every automatic transaction is recorded with
the input that fired it: ours by `markAutomatic(tr, rule, input)` (the
replacements, the wraps), every Tiptap input rule by the meta its plugin
already stores (`isInputRules`), so lists, headings, quotes, tasks, bold
and the rest go through it without a line of their own; what other
plugins append to it is part of it. ⌘Z (or `historyUndo`) right after
inverts it (`addToHistory: false`, the history maps past it) and arms the
key; the next input, if the same key at the same place, is inserted plain
by the plugin's `handleTextInput` (priority 10000, ahead of every input
rule plugin). Anything else that changes the note or moves the caret
disarms it. Backspace right after an input rule stays Tiptap's
`undoInputRule`.

Decided: this replaces m4's "kept ranges" (where an undone dash never
fired again at that place): the maintainer's rule now says "if they do
something in between though, the automatic behavior should apply again",
and ⌘Z now gives the note as before the key (history's semantics), the
same key then plain. Skipped for that one key: every rule, not only the
undone one (the maintainer: "the automatic behavior should not be
applied").

TODO (in the file): an armed Enter (a fence's rule) is not typed plain.

Tests: `automatic.test.ts`, table-driven, 13 rules (dash, ellipsis, two
quotes, apostrophe, the three wraps, `- x`, `1. `, `# `, `> `, `**bold**`),
each: fired, ⌘Z, the key plain, something in between, fired again; plus
history's second ⌘Z and `historyUndo`. Scenario
`chrome-2-undo-not-reapplied` with real keys per kind (dash, quote,
apostrophe, quote wrap, a list). Test surface: `state().automatic`
(`last`, `armed`).

## Gates

- Matrix `--grep accept-chrome-2`, both browsers, 2 workers, with
  `--acceptance`: 18/18 light, 18/18 `--dark`.
- `--grep typography` (my matrix's and m4's): 10/10;
  `accept-tc-typography`: 4/4; `accept-text-and-chrome` whole: 46/46.
- `accept-comments-2` (the comments panel's balance): 50/52; the two
  failures alone: `accept-c2-1n-reaction-toggles` (Firefox) passes;
  `cm2-critic-nested-by-keyboard` (Chromium, "the card drawn again under
  the press", m4's known load flake) passed 1 of 2 runs alone.
- `accept-tabs-splits`: 58/58 (its 2 `open` RTL cases failing as recorded).
- vitest Chromium, touched and shared: settings 13/13; typography +
  automatic 26/26; front-matter + visible 44/44; layout, nav-layout,
  rail, comment-margin, list-alignment, code-files, sidebar, file-tree,
  visible 88 + 1 expected fail; codeblock `toolbar-core` 14/14.
- vitest Firefox (`--no-file-parallelism`): typography, automatic,
  front-matter, settings, list-alignment 78/78; visible, palette, layout,
  comment-margin, nav-layout, rail 86 + 1 expected fail.
- `pnpm test:run` once (under `flock /work/wt/vitest.lock`): 1283 passed,
  3 failed (callout, codeblock, live/boundary), the three files 49/49 run
  alone (load).
- typecheck; config and codeblock rebuilt.

## For the lead

- ⌘Z after an automatic change now means "as before the key" (was: "the
  characters typed, kept for good"): the maintainer's newer rule.
- `frontMatter.summary` defaults to `hidden`; `typography.*` default on:
  tests that type quotes or `--` in prose now get curly forms.
- The settings file is not written as you type while it does not parse.

Hours (machine clock): 18:16 to about 19:25, about 1.2 h of the 8 h.

## Fix round (the critique, 21:43-)

1. **A choice into unsaved lines holding its group** (`chrome-2-critic-
   choice-into-same-group`): the open path now computes the view as it
   would be after the merge (`persistence.codeMerged`, `refreshCode`'s
   merge factored out as `takenHunks`, not applied) from what the file
   would be (`Config.textFor`), and refuses, nothing written, when that
   does not parse ("…would not parse; save the file first"); the retries
   while typing apply.
2. **The column between 1100 and 1330 wide** (`chrome-2-critic-layout-
   shift-1200`): the lead's rule, a start-biased place. `::before` reserves
   the rail's room on the start side while the rail is not drawn (only in
   an editor that has a rail: `--ezco-mde-rail-reserve` by
   `:has(> .ezco-mde-rail)`), plus what the comments panel is wider than
   the rail; `::after` is the centring's balance. The balance gives way
   first (`flex-shrink` 1e6), then the reserve (1e3), then the note. The
   table now runs at 1100, 1200, 1400, 1600 and right to left at 1200
   (`chrome-2-layout-shift-{1100,1200,1400,rtl-1200}`, and the 1600 one):
   every rail and file transition 0 px. The comments panel rows are
   measured and logged but not asserted below 1600 (`moves`): the panel
   takes the room beside the note it needs, the centring's below 1600, and
   narrows the note where there is too little (by design, the maintainer's
   "with little room the note narrows"). Decided, for the lead: keeping the
   note still there would mean the panel sizing itself from the room past
   the note's fixed place (comment-margin.ts `decide`), not done.
3. **Replacements in syntax** (`chrome-2-critic-replacements-in-syntax`):
   skipped, from the text before the key as the code span is, inside an
   open `[[…`, math (an odd `$` opening math; a price `$5` is not), a word
   with `scheme://` or `www.`, a link's `](…` destination, and an open HTML
   tag `<a …`. A quote right after a dash the same key made opens
   (`said--"no"` is `said—“no”`). Enter never fires a replacement (a dash
   before Enter put a newline into the paragraph's text). Tests:
   `typography.test.ts` (5 syntax cases, the dash-quote, a price) and the
   typing scenario.
4. **The wrap's quotes carry no marks**: inserted as plain text nodes, so
   `"` over `x \`code\`` is `“x \`code\`”` (test).
5. **The delete question in accessible text**: the field's `aria-label` is
   `Delete "<file>"? Enter to confirm, Escape to cancel` while asked, put
   back after (Replace and Clear say their word). `exitDeleteMode` leaves
   the field read-only while `holdSwitch` holds it, and `releaseSwitch`
   keeps it read-only while a delete is asked. codeblock
   `toolbar-core.test.ts` 14/14.
6. **Enter-fired rules routed**: an armed Enter is Enter's own commands
   without the rules (`splitListItem` for list and task items, then
   `newlineInCode`, `createParagraphNear`, `liftEmptyBlock`,
   `splitBlock`). The rules Tiptap runs on Enter: a fence's
   ```` ```lang ````, `$$`, and any rule ending in `\s` (`# `, `> `, `* `,
   `+ `, `1. `). `automatic.test.ts` gains `#` + Enter.

Recorded (automatic.ts's head, SESSION.md): redo is lost after the
automatic undo (it is outside the history); paste rules and autolink are
not routed; a peer's change between the undo and the key disarms it; the
critic's two-tab lost update (by reading, the base has it).

Gates (fix round): see the reply; `cm2-critic-nested-by-keyboard`
(Chromium) failed once in a run of every `critic` scenario and passed 3/3
alone (m4's known flake).

## Fix round 2 (the acceptance pass, 23:05-)

1. **"Creating <file>…" left open over the code or the new note**
   (`chrome-2-accept-list-fence-typed`, `final-m4-b3-2-footnote`, m4's
   final-pass row). Cause, in codeblock's `ToolbarCore`: a file made from
   the field holds the field twice (the create flow and its switch); the
   inner release saw the outer flow still holding and left the line, and
   the outer release never took it down. Not made worse by this stream's
   delete change (that touched only `readOnly`). Now the last release takes
   the "Creating …" line down once the file exists (or was refused, which
   says so in a line of its own). codeblock `toolbar-core.test.ts` gains the
   case (fails without the fix); both scenarios pass in both browsers.
2. **A choice while the file is broken by hand**
   (`chrome-2-accept-settings-broken-by-hand`): said as "Settings not saved:
   <file> does not parse (<what the parser said>); Repair it from the
   settings or the save dot", not the YAML library's "Document with errors
   cannot be stringified"; the Repair row and the dot's Repair stand.
3. **The save dot's hover** said the parser's excerpt (the file's lines and a
   `^`) after a reload: `trouble()` now gives the message's first line, so
   the dot, the field's status and the settings mode read the same clean
   words. Both asserted in the acceptance scenario.

Rebased onto 642c6c9b (history landed): one conflict, in
`m5-acceptance.md` (both sections kept); `pnpm install` for its `diff`
dependency. Gates: `--grep accept-chrome-2` 52/52 both browsers,
`--grep final-m4-b3` 6/6; vitest settings, palette, typography, automatic
68/68 (Chromium), settings 13/13 (Firefox); codeblock toolbar-core 15/15.
