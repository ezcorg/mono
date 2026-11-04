import { useEffect, useRef, useState } from 'react';
import { createEditor, MarkdownEditor, type MarkdownEditorOptions } from './lib/editor';
import { createWorkspace, type Workspace } from './lib/workspace';
import { backendPreference, browserVfs, isBackendChoice, resolveBackend, setBackendPreference, vaultFileCount, type BackendChoice } from '@joinezco/storage/browser';
import { applyBatch, memoryNetwork, memoryVfs, type Transport } from '@joinezco/storage';
import { settingsOf } from './lib/editor/settings';
import { clearToolbarStatus, showToolbarStatus } from './lib/editor/extensions/toolbar';
import { Vault, type DeviceKey } from '@joinezco/vault';
import { liveOf } from './lib/editor/live/live';
import { testingOf } from './lib/editor/testing';
import { shareOf } from './lib/editor/live/share';
import { liveByDefault } from './lib/editor/live/live';
import { persistenceOf } from './lib/editor/extensions/filesystem';
import { relayUrl, wsTransport } from './demo/ws';
import { IROH_NOT_BUILT, demoComments, demoDriver, forgetShare, keepLiveChoice, keptDevice, keptShares, rememberShare, openPeer, sharingMode, sharingOptions, storesBy, timingOf } from './demo/sharing';
import '../fonts/source-serif-4.css'
import './App.css'
import { embedsNote, file, sharingNote } from './example';
import { enableComments } from './lib/editor/extensions/comments-feature';

// The comments work is off for every editor until it ships
// (comments-feature.ts); the demo shows it unless `?nocomments` is in its URL.
if (demoComments(window.location.search)) enableComments();

// ==============================================================================
// Sharing, when the URL asks for it (demo/sharing.ts)
// ==============================================================================
//
// `?peer` opens a second editor beside the first, joined to it in memory;
// `?iroh` puts the page's editors on iroh, so two windows sync; `?ws` on the
// dev server's relay, so two browser contexts on this machine sync without
// the internet; `?join` gives the page an empty vault to open a link in.
// Without any the page is the plain demo: no share option, no peer, no new
// command.
const SHARING = sharingMode(window.location.search);
// The live timing windows (`?timing=fast`: small, for the scenarios).
const TIMING = timingOf(window.location.search);
// ==============================================================================
// Tabs and splits (`?tabs`): the window holds a workspace (src/lib/workspace),
// panes of editors with tabs, in place of the one editor. The plain demo
// stays the single editor, the default every host gets; the header links
// one to the other. Not with sharing: a workspace's panes are not shared.
// ==============================================================================
const TABS = !SHARING && new URLSearchParams(window.location.search).has('tabs');

// ==============================================================================
// Where the browser keeps the vault (`?storage=`, `storage.backend`)
// ==============================================================================
//
// Storage picks IndexedDB in Firefox and the OPFS elsewhere (storage's
// `browser/backends.ts`). The reader's `storage.backend` setting lives in the
// vault, which cannot be read before the store holding it is chosen, so the
// demo writes a change of the setting through to storage's preference in
// localStorage, and the next open honours it. Nothing moves the vault: the
// switch is the README's recipe (Export vault, Clear vault, switch, reload,
// Import vault). `?storage=opfs|indexeddb|auto` overrides both for this load,
// for tests and for trying one store against the other.
const STORAGE_FLAG = new URLSearchParams(window.location.search).get('storage');
const STORAGE: BackendChoice | undefined = isBackendChoice(STORAGE_FLAG) ? STORAGE_FLAG : undefined;

/** One side of the sharing (the page's editor, or the peer): its device,
 *  how it is reached, and where its shares are kept. Made once per page
 *  load, so React's second mount in development finds the same transport
 *  (a memory network refuses an identity twice) and live mode's one reader
 *  per transport and channel holds across a peer pane closed and reopened. */
interface Side {
  device: DeviceKey;
  transport: Transport | undefined;
  /** What the header says of how this side is reached. */
  status: string;
}

const network = memoryNetwork();
const sides = new Map<string, Promise<Side>>();

/** The side kept under `name`. Each tab is its own device with `?iroh` or
 *  `?ws` (sessionStorage, so two tabs of this origin are two peers), and
 *  the page's own with the in-page peer alone (localStorage). */
function sideOf(name: 'ezco-demo-device' | 'ezco-demo-peer-device'): Promise<Side> {
  if (!sides.has(name)) {
    sides.set(name, (async () => {
      const device = keptDevice(SHARING?.iroh || SHARING?.ws ? sessionStorage : localStorage, name);
      if (SHARING?.ws) {
        try {
          const transport = await wsTransport(device, relayUrl(window.location));
          return { device, transport, status: `ws ${device.id.slice(0, 8)} via ${window.location.host}` };
        } catch (error) {
          // As with iroh: a share is still made, nothing replicates.
          console.warn('ws:', error);
          return { device, transport: undefined, status: `ws: ${(error as Error).message}` };
        }
      }
      if (!SHARING?.iroh) return { device, transport: network.transport(device.id), status: 'in-page peer' };
      try {
        // Vite fails this import when the package has no `dist/` at all.
        const { irohFor } = await import('./demo/iroh').catch((error) => {
          throw new Error(IROH_NOT_BUILT, { cause: error });
        });
        const transport = await irohFor(device);
        const relay = /;relay=(.*)$/.exec(transport.address)?.[1] ?? 'no relay';
        return { device, transport, status: `iroh ${device.id.slice(0, 8)} via ${relay.replace(/^https?:\/\//, '').replace(/\/$/, '')}` };
      } catch (error) {
        // A share is still made and its link shown; nothing replicates.
        console.warn('iroh:', error);
        return { device, transport: undefined, status: `iroh: ${(error as Error).message}` };
      }
    })());
  }
  return sides.get(name)!;
}

/** Where the window's width is kept between reloads. */
const WIDTH_KEY = 'ezco-demo-window-width';
const MIN_WIDTH = 480;

/** The window's width in the reader's hands: dragged by either edge
 *  (centred, so the other edge mirrors it), kept across reloads, and given
 *  back to the page's full width by a double-click on an edge. */
function useResizableWidth() {
  const [width, setWidth] = useState<number | null>(() => {
    const kept = Number(localStorage.getItem(WIDTH_KEY));
    return kept >= MIN_WIDTH ? kept : null;
  });
  const [held, setHeld] = useState<'left' | 'right' | null>(null);

  useEffect(() => {
    if (width === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(Math.round(width)));
  }, [width]);

  const grab = (side: 'left' | 'right') => (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    const window_ = target.parentElement!;
    const page = window_.parentElement!;
    const start = window_.getBoundingClientRect().width;
    const most = page.getBoundingClientRect().width;
    const x0 = e.clientX;
    target.setPointerCapture(e.pointerId);
    setHeld(side);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) * (side === 'right' ? 2 : -2);
      setWidth(Math.round(Math.max(MIN_WIDTH, Math.min(most, start + dx))));
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      setHeld(null);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
    e.preventDefault();
  };

  return { width, held, grab, reset: () => setWidth(null) };
}

/** A simulated macOS window — the editor renders inside it as the
 *  fullscreen input component. The library's file-search toolbar is
 *  mounted into the titlebar (in place of a window title) via
 *  `toolbarMountRef`. */
function MacWindow({
  toolbarMountRef,
  indicatorsMountRef,
  titlebarExtra,
  size,
  className,
  children,
}: {
  toolbarMountRef: React.Ref<HTMLDivElement>;
  indicatorsMountRef?: React.Ref<HTMLDivElement>;
  titlebarExtra?: React.ReactNode;
  size: ReturnType<typeof useResizableWidth>;
  className?: string;
  children: React.ReactNode;
}) {
  const edge = (side: 'left' | 'right') => (
    <div
      className={`mac-resize mac-resize--${side}${size.held === side ? ' is-held' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the window"
      title="Drag to resize; double-click for the full width"
      onPointerDown={size.grab(side)}
      onDoubleClick={size.reset}
    />
  );
  return (
    <div
      className={`mac-window${className ? ` ${className}` : ''}`}
      style={size.width === null ? undefined : ({ '--mac-window-width': `${size.width}px` } as React.CSSProperties)}
    >
      {edge('left')}
      {edge('right')}
      <div className="mac-titlebar">
        <span className="mac-lights" aria-hidden="true">
          <span className="mac-light mac-light--close" />
          <span className="mac-light mac-light--min" />
          <span className="mac-light mac-light--max" />
        </span>
        {/* The search toolbar mounts here (replacing the window title) —
            see the createEditor `toolbar.mount` below. */}
        <div className="mac-titlebar-toolbar" ref={toolbarMountRef} />
        {/* The editor's indicators (who else is here, whether the note is
            saved) stand beside the search, before the window's own
            controls: `toolbar.indicators.mount`. */}
        {indicatorsMountRef && <div className="mac-titlebar-indicators" ref={indicatorsMountRef} />}
        {titlebarExtra}
      </div>
      {children}
    </div>
  );
}

type ThemeMode = 'light' | 'dark' | 'system';

/** Resolve whether `mode` should render dark right now. */
function isDark(mode: ThemeMode): boolean {
  if (mode === 'system') {
    return typeof window !== 'undefined'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return mode === 'dark';
}

const THEME_OPTIONS: { mode: ThemeMode; glyph: string; label: string }[] = [
  { mode: 'light', glyph: '☀', label: 'Light' },
  { mode: 'system', glyph: '◐', label: 'System' },
  { mode: 'dark', glyph: '☾', label: 'Dark' },
];

/** A light / system / dark segmented control for the titlebar. */
function ThemeToggle({
  mode,
  onChange,
}: {
  mode: ThemeMode;
  onChange: (mode: ThemeMode) => void;
}) {
  return (
    <div className="theme-toggle" role="radiogroup" aria-label="Color theme">
      {THEME_OPTIONS.map(({ mode: m, glyph, label }) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          aria-label={label}
          title={label}
          className={mode === m ? 'is-active' : ''}
          onClick={() => onChange(m)}
        >
          <span aria-hidden="true">{glyph}</span>
        </button>
      ))}
    </div>
  );
}

// A small non-Markdown file the demo seeds into the VFS, to show that opening
// it renders as a single syntax-highlighted codeblock rather than parsed prose.
const exampleTs = `// example.ts — opened as a single syntax-highlighted codeblock,
// not parsed as Markdown. Edits autosave back to disk as raw .ts.
export interface Note {
  id: string;
  title: string;
  body: string;
}

export function wordCount(text: string): number {
  return text.split(/\\s+/).filter(Boolean).length;
}

const notes: Note[] = [];
`;

/** Where the demo notes which seeds it wrote last. */
const SEEDS_KEY = 'ezco-demo-seeds';
/** Set by Clear vault, taken away by Import vault: while set, the demo puts
 *  neither its snapshot nor its seed files into the vault as it opens, so a
 *  cleared vault (or the other store, switched to) stays empty for an
 *  import. */
const CLEARED_KEY = 'ezco-demo-cleared';

/** A store's name as a person reads it. */
const STORE_NAMES: Record<string, string> = { opfs: 'the OPFS', indexeddb: 'IndexedDB', memory: 'memory' };

/**
 * The reader's `storage.backend`, written through to storage's preference
 * when it *changes* (from the toolbar's settings, the file, another device):
 * what the settings say as they are first read is not a change, so a vault
 * opened in a store chosen otherwise (`?storage=`, a switch) never moves the
 * preference by being read. A change is said in the title bar, with the
 * recipe that takes the vault along (each store holds a vault of its own).
 *
 * An import is held apart: from before it writes anything (an import into
 * the OPFS lands file by file, the archive's settings first, naming the
 * store it was exported from) until it is done, nothing is written through;
 * then the setting and the preference are put to the store the vault is
 * in now (`where`), never read back from the preference.
 */
const keepStore = (() => {
  let editor: MarkdownEditor | null = null;
  let where: string | null = null;
  let seen: string | undefined;
  let held = false;
  const now = () => settingsOf(editor!)?.chosen('storage.backend') as string | undefined;
  /** What the setting means now: the reader's choice, else the host's
   *  default (the device's preference, or `?storage=`), so the settings
   *  mode shows the store a vault without a choice of its own is in. */
  const effective = () => settingsOf(editor!)?.get('storage.backend') as string | undefined;
  /** Beside the setting's row: the store in use, and the next one if a
   *  change is waiting for a reload. */
  const noteFor = (value: string | undefined) => {
    if (!where) return null;
    const to = resolveBackend(isBackendChoice(value) ? value : null);
    return to === where ? `in use: ${STORE_NAMES[where]}` : `in use: ${STORE_NAMES[where]}; ${STORE_NAMES[to]} after a reload`;
  };
  return {
    /** The store the vault was opened in, as `browserVfs` said. */
    openedIn(backend: string) {
      where = backend;
    },
    attach(ed: MarkdownEditor) {
      editor = ed;
      const settings = settingsOf(ed);
      if (!settings) return;
      settings.setHostDefault('storage.backend', STORAGE ?? backendPreference() ?? 'auto');
      settings.setHostNote('storage.backend', noteFor(effective()));
      void settings.ready.then(() => {
        seen = effective();
        settings.setHostNote('storage.backend', noteFor(seen));
        settings.subscribe(() => {
          const value = effective();
          if (held || value === seen) return;
          seen = value;
          const next = isBackendChoice(value) ? value : null;
          setBackendPreference(next);
          settings.setHostNote('storage.backend', noteFor(value));
          const to = resolveBackend(next);
          if (where && to !== where) {
            showToolbarStatus(ed, `The next reload opens ${STORE_NAMES[to]}, which holds a vault of its own: to take this one along, use Export vault and Clear vault now, then reload and use Import vault.`);
          }
        });
      });
      // A vault of the same name the other store holds (a switch made
      // without the recipe): said once, at open.
      if (where === 'opfs' || where === 'indexeddb') {
        const here = where;
        const other = here === 'opfs' ? 'indexeddb' : 'opfs';
        void vaultFileCount('codeblock', other).then((n) => {
          if (n > 0) showToolbarStatus(ed, `Your vault in ${STORE_NAMES[other]} has ${n} file${n === 1 ? '' : 's'}; this is ${STORE_NAMES[here]}'s. To open that one, set storage.backend to ${other} and reload; to bring it here, use Export vault there and Import vault here.`);
        }, () => {});
      }
    },
    importing() {
      held = true;
    },
    async imported(ok: boolean) {
      try {
        const settings = editor ? settingsOf(editor) : null;
        if (!ok || !settings || !where) return;
        await settings.config?.reload();
        if (resolveBackend(isBackendChoice(now()) ? (now() as BackendChoice) : null) !== where) {
          // In the scope whose file says it (the most specific that does),
          // so the line changes where it is and no file is added; else where
          // the chrome writes.
          const scopes = [...settings.scopes()].reverse();
          const owner = scopes.find((scope) => (settings.config?.at(scope) as { storage?: { backend?: unknown } } | undefined)?.storage?.backend !== undefined) ?? settings.chromeScope;
          await settings.set('storage.backend', where as BackendChoice, owner);
        }
        setBackendPreference(where as BackendChoice);
        seen = effective();
        settings.setHostNote('storage.backend', noteFor(seen));
      } finally {
        held = false;
      }
    },
  };
})();

/** A short hash of `text` (FNV-1a), to tell the seeds apart. */
function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${h.toString(16)}:${text.length}`;
}

function App() {
  const [markdownContent, setMarkdownContent] = useState('');
  // The peer pane (`?peer`, or the palette's "Open a peer pane").
  const [peerOpen, setPeerOpen] = useState(!!SHARING?.peer);
  const [sharingStatus, setSharingStatus] = useState<string | null>(null);
  // Which browser store the vault is in, said in the header.
  const [storeName, setStoreName] = useState<string | null>(null);
  const peerBodyRef = useRef<HTMLDivElement>(null);
  const peerToolbarRef = useRef<HTMLDivElement>(null);
  const peerRef = useRef<MarkdownEditor | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>('system');
  const themeModeRef = useRef<ThemeMode>('system');
  const size = useResizableWidth();
  const editorBodyRef = useRef<HTMLDivElement>(null);
  const workspaceElRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<Workspace | null>(null);
  const editorRef = useRef<MarkdownEditor | null>(null);
  const toolbarMountRef = useRef<HTMLDivElement>(null);
  const indicatorsMountRef = useRef<HTMLDivElement>(null);
  const peerIndicatorsRef = useRef<HTMLDivElement>(null);

  // The demo's files (the package's own source, as a snapshot) as a vault:
  // one index behind the palette's search, wikilinks, backlinks and renames.
  // Sharing, its log signs as the device: a share takes only signed versions.
  // With `?join`, an empty vault in memory instead (as the peer pane's):
  // what it holds comes by a share link, and the page pays no snapshot
  // restore (a minute or two in Firefox's OPFS).
  async function loadVault(device?: DeviceKey) {
    if (SHARING?.join) {
      return Vault.open(memoryVfs({}), { identity: 'guest', ...(device ? { versions: { signer: device.signer } } : {}) });
    }
    const t0 = performance.now();
    const cleared = localStorage.getItem(CLEARED_KEY) === '1';
    const store = await browserVfs('codeblock', { ...(cleared ? {} : { snapshot: '/snapshot.bin' }), backend: STORAGE ?? backendPreference() ?? 'auto' });
    // For the scenarios and anyone curious: which store, and how long the
    // open (the snapshot's restore included) took.
    keepStore.openedIn(store.backend);
    setStoreName(STORE_NAMES[store.backend] ?? store.backend);
    Object.assign(window as unknown as Record<string, unknown>, { storageBackend: store.backend, storageOpenMs: Math.round(performance.now() - t0) });
    console.info(`[demo] the vault is in ${store.backend} (opened in ${Math.round(performance.now() - t0)} ms)`);
    return new Vault(store, {
      identity: 'theo',
      ...(device ? { versions: { signer: device.signer } } : {}),
    });
  }

  // Create the editor once.
  useEffect(() => {
    let cancelled = false;
    let ed: MarkdownEditor | null = null;

    (async () => {
      const side = SHARING ? await sideOf('ezco-demo-device') : null;
      if (side) setSharingStatus(side.status);
      return { side, vault: await loadVault(side?.device) };
    })().then(async ({ side, vault }) => {
      if (cancelled || !(TABS ? workspaceElRef.current : editorBodyRef.current)) return;
      const { fs } = vault;
      // The demo's own files: the note, a comment on it (a document
      // referencing a passage of it) with a reply, and a non-Markdown file
      // the titlebar search can open (code files render as one codeblock,
      // and round-trip back to raw .ts on edit). Written once, and again
      // only when they change here (or are gone), so that edits made in the
      // demo stay across reloads, as the snapshot's do.
      const seeds: [string, string][] = [
        ['test.md', file],
        ['comments/test/alice 2026-09-23 10.05.md', '![[test#:~:text=travels%20with%20the%20file]]\n\nEven to tools that know nothing of comments: they show a quoted passage and a link.\n'],
        ['comments/test/theo 2026-09-23 10.06.md', '![[comments/test/alice 2026-09-23 10.05#:~:text=they%20show%20a%20quoted%20passage]]\n\nAnd the version log keeps its history.\n'],
        ['example.ts', exampleTs],
        // Video, audio, a PDF and providers' players (rich-embeds.ts).
        ['embeds.md', embedsNote],
        // How to try sharing (`?peer`, `?iroh`).
        ['sharing.md', sharingNote],
      ];
      // An empty vault to join in (`?join`) gets none of them.
      const stamp = hashOf(seeds.map(([path, content]) => `${path}\0${content}`).join('\n'));
      if (!SHARING?.join && localStorage.getItem(CLEARED_KEY) !== '1' && (localStorage.getItem(SEEDS_KEY) !== stamp || !(await fs.exists('test.md')))) {
        // One commit for the lot where the store has transactions.
        await applyBatch(fs, [{ op: 'mkdir', path: 'comments/test' }, ...seeds.map(([path, data]) => ({ op: 'write' as const, path, data }))]);
        localStorage.setItem(SEEDS_KEY, stamp);
      }
      if (cancelled) return;

      // With sharing, the page opens on the note that says how to try it;
      // joining, on nothing (the link opens its note).
      // A vault cleared (or the other store, empty) has no note to name.
      const wanted = SHARING?.join ? undefined : side ? 'sharing.md' : 'test.md';
      const filepath = wanted && (await fs.exists(wanted)) ? wanted : undefined;
      if (cancelled) return;
      // The editor's options, for the one editor or for every pane of the
      // workspace (`?tabs`), whose panes take their toolbar in their own
      // head rather than the title bar.
      const optionsFor = (inTitleBar: boolean): MarkdownEditorOptions => ({
        fs: { fs, filepath, autoSave: true },
        links: { resolver: vault.links, index: vault.links },
        search: vault.search,
        files: vault.files,
        // Mount the file-search toolbar into the window titlebar (in place of
        // a title) and keep it always visible there, instead of the default
        // floating auto-hiding pill. `.mac-titlebar-search` retheme lives in
        // App.css.
        toolbar: {
          filepath,
          ...(inTitleBar
            ? {
                mount: () => toolbarMountRef.current,
                indicators: { mount: () => indicatorsMountRef.current },
                className: 'mac-titlebar-search',
              }
            : {}),
          autoHide: false,
          // The join's give-up window small with `?timing=fast` (scenarios).
          ...(TIMING === 'fast' ? { joinTimeout: 2000 } : {}),
          // Export vault, Import vault, Clear vault in the Commands mode.
          vault: {
            name: 'ezco-demo-vault',
            cleared: () => localStorage.setItem(CLEARED_KEY, '1'),
            importing: () => keepStore.importing(),
            imported: async (ok) => {
              if (ok) localStorage.removeItem(CLEARED_KEY);
              await keepStore.imported(ok);
            },
          },
          // The palette's one demo command, with sharing: the peer pane.
          // (The editor's own sharing commands come with `share`.)
          ...(side
            ? {
                commands: [
                  {
                    title: 'Open a peer pane',
                    description: 'A second editor beside this one, with its own vault and device, to open a share link in',
                    command: () => setPeerOpen(true),
                  },
                ],
              }
            : {}),
        },
        // The vault's files and the document's outline, in the editor's own
        // column beside the note (the rail), so they sit against the text.
        // Beside the peer (`?peer`), the two panes are alike and the note
        // has their width: no rail.
        ...(SHARING?.peer ? {} : { fileTree: {}, sidebar: { title: 'Document' } }),
        // Unnamed fences get a stand-in file in the demo's own vault.
        codeblock: { standIns: true },
        // Threads in the note, and in other notes of the vault, in the margin.
        comments: { author: SHARING?.join ? 'guest' : 'theo', index: vault.comments, reactions: vault.reactions },
        // The reader's settings, as files in the demo's vault (`.settings/theo/`),
        // with a scope for this editor instance.
        // The vault is in the browser's storage, so `storage.backend` is
        // offered (and written through below).
        settings: { instance: 'demo', browserStorage: true },
        // Link previews through the dev server (link-preview-server.ts): a
        // page cannot fetch other origins, the server beside it can.
        linkPreview: {
          fetch: async (url, signal) => {
            const response = await fetch(`/__preview?url=${encodeURIComponent(url)}`, { signal });
            return response.ok ? response.json() : null;
          },
        },
        onUpdate: ({ editor }) => {
          setMarkdownContent((editor as MarkdownEditor).storage.markdown.getMarkdown());
        },
        ...(side ? sharingOptions({ vault, device: side.device, transport: side.transport, store: storesBy(browserVfs, `share-${side.device.id.slice(0, 8)}-`), remember: rememberShare(sessionStorage), timing: TIMING }) : {}),
      });
      if (TABS && workspaceElRef.current) {
        // Every pane an editor over the one vault; the page's `editor` the
        // focused pane's.
        const ws = createWorkspace({
          element: workspaceElRef.current,
          open: filepath ?? null,
          editor: () => optionsFor(false),
        });
        workspaceRef.current = ws;
        const adopt = (pane: { editor: MarkdownEditor }) => {
          testingOf(pane.editor)?.track('vault', vault.ready);
          pane.editor.commands.setCodeblockTheme({ dark: isDark(themeModeRef.current) });
        };
        ws.panes().forEach(adopt);
        ws.subscribe((event) => {
          if (event.type === 'pane') adopt(event.pane);
          if (event.type === 'focus') {
            editorRef.current = event.pane.editor;
            (window as unknown as { editor?: MarkdownEditor }).editor = event.pane.editor;
          }
        });
        ed = ws.focused().editor;
        (window as unknown as { workspace?: Workspace }).workspace = ws;
      } else ed = createEditor({ element: editorBodyRef.current, ...optionsFor(true) });
      editorRef.current = ed;
      // The vault indexes in the background; what lands then (the comments
      // panel, once the index is read) moves the note: a test waits for it
      // (the editor's test surface, `testing.ts`).
      if (!TABS) testingOf(ed)?.track('vault', vault.ready);
      keepStore.attach(ed);
      // The shares this tab made or joined, open before a reload (a share
      // per note: several), open again in the order they were opened, and
      // live again by `live.auto` where the person had not stopped (what
      // was held, the peers' suggestions included, comes back from each
      // sidecar). A joined one is joined again by its link (its store kept
      // its files; a `?join` page's own vault is in memory and empty
      // again, but the share's store is the browser's), so the last joined
      // is the note shown; when one fails, the field says so and the
      // others still open.
      const kept = side ? keptShares(sessionStorage) : [];
      // What the person chose about live editing on each kept share, kept
      // with it; a reload goes live again only where it was.
      if (side && ed) keepLiveChoice(ed, sessionStorage);
      if (kept.length && ed) {
        const opened = ed;
        // After the editor's extensions are made (Tiptap's `create`, a tick
        // after construction): the share's methods are installed then.
        const made = new Promise<void>((resolve) => (opened as unknown as { isInitialized?: boolean }).isInitialized ? resolve() : opened.on('create', () => resolve()));
        // A host's note of a kept share, shown (now or later), goes live
        // as it was: a share made here is reopened without its note, and
        // only the note shown at load went live before (m4: the second
        // share's note, opened after the reload, stayed not live).
        const liveOnLoad = new Set(kept.filter((entry) => !entry.joined && entry.live !== false).map((entry) => entry.store));
        const goLiveIfKept = () => {
          const state = shareOf(opened)?.state;
          const live = liveOf(opened);
          if (!state || !live || live.live || !live.mayGoLive()) return;
          const entry = keptShares(sessionStorage).find((each) => !each.joined && each.link === state.link);
          if (!entry || !liveOnLoad.has(entry.store)) return;
          liveOnLoad.delete(entry.store);
          void liveByDefault(opened);
        };
        persistenceOf(opened)?.subscribe((event) => {
          if (event.type === 'load') goLiveIfKept();
        });
        void made.then(async () => {
          for (const entry of kept) {
            try {
              if (entry.joined && entry.link) {
                showToolbarStatus(opened, 'Joining the share open before the reload…');
                await shareOf(opened)!.open(entry.link);
                clearToolbarStatus(opened);
                if (entry.live === false) continue;
                const error = await liveByDefault(opened);
                if (error) showToolbarStatus(opened, `Opened again, not live: ${error.message}`);
              } else {
                await shareOf(opened)!.reopen(entry.store, entry.link);
              }
            } catch (error) {
              console.warn('A share open before the reload could not be opened again:', error);
              forgetShare(sessionStorage, entry.store);
              if (entry.joined) showToolbarStatus(opened, `The share open before the reload was not opened again: ${String((error as Error)?.message ?? error)}`);
            }
          }
          // The host's note shown at load (its load may have come first).
          if (persistenceOf(opened)?.options.filepath) goLiveIfKept();
        });
      }
      // Expose for manual debugging / inspection in the dev preview.
      (window as unknown as { editor?: MarkdownEditor }).editor = ed;
      if (side) (window as unknown as { demo?: unknown }).demo = demoDriver(() => editorRef.current, () => peerRef.current);
    });

    return () => {
      cancelled = true;
      if (workspaceRef.current) workspaceRef.current.destroy();
      else ed?.destroy();
      workspaceRef.current = null;
      editorRef.current = null;
    };
  }, []);

  // The peer pane's editor: made when the pane opens, gone when it closes
  // (its device and transport stay for the page: `sideOf`).
  useEffect(() => {
    if (!SHARING || !peerOpen) return;
    let cancelled = false;
    let ed: MarkdownEditor | null = null;
    sideOf('ezco-demo-peer-device').then(async (side) => {
      if (cancelled || !peerBodyRef.current) return;
      const made = await openPeer({
        element: peerBodyRef.current,
        device: side.device,
        transport: side.transport,
        store: storesBy(browserVfs, `share-peer-${side.device.id.slice(0, 8)}-`),
        toolbarMount: () => peerToolbarRef.current,
        indicatorsMount: () => peerIndicatorsRef.current,
        timing: TIMING,
      });
      if (cancelled) {
        made.editor.destroy();
        return;
      }
      ed = made.editor;
      peerRef.current = ed;
      ed.commands.setCodeblockTheme({ dark: isDark(themeModeRef.current) });
      (window as unknown as { peer?: MarkdownEditor }).peer = ed;
    });
    return () => {
      cancelled = true;
      if (ed) {
        liveOf(ed)?.session?.destroy();
        shareOf(ed)?.close();
        ed.destroy();
      }
      peerRef.current = null;
    };
  }, [peerOpen]);

  // Drive the editor's light/dark theme from the titlebar toggle. A
  // `data-theme` on the root element flips the markdown-editor's CSS
  // variables and is read by embedded codeblocks; `system` removes it so the
  // OS `prefers-color-scheme` wins (and the codeblocks' own OS listener keeps
  // them in step). `setCodeblockTheme` re-themes already-mounted codeblocks.
  useEffect(() => {
    const root = document.documentElement;
    if (themeMode === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', themeMode);
    if (workspaceRef.current) for (const pane of workspaceRef.current.panes()) pane.editor.commands.setCodeblockTheme({ dark: isDark(themeMode) });
    else editorRef.current?.commands.setCodeblockTheme({ dark: isDark(themeMode) });
    peerRef.current?.commands.setCodeblockTheme({ dark: isDark(themeMode) });
    themeModeRef.current = themeMode;
  }, [themeMode]);

  return (
    <div className={`dev-page${size.held ? ' is-resizing' : ''}`}>
      <header className="dev-header">
        <div className="dev-title">
          <code>@joinezco/markdown-editor</code>
          <span className="dev-subtitle">live preview</span>
          {storeName && <span className="dev-subtitle dev-sharing">vault in {storeName}</span>}
          {sharingStatus && <span className="dev-subtitle dev-sharing">sharing · {sharingStatus}</span>}
          {!SHARING && (
            <a className="dev-subtitle dev-mode" href={TABS ? '?' : '?tabs'} title={TABS ? 'The single editor, as a host gets it by default' : 'Panes of editors with tabs (⌥⌘T a tab, ⌘\\ a split right, ⇧⌘\\ a split down)'}>
              {TABS ? 'single editor' : 'tabs and splits'}
            </a>
          )}
        </div>
      </header>

      <div className={peerOpen ? 'dev-panes' : 'dev-single'}>
      <MacWindow
        toolbarMountRef={toolbarMountRef}
        indicatorsMountRef={indicatorsMountRef}
        titlebarExtra={<ThemeToggle mode={themeMode} onChange={setThemeMode} />}
        size={size}
      >
        {/* .mac-body is the scroll container with a left gutter; the editor
            mounts into the inset .mac-editor so the block-action indicator
            (which sits to the left of the editor element) has room. The
            search toolbar lives up in the titlebar (see MacWindow). */}
        {TABS ? (
          // The workspace's panes, each with its own head of tabs.
          <div className="mac-workspace" ref={workspaceElRef} />
        ) : (
          <div className="mac-body">
            {/* The editor owns the row inside: its rail (the outline, the file
                tree), the block-action gutter, the note and the comments. */}
            <div className="mac-editor" ref={editorBodyRef} />
          </div>
        )}
      </MacWindow>

      {/* The peer: another vault, device and editor on the same page, to
          open the left one's share link in ("Open share link…"). */}
      {peerOpen && (
        <MacWindow
          className="mac-window--peer"
          toolbarMountRef={peerToolbarRef}
          indicatorsMountRef={peerIndicatorsRef}
          titlebarExtra={
            <button type="button" className="dev-peer-close" aria-label="Close the peer pane" title="Close the peer pane" onClick={() => setPeerOpen(false)}>
              Peer ×
            </button>
          }
          size={size}
        >
          <div className="mac-body">
            <div className="mac-editor" ref={peerBodyRef} />
          </div>
        </MacWindow>
      )}
      </div>

      <details className="dev-output">
        <summary>Live Markdown output</summary>
        <pre>{markdownContent}</pre>
      </details>
    </div>
  );
}

export default App;
