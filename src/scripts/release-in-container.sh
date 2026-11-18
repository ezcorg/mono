#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# ==============================================================================
# The release gate in a container, so the bundles do not depend on the
# builder's desktop
# ==============================================================================
#
#   src/scripts/release-in-container.sh [--out <dir>] [--engine podman|docker]
#                                       [--extra-ca <pem>] [-- <check-release.sh args>]
#
# Builds the image src/scripts/release.Containerfile describes (Ubuntu
# 22.04, glibc 2.35: its header says why), then runs check-release.sh
# inside it, the same gate, on a clean clone of this checkout's HEAD:
#
#   - The commit goes in as git bundles (the repository's HEAD and each
#     submodule's checked-out commit), mounted read-only; inside, they are
#     cloned to /build/mono. So what is built is the commit, not the working
#     tree: uncommitted changes are left out (said, not refused), and a
#     submodule not at the commit the repository records is refused.
#   - The cargo target directory is /build/target, outside the clone, on a
#     named volume (`mono-release-target`), as are cargo's registry and the
#     caches (Bazel's and Tauri's tools in ~/.cache, pnpm's store): a second
#     run is warm. `<engine> volume rm mono-release-target
#     mono-release-cargo mono-release-cache mono-release-pnpm` makes the
#     next one cold.
#   - Each app's bundles are collected by src/scripts/release-tauri.sh into
#     `<dir>/<app>/` (default `dist/release-container/` here), a host
#     directory mounted read-write: the only thing the run writes on the
#     host.
#   - The smoke step runs too, on an Xvfb inside, under a D-Bus session of
#     its own (eznote's single-instance lock is a D-Bus name).
#
# The check-release.sh arguments default to none: every bundle, AppImages
# included, which this image can make.
#
# Nothing of the caller's environment goes in but the proxy variables
# (HTTP_PROXY, HTTPS_PROXY, NO_PROXY, either case), when set: no provider
# key, no HOME. `--extra-ca <pem>` hands in a CA for a network that
# re-signs TLS (installed into the image's trust store at build time as a
# build secret, not written into the Containerfile).
#
# Run once whole (2026-11-18, on f5a2a750, this repository's NixOS VM):
# podman 5.8.6 rootful, behind a TLS-re-signing proxy with `--extra-ca`;
# 28 minutes on a target volume two failed runs had warmed, all six
# bundles (deb, rpm, AppImage per app) in the output directory, the
# smoke and the tree check passed. Not run: docker, rootless podman, the
# image built without `--extra-ca`, a run on another host.
#
# Needs podman or docker with BuildKit, git, and network access for the
# image's packages and the build's downloads. The stage (the bundles,
# about 200 MB, most of it the repository's history) is a temporary
# directory under $TMPDIR, removed at the end. A podman installed by hand
# (not a distribution's package) needs an /etc/containers/policy.json:
# `{"default":[{"type":"insecureAcceptAnything"}]}` accepts any image, as
# distributions' default does. The base image is named in full
# (docker.io/library/...), so no registries.conf is needed.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

usage() { sed -n '8,9p' "$0" | sed 's/^#   //'; }

out=$root/dist/release-container engine='' extra_ca=''
while [ $# -gt 0 ]; do
  case $1 in
    --out) [ $# -ge 2 ] || { usage >&2; exit 64; }; out=$2; shift 2 ;;
    --engine) [ $# -ge 2 ] || { usage >&2; exit 64; }; engine=$2; shift 2 ;;
    --extra-ca) [ $# -ge 2 ] || { usage >&2; exit 64; }; extra_ca=$2; shift 2 ;;
    --) shift; break ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit 64 ;;
  esac
done
gate_args=("$@")

if [ -z "$engine" ]; then
  if command -v podman > /dev/null; then engine=podman
  elif command -v docker > /dev/null; then engine=docker
  else echo "release-in-container: neither podman nor docker is installed" >&2; exit 1
  fi
fi
case $engine in podman | docker) ;; *) usage >&2; exit 64 ;; esac
[ -z "$extra_ca" ] || [ -s "$extra_ca" ] || { echo "release-in-container: no CA at $extra_ca" >&2; exit 1; }

# The engine runs with the provider keys removed from its environment, so
# nothing it starts can see them even by accident; what reaches the
# container is only what is passed below.
engine_cmd=(env -u ICANHAZ_ANTHROPIC_API_KEY -u ICANHAZ_OPENAI_API_KEY "$engine")
proxy_args=()
for name in HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy; do
  [ -z "${!name:-}" ] || proxy_args+=(--env "$name=${!name}")
done
build_proxy_args=("${proxy_args[@]/#--env/--build-arg}")

# ------------------------------------------------------------------------------
# The commit, as bundles
# ------------------------------------------------------------------------------

stage=$(mktemp -d "${TMPDIR:-/tmp}/release-in-container.XXXXXX")
trap 'rm -rf "$stage"' EXIT

[ -z "$(git status --porcelain)" ] ||
  echo "release-in-container: the tree has uncommitted changes; building HEAD ($(git rev-parse --short HEAD)) without them"

git bundle create "$stage/mono.bundle" HEAD 2> /dev/null
# One bundle per submodule, named by its path with / as _, and the list
# (name, path) for the inside to configure. A submodule not checked out, or
# at another commit than HEAD records, would build something HEAD is not.
: > "$stage/submodules"
while read -r status path _; do
  case $status in
    -*) echo "release-in-container: submodule $path is not checked out: git submodule update --init" >&2; exit 1 ;;
    +*) echo "release-in-container: submodule $path is not at the commit HEAD records" >&2; exit 1 ;;
  esac
  name=$(git config -f .gitmodules --get-regexp '^submodule\..*\.path$' | awk -v p="$path" '$2 == p { sub(/^submodule\./, "", $1); sub(/\.path$/, "", $1); print $1 }')
  git -C "$path" bundle create "$stage/${path//\//_}.bundle" HEAD 2> /dev/null
  echo "$name $path" >> "$stage/submodules"
done < <(git submodule status)

# What runs inside: the clone, its submodules from the bundles, the gate.
# (pnpm's store is named on the run's command line: left to itself, pnpm
# keeps it on the project's filesystem, the container's, so the volume
# would stay empty.)
cat > "$stage/inside.sh" << 'INSIDE'
set -euo pipefail
git clone --quiet /stage/mono.bundle /build/mono
cd /build/mono
while read -r name path; do
  git config "submodule.$name.url" "/stage/${path//\//_}.bundle"
  git submodule update --init --quiet -- "$path"
done < /stage/submodules
echo "release-in-container: building $(git rev-parse --short HEAD) on $(. /etc/os-release && echo "$PRETTY_NAME"), $(ldd --version | head -n1)"
export CARGO_TARGET_DIR=/build/target RELEASE_DIR=/out
exec dbus-run-session -- src/scripts/check-release.sh "$@"
INSIDE

# ------------------------------------------------------------------------------
# The image, then the run
# ------------------------------------------------------------------------------

image=mono-release:ubuntu22.04
secret_args=()
[ -z "$extra_ca" ] || secret_args=(--secret "id=extra_ca,src=$extra_ca")
echo "== image: $engine build $image"
"${engine_cmd[@]}" build --network host "${build_proxy_args[@]}" "${secret_args[@]}" \
  -t "$image" -f src/scripts/release.Containerfile src/scripts

mkdir -p "$out"
echo "== run: check-release.sh ${gate_args[*]} (bundles to $out)"
"${engine_cmd[@]}" run --rm --network host --init "${proxy_args[@]}" \
  -v "$stage:/stage:ro" -v "$out:/out" \
  -v mono-release-target:/build/target -v mono-release-cargo:/opt/cargo/registry \
  -v mono-release-cache:/root/.cache -v mono-release-pnpm:/root/.local/share/pnpm \
  --env npm_config_store_dir=/root/.local/share/pnpm/store \
  "$image" bash /stage/inside.sh "${gate_args[@]}"
echo "release-in-container: the bundles are in $out"
