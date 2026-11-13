# Mission 6 (2026-11-13): icanhaz as the capability platform under witmproxy

Review document for branch `agent/icanhaz-2026-11-13` (cut from
`agent/editor-2026-10-26` at `b9051d97`). Kept current as the work lands;
read this before the diff.

**Where this ends:** a witmproxy plugin that removes clickbait, low-effort
and addictive items from YouTube feed responses, deciding with an
`annotate` capability icanhaz provides on top of its `inference`
capability, with every grant involved visible and revocable at icanhaz.

## State

| stream | state | note |
|---|---|---|
| `modes`: witmproxy reaches icanhaz in-process, as a child, or by URL | design written; building | [modes.md](modes.md) |
| `grants`: plugin grants issued, listed, narrowed, revoked at the daemon | design written; in critique | [grants.md](grants.md) |
| `inference`: icanhaz inference for witmproxy plugins | not started | |
| `annotate`: a labelling capability icanhaz provides | design written; in critique | [annotate.md](annotate.md) |
| `youtube`: the plugin | not started | |
| `provided`: capabilities an application registers | design written; in critique | [provided.md](provided.md) |

## What the branch contains

| commit | what | why | how to try it | status |
|---|---|---|---|---|
| (this one) | the review document and four design notes | designs before code; three of them go to a critique first | read them | written |

## The cut taken

The brief's order, with two changes. `modes` carries the client crate and
the benchmark, because every later stream stands on the client and the
numbers decide whether "admit at the daemon" is affordable. `grants` is
split in two builders (the daemon half in the broker crate, then the
witmproxy half) so the daemon half can be built while `modes` is still
open.

## Benchmark (decision 7)

(to be filled in by `modes`, extended by `provided`)

## The model API ledger

Cap: 30 USD for the mission; stop real-model runs at 25. The key reached
this VM at 22:12Z on 2026-11-13 (`/run/rig/env`). Model for tests:
(to be chosen: the cheapest current Haiku-class model that does the job).

| date (UTC) | what ran | input tokens | output tokens | cost (USD) | running total |
|---|---|---|---|---|---|
| | nothing yet | 0 | 0 | 0.00 | 0.00 |

## The machine

- NixOS has no `/bin/bash`, and `cel-cxx` (under `ezcap`, so under
  everything here) builds cel-cpp with Bazel, whose genrules run
  `/bin/bash` and whose shell actions get an empty `PATH`. Three failed
  builds before the fix, which touches nothing in the repository:
  `/work/bin/bazel-sh` (a wrapper that sets a `PATH` when there is none)
  named by `BAZEL_SH` in `/root/.cargo/config.toml`'s `[env]`. Worth
  putting in the image or the flake's dev shell.

## Unfinished

(kept current)

## What I would do next

(kept current)

## Questions for the maintainer

1. Should `embedded` be a default feature of witmproxy, and should the
   default mode be `embedded` when it is? The branch leaves both off: the
   default binary and the default behaviour are today's.
