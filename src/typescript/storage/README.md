# `@joinezco/storage`

Folders of files behind one environment-agnostic contract: the filesystem
every environment implements, implementations of it, a filesystem over a
message port, snapshots, file operations, and a per-file version log. No
Markdown (that is [`@joinezco/vault`](../vault)), and no DOM outside
`/browser`: the editor, the code block, the vault and every host depend on
it.

The files are the truth. Their version log replicates between stores
(`sync`, `replicate`); the files follow it.

## The contracts

- `VfsInterface`: text and bytes, directories, stat, rename, watch. Paths
  are vault-relative with `/` separators. Optional: `rmdir` (an empty
  folder) and `batch(writes)`, several writes (`write`, `mkdir`, `unlink`,
  `rmdir` records, plain data so a batch crosses a port whole) as one
  commit where the store has transactions (IndexedDB: all or nothing) and
  in order elsewhere. Callers write through `applyBatch(fs, writes)`,
  which falls back to the single calls: a snapshot's restore (500 files a
  batch), a version log's append (the file, its object, the version and
  the head), a created file and its folder (a new comment's document), an
  archive's import, a vault cleared.
- `FileOperations`: create, mkdir, rename, remove, the way a host means them
  (`pathTaken` tells a rename's destination from its source on a disk that
  ignores case). `fileOperations(fs)` is the plain kind over any VFS; a
  `Vault`'s keeps links.
- `FileSearch`: files by path and name, notes by their text, with the line
  and a snippet of a text match. The vault implements it; so can a daemon.

## Implementations

| | |
|---|---|
| `memoryVfs(files?)` | in memory, with watch: tests, scratch vaults |
| `nodeVfs(root)` (`@joinezco/storage/node`) | Node's `fs`, jailed to `root` |
| `browserVfs(name, { snapshot?, backend? })` (`@joinezco/storage/browser`) | a vault in the origin's IndexedDB or OPFS (below), shared by every tab and worker of the origin |
| `opfsVfs(dir)` (`/browser`) | one OPFS directory, on the current thread |
| `idbVfs(db)` (`/browser`) | one IndexedDB database (`openIdbVault(name)`), on the current thread |
| `remoteVfs(port)` / `serveVfs(fs, port)` | any of these on the other side of a `MessagePort` |
| elsewhere | Tauri (eznote), the icanhaz daemon (icanhaz-web) |

Every one is held to one contract, `src/testing/conformance.ts`: in Node
for memory, Node and remote; in Chromium and Firefox for the OPFS,
IndexedDB and the workers with each store forced.

## In the browser

`browserVfs` keeps the files off the main thread. Each page talks to one
shared worker per origin (the broker); the broker keeps the files in a
dedicated worker a page lends it, because only a dedicated worker gets
synchronous OPFS access and Chromium lets no shared worker start one. So
every tab reads and writes through the same store, and each one's `watch`
hears the others' writes. Pages hold a Web Lock for as long as they live:
when the page lending the store closes, the broker asks another page for
one and carries on (calls that are safe to repeat are repeated, watches
resume). `connect()` hands a worker a port of its own to the same vault;
codeblock's language server reads the editor's files that way
(`vfsPort(fs)` gives a port for any filesystem, serving it from the
current thread when it is not already remote).

Consumers serve storage's built files as they are (Vite: leave it out of
`optimizeDeps`), since the workers are found beside `browser/index.js`.

### Which store: IndexedDB in Firefox, the OPFS elsewhere

`browserVfs(name, { backend })` takes `'indexeddb'`, `'opfs'` or `'auto'`;
unset, the choice kept by `setBackendPreference` (this origin's
localStorage), else `auto`. The rule for `auto` (`browser/backends.ts`):

- **Firefox (Gecko): IndexedDB.** Firefox's OPFS commits its metadata
  database with about 21 fsyncs per file created, opened, closed or
  deleted (Mozilla bugs 2072928 and 2072923, the maintainer's). On this
  machine's encrypted disk (an fsync ~22 ms) that is 110-150 ms a file
  through this package (`bench/vfs-bench.mjs`), and a vault is many small
  files: the demo's first open took 87 s and its first title-bar search
  19 s. An IndexedDB transaction there costs ~0.1-0.4 ms a file, and a
  batch of 2,000 ~0.1 ms a file (the demo opens in 1.5 s, searches in
  milliseconds). The m3-idb note has the numbers.
- **Chromium and WebKit: the OPFS**, about a millisecond a file, the store
  the rest of this package was built on.
- Where the preferred store is missing, the other; where both are, memory.

`indexeddb` keeps a vault in one database (`ezco-storage:<name>`), one
object store keyed by the normalized path (each record a file's bytes as
they are, or a folder) with a `[parent, kind]` index that lists a folder
without reading any file's bytes. It keeps the OPFS backend's semantics:
a write replaces the file whole, modification times move, a watch hears
this instance's writes (the store worker is a vault's one owner for the
origin), and IndexedDB's ordering of read-write transactions serializes
writes to a path as the OPFS backend's `Locks` do. It runs in the store
worker, where the OPFS backend runs.

The same name in each store is a vault of its own; nothing moves a vault
from one store to the other (the maintainer: there are no users to
migrate). Switching is a recipe on the vault's archive:

### Switching stores: export, clear, switch, reload, import

1. **Export vault** (the editor's Commands, or `exportVault(fs)`): the
   whole vault as a zip, downloaded.
2. **Clear vault** (`clearVault(fs)`): it asks first, saying what is
   lost.
3. Switch the store: the editor's `storage.backend` setting (written
   through to `setBackendPreference` by the host), or `?storage=` in the
   demo.
4. Reload: the vault opens in the other store, empty.
5. **Import vault** (`importVault(fs, zip)`): the archive written back,
   one commit per 500 files where the store has transactions.

The vault is then the archive, byte for byte, except the
`storage.backend` value that records the switch (in its settings file and
the file's last-good copy): an import also removes the settings files
the archive does not carry, so nothing of the store switched to stays
behind. (What the editor writes as it is used afterwards, its link
previews' cache in `.vault/state/`, is the editor's, not the import's.)
An import cut short in a store without transactions (the OPFS) leaves
part of the archive, which the next import refuses as not empty: Clear
vault first.
A share made from the vault does not travel with it: its store is
another store beside the vault's (the markdown-editor README, "The whole
vault"), so after the switch it is gone, and Clear vault ends it first.
On a peer that joined a share, the commands act on its own vault, never
on the share's copy (Clear vault leaves the share first).

## Archives: export, import, clear

`exportVault(fs)` packs every file and folder of any VFS (hidden ones
too: the version log in `.vault/`, `.settings/`) into a zip; `importVault(fs,
zip, { ignore })` writes one back (making each file's folders, so a zip
written without folder entries, as Python's `zipfile`, `zip -D` and
Rust's `zip` crate write them, imports too); `clearVault(fs)` empties a vault in one
batch; `vaultContents(fs)` counts what a clear would lose. A zip rather
than the snapshot format because a person can open it with anything (a
file manager, `unzip`, Rust's `zip` crate), which matters for a backup.
Each entry's bytes are kept exactly (CRC-32 checked on reading), folders
are entries (empty ones come back), names are UTF-8, files deflated where
that is smaller (`CompressionStream`), and every entry is dated
1980-01-01, so an identical vault exports to identical bytes (the stores
cannot set a modification time, so a date could not come back anyway).
Entries outside the vault (`..`, a leading `/`) are refused. No ZIP64 yet
(past 65,535 entries or 4 GiB: refused).

An import refuses a vault holding any file `ignore` does not pass over
(`ENOTEMPTY`, naming them): there is no merge, since merging two vaults
file by file would leave each path's version-log head naming whichever
side's file won while the other side's versions stayed, orphaned (the
right merge is the version log's own `sync`).

## Snapshots

`takeSnapshot(fs, { filter })` packs a folder of any VFS into one gzipped
CBOR blob (memfs's format, with a small codec of its own);
`restoreSnapshot(fs, bytes)` writes it into another. `browserVfs(name, {
snapshot })` restores one (bytes or a URL) as the vault opens: the
markdown-editor demo ships its own sources that way. The snapshot restored
last time, unchanged since (the server's validator, else the bytes), is
neither fetched nor written again.

How far a restore has come: `restoreSnapshot(fs, bytes, { onProgress })`
and `browserVfs(name, { snapshot, onProgress })` report `{ done, total,
bytes, totalBytes }` before the first write, after each batch, and with
every file done (a snapshot already there says nothing). Reported, the
batches are capped at a twentieth of the files (25 at least), a few more
commits for a count that moves. `browserVfs` hears it from the worker that
writes, on a `MessagePort` handed along with the mount. To show it, a host
makes its UI before the vault is open: `deferredVfs(opening)` is a
filesystem whose every call waits for `opening`.

## Versions

`VersionLog` keeps every file's versions in `.vault/`, over any VFS: the
bytes once, by blake3 hash, and each version's parents. A write names the
version it was made on:

```ts
const log = new VersionLog(fs)
const head = await log.head('notes/plan.md')
const result = await log.put('notes/plan.md', head.id, text)
if (!result.ok) result.conflict.path // the bytes, kept beside the file
```

A stale write changes nothing at the path; its bytes become a conflict
copy (`plan (theo, 2026-09-23 12.04 a1b2c3).md`: who, when in UTC, and
the losing version's id; `conflictCopyName`). A change
made by anything else becomes a version on the head it replaced when the
log next looks. `history`, `read`, `move` and `remove` complete it;
versions are signed when the log is given a `Signer`. A vault moves a
file's log with the file (`vault.versions`).

`Locks` runs operations on a key one after another; the version log, the
OPFS store and the vault's comment writes keep one per path.

## Replication

A version log is exchanged between any two replicas, symmetrically: each
side's versions of each path become the union of both, applied with the
receiving log's own rules (`apply`: id, bytes, signature and `admit`
checked, then the path settled), never written around it.

```ts
serveSync(theirLog, port2) // the other end
const report = await sync(myLog, port1) // one exchange both ways, then the port closes
const live = replicate(myLog, transport, { peers: ['memory:alice'] }) // keep syncing
```

- A delete is a tombstone (`deleted`), a move a move record (`from` at the
  new path, `movedTo` on the old path's tombstone), so a peer deletes and
  moves rather than guessing.
- The tie-break (`settleVersions`), a pure function of a path's versions:
  from the roots down, at each fork the lowest-id child whose branch ends
  in a live version wins; every other branch ending in other bytes is a
  conflict copy, `plan (conflict a1b2c3).md`, the same on every replica
  whatever order the versions came in. An edit beats a concurrent delete.
- Merges in place of a copy (`merge.ts`, `VersionLogOptions.merge`, by
  default `defaultMerge`; `null` for none): where the merge takes a fork,
  the log records a version on both sides (parents the leaf and the
  branch's tip, sorted) holding the merge of the two over the version they
  forked from, so replicas holding the same versions make the same merge
  version, with the same id, and no copy. A stale `put` it takes is merged
  with the head and written on it. `defaultMerge` takes doodles (an SVG
  with `data-doodle="1"`: the union of the strokes, keyed by
  `data-author`/`data-t`, and of the tips, by `id`, less what one side took
  back since the fork; strokes in time order) and a note whose two
  versions differ only inside ```` ```doodle <file>.svg ```` fences (or
  elsewhere on one side alone). A merge `admit` refuses is not made: the
  copy stands.
- A missing file is not a delete: only `remove` records one (and
  `replicate`, for a delete its watch saw stay). Hidden paths (`.vault/`,
  any dot-folder) are never logged, written or applied.
- `VersionLogOptions`: `verifier` checks every signed version a replica
  sends (a forged one is refused and reported, never applied, never
  forwarded), `requireSignatures`, and `admit(version, at)`, a policy asked
  of every version, this replica's own writes included (which throw
  `RefusedError`).
- `Transport` (`identity`, `address`, `connect`, `accept`, `close`) hands
  out connections that are `PortLike`s knowing the remote's identity;
  `memoryNetwork()` and `messageChannelTransport()` join stores in one
  page, `framedPort(stream)` runs the protocol over any byte stream (CBOR
  frames), which is how an iroh or WebRTC adapter fits.
- `SyncOptions`: `paths` (a scope each side enforces), `offer` (versions
  the other side may see), `handlers` and `beforeSync` (more request kinds
  on the same port), `authorize(remote)` and `open` (a gate on everything
  but the open kinds): the vault's shares use them. Connections carry a
  `channel`, so one endpoint serves several shares.

The request kinds and the design are in
`docs/agent-2026-10-26/a-sync.md`.

## Test

```sh
pnpm test:run   # Node for memory, Node and remote; then Chromium
pnpm exec vitest run --config vitest.firefox.config.ts   # the browser suites in Firefox
pnpm typecheck
pnpm build
node bench/vfs-bench.mjs --browser both   # per-file cost of each store, each engine
```

The benchmark is the maintainer's shape (2,000 files of 4 KiB, each
created, written, closed, deleted), raw and through each backend, in a
dedicated worker, each browser in a fresh profile under `tmp/` (on the
checkout's disk: a profile on tmpfs measures something else). Firefox's
OPFS cases are capped (`--opfs-files`, 200 by default) as they cost a tenth of a
second a file there.
