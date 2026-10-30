import { useEffect, useRef, useState } from 'react';
import { createEditor, MarkdownEditor } from './lib/editor';
import { browserVfs } from '@joinezco/storage/browser';
import { memoryNetwork, memoryVfs, type Transport } from '@joinezco/storage';
import { Vault, type DeviceKey } from '@joinezco/vault';
import { liveOf } from './lib/editor/live/live';
import { shareOf } from './lib/editor/live/share';
import { liveByDefault } from './lib/editor/live/live';
import { persistenceOf } from './lib/editor/extensions/filesystem';
import { relayUrl, wsTransport } from './demo/ws';
import { IROH_NOT_BUILT, demoComments, demoDriver, keepShare, keptDevice, keptShare, openPeer, sharingMode, sharingOptions, storesBy } from './demo/sharing';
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
  const peerBodyRef = useRef<HTMLDivElement>(null);
  const peerToolbarRef = useRef<HTMLDivElement>(null);
  const peerRef = useRef<MarkdownEditor | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>('system');
  const themeModeRef = useRef<ThemeMode>('system');
  const size = useResizableWidth();
  const editorBodyRef = useRef<HTMLDivElement>(null);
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
    return new Vault(await browserVfs('codeblock', { snapshot: '/snapshot.bin' }), {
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
      if (cancelled || !editorBodyRef.current) return;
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
      if (!SHARING?.join && (localStorage.getItem(SEEDS_KEY) !== stamp || !(await fs.exists('test.md')))) {
        await fs.mkdir('comments/test', { recursive: true });
        for (const [path, content] of seeds) await fs.writeFile(path, content);
        localStorage.setItem(SEEDS_KEY, stamp);
      }
      if (cancelled) return;

      // With sharing, the page opens on the note that says how to try it;
      // joining, on nothing (the link opens its note).
      const filepath = SHARING?.join ? undefined : side ? 'sharing.md' : 'test.md';
      ed = createEditor({
        element: editorBodyRef.current,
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
          mount: () => toolbarMountRef.current,
          indicators: { mount: () => indicatorsMountRef.current },
          autoHide: false,
          className: 'mac-titlebar-search',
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
        settings: { instance: 'demo' },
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
        ...(side ? sharingOptions({ vault, device: side.device, transport: side.transport, store: storesBy(browserVfs, `share-${side.device.id.slice(0, 8)}-`), remember: (opened) => keepShare(sessionStorage, opened) }) : {}),
      });
      editorRef.current = ed;
      // The share this tab made, open before a reload: open again, and live
      // again by `live.auto` once its note is shown (what was held, the
      // peers' suggestions included, comes back from its sidecar).
      const kept = side && !SHARING?.join ? keptShare(sessionStorage) : null;
      if (kept && ed) {
        const opened = ed;
        // Live once the note is in the editor (its id names the session).
        const loaded = new Promise<void>((resolve) => {
          const off = persistenceOf(opened)?.subscribe((event) => {
            if (event.type !== 'load') return;
            off?.();
            resolve();
          });
        });
        // After the editor's extensions are made (Tiptap's `create`, a tick
        // after construction): the share's methods are installed then.
        const made = new Promise<void>((resolve) => (opened as unknown as { isInitialized?: boolean }).isInitialized ? resolve() : opened.on('create', () => resolve()));
        void made.then(() => shareOf(opened)!.reopen(kept.store, kept.link)).then(
          () => loaded.then(() => liveByDefault(opened)),
          (error) => {
            console.warn('The share open before the reload could not be opened again:', error);
            keepShare(sessionStorage, null);
          },
        );
      }
      // Expose for manual debugging / inspection in the dev preview.
      (window as unknown as { editor?: MarkdownEditor }).editor = ed;
      if (side) (window as unknown as { demo?: unknown }).demo = demoDriver(() => editorRef.current, () => peerRef.current);
    });

    return () => {
      cancelled = true;
      ed?.destroy();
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
    editorRef.current?.commands.setCodeblockTheme({ dark: isDark(themeMode) });
    peerRef.current?.commands.setCodeblockTheme({ dark: isDark(themeMode) });
    themeModeRef.current = themeMode;
  }, [themeMode]);

  return (
    <div className={`dev-page${size.held ? ' is-resizing' : ''}`}>
      <header className="dev-header">
        <div className="dev-title">
          <code>@joinezco/markdown-editor</code>
          <span className="dev-subtitle">live preview</span>
          {sharingStatus && <span className="dev-subtitle dev-sharing">sharing · {sharingStatus}</span>}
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
        <div className="mac-body">
          {/* The editor owns the row inside: its rail (the outline, the file
              tree), the block-action gutter, the note and the comments. */}
          <div className="mac-editor" ref={editorBodyRef} />
        </div>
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
