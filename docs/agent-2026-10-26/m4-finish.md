# Mission 4, stream `finish`: mission 3's debts

Branch `wip/finish` from c99bc398, worktree `/work/wt/finish`, dev server
`wt-finish-dev` on 5175. Every case is in `scenarios/accept-finish.scenario.mjs`
(items 2-4) or edited in place where its `open` marker went.

## 1. Round 6 of final-fixes

`wip/final-fixes5` merged (f0d2c0ed; the one conflict, both sides adding
cases at the end of `accept-live-components.scenario.mjs`, resolved by
keeping both). On the merge: `--grep critic5` 9/10 (Firefox
`critic5-first-click-other-made-twin`, the known open one), `--grep final`
188/188 and the 4 `final-two-shares-*` open (7 min 49 s).

**The bounded look at `critic5-first-click-other-made-twin`** (about 40
min): failed once (Firefox, the merge's first run: both sides one ticked
task holding `86ol` and `Bravo 86ol`), then passed 15 of 15 (both
browsers, three runs of its group, three alone in Firefox). Ruled out
with two new cases in the matrix: the host's half alone (End of A,
Shift+Home, B's text over it, no share: `finish-twin-host-shift-home-alone`,
two tasks every run) and the joiner's press (`finish-twin-concurrent-none`,
the same race without the press, passes as `-press` does). Then the gate
run of the matrix reproduced it with `finish-twin-concurrent-press`
(Firefox, 8.8 s: `* [x] ffrzx` / `  Bravo ffrzx` on both sides) while
`-none` passed beside it: the joiner's replayed press is needed, and the
race is timing-dependent (fast runs; it passes at 13 s under load). A
guess not verified: the press is replayed on B's box at a position mapped
through the host's retyping of A into B's text, and the tick (the box's
`setNodeMarkup` of the item) lands across the two items once the CRDT
merges the two changes. Not traced further within the hour: both cases
are `open` with that cause (`critic5-first-click-other-made-twin`,
`finish-twin-concurrent-press`), recorded in SESSION.md.

## 2. Several concurrent shares per editor

### The data model

- **`ShareStorage` holds an open share per share id** (`share.ts`, `open`:
  its `ShareState`, its replication, its log listener and its ticker, the
  key its store was kept under, the order it was opened in). `start()` no
  longer closes the open share: it replaces only an entry of the *same*
  share (a link pasted twice, a reopen). `shares()` lists them in order;
  `close(id?)` and `forget(id?)` take one or all (Leave share forgets the
  joined share shown; Clear vault forgets all).
- **`state` is the current share**, a getter: the share whose store the
  editor's files are (a joiner: its note is in its share's store); else the
  share live mode's session is on (`pin`), while it covers the note; else,
  among the shares covering the note, the one opened last; else (a note no
  share covers) the one opened last, as one share was before (so such a
  note still may not go live: "not in the share"). `covers`, `held`,
  `peers`, the status and the palette read it. `mayWrite` reads the share
  whose store the files are, open or closed since (a last save comes after
  its share has stopped).
- **Live mode pins its share for the session's life** (`live.ts`,
  `sessionShare`): `share()` there is the session's share while a session
  runs, not the current one. Without it, a joiner live on share A opening
  link B (the files switched to B's store before the load that suspends
  A's session) had A's heartbeat reading B's holders for the length of the
  read.
- **An away slot per share** (`awaySlots`, keyed by share id; '' for live
  mode without a share): leaving a note moves the session's connections
  and its peers' away marks into its share's slot; going live on any note
  of that share takes them back (`begin`); a load of a note a slot was left
  on starts it again. `begin()` drops nothing of another share's. A share
  closed while its note is left drops its slot (with `bye`). "Stop editing
  live" stops the session's share only; stopping with no session (Leave
  share, Clear vault) drops every slot.
- **Each share's live channel takes its own connections** (`takeFor(id)`):
  the session's when the session is on that share; the share's slot's,
  kept for the return, while its note is left (a holder the slot has no
  connection to yet: one that joined or came back meanwhile); else `bye`.
  Never another share's session. (A first version let the slot replace a
  holder's kept connection with a new one; the holder keeps the one the
  lower key opened, so both closed and the peer saw the host gone:
  `acc3-away30`. The slot now refuses a second one, as away did before.)
- **`make` reuses the note's share**: `noteShare(entry, scope)`, the open
  share of that entry and scope this editor administers. The dialog says
  so: "Shared already: a link of the same share (⌘C) · Esc closes". A
  different scope is a different share (other paths); the current-share
  rule then picks between them.

### What "current share" means for a note two shares cover

The one live mode's session is on, while it is; else the one opened last.
Weighed: the widest grant. A host administers every share it made, so
"widest" can only mean the widest scope (the whole vault over one note),
which is not the share the person has in mind when they just made a link
for this note. Opened last is what the person just did, and it survives a
reload (the kept list keeps the order). A note covered by two shares is
live with one of them: the other share's holders see it synced, not live
(open, below).

### The status and the palette

- The compact status and its words are the current share's, as before:
  back on sharing.md the host reads "synced with 1 peer · just now · live ·
  verified" (it read "away from the live note" about test.md's session).
- The detail adds a line per other share open here: `Also shared: test.md
  · 1 peer · live, away` (`.ezco-mde-live-pane-other`, muted, from
  `otherSharesText`).
- The palette's Edit live / Stop editing live act on the note shown (its
  share), as before; "Share this note…" on a note shared already gives a
  link of its share.

### The demo

`src/demo/sharing.ts`: the kept share is a list (`keptShares`,
`ezco-demo-open-shares`; the old single key read once as a list of one),
an entry per store, `rememberShare` keeping one per call and forgetting
one (`remember(null, store)`) or all (`remember(null)`);
`keepLiveChoice` marks the share the session was on (away is no choice).
`App.tsx` reopens every kept share in order (a made one by `reopen`, a
joined one by `open(link)`, so the last joined is shown) and puts a host's
note of a kept-live share live when it is shown (`goLiveIfKept`: only the
note shown at load went live before).

### What is open (item 2)

- A note covered by two shares (two scopes of it) is live with one: the
  current share. The other share's holders see it synced, not live.
- A joiner opening a link while the host is away from its note does not
  go live until the host is back (nobody holds the live document to give
  it); the host's slot keeps the connection, but no session answers. It
  was so with one share; the matrix joins with the host on the note.
- Leave share leaves the share shown; another joined share stays open
  (its note left live, rejoined on reload).
- A seeded note without an id (the demo's test.md) loses the id live mode
  gave it on a host's reload in the harness (the seeds are written again
  on every load): it comes back as another live note. Harness-only for
  the demo; the reload case shares a note the scenario writes.

### Verified

- `final-two-shares-edit`, `-comment` (accept-live-boundary): `open`
  markers gone; three assertions added (back on sharing.md the host is
  live there, not "away from the live note"; both shares open; test.md
  left live, one away slot). 4/4 on the first run with the change.
- New, `accept-finish`: `finish-two-shares-wire-{edit,comment}` (the host
  between two notes, each peer typing in its own; from each peer's side
  every live envelope it received came on its own share's channel and
  names its own note, never the other's id; none of the other note's
  words; no caret but the host's; knows the host only; one share; the
  host's own wire per channel; the detail's "Also shared: test.md · 1
  peer · live, away"), `finish-two-shares-host-reload` (both shares
  reopened, live again on sharing.md, the second note live when opened,
  the same live note id as before), `finish-two-links-joiner-reload` (a
  joiner holding two links, reloaded: both joined again, the last shown
  and live; the first link again brings its note back; the host sees the
  joiner away from test.md), `finish-share-twice-one-share` (the same
  share, the dialog says so).
- Vitest `live/shares.test.ts` (share.ts layer: a share per note, the
  current share by the note, `make` reusing, a joiner with two links,
  `forget(id)`; live.ts layer: a second share's live note drops nothing
  of the first's, the slot's connection carries the return, each peer's
  `received` holds only its own share's channel and note; a connection on
  a share's channel never reaches another share's session, a second one
  from a held peer and one from a stranger are refused). The boundary
  test "ends the session when another share is opened over the live
  note" now asserts the new design (the plan's slot kept, Bob sees Alice
  away, no `bye`, still nothing of Carol's note).

## 3. A commenter's blind keys after Enter on a share link

**Reproduced** (`finish-blind-keys-comment-{after-enter,first-frame}`,
both browsers, before the fix): the focus in the field at the keys, on
the page's body after (live mode's start rebuilds the toolbar), the keys
in neither note, the field's line `null`.

**Fix** (`toolbar.ts`, `watchBlindKeys`): a join from the field with a
comment or read link, whose note did not take the focus, keeps keys typed
in the field or on the body from going anywhere and says in the field
"Joined as a commenter: click into the note to suggest" ("Joined to read:
the note takes no typing" for a reader) until the person clicks anywhere,
presses a shortcut (⇧⌘P: the palette is theirs) or the note takes the
focus; and not at all when the person pressed anywhere between Enter and
the join's end (the first gate run caught it: under load a click into the
note as the join ended came before the watch, which then took the keys
meant for the note: `critic4-join-keys-comment`, `acc2-g-peer-away-comment`). Keys typed in the field while it joins are
counted, and the word is said once the live start has drawn the toolbar
again. Weighed: moving the focus into the commenter's note (keys would
become suggestions typed blind, which the brief did not want); keeping
the keys and typing them as a suggestion later (the same).

**Verified**: the two cases above (the word on `toolbar.status`, nothing
in either note) and `finish-blind-keys-edit-first-frame` (an editor's
keys in its note once, on both sides), both browsers.

## 4. ogp.me

- **The harness's own target** (`link-preview-server.ts`): URLs under
  `https://preview.example.com/` (`PREVIEW_FIXTURE`) are answered by the
  dev server from a page it serves itself on loopback,
  `/__preview-fixture/page` (og title, description, image, site name; the
  image `/__preview-fixture/card.svg`), fetched and parsed as any page;
  only that page is fetched on loopback (a loopback URL named directly is
  still refused; its origin is the server's own address, not the request's
  Host header). `accept-c-suggest-link-preview-ogp`, `accept-c-live-…` and
  the preview-hide first-click case use it. The real network's one case
  is `finish-preview-real-network` (`slow: true`, so not in the default
  gate; run with `--slow` or by its name). Node test: "answers the
  harness's own target…" in `link-preview-server.test.ts`.
- **The receiving side's debounce**: after a change from a peer
  (`preventAutolink`, live mode's mark), an own-line URL is asked for only
  once it has stayed the same for live mode's `maxWait` (2 s by default;
  a peer typing on makes a change at least that often); a suggested
  own-line URL the same, unless a longer URL it starts was drawn since.
  Weighed and dropped after trying: the flush pause (parts still asked
  for: the peer's gap between changes is about a pause), and the peer's
  caret leaving the line (presence lags the change: the first parts were
  asked before the caret was drawn). Cost: a peer's card comes 2 s after
  its URL. The test surface's `previewsAsked` lists what was asked;
  `previews` now reads the right storage (it read `linkPreview`, always
  0). **Reproduced** before the fix (`finish-preview-typed-live-{edit,comment}`,
  the peer typing a URL in seven-character pieces, each reaching the host:
  the host asked for every part, `https://previe`, `https://preview.examp`
  …), both browsers; after, the whole URL once (edit) and no part
  (comment).

Shots: `shots/m4-finish-2-detail-host-light-{chromium,firefox}.png` (the
host back on sharing.md, its detail: the peer here, "synced with 1 peer ·
just now · live · verified", "Also shared: test.md · 1 peer · live,
away"), `shots/m4-finish-3-blind-word-peer-light-{chromium,firefox}.png`
(a commenter after typing blind: the field names sharing.md and says
"Joined as a commenter: click into the note to suggest"; nothing typed in
the note). Looked at all four; the line sits under the field in both
engines, the detail's line muted with the others.

## Gates (tip of `wip/finish`)

- `pnpm typecheck`, `pnpm build`: clean. `test:node`: 20/20 (one new).
- vitest `live/` and `demo/sharing`: Chromium 302/304 in one run (the two
  `components.test.ts` fence cases known to flake under load,
  SESSION.md; the file 62/62 alone, then 61/62 with "a fence named by a
  file" once more). Firefox (`--no-file-parallelism`) 298/303: sharing's
  "shares from the left" (fails on the base too), and `components` /
  `suggestions` cases that fail the same way (3 of 80) on the pre-work
  base f0d2c0ed run alone at the same load (load average 20-35 while
  other streams ran). `shares.test.ts` 3/3 both engines.
- The whole `pnpm test:run` once (Chromium): 1196/1204, the eight in six
  files under load average ~35; each file again alone: boundary 13/13,
  presence 7/7, status 11/11, suggestions 18/18, callout 17/17,
  components 61/62 ("a fence named by a file", the known flake).
- Scenarios, both browsers, 2 workers, under systemd (load average 15-40
  from the other streams throughout):
  `--grep accept-finish` 24/24 and 2 open (the twin cases);
  `--grep critic` 56/56 and 2 open; `--grep boundary` (accept-live-boundary
  and boundary) 84/84; `--grep final` 183/192, `--grep live` 506/514 and
  2 open: every failure a timeout under the load (peers not live within
  10 s, 90-140 s runs), and all 16 named again alone (both browsers, one
  worker): 16/16 but `acc3-caret-commenter-p2-item1` 1/2, then 2/2 (the
  known late caret inside another commenter's suggestion).
- An earlier full `--grep boundary` on item 2 alone: 83/84
  (`acc3-caret-commenter-p2-item1`, the same).

## Hours

Item 1: 0.7 h (the merge, its gates, the bounded look). Item 2: 1.5 h.
Item 3: 0.4 h. Item 4: 0.7 h. Gates and the note: 0.7 h. About 4 h of
the 8 h budget (16:48-20:00 UTC, including the lead's restart).

## For the lead

- The twin cases are `open` with a guess at the cause, not traced:
  whether to spend a round on them.
- A note covered by two shares is live with one; the joiner who arrives
  while the host is away from the note waits for the host (both as
  before, now written down).
- `previews` on the test surface now counts (it read the wrong storage):
  `idle` waits for preview fetches; a slower scenario somewhere may come
  from that.

## Fix round (the critique of 5351d860, cases d806c9a7)

1. **Blocker: a joiner's own note went live on a share it still held**
   (`finish-critic-leave-one-own-note`, both browsers). Cause: the
   current-share rules and `mayGoLive` matched a share by path alone, and
   a joiner back on its own files after leaving one of two links had its
   own `sharing.md` taken for share A's. Fix (`share.ts` `holds`,
   `ShareStorage.holdsNote`; `live.ts` `mayGoLive`): a share joined here
   (another's: its creator is not this device) holds only the files of
   its own store; one made here, the vault's notes it took, by path.
   `covers` reads the same. Proof: the critic's case 2/2, vitest
   `shares.test.ts` "a joined share holds only its own store…".
2. **The blind-key watch held keys typed into the field by keyboard**
   (`finish-critic-blind-keys-tab-to-field`, Chromium). Fix: the watch
   ends on any focus move (`focusin` anywhere, Tab) besides a press or a
   shortcut, and takes keys only on the body or this editor's own field
   (`cores.get(editor).input`, not any `.cm-toolbar-input` on the page).
   The critic's case 2/2; `finish-blind-keys-*` 6/6.
3. **A second share's peer sometimes never went live** (once each in two
   gate runs under load; 8/8 alone): not reproduced here. A candidate
   found reading the code and fixed: live mode synced the *current*
   share's replication and dialled the current share's link holders
   (`connectPeers`, the heartbeat, the unknown-holder path in `take`),
   not its session's own (`shareState()` now): where the two differ (a
   joiner's switch between links, the pin), the session's share was not
   synced, so a newcomer's grant could stay unknown and its connection be
   refused on every try. Not proven to be the cause (SESSION.md).
4. Notes: the twin markers now say "reproduced once, passing in every
   run since". The preview wait is per URL (`fromPeer`: when a peer's
   change brought it), so a key of this editor's elsewhere no longer has
   a peer's half-typed URL fetched at once. `finish-preview-typed-live-*`
   type a key at a time (a wait on the host every seven) and the
   commenter variant asserts the whole URL asked exactly once. The editor
   blind-keys case asserts the focus in the note and the keys once.
   `connectPeers` reads the session's share (above). **Not changed**: the
   gate's `idle` waits for test.md's real ogp.me fetch on a host that
   opens test.md (8 s at most, the route's timeout); fixing it needs a
   choice (point the demo's note at the harness target, which changes the
   demo, or keep a real-network fetch out of `busy`, which an idle wait
   then misses): left to the lead.

Gates (load average 24-38 from the other streams): `--grep accept-finish`
26/28 and 2 open: `finish-two-shares-wire-{edit,comment}` in Chromium,
peer B not live within 10 s (finding 3 again, under load), then 4/4 in
two runs right after; `--grep boundary` 84/84. Vitest `live/`: Chromium
298/300 (`presence` and `suggestions`, 25/25 alone), Firefox 298/299
(`components`' "a table", failing the same on the base under load);
`shares.test.ts` 4/4. Typecheck clean. Hours: 1.0.

## Fix round 2 (the acceptance pass on 1bbe4157, cases b98c93ca)

1. **An editor's keys typed right after Enter on a link were lost**
   (`accept-fn-blind-keys-edit`, `-enter`, both browsers, every run).
   Cause: keys in the field during the join were the field's (round 5's
   rule) and its text gave way to the note's name. Fix (`toolbar.ts`
   `keep`): for an edit link, keys typed in the field while it joins are
   kept (not given to the field, whose Enter would join again) and put in
   the note's held keys when the join ends, behind a hold of the join's
   own around live mode's start, so they are typed once when the note has
   the focus, live or not. They go in a paragraph of their own before the
   caret's block (`BLIND_PARAGRAPH` in `filesystem.ts`'s replay): at the
   caret, the title the join puts it in was split (`# blind…` / `# next…
   Sharing a note`). `final4-blind-keys-edit-*` and
   `final4-title-bar-keys-before-first-frame` asserted the old rule
   (dropped) and now assert the keys once on both sides; the commenter's
   rule (the word in the field) is unchanged.
2. **A joiner pasting a second link did not go live on it**
   (`accept-fn-two-shares-joiner-two-links`, 5 of 6 in the pass; 8/8 here
   before the fix, so not reproduced on this machine's load at the time).
   Cause found by reading, consistent with what the pass saw (`live.on`
   false for 10 s and more, once live just after 10 s): `start()` handed a
   caller the start under way, whatever note it was for; the first link's
   start was still connecting to holders (`connectPeers` waits on every
   dial), so the second note's "start" was the first's, and nothing began
   for it. Fix: a start for another note runs at once (the other's goes on
   on its own session, which checks it is still the one; before making
   one it gives up when the note shown is not its own). **Not the whole
   cause**: after it, the pass's case failed once more in ten runs
   (Chromium, load 45: the joiner on test.md, `live.on` false, no error
   said in the field, share B current and synced, one away slot); and
   `finish-two-shares-wire-comment` once (peer B, one share, not live in
   10 s). The case is `open` with that record; the next look is why no
   start ran or why `begin` returned early (its note-id check after the
   sidecar reads, if test.md's file arrived without the host's id and the
   joiner gave it one of its own).
3. **Ctrl+Shift+← while held** (`accept-fn-select-at-join-keys`): word
   steps (Ctrl or Alt with ←/→, Shift to select) are kept as caret keys
   while held (`WordLeft`/`WordRight`) and replayed as a word step within
   the block. Both browsers.
4. **Recorded only**: once, after the host's reload, words typed at the
   end of test.md's first paragraph landed at its start on both sides
   (`accept-fn-two-shares-asked`, Chromium, not reproduced in 4 runs):
   SESSION.md.

Gates: `--grep accept-finish` both browsers, 2 workers, twice (load
average 40-46): 62/64 and 2 open, then 62/64 and 2 open. Failures:
`finish-two-links-joiner-reload` (Chromium, the joiner not live on test.md
in 10 s: the same family as 2; 4/4 alone after), `accept-fn-two-shares-asked`
(Firefox, finding 4 reproduced once: the host's words at the paragraph's
start), `finish-two-shares-wire-comment` (Firefox, peer B not live),
`accept-fn-two-shares-joiner-two-links` (Chromium; now `open`). Vitest
`live/`: Chromium 298/300, Firefox 296/299; the one real failure (join's
"keys in the field stay out", the old rule) updated and 1/1 both engines;
the others (`presence`, `components`, `sync-plugin`) are the load flakes
listed in SESSION.md. Hours: 0.9.
