#!/usr/bin/env bash
# Playwright's Firefox on a NixOS host, for FIREFOX_BIN (see pw-browser.sh).
exec "$(dirname "${BASH_SOURCE[0]}")/pw-browser.sh" firefox "$@"
