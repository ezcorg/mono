# `sdk`: the editor on one host, icanhaz when it is there

Mission 11, item D. The maintainer's words (the brief, then m123):

> Incorporate an `icanhaz-sdk` (or something similar) which attempts to
> use `icanhaz` for editor functionality, and if no such connection is
> available, falls back to the currently existing platform specific
> implementations (what `markdown-editor` and `eznote` currently use).

> it is intended for `markdown-editor` as well (and potentially should be
> integrated there only, and then simply used by `eznote`). […] We should
> have a demo that is able to connect to a locally running icanhaz tray
> from the browser (we've had this in the past), and eznote. […] I was
> imagining that the SDK would then acquire the browser implementations
> -- but if this is not clean or useful, we can skip this (but explain
> why it isn't). […] For simplicity, either the SDK (or the editor?)
> requires that all of the necessary capabilities come from the same
> host (consider a connection to a remote `icanhaz` instance, but local
> editor), rather than mixing and matching between say, browser and tray.

The design was written first and attacked by a fresh reader of the code
(twenty findings); this is the design as it stands after, and "Critique"
answers each finding. "As built" at the end says what exists.

## The question behind it

He had the tray open and neither the editor's demo nor eznote asked it
for anything. Why, before this work:

- **eznote** never connected to a daemon. Files were Tauri's, terminals
  its own PTY (`src-tauri/src/terminal.rs`), and it gave the editor no
  `Inference`, so the prose actions were not offered at all.
- **The editor's demo** (`src/typescript/markdown-editor`) never
  connected either: its vault is in the browser's storage and it has no
  terminal and no model.
- A page that *does* connect (see "the route we had") raises no prompt
  at a tray the first time: the tray's host list is strict, so a request
  from an origin the user has not approved is refused unanswered and
  only recorded for review (`Hosts`, `strict`; `broker.rs`).

## Words

- **Host**: where a note's files live and where its programs and models
  run. One of: *the platform's own* (the browser's storage for a page;
  the computer through Tauri for eznote) or *an icanhaz daemon*.
- **Shell**: the window the editor is drawn in (the page, eznote's
  webview and its Rust side): the screen, the keyboard, the clipboard,
  opening a link in the browser, fetching a link's preview. Always here,
  never part of a host.
- **Function**: something the editor does through its host: files (with
  watching), terminals, the prose actions' model.

## The rule: one host for everything

At start **one host is chosen, once**, and every function comes from it
for the life of the window. Nothing is borrowed from another host later:
a function the host refuses, lacks or loses **stops and says so**.

His own reason, from the RFC's note (`gap-analysis-and-platform-rfc.md`):
a browser cannot run processes unless icanhaz grants them, "though then
[…] the editor would likely also require the host filesystem vs.
something browser-native like indexeddb, otherwise it would not make
much sense". A terminal on one machine beside files on another is the
case that makes no sense; one host removes it by construction.

### Under `auto` the notes are the same folder on either host

The first design let `auto` show the daemon's own tree. That was wrong
twice (findings 1 and 2): a default tray serves a seeded demo tree under
the temp directory, so the maintainer's own first try would have shown
him `secret.txt` in place of his notes and written new notes under
`/tmp`; and the host would have changed between starts with the tray's
comings and goings, his notes appearing and vanishing with it.

So: **`auto` chooses a daemon only if it serves the notes' own folder**
(eznote's vault directory lies inside the daemon's root), and the files'
request names that folder, not `/`. Then a start that lands on the
daemon and a start that lands on the platform's host read and write the
very same directory. "Falls back to the currently existing platform
specific implementations" is true across starts, and moves nobody's
notes.

- A daemon rooted elsewhere **lacks the files**. It is passed over, the
  window opens on the platform's host as it always did, and the host
  line says why and what would change it: "icanhaz on this computer
  serves `/tmp/icanhaz-demo-root`, not your notes in
  `~/Documents/eznote`: start it with its root at or above that folder".
- The daemon's own tree as the notes happens only by **explicit
  choice** (`icanhaz`): the remote case he names, and the demo's. It is
  never what `auto` lands on.
- **How the root is learned.** A daemon tells where its files are only
  through a files' grant (`workspace.root-path`). So the SDK asks one
  read-only grant over the root ("see where this icanhaz keeps its
  files … read-only, given back at once"), reads the path, releases the
  grant, and remembers the root. Cost at a first meeting: the
  registration, this glance, then the files of the folder: **three
  prompts when the daemon serves the notes, two when it is passed
  over**; none at later starts (the application's grants are held; the
  root is remembered and checked again against what the files' grant is
  rooted at, before a note is read). What is remembered is trusted
  only while it holds the notes' folder: a root that moved under a
  window on the daemon is found by that check; a remembered root that
  **lacks** the notes is not an answer at all, and the daemon is asked
  again at every start (below, "eznote: its Rust side").
- **The host last used is recorded.** Under `auto`, a start that lands
  on the platform after one on the daemon says so on the host line
  ("icanhaz was not found at this start; this window is on this computer
  directly"). The notes are the same; the terminals and the model are
  not, and that is said, not left to be noticed.

### Necessary and optional

- **Files are necessary.** A host that cannot give them (it does not
  serve the folder; no `filesystem` capability) *lacks* them: under
  `auto` it is not chosen and the editor says why; under `icanhaz` the
  editor has no host.
- **Terminals and the model are optional.** A host without one leaves
  that function absent or failing with the host's reason. It is never
  taken from another host.
- **Refusing is not lacking.** A person saying no at the tray (to the
  application, to the files) is an answer. The editor then has **no
  host**: it shows who refused and two buttons, "Ask again" and "Use
  this computer directly" (the page: "Use this browser directly"). Only
  that press moves to the platform's host, and it is remembered as the
  choice. A refusal is remembered too, so quitting the tray and starting
  again does not quietly land on the platform's host: the same screen is
  shown ("… (last time)"). `modes.md`'s "never down by itself".

### How the host is chosen

One function, `chooseHost`, in the SDK. Input: the platform's host (a
factory, made only if chosen), the link to a daemon, the notes' folder
(eznote), and the **choice**, a per-install value kept by the shell
(`localStorage`; not in the vault, whose place depends on it):

| choice | what happens at start |
|---|---|
| `auto` (eznote's default) | probe; a daemon that serves the folder: icanhaz. None, or one that does not: the platform's host on the same folder, with the line that says why. Refused: no host. |
| `platform` (the demo's default) | the platform's host. The daemon is not probed. |
| `icanhaz` | the daemon's own tree, or nothing: not there is "no host: … is not answering", with "Try again" and the platform's button. |

The result is data, shown on the host line and read by tests:
`{ host, on: 'icanhaz' | 'platform' | null, why: 'chosen' | 'no-daemon'
| 'refused' | 'lacking' | 'unavailable' | 'pinned', detail, actions,
probeMs }`.

- **A daemon that appears later** changes nothing in a running window.
  It is looked for at the next start; the host line has "Look for
  icanhaz again" (the platform's) and "Choose the host again" (the
  daemon's), which reload the window.
- **A user who wants the platform's host though a daemon serves the
  notes** presses "Use this computer directly": the choice `platform`.
- **The first meeting** (a daemon found, eznote not yet an application
  there): registration is asked at start, so the tray prompts, which is
  what he expected to see. The window meanwhile shows "Waiting for
  icanhaz on this computer: approve eznote in its tray. Its key there
  should read `0ebb-0529-…`" and, from its first frame, "Use this
  computer directly", which opens the same notes at once.
- **Budgets.** The socket must accept within 2 s; `hello` and `prove`
  have the client's 5 s each; a wait on a person is its own state (up
  to 130 s a prompt, the daemon's own bound) and never hides the
  platform's button. Past a budget the daemon is "found and not used"
  (`auto`: the platform's host, said) or `unavailable` (`icanhaz`).
- **The demo's default is `platform`.** A web page does not open a
  socket to its visitor's machine unasked. `?host=icanhaz` (with `&ws=`
  for another loopback address) brings up a question that says what
  will happen and what approving the page's address at the tray means;
  the press on "Connect" is what connects and is remembered. The host
  line's menu asks the same way and goes back.
- **Per window.** Each eznote window chooses for its own folder.
  `eznote <folder>` naming another folder than eznote's own notes is on
  the platform's host whatever the choice (`pinned`: "this folder was
  named on the command line").

### Who enforces it

The SDK, the editor, and for eznote its Rust side: each its part.

- **The SDK chooses**: `chooseHost` returns one `EditorHost` or none,
  never parts.
- **The editor refuses a mix**: the option `host` on `createEditor`.
  Given a host, the editor takes `fs.fs`, `terminal` and `inference`
  from it; any of those, or `toolbar.fs`, given beside it from somewhere
  else throws at creation. Without `host` the options work one by one as
  before (existing embedders are untouched): that is the only way left
  to mix, and it is the embedder writing it down.
- **What the editor cannot check**: the options a vault supplies
  (`files`, `versions`, `search`, `links`, `fileTree`'s listing,
  `settings`' files, `share`). They carry nothing to compare. They are
  the host's when the vault was opened over the host's files, and
  `overHost(host, (fs) => view)` is how a shell says so: the view is
  built from the host's own files. A test holds the limit as a limit.
- **eznote's Rust side holds each window to its host** (host review 24,
  HF7). The choice is made in the page, and the page is where a note's
  script would run, so `src-tauri/src/windows.rs` keeps it too, by the
  window: *loading* (from a page's start until it has finished loading:
  nothing of either host, so the page that is going cannot settle the
  next one), *undecided* (it may look for the daemon and ask for its
  notes there), *on the daemon* (from the moment the Rust side hands it
  its notes' grant), *on this computer* (the page said so, once; or the
  folder was named on the command line, at launch and for good). A
  window on the daemon is refused `terminal:open`, the local PTY; a
  window on this computer is refused every command of the `icanhaz`
  plugin; a second asking for notes is refused. Only a new page load
  chooses again. **Not held**: Tauri's fs scope, which a window is given
  as a capability when it is made and which Tauri cannot take back.
- **The editor says which host it is on**: `host.label` and
  `host.state()` on a line at the foot of the app's menu, and a row
  under Advanced on the settings page with what the host gives, what it
  lacks, and its actions.

## Where it lives

- **`@joinezco/markdown-editor`** has the interface and the rule:
  `EditorHost` (made of its own interfaces: the files' `VfsInterface`,
  `TerminalHost`, `Inference`), the `host` option, the refusal of a mix,
  the host line. The integration point is the editor's, as he wrote.
- **`@joinezco/icanhaz-sdk`** (new, `src/typescript/icanhaz-sdk`, beside
  the editor it serves) holds the implementations and the one place that
  decides: `chooseHost`, `daemonHost` (a daemon over a transport),
  `platformHost` (what a shell already has, as one host), `pageLink` (a
  page's route), `relayTransport` (a native shell's), the choice's
  store, the screen shown while there is no host. The demo and eznote
  both call it; eznote owns nothing but its Tauri glue.
- Not inside the editor's package, for two reasons. The owner's rule in
  the editor's brief (`markdown-editor/docs/brief-editor-features.md`):
  "The editor does not know icanhaz. It consumes interfaces […] Keep
  that direction". And the editor is a
  published library: the daemon's client would ship to every embedder
  that never meets a daemon.
- **`@joinezco/icanhaz-web` stays the daemon's browser client.** The SDK
  imports it; nothing is copied. Changed there, with no application
  named: `Refused` and `Unreachable` as error types; `onClose` on
  streaming sessions (generated); a terminal and a completion that end
  when their call does; `filesystemAlive`; `lib.ts` exporting the
  transport, the typed broker request and the three functions.
- **It is typed by the daemon alone** (host review 24, HF11). Its
  library took two of the editor's types (`Inference` and its request
  and events, `TerminalHandle`) and held `icanhazTerminal`, a factory
  for the editor's `terminal` option. Now a model there is its own
  `Model` (`openModel`), a terminal its own `TerminalSession`
  (`openTerminal`), and the two adapters that say "this is the editor's
  `Inference`, this its `TerminalHost`" are the SDK's
  (`icanhaz-sdk/src/adapters.ts`: `editorInference`, `icanhazTerminal`),
  a line each, where the compiler sees both sides. The wire code did not
  move: it is the daemon's protocol and its browser tests run beside it.
  The editor is a **dev** dependency of the web client now, for its own
  demos (`editor-demo`, `mac-demo`, `rust-demo`, `terminal-demo.html`)
  and the four browser tests that put a real editor on a real daemon
  (`editor`, `editor-rust`, `inference-editor`, `links`): they stay, as
  the daemon's own proof that an editor works on it, and the gate names
  each. No other file under `src/apps/icanhaz/` may name the editor,
  and the manifest may not list it under `dependencies`.
- **icanhaz names no application.** Nothing in the source under
  `src/apps/icanhaz/` names eznote; the gate greps source files (prose
  and build files that name the sibling app whose build they share are
  as they were). The SDK depends on icanhaz, never the reverse.

### The browser implementations (m123, 3): composed, not moved

`platformHost` wraps what a shell already has (its files, and where it
has them its terminals and model) into one `EditorHost`; the demo hands
it its own vault's files, eznote Tauri's files and its PTY. That is the
whole of "the SDK acquires the browser implementations", and moving the
code itself would not be clean:

- the browser's store (`@joinezco/storage/browser`) is a storage backend
  with users that are not editors (the vault's tests, the shared worker,
  the archive import); the SDK depending on storage is the right
  direction, storage depending on an SDK that depends on the editor
  would be a cycle;
- the demo's opening of its vault (a deferred filesystem with a restore
  bar, seeds, device keys, live sharing) is the demo's;
- the SDK cannot depend on `@tauri-apps/api`, so Tauri's are supplied by
  eznote the same way in any case.

A `browserHost()` of the SDK's own was written and cut (finding 13): it
duplicated one call to `browserVfs` and pulled storage's workers into
every importer.

What **did** move into the SDK (HF11) is the other half of point 3: the
daemon-side implementations as the editor's interfaces. `editorInference`
and `icanhazTerminal` were in `@joinezco/icanhaz-web`, typed by the
editor; they are `icanhaz-sdk/src/adapters.ts` now, and the web client
is typed by the daemon alone (above, "Where it lives").

## Which function maps to which capability

| function | capability | through icanhaz? | why |
|---|---|---|---|
| files | `filesystem` (real `wasi:filesystem`, rooted under the daemon's root) | yes: they define the host | the vault is the host's directory |
| watching | `watch` | yes | `wrpcFilesystem` follows outside edits with it |
| the host path of the files | `workspace` | yes | how the root is learned and checked; shown on the host's row |
| terminals | **`terminal`**, not `process` | yes | below |
| prose actions | `inference` | yes | the daemon holds the key; eznote has no model otherwise |
| native language servers | `process` | mapped, **not wired** | `createWrpcLspProvider` exists; which servers to offer is its own item |
| link previews, opening a URL | none | no: the shell's | no capability fetches the web; below |
| backlinks, search | none needed | the vault's own index over the host's files | computed in the window from files read through the host |

**`terminal`, not `process`.** The brief names `process`; the daemon's
`process` runs one program the grant pins, with piped stdio and no tty
(built for language servers): no resize, no job control, `isatty` false.
A shell under it would need `guest-chooses-argv` on a shell image, which
is "run anything" under a narrower name. `terminal` is "a shell as you"
in a real PTY, and the web client already drives it.

**Where a terminal starts.** In the daemon user's home: the daemon's
interface has no working directory, and eznote's own PTY starts in the
note's folder. The first design typed a `cd` into the session; cut
(finding 8): a folder's name typed into an unjailed shell is a command
unless escaped exactly for whatever `$SHELL` is, and input sent before
the prompt can be eaten. The host's row says "a terminal starts in its
home folder". A working directory in the daemon's `terminal-request`,
shown at consent, is in `next.md`.

**Files, squarely.**

- What is asked: read, write, create, delete and watch, since the editor
  does all five. (The daemon maps any of write, create, delete to
  read-write, and its watch does not look at the watch right: its own
  coarseness, in `SESSION.md`.)
- Under `auto`: the notes' own folder, as above. Under `icanhaz`: the
  daemon's root.
- **What moves with the host** when the notes differ by host (the
  explicit choice): everything the vault keeps in the folder, so the
  settings (`.settings/`: theme, keys), the version log and the vault's
  identity (`.vault/`), comments and reactions. Under `auto` they do not
  move, because the folder does not.
- A user who only wanted the model cannot have the daemon's model over
  files the daemon does not serve: that is the mix the rule forbids.
  Their way is to root the daemon at or above the notes.
- What would make the local case natural is a files' grant over a
  directory the application names, shown at consent. A daemon change in
  the jail; in `next.md`, worded without any application's name.
- **Cost.** A read through the daemon is three calls (open, read, drop)
  each a trip through Tauri's IPC and the socket, against Tauri's one
  IPC. `Vault.open` reads every note once. Measured in "As built"; the
  number that fails it is there too.

**Link previews** are the shell's: fetched by eznote's Rust side (the
demo's dev server) from this machine, and cached in the vault's state,
which is on the host. Under a remote host that means notes written there
make this machine fetch their URLs and write the answers there. The
remote case is design only; when it is built, previews are off under a
remote host unless turned on.

## How each shell reaches a daemon

One client in TypeScript for both. `@joinezco/icanhaz-web`'s `Transport`
is two methods (`exchange`, `openDuplex`: byte streams, one per call);
everything above it (files, terminals, the model) is shared. The shells
differ only in the transport and in how a grant is asked for
(`DaemonLink`).

### A page: the route we had

It never went: `src/apps/icanhaz/web/editor-demo.html` (2026-09-09,
`3eea7fe0`) is the editor in a browser on the daemon's files, and its
browser suite still runs it against a real `icanhazd`. What was missing
is that the *editor's own demo* never used it, and that a tray shows no
consent for a page until a step nobody is told about.

What the daemon offers a web origin, unchanged by this work:

- **The listener**: WebSocket on `127.0.0.1:7777` (the tray's and
  `icanhazd`'s default), accepting handshakes that carry an `Origin`
  (`browsers`, on in the tray).
- **Identity**: the `Origin` header. A browser sets it and page script
  cannot; **any other program can** (see the security statement). An
  origin claimed from another machine is refused (access round 3, E5).
- **Trust**: the origin must be on the tray's host list. The first
  request from a new origin is `not-authorized`, with no prompt, and the
  origin appears under Hosts as seen; the user approves it there.
- **Consent**: then each grant is asked at the tray, held by the origin,
  for as long as its person chooses on the card (an hour unless
  changed; a headless daemon's automatic consent gives `GRANT_TTL`,
  ten minutes).

What the SDK's page route does with it:

- on `not-authorized` it says: "icanhaz does not know
  `http://localhost:5173` yet. In the tray, under Hosts, approve it,
  then ask again. That approves whatever is served at this address, and
  any program on this computer that claims it";
- **it stores and presents no pairing secret**: a remembered approval is
  a secret one program on the port could collect and replay. Each grant
  is asked; a files' grant that lapses (after the hour, or what was
  chosen) makes the next save fail and say so, and "Choose the host
  again" asks again;
- **loopback only**: `ws=` is refused unless `ws://` to `127.0.0.1`,
  `localhost` or `[::1]`, and a link's `ws=` is shown and used only on a
  press in the page;
- **no terminal** unless turned on in the page's menu, and then a jailed
  shell (`jailed: true`);
- **the model is asked with a budget** (`state.tokens < 200000`), shown
  on the consent card.

Not possible today, and said: a page on `https:` (a `ws://` socket is
mixed content there; the WebTransport listener needs a certificate the
page pins), and a page reaching a daemon on another machine (E5). The
remote route for a page is iroh (`@joinezco/iroh-web`): design only.

### eznote: its Rust side on the daemon's socket

The webview does **not** open the WebSocket itself:

- its origin is `tauri://localhost` (`http://tauri.localhost` on
  Windows, `http://localhost:1420` in dev): every Tauri application's,
  and in dev whatever serves that port. Approving it would approve them
  all; it is not eznote's identity;
- eznote's content security policy allows `connect-src` to itself and
  the IPC only, and opening it to loopback is a hole for nothing;
- an application has a better standing at the daemon than a page: a
  name and a key, grants that last until revoked and are listed under
  it in the tray.

So the Rust side (`src-tauri/src/icanhaz.rs`, an inlined plugin beside
`terminal`) is an **application** on the daemon's `0600` Unix socket
(the operator's standing default), with `icanhaz-client` (no cel-cpp):

- **Found**: `icanhaz_client::home::home()`'s `icanhazd.sock`, nothing
  else searched. Trusted as `modes.md` trusts it: the socket this user's
  alone, the identity file beside it read with its owner and mode
  checks, the peer's uid before a byte is sent, then the handshake.
- **Identity**: the name `eznote` and an Ed25519 key made on first use,
  in the app's data directory (`icanhaz/application.key`, `0600`, the
  directory `0700`). The daemon's identity is pinned from `identity.pub`
  at the first proved session (`icanhaz/daemon.pin`); a daemon answering
  as another is found and not used, with the file to delete if it was
  replaced on purpose.
- **A pipe, not a second client**: after the handshake the Rust side
  carries byte streams between the webview and the socket (`open`,
  `write`, `end`, `close`, a channel back). The webview speaks the same
  wRPC as a page, through `relayTransport`. `icanhaz-client` gains one
  method for it, `MuxClient::open_stream`.
- **Only a host's interfaces are carried** (finding 11): the Rust side
  reads each stream's first bytes, as the daemon does, and carries
  `filesystem`, `wasi:filesystem`, `watch`, `workspace`, `terminal`,
  `inference` and `resources` only. The page's script cannot register
  applications or ask the broker as eznote by the pipe.
- **Grants** are asked by the Rust side (`applications.held`, else
  `request-for`), for the subject `editor`, and handed to the webview as
  tokens: an application's grants do not lapse and are found again at
  the next start, so the tray asks once. Tokens are bearer: they are
  never logged or stored.
- **A remembered root is trusted only while it serves the notes**
  (final pass 1). The first cut read `icanhaz/daemon.root` and stopped
  there: eznote that had once met a daemon rooted elsewhere answered
  "lacking" from memory for good, and a daemon started again with its
  root above the notes (what the host's line tells its person to do)
  was never asked. Now a remembered root that holds the notes' folder
  is used, and confirmed by the files' own check; one that does not is
  no answer, and the daemon is asked where it is rooted **now**, at
  every start, until it serves them. What that costs: while the daemon
  lacks the notes, eznote keeps the read-only glance at its root (one
  grant, to read, held on the Rust side and never handed to the page;
  listed and revocable in the tray under `eznote`), so asking again is
  a few local calls and no question at the tray. Revoked, the next
  start asks its person once more. Once the daemon serves the notes
  the glance is given back, and the notes' folder is all that is held.
- **The page says little** (HF7). `files(tree, fresh)` is the notes'
  grant: the folder and read-only-ness are the window's launch's, the
  daemon's root is looked at and remembered on the Rust side
  (`icanhaz/daemon.root`), the folder is placed under it by resolving
  both on this disk, and the grant's own root is checked to be the
  folder before the token is handed over. `grant(kind)` takes `terminal`
  or `model` and nothing else (no terminal for a read-only window). The
  words at the tray are constants in Rust, one sentence a kind, ending
  "until you revoke it"; the daemon's whole tree has a sentence of its
  own. A stream is written and closed only by the window that opened it.
  (`DaemonLink.files` is how the SDK asks such a link; a page's route
  has no trusted side and keeps `grant` with a path.)

Not on Windows (no Unix socket there: the platform's host). A remote
daemon for eznote is `icanhaz-client`'s `iroh` feature behind the same
pipe, with the choice naming a locator: design only.

## What is declared, asked and seen

eznote, first start with a tray that serves the notes:

1. **Registration.** `applications.register("eznote", key, reason)`.
   The tray shows the name and the key's fingerprint, which the waiting
   window shows too. Reason: "eznote, the notes app: to keep its notes,
   terminals and writing help on this icanhaz when it serves the notes
   folder (until you remove it)".
2. **A glance**, once: `filesystem` over the root, read-only. Reason:
   "see where this icanhaz keeps its files, to know whether your notes
   folder is among them (read-only, given back at once)".
3. **Files**: `filesystem` over the notes' folder (`/eznote` under a
   root of `~/Documents`), read, write, create, delete, watch. Reason:
   "open and save your notes (until you revoke it)". Held by
   `editor (eznote)`.
4. **Terminals**, the first time a terminal block is drawn: `terminal`
   (the host's shell). Reason: "a terminal block in a note (until you
   revoke it)".
5. **The model**, the first time a prose action runs: `inference`, any
   configured model. Reason: "writing help in a note: rewrite,
   summarize, continue, ask (until you revoke it)". The commands are in
   the menus from the start under an icanhaz host; the first use asks.

After: the tray's Grants tab lists `eznote`, under it `editor`, with
the grants, each narrowed or revoked there; Hosts lists `eznote` with
its fingerprint and "Remove".

A page: its origin under Hosts (approved by the user), then files and
the model held by the origin, asked at the same moments, each for as
long as the card's "expires" says (an hour unless changed).

## From what is seen to what is said

One table, the code's (`asHostError`, `denied`, eznote's
`session_failure` and `denied_failure`); nothing is told apart by
reading a sentence but the client crate's two session refusals, which
carry no type.

| what is observed | outcome | `auto` | `icanhaz` | the sentence |
|---|---|---|---|---|
| no socket file; a port nothing listens on | not there | platform | no host (`unavailable`) | "… is not answering: no icanhaz socket at …" |
| a socket nobody serves (connection refused) | not there | platform | `unavailable` | "nothing serves … (the daemon is not running)" |
| the socket of another account, open to others, or without an identity file | found, not used | platform, said | `unavailable` | "icanhaz was found and not used: … gives its group or others access" |
| the socket does not accept in 2 s; a page's socket silent for 1.5 s | found, not used / not there | platform, said | `unavailable` | "… did not answer within 2s" |
| a page's socket opens and closes at once (`browsers` off) | found, not used | platform, said | `unavailable` | "the daemon at … serves no pages" |
| the socket accepts and says nothing (2 s); `hello` or `prove` unanswered (5 s); the socket dying mid-handshake | `away` | no host (`unavailable`): a daemon is there | `unavailable` | "icanhaz stopped answering at this start (…)" |
| the daemon answers as another identity than the pinned one | `away` (found, not used) | no host (`unavailable`) | `unavailable` | "… it is not the daemon eznote first met here … delete `daemon.pin`" |
| `register`: `user-rejected` | `refused` | no host | no host | "icanhaz refused eznote: registering it was declined at the tray" |
| `register`: `not-authorized` (the name is held by another key, or was given to the daemon at its start) | `refused` | no host | no host | "this icanhaz already knows an application named eznote under another key than this one (…)" |
| a grant: `user-rejected` | `refused` | no host (files) / the function stops | same | "icanhaz refused the files for eznote: it was declined at the tray" |
| a grant: `not-authorized` on a page's first request (the origin is not on Hosts) | `refused` | — | no host | "icanhaz does not know `<origin>` yet. In the tray, under Hosts, approve …" |
| a grant: `not-authorized` on an application's bound session (it was removed at the tray) | `refused` | no host | no host | "icanhaz no longer knows eznote (it was removed at the tray)" |
| a grant: `revoked`, `quota`, `invalid-scope`, `out-of-scope` | `refused` | as above | as above | the daemon's own sentence after "icanhaz refused …" |
| a grant: `no-provider`, `unsupported`; "no model" | `lacking` | platform (files) / the function absent | no host (files) | "this icanhaz has nothing that gives …" |
| the root does not contain the notes' folder | `lacking` | platform, said | (not asked: its own tree) | "… serves `<root>`, not your notes in `<folder>`: start it with its root at or above that folder" |
| nobody answers a prompt in 110 s (eznote and the page end the wait before the broker's two minutes, which would answer "rejected") | `refused`, marked unanswered: not remembered | no host | no host | "nobody answered at the tray: icanhaz asked about … and waited 110 s" |
| mid-session: a file call fails and the daemon says the grant is no good | `refused` | the files stop | same | "not saved: the files' grant for … is no longer good (revoked at the tray, or lapsed)" |
| mid-session: a call fails and the daemon does not answer | `away` | everything stops | same | "icanhaz is not answering (…)" |
| a version of the wire the daemon does not speak; any error nobody named | `away` | no host (`unavailable`) | `unavailable` | the transport's error; there is one version today and nothing to tell apart |

`not-authorized` has a fourth meaning at the daemon (a consent set to
approve one application only): it reaches a page as the Hosts sentence,
which is wrong for it; only a daemon configured that way shows it.

## Refused, revoked, gone

| what happens | what the window does |
|---|---|
| no daemon at start (`auto`) | the platform's host for everything, as before this work; nothing asked. If the start before was on the daemon, the host's line says so |
| a daemon is found and then fails unexplained (it stops answering, it is another daemon than the one first met, an error nobody named) | **no host** (`unavailable`), said, with "Try again" and "Use this computer directly". Only a probe that finds nothing sends `auto` to the platform |
| the application or the files are refused at start | no host: the refusal screen; remembered |
| a prompt nobody answers (110 s, under the broker's two minutes) | no host: "nobody answered at the tray"; **not** remembered as a refusal, the next start asks again |
| a terminal or the model declined when first asked | the block (the panel) says "icanhaz refused …"; asked again at its next use; not remembered |
| revoked mid-session (the files, or a terminal or the model the daemon had given) | the function stops and says so; **remembered as a refusal**, so the next start shows the refusal screen whether or not the daemon is up |
| a page's grant lapses (an hour at a tray, unless its person chose otherwise) | as revoked |
| the daemon dies mid-session | files: "icanhaz is not answering"; a terminal: "[the host ended this terminal]"; the model: an error |
| the daemon is stopped and started again | eznote: **away for good** ("its connection to icanhaz ended"), though the daemon is there and the grant is good; a page: refused (its grant did not outlive the daemon) |
| the daemon comes back | nothing by itself: the window stays without until "Choose the host again" reloads it |
| a model's provider fails | "The model failed: …"; the session and its grant are kept, nothing asked again |

**Told, not only on request.** While its host is not ready, or a save
has failed, every editor shows **a line over the note that stays**
("Not saved: …", the host's actions, "Copy this note's text"), the tab
keeps its unsaved mark (a failed save no longer leaves a note marked
saved), and the menu's button carries a dot. Closing a tab, closing a
window that really closes, or "Choose the host again" with words the
host did not take **asks first** (the editor's own question, with the
note's text for the clipboard).

**The line drawn** (review 24, F6): a refusal or a revocation is
remembered and never routed around; a daemon that is simply gone at the
next start, with no refusal on record, lands on the platform under
`auto`, said on the host's line. That is his "if no such connection is
available".

No transparent reconnect, on purpose: the daemon forgets every handle of
a dead connection, the files' root and the vault's watch among them.
Mending that under a vault that is being read is work, not a retry.
eznote's link remembers which socket its session was proved on and
answers "away" once the client has dialled another; the daemon's host
also asks, when a file call fails and the grant stands, whether what it
mounted still answers.

**A save is whole or not at all**: a note is written to a hidden file
beside it and renamed over it on the daemon's disk.

## The security statement

What each can do now that it could not before. "Nothing" is true of the
Unix socket only; the page's route runs on a loopback TCP port, and that
is said plainly here and where the page asks to be approved.

**eznote's route (the `0600` socket).**

- **A web page**: nothing. The pipe's commands are granted to eznote's
  windows only (`capabilities/default.json`), as the terminal plugin's
  are; a frame from another origin (an embedded player) has no IPC.
- **eznote's own page** can make a host's calls as the application
  `eznote` (that is the feature) and nothing else of an application's:
  the pipe carries seven interfaces and refuses `applications`,
  `broker`, `components`, `configuration` and `operator`.
- **A hostile note's script in that page** (none should run: the editor
  sanitizes; this is the layer under it). It is held to the window's
  one host by the Rust side: on the daemon it gets no local PTY, on this
  computer nothing of icanhaz, and it names no folder, no kind of files
  and no words for the tray. What it **can still do**:
  - on the daemon, what the window itself can: read and write the notes'
    folder with the token the page holds, and ask for the terminal's or
    the model's grant, which is handed over silently if eznote already
    holds it (a person approved a terminal for eznote once: the shell is
    that daemon's, as the user), else asked at the tray in eznote's
    fixed words;
  - on this computer, what it always could: the local PTY;
  - on either, read and write the vault's folder through Tauri's fs
    plugin, whose scope cannot be taken from a window. On the daemon
    under `auto` that is the same folder; it does mean a files' grant
    revoked at the tray does not stop such a script writing there;
  - write another choice into the page's storage and reload. The next
    page lands whole on the other host (never a mix), the host line says
    which, and if the note is opened again there its script has that
    host. The choice is not held outside the page: that would be the
    next step (a choice kept by the Rust side, changed by a native
    question).
- **A plugin** of the editor's: nothing. It is handed neither the
  transport nor a token.
- **A remote peer**: nothing. No listener is added; `eznote` is not
  allowed to bind from another machine (the tray's switch, off).
- **Another local user**: nothing on this route. The socket is `0600`
  with a uid check on both ends; the key file is `0600` in a `0700`
  directory. **But** see the daemon's own fault below (d).
- **A program of the same user** can read the key and be `eznote`, as
  it can already read the notes and run a shell.

**The page's route (loopback TCP, `127.0.0.1:7777`).** The daemon's
listener, host list and consent are untouched; what is new is that the
demo has its user approve the demo's address under Hosts. What that
approval is worth:

- **(a) Any local program can be the approved origin.** The `Origin`
  header is only refused from another machine; on loopback a program of
  any account sends `Origin: http://localhost:5173` and is that origin
  (`serve.rs`; the client crate ships it as `MuxClient::as_page`). Its
  prompts at the tray then carry the demo's address and any reason it
  writes. So approving the page's address approves **whatever is served
  there and any program on this computer that claims it**: the page
  says so in those words.
- **(b) A pairing secret could be collected and replayed.** The web
  client presents a remembered approval's secret to whatever answers on
  the port, and the secret is per origin, not per daemon. The SDK's
  route therefore stores none and presents none; every grant is asked.
- **(c) An address in a link.** `ws=` is used only for loopback, and
  only after a press that shows it.
- **(d) The name `eznote` can be registered by another account first**,
  through the same port: `applications.register` from an anonymous
  loopback caller goes straight to the tray's prompt, which shows a name
  and a fingerprint. Approved, that account is `eznote` and the real
  one is refused. eznote's waiting screen shows its fingerprint to
  match, and "the name is held by another key" is told from "refused".
- **(e) Whatever holds the port while the tray is down** (host review
  24, HF10). A page that remembered "use icanhaz" would connect to it
  and hand it the note's writes. The demo now remembers, with its
  choice, the identity of the daemon it first met (`pageLink`'s `pin`),
  and uses only a daemon that **proves** that identity:
  - an answerer that names another identity is refused at connect,
    before anything is asked of it (no host, with both identities in
    the words);
  - one that names the same must prove it before a file is mounted,
    read or written. `broker.identity()` is an unsigned answer and a
    squatter copies it, and a page is refused the signed handshake an
    application gets (`applications.hello` answers `not-authorized` to
    a connection with an `Origin`). What a page can have the daemon
    sign is a certificate over a grant it holds, with a clause of the
    page's own in it (`broker.certify`). So the page certifies the grant
    it was just given, for its own origin, for a minute, with a fresh
    nonce in the clause, checks in the page (Web Crypto, Ed25519) that
    the root is signed by the remembered key and carries the nonce, and
    drops the certificate. No key, no proof; an old certificate has
    another nonce;
  - the first daemon met is remembered only after it proved its own
    claim, and is named on the host's line ("(the daemon zh5p9atY…)");
    the tray's refusal of a page it has not met names the daemon
    answering. Meeting another on purpose is the demo's question again
    (`?host=icanhaz`, "Connect to icanhaz"), which forgets the old one.

  **What it does not stop**: a program that holds the port and relays to
  the real daemon while that one runs somewhere else. Its certificate is
  genuine, and nothing a page can see names the connection (the
  application's handshake signs the socket's address pair; there is no
  such call for a page). Consent is then still the real tray's, for the
  real daemon's files, and the relay reads what passes. Closing that
  needs a call for pages signed over the connection, in the daemon. A
  browser without Ed25519 in Web Crypto cannot check and is given no
  daemon (`lacking`, said).
- **A remote peer**: nothing. **A plugin**: nothing.

(a) is the listener's nature and (b), (d) were faults in the daemon as
it stood; both were fixed there this mission by builder E (on Linux a
loopback connection from another account is a stranger; a pairing is a
key the page proves, and no bearer secret is taken or kept). The SDK's
defaults stay as they were all the same: no pairing is asked for or
presented on the page's route, and no terminal unless turned on.

Tests hold what can be shown: a page whose origin is not approved gets
no prompt and no grant (with the host list seeded, since `icanhazd` is
permissive on an empty one and the strict list is the tray's); an
address that is not loopback is refused before a byte goes; a
connection with another key is not `eznote`; the pipe refuses the five
interfaces; a token is refused after its revocation; the mix is refused
by the editor.

## What tests must show

With a real `icanhazd` in a temporary home and the echo model:

- no daemon: the platform's host for everything, nothing asked, and the
  probe's time;
- consent given: a file read and a save, a terminal and a prose action
  all go through the daemon, each asked when first used;
- denied: no host, said; the platform's is not used until chosen;
  remembered; asked again on "Ask again";
- revoked mid-session and the daemon killed mid-session: per the table;
- a mix: refused at `createEditor`;
- icanhaz's source names no application.

## Critique

The attack's findings (`m11-d-attack-findings.md`), each answered.

1. **Taken** (blocker). `auto` never shows the daemon's tree: it
   chooses a daemon only if it serves the notes' folder, asks the files
   of that folder, and passes over a daemon rooted elsewhere (the seeded
   demo tree above all) with a sentence. "Under `auto` the notes are the
   same folder on either host".
2. **Taken** (blocker), by the same rule rather than the finding's own
   fix (an in-app question at start): with the folder the same on
   either host, a start that lands on the other host moves no notes, so
   there is nothing to ask. The host last used is recorded and a start
   that lands on the platform after the daemon says so. Explicit
   `icanhaz` and not there is no host; a refusal is remembered.
3. **Taken** (blocker). The statement is rewritten: "nothing" is said
   of the Unix socket only, and (a) to (d) are said under the page's
   route. In the SDK: no pairing stored or presented; `ws=` loopback
   only and used only after a press; no terminal on the page route
   unless turned on, then jailed; eznote's waiting screen shows its
   fingerprint, and a name held by another key is told from a refusal.
   The two daemon faults are **not fixed here** (the lead's decision):
   `SESSION.md`, with file and line.
4. **Taken.** The page's question and its `not-authorized` sentence say
   that approving the address approves whatever is served there and any
   local program that claims it. The README says to remove the host
   after trying the demo.
5. **Taken.** The daemon tests seed `ICANHAZ_HOSTS`, and give the
   daemon a home of its own rather than `ICANHAZ_DATA_DIR` (with one,
   `icanhazd` keeps its host list in memory and holds no origin to it).
   The strict list with no prompt is the tray's; `icanhazd` is held to
   a seeded list in the tests, and the note says which is which.
6. **Taken.** `Refused` and `Unreachable` out of the web client; the
   table "From what is seen to what is said", with `unavailable`'s
   rows; the budgets; waiting on a person as its own state with the
   platform's button beside it. One limit said under the table: the
   fourth meaning of `not-authorized`.
7. **Taken.** `overHost` takes a function of the host's own files. The
   note lists the options that are the vault's and that the editor
   cannot check; the mix test tries a view over the host and `files`.
8. **Taken: cut.** No `cd` is typed. A terminal starts where the daemon
   starts it; the host's row says so.
9. **Taken.** Read, write, create, delete and watch are asked. The
   daemon's coarse mapping is a line in `SESSION.md`.
10. **Taken.** No transparent reconnect: "the daemon comes back" has its
    row and says nothing happens by itself. A page's grant lapsing has
    its row. The period, measured: at the real tray the card's "expires"
    decides, an hour unless changed (its Grants tab then says "expires
    in 60m"); under a headless daemon's automatic consent it is
    `GRANT_TTL`, ten minutes (`icanhaz grants list`: "lapses in 599s").
    It is asked again by "Choose the host again", not before the lapse.
    "Choose the host again" with unsaved edits asks first and
    offers the note's text.
11. **Taken.** The pipe reads each stream's first bytes and carries a
    host's seven interfaces only; a Rust test tries the other five.
    Tokens are not logged or stored by the SDK or the Rust side.
12. **Taken.** The gate's grep is on source files (`*.rs`, `*.ts`,
    `*.tsx`, `*.wit`, `*.mjs`), not prose or build files; `next.md` is
    worded without the name.
13. **Taken.** Said to the lead, who cut: the remote case (design),
    `browserHost()`, language servers, pairing on the page route, the
    narrowing shots. Files through the daemon are built, on the same
    folder.
14. **Taken, in words.** Link previews under a remote host: said under
    the capability table; off there when the remote case is built.
15. **Taken, in words.** Settings, the version log and the vault's
    identity move with the host when the notes do: "Files, squarely".
16. **Taken.** The measure and the number that fails it are in "As
    built".
17. **Taken.** The choice is made per window for its folder; a folder
    named on the command line is the platform's host.
18. **Taken.** The page's model grant carries `state.tokens < 200000`.
    eznote's does not: its grants are an application's, narrowed at the
    tray like any, and a budget chosen by eznote would be a guess.
19. **Taken**, as the rule for all three: the page route uses no
    pairing.
20. **Taken.** eznote's reasons say "until you revoke it".

## As built

Built as designed above; what differs or was found on the way is said
here.

**Where things are.**

| what | where |
|---|---|
| `EditorHost`, `overHost`, the mix refused, the host's line and word | `markdown-editor/src/lib/editor/host.ts`; the menu's foot in `ui/app-menu.ts`, the row in `extensions/settings-page.ts` |
| `chooseHost`, the choice's store | `icanhaz-sdk/src/choose.ts`, `choice.ts` |
| a daemon as a host (grants per function, the guard on the files) | `icanhaz-sdk/src/daemon-host.ts` |
| the page's route, the relay's transport, the platform's host, the no-host screen | `icanhaz-sdk/src/page.ts`, `relay.ts`, `platform.ts`, `screen.ts` |
| eznote's application, probe, grants and pipe | `eznote/src-tauri/src/icanhaz.rs` (plugin `icanhaz`), `eznote/src/lib/icanhaz.ts` |
| the choice at start | `eznote/src/App.tsx`; the demo's `markdown-editor/src/App.tsx` |
| the gate | `src/scripts/check-icanhaz-sdk.sh` |

**Both shells connect, seen with the real tray.** eznote: the tray asks
to register "eznote" with the key the waiting window shows, then for the
glance, the notes' folder (`/eznote`), a terminal when the note's block
is drawn and the model at the first prose action; its Grants tab lists
them under `eznote`, `editor`, "until revoked", and Hosts lists the
application. The demo: `?host=icanhaz`, the press, the address under
Hosts ("requested access"), approved, the files' question, then the
model's with "tokens so far is below 200000" on its card. Pictures:
`shots-11/D-tray-*`, `D-both-*`, `D-demo-tray-*`, `D-demo-page-*`.

**The terminal half is built.** eznote's and the demo's terminal blocks
run on the daemon's `terminal` capability under an icanhaz host (the
demo's only when turned on in its menu, and jailed). A terminal's
history (item C, `terminal-history.ts`) needs nothing of its own: the
record is a file of the notes, so on this host it is written and read
through the daemon (`.terminal/<id>.log` under the root; a test with a
real daemon holds it). The icanhaz terminal says no working directory,
so a restored block starts in the daemon's home.

**Measured** (this VM, debug builds, `eznote --verbose`, which prints
the line):

| | this computer (Tauri) | icanhaz on this computer |
|---|---|---|
| the probe, no daemon | 1 to 15 ms (the first start 10 to 15) | |
| the probe, a daemon there | | 0 to 4 ms; 29 ms once at a tray |
| the vault of 300 notes opened | 258 to 419 ms | 1.8 to 2.9 s |
| the vault of 2,000 notes opened | 2.1 to 2.6 s | 10.5 to 13.5 s |

The probe does not hold the first paint: without a daemon it is one
`stat`. The files through the daemon cost five to nine times Tauri's:
about 6 ms a note against about 1 ms, each read being three calls, each
a trip through Tauri's IPC and the socket, one after another. **The
number that fails it**: holding a start to three seconds, a vault past
about 300 notes fails on icanhaz (2.9 s at 300; over ten seconds at
2,000), where Tauri holds to about 2,000. Not mended here; what would
mend it is one call that reads a file whole (a daemon change), or the
vault's first read in parallel (the socket carries many streams). The
first meeting's waits on the tray's person are beside this.

**What differs from the design.**

- **The demo on a daemon runs without sharing.** With sharing on (the
  demo's default) and the daemon killed under the page, a typed sentence
  was reported saved and the host heard no failed call: the share's path
  does not surface a failed write. That is the editor's to mend
  (`SESSION.md`); until then the page on a daemon is the plain one.
- **The demo's stand-in shell** (item C) is this browser's host's
  terminal, not an option beside the host: given beside it, the editor
  refused the mix and the page did not open, which is the rule working.
- **A session ended by a revocation reads as a shell's exit** in the
  block (the daemon ends the output; the client is not told why). The
  next block finds the grant refused and says so.
- **The fourth meaning of `not-authorized`** and a wire-version
  mismatch are not told apart (the table says so).
- **The question before words are let go** is the editor's own
  (`askBeforeLosing`, `leaveSafely`), driven by its tests; the SDK's
  dialog that was wired and never driven is gone.
- **eznote's bytes to the daemon travel as JSON arrays** through Tauri's
  IPC (a raw request body would spare large saves the encoding; a TODO).

**Not built** (design only): the remote case (iroh for either shell);
language servers through `process`; link previews turned off under a
remote host; Windows (no Unix socket: the platform's host); a `cwd` for
terminals and a files' grant over a named directory (`next.md`).

**Tests.** `check-icanhaz-sdk.sh` runs: the SDK over fakes (the
chooser, the daemon's host mid-session, the relay, the page route's
words); the SDK against a real `icanhazd` on a page's route (no daemon,
consent given with a sandboxed terminal and no pairing kept, a
terminal's history, a read-only glance, denied, a page not known,
revoked, killed and started again where it stood, started again with
nothing asked between); **eznote's own path** against a real `icanhazd`
(`examples/icanhaz-link.rs` runs the Rust link over a pipe, the app's
`relayTransport` over it: `auto` with the notes served, passed over,
refused, a window that only reads, a socket that never answers, the
daemon started again under the window); eznote's link in Rust (the
probe's ends, the socket's owner and its peer as root, registration and
grants held, a question nobody answers, declined, a name held by another
key, another daemon at the socket, the pipe's filter, a connection that
ended; and what the page cannot say: the notes' grant placed from the
launch's folder, a remembered root that moved, a reading window's
rights, the two kinds a page may name, a stream another window opened,
and the window's host table with each refusal); the page's pin (over a
faked answerer: another identity, a copied identity with no, a forged or
a replayed certificate; against a real daemon: its certificate proves
it, another daemon on the remembered port is not used and is asked
nothing); the editor's host files; and the grep. The counts are the
gate's own output, in the record. What only the real tray shows (its
prompts, its Hosts tab) is in the pictures, not in a test; the editor's
line over the note is tested with a host that goes (a fake), not with a
daemon under a browser.

**The second fix round (host review 24's HF7, HF10, HF11), and what is
still open after it.**

- **Final pass 1**: a daemon remembered as rooted elsewhere was never
  asked again (above, "A remembered root is trusted only while it
  serves the notes"). Fixed, with the pass's two steps as a test in
  Rust and on the page's side; the SDK's generic path had the same
  memory and has the same rule (there a new look each start, since a
  link without a trusted side keeps no glance).
- **A terminal block on a host with terminals off** (the final pass's
  item 9) said the editor's old "1. Install icanhaz … 2. Open this note
  in eznote, or link the host", on a page that was on icanhaz. A host
  may now say why it opens none (`EditorHost.noTerminal`, read only
  when `terminal` is absent; the SDK's `noTerminals` option carries a
  shell's words to it), and the block shows that sentence alone. The
  demo's: "Terminals are off for this page: turn them on in the menu at
  the row's end." A stored record is still shown read-only above it.
  eznote's read-only window keeps the editor's own first line.
- **HF7**: done (see "Who enforces it" and the security statement, which
  says what a note's script can still do). Left: the stored choice is
  the page's, and Tauri's fs scope stays with a window on the daemon.
- **HF10**: done, with a proof and not only a remembered answer (the
  security statement, (e)); a relay to a running daemon is not stopped,
  and that needs the daemon.
- **HF11**: done (see "Where it lives"). The web client's demos and
  four of its browser tests still build an editor; they are named in
  the gate.
- **N4**: done with HF7 (a stream is its window's). **N7, N8, N10**:
  left as they are, a line each in `SESSION.md`.
- The pictures: the two questions before unsaved words are lost were
  driven in the real eznote (`D-eznote-close.sh`: a tab closed, a
  second window closed by its own control, "Close without them" taking
  it away: `D-eznote-close-…`), and the demo's (`D-demo-…`) were taken
  again on this round's tree. The tray's own prompts for eznote
  (`D-both-…`) are from the first round: their words did not change,
  they are now constants in Rust.
- Found on the way and fixed:
  - **the demo said nothing when the daemon died under it.** In a real
    browser every call through the page's transport hung from then on
    (a failed socket's late `close` cleared the next attempt's place,
    which was then never rejected), so the host stayed "ready" and no
    line stood over the note. The tests against a real daemon run in
    Node, whose WebSocket fires `error` and `close` together, and
    passed. Fixed in the web client's `socket()`, tested with sockets
    driven to the browser's order, and seen in `D-demo-daemon-gone-…`;
  - a second `eznote` launch opened nothing in the `plain` and `client`
    title-bar modes (GTK asked off the main thread);
  - the gate builds the editor's `dist` itself.
- Not driven in the app: a script calling the other host's commands
  from a live eznote window (the refusals are Rust tests over the
  window table and the link; the wiring into the commands is read, not
  exercised by a hostile page).
