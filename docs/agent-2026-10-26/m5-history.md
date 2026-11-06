# Stream `history` (mission 5): the document history panel

Budget 8 h. Worktree `/work/wt/history`, branch `wip/history`.

## The item (verbatim)

"[feature] A document timeline/log/history, which renders in a panel
similar to the comments panel, which allows visualizing the history of
changes to the document (and who made them). Selecting an entry should
show what the change was (what was added+removed) rendered similarly to
suggestions in the editor. The panel should also allow: 1. Reverting to
a particular point in document history. 2. (if possible) Undoing
specific leaf changes (distinguished from the above as it allows simply
undoing isolated changes, vs. everything up to the selected point)."

## What existed

- The version log (`@joinezco/storage`'s `VersionLog`, the vault's
  `versions`): every file's versions with parents, signed by the writing
  device when the log has a signer, `history(path)` newest first. The
  editor saves through it when the host gives `versions` (the demo does
  with sharing; the plain demo did not give it at all).
- Live mode's Automerge document (`live/sync-plugin.ts`): a change per
  pause in typing, its author's key and time, the signatures; "who wrote
  what" (`authorsBetween`) tints the note by the change that inserted
  each character.
- The suggestion drawing (`live/workspace.ts`): a change as the structure
  it changes, struck in the note, put in as widgets of the blocks it adds,
  code in a fence by the code block (`code-inner.ts`).
- No history UI at all.

## Decisions

1. **An entry** is a stretch of one person's work: consecutive versions
   (or live changes) by the same author, each less than `history.gap`
   minutes (5, a setting; the host may give its default) after the one
   before. Live, a run also goes on while its writer keeps to the stretch
   of text the run changed (the suggestion grouping's rule), so a
   sentence typed with pauses is one entry and an edit elsewhere another.
   One entry per save or per live change would be one per sentence (live,
   one per word).
2. **Both sources in one list.** Not live: the versions. Live: the
   versions older than the session's first change, then the changes. The
   versions written while live are renders of those changes by whichever
   replica writes the file (under the writer's key, not the typist's):
   left out, or every change would show twice under the wrong name. A
   live session's sidecar is read only while the session runs (not live,
   the note's versions are its history). The latest 400 versions and 1500
   live changes are read.
3. **Selecting shows the entry on a read-only copy of the note**, as it
   was before the entry, in the note's column (the note's view hidden,
   never re-made), what the entry took out struck and what it put in drawn
   with the suggestion classes: inline in a paragraph, whole blocks as
   blocks (an `<li>` struck is the item), code in a fence through the code
   block's own suggestion drawing (`CODE_SUGGESTION` widgets on the copy's
   fences), properties as a card after them; a file shown as code as its
   text, by words. Weighed: drawing over the note itself (works only while
   the entry's text still stands; an old entry's text is gone), swapping
   the note's state for the past one (live mode would send it as an edit).
   The copy is an editor of the note's make (`previewSetup` in index.ts)
   plus `LiveMode`, so a named fence shows the text it holds and reads no
   file. The two texts are compared block by block (a longest common
   subsequence of the children by equality, then blocks of one type alike
   enough paired and compared within), then word by word inside a pair of
   textblocks (`history-diff.ts`): an entry has several stretches, a
   suggestion one.
4. **Restore** makes the note's text the point's text (after the entry)
   as an edit of the note (`openDocuments(editor).edit`, which replaces
   the part that differs, one undo step, then saves): a new version, or
   live a new change by the restoring key. The log only grows; ⌘Z takes a
   restore back. A version whose bytes an earlier version had (a live
   text's hash equal to an earlier one's) is a restore: an entry of its
   own whatever its time, said so ("Restored the text after Ada's change
   of 12:04"). Nothing is written into a version or a change to mark it.
5. **"Undo this change"** is the entry's inverse rebased over the later
   changes: a three-way merge whose base is the text the entry left, ours
   the text now, theirs the text before it (`undoParts`, history.ts). Its
   parts are runs of words the entry changed (jsdiff's `diffWordsWithSpace`).
   A part is undone where its words stand, now, as the entry left them; a
   part a later change replaced, took out or wrote inside is left as it is
   and named: "Undone in part: 1 part changed since left as it is
   (“Tuesday”)". With every part touched: refused, "Not undone: its text
   was changed since", nothing written. An insertion of the entry's next
   to which a later change wrote more is still taken out (the entry's
   words are intact); the later words stay. The note's first version has
   no Undo (undoing it alone would take out every word of it still
   standing); its point can be restored.
6. **The comments panel and the history panel share the side, one at a
   time**: opening the history puts the comments panel away (and gives it
   back when the history closes); ⌘⇧M (or anything showing the comments
   panel) closes the history first. Weighed: tabs in one "social" panel
   (m4-comments.md costs that at days, and comments-3 is restyling the
   comments panel right now), both at once (no room for two columns and
   the note at 1400). The history's styles are its own rules
   (`.ezco-mde-history-*`), copying the comment bubble's values, so the
   comments' restyle does not move it; on a rebase onto comments-3 the
   history may want the restyled bubble's values (border, shadow, the
   quiet state) copied again.
7. **A share is respected by construction**: a joiner's versions are the
   share's log (only what the share covers), its live changes the note's
   session. A reader or a commenter sees the history and an entry drawn;
   the acts are not there ("Read only: this link may not change the
   note"). A commenter's restore could become a suggestion (live, its edit
   is held as one): not built (TODO in the note's list below).
8. **Keys**: `keys.history`, ⌥⌘Y (Ctrl+Alt+Y): ⌘Y is a Mac browser's own
   History, ⌥⌘H macOS's "hide others"; the palette's *Toggle history
   panel*. ↑/↓/Home/End, Enter shows, Enter again (or Tab) to the acts,
   ←/→ between them, Escape puts the entry away, Escape again (or the key)
   closes the panel with the focus back in the note. A reader's note is
   not focusable: the key is taken from the document while the selection
   is in the note (as the comment key is).
9. **The plain demo** gives the history its log to read
   (`history: { versions }`) rather than routing its saves through the log
   (which would change every plain-demo scenario's save path): the panel
   records each load and save as a version itself (`recordSaves`).
10. **Dependency**: `diff` (jsdiff 8, ships its types): Myers' diff on
    arrays (the blocks, the words) and words with spaces. Weighed: the LCS
    `codeDiff` in workspace.ts (a |a|·|b| table, capped at 250,000 cells:
    a note of a few hundred words), writing Myers here (jsdiff is the
    standard and already in the store twice, at 5.2 and 8.0).

## The panel

Quiet bubbles in the chrome's type, newest first, in a column right of
the note sized by the comments panel's rule (360 px, down to 240, 188 in
a narrow window; the note narrows to 400, then 260): each the writer's
disc in their tint and name ("You" for this device), the time (today's
with seconds), what it did ("Added 12 words, took out 3", "Created the
note", "Restored the text after…") and the words themselves, quoted in
the note's face. The entry moved to takes the accent's hairline, the one
shown a full accent border, and its acts under it. What the panel last did
stands over the list. Rows are kept by the entry's first member and
patched (a run grows at its end); a row is never taken out while its
writer types on (asserted in `history-5b-live-undo-one` with
`watchChrome`).

## Scenarios (`scenarios/accept-history.scenario.mjs`)

Every one passed in both engines, 2 workers (22/22, then 22/22 again
after the last changes):

- `history-0-plain-demo`: the demo as it opens (test.md, not shared): its
  saves listed (the panel records them), an older one shown and
  restored. Its first save is a save of its own: the demo's first save of
  test.md writes the named fences' files into their bodies (5,600 words;
  SESSION.md).
- `history-1-versions-shown`: two saves, the key, newest first, the
  focus on it, the panel beside the note; ↓ Enter: the copy in place of the
  note with the first save's words drawn as put in, the later not; its
  acts; Escape: the note back, the panel still on the entry; Escape: the
  panel closed, the note focused.
- `history-2-restore`: an older entry restored: the note reads so, every
  earlier entry still listed, the newest the restore ("Restored the text
  after…" in the row and over the list), the file's newest version the
  restored text.
- `history-3-undo-one`: a sentence at the end, then words in the first
  paragraph; the first change undone: its words gone, the later kept.
- `history-4-undo-touched`: (a) a sentence whose last word a later
  change rewrote: Undo refused with a word under the entry, nothing
  written; (b) one save of two parts (a word at the top, one at the
  end), the second rewritten since: the first undone, the second named.
- `history-5-live-two-people`: shared to edit, the host types, then the
  peer; both panels name both writers ("You" for oneself), live changes;
  the peer's entry drawn on the host's side; the peer restores the point
  before its words; both notes read so; the host lists the restore under
  the peer's name.
- `history-5b-live-undo-one`: the host's panel open while the peer types
  on (no row taken out: nothing flashes); the host undoes the peer's
  first sentence alone, between two of its own: both notes lose it, keep
  the host's words and the peer's later words (a change of their own).
- `history-6-reader-may-not-restore`: shared to read: the reader opens
  the history by the key (its note is not focusable), sees it from the
  share on (one version at most: the host's typing before the share is in
  the host's own panel, not the reader's), an entry drawn, no acts,
  "Read only…" said; Enter writes nothing, the host's note unchanged.
- `history-7-one-panel-at-a-time`: the comments panel out, the history
  opened: the comments go; Escape twice: the history closed, the comments
  back; the history again, ⌘⇧M: the history closed, the comments shown.
- `history-8-shots-1400`, `-1000`: the panel beside the note inside the
  window, the note keeping a column; the shots below.

## Tests

- `extensions/history.test.ts` (Chromium 16/16, Firefox 16/16): `undoParts`
  (whole, with later changes elsewhere, a part touched, all touched, an
  insertion with later words after it), `diffDocs` (two stretches inline,
  a paragraph added as a block), the panel over a clocked vault (grouping
  by the gap, the key and the arrows and Escape, the copy's drawing,
  restore as a new version and its "restores", undo under a later
  change), a file shown as code (drawn as text, restored), a list item
  struck as a block, properties drawn as a card.
- `visible.test.ts`: the panel's parts and the entry shown are seen.

## Shots (docs/agent-2026-10-26/shots/)

`m5-history-timeline-{panel,entry}-{1400,1000}-{light,dark}-{chromium,firefox}.png`:
the panel beside the note with three entries (the first save's quote,
the second's, "Created the note"), and an entry shown: the line over the
copy ("Your change of 07:58:31 PM, on the note as it was before · Esc
returns to the note"), the sentence the entry put in tinted with the
dashed underline, the acts under the entry. At 1000 the note narrows to
its column and the panel keeps 204 px; in dark the bubbles are the
menus' charcoal and the inserted words amber on dark. Looked at in both
engines: same layout; Firefox's discs take another hue (another key).

`m5-history-live-peer-entry-light-*`: the host's side, the peer's entry
(its key's start as its name, its disc) shown, its sentence tinted after
the host's. `m5-history-reader-refused-light-*`: the reader's panel, the
entry drawn (the whole note as created), "Read only: this link may not
change the note" where the acts would be. `m5-history-undo-refused-*` and
`m5-history-undo-partial-*`: the refusal under the entry; the partial
undo's words over the list, the newest entry the undo.

## Open

- A commenter's restore or undo as a suggestion (live, their edit would be
  held as one): not offered; the acts are for contributors.
- History of a live note while it is not live: the sidecar's changes are
  not read without a session (the versions are, as renders by the writer).
- A joiner sees the history from the share on (the share's log starts at
  the share's version; the sharer's earlier versions are not in it).
- The entry drawn is the note before it; there is no "after" view or
  stepping from one region to the next (↓ in the copy). TODO if asked.
- Rows do not quiet as the comments' panel cards do out of view (there is
  no "in view" for an entry).

## Gates

- `pnpm typecheck`: clean.
- vitest Chromium: history, visible, versions, settings, keys, shortcuts,
  palette, layout, list-alignment, comment-margin, rail, nav-layout: 139
  passed, 1 expected fail; codeblock, sync-plugin, suggestions, live,
  edits, rendering: 146 passed, 1 failed (codeblock's "writes a fence
  typed with ``` and no language", SESSION.md's known flake: 19/19 alone).
- vitest Firefox: history, visible, comment-margin, layout, settings: 89
  passed, 1 expected fail.
- Scenarios: `--grep accept-history`, both engines, 2 workers: 22/22
  (three runs after the last changes). `--grep accept-text-and-chrome`
  (the flash scenarios, the chrome panels): 46/46. `--grep
  accept-comments-2` (the comments panel's toggle, which the history
  wraps): 49/52, the three passing alone but `cm2-critic-nested-by-keyboard`
  (Chromium), which fails now and then with the history's save recording
  off too (SESSION.md).
- `pnpm test:run` (Chromium, under the lock): 1277 passed, 8 failed, 6
  expected fail; each failing file passes alone (editor, embed-keys,
  emoji-picker, wrap-selection, link-preview, components, status,
  suggestions: load flakes).

## Hours

19:21Z to 20:17Z by the clock: about 1 h of the 8 h budget.

## Fix round (after the critique at 36082097)

20:42Z to 21:35Z by the clock, about 0.9 h.

1. **A restore or an undo never writes another file** (blocker,
   `history-critic-restore-keeps-named-files`: restoring "Created the
   note" emptied src/App.tsx). The history's texts leave named fences'
   bodies out (`withoutFileBodies`: their files' history, not the note's),
   and a write puts back the note's own fence nodes of that file and lines
   (`noteWithFiles`, the very nodes: as text a body lost its file's last
   newline, the fence was replaced and wrote its file again), else the
   file's text. Restores are told by the hash of that text. Tested: a
   restore and an undo leave main.ts byte for byte (history.test.ts), and
   the critic's scenario passes. This also settles the "Added 5613 words"
   first save (item 5): it is now the sentence typed.
2. **Undo keeps the note's structure** (blocker,
   `history-critic-partial-undo-keeps-fences-closed`). Parts are undone all
   or nothing per block, markdown-it's blocks of the text after the entry
   and of the text before it (a fence whole, a list item, a table, a
   paragraph with its inline syntax; the blocks tile the text, so the
   blank lines after a block are its), and a later change right against a
   part touches it (closed ranges: a word rewritten inside the entry's
   asterisks left `quite**`). Unit cases: a fence, a link, emphasis (three),
   a table, a list conversion (two), two paragraphs one touched. Trade-off:
   an undo refuses more often (words typed right after the entry's
   count as touching it); scenario 5b now types the peer's later words
   elsewhere.
3. **The live history reads the change log once**: `docAt(heads)` with
   the heads carried along the log, the page given back every 25 changes,
   600 changes at most (was `docWith` decoding the log per change).
4. **The lockfile's change is `diff` alone.**
5. See 1.
6. `history-6b-commenter-may-not-restore` (no acts, "Commenting only…",
   nothing written). Showing an entry with a `ts` fence and a named
   `main.ts` fence makes no worker and changes codeblock's
   `languageServers()` not at all (history.test.ts).

Rebased onto agent/editor-2026-10-26 at c91c2e7b (clean; codeblock's
dist rebuilt). Gates after: typecheck clean; history.test.ts 25/25 and
visible.test.ts in Chromium, both 36/36 in Firefox; `--grep
accept-history` both engines, 2 workers: 28/28 (the two critic cases
included).

## Post-acceptance round (after the acceptance pass at 8f55ac50)

22:14Z to 23:00Z by the clock, about 0.8 h.

1. **Undo is by words again, with the structure checked**
   (`history-accept-d-live-undo-touched`). A run the entry added is taken
   out a word at a time: a word a later change rewrote or wrote right
   against is left (a space goes with the word after it, punctuation with
   the word before it), the rest of the sentence undone ("Undone in part.
   Left as it is: “late”, changed since by G-9UBZe5": who, from the first
   later entry that took the word out). A part holding Markdown's syntax
   (backticks, brackets, emphasis, a list's marker, a line break) is
   undone with every syntax part of its block or not at all, as before
   (the critic's fence, link and emphasis cases stay green). Then a check:
   each block that an undo of words alone touched is read again by the
   editor's parser (`markdownShape`: its nodes, their attributes, each
   marked run's place and length in words) and must keep its shape, else
   that block is left and said so. A replacement stays whole (its words
   have no place of their own to go back to).
2. **The change shown is followed while the copy lays out**: the copy is
   scrolled to its first change again on every change of its size (its
   named fences filling in), until the reader scrolls, presses or types,
   or the entry is put away (`followChange`).
3. **Punctuation is its own token** (`WORD_TOKENS`, `wordDiff`, Myers on
   tokens with `maxEditLength`): " for spring" taken out before a full stop
   is drawn as a deletion alone. Word counts count words, not marks.
4. The plain demo's reload listed as a restore is the demo's re-seed (a
   real write of test.md), not the history's recording: SESSION.md, with
   the reader's palette.

Rebased onto agent/editor-2026-10-26 at a1b62318 (conflicts in the README's
test surface and m5-acceptance.md, both sides kept). Gates after:
typecheck clean; history.test.ts 27/27 and visible.test.ts 11/11 Chromium,
38/38 Firefox (visible's comment case failed once beside
comment-margin, 11/11 alone); `--grep accept-history` both engines, 2
workers, through browser-slot: 45/46, the one failure
`history-accept-a-plain-bursts` in Firefox before the history is opened
(the typed sentence lands a line up in test.md since comments-3:
SESSION.md); its Chromium run passes.
