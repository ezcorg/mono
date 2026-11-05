#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The markdown editor's scenario suite (src/typescript/markdown-editor/scenarios)
# as CI runs it, runnable at home inside the dev shell: the demo's dev server
# in the background, the whole fast suite in Chromium and Firefox, then the
# failures again, alone. Under load the suite has intermittents that pass on
# their own (SESSION.md lists them), and a PR should not go red on the
# machine's load; one real-timing case failed alone once and passed the next
# time (m4-ci.md). So, the lead's policy:
#
# - The suite, both engines at once, WORKERS per engine: tmp/ci-scenarios.
# - Its failures again, one engine at a time, one worker (one scenario
#   running in the whole machine): tmp/ci-scenarios-rerun1-<engine>.
# - What failed there, once more the same way: tmp/ci-scenarios-rerun2-<engine>.
#   A failure counts, and the job fails, only if it fails both reruns.
# - A runner that ends otherwise (a signal, a crash before its report, a
#   stray rejection outside any scenario) fails the job at once.
#
#   PORT (5173)       the dev server's port, on 127.0.0.1
#   WORKERS (2)       workers per engine for the suite (2: m3-fast-suite.md)
#   CHROMIUM_BIN, FIREFOX_BIN   default to pw-chromium.sh, pw-firefox.sh here
#   arguments         passed to the runner (`--grep accept-ci` for a part)
#   RUNNER            the runner (scenarios/run.mjs); a stand-in that writes
#                     made-up reports tests this script's policy
#
# Needs `pnpm install`, the editor's workspace dependencies built, and
# `playwright install chromium firefox` (the pr tests workflow's steps).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$here/../typescript/markdown-editor"
cd "$pkg"
PORT=${PORT:-5173}
WORKERS=${WORKERS:-2}
export CHROMIUM_BIN="${CHROMIUM_BIN:-$here/pw-chromium.sh}"
export FIREFOX_BIN="${FIREFOX_BIN:-$here/pw-firefox.sh}"
url="http://127.0.0.1:$PORT/"
RUNNER=${RUNNER:-scenarios/run.mjs}
mkdir -p tmp
rm -rf tmp/ci-scenarios tmp/ci-scenarios-rerun*

# The dev server: vite itself rather than `pnpm dev`, so that the pid is
# vite's and the trap stops it (pnpm would leave its child behind).
node_modules/.bin/vite --host 127.0.0.1 --port "$PORT" --strictPort >tmp/ci-dev-server.log 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT

# Up when the demo's page answers; vite's first answer can take a while on a
# cold cache (dependency optimisation), hence two minutes, and then a plain
# failure rather than a runner timing out in a page.
up=0
for _ in $(seq 120); do
  if node -e 'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' "$url"; then up=1; break; fi
  if ! kill -0 "$server" 2>/dev/null; then
    echo "check-editor-scenarios: the dev server exited:" >&2
    cat tmp/ci-dev-server.log >&2
    exit 1
  fi
  sleep 1
done
if [ "$up" != 1 ]; then
  echo "check-editor-scenarios: the dev server did not answer at $url within 120 s:" >&2
  cat tmp/ci-dev-server.log >&2
  exit 1
fi

# rerun <engine> <earlier out dir> <out dir> [runner args]: the earlier run's
# failures in <engine>, alone. Its status: 0 (none failed, or none to rerun),
# 1 with a report (some failed again), anything else (it ended otherwise).
rerun() {
  local engine=$1 from=$2 out=$3
  shift 3
  local st=0
  node "$RUNNER" --url "$url" --browser "$engine" --workers 1 --out "$out" --rerun "$from" "$@" || st=$?
  if [ "$st" = 1 ] && [ ! -f "$out/report.json" ]; then st=2; fi
  return "$st"
}

status=0
node "$RUNNER" --url "$url" --browser both --workers "$WORKERS" --out tmp/ci-scenarios "$@" || status=$?
if [ "$status" != 1 ] || [ ! -f tmp/ci-scenarios/report.json ]; then
  # Passed, or ended otherwise (Node exits 1 too when the runner dies
  # before its report): nothing a rerun could settle.
  [ "$status" = 0 ] || echo "check-editor-scenarios: the suite ended with $status and no rerun" >&2
  exit "$status"
fi

final=0
for engine in chromium firefox; do
  echo "check-editor-scenarios: $engine: the suite's failures again, alone"
  st=0
  rerun "$engine" tmp/ci-scenarios "tmp/ci-scenarios-rerun1-$engine" "$@" || st=$?
  if [ "$st" = 1 ]; then
    echo "check-editor-scenarios: $engine: what failed alone, once more"
    st=0
    rerun "$engine" "tmp/ci-scenarios-rerun1-$engine" "tmp/ci-scenarios-rerun2-$engine" "$@" || st=$?
  fi
  if [ "$st" != 0 ]; then
    echo "check-editor-scenarios: $engine: failures stand (exit $st)" >&2
    final=1
  fi
done
exit "$final"
