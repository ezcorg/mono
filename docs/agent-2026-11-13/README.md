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
| `modes`: witmproxy reaches icanhaz in-process, as a child, or by URL | building | [modes.md](modes.md) |
| `grants`: plugin grants issued, listed, narrowed, revoked at the daemon | design critiqued and revised; daemon half building | [grants.md](grants.md) |
| `inference`: icanhaz inference for witmproxy plugins | not started | |
| `annotate`: a labelling capability icanhaz provides | design critiqued and revised | [annotate.md](annotate.md) |
| `youtube`: the plugin | fixtures being captured | |
| `provided`: capabilities an application registers | design critiqued and revised | [provided.md](provided.md) |

## What the branch contains

| commit | what | why | how to try it | status |
|---|---|---|---|---|
| `051ae680` | the review document and four design notes | designs before code | read them | written |
| `ab7afc25` | `grants`, `provided`, `annotate` revised after one critique each | each note ends with the findings and what changed; the largest: applications authenticate with keys both ways and no secret crosses the wire; budgets belong to a narrowing lineage; the user's goals never enter the prompt that makes shareable labels | read the "Critique" tables | written |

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
this VM at 22:12Z on 2026-11-13 (`/run/rig/env`).

Model for tests: **`claude-haiku-5-5`**, the cheapest current model
(0.10 USD per million input tokens, 0.50 per million output, for prompts
up to 100K tokens). Checked with one request through the proxy. Two
things about it shaped the code: it rejects a non-default `temperature`
(the Anthropic backend no longer sends one), and it thinks by default, so
its output count includes thinking tokens.

| date (UTC) | what ran | input tokens | output tokens | cost (USD) | running total |
|---|---|---|---|---|---|
| 11-13 23:58 | one `curl` to confirm the model id through the proxy | 18 | 4 | 0.000004 | 0.00 |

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
2. The mirror's lease (grants.md): when witmproxy cannot reach the daemon
   for 30 s, plugins' daemon-held capabilities stop admitting, event
   handling included, so a quit tray app in connect mode stops plugins
   half a minute later, and whoever can stall the daemon can switch a
   filtering plugin off. The other choice (`--plugins-icanhaz-lease 0`)
   trusts the copy for as long as the daemon is away, so a revocation made
   meanwhile waits for the reconnect. Which should be the default?
