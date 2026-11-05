#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Playwright's Chromium on a NixOS host, for CHROMIUM_BIN (see pw-browser.sh).
exec "$(dirname "${BASH_SOURCE[0]}")/pw-browser.sh" chromium "$@"
