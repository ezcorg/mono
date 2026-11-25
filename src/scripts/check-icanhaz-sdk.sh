#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The editor on one host (docs/agent-2026-11-13/sdk.md), checked at home:
# the SDK that chooses the host (over fakes, then against a real `icanhazd`
# in a temporary home with the echo model), eznote's link to the daemon
# (the same, from Rust), the editor's refusal of a mix, and that icanhaz
# names no application in its source. Never the real model: every daemon
# these start has the provider's key taken out of its environment.
#
# Needs the dev shell (cargo, node, pnpm), a Chromium for the editor's one
# browser file (CHROMIUM_BIN), and `pnpm install` done. LINT=0 skips the
# lint-only steps.
set -euo pipefail
cd "$(dirname "$0")/../.."
LINT=${LINT:-1}

# icanhaz names neither eznote nor any other application: an application
# is a name a program registers, never one the daemon's source knows. Held
# on source files (prose and build files may say what is built beside
# them); the tray's Cargo.toml and the web client's vite config name the
# sibling app whose build they share, as they did before this check.
if named=$(grep -rIl --include='*.rs' --include='*.ts' --include='*.tsx' --include='*.wit' --include='*.mjs' \
  --exclude-dir=node_modules --exclude-dir=target --exclude-dir=dist --exclude=vite.config.ts \
  -i 'eznote' src/apps/icanhaz); then
  echo "check-icanhaz-sdk: icanhaz's source names an application (eznote):" >&2
  echo "$named" >&2
  exit 1
fi

if [ "$LINT" = 1 ]; then
  cargo fmt --package eznote --package icanhaz-client --check
  # eznote links the client without its `iroh` feature and no CEL runtime.
  cargo clippy --package eznote --all-targets -- -D warnings
  cargo clippy --package icanhaz-client --all-targets -- -D warnings
  if cargo tree --package eznote --edges normal 2> /dev/null | grep -Eq '\b(cel-cxx|icanhaz-host|icanhaz-broker|wasmtime)\b'; then
    echo "check-icanhaz-sdk: eznote links more of icanhaz than its client" >&2
    exit 1
  fi
  (cd src/typescript/icanhaz-sdk && pnpm typecheck)
  (cd src/apps/icanhaz/web && pnpm typecheck)
  (cd src/apps/eznote && pnpm exec tsc --noEmit -p tsconfig.json)
fi

# A real daemon for the tests below: the shipped components first (the
# daemon embeds them), then the daemon and its command line, built with the
# whole icanhaz set so cel-cpp is not rebuilt for a narrower one.
src/apps/icanhaz/scripts/build-wasm.sh
cargo build --package icanhaz-host --package icanhaz-broker --package ezcap --package annotate-core --package icanhaz-client --bins
# eznote's link as a program of its own (`examples/icanhaz-link.rs`): what
# lets the SDK's tests run eznote's real path against that daemon.
cargo build --package eznote --example icanhaz-link

# The SDK: the chooser and the relay over fakes, then the host against the
# daemon, on a page's route (no daemon, consent given, denied, revoked,
# killed, started again) and on eznote's own (`auto` with the notes'
# folder: served, passed over, refused, a socket that never answers,
# the daemon started again under the window).
(cd src/typescript/icanhaz-sdk && pnpm test && env -u ICANHAZ_ANTHROPIC_API_KEY pnpm test:daemon)

# eznote's link: the probe, the session and its three refusals, grants
# held and found again, the pipe's filter.
env -u ICANHAZ_ANTHROPIC_API_KEY cargo test --package eznote --lib icanhaz

# The editor: one host, and a mix refused (its browser suite's one file).
(cd src/typescript/markdown-editor && pnpm exec vitest run src/lib/editor/host.test.ts)
