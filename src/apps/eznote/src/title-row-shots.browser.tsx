// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's title row, shot for the review (mission 10, item 1): the row as
 * Linux's four modes draw it, light and dark, at 900 and 700, as
 * `title-row.browser.tsx` draws it, and the app's menu open from it (its
 * last line: the app and its build). Nothing is asserted.
 *
 * Two rows, not four: in a browser the page draws the same row for `bare`
 * and `system` (no controls of its own: the frame, where there is one, is
 * the compositor's and no page's shot holds it), and the same for `client`
 * and `plain` (the page's own controls). The files say so in their names.
 * Taken only when asked:
 *
 *   VITE_EZNOTE_SHOTS=after CHROMIUM_BIN=… pnpm exec vitest run --config vitest.browser.config.ts src/title-row-shots.browser.tsx
 *
 * (`before` or `after`: the end of each file's name.) The files go to
 * the repository's `tmp/eznote-shots/` (the test's server writes inside
 * the workspace only): copy them from there to the hand-off.
 *
 * Mission 11's item B takes the same rows in each of the chrome's two
 * designs (`appearance.borders`): `VITE_EZNOTE_DESIGN=lines` or `none`
 * in place of `VITE_EZNOTE_SHOTS`, the files then named
 * `B-eznote-<row>-<design>-<theme>[-narrow|-menu].png`.
 */
import { afterEach, describe, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "solid-js/web";
import { applyBorders, createWorkspace, type Workspace } from "@joinezco/markdown-editor";
import { memoryVfs } from "@joinezco/storage";
import { Vault } from "@joinezco/vault";
import { ABOUT, TitleRow, type DecorationMode, type Decorations } from "./lib/window-chrome";
import "./App.css";

const SUFFIX = (import.meta.env.VITE_EZNOTE_SHOTS as string | undefined) ?? "";
/** Item B's pair: the design the rows are drawn in, named in the file. */
const DESIGN = import.meta.env.VITE_EZNOTE_DESIGN as "lines" | "none" | undefined;
const DIR = "../../../../tmp/eznote-shots";
/** A shot's file: mission 10's name, or item B's with the design in it. */
const file = (row: string, theme: string, state: string) =>
  DESIGN ? `${DIR}/B-eznote-${row}-${DESIGN}-${theme}${state}.png` : `${DIR}/1-eznote-${row}-${theme}${state}-${SUFFIX}.png`;
const UBUNTU: Decorations["layout"] = { start: [], end: ["minimize", "maximize", "close"] };
const NO_ACTIONS = { minimize: () => {}, toggleMaximize: () => {}, close: () => {} };
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.documentElement.removeAttribute("data-theme");
  applyBorders("lines");
  document.body.style.background = "";
});

(SUFFIX || DESIGN ? describe : describe.skip)("eznote's title row, shot", () => {
  const ROWS: [DecorationMode, string][] = [
    ["bare", "bare-and-system"],
    ["client", "client-and-plain"],
  ];
  for (const [mode, name] of ROWS) {
    it(`in \`${name}\`: light and dark, 900 and 700, and the menu open`, async () => {
      const vault = await Vault.open(memoryVfs({ "Pruning plan.md": "# Tools and timing\n\nMost of the work waits.", "Orchard map.md": "# Orchard map\n" }), { watch: false });
      const app = document.createElement("div");
      app.className = `app is-linux-${mode}`;
      Object.assign(app.style, { height: "320px", position: "relative" });
      document.body.appendChild(app);
      document.body.style.margin = "0";
      let workspace: Workspace | null = null;
      const decorations: Decorations = { mode, layout: UBUNTU };
      const dispose = render(
        () => (
          <TitleRow
            root={() => app}
            mac={false}
            decorations={decorations}
            layout={UBUNTU}
            maximized={false}
            actions={NO_ACTIONS}
            menu={{ workspace: () => workspace, about: ABOUT }}
          />
        ),
        app,
      );
      const host = document.createElement("div");
      host.className = "body workspace-host";
      app.appendChild(host);
      workspace = createWorkspace({
        element: host,
        chrome: "window",
        open: "Pruning plan.md",
        editor: () => ({ fs: { fs: vault.fs, autoSave: false }, search: vault.search, files: vault.files }),
      });
      cleanups.push(() => {
        workspace?.destroy();
        dispose();
        app.remove();
        vault.close();
      });
      workspace.open("Orchard map.md", { newTab: true });
      if (DESIGN) applyBorders(DESIGN);
      await frames(30);
      (document.activeElement as HTMLElement | null)?.blur?.();
      for (const theme of ["light", "dark"] as const) {
        document.documentElement.setAttribute("data-theme", theme);
        document.body.style.background = theme === "dark" ? "#1e1e1e" : "#ffffff";
        for (const width of [900, 700]) {
          await page.viewport(width, 300);
          app.style.width = `${width}px`;
          await frames(12);
          await page.screenshot({ path: file(name, theme, width === 700 ? "-narrow" : "") });
        }
        // The menu, opened from the row's button as a pointer opens it
        // (a row from before the item has no such button).
        const button = app.querySelector<HTMLButtonElement>(".app-menu > .ezco-mde-app-menu-button");
        if (!button) continue;
        await page.viewport(900, 340);
        app.style.width = "900px";
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        for (let i = 0; i < 120 && !document.querySelector(".ezco-mde-app-menu"); i++) await frames(1);
        await frames(12);
        await page.screenshot({ path: file(name, theme, "-menu") });
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        // (Put away, the menu gives the focus to its button: not a state
        // of the row at rest, which the next theme's shots are of.)
        (document.activeElement as HTMLElement | null)?.blur?.();
        await frames(6);
      }
      await page.viewport(1280, 720);
    }, 60_000);
  }
});
