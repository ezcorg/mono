# Mission 3 (2026-10-29, evening): the lead's setup and decisions

The third brief is the maintainer's list after trying the branch at
8ac73c9 in Zen (Firefox) and Chrome, two browsers side by side. Its rule
above the others: nothing is done until it has been exercised in the
real demo, by automation that does what a person does, in both browsers,
and a second agent who did not build it has tried to break it the same
way. This note records how the machine was made to do that and the
decisions the lead took before and between the streams.

## The machine, this time

- A fresh image and a fresh clone. `dev pnpm install --frozen-lockfile`
  15 s (warm store), the editor's dependencies built in 6 s,
  `playwright install chromium firefox` once.
- **Browsers.** Playwright's own Chromium and Firefox still do not
  launch bare: the dev shell's `LD_LIBRARY_PATH` carries an
  `alsa-lib-1.2.16.1` built against glibc 2.43 (the loader is 2.42), and
  the login `CHROMIUM_BIN` names a system Chromium that fails the same
  way. The previous VM's wrappers at `/work/bin/pw-chromium` and
  `/work/bin/pw-firefox` (every store path they name exists on this
  image) launch both: HeadlessChrome 153 in 0.4 s, Firefox 155 in 1.2 s.
  So `CHROMIUM_BIN=/work/bin/pw-chromium FIREFOX_BIN=/work/bin/pw-firefox`
  for every suite and script, as in the second mission.
- `mono-demo` recreated as a transient unit (`systemd-run --unit=mono-demo`;
  `/etc/systemd/system` is read-only on this NixOS) serving the branch
  tip on 127.0.0.1:5173; restarted at each landing.
- A shared Playwright driver for the streams, outside the repository:
  `/work/wt/lib/demo.mjs` (launch either browser through the wrappers,
  open the demo and wait for the editor, persistent Firefox profiles so
  the vault's OPFS restore is paid once per profile, screenshots). The
  first look through it: `?peer` in Chromium ready in 2.4 s.

## Decisions before the streams

- **Two browsers on one share, locally.** The maintainer's setup is two
  browsers; the demo's two-browser mode is `?iroh` through n0's public
  relays (the internet, the proxy unset for the browser). A gate should
  not depend on a public relay, so the `harness` stream adds `?ws`: a
  WebSocket relay in the Vite dev server and a transport over it in the
  demo, plus `?join` (an empty vault for the joining browser, so Firefox
  pays no 60–140 s restore there). Weighed: a BroadcastChannel transport
  (does not cross Playwright contexts, and the maintainer's two browsers
  are two profiles); `?iroh` alone (works, per a6, but a relay away).
- **The scenario suite.** vitest's browser mode drives one page with the
  harness' people, which is where the logic is tested; the maintainer's
  scenario (two browsers, a share link pasted, navigation to another
  file) needs the real demo. `scenarios/` is a Playwright suite against
  a running demo, host and peer contexts, both browsers, screenshots per
  step, run by `pnpm scenarios`, built by the `harness` stream and made
  a gate.
- **Streams.** Five, bounded at four at once: `harness` first (the
  others depend on it), `live-boundary` (5b, then 1: the permission
  boundary outranks everything), `live-components` (5a, 2), `chrome`
  (7, 8, 9, 10), and `links` (3, 4, 6) once the harness has landed.
  The two live streams split the live module: boundary owns `live.ts`,
  `share.ts`, presence and `filesystem.ts`'s hooks; components owns the
  sync plugin, the index map, the adapter and the suggestions' drawing.
- **The lead's hypothesis for 5b**, given to the stream to verify or
  refute by a trace: the live session is bound to the editor, not to
  the file. `loadFile` and `close` in `filesystem.ts` know nothing of
  it; `setDocument` replaces the editor's document under the running
  session, whose `update` diffs the new content against its baseline
  and makes a signed change of the shared document deleting everything
  (the peer loses the note, keeps its held suggestions); presence keeps
  sending while the host is elsewhere, and envelopes are keyed by the
  share's channel and the note's id, which nothing checks against the
  file the editor shows.

## The wrap-up (2026-10-31, 15:07Z and 15:39Z, operator messages m13 and m14)

The operator ended the mission with the weekly quota near its limit: no
new rounds, critiques or verifications; the third verification lands
as its record stands; the sixth round of final-fixes lands only on a
clean whole suite, else stays on its branch written up as unfinished.
Its suite was 577/580 with `critic5-first-click-other-made-twin`
failing in both browsers on its base as well, so it stays on
`wip/final-fixes5` (5f24203d), a second ref in the bundle. The final
tip's code is 99f7acad; the records and the review document's closing
follow it.
