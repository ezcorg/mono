// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's title row, laid out in Chromium as the window lays it out (m8
 * D2): the top panes' heads are the title bar, the row's own parts (the
 * macOS lights' room, the theme toggle) over the heads' insets. C6's
 * rules hold (no overlap, "+" never over a tab, the shown tab wholly in
 * view, nothing in the reserved room) and C2's (the tabs' names on the
 * toggle's centre line), at 900, 700 and 480 (the window's minimum).
 */
import { afterEach, describe, expect, it } from "vitest";
import { render } from "solid-js/web";
import { memoryVfs } from "@joinezco/storage";
import { Vault } from "@joinezco/vault";
import { createWorkspace, type Workspace } from "@joinezco/markdown-editor";
import { cdp as session } from "vitest/browser";
import {
  ABOUT,
  TitleRow,
  WindowControls,
  resizeEdge,
  windowHandles,
  type DecorationMode,
  type Decorations,
} from "./lib/window-chrome";
import "./App.css";

/** The app's menu button at the row's end (the theme toggle's place until
 *  mission 10: what these tests call "the toggle" in their words is this
 *  button's box now, measured in every mode, theme, width and scale). */
const MENU_BUTTON = ".app-menu > .ezco-mde-app-menu-button";

const LONG = "the quarterly planning notes for the editor team, with every decision we took and why we took it.md";
/** Ubuntu's layout (GTK's own default too): three controls at the end. */
const UBUNTU: Decorations["layout"] = { start: [], end: ["minimize", "maximize", "close"] };
const EIGHT = ["alpha.md", "beta notes.md", "gamma.ts", "delta.md", "epsilon readme.md", "zeta.css", "eta.md", "theta.md"];

let cleanups: (() => void)[] = [];
const NO_ACTIONS = { minimize: () => {}, toggleMaximize: () => {}, close: () => {} };
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** eznote's window at `width`: the row's parts as App.tsx draws them
 *  (`mac`: the lights' room at the start; `decorations`: Linux's mode and
 *  GTK's layout, the controls drawn only where App.tsx draws them), a
 *  workspace with `tabs` open in one pane, or two side by side. */
async function windowWith(width: number, panes: string[][], mac: boolean, decorations?: Decorations, text?: string, settings = false, panels = false) {
  const files: Record<string, string> = {};
  for (const set of panes) for (const name of set) files[name] = `# ${name}\n${text ?? ""}`;
  const vault = await Vault.open(memoryVfs(files), { watch: false });
  const app = document.createElement("div");
  app.className = "app";
  Object.assign(app.style, { width: `${width}px`, height: "500px", position: "relative" });
  document.body.appendChild(app);
  // The row is drawn before the workspace is made, as in App.tsx: the
  // menu asks for it at each opening.
  let made: Workspace | null = null;
  const dispose = render(
    () => (
      <TitleRow
        root={() => app}
        mac={mac}
        decorations={decorations}
        layout={decorations?.layout ?? { start: [], end: [] }}
        maximized={false}
        actions={NO_ACTIONS}
        menu={{ workspace: () => made, about: ABOUT }}
      />
    ),
    app,
  );
  const host = document.createElement("div");
  host.className = "body workspace-host";
  app.appendChild(host);
  const workspace: Workspace = createWorkspace({
    element: host,
    chrome: "window",
    open: panes[0][0],
    // With `settings`, the editors keep theirs in the vault (the app's
    // menu's theme, the settings page); without, as the layout cases need
    // nothing of them.
    // With `panels`, the side panel App.tsx gives every editor (the
    // outline, the file tree), and so its button at the row's start.
    editor: () => ({
      fs: { fs: vault.fs, autoSave: false },
      search: vault.search,
      files: vault.files,
      ...(settings ? {} : { settings: false as const }),
      ...(panels ? { sidebar: {}, fileTree: {} } : {}),
    }),
  });
  made = workspace;
  cleanups.push(() => {
    workspace.destroy();
    dispose();
    app.remove();
    vault.close();
  });
  for (const name of panes[0].slice(1)) workspace.open(name, { newTab: true });
  for (const set of panes.slice(1)) {
    const pane = workspace.split("row", workspace.panes()[workspace.panes().length - 1]);
    pane.tabs.open(set[0]);
    for (const name of set.slice(1)) pane.tabs.open(name, { newTab: true });
  }
  await until(() => workspace.panes().every((pane) => !!bar(pane.element)?.querySelector(".cm-toolbar-input")), 10000);
  (document.activeElement as HTMLElement | null)?.blur?.();
  await still(app);
  return { app, workspace };
}

const bar = (pane: HTMLElement) => pane.querySelector<HTMLElement>(".ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])");
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function until(condition: () => boolean, timeout: number) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error("not in time");
    await frame();
  }
}

/** Laid out and still: the strips' scroll and the tabs' boxes the same
 *  over two looks a few frames and the strip's 80 ms second look apart. */
async function still(app: HTMLElement) {
  const look = () =>
    JSON.stringify(
      [...app.querySelectorAll<HTMLElement>(".ezco-mde-pane-bar:not([hidden]) .cm-toolbar-strip")].map((strip) => [
        strip.scrollLeft,
        [...strip.parentElement!.querySelectorAll(".cm-toolbar-tab, .cm-toolbar-input-container")].map((e) => e.getBoundingClientRect().left),
      ]),
    );
  let last = "";
  const start = Date.now();
  for (;;) {
    for (let i = 0; i < 4; i++) await frame();
    await new Promise((r) => setTimeout(r, 100));
    const now = look();
    if (now === last) return;
    last = now;
    if (Date.now() - start > 30000) throw new Error("the row never settled");
  }
}

type Box = { left: number; right: number; top: number; bottom: number };
const EPS = 0.5;
const boxOf = (e: Element): Box => {
  const r = e.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
};
const meets = (a: Box, b: Box) => a.left < b.right - EPS && b.left < a.right - EPS && a.top < b.bottom - EPS && b.top < a.bottom - EPS;
const clip = (a: Box, b: Box): Box | null => {
  const c = { left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) };
  return c.right - c.left > EPS && c.bottom - c.top > EPS ? c : null;
};
const inside = (a: Box, b: Box) => a.left >= b.left - EPS && a.right <= b.right + EPS;
const mid = (r: { top: number; height: number }) => r.top + r.height / 2;

/** What is wrong with the row of `app`. */
function problems(app: HTMLElement, where: string): string[] {
  const out: string[] = [];
  const say = (what: string) => out.push(`${where}: ${what}`);
  const toggle = app.querySelector<HTMLElement>(MENU_BUTTON)!;
  const start = app.querySelector<HTMLElement>(".window-chrome-start")!;
  const end = app.querySelector<HTMLElement>(".window-chrome-end")!;
  // The insets are the row's parts' widths, measured.
  const inset = (name: string) => parseFloat(getComputedStyle(app).getPropertyValue(name)) || 0;
  if (Math.abs(inset("--ezco-mde-head-inset-start") - Math.ceil(start.getBoundingClientRect().width)) > EPS) say("the start inset is not the start's width");
  if (Math.abs(inset("--ezco-mde-head-inset-end") - Math.ceil(end.getBoundingClientRect().width)) > EPS) say("the end inset is not the end's width");
  const line = mid(toggle.getBoundingClientRect());
  for (const control of app.querySelectorAll(".window-control")) {
    const c = mid(control.getBoundingClientRect());
    if (Math.abs(c - line) > EPS) say(`a window control off the toggle's line (${c.toFixed(2)})`);
    if (meets(boxOf(control), boxOf(toggle))) say("a window control over the toggle");
  }
  const reserved = [boxOf(start), boxOf(end)].filter((b) => b.right - b.left > EPS);
  for (const pane of app.querySelectorAll<HTMLElement>(".ezco-mde-pane")) {
    const b = bar(pane)!;
    const head = pane.querySelector<HTMLElement>(":scope > .ezco-mde-pane-head")!;
    const strip = b.querySelector<HTMLElement>(".cm-toolbar-strip")!;
    const add = b.querySelector<HTMLElement>(".cm-toolbar-tab-add")!;
    const field = b.querySelector<HTMLElement>(".cm-toolbar-input-container")!;
    const visible = boxOf(strip);
    const parts = [...strip.querySelectorAll<HTMLElement>(".cm-toolbar-tab:not(.cm-toolbar-tab-add)"), field].map((el) => ({ el, box: boxOf(el) }));
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (meets(parts[i].box, parts[j].box)) say(`tabs ${i} and ${j} overlap`);
    const a = boxOf(add);
    if (!inside(a, boxOf(head))) say('"+" outside the bar');
    for (const r of reserved) {
      if (meets(r, a)) say('"+" under the row\'s own parts');
      if (meets(r, visible)) say("the strip under the row's own parts");
    }
    for (const part of parts) {
      const seen = clip(part.box, visible);
      if (seen && meets(seen, a)) say('"+" over a tab');
      if (seen) for (const r of reserved) if (meets(r, seen)) say("a tab under the row's own parts");
    }
    if (!inside(boxOf(field), visible)) say("the shown tab not wholly in view");
    // C2: the names on the toggle's line.
    for (const label of b.querySelectorAll<HTMLElement>(".cm-toolbar-tab:not(.cm-toolbar-tab-add) > .cm-toolbar-tab-label")) {
      const range = document.createRange();
      range.selectNodeContents(label);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && Math.abs(mid(r) - line) > EPS) say(`a name off the toggle's line (${mid(r).toFixed(2)} vs ${line.toFixed(2)})`);
    }
    const input = field.querySelector<HTMLInputElement>(".cm-toolbar-input")!;
    const ir = input.getBoundingClientRect();
    const cs = getComputedStyle(input);
    const fieldLine = (ir.top + parseFloat(cs.paddingTop) + ir.bottom - parseFloat(cs.paddingBottom)) / 2;
    if (Math.abs(fieldLine - line) > EPS) say(`the field's text off the toggle's line (${fieldLine.toFixed(2)} vs ${line.toFixed(2)})`);
  }
  return out;
}

describe("eznote's title row", () => {
  for (const mac of [false, true]) {
    it(`is the top panes' heads, the menu's button at the end${mac ? ", the lights' room at the start (macOS)" : ""}: 900, 700 and 480`, async () => {
      const found: string[] = [];
      for (const set of [EIGHT, [LONG], ["a.md", "b.md"]]) {
        const { app } = await windowWith(900, [set], mac);
        for (const width of [900, 700, 480]) {
          app.style.width = `${width}px`;
          await still(app);
          found.push(...problems(app, `${width}px, ${set.length} tab(s)`));
        }
        cleanups.pop()!();
      }
      expect(found).toEqual([]);
    });
  }

  it("gives the start inset to the start pane and the end inset to the end pane, two panes side by side", async () => {
    const { app } = await windowWith(900, [EIGHT.slice(0, 3), EIGHT.slice(3)], true);
    expect(problems(app, "two panes")).toEqual([]);
    const panes = [...app.querySelectorAll<HTMLElement>(".ezco-mde-pane")];
    expect(panes).toHaveLength(2);
    const pad = (pane: HTMLElement) => getComputedStyle(pane.querySelector(":scope > .ezco-mde-pane-head")!);
    // Start pane: the lights' room at its start, its own 8px at its end;
    // the end pane: its own 8px at its start, the toggle's room at its end.
    expect(parseFloat(pad(panes[0]).paddingLeft)).toBe(8 + 72);
    expect(parseFloat(pad(panes[0]).paddingRight)).toBe(8);
    expect(parseFloat(pad(panes[1]).paddingLeft)).toBe(8);
    const end = Math.ceil(app.querySelector(".window-chrome-end")!.getBoundingClientRect().width);
    expect(parseFloat(pad(panes[1]).paddingRight)).toBe(8 + end);
  });

  it("moves the window from the row's empty parts only: never from a tab, the field, \"+\" or the menu's button; a double press maximizes", async () => {
    const { app, workspace } = await windowWith(900, [["a.md", "b.md"]], false);
    const calls: string[] = [];
    cleanups.push(windowHandles(app, { move: () => calls.push("move"), toggle: () => calls.push("toggle") }));
    const b = bar(workspace.panes()[0].element)!;
    const press = (el: Element, detail = 1) => {
      calls.length = 0;
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail }));
      return [...calls];
    };
    // Not handles: a tab (and its label), the field, "+", the toggle.
    expect(press(b.querySelector(".cm-toolbar-tab:not(.cm-toolbar-tab-add)")!)).toEqual([]);
    expect(press(b.querySelector(".cm-toolbar-tab-label")!)).toEqual([]);
    expect(press(b.querySelector(".cm-toolbar-input")!)).toEqual([]);
    expect(press(b.querySelector(".cm-toolbar-tab-add")!)).toEqual([]);
    expect(press(app.querySelector(MENU_BUTTON)!)).toEqual([]);
    // Handles: the head (its insets), the bar's and the strip's empty part.
    const head = workspace.panes()[0].element.querySelector(".ezco-mde-pane-head")!;
    expect(press(head)).toEqual(["move"]);
    expect(press(b.querySelector(".cm-toolbar-strip")!)).toEqual(["move"]);
    expect(press(b.querySelector(".cm-toolbar-panel")!)).toEqual(["move"]);
    expect(press(head, 2)).toEqual(["toggle"]);
    // What a press at the row's empty middle hits is a handle: the panel
    // after "+" (nothing over it takes the press).
    const add = b.querySelector(".cm-toolbar-tab-add")!.getBoundingClientRect();
    const hit = document.elementFromPoint(add.right + 40, add.top + add.height / 2)!;
    expect(press(hit)).toEqual(["move"]);
    // And over the toggle's room, beside the toggle: the head under it.
    const toggle = app.querySelector(MENU_BUTTON)!.getBoundingClientRect();
    const beside = document.elementFromPoint(toggle.left - 2, toggle.top + toggle.height / 2)!;
    expect(press(beside)).toEqual(["move"]);
  });

  // m8 D4: GTK's `gtk-decoration-layout`, as the Rust side reads it
  // (decorations.rs, `parse_layout`, whose table test holds the strings),
  // drawn by the page: those controls, on that side, in that order.
  const LAYOUTS: [string, Decorations["layout"]][] = [
    ["appmenu:close (GNOME)", { start: [], end: ["close"] }],
    ["menu:minimize,maximize,close (Ubuntu)", { start: [], end: ["minimize", "maximize", "close"] }],
    ["close,minimize,maximize: (at the start)", { start: ["close", "minimize", "maximize"], end: [] }],
    [": (none)", { start: [], end: [] }],
  ];
  for (const [name, layout] of LAYOUTS) {
    it(`draws the window controls of ${name}, nothing overlapping, on one line, at 900, 700 and 480`, async () => {
      const found: string[] = [];
      const { app } = await windowWith(900, [EIGHT], false, { mode: "client", layout });
      const drawn = (side: string) =>
        [...app.querySelectorAll(`.window-chrome-${side} .window-control`)].map((b) => b.className.replace(/.*window-control-/, ""));
      expect(drawn("start")).toEqual(layout.start);
      expect(drawn("end")).toEqual(layout.end);
      // At the end the controls come after the toggle.
      const toggle = app.querySelector(MENU_BUTTON)!.getBoundingClientRect();
      for (const control of app.querySelectorAll(".window-chrome-end .window-control")) expect(control.getBoundingClientRect().left).toBeGreaterThan(toggle.right);
      // A clear 12px between the menu's button and the first of them
      // (m10 M2: beside them at their weight it read as a fourth control).
      const first = app.querySelector(".window-chrome-end .window-control");
      if (first) expect(first.getBoundingClientRect().left - toggle.right).toBeCloseTo(12, 0);
      // 28px wide, as tall as the toggle: sized from the row (m100 H2).
      for (const control of app.querySelectorAll(".window-control")) {
        const r = control.getBoundingClientRect();
        expect([r.width, r.height]).toEqual([28, toggle.height]);
      }
      for (const width of [900, 700, 480]) {
        app.style.width = `${width}px`;
        await still(app);
        found.push(...problems(app, `${name}, ${width}px`));
      }
      expect(found).toEqual([]);
    });
  }

  it("shows restore in maximize's place while the window is maximized", async () => {
    const app = document.createElement("div");
    document.body.appendChild(app);
    const dispose = render(() => <WindowControls controls={["minimize", "maximize", "close"]} maximized={true} actions={NO_ACTIONS} />, app);
    cleanups.push(() => {
      dispose();
      app.remove();
    });
    expect([...app.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Minimize", "Restore", "Close"]);
  });

  // Host review H3: a double press as Tauri's own `drag.js` (tauri 2.10.3,
  // src/window/scripts/drag.js) takes it: on Windows and Linux the second
  // press maximizes; on macOS the second press only remembers where, and
  // the release maximizes if the pointer has not moved (tauri#8306), so a
  // double click then a drag does not zoom. A third press does nothing.
  for (const os of ["linux", "macos"] as const) {
    it(`takes a double press as Tauri's drag region does on ${os}`, async () => {
      const { app, workspace } = await windowWith(900, [["a.md"]], false);
      const calls: string[] = [];
      cleanups.push(windowHandles(app, { move: () => calls.push("move"), toggle: () => calls.push("toggle") }, os));
      const strip = bar(workspace.panes()[0].element)!.querySelector(".cm-toolbar-strip")!;
      const fire = (type: string, detail: number, x = 300) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail, clientX: x, clientY: 10 });
        strip.dispatchEvent(event);
        return event.defaultPrevented;
      };
      fire("mousedown", 1);
      fire("mouseup", 1);
      expect(calls).toEqual(["move"]);
      calls.length = 0;
      const prevented = fire("mousedown", 2);
      if (os === "linux") {
        expect(calls).toEqual(["toggle"]);
        expect(prevented).toBe(true);
      } else {
        expect(calls).toEqual([]);
        expect(prevented).toBe(false);
        fire("mouseup", 2);
        expect(calls).toEqual(["toggle"]);
        // Moved between the second press and its release: no zoom.
        calls.length = 0;
        fire("mousedown", 2, 300);
        fire("mouseup", 2, 340);
        expect(calls).toEqual([]);
      }
      calls.length = 0;
      fire("mousedown", 3);
      fire("mouseup", 3);
      expect(calls).toEqual([]);
    });
  }
  // m9 E1: a tiling compositor (`bare`) and the compositor's own frame
  // (`system`) get no controls of the page's, whatever layout GTK gave
  // (Ubuntu's three, here); the row's rules hold without them.
  for (const mode of ["bare", "system"] as const) {
    it(`draws no window control in \`${mode}\`, and the row's rules hold at 900, 700 and 480`, async () => {
      const found: string[] = [];
      for (const set of [EIGHT, [LONG], ["a.md", "b.md"]]) {
        const { app } = await windowWith(900, [set], false, { mode, layout: UBUNTU });
        for (const width of [900, 700, 480]) {
          app.style.width = `${width}px`;
          await still(app);
          const where = `${mode}, ${width}px, ${set.length} tab(s)`;
          if (app.querySelector(".window-controls, .window-control")) found.push(`${where}: a window control's element`);
          const labels = [...app.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
          for (const label of ["Minimize", "Maximize", "Restore", "Close"]) if (labels.includes(label)) found.push(`${where}: a button named ${label}`);
          found.push(...problems(app, where));
        }
        cleanups.pop()!();
      }
      expect(found).toEqual([]);
    });
  }

  it("takes a double press as one move and no maximize where there is no toggle (`bare`)", async () => {
    const { app, workspace } = await windowWith(900, [["a.md"]], false, { mode: "bare", layout: UBUNTU });
    const calls: string[] = [];
    cleanups.push(windowHandles(app, { move: () => calls.push("move") }, "linux"));
    const strip = bar(workspace.panes()[0].element)!.querySelector(".cm-toolbar-strip")!;
    const fire = (detail: number) => {
      const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail, clientX: 300, clientY: 10 });
      strip.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(fire(1)).toBe(true);
    // The second press: nothing asked of the window, and still no text
    // selection (prevented).
    expect(fire(2)).toBe(true);
    expect(fire(3)).toBe(false);
    expect(calls).toEqual(["move"]);
  });

  // m11 A6: everything interactive in the row is vertically centred in
  // it. The maintainer: "more padding above the interactive elements than
  // below (they should appear vertically centered)". Mission 9 (E2) had
  // the menu's button and the window controls on the tabs' names' line,
  // below the row's middle: 10px over them and 4px under, and the tabs
  // themselves on the row's floor. Now each part's box has its middle
  // within half a pixel of the row's, the row being the end pane's head
  // inside its bottom border (the line E2's toggle touched): the menu's
  // button, each window control, the side panel's button, every tab and
  // "+". And E2's own ask still holds: GAP or more under and over each.
  // Measured in every mode, both themes, at 900, 700 and 480, and under
  // each condition below (the maintainer's desktop: Wayland at a HiDPI or
  // fractional scale, its own UI font).
  const GAP = 4;
  /** The DevTools protocol of the page under test. Its `send` is typed by
   *  the Playwright provider's own declarations, which eznote's tsconfig
   *  does not load (the provider is the editor's dependency, not eznote's). */
  const cdp = () => session() as unknown as { send: (method: string, params?: object) => Promise<unknown> };
  const CONDITIONS: { name: string; apply: () => Promise<() => Promise<void>> }[] = [
    { name: "as shipped", apply: async () => async () => {} },
    {
      name: "root font 150%",
      apply: async () => {
        document.documentElement.style.fontSize = "150%";
        return async () => void document.documentElement.style.removeProperty("font-size");
      },
    },
    {
      name: "a taller UI font",
      apply: async () => {
        // Every face in the row a tall serif with a loose line, buttons
        // included (Chromium's buttons do not inherit the page's font).
        const style = document.createElement("style");
        style.textContent = '.app, .app *, .app button { font-family: "DejaVu Serif", "Noto Serif", serif !important; font-size: 15px !important; line-height: 2 !important; }';
        document.head.appendChild(style);
        return async () => style.remove();
      },
    },
    ...[1.25, 1.5, 2].map((scale) => ({
      name: `scale ${scale * 100}%`,
      apply: async () => {
        await cdp().send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: scale, mobile: false });
        await frame();
        // The page itself at that scale (the override reaches the test's frame).
        expect(devicePixelRatio).toBe(scale);
        return async () => void (await cdp().send("Emulation.clearDeviceMetricsOverride"));
      },
    })),
  ];

  /** What in the row is off its centre line, or too near its edges. */
  function centreProblems(app: HTMLElement, where: string): string[] {
    const pane = [...app.querySelectorAll<HTMLElement>('.ezco-mde-pane[data-edges~="top"][data-edges~="end"]')][0];
    const head = pane.querySelector<HTMLElement>(":scope > .ezco-mde-pane-head")!;
    const h = head.getBoundingClientRect();
    const rowTop = h.top + head.clientTop;
    const rowBottom = rowTop + head.clientHeight;
    const centre = (rowTop + rowBottom) / 2;
    const out: string[] = [];
    // The row's own parts (the menu's button, the window controls where
    // the mode draws them) and the library's (the side panel's button,
    // the tabs, "+").
    const parts: [string, Element][] = [["the menu's button", app.querySelector(MENU_BUTTON)!]];
    for (const control of app.querySelectorAll(".window-control")) parts.push([`the control ${control.getAttribute("aria-label")}`, control]);
    const b = bar(pane)!;
    const toggle = b.querySelector(".ezco-mde-side-toggle");
    if (toggle && toggle.getClientRects().length) parts.push(["the side panel's button", toggle]);
    [...b.querySelectorAll(".cm-toolbar-tab:not(.cm-toolbar-tab-add), .cm-toolbar-input-container")].forEach((tab, i) => parts.push([`tab ${i + 1}`, tab]));
    parts.push(['"+"', b.querySelector(".cm-toolbar-tab-add")!]);
    // Its mark's own box (a drawing, so its box is its ink): the button's
    // box was on the line while the face's "+" in it stood 1 to 2px high.
    const mark = b.querySelector(".cm-toolbar-tab-add > svg");
    if (!mark) out.push(`${where}: "+" has no drawn mark to measure`);
    else parts.push(['the mark of "+"', mark]);
    for (const [what, part] of parts) {
      const t = part.getBoundingClientRect();
      if (!t.height) continue;
      const above = t.top - rowTop;
      const below = rowBottom - t.bottom;
      const off = (t.top + t.bottom) / 2 - centre;
      if (Math.abs(off) > EPS) out.push(`${where}: ${what} is ${off.toFixed(2)}px off the row's centre line (${above.toFixed(2)} over it, ${below.toFixed(2)} under)`);
      if (below < GAP - EPS) out.push(`${where}: ${below.toFixed(2)}px under ${what} (row ${rowTop.toFixed(2)}..${rowBottom.toFixed(2)}, ${t.top.toFixed(2)}..${t.bottom.toFixed(2)})`);
      if (above < GAP - EPS) out.push(`${where}: ${above.toFixed(2)}px over ${what}`);
    }
    return out;
  }

  for (const mode of ["client", "plain", "bare", "system"] as DecorationMode[]) {
    it(`centres the menu's button, the window controls, the side panel's button, the tabs and "+" in the row in \`${mode}\`, ${GAP}px or more over and under each, both themes, at 900, 700 and 480, whatever the font and the scale`, async () => {
      const found: string[] = [];
      const { app } = await windowWith(900, [EIGHT.slice(0, 3)], false, { mode, layout: UBUNTU }, undefined, false, true);
      try {
        for (const condition of CONDITIONS) {
          const undo = await condition.apply();
          try {
            for (const theme of ["light", "dark"]) {
              document.documentElement.setAttribute("data-theme", theme);
              for (const width of [900, 700, 480]) {
                app.style.width = `${width}px`;
                await still(app);
                const where = `${mode}, ${condition.name}, ${theme}, ${width}px`;
                found.push(...centreProblems(app, where));
                // The row's rules (D2) under the same condition: nothing
                // overlaps, the names on the toggle's line.
                found.push(...problems(app, where));
              }
            }
          } finally {
            await undo();
            document.documentElement.removeAttribute("data-theme");
          }
        }
      } finally {
        await cdp().send("Emulation.clearDeviceMetricsOverride");
      }
      expect(found).toEqual([]);
    });
  }

  // m11 A1: the side panel's button has one position in the row. The
  // maintainer saw it step sideways as the panel was shown with the tabs
  // listed in it. Its box is measured to the hundredth of a pixel in every
  // state of the panel and the tabs, in each decoration mode and on macOS.
  // A mode may put it elsewhere than another does (the lights' room, or
  // window controls GTK's layout puts at the row's start, come before it):
  // the position is one per mode.
  const AT_START: Decorations["layout"] = { start: ["close", "minimize", "maximize"], end: [] };
  const ROWS: [string, boolean, Decorations | undefined][] = [
    ["`client`", false, { mode: "client", layout: UBUNTU }],
    ["`client` with its controls at the row's start", false, { mode: "client", layout: AT_START }],
    ["`plain`", false, { mode: "plain", layout: UBUNTU }],
    ["`bare`", false, { mode: "bare", layout: UBUNTU }],
    ["`system`", false, { mode: "system", layout: UBUNTU }],
    ["macOS", true, undefined],
  ];
  for (const [name, mac, decorations] of ROWS) {
    it(`keeps the side panel's button in one place in ${name}: the panel shown or hidden, the tabs in the bar or in the panel, the drawer closed or open`, async () => {
      const { app, workspace } = await windowWith(1100, [["a.md", "b.md"]], mac, decorations, "\n## One\n\ntext\n\n## Two\n\nmore\n", true, true);
      const pane = workspace.panes()[0].element;
      const toggle = () => bar(pane)!.querySelector<HTMLElement>(".ezco-mde-side-toggle")!;
      await until(() => !!bar(pane)?.querySelector(".ezco-mde-side-toggle") && !!pane.querySelector(".ezco-mde-pane-body:not([hidden]) .ezco-mde-rail .ezco-mde-sidebar a"), 10000);
      const at = async () => {
        await still(app);
        const r = toggle().getBoundingClientRect();
        return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100);
      };
      const listed = () => pane.classList.contains("is-side-tabs");
      const railShown = () => {
        const rail = pane.querySelector<HTMLElement>(".ezco-mde-pane-body:not([hidden]) .ezco-mde-rail");
        return !!rail && getComputedStyle(rail).display !== "none";
      };
      const stood = await at();
      expect(stood.slice(2)).toEqual([28, 22]);
      const states: Record<string, number[]> = {};
      await workspace.settings.set("layout.tabs", "side");
      await until(listed, 5000);
      states["tabs in the panel, panel shown"] = await at();
      await workspace.settings.set("layout.sidePanel", false);
      await until(() => !listed() && !railShown(), 5000);
      states["tabs in the panel, panel hidden"] = await at();
      await workspace.settings.set("layout.tabs", "top");
      states["tabs in the bar, panel hidden"] = await at();
      await workspace.settings.set("layout.sidePanel", true);
      await until(railShown, 5000);
      states["tabs in the bar, panel shown"] = await at();
      // Under 720px the panel is a drawer over the note.
      app.style.width = "700px";
      await until(() => !railShown(), 5000);
      states["700px, the drawer closed"] = await at();
      toggle().click();
      await until(railShown, 5000);
      states["700px, the drawer open"] = await at();
      for (const [state, box] of Object.entries(states)) expect([state, box]).toEqual([state, stood]);
    });
  }

  // m9 U6: in `plain` Tauri resizes the window by a press within 5px
  // times the scale of an edge, where the end pane's scrollbar was: its
  // outer pixels resized the window. The panes on the end and bottom edges
  // keep their scrollers out of that strip (`--eznote-resize-edge`), at
  // scale 1 and 2; elsewhere, and in the other modes, nothing moves.
  it("keeps the edge panes' scrollers out of `plain`'s resize edge, at scale 1 and 2, and nothing else moves", async () => {
    const note = Array.from({ length: 80 }, (_, i) => `A line of the note, the ${i + 1}th.`).join("\n\n");
    const found: string[] = [];
    for (const mode of ["plain", "client"] as const) {
      document.documentElement.classList.add(`is-linux-${mode}`);
      const { app } = await windowWith(900, [["a.md", "b.md"], ["c.md"]], false, { mode, layout: UBUNTU }, note);
      let stop = () => {};
      try {
        for (const scale of [1, 2]) {
          await cdp().send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: scale, mobile: false });
          await frame();
          // Measured as the page starts at that scale: Chromium's emulation
          // tells the test's frame of the change by neither the media
          // query nor a resize, so the live update is not tested here.
          stop();
          if (mode === "plain") stop = resizeEdge(app);
          await still(app);
          const edge = mode === "plain" ? 5 * scale : 0;
          const where = `${mode}, scale ${scale}`;
          if (mode === "plain" && app.style.getPropertyValue("--eznote-resize-edge") !== `${edge}px`) found.push(`${where}: the edge is ${app.style.getPropertyValue("--eznote-resize-edge")}`);
          const win = app.getBoundingClientRect();
          for (const pane of app.querySelectorAll<HTMLElement>(".ezco-mde-pane")) {
            const edges = (pane.dataset.edges ?? "").split(/\s+/);
            const body = pane.querySelector<HTMLElement>(":scope > .ezco-mde-pane-body")!;
            const b = body.getBoundingClientRect();
            const p = pane.getBoundingClientRect();
            // The note scrolls (headless Chromium's scrollbars overlay and
            // take no width; the body's box is where any is drawn).
            if (body.scrollHeight <= body.clientHeight) found.push(`${where}: ${pane.dataset.edges}: nothing to scroll`);
            // A scrollbar is drawn inside the body's box: the box wholly
            // out of the strip.
            const right = edges.includes("end") ? win.right - edge : p.right;
            if (Math.abs(b.right - right) > EPS) found.push(`${where}: ${pane.dataset.edges}: the scroller ends at ${b.right.toFixed(2)}, not ${right.toFixed(2)}`);
            const bottom = edges.includes("bottom") ? win.bottom - edge : p.bottom;
            if (Math.abs(b.bottom - bottom) > EPS) found.push(`${where}: ${pane.dataset.edges}: the scroller's bottom at ${b.bottom.toFixed(2)}, not ${bottom.toFixed(2)}`);
            // What a press at the window's very edge, by the scrollbar,
            // lands on: never the scroller in the strip.
            if (edges.includes("end") && edge > 0) {
              const hit = document.elementFromPoint(win.right - edge / 2, b.top + b.height / 2);
              if (hit && body.contains(hit)) found.push(`${where}: the scroller takes a press in the resize edge`);
            }
          }
          found.push(...problems(app, where));
        }
      } finally {
        stop();
        await cdp().send("Emulation.clearDeviceMetricsOverride");
        document.documentElement.classList.remove(`is-linux-${mode}`);
        cleanups.pop()!();
      }
    }
    expect(found).toEqual([]);
  });

  // m100 H5: the toggle's buttons and the window controls are drawn
  // smaller than a 24px target (the row's gap bounds their boxes), so each
  // takes a press over 24px of height: a press 11.5px above or below its
  // centre lands on it.
  it("takes a press over 24px of height on the menu's button and each window control", async () => {
    const { app } = await windowWith(900, [["a.md", "b.md"]], false, { mode: "plain", layout: UBUNTU });
    const found: string[] = [];
    for (const button of app.querySelectorAll<HTMLElement>(`${MENU_BUTTON}, .window-control`)) {
      const r = button.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      for (const dy of [-11.5, 0, 11.5]) {
        const hit = document.elementFromPoint(x, y + dy)?.closest("button");
        if (hit !== button) found.push(`${button.getAttribute("aria-label")}: a press ${dy}px from its centre lands on ${hit?.getAttribute("aria-label") ?? hit?.className ?? "nothing"}`);
      }
    }
    expect(found).toEqual([]);
  });

  // Mission 10, item 1: the button opens the app's menu (the markdown
  // editor's own), in the row as the app draws it: the theme in it, the
  // build as its last line, and Settings… as a tab of the row.
  it("opens the app's menu from the row's button: the theme, the build, and the settings page as a tab", async () => {
    const { app, workspace } = await windowWith(900, [["a.md"]], false, { mode: "client", layout: UBUNTU }, undefined, true);
    const menu = () => document.querySelector<HTMLElement>(".ezco-mde-app-menu");
    const labels = () => [...menu()!.querySelectorAll<HTMLElement>(":scope > .ezco-mde-context-menu-item")].map((row) => [...row.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("").trim());
    const button = app.querySelector<HTMLButtonElement>(MENU_BUTTON)!;
    button.click();
    await until(() => !!menu(), 5000);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(labels()).toEqual(["Theme", "Command palette…", "Keyboard shortcuts", "Settings…"]);
    // Its last line names the app and its build, as App.tsx gives it
    // (the package's own name and version: no package's scope, no path).
    expect(ABOUT).toMatch(/^eznote \d+\.\d+\.\d+$/);
    expect(menu()!.querySelector(".ezco-mde-context-menu-note")!.textContent).toBe(ABOUT);
    // Under the button, inside the window.
    const [m, b, w] = [menu()!.getBoundingClientRect(), button.getBoundingClientRect(), app.getBoundingClientRect()];
    // It hangs from the row, 6px clear of the row's rule (from the button
    // its top border ran a pixel or two under that rule: two hairlines).
    const row = app.querySelector(".ezco-mde-pane-head")!.getBoundingClientRect();
    expect(row.bottom).toBeGreaterThan(b.bottom);
    expect(m.top - row.bottom).toBeCloseTo(6, 0);
    expect(m.right).toBeLessThanOrEqual(w.right);
    // The theme: written to the settings (the app applies it), the menu staying.
    menu()!.querySelector<HTMLElement>('.ezco-mde-segment[aria-label="Dark"]')!.click();
    await until(() => workspace.settings.get("appearance.theme") === "dark", 5000);
    expect(menu()).not.toBeNull();
    // Settings…: a tab of the row, the page in the note's place.
    const rows = [...menu()!.querySelectorAll<HTMLElement>(":scope > .ezco-mde-context-menu-item")];
    rows[rows.length - 1].click();
    await until(() => !menu() && !!app.querySelector(".ezco-mde-pane-body:not([hidden]) .ezco-mde-settings-page"), 5000);
    expect(workspace.state().groups[0].tabs.map((tab) => tab.title)).toEqual(["a.md", "Settings"]);
    await still(app);
    // The row still holds: nothing over anything, the names on the button's line.
    expect(problems(app, "client, with the settings tab")).toEqual([]);
    await workspace.settings.unset("appearance.theme");
  });

  // m104 H7: maximized, Tauri's resize zone is off, so the panes'
  // scrollers stand at the window's edge again (the app marks the window
  // `is-filled` then): no margin left at the screen's edge.
  it("leaves the edge panes' scrollers at the edge when the window is maximized", async () => {
    const note = Array.from({ length: 80 }, (_, i) => `A line of the note, the ${i + 1}th.`).join("\n\n");
    document.documentElement.classList.add("is-linux-plain");
    const { app } = await windowWith(900, [["a.md"]], false, { mode: "plain", layout: UBUNTU }, note);
    const stop = resizeEdge(app);
    try {
      const body = () => app.querySelector<HTMLElement>('.ezco-mde-pane[data-edges~="end"] > .ezco-mde-pane-body')!.getBoundingClientRect();
      const win = app.getBoundingClientRect();
      expect(win.right - body().right).toBeCloseTo(5, 1);
      app.classList.add("is-filled");
      await still(app);
      expect(body().right).toBeCloseTo(win.right, 1);
      expect(body().bottom).toBeCloseTo(win.bottom, 1);
      app.classList.remove("is-filled");
      await still(app);
      expect(win.right - body().right).toBeCloseTo(5, 1);
    } finally {
      stop();
      document.documentElement.classList.remove("is-linux-plain");
    }
  });
});
