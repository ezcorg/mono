// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's theme between the app and a vault's settings (lib/theme.ts;
 * host review m118, finding 6): the app-wide copy in `localStorage` paints
 * the window before a vault is read and is no vault's default; an install
 * from before the settings held the theme has it written into them once.
 * A workspace over a vault in memory stands for the app's; `apply` records
 * what the app would paint.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createWorkspace, settingsOf, type Workspace } from "@joinezco/markdown-editor";
import { memoryVfs } from "@joinezco/storage";
import { Vault } from "@joinezco/vault";
import { MIGRATED_KEY, THEME_KEY, followSettingsTheme, storedTheme } from "./lib/theme";
import type { ThemeMode } from "./lib/window-chrome";

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  localStorage.removeItem(THEME_KEY);
  localStorage.removeItem(MIGRATED_KEY);
});

const last = <T>(list: T[]) => list[list.length - 1];
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function until(condition: () => boolean | Promise<boolean>, timeout = 5000) {
  const start = Date.now();
  while (!(await condition())) {
    if (Date.now() - start > timeout) throw new Error("not in time");
    await frame();
  }
}

/** A vault opened in the app: its workspace, the theme followed as
 *  App.tsx follows it, and every mode the app was told to paint. */
async function vaultOpened(files: Record<string, string> = {}) {
  const vault = await Vault.open(memoryVfs({ "a.md": "# A\n", "b.md": "# B\n", ...files }), { watch: false });
  const host = document.createElement("div");
  Object.assign(host.style, { width: "900px", height: "400px" });
  document.body.appendChild(host);
  const workspace: Workspace = createWorkspace({
    element: host,
    open: "a.md",
    editor: () => ({ fs: { fs: vault.fs, autoSave: false }, search: vault.search, files: vault.files }),
  });
  // The first paint: the copy, before anything of the vault is read.
  const painted: ThemeMode[] = [storedTheme()];
  const theme = followSettingsTheme(workspace, { apply: (mode) => painted.push(mode) });
  cleanups.push(() => {
    theme.stop();
    workspace.destroy();
    host.remove();
    vault.close();
  });
  const settings = settingsOf(workspace.focused().editor)!;
  await settings.ready;
  const read = (path: string) => vault.fs.readFile(path).then(String, () => "");
  return { workspace, settings, painted, vault, theme, file: async () => (settings.file("device") ? read(settings.file("device")!) : "") };
}
const settled = async (workspace: Workspace) => {
  await until(() => workspace.settings.current()?.writing === 0);
  for (let i = 0; i < 6; i++) await frame();
};

describe("eznote's theme and a vault's settings", () => {
  it("a vault with no theme chosen is Auto, whatever the last vault had; Reset is back to Auto", async () => {
    // The last vault was dark (the copy mirrors it); this install was
    // migrated long ago.
    localStorage.setItem(THEME_KEY, "dark");
    localStorage.setItem(MIGRATED_KEY, "1");
    const { workspace, settings, painted } = await vaultOpened();
    await settled(workspace);
    expect(workspace.settings.get("appearance.theme")).toBe("auto");
    expect(settings.chosen("appearance.theme")).toBeUndefined();
    expect(last(painted)).toBe("auto");
    // The copy mirrors what this vault's settings say.
    await until(() => storedTheme() === "auto");
    // Chosen, then Reset: Auto again, not the copy's dark.
    await workspace.settings.set("appearance.theme", "light");
    await until(() => last(painted) === "light" && settings.chosen("appearance.theme") === "light");
    expect(storedTheme()).toBe("light");
    await workspace.settings.unset("appearance.theme");
    await until(() => settings.chosen("appearance.theme") === undefined);
    await settled(workspace);
    expect(workspace.settings.get("appearance.theme")).toBe("auto");
    expect(last(painted)).toBe("auto");
  });

  it("an install with a theme stored before the settings held it keeps it: written once into the settings as a choice, with no other theme painted on the way", async () => {
    localStorage.setItem(THEME_KEY, "dark");
    const { workspace, settings, painted, file } = await vaultOpened();
    await until(() => settings.chosen("appearance.theme") === "dark");
    await until(async () => /theme:\s*dark/.test(await file()));
    await settled(workspace);
    expect(localStorage.getItem(MIGRATED_KEY)).toBe("1");
    expect([...new Set(painted)]).toEqual(["dark"]);
    // Once: the next vault this install opens has none chosen, and is Auto.
    const next = await vaultOpened();
    await settled(next.workspace);
    expect(next.settings.chosen("appearance.theme")).toBeUndefined();
    expect(next.workspace.settings.get("appearance.theme")).toBe("auto");
    expect(last(next.painted)).toBe("auto");
  });

  it("does not write over a theme the vault already holds, and paints no other theme while a new tab's settings are read", async () => {
    localStorage.setItem(THEME_KEY, "dark");
    const first = await vaultOpened();
    await until(() => first.settings.chosen("appearance.theme") === "dark");
    localStorage.removeItem(MIGRATED_KEY);
    // A vault whose settings say light already, in an install not yet
    // migrated whose copy says dark: light stays.
    await first.workspace.settings.set("appearance.theme", "light");
    await until(async () => /theme:\s*light/.test(await first.file()));
    const path = first.settings.file("device")!;
    const held = await first.file();
    localStorage.setItem(THEME_KEY, "dark");
    const { workspace, settings, painted, file } = await vaultOpened({ [path]: held });
    await until(() => settings.chosen("appearance.theme") === "light");
    await settled(workspace);
    expect(await file()).toMatch(/theme:\s*light/);
    expect(localStorage.getItem(MIGRATED_KEY)).toBe("1");
    expect(last(painted)).toBe("light");
    // A new tab: its editor's settings are read a moment after it is
    // made, and the window is not painted Auto meanwhile.
    const from = painted.length;
    workspace.open("b.md", { newTab: true });
    await until(() => workspace.focused().editor.getText().includes("B"));
    await settingsOf(workspace.focused().editor)!.ready;
    await settled(workspace);
    expect([...new Set(painted.slice(from))].filter((mode) => mode !== "light")).toEqual([]);
  });
});
