# Agent engagement 2026-10-26: the editor, eznote and peer-to-peer

The review document for the branch `agent/editor-2026-10-26`, written by
Claude (Fable 5.1) running unattended, with Opus subagents building the
streams. Read this before the diff. Each stream has a note of its own in
this directory; screenshots are under `shots/`.

## What the branch contains

| Commit | What | Why | How to try it | Status |
|---|---|---|---|---|
| bcb86d9 | `CHROMIUM_BIN` as Playwright's Chromium in the three browser suites and `shot.mjs` | the suites could not launch Chromium in this image | `CHROMIUM_BIN=/path/to/chromium pnpm test:run` | landed |
| 24acc80 | Code block windows and tabs at any depth (list items, quotes, callouts); stand-ins numbered over nested fences; focus follows a tab press | mission 1; two bugs found on the way | demo: a fence inside a list item; two adjacent ones there | landed, gates green |

## Baseline (main at e32d76e, 2026-10-27, 12 vCPU / 32 GiB, NixOS VM)

Everything from a fresh clone: no `node_modules`, no `target/`. Times are
wall clock, warm pnpm store (the image had one), cold TypeScript and Rust.

| Step | Result | Time |
|---|---|---|
| `pnpm install --frozen-lockfile` | ok | 9s |
| `pnpm --filter "@joinezco/markdown-editor^..." run build` | ok | 6s |
| markdown-editor `pnpm typecheck` | ok | 7s |
| markdown-editor `pnpm test:run` | 499 passed, 54 files | 31s |
| codeblock `pnpm test` (unit, browser, e2e) | 113 passed, 10 files | 74s |
| storage `pnpm test:run` (Node and Chromium) | 113 passed, 5 files | 3s |
| vault `pnpm test:run` | 90 passed, 8 files | 2s |
| eznote `pnpm build` (with its dependencies) | ok (a chunk-size warning) | 18s |
| eznote `cargo check` (src-tauri) | ok | 1m15s |
| icanhaz-web `pnpm typecheck` (with its dependencies) | ok | 17s |

Not mine, found at the baseline:

- **Chromium does not launch in this image.** Playwright's download
  (`chromium-1243`, the headless shell too) fails on `libgbm.so.1`: the
  image's nix-ld library directory lacks mesa's gbm, glib, dbus, cups and
  pango. The system Chromium (`CHROMIUM_BIN`) fails too, from inside and
  outside the dev shell: the login environment's `LD_LIBRARY_PATH` carries
  an `alsa-lib-1.2.16.1` built against glibc 2.43, newer than the loader's
  2.42, and `dev` adds `/run/current-system/sw/lib`, which holds the same.
  Workaround, outside the repository: `/work/bin/pw-chromium`, a wrapper
  that unsets `LD_LIBRARY_PATH`, extends `NIX_LD_LIBRARY_PATH` with those
  libraries from the system Chromium's closure, and execs Playwright's
  Chromium. In the repository: the three vitest configs and `shot.mjs`
  take `CHROMIUM_BIN` as Playwright's `executablePath` when it is set
  (unset in CI: nothing changes). codeblock's puppeteer e2e already took
  `CHROME_PATH`; the same wrapper serves it.
- codeblock's e2e suite defaults to `/usr/bin/google-chrome` on Linux:
  without `CHROME_PATH` four of its files fail here. Not changed.

## Streams

| Stream | Note | Built by | Reviewed by | Status |
|---|---|---|---|---|
| 1. Code tabs nested in lists | [code-tabs-nested.md](code-tabs-nested.md) | lead | (none: the loop's proof) | landed (24acc80) |
| A. Peer-to-peer | [a-p2p.md](a-p2p.md) | | | not started |
| B. Front matter | [b-front-matter.md](b-front-matter.md) | | | not started |
| C. Terminal in eznote | [c-terminal.md](c-terminal.md) | | | not started |
| D. Rich embeds | [d-embeds.md](d-embeds.md) | | | not started |
| E. Open Graph previews | [e-link-previews.md](e-link-previews.md) | | | not started |

## Critiques and what changed because of them

### B. Front matter: two proposals, two critiques, one decision

Two Opus subagents each built a throwaway prototype and shot it
([b-proposal-1.md](b-proposal-1.md): a properties table with typed
values over the YAML, a source view on ⌘/, "6 properties" at rest;
[b-proposal-2.md](b-proposal-2.md): the YAML as the node's own text
block in the note's face, no node view at all, one muted line of the
values at rest). Each then critiqued the other. They converged: B2's
mechanics (one text block, no second editor, byte-for-byte for free,
the values line at rest) with B1's typed touches (links drawn as their
name, auto-quoting a `[[link]]`, a real YAML check) and B1's point that
indentation-sensitive YAML cannot be judged in a serif. B1's critic
rejected the always-visible hint line, the tinted rows and "N
properties"; B2's critic rejected YAML in a proportional face as the
only editor and the values line as more than "nothing shown until
wanted". The lead's decision: B2's design, the open YAML in a
monospace face at the chrome size, the values line at rest behind
`frontMatter.summary` (`properties` by default, `count` and `none`
offered; the default is a question for the maintainer), no table, no
source view. B2's author builds it; B1's author reviews the diff.

## Unfinished or known broken

(none yet)

## What I would do next

(to come)

## Questions for the maintainer

- Front matter at rest: the values on one muted line above the title
  (chosen), a count, or nothing at all? `frontMatter.summary` offers all
  three; the default is the question.

## Gates not run here

(none yet)
