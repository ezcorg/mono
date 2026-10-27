# A5. Sharing and live mode, the editor's half

Built on `wip/a5-live`, over the sync layer (A2/A3: storage's transport
and replication, the vault's shares) and the live session (A1:
`live/sync-plugin.ts` over the Automerge adapter). Design of record: the
RFC §3.1 and §3.2.

## What a host gives, what a person sees

```ts
const editor = createEditor({
    element,
    fs: { fs: vault.fs, filepath: 'notes/plan.md', autoSave: true },
    versions: vault.versions,          // the vault's log, signing as `device`
    share: { vault, store: (id) => browserVfs(`share-${id}`), device, transport },
    live: { pause: 750 },              // optional: implied by `share`
    frontMatter: { assignId: () => newNoteId() },
})
```

- **Share this note…** (palette): a keyboard-first dialog in the context
  menu's surface (↑/↓ choose, Tab between the groups, Enter makes the
  share, Esc closes): *What* (this note, with the notes it links to, the
  whole vault) and *Who may* (read, comment and suggest, edit). Enter
  calls the vault's `createShare`, shows the link selected for copying
  (`shareLink`, this device's transport address the peer, `open=` the
  note) and starts `replicateShare`. **Open share link…** (or
  `editor.storage.share.open(link)`) joins through `joinShare` into
  `store(id)`, waits for the entry to arrive, and opens it in the editor
  (its filesystem and version log become the share's), unless the host's
  `open(share, path)` puts it elsewhere. The comments' author defaults to
  the device key's start when the host names none.
- **The status line** (`live/status.ts`): one muted line in the chrome's
  face at the note's foot, shown only while a share is open (`share.status:
  true` for always): "waiting for a peer", "synced with 2 peers · 12 s
  ago", and in live mode "live · verified to b9ccdf87" or "provenance
  broken: a change by KhQ5O1Ek without a grant".
- **Edit live / Stop editing live** (palette): the note as an Automerge
  document shared with the share's holders (below). **Show who wrote what**
  toggles `live.showAuthors`: a tint per writer (six hues from the theme's
  own colours, by key), a card on hover with the writer's name (the
  grant's `name`, else the key's start) and the time.
- **Suggestions**: a commenter's change, held beside the document, is
  shown in the note: what it deletes struck in the danger colour, what it
  inserts tinted in the comments' colour, and, for a contributor, a bar
  "Suggested by … Accept Reject" (↓ from the end of its paragraph reaches
  it, ←/→ between the buttons, ↑ or Esc back, Enter presses). The commenter
  sees their own text marked pending until a contributor's change takes it.
- **Presence**: each live peer's caret as a 2px bar in its writer's hue
  with a name tag (`live.presence`, on by default; `live: { presence:
  false }` turns it off for the host).

Shots, light and dark at 1400 and 1000 wide, in `shots/`:
`a5-dialog-*`, `a5-status-*`, `a5-tint-*`, `a5-suggestion-*`,
`a5-presence-*` (taken by `live/shots.test.ts` with `A5_SHOTS=1`). Looked
at: the dialog stands centred over the note's top in both themes, its
checks on the chosen rows; the status line sits under the last paragraph
in the note's column; the tints read on both surfaces; the suggestion's
bar wraps under the paragraph at 1000; a caret's tag sits above its line.

## Live mode, how it is built (`live/live.ts`)

- **The note's id** is its front matter `id:` (given one through the
  host's `assignId` when missing; without either, `path:<path>`): the
  live envelope's `doc`, and the sidecar's folder.
- **The sidecar**: `.vault/live/<id>/` in the share's store (the vault's
  without a share): each change as `<hash>.change` and its signature as
  `<hash>.sig` (hex), written as the session holds each (local, a peer's,
  a suggestion) and read back on re-entry, where they are verified like a
  peer's. Re-entry goes on from them: history and authorship kept.
- **Starting**: from the sidecar when there is one; else the sharer makes
  the document from the note, and a joiner waits for a live peer
  (read-only until it arrives).
- **Peers**: a connection on the share's *live channel*
  (`ezco/live/<share id>`) on the share's transport, beside its sync
  channel. Not the sync's own connection: storage's `peer()` owns every
  message of a connection it serves, and a channel of its own keeps the two
  protocols apart while sharing the transport (iroh: another ALPN suffix).
  Every holder known is a peer (the link's `peer=` entries, the replicas the
  share syncs with, every key the auth log grants), so the peers stay
  joined when the sharer leaves; the lower device key opens the connection,
  so a pair has one; a connection is taken only from a key the share's auth
  log has a grant of `read` or more for, and one refused is told so (`bye`)
  before it is closed. One reader per transport and channel accepts them for
  the page (storage's contract), handing them to the live note of that
  share, or saying goodbye when there is none. Every 10 s a heartbeat sends
  the heads again (which also asks again for anything lost) and syncs the
  share (which brings the grants of holders not met yet).
- **Liveness**: a peer is live once it has been heard from (a heads, a
  change, a heartbeat) in the last 30 s, not merely connected: a
  `MessagePort` whose other end left is still open in Chromium.
- **Judging a change** (`shareVerify`): the signature checked under the
  author's device key (hex author ↔ base64url key); the change's message
  names `auth:<head> grant:<id>` (the auth head its author saw, §3.2, and
  the grant they write under, which must be the author's own); until this
  replica has both records the change *waits* (judged again whenever an auth
  record arrives); then the best role this replica has seen granted the
  author (grants issued by the change's time, a minute of clock skew
  allowed; expiry by *this replica's* clock, so a backdated change does not
  pass an expired grant): `contribute` or more applies, `comment` holds it
  as a **suggestion**, `read` or none refuses it (never applied, never
  forwarded; the status line says "a change by X who may not edit was
  refused" or "provenance broken: a change by X without a grant"). This
  ends "verified means self-signed"; it is not yet "judged at its causal
  position" (below).
- **Suggestions** (sync-plugin): held beside the document, forwarded
  unapplied (so whoever may accept sees them: a deliberate deviation from
  §3.2's "forward only what they applied", for the one kind of change whose
  point is to be seen before it is applied), kept in the sidecar, and a
  suggestion dropped here stays dropped across leaving and coming back. `acceptSuggestion`
  applies it and makes an empty change of this replica's depending on it
  (its heads); a replica receiving a contributor's change whose missing
  dependencies are held suggestions applies them first, so the rule is
  §3.2's sentence: a commenter's change is in the document iff a
  contributor's change depends on it, and the suggester's characters stay
  the suggester's (`authorAt`). `rejectSuggestion` drops it here (kept: an
  acceptance elsewhere still brings it in). What a suggestion would do is
  read from a fork (`suggested(hash)`).
- **One writer of the file**: among this replica and the live peers, those
  who may edit (`contribute`); the sharer if it is one of them, else the
  lowest device key. A commenter or reader is never the writer, and the
  others' saves are refused by `canSave` (filesystem.ts); while live a file
  arriving is not taken back in (`refresh` stands aside), so the owner's
  write never returns as an edit. Tested: two editors, no conflict copy in
  the vault; three contributors, the sharer leaves, the other two converge
  and exactly one of them writes.
- **Re-entry after a plain edit**: leaving live mode keeps the file's
  version (the log's head) in the sidecar (`state.json`); coming back, when
  the file's head differs from it and the file's text differs from the
  CRDT's, the file is imported as a local change by diff (§3.2), its message
  `import:<version>`, attributed to the importing device, before the note is
  shown or written. A plain edit is no longer lost and no longer overwritten
  by the stale render.
- **Readers**: a read link's holder's live editor takes no typing
  (`editable` false) and its status line says "read only".
- **Fences named by a file** read and write no file while live (the
  session sets `liveSession.live`, codeblock.ts reads it), and "Edit live"
  redraws the code blocks so open ones stop too.
- **Presence**: on a selection change (at most every 100 ms, after a pause
  writes the CRDT, and again every 10 s so an idle peer's caret stays), an
  ephemeral `{ t: 'presence', key, name,
  cursor }` on the live channel; the cursor is an Automerge cursor (the
  character before the caret), stable as the text changes. Drawn only for
  a key with a grant, and only when the key is the one the transport proved
  at the other end of the connection; removed on `{ t: 'bye' }` (sent on Stop editing
  live: Chromium delivers no `close` for a `MessagePort`) or after 30 s of
  silence.

The session (`sync-plugin.ts`) gained, for this: verdicts (`true`,
`'suggestion'`, `'wait'`, `false`) from `Verify`, held suggestions,
`retry()`, `onChange`/`onUpdate`/`onEphemeral`, `sendEphemeral`, `peers()`,
`cursorAt`/`positionOf`, `pendingOwn()`, `ancestorsOf()`, and a bare
`plugin` for an editor whose schema has `AutomergeSchema` already.

## Tests

`live/live.test.ts`, 17, browser (the 9 below, and the review's 8 above), through the editor's options (people:
`src/test/live/people.ts`: a vault, a device key, a transport on one
memory network, an editor each):

1. The share dialog by keyboard from the palette (⇧⌘P, the name, Enter;
   ↓/↑, Tab, Enter): the chrome's surface at 13px, the link's shape
   (`v=1`, the share id, `edit`, `peer=memory:<alice>`, `open=`), selected;
   Bob opens it from his palette's "Open share link…" and the note arrives
   whole.
2. The status line: "waiting for a peer" at the note's foot, then "synced
   with 1 peer · N s ago" on both sides; nothing in an editor with nothing
   shared; comments written as the device key.
3. Two editors live: concurrent edits in two paragraphs converge, every
   character attributed (`authorAt` through `liveOf(editor).session`),
   "live · verified to …", the sharer the owner, the file written with both
   edits, no conflict copy.
4. A commenter's change held as a suggestion on Alice and Bob (not in
   their documents), shown as an insertion with Accept/Reject to Alice,
   pending to Carol; Alice accepts by ↓ and Enter; in Alice's and Bob's
   documents, still Carol's; no longer pending to Carol.
5. Reject from the bar: dropped, the note unchanged.
6. A change by a key without a grant and an unsigned one, sent straight
   into Alice's session: refused, the status line's "provenance broken: a
   change by <key> without a grant", in neither Bob's nor Carol's.
7. Presence: Bob's caret drawn in Alice's note after "First" (within 4 px
   of where the text is), his hue and name, 2px; gone when Bob stops.
8. The tint from the palette's "Show who wrote what": each writer's spans,
   their hue, a background that is not transparent; the hover card with
   the name; off again.
9. Leaving and coming back: the sidecar has every change and signature;
   re-entry goes on with them, Bob's text still Bob's.

`visible.test.ts` gained a case: the dialog, a chosen row, the status
line, a suggestion's bar and insertion, a peer's caret and tag, a writer's
tint and card, each with a box, painted and holding something.
`sync-plugin.test.ts` (68) and the bake-off's (45) still pass. The whole
suite (after the review's fixes): 758 passed, 10 expected failures, 127
skipped; typecheck and build green. Vault and storage are untouched.

A finding on the way: an editor's last save runs as it is destroyed, when
its extensions' storage is gone, so a gate read from `editor.storage` at
save time passed and a commenter's editor wrote the note (refused by the
share's log). The filesystem now takes live mode's gate at creation, and
live mode its persistence; a reader's or commenter's editor of a share
never writes its note (`unsavable()`: `role`, `owner`, `schema`).

## What the review changed

Each with its test in `live/live.test.ts` (17 now):

- Re-entry imports an edit made to the file meanwhile (above), instead of
  showing the sidecar's stale render and writing it over the file.
- One writer wherever the sharer goes: liveness by having been heard from,
  writers among contributors only, every holder a live peer (not only the
  sharer), a `bye` from the acceptor before it closes a connection it
  refuses.
- Expiry by the receiver's clock; the `grant:` a change names must be the
  author's; a reader's change is refused with "who may not edit".
- A reader's live editor is read-only, and says so.
- One acceptor per transport and channel, handed to whichever live note of
  that share is open, ended (goodbye to every comer) when it stops.
- The cheap parts of the rest: presence every 10 s and only for the key the
  connection proved; dropped suggestions kept in the sidecar; the writers'
  hues no longer the comments' or the danger colour (which suggestions
  use); the dialog's default right is read, and "Share this note…" reuses
  the share open for the same note and scope (a new link, not a new share);
  the status line says "just now", "a minute ago", "N min ago" (redrawn
  every 15 s), and "verified to …" only when nothing waits or is pending
  ("2 changes waiting", "1 suggestion pending"); held changes are judged
  again when an auth record arrives, not on a ticker; at most 200 held from
  one writer.
- Tests added: the writer leaving, re-entry after a plain edit, a
  late-arriving auth record, expiry by the receiver's clock, a reader
  typing, Escape from the dialog, `live` without `share`, forwarding through
  a third peer.

## What is left

1. **The causal position.** A change is judged by "the best role this
   replica has seen granted, judged when both records are present", not
   at its causal position: the vault's auth log is a forest (a joiner's
   self-issued grant names `prev: null`, as it is made before the joiner
   has the log), so the head a change names cannot be walked to the
   author's grant. The smallest fix, for the next round: `joinShare` sets
   the joiner's grant's `prev` to the auth head it joined at (the head
   travelling in the metadata reply, the grant issued after it), then
   `shareVerify` takes the role only from records reachable from the
   change's named head, and refuses a named head older than the heads of the
   change's Automerge dependencies' own named heads. Not in this round: a
   vault change with a re-join of every holder's grant.

## Untested, or not done

- iroh, or any transport but the memory network; reconnection after a
  peer goes; a share whose sharer is offline (joiners wait, read-only).
- Revocations (the vault has none yet): a grant only grows, so "the role
  at the change's position" is "the grants issued by its time".
- A suggestion that touches two places is shown as one span over both
  (one diff range against the fork); a suggestion's deletion with nothing
  inserted shows only its strike.
- Undo across a peer's edit; concurrent structural edits of one block.
- The tint and the suggestions are redrawn whole on each session update:
  fine for a note, not measured on a long one.
- A joined share opened in the same editor replaces its filesystem; going
  back to the vault's note is a host's affair (`open` puts it elsewhere).
- The demo does not wire `share` (the shots come from the test harness).

## Decided

- Any contributor may start the live document (today the sharer does, or a
  replica with a sidecar; the root conflict of two starting at once is
  already resolved by the session): yes; to build.
- A name in the self-issued grant: yes, optional and unverified (a
  holder's own word); to build in the vault's `joinShare`.

## Open questions for the lead

- The auth log's roots: a joiner's self-issued grant names `prev: null`,
  so the log is a forest and "the auth head a change names" cannot be
  walked to the author's grant. The editor carries the grant's id beside
  the head and orders by time. A joiner's grant naming the head it joined
  at (the vault's `joinShare`) would make the judgement causal; a vault
  change, not made here.
