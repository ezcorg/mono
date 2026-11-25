// SPDX-License-Identifier: AGPL-3.0-only
import { createSignal, onCleanup, onMount } from "solid-js";
import { applyBorders, createWorkspace, followBorders, leaveSafely, lostWords, overHost, storedBorders, type LinkPreviewData, type MarkdownEditor, type Workspace } from "@joinezco/markdown-editor";
import { chooseHost, hostScreen, platformHost, storedChoice } from "@joinezco/icanhaz-sdk";
import { followSettingsTheme, storedTheme, type ThemeFollower } from "./lib/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { register, unregister } from "@tauri-apps/plugin-global-shortcut";
import {
  createTauriVfs,
  latestNotePath,
  newScratchPath,
} from "./lib/tauri-vfs";
import { localHandle } from "./lib/identity";
import { tauriTerminal } from "./lib/terminal";
import { tauriDaemon } from "./lib/icanhaz";
import { type VfsInterface } from "@joinezco/storage";
import { Vault, newNoteId } from "@joinezco/vault";
import {
  ABOUT,
  TitleRow,
  doublePressMaximizes,
  drawsControls,
  isMac,
  resizeEdge,
  windowHandles,
  type Decorations,
  type ThemeMode,
} from "./lib/window-chrome";
import "./App.css";
// The comments work is behind the library's switch until it ships
// (comments-feature.ts): eznote turns it on, as the demo does (m8 D1:
// "Enable every available markdown-editor feature"). Before any editor
// is made.
import { enableComments } from "@joinezco/markdown-editor/extensions/comments-feature";

enableComments();

/** System-wide hotkey that summons the window and opens a fresh scratch note. */
const SCRATCH_SHORTCUT = "CommandOrControl+Alt+N";

/** What this window shows, from the command line (src-tauri/src/cli.rs):
 *  the vault's folder, the note to open first (vault-relative; null for
 *  the most recent), whether nothing may be written, and the notes asked
 *  for since the window was made. */
type Launch = {
  vault: string;
  note: string | null;
  readOnly: boolean;
  /** Another folder than eznote's own notes, named on the command line. */
  named: boolean;
  label: string;
  more: string[];
};

/** The event the running app sends a window to open a note in it
 *  (src-tauri/src/windows.rs, `OPEN_NOTE`). */
const OPEN_NOTE = "eznote://open-note";

/** The event that says GTK's decoration layout changed
 *  (src-tauri/src/decorations.rs, `LAYOUT_CHANGED`). */
const LAYOUT_CHANGED = "eznote://decoration-layout";

/** Linux: the title bar's mode and the controls, set by the Rust side
 *  before the page runs (with the root's `is-linux-client`,
 *  `is-linux-plain`, `is-linux-bare` or `is-linux-system`); absent
 *  elsewhere. */
const DECORATIONS = (window as unknown as { __EZNOTE_DECORATIONS__?: Decorations }).__EZNOTE_DECORATIONS__;

/** Whether `mode` should render dark right now. */
function isDark(mode: ThemeMode): boolean {
  if (mode === "auto") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return mode === "dark";
}

/** The copy of the chrome's design (`appearance.borders`: lines, or the
 *  borderless design), as the theme has one (lib/theme.ts): what the
 *  window was last painted in, for the next launch's first paint. The
 *  vault's settings are read some hundreds of milliseconds after the
 *  first frame; without the copy a borderless window would open with
 *  lines and lose them. Applied here, as the module loads, before
 *  anything is drawn. */
const BORDERS_KEY = "eznote-borders";
applyBorders(storedBorders(BORDERS_KEY));

function App() {
  let app!: HTMLDivElement;
  let workspaceHost!: HTMLDivElement;
  let stopHandles: (() => void) | null = null;
  let stopEdge: (() => void) | null = null;
  // The panes: editors with tabs, split side by side or stacked, each its
  // own head of tabs (the markdown editor's workspace, with its defaults).
  let workspace: Workspace | null = null;
  /** The focused pane's editor. */
  let editor: MarkdownEditor | null = null;
  let fs: VfsInterface | null = null;
  let vault: Vault | null = null;
  let unlisten: (() => void) | null = null;

  // The window's controls, when the app draws them (Linux, `client`
  // and `plain`; `system` leaves them to the compositor's frame, `bare`
  // to a tiling compositor's keys).
  const client = drawsControls(DECORATIONS?.mode);
  const [layout, setLayout] = createSignal<Decorations["layout"]>(DECORATIONS?.layout ?? { start: [], end: [] });
  const [maximized, setMaximized] = createSignal(false);
  const actions = {
    minimize: () => void getCurrentWindow().minimize().catch(() => {}),
    toggleMaximize: () => void getCurrentWindow().toggleMaximize().catch(() => {}),
    close: () => void getCurrentWindow().close().catch(() => {}),
  };
  let unlistenWindow: (() => void)[] = [];

  // The theme is a setting (`appearance.theme`: the app's menu and the
  // settings page write it) that this app applies. Until the vault is
  // read the window is painted from the copy kept from the last launch
  // (lib/theme.ts, which also says what that copy is not: a default).
  let themeMode: ThemeMode = storedTheme();
  let theme: ThemeFollower | null = null;
  let stopBorders: (() => void) | null = null;

  /** Apply `mode`: a `data-theme` on the root element (the
   *  markdown-editor's CSS variables key off it; `auto` removes it so the
   *  OS preference wins), the window's own theme, and the code blocks
   *  already mounted. */
  function applyTheme(mode: ThemeMode) {
    themeMode = mode;
    const root = document.documentElement;
    if (mode === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", mode);
    // The window's own theme too, so GTK's frame (the `client` mode's
    // border and shadow) follows the app rather than the system (host
    // review H6). `null`: the system's. Not in a browser (no Tauri).
    if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      void getCurrentWindow().setTheme(mode === "auto" ? null : mode).catch(() => {});
    }
    // Every tab's editor (a pane keeps one per tab).
    for (const pane of workspace?.panes() ?? []) {
      for (const tabEditor of pane.editors()) {
        try {
          tabEditor.commands.setCodeblockTheme({ dark: isDark(mode) });
        } catch {
          /* command only exists once codeblocks are present */
        }
      }
    }
  }

  /** Open a note the command line sent: the tab that already holds it,
   *  in whichever pane, else a new tab (as the tab strip's own "open in a
   *  new tab" does). */
  function openNote(path: string) {
    if (!workspace) return;
    for (const pane of workspace.panes()) {
      const tab = pane.tabs.tabs().find((t) => t.path === path);
      if (tab) {
        pane.tabs.activate(tab.id);
        pane.editor.commands.focus();
        void invoke("note_shown", { note: path, reused: true });
        return;
      }
    }
    workspace.open(path, { newTab: true });
    void invoke("note_shown", { note: path, reused: false });
  }

  /** Open a brand-new untitled note in a new tab (the global hotkey). */
  async function newScratch() {
    if (!workspace || !fs) return;
    const path = newScratchPath();
    await fs.writeFile(path, "");
    workspace.open(path, { newTab: true });
    workspace.focused().editor.commands.focus("end");
  }

  onMount(async () => {
    // Apply the persisted theme immediately so first paint is correct.
    applyTheme(themeMode);
    // The row moves the window where no control is (window-chrome.tsx).
    const win = getCurrentWindow();
    // `plain`: the panes' scrollers clear of the window's resize edge.
    if (DECORATIONS?.mode === "plain") {
      stopEdge = resizeEdge(app);
      // Maximized, the resize zone is off (tauri-runtime-wry's handler
      // skips a maximized window): `is-filled` gives the panes' scrollers
      // the edge back (m104 H7). Not fullscreen: that handler checks
      // `is_maximized` only, so a press at a fullscreen window's edge is
      // still taken for a resize, and the scrollers keep their margin.
      const win = getCurrentWindow();
      const filled = () =>
        void win.isMaximized().then(
          (maximized) => app.classList.toggle("is-filled", maximized),
          () => {},
        );
      filled();
      unlistenWindow.push(await win.onResized(filled));
    }
    // A press still asks to move the window in a tiling session (a
    // floating window moves; the compositor ignores it for a tiled one),
    // but a double press maximizes nothing there.
    stopHandles = windowHandles(app, {
      move: () => void win.startDragging().catch(() => {}),
      toggle: doublePressMaximizes(DECORATIONS?.mode) ? () => void win.toggleMaximize().catch(() => {}) : undefined,
    });
    if (client) {
      // Maximize shows restore while the window is maximized; the layout
      // follows GTK's (GNOME Tweaks).
      const maximizedNow = () => void win.isMaximized().then(setMaximized, () => {});
      maximizedNow();
      unlistenWindow.push(await win.onResized(maximizedNow));
      unlistenWindow.push(await getCurrentWebviewWindow().listen<Decorations["layout"]>(LAYOUT_CHANGED, (event) => setLayout(event.payload)));
    }

    // Notes a later `eznote <note>` sends here open in a new tab. Listened
    // to before asking for the launch: the Rust side holds what arrives
    // until the page has asked (`more`), and sends the rest as events.
    const opened: string[] = [];
    // This window's events only (the event module's `listen` hears every
    // target's: each window opened every other window's notes).
    unlisten = await getCurrentWebviewWindow().listen<string>(OPEN_NOTE, (event) => {
      if (workspace) openNote(event.payload);
      else opened.push(event.payload);
    });
    const launch = await invoke<Launch>("launch");
    const base = launch.vault;
    const writable = !launch.readOnly;
    // ==========================================================================
    // The host: where these notes live, and where their terminals and
    // their model run (docs/agent-2026-11-13/sdk.md)
    // ==========================================================================

    // One host for everything, chosen once, here. The user's icanhaz
    // daemon when it is there **and serves this very folder** (so the
    // notes are the same files whichever way a start lands); else this
    // computer directly, as eznote always was: Tauri's files, its own
    // PTY, no model. Never parts of both. What the daemon refuses is not
    // worked around: the window says so and waits for a press.
    const hostChoice = storedChoice(localStorage, "eznote-host");
    /** Every tab's editor of this window. */
    const everyEditor = () => (workspace?.panes() ?? []).flatMap((pane) => [...pane.editors()]);
    /** What stands in the panes' place while there is no host. */
    const say = (title: string, detail: string, actions: { label: string; run(): void }[]) =>
      workspaceHost.replaceChildren(hostScreen(title, detail, actions));
    // The Rust side holds each window to the host it chooses
    // (src-tauri/src/windows.rs), and to none while its page loads: the
    // choice waits for it to have seen this page finish loading.
    // (No such command where there is no daemon to reach: mobile.)
    await invoke("plugin:icanhaz|ready").catch(() => {});
    const chosen = await chooseHost({
      platform: () =>
        platformHost({
          label: "This computer",
          detail: `Notes in ${base}`,
          fs: createTauriVfs(base),
          // ```terminal fences are live shells: the login shell in a PTY
          // on the Tauri side (src-tauri/src/terminal.rs), in the note's
          // folder. Not read-only: a shell writes.
          terminal: writable ? tauriTerminal(base) : undefined,
        }),
      daemon: tauriDaemon(),
      choice: hostChoice,
      fallback: "auto",
      folder: base,
      pinned: launch.named ? "This folder was named on the command line, so it is opened on this computer" : undefined,
      platformName: "this computer",
      // Choosing again starts the window again; a note with edits its
      // host never took is offered to the clipboard first.
      // Choosing again starts the window again. What can still be saved
      // is saved first; words the host did not take are asked about (the
      // editor's own question, with the note's text for the clipboard).
      restart: () => void leaveSafely(everyEditor(), { proceed: () => location.reload(), verb: "Start again without them" }),
      waiting: say,
      daemonOptions: { terminals: writable, readOnly: !writable, lasting: "until you revoke it" },
    });
    // On this computer: said to the Rust side before a note is shown.
    // From here it refuses this window everything of the daemon, and only
    // now lets it open this computer's shell.
    if (chosen.on === "platform") await invoke("plugin:icanhaz|decline").catch(() => {});
    // For a report, and for the tests: which host, and why.
    (window as unknown as { __EZNOTE_HOST__?: unknown }).__EZNOTE_HOST__ = { on: chosen.on, why: chosen.why, detail: chosen.detail, probeMs: chosen.probeMs };
    /** Said on the app's terminal under `--verbose` (src-tauri/src/windows.rs). */
    const report = (openMs: number | null) =>
      void invoke("host_chosen", { on: chosen.on ?? "none", why: chosen.why, probeMs: chosen.probeMs, openMs }).catch(() => {});
    if (!chosen.host) {
      report(null);
      say("eznote has no host for these notes", chosen.detail, chosen.actions);
      return;
    }
    workspaceHost.replaceChildren();

    // The notes folder as a vault: its link index is built once here and
    // kept current by every write through `vault.fs` and by the folder's
    // watch (edits from other apps). Opened over the host's own files,
    // and given to the editor as that host's view: the vault's services
    // (search, links, versions) are then the host's too.
    const handle = await localHandle();
    const opening = performance.now();
    // (Made inside `overHost`, from the files it is handed: the vault
    // cannot be opened over any others by a slip.)
    let notesVault!: Vault;
    const host = overHost(chosen.host, (files) => (notesVault = new Vault(files, { identity: handle })).fs);
    await notesVault.ready;
    report(performance.now() - opening);
    vault = notesVault;
    fs = notesVault.fs;

    // The note the command line named, else the most recent one, else a
    // fresh scratch (not written when read-only: the tab shows it empty).
    const filepath = launch.note ?? (await latestNotePath(fs)) ?? newScratchPath();
    if (writable && !(await fs.exists(filepath))) await fs.writeFile(filepath, "");

    const notes = fs;
    const shared = notesVault;
    workspace = createWorkspace({
      element: workspaceHost,
      // The top panes' heads are the window's title bar (m8 D2, as the
      // demo's): `window-chrome.tsx` lays the lights' room and the menu's
      // button over their insets.
      chrome: "window",
      open: filepath,
      // A native window: ⌘T, ⌘W, ⌘⇧] and ⌘⇧[ reach the page here.
      keys: "native",
      // Where the tabs were when the window was last used (the vault's
      // `layout.tabs`, read a moment after the first frame): drawn so
      // from the start, as the theme is from its own copy.
      tabsPlacement: localStorage.getItem("eznote-tabs") === "side" ? "side" : "top",
      editor: () => ({
        // `--read-only`: the notes are shown, not edited, and nothing is
        // written to them (no autosave, no ids given, no version log, no
        // stand-in files, no shells). The vault's own state may still be
        // (link previews' cache, under .vault/state/).
        editable: writable,
        // The files, the terminals and the model: the one host's.
        host,
        fs: { autoSave: writable },
        // Each pane's file search stands in its head, as its tabs (the
        // workspace mounts it there).
        toolbar: { fs: notes },
        // Wikilinks resolve against the vault; backlinks show under the note,
        // and a rename from the toolbar rewrites every link to the note. The
        // toolbar (⌘P) searches the vault's index: names and what notes say.
        links: { resolver: shared.links, index: shared.links },
        search: shared.search,
        files: shared.files,
        // Saves name the version they were made on; a note changed underneath
        // (by an agent, in Finder) keeps the losing edits as a conflict copy.
        // Not read-only: the log writes the version a note was opened on.
        versions: writable ? shared.versions : undefined,
        // Every note carries a stable id (RFC §3), given on first open.
        frontMatter: writable ? { assignId: () => newNoteId() } : {},
        // An unnamed \`\`\`ts fence gets a hidden stand-in file beside the note,
        // so its language services work. The TypeScript server starts when a
        // fence is first focused, not when one is drawn: it is a worker of
        // 100 MB and more (a process of its own in WebKit), and most notes
        // are read, not edited (docs/agent-2026-10-26/m4-eznote.md, item 1).
        codeblock: { standIns: writable, languageServer: "focus" },
        // The notes folder as a tree, and the note's outline, in the editor's
        // left column, the side panel (the button at the bar's start, or
        // ⌘⌥B, hides it).
        fileTree: {},
        sidebar: {},
        // Comments are documents written as the local user; reactions are
        // the user's state in the vault.
        comments: { author: handle, index: shared.comments, reactions: shared.reactions },
        // Link previews: the Rust side fetches the page (src-tauri/src/link_preview);
        // the editor caches the answer in the vault, under the user's state.
        // `invoke` cannot be cancelled: the editor stops waiting when the
        // signal fires, and the command gives up by its own timeout.
        linkPreview: {
          fetch: (url) => invoke<LinkPreviewData | null>("link_preview", { url }),
        },
        onUpdate: () => {},
      }),
    });
    editor = workspace.focused().editor;
    workspace.subscribe((event) => {
      // The copy the next launch draws from (`tabsPlacement` above).
      if (event.type === "tabs") localStorage.setItem("eznote-tabs", event.placement);
      if (event.type === "focus") editor = event.pane.editor;
      // The focused pane showing another tab: that tab's editor.
      if (event.type === "show" && workspace?.focused() === event.pane) editor = event.editor;
      (window as unknown as { editor?: MarkdownEditor }).editor = editor ?? undefined;
    });
    // Closing a window whose host did not take its words asks first
    // (the editor's own question). The first window is only hidden when
    // closed (src-tauri/src/lib.rs): nothing of it is lost, nothing asked.
    // With this listener the page is what closes the others, so it needs
    // `core:window:allow-destroy`.
    if (launch.label !== "main") {
      unlistenWindow.push(
        await win.onCloseRequested((event) => {
          if (!everyEditor().some((each) => lostWords(each))) return;
          event.preventDefault();
          void leaveSafely(everyEditor(), { proceed: () => void win.destroy().catch(() => {}), verb: "Close without them" });
        }),
      );
    }
    // The theme follows the settings from here on (the menu, the settings
    // page, the file edited by hand or by a sync; a new tab's editor),
    // and this install's stored theme goes into them once (lib/theme.ts).
    theme = followSettingsTheme(workspace, { apply: applyTheme, writable });
    // The chrome's design follows them too (the settings page, the
    // palette, the file): `data-borders` on the root, beside the theme's
    // attribute, and the copy above kept as the settings' mirror.
    const panes = workspace;
    stopBorders = followBorders(panes.settings, { key: BORDERS_KEY, loaded: () => !!panes.settings.current()?.config });
    for (const note of [...launch.more, ...opened]) openNote(note);
    // Expose for manual debugging / inspection.
    (window as unknown as { editor?: MarkdownEditor }).editor = editor;

    // Register the system-wide "new scratch pad" hotkey. Works whenever the
    // app is resident (the window hides instead of quitting on close), so the
    // hotkey can always summon it.
    // One window registers it (the first): a second registration of the
    // same keys fails. Not read-only: a scratch note is a write.
    if (launch.label !== "main" || !writable) return;
    try {
      await register(SCRATCH_SHORTCUT, async (event) => {
        // plugin-global-shortcut v2 fires for both press and release.
        if (event?.state && event.state !== "Pressed") return;
        const win = getCurrentWindow();
        await win.show();
        await win.unminimize();
        await win.setFocus();
        await newScratch();
      });
    } catch (e) {
      console.warn("[eznote] Failed to register global shortcut:", e);
    }
  });

  onCleanup(() => {
    theme?.stop();
    stopBorders?.();
    stopHandles?.();
    stopEdge?.();
    for (const stop of unlistenWindow.splice(0)) stop();
    unlisten?.();
    unregister(SCRATCH_SHORTCUT).catch(() => {});
    workspace?.destroy();
    workspace = null;
    editor = null;
    vault?.close();
    vault = null;
  });

  return (
    <div class="app" ref={app} classList={{ "is-mac": isMac() }}>
      {/* The title row: the top panes' heads (the workspace's), with the
          lights' room and the app's menu button laid over their insets. */}
      <TitleRow
        root={() => app}
        mac={isMac()}
        decorations={DECORATIONS}
        layout={layout()}
        maximized={maximized()}
        actions={actions}
        menu={{ workspace: () => workspace, about: ABOUT }}
      />
      {/* The panes take the whole window; each scrolls on its own, under
          its head of tabs. */}
      <div class="body workspace-host" ref={workspaceHost} />
    </div>
  );
}

export default App;
