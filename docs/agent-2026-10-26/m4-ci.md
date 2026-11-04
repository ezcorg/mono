# Mission 4, stream `ci` (A7): CI parity for the browser suites and the scenarios

Branch `wip/ci` from 67cfb0de. Budget 2 h.

**Untested in GitHub Actions.** Actions cannot run here. Every command
the new jobs run was proved on this NixOS VM from a clean checkout of
the branch (`git worktree add --detach /work/wt/ci-clean wip/ci`, no
node_modules), through `nix develop -c`, under systemd units
(`wt-ci-prove`, `wt-ci-prove2`), while three other streams loaded the
machine. Both workflow files say so at the top of the jobs.

## What was added

| file | what |
|---|---|
| `flake.nix` | `playwrightLibs`: the 52 libraries Playwright's Chromium and Firefox downloads load beyond nix-ld's default set, from the locked nixpkgs; exported as `PLAYWRIGHT_NIX_LD_LIBRARY_PATH` (Linux only), not on `LD_LIBRARY_PATH` |
| `src/scripts/pw-browser.sh`, `pw-chromium.sh`, `pw-firefox.sh` | the repository's version of `/work/bin/pw-*`: find the binary Playwright would start (the editor's `playwright` package's `executablePath()`), unset `LD_LIBRARY_PATH`, give nix-ld its default dir plus the shell's libraries, exec. No store path in the scripts. shellcheck clean |
| `src/scripts/check-editor-scenarios.sh` | the scenario job: vite in the background on 127.0.0.1 (`PORT`, 5173 by default), wait for the page (fail after 120 s), the suite at 2 workers per engine into `tmp/ci-scenarios`, then the rerun policy (the fix round, below); the server stopped by a trap. Arguments go to the runner (`--grep x`). shellcheck clean |
| `scenarios/run.mjs` | `--rerun <dir>`: only what failed (not `open`) in `<dir>/report.json`, each in its engine; stray rejections taken and counted (below) |
| `scenarios/accept-idb.scenario.mjs` | its `download` helper handles its pending wait |
| `.github/workflows/pr-tests.yml` | job `markdown-editor-firefox` (continue-on-error); `CHROMIUM_BIN` = `pw-chromium.sh` in the markdown-editor and codeblock jobs; codeblock's "no Firefox suite" said |
| `.github/workflows/editor-scenarios.yml` | the scenario job, artifact `editor-scenarios` (both reports, `events.log`, failure shots, the dev server's log) |
| `.github/actionlint.yaml` | the self-hosted labels (`nix`, `linux-vm`, `linux-vm-trusted`) so `actionlint` runs clean over every workflow |

## Decisions

- **Browsers.** nixpkgs' `playwright-driver.browsers` would need no
  nix-ld, but it is Playwright 1.59 in nixos-26.05 and the packages use
  1.63, which refuses other browser builds. So the downloads stay
  (`playwright install chromium firefox`) and run through nix-ld, the
  missing libraries resolved by the flake (`lib.makeLibraryPath`).
  `/work/bin/ff-libs.txt`'s list mapped to attribute names one to one
  (plus `cups` for Chromium); store hashes differ from the wrapper's
  (a different nixpkgs), which is the point. The Chromium jobs now use
  the wrapper too, so they no longer depend on the image's nix-ld set;
  the wrapper only adds libraries after nix-ld's default dir.
- **The scenarios in a workflow of their own**, on PRs that touch
  `src/typescript/**`, the lockfile, the flake or the scripts, with
  `concurrency` cancelling an older run: 15 min idle, 40+ loaded is too
  much for a Rust-only PR. It gates (no continue-on-error) because a
  failure counts only after failing again alone; the `open` scenarios
  never fail a run. `timeout-minutes: 90` (TIMING below).
- **Firefox vitest `continue-on-error`**: 61 of 1395 tests fail (below),
  the known Firefox-only ones of SESSION.md (synthetic clipboard events,
  rich embeds' frames, focus after menus, code-tabs' hidden blocks...)
  plus `clipboard.test.ts` whole. `--no-file-parallelism` because files
  that move the focus fail together in parallel there (SESSION.md).
  `timeout-minutes: 60` (17 min here).
- **codeblock has no Firefox suite** (its vitest config has Chromium
  only): nothing added. Its puppeteer e2e keeps the image's
  `/usr/bin/google-chrome`: pointed at Playwright's Chrome
  (`CHROME_PATH`) it launches here, and `editor.spec.ts` fails 7 tests,
  alone too (SESSION.md); untriaged, so CI is left as it was.
- **`tmp/` in a fresh checkout**: the runner already `mkdir -p`s its
  `--out` and the scenarios that write under `tmp/` make their dirs; the
  script makes `tmp/` for the server log. Proved: the clean checkout had
  none.
- **A Rust workspace check** (`CEL_CXX_FFI_SKIP_BUILD=1`, the
  `key.public` placeholders) was not added: not in this stream's items;
  the lead's addendum says what it would need.

## Found and fixed: a stray promise ended the suite

The first clean run of the suite (`30-scenarios`) died after 13 min
with no report: `accept-idb`'s export helper set up
`waitForEvent('download')`, the title-bar action then threw under load,
and the pending wait rejected unheard when the runner closed the
context; Node exits on an unhandled rejection. The runner now takes
such a rejection and counts it (the fix round, below), the helper
handles its wait, and the script reruns only when the first run left a
report. Two more
unhandled `filechooser` waits in accept-idb are in SESSION.md.

## The fix round (critique and the lead's decisions)

- **Rerun policy** (the lead): the suite's failures again one engine at
  a time with one worker (`tmp/ci-scenarios-rerun1-<engine>`), then what
  failed there once more (`rerun2-<engine>`); a failure counts only if it
  fails both. A runner that ends otherwise (a signal, a death before its
  report, a stray rejection outside any scenario) fails the job at once.
  `--rerun` now keeps to its run's `--browser`. Said in the script's
  header, the workflow's and scenarios/README.md.
- **Stray rejections count** (`run.mjs`): each is charged to every
  scenario running at that moment, which fails with it among its
  failures even if it had passed (a worker keeps its scenario one
  event-loop turn past closing its contexts, when such a rejection
  arrives); one outside any scenario fails the run; all are in
  `report.json` (`strays`) and the summary line. With several workers an
  innocent neighbour may be charged (Node does not say whose a rejection
  is); the rerun, one scenario running, settles it. Checked with a
  temporary scenario that passes but leaves a `waitForEvent` pending
  (removed after): `FAILED`, "[a stray promise] rejected with no one
  listening: page.waitForEvent: Target page, context or browser has been
  closed", `1 stray rejection (0 outside any scenario)`, exit 1.
- **The dev server**: the script now fails with a plain message and the
  server's log when the page has not answered after 120 s (as it already
  did when vite exited).
- **The Chromium jobs** on the wrapper are marked "untested in GitHub
  Actions" in their comments: proved here at `--maxWorkers 2`, not at
  CI's settings.
- **The policy tested with made-up reports**: `RUNNER=<a stand-in>`
  (tmp/policy/fake-runner.mjs, not committed: it writes a report per
  attempt from a plan) through the real script and dev server, four
  cases: all pass (exit 0, no rerun); failures passing in rerun1
  (Firefox) and rerun2 (Chromium) (exit 0); one failing all three times
  (exit 1, "chromium: failures stand"); a stray outside any scenario
  (exit 1, both engines "failures stand (exit 2)"). shellcheck and
  actionlint clean again; `check-editor-scenarios.sh --grep accept-idb`
  on the real runner: 10/10 in 52 s, exit 0.

Recorded, not changed:

- Every Linux `nix develop` of the workspace shell now fetches the
  browser libraries (`playwrightLibs`, a closure of about 338 MB, most
  of it GTK and X11; much was already there through `chromium`), for
  every job and every developer, whether or not they run a browser. A
  separate `devShells.browsers` would spare the others at the cost of a
  second shell to keep in step.
- The wrappers find Playwright through markdown-editor's `package.json`
  (`createRequire`): codeblock's suite uses the same Playwright (one
  version in the lockfile), but a package that pinned another would get
  markdown-editor's browser build.
- The Firefox job has no path filter, as no job of `pr-tests.yml` has:
  17 min of a runner on every PR, Rust-only ones too.

## The steps proved

From `/work/wt/ci-clean`, the `wt-ci-prove` unit (no login environment,
so no host `CHROMIUM_BIN`), in order; the vitest jobs beside the
scenario suite. Deviations from the workflow lines: the Chromium suite
at `--maxWorkers 2` (the machine's load; CI runs `run test:run`), the
dev server on port 5187 (5173 is the machine's demo), and
`playwright install` found its browsers cached (in CI it downloads).

| step | command (`nix develop -c` ...) | time | exit |
|---|---|---|---|
| checkout | `git worktree add`, `git submodule update --init --recursive` | 11 s | 0 |
| install | `pnpm install --frozen-lockfile` | 10 s | 0 |
| build | `pnpm --filter "@joinezco/markdown-editor^..." run build` | 9 s | 0 |
| browsers | `pnpm --dir src/typescript/markdown-editor exec playwright install chromium firefox` | 1 s | 0 |
| editor, Chromium | `CHROMIUM_BIN=…/pw-chromium.sh` `vitest run --maxWorkers 2` | 315 s | 1: 2 of 1395 failed, `own-line-keys.test.ts` (card under a URL), **passed alone** (8/8) |
| editor, node | `vitest run --config vitest.node.config.ts` | 3 s | 0 |
| editor, Firefox | `FIREFOX_BIN=…/pw-firefox.sh` `vitest run --config vitest.firefox.config.ts --no-file-parallelism` | 1020 s | 1: 61 failed, 1191 passed, 17 of 96 files (continue-on-error) |
| codeblock build | `pnpm --filter "@joinezco/codeblock^..." run build` | 8 s | 0 |
| codeblock browsers | `pnpm --dir src/typescript/codeblock exec playwright install chromium` | 2 s | 0 |
| codeblock | `CHROMIUM_BIN=…/pw-chromium.sh pnpm --dir src/typescript/codeblock run test` | 25 s | 1: the 4 e2e files cannot find `/usr/bin/google-chrome` (not on this VM; the CI image has it); 94 passed |
| scenarios, first | `src/scripts/check-editor-scenarios.sh` (before the fix) | 806 s | 1: the runner died (above) |
| scenarios | `src/scripts/check-editor-scenarios.sh` (`wt-ci-prove2`, after the fix) | 3488 s | 1: 922/942 passed (and 3/18 `open` ones) in 55 min 34 s; the 20 failures rerun alone in 2 min 31 s: 19 passed; `final2-join-and-rejoin-real-timing` (Firefox) failed again ("one host caret on the peer, not within 8000 ms", a real-timing window), and passed on a third run alone (both engines, 2/2) |

Gate after the last change: `check-editor-scenarios.sh --grep accept-idb`
(the file touched, both engines, 2 workers): 10/10 in 1 min 2 s.

actionlint (`nix run --inputs-from . nixpkgs#actionlint`, every
workflow): clean.

## Timing

The suite took 55 min 34 s at 2 workers per engine (CPU 95 min, the
scenarios summed 211 min) with three other streams on the machine and,
for its first 17 minutes, this stream's own Firefox vitest beside it;
m3-fast-suite.md measured about 15 min on the idle VM. The job adds
install, builds and the browsers' download (under a minute here with
warm caches; a few minutes cold) and the rerun (2.5 min for 20).
`timeout-minutes: 90` covers the loaded figure with margin; a CI
runner with fewer cores than 12 would need `WORKERS` lowered (the
runner's own default is a sixth of the cores) and the timeout raised.

## Open

- The jobs have never run in Actions: the runner image's nix-ld, its
  network for `playwright install` (about 300 MB) and its cores are
  assumptions. If the CI image has no nix-ld, the wrappers say nothing
  useful (the binary fails to load); nixpkgs' Playwright browsers at a
  matching version would be the way then.
- `final2-join-and-rejoin-real-timing` (Firefox, real timing) failed
  the suite and one rerun alone, then passed: the lead's second rerun
  absorbs that case (SESSION.md).
- The Firefox suite's 61 failures: until they pass or are marked, the
  job reports without gating.

Hours: 1.4 of 2 (22:05-23:30Z), and the fix round 0.3 of 0.75 (23:32-23:50Z).
