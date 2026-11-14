#!/usr/bin/env bash
# The live run of the YouTube plugin: a daemon with the real model, the
# proxy with the plugin, and a browser driven through both. Everything it
# writes is under one directory (default tmp/live), with a home of its own,
# so it touches neither ~/.icanhaz nor the host's witmproxy.
#
# Usage, from the repository root, inside the dev shell, after
#   src/apps/icanhaz/scripts/build-wasm.sh
#   cargo build -p icanhaz-host -p witmproxy --bin icanhazd --bin icanhaz --bin witm
#   make -C src/rust/witmproxy-plugin-ytfilter
# and, for `drive`, Playwright where the markdown editor has it
# (`src/typescript/markdown-editor/node_modules/playwright`: `pnpm install`
# at the repository root) and a Chromium it can start (`LIVE_CHROMIUM`).
#
#   ICANHAZ_ANTHROPIC_API_KEY=... docs/agent-2026-11-13/live/run.sh up
#   docs/agent-2026-11-13/live/run.sh drive "<search query>" <video id>
#   docs/agent-2026-11-13/live/run.sh down
#
# `up` leaves the proxy running with a daemon of its own (`child`, the
# default consent); `up-standalone` instead starts a daemon first, as a
# user who runs one would, configures the provider and a policy on it, and
# points the proxy at its socket. Logs are in the directory. `drive` runs
# the browser; `down` stops everything. The key is read from the
# environment and never printed: `up` leaves it there for the proxy's own
# daemon to inherit; `up-standalone` hands it to the daemon as a secret
# setting, which the daemon's settings listing leaves out.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
LIVE="${LIVE_DIR:-$ROOT/tmp/live}"
BIN="$ROOT/target/debug"
PLUGIN="$ROOT/target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm"
MODEL="${ICANHAZ_TEST_MODEL:-claude-haiku-5-5}"
PROXY_ADDR="127.0.0.1:18443"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# A home of the run's own: the daemon's data is $HOME/.icanhaz, the proxy's
# (as `--user`) is under $HOME too.
export HOME="$LIVE/home"
SOCK="$HOME/.icanhaz/icanhazd.sock"

case "${1:-}" in
up)
  : "${ICANHAZ_ANTHROPIC_API_KEY:?set the provider key in the environment}"
  mkdir -p "$HOME"

  # ============================================================================
  # The default: a daemon the proxy owns, and the install as the consent
  # ============================================================================

  # `--plugins-icanhaz child` with no consent flag: the proxy starts its own
  # `icanhazd`, which approves what the proxy's installed plugins ask (the
  # maintainer's decision, m70). The model's key is the proxy's environment,
  # which the child inherits by name; no key, no model. The rubric is the
  # shipped default, its policy included.
  #
  # The proxy reaches YouTube directly. Where the machine has an egress
  # proxy of its own (this VM does, and the provider is reached through
  # it), the child keeps it for its calls to the provider and YouTube is
  # exempted, so that there is one interception on trial and not two.
  if [ -n "${HTTPS_PROXY:-}${https_proxy:-}" ]; then
    export NO_PROXY="${NO_PROXY:+$NO_PROXY,}youtube.com,.youtube.com"
    export no_proxy="$NO_PROXY"
  fi
  # Each model call's settled token figure, from the child (its output is
  # the proxy's): how the run's cost is read (`grep settled witm.log`).
  export RUST_LOG="info,icanhaz_host::inference=debug"

  start_proxy() {
    setsid "$BIN/witm" run --user --plugins-icanhaz child \
      --proxy-bind-addr "$PROXY_ADDR" >>"$LIVE/witm.log" 2>&1 &
    echo $! >"$LIVE/witm.pid"
    for _ in $(seq 150); do
      (exec 3<>"/dev/tcp/${PROXY_ADDR%:*}/${PROXY_ADDR#*:}") 2>/dev/null && return 0
      sleep 0.2
    done
    echo "the proxy did not open $PROXY_ADDR" >&2
    return 1
  }
  # Started once so that it creates its own database and root certificate,
  # then stopped while the plugin is added (SESSION.md has why), and the
  # install says what it granted.
  start_proxy
  kill "$(cat "$LIVE/witm.pid")"
  while kill -0 "$(cat "$LIVE/witm.pid")" 2>/dev/null; do sleep 0.2; done
  "$BIN/witm" plugin add --user --plugins-icanhaz child "$PLUGIN"
  start_proxy
  echo "up: proxy $(cat "$LIVE/witm.pid") on $PROXY_ADDR, its own daemon beside it"
  ;;

up-standalone)
  : "${ICANHAZ_ANTHROPIC_API_KEY:?set the provider key in the environment}"
  mkdir -p "$HOME"

  # ============================================================================
  # The daemon
  # ============================================================================

  # `auto` consent approves whatever reaches the daemon: right for a run in a
  # machine of its own, wrong for a desk (use the tray there). The daemon
  # keeps the machine's egress settings (HTTPS_PROXY, SSL_CERT_FILE): its
  # calls to the provider are the only traffic of the run that needs them.
  # The one thing it logs: each model call's settled token figure, which is
  # how the run's cost is read afterwards (`grep settled icanhazd.log`).
  ICANHAZ_CONSENT=auto RUST_LOG=icanhaz_host::inference=debug \
    setsid "$BIN/icanhazd" >"$LIVE/icanhazd.log" 2>&1 &
  echo $! >"$LIVE/icanhazd.pid"
  for _ in $(seq 50); do [ -S "$SOCK" ] && break; sleep 0.2; done
  [ -S "$SOCK" ] || { echo "the daemon did not open $SOCK" >&2; exit 1; }

  # The provider, and the rubric. The criteria (labels, heuristics) are the
  # shipped defaults; the policy is the user's, and private to the daemon.
  "$BIN/icanhaz" capability configure inference anthropic \
    kind:select=anthropic base_url=https://api.anthropic.com \
    api_key:secret="$ICANHAZ_ANTHROPIC_API_KEY" models="$MODEL" >/dev/null
  "$BIN/icanhaz" capability configure annotate default model="$MODEL" \
    policy='not-worth-it: clickbait >= 700
not-worth-it: low-effort >= 700
not-worth-it: addictive >= 700' >/dev/null
  "$BIN/icanhaz" capability settings annotate

  # ============================================================================
  # The proxy, with the plugin
  # ============================================================================

  # The proxy reaches YouTube directly: the machine's own egress proxy would
  # put a second interception between the two, and is not what is on trial.
  unset HTTPS_PROXY HTTP_PROXY https_proxy http_proxy ALL_PROXY all_proxy
  start_proxy() {
    setsid "$BIN/witm" run --user --plugins-icanhaz "unix:$SOCK" \
      --proxy-bind-addr "$PROXY_ADDR" >>"$LIVE/witm.log" 2>&1 &
    echo $! >"$LIVE/witm.pid"
    for _ in $(seq 100); do
      (exec 3<>"/dev/tcp/${PROXY_ADDR%:*}/${PROXY_ADDR#*:}") 2>/dev/null && return 0
      sleep 0.2
    done
    echo "the proxy did not open $PROXY_ADDR" >&2
    return 1
  }
  # The proxy is started once so that it creates its own database and
  # root certificate, then stopped while the plugin is added: `witm plugin
  # add` writes the database directly when no proxy is running (a running
  # one wants `witm auth login` first), and a database made by `plugin
  # add` before the proxy's first start is one the proxy refuses to open.
  start_proxy
  kill "$(cat "$LIVE/witm.pid")"
  while kill -0 "$(cat "$LIVE/witm.pid")" 2>/dev/null; do sleep 0.2; done
  "$BIN/witm" plugin add --user --plugins-icanhaz "unix:$SOCK" "$PLUGIN"
  start_proxy
  echo "up: daemon $(cat "$LIVE/icanhazd.pid"), proxy $(cat "$LIVE/witm.pid") on $PROXY_ADDR"
  ;;

drive)
  shift
  # The browser trusts the proxy's root and nothing else new: the flag
  # accepts a chain only when it carries this key.
  CA="$(find "$HOME" -name ca.crt | head -n 1)"
  [ -n "$CA" ] || { echo "no root certificate under $HOME" >&2; exit 1; }
  SPKI="$(openssl x509 -in "$CA" -pubkey -noout | openssl pkey -pubin -outform der \
    | openssl dgst -sha256 -binary | openssl base64)"
  env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
    LIVE_PROXY="http://$PROXY_ADDR" LIVE_SPKI="$SPKI" LIVE_OUT="$LIVE/out" \
    node "$HERE/drive.js" "$@"
  ;;

cross-site)
  # Another site's page fetching YouTube feeds: the model must not be
  # called for them (host review 11, finding 1). The count is of the
  # daemon's settled calls, which `up` has it log.
  CA="$(find "$HOME" -name ca.crt | head -n 1)"
  [ -n "$CA" ] || { echo "no root certificate under $HOME" >&2; exit 1; }
  SPKI="$(openssl x509 -in "$CA" -pubkey -noout | openssl pkey -pubin -outform der \
    | openssl dgst -sha256 -binary | openssl base64)"
  before="$(grep -c 'inference call settled' "$LIVE/witm.log" || true)"
  env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
    LIVE_PROXY="http://$PROXY_ADDR" LIVE_SPKI="$SPKI" \
    node "$HERE/cross-site.js"
  after="$(grep -c 'inference call settled' "$LIVE/witm.log" || true)"
  echo "model calls before: $before, after: $after"
  [ "$before" = "$after" ]
  ;;

down)
  for name in witm icanhazd; do
    if [ -f "$LIVE/$name.pid" ]; then
      kill "$(cat "$LIVE/$name.pid")" 2>/dev/null || true
      rm -f "$LIVE/$name.pid"
    fi
  done
  ;;

*)
  echo "usage: $0 up | up-standalone | drive <search query> <video id> | cross-site | down" >&2
  exit 2
  ;;
esac
