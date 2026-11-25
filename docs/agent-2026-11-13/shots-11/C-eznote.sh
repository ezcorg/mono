#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Item C by hand in the real eznote window (mission 11): run commands in a
# note's terminal, quit, start again, and shoot each step.
#
#   C-eznote.sh <eznote binary> --suffix before|after --out <dir> [--theme dark|light]
#
# `--out` has no default: name the directory. Run under the dev shell
# (`dev docs/agent-2026-11-13/shots-11/C-eznote.sh …`).
#
# A world of its own: a fresh HOME under tmp/c-eznote in the repository, a
# vault with one note holding a terminal fence, a private D-Bus session bus
# and an X server of its own (Xvfb on $C_DISPLAY, default :13), so nothing
# here touches another agent's display or a real home.
#
# Shots (`C-eznote-<theme>-<state>-<suffix>.png`):
#   session    commands typed into the block's shell
#   reopened   the app quit and started again on the same note
#   resumed    (after only) a key pressed and a command run under the rule
#
# What it does not show: the record's file. It prints the vault's
# `.terminal/` listing and the note's fence line after each step instead.
# SC2016: the note's fence is backticks in single quotes, on purpose.
# SC2012: `ls` of a folder of our own making, to print it.
# shellcheck disable=SC2016,SC2012

set -euo pipefail

bin=""
suffix="after"
out=""
theme="light"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --suffix) suffix="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --theme) theme="$2"; shift 2 ;;
    *) bin="$1"; shift ;;
  esac
done
if [ -z "$bin" ] || [ -z "$out" ]; then
  echo "usage: C-eznote.sh <eznote binary> --suffix before|after --out <dir> [--theme dark|light]" >&2
  exit 64
fi
bin=$(realpath "$bin")
[ -x "$bin" ] || { echo "C-eznote.sh: no eznote binary at $bin" >&2; exit 64; }
mkdir -p "$out"
out=$(realpath "$out")

repo=$(cd "$(dirname "$0")/../../.." && pwd)
eznote="$repo/src/apps/eznote"

# ==============================================================================
# The world: a home, a vault, a note with a terminal
# ==============================================================================

root="$repo/tmp/c-eznote"
rm -rf "$root"
export HOME="$root/home"
mkdir -p "$HOME/Documents" "$HOME/notes/.vault" "$HOME/notes/.settings" "$HOME/notes/api"
printf '# Release checklist\n\nRun the checks from the repository before tagging.\n\n```terminal\n```\n\nThen write the notes for the release.\n' >"$HOME/notes/release.md"
printf 'v0.4.1\n' >"$HOME/notes/api/VERSION"
# The theme, as the vault's settings file holds it (a vault of one's own:
# the global scope sits right under .settings/).
printf 'appearance:\n  theme: %s\n' "$theme" >"$HOME/notes/.settings/global.yaml"
# A plain shell with a short prompt: the shots are of the terminal, not of
# this machine's login shell's dressing.
printf 'PS1="\\w \\$ "\n' >"$HOME/.bashrc"
log="$root/app.log"
cd "$HOME"

display="${C_DISPLAY:-:13}"
Xvfb "$display" -screen 0 1280x860x24 -nolisten tcp >"$root/xvfb.log" 2>&1 &
xvfb_pid=$!
export DISPLAY="$display"

bus_out=$(dbus-daemon --session --fork --print-address=1 --print-pid=1)
export DBUS_SESSION_BUS_ADDRESS="${bus_out%%$'\n'*}"
bus_pid="${bus_out##*$'\n'}"
app_pid=""
cleanup() {
  [ -n "$app_pid" ] && kill "$app_pid" 2>/dev/null || true
  kill "$bus_pid" 2>/dev/null || true
  kill "$xvfb_pid" 2>/dev/null || true
}
trap cleanup EXIT

__EGL_VENDOR_LIBRARY_FILENAMES=$("$eznote/scripts/xvfb-run.sh" printenv __EGL_VENDOR_LIBRARY_FILENAMES || true)
export __EGL_VENDOR_LIBRARY_FILENAMES

window=""
# Start the app on the note and wait for its window and the note in it.
start() {
  SHELL=/bin/sh "$eznote/scripts/xvfb-run.sh" "$bin" "$HOME/notes/release.md" >>"$log" 2>&1 &
  app_pid=$!
  local _
  for _ in $(seq 120); do
    window=$(xdotool search --onlyvisible --name 'notes' 2>/dev/null | head -n1 || true)
    [ -n "$window" ] && break
    sleep 0.5
  done
  [ -n "$window" ] || { echo "no eznote window appeared; see $log" >&2; exit 1; }
  xdotool windowmove "$window" 0 0 windowsize "$window" 1280 860
  # The note read, the block drawn, the fonts in.
  sleep 8
}
# Quit: the window closed as a person closes it (the app is resident: its
# first window hides, and the page hears that it is hidden), then the
# process ended, as logging out or the tray's Quit ends it.
quit() {
  xdotool windowclose "$window"
  sleep 2
  kill "$app_pid" 2>/dev/null || true
  local _
  for _ in $(seq 20); do
    kill -0 "$app_pid" 2>/dev/null || break
    sleep 0.5
  done
  app_pid=""
}
shoot() {
  import -window root "$out/C-eznote-$theme-$1-$suffix.png"
  echo "wrote C-eznote-$theme-$1-$suffix.png"
}
say() {
  echo "  .terminal/: $(ls "$HOME/notes/.terminal" 2>/dev/null | tr '\n' ' ')"
  echo "  fence: $(grep -m1 '^```terminal' "$HOME/notes/release.md" || true)"
}
# A line typed into whatever holds the focus, then Enter.
line() {
  xdotool type --delay 25 "$1"
  xdotool key Return
  sleep 1
}

# ==============================================================================
# The steps
# ==============================================================================

echo "1. a session: commands typed into the note's terminal"
start
# A press in the terminal's rows (the block stands under the first paragraph).
xdotool mousemove "${C_CLICK_X:-640}" "${C_CLICK_Y:-330}" click 1
sleep 2
line 'cd api && cat VERSION'
line 'printf "\033[32mchecks passed\033[0m\n"'
line 'ls -la'
sleep 4
shoot session
say

echo "2. quit, start again"
quit
start
shoot reopened
say

echo "3. a key in the terminal: the new session"
xdotool mousemove "${C_CLICK_X:-640}" "${C_CLICK_Y:-330}" click 1
sleep 2
line 'pwd'
sleep 4
shoot resumed
say
quit
