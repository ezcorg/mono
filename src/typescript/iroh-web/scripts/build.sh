#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Builds the package: the wasm (scripts/build-wasm.sh), then the TypeScript
# into dist/ with the wasm beside it.
#
# Without a Rust toolchain for it (no `cargo` or no `wasm-bindgen` on PATH,
# as in the repository's CI shell, which has no wasm-bindgen-cli), or with
# IROH_WEB_SKIP_WASM=1, it emits the TypeScript only: dist/ has no worker
# and no wasm, so `irohTransport` rejects ("The iroh worker failed"), and a
# dependent that only builds alongside it (the editor's demo) still builds.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here"

skip=""
if [ "${IROH_WEB_SKIP_WASM:-}" = 1 ]; then
    skip="IROH_WEB_SKIP_WASM=1"
elif ! command -v cargo >/dev/null; then
    skip="no cargo on PATH"
elif ! command -v wasm-bindgen >/dev/null; then
    skip="no wasm-bindgen on PATH"
fi

if [ -n "$skip" ]; then
    echo "iroh-web: skipping the wasm build ($skip); emitting the TypeScript only, without the worker. irohTransport will not work until a full build (see README.md, Building)." >&2
    rm -rf dist
    tsc -p tsconfig.nowasm.json
    exit 0
fi

bash scripts/build-wasm.sh
tsc -p tsconfig.build.json
rm -rf dist/wasm
cp -r src/wasm dist/wasm
