# Fixtures: YouTube feeds as a logged-out browser received them

Twenty responses captured on 2026-11-13 with headless Chromium
(Playwright), no account, desktop (`www.youtube.com`) and mobile
(`m.youtube.com`), then scrubbed of everything session-bound. The tests
in `../tests/` and `../src/feed/` read them, and so does the plugin's
end-to-end test in witmproxy's suite
(`src/apps/witmproxy/src/plugins/ytfilter_tests.rs`), which serves them
through a real proxy; `REPORT.md` describes what
they hold (transports, every renderer's field paths, how removal behaves
in a real browser) and is the reference for the `feed` module.

| Path | What |
|---|---|
| `*.html`, `*.json` | the fixtures: pages (`ytInitialData` inline) and `youtubei/v1/*` continuations |
| `MANIFEST.json` | per fixture: request, content type, and every feed item as the reference reader saw it |
| `REPORT.md` | what the captures showed, and how they were scrubbed and verified |
| `tools/capture.js` | the capture (`node tools/capture.js desktop\|mobile`); writes `raw/` |
| `tools/scrub.py` | `raw/` to these fixtures and `MANIFEST.json`; deterministic |
| `tools/verify.py` | the scrub check: no session value from `raw/` in any fixture, no generic marker (`ip=`, `visitorData`, cookies, …), and each fixture's item sequence equal to its raw response's |
| `tools/feed.py`, `tools/ytlib.py` | the reference reader: locating and decoding payloads, re-encoding them exactly, and every field's path |
| `tools/removal-test.js` | the real-browser experiment that removed items from live responses |

All Python is standard library: `python3 -I tools/verify.py`. Without a
`raw/` (the normal case: it is not in the repository) it checks the
generic markers only; `YT_CAPTURE_RAW=<dir>` points it, and `scrub.py`,
at a capture's raw responses.

**`raw/` must never be committed.** It holds the unscrubbed responses:
Set-Cookie values, visitor ids, the client IP, tracking params. It is
git-ignored here (`../.gitignore`); keep it outside the repository.

Recapturing changes the fixtures and the manifest together; the tests
compare `feed` with the manifest, so re-run them, and `verify.py` with
the new `raw/`, before committing a new capture.

`cut/` holds pieces of later captures, cut to the items a test needs and
scrubbed by the same `scrub_json` (not in `MANIFEST.json`, which lists
the twenty above): `desktop-channel-videos-members.continuation.json`,
an ordinary and a members-only lockup from a channel's grid (the lead's
evaluation capture of `/@LinusTechTips/videos`, 2026-11-18).
