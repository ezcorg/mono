#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Everything CI checks for witmproxy, runnable at home: formatting and clippy (LINT=0 skips the lint-only steps, which CI
# runs on Linux alone), the signed test plugins, the library tests (with and without the `remote` feature), the docs,
# the binary, and the binaries as an install has them (check-packaged.sh).
set -euo pipefail
cd "$(dirname "$0")/../.."
LINT=${LINT:-1}
# 0.3: the plugin Makefiles' keygen names its algorithm (-a slh-dsa-sha2-128s)
wasmsign2 --version 2>/dev/null | grep -q '^wasmsign2-cli 0\.3\.' || cargo install --locked wasmsign2-cli@0.3.1
if [ "$LINT" = 1 ]; then
  cargo fmt --all --check
  cargo clippy --package witmproxy --all-targets -- -D warnings
  cargo clippy --package witmproxy --all-targets --features remote -- -D warnings
fi
rm -rf target/wasm32-wasip2   # stale signed plugins would pass the tests for the wrong reasons
make -C src/rust/witmproxy-plugin-noop
make -C src/rust/wasm-test-component
make -C src/rust/witmproxy-plugin-noshorts
make -C src/rust/witmproxy-plugin-ytfilter   # plugins/ytfilter_tests.rs drives it with the fixtures
# built explicitly so a failure here reads as a build failure, not as a confusing test failure inside the suite
cargo build --release --target wasm32-wasip2 -p witmproxy-plugin-adversarial
# The icanhaz modes' tests (plugins/modes_tests.rs) run a daemon: `child` and `ws://` start the `icanhazd` binary, and
# every daemon serves the shipped capability components. The `icanhaz` command line is the second client of what witmproxy
# serves through the daemon (plugins/provided_tests.rs).
src/apps/icanhaz/scripts/build-wasm.sh
cargo build --package icanhaz-host --bin icanhazd --bin icanhaz
cargo test --package witmproxy --lib
# `remote`: a daemon over iroh, `icanhazd` with iroh on.
cargo test --package witmproxy --lib --features remote
# A fresh install as an operator meets it: separate `witm` processes on an empty data directory, no login
# (tests/fresh_install.rs; it adds the signed noop plugin built above).
cargo test --package witmproxy --test fresh_install
if [ "$LINT" = 1 ]; then
  cargo check --package witmproxy --no-default-features   # `otel` is on by default; nothing else exercises it off
  RUSTDOCFLAGS='-D warnings' cargo doc --package witmproxy --no-deps
fi
cargo build --package witmproxy --bin witm
# The binaries as an install has them: copied out of the tree, which is hidden, `auto` resolving to a child and to
# none, every shipped component served from inside `icanhazd` (about ten seconds).
src/scripts/check-packaged.sh
