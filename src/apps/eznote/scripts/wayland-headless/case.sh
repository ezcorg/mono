#!/usr/bin/env bash
# case.sh <name> <binary> [VAR=value ...] [-- eznote args]: one eznote run in
# the headless sway, its stderr kept as <name>.log and the output grabbed as
# <name>.png once the page has drawn; then the app is stopped.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
name=$1 bin=$2
shift 2
vars=() args=()
while [ $# -gt 0 ]; do
  if [ "$1" = -- ]; then shift; args=("$@"); break; fi
  vars+=("-E$1")
  shift
done
mesa=/nix/store/6q9zxz6km0z4dmlxi6yrdp8rccbh49m1-mesa-26.1.8/share/glvnd/egl_vendor.d/50_mesa.json
systemctl stop m9e-app 2>/dev/null || true
timeout 30 bash -c 'while systemctl status m9e-app >/dev/null 2>&1; do sleep 0.5; done' || true
systemd-run --quiet --unit=m9e-app --collect -p WorkingDirectory="$here" \
  -E GSETTINGS_BACKEND=memory -E GSETTINGS_SCHEMA_DIR="$here/schemas" \
  -E __EGL_VENDOR_LIBRARY_FILENAMES="$mesa" "${vars[@]}" \
  bash -lc "$here/session.sh app $bin ${args[*]} > $here/$name.log 2>&1"
# The page has drawn a few seconds after the mode is said.
timeout 60 bash -c "until grep -q 'window decorations' '$here/$name.log' 2>/dev/null; do sleep 1; done"
timeout 8 tail -f /dev/null || true
"$here/session.sh" shot "$here/$name.png"
systemctl stop m9e-app
cat "$here/$name.log"
