// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's title row, shot for the review (mission 10, item 1): the row in
 * each of Linux's four modes (`bare`, `plain`, `client`, `system`), light
 * and dark, at 900 and 700, as `title-row.browser.tsx` draws it. Nothing is
 * asserted. Taken only when asked:
 *
 *   VITE_EZNOTE_SHOTS=after CHROMIUM_BIN=… pnpm exec vitest run --config vitest.browser.config.ts src/title-row-shots.browser.tsx
 *
 * (`before` or `after`: the end of each file's name.) The files go to
 * the repository's `tmp/eznote-shots/` (the test's server writes inside
 * the workspace only): copy them from there to the hand-off.
 */
import { afterEach, describe, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "solid-js/web";
import { createWorkspace, type Workspace } from "@joinezco/markdown-editor";
import { memoryVfs } from "@joinezco/storage";
import { Vault } from "@joinezco/vault";
import { TitleRow, type DecorationMode, type Decorations } from "./lib/window-chrome";
import "./App.css";

const SUFFIX = (import.meta.env.VITE_EZNOTE_SHOTS as string | undefined) ?? "";
const DIR = "../../../../tmp/eznote-shots";
const UBUNTU: Decorations["layout"] = { start: [], end: ["minimize", "maximize", "close"] };
const NO_ACTIONS = { minimize: () => {}, toggleMaximize: () => {}, close: () => {} };
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.body.style.background = "";
});

(SUFFIX ? describe : describe.skip)("eznote's title row, shot", () => {
  for (const mode of ["bare", "plain", "client", "system"] as DecorationMode[]) {
    it(`in \`${mode}\`: light and dark, 900 and 700`, async () => {
      const vault = await Vault.open(memoryVfs({ "Pruning plan.md": "# Tools and timing\n\nMost of the work waits.", "Orchard map.md": "# Orchard map\n" }), { watch: false });
      const app = document.createElement("div");
      app.className = `app is-linux-${mode}`;
      Object.assign(app.style, { height: "260px", position: "relative" });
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
            menu={{ workspace: () => workspace, about: "eznote 0.1.0" }}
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
      await frames(30);
      (document.activeElement as HTMLElement | null)?.blur?.();
      for (const theme of ["light", "dark"] as const) {
        document.documentElement.setAttribute("data-theme", theme);
        document.body.style.background = theme === "dark" ? "#1e1e1e" : "#ffffff";
        for (const width of [900, 700]) {
          await page.viewport(width, 300);
          app.style.width = `${width}px`;
          await frames(12);
          await page.screenshot({ path: `${DIR}/1-eznote-${mode}-${theme}${width === 700 ? "-narrow" : ""}-${SUFFIX}.png` });
        }
      }
      await page.viewport(1280, 720);
    }, 60_000);
  }
});
