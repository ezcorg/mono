// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote and the chrome's design (`appearance.borders`, mission 11 B):
 * the window is drawn in `lines` or in the borderless design as the
 * vault's settings say, the app-wide copy in `localStorage` paints the
 * first frame, and nothing of eznote's own sheet (App.css) restyles a
 * component under the switch: the design is the library's tokens alone.
 * A workspace over a vault in memory stands for the app's, followed as
 * App.tsx follows it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { BORDERS_ATTRIBUTE, applyBorders, createWorkspace, followBorders, settingsOf, storedBorders, type Workspace } from "@joinezco/markdown-editor";
import { memoryVfs } from "@joinezco/storage";
import { Vault } from "@joinezco/vault";
import "./App.css";

/** App.tsx's key for the copy. */
const BORDERS_KEY = "eznote-borders";
const root = document.documentElement;

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  localStorage.removeItem(BORDERS_KEY);
  root.removeAttribute(BORDERS_ATTRIBUTE);
});

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function until(condition: () => boolean | Promise<boolean>, timeout = 5000) {
  const start = Date.now();
  while (!(await condition())) {
    if (Date.now() - start > timeout) throw new Error("not in time");
    await frame();
  }
}

/** A vault opened in the app: the first paint from the copy (as the
 *  module does when it loads), then the settings followed. */
async function vaultOpened(again?: Vault) {
  applyBorders(storedBorders(BORDERS_KEY));
  const firstPaint = root.getAttribute(BORDERS_ATTRIBUTE);
  const vault = again ?? (await Vault.open(memoryVfs({ "a.md": "# A\n" }), { watch: false }));
  const host = document.createElement("div");
  host.className = "app";
  Object.assign(host.style, { width: "900px", height: "400px" });
  document.body.appendChild(host);
  const workspace: Workspace = createWorkspace({
    element: host,
    open: "a.md",
    editor: () => ({ fs: { fs: vault.fs, autoSave: false }, search: vault.search, files: vault.files }),
  });
  // What the root wore at every moment the settings spoke before their
  // files were read: the copy's design must hold through all of them.
  const before: (string | null)[] = [];
  const loaded = () => !!workspace.settings.current()?.config;
  const stopWatch = workspace.settings.subscribe(() => {
    if (!loaded()) before.push(root.getAttribute(BORDERS_ATTRIBUTE));
  });
  const stop = followBorders(workspace.settings, { key: BORDERS_KEY, loaded });
  // Following starts before the vault's files are read (they answer the
  // schema's default until then): the window must still wear the copy's.
  if (!loaded()) before.push(root.getAttribute(BORDERS_ATTRIBUTE));
  /** The window closed; the vault stays for the next launch. */
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    stop();
    stopWatch();
    workspace.destroy();
    host.remove();
  };
  cleanups.push(() => {
    close();
    if (!again) vault.close();
  });
  const settings = settingsOf(workspace.focused().editor)!;
  await settings.ready;
  await until(loaded);
  return { workspace, firstPaint, before, host, vault, close };
}

describe("eznote and the chrome's design", () => {
  it("opens in lines with nothing kept, and follows the setting both ways, the copy its mirror", async () => {
    const { workspace, firstPaint } = await vaultOpened();
    expect(firstPaint).toBeNull();
    expect(root.hasAttribute(BORDERS_ATTRIBUTE)).toBe(false);
    await workspace.settings.set("appearance.borders", "none");
    await until(() => root.getAttribute(BORDERS_ATTRIBUTE) === "none");
    expect(localStorage.getItem(BORDERS_KEY)).toBe("none");
    await workspace.settings.set("appearance.borders", "lines");
    await until(() => !root.hasAttribute(BORDERS_ATTRIBUTE));
    expect(localStorage.getItem(BORDERS_KEY)).toBe("lines");
  });

  it("paints a borderless window borderless from its first frame: the copy, held until the vault's settings are read", async () => {
    // The last launch: borderless chosen, written to the vault, the
    // window closed.
    const last = await vaultOpened();
    await last.workspace.settings.set("appearance.borders", "none");
    await until(() => localStorage.getItem(BORDERS_KEY) === "none" && last.workspace.settings.current()?.writing === 0);
    last.close();
    // This launch, the same vault.
    const { firstPaint, before } = await vaultOpened(last.vault);
    expect(firstPaint).toBe("none");
    // Never a frame of lines on the way (and the way was watched).
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((design) => design === "none")).toBe(true);
    expect(root.getAttribute(BORDERS_ATTRIBUTE)).toBe("none");
  });

  it("a vault that never chose is lines whatever the last window wore: the copy is no default", async () => {
    localStorage.setItem(BORDERS_KEY, "none");
    const { firstPaint, workspace } = await vaultOpened();
    expect(firstPaint).toBe("none");
    // Its settings read: `lines`, the schema's default, and the copy follows.
    await until(() => !root.hasAttribute(BORDERS_ATTRIBUTE));
    expect(workspace.settings.get("appearance.borders")).toBe("lines");
    expect(localStorage.getItem(BORDERS_KEY)).toBe("lines");
  });

  it("restyles no component under the switch: every rule of the page that names it declares custom properties only", async () => {
    await vaultOpened();
    const rules: CSSStyleRule[] = [];
    const walk = (list: CSSRuleList) => {
      for (const rule of list) {
        if (rule instanceof CSSStyleRule) rules.push(rule);
        if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules?.length) walk((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      try {
        walk(sheet.cssRules);
      } catch {
        // A sheet of another origin holds nothing of ours.
      }
    }
    // (App.css is in the page: its window rule is among them.)
    expect(rules.some((rule) => rule.selectorText === ".app")).toBe(true);
    const switched = rules.filter((rule) => rule.selectorText.includes(BORDERS_ATTRIBUTE));
    expect(switched.length).toBeGreaterThan(0);
    const offenders = switched.flatMap((rule) => [...rule.style].filter((property) => !property.startsWith("--")).map((property) => `${rule.selectorText} { ${property} }`));
    expect(offenders).toEqual([]);
  });
});
