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

