#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Mission 11, item D: eznote on one host, as pictures. The real eznote on
# an X display (an Xvfb here), driven with the pointer and the keyboard
# (xdotool), captured with ImageMagick's `import`; a real `icanhazd` in a
# scratch directory with the echo model, never the real one.
#
#   D-eznote.sh --eznote <binary> --icanhazd <binary> --suffix before|after --out <dir> [--display :N]
#
# `--eznote` is a build with its frontend embedded (a release build, or
#   pnpm --dir src/apps/eznote build && cargo build -p eznote --features tauri/custom-protocol).
# With `--suffix before` (a build from before the item) only the scenes
# that existed then are taken: the menu and the selection menu.
# `--out` has no default: name the directory the pictures go to.
#
# The consent here is the headless daemon's (`auto`, `deny`): the tray's
# own prompts are `D-tray.sh`'s.
set -euo pipefail

eznote='' icanhazd='' suffix='' out=''
display=${DISPLAY:-}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --eznote) eznote=$2; shift 2 ;;
    --icanhazd) icanhazd=$2; shift 2 ;;
    --suffix) suffix=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --display) display=$2; shift 2 ;;
    *) echo "D-eznote.sh: unknown argument $1" >&2; exit 64 ;;
  esac
done
if [ -z "$eznote" ] || [ -z "$icanhazd" ] || [ -z "$out" ] || [ -z "$display" ] || { [ "$suffix" != before ] && [ "$suffix" != after ]; }; then
  echo "usage: D-eznote.sh --eznote <binary> --icanhazd <binary> --suffix before|after --out <dir> [--display :N]" >&2
  exit 64
fi
mkdir -p "$out"
export DISPLAY=$display

# ==============================================================================
# A scratch home: the notes, eznote's own data, the daemon's
# ==============================================================================

# (Under /tmp by a short name: its paths are in the pictures.)
scratch=$(mktemp -d /tmp/d-shots.XXXXXX)
home=$scratch/home
notes=$home/Documents/eznote
daemon_home=$scratch/daemon
mkdir -p "$notes" "$home/.config" "$daemon_home" "$scratch/elsewhere"
# (Read by the desktop's own tools, which expand `$HOME` themselves.)
# shellcheck disable=SC2016
echo 'XDG_DOCUMENTS_DIR="$HOME/Documents"' > "$home/.config/user-dirs.dirs"
cat > "$notes/trip.md" <<'NOTE'
# Trip notes

The ferry leaves at nine and the harbour office opens an hour before. We should book the cabin early because the summer boats fill up quick.

- Passports
- The blue folder with the tickets

```terminal
```
NOTE

pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2> /dev/null || true; done
  rm -rf "$scratch"
}
trap cleanup EXIT

# WebKitGTK with no GPU needs Mesa's software renderer named (NixOS
# without hardware.graphics has it in the store only).
mesa=${__EGL_VENDOR_LIBRARY_FILENAMES:-}
if [ -z "$mesa" ]; then
  mesa=$(find /run/opengl-driver/share/glvnd/egl_vendor.d /usr/share/glvnd/egl_vendor.d /nix/store -maxdepth 6 -name 50_mesa.json 2> /dev/null | head -n1 || true)
fi

daemon_pid=
# start_daemon <root> <consent>: a headless daemon whose socket eznote finds.
start_daemon() {
  env -u ICANHAZ_ANTHROPIC_API_KEY ICANHAZ_DATA_DIR="$daemon_home" ICANHAZ_ROOT="$1" ICANHAZ_CONSENT="$2" \
    ICANHAZ_ECHO=1 ICANHAZ_WS_BIND=127.0.0.1:0 ICANHAZ_WT_BIND=none ICANHAZ_IROH=0 ICANHAZ_DB_KEY=shots \
    "$icanhazd" > "$scratch/daemon.log" 2>&1 &
  daemon_pid=$!
  pids+=("$daemon_pid")
  for _ in $(seq 100); do
    grep -q ICANHAZ_READY "$scratch/daemon.log" && return
    sleep 0.2
  done
  echo "D-eznote.sh: icanhazd did not start: $(cat "$scratch/daemon.log")" >&2
  exit 1
}
stop_daemon() {
  [ -n "$daemon_pid" ] || return 0
  kill "$daemon_pid" 2> /dev/null || true
  wait "$daemon_pid" 2> /dev/null || true
  daemon_pid=
}

eznote_pid=
start_eznote() {
  env -u ICANHAZ_ANTHROPIC_API_KEY HOME="$home" XDG_DATA_HOME="$home/.local/share" XDG_CONFIG_HOME="$home/.config" \
    XDG_CACHE_HOME="$home/.cache" ICANHAZ_DATA_DIR="$daemon_home" \
    WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 \
    ${mesa:+__EGL_VENDOR_LIBRARY_FILENAMES="$mesa"} \
    "$eznote" --verbose > "$scratch/eznote.log" 2>&1 &
  eznote_pid=$!
  pids+=("$eznote_pid")
  for _ in $(seq 150); do
    grep -q "has loaded" "$scratch/eznote.log" && break
    sleep 0.2
  done
  # The page says which host it chose once its vault is open (`--verbose`;
  # a build from before the item says nothing: it is waited out). Then it
  # draws, which no event tells a script outside it.
  if [ "$suffix" = after ]; then
    for _ in $(seq 150); do
      grep -q "is on the host" "$scratch/eznote.log" && break
      sleep 0.2
    done
    sleep 2.5
  else
    sleep 6
  fi
}
stop_eznote() {
  [ -n "$eznote_pid" ] || return 0
  kill "$eznote_pid" 2> /dev/null || true
  wait "$eznote_pid" 2> /dev/null || true
  eznote_pid=
  sleep 1
}

# The window stands at the display's corner, 900 by 680 (no window
# manager moves it): every place below is in its coordinates.
shot() { import -window root -crop 900x680+0+0 +repage "$out/D-eznote-$1-$suffix.png"; }
click() { xdotool mousemove "$1" "$2" click 1; sleep "${3:-1.2}"; }
# (The pointer is taken off the button after: its tooltip would stand
# over the menu.)
menu() { click 767 20 0.8; xdotool mousemove 300 640; sleep 0.8; }
escape() { xdotool key Escape; sleep 0.6; }
# The theme's segments in the open menu: sun, moon, auto.
theme() {
  menu
  case "$1" in light) click 686 64 0.8 ;; dark) click 717 64 0.8 ;; esac
  escape
}
select_paragraph() { xdotool mousemove 500 250 click --repeat 3 --delay 80 1; sleep 1.2; }

# ==============================================================================
# The scenes
# ==============================================================================

# ---- No daemon: this computer directly, as eznote always was.
start_eznote
theme light
menu; shot menu-light-no-daemon; escape
select_paragraph; click 549 313; shot selection-light-no-daemon; escape
if [ "$suffix" = before ]; then
  theme dark
  menu; shot menu-dark-no-daemon; escape
  stop_eznote
  exit 0
fi
theme dark
menu; shot menu-dark-no-daemon; escape
theme light
stop_eznote

# ---- A daemon rooted elsewhere (as a tray started with no root is):
# passed over, and the host's line says why.
start_daemon "$scratch/elsewhere" auto
start_eznote
shot passed-over-light-window
menu; shot menu-light-passed-over; escape
# Settings, Advanced: the host's row.
xdotool key ctrl+comma; sleep 2
# "Advanced", the last row of the settings' list.
click 80 259 1.5
shot settings-light-passed-over
stop_eznote
stop_daemon
rm -rf "$daemon_home" "$home/.local/share" && mkdir -p "$daemon_home"

# ---- A daemon that says no: no host, said, with the two ways on.
start_daemon "$home/Documents" deny
start_eznote
shot refused-light
stop_eznote
start_eznote
shot refused-light-next-start
stop_eznote
stop_daemon
rm -rf "$daemon_home" "$home/.local/share" "$home/.cache" && mkdir -p "$daemon_home"

# ---- A daemon that serves the notes and says yes: everything on it.
start_daemon "$home/Documents" auto
start_eznote
shot on-icanhaz-light-window
menu; shot menu-light-on-icanhaz; escape
select_paragraph; click 549 313; shot selection-light-on-icanhaz
# "Summarize": the echo model answers with what it was asked.
click 660 587 3
shot prose-light-on-icanhaz
click 338 468
xdotool key ctrl+comma; sleep 2
click 80 259 1.5
shot settings-light-on-icanhaz
theme dark
menu; shot menu-dark-on-icanhaz; escape
shot settings-dark-on-icanhaz
theme light

# ---- A terminal's history on this host: what the daemon's shell printed
# is kept in a file of the notes (`.terminal/<id>.log`, through the
# daemon's files) and shown again when the note is opened again.
xdotool key ctrl+w; sleep 1
click 500 520 0.8
xdotool type --delay 30 "echo kept through icanhaz"
xdotool key Return
sleep 4
shot terminal-light-on-icanhaz
stop_eznote
start_eznote
shot terminal-restored-light-on-icanhaz

# ---- The daemon dies under the window: the host's row and line say so,
# and nothing else steps in.
stop_daemon
sleep 1
# A save is what finds out: type into the note.
click 600 375 0.6
xdotool type --delay 30 " and a map"
sleep 4
shot daemon-gone-light-window
menu; shot menu-light-daemon-gone; escape
stop_eznote
