// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { createEditor, MarkdownEditor, mountStyles, showVaultProgress, type MarkdownEditorOptions } from './lib/editor';
import { createWorkspace, type Workspace } from './lib/workspace';
import { createAppMenu } from './lib/editor/ui/app-menu';
import { applyBorders, followBorders, storedBorders } from './lib/editor/ui/borders';
import packageInfo from '../package.json';
import { backendPreference, browserVfs, isBackendChoice, resolveBackend, setBackendPreference, vaultFileCount, type BackendChoice } from '@joinezco/storage/browser';
import { applyBatch, deferredVfs, memoryNetwork, memoryVfs, type RestoreProgress, type Transport } from '@joinezco/storage';
import { settingsOf } from './lib/editor/settings';
import { clearToolbarStatus, showToolbarStatus } from './lib/editor/extensions/toolbar';
import { Vault, type DeviceKey } from '@joinezco/vault';
import { chooseHost, DEFAULT_WS, hostScreen, isLoopbackWs, memoryChoice, pageLink, platformHost, storedChoice } from '@joinezco/icanhaz-sdk';
import { leaveSafely, lostWords, overHost, type EditorHost } from './lib/editor/host';
import { setLanguageServerStopDelay } from '@joinezco/codeblock';
import { liveOf } from './lib/editor/live/live';
import { testingOf } from './lib/editor/testing';
import { shareOf } from './lib/editor/live/share';
import { liveByDefault } from './lib/editor/live/live';
import { persistenceOf } from './lib/editor/extensions/filesystem';
import { relayUrl, wsTransport } from './demo/ws';
import { IROH_NOT_BUILT, demoComments, demoDriver, demoMode, forgetShare, keepLiveChoice, keptDevice, keptShares, rememberShare, openPeer, sharesInTabs, sharingOptions, storesBy, tabsLink, timingOf } from './demo/sharing';
import '../fonts/source-serif-4.css'
import './App.css'
import { embedsNote, file, sharingNote } from './example';
import { enableComments } from './lib/editor/extensions/comments-feature';
import { standInShell } from './demo/shell';

// The comments work is off for every editor until it ships
// (comments-feature.ts); the demo shows it unless `?nocomments` is in its URL.
if (demoComments(window.location.search)) enableComments();

// ==============================================================================
// What the page is (demo/sharing.ts, `demoMode`)
// ==============================================================================
//
// The plain page is a workspace whose editors share (mission 10, item 5: the
// maintainer asked for "peer support, and tabs and splits" by default): on
// the page's network in memory, with the palette's sharing commands and
// "Open a peer pane", and no peer pane open until asked for. `?nopeer` is
// the page with no share option, no peer, no command and no device key;
// `?notabs` the single editor; both, the page as it was before.
//
// `?peer` opens a second editor beside the first, joined to it in memory
// (`?peer=N`: N editors, in a room), each a single editor; `?iroh` puts the
// page's editors on iroh, so two windows sync; `?ws` on the dev server's
// relay, so two browser contexts on this machine sync without the internet;
// `?join` gives the page an empty vault to open a link in.
const MODE = demoMode(window.location.search);
const SHARING = MODE.sharing;
// The live timing windows (`?timing=fast`: small, for the scenarios).
const TIMING = timingOf(window.location.search);
// The TypeScript server outlives its last fence by codeblock's stop delay
// (5 s); the scenarios' pages wait half a second (still a delay: a fence
// re-drawn keeps its server there too).
if (TIMING === 'fast') setLanguageServerStopDelay(500);
// ==============================================================================
// Tabs and splits: the window holds a workspace (src/lib/workspace), panes
// of editors with tabs, in place of the one editor, unless the URL says
// `?notabs` (the single editor, the default every host gets) or asks for
// the pages that are single editors by what they are for (`?peer`, several
// side by side; `?join`). The header links one to the other. Every tab's
// editor shares, over the one device and transport: what that means, and
// what it does not make right, is `sharesInTabs` (demo/sharing.ts).
// ==============================================================================
const TABS = MODE.tabs;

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
/** `?noshell`: terminal blocks get no shell (demo/shell.ts is the default). */
const NO_SHELL = new URLSearchParams(window.location.search).has('noshell');
const STORAGE: BackendChoice | undefined = isBackendChoice(STORAGE_FLAG) ? STORAGE_FLAG : undefined;

/** A store beside the vault (a share's), in the storage the vault is in. */
const openStore = (name: string) => browserVfs(name, { backend: STORAGE ?? backendPreference() ?? 'auto' });

// ==============================================================================
// Which host the demo is on (`?host=`, the host line's menu)
// ==============================================================================
//
// One host gives the files, the terminals and the model (lib/editor/host.ts;
// docs/agent-2026-11-13/sdk.md). The demo's own is this browser: its vault
// in the browser's storage, no terminal, no model. The other is an icanhaz
// daemon on this computer (the tray), whose files the page then shows
// instead, asked for at its tray.
//
// This browser is the default, and stays so until a person presses: a page
// does not open a socket to its visitor's machine unasked. `?host=icanhaz`
// (with `&ws=` for another loopback address) only brings up the question;
// the press on "Connect" is what is remembered, for this origin. The host
// line's menu (the app's menu, the settings page) asks the same way and
// goes back. `?host=browser` is this browser for one load.
const HOST_KEY = 'ezco-demo-host';
const HOST_FLAG = new URLSearchParams(window.location.search).get('host');
const WS_FLAG = new URLSearchParams(window.location.search).get('ws');
/** The choice of a daemon, made once for the page (see its use). */
let daemonChoice: ReturnType<typeof chooseHost> | null = null;
/** The page's address without the host's parameters (after a press). */
function withoutHostFlags(): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('host');
  url.searchParams.delete('ws');
  return url.toString();
}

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
function sideOf(name: string): Promise<Side> {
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
  startMountRef,
  indicatorsMountRef,
  titlebarExtra,
  size,
  className,
  children,
}: {
  toolbarMountRef: React.Ref<HTMLDivElement>;
  startMountRef?: React.Ref<HTMLDivElement>;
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
        {/* What stands at the chrome's start (the side panel's button):
            after the lights, at the bar's start, not beside the centred
            field (`toolbar.start.mount`). */}
        {startMountRef && <div className="mac-titlebar-start" ref={startMountRef} />}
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

// ==============================================================================
// Several peers in one window (`?peer=N`)
// ==============================================================================
//
// `?peer` puts one peer beside the page's editor, for the sharing note's
// walkthrough by hand; `?peer=3` puts two (`?peer=N`: N editors in all, at
// most `MOST_EDITORS`), each a device of its own with its own vault, store
// and transport on the page's memory network, each in a window of its own
// with its title bar and status. The windows wrap as the page narrows
// (App.css: three across at 1400, two and one at 1000). With a count the
// page makes the room for the person: the page's editor shares its note
// for editing, every peer opens the link in turn, and all go live.

/** The device a peer pane is kept under: the first peer's as before
 *  (`?peer`), the others' numbered. */
const peerDeviceName = (index: number) => (index === 1 ? 'ezco-demo-peer-device' : `ezco-demo-peer-device-${index}`);

/** After Tiptap's `create`, when the share's methods are installed. */
const made = (editor: MarkdownEditor) =>
  new Promise<void>((resolve) => ((editor as unknown as { isInitialized?: boolean }).isInitialized ? resolve() : editor.on('create', () => resolve())));

/** The room `?peer=N` makes, once per page: told of the host (and when its
 *  note has loaded) and of each peer as they are made, it starts when all
 *  are there. A pane closed before then is forgotten. */
const room = (() => {
  let host: { editor: MarkdownEditor; loaded: Promise<void> } | null = null;
  const peers = new Map<number, MarkdownEditor>();
  let started = false;
  const start = async (sharer: MarkdownEditor, loaded: Promise<void>, joiners: MarkdownEditor[]) => {
    await Promise.all([made(sharer), loaded, ...joiners.map(made)]);
    try {
      const link = await shareOf(sharer)!.make({ scope: 'note', rights: 'edit' });
      // Live from the start, as the share dialog makes it.
      const sharerLive = liveByDefault(sharer);
      // One at a time: each join is a sync of the share's log with the
      // sharer, and the second's starts once the first holds the note.
      for (const joiner of joiners) {
        await shareOf(joiner)!.open(link);
        const error = await liveByDefault(joiner);
        if (error) showToolbarStatus(joiner, `Joined, not live: ${error.message}`);
      }
      const error = await sharerLive;
      if (error) showToolbarStatus(sharer, `Shared, not live: ${error.message}`);
    } catch (error) {
      console.warn('The room was not made:', error);
      showToolbarStatus(sharer, `The room was not made: ${String((error as Error)?.message ?? error)}`);
    }
  };
  const maybeStart = () => {
    const wanted = (SHARING?.editors ?? 1) - 1;
    if (!SHARING?.room || started || !host || peers.size < wanted) return;
    started = true;
    void start(host.editor, host.loaded, [...peers.entries()].sort(([a], [b]) => a - b).map(([, editor]) => editor));
  };
  return {
    host(editor: MarkdownEditor, loaded: Promise<void>) {
      host = { editor, loaded };
      maybeStart();
    },
    peer(index: number, editor: MarkdownEditor) {
      peers.set(index, editor);
      maybeStart();
    },
    gone(index: number) {
      peers.delete(index);
    },
  };
})();

/** One peer's window: its editor made when the pane opens, gone when it
 *  closes (its device and transport stay for the page: `sideOf`). */
function PeerPane({
  index,
  label,
  size,
  dark,
  onMade,
  onGone,
  onClose,
}: {
  index: number;
  label: string;
  size: ReturnType<typeof useResizableWidth>;
  /** Whether the page is dark now, for the code blocks made. */
  dark: () => boolean;
  onMade: (index: number, editor: MarkdownEditor) => void;
  onGone: (index: number) => void;
  onClose: () => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const indicatorsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    let ed: MarkdownEditor | null = null;
    sideOf(peerDeviceName(index)).then(async (side) => {
      if (cancelled || !bodyRef.current) return;
      const opened = await openPeer({
        element: bodyRef.current,
        device: side.device,
        transport: side.transport,
        store: storesBy(openStore, `share-peer-${side.device.id.slice(0, 8)}-`),
        toolbarMount: () => toolbarRef.current,
        indicatorsMount: () => indicatorsRef.current,
        timing: TIMING,
      });
      if (cancelled) {
        opened.editor.destroy();
        return;
      }
      ed = opened.editor;
      ed.commands.setCodeblockTheme({ dark: dark() });
      onMade(index, ed);
    });
    return () => {
      cancelled = true;
      if (ed) {
        onGone(index);
        liveOf(ed)?.session?.destroy();
        shareOf(ed)?.close();
        ed.destroy();
      }
    };
    // The pane's editor is its index's for the pane's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);
  return (
    <MacWindow
      className="mac-window--peer"
      toolbarMountRef={toolbarRef}
      indicatorsMountRef={indicatorsRef}
      titlebarExtra={
        <button type="button" className="dev-peer-close" aria-label={`Close the ${label.toLowerCase()} pane`} title={`Close the ${label.toLowerCase()} pane`} onClick={onClose}>
          {label} ×
        </button>
      }
      size={size}
    >
      <div className="mac-body">
        <div className="mac-editor" ref={bodyRef} />
      </div>
    </MacWindow>
  );
}

/** The theme: a setting now (`appearance.theme`), which this host applies
 *  (the effect in `App`). The menu and the settings page write it. */
type ThemeMode = 'light' | 'dark' | 'auto';

/** Resolve whether `mode` should render dark right now. */
function isDark(mode: ThemeMode): boolean {
  if (mode === 'auto') {
    return typeof window !== 'undefined'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return mode === 'dark';
}

/** The app's menu at the title bar's end, where the theme switch stood:
 *  the library's own button and menu (`createAppMenu`), mounted here. It
 *  asks for the workspace and the editor at each opening, so it is made
 *  once, before either. */
function AppMenuButton({ workspace, editor }: { workspace: () => Workspace | null; editor: () => MarkdownEditor | null }) {
  const slot = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // (Words a person reads, not the package's name; the version is the
    // package's, read at build time.)
    const menu = createAppMenu({ workspace, editor, about: `Markdown editor demo ${packageInfo.version}` });
    slot.current?.appendChild(menu.element);
    return () => menu.destroy();
    // Made once: the getters read refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <span className="mac-titlebar-menu" ref={slot} />;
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
/** The page's copy of where the workspace's tabs are (`layout.tabs`), for
 *  the first frame of the next load. */
const TABS_PLACE_KEY = 'ezco-demo-tabs';
/** The page's copy of the chrome's design (`appearance.borders`), as the
 *  tabs' place has one: the settings are read after the first frame, and
 *  a borderless window must not open with lines and lose them. Applied
 *  here, as the module loads, before anything is drawn. */
const BORDERS_KEY = 'ezco-demo-borders';
applyBorders(storedBorders(BORDERS_KEY));
/** The page's copy of the theme (`appearance.theme`), for the same reason:
 *  a window left dark opened white and went dark about a third of a second
 *  later, when the settings were read (mission 11's final pass measured
 *  it). Applied here as the module loads; kept as the settings' mirror
 *  where they are read (`readTheme`, below). eznote has had such a copy
 *  since mission 10 (`src/lib/theme.ts` there). */
const THEME_KEY = 'ezco-demo-theme';
function storedThemeMode(): ThemeMode {
  try {
    const kept = localStorage.getItem(THEME_KEY);
    return kept === 'light' || kept === 'dark' ? kept : 'auto';
  } catch {
    // No storage (a sandboxed frame): the system's scheme.
    return 'auto';
  }
}
if (storedThemeMode() !== 'auto') document.documentElement.setAttribute('data-theme', storedThemeMode());
// The editor's sheet, mounted before any editor is made: what the page
// shows while there is none (the host's screen: "Show the files of
// icanhaz…?", "waiting for…") reads the theme's and the design's tokens
// from it, and without it fell back to system colours and a hairline of
// its own in a borderless window.
mountStyles();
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
  // The peer panes (`?peer`, `?peer=N`, or the palette's "Open a peer
  // pane"), by index from 1.
  const [peerPanes, setPeerPanes] = useState<number[]>(() => (SHARING?.peer ? Array.from({ length: SHARING.editors - 1 }, (_, i) => i + 1) : []));
  const [sharingStatus, setSharingStatus] = useState<string | null>(null);
  // Which browser store the vault is in, said in the header.
  const [storeName, setStoreName] = useState<string | null>(null);
  // The peers' editors by pane index; `window.peer` is the first's,
  // `window.peers` all of them, `window.editors` the page's and theirs.
  const peersRef = useRef(new Map<number, MarkdownEditor>());
  const peerList = () => [...peersRef.current.entries()].sort(([a], [b]) => a - b).map(([, editor]) => editor);
  const publishPeers = () => {
    const list = peerList();
    Object.assign(window as unknown as Record<string, unknown>, {
      peer: list[0],
      peers: list,
      editors: [editorRef.current, ...list].filter(Boolean),
    });
  };
  const [themeMode, setThemeMode] = useState<ThemeMode>(storedThemeMode);
  const themeModeRef = useRef<ThemeMode>(storedThemeMode());
  const size = useResizableWidth();
  const editorBodyRef = useRef<HTMLDivElement>(null);
  const workspaceElRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<Workspace | null>(null);
  const editorRef = useRef<MarkdownEditor | null>(null);
  const toolbarMountRef = useRef<HTMLDivElement>(null);
  const startMountRef = useRef<HTMLDivElement>(null);
  const indicatorsMountRef = useRef<HTMLDivElement>(null);

  // The demo's files (the package's own source, as a snapshot) as a vault:
  // one index behind the palette's search, wikilinks, backlinks and renames.
  // Sharing, its log signs as the device: a share takes only signed versions.
  // With `?join`, an empty vault in memory instead (as the peer pane's):
  // what it holds comes by a share link, and the page pays no snapshot
  // restore (a minute or two in Firefox's OPFS).
  //
  // The vault is made at once over a filesystem not open yet (storage's
  // `deferredVfs`), so the editor is made at once too and can say how the
  // first open's restore goes ("Preparing the vault… 120/240" in the title
  // bar: `showVaultProgress`, told by the store's worker as it writes);
  // everything the editor reads waits for the open, the seeds included.
  function openVault(device: DeviceKey | undefined, onProgress: (progress: RestoreProgress) => void): { vault: Vault; opened: Promise<void>; failed?: () => string | null } {
    const signing = device ? { versions: { signer: device.signer } } : {};
    if (SHARING?.join) {
      const vault = new Vault(memoryVfs({}), { identity: 'guest', ...signing });
      return { vault, opened: vault.ready };
    }
    const t0 = performance.now();
    const cleared = localStorage.getItem(CLEARED_KEY) === '1';
    let snapshotFailed: string | null = null;
    const opening = (async () => {
      const backend = STORAGE ?? backendPreference() ?? 'auto';
      // A snapshot that cannot be read is said in the title bar (in the
      // danger colour) and the vault opens without it: the restore ends.
      const store = await browserVfs('codeblock', { ...(cleared ? {} : { snapshot: '/snapshot.bin', onProgress }), backend }).catch((error) => {
        if (cleared) throw error;
        console.warn('[demo] the snapshot could not be read:', error);
        snapshotFailed = `The snapshot could not be read: ${String((error as Error)?.message ?? error)}`;
        return browserVfs('codeblock', { backend });
      });
      // For the scenarios and anyone curious: which store, and how long the
      // open (the snapshot's restore included) took.
      keepStore.openedIn(store.backend);
      setStoreName(STORE_NAMES[store.backend] ?? store.backend);
      Object.assign(window as unknown as Record<string, unknown>, { storageBackend: store.backend, storageOpenMs: Math.round(performance.now() - t0) });
      console.info(`[demo] the vault is in ${store.backend} (opened in ${Math.round(performance.now() - t0)} ms)`);
      // The demo's own files: the note, a comment on it (a document
      // referencing a passage of it) with a reply, and a non-Markdown file
      // the titlebar search can open (code files render as one codeblock,
      // and round-trip back to raw .ts on edit). Written once, and again
      // only when they change here (or are gone), so that edits made in the
      // demo stay across reloads, as the snapshot's do. Into the store
      // before the vault reads it: its first walk indexes them.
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
      const stamp = hashOf(seeds.map(([path, content]) => `${path}\0${content}`).join('\n'));
      if (!cleared && (localStorage.getItem(SEEDS_KEY) !== stamp || !(await store.exists('test.md')))) {
        // One commit for the lot where the store has transactions.
        await applyBatch(store, [{ op: 'mkdir', path: 'comments/test' }, ...seeds.map(([path, data]) => ({ op: 'write' as const, path, data }))]);
        localStorage.setItem(SEEDS_KEY, stamp);
      }
      return store;
    })();
    const vault = new Vault(deferredVfs(opening), { identity: 'theo', ...signing });
    return { vault, opened: opening.then(() => undefined), failed: () => snapshotFailed };
  }

  // Create the editor once.
  useEffect(() => {
    let cancelled = false;
    let ed: MarkdownEditor | null = null;
    // The restore's count, said to the editors there are (the one, or the
    // workspace's panes), and to the first once it is made.
    let restoring: RestoreProgress | null = null;
    // A snapshot that could not be read, said to the editor once it is made.
    let restoreFailed: { error: string } | null = null;
    const editorsNow = () => (workspaceRef.current ? workspaceRef.current.panes().flatMap((pane) => pane.editors()) : ed ? [ed] : []);
    const sayProgress = (progress: RestoreProgress | { error: string } | null) => {
      for (const editor of editorsNow()) showVaultProgress(editor, progress);
    };

    (async () => {
      // ---- The host, chosen once, before anything is opened.
      const kept = storedChoice(localStorage, HOST_KEY);
      const browserOnly = HOST_FLAG === 'browser' || !!SHARING?.join;
      const wantsDaemon = !browserOnly && (kept.get() === 'icanhaz' || HOST_FLAG === 'icanhaz');
      // Sharing is this browser's: its device key, its stores and the
      // log its saves go through are kept in the page. On a daemon's
      // files a save through that log did not say when it failed (seen:
      // the daemon killed, the note still "saved"), so the page on a
      // daemon is the plain one, whose saves are the host's and are said.
      // TODO: sharing over a daemon's files, once a failed write of the
      // share's log is the editor's to report.
      const side = SHARING && !wantsDaemon ? await sideOf('ezco-demo-device') : null;
      if (side) setSharingStatus(side.status);
      const place = TABS ? workspaceElRef.current : editorBodyRef.current;
      /** What stands where the editor would while there is no host. */
      const say = (title: string, detail: string, actions: { label: string; run(): void }[]) => place?.replaceChildren(hostScreen(title, detail, actions));
      const ws = localStorage.getItem(`${HOST_KEY}.ws`) ?? DEFAULT_WS;
      // `?host=icanhaz` with nothing chosen yet: ask, and connect only on
      // the press. The address a link named is shown before it is used,
      // and is used only if it is on this computer.
      if (HOST_FLAG === 'icanhaz' && kept.get() !== 'icanhaz') {
        const named = WS_FLAG ?? ws;
        const local = isLoopbackWs(named);
        say(
          'Show the files of icanhaz on this computer in this page?',
          local
            ? `The page will connect to ${named} and ask icanhaz there, at its tray, for its files (and for a model the first time writing help is used). It then shows those files instead of this browser's. The tray must first know this page: under Hosts, approve ${window.location.origin}; that approves whatever is served at this address, and any program on this computer that claims it. The daemon that answers is remembered once it has proved its key, and named on the host's line; from then on this page uses no other at that address.`
            : `${named} is not an address on this computer. A page connects to icanhaz on this computer only.`,
          [
            ...(local
              ? [
                  {
                    label: 'Connect to icanhaz',
                    run() {
                      kept.set('icanhaz');
                      kept.setRefused(null);
                      localStorage.setItem(`${HOST_KEY}.ws`, named);
                      // Met anew, by this press: whichever daemon
                      // proves itself there now is the one remembered.
                      localStorage.removeItem(`${HOST_KEY}.daemon`);
                      window.location.replace(withoutHostFlags());
                    },
                  },
                ]
              : []),
            { label: 'Stay in this browser', run: () => window.location.replace(withoutHostFlags()) },
          ],
        );
        return null;
      }
      let made: ReturnType<typeof openVault> | null = null;
      const choose = () => chooseHost({
        // This browser: the demo's own vault, opened as it always was.
        platform: () => {
          made = openVault(side?.device, (progress) => {
            if (cancelled) return;
            restoring = progress;
            sayProgress(progress);
          });
          return platformHost({
            label: 'This browser',
            detail: 'Notes in this browser’s storage',
            fs: made.vault.fs,
            // This browser's terminals: the demo's stand-in shell
            // (demo/shell.ts: a few built-in commands, in the page), so a
            // terminal's history can be tried here. The host's, like its
            // files: on a daemon the terminals are the daemon's or none.
            terminal: NO_SHELL ? undefined : standInShell(made.vault.fs),
          });
        },
        // The daemon first met at that address is remembered with the
        // choice, and only one that proves it is that daemon is used: a
        // program holding the port while the tray is down is not handed
        // the notes (`icanhaz-sdk/src/pin.ts`).
        daemon: pageLink({
          ws,
          pin: {
            get: () => localStorage.getItem(`${HOST_KEY}.daemon`),
            set: (identity) => localStorage.setItem(`${HOST_KEY}.daemon`, identity),
          },
        }),
        // A guest's page (a share link opened) is this browser's: its
        // vault is in memory, the link's note in it.
        choice: browserOnly ? memoryChoice('platform') : kept,
        fallback: 'platform',
        platformName: 'this browser',
        // What can still be saved is saved first; words the host did
        // not take are asked about before the page starts again.
        restart: () => void leaveSafely(editorsNow(), { proceed: () => window.location.reload(), verb: 'Start again without them' }),
        waiting: say,
        // A page's grants lapse (the tray's person chooses how long, an
        // hour unless changed; no approval is remembered); a terminal is
        // off unless turned on here, and then asked for as a sandboxed
        // shell, which icanhaz refuses until it has a sandbox.
        daemonOptions: {
          terminals: localStorage.getItem(`${HOST_KEY}.terminals`) === '1',
          // What a terminal block says meanwhile: the truth, and where
          // the switch is (the editor's own words there say how to link
          // a host, and this page is linked to one).
          noTerminals: 'Terminals are off for this page: turn them on in the menu at the row’s end.',
          lasting: 'for as long as you allow here, then asked again',
        },
      });
      // On the daemon the choice is made once for the page: React's
      // development mode runs this effect twice, and two choices would be
      // two questions at the tray for one page.
      const chosen = await (!browserOnly && kept.get() === 'icanhaz' ? (daemonChoice ??= choose()) : choose());
      Object.assign(window as unknown as Record<string, unknown>, { demoHost: { on: chosen.on, why: chosen.why, detail: chosen.detail } });
      // Leaving the page with words its host did not take: the browser's
      // own question (a page can ask no other at that moment).
      window.addEventListener('beforeunload', (event) => {
        if (editorsNow().some((each) => lostWords(each))) event.preventDefault();
      });
      if (!chosen.host) {
        say('This page has no host for its notes', chosen.detail, chosen.actions);
        return null;
      }
      if (cancelled) return null;
      place?.replaceChildren();
      const onDaemon = chosen.on === 'icanhaz';
      // On the daemon: a vault over its files (nothing seeded, nothing
      // restored: they are the daemon's), and its line's menu also turns
      // the page's terminals on and off.
      let host: EditorHost = chosen.host;
      if (onDaemon) {
        const signing = side?.device ? { versions: { signer: side.device.signer } } : {};
        // (Made inside `overHost`, from the files it is handed.)
        let daemonVault!: Vault;
        const own = overHost(chosen.host, (files) => (daemonVault = new Vault(files, { identity: 'theo', ...signing })).fs);
        made = { vault: daemonVault, opened: daemonVault.ready };
        const terminalsOn = localStorage.getItem(`${HOST_KEY}.terminals`) === '1';
        host = {
          ...own,
          actions: () => [
            ...(own.actions?.() ?? []),
            {
              label: terminalsOn ? 'Turn terminals off' : 'Turn terminals on (needs a sandboxed shell, which icanhaz does not have yet)',
              run() {
                localStorage.setItem(`${HOST_KEY}.terminals`, terminalsOn ? '0' : '1');
                window.location.reload();
              },
            },
          ],
        };
      }
      const { vault, opened, failed } = made!;
      // (A failed open is the editor's to say, by its reads failing.)
      void opened.catch(() => {}).finally(() => {
        restoring = null;
        const error = failed?.() ?? null;
        if (!cancelled) sayProgress(error ? { error } : null);
        if (error) restoreFailed = { error };
      });
      return { side, vault, opened, host, onDaemon };
    })().then(async (ready) => {
      // No host (the question is on screen, or the refusal): no editor.
      if (!ready) return;
      const { side, vault, opened, host, onDaemon } = ready;
      if (cancelled || !(TABS ? workspaceElRef.current : editorBodyRef.current)) return;
      const { fs } = vault;
      // With sharing, the page opens on the note that says how to try it;
      // joining, on nothing (the link opens its note).
      // A vault cleared (or the other store, empty) has no note to name: it
      // restores nothing, so it is asked once open; otherwise the seeds put
      // the note there before the editor's read of it is answered.
      // (Sharing by default opens on the demo's note as the page always
      // did; the walkthrough is still seeded, a search away.)
      const wanted = SHARING?.join ? undefined : MODE.asked ? 'sharing.md' : 'test.md';
      // On the daemon nothing was seeded: the note is asked for like a
      // cleared vault's, and is there or not.
      const cleared = onDaemon || localStorage.getItem(CLEARED_KEY) === '1';
      if (cleared) await opened;
      const filepath = wanted && (!cleared || (await fs.exists(wanted))) ? wanted : undefined;
      if (cancelled) return;
      // Where this page keeps its shares: one map of stores for every
      // editor it makes (a workspace makes one per tab, and two editors
      // must never open the same share's store twice).
      const shareStores = side ? storesBy(openStore, `share-${side.device.id.slice(0, 8)}-`) : null;
      // The editor's options, for the one editor or for every tab of the
      // workspace, whose panes take their toolbar in their own head rather
      // than the title bar.
      const optionsFor = (inTitleBar: boolean): MarkdownEditorOptions => ({
        // The one host: its files (through the vault), and on a daemon
        // its model and, turned on, its terminals. The editor refuses any
        // of those from elsewhere beside it.
        host,
        fs: { filepath, autoSave: true },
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
                start: { mount: () => startMountRef.current },
                indicators: { mount: () => indicatorsMountRef.current },
                className: 'mac-titlebar-search',
              }
            : {}),
          autoHide: false,
          // The join's give-up window small with `?timing=fast` (scenarios).
          ...(TIMING === 'fast' ? { joinTimeout: 2000 } : {}),
          // Export vault, Import vault, Clear vault in the Commands mode:
          // for this browser's own vault only. On a daemon they would act
          // on the daemon's whole tree (Clear would delete every file
          // under its root), which no demo command should.
          ...(onDaemon
            ? {}
            : {
                vault: {
            name: 'ezco-demo-vault',
            cleared: () => localStorage.setItem(CLEARED_KEY, '1'),
            importing: () => keepStore.importing(),
            imported: async (ok) => {
              if (ok) localStorage.removeItem(CLEARED_KEY);
              await keepStore.imported(ok);
            },
                },
              }),
          // The palette's one demo command, with sharing: the peer pane.
          // (The editor's own sharing commands come with `share`.)
          ...(side
            ? {
                commands: [
                  {
                    title: 'Open a peer pane',
                    description: 'A second editor beside this one, with its own vault and device, to open a share link in',
                    command: () => setPeerPanes((open) => (open.length ? open : [1])),
                  },
                ],
              }
            : {}),
        },
        // The vault's files and the document's outline, in the editor's own
        // column beside the note (the rail), so they sit against the text.
        // Beside the peer (`?peer`), the two panes are alike and the note
        // has their width: no rail.
        ...(SHARING?.peer ? {} : { fileTree: {}, sidebar: {} }),
        // The note's history beside it (⌥⌘Y): the vault's version log, read
        // for it (the loads and saves go through the log only with sharing).
        // With `?timing=fast` (the scenarios) every save or change is an
        // entry of its own: they wait for state, not out a five-minute gap.
        history: { versions: vault.versions, ...(TIMING === 'fast' ? { gap: 0 } : {}) },
        // Unnamed fences get a stand-in file in the demo's own vault.
        codeblock: { standIns: true },
        // Threads in the note, and in other notes of the vault, in the margin.
        comments: { author: SHARING?.join ? 'guest' : 'theo', index: vault.comments, reactions: vault.reactions },
        // The reader's settings, as files in the demo's vault (`.settings/theo/`),
        // with a scope for this editor instance.
        // The vault is in the browser's storage, so `storage.backend` is
        // offered (and written through below).
        // (Not on a daemon: the vault is not in the browser's storage then.)
        settings: { instance: 'demo', browserStorage: !onDaemon },
        // Link previews through the dev server (link-preview-server.ts): a
        // page cannot fetch other origins, the server beside it can.
        linkPreview: {
          fetch: async (url, signal) => {
            const response = await fetch(`/__preview?url=${encodeURIComponent(url)}`, { signal });
            // A failure, not "no preview": that answer would be kept a day.
            if (!response.ok) throw new Error(`the preview failed (${response.status})`);
            return response.json();
          },
        },
        onUpdate: ({ editor }) => {
          setMarkdownContent((editor as MarkdownEditor).storage.markdown.getMarkdown());
        },
        ...(side && shareStores ? sharingOptions({ vault, device: side.device, transport: side.transport, store: shareStores, ...(SHARING?.room ? {} : { remember: rememberShare(sessionStorage) }), timing: TIMING }) : {}),
      });
      if (TABS && workspaceElRef.current) {
        // Every pane an editor over the one vault; the page's `editor` the
        // focused pane's.
        const ws = createWorkspace({
          element: workspaceElRef.current,
          // The top panes' heads are the window's title bar (App.css sets
          // the room the lights and the theme switch keep).
          chrome: 'window',
          open: filepath ?? null,
          // Where the tabs were left (`layout.tabs`, in the vault, read a
          // moment after the first frame): the page's own copy, so the
          // window opens as it was instead of moving its tabs.
          tabsPlacement: localStorage.getItem(TABS_PLACE_KEY) === 'side' ? 'side' : 'top',
          editor: () => optionsFor(false),
        });
        workspaceRef.current = ws;
        // Sharing across the tabs: a share is one tab's and follows its
        // note; one live editor per note (demo/sharing.ts).
        const tabsSharing = side
          ? sharesInTabs({
              storage: sessionStorage,
              editors: () => ws.panes().flatMap((pane) => pane.editors()),
              openTab: (path) => {
                if (path) ws.open(path, { newTab: true });
                else ws.newTab();
                return ws.focused().editor;
              },
            })
          : null;
        // Every tab's editor (a pane keeps one per tab), as it is made.
        const adopt = (editor: MarkdownEditor) => {
          testingOf(editor)?.track('vault', vault.ready);
          editor.commands.setCodeblockTheme({ dark: isDark(themeModeRef.current) });
          tabsSharing?.adopt(editor);
        };
        ws.panes().forEach((pane) => pane.editors().forEach(adopt));
        const front = (editor: MarkdownEditor) => {
          editorRef.current = editor;
          (window as unknown as { editor?: MarkdownEditor }).editor = editor;
        };
        ws.subscribe((event) => {
          if (event.type === 'tabs') localStorage.setItem(TABS_PLACE_KEY, event.placement);
          if (event.type === 'editor') adopt(event.editor);
          // The page's `editor` is the focused pane's shown tab's.
          if (event.type === 'focus') front(event.pane.editor);
          if (event.type === 'show' && ws.focused() === event.pane) front(event.editor);
        });
        ed = ws.focused().editor;
        (window as unknown as { workspace?: Workspace }).workspace = ws;
        // The shares kept before a reload, each back in the tab of its
        // note (a room is made afresh on each load: nothing kept).
        if (!SHARING?.room) void tabsSharing?.restore();
      } else ed = createEditor({ element: editorBodyRef.current, ...optionsFor(true) });
      editorRef.current = ed;
      // The theme is a setting the host applies (the menu and the settings
      // page write it): read now, and heard from here on (the listener
      // goes with the workspace or the editor).
      const themeFrom = workspaceRef.current?.settings ?? settingsOf(ed);
      const readTheme = () => {
        if (cancelled) return;
        // Until the settings have been read `get` answers the schema's
        // default (`auto`), which must not repaint a window opened from
        // its copy, nor overwrite the copy (as `followBorders` holds).
        const settingsRead = !!(workspaceRef.current?.settings.current() ?? settingsOf(ed!))?.config;
        if (!settingsRead) return;
        const mode = (themeFrom?.get('appearance.theme') as ThemeMode | undefined) ?? 'auto';
        setThemeMode(mode);
        try {
          localStorage.setItem(THEME_KEY, mode);
        } catch {
          // The copy is a convenience: without it the next load paints
          // the system's scheme for a moment.
        }
      };
      themeFrom?.subscribe(readTheme);
      readTheme();
      // The chrome's design (`appearance.borders`) is the host's to apply
      // too: the root's `data-borders`, kept on the setting from here on,
      // with this page's copy for the next load's first paint (below).
      if (themeFrom) {
        const settingsNow = () => workspaceRef.current?.settings.current() ?? settingsOf(ed!);
        followBorders(themeFrom, { key: BORDERS_KEY, loaded: () => !!settingsNow()?.config });
      }
      if (restoring) sayProgress(restoring);
      else if (restoreFailed) sayProgress(restoreFailed);
      // The vault indexes in the background; what lands then (the comments
      // panel, once the index is read) moves the note: a test waits for it
      // (the editor's test surface, `testing.ts`).
      if (!TABS) testingOf(ed)?.track('vault', vault.ready);
      // Once the store is known (the vault open): what it says of the store
      // in use, and of a vault of the same name in the other one.
      const attached = ed;
      void opened.then(() => {
        if (!cancelled) keepStore.attach(attached);
      }, () => {});
      // The shares this tab made or joined, open before a reload (a share
      // per note: several), open again in the order they were opened, and
      // live again by `live.auto` where the person had not stopped (what
      // was held, the peers' suggestions included, comes back from each
      // sidecar). A joined one is joined again by its link (its store kept
      // its files; a `?join` page's own vault is in memory and empty
      // again, but the share's store is the browser's), so the last joined
      // is the note shown; when one fails, the field says so and the
      // others still open.
      // A room (`?peer=N`) is made afresh on each load: nothing kept.
      // (A workspace's kept shares go to their tabs: `sharesInTabs`, above.)
      const kept = side && !SHARING?.room && !TABS ? keptShares(sessionStorage) : [];
      // What the person chose about live editing on each kept share, kept
      // with it; a reload goes live again only where it was.
      if (side && ed && !TABS) keepLiveChoice(ed, sessionStorage);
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
      if (side) (window as unknown as { demo?: unknown }).demo = demoDriver(() => editorRef.current, () => peerList()[0] ?? null, peerList);
      publishPeers();
      // `?peer=N`: the room starts once the note has loaded and every peer
      // is made.
      if (SHARING?.room && ed) {
        const sharer = ed;
        const loaded = new Promise<void>((resolve) => {
          const stop = persistenceOf(sharer)?.subscribe((event) => {
            if (event.type !== 'load') return;
            stop?.();
            resolve();
          });
        });
        room.host(sharer, loaded);
      }
    });

    return () => {
      cancelled = true;
      if (workspaceRef.current) workspaceRef.current.destroy();
      else ed?.destroy();
      workspaceRef.current = null;
      editorRef.current = null;
    };
  }, []);

  // Apply the theme the settings hold (`appearance.theme`). A
  // `data-theme` on the root element flips the markdown-editor's CSS
  // variables and is read by embedded codeblocks; `auto` removes it so the
  // OS `prefers-color-scheme` wins (and the codeblocks' own OS listener keeps
  // them in step). `setCodeblockTheme` re-themes already-mounted codeblocks.
  useEffect(() => {
    const root = document.documentElement;
    if (themeMode === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', themeMode);
    if (workspaceRef.current) for (const pane of workspaceRef.current.panes()) for (const editor of pane.editors()) editor.commands.setCodeblockTheme({ dark: isDark(themeMode) });
    else editorRef.current?.commands.setCodeblockTheme({ dark: isDark(themeMode) });
    for (const peer of peersRef.current.values()) peer.commands.setCodeblockTheme({ dark: isDark(themeMode) });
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
          {/* The other of the two windows, every other flag kept. Not on
              the pages that are single editors by what they are for
              (`?peer`: several side by side; `?join`). */}
          {!SHARING?.peer && !SHARING?.join && (
            <a className="dev-subtitle dev-mode" href={tabsLink(window.location.search, !TABS)} title={TABS ? 'The single editor, as a host gets it by default (?notabs)' : 'Panes of editors with tabs (⌥⌘T a tab, ⌘\\ a split right, ⇧⌘\\ a split down)'}>
              {TABS ? 'single editor' : 'tabs and splits'}
            </a>
          )}
          {/* Several editors side by side, each a device of its own. */}
          {SHARING && !SHARING.peer && !SHARING.join && (
            <a className="dev-subtitle dev-mode" href="?peer" title="Two editors side by side, each with its own vault and device, to share a note between (?peer; ?peer=3 for three, joined)">
              peers side by side
            </a>
          )}
        </div>
      </header>

      <div className={peerPanes.length ? `dev-panes${peerPanes.length > 1 ? ' dev-panes--many' : ''}` : 'dev-single'}>
      <MacWindow
        // With tabs, the title bar is the top panes' heads (App.css).
        className={TABS ? 'mac-window--tabs' : undefined}
        toolbarMountRef={toolbarMountRef}
        startMountRef={startMountRef}
        indicatorsMountRef={indicatorsMountRef}
        titlebarExtra={<AppMenuButton workspace={() => workspaceRef.current} editor={() => editorRef.current} />}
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

      {/* The peers: each another vault, device and editor on the same
          page, to open the left one's share link in ("Open share link…"),
          or joined to it already (`?peer=N`). */}
      {peerPanes.map((index) => (
        <PeerPane
          key={index}
          index={index}
          label={peerPanes.length > 1 || index > 1 ? `Peer ${index}` : 'Peer'}
          size={size}
          dark={() => isDark(themeModeRef.current)}
          onMade={(i, editor) => {
            peersRef.current.set(i, editor);
            publishPeers();
            room.peer(i, editor);
          }}
          onGone={(i) => {
            peersRef.current.delete(i);
            publishPeers();
            room.gone(i);
          }}
          onClose={() => setPeerPanes((open) => open.filter((each) => each !== index))}
        />
      ))}
      </div>

      <details className="dev-output">
        <summary>Live Markdown output</summary>
        <pre>{markdownContent}</pre>
      </details>
    </div>
  );
}

export default App;
