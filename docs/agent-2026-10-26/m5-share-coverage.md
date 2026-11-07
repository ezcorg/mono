# Mission 5, stream `share-coverage`: a share's coverage, evaluated when asked

Branch `wip/share-coverage`, worktree `/work/wt/share-coverage`. Matrix:
`src/typescript/markdown-editor/scenarios/accept-share-coverage.scenario.mjs`
(`share-coverage-*`). Budget 6 h, from 20:22Z.

The maintainer, on mission 4's "attachments added after sharing, and
reactions, do not cross a share, because a share's signed paths are fixed
when it is made": "Why are they fixed, rather than evaluated by the owner
of the file when requested by a peer?"

## Design (written before the code)

### The rule

    covered(share, path) =
        path is a vault path (normalized, no `..`, not absolute)
      ∧ no segment of it is hidden (`.vault/`, `.settings/`, `.x`)
      ∧ ( path ∈ metadata.paths or metadata.files      -- what the share took
        ∨ path ∈ some coverage record's files          -- what the owner extended it by
        ∨ path is directly in a folder entry of either -- the comment folder's documents
        )

Evaluated by every replica, from what it holds: the signed metadata and
the **coverage records** in its auth log. It is what each side serves
(the sync's scope), what it accepts (the scope again, and the share's
`admit`), and what the editor counts as the share's (`inShare`: fences,
going live, opening a note on a joiner). "At" is implicit: a replica
evaluates at the auth records it holds now, so coverage only grows as
records arrive.

A **coverage record** is a new kind in the share's auth log, beside the
grant: `{ kind: 'coverage', files: { <path>: <version id> }, prev,
issuer, time, id, signature }`. It verifies only when its issuer is the
share's admin (the admin tier key, or a device an admin grant names) and
every path in it is a vault path, not hidden. Records are a union
(monotone, like grants): coverage never narrows. Narrowing would be
meaningless for privacy (a holder that has the bytes keeps them) and would
need ordering between two admin devices. TODO: an owner's "stop sharing
this file" would be a new share.

The version id beside each path is the head the owner covered it at: the
owner's vault offers nothing of that file from before it (as for the
files taken at creation, `metadata.files`), and that version is admitted
unsigned as `metadata.files` are (a vault without a signer).

### Who extends it: the owner, and only by the owner's own write

"The owner" is **a key holding admin in the share** (the sharer's device;
any device the admin grants admin). Decided: no `extend` capability on a
lower grant. A contributor's grant lets them write the share's notes; it
never lets anything of the host's vault into the share. (Adding an
`extend` flag to grants is a TODO; it is one more check in `verify`.)

Only the owner's replica, which holds the vault, makes records
(`followShare`, the vault's side). It evaluates live from its own vault
(shape a, below) and signs what it finds (shape b), so the decision is the
owner's and the result travels. What it covers:

1. **The embeds, images and doodles the owner names by an explicit act**
   (revised in the fix round; first built as "what an owner key's
   version introduced", which the critique broke: an owner's save says
   who saved, not who wrote). Only the owner's editor knows an act: its
   person typed or pasted the part into a covered note (a paste from
   outside the note, or of text of theirs copied here; a typed part only
   where the text it replaced was theirs too: each range this person
   inserted is kept for the session), or accepted a suggestion here with
   ✓. It calls `follow.name`. Never an act: an undo or a redo, a restore
   or an undo of one change from the history panel, a tool's edit, a
   rename rewriting a link, a load or refresh, a fence reading its file,
   the session's import, a peer's change, an internal paste of others'
   text, a drag. What comes in by those is tainted (`follow.taint`,
   persisted per link text in `.vault/shares/<id>.taint.json`) until the
   person names it. The follow reads nothing from the note's versions.
   Each file named that exists, with what it embeds, is covered; one not
   there yet waits for its file (this session).
2. (Superseded: the live-render flag `writing` is gone with rule 1's
   version diff.)
3. **The comment folder of the entry** (`comments/<entry>/`, its own
   documents, not a sub-folder: m4's prefix fix), as today, by the
   folder entry in `metadata.paths`; and now, in it, **the reactions and
   resolutions on its comments** (below).

Excluded, each by construction:

- A contributor's edit naming `secret.md` (a fence, an embed, a moved
  file): its version is the contributor's, never an owner's; live, the
  owner's render of it is a live render, and the contributor's typing a
  remote change. The fence stays a proposal (m4 files-collab), never the
  file.
- A suggestion: held, it is nowhere in the note; accepted by a
  contributor, it reaches the owner as a peer's change. Only ✓ on the
  owner's own replica names its files.
- The owner's next plain edit after a contributor's: its parent already
  has the contributor's embed, so the owner's version did not introduce
  it.
- A commenter's comment document naming another note's folder
  (`comments/secret/x.md`): not in a covered folder; the share's admit
  now refuses a version below `contribute` at a path not covered (it
  only refused hidden and sub-folder paths), and no replica's scope takes
  it.
- What comment documents embed: comments are documents of their writers;
  their embeds are never evaluated.
- `../`, absolute, hidden: never covered, whoever names them (and a
  record naming one does not verify).
- A record signed by anyone but an admin: does not verify.

### Two shapes weighed

(a) **The serving side evaluates live from its own replica on each
request** (the closure of the note's text as it holds it). Simple, no new
record. But a holder serving another holder evaluates from *its* copy of
the note's text, which a contributor writes: a contributor's `![[secret]]`
would be "covered" on any holder. Only the owner can evaluate it (it alone
has the vault and knows which writes were its own), and it is often
offline.

(b) **The owner signs a coverage statement that travels with the data.**
Holders evaluate only the statements, never the text. Chosen, with (a)
inside it: the owner evaluates live from its vault, and signs.

**The offline-holder answer**: a holder serving another holder while the
owner is offline serves exactly what the newest owner-signed records it
holds cover (their union, with the metadata), and takes nothing else;
records travel holder to holder with the grants (`share.hello`,
`share.auth.ids/get`), so a holder that met the owner after a file was
added passes on both the record and the file. What the owner covered while
no holder was online reaches them when one meets the owner, or a holder
that met it.

### Old links

A link names the share id; the metadata stays as signed. Old shares read
as "the metadata's paths plus the records": nothing to migrate, every
link made before keeps working. A replica of before this change refuses
the records (an unknown kind) and keeps its fixed paths. Corrected in the
fix round: a grant made after a record named it as its `prev`, so an old
replica could not verify that grant either (a joiner after the first
coverage could not be served by it); records are now left out of the
grant chain (`AuthLog.head` counts grants only), so it can.

### Reactions and resolutions

They move: a reaction on a **document under `comments/`** (every comment
and reply) is written to `<that document's folder>/<identity>.reactions.jsonl`
(one JSON line each, as before), a document directly in the comment
folder, so the folder rule covers it. Reactions on any other document stay
per-identity state (`.vault/state/<identity>/reactions.jsonl`): they would
otherwise publish an identity's reactions on unshared notes. Reading takes
both, so reactions made before stay; a toggle of one made before takes it
out where it is. A share's replica writes them through the share's log
(`ReactionStore`'s `write`), so a commenter's reaction is admitted as a
comment file and a reader's refused; a joiner's comments get an identity
and so React and Resolve (the comments-3 stream restyles their UI; the UI
is not changed here).

Weighed: a rule of their own (admit `.vault/state/<identity>/` for comment
grants). It would carry an identity's reactions on every note of the
vault, shared or not, and make a hidden path a share's.

### A note covered by two shares

First decided "live with one" (forwarding B's grants to A, or granting
B's holders in A, widens A to B's holders). **Revised on the lead's
reading** (the maintainer listed it among the leftovers to fix): the
owner's replica bridges the two. It is in both sessions; a change by B's
holder is applied to the owner's note, then re-issued into A as the
owner's own change, signed by the owner's key, which A verifies against
A's auth log. Not a widening: A's holders get only text typed into a note
A covers (which they may already see and edit), never B's metadata,
grants, holders or scope; and nothing B's commenter suggests leaves B
(held there, as any suggestion is). Attribution across the bridge:
**the owner's tint** (decided over an unsigned "via" label: a claim the
owner cannot verify for A's holders is noise on a security surface, and
the tint is what the CRDT knows). When the owner is not on the note the
two sessions do not meet, and a joiner's status says so.

## Items

### 1. A share's coverage, evaluated when asked

**Reproduced** (before, m4's open scenarios, still in
`accept-comments.scenario.mjs`: `c1-open-attachment-added-after-sharing`,
`accept-cm-1-attachment-added-while-shared-renders-on-peer`,
`c1-open-resolve-crosses-share`, `accept-cm-1n-reaction-crosses`); my
matrix's first run on the vault change alone showed a second cause: a
**joiner's embeds resolved against the joiner's own vault**, so even a
file that arrived was drawn "not in this share" (and a picture never
looked again).

**Built:**

- storage: `SyncOptions.scope`, a test asked on every request (a list
  fixed at the session's start would not follow coverage as it grows).
- vault `share/auth.ts`: the `coverage` record (`makeCoverage`,
  `AuthLog.cover`, `covered()`, `subscribe`, `coverablePath`); verifies
  only for an admin issuer and vault paths not hidden.
- vault `share/share.ts`: `covered(share, path)` (`Share.covers`); the
  share's sessions, `followShare`'s vault side and `importShare` take
  `scope: covered`; the admit refuses a path not covered below
  `contribute`, and admits the version a record took a file at;
  `replicateShare` syncs at once when a coverage record arrives;
  `followShare` evaluates each new version of a covered note (the rule
  above) and exposes `writing`, `name`, `taint`.
- vault `reactions.ts`: a comment's reactions in its folder,
  `<identity>.reactions.jsonl`, written through the vault's log
  (`VaultOptions.reactionWriter` for a share's replica); old state-file
  reactions still read.
- editor `live/coverage.ts`: on the admin replica, while live, each
  transaction's added embeds/images/doodles: named if this person's (not
  a peer's change, not a load, a file read or the import; a suggestion
  accepted here counts, `ACCEPTED_HERE`), tainted if a peer's
  (`PEER_CHANGE`).
- editor `live/share.ts`: `inShare` is `covered`; a joiner's comment
  index gets the identity and writes reactions through the share's log;
  `heldLinks()` (the same index) for the joiner's link resolution;
  `extensions/wikilink.ts` asks it and `refreshResolutions` after each
  rebuild; `extensions/image.ts` looks for a missing picture again when
  resolutions change.

**Old links**: work as before (metadata paths, plus records).

**Decisions**: admin only extends (no `extend` grant; TODO); records are
a union; a comment's embeds are never evaluated; a newly covered note
comes with what it embeds (the owner's act of embedding it is the
consent, as the share's creation takes a note's embeds); a target named
before its file exists waits for it this session only (TODO: kept).

**Open**: the owner's coverage is evaluated on the versions its follow
sees written: an embed the owner added to the vault's note while the
share was not followed (the share not reopened yet) is covered at its
next write that introduces something, not by itself (TODO in followShare).

### 2. A note covered by two shares is live with both

Built as above (`live.ts`, the bridge block; `sync-plugin.ts`,
`LiveSessionOptions.bridge`, `PEER_CHANGE`). A bridge starts with the
session and on every heartbeat for a share made meanwhile; ends when the
owner leaves the note (`away`) or live mode (`bye`). It keeps its own
sidecar in its share's store; started from it, it takes the editor's note
as it stands (one change of the owner's), never reads its document into
the editor. A session attached again (a plugin registered beside it) no
longer re-creates its document.

**Open** (TODO in live.ts): a B commenter's suggestions are held on the
owner's replica but not drawn there (the workspace reads the editor's own
session), so the owner cannot ✓ them; B's contributors can. Carets do not
cross shares.

## Scenarios and tests

Matrix `accept-share-coverage` (11 scenarios, 22 runs):

- `share-coverage-attachment-after-sharing-{edit,comment}`: test.md, then
  a picture written to the vault, embedded live after sharing: on the
  peer's store and drawn there.
- `share-coverage-contributor-names-secret`: an edit peer pastes
  `![[secret]]` and a ```` ```md secret.md ```` fence: nothing named
  secret in the peer's copy, its words nowhere, no record; still nothing
  after the host's own next typing. Proof it bites: with the editor's
  coverage plugin cut off (`followsOf` → none), this fails on that last
  step (`secret.md` and its versions in the peer's store).
- `share-coverage-suggestion-names-secret`: a commenter's suggested
  embed: held, nothing crosses; ✓ on the host, and then it does.
- `share-coverage-{reaction,resolve}-crosses-from-{host,peer}`.
- `share-coverage-two-shares-live-both`: three browsers, each one's
  typing on the other two, the same text; A's holder has no record by
  B's tiers, no envelope on B's channel, one share.
- `share-coverage-two-shares-commenter-on-b`: B's commenter's comment and
  suggestion never on A; A's words still reach B.
- `share-coverage-two-shares-sharer-away`: the host in test.md: A's words
  not on B, both statuses "sharer away…"; back, they arrive.

m4's four open scenarios in `accept-comments` pass now; their `open`
markers are removed (`c1-open-attachment-added-after-sharing`,
`c1-open-resolve-crosses-share`,
`accept-cm-1-attachment-added-while-shared-renders-on-peer`,
`accept-cm-1n-reaction-crosses`; names kept for the record).

Vault `share.test.ts`, "A share's coverage" (12): an attachment after
sharing and the record first; an embedded note with its embeds and a
picture whose file comes later; a contributor's embed and fence, and the
owner's next edit on top; a suggestion accepted by a non-owner key; a
live render, `name`, `taint`, and a tainted embed dropped and put back;
hidden, `../`, absolute, `./` never (and a record naming one does not
verify); prefix siblings (`plan.md-secret/`, `plan.mdx`, `plan-secret`,
`plan/secret/`, `planned`); a record by a tier key or a contributor's
device refused; a commenter's comment in another note's folder refused at
home, and its embeds not evaluated; a holder serving a holder with the
owner offline (the record and file pass, a contributor's own file and
anything uncovered do not); reactions both ways, a reader's refused, a
note's at home; a share before records. With the owner rule cut (any
author counted, renders read), 3 of them fail. Storage `sync.test.ts`: a
scope test asked each time, growing between exchanges, on both sides.
Editor `shares.test.ts`: the bridge (three people, each one's words on
the others, the B words authored by the owner on A, nothing of B's on A,
the bridge ended with live mode).

## Shots (`shots/m5-share-coverage-*`, 50%)

`1-peer-attachment-{light,dark}-{chromium,firefox}`: the peer's note with
the embed of test.md the host added after sharing, drawn (its heading and
"This editor supports Markdown syntax."). `2-a-typed-*`, `2-b-typed-*`:
A's and B's holders after all three typed: the last item ends "Host wrote
this … Alpha wrote this … Bravo wrote this …" on both, light and dark.

## Gates

- vault `pnpm test:run`: 140/140 (10 files); typecheck 0; dist built.
- storage `pnpm test:run`: 243/243; dist built.
- editor typecheck 0, build 0.
- matrix, both browsers, 2 workers: 21/22, the one failure
  (`share-coverage-reaction-crosses-from-peer`, Chromium: the double click
  selected nothing during the live start's hold) 4/4 alone; `selectWord`
  now checks and clicks again. The two-shares group 6/6.
- `--grep boundary`, both browsers: 89/90; `acc3-away30-edit` (Firefox,
  the settings row's click timed out) passes alone.
- `--grep accept-comments`, both browsers: 105/106; `c2-unread-from-peer`
  (Firefox, the double click selected nothing) passes alone. The
  comment-prefix leak case `c1-critic-unshared-note-comment-stays-home`
  passes in both.
- vitest Chromium, `live/`, comments, comment-margin, embed, image, demo:
  390 passed, 2 failed under load (the bridge test, components "a
  contributor's fences named after hidden paths…") passing alone (67/67).
  Firefox: shares, boundary, share-open 23/23.
- whole `pnpm test:run` (Chromium, under the lock): 1270 passed, 2 failed
  (settings "offers the settings in the toolbar…", components "a second
  fence as a tab") which pass alone (75/75).

## Hours

20:22Z to 21:50Z by the clock, about 1.5 h of a 6 h budget: the design
note 0.3 h, the vault and storage 0.4 h, the editor's coverage and the
joiner's links 0.4 h, the bridge 0.4 h, gates 0.1 h (the slots' waits
aside).

## Fix round (the critique at 6e2c1930), 22:34Z to 23:10Z

Both blockers, one cause: an owner-side write or act counted as the owner
naming a file even when the text was a contributor's.

- **B1** (`share-coverage-critic-owner-undo-of-peer-embed`, live: select
  all, delete, Ctrl+Z re-adding a contributor's `![[secret]]`, which the
  coverage plugin named) and **B2** (the critic's vault cases, not live:
  a rename rewriting a contributor's link as an owner write; a restore of
  a contributor's version). **Fixed** by the lead's direction: the share
  grows only by explicit acts (rule 1 above). The vault's follow covers
  nothing from versions; `live/coverage.ts` runs live and not live, keeps
  per-range provenance, and treats history, history-panel restores and
  tools' edits (`ezco-edit`, from the history panel that landed meanwhile),
  loads, peer changes, internal pastes of others' text and drags as not
  acts. Taints are persisted per link text and lifted only by `name`.
- Tests: the critic's vault cases moved into `share.test.ts` (rename,
  restore, replay of another share's record, a commenter writing the
  owner's reactions file) beside new ones (move of a contributor's embed,
  a taint kept across a reload and lifted by naming, records off the grant
  chain verified by a log that refuses coverage); the matrix gains
  `share-coverage-owner-redo-of-peer-embed` and
  `share-coverage-owner-cut-paste-of-peer-embed` beside the critic's undo
  case, each ending with the owner naming the file by a paste from outside,
  after which it does cross.
- Should-fix (1), the `writing` flag left on: moot, the flag is gone.
- (2) **Reactions impersonation, fixed**: a comment folder's reactions
  file is `<identity>.<device key>.reactions.jsonl`, and the share's log
  admits one only from the key in its name (a commenter's ✅ in the
  owner's file, or an unkeyed `theo.reactions.jsonl`, is refused).
  **Comment files: open, recorded**: a comment's author is read from its
  file name (`theo 2026-… .md`), which any commenter may write; binding
  it to a key changes how every comment is named and read (comments.ts,
  the comment index, the migration of every existing comment), not
  contained in this round. TODO beside `authorOf`'s use in SESSION.md.
- (3) Coverage records carry the share id in their signed body; a record
  of another share the same device administers is refused.
- (4) Corrected above (old replicas, the grant chain).
- **Bridge, open**: A's holders receive the owner's reactions file of the
  note's comment folder, which names B's commenters' comment documents
  (`comments/<note>/<name> <time>.md`) in the lines of reactions on them:
  A learns B's commenters' names and times when the owner reacts to their
  comments. Splitting the owner's file per share (or leaving lines about
  documents a share does not hold out of it) is the fix; not built.

- Found on the rerun: reading a comment folder's reactions files for every
  message of a thread made the card's redraw late enough in Firefox to
  swallow a press (`accept-cm-2-reply-markdown-react-keys`, 1 in 2 on this
  branch, passing on the base): cached for a watched vault, forgotten on a
  change in the folder, a toggle or a rebuild; 3/3 after.
- Rebased on `agent/editor-2026-10-26` (642c6c9b: comments-3 and the
  history panel). The history panel's restore and undo-one-change, and
  tools' edits (`ezco-edit`), are not acts.

Fix-round gates (on the rebased tip):

- vault `pnpm test:run` 144/144; storage 243/243 (before the round's
  storage-free changes); editor typecheck 0.
- matrix, both browsers: 28/28 (the critic's undo and the new redo and
  cut/paste cases included; at 6e2c1930 the critic's case failed in both).
- `--grep boundary`, both: 94/96; `acc2-g-peer-away-edit` and
  `acc3-away30-edit` (Firefox) pass alone.
- `--grep accept-comments`, both: 165/168; `accept-c2-5-wheel-1000`
  (Chromium) fails on the base too (checked with the base's sources in
  this worktree); `comments-3-acc-4-menus` passes alone in both. The
  comment-prefix leak case passes in both.
- vitest Chromium, `live/` and the comment, embed, image, history files:
  411 passed, 6 failed under three units' load in 4 files (peer-files,
  presence, suggestions, sync-plugin), which pass alone 108/108.

Hours: the build 1.5 h, the fix round 0.6 h: 2.1 h of 6.

## Post-acceptance fix round (the acceptance at 6e770149), 23:57Z to 00:50Z (the harness restarted at 00:12Z)

1. **Leak, `sc-accept-3n-owner-copies-peer-embed`: fixed.** Cause: the
   paste was told by a handler of the plugin's own and the paste metas;
   the editor has paste routes of its own (`markdown-paste`'s embed
   snippet) that dispatch with neither, so the owner's paste of a line
   holding the contributor's `![[secret]]` was taken for typing, and named
   it. Now a paste is caught in the capture phase on the document (before
   any of the editor's routes), and a paste names a part only when the
   note has never held that part from anyone else this session (at its
   load or by any act not this person's) and it came from outside the note
   or from a copy of this person's own range; the vault's `name` is
   `strict` for a paste (a tainted part stays tainted). When unsure, it
   does not count: so a file a contributor embedded is never named by
   pasting it, even from outside; the owner names it by typing it.
2. **Item 2, typing at once on two shares: open.** Reproduced in vitest
   (`shares.test.ts`, "bridges typing at once", an expected failure now):
   a holder's word just typed vanished from her own note a frame later.
   Probable cause: a session shows a peer's change by `patchEditor`, which,
   when concurrent edits meet in one top-level block (the list), replaces
   the whole block; the bridged session takes that editor step for an
   owner's edit and sends a delete and re-insert of the whole list, signed
   by the owner, against which the other side's concurrent keys land in the
   wrong place. The fix: replay the first session's Automerge patches into
   the other's document (their texts agree once both have flushed) instead
   of the editor's step, and have each session skip the other's peer
   transactions. Not built in the round's hour; the scenario stays open.
3. **A newcomer while the owner is offline: by design**, now said in the
   README and the scenario's `open` reason: a link names the owner alone;
   holders serve the holders they have met.
4. **Reopen: fixed.** A thread is resolved when its latest ✅ or
   reopening, across every identity's reactions (by time, then identity),
   is a ✅; Reopen writes the reopener's own `reopened` mark; reaction
   times are to the second now (minute-stamped lines still read).
5. **The holder's conflict copy when the owner went offline:** the live
   writer's hand-over (the owner's last save arrives after the holder
   took over), not this stream's; SESSION.md.
6. "sharer away…" now only on a note the sharer bridges (the sharer says
   `bridged` on both sessions each heartbeat). The proposal bar's "new
   file" for an existing file, its place, and the rest: SESSION.md.

Rebased on `agent/editor-2026-10-26` (suggest, chrome-2, history): only
document conflicts; codeblock, config, storage and vault dists rebuilt.

Found while rerunning, and fixed:

- In Chromium a paste ProseMirror cannot read at once is taken through a
  hidden element a moment later; the paste flag, cleared in a microtask,
  had gone, and the owner's own paste from outside named nothing
  (`share-coverage-attachment-after-sharing-*` failed in Chromium). The
  flag now stays until the paste's transaction comes (a second at most).
- "bridged" is said as each connection is taken, not only on the
  heartbeat (B's "sharer away" came too late in Firefox).
- A resolution or a reopening is one write (`Reactions.mark`), so one
  redraw: two writes redrew the card under a press
  (`cm2-2-resolve-by-menu`, `comments-3-acc-4-menus`).

Gates, rebased on `agent/editor-2026-10-26` at fadd8e1a:

- vault `pnpm test:run`: 144/144; editor typecheck 0.
- matrix (with the acceptance's cases), both browsers: 48/48 passed;
  open 4 runs: `sc-accept-4-owner-offline-two-holders` (both, by design:
  the newcomer step), `sc-accept-5-two-shares-three-type-at-once` (open:
  failed in Firefox, passed in Chromium this run). The leak case
  `sc-accept-3n-owner-copies-peer-embed` and the Reopen case pass in both.
- `--grep boundary`, both: 104/104.
- `--grep accept-comments`, both: 166/168; the two Firefox failures
  (`accept-c2-2n-resolved-no-reopen-button`, `comments-3-acc-7an-long`)
  pass alone (3/3 and 1/1).
- vitest Chromium, `live/`, comments, comment-margin: 373 passed, 2
  expected failures (the bridge's typing at once among them), 0 failed.

Hours: 2.1 h before, about 0.9 h in this round: 3.0 h of 6.

## The bridge behind a setting (the lead's hour, 00:50Z to 01:15Z)

- **`live.bridge`, off by default** (settings.ts, docs/settings.md): off,
  a note in two shares is live with one, as before this stream, and the
  sharer's detail says "live with this link only: the other link's people
  are not live with you" (`share-coverage-two-shares-bridge-off`). The
  bridge's tests turn it on. (A first wording, "the other link's people
  see your edits when you save", was not true: the other link's holders,
  live by default, wait for a live note nobody gives them, and do not take
  the saved file in meanwhile; the scenario showed it.)
- **The fix tried, not landed**: each session given its partner's text by
  Automerge's own diff (`A.updateSpans` of the partner's spans after a
  peer's change was shown) in place of the editor's step, and each
  bridged session skipping its partner's peer transactions. The
  concurrency vitest still failed (a holder's word, just typed, gone from
  her note: now `C1` rather than `C2`), and
  `sc-accept-5-two-shares-three-type-at-once` got worse (no side's words
  reached the others while all typed; typing one after another still
  passed). Reverted. Untested hypotheses for the next try: a session not
  ready (or attached anew) when its partner's text came, so the text it
  later gives back lacks the other's latest keys; or a holder's sync
  answered from a bridge's document made with \`create\` (a second root),
  whose root replacement takes a concurrent key with the old text. The
  bridge stays off by default; the vitest stays an expected failure and
  the scenario `open`.

Gates on the tip, rebased on `agent/editor-2026-10-26` at b80527c2
(settings.ts's key list conflicted with doodle's keys: both kept): vault
144/144; editor typecheck 0; matrix both browsers 50/50 passed, open 4
runs: `sc-accept-4-owner-offline-two-holders` fails in both on its
newcomer step (by design); `sc-accept-5-two-shares-three-type-at-once`
passed in both this run but failed earlier in the hour (with the bridge
on): not reliable, so the default stays off and the case `open`.
`--grep boundary` both: 104/104. Hours: about 3.4 h of 6.

## Final-pass fix (data loss, `final-m5-share-coverage-a2-bridge-off-live-with-one`), 01:50Z to 03:00Z

**Seen**: with `live.bridge` off, a note in two shares; the owner live
with A. B's holder goes live: its keys are held "waiting for the note
from …" under "live · verified", and what it types is never shown or
saved.

**Cause**, two parts, both on the owner's replica:

1. Nobody listened on B's live channel. The owner listens on a share's
   channel only once it has run a session (or a bridge) on it; with the
   bridge off and the session on A, B's holder's connection stood (the
   relay keeps it) with nothing behind it. The joiner counted it as a
   note "on its way" and held its keys for the full 30 s, then let them
   go onto a note taking no typing (`editable` is false until the
   document comes): lost.
2. Had it been heard, `takeFor` answered `bye` on the doc id `''` (or a
   slot's), which a joiner's session drops unheard (`receive` checks the
   id).

**Fix** (`live.ts`, `status.ts`):

- Off, `startBridges` still listens on the channel of every other share
  of the note this replica administers (`acceptOn(…, takeFor(other))`).
- `takeFor` answers a holder of such a share (bridge off, no slot left on
  another note of that share) with `bye` and `why: 'other-link'` on the
  note's own id, and closes.
- The joiner, hearing it from an admin of its share (no one else may put
  it off live), leaves live mode (`giveUp`, then `stop`): the note is
  editable as when not live, autosave writes it through the share's
  sync. `LiveStorage.notLive` says why; the status reads "not live: the
  sharer is live on this note by another link; your edits are saved"
  (the edits part only where the holder may write). Cleared on the next
  start or another note.
- No answer at all (the existing hold's waits: 6 s with no connection,
  30 s with one): the hold no longer lets the keys go onto the note not
  editable; `liveByDefault` gives up live first (`no-answer`: "not live:
  no answer from the sharer"), then lets them go, typed into the note.
- Test surface: `state().live.notLive` (testing.ts, README).

Weighed: answering with the note itself (a read-only session from the
owner's CRDT on B's channel): that is the bridge, which is off for its
open concurrency bug. Going not live is what the sharer-away case does.

**Left, SESSION.md**: the owner's live save of the note reaching B's
store just before B's save makes B's a conflict: B's words go to a
conflict copy with the notice (kept, not merged). The scenario accepts
the note or its copy and logs which (1 of 2 runs each).

**Verified**: the case (its ending changed: not live, said so, and the
words saved in B's store, the note or its copy; the old last check,
"not on the host", logged only, since the host may take them by sync);
`shares.test.ts`: "bridge off: a holder of the other link is answered
not live…" and "a joiner whose live start gets no note in the hold's
wait ends not live, its held keys typed into the note" (Chromium and
Firefox, 7 passed, 1 expected fail).

Gates: editor typecheck 0. The case, both browsers: 2/2 (before: 0/2,
"the left-out holder keeps its own words"). `--grep accept-share-coverage`,
both: 50/50, open 4 runs as before (`sc-accept-4-owner-offline-two-holders`
by design, `sc-accept-5-two-shares-three-type-at-once` the bridge's open
concurrency). `--grep boundary`: Chromium 56/56, Firefox 55/56
(`grant-boundary`, the `/embed` menu not shown in 5 s, passes alone 1/1).
vitest Chromium: shares, status, boundary, join, share-open, live,
presence, peer-files 92 passed, 1 expected fail; Firefox shares 7 passed,
1 expected fail. About 0.6 h.
