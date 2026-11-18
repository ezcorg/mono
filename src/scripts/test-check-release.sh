#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# ==============================================================================
# check-release.sh's bundle check, on made-up bundles
# ==============================================================================
#
#   src/scripts/test-check-release.sh
#
# The gate's end check (`check-release.sh --check-bundles <list>`) fed a
# list with good bundles of each type, then with a missing one, an empty
# one and ones whose bytes are not their name's type. Each bad path must be
# named, the good ones must not be, and the check must fail; the good list
# alone must pass.
#
# Then where it runs (`check-release.sh --where`), with os-release stood in
# for: on Ubuntu inside the Nix shell (IN_NIX_SHELL, or only a store `cc`)
# it refuses with its sentence, and goes on with --allow-nix-linkage;
# outside it, it does not refuse, and a store-linked binary is named; on
# NixOS nothing is refused or checked. Needs readelf (the dev shell has
# it) and a store-linked binary (this shell's bash on NixOS).
#
# Seconds, no build. Scratch files under the cargo target directory, as
# the gate's.
set -euo pipefail
cd "$(dirname "$0")/../.."

target=${CARGO_TARGET_DIR:-target}
dir=$target/test-check-release
rm -rf "$dir"
mkdir -p "$dir"
dir=$(cd "$dir" && pwd)

# The smallest files that carry each format's magic bytes (what the check
# reads), padded so none is empty.
pad=$(printf '%064d' 0)
printf '!<arch>\ndebian-binary   %s' "$pad" > "$dir/icanhaz_0.1.0_amd64.deb"
printf '\xed\xab\xee\xdb%s' "$pad" > "$dir/icanhaz-0.1.0-1.x86_64.rpm"
printf '\x7fELF\x02\x01\x01\x00AI\x02%s' "$pad" > "$dir/icanhaz_0.1.0_amd64.AppImage"
: > "$dir/eznote_0.1.0_amd64.deb"                                   # empty
cp "$dir/icanhaz_0.1.0_amd64.deb" "$dir/eznote-0.1.0-1.x86_64.rpm"  # a deb named .rpm
printf '\x7fELF\x02\x01\x01\x00\x00\x00\x00%s' "$pad" > "$dir/eznote_0.1.0_amd64.AppImage" # an ELF, not an AppImage
good=("$dir/icanhaz_0.1.0_amd64.deb" "$dir/icanhaz-0.1.0-1.x86_64.rpm" "$dir/icanhaz_0.1.0_amd64.AppImage")
bad=("$dir/missing_0.1.0_amd64.AppImage" "$dir/eznote_0.1.0_amd64.deb" "$dir/eznote-0.1.0-1.x86_64.rpm" "$dir/eznote_0.1.0_amd64.AppImage")

failures=0
expect() { echo "FAIL: $*" >&2; failures=$((failures + 1)); }

# The good list passes.
printf '%s\n' "${good[@]}" > "$dir/good.list"
src/scripts/check-release.sh --check-bundles "$dir/good.list" > "$dir/good.out" 2>&1 ||
  expect "the good bundles were refused: $(cat "$dir/good.out")"

# The mixed list fails, naming every bad path and no good one.
printf '%s\n' "${good[0]}" "${bad[@]}" "${good[@]:1}" > "$dir/mixed.list"
if src/scripts/check-release.sh --check-bundles "$dir/mixed.list" > "$dir/mixed.out" 2>&1; then
  expect "a list with bad bundles passed"
fi
for path in "${bad[@]}"; do
  grep -qF -- "$path" "$dir/mixed.out" || expect "the bad bundle was not named: $path"
done
for path in "${good[@]}"; do
  ! grep -qF -- "$path" "$dir/mixed.out" || expect "a good bundle was named: $path"
done
grep -q "is missing at the end: $dir/missing_0.1.0_amd64.AppImage" "$dir/mixed.out" || expect "the missing bundle was not called missing"
grep -q "is empty at the end: $dir/eznote_0.1.0_amd64.deb" "$dir/mixed.out" || expect "the empty bundle was not called empty"
grep -q "is not an RPM package" "$dir/mixed.out" || expect "the deb named .rpm was not caught"
grep -q "is not an AppImage" "$dir/mixed.out" || expect "the plain ELF named .AppImage was not caught"

# ------------------------------------------------------------------------------
# Where it runs
# ------------------------------------------------------------------------------

printf 'NAME="Ubuntu"\nID=ubuntu\nPRETTY_NAME="Ubuntu 22.04.5 LTS"\n' > "$dir/ubuntu"
printf 'NAME=NixOS\nID=nixos\nPRETTY_NAME="NixOS 26.05 (Yarara)"\n' > "$dir/nixos"
store_bin=$(readlink -f "$(command -v bash)")
case $store_bin in /nix/store/*) ;; *) store_bin='' ;; esac
# A PATH with the tools the script uses and no `cc` or `pkg-config`: "outside
# the shell" on a host whose every tool is in the store.
mkdir -p "$dir/bin"
for tool in bash env sed tr head grep readelf cut uname readlink od awk cat dirname sort comm; do
  path=$(command -v "$tool") && ln -sf "$path" "$dir/bin/$tool"
done
# where <os-release> <env arguments> -- <check-release.sh arguments>
where() {
  local os=$1 envs=()
  shift
  while [ "$1" != -- ]; do envs+=("$1"); shift; done
  shift
  env "${envs[@]}" CHECK_RELEASE_OS_RELEASE="$dir/$os" src/scripts/check-release.sh "$@"
}
refusal="built in the Nix shell on Ubuntu 22.04.5 LTS"
cases=0

cases=$((cases + 1))
if where ubuntu IN_NIX_SHELL=impure -- --where > "$dir/w1.out" 2>&1; then expect "Ubuntu in the Nix shell was not refused"; fi
grep -q "$refusal (IN_NIX_SHELL=impure): the binaries would link the Nix store's WebKitGTK and run only on this machine; run it outside the shell, or use the container route" "$dir/w1.out" ||
  expect "the refusal's sentence: $(cat "$dir/w1.out")"

cases=$((cases + 1))
case $(readlink -f "$(command -v cc 2> /dev/null || echo none)") in
  /nix/store/*)
    if where ubuntu -u IN_NIX_SHELL -- --where > "$dir/w2.out" 2>&1; then expect "Ubuntu with a store cc was not refused"; fi
    grep -q "$refusal (cc is /nix/store/" "$dir/w2.out" || expect "the store cc was not the reason: $(cat "$dir/w2.out")" ;;
  *) echo "test-check-release: no store cc here; the cc case is not run" ;;
esac

cases=$((cases + 1))
where ubuntu IN_NIX_SHELL=impure -- --allow-nix-linkage --where > "$dir/w3.out" 2>&1 ||
  expect "--allow-nix-linkage did not go on: $(cat "$dir/w3.out")"
grep -q "going on (--allow-nix-linkage)" "$dir/w3.out" || expect "--allow-nix-linkage did not say it went on"

cases=$((cases + 1))
where ubuntu -u IN_NIX_SHELL PATH="$dir/bin" -- --where > "$dir/w4.out" 2>&1 ||
  expect "Ubuntu outside the shell was refused: $(cat "$dir/w4.out")"
grep -q "on Ubuntu 22.04.5 LTS, outside the Nix shell" "$dir/w4.out" || expect "outside the shell was not said"

if [ -n "$store_bin" ] && command -v readelf > /dev/null; then
  cases=$((cases + 1))
  if where ubuntu -u IN_NIX_SHELL PATH="$dir/bin" -- --where "$store_bin" > "$dir/w5.out" 2>&1; then
    expect "a store-linked binary passed on Ubuntu"
  fi
  grep -q "check-release: $store_bin links the Nix store, and runs only where these paths exist: interpreter /nix/store/" "$dir/w5.out" ||
    expect "the store-linked binary was not named: $(cat "$dir/w5.out")"
  cases=$((cases + 1))
  where nixos IN_NIX_SHELL=impure -- --where "$store_bin" > "$dir/w6.out" 2>&1 ||
    expect "NixOS in the shell was refused: $(cat "$dir/w6.out")"
  grep -q "on NixOS: the Nix store's libraries are the system's" "$dir/w6.out" || expect "NixOS was not said"
  ! grep -q "links the Nix store" "$dir/w6.out" || expect "a binary was checked on NixOS"
  # Host review H6: not a failure on NixOS, but said: such a binary's
  # bundles are for this machine; the container route makes the ones to
  # ship.
  grep -q "for this machine only.*release-in-container.sh" "$dir/w6.out" ||
    expect "NixOS did not say its store-linked bundles are for this machine only: $(cat "$dir/w6.out")"
else
  echo "test-check-release: no store-linked binary or no readelf here; the linkage cases are not run"
fi

# A path the linkage check cannot read as an ELF file is a failure, named
# as what it is, never counted as a binary that links nothing (review of
# U8, 7): a missing path, a shell wrapper, a file of another kind.
if command -v readelf > /dev/null; then
  cases=$((cases + 1))
  printf '#!/bin/sh\nexec true\n' > "$dir/wrapper"
  printf 'not a program\n' > "$dir/notelf"
  if where ubuntu -u IN_NIX_SHELL PATH="$dir/bin" -- --where "$dir/missing" "$dir/wrapper" "$dir/notelf" > "$dir/w7.out" 2>&1; then
    expect "unreadable binaries passed the linkage check: $(cat "$dir/w7.out")"
  fi
  grep -q "check-release: $dir/missing is missing" "$dir/w7.out" || expect "the missing binary was not named: $(cat "$dir/w7.out")"
  grep -q "check-release: $dir/wrapper is a script" "$dir/w7.out" || expect "the wrapper was not named a script: $(cat "$dir/w7.out")"
  grep -q "check-release: $dir/notelf is not an ELF file" "$dir/w7.out" || expect "the non-ELF file was not named: $(cat "$dir/w7.out")"
  ! grep -q "binaries link no" "$dir/w7.out" || expect "unreadable paths were counted as clean"
fi

# ------------------------------------------------------------------------------
# release-tauri.sh and the gate's end check, with a fake `pnpm` (review of U8, 5)
# ------------------------------------------------------------------------------

# A `pnpm` whose `tauri build` makes the app's bundles (the magic bytes
# only) under $CARGO_TARGET_DIR/release/bundle/ and reports them as the
# bundler does, and an app binary there that removes $FAKE_DELETE when it
# starts (what a later step losing a copy looks like to the end check), then
# waits to be stopped. `pnpm install` does nothing. $FAKE_DROP prints one
# path fewer than the count; $FAKE_SKIP leaves that type out (`appimage`).
# An `xdotool` that finds a window for any process, so the smoke step needs
# no display.
fake=$dir/fake
mkdir -p "$fake"
cat > "$fake/pnpm" << 'FAKE'
#!/usr/bin/env bash
set -euo pipefail
[ "${1:-} ${2:-}" = "tauri build" ] || exit 0
shift 2
case $PWD in */icanhaz/app) product=icanhaz exe=icanhaz-app ;; *) product=eznote exe=eznote ;; esac
types=deb,rpm,appimage
while [ $# -gt 0 ]; do
  case $1 in --no-bundle) types='' ;; --bundles) types=$2; shift ;; esac
  shift
done
out=$CARGO_TARGET_DIR/release
mkdir -p "$out/bundle/deb" "$out/bundle/rpm" "$out/bundle/appimage"
printf '#!/usr/bin/env bash\n[ -z "${FAKE_DELETE:-}" ] || rm -f "$FAKE_DELETE"\nexec sleep 60\n' > "$out/$exe"
chmod +x "$out/$exe"
pad=$(printf '%064d' 0)
paths=()
IFS=, read -ra asked <<< "$types"
for type in "${asked[@]}"; do
  [ "$type" != "${FAKE_SKIP:-}" ] || continue
  case $type in
    deb) path=$out/bundle/deb/${product}_0.1.0_amd64.deb; printf '!<arch>\ndebian-binary   %s' "$pad" > "$path" ;;
    rpm) path=$out/bundle/rpm/$product-0.1.0-1.x86_64.rpm; printf '\xed\xab\xee\xdb%s' "$pad" > "$path" ;;
    appimage)
      # As tauri-bundler's AppImage step does (`linuxdeploy.rs`): the whole
      # shared `bundle/appimage/` removed first, any other app's AppImage
      # with it.
      rm -rf "$out/bundle/appimage" && mkdir -p "$out/bundle/appimage"
      path=$out/bundle/appimage/${product}_0.1.0_amd64.AppImage; printf '\x7fELF\x02\x01\x01\x00AI\x02%s' "$pad" > "$path" ;;
  esac
  paths+=("$path")
done
[ "${#paths[@]}" -gt 0 ] || exit 0
echo "    Finished ${#paths[@]} bundles at:"
[ -z "${FAKE_DROP:-}" ] || paths=("${paths[@]:1}")
for path in "${paths[@]}"; do echo "        $path"; done
echo
FAKE
printf '#!/bin/sh\necho 4242\n' > "$fake/xdotool"
chmod +x "$fake/pnpm" "$fake/xdotool"
fake_env=(env CARGO_TARGET_DIR="$dir/target" PATH="$fake:$PATH" DISPLAY=:fake CHECK_RELEASE_OS_RELEASE="$dir/nixos")
out=$dir/out

# U8's own regression (host review H8): the tray, then eznote, into one
# list, as the gate builds them. eznote's AppImage step removes the tray's
# AppImage from the shared bundle directory; the tray's copy survives, so
# the list passes the end check. Listing the bundler's paths instead of the
# copies (no copy-out) fails it.
cases=$((cases + 1))
: > "$dir/both.list"
for app in tray eznote; do
  "${fake_env[@]}" src/scripts/release-tauri.sh --out "$dir/both" --list "$dir/both.list" "$app" > "$dir/both-$app.out" 2>&1 ||
    expect "release-tauri $app failed: $(tail -3 "$dir/both-$app.out")"
done
[ ! -e "$dir/target/release/bundle/appimage/icanhaz_0.1.0_amd64.AppImage" ] ||
  expect "the fake bundler left the tray's AppImage in the shared directory"
grep -q '/tray/icanhaz_0.1.0_amd64.AppImage$' "$dir/both.list" || expect "the tray's AppImage copy is not listed"
src/scripts/check-release.sh --check-bundles "$dir/both.list" > "$dir/both.check" 2>&1 ||
  expect "tray then eznote lost a bundle: $(cat "$dir/both.check")"

# The copies are made, listed, and pass the end check; `BUILT` names them.
cases=$((cases + 1))
: > "$dir/release.list"
"${fake_env[@]}" src/scripts/release-tauri.sh --out "$out" --list "$dir/release.list" eznote > "$dir/r1.out" 2>&1 ||
  expect "release-tauri failed: $(cat "$dir/r1.out")"
[ "$(wc -l < "$dir/release.list")" = 3 ] || expect "release-tauri listed $(wc -l < "$dir/release.list") copies, not 3"
src/scripts/check-release.sh --check-bundles "$dir/release.list" > "$dir/r1.check" 2>&1 ||
  expect "the copies failed the end check (not copied?): $(cat "$dir/r1.check")"
(cd "$out/eznote" && sha256sum -c --quiet BUILT > /dev/null 2>&1) || expect "BUILT does not match the copies"

# A line lost from the output, and a type asked for and not made, fail.
cases=$((cases + 1))
if FAKE_DROP=1 "${fake_env[@]}" src/scripts/release-tauri.sh --out "$out" eznote > "$dir/r2.out" 2>&1; then
  expect "a path fewer than the count was collected"
fi
grep -q "said 3 bundles and 2 paths were read" "$dir/r2.out" || expect "the short count was not said: $(tail -3 "$dir/r2.out")"
if FAKE_SKIP=appimage "${fake_env[@]}" src/scripts/release-tauri.sh --out "$out" eznote > "$dir/r3.out" 2>&1; then
  expect "a configured type the build did not make passed"
fi
grep -q "appimage was asked for and the build reported none" "$dir/r3.out" || expect "the missing type was not said: $(tail -3 "$dir/r3.out")"
if FAKE_SKIP=rpm "${fake_env[@]}" src/scripts/release-tauri.sh --out "$out" eznote --bundles deb,rpm > "$dir/r4.out" 2>&1; then
  expect "a type given to --bundles and not made passed"
fi

# `--no-bundle` after a bundled run leaves no earlier bundle behind.
cases=$((cases + 1))
"${fake_env[@]}" src/scripts/release-tauri.sh --out "$out" eznote > /dev/null 2>&1 || expect "release-tauri failed"
"${fake_env[@]}" src/scripts/release-tauri.sh --out "$out" eznote --no-bundle > "$dir/r5.out" 2>&1 ||
  expect "--no-bundle failed: $(cat "$dir/r5.out")"
[ -z "$(ls -A "$out/eznote")" ] || expect "an earlier run's bundles stayed: $(ls "$out/eznote")"

# The whole gate (`--only eznote`): a copy removed after the build (by the
# app at its smoke start) fails the end check, with the path named.
cases=$((cases + 1))
gone=$out/eznote/eznote-0.1.0-1.x86_64.rpm
if FAKE_DELETE=$gone RELEASE_DIR=$out "${fake_env[@]}" src/scripts/check-release.sh --allow-dirty --only eznote > "$dir/g1.out" 2>&1; then
  expect "the gate passed with a bundle gone: $(tail -5 "$dir/g1.out")"
fi
grep -q "is missing at the end: $gone" "$dir/g1.out" || expect "the gate did not name the lost bundle: $(tail -5 "$dir/g1.out")"
RELEASE_DIR=$out "${fake_env[@]}" src/scripts/check-release.sh --allow-dirty --only eznote > "$dir/g2.out" 2>&1 ||
  expect "the gate failed with every bundle there: $(tail -5 "$dir/g2.out")"

# ------------------------------------------------------------------------------
# release-in-container.sh's output directory (host review H1)
# ------------------------------------------------------------------------------

# An `--out` that holds anything is refused before any engine is looked
# for: the run empties its apps' directories in it and gives what it made
# to the caller, which must never reach a directory of the user's own.
cases=$((cases + 1))
mkdir -p "$dir/full-out"
: > "$dir/full-out/notes.txt"
if env PATH="$fake:$PATH" src/scripts/release-in-container.sh --out "$dir/full-out" > "$dir/c1.out" 2>&1; then
  expect "a non-empty --out was taken"
fi
grep -qF "release-in-container: $(realpath "$dir/full-out") is not empty" "$dir/c1.out" || expect "the refusal was not said: $(cat "$dir/c1.out")"
[ -e "$dir/full-out/notes.txt" ] || expect "the refused --out was touched"

if [ "$failures" = 0 ]; then
  echo "test-check-release: 2 lists, $((${#good[@]} + ${#bad[@]})) bundles; $cases places: ok"
  rm -rf "$dir"
else
  echo "--- the mixed list's output:" >&2
  cat "$dir/mixed.out" >&2
  exit 1
fi
