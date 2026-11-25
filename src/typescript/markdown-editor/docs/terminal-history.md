# Terminal history: what a terminal block keeps, and where

Mission 11, item C. The maintainer:

> The terminal history should be stored (in some form) either within the
> Markdown document itself or as a special file that is linked to within
> the editor (such that the session and history, as much as reasonably
> possible, can be repopulated when the editor is reopened). Note any
> gaps or gotchas in this implementation.

The code is `src/lib/editor/extensions/terminal.ts` (the block),
`terminal-history.ts` (the record: its format, caps, file, owner) and the
node view in `codeblock.ts`. This note is the design of record; section 8
is the list of gaps, written to be read on its own.

## 1. The decision

**A sidecar file the fence names**, holding **a serialised screen and
scrollback** under a one-line header:

    ```terminal .terminal/k3x9qa7b.log
    ```

- The info string's second word is the link (the doodle's pattern). The
  note holds that one word; nothing a terminal prints is ever in the note.
  The editor writes the word into the fence at a session's first output
  (one automatic edit of the note per terminal, outside the undo
  history), so the note is saved with it long before the block goes.
- The file is a **hidden path at the vault's root** (`.terminal/<id>.log`,
  `<id>` eight random characters of `a-z0-9`). Hidden paths are already
  outside everything that leaves this replica through the editor
  (`isHidden`, `@joinezco/storage`): the version log keeps none, a share
  keeps none, replication skips them, live mode's fence files refuse
  them, the file tree and search do not list them. So "never sent with a
  share or a live session" is the existing rule, not a new exclusion to
  maintain.
- It is read and written through the editor's own filesystem
  (`persistence.options.fs`), so it works wherever notes do: a folder on
  disk in eznote, the OPFS or IndexedDB in a browser.

### In the document, weighed and not taken

| | In the note (the fence's body) | Sidecar the fence names (taken) |
| --- | --- | --- |
| Size, growth | Every save of the note rewrites it; a 200 KB note for one `cat` | The note stays small; the record is capped (below) |
| Secrets | In the note: in every share, live session, version, export, git commit of it | A hidden file: in none of the editor's channels (section 5) |
| Control sequences | Escape bytes in Markdown: other tools mangle or choke on them; a plain-text rendering loses colour and layout | Any bytes; never parsed as Markdown |
| Diff noise | Every save is a diff of terminal output; `defaultMerge` would three-way-merge two devices' screens line by line into nonsense or a conflict copy | The note's diff is one word, once. The record is in no log, so no merge ever runs on it |
| Two editors | Live mode would send every byte printed to every peer as an edit of the note | The record is local to a replica; one writer per page (section 6) |
| No-shell hosts | The body is there to show | The record is read from the file and shown read-only |
| A renamed, moved note | Follows for free | Follows: the link is a vault path, not relative to the note |
| A copied note | Each copy has its own | The copy takes a record of its own at its first output (section 6) |
| Orphans | None | Possible; rules in section 7 |

The fence's body stays what it was before (kept verbatim, never shown,
never written by the terminal).

`isTerminal()` is unchanged: language `terminal` and no `file` attribute.
The link is a separate attribute (`history`), so a named terminal fence is
still a terminal and codeblock never opens the record as a fence's file
(which would put its text in the note). Words after the link are kept as
written.

**An old editor** (before this change) reads ```` ```terminal .terminal/x.log ````
as a plain terminal (markdown-it gives it the first word only), starts a
shell as it always did, never reads or writes the record, and **drops the
second word when it saves the note**. No harm to the note; the record is
left behind as an orphan and the link is gone.

**The link is untrusted** (a note can come from anyone). Only a word of
exactly the shape `.terminal/<1-64 of A-Za-z0-9_->.log` is a link. Any
other second word is kept in the Markdown as written and ignored: nothing
is read, written or deleted for it. So a note cannot point the terminal's
writes or deletes at another file.

## 2. The record

    {"ezco-terminal":1,"saved":"2026-11-25T06:12:03.000Z","cols":96,"rows":16,"cwd":"/home/theo/notes/api","cut":false,"alt":false,"note":"work/api.md","length":18234}
    <the serialised normal buffer: text, SGR colours, cursor moves>

- Line 1: JSON. `ezco-terminal` is the format's version, `saved` when,
  `cols`/`rows` the size it was serialised at, `cwd` the shell's working
  directory as the host reported it (left out when it cannot say),
  `folder` the note's folder as the host names it (so the rule can say
  when `cwd` is somewhere else), `cut`
  whether older output was dropped, `alt` whether a full-screen program
  was on the alternate screen, `note` the note that wrote it (how a copy
  is told from a rename), `length` the body's length in UTF-16 units (how
  a partial write is told).
- The body: `@xterm/addon-serialize`'s output for the **normal buffer**
  (`excludeAltBuffer`, `excludeModes`).

**A serialised screen, not the raw stream.** The raw stream grows without
bound, replays every progress bar's every frame, replays mode switches
(mouse reporting, bracketed paste, the alternate screen) into a terminal
with no program behind them, and must be cut at an arbitrary byte, in the
middle of a sequence. The serialised buffer is what the reader saw at the
end: bounded by the scrollback, a progress bar is its last frame, colours
are kept, wide and combining characters are whole cells, and modes are
not replayed (a new shell sets its own).

**At another width**: the record is written into a terminal of the
recorded `cols`×`rows`, then that terminal is resized to the block's
width, so xterm's own reflow rewraps soft-wrapped lines. Lines a program
laid out for the old width (a table, a progress bar) stay as they were
drawn, as in any terminal after a resize.

**Caps.** The oldest end is cut.

- Lines: the terminal's scrollback, **1000 rows** above the 16 on screen
  (xterm trims the top itself).
- Bytes: **256 KB** of serialised text. Over it, the record is serialised
  again with fewer scrollback rows until it fits (cut between rows, so no
  sequence is cut in half and the colours of the first kept row are
  right).
- The cut is marked: `cut: true` in the header, and the record's first
  row is a dim `── earlier output was not kept ──`.

**When it is written**: when the shell exits; when the block or the
editor goes; one second after output stops, and at least every five
seconds while it keeps coming; when the page is hidden. Never per byte.
Each write is the whole record (no append), written beside the record
(`<record>.tmp`) and renamed over it, so a reader never sees half of two
states and a write cut short leaves the old record whole. Only output makes a write: a record that is restored and
never typed under is left as it was.

The setting is waited for before the record is read (settings are a file,
read a moment after the editor is made), so a terminal drawn at start-up
does not write a record its reader had turned off.

## 3. What is repopulated, and what cannot be

**Is**: the scrollback and the screen (text, colours, row by row), the
size, and the working directory: the next shell starts where the last one
was, if the host could say and the directory still exists (section 4).

**Marked as a record.** The restored rows are faded (an overlay per row,
the terminal's surface at part strength, so colours stay but nothing
reads as fresh output), and a dim rule in the terminal's own face ends
them, on the row after the record's last row with text (wherever its
cursor was left: a session saved with a list drawn under its line keeps
those rows, above the rule):

    ── restored from 25 Nov, 06:12 · press a key to start a new session ──

and, once a session runs:

    ── restored from 25 Nov, 06:12 · the session below is new ──

The rule is text in the buffer, so it stays in the next record: each
session's boundary remains in the history. Where no shell can run it
ends `· no shell is linked here`, or, in a note that is only shown,
`· this note is only shown: no shell runs here`.

**The new shell starts on the first key or press in the terminal, not
when the note opens.** A reopened note with ten terminals shows ten
records and starts no process. A shell is a process with the user's
rights, and opening a note to read it should run nothing nobody asked
for. The key that starts the shell is also typed into it (the tty echoes
it before the shell's prompt, as type-ahead does in any terminal). A
press alone starts nothing, so text of the record can be selected and
copied. A terminal with no record (new, cleared, the setting off) starts
at once, as before. This is a decision the maintainer may want the
other way.

**Cannot be**: the process, its environment and variables, running and
background jobs, anything a program held in memory, an `ssh` session.

**A full-screen program** (vim, less, htop on the alternate screen):
the normal buffer is stored, the alternate screen is not. If one was
open when the record was written, the rule says so (`· a full-screen
program was open and is not restored`). One entered and left is not in
the record at all, as on a real terminal.

**The shell's own history file** (`~/.bash_history`, zsh's, fish's) is
the shell's. Arrow-up in the new shell comes from that file, not from
this record; this record holds output, which the shell's file never does.
Nothing is passed to the shell (no `HISTFILE`, no injected commands): a
per-block history file would fork the user's history away from their
other terminals, and replaying commands is not ours to do. One gap
follows: bash writes its history on exit, and a shell killed with its
block may not write it.

**Restoring runs nothing.** The record's body goes through a terminal
that is never drawn or listened to and comes out as a screen only (text,
colours, the cursor's place); that is written into xterm before any
session is connected, and what xterm answers to anything in it is
dropped, never typed into a shell (section 5).

## 4. Hosts

Two optional members, for a host that can say where its shell is:

    interface TerminalHandle { cwd?(): Promise<string | null | undefined> }
    interface TerminalHost   { open(opts: { cols, rows, cwd?, hostCwd? }) }

- `cwd()` is asked when a record is written; its answer is kept in the
  header. A host without it leaves it out.
- `hostCwd` is that answer, handed back at the next `open`. It is the
  host's own path (absolute on disk), unlike `cwd`, which stays the
  note's folder as a vault path. It comes from a file: a host treats it
  as it treats `cwd`, a wish from the page, and starts there only where
  it would let the page choose, else at `cwd`.
- **The rule says where**: a record's directory can be any on the disk,
  so when it is not the note's folder (the header keeps that too, as
  `folder`, from a session started with no directory) the rule names it:
  `press a key to start a new session in ~/src/api`, and once a shell
  runs, where the host says it is (`the session below is new · in
  ~/notes`: the directory may be gone, or refused). Home is written `~`
  by the usual places; the editor does not know the host's.

- **eznote (PTY)**: `cwd` is `/proc/<pid>/cwd` of the shell on Linux.
  A record's directory is taken only if it is absolute, a directory,
  and (links resolved) inside the vault's folder or the user's home;
  anything else starts in the note's folder. A session answers only the
  window that opened it. TODO macOS (`proc_pidinfo`) and Windows: no
  cwd there yet; the shell starts in the note's folder.
- **icanhaz-web**: unchanged. It has no `cwd()` and ignores `cwd` and
  `hostCwd`; it gets the stored screen and scrollback for free, since
  those are the editor's. A scripted host of its shape is tested.
- **No shell** (no `terminal` option, or a note only shown): a stored
  record is shown read-only, its rule ending `· no shell is linked
  here`; no record, the "how to link one" message as before.
- **The demo**: a small in-page stand-in shell, labelled as one (`help`,
  `echo`, `ls`, `cd`, `pwd`, `colours`, `seq`, `clear`, `exit`), so the
  storing can be tried without a PTY; `?noshell` turns it off.

## 5. Secrets, and a record from elsewhere

Everything a terminal prints is in the record: `cat .env`, a token in a
URL, a command typed with a password in it (echoed). A password typed at
a prompt that does not echo is not.

- **Not carried** by the editor: a share of the note, a live session,
  the version log and its history panel, replication between devices.
  All refuse hidden paths. The note carries only the link word.
- **Carried**: an export of the vault (the archive takes hidden files),
  any outside sync or backup of the folder (Dropbox, iCloud, Syncthing).
- **Git**: the editor writes `.terminal/.gitignore` holding `*` beside
  the records (whenever it is missing), so `git add -A` in a vault
  leaves the folder out. To commit records on purpose, change what the
  file says; deleted, it comes back at the next write.
- **On disk, eznote**: the folder is `0700` and its files `0600`; what
  an earlier build left is tightened at the first write. Windows:
  nothing is changed (a TODO). A browser's store has no modes.
- The header's `cwd` and `folder` are paths on the host (they name the
  user).

**The setting** is `terminal.history`, **on by default**. On, because it
was asked for and a terminal that forgets is the surprise; because the
editor sends the record nowhere; and because it is the exposure a
terminal emulator's own session restore and the shell's history file
already are. The settings page says where the output goes, what carries
it, and how many records the vault keeps, with **Delete all terminal
history** under the switch (every record, orphans too; the terminals
drawn drop what they show). **Off**: nothing is written, no fence is
given a link, existing records are not shown and are left where they
are until cleared or deleted there. The host's reviewer advised
against on by default until the fixes of this round; whether it stays
on is the maintainer's to say.

**A record is a file, and a file can be anyone's** (a cloned vault, a
sync tool). What the editor does about that:

- Only a link shaped `.terminal/<name>.log` is followed (section 1).
- A record is stat'ed before it is read: over 1 MB, or a link, it is
  not read.
- Its body never reaches the terminal the reader types in. It is
  written into a terminal that is never drawn or listened to, and that
  terminal's screen is serialised again, modes left out: only text,
  colours and the cursor's place go on. Titles, links, character sets,
  focus and mouse reporting, and whatever else a sequence can switch,
  stay behind.
- Under a record, only the reader's own key, paste or composed text
  starts a shell; nothing the terminal sends of itself does.
- The rule goes after the record's last row with text wherever its
  cursor was left, and every row above it is faded: a record cannot
  put rows under its own rule, or switch the fade off.
- A record is written to `<record>.tmp` and renamed into place, so
  nothing is ever written *through* a link standing at either name; a
  records' folder that is a link is refused where the filesystem can
  say. What then happens to the link depends on the host. In a
  browser's store there are no links. In eznote (run in the app, section
  8) Tauri's fs scope refuses every operation at a name that is a link:
  the note it points at is untouched, the link stays, that terminal is
  not recorded, and it says "The terminal's history could not be
  written: forbidden path: …". What was written beside the record is
  removed again.
- A directory from a record is confined by the host (section 4) and
  said in the rule.

## 6. Two views, two devices, a copy

- **Two views of one note in one page** (two tabs, two panes): each has
  its own shell, as before. The first to mount with a shell **owns** the
  record and writes it; the other shows the record as it was when it
  mounted and writes nothing while the owner lives (its rule says so).
  One owner a record in each vault: two vaults in one page that hold
  copies of a note (the demo's peers) each have their own. A view that can write
  nothing (no shell: a preview, a note only shown) never owns.
- **A view never writes over history it has not seen.** Each write
  reads the record's header first (compare and swap on `saved`). A
  record on disk newer than the one this view last read or wrote, and
  not its own doing, is never overwritten. What the view does instead
  depends on whether that record is settled:
  - **It waited on a writer of this page that has gone** (the other tab
    or pane closed): what that writer left is final, and this view
    **records on from it**. Its record becomes the writer's whole
    history, a rule, and this view's own session from its start. The
    screen is not redrawn (the running session's modes and cursor would
    not survive it); the status line says the earlier history is kept
    above the session and shown when the note is reopened.
  - **The record was there but not read**, because the setting was off
    when the terminal was drawn and is turned on under it: the same,
    with the old record above.
  - **Anything else** is a writer this page knows nothing of (another
    window of the app, another device through a sync tool), which may
    still be writing. Joining its record at each of its writes would
    copy each window's session into the other's over and over, so this
    view **stops recording** and says once "Another view kept this
    terminal's history; this session is not recorded". Reopened, it
    reads what is there and records on. Run in the real app with two
    windows: section 8.
- **Two devices**: the vault's own sync never carries the file, so each
  keeps its own. Through an outside sync tool it is two windows, a sync
  delay apart.
- **A live note**: every peer's terminal is its own host's shell. A peer
  neither sees nor writes another's record. The link is an attribute of
  the fence that live mode carries like any other: a peer (or another
  pane's editor) that names the fence first gives the others their
  link. A view that has not yet written a record adopts it and keeps
  its shell; one that has already written under another link is made
  again (its shell ends), since its record is no longer the fence's.
- **A renamed or moved note**: the link is a vault path; nothing changes,
  and the shell goes on. With no link (the setting off) the view knows
  a rename by the editor's own rename having just been made; another
  note loaded in its place ends the shell.
- **A copied note**: the copy shows the original's record, and takes a
  record of its own before its first write (its fence's link is
  rewritten). It never writes or deletes the original's. A copy is a
  note whose record names another note that exists **and still names
  the record**; asked when the record is read, before the first write,
  and whenever the note is no longer the one it was asked for (so a
  copy opened with the setting off, and "Save as", are caught too).
- **Two notes that name one record, and no telling which is the
  original** (a note copied outside the editor, the original then
  renamed: the record names a path that is gone). When the note a
  record names is gone, the vault's notes are looked through for
  another that names the record. None: a rename. One: the record is
  neither's to write; each takes a record of its own at its first
  write (the past they share, then its own session), and the shared
  one is deleted when the last of them lets go. Whichever is opened
  first, no session of one is in the other's history. The look is a
  walk of the vault's Markdown files (5,000 at most), made only then.
- **A copied block**: the link is not copied with a block (the attribute
  is not in the clipboard's HTML). A pasted terminal is a new one, and
  takes a record of its own. Two fences of one note naming one record
  (Markdown pasted as text) are two views of it: the first drawn writes.

## 7. Clearing, and orphans

- **Clear history** (the block's menu, which `keys.blockMenu` opens,
  and the terminal's field dropdown): empties the scrollback and the
  screen but for the line the prompt is on (xterm's `clear`), then
  deletes the record, whichever view asks; keeps the running session;
  and says what it did in the toolbar's status line ("Terminal history
  cleared"; for a copy with no record of its own yet, "Cleared here;
  the record is another note's, and was kept"; or that it could not be
  deleted). Every other view of that record in the page drops its
  restored rows and scrollback too, and a write under way is dropped,
  so nothing writes the cleared screen back. The link stays; what is
  printed from then on is recorded again (if the setting is on).
  Cleared before a session was started under the record, the block is
  a terminal with no record: its shell starts. Cleared where no shell
  is linked, it shows how to link one.
- **Delete all terminal history** (the settings page, under the
  switch): every record in the vault, orphans included; the row says
  how many are kept and how many were deleted.
- **A block removed from the note**: its record is deleted 30 seconds
  later, or when the note is closed, unless the block is back (an undo,
  a paste). After that an undo brings back the block without its
  history.
- **A note deleted in the editor** (the file operations the file tree
  and the palette delete through): the records its fences name are
  deleted with it, read from the note's text first.
- A record another note wrote and still names, or that any other note
  of the vault names (looked for at each deletion), is never deleted
  by these rules.
- Anything else leaves an orphan (section 8), which "Delete all
  terminal history" reaches.

## 8. Gaps and gotchas

Not restored:

- The process, its environment, jobs, and anything typed but not run.
- A full-screen program's screen (the rule says one was open).
- Terminal modes a program left on (mouse, bracketed paste): on purpose.
- The working directory on macOS and Windows, and through icanhaz; on
  Linux, a directory outside the vault and the home (`/srv`, `/tmp`,
  another volume): the shell starts in the note's folder.
- The directory is the **login shell's**: a nested shell, `ssh` or
  `tmux` inside it is not seen.
- Output older than 1000 rows or 256 KB.

Ways the record can be wrong, stale, or missing:

- **A crash or a kill** loses up to five seconds of output (the save
  interval), and the save on quit is best effort: a page that is torn
  down does not wait for an asynchronous write.
- **A second window of the app on the same note is not recorded** once
  the other window has written newer history (section 6): its session
  is lost when it closes. It says so once, in the status line, which is
  easy to miss. (A second tab or pane in one window records on when the
  first closes.)
- **A view that recorded on from another's history does not show it**
  until the note is reopened; its record is right, its screen is its
  own session's.
- **A partial write** can no longer truncate a good record (write
  beside, rename). A file whose header's `length` disagrees with its
  body is shown and its rule says `(incomplete)`. A header that does
  not parse, another format version, a size no terminal has, a link,
  or a file over 1 MB: nothing is restored, the next write replaces it.
- **A write that fails** (a full disk, a read-only folder) is said once
  in the status line and tried again after 5 s, 10 s, 20 s… up to a
  minute; the old record stands meanwhile.
- **A resize** reflows soft-wrapped lines only.
- **The working directory** is the last one seen at a save: a `cd`
  right before `exit` can be missed.
- **A program that repaints the normal screen from the top** (`top`,
  Ctrl+L): the fade is taken off the rows on screen when a program
  homes the cursor or erases the display. Less common ways of moving
  into old rows (scroll regions, reverse index) are not caught: such a
  program's output could be drawn faded.
- **The setting off, then on**: the old record is shown again at the
  next opening, as stale as it was. A terminal already running when it
  is turned on keeps the old record above its session (not on screen
  until the note is reopened).
- **"Clear history" in one view empties the other views' scrollback
  too**, their own session's included.

**The automatic edit.** Opening a note that holds a bare
```` ```terminal ```` fence, and letting its shell print, writes the link
into the note and saves it: nobody typed, and the note changed (a git
diff from reading a note). Two devices that each open the same note
with an unnamed fence each name it; the version log then has two edits
of one line to merge, and one link wins (the other device's record is
an orphan, and its view, if it had written, is made again). A copy and
a "Save as" rewrite their link the same way.

What can leak where: section 5.

Orphan records (deleted only by "Delete all terminal history"): a note
deleted outside the editor or by another tool; a folder deleted with
notes in it (only a note's own deletion reads its fences); a block
deleted right before the app is killed; a note saved by an old editor
(the link dropped); a note closed or killed between a terminal's first
output and the note's next save (the record is written, the link is
not: with "Save as you type" off, until you save); the losing link of
two devices' namings. TODO: a sweep of `.terminal/` against the vault's
notes.

A cut block: a terminal cut and pasted (in the same note or another)
comes back without its link, so without its history; the record is
deleted 30 seconds after the cut. Moved by dragging, or brought back by
an undo, it keeps it.

The record grows a rule per session: each restore that is typed under
leaves its `── restored from … ──` line in the history. They are not
collapsed.

Costs taken on in the fix round: a record is parsed twice on restoring
(the throwaway terminal); each write first reads the record on disk
(256 KB at most); the fade is one xterm decoration per restored row
(1001 at most), drawn again after each resize. None measured on a slow
machine.

One writer per record is kept per page by the store and the path. The
store is the filesystem object the host gave its editors (found under
any wrapper that names what it wraps): a host that hands each editor an
object of its own would get a writer per editor, and the compare and
swap is then what keeps them apart.

eznote keeps running when its window is closed (the window hides). The
page hears that it is hidden and writes its records then; there is no
"quit" it hears.

Run once by hand in the real eznote window (Xvfb;
`docs/agent-2026-11-13/shots-11/C-eznote-edges.sh`, which prints what it
finds on disk):

- **Two windows of the app on one vault, a shell in each on the same
  terminal** (`eznote --new-window`, handed to the running app). The
  second read the record, the first went on printing, the second then
  started a session and printed: the record holds the first's later
  output and none of the second's, and the second says "Another view
  kept this terminal's history; this session is not recorded".
- **`.terminal` a link to a folder outside the vault**: nothing is
  written through it; the terminal says its history could not be
  written.
- **A record that is a link to a note**: the note is as it was; the
  link is neither followed nor replaced (the scope refuses); said in
  the window.

Not tested: macOS and Windows (nothing here ran on either; the
non-Linux `cwd_of` and the non-Unix `secure` are stubs); the record
under an outside sync tool; Firefox (the suite ran in Chromium, the app
in WebKitGTK); **a live session with two peers each holding a shell**
(the adoption of a link is tested by dispatching the attribute change
a peer's naming makes, not through live mode itself); a vault of thousands of
notes (the walk for another note naming a record is capped, not
timed); icanhaz's daemon (a scripted host of its shape is tested); the
shell's pid forgotten at exit (needs a running app).

Limits chosen: 1000 scrollback rows, 256 KB a record, 1 MB to be read
at all, a save 1 s after output stops and at most 5 s apart, a failed
write tried again after 5 s doubling to 60 s, 30 s before a removed
block's record goes, ids of 8 characters, half a second for a host to
say where its shell is.
