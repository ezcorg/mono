# Mission 4, stream `eznote`: memory, signed releases, a CLI

Branch `wip/eznote` from `c19c98c7`. Three items, budget 8 h. The work is
almost all in `src/apps/eznote`; one option was added to codeblock and
passed through the markdown editor (item 1).

## 1. "Why the release build took 1 GB on my MacBook"

### Measured (Linux, the release build)

`pnpm tauri build` (the release profile, the binary the maintainer runs,
only the platform differs) on display :1 (Xvfb), WebKitGTK 2.52.5. Each run
had a fresh `HOME` holding a vault in `~/Documents/eznote`, was left a minute
to settle, and was measured with `scripts/memory.sh` (committed: the process
tree with RSS and PSS from `/proc/<pid>/smaps_rollup`, sampled every 10 s;
flat after 20 s in every run). PSS divides shared pages among the processes
mapping them, so it is the column that adds up; RSS counts every shared
library once per process (the maintainer's "1 GB" is most likely an
RSS-like sum: see the plan below). MiB:

| vault, note | build | app | network | web | TS worker | PSS | RSS |
|---|---|---|---|---|---|---|---|
| tiny, a two-line note | before | 75 | 27 | 157 | – | **259** | 443 |
| tiny, one ```` ```ts ```` fence | before | 76 | 28 | 160 | 103 | **367** | 637 |
| the same | after | 76 | 27 | 170 | – | **272** | 456 |
| demo's content, `README.md` (8 fences) | before | 77 | 28 | 282 | 328 | **715** | **990** |
| the same | after | 80 | 27 | 257 | – | **364** | 543 |
| the same, after, a fence clicked | after | 76 | 28 | 256 | 316 | 677 | 954 |
| demo minus `tsconfig*.json`, README | before | 73 | 28 | 271 | 142 | 515 | 791 |
| demo minus `tsconfig*.json`, a short note | before | 73 | 26 | 170 | – | 269 | 457 |
| demo, README with its fences cut | before | 74 | 27 | 206 | – | 307 | 495 |
| after, 7 notes opened 3 times each (⌘P) | after | 79 | 27 | 368 | – | 473 | 657 |

"The demo's content" is what the demo's snapshot holds (the markdown-editor
package minus the snapshot's excludes: 313 files, 7.7 MB). "TS worker" is a
fourth process: `WebKitWebProcess` running one thread named `SharedWorker`.

### What holds the memory

- **The TypeScript server, 100-330 MiB, the largest single cost.** A
  ```` ```ts ```` fence's stand-in file starts codeblock's TypeScript
  language server (`codeblock/src/utils/lsp.ts`): the compiler and its
  lib files in a **SharedWorker**, which WebKit runs as a web process of its
  own (its own JavaScriptCore heap and process baseline). 103 MiB PSS for one
  fence in a tiny vault. When the vault has a `tsconfig.json` (the demo's
  content does: it is a TypeScript package), the stand-in falls under that
  configured project and the server loads all of it: 328 MiB. It started
  as soon as a fence was drawn, read or not.
- **The page, 157 MiB baseline.** WebKit's web process with the editor's
  2.8 MB main chunk parsed and running (Tiptap, ProseMirror, CodeMirror,
  markdown-it, MiniSearch), the empty note drawn. The vault's index of the
  demo's 313 files adds 13 MiB (269 vs 259: notes only are parsed).
- **A long note, +36 MiB; its fences, +65 MiB.** The README's 56 KB of rich
  text (ProseMirror's DOM and decorations) is 206 - 170; each of its eight
  fences is a CodeMirror editor with its toolbar and a stand-in, about
  8 MiB each (271 - 206).
- **Notes visited stay, to a point.** Seven notes opened in turn add 111 MiB
  to the page the first round, nothing more on the next two: a high-water
  mark (caches, the JS heap not returned), not a leak per navigation.
- **The app process, 75 MiB; the network process, 27 MiB.** GTK, the WebKit
  UI side, Tauri, the Rust plugins: constant across every run.
- **Not there**: no second worker per fence (one server per language and
  page), no storage worker (eznote's vault is the host disk over Tauri's fs
  plugin, not the browser's OPFS worker), no iroh node (eznote does not
  start live mode), no updater (none is built in), no sidecar. The Nerd Font
  and KaTeX fonts are files the page maps when drawn (in "file" pages,
  shared); automerge's 4.8 MB wasm chunk is loaded only by live mode
  (a dynamic import, checked in `dist/`).

### Fixed: the TypeScript server starts on focus

codeblock gains `languageServer: 'open' | 'focus'` (`CodeblockConfig`, and
`createCodeblock`), the markdown editor passes it through
(`codeblock: { languageServer }`, README's table), and eznote asks for
`focus`: a fence's server starts when the fence is first focused (its code
or its field), not when it is drawn. The default stays `open`, so the demo
and every other host are unchanged.

Measured: the demo's README 715 -> 364 MiB PSS (990 -> 543 RSS), the tiny
fence 367 -> 272; clicking a fence starts the worker as before (677).

The trade-off: an untouched fence shows no diagnostics and no hover until
it is focused. That is the quiet chrome's rule ("nothing shown until
asked"), and a note that is read is most of a notes app's life; a host that
wants squiggles at rest keeps `open`.

Alternatives weighed:
- **A dedicated `Worker` in place of the `SharedWorker`**: saves the extra
  process's baseline (about 25 MiB PSS, 60 RSS) but not the server; the
  SharedWorker is there so browser tabs share one server. Not done.
- **No configured project for a stand-in**: the 190 MiB a `tsconfig.json`
  adds once a fence is focused. volar's `createTypeScriptProject` has no
  hook for it (the filesystem would have to hide `tsconfig.json` from a
  stand-in's server); recorded in SESSION.md, open.
- **WebKitGTK's cache model** (`DocumentViewer`): Linux only, nothing on
  macOS's WKWebView; not done.

Tests: `codeblock/src/editor.browser.test.ts` "A file's language server"
(3 cases: asked at once by default; under `focus` not asked through two
opens, asked once on the field's focus for the file open then, not again
on the code's focus; asked at once when the block already has the focus).
No scenario: the option is off in the demo the scenarios drive, and the
cost it removes (a process) is not visible to the harness; the eznote
measurement above is the verification.

### macOS: why it can be 1 GB there, and a five-minute measurement

Why the Mac's number is larger than Linux's PSS:
- **WKWebView is several processes, none of them eznote's children**:
  `com.apple.WebKit.WebContent` (the page; a second one for the
  SharedWorker), `com.apple.WebKit.GPU` (compositing, which Xvfb runs with
  off: the tiles of a Retina window are IOSurfaces, tens to hundreds of MB)
  and `com.apple.WebKit.Networking`. Activity Monitor's "Memory" is each
  process's *footprint* (dirty + compressed + IOSurface/IOKit), which
  counts what PSS splits.
- **JavaScriptCore's JIT and heap** are the same as here; the TS worker
  likely accounts for 150-350 MB of the 1 GB (fixed above for notes that
  are only read).
- **The vault** is in memory only as its index (notes' parses): small
  unless the vault is huge.

The plan (five minutes, on the build that showed 1 GB, then on this
branch's):
1. Quit Safari, Mail and anything else using WebKit (their WebContent
   processes would mix in). Open eznote on the vault used before, open the
   same note, do not click into a code fence, wait one minute.
2. Activity Monitor → View → All Processes; Memory tab; add the columns
   Real Memory, Compressed Memory, (and Private Memory if offered). Search
   `eznote` and then `WebKit`. Screenshot both lists. Say which line was
   the "1 GB" seen before (one process, or a sum).
3. In Terminal:
   ```sh
   ps -axo pid,lstart,rss,command | grep -E 'eznote|com.apple.WebKit' | grep -v grep
   for p in <eznote's pid and the WebKit pids started with it (fix round 2)>; do footprint "$p" | head -12; done
   vmmap --summary "$(pgrep -x eznote)" | tail -30
   ```
   (`footprint` and `vmmap` ship with macOS; `sudo` if refused.)
4. Click into one ```` ```ts ```` fence, wait 30 s, repeat step 3's
   `footprint` loop (a new WebContent process should appear: the TS server).
5. Send back: the screenshots, the output of 3 and 4, the note's size and
   number of fences, whether the vault has a `tsconfig.json`, and the
   macOS and eznote versions.

What each answer means: a large `com.apple.WebKit.GPU` footprint is
compositing (IOSurface), not eznote's data; a WebContent that appears only
after step 4 is the TypeScript server (now deferred); the main
WebContent's `footprint` categories (`WebKit malloc`, `JS JIT`,
`IOSurface`) split the page's own cost.

Shots: `shots/m4-eznote-memory-demo-light-webkitgtk.png` and `-dark-`
(eznote on :1, the demo's `docs/remaining.md` after the navigation runs,
light then dark: the outline left, the note, quiet chrome; nothing amiss).

## 2. Signed releases from `mono`

`.github/workflows/release-eznote.yml`, on an `eznote-v*` tag or by hand
(`workflow_dispatch`, which keeps the release a draft unless told
otherwise). Jobs: `meta` (the version is `tauri.conf.json`'s; a tag must
match it), `draft` (one draft release for the three builds; each creating
its own would race), `build` (a matrix of three, through `tauri-action`
pinned to `action-v1.0.0`'s commit), `publish` (un-draft, then copy
`latest.json` to a rolling `eznote-latest` release: GitHub's "latest
release" is the whole repository's, witmproxy's included, so the updater's
endpoint names that tag).

Decisions:
- **macOS: one universal build** (`--target universal-apple-darwin`) on
  `macos-latest`: one download, one notarization, one updater artifact for
  both kinds of Mac, at twice the compile time and binary. Not the Nix VM:
  signing and notarization want Xcode's tools and a keychain, which it has
  none of (the witmproxy workflow's comment says the same of its Bazel
  build). The Tauri CLI imports the certificate into a temporary keychain,
  signs, notarizes and staples when `APPLE_*` are in the environment.
- **Windows: Azure Trusted Signing**, through Tauri's `signCommand` and
  `trusted-signing-cli`, put into a config file the Windows job writes (so
  a local Windows build stays unsigned). Not a `.pfx` in
  `WINDOWS_CERTIFICATE`: since June 2023 the CA/Browser Forum requires
  code-signing keys to live in hardware, so a new certificate cannot be
  exported to a file for a runner; Trusted Signing is the cloud HSM made for
  CI (about $10 a month). Check its eligibility for your country and
  organisation first (it opened to organisations and to individuals in
  some countries only); if it is closed to you, an EV/OV certificate on a
  cloud HSM (DigiCert KeyLocker, SSL.com eSigner) plugs into the same
  `signCommand`.
- **Linux: `ubuntu-22.04`, not the Nix runner.** A binary built in the
  Nix shell loads its glibc and WebKitGTK from `/nix/store` (its ELF
  interpreter and RUNPATH), so the deb and rpm would run on no other
  machine; Tauri's packages depend on the distribution's
  `libwebkit2gtk-4.1-0`. 22.04 is the oldest supported Ubuntu with WebKitGTK
  4.1, so its glibc (2.35) is the floor. deb, rpm and AppImage; the
  AppImage is the Linux updater's artifact.
- **The updater signature**: every updater artifact (`.app.tar.gz`, the
  NSIS installer, the AppImage) gets a `.sig` from
  `TAURI_SIGNING_PRIVATE_KEY`; `bundle.createUpdaterArtifacts` is on only in
  `src-tauri/tauri.release.conf.json` (passed with `--config`), because it
  makes a build without the private key fail. The public key is in
  `tauri.conf.json`'s `plugins.updater.pubkey`, with the `eznote-latest`
  endpoint. **It is a throwaway key** generated here (`tauri signer generate
  --ci`; the private half stays in this machine's `tmp/`): replace it.
- **No in-app updater yet.** `tauri-plugin-updater` is not added: checking
  a URL on every start is a decision (when to check, what to show, privacy)
  for the maintainer; the release already produces what it needs
  (`latest.json`, signatures, the public key).

Found on the way, and fixed: **`tauri build` refused to run at all**:
"Found version mismatched Tauri packages": `@tauri-apps/api` 2.11.1 against
the `tauri` crate 2.10.3, `@tauri-apps/plugin-fs` 2.5.2 against
`tauri-plugin-fs` 2.4.5 (the CLI compares minors). eznote now pins
`~2.10.1` and `~2.4.5`. Down rather than the crates up: `tauri` 2.12 would
move every Tauri app in the workspace and the exact `wry` pin. ezfilter and
icanhaz-app have the same mismatch (SESSION.md). Also the deb said
"Maintainer: you, A Tauri App": `Cargo.toml` and `bundle` now name eznote
(`authors = ["ezcorg"]`: change it to a person if you want one there).

### Proved here (the Linux job's commands, through the dev shell)

```sh
pnpm install --frozen-lockfile
pnpm --filter "eznote^..." run build
TAURI_SIGNING_PRIVATE_KEY_PATH=tmp/updater.key TAURI_SIGNING_PRIVATE_KEY_PASSWORD= \
  pnpm --dir src/apps/eznote tauri build --bundles deb,rpm,appimage --config src-tauri/tauri.release.conf.json
```

deb (11.2 MB, `Depends: libwebkit2gtk-4.1-0, libgtk-3-0`) and rpm built.
The AppImage did not: its bundler copies `/usr/bin/xdg-open`, which NixOS has
not (`xdg-utils` is installed on the runner by the workflow). The key signs:
`tauri signer sign -f tmp/updater.key` on the deb wrote a minisign `.sig`
("signature from tauri secret key"). `actionlint` 1.7.12 (with shellcheck on
the `run:` blocks): clean. **Untested here**: the workflow on GitHub,
macOS signing and notarization, Windows signing (and
`trusted-signing-cli`'s flags: check `--help` of 0.11.0), the AppImage, the
uploads and `latest.json`.

### The secrets, and how to get each

Tauri updater (all three jobs):
- `TAURI_SIGNING_PRIVATE_KEY`: `pnpm --dir src/apps/eznote tauri signer
  generate -w ~/.tauri/eznote.key` (it asks for a password); the secret is
  the file's content. Put `~/.tauri/eznote.key.pub`'s content into
  `tauri.conf.json` → `plugins.updater.pubkey`, replacing the throwaway.
  Keep the key: without it, installed copies can never update again.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: that password.

macOS (an Apple Developer Program membership; the Account Holder creates
Developer ID certificates):
- `APPLE_CERTIFICATE`: Keychain Access → Certificate Assistant → "Request a
  Certificate From a Certificate Authority…", saved to disk; developer.apple.com
  → Certificates, Identifiers & Profiles → Certificates → + → **Developer ID
  Application** → upload the request, download the `.cer`, open it (it joins
  the login keychain). Keychain Access → My Certificates → "Developer ID
  Application: <name> (<team>)" → Export… as `.p12` with a password. The
  secret is `base64 -i eznote.p12`.
- `APPLE_CERTIFICATE_PASSWORD`: the `.p12`'s export password.
- `APPLE_SIGNING_IDENTITY`: the certificate's name, as `security
  find-identity -v -p codesigning` prints it: `Developer ID Application:
  <name> (<team>)`.
- `APPLE_ID`: the Apple Account's email.
- `APPLE_PASSWORD`: an **app-specific password**: account.apple.com → Sign-In
  and Security → App-Specific Passwords → +.
- `APPLE_TEAM_ID`: developer.apple.com/account → Membership details → Team ID.

Windows (Azure Trusted Signing):
1. An Azure subscription; register the resource provider
   `Microsoft.CodeSigning`.
2. Create a **Trusted Signing account** (note its region's endpoint, e.g.
   `https://eus.codesigning.azure.net/`: variable `AZURE_SIGNING_ENDPOINT`;
   its name: `AZURE_SIGNING_ACCOUNT`).
3. **Identity validation** (Public Trust) in the account; it takes days.
4. A **certificate profile** (Public Trust) on the validated identity:
   `AZURE_SIGNING_PROFILE`.
5. Microsoft Entra ID → App registrations → New: its **Application (client)
   ID** (`AZURE_CLIENT_ID`) and **Directory (tenant) ID** (`AZURE_TENANT_ID`);
   Certificates & secrets → New client secret (`AZURE_CLIENT_SECRET`).
6. On the certificate profile, Access control → add the role **Trusted
   Signing Certificate Profile Signer** for that app.

Secrets go in the repository's Settings → Secrets and variables → Actions;
the three `AZURE_SIGNING_*` are Variables (not secret).

### The CSP (the malleable stream's addendum)

`tauri.conf.json` had `"csp": null`, with the window allowed `fs:*` on the
vault and a shell: any script in the page is a shell. Now:

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
img-src 'self' asset: http://asset.localhost data: blob: https:; media-src 'self' data: blob: https:;
font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; worker-src 'self' blob:;
frame-src https: blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'
```

No inline script and no `eval`. The bundle's one `eval` is in the TS
worker's Node-only branch; zod v4 (through `@joinezco/config`) also probes
`new Function('')` at start, which the CSP refuses (caught, harmless, but a
`script-src` violation in the console): eznote sets zod's `jitless` through
`globalThis.__zod_globalConfig` in `src/lib/zod-jitless.ts`, imported first
by `index.tsx` (in the bundle it runs before zod's module; zod skips the
probe under `jitless`); `wasm-unsafe-eval` for automerge's wasm (live
mode); `style-src 'unsafe-inline'` because CodeMirror and the editor set
inline styles, kept as written by `dangerousDisableAssetCspModification:
["style-src"]` (a nonce Tauri adds there would make WebKit ignore
`'unsafe-inline'`); images, media and frames from any https origin (link
preview cards, embeds' players); `connect-src` only the IPC (the page
fetches nothing itself: link previews go through Rust). `devCsp` adds Vite's
server. Proved on :1 with the release build (the CSP string is in the
binary, absent before) on a note with a vault image, a ```` ```ts ````
fence, KaTeX and a YouTube embed: all drawn as without the CSP; the fence
clicked started the TypeScript worker and its diagnostics showed; the
embed's player frame was made (its content stays blank here with or
without the CSP: the sandbox's network). `tauri dev` with `devCsp`: see
below. Shot: `shots/m4-eznote-csp-note-light-webkitgtk.png`. Open: the
capability's breadth (every window gets `fs:*` and `terminal:default`);
a configured AI endpoint (codeblock's AI proxy) would need adding to
`connect-src`.

## 3. The CLI

`eznote [OPTIONS] [PATH]`, parsed with clap (already in the workspace:
witmproxy, mono-cicd, icanhaz-host) before the app starts
(`src-tauri/src/cli.rs`); the cases and options are in the eznote README's
"The command line" and the module's doc comment. Decisions:

- **A vault** is a folder with `.vault/` (the vault package's state
  directory, its default `dir`) or `.settings/` (the editor's settings), or
  the default vault; the nearest among the path's ancestors wins.
- **Existing, outside any vault**: a folder is opened as a vault and marked
  (an empty `.vault/` is written, so the next launch finds it); a file opens
  its folder the same way. Naming it is the ask; the exception is the home
  folder and `/` (a vault is indexed in full): refused with a pointer to
  `--vault`, which may still name them.
- **Missing, inside a vault**: created (`.md` added without an extension),
  as opening a new file is in any editor; `--no-create` refuses. A missing
  *folder* (trailing slash) only with `--create`.
- **Missing, outside any vault**: refused; `--create` makes a new vault (with
  an extension the path is a note and its folder the vault; without, the path
  is the vault).
- **`--read-only`**: no autosave, no ids given, no version log, no stand-ins,
  no terminals, no global hotkey; refuses what it would create; a window of
  its own.
- **The running instance**: `tauri-plugin-single-instance` (added, `~2.4`:
  2.5 needs tauri 2.12; one new crate, its `zbus` was in the lockfile
  already). The second process resolves the arguments first (so its errors
  print on its own terminal, exit 1; clap's 2), then hands them over; the
  running app resolves them again (idempotent: everything the first pass
  created, the second finds) and opens the note in the window showing that
  vault (a new tab, or queued until the page has loaded) or in a new window
  (`main-1`, `main-2`…, made from `tauri.conf.json`'s window, which no longer
  creates itself). `--new-window` forces one. Only `main` hides on close
  (the resident app); the others close.
- **`--config-file`: not offered.** Settings live in the vault's
  `.settings/`, synced with it and edited in the app; a file on the command
  line would be a second source of truth for one launch.
- `--verbose`: the resolution on stderr; the running app then logs every
  later launch and each window's load. `--version`, `--help`: clap's.
- **Access**: a window reads its vault through a capability added at run
  time for that window (`fs:scope` on the vault), not
  `fs_scope().allow_directory`: that scope's `**` matches no dot-file, so
  the vault's `.vault/` log failed and the note stayed empty (seen on the
  first run, a blank note: the read worked, the version log did not).

Verified: `cargo test -p eznote` (10 cases in `cli::tests`: every row of
the table, `..`, the nearest vault, `.settings/`, idempotence, read-only,
home refused, `--vault` outside, the last of `--create`/`--no-create`, the
Finder's `-psn_` dropped), and `scripts/test-cli.sh` (shellcheck clean)
against the release build on :1, a private D-Bus session bus, a fresh
HOME: 12 cases, 30 checks, all passed. Evidence per case: the exit
status and what it printed, the windows' titles (`eznote — <vault>`,
`(read-only)`), the running app's log lines, and on disk the version the
vault keeps of each note the page opened. What it printed (paths
shortened to `~`):

```
2. eznote --verbose notes/plan.md      window 'eznote — notes'
   log: eznote: opening vault ~/notes, note plan.md
3. $ eznote -> exit 0                  window 'eznote — eznote'
4. $ eznote notes/ideas -> exit 0      log: running app: vault ~/notes, note ideas.md in the window main
5. $ eznote --no-create notes/nope.md -> exit 1: eznote: ~/notes/nope.md does not exist
6. $ eznote loose -> exit 0            window 'eznote — loose', loose/.vault made
7. $ eznote stray.md -> exit 1: eznote: ~ is not a vault, and eznote does not make it one by
   itself (it would index all of it); pass --vault ~ to open it anyway
8. $ eznote elsewhere/idea.md -> exit 1: eznote: ~/elsewhere/idea.md does not exist, and is in no
   vault (pass --create to make a new vault there)
   $ eznote --create elsewhere/idea.md -> exit 0   window 'eznote — elsewhere'
9. $ eznote --new-window notes/plan.md -> exit 0   two 'eznote — notes' windows
10. $ eznote --read-only notes/still.md -> exit 0  window 'eznote — notes (read-only)'
    $ eznote --read-only notes/missing.md -> exit 1: eznote: ~/notes/missing.md does not exist
11. $ eznote --vault other notes/plan.md -> exit 1: eznote: ~/notes/plan.md is not inside the vault ~/other
12. $ eznote --frobnicate -> exit 2: error: unexpected argument '--frobnicate' found
```

Shot: `shots/m4-eznote-cli-readonly-light-webkitgtk.png` (the read-only
window on `still.md`). Open: on Windows the release binary has no console,
so refusals print nowhere (`AttachConsole`, a TODO); on Linux without a
session bus every launch is its own app; a vault path beginning with `$`
would be read as a scope variable (a TODO in `windows.rs`).

The proposal of further commands: [m4-eznote-cli.md](m4-eznote-cli.md).

## Fix round (after the critique and the acceptance pass)

- **A note already open got another tab** (`eznote "My Notes/plan one.md"`
  four ways, four tabs): App.tsx's `openNote` looks for a tab holding the
  path in every pane and shows it, else opens a new tab (as the tab strip's
  own "open in a new tab" does). The page reports which (`note_shown`, a
  command that logs under `--verbose`; `allow-note-shown`). test-cli.sh 4b:
  `ideas.md` sent again and `./notes/../notes/plan.md` (the first note)
  both land in their tab; one new tab in all.
- **A link inside a vault to a file outside made the target's folder a
  vault**: `resolve` resolved the path's last part too. Now only its
  folders (`real_folder`): `notes/ext.md -> ../outside/x.md` is the notes
  vault's `ext.md`, and `outside/` is not marked. A unit test (and a linked
  folder still finds the vault it leads to) and test-cli.sh 4c. The page
  reads such a note through the fs plugin, which follows the link and
  finds it outside the vault's scope: it shows empty, as from the tree.
- **The CSP and zod's probe**: `jitless` (above, the CSP section).
- **release-eznote.yml** found the release id on the first page of
  releases (30; witmproxy's share the repository): now `gh release view
  "$TAG" --json databaseId`. The header comment says the updater key is a
  throwaway. `actionlint`: 0 errors.
- **`eznote notes/v1.2` made `v1.2`**: decided: `.md` is appended when the
  name has no extension or one without a letter (`v1.2.md`;
  `data.json` stays). Appended, not `with_extension` (which would give
  `v1.md`). Unit-tested.
- The codeblock test's two 50 ms waits are gone: the block decides at load,
  in the same turn, so a microtask is enough (the comment says why).

Questions for the maintainer:
- **The bundle identifier** is `com.eznote.app` (`tauri.conf.json`). It is
  the macOS bundle id the notarization, the keychain and the user's
  settings key off, and cannot change after the first signed release
  without users losing them. Keep it, or take one under a domain you own
  (`co.joinez.eznote`)?
- **`--read-only` is the page's promise only**: the window's capability
  still allows writes (the same `fs:*` as any window); a read-only window
  with a capability of its own without write commands would make it the
  app's. Worth it?

Hours: 0.6 h.

## Fix round 2 (the acceptance pass)

- **A note sent from the command line opened in every window** (and two
  windows on one vault both gave a new note its `id:`, leaving a conflict
  copy). Cause: `window.emit` in Tauri 2 sends to every target, and the
  page's `listen` (the event module's) hears every target too; the first
  fix round's tab lookup then ran in each window. Now the running app
  sends with `emit_to(EventTarget::webview_window(label))` and the page
  listens on `getCurrentWebviewWindow()`: one window, the one whose vault
  holds the note opens it and stamps its id: of two on one vault, the
  first made (the registry is a map; its order had made the choice
  vary between runs), unless `--new-window`. test-cli.sh 13-15 count the windows that report showing
  each note: `notes/new-idea` with six windows open, `--no-create --create
  notes/zz.md` with two notes windows (one window, one `id:`, no conflict
  copy), and two hand-overs at once to two vaults.
- **The TypeScript worker never stops** (721 MiB PSS with every tab
  closed, measured by the pass): **open**. codeblock has no lifecycle for a
  server: one client per language and page, kept for the page's life
  (`utils/lsp.ts`), and the server is a SharedWorker, which a page cannot
  stop (it ends when no page holds it; closing its port does not). Stopping
  it with the last fence would need a dedicated `Worker` (`terminate()`),
  the clients counted per view, and a reconnect on the next focus: more
  than this round. `focus` only defers it.
- **`latest.json`**: the three build jobs each merged theirs into the
  release's copy (`uploadUpdaterJson`), which can drop a platform when two
  finish together. Now the builds upload none and `publish` writes it once
  from the three jobs' `.sig` assets (jq; the asset names are tauri's and
  untested here). `actionlint`: 0 errors.
- **"Signed"**: the macOS app (Developer ID, notarized), the Windows
  binaries and installers (Authenticode) and every updater artifact
  (minisign) are signed. **The deb and rpm carry no GPG signature** (Tauri
  makes none; an apt or dnf repository would want one). The AppImage was
  never built here (its bundler copies `/usr/bin/xdg-open`, which NixOS has
  not; the workflow installs `xdg-utils` on Ubuntu).
- **The Mac plan** listed every WebKit process on the machine (`pgrep -f
  com.apple.WebKit`). WebKit's processes are launchd's children, not
  eznote's, so step 3 is now: quit the other WebKit apps first (step 1),
  then
  ```sh
  ps -axo pid,lstart,rss,command | grep -E 'eznote|com.apple.WebKit' | grep -v grep
  ```
  and take the WebKit processes started with eznote (the same minute in
  `lstart`, or a later one for the worker of step 4); on those pids
  `footprint <pid>` and `sudo launchctl procinfo <pid> | grep -i
  responsible` (it names eznote as the responsible process where macOS
  prints it).
- **`--vault DIR PATH`**: decided: a relative PATH is from the current
  directory, as everywhere else (and as the shell completes it), not from
  DIR; said in `--help` and the README.
- **`notes/plan.md/`** was opened as the note: now refused ("is a file, not
  a folder"); a unit test and test-cli.sh 10b.
- **No display**: GTK panicked; now `eznote: no display to open a window on
  (DISPLAY and WAYLAND_DISPLAY are unset)`, exit 1 (Linux).

Gates: clippy `-D warnings`, fmt, `cargo test -p eznote` (25 passed),
the eznote build and `tsc`, `actionlint` (0 errors), shellcheck, and
`scripts/test-cli.sh` on a release build rebuilt under systemd: 18 cases,
49 checks, all passed.

Hours: 0.8 h.

## Gates

- `cargo check -p eznote`, `cargo clippy -p eznote --all-targets -- -D
  warnings`, `cargo fmt -p eznote --check`: clean. `cargo test -p eznote`:
  23 passed (10 new, `cli::tests`); 24 after the fix round.
- `pnpm --dir src/apps/eznote build`: built; `tsc --noEmit -p
  src/apps/eznote` (it has no `typecheck` script): clean. eznote's vitest:
  3 passed (its `test` script now runs `src/` only: it was collecting the
  test files of a vault copied into `tmp/`).
- codeblock `src/editor.browser.test.ts` (Chromium; codeblock has no Firefox
  config): 23 passed, 3 new.
- markdown-editor, the codeblock suites (`codeblock`, `-shadow`,
  `-refresh`, `-focus`; 41 tests): Chromium 41 passed; Firefox 38, the same
  2 failing on the base commit (`codeblock.test.ts`, "takes what is typed;
  ArrowDown…" and "copies and cuts…").
- markdown-editor `pnpm test:run`, once at the end, under a load average of
  45-60 from the other streams: 13 failed in 9 files (49 on a first run at
  60). Each file re-run alone passes, but `live/components.test.ts` "a
  contributor's fences named after hidden paths…" (a focus wait in
  `typeFence`): it fails 3 of 3 alone on the base commit's codeblock and
  passes 3 of 3 on this branch's, so a load flake.
- `scripts/test-cli.sh` on the final release build: 12 cases, 30 checks,
  all passed (after the fix round: 14 cases, 37 checks; after fix round 2:
  18 cases, 49 checks, all passed).
- `actionlint` 1.7.12 on `release-eznote.yml`: 0 errors. `shellcheck` on
  `scripts/*.sh`: clean.
- No scenario: nothing the demo shows changed (the new option is off
  there); the matrix file `accept-eznote` was not needed.
- The release binary grew from 17.0 to 19.1 MB (clap, the single-instance
  plugin and its D-Bus client).

## Hours

About 2.2 h of the 8: item 1 0.8 h (measurements 0.5, the fix and its
tests 0.3), item 2 0.6 h (the workflow, the Linux proof, the CSP), item 3
0.5 h (the resolution, the windows, the script, the proposal), the note and
the gates 0.3 h.
