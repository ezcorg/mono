// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's theme, between the app and the vault's settings.
 *
 * The theme is a setting of the vault (`appearance.theme`: the app's menu
 * and the settings page write it; `auto` when nobody chose). The app
 * applies it. Two things here are the app's own, kept in `localStorage`:
 *
 * - **The copy** (`THEME_KEY`): the theme the window was last painted in,
 *   so the next launch's first paint is right before any vault is read.
 *   It is a mirror of what the settings last said and nothing more. It
 *   is *not* a default for a vault's setting: it once was (each editor's
 *   host default), and a vault with no theme chosen then took the last
 *   vault's, showed no Reset for it, and a Reset never came back to Auto
 *   (host review m118, finding 6).
 * - **The migration** (`MIGRATED_KEY`), once per install: an install from
 *   before the settings held the theme has its stored theme written into
 *   the settings of the first vault it opens, as a choice (it shows a
 *   Reset, and Reset gives Auto). After that the copy is only the mirror.
 */
import type { Workspace } from "@joinezco/markdown-editor";
import type { ThemeMode } from "./window-chrome";

/** The copy: the theme last painted, for the next launch's first paint. */
export const THEME_KEY = "eznote-theme";
/** Set once this install's stored theme is in a vault's settings (or
 *  there was none to put there). */
export const MIGRATED_KEY = "eznote-theme-in-settings";

/** The copy's theme ("system" is what installs before mission 10 stored
 *  for "auto"). */
export function storedTheme(storage: Storage = localStorage): ThemeMode {
  const stored = storage.getItem(THEME_KEY);
  return stored === "light" || stored === "dark" ? stored : "auto";
}

export interface ThemeFollower {
  /** Apply the theme the settings hold now (a new editor's code blocks
   *  need it too). */
  follow(): void;
  stop(): void;
}

/**
 * Have `apply` follow `workspace`'s `appearance.theme` from here on (the
 * menu, the settings page, the file edited by hand or by a sync), keep
 * the copy as its mirror, and migrate this install's stored theme once.
 * `writable: false` (a vault opened read-only) migrates nothing, and
 * leaves it for a vault that can be written.
 */
export function followSettingsTheme(workspace: Workspace, options: { apply: (mode: ThemeMode) => void; storage?: Storage; writable?: boolean }): ThemeFollower {
  const storage = options.storage ?? localStorage;
  // What the window is painted in now: the copy, until the settings say.
  let painted = storedTheme(storage);
  let stopped = false;
  // While the stored theme is on its way into the settings, they do not
  // say it yet: the window keeps the copy's theme meanwhile, not Auto.
  let migrating = !storage.getItem(MIGRATED_KEY);

  const follow = () => {
    if (stopped) return;
    const settings = workspace.settings.current();
    // An editor's settings answer the schema's default until its files
    // are read (a tab just made is the one asked): the window keeps its
    // theme until they are, and is told again then (they notify).
    if (!migrating && settings?.config) {
      painted = (workspace.settings.get("appearance.theme") as ThemeMode | undefined) ?? "auto";
      storage.setItem(THEME_KEY, painted);
    }
    options.apply(painted);
  };

  const migrate = async () => {
    const had = storedTheme(storage);
    const settings = workspace.settings.current();
    if (!settings) return;
    await settings.ready;
    if (stopped) return;
    // A vault that already holds a theme keeps its own; "auto" stored is
    // the default, and nothing to write.
    if (had !== "auto" && settings.chosen("appearance.theme") === undefined) {
      if (options.writable === false) return;
      await workspace.settings.set("appearance.theme", had);
      // Not written (the settings file does not parse, say): tried again
      // at the next launch.
      if (settings.chosen("appearance.theme") !== had) return;
    }
    storage.setItem(MIGRATED_KEY, "1");
  };

  const stops = [
    workspace.subscribe((event) => {
      if (event.type === "editor") follow();
    }),
    workspace.settings.subscribe(follow),
  ];
  if (migrating) {
    void migrate()
      .catch(() => {})
      .finally(() => {
        migrating = false;
        follow();
      });
  }
  follow();
  return {
    follow,
    stop: () => {
      stopped = true;
      stops.forEach((stop) => stop());
    },
  };
}
