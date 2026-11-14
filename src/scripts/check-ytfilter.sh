#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# What CI checks for the ytfilter plugin: formatting, clippy (natively, and for the component's target, where the WIT glue
# in `guest.rs` is compiled), the native tests (the feed layer against the fixtures, settings, storage, the review page),
# and the signed component. Its end-to-end tests (fixtures through a real witmproxy and icanhaz daemon) are in witmproxy's
# suite, `plugins/ytfilter_tests.rs`, which `check-witmproxy.sh` runs.
set -euo pipefail
cd "$(dirname "$0")/../.."
command -v wasmsign2 >/dev/null || cargo install wasmsign2-cli
cargo fmt --package witmproxy-plugin-ytfilter --check
# The component's key is generated on first build; clippy for the target compiles `include_bytes!` of it.
make -C src/rust/witmproxy-plugin-ytfilter
cargo clippy --package witmproxy-plugin-ytfilter --all-targets -- -D warnings
cargo clippy --package witmproxy-plugin-ytfilter --target wasm32-wasip2 -- -D warnings
cargo test --package witmproxy-plugin-ytfilter
