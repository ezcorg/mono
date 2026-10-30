# M3, stream `live-boundary`: the grant boundary (5b), the join (1)

Built on `wip/live-boundary` from `8ac73c9`. The brief:
`/work/wt/briefs/m3-live-boundary.md`. Order: 5b, then 1.

Transports. First look: the `?peer` demo (two editors in one page over
the in-page memory network) on this stream's dev server (:5175), driven
by Playwright with real keys and clicks (`tmp/r5b.mjs`, `tmp/r1.mjs`).
Then, once the harness landed (`822c6f4`, rebased on), **two browser
contexts over `?ws`**: `scenarios/boundary.scenario.mjs` (`join-settles`,
`grant-boundary`), a shot of both sides per step, Chromium and Firefox.
Run against the base code (the seven touched files checked out from
`agent/editor-2026-10-26` for the run, then restored) it failed 2/16
assertions (Chromium) and 3/18 (Firefox) on exactly the reports (below);
on this branch 4/4 pass, light and dark. `?iroh` was not used (iroh-web
has no wasm here: no `wasm-bindgen`).

## 5b. The grant boundary

### Reproduced (before the fix)

`tmp/r5b.mjs chromium before` and `tmp/r5b.mjs firefox before`: the host
(left pane, `sharing.md`) makes the share by the commands key (⇧⌘P;
⌥⌘P in Firefox), *Share this note…*, Tab, ↓ (*Can comment*), Enter, ⌘C on
the link; the peer clicks its toolbar field, pastes (⌘V in Chromium with
the clipboard permission granted; Firefox gives a page no clipboard read,
so the link is put in with `insertText`, one input event as a paste
makes) and presses Enter. The peer types " Maybe on Friday." at the end
of the first item. The host types `Settings` in its field (the settings
mode, scope *this device*), clicks *Open the settings file
(.settings/theo/devices/<id>.yaml)*, types a line there; opens `test.md`
from the field, types a line, `/embed`, Enter, a YouTube URL, Enter;
comes back to `sharing.md`. After each step: both sides' file, `live`,
text, drawn carets, people, and a trace (the host's session's `commit`,
`send`, `sendEphemeral` and the peer's `receive` wrapped, with the host's
`filepath` at the time). Chromium (Firefox the same, its last step aside):

| Step | Host shows | Peer's note | Carets |
|---|---|---|---|
| joined, suggested | sharing.md | the note, the suggestion pending | host draws the peer's; peer draws none of the host's |
| host in the settings file | `.yaml` (code view) | **" Maybe on Friday." and nothing else**: the note deleted, the held suggestion left | both still drawn; the peer draws the host's caret |
| host types in it | — | the same | the same |
| host in `test.md` | test.md | **`id: 01M64XYN…` (test.md's id)** in place of the note's front matter | both drawn |
| host types, `/embed`, URL | — | **"Host text in test.md /embed" and the YouTube URL**, with its card | both drawn |
| host back on sharing.md | sharing.md | still test.md's text (the host's next change failed: `RangeError: Invalid content for node frontMatter`) | both drawn |

The trace: `host-commit` with the host's file `.settings/…/<id>.yaml`
and then `test.md` (2 and 6 commits), each `changes` envelope received
by the peer with `doc=demo-sharing`; presence envelopes from the host
while it was in either file. Both status components showed the other
throughout. In Firefox the before-run also **wrote the session's text
into the host's own `test.md`**: in the next run on that profile,
`test.md` held only its front matter and the host's typed line (the
session's "the note is read again" after the `RangeError` replaced the
editor's document, which then autosaved as `test.md`). Damage to the
host's own unshared file, beyond the leak.

Shots (from `tmp/r5b-before*-*`; the dark ones taken with the base's
seven touched files checked out again for the run, then restored):
`shots/m3-live-boundary-5b-before-settings-{light,dark}-{chromium,firefox}.png`
(the host in the settings file; the peer's note reduced to the
suggestion), `shots/m3-live-boundary-5b-before-embed-{light,dark}-{chromium,firefox}.png`
(the host in `test.md`; the peer shows "Host text in test.md." and
"/embed" (or the YouTube URL and its card), and the host's caret). Looked
at: the peer's pane empty but for "Maybe on Friday." in all four
settings shots; the host's typed line in the peer's note in all four
embed shots.

### The cause: the hypothesis, verified

The lead's reading holds. `liveSession` is a plugin on the editor;
`docId` is fixed at `start()`; `loadFile`/`close` (`filesystem.ts`)
replaced the document under it (`setDocument`), and the session's view
`update` diffed the new document against its baseline and made a signed
change of the original document: deleting the note for an empty code
view, replacing it with test.md's text for a note. The envelope's `doc`
was right (`demo-sharing`), so the peer's `receive` (which does drop a
foreign `doc`: checked, `sync-plugin.ts` `receive`) took it. Presence
kept running on the same session. The share's sync was never the leak
(below).

### Design (decided)

- **A session is the note's, not the editor's.** `filesystem.ts` gains
  `persistence.leaving`: listeners told synchronously just before the
  document is replaced (in `loadFile` after the read, before the version
  and the swap; in `close` before it empties the editor), with nothing
  awaited between the call and the swap. Live mode (`live.ts`, `suspend`)
  flushes what was typed (the last change of the note, made now, signed
  and sent after), unregisters the session's plugin (so it sees no later
  state), clears the peers' carets, stops its heartbeat, and after the
  flush says `away` on the note's id, destroys the session and writes the
  note's version into the sidecar state. All paths: a note, a code file
  (the settings file), a close, a load of the same file, a share opened
  over it (its `loadFile`).
- **The connections are kept** while away, so the return needs no new
  connection (the lower key opens one, and only on its 10 s heartbeat).
  On the `load` of the same note (same store, same front-matter id, same
  share), `start()` runs again: from the sidecar, on the kept
  connections at once, `here` said, this replica's caret said again. What
  the peers did meanwhile arrives by the heads exchanged then (as on any
  re-entry); verified for a commenter's suggestions and a contributor's
  edits made while the host was away.
- Weighed: keeping the session running unattached (its CRDT taking the
  peers' changes, re-attached on return). It needs `attach` to tell a
  return from a first opening (`create()` would make a second root) in
  `sync-plugin.ts`, which the `live-components` stream is changing now;
  the gain is only that the changes are here before the heads exchange.
- **Live only on a note the share covers** (`inShare`: the share's
  `metadata.paths`, a folder entry as a prefix): `start()` refuses
  another ("This note is not in the share"), `mayGoLive()` says so, and
  the palette's and the status's *Edit live* are not offered there.
  Without it, *Edit live* on `test.md` with the share open would send
  test.md's changes to the share's holders on its live channel (they drop
  a foreign `doc`, but the bytes have left).
- **The share changing under a session ends it** (another link opened in
  the same editor, the share closed): the session's share is checked on
  every share notification; on a change it ends at once with `bye` on the
  note's id, not to come back. The window this closes (`share.open`
  starts the new share, then waits for its note before loading) is too
  short to hit in memory; the test closes the share instead, the same
  change.
- **Import on re-entry** (`onReady`): only this replica's own plain edits
  are imported, and only by one who may edit: the file's head version's
  `author` must be this device (or unsigned). A contributor peer's save
  replicated in while this replica was away is already in the CRDT (or
  arriving): imported as this replica's change it would double the text.
  A commenter or reader never imports (their note takes no typing when
  not live).
- **The peer's view of an absent host** (decided: *elsewhere in the
  share*): the peer keeps its note and its connection; the host's caret
  goes on `away`; the status draws circles only for those in this note
  and lists the host in the detail, muted, "elsewhere in the share";
  back, `here` (or a caret) and it is drawn again. Gone (a `bye`) is kept
  for leaving live mode or the share.
- **What the status's people show** (decided: count only those in this
  note): circles for the people in this note (live on it and not away;
  or, while the note is not live, the share's holders syncing, as
  before); the others are in the detail with "elsewhere in the share"
  (muted, `.is-elsewhere`). The host in another file draws no circle at
  all (nobody is in `test.md`), and its detail lists the peer as
  elsewhere.
- Envelopes: `receive` already drops a `doc` that is not the session's
  (`envelope.doc !== this.id`) before presence sees it (`onEphemeral`
  comes after); `away`/`here`/`bye` are said on the note's id for that
  reason (a `bye` sent with `doc: ''` was dropped: found by the test).
- A host's raw `editor.commands.setContent` on a live note is an edit of
  the note (sent to the peers): the filesystem's paths are what change
  files. Recorded in CLAUDE.md.

### The share's sync stays in the share's paths (verified)

`replicateShare` passes `paths: share.metadata.paths` to the sync
(`vault/src/share/share.ts`, `shareSession`). The test checks it from the
peer's store: after the host wrote `notes/other.md` and
`notes/config.yaml` in its vault, neither exists in the peer's share
store nor has a version in its share log.

### Verified (after)

- `live/boundary.test.ts` (people harness, Chromium and Firefox, 5
  cases), the peer's live ports hooked (every envelope recorded with
  whether the host was away then):
  1–2. comment and edit rights: Bob suggests (writes) with real keys;
  Alice opens `notes/config.yaml` from her toolbar field (real click,
  keys, Enter), types in it, opens `notes/other.md` from the field, types
  "LEAKED text…"; from Alice's side: no caret drawn, nobody `here`, Bob
  elsewhere, `mayGoLive()` false and `start()` refused; from Bob's side:
  his note unchanged, no caret of Alice's, Alice elsewhere; every
  envelope names `plan-1`, none of `changes` or `presence` while Alice
  was away, none of the secrets (the other note's words, its id, the
  yaml's text) in any envelope, his text, or any change in his sidecar
  (decoded); neither file in his store or his share log; Bob suggests
  (writes) more while she is away; Alice opens the plan from the field:
  live again by herself, both of Bob's suggestions held (or both edits
  in her note), carets drawn both ways again, Alice `here` for Bob.
  3. a share opened over the live note (Carol's link in Alice's editor):
  Bob gets only the plan's envelopes and a `bye`, nothing of Carol's;
  Carol nothing of the plan.
  4. the share closed under a running session: live ends at once, Bob
  sees Alice gone.
  5. a close also leaves; a note outside the share is refused; a person
  who stops live mode while away is not brought back.
  With the leaving hook taken out, 1–3 and 5 fail; with the share-change
  check taken out, 4 fails.
- The demo after the fix (`tmp/r5b.mjs <browser> after[-dark] [dark]`,
  Chromium and Firefox, light and dark: four runs): the trace is one
  `away` envelope when the host opens the settings file, then nothing
  until it comes back (`heads`, `here`, 4 `changes`, `presence`); the
  peer's note intact at every step, none of the host's typing in it; no
  caret either way while away (0 drawn on each side); the host's status
  empty in the other files; back on sharing.md, live again (Chromium
  within 1.5 s; Firefox by the next sample, 3 s), the suggestion's bar on
  the host, each caret drawn in the other. In Firefox the way back is
  `loadFile`: the field's row clicked had not opened `sharing.md` 5 s
  after the `/embed` (SESSION.md). Shots
  `shots/m3-live-boundary-5b-after-{settings,embed,back}-{light,dark}-{chromium,firefox}.png`:
  looked at, the peer's note whole in all twelve, the host's test.md with
  its new line and the YouTube card, carets back on both sides in the
  four `back` shots.

## 1. Joining a share, and live by default

### Reproduced (before the fix)

`tmp/r1.mjs <browser> before` (Chromium and Firefox): the host shares
by the dialog (Tab ↓↓ *Can edit*, Enter: the host is live once the link
is made, `live.auto`), ⌘C; the peer pastes into its field (⌘V), Enter;
then nobody touches anything for 12 s, sampled every 250 ms:

- "Joining…" went within 250 ms, but **the peer's field was empty** (not
  `sharing.md`) and **the focus was on the page body**: the peer could
  not type without clicking.
- Live on both sides (`live.auto` works from the dialog and the field).
- **No caret of the host's in the peer's note for the whole 12 s**; the
  peer's in the host's at once.
- Firefox the same, the join taking 2.4 s (the note arriving through
  OPFS), the focus left in the note there: "Joining…" went once the note
  was open, **the field empty**, **no caret of the host's**.

**"Joining…" left after the note opened, and no live state (the
maintainer's Firefox): not reproduced in `?peer`**, in either browser.
What the trace shows is why it would happen: nothing took "Joining…"
down except the toolbar being rebuilt by live mode's start (cause 1
below). A join after which live mode did not start (it failed, or
`live.auto` off) left "Joining…" standing under the opened note and no
live state at all, which is the report. Why live mode did not start in
the maintainer's two-browser run is not known; it needs the
two-context run (open). Now the line goes when the note opens, and a
start that fails says so in the field ("Opened, not live: …").

Causes, traced (a setter on the field's `value` with its stack; focus
events with theirs):

1. ProseMirror destroys and rebuilds every plugin view when a plugin is
   registered: live mode's `start()` registers the session's plugin, so
   the toolbar was built again, and its field took the editor's *initial*
   `filepath` option (none for a joiner). The join's own `setFilePath`
   had gone to the old toolbar a moment before. The rebuilt toolbar is
   also why "Joining…" went at all: nothing took it down otherwise (with
   `live.auto` off it stayed until a click elsewhere).
2. The same rebuild stopped presence's 10 s heartbeat and 30 s sweep for
   good: the timers were made once and cleared by the first view's
   `destroy`.
3. Presence says a caret once, to whoever is connected then, and not
   again until it moves (`sentCursor`): the sharer's caret was said when
   its session started, before the peer connected, and never again.
4. The joiner's note is not editable until the document has come
   (`editable` false), and the browser takes the focus off an element
   that stops being editable; and the session's `ready` came after its
   last transaction, so `editable` was not even read again until
   something else dispatched.
5. A caret where an opened note puts it (its start, in the front matter)
   was drawn inside the hidden front matter: the peer's caret appeared
   under the note's last line in the host's (seen in the 5b shots).

### Fixed

1. The toolbar's host reads `persistence.options.filepath` when built;
   the join takes "Joining…" down when the note is open
   (`ToolbarCore.clearStatus`, new in codeblock).
2. Presence's timers live in its plugin view (`startTimers`).
3. A peer newly connected is sent the caret again (`onUpdate` counts the
   session's peers; `presence.send(true, true)`); so is a peer back from
   another file (`here`).
4. `onReady` dispatches once if the note is not editable yet, then gives
   the focus back when the person had it in the note.
5. A caret in the front matter is drawn at the start of the note's text.
6. `liveByDefault` resolves to why live mode could not start; the field
   says "Opened, not live: <why>" after a join (the dialogs ignore it).

### Verified

- `live/join.test.ts` (Chromium and Firefox): Alice by the dialog with
  keys (⇧⌘P or ⌥⌘P per engine, Tab ↓↓ Enter), live once the link is
  made; Bob pastes (real clipboard: `userEvent.copy`/`paste`) and presses
  Enter; the field says `notes/plan.md`, no "Joining…", Bob live and
  ready, his note editable and focused, both carets drawn within 5 s of
  Enter (each with a box, outside the front matter), Bob's typing reaches
  Alice. A second case with `live.auto` off: "Joining…" goes when the
  note opens, nothing goes live. A third: live mode failing to start
  (stood in for) is said in the field. Without the toolbar fix the field
  check fails; without the re-send the caret check fails; without
  `clearStatus` the second case fails.
- The demo after (`tmp/r1.mjs <browser> after[-dark]`): Chromium settles
  at 250 ms, Firefox at 5.2–6.5 s (the note's arrival), each with the
  field `sharing.md`, no "Joining…", both live, both carets, the focus
  in the peer's note. Shots
  `shots/m3-live-boundary-1-{before,after}-joined-{light,dark}-{chromium,firefox}.png`
  (before: 2 s after Enter, the field empty or still "Joining…" in
  Firefox, no caret of the host's at the peer; after: 11.5 s, the field
  naming the note, both carets).

### Two contexts (`?ws`), before and after

`scenarios/boundary.scenario.mjs`, `pnpm scenarios --browser both --grep
boundary --url http://127.0.0.1:5175/` (and `--dark`):

- Base code, `grant-boundary`, both browsers: the peer's note replaced at
  every step away (settings file, its typing, test.md), carets drawn both
  ways while the host is away, the host still live in another file, the
  YouTube URL in an envelope, no `away`, the suggestion gone on return
  and the host's typed line in the peer's note (Firefox also: the
  suggestion slow to show, the peer's caret not back). `join-settles`:
  the peer's note neither editable nor focused after the join, the
  host's caret never drawn on the peer, and in Firefox the field empty.
- This branch: 4/4 pass (light and dark, both browsers), and the
  harness' `live.scenario.mjs` (`share-join`, `type-both-ways`,
  `suggest`) 6/6; `share-join` 7 Chromium runs in a row passed (the
  "click into the heading ignored" the lead saw now and then matches
  cause 4 below: the joiner's note left non-editable after `ready`).
- Shots: `shots/m3-live-boundary-5b-ws-before-embed-{host,peer}-light-{chromium,firefox}.png`
  (the peer's pane holds the host's typed line and "/embed" only),
  `shots/m3-live-boundary-5b-ws-after-{settings,back}-{host,peer}-{light,dark}-{chromium,firefox}.png`,
  `shots/m3-live-boundary-1-ws-{before,after}-settled-{host,peer}-…png`.
  The full picture stories are under `tmp/scenarios*/`.

## Open

- The maintainer's Firefox "Joining…" with no live state: not reproduced
  (`?peer` or `?ws`); now taken down when the note opens, and a live mode
  that cannot start says why in the field.
- The `tmp/r5b.mjs`/`tmp/r1.mjs` `?peer` scripts stay in `tmp/` (the
  scenarios replace them).

## Files

- `extensions/filesystem.ts`: `leaving` (the hook, called in `loadFile`
  and `close`).
- `live/live.ts`: `suspend`/resume, `inShare`, `mayGoLive`, `suspended`,
  `people().away`, `away`/`here`, the share-change end, the re-entry
  import rule, focus and `editable` on ready, the caret re-sent on a new
  peer.
- `live/workspace.ts` (presence only): `away` drops a caret like `bye`;
  `send(now, again)`; the timers in the plugin view; a caret in the front
  matter drawn at the text's start.
- `live/status.ts`: `Peer.here`, circles for those here, "elsewhere in
  the share" in the detail; *Edit live* only where it may start.
- `live/commands.ts`: *Edit live* offered only where it may start.
- `live/share-dialog.ts`: `void liveByDefault(…)` (it returns a promise now).
- `extensions/toolbar.ts`: the field from the persistence's filepath;
  `clearStatus()` on a join.
- `codeblock/src/panels/toolbar-core.ts`: `clearStatus()`.
- `styles.ts`: `.ezco-mde-live-person.is-elsewhere`.
- Tests: `live/boundary.test.ts`, `live/join.test.ts`; `scenarios/boundary.scenario.mjs`;
  `src/test/utils/clipboard.ts` (`pasteIntoField`).
- `CLAUDE.md` (three gotchas), `README.md` (the status's people, live
  mode's note-bound session).

## Gates (branch tip, rebased on `822c6f4`)

- markdown-editor `pnpm typecheck` clean, `pnpm build` clean.
- `pnpm test:run` (Chromium): 78 files passed, 1 failed, 2 skipped; 1012
  passed, 1 failed, 5 expected failures, 135 skipped. The failure,
  `code-tabs.test.ts` (a nested group's caret), passes alone (14/14):
  a load flake, a file this stream did not touch. Before the rebase the
  whole suite passed: 1013 passed. node config: 5 passed.
- Firefox (vitest): `boundary`, `join`, `presence`, `status`,
  `share-open`, `suggestions`, `palette`, `codeblock-refresh`: 8 files,
  56 passed.
- codeblock (`toolbar-core.ts`, `dist` rebuilt): 88 passed, 27 skipped;
  its 4 e2e files cannot start here (`/usr/bin/google-chrome`), as before.
- Scenarios (`?ws`, both browsers): `boundary` 4/4 light and 4/4 dark;
  `live.scenario.mjs` 6/6 (`share-join` included).

## The review round

The critic's holes (`tmp/critic/`) are `live/holes.test.ts` now (H1–H3,
both engines), each failing at `0b1692f` and passing here.

1. **A fence naming a file outside the share (H1, blocker).** The shared
   note's ```` ```notes/secret.ts ```` fence read its file into the
   note's document (the node view's `forwardUpdate`, and the "set again"
   branch of `update`), so the CRDT, and the stop-live save of the note,
   carried the file. Now:
   - `ShareStorage.covers(path: string): boolean` (share.ts): true without
     a share, or while the editor shows a note the share does not hold;
     else `inShare(share, path)` (the share's `metadata.paths`, a folder
     entry a prefix). `inShare` moved from live.ts to share.ts (live.ts
     re-exports it).
   - codeblock.ts, exactly (all gated by `outsideShare()`, which asks
     `share.covers(node.attrs.file) === false` at each call):
     `forwardUpdate` returns at once (nothing of the block reaches the
     note); `update` returns after `node = updated` (the note's body is
     never pushed into the block, which would write it over the file);
     at creation `filepath` stays the file's while live (the host keeps
     seeing it, read from the file), `create: mayWrite && !outside` (a
     joiner makes no such file), and the block is read-only while live or
     for anyone whose files are the share's store; plus
     `emptyUncoveredFences(editor)` (exported): such bodies emptied in
     the note as a file read (not an edit, not saved, out of history),
     called when a share starts in the editor (share.ts `start`) and
     before a live session is made (live.ts).
   - Decided: the joiner's fence is empty and read-only (it used to
     create the missing file in its share store, `share-open.test.ts`
     changed to say so). The sharer, not live, may still edit its file
     in the block; it is written to its file only.
   - Tests: H1 (no `postMessage` in the page carries the file's text,
     a language server's own JSON-RPC aside; the bodies empty on both
     sides; the host's block shows the file, the peer's is empty and not
     editable; after Stop editing live the note on disk holds none of it
     and the file is unchanged); the scenario `fence-outside-share` (the
     host types a fence naming the demo's `example.ts`, shares, both
     live and type: no envelope and neither note holds its text, the
     host's block shows it). Both fail with `covers` forced true.
2. **Comments keyed by the note's name (H2).** Decided: by its full path,
   `comments/<path without .md>/` (`comments/docs/plan/` for
   `docs/plan.md`; a root note keeps `comments/plan/`), the editor's
   `commentsFolderFor` and the vault's `commentFolderOf` (now exported)
   agreeing. Weighed: the share filtering comment files by the note they
   target (content-aware serving in the vault: every comment read and
   parsed to decide, and a comment's target can change). Residual,
   recorded: a root note `docs.md` and a folder `docs/` still nest
   (`comments/docs/` holds `comments/docs/plan/`, and a folder entry
   replicates by prefix); and comments already written under the old
   name-keyed folder of a nested note stay there (the share still takes
   those that link to its note, by `comments.about`; replies written
   there later do not travel). Tests: the vault's "keys the comment
   folder by the note's path" and H2 (the peer's whole store walked: no
   comment, no `docs/plan`).
3. **The last words before another share (H3).** `dropAway` empties the
   connections at once (so a new session starts clean) but says `bye` and
   closes them only once the leaving session's last change has gone out
   (`leaving`, set by `suspend`).
4. `join.test.ts` and `sharing.test.ts` waited for the dialog's focus and
   each radio's before their keys; `sharing.test.ts` and the harness'
   `palette` (people.ts) press the engine's commands key; the palette
   helpers click into the note (Firefox gave the focus back to the other
   pane after a programmatic focus). `live.test.ts`'s dialog test the
   same. `sharing.test.ts` 4/4 and `join.test.ts` 5/5 alone in Firefox.
5. **A raw `setContent` of another file on a live note (optional):** not
   done. A cheap guard is not cheap: the session's own view update diffs
   such a replacement (and flushes it at once, being large) in the same
   dispatch, before any plugin of live.ts could end it; it needs a hook
   in `sync-plugin.ts`. Left recorded (CLAUDE.md, SESSION.md).
6. **Typing in the front matter where a peer's caret stands (Firefox,
   from live-components).** Reproduced with their round copied here
   (`k1: v1k2: v2`), and gone with this branch's rule that a caret in the
   front matter is drawn where the note's text begins (no widget at the
   YAML's line end); with that rule taken out, it fails again. Test:
   `presence.test.ts` "A peer's caret in the front matter" (Bob adds a
   YAML line with real keys, Alice adds one where his caret stands; both
   engines).

Gates after the review round: typecheck and build clean; `pnpm test:run`
1015 passed, 5 expected failures, 2 failed under load (`codeblock.test.ts`'s
plain fence, `link-preview.test.ts`'s popover preview), both passing alone
(56/56); Firefox: `live/` with `sharing`, `palette`, `codeblock-refresh`,
212 passed (one earlier batch run failed `boundary.test.ts`'s comment
case once, which passes alone 3/3 and in the next batch); vault 112
passed; scenarios 12/12 (Chromium and Firefox).

## The acceptance round

The acceptance pass (`3ec0c7c`, its record) and its scenarios
(`scenarios/accept-live-boundary.scenario.mjs`, committed as this
stream's, adapted where the gating changed what a commenter is offered).

1. **A fence typed while live sent its file (blocker).** Traced: ```` ``` ````
   opens an empty fence with the caret in its field; the path typed there
   is the block's choice, and live the block never names its node
   (`syncFileAttrs` stands aside while live), so `outsideShare()`, asking
   of `node.attrs.file` alone, said nothing and `forwardUpdate` carried the
   file's text into the note. The check now asks of the file the block
   opened too (`currentFileField`), in `forwardUpdate` and `update`.
   Test: `holes.test.ts` H4 (real keys, the file in no envelope, in neither
   note, the file unchanged after more typing); the scenario
   `accept-fence-live-edit`. The peer's dropdown opening on an arriving
   empty fence: live-components' fix applied verbatim (`caretWithin`).
2. **The joiner's "Create new file" (blocker).** Cause: the toolbar's
   files and search were the joiner's own vault's while the editor's
   files were the share's store: the file was made in the vault, the
   load from the store failed, the field kept the new name. Now
   `ShareStorage.held()` gives the share's file operations (through its
   log, which judges every write) and a search over its store when the
   editor's files are the store; the toolbar asks it at each use;
   `ToolbarHost.mayNameFiles` (codeblock) hides Create, Save as, Rename
   and Delete where `mayWrite()` is false; a failed file command says so
   ("Not created: …") and the field returns to the file shown, as does a
   failed open ("Not opened: …"). Tests: `peer-files.test.ts`.
3. **A host's reload.** (a) A connection that closes is dropped at once
   (its caret and circle with it), for the connections a replica opened
   too (only taken ones had a `close` listener); the people shown are
   those heard from within the liveness window. A MessagePort's close is
   delivered by neither engine on the memory network, so the unit
   harness cannot show it; the `?ws` scenario does. (b) The demo keeps
   the share a tab made in sessionStorage (`keepShare`) and reopens it on
   load (`ShareStorage.reopen`: `openOwnShare` as admin, `followShare`,
   replication with every holder the auth log grants, by key), then goes
   live by `live.auto` once the note is loaded; what the session held
   (the peer's pending suggestion) comes back from its sidecar. Scenario:
   `accept-host-reload-{comment,edit}`, both browsers.
4. **A commenter's caret in its suggestion (Chromium).** A presence
   naming a character of a held change resolves to nothing in the note;
   the caret stayed where it was. Now the op's change is found among the
   held ones (`<counter>@<actor>` against each change's op range) and the
   caret drawn at its group's end. Scenario `accept-carets-comment` fails
   with that taken out, passes with it.
5. **The shared note found by name again**: the same `held().search`.
6. **Two peers' carets.** A session starting, or learning a new grant,
   now connects to every holder it knows whatever the key order; a
   connection from a holder whose grant has not arrived syncs the share
   and connects back; a pair connected both ways keeps the lower key's;
   a holder that comes back (a reload) replaces its old connection.
   Chromium: the second peer draws both carets within 6 s. Firefox: still
   not within 6 s in `accept-neighbours-edit` after the host's failed
   "Create new file" step (open, below).
7. **Status words**: "N peers elsewhere in the share" while connected
   peers are away; "away from the live note" while this editor is. The
   rest recorded in SESSION.md (`settings/s/`, the scope cycle's first
   press, name tags over the line above, the suite's reseeding).

Open: in Firefox, in the long `accept-neighbours-*` run, the host's
title-bar list showed no row (not even "Create new file") within 20 s
while live (the vault's search over OPFS: a fresh page takes 5–7 s to
show the first rows, SESSION.md); the scenario then goes on in the shared
note and its "same name" assertions fail as a consequence, and the second
peer's carets are late in that run.

Gates after the acceptance round: typecheck and build clean; `pnpm
test:run` 1022 passed, 5 expected failures, none failing (node 18);
Firefox `live/` with `sharing`, `palette`, `codeblock-refresh`: 217
passed; codeblock rebuilt (`toolbar-core.ts`: `mayNameFiles`, failures
said); scenarios 40/42: every Chromium one, and every Firefox one but
`accept-neighbours-{comment,edit}` (the open item above: the host's
"Create new file docs/sharing.md" row not shown within 20 s, then the
same-name steps fail as a consequence; in `-edit`, the second peer's
carets late).

## The second acceptance round

Record `71b61f4`; its scenarios (`scenarios/accept2-live-boundary.scenario.mjs`)
committed as this stream's.

1. **A host away came back after ~8 s.** Traced on `?ws` (the peer's
   `people()` sampled each second): `away` was cleared without a message
   from the host on its connection: a second connection to the same key
   (refused or replaced) going cleared the key's `away`. Now only the
   last connection's going clears it, and a peer that said `away` stays
   listed past the liveness window. Test: `peer-files.test.ts` "A host
   away from the note" (32 s, heartbeats flowing); scenario
   `acc2-h-away-long-*`.
2. **A host's reload reverted the peer's last words.** Every write of
   the note while live now records its version in the sidecar's state,
   so a session started again imports the file only when something else
   wrote it since (it took its own last write for a plain edit and
   imported it over the CRDT's newer text). Scenarios `acc2-e-reload-*`,
   `acc2-e2-reload-timing-edit`.
3. **A commenter's caret.** Resolved through the change of the caret's
   own writer that holds the named character (another suggester's never),
   else that writer's latest suggestion by time; drawn over that
   character in the inserted words (the group's changes replayed for its
   place, measured once drawn), at the words' end otherwise. The bar
   after the words took the caret's empty box onto its own line (the
   "by the bar" samples). Scenario `acc2-b-1-comment`: 6/6 samples.
4. **The host's fence typed live keeps its name.** `syncFileAttrs` names
   the node for a file the share does not cover even while live (the body
   stays empty: `forwardUpdate` carries none of it); the peer gets a
   named, empty, read-only fence. H4 asserts the name on both sides.
5. **A newcomer seen at once.** The host, taking a newcomer's live
   connection, says `holder` to the others; one without the grant yet
   syncs and connects at once. The status counts the live note's people.
6. Routed to live-components (not here): a commenter's Enter inside its
   suggestion shows on the host as words glued to the old item.
   `acc2-b-1-comment`'s item count and its arrows check (doc positions
   after that Enter) fail with it.
7. `typeAt` (scenarios/lib.mjs) clicks at its line's start, then End.
   Name tags over the line above: recorded (SESSION.md, design).
8. Carets are drawn again on every session update (a held change that a
   commenter's caret names arrives after its presence): the first peer
   drew a second commenter's caret late now and then (1 of 4 runs), now
   4/4.

Gates: typecheck and build clean; `pnpm test:run` 1023 passed, 5
expected failures, none failing (node 18); Firefox `live/` with
`sharing`, `palette`, `codeblock-refresh` 218 passed (one load flake of
`presence.test.ts` in a run beside the scenarios, 3/3 alone). Scenarios
(both acceptance files and this stream's, 38 a browser): Chromium 37/38
after the redraw fix (`acc2-b-1-comment`: item 6, routed), Firefox
35/38 (`acc2-b-1-comment` likewise; `accept-neighbours-{comment,edit}`:
the host's title-bar list showed no "Create new file" row within 20 s
while live, the open item above; the second peer's carets now pass
there).

## The third acceptance round

Record `5b96fda`; its scenarios (`scenarios/accept3-live-boundary.scenario.mjs`)
committed as this stream's.

**Closed as Firefox's:** the open item of the rounds before (the host's
title-bar list showing no row within 20 s in `accept-neighbours-*` in
Firefox on a disk profile) is Firefox's OPFS slowness, reported and
benchmarked by the maintainer:
<https://bugzilla.mozilla.org/show_bug.cgi?id=2072928>,
<https://bugzilla.mozilla.org/show_bug.cgi?id=2072923>. Not to be fixed in
the vault or the editor; Firefox disk-profile timing gates no item.

1. **Keys and clicks the instant a joined note shows.** Traced with a
   third context (`tmp/fk.mjs`: keydowns and the hold sampled each 100 ms):
   the joiner's note shows before its live document is attached; a
   commenter's is not editable then (the click leaves the focus on the
   body), the session's reading-in moved the caret to the note's end,
   and keys went nowhere or after it. Now `liveByDefault` holds the
   input (`persistence.hold`, the mechanism the chrome stream holds a
   file's creation through, mirrored in `filesystem.ts` with the same
   names: `switching`, `heldKeys`, `hold`, the `switchGuard` plugin;
   plus `heldClick` and caret keys) from the start of live mode until the
   session is ready (6 s at most, never waiting on peers being reached:
   the holders are now connected in parallel), and lets go by typing the
   held keys where the click put the caret, draining until the typing
   pauses 120 ms so the keys typed as the held ones go in keep their
   order. The click's place is kept across the session's reading-in too
   (`keepCaret`, same text). A key typed at the body (no focus yet) after
   a click in the note is held; the flag survives the plugin views being
   rebuilt (it did not, and a key was lost). Scenarios
   `acc3-first-keys-*`; the unit test (`join.test.ts`, "Typing the
   instant a joined note shows") passes with or without the fix in the
   memory network (the window is too short there): the scenario is the
   evidence.
2. **A fence's field offered a joiner the file commands.** The code
   block's field asks the same rule (`CodeblockConfig.mayNameFiles`,
   passed to its toolbar host; the editor gives `share.mayWrite()`): a
   reader or commenter is offered no Create, Save as, Rename or Delete
   in a fence's field, and a row says why ("No file can be named here:
   this share is read or commented on"); a contributor's rename is a
   note edit as before. Tests: `peer-files.test.ts` "A fence's field,
   for a joiner" (both rights).
3. **Rebased onto the chrome stream's landing (`d262c54`).** Conflicts
   and how they were resolved:
   - `extensions/filesystem.ts`: their code-file chain (`writeCode`,
     `refreshCode`) beside my `leave`: both kept (`leave` after it);
     `leave(path)` stays in the load just before the swap (now inside
     their `loadFileNow`), `leave(null)` in `close`. My mirrored hold
     (the last commit) against their landed one: theirs taken whole, my
     additions put on it: `heldClick` (a click in the note while held,
     kept across plugin views being rebuilt), a key at the body after
     such a click held too, caret keys (End, Home, ←, →) held and
     replayed in the note (skipped in a code view), the held click's
     place set before the keys.
   - `live/commands.ts`: their `kind: 'action'` and my `mayGoLive` gate,
     both.
   - codeblock `toolbar-core.ts`: their command-mode rows beside my
     `clearStatus` (both); their create flow (`switchTo`, the hold, the
     "Creating …" line) with my failure handling put in it (a refused
     create is said, "Not created: …", the field back on the file shown,
     nothing opened); their command mode's own "Create new file" now
     follows `mayNameFiles` as the field's rows do.
   - `SESSION.md` and `m3-acceptance.md`: every section kept, theirs
     first.
   - `chrome-end.ts`: their `chromeOutside` taken (mine was the same idea).
4. **A host's reload, again (found after the rebase):** the chrome
   stream's flush as the page goes writes the note once more, and the
   sidecar could not record that version before the page went, so the
   reload imported the file over the peer's last words (1 of 2 runs). The
   sidecar's state now says a session is open (`open`, cleared by
   leaving the note or "Stop editing live"); a session started while it
   says so imports nothing (every write since was this replica's render
   of the CRDT). `acc2-e2-reload-timing-edit`: 4 of 5 after (the one
   failure not traced).
5. The demo driver's test waits for the share's methods (Tiptap installs
   them a tick after construction; "share: not ready" now and then in
   Firefox).

Gates after the rebase (tip below): typecheck and build clean (every
dependency's `dist` rebuilt: config, codeblock, vault); `pnpm test:run`
1086 passed, 5 expected failures, 1 failed under load (`holes.test.ts`
H4, passing alone 4/4; its waits lengthened after); Firefox `live/` with
`sharing`, `palette`, `codeblock-refresh`: 226 passed; codeblock 88,
vault 112. Scenarios, all files (this stream's, the three acceptance
files, live, chrome, links), 148/156: Chromium 75/78, Firefox 73/78.
The failures: `acc2-b-1-comment` and `acc3-b-1-comment` in both (the
commenter's Enter inside a suggestion, routed to live-components);
`accept-neighbours-{comment,edit}` in Firefox (Firefox's OPFS, closed
above); `indicators-place` (the chrome stream's) in both in the full
run, passing alone (Chromium 3/3; Firefox 1 of 2 earlier): not traced,
for the lead (the presence button's detail by Enter after Tab from the
field).
