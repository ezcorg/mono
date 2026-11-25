# `@joinezco/markdown-editor`

A WYSIWYG Markdown editor built on Tiptap/ProseMirror: files stay plain
Markdown, and every syntax the editor understands serializes back to the
text it was parsed from.

It owns the syntax and editing of one document. Everything that spans
documents (what a link points at, backlinks, search, moving files) comes from
the host as an interface, most often a `Vault` from
[`@joinezco/vault`](../vault) over a [`@joinezco/storage`](../storage)
filesystem, so the same editor runs over IndexedDB or the OPFS in a
browser, the host disk in eznote, or a granted directory through the icanhaz
daemon.

```ts
import { createEditor } from '@joinezco/markdown-editor'
import { Vault, newNoteId } from '@joinezco/vault'

const vault = await Vault.open(fs) // any VfsInterface
const editor = createEditor({
    element,
    fs: { fs: vault.fs, filepath: 'index.md', autoSave: true },
    links: { resolver: vault.links, index: vault.links }, // wikilinks, backlinks panel
    search: vault.search, // the ⌘P palette
    files: vault.files, // create / rename (links kept) / delete
    frontMatter: { assignId: () => newNoteId() }, // stable note ids
    fileTree: {}, // the vault as a tree, shown on ⌘⇧E and not before
    comments: { author: 'theo', index: vault.comments, reactions: vault.reactions }, // documents, opened from their text (off until the work ships: see Comments)
})
```

Nothing shows beside the note until asked for: the file tree (⌘⇧E), the
backlinks (⌘⇧L) and a note's properties (one small line at its top opens
them) all keep out of the way until then. A host that wants a panel in view
from the start says so (`fileTree: { open: true }`,
`links: { panel: { open: true } }`). The column the outline and the file tree
share is **the side panel**. It is shown and hidden by one button at the
toolbar's start (in a workspace, the start of each pane's tab bar, before
its first tab; in a single editor, left of the field), by ⌘⌥B
(`keys.sidePanel`), and by the window's menu; the button stands outside the
panel, in one place in both states. The wish is a setting,
`layout.sidePanel`, one for every tab and pane, kept for this device. Hidden,
the note keeps its column where there is room for both. In a workspace the
panel can hold the pane's tabs too (`layout.tabs: side`: "Tabs in the side
panel", below). A pane under 720px
wide draws no panel at rest: there the same button and key open it **over
the note** as a drawer (Escape, a press on the note, or choosing a section
or a file closes it), and that is the pane's own state, never written to
the setting. Showing the panel when it would have nothing in it (a note
without headings, the files closed) opens the files; a panel asked for
while it is hidden (⌘⇧E) shows it. A host whose toolbar does not begin at its
window's start (a field centred in a title bar, as the demo's single
editor has) says where the button goes: `toolbar: { start: { mount } }`,
beside `indicators: { mount }`. An editor without a toolbar has no
button (the key and the command `toggleSidePanel` remain; `toggleRail` is
its older name). No panel draws a
heading (the outline, the file tree, the backlinks, the history, the
comments): each is named for assistive technology (`aria-label`), and its
controls are its rows' and cards' menus, keys and settings (the file
tree's: a row's menu, by a right click, ⇧F10 or the menu key). The
outline's `title` option is ignored, and the file tree's and the links
panel's `title` name the panel or list only. The file tree is one of
the chrome's lists (m8 C5): its rows are a menu's rows (the
`--ezco-mde-row-*` tokens: padding, corner, the list's inset) in the
chrome's type at 13px, a folder with one disclosure chevron and each
level stepping in by 16px, a file with its Nerd Font icon in its
colour. Hover is the menus' tint, the focused row adds the accent's
inset ring, and the open file is filled with the accent as the outline
marks the current heading; a long name ends in an ellipsis and never
widens the panel, and an empty vault says one quiet line. The note's text keeps
to a column of some seventy-five characters (`--ezco-mde-measure`); the row
of rail, gutter, column and comments is centred as one in a wider host, so
the gutter stays at the text's edge. Right of the note stands the
annotation column, the note's right inset (the comments are off until the
work ships: see [Comments](#comments)). Each comment ends with its tag, in
the line after its words, which opens its thread in a card under them;
the panel of every comment stands beside the note on request (⌘⇧M), the
note narrowing for it; with no room at all there is no panel.

With `fs` alone the editor keeps a vault of its own over it, so wikilinks,
search and renames work without the host building one.

## Versions and edits from elsewhere

Given `versions: vault.versions`, the editor loads and saves through the
vault's version log: a save names the version it was made on, and if the
file changed underneath, the edits are kept as a conflict copy
(`persistence.subscribe` hears `conflict`) and the note shows the file as
it now is. A note with nothing unsaved follows its file when something
else changes it.

Something other than the person typing (an agent, a tool) changes an open
file through the editor, not under it:

```ts
const docs = openDocuments(editor)
const doc = await docs.read('notes/plan.md') // { text, version }
await docs.edit('notes/plan.md', doc.version, [{ range: { from: 0, to: 5 }, text: 'Hello' }])
```

Edits are LSP-shaped (offsets, or lines and characters) on a document
version that moves with every change; a stale one is refused. They are
applied as one transaction that keeps the caret, then saved.

## History

⌥⌘Y (`keys.history`; Ctrl+Alt+Y off the Mac) or the palette's *Toggle
history panel* shows the note's history beside it, in the comments
panel's place and idiom (one of the two at a time: opening one puts the
other away, and closing the history gives the comments their side back):
quiet bubbles, newest first, each one person's stretch of work, with
their disc and name ("You" for this device), when, what it did in words
("Added 12 words, took out 3") and the words themselves, quoted. Nothing
shows until asked; the panel has no head.

An entry is consecutive saved versions (the note's version log) or, while
the note is live, consecutive live changes (its Automerge document) by
one author, each less than `history.gap` minutes (5) after the one before;
live, an entry also goes on while its writer keeps to the stretch of text
it changed. Live, the versions older than the session's first change come
first and the changes after them (the versions written while live are the
changes' renders, left out). A version whose text an earlier one had is a
restore, an entry of its own, said so ("Restored the text after Ada's
change of 12:04").

Keyboard first: opening puts the focus on the newest entry, ↑/↓ (Home,
End) move, Enter shows one: the note is put aside and a read-only copy of
it as it was before the entry stands in its place, what the entry took
out struck and what it put in drawn as live mode draws a suggestion
(inline in a paragraph, whole blocks as blocks, code in a fence by the
code block, properties as a card after them; a file shown as code as its
text). Enter again (or Tab) reaches the entry's acts: **Restore this
version** (the note's text made what it was after the entry, as an edit
of the note: a new version, or live a new change by this key; nothing is
rewritten, and ⌘Z takes it back) and **Undo this change** (that entry
alone taken out of the note as it is now: its inverse rebased over the
later changes, word by word; a word a later change rewrote, or wrote
right against, is left as it is and named with who changed it, "Undone
in part. Left as it is: “late”, changed since by Ann"; a change of
Markdown's syntax (a fence's backticks, a link's brackets, emphasis, a
list's marker) is undone with the rest of its block's syntax or not at
all, and a block an undo of words alone would give another structure is
left and said so; with nothing left to undo, "Not undone. Left as it is:
…", nothing written). Named fences' bodies are their files' history, not
the note's: left out of the entries, and a restore or an undo keeps the
bodies they have now (it writes no other file). Escape puts the entry away (the note back);
Escape again closes the panel, the focus back in the note. A click on an
entry shows it too.

Given `versions` (or `history: { versions }`, a log read for the history
alone, where the loads and saves do not go through one: the panel then
records each save as a version), the history is the file's versions; with
`share`/`live`, the live changes too. A joiner's history is the share's
log (only what the share covers) and the live session's; a reader (or a
commenter) sees it and has no acts ("Read only: this link may not change
the note"). `history: { gap }` is the host's default for `history.gap`;
`false` builds no panel.

## Comments

**Off for now.** The comments work is not finished (how a comment is shown
is not settled, and how comments are stored is likely to change), so every
editor is made without it, whatever `comments` says, until the switch in
`src/lib/editor/extensions/comments-feature.ts` is thrown: no highlights,
no marks, no panel, no `Comments` settings. A note's reference blocks and
spans are still the documents they are and round-trip as written, and
`comments.author` still names the vault's identity and whose settings are
read. The tests run with the work on; the demo shows it unless its URL
says `?nocomments`. What follows describes the work as it stands.

A comment is a document that quotes a passage of another and says
something under it: the reference is an embed of a range, the text is what
follows it, and a reply is a document quoting a comment's text ([the
comments RFC](docs/comments-discussions-rfc.md)):

```markdown
![[Plan#:~:text=ship%20it]]

Which release? The next one, I'd say.
```

The editor finds each comment's passage in the open note (a quote as
written, regardless of case, or approximately after an edit made elsewhere;
a pin; a block id) and highlights it; where two comments' passages overlap,
the overlap is marked deeper, and clicking it looks at each in turn. A
comment on the whole of a document (a reply quotes the whole of the comment
it answers) highlights nothing and sits at the top.

Commented text is tinted amber (the amber is for commented text alone;
a resolved comment's in grey); pointing at any of it (or at its tag, or
its card in the panel) lights the whole range, however many marks it runs
through. Each comment ends with its **tag**, in
the line, right after its last word: the speech bubble, and the number
of messages in its thread past one (comments whose words end on the same
character share one tag, a stack). The tag is the way to a comment: a
press opens its thread in a card under the words' last line, from the
tag, or flush with the text's right edge where it would run past it,
and the rest of the note recedes while it is open (its text, links, code
windows, images and embeds, the other threads' words, tags and cards); the
tag again, a
click elsewhere, or Escape (in the card or in the note, the caret left
where it was) closes it, and one thread is open at a time. ⌥↓ and ⌥↑
step through the threads in the note's order, opening each. A tag is ink
while its thread is open, blue while the thread holds a message from
someone else not yet opened here (unread is this browser's: a note's
first reading is taken as read), and faded once resolved; a comment being
written, or put down with its words kept, has a dashed tag of its own (a
press brings its composer back), and a comment with a reply drafted a
dot on its tag. (The tags replaced the marks in the annotation column,
which stays as the note's right inset.) The setting `comments.inline`
(off) opens a thread within the note instead, its text moving aside: the
paragraph narrows into one column and the card stands in the other,
level with the line the text starts on (or under the block where it
cannot be narrowed, or with `comments.beside` off), and what follows
moves down. A click on the
highlighted text only places the caret, unless the host asks for more
(`comments: { openOnClick: true }` looks at the comment clicked, or at each
in turn where comments overlap). A message in a card shows who (a disc
of their initials in their writer's tint, and the handle) and when (short
and quiet: `now`, `5m`, `1h`, `1d`, `1w`, then the date; the full time in
its title, kept current in place), and
its text shown exactly as the note shows text (a read-only editor of the
note's make, so a fence named by a file holds the file's lines, fences
inside it included), and under the text the reactions given, with React at
the row's end (the common and recent reactions by the control, the whole
grid behind them), shown on the message pointed at or holding the focus.
At the byline's end, shown the same way, are Reply for a reply and the
chevron with the rest, in groups: for the comment Reply and React, then
Edit, Resolve (or Reopen) and Delete together, then Show (or Hide)
comments panel and Close; a reply's menu holds Edit and Delete, and a
message with nothing to offer has no chevron. (No "Open as file" any
more: whether opening a comment's document belongs here is undecided;
`openCommentAsNote` stays a command.) Resolving is
there, or a ✅ reaction (the same mark). Long text folds after a few lines,
with "Show more" under it. The comment's replies stand flat under it, as a
conversation; a reply's own replies are indented on a rule, behind "N
replies" until opened. [−] after any byline collapses that message and
everything under it to the byline; [+] brings it back. A card never runs
past the note's frame: what is more scrolls inside it. Under the thread,
the reply field (the reader's disc and "Reply…"): pressed, it stays where
and as it is and takes the caret, a reply to the comment is written in it
(the editor's own syntax), growing with the text, and Reply, an icon
button, stands inside it at its bottom right (the field written in is as
tall as at rest); Escape puts it away, the draft kept, and Backspace in
the empty field puts it away with nothing kept. Reply by a reply's byline opens
the same field in that reply's thread: whom a reply answers is where it
stands. The panel beside the note shows every comment, on request only
(⌘⇧M, the palette, "Show in comments panel"; the choice is kept,
`comments.panel`), never by itself, and has no head: each card level with
its text (`comments.anchored`, on), or, off, a list of its own; resolved
ones kept with `comments.showResolved` (the settings, in the toolbar's
settings mode or the file). A panel card's first bubble quotes the
comment's words, italic, on one line until the thread is looked at, then
wrapped and folded after four lines behind "Show more"; a range that is
not plain prose reads as one line (blocks joined by a space, a code block
by its first line in monospace, a table by its cells joined with " · ", an
image or an embed by its name; `comment-quote.ts`). Until the thread is
looked at (pressed, focused, stepped to), the card shows the comment alone
and its replies by their count ("2 replies"); looked at, the whole thread
and its reply field. There the tag looks at its comment (at each in
turn on a stack). A card whose words are in the frame is at full strength
(ink, opaque), the others quiet (grey, faded), as the note scrolls; pointed
at or looked at, full too. A bubble in the panel is the way to its text: a
click on it (its text included) takes the note to it, the text's first line
level with the top of the bubble (the list meeting it where the note
cannot). In a list, as the note scrolls, each bubble steps out towards the
text (32px at most) by how near the reading line is to its lines, and by
that alone, so one steps out at a time; the one nearest is the current one,
with the accent's hairline. With no room past the note's measure, the
note's column narrows (to 400px, then in a narrow window to 260px beside a
188px panel) and the panel stands beside it; with less, there is no panel:
a thread opens under its tag as with the panel put away, and the panel is
back when the window widens. Nothing goes over the note's edge or slides.
Over the
note is the host's default layout (`comments: { margin: { layout: 'float' } }`);
a host can start with the panel shown, as a list (`layout: 'panel'`) or
anchored (`layout: 'column'`). Quotes
keep up with editing: words changed here are re-quoted where the comment
lives when the note is saved; text no quote can tell apart is pinned instead.

Given `comments: { author, index, reactions }` (a vault's `comments` and
`reactions`; the editor's own vault's with `fs` alone), comments are
written as `author`: select text, then Comment or ⌘⌥M, and a composer opens
over the note by the end of the selection, whatever the layout (a panel
beside the note shows the comments, never the composer). A comment, a reply (right under the comment it
answers) or an edit is typed in a bubble, in the editor's own syntax.

A composer is a field and one icon button, named for what it does
(Comment, Reply, Save; an arrow, and a check for Save). The button is a
20px disc in every state: faint and disabled while the field is empty,
the ink once there is text (the text's colour as its fill, the card's
surface as its mark: black with a white arrow in light, the reverse in
dark), a step weaker while pointed at. It is never the accent: on a
card the accent is the writer's disc alone. A composer has no Cancel,
no border of any colour on its button, and no accent outline while it
is written in; a reply's or an edit's field takes a stronger neutral
hairline then. The button stands over the field's bottom right corner
and the text's last line stops short of it, so every other line has the
field's whole width; where the last line has no room to spare (the
button and 8px of air before its disc),
its last word comes down beside the button. The new comment's is one row: the
writer's disc in a column of its own at the field's top left (no name),
then the field; a one-line comment is a one-line card, and a long one
grows the field with the button staying at the card's bottom right. A
reply is written in the reply field itself ("Reply…" in the face a
reply is typed in, 32px while its text is one line). An edit is the
comment's text where it stands, in a soft fill (the menus' row fill, the
reply field's corner, no hairline) on the content's own column, Save
inside it at the bottom right: the text does not move as the edit starts
and wraps as it did (but for that last word, so a comment whose one line
was full becomes two). The ways out of a composer:

| | a new comment | a reply | an edit |
|---|---|---|---|
| ⌘/Ctrl+Enter, or the button | posts | posts | saves |
| Escape | closes; text typed is kept as a draft | the field back at rest; draft kept | leaves the edit, the text as it was |
| Backspace or Delete in the *empty* field | closes, the draft deleted (no tag stays); the note's caret at the end of the words, not the words selected | the field back at rest, nothing kept | nothing (an edit never deletes its comment: that is the menu's Delete) |
| a press outside | closes; text typed is kept as a draft, none typed nothing | as a press outside any open thread | as a press outside any open thread |

With text in the field, Backspace and Delete edit as ever (the key that
deletes the last character leaves the empty field open, and held, its
repeats do nothing more: only a press of its own gives a draft up).
"Empty" is one empty paragraph and nothing else: an empty bullet, task
item or heading is no empty field, and Backspace there takes the marker
back as it does in the note. The blank lines that leaves are cleared by
the next press from the field's start, and the press after that gives
the draft up. To throw away
a comment already typed: select all and Backspace twice, or Escape and
leave the draft. Tab goes from the field to the button and Shift+Tab
back; in the new comment's composer, which floats over the note, Tab
stays between the two.

What is
typed and not posted is a draft, kept in this browser on its own and back
in the field when it is opened again. A new comment put down with
something typed keeps a tag of its own after its words, dashed, in the
accent (ink while its composer is open): a press on it brings the
composer back on the same words; a comment whose reply is drafted carries
a dot on its tag. Posted, the new thread shows under its words and the
focus is back in the note (Escape puts the thread away). Posting makes the comment's document,
`comments/<note's path without .md>/<author> <date> <time>.md`, whose name is read back as
who and when.

A comment written at length is a document like any other:
`openCommentAsNote` (and `addComment`/`replyToComment` with `open`) loads
it in the editor itself, where the reference at its top is an embed of the
passage and the text goes under it; a document left with nothing written
under its reference is removed again. (No menu offers it for now.)

A quoted passage, wherever it is shown (a comment document opened as a
note, a reply's reference), is a portal into the other
document: the words in full, their paragraph around them in the muted
colour when the passage sits in plain prose, named over them with who
wrote the document (a comment's) and the lines they are on; its header
opens the note there. Reactions are per-identity state in the vault, not
documents; a ✅ resolves. `editor.storage.comments` has the comments and
`exportAnnotations()` (W3C Web Annotations).

## What it understands

| Syntax | Notes |
|---|---|
| CommonMark + GFM | headings, lists (the marker kept: `-` or `*`, `1.` or `1)`), task lists (their marker and tightness kept too), tables (each column's alignment kept, `:---`, `:---:`, `---:`; a row left unedited written as it was typed, its padding and pipes too, a body row shorter than the header too, the delimiter row too while the alignments it says still hold; an edited row written `| a | b |`, and a row whose cells the editor escapes otherwise (a lone `-` as `\-`) the same way; a `|` in a cell written `\|`; cells past the header's count are dropped as they are read; a cell's blocks on one line, a table without a header row under an empty one: never a marker in place of the table), quotes, code fences (CodeMirror, real LSP; a fence named by a file writes through to it). `<` and `>` are text, escaped only where `<` would open an autolink |
| Lettered lists `a.`, `a)` | Pandoc's fancy lists: `a.` or `a)` (and `A)`, or `A.` with two spaces after it, so an initial is not a list), kept as written, numbered on from the letter typed. Lists of one kind nest in another; a marker typed at the start of an item (`1. `, `a) `, `- `, `* `, `- [ ] `) makes the item one of that kind, in a list of its own |
| Fenced code | an embedded code editor drawn as a window with tabs, the code at 16px unless `codeblock.settings.fontSize` says otherwise, the toolbar's type 3px under it. Fences standing next to each other (nothing between them, in the same parent: the note, a list item, a quote, a callout) are one window: a tab per fence (its icon and name, a × that deletes the fence), one shown at a time, a press on a tab showing its fence, "+" after the last adding an empty fence to the group with its field open to choose a file. The shown tab's name is the toolbar's field (a press on it opens the dropdown, which hangs from the tab's own edges as the tab opened); the search glyph stands in for the file's icon only while the field itself is used or pointed at. The first tab's glyph stands on the line numbers' column and its text on the code's, whichever tab is shown; the tabs after it keep their own, tighter column. Tabs that outgrow the bar scroll sideways (the wheel scrolls them), and the shown tab is brought into view. The caret never lands in a hidden fence: down out of the shown one leaves the group, up into the group enters the shown one. A fence typed or asked for by the slash command right after a group gets an empty paragraph before it (written as a non-breaking space), so only "+" joins a group; the same paragraph, typed, keeps two fences apart. A fence inside a list item, a quote or a callout is the same window, and its neighbours there the same group; a fence in an item and one after the list are not neighbours A group folds, is copied (its fences as written) and is commented on as one (its icon the file's own at rest, the search glyph while the field is used or pointed at, on the line numbers' column either way), the code beneath, the field's dropdown a menu hung from the pill, its rows one line each. The light palette is a quiet one (names in the text's ink, keywords deep blue, control flow red, types rust, calls violet, strings navy); the dark one is VS Code's. A fence naming the note it is in is a read-only window on the note's own Markdown, its body never filled (below) |
| Terminal ```` ```terminal ```` | a live shell in a code window: the same bar, a tab with the terminal's icon reading "terminal", its × and "+", in a group with the fences beside it, and xterm.js where the code would be, in the code's font and the code window's colours (light and dark). Made by the "Terminal" slash command, or "Terminal" in an empty fence's dropdown (first once `term` is typed). The shell is the host's (`terminal` below); without it the window shows, in the terminal's face, a prompt and how to get a shell there (install icanhaz, then open the note in eznote or link the host; one line in a note only shown). Its field offers no file commands (it holds no file). The fence is kept as written, its body too (never shown) |
| Doodle ```` ```doodle attachments/doodle-x1y2z3.svg ```` | a drawing, kept in the SVG file the fence names (the info string's second word), framed as a drawing and not as a code window (mission 10): no bar, no tab, no "+" or ×, never a tab of a fence beside it (a doodle is always a block of its own), a scribble in the gutter where a fence has `</>`, and no indicator line down its side. One rounded frame holds a 2:1 sheet to draw on with the pointer (a faint dot grid on it says so: the editor's own background, never in the file nor in anything that renders the file, and not shown to a reader who may not draw) and, under it, one 36px row of tools, each a 28px box: the inks as round swatches, the chosen one ringed (the chrome's ink, blue, red and amber: in the file as literals, in the editor drawn from `--ezco-mde-fg`, `--ezco-mde-accent`, `--ezco-mde-danger`, `--ezco-mde-warning`, so they follow the theme), then up to three colours picked lately and "+" for another (a native colour input behind it; the colours picked are the setting `doodle.colours`), three widths as dots of three sizes, the brush as a pencil and Undo (⌘Z / Ctrl+Z on the sheet), which takes away only this person's last stroke; at the row's end the file's name (its last part). Every tool is a Tab stop in that order, with a title and an accessible name, and Enter or Space presses it. Renaming: the name at the row's end is a button (the row's last Tab stop, titled "Rename …"). Pressed, it becomes a field holding the name, its stem selected; Enter renames the file **and** the fence together, as the code window's tab did (the drawing written first, the file moved by the host's file operations, which keep its versions, then opened under its new name, from which the fence's name follows); Escape, or leaving the field with the name as it was, puts the name back. A name typed without `.svg` gets it; a name that is taken, holds a `/`, or is not an `.svg` is said in the row and the field stays. Not while the note is live (the note's writer writes the files then: a TODO), nor for a reader who may not draw. The file tree's Rename and the palette's "Rename to …" on the SVG opened by itself still move the file alone: nothing renames a fence for them (the vault rewrites links, and a doodle's file is none). The brush opens a panel under the tools: the tips (round; square, MS Paint's, which keeps its angle along a diagonal; a nib, a thin ellipse at 45°; any tip the file declares; one's own), the size (1-64), the opacity (10-100%) and a pad to draw a tip in (its outline is the tip, kept as `doodle.customTip`). A pen's pressure scales the tip (from a third of the size to half again; a mouse draws at the size). A round stroke at one width is an SVG line as before; any other is its outline (the tip stamped at both ends of each step, one filled path), naming its tip (`data-tip`), the tip declared in the file once (`<defs><path id="tip-square" data-tip="square" d="…"/></defs>`), so a tip travels with the drawing and anyone who opens it may draw with it; opacity is `opacity`. Made by the "Doodle" slash command (`/draw` finds it too), which names a new file under `attachments/`. The file is an SVG any browser or GitHub renders: a `<path>` per stroke, one per line, keyed by `data-author` (the start of the device key) and `data-t`, its ink named in `data-ink`; the fence's body is the file's text, as any named fence's is. Live, everyone draws at once: a stroke is a line inserted before `</svg>` in the note's document, so two drawn at the same moment are both kept, and the note's writer writes the file. A commenter or a read link's holder may not draw: no tools, and a press says why. A share of the note takes the doodle's file with it. Not live, two replicas that drew on one doodle apart are merged by the version log (storage's `defaultMerge`): the union of strokes and tips, in time order, less what one side took back since the fork, and the note holding the doodle the same way when nothing else in it differs on both sides; no conflict copy. docs/agent-2026-10-26/m4-doodle.md and m5-doodle-2.md have the format and the choices |
| Unnamed fences ```` ```ts ```` | with `codeblock: { standIns: true }` (off by default: it writes into the host's filesystem), a fence of a language with language services (`ts`, `js`, `py`, `rs`, `go`) is opened as a hidden stand-in file beside the note (`.plan.1.ts` for the first `ts` fence of `plan.md`), so completions and diagnostics work without naming a file; the note stays as written, and the block's toolbar names the language, not the file |
| A fence naming its own note ```` ```plan.md ```` in `plan.md` | a read-only window on the note's own Markdown as the editor holds it now (never its file; every self-fence in it drawn empty), following every change, a region fence (```` ```plan.md#L5-L9 ````) on those lines of it: its body is never shown nor filled (one made here, typed, named in the field or pasted, is written empty; one read is written back as read), and nothing typed in it is kept (⌘Z/Ctrl+Z in it does nothing either: the note's history is the note's). Its name follows the note: after Save as or Rename from the title bar it names the new path. Live, each side's window shows its own copy of the note |
| When a fence's language server starts | `codeblock: { languageServer: 'open' }` (the default) starts it with the fence, so its diagnostics show at rest; `'focus'` waits for the fence's first focus (its code or its field), so a note that is only read starts none (the TypeScript server is a worker of 100 MB and more, a process of its own in WebKit; eznote asks for `focus`). A built-in server stops with the last code view using it, `setLanguageServerStopDelay(ms)` later (codeblock's, 5000 by default; the demo's `?timing=fast` 500), and the next fence starts a new one. codeblock's `languageServer` |
| File regions ```` ```src/lib.rs#L40-L80 ```` | some lines of a file, numbered as the file numbers them. A block's toolbar takes `path#L2-L3` to open those lines; its menu has "Show only these lines", "Show the whole file" and "Copy link to lines" (the `path#L…` a fence or an embed takes). The file is the source of truth: the fence's body is the lines as last seen, taken from the file when the note opens (found where they moved to, if they did); an edit goes back into the file where the lines are then, and the range follows the lines it holds. A save whose lines changed in the file meanwhile is kept as a conflict copy |
| Wikilinks `[[note]]`, `[[note\|text]]`, `[[note#heading]]`, `[[#heading]]` | resolved by the host; a dangling link is dimmed and creates its note when followed; `[[` offers the vault's notes |
| Embeds `![[target]]` | an image by name, a note or one of its sections (read-only), or a card that opens the file (`![[src/lib.rs#L40-L80]]` names its lines; to show and edit them, use a fence) |
| Images `![alt](path)` | read from the vault as bytes; `\|200` in the alt sizes; pasted or dropped images are stored under `attachments/` |
| Video and audio `![alt](clip.mp4)`, `![[clip.mp4\|400]]`, `![[talk.mp3]]` | a `<video controls>` or `<audio controls>` over the file's bytes from the vault (`mp4`, `m4v`, `mov`, `webm`, `ogv`; `mp3`, `m4a`, `aac`, `wav`, `ogg`, `opus`, `flac`), `\|400` in the alt or the alias for its width; a file on the web loads nothing until played. With the setting `embeds.media` off, a small card naming the file |
| PDF `![[paper.pdf]]`, `![](paper.pdf)` | the browser's PDF viewer in the note, over the file's bytes (a `data:` URL, so the frame's document has an opaque origin; the viewer is the browser's, and WebKitGTK has none); a PDF on the web (`https://…/paper.pdf` on its own line, or `![](…)`) is never framed: a card that opens it in a new tab |
| Provider embeds: a URL on its own line, or `![title](url)` (the embed form) | YouTube (`watch?v=`, `youtu.be`, `shorts`), Vimeo, Spotify (a track, album, playlist, episode, show or artist), SoundCloud (a track or a set), Bandcamp (the `EmbeddedPlayer` URL from its Share → Embed, in the note's colours; an album or track page is a card that opens it in a new tab), Apple Music (an album, a song, a playlist), CodePen (a pen), Loom (a recording), Figma (a file, design, prototype or board): a card naming the provider and what the URL says, then, pressed (a click, or Enter/Space: ↓ from the URL's line reaches it), the player in a sandboxed frame from the privacy-enhanced host where there is one (`youtube-nocookie.com`, Vimeo's `dnt=1`), with no bar over it (Escape: the card again; the × stays at the frame's top-right corner, half out of it, Tab from the player reaching it). The × at an own-line card's or loaded player's corner takes the player out of the note and keeps the link, written `[url]{.nopreview}` (the link preview's marker: one marker for "this link, plain"), so the player does not come back on the next load; the link's popover then offers *Show player* (an icon on its input's line, its title naming the provider), which takes the marker away (with the target as the input says it). An embed is a block to the keys: every arrow from the blocks beside it selects it (an own-line card takes the focus, `![](url)` is selected as a node; both show the accent outline), every arrow leaves it, and Backspace or Delete on it removes the embed's whole paragraph (the URL line and its player, or the `![](…)`); Backspace at the start of the block after one, or Delete at the end of the block before `![](…)`, selects it first rather than join the lines. A letter typed on a selected embed replaces it, as on a selected image. Nothing is asked of the provider before the press. "Its own line" is a paragraph that is the URL alone (spaces aside), as a bare URL, `<url>`, `[url](url)` or unlinked; a URL with text around it, or a link with other text, stays a link. The note keeps the URL as written, so any other viewer shows a link. `![title](url)` is the explicit form, the card titled by the alt text (elsewhere it reads as an image's link); the bare URL on its own line the implicit one. There is no other embed syntax: raw HTML stays off, and no `<iframe>` is ever written into a note. The `/embed` slash command opens a prompt under the caret that takes a link or a platform's "Embed" code (`<iframe src="…">`): a provider's URL becomes `![](url)`, a snippet's `src` is mapped back to its provider's URL (`youtube.com/embed/ID` and `youtube-nocookie.com/embed/ID` to `watch?v=ID`, `open.spotify.com/embed/…`, `w.soundcloud.com/player/?url=…`, `player.vimeo.com/video/ID`, `embed.music.apple.com/…`, `loom.com/embed/…`, CodePen's `embed/`, Figma's `figma.com/embed?url=…` to the file's URL, Bandcamp's `bandcamp.com/EmbeddedPlayer/…`, which is its own URL), a snippet whose host no provider knows is refused with a line saying so, and any other URL goes on its own line as a link (a preview card's place). A snippet pasted into the note is mapped the same way. `embeds.players` off shows none. A host adds its own case for such a URL (a link preview's card) after the players' with `addOwnLineCase(editor, (editor, href, paragraph) => card | null)` and `redrawOwnLines(view)` once its data is in |
| Front matter | the note's properties as the YAML itself, a plain text block of the note, kept byte for byte. At rest (the caret elsewhere) hidden by default (`frontMatter.summary: hidden`, m5): a blank line above the title, nothing in it, the block's `---` glyph in the gutter the sign it is there. With `summary: properties` one muted line above the title shows their values in the chrome's face, links first (`related Other note · tags design, editor · date 2026-10-26`), cut to one line with the whole on hover: `id` left out (`frontMatter.quiet`), `title` too when the first heading says the same, a link as its name (a press follows it), nothing at all when nothing is left, or a count (`frontMatter.summary`). ↑ from the note's first line, a press on the line (or the blank one), Tab to it and Enter, or "Edit properties" in the gutter menu puts the caret in the YAML, drawn in the code face with no surface: keys, dashes, quotes and comments muted, `id` fainter, links in the link colour and drawn as their names off the caret's line (⌘/Ctrl-Enter or ⌘-click follows one), a line the YAML parser rejects underlined and kept as written. Enter keeps the indent and a list's `- ` (after a bare `key:` it indents, for a map or, with `- ` typed, a list; on an empty entry it ends the list); `[[` offers the vault's notes and writes the quotes YAML needs (`related: "[[Other note]]"`); Backspace in an empty block removes it; Escape or ↓ past the last line leaves, and the YAML closes again unless `frontMatter.collapsed` is off. A note gets front matter by `---` typed on its first line (which asks: front matter, or a divider?), by pasting a `---` block at its top, or by the "Front matter" slash command. `id:` assigned on first open when the host asks (`assignId`); an empty block given to every note opened without one when it asks (`ensure`) |
| Line breaks | every newline inside a paragraph is a line break, written back as it was typed (a plain newline, trailing spaces, or `\`); one made with Shift-Enter is written `\` |
| Blank lines | blocks are spaced by the editor; a run of blank lines between two paragraphs, typed or pasted, is kept all the same, each past the first an empty paragraph (written as a non-breaking space, U+00A0; one read as `&nbsp;` or `&#160;` is written back so) |
| Math `$…$`, `$$…$$` | KaTeX by default (loaded on first use), any `MathRenderer` otherwise; prices stay text |
| Footnotes `[^1]` | numbered by first use, definitions kept where written. The "Footnote" slash command puts a reference at the caret and an empty definition at the note's end; "Footnote" in the selection menu makes the selected text (within one paragraph, its marks kept) the footnote: it moves into a new definition at the note's end, a reference takes its place (on the word before: the spaces before the text go, selected or not; one after it stays), and the caret goes after the moved text. Citations (Pandoc's `[@key]`) are not read: plain text |
| Bracketed spans `[text]{#id .class key=value}` | Pandoc's and Djot's attributed text; a comment's pin; `[https://…]{.nopreview}` a link drawn without a preview |
| Callouts `> [!note] Title` | kinds and aliases, fold markers, Obsidian's syntax. Drawn as a quote in the kind's colour (a rule down the left, a tint, no corners): the kind's icon, the title and, when it folds, a chevron on one line, the body under them across the box. The icon is a menu of every kind, each in its colour, typed to filter (`war` for a warning); the same menu opens under the caret after the "Callout" slash command and "Turn into → Callout", so the kind is chosen as the callout is made. The gutter shows the kind's icon, and the block's menu the common kinds (the one in force checked), "Other kind…", whether it is collapsible, and a plain quote or paragraphs instead. A pasted callout stays one |

### Embeds: the providers

`createEditor({ embeds: { providers } })` gives the players a URL shows as:
`DEFAULT_EMBED_PROVIDERS` (`youtube`, `vimeo`, `spotify`, `soundcloud`,
`bandcamp`, `appleMusic`, `codepen`, `loom`, `figma`, `pdfProvider`)
unless given, `[]` for none, or a list of the host's own. Each is chosen
because the URL alone determines its player; Twitch is not among them (its
player needs a `parent=` naming the host page's domain, which only a host
knows: a host can add it as its own provider). A provider's
`canonical(match)` is the URL a note keeps for a match read from its
player's address (an embed code's `src`).

```ts
import { createEditor, DEFAULT_EMBED_PROVIDERS, type EmbedProvider } from '@joinezco/markdown-editor'

const peertube: EmbedProvider = {
    name: 'PeerTube',
    // What the card shows, from the URL alone: no request.
    match: (url) => {
        const id = url.hostname === 'video.example.org' ? /^\/w\/(\w+)$/.exec(url.pathname)?.[1] : undefined
        return id ? { id } : null
    },
    // What the frame loads once the card is pressed.
    src: (match) => `https://video.example.org/videos/embed/${match.id}?autoplay=1`,
    sandbox: 'allow-scripts allow-same-origin allow-presentation', // the default; null for none
    allow: 'autoplay; fullscreen',
    referrerPolicy: 'no-referrer', // the default
    aspect: 16 / 9, // or { height: 166 }, or a function of the match
    // opensInTab: true, // pressed, open `src` in a new tab instead of a frame
}
createEditor({ element, embeds: { providers: [...DEFAULT_EMBED_PROVIDERS, peertube] } })
```

`src(match, context)` gets the note's colours at the press
(`context.colors.background`, `text`, `accent`, six hex digits; `dark`).
A player served from the page's own origin loses `allow-same-origin`.
A match may carry a `label` (what the card names it by), and a `title` and
an `image`, which the card shows when they are there (a poster of the
player's shape with an image); no provider fetches them. Every frame is
`credentialless` (none of the provider's cookies go with it; a host page
that isolates itself with COEP can still load it in Chromium) and
`loading="lazy"`. Firefox and Safari have no `credentialless` frame: in a
page that isolates itself (`crossOriginIsolated`) a provider's frame is
blocked there (Firefox: NS_ERROR_DOM_COEP_FAILED), so the card says "This
page blocks embedded players" and opens the player in a new tab instead
(`playerBlockedHere()`). The demo serves no COOP/COEP (nothing in it needs
isolation); a host that wants players in every engine should not either.

Every extension is exported on its own; `markdownSetup()` returns the default
set (`minimalSetup()` a lean one) for `new Editor({ extensions })`, and
`createEditor()` also builds the default layout (toolbar slot, left column,
block-action gutter).

In the gutter every block but a blank line has its glyph (what it is: ¶, H2, •, </>, ---; a blank line's only while it is the active block),
soft until pointed at, the active block's at full strength beside the
indicator's line, which alone follows the caret from block to block. A
glyph opens the block's menu (⌘/ from the keyboard), in sections with a
line between, by what an action is for: what the block can become, then
what its own kind can do (a list's marker and lifting it to paragraphs;
a task list's marking; a table's rows, columns and header; a code block's
copy; the front matter's properties), then what any block can: Comment
(the block quoted, the composer by it), Fold, and Delete. Fold folds as a
code editor does: the block stays, cut to its first line, an ellipsis at
the line's end, a chevron in the gutter; a heading folds its section (to
the next heading of its level or above) behind itself, so an outline of
folded sections reads as one. The ellipsis, the chevron, or the caret
moving into what is hidden opens the fold; the first line stays the
note's and can be edited. Folds are the view's, not the note's. A
selection spanning blocks folds, or is commented on, together. The
selection menu (the button at a selection's end, Tab outside a list, or
⇧F10 / the menu key anywhere there is a selection) is
divided the same way: the text's (its marks, a link, clearing them), the
block's (what it can become: "Turn into heading", which opens every
level, Heading 1 to Heading 6, in a nested list beside it, the block's
own marked with a check, and "Text" where a heading is turned back; and
Quote), the list's (its
depth; with the selection in or over a nested list, or a list inside a
quote or a callout, "Turn into list", whose nested list holds every
kind, Bullets, Dashes, Numbers, Letters and Tasks, the list's own marked
with a check (each row's title and
description say it whole: "Nested list to numbers"): each retypes that
list alone, its parent and its own sub-lists kept (a selection from a
parent's item to a later one retypes every nested list it covers); the palette's Commands
have it too while the selection is in such a list, as one command,
"Turn nested list into…", that folds the same kinds: a `›` at its row's
end, Enter, → or a press puts the kinds in the list's place (the list's
own marked and selected), ← or Escape goes back to the commands), the rest (a footnote
of it, a comment, a model's rewrite).

The selection menu's rows (mission 10; of mission 9's proposal for it,
these three things and not its bar nor its place: it is the same vertical
list, opening where it did). Every row's icon is a line drawing of one
family (`MENU_ICONS` in `ui/icons.ts`: one 16px box, one 1.5px stroke, the
current colour), where letters and glyphs stood mixed. A row whose action
has a key shows it at its end, muted: the key in effect for Bold, Italic,
Strikethrough, Inline code, Link and Comment (the settings `keys.bold`,
`keys.italic`, `keys.strike`, `keys.code`, `keys.link` (⌘K), `keys.comment`,
so a reader's own key is the one shown; ⌘B on a Mac, Ctrl+B elsewhere),
and the keymap's own
for Indent (Tab), Outdent (Shift+Tab), the heading levels (⌥⌘1 to ⌥⌘6)
and Text (⌥⌘0);
Clear formatting, Quote and Footnote have no key and show none
(Tiptap's ⇧⌘B for a quote is taken by its bold, so it is not offered).
"Turn into heading" and "Turn into list" each fold their rows into a
nested list beside the row (a `›` at its end): → or Enter opens it with
its first row chosen, ← or Escape goes back to the row, ↑/↓ move within
it, Enter runs; Escape at the top closes the menu with the selection
kept. A press opens it at once, pointing at the row opens it after a
short pause and leaving closes it after one. It stands to the menu's
right, its first row level with its own, and to the left where the right
has no room (a narrow window), always inside the window. Nested lists and
shortcuts are the shared menu's (`ContextMenuItem.submenu`, `.shortcut`
in `ui/context-menu.ts`). The block menu shows no keys; its rows have the
same drawn icons (a callout's kinds keep the marks the note draws on a
callout), and it folds its families of sibling choices the same way (mission
11): "Turn into heading" opens the same six levels with the block's own
marked, and "Text" for a heading (it had offered a paragraph three
levels and a heading the five it was not); "Turn into list" opens
Bullets, Dashes, Numbers, Letters and Tasks, a list's own marked (a
paragraph had five rows for them, a list four); a callout's kinds stand
behind "Callout kind", its own marked, "Other kind…" last. Several
blocks selected fold the levels and the kinds too. What is not a choice
among kinds stays a row: a table's rows and columns, a task list's
"Mark all…", "Lift to paragraphs", Quote, Callout. The `/` menu lists
Heading 1 to Heading 6.

The outline lights the section being read as the note scrolls, and scrolls
itself to keep that entry in view when it is longer than its column.

## One host

A note's files, its terminal blocks' shells and the prose actions' model
can be given one by one (`fs`, `terminal`, `inference`, below), or
together, as **one host**:

```ts
import type { EditorHost } from '@joinezco/markdown-editor'

const host: EditorHost = {
    label: 'This computer',      // the host's name on its line
    detail: 'Notes in ~/notes',  // more, for the settings page
    fs,                          // the files (necessary)
    terminal,                    // absent where the host runs no shell
    noTerminal: 'Terminals are off here: turn them on in the menu.', // optional: said in a terminal block when `terminal` is absent
    inference,                   // absent where the host has no model
    state: () => ({ status: 'ready' }), // or 'away', 'refused', with a detail
    subscribe: (listener) => stop,
    actions: () => [{ label: 'Choose the host again', run() {} }],
}
createEditor({ element, host })
```

Given a host, the editor takes the three from it and **refuses a mix**:
`fs.fs`, `terminal`, `inference` or `toolbar.fs` given beside it from
somewhere else throws when the editor is made (a terminal on one machine
beside files on another makes no sense). It says which host it is on at
the foot of the app's menu ("Host: icanhaz on this computer", with the
host's own actions under it) and in a row under Settings, Advanced
(what the host gives, what it lacks, what is wrong with it). A shell
that keeps a vault over the host's files gives the editor the vault's
view with `overHost(host, (fs) => vaultOver(fs).fs)`; what a vault
supplies (`files`, `versions`, `search`, `links`) the editor cannot
check, and is the host's when the vault was opened over the host's
files.

While the host's state is not `ready`, or a save failed, the editor says
so in a line over the note that stays (the host's sentence, its actions,
"Copy this note's text"); the note stays unsaved (a failed save no longer
marks it saved), the app menu's button carries a dot, and a workspace
asks before closing a tab whose words the host did not take
(`askBeforeLosing`; `leaveSafely(editors, { proceed, verb })` for a
shell's own closing or reloading; `lostWords(editor)` to ask whether
there are any).

The editor does not choose a host and knows nothing of what one is made
of. `@joinezco/icanhaz-sdk`'s `chooseHost` does, once at start: an
icanhaz daemon when one is there (and, for a shell with a folder of its
own, serves that folder), else the platform's own, never parts of both
(`docs/agent-2026-11-13/sdk.md`). The demo's default is this browser;
`?host=icanhaz` asks whether to show the files of the icanhaz on this
computer instead (its tray must have this page's address approved under
Hosts: that approves whatever is served at the address, so remove it
after), and the host's line in the menu goes back.

## Terminal

A ```` ```terminal ```` fence is a terminal, its shell the host's. The
host gives the editor what opens one:

```ts
createEditor({
    element,
    terminal: {
        // The terminal's size in cells, and the note's folder (a path in
        // the editor's filesystem, `/` at the top): map it, or ignore it.
        // `hostCwd` (optional): where this terminal's last session was,
        // as its handle's `cwd()` said it; start there if you can.
        async open({ cols, rows, cwd, hostCwd }): Promise<TerminalHandle> { … },
    },
})

interface TerminalHandle {
    onOutput(cb: (bytes: Uint8Array) => void): void // the shell's bytes; keep any sent before this is called
    write(data: string): void // keystrokes and pastes, as xterm.js gives them
    resize(cols: number, rows: number): void
    onExit(cb: (code: number) => void): void
    close(): void // the block went: end the session
    cwd?(): Promise<string | null | undefined> // optional: where the shell is now, a path of the host's own
}
```

eznote opens a PTY on its Tauri side (its `terminal` plugin), a page on
icanhaz a session on the daemon's consent-gated terminal capability
(`@joinezco/icanhaz-sdk`'s `icanhazTerminal`). Each block opens its own session and closes it when
it goes: the session does not outlive the block. A refusal (`open`
rejects) is shown in the block. An editor that only shows (`editable:
false`, an embedded note, a comment) never opens one. `mountTerminal`
draws the same terminal outside a note.

### History

What a terminal showed is there when the note is reopened (the design
and its gaps: [docs/terminal-history.md](docs/terminal-history.md)).

- **Where**: a hidden file of the vault the fence names with its second
  word, ```` ```terminal .terminal/k3x9qa7b.log ````. The editor writes
  that word into the fence at a session's first output. The file holds a
  one-line JSON header (when, size, working directory, whether it was
  cut) and the terminal's screen and scrollback serialised
  (`@xterm/addon-serialize`): text and colours, the last 1000 rows above
  the screen and at most 256 KB. Nothing a terminal prints is in the
  note. A hidden path is in no share, live session, version or
  replication; it is in an export of the vault and in the folder on
  disk (a backup, a sync tool). Git is told to ignore it
  (`.terminal/.gitignore`, written with the folder).
- **Reopened**: the record is drawn faded and ended by a dim rule
  (`── restored from 25 Nov, 06:12 · press a key to start a new session
  ──`). No shell runs until a key is typed in the terminal (a press
  alone starts nothing); that key starts one (where the last was, if the
  host says and allows the directory: the rule names it when it is not
  the note's folder) and is typed into it. A terminal with no record
  starts its shell at once, as before. A record is a file and may come
  from anywhere: it reaches the terminal only as a screen (text,
  colours), never as the sequences it holds.
- **Not restored**: the process, its environment and jobs, a full-screen
  program's screen (the rule says one was open). The shell's own history
  file is the shell's; nothing is passed to it.
- **No shell** (no `terminal` option, or a note only shown): a stored
  record is shown read-only, its rule ending "no shell is linked here".
- **Clear history**: the block's menu (and the terminal's field
  dropdown) deletes the record and empties the scrollback, in every
  view of it; the session goes on. **Delete all terminal history**, on
  the settings page under the switch, deletes every record in the
  vault and says how many there were. A block removed from the note has its record deleted 30
  seconds later or when the note is closed; a note deleted in the editor
  takes its records with it.
- **The setting** `terminal.history` (on): off, nothing is written or
  shown ([docs/settings.md](docs/settings.md)).
- **A host** gets the stored screen for free (it is the editor's). To
  have the working directory restored too it answers `cwd()` and honours
  `hostCwd`: eznote does on Linux; icanhaz-web has neither and starts
  where its daemon chooses.
- **Two views** of one note each run a shell; the first to open writes
  the record. A view (or another window) never writes over a record
  newer than the one it last read or wrote: it stops recording and says
  so, rather than replace history it has not seen.
- **A host's windows** (`terminalHistory: { pause, maxWait, orphanGrace
  }`, milliseconds): when a record is written and how long one outlives
  its block. The defaults are the design's.

## Models

Given `inference` (the editor's `Inference` interface, a streamed
completion; `@joinezco/icanhaz-sdk`'s `editorInference` makes the daemon's capability
one), the selection and slash menus offer Rewrite, Summarize, Continue
writing and Ask…: the answer streams into a panel under the text and goes
in only when accepted.

## A URL on its own line

A paragraph that is a URL alone (spaces aside; bare, `<url>`, `[url](url)`
or unlinked; not in a table's cell) may get a card inside it, under the
URL's text, which stays the note's and editable; the Markdown is
untouched. One rule decides which (`rich-embeds.ts`): a provider's player
if a provider knows the URL (and `embeds.players` is on), else a link
preview's card if the host gave `linkPreview` and the preview is in, else
the link as it is. `[https://…]{.nopreview}` keeps the link as it is,
whatever would be drawn. Either card is reached from the keyboard the same
way: ↓ from the URL's line (or ↑ from the block under it) goes into the
card, Enter presses it (plays, or follows the link), ↑ and ↓ leave it for
the note, Escape goes back to the URL. A host draws a card of its own for
such URLs with `addOwnLineCase(editor, (editor, href, paragraph) => card |
null)`, asked after those before it, and `redrawOwnLines(view)` when its
data comes in.

## Link previews

Given `linkPreview`, a URL standing on a line of its own (and not a
provider's) gets a card: the site's name, the page's title, its
description cut to two lines, its image at the right (whole when it is
wider than 3:2), read from its Open Graph tags (`og:title`,
`og:description`, `og:image`, `og:site_name`; the Twitter card's, then
`<title>` and `<meta name="description">`, where those say nothing). A
press on the card, or Enter on it, follows the link. A link in a sentence never
moves the text: its card floats by it when the pointer rests on it, or at
once from Tab with the caret in it. The link popover (the caret in a link)
shows the card under its input when the note does not show it already (a
link in a sentence; a URL marked plain, from the cache or on "Preview"; see
below), and follows the input as it is
edited (after a 400 ms rest, through the cache), so a URL being typed is
previewed before it is applied. Its input has a × that clears it and one
✓ "Apply" (muted until the input differs from the link); an empty target
is no link: applying it, or Backspace or Delete in the already empty
input, removes the link and keeps its text. A link whose text is its
target (a bare URL, `<url>`, `[url](url)`) is that URL: applying another
target changes the text with it (`https://ogp.me/` edited to
`https://ogp.me` is still a bare URL on its own line, not
`[https://ogp.me/](https://ogp.me)`), so its card follows it, from the
cache when the target names the same page (`previewKey`), and the input
naming the same page shows no second card in the popover. The other way too: editing such a link's text in the note (Backspace at the end of a bare URL) edits its target with it, while the text is still a URL; a link written `[text](href)` keeps its target.
While a page loads nothing is drawn, and a page without a preview draws
nothing at all. The card is view state: the note stays as written.

```ts
createEditor({
    // …
    linkPreview: {
        // The host fetches (a browser page cannot reach other origins):
        // a page's preview, or null. `parseLinkPreview(html, url)` reads one
        // from HTML; `decodeHtml(bytes, contentType)` gets the HTML.
        fetch: (url, signal) => myBackend.preview(url, { signal }),
    },
})
```

Nothing is fetched without it. The editor keeps what comes back for a week
(a page without a preview for a day; a fetch that failed, offline or timed
out, is only asked again after a minute, doubling to an hour, or once the
browser is back online), keyed by the page (`previewKey`: the URL without
its `#fragment` or a trailing slash, the scheme's and host's case and a
default port and any `user:pw@` folded, `http` and `https` one; the path's case, the query,
`www.` and other ports kept apart), one
fetch per URL and four in all at a time, eight seconds each; in the vault as `.vault/state/<identity>/link-previews.json`
when there is an identity (`comments.author`, or `linkPreview.identity`),
in memory otherwise (`linkPreview.cacheFile` names another file, or
`false`). A URL that arrives from a peer typing it live (an own-line URL
of the note, or of a suggestion) is asked for only once it has stayed the
same for live mode's `maxWait` (2 s by default), so the parts of it that
arrive as it is typed are not asked of the host. In the demo, URLs under
`https://preview.example.com/` are answered by the dev server from a page
of its own (the scenarios' preview target). Previews are turned off, most
specific first:

- one link: `[https://example.com]{.nopreview}` (the card's × writes it;
  it stops a player too). The link popover then fetches nothing on a
  click into the link: it shows the card only if the cache has it, else
  a "Preview" button that fetches on its press; for a URL on its own line
  the pin, "Show in note" (an icon on the input's line, before Apply, as
  a removed player's "Show player" is), takes the marker away (it stays
  while the target is edited, and applies the edited target too);
- one note: `previews: false` in its front matter: no card, no hover, and
  nothing in or fetched by the link popover (`true` turns cards and hover
  on over the host's default, never over a reader's "off");
- one reader: the settings `linkPreviews.cards`, `linkPreviews.hover` and
  `linkPreviews.popover` (the card in the link popover);
- the host's defaults: `linkPreview: { cards: false }`, `{ hover: false }`,
  `{ popover: false }`.

Without `linkPreview` nothing is fetched anywhere, the popover included.
For a link not marked plain the popover fetches the card of the URL in
its input (the link's, or one being typed) unless the reader or the host
turned `popover` off.

They are on otherwise.

## Sharing

Given `share` (`{ vault, store, device, transport?, keys?, status?, open? }`:
the note's vault, whose log signs as `device`; where a share is kept,
`store(id)`; this device's key from `@joinezco/vault`'s `deviceKey`; the
transport peers are reached by, whose identity is that key), the palette
offers **Share this note…**: a small dialog, keyboard first (↑/↓ choose,
Tab goes from one group to the next, Enter makes the share, Esc closes):
what to share (this note, with the notes it links to, the whole vault) and
who may do what with the link (read, comment and suggest, edit). Enter
makes the share through the vault's `createShare` (the note, what it
embeds, its comments; the vault follows it), shows the link selected for
copying (this device the peer, `open=` the note), and starts replicating
it. **Open share link…** (or `editor.storage.share.open(link)`) joins a
share from its link into `store(id)` and opens its note there.

A share's comments travel with it, both ways, live or not: a comment is
a document in the note's comment folder (`comments/<note's path>/`),
which the share replicates, written through the note's version log (the
vault's on the sharer's side, the share's on a joiner's), and a joiner
reads the comments from the share's own files
(`ShareStorage.heldComments`), read again as the share's log takes a
file. A commenter's and an editor's comments reach the others; a read
link's holder writes none (no composer, no Comment, the log refusing it
anyway). Reactions on a comment, and so a ✅'s resolution, are a file in
the comment's folder (`<identity>.reactions.jsonl`), written through the
same log, so they cross both ways too; a reaction on a note stays the
identity's own state under `.vault/`.

**What a share covers grows with the note** (m5-share-coverage.md): an
embed, a picture or a doodle the sharer puts in the shared note after
sharing is covered from then on, and reaches the holders (and is drawn
there: a joiner's links resolve in the share's files,
`ShareStorage.heldLinks`). Only the sharer's own additions count (typed,
pasted, or a suggestion the sharer accepted with ✓): a file a
contributor or commenter names (an embed, a fence) never crosses, nor
does it when the sharer's later edits carry it. The sharer's replica
signs each addition into the share's auth log (a coverage record), and
every holder serves and takes exactly what the records it holds cover, so
a holder serving another while the sharer is offline serves only what the
sharer covered.

A note in two shares (this note, and with the notes it links to) is live
with both when the reader turns on `live.bridge` (off by default; off, it
is live with one share, and the detail says "live with this link only: the
other link's people are not live with you"): the sharer's replica runs a bridge session on the second share
beside its own and carries each side's typing to the other as its own
(signed by the sharer: A's holders see B's words in the sharer's tint, and
learn nothing of B). A commenter's suggestion on one side is held there
and never reaches the other. While the sharer is away from the note the
two sides do not meet, and a joiner's status says so ("sharer away:
others with this note by another link see your edits when the sharer is
back"; shown only on a note its sharer bridges); the sharer's own detail
reads "Also shared: … · live, bridged". With `live.bridge` off, a holder
of the other link who goes live on the note is answered that it is not
live (the sharer is live by another link) and edits the note as when not
live, saved through its share's sync; its status says "not live: the
sharer is live on this note by another link; your edits are saved". A
joiner whose live start gets no note within the hold's wait ends not live
the same way ("not live: no answer from the sharer"), its held keys typed
in. Open: three typing at the same
moment across the bridge can misplace one side's words
(m5-share-coverage.md).

A link names its sharer's address alone: while the sharer is offline,
the holders who have met keep serving each other (and each other's
copies of what the sharer covered), but a newcomer with the link reaches
nobody until the sharer is back. That is the design: no discovery of
holders beyond the link.

Several shares stand at once, one per note shared: sharing test.md after
sharing.md leaves sharing.md's share open, replicating, its live
connections kept (its peers see the host "elsewhere in the share" while it
is in test.md, and live again when it comes back); a joiner may hold two
links the same way. *Share this note…* on a note shared already (the same
scope) gives a link of its share, and the dialog says so ("Shared
already: a link of the same share"). What the status, the palette and the
editor read as *the* share (`ShareStorage.state`) is the one the note
shown is in: the share whose store the files are (a joiner's), else the
one live mode's session is on, else the one opened last that covers the
note, else (a note no share covers: it may not go live) the one opened
last. `shares()` lists them all; `close(id?)` and `forget(id?)` take one
or all. The host is told of each (`remember({ store, link, joined? })`,
`remember(null, store)` to forget one, `remember(null)` all); the demo
keeps the list across a reload.

While a share is open (or the note is live), beside the toolbar (never in
its field: where the host puts `toolbar.indicators.mount`, else right
after the toolbar; without a toolbar, the note's top right corner) shows
who else is there:
up to three 20px circles with their initials in each one's writer's hue
(the name and role in the `title`; only those in this note: live on it,
or, while it is not live, syncing the share it belongs to), "+N" past
three, and a dot for the
state (synced, syncing, waiting for a peer, a provenance problem in the
danger colour). A press or Enter opens the detail in the menus' surface:
what is shared and what you may do, each person with their role and when
they were last heard from (or, muted, "elsewhere in the share": another
file, or not live), the sync state in words ("synced with 2 peers ·
just now · live · verified"), the provenance warning, then *Edit live* or
*Stop editing live* and *Show who wrote what*; with other shares open
here, a line for each ("Also shared: test.md · 1 peer · live, away").
Nothing shows otherwise
(`share.status: true` shows it always). Comments are written as the device
key's start when the host names no author.

Beside it, a dot says whether the note is saved: shown while a share is
open, while edits wait with autosave off, and while a save takes longer
than a moment; edits in a file shown as code (the settings file) count.
Its menu has *Save now* and the *Save as you type* switch
(`files.autosave`, the reader's choice over the host's `fs.autoSave`);
⌘S saves. A choice made from the chrome while its settings file is open
as code is taken into the view under any edits not yet saved, so the
file's next save keeps both.

## Live mode

A link made from *Share this note…* or opened from *Open share link…*
goes live at once (`live.auto`, on by default; off, the palette's **Edit
live** starts it; the palette offers **Edit live** or **Stop editing
live**, whichever applies). Live mode (with `share` or `live`) edits the note with
the share's other holders at the same time: the note becomes an Automerge
document (`live/sync-plugin.ts`), every pause in typing one change, signed
by this device and judged by every other replica against the share's auth
log: once it has both the auth head and the grant the change names, by the
best role it has seen granted the author (expiry by its own clock). A
contributor's change is applied;
a commenter's is held as a suggestion, shown in the note as what it is: a
change inside a paragraph as a proposed insertion (tinted, its marks and
inline nodes drawn) or deletion (struck); a change across blocks as whole
blocks, the note's struck and the suggested drawn as the blocks they are
(items added to a list are items of that list, numbered on; a fence is a
read-only code window, its name in its field, its language highlighted,
every line tinted as proposed, and fences suggested side by side are one
window with a tab each). A suggestion inside a fence's code is drawn in
the code (struck, and the proposed text after it), a fence removed has
its code struck, each with ✓ and × after its code (codeblock's
`setCodeSuggestions`). An insertion is tinted in the suggestions' own
green (`--ezco-mde-suggestion-color`), apart from the comments' amber and
the deletions' red. For a contributor, ✓ and × stand at the end of each
*run*: one suggester's suggestions with none of the note's own words
between them (a word and the fence after it, adjacent items), in prose or
in code; they take or drop the whole run, and pointing at them (or
focusing one) outlines exactly what a press commits, the suggestions it
brings or drops with it included (titled "Accept suggestion by Carol",
"Accept 2 suggestions by Carol" and "Reject", the suggester's
hue around them; ↓ from the end of the block reaches ✓, ←/→ between them,
Enter presses, ↑ or Escape go back). A suggested fence named by a file no
fence of the note names is a proposed file ("new file"): ✓ puts the fence
in the note and creates the file in the vault; a name the vault has is
said on the card ("a file of this name exists") and ✓ asks which to keep
(your file, left as it is and kept out of the note: the fence keeps the
name with an empty body; or theirs written beside it as a conflict copy
the fence then names): never written over. A hidden path is never
created. A suggester's own changes are in her own note, always (as she
types, and read back from her history on a return to the note or a
reload), drawn as the others see them from the first key: what she adds
tinted, what she takes out struck where it stood, against the note as the
others have it (`LiveSession.pendingBase`, `live/own-suggestions.ts`;
in a fence by its code block, codeblock's `CodeSuggestion.own`).
Her successive edits to one stretch are one suggestion (what she took back
shown nowhere; editing an earlier stretch of hers makes her stretches
again, each one suggestion). She withdraws a stretch with the × at its
end, several with *Withdraw selected suggestions* over a selection, all
with *Withdraw all my suggestions* or the double-× beside a stretch's ×:
her changes leave her note and a `withdraw:` change of hers tells the
others, who drop them (only ever her own: a withdrawal naming anyone
else's is refused). *Stop editing live* puts her note back to the
others' (her pending suggestions stay with the live history, shown again
by *Edit live*). A rejection reaches her, her
text leaves her note, and a notice says who rejected it; a change by a key with no grant is refused and never
forwarded, and the live status says "provenance broken". Each peer's caret
shows with its name (`live.presence`), inside a fence too, and their
selection under it in their hue, translucent, as it changes (sent with
the caret, at its throttle) and gone when it collapses: in prose an
inline tint over the range, across blocks too; in a fence drawn by the
code block (codeblock's `setPeerCarets`, fed from the fence's inner
decorations), a fence the selection runs through shaded whole with no
caret in it (`PeerCaret.caret: false`). **Show who wrote what** tints each
writer's text in a colour of their own (`live.showAuthors`), and names them
and when on hover. The history is kept beside the note (`.vault/live/<id>/`
in the share's store), so **Stop editing live** and Edit live again go on
from it; an edit made to the file meanwhile comes in on re-entry as a
change of the importing device. One replica writes the file (among the
contributors heard from in the last 30 s: the sharer if it is one, else the
lowest device key), so the file stays the note's render and no replica's
write comes back as an edit. A read link's holder sees the live note and
cannot type in it ("read only"). A fence named by a file holds the note's
text while live (the document is the source of truth: it reads no file,
and a name given in its field is the fence's, for everyone); the replica
that writes the note writes a named fence through to its file a moment
after it changes, only for a file the share covers (or one its person
consented to) and never a hidden path or the note itself: a fence a peer
names after any other file is shown to that person as a proposed file
(✓ writes it). A file the writer's own person names in a fence's field is
theirs: created and written as when not live, nothing asked. A file the
share covers that this replica holds, named in an empty fence's field
here (or by the fence rule's own name, ```` ```name ```` and a space),
has its text read into the fence
once, as this person's edit, so everyone's note has it (`~~~` opens a
fence as backticks do). A file is written only while it still holds what this
replica last read or wrote there; a file changed elsewhere is never
written over (an edited fence's text goes to a conflict copy beside it).
An inline node's marks (a bold wikilink) are carried with it.

A live session is the note's, not the editor's. Opening another file (a
note, the settings file, a code file) or closing the note ends it first:
what was typed becomes its last change, and nothing of the other file is
sent, no caret is drawn or sent there, and the others are told this
holder is away (their caret of it goes; their status shows it elsewhere
in the share). Coming back to the note, live mode starts again by itself
from the history, on the same connections, with what the others did and
suggested meanwhile. Live mode starts only on a note the open share
covers (*Edit live* is not offered elsewhere), and ends at once if the
share open in the editor changes. A peer's caret is sent to a peer who
connects, and a caret in the hidden front matter (where an opened note
puts it) is drawn where the note's text begins.

## Tabs and splits

`createWorkspace` (`src/lib/workspace/`) lays out panes of editors: each
pane a group of tabs, each with an editor of its own, the panes split side by side or
stacked. A host that wants none of it calls `createEditor` as before.

```ts
import { createWorkspace } from '@joinezco/markdown-editor'

const workspace = createWorkspace({
    element,                 // the area the panes fill (give it a size)
    open: 'index.md',        // the first tab
    editor: () => ({ fs: { fs: vault.fs, autoSave: true }, search: vault.search, files: vault.files, links: { resolver: vault.links, index: vault.links } }),
    keys: 'native',          // a host whose keys reach the page (eznote): ⌘T, ⌘W, ⌘⇧], ⌘⇧[
    chrome: 'window',        // the top panes' heads are the window's title bar (below)
    // tabsPlacement: 'side',   // where the tabs were left, until `layout.tabs` is read (below)
    // tabs: (init) => myTabGroup(init),       // the tab model (`TabGroup`), `createTabGroup` by default
    // splits: (container) => myLayout(container), // the layout (`Splits`), `createSplits` by default
})
```

- A pane's tabs are drawn by codeblock's tab strip (`TabStrip`,
  `tabStripStyles` in its `panels/tab-strip.ts`), the one a code window
  draws its tabs with, in the toolbar of the pane's editor
  (`toolbar.tabs`, `EditorTabs`, which a single editor may use too): the
  shown tab is the field, the others beside it with their ×, "+" after
  the last, a dot in place of the × while a tab's file has unsaved edits.
  A tab's icon and name stand at the same place in it whether it is shown
  or not (a code window's first tab alone keeps the gutter's column).
- Each tab keeps an editor of its own (made when the tab is first shown):
  a press on a tab shows that editor and hides the one before, loading
  nothing, so its caret, selection, scroll, undo history and unsaved edits
  are as they were left (a switch writes nothing; autosave writes as it
  would). A closed tab's edits are written, then its editor goes.
  `pane.editor` is the shown tab's, `pane.editors()` every tab's;
  `workspace.subscribe` says `editor` when one is made and `show` when a
  pane shows another. New tabs open at the end.
- The field opens a file in the shown tab (so do a link and the file
  tree); ⌘/Ctrl+Enter or ⌘/Ctrl+click on a file's row opens it in a new
  tab, or shows the tab that already has it (only where the host opens new
  tabs: `EditorTabs.openInNewTab`, `ToolbarHost.newTabs`; in a code window
  they are Enter and a click); "+" or `keys.newTab` opens an empty tab, its field focused with the
  dropdown open.
- `keys.splitRight` (⌘\ / Ctrl+\) and `keys.splitDown` (⇧⌘\) halve the
  pane: the new one after it (inline-end: right, or left in a
  right-to-left page; below), an empty tab in it, its field open. The
  handle between two panes resizes them by drag (each kept to 15 % or
  more), a double-click gives halves back. Panes are placed by logical
  properties in one container and never moved in the DOM, so a split or
  a resize draws nothing in them again.
- Closing a pane's last tab closes the pane (its neighbour takes the
  room); the last pane keeps an empty tab instead. The strip's tabs are
  not reordered by drag (TODO); the list in the side panel is (below),
  and the strip follows its order (`TabGroup.move`).
- `keys.nextPane` (⌥⌘O / Ctrl+Alt+O) and `keys.previousPane` (⌥⇧⌘O)
  move the focus to the next pane and the one before, round the end, into
  its shown file where its caret was (an empty tab: its field).
- The keys (`keys.newTab`, `closeTab`, `nextTab`, `previousTab`,
  `splitRight`, `splitDown`, `nextPane`, `previousPane`: Keys below) work
  from anywhere in a pane.
- With little room (a narrow window, many tabs, long names; m8 C6), in
  order: (a) every tab at its natural width, a name capped at 22
  characters; (b) the tabs that are not the shown one shrink together,
  their names cut with an ellipsis, down to their icon, four characters
  and the ×; the shown tab (the field, where a path is typed) shrinks
  last, to fourteen characters, or the strip's width where that is less.
  A floor is never wider than the name, and icons, dots and × never
  shrink. (c) Every tab at its floor and still no room: the strip scrolls
  sideways (the wheel, a touch drag, the keys that switch tabs), the shown
  tab kept wholly in view when it is shown, when the bar resizes and when
  a tab opens, and an end with more past it fades. Scroll rather than a
  menu of the tabs that do not fit: the strip already scrolls and keeps
  its place across a switch, and the palette lists the tabs by name; a
  menu would be a second way to do the same. "+" stands after the strip,
  outside what scrolls (`ToolbarHost.addAfterStrip`): after the last tab
  while they fit, at the strip's end once it scrolls, never over a tab.
  A long path typed in the field scrolls inside the field. A code
  window's strip keeps scrolling as before (its tabs do not shrink: a
  fence's first tab keeps the gutter's column, and short names such as
  `js` would gain room from a floor).
- A pane says which edges of the workspace it stands on (`data-edges`:
  `top`, `bottom`, `start`, `end`), for a host whose chrome meets the
  panes there (the demo's title bar: the traffic lights before the tabs
  of the top-start pane, the app's menu button after the top-end pane's). A
  host keeps room there with two custom properties on any ancestor,
  `--ezco-mde-head-inset-start` and `--ezco-mde-head-inset-end` (0 by
  default), added to the head's own 8px at the start of the top-start
  pane's head and the end of the top-end pane's: nothing of the strip or
  "+" stands in that room. `chrome: 'window'` (`ezco-mde-workspace--window`)
  makes the top heads a window's title bar: `--ezco-mde-head-height` tall
  (40px) with its hairline. Everything a head holds is **vertically
  centred** in it, on the middle of the row over its hairline: the tabs
  (boxes 26px tall with the same air over and under them, the shown one
  on the note's surface), their names, "+", the side panel's button and
  the search pill. A host centres its own controls over the bar on the
  same line, half of `--ezco-mde-head-height - 1px` down, and they are
  one line with the names. (A code window's bar in a note keeps its tabs
  standing on its floor.) The demo sets the insets from its lights
  (72px) and the menu's button (46px) and the height (35px), nothing
  else of the heads.
- The demo's window is a workspace by default (`?notabs`, or the
  header's "single editor" link, for the one editor), its title bar the
  top panes' heads; eznote's window is one.

### Tabs in the side panel

The setting `layout.tabs` says where a workspace's tabs are: `top` (the
default), the strip in each pane's bar, or `side`, a list at the top of
each pane's side panel (what browsers call vertical tabs). It is one
choice for the whole workspace and applies at once, without a reload:
from the settings file, the palette ("Show tabs in side panel", "Show
tabs in top bar"), `workspace.setTabsPlacement('side')`, or
`setTabsPlacement(editor, 'side')` for a control that holds an editor and
not its workspace (the window's menu, the settings page);
`tabsPlacement(editor)` is the wish, `null` for an editor in no
workspace.

- **The list** (`src/lib/workspace/side-tabs.ts`) is the first section of
  the pane's side panel, above the outline, a hairline between them; no
  heading (it is named "Tabs" for a screen reader). One 28px row a tab:
  the file's icon in the row's ink (no colour of its own), its name
  without its folder, and at the row's end one slot that holds a dot
  while the tab has unsaved edits and the × on the row pointed at,
  focused or shown (a shown tab with unsaved edits keeps its dot until
  pointed at). Names are the ink at 82%; two tabs of one name show their
  folders after it in the muted ink (`notes.md  work/`); a long name ends
  in an ellipsis, the whole path in the row's tooltip; an empty tab reads
  "Untitled". "New tab" is the last row, pinned under the list.
- **One strong mark.** The shown tab is the accent's solid fill, its
  name in the accent's foreground, at the others' weight (nothing chosen,
  shown or current is bold anywhere in the chrome: its fill or colour
  says so; `selected-weight.test.ts` holds the table). Under the list the
  outline's current heading is the quiet one: a faint tint of the accent
  with a 2px bar at its start, its words in the ink (with the tabs in
  the bar it keeps its solid fill). The file tree's open file is not
  changed.
- **A press** shows a tab and puts the focus in its note; the × or the
  middle button closes it. The list is one element for the pane, moved
  to the shown tab's panel with its scroll, so the row pressed does not
  move.
- **Many tabs**: the section is at most 40% of the panel's height (never
  under five rows and "New tab" where the panel has that much); past
  that the rows scroll inside it, an end with rows beyond it fading (and
  a thin scroll thumb while the pointer is over the list), and the shown
  tab is brought into view when the list is first drawn and when it
  changes. It stays at the
  panel's top while a long outline or file tree scrolls under it.
- **Order**: drag a row (after 4px a line shows where it will land;
  Escape cancels), or Alt+↑ / Alt+↓ on the focused row. Not built:
  dragging a tab to another pane's list, and reordering by touch.
- **Keys**: the list is one Tab stop (the shown tab's row); ↑ and ↓ move
  the focus through the rows and on to "New tab", Home and End go to the
  first and last tab; Enter or Space shows the focused tab (the focus to
  its note); Delete or Backspace closes it, the focus staying in the list
  on the row that took its place. `keys.newTab`, `closeTab`, `nextTab`
  and `previousTab` work as with the strip.
- **The bar** then draws no tab, no "+" and nothing that says the
  note's name (the list beside it does): the side panel's button at its
  start and, centred on the bar, a quiet **search pill** (a magnifier,
  "Search files and commands", `keys.palette` as a keycap; 24px tall,
  320px wide and never more than 40% of the bar; under 520px of bar the
  magnifier alone). The pill is the toolbar's field at rest: pressed,
  or focused by its key or by Tab, the field is drawn in its place as
  it ever was (the path, its list, a rename, `settings/`), and the pill
  is back when the field rests. Centred on the bar, not on the note's
  column, so it stands in one place whichever tab is shown.
- **The panel's place**: while it lists the tabs the panel is a column
  at the pane's start edge, as a window's sidebar is: a hairline down
  its inner edge for the body's whole height, its rows inset 8px on both
  sides. The note keeps its column (with the tabs in the bar the panel
  is centred with the note). So the list is in one place whichever tab
  is shown, a file shown as code included.
- **Where there is no panel beside the note**, the pane's tabs are in its
  bar as with `top`: the reader hid the side panel (`layout.sidePanel`),
  the pane is under 720px wide (a split's panes often are), or the host's
  editors have no side panel at all (neither `sidebar` nor `fileTree`).
  Tabs are never out of reach. A narrow pane's drawer lists the tabs too
  while it is open; choosing one closes it.
- **Splits**: each pane lists its own tabs in its own panel; nothing is
  shared between panes.
- **At launch** the setting is read a moment after the first frame (it
  is in the vault's files). A host that keeps its own copy of the last
  choice gives it as `createWorkspace({ tabsPlacement })` and hears a
  change as the `tabs` event of `workspace.subscribe`, so the window
  opens as it was left instead of moving its tabs once the files answer
  (the demo and eznote keep it in localStorage, as eznote keeps its
  theme). The settings have the last word once read.

## The test surface

`editor.storage.testing` (`src/lib/editor/testing.ts`, `testingOf(editor)`)
is what a test waits on instead of sleeping. Read-only; nothing in it
changes the editor.

    const { busy, live } = editor.storage.testing.state()
    await editor.storage.testing.whenIdle({ timeout: 10_000 })

`state()` gives `file` (path, loading, held input, unsaved, saving, shown
as code, version), `blocks` (code blocks, those still reading their
file, and `self`: those naming the note itself), `languageServers`
(codeblock's servers on the page: `language`, `views` using it, `state`
`starting` or `running`, `builtIn`; a built-in one leaves the list a
stop delay after its last view goes), `save` (the open file's `state`, saved, dirty or saving, and `autosave`), `status` (the live status's
words), `live` (on, suspended, ready, readOnly, owner, `pending` edits
not yet a change, `working`, `waiting`, `changes` held, `heads`,
`lastFlush`, `beats`, `people` here or away, `connections` (each live connection's other key and when it was connected: a replaced one shows a later `since`), `connects` (connections given to the session since it started: one per peer while none is replaced), `carets` (each person's,
as placed here), `drawnCarets` (as drawn), `drawnSelections` (each person's selection as
drawn: `key`, `from` and `to` read from the drawing, in prose and in
fences, the `text` under it, a newline between pieces that are not
adjacent, and the `rects` it is drawn in, so a test checks the boxes
against its own coordinates of the range's ends) and `self` (this page's own
caret): each a `CaretPlace`, `pos` (the note position) and `anchor` (the
selection's other end), and inside a fence `fence: { pos, index, path,
line, column, anchorLine, anchorColumn }` (`line` 1-based, `column` the
characters before the caret on its line; `suggestion` for a suggested
fence's window); a drawn caret and `self` add `rect` (the bar's box, or
the caret's) and `charX`, the x of the edge of the character it follows
(at a line's start, precedes), from a DOM `Range` over the drawn text, so
a test asserts the drawing against the report (`fc-cursor-api`), `presencePending`, `suggestions` held and
drawn, `refused`, `away`: the notes left live, one per share, with the
connections kept for each, `bridges`: one per other share of the note this
replica bridges (its id, peers connected, `ready`, change count), `notLive`: why the last live start ended
not live without its note (`other-link`, `no-answer`), `received`: the live envelopes received
lately, by the share whose channel brought them, `doc` the note's id), `toolbar` (the field's text, the text its list last
answered, whether a search runs, its status line: "Joining…", "Not
opened…"), `popover` (the link popover's input, the URL its preview shows,
whether one is pending), `media` (players drawn and loaded, their frames
loaded, images and those loading: not part of `busy`), `doodles` (each
doodle's file, its strokes as drawn, `author/t` in order, whether a stroke
is being drawn, the refusal said, the `brush`: ink, colour, size, tip,
opacity; the `tips` offered and whether the brush's `panel` is open), `share` (the current
share's id, role, peers, joining, and `all`: every share open here),
`previews` in flight, `previewsAsked` (the URLs whose preview was asked of
the host, in order), `workspace` (the panes' tabs, files and boxes,
the focused pane, the splits' directions and fractions, a handle held, tab
loads and closed tabs' writes under way (`switching`) and hidden tabs'
editors with a write pending (`behind`): busy as `workspace`; null for an
editor alone),
`comments` (threads, the note they were read for, those open and the one
looked at, a posted one about to open (`revealing`), tags drawn and
unread, `hovered`: the comments whose ranges the pointer lights, and
`scrolling`: the note sliding smoothly for a card, its controls still
moving), `history` (the history panel: open, its entries
with who, when, the words added and taken out and the quote, a restore
of which entry, the one selected and the one shown in place of the note
with what is drawn of it, why this editor may not restore, the last words
said, the restores and undos written; busy as `history` while it reads,
writes or records a save), `userCss` (the style sheet named by `editor.css`: its path,
applied, the problems said, how many times its text was put in; a read is
busy as `user-css`), `restore` (the host's preparation of the vault,
`showVaultProgress`: the last `done`/`total` said, kept after the end,
`active`, and whether the title bar's line is `drawn`; busy as `restore`
while active; null when none was said), `settings` (choices being
written, `writing`, busy as `settings`; `trouble`, the first line of what
is wrong: a choice refused, a settings file that does not parse),
`automatic` (the rule of the last automatic transaction while nothing
else has happened, `last`, and the rule whose key an undo armed, `armed`)
and `busy`: the reasons it is not
idle (`settings`, `loading`, `blocks`, `comments`, `held`, `save`,
`live-typing`, `live-work`, `presence`, `joining`, `preview`,
`fence-files`, `workspace`, `user-css`, `restore`, `history`, and
`host:<name>` for a host's work). Two pages are in step when both are
idle and their `live.changes` agree.

`watchChrome()` starts counting what the page's chrome panels do to their
DOM (the outline, the file tree, the comments panel, the links panel, the
title bar's toolbar, the indicators' slot, the history panel;
`CHROME_PANELS`), and
`chromeMutations(reset)` reads it per panel: elements added and removed,
text changed, whether a panel's root was taken out, and a few samples of
what went. Watching only (a `MutationObserver` on the document): the way a
scenario asserts that nothing flashes (typing redraws no panel's rows).

A host's own work that moves what the editor shows (the demo's vault
indexing, after which the comments panel lands) is counted as busy with
`testingOf(editor).track(name, promise)` (`host:<name>`) until it settles.

Live mode's timing windows are host options (`LiveHostOptions`: `pause`,
`maxWait`, `heartbeat`, `liveFor`, `presenceTiming: { throttle,
heartbeat, forget, sweep }`; `ShareHostOptions.joinTimeout`), the
editor's defaults unchanged; `FAST_LIVE_TIMING` holds small ones (the
heartbeat, liveness and presence windows; not the flush pause), which
the demo takes with `?timing=fast` (the scenarios' default). They are not
settings: nothing a reader would choose. A join answered after the
toolbar's window (its "Not opened: no peer answered…") still opens the
note, live, as one answered within it. The demo's `?relayDelay=<ms>`
(with `&relayDelayOn=<channel prefix>`) has the dev server's relay hold
what the page sends, a slow peer made without loading the machine
(scenarios/accept-load).

## Keys

- ⌘P / Ctrl+P: the toolbar as a command palette (files by name, notes by
  text, opening at the match). ⇧⌘P / Ctrl+Shift+P, or `>` typed (or a
  copied `> Save` pasted) first: its command mode, the editor's actions
  by name under the command glyph, "Commands" in the empty field;
  Escape leaves it. Actions only (save, save as you type, the panels,
  sharing and live mode, the host's own): a block to insert is the `/`
  menu's (`SlashCommand.kind`: `insert` for `/`, `action` for the
  palette; unmarked, a host's command is an action). Firefox (and Zen) open a private window on
  ⇧⌘P without telling the page, so there, and in Safari, the commands'
  key is ⌥⌘P / Ctrl+Alt+P. Every key here is a setting (`keys.palette`,
  `keys.commands`, `keys.blockMenu` for ⌘/, `keys.comment` for ⌥⌘M,
  `keys.history` for ⌥⌘Y, the history panel; and the marks' keys,
  `keys.bold`, `keys.italic`, `keys.strike`, `keys.code`, and `keys.link`
  for ⌘K), a
  ProseMirror key name (`Mod-Shift-p`) read at each press; a key the
  reader chose is used in every browser. The field's tooltip names the
  keys in effect.
- In the palette, Backspace or Delete on an empty field leaves the mode
  it is in (commands, settings at `settings/`, browsing at `/`, naming a
  file, a question such as "Delete …?") for the plain palette, as ⌘P
  opens it. Deeper in a folder Backspace goes up one; Delete on a file's
  row still asks to delete the file.
  A question (delete a file, replace one on save-as, create or rename,
  clear the vault) is asked in the list: the field says one word
  ("Delete?"), the act and its "no" are rows ("Delete \"a.md\"", "Cancel"),
  the act selected; Enter takes the selected row, the arrows move, Escape
  or a click elsewhere is the "no" (codeblock's `ToolbarCore.askInList`,
  so a code window's toolbar asks the same way).
- A share link typed or pasted into the field (where the host gives
  `share`): "Open share link" first and selected, with what it grants and
  the note it opens; Enter joins it. Escape, an arrow or typing on
  declines, and "Open as share link" stays among the results.
- `/`: slash commands; `:` then two letters: emoji; `[[`: link to a note.
- In a terminal every key is the shell's (arrows, Escape, Ctrl+C); the
  caret arriving in one by the arrows or a click puts the keys there, and
  a click outside takes them back to the note.
- `---` on a note's first line: front matter, or a divider (it asks);
  anywhere else a divider at once.
- A path after a backtick (`` `./src/li ``, `~/`, `../`, `/`, or bare,
  `` `src ``: the note's folder, else the root) or as a link's destination
  (`[the file](./src/li`), three characters on: the vault's matching files
  and folders, drawn as the toolbar's browser draws them; Tab or Enter
  fills one in, a folder going on inside it, a file finishing the code
  (naming the file, not linking it) or the link.
- ⌘P / Ctrl+P, then the file's name (or nothing, for the open file):
  "Delete …" asks, Enter deletes. The Delete key on a result does the same.
  The list stands in sections, a line between: the files found (the one
  the name is exactly first, whatever else mentions its words), the file's
  commands (save, create, rename, open, import, delete), the editor's, and
  Settings last. "Show more" keeps the selection where it was. Each row is
  one line, a long path cut with an ellipsis and shown whole on the
  selected row; the rows' icons stand in the field's own icon column.
- ↓ from a URL on its own line: into its card (a player, a preview); ↑
  and ↓ leave it, Escape goes back. Tab with the caret in a link in prose:
  its preview as a floating card; Enter follows, Escape comes back. Not in
  a list or a table, where Tab indents or moves on.
- ⌘/Ctrl+Enter or a click: follow a link. Backspace after a wikilink: edit its
  source. A link ends with its text: what is typed after a pasted URL is
  text; "Link" in the selection menu takes the link off what is selected.
- `` ` `` around text makes it code, the closing one first or last: with a
  lone backtick after the caret, a backtick typed closes the pair around
  what is between. Over a selection, `` ` `` makes it code and `[` brackets it.
- In a list, Backspace in an empty item takes the item away and nothing
  else (the items after it keep their place and depth; ⇧Tab takes items
  out of a list). Enter in an empty item leaves the list.
- ⌘⇧E / Ctrl+Shift+E: show or hide the file tree (nothing of it shows until
  then; `fileTree: { open: true }` starts it open). In it: arrows, Enter, F2
  to rename, Delete (asks first), ⇧F10 or the menu key for the row's menu
  (New note, New folder, Rename, Delete; a right click opens it too, on the
  blank space the vault's), Escape to close it and return to the note.
  New note and New folder are also the quiet "+" at the panel's top right
  (shown while the panel is pointed at or focused, always on a touch
  screen) and, in an empty vault, ⇧F10 on its one line; the palette has
  "Create new file" (the toolbar's) and "New folder".
- ⌘⇧L / Ctrl+Shift+L: show or hide the backlinks under the note (`links:
  { panel: { open: true } }` starts them open).
- ⌘⌥M / Ctrl+Alt+M: comment on the selection. In a comment box,
  ⌘/Ctrl+Enter posts, Escape puts it away (what was typed kept as a
  draft) and Backspace or Delete in the empty box gives the draft up; in
  an open comment, Escape closes it.
- In a workspace (Tabs and splits): ⌥⌘N / Ctrl+Alt+N a new tab, ⌥⌘W /
  Ctrl+Alt+W close it, ⌥⌘. and ⌥⌘, (Ctrl+Alt+. and ,) the next tab and
  the one before, ⌘\ / Ctrl+\ a split right, ⇧⌘\ / Ctrl+Shift+\ a split
  down, ⌥⌘O / Ctrl+Alt+O the next pane and ⌥⇧⌘O the one before. A browser keeps Ctrl/⌘ with T, W and Tab for itself; Ctrl+Alt+T is
  the desktop's terminal (GNOME, Ubuntu, KDE, ChromeOS); Ctrl/⌘+Alt+[ ]
  and Ctrl+Shift+[ ] are CodeMirror's fold keys. eznote (`keys: 'native'`)
  gets ⌘T, ⌘W, and ⌘⇧] ⌘⇧[ on a Mac, Ctrl+Tab and Ctrl+Shift+Tab
  elsewhere. A key whose action does nothing (the next tab with one tab)
  is left to what else binds it; AltGr (Ctrl+Alt on Windows) never acts.
  All are settings (`keys.newTab`, `closeTab`, `nextTab`, `previousTab`,
  `splitRight`, `splitDown`).
- ⌘⌥B / Ctrl+Alt+B (`keys.sidePanel`): the side panel beside the note (the
  outline, the file tree) hidden or shown; in a pane under 720px, its
  drawer over the note opened or closed.
- ⌘⇧M / Ctrl+Shift+M: every comment in a panel beside the note, or the
  panel put away.

## Settings

What the editor does by default, a reader may want otherwise: where
comments show, how far a card steps out, the face the note is set in,
whether a note's properties fold and what their line shows. Those are
settings, kept as files in the vault (`.settings/<user>/`, YAML; [docs/settings.md](docs/settings.md)
has the design), in scopes: everywhere, this device, this editor
instance (`settings: { instance: 'notes-pane' }`); a more specific scope
wins. The settings page ("The menu and the settings page", below) is
where a person changes them. For every one of them, technically: type
`settings` in the toolbar for them as switches and values (the
scope a change goes to first, the file to open last); or open the file
as code, with completion, checking, hover and colour from the schema
(read and written as a plain file of the filesystem even where the editor
has a version log, which keeps no hidden path). YAML is coloured, keys
and plain values (codeblock's YAML support), in that file and in every
fence of language `yaml` alike. The panel's own
switches write the same files. A file edited by hand, or by a sync from
another device, reaches the editor as it changes. `settings: false`
leaves every choice the editor's own, and the panel's choices in this
browser as before.

## The menu and the settings page

A host's title bar ends in a chevron: the app's menu (mission 10; where
the light / system / dark switch stood). One implementation, plain DOM,
which a host mounts where it wants it:

```ts
import { createAppMenu } from '@joinezco/markdown-editor'

const menu = createAppMenu({
    workspace: () => workspace,       // or `editor: () => editor` without one
    about: `${pkg.name} ${pkg.version}`, // the last line: which build
})
titleBarEnd.appendChild(menu.element) // a 28×20px button; `menu.destroy()`
```

What is in it, and why:

| row | does | why it is there |
|---|---|---|
| **Theme** (light, dark, auto) | a segmented control in the row: ←/→ or a press, applied at once, the menu staying open | it is what the button replaced |
| **Hide side panel** / **Show side panel** (⌥⌘B) | `toggleSidePanel` on the focused pane's shown editor; its words follow `sidePanelShown`; no row in an editor without side panels | the panel must be findable when it is hidden |
| **Show tabs in side panel** / **Show tabs in top bar** | `layout.tabs` (`setTabsPlacement`); only in a workspace | the setting where it is looked for, beside the panel's own row |
| **Command palette…** (⇧⌘P) | the toolbar's field at its commands | the palette is the way to everything else and nothing on screen says it exists |
| **Keyboard shortcuts** | the settings page at its Shortcuts section | the keys are settings nobody could discover |
| **Settings…** (⌘,) | the settings page | asked for |
| *eznote 0.1.0* | a quiet line, not an item | which build is the first question of a report |

Left out on purpose: a new note or tab (the "+"), splits, the comments
panel, export and import (the palette's), help links, updates. Each key
shown is the key in effect (`keyFor`). The
button opens by a press (nothing chosen, no ring) or by Enter, Space
or ↓ (the keyboard on the first row: the chosen theme's segment);
Escape gives the focus back to it.

**The theme is a setting**, `appearance.theme` (`auto`, `light`, `dark`),
written by the menu and the settings page to the device's scope. The
editor applies nothing: **the host does**, hearing the setting:

```ts
const apply = () => {
    const theme = workspace.settings.get('appearance.theme') ?? 'auto'
    if (theme === 'auto') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    // …and `setCodeblockTheme({ dark })` on every editor, the window's own theme
}
workspace.settings.subscribe(apply)
apply()
```

**So is the chrome's design**, `appearance.borders`: `lines` (the
default: hairlines round bars, panels, cards, menus and fields) or
`none`, the borderless design, where tints, space and shadow tell the
window's parts apart ([docs/borderless.md](docs/borderless.md): the
tokens, the surface steps in numbers, every line it keeps and why). The
settings page (Appearance, "Borders") and the palette ("Use borderless
design" / "Use lines design") write it, and the host applies it beside
the theme:

```ts
// `data-borders` on the root, kept on the setting; `key` names the
// host's own copy in localStorage, painted at once (the settings are
// read after the first frame) and kept as their mirror.
applyBorders(storedBorders('my-app-borders'))   // as the page loads
const stop = followBorders(workspace.settings, {
    key: 'my-app-borders',
    loaded: () => !!workspace.settings.current()?.config,
})
```

`workspace.settings` (`get`, `set`, `unset`, `subscribe`, `current()`) is
one face for the settings of a workspace's editors, which are a store
each over the same files: it follows the focused pane's shown editor, and
a choice written through it reaches the other editors at once (they read
the files again when the write lands, without waiting for the files'
watch). A single editor's host uses `settingsOf(editor)` the same way.
eznote keeps a copy of the theme in `localStorage` only to paint from
before its vault is read, and gives it to the settings as the host's
default (`setHostDefault`); the demo keeps nothing of its own.

**The settings page** is the settings as a person changes them, laid out
as a macOS settings window: a sidebar of sections (a column the height
of the page at its left edge, each section's icon white in a coloured
tile) and a pane whose cards stand
in one centred column of at most 640px, each row a label in plain words,
one quiet line and a control (a switch, a segmented control, a pop-up, a
slider between two words, a field) on the row's centre line. Its
surfaces are the app's own: the page paints no ground (it stands on the
note's), the sidebar is a side panel like the tab list's and the
outline's (the note's surface, their hairline down its inner edge, their
width, insets and rows, its first row the rows' inset under its top),
and the cards alone have a fill (the ink at 3% over the ground, in the
menus' hairline), which is what makes them cards in both themes. Under 720px the sections are a row
of pills over the pane, which scrolls and fades at an edge with more
past it. The page takes the focus itself when it opens and draws no
ring: the chosen section is marked by its fill, and a ring is the
keyboard's (Tab, or an arrow, moves to the sidebar). A settings page has
no outline, so the outline's panel is not drawn beside it; the files and
the tabs' list stay. A change applies at once (no Save); a value that is a choice has a Reset
(↺, on the row's hover and focus) that takes it out of every scope
holding it (the default again); a row says when a more particular scope
than the one being edited has its own choice, which hides what is
written; a number field left empty or half typed writes nothing; a
choice made while the settings file is open as code in another tab goes
through that tab's editor (refused, with words, while its unsaved text
does not parse); a write that failed is said on the row, with "Repair the settings
file" when that is the cure. It opens as a tab titled Settings with a cog
(`workspace.openSettings(section?)`: one per workspace, shown again when
asked for again, closed like any tab; a file opened in the tab takes it
over as it would a note's), from the menu, by `keys.settings` (⌘,) and by
the palette's "Open settings" (the editor's `openSettings` command). An
editor without a workspace shows it in its note's place
(`showSettingsPage(section?)`, `hideSettingsPage()`), with a Done button.
The tab is no file: its path is the reserved `SETTINGS_TAB`, for which
the workspace gives the tab's editor no file and shows the page; the
persistence layer never hears the name.

What it covers (a section only where the editor offers its settings: no
Comments while comments are off, no link previews without `linkPreview`,
no Sharing without `share` or `live`, the store only with
`browserStorage`):

| section | settings |
|---|---|
| Appearance | `appearance.theme`, `appearance.borders` (Lines / Borderless), `editor.font` (a pop-up: Default, Serif, Sans-serif, Monospace, each written as a CSS font-family list, and Custom… with a field; any other value in the file shows as Custom), `editor.measure` |
| Layout | `layout.sidePanel`, `layout.tabs` (in a workspace) |
| Typing | `typography.emDash`, `.ellipsis`, `.doubleQuotes`, `.singleQuotes` |
| Notes | `files.autosave`, `frontMatter.collapsed`, `frontMatter.summary`, `history.gap` |
| Comments | `comments.panel`, `.anchored`, `.showResolved`, `.openOnClick`, `.inline`, `.beside` |
| Links and media | `linkPreviews.cards`, `.hover`, `.popover`, `embeds.players`, `embeds.media` |
| Sharing | `live.auto`, `.showAuthors`, `.presence`, `.bridge` |
| Shortcuts | every `keys.*`, read-only, as keycaps (the key in effect); "Change in the settings file" |
| Advanced | which scope the page writes (This device, Everywhere, This app), `storage.backend`, the settings file's path and "Open settings file" (as code, in a tab of its own), "Repair the settings file" |

**Left to the files** (said on the page under Advanced, in one
sentence): `editor.css`, `frontMatter.quiet`, `comments.step`, the keys'
own values (a key recorder is a TODO), and what the editor keeps there
for itself (`doodle.colours`, `doodle.customTip`). The page is one table (`SECTIONS` in
`extensions/settings-page.ts`: path, label, hint, control); a setting
added to the schema is given a row there or added to `LEFT_TO_FILES`,
and a test holds the two against the schema. The toolbar's settings mode
(`settings/` in the field) and the files opened as code stay as they
were: the technical editor, one press from the page.

## The whole vault: export, import, clear

`toolbar: { vault: {} }` adds three commands to the Commands mode, after
*Import file(s)* and *Import folder*: *Export vault* (every file, the
version log, comments and settings, as one zip the browser downloads;
`vault.save` takes the bytes instead), *Import vault* (a zip chosen,
written into the vault, which must hold nothing but settings: there is no
merge) and *Clear vault* (asks first, in the list, with what is about to
be lost counted by kind). Off unless given: a host whose files are a
folder on a disk may not want a command that empties it. The archive is
storage's (`exportVault`); together they are how a vault moves from one
browser store to the other (`storage.backend`: export, clear, switch,
reload, import; [docs/settings.md](docs/settings.md)). In the demo, a
cleared vault is left unseeded until an import.

*Clear vault* with a share open ends the share first: live mode stops
(the peers are told the sharer left), the share is closed and its host
told to forget it (`ShareHostOptions.remember(null)`: not opened again on
reload; every share open here, when there are several), the note is closed and the field names none, then "Cleared the
vault" is said. A share does not survive the switch recipe: its store
(the replicated copy, the peers' grants) is kept beside the vault, not in
it, so the archive does not carry it, and a store switched to has none.
The files come back with the import (the peers' words in the note
included); the old link opens nothing (a peer pasting it is told "Not
opened"); share the note again for a new link.

On a peer that joined a share the commands act on the person's own
vault, never on the share's copy the editor shows (`ShareStorage.joinedFrom`):
*Export vault* packs the vault, *Import vault* writes into it, and
*Clear vault* first leaves the share (as *Leave share* does) and then
clears the vault; with nothing in the vault to clear (a `?join` page's)
it does nothing and says so, the share left open.

*Leave share* (Commands, offered on a peer that joined one): live mode
stopped (the host told), the share shown closed and forgotten (another
joined share stays open, its note left live) (a reload does
not join it again), the editor back on its own files, on the note it had
open before the join when that is there. Pasting the link again joins
again. In the demo a joined share is otherwise kept across a reload and
joined again, live only if the person had not chosen "Stop editing live".

## Type and theme

The note is set in `--ezco-mde-font`, Source Serif 4 by default. The
package ships the face (`import '@joinezco/markdown-editor/fonts.css'`,
the two variable files under `fonts/`, OFL licensed); without that import
the system serif stands in. A host sets the token to use its own face,
and a browser fetches a face only once text is set in it, so one that
does never downloads ours. The chrome around the note (menus, panels,
cards) is set in `--ezco-mde-chrome-font`. Colours follow `data-theme`
(`light`, `dark`) on the root or the editor, or the system when there is
none; every colour is a `--ezco-mde-*` custom property. Edges, surfaces
and shadows are semantic tokens (`--ezco-mde-line-…`,
`--ezco-mde-surface-…`, `--ezco-mde-elevation-…`) that the two designs
(`data-borders`: lines, or borderless) resolve differently; a component
reads the token for what it is and never a hairline of its own
([docs/borderless.md](docs/borderless.md)).

**A style sheet of your own** (`editor.css`, a vault path: `theme.css`):
its rules are laid over the editor's, inside the editor (nested under its
root, so another editor on the page keeps its own; `:root`, `html` and
`body` mean that root, so `:root { --ezco-mde-accent: teal }` works), in a
`<style>` after the library's, read again when the file or the setting
changes and gone with the editor. It fetches nothing from elsewhere:
`@import` is not followed, a `url()` naming a file of the vault is read
from the vault (an object URL, as images are), any other `url()` (and
`image-set()`, `src()`) takes its declaration out; what was refused, or a
file not there, is said in the toolbar's field (its status line, once
per problem). The menus, which float on the page, are outside its reach (TODO).
The settings file is a hidden path, never shared: a peer's sheet never
reaches you. [docs/settings.md](docs/settings.md) has the rule.

*Typing*: `--` between words becomes an em dash on the key after, `...`
an ellipsis, straight quotes curly ones (‘’ “”, an apostrophe inside a
word), each a setting and each on (`typography.emDash`, `ellipsis`,
`doubleQuotes`, `singleQuotes`; the platform's own substitution is refused
either way); never in code, nor on `-->` or `--flag`. `"` over a selection
wraps it in quotes. Every automatic change (these, a wrap, every input
rule: a list, a heading, a quote, bold) goes through one rule
(`extensions/automatic.ts`): ⌘Z right after gives the note back as before
the key, and the same key typed right after goes in plain; anything in
between and it fires again.

## Develop

```sh
pnpm dev          # the demo page (the package's own files as a vault; its window is dragged narrower by its edges)
pnpm test:run     # vitest in browser mode
pnpm typecheck
pnpm build        # dist/, which dependents consume
```

The demo page's defaults (`src/demo/sharing.ts`, `demoMode`): the plain
URL is a workspace (tabs and splits) whose editors share, on a network
in memory in the page. Its palette has *Share this note…*, *Open share
link…*, *Edit live* and *Open a peer pane*, which opens a second editor
beside the window, with its own vault and device, to open a link in. No
peer pane is open at first, and the note shown first is `test.md` (the
walkthrough `sharing.md` is a search away).

| URL | the window | sharing | first note |
|---|---|---|---|
| `/` (`?tabs` means the same) | a workspace | on, in memory; no peer pane until asked for | `test.md` |
| `?notabs` | the single editor | on, in memory | `test.md` |
| `?nopeer` | a workspace | none: no share option, no command, no device key | `test.md` |
| `?notabs&nopeer` | the single editor | none: the page as it was before | `test.md` |
| `?peer`, `?peer=N` | single editors side by side | on; the peers beside the page's | `sharing.md` |
| `?iroh`, `?ws` | a workspace (`&notabs`: the single editor) | on, on that transport | `sharing.md` |
| `?join` | the single editor | on; an empty vault in memory | none |

`?noshell` (with any of these): terminal blocks get no shell. Without it
they open the demo's stand-in shell (`src/demo/shell.ts`: a few built-in
commands that run in the page, so a terminal's history can be tried
here).

With sharing on, a note opened without an `id:` is given one in its
front matter (live mode names its document by it), and saves go through
the vault's signed version log: `?nopeer` leaves the notes as they are.

Sharing in a workspace (`sharesInTabs`): every tab's editor shares over
the page's one device and transport, and the editor's share state is its
own, so:

- A share is held by one tab: the one that made or joined it has its
  indicator, its *Edit live* and its session. Another tab on the same
  note does not show it as shared; what it writes still reaches the
  share's holders while nobody here is live (the vault's log, which the
  share follows).
- A share made here follows its note: when the tab that holds it is
  closed, a tab showing the note takes it (else the next tab to open the
  note), live again if you had not stopped; after a reload each kept
  share is back in the tab of its note, a tab opened for it if none
  shows it.
- A note is live in one tab at a time: while it is, another tab showing
  it is read-only and says so ("This note is being edited live in
  another tab"), following what the live tab writes by the file.

What does not hold yet: a share *joined* in a tab is that tab's alone
(its files are the share's store, not the vault): close the tab and the
share is closed until its link is opened again or the page reloaded; a
new tab or a split beside a joined note opens the vault's files, not the
share's. *Share this note…* in a second tab on a note another tab
already shares makes a second share of it. The read-only sentence is
said once, in the tab's field, and goes with the next key or click
there. When a tab takes a live share over from one just closed, the peer
and that tab wrote to each other again within seconds on the page, in
every run and both engines; in a unit harness (the tab closed by a bare
`destroy`) it took up to half a minute when the peer's key was the
lower of the two, and why is not known.

Sharing by name:

- `?peer`: a second editor (the peer) beside the first, each with its own
  vault and device key, joined in memory. *Share this note…* in the left,
  *Open share link…* in the peer; both are live at once (`live.auto`;
  the note `sharing.md` says so).
- `?peer=3` (`?peer=N`, at most 6): N editors in the page, the first and
  N-1 peers, each its own device, vault, store and window (title bar,
  live status), on the memory network; the windows wrap as the page
  narrows (three across at 1400, two and one at 1000). With a count the
  room is made for you: the first shares its note for editing, each peer
  joins, all go live. `window.editors` holds them in order,
  `window.peers` the peers.
- `?iroh`: the page on iroh through n0's public relays, so two windows or
  two machines sync (each tab is its own device). Needs
  `@joinezco/iroh-web` built (`pnpm --dir ../iroh-web build`, a Rust
  toolchain) and a direct route to the relays.
- `?ws`: the page on the dev server's relay (`ws-relay.ts`,
  `/__ezco_relay`, loopback only), so two browsers or two Playwright
  contexts on this machine sync without the internet (each tab is its own
  device). `?ws&peer` gives the peer pane a socket of its own.
  `?ws&notabs` is the single editor on the relay, the scenarios' host.
  Dev only: on `?ws` a peer's identity is claimed, not proven (any local
  client can say hello as a key not yet held), and "live · verified"
  says nothing about this link.
- `?join`: the page's editor on an empty vault in memory, to open a link
  in, with no snapshot restore (Firefox's first open of the demo's vault
  takes a minute or two). `?join&ws` is the second browser's page.
- `window.demo` drives it from the console or `pnpm shot --eval`:
  `await demo.all()` shares, joins (every peer) and goes live.

The demo's first open in a browser restores its snapshot (the package's
files) into the store; the title bar says how far it is ("Preparing the
vault… 120/323") until the note opens. A host does the same with
storage's `browserVfs(name, { snapshot, onProgress })`, the vault made at
once over `deferredVfs(opening)`, and `showVaultProgress(editor, { done,
total })` (null at the end): the line is the toolbar's status line
(codeblock's `showToolbarProgress`, the same in a code block on its own),
its text changed in place. A vault that opens with nothing to restore
says nothing.

`pnpm scenarios` drives the demo in Chromium and Firefox the way a person
does, host and peer in two contexts over `?ws` (`scenarios/README.md`);
it needs the dev server running. The scenarios open the pages they were
written against: the runner pins a plain address to `?notabs&nopeer`,
`?tabs` to `?tabs&nopeer` and `?ws` to `?ws&notabs` (`pinned`,
`scenarios/lib.mjs`); `accept-m10-defaults.scenario.mjs` opens the
defaults themselves (`?defaults`). `pnpm shot` shows the default page;
`--url 'http://127.0.0.1:5173/?notabs&nopeer'` the single editor.

Browser suites can fail cold and pass warm when Vite re-optimizes
dependencies; run again before believing a failure.
