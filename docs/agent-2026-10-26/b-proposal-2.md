# Front matter, proposal B2: the properties as quiet text

**The design.** The front matter has no node view. It is the node it already
is (`content: 'text*'`, `code: true`): one plain ProseMirror text block, the
YAML itself, set in the note's own face a step smaller than the body, with no
surface, border, glyph or field. Everything else is decoration. At rest (the
caret is elsewhere) the YAML is hidden and a widget shows one muted line
above the title, the way the head of a printed note would:
`TAGS design, editor · DATE 2026-10-26 · DRAFT true · RELATED Other note`.
Keys are in small caps, values are in ink, a link is in the link colour, and
`id` is left out. When the caret moves in, the line opens into the YAML as
written. Keys, dashes and quotes are muted, the `id:` line is fainter still,
and `[[links]]` are in the link colour. You edit it with the editor's own
caret, keys and undo, because it is the editor's own text. When the caret
leaves, the line closes again. There is no second editor to keep in step,
no header and no menu of its own: getting in is moving the caret up, and
getting out is moving it down.

| | light | dark |
|---|---|---|
| (a) at rest, 1400 | ![](shots/b2-rest-light-1400.png) | ![](shots/b2-rest-dark-1400.png) |
| (a) at rest, 1000 | ![](shots/b2-rest-light-1000.png) | ![](shots/b2-rest-dark-1000.png) |
| (b) editing, caret in `title`, 1400 | ![](shots/b2-editing-light-1400.png) | ![](shots/b2-editing-dark-1400.png) |
| (b) editing, 1000 | ![](shots/b2-editing-light-1000.png) | ![](shots/b2-editing-dark-1000.png) |
| (c) empty, just made, 1400 | ![](shots/b2-empty-light-1400.png) | ![](shots/b2-empty-dark-1400.png) |
| (c) empty, 1000 | ![](shots/b2-empty-light-1000.png) | ![](shots/b2-empty-dark-1000.png) |
| (d) no front matter, 1400 | ![](shots/b2-none-light-1400.png) | ![](shots/b2-none-dark-1400.png) |
| (d) no front matter, 1000 | ![](shots/b2-none-light-1000.png) | ![](shots/b2-none-dark-1000.png) |
| a line that is not YAML | ![](shots/b2-invalid-light-1400.png) | |

## How each constraint is met

- **Byte for byte:** the YAML is the node's text, and the serializer is
  unchanged. Nothing reformats it, and decorations never touch the document.
- **YAML a person would write:** edits are typing, so the result is what
  was typed. The only text the editor writes itself is an indent or a
  `- ` after Enter (see below), and `ensureId`'s `id: …` line, as today.
- **`id:`, `ensure`, the slash command, the `---` prompt, the gutter menu,
  "Edit properties":** all unchanged. They are commands and plugins on the
  node, and none of them depends on the node view. In the prototype,
  `ensure` and `assignId` pass the existing tests.
- **Keyboard in and out:** ArrowUp from the first line goes in (the current
  shortcut). ArrowDown past the last line and ArrowRight at the end are
  ProseMirror's own moves. Escape moves the caret to the start of the body.
  A throwaway browser test with real keys passed in the prototype: in, Enter
  and typing, out, Escape, ⌘Z.
- **Settings in `EditorSettingsSchema`:** see the settings section below.
  The current `readKept`/`writeKept` localStorage fallback is dropped.
- **Vault:** `frontMatterOf`, `titleOf` and link parsing read the file, and
  the file is unchanged.
- **Chrome rules:** there is no chrome, only the note's face
  (`--ezco-mde-font`, `--ezco-mde-text-xs`). Colours come only from
  `--ezco-mde-fg` with opacity, `--ezco-mde-link-color` and
  `--ezco-mde-danger`. There is no colour literal, so dark mode follows by
  itself.

## At rest, on entry, while editing, on exit

- **At rest:** the line shows every top-level property, in the order
  written, except `id`, and except `title` when the first heading says the
  same thing. Lists are joined with commas, quotes are taken off, and a
  `[[link]]` shows its name. With 0 properties, or only `id`, nothing shows
  and the block has no height. You still reach it by ArrowUp, the gutter's
  `---`, or "Edit properties". With 1 property the line is one pair. With 6
  it is one line that ends in an ellipsis at the column's edge. The line is
  at 70% opacity and full on hover. A click opens the YAML, and a click on a
  link follows it.
- **On entry:** the YAML replaces the line and the title moves down. The
  caret lands at the end of the YAML (ArrowUp, a click, a command), or
  where it was sent.
- **While editing:** the block is plain text. An empty block shows the
  placeholder `key: value`. A line that cannot be YAML gets a wavy
  underline in the danger colour and a tooltip saying "kept as written". It
  is never blocked, fixed or rewritten.
- **On exit:** the block closes to the line again. The text is already in
  the document, so there is nothing to commit.

## Keyboard

| Key | Where | Does |
|---|---|---|
| ↑ | first line of the body | into the YAML, at its end |
| ↑ ↓ ← → | in the YAML | move as in text; ↓ on the last line, or → at the end, leaves |
| Esc | in the YAML | caret to the start of the body |
| Enter | in the YAML | new line that keeps the indent and a list's `- `; after `key:` with nothing after it, starts `  - ` |
| ⌘/Ctrl-Enter | on a `[[link]]` | follows it (`wikilink.follow`) |
| Backspace | in an empty block | removes the front matter |
| ⌘Z / ⇧⌘Z | anywhere | the note's own history; the YAML's edits are in it |
| `---` + Enter, `/front matter` | first line | as today: makes the block and opens it |

## How an edit is written back

It is written verbatim. These three examples come from the prototype's
test:

    tags:            Enter, b       tags:
      - a            ─────────▶       - a
                                      - b

    draft: true      Enter at the   draft: true
    related: "[[X]]" end of draft,  status: done
                     "status: done" related: "[[X]]"

    (empty block)    "tags", ":",   tags:
                     Enter, "a"       - a

A wikilink typed as a value must be quoted (`related: "[[X]]"`): unquoted,
`[[X]]` is a YAML list nested in a list. A `[[` completion should write the
quotes (see below).

## Settings

- `frontMatter.collapsed` (kept, default `true`): close to the line when
  the caret leaves; off, the YAML always shows.
- `frontMatter.summary`: `"properties"` (default), `"count"`
  (`6 properties`), or `"none"` (nothing at rest, for people who want
  nothing above the title).
- `frontMatter.quiet` (default `["id"]`): keys left out of the resting
  line and drawn faint when open.

## What to build

**Stays in `front-matter.ts`:** the node spec, the `close` attribute,
markdown-it parsing and serializing, the commands, the caret plugin, the
ArrowUp shortcut, `DashesPrompt`, `ensureId`/`ensureBlock`, `documentId`
and `topLevelKeys`.

**Goes:** `addNodeView` (the CodeMirror and its two-way sync, about 250
lines), `frontMatterHead` (about 215), the kept choice, the codeblock
imports, and about 80 lines of header styles. The gutter menu's "Collapse
when not editing" becomes the setting's switch.

**Comes:** the decoration plugin (`front-matter-prose.ts` in the
prototype, about 150 lines, mapped rather than rebuilt on each
transaction), about 60 lines of styles, a resting line that is reachable
by keyboard (a focusable widget that Enter opens), and a test that
measures both states and drives the keys. `summarize` is replaced by the
resting line's `propertiesOf`.

## Risks and open questions

- **Not YAML-aware:** the line check catches a forgotten colon, but not a
  bad indent or an unclosed quote. A real parse means a dependency (`yaml`,
  loaded only while the block is open). `vite.config.ts` already names
  `yaml` in `optimizeDeps.include`, but it does not resolve.
- **No highlighting:** nested maps and block scalars (`|`) show as plain
  text with only the key muted. That is fine for properties, but less
  helpful than a YAML highlighter for heavy YAML.
- **The title jumps** by the YAML's height on entry and exit. One answer is
  to animate the height; another is to accept it as the cue.
- **Hidden text:** select-all, copy and find still see the hidden YAML. That
  is probably right (it is the note's text), but worth a decision.
- **Spellcheck** is off in the block, set as a node decoration attribute.
- **Show the line at rest, or show nothing?** The brief says "nothing shown
  until wanted"; a printed note shows its head. The default is the line,
  and `summary: "none"` gives nothing.
- **`[[` completion in a value** (it would reuse the wikilink menu and
  write the quotes), and typed values (dates as dates, booleans as a
  check) are left as TODOs. Text first.
