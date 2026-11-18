# Agent engagement 2026-10-26: the editor, eznote and peer-to-peer

The review document for the branch `agent/editor-2026-10-26`, written by
Claude (Fable 5.1) running unattended, with Opus subagents building the
streams. Read this before the diff. Each stream has a note of its own in
this directory; screenshots are under `shots/`.

> **Since this document (2026-11-17, mission 8, on
> `agent/icanhaz-2026-11-13`):** the maintainer used the release builds
> and ten things changed in the editor and eznote: the first tab's
> border, the title bar's centre line (35px heads), "Nested list to …"
> in the selection menu, no panel headings, the Files panel redesigned,
> the pane bar's three stages when there is no room (and
> `createWorkspace({ chrome: 'window' })` with two inset properties);
> in eznote every editor feature on (comments included), one title
> row, the row as the title bar on Linux (`client`, `plain`, `system`),
> and what was measured about wheel scrolling. What changed, the
> commits, before-and-after shots and how to try each:
> [`docs/agent-2026-11-13/README.md`, "Mission 8", C and D](../agent-2026-11-13/README.md#c-markdown-editor).
> The packages' own READMEs and `src/typescript/markdown-editor/CLAUDE.md`
> are current; the text below is as it was at the end of mission 5.

## What the branch contains

| Commit | What | Why | How to try it | Status |
|---|---|---|---|---|
| bcb86d9 | `CHROMIUM_BIN` as Playwright's Chromium in the three browser suites and `shot.mjs` | the suites could not launch Chromium in this image | `CHROMIUM_BIN=/path/to/chromium pnpm test:run` | landed |
| b162ee9 | The two front matter design proposals (notes and shots) | B's design round | read [b-proposal-1.md](b-proposal-1.md), [b-proposal-2.md](b-proposal-2.md) | landed (docs) |
| 582b0a5 | Front matter edited as the note's own text: no node view, a values line at rest, settings `frontMatter.summary`/`quiet` | B | demo: ↑ from the title into the YAML; `summary` in the settings | landed, gates green (517 editor, 90 vault) |
| 7b7bd4f | A terminal in a note as a code window; eznote's PTY plugin; the `terminal` host option; icanhaz-web on the editor's block | C | eznote: `/term` Enter; the demo refuses | landed, gates green (528 editor, 114 codeblock, cargo fmt/clippy/test, eznote build, icanhaz-web typecheck); not run on macOS |
| afe1e9c | Vault video/audio/PDF played in a note; provider players (YouTube, Vimeo, SoundCloud, Bandcamp, CodePen) as click-to-load sandboxed cards; the own-line seam; bare URLs round-trip | D | demo: the "Embeds" note | landed, gates green (574 editor) |
| 7d4d66c | Open Graph link previews: the `linkPreview` host interface, cache, own-line card on D's seam, hover card, `{.nopreview}`, eznote's command, the demo route | E | demo: a URL on its own line | landed, gates green (622 editor + 5 node, cargo test 13, eznote build, icanhaz-web); eznote's command not invoked in a window |
| a63ec32 | The code-tabs caret test accepts a node selection | a load flake seen by three streams | | landed |
| 115d647 | Storage: the transport interface, `MessageChannel`/memory adapters, `framedPort`, log replication, tombstones/moves/graph-pure tie-break, signed-version verification. Vault: share keys and tiers, `createShare`/`joinShare`/`shareLink`, grants, grant-gated serving, follow and import | A2/A3 | storage `sync.test.ts`, vault `share.test.ts` | landed, gates green (storage 151, vault 111, editor 622); two review rounds |
| b94a501 | Live mode's CRDT: the corpus and bake-off (Automerge chosen), the schema adapter, a sync plugin of our own (0.55–0.96 ms/keystroke), signed changes per pause, have/need sync, authorship index | A1 + A5-prelude | `live/sync-plugin.test.ts` (68); `BAKEOFF_MEASURE=1` for the other bindings | landed, gates green (740 editor + 10 expected fails) |
| 404698a | `src/rust/iroh-web` + `@joinezco/iroh-web`: iroh built for the browser (relay-only, nothing published, channels as ALPN suffixes, a worker-owned endpoint with a credit window), `irohTransport()` in storage's shape; `framedPort`'s length bug | A4 | `src/typescript/iroh-web`: `pnpm run test:run` with the proxy variables unset (skips without a relay) | landed; gates green (cargo fmt/clippy both targets/test 7, package build+typecheck, 8 browser tests through n0's relay) |
| a4cf68e | The editor's sharing and live mode: "Share this note…", "Open share link…", the status line, "Edit live" with the sidecar and one writer, changes judged against the share's grants, suggestions with Accept/Reject, "Show who wrote what", presence | A5 | `live/live.test.ts` (17, through the editor's options); shots `a5-*` | landed, gates green (758 editor + 10 expected fails); memory transport only; causal position not yet (noted) |
| bde1926 | The demo shares a note: `?peer` (two panes over an in-memory network), `?iroh` (two windows over n0's relays); `deviceTransport` in iroh-web; the dependency kept soft | A6 | `pnpm dev`, then `/?peer` and the palette's "Share this note…" | landed, gates green (761 editor); eznote not wired (no `wasm-bindgen-cli` in its CI image) |
| d045b6b…e280b37 (eleven commits) | The editor's own round-trip bugs: tables keep alignment, padding and delimiters (and escape `\|`); a plain fence stays plain (a muted "text" label never written); dividers, `&nbsp;`, line breaks and list spacing written as read; a quote under its paragraph; CRLF and the file's final newlines kept in the file layer | the invariant above everything, exposed by the corpus | `corpus-round-trip.test.ts`; each syntax's suite | landed, gates green (856 editor + 5 expected fails, 114 codeblock); reviewed (a regression in the first cut fixed) |
| 24acc80 | Code block windows and tabs at any depth (list items, quotes, callouts); stand-ins numbered over nested fences; focus follows a tab press | mission 1; two bugs found on the way | demo: a fence inside a list item; two adjacent ones there | landed, gates green |

## Baseline (main at e32d76e, 2026-10-27, 12 vCPU / 32 GiB, NixOS VM)

Everything from a fresh clone: no `node_modules`, no `target/`. Times are
wall clock, warm pnpm store (the image had one), cold TypeScript and Rust.

| Step | Result | Time |
|---|---|---|
| `pnpm install --frozen-lockfile` | ok | 9s |
| `pnpm --filter "@joinezco/markdown-editor^..." run build` | ok | 6s |
| markdown-editor `pnpm typecheck` | ok | 7s |
| markdown-editor `pnpm test:run` | 499 passed, 54 files | 31s |
| codeblock `pnpm test` (unit, browser, e2e) | 113 passed, 10 files | 74s |
| storage `pnpm test:run` (Node and Chromium) | 113 passed, 5 files | 3s |
| vault `pnpm test:run` | 90 passed, 8 files | 2s |
| eznote `pnpm build` (with its dependencies) | ok (a chunk-size warning) | 18s |
| eznote `cargo check` (src-tauri) | ok | 1m15s |
| icanhaz-web `pnpm typecheck` (with its dependencies) | ok | 17s |

Not mine, found at the baseline:

- **Chromium does not launch in this image.** Playwright's download
  (`chromium-1243`, the headless shell too) fails on `libgbm.so.1`: the
  image's nix-ld library directory lacks mesa's gbm, glib, dbus, cups and
  pango. The system Chromium (`CHROMIUM_BIN`) fails too, from inside and
  outside the dev shell: the login environment's `LD_LIBRARY_PATH` carries
  an `alsa-lib-1.2.16.1` built against glibc 2.43, newer than the loader's
  2.42, and `dev` adds `/run/current-system/sw/lib`, which holds the same.
  Workaround, outside the repository: `/work/bin/pw-chromium`, a wrapper
  that unsets `LD_LIBRARY_PATH`, extends `NIX_LD_LIBRARY_PATH` with those
  libraries from the system Chromium's closure, and execs Playwright's
  Chromium. In the repository: the three vitest configs and `shot.mjs`
  take `CHROMIUM_BIN` as Playwright's `executablePath` when it is set
  (unset in CI: nothing changes). codeblock's puppeteer e2e already took
  `CHROME_PATH`; the same wrapper serves it.
- codeblock's e2e suite defaults to `/usr/bin/google-chrome` on Linux:
  without `CHROME_PATH` four of its files fail here. Not changed.

## Final gates on the branch (c43aeab, 2026-10-27)

| Gate | Result |
|---|---|
| markdown-editor `pnpm typecheck`, `pnpm build` | ok |
| markdown-editor `pnpm test:run` | 856 passed, 5 expected failures (the round trips still open), 135 skipped (measurements behind env flags) + 5 Node |
| codeblock `pnpm test` | 114 passed |
| storage `pnpm test:run` (Node and Chromium) | 152 passed |
| vault `pnpm test:run` | 111 passed |
| iroh-web `cargo test`, clippy (host and wasm32), fmt; package build and browser suite through n0's relay | 7 + 8 passed |
| eznote `pnpm build`; src-tauri `cargo fmt --check`, `clippy --all-targets -D warnings`, `cargo test` | ok, 13 tests |
| icanhaz-web `pnpm typecheck` (with its dependencies built) | ok |
| `cargo fmt --all --check` | ok |
| `cargo check --workspace --all-targets` | stops at `cel-cxx-ffi` (Bazel needs `/bin/bash`): environmental, see "Gates not run" |

The suites were run with `CHROMIUM_BIN=/work/bin/pw-chromium` (the
image gap at the top) and the relay suite with the proxy variables
unset. A code-tabs caret case and an embeds keyboard case fail now and
then under a load above 10; both pass alone and on a calm rerun.

## Streams

| Stream | Note | Built by | Reviewed by | Status |
|---|---|---|---|---|
| 1. Code tabs nested in lists | [code-tabs-nested.md](code-tabs-nested.md) | lead | (none: the loop's proof) | landed (24acc80) |
| A. Peer-to-peer | [a-bakeoff.md](a-bakeoff.md) (A1 + the sync plugin), [a-sync.md](a-sync.md) (A2/A3), [a4-iroh-web.md](a4-iroh-web.md) (A4) | Opus ×3 | Opus (fresh) each | A2/A3 landed (115d647); A1 and the sync plugin landed (b94a501); A4 landed (404698a); A5 landed (a4cf68e); A6 landed (bde1926: the demo's two contexts; eznote not wired) |
| B. Front matter | [b-front-matter.md](b-front-matter.md) | Opus (B2's author) | Opus (B1's author) | landed (582b0a5) |
| C. Terminal in eznote | [c-terminal.md](c-terminal.md) | Opus | Opus (fresh) | landed (7b7bd4f) |
| D. Rich embeds | [d-embeds.md](d-embeds.md) | Opus | Opus (fresh) | landed (afe1e9c) |
| E. Open Graph previews | [e-link-previews.md](e-link-previews.md) | Opus | Opus (fresh) | landed (7d4d66c) |

## Critiques and what changed because of them

### B. Front matter: two proposals, two critiques, one decision

Two Opus subagents each built a throwaway prototype and shot it
([b-proposal-1.md](b-proposal-1.md): a properties table with typed
values over the YAML, a source view on ⌘/, "6 properties" at rest;
[b-proposal-2.md](b-proposal-2.md): the YAML as the node's own text
block in the note's face, no node view at all, one muted line of the
values at rest). Each then critiqued the other. They converged: B2's
mechanics (one text block, no second editor, byte-for-byte for free,
the values line at rest) with B1's typed touches (links drawn as their
name, auto-quoting a `[[link]]`, a real YAML check) and B1's point that
indentation-sensitive YAML cannot be judged in a serif. B1's critic
rejected the always-visible hint line, the tinted rows and "N
properties"; B2's critic rejected YAML in a proportional face as the
only editor and the values line as more than "nothing shown until
wanted". The lead's decision: B2's design, the open YAML in a
monospace face at the chrome size, the values line at rest behind
`frontMatter.summary` (`properties` by default, `count` and `none`
offered; the default is a question for the maintainer), no table, no
source view. B2's author builds it; B1's author reviews the diff.

### B. The build, reviewed

B1's author reviewed the built hybrid (513 tests green): ready to land
after two fixes it found by driving the demo with real keys: the fold
switch did nothing in an editor made with `settings: false` (the view
read the setting and never `storage.autoCollapse`), and Enter after a
bare `key:` wrote `  - `, turning a map someone was about to type into
a list of maps. Also: the values line at 1000 wide hid the links past
its ellipsis (the full text now in its `title`, links first), a doc
comment displaced in `suggestion-menu.ts`, and tests to add (`settings:
false`, settings arriving late, an `id`-only block, the long line). The
reviewer would default `frontMatter.summary` to `count`; the lead kept
`properties` and recorded the question.

### C. Terminal: the critique found a leak

A fresh reviewer read `terminal.rs` and counted the running app's
children: about 270 live shells for two terminals on screen, one burst
per Vite HMR storm. The builder's comment claimed a page reload makes
`Channel::send` fail and so kills the session; in tauri 2.10.3 `send`
fails only when `webview.eval` fails, and a reloaded webview still
exists. The fix asked for: sessions keyed by webview label, killed on
the plugin's `on_page_load` and on window destroy, and closed from the
page on unload; a Rust test of the session table. Second finding: the
prompt's `\[` `\]` drawn literally was not the environment but
`$SHELL`, which under the dev shell names a bash built without readline;
the passwd shell is to be preferred. Third: a blocking `write_all`
inside an async command (`spawn_blocking`). Also asked: resize and exit
asserted in the tests, `portable-pty` under the desktop `cfg`, the
terminal's field without file actions. Accepted as is: the terminal as
a code block with its own tab, the `Channel`, the permissions, the
chrome, the refusal line, the icanhaz-web cleanup. Pre-existing fence
round-trip losses the reviewer found (words after the info string
dropped; an empty fence in a list item gaining a blank line; `~~~`
rewritten) go to SESSION.md.

### A1. The bake-off, reviewed

A fresh reviewer re-ran the suite (45 tests, 3 s), probed Automerge
directly and read the published plugin: the method is sound (the
sidecar path, fair comparisons), the `spans` diagnosis is measured and
matches the code (four calls per one-step transaction, no cheaper mode
upstream; `spans` is linear, about 37 ms per call at 857 lines, so any
per-keystroke design that calls it fails the gate: the index-map plugin
is the plan, not a fallback). Corrections asked: Automerge's `author`
is set only on an actor's first change, so a verifier needs that change
and `author` is a claim the signature authenticates; `receiveSyncMessage`
applies at once, so signatures travel on their own and changes are
verified before `applyChanges`; Automerge 3.5's experimental
`addCommits`/`addFragments` to be read before designing our own layer.
Hygiene: the six CRDT packages were runtime dependencies (only Automerge
stays; the rest devDependencies behind an env-flagged measurement
file); fixtures edited around editor round-trip bugs are restored as
known-failing tests. Adapter nits (`JSON.parse` on a peer's mark value
can throw; mark attrs stringified in key order; node-mark steps skipped
silently; no guard for a new inline node). The reviewer's and the
lead's recommendation agree: Automerge, our own sync plugin.

### D. Embeds, reviewed

A fresh reviewer probed every link form and the cards: the syntaxes,
the vault media, the card design, keyboard reach and the settings
plumbing were fine; not ready to land as built. Two high findings: the
new bare-URL form was kept even when the text beside it changed
(typing after a bare URL saved `https://x.comabc`, a different target;
deleting the space before it dropped the link: a regression against
the old `<url>` form, fixed by a boundary check), and a web PDF provider
framed any `https://…/*.pdf` without a sandbox (a server can answer
HTML): web PDFs stay links. Medium: the seam for E could not be used (an
early return with no providers, only `player` kinds drawn, a synchronous
hook): reshaped into a widget-returning hook; flaky hit-count reads
before the frame loaded; a phantom line under each card. Low: Bandcamp's
hardcoded white colours and the whole-page frame for album pages (now a
link), percent-encoded and IDN URLs rewritten as `[decoded](encoded)`
(pre-existing, same class), the setting renamed `embeds.players`,
`allow-same-origin` dropped for a same-origin provider.

### E. Link previews, reviewed

A fresh reviewer re-ran the suites and timed the Rust parser: the host
boundary, the fetch posture, the capability file, the cache's place and
the span marker were fine; not ready as built. Blocker: the Rust meta
scanner was quadratic (a `</head` check scanning to the end for every
closing tag: 128 KB in 5.3 s, 512 KB in about 85 s) on a tokio worker.
Also: errors cached as "no preview" for a day (a note opened offline
showed nothing until tomorrow); front matter `previews: true` overriding
a reader's explicit off; no concurrency limit on fetches; the DNS
rebinding window and missing private ranges; Tab on an uncached inline
link falling through. And E's own-line rule and keyboard model differed
from D's: to be unified on D's seam once D lands.

### A2/A3. Sync and shares, reviewed

A fresh reviewer reproduced two blockers with scratch tests. The
tie-break the builder designed (closing records each replica derives
for itself over every live version) depends on arrival order: with
Alice's `a1` closed by Bob's lower `b1` and Alice saving `a2` on top,
Bob receiving `a1` and `a2` in one batch resurrects `a1`; replicas
diverged in 15 of 40 random orders and stayed so. The RFC's per-fork
rule (at each parent the lowest-id child branch wins, then descend) is
a pure function of the graph and is what lands. Second: a peer could
write outside the receiver's scope, `.vault/` included, and an
edit-link holder could overwrite `.vault/share.json` on every replica.
Third: serving was never gated on the remote's grant, so anyone who
reached a peer pulled the whole share. Also: conflict copy names differ
between replicas (local time, `exists` probes: now UTC and the loser's
id); `head()` recorded a tombstone for any file found missing (a
delete-then-rename save propagated a delete); a signature with no
verifier passed; `move` admitted after moving; an O(n²) framing buffer
with no backpressure; a child of a refused parent accepted in a later
batch. Accepted: `apply` through the same rules as a local write, the
transport shape, `offer`, keys, link, moves as versions, follow signing
as the share's device.

### A5-prelude. The sync plugin, reviewed

The bake-off's builder wrote a sync plugin of our own over its
Automerge adapter: an index map from the document itself (every node a
block) instead of Automerge's `spans`, a minimal diff per transaction,
one signed change per pause, verify → apply → forward in messages of
our own. It cleared the gate: 0.45–0.75 ms per keystroke at 258/507/1005
lines (the published binding: 30–126 ms), a pause under 1.5 ms, a peer's
change applied to the blocks it touches. A fresh reviewer ran eleven
scratch tests: concurrent split/bold/indent/join against typing
converged with every character attributed; undo across a peer's edit
held. Found and sent back: a change that verifies but throws in
`applyChanges` wedged the session's queue for good (one forged message
stops a replica); the author was taken from the change rather than the
known actor; a root `text` put desynced the editor; file-named fences
re-read their file on every replica in live mode and duplicated text;
`authorAt` decoded every change per call (178 ms after 200 changes); an
unbounded inbox and a one-shot heads exchange (a lost change never
re-requested, a join one 625 KB message); `Verify` not given the
decoded change the auth log will need. The reviewer's "verified means
self-signed until the auth log exists" is recorded for the UI slice.

### A2/A3. The fixes, re-reviewed

The reviewer re-ran its probes on the rebased tree: the graph-pure
tie-break converged in 200 of 200 random orders, the scope and the
grant-gated serving held, the copy-name argument (a replicated copy
named by the losing id alone, since author and time are not in the id)
is sound. Two new holes the fixes opened, both reproduced without a
grant: a peer's refused version id used as a path (`../../notes/plan.md`
overwrote a note with refusal JSON), and a hidden `movedTo` moving a
note into `.vault/auth/`. Sent back as the last round.

### A4. iroh in the browser, reviewed

A fresh reviewer re-ran the relay suite three times (7/7, about 6 s;
connect 39 ms, 1 MiB in about 210 ms, the first file replicated in
201 ms; a 10 MiB probe at about 1.3 MiB/s sustained) and read the
crate: the feature set, the ALPN channel scheme with refusal in the
TLS handshake, the opening byte, the worker-owned endpoint and the
flake's clang for `ring` on wasm32 are sound. Found and sent back: the
`N0` preset publishes the endpoint id and its home relay to n0's pkarr
DNS at `bind`, before any share exists, and the id is also the vault's
signing device key, so a device's presence was publicly resolvable
against "the link is the only rendezvous" (publishing is now off by
default, opt-in); reads drained from QUIC with no credit window before
any grant check; the adapter's transferred-buffer hang traced to
`framing.ts` reading a frame's length after the write; the branch not
rebased; a kept-secret test binding a second endpoint with a live key.

### A5. The editor's sharing and live mode, reviewed

A fresh reviewer ran the live suite (126 tests) and scratch cases
through the editor options. The signing and verdict plumbing, held
suggestions entering when accepted with the commenter's authorship
kept, concurrent acceptance converging, the save gate, the dialog and
the settings were fine. Found and sent back: re-entering live mode
after a plain edit started from the sidecar and the owner wrote the
stale render over the file (the file's head is now kept with the
sidecar and a differing file imported by diff, as §3.2 says); no
single writer once the sharer left (ownership ignored roles, peers in
a star never crossed, a closed connection without a goodbye still
counted as live); expiry defeated by an author backdating a change
(the receiver's clock now rules, and the causal position is the
joiner's grant naming the head it joined at); a read-link holder's
live editor stayed editable with its text going nowhere; one accept
loop per transport rather than per channel. The reviewer's sentence
for the maintainer: "judged at the causal position" was, as first
built, "the best role ever granted"; the fix round makes it causal
where the vault change fits, and the docs say exactly what holds.

No Rust was touched this mission (`git diff --stat 43b276c..HEAD -- '*.rs'`
is empty), so the cargo gates stand as the first part's. The final tip
is the live landing: its gates above are the branch's.

## Unfinished or known broken

The editor's own round-trip bugs the corpus exposed are fixed on the
branch (eleven commits, above), bare URLs by D. Still expected failures,
kept as `it.fails` in `corpus-known-failures.test.ts`: `getMarkdown()`
writes no final newline (the file layer restores the file's, so a saved
note keeps it); a `~~~` fence is written with backticks; a table row with
more cells than the header loses them; a note's leading blank line (it
belongs to no block); an empty numbered item `2. ` written with a
non-breaking space (notes the old editor saved that way would change);
text that itself contains `\|` in a table cell reads back as `|`.

Known limits recorded in the notes: live mode's role is the best one the
receiver has seen granted, not yet the causal position; suggestions are
forwarded unapplied; only the memory transport was exercised end to end
in the editor (iroh in the demo by hand); eznote's link preview command
never invoked through a window; nothing run on macOS; the terminal keeps
no scrollback and a redraw starts a new shell; a fence that is loaded
empty still takes the focus into its toolbar.

## What I would do next

In this order, each one finished before the next:

1. **The round trips still open** (`corpus-known-failures.test.ts`):
   `getMarkdown()`'s final newline, `~~~` fences, a leading blank line,
   extra cells; and `\|` inside a cell's text. Small each; the empty
   numbered item is a decision (old notes).
2. **Run eznote end to end on macOS**: the terminal plugin, the link
   preview command (never invoked through a window here) and the
   front matter in WebKit; the demo's provider players in Safari
   (`credentialless` is Chromium's).
3. **The notes page** (§3.1: a static page that opens a share from its
   fragment or makes one from the browser's vault) over `iroh-web` and
   the share UI, which is what makes a share link something a person
   without eznote can open.
4. **Live mode's remaining edges**: marks around inline atoms, both
   peers splitting one block, undo across a peer's edit, revocation
   records in the auth log with `keep`/`drop`, the daemon as a replica
   (a relay mode and the sync protocol served; a Rust `serveSync` is a
   substantial port, so run the TypeScript under Node beside the daemon
   first).
5. **Attachment blobs** (an object travels in 1 MiB chunks today but is
   held whole in memory on both sides) and a purge for old tombstones.
6. From SESSION.md's markdown-editor list: a caret on a fold's cut line
   opening the fold; a summary line for a folded image; the tab strip's
   double reveal.

## Questions for the maintainer

- Front matter at rest: the values on one muted line above the title
  (chosen), a count, or nothing at all? `frontMatter.summary` offers all
  three; the default is the question. Should `id` be protected from
  editing (it is drawn faint, still editable)?
- Terminal: should the PTY's `cwd` be restricted to the notes folder on
  the Rust side (the page chooses it today; the shell can `cd` anywhere
  regardless)? Keyboard exit from a terminal, a restart of an exited
  shell and a resizable height are not built.
- Embeds: players start playing when pressed (the press is the consent);
  a Bandcamp album page stays a link since the compact player needs an
  album number the page URL lacks. Both as decided; say if otherwise.
- Link previews: card images load from the image's own host (no
  referrer, lazily); an optional `linkPreview.image` through the host
  would end that and is a TODO. Should eznote's command honour a
  configured proxy (the private-address check would move there)?
- Shares: a share replicates only the files it was made from, so a note
  a collaborator adds stays on their replica; should an admin record
  grow the share's paths? Should a contributor's move of a comment
  vouch for the commenter's earlier versions there? The admin secret is
  behind a `KeyStore` with a file fallback at `.vault/keys/`: which
  store on macOS?
- Live mode: one Automerge change per editing pause (about 750 ms), one
  signature per change, as decided; inline math carried as one embed in
  live mode (an edit inside a formula replaces it whole). The vault's
  device ids are base64url and iroh's hex: the conversion lives in the
  vault's grant check. Should a CI job build `@joinezco/iroh-web` (it
  needs cargo, clang and, for its tests, a relay)?
- The proxy: Chromium here reads `HTTPS_PROXY` and the proxy re-signs
  TLS, so relay tests run with the variables unset (the brief said only
  processes speaking QUIC themselves needed that).

## Gates not run here

- Nothing was built or run on macOS: eznote's Tauri side (the terminal
  plugin, the link preview command) passes `cargo check`, clippy and
  its tests on Linux only, and the editor's players and previews were
  looked at in Chromium only.
- eznote's `link_preview` command was never invoked through a window
  (display :1 was the terminal stream's while E built); the terminal
  was.
- `cargo check --workspace --all-targets` on the branch (404698a and
  after) stops at `cel-cxx-ffi 0.2.4`'s build script: it runs Bazel,
  whose sandbox execs `/bin/bash`, which this NixOS image does not have
  (`execvp(/bin/bash, ...)`: No such file or directory). Environmental
  and older than the branch; the members that build were checked by
  their own gates (eznote's src-tauri, iroh-web, and `cargo fmt --all
  --check` across the workspace). CI's own jobs check witmproxy and
  icanhaz on their images.
- `@joinezco/iroh-web`'s browser suite needs a relay: it ran here with
  the proxy variables unset and skips with a warning where none answers.

---

# Mission 2, 2026-10-29

The maintainer tried the branch (tip 43b276c) in Zen (Firefox) and
through the `mono-demo` unit, and sent a list: bugs, rough edges and
things the first brief asked for that were missing. This part records
that mission: the same lead (Claude Fable 5.1), Opus subagents building
in worktrees, a different subagent critiquing each stream before it
lands. The lead's triage and the Firefox setup are in
[m2-lead.md](m2-lead.md); each stream has an `m2-<stream>.md` note and
screenshots under `shots/m2-*`.

## What the second part of the branch contains

| Commit | What | Why | How to try it | Status |
|---|---|---|---|---|
| 11974bb | `vitest.firefox.config.ts`: any browser suite in Playwright's Firefox (`FIREFOX_BIN` as `CHROMIUM_BIN`) | the maintainer's browser is Firefox; several reports may be engine-specific | `pnpm exec vitest run --config vitest.firefox.config.ts <file>` | landed |
| 716cbd5 | 2a an 8px right inset when the measure does not fit, the demo window never wider than the viewport; 2b the block menu hung from the indicator's icon at rest, both paths; 3a a terminal's or folded block's hidden code keeps its gutter width (not editable, `inert`); 3b the hostless terminal shows a `$`-prompted message with a placeholder icanhaz link; 3c unnamed fences in lists are built at once over `standInFs` (reads wait for the stand-in's write; a failed write serves the fence's text), nested stand-ins no longer removed as stale on load; 3d the field keeps the language for a stand-in opened from the start, a language's icon is its file's | items 2a, 2b, 3a–3d | demo at 1000 wide; a glyph of another block; `/term`; a ```ts fence in a list item, in Firefox | landed, gates green (875 editor + 5 node, 114 codeblock) |
| 208b351 | 1a the arrows cross a preview card in Firefox (the note's card is a `span[role=link]`: Firefox refuses focus to an `<a>` inside an editing host; a key is taken only when the focus moved; ↑ enters the card above over stacked URLs); 1b the link popover: one Apply glyph, an × in the input, an empty target or Backspace/Delete on an empty input removes the link, the link's card inside the popover following the input (400 ms, through the cache; a `{.nopreview}` link from the cache alone, else a "Preview" press; host `linkPreview.popover` and setting `linkPreviews.popover`), "Hide preview" gone; 1c `/embed` (a prompt under the caret: a provider URL or a known `<iframe>` snippet becomes `![](url)`, an unknown host is refused), Spotify, Apple Music, Loom and Figma providers, the demo note with one of each | items 1a–1c | the demo's `https://ogp.me/` line in Firefox; the popover on any link; `/embed` with a Spotify URL | landed, gates green (940 editor + 5 node, 114 codeblock; two load flakes pass alone) |
| 3730ccb | 4a `keys.palette`, `keys.commands`, `keys.blockMenu`, `keys.comment` settings read at each keypress (one handler per extension), `Mod-Alt-p` the commands default under a Firefox or Safari user agent, the effective key shown in the field's tooltip and the settings entry; 4b a command mode entered by typing or pasting `>` (its own glyph, plain titles, the `>` out of the query), `settings/<filter>` typed enters the settings mode; 4c Backspace or Delete on an empty field returns to the plain palette in every mode; 4d a share link pasted or typed is prompted first ("Open share link", selected, "Joining…", "Not opened: …", a 20 s timeout), name-taking file commands dropped for it; 5 the settings file gets `autocompletion()` and YAML colours, `VersionLog.keeps(path)` in `FileVersions` so codeblock and the persistence use the log only for paths it keeps and `fs` for `.settings/…` | items 4a–4d, 5 | ⌘P then `>`; a share link pasted into the title bar in `?peer`; the settings file from the palette's settings mode | landed, gates green (965 editor + 5 node, 115 codeblock, 153 storage, 111 vault) |
| c89416d0 | 6a opening a share writes nothing below contribute (`ShareStorage.mayWrite()`: codeblock's `create` option, file-named fences read-only unless live, stand-ins, the front matter's `id:`); a note set again (a refresh, `setContent`) never writes its fences' files and an unchanged body is never saved (the lead's trace: `src/App.tsx` emptied on every demo load, older than this mission); 6b the presence widget an empty inline box, its bar and tag outside the text flow; 6c a peer's caret follows their typing on their line; 6d typing flushes at the 750 ms pause, a word or line end (≥300 ms since the last), 2 s since the first unsent edit, or 64 edits; 6e one live command by state (`SlashCommand.when`); 6f `live.auto` (on): live from the dialogs and the field's share-link prompt; 6g one suggestion per stretch of a suggester's chained work, "Accept/Reject and N more" with every affected stretch outlined; 6h a rejection as an empty signed change naming the hashes, honoured only from a contributor, the suggester's note dropping the text with a "Rejected by …" notice; 6i the footer gone: avatars, "+N", a state dot and a detail pane at the toolbar's end, a save dot with "Save now" and an autosave switch (`files.autosave`, the host's `fs.autoSave` its default), `keys.save` (⌘S, in a fence too); readers and commenters not live are read-only; 6j comments on in the demo unless `?nocomments` | items 6a–6j | `?peer`: share from the left, open in the right, type on both; a comment link's suggestions | landed, gates green (1004 editor + 5 node, 115 codeblock, 153 storage, 111 vault; the code-tabs load flake passes alone) |

## The streams

| Stream | Items | Note | Built by | Reviewed by | Status |
|---|---|---|---|---|---|
| links | 1a caret over a preview card, 1b the link popover, 1c iframe embeds (slash command, providers, the Markdown form) | [m2-links.md](m2-links.md) | Opus | Opus (fresh) | landed |
| chrome | 2a right padding at narrow widths, 2b block menu placement, 3a terminal tab spacing, 3b the actionable "no terminal" message, 3c nested fences (not reproduced in Chromium), 3d the anonymous fence's field (not reproduced in Chromium) | [m2-chrome.md](m2-chrome.md) | Opus | Opus (fresh) | landed |
| palette | 4a configurable keybindings and browser conflicts, 4b command entries and the `>` mode, 4c Backspace leaves a mode, 4d share links in the input, 5 the settings file's schema plugin and its save | [m2-palette.md](m2-palette.md) | Opus | Opus (fresh) | landed |
| live | 6a write-on-open under a comment grant, 6b presence label, 6c the peer's cursor, 6d a flush threshold, 6e one live command, 6f live by default, 6g one suggestion per suggester, 6h rejection propagated, 6i the presence component, 6j comments on in the demo | [m2-live.md](m2-live.md) | Opus | Opus (fresh) | landed |

## Reproduced before fixing

The second brief asked that every report be reproduced in the demo the
way a person would before it is fixed, and that what cannot be
reproduced stay open. The lead's own measurements, in Chromium, are in
[m2-lead.md](m2-lead.md): 2a, 2b, 3a and 5 reproduced with numbers; 1a,
3c and 3d behave in Chromium and were handed to the streams to try in
Firefox first. Firefox runs here through the vitest harness
(`vitest.firefox.config.ts`); the demo itself does not boot in headless
Firefox (the storage layer's worker mount never answers), a finding
recorded in SESSION.md and not pursued this mission.

## Critiques and what changed because of them

### chrome, reviewed

A fresh reviewer reproduced every item on the base and its absence on
the branch, in both browsers, and ran scratch tests past the suite.
Three findings were sent back: (1) a stand-in write that failed once
emptied the fence (`standInFs` fell back to the fence's text on reads
but `exists` still answered false, so codeblock's open path wrote `''`
and forwarded it into the note; on the base a failed write kept the
code): the wrapper now reports the stand-in present and serves the text
it was last given until the store takes it, with one warning when it
never does; (2) the zero-height trick that kept a hidden code area's
gutter measurable left Firefox a place to put the caret, so ArrowDown
into a hostless terminal typed into its hidden body (`kept` →
`keabcpt`): hidden code is now not editable and `inert`; (3) the menu
anchor computed from the indicator's icon while that icon was sticky
threw the menu 569px off and scrolled the page: the resting place is
now computed from the indicator's `top` and the pin line. Also fixed:
codeblock's change bus keyed by fs object no longer loses a stand-in's
saves behind the wrapper (`UNDERLYING_FS`), a file shown as code keeps
the 8px inset with comments on, two misplaced comments. Accepted: the
menu hung from a heading's icon covers the lower half of that line (the
indicator path always did).


### links, reviewed

A fresh reviewer confirmed the Firefox cause (an `<a>` inside the
editing host refuses `focus()` in Firefox, a `span[tabindex]` does not)
and watched 1a work in the running demo in both engines, found no
round-trip failure over every new provider URL (bare, `![](url)`,
`![alt](url)`), and no unsafe iframe from any snippet (`javascript:`,
`data:`, `srcdoc`, lookalike hosts, a provider URL inside a query).
Sent back: ↑ from a card to its URL line then ↑ again skipped the card
of the URL line above (`endOfTextblock('up')` is false at a URL's end
with the widget after it; the demo stacks six players this way): the
rule now reads "on the first line" from the caret's coordinates; the
popover fetched for links marked `{.nopreview}` and under a host with
previews off, against the README's own list: a host `popover` default
and the reader's `chosen() ?? host ?? true`, nothing fetched in a note
with `previews: false`, a marked link shown from the cache alone with a
"Preview" press to fetch; the floating and popover cards are real
`<a>`s again (outside the editing host) so only the note's card gives
up the native link menu; Figma's and the PDF provider's `decodeURIComponent`
threw on a malformed escape; an `isComposing` guard; `/embed` in a list
item went after the list; the README's snippet list lacked Figma and
Bandcamp. Accepted: a `<iframe src>` of a PDF on an unknown host becomes
the PDF card, which opens a tab and never frames. The builder's "before"
evidence file was identical to its "after": regenerated on the base.

### palette, reviewed

A fresh reviewer drove every mode with real keys in both engines and
checked eleven user agents against the Firefox/Safari detection. The
keys, the command mode, leaving a mode and the settings file's
completion, colours and save beside a version log held; two findings
were sent back and fixed: a share link opened from the prompt failed
silently (the field was cleared before the join, which neither resolved
nor rejected in 40 s: the field now keeps the link with "Joining…", a
rejection shows "Not opened: …", and a new `toolbar.joinTimeout`, 20 s,
ends the wait), and after declining the prompt Enter created a file
named after the link (the name-taking file commands are dropped for a
query a host command answers whole). Also fixed from the notes: key
names validated against a list (`Mod-Foo` no longer binds nothing),
Backspace at `settings/` only leaves the mode with the caret at the
end, `>` typed in a fence's own toolbar (no host commands) stays text,
the conflict rule for a chosen key documented, the demo's "⇧⌘P" text.
A pre-existing bug found on the way: Delete with the field's text
selected asked to delete the open file. Accepted: Mod-p inside a code
block prints (CodeMirror keeps the key, as on the base); the YAML
colours reach every ```yaml fence (recorded).

### live, reviewed

A fresh reviewer ran scratch tests through the harness' people and the
`?peer` demo in both engines. Held up: the opening paths under read
and comment links (no version written, no error), the flush rule
(converged with exact authorship under 10 s of two people typing and a
paste, 128–141 changes a minute), the caret fix, the suggestion
grouping, the rejection as a signed change in the graph, the chrome
of the toolbar component. One blocker: a commenter's `reject:` took
effect once a contributor accepted any later suggestion of hers
(`apply()` honoured it on the held changes `applyHeld` brings in):
only a change the verifier admitted as a contributor's rejects now.
Sent back and fixed: readers and commenters not live could type text
never saved while the dot said "Saved" (read-only now, the dot hidden);
⌘S in a fence let the browser's Save Page open; `suggestionGroups`
was quadratic and ran twice per status draw (cached per revision, one
draw a frame); rejecting an earlier suggestion silently dropped the
later ones built on it ("and N more", every stretch outlined);
"Rejected by …" shown for text an acceptance had kept; the
`files.autosave` setting reporting true while the host's `autoSave:
false` ruled. The lead added the bug it had traced meanwhile (a note's
refresh writing fences' empty bodies over their files) to the same
round. The branch was rebased onto the three landed streams, with
`keys.save` under the keys rule and `live.auto` on the field's join.
Decided by the lead: a reader whose share lacks a fence's file sees
the fence's body read-only, not an empty block; no host lock on
autosave. Recorded, not fixed: the caret one character short while
both type in one paragraph; sidecar growth (88 files per 10 s of two
typing); an ambiguous overlapping diff after an accept.

## Gates on the branch

| Landing | Gate | Result |
|---|---|---|
| chrome | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:run` | ok; 875 passed, 5 expected failures, 135 skipped + 5 Node |
| chrome | codeblock `pnpm test` (dist rebuilt) | 114 passed |
| chrome | Firefox, the eight touched suites (builder) | 82 of 86; the four known Firefox cases in SESSION.md |
| links | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:run` | ok; 940 passed, 5 expected failures, 135 skipped + 5 Node (the code-tabs caret case and the popover's "follows the input" case failed under load, both pass alone) |
| links | codeblock `pnpm test` | 114 passed |
| links | Firefox, the ten touched suites (builder and reviewer) | 174 of 185: 4 `rich-embeds` frame loads and the `selection-menu` arrows case fail on the base too; 5 synthetic pastes carry no data in Firefox; one hover timing under load |
| palette | every dependency's `dist` rebuilt; markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:run` | ok; 965 passed, 5 expected failures, 135 skipped + 5 Node |
| palette | codeblock `pnpm test`; storage `pnpm test:run`; vault `pnpm test:run` | 115; 153; 111 passed |
| palette | Firefox, the five touched suites (builder) | 40–41 of 42 over three runs: two focus waits that failed before the stream |
| live | every dependency's `dist` rebuilt; markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:run` | ok; 1004 passed, 5 expected failures, 135 skipped + 5 Node (the code-tabs caret case failed under load; 14/14 alone) |
| live | codeblock `pnpm test`; storage `pnpm test:run`; vault `pnpm test:run` | 115; 153; 111 passed |
| live | eznote `pnpm build`; icanhaz-web `pnpm typecheck` | ok; ok |
| live | Firefox, the four live files, `codeblock-refresh`, `palette` (builder) | 48 passed |


## Unfinished or known broken

- **Firefox, found on the base and left**: ArrowUp from the paragraph
  after a code-tab group never gives the shown block's CodeMirror the
  focus (`code-tabs.test.ts`'s two caret cases fail in Firefox on the
  base too); `visible.test.ts`'s link-card × stays at opacity 0 in
  Firefox (its hover reveal); four `rich-embeds` frame-load cases and
  `selection-menu`'s arrows case fail in Firefox on the base; synthetic
  pastes (`ClipboardEvent` built by a test) carry no data in Firefox, so
  the snippet-paste cases are Chromium-only. All in SESSION.md.
- **Firefox's first open of the demo** takes 60–140 s: the snapshot's
  240 files restore into OPFS at about 1.7 a second (SESSION.md, with
  what would help).
- **4a could not be reproduced as a person sees it**: Playwright's
  Firefox passes Ctrl+Shift+P to the page, so the private-window
  conflict was not observed here; the alternate default follows the
  user agent (Firefox and Safari: `Mod-Alt-p`), and the key is the
  reader's to change.
- **Twitch** is not a provider: its player needs a `parent=` naming the
  host page's domain, which only a host knows.
- Apple Music, Loom and Figma players were not pressed against the real
  services (Spotify was).

## What I would do next

1. The refresh-writes-the-fence-body bug's cousins: every path that
   turns a note's re-render into a file write (the lead's trace in
   m2-lead.md); then a contributor's unchanged-body save.
2. Firefox's two base failures in the code tabs' caret rule (the
   maintainer's browser), with the same real-key tests both engines
   now run.
3. The sidecar's growth under the new flush rule (two files per
   change: pack them).
4. The first mission's list: the notes page, live mode's remaining
   edges, attachment blobs.

## Questions for the maintainer

- Live mode is the default for shares (`live.auto`, on), as answered;
  it applies from the share and open-link dialogs and the field's
  share-link prompt, not from a host's own `share.open` call. Right?
- The commands' default under Firefox and Safari is ⌥⌘P; F1 and
  ⇧⌘K were weighed (settings.md). Prefer another?
- The icanhaz address in the hostless terminal's message is a
  placeholder (`https://ezco.gg/icanhaz`, marked TODO): what is the
  real one?
- The link popover fetches a preview for an unmarked link the caret
  enters (never for one marked `{.nopreview}`, which offers a
  "Preview" press); `linkPreview.popover` and `linkPreviews.popover`
  turn it off. Is a fetch on caret entry acceptable, or should the
  popover too wait for a press?
- Personal settings files (`.settings/…`) are written as plain files
  beside a version log, with no versions or conflict copies: fine?
- The YAML colours added for the settings file reach every ```yaml
  fence (keys in the keyword colour): keep?

---

# Mission 3, 2026-10-29 (evening)

The maintainer tried the branch at 8ac73c9 in Zen (Firefox) and Chrome,
two browsers side by side for the share and live features, and found
regressions and gaps in features the first two parts call done and
gated. Their verdict: "it seems there were quite a few issues with
features created, as if they were insufficiently tested." The unit tests
were not what the maintainer does. This part records the mission that
followed, under a stricter standard: nothing is done until it has been
exercised in the real demo, by automation that does what a person does,
in both browsers, and a second agent who did not build it has tried to
break it the same way. The lead's setup and decisions are in
[m3-lead.md](m3-lead.md); each stream has an `m3-<stream>.md` note, the
acceptance passes are in [m3-acceptance.md](m3-acceptance.md), and
screenshots are under `shots/m3-*`.

## What the third part of the branch contains

| Commit | What | Why | How to try it | Status |
|---|---|---|---|---|
| 3f37f6d9 | the third verification's record on 99f7acad: 7 new `final5-` cases per browser, none `open`, 6 shots | the same fresh eyes verifying the fifth round's claims | `pnpm scenarios --grep final5 --browser both` | landed |
| 99f7acad | the fourth round's critique and the second verification: a joiner's kept first press records its block's position and carries it through every change while input is held (mapped through ordinary changes; through the session's whole-note read-in by where the two documents agree, kept only when unambiguous, else dropped and never another task pressed), so the host typing in the clicked line no longer drops the click and a same-text twin never takes it; a caret whose position an incoming change deleted is carried to where the documents agree (a peer's tick on the task the host types in no longer throws the host's words into the next paragraph); keys after a join go where the focus is (the field's stay there and are dropped at the switch; the note's are typed once at the caret) | a replayed click could tick the wrong twin task; keys typed with the focus in the note right after a join were dropped; the host typing in the clicked line dropped the click | `pnpm scenarios --grep final4 --browser both`, `--grep critic4`, `--grep final5` | landed; whole suite on its branch 565/566 |
| 504e5bd1 | the second verification's record on 01b00ecb: 10 new `final4-` cases per browser, one `open` (the host typing in the clicked task's own line during the join drops the first click), 5 shots | the same fresh eyes verifying the fourth round's claims | `pnpm scenarios --grep final4 --browser both` | landed; the `open` case is final-fixes' fifth round |
| 01b00ecb | the verification's finding: a joiner's kept first press is found again by the text of its block (widgets left out) and its place among controls of its kind there, and pressed on the note as it stands when the hold ends, so the host's typing elsewhere no longer cancels it; while a join started from the title bar is in progress, keys typed in the field stay in the field and are dropped when it switches to the note's name (keys typed blind during a join are lost rather than kept) | a joiner's first click on a task box ticked nothing while the host typed live (15/15); keys typed after Enter on a pasted link went into the heading | `pnpm scenarios --grep final3 --browser both` | landed; whole suite on its branch 526/526 |
| 259c4418 | the final verification's record on 10da65e5: 12 new `final3-` cases per browser, one `open` (a joiner's first click on a task box while the host types live), 10 shots | the same fresh eyes verifying the third round's claims | `pnpm scenarios --grep final3 --browser both` | landed; the `open` case is final-fixes' fourth round |
| b1a26009 | a joiner's exemption from the refusal is its own settings files (the scopes' files and `schema.json`), not the whole settings folder: `[[.settings/evil]]` had still opened an empty note; the two spellings in the critic's case | the critic's confirm | `pnpm scenarios --grep critic3 --browser both` | landed; settings cases 14/14 both browsers, join/sharing/settings vitest 26/26 |
| 96d2deda | (the round-3 critique) a joiner is refused every note outside the share, hidden paths included: `refuseOpen` exempts only the editor's own settings files, not every dotted path; the critic's fifteen cases in the live matrix (every spelling of an unshared name, the share's own file with a host's name, the title bar pressed during the hold at both timings as commenter and editor) | `[[.hidden/plan]]` still opened an empty, editable note on the joiner | `pnpm scenarios --grep critic3 --browser both` | landed; 16/16 twice in both browsers |
| 10da65e5 | the re-pass's findings: a title-bar text field pressed or focused during the join's hold takes its keys and keeps them across the toolbar's redraw; the kept first press is the button itself (or the nearest link, field or focusable element) and the replay presses any element, so a player's ×, a preview card's × and a suggestion's ✓/× act on the first click; on a joiner a note the share does not cover is refused with "<name> is not shared with you" for wikilinks and search ("Create new file" in the share still allowed; a fence naming an unshared note reads nothing); Clear vault on `?join` says the vault is empty and the share stays | the re-pass's three findings, all in the join's input hold | `pnpm scenarios --grep final2 --browser both` | landed; the round's own whole run caught the field carry-over breaking a commenter's join before it landed |
| 82de6a69 | the final re-pass's record on dae61cc5: 19 new `final2-` cases per browser, 3 of them `open` (the title bar's keys right after a join, a joiner's first click on a player's ×, a wikilink to an ungranted note opening an empty note), 22 shots | the re-pass after the final-fixes landing, by a fresh subagent, the whole list verbatim plus the fixes tried against | `pnpm scenarios --grep final2 --browser both` | landed; the `open` cases are final-fixes' third round |
| dae61cc5 | what the final acceptance pass found: a joiner's first click on any control (task box, fold chevron, code block field, link) kept while live mode's start holds the input and pressed again when the hold ends, the kept caret mapped through an attribute-blind diff; cut and copy of an embed reached by the arrows (the card puts the block's Markdown on the clipboard; Firefox through the async clipboard); Clear vault with a share open stops live, closes and forgets the share, then clears, and says so; a joined share is joined again after the peer's reload, honouring the last live choice; a "Leave share" action; the vault commands act on the person's own vault, never a share's copy; the ogp card's cold fetch warmed in the cases' setup | the pass's six neighbouring failures, five of them real | `pnpm scenarios --grep final --browser both`; `>Leave share`; the recipe in `scenarios/README.md` | landed; the second share dropping the first share's peer stays `open` as a design change (see unfinished) |
| 6aa670c8 | the final acceptance pass's record on f267d258: 26 new cases per browser in the stream matrices (`--grep final`), 14 of them `open` on the six findings, 26 shots | the mission's last pass, by a fresh subagent, the whole list verbatim | `pnpm scenarios --grep final --browser both` | landed; the `open` cases are the final-fixes stream's list |
| f267d258 | the editor bugs the fast suite exposed: a live save writes over live renders only (any other latest version kept as `<name> (conflict <id>).md` with a notice and "Open that version"; a refused save never takes the file into a live note; the base read inside the log's lock, so no stray copy at a writer handover); no autolink on a peer's change (a flush mid-URL no longer splits the link); a joined note's first keys land where clicked; a title-bar button keeps its keys while input is held; refresh takes a note in only when its file changed (typing through a host reload no longer lost); a word typed with the browser caret inside a live widget lands whole at the widget, keeping marks, ProseMirror widgets only; a connection never heard from expires, live writers expire with the liveness window, the `?ws` transport drops a connection closed before taken | the fast suite ran the maintainer's sequences hundreds of times at speed and found what the slow suite's sleeps had hidden; 5b's host back from away never got the peer's words | `pnpm scenarios --browser both` (370/370, no `open` scenario left); `acc2-a-5b-*`, `acc3-first-keys-*`, `acc3-reload-*`, `accept-c-live-url-paused`, `timing-*`; `boundary.test.ts` and `suggestions.test.ts` | landed; critiqued over four rounds; its acceptance is the final pass |
| b150b0a8 | (operator message m8) the scenario suite made cheap: `src/lib/editor/testing.ts` exposes the editor's state as `editor.storage.testing` (`state()`, `whenIdle()`, `track()`) and every wait in the suite is on it (the note's load, the session's settling, the toolbar's search state, the popover's preview, media, carets by key, the comments panel, the host's indexing); `?timing=fast` shortens the liveness, join and flush windows for the gate, the one real-time proof of each window a `slow` scenario; the runner takes `--workers N` per engine with both browsers at once, one `accept-<stream>.scenario.mjs` per stream (older generations folded and deleted), an `open: '<why>'` marker for scenarios failing on a recorded editor bug (run and reported apart, not failing the gate), the ten slowest and an `(over 20 s)` mark; keys typed one at a time with a drawn frame each, clicks pressed until seen (m12: no person's pace); the vitest suites on a held disk and a mocked clock; the fence-file writer's timer cleared on a view rebuild, the peer list one entry per person | the whole suite took 2 h 08 min with 349 sleeps and 119 typing delays; a gate that cannot run after every change is not a gate; the maintainer's rule (m12) that every wait is on exposed state | `pnpm scenarios --browser both` (about 15.5 min at 2 workers per engine, 183 scenarios each, 14 `open`); `--slow --grep timing` for the real-time windows; `--acceptance` for a screenshot per step; the README in `scenarios/` | landed; whole runs 338/338, 337/338, 336/338 (the failures pass alone); the 10-minute target not met on this VM (4 workers finish in 10.5 min but the load breaks the editor: see unfinished) |
| 1431d964 | (operator messages m9, m10) `browser/idb.ts`: an IndexedDB store behind `VfsInterface`, chosen by engine (Gecko) with `storage.backend` and `?storage=`; `batch` and `rmdir` on every backend (one commit per restore, log append, created file, import, clear); Export vault (a byte-faithful zip), Import vault (empty vaults only, folder-less zips accepted, progress shown), Clear vault (a counted confirmation); the switch recipe documented and held through an import; the store in use said in the header and the settings row | Firefox's OPFS is slow per file (the maintainer's bugs 2072928, 2072923) | Firefox on a disk profile: the demo opens in ~2 s and the title bar's search answers in ms; `>` Export vault / Clear vault / Import vault | landed; critiqued; accepted by the recipe performed in Firefox on disk and in Chromium with the vault identical after |
| b447848 | 5a suggestions drawn as the structures they are (list items, headings, quotes, callouts, tables, fences as cards, a properties card, math and cards rendered as the note does); every node and mark typed live and as a suggestion both ways in `live/components.test.ts`; a block inserted beside one of its kind converging; proposed files (a card with the name and code; ✓ creates; an existing name offers "Keep your file (contents stay private)" or a conflict copy); `detached` fences live; the fence-file writer bounded by one `covers` (the share's paths, never hidden or out-of-vault paths); 2 the ✓ × pill after the suggestion's last word, keyboard-reachable, chained and overlapping rules in the titles | items 5a and 2 | `?ws`/`?join&ws`: the peer adds items 4 and 5 under Can comment; `/code` with a name; an existing name | landed; two acceptance passes (the second nearly clean; its remainder fixed in a third round) |
| 67dfb2f | (found on the base by an acceptance pass) nothing in a note takes the focus or scrolls the page on load: a code block's file read no longer forwards its selection into the note without the focus; a load puts the caret and focus on the first prose block, through `loadFile` too; a fence built while loading is never "created empty"; a click while a comment is open flushes ProseMirror's DOM observer before the close (Chromium) | the maintainer hits it on every reload of test.md | open test.md; reload; click a paragraph and type | landed; critiqued; accepted over two rounds |
| a2fccc8 | 5b a live session is the note's, bounded by the grant (`persistence.leaving`; `away`/`here`; live only on a note the share covers; envelopes dropped by note; the peer keeps its note and sees the host as elsewhere; a fence naming an ungranted file empty in the CRDT; comment folders keyed by the full path; a joiner's file commands through the share and gated below contribute; a host reload keeps its share and imports nothing over the peers; newcomers seen at once); 1 the join settles ("Joining…" cleared when the note opens, the toolbar names the file, carets both ways at once, the note editable and focused, keys the instant the note shows held and replayed; a commenter's caret at its character in its suggestion; a caret in the front matter) | items 5b and 1 | `?ws`/`?join&ws` in two browsers: share, suggest, open the settings file, `/embed` elsewhere, come back | landed; three acceptance passes, the third clean on both items in both browsers |
| d262c54 | 7 the context menu's label element and class gone (the label text in the item; share dialog and tests follow); 8 `SlashCommand.kind`: insertions in `/`, actions in Commands (Save, autosave, panels, fold/unfold, Settings, the file commands); 9 the settings file with one writer (writes and re-reads on one chain; a settings write as whole-line hunks away from the typing after pending keystrokes are read; a choice flips at once; leaving writes unsaved edits even with autosave off; a broken file says so at once and "Repair the settings file" mends it line by line with a `.bak`; last-good values kept beside each settings file; comments and block style survive); keys typed during "Create new file" kept and typed into it; the save dot shown at rest (a 6 px filled dot), ⌘S heard on the indicators; 10 `toolbar.indicators: { mount }`: presence and the save dot beside the field (option A of three) | items 7–10 | `>` in the field; the settings file from the palette's settings mode, autosave off from the dot, type, ⌘S; `?ws&peer` | landed; three acceptance passes: 7, 8, 10 clean; 9 clean on every reported fault, the repair path fixed last |
| 8711934 | 3 a link's preview follows its edited target (`previewKey` folds one page's spellings; Apply and an edit of a bare URL's text in the note keep the line bare; the pin stays while editing); 4 an auto-embed's player removable (an × reached by Tab, `[url]{.nopreview}`, "Show player" in the popover, a Stop/Remove bar over a pressed player); 6 every arrow lands on an embed, Backspace/Delete remove it (a list item's only content takes the item), a letter replaces it; the demo sends no COOP/COEP, so players load in Firefox (`credentialless` is not implemented there; nothing the demo loads needs isolation) | items 3, 4, 6 and the maintainer's COEP note | the demo's `https://ogp.me/` line; the SoundCloud URL on its own line; the Embeds note in Firefox | landed; acceptance clean (3, 4, 6 both browsers, 3 and 4 both sides) |
| 822c6f4 | `?ws`: a WebSocket relay in the dev server (loopback only, identities claimed not proven, dev only) and a demo transport over it, so two browser contexts share a note without the internet; `?join`: the joining page with an empty vault (no OPFS restore); `scenarios/`: a Playwright suite against the running demo, host and peer contexts, real keys, clicks and a real paste, a screenshot per step from each side, `pnpm scenarios --browser both`; Firefox's first open measured (the VM's disk: fsync ~22 ms; profiles on tmpfs make it 1.5 s) | the maintainer tests with two browsers; a gate needs no relay | `pnpm dev`, then `pnpm scenarios --browser both --url http://127.0.0.1:5173/` | landed; typecheck, build, node 18, scenarios 4/6 (share-join fails honestly: the peer's title bar empty after the join, a peer click sometimes ignored in Chromium) |

## The streams

| Stream | Items | Note | Built by | Critiqued by | Accepted by | Status |
|---|---|---|---|---|---|---|
| harness | the `?ws` two-browser transport, `?join`, the `scenarios/` suite | [m3-harness.md](m3-harness.md) | Opus | Opus (fresh) | (the suite is the harness) | landed (822c6f4) |
| live-boundary | 5b the grant boundary, 1 the join and live by default | [m3-live-boundary.md](m3-live-boundary.md) | Opus | Opus (fresh) | Opus (fresh), three passes | landed (a2fccc8) |
| live-components | 5a every component both sides, file suggestions, 2 the suggestion controls | [m3-live-components.md](m3-live-components.md) | Opus | Opus (fresh) | Opus (fresh), two passes | landed (b447848) |
| idb | (operator messages m9, m10) an IndexedDB storage backend, default on Firefox; a batch write on every VFS; `storage.backend`; Export/Import/Clear vault | [m3-idb.md](m3-idb.md) | Opus | Opus (fresh) | Opus (fresh): the recipe in both browsers | landed (1431d964) |
| fast-suite | (operator message m8) the scenario suite made cheap: no fixed sleeps, a test surface on the editor, timing knobs, workers, one matrix per stream | [m3-fast-suite.md](m3-fast-suite.md) | Opus | Opus (fresh) | (the final pass runs on it) | landed (b150b0a8) |
| live-fixes | (not in the brief) the editor bugs the fast suite exposed behind items 1, 5a, 5b and 6: the live save, autolinks on a peer's change, first keys, reloads, typing beside a widget, dead connections | [m3-live-fixes.md](m3-live-fixes.md) | Opus | Opus (fresh), four rounds | (the final pass) | landed (f267d258) |
| final-fixes | the final pass's six findings: the first click on a task box, joining over a same-named note, cut and copy of an embed, Clear vault with a share, a second share, a joined share across a reload | [m3-final-fixes.md](m3-final-fixes.md) | Opus | Opus (fresh), two rounds | a fresh re-pass on the tip (dae61cc5): clean as asked, three neighbouring findings | landed (dae61cc5, 10da65e5, 96d2deda, b1a26009, 01b00ecb, 99f7acad); the sixth round NOT landed: on `wip/final-fixes5` (5f24203d, in the bundle), see unfinished |
| chrome | 7 the context menu label, 8 the Commands results, 9 save as you type and the dirty indicator, 10 the presence indicator's placement | [m3-chrome.md](m3-chrome.md) | Opus | Opus (fresh) | Opus (fresh), three passes | landed (d262c54) |
| links | 3 link previews when the target is edited, 4 removing an auto-embed, 6 the caret and an embed | [m3-links.md](m3-links.md) | Opus | Opus (fresh) | Opus (fresh): clean | landed (8711934) |
| focus | (not in the brief) a code block's field taking the focus and the page scrolling on load, found on the base | [m3-focus.md](m3-focus.md) | Opus | Opus (fresh) | Opus (fresh), two rounds | landed (67dfb2f) |
| idb | (m9, amended by m10) an IndexedDB store behind `VfsInterface`, chosen in Firefox, the OPFS elsewhere; `batch` on every backend (a restore, a version-log append, a new comment's document: one commit each); `storage.backend` and `?storage=`; migration dropped for *Export vault*, *Import vault*, *Clear vault* and the switch recipe; the benchmark; Firefox on disk: first open 87 s → 1.5 s, first title-bar search 18.6 s → 4 ms | [m3-idb.md](m3-idb.md) | Opus | | | built (wip/idb), not yet critiqued |

## Gates on the branch

| Landing | Gate | Result |
|---|---|---|
| final-fixes, round 5 (99f7acad) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; storage; codeblock; `pnpm test:run` (beside the third verification's and the critic's runs) | ok; ok; 19; 238; 88 (the e2e files need `/usr/bin/google-chrome`, as always); 1197 passed, 6 expected failures, three load flakes (`own-line-keys` the card under a URL, `live` a reader's note, `status` opens its detail) passing alone 3/3 (42/42 each run) |
| final-fixes, round 5 (99f7acad) | `pnpm scenarios --browser both` against `mono-demo`, the whole fast suite under systemd (285 scenarios per browser, 2 workers per engine), beside the third verification's own whole suite | 565/566 in 21 min 59 s wall, 40 min CPU; the four `final-two-shares-*` cases `open`; the one failure (`fence-outside-share`, Firefox) passes alone 6/6 |
| final-fixes, round 4 (01b00ecb) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; storage; codeblock; `pnpm test:run` | ok; ok; 19; 238; 88 (the e2e files need `/usr/bin/google-chrome`, as always); **1198 passed, 6 expected failures, none failing** |
| final-fixes, round 4 (01b00ecb) | `pnpm scenarios --browser both` against `mono-demo`, the whole fast suite under systemd (265 scenarios per browser, 2 workers per engine), beside the second verification's own whole suite | **526/526** in 20 min 39 s wall, 37 min CPU; the four `final-two-shares-*` cases `open`; the ten slowest led by those four (40-41 s) and the settings rounds (37 s) |
| the refusal fixes (b1a26009) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; storage; codeblock; `pnpm test:run` | ok; ok; 19; 238; 88 (the e2e files need `/usr/bin/google-chrome`, as always); 1194 passed, 6 expected failures, two load flakes (`own-line-keys` stacked players, `status` opens its detail) passing alone 3/3 (19/19 each run) |
| the refusal fixes (b1a26009) | `pnpm scenarios --browser both` against `mono-demo`, the whole fast suite under systemd (253 scenarios per browser, 2 workers per engine) | 504/506 in 21 min 30 s wall, 38 min CPU; the four `final-two-shares-*` cases `open`; the two failures (`accept-c-suggest-heading`, `accept-c-suggest-callout`, Chromium) alone: heading 6/6; callout 1/3 while the vitest run loaded the machine, then 5/5 with it quiet (the `/` menu's "callout" row not drawn within 5 s under load) |
| final-fixes, round 3 (10da65e5) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; storage; codeblock; `pnpm test:run` | ok; ok; 19; 238; 88 (the e2e files need `/usr/bin/google-chrome`, as always); 1195 passed, 6 expected failures, one load flake (`callout` the kind's menu) passing alone 3/3 |
| final-fixes, round 3 (10da65e5) | `pnpm scenarios --browser both` against `mono-demo`, the whole fast suite under systemd (245 scenarios per browser, 2 workers per engine), beside the verification pass's own whole suite | **490/490** in 19 min 43 s wall, 35 min CPU; the four `final-two-shares-*` cases `open` |
| final-fixes (dae61cc5) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; storage; codeblock; `pnpm test:run` | ok; ok; 19; 238; 88 (the e2e files need `/usr/bin/google-chrome`, as always); 1194 passed, 6 expected failures, none failing |
| final-fixes (dae61cc5) | `pnpm scenarios --browser both` against `mono-demo`, the whole fast suite under systemd (224 scenarios per browser, 2 workers per engine) | **448/448** in 18 min 18 s wall, 32 min CPU; the four `final-two-shares-*` cases `open`; fourteen runs over the 20 s budget (the settings rounds, the 5b sequence, the caret-commenter cases, the two-shares cases) |
| live-fixes (f267d258) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; storage; codeblock; `pnpm test:run` | ok; ok; 19; 238; 88 (the e2e files need `/usr/bin/google-chrome`, as always); 1183 passed, 6 expected failures, one load flake (`status` opens its detail on Enter) passing alone 3/3 |
| live-fixes (f267d258) | `pnpm scenarios --browser both` against `mono-demo`, the whole fast suite under systemd (185 scenarios per browser, 2 workers per engine), run beside the final pass's own whole suite (load average 20) | 362/370 in 19 min 14 s; no `open` scenario left. The eight failures rerun alone three times each in both browsers: 40/42 runs pass; the two that do not are the browser and the network, not the editor: Firefox's process went away mid-scenario three times (`acc3-away30-comment` once, `focus-empty-fence-reload` and `accept-focus-empty-fence-reload` once each, 'Target page, context or browser has been closed'), and `accept-c-suggest-link-preview-ogp` failed once in both browsers at the same moment on the card not drawn within 5 s (the fetch of ogp.me, as the live-fixes critic had traced to DNS timeouts on this machine) |
| fast-suite (b150b0a8) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; codeblock; `pnpm test:run` | ok; ok; 18; 88 (the e2e files need `/usr/bin/google-chrome`, as always); 1166 passed, 6 expected failures, two load flakes (`rich-embeds` pressed from the keyboard, `status` opens its detail on Enter) passing alone 3/3 (42/42 each run) |
| fast-suite (b150b0a8) | `pnpm scenarios --browser both` against `mono-demo`, the whole fast suite under systemd (183 scenarios per browser, 2 workers per engine) | 332/334 on the gate in 15 min 43 s wall, 27 min CPU, and 23/32 `open` ones passing; the two failures (`accept-fence-before-edit` Chromium, `storage-switch-recipe` Firefox) pass alone 6/6 each; the nine `open` failures are the recorded editor bugs (the reload races, first keys at a joined note's end, the autolink flush mid-URL, the held press after a comment card, the away count), five of them live-fixes' |
| harness (822c6f4) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node` | ok; 18 passed (13 relay) |
| harness (822c6f4) | `pnpm scenarios --browser both` against `mono-demo` | 4/6: `type-both-ways` and `suggest` pass in both; `share-join` fails in both on the joined note's name missing from the peer's field, and in Chromium on the peer's click into the heading ignored (taken by live-boundary) |
| harness (822c6f4) | `pnpm test:run` | not re-run at this landing (no editor code changed; the builder's run on its branch: 1003 passed, 5 expected failures, two load flakes passing alone); run at the next landing |
| links (8711934) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; `pnpm test:run` | ok; 18; 1042 passed, 5 expected failures, 135 skipped (no failures) |
| idb (1431d964) | storage (Node and Chromium); vault; codeblock; markdown-editor `pnpm typecheck`, `pnpm build`, `pnpm test:node`; `pnpm test:run` | 237; 125; 88; ok; ok; 18; 1165 passed, 6 expected failures, three load flakes (code-tabs, embed-keys, link-preview) passing alone 65/65 |
| live-components (b447848) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; vault; codeblock; `pnpm test:run` | ok; 18; 112; 88; 1162 passed, 6 expected failures, one load flake (code-tabs) passing alone |
| the runner fix (6cd2814) | `pnpm scenarios --browser both` against `mono-demo`, the whole suite under systemd (85 scenarios per browser, ~25 min each) | 165/170: Chromium 82/85 (`acc2-b-1-comment`, `acc3-b-1-comment`: a commenter's Enter inside its suggestion, fixed on live-components' branch; `fence-outside-share`: intermittent, the host's line reaching the peer past 5 s about half the time), Firefox 83/85 (the two b-1 cases) |
| focus (67dfb2f) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; `pnpm test:run` | ok; 18; 1093 passed, 6 expected failures, one load flake (callout) passing alone |
| focus (67dfb2f) | `pnpm scenarios` groups against `mono-demo`, both browsers | focus 14/14; share-join 2/2 (the peer's title bar now named); type-both-ways 2/2; suggest 2/2 |
| live-boundary (a2fccc8) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; `pnpm test:run`; vault; codeblock | ok; 18; 1087 passed, 5 expected failures, none failing; 112; 88 |
| live-boundary (a2fccc8) | `pnpm scenarios` against `mono-demo` | not whole: two acceptance scenario files close a browser context the runner shares, so in both browsers the run dies there and every later scenario fails in 0 s (a scenario-file bug, being fixed in a follow-up); run in groups: Firefox's `acc3` group and `accept3-chrome` pass but the commenter's-Enter case (live-components'); `accept-neighbours-edit` fails in Firefox on tmpfs (follow-up) |
| chrome (d262c54) | markdown-editor `pnpm typecheck`, `pnpm build`; `pnpm test:node`; `pnpm test:run`; config; codeblock | ok; 18; 1064 passed, 5 expected failures, 2 load flakes (callout, code-tabs) passing alone; 12; 88 (its e2e files need `/usr/bin/google-chrome`, as always) |
| chrome (d262c54) | `pnpm scenarios --browser both` against `mono-demo` | Firefox 20/21, Chromium 20/21 (alone; under the full suite's load Chromium's browser process died mid-run and every later scenario failed in 0 s): the only failure `share-join` on the peer's title bar (live-boundary's, fixed on its branch) |
| links (8711934) | `pnpm scenarios --browser both` against `mono-demo` | 10/14 under load; alone: the four links scenarios pass in both browsers, `type-both-ways` passes in Firefox (load), `embed-removed` in Firefox needed a fresh host profile (the persistent profile kept the document as it was served before the COEP change: the player card said "this page blocks embedded players"; a gotcha now in the suite's README); `share-join` fails on the peer's title bar in both (live-boundary's) |

## Critiques and what changed because of them

### final-fixes, reviewed and accepted after a round

A fresh reviewer ran every fix from both sides in both browsers and
found all eight items holding: a press whose button comes up after the
hold ends ticks exactly once on both sides and a reader's click ticks
nothing; the joiner's own same-named note holds neither the host's words
nor the peer's after a rejoin, and the peer's words never reach the
host; the cut embed's clipboard text is exactly the URL line and Ctrl+Z
restores it; the files come back from the switch recipe and the share
does not, as decided; the second share's cause is in the code as the
note says (`share.ts` `start()` closing the first share's storage,
`live.ts` `begin()` dropping its connections, `mayGoLive` false back on
the first note). Two consequences of the fixes had to be fixed before
the re-pass: the rejoin after a reload put back live a joiner who had
stopped live, and a reload had been the only way out of a share (there
was no Leave share); and Clear vault on a joiner cleared the share's
copy, not the joiner's vault, because the archive commands read the
persistence's file system, which a join points at the share's store. The
round added a Leave share action, made the rejoin honour the last live
choice, pointed the archive commands at the person's own vault, and made
the Firefox cut look its block up again at removal (a live edit between
the key and the async clipboard write would have shifted its position).
Recorded: a host clearing its vault with a peer joined leaves the peer's
status unchanged; the joiner's input hold can outlast `live.ready`, so
keys typed into the title bar during it can reach the note; the
embed-keys cut/copy vitest case is flaky under a shared clipboard.
The third round (the re-pass's findings) was reviewed again: the title
bar pressed during the hold as commenter and editor at both timings held
exactly what was typed with the pasted link never back; every spelling
of an unshared name was refused except hidden paths, which the lead
closed in two steps (`.hidden/plan`, then `.settings/evil`: only the
person's own settings files are exempt), the reviewer's fifteen cases
in the live matrix; "Rename to" an unshared name doing nothing is
recorded. The fourth round (the verification's finding) was reviewed
too: a click into the note then typing lands once, a second Enter joins
once, a commenter's pasted link never comes back, no double press; two
edge findings went to a fifth round: a replayed first click found by
its index among same-text blocks could tick the wrong task when the
host split a twin task during the hold, and keys typed with the focus
already in the note right after a join were dropped. The fifth round
was reviewed as well: the carried press never ticks another task (the
host retyping a twin to match, both twins edited, the pressed task
deleted), the carried caret lands the host's next keys once and sanely
when a peer deletes the paragraph it types in, a selection survives a
peer's tick on that task, keys after a join follow the focus (Tab, a
click, Firefox's body focus, a commenter's link never back). One
finding, older than the round, went to a sixth: held keys replayed at
the mouse-down point ignore a selection made during the hold, so
double-clicking a word and typing over it in the first second after a
join corrupted the word on both sides.

### live-fixes, reviewed and accepted over four rounds

A fresh reviewer took the permission and convergence review of live
mode. Bugs 2, 3, 5 and 6 held: a URL typed with a pause, cut by
`maxWait`, or with no word end gives one whole link and the same
Markdown on both sides; held keys are replayed, not dropped, if live
mode fails to start; the chrome guard is limited to text fields; a
tool's write to an open unchanged note is taken in. The boundary could
not be broken: a non-writer never writes, a comment grant is refused by
the log. Bug 1's first fix (a live save on the log's head) traded the
5b loss for a quieter one: a save made outside live mode by a third
contributor or a tool was overwritten with no copy and no notice, and
the history it went to has no UI; the retry path also left the very
conflict copy it set out to avoid. The builder answered with the rule
that stands (only a live render is written over; anything else is kept
as a copy with a notice; the base read inside the log's lock). The
reviewer's second pass found the widget-caret fix still splitting a
word in two places (the first key at the widget, the rest at the stale
editor caret) and a gap in the live-writer rule (a key heard once
counted as live until the session ended); both fixed, the reviewer's
cases folded into `boundary.test.ts` and `suggestions.test.ts`
(31/31 both engines), and its last attempts to split a word, plain and
bold, by click and by End, failed. The rebase onto the landed fast
suite found one regression of the stream's own (a footnote's `:` typed
by the widget path, bypassing the input rule; now ProseMirror widgets
only). Recorded, not fixed: one unexplained wrong-block insertion in
about nineteen runs, link previews fetched for half-typed URLs while a
peer types one live.

### fast-suite, reviewed and accepted after a round

A fresh reviewer accepted the design (the test surface, the knobs, the
workers, one matrix per stream) and found what the first fast pass had
papered over: `fence-outside-share` typed before the peer's line had
reached the host; the idb switch recipe compared the wrong note and
wrote its archive outside `--out`; a `settings.test.ts` case accepted a
completion by an Enter CodeMirror ignores during its interaction delay;
`pressF5` waited up to 1.5 s for a navigation that never came, and
several condition waits swallowed their timeout with a `.catch`; the 5b
sequence ran on the shortened windows only and never checked that the
peer kept its words while the host was away; the liveness, forget and
join windows had no expiry proof; per-key typing delays and three
vitest sleeps remained against m12; `tmp/*.mjs` scripts and stale text
were left behind. The round answered each (the note's "The critic's
round"): waits on the toolbar's search state and the popover's preview
on the test surface, the recipe through `fileOpen`, the completion by
a click, an at-once reload, no swallowed wait, `acc2-a-5b-*` on the
editor's real timing plus `acc2-a-5b-away-past-*`, `timing-*` expiry
scenarios fast in the gate and real under `--slow`, keys one at a time
with a drawn frame each and clicks pressed until seen, the critic's
repros folded into the matrices. What the round could not close is
marked `open` on the scenarios that fail on editor bugs and handed to
the live-fixes stream.

### focus, reviewed and accepted

A fresh reviewer confirmed the cause with its own caret probe (typing
while Firefox's file reads landed: the caret never jumped), and found
the brief's goal unmet in two cases the builder's test never reached
(its empty fence was a hidden tab of a code-tabs group): a loaded note
with a lone empty fence still took the focus, and a note whose first
block is a code block focused that block's field through the load's
`setTextSelection(0)`. Both fixed; the comment-margin test's change was
judged honest but hiding a bug, now kept visible as an `it.fails` case.
The acceptance pass found the maintainer's case clean and two
neighbours: a code-first note opened through the title bar (not a
reload) still focused the field, and in Chromium a click after a comment
card typed at the old caret (the comment's close dispatched before
ProseMirror had read the click). Both fixed.

### live-boundary, reviewed and accepted over three passes

A fresh reviewer could not break the note-bound session through
navigation (undo, fast switching, two peers, a second share, reloads,
the peer in its own settings file, pastes while away: every message
posted in the page hooked, nothing leaked) but found two holes older
than the stream and inside its brief: a fence naming a file outside the
share sent that file's text to the peer once live (and the stop-live
save wrote it into the note), and comment folders keyed by the note's
basename replicated an unshared note's comment; also the last words
before a second share opened were lost. Fixed, then three acceptance
passes: the first found the maintainer's sequences clean but a fence
TYPED while live leaking the file, a joiner's "Create new file" leaving
it in the shared note, a host reload ending the share with a ghost
caret, a commenter's caret misplaced in Chromium, the shared note not
findable by name after leaving; the second found the boundary clean
everywhere and presence wrong (the host "reappearing" on the peer ten
seconds after leaving: a second connection's close clearing the away
state), a reload reverting the peer's last words, carets in the wrong
suggestion, the host's live-typed fence losing its name, a newcomer
seen only on the heartbeat; the third was clean on both items and
found two neighbours (a peer typing the instant its note opens; the
fence field offering file commands to a commenter), fixed in a fourth
round. The maintainer's Firefox "Joining… stuck" never reproduced; what
cleared it was only the toolbar's rebuild, so a live start that failed
now reports itself in the field.

### idb, reviewed and accepted

A fresh reviewer counted IndexedDB transactions on the thread (a batch
of 1000 writes: one; a 1000-file restore: two; a log append: one),
killed a worker mid-batch at eight delays (0 or all 3000 files landed,
both engines), compared paths, sizes, depth, watchers, mtimes and the
two-worker lock against OPFS (identical), round-tripped CRLF, binary,
zero-byte, unicode and deep entries through the zip in both stores, and
reproduced the Firefox numbers on a fresh disk profile (87 s → 1.8 s,
23 s → 2 ms). It accepted the backend as it was and sent back the m10
part: the switch recipe could reopen the cleared store on Firefox (the
archive's settings files landing early in a non-transactional import
overwrote the preference mid-import), a person flipping the setting
without the recipe was told nothing, folder-less zips were refused, and
the "identical after" check exempted too much. Fixed; the acceptance
pass then performed the recipe in both browsers with the vault
identical after and found the settings row reading "Auto" after a
switch (now the store in use), no progress during a long import, a
refusal only after the file pick: fixed in a last round.

### live-components, reviewed and accepted over two passes

A fresh reviewer confirmed both of the maintainer's cases fixed in both
browsers and eight neighbouring components typed by itself, and found
three permission holes in the new file writer, each reproduced by a
scratch test: a peer with an edit grant could create any file in the
host's vault (the settings folder included, and `../escape.md`), the
overwrite check could be beaten by guessing a file's content, and the
"Keep your file" answer published the host's file to the commenter who
guessed its name. Fixed with attack tests (the writer bounded by the
share's paths and never a hidden or out-of-vault path; agreement by
this replica's own read; "Keep yours" leaving an empty body and saying
the contents stay private). The first acceptance pass found the exact
report clean and, in the sweep, adjacent fences diverging between the
sides (a view-update diff splitting a block that shared a prefix with
its neighbour: fixed at the root, with a sync-plugin test in both
orders), a suggested front-matter property invisible, rich suggestions
drawn as source; the second found those fixed and only a Firefox key
path past a wrapped suggestion, a suggested URL's preview not fetched
and a misleading embed label, fixed in a third round. The commenter's
Enter inside its own suggestion, found by the boundary stream's pass,
passes with the block-by-block suggestion ranges.

### chrome, reviewed and accepted over three passes

A fresh reviewer measured every menu against the base (rows, offsets,
the switch and check's place: identical), confirmed no label class
remained anywhere, and found item 9 not done: the settings file still
had two writers (the code view's save and the config's write) with no
order between them, so on Firefox with real disk writes the toggle
flipped back and typed lines were deleted (a data-loss blocker), and
leaving a file with autosave off silently dropped the edits; ⌘S did
nothing with the focus on the dot. Fixed in a round, then three
acceptance passes by subagents that had not seen the code: the first
found the race still alive on a Firefox disk profile by a toggle-then-
type sequence that split a line and broke the file (the merge of a
settings write placed a trailing newline inside a line being typed),
the switch lagging seconds, keys lost after "Create new file", the dot
unreachable with autosave on (decided: shown at rest); the second found
a space dropped under a faster stress (keystrokes the browser had
inserted but the code view had not read; and a settings change too
wide, re-indented comments reaching the typed line), keys lost after
Create, a comments-only file losing its comment; the third found only
the new repair path wanting (a broken file saved still said "Saved";
Repair threw the file away) and everything else clean. Also found and
recorded, on the base: after a reload typing at a paragraph can land in
a code block's tab field (`setSelection` in codeblock.ts focusing the
field); assigned after the landings.

### links, reviewed and accepted

A fresh reviewer ran the maintainer's exact sequence and its variations
(a fragment, `http`, the host's case, a real change to another page,
a prose link, the pin after the ×) counting preview requests, 13
round-trip forms byte-identical, the player's × and `{.nopreview}` over a
reload, the arrows over four stacked players and an embed in a list
item, and confirmed the COEP finding (the demo sent `credentialless`;
Firefox's `NS_ERROR_DOM_COEP_FAILED`; nothing the demo loads needs
isolation, iroh-web's wasm included; `?ws` fine without). No blockers;
sent back and fixed: no keyboard route to a player's × short of loading
the provider (the × had `tabindex=-1`; a real button now), an embed
deleted inside a list item leaving an empty bullet (the item goes with
it). Noted: a keydown race (Home then Backspace with no gap joins the
URL lines in Chromium 5/5 at 0 ms, 0/5 at 16 ms; a person will not hit
it), the userinfo fold, four other dev servers still sending COEP. The
acceptance pass (a third subagent, the items verbatim, both browsers,
both sides of a share) was clean on all three; of its neighbouring
findings, editing a bare URL's text in the note now keeps it bare with
the target following (item 3's rule in the note), and a letter typed on
a selected embed replaces it; the hover card on an inline link is there
(a Playwright screenshot removes it: SESSION.md), the Firefox gutter
mark under a loaded player did not reproduce.

### harness, reviewed

A fresh reviewer re-ran the suite in both browsers (the same 4/6 and
the same single honest failure), the Node tests, and the fsync
measurement (a fresh Firefox profile: 196 s on disk, 2.4 s on tmpfs;
`dd oflag=dsync` ~24 ms a write), probed the relay with raw sockets and
smoked the plain demo and each flag. Two findings sent back and fixed:
the relay accepted a WebSocket from any page the browser visited (only
the TCP peer was checked; `Origin: https://evil.example` was welcomed
where Vite's own guard answers 403): it now refuses unless `Host` and
the `Origin`'s host are loopback, with tests; and `remote` on `?ws` is a
claim (a second hello took an identity over) that the editor gates
grants on while the status says "verified", with nothing in the code
saying so: written at the top of both files and in the README, and a
held identity is now refused rather than taken over. Also fixed: the
runner's default URL (the builder's own port), a paste fallback that
acted through a dispatched event, five relay cases the test lacked, the
note's account of when the peer's field empties (before any click).
Accepted: the relay's design, close reaching the other end (~110 ms),
the helpers' real input, the tmpfs decision.

## Acceptance

The record is [m3-acceptance.md](m3-acceptance.md): one section per
pass, a table per item (what was done, Chromium, Firefox, cases, shots,
verdict), then what failed, ranked, with steps. Every pass was made by
an Opus subagent that had not seen the stream's code, against the
stream's build, in both browsers, with real input, two contexts for
anything live; from m12 on, every reproduction is a case in the
stream's matrix.

| Pass | On | Result | What it found |
|---|---|---|---|
| links | the links stream | clean | nothing failing; the exact `https://ogp.me/` → `https://ogp.me` sequence passes both browsers |
| chrome, three passes | the chrome stream | clean on the third | a dropped space in the settings file's merge (a real bug, fixed); the first search's cost on a Firefox disk profile (Firefox's, m7) |
| live-boundary, three passes | the live-boundary stream | the grant boundary clean on every pass | the peer's title bar unnamed after a join; an absent host's wording; two same-name checks failing on Firefox's disk profile (m7) |
| focus, two rounds | the focus stream | clean on the second | the empty fence hidden as a tab, a load's focus on a heading with a comment |
| live-components, two passes + a third round | the live-components stream | clean after the third round | a commenter's Enter inside its suggestion; a block inserted beside one of its kind; file suggestions' conflict wording |
| idb | the idb stream | clean; the switch recipe performed in both browsers | the recipe's archive on a disk profile is Firefox's cost (m7) |
| **final, on f267d258** | the whole list, the fast suite | **all ten items pass as asked in both browsers; six failures in the neighbouring things** | whole suite 365/370 (the ogp cold fetch, a wrap probe under load, two Firefox disconnects at the lead's restart); then: a second share drops the first share's peer; the peer's first click on a task box after joining ticks nothing; joining writes over the peer's own same-named note; a joined share does not survive the peer's reload; Ctrl+X on an arrow-reached embed removes nothing; Clear vault with a share open says nothing. Each is a case marked `open` in its matrix (6aa670c8), taken by the `final-fixes` stream |

| **verification 3, on 99f7acad** | the fifth round's claims, tried against | **round 5 holds in both browsers: the kept press never ticks another task (a same-text task added above or the clicked line deleted: nothing; the host typing in the clicked line or splitting a twin: the clicked task; two peers ticking twins at once: both on all three sides; the host ticking while a peer types in that line: it ticks and the words stay whole); keys go where the focus is; no `open` case left but the four two-share runs** | whole suite 577/580 (two load intermittents passing 6/6 alone; the ogp card case failing most runs alone on the dev server's own fetch of ogp.me timing out, environment-dependent, see unfinished); the groups 3× clean in both browsers; noted: keys typed blind right after Enter on the link reach the note for an editor (the join moves the focus there) and nowhere for a commenter (the focus stays in the field; Tab lands on a title-bar button), which a person cannot tell apart without looking |
| **verification 2, on 01b00ecb** | the fourth round's claims, tried against | **round 4 holds in both browsers: the first click ticks while the host types in the heading, in two blocks by turns, with the task in a quote or a callout; keys typed blind after Enter on the link reach neither note (commenter and editor, fast and real timing) and keys typed after a click into the note arrive whole; one limit a person hits** | whole suite 541/544 (three load intermittents passing 6/6 alone; the `open` cases); then: the host typing in the clicked task's own line during the join drops the first click (8/8; `final4-first-click-same-block-while-host-types`, `open`, final-fixes' fifth round); the second share unchanged |
| **verification, on 10da65e5** | the third round's claims, tried against | **the three fixes hold in both browsers (the title bar at the first frame takes every key; the player's ×, the preview's ×, a table cell, the live status act on the first press; a third person's ✓ on its first press; unshared notes refused by wikilink, search and a new `[[name]]`; Clear vault on `?join` leaves the share open); one new failure** | whole suite 502/508 (the ogp cold fetch, four load intermittents passing 6/6 alone; the `open` cases); then: a joiner's first click on a task box while the host types live ticks nothing (15/15 both browsers; `final3-first-click-while-host-types`, `open`, final-fixes' fourth round); typing straight after Enter on a pasted link goes into the note's heading (recorded as the "Create new file" flow, questioned; the fourth round changes it); the second share unchanged |
| **re-pass, on dae61cc5** | the whole list again, the fixes tried against | **all ten items clean as asked in both browsers; the fixes hold (Leave share → reload → paste again; Stop editing live → reload; cut/undo/redo of an embed from either side of a live share; Export/Import/Clear on a joiner and on a host with a peer joined); three new neighbouring failures, all in the join's input hold** | whole suite 447/448 of the existing cases (one Firefox intermittent passing 6/6 alone); then: keys typed into the title bar right after a join land in the heading on both sides; a joiner's first click on a player's × removes nothing; a wikilink to a note the share does not cover opens an empty editable note (nothing leaks). Each a case marked `open` (82de6a69), taken by final-fixes' third round. The second share is unchanged (design, unfinished). Not tried: a Chromium host with a Firefox peer, the maintainer's own setup (the runner runs one engine per scenario) |

Item 11's storage switch recipe passed in both browsers on a vault with a
note and a settings line, on a joiner and on a host with a peer joined;
with a share open the share does not survive it, as decided and
documented.

**Where the mission ends (the operator's wrap-up, m13 and m14).** Every
one of the maintainer's ten items passes as asked in both browsers on
the final tip, by three fresh passes (the final pass on f267d258, the
re-pass on dae61cc5, the verifications on 10da65e5, 01b00ecb and
99f7acad), with every reproduction a case in the stream matrices. Of
what those passes found in the neighbouring things, everything is fixed
and verified except: a second share of a different note dropping the
first share's peer (a design change, asked below), the commenter's blind
keys after Enter on a link going nowhere without a word, the ogp.me
card's dependence on this VM's network, and the sixth round's selection
fix left on its branch. The whole fast suite on the final tip is
565/566 (the one alone 6/6) with the four two-share cases `open`.

## Unfinished or known broken

- **The fast suite's target (m8) is not met on this VM (the fast-suite
  stream, m3-fast-suite.md).** Both browsers take about 15.5 min at two
  workers per engine, the default (a sixth of the cores). Four workers
  finish in 10.5 min but break 16 scenarios, and under that load the
  typing peer's own note loses what it typed live and menus open late:
  an editor bug under load, not the harness, reproduced only by
  `--workers 4` (throttling one peer's CPU 6x and 20x did not reproduce
  it), recorded in SESSION.md. Thirteen runs are over the 20 s budget
  without being marked `slow` (the runner lists them): the 16-toggle
  settings rounds, the 5b sequence on the editor's real timing (the
  critic's requirement), the caret-commenter cases on the editor's slow
  drawing of a caret inside another commenter's suggestion; marking
  them `slow` would drop them from the gate, so they stay.
- **A second share drops the first share's peer (the final pass's
  first finding; `final-two-shares-{edit,comment}`, `open`).** A host
  with peer A on `sharing.md` who shares `test.md` to peer B loses
  peer A: `share.ts` `start()` closes the first share's storage,
  `live.ts` `begin()` drops the single away slot and says goodbye to
  peer A, and back on `sharing.md` the editor's open share is still
  `test.md`'s, so the host cannot go live there ("away from the live
  note"). Nothing leaks across. Several concurrent shares per editor is
  a design change (an open share per note, an away slot per share, the
  demo keeping and reopening several shares, the 5b boundary suite
  rerun), written up in m3-final-fixes.md and asked below; not started.
- **Round 6 of final-fixes, not landed (`wip/final-fixes5` at 5f24203d,
  a second ref in the bundle).** The fifth round's critique found that
  keys held while a joined note starts were replayed at the mouse-down
  point, ignoring a selection made during the hold: double-clicking a
  word in the first second after a join and typing over it corrupted
  the word on both sides (`critic5-join-keys-over-selection`, `open` on
  the branch tip). The round fixes it (a standing selection is typed
  over once when the hold ends; Shift with Home, End, ← and → while held
  extends the selection; a drag case, a Shift+End case and a vitest
  case prove it in both browsers) and its gates were typecheck, build,
  node, vitest 301/301 and 300/300, the groups 3×, and the whole suite
  577/580. Under the operator's wrap-up rule (m13, m14: land only on a
  clean whole suite) it stays on its branch: one of the three was
  `critic5-first-click-other-made-twin` in both browsers, which also
  fails on the round's base 2279ead7 (the host changing task A's text
  to B's while the joiner presses B ends with one ticked task holding
  two paragraphs, not traced; SESSION.md on the branch), the other two
  pass alone. The maintainer can land it with
  `git merge --squash wip/final-fixes5` after reading its note's
  round-6 section.
- **The ogp.me preview card is environment-dependent.** The dev
  server's own fetch of `https://ogp.me/` hits its 8 s timeout on this
  VM now and then (19 times in one session, while `curl` from the shell
  answers in 0.1 s), and a timeout is cached as "no preview" for a day
  (SESSION.md), so `accept-c-suggest-link-preview-ogp` fails most runs
  alone in such a stretch and passes in others; the live-edit variant
  passes. The editor also asks the server for a preview of every
  partial URL while a peer types one live (SESSION.md). Not a regression
  of any round (the third verification could not tell which of the two
  keeps the card away); a fixed-content preview target in the harness
  would make the case the editor's alone.
- **Keys typed blind right after Enter on a share link** reach the note
  for an editor (the join moves the focus there) and nowhere for a
  commenter (the focus stays in the field; Tab lands on a title-bar
  button and the keys are dropped without a word). This follows "keys
  go where the focus is", but a person cannot tell the two apart
  without looking; a word in the field for the commenter case is the
  next step.
- **Scenarios `open` on editor bugs: the four above only.** The fast
  suite's fourteen `open` scenarios all pass since the live-fixes landing
  (f267d258); the final pass's fourteen `open` cases are down to the
  four `final-two-shares-*` since dae61cc5.
- **Intermittent under load (recorded, not fixed).** A whole run at two
  workers per engine shows 0-2 flakes that pass alone: a fence suggestion
  accepted before an edit, the storage switch recipe, a caret drawn late
  inside another commenter's suggestion, the controls at 1400 px; the
  vitest `components` file in Firefox under load ("a fence named by a
  file", "a second fence as a tab"); `rich-embeds` pressed from the
  keyboard and `status` opening its detail under the full `test:run`.
  Under four workers per engine the typing peer's own note loses what
  it typed live: an editor bug under load with no repro scenario yet
  (SESSION.md).
- **Firefox's OPFS (the idb stream, m3-idb.md).** The demo's vault is in
  IndexedDB in Firefox now: on this disk its first open went from 87 s to
  1.5 s and the title bar's first search from 18.6 s to 4 ms. What still
  waits on Firefox: anyone who chooses its OPFS (`storage.backend: opfs`,
  `?storage=opfs`) pays the old cost (83-114 s to restore the demo, a
  first search of 19-26 s, 88 s to import the demo's archive), and
  IndexedDB there does not fsync each commit. The paragraph below
  predates it.
- **Firefox on a disk profile is slow, and that is Firefox's** (the
  maintainer, 2026-10-30, through the operator): the demo's first open
  (60–180 s here), the title bar's first search over OPFS (5–15 s) and
  the stress probes the chrome stream ran on disk are a known Firefox
  bug with OPFS, which issues a great many fsyncs; this machine's disk
  is encrypted, which makes each slower. The maintainer has reported and
  benchmarked it: <https://bugzilla.mozilla.org/show_bug.cgi?id=2072928>
  and <https://bugzilla.mozilla.org/show_bug.cgi?id=2072923>. Not fixed
  in the vault or the editor; not a gate. The scenario runner keeps
  Firefox profiles on tmpfs by default (1.5 s first open). **What the
  `idb` stream changes (1431d964):** on Firefox the vault lives in
  IndexedDB by default, where the first open is ~2 s and the first
  search answers in milliseconds on a disk profile; OPFS on Firefox
  stays as slow as Firefox makes it (a person who forces `?storage=opfs`
  or chooses it sees "Searching…" while the index loads), which is what
  still waits on Firefox's fixes. Where a
  Firefox assertion failed only because of it: the live-boundary
  stream's `accept-neighbours-{comment,edit}` scenarios on a disk
  profile (the title bar's "Create new file" row not shown within 20 s;
  the "same name" checks then failed as a knock-on); the chrome stream's
  first and second acceptance passes measured the settings switch and
  the first search on disk (the dropped-space race it found on disk was
  a real merge bug, since fixed, not the disk).

## What I would do next

1. **The editor under load.** At four workers per engine the typing
   peer's own note loses what it typed live and menus open late
   (m3-fast-suite.md, SESSION.md); throttling one peer's CPU did not
   reproduce it, so the cause is still unknown. Finding it is what
   would bring the whole suite under the 10-minute target (m8) on this
   VM, and it may be a real bug on a slow machine.
2. **The caret drawn late inside another commenter's suggestion**
   (`acc3-caret-commenter-*`, 21-46 s under load, the slowest cases
   after the settings rounds) and the one unexplained wrong-block
   insertion in `acc3-second-peer-comment` (once in about nineteen
   runs; the critic's candidate cause is the stale editor caret beside
   a widget, since changed).
3. **Dead connections in the other transports.** Only the demo's `?ws`
   transport drops a connection that closed before anyone took it; the
   memory network's and iroh's accept queues may have the same gap, and
   live mode cannot tell a dead connection from a live one because
   `Connection` has no closed flag (SESSION.md).
4. **Link previews fetched for half-typed URLs** while a peer types one
   live (the own-line rule accepts an unlinked URL, so each arriving
   fragment is fetched); a debounce on the receiving side.
5. **Firefox's process going away** mid-scenario, three times in the
   last reruns on the tip and once in a whole run; the runner charges
   its worker only the one scenario, but the cause (memory, the
   wrapper's libraries, Playwright's Firefox build) is not known.
6. **The presence wording and the two dots side by side**, the settings
   file's parse-error wording, a host's raw `setContent` on a live note
   (SESSION.md); from the earlier parts' lists: the notes page, live
   mode's remaining edges, attachment blobs, the sidecar's growth.

## Questions for the maintainer

- The peer's view of an absent host is "elsewhere in the share" (the
  avatar and caret gone, the detail listing them muted, the compact
  status saying "N peers elsewhere in the share"). Right, or should an
  absent host read as gone?
- File suggestions: a commenter's proposed file shows on the host as a
  card (name, "new file", the code); ✓ creates it, and a name the host
  already has offers "Keep your file (its contents stay private)" or
  "Save theirs as … (conflict …)". A contributor's fence naming a file
  the share does not cover is proposed the same way, never written by
  itself: an edit grant covers the share's documents, not the host's
  vault. As decided; say if a contributor should be able to create
  files outside the share without the host's ✓.
- `covers`: a share never writes a hidden path (`.settings/…`,
  `.vault/…`) or a path outside the vault, whoever names it. Fine?
- Comment folders are keyed by the note's full path now
  (`comments/docs/plan/` for `docs/plan.md`; a root note keeps
  `comments/plan/`), so a same-named note in another folder cannot share
  a folder with a shared note. Existing comments in an old name-keyed
  folder stay where they are. Acceptable as a format change while
  comments are still off by default?
- "Save as you type" off now means no write per keystroke: leaving a
  file, closing, destroying the editor and the page's `pagehide` still
  write the unsaved edits. Right, or should off mean the edits are the
  reader's to save?
- The settings file's "Repair" (the dot's menu) mends a broken file line
  by line with a `.bak` of the original and keeps the last-good values
  beside each settings file (`.<name>.good.json`, one more file per
  settings file in `.settings/`). Keep, or prefer a plain refusal?
- The indicators sit right of the title bar's pill (option A), which
  moves the pill 14 px off centre at rest and shifts it when they
  appear; options B (left of the pill) and C (the note's corner) are
  shot in m3-chrome.md. Fine?
- Commands lists actions only: Save, Save as you type, the panels, Fold
  and Unfold all, Settings, Open/Create/Import, share, live, who wrote
  what, a host's own. The model commands (Ask AI, Continue, Summarize)
  count as insertions and stay in `/`. Right?
- Editing a bare URL's text in the note keeps it bare (the target
  follows the text); `http`/`https` of one host fold to one preview.
  Fine?
- The demo sends no COOP/COEP now; eznote, codeblock, icanhaz and
  ezco-web still do, and under WebKit (eznote on macOS) players would be
  blocked the same way. Should they drop it too?
- The `?ws` relay cannot prove an identity (`remote` is a claim; a held
  identity is refused rather than taken over; dev only, loopback only).
  Keep it as the demo's two-browser mode, with `?iroh` for the real one?
- A live save writes over the file's latest version only when that
  version is a live render (this replica's, or a key heard on the note's
  live connections within the liveness window); anything else (a third
  contributor's save outside live mode, a tool's write) is kept as
  `<name> (conflict <id>).md` with a notice and "Open that version". The
  cost: a writer whose page closes while live gets its last render kept
  as a copy at the next save after the window, words the note already
  holds. Right, or should a render by a key that merely went silent be
  written over?
- The fast suite's default is two workers per engine, about 15.5 min
  for both browsers on this VM; four workers finish in 10.5 min (m8's
  target) but break the editor under load. Keep two until the
  under-load loss is found, or make the gate four and let the load
  failures stand as findings?
- Scenarios marked `open: '<why>'` run and are reported apart without
  failing the gate (none is marked today). Keep the marker for the next
  such bug, or should a scenario failing on a recorded bug fail the run?
- Eleven to thirteen runs are over the 20 s budget without being marked
  `slow` (the 16-toggle settings rounds, the 5b sequence on the
  editor's real timing, the caret-commenter cases, the storage switch
  recipe in Firefox); marking them `slow` would drop them from the
  default gate. Leave them listed by the runner, or split them?
- Several shares at once from one editor: today the newest share
  replaces the first (its peer is dropped, nothing leaks). Is one open
  share per editor the intended shape, or should a host hold a share
  per note it has shared, each with its own live session?

---

# Mission 4, 2026-11-04

The fourth brief (`/work/handoff/brief-4.md`) is the maintainer's list
after mission 3, with new rules about process: real budgets (36 hours
planned, the wrap-up at hour 30), one critique and one acceptance pass
per stream and then one bounded fix round, the scenario as the
reproduction, the fast suite as the gate run once per landing,
independent landings, no polling between subagents, a burn-down in
STATUS.md. The lead's setup and decisions are in [m4-lead.md](m4-lead.md);
each stream has an `m4-<stream>.md` note (design documents are stream
notes too), the acceptance passes are in [m4-acceptance.md](m4-acceptance.md),
and screenshots are under `shots/m4-*`.

## What the fourth part of the branch contains

| Commit | What | Why | How to try it | Status |
|---|---|---|---|---|
| d372f990 | the editor under load: reproduced on the stream's own pages by a held relay (`?relayDelay`), three causes fixed (a join answered after its window opened the note not live; the 6 s key hold let go before the document arrived; holders compared raw so each heartbeat replaced the live connection), `settled` asks every live side to be ready; and a regression of this mission's key holds fixed on landing (held keys replayed into a reader's note) | A5 | `pnpm scenarios --grep accept-load`; a whole suite at `--workers 4` | landed; gates: typecheck, build, `live`, `join`, `toolbar` (50) |
| e3a2538f | cleanup: one `open` marker dropped, seven kept with causes, the twin markers rewritten, seven SESSION.md entries marked fixed, four stale doc sentences | A8 | m4-cleanup.md | landed |
| 5a0baf71 | comments, the maintainer's follow-up (m27): the thread's foot redesigned (one React, one Reply, the reply composer framed and headed), Resolve in the menu only, no panel head, no sliding panel (narrowing steps instead), panel cards full strength in view | m27 | open a comment's thread; ⌘⇧M | landed; gates: typecheck, build, the comment and layout suites (84) green on the branch |
| 4bcc313c | CI parity: the editor's Firefox vitest job (`continue-on-error`), a scenario workflow gating on failures that fail twice alone, Playwright's browsers under nix-ld from the flake, the runner's `--rerun` and stray-rejection accounting; untested in GitHub Actions | A7 | `src/scripts/check-editor-scenarios.sh`; m4-ci.md lists each command with its time | landed; gates: shellcheck, `nix flake check`, the dev shell's tools unchanged, `accept-idb` through the changed runner (10/10) |
| c7b165ac | `/doodle`: one SVG per drawing, a path per stroke, merged through the live note, two peers at once, a commenter refused; every `.svg` preview now an image (a peer's SVG markup ran on the host's page before) | B8 | `/doodle` in a note; two browsers on a share | landed; gates: typecheck, the builds, codeblock (99), vault (128), doodle/self-fence/codeblock/visible/slash (54) green on the branch |
| 431af0dd | `?peer=N` (several peers in one window, flex-wrapped), Automerge's wasm loaded once for every live editor (it was loaded twice and killed sessions), the snapshot restore's progress shown in the title bar and codeblock's toolbar, keys typed during the first load kept | B7 | `?peer=3`; a fresh browser's first open | landed; gates: typecheck, the builds, codeblock (98), storage (242), `visible` and `demo/` (13) green on the branch |
| edb4e010 | eznote: the 1 GB traced to the TypeScript language server per fence (codeblock's `languageServer: 'focus'`, 990 to 543 MiB), a signed-release workflow (Linux proved; macOS and Windows untested here; the secrets listed), a real CSP, the `eznote [PATH]` command line with its cases and tests, and the CLI proposal (m4-eznote-cli.md) | D | `src/apps/eznote/scripts/test-cli.sh` on the Linux build; the note's Mac plan | landed; gates: fmt, clippy -D warnings, `cargo test -p eznote` (25), the eznote build and tsc, codeblock's suites, shellcheck green on the branch; actionlint by the stream |
| 28805142 | a fence naming its own note is a read-only window on the note's Markdown (support over refusal: written empty when made here, as read otherwise, keys dropped, one level of nesting, the name following Save as and Rename); empty fences in quotes and list items no longer written with a prefix line | B6 | type ``` and the note's own name in the field | landed; gates: typecheck, the editor's and codeblock's builds, the fence suites green on the branch; the matrix after the landing |
| a05a7aba | peers' selected ranges drawn in prose, in and through fences (`live.drawnSelections`, on files-collab's surface), presence hues spread apart, Shift+Up/Down carried over a fence; Footnote in the selection menu (no Citation: not parsed), the reference on the word before | B3 | select text on the peer; the selection menu's Footnote | landed; gates: typecheck, the editor's build, `presence`, `selection-menu`, `footnote`, `code-tabs` (50) green on the branch; the matrix after the landing |
| 94713a92 | Part A items 1-4: mission 3's round 6 merged (the twin case open with its record), several shares per editor (an open share per note, an away slot per share, the demo's kept list; the critique's leak closed: a joined share covers only its own store), a commenter's blind keys said in the field and an editor's typed once, the harness's own preview target and a receiving-side wait for a peer's half-typed URL | A1-A4 | share sharing.md to A, test.md to B; `pnpm scenarios --grep accept-finish --browser both` | landed; gates: typecheck, the editor's build, `live/shares`, `boundary`, `join`, `share-open` (40) green on the branch; the matrix and the boundary group after the landing (below) |
| a0a718aa | B5's eight items: typing replacements as settings (off by default, the platform's refused, the undo sticks), no emoji icons, a nested list's kind from the block menu, a reader's style sheet from the vault (`editor.css`, fetches refused), the player bar gone, the popover's icons, the toolbar's questions in the dropdown, the outline and every panel patched in place with a general chrome-mutation check | B5 | the settings file; Ctrl+/ in a nested list; `pnpm scenarios --grep accept-text-and-chrome --browser both` | landed; gates: typecheck, the editor's and codeblock's builds, codeblock's suite (93) green on the branch; the matrix and the whole suite after the landing |
| b5ac3bf8 | collaboration inside code fences: the analysis of why every live feature stopped at the fence (a node view with no `contentDOM` ignores inner decorations; a widget cannot run a node view), codeblock owning the drawing API (`collab.ts`: peer carets and selections, code suggestions with ✓/×) and the editor feeding it; suggested files as a real tabbed code window, the suggester's caret at the right column, removed fences struck with controls, the owner's live new file created as when not live (a peer can never pull a private file), suggested edits inside fences, the cursor API on the test surface; 1.3 (names lost on accept) not reproduced, open | B1 | a commenter types a fence with a file name; `pnpm scenarios --grep accept-files-collab --browser both` | landed; gates: typecheck, the editor's, codeblock's builds, codeblock's suite (92) green on the branch; the matrix and the whole suite after the landing (below) |
| 29626422 | comments cross a share both ways (through the note's version log; a joiner's index over the share's store; the vault's folder entry holds its own documents only, closing a leak the critique found) and the redesign after study 01 (a tag at the range's end, amber, the card under the last line, Esc and ⌥↑/⌥↓, unread in blue, the panel narrowing the note); open with cause: attachments added after sharing and reactions never cross (the share's signed paths are fixed) | B2 | select text, the comment key; `pnpm scenarios --grep accept-comments --browser both` | landed; gates: typecheck, the editor's and the vault's builds, the vault's tests (113) green on the branch; the matrix and the whole suite after the landing (below) |
| ed706e45 | editor tabs and splits as injected interfaces (`tabs`, `splits`, `createWorkspace`; the pane's strip is codeblock's own tab code; keys as `keys.*` settings with web and native defaults; splits with a drag handle, RTL-mirrored; the demo under `?tabs`, eznote on the defaults) | B4 | demo `?tabs`, or the header link; `pnpm scenarios --grep accept-tabs-splits --browser both` | landed; gates: typecheck, the editor's, codeblock's and eznote's builds green on the branch; the whole fast suite run once after the landing (gate-suite, numbers below) |
| b2397380..b76e6351 | the Rust dependency trees reduced for free: 15 unused dependencies dropped, icanhaz-host and ezfilter on the workspace's versions (notify 8, portable-pty 0.9, wit-parser 0.254, which 8), sqlx without a TLS stack, OTLP's gRPC exporter only, witmproxy and eznote on one crypto library (ring; AWS-LC and ittapi out of their per-package builds), wasmtime declared once without cache and profiling, `src/scripts/rust-dep-weight.py`, the note m4-deps.md with the plan for what is not free | C2 | `cargo tree --workspace --duplicates`; the lockfile 1235 to 1205 packages | landed; gates on the branch: check, clippy -D warnings, fmt, the tests of eznote, ezdb, wrpc-transport-iroh and iroh-web (gate-deps, 18:21Z; the three plugin crates need a placeholder `key.public`, gitignored, as SESSION.md records) |
| aad0fb0d, f389a6db, 84ab5fa1 | AGPL-3.0-only as the licence of record on every package and crate of ours (LICENSE copies, `license` fields, `deny.toml`, `src/scripts/license.sh` with `--check` and per-manifest exceptions, attribution for the two adapted upstream files, font notices), the note m4-licensing.md (exceptions, dependency compatibility: `aws-lc-sys`'s OpenSSL part and an unlicensed font flagged; what the AGPL means for the published packages, as facts; the GPLv3 switch as a one-line decision) | C1; the operator's q1 answer kept AGPL | `src/scripts/license.sh --check` (715 headers reported missing until the header commit lands at the wrap-up) | landed |
| 9afbb2e8 | m4-malleable.md: the design for molding the editor from within (declarative YAML mods first, scripts in a frame+worker sandbox behind consent, WASM through icanhaz; activation never syncs) | B9 asked for a design, no code | read the note | landed |
| a36e7f45 | the fourth part's skeleton, the lead's note, the stream briefs under `/work/wt/briefs/m4-*` (outside the repository) | the record starts with the plan | read m4-lead.md | landed |

## The streams

| Stream | Brief items | Budget | Builder | State |
|---|---|---|---|---|
| finish | A1-A4 (round 6, several shares, the commenter's blind keys, ogp) | 8 h | Opus | landed (94713a92) after one critique (a leak: a joiner's own note going live on a share left open), the single acceptance pass (an editor's blind keys lost; a joiner's second link) and two bounded fix rounds; 7.9 h wall |
| files-collab | B1 | 10 h | Opus | landed (b5ac3bf8) after one critique (the analysis and the boundary accepted; two flashes), the single acceptance pass (the caret in pending code, a suggested line drawn inline, a group's kept tab struck) and two bounded fix rounds; 4.5 h wall |
| comments | B2 | 8 h | Opus | landed (29626422) after one critique (two blockers: a leak through the comment folder's prefix, Escape after posting), the single acceptance pass and two bounded fix rounds; 4.3 h wall |
| tabs-splits | B4 | 10 h | Opus | landed (ed706e45) after one critique (a blocker), the single acceptance pass (three item failures) and two bounded fix rounds; 4.3 h wall |
| malleable | B9 (design only) | 3 h | Opus | landed (9afbb2e8) after one critique and one revision, 0.5 h wall |
| licensing | C1 | 2 h | Opus | landed (aad0fb0d, f389a6db, 84ab5fa1) after one critique and one fix round; the SPDX header commit (`wip/licensing` bd72f92e, 715 files) lands at the wrap-up by re-running `src/scripts/license.sh`; 1.5 h + 0.5 h |
| text-and-chrome | B5 | 8 h | Opus | landed (a0a718aa) after one critique (a blocker in the CSS loader; typography off by default), the single acceptance pass (all eight items pass; three neighbours) and two bounded fix rounds; 2.9 h wall |
| presence-selection | B3 | 4 h | Opus | landed (a05a7aba) after one critique (accepted; a caret vanishing for a frame), the single acceptance pass (Chromium's Shift+arrows at a fence, hues, the footnote's reference) and two bounded fix rounds; 2.3 h wall |
| eznote | D | 8 h | Opus | landed (edb4e010) after one critique (verified; four contained fixes), the single acceptance pass (the CLI's open-note event reaching every window) and two bounded fix rounds; 4.8 h wall |
| self-reference | B6 | 3 h | Opus | landed (28805142) after one critique (a stale window after Save as or Rename), the single acceptance pass (two departures from the rule) and two bounded fix rounds; 1.3 h wall |
| peer-and-loading | B7 | 4 h | Opus | landed (431af0dd) after one critique (typing during the restore lost), the single acceptance pass (a bad snapshot URL) and two bounded fix rounds; 1.9 h wall |
| doodle | B8 | 5 h | Opus | landed (c7b165ac) after one critique (a security hole across a share, pre-existing: SVG previews ran a peer's markup; closed for every .svg), the single acceptance pass and two bounded fix rounds; 1.8 h wall |
| deps | C2 | 3 h | Opus | landed (b2397380..b76e6351, 11 commits) after one critique (code accepted; note and plan corrected, ring installed once in eznote) and a 20-minute fix round; 1.1 h + 0.3 h |
| load | A5 (the editor under load) | 3 h | Opus | landed (d372f990) after one critique (causes confirmed; a late answer taking the field, iroh's key format) and one fix round; its acceptance pass is the original reproduction, a whole suite at four workers per engine (below); 1.6 h |
| comments-2 | the maintainer's follow-up (m27): the thread's foot, Resolve, the panel head, the sliding panel, in-view cards | 4 h | Opus | landed (5a0baf71) after one critique, the single acceptance pass and two bounded fix rounds; 2.0 h wall |
| ci | A7 (CI parity) | 2 h | Opus | landed (4bcc313c) after one critique (the rerun policy, stray rejections, two jobs unmarked) and one fix round; the proof runs from a clean checkout stand in for an acceptance pass (no demo behaviour to try); untested in GitHub Actions; 1.5 h |
| cleanup | A8 | 1 h | Opus | landed (e3a2538f) |
| lead | A6 (origin/main merged, 68307277, as the operator chose) | | Fable, then Opus from 22:30Z (m28) | |

## Gates on the branch

Each landing runs typecheck, the builds of what it touched and the
stream's own matrix on the branch; the whole fast suite runs once per
landing under a systemd unit on a gate server (port 5190), two workers
per engine, while the other streams keep the machine loaded, and its
failures are rerun alone.

| After | Whole fast suite | Rerun alone | Notes |
|---|---|---|---|
| tabs-splits (ed706e45, run on 4838f29a, 18:52Z) | 631/638 passed, 6 open as recorded (the four `final-two-shares-*`, `open-ts-rtl-strip` twice), 38 min wall under four streams | 5 of the 7 pass alone first time (`accept-c-suggest-task-d1`, `accept-enter-in-suggestion-end`, `accept-replace-1400`, `acc3-away30-comment`, the live-edit link preview); `accept-c-suggest-link-preview-ogp` fails every run (the ogp.me fetch through this VM's proxy; the finish stream replaces the target); `acc3-caret-commenter-p2-item1` Firefox 5/6 alone (mission 3's known intermittent) | the comments matrix on the branch after its landing: 45/46 plus 8 open runs; the one, `accept-cm-2-reply-markdown-react-keys` Firefox, 5/6 alone ("0 assertions, error"): a new intermittent, recorded in SESSION.md |
| comments (29626422; the run started on c19c98c7 and, since the gate server serves the branch live, finished on the files-collab tip 63b07a90; 19:46Z, after a first attempt died whole on an unhandled rejection from the idb scenario, SESSION.md) | 672/684 passed, 14 open as recorded (the comments and tabs-splits open cases joined the six), 40 min wall under four streams | 9 of the 12 pass alone first time; `acc3-caret-commenter-p2-item1` 2/2 alone this time; `idb-switch-recipe` fails 0/2 alone in both browsers ("my comment shows after the recipe"): not a regression of the editor but of the scenario, which searched the page for the comment's text as the old always-shown margin card drew it; after the redesign a thread's text shows only while open, so the scenario now presses the tag (one bounded look, 20 min; a vitest case that a posted comment opens once and is closed when its note is opened again) | the files-collab matrix on the branch after its landing: 62/62 |
| files-collab (b5ac3bf8; the run started on 4ab82f1e and finished on the text-and-chrome tip; 20:33Z, after the second gate's reruns) | 720/746 passed, 14 open as recorded, 49 min wall under five streams (load average 30-60, memory down to 4 GB free) | 26 failures (20 names) rerun alone after the run: 19 pass alone first time (`embed-removed` and `acc3-caret-commenter-p2-item2` 4/4); `storage-switch-recipe` 0/2 alone: the scenario still waited for the field's placeholder after B5 moved the toolbar's questions into the list (fixed in the scenario, 2/2) | the text-and-chrome matrix on the branch after its landing: 45/46, the one (`accept-tc-popover-player-icon` Firefox) 3/3 alone; the finish matrix after its landing: 62/62 with the four two-share cases passing; the boundary group 76/84 under the fourth suite's load (the caret-commenter family, `acc3-second-peer-comment` both browsers, one two-shares run: rerun alone, the next row); the presence-selection matrix after its landing: 36/36 |
| text-and-chrome (a0a718aa; the run started on 1317b025 and finished after the finish and presence-selection landings; 21:20Z) | 762/792 passed, 11 of 14 open as recorded (three open cases passing now), 46 min wall | 30 failures (24 names) rerun alone on the tip after the run: the `final4-blind-keys-*`, `final4-title-bar-keys-before-first-frame` and `storage-switch-recipe` cases had been rewritten by the finish landing and the recipe fix while the run held the old files; the rest the known load intermittents (the next row) | the self-reference matrix after its landing: 36/36 |
| every landing (85ec4182), at four workers per engine (load's acceptance, the original reproduction; 01:22Z) | 1058/1076 passed, 4 of 16 open passing, 27 min wall | 21 of 24 pass alone; `acc3-caret-commenter-p2-item1` (known), `commands-actions` (the scenario's insertions predated `/doodle`: fixed, d69c9dc2) | mission 3 broke 16 scenarios at four workers; none loses a peer's words now |

## Critiques and what changed because of them

Every stream had one critique by a second Opus subagent before its one
acceptance pass (from operator message m24 on; tabs-splits' early pass
was voided by its critique's blocker and run again after the fix). What
each critique changed:

- **malleable**: the share model was wrong (a share's paths are a fixed
  list, not a folder), the sandbox's "no network" overstated, the CSP
  missing `worker-src blob:`; all taken, pinning reversed for
  declarative mods.
- **licensing**: an adapted upstream crate relabelled without
  attribution; the header commit split from hand edits; per-package
  exceptions in the script; `deny.toml`'s clarifies.
- **deps**: code accepted; a false claim about `oci-client` corrected, a
  Cargo-only route out of AWS-LC added to the plan, ring installed once
  in eznote.
- **tabs-splits**: a blocker (Ctrl+Enter in any single editor's fence
  renamed it), the workspace eating CodeMirror's fold keys, web keys the
  desktop takes, interfaces leaking the defaults' internals.
- **comments**: a leak across a share (the comment folder's prefix
  matched a sibling note's comments; fixed in the vault), Escape after
  posting, orphaned comments unreachable.
- **files-collab**: the analysis and the boundary accepted; two flashes
  on the owner's side (a window rebuilt per keystroke).
- **text-and-chrome**: an escaped `url(` through the reader's style
  sheet (a fetch from the user's page); typography made off by default.
- **finish**: a leak: a joiner's own note could go live on a share it
  had left open and send its private words to the host; the blind-key
  watch.
- **presence-selection**: a caret vanishing for a frame on a replaced
  connection.
- **eznote**: memory numbers verified (359 vs 732 MiB PSS); a duplicate
  tab, a symlink out of the vault, zod's eval probe, the release id.
- **self-reference**: a stale self-window after Save as or Rename.
- **peer-and-loading**: typing during the restore lost.
- **doodle**: a security hole across a share, older than the stream:
  codeblock's SVG preview ran a peer's markup on the host's page; every
  `.svg` preview is an image now.
- **comments-2**: focus lost unfolding replies; a resize losing the
  reading place.
- **ci**: the rerun policy, stray rejections hidden, two jobs unmarked.
- **load**: causes confirmed; a late join answer taking the field, the
  iroh key format.

## Acceptance

The record is [m4-acceptance.md](m4-acceptance.md): a section per pass,
each by a fresh Opus subagent who had not read the stream's code, the
maintainer's items verbatim, at most three neighbours each, real input in
both browsers, then one bounded fix round per stream (two where the pass
found the item itself failing).

| Stream | Pass | What it found (fixed in the round unless said) |
|---|---|---|
| tabs-splits | items pass after the critique's fixes | an empty tab showing the last note's comments; a resting pointer picking a dropdown row (codeblock, older); focus after opening a code file |
| comments | item 1 passes; item 2 close to study 01 | Escape not page-wide; a peer's reply closing its card; a tag replaced mid-press; open: attachments added after sharing, reactions across a share |
| files-collab | 1, 3, 4 pass | the owner's caret in pending fence code (the report's "several characters left"); a suggested line drawn inline; a kept tab struck |
| text-and-chrome | all eight pass | a list in a quote; a level's children retyped; `-->` with the setting on |
| finish | 1, 2, 4 pass | an editor's keys right after Enter on a link lost; a joiner's second link; a keyed selection during the join |
| presence-selection | 2 passes | Chromium's Shift+arrows stopping at a fence; hues; the footnote reference |
| eznote | 1, 2 pass for what is provable here | the CLI's note opening in every window; the TypeScript worker never stopping (open) |
| self-reference | passes as asked | two departures from the rule (a prefix line in quotes, a stale body shown) |
| peer-and-loading | both pass | a bad snapshot URL in codeblock |
| doodle | all three parts pass | a click below a last doodle focusing its field (Chromium) |
| comments-2 | 2, 3 pass | the reply composer below the frame; the panel not coming back; a keyboard scroll |
| load | the original reproduction at four workers per engine | passes (above) |
| ci | the proved runs from a clean checkout | no demo behaviour to try; untested in Actions |

The mission's final pass on e1fdb478 (814ff6d4) is the last section
of m4-acceptance.md: a fresh Opus subagent, the maintainer's items of
every stream with demo behaviour, both browsers, 94/100 runs. Every
item passes except A1's twin press (two tasks merged into one, no words
lost; the open case recorded since mission 3). Its neighbours: a
commenter's last letter drawn apart from its suggestion on the host (2
of 17 runs; given one bounded look because it could be a commenter's
letter applied to the owner's note: see the next paragraph), the
"Creating <name>…" row left over a new note, a tag's click once
opening no card in Firefox, and most menu icons still Unicode text
glyphs (no emoji) with the slash menu's `</>` wrapping in Firefox.

The bounded look at the commenter's letter (one hour, the mission's rule
for a possible hole): never a hole. In 15 runs per browser the host's
Markdown and file stayed the owner's and the change stayed a held
suggestion; the split is how a suggestion is drawn from a text diff
when the new word ends in the old word's last letter (an `open` case
reproduces it; SESSION.md has the likely fix). Nothing found by the
final pass is data loss, a leak across a share or a security hole, so
by the brief's rule its findings are recorded, not fixed.

## Where the mission ends

Every item of the brief has landed with its acceptance record or a
written finding: Part A's eight (the merge of origin/main as the
operator chose), B1-B9, C1-C2, D, and the maintainer's follow-up
(comments-2), seventeen streams in about ten hours of the 36 planned,
each with one critique, one acceptance pass and at most two bounded
fix rounds. The last whole suite, at four workers per engine on every
landing, passed 1058/1076 with the rest passing alone or known; the
final pass passes every item but the twin press. What is open is
listed above, each with its cause and, where it shows in the demo, a
committed `open` scenario.

## Unfinished or known broken

- **Open with cause, a committed `open` scenario each:** an attachment
  added after a note is shared never reaches the peer, and reactions
  (so a resolution) never cross a share, both because a share's signed
  `paths` are fixed when it is made and reactions live under a hidden
  path (comments); a commenter's empty fence is suggested as an empty
  block whose ✓ adds nothing (older; self-reference); the tab strip's
  CSS is physical, so an RTL strip misplaces the field (tabs-splits);
  the twin-task first click, reproduced in Firefox again (mission 3's
  round 6, finish).
- **Not reproduced:** files-collab's item 1.3 (two accepted files named
  `text`), at two typing speeds in both browsers.
- **Partial:** eznote's TypeScript worker never stops once started (a
  SharedWorker); a note covered by two shares is live with one; a
  second share's peer not going live under load was fixed for two
  causes the load stream found but not proved as that scenario; menus
  opening late under load were not looked at.
- **Untested here:** the GitHub workflows (CI parity, the eznote
  release: macOS and Windows signing, the AppImage), the macOS memory
  plan, Tauri's ⌘W on macOS.
- **Intermittents (pass alone):** the caret-commenter family,
  `final2-join-and-rejoin-real-timing` under real timing, a Firefox
  comments case; SESSION.md lists them.
- **Not done:** tabs keep no caret, scroll or undo per tab; no key moves
  focus between panes; the broader social panel (decided, costed);
  a doodle drawn on two replicas while not live gives a conflict copy.

## What I would do next

1. Extend a share after it is made (re-sign its paths, or a live rule
   over what the note embeds), which closes attachments and reactions.
2. Malleable's first slice (declarative mods with an allowlist and
   stable command ids), per m4-malleable.md.
3. Deps' plan item 1: AWS-LC out of the workspace by a Cargo-only route.
4. Per-tab editor state (caret, scroll, undo) and a pane-focus key.
5. Run the new CI workflows once in Actions and settle what they find.

## Questions for the maintainer

- (closed) The repository is AGPL-3.0-only while the brief's C1 said
  GPLv3: asked as q1, answered by the operator (keep AGPL) and closed by
  the maintainer (m25: AGPL-3.0-only is intended, the wording was a
  slip). Nothing pending.
- (closed) The rebase onto `origin/main` would rewrite every hash the
  review document cites: asked as q2, answered: one merge commit
  (68307277), hashes kept.
- Shares: should a share grow after it is made (attachments added
  later, reactions and resolutions crossing), and how: re-signed paths
  or a live rule?
- Typing replacements (em dash, ellipsis) are off by default because
  the browsers never did them and the rule fires on `-->` and
  `--verbose`; turn them on?
- Doodles are written as a fenced SVG so concurrent strokes merge
  through the live note; another viewer shows SVG source there (the file
  itself renders). Acceptable, or an image embed later?
- A commenter who draws is refused with a word rather than suggesting a
  drawing. Right?
- A self-fence follows the note through Save as and Rename. Right?
- eznote: the `com.eznote.app` identifier before the first signed
  release; a `--read-only` capability of its own; the in-app updater
  (it checks a URL on every start).
- Libraries under AGPL or LGPL/MPL so apps can embed them (m4-licensing.md);
  `aws-lc-sys`'s OpenSSL part and `Amanojaku.otf`'s missing licence.
- The scenario CI job counts a failure only if it fails twice alone;
  keep, or stricter?
- Commits from 22:30Z on carry `Co-Authored-By: Claude Opus 5.5`: the
  operator moved the lead to that model (m28), and the trailer names the
  model that wrote them.

# Mission 5, 2026-11-06

The fifth brief (`/work/handoff/brief-5.md`) is the maintainer's list
after trying the branch at a4b90929, plus three answers to mission 4's
open questions:

1. A share's coverage is evaluated when a peer asks, not frozen when
   the share is made.
2. Mission 4's leftovers are simply fixed.
3. The typing replacements are on by default, quotes included.

The process is mission 4's: one critique, then one acceptance pass on
the critiqued code, one bounded fix round after each, land. The plan is
20 hours. The lead's setup and decisions are in [m5-lead.md](m5-lead.md),
each stream has an `m5-<stream>.md` note, the acceptance passes are in
[m5-acceptance.md](m5-acceptance.md), and screenshots are under
`shots/m5-*`.

## What the fifth part of the branch contains

| Commit | What | Why | How to try it | Status |
|---|---|---|---|---|
| 0e8e0850 | the Firefox "no Reopen after Resolve" seen in the last suite: not the vault, but the scenario clicking a card's menu button while the note still slid to the card (about 600 ms in Firefox). The comment margin's smooth scrolls now report themselves (`state().comments.scrolling`), and the two cases wait for the card to stand | the last whole suite | `--grep resol --browser both` | landed; 20/20 both browsers, three runs; vault 144/144 |
| 854ccb87, 35d0ab2b | nine scenarios left stale by later landings (the save dot removed, per-tab toolbars, the hidden front matter's Tab stop and handle) drive the current UI again, with the same assertions; `typeAt` and `openPalette` in lib.mjs wait for a box to settle; the broken-settings message names the palette's Repair; the RFC's v11 (coverage when asked) | the whole suite on the tip | `pnpm scenarios --grep 'accept-chrome-2|accept-tabs-2|final-m4-b4'` | landed; 52/52, 46/46, 4/4 both browsers; the last whole suite below |
| e212c2d7, 4eeef885, 4c221740 | the final pass's two data losses on the default path, fixed. A doodle: storage's note merge wrote a list fence's body at column 0, so the read-back rebuilt the sheet between pointerdown and pointerup and the host's stroke was never recorded (the indentation is now kept, and a read-back waits for the pen to lift). Two shares, bridge off: the left-out holder's keys were held for a live note nobody sent; the owner now answers "not live: the sharer is live on this note by another link", only an admin's answer is taken, and a hold with no answer ends not live with every held key typed. `doodle-2-off-line-made-live` is no longer open | the final pass (data loss) | `--grep final-m5-doodle`, `--grep final-m5-share-coverage` | landed; gates: typecheck, storage (172), the cases 2/2 and their groups both browsers |
| 50666aea | the mission's final pass: its record and `accept-final-m5` cases | the brief | `pnpm scenarios --grep final-m5 --browser both` | landed |
| 69af72b4..416f970f | share-coverage: a share's coverage evaluated by the side that serves, when a peer asks: the signed paths plus admin-signed coverage records, grown only by the owner's explicit acts in the editor (typed or pasted from outside, or a ✓), never by undo, restore, rename or another's text; taint per link text, persisted; holders serve holders only what records cover; reactions and resolutions in the comment's folder, bound to their writer's key, so they cross; Reopen as the reopener's own mark; a note in two shares bridged by its owner, behind `live.bridge`, OFF by default (concurrent typing across the bridge can misplace words) | the maintainer's answer 1; answer 2's two shares | share a note, then add an image or embed; react and resolve on both sides; `pnpm scenarios --grep accept-share-coverage --browser both` | landed; gates: typecheck, storage, vault (131 node) and codeblock builds; on the rebased branch the matrix 50/50 and `--grep boundary` 104/104 both browsers; two cases open (a newcomer while the owner is offline: by design; three typing at once across the bridge) |
| bd8f255f..96c2ade5 | doodle-2: a colour picker as the last swatch (recent colours kept), a brush panel (round, square that keeps its angle like Paint's, nib, the file's tips, your own drawn tip; size; opacity), pen pressure, tips as `<defs>` data so a custom tip travels with the drawing; doodle forks merged by the union of strokes in storage's version log (no conflict copy; CommonMark-strict fence parsing; allow-listed output); every doodle write the cleaned SVG | the maintainer's doodle-2 item; answer 2's conflict copy | `/doodle`; two browsers apart then together; `pnpm scenarios --grep accept-doodle --browser both` | landed; gates: typecheck, storage (170) and codeblock builds; on the branch `--grep accept-doodle` 50/50 both browsers; one open case (a doodle made while live, waiting for share-coverage) |
| 5c2122ac..0e9b85a6 | tabs-2: one tab strip module in codeblock (`panels/tab-strip.ts`) used by code windows and pane tabs, in logical properties (the RTL strip mirrors); an editor kept per workspace tab (caret, scroll, undo and the dirty state survive a switch with no reload, no flash of the previous title, nothing in the pane replaced); a hidden tab's menus closed; new tabs at the end; the dirty dot on code tabs; a code window following autosave; `keys.nextPane`/`previousPane` (Ctrl/⌘+Alt+O); the save dot removed; the demo's `?tabs` title bar with the traffic lights left of the tabs | the maintainer's tabs-2 list; answer 2 | demo `?tabs`; `pnpm scenarios --grep accept-tabs-2 --browser both` | landed; gates: typecheck, codeblock's build and suite (109), the editor's library build, eznote's tsc; on the rebased branch the matrix 46/46 and accept-tabs-splits 60/60 both browsers; one acceptance case open (a kept tab's code window rebuilt with screenshots on) |
| e3034845..76313a12 | suggest: a suggester's own changes stay in her note, marked from the first key and the same after a file switch or reload (the duplicated second suggestion and the deleted note text gone), withdrawn one, several or all (a `withdraw:` live change bound to its author); a file embedded live with ``` or ~~~ read in; one control per run at its end, outlining what it commits; suggested additions in a green of their own; a peer's caret tag over code windows (windows isolated); the twin-task first click traced to Automerge's marker replacement and fixed | the maintainer's suggest list; answer 2's twin | a whole-vault share with comment rights, `?peer` or two browsers; `pnpm scenarios --grep accept-suggest --browser both` | landed; gates: typecheck, codeblock's build; on the rebased branch the matrix 41/44 (3 whole-vault joins over 90 s in Firefox under load, passing on rerun), `--grep twin` 24/24 both browsers |
| a8a021f8..bc22555f | chrome-2: the stray `s` traced (a half-typed line autosaved, then a chrome choice merged around it) and the writer gated on a parse, a broken settings file said in the dropdown and over its window with Repair, "Open the settings file" second, the delete question keeping the file's name (codeblock), the "Creating …" line taken down once the file is made, the note's column start-biased in place across files with a layout-shift check over a table of transitions, a list's code block flush, front matter hidden at rest, the code host full width, typing replacements on with quotes (out of code and syntax), `"` wrapping a selection, and one mechanism by which an undone automatic change is not reapplied on the same next key | the maintainer's chrome-2 list; answer 3 | the settings dropdown; `?tabs` at 1400; type `--`, `"`, then ⌘Z and the same key | landed; gates: typecheck, config and codeblock builds; on the rebased branch the matrix 52/52 and `--grep final-m4-b3` 6/6 both browsers; settings, palette, typography, automatic vitest |
| 0bfb8fb5..ef0bd09a, de960083 | history: a panel beside the note (⌥⌘Y) listing entries (one author's stretch of saved versions or live changes), an entry shown as suggestions are drawn, Restore as a new entry (the log only grows), Undo of one change word by word with a structural guard and a word naming what was left and who changed it; the history is the note's alone (named fences' files never change); on a share it starts at the share and a reader or commenter cannot rewind; jsdiff 8 added | the maintainer's history item | ⌥⌘Y in the demo; `pnpm scenarios --grep accept-history --browser both` | landed; gates: typecheck; on the rebased branch the matrix 45/46 both browsers (`history-accept-a-plain-bursts` in Firefox was the history's own re-scroll moving the page under a press; fixed in de960083, 46/46 both browsers); history and visible vitest both engines |
| 79d5104c, f25457e9, efca5222 | comments-3: one hover and one box per comment range across marks (the ends as their own decorations, so no clipped glyph), the spotlight greying code windows and other threads, Edit/Resolve/Delete grouped, no "Open as file", no "Reply to @…", the reply field that keeps its shape, short relative times, React back in the reactions row, the quoted range in a panel card's first bubble, replies behind a count | the maintainer's comments-3 list, study 01 | select text, the comment key; ⌘⇧M for the panel; `pnpm scenarios --grep accept-comments-3 --browser both` | landed; gates: typecheck; on the rebased branch the matrix and `--grep accept-comments` 160/160 both browsers (8 open as recorded); comment-margin, comments, visible in both engines |
| f6f7e35d, d7b6902c, 05443fa6, c91c2e7b | eznote-2: the TypeScript server stops after its last fence goes (a view count, a stop delay, a per-page Worker in place of the SharedWorker, the filesystem served from the page and closed at the stop); a fence typed in a new empty list item joins the item before it; six icon candidates on a contact sheet (`shots/m5-icon/index.html`), the app's icon unchanged | answer 2; the icon item | a ```ts fence, then delete it: `state().languageServers`; open the contact sheet | landed; gates: typecheck, codeblock's build, its browser suite (42), the matrix 12/12 both browsers; the whole suite after the landing (below) |

## The streams

| Stream | Brief items | Budget | Builder | State |
|---|---|---|---|---|
| suggest | suggestions, live files, presence; the twin click | 8 h | Opus | landed (76313a12) after one critique (a blocker: a commenter's forged withdrawal wiped the owner's note; a duplicate on withdraw-while-accepted; the tag under many windows), the acceptance pass (2, 4, 5 pass; item 1 failed for a hand deletion after a return; chained runs' controls) and two fix rounds; 5.5 h |
| comments-3 | the comment marks, cards and panel after study 01 | 8 h | Opus | landed (efca5222) after one critique (three: overlap seams bringing the clipped glyph back, Show more dropping focus, a resolved range lit on hover), the acceptance pass (10 of 12 as asked; two neighbours: the panel's Reply button below the window, an inner comment's hover invisible) and two fix rounds; 2.0 h |
| tabs-2 | one tab strip shared with codeblock, per-tab state, the pane key, RTL | 8 h | Opus | landed (0e9b85a6) after one critique (a hidden tab's menu editing the hidden note; an overflowing strip jumping), the acceptance pass (two items failed: the first tab widening 7 px, a kept code window rebuilt; three neighbours) and two fix rounds; 4.0 h |
| chrome-2 | the settings file, layout and layout-shift check, front matter, typing replacements, undo-sticks | 8 h | Opus | landed (bc22555f) after one critique (four item-level breaks: a merge still writing an unparseable file, the column moving at 1100-1330 wide, replacements inside wikilinks, math and URLs, the wrap's quote inside code), the acceptance pass (all nine items pass; the "Creating …" line left open fixed, and the broken-file wording) and two fix rounds; 3.0 h |
| eznote-2 | the TypeScript worker stops; icon candidates | 4 h | Opus | landed (c91c2e7b) after one critique (a port leaked per stop in the demo; a wrong 16 px line on the sheet), the acceptance pass (both items pass; two neighbours fixed: an empty bullet above a fence typed in a list, Firefox's selection over a restored fence's chrome) and two fix rounds; 1.8 h |
| share-coverage | coverage evaluated when asked; two shares of one note | 6 h | Opus | landed (416f970f) after one critique (two blockers widening a share: the owner's undo, and rename or restore, counted as naming a contributor's file; forged reactions; records unbound to their share), the acceptance pass (a leak through the owner's copy and paste, fixed; Reopen; the bridge misplacing concurrent typing, so off by default) and three bounded rounds; 3.4 h |
| history | the document history panel | 8 h | Opus | landed (ef0bd09a) after one critique (two data blockers: a restore emptied a named fence's file; a partial undo left a fence unclosed; a slow open on long sessions), the acceptance pass ((a), (c) pass; (d) refused a whole change for one touched word; (b) not scrolled to the change) and two fix rounds; 3.5 h |
| doodle-2 | brush colour, custom tips, pressure; the conflict copy | 4 h (3 after m37) | Opus | landed (96c2ade5) after one critique (prose merged as strokes after a longer closing fence; a stroke lost while following the file; the picker's focus), the acceptance pass (all three items pass; a foreign file's script kept on save fixed) and two fix rounds; 1.6 h |

## Gates on the branch

Each landing ran typecheck, the builds of what it touched and the
stream's matrix on the rebased branch. The whole fast suite ran on a
gate server (5190, a detached worktree of its own) at two workers per
engine, holding one browser slot, while the streams kept the machine
loaded. Its failures were then rerun alone, one worker.

| After | Whole fast suite | Rerun alone | Notes |
|---|---|---|---|
| eznote-2 (c91c2e7b, 20:22Z) | 1164/1188, 3/18 open passing, 83 min wall | on a1b62318 (comments-3 landed too): 15 of 24 pass | the 6 `accept-pl-codeblock-*` and `final-m4-b7-2` runs need codeblock's own demo server, which the gate does not start (not run); `final-m4-b3-2-footnote` both browsers (the "Creating …" line, fixed by chrome-2); `acc2-a-5b-comment` Chromium |
| comments-3, history, chrome-2 (7ea3b884, 23:16Z) | 1328/1348, 4/18 open passing, 67 min wall | on b3ac1591 (suggest and tabs-2 landed too): 13 of 20 pass | the same 6 not run; `finish-critic-blind-keys-tab-to-field` Firefox: the Tab path now crosses the hidden front matter's stop (chrome-2) and ends on a button (below) |
| every stream (416f970f, 01:11Z) | 1501/1526, 6/12 open passing, 73 min wall | on 4eeef885 (with the final-pass fixes): 5 of 25 pass; of the 20 left, 6 need codeblock's demo server (not run) and the rest were scenarios stale after tabs-2 (the save dot removed, per-tab toolbars): see the next row | |
| the scenario fixes (854ccb87, 02:57Z): the mission's last whole suite | 1629/1645, 3/10 open passing, 71 min wall | 4 of 16 pass alone; of the 12 left, 6 need codeblock's demo server (not run), 3 are the final pass's known cases (now kept `open`, 53eff67f), and 3 are a Firefox regression: after Resolve, the menu offers no Reopen (`cm2-2-resolve-by-menu`, `accept-c2-2n-resolved-no-reopen-button`; likely share-coverage's resolution change; one bounded look at the wrap-up, next row) | |

## Critiques and what changed because of them

Every stream had one critique by a second Opus subagent, then one
acceptance pass on the critiqued code, with a bounded fix round after
each. What each critique changed:

- **eznote-2**: in the demo, a served filesystem port leaked per stop.
  A wrong 16 px line on the icon sheet was corrected, and the look-alike
  16 px candidates were made distinct.
- **comments-3**: overlapping comments brought the clipped glyph back
  (the range ends are now their own decorations). Show more dropped
  the focus, and a resolved range lit amber on hover.
- **tabs-2**: a hidden tab's slash menu edited the hidden note (a
  hidden tab now closes its floating chrome). An overflowing strip
  jumped on click, and dead CSS was removed.
- **history**: two data blockers. A restore emptied a named fence's
  file (the history is now the note's alone), and a partial undo left
  a fence unclosed (a structural guard). Opening on a long session
  froze the page.
- **chrome-2**: a merge could still write an unparseable settings
  file. The column moved at laptop widths (now start-biased), the
  replacements fired inside wikilinks, math and URLs, and the quote
  wrap put a quote inside code.
- **suggest**: a blocker: a commenter's forged withdrawal wiped the
  owner's note (withdrawals are now bound to their author). Withdrawing
  during an acceptance duplicated text, and the caret tag lost to a
  growing z-index (windows are now isolated).
- **share-coverage**: two blockers, both widening a share: the owner's
  undo, and a rename or restore, counted as the owner naming a
  contributor's file. Coverage now grows only from the owner's
  explicit acts, with taint kept per link text. A commenter could
  forge another identity's reactions (now bound to a key), and records
  were not bound to their share.
- **doodle-2**: a longer closing fence let prose be merged as strokes
  (CommonMark-strict parsing). A stroke could be lost while the window
  followed its file, and the picker had no focus ring.

## Acceptance

The record is [m5-acceptance.md](m5-acceptance.md): a section per pass,
each by a fresh Opus subagent who had not read the stream's code, the
maintainer's items verbatim, at most three neighbours each, both
browsers.

| Stream | Pass | What it found (fixed in the round unless said) |
|---|---|---|
| eznote-2 | both items pass | an empty bullet above a fence typed in a list; Firefox's selection over a restored fence's chrome |
| comments-3 | 10 of 12 as asked; 1 and 7c with a neighbour failing | the panel's Reply button below the window; an inner comment's hover invisible |
| tabs-2 | 4 as asked, 2 failed, 2 with a neighbour failing | the first tab widening 7 px; a code window writing with autosave off; the strip under the theme toggle; open: a kept tab's code window rebuilt, with screenshots on only |
| history | (a), (c) pass; (b), (d) failed | undo refusing a whole change for one touched word (now word by word with a structural check); a shown entry not scrolled to its change |
| chrome-2 | all nine pass | the "Creating …" line left over a new file; a broken file's wording |
| suggest | 2, 4, 5 pass; 1 failed; 3 with a neighbour failing | a hand deletion after a return committing the wrong change; chained runs' controls now outline everything they commit |
| share-coverage | 1a, 1c, 1d pass; 1b with a neighbour; 2 failed; a leak | the owner's copy and paste of a contributor's embed widened the share (fixed); Reopen (fixed); the bridge losing a holder's words under concurrent typing (below) |
| doodle-2 | all three pass | a foreign file's script kept on save (every write is now the cleaned SVG) |

The mission's final pass on 416f970f (50666aea) is the last section of
m5-acceptance.md: a fresh Opus subagent took every stream's items in
both browsers, mostly rerunning each stream's own acceptance case with
its `open` marker lifted, plus its own cases where the tip had changed.
Every item passes except these:
- tabs-2 item 4 (a note's code window drawn again, also before leaving
  the tab; no label);
- two shares with the bridge off, the default: the holder left out
  typed into nothing, its keys held for a document that never came
  (**data loss**);
- the bridge on, three typing at once: words spliced into another's
  line in Chromium (**data loss**, behind the opt-in setting, already
  open);
- a doodle: the host's first stroke after a peer's arrives was dropped
  (**data loss**);
- chrome-2's broken-file wording, which points to the removed save dot
  (no label).

It also checked what had waited on share-coverage: a doodle made while
live can now be drawn on by the joiner once live stops. Every attempt
to widen a share held, and no leak or security hole was found. By the
brief's rule, the two data losses on the default path were fixed (the
next rows). The opt-in bridge's stays recorded, and the rest are
recorded only.

## Where the mission ends

Every item of the fifth brief has landed with its acceptance record or
a written finding:
- the eight streams (suggest, comments-3, tabs-2, chrome-2,
  share-coverage, history, doodle-2, eznote-2) and the maintainer's
  three answers;
- each stream with one critique, then one acceptance pass on the
  critiqued code, and a bounded fix round after each (share-coverage
  had a third, bounded hour for the bridge, which ended with it off by
  default);
- the final pass once, on the tip, with its two data losses on the
  default path fixed.

That is 25 stream-hours, from 18:12Z to about 03:00Z on a 20-hour
plan whose wrap-up moved to hour 12 (m37). Nothing found is a leak
across a share or a security hole open on the tip.

## Unfinished or known broken

- **The two-shares bridge is off by default** (`live.bridge`). It works
  when people type in turn, but when three type at once across it, a
  holder's just-typed word can vanish or land in another line (the
  same on every side). Two re-issue strategies were tried and neither
  fixed it. With the setting off, a note in two shares is live with one
  and the status says so. `sc-accept-5-…` and a vitest stay open, with
  the next things to try in m5-share-coverage.md.
- **A newcomer cannot join while the owner is offline.** A link names
  only the owner's address, and holders serve the holders they have
  met. This is stated as the design; discovery is not built.
- **A comment file's author is read from its file name**, which any
  commenter of the share can choose. Reactions are now bound to a key;
  comments are not, because binding them changes how every comment is
  named. SESSION.md has it.
- **tabs-2**: a kept tab's code window is rebuilt after a slow round
  trip, but only with screenshots on (`tabs-2-accept-a-tab-is-kept`,
  open, cause not found). Closing a dirty tab with autosave off writes
  it without asking. Hidden tabs are never unloaded (about 7 MB each).
- **After the final-pass fixes**: when the owner's live save of the
  note reaches the left-out holder's store just before that holder
  saves, its words go to a conflict copy beside the note (nothing is
  lost; 1 of 2 runs). Starting or stopping live mode rebuilds a
  doodle's block and would still drop a stroke drawn at that moment. A
  doodle fence in a nested list item (indented more than three
  spaces) gets a conflict copy, not a merge.
- **The hidden front matter's handle**: a press on the blank line's
  handle sends the next keys to the title bar's field (found by the
  scenario fix, SESSION.md). In Firefox a paragraph near the top of
  test.md grows from 30 to 133 px a frame after a scroll to the end
  (cause not looked into).
- **Firefox intermittents seen at the wrap-up**: five comments-3
  cases (`comments-3-6-spotlight`, `-acc-1n-links`, `-acc-4-menus`,
  `-acc-7a-quote`, `-acc-7an-table`) failed alone in one Firefox run
  under load, though they passed in the last whole suite. After
  Resolve, the note jumps back to the top (intended or not:
  SESSION.md).
- **Keyboard order**: in Firefox, Tab from a fresh join now passes the
  hidden front matter's stop and ends on a button before the field
  (`finish-critic-blind-keys-tab-to-field`).
- **suggest**: a suggester's pending changes are one chain, so two
  runs' controls take each other (each control's outline and title say
  so). A tick concurrent with a block-type change is lost.
- **chrome-2**: redo is lost after an automatic undo; paste rules and
  autolink are not routed through the undo mechanism; a settings view
  open in two tabs does not see the other's choice (older).
- **doodle-2**: a note whose text and drawing both changed apart still
  gets a conflict copy of the note (the drawing's file merges). Custom
  tips are convex.
- **Not run in the whole suite**: the six scenarios that need
  codeblock's own demo server (`accept-pl-codeblock-*`,
  `final-m4-b7-2-first-open-progress`), since the gate starts only the
  editor's. Run them with `CODEBLOCK_URL` pointing at
  `pnpm --dir src/typescript/codeblock exec vite --port 5224`.

## What I would do next

1. Fix the bridge's concurrent typing (replay the owner document's
   patches per session, after making sure both sessions share one
   root), then turn `live.bridge` on.
2. Bind a comment's authorship to its writer's key, as reactions now
   are.
3. Make a suggester's runs independent, so ✓ on one never takes
   another.
4. Unload long-hidden workspace tabs; ask before closing a dirty tab
   with autosave off.
5. An `extend` grant, so someone other than an admin can widen a
   share on purpose.

## Questions for the maintainer

- **Icons**: six candidates are on shots/m5-icon/index.html. Which
  direction, if any?
- **eznote's TypeScript worker** is a plain per-page Worker now, which
  stops for certain. WebKit keeps 20-100 MiB after a stop. Try a
  SharedWorker that closes itself (about an hour)? Is a 5 s stop delay
  right?
- **Comments panel**: resting cards stay full ink while in view (your
  mission-4 item), where study 01 greys them until hover. Which? And
  where should "Open as file" live, now that it is out of the menus?
  Edit and Delete are offered on anyone's comment to anyone who can
  comment; restrict them to the author?
- **The save dot is gone.** With autosave off, a single editor shows
  no unsaved state. Put the tabs' dirty dot on its title field?
- **Automatic transactions**: ⌘Z after one now means "back to before
  the key", and the same key next goes in plain, skipping every rule
  for that key. Right?
- **The column** is start-biased (the rail's room kept) at every width
  where the note is at its max. Below 1600 px the comments panel
  narrows the note rather than moving it. Right?
- **Shares**: only an admin extends a share, and only by an explicit
  act. A file a contributor embedded can be covered only by the owner
  typing its link, not by pasting it. Is that strict enough, or too
  strict?
- **The twin-task fix** reaches into Automerge's internal handle, with
  a fallback. Raise it upstream?
- **doodle merges** are on by default in every version log (doodle
  files only, and notes differing only inside doodle fences). Keep that
  default?
