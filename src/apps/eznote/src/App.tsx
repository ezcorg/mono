import { For, createSignal, onCleanup, onMount } from "solid-js";
import { createWorkspace, type LinkPreviewData, type MarkdownEditor, type Workspace } from "@joinezco/markdown-editor";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { register, unregister } from "@tauri-apps/plugin-global-shortcut";
import {
  createTauriVfs,
  ensureNotesDir,
  latestNotePath,
  newScratchPath,
} from "./lib/tauri-vfs";
import { localHandle } from "./lib/identity";
import { tauriTerminal } from "./lib/terminal";
import { type VfsInterface } from "@joinezco/storage";
import { Vault, newNoteId } from "@joinezco/vault";
import "./App.css";

/** System-wide hotkey that summons the window and opens a fresh scratch note. */
const SCRATCH_SHORTCUT = "CommandOrControl+Alt+N";

type ThemeMode = "light" | "system" | "dark";

const THEME_OPTIONS: { mode: ThemeMode; glyph: string; label: string }[] = [
  { mode: "light", glyph: "☀", label: "Light" },
  { mode: "system", glyph: "◐", label: "System" },
  { mode: "dark", glyph: "☾", label: "Dark" },
];

/** Whether `mode` should render dark right now. */
function isDark(mode: ThemeMode): boolean {
  if (mode === "system") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return mode === "dark";
}

/** Light / system / dark segmented control for the titlebar. */
function ThemeToggle(props: {
  mode: ThemeMode;
  onChange: (mode: ThemeMode) => void;
}) {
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

function App() {
  let workspaceHost!: HTMLDivElement;
  // The panes: editors with tabs, split side by side or stacked, each its
  // own head of tabs (the markdown editor's workspace, with its defaults).
  let workspace: Workspace | null = null;
  /** The focused pane's editor. */
  let editor: MarkdownEditor | null = null;
  let fs: VfsInterface | null = null;
  let vault: Vault | null = null;

  const stored = (localStorage.getItem("eznote-theme") as ThemeMode | null) ?? "system";
  const [themeMode, setThemeMode] = createSignal<ThemeMode>(stored);

  /** Drive the editor's light/dark theme from a `data-theme` on the root
   *  element (the markdown-editor's CSS variables key off it; `system` removes
   *  it so the OS preference wins) and re-theme already-mounted codeblocks. */
  function applyTheme(mode: ThemeMode) {
    const root = document.documentElement;
    if (mode === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", mode);
    localStorage.setItem("eznote-theme", mode);
    for (const pane of workspace?.panes() ?? []) {
      try {
        pane.editor.commands.setCodeblockTheme({ dark: isDark(mode) });
      } catch {
        /* command only exists once codeblocks are present */
      }
    }
  }

  function changeTheme(mode: ThemeMode) {
    setThemeMode(mode);
    applyTheme(mode);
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
    applyTheme(themeMode());

    const base = await ensureNotesDir();
    // The notes folder as a vault: its link index is built once here and
    // kept current by every write through `vault.fs` and by the folder's
    // watch (edits from other apps).
    const handle = await localHandle();
    vault = await Vault.open(createTauriVfs(base), { identity: handle });
    fs = vault.fs;

    // Reopen the most recent note on launch, else start a fresh scratch.
    const filepath = (await latestNotePath(fs)) ?? newScratchPath();
    if (!(await fs.exists(filepath))) await fs.writeFile(filepath, "");

    const notes = fs;
    const shared = vault;
    workspace = createWorkspace({
      element: workspaceHost,
      open: filepath,
      // A native window: ⌘T, ⌘W, ⌘⇧] and ⌘⇧[ reach the page here.
      keys: "native",
      editor: () => ({
        fs: { fs: notes, autoSave: true },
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
        versions: shared.versions,
        // Every note carries a stable id (RFC §3), given on first open.
        frontMatter: { assignId: () => newNoteId() },
        // An unnamed \`\`\`ts fence gets a hidden stand-in file beside the note,
        // so its language services work.
        codeblock: { standIns: true },
        // ```terminal fences are live shells: the login shell in a PTY on
        // the Tauri side (src-tauri/src/terminal.rs), in the note's folder.
        terminal: tauriTerminal(base),
        // The notes folder as a tree, and the note's outline, in the editor's
        // left column (⌘⌥B folds it away).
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
      if (event.type === "focus") editor = event.pane.editor;
      if (event.type === "pane") applyTheme(themeMode());
      (window as unknown as { editor?: MarkdownEditor }).editor = editor ?? undefined;
    });
    applyTheme(themeMode());
    // Expose for manual debugging / inspection.
    (window as unknown as { editor?: MarkdownEditor }).editor = editor;

    // Register the system-wide "new scratch pad" hotkey. Works whenever the
    // app is resident (the window hides instead of quitting on close), so the
    // hotkey can always summon it.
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
    unregister(SCRATCH_SHORTCUT).catch(() => {});
    workspace?.destroy();
    workspace = null;
    editor = null;
    vault?.close();
    vault = null;
  });

  return (
    <div class="app">
      <div class="titlebar" data-tauri-drag-region>
        {/* Reserve room for the native macOS traffic lights (drawn by the OS
            over the webview via titleBarStyle: Overlay). */}
        <span class="titlebar-lights-spacer" data-tauri-drag-region aria-hidden="true" />
        <ThemeToggle mode={themeMode()} onChange={changeTheme} />
      </div>

      {/* The panes take all remaining vertical space; each scrolls on its
          own, under its head of tabs. */}
      <div class="body workspace-host" ref={workspaceHost} />
    </div>
  );
}

export default App;
