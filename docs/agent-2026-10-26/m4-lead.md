# Mission 4 (2026-11-04): the lead's setup and decisions

The fourth brief is the maintainer's list after mission 3 and the rules
that replace mission 3's standard: budgets that stop a unit, one
critique and one acceptance pass per stream and then one bounded fix
round, the scenario as the reproduction, the fast suite as the gate once
per landing, independent landings, no polling between subagents, a
burn-down in STATUS.md, operator messages acted on at once.

## The machine, this time

- The same VM as mission 3, /work/mono at c99bc398 on the branch.
  node_modules and the Playwright browsers were still in place; the
  wrappers at /work/bin launch both engines. `mono-demo` recreated at
  16:37Z with `/work/bin/mono-demo-restart` (a transient unit, 5173).
- Worktrees under /work/wt on `wip/<stream>`, made by
  `/work/wt/setup-m4.sh` (install from the shared store and the
  editor's dependencies built: about 30 s each). Ports: a builder's dev
  server at 5175 + n, its critic's at 5195 + n, its acceptance pass's at
  5215 + n.
- Upstream `main` moved by one commit (df502747, a `.gitmodules` entry
  removed); the branch did not touch `.gitmodules`, so the rebase is
  clean, but it rewrites all 110 hashes the review document cites.
  Decision: the rebase is the last landing at the wrap-up (no wip branch
  is disturbed by it), unless the operator prefers a merge commit (q2).

## The cut

The brief's streams, as written, with three changes:

- Part A is split: `finish` takes A1-A4 (its budget of 8 h is already
  the sum of those four); A5 (the editor under load) is its own bounded
  stream `load`, run when the machine is quiet, since `--workers 4`
  would perturb every other stream's scenario runs; A7 (CI parity) is a
  small stream `ci`; A6 (the rebase) and A8 (cleanup) are the lead's at
  the wrap-up.
- `presence-selection` (B3) starts after `files-collab` has an API for
  carets and selections inside a fence, so it builds prose selections
  on the same surface instead of a second one.
- The first wave is `finish`, `files-collab`, `comments`, `tabs-splits`
  (the four heavy slots) with `malleable` beside them (design only).
  `licensing` waits on the licence question (q1): the repository is
  AGPL-3.0-only and the brief says GPLv3.

## Operator messages

- m18, m19 (16:38Z): STATUS.md stale, no commit in two hours. STATUS.md
  rewritten with the burn-down at once; m20 (16:38Z) withdrew m18 (the
  watch had measured mission 3's last commit).
- q1 and q2 answered 17:09Z: AGPL-3.0-only kept (the maintainer closed
  it with m25 at 17:59Z: intended, no decision pending); origin/main
  merged as one commit (68307277) rather than rebased.
- m23 (17:09Z): the lead's turn had ended at 16:59Z and the harness cut
  the five builders ten minutes later; all resumed from their worktrees
  at 17:10Z (about ten minutes lost each). Rule kept since: the lead
  stays in its turn on a Monitor while subagents run.
- m24 (17:42Z): critique first, then the one acceptance pass on the
  critiqued code. tabs-splits' early pass (run beside its critique) was
  voided by the critique's blocker and the single pass ran after the fix
  round; every later stream follows the order.
