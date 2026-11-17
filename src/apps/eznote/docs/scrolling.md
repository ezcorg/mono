# Why wheel scrolling is laggier in the Linux build (m8 D3)

The maintainer: "Mouse-wheel scrolling is laggier (a lower frame rate) in
the Linux build than the demo is in a browser; dragging the sidebar is
smoother than scrolling."

## The answer, short

**Not explained here, not fixed here.** What was measured on this
machine (no GPU, Xvfb, no vsync) explains no drop in frame rate: the
main thread's lateness while the wheel scrolls is a median of 3-5 ms
and a 90th percentile of 7-9 ms per frame, against a 16.7 ms frame.
One thing of ours that *could* matter on a desktop with a GPU was
removed: a non-passive `wheel` listener on every code window's tab bar.
The rest are hypotheses for the maintainer to test on his machine, with
one command (section 5).

- **What the page does per scrolled frame is small** (Chromium: under
  1 ms of scroll handlers and about 1.2 ms of style per frame, no forced
  layout, no long task; WebKitGTK: 0.1-0.3 ms of handlers per frame).
  Most of it is CodeMirror's: every code window on screen measures
  itself on every scroll event, and the code windows are also what costs
  most to draw (hidden: 3 ms median lateness instead of 4).
- **Removed**: the code windows' tab strips each held a non-passive
  `wheel` listener; a note with twenty fences had twenty, now none. A
  non-passive wheel listener keeps a browser from scrolling that region
  off its main thread; whether WebKitGTK scrolls eznote's panes off the
  main thread on his desktop at all (they are overflow boxes, and this
  VM has no threaded scrolling to show) is not known here. It changes no
  frame time here.
- **Smooth scrolling**, compared over the same 3,000 px (the earlier
  comparison was over 4,000 px against 1,107 px and overstated it): with
  WebKitGTK's smooth scrolling on, 31 scroll events per 1,000 px and a
  lateness of 4-5 / 8 ms (median / p90) per frame; off, 13 events per
  1,000 px and 3-4 / 7-8 ms. Per frame, the same; per 1,000 px, about a
  fifth less main-thread time and handler time. Whether it *feels*
  better cannot be judged here.
- **"Dragging is smoother"**: a hypothesis. The first measure dragged a
  split's edge (no scroll at all), not the scrollbar. Dragging the pane's
  scrollbar over the same 3,000 px: 23 scroll events per 1,000 px and a
  lateness of 1 / 6-8 ms per frame, about half the main-thread time per
  1,000 px of the wheel's; the drag moved fewer pixels per frame (about
  16 against 30), so per frame it asks less of everything. That fits his
  observation; it does not explain a lower frame rate on his desktop.

The Chromium and WebKit figures below are not comparable with each
other: Chromium's are 30 synthetic wheel events of 100 px through the
DevTools protocol, WebKit's xdotool's wheel notches on X11 (WebKit's
own step per notch).

## 1. What the app does per scrolled frame (Chromium)

`scripts/scroll-chromium.mjs <demo url>`: the markdown editor's demo in
eznote's layout (`?tabs`), a long note (twenty `ts` fences, five images,
nested lists, four tables), 30 real wheel events of 100 px, one a frame,
measured through the DevTools protocol. Two runs (comments off and on):

| | comments off | comments on |
|---|---|---|
| scrolled, frames | 3,000 px, 89 frames | 3,000 px, 88 frames |
| frame time (rAF), median / p95 | 16.7 / 16.7 ms | 16.7 / 16.7 ms |
| long tasks | 0 | 0 |
| layouts (time) | 20 (4 ms) | 21 (4 ms) |
| forced layouts (a `Layout` begun in script) | 0 | 0 |
| style recalcs (time) | 130 (42 ms) | 129 (35 ms) |
| script | 49 ms | 49 ms |
| scroll and wheel dispatches (time) | 60 (28 ms) | 60 (28 ms) |
| paints | 843 | 911 |

The listeners where a scroll is heard (`DOMDebugger.getEventListeners`):

- on the window: CodeMirror's `scroll` (one per code view, twenty, in
  capture), the outline's (`sidebar.ts`, passive); a `touchstart`
  (capture) with no script URL, not the editor's;
- on the pane's scroller: CodeMirror's `scroll`, twenty; with comments,
  the comment margin's two (`spy`, `schedule`, passive, both
  `rafThrottle`d: one read-then-write pass a frame);
- on the document: none. No `wheel` or `touchmove` listener on any of
  the three.

A `scroll` listener's passivity does not matter (a scroll cannot be
cancelled); a `wheel`'s does. CodeMirror's `scroll` handler
(`DOMObserver.onScroll`) runs `view.measure()` for every code view that
is on screen, on every scroll event: that is its viewport (which lines
it draws) kept in step, CodeMirror's own design, not changed here.

What paints: 22 `position: sticky` elements (each code view's gutter,
sticky against sideways scrolling, the rail, the block indicator's
icon), no `backdrop-filter`, no `mask-image` over the note, no
`will-change`; large shadows only on hidden dropdowns. eznote's own CSS
adds nothing over the note (its title row has no shadow or filter).

## 2. The same scroll in WebKitGTK (the release build, under Xvfb)

`scripts/measure-scroll.sh <eznote> [--software] [--no-compositing]`
runs the app with `EZNOTE_MEASURE=scroll`: a script injected before the
page's own (`src-tauri/src/measure/measure.js`) counts, from the first
wheel event (or press) until the page is still for 1.5 s, the frames
(rAF deltas), the main thread's lateness (a 0 ms timer asked each frame:
how long work held the thread), the time spent in `scroll` and `wheel`
listeners, and every such listener with its passivity; the app prints it
(`measure_report`). The wheel is xdotool's button 5 (real X11 wheel
events, not `scrollBy`): 59 notches 16 ms apart over the note; then a
split's edge dragged 210 px and back over the same time. WebKitGTK
2.52.6, Mesa's llvmpipe, Xvfb, no window manager.

| run (two each) | scroll events | px | main thread median / p90 / max | in handlers |
|---|---|---|---|---|
| wheel, compositing off (`WEBKIT_DISABLE_COMPOSITING_MODE=1`) | 117-125 | 3,987-4,430 | 4 / 6-8 / 10-16 ms | 20-36 ms |
| wheel, compositing on (llvmpipe) | 119-124 | | 4 / 7 / 10-16 ms | 21-35 ms |
| drag of a pane's edge | 0 | 0 | 0-1 / 1-3 / 2-10 ms | 0 |
| wheel, code windows hidden (`--css`) | 127-131 | | 3 / 3-4 / 5-8 ms | 2-3 ms |
| wheel, sticky gutters, rail and icon made static | 74-129 | | 4 / 7-15 ms | 25-56 ms |
| wheel, every box-shadow off | 122-126 | | 4 / 8 / 10 ms | 28-29 ms |
| wheel, `content-visibility: auto` on the note's blocks | 122-126 | | 4 / 9-10 ms | 104-152 ms |
| wheel, smooth scrolling off (`EZNOTE_WEBKIT_SMOOTH_SCROLLING=0`) | 15 | 1,107 | 1 / 4 / 10 ms | 4-10 ms |

Over one distance (`--compare 3000`: each run ends when the pane has
scrolled 3,000 px; three passes, compositing off twice and on once):

| run | px | frames | scroll events per 1,000 px | main thread median / p90 | main thread per 1,000 px | handlers per 1,000 px |
|---|---|---|---|---|---|---|
| wheel, smooth on | 3,016-3,028 | 99-104 | 31 | 4-5 / 7-8 ms | 133-163 ms | 8.2-9.5 ms |
| wheel, smooth off | 3,028 | 96-105 | 13 | 3-4 / 7-8 ms | 103-126 ms | 5.9-7.2 ms |
| scrollbar dragged | 3,031 | 183-190 | 23 | 1 / 6-8 ms | 60-62 ms | 7.5-11.8 ms |

Frame times are 8-9 ms median in every run (Xvfb has no vsync: they
measure nothing but the timer). Read across the rows:

- the code windows are the page's cost (a quarter of the median, half
  the 90th percentile, nine tenths of the handlers' time); sticky
  elements and shadows cost nothing measurable here, and
  `content-visibility` makes it worse (CodeMirror measures more as
  blocks come into view), so it is not used;
- smooth scrolling turns one notch into a run of scroll events, each
  running every handler. The 59-notch row with it off moved the note
  1,107 px, not about 4,000 (WebKit's step per notch is smaller without
  it), so that row is not comparable; over one distance (the table
  above) it costs per frame what smoothing off costs, and per 1,000 px
  about a fifth more.

**What cannot be concluded here**: no GPU (llvmpipe), Xvfb has no vsync
and no compositor, so absolute frame rates mean nothing; only the
per-frame main-thread work, the relative cost of two builds or variants
of our own code on the same instrument, and the presence of a listener
can be. Whether accelerated compositing scrolls the pane off the main
thread on the maintainer's desktop could not be seen.

## 3. What was ours, and is fixed

| fix | before | after |
|---|---|---|
| a code window's tab strip holds a non-passive `wheel` listener only while it overflows (codeblock `tab-strip.ts`) | 20 non-passive `wheel` listeners in the 20-fence note (one per code window's bar) | 0 |

`pane-bar.test.ts` ("The wheel over the note") fails if a non-passive
wheel listener is live inside a pane's scroller again (it failed first:
two, for a note with one code group), and checks an overflowing strip
still turns the wheel into its sideways scroll, and that the listener
comes off when the strip stops overflowing. The main thread's numbers
above did not move: no frame time is fixed by it here.

Not changed: CodeMirror's per-scroll `measure()` of each visible view
(its own; a code window that is wholly drawn would not need it, but
CodeMirror offers no way to say so), and nothing of ours reads layout in
a scroll handler outside a `requestAnimationFrame` pass (the outline and
the comment margin are `rafThrottle`d already).

## 4. What is the platform's

Read in the sources pinned here (wry 0.54.0, tauri 2.10.3,
tauri-runtime-wry 2.10.1) and WebKitGTK 2.52's GObject introspection
data (`WebKit2-4.1.gir`):

- wry sets WebGL, WebAudio, the page cache, the user agent and the
  developer extras on the web view's settings, and nothing about
  scrolling or hardware acceleration; Tauri sets no `WEBKIT_*`
  environment variable, in a release build or otherwise (none in the
  sources).
- WebKitGTK's defaults are therefore its own: `enable-smooth-scrolling`
  TRUE, `hardware-acceleration-policy` ALWAYS (2.52's default; "might not
  be possible if hardware acceleration is not supported by the hardware
  or the system").
- `WEBKIT_DISABLE_COMPOSITING_MODE=1` puts WebKit on its non-accelerated
  path (every frame repainted on the CPU); `WEBKIT_DISABLE_DMABUF_RENDERER=1`
  keeps it off the DMA-BUF renderer (what this VM needs to draw at all).
  Why the latter matters on NVIDIA's driver, and whether WebKitGTK
  scrolls an overflow box (eznote's panes are) on its scrolling thread
  with accelerated compositing, were not read here: not concluded.
- eznote can ask for other settings from Rust (`with_webview`, the
  `webkit2gtk` crate): `EZNOTE_WEBKIT_SMOOTH_SCROLLING=0|1` does, for
  smooth scrolling, because it is shown to change what the main thread
  does (above). The hardware acceleration policy is not exposed: it can
  only be shown to matter on a machine with a GPU.

## 5. What to try on the desktop

1. `src/apps/eznote/scripts/measure-scroll.sh $(which eznote) --compare`
   (an X11 session, or GNOME on Wayland with `GDK_BACKEND=x11` so the
   window is an X11 one xdotool can reach; needs `xdotool` and `jq`): the
   wheel with smooth scrolling on and off and the scrollbar dragged, over
   the same 3,000 px, per frame and per 1,000 px, on his GPU.
2. `EZNOTE_WEBKIT_SMOOTH_SCROLLING=0 eznote`: smooth scrolling off; if
   this feels better, it can become the default (or a setting; it stays
   on until he has tried it).
3. `WEBKIT_DISABLE_COMPOSITING_MODE=1 eznote`: the software path; if
   scrolling is as smooth or better, accelerated compositing is not
   helping on his driver.
4. `WEBKIT_DISABLE_DMABUF_RENDERER=1 eznote`: the older renderer; a
   difference points at the DMA-BUF path (and his GPU's driver).
5. The Web Inspector's timeline: a release build has no developer extras
   (wry turns them on only with `devtools`); `tauri dev` does
   (right-click → Inspect Element, Timelines, record a scroll).
