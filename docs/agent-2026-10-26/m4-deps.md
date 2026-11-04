# Mission 4, stream `deps`: the Rust dependency trees

Branch `wip/deps` from a36e7f45. The maintainer: "Analyze our Rust
projects, and look for free ways to reduce/deduplicate their
dependencies. What libraries/frameworks are being used which are
bringing in a lot of additional dependencies?"

## Headline

- **Free, applied** (eight commits): 1235 -> 1205 packages in the
  lockfile, 148 -> 142 crate names in two or more versions; on Linux
  1031 -> 1001 packages compiled, 107 -> 101 duplicated names.
  witmproxy and eznote now compile one crypto library (`ring`) instead
  of two (AWS-LC's C build, `aws-lc-sys`, is 69 s of a cold check).
- **Not free, the plan** (below): the big costs are C builds and two
  frameworks. The vendored OpenSSL behind SQLCipher (191 s, the single
  slowest unit), AWS-LC kept alive in icanhaz-host by `oci-client`
  (69 s), SQLite compiled twice for sqlx's macros (49 s + 31 s), five
  versions of the wasm-tools crates (about 100 s of `wit-parser` /
  `wasmparser` / `wit-component` alone), and Tauri (189 crates nothing
  else needs) and salvo (55) as the two frameworks that bring the most.
- **Found on the way**: `cargo check` and `cargo clippy` of the whole
  workspace work here after all. `cel-cxx-ffi`'s build script skips
  the Bazel build when `CEL_CXX_FFI_SKIP_BUILD` is set (and by itself
  under clippy), which earlier missions took as "cannot be checked".
  Linking (tests, binaries) of the members that reach `cel-cxx` still
  cannot.

## How it was measured

- `src/scripts/rust-dep-weight.py` (committed): reads `cargo metadata
  --filter-platform x86_64-unknown-linux-gnu` and prints the totals,
  every duplicated name with the direct parents of each version, and
  each direct dependency's weight two ways: its closure (every crate it
  reaches) and its **exclusive** count (the crates that would leave the
  resolve if no member depended on it, from a second reachability walk
  with those edges cut). Exclusive is what a removal buys; closure
  overstates what is shared (`syn`, `serde`, `tokio`, `rustls`).
- Lockfile numbers count every platform (the `windows-*` and `objc2`
  families); "Linux" numbers count what a build here compiles.
- Per-product closures: `cargo tree -p <crate> -e no-dev --prefix none
  | sort -u` (no-dev so a member's test-only crates and their features
  do not count against its binary).
- Build times: `cargo check --workspace --all-targets -j 4 --timings`
  in a fresh target dir: 7 min 53 s, 1605 units (the HTML is not
  committed; the numbers quoted here are from it). A full `cargo build`
  was not timed: the check already shows where the time goes (the C
  build scripts run in check too), and `cel-cxx-ffi` cannot build.
  After the reductions the same cold check is 1568 units (37 fewer)
  and took 12 min 46 s, but with the machine's load average at 30-44
  from the other streams' browsers (every unit ran about 1.6x slower
  than in the first run, `openssl-sys` 248 s against 191 s), so the two
  wall times do not compare; the per-unit figures quoted below are from
  the first, quieter run.
- Unused crates: no `cargo udeps` in the dev shell, so each member's
  manifest was read against its own `.rs` files (an identifier search
  for every dependency name), then removed and checked.
- Default features: each heavy dependency's `[features] default` read
  from the registry source and compared with what the code calls; for
  wasmtime and iroh, each default feature was turned off one at a time
  in a copy of the tree and the resolve re-counted.

## The free reductions, applied

| commit | what | lockfile packages | dup names (lock / Linux) |
|---|---|---|---|
| (start) | a36e7f45 | 1235 | 148 / 107 |
| 344e15e1 | drop dependencies no source names | 1230 | 148 / 107 |
| 4f011115 + 1fd698dd | icanhaz-host on `notify` 8, `portable-pty` 0.9, `wit-parser` 0.254; ezfilter on `which` 8 | 1214 | 143 / 102 |
| 0d6581b4 | sqlx without TLS (SQLite only) | 1213 | 142 / 101 |
| a410a39a | witmproxy: `opentelemetry-otlp` without the HTTP exporter | 1212 | 142 / 101 |
| 99475475 | witmproxy: salvo on `ring`, not `aws-lc-rs` (and without `test`) | 1212 | 142 / 101 |
| b5cf758f | witmproxy: `rustls`, `tokio-rustls`, `reqwest` without AWS-LC | 1212 | 142 / 101 |
| f281512a | wasmtime declared once in `[workspace.dependencies]`, without `cache` and `profiling` | 1205 | 142 / 101 |
| eef033be | eznote: link previews over `ring` instead of AWS-LC | 1205 | 142 / 101 |

Per product (unique crates compiled on Linux, no dev-dependencies):

| product | before | after |
|---|---|---|
| witmproxy | 580 | 564 |
| icanhaz-host | 579 | 557 |
| icanhaz-app | 780 | 762 |
| eznote | 401 | 397 |
| ezfilter | 360 | 358 |
| ezdb | 150 | 143 |
| mono-cicd | 40 | 33 |
| iroh-web | 268 | 268 |

C builds per product after (before, witmproxy and eznote both compiled
`aws-lc-sys`; witmproxy and icanhaz-host `ittapi-sys`): witmproxy
compiles `openssl-sys` (SQLCipher) and no longer `aws-lc-sys` or
`ittapi-sys`; eznote compiles neither; icanhaz-host still compiles
`aws-lc-sys` (`oci-client`) and `openssl-sys`.

These savings hold when a package is built alone (`cargo build -p
witmproxy`, `-p eznote`, the release builds). `cargo build --workspace`
unifies features across every member it builds, so AWS-LC still comes
in there, through witmproxy-test's and ezfilter-e2e's `reqwest`
`rustls` and through icanhaz-host's `oci-client` (plan item 1).

What each one is, and the decisions:

- **Unused declarations** (witmproxy: `hyper-rustls`, `rustls-pemfile`,
  `rustls-native-certs`, `x509-parser`, `tower`, `tower-http`,
  `tokio-test`; witmproxy-test: `serde`, `rustls`, `tokio-test`;
  ezfilter-e2e: `serde`, `tokio-test`; mono-cicd: `serde`,
  `serde_json`; ezcap: `anyhow`; icanhaz-host: dev `rustls`). Kept on
  purpose: `libsqlite3-sys` in witmproxy and ezdb (no source names it;
  it exists to switch on `bundled-sqlcipher-vendored-openssl` for
  sqlx's copy), and eznote's and icanhaz-app's exact `tauri-runtime` /
  `wry` pins (their comment says why).
- **Version unification**: four crates were resolved twice because one
  member asked for an older major. `wit-parser` 0.254 renamed
  `TypeDefKind::FixedSizeList` to `FixedLengthList` and made a
  function's params `Param` structs; `scaffold.rs` follows (1fd698dd;
  the generated code is unchanged). icanhaz-host's own `reqwest` 0.12
  was not moved to 0.13. 4f011115's message says `oci-client` 0.17 pins
  0.12; that is wrong: `oci-client` 0.17 depends on 0.13, and
  icanhaz-host is the only runtime user of 0.12 (0.12 otherwise stays
  only through `cel-cxx-ffi`'s build-script dependencies,
  `cel-build-utils` and `downloader`). The real reason to leave it: on
  0.13 the host's `rustls-tls` becomes `rustls`, which moves its root
  store from the bundled webpki roots to the platform verifier (and adds
  AWS-LC as the provider), a change in which servers the host trusts
  that wants its own decision. Plan item 8.
- **sqlx without TLS**: `runtime-tokio-rustls` is `runtime-tokio` plus
  `tls-rustls-ring`, and TLS in sqlx serves Postgres/MySQL connections;
  the only driver on is SQLite. sqlx's closure 174 -> 161.
- **OTLP**: witmproxy builds its exporters with `.with_tonic()` only;
  the defaults added the HTTP/protobuf exporter and a blocking `reqwest`
  0.12. The dependency names `grpc-tonic`, `trace`, `metrics`, `logs`,
  `internal-logs`. Closure 156 -> 90.
- **One crypto library in witmproxy**: it installs `ring` as the rustls
  process default, but salvo's defaults (`aws-lc-rs`), the
  default features of its own `rustls` and `tokio-rustls`, and
  `reqwest`'s `rustls` feature (an AWS-LC fallback provider) each
  compiled AWS-LC. Now `ring` throughout; `reqwest` takes
  `rustls-no-provider` and `main` installs `ring` before the CLI runs.
  The trade-off: a `reqwest::Client` built before any install panics. The
  binary installs first thing, `Witmproxy::start` still does, and a
  dev-dependency on `reqwest` with `rustls` keeps the fallback for unit
  tests (dev features apply to test builds only). `prefer-post-quantum`
  went with rustls's defaults; it only reorders AWS-LC's key exchange,
  which witmproxy never selected.
- **wasmtime**: one declaration in the root `[workspace.dependencies]`
  with witmproxy's exact pin (icanhaz-host had `48`, which resolved to
  the same 48.0.1, and must unify with `wrpc-wasmtime`'s anyway).
  Default features off, named back minus `cache` (the compiled-module
  cache, never configured) and `profiling` (perf/VTune hooks, never
  set; `ittapi-sys` is a C build). Measured one at a time, the other
  defaults that remove anything are `parallel-compilation` (3 crates,
  but compile speed) and `cranelift` (needed); the rest remove nothing.
- **eznote over ring**: the link preview is eznote's only TLS user. The
  crate count does not move (`aws-lc-rs`, `aws-lc-sys` out; `ring`,
  `untrusted` in); the gain is about a minute of cold build.
  `run()` installs `ring` first thing (fix round: Tauri's own `reqwest`
  0.13, on the mobile dev-server asset path, shares the unified
  `rustls-no-provider` features and would otherwise panic), and
  `fetch_preview_untimed` repeats the install for callers that skip
  `run()`, the tests.

Not done, though they looked free:

- `tokio` `full` (witmproxy, the e2e crates, test-only elsewhere): the
  extra features add almost no crates; not worth the list.
- iroh's defaults in icanhaz-host and wrpc-transport-iroh: turning off
  `metrics`, `fast-apple-datapath` or `tls-ring` removes nothing;
  `portmapper` removes 4 crates (`portmapper`, `igd-next`, `attohttpc`,
  `xmltree`) but turns off UPnP/NAT-PMP port mapping, which changes
  how often peers connect directly. A behaviour decision; iroh-web
  already has it off.
- `wasmtime-wasi-http`'s `default-send-request`: witmproxy never calls
  `default_send_request`, but the default hooks route a guest's
  outgoing `wasi:http` request through it; off, plugins' outbound HTTP
  would fail. A behaviour decision.
- Tauri plugins: each one's exclusive weight is 0-6 crates (the weight
  is Tauri itself); all are used.

## The tables (after; before in the commits' numbers)

The twenty heaviest direct dependencies by the crates only they bring
(exclusive), Linux:

| direct dependency | exclusive | closure | kinds | used by |
|---|---|---|---|---|
| iroh 1.0.2 | 66 | 304 | normal | icanhaz-host, iroh-web, wrpc-transport-iroh |
| salvo 0.89.3 | 55 | 310 | normal | witmproxy |
| sqlx 0.8.6 | 22 | 161 | normal | ezdb, icanhaz-broker, witmproxy |
| cel-cxx 0.2.4 | 17 | 196 | normal | ezcap, witmproxy |
| fantoccini 0.22.1 | 17 | 166 | normal | ezfilter-e2e, witmproxy-test |
| keyring 3.6.3 | 17 | 106 | normal | ezdb |
| appium-client 0.2.2 | 9 | 113 | normal | witmproxy-test |
| wasmsign2 0.2.6 | 8 | 26 | normal | witmproxy |
| wit-bindgen 0.61.1 | 7 | 83 | normal | wasm-test-component, witmproxy, witmproxy-plugin-adversarial, witmproxy-plugin-noop, witmproxy-plugin-noshorts |
| async-compression 0.4.35 | 7 | 46 | normal | witmproxy |
| service-manager 0.11.0 | 7 | 39 | normal | witmproxy |
| tauri-plugin-global-shortcut 2.3.2 | 6 | 362 | normal | eznote |
| oci-wasm 0.6.0 | 6 | 248 | normal | icanhaz-host |
| opentelemetry-otlp 0.30.0 | 6 | 90 | normal | witmproxy |
| qrcode 0.14.1 | 6 | 9 | normal | witmproxy |
| tauri-plugin-opener 2.5.2 | 5 | 397 | normal | ezfilter, eznote |
| askama 0.15.5 | 5 | 19 | normal | witmproxy |
| portable-pty 0.9.0 | 5 | 19 | normal | eznote, icanhaz-host |
| wit-bindgen-wrpc 0.11.0 | 4 | 68 | normal | icanhaz-broker, icanhaz-host |
| notify 8.2.0 | 4 | 11 | normal | icanhaz-host, witmproxy |

The same, by closure (what each one reaches, shared crates included):

| direct dependency | exclusive | closure | kinds | used by |
|---|---|---|---|---|
| tauri-plugin-opener 2.5.2 | 5 | 397 | normal | ezfilter, eznote |
| tauri-plugin-notification 2.3.3 | 2 | 397 | normal | icanhaz-app |
| tauri-plugin-global-shortcut 2.3.2 | 6 | 362 | normal | eznote |
| tauri-plugin-dialog 2.6.0 | 2 | 356 | normal | ezfilter |
| tauri-plugin-fs 2.4.5 | 0 | 354 | normal | eznote |
| tauri 2.10.3 | 0 | 352 | normal | ezfilter, eznote, icanhaz-app |
| salvo 0.89.3 | 55 | 310 | normal | witmproxy |
| iroh 1.0.2 | 66 | 304 | normal | icanhaz-host, iroh-web, wrpc-transport-iroh |
| tauri-runtime 2.10.1 | 0 | 301 | normal | eznote, icanhaz-app |
| oci-wasm 0.6.0 | 6 | 248 | normal | icanhaz-host |
| oci-client 0.17.0 | 0 | 239 | normal | icanhaz-host |
| tauri-build 2.6.3 | 0 | 231 | build | ezfilter, eznote, icanhaz-app |
| wasmtime-wasi-http 48.0.1 | 1 | 228 | normal | witmproxy |
| wrpc-wasmtime 0.1.0 | 1 | 216 | normal | icanhaz-host |
| wasmtime-wasi 48.0.1 | 0 | 203 | normal | icanhaz-host, witmproxy |
| cel-cxx 0.2.4 | 17 | 196 | normal | ezcap, witmproxy |
| fantoccini 0.22.1 | 17 | 166 | normal | ezfilter-e2e, witmproxy-test |
| sqlx 0.8.6 | 22 | 161 | normal | ezdb, icanhaz-broker, witmproxy |
| wrpc-webtransport 0.1.0 | 1 | 153 | normal | icanhaz-host |
| reqwest 0.13.2 | 0 | 142 | dev,normal | ezfilter-e2e, eznote, witmproxy, witmproxy-plugin-noshorts, witmproxy-test |

Frameworks as groups (exclusive: crates that leave if the whole group
goes):

| group | exclusive crates |
|---|---|
| tauri (tauri, tauri-*, wry) | 189 |
| iroh | 66 |
| wasmtime (wasmtime*, wrpc-wasmtime, wac-*) | 60 |
| salvo | 55 |
| browser e2e (fantoccini, appium-client) | 35 |
| sqlx + libsqlite3-sys (SQLCipher) | 23 |
| keyring | 17 |
| cel-cxx | 17 |
| OCI (oci-client, oci-wasm, docker_credential) | 17 |
| OpenTelemetry | 10 |
| WebTransport (wtransport, wrpc-webtransport) | 5 |

The slowest units of a cold `cargo check --workspace --all-targets -j 4`
(before; 7 min 53 s wall):

| unit | seconds |
|---|---|
| `openssl-sys` build script (vendored OpenSSL, for SQLCipher) | 191 |
| `aws-lc-sys` build script | 69 |
| `libsqlite3-sys` build script (SQLCipher, target copy) | 49 |
| `tauri-utils` | 44 |
| `libsqlite3-sys` build script (plain SQLite, sqlx-macros' copy) | 31 |
| `zstd-sys` build script | 28 |
| `wit-component` 0.254 / 0.258 | 26 / 20 |
| `syn` 3 | 24 |
| `tauri-codegen` | 21 |
| `salvo-oapi-macros` | 20 |
| `wasmparser` 0.251 / 0.254 / 0.258 | 18 / 14 / 14 |
| `wit-parser` 0.251 / 0.254 / 0.258 | 17 / 16 / 16 |
| `ittapi-sys` build script (gone) | 2 |

Crates in two or more versions after (Linux, 101; before also
`inotify`, `memoffset`, `mio`, `notify`, `portable-pty`,
`webpki-roots`):

<details><summary>the table</summary>

| crate | versions | pulled by (direct parents) |
|---|---|---|
| base16ct | 0.2.0, 1.0.0 | 0.2.0 <- elliptic-curve, sec1; 1.0.0 <- serdect |
| base64 | 0.13.1, 0.21.7, 0.22.1, 0.9.3 | 0.13.1 <- fantoccini, webdriver; 0.21.7 <- appium-client; 0.22.1 <- attohttpc, cookie, docker_credential, ezcap +22; 0.9.3 <- ssh-keys |
| bitflags | 1.3.2, 2.13.1 | 1.3.2 <- javascriptcore-rs, png, selectors, webkit2gtk +1; 2.13.1 <- appium-client, cairo-rs, glib, inotify +21 |
| block-buffer | 0.10.4, 0.12.1 | 0.10.4 <- digest; 0.12.1 <- digest |
| cfg_aliases | 0.1.1, 0.2.1 | 0.1.1 <- nix; 0.2.1 <- borsh, iroh, iroh-dns, iroh-relay +7 |
| const-oid | 0.10.2, 0.9.6 | 0.10.2 <- der, digest; 0.9.6 <- der, digest, rsa |
| convert_case | 0.10.0, 0.4.0 | 0.10.0 <- derive_more-impl; 0.4.0 <- derive_more |
| cookie | 0.16.2, 0.18.1 | 0.16.2 <- fantoccini, webdriver; 0.18.1 <- fantoccini, salvo_core, tauri, tauri-runtime +1 |
| cpufeatures | 0.2.17, 0.3.0 | 0.2.17 <- aes, argon2, curve25519-dalek, polyval +2; 0.3.0 <- blake3, chacha20, curve25519-dalek, sha2 |
| crypto-common | 0.1.6, 0.2.2 | 0.1.6 <- aead, cipher, digest, universal-hash; 0.2.2 <- digest |
| cssparser | 0.29.6, 0.35.0, 0.36.0 | 0.29.6 <- kuchikiki, selectors; 0.35.0 <- lol_html, selectors; 0.36.0 <- dom_query, selectors |
| curve25519-dalek | 4.1.3, 5.0.0 | 4.1.3 <- ed25519-dalek; 5.0.0 <- ed25519-dalek, iroh-base |
| darling | 0.20.11, 0.21.3 | 0.20.11 <- derive_builder_core; 0.21.3 <- serde_with_macros |
| darling_core | 0.20.11, 0.21.3 | 0.20.11 <- darling, darling_macro; 0.21.3 <- darling, darling_macro |
| darling_macro | 0.20.11, 0.21.3 | 0.20.11 <- darling; 0.21.3 <- darling |
| der | 0.7.10, 0.8.2 | 0.7.10 <- ecdsa, pkcs1, pkcs8, sec1 +1; 0.8.2 <- pkcs8, spki |
| derive_more | 0.99.20, 2.1.1 | 0.99.20 <- selectors; 2.1.1 <- iroh, iroh-base, iroh-dns, iroh-relay +6 |
| digest | 0.10.7, 0.11.3 | 0.10.7 <- blake2, curve25519-dalek, downloader, ecdsa +8; 0.11.3 <- curve25519-dalek, sha2 |
| dirs | 4.0.0, 6.0.0 | 4.0.0 <- service-manager; 6.0.0 <- ezfilter, tauri, tauri-build, tray-icon +2 |
| dirs-sys | 0.3.7, 0.5.0 | 0.3.7 <- dirs; 0.5.0 <- dirs |
| ed25519 | 2.2.3, 3.0.0 | 2.2.3 <- ed25519-dalek; 3.0.0 <- ed25519-dalek |
| ed25519-dalek | 2.2.0, 3.0.0-rc.0 | 2.2.0 <- ezcap, jsonwebtoken; 3.0.0-rc.0 <- iroh, iroh-base |
| embedded-io | 0.4.0, 0.6.1 | 0.4.0 <- postcard; 0.6.1 <- postcard |
| fantoccini | 0.19.3, 0.22.1 | 0.19.3 <- appium-client; 0.22.1 <- ezfilter-e2e, witmproxy-test |
| foldhash | 0.1.5, 0.2.0 | 0.1.5 <- hashbrown; 0.2.0 <- cxx, dom_query, hashbrown |
| getrandom | 0.1.16, 0.2.16, 0.3.4, 0.4.2 | 0.1.16 <- rand, rand_core; 0.2.16 <- ahash, ezcap, rand_core, ring +1; 0.3.4 <- ed25519-compact, rand_core, tauri, uuid; 0.4.2 <- rand, tempfile, tokio-websockets |
| hashbrown | 0.12.3, 0.15.5, 0.16.1, 0.17.1 | 0.12.3 <- indexmap, rkyv; 0.15.5 <- hashlink, sqlx-core; 0.16.1 <- gimli, lol_html; 0.17.1 <- cranelift-codegen, cranelift-frontend, indexmap, lru +6 |
| heck | 0.4.1, 0.5.0 | 0.4.1 <- glib-macros, ouroboros_macro; 0.5.0 <- clap_derive, conf_derive, cranelift-codegen-meta, iroh-metrics-derive +12 |
| html5ever | 0.29.1, 0.38.0 | 0.29.1 <- kuchikiki, tauri-utils; 0.38.0 <- dom_query |
| http | 0.2.12, 1.3.1 | 0.2.12 <- appium-client, fantoccini, http-body, hyper +1; 1.3.1 <- attohttpc, fantoccini, h2, h3 +28 |
| http-body | 0.4.6, 1.0.1 | 0.4.6 <- hyper; 1.0.1 <- http-body-util, hyper, hyper-util, reqwest +4 |
| hyper | 0.14.32, 1.11.1 | 0.14.32 <- appium-client, fantoccini, hyper-tls; 1.11.1 <- fantoccini, hyper-rustls, hyper-timeout, hyper-tls +12 |
| hyper-tls | 0.5.0, 0.6.0 | 0.5.0 <- appium-client, fantoccini; 0.6.0 <- fantoccini |
| icu_collections | 1.5.0, 2.1.1 | 1.5.0 <- icu_segmenter; 2.1.1 <- icu_normalizer, icu_properties |
| icu_provider | 1.5.0, 2.1.1 | 1.5.0 <- icu_segmenter; 2.1.1 <- icu_normalizer, icu_properties |
| indexmap | 1.9.3, 2.14.0 | 1.9.3 <- schemars, serde_with; 2.14.0 <- cxx-build, cxxbridge-macro, gimli, h2 +22 |
| io-lifetimes | 2.0.4, 3.0.1 | 2.0.4 <- fs-set-times; 3.0.1 <- cap-fs-ext, cap-primitives, cap-std, io-extras |
| linux-raw-sys | 0.12.1, 0.4.15 | 0.12.1 <- rustix; 0.4.15 <- rustix |
| litemap | 0.7.5, 0.8.1 | 0.7.5 <- icu_locid; 0.8.1 <- icu_locale_core |
| markup5ever | 0.14.1, 0.38.0 | 0.14.1 <- html5ever; 0.38.0 <- html5ever |
| nix | 0.28.0, 0.29.0, 0.30.1 | 0.28.0 <- eznote, portable-pty; 0.29.0 <- zbus; 0.30.1 <- zbus |
| openssl-probe | 0.1.6, 0.2.1 | 0.1.6 <- rustls-native-certs; 0.2.1 <- native-tls |
| pem-rfc7468 | 0.7.0, 1.0.0 | 0.7.0 <- der, elliptic-curve; 1.0.0 <- der |
| phf | 0.10.1, 0.11.3, 0.13.1, 0.8.0 | 0.10.1 <- cssparser; 0.11.3 <- cron, cssparser, markup5ever, selectors; 0.13.1 <- cssparser, selectors, tauri-utils, web_atoms; 0.8.0 <- selectors |
| phf_codegen | 0.11.3, 0.13.1, 0.8.0 | 0.11.3 <- markup5ever, selectors; 0.13.1 <- selectors, web_atoms; 0.8.0 <- selectors |
| phf_generator | 0.10.0, 0.11.3, 0.13.1, 0.8.0 | 0.10.0 <- phf_macros; 0.11.3 <- phf_codegen, phf_macros, string_cache_codegen; 0.13.1 <- phf_codegen, phf_macros, string_cache_codegen; 0.8.0 <- phf_codegen |
| phf_macros | 0.10.0, 0.11.3, 0.13.1 | 0.10.0 <- phf; 0.11.3 <- phf; 0.13.1 <- phf |
| phf_shared | 0.10.0, 0.11.3, 0.13.1, 0.8.0 | 0.10.0 <- phf, phf_generator, phf_macros; 0.11.3 <- phf, phf_codegen, phf_generator, phf_macros +2; 0.13.1 <- phf, phf_codegen, phf_generator, phf_macros +2; 0.8.0 <- phf, phf_codegen, phf_generator |
| pkcs8 | 0.10.2, 0.11.0 | 0.10.2 <- ed25519, elliptic-curve, pkcs1, rsa +1; 0.11.0 <- ed25519 |
| proc-macro-crate | 1.3.1, 2.0.0, 3.4.0 | 1.3.1 <- gtk3-macros; 2.0.0 <- glib-macros; 3.4.0 <- borsh-derive, num_enum_derive, salvo-oapi-macros, salvo_macros +2 |
| rand | 0.10.1, 0.7.3, 0.8.5, 0.9.2 | 0.10.1 <- hickory-net, hickory-proto, hickory-resolver, igd-next +9; 0.7.3 <- phf_generator; 0.8.5 <- cookie, downloader, ezdb, jsonwebtoken +7; 0.9.2 <- opentelemetry_sdk, quinn-proto, tauri-plugin-notification, tungstenite +1 |
| rand_chacha | 0.2.2, 0.3.1, 0.9.0 | 0.2.2 <- rand; 0.3.1 <- rand; 0.9.0 <- rand |
| rand_core | 0.10.0, 0.5.1, 0.6.4, 0.9.3 | 0.10.0 <- chacha20, crypto-common, curve25519-dalek, ed25519-dalek +3; 0.5.1 <- rand, rand_chacha, rand_pcg; 0.6.4 <- crypto-bigint, crypto-common, ed25519-dalek, elliptic-curve +7; 0.9.3 <- rand, rand_chacha |
| rand_pcg | 0.10.2, 0.2.1 | 0.10.2 <- noq-proto; 0.2.1 <- rand |
| reqwest | 0.12.24, 0.13.2 | 0.12.24 <- cel-build-utils, downloader, icanhaz-host; 0.13.2 <- ezfilter-e2e, eznote, iroh, iroh-relay +5 |
| rustix | 0.38.44, 1.1.4 | 0.38.44 <- which; 1.1.4 <- async-io, async-process, async-signal, cap-primitives +11 |
| schemars | 0.8.22, 0.9.0, 1.1.0 | 0.8.22 <- tauri-build, tauri-plugin, tauri-plugin-fs, tauri-plugin-opener +1; 0.9.0 <- serde_with; 1.1.0 <- serde_with |
| selectors | 0.24.0, 0.32.0, 0.36.1 | 0.24.0 <- kuchikiki; 0.32.0 <- lol_html; 0.36.1 <- dom_query |
| serde_spanned | 0.6.9, 1.0.3 | 0.6.9 <- toml, toml_edit; 1.0.3 <- toml |
| servo_arc | 0.2.0, 0.4.3 | 0.2.0 <- selectors; 0.4.3 <- selectors |
| sha2 | 0.10.9, 0.11.0 | 0.10.9 <- cel-build-utils, cookie, cranelift-codegen, dbus-secret-service +13; 0.11.0 <- ed25519-dalek, oci-client, oci-wasm, wtransport |
| signature | 2.2.0, 3.0.0 | 2.2.0 <- ecdsa, ed25519, jsonwebtoken, rsa; 3.0.0 <- ed25519, ed25519-dalek |
| siphasher | 0.3.11, 1.0.1 | 0.3.11 <- phf_shared; 1.0.1 <- phf_shared |
| socket2 | 0.5.10, 0.6.4 | 0.5.10 <- hyper; 0.6.4 <- hyper-util, netwatch, noq, noq-udp +5 |
| spin | 0.10.1, 0.9.8 | 0.10.1 <- futures-buffered; 0.9.8 <- flume, lazy_static, multer |
| spki | 0.7.3, 0.8.0 | 0.7.3 <- ecdsa, pkcs1, pkcs8, rsa; 0.8.0 <- pkcs8 |
| string_cache | 0.8.9, 0.9.0 | 0.8.9 <- markup5ever; 0.9.0 <- web_atoms |
| string_cache_codegen | 0.5.4, 0.6.1 | 0.5.4 <- markup5ever; 0.6.1 <- web_atoms |
| strum | 0.27.2, 0.28.0 | 0.27.2 <- oci-spec; 0.28.0 <- iroh, iroh-dns, iroh-relay |
| strum_macros | 0.27.2, 0.28.0 | 0.27.2 <- oci-spec; 0.28.0 <- strum |
| syn | 1.0.109, 2.0.110, 3.0.5 | 1.0.109 <- bytecheck_derive, cssparser, phf_macros, proc-macro-error +2; 2.0.110 <- askama_derive, asn1-rs-derive, asn1-rs-impl, async-trait +74; 3.0.5 <- data-encoding-macro-internal, enum-assoc |
| target-lexicon | 0.12.16, 0.13.5 | 0.12.16 <- cfg-expr; 0.13.5 <- cranelift-codegen, cranelift-frontend, cranelift-native, wasmtime +2 |
| tendril | 0.4.3, 0.5.0 | 0.4.3 <- markup5ever; 0.5.0 <- dom_query, markup5ever |
| thiserror | 1.0.69, 2.0.17 | 1.0.69 <- cairo-rs, downloader, filedescriptor, gio +5; 2.0.17 <- asn1-rs, cargo_metadata, cel-cxx, cobs +48 |
| thiserror-impl | 1.0.69, 2.0.17 | 1.0.69 <- thiserror; 2.0.17 <- thiserror |
| tinystr | 0.7.6, 0.8.2 | 0.7.6 <- icu_locid, icu_provider; 0.8.2 <- icu_locale_core |
| toml | 0.8.2, 0.9.8 | 0.8.2 <- system-deps; 0.9.8 <- cargo_toml, embed-resource, tauri-plugin, tauri-plugin-fs +3 |
| toml_datetime | 0.6.11, 0.7.5+spec-1.1.0 | 0.6.11 <- toml, toml_edit; 0.7.5+spec-1.1.0 <- toml, toml_edit |
| toml_edit | 0.19.15, 0.20.2, 0.23.10+spec-1.0.0 | 0.19.15 <- proc-macro-crate; 0.20.2 <- proc-macro-crate, toml; 0.23.10+spec-1.0.0 <- mono-cicd, proc-macro-crate |
| untrusted | 0.7.1, 0.9.0 | 0.7.1 <- aws-lc-rs; 0.9.0 <- ring, rustls-webpki |
| wasm-encoder | 0.253.0, 0.254.0, 0.258.0 | 0.253.0 <- wasm-metadata, wit-component; 0.254.0 <- wasm-compose, wasm-metadata, wasmtime, wasmtime-environ +1; 0.258.0 <- wac-graph, wac-types, wasm-metadata, wast +1 |
| wasm-metadata | 0.253.0, 0.254.0, 0.258.0 | 0.253.0 <- wit-component; 0.254.0 <- wit-component; 0.258.0 <- wac-graph, wit-bindgen-rust, wit-component |
| wasmparser | 0.251.0, 0.253.0, 0.254.0, 0.258.0 | 0.251.0 <- wit-parser; 0.253.0 <- wasm-encoder, wasm-metadata, wit-component, wit-parser; 0.254.0 <- wasm-compose, wasm-encoder, wasm-metadata, wasmprinter +5; 0.258.0 <- wac-graph, wac-types, wasm-encoder, wasm-metadata +2 |
| wast | 258.0.0, 35.0.2 | 258.0.0 <- wat; 35.0.2 <- witx |
| webdriver | 0.46.0, 0.53.0 | 0.46.0 <- fantoccini; 0.53.0 <- fantoccini |
| which | 4.4.2, 8.0.2 | 4.4.2 <- service-manager; 8.0.2 <- ezfilter, ezfilter-e2e, witmproxy-test |
| winnow | 0.5.40, 0.7.13, 1.0.0 | 0.5.40 <- toml_edit; 0.7.13 <- askama_parser, cron, toml, toml_edit +4; 1.0.0 <- toml_parser |
| wit-bindgen-core | 0.58.0, 0.61.1 | 0.58.0 <- wit-bindgen-wrpc-rust, wit-bindgen-wrpc-rust-macro; 0.61.1 <- wit-bindgen-rust, wit-bindgen-rust-macro |
| wit-component | 0.253.0, 0.254.0, 0.258.0 | 0.253.0 <- oci-wasm; 0.254.0 <- icanhaz-broker, wasmtime-internal-wit-bindgen; 0.258.0 <- wit-bindgen-rust |
| wit-parser | 0.251.0, 0.253.0, 0.254.0, 0.258.0 | 0.251.0 <- wit-bindgen-core, wrpc-introspect, wrpc-wasmtime; 0.253.0 <- oci-wasm, wit-component; 0.254.0 <- ezcap, icanhaz-broker, icanhaz-host, wasmtime +3; 0.258.0 <- wit-bindgen-core, wit-component |
| writeable | 0.5.5, 0.6.2 | 0.5.5 <- icu_locid, icu_provider; 0.6.2 <- icu_locale_core, icu_provider |
| yoke | 0.7.5, 0.8.1 | 0.7.5 <- icu_collections, icu_provider, zerovec; 0.8.1 <- icu_collections, icu_provider, zerotrie, zerovec |
| yoke-derive | 0.7.5, 0.8.1 | 0.7.5 <- yoke; 0.8.1 <- yoke |
| zbus | 4.4.0, 5.12.0 | 4.4.0 <- secret-service; 5.12.0 <- notify-rust, tauri-plugin-opener |
| zbus_macros | 4.4.0, 5.12.0 | 4.4.0 <- zbus; 5.12.0 <- zbus |
| zbus_names | 3.0.0, 4.2.0 | 3.0.0 <- zbus; 4.2.0 <- zbus, zbus_macros |
| zerovec | 0.10.4, 0.11.5 | 0.10.4 <- icu_collections, icu_provider, icu_segmenter; 0.11.5 <- icu_collections, icu_locale_core, icu_normalizer, icu_properties +3 |
| zerovec-derive | 0.10.3, 0.11.2 | 0.10.3 <- zerovec; 0.11.2 <- zerovec |
| zvariant | 4.2.0, 5.8.0 | 4.2.0 <- zbus, zbus_names; 5.8.0 <- zbus, zbus_macros, zbus_names |
| zvariant_derive | 4.2.0, 5.8.0 | 4.2.0 <- zvariant; 5.8.0 <- zvariant |
| zvariant_utils | 2.1.0, 3.2.1 | 2.1.0 <- zbus_macros, zvariant_derive; 3.2.1 <- zbus_macros, zvariant, zvariant_derive |

</details>

Where the duplicates come from, in short: most are pulled by two
third-party crates at different majors, not by us. The large families:
the wasm-tools crates (`wasmparser`, `wit-parser`, `wit-component`,
`wasm-encoder`, `wasm-metadata`: 0.251 via the vendored wrpc's
`wit-bindgen-core` 0.58 and `wrpc-wasmtime`, 0.253 via `oci-wasm`, 0.254
via wasmtime 48, 0.258 via `wit-bindgen` 0.61 and `wac-graph`); the
RustCrypto generation change (`digest`, `sha2`, `der`, `pkcs8`, `spki`,
`signature`, `ed25519-dalek` 2 vs 3-rc: iroh 1 is on the new
generation, `jsonwebtoken` and ezcap on the old); Tauri's HTML stack
(`html5ever`/`markup5ever`/`cssparser`/`selectors`, three `phf`
generations, `kuchikiki`); `rand` 0.7/0.8/0.9/0.10 and `getrandom`
0.1-0.4; `hyper` 0.14 / `http` 0.2 / `base64` 0.13 / `cookie` 0.16 via
`appium-client`'s `fantoccini` 0.19 (test-only); `zbus` 4 (keyring's
secret-service) vs 5 (Tauri's opener, notifications); `toml` 0.8 via
gtk's `system-deps`; `thiserror` 1 vs 2 and `syn` 1/2/3 everywhere.

## What is not free: the plan

In order of gain for the cost.

1. **AWS-LC out of the whole workspace** (gain: `aws-lc-rs`,
   `aws-lc-sys`, about 70 s of every cold build; one crypto library
   everywhere). What keeps it: icanhaz-host's `oci-client` /
   `oci-wasm` with `rustls-tls` (`reqwest` 0.13 `rustls` +
   `jsonwebtoken/aws_lc_rs`), and the test crates' `reqwest` `rustls`
   (witmproxy-test, ezfilter-e2e, noshorts' tests, witmproxy's
   dev-dependency). First thing to try, Cargo only: take `oci-client`
   and `oci-wasm` with no TLS feature at all (`default-features =
   false`). Their `rustls-tls` is only `reqwest/rustls` plus
   `jsonwebtoken/aws_lc_rs`; oci-client's production code uses only
   `jsonwebtoken::dangerous::insecure_decode` (no signing or
   verification), and its AWS-LC provider install is under
   `cfg(test)`. icanhaz-host then names those two itself: `reqwest`
   0.13 with `rustls-no-provider` (features unify, so oci-client's
   client gets TLS) and `jsonwebtoken` 10 with `rust_crypto`, and
   installs `ring` at the top of its `main`. If that does not hold, the
   fallbacks: an upstream PR (a ring or no-provider feature: small) or
   `native-tls` (OpenSSL, which item 2 would then keep alive). The test
   crates move to `rustls-no-provider` plus a `ring` install in their
   setup. Risk: low; a missing install panics loudly. Not built in this
   stream.
2. **The vendored OpenSSL behind SQLCipher** (gain: 191 s, the slowest
   unit of the whole build, plus `openssl`/`openssl-sys`/`openssl-src`).
   `libsqlite3-sys`'s `bundled-sqlcipher-vendored-openssl` builds
   OpenSSL from source for SQLCipher's cipher. Alternatives:
   `bundled-sqlcipher` against the system libcrypto (Nix has it; the
   release builds for macOS and Windows then need a libcrypto to link,
   which is the reason vendoring was chosen); or SQLite3 Multiple
   Ciphers (`sqlite3mc`, bundled, its own crypto, SQLCipher-compatible
   format option), which `libsqlite3-sys` does not package (a small
   fork or a `-sys` crate of our own). Risk: the at-rest format of
   existing databases; test a migration of a real file first.
3. **SQLite compiled twice** (gain: 31 s, `sqlx-macros-core`'s
   closure). sqlx's `macros` feature gives `sqlx-macros` its own SQLite
   driver, built for the host as a proc-macro dependency and therefore
   with its own features (plain SQLite next to SQLCipher). Used here:
   `#[derive(sqlx::FromRow)]` on six structs in
   witmproxy/src/db/tenants.rs, and `sqlx::migrate!` in witmproxy and
   icanhaz-broker. Cost: hand-written `FromRow` impls (mechanical) and a
   `Migrator` built from `include_str!`-ed migrations (sqlx's
   `Migrator::new` takes a source at run time). Risk: low.
4. **One wasm-tools generation** (gain: about 100 s of
   `wasmparser`/`wit-parser`/`wit-component`/`wasm-encoder` compiles,
   12-15 duplicate crates). The versions are set by wasmtime 48
   (0.254), the vendored wrpc (0.251), `oci-wasm` 0.6 (0.253) and
   `wit-bindgen` 0.61 / `wac-graph` 0.11 (0.258). Cost: bumping the
   vendored wrpc's `wit-bindgen-core`/`wit-parser` to 0.254 (a fork
   change, then upstream), and waiting for (or pinning back) the
   others; wasmtime moves deliberately (wasip3). Risk: medium; it is
   the component-model plumbing.
5. **Test-only browsers drivers** (gain: 35 crates, `hyper` 0.14,
   `http` 0.2, `native-tls`/`hyper-tls`, `fantoccini` 0.19).
   `appium-client` (witmproxy-test) pins `fantoccini` 0.19 with
   native TLS beside our `fantoccini` 0.22. Cost: put the Appium
   (mobile) path behind a feature of witmproxy-test, or drive Appium
   through `fantoccini` 0.22's WebDriver directly (Appium speaks
   WebDriver). Risk: low; test code.
6. **keyring's own D-Bus stack** (gain: `zbus` 4 and its family, 17
   crates exclusive to keyring). keyring 3's `sync-secret-service` uses
   `secret-service` 4 on `zbus` 4, while Tauri uses `zbus` 5. Cost:
   wait for keyring 4 (on `zbus` 5), or use `linux-native` (kernel
   keyutils: not persistent across reboots, so a behaviour change).
7. **Frameworks**, for the record, as the heaviest not-free items:
   - **salvo** (55 exclusive crates, `salvo-oapi-macros` 20 s):
     witmproxy already runs hyper 1 and tokio; axum on the same hyper
     plus `utoipa` for the OpenAPI document is the usual lighter pair.
     Cost: rewriting the web layer (44 `salvo::http` and 16
     `salvo::oapi` uses) and its tests. Gain is moderate; not
     recommended until the web layer changes for other reasons.
   - **cel-cxx** (17 exclusive, plus Bazel and cel-cpp, which is why
     nothing that links ezcap builds here): the pure-Rust
     `cel-interpreter` would remove Bazel and the C++ toolchain from
     the build entirely and make witmproxy's and icanhaz's tests
     runnable here. Cost: CEL dialect differences in ezcap's policy
     evaluation; needs a conformance pass over ezcap's membrane tests.
     The largest gain in build *time* and portability on this list.
   - **Tauri** (189 exclusive): the app framework; no lighter swap
     without a rewrite. Its duplicates (`html5ever` 0.29, `phf` 0.8-0.11,
     `toml` 0.8) are upstream's.
8. **Two HTTP client versions** (`reqwest` 0.12 and 0.13): at run time
   only icanhaz-host's own `reqwest` is on 0.12 (`oci-client` 0.17 is
   already on 0.13); otherwise 0.12 is only in `cel-cxx-ffi`'s build
   script (`cel-build-utils`, `downloader`), which a pure-Rust CEL (item
   7) would remove. Moving the host to 0.13 is one manifest line; its
   cost is the root store: 0.12 `rustls-tls` trusts the bundled webpki
   roots, 0.13 `rustls`/`rustls-no-provider` the platform verifier (the
   OS store). Decide which the host should trust, then move it (best
   together with item 1). Gain: no 0.12 in any runtime binary.

Only one async runtime is in the tree (tokio; `async-io` comes through
`zbus` 5 for Tauri's D-Bus calls) and one serialization stack (serde;
`postcard` is iroh's wire format), so neither is a candidate.

## The branch

Twelve commits on `wip/deps` from a36e7f45 (eight reductions, the
scaffolder fix, the script, and the note), plus this fix round's.

## Gates

- `CEL_CXX_FFI_SKIP_BUILD=1 cargo check --workspace --all-targets`:
  passes (cold, `--locked`, at the tip: 1568 units).
- `cargo clippy --workspace --all-targets -- -D warnings`: passes.
- `cargo fmt --all --check`: passes.
- Tests: `cargo test -p` ezdb (9 passed, 1 ignored), mono-cicd (0),
  ezcap `--no-default-features` (18 passed, 1 ignored),
  wrpc-transport-iroh (5), iroh-web (7, native), ezfilter (5), eznote
  (13, including the link preview test that builds a `reqwest` client
  over the installed `ring`). icanhaz-host's was tried once: it stops
  at `cel-cxx-ffi`'s build script (Bazel), as before.
- Not run: witmproxy's, icanhaz-host's, icanhaz-broker's and ezcap's
  (`runtime`) tests: they link `cel-cxx-ffi`, whose C++ build (Bazel)
  cannot run here. witmproxy's ring-only TLS and icanhaz-host's
  `wit-parser` 0.254 scaffolder are therefore checked and linted, not
  run; CI's images run them.
- `wasm-test-component`, `witmproxy-plugin-noop` and
  `witmproxy-plugin-noshorts` `include_bytes!` a `key.public` that is
  generated by `wasmsign2 keygen` (not in the dev shell); empty,
  gitignored placeholders were written for the checks.

## Hours

About 0.9 h of the 3 h budget (16:55-17:50Z), including a restart of
the lead's session mid-way (no work lost). The plan's items were
measured, not tried.
