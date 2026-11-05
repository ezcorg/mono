#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Starts Playwright's own download of a browser (`playwright install chromium
# firefox`) on a NixOS host, for the editor's browser suites and scenarios:
#
#   CHROMIUM_BIN=src/scripts/pw-chromium.sh FIREFOX_BIN=src/scripts/pw-firefox.sh \
#     pnpm --dir src/typescript/markdown-editor scenarios ...
#
# or directly `pw-browser.sh chromium|firefox [browser args]`. Run it inside
# the workspace dev shell (`nix develop`): the downloads are linked for a
# conventional Linux, so they run through nix-ld, and the libraries they load
# beyond nix-ld's default set come from the shell's PLAYWRIGHT_NIX_LD_LIBRARY_PATH
# (flake.nix, `playwrightLibs`: store paths resolved from the locked nixpkgs,
# none named here). On a distribution with its own loader nix-ld is not in
# play and the variable is ignored.
set -euo pipefail

engine="${1:?usage: pw-browser.sh chromium|firefox [browser args]}"
shift
case "$engine" in
  chromium|firefox) ;;
  *) echo "pw-browser.sh: unknown engine $engine (chromium or firefox)" >&2; exit 64 ;;
esac

if [[ -z "${PLAYWRIGHT_NIX_LD_LIBRARY_PATH:-}" ]]; then
  echo "pw-browser.sh: PLAYWRIGHT_NIX_LD_LIBRARY_PATH is unset; run inside the dev shell (nix develop)" >&2
  exit 78
fi

# The binary Playwright itself would start: the editor's `playwright`
# package knows its browsers' revision and where `playwright install` put
# them (PLAYWRIGHT_BROWSERS_PATH, or ~/.cache/ms-playwright).
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
package="$here/../typescript/markdown-editor/package.json"
bin="$(node -e 'const pw = require("node:module").createRequire(process.argv[1])("playwright"); console.log(pw[process.argv[2]].executablePath())' "$package" "$engine")"
if [[ ! -x "$bin" ]]; then
  echo "pw-browser.sh: no $engine at $bin; run \`pnpm --dir src/typescript/markdown-editor exec playwright install $engine\`" >&2
  exit 78
fi

# The login environment's LD_LIBRARY_PATH may carry libraries built against
# a newer glibc than the one nix-ld loads the browser with (this VM's alsa
# did): the browser gets nix-ld's set alone. nix-ld's own default directory
# is kept first, as nix-ld would use it when the variable is unset.
unset LD_LIBRARY_PATH
export NIX_LD_LIBRARY_PATH="${NIX_LD_LIBRARY_PATH:-/run/current-system/sw/share/nix-ld/lib}:$PLAYWRIGHT_NIX_LD_LIBRARY_PATH"
exec "$bin" "$@"
