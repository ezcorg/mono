#!/usr/bin/env bash
# The soak of mission 9 (M5): `witm`, the `icanhazd` it starts and ytfilter,
# under Chromium on the real site, for a fixed time of scripted browsing.
# One instance per call, each with a home, a proxy port and a model of its
# own, so several can run side by side.
#
#   SOAK_BIN=<dir with witm, icanhazd, icanhaz> SOAK_PLUGIN=<signed ytfilter> \
#   ICANHAZ_ANTHROPIC_API_KEY=... \
#   docs/agent-2026-11-13/live/soak.sh <name> <proxy port> <model> <minutes>
#
# Everything it writes is under tmp/soak/<name>/ (SOAK_DIR overrides):
#
#   witm.log       the proxy's and the daemon's log (inference at debug)
#   usage.jsonl    what the provider said each model call used: the calls go
#                  through `capabilities/annotate/eval/usage_proxy.py`, a
#                  recording relay, so the soak's tokens and dollars come
#                  from the API's own `usage` and not from our accounting
#   drive.jsonl    one line per page the browser loaded (soak-drive.mjs)
#   grants-*.json  the grants and their counters (`state.tokens`,
#                  `state.day_tokens`) before and after: the accounting
#                  check is their difference against usage.jsonl's sum
#   *.jpg          the page whenever it showed a new ytfilter notice
#
# The install is the shipped one (`witm plugin add`, then `witm run`, `auto`
# resolving to a child daemon); the only settings touched are the model
# annotate asks (when <model> is not the default), with SOAK_FRESH_CAP the
# plugin's fresh-asks-per-minute, and with SOAK_DAY_TOKENS the plugin's
# inference grant narrowed to that many tokens a day (the operator's own
# lever, `icanhaz grants narrow`: a hard bound on what an instance spends).
set -euo pipefail

NAME="${1:?name}"
PORT="${2:?proxy port}"
MODEL="${3:?model}"
MINUTES="${4:?minutes}"
ROOT="$(git rev-parse --show-toplevel)"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOAK="${SOAK_DIR:-$ROOT/tmp/soak}/$NAME"
BIN="${SOAK_BIN:?the directory holding witm, icanhazd and icanhaz}"
PLUGIN="${SOAK_PLUGIN:?the signed ytfilter plugin}"
RELAY_PORT=$((PORT + 1000))
: "${ICANHAZ_ANTHROPIC_API_KEY:?set the provider key in the environment}"

mkdir -p "$SOAK/home"
export HOME="$SOAK/home"

sock() { find "$HOME" -name icanhazd.sock -path '*witmproxy*' | head -n 1; }
ican() { env -u ICANHAZ_ANTHROPIC_API_KEY "$BIN/icanhaz" "$@" --daemon "unix:$(sock)"; }
# A grant's handle by its kind, from the operator's listing.
handle() { ican grants list --json | python3 -c '
import json, sys
want = sys.argv[1]
for line in sys.stdin:
    line = line.strip()
    if line and want in json.dumps(json.loads(line).get("kind", "")):
        print(json.loads(line)["handle"]); sys.exit(0)
sys.exit(1)' "$1"; }

cleanup() {
  [ -f "$SOAK/witm.pid" ] && kill "$(cat "$SOAK/witm.pid")" 2>/dev/null || true
  [ -f "$SOAK/relay.pid" ] && kill "$(cat "$SOAK/relay.pid")" 2>/dev/null || true
}
trap cleanup EXIT

# ==============================================================================
# The relay, the proxy, the daemon
# ==============================================================================

# The relay reaches the provider through the machine's egress proxy where
# there is one; the daemon reaches the relay, and YouTube, directly.
python3 -I "$ROOT/src/apps/icanhaz/capabilities/annotate/eval/usage_proxy.py" \
  "$RELAY_PORT" "$SOAK/usage.jsonl" >"$SOAK/relay.log" 2>&1 &
echo $! >"$SOAK/relay.pid"

export ICANHAZ_ANTHROPIC_BASE_URL="http://127.0.0.1:$RELAY_PORT"
export ICANHAZ_ANTHROPIC_MODELS="claude-haiku-5-5,$MODEL"
export RUST_LOG="info,icanhaz_host::inference=debug,icanhaz_host::annotate=debug"
env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
  "$BIN/witm" plugin add --user "$PLUGIN" --recovery fail-open >"$SOAK/add.log" 2>&1
env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
  setsid "$BIN/witm" run --user --proxy-bind-addr "127.0.0.1:$PORT" >>"$SOAK/witm.log" 2>&1 &
echo $! >"$SOAK/witm.pid"
for _ in $(seq 300); do
  (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null && break
  sleep 0.2
done
for _ in $(seq 100); do
  [ -n "$(sock)" ] && break
  sleep 0.2
done
if [ "$MODEL" != "claude-haiku-5-5" ]; then
  ican capability configure annotate default "model=$MODEL" >"$SOAK/model.log" 2>&1
fi
if [ -n "${SOAK_FRESH_CAP:-}" ]; then
  "$BIN/witm" plugin configure --user ezco/ytfilter --set "fresh-asks-per-minute=$SOAK_FRESH_CAP" >>"$SOAK/add.log" 2>&1
fi
if [ -n "${SOAK_DAY_TOKENS:-}" ]; then
  ican grants narrow "$(handle inference)" "state.day_tokens < $SOAK_DAY_TOKENS" >>"$SOAK/add.log" 2>&1
fi
ican grants list --json >"$SOAK/grants-before.json" 2>/dev/null || true
echo "$(date -u +%FT%TZ) up: $NAME on 127.0.0.1:$PORT, annotate asks $MODEL, $MINUTES minutes" | tee "$SOAK/soak.log"

# ==============================================================================
# The browsing
# ==============================================================================

CA="$(find "$HOME" -name ca.crt | head -n 1)"
SPKI="$(openssl x509 -in "$CA" -pubkey -noout | openssl pkey -pubin -outform der \
  | openssl dgst -sha256 -binary | openssl base64)"
env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
  LIVE_PROXY="http://127.0.0.1:$PORT" LIVE_SPKI="$SPKI" \
  node "$HERE/soak-drive.mjs" "$MINUTES" "$SOAK" drive >>"$SOAK/drive.log" 2>&1 || true

# Background batches may still be settling.
sleep 20
ican grants list --json >"$SOAK/grants-after.json" 2>/dev/null || true
echo "$(date -u +%FT%TZ) down: $NAME" | tee -a "$SOAK/soak.log"
