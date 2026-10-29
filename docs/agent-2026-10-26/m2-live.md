# M2, stream `live`: shares and live editing (items 6a–6j)

Built on `wip/live` from `11974bb`. The brief: `/work/wt/briefs/live.md`.
Order of work: 6b, 6e, 6j, 6a, 6f, 6d, 6c, 6g, 6h, 6i. Each item: the
problem, what was reproduced and how, the approach and the alternatives,
how it was verified.

## 6b. A peer's name tag took the selection

**Reproduced** (the harness' people, `live/presence.test.ts`, real clicks
at coordinates through `userEvent.click(container, { position })`; and the
`?peer` demo on :5177 with Playwright, `tmp/r6b2.mjs`):

- Chromium: a click on the bar of a caret standing at a paragraph's end
  left the native selection's anchor *inside* the widget's span (its
  ProseMirror position was right, 35, but the DOM caret was in the
  tag). The tag's name was in `getSelection().toString()` of a selection
  across it (it was `user-select: auto`).
- Firefox (the harness): a click past the line's end beside such a caret
  put the anchor in the `SPAN`, and ProseMirror's selection jumped to the
  next paragraph's end (54 for 35).
- A click on the middle of the tag itself went through in both (the
  widget was already `pointer-events: none`, which the tag inherits, and
  ProseMirror already marks a widget `contenteditable="false"`): the
  report's exact case did not reproduce in this tree; the line-end case
  did.

**Fix** (`live/workspace.ts`, `styles.ts`): the widget is an empty
*inline* box (`display: inline`, no width), `contenteditable="false"`,
`user-select: none`, `pointer-events: none`; the bar
(`.ezco-mde-presence-bar`, new) and the tag are absolutely positioned
from it, out of the flow, both `pointer-events: none` and
`user-select: none`. Nothing of it is a box a click hits or a caret can
stand in, so the engine places the caret in the text under it. `side: 1`
kept: this editor's own caret at the same position stands before the
widget, in the text. Only `user-select: none` on the old inline-block was
tried first: Firefox was then right, but Chromium sent a click on the bar
to the paragraph's *start* (19 for 35).

**Tests** (`live/presence.test.ts`, Chromium and Firefox): a click on the
tag's middle and on the bar: the selection a collapsed text selection, its
anchor and focus outside the widget, the focus on the editable, typing
lands in the note (and reaches Bob) with the tag unchanged; a click past
the line's end, on the bar, and just after it, at a paragraph's end: the
caret at the paragraph's end, in a text node; a selection over the
paragraph does not hold the name. `live.test.ts` and `visible.test.ts`
measure the bar now (`.ezco-mde-presence-bar`).

**Firefox, the demo** (the lead's persistent-profile driver, with a
profile of this worktree's own, `tmp/ff-demo.mjs`, as `/work/ff-profile`
was held by another stream's Firefox; `tmp/ff6b.mjs`): the peer's caret
mid-line and at a paragraph's end, a click on the bar, just after it and
on the tag: every time the anchor in a text node outside the widget, the
focus on the editable.

**Shots** `shots/m2-live-6b-caret-{light,dark}-{1400,1000}.png` (the
`?peer` demo, the peer's caret mid-line in the left pane): the bar and the
tag look as before (the tag above the line in the writer's hue).

**Seen on the way** (→ 6c): with Alice's own typing unflushed, Bob's caret
was drawn two characters early in her note ("Second p|aragraph" for
"Second par|agraph" after she typed "XY" at the paragraph's start): the
receiver maps a CRDT index through an editor document that holds text the
CRDT has not got yet.

## 6e. "Edit live" and "Stop editing live": one, by state

**Reproduced**: the palette (⇧⌘P, `live`, real keys in the harness;
`>live` in the `?peer` demo) listed both entries whatever the state; shot
`m2-live-6e-palette-before-*` (live, yet "Edit live" first and selected).

**Fix**: a palette command may say when it is offered: `SlashCommand.when?:
(editor) => boolean` (`slash-commands.ts`; the slash menu honours it too).
The toolbar's `matchCommands` (`toolbar.ts`) already ran at every query,
so filtering there makes the list the editor's state each time the palette
opens; nothing is cached. "Edit live" is offered while `!liveOf(editor).live`,
"Stop editing live" while live (`live/commands.ts`). A function-valued
title was weighed and dropped: two commands with fixed names stay
searchable by either name, and a list filtered by state needs no other
change in the palette.

**Test** (`live.test.ts`, "The palette's live commands"): ⇧⌘P, `live`: only
"Edit live"; Enter on it (the harness' `palette`, real keys): live; open
again: only "Stop editing live"; Enter: not live; again: only "Edit live".
Failed before the fix (`['Edit live', 'Stop editing live']`).

**Shots** `m2-live-6e-palette-{before,after}-{light,dark}-{1400,1000}.png`:
before, both entries while live; after, "Stop editing live" and "Show who
wrote what" only.

## 6j. Comments on in the demo

**Reproduced**: `http://127.0.0.1:5177/` showed no comments column, no
annotation marks (`.ezco-mde-annotations` absent), unless `?comments`.

**Fix**: the demo turns the comments work on unless its URL says
`?nocomments` (`demoComments(search)` in `src/demo/sharing.ts`, beside the
demo's other URL flags; `App.tsx` calls `enableComments()` by it, so the
peer pane has them too). The library's switch (`commentsEnabled()`, off)
is untouched. `shot.mjs` no longer waits 15 s and complains on a note with
no comments (the `?peer` sharing note): the note's wait and the comments'
are apart, the latter short and quiet. CLAUDE.md, the README, `docs/remaining.md`
and `comments-feature.ts` say `?nocomments` now.

**Test**: `src/demo/sharing.test.ts` asserts the flag (on for `''` and
`?peer`, off for `?nocomments` and `?peer&nocomments`). The page itself
was checked with `shot.mjs --eval` (the annotation column present at `/`,
absent at `/?nocomments`).

**Shots** `m2-live-6j-demo-{before,after}-*` (before is `?nocomments`, what
the default was): after, the comments panel at 1400 beside `test.md`, its
two comments; at 1000 the bubble marks in the annotation column.

## 6a. Opening a share under a comment or read grant wrote files

**Reproduced**: in the `?peer` demo (`tmp/r6a.mjs`: the left pane on
`test.md`, `demo.share('comment')`, `demo.join(link)` in the peer), the
console said `Failed to open file RefusedError: Refused: example.ts: a
comment grant may not write example.ts` and the same for `src/App.tsx`
(the `handleOpen` creation, codeblock `editor.ts`). In the harness
(`live/share-open.test.ts`), the same refusal for a comment and for a read
link, and for a commenter going live.

**Every write-on-open path, and what it does now**:

| Path | Before | Now, under `read`/`comment` |
|---|---|---|
| codeblock `handleOpen`: a missing file is created (`versions.put(path, null, '')`) | refused, logged | `create: false` (new `CodeblockConfig.create`, default true): shown empty, nothing written |
| a fence named by a file, typed into | each save refused, logged | the fence is read-only unless live (live, it is the note's text a commenter suggests to) |
| stand-ins (`shadowPath`, `standIns` on) and their clean-up on load (`removeStaleStandIns`) | written into the share's store (not its log) | neither |
| front matter `assignId`/`ensure` on load | an `id:` inserted into a note the holder cannot save (the view no longer the file) | the note is taken as it came |
| live mode's `ensureId` at "Edit live" | the same | skipped; the note's id or `path:` |
| the note's autosave | already gated silently (`canSave`, `unsavable() === 'role'`) | unchanged |
| the settings (`Config.open`, `writeSchema`) | write into the editor's own vault fs given at creation, never the share's store | unchanged (the holder's own) |
| the live sidecar (`.vault/live/<id>/`, share store) | the holder's own store, not the log | unchanged (allowed) |

The gate is one function, `ShareStorage.mayWrite()` (`live/share.ts`):
false while the editor's open files are a share's (the share open, or the
last one, as live mode's `unsavable` already reckoned) held under a grant
below `contribute`. The code block and the front matter read it through
`editor.storage.share` (no import of the share's module into them).

A missing file shows as an empty block, as the brief asks and as a
contributor's own block shows it (the file is the source of truth): the
holder's view of that fence's body is empty, though the note's file keeps
the body; nothing of it is saved. Weighed: keeping the note's body in the
block for a reader (the block would then differ from the file it names,
and the CodeMirror and the note would disagree about the same text, which
the node view's sync would push back as an edit). Not done.

**Tests** (`live/share-open.test.ts`, Chromium and Firefox, a console
spy on `error`/`warn` and an `unhandledrejection` listener): a commenter
and a reader open a share whose note has a ```` ```src/App.tsx ```` fence
for a file not in the share: nothing logged, no version of anything but
the note on either replica, no file in either store, the block shown
empty and not editable, the shared note's file unchanged; a commenter
whose editor assigns ids (and had a note of its own open, so its front
matter looks after every note it loads) opens a note with no `id:`: her
view is the note as shared (failed with the gate taken out); a commenter
goes live: nothing logged; a contributor's link: the file is created in
the share's store, nothing logged. The harness' `person` takes extra
editor options now. Demo after the fix (`tmp/r6a.mjs`): comment and read,
no errors and no version of `src/App.tsx`/`example.ts`; edit, created as
before.

**Seen on the way**: a contributor's created file stays in the share's
store (a share replicates the paths its metadata names: SESSION.md
already says so).

## 6f. Live by default, as a setting

This answers the first mission's open question (a5's "should sharing go
live by itself"): yes, by a reader's setting, on by default.

**Reproduced**: in the `?peer` demo and the harness, a link made by
*Share this note…* and opened by *Open share link…* left both editors
not live (status "waiting for a peer" / "synced with 1 peer", no `live ·`)
until *Edit live* in each.

**Fix**: `live.auto` (on) in the `live` group of `EditorSettingsSchema`,
read with `get` (the editor's default, not a host's option). The two
dialogs (`live/share-dialog.ts`) start live mode after the link is made
or opened, whatever the grant (a reader's live note is read-only, which
the brief accepts). Decided: the dialogs, not `share.make`/`share.open`:
those are a host's calls (the demo's driver, a notes page opening a link
from its fragment), which can call `liveOf(editor).start()` themselves;
putting it there would have made every API caller live and changed what
`make` means. Weighed and noted: a joiner whose sharer has `live.auto`
off waits read-only for a live peer ("waiting for a peer") until the
sharer goes live; with the default on for both this does not arise.
Documented in `docs/settings.md` (a new "Live editing" list of the
group), the README, and the demo's `sharing.md` (step 3 is now "Edit
together: both are live already").

**Tests** (`live.test.ts`, "Live by default"): by keys, Alice's dialog
(⇧⌘P, `Share this`, Tab ↓↓ Enter) and Bob's (`Open share`, the link,
Enter): both live, and Bob's edit reaches Alice; with `live.auto` set off
in each one's settings (each in their own vault), neither is live.
`src/demo/sharing.test.ts` no longer presses *Edit live* (the palette no
longer offers it once live, 6e) and expects `waiting for a peer · live`.

## 6d. A change at a threshold as well as on a pause

**Reproduced** (`live.test.ts`, "Live mode's flush rule", run against the
old rule): Alice types prose with real keys at 100 ms a key for 10 s
without a pause; Bob saw nothing until she stopped (worst lag 10.3 s, one
change after the pause); a 6 s run with no space: 5.9 s.

**The rule** (`LiveSession.update`, `sync-plugin.ts`), whichever comes first:

1. the pause (`pause`, 750 ms), a selection moved without an edit, or the
   focus leaving (as before);
2. a word or line ended: the edit just made ends with whitespace or a
   break between blocks (read from the edit's diff, not the caret, so a
   command's edit counts the same) and the last change is at least
   `boundaryGap` (300 ms) old. A sentence's `.`/`!`/`?` is followed by its
   space, so it needs no rule of its own (the lead's sentence rule folds
   into the word rule);
3. `maxWait` (2 s) since the first edit not yet a change (a timer set at
   that edit, so it fires while typing goes on);
4. `maxOps` (64) edits waiting, or one edit that changes 64 characters or
   more (a paste): at once. A paste is one transaction and one op, so an
   op count alone would never catch it; the size does.

**What it costs, measured** (the same test, the numbers kept in the test's
result; Chromium, the harness, two people on a memory network):

| Typing | Changes | Per minute of typing | Worst lag at Bob | Bytes a change |
|---|---|---|---|---|
| prose, 100 ms a key (≈120 wpm), 10.4 s | 20–21 (21 words) | 115–121 | 0.6–0.7 s | 254 (+ 64 signature) |
| prose, 200 ms a key (≈60 wpm), 20.8 s | 21 | 61 | 1.2 s | 254 |
| no spaces, 100 ms a key, 6 s | 2 | 20 | 2.0 s | — |
| old rule, prose at 100 ms | 0 while typing (1 after) | — | 10.3 s | — |

So about one change a word: at ordinary typing speed 60 a minute, each an
Ed25519 signature (well under a millisecond in WebCrypto), ~320 bytes on
the wire to each peer, and two small files in the sidecar
(`<hash>.change`, `<hash>.sig`). Acceptable: an hour of non-stop typing is
~3600 changes, ~1.1 MB of history and 7200 sidecar files; the sidecar's
file-per-change layout is what grows fastest, and packing it (one file
per session, appended) is the cheaper fix if it matters (SESSION.md).
Weighed: a larger `boundaryGap` (1 s: about a change every two words)
halves the cost, and lags a word more; kept at the lead's 300 ms since
"the others see whole words" is the point of the boundary rule.

**Options**: `live: { pause, maxWait, maxOps }` for the host
(`LiveHostOptions`), `boundaryGap` on the session only. The pause is not
a reader's setting: decided no. It trades signatures and sidecar files
against how soon others see the text, which is the host's (its storage,
its network); a reader does not see the pause itself (the boundary and
`maxWait` rules bound what the others wait for).

**Tests**: `live.test.ts` "flushes while typing without a pause" (several
changes, at most one a word, worst lag under 2.6 s, converged, every
character Alice's) and "flushes a run with no word boundary within
maxWait" (2–5 changes, lag ≤ 2.6 s); `sync-plugin.test.ts` "The flush
rule" (a space ends a word: a change at once; letters wait; `maxWait`;
an 80-character paste at once). "write what the editor writes" now
expects at least one change per edit of the round, at most two.

## 6c. The peer's caret glued to the next line while typing

**Reproduced** (the tree at `11974bb`, put back in place for the run):
the `?peer` demo in Chromium and in Firefox (`tmp/r6c.mjs`,
`tmp/ff6c.mjs`): the left pane's caret at the end of `sharing.md`'s first
list item (147), drawn at 147 in the peer before typing; from the first
key on, drawn at 151 (the next item's start, 37 px lower, 343 px left)
until the text flushed. The harness (`live/presence.test.ts`, "A peer's
caret while they type", real keys every 80 ms, Bob's drawn bar measured
against the end of Alice's paragraph as Bob has it after every key): at
the default pause, a paragraph and a list item, glued to the next block
(dy 50 and 37 px) for every sample until the pause; at a 50 ms pause
(a change a key), glued for a moment now and then (pos 48 for an end
of 46) and one character behind after most changes.

**The causes** (three; instrumented in the demo by wrapping the peer's
`positionOf` and `onEphemeral`):

1. *The sender's cursor named the next block.* Presence's plugin view
   asks for the caret in the same view update as the edit, before the
   session's plugin view has taken it: `ops` was still empty, so
   `cursorAt`'s guard passed, and the caret's index was computed in a
   note holding one character more than the CRDT. Index − 1 was then the
   CRDT's *next* element, the next block's marker (`173@…` for the `.` at
   `172@…`), and the receiver drew the caret after it, at the next
   block's start, where it stayed until the text was a change (a caret
   is sent again then). This is the report.
2. *The receiver resolved cursors against the wrong document.* Presence
   decorations are computed in a plugin's `apply` for the state being
   made, but `positionOf` mapped the index through `view.state.doc`, the
   previous state's: while a peer's change is dispatched the CRDT is
   already ahead of it, so a caret at a paragraph's end landed in the
   next block for that state. And while the receiver's own typing waited
   for its pause, the CRDT was behind its note: a peer's caret was drawn
   as many characters early as had been typed before it (seen in 6b).
3. *A presence before its change.* The caret is sent after the change on
   the same port, but the change waits for its verification (async)
   while the presence is taken at once: it named a character not there
   yet, and the caret was dropped, or stayed a character behind until
   the throttle's next send.

**Fix** (`sync-plugin.ts`, `workspace.ts`, `live.ts`):

1. `cursorAt` gives no cursor while the note differs from the document
   the CRDT mirrors (`mirror`, new: the note at the last change made or
   applied), not only while operations wait.
2. `positionOf(cursor, doc)` resolves the index in the `mirror`, then
   carries it to `doc` over the edits not yet a change (a ProseMirror
   `Mapping` the session's plugin state collects from the editor's own
   transactions, assoc −1 so a peer's caret stays before what is typed
   where it stands; then over what differs between the last mapped
   document and `doc`, for the transaction being applied). Presence passes
   the state being made.
3. A presence naming a character not here yet is kept as the caret's
   `next` and placed as soon as it resolves (the change's own redraw); the
   caret stays where it was meanwhile. The caret is sent at once (not
   behind the 100 ms throttle) when a change is made here.

Weighed, from the brief: a cursor plus an offset of unflushed characters
(the receiver has not got those characters, so an offset past its text
has nowhere to point; the caret is right at the end of what the receiver
has); the receiver clamping a cursor at a block's end (would have hidden
cause 1 for paragraph ends only, not fixed it).

**Tests**: `presence.test.ts` "A peer's caret while they type" (pause 50
ms and 750 ms, a paragraph and a list item; every sample on the
paragraph's last line, within 3 px of its end, never past it): failed
before in all three, passes in Chromium and Firefox; with only the
`cursorAt` guard taken out, the two 750 ms cases fail again.
`sync-plugin.test.ts` "A cursor": typed before it, after it, and where it
stands, not yet a change: placed right, and after the change.
The demo after the fix, Chromium and Firefox: no sample off the line.

## 6g. One suggester's successive edits to one place: one suggestion

**Reproduced** (`live/suggestions.test.ts`, Carol with a comment link
typing with real keys, a flush between edits as a pause would make):
" Maybe", then " on Tuesday", then seven Backspaces and "Friday.": Alice
saw **7** bars (one per held change; the flush rule's word boundary makes
more changes), their insertions `" "`, `" M"`, `" Maybe"`, `" Maybe on
Tuesday"`, `" Maybe on T"`, `" Maybe on Frid"`, `" Maybe on Friday."`;
" Gone soon" and five Backspaces: 3 bars, `" Gone soon"` still among
them. The `?peer` demo the same (`shots/m2-live-6g-suggestion-before-*`:
four bars under the first item, "Maybe Maybe on Tuesday Maybe on Maybe on
Friday.").

**Design** (`workspace.ts`, `suggestionGroups`): the held changes of one
suggester, each made on the one before (the chain her own changes form in
the Automerge graph: each depends on her previous one), are one
suggestion while each edit touches the stretch the ones before it changed
(its diff range against the previous fork meets the group's range so
far); an edit elsewhere starts another. A group is shown as
`suggested(tip)` (the fork with the chain) against the note before the
group: what she typed and took back is in neither, so it shows nowhere;
when she takes back all of it, nothing is shown. A later group's range,
found in the fork after the earlier groups, is carried back to the note
over their ranges. Accept takes the tip (`acceptSuggestion(tip)`, which
already applies the held ancestors), so the final text, every character
hers; Reject (`rejectGroup`) drops the group's changes and every held
change of hers built on them (they cannot be taken without them).

Weighed: grouping by dependency alone (every chain one suggestion) shows
a suggester's two edits in two paragraphs as one span over both
(SESSION.md's old note); by range alone, without the chain, could merge
two suggesters' edits. Both together is the brief's rule. A later group's
Accept still brings the earlier ones of hers (the graph requires it): its
button's `title` says so ("With the suggestion of Carol's it was made
on"). Accepting only the earlier one is possible (its own Accept).

**Overlapping suggesters**: two suggesters' groups over one stretch
stay two suggestions. When groups overlap, each bar names its text
("Suggested by Carol · “From Carol.”"); every bar's `title` says what it
inserts and for what; pointing at a bar (or focusing its buttons)
outlines its own insertion and deletion (`.is-pointed`, an outline in the
comments' colour). The insertion widget is now `contenteditable="false"`
and `user-select: none`, as the caret's (6b). The status line counts
groups ("1 suggestion pending").

**Tests** (`suggestions.test.ts`, Chromium and Firefox): three edits are
one bar showing `" Maybe on Friday."`, nothing struck, Bob sees the same,
Accept by click gives "Second paragraph. Maybe on Friday." on Alice and
Bob, "Tuesday" nowhere, the characters Carol's, no bar left, Carol's
pending mark gone; her deletion of her own text takes it out (`" Gone"`,
nothing struck), all of it taken back shows nothing; two places are two
bars, the later's Accept brings both; Carol and Dave over one stretch:
each bar names its text, hovering Carol's outlines `" From Carol."` alone
(computed outline solid). `live.test.ts` (accept/reject by bar) unchanged
and passing.

**Shots** `m2-live-6g-suggestion-{before,after}-*`: before, four bars and
the stacked texts; after, one bar under "Maybe on Friday.", the status
"1 suggestion pending".

## 6h. A rejection reaches the suggester

**Reproduced** (`suggestions.test.ts` "Rejecting a suggestion", before
the change): Alice's Reject dropped the suggestion in her note alone;
Bob's bar stayed, and Carol's " Not this." stayed in her note, marked
pending, indefinitely.

**Decided: a change in the graph.** A rejection is an empty change of the
rejecting contributor's, made on the document's heads (not on the
suggestion: a contributor's change depending on a suggestion *is* its
acceptance, §3.2's rule), its message `auth:… grant:… reject:<hash>,<hash>`
(`LiveSession.rejectSuggestions`). So it is signed, judged by the share
like any change (a commenter's "rejection" is held as a suggestion and
does nothing), forwarded, kept in every sidecar and heard again on
re-entry or by a replica that connects later. Weighed: an ephemeral
message plus a sidecar record (not causal, not signed by the protocol,
lost to a replica offline at the time); a record in the share's auth log
(the vault's, and rejections are not grants).

**What a replica does on hearing it** (`heardRejection`, `dropRejected`):
the named suggestions are dropped (a suggestion that arrives after its
rejection is held dropped); on the suggester's replica, her rejected
changes, and hers built on them, are in her document (she typed them), so
it is made again without them (a new actor: Automerge numbers an actor's
changes without gaps), the authorship replayed, the note read again: her
text leaves her note. A notice stands where it stood
(`.ezco-mde-suggestion-rejected`: the text struck in the muted colour,
"Rejected by Alice", a × to put it away; 15 s by itself; `title` "it
was never in the note"). Not shown again when the rejection is read back
from the sidecar. A suggestion some contributor's change already depends
on (accepted) is in the document for good: rejecting it then does
nothing. The bar's Reject (`rejectGroup`, 6g) rejects the group and hers
built on it, in one change.

**Tests** (Chromium and Firefox): Alice rejects by a click; Carol's note
loses " Not this." within the sync, shows the notice (struck, "Rejected
by" Alice's name), nothing pending; Bob's bar goes and his copy is
dropped; Carol's × puts the notice away; she goes on suggesting and the
new suggestion reaches Alice. Alice leaves live mode and comes back: the
rejection, read from her sidecar, still holds (no bar, no text).

**Shots** `m2-live-6h-rejected-*` (`?peer`, the peer with a comment link
suggesting "Maybe on Friday.", the left rejecting): the peer's note shows
the text struck and muted with "Rejected by …  ×", the left's has neither
the text nor a bar.

## 6i. The live status: a presence component, and a save indicator

**Reproduced** (the `?peer` demo at `ff95669`…`68a8ccb`,
`shots/m2-live-6i-before-*`): one muted sentence at the note's foot
("synced with 1 peer · just now · live · verified to 34d1b3ec"), under
the last paragraph, off screen in a long note (at 1000 the shot does not
reach it), with a change hash nobody can look up. No sign of who else is
there but their carets, no way to the live commands but the palette, and
nothing about saving.

**Built** (`live/status.ts`, `extensions/save-indicator.ts`,
`ui/chrome-end.ts`):

- **Where**: the chrome's end, a slot at the toolbar panel's right end
  (`setToolbarPanel` from `toolbar.ts`, so wherever the host mounts the
  toolbar: the demo's title bar); with no toolbar (`toolbar: false`, or
  no filesystem), `.is-corner`, absolute at the top right of the note's
  column. Each part places itself when it draws (the toolbar's plugin
  view can come after it). The slot is `display: none` while nothing in
  it shows.
- **The live status**: one button; up to three of the others as 20px
  circles, initials in the writer's hue (`--ezco-mde-author-N`), name and
  role in `title`; "+N" past three (its `title` the other names); a dot:
  synced (the accent), syncing (the accent faded: the session not ready
  or changes waiting, or a share not yet synced), waiting for a peer (a
  muted ring), problem (the danger colour: a provenance refusal). Its
  `title` is the sync state in words. The others are the live
  connections and the replicas syncing the share (`peersOf`), latest
  heard first.
- **The detail** (press or Enter; the context menu's surface, a
  `ContextMenu` with an information block before its rows): what is
  shared and what you may do ("This note · yours"), each person (circle,
  name, role, "just now"), the sync state in words, the provenance warning
  (danger colour, `role="alert"`), then *Edit live* or *Stop editing live*
  and *Show who wrote what* (a switch). Escape returns the focus to the
  button; a row chosen, to the note.
- **No hash**: `statusText` says "live · verified" (or "N changes
  waiting", "N suggestions pending"); `syncText` and `provenanceText` are
  its parts.
- **Quiet**: nothing unless a share is open or the note is live;
  `share.status: true` shows it always ("not shared").
- **The save indicator**: a 20px button with an 8px dot: a muted ring
  when saved, the warning colour when edits wait, the accent faded while
  a write is under way; `title` "Saved · autosave on" and so on. Shown
  while a share is open, while edits wait with autosave off, and while a
  save is pending or running for longer than a second (with autosave on
  every keystroke is unsaved for half a second; a blink per word is not
  quiet). Its menu: *Save now* (disabled when saved) and *Save as you
  type*. ⌘S saves (there was no key for it; with autosave off it is
  needed).
- **Autosave as a setting, decided**: `files.autosave` (default on) in a
  new `files` group, read `chosen('files.autosave') ?? fs.autoSave`: the
  host's option stays the default, the reader's choice wins where made.
  Weighed: a host lock (some hosts save themselves): not added; such a
  host passes no `fs` writer of its own today. TODO if one appears.
  `FileSystemStorage` gained `autoSave()` and `saving`.

**Tests** (`live/status.test.ts`, Chromium and Firefox, 7): quiet until a
share is open (the slot `display: none`, neither part shown), then in the
toolbar at its right end within its height, the save dot after the
status, the footer gone; four others: three 20px round circles in their
hues with "· can edit" in `title`, "+1"; Enter on the focused button opens
the detail (the menus' class, 13px, "This note · yours", Bob's row with
"can edit · just now", the state in words with no hash), Enter on "Stop
editing live" stops it and the focus is in the note, opened again it
offers "Edit live", Escape returns the focus to the button; a forged
change turns the dot the danger colour (its computed background equals
`--ezco-mde-danger`) and the detail warns; with `toolbar: false` the part
is in the note column's top right corner (right edges within 2 px, top
within 8 px); `share.status` shows it with "not shared"; the save dot:
typing with autosave on never shows it, with `files.autosave` off it
shows "Unsaved changes · autosave off", the file unchanged, *Save now*
writes it and the dot goes, ⌘S writes, the switch turns autosave on and
the file follows. `visible.test.ts` checks a circle, the dot, the save
dot and the detail's head, a person row and the state line;
`live.test.ts` and `sharing.test.ts` expect "live · verified".
`shots.test.ts` (`A5_SHOTS=1`) takes `m2-live-6i-harness-{status,pane}`.

**Firefox, the demo** (`tmp/ff6i.mjs`): the status at 459–497 px and the
save dot at 503–523 px inside the 176–536 px toolbar, the strip
shortened to fit; the detail opens under it, right-aligned to it.

**Shots**: `m2-live-6i-before-*` (the footer), `m2-live-6i-after-*`
(the title bar: a circle, the dot, the save ring; no footer),
`m2-live-6i-pane-*` (the detail open), `m2-live-6i-harness-*`. Looked
at: the circle and dots sit inside the title bar's search pill at both
widths, the detail does not overhang the window at 1000, dark reads.

## Gates (at the branch tip)

- markdown-editor `pnpm typecheck`: clean. `pnpm build`: clean.
- markdown-editor `pnpm test:run` (Chromium, the whole suite, which
  holds the shared-surface suites `layout`, `list-alignment`,
  `codeblock`, `comment-margin`, `rail`, `nav-layout`, `visible`): 71
  files passed, 2 skipped; 886 tests passed, 5 expected failures, 135
  skipped; node config 5 passed. First run, no flake.
- Firefox (`vitest.firefox.config.ts`): `live/presence.test.ts` (5),
  `live/share-open.test.ts` (5), `live/suggestions.test.ts` (6),
  `live/status.test.ts` (7): all passed.
- codeblock (`src/editor.ts` changed; `dist` rebuilt with `npx tsc`):
  `vitest run` 87 passed, 27 skipped; its 4 `e2e` files cannot start here
  (they look for `/usr/bin/google-chrome`), as before this stream.
- vault, storage: untouched.

## For the lead to decide

- 6d: `boundaryGap` 300 ms (a change a word, ~60 a minute at 60 wpm)
  against 1 s (half that, a word more of lag); the sidecar's file per
  change is the cost that grows (SESSION.md).
- 6f: live by default from the dialogs only, not from `share.make`/`open`.
- 6g: a later suggestion's Accept brings the suggester's earlier ones it
  was built on (the graph requires it), said in the button's `title`;
  Reject drops what was built on it too.
- 6h: rejection as an empty change naming the hashes; a contributor's
  acceptance wins over a later rejection.
- 6i: `files.autosave` overrides the host's `fs.autoSave` with no host
  lock; the save dot hides transient "unsaved" under a second.
- Commits carry `Co-Authored-By: Claude Opus 5.5` (this session's
  attribution), not the brief's Fable line: change at the squash if
  wanted.

## What the review changed

Rebased onto `agent/editor-2026-10-26` (chrome, links and palette); the
conflicts were in `toolbar.ts` (the base's share-link command beside the
`when` filter), `codeblock.ts` (the base's `standInFs` with `mayWrite`),
`settings.ts`, `filesystem.ts` (`logFor` with the save counter),
`docs/settings.md`, `CLAUDE.md`, `SESSION.md`. Each fix below has its
regression test, driven by real input where a person would act.

0. **The save key and the field's join.** ⌘S is `keys.save` (`Mod-s`)
   under the base's keys rule, read at each press, taken on the editor's
   root in the capture phase (so in a fence and a code file's view too).
   A share link pasted in the toolbar's field joins and starts live mode
   under `live.auto`, as the dialogs do (`liveByDefault`, in live.ts).
   Tests: `palette.test.ts` (live after Enter on the field's link; not
   with `live.auto` off).
1. **Blocker: a commenter's `reject:`.** `apply()` honoured `reject:` on
   every change it applied, the held ones `applyHeld` brings in with an
   acceptance included: Carol's change naming Dave's suggestion took
   effect once Alice accepted a later suggestion of Carol's. Only a change
   the verifier admitted on its own (a contributor's) rejects now. Test:
   exactly that (`suggestions.test.ts`, "A commenter's rejection"): Dave's
   suggestion stands on Alice and Bob and in Dave's note (failed without
   the fix).
2. **A note set again wrote its fences' files** (the lead's trace, older
   than this mission). The code block node view's `update` put the fence
   body into CodeMirror whenever the note was set again (a refresh, a
   load, `setContent`); codeblock took it for an edit and autosave wrote
   it (`src/App.tsx` empty, `example.ts` cut to 234 of 336 bytes). Now a
   block that shows a file keeps the file's text during such a set and
   gives the note the file's text back as a file read; another block's
   sync then carries `syncFromHost` (new codeblock annotation), never an
   edit; and codeblock writes nothing when the content equals the file
   (the "save of an unchanged body"). The lead's call applied: a reader
   whose share lacks a fence's file sees the fence's body, read-only.
   Tests: `extensions/codeblock-refresh.test.ts` (refresh and `setContent`
   of the same note, a file fence and a region fence: files and their
   version counts unchanged, blocks still showing them; both failed with
   the old node view; a prose save writes no file, an edit in the block
   still does); `share-open.test.ts` expects the body.
3. **Readers and commenters not live** could type text never written, the
   save dot saying "Saved". The note is read-only there (a `shareReadOnly`
   plugin; live, a commenter types suggestions), the save dot is not
   shown, the status says "read only" / "comment only". Tests:
   `share-open.test.ts`.
4. **The save key in a fence**: `defaultPrevented` true with the focus in
   a fence's CodeMirror, the note saved; Chromium and Firefox
   (`codeblock-refresh.test.ts`; fails with the root listener off).
5. **Suggestion groups cached** per session revision (a counter
   `changed()` moves) and document, and the live status draws once a
   frame: a draw (the decorations, the status's words and dot) works the
   grouping out once. Test counts runs per session.
6. **"and N more"**: "Reject and 1 more" on an earlier suggestion that
   later ones of hers were built on, "Accept and 1 more" on a later one;
   pointing at or focusing a button outlines every stretch it takes or
   drops (the bar itself, its own). Test: the outline counts for each
   button by hover, and by ↓ and → from the keyboard; Reject drops both.
7. **No "Rejected by" notice** once an acceptance brought the text back: a
   notice names its changes and goes when any is in the document again.
   Test: a rejection heard first, the acceptance after (fails without).
8. **`files.autosave` reports the host's default**: settings may take a
   default from the host (`setHostDefault`); `get` is the reader's choice,
   else the host's `fs.autoSave`, else the schema's, and the persistence
   reads autosave through it. Test: a host with `autoSave: false`: `get`
   false, typing unsaved, the dot "autosave off"; a choice wins; unset,
   false again.
- The live dot is `idle` (muted) with `share.status: true` and no share.
- Deferred to SESSION.md: the caret one character short while both type,
  sidecar growth (88 files per 10 s of two people typing), the ambiguous
  overlapping diff after an accept, "one gate" being `mayWrite` plus
  `unsavable() === 'role'`.

Gates after the review (tip below): markdown-editor typecheck and build
clean; `pnpm test:run` (Chromium) 76 files passed, 2 skipped; 1005 tests
passed, 5 expected failures, 135 skipped; node 5 passed (one earlier run
failed the race test under load: the test now waits for every held
change). Firefox: `presence`, `share-open`, `suggestions`, `status`,
`codeblock-refresh`, `palette`: 48 passed. codeblock: 88 passed (its e2e
files need `/usr/bin/google-chrome`, absent here). Every dependency's
`dist` rebuilt (`pnpm --filter "@joinezco/markdown-editor^..." run build`).

