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
