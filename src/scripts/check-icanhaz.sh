#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Everything CI checks for icanhaz, runnable at home: formatting and clippy (LINT=0 skips
# the lint-only steps), the wasm guests (the shipped capabilities and the test fixtures,
# rebuilt from the daemon's WIT), and the host and broker tests. The browser suite is not
# here: it needs a browser, rust-analyzer and a login shell, and runs from web/ by hand.
set -euo pipefail
cd "$(dirname "$0")/../.."
LINT=${LINT:-1}
if [ "$LINT" = 1 ]; then
  cargo fmt --package icanhaz-host --package icanhaz-broker --package ezcap --package annotate-core --package icanhaz-client --check
  cargo clippy --package icanhaz-host --package icanhaz-broker --package ezcap --package annotate-core --package icanhaz-client --all-targets -- -D warnings
  # The client without its `iroh` feature (the set above turns it on through
  # icanhaz-host); on its own it links no CEL runtime, so this builds no cel-cpp.
  cargo clippy --package icanhaz-client --all-targets -- -D warnings
fi
src/apps/icanhaz/scripts/build-wasm.sh
cargo test --package icanhaz-host --package icanhaz-broker --package ezcap --package annotate-core --package icanhaz-client --lib
# The configuration gate against a real `icanhazd` process and the `icanhaz` command line (host review, item 2), an
# application serving an interface through a real `icanhazd` (provided.md), and the
# membrane's integration tests with the containment property, and a remote application's session over iroh against a
# real `icanhazd` (modes.md, "A remote daemon, over iroh"), and the operator's grants from the command line
# (grants.md, "Mission 7: the command line") (the same package set, so cel-cpp is not rebuilt).
cargo test --package icanhaz-host --package icanhaz-broker --package ezcap --package annotate-core --package icanhaz-client --test configuration_daemon --test provided_daemon --test membrane --test remote_daemon --test grants_daemon
