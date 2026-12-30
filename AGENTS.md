# Working in this repo

What is hard to find out from the code. Each project's README covers the rest.

## Map

- `src/apps/icanhaz`: a local daemon and tray that grant programs access to
  files, shells, models and more, each with a person's consent.
- `src/apps/witmproxy`: an intercepting proxy with WASM plugins (`witm`).
  Runs its inference through icanhaz. Plugins are `src/rust/witmproxy-plugin-*`.
- `src/apps/eznote`: a notes app (Tauri) built on
  `src/typescript/markdown-editor`, which uses `codeblock`, `vault`, `storage`
  and `config` beside it. `icanhaz-sdk` connects the editor to icanhaz.
- Submodules (forks): `src/rust/{wrpc,conf-rs}` and
  `src/typescript/{codemirror-json-schema,lsp-client,tiptap-markdown}`.
- `SESSION.md`: known open faults. Look there before chasing an odd failure.

## Setup

    git submodule update --init --recursive
    git config core.hooksPath .githooks   # fmt and clippy on commit
    nix develop                           # the toolchain CI uses
    pnpm install && pnpm build            # packages need each other's `dist`

## Checks

CI runs `src/scripts/check-<project>.sh` for the Rust projects; run the one
for what you changed. For TypeScript, run the package's own `test` or
`test:run` script from that package's directory, not the root.

## Traps

- TypeScript packages import each other's `dist`, not source: rebuild a
  package after editing it, or its dependents test the old code.
- After changing icanhaz's `wit/`, `capabilities/` or `host/fixtures/`, run
  `src/apps/icanhaz/scripts/build-wasm.sh`.
- Use `umask 022`: the daemon refuses components in group-writable
  directories, which looks like unrelated test failures.
- icanhaz's source must not name the apps that use it.
- Browser suites time out on a busy machine. Rerun a failed file alone
  before believing it.
- Read `src/typescript/markdown-editor/CLAUDE.md` before changing the editor.
