#!/usr/bin/env bash
# A headless sway (wlroots, pixman renderer) and an eznote in it, for E3.
#   session.sh sway                  start the compositor (blocks)
#   session.sh app <binary> [args]   start eznote on it (blocks)
#   session.sh shot <file.png>       grim the output
#   session.sh msg <sway command>    swaymsg
# The caller sets XDG_CURRENT_DESKTOP / SWAYSOCK / EZNOTE_DECORATIONS as the
# case wants (the app inherits them).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export XDG_RUNTIME_DIR="$here/xdg"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"
SWAY=/nix/store/yzs5x99phyq9p59nbsyc1awf39rr9vqh-sway-1.12/bin
GRIM=/nix/store/w7pjxgn45myam4fl6s3h7b0q51br0fqn-grim-1.5.0/bin
case $1 in
  sway)
    export WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman
    unset DISPLAY WAYLAND_DISPLAY
    exec "$SWAY/sway" --unsupported-gpu -c "$here/sway.conf"
    ;;
  app)
    shift
    export WAYLAND_DISPLAY=wayland-1 GDK_BACKEND=wayland
    unset DISPLAY
    export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1
    export HOME="$here/home"
    mkdir -p "$HOME/.config" "$HOME/Documents/eznote"
    [ -f "$HOME/.config/user-dirs.dirs" ] ||
      echo "XDG_DOCUMENTS_DIR=\"\$HOME/Documents\"" >"$HOME/.config/user-dirs.dirs"
    exec env -u ICANHAZ_ANTHROPIC_API_KEY "$@"
    ;;
  shot)
    export WAYLAND_DISPLAY=wayland-1
    exec "$GRIM/grim" "$2"
    ;;
  msg)
    shift
    exec "$SWAY/swaymsg" -s "$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -name "sway-ipc.*.sock" | head -n1)" "$@"
    ;;
esac
