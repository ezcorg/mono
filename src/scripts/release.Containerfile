# SPDX-License-Identifier: AGPL-3.0-only
# ==============================================================================
# The release builder: an Ubuntu 22.04 image that runs check-release.sh
# ==============================================================================
#
# Built and run by src/scripts/release-in-container.sh (read its header):
# it builds this image, then runs `check-release.sh` inside it on a clean
# clone of the commit, with the bundles copied to a directory on the host.
#
# Why Ubuntu 22.04: a Linux binary runs on a glibc at least as new as the
# one it was linked against, so the builder's glibc is the users' floor.
# 22.04's is 2.35 (Debian 12 has 2.36, Fedora 36+ newer); 20.04 (2.31)
# has no WebKitGTK 4.1, which Tauri 2 links. 24.04 (2.39) would leave out
# 22.04 and Debian 12, both still supported.
#
# Nothing of the builder's machine goes in: no CA, no proxy, no key. A
# network that re-signs TLS (a corporate or sandbox proxy) hands its CA in
# as the optional build secret `extra_ca`, which is added to the image's
# trust store; the proxy variables podman passes to a build by default
# (`--http-proxy`) are not stored in the image.
#
# Every artifact fetched here is pinned by its SHA-256 in an `ARG` and
# checked with `sha256sum -c` (`fetch_pinned` below): a changed file fails
# the build, naming the file and the digest it wanted. To move one, change
# its URL's version and its digest together. What is still fetched without
# a digest of ours: the apt packages (signed by Ubuntu's archive keys, apt
# checks them), the Rust toolchain (rustup checks each component against
# the channel manifest's hashes), the crates (Cargo.lock's checksums), the
# npm packages (pnpm-lock.yaml's integrity), pnpm itself (corepack's own
# integrity check against the npm registry), and what Bazel fetches for
# cel-cpp (its rules' archives, which carry their own digests).
#
# The base image by digest: `ubuntu:22.04` as pulled on 2026-11-18.
FROM docker.io/library/ubuntu:22.04@sha256:45e9ddc6895604674618a409ca9f73d301da8fdb75fe330e8e9a27b3b219e4ad

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8

# Tauri 2's Linux prerequisites (https://v2.tauri.app/start/prerequisites/),
# with what the bundles need (file, xdg-utils, patchelf, rpm; dpkg-dev's
# `dpkg-architecture` for newer bundlers' GTK plugin), then what this
# repository's builds need beside them:
#   git                         the clone, and cargo's git dependencies
#   clang, llvm                 `ring` for wasm32-unknown-unknown (iroh-web):
#                               gcc cannot target wasm
#   cmake, perl, pkg-config     sqlcipher's vendored OpenSSL, other -sys crates
#   libdbus-1-dev               ezdb's keyring (the Secret Service over D-Bus)
#   python3, unzip, zip, ca-certificates-java, openjdk-17-jre-headless
#                               Bazel (cel-cxx builds cel-cpp with it): its
#                               downloads trust the system's CAs through the
#                               Java trust store below
#   xvfb, xdotool, xauth, libgl1-mesa-dri, fonts-dejavu-core, dbus
#                               the smoke step: the apps on an Xvfb of their
#                               own, in a D-Bus session (dbus-run-session)
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential curl wget file xdg-utils patchelf rpm dpkg-dev \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
      libssl-dev libxdo-dev libsoup-3.0-dev libgtk-3-dev \
      ca-certificates git clang llvm lld cmake perl pkg-config libdbus-1-dev \
      python3 unzip zip ca-certificates-java openjdk-17-jre-headless \
      xvfb xdotool xauth libgl1-mesa-dri libegl1 fonts-dejavu-core dbus \
 && rm -rf /var/lib/apt/lists/*

# The optional extra CA (see the header). Installed with the system's own
# tool, so cargo, rustup, git and the Java trust store (ca-certificates-java's
# hook) all see it; node is pointed at the same bundle below.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then \
      cp /run/secrets/extra_ca /usr/local/share/ca-certificates/extra-ca.crt \
      && update-ca-certificates; \
    fi
# Bazel's own JDK has its own trust store; point it at the system's.
RUN printf 'startup --host_jvm_args=-Djavax.net.ssl.trustStore=/etc/ssl/certs/java/cacerts --host_jvm_args=-Djavax.net.ssl.trustStorePassword=changeit\n' \
      > /etc/bazel.bazelrc
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

# fetch_pinned <url> <sha256> <path>: the file at <path>, or the build
# fails with one line saying which file and which digest was wanted.
RUN printf '%s\n' '#!/bin/sh' 'set -eu' \
      'curl --proto "=https" --tlsv1.2 -sSfL -o "$3" "$1"' \
      'echo "$2  $3" | sha256sum -c --quiet - || { echo "fetch_pinned: $3 from $1 is not the pinned sha256 $2" >&2; rm -f "$3"; exit 1; }' \
      > /usr/local/bin/fetch_pinned \
 && chmod 755 /usr/local/bin/fetch_pinned

# Rust. The version is the dev shell's (rust-toolchain.toml says `stable`,
# and the flake's rust-overlay locks which stable): build-wasm.sh must
# rewrite the committed fixtures byte for byte, and another rustc builds
# other bytes, so "latest stable" would fail the gate's tree check. Bump it
# with the flake. RUSTUP_TOOLCHAIN overrides the toolchain file, which also
# names the Android targets this build does not need.
ARG RUST_VERSION=1.98.1
ENV RUSTUP_HOME=/opt/rustup \
    CARGO_HOME=/opt/cargo \
    RUSTUP_TOOLCHAIN=${RUST_VERSION} \
    CARGO_NET_GIT_FETCH_WITH_CLI=true \
    PATH=/opt/cargo/bin:/opt/node/bin:$PATH
# rustup-init itself, by version and digest (not `sh.rustup.rs | sh`).
ARG RUSTUP_VERSION=1.29.3
ARG RUSTUP_SHA256=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
RUN fetch_pinned "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init" \
      "${RUSTUP_SHA256}" /tmp/rustup-init \
 && chmod 755 /tmp/rustup-init \
 && /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain "${RUST_VERSION}" \
      --target wasm32-wasip2 --target wasm32-unknown-unknown \
 && rm /tmp/rustup-init

# As the dev shell: clang for wasm32-unknown-unknown's C only, host builds
# keep `cc`.
ENV CC_wasm32_unknown_unknown=clang \
    AR_wasm32_unknown_unknown=llvm-ar

# wasm-bindgen-cli at Cargo.lock's `wasm-bindgen` version (iroh-web's
# build-wasm.sh refuses another).
ARG WASM_BINDGEN_VERSION=0.2.114
RUN cargo install --locked wasm-bindgen-cli --version "${WASM_BINDGEN_VERSION}" \
 && rm -rf /opt/cargo/registry /opt/cargo/git

# Node at the dev shell's version (nodejs_22 in the flake's nixpkgs), pnpm
# at package.json's `packageManager`, through corepack (its download kept
# out of ~/.cache, which the run mounts a volume over).
ARG NODE_VERSION=22.23.3
# The tarball's line in nodejs.org's SHASUMS256.txt for that version.
ARG NODE_SHA256=df450af89261115ef9f9e3830c3eeb2cc9213b63c720b1af623cb5dcbe2e02de
ARG PNPM_VERSION=10.10.0
ENV COREPACK_HOME=/opt/corepack
RUN mkdir -p /opt/node \
 && fetch_pinned "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
      "${NODE_SHA256}" /tmp/node.tar.xz \
 && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 \
 && rm /tmp/node.tar.xz \
 && corepack enable \
 && corepack prepare "pnpm@${PNPM_VERSION}" --activate \
 && pnpm --version

# Git refuses a repository owned by another user (the bundles' clones are
# root's, as is everything here), and the clone's submodules come from
# local bundles (file protocol).
RUN git config --system safe.directory '*' \
 && git config --system protocol.file.allow always

# Bazel, on PATH at the version cel-build-utils downloads for itself
# (8.3.1; it takes any 8.x on PATH). Its own download goes through
# reqwest with webpki's roots only, which a re-signing network's CA is not
# among; curl trusts the system's store. The digest is pinned here (it
# matched the release's own `.sha256` on 2026-11-18), not read from the
# same place as the file.
ARG BAZEL_VERSION=8.3.1
ARG BAZEL_SHA256=17247e8a84245f59d3bc633d0cfe0a840992a7760a11af1a30012d03da31604c
RUN fetch_pinned "https://github.com/bazelbuild/bazel/releases/download/${BAZEL_VERSION}/bazel-${BAZEL_VERSION}-linux-x86_64" \
      "${BAZEL_SHA256}" /usr/local/bin/bazel \
 && chmod 755 /usr/local/bin/bazel

# The AppImage runtime, fetched here rather than by the bundle step. The
# AppImage step's appimagetool (linuxdeploy-plugin-appimage) downloads it
# on every run unless LDAI_RUNTIME_FILE names one, and its downloader
# refuses a chunked reply ("downloaded data size of 944632 does not match
# content-length of -1"), which is what this VM's proxy sends: the tray's
# AppImage failed so in the first full run here. It is the first code of
# every shipped AppImage to run on a user's machine, so it is pinned: the
# type2 runtime has only a rolling `continuous` release, whose file changes
# under the same URL; when it does, the build fails here until the digest
# is moved on purpose (the one in the bundles shipped from the run of
# 2026-11-18).
ARG APPIMAGE_RUNTIME_URL=https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64
ARG APPIMAGE_RUNTIME_SHA256=617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46
RUN mkdir -p /opt/appimage \
 && fetch_pinned "${APPIMAGE_RUNTIME_URL}" "${APPIMAGE_RUNTIME_SHA256}" /opt/appimage/runtime-x86_64
ENV LDAI_RUNTIME_FILE=/opt/appimage/runtime-x86_64

# The tools tauri-bundler's AppImage step would download into
# ~/.cache/tauri on first use (`linuxdeploy.rs`, `prepare_tools`: only when
# missing, never checked), pinned here and copied over the run's cache
# before each build by release-in-container.sh, so the ones used are these
# whatever an earlier run left in the cache volume. The two plugin scripts
# come from a branch (`master`), the plugin AppImage from `continuous`:
# a change upstream fails the build here, as for the runtime.
ARG TAURI_APPRUN_SHA256=f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f
ARG TAURI_LINUXDEPLOY_SHA256=e762bea85c8eb0d4b3508d46e5c1f037f717d0f9303ae3b4aafc8b04991fa1ef
ARG TAURI_PLUGIN_GTK_SHA256=7804c9eef13e59bf2783aad9882ef9db8f3f3f9e8d631874b1d348d550a3693f
ARG TAURI_PLUGIN_GSTREAMER_SHA256=c107b49d84edbffc6ab226ed1007e0626a4f7aa2c3a36b7782bef62351d49e94
ARG TAURI_PLUGIN_APPIMAGE_SHA256=49d6a17160675a6bd1781699aae6bdf7692d98552e02a3671d2183d10547842e
RUN mkdir -p /opt/tauri-tools && cd /opt/tauri-tools \
 && fetch_pinned https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-x86_64 \
      "${TAURI_APPRUN_SHA256}" AppRun-x86_64 \
 && fetch_pinned https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy/linuxdeploy-x86_64.AppImage \
      "${TAURI_LINUXDEPLOY_SHA256}" linuxdeploy-x86_64.AppImage \
 && fetch_pinned https://raw.githubusercontent.com/tauri-apps/linuxdeploy-plugin-gtk/master/linuxdeploy-plugin-gtk.sh \
      "${TAURI_PLUGIN_GTK_SHA256}" linuxdeploy-plugin-gtk.sh \
 && fetch_pinned https://raw.githubusercontent.com/tauri-apps/linuxdeploy-plugin-gstreamer/master/linuxdeploy-plugin-gstreamer.sh \
      "${TAURI_PLUGIN_GSTREAMER_SHA256}" linuxdeploy-plugin-gstreamer.sh \
 && fetch_pinned https://github.com/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/continuous/linuxdeploy-plugin-appimage-x86_64.AppImage \
      "${TAURI_PLUGIN_APPIMAGE_SHA256}" linuxdeploy-plugin-appimage.AppImage \
 && chmod 755 ./* \
 && sha256sum ./* > SHA256SUMS

WORKDIR /build
