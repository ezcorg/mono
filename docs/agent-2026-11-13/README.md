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
| `modes`: witmproxy reaches icanhaz in-process, as a child, or by URL | built, critiqued, fixed; being merged with the main branch | [modes.md](modes.md) |
| `grants`: plugin grants issued, listed, narrowed, revoked at the daemon | daemon half landed (critiqued, fixed); witmproxy half waits on `modes` | [grants.md](grants.md) |
| `inference`: icanhaz inference for witmproxy plugins | the daemon's budgets landed; the plugin side waits on `grants` | [inference.md](inference.md) |
| `annotate`: a labelling capability icanhaz provides | daemon side landed (critiqued, fixed); through witmproxy with `inference` | [annotate.md](annotate.md) |
| `youtube`: the plugin | the feed layer and fixtures landed; the plugin around it waits on `annotate` through witmproxy | [youtube.md](youtube.md) |
| `provided`: capabilities an application registers | design critiqued and revised | [provided.md](provided.md) |

## What the branch contains

| commit | what | why | how to try it | status |
|---|---|---|---|---|
| `051ae680` | the review document and four design notes | designs before code | read them | written |
| `ab7afc25` | `grants`, `provided`, `annotate` revised after one critique each | each note ends with the findings and what changed; the largest: applications authenticate with keys both ways and no secret crosses the wire; budgets belong to a narrowing lineage; the user's goals never enter the prompt that makes shareable labels | read the "Critique" tables | written |
| `1191d51c` | `ezcap`: a budget belongs to the lineage it was narrowed from; rescope in place | `broker.narrow(token, true)` reset `state.tokens`: any holder could refresh its own budget | `cargo test -p icanhaz-host -p icanhaz-broker -p ezcap --lib lineage` | landed; Opus-built, critiqued |
| `9ea093ce` | icanhaz: an application registers by key, proves itself per connection, declares kinds by WIT, and holds its and its subjects' grants at the daemon, with a change feed and ordered persistence (`icanhaz:nocap/applications`, the `provided` kind) | decision 2: grants live at icanhaz | `src/scripts/check-icanhaz.sh`; the tests in `broker/src/applications_tests.rs` are the refusals, one by one | landed (daemon half); Opus-built; code critique found 4 security bugs, fixed |
| `b2dcced0` | icanhaz: `annotate` (`icanhaz:annotate/annotate@0.1.0`), its core library, `icanhaz:nocap/state` and `settings` for store components, the rubric as declared configuration, `icanhaz annotate`, system TLS roots for the inference client | decision 8 | `src/scripts/check-icanhaz.sh`; with a daemon running (`ICANHAZ_ECHO=1 ICANHAZ_CONSENT=auto cargo run --bin icanhazd`): `cargo run --bin icanhaz -- annotate --url https://youtu.be/dQw4w9WgXcQ --title "You won't believe this"`; real model: `ICANHAZ_REAL_MODEL_TESTS=1 cargo test -p icanhaz-host -p icanhaz-broker -p ezcap -p annotate-core --lib five_items_through_a_real_model -- --nocapture` with the key in the environment | landed (daemon side); Opus-built; code critique found 2 security bugs, fixed; real-model run recorded in the ledger |
| `96d87b2d` | annotate: the output bound covers the model's thinking | the first real run lost four answers of five to it | the real-model command above | landed |
| `67bf7b7e` | `witmproxy-plugin-ytfilter`: the `feed` layer (find the feed in a YouTube response, list items, remove or mark, re-encode byte-exactly) and 20 scrubbed real fixtures | the plugin's core, testable without a proxy | `cargo test -p witmproxy-plugin-ytfilter` | landed; Opus-built; critique with the rest of the plugin |
| `2d1a2956` | inference: a budget is reserved at admission and settled on the usage frame | concurrent calls all passed a nearly spent budget; a dropped stream was never charged | `cargo test -p icanhaz-host -p icanhaz-broker -p ezcap -p annotate-core --lib inference::tests` | landed; Opus-built; critique with the witmproxy side |

## The cut taken

The brief's order, with two changes. `modes` carries the client crate and
the benchmark, because every later stream stands on the client and the
numbers decide whether "admit at the daemon" is affordable. `grants` is
split in two builders (the daemon half in the broker crate, then the
witmproxy half) so the daemon half can be built while `modes` is still
open.

## Benchmark (decision 7)

`cargo run --release -p icanhaz-host --example bench_calls`: a capability
call through the daemon's gate (the token validated, the grant's clause
admitted by its membrane, a store component run), measured on this VM
(12 vCPUs). "In-memory" is the transport an embedded daemon uses;
"WebSocket" is loopback to a separate listener, what a child or connected
daemon costs.

| transport | call | in flight | calls/s | p50 | p99 |
|---|---|---|---|---|---|
| in-memory | small | 1 | 44-51k | 18-21 µs | 34-45 µs |
| in-memory | small | 32 | 82-84k | 0.3 ms | 1.4-1.6 ms |
| in-memory | small, grant with a clause | 1 | 48.9k | 20 µs | 33 µs |
| in-memory | 64 KiB body | 1 | 18-19k | 48 µs | 0.1 ms |
| in-memory | 64 KiB body | 32 | 13-14k | 1.7-2.0 ms | 8-10 ms |
| WebSocket | small | 1 | 15-17k | 56-60 µs | 84-107 µs |
| WebSocket | small | 32 | 81-85k | 0.34 ms | 0.9-1.3 ms |
| WebSocket | small, grant with a clause | 1 | 16.3k | 59 µs | 91 µs |
| WebSocket | small, grant with a clause | 32 | 80.8k | 0.36 ms | 0.8 ms |
| WebSocket | 64 KiB body | 1 | 7.3-8.9k | 107-132 µs | 149-221 µs |
| WebSocket | 64 KiB body | 32 | 11k | 2.7-2.8 ms | 5.9-6.9 ms |

So a separate process costs about 40 µs a call over in-process, and
"well over thousands of calls a second" holds with room: 16k sequential,
80k with calls in flight.

What was in the way, and fixed: the 64 KiB call first measured about
1,000 calls a second on both transports. wRPC's frame writer has a
`tracing` span that formats its buffer in hex, and in a process with no
tracing subscriber installed the `log` compatibility path records every
span's fields, so each write paid for 64 KiB of hex. Every real embedder
(icanhazd, the tray, witmproxy) installs a subscriber; the benchmark now
does too, and the client crate's documentation says why it matters. The
span itself is in the wRPC submodule and is worth removing upstream.

What remains: with calls in flight, calls to one component run one at a
time (they share a wasmtime store), which is the ceiling in the 32-way
rows; and the figures are with a no-op subscriber, so a daemon logging at
debug level pays for formatting. The `provided` stream adds the
forwarded path.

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
| 11-14 00:41 | annotate's opt-in test, five made-up items, `claude-haiku-5-5` (one answer of five: the output bound was spent on thinking) | 1,220 | 544 | 0.0004 | 0.00 |
| 11-14 00:42 | the same after raising the bound: five of five, an injected instruction ignored, 6.6 s | 1,220 | 1,038 | 0.0006 | 0.001 |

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
