#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The built `witm`, `icanhazd` and `icanhaz`, as an install has them: copied out of the
# repository and run in a mount namespace where the repository (and the worktree this runs from, if it is one) is an
# empty tmpfs, with `HOME` and every data directory in a temporary directory and no provider key in the environment.
# Nothing they do may need the source tree (docs/agent-2026-11-13/modes.md, "The shipped components travel with the
# binary"):
#
#   1. `icanhazd` registers every shipped capability component, and `icanhaz annotate` answers under `echo`;
#   2. `witm run`, no icanhaz flag, no user's daemon: `auto` resolves to a child, which registers the annotator;
#   3. `witm run` with neither a daemon nor an `icanhazd` in reach: it starts, and says so once.
#
# Needs root (or an unprivileged user namespace) for `unshare --mount`; without one it fails, unless
# CHECK_PACKAGED_ALLOW_SKIP=1 lets it say it skipped and succeed. About ten seconds. Builds nothing: run after
# `cargo build --package witmproxy --bin witm` and `cargo build --package icanhaz-host --bin icanhazd --bin icanhaz`
# (check-witmproxy.sh does both); PROFILE=release takes target/release instead. `strace` is not in the dev shell, so
# the hidden trees are the proof: a read of the source tree finds nothing there.
set -euo pipefail

# ==============================================================================
# Outside: the copies, then the namespace
# ==============================================================================

if [ "${CHECK_PACKAGED_INSIDE:-}" != 1 ]; then
  here=$(cd "$(dirname "$0")/../.." && pwd -P)
  profile=${PROFILE:-debug}
  # The repository the worktree belongs to, which also holds the shared target directory.
  common=$(cd "$here" && cd "$(git rev-parse --git-common-dir)/.." && pwd -P)
  target=$(cd "$here/target/$profile" && pwd -P)
  for bin in witm icanhazd icanhaz; do
    [ -x "$target/$bin" ] || { echo "check-packaged: $target/$bin is not built" >&2; exit 1; }
  done
  # The copies are made in the repository's tmp/ (AGENTS.md), which the namespace then hides; inside, they are
  # copied once more onto a tmpfs mounted over the namespace's own /tmp, outside every hidden tree. That tmpfs is
  # private to the namespace: the machine's /tmp is neither read nor written, and the homes on it go with the
  # namespace whichever way it ends.
  mkdir -p "$here/tmp"
  scratch=$(mktemp -d "$here/tmp/check-packaged.XXXXXX")
  trap 'rm -rf "$scratch"' EXIT
  mkdir -p "$scratch/bin" "$scratch/alone"
  cp "$target/witm" "$target/icanhazd" "$target/icanhaz" "$scratch/bin/"
  cp "$target/witm" "$scratch/alone/"   # step 3: a witm with no icanhazd beside it
  cp "$0" "$scratch/check-packaged.sh"
  # Into the namespace: the repository and the worktree hidden, this script carried along in the scratch directory.
  # As root a mount namespace is enough; otherwise a user namespace that maps this user to root inside it, where the
  # kernel allows one (some distributions do not, for unprivileged users).
  ns=(unshare --mount --propagation private)
  if [ "$(id -u)" != 0 ]; then ns+=(--map-root-user); fi
  if ! "${ns[@]}" true 2> /dev/null; then
    echo "check-packaged: no mount namespace here (it needs root or unprivileged user namespaces)" >&2
    if [ "${CHECK_PACKAGED_ALLOW_SKIP:-}" = 1 ]; then
      echo "check-packaged: skipped (CHECK_PACKAGED_ALLOW_SKIP=1)" >&2
      exit 0
    fi
    exit 1
  fi
  # shellcheck disable=SC2016 # expanded inside the namespace
  "${ns[@]}" env CHECK_PACKAGED_INSIDE=1 CHECK_PACKAGED_HIDE="$here $common" bash -c \
    'mount -t tmpfs none /tmp && mkdir /tmp/check-packaged && cp -a "$1"/. /tmp/check-packaged/ &&
     CHECK_PACKAGED_SCRATCH=/tmp/check-packaged exec bash /tmp/check-packaged/check-packaged.sh' \
    check-packaged "$scratch"
  exit
fi

# ==============================================================================
# Inside the namespace
# ==============================================================================

# shellcheck disable=SC2086 # two paths, split on purpose
for tree in $CHECK_PACKAGED_HIDE; do
  mount -t tmpfs none "$tree"
done
for tree in $CHECK_PACKAGED_HIDE; do
  [ -z "$(ls -A "$tree")" ] || { echo "check-packaged: $tree is not hidden" >&2; exit 1; }
done
# The binaries, copied before the trees were hidden, on the namespace's own /tmp.
scratch=$CHECK_PACKAGED_SCRATCH
bin=$scratch/bin
fail() { echo "check-packaged: $*" >&2; exit 1; }
# Whatever ends this script (a failed step, a signal, the end), the daemons it started go with it: a `witm` or an
# `icanhazd` left running would keep the namespace, and its tmpfs, alive.
started=()
stop_started() {
  local pid
  for pid in "${started[@]}"; do kill "$pid" 2> /dev/null || true; done
  for pid in "${started[@]}"; do wait "$pid" 2> /dev/null || true; done
  rm -rf "$scratch"/home*
}
trap stop_started EXIT
trap 'exit 1' INT TERM HUP
# Wait (at most 60 s: a loaded machine) for a file to exist, or for a pattern in a log.
wait_for() {
  local what=$1 test=$2 i
  for i in $(seq 600); do
    if eval "$test"; then return 0; fi
    sleep 0.1
  done
  fail "$what did not happen within 60 s (tried $i times)"
}
# A clean environment: the dev shell's PATH for the dynamic loader's sake (the libraries are in /nix/store), no
# provider key, nothing of the caller's icanhaz or witm settings.
clean() {
  env -i PATH="$1" HOME="$2" WITM_USER=1 UPDATE_CLI_UPDATE_WARNING=false UPDATE_AUTO_UPDATE=false \
    RUST_LOG=info NO_COLOR=1 "${@:3}"
}
# `clean` for a daemon started with `&`: the background subshell becomes the daemon (`exec`), so `$!` is the
# daemon's pid and `kill` reaches it. With `clean &`, `$!` was a subshell that the kill ended, leaving the daemon
# running.
clean_daemon() { exec env -i PATH="$1" HOME="$2" WITM_USER=1 UPDATE_CLI_UPDATE_WARNING=false \
  UPDATE_AUTO_UPDATE=false RUST_LOG=info NO_COLOR=1 "${@:3}"; }
# A log without colour codes, whatever the logger chose.
plain() { sed 's/\x1b\[[0-9;]*m//g' "$@"; }
base_path=/run/current-system/sw/bin

# 1. icanhazd alone, in a home of its own.
home1=$(mktemp -d "$scratch/home1.XXXXXX")
clean_daemon "$base_path" "$home1" ICANHAZ_ECHO=1 ICANHAZ_CONSENT=auto ICANHAZ_DB_KEY=packaged ICANHAZ_WS_BIND=none \
  ICANHAZ_WT_BIND=none ICANHAZ_IROH=0 "$bin/icanhazd" > "$home1/icanhazd.out" 2> "$home1/icanhazd.err" &
daemon=$!
started+=("$daemon")
wait_for "icanhazd's socket" "[ -S '$home1/.icanhaz/icanhazd.sock' ]"
for name in filesystem process terminal watch workspace inference; do
  wait_for "the $name component's registration" \
    "plain '$home1/icanhazd.err' | grep -q 'shipped capability registered.*$name'"
done
wait_for "the annotate component's registration" "plain '$home1/icanhazd.err' | grep -q 'annotate registered'"
if grep -q 'not shipped in this build\|not readable' "$home1/icanhazd.err"; then
  fail "a shipped component is missing: $(grep 'not shipped\|not readable' "$home1/icanhazd.err")"
fi
clean "$base_path" "$home1" "$bin/icanhaz" capability configure annotate default model=echo \
  || fail "icanhaz capability configure annotate failed"
answer=$(clean "$base_path" "$home1" "$bin/icanhaz" annotate --url https://example.com/a --title 'A packaged title') \
  || fail "icanhaz annotate failed"
[ -n "$answer" ] || fail "icanhaz annotate answered nothing"
echo "check-packaged 1: icanhazd registered all seven components; icanhaz annotate answered: $answer"
kill "$daemon"
wait "$daemon" || true

# 2. witm run, no icanhaz flag and no user's daemon (another home): `auto` starts the icanhazd beside it.
home2=$(mktemp -d "$scratch/home2.XXXXXX")
clean_daemon "$base_path" "$home2" "$bin/witm" run --proxy-bind-addr 127.0.0.1:0 --web-bind-addr 127.0.0.1:0 \
  > "$home2/witm.out" 2> "$home2/witm.err" &
witm=$!
started+=("$witm")
wait_for "witm's start" "[ -f '$home2/.local/state/witmproxy/services.json' ]"
plain "$home2/witm.err" "$home2/witm.out" | grep -q 'auto resolved to a child' \
  || fail "witm did not resolve to a child:$(tail -20 "$home2/witm.err")"
wait_for "the child's annotator" "plain '$home2/witm.err' '$home2/witm.out' | grep -q 'annotate registered'"
echo "check-packaged 2: witm run resolved to a child that serves the annotator"
kill "$witm"
wait "$witm" || true

# 3. witm run with no daemon and no icanhazd in reach (not beside it, not on PATH).
home3=$(mktemp -d "$scratch/home3.XXXXXX")
clean_daemon "$base_path" "$home3" "$scratch/alone/witm" run --proxy-bind-addr 127.0.0.1:0 --web-bind-addr 127.0.0.1:0 \
  > "$home3/witm.out" 2> "$home3/witm.err" &
witm=$!
started+=("$witm")
wait_for "witm's start" "[ -f '$home3/.local/state/witmproxy/services.json' ]"
said=$(plain "$home3/witm.err" "$home3/witm.out" | grep -c 'icanhaz: none' || true)
[ "$said" = 1 ] || fail "witm said 'icanhaz: none' $said times, not once"
echo "check-packaged 3: witm run started without icanhaz and said so once"
kill "$witm"
wait "$witm" || true
echo "check-packaged: ok"
