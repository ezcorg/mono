#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# ==============================================================================
# The repository's licence, applied and checked
# ==============================================================================
#
#   src/scripts/license.sh            apply: LICENSE copies and SPDX headers
#   src/scripts/license.sh --check    report what `apply` would change, and
#                                     every manifest whose `license` field is
#                                     not ours; exit 1 if anything is off
#
# The licence of record is the root LICENSE (AGPL-3.0-only). This script keeps
# three things in step with it, for the code we author (the forks and vendored
# upstreams are git submodules, so `git ls-files` never lists their files and
# they keep their own licences):
#
# 1. A byte-identical copy of the root LICENSE beside every package.json and
#    Cargo.toml. npm and crates.io publish a package's directory alone, so a
#    published package has to carry the full text; copying it everywhere keeps
#    the rule mechanical, and git stores the identical copies as one blob.
# 2. An `SPDX-License-Identifier` line at the top of every source file (after a
#    shebang), so a file copied out of the repository still says what it is.
#    A file that already has an SPDX line keeps it: that is how a file with a
#    different or compound licence (code copied from an upstream) says so.
# 3. (--check only) The `license` field of every package.json and Cargo.toml
#    ($SPDX_ID, or the package's entry in EXCEPTIONS below).
#    The script does not edit manifests: rewriting JSON or TOML from bash
#    would reformat them; they are set by hand and checked here.
#
# Running it twice changes nothing the second time.
#
# To relicense (e.g. GPL-3.0-only), see docs/agent-2026-10-26/m4-licensing.md:
# change SPDX_ID below, replace the root LICENSE, rewrite the existing header
# lines and manifest fields, and run this script.
set -euo pipefail

SPDX_ID="AGPL-3.0-only"

# Packages whose licence is not plain $SPDX_ID: manifest path -> SPDX
# expression, which its `license` field must carry.
#
# - An expression that contains $SPDX_ID (ours, with code adapted from an
#   upstream) still gets the root LICENSE copied beside it, and its files the
#   plain header; the upstream's text sits beside it under another name and
#   the adapted file carries the compound SPDX line by hand.
# - Any other expression (a library moved to LGPL or MPL, say) means the
#   package is not ours to license here: its LICENSE file is left alone, and
#   its files get that expression as their header.
declare -A EXCEPTIONS=(
    # A port of wRPC's quinn transport (Apache-2.0 WITH LLVM-exception);
    # the upstream text is LICENSE-APACHE beside it.
    ["src/rust/wrpc-transport-iroh/Cargo.toml"]="AGPL-3.0-only AND Apache-2.0 WITH LLVM-exception"
)

# The SPDX id a manifest's `license` field must carry.
manifest_id() {
    echo "${EXCEPTIONS[$1]:-$SPDX_ID}"
}

# The header for a file: that of the nearest enclosing package that is wholly
# under another licence, else ours.
header_id() {
    local manifest dir best="" id="$SPDX_ID"
    for manifest in "${!EXCEPTIONS[@]}"; do
        [[ "${EXCEPTIONS[$manifest]}" == *"$SPDX_ID"* ]] && continue
        dir="$(dirname "$manifest")/"
        if [[ "$1" == "$dir"* && ${#dir} -gt ${#best} ]]; then
            best="$dir"
            id="${EXCEPTIONS[$manifest]}"
        fi
    done
    echo "$id"
}

cd "$(dirname "$0")/../.."

check=false
if [[ "${1:-}" == "--check" ]]; then
    check=true
elif [[ $# -gt 0 ]]; then
    echo "usage: $0 [--check]" >&2
    exit 2
fi

problems=0
report() {
    echo "$1"
    problems=$((problems + 1))
}

# ==============================================================================
# 1. LICENSE beside every manifest
# ==============================================================================

# Every directory with a package.json or Cargo.toml of ours. Submodule contents
# are not in the index, so the forks drop out here without a list.
mapfile -t manifests < <(git ls-files | grep -E '(^|/)(package\.json|Cargo\.toml)$')

for manifest in "${manifests[@]}"; do
    dir="$(dirname "$manifest")"
    [[ "$dir" == "." ]] && continue
    # A package wholly under another licence keeps its own LICENSE file.
    [[ "$(manifest_id "$manifest")" == *"$SPDX_ID"* ]] || continue
    if ! cmp -s LICENSE "$dir/LICENSE"; then
        if $check; then
            report "LICENSE missing or different: $dir/LICENSE"
        else
            cp LICENSE "$dir/LICENSE"
            echo "wrote $dir/LICENSE"
        fi
    fi
done

# ==============================================================================
# 2. SPDX headers
# ==============================================================================

# Source files only: code a reader might lift. Markdown, JSON (no comments),
# WIT (interfaces, mostly vendored WASI ones under wit/deps), templates and
# Astro components (frontmatter must open the file) are left out on purpose;
# their package's LICENSE covers them.
#
# Generated files are skipped too: a header would be lost on the next
# regeneration, and the hey-api client under ezfilter's api/generated is the
# generator's own MIT runtime code, not ours.
is_generated() {
    case "$1" in
        */generated/* | */.astro/*) return 0 ;;
    esac
    head -n 3 "$1" | grep -qiE 'do not edit|auto-generated'
}

mapfile -t sources < <(git ls-files | grep -E '\.(ts|tsx|js|mjs|cjs|rs|sh|css)$')

for file in "${sources[@]}"; do
    [[ -f "$file" ]] || continue
    is_generated "$file" && continue
    # An existing SPDX line (ours or an override) is left alone.
    head -n 5 "$file" | grep -q 'SPDX-License-Identifier:' && continue

    id="$(header_id "$file")"
    case "$file" in
        *.sh) line="# SPDX-License-Identifier: $id" ;;
        *.css) line="/* SPDX-License-Identifier: $id */" ;;
        *) line="// SPDX-License-Identifier: $id" ;;
    esac

    if $check; then
        report "SPDX header missing: $file"
        continue
    fi

    # A shebang has to stay the first line; the header goes right after it.
    tmp="$(mktemp "$file.XXXXXX")"
    if head -n 1 "$file" | grep -q '^#!'; then
        { head -n 1 "$file"; echo "$line"; tail -n +2 "$file"; } > "$tmp"
    else
        { echo "$line"; cat "$file"; } > "$tmp"
    fi
    # Keep the file's mode (executable scripts stay executable).
    chmod --reference="$file" "$tmp"
    mv "$tmp" "$file"
done

# ==============================================================================
# 3. Manifest `license` fields (checked, not written)
# ==============================================================================

if $check; then
    for manifest in "${manifests[@]}"; do
        case "$manifest" in
            *package.json)
                id="$(jq -r '.license // "none"' "$manifest")"
                ;;
            *Cargo.toml)
                # The root Cargo.toml is a virtual workspace with no package.
                grep -q '^\[package\]' "$manifest" || continue
                id="$(sed -n 's/^license *= *"\(.*\)"/\1/p' "$manifest" | head -n 1)"
                id="${id:-none}"
                ;;
        esac
        want="$(manifest_id "$manifest")"
        [[ "$id" == "$want" ]] || report "license field is $id, not $want: $manifest"
    done

    if [[ $problems -gt 0 ]]; then
        echo "$problems problem(s)" >&2
        exit 1
    fi
    echo "licence: all checked files carry $SPDX_ID"
fi
