# Mission 5 (2026-11-06): the lead's setup and decisions

The fifth brief (`/work/handoff/brief-5.md`) is the maintainer's list
after trying the branch at a4b90929, and three answers to mission 4's
open questions. The process is mission 4's: one critique, then one
acceptance pass on the critiqued code, one bounded fix round after each,
land. The plan is 20 hours, with the wrap-up at hour 16. Mission 5
started at 18:12Z, so the wrap-up begins at 10:12Z on Nov 7.

## The machine, this time

- The same VM; /work/mono at a4b90929; `mono-demo` was still serving
  5173.
- Worktrees under /work/wt on `wip/<stream>`, made by
  `/work/wt/setup-m5.sh` (mission 4's script). Ports: a builder's dev
  server at 5175 + n, its critic's at 5195 + n, its acceptance pass's
  at 5215 + n, the gate server at 5190.
- `/work/wt/land.sh` now keeps the `Co-Authored-By: Claude Opus 5.5`
  trailer. The lead is Opus 5.5 for this whole mission.
- The gate is the whole fast suite once per landing, at the default
  two workers per engine (scenarios/README.md still says two; mission
  4 ran four workers once, as the load stream's acceptance).
- Subagent briefs are under `/work/wt/briefs/m5-*` (outside the
  repository). The maintainer's words are kept verbatim in
  `items-<stream>.md`.

## The cut

These are the brief's streams. The leftovers from answer 2 are placed
like this:

| leftover (answer 2) | stream |
|---|---|
| the TypeScript worker never stops | eznote-2 |
| caret, scroll and undo per tab; a pane-focus key; the RTL strip | tabs-2 |
| a note covered by two shares is live with one | share-coverage (it changes what a share covers) |
| a doodle drawn on two replicas while not live gives a conflict copy | doodle-2 |
| the twin-task first click (one bounded hour, Firefox) | suggest (the live-transaction stream), last |

The first wave is `suggest`, `comments-3`, `tabs-2` and `chrome-2` (the
four heavy slots). `eznote-2` runs beside them as a light stream: an
icon contact sheet and one worker fix, with no scenario load. After
that come `share-coverage` and `history`, then `doodle-2`.

## Overlaps handed to the builders

- suggest and comments-3 both touch highlight colours: suggest owns
  the suggestion colours, comments-3 owns the comment rules.
- tabs-2 and chrome-2 both touch codeblock's toolbar: tabs-2 owns the
  strip, chrome-2 owns the delete confirmation. chrome-2's layout-shift
  table names the tab transitions, and tabs-2 reruns them after landing.
- share-coverage comes after comments-3, because it moves reactions
  and resolutions while comments-3 only restyles them.

## Operator messages

- m32 and m33 (18:12Z): no commit in two hours, and STATUS.md stale.
  I rewrote STATUS.md with the burn-down at once. m34 (18:12Z): the
  no-commit alarm is the watch's known false alarm at a session's
  start; nothing to explain.
- m30 (from the previous run): its body is not on disk; mission 4's
  STATUS says m18-m30 were acted on.
- Memory (18:57Z): an OOM kill hit a Chromium while five builders, the
  baseline suite and three whole vitest runs ran at once. Since then,
  whole `pnpm test:run` runs take turns machine-wide
  (`flock /work/wt/vitest.lock`), idle dev servers are stopped, and the
  baseline suite was stopped at 784 passed / 33 failed under that load
  (not a measurement). Mission 4's last whole suite stands as the
  baseline.
- m35 (20:16Z): no commit in two hours. eznote-2 landed at 20:22Z;
  STATUS.md was updated.
- m36 (20:47Z): no more than three browser-driving jobs at once. Every
  scenario and vitest browser run now goes through
  `/work/wt/browser-slot.sh` (three flock slots, waiting for a free
  one); the gate suite holds one. doodle-2 waits until slots are free.
- m37 (21:18Z): the weekly window rose 29% → 38% in three hours, and
  the hard stop is at 70%. Chosen: the wrap-up moves to hour 12
  (06:12Z), and at most four subagents run at once (a new launch waits
  for one to finish). Six were running at m37, three of them short fix
  rounds, so the count settles without cutting anyone's work.
- 00:08Z, the lead's slip: a `git -C /work/mono checkout a4b90929 -- .`
  meant for one directory reverted the whole working tree and index to
  mission 4's tip for about a minute. Nothing was committed from it.
  The tree was restored from HEAD (one file the restore re-added,
  `save-indicator.ts`, was removed again) and mono-demo was restarted.
- 00:12Z: rig's watchdog ended the run at its 6 h ceiling and restarted
  it with the conversation intact. The two subagents it cut
  (share-coverage's fix round, doodle-2's critique) were resumed from
  their transcripts. Since then, subagents run their gates in the
  foreground: a builder had waited for an hour on a background unit
  whose end never reached it.
