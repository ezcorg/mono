#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Mission 11: retake every "after" shot from one tree, then rebuild the
# contact sheet, so every after on the sheet is the same tip (mission 10's
# lesson: shots taken as each item landed go stale as others land).
#
#   docs/agent-2026-11-13/shots-11/retake-all.sh --base http://127.0.0.1:5173/ --out <dir> \
#       [--eznote <release eznote binary>] [--icanhazd <binary>] [--tray <binary>] [--display :N]
#
# The befores are the tree before the mission and are left alone. Item B's
# pairs are two designs of one tree (`lines`, `none`): both are retaken.
#
# Needs: the demo of this tree served at `--base` (`pnpm dev` in
# `src/typescript/markdown-editor`), the editor's library built (`pnpm
# build` there: eznote's harness reads its `dist`), a Chromium for
# Playwright in `CHROMIUM_BIN`. Run it in the dev shell (`dev bash -c '…'`).
# `--out` has no default: name the directory (the hand-off's, or a scratch
# one). The real-window scenes run only when their binaries are named:
# `--eznote` for items A and C (Xvfb and a headless sway are started by
# the scripts themselves); `--icanhazd` and `--display` (an X display
# that is up, an Xvfb here) with it for item D's eznote scenes; `--tray`
# with those for the real tray's prompts. Item E's two pictures of the
# tray's "remember" box are `E-remember.sh`'s, run by hand (it needs a
# program that asks: its header says which).
set -euo pipefail

base=""
out=""
eznote=""
icanhazd=""
tray=""
display=""
while [ $# -gt 0 ]; do
  case "$1" in
    --base) base="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --eznote) eznote="$2"; shift 2 ;;
    --icanhazd) icanhazd="$2"; shift 2 ;;
    --tray) tray="$2"; shift 2 ;;
    --display) display="$2"; shift 2 ;;
    *) echo "usage: $0 --base <url> --out <dir> [--eznote <bin>] [--icanhazd <bin>] [--tray <bin>] [--display :N]" >&2; exit 2 ;;
  esac
done
if [ -z "$base" ] || [ -z "$out" ]; then
  echo "usage: $0 --base <url> --out <dir> [--eznote <bin>] [--icanhazd <bin>] [--tray <bin>] [--display :N]" >&2
  exit 2
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
: "${CHROMIUM_BIN:=/work/bin/pw-chromium}"
export CHROMIUM_BIN
slashed="${base%/}/"
bare="${base%/}"
mkdir -p "$out"

# A scene that fails must not stop the others: the scripts' exit codes are
# counted and said at the end.
failed=0
run() {
  echo "== $*"
  "$@" || { failed=$((failed + 1)); echo "!! failed: $*"; }
}

# The afters of the demo and of both designs are one set: a scene a script
# no longer takes must not stay on the sheet from an older tree. The real
# window's afters go only if this run retakes them.
find "$out" -maxdepth 1 \( -name 'A*-after.png' -o -name 'C-terminal-*-after.png' -o -name 'D-demo-*-after.png' -o -name 'B-*.png' \) \
  ! -name '*-eznote-client-*' ! -name '*-eznote-plain-*' ! -name '*-eznote-bare-*' -delete

cd "$repo"
run node "$here/A.mjs" --base "$bare" --out "$out" --suffix after
run node "$here/B.mjs" --base "$slashed" --out "$out"
run node "$here/C-terminal.mjs" --base "$slashed" --suffix after --out "$out"
run node "$here/D-demo.mjs" --base "$slashed" --suffix after --out "$out"

# Item B's scenes that the demo cannot show: eznote's title rows in each
# design (its browser harness), and a host that went away (the editor's
# own suite, which shoots when told where). A test's server writes only
# inside the repository, so the pictures land in `tmp/` and are copied.
shots="$repo/tmp/shots-11"
rm -rf "$shots"
mkdir -p "$shots"
(
  cd "$repo/src/apps/eznote"
  rm -rf node_modules/.vite
  for design in lines none; do
    VITE_EZNOTE_DESIGN="$design" run pnpm exec vitest run --config vitest.browser.config.ts src/title-row-shots.browser.tsx
  done
)
(
  cd "$repo/src/typescript/markdown-editor"
  VITE_B_SHOTS="../../../../../../tmp/shots-11" run ./node_modules/.bin/vitest run src/lib/editor/borderless.test.ts
)
find "$repo/tmp" -maxdepth 2 -name 'B-*.png' -newer "$here/retake-all.sh" -exec cp {} "$out/" \; 2>/dev/null || true

# The real window.
if [ -n "$eznote" ]; then
  find "$out" -maxdepth 1 \( -name 'A*-eznote-*-after.png' -o -name 'C-eznote-*-after.png' \) -delete
  run "$here/eznote.sh" "$eznote" "$out" after
  run "$here/C-eznote.sh" "$eznote" --suffix after --out "$out"
  run "$here/C-eznote-edges.sh" "$eznote" --out "$out"
  if [ -n "$icanhazd" ] && [ -n "$display" ]; then
    find "$out" -maxdepth 1 -name 'D-eznote-*-after.png' -delete
    run "$here/D-eznote.sh" --eznote "$eznote" --icanhazd "$icanhazd" --suffix after --out "$out" --display "$display"
    run "$here/D-eznote-close.sh" --eznote "$eznote" --icanhazd "$icanhazd" --out "$out" --display "$display"
  fi
  if [ -n "$tray" ] && [ -n "$display" ]; then
    run "$here/D-tray.sh" --eznote "$eznote" --tray "$tray" --out "$out" --display "$display"
    run node "$here/D-demo-tray.mjs" --base "$slashed" --tray "$tray" --out "$out" --display "$display"
  fi
fi

run node "$here/build-index.mjs" --dir "$out"
echo "pictures: $(find "$out" -maxdepth 1 -name '*.png' | wc -l); failed steps: $failed"
exit "$failed"
