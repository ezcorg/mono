# M4, stream `malleable` (B9): molding the editor from within it

A design document; no code. The maintainer's question: *how can users
safely and dynamically mold the editor (add, change, remove
functionality) from within the editor itself? Should it be collaborative,
and if so, how?*

Prior art: the platform RFC's §7 (`src/typescript/markdown-editor/docs/gap-analysis-and-platform-rfc.md`:
declarative packages, iframe pages, WASM components, trusted modules) and
§10 (Patchwork). This note checks that plan against what is built now and
picks a first slice.

## 1. The surfaces that exist

**Reader-facing** (changed from inside the editor):

| Surface | What it molds | Who changes it | Takes effect | Through a share |
|---|---|---|---|---|
| Settings schema + files (`settings.ts`, `.settings/<user>/{global,devices/…,instances/…}.yaml`) | some 27 choices: `editor.font`, `editor.measure`, `embeds.*`, `frontMatter.*`, `linkPreviews.*`, `files.autosave`, `live.*`, `storage.backend`, `keys.*` (`comments.*` is left out while comments are off) | the reader (or another user whose `access.editors` lists them): the toolbar's `settings` mode, *Open the settings file* (code view with schema completion, `settings-file.ts`), the panel's switches | at once (`subscribe`; keys read per keydown in `keys.ts`); `storage.backend` on reload | **never**: hidden path, so the share never writes it and the version log never keeps it (`VersionLog.keeps`) |
| CSS file setting (B5, arriving) | any editor styling, from a vault path | the reader (setting) + whoever writes the file | on change | the setting no; the CSS file only if it sits in a shared path |
| Keys (`keys.palette`, `keys.commands`, `keys.blockMenu`, `keys.comment`, `keys.save`) | rebinding five keys | the reader | next keydown | no |
| Slash menu and palette (`SlashCommand`: `title`, `command`, `when`, `kind: insert \| action`) | the commands offered | **the host only**, at creation (`slashCommands`, `toolbar.commands`) | at creation | no |
| Model commands (`PROSE_ACTIONS` in `inference.ts`: `id`, `label`, `placement`, `selection`, `instruction`, `request()`) | Rewrite, Summarize, Continue, Ask… | nobody: `markdownSetup` passes only `inference`, so the actions are always `PROSE_ACTIONS`; the reader shapes one only by *Ask…*'s typed instruction | at creation | no |
| The vault's files | notes, code files, fences named by files | anyone who can write the vault | on change (watch, live) | only the paths fixed when the share was made (`metadata.paths`, from `shareClosure`); hidden paths never |
| Fences that run things | ```` ```terminal ```` (the host's `terminal.open`: eznote's PTY, icanhaz's consent-gated `icanhazTerminal`) | anyone who writes a note; the host decides whether it runs | when drawn | the fence travels; the shell is each reader's own host's |

`/doodle` (B8) adds a component drawn from a fence: one more fence kind,
same shape as the terminal (data in the note, code shipped by the editor).


**Host-facing** (options in `index.ts`, set at creation, never by a
reader): code (`extensions`: any Tiptap extension, full power;
`slashCommands`; `toolbar.commands`, `toolbar.vault`), syntax switches
(`emoji`, `selectionMenu`, `pathComplete`, `linkMenu`, `frontMatter`,
`math.renderer`, `footnotes`, `callouts`, `images`, `embeds.providers`
with each frame's `sandbox`/`allow`), placement (`toolbar.mount`,
`toolbar.indicators`, `sidebar`, `fileTree`, `links.panel`,
`blockActions`, `codeblock`, `conflictNotice`), and the interfaces a host
swaps in: `fs` (`FileSystemOptions`, whose `fs` is a `VfsInterface`),
`versions`, `search`, `files`, `links` (`resolver`, `index`, `open`),
`comments`, `inference`, `linkPreview`, `terminal`, `settings`, `share`
(`ShareHostOptions`), `live` (`LiveHostOptions`). Arriving: tab and split
interfaces (B4). Programmatic: `openDocuments(editor)` (`edits.ts`,
version-checked edits).

So a reader molds **choices** (settings, keys, soon CSS); everything that
adds behaviour is the host's. And host code runs in the page's realm: in
eznote that realm has `fs:*` on `$DOCUMENT/eznote/**` and
`terminal:default`, with `"csp": null`. A user's code there is a shell.

## 2. What "safely" must mean

**The sandbox.** Mod code must not reach the vault beyond its grant, the
share keys (`.vault/keys/`), the host's interfaces, the machine.

- A plain `Worker` is no boundary: same origin, so it opens the vault's
  IndexedDB/OPFS and fetches as the page.
- WASM in the page is isolated (it calls only its imports) but on the
  page's thread.
- An opaque-origin frame (`<iframe sandbox="allow-scripts">`, no
  `allow-same-origin`, `srcdoc`) **blocks**: the parent's DOM, its
  storage and cookies (the origin is `null`), Tauri's IPC if Tauri injects
  none into such a frame (to verify in Tauri 2). It **does not block**
  the network: only its CSP does (`default-src 'none'; script-src
  'unsafe-inline'; worker-src blob:`; without `worker-src blob:` the
  fallback to `script-src` refuses the worker), and channels get past a
  CSP (the frame navigating itself to `https://x/?d=…`, WebRTC). Without
  the CSP, a `null`-origin fetch reaches any CORS-open server and
  localhost services: icanhaz's WebSocket takes the `Origin` header as
  the principal (`host/src/serve.rs`), so it must refuse `null`. And the
  frame **shares the editor's event loop**: a loop in it freezes the
  editor and no watchdog fires.

The rules that follow: **mod code runs only in a worker** started by the
frame (it inherits the frame's origin and CSP, and `terminate()` is a
real watchdog); the frame itself is a fixed bootstrap the editor ships,
never mod code; a panel is data (sanitized HTML or a small tree) the
bootstrap draws. **Network denial is best effort; the grant is the real
limit**: anything granted to a mod (`doc.read`, `files.read`, `inference`)
may leave the machine, and the consent card says so. A granted
`inference` sends the note's text to the model's provider by design.

The port handover: the editor creates a `MessageChannel`, posts one port
to the frame once, right after its `load` (the target origin must be `'*'`
for a `null` origin, so before the frame could navigate), recognises the
frame by `event.source === frame.contentWindow`, never by `origin ===
'null'`, checks every message against a schema, and caps size and rate.

The editor also fetches on content's behalf: a URL a mod puts in a note is
fetched by `linkPreview` (own line, hover, Tab, caret entry in the
popover); a CSS file's `url()`/`@import` reaches any host and can restyle
the chrome to hide a suggestion or fake a dialog. So a script's edits
arrive as a proposal; B5's loader should refuse non-vault URLs.

**The share boundary.** A mod from a share is another person's work: it
never activates by arriving (activation is in the reader's own
`.settings/<user>/`, which a share never writes and another user's
`Config` writes only where the owner's `access.editors` allows), and it
acts with the reader's role, never more; anything beyond goes to icanhaz
like any requester.

**Undo.** A mod is a file at a non-hidden path (`mods/<name>.yaml`), so
the version log keeps its history and conflict copies; activation is one
entry in `mods.enabled`; an insertion is one transaction ⌘Z takes back.

**Failure.** The settings file's pattern (`problems()`, last-good values,
*Repair* with a `.bak`): a mod that does not parse or names an unknown
command is skipped with a notice, its last good version kept; others
load. A script's worker is terminated on a per-call budget or an uncaught
error. `?nomods` (demo) or a host option starts with none, so a mod that
breaks the palette cannot hide the way out.

## 3. Candidate mechanisms

**(a) Declarative only.** A YAML file `mods/meeting.yaml`, opened in the
code view with the mod schema's completion (`settingsFileExtensions`
generalized), enabled per reader. It holds: `insert` commands (a text
template: `{{selection}}`, `{{date}}`, `{{title}}`, a caret mark; no
expressions), `model` commands (a prompt template filling a
`ProseAction`), `action` commands (`run:` a list of built-in command ids
**from an allowlist**: Save, Fold this block, Unfold all, the panels,
Show who wrote what; never Share this note…, Open share link…, Leave
share, Edit live, Import/Export/Clear vault), `keys` and `hide`. This
changes the menus; it adds no functionality. Built-ins have no id today
(`SlashCommand` is `title`, `description`, `icon`, `command`, `when`,
`kind`), so every built-in needs a stable `id`, and keys for arbitrary
commands is new machinery (`keys.ts` knows five fixed paths). Cost: about
2 weeks. Security: low with the allowlist (no more than a contributor
editing a note). Failure: invalid data skipped and reported.

**(b) Scripts in a sandboxed worker with a capability API.**
`mods/<name>.js`, run in the worker of §2. A manifest says what it wants;
the reader's consent, pinned to the script's hash (`mods.grants`), what
it gets: `doc.read()`, `doc.propose(edits)` (`openDocuments`'s
version-checked edits, landing as a proposal), `commands.register`,
`files.read` within granted globs (never hidden paths), `inference.complete`
with a budget, `ui.panel(tree)`, `ui.notice`. The mod that would trigger
it: a word-count or style-lint panel, or a "turn this list into a table"
transform: logic over the note. Cannot: node views in the note, the
chrome. Cost: 4 to 6 weeks. Security: medium; the API is the attack
surface. Failure: the worker dies, its commands report it.

**(c) WASM components with WIT, as icanhaz does.** icanhaz has the store
(content-addressed, OCI and iroh fetch by hash), consent cards with
provenance, CEL scopes per call, `wac` chains, and `examples/links`.
Missing: the editor's plugin world (RFC §7's `ezco:ezcap`, never built),
the editor consuming novel capabilities (`docs/next.md`), a browser
executor (jco), and authoring without `cargo`. Molds capabilities that
reach the machine under icanhaz grants; only where icanhaz runs. Cost: 8
to 12 weeks. Security: the strongest boundary. Failure: a trap is an
error result.

**(d) A mix**: (a) by default, (b) behind per-hash consent, (c) for
anything past the editor. RFC §7.4's trusted modules stay out: in
eznote's realm they are a shell.

## 4. Recommendation

**(d), in order: (a) now, (b) when the first logic mod (a lint panel) is
wanted, (c) through icanhaz.** Most of what a writer molds (templates,
prompts, a key, a look, an unused command hidden) is data.

**Pinning, decided: a declarative mod follows its file live; only
scripts are pinned** (by hash, a changed hash asking again). With the
allowlist, a declarative mod can do no more than a contributor editing a
note the reader already trusts, and pin-and-review was the slice's
heaviest piece and a new UI (it is not the suggestion gesture, which is a
commenter's change accepted by a contributor). A change by someone else
is said once ("Meeting notes changed by Carol": a version's author is a
device key, so the name comes from the share's grants).

**This overturns RFC §7.5**, where the installed set is a synced document
(`.eznote/plugins.toml`): here the installed set is per reader and never
synced; only the mods' files are shared. A synced installed set would let
one device's or person's choice run code on another's.

**The first slice (one stream of one mission):**

- `ModSchema` (zod) and `schema.json`; `mods.enabled: [path]` in
  `EditorSettingsSchema`; *Enable mod…*/*Disable mod* in the palette.
- A stable `id` on every built-in command; the `run:` allowlist.
- A live command registry: the `/` menu and `matchCommands` read
  built-ins + enabled mods minus `hide` on each listing (as `when` is
  asked), so an edited mod changes the menu with no reload or redraw.
- `keys` for mod commands (generalizing `keysPlugin` beyond five paths).
- Problems in the save dot's menu; `?nomods`; `state().mods` (`enabled`,
  `loaded`, `problems`).

Tests: vitest for the schema (a bad command skipped, the rest kept),
templates, a model command's `CompletionRequest`, `hide`, the allowlist
refusing *Clear vault*, a reader's `keys.*` winning. Scenarios in
`scenarios/accept-malleable.scenario.mjs`, both browsers: `mod-insert`
(`/Meeting` inserts, ⌘Z removes); `mod-live-edit` (the menu follows an
edit); `mod-broken` (notice; the palette still works); `mod-refused`
(`run: [clearVault]` reported, nothing cleared); `mod-model` (the
prompt as built; the demo has no `inference`, so a stub behind a URL
flag); `mod-share` only once a share can carry the file (§5).

## 5. Collaborative: yes for the files, never for the activation

A vault's templates and prompts belong to the people writing in it. But
shares as built cannot carry them: `metadata.paths` is fixed when the
share is made (`shareClosure`, `vault/src/share/share.ts`: the note and
what it embeds, links, its comments; `all` is the vault's paths at that
moment), exact paths, with only the comment folder as a prefix
(`storage/src/sync/replicate.ts`). A note share never holds
`mods/*.yaml`, and no peer can add a file to it. Two ways, with costs:

1. **Share the mod file itself** ("Share this file…" on `mods/meeting.yaml`:
   a closure of one file plus its comment folder). Near nothing in the
   vault; the editor must read enabled mods from a joined share's store as
   well as the vault, and the joiner sees one share per mod. About 3 days.
2. **A folder scope**: a new `ShareScope` whose path is a prefix
   (`mods/`), which the replication's and `inShare`'s prefix matches
   already honour; `ShareScope` (`'note' | 'linked' | 'all'`) and the
   dialog gain a row, and new files under it travel. About a week, and useful beyond mods.

This note recommends (2), after the first slice. Consent: a peer's mod
appears in *Enable mod…* with its author and does nothing until enabled.
The tiers (`vault/src/share/keys.ts`): `read` receives the files and may
enable them for themselves; `comment` cannot change a YAML mod and
cannot comment on one either (comments anchor in Markdown notes, and are
off): an argument for mods as Markdown notes later; `contribute` edits
or adds files under the folder, live for whoever enabled them; `admin`
the same. No tier enables, runs or grants for another person.

**Never collaborative:** activation and script pins; the reader's settings
and keys; icanhaz grants (a certificate is redeemed only by its audience,
RFC §9); share and device keys; anything outside the share's paths.

## Open, for the lead

- YAML mods (reuses the settings code view) or Markdown notes with mod
  fences (commentable, readable); YAML for the first slice.
- Which share route (file or folder scope), and when.
- B5: refuse non-vault `url()`/`@import`.
- eznote's `"csp": null` and broad main-window permissions (SESSION.md).

## The critique, and what changed

Each finding was checked against the code before it was taken.

- Shares: confirmed (`shareClosure` fixes exact paths; prefixes only for
  the comment folder). §5 now says shares cannot carry mods today and
  costs the two routes; the share scenarios wait on one.
- Sandbox: confirmed the frame blocks DOM and storage, not the network,
  and shares the event loop; the CSP lacked `worker-src blob:`. Mod code
  now runs only in a worker, the frame is a fixed bootstrap, the port
  handover is spelled out, and grants are stated as the real limit.
- `run:` gets an allowlist; built-ins get stable ids; keys for any
  command is costed. ("Fold all" was wrong: Fold this block, Unfold all.)
- Pinning reversed: declarative mods follow their file; scripts pin.
- RFC §7.5's synced installed set is overturned, said plainly.
- Corrections: `fs` is `FileSystemOptions`; `markdownSetup` fixes the
  actions; `comments.*` hidden while off; previews also on hover and Tab;
  `access.editors`; authors are device keys; `inference` sends content
  out; the RFC's path; the comment tier.
- icanhaz refusing a `null` origin: not found in `serve.rs`, which takes
  the header as given; left as a check for whoever builds (b).

Hours: about 2.2 of the 3, the revision included.
