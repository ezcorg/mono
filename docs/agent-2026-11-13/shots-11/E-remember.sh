#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Mission 11, item E, fix 5: the tray's consent prompt for a page that proved
# its pairing key (the "remember" box on offer) and for one that proved none
# (the box off, with the reason). The real tray on an X display (an Xvfb
# here), asked by `page_prompt` (a stand-in for a page: it says an origin
# the tray was told to approve, and signs or does not), captured with
# ImageMagick's `import`. The tray's model is the echo one.
#
#   E-remember.sh --tray <binary> --asker <binary> --suffix before|after --out <dir> [--display :N]
#
# `--tray` is a build of `icanhaz-app` with its frontend embedded (`pnpm
# --dir src/apps/icanhaz/app build`, then `cargo build -p icanhaz-app
# --features tauri/custom-protocol`); `--asker` is `cargo build -p
# icanhaz-host --example page_prompt`. `--out` has no default. For "before",
# give a tray built from the tree before the fix: its box is on offer in
# both pictures.
set -euo pipefail

tray='' asker='' out='' suffix=''
display=${DISPLAY:-}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --tray) tray=$2; shift 2 ;;
    --asker) asker=$2; shift 2 ;;
    --suffix) suffix=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --display) display=$2; shift 2 ;;
    *) echo "E-remember.sh: unknown argument $1" >&2; exit 64 ;;
  esac
done
if [ -z "$tray" ] || [ -z "$asker" ] || [ -z "$out" ] || [ -z "$display" ] || { [ "$suffix" != before ] && [ "$suffix" != after ]; }; then
  echo "usage: E-remember.sh --tray <binary> --asker <binary> --suffix before|after --out <dir> [--display :N]" >&2
  exit 64
fi
mkdir -p "$out"
export DISPLAY=$display

ORIGIN=http://localhost:5199
PORT=47791

mesa=${__EGL_VENDOR_LIBRARY_FILENAMES:-}
if [ -z "$mesa" ]; then
  mesa=$(find /run/opengl-driver/share/glvnd/egl_vendor.d /usr/share/glvnd/egl_vendor.d /nix/store -maxdepth 6 -name 50_mesa.json 2> /dev/null | head -n1 || true)
fi
webkit=(WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1)
[ -z "$mesa" ] || webkit+=(__EGL_VENDOR_LIBRARY_FILENAMES="$mesa")

pids=()
scratch=''
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2> /dev/null || true; done
  [ -z "$scratch" ] || rm -rf "$scratch"
}
trap cleanup EXIT

# One prompt a tray: a fresh tray in a fresh home, the origin approved under
# Hosts beforehand (the tray is strict: an origin not on the list raises no
# prompt), then the page asks, with a key (`--key`) or without.
prompt() {
  local name=$1; shift
  scratch=$(mktemp -d /tmp/e-shots.XXXXXX)
  local home=$scratch/home
  mkdir -p "$home"
  printf '["%s"]\n' "$ORIGIN" > "$scratch/hosts.json"
  # (No data directory is named, so the tray reads the hosts file; its data
  # is the scratch home's.)
  env -u ICANHAZ_ANTHROPIC_API_KEY -u ICANHAZ_DATA_DIR "${webkit[@]}" HOME="$home" \
    ICANHAZ_HOSTS="$scratch/hosts.json" ICANHAZ_PAIRINGS="$scratch/pairings.json" ICANHAZ_ROOT="$scratch/root" \
    ICANHAZ_ECHO=1 ICANHAZ_WS_BIND="127.0.0.1:$PORT" ICANHAZ_WT_BIND=127.0.0.1:0 ICANHAZ_IROH=0 ICANHAZ_DB_KEY=shots \
    "$tray" > "$scratch/tray.log" 2>&1 &
  local tray_pid=$!
  pids+=("$tray_pid")
  for _ in $(seq 150); do
    [ -S "$home/.icanhaz/icanhazd.sock" ] && break
    sleep 0.2
  done
  sleep 4
  "$asker" "ws://127.0.0.1:$PORT" "$ORIGIN" "$@" > "$scratch/asker.log" 2>&1 &
  pids+=("$!")
  # The tray shows its window when a request is parked.
  sleep 4
  local window
  for window in $(xdotool search --name '^icanhaz$'); do
    if xdotool getwindowgeometry "$window" | grep -q 'Geometry: 520x640'; then xdotool windowmove "$window" 0 0; fi
  done
  sleep 1
  import -window root -crop 520x640+0+0 +repage "$out/E5-remember-$name-$suffix.png"
  for pid in "${pids[@]}"; do kill "$pid" 2> /dev/null || true; done
  wait "$tray_pid" 2> /dev/null || true
  pids=()
  rm -rf "$scratch"
  scratch=''
}

prompt key --key
prompt nokey
echo "E5-remember-key-$suffix.png E5-remember-nokey-$suffix.png in $out"
