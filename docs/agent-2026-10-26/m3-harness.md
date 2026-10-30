# M3 harness: two browsers on one share, and the scenario suite

Branch `wip/harness`. Brief: `/work/wt/briefs/m3-harness.md`.

## 1. `?ws`: a local two-browser transport

**Problem.** The maintainer tests sharing with two browsers side by side.
Until now that needed `?iroh` (n0's relays, the internet, the proxy
unset); `?peer` is two editors in one page, not two browsers.

**Built.**

- `ws-relay.ts`: a WebSocket relay on Vite's dev server,
  `/__ezco_relay` (plugin `wsRelay()` in `vite.config.ts`, `apply:
  'serve'`). Sockets say hello with an identity; `{t:'open', ref, to,
  channel}` gets a connection number from the relay, announced to the
  target (`incoming`) before the opener hears `opened`, or `refused` when
  nobody holds that identity; binary frames `[id u32][payload]` are
  forwarded untouched both ways; `{t:'close', id}` closes; a socket that
  goes closes every connection it is an end of (the other side hears
  `close`). It parses no payload and refuses nothing by content.
- Reach: Vite's `--host 127.0.0.1`, and the relay refuses (403) an
  upgrade unless the TCP peer is loopback, the `Host` header names a
  loopback host (`127.0.0.1`, `localhost`, `[::1]`; as Vite's own guard,
  against DNS rebinding), and the `Origin`, when present, is a page on a
  loopback host (so a site the browser visits cannot reach it; the critic
  had been welcomed with `Origin: https://evil.example` and with `Host:
  attacker.example`). A request with no `Origin` is taken: browsers
  always send one on a WebSocket handshake, so its absence means a
  non-browser client, already on this machine and able to reach the port
  directly.
- **Trust: `remote` on `?ws` is claimed, not proven.** A socket says
  which device key it is; nothing signs the hello. Any local client can
  hello as a key not yet held (or one whose holder has gone) and be that
  key to everyone it connects to, while the editor gates access on
  `remote` (live mode's `roleOf(connection.remote)`, presence, storage's
  share protocol). "live · verified" checks changes' signatures and
  grants, not this link. Acceptable for a dev-only, localhost-only demo
  transport; iroh proves the key by its handshake, this does not. Said at
  the top of `ws.ts` and `ws-relay.ts`, and in the README's demo section.
- **A second hello for a held identity is refused** (close 4001), no
  longer a takeover: whoever said hello first holds the identity until
  its socket goes, which is simpler to reason about and stops a socket
  displacing another. A reloaded page whose old socket has not closed
  yet retries its hello (10 times, 300 ms apart); a duplicated tab (the
  same device, its sessionStorage copied) is refused and its header says
  so.
- `src/demo/ws.ts`: `wsTransport(device, url)`, storage's `Transport`
  (`identity` = the device key, `address` = `ws:<identity>`, `connect`
  takes the address or the bare key, as live mode connects by key;
  `accept(channel)` queues per channel as `memoryNetwork` does).
  Messages are encoded with storage's CBOR (`encodeCbor`/`decodeCbor`,
  exported), the codec iroh's framed streams already use, so what the
  sync and live protocols send survives it. A connection's messages wait
  until it is started, as a `MessagePort`'s do. No backpressure beyond
  the socket's (as the memory transport). No reconnect (TODO in the
  file): a dev server restart reloads the page anyway.
- `App.tsx`'s `sideOf`: `?ws` picks it; the header says `sharing · ws
  <id8> via 127.0.0.1:5174`. `?ws&peer` gives the peer pane a socket of
  its own (a second `sideOf`). `?iroh` unchanged and wins over `?ws`.
  Devices are per tab (sessionStorage) with `?ws`, as with `?iroh`.
- `?join`: the page's editor on an empty vault in memory
  (`Vault.open(memoryVfs({}))`, identity `guest`), no seeds, no file
  open; the title bar, palette, share-link prompt and settings work on it
  (settings in that vault's `.settings/`). `?join&ws` is the peer's URL.
- `ws` and `@types/ws` are devDependencies (Vite bundles its own copy,
  which cannot be imported); lockfile committed.

**Weighed.** A `BroadcastChannel` does not cross Playwright contexts (each
is its own profile). `?iroh` needs the internet. A relay in the dev
server is the one thing both contexts already reach. Payload encoding:
CBOR over a tagged JSON with base64, since storage exports it and iroh
proves it carries every message kind. Connection numbers come from the
relay (not the opener), so two sockets' numbers never collide.

**Seen.** Two Chromium contexts (`tmp/ws-two.mjs`, then the suite): host
on `?ws` opens in about 2 s, the peer on `?join&ws` in 0.6-1.3 s
(Firefox 1.0-1.7 s, against 60-140 s for the demo's vault on a fresh
profile); the link carries `peer=ws:<key>`; the peer joins, both say
"synced with 1 peer · live · verified".

**Tests.** `ws-relay.test.ts` (node config, 9): open/data/close between
two raw sockets, refusal of an unknown identity, a frame before hello
closes the socket (1008), a socket's going closes its connections on the
other ends, a held identity refused (4001) and kept by its holder, a
third socket can neither send on nor close another pair's connection,
upgrades refused (403) for `Origin: https://evil.example`, `Host:
attacker.example` and a foreign host with a local origin, and taken for
the demo's own pages by each loopback name, loopback only and other
paths passed by; and the page's transport itself over the relay (Node's
own `WebSocket`): connect by address and by bare key, structured values
with bytes, messages held until started, ECONNREFUSED for nobody and for
itself, `accept` given only its own channel's connections and ended when
the transport closes, close heard both ways, a hello retried while a
reloaded page's old socket holds the identity, a relay that does not
answer (18 in the node suite with the link preview's 5). `sharing.test.ts`:
the flags (`?ws`, `?ws&peer`, `?join&ws`, `?join`, `?ws&iroh`).

## 2. The scenario suite

`scenarios/` (`run.mjs`, `lib.mjs`, `live.scenario.mjs`, `README.md`),
`pnpm scenarios`. Plain `playwright`, no framework. Details in
`scenarios/README.md`.

Decisions:

- Assertions are soft (`t.expect`, `t.eq`, `t.within` record and go
  on), so one wrong thing does not hide what the later steps show; a
  helper that cannot do its part throws and ends the scenario.
- Shots are named `NN-<side>-<name>.png`, the side added by `t.shot`, so
  a scenario's directory reads as a story from both sides.
- Firefox host: a persistent profile per dev server port
  (`ff-profile-scn-host-<port>`, not one shared path: streams run the
  suite concurrently and Firefox locks a profile), on tmpfs by default
  (part 3). A persistent
  context closes its window with its last page and then refuses new
  pages, so the runner keeps one blank page. The host page reloads with
  the demo's seeds rewritten (an init script drops `ezco-demo-seeds`),
  so every scenario starts from the seeded `sharing.md`.
- Paste: the peer's page writes the link to its *own* clipboard
  (`navigator.clipboard.writeText`, granted in Chromium, allowed after
  the click's activation in Firefox), then Ctrl+V; when that fails the
  field is cleared with Ctrl+A, Backspace and the text goes in by
  `insertText` (reported). In every run so far both engines took the real
  paste. What this proves is a real paste in the peer's browser, not a
  copy in the host's browser carried to the peer's (the host does press
  Ctrl+C, but the two contexts' clipboards are not shown to be one).
- `--url` defaults to the demo's 5173; the runner prints the URL it uses
  (this stream's runs gave `--url http://127.0.0.1:5174/`).
- `--dark` clicks the title bar's ☾: Firefox ignores Playwright's
  emulated scheme on the demo (SESSION.md).
- The demo's snapshot now leaves out `tmp/` (scenario screenshots would
  have grown it and Firefox's restore), and the package's `tmp/` is
  gitignored.

### What the three scenarios show

All three run in both browsers, light and dark, both sides shot per step
(`tmp/scenarios/<browser>[-dark]/<scenario>/`). Times: Chromium 5-7 s
each; Firefox 15-32 s each with its profiles on disk (plus the
profile's warm-up, 91 s the first time), 6-7 s on tmpfs (the default
now, part 3).

**(a) share-join.** Host: palette, *Share this note…*, Tab, ↓↓ (*Can
edit*), Enter, the link selected in the dialog, Ctrl+C, Escape. Peer:
click the title bar's field, Ctrl+V, the "Open share link" prompt
selected, Enter. Seen: the peer shows the host's note; both statuses
"synced with 1 peer · live · verified"; each one's caret visible on the
other side, drawn at the other's position.
Shots: `m3-harness-share-join-carets-{host,peer}-{light,dark}-{chromium,firefox}.png`.
Fails, both browsers, every run:

- *The peer's title bar names the joined note*: expected `sharing.md`,
  got `""`. While the "Joining…" row shows, the peer's field says
  `sharing.md`; once that row goes (within 5 s, before any click) the
  field is already empty, as the "after the join" step's log shows
  (`peer title bar: {"field":"","rows":[]}`), and stays so (the host's
  keeps `sharing.md`). An earlier version of this note put the emptying
  after the click into the note; the logs say otherwise. See
  `…-carets-peer-light-chromium.png` (empty field).
  Likely: the joined note is opened without the toolbar being told its
  path (the field shows the query it was given, not the open file).

Fails intermittently (Chromium: 2 of about 10 runs; Firefox: 0 of 5):

- *The peer's caret in the heading it clicked*: the peer clicks the
  heading, but its own caret stays at the note's end (the empty
  paragraph after the list), and the host draws it there. Shots:
  `m3-harness-share-join-caret-misplaced-{host,peer}-light-chromium.png`
  (host: the peer's caret below the list; peer: the title bar's field
  still holding the focus, empty). Likely: the click that takes the
  focus back from the title bar's field is answered by a focus that
  puts the selection at the end, or a sync update right after the join
  resets the selection.

The "Joining…" row did close within 5 s in every run (asserted).

**(b) type-both-ways.** The peer clicks at the end of the list's last
paragraph and types a sentence; the host shows it within 3 s with the
peer's caret at its end; the host types, the peer shows it likewise;
the two texts end the same. Passes in both browsers, every run.
Shots: `m3-harness-type-both-ways-{host-sees-peer,peer-sees-host}-light-{chromium,firefox}.png`.
One harness mistake found on the way: `.ezco-mde-body p` last is the
empty paragraph the editor keeps after a list, so the first runs typed
into a new paragraph below the list (that looked like an editor bug and
was not; CLAUDE.md now says so).

**(c) suggest.** Host shares *Can comment and suggest* (↓ once), the
peer types a sentence; the host shows the suggestion bar ("Suggested by
<key> · Accept · Reject") with the whole sentence marked; the host
clicks Accept; the bar goes, the text stays, the peer's caret is still
drawn where it is; the peer shows the sentence settled (no longer marked
as suggested). Passes in both browsers.
Shots: `m3-harness-suggest-{host-suggested,peer-settled}-light-{chromium,firefox}.png`.
Seen in a first version that did not wait for the whole sentence:
accepting while the peer's later words were still arriving took the
first chunk ("Peer wrote") and left the rest as a new suggestion with
its own bar, and the peer's caret tag was then drawn a line up, mid-word
("the|other"). The scenario now waits for the whole sentence (what a
person does); the partial accept is arguably right, the caret drawn a
line up is not (left for `live-components`).

### Gates

- markdown-editor `pnpm typecheck` clean, `pnpm build` clean.
- `pnpm test:node`: 18 passed (link preview 5, relay 13; after the review round).
- `src/demo/sharing.test.ts`: Chromium 3 passed; Firefox 2 failed
  before this work too (its palette key is Chromium's: SESSION.md).
- Scenarios: Chromium 2/3 (share-join fails on the title bar), Firefox
  2/3 (the same), light and dark.
- Whole `pnpm test:run`: 1003 passed, 5 expected fails, 135 skipped, 2
  failed under load (`code-tabs.test.ts`'s hidden-blocks caret case,
  `suggestions.test.ts`'s "and N more"); both files pass alone (24/24).
  No editor code changed in this stream.

## 3. Firefox's first open

**Measured** (Playwright's Firefox, fresh profile, the demo on 5174, its
snapshot of 260 files; `tmp/ff-first-open.mjs`, `tmp/ff-restore.mjs`,
`tmp/ff-opfs-bench.mjs`, `tmp/ff-first-open-shm.mjs`):

- The demo's first open: 182 s.
- With `restoreSnapshot` writing 16 files at a time, folders made once
  first: 170 s (the restore alone, on a blank page: 96 s). Not a fix:
  Firefox serializes OPFS operations, so writing in parallel gains
  little (50 writes: 16.4 s one by one, 10.9 s all at once).
- In a dedicated worker, per file: a writable stream 346 ms, a sync
  handle 318 ms (without `flush` 300 ms), `getFileHandle({create})`
  47 ms, a sync handle opened and closed with nothing written 178 ms, a
  sync read 105 ms; but 40 writes through *one* open handle 259 ms in
  all. The cost is per file opened, not per byte. Chromium, the same
  bench: about 1 ms a file.
- This disk: `dd … oflag=dsync` 4 KiB writes take 22 ms each.
- **The same first open with the Firefox profile on tmpfs
  (`/dev/shm`): 1.5 s.**

**Conclusion.** The 60-180 s is this machine's slow fsync multiplied by
the syncs Firefox's OPFS makes per file opened (its metadata database
and the file), not the store's code: no bounded change in storage gets
it under 20 s here while each vault file is an OPFS file (at least
~230 ms a file, 260 files), and on a disk with an ordinary fsync (well
under a millisecond) it does not arise. The storage change was reverted
(nothing committed in storage). What would still help a person on a
slow disk: one OPFS file for the restored snapshot read lazily, or
progress shown while it restores; neither is bounded.

**What changed instead.** The scenario runner puts Firefox's profiles on
tmpfs by default (`--ff-disk` to opt out): Firefox scenarios now take
6-7 s like Chromium's, and the host's warm-up 1-3 s. The maintainer's
Zen on a real disk was not measured here; if it is slow there too, the
numbers above say where to look (files opened per restore).
