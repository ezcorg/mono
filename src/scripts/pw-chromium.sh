#!/usr/bin/env bash
# Playwright's Chromium on a NixOS host, for CHROMIUM_BIN (see pw-browser.sh).
exec "$(dirname "${BASH_SOURCE[0]}")/pw-browser.sh" chromium "$@"
