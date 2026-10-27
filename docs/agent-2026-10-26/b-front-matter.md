# Front matter: the YAML as the note's own text (stream B, as built)

This note records the design that was decided and built on `wip/b-design-2`.
It replaces both proposals: [B1, a properties table](b-proposal-1.md) (on
`wip/b-design-1`) and [B2, quiet text](b-proposal-2.md). Each proposal note
is left as it was.

## The design

There is one editing surface. The front matter is the node it always was,
a plain text block of the note (`content: 'text*'`, `code: true`), and it
no longer has a node view. The YAML is edited with the note's own caret,
keys and undo. Everything about how it looks is decoration
(`extensions/front-matter-view.ts`), and no decoration changes a character.

- **At rest** (the caret is elsewhere), the YAML is hidden. One muted line
  above the title, in the chrome face at 13px, shows the properties'
  values: `related Other note · tags design, editor · date 2026-10-26 ·
  draft true`.
  - Keys are muted labels and values are in ink.
  - A list is joined with commas, and `true`/`false` show as the words.
  - A link shows as its name in the link colour, and a press on it follows
    the link.
  - Keys listed in `frontMatter.quiet` are left out (default `["id"]`).
  - `title` is left out when the note's first heading says the same thing.
  - Properties holding a link come first, so a link stays visible however
    narrow the column; the rest keep the order written.
  - The line is cut off with an ellipsis after one line, and its `title`
    (and `aria-label`) holds the whole of it.
  - When nothing is left to show, nothing shows at all: the block has zero
    height and the title stands where it would without front matter.
- **Open** (the caret inside), the YAML is drawn in the code face
  (`--cm-font-family`) at 13px, with no surface, border or line numbers.
  - Keys, dashes, quotes and comments are muted, and the quiet keys' lines
    are fainter still.
  - `[[links]]` are in the link colour. On every line but the caret's they
    show only the link's name; the brackets, the target before an alias,
    and the quotes are hidden.
  - A line that the `yaml` parser rejects gets a wavy underline in the
    danger colour, and hovering it shows "Not valid YAML, kept as written:
    …". The parser is used only to say where the problem is, never to
    rewrite anything.

| | before (main) | after |
|---|---|---|
| at rest, light 1400 | ![](shots/b-before-rest-light-1400.png) | ![](shots/b-after-rest-light-1400.png) |
| at rest, dark 1000 | ![](shots/b-before-rest-dark-1000.png) | ![](shots/b-after-rest-dark-1000.png) |
| caret in `title`, light 1400 | ![](shots/b-before-editing-light-1400.png) | ![](shots/b-after-editing-light-1400.png) |
| caret in `title`, dark 1000 | ![](shots/b-before-editing-dark-1000.png) | ![](shots/b-after-editing-dark-1000.png) |
| just made, empty, light 1000 | ![](shots/b-before-empty-light-1000.png) | ![](shots/b-after-empty-light-1000.png) |
| no front matter, dark 1400 | ![](shots/b-before-none-dark-1400.png) | ![](shots/b-after-none-dark-1400.png) |
| 8 properties at 1000: links first, cut to one line | | ![](shots/b-after-long-light-1000.png) |

Every state is in `shots/` in both modes and at both widths:
`b-<before|after>-<rest|editing|empty|none>-<light|dark>-<1400|1000>.png`.

## Keys

| Key | Where | Does |
|---|---|---|
| ↑ | first line of the body | moves the caret into the YAML, at its end |
| Tab, then Enter or Space | from the note, to the resting line | opens the YAML (Escape on the line returns the focus to the note) |
| press | the resting line | opens the YAML; a press on a link follows it |
| ↓ past the last line, → at the end | YAML | moves the caret out to the body; the YAML closes |
| Escape | YAML | moves the caret to the start of the body |
| Enter | YAML | starts a new line that keeps the indent and a list's `- `; after a bare `key:`, indents by two (a map follows, or a list once `- ` is typed); on an empty `  - ` entry, removes the dash (ends the list) |
| `[[` | YAML | the wikilink menu; the chosen link is written as `"[[Other note]]"` when it starts a value or a list entry, and after a quote already typed it is closed with the same quote |
| ⌘/Ctrl-Enter, ⌘/Ctrl-click | on a link in the YAML | follows it |
| Backspace | empty block | removes the front matter |
| ⌘Z | anywhere | the note's own undo (the YAML's edits are part of it) |

Enter ending a list on an empty entry goes slightly past the brief. Without
it, the only way out of a list is Backspacing over the dash. Lists in the
body behave the same way, so it is the expected key.

The `---` prompt, the slash command, `ensure`, `assignId`, the gutter's
`---` glyph and its menu are unchanged. That menu has "Edit properties"
(which now just places the caret), "Add property", "Collapse when not
editing" (the setting's switch) and Delete.

## Settings (`EditorSettingsSchema`)

- `frontMatter.collapsed`: kept, default `true`. Close the YAML to its
  line when the caret is elsewhere.
- `frontMatter.summary`: `'properties' | 'count' | 'none'`, default
  `'properties'`. **The default is a question for the maintainer.**
- `frontMatter.quiet`: a string list, default `['id']`.

The localStorage fallback (`readKept`/`writeKept`) is gone. An editor
without settings (`settings: false`) uses the editor's own defaults, and
the "Collapse" switch then works for that editor's life only: the drawing
reads the extension's `autoCollapse`, which the settings keep in sync when
there are any.

## What changed in the code

- `front-matter.ts`: removed the CodeMirror node view and its two-way sync,
  the header panel, its dropdown and the kept choice (about 470 lines).
  What remains is the node, its syntax, the commands, the caret plugin,
  the ↑ shortcut, the `---` prompt, `ensure` and `assignId`.
- `front-matter-view.ts` (new): the decorations, the resting line and the
  typing keys. Decorations are plugin state, rebuilt only when the YAML,
  the open state, the caret's line, the settings or the first heading
  change.
- `wikilink.ts`: the `[[` menu also opens in the front matter and writes
  quoted text there, not a node. ⌘/Ctrl-Enter also follows a link in the
  front matter's text.
- `ui/suggestion-menu.ts`: `suggestionMenuOpen(view)`, so the front
  matter's Enter and Escape give way to a standing menu. Its keys run
  before the wikilink menu's.
- `yaml` is now a dependency of markdown-editor, which also clears Vite's
  "Failed to resolve dependency: yaml".
- `styles.ts`: the old header styles (about 80 lines) are replaced by
  about 90 lines for the two states.

## Gates

- `front-matter.test.ts`: 33 tests, all passing. They drive real keys and
  measure:
  - the resting line's text and height for 0, 1 and 6 properties, with
    `id` and `title` left out;
  - opening by ↑, by a press, and by Tab then Enter; closing by ↓ and by
    Escape;
  - Enter's indent and dash, including ending a list;
  - the muting, and links drawn as their names off the caret's line;
  - the invalid-line underline;
  - `summary` set to count and to none, and `quiet`;
  - an 8-property line at 1000 wide (one line, cut, links first, whole in
    `title`), a front matter of only `id` (no line, zero height), settings
    read after the note (drawn again), and `settings: false` (the fold's
    switch still works);
  - `[[` completion writing the quotes (as a value, in a list, after a
    typed quote);
  - ⌘-Enter and the resting line's link following;
  - a byte-for-byte round trip of comments, flow and block lists, quoted
    strings, `|` and `>-` blocks, a nested map and anchors;
  - the existing `ensure`, `assignId`, `---`, slash, gutter and Backspace
    cases.
- `visible.test.ts` checks the resting line, its key and its value.
- `pnpm test:run` passes: 54 files, 517 tests. The vault's suite passes
  (8 files, 90 tests). `pnpm typecheck` and `pnpm build` are clean.

## Known costs

- **No YAML highlighting** beyond the muting. Strings, numbers and dates
  are all in ink.
- **The browser's find still finds the hidden YAML** at rest, and so do
  select-all and copy. That seems right, since it is the note's text, but
  it is worth knowing.
- **The title moves by the YAML's height** when the YAML opens and closes.
  It is not animated, by decision. The move only follows your own key or press, the
  caret has to be where you type at once, and an animated height under a
  caret drags the text you are reading. A reader who minds can turn
  `frontMatter.collapsed` off.
- **← at the start of the body does not go in.** The caret plugin moves a
  caret that was not sent on purpose back to the body; only ↑ and a press
  are on purpose. This is unchanged from before.
- **Tab reaches the resting line only where the note does not take Tab
  itself.** In a list item, Tab indents instead.

## Open questions

- The default for `frontMatter.summary`: values (as built), a count, or
  nothing. B1's author, reviewing this build, would pick `count`.
- Should the `[[` completion also be offered for keys the vault uses?
  That needs an index of keys, which the vault does not have yet.
- Should `id` be protected from editing, since changing it breaks links
  to the note? It is editable now, and only drawn faint.
