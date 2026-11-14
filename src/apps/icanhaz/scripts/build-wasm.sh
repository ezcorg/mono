#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build every wasm32-wasip2 guest the daemon and its tests need, from the
# daemon's current WIT: fetch the WIT deps, build the shipped capabilities,
# refresh the WIT each fixture crate vendors, build the fixtures and install
# their artifacts under host/fixtures/. Run it after changing anything under
# wit/, capabilities/ or host/fixtures/*/; CI runs it before the host tests.
#
#   src/apps/icanhaz/scripts/build-wasm.sh            everything
#   src/apps/icanhaz/scripts/build-wasm.sh --check    fail if a committed fixture artifact changed
set -euo pipefail
cd "$(dirname "$0")/.."
check=0; [ "${1:-}" = "--check" ] && check=1

# The target, as rustup or a Nix toolchain (no rustup there) installs it.
[ -d "$(rustc --print sysroot)/lib/rustlib/wasm32-wasip2" ] || { echo "rustup target add wasm32-wasip2" >&2; exit 1; }

# The daemon's WIT deps are committed (wit/deps; `wkg wit fetch` refreshes them).

# A guest is built on its own (each crate is outside the mono workspace) into
# its own target directory: a global cargo target-dir would take the artifact
# elsewhere. Release, so a fixture's bytes do not depend on the profile.
build() {
  (cd "$1" && cargo build --release --target wasm32-wasip2 --target-dir target --quiet)
}

# A crate that vendors the daemon's WIT (a `wit/deps/icanhaz-nocap` holding
# nocap.wit) gets a fresh copy first, so it cannot drift from the daemon. Its
# own packages under wit/deps (an interface it provides) are left alone.
vendor() {
  local f=$1
  [ -f "$f/wit/deps/icanhaz-nocap/nocap.wit" ] || return 0
  rm -rf "$f/wit/deps/icanhaz-nocap" "$f"/wit/deps/wasi-* "$f"/wit/deps/ezco-ezcap-*
  mkdir -p "$f/wit/deps/icanhaz-nocap"
  cp wit/*.wit "$f/wit/deps/icanhaz-nocap/"
  for d in wit/deps/*/; do
    [ -d "$d" ] || continue
    dep=$(basename "$d")
    mkdir -p "$f/wit/deps/$dep"
    cp "$d"/*.wit "$f/wit/deps/$dep/"
  done
}

# The shipped capabilities: one crate per directory. Only the top level is a
# component; a crate nested inside one (annotate's `core`, a plain library
# in the mono workspace) is built as its dependency, not on its own.
for c in capabilities/*/; do
  [ -f "$c/Cargo.toml" ] || continue
  vendor "$c"
  echo "== ${c%/}"
  build "$c"
done

# The fixtures, and the example capabilities (authored the way a user would;
# their artifacts land beside the fixtures for the host and browser tests).
for f in host/fixtures/*/ examples/*/; do
  [ -f "$f/Cargo.toml" ] || continue
  name=$(sed -n 's/^name *= *"\([^"]*\)".*/\1/p' "$f/Cargo.toml" | head -1)
  vendor "$f"
  echo "== ${f%/} ($name)"
  build "$f"
  artifact="$f/target/wasm32-wasip2/release/${name//-/_}.wasm"
  dest="host/fixtures/${name//-/_}.wasm"
  if [ "$check" = 1 ]; then
    cmp -s "$artifact" "$dest" || { echo "$dest is stale: rebuild with scripts/build-wasm.sh and commit it" >&2; exit 1; }
  else
    cp "$artifact" "$dest"
  fi
done
echo "wasm guests built"
