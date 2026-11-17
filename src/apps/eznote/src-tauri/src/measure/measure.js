// SPDX-License-Identifier: AGPL-3.0-only
// eznote's scroll measure (m8 D3, docs/scrolling.md), injected before the
// page's own scripts when EZNOTE_MEASURE=scroll: what the page does per
// frame while it is scrolled by the wheel (or a pane's edge dragged), in
// the web view the app really runs in. Nothing here changes what the page
// does; it only counts.
//
// - every `scroll`, `wheel`, `touchmove` listener the page adds, and
//   whether it is passive; the time spent in scroll and wheel listeners;
// - the frames (rAF deltas) from the first wheel event (or press) until
//   the page has been still for 1.5 s, and the main thread's own time per
//   frame (a 0 ms timer's lateness: work that held the thread);
// - then the report, sent to the app, which prints it on stderr.
(() => {
  // A variant's style (`EZNOTE_MEASURE_CSS`): the same scroll with one
  // thing of the page's taken away, to see what it costs.
  if (window.__EZNOTE_MEASURE_CSS__) {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = window.__EZNOTE_MEASURE_CSS__;
      document.head.appendChild(style);
    });
  }
  // Every one added, and whether it is still there (removed ones are not
  // in the report).
  const listeners = [];
  let inHandlers = 0;
  let wheelEvents = 0;
  let scrollEvents = 0;
  const original = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (["scroll", "wheel", "touchmove", "mousewheel"].includes(type) && listener) {
      const passive = typeof options === "object" && options !== null ? !!options.passive : false;
      const capture = typeof options === "boolean" ? options : !!(options && options.capture);
      const where = this === window ? "window" : this === document ? "document" : (this.className && String(this.className).split(" ")[0]) || this.nodeName || "?";
      const entry = { what: `${type} ${passive ? "passive" : "NOT passive"}${capture ? " capture" : ""} on ${where}`, live: true };
      listeners.push(entry);
      entries.set(listener, entry);
      const fn = typeof listener === "function" ? listener : (e) => listener.handleEvent(e);
      const timed = function (e) {
        const t = performance.now();
        try {
          return fn.call(this, e);
        } finally {
          inHandlers += performance.now() - t;
        }
      };
      timedOf.set(listener, timed);
      return original.call(this, type, timed, options);
    }
    return original.call(this, type, listener, options);
  };
  const timedOf = new WeakMap();
  const entries = new WeakMap();
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    const entry = entries.get(listener);
    if (entry) entry.live = false;
    return remove.call(this, type, timedOf.get(listener) ?? listener, options);
  };

  // A distance to measure over (`EZNOTE_MEASURE_PX`): the report is made
  // as soon as the pane has scrolled that far, so two ways of scrolling are
  // compared over the same distance.
  const target = window.__EZNOTE_MEASURE_PX__ || 0;
  let recording = false;
  let frames = [];
  let lateness = [];
  let lastInput = 0;
  let what = "";
  let scroller = null;
  let from = 0;
  const start = (kind) => {
    lastInput = performance.now();
    if (recording || done) return;
    recording = true;
    what = kind;
    scroller = document.querySelector(".ezco-mde-pane-body:not([hidden])");
    from = scroller ? scroller.scrollTop : 0;
    frames = [];
    lateness = [];
    inHandlers = 0;
    wheelEvents = 0;
    scrollEvents = 0;
    let last = performance.now();
    const tick = (t) => {
      frames.push(t - last);
      last = t;
      // The main thread's lateness: a timer asked for now, run when the
      // thread is free.
      const asked = performance.now();
      setTimeout(() => lateness.push(performance.now() - asked), 0);
      const far = target && scroller && Math.abs(scroller.scrollTop - from) >= target;
      if (far) finish(true);
      else if (performance.now() - lastInput < 1500) requestAnimationFrame(tick);
      else finish(false);
    };
    requestAnimationFrame(tick);
  };
  const stat = (list) => {
    const s = [...list].sort((a, b) => a - b);
    const at = (q) => (s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : 0);
    return { n: s.length, median: +at(0.5).toFixed(1), p90: +at(0.9).toFixed(1), max: +at(1).toFixed(1) };
  };
  let done = false;
  const finish = (reached) => {
    recording = false;
    if (target) done = true;
    // The idle tail (1.5 s with no input) is not the scroll's; a run ended
    // at the distance has none.
    const busy = reached ? frames.slice(1) : frames.slice(1, Math.max(2, frames.length - Math.round(1500 / 16)));
    const report = {
      what,
      css: window.__EZNOTE_MEASURE_CSS__ || "",
      wheelEvents,
      scrollEvents,
      scrolledPx: scroller ? Math.round(scroller.scrollTop - from) : 0,
      frames: stat(busy),
      mainThreadLateness: stat(lateness.slice(0, busy.length)),
      scrollAndWheelHandlersMs: +inHandlers.toFixed(1),
      listeners: listeners.filter((l) => l.live).map((l) => l.what),
    };
    const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
    if (invoke) invoke("measure_report", { report: JSON.stringify(report) });
  };
  original.call(window, "wheel", () => { wheelEvents++; start("wheel"); }, { passive: true, capture: true });
  // A scroll begun by neither (the scrollbar dragged, where the page may
  // hear no press) starts a run too.
  // Only right after the pointer moved: the page's own scrolls while it
  // loads (a note brought into view) start nothing.
  let moved = -1e9;
  original.call(window, "scroll", () => {
    scrollEvents++;
    if (recording) lastInput = performance.now();
    else if (performance.now() - moved < 2000) start("scrollbar");
  }, { passive: true, capture: true });
  original.call(window, "mousemove", () => { moved = performance.now(); }, { passive: true, capture: true });
  original.call(window, "pointerdown", () => start("drag"), { passive: true, capture: true });
  original.call(window, "pointermove", (e) => { if (e.buttons) lastInput = performance.now(); }, { passive: true, capture: true });
})();
