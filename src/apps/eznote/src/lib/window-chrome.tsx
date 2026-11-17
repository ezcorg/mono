// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The window's top row (m8 D2): the top panes' heads *are* the title bar,
 * as in the markdown editor's demo. The workspace draws them
 * (`createWorkspace({ chrome: 'window' })`: as tall as
 * `--ezco-mde-head-height`, the tabs on the floor, their names centred 15px
 * above it); this module lays what the window adds over them, on the same
 * line: at the start the room for macOS's traffic lights (drawn by the OS
 * over the page: `titleBarStyle: Overlay`), at the end the theme toggle.
 * The room they take is given to the heads as the library's insets
 * (`--ezco-mde-head-inset-start/-end`), measured, so a tab never stands
 * under them (C6's stages hold).
 *
 * The row moves the window wherever a press lands on no control: the
 * heads' own surface (their insets), the panel's and the strip's empty
 * part. A tab, the field, "+" and the toggle are not handles (a tab
 * dragged is a tab pressed, never a window move).
 */
import { For, onCleanup, onMount, type JSX } from "solid-js";

export type ThemeMode = "light" | "system" | "dark";

const THEME_OPTIONS: { mode: ThemeMode; glyph: string; label: string }[] = [
  { mode: "light", glyph: "☀", label: "Light" },
  { mode: "system", glyph: "◐", label: "System" },
  { mode: "dark", glyph: "☾", label: "Dark" },
];

/** Light / system / dark segmented control for the title row. */
export function ThemeToggle(props: { mode: ThemeMode; onChange: (mode: ThemeMode) => void }) {
  return (
    <div class="theme-toggle" role="radiogroup" aria-label="Color theme">
      <For each={THEME_OPTIONS}>
        {(opt) => (
          <button
            type="button"
            role="radio"
            aria-checked={props.mode === opt.mode}
            aria-label={opt.label}
            title={opt.label}
            classList={{ "is-active": props.mode === opt.mode }}
            onClick={() => props.onChange(opt.mode)}
          >
            <span aria-hidden="true">{opt.glyph}</span>
          </button>
        )}
      </For>
    </div>
  );
}

/** Whether this page runs on macOS (the OS draws the traffic lights over
 *  the start of the row). */
export const isMac = () => /Mac/.test(navigator.userAgent) && !/iPhone|iPad/.test(navigator.userAgent);

/**
 * The row's own parts over the heads: `start` and `end` (what stands over
 * each inset), and the measuring of them into the insets on `root` (the
 * element the workspace is inside: the properties inherit).
 */
export function WindowChrome(props: { root: () => HTMLElement | undefined; start?: JSX.Element; end?: JSX.Element }) {
  let start!: HTMLDivElement;
  let end!: HTMLDivElement;
  onMount(() => {
    // The insets are the groups' widths, measured whenever they change (a
    // control added, the toggle's font arriving): never a guess.
    const measure = () => {
      const root = props.root();
      if (!root) return;
      const set = (name: string, px: number) => {
        const value = `${Math.ceil(px)}px`;
        if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
      };
      set("--ezco-mde-head-inset-start", start.getBoundingClientRect().width);
      set("--ezco-mde-head-inset-end", end.getBoundingClientRect().width);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(start);
    observer.observe(end);
    measure();
    onCleanup(() => observer.disconnect());
  });
  return (
    <div class="window-chrome">
      <div class="window-chrome-start" ref={start}>
        {props.start}
      </div>
      <div class="window-chrome-end" ref={end}>
        {props.end}
      </div>
    </div>
  );
}

/** What a press on the row may move the window by: the heads' own
 *  surface, the bar's and the strip's empty parts, in a top pane. */
export function isWindowHandle(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const handle =
    target.classList.contains("ezco-mde-pane-head") ||
    target.classList.contains("cm-toolbar-strip") ||
    (target.classList.contains("cm-toolbar-panel") && target.classList.contains("ezco-mde-tabbar")) ||
    target.classList.contains("window-chrome-start") ||
    target.classList.contains("window-chrome-end") ||
    target.classList.contains("window-chrome");
  if (!handle) return false;
  const pane = target.closest<HTMLElement>(".ezco-mde-pane");
  // The row's own parts are over the top; a head is the row only on top.
  return !pane || (pane.dataset.edges ?? "").split(/\s+/).includes("top");
}

/**
 * Presses on the row move the window (`move`) and a double press maximizes
 * or restores it (`toggle`), as Tauri's `data-tauri-drag-region` does: the
 * row's elements are made by the editor library, so one listener on
 * `root` decides by what was pressed, not an attribute on each.
 */
export function windowHandles(root: HTMLElement, window: { move: () => void; toggle: () => void }): () => void {
  const onDown = (event: MouseEvent) => {
    if (event.button !== 0 || !isWindowHandle(event.target)) return;
    event.preventDefault();
    if (event.detail === 2) window.toggle();
    else window.move();
  };
  root.addEventListener("mousedown", onDown);
  return () => root.removeEventListener("mousedown", onDown);
}
