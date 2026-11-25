# Settings

The editor makes choices: where comments show, how far a card steps out,
what face the note is set in, whether a note's properties fold and what
their line shows. Each is the editor's preference over a range of
possibilities, and a reader may prefer another. Settings are how a reader says so, and how a host ships
its own defaults: a schema of what can be chosen, and files that hold what
was.

## The shape

`@joinezco/config` (`src/typescript/config`) is the library; it knows no
DOM and no editor, only a schema and a filesystem.

- **The schema** is written in zod (`fromZod`) or handed in as JSON Schema
  (draft 7). It gives every setting its type, its default, a title and a
  line saying what it does. From it come the defaults, the check a file's
  values go through, the fields a generated UI shows (`fieldsOf`), and
  `schema.json` beside the files, so another editor validates them too.
- **The files** live under a known folder of the vault, `.settings` by
  default (`root`), one file per scope, YAML by default (`format: 'json'`
  for JSON; a file keeps the kind it was made in):

      .settings/schema.json
      .settings/<user>/global.yaml
      .settings/<user>/devices/<device>.yaml
      .settings/<user>/instances/<instance>.yaml

  Without a user (a vault of one's own) the files sit right under the
  folder. A `set` from the editor keeps a YAML file's comments and order
  (the `yaml` library's document model); a new file names the schema for
  editors that read the `yaml-language-server` comment.
- **The scopes**, least specific first: *global* (everywhere this user
  opens the vault), *device* (this device, named by `deviceId()`, a short
  id kept in the browser, or by the host), *instance* (this editor
  instance, named by the host: `settings: { instance: 'notes-pane' }`). A
  value in a more specific scope wins; any over the default. What a file
  gets wrong (a string for a number, a value out of range) is left out
  and reported (`problems()`), never read.
- **Live**: the folder is watched. An edit in any editor, by hand, or a
  sync that brings another device's write, reaches every reader
  (`subscribe`). A `set` is there to read at once and in the file soon
  after.

## In the editor

`src/lib/editor/settings.ts` holds the editor's schema and the `Settings`
extension; `settingsOf(editor)` is how a feature reads a setting. The
extension opens a `Config` over the editor's filesystem (the host's
`settings.fs`, else the editor's own; in the browser's localStorage when
there is none), as the comments' author, on this device, in the instance
the host names.

Two reading patterns:

- `get(path)`: the files laid over the schema's default. For a setting
  whose default is the editor's (`comments.step`, `comments.beside`,
  `editor.font`).
- `chosen(path) ?? option`: the files' value when there is one, else the
  host's option. For a setting whose default the host gives
  (`comments.openOnClick`, `comments.inline`, the panel's layout).

Every setting is reachable three ways, all of them the same files:

1. **The toolbar's `settings` mode** (type `settings`, or choose Settings):
   the schema's fields as entries, a switch flipped on Enter, a choice
   cycled, a value typed; first the scope a change goes to (the device by
   default, so a choice made on a laptop stays the laptop's), second the
   file to open (m5), then the fields; while a settings file does not
   parse, third "Repair the settings file (what the parser said)".
2. **The file as code**: `Open the settings file` loads the scope's file
   in the editor's code view, where `@joinezco/codemirror-json-schema`
   (the fork, a workspace submodule) gives completion, checking and hover
   from the schema (`settings-file.ts`). The code block turns on no
   completion of its own, so the file brings CodeMirror's
   `autocompletion()` (re-exported by `@joinezco/codeblock`, so it is the
   block's copy of the package): without it the fork's completion source
   was never asked and nothing opened. A wrong value is underlined, and
   the underline's hover says why; there is no lint gutter (the file is
   short, and a gutter would stand empty beside it). YAML's keys and plain
   values are coloured (codeblock's YAML support, scoped to the language:
   the theme gave keys the text's ink and plain values nothing).

   The file is read and written as a plain file of the filesystem, even
   where the editor has a version log (`versions`, as eznote and the
   `?peer` demo give it): the log keeps no hidden path (`.settings/` is
   one, as `.vault/` is), and refused the save ("The version log keeps no
   hidden path"). `FileVersions.keeps(path)` (storage's
   `VersionLog.keeps`) says which paths it keeps; codeblock's `store` and
   open, and the editor's own loads and saves, use the log only for those.
   What is lost: personal settings have no versions and no conflict
   copies. They are never replicated anyway, and `@joinezco/config`'s own
   `watch` carries a change from another editor.
   **A file that does not parse** keeps the values last read (the
   settings go on as they were) and says so where a person looks: the
   field's status line once, the save dot (red, with "Repair the settings
   file" in its menu), the settings mode (the Repair row above), and the
   file's own window (a line over the code, "Not read: …", with Repair).
   Repair keeps the file as it was in `<file>.bak` and writes it afresh
   from what parses and the values last read (`Config.repair`); with the
   file open and edited, the view is saved first, so the repair is of the
   text the person sees. While typed in, a settings file is written as you
   type only while it parses (a key half typed waits for ⌘S or for its
   value), and a choice from the chrome made while its unsaved text does
   not parse waits a few seconds for the line to be finished, then is
   refused, saying why: laid in under a half-typed key, a choice once
   stood beside it and the view's next save broke the file (the stray `s`
   of m5).
3. **The chrome itself**: ⌘⇧M and a card's "Show/Hide comments panel"
   (`comments.panel`), the front matter's "Collapse when not editing".
   These write the device scope. (The comments panel's head, with its
   switches "Anchor comments to text" and "Show resolved", is gone, m4
   comments-2: those are `comments.anchored` and `comments.showResolved`,
   set in the toolbar's settings mode or the file, which the panel
   follows as they change.)

The comments' settings after the redesign in the line (mission 4,
`docs/agent-2026-10-26/m4-comments.md`) keep their meaning, with new
defaults: `comments.panel` is off (nothing beside the note until ⌘⇧M,
the palette or a card's "Show in comments panel" asks; the reader's
choice is kept as before), `comments.anchored` is on (the panel's cards
level with their text, the study's margin cards; off, the list of its
own), and `comments.inline` is off (a thread opens in a card under its
words, over what follows; on, within the note, its text moving aside,
`comments.beside` choosing beside or under the block as before).
`comments.openOnClick` and `comments.step` are unchanged.

## Three ways in

The same files, three editors of them:

- **The settings page** (mission 10; `extensions/settings-page.ts`, the
  README's "The menu and the settings page"): the less technical one. A
  tab titled Settings (the app's menu, ⌘,, the palette's "Open
  settings"), a sidebar of sections and a pane of controls in plain
  words. It covers what a person changes (the README's table) and says
  what it leaves to the file. It writes the scope picked under Advanced
  (the device by default, as the chrome's own choices do).
- **The toolbar's settings mode** (`settings/` in the field): every
  setting of the schema as a row, named by its group's title and its own
  name in words ("Layout › Tabs: Top", "Keys › Side panel: Mod-Alt-b"),
  not by its path: `settings/tabs` finds it, `settings/layout.tabs`
  does not. The scope to write is the first row and the file to open
  the second. Unchanged.
- **The file as code**: with completion, checking and hover from the
  schema. "Open settings file" on the page opens it (in a tab of its own
  in a workspace).

A setting added to the schema appears in the last two by itself. On the
page it needs a row in `SECTIONS` (a label and a hint in plain words, a
control), or a line in `LEFT_TO_FILES` saying it is left to the file on
purpose: `settings-page.test.ts` fails until it has one or the other.

## Keys

The palette's keys and two others are settings (`keys.*`): `keys.palette`
(`Mod-p`), `keys.commands` (`Mod-Shift-p`, the palette's command mode),
`keys.blockMenu` (`Mod-/`), `keys.comment` (`Mod-Alt-m`), `keys.history`
(`Mod-Alt-y`: the history panel shown or put away; ⌘Y is a Mac browser's
own History, and ⌥⌘H macOS's "hide others") and `keys.save`
(`Mod-s`: the note written now; taken on the editor's root, so in a code
block too, where the browser's Save Page would otherwise run). A value is a
ProseMirror key name: modifiers `Mod` (⌘ on a Mac, Ctrl elsewhere),
`Alt`, `Shift`, `Ctrl`, `Meta`, each followed by `-`, then the key (a
character or a key's name, `F1`); empty for none. The schema checks the
form; the toolbar refuses one it cannot read.

The marks' keys are settings too (mission 10): `keys.bold` (`Mod-b`),
`keys.italic` (`Mod-i`), `keys.strike` (`Mod-Shift-s`) and `keys.code`
(`Mod-e`), Tiptap's own defaults, so that the key the selection menu shows
beside a mark is the key in effect. They are bound by `MarkKeys`
(`extensions/mark-keys.ts`) ahead of the marks' own keymaps; once a key is
moved, its default is taken there and does nothing (`keysPlugin`'s
`builtIn`), since Tiptap's binding cannot be turned off and the browser
would otherwise make an editable's selection bold itself. `keys.link`
(`Mod-k`) is bound there too: the link field for the selection (or the
link the caret is in), and the link taken off a selection that is all
link; nothing bound it before. A heading's, a
quote's and the lists' keys are still fixed (`FIXED_KEYS` in `keys.ts`).

The defaults depend on the browser where a browser keeps a key: Firefox
(and Zen, which says Firefox in its user agent) opens a private window on
⇧⌘P and never lets the page see it, so where `navigator.userAgent` says
Firefox or Safari, `keys.commands` defaults to `Mod-Alt-p` (⌥⌘P,
Ctrl+Alt+P: no browser binds it; ProseMirror matches Alt combinations by
key code, so a Mac's ⌥P typing `π` still matches). The reader's choice,
in any scope, wins over the browser's default (`effectiveKey` in
`keys.ts`); the toolbar's entry and the field's tooltip show the key in
effect. Weighed and not taken: F1 (VS Code's alias, but a laptop's F-row
is often media keys, and Safari has no binding to dodge with it),
`Mod-Shift-k` (Firefox's web console) and `Mod-k` (Firefox's search bar).

A workspace's (tabs and splits, `createWorkspace`) keys are settings too:
`keys.newTab` (`Mod-Alt-n`), `keys.closeTab` (`Mod-Alt-w`), `keys.nextTab`
(`Mod-Alt-.`), `keys.previousTab` (`Mod-Alt-,`), `keys.splitRight`
(`Mod-\`), `keys.splitDown` (`Mod-Shift-\`), `keys.nextPane` (`Mod-Alt-o`)
and `keys.previousPane` (`Mod-Alt-Shift-o`), the focus to the next pane
and the one before (O for "other", Emacs's `C-x o`; no arrows: ⌥⌘← → are
Chromium's tabs on a Mac, Ctrl+Alt+← → GNOME's workspaces). The ⌥ is the web's:
Chromium and Firefox never let a page see Ctrl/⌘ with T, W, N or Tab;
Ctrl+Alt+T is the desktop's terminal, and `[`/`]` with Ctrl/⌘+Alt or
Ctrl+Shift are CodeMirror's fold keys. A native host (`keys: 'native'`,
eznote) gets `Mod-t`, `Mod-w`, and `Mod-Shift-]`/`Mod-Shift-[` on a Mac,
`Ctrl-Tab`/`Ctrl-Shift-Tab` elsewhere, as host defaults; a reader's choice
wins in both. They are taken on the document for the workspace's panes
(and with the focus on nothing), matched together (`runKeys`), taken only
when the action did something, never with AltGr held. An editor alone
lists them and does nothing with them (TODO: leave them out of an editor
that is no workspace's pane).

Keys are read at each keydown (`keysPlugin`: one ProseMirror handler per
extension over the keys in effect), never fixed in a keymap made at
creation, since the settings arrive after the editor is made. A name
that is not a key (`Mod-Foo`) is refused by the schema's pattern and the
default stands. A chosen key that is another binding's too wins or loses
by the extensions' order, not by intent: `Mod-b` for the palette takes it
from bold, `Mod-/` for the commands loses it to the block menu. Nothing
checks a choice against the editor's other keys or the browser's: those
conflicts are the reader's to avoid.

## Typing (`typography`)

Each on by default (the maintainer, m5: "Yes, turn them on by default.
Include quote replacements as well"), each its own switch:

- `typography.emDash`: two hyphens become an em dash on the key after
  them, between words (`one--two`) or between spaces (`a -- b` as
  `a — b`). Never `---` (a divider, the front matter), an arrow or an HTML
  comment (`-->`, `<!--`, `<--`), nor a flag (`use --verbose`: after a
  space, before a letter).
- `typography.ellipsis`: three dots become an ellipsis on the third.
- `typography.doubleQuotes`: `"` becomes “ after the start of the text, a
  space, an opening bracket, a dash or another opening quote, and ”
  otherwise. With a selection, `"` wraps it (“selection”, the text kept
  selected; straight quotes while this is off).
- `typography.singleQuotes`: `'` the same, ‘ or ’; an apostrophe inside a
  word is the closing one (it’s).

All are the editor's own input rules (`extensions/typography.ts`), read at
each key. Never in code: not in inline code (made, or still being typed
after an unclosed backtick), a fence, the front matter, the title bar's
field, a code window or the settings file. Every one is an automatic
transaction (`extensions/automatic.ts`): Ctrl/⌘+Z (or an Edit menu's Undo)
right after gives the note back as it was before the key, and that same
key typed right after goes in as typed; anything in between and the rule
fires again. Backspace right after gives back the characters typed. A
platform's substitution of the same characters (macOS's smart dashes and
quotes in a WebKit view) is refused whatever the settings say, and inline
code carries `spellcheck="false" autocorrect="off"`.

## A style sheet (`editor.css`)

`editor.css` (empty): a vault path to a CSS file laid over the editor's
styles (`extensions/user-css.ts`). Read through the editor's filesystem
when the settings arrive, again when the setting or the vault changes (the
vault's change notifications, the editor's own saves: the file typed in the
editor's code view takes effect on its save), and put in a `<style>` of
this editor's, appended to the head after the library's sheet; removed
with the editor. Its rules are nested under the editor's root
(`[data-ezco-mde-css="<n>"]`, the `.ezco-mde` wrapper), so they reach this
editor alone and carry one attribute more of specificity than the same
selector of the library's; `:root`, `html` and `body` in a selector mean
that root. `@font-face`, `@keyframes` and `@property` stand at the top.

**The rule: a sheet fetches nothing but the vault's files.** CSS fetches
on the page's behalf (`@import`, and any `url()` the moment its rule
applies), so the loader parses the file with the browser's own parser (a
constructed `CSSStyleSheet`: escapes resolved, no regex deciding what a
URL is) and writes it out again:

- `@import` is dropped;
- `url()` naming a vault path (relative to the sheet, or `/` from the
  vault's root) is read from the vault and given as an object URL;
- any other `url()` (`https:`, `//host`, `data:`, `blob:`), and
  `image-set()`, `src()`, `cross-fade()` (whose strings are URLs too),
  take their declaration out;
- what was refused, and a file that is not there, is said in the save
  dot (its colour, its title, a line in its menu) and the test surface's
  `userCss.problems`; nothing is thrown.

It is the reader's own CSS in their own vault. It never arrives from a
peer: the settings file is a hidden path (`.settings/…`), which a share
never covers (`live/share-paths.ts`), so a joiner's editor reads its own
settings, and its own sheet if it names one.

## Appearance and layout (`appearance`, `layout`)

Declared in mission 10 for the window's menu and the settings page; the
menu, the page and the files all write the same ones (`appearance.borders`
came in mission 11).

- `appearance.theme` (`auto`): `light`, `dark` or `auto` (the system's).
  The host applies it (a `data-theme` on its root, its window's theme);
  the editor only keeps it.
- `appearance.borders` (`lines`): how the window's parts are told
  apart. `lines` is hairlines round bars, panels, cards, menus and
  fields; `none` is the borderless design: tints, space and shadow, with
  a line only where nothing else will do ([borderless.md](borderless.md)
  lists every line it keeps). The settings page (Appearance, "Borders":
  Lines / Borderless) and the palette ("Use borderless design" / "Use
  lines design") write it. The host applies it, as it does the theme:
  `data-borders="none"` on the element that carries `data-theme`
  (`applyBorders`), kept on the setting by `followBorders(settings, {
  key })`, whose `key` names the host's own copy in `localStorage` for
  the first paint (the settings are read after the first frame; eznote's
  is `eznote-borders`, the demo's `ezco-demo-borders`).
- `layout.sidePanel` (on): the side panel beside the note (the outline,
  the files, the tabs when they are kept there). `keys.sidePanel`
  (`Mod-Alt-b`), the button at the toolbar's start and the menu turn it.
  It is the wish for a pane with room: in a pane under 720px the panel
  is a drawer over the note, opened by the same three and never written
  here.
- `layout.tabs` (`top`): a pane's tabs in the bar over the note, or
  `side`, as a list at the top of the pane's side panel (README, "Tabs
  in the side panel"). One choice for a workspace, applied at once; the
  palette's "Show tabs in side panel" / "Show tabs in top bar" write it
  (`setTabsPlacement(editor, where)` for a host's control). It is the
  wish: a pane whose side panel is hidden (`layout.sidePanel`), or that
  is under 720px, keeps its tabs in its bar. A single editor has no tabs
  and ignores it.
- `keys.settings` (`Mod-,`) opens the settings page.

## Files (`files`)

- `files.autosave` (on): write the note as you type. Read as the reader's
  choice over the host's `fs.autoSave` (`chosen('files.autosave') ??
  autoSave`): the host's option is the default. Off, ⌘S or the
  palette's *Save* writes it; the palette's *Save as you type* and *Stop
  saving as you type* flip it.

## Terminal (`terminal`)

- `terminal.history` (on): keep what a terminal block showed, so it is
  there when the note is reopened. **What the terminal prints (commands
  and their output, secrets included) is written to a hidden file in
  the vault**, `.terminal/<id>.log`, named by the block's fence. The
  file is in no share, live session, version or replication of the
  note; it is in an export of the vault and in the vault's folder (a
  sync tool, a backup); git is told to ignore the folder
  (`.terminal/.gitignore`). Read at each use, so it takes effect at
  once. Off: nothing is written, no fence is given a link, and records
  already there are not shown and stay where they are until cleared
  (the block's menu, *Clear history*), deleted (the page's row says how
  many the vault keeps, with *Delete all terminal history* under the
  switch, on or off), or the setting is turned on again. On by default because a terminal that forgets was the surprise
  reported, and the record does not leave the replica through the
  editor; the page's row says where the output goes. The design:
  [terminal-history.md](terminal-history.md).

## Live editing (`live`)

Offered only where the host gave `share` or `live`:

- `live.auto` (on): a share link made from *Share this note…* and one
  opened from *Open share link…* start live mode at once, whatever the
  grant (a reader's live note is read-only and shows the others' edits).
  Off, *Edit live* starts it. A host calling `share.make`/`share.open`
  itself decides for itself (`liveOf(editor).start()`).
- `live.showAuthors` (off): tint each writer's text.
- `live.presence` (on): the others' carets, with their names.
- `live.bridge` (off): a note shared by two of your links is live with the
  people of both at once: your replica runs a second live session on the
  other share and carries each side's typing to the other as yours
  (m5-share-coverage.md). Off, the note is live with one share (the one
  the session is on), and the other link's people are not live with you
  (as before m5); the detail says so. Off by default while typing at the same
  moment on both sides can misplace words.

## Drawing (`doodle`)

Read by a doodle's tools (`extensions/doodle.ts`) as they are drawn:

- `doodle.colours` ([]): the colours last chosen with the colour picker (the
  inks' last swatch), newest first, at most eight; the first three are
  offered as swatches after the inks.
- `doodle.customTip` (''): the tip last drawn in the brush's tip pad, as
  path data in a box from -1 to 1. A stroke drawn with it carries it in
  the drawing's file (a `<defs>` entry), so the tip travels with the
  drawing; this setting only keeps it for the next drawing here.

## History (`history`)

Read by the history panel (`extensions/history.ts`):

- `history.gap` (5): one person's saves, or live changes, less than this
  many minutes apart are one entry of the history. Live, an entry also
  goes on while its writer keeps to the stretch of text it changed (a
  sentence typed with pauses is one entry). A host may give its own
  default (`history: { gap }`; the demo's `?timing=fast` gives 0, every
  save an entry, for the scenarios); the reader's choice wins over it.

## Storage (`storage`)

Offered only where the host keeps its vault in the browser's storage and
says so (`settings: { browserStorage: true }`; the demo does):

- `storage.backend` (`auto`): which browser store keeps the vault.
  `auto` is storage's rule: IndexedDB in Firefox (whose OPFS costs tens
  to hundreds of milliseconds a file on a real disk, Mozilla bugs 2072928
  and 2072923), the OPFS in Chromium and WebKit. `opfs` and `indexeddb`
  force one.

It is the one setting that cannot be read where it applies: the store is
chosen before the vault opens, and the settings files are in the vault.
So the editor declares it and never reads it; the host writes a *change*
of it through to storage's preference (`setBackendPreference`, in this
origin's localStorage, which `browserVfs` reads when no `backend` is
given), and it takes effect on the next reload. The first read of the
settings is not a change: a vault opened in a store chosen otherwise
(`?storage=` in the demo) never moves the preference by being read.

Each store holds a vault of its own under the vault's name: switching
does not bring the vault along. The recipe (also in the setting's
description and storage's README): *Export vault*, *Clear vault*, switch
`storage.backend`, reload, *Import vault* (the Commands, `toolbar.vault`).
The demo holds the write-through from before the import writes anything
until it ends (an import into the OPFS lands file by file, the archive's
settings among the first, naming the store it was exported from), then
sets `storage.backend`, in the scope whose file holds it, and the
preference to the store the vault is in now; so the vault equals the
archive but for that value. A change of the setting is said in the title
bar, with the recipe; and at open, a vault of the same name the other
store holds (outside its settings) is said too, with its count.

## The rule for new work

A feature that picks one of several reasonable behaviours declares a
setting for it: add it to `EditorSettingsSchema` with a default and a
line of description, read it where the choice is made (`settingsOf`),
and let the host's option be the default where the host gives one
(`chosen(path) ?? option`). Not every option is a setting: what only a
host can know (its filesystem, its identity, where a panel mounts) stays
an option. What a reader might reasonably want otherwise is a setting.

## Several users, one vault

Settings are per user: `.settings/<user>/`. One user's `Config` only ever
derives paths under that user's folder (the user, device, instance and
folder names are checked to be plain names, so a host passing one from a
URL cannot reach past the folder), and `Config.open({ of: 'alice' })`
reads another's; writing them is refused (`NotPermitted`) unless alice's
own global file says `access: { editors: ['theo'] }` (or `'*'`).

That is a convention, and it is worth being plain about what it is not.
Against a malicious or non-compliant client it guarantees nothing: the
check and the `user` string live in the client, which can name itself
`alice` or write `.settings/alice/global.yaml` through the filesystem
directly, and no filesystem behind `VfsInterface` knows what a user is
(OPFS is the origin's, the disk is the machine's). What the check buys
is that a well-behaved editor cannot change another person's settings
by accident, never offers the UI for it, and that the intent is written
in the owner's own file.

A real guarantee can only come from something the writer does not
control, and that is the storage or sync layer, not this package:

- A mediating server or daemon (the icanhaz daemon, a hosted vault) that
  authenticates each client to an identity and refuses a write under
  `.settings/<user>/` unless the writer is that user or one the owner's
  file, as the server holds it, lists. This holds while every replica
  takes data only from that server.
- Peer-to-peer: every version signed (`Signer` and parents in the
  `VersionLog`), identities as public keys, and every honest replica
  verifying a version before taking it: a write under `.settings/<user>/`
  must be signed by that user's key or one the owner's latest accepted
  grant names. A malicious peer still writes what it likes into its own
  replica, which only changes its own screen.

Even then: an old, validly signed version can be replayed (replicas must
require a version to descend from their head, or keep it as a conflict
copy, which the store never reads as settings since it reads exact
names); a grantee's write can arrive after the grant was taken away (the
grant has to be evaluated at the version's causal position, or
revocation simply applies once seen); `schema.json` is shared and
unprotected (the editor never reads it for behaviour, and rewrites it on
its next write); and settings are untrusted data to their reader (the
checker drops wrong types and ranges, strings reach CSS only through
`style.setProperty`, and a future setting that reaches HTML, a URL or a
shell needs its own care).

## Devices in sync

The user asked what device synchronisation would look like. The settings
design assumes it is a shared filesystem: the vault's files replicated
between a person's devices (and between collaborators), each device
writing its own files and reading the others'. That fits what is here:

- The `VersionLog` already gives each file a history with parents, so a
  replica can tell a new version from a stale one and keep a conflict
  copy rather than lose a write; most settings files have one writer (the
  device scope is a device's own; the global scope, one person's), so
  conflicts are rare and last-writer-wins on a file is acceptable.
- Peer-to-peer: devices exchange version-log entries and blobs over a
  transport (WebRTC between browsers; the icanhaz daemon or wRPC where
  there is a host), each entry signed by the device's key, each device
  holding the person's keys to sign as them. No server is needed for
  correctness; one may relay for devices that are never online at once.
- The scopes map onto this directly: *global* is the file every device
  reads; *device* is the file only its device reads (it still syncs, so
  the person can see and edit a laptop's settings from a phone); *instance*
  is a host's own name and syncs likewise.
- Grants (`access.editors`) are the only cross-user write; a replica
  rejects a write to `.settings/<user>/` not signed by that user or a
  grantee.

What is not built: the transport and the replica. `@joinezco/config`
needs nothing of them; it needs the files to arrive, which `watch`
already reports.

## Not yet

- The code block's own settings (`@joinezco/codeblock`'s `settingsField`:
  line wrap, font size, line numbers) are still a CodeMirror state field,
  per block. Bridging them to a `codeblock` section of the editor's schema
  would give one place for both.
- The fork is a workspace submodule for now; a published package would
  replace it, with the `optimizeDeps` entries for it in `vitest.config.ts`.
