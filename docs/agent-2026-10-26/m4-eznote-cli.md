# eznote's command line: what to add next (a proposal)

Mission 4, stream `eznote`, item 3. What exists is one command,
`eznote [OPTIONS] [PATH]` (open a note or a folder; `src/apps/eznote/README.md`,
"The command line"). The maintainer: "Other than any automatically generated
commands, don't create any other commands. Instead, design and propose a
limited (but very useful) set of potential commands to add."

Nothing below is built. Automatically generated commands are not counted:
`eznote completions <bash|zsh|fish>` (clap_complete) and `--help`/`--version`.

## The test each one passed

A command belongs in the CLI, and not only in the editor's palette, when its
input or its output is another program's: a pipe, a script, a cron job, a
CI check, a git hook, a launcher (Raycast, Alfred, a window manager key). A
command that needs a person looking at a note stays in the palette. Six
pass.

They all act on a vault the way the app does: through `@joinezco/vault`
(its link index, its search, its version log, its rename), so a note written
from the shell is a version like any other, an open window sees it as a
change from outside, and a rename keeps every link meaning what it meant.
How the binary reaches that code is the one design question they share (at
the end).

## 1. `eznote new` — a note from a title, printed or opened

```sh
eznote new "Standup 2026-11-04"                  # opens notes/Standup 2026-11-04.md
eznote new --print --template daily "$(date +%F)" # prints the path, opens nothing
vim "$(eznote new --print 'Draft')"
```

- **Use case**: quick capture from a launcher key or a terminal, and daily
  notes from cron, with the note's `id:` given and an optional template
  (`.settings/templates/<name>.md`) applied.
- **Why the CLI**: `eznote PATH` creates a note only from a path the user
  already spelled. `new` names it from a title (the slug rules the app uses),
  in the folder the vault's settings say, and `--print` gives scripts the path
  without a window.

## 2. `eznote append` — add to a note from a pipe

```sh
git log --oneline -5 | eznote append inbox
eznote append journal/2026-11-04 "- shipped the CLI"
eznote append --heading "Links" reading "https://ogp.me"
```

- **Use case**: an inbox or a journal fed from the shell, from cron, from a
  git hook; a line under a given heading (created if missing).
- **Why the CLI**: stdin. The palette cannot take a pipe, and an `echo >> note.md`
  bypasses the version log (an open window then sees a conflict, not an
  edit) and the note's id.

## 3. `eznote search` — the vault's search, for other programs

```sh
eznote search "release signing"                       # path:line: text
eznote search --json "tauri updater" | jq -r '.[].path'
eznote search --names plan | fzf | xargs eznote       # pick, then open
```

- **Use case**: the same full-text and name search as ⌘P, in fzf, in an
  editor's grep pane, in scripts.
- **Why the CLI**: the output is for another program. `grep -r` finds text
  but not what the vault means by a note (front matter, code fences skipped,
  names resolved like wikilinks), and it lists dot-directories.

## 4. `eznote links` — backlinks and broken links, with an exit status

```sh
eznote links --backlinks notes/plan.md
eznote links --unresolved              # every dangling link; exit 1 if any
eznote links --unresolved --json docs/ # for a CI annotation step
```

- **Use case**: a docs vault in a repository checked in CI (a PR that breaks
  a `[[wikilink]]` fails); a pre-commit hook; finding what links to a note
  before deleting it.
- **Why the CLI**: an exit status. The app shows a note's backlinks under it
  and dangling links as such, one note at a time; nothing in it can fail a
  build.

## 5. `eznote mv` — rename a note and every link to it

```sh
eznote mv notes/plan.md notes/2026/plan.md
eznote mv --dry-run "Old name.md" "New name.md"   # the links it would rewrite
git mv a.md b.md   # breaks [[a]]; eznote mv a.md b.md does not
```

- **Use case**: reorganising a vault from the terminal or a script, in a
  repository where `git mv` is the habit; a dry run that lists the rewrites.
- **Why the CLI**: batch and scriptable (a loop over files, a `find`), and
  the shell is where moves of many files happen. The app's rename does one
  note at a time, by hand.

## 6. `eznote export` — the whole vault as one archive

```sh
eznote export ~/notes -o ~/backups/notes-$(date +%F).zip
eznote export --vault ~/notes --since 2026-10-01 -o october.zip
```

- **Use case**: scheduled backups; handing a vault to someone; the same
  archive the app's "export the whole vault" makes (`vault-archive.ts`), so
  it imports back into any eznote or the web demo.
- **Why the CLI**: cron. A backup that needs a window open and a click is
  not a backup.

## Not proposed, and why

- `eznote share` (print a live share link): it needs the running app's iroh
  node and someone to accept; it is the palette's.
- `eznote serve`/`eznote sync`: a daemon is a different product.
- `eznote config`/`eznote settings`: settings are notes (`.settings/`), edited
  in the app or any editor; a second interface to them would drift.
- `eznote check` (front matter, ids, round trip): until there is a spec of
  what a valid vault is, `links --unresolved` is the check worth having.
- `eznote --config-file`: decided against in item 3 (the settings live in the
  vault, so a file on the command line would be a second source of truth for
  one launch).

## How the binary would run the vault's code

Every command above but `new` and `append` needs the vault's indexes, and
those are TypeScript (`@joinezco/vault`), run by the page. Three ways, in the
order I would try them:

1. **The running app answers.** The single-instance hand-over already carries
   a second launch's arguments to the running eznote; it would need a reply
   (a socket or a D-Bus method returning the output, where today it is
   one-way). The page computes the answer with the vault it has open. Cheap
   and exact; needs the app running (or started hidden, then quit).
2. **A hidden window.** With no app running, the binary opens a webview with
   no window, runs the command on the vault, prints, and exits. No new
   runtime, but a cold start (the web process) of a second or two.
3. **Node.** `@joinezco/vault` runs under Node over `@joinezco/storage`'s
   node filesystem as it is; a `vault` CLI there is the least code, but it
   asks the user for Node, which the app does not ship.

Not a Rust reimplementation of the link grammar and the search: two
implementations of what a link is would disagree.
