# m3 `live-fixes`: the editor bugs the fast suite exposed

Branch `wip/live-fixes`, from `wip/fast-suite` at a20c813b. Dev server
5188. Every item was reproduced with the fast suite (`--workers 2`) or a
copy of its scenario run several times, then traced in the page (the
editor's transactions, the DOM events and the hold's state, recorded by a
temporary scenario under `tmp/`) until the cause was seen, not guessed.

## 1. The host back from away never gets an editing peer's words (`acc2-a-5b-edit`)

**Reproduced**: `acc2-a-5b-edit` failed in both engines, every run: the
host back on `sharing.md` had neither of the peer's sentences nor its
caret. Shots: `m3-live-fixes-5b-before-{host,peer}-light-{chromium,firefox}.png`.
The peer's shot shows the cause on screen: "sharing.md changed elsewhere
while you were editing it. Your version is kept as sharing (…).md", and its
own last sentence gone from its note.

**Cause** (traced): the peer's words were deleted on the peer itself
before the host came back. Past the liveness window the peer becomes the
file's one writer (the sharer is not live). Its save was put on the
version it had loaded, but the file's head was the host's last render (it
reached the peer by the share's sync and is not taken in while live). The
log refused the save; `conflicted` wrote a conflict copy and took the
file, as the host had last written it, into the note; the live session
saw that as the peer's edit and sent a change deleting the words on every
side. The host back had nothing to receive. The host's "never reconnects"
was not the cause: the carets came back both ways.

**Fix** (`filesystem.ts`, `save`): while live, a save is put on the log's
head (and once more on a head that moved in between), and a refused save
never takes the file into a live note. Weighed: updating the writer's
version from the arriving file (`refresh` returns early while live, and a
write could still land between); keeping the conflict path but not
taking the file in (it leaves a conflict copy in the share at every writer
handover). (Revised in the third round, below: only a live render is written
over; any other head is kept as a conflict copy first.)

**Verified**: `acc2-a-5b-edit` both engines (now also asserts the peer
keeps its own words while the host is away). After:
`m3-live-fixes-5b-after-{host,peer}-back-light-{chromium,firefox}.png`
(both sentences of the peer's on the host, its caret after the last, no
banner); vitest `boundary.test.ts`
"keeps what an editing peer types while the host is away past the
liveness window…" (Bob becomes the writer, types with real keys, saves:
his words stay, the file is his on the head, no conflict copy, Alice back
gets the words and his caret). It fails without the fix.

## 2. A flush mid-URL splits the link (`accept-c-live-url-paused`, `accept-c-live-*`)

**Reproduced**: `accept-c-live-url-paused` (real timing) failed in both
engines: `<https://exa>mple.org/…` on peer and host. Shot (the vitest
case before the fix, Chromium; both editors show `https://exa` linked
and the rest plain): `m3-live-fixes-url-before-split-light-chromium.png`.

**Cause** (traced): the split is made on the *receiving* side. The
peer's change after the pause brings a new paragraph with `https://exa`
in it (the item left by Enter twice). Tiptap's autolink links the last
word of any change spanning more than one block, whether a space ended
it or not; the host linked `https://exa`, its live session sent that mark
back as the host's change, and the rest of the URL typed after it fell
outside the (non-inclusive) link on both sides. The author's own editor
never links mid-word.

**Fix** (`sync-plugin.ts`): a peer's change is dispatched with
`preventAutolink`. A link is its author's: their editor marks the URL
when the word ends and the mark travels as their change. Weighed: merging
adjacent link marks on the receiving side (the first part's `href` is
still `https://exa`); a flush rule that holds a URL in progress as one
word (a URL has no space to end it: `maxWait` still cuts a long one, and
the receiver would still link the part).

**Verified**: after, `m3-live-fixes-url-after-{host,peer}-light-{chromium,firefox}.png`
(`https://example.org/…` one link on both sides); `accept-c-live-url-paused` and the whole
`accept-live-components` file (198 runs: 195 passed, see below); vitest
`live.test.ts` "keeps a URL one link when a change is made in its middle
(a pause there), on both sides" (real keys: Enter twice out of a list,
`https://exa`, the pause, the rest): fails without the fix.

## 3. Keys the instant a joined note opens land at the note's end (`acc3-first-keys-*`)

**Reproduced**: 2 of 13 in the first run, then a scenario copy run 12 at
a time with three workers: 4-5 of 12 in Chromium. The trace showed two
windows:

- **The hold let go after half a second.** `liveByDefault` released the
  held keys when no session had appeared 500 ms after it began. Under load
  the start (Automerge, the sidecar read) takes longer: the keys went into
  the note, the session then made the note read-only (Chromium dropped
  the focus, keys lost), read the joined document in over what was typed
  (`keepCaret` keeps the caret only when the text is the same) and the
  caret went to the end.
- **The note's face arrived after the note.** A joiner's editor has no
  text until the note arrives, so the browser fetched Source Serif (and
  its italic, a file of its own) only then: the note was drawn in the
  fallback face and rewrapped ~100-300 ms later (item 2 went from three
  lines to two), and the click made in between landed in item 3, whose
  End is the list's end.

**Fix**: the hold lasts until the start is over (a session ready, or the
start finished with none), 6 s at most (`live.ts`); the editor asks for
the note's computed face, upright and italic, when it is made
(`loadNoteFace`, `index.ts`: whatever face is set, so a host with its own
never downloads ours).

**Verified**: after, `m3-live-fixes-firstkeys-after-{host,peer}-light-{chromium,firefox}.png`
(the words at the end of item 2 on both sides); the `first` scenarios 26/26 twice in both engines, the
12-copy run 12/12; vitest `join.test.ts` "holds the keys until a slow
start is over, then lands them where the click put the caret" (the start
gated, the clock moved a second on with fake `Date` instead of waited,
real keys): fails without the fix (the words lost).

## 4. Typing through a host reload lost, "changed elsewhere"

**Reproduced**: not in its own right. The "changed elsewhere, your
version is kept as…" ending is item 1's cause (seen in the 5b peer shot);
with item 1 fixed `acc3-reload-*` passed 2×2 runs in both engines. A
copy of `acc3-reload-through-*` run 6 at a time showed a different
failure, Firefox only, comment rights, 7 of 18 runs: after the reload the
host's own words went nowhere ("the peer receives the host's words").

**Cause** (traced): the host clicks at the end of item 3, which ends with
the commenter's suggestion drawn as not-editable words; `caretOnPress`
puts the caret before them, then End puts Firefox's caret *inside* the
drawn words (`span.ezco-mde-suggestion-ins`, offset 2), where Firefox
inserts nothing: 33 keydowns in the note, no transaction.

**Fix** (`live.ts`, `typeBesideWidget`): a printable key typed with the
browser's caret in or just after a not-editable box of the note is typed
at the editor's caret (through `handleTextInput`, so input rules still
run); elsewhere the browser types as ever.

**Verified**: the copy 12/12 in Firefox with the fix (7 of 18 failed
without). After: `m3-live-fixes-reload-after-{host,peer}-light-{chromium,firefox}.png`. The vitest case (`suggestions.test.ts` "keys typed after End
there go into the note") is the person's path, but its End stops short of
the drawn words, so it passes either way: the scenario is the evidence.
Open: Backspace, Delete and IME composition there are still the
browser's (SESSION.md).

## 5. A title-bar key swallowed for a second after sharing

**Reproduced**: `title-bar-key-right-after-sharing`
(`live-fixes.scenario.mjs`, new): share the note (Can edit), Escape as
soon as the link shows, click the title bar's field, Tab to the live
status, Enter. Without the fix, both engines, every run: the input still
held (live mode starting, logged), the detail never opened, and the
Enter came out in the note as a new empty heading line once the hold
ended (`# \n\n# Sharing a note, live`).

**Cause**: the switch guard took every key pressed in the chrome outside
the note (`chromeOutside`) while the input was held, meant for the
toolbar's field after "Create new file".

**Fix** (`filesystem.ts`, switch guard): in the chrome it holds only keys
for a text field; a button keeps its own.

**Verified**: the scenario in both engines (the detail opens, nothing
typed into the note, the note live once the start is over). Shots:
`m3-live-fixes-titlebar-after-detail-light-{chromium,firefox}.png` (the
detail open while live mode starts: "waiting for a peer", "Edit live"
offered until the start is over). Vitest `status.test.ts` "takes Enter
while the note goes live (the input held): its detail opens, nothing
typed into the note" (the start held back by a gate): fails without the
fix.

## 6. The two focus flakes (`accept-focus-empty-fence-reload`, `accept-focus-comment-card-then-click`)

**Reproduced**: six copies of each per engine: the fence one failed 1-5
of 6 per engine, the card one 1-4 of 6. Shots:
`m3-live-fixes-focus-before-fence-light-{chromium,firefox}.png` (the
``` typed into the title, `` ```@joinezco/markdown-editor ``),
`m3-live-fixes-focus-before-card-light-chromium.png` (the note scrolled to
the comment at its end; the click meant for the top went off the screen).

**Causes** (traced):

- *Fence* (the editor's race): the demo's `test.md` has no version log,
  and every change anywhere in the vault wakes `refresh` (the host's
  `follow`), which compared the file with the note's Markdown. Those are
  never byte for byte the same (fences reading their files, emphasis
  written anew), so the note was set again on each change (four times in
  80 ms after the load: the fences' stand-ins, the comments), the caret
  put back at the start, and the click made in between was lost.
- *Card* (the scenario's wait): the comment card's click scrolls the note
  smoothly to the comment's text, 19 000 px down. `clickEnd` gave the
  scroll 20 frames to settle, then clicked a point measured mid-scroll,
  off the screen. The editor did what it should.

**Fixes**: `refresh` compares the file with its text as last read or
written here (`onDisk`) when there is no version log (`filesystem.ts`);
`clickEnd` waits for the scroller at rest (three frames without a move,
`scrollAtRest` in `accept-focus.scenario.mjs`) before measuring and after
each wheel.

**Verified**: after, `m3-live-fixes-focus-after-{fence,card}-light-{chromium,firefox}.png`;
24/24 twice (6 copies of each, both engines); vitest
`codeblock-refresh.test.ts` "keeps the note and the caret a click put
down" (a note whose Markdown is not its file's, a real click, another
file written, `refresh`: the same document, the caret where clicked, the
keys there): fails without the fix.

## Over the 20 s budget

`acc3-caret-commenter-*`: alone it takes 16 s, and each caret wait 1-670
ms (traced per wait); 23-29 s with two workers per engine is its typing
(six samples, three sentences at 30 ms a key) and the machine. The 2-3 s
caret draws the fast suite measured are not there any more. One run of
44 failed in Firefox: the two commenters never connected to each other
(SESSION.md); not reproduced in 36 runs after.

## Gates

- `pnpm typecheck`, `pnpm build`: pass.
- The whole fast suite under systemd, both engines, `--workers 2`:
  **359/360** in 14 min 32 s wall (25 min 58 s CPU), the two `slow` ones
  not run. Over the 20 s budget: 7 runs (was 22): the two
  `accept-chrome-settings-file-rounds` (16 written toggles) and five
  `acc3-caret-commenter-*` (above). The one failure,
  `fence-outside-share` (Firefox), is open: alone it fails 2 of 3 with
  the fixes and 1 of 4 without `typeBesideWidget`, so it was there before.
  The host types at the paragraph's end while the peer's last words are
  still arriving there, and the two sentences come out interleaved on
  both sides (`Peer wrote  Host this zphh0.wrote this 3mqrj.`): two
  people typing at one spot at once, or the host's caret mapped over the
  remote insertion at it. Not traced further (SESSION.md).
- The live vitest suites (`src/lib/editor/live/`): Chromium 273 passed
  (135 skipped: the bake-off), Firefox 272 passed (136 skipped), 12
  files each.
- The other suites touched, both engines: `codeblock-refresh` 5/5,
  `join` 5/5, `status` 10/10, `suggestions` 16/16, `boundary` 6/6,
  `live` 23/23.
- The whole `pnpm test:run` (Chromium): 87 files passed (2 skipped),
  1174 tests passed, 6 expected failures, 135 skipped; the second
  project 18/18.

## Files

- `src/lib/editor/extensions/filesystem.ts`: a live save on the log's
  head, no file taken into a live note on a conflict; `refresh` against
  the text last read or written; the switch guard's chrome keys.
- `src/lib/editor/live/sync-plugin.ts`: `preventAutolink` on a peer's
  change.
- `src/lib/editor/live/live.ts`: the hold until the start is over;
  `typeBesideWidget`.
- `src/lib/editor/index.ts`: `loadNoteFace`.
- Tests: `live/boundary.test.ts`, `live/live.test.ts`,
  `live/join.test.ts`, `live/status.test.ts`, `live/suggestions.test.ts`,
  `extensions/codeblock-refresh.test.ts`.
- Scenarios: `live-fixes.scenario.mjs` (new), `accept-focus` (`clickEnd`
  waits for the scroll at rest), `accept-live-boundary` (5b asserts the
  peer keeps its words).

## The fast-suite critique's four (second round)

Commits after c49b8617; the critic's own files in the worktree
(`critic-*.test.ts`, `critic-scratch.scenario.mjs`) left untouched and out
of every run below.

1. **A connection never heard from counted as here for ever.** `people()`
   took `seen: null` as here. Now a connection counts while heard from,
   or connected and not yet heard, within the liveness window
   (`LiveSession.isLive`, `connectedAt`). Scenario
   `hung-peer-dropped-past-the-window` (live-fixes matrix: the peer's main
   thread held busy, the host's heartbeats counted past the window): it
   passes before and after (6/6 without the fix too), since a hung peer
   that was heard expires either way; the never-heard connection came
   from item 2's dead line. The vitest case (`status.test.ts` "counts a
   connection never heard from only within the liveness window": a
   holder's silent live connection) fails without the fix, passes in both
   engines.
2. **`timing-fast-away-stays-counted`** (reproduced 1 of 3 alone in
   Chromium, then traced over 10-copy runs with the relay's control
   messages logged): the peer held one connection, taken, never heard
   from; the host held none. The joiner's live reader starts after its
   note opens; the host opened a connection and closed it again (both
   sides connecting at once) before the peer's reader started, and the
   demo transport kept the closed line in its accept queue. Taken later,
   its close heard by nobody, it stood as the host's connection: no
   `away`, nothing heard, and no new connection while it stood. Fix:
   `ws.ts` drops a line hung up before it is taken; `connectPeers`
   settles a connection opened while the other side's was taken by the
   same rule as `take` (the one the lower key opened stands). The away
   scenario 40/40 after (10 copies per engine, twice); the transport case
   in `ws-relay.test.ts` fails without the fix.
3. **`acc3-reload-through-comment` in Firefox**: covered by
   `typeBesideWidget` (the host's keys inside the suggestion's drawn
   words, the note at 592 characters, as traced in item 4 above): 6/6
   alone in Firefox, one run at a time.
4. **`accept-fence-before-comment`, a transient leak?** 40 runs in
   Firefox under load (20 with 4 workers at load ~31, 20 with 6 workers
   at load ~56): no run saw `src/demo/sharing.ts`'s lines on the peer.
   39 passed; the one failure was the harness (the note did not take the
   focus within 3 s before "Share this note…"). Not reproduced.

The critic's "the typing peer's own Markdown loses what it typed under
load" (a heading, marks, a link, an image, a task): the whole
`accept-live-components` matrix, both engines, two workers, load 34-55:
195/198, and no failure of that kind (the three: the OGP suggestion's card
not drawn within 5 s, the controls' keys at 1000 px in Firefox, a pill
shot's error). Not reproduced; no scenario added.

Gates for this round: typecheck passes; the live suites (critic files
excluded) Firefox 273/273 (136 skipped), Chromium 272/274 in parallel at
load 24-56, the two failures (`live` "The sync status…", `suggestions`
"are one suggestion…") pass alone, as `components` (62/62) does; the node
suites 19/19.

## The live-fixes critique (third round)

1. **A live writer overwrote a save made outside live mode** (the vault's
   "nothing lost" rule). The live save now goes on the head only when the
   head is a live render: its id one this replica wrote while live (or its
   last render before a reload, the sidecar's, or the file it went live
   on), or its author a key heard on the note's live connections and not
   since said `bye` (connected alone is not live: a holder with live mode
   off is reached too). Any other head is kept first as
   `<name> (conflict <id>).md` (named by the version, so two replicas
   keeping the same head make one copy), the notice says "<path> was
   written outside live mode while it was live. That version is kept as
   …" with "Open that version" (`kept: 'theirs'` on codeblock's
   `conflict` event), and the render goes on top. Vitest
   (`boundary.test.ts`, both engines, both failing before): "keeps a
   contributor’s save made outside live mode as a copy before the live
   writer’s render goes on it" (Carol may edit, has the note open, is not
   live, types and saves; Bob types live; Alice the writer saves: Carol's
   words in the copy, the notice shown) and "keeps a tool’s write of the
   file while live as a copy before the next render goes on it".
2. **The retry left a stray conflict copy.** `VersionLog.put` (storage)
   takes a base as a function of the head, asked inside the path's lock;
   the live save names the head there (a render, or the one it copied),
   so a head that moves between reading and writing makes no copy. The
   retry is gone. Storage's `versions.test.ts` gains the case; the
   editor's "makes no conflict copy when another live writer’s render
   lands between reading the head and writing" (Alice's render written
   into Bob's store just after his save read the head) failed before
   (the stray `plan (…).md`) and passes in both engines.
3. `typeBesideWidget` types at the widget's own position (`posAtDOM` of
   the outermost not-editable box), the editor's selection only for a
   range. The "marks dropped" concern does not hold: `insertText` with a
   range takes the stored marks (prosemirror-state 1.4.4).
4. to 6. recorded in SESSION.md, not fixed: `acc3-second-peer-comment`'s
   one misplaced suggestion (cause not found), the two fast-suite focus
   and fence flakes, and link previews fetched for half-typed URLs.

The critic's gate numbers for round two: the fast suite 355/360 (16 min
25 s, 2 workers) and 358/362 (22 min 47 s, load 24-37); live vitest
Chromium 274 passed, Firefox 271 passed and 2 failed that pass alone; the
whole `test:run` 1174 passed, 1 failed (`code-tabs`, passes alone).
`accept-c-suggest-link-preview-ogp` 0/6 for the critic is the machine's
DNS to ogp.me, not the editor.

This round's gates: typecheck passes; storage's suite 154/154 (its
`dist` rebuilt, and codeblock's for `kept`: rebuild both after landing);
the live vitest suites (the critic's files excluded) Chromium 277 passed,
Firefox 274 passed and 2 failed in `components.test.ts` at load ~22. That
file alone in Firefox, four runs of this round's code at load 22 to 3:
2, 3, 1 and 0 failures, always among "a fence named by a file", "a second
fence as a tab", "a table" and "Attacks on the sharer's vault…"; two
runs of the previous round's code: 1 and 2 failures ("a fence named by a
file", "a second fence as a tab"). A load flake of that file in Firefox,
there before this round (SESSION.md); the table case passes alone with
and without the `posAtDOM` change (3/3 each). `codeblock-refresh` 5/5;
`boundary` 9/9 in both engines. Scenarios alone, both browsers, twice
each: `acc3-reload-through-comment`, `acc2-a-5b-edit`,
`timing-fast-away-stays-counted`, `title-bar-key-right-after-sharing`:
16/16.

### The critic's re-check of f0636083 (fourth round)

Finding 2 held fixed; two more, both fixed, and the critic's cases folded
into `boundary.test.ts` and `suggestions.test.ts`:

- **A word typed beside a widget landed in two places**
  (`ineSecond paragraph.M` in Firefox, `# MinePlan` once in Chromium).
  The hook typed the first key at the widget's position but left the
  editor's caret where it was (the widgets ignore the selection), so
  ProseMirror put the browser's caret back there and the rest of the
  word went to it. Now the key's transaction moves the caret after it,
  and a `selectionchange` that puts the browser's caret inside a live
  widget takes the editor's caret to where the widget stands (keeping
  stored marks), as a press on it does. Vitest: "a word typed with the
  browser's caret in the drawn words lands whole there" (and "…, bold
  after Ctrl+B"), both failing on f0636083. In Chromium, with marks
  stored, ProseMirror's cursor wrapper puts the browser's caret back at
  the editor's before the page hears the change (traced): the bold word
  lands whole at the editor's caret there; the case asserts one place,
  whole and bold, per engine.
- **A writer out of live mode without its `bye` stayed a "live writer"**
  (the recorded gap). `isRender` now takes a key for a live writer only
  while one of its live connections still counts: heard and within the
  liveness window (`isLive`), or away on another file. Vitest: "keeps the
  save of a writer heard live who then left live mode without its bye
  heard" (failing on f0636083) and "…with a bye"; the critic's "two
  writers keep the same copy…", "a comment grant still may not put a
  version…" and the no-copy check when Alice is back on Bob's render.

Gates: typecheck; storage 154/154; live suites Chromium 283 passed,
Firefox 281 passed and 1 failed (`components` "a second fence as a tab",
the Firefox load flake above); `suggestions` 18/18 twice in each engine,
`boundary` 13/13 in both. Scenarios alone, both browsers: the `first`
tag 26/26, `acc3-second-peer-comment` 2/2, `acc3-reload-through-comment`
2/2.

## Rebased on the landed fast suite (b150b0a8)

`wip/live-fixes` rebased onto b150b0a8 (conflicts: `accept-focus`'s
`clickEnd`, kept as the scroll at rest before and after each wheel and
fast-suite's `clickAt`; SESSION.md, both sides kept, less the entries
this stream fixed). Dependencies installed and their dists rebuilt.

The `open` markers: every scenario fast-suite marked open on a bug of
this stream's passes in both engines and lost its marker
(`acc2-a-5b-away-past-*`, `acc3-reload-*`, `acc3-reload-through-*`,
`acc3-first-keys-*`, `accept-c-live-url-paused`,
`accept-focus-comment-card-then-click`, `timing-fast-away-stays-counted`,
and `accept-c-suggest-link-preview-ogp`, 6/6 here: the critic's 0/6 was
the DNS). None is left open.

The first whole run on the rebased tip found a regression of this
stream's: the four footnote scenarios (`accept-c-live-footnote`,
`accept-c-suggest-footnote`, both engines; passing on b150b0a8).
`typeBesideWidget` took a footnote's mark (an inline node drawn not
editable) for a live widget and typed the `:` of `[^1]: ` itself, where
the footnote's input rules read what the browser types. It now takes a
ProseMirror widget's box only (`.ProseMirror-widget`).

Gates on the tip:

- typecheck, `pnpm build`: pass; `test:node` 19/19; storage 154/154;
  codeblock unit and browser 88/88 (its e2e project needs a Chrome at
  `/usr/bin/google-chrome` this machine does not have: 4 files fail to
  launch, not run).
- The live vitest suites: Chromium 283 passed, Firefox 282 passed (135
  and 136 skipped: the bake-off).
- The whole fast suite under systemd, both engines, `--workers 2`, port
  5188, started once `gate-fast-suite` was inactive: **370/370** (0 open)
  in 14 min 53 s wall, 26 min 49 s CPU. The ten slowest: 38.0 / 37.6 s
  `accept-chrome-settings-file-rounds` (F, C), 24.5 s
  `acc3-caret-commenter-p2-item2-settled` (F), 21.9 / 21.2 s
  `acc2-a-5b-edit` (C, F), 21.6 / 20.8 s `acc2-a-5b-comment` (C, F),
  21.0 / 20.4 s `settings-file-race` (C, F), 20.3 s
  `acc3-caret-commenter-p2-item2` (C). Eleven runs over the 20 s budget,
  all those plus `idb-switch-recipe` (F).
- The run before the footnote fix: 362/366 and 4/4 open passing, the
  four footnote failures above, in 14 min 45 s.
