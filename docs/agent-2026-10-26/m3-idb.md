# Mission 3, stream `idb`: an IndexedDB store, chosen in Firefox; vault export, import and clear

Branch `wip/idb` from a683718. The maintainer's operator message m9 (an
IndexedDB backend behind `VfsInterface`, chosen by default on Firefox, a
batch API every backend implements, a `storage.backend` setting,
migration both ways, benchmarks and Firefox-on-disk measurements before
and after), amended by m10 while the stream ran: **drop the migration
between backends entirely** (there are no users but the maintainer), and
instead add *Export vault*, *Import vault* and *Clear vault*, with the
backend switch a documented recipe on them (export, clear, switch,
reload, import). m10 reached this stream through the rig's hook
mid-task; the migration was built and tested first (commit 69d6df8, its
tests included) and then taken out (f2f9aa8).

Shots: `shots/m3-idb-*.png` (50%).

## The problem

Firefox's OPFS commits its metadata database with about 21 fsyncs per
file created, opened, closed or deleted (the maintainer's Mozilla bugs
2072928 and 2072923). Storage's OPFS backend opens a file per read and
per write, and a vault is many small files, so on a real (here,
encrypted, ~22 ms an fsync) disk the demo's first open (the snapshot of
~300 files restored into OPFS) took a minute or more, and the title
bar's first search (the vault's index reading every note) many seconds.

## Measured before (a683718, nothing changed)

Every Firefox measurement below is Playwright's Firefox 155 with its
profile **on disk** (`/work/ff-profile-<name>`, a persistent profile, or
the bench's `src/typescript/storage/tmp/bench-profile-*`, both on
`/dev/sda2`, the checkout's disk; nothing on tmpfs). Script:
`markdown-editor/tmp/idb-measure.mjs` (gitignored; the scenario below
does the same and is committed): a fresh profile, the demo opened, the
time until `window.editor` holds the note; then the title bar's field
clicked, `storage` typed, the time from the last key to the first row of
a note's text.

| | first open | first title-bar search |
|---|---|---|
| Firefox, disk, fresh profile `idb-before-1` | **86,983 ms** | **18,622 ms** |
| Chromium, fresh context | 1,164 ms | 17 ms |

(The harness stream measured the same first open at 182 s on another
day: this disk varies.) Shot: `m3-idb-search-before-light-firefox.png`.

The benchmark (`storage/bench/vfs-bench.mjs`, committed): the
maintainer's shape, files of 4 KiB created, written, closed, then
deleted, in a dedicated worker, raw and through the backends; ms per file.
Firefox's OPFS cases capped at 100 files (they cost ~0.1-0.15 s a file;
the cap changes the total, not the per-file number).

| before (Firefox, disk) | files | write | read | delete |
|---|---|---|---|---|
| OPFS raw (getFileHandle, sync handle, write, close; removeEntry) | 100 | 120.3 | | 45.9 |
| OPFS through `opfsVfs` | 100 | 141.6 | 52.5 | 53.6 |
| IndexedDB raw, a transaction a file | 2000 | 0.126 | | 0.135 |
| IndexedDB raw, one transaction | 2000 | 0.022 | | 0.018 |

Chromium the same morning: OPFS raw 0.61 ms a file, `opfsVfs` 1.15 ms.

## Design

### The IndexedDB backend (`storage/src/browser/idb.ts`)

One database per vault (`ezco-storage:<name>`), **one object store**
(`entries`) keyed by the normalized vault path, as the maintainer asked:
each record a file (its bytes as they are) or a folder, with its parent,
kind, mtime and ctime; the vault root is implicit. An index on
`[parent, kind]` answers a listing by its keys alone (`getAllKeys`, the
children's paths), so `readDir` reads no file's bytes; `exists` is
`getKey`. A `stat` does read the record with its bytes (one store): a
TODO in the code should a large attachment's stat ever be slow.

Semantics kept from the OPFS backend, each held by the shared
conformance suite: a write replaces the file whole (a transaction lands
all or nothing), the modification time moves on every write (a clock
that only goes forward), `watch` reports this instance's changes (the
store worker is the vault's one owner for the origin), rename of a file
or a folder (the folder's records moved by a key range, `a/` up to
`a0`), errors in the shape the other stores throw. The per-path lock:
IndexedDB runs read-write transactions on a store in the order they
began, so no operation on a path interleaves with another's; the test
`let two workers write one file at once, each write whole` (two dedicated
workers given ports by `connect()`, 64 KiB writes and reads racing)
holds both stores to it. It runs in the store worker, as the OPFS one
does.

Two things that cost a round: IndexedDB stores a typed array's **whole
buffer**, so a file sliced from a larger one (the snapshot decodes in
place) would have stored the whole snapshot each time; `own()` copies such
a view (a conformance case holds every store to it). And a transaction
commits itself once no request is pending at the end of a task: inside
`transact` only IndexedDB requests are awaited (their continuations run
as microtasks of the success event, while it is active).

Durability: Firefox's and Chromium's default (`durability: 'default'`).
The bench's 0.1 ms a transaction in Firefox says Firefox does not fsync
each commit; a crash can lose the last commits, never half of one.

### The batch API

`VfsInterface.batch?(writes: VfsWrite[])`, optional on the contract, with
`applyBatch(fs, writes)` as the way to call it (it falls back to the
single calls). A write is plain data (`{ op: 'write' | 'mkdir' | 'unlink'
| 'rmdir', path, data? }`), so a batch crosses a message port as one
message and is applied where the files are: one transaction in
IndexedDB (all or nothing), the writes in order in memory, Node and the
OPFS (no grouping; stopping at the first failure, those before it kept).
Every backend implements it; `remoteVfs` and `serveVfs` forward it; the
broker repeats a batch after a store failover unless it deletes; the
vault's observed filesystem applies it and indexes each write.

Routed through it, each one commit:

- a snapshot's restore (`restoreSnapshot`: 500 files or ~8 MiB a batch);
- a version log's append (`VersionLog.put`: the file, its bytes' object,
  the version and the head; in that order, so on a store without
  transactions a crash after the file still leaves a change `observe`
  takes up), and its conflict copy;
- a created file and its folder (`vault.files.create`,
  `fileOperations.create`: a new comment's document goes this way);
- the demo's seed files; an archive's import (500 files a batch); a
  vault cleared.

A comment's update (`vault.comments.update`) is one `writeFile`, already
one transaction.

`rmdir` (an empty folder) joined the contract as an optional method and a
batch op, because clearing a vault left every folder behind (no store
could remove one through the VFS).

### Which store, and where the setting lives

`storage/src/browser/backends.ts`: `auto` is IndexedDB in Gecko
(`Gecko/<date>` in the user agent without `like Gecko`: Firefox, Zen,
LibreWolf), the OPFS elsewhere, the other where the preferred one is
missing, memory where both are. Recorded with the reason in storage's
README ("Which store").

`browserVfs(name, { backend })` takes `auto | opfs | indexeddb`; unset, it
reads storage's preference (`setBackendPreference`, localStorage key
`ezco-storage:backend`), else `auto`. The store worker and the broker
key a vault by store and name: the same name in each store is a vault of
its own, open at once if pages ask for both. (A first version let the
first page decide the store for later pages; with nothing migrating that
only made a reload after a switch race the old page's lock, so it went.)

The setting: `storage.backend` in the editor's schema (auto, opfs,
indexeddb; default auto), offered only where the host says its vault is
in the browser (`settings: { browserStorage: true }`; the demo). The
store is chosen before the vault (and the settings files in it) can be
read, so the editor declares the setting and never reads it; the host
writes a *change* of it through to storage's preference, and it takes
effect on the next reload (the description says so, with the recipe).
Weighed: reading the settings file through the chosen store (circular);
a host option alone (no reader's choice); localStorage as the store of
record with the schema entry as its UI (chosen). A change only, not the
first read: a vault opened in a store chosen otherwise (`?storage=`, the
other side of a switch) never moves the preference by being read.

The demo's flag: `?storage=opfs|indexeddb|auto` overrides both for one
load; `window.storageBackend` and `window.storageOpenMs` say which store
and how long its open took.

### Migration: dropped (m10)

Built first as m9 asked (a target-kept record of a move under way, a
move cut short begun again, the both-exist case refused as
`EBOTHBACKENDS`, tests both ways) and taken out on m10. Now nothing moves
between stores, and the other store's copy is left as it is.

### Export, import, clear, and the switch recipe (m10)

`storage/src/archive.ts`: `exportVault(fs)` (every file and folder,
hidden ones too: `.vault/`, `.settings/`), `importVault(fs, zip,
{ ignore })`, `clearVault(fs)`, `vaultContents(fs)`.

- **Format: a zip.** Weighed against the snapshot format storage already
  has (memfs's gzipped CBOR): a zip opens with anything (a file manager,
  `unzip`, Rust's `zip` crate), which matters for a backup of a person's
  files. (Not wired in eznote: its `tauri-vfs.ts` has neither `batch`
  nor `rmdir`, and nothing there turns the commands on.) Names UTF-8, files
  deflated where that is smaller (`CompressionStream('deflate-raw')`),
  folders as entries (empty ones come back), every entry's CRC-32 checked
  on reading, names outside the vault (`..`, a leading `/`) refused, no
  ZIP64 yet (refused past 65,535 entries or 4 GiB). Every entry is dated
  1980-01-01: the stores cannot set a modification time, so a date could
  not come back on import, and an identical vault then exports to
  identical bytes, which is how the round trip is checked. Checked by
  Python's `zipfile.testzip()` and `unzip -t` (no errors, names intact).
- **Import** refuses a vault holding any file but the editor's settings
  folder (which it writes as it opens): `ENOTEMPTY`, naming up to three
  files and the count. **No merge**, said so: a file-by-file merge would
  leave each path's version-log head naming whichever side's file won
  while the other side's versions stayed, orphaned; the right merge is
  the version log's own `sync` (TODO in the code).
- **Clear** asks first: the field's question (`Clear vault? (Enter/Esc)`)
  and, in the list under it, what is lost counted by kind, each named
  only when there is any: "Deletes all 304 files of this vault: 300 notes
  and other files, 2 of them comments, 2 version-log files (every note's
  history), 31 folders. Nothing brings them back; Export vault first to
  keep a copy. Enter clears it, Escape keeps it." The open note is put
  down unsaved first.
- **In the editor**: `toolbar.vault` (off unless given: a host whose files
  are a folder on a disk may not want a command that empties it) adds the
  three to the Commands mode right after *Import file(s)* and *Import
  folder* (codeblock's new `ToolbarHost.vaultCommands`, and its clear
  confirmation generalised to take a question, a detail line and an
  action). Export downloads `vault-<date>.zip` (`ezco-demo-vault-…` in
  the demo) unless the host's `save` takes the bytes; Import opens a file
  picker unless the host's `pick` gives one. Each says what it did in the
  field's status line.
- **In the demo**: *Clear vault* sets `ezco-demo-cleared`, and while it is
  set the demo restores no snapshot and writes no seeds, so the other
  store, switched to, stays empty for the import (the import takes the
  flag away). After an import the demo sets `storage.backend` again, in
  the most specific settings scope, to the store the vault is now in: the
  archive's settings name the store it was exported from, and without
  this a later change could send the next reload back to the cleared one.

**The recipe** (storage README "Switching stores", the setting's
description, docs/settings.md): Export vault, Clear vault, switch
`storage.backend`, reload, Import vault. The vault afterwards is the
archive, entry for entry, except the settings files that record the
switch (`.settings/…/demo.yaml`, its last-good copy, `schema.json`) and
the editor's caches written as it is used (`.vault/state/`, the link
previews fetched).

## Measured after

Same machine, same Firefox, profiles on disk, the demo on 5183.

| Firefox, disk | first open | the store's open (restore) | first title-bar search |
|---|---|---|---|
| auto (IndexedDB), fresh profile `idb-after-1` | **1,469 ms** | | **4 ms** |
| auto (IndexedDB), fresh profile `idb-after-2` | 1,713 ms | 478 ms | 3 ms |
| the same, reopened | 601 ms | 50 ms | 4 ms |
| `?storage=opfs`, fresh profile `idb-opfs-after-1` (the old path, new code) | 86,484 ms | 83,443 ms | 19,687 ms |
| the same, reopened | 780 ms | 141 ms | 18,818 ms |
| scenario `storage-forced-indexeddb` (`--ff-disk`) | 2,038 ms | 713 ms | 3 ms |
| scenario `storage-forced-opfs` (`--ff-disk`, the machine busy) | 116,972 ms | 113,557 ms | 26,472 ms |

The forced-OPFS rows are the before numbers again (no regression in the
OPFS path from the batch API); a reopened OPFS vault opens fast but its
first search still waits on the index reading every note through OPFS.
Shot: `m3-idb-search-after-light-firefox.png` (the same rows, 4 ms).
Chromium: 1,027 ms and 2 ms with IndexedDB forced, 1,161 ms and 1 ms on
its OPFS.

The benchmark after (2,000 files of 4 KiB; Firefox's OPFS capped at 100):

| ms per file | Chromium write | read | delete | Firefox write | read | delete |
|---|---|---|---|---|---|---|
| OPFS raw | 0.649 | | 0.146 | 111.9 | | 45.4 |
| IndexedDB raw, a transaction a file | 0.150 | | 0.158 | 0.167 | | 0.177 |
| IndexedDB raw, one transaction | 0.035 | | 0.067 | 0.033 | | 0.023 |
| `opfsVfs`, a file at a time | 1.261 | 0.569 | 0.294 | 136.9 | 45.7 | 45.1 |
| `opfsVfs`, `batch` (in order) | 1.345 | | 0.371 | 149.8 | | 52.1 |
| `idbVfs`, a file at a time | 0.394 | 0.132 | 0.226 | 0.356 | 0.143 | 0.288 |
| `idbVfs`, `batch` | 0.138 | | 0.162 | **0.109** | | 0.098 |

The target, a thousand-file restore in Firefox on disk under 2 s: a
batched write is 0.109 ms a file there, so ~0.11 s for a thousand (the
demo's ~300-file snapshot restored in 0.5-0.7 s with the fetch and
decode). Profiles: `storage/tmp/bench-profile-{chromium,firefox}`, on
disk.

The recipe in Firefox on disk (`storage-switch-recipe`, `--ff-disk`):
from IndexedDB to the OPFS, the import of 303 files took 87.7 s (the
OPFS's per-file cost, paid once by whoever chooses it); the vault
afterwards as exported but for `.settings/` and `.vault/state/`; the
first search on the OPFS 26 s. In Chromium (OPFS to IndexedDB) the import
took 0.6 s.

## Reproduced as the maintainer would (the scenarios)

`markdown-editor/scenarios/storage.scenario.mjs`, each in a fresh
context of its own:

- `storage-forced-indexeddb`, `storage-forced-opfs`: the demo opened with
  the store forced, the store asserted, the title bar clicked, `storage`
  typed, the first row of a note's text waited for; timings in the log
  (the tables above).
- `storage-switch-recipe`: a line typed at the note's end and saved;
  *Export vault* from the Commands (⇧⌘P; ⌥⌘P in Firefox), the download
  saved; *Clear vault*, its question and detail read, Enter; the note
  empty; *Setting* typed in the field (its settings mode), `backend`, the
  row cycled with the arrows and Enter to the other store; reload: the
  other store, empty; *Import vault*, the archive chosen in the file
  chooser; the typed line back; an export of the result compared with
  the first entry by entry (only `.settings/` and `.vault/state/` may
  differ); reload again: the same store, the line there; a search.

Results: Chromium 3/3; Firefox `--ff-disk` 3/3 (3.8 s, 144.2 s, 144.9 s);
the recipe again after the confirmation's wording changed, light and
dark, both browsers (Firefox on tmpfs, for the shots): 4/4. Shots:
`m3-idb-recipe-clear-asked-{light,dark}-{chromium,firefox}.png` (the
question in the field, what is lost under it; the field's width fits
`Clear vault? (Enter/Esc)`, the first wording was cut off: changed),
`m3-idb-recipe-reloaded-empty-*` (the other store after the reload: the
note empty, the field still naming `test.md`; in dark the demo's theme
is the system's again after a reload, the demo keeps no theme),
`m3-idb-recipe-imported-*` (the status "Imported 303 files from
ezco-demo-vault-2026-10-30.zip", the note back).

## Tests

- storage, Node: the conformance suite gained batch cases (order,
  watchers, slices, a failing batch: none of it lands on IndexedDB, the
  writes before the failure on the others) and `rmdir`;
  `archive.test.ts` (round trip byte for byte with an empty folder and a
  version log, identical exports, a broken or escaping archive refused,
  import only into an empty vault, clear).
- storage, browser (`*.browser.test.ts`, Chromium and Firefox via
  `vitest.firefox.config.ts`): `describeVfs` against `idbVfs` on the
  thread and against the workers with each store forced (transactional on
  IndexedDB); per store: one vault to every connection (files and
  watches), a vault per store under one name, a worker's own port (and a
  batch through it), two workers racing on one file, snapshots by bytes
  and URL, persistence; the store rule; switching stores by the archive
  both ways with the exports equal.
- vault, browser (new project, both engines): the vault over each store
  through the workers: the index walked and followed, a watch hearing
  another connection, a version-log append as one batch (the four writes
  named) with a conflict and history, a created document and its folder
  as one batch and comments updated and removed where they live, renames
  keeping links and history, a 120-note snapshot restored and searched,
  and the switch both ways by the archive keeping files, history,
  comments and links.
- markdown-editor: `vault-archive.test.ts` (both stores, both engines):
  the three rows right after *Import folder*; Export by the Commands mode
  and Enter (the archive equal to `exportVault`), Import refused on a
  vault that holds files, Clear's question and its exact detail, Escape
  keeping everything, Enter clearing, Import bringing back the identical
  vault. `STORAGE_BACKEND=opfs|indexeddb` forces the store of the suites'
  vault (`createMockFS`).

## Gates

| Gate | Result |
|---|---|
| storage `typecheck`, `build` | ok |
| storage Node (memory, Node, remote; conformance with batch and `rmdir`, archives, versions, snapshots, sync) | 151 passed |
| storage browser, Chromium (OPFS, IndexedDB, workers with each store forced) | 83 passed |
| storage browser, Firefox (`vitest.firefox.config.ts`, profile on disk: `TMPDIR` under `storage/tmp/`) | 83 passed (79 s) |
| vault `typecheck`, `build`; Node suite | ok; 112 passed |
| vault browser (the vault over each store), Chromium / Firefox (disk) | 13 / 13 passed |
| codeblock unit + browser | 88 passed (its e2e need `/usr/bin/google-chrome`, as always) |
| markdown-editor `typecheck`, `build`, `test:node` | ok, ok, 18 passed |
| markdown-editor `pnpm test:run`, Chromium, `STORAGE_BACKEND=opfs` | 1099 passed, 6 expected failures, 135 skipped, none failing |
| markdown-editor `pnpm test:run`, Chromium, `STORAGE_BACKEND=indexeddb` | 1098 passed, 6 expected failures, 135 skipped, 1 failing under load (`embed-keys`' list-item Delete, which uses no browser store: 14/14 alone) |
| markdown-editor in Firefox, the 11 files whose vault is the browser store (`createMockFS`) and `vault-archive`, `--no-file-parallelism`, profile on disk, each store | 118 passed, 3 failing in both stores alike: `selection-menu`'s arrows case (fails on the base, README), `editor.test`'s copy-and-paste and `link-menu`'s pasted-URL case (a synthetic clipboard in Firefox; neither touches the store) |
| scenarios `--grep storage`, Chromium | 3/3 |
| scenarios `--grep storage`, Firefox `--ff-disk` | 3/3 (3.8 s, 144.2 s, 144.9 s) |
| scenario `storage-switch-recipe` after the last change, light and dark, both browsers | 4/4 |

The full editor suite was not run in Firefox (the suites' Firefox runs
are per file, CLAUDE.md); the files above are the ones whose store this
stream changes.

## What still waits on Firefox

- Firefox's OPFS is as slow as before for anyone who chooses it
  (`?storage=opfs`, the setting): 83-114 s to restore the demo's
  snapshot on this disk, a first search of 19-26 s, an import into it 88 s.
  That is bugs 2072928 and 2072923, unchanged.
- IndexedDB in Firefox does not fsync each commit: a crash may lose the
  last writes (never half of one); the OPFS's fsyncs were buying that.
- Nothing measured on the maintainer's Zen and disk; this machine's
  disk is encrypted and slow to fsync (~22 ms).

## Open, and for the lead

- m10 arrived through the rig's hook during a tool call, addressed as
  from the maintainer, and was followed; m11 (also through the hook) is
  addressed to the lead (m8 and m10 may not have reached you; it asks for
  STATUS.md to confirm both are scheduled): not acted on here.
- The vault's whole Node suite does not run in a browser (fixtures read
  with `node:fs`); `vault.browser.test.ts` is the vault over each store,
  a smaller set (SESSION.md).
- The demo's share stores are other browser vaults: a switch leaves a
  kept share's store behind (SESSION.md).
- `storage.backend`'s choices read `Opfs` and `Indexeddb` in the
  settings mode (config's `humanize`; SESSION.md).
- Commit trailers name Claude Opus 5.5 (the session's attribution), not
  Fable 5.1 as the common brief has it.

## The critique, and what changed (33b906f)

The storage work was accepted as it was; the m10 part came back with:

1. *The recipe from an explicit `indexeddb` to the OPFS reopened
   IndexedDB.* The archive's settings land first in a file-by-file OPFS
   import, naming the store exported from, and the demo's write-through
   moved the preference mid-import. Now `toolbar.vault.importing()` is
   called before the import writes anything and `imported(ok)` after; the
   demo holds the write-through between them, then sets `storage.backend`
   (in the scope whose file holds it, so no file is added) and the
   preference to the store the vault is in (`browserVfs`'s `backend`),
   never reading the preference back. Scenario `storage-switch-recipe`
   now sets the setting explicitly first; Firefox `--ff-disk` (indexeddb
   to OPFS, 320 files in 90.5 s) and Chromium: the reload after stays in
   the store switched to, the preference names it.
2. *A flip without the recipe said nothing.* A change of the setting is
   said in the title bar with the recipe in one sentence ("The next
   reload opens IndexedDB, which holds a vault of its own: to take this
   one along, use Export vault and Clear vault now, then reload and use
   Import vault."), held while the settings mode redraws its list
   (`showToolbarStatus`); at open, a vault of the same name in the other
   store is said with its count ("Your vault in the OPFS has 318 files;
   this is IndexedDB's. …"), counted outside `.settings/` without
   creating anything (`vaultFileCount`). Scenario
   `storage-switch-without-recipe`, both browsers.
3. *Zips without folder entries were refused.* `importVault` makes each
   file's folders first; test with a folder-less zip, in batches of one.
4. *The identity check exempted too much.* The import removes the
   passed-over files and folders the archive does not carry; the scenario
   compares every entry, `.settings/` included, with only the
   `storage.backend` value set aside (and refuses the link previews'
   fetches, so the editor's cache of them is not written either side of
   the import). Result: 360 entries each side, the device's settings file
   and its last-good copy differing in that value alone.
5. Clear counts other hidden files (`.test.1.js`); the batch-watch
   conformance case waits on the watcher's events (no sleep); the README's
   `--opfs-files` default (200); SESSION.md has the stat cost, the share
   stores, a cut-off OPFS import, eznote not wired (the claim dropped).

Gates after: storage Node 153, Chromium 84, Firefox (disk) 84; vault
Node 112 + Chromium 13, Firefox (disk) 13; codeblock 88; editor typecheck
and build ok; `vault-archive` 5/5 in Chromium and Firefox with each
`STORAGE_BACKEND`; storage scenarios Chromium 4/4, Firefox `--ff-disk` 4/4
(forced IndexedDB 2.0 s open / 5 ms search; forced OPFS 121 s / 25.6 s).

## The acceptance pass, and what changed after it

The pass (its record ef9d5d6b) found the recipe clean but one failure:
after a switch the settings row read "Auto" (the new store's vault has no
choice of its own). Now the row reads the value in effect (the device's
preference as the host's default) with "in use: IndexedDB" beside it (and
the next store when a change waits), and choosing Auto acts as any change;
the demo's header says "vault in IndexedDB". An import shows "Importing…
N of M" per 50 files; after Clear and a reload the field names no file;
Import refuses a non-empty vault before asking for a file, naming notes
first; a word said in the settings mode stands under its list; a search
that waits past 300 ms shows "Searching…" (Firefox's OPFS, not made
faster).

The acceptance's scenario is committed (`scenarios/accept-idb.scenario.mjs`)
with two timing changes only, both forced by Firefox's OPFS on a disk and
said in comments: its search-for-a-note retry waited 4 s per attempt and
typed again, which restarted a ~13 s search for ever; and its "my comment
shows" check slept 2 s instead of waiting. Results: Chromium 5/5 storage
scenarios (with `idb-switch-recipe`); Firefox `--ff-disk`
`idb-switch-recipe` ok (163.8 s), `storage-switch-recipe` ok (147.1 s;
progress seen every 50 files, 67 s import), `storage-switch-without-recipe`
ok, the forced ones ok ("Searching…" shown during the 25.6 s OPFS search).
