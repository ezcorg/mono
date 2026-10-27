# Stream B, proposal 1: properties as a table

## The design

A note's properties are **one quiet line at rest** ("6 properties", 13px
chrome type, muted, above the title) and, once entered, **a table drawn
on the note itself**: no window, no bar, no glyph. It has a row per
top-level key, the key in the chrome's type, the value in the note's face
and drawn as its type (text, a number or date, chips for a list, a
checkbox, a link for `"[[…]]"`). A row holding the caret gets the menu-row
tint, one empty "Add a property" row closes the table, and a line of keys
under it shows only while the focus is inside. The YAML stays the node's
text, byte for byte. An edit rewrites only the lines of the property it
touched, in the style that property was written in. The source (the YAML
as code, on the code surface, with no toolbar) is one key away (⌘/) and
one Escape back. Leaving the table folds it back to the line.

| | light | dark |
|---|---|---|
| (a) at rest | ![](shots/b1-rest-light-1400.png) | ![](shots/b1-rest-dark-1400.png) |
| (b) editing `title` | ![](shots/b1-edit-light-1400.png) | ![](shots/b1-edit-dark-1400.png) |
| (c) empty, just made | ![](shots/b1-empty-light-1400.png) | ![](shots/b1-empty-dark-1400.png) |
| (d) source (⌘/) | ![](shots/b1-source-light-1400.png) | ![](shots/b1-source-dark-1400.png) |

The 1000px shots (`b1-<state>-<light|dark>-1000.png`) are in `shots/` too:
the table keeps its 7.5rem key column and the values wrap.

## How each constraint is met

- **Byte-identical when untouched**: the node is still `content: 'text*'`
  holding the YAML. The table only reads it, and the serializer is
  unchanged.
- **Edits read as hand-written**: only the edited property's lines are
  replaced, keeping its quotes, flow or block list and indent (examples
  below).
- **`id:`, `assignId`, `ensure`**: unchanged (they edit the text). The `id`
  row is drawn muted.
- **`---` prompt, slash command, "Edit properties", gutter menu**: the
  same commands. `setSelection` into the node now focuses a row (pos 0 the
  first, else the last), not CodeMirror.
- **Keyboard entry and exit**: ↑ from the note's first line lands in the
  last row. Esc or ↓ past the last row puts the caret at the start of the
  body.
- **Settings**: `frontMatter.collapsed` stays. One new enum (below). The
  `readKept` localStorage fallback goes.
- **Vault**: untouched. `frontMatterOf`, `titleOf` and link parsing read
  the file, and the file does not change.
- **Chrome rules**: keys, the line, hints and chips use
  `--ezco-mde-chrome-font` at 13px; values use `--ezco-mde-font`. Colours
  come only from `--ezco-mde-context-menu-*`, `--ezco-mde-accent` and
  `--ezco-mde-link-color`, so dark mode needs no rules of its own.

## States

- **At rest**: "N properties" (or "No properties"). It brightens on hover,
  and a press opens the table at its first row.
- **On entry**: the table, the caret in a value (the last row from ↑, the
  first from the line, the gutter or the slash command). From `---` or
  the slash command the caret is in "Add a property".
- **While editing**: the row with the caret is tinted. A link shows
  `[[Survey methods]]` while the caret is in it and "Survey methods" as a
  link otherwise. Under the table: `↵ next · ⌘/ YAML · Esc done`.
- **On exit**: folded back to the line (or left open if
  `frontMatter.collapsed` is off).

## Keyboard

| Where | Key | Does |
|---|---|---|
| note, first line | ↑ | into the table, last row |
| any row | ↑ / ↓ | previous / next row (↓ past the last row: out to the body) |
| any row | Esc | out to the body |
| any row | ⌘/ | the source, caret at that row's line (proposed; prototype: start) |
| any row | ⌘Z / ⇧⌘Z | the note's undo / redo |
| value | ↵ | done with this value; focus to "Add a property" |
| value, empty | ⌫ | to its key (proposed) |
| key | ⌫ when empty | removes the row (as an empty list item goes) |
| key | edit + leave | renames the key on its line |
| "Add a property" | type, then Tab, `:` or ↵ | writes `name:` and moves to its value |
| "Add a property", empty | ⌫ | with no rows: the block goes; else to the row above |
| list value | ↵ or `,` | the text becomes a chip; ⌫ in the empty input drops the last chip |
| checkbox | Space | toggles `true`/`false` |
| link | ⌘↵ | follows it (proposed) |
| source | Esc | back to the table (a second Esc goes to the body) |

## Types and write-back

Types come from the value as written, never from the key name. They are
`true`/`false` (unquoted) for a checkbox; a number (unquoted); an
ISO date or date-time (unquoted) for a date; a flow `[a, b]` or a
block `- a` list for chips; a quoted or plain `[[…]]` (YAML needs the
quotes) for a link; anything else on one line for text. A value spanning
lines that is not a list (a map, a `|` block, anchors) is "complex": it is
shown read-only as "N lines", and ↵ on it opens the source at that line.
Comments and blank lines are kept because they are never rewritten. The
build would read with the `yaml` package's CST (`parseDocument`, node
ranges; the workspace already has it through `@joinezco/config`) rather
than the prototype's line scan. A plain string that would read back as
something else (`: `, ` #`, a leading `[`, `true`, a number) gets double
quotes. A quoted one keeps its quote character.

The prototype produced these through real keys (Playwright; ↑ in, End,
typing, ↵, Space, Tab, Esc):

```yaml
# before                         # after
title: Field notes               title: "Field notes: day two"
tags:                            tags:
  - hydrology                      - hydrology
  - fieldwork                      - fieldwork
published: false                   - rivers
                                 published: true
                                 status: in review
```

and these through its write functions:

```yaml
tags: [hydrology, draft]    →    tags: [hydrology, draft, rivers]   # flow stays flow
related: '[[Survey]]'       →    related: '[[Survey plan]]'         # quote kept
```

## Settings

- `frontMatter.collapsed` (exists, default `true`): fold to the line when
  not editing.
- `frontMatter.opensAs`: `'table' | 'source'` (default `'table'`), for a
  reader who would rather always type YAML. This is the "one way" with a
  door for the people who live in YAML, not a second mode to maintain: the
  source view is needed anyway.

## Building it

- **Stays in `front-matter.ts`**: the node, the markdown-it rule and
  serializer, `FrontMatterDocument`, `documentId`, `topLevelKeys`,
  `summarize` (for the line), `asksForFrontMatter`, the caret plugin, the
  `DashesPrompt`, every command, `ensureId`/`ensureBlock`, the ↑ shortcut,
  the `forward`/`update` sync and the CodeMirror YAML (now the source
  view, `toolbar: false`).
- **Goes**: `frontMatterHead` (the panel, its dropdown and actions, about
  250 lines), its styles (`styles.ts`, "Front matter"), and `readKept`.
  "Add property" and "Delete front matter" move to the gutter menu, which
  already offers "Edit properties"; "Edit as YAML" is added there.
- **New**: `front-matter-table.ts` (read rows from the CST, draw, keys,
  write back a node range), about 400 lines with chips and the link
  completion reusing `[[` from the note. Tests: the round-trip table above
  as unit cases, plus browser cases driving ↑/↓/Esc/⌘/ by `userEvent`,
  and a `visible.test.ts` entry for the line and the table.

## Risks and open questions

- **⌘/** in the source view is CodeMirror's toggle-comment, so the way
  back is Esc and not ⌘/ again. Is that asymmetry acceptable, or should a
  key that neither the note nor CodeMirror uses (for example ⌥⌘P) toggle
  both ways?
- **The `id` row**: read-only in the table (an id change breaks links to
  the note) or editable like any other? The prototype draws it muted and
  editable.
- **At rest**: "6 properties" says what is there but not what it holds. Do
  we show the tags there instead, or nothing at all (with the gutter
  glyph as the only sign), behind `frontMatter.collapsed`?
- **Type changes**: typing `[[x]]` into a text value makes it a link, and
  typing `true` writes `"true"`. There is no way to turn a text into a
  list short of the source. Is that enough?
- **Duplicate keys and invalid YAML mid-edit**: the table should then
  show only the source, with a muted "not valid YAML" line. Not
  prototyped.
- **Key completion** from the vault's other notes (Obsidian has it) is
  worth having, but it needs an index the vault does not have yet.

## The prototype (throwaway, on `wip/b-design-1`)

`extensions/front-matter-table.ts` (a line scan, not the CST) and a patch
to the node view in `front-matter.ts`. The header panel is hidden by CSS,
not removed. Rows, typed values, chips, checkbox, link display, adding,
removing and renaming keys, ↑/↓/Esc/⌘/ and fold on leave all work. ⌘↵,
completion, the `opensAs` setting and the gutter menu items do not exist.
Seven of the 21 `front-matter.test.ts` cases fail, as expected: they
assert the CodeMirror header and focus. The syntax, `ensure` and identity
cases pass.
