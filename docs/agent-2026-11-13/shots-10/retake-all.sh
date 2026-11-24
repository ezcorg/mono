#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Mission 10: retake every item's "after" shots from one tree, then rebuild
# the contact sheet. The befores are today's (the tree before the mission)
# and are left alone; only `--suffix after` is taken, so every "after" on
# the sheet is the same tip (operator message m117: one shot still showed
# the old theme toggle because it predated another item's landing).
#
#   docs/agent-2026-11-13/shots-10/retake-all.sh [--base http://127.0.0.1:5173/] [--out /work/handoff/shots-10]
#
# Needs: the demo of this tree served at `--base` (`pnpm dev` in
# `src/typescript/markdown-editor`), the editor's library built (`pnpm
# build` there: eznote's harness reads its `dist`), and a Chromium for
# Playwright in `CHROMIUM_BIN`. Run it in the dev shell: `dev bash -c '…'`.
set -euo pipefail

base="http://127.0.0.1:5173/"
out="/work/handoff/shots-10"
while [ $# -gt 0 ]; do
  case "$1" in
    --base) base="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    *) echo "usage: $0 [--base <url>] [--out <dir>]" >&2; exit 2 ;;
  esac
done

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
: "${CHROMIUM_BIN:=/work/bin/pw-chromium}"
export CHROMIUM_BIN
# The capture scripts differ in whether they want the base with its last
# slash (they were written by different hands): give each its own.
slashed="${base%/}/"
bare="${base%/}"

# The afters of a tree are one set: an "after" no script takes any more
# (a scene renamed in a fix round) must not stay on the sheet from an
# older tree. Befores, the candidates of item 3 and the one rejected
# variant kept for the record stay.
find "$out" -maxdepth 1 -name '*-after.png' -delete

run() {
  echo "== $*"
  "$@"
}

cd "$repo"
run node "$here/1-menu-settings.mjs" --base "$slashed" --suffix after --out "$out"
run node "$here/2-composer.mjs" --base "$slashed" --suffix after --out "$out"
run node "$here/3-sidepanel.mjs" --base "$bare" --suffix after --out "$out"
run node "$here/4-side-tabs.mjs" --base "$bare" --suffix after --out "$out"
if [ -f "$here/5-defaults.mjs" ]; then
  run node "$here/5-defaults.mjs" --base "$slashed" --suffix after --out "$out"
fi
run node "$here/6-doodle.mjs" --base "$slashed" --suffix after --out "$out"
run node "$here/6-menus.mjs" --base "$slashed" --suffix after --out "$out"

# eznote's title rows come from its own browser harness (the Tauri window
# is not driven here). A test's server may write only inside the
# repository, so the pictures land in `tmp/` and are copied out.
shots="$repo/tmp/eznote-shots"
rm -rf "$shots"
mkdir -p "$shots"
(
  cd "$repo/src/apps/eznote"
  rm -rf node_modules/.vite
  VITE_EZNOTE_SHOTS=after run pnpm exec vitest run --config vitest.browser.config.ts src/title-row-shots.browser.tsx
  VITE_SHOT_DIR="../../../../tmp/eznote-shots" run pnpm exec vitest run --config vitest.browser.config.ts src/side-tabs.browser.tsx
)
find "$shots" -maxdepth 1 -name '*-after.png' -exec cp {} "$out/" \;

run node "$here/build-index.mjs" --dir "$out"
echo "afters: $(find "$out" -maxdepth 1 -name '*-after.png' | wc -l)"
