#!/usr/bin/env bash
# The two programs the harness calls, built into tmp/eval-target at the
# repository's root (where run.py and corpus.py look; EVALKIT and ASKS
# override): annotate-core's `evalkit` (the shipped prompt and parser) and
# the YouTube plugin's `asks` (what the plugin sends for a response).
# The crate names are the workspace's; this is the one place they are
# written.
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-tmp/eval-target}" cargo build --release \
  --package annotate-core --example evalkit \
  --package witmproxy-plugin-ytfilter --example asks
