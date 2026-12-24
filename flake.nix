# The workspace dev shell: the pinned Rust toolchain (rust-toolchain.toml),
# Node and pnpm, and the system libraries the crates link against. CI jobs on
# the self-hosted pools enter it with `nix develop -c <command>`; the same
# shell works on a laptop.
#
# Per-project flakes (src/apps/witmproxy, src/rust/wrpc) stay as they are;
# this is the lowest common denominator for the whole monorepo.
{
  description = "ezcorg mono: workspace dev shell";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { self, nixpkgs, rust-overlay }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" "x86_64-darwin" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f system);
      toolchainFile = builtins.fromTOML (builtins.readFile ./rust-toolchain.toml);
    in {
      devShells = forAll (system:
        let
          pkgs = import nixpkgs { inherit system; overlays = [ rust-overlay.overlays.default ]; };
          inherit (pkgs) lib stdenv;
          # rust-toolchain.toml, plus the Apple targets a macOS host cross-builds
          # for (witm ships x86_64 and arm64 macOS binaries from one runner).
          rust = pkgs.rust-bin.fromRustupToolchain (toolchainFile.toolchain // {
            targets = toolchainFile.toolchain.targets
              ++ lib.optionals stdenv.isDarwin [ "x86_64-apple-darwin" "aarch64-apple-darwin" ];
          });
          # The libraries Playwright's own Chromium and Firefox downloads load
          # (`playwright install chromium firefox`). Those binaries expect a
          # conventional Linux, so on NixOS they run through nix-ld, whose
          # default library set (the host's `programs.nix-ld.libraries`) lacks
          # most of these. They are not put on LD_LIBRARY_PATH for the whole
          # shell: only src/scripts/pw-browser.sh hands them to nix-ld, for the
          # browser it starts. Resolved here, from the locked nixpkgs, so no
          # script names a store path. nixpkgs' own `playwright-driver.browsers`
          # would need no nix-ld, but it is pinned to nixpkgs' Playwright (1.59
          # in nixos-26.05), and the packages' Playwright (1.63) refuses another
          # build of its browsers.
          playwrightLibs = with pkgs; [
            glib nss nspr dbus cups at-spi2-core alsa-lib expat libdrm libgbm
            libxkbcommon libglvnd libepoxy wayland
            gtk3 pango cairo harfbuzz freetype fontconfig gdk-pixbuf graphite2
            fribidi libthai libdatrie pixman libpng zlib bzip2 brotli libxml2
            libffi pcre2 libselinux util-linux stdenv.cc.cc
            libx11 libxcb libxcb-util libxau libxdmcp libxext libxfixes libxi
            libxrandr libxrender libxcomposite libxdamage libxcursor libxinerama
            libxtst libxt libxshmfence
          ];
          # What the Tauri apps (eznote, the icanhaz tray) link on Linux:
          # WebKitGTK and its stack, found through pkg-config. The tray icon
          # is dlopened at run time (libappindicator-sys), so that one library
          # also goes on LD_LIBRARY_PATH below.
          tauriLibs = with pkgs; [
            webkitgtk_4_1 libsoup_3 gtk3 glib cairo pango gdk-pixbuf librsvg
            harfbuzz at-spi2-atk openssl libayatana-appindicator
          ];
        in {
          default = pkgs.mkShell {
            name = "mono";
            packages = with pkgs; [
              rust
              nodejs_22
              pnpm_10          # pnpm switches itself to package.json's packageManager version
              pkg-config
              cmake
              gnumake
              just
              git
              wasm-tools
              wkg              # icanhaz's WIT deps (`wkg wit fetch`), the plugin WIT package (publish-wit.sh)
              # Portable Linux release binaries from a NixOS host (build-witm.sh,
              # ZIGBUILD=1): `cargo zigbuild` links against glibc 2.28 instead of
              # the Nix store's. It brings its own zig.
              cargo-zigbuild
              perl             # openssl-src (vendored by sqlcipher) configures with perl
              shellcheck       # AGENTS.md: every shell script goes through it
              cargo-deny       # `just deny`: advisories, licences, sources
              # iroh-web's build-wasm.sh wants wasm-bindgen-cli at exactly the
              # version Cargo.lock pins for the `wasm-bindgen` crate, and
              # markdown-editor (so eznote) builds on it. Move both together.
              wasm-bindgen-cli_0_2_114
            ] ++ lib.optionals stdenv.isDarwin [ libiconv ]
              # Browser for the vitest browser tests; the Linux CI image also
              # exposes it as /usr/bin/google-chrome for configs that hardcode it.
              # dbus: ezdb's keyring reaches the Secret Service over D-Bus, and
              # libdbus-sys finds dbus-1 through pkg-config.
              ++ lib.optionals stdenv.isLinux ([ chromium dbus ] ++ tauriLibs);
            shellHook = ''
              export CARGO_NET_GIT_FETCH_WITH_CLI=true
              # Tools the scripts `cargo install` on demand (wasmsign2). After
              # the shell's own, so a rustup proxy or an older wasm-bindgen
              # there does not shadow the pinned ones.
              export PATH="$PATH:$HOME/.cargo/bin"
              # iroh-web (src/rust/iroh-web) builds `ring` for wasm32-unknown-unknown,
              # whose C only clang can target; gcc cannot. Unwrapped, so Nix's
              # cc-wrapper adds no host flags to a wasm compile, and only the wasm
              # target is pointed at it: host builds keep `cc`, and nothing joins PATH.
              export CC_wasm32_unknown_unknown=${pkgs.llvmPackages.clang-unwrapped}/bin/clang
              export AR_wasm32_unknown_unknown=${pkgs.llvmPackages.bintools-unwrapped}/bin/llvm-ar
            '' + lib.optionalString stdenv.isLinux ''
              # Read by src/scripts/pw-browser.sh (see playwrightLibs above).
              export PLAYWRIGHT_NIX_LD_LIBRARY_PATH=${lib.makeLibraryPath playwrightLibs}
              export LD_LIBRARY_PATH=${lib.makeLibraryPath [ pkgs.libayatana-appindicator ]}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
            '';
          };
        });

      formatter = forAll (system: nixpkgs.legacyPackages.${system}.nixfmt-rfc-style);
    };
}
