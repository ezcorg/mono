# Session notes

Incidental findings, deferred (see AGENTS.md).

## markdown-editor

- At 1000px the demo's note column runs to the window's right edge with
  no padding: code windows, embed cards and the PDF frame touch it.
- The browser's PDF viewer names a vault PDF by its URL in its toolbar
  (`pdf;base64,J…` for the `data:` URL, a uuid for a blob). Cosmetic.
- A loaded player keeps its accent focus ring after a mouse press when
  the focus is moved to it by script (`:focus-visible` heuristics);
  only seen with synthetic clicks.
- `![](https://example.com/page)` (a non-image URL in image syntax) is
  still an `<img>` that fails: a quiet link card would be kinder.
- Round trips that still rewrite a note (seen in review, not this
  stream's): a table's delimiter row `| - |` comes back `| --- |`, and a
  hard break written as two trailing spaces comes back as `\` + newline.
- Link previews (stream E) draw their own card between blocks with their
  own own-line rule; rich-embeds' `addOwnLineCase` is the shared seam
  (one rule, no provider URL with both cards, kept across edits above).

- A fold's head is cut to one line, but the caret can still be moved onto
  a hidden second line of it (End, or typing past the wrap); nothing opens
  the fold then. Code editors have the same edge, but a "caret on a cut
  line opens the fold" rule would be kinder.
- Folding an image or embed block clamps it to one line height (a strip).
  Rare; a summary line for non-text heads would be better.
- A callout's block menu offers seven kinds and "Other kind…"; the full
  thirteen would make the menu too tall. If menus gain scrolling or
  submenus, list them all.
- The demo's `editor.commands.setContent` scrolls `.mac-body` to the
  bottom (pre-existing); screenshot snippets reset `scrollTop`.
- The code-block window chrome has no switch: a host that wants plain
  blocks (the code host, say, already keeps its gutter layout) has only
  CSS to turn it off. A `codeblock: { chrome: 'window' | 'plain' }` option
  would be the honest way. TODO.
- The resting file icon in the editor's own toolbar (⌘P) is coloured by
  the file type (Seti's blue for Markdown): loud in a muted title bar.
  Unset `.ezco-mde-toolbar .cm-toolbar-state-icon { color }` if it grates.
- Tests that open a menu at the page's top left should park the pointer
  first (`context-menu.test.ts` does): rows take focus on `mouseenter`,
  and a pointer left there by an earlier test moves the selection under
  the arrow keys.
- The tab strip reveals the active tab twice after a refresh (a frame
  later and 80ms later), because the field grows after the first pass
  (its name arrives, the close button lays out) and a resize observer on
  it did not reliably fire within the same turn. A single well-timed
  trigger would be better.

- The gutter and its block menu (`block-actions.ts`, `resolveActiveBlock`)
  know top-level blocks only: for a fence inside a list item the glyph,
  Fold, Comment and Delete are the list's. A nested group folds through
  `foldBlock(pos)` and its own tab bar, not from the gutter.
- The serializer normalises a list item's continuation indent to the
  marker's width (`1. ` is three spaces): a note indented with four
  spaces under `1.` is written back with three. Lists "round-trip as
  written" for their markers; not for that indent.

## codeblock

- The light syntax palette lives in codeblock's VS Code theme
  (`themes/vscode.ts`), so it changes the standalone code editor too; the
  dark palette is untouched. A host wanting VS Code's light colours back
  overrides the `--cm-*` variables.
- The "compact" toolbar layout pads icons `1ch` on the left-aligned side;
  with the Propo icon font that gap is now a real `1ch` rather than a
  near-touch. Untested against any host.
- The front matter's resting line is reached by Tab only where the note
  does not take Tab (a list item indents instead); a key of its own
  (or ↑ only) may be wanted. ← at the body's start does not enter the
  YAML (the caret plugin sends an unasked caret back to the body).
- A note written with CRLF line endings comes back LF: markdown-it's
  `normalize` rewrites the whole note's line endings on parse (front
  matter included), so a CRLF file is not round-tripped byte for byte.
  Pre-existing.

## terminal (stream C)

- `code-tabs.test.ts` logs "ResizeObserver loop completed with undelivered
  notifications" as an unhandled error (before the terminal work too);
  vitest still passes the file.
- Its "keeps the caret out of a hidden nested block" case failed once under
  the whole suite and passes alone: likely load-dependent timing.
- `activateCodeTab`'s focus frame ran after the editor was destroyed
  (`nodeDOM` of a null `docView`); guarded with `view.isDestroyed`.
- `wasCreatedEmpty` in codeblock.ts is true for any empty unnamed fence
  read from a file (```` ```ts\n``` ````), so loading such a note focuses
  that fence's toolbar and opens its dropdown.
- icanhaz-web's `terminal-demo.html` imported `openTerminal` from
  `wrpc.ts`, which does not export it (fixed in passing).
- eznote under Xvfb here needs `WEBKIT_DISABLE_DMABUF_RENDERER=1`,
  `WEBKIT_DISABLE_COMPOSITING_MODE=1`, `LIBGL_ALWAYS_SOFTWARE=1` and
  `__EGL_VENDOR_LIBRARY_FILENAMES` pointing at Mesa's `50_mesa.json`
  (else WebKit aborts on EGL), and `~/.config/user-dirs.dirs` naming
  `XDG_DOCUMENTS_DIR` (else `documentDir()` fails and the window stays
  blank, with nothing in the log).
- (Corrected.) The terminal's prompt showed literal `\[`/`\]`: not the
  environment but eznote's choice of shell. portable-pty's default program
  prefers `$SHELL`, which under `dev` is the Nix dev shell's bash, built
  without readline (no line editing, arrows printing `^[[A`). It now runs
  the passwd entry's shell (`getpwuid` through `nix`), `$SHELL` only as a
  fallback when `/etc/shells` lists it (here even the dev shell's bash is
  listed, so the list alone would not have caught it).
- `@tauri-apps/api` 2.11 against the `tauri` 2.10 crate: `tauri dev` warns
  of mismatched versions (the pin in Cargo.toml).
- The terminal's ANSI palette is xterm's default; its blue is dim on the
  dark surface.
- `front-matter.test.ts`'s "is a header until the caret goes in" case
  failed once under the whole suite (opacity 0.63, mid-transition, against
  < 0.6) and passes alone: the same load-dependent timing.
- Fence round-trip losses, for every fence (not the terminal's doing):
  words after the info string's first are dropped (```` ```terminal zsh ````
  → ```` ```terminal ````, ```` ```ts title ```` → ```` ```ts ````); an empty
  fence in a list item or a quote gains a blank line; `~~~` fences are
  written as ```` ``` ````.

## Link previews (stream E)

- Text inside an autolink used to be escaped on save (`<https://x/a_b>`
  became `<https://x/a\_b>`, a different address); fixed in `text.ts`,
  but notes saved before the fix may hold the escaped form.
- The demo's "Live Markdown output" panel keeps a light background in
  dark mode with light text: unreadable (see `shots/e-hidden-*-dark.png`).
- Playwright's Chromium here does not trust the sandbox's TLS-intercepting
  CA (Node does): anything a shot loads from the web fails unless the
  browser runs with `--ignore-certificate-errors` (a wrapper in `tmp/`).
- A card's image is fetched by the page/webview itself; a host-side image
  proxy (data URL in the preview) would make the host the only thing
  that talks to third parties.
