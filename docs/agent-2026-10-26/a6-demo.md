# A6. The demo page shows two browser contexts syncing

Built on `wip/a6-demo`, over A5 (the editor's `share` and `live`), A4
(`@joinezco/iroh-web`) and A2/A3 (storage's transports, the vault's
shares). RFC §3.1, the brief's item 6.

## How to try it

    pnpm --dir src/typescript/markdown-editor dev     # then:

- `http://127.0.0.1:5173/?peer`: two panes. The left is the demo's vault
  on `sharing.md` (the flow in three lines); the right, the **peer**, is
  an empty vault of its own with a device key of its own. In the left:
  ⇧⌘P, *Share this note…*, Tab, ↓↓ (*Can edit*), Enter, copy the link. In
  the peer: ⇧⌘P, *Open share link…*, paste, Enter. Then *Edit live* in
  both, and *Show who wrote what*. The two are joined by a memory network
  in the page (`memoryNetwork`, a `MessageChannel` per connection).
- `?iroh`: the page's editor on iroh through n0's public relays. Open it in
  two windows (two tabs of one browser work: each tab is its own device),
  or on two machines: share in one, *Open share link…* in the other. The
  header says the device and its relay (`sharing · iroh 0wb4Fp8o via
  usw1-1.relay.n0.iroh.link.`), or why iroh failed.
- `?peer&iroh`: both panes, each its own iroh endpoint (two workers).
- No flag: the demo as it was (no `share` option, no peer, no new command,
  `test.md`).
- `window.demo` (with a flag): `share(rights)`, `join(link)` (the peer, or
  the page's editor without one), `live()`, `tint()`, `dialog()`, `all()`
  (share, join, live). `window.editor`, `window.peer`.

## What was wired

- `src/demo/sharing.ts`: `sharingMode` (the flags), `keptDevice` (a
  32-byte seed in `localStorage`, `sessionStorage` with `?iroh` so tabs
  are distinct devices), `storesBy` (a store per share:
  `browserVfs('share-<device>-<id>')`, `share-peer-…` for the peer; the
  device in the name so two tabs of one origin never share a store),
  `sharingOptions` (the vault's log signing as the device, `share`,
  `frontMatter.assignId`, `live`), `openPeer` (the peer's vault in memory
  and its editor), `demoDriver` (`window.demo`).
- `src/demo/iroh.ts`: `irohFor(device)`, loaded only for `?iroh` (a
  dynamic import, so the default demo needs no Rust-built wasm).
- `App.tsx`: the device and transport per side made once per page load
  (React's second mount in development, and a peer pane closed and
  reopened, find the same transport); the palette's *Open a peer pane*
  (with a flag); the peer's window with *Peer ×* to close it; beside the
  peer the left editor has no rail, so the panes are alike.
- `example.ts`: `sharingNote`, seeded as `sharing.md` (`id: demo-sharing`).
- `@joinezco/iroh-web`: `deviceTransport(iroh)`. iroh names an endpoint
  by its Ed25519 key in hex, the vault by the same key in base64url
  (`replicateShare` refuses a transport whose identity is not the device
  key, and grants name base64url keys). The wrapper writes `identity` and
  every `remote` as the device key, and `connect` takes an address or a
  bare key: the key's last seen relay, else the key alone (iroh reaches an
  endpoint it holds a path to), else this end's own relay. Live mode
  connects by key (the lower key opens), so this matters.

## Tests

- `src/demo/sharing.test.ts` (3): the flags and the kept devices; the
  wiring as `App.tsx` mounts it (stores in memory): *Share this note…* by
  the palette and keys, *Open share link…* in the peer, the status lines
  ("waiting for a peer", "synced with 1 peer"), *Edit live* in both,
  concurrent edits converging, both "live · verified to" the same heads,
  the peer's caret in the left; and `window.demo.all()`.
- `iroh-web/src/device.browser.test.ts` (3, no network): the key's two
  spellings, the names, the order of relays tried for a bare key.
- `iroh.browser.test.ts` gained one relay case: Dave connects to Carol by
  address, Carol back to Dave by his key alone, messages flow.
- Gates: editor `pnpm typecheck` clean, `pnpm test:run` 761 passed + 10 expected fails (758 before, + the 3 here), node 5;
  iroh-web 12 passed (relay suite ran, proxy variables unset).
- By hand (`tmp/iroh-two.mjs`, Playwright, two browser contexts on
  `?iroh` through the relay, five runs, both key orders): share, join,
  live, edits both ways converge, "live · verified to" the same heads, the
  other's caret shown. `?peer&iroh` in one page likewise.

## Shots

`shots/a6-share-{light,dark}-{1400,1000}.png` (the dialog with the link,
the peer joined, both "synced with 1 peer") and
`shots/a6-live-{light,dark}-{1400,1000}.png` (both live, an edit from each
side, the tint on, each one's caret in the other), taken with `shot.mjs
--url '…/?peer' --eval` over `window.demo`, downscaled 50%. Looked at: the
two windows share the width at 1000 and 1400; the status lines sit at the
note's foot; the tints differ per writer; the caret tags sit above their
lines in the writer's hue. Two writers' keys can land on one of the six
hues (a dark 1400 take had both blue; retaken).

## Fallbacks and what is untested

- No fallback was needed: iroh's wasm built (27 s warm) and loads from the
  demo; the BroadcastChannel transport was not written.
- A key with no relay known and homed on another relay than this end's is
  unreachable by key alone (`deviceTransport`'s TODO: carry the address in
  the grant or the hello). Untested across relays; both ends here were on
  usw1.
- With `?iroh` but no relay (no network, or the TLS-intercepting proxy in
  this VM) a share is made and its link shown but nothing replicates; the
  header says why.
- Closing the peer pane and joining the same share again in a new one:
  untested (storage's one reader per channel may refuse the second
  replication's accept on iroh).
- Two tabs on `?iroh` share the demo's vault (`browserVfs('codeblock')`)
  through the shared worker; the joiner opens the share in its own store,
  so this is not a conflict, but a tab that shares and a tab that also
  shares the same note were not tried.
- A duplicated tab copies `sessionStorage`, so it is the same device as
  its original (two endpoints, one key): open a new tab instead.
- eznote: not wired. With `irohTransport` it would depend on
  `@joinezco/iroh-web`, whose build needs `wasm-bindgen-cli` 0.2.114, which
  the flake's dev shell does not provide (here it is in `~/.cargo/bin`); a
  CI build of eznote would now pass (iroh-web's TypeScript-only build) but
  ship no working iroh. It wants the flake to carry wasm-bindgen-cli at the
  lock's version first (or iroh-web's wasm checked in or published).

## Without Rust

Neither the editor's typecheck nor CI needs iroh's wasm (cargo, clang,
wasm-bindgen-cli):

- `src/demo/iroh.ts` loads the package by a dynamic
  `import('@joinezco/iroh-web')`, and `tsconfig.app.json`'s `paths` types
  that module from the demo's own `src/demo/iroh-web.d.ts` (the members it
  uses), so `tsc` reads nothing from iroh-web's `dist/`. Vite still loads
  the real package. The interface is kept in step by hand.
- `@joinezco/iroh-web` stays a devDependency, so `pnpm --filter
  "@joinezco/markdown-editor^..." run build` (the CI job, unchanged)
  includes it. Its `build` (`scripts/build.sh`) now skips the wasm and
  emits the TypeScript only, without the worker, when `IROH_WEB_SKIP_WASM=1`
  or when `cargo` or `wasm-bindgen` is not on PATH (the CI shell has cargo
  but no wasm-bindgen-cli), saying so on stderr.
- `?iroh` without the package built says "iroh-web is not built: run `pnpm
  --dir src/typescript/iroh-web build`" in the header: when Vite cannot
  resolve the package (no `dist/`) and when the worker fails (a
  TypeScript-only `dist/`).
- Verified: with iroh-web's `dist/` and `src/wasm/` removed, the editor's
  typecheck passes and `?iroh` shows the message; a build with
  `~/.cargo/bin` off PATH skips the wasm, the typecheck passes, and `?iroh`
  shows the message; rebuilt fully, typecheck, the suite (761 + 10
  expected fails, node 5), iroh-web's 12 and two contexts over the relay
  pass again, and the `?peer` shots retaken look as the committed ones.
