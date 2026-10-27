# A2, A3. Replicating the version log; the share object

Built by an Opus subagent for the lead, on `wip/a-sync`. The design of
record is the RFC (`src/typescript/markdown-editor/docs/gap-analysis-and-platform-rfc.md`
§3.1, §3.2, §2.3, §16 E5). Where the prototype showed it wrong or short,
the finding and the change are below ("What §3.1 got wrong").

## What was built

- **Storage** (`src/typescript/storage/src/`): tombstones, move records and
  the tie-break in `versions.ts`; `sync/transport.ts` (the transport
  interface and an in-memory `MessageChannel` adapter); `sync/framing.ts`
  (the port protocol over a byte stream, as CBOR frames);
  `sync/protocol.ts` (the sync request kinds, `serveSync`, `sync`);
  `sync/replicate.ts` (`replicate`). Tests: `sync/sync.test.ts`,
  `sync/settle.test.ts` (the tie-break under random orders).
- **Vault** (`src/typescript/vault/src/share/`): `keys.ts` (Ed25519, tier
  derivation, device keys), `auth.ts` (the auth log: grants), `link.ts`
  (the link), `share.ts` (closure, metadata, `createShare`, `openShare`,
  `joinShare`, `replicateShare`, `followShare`, `importShare`). Tests:
  `share/share.test.ts`. `Vault.rename` now moves the file inside the
  log's move.

## The transport interface

```ts
interface Connection extends PortLike { readonly remote: string; readonly channel: string }
interface Transport {
    readonly identity: string          // the device key
    readonly address: string           // how others reach it: memory:alice, iroh:<id>;relay=<url>
    connect(address: string, channel?: string): Promise<Connection>
    accept(channel?: string): AsyncIterable<Connection>
    close(): void
}
```

Why this shape:

- A connection *is* a `PortLike`, so `peer()` and everything over it run
  unchanged on any transport. The remote's identity is on the connection
  because every adapter learns it before handing the connection over
  (iroh: the QUIC handshake proves the endpoint id; a `MessageChannel`:
  the network knows; WebRTC: the certificate fingerprint the signalling
  bound to a key).
- `accept()` is an async iterable because that is iroh's `Endpoint::accept`
  loop exactly, and an `onAccept` callback can be built from it but not
  the other way without buffering rules.
- `address` was added to the brief's shape: a share link's `peer=` entries
  are addresses, and a replica making a link must name itself.
- **Channels.** A connection is opened on a channel (a share's is
  `ezco/share/<id>`), and `accept(channel)` hears only that channel's, so
  one endpoint serves several shares. iroh carries it as the ALPN's suffix
  (`ezco/sync/0/<channel>`); a byte stream with nothing like an ALPN would
  send it as its first frame.
- **Bytes.** iroh gives a bidirectional byte stream per connection, so the
  structured messages are framed: a four-byte big-endian length, then the
  message as CBOR (`src/cbor.ts`, already the snapshot codec; bytes travel
  raw, not base64). `framedPort(stream)` turns any `{ write, readable,
  close }` into a `PortLike`; `MessagePort` keeps structured clone (no
  framing). Tested with frames split across seven-byte chunks. Ports cannot
  cross a byte stream; no sync request sends one.
- **Limits.** A frame is at most 4 MiB (the reader hangs up on a larger
  length without buffering it); arriving chunks are kept as they came and
  copied once, into the frame, when it is whole; writes go one after
  another, and `PortLike.ready()` (new, optional) holds a streaming
  handler between values while more than 1 MiB is queued, which is the
  backpressure for `sync.objects`. A file's bytes travel in 1 MiB chunks,
  so a file of any size syncs (tested over 4 MiB).
- `memoryNetwork()` holds transports by identity; `messageChannelTransport(a,
  b)` is a pair from one. `connect` to a closed or unknown identity rejects
  with `ECONNREFUSED`.

## The protocol's request kinds

Served on every port by `serveSync(log, port, options)`, named `sync.*` so
they coexist with the VFS's and the share's kinds on one port.

| Kind | Arguments | Answer | Purpose |
|---|---|---|---|
| `sync.summary` | scope, prefixes | one node per prefix: its digest, and either its paths' digests (16 or fewer) or each child's digest | find the differing paths down a tree of paths bucketed by `blake3(path)`, 16 ways a level; what both have costs one round trip |
| `sync.ids` | scope, paths | the exchanged version ids per path | what the other side has |
| `sync.records` | scope, ids per path | the version records | what this side lacks |
| `sync.objects` | hashes | a stream of `[hash, chunk index, chunk count, bytes]`, 1 MiB a chunk | the bytes; only bytes of records this session sent are served |
| `sync.pull` | scope | the other side's `PullReport` | "now pull from me": makes `sync` symmetric over one port |
| `share.hello` | auth records | refusals | a holder presents its grant (and every record it has); the only request a share answers before that |
| `share.meta` | | the signed metadata | a joiner bootstraps from a peer |
| `share.auth.ids` / `.get` | ids | ids, records | the auth log, pulled before the version log in each exchange (`beforeSync`) |

A pull fetches bytes a group of 32 paths at a time and applies each group
as it arrives, so a pull cut off midway leaves every path either as it was
or settled. Each side has its own scope (`paths`, exact or `folder/`),
applied to what it answers and what it accepts, intersected with the
initiator's. `offer(version, path)` hides versions from the other side
entirely (the vault following a share offers nothing from before it was
shared). `authorize(remote)` gates every request but those in `open`.

A pull trusts no answer to keep to its question: records are kept only for
the paths and ids it asked for and within its scope, bytes only for the
hashes it asked for (and checked against them), and nothing is ever written
to a hidden path (`.vault/…`, any dot-folder: `put`, `apply` and `move`
refuse them). A replica's version must be well formed before any of it is
used (every id and hash 64 hex digits, since ids name files; a forged id is
refused and not remembered), a move may not name a hidden path as `movedTo`
or `from` (nor may a replica's move be adopted into one), and an object's
chunks may not exceed the count or the size its versions declare. Tested
against a peer answering with extra paths, `.vault/` paths, unasked
versions, unasked bytes, lying digests, a path-traversing id, a move into
`.vault/auth/`, and oversized chunks.

`sync(log, port)` is pull then `sync.pull`, then the port closed.
`replicate(log, transport, { peers })` serves every accepted connection,
connects to `peers` (one that does not answer is reported and skipped),
and syncs with every connected replica on connect and on every log change
(writes, applied versions, and file changes the VFS watch reports, which
it turns into versions with `head`; a file the watch saw go is recorded as
deleted only once it has stayed gone for `confirmDelete`, 500 ms), gathered
over 20 ms, never two exchanges at once with one replica. A replica forwards what it applied by
syncing it on to the others; what it refused is never in its log, so never
offered.

## What the log gained

All in `FileVersion`, all optional, so old records read as they are:

| Field | Meaning |
|---|---|
| `deleted: true` | a tombstone: `remove` (or a delete the watch confirmed), a move's old path, a log a move replaced |
| `from` | a move record: the version at the new path, same bytes, parent the moved head |
| `movedTo` | on a move's tombstone: where the file went |
| `derived: true` | a conflict copy's record, which every replica derives alike; unsigned, in `<id>.local.json`, never exchanged |

- **Ids.** `versionId` is the old formula for a plain version
  (`ezco-version`, content, path, parents), so an old log's ids are
  unchanged (tested: a log written the old way by hand opens and syncs);
  the new kinds append a tagged line each. The id still covers neither
  time nor author, so two replicas writing the same bytes on the same
  parent make the same version (what §3.2's live mode relies on).
- **The tie-break** (`settleVersions`, exported) is a pure function of a
  path's versions: from the roots down, at each fork the children are
  taken by id, lowest first, and the first whose branch ends in a live
  version wins (the lowest outright when every branch ends in a delete);
  the file is the leaf that walk reaches. Every other branch at every
  fork, if it ends in different live bytes, is kept as a conflict copy
  named by the id of its first version alone, `plan (conflict
  a1b2c3).md`, and brought up to the leaf that branch ends in. A copy the
  graph no longer calls for (its branch won, ended in a delete, came to
  the winner's bytes) is removed, unless someone has edited it, when it is
  theirs. A path is settled after every apply, move and delete (a delete
  can hand the file to a branch that lost to the one deleted). Tested:
  the Alice, Bob, Carol order from the review, 40 seeded four-replica
  trials of random writes, deletes, moves and exchanges in the suite (400
  run once by hand, `TRIALS=400`), a three-way delete, edit and move in
  three orders, and copy names across two time zones.
- **A missing file is not a delete.** `head` takes a changed file for a
  version but never a missing one for a tombstone; only `remove` records
  one (and `replicate`, for a delete its watch saw that stayed for
  `confirmDelete`). A file written where one was deleted follows the
  tombstone; one written where the head's file merely went missing
  follows the head.
- **Moves.** `move(from, to, { rename })` makes and admits every record
  first (a refused move throws and changes nothing), then `rename` moves
  the file inside the log's locks on both paths (if it fails nothing
  changed), then the records move, the move record is written at `to` (its
  head) and the tombstone at `from`. A write on the version before the move is still
  current (`put` follows move records back), and `history` leaves move
  records out. A replica applying the tombstone moves its file and log when
  its file is the one that moved and nothing is at `to`; otherwise (it
  edited the file meanwhile) the edit stays at the old path, and the moved
  file arrives at the new one.
- **Applying** (`VersionLog.apply(path, versions, objects)`) is `put`'s
  discipline for a replica's versions: under the path's lock, after
  observing the file, each version checked (id, bytes, signature by the
  log's `verifier`, `requireSignatures`, the log's `admit`), a version
  following a refused one refused too (a refusal is remembered in
  `.vault/refused/<id>` until the version is admitted, so a child arriving
  in a later exchange is held with it), then the path settled and the file
  written. The stored-then-settled step is journalled
  (`.vault/settling/`), and a log settles what a crash left there when it
  next opens. `admit(version, at)` is asked of the log's own writes as
  well, which throw `RefusedError` (`EACCES`). `requireSignatures` without
  a `verifier` throws at construction; without a verifier, signatures are
  not checked, and a signed version is trusted as an unsigned one is.
- **Layout.** Unchanged: `.vault/versions/<path>/<id>.json` and `HEAD`,
  `.vault/objects/`; `HEAD` is absent when the head is a tombstone. New
  beside them: `COPIES` in a path's log (the copies it made),
  `.vault/refused/`, `.vault/settling/`. One existing test changed by
  decision: a file written where one was removed now follows the
  tombstone rather than starting a history of its own.

## The share store

```
notes/plan.md, diagram.png, …   the closure, at the vault's paths
.vault/versions/, objects/      the share's own log (its first versions are the vault's records)
.vault/share.json               the metadata, signed by the share key
.vault/auth/<id>.json           the auth log
```

and in the sharer's vault, `.vault/shares/<id>.json` (the metadata) and
the admin secret, from which links are made (`openOwnShare`), in a
`KeyStore` (`get`, `set`, `delete`): the host's where it has one, else
`fileKeyStore(vault.fs)`, `.vault/keys/share-<id>`, which storage's
`takeSnapshot` always leaves out.

The metadata: `v`, `id` (the share key's public half), `creator`,
`created`, `title`, `entry`, `scope`, `history`, `comments`, `paths` (what
replicates: the files, and `comments/<entry name>/` so new comments join),
`tiers` (each tier's public key), `rights`, `expiry`, `files` (per path the
vault version taken, and with history every version copied), `signature`
over the canonical JSON of the rest.

The closure: the entry, everything it embeds (`![[…]]`, images), what
those embed in turn; the comment documents about it (sources under
`comments/` of `vault.comments.about`, and the entry's comment folder);
the notes it links to only with `scope: 'linked'`; the vault only with
`scope: 'all'`.

## Keys

`@noble/curves` (1.9.7) for Ed25519: audited, synchronous, and on the
`@noble/hashes` 1.8 storage already uses, so nothing is duplicated.
`@noble/ed25519` was weighed: smaller, but it needs SHA-512 wired in by a
global setter (or runs asynchronously over WebCrypto). `@noble/hashes` is
now a direct dependency of the vault (it was only storage's).

```
admin seed (random) ─────────────── public half = the share id
  │ blake3(seed ‖ "ezco/share/contribute")
  ▼
contribute seed ── w= in a link ── may write anything
  │ blake3(seed ‖ "ezco/share/comment")
  ▼
comment seed ───── c= ──────────── may write under comments/
  │ blake3(seed ‖ "ezco/share/read")
  ▼
read seed ──────── r= ──────────── may receive
```

Each seed is an Ed25519 key of its own; every public half is in the
metadata. Keys and secrets are written base64url (43 characters).

## Grants and the auth log

```ts
interface GrantRecord {
    kind: 'grant'; id; prev; issuer; subject; role; scope?; name?; expiry?; time; signature
}
```

`id` is blake3 over the canonical JSON without `id` and `signature`; the
issuer signs `id`. A grant verifies if its issuer is a tier key whose tier
covers the role, or a device an admin grant names (records are added to a
fixed point, so order does not matter), and the signature checks. On
joining, a holder issues themselves a grant with their tier key; the
sharer's device gets an admin grant signed by the share key. `prev` is the
head the issuer saw (the lowest-id record nothing follows), making the
records a hash chain for what comes next: a `revocation` record joins the
`AuthRecord` union, and a version is then judged at the auth position its
author saw (§3.2). `scope` is refused until it is enforced.

The policy is the share log's `admit` (the storage hook, a function in the
log's options, not a wrapper class): a version must be listed in the
metadata (the files as taken), or signed by a device with an unexpired
grant whose role covers both the path it was written at and the path it
lands in (`comment` for `comments/…`, `contribute` for anything else), and
the share must not have expired.

`prev` must name a record this replica has; a record whose `prev` has not
arrived waits for it (records are added to a fixed point), and one whose
`prev` never arrives is not taken. A revocation will rely on that: it is
judged against the chain before it.

**Who may read.** A share answers a connection only once the key at its
other end (the transport's `remote`, which iroh proves) holds a grant of
`read` or more that this replica has verified. The connecting side
presents it with `share.hello`, the one request answered before; a joiner
makes its grant from the link's secret alone (it does not need the
metadata to sign one), presents it, and only then asks for the metadata.
A grant replayed by another key does not open anything. So holding a link
is what lets anyone read, and a replica serving a share serves it only to
holders. (Revoking a link is still "make a new share": the old link's
grants stay valid on the old share.)

**When a grant is judged.** At arrival, by the receiving replica's auth log
and clock, not at the version's causal position. So replicas can split:
one that has seen a grant's expiry pass refuses a version another took
earlier, and the version then sits on one replica and not the other (each
keeps offering it; the refuser keeps refusing it). Within E5 that only
happens around an expiry. E6 (live mode, §3.2) needs the causal position
(each change naming the auth head its author saw) before revocations can
be added.

## Numbers

`sync.test.ts`, "What a sync costs" (Node, memory stores, a `MessageChannel`
counted in both directions, bytes as the CBOR a byte transport would carry;
notes of about 500 bytes):

| Exchange | Messages | Bytes |
|---|---|---|
| first sync of a 200-file vault | 228 | 246,802 |
| one file changed after | 15 | 4,478 |
| nothing changed | 6 | 2,532 |

(`PRINT_SYNC_COSTS=1 vitest run src/sync/sync.test.ts -t costs`.) The index
each side compares is kept per log between exchanges and only a changed
path is read again; before, every exchange listed every path.

The first sync is 200 object messages (about 100 KB of note bytes) plus
28 others; the rest of the bytes are the records and the id lists, mostly
64-character hex ids. "Nothing changed" is two summaries (one each way)
of 16 child digests each; sending the root digest first would cut it to
a few hundred bytes.

## What §3.1 got wrong, and what changed

1. **The tie-break is per fork, and a delete never beats an edit.** The
   first version compared leaves and closed losers with records each
   replica kept to itself, so the result depended on the order versions
   arrived in (the review reproduced Alice, Bob and Carol diverging). Now
   the RFC's rule, at each parent the lowest-id child branch wins, is
   applied as a pure function of the graph, preferring a branch that ends
   in a live version. Copies are a pure function of the graph too (made,
   updated and removed as it says).
2. **A move record as a new version breaks writers.** The editor holds the
   head id across a rename; a move version made its next save stale. `put`
   treats a base the head only moved from as current, and `history` leaves
   move records out.
3. **Copy names cannot carry who and when.** The review asked for `plan
   (alice, 2026-09-23 12.04 a1b2c3).md`: UTC time, the author, the id
   prefix. The 400-trial run found that this is not a function of the
   version: a version's author and time are not covered by its id (so that
   two writers of the same bytes on the same parent make the same version,
   which §3.2 relies on), so two replicas that made the same version, the
   same move most often, hold one id with two authors and name its copy
   two ways. A replicated copy is therefore named by the id alone, `plan
   (conflict a1b2c3).md`. A copy made locally for a stale `put` (never
   replicated as a derived copy, an ordinary authored file) keeps the
   human shape, in UTC, with the id prefix: `plan (alice, 2026-09-23 12.04
   a1b2c3).md`. If the author should be in replicated names, the id would
   have to cover it, which ends coinciding versions in live mode.
4. **"A collaborator's write that crosses their own lands as a conflict
   copy"** holds only half the time: with the id tie-break, the sharer's
   own edit is as likely to be the loser, kept in the copy. Choosing the
   local side would make replicas disagree. Left as is.
5. **Follow needs the vault's log to sign as the share's device**
   (`Vault.open(fs, { versions: { signer: device.signer } })`). An unsigned
   vault's edits are refused by the share and reported.
6. **Union per path duplicates records across a move.** A replica that
   still has a file's records at its old path sends them back there, so
   after a sync both paths' logs hold them (the old one ending in the move's
   tombstone), and a conflict in the moved history can be kept twice, once
   per path. Harmless, and what makes moves converge without a coordinator.
7. **Grants are judged at arrival** (above), not at a causal position.
8. **"Comment files"** is read as the editor's convention: paths under
   `comments/`.
9. **Reading needs a grant.** §3.1 says nothing of who a replica answers;
   unguarded, anyone reaching a holder read the whole share. Gated as
   above.

## Out of scope

The iroh adapter and `src/rust/iroh-web`, WebRTC, the editor's share UI
and status line, the notes page, live mode (Automerge, suggestions,
authorship), revocations, scoped grants, attachment blobs (an object
travels in 1 MiB chunks, but the whole of it is held in memory on both
sides), presence.

## Open questions for the lead

- A share replicates only its own paths (the files taken and the entry's
  comment folder), as decided; so a note a collaborator adds stays on
  their replica. Should the share's paths grow (an admin record adding a
  path, or a folder in the scope)?
- A record placed in a path's log is checked against both its own path and
  the landing path; a contributor moving a comment into `notes/` makes the
  commenter's earlier versions there unacceptable to peers (refused,
  reported). Probably right; maybe a move by a contributor should vouch for
  them.
- `joinShare` trusts the first peer whose metadata verifies under the share
  id; it cannot tell a stale copy of the metadata from a current one (there
  is only one, unchanging, today).
- The log index is kept per `VersionLog` and hears only that instance's
  changes: a second instance over the same store (another tab) is not
  heard until this one's next change. Fine while one tab replicates.
