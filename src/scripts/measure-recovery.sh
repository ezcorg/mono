#!/usr/bin/env bash
# The measurements of docs/agent-2026-11-13/recovery.md section 2: one
# configuration per process (peak RSS is the process's), release build.
set -euo pipefail
cd "$(dirname "$0")/../.."
cargo test --release --package witmproxy --lib --no-run
bin=$(cargo test --release --package witmproxy --lib --no-run --message-format=json 2>/dev/null \
  | grep -o '"executable":"[^"]*"' | sed 's/"executable":"\(.*\)"/\1/' | grep witmproxy | head -n1)
for plugin in reader nothing; do
  for bytes in 65536 1048576 16777216; do
    for policy in fail-closed fail-open; do
      RECOVERY_MEASURE="$policy,$bytes,$plugin" "$bin" --ignored --exact \
        plugins::perf_tests::measure_recovery_costs --nocapture 2>/dev/null | grep '^MEASURE'
    done
  done
done
