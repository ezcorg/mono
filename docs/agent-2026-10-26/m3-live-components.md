# M3, stream `live-components`: every component on both sides, file suggestions, the suggestion controls (items 5a, 2)

Built on `wip/live-components` from `8ac73c9`. The brief:
`/work/wt/briefs/m3-live-components.md`.

## How the reproductions ran

Two Chromium contexts on `?iroh` (n0's public relays, the proxy unset for
the browser), driven by Playwright with real input: the host shares
`sharing.md` from the palette's "Share this note…" (Tab to "Who may", ↓
to the right, Enter), the link read from the dialog's field; the peer's
palette "Open share link…", the link put on the peer context's clipboard
with `navigator.clipboard.writeText` and pasted with `Control+V`, Enter.
Scripts: `src/typescript/markdown-editor/tmp/r5a-list.mjs`,
`tmp/r5a-file.mjs` (helpers in `tmp/lc-lib.mjs`).

`?iroh` did not run in this worktree at first: iroh-web's `dist/` had no
worker or wasm (no `wasm-bindgen` on the machine). Built with
`cargo install wasm-bindgen-cli --version 0.2.114 --locked --root tmp/cargo`
and `PATH=…/tmp/cargo/bin:$PATH pnpm --dir src/typescript/iroh-web build`
(35 s once the CLI was there).

## 5a. Every component, both sides

### Reproduced: list items suggested by a peer render flat on the host

Peer with "Can comment and suggest", a click at the end of item 3's text,
Enter, "Fourth item from the peer.", Enter, "Fifth item from the peer.".

- Peer: items 4. and 5. in the list, tinted pending
  (`m3-live-components-5a-list-comment-before-peer-light-chromium.png`).
- Host: "Fourth item from the peer. Fifth item from the peer." as one
  tinted sentence under the list, no numbers, and the bar "Suggested by
  … Accept Reject" under it
  (`m3-live-components-5a-list-comment-before-host-light-chromium.png`).
  In the DOM, one `span.ezco-mde-suggestion-ins` holding the text of both
  items joined by a newline, placed in the `<ol>` between the `<li>`s.
- With "Can edit" the same keys gave the host items 4. and 5. in the
  list (a live edit carried right).

### Reproduced: a file suggested by a peer renders inline on the host

Peer with "Can comment", out of the list (Enter twice), `/code`, Enter,
`ideas/plan.ts` in the field, Enter, ↓, `export const plan = 1`.

- Peer: a window named `ideas/plan.ts`, TS highlighting
  (`m3-live-components-5a-file-comment-before-peer-light-chromium.png`).
  Its Markdown: a fence with *no* info string (the name never reached
  the note: live, `syncFileAttrs` ignores the field), and the console's
  "Failed to save ideas/plan.ts RefusedError: … a comment grant may not
  write ideas/plan.ts" (the block opened the name as a file and saved
  the typing to it).
- Host: `export const plan = 1` as inline tinted text under the list,
  with the bar (`m3-live-components-5a-file-comment-before-host-light-chromium.png`).
- With "Can edit": the host gets an *unnamed* fence, its body empty on
  screen though the note's Markdown holds the code, and its field's
  dropdown ("Create new file", …) opened on the host by itself, as for a
  fence the host had just typed
  (`m3-live-components-5a-file-edit-before-host-light-chromium.png`).

### Causes

- **Flat items.** A suggestion was shown as its text: `suggestionGroups`
  diffed the note with the suggestion's fork and kept
  `textBetween(from, toB, '\n')`, put in one inline widget at the diff's
  end. Two list items became "Fourth… \nFifth…" in a `<span>` that
  ProseMirror placed in the `<ol>` between the `<li>`s, drawn as a
  sentence under the list. Every block suggestion (a heading, a quote, a
  table, a fence) had the same fate, and inline ones lost their marks.
- **The file inline.** The same, plus: live, a fence's field opened the
  name as a file (`filepath: undefined` only at creation; a name picked
  later opened it, read it, and saved typing to it, refused for a
  commenter), and `syncFileAttrs` returned early when live, so the name
  never reached the note: the fence went out unnamed.
- **The host's fence empty, its dropdown open** (edit grant): a fence
  arriving empty from a peer was taken for one typed here
  (`wasCreatedEmpty`), which focuses its field and opens the dropdown.

### The fix

- **Suggestions as structure** (`live/workspace.ts`, `shapeOf`): the
  change is read as ProseMirror has it. Inside one textblock it stays
  inline, its fragment serialized with its marks and inline nodes. Any
  other change is widened to whole blocks of the deepest parent holding
  both its ends (equal blocks at either end trimmed): the note's blocks
  struck (node decorations), the suggested ones drawn after them as
  widgets of those blocks (`DOMSerializer`), so an `<li>` stands in the
  `<ol>` and the list numbers it 4. and 5.; a fence is a card, its file's
  name (or language) over its code. Weighed: putting the suggestion into
  the host's document as marked content (Google Docs' way) would show it
  with the editor's own node views, but the note would then differ from
  the CRDT it mirrors, and every local edit would carry the suggestion
  into the host's own changes; a widget per block keeps the document
  the CRDT's.
- **Live fences keep their name** (codeblock's new `detached`): the block
  is named by its file without holding it; opening a path (the initial
  one, or a name given in the field: create, save as, rename) sets the
  name and language only, reads and writes nothing; the toolbar does no
  overwrite check (a name only). `syncFileAttrs` now runs live, so the
  name reaches the note; lines stay the note's.
- **A peer's empty fence** focuses nothing: the field takes the focus only
  when this editor's caret is in the block.

### The file-suggestion decision: (i), a proposed file

Chosen: (i), the maintainer's lean. A commenter suggests text, and a
fence's code is text: refusing a name under a comment grant (ii) would
make a fenced snippet the one thing a commenter could not propose whole.
What (ii) protects against, the commenter not seeing the host's vault, is
handled where the host decides:

- A suggested fence named by a file no fence of the note names is a
  **proposed file**: on the host, a card with the file's name, "new file",
  the code, and ✓/× beside the name.
- ✓ puts the fence in the note (the suggestion accepted, as any) and
  creates the file in the host's vault with the code (through the version
  log when it keeps the path).
- A name the host's vault has: the card says **"a file of this name
  exists"** (warning colour), ✓'s title says so, and ✓ opens a menu:
  "Keep your ideas/plan.ts" (the fence is accepted and then shows the
  host's file; the file untouched) or "Save theirs as ideas/plan
  (conflict 1a2b3c).ts" (the copy written with the suggested code, the
  fence renamed to it). Never written over. The existence is looked up
  when the card is drawn and again at the press.
- A region (`file#L2-L5`) is a view of a file, not a new one: not a
  proposal.

**Whose text is a file-named fence's content, live?** The note's: the
CRDT is its source of truth (no replica reads the file into it, which
would be an edit by everyone opening the note). **Does a peer's edit
reach the host's file?** Only within two rules (`live/fence-files.ts`,
after the critic's review):

1. The note's writer (the sharer while live) writes a named fence through
   to its file only when the share covers the path (`ShareStorage.covers`,
   new: the metadata's paths, `share-paths.ts`) or the host consented to
   that file (✓ on a proposed file, or on a commenter's suggested file).
   Never a hidden path (`.settings/…`, `.vault/…`), never one out of the
   vault (`../escape.md`), never the note itself, whoever named the fence.
   An edit grant covers the share's documents, not the host's vault: a
   fence a peer names after any other file is shown to the host as a
   proposed file, a row above the fence ("new file: not written yet" or
   "a file of this name exists: not written", ✓ and ×), and nothing is
   written until ✓ (a taken name asks: keep yours, nothing written, or
   theirs as a conflict copy the fence then names).
2. Agreement is this replica's own record: the text it read from the file
   when it first saw the fence (or wrote there since). A fence is written
   over its file only while the file is still that text and the fence
   agreed with it then; otherwise an edited fence's text goes to a
   conflict copy beside it. The file's current content equal to the
   fence's (which a peer who knows it can arrange) is never taken as
   agreement.

A commenter's suggested file under a hidden path is shown as "a hidden
path: never written"; ✓ takes the fence's text into the note and creates
no file. **"Keep your <file>"** (the menu's first, highlighted row) leaves
the host's file as it is and puts nothing of it in the shared note: the
accepted fence keeps the name with an *empty* body ("its contents stay
private"). Open: the host does not see its own file's text in that fence
(it would have to be read for this replica alone, never written back
into the CRDT); the live-boundary stream's rule for fences naming files
outside the share is where that belongs.

**Attack tests** (`components.test.ts`, "Attacks on the sharer’s vault",
both engines; each failed on the previous tip): a contributor's fences
named `.settings/global.yaml`, `.vault/evil.json`, `../escape.md`,
`elsewhere/new.md` write nothing and make no version, only the last is
proposed to the host and nothing to the peer; a contributor who knows a
file's (empty) content cannot overwrite it; a commenter guessing
`private/secret.txt` never receives a byte of it after ✓ and Enter (not in
any note, not in her CRDT); a suggested `.settings/evil.yaml` accepted
creates nothing.

### Marks on inline nodes

The bake-off's one remaining loss, met again by the suite ("a bold
wikilink": Bob typed `**bold [[Bold 1]]**`, Alice and Carol got
`**bold**[[Bold 1]]`): Automerge's marks cover characters and an inline
node is a marker with none. The marker now carries the node's marks in
its attrs (`EMBED_MARKS`, `$marks`, name → the mark's Automerge value),
read back by `fromSpans`. `sync-plugin.test.ts`'s corpus has no lossy
document left (`wikilinks` and `kitchen-sink` read back as written).

### Pressing the controls lost its click

Found by the suite: a press on ✓ beside a split item or a removed one did
nothing. Pointing at the controls outlined the suggestion's text by
toggling a class on the struck text's element, which is ProseMirror's
(a decoration): a DOM change it observes, so it drew the block again,
controls included, between mousedown and mouseup, and no click was
delivered. Insertions (widgets) still get the class; struck text is
outlined from a style sheet of the editor's own (`pointAt`).

## Components, both sides

`src/lib/editor/live/components.test.ts`: each component *typed* (keys,
the slash menu, input rules; a paste where nothing else makes it) by one
person and checked on the others, four times: (1) live by Bob (edit link),
Alice and Carol the same note; (2) the reverse, Alice types, Bob sees;
(3) suggested by Carol (comment link): Alice's note shows its structure
(a selector the drawing must hold), Alice presses ✓, the three notes the
same; (4) suggested again, Alice presses ×, gone from Carol's note, the
three the same. The caret is placed by command; everything put in the
note is keys. 51 tests; Chromium 51/51, Firefox 50/51 (one skipped, OPEN,
below).

"Before" is the tree at `8ac73c9` for suggestions (every block suggestion
was drawn as flat text, every inline one without its marks), and what the
suite or the reproductions found for live edits.

| component | live (peer → host) | live (host → peer) | suggestion: shown / ✓ / × | test |
|---|---|---|---|---|
| bullet list (new) | works | works | fixed (items) / works / works | `a bullet list` |
| ordered list (new) | works | works | fixed / works / works | `an ordered list` |
| task list (new) | works | works | fixed / works / works | `a task list` |
| lettered list (new) | works | works | fixed / works / works | `a lettered list` |
| items added to a list (the report) | works | works | fixed: 4. and 5. in the list / works / works | `items added to a numbered list`, scenario |
| nested item (Tab) | works | works | fixed / works / works | `a nested item, by Tab` |
| item split (Enter) | works | works | fixed (old item struck, two drawn) / fixed (lost click) / works | `an item split` |
| item removed | works | works | fixed (struck item) / fixed (lost click) / works | `an item removed` |
| heading | works | works | fixed (h2) / works / works | `a heading` |
| quote | works | works | fixed / works / works | `a quote` |
| callouts, all 13 kinds (slash menu) | works | works | fixed (drawn as the node view: icon, title, body; ✓/× after the body's last word) / works / works | `a callout: <kind>` ×13 |
| callout fold marker (`[!tip]-`) | works | works | fixed / works / works | `a callout that folds` |
| fold of a heading (view state) | not shared (view state, by design) | — | — | — |
| fence with a language | fixed (acceptance: pasted just before another fence it arrived split; now whole) | fixed | fixed (card) / works / works | `a fence with a language`, `Fences pasted one before the other`, sync-plugin `A fence inserted just before a fence of its kind`, scenarios `accept-fence-split-*` |
| fence named by a file | fixed (name was lost) | fixed | fixed (proposed file) / fixed (file created) / works | `a fence named by a file`, `Files` ×4, scenario |
| two fences as tabs ("+") | works | works | fixed (card) / works / works | `a second fence as a tab` |
| table (slash menu) | works | works | fixed (table) / works / works | `a table` |
| table cell edited | works | works | works (inline) / works / works | `a table cell edited` |
| table row added (Tab) | works | works | fixed (row) / works / works | `a table row added` |
| front matter line | works | works (Chromium); OPEN in Firefox | fixed (acceptance: it was 0 px, ✓ out of reach; now a properties card after the block, ✓ by click or ↑ from the title) / works / works | `a front matter line`, `A suggested property` |
| link | works | works | fixed (a link drawn) / works / works | `a link` |
| wikilink | works | works | fixed / works / works | `a wikilink` |
| bold wikilink (marks on an inline node) | fixed (bold was lost) | fixed | works / works / works | `a bold wikilink` |
| URL on its own line (embed card) | works | works | fixed (its card or player placeholder, as the note draws it; ✓/× no longer alone on the empty line after) / works / works | `a URL on its own line` |
| `/embed` | works | works | shown as the embed form's image node (`![](url)`: a provider's card needs the paragraph in the note) / works / works | `an embed` |
| note embed `![[…]]` (pasted) | works | works | a quiet card naming the target; its contents (a note's section) are read from the vault by the embed's node view once accepted / works / works | `a note embedded` |
| image (pasted) | works | works | fixed (img) / works / works | `an image (pasted Markdown)` |
| bracketed span (pasted) | works | works | fixed (span) / works / works | `a bracketed span` |
| inline math | works | works | fixed (rendered with the note's renderer) / works / works | `inline math` |
| math block | works | works | fixed (rendered) / works / works | `a math block` |
| footnote (slash menu) | works | works | works / works / works | `a footnote` |
| divider | works | works | fixed (hr) / works / works | `a divider` |
| hard break | works | works | fixed (br) / works / works | `a hard break` |
| bold, italic, strike, inline code | works | works | fixed (marks drawn) / works / works | `bold`, `italic`, `strike`, `inline code` |
| highlight | n/a: the editor has no highlight mark | | | |

Recorded from the critic's review, not fixed: a suggested callout is
drawn by the schema's `toDOM`, so its icon is missing and the controls
stand before the title's text; a struck paragraph and a suggested heading
after it stand far apart (the heading's own top margin); words a
suggester types after her suggestion was rejected start a new suggestion,
mid-word if she was mid-word: expected, they are built on the note as it
is without the rejected text. The harness's `share-join` scenario fails
on this branch for the reason the harness recorded (the live-boundary
stream fixes it).

Degrading honestly, where the suggestion's drawing is not the editor's
own view: a fence is a card (no CodeMirror), a formula shows its TeX, an
own-line URL its link (the provider's card needs the paragraph to be in
the note), an image the `<img>` the schema draws. Never text outside a
list.

**OPEN (Firefox):** "a front matter line", step 2: Alice's Enter at the
end of the YAML's last line, where Bob's caret stands (he typed there),
puts the newline after what she types next (`k1: v1k2: v2`). With
`live.presence` off it passes, so it is the peer's caret widget beside
Firefox's caret at a code textblock's end; presence is the live-boundary
stream's. Skipped in Firefox with that reason (`skip` in the suite).

## 2. The suggestion controls

**Before** (`m3-live-components-2-before-{light,dark}-{chromium,firefox}.png`,
the old code put back for the shot, two contexts on `?ws`): a bubble under or after the text, "Suggested
by 9noADLA8 Accept Reject" in the chrome's face on the context menu's
surface: wide (about 300 px), a sentence of chrome in the note, and with
two suggesters on one line two such sentences.

**Built**: two glyph buttons, ✓ (the link popover's Apply glyph,
`CHECK_ICON`) and × (`CLOSE_ICON`), 20×18 px each in one small pill on the
context menu's surface (`--ezco-mde-context-menu-bg`, its border, the
bubble shadow), muted at rest; ✓ turns the accent and × the danger colour
under the pointer or the focus. No literals (styles.ts). The pill's ring
is the suggester's hue (`--ezco-mde-author-<k>`, the same hue as their
caret and tint), so two suggesters' controls side by side are told apart;
who it is, and what a press brings or drops, is in the titles: "Accept
suggestion by Carol", "Reject", "Accept suggestion by Carol, with the
suggestion of Carol’s it was made on", "Reject, with the suggestion of
Carol’s made on it", and with two suggestions over one stretch the text
too ("Accept suggestion by Carol: “From Carol.”"). A press that takes or
drops another stretch of hers quotes it ("Accept suggestion by Carol,
with Carol’s “One.” it was made on"). Pointing at the pill,
or focusing a button, outlines the text it acts on (its own, and what it
brings or drops). Keys as the bar had them: ↓ from the end of the block
the suggestion stands in (or stands after: added items) focuses ✓, ←/→
between ✓ and ×, Enter presses, ↑ or Escape back to the text. A
commenter (who cannot accept) sees no controls; the insertion's title says
"Suggested by Dave · pending".

**Where "beside" is: at the insertion's end, inline.** Argued against the
line's end: two suggestions on one line (two suggesters, or one's two
stretches) would put two pills at one place, each far from its text; at
the insertion's end each pill is where the eye already is (the tinted
text just read), and it moves with its text when the line rewraps. For a
block suggestion the pill stands at the end of the last suggested
block's last line (item 5's text, a fence card's name row, a table's last
cell); for one that only takes blocks out, at the end of the last struck
block's text. Cost: the pill takes ~46 px in the line, so a line can
wrap one word earlier while a suggestion is shown; the bubble took ~300.
Shots: `m3-live-components-2-controls-comment-items-suggested-{light,dark}-{chromium,firefox}.png`
(the pill after "Fifth item from the peer."),
`…-file-suggested-…` (beside a proposed file's name), and the whole pages
`m3-live-components-5a-comment-2-items-suggested-host-*`.

**Tests**: `live.test.ts` (the controls' labels, glyphs, 13px, standing
0–12 px after the insertion's end on its line; ↓ then Enter accepts; ×
rejects), `suggestions.test.ts` (titles with "with the suggestion …",
hover and focus outlines, ↓ → Enter by keys, clicks), `visible.test.ts`
(the pill, ✓ and × each drawn), the components suite (every press is a
real click on ✓ or ×).

## The harness builder's observation: accepting while words still arrive

"When the host accepted while the peer's later words were still arriving,
only the first chunk was accepted and the rest became a new suggestion."
Two causes, both fixed with a test that failed before:

- The controls held the group as it was when drawn; a press after the
  suggester's next change arrived accepted the old tip (the first words),
  and the rest, built on it, became a suggestion of its own. Now ✓ and ×
  look the group up again at the press (`now()` in `controls`): what is
  shown then is what is taken (`suggestions.test.ts`, "A press on controls
  drawn before the suggester’s last words arrived").
- The other way round, a rejection racing her last words: those words,
  made on the rejected change, arrived after it and stood alone as a new
  suggestion showing the rejected text with them. A suggestion made on
  one dropped here is now held dropped too (`sync-plugin.ts`; "A
  suggester’s words arriving after the rejection").

"The peer's caret tag then drawn one line up mid-word": presence (the
live-boundary stream's); the same misplaced caret is in
`m3-live-components-5a-comment-2-items-suggested-host-*` (SESSION.md).

## Scenarios (the demo, two contexts, both browsers)

`scenarios/components.scenario.mjs` (`pnpm scenarios --grep components`),
on the harness's `?ws`/`?join&ws`, a shot of both sides per step under
`tmp/scenarios/<browser>/<scenario>/`:

- `components-list-suggested`: the report's first case. The peer (Can
  comment) clicks the end of item 3, Enter, "Fourth …", Enter, "Fifth …";
  the host's list holds five items, 4 and 5 drawn as suggested items, no
  flat sentence, ✓/× beside item 5; ✓; both notes `4. …\n5. …`.
- `components-file-suggested`: the second case. `/code`, a fresh
  `ideas/plan-<x>.ts` in the field (Enter once the dropdown offers it), ↓,
  the code; the peer's note names the fence; the host shows a card (name,
  "new file", the code), no file yet; ✓; the file in the host's vault, the
  fence in its note, a window named by the file with the code in it.
- `components-file-exists`: the peer names a fence `src/example.ts` (a
  file of the demo's vault it cannot see); the card says "a file of this
  name exists"; ✓ opens the menu; ↓ Enter, "Save theirs as …"; the fence
  names the conflict copy, the copy holds their code, `src/example.ts`
  unchanged, the peer's note the same.
- `components-live-edit` (Can edit): items 4 and 5 and a named fence,
  live: the host's list, the host's window named with the code, no
  dropdown opened on the host, the file written through to the host's
  vault.
- `components-sample`: a heading suggested (drawn as `h2`), ✓; a bold
  phrase suggested (drawn bold), ✓ by the keyboard (↓ from the heading's
  end, Enter); a sentence suggested, ×: gone from both notes.

Result: 10/10 (5 Chromium, 5 Firefox), and the harness's `suggest`
scenario 2/2 with its helpers reading the controls (`suggestionBarsOf`,
`suggestedTextOf` in `lib.mjs`). Two harness fixes, in `lib.mjs`: those
helpers, and `endOf` (where `typeAt` clicks) skips widgets' text (a
peer's name tag at a line's end took the click to the line above).
Seen every run and logged by the scenarios: after the join, and on the
host after a press on the controls, a click at the end of a line does
not place the caret the first time (the scenarios click again,
`caretAtEnd`); not reproduced in a fresh page (SESSION.md).

The earlier stand-alone scripts (`tmp/scn-components.mjs`, `?iroh`, the
shots `m3-live-components-5a-<grant>-<step>-<what>-<side>-<theme>-<engine>.png`)
passed the same two cases in Chromium light/dark (comment, edit) and
Firefox light/dark comment; Firefox edit on `?iroh` once missed the file
write-through (the persistent profile's earlier runs in the way; it
passed on `?ws` in `components-live-edit`).

## Files touched

- `markdown-editor/src/lib/editor/live/workspace.ts` (suggestions' half:
  shapes, controls, proposed files, `pointAt`); `live/index-map.ts`
  (`EMBED_MARKS`); `live/sync-plugin.ts` (file reads counted only when
  read; suggestions on dropped ones dropped); `live/fence-files.ts` (new);
  `live/live.ts` (one line: registers `fenceFilesPlugin`; the
  live-boundary stream's file); `extensions/codeblock.ts` (`detached`
  live, names synced live, focus on a peer's fence); `styles.ts`.
- `codeblock/src/editor.ts`, `panels/toolbar-core.ts`, `panels/toolbar.ts`
  (`detached`).
- Tests: `live/components.test.ts` (new), `suggestions.test.ts`,
  `live.test.ts`, `sync-plugin.test.ts`, `visible.test.ts`,
  `shots.test.ts`, `src/test/live/people.ts` (a note, files and a
  height for the harness).
- `scenarios/components.scenario.mjs` (new), `scenarios/lib.mjs`,
  `scenarios/live.scenario.mjs` (the accept locator).
- README (live mode), CLAUDE.md (gotchas), SESSION.md.

## Gates (at the branch tip, rebased on `83fd50c`)

- markdown-editor `pnpm typecheck`, `pnpm build`: green. codeblock `tsc`
  (its `dist` rebuilt): green; its suite 88 passed (the `e2e` project's 4
  files need `/usr/bin/google-chrome`: a harness reason, as before).
- `pnpm test:run` (Chromium): 1055 passed, 5 expected failures, 135
  skipped, 3 failed under the whole suite's load (`code-tabs`, `status`,
  `suggestions`), all 34 of those files' tests passing run alone.
- Firefox: `components` 50 + 1 skipped (OPEN, above), `suggestions` 12,
  `sync-plugin`, `visible`: 142 passed. `live.test.ts` in Firefox: the 6
  cases that open the palette through the harness's `palette()` fail
  (it presses Ctrl+Shift+P, which Firefox keeps; untouched here); its
  suggestion cases pass.
- Shared surfaces (Chromium): `layout`, `list-alignment`, `codeblock`,
  `comment-margin`, `rail`, `nav-layout`, `visible`: 97 passed.
- `bakeoff` + `sync-plugin`: 127 passed.
- Scenarios: `components` 10/10 (both browsers), the harness's
  `suggest` 2/2.

## Gates after the critic's review (tip below)

- typecheck, build: green.
- Firefox: `components` (55: the 4 attacks included; 1 skipped, the
  presence case), `suggestions`, `sync-plugin`, `visible`: 146 passed.
- Chromium: `components`, `bakeoff`, `sync-plugin` and the shared
  surfaces: 279 passed (one card-drawing race in the suite fixed by a
  wait, then passing).
- Scenarios: `components` 10/10 both browsers (`components-live-edit`
  now checks the proposed file and writes only after the host's ✓);
  `suggest` 2/2.
- `pnpm test:run` (Chromium): 1059 passed, 5 expected failures, 135
  skipped, 3 failed under load (`callout`, `front-matter`,
  `rich-embeds`), all 83 of those files' tests passing run alone.

## The acceptance pass (`5d7ccf8`), and what changed

1. **Fences diverged** (blocker): a fence pasted just before another
   fence arrived split on the other side and the views never converged;
   both CRDTs were right. `patchEditor` replaced the differing slice
   found by `findDiffStart`/`findDiffEnd` of the region read back; with
   a block inserted before one of its kind, same attrs, texts sharing a
   prefix (`const from|Peer`, `const from|Host`), the start fell inside
   the old fence and the open slice split it. The result is now checked
   against the region read back, and when it differs the differing
   top-level blocks are replaced whole. Tests: sync-plugin `A fence
   inserted just before a fence of its kind` (both orders; failed
   before), components `Fences pasted one before the other` (keys and a
   paste; it did not reproduce in the harness before the fix, the guard is
   the unit test), scenarios `accept-fence-split-*` (failed every run,
   now 5/5 in Chromium and Firefox).
2. **A suggested property** was drawn inside the resting front matter
   (0 px) with its ✓ under the title: now a "properties" card after the
   block, the front matter as it would read, the changed lines tinted, ✓/×
   on its head; ↑ from the title's start reaches ✓ (a new ↑ rule beside
   ↓: controls standing between a block and the block of text before it).
   Both engines (`A suggested property`). The components suite now checks
   every ✓ has a box.
3. **Rich content in a suggestion**: math is rendered by the note's
   renderer (KaTeX or the host's); a URL on its own line gets its card
   (`ownLineCard`: the player placeholder, a preview's card); a note
   embed (`![[…]]`) a quiet card naming it. Not done: an embed's contents
   (a note's section, an image read from the vault) are what its node view
   reads asynchronously from the vault and were left to the accepted note;
   the `/embed` form `![](url)` is drawn as the schema's image node (its
   provider card hangs on the paragraph being the note's).
4. **The pill's placement** is one rule now: after the last word of the
   last block with something in it, held to that word (`nowrap`), so it
   never stands alone (an empty paragraph after an own-line URL, an empty
   table row, a line of its own at 1000 px); after a link, wikilink or
   formula rather than inside it (inside an `<a>` a press followed the
   link: found by the suite); beside a divider (wrapped). A suggested
   callout is drawn as the node view draws one, icon included. Recorded,
   not fixed: the gap between a struck paragraph and a suggested heading
   (the heading's margin).
5. **Two insertions on one line that do not touch** are two suggestions
   (two pills), as the m2 rule says: a group goes on only while each edit
   touches the stretch so far. They are linked because her later change
   depends on the earlier in the Automerge graph (every change of one
   actor depends on its predecessor): the later cannot be applied without
   the earlier, so rejecting the earlier must drop the later, and
   accepting the later brings the earlier. The titles say so, quoting the
   other stretch ("Reject, with Carol’s “Two.” made on it"). Decided:
   keep; splitting them in the graph is not possible without the
   suggester re-making the later change.
6. **A fence named after a hidden or `../` path** tells the host:
   "a hidden path: not written" / "not a path in the vault: not written"
   (no ✓; × puts the notice away).
7. **An item added in the middle of a list** (the boundary stream's
   second pass: Enter at the end of item 1 and a word; the host drew the
   word in bold glued to the start of item 2). The suggestion's range was
   found by `findDiffStart`/`findDiffEnd` over the whole documents, from
   either end independently: a new item next to an old one of the same
   kind can be matched against the wrong neighbour, the range falling
   inside item 2's text. It is now found block by block from the top
   (`diffRange`: equal children set aside at both ends, into a container
   only when exactly one child differs on each side and they are the same
   kind, characters compared only inside one textblock), so a new item is
   a block insertion between items 1 and 2. Tests: components `an item
   added in the middle of a list` (Enter, a pause, a word sharing the
   item's last characters; both engines), scenario
   `components-item-in-the-middle` (sharing.md, the peer at the end of
   item 1), and components `Enter inside a commenter’s own suggestion`
   (" More" typed at the end of item 1, Enter inside that suggestion,
   "fresh", with and without a pause; the host must draw a suggested item
   "fresh" before item 2 and nothing of it inside item 2; ✓ on each gives
   the commenter's note). **Not reproduced here before the fix**: the suite, and the
   scenario on the old code, drew the new item right in every variant I
   tried (the word typed straight after Enter, after a pause, a word
   ending as item 1 ends, text added to item 1 first); the mechanism the
   report describes is the one `diffRange` removes. The pass's exact keys
   (or its scenario) would confirm it.

8. **A conflict copy's name** is now one no file has yet (`freeCopyName`:
   the copy named by its id, else " 2", " 3"…). The acceptance scenarios'
   persistent Firefox profile held a copy of the same name from an
   earlier choice, and "Save theirs" (and live mode's conflict copies)
   wrote over it. Test `A conflict copy’s name`; the scenario now opens
   the copy the fence names.

## Open: Firefox and OPFS on a disk profile (the maintainer's note)

Firefox's OPFS issues a great many fsyncs, and this machine's disk is
encrypted (the VM's disk too), so a Firefox profile on disk is slow: the
demo's first open, the title bar's search over OPFS. A known Firefox bug,
reported and benchmarked by the maintainer:
https://bugzilla.mozilla.org/show_bug.cgi?id=2072928 and
https://bugzilla.mozilla.org/show_bug.cgi?id=2072923. Not to be fixed in
the vault or the editor, and not a gate. In this stream's runs no Firefox
assertion failed for it: the scenarios run Firefox from tmpfs profiles
(the harness's default), and the stand-alone `?iroh` scripts' Firefox
misses were an earlier run's state in a persistent profile, not timing.

## Gates after the acceptance pass (tip below)

- typecheck, build: green.
- Chromium: `components`, `live`, `suggestions`, `bakeoff`,
  `sync-plugin` and the shared surfaces: 322 passed.
- Firefox: `components` (62: 1 skipped, the presence case), `suggestions`,
  `sync-plugin`, `visible`: 155 passed.
- Scenarios: `components` 12/12 (both browsers); the acceptance
  scenarios (`--grep accept`, both browsers) 228/230, the two misses the
  scenario opening the first search hit for a conflict copy (a
  persistent profile's earlier copy), fixed (it opens the copy the fence
  names, by its full path) and `accept-file*` 10/10 since; the `suggest`-tagged scenarios (39, the harness's `suggest` among them) 39/39 in Chromium and in Firefox; the copy-name
  collision they exposed is fixed in the editor (`freeCopyName`).
- `pnpm test:run` (Chromium): 1071 passed, 5 expected failures, 135
  skipped, none failed.

## Rebased onto the live-boundary landing (`a2fccc8`)

The stream's 25 commits were applied as one (`ea7b012`; the originals,
the acceptance record `5d7ccf8` among them, on
`backup/live-components-pre-rebase`). Overlaps, and how they were
resolved:

- **`ShareStorage.covers`**, added by both: one, in `live/share.ts`:
  theirs (no share, or a note the share does not hold: true; else the
  share's paths, `inShare`), and under a share never a path that is not
  `writablePath` (a `.`-segment, `.settings/…`, out of the vault:
  `live/share-paths.ts`). Their codeblock guards (`outsideShare`,
  `emptyUncoveredFences`) and the `fence-files.ts` writer use it alike.
- **codeblock.ts, live fences**: theirs (5b: a fence naming a file
  outside the share shows this replica's file from disk, read-only,
  nothing of it in the note; a peer sees it empty, read-only) and mine
  (`detached`: the name without the file, the note's text, typed and
  sent) now split by kind: outside the share *and* held on this replica's
  disk, or arrived empty from the note → theirs; anything else (covered,
  or a name being given here to a file this replica does not hold: a
  peer proposing a file) → detached. A name given live outside the share
  makes the block again as its kind (`namedHere`), the code focused.
  Their `syncFileAttrs` live guard went: detached reads nothing, so a name
  syncs to the note in both kinds. `mayNameFiles` lets a name be given
  live and detached (a name only), so a commenter can suggest a file
  (decision (i)); `peer-files.test.ts`'s commenter case says so now (a
  name in the field, no file in any store). `caretWithin`: theirs and mine
  were the same code; one kept.
- **codeblock (package)**: their `mayNameFiles` beside `detached`; the
  chrome landing's `createFlow` made a file on naming even when detached
  (a host's fence named live wrote the file): it names only now.
- **workspace.ts**: their presence (away, `send(now, again)`, the caret
  in a suggestion at its character, the front matter's caret) beside the
  suggestion drawing. Their caret-at-its-character read the first text
  node of an inline insertion; it now walks every piece a suggestion is
  drawn as (items, paragraphs, an insertion with its controls) and counts
  characters only (a block's marker, Enter, is the next block's start).
  This is what made the routed case pass: `acc2-b-1-*` and `acc3-b-1-*`
  (comment and edit) 8/8 in both browsers; their check after the peer's
  arrows under Can comment also accepts the caret at its character
  (no position of the host's note is the peer's inside a suggestion).
- Suggestions are outlined from the sheet alone: a class on a drawn
  insertion (a widget) is an attribute change ProseMirror observes too,
  and a press on a fence card's ✓ lost its click in Firefox.
- live.ts, status.ts, filesystem.ts, scenarios/lib.mjs: merged without
  conflict (my one line in live.ts, `fenceFilesPlugin`, beside their
  suspend/resume/`mayGoLive`/holder messages). SESSION.md, CLAUDE.md,
  README.md, m3-acceptance.md: both sides kept, the landed sections first.
- `components.test.ts`'s "+" tab case seeds an unnamed fence: a file of
  the host's outside the share is now kept out of the note (their 5b).

## Rebased onto the focus landing (`67dfb2f`)

Conflicts: SESSION.md and m3-acceptance.md only (appended sections; both
kept, the landed ones first). codeblock.ts merged by itself (their
`forwardUpdate` copies CodeMirror's selection only while it holds the
focus; a fence built while a note loads is never "created empty"). What
the whole scenario suite found after it, mine, fixed (`e2747fb`):

- A fence named live after a file outside the share is made again as its
  kind; the selection stayed inside the new block, so every later focus
  of the note went into its field (`acc3-c-fence-live-*`: the host's next
  words typed into the fence's field). The caret is put after the block
  now; a detached one takes the focus into its code (that check read the
  kind before it was set, and never focused).
- The vault's holder took a peer's new fence, named before its code was
  typed, for one withheld (empty) and showed nothing
  (`components-live-edit`). Withheld is a joiner's view only; and a fence
  a joiner took for withheld that then gets text (another peer's new
  file) is made again, detached.
- fence-files proposed the holder's own withheld fence ("a file of this
  name exists: not written" above it): nothing is proposed for it now.

Failing on the base too (the editor's sources put back to `67dfb2f`, run
in this worktree, Chromium): `fence-outside-share`, `menu-label`,
`commands-actions` (the `/` menu did not open within 3 s),
`acc2-c-fence-live-*` and `acc2-h-away-long-*` (the second pass's
versions of acc3's fence and away cases; acc3's pass).

### Gates at the tip (after both rebases)

- typecheck, build: green; codeblock, vault, config `dist` rebuilt.
- Chromium: every `live/` suite (mine and live-boundary's: boundary,
  join, holes, peer-files, presence, share-open, status) and the shared
  surfaces: 369 passed, 1 failed under load (`status.test.ts`, 9/9 run
  alone three times); codeblock unit 59 passed.
- Firefox: components, suggestions, sync-plugin, visible, boundary,
  join, holes, peer-files, presence, share-open, status: 196 passed, 1
  skipped (the presence front-matter case).
- `pnpm test:run` (Chromium): 1158 passed, 6 expected failures, 135
  skipped, 2 failed under load (`callout.test.ts`, `components.test.ts`;
  79/79 run alone).
- The whole scenario suite: Chromium 198/206, Firefox 202/206.
  - Failing on the base too (the editor's sources put back to `67dfb2f`,
    in this worktree): Chromium `fence-outside-share`, `menu-label`,
    `commands-actions`, `acc2-c-fence-live-comment`,
    `acc2-c-fence-live-edit`, `acc2-h-away-long-comment`,
    `acc2-h-away-long-edit`; Firefox `accept-neighbours-edit`.
  - Intermittent, passing on a rerun: Chromium
    `acc2-e2-reload-timing-edit` (1 of 2 alone), Firefox
    `focus-reload-then-type` (1 of 2 alone).
  - **Open, mine**: Firefox `accept-controls-light-1400` and
    `-dark-1400`. At 1400 px the suggested words wrap to a line of their
    own after item 2's text; the scenario's click at the end of item 2's
    own text puts Firefox's caret at offset 81 of 162 (the end of the
    paragraph's first line), and ↓ from there moves within the paragraph,
    as it should. At 1000 px, and in Chromium at both widths, it passes;
    clicking after the suggested words instead made Chromium fail the
    same way. It passed in Firefox at `05cc081`, before the pill moved
    inside the insertion.

## The second acceptance pass (`0500ce6`)

1. **Firefox: End then ↓ never reached ✓** when the suggestion's words
   wrapped onto a line of their own: Firefox's End stopped short of the
   not-editable widget at the paragraph's end and did not move, so ↓ went
   to the next item. The suggestions plugin now takes End on a block's
   last line when that block's end holds a suggestion, and puts the caret
   at the block's end (`suggestions.test.ts` "End, then ↓": failed in
   Firefox before, passes in both engines). The scenario's probes then
   showed two more ways in Chromium: ↓ straight from the item's own last
   words stopped at the paragraph's end (the line below is drawn words,
   nothing editable), and a press on the drawn words put the caret into
   the next item. ↓ from the line holding a block's last own words now
   reaches the controls, and a press on drawn inserted words puts the
   caret at their insertion point (two more tests there; both failed
   before). In Firefox, the suggester's second try after a rejection
   went nowhere: her own struck words and their "Rejected by" notice
   stood at the item's end, and End (and a press on them) stalled the
   same way. The End rule and the press both take that notice too
   (asserted in "Rejecting a suggestion"; failed in Firefox before). The
   probe's row "→ to the end, then ↓" became "↓ from a press on the drawn
   words": that press now lands at the end, from which → leaves the item
   (7c's `own-right-down` keeps → then ↓ from the item's own words).
2. **A suggested own-line URL** (`https://ogp.me/`) showed a bare link on
   the host until ✓. The suggestion's drawing now asks the link preview's
   cache for it, as the note's own own-line card does (the host's fetch,
   once per URL), and draws the card when it comes (the drawn blocks are
   keyed by the previews that came in, so they are drawn again).
3. **A suggested `![[README.md]]`** stays a chip naming it on the host
   until ✓: the embed's contents are what its node view reads from the
   vault, which happens once the embed is in the note. On the peer, the
   embed's own card said "README.md (not written yet)" though the host
   holds it: a joiner holds only the share's files, so a target it does
   not hold now reads "README.md · not in this share" (`embed.ts`, one
   line; a target missing from a vault of one's own is still "not
   written yet").
4. Small ones:
   - The suggested-properties card left ~90 px above the title: the
     title took a heading's top margin after the card; it sits under it
     as under the properties now (`styles.ts`).
   - A refused fence name (hidden, or out of the vault) is told to every
     live replica that is not the writer too, so the peer who typed it
     sees "a hidden path: not written" (`fence-files.ts`; the Attacks
     test checks Bob's rows).
   - Recorded, not changed: the suggester's own pending property is
     drawn untinted on its side (the pending mark is on the YAML's text,
     which is hidden at rest; the resting line is `front-matter-view.ts`'s
     widget, which knows nothing of pending text). The peer's own math
     block shown as source while its caret sits right after it is the
     math node view's editing state (`math.ts`), not the suggestion's.

### Gates after the second pass (on `6cd2814`)

- `pnpm typecheck` 0 errors; `pnpm build` 0.
- Vitest, Chromium (live/, embed, layout, list-alignment, codeblock,
  comment-margin, rail, nav-layout, visible; file-parallel): 25 files,
  381 passed, 1 expected fail, 135 skipped, 1 failed:
  `status.test.ts` "opens its detail on Enter…" (live-boundary's), 3/3
  alone; a timing window under load (SESSION.md).
- Vitest, Firefox (live/, embed, visible; one file at a time): 16 files,
  283 passed, 136 skipped.
- Scenarios, both browsers: `accept2` 63/64, `components` 12/12,
  `accept-controls` 8/8, `b-1-` 8/8. The one failure,
  Firefox `accept2-hostile-escape`, matched its 4-character tag in 28
  unrelated files of Firefox's kept host profile (binary signatures and
  changes, older sessions' version records): a chance match, the tag is
  now 12 characters; `hostile` both browsers then 12/12, and 11/12 on a
  second run where Firefox `accept2-hostile-settings` timed out clicking
  the fence: the kept host's note still held the fences left by
  live-boundary's `accept-hostile-*`, run just before it (an order
  dependence of the kept profile; it passes in the `accept2` run).
- The wrap scenarios (`wrap`, both browsers) 10/10 each after the fixes
  above; `controls-wrap` twice more in Firefox, 2/2 each.
