#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Measure eznote's scrolling in the web view it runs in (m8 D3,
# docs/scrolling.md): a long note (twenty code fences, images, lists, a
# table) scrolled by real wheel events (xdotool's buttons 4/5: X11 only),
# then a pane's edge dragged, and the page's own count of each printed as
# a table: frames (rAF deltas), the main thread's lateness, the time in
# scroll and wheel listeners, and every such listener with whether it is
# passive.
#
#   scripts/measure-scroll.sh <eznote binary> [--software] [--no-compositing] [--css RULES]
#
# --css RULES: style added to the page for this run (EZNOTE_MEASURE_CSS):
# the same scroll with one thing taken away, to see what it costs.
# --software: Mesa's software GL and no DMA-BUF renderer (what a machine
# without a GPU, this repository's VM, needs; scripts/xvfb-run.sh's).
# --no-compositing: WEBKIT_DISABLE_COMPOSITING_MODE=1 (WebKit's
# non-accelerated path: every scrolled frame repainted on the CPU).
# --compare [PX]: instead, one table over one distance (3,000 px unless
# given): the wheel with WebKit's smooth scrolling on, the wheel with it
# off, and the pane's scrollbar dragged, each in a fresh app, each run
# ended when the pane has scrolled PX (EZNOTE_MEASURE_PX), with per-frame
# and per-1,000-px figures. This is the one command to run on a desktop
# (X11: xdotool sends the wheel and the drag; on Wayland, run it in an
# X11 session or under Xwayland with GDK_BACKEND=x11).
# The note is in a scratch HOME under tmp/; nothing of yours is read.
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: measure-scroll.sh <eznote binary> [--software] [--no-compositing]" >&2
  exit 64
fi
bin=$(realpath "$1")
shift
here=$(cd "$(dirname "$0")/.." && pwd)
env_extra=()
css=
compare=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --compare)
      compare=3000
      if [ "${2:-}" != "" ] && [ "${2#-}" = "$2" ]; then compare=$2; shift; fi
      ;;
    --software) env_extra+=(WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1) ;;
    --no-compositing) env_extra+=(WEBKIT_DISABLE_COMPOSITING_MODE=1) ;;
    --css) css=$2; shift ;;
    *) echo "measure-scroll.sh: unknown option $1" >&2; exit 64 ;;
  esac
  shift
done
command -v xdotool >/dev/null || { echo "measure-scroll.sh: needs xdotool (and an X11 display)" >&2; exit 69; }
: "${DISPLAY:?measure-scroll.sh: needs an X11 display (DISPLAY)}"
if printf '%s\n' "${env_extra[@]}" | grep -q LIBGL_ALWAYS_SOFTWARE && [ -z "${__EGL_VENDOR_LIBRARY_FILENAMES:-}" ] && [ ! -d /run/opengl-driver ] && [ -d /nix/store ]; then
  mesa=$(find /nix/store -maxdepth 6 -path '*mesa*' -name 50_mesa.json 2>/dev/null | head -n1 || true)
  [ -z "$mesa" ] || env_extra+=(__EGL_VENDOR_LIBRARY_FILENAMES="$mesa")
fi

home=$here/tmp/measure-scroll
rm -rf "$home"
mkdir -p "$home/Documents/eznote" "$home/.config"
echo "XDG_DOCUMENTS_DIR=\"\$HOME/Documents\"" >"$home/.config/user-dirs.dirs"
note=$home/Documents/eznote/long-note.md
{
  echo "# A long note"
  for i in $(seq 1 20); do
    printf '\n## Section %s\n\n' "$i"
    for _ in 1 2 3; do printf 'A paragraph of prose that wraps over a line or two, with **bold**, *italic* and a [[link]]. '; done
    printf '\n\n- an item\n- another item\n  - nested\n\n'
    # shellcheck disable=SC2016 # backticks are the note's text
    printf '```ts\nexport function f%s(x: number): number {\n  const y = x * %s\n  return y + 1\n}\n```\n' "$i" "$i"
    if [ $((i % 4)) -eq 0 ]; then printf '\n![an image](attachments/picture.svg)\n'; fi
    if [ $((i % 5)) -eq 0 ]; then printf '\n| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n'; fi
  done
} >"$note"
mkdir -p "$home/Documents/eznote/attachments"
printf '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="240"><rect width="600" height="240" fill="#8ab"/></svg>\n' >"$home/Documents/eznote/attachments/picture.svg"

log=$home/run.log
pid=
trap 'kill "$pid" 2>/dev/null || true' EXIT
# The app on the note, its window found and drawn; extra environment as
# arguments (`VAR=value`).
launch() {
  : >"$log"
  env HOME="$home" EZNOTE_MEASURE=scroll EZNOTE_MEASURE_CSS="$css" "${env_extra[@]}" "$@" "$bin" "$note" >"$log" 2>&1 &
  pid=$!
  # The page's window: the process's largest.
  win=
  for _ in $(seq 300); do
    for w in $(xdotool search --pid "$pid" 2>/dev/null); do
      eval "$(xdotool getwindowgeometry --shell "$w")"
      [ "$WIDTH" -gt 200 ] && win=$w
    done
    [ -n "$win" ] && break
    sleep 0.1
  done
  [ -n "$win" ] || { echo "measure-scroll.sh: no window (see $log)" >&2; exit 1; }
  # The note drawn: its fences take a moment.
  sleep 5
  eval "$(xdotool getwindowgeometry --shell "$win")"
}
stop() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}

reports() { grep -c '^eznote: measure:' "$log" || true; }
await_report() {
  local want=$1
  for _ in $(seq 200); do
    [ "$(reports)" -ge "$want" ] && return 0
    sleep 0.1
  done
  echo "measure-scroll.sh: no report (see $log)" >&2
  exit 1
}

if [ -n "$compare" ]; then
  command -v jq >/dev/null || { echo "measure-scroll.sh: --compare needs jq" >&2; exit 69; }
  echo "eznote over ${compare} px, ${env_extra[*]:-no WebKit settings}"
  printf '%-22s %7s %7s %7s %10s %16s %14s %16s\n' run px frames scrolls "scrolls/kpx" "main med/p90 ms" "main ms/kpx" "handlers ms/kpx"
  row() {
    local name=$1 line
    line=$(grep -m1 '^eznote: measure:' "$log" | sed 's/^eznote: measure: //')
    # Per frame: the main thread's lateness; per 1,000 px: the scroll
    # events, the lateness summed (median times frames), the handlers.
    jq -r --arg name "$name" '
      (if .scrolledPx == 0 then 1 else (.scrolledPx | fabs) end) as $px |
      [$name, .scrolledPx, .frames.n, .scrollEvents,
       ((.scrollEvents * 1000 / $px) | floor),
       "\(.mainThreadLateness.median)/\(.mainThreadLateness.p90)",
       ((.mainThreadLateness.median * .frames.n * 1000 / $px) | floor),
       ((.scrollAndWheelHandlersMs * 1000 / $px * 10 | floor) / 10)] | @tsv' <<<"$line" |
      while IFS=$'\t' read -r a b c d e f g h; do printf '%-22s %7s %7s %7s %10s %16s %14s %16s\n' "$a" "$b" "$c" "$d" "$e" "$f" "$g" "$h"; done
  }
  # The wheel until the distance is reached (a report comes), 16 ms apart.
  wheel_run() {
    xdotool mousemove --window "$win" $((WIDTH / 2 + 100)) $((HEIGHT / 2))
    for _ in $(seq 60); do
      [ "$(reports)" -ge 1 ] && return 0
      xdotool click --repeat 10 --delay 16 5
    done
    await_report 1
  }
  for smooth in 1 0; do
    launch EZNOTE_MEASURE_PX="$compare" EZNOTE_WEBKIT_SMOOTH_SCROLLING=$smooth
    wheel_run
    row "wheel, smooth $([ "$smooth" = 1 ] && echo on || echo off)"
    stop
  done
  # The pane's scrollbar: its thumb at the top of the pane's right edge
  # (under the title row), dragged down in 16 ms steps until the distance.
  launch EZNOTE_MEASURE_PX="$compare"
  xdotool mousemove --window "$win" $((WIDTH - 8)) 48 mousedown 1
  for step in $(seq 1 400); do
    [ "$(reports)" -ge 1 ] && break
    xdotool mousemove --window "$win" $((WIDTH - 8)) $((48 + step * 2))
    sleep 0.016
  done
  xdotool mouseup 1
  await_report 1
  row "scrollbar dragged"
  stop
  exit 0
fi

launch
# 1. The wheel: 60 notches down over the note, one each 16 ms (a fast
#    flick's rate), with the pointer over the note's middle.
xdotool mousemove --window "$win" $((WIDTH / 2 + 100)) $((HEIGHT / 2))
xdotool click --repeat 60 --delay 16 5
await_report 1

# 2. A pane's edge dragged: a split (Ctrl+\), its handle dragged 200px
#    and back over the same time.
xdotool key --window "$win" ctrl+backslash
sleep 2
xdotool mousemove --window "$win" $((WIDTH / 2)) $((HEIGHT / 2)) mousedown 1
for step in $(seq 1 30); do
  xdotool mousemove --window "$win" $((WIDTH / 2 - step * 7)) $((HEIGHT / 2))
  sleep 0.016
done
for step in $(seq 30 -1 1); do
  xdotool mousemove --window "$win" $((WIDTH / 2 - step * 7)) $((HEIGHT / 2))
  sleep 0.016
done
xdotool mouseup 1
await_report 2

# The table: per run, what was measured (frames and the main thread's
# lateness in ms: median / 90th percentile / most), then the listeners.
echo "eznote, ${env_extra[*]:-no WebKit settings}${css:+, with: $css}"
printf '%-6s %8s %8s %8s %8s %18s %22s %12s\n' what wheels scrolls px frames "frame ms med/p90/max" "main thread med/p90/max" "handlers ms"
grep '^eznote: measure:' "$log" | sed 's/^eznote: measure: //' | while read -r line; do
  if command -v jq >/dev/null; then
    jq -r '[.what, .wheelEvents, .scrollEvents, .scrolledPx, .frames.n, "\(.frames.median)/\(.frames.p90)/\(.frames.max)", "\(.mainThreadLateness.median)/\(.mainThreadLateness.p90)/\(.mainThreadLateness.max)", .scrollAndWheelHandlersMs] | @tsv' <<<"$line" |
      while IFS=$'\t' read -r a b c d e f g h; do printf '%-6s %8s %8s %8s %8s %18s %22s %12s\n' "$a" "$b" "$c" "$d" "$e" "$f" "$g" "$h"; done
  else
    printf '%s\n' "$line"
  fi
done
first=$(grep -m1 '^eznote: measure:' "$log" | sed 's/^eznote: measure: //')
if command -v jq >/dev/null; then
  echo "scroll, wheel and touchmove listeners (count, kind):"
  jq -r '.listeners[]' <<<"$first" | sort | uniq -c | sort -rn
fi
