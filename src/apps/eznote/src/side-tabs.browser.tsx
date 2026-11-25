// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's window with its tabs in the side panel (`layout.tabs: side`,
 * mission 10 item 4), laid out in Chromium as the window lays it out: the
 * top pane's head is the title bar, the row's own parts over its insets.
 * The list is the library's (its own suite measures it); what is the
 * host's is measured here: the side panel's button clear of the room the
 * row keeps at its start, the search pill (mission 11, A2) on the row's
 * middle and clear of the room at its end, the list under the bar at the
 * window's edge, and the bar on both sides of the pill still a place to
 * move the window by.
 */
import { afterEach, describe, expect, it } from "vitest";
import { render } from "solid-js/web";
import { page } from "vitest/browser";
import { memoryVfs } from "@joinezco/storage";
import { Vault } from "@joinezco/vault";
import { createWorkspace, type Workspace } from "@joinezco/markdown-editor";
import { WindowChrome, isWindowHandle } from "./lib/window-chrome";
import "./App.css";

const NOTE = (name: string) => `# ${name}\n\n## Morning\n\nNotes of ${name}.\n\n## Evening\n\nMore.\n`;
const TABS = ["monday.md", "tuesday.md", "projects/plan.md"];

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function until(condition: () => boolean, timeout: number) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error("not in time");
    await frame();
  }
}
const drawn = (element: Element | null | undefined) => !!element && element.getClientRects().length > 0;

/**
 * The window at `width`: the row's start as macOS has it (the lights'
 * room) or empty (Linux with the system's frame), and at its end a
 * stand-in as wide as the row's control there. Only the widths matter to
 * the heads (`WindowChrome` measures them into the insets), so the test
 * holds whatever that control is.
 */
async function windowWith(width: number, mac: boolean) {
  const vault = await Vault.open(memoryVfs(Object.fromEntries(TABS.map((name) => [name, NOTE(name)]))), { watch: false });
  const app = document.createElement("div");
  app.className = "app";
  Object.assign(app.style, { width: `${width}px`, height: "460px", position: "relative" });
  document.body.appendChild(app);
  const dispose = render(
    () => (
      <WindowChrome
        root={() => app}
        start={mac ? <span class="window-chrome-lights" aria-hidden="true" /> : undefined}
        end={<span style={{ display: "inline-block", width: "76px", height: "20px" }} />}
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
    open: TABS[0],
    // As App.tsx gives it from its own copy of the choice.
    tabsPlacement: "side",
    editor: () => ({ fs: { fs: vault.fs, autoSave: false }, search: vault.search, files: vault.files, settings: false, sidebar: {}, fileTree: {} }),
  });
  cleanups.push(() => {
    workspace.destroy();
    dispose();
    app.remove();
    vault.close();
  });
  for (const name of TABS.slice(1)) workspace.open(name, { newTab: true });
  const pane = workspace.panes()[0];
  await until(() => pane.element.querySelectorAll(".ezco-mde-side-tabs-row").length === TABS.length && drawn(pane.element.querySelector(".ezco-mde-side-tabs")), 10000);
  await until(() => !!bar(pane.element)?.querySelector<HTMLInputElement>(".cm-toolbar-input")?.value, 10000);
  (document.activeElement as HTMLElement | null)?.blur?.();
  for (let i = 0; i < 6; i++) await frame();
  return { app, workspace, pane: pane.element };
}

const bar = (pane: HTMLElement) => pane.querySelector<HTMLElement>(".ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])");
const inset = (app: HTMLElement, name: string) => parseFloat(app.style.getPropertyValue(name)) || 0;

describe("eznote's window with the tabs in the side panel", () => {
  for (const mac of [true, false]) {
    it(`${mac ? "macOS (the lights' room)" : "Linux (nothing at the row's start)"}: the button, the search pill and the list keep clear of the row's parts`, async () => {
      const { app, pane } = await windowWith(1100, mac);
      const head = pane.querySelector<HTMLElement>(".ezco-mde-pane-head")!;
      const edge = app.getBoundingClientRect();
      const start = inset(app, "--ezco-mde-head-inset-start");
      const end = inset(app, "--ezco-mde-head-inset-end");
      expect(start).toBe(mac ? 72 : 0);
      expect(end).toBeGreaterThan(76);

      // No strip in the bar and no name: the button, then the search
      // pill in the row's middle (mission 11, A2).
      expect([...bar(pane)!.querySelectorAll(".cm-toolbar-tab, .cm-toolbar-tab-close")].filter(drawn).length).toBe(0);
      const toggle = bar(pane)!.querySelector<HTMLElement>(".ezco-mde-side-toggle")!.getBoundingClientRect();
      const search = bar(pane)!.querySelector<HTMLElement>(".ezco-mde-bar-search")!;
      const pill = search.getBoundingClientRect();
      const list = pane.querySelector<HTMLElement>(".ezco-mde-side-tabs")!.getBoundingClientRect();
      // The button after the room kept at the row's start, over the panel.
      expect(toggle.left).toBeGreaterThanOrEqual(edge.left + start + 8 - 0.5);
      expect(toggle.left - (edge.left + start)).toBeLessThanOrEqual(12.5);
      expect(toggle.right).toBeLessThanOrEqual(list.right);
      // The list at the window's edge, under the bar.
      expect(list.left).toBe(edge.left);
      expect(list.top).toBeGreaterThanOrEqual(head.getBoundingClientRect().bottom - 0.5);
      // The pill: drawn, on the window's middle whatever the row keeps at
      // its ends, clear of the button and of the room at the row's end.
      expect(drawn(search)).toBe(true);
      expect(getComputedStyle(search).visibility).toBe("visible");
      expect(Math.abs((pill.left + pill.right) / 2 - (edge.left + edge.right) / 2)).toBeLessThanOrEqual(0.5);
      expect(pill.left).toBeGreaterThan(toggle.right);
      expect(pill.right).toBeLessThanOrEqual(edge.right - end);
      expect([pill.width, pill.height]).toEqual([320, 24]);
      // The toolbar's field is under it, clipped away: the shown note's
      // name is nowhere in the row.
      const panel = bar(pane)!.querySelector<HTMLElement>(".cm-toolbar-panel")!;
      expect(getComputedStyle(panel).clipPath).toBe("inset(50%)");
      expect(search.textContent).not.toContain("projects");
      expect(search.textContent).not.toContain("plan.md");
      // Where the row keeps no room at its start (Linux), the button's
      // glyph is on the rows' icons' centre line; after the lights' room
      // (macOS) it cannot be, and stands clear of it.
      const icon = pane.querySelector<HTMLElement>(".ezco-mde-side-tabs-row .ezco-mde-side-tabs-icon")!.getBoundingClientRect();
      if (!mac) expect(Math.abs((toggle.left + toggle.right) / 2 - (icon.left + icon.right) / 2)).toBeLessThanOrEqual(0.5);
      // On the button's line (the two centred within a pixel and a half).
      expect(Math.abs((toggle.top + toggle.bottom) / 2 - (pill.top + pill.bottom) / 2)).toBeLessThanOrEqual(2.5);

      // Between the button and the pill, and past the pill, the bar is
      // the window's handle; the pill itself is a control.
      const between = document.elementFromPoint((toggle.right + pill.left) / 2, (toggle.top + toggle.bottom) / 2);
      expect(isWindowHandle(between)).toBe(true);
      const past = document.elementFromPoint((pill.right + edge.right - end) / 2, (pill.top + pill.bottom) / 2);
      expect(isWindowHandle(past)).toBe(true);
      expect(isWindowHandle(document.elementFromPoint((pill.left + pill.right) / 2, (pill.top + pill.bottom) / 2))).toBe(false);

      // (`VITE_SHOT_DIR`: the picture for the record.)
      const dir = (import.meta as unknown as { env: Record<string, string | undefined> }).env.VITE_SHOT_DIR;
      if (dir) await page.screenshot({ element: app, path: `${dir}/4-eznote-side-${mac ? "mac" : "linux"}-light-after.png` });
    });
  }
});
