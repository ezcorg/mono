#!/usr/bin/env bash
# The live run of mission 7's notice: the YouTube plugin through witmproxy
# and the daemon it starts by default, with each "the filter is off" reason
# provoked in turn and a screenshot of the page each time. Everything it
# writes is under one directory (default tmp/live7), with a home of its own.
#
# Usage, from the repository root, inside the dev shell, after the builds
# `run.sh` names (or with LIVE_BIN naming a directory that holds `witm`,
# `icanhazd`, `icanhaz` and the signed plugin):
#
#   ICANHAZ_ANTHROPIC_API_KEY=... docs/agent-2026-11-13/live/notice.sh up
#   docs/agent-2026-11-13/live/notice.sh look "<query>" <name> [--reload]
#   docs/agent-2026-11-13/live/notice.sh grants | cap <n> | model <name> |
#        budget | revoke | stop-daemon | down
#
# The fresh install is the brief's: `witm plugin add` first, on an empty
# data directory, then `witm run`, no login and no flag for icanhaz (`auto`
# finds no daemon of the user's and starts a child).
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
LIVE="${LIVE_DIR:-$ROOT/tmp/live7}"
BIN="${LIVE_BIN:-$ROOT/target/debug}"
PLUGIN="${LIVE_PLUGIN:-$BIN/witmproxy_plugin_ytfilter.signed.wasm}"
[ -f "$PLUGIN" ] || PLUGIN="$ROOT/target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm"
PROXY_ADDR="127.0.0.1:18443"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export HOME="$LIVE/home"

# The child's socket: the operator's connection to the daemon witm owns.
sock() { find "$HOME" -name icanhazd.sock -path '*witmproxy*' | head -n 1; }
ican() { env -u ICANHAZ_ANTHROPIC_API_KEY "$BIN/icanhaz" "$@" --daemon "unix:$(sock)"; }
# A grant's handle by its kind, from the operator's listing.
handle() { ican grants list --json | python3 -c '
import json, sys
want = sys.argv[1]
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    row = json.loads(line)
    for grant in row if isinstance(row, list) else [row]:
        if want in json.dumps(grant.get("kind", "")) :
            print(grant["handle"]); sys.exit(0)
sys.exit(1)' "$1"; }

case "${1:-}" in
up)
  : "${ICANHAZ_ANTHROPIC_API_KEY:?set the provider key in the environment}"
  mkdir -p "$HOME"
  # The provider is reached through the machine's egress proxy where there
  # is one; YouTube directly, so that one interception is on trial.
  if [ -n "${HTTPS_PROXY:-}${https_proxy:-}" ]; then
    export NO_PROXY="${NO_PROXY:+$NO_PROXY,}youtube.com,.youtube.com"
    export no_proxy="$NO_PROXY"
  fi
  # `echo` is offered beside the real model so that `model echo` can show
  # what replies the annotator cannot use look like on the page.
  export ICANHAZ_ECHO=1
  export RUST_LOG="info,icanhaz_host::inference=debug,icanhaz_host::annotate=debug"
  # The operator's policy for this plugin: the page matters more than the
  # filter (recovery.md). LIVE_ADD_FLAGS= runs a build from before that flag.
  read -r -a add_flags <<<"${LIVE_ADD_FLAGS---recovery fail-open}"
  "$BIN/witm" plugin add --user "$PLUGIN" "${add_flags[@]}" >"$LIVE/add.log" 2>&1
  setsid "$BIN/witm" run --user --proxy-bind-addr "$PROXY_ADDR" >>"$LIVE/witm.log" 2>&1 &
  echo $! >"$LIVE/witm.pid"
  for _ in $(seq 300); do
    (exec 3<>"/dev/tcp/${PROXY_ADDR%:*}/${PROXY_ADDR#*:}") 2>/dev/null && break
    sleep 0.2
  done
  grep -a -m1 "icanhaz" "$LIVE/witm.log" | cut -c1-300 || true
  echo "up: proxy $(cat "$LIVE/witm.pid") on $PROXY_ADDR; the child's socket: $(sock)"
  ;;
look)
  CA="$(find "$HOME" -name ca.crt | head -n 1)"
  SPKI="$(openssl x509 -in "$CA" -pubkey -noout | openssl pkey -pubin -outform der \
    | openssl dgst -sha256 -binary | openssl base64)"
  mkdir -p "$LIVE/out"
  env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
    LIVE_PROXY="http://$PROXY_ADDR" LIVE_SPKI="$SPKI" \
    node "$HERE/notice-drive.mjs" "$2" "$LIVE/out/$3.jpg" "${LIVE_SETTLE_MS:-45000}" "${4:-}"
  ;;
grants) ican grants list ;;
cap) "$BIN/witm" plugin configure --user ezco/ytfilter --set "fresh-asks-per-minute=$2" ;;
model) ican capability configure annotate default "model=$2" ;;
budget) ican grants narrow "$(handle inference)" 'state.day_tokens < 1' ;;
revoke) ican grants revoke "$(handle annotate)" ;;
stop-daemon)
  # The child, not the proxy: the proxy goes on carrying traffic.
  pkill -TERM -P "$(cat "$LIVE/witm.pid")" icanhazd
  ;;
down)
  if [ -f "$LIVE/witm.pid" ]; then
    kill "$(cat "$LIVE/witm.pid")" 2>/dev/null || true
    rm -f "$LIVE/witm.pid"
  fi
  ;;
*)
  echo "usage: $0 up | look <query> <name> [--reload] | grants | cap <n> | model <name> | budget | revoke | stop-daemon | down" >&2
  exit 2
  ;;
esac
