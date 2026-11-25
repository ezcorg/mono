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

This note is the design. "As built" at its end says what exists.

## The question behind it

He had the tray open and neither the editor's demo nor eznote asked it
for anything. Why, today:

- **eznote** never connects to a daemon. Files are Tauri's, terminals
  its own PTY (`src-tauri/src/terminal.rs`), and it gives the editor no
  `Inference`, so the prose actions are not offered at all.
- **The editor's demo** (`src/typescript/markdown-editor`, port 5173)
  never connects either: its vault is in the browser's storage and it
  has no terminal and no model.
- A page that *does* connect (see "the route we had") would still raise
  no prompt at a tray the first time: the tray's host list is strict, so
  a request from an origin the user has not approved is refused
  unanswered and only recorded for review (`Hosts`, `strict`;
  `broker.rs`).

## Words

- **Host**: where a note's files live and where its programs and models
  run. One of: *the platform's own* (the browser's storage for a page;
  the computer through Tauri for eznote) or *an icanhaz daemon* (on this
  computer, or on another).
- **Shell**: the window the editor is drawn in (the page, eznote's
  webview and its Rust side): the screen, the keyboard, the clipboard,
  opening a link in the browser, fetching a link's preview. Always here,
  never part of a host.
- **Function**: something the editor does through its host: files (with
  watching), terminals, the prose actions' model, and later a language
  server run as a host process.

## The rule: one host for everything

At start **one host is chosen, once**, and every function comes from it
for the life of the window. Nothing is borrowed from another host later:
a function the host refuses, lacks or loses **stops and says so**.

His own reason, from the RFC's note (`gap-analysis-and-platform-rfc.md`):
a browser cannot run processes unless icanhaz grants them, "though then
[…] the editor would likely also require the host filesystem vs.
something browser-native like indexeddb, otherwise it would not make
much sense". A terminal on one machine beside files on another is the
case that makes no sense; one host removes it by construction, and makes
the remote case plain: a local editor on a remote daemon has that
machine's files, shells and models, and says so.

The earlier brief's requirement (a refusal must never fall back silently
to an unscoped local implementation) now follows from the rule and needs
no table of its own.

### Necessary and optional

- **Files are necessary.** A host that cannot give the files (no
  `filesystem` capability shipped, `no-provider`) *lacks* them: it is
  not chosen, the next candidate is, and the editor says why on its host
  line ("icanhaz on this computer was passed over: it serves no files").
  Lacking is a property of the host, found before anything is used.
- **Terminals and the model are optional.** A host without one (no
  inference backend configured; a read-only window) leaves that function
  absent or failing with the host's reason. It is never taken from
  another host.
- **Refusing is not lacking.** A person saying no at the tray (to the
  application, to the files) is an answer. The editor then has **no
  host**: it shows who refused and two buttons, "Ask again" and "Use
  this computer directly" (the page: "Use this browser"). Only that
  press, an explicit act, moves to the platform's host, and it is
  remembered as the choice. A refusal is remembered too, so quitting the
  tray and starting the app again does not quietly land on the platform
  host: the same screen is shown ("icanhaz refused this last time").
  This is `modes.md`'s "never down by itself", for the same reason.

### How the host is chosen

One function, `chooseHost`, in the SDK. Input: the platform's host (a
factory, not yet opened), the icanhaz candidate (how to reach it), and
the **choice**, a per-install value kept by the shell (not in the vault:
the vault's place depends on it):

| choice | what happens at start |
|---|---|
| `auto` (eznote's default) | probe the daemon; reachable and trusted: icanhaz. Not there: the platform's host, as today, nothing asked. Refused: no host (above). |
| `platform` | the platform's host. The daemon is not probed. |
| `icanhaz` | the daemon or nothing: not there is "no host: icanhaz is not answering", with the same two buttons. |

The result is data, shown on the host line and kept for tests:
`{ host: 'icanhaz' | 'platform' | null, why: 'chosen' | 'no-daemon' |
'refused' | 'lacking' | 'unavailable', … }`.

- **A daemon that appears later** changes nothing in a running window
  (as `modes.md`: "the choice does not change until the next start").
  It is looked for at the next start of a window; the host line's menu
  has "Choose the host again", which reloads the window.
- **A user who wants the platform's host though a daemon runs** sets the
  choice to `platform` (the host line's menu, the settings page).
- **The demo's default is `platform`**, eznote's `auto`. A web page
  should not open a socket to the visitor's machine unasked (browsers
  are starting to gate exactly that), and the editor's test suites run
  on machines with a tray. The demo connects when told: `?host=icanhaz`
  (with `&ws=` for another address) or the host line's menu, remembered
  for the origin. eznote is the user's own program and probes a path it
  owns, so it tries by itself, which is what he asked for.

### Who enforces it

Both, each its half.

- **The SDK chooses**: `chooseHost` returns one `EditorHost` or none. It
  never returns parts.
- **The editor refuses a mix**: a new option `host` on `createEditor`
  (and the workspace's editor options). Given a host, the editor takes
  `fs`, `terminal` and `inference` from it; giving any of those three
  beside `host` throws at creation ("the host gives the files, the
  terminals and the model: `terminal` was also given"). A test tries the
  mix and fails. Without `host` the options work as before (existing
  embedders are untouched), which is the only way to mix, and it is the
  embedder writing it down.
- **The editor says which host it is on**: `host.label` and
  `host.state()` on a line at the foot of the app's menu, and on the
  settings page.

## Where it lives

- **`@joinezco/markdown-editor`** gets the interface and the rule:
  `EditorHost` (made of its own interfaces: the files' `VfsInterface`,
  `TerminalHost`, `Inference`), the `host` option, the refusal of a mix,
  the host line. So the integration point is the editor's, as he wrote.
- **`@joinezco/icanhaz-sdk`** (new, `src/typescript/icanhaz-sdk`, beside
  the editor it serves) holds the implementations and the one place that
  decides: `chooseHost`, `icanhazHost` (over a transport),
  `platformHost` (wraps what a shell already has), `browserHost` (the
  browser's storage as a host), the relay transport, the choice's store.
  Both the demo and eznote call it; eznote owns nothing but its Tauri
  glue.
- Not inside the editor's package, for two reasons. The owner's rule in
  the editor's `CLAUDE.md`: "The editor does not know icanhaz. It
  consumes interfaces […] Keep that direction". And the editor is a
  published library: the daemon's client (the wRPC codec, the generated
  bindings, share bundles) would ship to every embedder that never meets
  a daemon.
- **`@joinezco/icanhaz-web` stays the daemon's browser client** (the
  transport, the bindings, `wrpcFilesystem`, `openTerminal`,
  `editorInference`, the LSP and links providers). The SDK imports it;
  nothing is copied. What moves: nothing but two exports added to its
  `lib.ts` (the transport and the three providers were reachable only by
  path).
- **icanhaz names neither eznote nor the editor's hosts.** Nothing under
  `src/apps/icanhaz/` gains "eznote"; the SDK depends on icanhaz, never
  the reverse. A grep in the gate holds it.

### The browser implementations (m123, 3)

Taken in **by composition, not by moving code**. The SDK gets
`browserHost()`: the browser's store (`@joinezco/storage/browser`'s
`browserVfs`) presented as an `EditorHost` with no terminal and no model,
which is all a browser has. The store itself stays in
`@joinezco/storage`: it is a storage backend with users that are not
editors (the vault's tests, the shared worker, the archive import), and
the SDK depending on storage is the right direction; storage depending
on an SDK that depends on the editor would be a cycle. The demo's own
vault opening (a deferred filesystem with a progress bar, device keys,
live sharing) is the demo's and stays there; it is handed to the SDK as
its platform host through `platformHost`. Tauri's are supplied by eznote
the same way (the SDK cannot depend on `@tauri-apps/api`).

## Which function maps to which capability

| function | capability | through icanhaz? | why |
|---|---|---|---|
| files | `filesystem` (real `wasi:filesystem`, jailed under the daemon's root) | yes: they define the host | the vault is the host's directory |
| watching | `watch` | yes | `wrpcFilesystem` already follows outside edits with it |
| the host path of the files | `workspace` | yes | the host line shows it; a native language server needs it |
| terminals | **`terminal`**, not `process` | yes | below |
| prose actions | `inference` | yes | the daemon holds the key; eznote has no model otherwise |
| native language servers | `process` (an image pinned at consent) | mapped, **not wired** this mission | `createWrpcLspProvider` exists; which servers to offer is its own item |
| link previews, opening a URL | none | no: the shell's | no capability fetches the web (`sockets` is declared and elided); a preview reads nothing of the host |
| backlinks, search | none needed | the vault's own index over the host's files | computed in the window from files read through the host |

**`terminal`, not `process`.** The brief names `process`; the daemon's
`process` runs one program the grant pins, with piped stdio and no tty
(built for language servers): no resize, no job control, `isatty` false.
A shell under it would need `guest-chooses-argv` on a shell image, which
is "run anything" under a narrower name. `terminal` is "a shell as you"
in a real PTY, and `@joinezco/icanhaz-web` already drives it.

One gap: a `terminal` session starts in the daemon user's home, and the
interface has no working directory. eznote's own PTY starts in the
note's folder. Under an icanhaz host the SDK sends `cd -- '<root>/<the
note's folder>'` as the session's first input when the workspace
capability gave the root (visible in the terminal, honest about what it
is). A `cwd` in `terminal-request`, shown at consent, is the real fix
and is listed in `next.md`.

**Files, squarely.** Under an icanhaz host the notes are **a directory
under the daemon's root** (`ICANHAZ_ROOT`, else `<data dir>/root`; a
tray started with neither serves a demo tree under the temp directory),
not `~/Documents/eznote`. A filesystem request names a path under that
root and nothing outside it: the root is the operator's, by design. The
SDK asks for the root itself (`/`; an option names another path, and the
web client's own demo asks for `/jail/`). So:

- A user whose daemon is rooted at their notes (`ICANHAZ_ROOT=
  ~/Documents/eznote`) gets the same notes either way, plus consent,
  the model and scoped shells.
- A user with a default tray who approves eznote sees the daemon's
  tree. The consent card's reason says it ("its notes will be this
  daemon's files"), the host line says it with the path, and the menu
  beside it goes back.
- A user who only wanted the model cannot have the daemon's model over
  the computer's own files: that is the mix the rule forbids. Their
  choices are the daemon as host, or `platform` and no model.
- `eznote <folder>` on the command line names a folder on this
  computer: that window is on the platform's host, whatever the choice
  (the host line says "named on the command line").
- What would make the local case natural is a filesystem grant over a
  directory the application names, shown at consent ("eznote: read and
  write ~/Documents/eznote"). A daemon change in the jail, not made
  here; in `next.md`. (Asking for `eznote/` under a root of
  `~/Documents` would land on the same folder, but the folder must
  exist and two prompts come before finding out: not taken.)
- Cost: a read through the daemon is three calls (open, read, drop) on
  a socket against Tauri's one IPC. Measured in "As built".

## How each shell reaches a daemon

One client in TypeScript for both. `@joinezco/icanhaz-web`'s `Transport`
is two methods (`exchange`, `openDuplex`: byte streams, one per call);
everything above it (files, terminals, the model) is shared. The shells
differ only in the transport and in how a grant is asked for.

### A page: the route we had

It never went: `src/apps/icanhaz/web/editor-demo.html` (2026-09-09,
`3eea7fe0`) is the editor in a browser on the daemon's files, and its
browser suite still runs it against a real `icanhazd`. What was missing
is that the *editor's own demo* never used it, and that it only shows
its consent at a tray after a step nobody is told about.

What the daemon offers a web origin today, unchanged by this work:

- **The listener**: WebSocket on `127.0.0.1:7777` (the tray's and
  `icanhazd`'s default; WebTransport on 7778 beside it), accepting
  handshakes that carry an `Origin` (`browsers`, on in the tray).
- **Identity**: the `Origin` header, which the browser sets and page
  script cannot. Only from loopback: an origin claimed from another
  machine is refused (access round 3, E5), since any program can send
  the header.
- **Trust**: the origin must be on the tray's host list. The first
  request from a new origin is `not-authorized`, with no prompt, and the
  origin appears under Hosts as seen; the user approves it there.
- **Consent**: then each grant is asked at the tray, held by the origin,
  for an hour; an approval can be remembered (a pairing secret, kept in
  the origin's IndexedDB), which skips the prompt next time.

What the SDK adds is the missing sentence: on `not-authorized` the page
says "icanhaz does not know this page yet: approve `http://localhost:5173`
under Hosts in the tray, then Ask again". Nothing is loosened at the
daemon.

Not possible today, and said on the host line's menu: a page on `https:`
(a `ws://` socket is mixed content there; the WebTransport listener
needs a certificate the page pins), and a page reaching a daemon on
another machine (E5). The remote route for a page is iroh
(`@joinezco/iroh-web`, the page as a peer the tray approves): design
only.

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
  else searched. Trusted as `modes.md` trusts it: the identity file
  beside it read with its owner and mode checks, the socket's peer
  credentials (this uid) before a byte is sent, then the handshake.
- **Identity**: the name `eznote` and an Ed25519 key made on first use,
  in the app's data directory (`icanhaz/application.key`, `0600`, the
  directory `0700`). The daemon's identity is pinned from
  `identity.pub` at the first proved session and recorded beside the
  key; a daemon answering with another is refused, with the file to
  delete if it was replaced on purpose.
- **A relay, not a second client**: after the handshake the Rust side
  carries byte streams between the webview and the socket (`open`,
  `write`, `end`, `close`, a channel back), nothing else. The webview
  speaks the same wRPC as a page, through a `Transport` over Tauri's
  IPC. `icanhaz-client` gains one method for it, `MuxClient::open_stream`
  (a raw stream on the proved socket).
- **Grants** are asked by the Rust side (`applications.held`, else
  `request-for`), for the subject `editor`, and handed to the webview as
  tokens: an application's grants do not lapse and are found again at
  the next start, so the tray asks once.

Not on Windows (no Unix socket there: the platform's host). A remote
daemon for eznote is `icanhaz-client`'s `iroh` feature behind the same
relay, with the choice naming a locator: design only.

## What is declared, asked and seen

eznote, first start with a tray running (each with a shot of the real
tray in `shots-11/`, named in "As built"):

1. **Registration.** `applications.register("eznote", key, reason)`.
   The tray shows the name and the key's fingerprint. Reason: "eznote,
   the notes app: to keep its notes, terminals and writing help on this
   icanhaz". The window meanwhile shows "Waiting for icanhaz: approve
   eznote in the tray" and the button to use the computer directly.
2. **Files**, at once (necessary): `filesystem` over the daemon's
   root, read, write, create. Reason: "open and save notes; they will be this
   daemon's files, not ~/Documents/eznote". Held by `editor (eznote)`.
3. **Terminals**, the first time a terminal block is drawn: `terminal`
   (the host's shell, not jailed). Reason: "a terminal block in a note".
4. **The model**, the first time a prose action runs: `inference`, any
   configured model. Reason: "writing help in a note (rewrite,
   summarize, continue, ask)". The commands are in the menus from the
   start under an icanhaz host; the first use asks.

After: the tray's Grants tab lists `eznote`, under it `editor`, with
the three grants, each narrowed (`state.tokens < 50000` on the model) or
revoked there; Hosts lists `eznote` with its fingerprint and "Remove".

A page: its origin under Hosts (approved by the user), then the same
three grants held by the origin, asked at the same moments.

## Refused, revoked, gone

| what happens | files | a terminal | a prose action |
|---|---|---|---|
| no daemon at start (`auto`) | the platform's host for everything, as today; nothing asked, nothing said but the host line | | |
| the application or the files are refused at start | no host: the refusal screen (who refused, "Ask again", "Use this computer directly") | | |
| the function's grant is refused | (above) | the block says "icanhaz refused a terminal for eznote; change it in the tray's Grants, then run it again" | the panel says the same for the model |
| revoked mid-session | the next read or save fails; a line over the note: "not saved: icanhaz revoked the files", with "Ask again"; edits stay in the window | the session ends (the daemon closes it); the block says revoked | the stream ends with the error; the panel says revoked |
| the daemon dies mid-session | the same line: "icanhaz is not answering"; the next save retries the same socket | its shell was the daemon's child: it ends, the block says the host went away | the stream ends with an error |
| the daemon comes back | the next call reconnects and proves both keys again; the files' grant is found by `held` | a new block opens a session | the next ask works |
| the next use after a refusal | "Ask again" asks the tray again | running the block again asks again | the next action asks again |

A refusal is never cached past the next explicit act: each "again" is a
new request and a new prompt. Nothing asks in a loop. A registration the
person refused is not asked again until "Ask again" is pressed.

The platform's host steps in for none of these. A window on icanhaz
whose daemon is gone stays without until it is back or the user presses
"Choose the host again".

## The security statement

What each can do now that it could not before:

- **A web page**: nothing at the daemon; its listener, its host list
  and its consent are untouched. The editor's demo now *asks* when told
  to, as any page already could.
- **eznote's own page** can speak as the application `eznote` on its
  proved socket (that is the feature). The relay's commands are granted
  to eznote's windows only (`capabilities/default.json`), as the
  terminal plugin's are; a frame from another origin (an embedded
  player) has no IPC.
- **A plugin** (the editor's): nothing. It is handed neither the
  transport nor a token.
- **A remote peer**: nothing. No listener is added; `eznote` is not
  allowed to bind from another machine (the tray's switch, off).
- **Another local user**: nothing. The socket is `0600` with a uid
  check on both ends; the key file is `0600` in a `0700` directory. A
  program of the *same* user can read the key and be `eznote` at the
  daemon, as it can already read the notes and run a shell.

Tests hold "nothing" where it can be shown: a page whose origin is not
approved gets no prompt and no grant; a connection without eznote's key
is not `eznote`; a token is refused after its revocation; the mix is
refused by the editor.

## What tests must show

With a real `icanhazd` in a temporary directory and the echo model:

- no daemon: the platform's host for everything, nothing asked, and the
  probe's time (it must not hold the first paint);
- consent given: a file read, a terminal and a prose action all go
  through the daemon;
- denied: no host, said; the platform's is not used until chosen; asked
  again on "Ask again";
- revoked mid-session: the next call is refused and said;
- the daemon killed mid-session: per the table; back: reconnects;
- a mix: refused at `createEditor`;
- nothing under `src/apps/icanhaz/` names eznote.

## Critique

(The attacker's findings and the answer to each go here.)

## As built

(Filled as it lands.)
