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
FROM docker.io/library/ubuntu:22.04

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
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain "${RUST_VERSION}" \
        --target wasm32-wasip2 --target wasm32-unknown-unknown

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
ARG PNPM_VERSION=10.10.0
ENV COREPACK_HOME=/opt/corepack
RUN mkdir -p /opt/node \
 && curl -sSfL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
      | tar -xJ -C /opt/node --strip-components=1 \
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
# among; curl trusts the system's store.
ARG BAZEL_VERSION=8.3.1
RUN cd /tmp \
 && curl -sSfLO "https://github.com/bazelbuild/bazel/releases/download/${BAZEL_VERSION}/bazel-${BAZEL_VERSION}-linux-x86_64" \
 && curl -sSfLO "https://github.com/bazelbuild/bazel/releases/download/${BAZEL_VERSION}/bazel-${BAZEL_VERSION}-linux-x86_64.sha256" \
 && sha256sum -c "bazel-${BAZEL_VERSION}-linux-x86_64.sha256" \
 && install -m 755 "bazel-${BAZEL_VERSION}-linux-x86_64" /usr/local/bin/bazel \
 && rm "bazel-${BAZEL_VERSION}-linux-x86_64"*

# The AppImage runtime, fetched here rather than by the bundle step. The
# AppImage step's appimagetool (linuxdeploy-plugin-appimage) downloads it
# on every run unless LDAI_RUNTIME_FILE names one, and its downloader
# refuses a chunked reply ("downloaded data size of 944632 does not match
# content-length of -1"), which is what this VM's proxy sends: the tray's
# AppImage failed so in the first full run here.
# TODO: the type2 runtime has only a rolling `continuous` release; pin a
# digest once it has versioned ones.
RUN mkdir -p /opt/appimage \
 && curl -sSfL -o /opt/appimage/runtime-x86_64 \
      https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64 \
 && sha256sum /opt/appimage/runtime-x86_64
ENV LDAI_RUNTIME_FILE=/opt/appimage/runtime-x86_64

WORKDIR /build
