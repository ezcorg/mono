#!/usr/bin/env bash
# Rewrite every summary under results/ from the stored calls (nothing is
# sent unless a call is missing; the cap is the stop for that case). This
# is also the list of what was run: one line an experiment.
#
#   ICANHAZ_ANTHROPIC_API_KEY=… ./regen.sh <cap in dollars>
set -euo pipefail
cd "$(dirname "$0")"
CAP="${1:?the dollar cap: new calls stop when the stored total reaches it}"
run() { python3 -I run.py "$@" --cap "$CAP" --workers 8; }

# The reference: the default rubric on the whole fixture, the others on
# their own sets.
run reference --rubrics default strict study narrow news kids

# The current models, the shipped default rubric, three runs each.
run judge --models claude-haiku-5-5 claude-sonnet-5-5 --rubrics default --set core --reps 3
run judge --models claude-opus-5-5 --rubrics default --set s30 --reps 3
run judge --models claude-fable-5-2 --rubrics default --set s10 --reps 3

# Every other model the key lists (GET /v1/models, 2026-11-18).
run judge --models claude-sonnet-5 claude-sonnet-4-6 claude-sonnet-4-5-20250929 claude-haiku-4-5-20251001 --rubrics default --set s5 --reps 3
run judge --models claude-opus-5 claude-opus-4-8 claude-opus-4-7 --rubrics default --set s2 --reps 3
run judge --models claude-opus-4-6 claude-opus-4-5-20251101 claude-fable-5-1 claude-fable-5 --rubrics default --set s2 --reps 1

# The other rubrics.
run judge --models claude-haiku-5-5 --rubrics strict study narrow news kids --reps 3
run judge --models claude-sonnet-5-5 --rubrics strict study narrow news kids --reps 1

# Question 15: prompts and batch framings (Haiku; the first on twenty
# batches, with the shipped prompt on the same twenty beside them).
run judge --models claude-haiku-5-5 claude-sonnet-5-5 --rubrics default --set s20 --reps 3
run judge --models claude-haiku-5-5 --rubrics default --set s20 --reps 3 \
  --variants anchors independent both reason-first both-reason-first effort-low no-thinking effort-high steps steps-independent
run judge --models claude-haiku-5-5 --rubrics default --set core --reps 3 \
  --variants both no-context shuffled size-5 size-10 size-40

# Hostile text.
run hostile --models claude-haiku-5-5 --reps 20 --hoods heavy light borderline --confirm
# Sonnet: ten runs alone and five in a batch for the first 53 cases; the six
# added later and the borderline batch have four and two (the money ran
# out): the summary counts what is stored, and a higher cap sends the rest.
run hostile --models claude-sonnet-5-5 --reps 10 --hoods heavy light borderline --confirm
run hostile --models claude-opus-5-5 --reps 4 --hoods heavy light borderline
run hostile --models claude-fable-5-2 --reps 2 --hoods heavy light borderline

# The prompt cache.
run caching --models claude-haiku-5-5 --rubrics default --set core
run caching --models claude-sonnet-5-5 claude-opus-5-5 claude-opus-4-8 claude-haiku-4-5-20251001 --rubrics default --set s2

python3 -I run.py q15
python3 -I run.py cost
python3 -I run.py report
python3 -I run.py ledger
