#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Mission 11, item D: the two questions eznote asks before words its host
# did not take are lost, driven once in the real app and shot. A real
# `icanhazd` (the echo model, a scratch home) serves the notes and is
# stopped under the windows; then a tab is closed, and a window.
#
#   D-eznote-close.sh --eznote <binary> --icanhazd <binary> --out <dir> [--display :N]
#
# `--eznote` is a build with its frontend embedded (see `D-eznote.sh`).
# `--out` has no default: name the directory the pictures go to.
#
# Why two windows: the first window is only hidden when closed (nothing
# of it is lost, nothing is asked); the question before a close is the
# later windows'. A second launch reaches the running app over D-Bus, so
# the whole scene runs in a session bus of its own (`dbus-run-session`).
#
# It also says, on its last line, what each window's host was held to on
# the Rust side (`--verbose`), and that the closed window is gone.
set -euo pipefail

eznote='' icanhazd='' out=''
display=${DISPLAY:-}
inner=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --eznote) eznote=$2; shift 2 ;;
    --icanhazd) icanhazd=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --display) display=$2; shift 2 ;;
    --in-session) inner=1; shift ;;
    *) echo "D-eznote-close.sh: unknown argument $1" >&2; exit 64 ;;
  esac
done
if [ -z "$eznote" ] || [ -z "$icanhazd" ] || [ -z "$out" ] || [ -z "$display" ]; then
  echo "usage: D-eznote-close.sh --eznote <binary> --icanhazd <binary> --out <dir> [--display :N]" >&2
  exit 64
fi
if [ -z "$inner" ]; then
  exec dbus-run-session -- "$0" --eznote "$eznote" --icanhazd "$icanhazd" --out "$out" --display "$display" --in-session
fi
mkdir -p "$out"
export DISPLAY=$display

# ==============================================================================
# A scratch home: the notes, eznote's own data, the daemon's
# ==============================================================================

scratch=$(mktemp -d /tmp/d-close.XXXXXX)
home=$scratch/home
notes=$home/Documents/eznote
daemon_home=$scratch/daemon
mkdir -p "$notes" "$home/.config" "$daemon_home"
# (Read by the desktop's own tools, which expand `$HOME` themselves.)
# shellcheck disable=SC2016
echo 'XDG_DOCUMENTS_DIR="$HOME/Documents"' > "$home/.config/user-dirs.dirs"
cat > "$notes/trip.md" <<'NOTE'
# Trip notes

The ferry leaves at nine and the harbour office opens an hour before.

- Passports
- The blue folder with the tickets
NOTE

pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2> /dev/null || true; done
  rm -rf "$scratch"
}
trap cleanup EXIT

mesa=${__EGL_VENDOR_LIBRARY_FILENAMES:-}
if [ -z "$mesa" ]; then
  mesa=$(find /run/opengl-driver/share/glvnd/egl_vendor.d /usr/share/glvnd/egl_vendor.d /nix/store -maxdepth 6 -name 50_mesa.json 2> /dev/null | head -n1 || true)
fi

# launch <log> [arguments]: eznote in the scratch home. The first is the
# app; a later one hands its arguments to it and exits.
launch() {
  local log=$1
  shift
  env -u ICANHAZ_ANTHROPIC_API_KEY HOME="$home" XDG_DATA_HOME="$home/.local/share" XDG_CONFIG_HOME="$home/.config" \
    XDG_CACHE_HOME="$home/.cache" ICANHAZ_DATA_DIR="$daemon_home" \
    WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 \
    ${mesa:+__EGL_VENDOR_LIBRARY_FILENAMES="$mesa"} \
    "$eznote" --verbose "$@" > "$log" 2>&1 &
  pids+=("$!")
}
# until_said <words>: wait for the app's `--verbose` line.
until_said() {
  for _ in $(seq 200); do
    grep -q "$1" "$scratch/eznote.log" && return 0
    sleep 0.2
  done
  echo "D-eznote-close.sh: eznote never said: $1" >&2
  cat "$scratch/eznote.log" >&2
  exit 1
}

shot() { import -window root -crop 900x680+0+0 +repage "$out/D-eznote-$1.png"; }
click() { xdotool mousemove "$1" "$2" click 1; sleep "${3:-1.2}"; }
windows() { xdotool search --onlyvisible --class eznote 2> /dev/null | wc -l; }

# ==============================================================================
# Two windows on the daemon, and the daemon gone under them
# ==============================================================================

env -u ICANHAZ_ANTHROPIC_API_KEY ICANHAZ_DATA_DIR="$daemon_home" ICANHAZ_ROOT="$home/Documents" ICANHAZ_CONSENT=auto \
  ICANHAZ_ECHO=1 ICANHAZ_WS_BIND=127.0.0.1:0 ICANHAZ_WT_BIND=none ICANHAZ_IROH=0 ICANHAZ_DB_KEY=shots \
  "$icanhazd" > "$scratch/daemon.log" 2>&1 &
daemon_pid=$!
pids+=("$daemon_pid")
for _ in $(seq 100); do
  grep -q ICANHAZ_READY "$scratch/daemon.log" && break
  sleep 0.2
done

launch "$scratch/eznote.log"
until_said "the window main is on the host icanhaz"
sleep 2
launch "$scratch/second.log" --new-window
until_said "the window main-1 is on the host icanhaz"
sleep 3
before=$(windows)

# The second window is the one drawn last, over the first, with no window
# manager to raise or focus it: the keyboard is given to it by hand.
second=$(xdotool search --onlyvisible --class eznote | tail -n1)
xdotool windowfocus "$second"
sleep 0.5

kill "$daemon_pid" 2> /dev/null || true
wait "$daemon_pid" 2> /dev/null || true
sleep 1
# A save is what finds out: type into the note.
click 600 420 0.6
xdotool type --delay 30 " and a map"
sleep 4

# ---- Closing the tab asks first.
xdotool key ctrl+w
sleep 1.5
shot close-tab-asks-light
xdotool key Escape
sleep 0.8

# ---- Closing the window asks first (its own close control), and
# "Close without them" then closes it: the first window is under it.
click 875 17 0.8
# (The pointer is taken off the control: its tooltip would stand there.)
xdotool mousemove 300 640
sleep 0.8
shot close-window-asks-light
click 470 409 2.5
shot close-window-closed-light
after=$(windows)

echo "D-eznote-close.sh: windows before the close: $before, after: $after"
grep -E "is on the host|cannot|refus" "$scratch/eznote.log" || true
