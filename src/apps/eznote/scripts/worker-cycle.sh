#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# One start/stop cycle of the TypeScript worker in a running eznote on :1:
# a ```ts fence typed under the first paragraph, then deleted; prints the
# web process's PSS while it runs and after it stopped (m5-eznote-2.md).
#
#   scripts/worker-cycle.sh
#
# The window must show a note whose first paragraph's end is at (563, 233)
# on the screen: eznote's window at its default size at the top left of
# Xvfb's screen, the note `# One fence`, a blank line, `A paragraph before
# the fence.` (the measurement's `fence.md`, with its fence deleted). The
# sleeps let the server load and the web process settle: a measurement,
# not a test.
set -euo pipefail
export DISPLAY=:1
app=$(pgrep -n -x eznote)
web=$(pgrep -P "$app" | tail -1)
has_worker() { grep -q "WebCore: Worker" /proc/"$web"/task/*/comm 2>/dev/null; }
pss() { awk '$1 == "Pss:" { printf "%.1f", $2 / 1024 }' /proc/"$web"/smaps_rollup; }
xdotool mousemove 563 233 click 1 key End Return
xdotool type --delay 30 '```'
xdotool type --delay 30 'ts'
xdotool key Return Return
xdotool type --delay 30 'let n = 1'
until has_worker; do sleep 1; done
sleep 20
running=$(pss)
xdotool mousemove 563 233 click 1 key ctrl+shift+End BackSpace
while has_worker; do sleep 1; done
sleep 20
echo "running $running stopped $(pss)"
