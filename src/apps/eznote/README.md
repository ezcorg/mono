# eznote

A fast Markdown scratch pad built on [`@joinezco/markdown-editor`](../../typescript/markdown-editor),
Tauri, and Solid.

The editor fills the window. Its top row is the title bar: the top
panes' heads of tabs (the markdown editor's workspace with
`chrome: 'window'`, as in its demo), the shown tab being the search field
(⌘P: files by name, notes by what they say, and the editor's commands),
with the app's menu at its end (a chevron: the theme, the side panel,
the command palette, the settings page and which build this is; the
markdown editor's `createAppMenu`, where the light/system/dark toggle
stood) and, on macOS, the
system's traffic lights at its start (`src/lib/window-chrome.tsx`). The
room those take is given to the heads as the library's insets
(`--ezco-mde-head-inset-start/-end`, measured), so tabs shrink, then
scroll, before they would stand under either. A press on the row where
there is no control (the heads' insets, the strip's and the bar's empty
part) moves the window and a double press maximizes it; a tab, the field,
"+" and the menu's button are never handles. The notes folder shows as a tree
beside the note.

The theme is a setting of the vault (`appearance.theme`: light, dark or
auto), chosen in the menu or on the settings page (⌘,: a tab titled
Settings) and applied by the app (`data-theme`, the code blocks, the
window's own theme so GTK's frame follows). A copy in `localStorage`
(`eznote-theme`) is what the window is painted from before the vault is
read: a mirror of what the settings last said, and no vault's default (a
vault with no theme chosen is Auto, whatever the last one had). An
install that stored a theme before the settings held it has it written
into the first vault's settings once, as a choice (`src/lib/theme.ts`,
`src/theme.browser.ts`).

The chrome's design is a setting too (`appearance.borders`: lines, or
the borderless design; Settings, Appearance, "Borders", or the palette's
"Use borderless design"), applied by the app as `data-borders` on the
root beside the theme. Its copy (`eznote-borders` in `localStorage`) is
painted as the page loads, so a borderless window does not open with
lines; like the theme's it is a mirror, not a default
(`src/borders.browser.ts`).

Everything in the row is vertically centred in it: the tabs, their
names, "+", the side panel's button and the search pill (the library's),
the menu's button and the window controls (the app's: 20px tall whatever
the font or the scale, 7px of air over and under them in the 34px over
the row's hairline, each taking a press over 24px of height). The
browser suite measures it.

`pnpm test:browser` lays the row out in Chromium
(`src/title-row.browser.tsx`: no overlap, the button's line, the insets,
the handles, at 900, 700 and 480 px; the menu opened from the row; every control and tab within
half a pixel of the row's centre line, 4px or more over and under it, in every title-bar mode, both themes, with a larger
root font, a taller UI font and at 125%, 150% and 200% scale; the side panel's button in one place in every state); `pnpm test` runs the unit tests;
`pnpm test:all` runs both, and is what CI's `eznote` job runs
(`.github/workflows/pr-tests.yml`, with `CHROMIUM_BIN` as the editor's
job sets it). Notes are real files on disk, in `~/Documents/eznote/` unless the
command line names another folder (below), autosaved as you type, and the folder is a vault (`@joinezco/vault`): `[[wikilinks]]`
resolve and create notes, what links to a note is listed under it, renaming
a note rewrites every link to it, and each note is given a stable `id:` in
its front matter the first time it is opened.

## The title bar on Linux

On Linux the row of tabs and the app's menu button is the window's title bar,
and no mode shows title text unless asked to. The mode is chosen once,
when the app starts (`src-tauri/src/decorations.rs`):

| mode | when | frame | controls | who resizes | who moves | title text |
|---|---|---|---|---|---|---|
| `client` | `XDG_CURRENT_DESKTOP` names GNOME, Unity, Budgie, Pantheon or COSMIC | GTK's own client-side frame (shadow, resize borders), its title bar empty and hidden | the app's, in the row, as GTK's `gtk-decoration-layout` says | GTK's frame | a press on the row's empty part (`start_dragging`); a double press maximizes | none |
| `plain` | a stacking desktop that is not GNOME's (KDE, Xfce, labwc, wayfire), or an unknown one | none (`decorations: false`); square corners, no shadow | the app's, as in `client` (see below for which) | the app: a press within 5px (times the screen's scale) of an edge (Tauri's undecorated resizing); the panes along the right and bottom edges keep their scrollers out of that strip, so a press on a scrollbar scrolls | as in `client` | none |
| `bare` | a tiling compositor (below), named by `XDG_CURRENT_DESKTOP`, else by the session's name or its socket | none | none | the compositor (its layout; a floating window by its own binding, such as Hyprland's Super + right drag or `resize_on_border`) | the compositor; a press on the row's empty part still asks (a floating window moves, a tiled one stays); a double press does nothing | none |
| `system` | only when asked | on X11 the window manager's; on Wayland a GTK header bar of Tauri's (tao's `WlHeader`: GTK 3 asks no Wayland compositor for a frame) | the frame's (on Wayland always minimize, maximize and close: tao fixes that header bar's layout) | the frame | the frame's title bar (and the row, as above) | the frame's: the vault's name |

Which desktop gets which mode, and why (`DESKTOPS` in `decorations.rs`;
the first name of `XDG_CURRENT_DESKTOP`'s colon-separated list that is
here decides, without regard to case: `Hyprland:wlroots` is Hyprland,
`ubuntu:GNOME` is GNOME):

| desktop | mode | why |
|---|---|---|
| GNOME, Unity, Budgie, Pantheon, COSMIC | `client` | their own apps draw header bars; mutter draws none for a window that has its own |
| Hyprland, sway, river, niri, dwl | `bare` | tiling Wayland compositors: windows are tiled, closed and moved by the compositor's keys, which draw no buttons and need none |
| i3, bspwm, dwm, xmonad, qtile, herbstluftwm | `bare` | tiling window managers (X11; qtile both), the same |
| awesome | `bare` | its default configuration floats windows but draws its own title bar, with its buttons, around each: the app's would be a second set |
| KDE, XFCE | `plain` | stacking desktops: windows float and are resized by their edges |
| labwc, wayfire | `plain` | stacking Wayland compositors (labwc is openbox-like; wayfire's tiling is an optional plugin) |
| anything else, or none | `plain` | (and none named: the hints below first) |

When `XDG_CURRENT_DESKTOP` is empty or unset, the session's own name is
read against the same table: `XDG_SESSION_DESKTOP`, then
`DESKTOP_SESSION` (its last path component, as some display managers
give the session file's path), so a river, dwl, bspwm, dwm, xmonad or
herbstluftwm session a display manager started is `bare`. Then the
variables a tiling compositor sets for every process it starts decide
`bare`: `HYPRLAND_INSTANCE_SIGNATURE` (Hyprland), `SWAYSOCK` (sway),
`I3SOCK` (i3, and sway), `NIRI_SOCKET` (niri). A current desktop is
believed over all of them (sway run inside GNOME is GNOME's). A window
manager started with `startx` or from a TTY usually sets none of these:
it is `plain` unless told (`--decorations bare`, `EZNOTE_DECORATIONS`).

**The override**, both ways: `eznote --decorations <mode>` (client,
plain, bare, system; any case) for the app's run, and
`EZNOTE_DECORATIONS=<mode>` for a session (Hyprland:
`env = EZNOTE_DECORATIONS,plain` in `hyprland.conf`). The command line
wins over the variable: it is the nearer and the more deliberate of the
two. A variable that names no mode is said once on standard error and
ignored (the guess stands); a flag that names none is a usage error. The
mode is the app's: a later `eznote --decorations …` reaches the running
app (it stays resident when its window closes), which keeps its mode and
says so; quit it to change. The app says once on standard error what it
chose and why (`eznote: window decorations: Bare (XDG_CURRENT_DESKTOP
names Hyprland), controls at the start [], at the end []`). There is no
setting in the app for it: the mode is chosen before the first window
and the vault it shows exist, and a vault's `.settings/` follows the
vault to other machines, where the desktop may differ.

`bare` also takes Tauri's undecorated resizing off the window: in a
tiling session a press within 5px of an edge (the scrollbar's outer
pixels, a tab pressed at the row's top) asked the compositor to resize
the window, which a tiled window's compositor does not do (sway acts on
it for a floating window only; Hyprland's answer was not seen here), and
GDK drops its own grab of the press on asking (`gdk_seat_ungrab` in
`gdk_wayland_window_begin_resize_drag`). A floating window is resized by
the compositor's own binding instead. Tauri has no switch for it; `detach_edge_resizing`
finds its two handlers on the web view by their order and disconnects
them, and if it finds another shape (a Tauri upgrade) it leaves them and
says so on standard error.

**Where the controls' layout comes from.** On Wayland GTK 3 reads
`gtk-decoration-layout` from GNOME's key
`org.gnome.desktop.wm.preferences button-layout` whatever the desktop
(`gdk/wayland/gdkscreen-wayland.c`), and on X11 from the desktop's
settings daemon (XSETTINGS), else from its own default,
`menu:minimize,maximize,close`. The key's default is GNOME's
`appmenu:close`, and a distribution's own default can be given to its
desktop only (GLib's per-desktop overrides, matched against
`XDG_CURRENT_DESKTOP`; Ubuntu's three buttons, as far as is known, are
given to `ubuntu` sessions that way). So outside GNOME's desktops on
Wayland the key usually holds GNOME's default, meant for GNOME:
`gsettings get org.gnome.desktop.wm.preferences button-layout` shows
it, and the same with `XDG_CURRENT_DESKTOP=ubuntu:GNOME` before it
shows Ubuntu's.

So `plain` (which is not GNOME) follows that key only where someone set
it: on Wayland, the key at its default (no value in the user's
dconf, or no GNOME schema at all) gives GTK's own default, the three
controls at the end, as an X11 session with no settings daemon does; a
value someone set (GNOME Tweaks, KDE's GTK settings module, `gsettings
set`) and X11's XSETTINGS are followed. `client` follows GTK's
layout as read, whatever its source (on GNOME's desktops the key is the
desktop's own): GNOME's close at the end, Ubuntu's three, elementary's
close at the start, following a change made in GNOME Tweaks while
running; maximize shows restore while maximized. The window title (what
a task switcher shows) is the vault's name alone (`eznote` for the
default vault, `notes` for another, `(read-only)` after). macOS keeps
its overlay title bar with the traffic lights at the row's start;
Windows keeps the system's title bar over the row (unchanged).

Not done or not seen here (a VM: Xvfb with openbox, and a headless sway
on Wayland with software rendering, no GPU and no input device): no
Hyprland (it needs a GPU session), no mutter, no KDE; the shadow and
resize borders under mutter; a floating window in a tiling compositor
moved by a press on the row, or resized by the compositor's binding; the
compositor's answer to a press at a `plain` window's edge; the layout
following GNOME Tweaks live; Ubuntu's own override file (a stand-in with
the same group was used); a HiDPI or fractional scale on a real screen
(the browser suite emulates 125%, 150% and 200%). Alt+F7 and Alt+F8 are
mutter's own keys and need no title bar.

## What of the editor is on

Every feature `@joinezco/markdown-editor` offers a host is on in eznote,
except where the table says why not (m8 D1). "Checked" is in the
release build under Xvfb (WebKitGTK 2.52), shots in the mission's
hand-off (`D1-*-after.png`). `--read-only` turns off what writes
(autosave, ids, the version log, stand-in files, terminals).

| Feature | On | Notes |
|---|---|---|
| Comments (threads as documents, the tag in the line, the card, the panel ⌘⇧M, reactions) | yes | behind the library's switch until it ships (`comments-feature.ts`): eznote calls `enableComments()` before any editor is made; written as the local user (`comments.author`), reactions in the vault's state. Checked: tag, card, reply field |
| History (⌥⌘Y / Ctrl+Alt+Y: versions beside the note, restore, undo) | yes | reads the vault's version log; checked |
| Link previews (cards under a URL, on hover, in the link popover) | yes | fetched by the Rust side (`link_preview`); the CSP's `img-src https:` shows the image. Checked (example.org) |
| Embeds: video, audio, providers' players behind a card | yes | the card is drawn without fetching; a pressed card loads the player in a frame (`frame-src https:`). The card checked; the player not (this machine's network re-signs TLS, which WebKit refuses) |
| Terminal (```` ```terminal ````) | yes | the login shell in a PTY (`terminal:default`); checked |
| Doodle (```` ```doodle file.svg ````) | yes | checked (sheet and tools) |
| Code blocks, language servers, stand-in files, tabs of fences | yes | the TypeScript server starts on a fence's first focus |
| Outline, file tree (⌘⇧E), the side panel and the button that hides it (at the tab bar's start; ⌘⌥B) | yes | checked |
| Tabs in the side panel (`layout.tabs: side`; the palette's "Show tabs in side panel") | yes | the library's. The app keeps its own copy of the choice (`eznote-tabs` in localStorage, as its theme) so the window opens as it was left. The bar then holds no tab and no name: a search pill on the row's middle, which is the tab's field when pressed. Measured in the title row's browser suite (`src/side-tabs.browser.tsx`: the button clear of the lights' room, the pill on the window's middle and clear of the row's end, the bar on both sides of it still the window's handle); seen in the real window under Xvfb and a headless sway (mission 11's `A2-eznote-*` shots) |
| Backlinks under the note (⌘⇧L) | yes | the vault's link index; checked |
| Settings (the field's `settings` mode, `.settings/` files) | yes | checked |
| The reader's style sheet (`editor.css`, the setting "The note › Css") | yes | a setting; nothing for the host to do |
| Math, footnotes, callouts, images (pasted into `attachments/`), front matter and ids, emoji, slash commands, the selection, block and link menus, path completion, typing replacements, folding, the conflict notice | yes | the library's defaults; math, footnote and callout checked |
| Sharing and live mode ("Share this note…", "Edit live") | no | needs a transport to the peers, which the app has none of: the demo's are its dev server's WebSocket relay and iroh-web over the internet's relays (`?iroh`), neither wired into the Tauri shell (an iroh endpoint on the Rust side is the way; not built) |
| Prose actions (rewrite, summarize, continue, ask) | on icanhaz | a model is the host's: offered when the window is on an icanhaz daemon ("The host", below), asked for at its tray the first time one runs; on this computer directly there is none |

## The host

A window's notes, its terminals and its model all come from **one
host**, chosen when the window opens (`@joinezco/icanhaz-sdk`; the
design is `docs/agent-2026-11-13/sdk.md`):

- **This computer directly**, as eznote always was: the folder through
  Tauri, the login shell in eznote's own PTY, no model.
- **icanhaz on this computer**, when its daemon (the tray, or
  `icanhazd`) runs **and serves the notes' folder**: its root is that
  folder or one above it (`ICANHAZ_ROOT=~/Documents` for eznote's
  default `~/Documents/eznote`). The notes are then the same files; the
  terminals are the daemon's shells (starting in its home folder) and
  the prose actions use its model. A daemon rooted elsewhere (a tray
  started with no root serves a demo tree under the temp directory) is
  passed over, and the host's line says so.

Each window is held to its one host on the Rust side too
(`src-tauri/src/windows.rs`): a window on icanhaz is refused eznote's
own PTY, a window on this computer is refused every command that
reaches the daemon, until the window's page is loaded anew. The page
names no folder to the daemon (the grant is over the folder the window
was launched on, placed under the daemon's root in Rust) and none of
the words the tray shows. A window whose folder was named on the
command line is on this computer from its launch.

eznote looks for the daemon by itself at each start (the choice
`Automatic`). The first time it meets one, the tray asks three times:
to register the application `eznote` (the waiting window shows the key
fingerprint the tray should show), for a read-only glance at where the
daemon keeps its files, and for the notes' folder; then once for a
terminal and once for the model, each the first time one is used. They
last until revoked, and are listed, narrowed and revoked in the tray
under `eznote`, `editor` (or `icanhaz grants list`).

A daemon rooted elsewhere is asked again at every start of eznote, so
starting it again with its root at or above the notes is enough: the
next eznote window is on it, with nothing pressed. Until then eznote
keeps the read-only glance at that daemon's root (to ask without a new
question at the tray); it is given back once the daemon serves the
notes.

What the tray refuses is not worked around. Refused at start, the
window has no host: it says who refused and offers "Ask again" and "Use
this computer directly"; it shows the same after a restart, until one is
pressed. A grant revoked while the window is open is remembered the same
way (the next start shows the refusal whether or not the daemon runs). A
question nobody answers at the tray (110 seconds) is said as that, and
asked again at the next start. A daemon that is found and then fails
unexplained is no host either; only a start that finds no daemon at all
opens on this computer by itself.

While a window's host is not ready (a grant revoked, the daemon stopped,
or stopped and started again: its connection ended), or a save failed,
the note says so in a line over itself that stays ("Not saved: …", with
"Copy this note's text"), its tab keeps its unsaved mark and the menu's
button carries a dot. Closing a tab or a window with such words, or
"Choose the host again" (which reloads the window), asks first. Nothing
is taken from the other host meanwhile, and nothing is mended behind
the note: the window stays so until it is started again.

Opening the vault through the daemon is slower than through Tauri (a
read is three calls, each through the IPC and the socket): measured here
in a debug build, 300 notes open in two to three seconds against a third
of one, 2,000 in ten to thirteen against two and a half. `eznote
--verbose` prints which host a window is on, how long the probe took and
how long its vault took to open.

Which host a window is on is the last line but one of its menu ("Host:
icanhaz on this computer"), with the ways to change it under it, and a
row under Settings, Advanced. A window on a folder named on the command
line (another than eznote's own notes) is on this computer directly;
`--read-only` asks the daemon for the files to read and follow only.

The Rust side is the `icanhaz` plugin (`src-tauri/src/icanhaz.rs`): an
application on the daemon's own Unix socket under a key kept in the
app's data directory (`icanhaz/application.key`), carrying byte streams
for the page and only for the interfaces a host is made of. Linux and
macOS; on Windows the host is this computer.

```sh
src/scripts/check-icanhaz-sdk.sh   # the SDK, eznote's link and the editor's rule, against a real icanhazd
```

## The command line

```
eznote [OPTIONS] [PATH]
```

Opens PATH, a note or a folder, in the vault it belongs to; with no PATH,
the default vault (`~/Documents/eznote`). A **vault** is a folder with a
`.vault/` (the vault's own state) or a `.settings/` (the editor's settings);
a path is in the nearest such folder among its ancestors.

| PATH | opens |
|---|---|
| a note or folder inside a vault | that vault, that note (a folder: its most recent note) |
| a folder outside any vault | the folder, made a vault (eznote writes `.vault/`) |
| a file outside any vault | its folder, made a vault, and the file |
| a missing note inside a vault | the note, created (`.md` added when it has no extension, or one without a letter: `v1.2`); `--no-create` refuses |
| missing, outside any vault | refused; `--create` makes a new vault (a path with an extension is a note in it) |

The home folder and `/` are never made a vault implicitly (a vault is
indexed in full): `--vault` may still name them.

- `--vault DIR`: open PATH in this vault (PATH must be inside it; a
  relative PATH is from the current directory, not from DIR), or the vault
  itself.
- `--create` / `--no-create`: create anything missing, a new vault
  included / nothing (the last given wins).
- `--new-window`: a new window even if one already shows the vault.
- `--read-only`: show the notes, write nothing to them (no autosave, no
  ids, no version log, no stand-in files, no terminals); a window of its
  own.
- `-v, --verbose`: say what is opened, and why, on standard error; the
  running app then logs every later launch too.
- `--version`, `--help`.

One eznote runs at a time: a second `eznote …` hands its arguments to the
running one (the single-instance plugin; on Linux over the D-Bus session
bus) and exits, and the running app opens the note in the window that
shows its vault (a new tab) or in a new window. Each window's title names
its vault. There is no `--config-file`: settings live in the vault's
`.settings/`. `scripts/test-cli.sh` runs every case against a build (on an
X display); `src-tauri/src/cli.rs` has the rules and their unit tests.

On macOS the binary is `eznote.app/Contents/MacOS/eznote`: link it onto the
PATH (`ln -s /Applications/eznote.app/Contents/MacOS/eznote /usr/local/bin/eznote`).

## Terminal

A ```` ```terminal ```` fence in a note is a live shell (the "Terminal"
slash command, or "Terminal" in an empty fence's dropdown, makes one): your
login shell (your passwd entry's, not `$SHELL`) in a PTY, started in the
note's folder, as you, with the app's environment and
`TERM=xterm-256color`. The PTY is the `terminal` plugin in
`src-tauri/src/terminal.rs` (`portable-pty`; output over a Tauri channel,
keystrokes, resize and close as commands), reached from
`src/lib/terminal.ts`. Its commands are allowed by `terminal:default` in
`src-tauri/capabilities/default.json`; take that line out and the blocks
show the refusal instead. Each block's shell is killed when the block
goes, when the page starts loading again (a reload), when the window is
destroyed, or when the app quits.

**What a terminal showed is kept** (the editor's terminal history; its
README's "History" and `docs/terminal-history.md` there). The screen and
scrollback are written to a hidden file in the notes folder,
`.terminal/<id>.log`, which the fence names (```` ```terminal
.terminal/k3x9qa7b.log ````): secrets printed included. The folder is
made `0700` and its files `0600` (what was there before is tightened at
the first write; `src/lib/tauri-vfs.ts`, the plugin's `secure`), a
record is never written through a link, and the folder holds a
`.gitignore` of `*`, so a `git add -A` in the notes folder leaves it
out. A backup or a sync tool of the folder still carries it. Reopened, the block shows
that record faded, with a rule saying when it is from, and starts no
shell until you type in it; the new shell starts in the directory the
last one was in, if that is inside the notes folder or your home
(anything else, or a directory that is gone: the note's folder; the
rule says where). That directory is read from `/proc/<pid>/cwd` (the
plugin's `cwd` command), so **on Linux only**: on macOS and Windows the
new shell starts in the note's folder (a TODO in `terminal.rs`). A block
with no record starts its shell when it is drawn, as before. *Clear
history* in the block's menu deletes the record; the setting *Keep
terminal history* (Settings, Notes) turns the keeping off, and *Delete
all terminal history* under it deletes every record in the folder. The record is
written a second after output stops, when the shell exits and when the
window is hidden; an app killed outright can lose the last five seconds.

## Link previews

A URL on a line of its own gets a card under it (title, description,
image), and a link in a sentence shows one when the pointer rests on it.
The page is fetched by the Rust side, not the webview: the `link_preview`
command (`src-tauri/src/link_preview/`, allowed by `allow-link-preview` in
`capabilities/default.json`) fetches `http(s)` pages only, never an
address on this machine or its network (each redirect checked, five at
most; the addresses checked are the ones connected to, so no proxy is
used), for 8 seconds (15 in all), the first 512 KB, HTML only, with a plain
User-Agent and no cookies or referrer, and answers with the Open Graph
tags it found. The editor keeps the answers in
`~/Documents/eznote/.vault/state/<you>/link-previews.json` (a week; a day
for a page without one; a failed fetch, offline say, is retried after a
minute or when the network is back). A card's image is loaded by the webview from
the image's host, without a referrer.

To turn previews off: `[https://…]{.nopreview}` for one link (the card's
×; a click into such a link fetches nothing: the link popover shows its
card only from the cache, or after its "Preview" is pressed),
`previews: false` in a note's front matter (nothing fetched for it, the
link popover included), or the settings `linkPreviews.cards` /
`linkPreviews.hover` / `linkPreviews.popover` (the card in the link
popover; type `settings` in the toolbar).

## Memory

`scripts/memory.sh [pid]` prints a running eznote's processes (the app,
WebKit's web and network processes, a shared worker's process) with RSS
and PSS. `scripts/xvfb-run.sh <binary>` runs a build on a headless X server
(the WebKitGTK settings it needs there). What was measured and why the
TypeScript server of ```` ```ts ```` fences starts on focus:
`docs/agent-2026-10-26/m4-eznote.md`.

## Scrolling

Why wheel scrolling is laggier than in a browser, what was fixed, what is
WebKitGTK's and what to try: `docs/scrolling.md`.
`scripts/measure-scroll.sh <binary> --compare` measures it in the web
view the app runs in (the wheel with smooth scrolling on and off and the
scrollbar dragged, over the same 3,000 px) (`EZNOTE_MEASURE=scroll`: the page counts its frames, its main
thread's lateness and its scroll handlers, and the app prints the
report); `scripts/scroll-chromium.mjs` does the same in Chromium through
the DevTools protocol. `EZNOTE_WEBKIT_SMOOTH_SCROLLING=0` (or `=1`) turns
WebKitGTK's smooth scrolling off (on) for a run.

## Releases

`.github/workflows/release-eznote.yml`: an `eznote-v<version>` tag (the
version in `src-tauri/tauri.conf.json`) builds macOS (universal, signed and
notarized), Windows (signed through Azure Trusted Signing) and Linux (deb,
rpm, AppImage), with updater signatures and `latest.json`, into a GitHub
release. The secrets it needs, and how to get each, are in
`docs/agent-2026-10-26/m4-eznote.md`. The updater public key in
`tauri.conf.json` is a throwaway one: replace it with your own
(`pnpm tauri signer generate`) before the first release.
`src-tauri/tauri.release.conf.json` turns the updater artifacts on for the
release only (they need the private key).

## Develop

```sh
pnpm install
pnpm --filter eznote tauri dev    # native app (first run cold-compiles Rust)
# or, frontend only (fs/hotkey are no-ops without the Tauri runtime):
pnpm --filter eznote dev          # http://localhost:1420
```

`tauri dev` and `tauri build` build the workspace packages eznote imports
first (`pnpm turbo run build --filter "eznote^..."`, the
`beforeDevCommand` and `beforeBuildCommand`; turbo skips what is
unchanged), so a release from a fresh clone is one command after
`pnpm install`:

```sh
src/scripts/release-tauri.sh eznote   # target/release/eznote; the bundles in dist/release/eznote/
```

That is `pnpm tauri build` here (arguments after `eznote` go to it),
then the bundles it made copied to `dist/release/eznote/`. Ship those
copies, not `target/release/bundle/`: eznote and the icanhaz tray share
that directory (one cargo workspace), and either app's AppImage step
clears `bundle/appimage/`, the other's AppImage with it.

The frontend-only `pnpm --filter eznote dev` does not: it serves what the
packages last built. Rebuild them first when they changed:

```sh
pnpm turbo run build --filter "eznote^..."
```

## Scratch-pad shortcut

While eznote is running (it stays resident — closing the window hides it rather
than quitting), press **⌥⌘N** (`Option`+`Cmd`+`N`) anywhere to summon the window
and open a fresh untitled note. Change the binding in `src/App.tsx`
(`SCRATCH_SHORTCUT`).

### Launching eznote from cold with a system key

A Tauri global shortcut only fires while the app's process is running. To bind a
system-wide key that *launches* eznote when it isn't running, use macOS
**Shortcuts** (or Automator):

1. Open **Shortcuts.app** → **+** for a new shortcut.
2. Add the **Run Shell Script** action with:
   ```sh
   open -a eznote
   ```
   (or `open -a /Applications/eznote.app`).
3. **Shortcut Details → Add Keyboard Shortcut**, and assign your key (e.g.
   `⌃⌥⌘N`).

Now that key launches eznote if it's closed; once it's open, **⌥⌘N** spins up new
scratch notes. (Because the app is resident, after the first launch the in-app
hotkey alone is usually enough.)

## Recommended IDE Setup

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)
