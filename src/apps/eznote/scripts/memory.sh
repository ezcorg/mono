#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The memory of a running eznote, process by process (Linux).
#
#   scripts/memory.sh [<pid>]
#
# <pid> is the eznote process (default: the newest process named `eznote`).
# Prints every process in its tree (the Tauri main process, WebKitGTK's
# web and network processes, the terminal's shells) with RSS and PSS in
# MiB, then the totals. PSS (proportional set size: each shared page
# divided among the processes that map it) is the number that adds up;
# RSS counts a shared library once per process. Both come from
# /proc/<pid>/smaps_rollup, which needs the same user (or root).
set -euo pipefail

root="${1:-$(pgrep -n -x eznote || true)}"
if [ -z "$root" ]; then
  echo "memory.sh: no eznote process running (pass its pid)" >&2
  exit 1
fi

# The tree under $root, breadth first, from ps's parent column (no pstree
# on every machine).
tree() {
  local queue=("$1") pid
  while [ "${#queue[@]}" -gt 0 ]; do
    pid="${queue[0]}"
    queue=("${queue[@]:1}")
    echo "$pid"
    # shellcheck disable=SC2207 # pids are single words
    queue+=($(ps -o pid= --ppid "$pid" || true))
  done
}

kib() { awk -v k="$1" '$1 == k":" { print $2; found = 1 } END { if (!found) print 0 }' "/proc/$2/smaps_rollup" 2>/dev/null || echo 0; }

total_rss=0
total_pss=0
printf '%8s %8s %9s %9s  %s\n' PID PPID RSS_MiB PSS_MiB COMMAND
for pid in $(tree "$root"); do
  [ -r "/proc/$pid/smaps_rollup" ] || continue
  rss=$(kib Rss "$pid")
  pss=$(kib Pss "$pid")
  total_rss=$((total_rss + rss))
  total_pss=$((total_pss + pss))
  ppid=$(ps -o ppid= -p "$pid" | tr -d ' ')
  cmd=$(ps -o args= -p "$pid" | cut -c1-90)
  awk -v p="$pid" -v pp="$ppid" -v r="$rss" -v s="$pss" -v c="$cmd" \
    'BEGIN { printf "%8s %8s %9.1f %9.1f  %s\n", p, pp, r / 1024, s / 1024, c }'
done
awk -v r="$total_rss" -v s="$total_pss" \
  'BEGIN { printf "%8s %8s %9.1f %9.1f  %s\n", "", "", r / 1024, s / 1024, "total (RSS counts shared pages in each process; PSS divides them)" }'
