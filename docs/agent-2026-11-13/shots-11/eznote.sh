#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# ==============================================================================
# Mission 11, item A: the real eznote window, shot in each decoration mode
# ==============================================================================
#
#   eznote.sh <eznote binary> <out dir> before|after [<only>...]
#
# Mission 10 was seen only in the browser harness, where `bare` and
# `system`, `client` and `plain` cannot differ. This runs a release build
# (`src/scripts/check-release.sh --only eznote --no-bundle` leaves it at
# `target/release/eznote`) on two headless displays and takes the window:
#
#   client, plain   an Xvfb of our own with openbox (`import`); keys reach
#                   the app there (xdotool), so the settings page is opened
#                   by its key and the window narrowed to 700px
#   bare            mission 9's headless sway (wlroots, pixman; `grim`).
#                   No pointer or key reaches the app there: every state
#                   is in the vault's settings file before it opens.
#
# The states are written into a prepared vault's settings
# (`.settings/<user>/global.yaml`: `layout.tabs`, `layout.sidePanel`,
# `appearance.theme`), the user being the home folder's name, as eznote
# names the comments' author. Each run has a home of its own, so no run
# sees another's `localStorage` copy of the theme or the tabs' place.
#
# Names: `<item>-eznote-<mode>-<state>-<theme>-<suffix>.png`. The item is
# the one a picture is mainly for; A1 (the button's one position) is read
# across all of a mode's pictures.
#
# The store paths of sway, grim, openbox and Mesa are this VM's (as in
# `src/apps/eznote/scripts/wayland-headless`): change them elsewhere.
set -euo pipefail

if [ $# -lt 3 ]; then
  sed -n '7p' "$0" | sed 's/^#   //' >&2
  exit 64
fi
bin=$(realpath "$1") out=$2 suffix=$3
shift 3
only=("$@")
mkdir -p "$out"
out=$(realpath "$out")

SWAY=/nix/store/yzs5x99phyq9p59nbsyc1awf39rr9vqh-sway-1.12/bin
GRIM=/nix/store/w7pjxgn45myam4fl6s3h7b0q51br0fqn-grim-1.5.0/bin
OPENBOX=/nix/store/661n29i5klfi8qry3fbx88py2kigd8mk-openbox-3.6.1/bin
SCHEMAS=/nix/store/f0fiqn9dnivd4ihirkij2vmbbgflykxw-gsettings-desktop-schemas-50.1/share/gsettings-schemas/gsettings-desktop-schemas-50.1/glib-2.0/schemas
MESA=/nix/store/6q9zxz6km0z4dmlxi6yrdp8rccbh49m1-mesa-26.1.8/share/glvnd/egl_vendor.d/50_mesa.json

scratch=$(mktemp -d "${TMPDIR:-/tmp}/m11a-eznote.XXXXXX")
pids=()
# shellcheck disable=SC2329  # (run by the trap)
cleanup() {
  [ -z "${KEEP_SCRATCH:-}" ] || { echo "kept: $scratch" >&2; for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; return; }
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  rm -rf "$scratch"
}
trap cleanup EXIT

wanted() {
  [ ${#only[@]} -eq 0 ] && return 0
  local part
  for part in "${only[@]}"; do case $1 in *"$part"*) return 0 ;; esac; done
  return 1
}

# A vault with three notes and the settings of the state, in a home of its
# own. Prints the home.
prepare() { # <name> <tabs> <panel> <theme>
  local home=$scratch/$1/home vault
  vault=$home/Documents/eznote
  mkdir -p "$home/.config" "$vault/.settings/home" "$vault/src"
  echo "XDG_DOCUMENTS_DIR=\"$home/Documents\"" > "$home/.config/user-dirs.dirs"
  cat > "$vault/Orchard plan.md" << 'EOF'
# Orchard plan

A year in the orchard, one season at a time.

## Winter

Prune the apple trees before the buds swell.

- Tools
  - Sharpen the saw
  - Oil the shears

## Spring

Cover the blossom on cold nights.

### Grafting

Whip and tongue on the young stock.
EOF
  printf '# Harvest\n\nBramleys first, then the russets.\n' > "$vault/Harvest.md"
  printf 'layout:\n  tabs: %s\n  sidePanel: %s\nappearance:\n  theme: %s\n' "$2" "$3" "$4" \
    > "$vault/.settings/home/global.yaml"
  echo "$home"
}

# (`env`'s options first: the provider key never reaches the app, and under
# sway no X display does.)
app_env=(env -u ICANHAZ_ANTHROPIC_API_KEY -u DISPLAY -u WAYLAND_DISPLAY GSETTINGS_BACKEND=memory "GSETTINGS_SCHEMA_DIR=$SCHEMAS" WEBKIT_DISABLE_DMABUF_RENDERER=1
  WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 "__EGL_VENDOR_LIBRARY_FILENAMES=$MESA")

# ------------------------------------------------------------------------------
# client and plain: Xvfb with openbox
# ------------------------------------------------------------------------------

x_display=
start_x() {
  local n
  for n in $(seq 130 160); do [ -e "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X$n-lock" ] || break; done
  Xvfb ":$n" -screen 0 1280x800x24 -nolisten tcp > "$scratch/xvfb.log" 2>&1 &
  pids+=("$!")
  local deadline=$((SECONDS + 30))
  until [ -e "/tmp/.X11-unix/X$n" ]; do
    [ "$SECONDS" -lt "$deadline" ] || { echo "eznote.sh: Xvfb :$n not up in 30 s" >&2; exit 1; }
    sleep 0.2
  done
  x_display=":$n"
  DISPLAY=$x_display "$OPENBOX/openbox" > "$scratch/openbox.log" 2>&1 &
  pids+=("$!")
}

# One picture of the window under X: <name> <mode> <tabs> <panel> <theme> <width> <keys>
x_case() {
  local name=$1 mode=$2 tabs=$3 panel=$4 theme=$5 width=$6 keys=${7:-}
  wanted "$name" || return 0
  [ -n "$x_display" ] || start_x
  local home pid win deadline
  home=$(prepare "$name" "$tabs" "$panel" "$theme")
  # The home is named `home`, so the settings' user is.
  "${app_env[@]}" DISPLAY="$x_display" HOME="$home" XDG_CONFIG_HOME="$home/.config" \
    XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" XDG_CURRENT_DESKTOP=KDE \
    "$bin" --decorations "$mode" "$home/Documents/eznote/Orchard plan.md" \
    < /dev/null > "$scratch/$name/stdout" 2> "$scratch/$name/stderr" &
  pid=$!
  deadline=$((SECONDS + 60))
  until win=$(DISPLAY=$x_display xdotool search --onlyvisible --pid "$pid" 2>/dev/null | head -n1) && [ -n "$win" ]; do
    kill -0 "$pid" 2>/dev/null || { tail -5 "$scratch/$name/stderr" >&2; echo "FAILED $name: eznote exited" >&2; return 1; }
    [ "$SECONDS" -lt "$deadline" ] || { kill "$pid"; echo "FAILED $name: no window in 60 s" >&2; return 1; }
    sleep 0.5
  done
  DISPLAY=$x_display xdotool windowmove "$win" 20 20 windowsize "$win" "$width" 640
  # The page draws, reads the vault's settings (about half a second after
  # its first frame) and settles.
  sleep 7
  if [ -n "$keys" ]; then
    DISPLAY=$x_display xdotool windowfocus --sync "$win" key --clearmodifiers "$keys"
    sleep 3
  fi
  DISPLAY=$x_display import -window "$win" "$out/$name-$suffix.png"
  echo "$name-$suffix.png"
  kill "$pid"
  wait "$pid" 2>/dev/null || true
}

# ------------------------------------------------------------------------------
# bare: the headless sway
# ------------------------------------------------------------------------------

sway_up=0
start_sway() {
  export XDG_RUNTIME_DIR=$scratch/xdg
  mkdir -p "$XDG_RUNTIME_DIR"
  chmod 700 "$XDG_RUNTIME_DIR"
  printf 'output HEADLESS-1 resolution 1200x680 position 0 0\ndefault_border pixel 2\ngaps inner 0\n' > "$scratch/sway.conf"
  env -u DISPLAY -u WAYLAND_DISPLAY WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman \
    "$SWAY/sway" --unsupported-gpu -c "$scratch/sway.conf" > "$scratch/sway.log" 2>&1 &
  pids+=("$!")
  local deadline=$((SECONDS + 30))
  until [ -e "$XDG_RUNTIME_DIR/wayland-1" ]; do
    [ "$SECONDS" -lt "$deadline" ] || { echo "eznote.sh: sway not up in 30 s" >&2; cat "$scratch/sway.log" >&2; exit 1; }
    sleep 0.2
  done
  sway_up=1
}

# One picture of the output under sway: <name> <tabs> <panel> <theme>
sway_case() {
  local name=$1 tabs=$2 panel=$3 theme=$4
  wanted "$name" || return 0
  [ "$sway_up" = 1 ] || start_sway
  local home pid
  home=$(prepare "$name" "$tabs" "$panel" "$theme")
  "${app_env[@]}" WAYLAND_DISPLAY=wayland-1 GDK_BACKEND=wayland HOME="$home" \
    XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" \
    XDG_CURRENT_DESKTOP=sway "$bin" "$home/Documents/eznote/Orchard plan.md" \
    < /dev/null > "$scratch/$name/stdout" 2> "$scratch/$name/stderr" &
  pid=$!
  local deadline=$((SECONDS + 60))
  until grep -q 'window decorations' "$scratch/$name/stderr" 2>/dev/null; do
    kill -0 "$pid" 2>/dev/null || { tail -5 "$scratch/$name/stderr" >&2; echo "FAILED $name: eznote exited" >&2; return 1; }
    [ "$SECONDS" -lt "$deadline" ] || { kill "$pid"; echo "FAILED $name: no mode said in 60 s" >&2; return 1; }
    sleep 0.5
  done
  grep 'window decorations' "$scratch/$name/stderr" | head -n1
  sleep 9
  WAYLAND_DISPLAY=wayland-1 "$GRIM/grim" "$out/$name-$suffix.png"
  echo "$name-$suffix.png"
  kill "$pid"
  wait "$pid" 2>/dev/null || true
}

failed=0
for theme in light dark; do
  for mode in client plain; do
    x_case "A2-eznote-$mode-side-tabs-$theme" "$mode" side true "$theme" 1200 || failed=$((failed + 1))
    x_case "A6-eznote-$mode-top-tabs-$theme" "$mode" top true "$theme" 1200 || failed=$((failed + 1))
    x_case "A1-eznote-$mode-side-tabs-panel-hidden-$theme" "$mode" side false "$theme" 1200 || failed=$((failed + 1))
    x_case "A1-eznote-$mode-top-tabs-panel-hidden-$theme" "$mode" top false "$theme" 1200 || failed=$((failed + 1))
    x_case "A1-eznote-$mode-side-tabs-700-$theme" "$mode" side true "$theme" 700 || failed=$((failed + 1))
    x_case "A7-eznote-$mode-settings-$theme" "$mode" top true "$theme" 1200 ctrl+comma || failed=$((failed + 1))
  done
  sway_case "A2-eznote-bare-side-tabs-$theme" side true "$theme" || failed=$((failed + 1))
  sway_case "A6-eznote-bare-top-tabs-$theme" top true "$theme" || failed=$((failed + 1))
  sway_case "A1-eznote-bare-side-tabs-panel-hidden-$theme" side false "$theme" || failed=$((failed + 1))
done
[ "$failed" = 0 ] || echo "$failed case(s) failed" >&2
exit "$failed"
