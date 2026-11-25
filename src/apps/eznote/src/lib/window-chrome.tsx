// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The window's top row (m8 D2): the top panes' heads *are* the title bar,
 * as in the markdown editor's demo. The workspace draws them
 * (`createWorkspace({ chrome: 'window' })`: as tall as
 * `--ezco-mde-head-height`, the tabs, their names and the bar's buttons
 * on the centre line of the row over its hairline); this module lays what
 * the window adds over them, on the same line: at the start the room for macOS's traffic lights (drawn by the OS
 * over the page: `titleBarStyle: Overlay`), at the end the app's menu
 * button (the theme toggle's place until mission 10).
 * The room they take is given to the heads as the library's insets
 * (`--ezco-mde-head-inset-start/-end`), measured, so a tab never stands
 * under them (C6's stages hold).
 *
 * The row moves the window wherever a press lands on no control: the
 * heads' own surface (their insets), the panel's and the strip's empty
 * part. A tab, the field, "+" and the menu's button are not handles (a
 * tab dragged is a tab pressed, never a window move).
 */
import { For, onCleanup, onMount, type JSX } from "solid-js";
import { createAppMenu, type AppMenuOptions } from "@joinezco/markdown-editor";
import packageInfo from "../../package.json";

/** The last line of the app's menu: which app this is and which build
 *  ("eznote 0.1.0"), from the package's own name and version. */
export const ABOUT = `${packageInfo.name} ${packageInfo.version}`;

/** The theme, as the settings hold it (`appearance.theme`): the app's menu
 *  and the settings page write it, and `App.tsx` applies it. ("system" in
 *  what an older install stored is "auto".) */
export type ThemeMode = "light" | "dark" | "auto";

/**
 * The app's menu at the row's end, where the theme toggle stood: the
 * markdown editor's own button and menu (`createAppMenu`), mounted here.
 * It asks for the workspace at each opening, so the row can be drawn
 * before the vault is open. Its box in the row is App.css's (20px tall on
 * the names' line, a press taken over 24px).
 */
export function AppMenuButton(props: { menu: AppMenuOptions }) {
  let slot!: HTMLSpanElement;
  onMount(() => {
    const menu = createAppMenu(props.menu);
    slot.appendChild(menu.element);
    onCleanup(() => menu.destroy());
  });
  return <span class="app-menu" ref={slot} />;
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
    // control added, a font arriving): never a guess.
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
 * or restores it (`toggle`), exactly as Tauri's `data-tauri-drag-region`
 * does (its `drag.js`, tauri 2.10.3: src/window/scripts/drag.js; host
 * review H3): the row's elements are made by the editor library, so one
 * listener on `root` decides by what was pressed, and ports the script's
 * branches. A first or second press only (a third does nothing). On
 * Windows and Linux the second press maximizes. On macOS the second press
 * only remembers where it was, and its release maximizes if the pointer has
 * not moved, as the system does (tauri#8306: a double click then a drag
 * must not zoom). Without `toggle` (a tiling session, the `bare` mode: m9
 * E1) a double press does nothing but its first press's move: a tiled
 * window is maximized by the compositor's own key, and a maximize request
 * from a press on the tabs' row would be a surprise there.
 */
export function windowHandles(
  root: HTMLElement,
  window: { move: () => void; toggle?: () => void },
  os: "macos" | "linux" | "windows" = isMac() ? "macos" : "linux",
): () => void {
  let initialX = 0;
  let initialY = 0;
  const onDown = (event: MouseEvent) => {
    if (event.button !== 0 || !(event.detail === 1 || event.detail === 2) || !isWindowHandle(event.target)) return;
    if (os === "macos" && event.detail === 2) {
      initialX = event.clientX;
      initialY = event.clientY;
      return;
    }
    // No text cursor; and (tauri#2549) nothing else takes the double press.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.detail === 2) window.toggle?.();
    else window.move();
  };
  const onUp = (event: MouseEvent) => {
    if (
      event.button === 0 &&
      event.detail === 2 &&
      isWindowHandle(event.target) &&
      event.clientX === initialX &&
      event.clientY === initialY
    ) {
      window.toggle?.();
    }
  };
  root.addEventListener("mousedown", onDown);
  if (os === "macos") root.addEventListener("mouseup", onUp);
  return () => {
    root.removeEventListener("mousedown", onDown);
    root.removeEventListener("mouseup", onUp);
  };
}

// ==============================================================================
// Window controls (Linux, the `client` and `plain` modes: m8 D4, m9 E1)
// ==============================================================================
//
// Where the app's window has no title bar of the system's (GNOME and its
// relatives, `client`; stacking desktops, `plain`: src-tauri/src/decorations.rs)
// the row draws the window's controls: which ones and on which side as
// GTK's `gtk-decoration-layout` says (read by the Rust side, given to the
// page before it draws as `window.__EZNOTE_DECORATIONS__`, and again when
// it changes). In the chrome's language: 28px wide, as tall as the menu's button, the menus'
// hover tint, close in the danger colour only while pointed at; maximize
// shows restore while the window is maximized. A tiling compositor
// (`bare`) and the compositor's own frame (`system`) get none.

export type WindowControl = "minimize" | "maximize" | "close";

/** The title bar's mode (decorations.rs, `Mode`). */
export type DecorationMode = "client" | "plain" | "bare" | "system";

/** What the Rust side says of the decorations (decorations.rs). */
export interface Decorations {
  mode: DecorationMode;
  layout: { start: WindowControl[]; end: WindowControl[] };
}

/** Whether the page draws the window's controls in `mode` (the Rust
 *  side's `Mode::draws_controls`): never in `bare` or `system`, whatever
 *  layout came with it. */
export const drawsControls = (mode: DecorationMode | undefined): boolean => mode === "client" || mode === "plain";

/**
 * The width of the strip along each edge of a frameless window (`plain`)
 * where a press resizes the window instead of reaching the page:
 * tauri-runtime-wry's undecorated resizing (`undecorated_resizing.rs`,
 * `BORDERLESS_RESIZE_INSET`) takes a press within 5px times GDK's scale of
 * an edge. GDK's scale is an integer, and is the page's
 * `devicePixelRatio` in WebKitGTK; CSS px are GDK's logical px.
 */
export const RESIZE_INSET = 5;

/**
 * `plain` (m9 U6): the zone's width on `root` as `--eznote-resize-edge`,
 * kept when the window moves to a screen of another scale. App.css keeps
 * the panes' scrollers out of it on the window's end and bottom edges, so
 * a press on a scrollbar scrolls (it resized the window by the
 * scrollbar's outer pixels) and the edge still resizes. Returns the
 * listener's removal.
 */
export function resizeEdge(root: HTMLElement): () => void {
  let query: MediaQueryList | null = null;
  const set = () => {
    const scale = Math.max(1, Math.round(window.devicePixelRatio || 1));
    const value = `${RESIZE_INSET * scale}px`;
    if (root.style.getPropertyValue("--eznote-resize-edge") !== value) root.style.setProperty("--eznote-resize-edge", value);
    query?.removeEventListener("change", set);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", set);
  };
  set();
  // A scale change is not always told as the query's change (Chromium's
  // emulation is not): a resize, which a move to another screen is too,
  // looks again.
  window.addEventListener("resize", set);
  return () => {
    query?.removeEventListener("change", set);
    window.removeEventListener("resize", set);
  };
}

/** Whether a double press on the row maximizes in `mode`: not in a tiling
 *  session (`bare`; see `windowHandles`). */
export const doublePressMaximizes = (mode: DecorationMode | undefined): boolean => mode !== "bare";

/** What the controls do (the Tauri window's methods, in the app). */
export interface WindowActions {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
}

/** Each a function: a node is drawn once, and every button needs its own. */
const ICONS: Record<WindowControl | "restore", () => JSX.Element> = {
  minimize: () => (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 8.5h8" />
    </svg>
  ),
  maximize: () => (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
    </svg>
  ),
  restore: () => (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="4" y="6" width="6" height="6" rx="1" />
      <path d="M6.5 4h4.5a1 1 0 0 1 1 1v4.5" />
    </svg>
  ),
  close: () => (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5 5l6 6M11 5l-6 6" />
    </svg>
  ),
};

const LABELS: Record<WindowControl | "restore", string> = {
  minimize: "Minimize",
  maximize: "Maximize",
  restore: "Restore",
  close: "Close",
};

/** One side's controls, in the layout's order. */
export function WindowControls(props: { controls: WindowControl[]; maximized: boolean; actions: WindowActions }) {
  return (
    <div class="window-controls" classList={{ "is-empty": props.controls.length === 0 }}>
      <For each={props.controls}>
        {(control) => {
          const shown = () => (control === "maximize" && props.maximized ? "restore" : control);
          return (
            <button
              type="button"
              class={`window-control window-control-${control}`}
              aria-label={LABELS[shown()]}
              title={LABELS[shown()]}
              onMouseDown={(e) => e.stopPropagation()}
              onDblClick={(e) => e.stopPropagation()}
              onClick={() => {
                if (control === "minimize") props.actions.minimize();
                else if (control === "maximize") props.actions.toggleMaximize();
                else props.actions.close();
              }}
            >
              {ICONS[shown()]()}
            </button>
          );
        }}
      </For>
    </div>
  );
}

// ==============================================================================
// The row as the app draws it (m100 H1: the app and its tests one markup)
// ==============================================================================

/**
 * eznote's title row: [`WindowChrome`] with what stands over each inset.
 * At the start the macOS lights' room (`mac`), else the window controls
 * where the mode draws them ([`drawsControls`]); at the end the app's
 * menu button, then the controls. `App.tsx` and the browser suite both
 * render this, so the suite tests what the app draws.
 */
export function TitleRow(props: {
  root: () => HTMLElement | undefined;
  mac: boolean;
  decorations?: Decorations;
  layout: Decorations["layout"];
  maximized: boolean;
  actions: WindowActions;
  /** What the app's menu is told (the workspace, the build). */
  menu: AppMenuOptions;
}) {
  const controls = () => !props.mac && drawsControls(props.decorations?.mode);
  return (
    <WindowChrome
      root={props.root}
      start={
        props.mac ? (
          <span class="window-chrome-lights" aria-hidden="true" />
        ) : controls() ? (
          <WindowControls controls={props.layout.start} maximized={props.maximized} actions={props.actions} />
        ) : undefined
      }
      end={
        <>
          <AppMenuButton menu={props.menu} />
          {controls() && <WindowControls controls={props.layout.end} maximized={props.maximized} actions={props.actions} />}
        </>
      }
    />
  );
}
