#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Mission 11, item D: eznote meeting the real tray, as pictures. Both are
# the real programs on one X display (an Xvfb here): the tray at the
# right, eznote at the left, each driven with the pointer and the keyboard
# (xdotool) and captured with ImageMagick's `import`. The tray's model is
# the echo one, never the real one.
#
#   D-tray.sh --eznote <binary> --tray <binary> --out <dir> [--display :N]
#
# Both binaries are builds with their frontends embedded (release builds,
# or `cargo build -p eznote --features tauri/custom-protocol` after
# `pnpm --dir src/apps/eznote build`; the same for `icanhaz-app` in
# `src/apps/icanhaz/app`). `--out` has no default. There is no "before":
# before this item neither program knew of the other.
#
# What is pressed in the tray is its own "Approve", "Deny" and "revoke",
# found by their colour in the picture (the cards differ in height).
set -euo pipefail

eznote='' tray='' out=''
display=${DISPLAY:-}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --eznote) eznote=$2; shift 2 ;;
    --tray) tray=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --display) display=$2; shift 2 ;;
    *) echo "D-tray.sh: unknown argument $1" >&2; exit 64 ;;
  esac
done
if [ -z "$eznote" ] || [ -z "$tray" ] || [ -z "$out" ] || [ -z "$display" ]; then
  echo "usage: D-tray.sh --eznote <binary> --tray <binary> --out <dir> [--display :N]" >&2
  exit 64
fi
mkdir -p "$out"
export DISPLAY=$display

# (Under /tmp by a short name: its paths are in the pictures.)
scratch=$(mktemp -d /tmp/d-shots.XXXXXX)
home=$scratch/home
notes=$home/Documents/eznote
data=$scratch/tray
mkdir -p "$notes" "$home/.config" "$data"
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

mesa=${__EGL_VENDOR_LIBRARY_FILENAMES:-}
if [ -z "$mesa" ]; then
  mesa=$(find /run/opengl-driver/share/glvnd/egl_vendor.d /usr/share/glvnd/egl_vendor.d /nix/store -maxdepth 6 -name 50_mesa.json 2> /dev/null | head -n1 || true)
fi
webkit=(WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1)
[ -z "$mesa" ] || webkit+=(__EGL_VENDOR_LIBRARY_FILENAMES="$mesa")

# The tray stands at the right of eznote's 900 pixels: with no window
# manager a window opens at the corner, so it is moved.
TRAY_X=910
tray_pid=
start_tray() {
  env -u ICANHAZ_ANTHROPIC_API_KEY "${webkit[@]}" ICANHAZ_DATA_DIR="$data" ICANHAZ_ROOT="$1" ICANHAZ_ECHO=1 \
    ICANHAZ_WS_BIND=127.0.0.1:0 ICANHAZ_WT_BIND=127.0.0.1:0 ICANHAZ_IROH=0 ICANHAZ_DB_KEY=shots \
    "$tray" > "$scratch/tray.log" 2>&1 &
  tray_pid=$!
  pids+=("$tray_pid")
  for _ in $(seq 150); do
    [ -S "$data/icanhazd.sock" ] && break
    sleep 0.2
  done
  # Its window, once there is one (on a busy machine not within any fixed
  # wait), moved beside eznote's place.
  local window moved=''
  for _ in $(seq 80); do
    for window in $(xdotool search --name '^icanhaz$' 2> /dev/null); do
      if xdotool getwindowgeometry "$window" | grep -q 'Geometry: 520x640'; then
        xdotool windowmove "$window" "$TRAY_X" 0
        moved=1
      fi
    done
    [ -n "$moved" ] && break
    sleep 0.5
  done
  if [ -z "$moved" ]; then
    echo "D-tray.sh: the tray opened no window" >&2
    exit 1
  fi
  sleep 4
}
stop_tray() {
  [ -n "$tray_pid" ] || return 0
  kill "$tray_pid" 2> /dev/null || true
  wait "$tray_pid" 2> /dev/null || true
  tray_pid=
}

eznote_pid=
start_eznote() {
  env -u ICANHAZ_ANTHROPIC_API_KEY "${webkit[@]}" HOME="$home" XDG_DATA_HOME="$home/.local/share" \
    XDG_CONFIG_HOME="$home/.config" XDG_CACHE_HOME="$home/.cache" ICANHAZ_DATA_DIR="$data" \
    "$eznote" --verbose > "$scratch/eznote.log" 2>&1 &
  eznote_pid=$!
  pids+=("$eznote_pid")
  for _ in $(seq 150); do
    grep -q "has loaded" "$scratch/eznote.log" && break
    sleep 0.2
  done
  sleep 4
}
stop_eznote() {
  [ -n "$eznote_pid" ] || return 0
  kill "$eznote_pid" 2> /dev/null || true
  wait "$eznote_pid" 2> /dev/null || true
  eznote_pid=
  sleep 1
}

# The keyboard to eznote's window: with no window manager a press on a
# window does not move the keyboard's focus from the one that had it.
focus_eznote() {
  local window
  for window in $(xdotool search --pid "$eznote_pid" 2> /dev/null); do
    if xdotool getwindowgeometry "$window" | grep -q 'Geometry: 900x680'; then xdotool windowfocus "$window"; fi
  done
  sleep 0.5
}

# One picture of each program, and one of both side by side.
shot_tray() { import -window root -crop "520x640+$TRAY_X+0" +repage "$out/D-tray-$1.png"; }
shot_eznote() { import -window root -crop 900x680+0+0 +repage "$out/D-eznote-$1.png"; }
shot_both() { import -window root -crop 1430x680+0+0 +repage "$out/D-both-$1.png"; }
click() { xdotool mousemove "$1" "$2" click 1; sleep "${3:-1.2}"; }

# The centre of the tray's lowest "Approve": the lowest block of its green
# (#3FB950) at least 40 pixels wide and 20 tall. A ticked box and the
# shown tab's underline are the same green, and smaller.
approve_at() {
  import -window root -crop "520x640+$TRAY_X+0" +repage -depth 8 txt:- | grep -i '#3FB950' | awk -F'[,:]' '
    { n[$2]++; if (!($2 in lo) || $1 < lo[$2]) lo[$2] = $1; if ($1 > hi[$2]) hi[$2] = $1 }
    END {
      run = 0
      for (y = 0; y < 640; y++) {
        if (n[y] >= 40) { if (!run) start = y; run++ }
        else { if (run >= 20) { by = int((start + y - 1) / 2); bx = int((lo[by] + hi[by]) / 2) } run = 0 }
      }
      if (bx) print bx, by
    }'
}
# approve [wait]: press it. deny [wait]: the button at its right.
decide() {
  local at x y scrolled=''
  at=$(approve_at || true)
  if [ -z "$at" ]; then
    # A card can be taller than the tray's window, its buttons below the
    # fold (the look's card is, since the line under "remember this site"
    # was added): the tray is scrolled to its foot and looked at again.
    xdotool mousemove $((TRAY_X + 260)) 320 click --repeat 15 --delay 30 5
    sleep 0.8
    scrolled=1
    at=$(approve_at || true)
  fi
  if [ -z "$at" ]; then
    echo "D-tray.sh: the tray shows no question to answer" >&2
    exit 1
  fi
  x=${at% *}
  y=${at#* }
  click $((TRAY_X + x + $1)) "$y" "${2:-2.5}"
  # Back to its head, where the next card and the tabs are.
  if [ -n "$scrolled" ]; then
    xdotool mousemove $((TRAY_X + 260)) 320 click --repeat 15 --delay 30 4
    sleep 0.5
  fi
}
approve() { decide 0 "${1:-2.5}"; }
deny() { decide 87 "${1:-2.5}"; }
# The tray's tabs stand under any pending cards: found by their words'
# row, which is the last short row of the header. Pressed by position in
# the list once no card is pending (the tabs are then at their home).
tab() {
  case "$1" in
    grants) click $((TRAY_X + 172)) 82 1.5 ;;
    hosts) click $((TRAY_X + 302)) 82 1.5 ;;
  esac
}

# ==============================================================================
# The first meeting, on a tray that serves the notes
# ==============================================================================

start_tray "$home/Documents"
start_eznote
# The tray asks to register the application; eznote waits, with its key's
# fingerprint to match and the way out.
shot_tray register-prompt
shot_eznote waiting-light
shot_both first-meeting
approve
# A read-only glance at where the daemon keeps its files.
shot_tray look-prompt
approve
# The notes' own folder.
shot_tray files-prompt
shot_both files-prompt
approve 4
# The note is drawn; its terminal block asks for a terminal.
shot_tray terminal-prompt
shot_both terminal-prompt
approve 3
shot_eznote on-icanhaz-tray-light
# A prose action asks for the model.
xdotool mousemove 500 250 click --repeat 3 --delay 80 1; sleep 1.2
click 549 313
click 660 587 2.5
shot_tray model-prompt
shot_both model-prompt
approve 3.5
shot_eznote prose-tray-light
click 338 468
# What eznote holds, as the tray lists it; and eznote among the hosts.
tab grants
shot_tray grants
tab hosts
shot_tray hosts
shot_both granted

# ==============================================================================
# Revoked at the tray, while the window is open
# ==============================================================================

tab grants
# The first grant's "revoke" (the files'), at the end of its row.
click $((TRAY_X + 459)) 264 2
shot_tray grants-files-revoked
# A save is what finds out.
focus_eznote
click 600 375 0.6
xdotool type --delay 30 " and a map"
sleep 5
shot_eznote files-revoked-light-window
click 767 20 0.8
xdotool mousemove 300 640
sleep 0.8
shot_eznote menu-light-files-revoked
xdotool key Escape
stop_eznote
stop_tray

# ==============================================================================
# Declined at the tray
# ==============================================================================

rm -rf "$data" "$home/.local/share" "$home/.cache" && mkdir -p "$data"
start_tray "$home/Documents"
start_eznote
shot_tray register-prompt-again
deny 3
shot_both declined
shot_eznote refused-tray-light
stop_eznote
stop_tray
