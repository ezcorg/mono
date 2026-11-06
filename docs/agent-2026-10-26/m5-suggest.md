# Mission 5, stream `suggest`: suggestions, live files, presence

Branch `wip/suggest`. The maintainer's items verbatim in
`/work/wt/briefs/items-suggest.md`; the matrix is
`scenarios/accept-suggest.scenario.mjs` (names `suggest-*`). Every
reproduction ran first on the base (a4b90929) and failed there; every one
passes on the branch. Shots: `shots/m5-suggest-<item>-<what>-{before,after}-{light,dark}-{chromium,firefox}.png`.

## 1. A suggester leaves the note and comes back

**Reproduced** as the maintainer did it, in two browsers and in `?peer`
(`suggest-1-leave-and-return-two-browsers`, `-peer-page`): a whole-vault
share with comment and suggest rights, the owner on `sharing.md`, the
peer suggests at the end of an item, opens `test.md`, comes back.

- Before the switch the peer's words were in her note, marked pending
  only after a pause had made them a change (the authorship index), and
  what she deleted was shown nowhere.
- After the return her words were no longer in her note: they were drawn
  beside it as someone else's suggestion (a widget), no × for her, and
  her next words became a second suggestion of the same stretch on the
  host (two ✓ bars). Backspace "to remove additions" deleted the note's
  own text instead (the host then showed a struck "ter." and two bars):
  the "messed up transactions". Seen in `m5-suggest-1-peer-back-before-*`
  (the words tinted as a peer's, no ×).

**Cause.** One replica, two drawings. Typed, her changes went into her own
Automerge document; read back from her sidecar on the return (or from the
host after a reload) they were judged like anyone's: a commenter's change
is `'suggestion'`, held beside the document. Her document then lacked
them, her next change was made on a document without them (no dependency,
a new chain: the duplicate on the host), and the editor drew the held ones
as widgets.

**Fix: one model.** A suggester's own changes are always in her own
document (`sync-plugin.ts`, `integrate`: an own change judged
`'suggestion'` is applied; one she withdrew or that was rejected stays out
when the others resend it). They are drawn by `live/own-suggestions.ts`
at every transaction, from the first key: the note as the others have it
(`LiveSession.pendingBase()`: the CRDT without her pending changes, kept
per heads) compared block by block with her note (`ownRuns`: equal ends
set aside, paired blocks compared inside, a token LCS in textblocks), her
insertions tinted (`.ezco-mde-suggestion-pending`), her deletions struck
where they stood (a widget), the same before and after leaving, and after
a reload. The authorship-index marking in `workspace.ts` is gone.

**Withdraw** (the suggester's Reject):

- one: a × at the end of each *stretch* (her runs with none of the note's
  own words between);
- several: *Withdraw selected suggestions* (palette) over a selection;
- all: *Withdraw all my suggestions* (palette) and a double-× beside a
  stretch's × when she has more than one.

Her pending changes are one Automerge chain (each made on her previous),
so one cannot leave alone. `withdrawOwn` takes all of them out (the
document made again from the rest, a new actor, as `dropRejected` does),
an empty change of hers says `withdraw:<hashes>` (honoured by every other
replica for the author's own held changes only; a withdrawal arriving
before what it names is remembered), and `withdrawSuggestions` makes the
stretches she keeps again, one change per stretch, from the note's end.
Weighed: a revert edit (no protocol), but the host's grouping needs each
change to touch the stretch of the one before, and a revert of an earlier
stretch was drawn as a deletion of words the host's note does not have.

**Through a reload** (a fresh replica taking her history from the host,
in any order): two causes found by looping the withdraw scenario (2 in 12
runs failed, inbox diagnostics) and fixed. A later withdrawal named the
earlier withdrawal change too (it was a pending change of hers): a replica
that heard the later one first dropped the earlier, and everything it had
taken back came back (the note showed every withdrawn stretch again, one
twice). Withdrawals are never withdrawn now. And one of her changes judged
before its withdrawal was heard waited in the inbox for a withdrawn change
for ever (the sides never in step); it is kept out, dropped, as are those
made on a withdrawn one (`integrate`, `dropRejected` records them). Since:
16 of 16.

**Deleting her own addition by hand** is an edit of her note: within the
stretch she edited last it shrinks the host's suggestion (all of it gone:
nothing drawn); in an earlier stretch the same grouping rule broke it, so
an edit that touches a stretch of hers other than the last one edited
*rebases* (her stretches made again, the edited one last). Measured by
the scenario: two stretches, the first deleted with Backspace, the host
shows only the second and strikes nothing.

In a fence her runs are drawn by the code block (ProseMirror draws
nothing inside a node view): `CodeSuggestion.own` in codeblock's
`collab.ts`, her text tinted in the code, what she took out struck before
it, her × after her last run there; a fence she adds has every line
tinted and the × after its code (`suggest-1-own-code-marked`, codeblock's
`collab.browser.test.ts`). Her × is `.ezco-mde-suggestion-withdraw`, the
controls' look under a class of its own: the m3/m4 scenarios count a
commenter's `.ezco-mde-suggestion-controls` as none.

The owner sees a withdrawn suggestion vanish (`bothShow` in every step:
the host's insertions equal the peer's pending pieces, one ✓ each).

Scenarios: `suggest-1-leave-and-return-two-browsers`, `-peer-page`
(typed, back, typed on and four characters taken back: one suggestion,
once, on both sides), `suggest-1-withdraw-one-several-all` (×, selection,
the double-×, the palette, by hand, then the peer's reload). vitest:
`own-suggestions.test.ts` (marked from the first key, the same after the
session starts again; withdraw one and all; `ownRuns`), `live.test.ts`
(the commenter's controls are her ×), `visible.test.ts` (her pending words
and × drawn).

Not the duplication the maintainer saw drawn twice on both sides in one
screen: that run's exact sequence is not known; the two-chains state
above is the only duplication reproduced (two bars, the second made on a
note without the first), and it cannot arise now.

## 2. Embedding a file while live: empty

**Reproduced** (`suggest-2-embed-a-file-live-two-browsers`, `-peer-page`):
the author under a whole-vault share, live, opens a fence and names
`example.ts` in its field: the fence is empty on both sides (live, a
fence holds the note's text: codeblock opens it `detached`, nothing read),
while `example.ts` is full in the vault. Not live the block reads the
file. The maintainer typed `~~~`, which opened no fence at all: only
backticks were an input rule.

**Fix.** `fence-files.ts`: a name given here (`NAMED_HERE`: the field, or
the fence rule's own name) to a file the share covers, that this replica
holds, in an empty fence, reads the file's text into the fence once, as
this person's edit (so the CRDT and every peer have it), the writer's
record of that file set to agreed (rule 2: later edits are written
through). A file the share does not cover stays as 5b has it (shown from
disk, kept out of the note). `~~~` opens a fence as ```` ``` ```` does
(`codeblock.ts` input rules). Both sides now hold and draw the file.

## 3. Where the suggestion controls stand

**Reproduced** (`suggest-3-controls-at-the-run-end`): the peer adds a word
to the last item and a fence under the list (a proposed file): two
controls on the host, one after the word, one in the fence window's code
(the "prefers code blocks" look: every suggestion had its own, and a
fence's sits in its code). `m5-suggest-3-host-run-before-*`.

**Fix.** One control per *run*: one suggester's suggestions with none of
the note's own words between them, in the note's order (`runOf` in
`suggestionsPlugin`). Decided: contiguous = the same author and only
blank text of the note between (adjacent blocks, a word and the block
after it); a suggestion whose fence ends the run has the control in its
code, at the run's end. The run's ✓ takes the whole run (its others first
unless it was made on them), × drops it (`rejectGroups`, one rejection),
titles say "Accept 2 suggestions by …", and pointing or focusing outlines
exactly what a press commits, including a suggested window and code marks
(`pointAt` outlines anything carrying the suggestion's `data-suggestion`).
`m5-suggest-3-host-run-after-*`: one control at the fence's end, the word
and the window outlined. The scenario asserts one control, in the code,
both outlined on ✓'s hover, both accepted by one press.

## 4. Suggested text in a colour of its own

`--ezco-mde-suggestion-color` (a green: `#1f9d55` light, `#4cc38a` dark)
in `styles.ts`, used by every suggestion rule (insertions, block
insertions, suggested properties, code insertions, the controls' ring
fallback, the pointed outline) and by one's own pending words; the
comments' amber is untouched (no comment rule changed: the `comments-3`
stream owns those). Asserted in `suggest-3-…` light and dark, both
browsers: the suggested words' underline is the suggestion colour, which
is not the comment colour. `m5-suggest-4-peer-colour-{before,after}-*`.

## 5. A peer's caret tag under a code window

**Reproduced** (`suggest-5-caret-tag-over-a-code-window`): a fence in a
list item, the peer's caret at the start of the next item: the tag's top
half under the window (hit-testing the tag's top edge finds
`.cm-scroller`). With the paragraph's ordinary gap under a window, or the
caret on the window's first line, the tag was whole: the item spacing is
what brings the next line close.

**Fix.** `.ezco-mde-presence-name` gets `z-index: 4` (the window's parts
are positioned and later in the stacking order). Measured with
`elementFromPoint` at the tag's middle and top edge (the tag takes no
pointer: hit-tested with `pointer-events` set for the reading only), prose
and code tags, both browsers. `m5-suggest-5-host-tag-{before,after}-*`.

## 6. The twin-task first click

**Reproduced** in Firefox: `finish-twin-concurrent-press` 1 in 4 runs at
two workers; with transaction logging on both sides (which shifts the
timing) 6 in 6.

**Cause, traced.** The joiner's held press was carried rightly to task B
(the log: B at 608 before the whole note was read in, at 603 after, the
same text, one twin). Its tick is a marker attribute change, and
`am.updateBlock` (Automerge) puts a *new* marker in place of B's. The
host's next words, typed at the end of task A, are inserted at the same
place concurrently; Automerge orders the two insertions by op id, and when
the joiner's won, the host's words came after B's marker: a paragraph of
task B, the two tasks one ticked item holding both paragraphs on both
sides. `block-merge.test.ts` holds Automerge's behaviour (a splice before
a marker updated concurrently).

**Fix.** `updateMarker` (`index-map.ts`): a change of attributes alone (the
same type, parents and kind, scalar values) is written into the marker's
own `attrs` map through the document's handle, so the marker and whatever
was typed beside it stay where they are; anything else still goes through
`updateBlock`. Instrumented, 6 in 6 pass; the twin group (`--grep twin`,
both browsers) 24/24. The `open` markers on
`critic5-first-click-other-made-twin` and `finish-twin-concurrent-press`
are lifted. Trade-off: it reaches past Automerge's public API (the
`_am_meta` handle's `getWithType`/`put`), guarded: if the internals are not
as expected it falls back to `updateBlock`.

## Fix round (the critique, 9c25b4b8)

1. **Blocker: a forged withdrawal** (`suggest-critic-forged-withdrawal-of-the-owner`).
   `heardWithdrawal` recorded any hash it did not hold under the sender,
   and `integrate` dropped one's own change on `withdrawnBy.has`: a
   commenter's `withdraw:` naming the owner's changes took them out of the
   owner's note on a reload. Now a withdrawal is recorded per withdrawer
   (`withdrawnBy: hash → authors`) and counts only for a change its
   withdrawer wrote (`withdrawn(hash, author)` wherever it is read); one
   naming a known change of someone else's is refused (never held, never
   forwarded: "a withdrawal of changes its author did not write"); one
   naming a change not here yet counts only if that change turns out to
   be the withdrawer's. vitest: `own-suggestions.test.ts` "A forged
   withdrawal" (the owner's words through a restart; another suggester's
   suggestion left standing). The critic's case waits for the refusal, not
   for the pages to be in step: the forger's replica never is again.
2. **Withdrawing while an acceptance is on its way**
   (`suggest-critic-withdraw-while-accepted`). The acceptance brought back
   the changes the withdrawal had taken out (`applyHeld`), and the stretch
   made again stood twice. Each withdrawal now records what it took out
   and the changes typed again after it (`rebases`, `recreating` around
   `withdrawSuggestions`' re-typing); an acceptance bringing back one of
   them voids that rebase, and what it made again is withdrawn in turn
   (`undoVoidedRebases`). The automatic rebase (editing an earlier
   stretch) goes through the same `withdrawSuggestions`, so it is covered
   by the same record (no case of its own: TODO).
3. **The caret tag over a window with more below**
   (`suggest-critic-caret-tag-over-a-window-with-more-below`): codeblock's
   `reassignZIndexes` numbered every `.cm-editor` by how many follow it.
   The note's windows are left out of it now and are each a stacking
   context at the note's level (`isolation: isolate`), the focused one
   lifted to 1 (its dropdown over the windows below); the tag is at 1, no
   longer 4: under the active comment card (2) and the menus.
4. **Stop editing live with suggestions pending**: her note goes back to
   the others' (the history keeps her suggestions; Edit live shows them
   again, marked), and the title bar says so. vitest "Stop editing live
   with suggestions pending".
5. Recorded: ✓ on a run accepts the run's other suggestions *before* the
   file-conflict choice of its last (a run whose last proposes a file of
   an existing name has its others in already if the choice is then put
   away). A tick concurrent with a change of the block's type (a task made
   a bullet) is lost: `updateMarker` writes attributes in place only for
   the same type; a type change still goes through `updateBlock`, which
   replaces the marker, and one of the two wins.

Fix round gates, rebased onto a1b62318, both browsers, two workers:
matrix (with the three critic cases) 22/22, `--grep twin` 24/24; vitest
`own-suggestions`, `block-merge`, `suggestions`, `live`, `visible`,
`layout`, `codeblock`, `comment-margin` 134 + 1 expected fail.

## Post-acceptance round (1d74252e)

1. **Item 1 after a return** (`accept-suggest-1-vault-return-*`, open
   lifted): which stretch her last change was in is the session's
   knowledge, and the plugin kept a position mapped through the whole-note
   reading-in of the return, which pointed at the wrong stretch (or none),
   so deleting an earlier word by hand did not rebase and the host's
   grouping drew it wrongly (its ✓ committed another item's deletion).
   Now it is forgotten with the session (`session` in the plugin's
   state), and with it unknown, an edit of any stretch of hers when she
   has two or more rebases them. Both browsers, both setups.
2. **Two runs apart are one chain** (`accept-suggest-3-two-runs-two-controls`,
   open lifted, its neighbour rewritten). Decided: kept. Her changes are
   one Automerge chain (each depends on everything before it), so the
   later run cannot be taken without the earlier, nor the earlier dropped
   without the later; making runs independent would need each stretch's
   changes made on a fork without the others (separate actors, the
   editor's ops re-indexed per fork), and the first word typed after a
   rebase would chain them again: not contained in the hour. What is
   committed is said and shown: the titles name the other run ("Reject,
   with …’s “rowan…” made on it", "Accept …, with …’s “quince…” it was
   made on"), each button outlines exactly what it commits, and pointing
   at a control as a whole outlines every run either button commits. The
   case now asserts that, and that ✓ of the first and × of the second
   commit only their own. TODO: independent runs (a fork per stretch).
3. The "⋯" box over "settings)," in a Firefox shot is the comments'
   selection-menu button by a word selected to comment on: recorded in
   SESSION.md for the comments stream.

Rebased onto bc22555f (chrome-2: the fence rules still in codeblock.ts,
their undo routed by `extensions/automatic.ts`; `pnpm install` and the
config/storage/vault builds for its new dependency). Gates there, both
browsers, two workers: matrix 41/44, the three (whole-vault joins past
90 s, Firefox, under load) 3/3 on rerun; `--grep twin` 24/24; vitest
135 + 1 expected fail on the touched suites; typecheck clean.

## Open

- A suggester's own pending properties (the front matter) are not marked
  for her and have no ×: a decoration of hers in its hidden text put
  Firefox's caret before the newline she typed
  (accept-c-suggest-front-matter), so none is drawn there (TODO in
  own-suggestions.ts: mark them on its resting line). The palette's
  *Withdraw all my suggestions* takes them back.
- The title bar's list stays open after a join (SESSION.md; the scenarios
  press Escape in the field).

## Gates

Both browsers, two workers, through the browser slots, on the branch's
last code:

- Matrix `--grep accept-suggest`: 16/16 (8 scenarios × 2), light; and
  14/14 light and dark with `--acceptance` for the shots (before the
  own-code scenario). On the base (a4b90929) every one fails.
- Touched groups: `accept-files-collab` 62/62, `accept-presence-selection`
  36/36, `--grep twin` 24/24 (the two open markers lifted),
  `accept-live-components` 334/336 then the two (`accept-c-suggest-code-two`,
  `-embed-youtube`, Chromium, under load) 2/2 alone, `accept-live-boundary`
  66/78 under load, its failures 9/12 on rerun, the rest
  (`acc3-away30-edit`, `accept-settings-sides-*`) failing at the base as
  well (SESSION.md), `live-fixes` 4/4.
- The withdraw scenario looped 16/16 after the reload fix.
- vitest: the live folder and `visible` 316/317, the one
  (`components.test.ts` "a second fence as a tab") 62/62 alone, twice;
  shared-surface suites (`layout`, `list-alignment`, `codeblock`,
  `comment-margin`, `rail`, `nav-layout`, `visible`, `region-fence`,
  `lists`) 123 + 1 expected fail; codeblock's browser project 40/40;
  Firefox: `own-suggestions`, `block-merge`, `suggestions` 22/22. The
  whole `pnpm test:run` (under the lock): 1272 passed, 2 failed
  (`workspace.test.ts`, `code-tabs.test.ts`), both passing alone.
- `pnpm typecheck` clean.

## Hours

About 4 h of the 8 h budget (18:16-22:15 UTC): item 1 about 2 h
(with the reload race), items 2-5 about 1 h, item 6 0.4 h, gates and the
note the rest.
