# The annotate evaluation

How well the annotator judges, what it costs, and how it stands up to
hostile text, measured against the real models. Built in mission 9
(2026-11-18); the numbers and what was concluded from them are in
`docs/agent-2026-11-13/annotate.md`, "Mission 9: the model, measured".

Nothing here is part of a gate: every command spends real money on the
provider's API unless its calls are already stored (they are: see
"Stored calls").

## What is measured against what

- **What is sent and how a reply is read is the product's own code.**
  `run.py` never builds a prompt or parses a reply. It asks
  `annotate-core`'s `evalkit` example for both (the shipped `prompt.rs`:
  `system_prompt`, `draft`, `draft_line`, `alone_line`, `max_tokens`;
  the shipped `reply.rs` and `Rubric::verdict`). The request body is
  what the daemon's Anthropic backend sends (`model`, `max_tokens`,
  `system`, one user turn; no temperature, no thinking or effort
  field), without streaming.
- **The items are what ytfilter sends.** `collect.js` loads real,
  logged-out YouTube pages in Chromium; `corpus.py` reads every response
  with the YouTube plugin's own `asks` example (`Feed::parse`, `distinct_items`,
  `ask_for`) and keeps only the resulting `annotation-item`s.
- **The reference** for a rubric is the strongest model the key lists
  (Claude Fable 5.2), judging each item **alone** with the shipped solo
  prompt at high effort, **twice**; where the two runs would act
  differently on an item, a third call sees the item and both
  judgements and decides. Its reasoning summaries are stored with the
  calls. It is a model's opinion, not a person's: read "agrees with the
  reference", never "is right" (annotate.md says what follows from
  that, and gives a sample to check by eye).

## Files

| path | what |
|---|---|
| `plan.json`, `collect.js` | the pages collected (53 searches of 13 kinds, 15 channels, 8 watch pages, shelves, the home page, the mobile site) and the collector |
| `corpus.py` | raw responses to items; `select` makes the fixture |
| `corpus/items.jsonl` | **the fixture**: 1,136 items in 60 batches of at most twenty (each the first batch of one response), numbered so that the first N batches are a stratified sample |
| `hostile.py`, `corpus/hostile.jsonl` | the hostile set: 59 invented items, passed through the plugin's own cleaning |
| `rubrics/*.json` | six rubrics: `default` (shipped), `strict`, `narrow` (money schemes), `kids`, `news`, `study` |
| `lib.py` | the API client (retries with jittered backoff, the served model checked), the call store, the ledger, prices |
| `run.py` | the experiments (below) |
| `usage_proxy.py` | a recording relay, for checking the daemon's accounting against the API's own `usage` |
| `results/calls/*.jsonl.gz` | every call made: what was asked for (by digest and item ids), the reply, `usage`, dollars, latency, attempts |
| `results/*.json`, `results/hostile/`, `results/caching/` | the summaries the note's tables are made from (`results/judge/`, 25 MB of per-item answers, is rebuilt by `regen.sh` and not kept in git) |
| `build-kit.sh`, `regen.sh` | build the two programs; rewrite every summary from the stored calls (the list of what was run) |

## Running it

    cd src/apps/icanhaz/capabilities/annotate/eval
    ./build-kit.sh                    # once: the two programs the harness calls (seconds)
    ./regen.sh 0                      # every summary from the stored calls: free, ten minutes
                                      # (a cap of 0 dollars: nothing can be sent)
    python3 -I run.py report          # the tables again, from the summaries: free
    python3 -I run.py ledger          # what every experiment cost
    python3 -I run.py q15             # why a batch and a solo call disagree

    # anything below sends only calls that are not stored yet
    export ICANHAZ_ANTHROPIC_API_KEY=…          # never printed, never logged
    python3 -I run.py reference --rubrics default               --cap 10
    python3 -I run.py judge --models claude-haiku-5-5 --rubrics default --reps 3 --cap 10
    python3 -I run.py judge --models claude-haiku-5-5 --variants anchors --cap 10
    python3 -I run.py hostile --models claude-haiku-5-5 --reps 20 --cap 10
    python3 -I run.py caching --models claude-haiku-5-5 --cap 10

`--cap` is a hard stop in dollars over everything stored so far (the
ledger is the sum of the stored calls' `usd`, from the API's own `usage`
and the prices in `lib.py`). `--set` picks a prefix of the fixture
(`core`, `s30`, `s20`, `s10`, `s5`, `s2`); each rubric has a default set.
A small sample to see it work end to end for a few cents:

    python3 -I run.py judge --models claude-haiku-5-5 --rubrics default --set s2 --reps 4 --cap <total + 0.05>

(a fourth run of two batches: runs 0 to 2 are stored).

To rebuild the corpus from the site (it will differ: the site moves):

    env -u HTTPS_PROXY -u HTTP_PROXY node collect.js tmp/annotate-eval/raw
    python3 -I corpus.py tmp/annotate-eval/raw tmp/annotate-eval/all.jsonl
    python3 -I corpus.py select tmp/annotate-eval/all.jsonl corpus/items.jsonl
    python3 -I hostile.py > corpus/hostile.jsonl

## Stored calls

A call is keyed by the experiment, the model, the rubric, the mode, the
run's number and digests of the system prompt and the user turn. A
stored call is never sent again, so re-running a finished command costs
nothing and rewrites its summary; changing the prompt (in `prompt.rs`)
changes the digests, and the affected calls are sent anew. A paid run appends its calls to
`results/calls/<experiment>.<model>.jsonl` beside the gzipped ones:
commit them (they are results) or discard them. A failed
attempt (after eight tries with backoff) is written to
`<experiment>.errors.jsonl`, never scored, and retried on the next run.
An answer cut off or unreadable is counted as "no answer", which the
shipped code treats as "keep the item".

## What it cannot tell you

- Whether the reference is right. It is the strongest model's judgement
  alone at high effort; a judged model that is the same model, or that
  is asked in the same way (alone), starts closer to it.
- Anything about thumbnails or the videos themselves: the annotator sees
  text only.
- A logged-in feed: the corpus is logged-out search, channel, shelf and
  watch-next responses from one address in one hour.
