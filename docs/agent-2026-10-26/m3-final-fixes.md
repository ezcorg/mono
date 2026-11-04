# Mission 3, stream `final-fixes`: what the final acceptance pass found

Branch `wip/final-fixes` from 6aa670c8, worktree `/work/wt/final-fixes`,
dev server `wt-final-fixes-dev` on 5191. Every item reproduced with the
final pass's own case (`pnpm scenarios --grep <name> --browser both`)
before any change, traced in the page (instrumented runs of the case,
then the instrumentation removed), fixed, and proved by the same case
with its `open` marker gone, plus a vitest case that fails without the
fix. Two contexts over `?ws` for everything shared.

## 1. The peer's first click on a task box after joining ticks nothing

**Reproduced**: `final-task-ticked-edit`, both browsers, every run
(peer's box unticked after the click on both sides, ticked by a second).

**Cause** (traced: the peer's transactions and DOM events logged around
the click). The click lands while live mode's start holds the input
(`liveByDefault`, `persistence.switching > 0`; the session not yet
registered). The hold took keys only: the box's `change` dispatched the
tick (`ReplaceAroundStep`), then the session, once ready, read the
joined document in whole (`sync-plugin.ts` `reload`, one `ReplaceStep`
from 0 to the end) and the tick was gone. The same read-in draws every
block again, so any press on a control meanwhile was lost too. Three
more cases now show it (`final-first-click-fold`, `-code-field`,
`-code`: each failed without the fix, both browsers). A click in a link
(`final-first-click-link`) lost its caret as well: `keepCaret` kept the
caret only when the two documents had the same size, and a joiner's note
read from the file rarely has (the live document ends with an empty
paragraph; a link's `form`, a list's `gap` differ).

Weighed first: keeping the shown note over the read-in when it equals
the live document, replaying the held edits on it. Tried and dropped:
strict equality fails on exactly those benign attribute differences.

**Fix**:
- `filesystem.ts` (switch guard): a press on a control drawn in the note
  (inside a `contenteditable="false"` part: a node view's box or button,
  a widget, a code block) while held is kept (`heldPress`: tag and
  classes, index among their like, the point in the box, the note's
  text), its mouseup and click swallowed, and pressed again when the
  hold ends (`replayPress`: mousedown, the focus as the browser would
  give it, mouseup, click) on the same control, only on the same text.
- `live.ts` (`keepCaret`): the caret mapped through an attribute-blind
  diff of the two documents (`keptPosition`): kept before their first
  difference, moved after their last.
- `taskitem.ts`: the box does not tick in a note that takes no edits,
  and writes the item's current attributes.

Trade-off: the replayed press is synthetic; every control in the note
acts on it today, one acting on `isTrusted` would not (SESSION.md).

**Proof**: `final-task-ticked-edit` (open marker gone) and
`final-first-click-{fold,code-field,code,link}` in both browsers;
`final-task-ticked-comment` still passes. Vitest `live/join.test.ts`
"ticks a task box clicked while the start is held…" (fails without),
"keeps a click in a link made while the start is held…", "maps a caret
over a reading-in that differs only in attributes…". Shots:
m3-final-fixes-1-task-ticked-{host,peer}-light-chromium (ticked on both
after the one click), m3-final-fixes-1-fold-clicked-peer-light-firefox.

## 2. Joining writes over the peer's own same-named note

**Reproduced as written: no.** The case read
`persistence.options.fs.readFile('sharing.md')`, and after a join that
`fs` is the share's own store (the demo's `share-<device>-<share id>`,
`share.ts` `openLink`: `persistence.options.fs = share.store`), so it
read the share's copy. Read from the vault itself
(`share.options.vault.fs`), the peer's own `sharing.md` is untouched.

**Decision**: the second of the brief's options is what the code does
and is kept: the shared note opens under the share's own store, the
peer's file is never touched; no conflict copy is needed. The case now
proves it with the peer's own words: the peer types in its own
`sharing.md` first (saved), joins, and its vault still holds its words
and not the host's, the note shown is from the share's store.
Left in SESSION.md: the field names both `sharing.md`, nothing says which.

## 3. Ctrl+X and Ctrl+C on an embed reached by the arrows

**Reproduced**: `final-caret-embed-cut-paste`, both browsers.

**Cause**: ↓ focuses the own-line card (a widget: no position, so no
node selection); the widget's `stopEvent: () => true` keeps its events
from ProseMirror, and the note's selection is a caret in the URL's line,
so nothing was cut or copied. Firefox, besides, sends no clipboard event
at all to a focused element with nothing selected.

**Fix** (`rich-embeds.ts`): the card takes `copy` and `cut`: its block
goes on the clipboard as ProseMirror puts a selected block there
(`serializeForClipboard`: the Markdown as text, the slice as HTML, so a
paste brings it back whole), and a cut removes it as Backspace does.
After Ctrl+C/X, a card whose event did not come (Firefox) writes the
async clipboard (the key is the activation) and then cuts. Trade-off: in
Firefox the block goes a moment after the key; a refused clipboard keeps
it.

The case also counted every occurrence of the URL, and embeds.md holds
it twice (its own line and the explicit `![…](…)`): it counts own lines
now, waits on the note for the cut, and a copy case joins it
(`final-caret-embed-copy-paste`). Vitest `embed-keys.test.ts` "cut /
copy (Ctrl+X, Ctrl+C) on the card reached by ↓…" (fails without, both
engines). Shots: m3-final-fixes-3-cut-host-light-chromium,
m3-final-fixes-3-pasted-host-light-firefox (the player pasted at the end).

## 4. Clear vault with a share open

**Reproduced**: `final-switch-recipe-share-and-settings` (the note
closed, `file.path` null, but no "Cleared the vault" and the field
`sharing.md`).

**Cause**: closing the note suspended live mode; its end unregisters
its plugin and ProseMirror rebuilds every plugin view, the toolbar with
it, so the command's line went to the toolbar taken down
(`runVaultCommand` says it on `this`). The field followed `load` events
only, never `close`. The share and its presence stayed open on an empty
vault.

**Fix**: Clear vault (`vault-archive.ts`) stops live mode (peers told
`bye`), closes the share and has the host forget it
(`ShareStorage.forget`, `remember(null)`: the demo drops its kept
share), then closes and clears. The toolbar says a vault command's line
through the toolbar shown when it ends, and empties the field on
`close`.

**Decision: a share does not survive the switch recipe.** Its store is
kept beside the vault, not in it: the archive cannot carry it, and the
store switched to has none. The files come back with the import (the
peer's words included); the old link opens nothing and a peer pasting it
is told "Not opened"; the person shares again. Carrying shares would
change the archive's format. Written in the markdown-editor README ("The
whole vault") and the storage README's recipe; the case asserts all of
it (share, live, presence, note, field, the kept share gone, "Not
opened" on the new peer). Vitest `live/join.test.ts` "Clear vault with
a share open ends the share…" (fails without with the pass's symptoms:
no line, the field `notes/plan.md`, the share open). Shot:
m3-final-fixes-4-cleared-host-light-firefox.

## 5. A second share drops the first share's peer: finding, left `open`

**Reproduced**: `final-two-shares-edit`, `-comment`, both browsers,
every run (peer A's people `[]` once test.md is shared; the host back on
sharing.md "synced with 1 peer · away from the live note", nothing
reaching peer A). Shot: m3-final-fixes-5-two-shares-peerA-host-back-light-firefox.

**Cause**: one share per editor, by construction, in three places:

1. `live/share.ts` `start()` (line ~225) begins with `storage.close()`,
   which closes the open share's replication (`replication.close()`) and
   replaces `storage.state`: making the second link ends the first
   share's sync.
2. `live/live.ts` keeps one `away` slot and one `connections` list. The
   share dialog's `liveByDefault` starts live on test.md; `begin()` (line
   ~1163) sees `share().id !== away.share.id` and calls `dropAway()`,
   which says `bye` on sharing.md's connections and closes them: peer A
   sees the host gone, not away. (The `load` subscriber, ~1134, does the
   same on the next load.)
3. Back on sharing.md, `shareOf(editor).state` is test.md's share, so
   `mayGoLive()` (~855) is false (sharing.md is not in it) and the status
   says "away from the live note" (`status.ts` ~65) about test.md's
   suspended session.

**What a fix takes** (a design change, so not built): `ShareStorage`
holding several open shares (a state per share, replication kept for
each, the "current" one chosen by the note open; `covers`, `held`,
`mayWrite`, `peers` and the status read the current one), live mode
with an away slot per share (connections keyed by share, `begin()`
dropping none but its own share's), the dialog's `make` reusing a
share per note, and the demo keeping and reopening a list of shares
across a reload; then the 5b boundary suite again, since several
replications would run on one transport. The case stays `open`.

## 6. A joined share does not survive the peer's reload

**Reproduced**: `final-join-again-then-reload` (`?join`: empty after
reload), `final-join-own-vault-then-reload` (`?ws`: `share: null`, not
live, the host showing no one).

**Cause**: the host's share is remembered (`ShareHostOptions.remember`,
the demo's sessionStorage) and reopened on load; `open(link)` remembered
nothing, and `App.tsx` reopened only for non-join pages.

**Fix**: `open` tells `remember` of a joined share (`joined: true`); the
demo keeps it and, on load, joins again by its link (its store kept the
share's files, the link holds the grant; the same device key from
sessionStorage), says "Joining the share open before the reload…" in the
field, goes live, and says why if it cannot. This covers `?join` too:
its vault is in memory, but the share's store is the browser's, so it
comes back rather than being only said to be lost. Trade-off: a peer
whose host is gone waits the join timeout once on load before the field
says so.

**Proof**: both cases (markers gone) in both browsers; vitest
`demo/sharing.test.ts` "keeps a joined share across a reload…" (the
remembered entry, the peer's own file untouched, a second editor joining
again by the kept link). Shot: m3-final-fixes-6-own-vault-reloaded-peer-light-firefox.

## 7. The harness: `accept-c-suggest-link-preview-ogp` on a cold fetch

**Cause** (the final pass's dev-server log): "[link-preview]
https://ogp.me/: The operation was aborted due to timeout". The route's
8 s timeout answered `null`, so no card could come and no wait on the
pending state would help. **Fix**: the component names `warm:
'https://ogp.me/'` and `startFor` asks the route until it answers with a
preview (`warmPreview` in lib.mjs: three tries, each bounded by the
route's timeout, no sleep). The real bug under it is in SESSION.md: the
route's `null` on a timeout, and the demo's fetch mapping a failure to
`null`, make the editor's cache keep "no preview" for a day.

## 8. Recorded only

SESSION.md: at 720 px the document outline keeps its column and the
title wraps to two lines.

## Gates

- `pnpm typecheck`, `pnpm build`: clean. `test:node`: 19/19.
- vitest `live/` and `demo/`: Chromium 291 passed (135 skipped, 13
  files); Firefox (`--no-file-parallelism`, with `embed-keys`) 306
  passed (136 skipped). `embed-keys`, `vault-archive`, `lists`,
  `palette` in Chromium: 64/65 in one run (embed-keys' "Delete on its
  selected card" in a list item, beside the other files), 16/16 alone
  three times.
- storage: 238/238. codeblock: unit and browser projects 88 passed; its
  `e2e` project cannot launch here (`/usr/bin/google-chrome` not found),
  untouched by this stream.
- The new and changed cases (`--grep final`, `--acceptance`, both
  browsers): 58/58, and the 4 `final-two-shares-*` open.
- The whole fast suite, both browsers, 2 workers each, under systemd:
  **426/428 in 17 min 10 s wall** (29 min 60 s CPU, 67 min 19 s summed),
  4 open (`final-two-shares-*`), 4 slow not run. The two failures, both
  Chromium, each 3/3 alone: `accept-c-live-embed-two` (the peer's
  Markdown lacked the host's second embed within the window) and
  `accept-c-suggest-final-table-tab` (the slash menu's "table" row not
  within 5 s): load.
- Ten slowest: `final-two-shares-edit` 40.8 s (Firefox), `-comment`
  40.4 s (Chromium), `-edit` 40.3 s (Chromium), `-comment` 40.1 s
  (Firefox), `accept-chrome-settings-file-rounds` 37.3 s (Firefox) and
  36.9 s (Chromium), `acc3-caret-commenter-p2-item2-settled` 24.9 s
  (Firefox) and 21.6 s (Chromium), `acc3-caret-commenter-p2-item2`
  21.4 s (Firefox), `acc2-a-5b-edit` 21.4 s (Chromium).

Cases now counting (open markers removed): `final-task-ticked-edit`,
`final-join-again-then-reload`, `final-join-own-vault-then-reload`,
`final-caret-embed-cut-paste`, `final-switch-recipe-share-and-settings`;
new: `final-first-click-{fold,code-field,code,link}`,
`final-caret-embed-copy-paste`. Still open: `final-two-shares-{edit,comment}`.

## Round 2: the critic's points (on 386b6cab)

The critic's eight cases are in the matrices (`critic-*` in
`accept-live-components`, `links`, `live`); its two `open` ones count now.

1. **A reload put a joiner that had left live editing back live**
   (`critic-rejoin-after-stop-live`). Cause: the demo's rejoin called
   `liveByDefault` unconditionally, and every join was kept. Fix: the
   demo keeps the person's live choice with the kept share
   (`keepLiveChoice`: "Stop editing live" marks it, going live unmarks
   it; away is no choice) and `rememberShare` keeps that choice when the
   same share is remembered again (the rejoin itself); a reload goes live
   only when it was not stopped. The case now also asserts the peer is
   joined still, the note shown, and the host shows no one (waited on:
   the host's heartbeat can count the rejoined holder as here, unheard,
   for a moment; SESSION.md).
   **Leave share** (Commands, offered only on a peer that joined one,
   `live/leave.ts`): live stopped (the host told `bye`), the share closed
   and forgotten (no rejoin on reload), the editor back on its own files
   and the note it had open before the join (`?join`: an empty page). The
   share's store is kept, so the link pasted again joins again.
   `final-leave-share-{join,ws}`: the host shows no one after, the
   reload does not rejoin, the old link joins again, live.
2. **Clear vault on a joiner cleared the share's copy**
   (`critic-joiner-clears-vault`). Cause: `vault-archive.ts` `fsOf()`
   read `persistence.options.fs`, which a join sets to the share's store.
   Decision and fix: the vault commands act on the person's own vault,
   never on a share's store. The share remembers the files it replaced
   (`ShareStorage.joinedFrom`); `fsOf()` (the only place the commands
   find their store) reads that first. Clear vault leaves the share first
   (as Leave share) and clears the vault; Export packs the vault; Import
   writes into it and does not reload the joined note. The host's side is
   unchanged. The case asserts the clear said, the vault emptied, the
   editor back on it, the share left, the host's note and file untouched.
3. **Firefox cut could remove the wrong block**: the block is looked up
   again after the async clipboard write, through the card's widget
   position (mapped by every change), and cut only if it is still the
   node copied (`eq`).
4. **Keys for the palette kept for the note**: the switch guard keeps no
   title-bar key once a live session is ready (one line, `liveReady`).
   Recorded in SESSION.md with the host's clear seen from the peer and
   the clipboard-shared vitest flake.

Vitest: `live/join.test.ts` "Leave share takes a joiner back to its own
note…", "Clear vault on a joiner leaves the share and clears its own
vault…"; `demo/sharing.test.ts` "keeps the joiner's live choice…".
Both READMEs say what the commands act on and what Leave share does.

Gates (round 2): typecheck clean; `join`, `embed-keys`, `sharing`,
`vault-archive` vitest: Firefox 37/37; Chromium 36/37 in one run (the
embed-keys copy case beside the other files, the shared clipboard),
16/16 alone twice. `--grep critic` 16/16 both browsers; `--grep final`
78/78 and the 4 `final-two-shares-*` open.

The whole fast suite, both browsers, 2 workers each, under systemd:
**447/448 in 17 min 56 s wall** (32 min 32 s CPU, 70 min 34 s summed),
4 open (`final-two-shares-*`), 4 slow not run. The failure:
`final-leave-share-ws` in Firefox ("the host still shows no one" after
the peer's reload), 1 of 3 passing alone: the host counted the reloaded
holder as here, unheard (`seen: null`), for a moment. It clears by
itself; the case now waits on the host's state for it (8 s) and logs
it, 4/4 runs both browsers after (the transient seen and gone once).
SESSION.md records it. Ten slowest: `final-two-shares-*` 40.3-41.7 s
(four), `accept-chrome-settings-file-rounds` 37.4 s (Firefox) and
36.8 s (Chromium), `acc3-caret-commenter-p2-item1` 23.1 s (Firefox)
and 21.9 s (Chromium), `acc2-a-5b-edit` 22.0 s (Firefox) and 21.2 s
(Chromium).


## Round 3: the re-pass's join-hold neighbours (worktree final-fixes2, on 82de6a69)

1. **Keys typed into the title bar right after a join went into the
   note's heading** (`final2-first-click-title-bar`, 10/11 both
   browsers). Cause: the switch guard kept chrome-field keys for the note
   while held (for "Create new file"), and the round-2 one-liner released
   them only once the session was ready. Then, with the keys let through,
   live mode's start rebuilt the toolbar and the typed text was lost.
   Fix: a press on a chrome text field, or the focus moved to one, during
   the hold claims its keys for the field (`fieldClaimed`); keys stay
   kept only where the field held the focus when the hold began (the
   "Create new file" flow, kept on purpose: SESSION.md). A focused field
   being typed in (no file being opened, its text not the open file's
   name) is carried across a toolbar rebuild: text, selection, focus.
2. **A joiner's first click on a player's × did nothing**
   (`final2-first-click-player-remove`, 9/11). Cause: the press lands on
   the button's SVG icon (`<path>`); the kept press recorded it by its tag
   and the replay skipped anything not an `HTMLElement`. Not the card's
   handler: `pressable` acts on any click. Fix: the kept press is the
   control (nearest button, link, field, label or focusable; not inside
   text being edited, where a code line stays the target), and the replay
   presses any element. This covers every icon button in the note (the
   player's ×, a preview card's ×, a suggestion's ✓/×, which are buttons
   with SVG icons too). New case `final2-first-click-preview-hide`; the
   suggestion controls are not in a first-click case (a joiner sees them
   only with a third, commenting person). Vitest `join.test.ts` "presses
   a card's icon button (the player's ×) clicked while the start is held"
   fails without the fix.
3. **A wikilink to a note the share does not hold opened an empty,
   editable note** (`final2-first-click-wikilink-ungranted`, every run).
   Fix: on a joiner, `loadFile` asks the share first (`refuseOpen`, set
   at the join): a note neither in the share's paths nor made in its log
   is not opened: "README.md is not shared with you", said in the field
   ("Not opened: …") by the title bar and by a wikilink; the peer stays
   on its note. "Create new file" in the share stays as designed (a
   contributor's, peer-files). The title bar's search offers nothing of
   the host's note (`final2-ungranted-by-title-bar`: no row opening it;
   Enter makes a new empty note of that name in the share, the host's
   untouched). A fence naming such a note reads nothing (`covers`, the
   `accept-hostile-*` cases). Vitest "opens no note the joined share does
   not hold, by a link or by name; says why".
4. **Recorded** (SESSION.md): the rejoin-type sentence lost once; the
   `?join` Clear vault decision: with nothing in the vault to clear it
   does nothing and says "The vault is empty already; the share stays
   open (Leave share closes it)" (README says so); a joiner's title bar
   offering Save as/Rename to an unshared name; Firefox's player cases in
   `rich-embeds.test.ts` failing on the base too (COEP cards).

Open markers removed: `final2-first-click-title-bar`, `-player-remove`,
`-wikilink-ungranted`.

The whole suite's first run on this round (457/490) caught the
carried field taking a commenter's join: the pasted link's field kept
the focus (a commenter's note takes none until live), the rebuild
carried the link back with its search, and the keys never reached the
note (`acc2-b-1-comment` and every commenter case after it). A field is
carried now only when the person went to it during the hold
(`fieldClaimed`). A kept press in a code block's text keeps its line as
the target (`final-first-click-code` had regressed on the lift).

Gates (round 3): typecheck, build clean; `test:node` 19/19; vitest
`live/`, `demo/sharing`, `rich-embeds`, `embed-keys`: Chromium 344/345
(the embed-keys clipboard case beside other files; 16/16 alone),
Firefox 339/344 (rich-embeds' four player cases and sharing's "shares
from the left", all failing on 82de6a69 too: SESSION.md). `--grep final`
118/120 before the code-line fix, then the 26 first-click cases 26/26;
`--grep final2` 42/42. The whole fast suite, both browsers, 2 workers,
under systemd: **488/490 in 19 min 23 s wall** (34 min 52 s CPU), 4 open
(`final-two-shares-*`); `accept-c-live-ordered-d2` and
`storage-switch-recipe` (Chromium) each 3/3 alone. Ten slowest:
`final-two-shares-*` 39.7-40.4 s (four), `accept-chrome-settings-file-rounds`
37.2 s (Firefox) and 36.7 s (Chromium), `acc3-caret-commenter-p2-item2`
22.3 s (Firefox), `acc2-a-5b-edit` 21.4 s (Chromium),
`acc3-caret-commenter-p2-item2-settled` 21.4 s (Firefox),
`settings-file-race` 21.2 s (Firefox).


## Round 4: the verification pass (worktree final-fixes3, on 259c4418)

1. **A joiner's first click on the host's task box ticked nothing while
   the host typed live** (`final3-first-click-while-host-types`, 15/15).
   Traced in the page (the replay's state exposed for one run): the kept
   press found the box but did not press it, because the replay asked for
   the whole note's text to be the one clicked, and the host's keys had
   arrived in the heading meanwhile (`same: false, found: true`). Not the
   timing of the hold: the replay comes when the session is ready, after
   the joined document is read in. Fix (`filesystem.ts`): a kept press
   records the text of the block it stands in (the task item, a callout,
   a code block, a cell) and its place among controls of its kind in
   blocks of that text; it is pressed again on that control in the note
   as it is when the hold ends. Only a change to that block itself drops
   it (SESSION.md). Proof: the case (marker removed) and
   `final3-first-click-first-frame-task` 10/10 per run, three runs, both
   browsers (all `final3-first-click*`); vitest `join.test.ts` "ticks a
   task box clicked while the start is held though the host typed
   meanwhile" fails without the fix.
2. **Typing on after Enter on a pasted share link went into the note's
   heading** (`final3-title-bar-first-frame-no-click`, a record of the
   behaviour). Cause: the field kept the focus through the join and its
   keys were held for the note (the rule meant for "Create new file"),
   and the join then moved the focus to the note. Decision and fix: while
   a join started from the field and its live start last
   (`joiningFromField`, set by the toolbar), keys typed in the field are
   the field's (its text gives way to the note's name once joined, so
   they are dropped) and keys reaching the note are dropped, unless the
   person clicked into the note first (the first-keys behaviour,
   `acc3-first-keys-*` 12/12, stays). "Create new file" is unchanged. The
   case now asserts the keys reach neither note; vitest "keeps keys typed
   on after Enter on a pasted link out of the joined note" fails without.
   Trade-off: keys typed blind during a join are dropped, not kept.
3. Recorded (SESSION.md): a joiner's "Create new file README.md" makes a
   README.md in the share without saying the host has one of its own.

The first `--grep final` run on this round failed eight older first-click
cases (`final-task-ticked-edit`, `final-first-click-fold`,
`critic-first-click-task-slow-press`, `final2-first-click-wikilink-ungranted`,
`final2-first-click-task-after-rejoin`): the block's text taken from the
DOM included what widgets draw in it (the host's caret and its name
arriving in the task's line), so the block "changed" between the press
and its replay. The anchor is now the block's own text, widgets
(`contenteditable="false"`) left out; each of those cases 2/2 after.

Gates (round 4): typecheck, build clean; `test:node` 19/19; vitest
`live/` and `demo/sharing`: Chromium 298/298 (135 skipped), Firefox
295/297: `suggestions.test.ts` "in two places are two suggestions…"
(18/18 alone three times) and sharing's "shares from the left" (failing
on the base too, SESSION.md). `--grep final` (which takes in every
`final2-*` and `final3-*` case) both browsers three times: 140/140 each
run, the 4 `final-two-shares-*` open. The whole fast suite, both
browsers, 2 workers each, under systemd once `gate-final` had ended:
**526/526 in 20 min 26 s wall** (36 min 57 s CPU, 80 min 17 s summed),
4 open, 4 slow not run. Ten slowest: `final-two-shares-*` 40.3-41.6 s
(four), `accept-chrome-settings-file-rounds` 37.3 s (Firefox) and 36.8 s
(Chromium), `acc3-caret-commenter-p2-item2-settled` 23.8 s and
`-item2` 23.2 s (Firefox), `acc2-a-5b-edit` 21.1 s and
`settings-file-race` 20.8 s (Chromium).


## Round 5: the round-4 critic's two edges (worktree final-fixes4, on 7d785467)

The critic's six cases are in the matrix (`critic4-*`); both `open`
markers are gone.

1. **A kept press could tick another task of the same text**
   (`critic4-first-click-twin-tasks-host-splits`, 3/3 both browsers:
   Chromium ticked the middle twin, Firefox none). Cause: `replayPress`
   found the box by its index among blocks of the same text; a twin added
   above shifted it, a half-typed one left the index past the end. Fix
   (`filesystem.ts`): the kept press records the position of the block it
   stands in, with its type and own text, and maps it through every
   change of the note while held (`mapHeldPress`, the switch guard's
   `appendTransaction`): a change moves it, the block deleted drops it.
   The session's first reading-in replaces the whole note and maps
   nothing: there the block is carried by where the documents agree
   (`keptPosition`, now in `extensions/doc-diff.ts`) only while no block
   of the same type and text appeared or went; with twins changing, which
   one was pressed cannot be told, and the press is dropped. At the
   replay the block at the mapped position must still have that type and
   text, or nothing is pressed. Proof: the critic's case and two more,
   `final4-first-click-twin-tasks-host-inserts-above` and
   `-host-edits-pressed`, assert "the pressed task ticked or nothing,
   never another twin" (and "nothing" when the pressed task itself
   changed); in these runs the host's change always landed in the
   read-in, so the press was dropped every time (logged). Vitest
   `join.test.ts` "carries a kept press to the task pressed through the
   changes that arrive, and drops it when twins make it unknowable"
   (a twin inserted above: carried to the third; the task deleted:
   dropped; read in with a twin more: dropped; read in the same: carried).
   Trade-off: such a first press does nothing; a second works.
2. **Keys at the joined note's first frame, or after Tab, went nowhere**
   (`critic4-join-keys-tab`). Cause: round 4 dropped every key reaching
   the note while a join from the field lasted, and by the first frame
   the join has put the focus in the note. Rule now: while the field has
   the focus its keys are the field's (dropped when it switches to the
   note's name); once the focus is in the note, they are the note's,
   kept and typed once at the caret. Proof: the critic's case asserts the
   keys once in the note on both sides; `final3-title-bar-first-frame-no-click`
   asserts by where the focus was (the note, in every run seen: once in
   the heading); new `final4-title-bar-keys-before-first-frame` types
   straight after Enter with the field focused (the keys stay out);
   `acc3-first-keys-*` 12/12. Vitest "after Enter on a pasted link: keys
   in the field stay out of the note, keys once the focus is in the note
   go in once".

### Round 5, amended (the coordinator, after the verifier's second pass)

- **An edit to the clicked block itself no longer drops the press**
  (`final4-first-click-same-block-while-host-types`, from the record
  504e5bd1, cherry-picked here; marker removed). A change maps the block by
  its inside (a block deleted whole drops it; its boundary would have
  mapped to the next block). A whole note read in carries it when its text
  is unchanged and its twins did not change, or when every difference lies
  inside the block (edited, not deleted); the replay needs only a block of
  the same type there holding a control of the kind pressed. The twin
  cases now tick the pressed task in these runs (the host's change landed
  after the read-in, mapped) or drop it, never another; `host-edits-pressed`
  ticks; new `host-deletes-pressed` drops (nothing ticked).
- **A remote tick moved the typing host's caret out of its task**: found
  while proving the above (new `final5-tick-while-host-types-in-line`,
  0/4 before): the patch replaced the task item for its `checked`
  attribute, the caret mapped out of it, and the host's next keys went
  into the paragraph after, on both sides. `patchEditor` (sync-plugin.ts)
  now carries a caret whose position the patch deleted by where the two
  documents agree, attributes aside. Vitest "keeps the caret in a task the
  other side ticks" fails without.
- **Keys after Tab at the first frame, Chromium**: `critic4-join-keys-tab`
  failed once in the round's runs and then every run alone: the note had
  the focus at the first frame, the session's start made it not editable,
  Chromium dropped the focus to the body mid-typing, and body keys were
  kept only after a click. The note losing its focus to nothing while held
  now counts (`noteFocusLost`). 8/8 three runs both browsers.

Gates (round 5): typecheck, build clean; `test:node` 19/19; vitest
`live/` and `demo/sharing`: Chromium 300/300 (135 skipped), Firefox
298/299 (sharing's "shares from the left", failing on the base too).
`--grep final` (every generation: 170 cases with the verifier's) and
`--grep critic` (48), both browsers, three times: 170/170, 170/170,
169/170 (`final2-card-cut-paste` in Firefox, 3/3 alone) and 48/48 each.
The whole fast suite, both browsers, 2 workers, under systemd once
`wt-final4-suite` had ended: **565/566 in 21 min 40 s wall** (40 min 30 s
CPU, 85 min 36 s summed), 4 open (`final-two-shares-*`); the failure,
`storage-switch-recipe` in Chromium (its 3 s wait for the Commands
mode), 8 of 9 alone. Ten slowest: `final-two-shares-*` 40.1-41.2 s
(four), `accept-chrome-settings-file-rounds` 37.4 s (Firefox) and 36.8 s
(Chromium), `acc3-caret-commenter-p2-item1` 26.3 s (Firefox),
`acc3-caret-commenter-p2-item2` 24.2 s (Firefox) and 21.1 s (Chromium),
`acc3-caret-commenter-p2-item2-settled` 21.0 s (Firefox).


## Round 6: the round-5 critic's finding (worktree final-fixes5, on 2279ead7)

The critic's five cases are in the matrix (`critic5-*`); its `open` one
counts now.

**Keys held while a joined note starts went in before a selected word**
(`critic5-join-keys-over-selection`, both browsers, every run: a
double-click on "Sharing" at the first frame, still held, then `R…`, gave
`# SR…haring a note, live` on both sides). Cause: the held keys were
replayed at the press point (`heldClick`, the mousedown's position); the
selection the double-click made, which ProseMirror had read into the
note's state and `keepCaret` carried across the reading-in, was set back
to that point. Fix (`filesystem.ts`, `replay`): the press point is used
only when the note's selection is a collapsed caret; a selection standing
when the hold ends (carried across the read-in and the others' changes as
any selection is) is typed over, once. Shift with a caret key while held
is kept as such (`S:End`) and extends the selection when replayed.
Proof: the critic's case and `final6-join-keys-over-selection-drag` (a
drag across the word) and `-shift-end` (Home, Shift+End: the whole
heading replaced), both browsers, three runs; vitest `join.test.ts`
"types the keys held over a word selected while the start is held, once,
on both sides" fails without the fix ("# DraftPlan").

Open at the end of this round: `critic5-first-click-other-made-twin`
(the host turns task A's text into B's while the joiner presses B)
passed in two runs and then failed every run in both browsers, alone
too, and the same on the round's base 2279ead7 (so not this round's
change): both sides end with one task, ticked, holding two paragraphs.
Recorded in SESSION.md with what was seen; not traced for lack of time
(the operator's wrap-up).

Gates (round 6): typecheck, build clean; `test:node` 19/19; vitest
`live/` and `demo/sharing`: Chromium 301/301, Firefox 300/300.
`--grep final` (174) both browsers three times: 172/174 (Chromium
`accept-c-suggest-final-heading-3`, Firefox `final2-first-click-preview-hide`,
each 3/3 alone; run alongside the verification's whole suite on 5196),
173/174 (Firefox `final-preview-equivalent-forms`, 3/3 alone), 174/174.
`--grep critic` (58): 58/58, 58/58, 56/58 (`critic5-first-click-other-made-twin`,
both browsers, open above). The whole fast suite, both browsers, 2
workers, under systemd once `wt-final5-suite` had ended: **577/580 in
22 min 8 s wall** (40 min 21 s CPU), 4 open; failures:
`critic5-first-click-other-made-twin` (both browsers, the open finding,
failing on the base too) and `fence-outside-share` (Firefox, 3/3 alone).
Not clean: by the wrap-up rule this round stays on its branch unless the
lead decides otherwise.

