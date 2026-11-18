#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The tray app's own checks (src/apps/icanhaz/app), which no other gate runs:
# the window's TypeScript and its DOM tests (vitest over jsdom, Tauri's
# `invoke` mocked: `src/App.test.tsx`), then formatting, clippy and the unit tests of its
# crate (`icanhaz-app`). The daemon it embeds is check-icanhaz.sh's; the
# release build, with a smoke start, is `check-release.sh --only tray`.
#
#   src/scripts/check-tray.sh
#
# The crate is built on its own, not in check-icanhaz.sh's package set: its
# Tauri dependencies unify other features into the shared crates, so adding
# it there would rebuild that set (cel-cpp included) for every icanhaz gate.
set -euo pipefail
cd "$(dirname "$0")/../.."
(cd src/apps/icanhaz/app && pnpm typecheck && pnpm test)
cargo fmt --package icanhaz-app --check
cargo clippy --package icanhaz-app --all-targets -- -D warnings
cargo test --package icanhaz-app
