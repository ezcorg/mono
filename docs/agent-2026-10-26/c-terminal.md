# C. A working terminal in eznote

Stream C (Claude Opus 5.5, as a subagent of the lead), worktree
`wip/c-terminal`.

## Problem

The terminal block lived in icanhaz-web (`terminal-block.ts`, a Tiptap
atom node of its own chrome, mounting xterm.js on the daemon's PTY). eznote
had no terminal at all: no PTY on its Tauri side, and the editor knew
nothing of terminals. A ```` ```terminal ```` fence in a note opened later
read as a plain code block (the old node only rendered terminals inserted
in the session), and nothing offered a terminal where a code block is made.

## Approach

### The interface (markdown-editor)

The editor takes a `terminal` host option (`TerminalHost`, in
`extensions/terminal.ts`, documented in the README's "Terminal" section and
the option's JSDoc):

```ts
terminal: { open(opts: { cols: number; rows: number; cwd?: string }): Promise<TerminalHandle> }

interface TerminalHandle {
    onOutput(cb: (bytes: Uint8Array) => void): void
    write(data: string): void
    resize(cols: number, rows: number): void
    onExit(cb: (code: number) => void): void
    close(): void
}
```

`TerminalHandle` is icanhaz-web's interface unchanged, moved into the
editor. `cwd` is the note's folder as a path in the editor's filesystem
(`/` at the top); the host maps it.

### A terminal is a code block

A ```` ```terminal ```` fence is an `ezcodeBlock` with language
`terminal`, not a node of its own. So the window, the tab, "+", ×, being
part of a group with adjacent fences (code-runs/code-tabs), folding,
copying and the Markdown all come for free, and the fence is parsed back on
load with no new parse rule: markdown-it already reads it as a fence of
that language, and the serializer writes exactly what was read, the body
included (the body is the block's text, kept in CodeMirror and never
shown). Only the node view differs (`codeblock.ts`): `data-terminal` on
the `.cm-editor`, its scroller hidden, and a `.ezco-mde-terminal` box
appended after it, into which `mountTerminal` draws xterm.js. The hidden
code never keeps the focus (a `focus` listener on the content forwards it
to xterm; `setSelection`/`selectNode` too), so the caret arriving by the
arrows, the toolbar's ArrowDown or a tab press means the shell.

- The field holds no file (`ToolbarHost.fileless`, new in codeblock): no
  file search, no Save/Create/Open/Import/Delete, only the host's commands
  and Settings.
- The tab: the field shows the language for an unnamed block, so it reads
  "terminal"; codeblock's icon lookup gained `.terminal` → ``
  (`EXTRA_ICONS` in `toolbar-core.ts`), so the state icon and the group's
  tab both show the terminal glyph.
- The "Terminal" slash command (after "Code block") inserts the fence,
  kept apart from a group above it as "Code block" is.
- The empty fence's dropdown: codeblock's `CodeblockConfig` gained
  `commands` (passed to `ToolbarHost.commands`, which only the editor's
  palette used before). The node view offers "Terminal" only while the
  fence is empty and unnamed. `HostCommand.lead` (new, opt-in) puts a
  command the query begins first, so `term` + Enter takes it rather than
  "Create new file "term"". Opt-in so the palette's commands do not
  jump above files they share letters with.
- xterm: loaded on first use with its CSS (`import()`, as KaTeX is), its
  font the code's (computed from the hidden content), 16 rows fixed
  (`TERMINAL_ROWS`), columns from the width (fit addon's
  `proposeDimensions`, on a `ResizeObserver`, a frame late so the observer
  does not loop). Theme from the variables, resolved through a probe
  element (xterm takes colours, not `var()`): background `--cm-background`,
  foreground `--ezco-mde-fg`, cursor `--cm-caret`, selection
  `--cm-selection`; read again when `setThemeEffect` reaches the block. No
  colour literal in the editor.
- Refusal: without the option (the demo), or in an editor that only shows,
  the box holds "No terminal here" in the chrome font at 13px, muted; the
  fence still round-trips. A rejected `open` shows its message there.

### eznote's PTY (Tauri)

`src-tauri/src/terminal.rs`, an inlined plugin `terminal` with four
commands: `open(cols, rows, cwd?, output: Channel, exit: Channel) -> id`,
`write(id, data)`, `resize(id, cols, rows)`, `close(id)`. `portable-pty`
(`openpty`, `CommandBuilder::new_default_prog()`, run as a login shell
with a `-` argv0) behind the desktop-only `cfg`, as the global shortcut
is. The shell is the passwd entry's (`getpwuid` through `nix` under
`cfg(unix)`; on macOS that is Directory Services, Terminal.app's choice),
then `$SHELL` if `/etc/shells` lists it, then portable-pty's own. Not
`$SHELL` first: started from a dev environment, the app inherits that
environment's `$SHELL` (here the Nix dev shell's bash, without readline:
the first version's prompt showed `\[ \]` and arrows printed `^[[A`). A
dev server's variables (`npm_*`, `PNPM_*`, `NODE_PATH`, `NODE_ENV`,
`INIT_CWD`, `IN_NIX_SHELL`) are removed from the shell's environment.
Blocking reads on a thread to the channel as raw bytes; writes on
`spawn_blocking` (a paste into a program not reading would otherwise
block a runtime worker); a waiter thread sends the exit code after the
last output (or 500 ms).

Sessions live in a table in managed state, each with the label of the
webview that opened it; a dropped session kills its shell. They are
dropped on `close`, when their webview **starts loading a page** (the
plugin's `on_page_load`: a reload, a dev server's full reload), when its
window is destroyed, and on app exit. The first version relied on
`Channel::send` failing after a reload; it does not (in tauri 2.10 it
fails only when `webview.eval` does, and a reloaded webview still
exists), and a reviewer counted some 270 live shells in an app reloaded
by HMR. The page also closes its own sessions on `pagehide`. Frontend side
`src/lib/terminal.ts`: keeps output that arrives before the block
listens, and serializes writes (one `invoke` in flight; keys typed
meanwhile go with the next) because async commands may run out of order.

**Security posture.** The shell runs as the app's user with the app's
environment plus `TERM=xterm-256color`, `COLORTERM=truecolor`,
`TERM_PROGRAM=eznote`; never as another user. The program is always the
user's login shell, never one the page names; the page picks only the size
and the directory (a non-directory falls back to home). The plugin's
commands are gated by their own permissions (build.rs declares them via
`InlinedPlugin`, `terminal:default` grants all four) and only
`capabilities/default.json` (the main window, the app's own origin) grants
them. A shell can do anything the user can, so nothing more is gated: the
gate is that only the app's own frontend reaches it.

### Hosts

- eznote: `terminal: tauriTerminal(base)`, the notes folder as the root of
  `cwd`.
- icanhaz-web: its node (`terminal-block.ts`) is gone; `icanhazTerminal(conn)`
  (in `terminal-host.ts`, renamed from `xterm-view.ts`; it ignores `cwd`,
  the daemon starting the shell in the host user's home) is the handle factory over `openTerminal` for the editor's option.
  `mountXterm`, `createTerminalBlock`, `createXtermTerminalBlock`,
  `icanhazTerminalBlock` and the `./terminal-block` export are removed (no
  one in the repo used them); `terminal-demo.html` uses the editor's
  `mountTerminal`, and its broken `openTerminal` import from `wrpc.ts` now
  comes from `terminal.ts`. Its direct `@xterm/*` dependencies are dropped.

## Alternatives weighed

- **Channels, not events, for output.** A channel belongs to the `open`
  call that made it: one block's bytes reach only that block, in order,
  as raw bytes rather than a JSON array, and a send fails once the page has
  gone, which is when the session is killed. Events are broadcast by name
  and JSON-encoded; every block would filter every other's output.
- **A node of its own vs a code block.** A separate atom node (icanhaz's)
  would need its own copy of the bar, tabs, grouping, folding and
  serialization, and would not join a group with fences (runs are of
  `ezcodeBlock`s). A code block of language `terminal` gets them all; the
  price is that a terminal carries a hidden CodeMirror (cheap) and a body
  nobody sees.
- **Where xterm lives.** In the editor, lazily imported: the block draws
  it, so the theme and the window are the editor's to get right, and every
  host gets the same terminal. The alternative (the host injects a
  `mount`, as icanhaz did) left each host to theme and size it and made
  the chrome rules unenforceable. Weighed and not taken: a canvas/WebGL
  renderer addon (the DOM renderer is fine at 16 rows and keeps the text
  in the DOM for tests), `xterm-addon-attach` (it wants a WebSocket),
  hterm (heavier, less maintained).
- **Why not keep the block in icanhaz-web.** eznote cannot depend on
  icanhaz-web (the daemon client) to draw a terminal of its own PTY, and
  the block is editor chrome. icanhaz keeps what is icanhaz's: the
  consent-gated session.
- **Tauri plugin vs app commands.** An inlined plugin gives the commands
  their own permission identifiers that the capability names explicitly;
  plain app commands are callable by every window without an app manifest.

## Out of scope

icanhaz's consent flow (unchanged: `openTerminal` still asks the broker),
sharing a terminal between windows or people, scrollback persistence (a
note opened again starts a fresh shell; a node view rebuilt, e.g. by the
document being replaced, restarts its shell), resizing the terminal's
height, restarting an exited shell, an ANSI palette from the code theme.
A job the shell leaves in the background keeps its reader thread (blocked
in `read`) alive until the job ends (a TODO in `terminal.rs`).
The fence's info words after `terminal` (icanhaz once wrote
```` ```terminal zsh ````) are dropped as for every fence.

## Verified

- **eznote on display :1** (`tauri dev` under systemd): `/term`, Enter
  (the slash menu showed "Terminal"), `echo hello` typed with
  `xdotool type`, Enter: the echo on screen, the tab "terminal" with its
  icon (`shots/c-eznote-terminal.png`, light, 50%). Then "+", `term` in the
  new fence's dropdown ("Terminal" first), Enter, `echo second`, dark mode
  (`shots/c-eznote-terminal-dark.png`): two terminal tabs in one window,
  rethemed. `exit` printed `logout` (a login shell) and `[exited]`. The app
  restarted: the note reopened with both fences drawn as terminals, each a
  fresh shell, and the file on disk read ```` ```terminal ```` twice.
- **After the review's fix**, the app restarted (its leaked shells went
  with it): two terminals on screen, two `-bash` children; four full page
  reloads (Vite's, by touching `index.html`) and three HMR updates later,
  still two (new pids on the same `pts/0`, `pts/1` after each reload). The
  prompt is the login shell's (`[root@nixos:~/Documents/eznote]#`, no
  `\[ \]`), and Up recalls `echo hello` (readline). The two eznote shots
  were taken again then.
- `cargo test`: the session table (closed by id, twice; a webview's
  sessions ended on its page load and only its; one held by a command in
  flight ending when let go; all on exit) and the dev-tooling variables.
- `terminal.test.ts` also asserts the resize (a narrowed window: fewer
  columns, 16 rows) and the exit (`[exited with 3]` drawn), and that a
  terminal's field offers only Settings.
- **The demo's refusal**, light and dark, alone and in a group with a
  `ts` fence (`shots/c-demo-refusal-{light,dark}.png`).
- **The block in the browser test** with an echoing fake handle, light and
  dark (`shots/c-test-terminal-{light,dark}.png`).
- `terminal.test.ts` (8 cases, fake echoing handle): the fence parses to
  the block, xterm mounted where the code was (scroller hidden, box
  measured), the tab reads "terminal" with the icon, the session opened at
  the terminal's size, output sent before listening reaches the screen,
  typed keys reach the handle and the echo the screen, the body kept
  verbatim, the round trip exact, the slash command (after "Code block",
  focus in xterm), the field dropdown (offered when empty, first once
  `term` is typed, not offered for a fence with code), the tab in a group,
  the session closed when the block goes, and the refusal (text, chrome
  font, 13px) with the fence kept. `visible.test.ts` covers the terminal's
  icon, tab, notice and screen; `toolbar-core.test.ts` covers `lead`.
- Gates: editor `typecheck`, `build`; eznote `build`; icanhaz-web's
  dependency build and `typecheck`; `cargo fmt --check`, `cargo clippy
  --all-targets -D warnings`, `cargo check` in eznote's src-tauri; codeblock's
  unit and browser projects; the shared-surface suites (`layout`,
  `list-alignment`, `codeblock`, `comment-margin`, `rail`, `nav-layout`,
  `code-tabs`) and the whole `pnpm test:run`: 516 of 516 after the review's
  fixes. Before them, 513 of 514 passed twice; the one
  failure differs per run (a code-tabs caret case once, a front-matter
  opacity mid-transition once), each passing alone (SESSION.md).

## Untested

- macOS (the maintainer's platform): the Rust is portable (no Linux-only
  API; portable-pty's default program is the same on macOS), but nothing
  was built or run there. Windows builds in principle (ConPTY), untried.
- icanhaz-web's terminal against a live daemon (typecheck only).
- Large output throughput, a paste of megabytes, a shell that leaves a job
  holding the tty after exit (the exit is sent after 500 ms regardless).
