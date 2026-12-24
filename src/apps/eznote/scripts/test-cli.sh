#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The command line's cases (src-tauri/src/cli.rs), against a built eznote on
# an X display, each proven by its exit status, what it printed, and the
# windows on the screen (their titles name the vault).
#
#   scripts/test-cli.sh [<eznote binary>]
#
# Default binary: $CARGO_TARGET_DIR/release/eznote, else the workspace's
# target/release/eznote. Runs on DISPLAY (default :1), in a fresh HOME under
# tmp/cli-test (so ~/Documents/eznote is its own), with a private D-Bus
# session bus for the single-instance hand-over. Under the monorepo's dev
# shell here: `dev scripts/test-cli.sh`. Prints each case and what it saw;
# exits 1 if any case failed.
# Each check reads `condition && pass … || fail …`: pass always succeeds,
# so that is an if-then-else.
# shellcheck disable=SC2015

set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
bin="${1:-${CARGO_TARGET_DIR:-$here/../../../target}/release/eznote}"
bin=$(realpath "$bin")
[ -x "$bin" ] || { echo "test-cli.sh: no eznote binary at $bin" >&2; exit 64; }

# ==============================================================================
# A world of its own: a home with a vault, a loose folder, and a file in it
# ==============================================================================

root="$here/tmp/cli-test"
rm -rf "$root"
export HOME="$root/home"
mkdir -p "$HOME/Documents" "$HOME/notes/.vault" "$HOME/loose" "$HOME/other"
printf '# Plan\n\nShip it.\n' >"$HOME/notes/plan.md"
printf '# Stray\n' >"$HOME/stray.md"
printf '# Still\n\nRead, not written.\n' >"$HOME/notes/still.md"
mkdir -p "$HOME/outside"
printf '# Elsewhere\n' >"$HOME/outside/x.md"
ln -s ../outside/x.md "$HOME/notes/ext.md"
log="$root/app.log"
cd "$HOME"

# The hand-over to a running eznote goes over the session bus (Linux).
bus_out=$(dbus-daemon --session --fork --print-address=1 --print-pid=1)
export DBUS_SESSION_BUS_ADDRESS="${bus_out%%$'\n'*}"
bus_pid="${bus_out##*$'\n'}"
app_pid=""
cleanup() {
  [ -n "$app_pid" ] && kill "$app_pid" 2>/dev/null || true
  kill "$bus_pid" 2>/dev/null || true
}
trap cleanup EXIT

export DISPLAY="${DISPLAY:-:1}"
# Found once: xvfb-run.sh looks for Mesa's EGL vendor file when unset.
__EGL_VENDOR_LIBRARY_FILENAMES=$("$here/scripts/xvfb-run.sh" printenv __EGL_VENDOR_LIBRARY_FILENAMES || true)
export __EGL_VENDOR_LIBRARY_FILENAMES
run() { "$here/scripts/xvfb-run.sh" "$bin" "$@"; }

failures=0
pass() { echo "  ok: $*"; }
fail() { echo "  FAILED: $*"; failures=$((failures + 1)); }

# Windows whose title matches (a regex, as xdotool takes it), counted. The
# toolkit's helper windows carry the title too and are a few pixels wide.
windows() {
  local id width count=0
  for id in $(xdotool search --name "$1" 2>/dev/null); do
    width=$(xdotool getwindowgeometry --shell "$id" 2>/dev/null | sed -n 's/^WIDTH=//p')
    [ "${width:-0}" -gt 100 ] && count=$((count + 1))
  done
  echo "$count"
}
# Wait (up to 60 s) for at least $2 windows matching $1.
await_windows() {
  local _
  for _ in $(seq 120); do
    [ "$(windows "$1")" -ge "$2" ] && return 0
    sleep 0.5
  done
  return 1
}
# Wait (up to 30 s) for the page to have loaded note $1 (vault-relative to
# $HOME): the vault keeps a version of every note it opens and saves (the
# id it gives a note on first open is a save), under .vault/versions/.
await_loaded() {
  local vault="$HOME/${1%%/*}" note="${1#*/}" _
  for _ in $(seq 60); do
    [ -e "$vault/.vault/versions/$note/HEAD" ] && return 0
    sleep 0.5
  done
  return 1
}
# Wait (up to 20 s) for the running app's log to say $1.
await_log() {
  local _
  for _ in $(seq 40); do
    grep -qF -- "$1" "$log" && return 0
    sleep 0.5
  done
  return 1
}

# A launch that hands over (or is refused): run it, keep its status and
# what it printed.
second() {
  status=0
  out=$(run "$@" 2>&1) || status=$?
  echo "  \$ eznote $* -> exit $status${out:+: $out}"
}

# ==============================================================================
# The cases
# ==============================================================================

echo "1. --version and --help print and exit 0"
second --version
[ "$status" -eq 0 ] && [[ "$out" == eznote\ * ]] && pass "version" || fail "version"
second --help
[ "$status" -eq 0 ] && [[ "$out" == *"--read-only"* ]] && pass "help lists the options" || fail "help"

echo "2. a note inside a vault, first launch: that vault, that note"
run --verbose notes/plan.md 2>"$log" &
app_pid=$!
if await_windows '^notes$' 1; then pass "window 'notes'"; else fail "no window for notes"; fi
sed 's/^/  log: /' "$log"
grep -qF "opening vault $HOME/notes, note plan.md" "$log" && pass "log: opening plan.md" || fail "log"
await_loaded notes/plan.md && pass "the page loaded plan.md (its version is kept)" || fail "plan.md not loaded"

echo "3. no PATH, while running: the default vault, in a new window"
second
[ "$status" -eq 0 ] && pass "handed over" || fail "status $status"
await_windows '^eznote$' 1 && pass "window 'eznote' (the default vault, named once)" || fail "no default vault window"
[ -d "$HOME/Documents/eznote" ] && pass "Documents/eznote made" || fail "default vault not made"

echo "4. a missing note inside a vault: created (.md added), in the vault's window"
second notes/ideas
await_log "note ideas.md in the window main" && pass "opened in the existing window" || fail "not in the existing window"
[ -f "$HOME/notes/ideas.md" ] && pass "notes/ideas.md created" || fail "not created"
await_loaded notes/ideas.md && pass "the page opened it (a new tab)" || fail "ideas.md not loaded"
[ "$(windows '^notes$')" -eq 1 ] && pass "still one notes window" || fail "a second notes window"

echo "4b. a note already open, sent again (spelled two ways): its tab, not another"
await_log "the window main shows ideas.md in a new tab" && pass "ideas.md came in a new tab" || fail "no new tab for ideas.md"
second notes/ideas.md
await_log "the window main shows ideas.md in its tab" && pass "sent again: its tab" || fail "a second tab"
second ./notes/../notes/plan.md
await_log "the window main shows plan.md in its tab" && pass "plan.md, the first note, spelled otherwise: its tab" || fail "plan.md got another tab"
[ "$(grep -c "shows ideas.md in a new tab" "$log")" -eq 1 ] && pass "one new tab in all" || fail "more than one new tab"

echo "4c. a note that is a link to a file outside the vault: the vault's note, no vault made there"
second notes/ext.md
await_log "shows ext.md in a new tab" && pass "opened in the notes window" || fail "not in the notes window"
[ ! -e "$HOME/outside/.vault" ] && pass "outside/ not made a vault" || fail "outside/ marked"
[ "$(windows '^outside$')" -eq 0 ] && pass "no window for outside/" || fail "a window for outside/"

echo "5. --no-create on a missing note: refused, nothing made"
second --no-create notes/nope.md
[ "$status" -eq 1 ] && [[ "$out" == *"does not exist"* ]] && pass "refused" || fail "not refused"
[ ! -e "$HOME/notes/nope.md" ] && pass "nothing created" || fail "created"

echo "6. a folder outside any vault: made a vault, its own window"
second loose
await_windows '^loose$' 1 && pass "window 'loose'" || fail "no loose window"
[ -d "$HOME/loose/.vault" ] && pass "loose/.vault made" || fail "not marked"
await_log "the window main-2 has loaded" && pass "its page loaded" || fail "page not loaded"

echo "7. a file outside any vault, in the home folder: refused (home is never made a vault)"
second stray.md
[ "$status" -eq 1 ] && [[ "$out" == *"--vault"* ]] && pass "refused, pointing at --vault" || fail "not refused"
[ ! -e "$HOME/.vault" ] && pass "home untouched" || fail "home marked"

echo "8. missing outside any vault: refused; with --create, a new vault"
second elsewhere/idea.md
[ "$status" -eq 1 ] && pass "refused" || fail "not refused"
second --create elsewhere/idea.md
await_windows '^elsewhere$' 1 && pass "window 'elsewhere'" || fail "no elsewhere window"
[ -f "$HOME/elsewhere/idea.md" ] && [ -d "$HOME/elsewhere/.vault" ] && pass "note and vault made" || fail "not made"
await_loaded elsewhere/idea.md && pass "the page loaded idea.md" || fail "idea.md not loaded"

echo "9. --new-window: a second window on a vault already shown"
second --new-window notes/plan.md
await_windows '^notes$' 2 && pass "two 'notes' windows" || fail "no second window"

echo "10. --read-only: a window of its own, and nothing written"
before=$(stat -c %Y "$HOME/notes/still.md")
second --read-only notes/still.md
await_windows '^notes \(read-only\)$' 1 && pass "window 'notes (read-only)'" || fail "no read-only window"
await_log "the window main-5 has loaded" && pass "its page loaded" || fail "page not loaded"
# Nothing to wait on for an absence: a writable window gives a note its id
# within a second of loading it (case 2); five are given here.
sleep 5
second --read-only notes/missing.md
[ "$status" -eq 1 ] && [ ! -e "$HOME/notes/missing.md" ] && pass "a missing note is refused" || fail "missing note"
[ "$(stat -c %Y "$HOME/notes/still.md")" = "$before" ] && [ ! -e "$HOME/notes/.vault/versions/still.md" ] &&
  pass "still.md untouched, no version kept" || fail "still.md written"

echo "10b. a file named as a folder: refused"
second notes/plan.md/
[ "$status" -eq 1 ] && [[ "$out" == *"not a folder"* ]] && pass "refused" || fail "accepted"

echo "11. --vault with a PATH outside it: refused"
second --vault other notes/plan.md
[ "$status" -eq 1 ] && [[ "$out" == *"not inside"* ]] && pass "refused" || fail "not refused"

# Six windows now: main and main-4 on notes/, main-5 on notes/ read-only,
# main-1 the default vault, main-2 loose/, main-3 elsewhere/. A note sent
# to one must open in that one only: each window's page says what it
# showed (`note_shown`), so a line from any other window is a failure.
shown() { grep -c "shows $1 in" "$log" || true; }

echo "13. a missing note inside a vault, with other windows open: only the vault's window opens it"
second notes/new-idea
await_loaded notes/new-idea.md && pass "new-idea.md created and loaded" || fail "new-idea.md not loaded"
await_log "the window main shows new-idea.md in a new tab" && pass "the notes window opened it" || fail "not in the notes window"
[ "$(shown new-idea.md)" -eq 1 ] && pass "no other window opened it" || fail "$(shown new-idea.md) windows opened it"

echo "14. --no-create --create on a new note, two windows on its vault: one id, no conflict copy"
second --no-create --create notes/zz.md
await_loaded notes/zz.md && pass "zz.md created and loaded" || fail "zz.md not loaded"
await_log "shows zz.md in a new tab" && pass "one window opened it" || fail "none opened it"
[ "$(shown zz.md)" -eq 1 ] && pass "only one" || fail "$(shown zz.md) windows opened it"
# The other notes window would give it an id within a second (case 2).
sleep 3
conflicts=$(find "$HOME/notes" -maxdepth 1 -name '*conflict*' | wc -l)
[ "$conflicts" -eq 0 ] && pass "no conflict copy" || fail "$conflicts conflict copies"
[ "$(grep -c '^id:' "$HOME/notes/zz.md")" -eq 1 ] && pass "one id in zz.md" || fail "ids: $(grep -c '^id:' "$HOME/notes/zz.md")"

echo "15. two hand-overs at once, to two vaults: each note in its own window"
second notes/race.md &
one=$!
second loose/race2.md &
two=$!
wait "$one" "$two" # not a bare `wait`: the app is a child too
await_log "the window main shows race.md in a new tab" && pass "race.md in the notes window" || fail "race.md"
await_log "the window main-2 shows race2.md in a new tab" && pass "race2.md in the loose window" || fail "race2.md"
[ "$(shown race.md)" -eq 1 ] && [ "$(shown race2.md)" -eq 1 ] && pass "each once" || fail "race.md $(shown race.md), race2.md $(shown race2.md)"

echo "12. a bad option: clap's usage error, exit 2"
second --frobnicate
[ "$status" -eq 2 ] && pass "usage error" || fail "status $status"

echo
echo "The running app's log:"
sed 's/^/  /' "$log"
echo "Windows:"
xdotool search --name '^eznote' 2>/dev/null | while read -r id; do echo "  $(xdotool getwindowname "$id")"; done
import -window root "$root/screen.png" 2>/dev/null || true

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "all cases passed"
