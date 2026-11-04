# Mission 4, stream `licensing` (C1)

The maintainer: "Make sure all code in our own projects are GPLv3 licensed
(where possible) by default." The root `LICENSE` and `package.json` said
AGPL-3.0-only. The maintainer's answer (17:09Z): keep **AGPL-3.0-only** as the
licence of record, apply every check under it, and record "GPLv3 instead?" as
a question (the last section). Nothing was relicensed beyond filling in our
own packages under the licence the repository already had.

Branch `wip/licensing`, four commits:

- `ece2557b` LICENSE copies, `license` fields, font notices, deny.toml, the script.
- `b00932e2` the hand edits: upstream attribution (`wrpc-transport-iroh`,
  `component_serve.rs`), the script's EXCEPTIONS map, deny.toml clarifies,
  the `run.mjs` `--help` fix, SESSION.md.
- `bd72f92e` SPDX headers only (715 files): exactly what `license.sh` writes.
- the note.

Hours: about 1.5 of 2, plus the fix round (about 0.5).

## 1. LICENSE files

**Decision: a full, byte-identical copy of the root LICENSE beside every
package.json and Cargo.toml of ours** (42 new, 2 existing ones now match),
not a short pointer file.

- npm and crates.io publish a package's directory alone. A pointer to
  `../../LICENSE` points at nothing once published, and the GPL family asks
  that the licence text travel with the work.
- One rule for every manifest directory, published or not, so nobody decides
  per package (and a private package that becomes public is already right).
- git stores identical files as one blob, so 44 copies cost one 34 KB blob.

The root LICENSE got its missing final newline so it matches the two copies
that already existed (`witmproxy-plugin-noop`, `-noshorts`).
`@joinezco/markdown-editor`'s `files` already listed `LICENSE`, which did not
exist until now.

## 2. `license` fields

Every package.json and Cargo.toml of ours now says `"AGPL-3.0-only"` (40
manifests changed). Seven said **MIT** before. They were all the maintainer's
own code, but this is a change he should see:

| manifest | was |
|---|---|
| `src/apps/eznote/package.json` | MIT (tauri template default) |
| `src/apps/ezfilter/package.json` | MIT (tauri template default) |
| `src/apps/icanhaz/app/package.json` | MIT |
| `src/rust/ezcap/Cargo.toml` | MIT |
| `src/rust/ezdb/Cargo.toml` | MIT |
| `src/rust/iroh-web/Cargo.toml` | MIT |
| `src/rust/wrpc-transport-iroh/Cargo.toml` | MIT; now `AGPL-3.0-only AND Apache-2.0 WITH LLVM-exception` (see section 4) |

The other 33 had no field. Already published versions keep the terms they were
published under: `@joinezco/markdown-editor@0.0.10`, `codeblock@0.0.15` and
`shared@0.0.7` went to npm with no licence field (which npm shows as no
licence; without a grant, the default is usually read as all rights
reserved); `witmproxy` is on crates.io as AGPL-3.0-only. `storage`, `vault`,
`config`, `iroh-web` and the `codemirror-json-schema` fork are not on npm.

The forks keep their own fields (they are submodules; nothing in them changed).

## 3. SPDX headers

**Decision: headers.** The repository had none. Every tracked
`.ts .tsx .js .mjs .cjs .rs .sh .css` file of ours now starts with
`// SPDX-License-Identifier: AGPL-3.0-only` (`#` for shell, `/* */` for CSS),
after the shebang when there is one.

- Why: snippets travel. A file copied out of the repository loses its
  package's LICENSE; the header goes with it. It is also the GPL's own advice
  ("How to Apply These Terms") and the REUSE convention.
- Why no copyright line: git history records who wrote what, and the
  maintainer is effectively the only copyright holder (one outside commit,
  Jeff Loewen, two lines of README).
- Left out on purpose: generated files (`*/generated/*`, `.astro/`, or "do not
  edit" / "auto-generated" in the first three lines: the header would be lost
  on regeneration), Astro components (frontmatter must open the file),
  Markdown, JSON (no comments), WIT, templates (`*.tmpl`, which scaffold the
  user's own projects).
- A file that already has an SPDX line keeps it. That is how a file says it
  is something else (see `component_serve.rs` below).

The script: `src/scripts/license.sh` (shellcheck clean). It copies LICENSE
files and adds headers; `--check` reports anything missing and also checks
every manifest's `license` field (it does not edit manifests: rewriting JSON
or TOML from bash would reformat them). It is idempotent: the second run
changed nothing (`git diff --stat` the same), and `--check` passes.

One code change came with it (in the hand-edit commit `b00932e2`, not the
header commit): the scenario runner's `--help` printed lines
4-8 of its own file (`run.mjs`). It now finds the usage block by content, so
the header line does not shift it (checked: `--help` prints the same four
lines).

**How to land the header commit.** `bd72f92e` touches the first line of 715
files, so it will conflict with the other streams' edits near the top of a
file. It holds header lines only (715 insertions, no other change), so it is
safe to drop: on conflict, drop `bd72f92e`, keep `ece2557b` and `b00932e2`
(the hand edits, which hold everything that is not a plain header), merge the
streams, then run `src/scripts/license.sh` and commit. Run on `b00932e2`, the
script reproduces `bd72f92e` exactly. The script also fixes up any file a
later stream adds; `src/scripts/license.sh --check` could go in CI.

## 4. Exceptions (what is not AGPL-3.0-only)

| what | licence | note |
|---|---|---|
| `src/typescript/lsp-client` (fork of `@codemirror/lsp-client`) | MIT | Marijn Haverbeke and others; submodule |
| `src/typescript/codemirror-json-schema` (fork) | MIT | Rikki Schulte; submodule |
| `src/typescript/tiptap-markdown` (fork) | MIT | Antoine Guingand; submodule |
| `src/rust/conf-rs` (fork) | MIT OR Apache-2.0 | submodule |
| `src/rust/wrpc` (upstream, bytecodealliance) | Apache-2.0 WITH LLVM-exception | submodule |
| `src/rust/wrpc-transport-iroh` (crate) | `AGPL-3.0-only AND Apache-2.0 WITH LLVM-exception` | a port of wRPC's quinn transport (`src/rust/wrpc/crates/quic/src/lib.rs`), much of its framing glue verbatim; compound SPDX line and upstream notice in `src/lib.rs`, the Apache text as `LICENSE-APACHE`, an entry in the script's EXCEPTIONS. It was MIT, and says it is "designed to be publishable on its own" (vendored from djt): see question 5 |
| `src/apps/icanhaz/host/src/component_serve.rs` | `AGPL-3.0-only AND Apache-2.0 WITH LLVM-exception` | `map_host_resources` is adapted from wrpc-wasmtime-cli; header and attribution added |
| `**/wit/deps/wasi-*` | Apache-2.0 WITH LLVM-exception | vendored WASI interfaces (no header added: WIT is out of scope) |
| `src/apps/ezfilter/src/lib/api/generated/**` | MIT (generator runtime) | hey-api openapi-ts output; skipped by the script |
| `UbuntuMonoNerdFontPropo-Regular.ttf` (markdown-editor, codeblock, eznote, ezco-web `public/fonts`) | Ubuntu Font Licence 1.0, plus Nerd Fonts glyph licences | `UbuntuMonoNerdFontPropo-Regular.LICENCE.txt` added beside each copy (UFL text from the nerd-fonts repository) |
| Source Serif 4 (markdown-editor `fonts/`, eznote, ezco-web, icanhaz-web) | OFL-1.1 | `OFL.txt` was only in markdown-editor; copied beside the other three |
| `src/apps/ezfilter/public/fonts/Amanojaku.otf` | **unknown** | see below |
| `src/apps/ezfilter/public/cozy.svg` (739 KB illustration) | **unverified** | no metadata; the maintainer knows where it came from |
| `src/apps/ezfilter/src/components/ui/*.tsx` | probably ours | shadcn-style components on Kobalte; if they were copied from solid-ui/shadcn-solid (MIT), they need that notice. Headers say AGPL for now |
| `@m234/nerd-fonts` patch (`patches/`) | MIT (the package's) | a patch to a dependency |
| `tauri.svg`, `vite.svg` | the projects' logos | template leftovers in eznote/ezfilter `public/` |

The fonts are separate works shipped beside the code (an "aggregate" in the
GPL's words); their licences apply to them, not the AGPL.

## 5. Dependency licences

**TypeScript:** `pnpm -r licenses list --json`: 1303 packages, all
dependencies including dev.

- Permissive (MIT 1114, Apache-2.0, ISC, BSD-2/3, 0BSD, MIT-0, BlueOak-1.0.0,
  Python-2.0/PSF-2.0, CC0-1.0, `MIT AND Zlib`): compatible.
- `Unknown`, 2, both resolved as MIT by reading the package: `css-value@0.0.1`
  (Readme: "The MIT License"; via webdriverio, dev) and `valid-url@1.0.9`
  (LICENSE file is MIT; via `json-schema-library` in the
  `codemirror-json-schema` fork, a **runtime** dependency of the editor).
- Copyleft, compatible: `rollup-plugin-dts` LGPL-3.0-only (lsp-client build,
  dev), `@img/sharp-libvips-*` LGPL-3.0-or-later (wrangler/miniflare, dev),
  `jszip` `MIT OR GPL-3.0-or-later` (via selenium-webdriver and webdriverio,
  dev only).
- MPL-2.0 (weak, file-level copyleft) `lightningcss` (vite peer, dev):
  compatible (MPL 2.0 section 3.3).
- CC-BY-4.0 `caniuse-lite` (data), `@promptbook/utils` (webdriverio, dev):
  compatible, dev-only or data.
- Nothing SSPL, BUSL, CC-BY-NC or proprietary.

**Rust:** `cargo metadata --locked --offline` for the workspace (1234
packages, every target), plus the 13 guest crates outside it (icanhaz
capabilities, fixtures, examples; their own lockfiles, 532 entries, all
permissive). `cargo license` is not in the dev shell; nothing was added.

- Permissive (MIT/Apache-2.0 in all spellings, Apache-2.0 WITH
  LLVM-exception, Unicode-3.0, Zlib, ISC, BSD, BSL-1.0, Unlicense, CC0,
  CDLA-Permissive-2.0 for the webpki root lists): compatible. MPL-2.0 (12
  crates; weak copyleft, not permissive): compatible (section 3.3).
- `dlopen2_derive` had no field: its LICENSE is MIT.
- Copyleft, compatible: `appium-client` GPL-3.0-or-later (witmproxy-test, e2e
  only), `downloader` LGPL-3.0-or-later (via `cel-build-utils`, at build time
  for cel-cxx). `ittapi` (`GPL-2.0-only OR BSD-3-Clause`) and `r-efi` (`MIT OR
  Apache-2.0 OR LGPL-2.1-or-later`) are taken under their permissive option.
- `ring@0.17.14` is `Apache-2.0 AND ISC` now: compatible.
- `openssl-src@300.5.5` (OpenSSL 3.5) is Apache-2.0: compatible.

**Incompatible as declared:**

| package | licence | where | what to do |
|---|---|---|---|
| `aws-lc-sys@0.33.0` | `ISC AND (Apache-2.0 OR ISC) AND OpenSSL` | the default crypto of `rustls` 0.23, `quinn-proto`, `jsonwebtoken` 10; so witmproxy, icanhaz-host, iroh (iroh-web, wrpc-transport-iroh) | The OpenSSL/SSLeay licence's advertising clause is incompatible with the GPL family (FSF's list). Options: (a) select the `ring` provider (`rustls` `default-features = false, features = ["ring", ...]`, `jsonwebtoken` `rust_crypto`, `quinn` `rustls-ring`) wherever our crates and their dependencies allow; iroh and salvo may force aws-lc-rs, which needs checking per crate, and it changes Cargo.lock, so it is a separate task. (b) Accept it as a system-library-like component (weak: it is statically linked). (c) Wait: BoringSSL, AWS-LC's source, moved to Apache-2.0 in 2024; if AWS-LC follows, the problem goes away. Lead or maintainer decides; deny.toml still allows "OpenSSL" with a comment pointing here |
| `Amanojaku.otf` (ezfilter) | unknown | ezfilter's display font (`src/index.css`) | tkzgraphic / Askar Fadhilah, 2025, made with FontCreator. No licence in the file or repository; fonts from that foundry are usually sold with a free "personal use" demo. Confirm the licence or replace it (Nunito, OFL, is already the fallback) |

`deny.toml` was updated to match: our publishable crates are allowed
AGPL-3.0-only by exception, `publish = false` crates are ignored
(`[licenses.private]`), and `appium-client` and `downloader` are allowed by
exception. The stale `ring` clarify is gone (ring 0.17.14 declares
`Apache-2.0 AND ISC`, LICENSE crc32 0x96476bb3), and `dlopen2_derive`, which
has no `license` field, has an MIT clarify on its LICENSE (crc32 0x1f99f2c9).
Before this, `cargo deny check` could not have passed: witmproxy's AGPL was not
allowed. **cargo-deny is not in the dev shell, so the new config has not been
run**; the first `just` run with it installed is its test.

## 6. What AGPL-3.0 means for the npm and crates.io packages (facts)

- The `@joinezco/*` libraries are building blocks for other apps:
  `markdown-editor` (the editor, embedded by eznote and ezco-web), `codeblock`
  (the code window it embeds), `storage` and `vault` (the file store and the
  synced vault), `config` (settings schema and UI), `shared`. They are meant
  to be embedded.
- Copyleft reaches whoever **conveys** (distributes) a work that includes them.
  An app that bundles `@joinezco/markdown-editor` and ships it (a desktop app,
  or JavaScript served to browsers, which is conveying the code) must license
  the combined work under AGPL-3.0 and provide its full source.
- The AGPL adds the network clause (section 13): if you **modify** the program
  and users interact with it over a network, you must offer them the source of
  your modified version, even without distributing it. The GPLv3 has no such
  clause.
- Using the library inside a private build that is never conveyed and not
  offered over a network triggers nothing.
- The usual alternatives for embeddable libraries: **LGPL-3.0** (changes to the
  library stay free; the app embedding it may have any licence, as long as the
  user can swap in a modified library: awkward for bundled JS), or
  **MPL-2.0** (file-level copyleft: changed files stay free; the rest of the
  app is free to choose; works with bundlers). Both are compatible with the
  AGPL for the apps themselves.
- witmproxy's WIT world (`ezco:ezcap`, the plugin interface) and the plugin
  template: a plugin author implements our AGPL interface. Whether a plugin is
  a derivative work is unsettled; a permissive licence (or an explicit
  exception) on the WIT and the template would remove the doubt for plugin
  authors.

## Questions for the maintainer

1. ~~GPLv3 instead of AGPL-3.0?~~ **Closed by the maintainer (operator message
   m25, 2026-11-04 17:59Z): AGPL-3.0-only is the intended default; the
   brief's "GPLv3" was a slip. No decision pending.** What follows is kept
   as the reference for the mechanics, should the question ever return.
   The one difference is the AGPL's section 13
   (network use): with the AGPL, anyone who modifies our code and runs it as a
   network service must offer its users the modified source; with the GPLv3
   they need not unless they distribute it. Everything else (copyleft on
   distribution, patents, compatibility with every dependency above) is the
   same; the two may be combined (each licence's section 13). The switch is
   these edits, all mechanical (the maintainer is effectively the only
   copyright holder, so it is his to make):

   ```sh
   curl -o LICENSE https://www.gnu.org/licenses/gpl-3.0.txt
   sed -i 's/^SPDX_ID="AGPL-3.0-only"/SPDX_ID="GPL-3.0-only"/' src/scripts/license.sh
   git grep -l 'AGPL-3.0-only' -- '*.ts' '*.tsx' '*.js' '*.mjs' '*.cjs' '*.rs' '*.sh' '*.css' \
       '*package.json' '*Cargo.toml' deny.toml | xargs sed -i 's/AGPL-3.0-only/GPL-3.0-only/g'
   src/scripts/license.sh            # recopies LICENSE beside every manifest
   src/scripts/license.sh --check
   ```

   plus prose mentions of "AGPL" in `deny.toml`'s comment and this note.
   Releases already published (witmproxy on crates.io) stay AGPL; the next
   release would be GPL.

2. **Should the libraries be (A)GPL, or LGPL/MPL so apps can embed them?**
   (`@joinezco/markdown-editor`, `codeblock`, `storage`, `vault`, `config`; and
   `shared`.) Under AGPL every app that ships them becomes AGPL. Recorded, not
   decided: they are AGPL-3.0-only now, per "GPLv3 by default". Switching one
   is its `license` field, its LICENSE text, and an entry in `license.sh`'s
   EXCEPTIONS map (manifest path -> SPDX id): the script then leaves that
   package's LICENSE alone, gives its files that header, and `--check`
   expects that field. Existing AGPL header lines in its files need a `sed`
   (the script keeps existing lines).

3. **The plugin interface** (WIT, plugin template): AGPL like the rest, or
   permissive so plugin authors need not ask?

4. **aws-lc-sys** (section 5): move to `ring`, or accept?

5. **wrpc-transport-iroh**: it was MIT and meant to be publishable on its own
   (it came from djt). AGPL now, per the default; keep it, or put it back to
   MIT (or `MIT AND Apache-2.0 WITH LLVM-exception` for the upstream part) as
   a reusable transport? Either is one EXCEPTIONS entry and its field.

6. **Amanojaku.otf and cozy.svg**: where are they from, and under what terms?

## Gates

- `pnpm install --frozen-lockfile --offline`: clean, `pnpm-lock.yaml`
  unchanged; `Cargo.lock` unchanged.
- `cargo metadata --locked --offline`: parses (workspace; two guest crates
  `--no-deps`).
- `src/scripts/license.sh` run twice: second run no diff; `--check` passes;
  shellcheck clean.
- Fix round: on `b00932e2` the script wrote 715 header lines and nothing else
  (`git diff` is only `+` SPDX lines), a second run changed nothing, `--check`
  passes. The EXCEPTIONS branches were tried with a throwaway entry
  (`config` -> `MPL-2.0`): its LICENSE was left alone, its files got the
  `MPL-2.0` header, and `--check` reported its `AGPL-3.0-only` field.
  `cargo metadata` parses the compound `license` of wrpc-transport-iroh.
- After the headers: `typecheck` passes for markdown-editor, shared, config,
  storage, vault; codeblock `toolbar-core.test.ts` (has `@vitest-environment`
  on what is now its second line) 13/13; `cargo check -p ezdb -p
  wrpc-transport-iroh` passes. `typecheck` of iroh-web (needs
  `wasm-bindgen`), icanhaz-web and contact-form-worker (need unbuilt `dist`s)
  fails on the environment, not on the headers (SESSION.md).
- No scenario matrix: this stream changes no editor behaviour.
