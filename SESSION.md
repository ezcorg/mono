# Session notes

Faults, gaps and open decisions found in passing and not fixed. Each was
compared with the code on 2026-12-23, but few were reproduced: confirm one
before working on it. Delete an entry when it is dealt with; what was
finished is in the commit history.

## Security and trust

- Anyone who may comment on a share can post a comment under another
  person's name, because the author is only the file name. Comment files
  need binding to the writer's key, as reactions files have.
- Anyone with the `comment` role can rewrite or delete another person's
  comment file; the share checks the folder, not the author.
- Edit and Delete are offered on everyone's comments to anyone who may
  comment. Goes with the entry above: it needs a decision on who may
  moderate.
- A share's admin secret is kept in the clear under `.vault/keys/` unless
  the host gives a `KeyStore`; no host here does (keychain, or a
  non-extractable WebCrypto key).
- eznote's window has the whole vault and a terminal: any script running in
  the page has a shell. The CSP is the only barrier, so narrow the
  capability before user code runs there.
- On the icanhaz host, an eznote window keeps direct file access to its
  vault after the files grant is revoked at the tray. Closing that means
  using eznote's own per-window file commands in place of the fs plugin.
- eznote keeps its choice of host in the page's `localStorage`, so a script
  in the page can change it for the next load. Keeping it on the Rust side
  behind a native question would close that.
- A link preview card's image is fetched by the page itself, so third
  parties see the reader; an optional host-side `linkPreview.image` would
  stop that.
- The icanhaz daemon lets any local client write its components store as
  `local`, so a hostile local process can put code in it.
- A headless daemon with an empty host list lets any peer raise consent
  prompts. Decide whether an empty list should refuse instead.
- A daemon started in a shell that exports `ICANHAZ_ANTHROPIC_API_KEY` can
  spend at once. Decide whether that needs an explicit switch.
- Every grant is a bearer token: whoever holds it can use it from any
  transport. Binding a grant to the principal it was issued to would change
  the whole broker.
- On Windows the daemon has no Unix socket and listens on loopback TCP,
  where every local account can reach what it answers anonymously. Not built
  or tested there.
- The tray's window receives every grant's bearer token as its id. A
  separate handle would keep tokens out of the webview.
- The web client keeps a pairing key for every daemon identity it has met
  and never removes old ones, so a listener that gives a new identity each
  time grows the page's storage.
- The daemon forgets which pairing proofs were used when it restarts, so a
  proof seen just before can be replayed within its thirty seconds.
- With authentication off, any web page that can reach the admin port can
  read and change witmproxy's configuration. Restricting CORS to its own
  origin would close most of it, but may break a remote interface.
- A site can bypass every content filter by leaving out `Content-Type`.
  Decide whether to sniff the body or offer it anyway.
- Error pages and bodies in an encoding witmproxy cannot decode skip content
  filters, and the site controls both.
- A partial response (206) goes to content plugins as if it were the whole
  document.
- A plugin whose component does not load at start is left out with a log
  line and its traffic goes unfiltered, even if it is set to fail closed.
- noshorts serves its helper pages on YouTube's own origin. Plugin pages
  cannot replace them as they are (sandboxed, behind a token); decide
  whether to accept that.

## Sharing and live editing

- With `live.bridge` off, a holder who is not live and the live sharer
  saving the same note at once give a conflict copy beside the note, not a
  merge. Nothing is lost.
- After joining a share from the title bar, its dropdown stays open over the
  note and takes clicks until Escape is pressed.
- A file first named by a fence while live is not added to the share, so
  once live stops the joiner's window on it is read-only and changes no
  longer travel. A share should take in files its notes come to name.
- When the owner's tab closes, its last save can reach the share after a
  holder has become the writer, and the holder then gets a conflict copy.
- In a share, a contributor's typed fence naming an existing file is offered
  to the owner as a "new file", and the owner's rename of a file does not
  update the contributor's embeds of it. Needs a reproduction.
- With one note in two shares, a plain save by a holder of share B is
  refused by share A's log (unknown key), so A's copy lags until the owner
  writes again.
- `replicate` keeps a session until its connection closes, which a
  `MessagePort` does not report in Chromium, so a joiner's short metadata
  connection stays listed.
- Live mode writes two small files per change under `.vault/live/<id>/`
  (some thousands an hour of typing) and never packs them. One appended file
  a session would scale.
- If a shared note's front-matter `id` changes, it silently starts a new
  live document and its peers stop meeting it; nothing says so.
- Someone who opens a share link while the host is on another note does not
  go live until the host returns to that note.
- A suggested fence naming its own note is drawn empty instead of showing
  the note.
- A commenter's empty fence shows the host an empty tinted row, and
  accepting it adds nothing.
- `live.test.ts` "a reader's live note takes no typing" has failed alone:
  keys typed just as a session becomes ready may land in a reader's note.
- On a slow link, a joined note opens empty when it does not arrive in time,
  with no word that it is still coming.
- A suggestion whose new word ends in the same letters as the old is drawn
  split, its ✓/× in the middle of the word. Drawing only; the text is right.
- Starting or stopping live mode while a stroke is being drawn in a doodle
  drops that stroke.
- A peer's caret is drawn one character off while both people type in one
  paragraph, until unsent text is flushed.
- After one of two overlapping suggestions is accepted, the other's
  strike-through may cover a character too many or too few.
- A host calling `editor.commands.setContent` on a live note edits it for
  every peer; only `loadFile`/`close` end the session first. Worth a line in
  the README.
- The status "synced with 1 peer · 1 peer elsewhere in the share" reads as
  two people when it is one.
- In Firefox, typing at the end of a front matter line where a peer's caret
  stands can put the newline after the next characters typed.
- In Firefox, End can put the browser's caret inside a live widget (a
  suggestion, a peer's caret); printable keys are corrected, but Backspace,
  Delete and IME composition there are not.
- The memory and iroh transports can hand `accept` a connection that closed
  while queued, which live mode cannot tell (`Connection` has no `closed`);
  the demo's `ws.ts` drops them.
- A note read live and the same note read from its file differ in attributes
  (link `form`, list `gap`, a trailing empty paragraph), so a live save may
  write some forms differently from the file.
- Leaving a share keeps its copy in the browser and nothing ever removes it.
- A sharer has no "Stop sharing" command.
- When a sharer clears their vault, a joined peer's status keeps saying it
  is synced, then waits for ever; nothing says the share ended.
- A contributor on a joined share is offered "Save as" and "Rename to" names
  the share does not hold: renaming moves the shared note out of what is
  shared, or does nothing and says nothing.
- A fence naming a file the share does not hold is empty on the peer, with
  nothing saying why.
- A contributor creating a note named as one of the sharer's unshared notes
  gets a new, separate note, with nothing saying the names differ in
  meaning.
- A doodle's file cannot be renamed while its note is live; the rename would
  have to go through the note's document and its writer.
- Share state belongs to each editor, so a second tab on a shared note does
  not show it as shared, and sharing there makes a second share. Keep it per
  vault and device, with editors as views of it.
- With sharing on, every note opened without an `id:` is given one by
  autosave. Assign it when the note is shared or goes live, taking care that
  a join cannot race the sharer's assignment.
- A tab made read-only because its note is live in another tab says so once
  in the status line; after the next key or click nothing explains why it
  takes no typing.
- When a live share is taken over by another editor of the same device in
  the same turn as `editor.destroy()`, the two sides had no live connection
  for 12 s in about half the runs of the `sharing.test.ts` harness. The demo
  page recovers in seconds. Cause unknown.
- When a terminal names its fence during live sharing, that counts as this
  person's own edit. Whether it should affect what a share covers has not
  been examined.
- With live sharing on, a file write that fails (the daemon killed, say) may
  not be reported: `persistence.unsaved()` was false six seconds after
  typing. Needs a reproduction first; text could be lost silently.
- If two live peers name the same unnamed terminal fence at the same moment,
  one of them loses its shell and leaves an orphaned history record.
- `sync.summary` costs about 2.5 KB to say "nothing changed"; comparing a
  root digest first would cost a few hundred bytes.
- Synced objects travel in 1 MiB chunks but are held whole in memory on both
  sides, which will hurt with big attachments.
- A deleted file's versions stay in the vault for good: nothing purges them.
- IndexedDB has no change event across contexts: a second store over one
  vault (no SharedWorker) does not hear the first's writes. A
  BroadcastChannel per vault could carry them.
- An import into the OPFS cut short leaves part of the archive, and the next
  import refuses the vault as not empty; Clear vault first.

## The editor

- Typing a file's bare name in the title bar offers "Create new file" above
  the existing file of that name in a folder.
- The file tree, links and comments panel keys (⌘⇧E, ⌘⇧L, ⌘⇧M) are not
  settings, and two of them clash with Firefox's developer tools.
- A web page in image syntax (`![](https://example.com/page)`) shows as a
  broken image; a link card would be kinder.
- In a fold's first block, the caret can move onto a line that is cut off,
  and the fold does not open.
- A host cannot turn off the window frame around code blocks except by CSS;
  an option such as `codeblock.chrome: 'plain'` would do it.
- The gutter menu acts on top-level blocks only: for a fence inside a list,
  Fold, Comment and Delete apply to the whole list.
- A numbered item's continuation indented by four spaces is written back
  with three, so editing a note changes lines nobody touched.
- Typing ```` ```ts ```` and Enter does not make a `ts` block: the field
  opens at the third backtick and Enter takes "Create new file". A language
  typed in full should win.
- A tight outer item with a loose nested list may be written back with an
  extra blank line after it. Needs a round-trip test.
- What a note that embeds itself (`![[sharing]]` in `sharing.md`) shows has
  never been checked.
- Accessibility: a comment thread opened from the keyboard cannot be reached
  by Tab from the note.
- Every tab opened in a workspace keeps its editor, so memory grows with the
  number of tabs shown.
- After a click on the hidden front matter's handle, the keys typed next
  went to the title bar's field instead of the front matter.
- A note whose only block is a `ts` fence starts the TypeScript worker at
  launch in eznote with no click, because the note's focus at mount lands in
  the fence.
- In Firefox, a code block's late file read may move the note's caret while
  the reader works elsewhere (seen once with the link popover open).
- Emphasis inside an image's or embed's alt text (`![A *b*](url)`) is lost
  on save, as the alt is plain text.
- The Apple Music, Loom and Figma players were never tried against the real
  services.
- Two caret keys in one event-loop turn: the second is handled before the
  first's native move reaches ProseMirror, so a very fast repeat can skip a
  link card.
- Editing the text of a line whose player is loaded reloads the player.
- In the peer demo, the callout kind menu opened by `/callout` at a note's
  end once appeared over the heading instead of at the caret.
- Tab out of the palette's field leaves its dropdown open.
- Opening a comment reply as a file depends on `loadFile`'s promise settling
  on the load's own tick; one tick later, the note's reload takes the
  reply's text. The race is not understood.
- Reloading or closing the page while saves are queued can lose them:
  `pagehide` starts the write but the page cannot wait for it.
- In the demo, after typing in a table made at a paragraph's end, a click in
  another paragraph once left the selection in the cell, and End did
  nothing.
- A schema cannot give an enum's option its own label, so the palette shows
  `storage.backend` as "Opfs" and "Indexeddb".
- A `ts` fence in a vault with a `tsconfig.json` makes the TypeScript server
  load the whole configured project (316 MiB against 103).
- `ts` fences in notes show false errors under `console` and the like: the
  markdown editor has no way to pass the TypeScript lib files, and eznote
  ships none.
- In a read-only note the selection menu's button is drawn but the note
  takes the press.
- After a comment is posted from a selection, the selection stays drawn over
  the commented words until the next click.
- Whether macOS's smart dashes respect `typography.emDash` and inline code
  in WebKit is unchecked; try it on a Mac.
- A player written as `![](url)` has no pointer way back to its card (Escape
  or Backspace only).
- In a workspace the outline was seen marking the wrong section (the sixth
  heading at the note's top, or one off screen after a wheel scroll). Needs
  a reproduction in eznote's layout.
- Tabbing into the tab's field opens its list, which stays drawn over the
  note after Tab or Shift+Tab moves the focus on and blocks clicks on the
  first heading.
- At 1440px the note's column starts at a different x with comments, without
  them and in a note with a doodle, though a fixed column was the rule.
- An editor made with `toolbar: false` and side panels has no button for the
  side panel, only the key and `toggleSidePanel`.
- A side panel opened as a drawer in a narrow pane is not a focus trap, and
  its content does not follow its button in the Tab order.
- Renaming a doodle's file from the file tree or the palette moves the file
  but not the fence that names it, so the note then writes a copy under the
  old name. The vault rewrites links only (`doodles` in vault/src/parse.ts).
- The doodle's radio groups are one Tab stop per radio and have no arrow
  keys, unlike the ARIA pattern; README.md:367 documents every tool as a Tab
  stop on purpose.
- ⇧⌘B makes bold, never a quote, because bold also binds `Mod-B` and
  prosemirror-keymap tries a Shift-held letter without Shift. Making the
  quote's key a setting bound ahead of the marks would fix it.
- Pressing a tab's field puts the caret in the name instead of selecting it,
  so typing lands in the middle of the name. An address bar selects all on
  the first press.
- Each editor of a workspace keeps its own `Config` over the same files. A
  write made straight through one editor's settings reaches the others only
  by the file watch, so not at all in a vault opened with `watch: false`.
- With the file tree open, the tree steps sideways between a note's tab and
  a code file's, because only a note's row has centring spacers.
- Reading `WorkspacePane.editor` before the pane has shown a tab creates its
  first editor, so asking for a key has a side effect. Nothing breaks today.
- A window left with its side panel hidden opens with it shown, then hides
  it once the settings are read. The tabs avoid this with
  `WorkspaceOptions.tabsPlacement`; the panel has no such option.
- A font list in `editor.font` that differs from a named one only by a space
  or a quote shows as "Custom" on the settings page.
- On a settings page set to "Everywhere", a switch whose value a more
  particular scope holds goes back by itself when pressed. The row explains
  it, but it is odd to see.
- In a comment composer taller than its max-height, scrolled up from its
  end, a line of the text passes under the button at the field's corner.
- White text on the accent colour is 2.9:1 in dark and 3.4:1 in light, under
  the 4.5:1 for small text. Fixing it needs a darker accent or another ink,
  a design decision.
- Keys typed in the first frame or two after pressing a comment's reply
  field are lost, because the field becomes an editor only after the press.
- An arrow key pressed while the search list is still filling is lost, so
  the first row may be chosen instead of the second.
- There is no print style sheet: a printed note includes the toolbar, panels
  and other chrome.
- After switching back to an earlier tab, the "+" in a pane's bar comes to
  rest at one of two places 43px apart, from run to run.
- The settings file's completion list shows a small empty box at its right:
  codemirror-json-schema's `getPropertyCompletions`
  (`src/features/completion.ts:375`) sets `info` even for an empty
  description. The fix is `info: this.renderInfo(description)`, in the
  submodule's own repository.

## eznote, ezfilter and the tray

- eznote has no Export, Import or Clear vault: nothing turns the commands
  on, and its file system has no `rmdir`.
- On Windows, eznote's command-line refusals print nowhere: the release
  binary has no console and needs `AttachConsole`.
- ezfilter ships the font `Amanojaku.otf` with no licence anywhere: get one
  or replace it.
- Both Tauri apps pin the 2.10 stack (`tauri-runtime`, `wry`). Moving to
  2.12, crates and npm together, also moves tao, wry, muda and tray-icon,
  about 110 lock lines; it was tried as a lock update only and never built.
- In eznote on WebKitGTK, the gutter mark of the block after a terminal can
  be missing on a note's first open, because the terminal grows without a
  transaction that would place the gutter again.
- eznote's window hides on close and the app stays resident. The page is
  told of no real quit, so a quit can end it in the middle of a write.
- eznote's macOS window-button position was worked out by arithmetic and has
  never been seen on a Mac.
- Opening a vault through the daemon costs about 6 ms a note (three calls a
  read, one after another), against 1 ms through Tauri, so 2,000 notes take
  over ten seconds. A call that reads a whole file, or a parallel first
  walk, would cut it.
- A files grant narrowed at the tray makes eznote ask again at every start.
  The demo's host choice sits in `localStorage`, where another server on
  that port could set it. The SDK bundles the daemon client (about 15 KB
  gzipped) even where no daemon is met; a dynamic import would drop it.
- In eznote, a note that is a relative symlink cannot be renamed or deleted:
  Tauri's file scope refuses its path.

## icanhaz

- An application's grant lasts until revoked whatever lifetime the human
  picks, because the consent answer does not say whether the lifetime was
  chosen.
- A component importing a package's type-only `types` interface is refused
  as "not a capability interface", though such an import grants nothing. The
  scaffold for a new package produces that shape.
- After an upgrade, components shipped by older versions stay in the store
  and are still served, and a grant naming one by hash keeps running the old
  code.
- A request that names no provider is approved without fixing which
  component will run: the default provider is looked up at each call.
- When a rubric changes, the old version's stored answers are deleted only
  for holders that call again; the others' rows stay until the quota.
- A component that calls `gate-inference.admit` and then
  `providers.complete` counts each call twice against `state.calls`. The
  shipped component does not.
- `Scope` can be built without parsing, so its canonical form is enforced
  where scopes enter and by the membrane, not by the type.
- The scope renderer prints the parsed expression and tokenises it again.
  Rendering from the syntax tree would drop the second tokenizer and cover
  string escapes.
- A client cannot tell "my registration was removed" from "another daemon is
  at this address", because the refusal is not signed.
- A grant's call and byte counters are saved only when an inference call
  settles or its row is rewritten, so a restart can give back spent budget
  for other capabilities.
- Forgetting a pairing keeps the approval's budget account, so approving the
  same scope again continues from the old counters. Nothing sweeps old
  accounts.
- The output limit is one number per provider, so models with different
  limits are all held to it.
- `ezcap::bind` refuses some argument shapes that `ezcap::shape` declares
  bindable (optional lists of non-strings, maps of such lists). It fails
  closed, but a clause over them can never admit.
- A handler served over the in-memory transport is never told that its
  caller gave up. Watching for the dropped duplex would do.
- A guest trap drops every handle on its shared chain, other grants'
  included, so one holder who can make the component trap can close
  everyone's open files there. A store per grant would contain it.
- `broker.revoke` has no result in the WIT, so a caller sees a revocation
  that did not persist only as a failed call. A `result` would say it.
- An application connected over iroh cannot provide an interface: the daemon
  does not open streams to it.
- A completion cut by a revocation just ends, so the client cannot tell it
  from a broken stream without asking what it holds. An error frame first
  would say it.
- When a caller gives up on a component's call, the guest keeps running to
  its own end, a silent model request included. Only the daemon's own
  handlers stop at a reset. The component has no deadline of its own either.
- When the daemon's store does not open it runs with a temporary identity
  but leaves the old `identity.pub`, so local clients fail with a pin
  mismatch. Deleting the file is not obviously safe: another daemon may own
  the directory, and clients read a missing file as "removed".
- When a scope or a revocation refuses a component call, the client sees a
  failed call, not the function's own error, so it cannot tell a refusal
  from any other failure.
- If the model answers nothing for a whole batch, those items stay
  unfiltered for ten minutes. An empty batch could be marked for a shorter
  time than one skipped item.
- The command line cannot remove an application; only the tray can. It needs
  a confirmation step first.
- The provider's stop reason is dropped, so annotate guesses from token
  counts whether a reply was cut off.
- Annotate set up from the command line may store every field's default,
  `model` included; the tray then calls the default model "its `model`
  setting". Either store only what was given or compare with the default.
- `component-info` does not carry whether a component is shipped, so the
  command line names a shipped component only when its own build ships the
  same bytes. Adding a field changes the WIT the browser stubs are made
  from.
- A consent request whose caller has gone stays listed until it lapses, and
  approving it issues a grant to nobody. Withdraw it when the caller's
  connection closes, with a guard that removes it if the future is dropped.
- The broker answers `not-authorized` for four different things: an origin
  not on the host list, a name held by another key, an unknown token, and
  consent limited to one application. A client can tell them apart only by
  what it was doing.
- The Rust client turns a daemon's refusal into text, so a caller cannot
  match on why it was refused. `Refused` could carry the denial itself.
- In one test `icanhazd` did not exit within a minute of SIGTERM while an
  application's session was attached. Needs a reproduction.
- A prompt nobody answers in two minutes is reported as "user rejected", as
  if a person had said no. Telling them apart needs a new case in the WIT.
- A child process that ignores the end of its input and prints nothing
  outlives a caller that vanished, until its grant ends.
- A `future` parameter cut short leaves the guest waiting until its store
  ends. No shipped interface takes one.
- Interfaces match by semver-compatible version, so an application declaring
  `foo:bar/x@1.0.0` also stops a stored component from serving `@1.2.0`, and
  the reverse.
- A backend stored in the tray replaces the environment's of the same name
  entirely, so a stored `anthropic` without a key hides
  `ICANHAZ_ANTHROPIC_API_KEY`. Falling back to the environment's key must
  not send it to a different base URL.
- Annotate, embed and gated inference run with `jailed: true` granted,
  though the sandboxed shell it names does not exist yet: the wording says
  so now, the grant is unchanged. Refusing it is the owner's decision
  (`src/apps/icanhaz/docs/next.md`, "A sandboxed shell").

## witmproxy and its plugins

- If the daemon is down when witmproxy starts, registration happens inside
  the first later call, under that call's deadline. A slow human answer can
  then raise a second prompt.
- If the icanhaz daemon witmproxy started dies, witmproxy does not restart
  it. A supervised restart that pins the new daemon is missing.
- A witmproxy running as root cannot trust another user's `identity.pub`,
  and there is no flag naming the expected owner, only
  `--plugins-icanhaz-pin`.
- Some transactions hold SQLite's write lock across several awaits. If their
  caller is not polled for seconds, every other write waits, and may hit the
  busy timeout.
- Under load, a lookup of stored answers can wait behind annotate calls
  still at the model, pass witmproxy's two-second allowance, and be shown as
  "icanhaz is not reachable". Where it queues is not known.
- Plugin storage is lost when witmproxy restarts, and a reader cannot tell
  "never written" from "lost".
- An annotate call over 64 items is refused whole, so each plugin must cap
  its own batches. witmproxy could split them.
- Plugin storage has no listing or prefix delete, so a plugin cannot drop
  keys of an old version, and they count against its quota for good.
- A plugin cannot ask which rubric is in force, so decisions it stored
  outlive a rubric change until it next asks about a new item.
- Two responses filtered at once can lose one's entries in ytfilter's review
  list. An atomic append in plugin storage would fix it.
- A response rewritten by a content plugin reaches the browser only when the
  whole body has been read, so slow pages show nothing until the end.
- The databases use rollback journalling, so many writes at once can outlast
  the 5 s busy timeout. WAL would help, but changes the files on disk.
- Native crashes at exit, each seen once: a test binary (SIGSEGV after all
  tests passed) and `witm plugin list` ("double free or corruption" after
  its list). A library's teardown racing the exit is suspected.
- A daemon started by witmproxy may need more than the 30 s allowed on a
  busy machine, because it compiles all shipped components first.
- A plugin's number setting has no declared range, so `witm plugin
  configure` accepts values the plugin documents as invalid.
- `witm run --plugins-icanhaz child --plugins-icanhaz-consent surface`
  killed with SIGTERM was seen three times to leave its `icanhazd` running,
  holding port 7779, though the child is meant to exit when its stdin
  closes. Needs a reproduction.
- A plugin built for another plugin WIT is named at start and not loaded,
  but its database row and its grants and configuration at icanhaz stay
  until `witm plugin remove` or a reinstall.
- ytfilter's default `deadline-ms` of 1,500 delays every feed page by up to
  about 1.9 s, while a first batch takes about twelve seconds, so the wait
  buys nothing on a first load. Decide on a default of 0, or on no wait when
  nothing was asked.
- When the annotate grant's own clause refuses a call, the page reads "the
  model's replies could not be used" instead of "refused" or "budget spent",
  because the component router fails the invocation. The router would have
  to answer with annotate's own `denied` error.

## Builds, tests and CI

- AGENTS.md prefers `expect()` over `unwrap()`, but the workspace lints deny
  both outside tests. One of the two should change.
- The editor's Firefox suite does not gate CI. Failures on 2026-12-23, of
  the ten files run: `codeblock.test.ts` "takes what is typed; ArrowDown on
  its last line…" and "copies and cuts from inside CodeMirror";
  `code-tabs.test.ts` "keeps the caret out of hidden blocks" and the same
  "inside a list item"; `front-matter.test.ts` "opens by ↑ from the first
  line…". The caret cases may be a real fault: ArrowUp into a tab group does
  not focus the shown block. (`FIREFOX_BIN` names the Firefox to run.)
- Firefox: in the demo's test.md a paragraph near the top grows by about 100
  px just after scrolling to the end, so the page jumps.
- codeblock's `src/e2e/editor.spec.ts` fails 7 cases on Playwright's Chrome
  (`CHROME_PATH`) and passes on google-chrome; untriaged (the test or the
  browser).
- `CEL_CXX_FFI_SKIP_BUILD=1 cargo check --workspace --all-targets` skips
  cel-cpp's Bazel build; worth a line in the README or justfile.
- `cel-cxx` builds with Bazel, which needs a bash NixOS does not have at
  `/bin/bash`; the flake's dev shell could export `BAZEL_SH`.
- CI rebuilds icanhaz's committed wasm fixtures without `build-wasm.sh
  --check`, so a stale committed fixture is never reported. Checking needs
  an exact toolchain version in rust-toolchain.toml first, or every Rust
  release would fail it.
- `comments-3-acc-4-menus` fails about every other run in Firefox on a
  loaded machine: the chevron pressed right after its card is looked at
  opens no menu within 3 s.
- A whole Chromium run of the markdown-editor suite on a busy machine fails
  a dozen or more cases that pass when their files are run alone, nearly all
  by timeout. Rerun the files named before believing a failure.
- No browser test covers the daemon dying under a page; the fix is tested
  only with sockets driven by hand. The suite in `icanhaz/web` starts a
  daemon and could kill one.
- No browser test connects to the daemon over WebTransport; only a Rust
  client does.
- The daemon's limit of eight streams for an unknown caller and its
  ten-second handshake deadline have no tests.
- `build-wasm.sh` fails in a worktree placed inside another checkout,
  because cargo finds the outer workspace. An empty `[workspace]` in each
  guest would fix it, except that `annotate` inherits lints from the root.
- `a_short_lease_fails_closed_and_a_returning_daemon_reconciles` failed once
  on a loaded machine; the cause is not known.
- `cargo deny` still reports advisories whose fixes need an incompatible
  upgrade: `libsqlite3-sys` 0.30 (RUSTSEC-2026-0459, wants 0.39), `rsa` 0.9,
  `quick-xml` 0.37 and 0.38, `crypto-bigint` 0.5, `curve25519-dalek` 4; and,
  reached only by the end-to-end tests, `cookie` 0.16 and `openssl` 0.10.75
  (its fix moves `openssl-src` to OpenSSL 4.1, which SQLCipher would link).
  About sixteen more are for unmaintained crates.
- `cargo deny check bans` fails: `witmproxy` can be published but has six
  path dependencies with no version.
- `comment-margin.test.ts` "edits a comment where its text stands" fails
  every time on this machine, before and after the last changes: the bubble
  is 10px taller while it is edited. Not traced.
- Running witmproxy's `lib` and `lib --features remote` test binaries side
  by side once gave one of them an empty wasm file ("unexpected
  end-of-file"). They share fixtures under `target/`; which test writes them
  was not looked up.
- `scenarios/accept-tabs-2.scenario.mjs:1204` still marks a scenario `open`
  that was reported to pass. Run it, then drop the marker.
