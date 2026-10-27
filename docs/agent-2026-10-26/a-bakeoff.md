# A1: the live-mode binding bake-off, and our own sync plugin

What `@automerge/prosemirror`, `loro-prosemirror` and `y-prosemirror` lose
when this editor's documents go through them, what each CRDT gives for
§3.2's signed change, which to build stream A on, and the sync plugin
built on that choice.

**Decision (accepted by the lead).** Automerge is the CRDT (RFC §3, §3.2):
it is the only one whose change is natively a hashed unit, with
dependencies by hash, an author (by actor) and a message, and the probe
below shows a suggestion accepted by dependency, as §3.2 describes. The
schema goes through a generated adapter (`live/automerge-adapter.ts`).
`@automerge/prosemirror`'s sync plugin does not ship: it costs 30, 61 and
126 ms per keystroke on notes of 258, 507 and 1005 lines (the editor
alone: 0.3 to 0.8 ms), because it reads Automerge's whole text (`spans`,
7.3 ms on the 258-line note) about four times per transaction. Our own
plugin (`live/sync-plugin.ts`, below) costs 0.47, 0.45 and 0.75 ms on the
same notes: under the 5 ms gate.

## The corpus

`src/typescript/markdown-editor/src/test/fixtures/corpus/*.md`, 23
documents, one per syntax in the README's "What it understands" plus a
kitchen sink (all the others in one note, front matter first; 258 lines)
and the demo's own note (`demo-example.md`):

angle-text (raw `<`, `>`), blank-lines (runs of empty paragraphs), callouts
(kinds, aliases `caution` and `faq`, fold markers, titles with marks,
nested), code (language, named by a file, a region fence
`src/lib.rs#L2-L3`, a four-backtick fence holding a fence), nested-fences
(a fence in a list item, a quote and a callout), embeds (`![[x]]`, sized,
sections, line ranges), footnotes (single and multi-block definitions),
front-matter, headings (1 to 6), images (`|200`, `|200x100`, titles,
inline), lettered (`a.`, `A)`, `c)`, `A.` with two spaces, nested
numbered), lists (`*`, `-`, `1.`, `1)`, start 5, nested three deep), marks
(bold, italic, code, strike, links with titles, nested marks, autolink),
math (inline, display, display in a paragraph, prices as text), quotes
(nested), rules, spans (`[text]{#id .class key="v w"}`), table (marks,
wikilink and math in cells), table-headless (a table without a header row,
under an empty one), tasks (nested, loose, `*` and `-`), wikilinks (alias,
heading, block, same note, inside bold and italic), kitchen-sink,
demo-example.

Every one round-trips through the editor byte for byte (a test asserts
it). Where the editor does not write back what it read, the corpus holds
the form it writes, and the original form is an `it.fails` in
`src/lib/editor/corpus-known-failures.test.ts` (10 expected failures and
a bare URL, which round-trips since the embeds work landed; causes in
SESSION.md): a table's alignment row `:---:` written `---` (meaning lost;
the worst), a fence with no info string gaining `markdown`
(`codeblock.ts` defaults the language), a table's cell padding dropped,
`&nbsp;` written as U+00A0, two adjacent lists
(and task lists) of different markers getting two blank lines, `***`
written `---`, `> > ` gaining a `>` line, a leading blank line dropped, an
empty numbered item gaining a non-breaking space.

## Method

The harness is `src/test/live/bakeoff.ts`, in headless Chromium. For each
document and binding: the editor parses the Markdown; the document goes
into the CRDT through the binding's own document-to-CRDT function (the one
its plugin runs on a first load); the CRDT is saved to bytes and loaded
into a fresh replica (the sidecar); the document is read back with the
binding's CRDT-to-document function, written with the editor's serializer
and compared with the text. Nodes and marks are compared as multisets of
signatures (type, attrs, child count, text, marks), so a loss is counted
by type; attrs are compared along the pre-order walk. Time is the median
of five runs of in, save, load, out.

- Automerge: `pmNodeToSpans` + `updateSpans` in, `spans` + `pmDocFromSpans`
  out, with the adapter. Twice: the adapter's way (every node a block of
  its own) and "as parsed" (the binding decides from a node's place which
  nodes get a marker; what it does for nodes made in the editor).
- Loro: `updateLoroToPmState` in, `createNodeFromLoroObj` out (with the
  text styles its plugin configures).
- Yjs: `prosemirrorToYXmlFragment` in, `yXmlFragmentToProseMirrorRootNode` out.

Then, with each binding's plugin on a real editor started from the CRDT,
the edit round (`src/test/fixtures/live-edits.ts`): twelve edits made as a
person makes them (keys typed in a paragraph, Enter and a new paragraph,
keys typed in the code block's CodeMirror, a list item's text, a task's
checkbox clicked, the callout's kind by `setCalloutKind`, a divider, a
table, a bullet list made lettered, a word made bold, a table column's
width, the fence's language), each compared with the Markdown of an editor
without the binding given the same edit, both as the editor shows it and
as the CRDT holds it (read afresh). Then two editors on two replicas,
concurrent edits, synced in memory with the binding's own exchange,
twice: two paragraphs, and both ends of one. Then a keystroke and a peer's
change timed on the kitchen sink repeated 1, 2 and 4 times (258, 507,
1005 lines). Then the CRDTs probed for §3.2.

## The corpus through each binding

Byte-identical, round-trip time (median), saved CRDT size.

| document | Automerge (adapter) | Automerge (as parsed) | Loro | Yjs |
|---|---|---|---|---|
| angle-text | yes 0.9ms 442B | yes | yes 0.9ms 1138B | yes 0.4ms 255B |
| blank-lines | yes 0.9ms 457B | yes | yes 0.8ms 1119B | yes 0.3ms 258B |
| callouts | yes 7.3ms 1495B | error ("Match cannot be null") | yes 3.8ms 5297B | yes 1.0ms 2287B |
| code | yes 1.5ms 809B | yes | yes 1.0ms 1672B | yes 0.2ms 598B |
| demo-example | yes 25.7ms 4161B | no: taskList×5, table×1, tableRow×3; taskItem.checked, ezcodeBlock.file/lines | yes 9.3ms 17086B | yes 0.9ms 8657B |
| embeds | yes 2.3ms 758B | yes | yes 1.0ms 1894B | yes 0.1ms 700B |
| footnotes | yes 3.4ms 1001B | yes | yes 1.6ms 3045B | yes 0.2ms 1121B |
| front-matter | yes 0.9ms 470B | yes | yes 0.6ms 1229B | yes 0.1ms 291B |
| headings | yes 1.6ms 815B | yes | yes 1.0ms 1700B | yes 0.1ms 576B |
| images | yes 2.2ms 756B | yes | yes 0.9ms 1925B | yes 0.1ms 765B |
| kitchen-sink | **no**: text×8, paragraph×3 (math); wikilink×2, bold×1, italic×1 | error | **no**: wikilink×2, bold×1, italic×1; span×2 (key order) | **no**: wikilink×2, bold×1, italic×1 |
| lettered | yes 6.6ms 1279B | no: orderedList.type×4, delimiter×2, start×1 | yes 2.0ms 4566B | yes 0.2ms 1892B |
| lists | yes 9.5ms 1473B | no: bulletList.marker, orderedList.delimiter, start | yes 2.6ms 5981B | yes 0.2ms 2510B |
| marks | yes 2.5ms 1268B | yes | yes 1.3ms 1992B | yes 0.2ms 1803B |
| math | **no**: text×8, paragraph×3 | no (same) | yes 1.1ms 2425B | yes 0.1ms 874B |
| nested-fences | yes 3.0ms 946B | no: bulletList.tight | yes 1.1ms 2595B | yes 0.1ms 946B |
| quotes | yes 1.8ms 770B | yes | yes 0.9ms 1836B | yes 0.1ms 552B |
| rules | yes 1.0ms 527B | no: horizontalRule×2 | yes 0.6ms 1236B | yes 0.1ms 317B |
| spans | yes 1.1ms 718B | yes | **no**: span×2 (key order) | yes 0.1ms 856B |
| table | yes 6.9ms 1453B | no: table×1, tableRow×3 | yes 1.8ms 4121B | yes 0.2ms 1718B |
| table-headless | yes 4.2ms 1129B | no: table×1, tableRow×3 | yes 1.2ms 2804B | yes 0.2ms 1072B |
| tasks | yes 3.5ms 990B | no: taskList.marker×2, tight×1 | yes 1.3ms 2829B | yes 0.1ms 1031B |
| wikilinks | **no**: wikilink×2, bold×1, italic×1 | no (same) | **no** (same) | **no** (same) |
| **identical** | **20/23** | 11/23 | **20/23** | **21/23** |

Kitchen sink: round trip 66.5 ms Automerge, 19.9 ms Loro, 1.5 ms Yjs;
saved 7766 B Automerge, 44277 B Loro (snapshot), 21990 B Yjs.

## The edit round, the merge, a keystroke, a peer's change

The three published plugins (Automerge with the adapter):

| | Automerge (adapter) | Loro | Yjs |
|---|---|---|---|
| edits matching the editor without the binding (shown / in the CRDT) | 12/12 / 12/12 | 12/12 / 12/12 | 12/12 / 12/12 |
| units of change after the 12 edits | 54 changes, 9139 B | 1 change, 3241 B | 52 updates, 3340 B |
| 12 typed characters | 12 changes, 1283 B (107 B each) | merged into the one change | 12 updates, 239 B |
| merge: two paragraphs; one paragraph's two ends (converged, as expected) | yes, yes | yes, yes | yes, yes |
| keystroke, 258 / 507 / 1005 lines (median ms) | 30.4 / 61.5 / 126.5 | 0.8 / 1.1 / 1.8 | 0.6 / 0.7 / 1.1 |
| a peer's 20 keystrokes, the sync (ms) | 67 / 42 / 76 | 3.8 / 21.9 / 11.6 | 1.2 / 1.5 / 76.6 |

The editor alone: 0.3, 0.5 and 0.8 ms per keystroke. The peer timings are
noisy (one run, garbage collection in the larger ones); the Automerge
binding's include `patchesToTr`'s `spans` of `A.view(after, headsBefore)`,
19 / 37 / 74 ms.

Automerge's 12/12 is after three adapter fixes, each found by the edit
round: every node a block (`isAmgBlock` true by default; else a new
divider, table or lettered list is wrong in the CRDT and every later edit
throws "Match cannot be null"), attribute and node-mark steps replayed as
`setNodeMarkup` (the binding skips them silently: the callout's kind
changed in the note and not in the CRDT), every string in a marker's
attrs an `ImmutableString` at any depth (else a changed language threw
"Cannot delete property '1' of [object String]"; a table cell's
`colwidth` list is covered by the edit round).

Where the published binding's keystroke goes (`bakeoff-measure.test.ts`,
"Automerge's spans"), 258 / 507 / 1005 lines: `A.spans` 7.3 / 14.2 / 27.7
ms; `spans` of a view at older heads 19.1 / 37.0 / 73.9; `pmDocFromSpans`
0.3 / 0.6 / 1.2; `pmNodeToSpans` 0.2 / 0.3 / 0.7; a splice in a change
0.07; `A.diff` < 0.01.

## What each binding does with the schema

- **Node attrs** (`ezcodeBlock` language/file/lines, callout kind/fold,
  list markers, starts, delimiters, task checked, table cells): kept by the
  Automerge adapter (as marker attrs), Loro (a map per node) and Yjs (XML
  attributes). Automerge "as parsed" drops a container's attrs (a list has
  no marker of its own) and a table's rows. Loro and Yjs drop `null` attrs
  and restore the default; harmless while every default is the value.
- **Atom nodes** (wikilink, embed, image, footnote reference, hard break):
  kept with their attrs by all three (Automerge: an embed marker). **Their
  marks are lost by all three** (`**[[bold link]]**` comes back without the
  bold).
- **Inline nodes with content** (`mathInline`): kept by Loro and Yjs.
  Automerge's model has a marker where a node starts and nothing where it
  ends, so the rest of the paragraph is read back into the formula. The
  adapter now refuses any other inline node with content when it is made
  (`KNOWN_LOSSY_INLINE` lists `mathInline`, the documented loss).
- **Front matter** (a code textblock before `block+`): kept by all.
- **Marks with attrs**: links kept by all; the span mark's `attributes`
  kept by Automerge (JSON in the mark's value, the mark's own keys sorted,
  nested ones in the author's order) and Yjs, reordered by Loro (keys
  sorted), so `span.ts` writes the attributes in another order. A mark
  value from a peer that is not JSON no longer throws: the published
  path gives the mark its defaults and warns; our plugin keeps it as an
  unknown mark and writes it back as it came.
- **Display math, code** (text with newlines): kept by all.

## §3.2: the change as a signed unit

From the probes (Automerge's in `bakeoff.test.ts`, the others in
`bakeoff-measure.test.ts`):

| | Automerge 3.5 | Loro 1.17 | Yjs 13.6 |
|---|---|---|---|
| a change's identity | SHA-256 hash, of the chunk after the 8-byte header: a verifier recomputes it from the bytes | (peer, counter); no hash | none: an update is bytes; items have (client, clock) |
| dependencies | heads, by hash | frontiers, by (peer, counter) | none (state vectors) |
| author / message / time | `author` (hex) on an actor's **first** change only (a second change decodes with none; `getAuthorForActor` maps it), set by `init` or `clone`, not `load`; a claim, authenticated only by the signature; `message`, `time` | `message`, `timestamp`; the peer id | none |
| bytes a signature covers | the change: 148 B for a first change, 107 B a keystroke; **identical after save and load**, so signatures keyed by hash stay valid for a saved document | `export({mode: 'updates-in-range'})` of a change: 103 B; per-commit only with `setChangeMergeInterval(-1)` or a different message on each commit (the binding commits with none: 12 edits were 1 change) | an update (22 B), but updates merge and are re-encoded in sync |
| judged at its causal position | the auth head in the message, covered by the hash | the same in the message, but deps by id do not pin content: a hash of each dependency must be ours | nothing to hang it on |
| suggestion as a fork, accepted by dependency | yes: the acceptance's deps contain the suggestion's hash, and the suggestion keeps its author | yes by id: the acceptance's deps contain the suggestion's last op | no dependencies to express it |
| authorship per character | per change; per character from the patches each change produces (no direct API; our plugin keeps the index) | `getEditorOf(pos)`: the peer, natively | client per item, `PermanentUserData` |
| JS (min / gzip), wasm (raw / gzip) | 92.7 / 24.8 KB, 3.64 / 1.14 MB | 104.4 / 17.5 KB, 3.60 / 1.19 MB | 112.1 / 35.3 KB, none |
| loading in Vite | `/slim` + `initializeBase64Wasm` (the default entry imports `.wasm`) | `loro-crdt/base64` aliased (the binding checks `instanceof LoroMap`) | plain |
| licence | MIT, MIT (binding) | MIT, MIT | MIT, MIT |
| releases in 12 months (CRDT / binding) | 12 / 1 (`@automerge/prosemirror` 0.2.0, 2026-02-25, "beta quality") | 43 / 8 (0.4.4, 2026-08-22) | 6 / 0 (1.3.7, 2025-07-03) |

Two consequences of Automerge's for a signature layer, both built into
our plugin: a verifier needs an actor's first change (the one carrying
`author`) before it can verify that actor's later ones; and
`receiveSyncMessage` applies a message's changes at once, so signatures
cannot ride inside Automerge's sync protocol. Our plugin exchanges
changes and signatures in messages of its own and verifies, then
`applyChanges`, one change at a time (the decode-verify-apply order a
sync-message variant would take with `decodeSyncMessage`).

Automerge 3.5's experimental `addCommits`/`addFragments`
(`implementation.d.ts`, "Subduction"-shaped, `@hidden`) take a commit as
`{head, parents, bytes}` (the bytes checked against the metadata) and a
fragment as a bundle of many changes. A commit is our `SignedChange`
without the signature, so our wire entry can become `{head, parents,
bytes, signature}` and `addCommits` replace `applyChanges` once it is
public. Fragments do not fit as they are: a signature per change does not
cover a bundle, so a replica would have to unbundle (`readBundle`) and
verify every member, or trust a holder's signature over the bundle (a
weaker claim than §3.2's). Not adopted while experimental.

The Loro fallback has two costs the first draft left out: a hash over
`exportJsonInIdSpan`'s output must be stable across Loro releases (or the
signatures break on upgrade, so the scheme must be versioned or hash the
binary update instead), and (peer, counter) ids let a peer send two
different changes under one id unless every peer checks for it.

Yjs fits the schema best (21/23) and is fastest, and gives §3.2 nothing:
every piece (identity, dependencies, author, forks) would be an envelope
format of ours around its updates.

## The sync plugin

`src/typescript/markdown-editor/src/lib/editor/live/sync-plugin.ts` (the
session) and `live/index-map.ts` (the index map), over the adapter. Revised
after its review (a reviewer with eleven scratch tests); what changed is at
the end of this section.

**Opening a live session.**

```ts
import { createEditor } from '@joinezco/markdown-editor'
import { ed25519Signer, initLive, liveSession } from '@joinezco/markdown-editor/live/sync-plugin'

await initLive() // Automerge's wasm (or `initializeBase64Wasm` from `@automerge/automerge/slim`)
const session = liveSession({
    signer,                 // storage's Signer: { id: hex Ed25519 public key, sign(bytes) }
    id: noteId,             // the note's id (front matter `id:`): every message carries it
    ports: [port],          // MessagePort-shaped; several notes' sessions may share one
    // changes: saved,      // start from a sidecar (verified like a peer's), or
    // join: true,          // start empty and take the note from a peer (read-only until then)
    // pause: 750, verify, message: () => authHead, maxHeld: 1000, chunkBytes: 256 * 1024,
})
const editor = createEditor({ element, content: markdown, extensions: [session.extension] })
```

Without `changes` or `join`, the session makes the Automerge document
from the note the editor opened, as its first change. The session's
surface: `extension` (brings `AutomergeSchema`, and live mode:
`editor.storage.liveSession`), `connect(port)` / `disconnect(port)` /
`resync()`, `flush()` (end the pause now; the promise is the signature's),
`authorAt(pos)` → `{ hash, author, time }`, `authorsBetween(from, to)` →
runs `{ from, to, hash, author, time }` (the tint's input), `save()` (the
changes with their signatures: the sidecar), `read()` (the note as the CRDT
holds it, read whole: not per keystroke), `heads()`, `signatures` (the
table, by change hash), `rejected` (`{ hash, author, reason }`), `ready`,
`fileReads`, `settled()`, `destroy()`. Also exported: `ed25519Signer()` (a
WebCrypto key as a `Signer`), `verifyEd25519` (the default `verify`),
`LiveMode` (live mode without a session), `unknownContent(doc)`. A session
made before Automerge's wasm is initialized throws saying so.

**Design.**

- *The index map.* With every node a block, the Automerge text is a
  function of the ProseMirror document: one unit per node (its marker, at
  the opening token) and one per character. `amIndex(doc, pos)` sums, down
  the path to `pos`, each ancestor's marker and the units of the siblings
  before it, from a per-node count cached in a `WeakMap`; ProseMirror
  shares unchanged nodes between documents, so only the path to an edit is
  counted again. No `spans` per keystroke. A test checks the units against
  the binding's `pmNodeToSpans` for every document without inline math,
  and `amIndex` against a count at 40 positions each.
- *Inline math as an embed.* `mathInline` is one embed marker with its TeX
  in a `tex` attr (`EMBEDDED_TEXT`), so a region read back is the region
  written; the published path read the rest of the paragraph into the
  formula, and a peer's edit beside a formula re-read the region and saved
  the corruption on every replica. An edit inside a formula replaces the
  attr whole (no character merge within one formula).
- *A local edit.* At each view update, the previous and the new document
  are diffed (ProseMirror's `findDiffStart`/`findDiffEnd`, which skips
  shared nodes, widened out of a formula); the changed range's units on
  both sides, prefix and suffix trimmed, become operations: with as many
  markers both sides (typing, attrs; the common case) marker by marker
  (`updateBlock` in place, so two peers changing one block's attrs do not
  make two blocks) and the text between diffed on its own; with the same
  characters and other markers (wrap, lift, split, join) markers inserted
  and deleted between characters, which keep their identity; otherwise
  delete and insert. Typed text gets explicit marks only where Automerge's
  expansion (`after` for an inclusive mark, `none` otherwise) would not
  give it what ProseMirror has.
- *One change per pause.* The operations wait; the pause (750 ms quiet, a
  selection moved without an edit, the focus leaving the note, a peer's
  change arriving) runs them in one `A.change` with the message, signs the
  change's hash with the `Signer`, records the signature by hash, and
  sends `{ bytes, signature }` to every port.
- *Actors and authors.* Automerge writes `author` on an actor's first
  change only. An actor's first change (seq 1) binds the actor to the
  author it names; a later change of a bound actor must name that author
  or none, and is verified under the bound author's key; a later change of
  an actor not yet bound waits for the first. A first change naming no
  author, a change naming another author than its actor's, a bad or
  missing signature are refused.
- *Peers.* Every message is an envelope `{ v: 1, doc: id, t, … }`, so the
  sessions of several notes share a port (beside the vault's
  `serveSync`). On connect, and on `resync()`, each side sends its heads;
  the other answers with the signed changes since the heads it knows, in
  parts of at most `chunkBytes` (256 KB), and asks for what it lacks (a
  `need` with its own heads and the missing hashes). A change held for its
  dependencies makes the session ask its sender for them, so a change lost
  on the way is sent again when the next one arrives. A received change is
  verified (the decoded change goes to `verify` too: deps, message, time,
  for an auth log to judge it at its causal position), applied once its
  dependencies are in the document, then forwarded. At most `maxHeld`
  (1000) changes are held; past it the oldest is dropped (and listed).
- *Failures.* A change that verifies but that Automerge will not take (a
  second author assignment for an actor, say) is refused with the error as
  the reason, and the queue goes on (it once wedged every later change); a
  change that cannot be shown in place re-reads the note whole; an edit
  that cannot be written re-reads it too.
- *Roots.* A change that replaces the document's root (`text`), or two
  first openers' roots meeting, re-reads the whole note: Automerge keeps
  one root on every replica (the put with the greater op id), the other
  opener adopts it, and the authorship index is replayed from the history
  (the patches alone do not say which root shows). What the losing opener
  typed before the two met is in the losing root, kept in the history,
  not shown.
- *A peer's change in the editor.* The patches (`A.diff` from the heads
  before to after) give the window of the old text they touch; the
  top-level blocks around it (one more each side) are collected as units,
  the patches applied to them, and the result read back (`fromSpans`: the
  binding's `pmDocFromSpans`, formulas given their TeX back); only the
  differing slice is replaced (`addToHistory` false), so the blocks and
  node views around stay.
- *Authorship.* An array of change hashes per Automerge index, updated
  from the patches of every change, local or received, and an index from
  hash to `{ author, time }` built as changes are applied: `authorAt` is a
  lookup (under 1 ms after 200 changes; it decoded the history before, 178
  ms). A block moved (deleted and inserted) is the mover's now: Automerge
  has no move for text; acceptable, and the tint will say so.
- *Live mode for the rest of the editor.* `editor.storage.liveSession.live`
  makes a fence named by a file read and write no file (codeblock.ts):
  the CRDT is the source of truth, and every replica re-reading the file
  on mount was an edit by everyone who opened the note (two identical
  concurrent replacements doubled the text). Writing the file back from
  one owning replica is the UI slice's. `canSave()` is false while the
  note holds a newer schema's content (an unknown block, leaf, mark or
  attr), and the filesystem then refuses to write the note as Markdown
  (which would lose it), with a warning.

**Numbers** (`sync-plugin.test.ts`, "A keystroke in a live session"; two
editors, the second joined over a `MessageChannel`, settled first):

| lines | keystroke median / max (ms) | the pause: 20 keystrokes → one change (ms) | the peer: verify / apply / editor (ms) |
|---|---|---|---|
| 258 | 0.55 / 1.8 | 2.0 | 0.08 / 1.1 / 0.9 |
| 507 | 0.77 / 5.7 | 1.2 | 0.06 / 2.0 / 0.7 |
| 1005 | 0.96 / 10.2 | 1.3 | 0.07 / 3.2 / 1.2 |

The gate (under 5 ms per keystroke at 857 lines) holds at 1005; the test
asserts under 10 ms. The keystroke's own work is the diff and the units
of the changed range; the CRDT work moves to the pause.

**Tests** (`sync-plugin.test.ts`, 68, in the suite): the index map against
the binding (23); the corpus through a session, each document edited in
two places, read back from the CRDT and from a second session loaded from
the saved signed changes (23; marks on inline atoms the known loss, inline
math now kept), no fence reading its file; the edit round (12 edits, one
change per pause); the pause's three endings; two editors over a
`MessageChannel` converging on concurrent edits, each character its
author's; three replicas in a line refusing a change signed by the wrong
key, one impersonating Alice's actor and an unsigned one, never
forwarding them; a peer's non-JSON mark kept unknown; an unknown inline
node with content refused by the adapter; another author on a bound actor
refused, a change that verifies and will not apply refused, and the next
real change crossing; a replaced root read again and editing going on;
two first openers converging; authorship runs and a moved block; 200
changes and a fast `authorAt`; a change lost on the way asked for again; a
join in parts; two notes on one port; the held-changes cap; the verifier
given the decoded change; a newer schema's block keeping the note from
being saved; a formula beside a peer's edit and edited inside, the same on
every replica and in the CRDT; fences named by a file unchanged across two
replicas; the keystroke timings.

**Untested, or not done.**

- Marks on inline atoms (`**[[link]]**`) are still lost: an embed marker
  carries no marks (its attrs could; not built).
- Concurrent structural edits on one block (both peers splitting one
  paragraph, one deleting a list the other types in) are untested.
- A document attribute step never reaches the CRDT (the document has no
  marker; no node in the schema has document attrs today).
- Unknown blocks, leaves and marks from a newer schema are kept and shown,
  and the note is not saved while they are there; they have no Markdown
  serializer (TODO in the adapter).
- Live mode is read when a fence's view is made: a session started on an
  open editor (the UI slice's "Edit live") must rebuild the fences' views.
- The transport is in-memory `MessagePort`s in the tests; nothing is
  persisted by the session (the sidecar is `save()` and `changes`), and
  there is no reconnection policy beyond `resync()`.
- Undo across a peer's edit is untested (remote changes are kept out of
  ProseMirror's history).

**What is left for the editor UI slice** (someone else, on this plugin):
the `live` host option and the "Edit live" palette command (opening a
session over the vault's transport and storage's port protocol, the
sidecar in `.vault/live/<docid>/`, the fences' views rebuilt), the
authorship tint and hover (`authorsBetween`, `authorAt`), the file of a
fence written back by one owning replica, suggestions as a workspace (a
commenter's changes held beside the document, accepted by a contributor's
change depending on them: the dependency is the plugin's, the hold and
the UI are not), the auth log judging a change at its causal position
(`verify` gets the decoded change; the log is not here), presence and
cursors, and the status line ("verified to …", "waiting for …", from
`heads()` and `rejected`).

**What the review changed** (each with its test): the work queue no
longer wedges (a failure is a refusal with its reason, and the queue goes
on); an actor's author comes from its first change, never from a later
one; a root put re-reads the note, and a second first opener adopts the
winning root; live mode stops fences reading and writing their files;
`authorAt` reads an index, and `authorsBetween` gives runs; held changes
are capped, heads go both ways with needs and replies in parts, and every
message is an envelope naming its note; `verify` gets the decoded change;
the wasm requirement is checked and `initLive` provided; a newer schema's
content blocks the Markdown save; inline math is an embed with its TeX in
`tex`.

## What it changes in the RFC

§3's "Binding: `@automerge/prosemirror`" becomes "Automerge, with the
binding's schema adapter and traversal and a sync plugin of our own (the
binding's costs 30 to 126 ms per keystroke on 258 to 1005 lines; ours
under 1 ms)". §3.2's "Open: whether `@automerge/prosemirror` carries the
editor's schema" is answered: through a generated adapter, 20 of 23
documents byte-identical; inline math (an inline node with content) and
marks on inline atoms are lost, the first only by Automerge's model. §3.2's
"`author` … the writer's device public key" needs: on an actor's first
change, mapped for the rest. The test §3.2 asks for ("a round trip of the
corpus through the adapter is byte-identical") is "The corpus through the
Automerge adapter" in `bakeoff.test.ts`, asserting 20 identical and the
three known losses.

## Running it

From `src/typescript/markdown-editor`, with `CHROMIUM_BIN` set:
`./node_modules/.bin/vitest run bakeoff sync-plugin` runs the assertions
(about 100 tests, a few seconds each file). `BAKEOFF_MEASURE=1
./node_modules/.bin/vitest run bakeoff-measure` runs the measurements
(124: every binding, the edit rounds and merges of Loro and Yjs, the
keystrokes, the peers' changes, the `spans` profile, the Loro and Yjs
probes) and writes `tmp/bakeoff/` (results.json, table.md, remote.json,
profile.json, changes.json; `sync-plugin.test.ts` writes
sync-keystrokes.json). Timings are from single runs on the 12-vCPU VM and
vary by up to a factor of two between runs.

## Dependencies

Runtime: `@automerge/automerge` and `@automerge/prosemirror` (its
doc-to-CRDT and CRDT-to-doc). `loro-crdt`, `loro-prosemirror`, `yjs` and
`y-prosemirror` are devDependencies, loaded only by the measurement file.
