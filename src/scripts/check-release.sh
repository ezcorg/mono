#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# ==============================================================================
# The release builds build, from a clean tree, and leave it clean
# ==============================================================================
#
#   src/scripts/check-release.sh [--allow-dirty] [--no-smoke] [--only <app>]
#                                [--bundles <list> | --no-bundle]
#   src/scripts/check-release.sh --check-bundles <file>
#
# Builds, in release, what a maintainer ships from this repository, each by
# the command the maintainer runs for it (so a step that only works after
# some other command would fail here too):
#
#   the wasm guests  src/apps/icanhaz/scripts/build-wasm.sh (the seven shipped
#                    components `icanhazd` and the tray embed, and the test
#                    fixtures, which a build must rewrite byte for byte)
#   witm             cargo build --release --package witmproxy --bin witm
#   icanhazd, icanhaz
#                    cargo build --release --package icanhaz-host --bin icanhazd --bin icanhaz
#   the tray         pnpm tauri build   (in src/apps/icanhaz/app)
#   eznote           pnpm tauri build   (in src/apps/eznote)
#
# after `pnpm install --frozen-lockfile`. Then (`--smoke`, the default)
# starts each binary once, and last checks the tree: `git status
# --porcelain` (untracked files included, ignored ones not) must be empty.
#
# `--only tray|eznote|witm|icanhaz` builds and smokes that one app (with the
# wasm guests first for `icanhaz` and the tray); the tree check is the same.
#
# It refuses to start on a dirty tree, since "the build dirtied it" cannot
# be told from "it was dirty" otherwise. `--allow-dirty` (for iterating on
# this script or a build) starts anyway; the last check then fails only on
# paths that were not already in `git status` at the start (a build that
# rewrites a file you had already changed is not caught).
#
# Bundles: `tauri build` makes every bundle the app's tauri.conf.json names
# (on Linux: deb, rpm, AppImage), as on the maintainer's host. Where one
# cannot be made (the AppImage step needs /usr/bin/xdg-open and the
# libraries at FHS paths, which a NixOS host has not), `--bundles deb,rpm`
# names the ones to make and `--no-bundle` makes none; both are passed to
# `tauri build` as they are. Neither app's base configuration asks for
# updater artifacts (eznote's release overlay does, with the signing key
# only CI has), so no key is needed here.
#
# Every bundle a `tauri build` reports ("Finished N bundles at:") is
# recorded, and the whole list is checked again at the end, beside the
# tree: each path must exist, be non-empty, and a deb, rpm or AppImage
# must start with that format's magic bytes. A later step that removes an
# earlier step's bundle (the AppImage step clears the shared
# `bundle/appimage/`) fails the gate with the path named.
# `--check-bundles <list>` runs that check alone on a file of paths, one
# per line (src/scripts/test-check-release.sh tests it).
#
# The smoke step, per binary:
#
#   witm      `witm version`;  icanhaz  `icanhaz --help`
#   icanhazd  started on a scratch data directory (free port, no
#             WebTransport, no iroh, consent `deny`) until its ready line,
#             and failed if a shipped component is "not shipped in this build"
#   the tray, eznote
#             started for a few seconds on the display ($DISPLAY, else an
#             Xvfb of its own), with WebKitGTK's software-rendering settings,
#             a window of the process present (xdotool), and no panic on
#             stderr. Each gets a scratch HOME, so neither touches yours
#             (the tray with its own ICANHAZ_DATA_DIR and database key, not
#             your keychain). eznote is single-instance: close a running
#             eznote first, or its smoke finds no window.
#
# No provider key reaches a smoke process (ICANHAZ_*_API_KEY are unset):
# nothing here calls a model.
#
# Needs the dev shell (`dev`, or `nix develop`) or the same tools: cargo with
# wasm32-wasip2 and wasm32-unknown-unknown, pnpm, clang for
# wasm32-unknown-unknown, wasm-bindgen-cli at Cargo.lock's version, Tauri's
# system libraries; for the smoke on a headless host, Xvfb and xdotool. And
# every submodule checked out (`git submodule update --init`).
# Scratch files go under the cargo target directory (`check-release/`).
set -euo pipefail
cd "$(dirname "$0")/../.."

usage() { sed -n '7,9p' "$0" | sed 's/^#   //'; }

allow_dirty=0 smoke=1 only='' check_only=''
bundle_args=()
while [ $# -gt 0 ]; do
  case $1 in
    --allow-dirty) allow_dirty=1 ;;
    --smoke) smoke=1 ;;
    --no-smoke) smoke=0 ;;
    --bundles)
      [ $# -ge 2 ] || { usage >&2; exit 64; }
      bundle_args=(--bundles "$2"); shift ;;
    --no-bundle) bundle_args=(--no-bundle) ;;
    --only)
      case ${2:-} in tray | eznote | witm | icanhaz) only=$2 ;; *) usage >&2; exit 64 ;; esac
      shift ;;
    --check-bundles)
      [ $# -ge 2 ] || { usage >&2; exit 64; }
      check_only=$2; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit 64 ;;
  esac
  shift
done

# ------------------------------------------------------------------------------
# The bundles, as each build reported them
# ------------------------------------------------------------------------------

# A file's bytes at an offset, as lower-case hex with no spaces.
hex_at() { od -An -tx1 -j "$2" -N "$3" "$1" | tr -d ' \n'; }

# What is wrong with one bundle, in a few words; nothing if it is fine. The
# type is told by the magic bytes rather than `file`, which a minimal
# builder may not have: a deb is an ar archive whose first member is
# `debian-binary`; an rpm starts with the lead's ED AB EE DB; an AppImage
# (type 2) is an ELF executable with `AI\x02` in the ELF header's padding.
bundle_problem() {
  local path=$1
  [ -e "$path" ] || { echo "is missing"; return; }
  [ -s "$path" ] || { echo "is empty"; return; }
  case $path in
    *.deb)
      [ "$(hex_at "$path" 0 8)" = 213c617263683e0a ] && [ "$(hex_at "$path" 8 13)" = 64656269616e2d62696e617279 ] ||
        echo "is not a Debian package" ;;
    *.rpm)
      [ "$(hex_at "$path" 0 4)" = edabeedb ] || echo "is not an RPM package" ;;
    *.AppImage)
      [ "$(hex_at "$path" 0 4)" = 7f454c46 ] && [ "$(hex_at "$path" 8 3)" = 414902 ] ||
        echo "is not an AppImage" ;;
  esac
}

# Checks every path in a list (one per line); says each problem with its
# path and fails if there was one.
check_bundles() {
  local list=$1 path problem bad=0 count=0
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    count=$((count + 1))
    problem=$(bundle_problem "$path")
    if [ -n "$problem" ]; then
      echo "check-release: a bundle a build reported $problem at the end: $path" >&2
      bad=1
    fi
  done < "$list"
  [ "$bad" = 0 ] && echo "check-release: the $count bundles the builds reported are all there"
  return "$bad"
}

# The paths under a `tauri build`'s "Finished N bundles at:" (and "N updater
# signatures at:"), one per line: the bundler prints each absolute path
# indented on its own line, an updater artifact with " (updater)" after it,
# and a blank line at the end. Colour codes, if any, are dropped first.
reported_bundles() {
  sed 's/\x1b\[[0-9;]*m//g' "$1" | awk '
    /Finished [0-9]+ (bundles?|updater signatures?) at:/ { grab = 1; next }
    grab && /^[[:space:]]+\// { sub(/^[[:space:]]+/, ""); sub(/ \(updater\)$/, ""); print; next }
    { grab = 0 }'
}

if [ -n "$check_only" ]; then
  check_bundles "$check_only"
  exit
fi

# ------------------------------------------------------------------------------
# The tree, before and after
# ------------------------------------------------------------------------------

# `git status --porcelain` lists modified, staged and untracked paths, and
# leaves out what .gitignore ignores (target/, dist/, node_modules/, ...).
start_status=$(git status --porcelain)
if [ -n "$start_status" ] && [ "$allow_dirty" = 0 ]; then
  echo "check-release: the tree is not clean (commit or stash first, or --allow-dirty):" >&2
  echo "$start_status" >&2
  exit 1
fi

running=()   # the smoke step's processes, while they run
bundle_list= # set once the scratch directory exists
# The end check runs however the script ends: a build that failed halfway
# can have dirtied the tree too, and that is worth seeing beside its error.
# So can it have removed an earlier step's bundle.
finish() {
  local code=$? end_status new
  if [ -n "$bundle_list" ] && [ -s "$bundle_list" ]; then
    check_bundles "$bundle_list" || code=1
  fi
  # What the smoke step started, if it failed halfway.
  [ "${#running[@]}" = 0 ] || kill "${running[@]}" 2> /dev/null || true
  end_status=$(git status --porcelain)
  if [ "$allow_dirty" = 1 ]; then
    new=$(comm -13 <(echo "$start_status" | sort) <(echo "$end_status" | sort) | sed '/^$/d')
  else
    new=$end_status
  fi
  if [ -n "$new" ]; then
    echo "check-release: the build left the tree dirty:" >&2
    echo "$new" >&2
    git --no-pager diff --stat >&2 || true
    code=1
  elif [ "$code" = 0 ]; then
    echo "check-release: all built, every bundle there; the tree is clean"
  fi
  exit "$code"
}
trap finish EXIT

# Submodules: eznote's editor needs the TypeScript ones, witmproxy and
# icanhaz the Rust ones. A missing one fails much later, and less clearly.
if git submodule status | grep -q '^-'; then
  echo "check-release: submodules not checked out: git submodule update --init" >&2
  git submodule status | grep '^-' >&2
  exit 1
fi

target=${CARGO_TARGET_DIR:-target}
case $target in /*) ;; *) target=$PWD/$target ;; esac
scratch=$target/check-release
rm -rf "$scratch"
mkdir -p "$scratch"
bundle_list=$scratch/bundles
: > "$bundle_list"

# Each step's wall time, for the summary at the end.
times=()
step() {
  local name=$1 began=$SECONDS
  shift
  echo "== $name: $*"
  "$@"
  times+=("$(printf '%-22s %4ds' "$name" $((SECONDS - began)))")
}

# ------------------------------------------------------------------------------
# The builds
# ------------------------------------------------------------------------------

# `--only <app>` builds (and smokes) one app, with what it needs first:
# the wasm guests for `icanhaz` (icanhazd and icanhaz) and the tray, which
# embed them; pnpm's install for the two Tauri apps. The tree check at the
# end is the same.
wants() { [ -z "$only" ] || [ "$only" = "$1" ]; }
if wants tray || wants eznote; then step "pnpm install" pnpm install --frozen-lockfile; fi
# First: `icanhazd` and the tray embed what this builds (host/build.rs); a
# daemon built before it ships without its components.
if wants icanhaz || wants tray; then step "wasm guests" src/apps/icanhaz/scripts/build-wasm.sh; fi
if wants witm; then step "witm" cargo build --release --package witmproxy --bin witm; fi
if wants icanhaz; then step "icanhazd, icanhaz" cargo build --release --package icanhaz-host --bin icanhazd --bin icanhaz; fi
# Each app's build, its output kept so the bundles it reports are recorded
# as it reports them (not looked for afterwards, which would miss one that
# was never made or was made somewhere else).
tauri_build() {
  local name=$1 log=$scratch/$1.tauri.log
  (cd "$2" && pnpm tauri build "${bundle_args[@]}") 2>&1 | tee "$log"
  reported_bundles "$log" > "$scratch/$name.bundles"
  if [ ! -s "$scratch/$name.bundles" ] && [ "${bundle_args[*]}" != --no-bundle ]; then
    echo "check-release: $name: tauri build reported no bundles (did its \"Finished\" line change?)" >&2
    exit 1
  fi
  cat "$scratch/$name.bundles" >> "$bundle_list"
}
if wants tray; then step "tray" tauri_build tray src/apps/icanhaz/app; fi
if wants eznote; then step "eznote" tauri_build eznote src/apps/eznote; fi

# ------------------------------------------------------------------------------
# The smoke step
# ------------------------------------------------------------------------------

bin=$target/release
fail() { echo "check-release: smoke: $*" >&2; exit 1; }

# A smoke process's environment: no provider key, whatever the caller had.
quiet_env=(env -u ICANHAZ_ANTHROPIC_API_KEY -u ICANHAZ_OPENAI_API_KEY)

smoke_witm() {
  "${quiet_env[@]}" "$bin/witm" version > "$scratch/witm.out" 2>&1 || { cat "$scratch/witm.out" >&2; fail "witm version failed"; }
  grep -q '^witmproxy ' "$scratch/witm.out" || fail "witm version printed no version"
}
smoke_icanhaz() {
  "${quiet_env[@]}" "$bin/icanhaz" --help > "$scratch/icanhaz.out" 2>&1 || { cat "$scratch/icanhaz.out" >&2; fail "icanhaz --help failed"; }
}

# The daemon on its own data directory, until it says it is ready. The
# warnings are on (they are off by default) because that is where a
# component missing from the binary is said.
smoke_icanhazd() {
  local dir=$scratch/icanhazd pid deadline
  mkdir -p "$dir"
  "${quiet_env[@]}" HOME="$dir" ICANHAZ_DATA_DIR="$dir" ICANHAZ_DB_KEY=check-release-smoke \
    ICANHAZ_WS_BIND=127.0.0.1:0 ICANHAZ_WT_BIND=none ICANHAZ_IROH=0 ICANHAZ_WS_UNIX=none \
    ICANHAZ_CONSENT=deny RUST_LOG=warn \
    "$bin/icanhazd" < /dev/null > "$dir/stdout" 2> "$dir/stderr" &
  pid=$!
  running=("$pid")
  deadline=$((SECONDS + 120))
  until grep -q '^ICANHAZ_READY ' "$dir/stdout"; do
    kill -0 "$pid" 2> /dev/null || { cat "$dir/stderr" >&2; fail "icanhazd exited before it was ready"; }
    [ "$SECONDS" -lt "$deadline" ] || { kill "$pid"; fail "icanhazd not ready in 120 s"; }
    sleep 0.5
  done
  kill "$pid"; wait "$pid" 2> /dev/null || true
  if grep -q 'not shipped in this build' "$dir/stderr"; then
    grep 'not shipped' "$dir/stderr" >&2
    fail "icanhazd lacks a shipped component (was build-wasm.sh run before it?)"
  fi
  echo "icanhazd: $(grep '^ICANHAZ_READY ' "$dir/stdout")"
}

# A display for the two Tauri apps: the caller's, else an Xvfb of our own.
#
# WebKitGTK with no GPU (Xvfb, a VM) aborts on EGL unless it is kept off
# the DMA-BUF renderer and on Mesa's software renderer, with compositing
# off (as src/apps/eznote/scripts/xvfb-run.sh does). The smoke sets these
# on any display, the caller's too: a host's own display can be an Xvfb
# (this repository's VM exports DISPLAY=:1, one), and on a desktop they
# only make a few seconds of drawing slower; what is checked is that the
# app starts, not how it draws.
xvfb_pid=
display_env=(WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1)
# Without a GL driver installed system-wide (NixOS without
# hardware.graphics), libglvnd finds no EGL vendor and WebKit's web
# process aborts ("Could not create default EGL display"): the window
# opens, blank. The store has Mesa all the same.
if [ -z "${__EGL_VENDOR_LIBRARY_FILENAMES:-}" ] && [ ! -d /run/opengl-driver ] && [ -d /nix/store ]; then
  mesa=$(find /nix/store -maxdepth 6 -path '*mesa*' -name 50_mesa.json 2> /dev/null | head -n1 || true)
  [ -z "$mesa" ] || display_env+=(__EGL_VENDOR_LIBRARY_FILENAMES="$mesa")
fi
ensure_display() {
  if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then return; fi
  command -v Xvfb > /dev/null || fail "no display and no Xvfb (run with --no-smoke, or install Xvfb)"
  local n
  for n in $(seq 90 120); do [ -e "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X$n-lock" ] || break; done
  Xvfb ":$n" -screen 0 1440x900x24 -nolisten tcp > "$scratch/xvfb.log" 2>&1 &
  xvfb_pid=$!
  running=("$xvfb_pid")
  local deadline=$((SECONDS + 30))
  until [ -e "/tmp/.X11-unix/X$n" ]; do
    kill -0 "$xvfb_pid" 2> /dev/null || fail "Xvfb :$n did not start ($(cat "$scratch/xvfb.log"))"
    [ "$SECONDS" -lt "$deadline" ] || fail "Xvfb :$n not up in 30 s"
    sleep 0.2
  done
  display_env+=(DISPLAY=":$n")
}

# One Tauri app: up, a window of its own process within the deadline, still
# alive a few seconds after, and no panic on stderr.
smoke_app() {
  local name=$1 exe=$2 home=$scratch/$1 pid deadline
  shift 2
  mkdir -p "$home/.config" "$home/Documents"
  # eznote opens its default vault in the documents directory.
  echo "XDG_DOCUMENTS_DIR=\"$home/Documents\"" > "$home/.config/user-dirs.dirs"
  "${quiet_env[@]}" "${display_env[@]}" HOME="$home" XDG_CONFIG_HOME="$home/.config" \
    XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" "$@" \
    "$exe" < /dev/null > "$home/stdout" 2> "$home/stderr" &
  pid=$!
  running=("$pid" ${xvfb_pid:+"$xvfb_pid"})
  deadline=$((SECONDS + 60))
  if command -v xdotool > /dev/null; then
    until [ -n "$("${quiet_env[@]}" "${display_env[@]}" xdotool search --onlyvisible --pid "$pid" 2> /dev/null)" ]; do
      kill -0 "$pid" 2> /dev/null || { tail -20 "$home/stderr" >&2; fail "$name exited before its window showed"; }
      [ "$SECONDS" -lt "$deadline" ] || { kill "$pid"; fail "$name showed no window in 60 s"; }
      sleep 0.5
    done
    echo "$name: window up"
  else
    echo "$name: no xdotool, so the window is not looked for; checking the process alone"
  fi
  local alive_until=$((SECONDS + 5))
  while [ "$SECONDS" -lt "$alive_until" ]; do
    kill -0 "$pid" 2> /dev/null || { tail -20 "$home/stderr" >&2; fail "$name exited"; }
    sleep 0.5
  done
  kill "$pid"; wait "$pid" 2> /dev/null || true
  # A panic in the app, or WebKit's web process aborting (the window then
  # stays up, blank, so the checks above pass).
  if grep -qE 'panicked at|Aborting' "$home/stderr"; then
    grep -E -A5 'panicked at|Aborting' "$home/stderr" >&2
    fail "$name panicked, or its web view aborted"
  fi
}

if [ "$smoke" = 1 ]; then
  if wants witm; then step "smoke: witm" smoke_witm; fi
  if wants icanhaz; then
    step "smoke: icanhaz" smoke_icanhaz
    step "smoke: icanhazd" smoke_icanhazd
  fi
  if wants tray || wants eznote; then ensure_display; fi
  if wants tray; then
    step "smoke: tray" smoke_app tray "$bin/icanhaz-app" \
      ICANHAZ_DATA_DIR="$scratch/tray/data" ICANHAZ_DB_KEY=check-release-smoke \
      ICANHAZ_WS_BIND=127.0.0.1:0 ICANHAZ_WT_BIND=127.0.0.1:0 ICANHAZ_IROH=0 ICANHAZ_WS_UNIX=none
  fi
  if wants eznote; then step "smoke: eznote" smoke_app eznote "$bin/eznote"; fi
  [ -z "$xvfb_pid" ] || kill "$xvfb_pid"
  running=()
fi

echo "== wall times"
printf '  %s\n' "${times[@]}"
