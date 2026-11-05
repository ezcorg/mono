#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Builds the iroh-web crate for the browser and runs wasm-bindgen over it,
# into src/wasm/ (gitignored; `build` copies it into dist/).
#
# Needs, as the repository's dev shell (`dev`) gives them: cargo with the
# wasm32-unknown-unknown target, clang for `ring`'s C on that target
# (CC_wasm32_unknown_unknown), and wasm-bindgen-cli at exactly the version
# Cargo.lock pins for the `wasm-bindgen` crate (`cargo install
# wasm-bindgen-cli --version <it> --locked`).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="$(cd "$here/../../.." && pwd)"
out="$here/src/wasm"

# wasm-bindgen's CLI and the crate it post-processes must agree exactly, or
# the generated glue does not match the module.
locked="$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/version = |"/, ""); print; exit }' "$root/Cargo.lock")"
if ! command -v wasm-bindgen >/dev/null; then
    echo "build-wasm: wasm-bindgen not found; cargo install wasm-bindgen-cli --version $locked --locked" >&2
    exit 1
fi
have="$(wasm-bindgen --version | awk '{ print $2 }')"
if [ "$have" != "$locked" ]; then
    echo "build-wasm: wasm-bindgen $have, but Cargo.lock has $locked; cargo install wasm-bindgen-cli --version $locked --locked" >&2
    exit 1
fi

cargo build --manifest-path "$root/Cargo.toml" --release --target wasm32-unknown-unknown -p iroh-web
target="${CARGO_TARGET_DIR:-$root/target}"
mkdir -p "$out"
# The name section is 2 of the module's 5 MB, and only names functions in a
# trace; without it the module is about 3 MB (1.1 MB gzipped).
# wasm-opt -Os gains nothing on top once gzipped (measured: 1.14 MB against
# 1.11 MB), so it is not part of the build.
wasm-bindgen --target web --remove-name-section --remove-producers-section \
    --out-dir "$out" "$target/wasm32-unknown-unknown/release/iroh_web.wasm"
