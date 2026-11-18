#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# ==============================================================================
# One Tauri app's release build, its bundles collected where the next will
# not remove them
# ==============================================================================
#
#   src/scripts/release-tauri.sh [--out <dir>] [--list <file>] tray|eznote [<tauri build args>]
#
# Runs `pnpm tauri build <tauri build args>` in the app's directory (the
# tray: src/apps/icanhaz/app, after build-wasm.sh; eznote: src/apps/eznote),
# then copies every bundle the build reports ("Finished N bundles at:")
# into `<dir>/<app>/` (default `$RELEASE_DIR/<app>/`, else
# `dist/release/<app>/` at the root, which git ignores), emptied first so
# it holds this build's bundles only. With `--list <file>`, appends the
# copied paths to the file, one per line (check-release.sh checks them
# again at its end).
#
# Why the copy: the two apps are members of one cargo workspace, so both
# bundle into the same `target/release/bundle/`, and tauri-bundler's
# AppImage step (`bundle/linux/appimage/linuxdeploy.rs`, `bundle_project`,
# in 2.9.4, the bundler in @tauri-apps/cli 2.11.4, and unchanged in 2.10.5,
# cli 2.12.5's) starts with
#
#     let output_path = settings.project_out_directory().join("bundle/appimage");
#     if output_path.exists() {
#       fs::remove_dir_all(&output_path)?;
#     }
#
# to clear its old `<product>.AppDir` and AppImage. It removes every app's
# AppImage, not only its own, so the second app's build deletes the
# first's. The deb and rpm steps remove only their own
# `bundle/{deb,rpm}/<product>_<version>_<arch>/` work directories. Tauri
# has no flag to bundle elsewhere (`tauri build` takes none; the bundle
# directory is under cargo's target directory, and a target directory per
# app would build the shared workspace twice). Copying each app's bundles
# out right after its build holds whatever order the apps are built in.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

usage() { sed -n '8p' "$0" | sed 's/^#   //'; }

out=${RELEASE_DIR:-$root/dist/release} list=''
while [ $# -gt 0 ]; do
  case $1 in
    --out) [ $# -ge 2 ] || { usage >&2; exit 64; }; out=$2; shift 2 ;;
    --list) [ $# -ge 2 ] || { usage >&2; exit 64; }; list=$2; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) break ;;
  esac
done
case ${1:-} in
  tray) app_dir=src/apps/icanhaz/app ;;
  eznote) app_dir=src/apps/eznote ;;
  *) usage >&2; exit 64 ;;
esac
app=$1
shift

target=${CARGO_TARGET_DIR:-target}
case $target in /*) ;; *) target=$root/$target ;; esac
mkdir -p "$target/release-tauri"
log=$target/release-tauri/$app.log

# The build, its output kept (and shown) so the bundles are taken from what
# the bundler says it made rather than looked for by name afterwards.
(cd "$app_dir" && pnpm tauri build "$@") 2>&1 | tee "$log"

# The paths under "Finished N bundles at:" (and "N updater signatures
# at:"): the bundler prints each absolute path indented on its own line, an
# updater artifact with " (updater)" after it, and a blank line at the end.
# Colour codes, if any, are dropped first.
mapfile -t reported < <(sed 's/\x1b\[[0-9;]*m//g' "$log" | awk '
  /Finished [0-9]+ (bundles?|updater signatures?) at:/ { grab = 1; next }
  grab && /^[[:space:]]+\// { sub(/^[[:space:]]+/, ""); sub(/ \(updater\)$/, ""); print; next }
  { grab = 0 }')

# `--no-bundle` reports none, and then there is nothing to collect; any
# other build that reports none means the line above no longer matches.
no_bundle=0
for arg in "$@"; do [ "$arg" != --no-bundle ] || no_bundle=1; done
if [ "${#reported[@]}" = 0 ]; then
  [ "$no_bundle" = 1 ] && exit 0
  echo "release-tauri: $app: tauri build reported no bundles (did its \"Finished\" line change?)" >&2
  exit 1
fi

dest=$out/$app
rm -rf "$dest"
mkdir -p "$dest"
for path in "${reported[@]}"; do
  cp -a "$path" "$dest/"
  echo "release-tauri: $app: $dest/$(basename "$path")"
  [ -z "$list" ] || echo "$dest/$(basename "$path")" >> "$list"
done
