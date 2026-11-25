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
  directory as the host reported it (left out when it cannot say), `cut`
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
Each write is the whole record (no append), so a reader never sees half
of two states. Only output makes a write: a record that is restored and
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
them:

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

**Restoring runs nothing.** The record is written into xterm before any
session is connected, and what xterm answers to queries in it (a crafted
record's device-status request) is dropped, never typed into a shell.

## 4. Hosts

Two optional members, for a host that can say where its shell is:

    interface TerminalHandle { cwd?(): Promise<string | null | undefined> }
    interface TerminalHost   { open(opts: { cols, rows, cwd?, hostCwd? }) }

- `cwd()` is asked when a record is written; its answer is kept in the
  header. A host without it leaves it out.
- `hostCwd` is that answer, handed back at the next `open`. It is the
  host's own path (absolute on disk), unlike `cwd`, which stays the
  note's folder as a vault path. It comes from a file: a host treats it
  as it treats `cwd`, a wish from the page, and starts there only if it
  is a directory, else at `cwd`.

- **eznote (PTY)**: `cwd` is `/proc/<pid>/cwd` of the shell on Linux.
  TODO macOS (`proc_pidinfo`) and Windows: no cwd there yet; the shell
  starts in the note's folder.
- **icanhaz-web**: unchanged. It has no `cwd()` and ignores `cwd` and
  `hostCwd`; it gets the stored screen and scrollback for free, since
  those are the editor's.
- **No shell** (no `terminal` option, or a note only shown): a stored
  record is shown read-only, its rule ending `· no shell is linked
  here`; no record, the "how to link one" message as before.
- **The demo**: a small in-page stand-in shell, labelled as one (`help`,
  `echo`, `ls`, `cd`, `pwd`, `colours`, `seq`, `clear`, `exit`), so the
  storing can be tried without a PTY; `?noshell` turns it off.

## 5. Secrets

Everything a terminal prints is in the record: `cat .env`, a token in a
URL, a command typed with a password in it (echoed). A password typed at
a prompt that does not echo is not.

- **Not carried** by the editor: a share of the note, a live session,
  the version log and its history panel, replication between devices.
  All refuse hidden paths. The note carries only the link word.
- **Carried**: an export of the vault (the archive takes hidden files),
  a git commit of the vault folder (ignore `.terminal/`), any outside
  sync or backup of the folder (Dropbox, iCloud, Syncthing).
- The header's `cwd` is a path on the host (it names the user).

**The setting** is `terminal.history`, **on by default**. On, because it
was asked for and a terminal that forgets is the surprise; because the
record stays inside the replica by construction; and because it is the
exposure a terminal emulator's own session restore and the shell's
history file already are. The settings page says plainly that what a
terminal prints is written to a file in the vault. **Off**: nothing is
written, no fence is given a link, existing records are not shown and
are left where they are until cleared.

## 6. Two views, two devices, a copy

- **Two views of one note in one page** (two tabs, two panes): each has
  its own shell, as before. The first to mount **owns** the record and
  writes it; the other shows the record as it was when it mounted and
  writes nothing (its rule says so). When the owner goes, the other
  takes over at its next write. A view that can write nothing (no shell:
  a preview, a note only shown) never owns.
- **Two windows or devices**: no coordination. Each write is a whole
  record; the last writer wins. The vault's own sync never carries the
  file, so two devices each keep their own.
- **A live note**: every peer's terminal is its own host's shell. A peer
  neither sees nor writes another's record.
- **A renamed or moved note**: the link is a vault path; nothing changes.
- **A copied note**: the copy shows the original's record, and at its
  session's first output takes a record of its own (its fence's link is
  rewritten). It never writes or deletes the original's. Told by the
  header's `note`: another note's path that still exists is a copy; one
  that is gone is a rename.
- **A copied block**: the link is not copied with a block (the attribute
  is not in the clipboard's HTML). A pasted terminal is a new one, and
  takes a record of its own. Two fences of one note naming one record
  (Markdown pasted as text) are two views of it: the first drawn writes.

## 7. Clearing, and orphans

- **Clear history** (the block's menu, which `keys.blockMenu` opens,
  and the terminal's field dropdown): deletes the record, empties the
  scrollback and the screen but for the line the prompt is on (xterm's
  `clear`), keeps the running session, and says "Terminal history
  cleared" in the toolbar's status line. The link stays; what is printed
  from then on is recorded again (if the setting is on). Cleared before
  a session was started under the record, the block is a terminal with
  no record: its shell starts. Cleared where no shell is linked, it
  shows how to link one. In a copy that has not yet taken its own
  record, it unlinks the copy and leaves the original's file.
- **A block removed from the note**: its record is deleted 30 seconds
  later, or when the note is closed, unless the block is back (an undo,
  a paste). After that an undo brings back the block without its
  history.
- **A note deleted in the editor** (the file operations the file tree
  and the palette delete through): the records its fences name are
  deleted with it, read from the note's text first.
- A record another note wrote, while that note exists, is never deleted
  by these rules.
- Anything else leaves an orphan (section 8).

## 8. Gaps and gotchas

Not restored:

- The process, its environment, jobs, and anything typed but not run.
- A full-screen program's screen (the rule says one was open).
- Terminal modes a program left on (mouse, bracketed paste): on purpose.
- The working directory on macOS and Windows, and through icanhaz.
- Output older than 1000 rows or 256 KB.

Ways the record can be wrong or stale:

- **A crash or a kill** loses up to five seconds of output (the save
  interval), and the save on quit is best effort: a page that is torn
  down does not wait for an asynchronous write.
- **A partial write**: the header's `length` disagrees with the body;
  what is there is shown and the rule says `(incomplete)`. A header that
  does not parse, another format version, a size no terminal has, or a
  file over 1 MB: nothing is restored, the next write replaces the file.
- **Two windows on one vault**: last writer wins, whole records.
- **A resize** reflows soft-wrapped lines only.
- **The working directory** is the last one seen at a save: a `cd`
  right before `exit` can be missed.
- **A program that repaints the normal screen from the top** (`top`,
  Ctrl+L): the fade is taken off the rows on screen when a program
  homes the cursor or erases the display. Less common ways of moving
  into old rows (scroll regions, reverse index) are not caught: such a
  program's output could be drawn faded.
- **The setting off, then on**: the old record is shown again, as stale
  as it was.

What can leak where: section 5.

Orphan records (never deleted): a note deleted outside the editor or by
another tool; a folder deleted with notes in it (only a note's own
deletion reads its fences); a block deleted right before the app is killed; a note
saved by an old editor (the link dropped); a note closed or killed
between a terminal's first output and the note's next save (the record
is written, the link is not: with "Save as you type" off, until you
save). TODO: a sweep of `.terminal/` against the vault's notes.

A cut block: a terminal cut and pasted (in the same note or another)
comes back without its link, so without its history; the record is
deleted 30 seconds after the cut. Moved by dragging, or brought back by
an undo, it keeps it.

The record grows a rule per session: each restore that is typed under
leaves its `── restored from … ──` line in the history. They are not
collapsed.

The fade is 1001 xterm decorations at most (one per restored row), drawn
again after each resize. Not measured on a slow machine.

eznote keeps running when its window is closed (the window hides). The
page hears that it is hidden and writes its records then; there is no
"quit" it hears.

Not tested: macOS and Windows PTYs (nothing here ran on either, and the
macOS branch of `cwd_of` is a stub that was never compiled); the record
under an outside sync tool; Firefox (the suite ran in Chromium, the app
in WebKitGTK); the 30-second timer itself (the tests close the note, which
runs the same deletion at once); a live session with two peers each
holding a shell (the rule follows from hidden paths, and from the link
being an attribute live mode carries as any other; no scenario runs
it); icanhaz's daemon (a scripted host of its shape is tested).

Limits chosen: 1000 scrollback rows, 256 KB, a save 1 s after output
stops and at most 5 s apart, 30 s before a removed block's record goes,
ids of 8 characters.
