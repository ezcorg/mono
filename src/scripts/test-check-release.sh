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
# alone must pass. Seconds, no build. Scratch files under the cargo target
# directory, as the gate's.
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

if [ "$failures" = 0 ]; then
  echo "test-check-release: 2 lists, $((${#good[@]} + ${#bad[@]})) bundles: ok"
  rm -rf "$dir"
else
  echo "--- the mixed list's output:" >&2
  cat "$dir/mixed.out" >&2
  exit 1
fi
