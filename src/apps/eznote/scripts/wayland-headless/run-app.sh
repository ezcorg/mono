#!/usr/bin/env bash
# run-app.sh <unit> <binary> [VAR=value ...]: eznote in the headless sway,
# GSettings from the stand-in schemas (memory backend), the given variables.
set -euo pipefail
unit=$1 bin=$2
shift 2
here=$(cd "$(dirname "$0")" && pwd)
systemd-run --unit="$unit" --collect -p WorkingDirectory="$here" \
  -E GSETTINGS_BACKEND=memory -E GSETTINGS_SCHEMA_DIR="$here/schemas" \
  "${@/#/-E}" \
  bash -lc "$here/session.sh app $bin > $here/$unit.log 2>&1"
