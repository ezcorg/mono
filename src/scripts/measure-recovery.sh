#!/usr/bin/env bash
# The measurements of docs/agent-2026-11-13/recovery.md section 2: one
# configuration per process (peak RSS is the process's), release build.
# A row that fails is said, with its output, and the script exits 1.
set -euo pipefail
cd "$(dirname "$0")/../.."
# Built once; the JSON names the test binary.
bin=$(cargo test --release --package witmproxy --lib --no-run --message-format=json \
  | grep -o '"executable":"[^"]*"' | sed 's/"executable":"\(.*\)"/\1/' | grep witmproxy | head -n1 || true)
if [ -z "$bin" ] || [ ! -x "$bin" ]; then
  echo "measure-recovery: no witmproxy test binary was built" >&2
  exit 1
fi
failed=0
for plugin in reader nothing; do
  for bytes in 65536 1048576 16777216; do
    for policy in fail-closed fail-open; do
      row="$policy,$bytes,$plugin"
      if ! out=$(RECOVERY_MEASURE="$row" "$bin" --ignored --exact \
        plugins::perf_tests::measure_recovery_costs --nocapture 2>&1); then
        echo "measure-recovery: row $row failed:" >&2
        echo "$out" >&2
        failed=1
        continue
      fi
      if ! grep '^MEASURE' <<<"$out"; then
        echo "measure-recovery: row $row printed no measurement:" >&2
        echo "$out" >&2
        failed=1
      fi
    done
  done
done
exit "$failed"
