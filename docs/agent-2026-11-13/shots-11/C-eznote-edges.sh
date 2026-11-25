#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Item C's edges in the real eznote window (mission 11, the second fix
# round): what was held only by tests with stand-ins, run once in the app.
#
#   C-eznote-edges.sh <eznote binary> --out <dir> [windows|folder|record]...
#
# `--out` has no default: name the directory. Run under the dev shell.
# Each case has a world of its own (a fresh HOME under tmp/c-eznote-edges
# in the repository, a private D-Bus session bus, Xvfb on $C_DISPLAY,
# default :14), prints what it found on disk, and shoots the window.
#
#   windows  two windows of the app on one vault, each with a shell in the
#            same note's terminal: the second must not write over what the
#            first recorded after the second read the record.
#   folder   a vault whose `.terminal` is a link to a folder outside it:
#            nothing is written through it.
#   record   a vault whose record is a link to a note: the note is not
#            written; Tauri's fs scope refuses every write at the link's
#            name, the terminal says its history could not be written.
#
# SC2016: the note's fence is backticks in single quotes, on purpose.
# SC2012: `ls` of folders of our own making, to print them.
# shellcheck disable=SC2016,SC2012

set -euo pipefail

bin=""
out=""
cases=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --out) out="$2"; shift 2 ;;
    windows | folder | record) cases+=("$1"); shift ;;
    *) bin="$1"; shift ;;
  esac
done
if [ -z "$bin" ] || [ -z "$out" ]; then
  echo "usage: C-eznote-edges.sh <eznote binary> --out <dir> [windows|folder|record]..." >&2
  exit 64
fi
[ "${#cases[@]}" -gt 0 ] || cases=(windows folder record)
bin=$(realpath "$bin")
[ -x "$bin" ] || { echo "C-eznote-edges.sh: no eznote binary at $bin" >&2; exit 64; }
mkdir -p "$out"
out=$(realpath "$out")

repo=$(cd "$(dirname "$0")/../../.." && pwd)
eznote="$repo/src/apps/eznote"
root="$repo/tmp/c-eznote-edges"
rm -rf "$root"
mkdir -p "$root"

display="${C_DISPLAY:-:14}"
Xvfb "$display" -screen 0 1280x860x24 -nolisten tcp >"$root/xvfb.log" 2>&1 &
xvfb_pid=$!
export DISPLAY="$display"
bus_pid=""
app_pid=""
second_pid=""
cleanup() {
  [ -n "$app_pid" ] && kill "$app_pid" 2>/dev/null || true
  [ -n "$second_pid" ] && kill "$second_pid" 2>/dev/null || true
  [ -n "$bus_pid" ] && kill "$bus_pid" 2>/dev/null || true
  kill "$xvfb_pid" 2>/dev/null || true
}
trap cleanup EXIT

NOTE='# Release checklist\n\nRun the checks from the repository before tagging.\n\n```terminal%s\n```\n\nThen write the notes for the release.\n'

# A fresh home with a vault, and a session bus of its own.
world() {
  export HOME="$root/$1/home"
  mkdir -p "$HOME/Documents" "$HOME/notes/.vault"
  log="$root/$1/app.log"
  cd "$HOME"
  [ -n "$bus_pid" ] && kill "$bus_pid" 2>/dev/null || true
  local bus_out
  bus_out=$(dbus-daemon --session --fork --print-address=1 --print-pid=1)
  export DBUS_SESSION_BUS_ADDRESS="${bus_out%%$'\n'*}"
  bus_pid="${bus_out##*$'\n'}"
  __EGL_VENDOR_LIBRARY_FILENAMES=$("$eznote/scripts/xvfb-run.sh" printenv __EGL_VENDOR_LIBRARY_FILENAMES || true)
  export __EGL_VENDOR_LIBRARY_FILENAMES
}
# The app's windows, in the order the X server lists them (oldest first).
windows() { xdotool search --onlyvisible --name 'notes' 2>/dev/null || true; }
# Start the app on the note; wait for its window and the note in it.
start() {
  SHELL=/bin/sh "$eznote/scripts/xvfb-run.sh" "$bin" "$HOME/notes/release.md" >>"$log" 2>&1 &
  app_pid=$!
  local _
  for _ in $(seq 120); do
    [ -n "$(windows)" ] && break
    sleep 0.5
  done
  [ -n "$(windows)" ] || { echo "no eznote window appeared; see $log" >&2; exit 1; }
  xdotool windowmove "$(windows | head -n1)" 0 0 windowsize "$(windows | head -n1)" 1280 860
  sleep 8
}
stop() {
  kill "$app_pid" 2>/dev/null || true
  local _
  for _ in $(seq 20); do
    kill -0 "$app_pid" 2>/dev/null || break
    sleep 0.5
  done
  app_pid=""
}
# Bring a window to the front and press in its terminal's rows.
press() {
  xdotool windowraise "$1" windowfocus "$1"
  sleep 1
  xdotool mousemove "${C_CLICK_X:-640}" "${C_CLICK_Y:-330}" click 1
  sleep 2
}
line() {
  xdotool type --delay 25 "$1"
  xdotool key Return
  sleep 1
}
shoot() {
  import -window root "$out/C-eznote-$1-after.png"
  echo "wrote C-eznote-$1-after.png"
}
has() { grep -q -- "$2" "$1" 2>/dev/null && echo yes || echo no; }

for case in "${cases[@]}"; do
  case "$case" in
    windows)
      echo "windows: two windows of the app on one vault"
      world windows
      # shellcheck disable=SC2059
      printf "$NOTE" '' >"$HOME/notes/release.md"
      start
      first=$(windows | head -n1)
      press "$first"
      line 'echo from-window-one'
      sleep 4
      record="$HOME/notes/$(grep -m1 -o '\.terminal/[a-z0-9]*\.log' "$HOME/notes/release.md")"
      echo "  record: ${record#"$HOME/notes/"}"
      # A second window on the same note: a page of its own.
      # Handed over to the running app, which opens it: one app, two
      # windows, a page each (the launch itself exits at once).
      SHELL=/bin/sh "$eznote/scripts/xvfb-run.sh" "$bin" --new-window "$HOME/notes/release.md" >>"$log" 2>&1 &
      second_pid=$!
      for _ in $(seq 60); do
        [ "$(windows | wc -l)" -ge 2 ] && break
        sleep 0.5
      done
      second=$(windows | grep -v "^$first\$" | tail -n1)
      [ -n "$second" ] || { echo "  no second window appeared; see $log"; kill "$second_pid" 2>/dev/null || true; stop; continue; }
      xdotool windowmove "$second" 0 0 windowsize "$second" 1280 860
      sleep 8
      # The first goes on: the record on disk is now newer than the one the second read.
      press "$first"
      line 'echo later-in-window-one'
      sleep 4
      # The second starts a session under its (older) copy and prints.
      press "$second"
      line 'echo typed-in-window-two'
      sleep 5
      shoot two-windows
      echo "  the record holds window one's later output: $(has "$record" 'later-in-window-one')"
      echo "  the record holds window two's output:       $(has "$record" 'typed-in-window-two')"
      echo "  records in the folder: $(ls "$HOME/notes/.terminal" | tr '\n' ' ')"
      kill "$second_pid" 2>/dev/null || true
      stop
      ;;
    folder)
      echo "folder: .terminal is a link to a folder outside the vault"
      world folder
      mkdir -p "$HOME/outside"
      ln -s ../outside "$HOME/notes/.terminal"
      # shellcheck disable=SC2059
      printf "$NOTE" '' >"$HOME/notes/release.md"
      start
      # (Shot before any press: the status line is put away by one.)
      shoot linked-folder
      press "$(windows | head -n1)"
      line 'echo printed-in-a-vault-with-a-linked-folder'
      sleep 6
      echo "  files written through the link: $(ls -A "$HOME/outside" | tr '\n' ' ')(none, if empty)"
      echo "  .terminal is still: $(stat -c '%F' "$HOME/notes/.terminal")"
      stop
      ;;
    record)
      echo "record: the record is a link to a note of the vault"
      world record
      mkdir -p "$HOME/notes/.terminal"
      printf '# Plan\n\nNot a terminal record.\n' >"$HOME/notes/plan.md"
      ln -s ../plan.md "$HOME/notes/.terminal/k3x9qa7b.log"
      # shellcheck disable=SC2059
      printf "$NOTE" ' .terminal/k3x9qa7b.log' >"$HOME/notes/release.md"
      start
      shoot linked-record
      press "$(windows | head -n1)"
      line 'echo printed-over-a-linked-record'
      sleep 6
      echo "  plan.md is as it was: $([ "$(cat "$HOME/notes/plan.md")" = "$(printf '# Plan\n\nNot a terminal record.\n')" ] && echo yes || echo NO)"
      echo "  the record is: $(stat -c '%F' "$HOME/notes/.terminal/k3x9qa7b.log" 2>/dev/null || echo missing)"
      echo "  the folder holds: $(ls -A "$HOME/notes/.terminal" | tr '\n' ' ')"
      echo "  fence: $(grep -m1 '^```terminal' "$HOME/notes/release.md" || true)"
      stop
      ;;
  esac
done
