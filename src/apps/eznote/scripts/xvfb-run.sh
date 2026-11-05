#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run an eznote binary on a headless X server (Xvfb), for the scripts here
# and for measuring it.
#
#   scripts/xvfb-run.sh <binary> [args...]
#
# DISPLAY defaults to :1. WebKitGTK on Xvfb (no GPU, no DRM device) aborts
# on EGL unless it is pointed at Mesa's software renderer and kept off the
# DMA-BUF renderer; compositing is off too, as on any machine without GL.
# These change how WebKit draws, not what the page holds: the memory of
# the web process is measured with compositing off (see the stream note).
# XDG_DOCUMENTS_DIR must be named, else `documentDir()` fails and the
# window stays blank.
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: xvfb-run.sh <binary> [args...]" >&2
  exit 64
fi

export DISPLAY="${DISPLAY:-:1}"
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export LIBGL_ALWAYS_SOFTWARE=1
if [ -z "${__EGL_VENDOR_LIBRARY_FILENAMES:-}" ]; then
  mesa=$(find /run/opengl-driver/share/glvnd/egl_vendor.d /usr/share/glvnd/egl_vendor.d \
    -name '50_mesa.json' 2>/dev/null | head -n1 || true)
  if [ -z "$mesa" ]; then
    # NixOS without hardware.graphics: the store has Mesa all the same.
    mesa=$(find /nix/store -maxdepth 6 -path '*mesa*' -name 50_mesa.json 2>/dev/null | head -n1 || true)
  fi
  [ -n "$mesa" ] && export __EGL_VENDOR_LIBRARY_FILENAMES="$mesa"
fi
mkdir -p "$HOME/.config"
[ -f "$HOME/.config/user-dirs.dirs" ] ||
  echo "XDG_DOCUMENTS_DIR=\"\$HOME/Documents\"" >"$HOME/.config/user-dirs.dirs"

exec "$@"
