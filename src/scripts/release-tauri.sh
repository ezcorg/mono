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
# `dist/release/<app>/` at the root, which git ignores), emptied before
# the build so it holds this build's bundles only, with `BUILT` beside
# them (the commit, the time, each bundle's SHA-256, `sha256sum -c`'s
# format). It fails when the bundles read are fewer than the N the
# bundler said, or a type asked for (`--bundles`, else the app's
# configured targets) is not among them. With `--list <file>`, appends
# the copied paths to the file, one per line (check-release.sh checks
# them again at its end).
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

# The app's output directory, emptied before its build: whatever the build
# does (`--no-bundle`, a failure), what is left there is never an earlier
# run's bundles read as this one's (review of U8, 10).
dest=$out/$app
rm -rf "$dest"
mkdir -p "$dest"

# The build, its output kept (and shown) so the bundles are taken from what
# the bundler says it made rather than looked for by name afterwards.
(cd "$app_dir" && pnpm tauri build "$@") 2>&1 | tee "$log"

# The paths under "Finished N bundles at:" (and "N updater signatures
# at:"): the bundler prints each absolute path indented on its own line, an
# updater artifact with " (updater)" after it (not counted in its N), and a
# blank line at the end. Colour codes, if any, are dropped first. Beside the
# paths, the N each heading promised and the lines read under it: a change
# in the output's shape that drops a line must fail here, not ship short
# (review of U8, 6).
counts=$target/release-tauri/$app.counts
mapfile -t reported < <(sed 's/\x1b\[[0-9;]*m//g' "$log" | awk -v counts="$counts" '
  /Finished [0-9]+ (bundles?|updater signatures?) at:/ {
    for (i = 1; i <= NF; i++) if ($i == "Finished") promised += $(i + 1)
    grab = 1; next
  }
  grab && /^[[:space:]]+\// {
    sub(/^[[:space:]]+/, "")
    if (sub(/ \(updater\)$/, "")) updater++; else counted++
    print; next
  }
  { grab = 0 }
  END { print promised + 0, counted + 0, updater + 0 > counts }')
read -r promised counted _ < "$counts"

# `--no-bundle` reports none, and then there is nothing to collect; any
# other build that reports none means the line above no longer matches.
no_bundle=0 asked=''
prev=''
for arg in "$@"; do
  [ "$arg" != --no-bundle ] || no_bundle=1
  case $prev in --bundles | -b) asked=$arg ;; esac
  case $arg in --bundles=*) asked=${arg#--bundles=} ;; esac
  prev=$arg
done
if [ "${#reported[@]}" = 0 ]; then
  [ "$no_bundle" = 1 ] && exit 0
  echo "release-tauri: $app: tauri build reported no bundles (did its \"Finished\" line change?)" >&2
  exit 1
fi
if [ "$promised" != "$counted" ]; then
  echo "release-tauri: $app: tauri build said $promised bundles and $counted paths were read under it (did its output change?)" >&2
  exit 1
fi

# Every type asked for was made: `--bundles`'s list, else the app's
# configured `bundle.targets` ("all" on Linux: deb, rpm, AppImage). A type
# the build skipped without failing, or one whose line was lost, is caught
# here rather than by its absence from a release.
if [ -z "$asked" ]; then
  asked=$(node -e '
    const t = require(process.argv[1]).bundle?.targets ?? "all";
    console.log(t === "all" ? "deb,rpm,appimage" : [].concat(t).join(","));
  ' "$root/$app_dir/src-tauri/tauri.conf.json")
fi
IFS=, read -ra wanted <<< "$asked"
for type in "${wanted[@]}"; do
  case $type in deb) ext=.deb ;; rpm) ext=.rpm ;; appimage) ext=.AppImage ;; *) continue ;; esac
  found=0
  for path in "${reported[@]}"; do case $path in *"$ext") found=1 ;; esac; done
  [ "$found" = 1 ] || { echo "release-tauri: $app: $type was asked for and the build reported none" >&2; exit 1; }
done

for path in "${reported[@]}"; do
  cp -a "$path" "$dest/"
  echo "release-tauri: $app: $dest/$(basename "$path")"
  [ -z "$list" ] || echo "$dest/$(basename "$path")" >> "$list"
done

# Which run made these: the commit (with `-dirty` when the tree had
# changes), the time, and each bundle's SHA-256 in `sha256sum`'s format.
{
  echo "# $app, built from $(git -C "$root" describe --always --dirty 2> /dev/null || echo 'an unknown commit') at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  (cd "$dest" && for path in "${reported[@]}"; do sha256sum -- "$(basename "$path")"; done)
} > "$dest/BUILT"
