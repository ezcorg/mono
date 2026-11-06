// SPDX-License-Identifier: AGPL-3.0-only
import { serveVfs, type Peer, type VfsInterface } from "@joinezco/storage";
import * as Comlink from 'comlink';
import { LSPClient, languageServerExtensions, type Transport } from "@codemirror/lsp-client";
import { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { messagePortTransport } from "../rpc/transport";
import { openFileEffect, currentFileField } from "../editor";

const clients: Map<string, LspHandle> = new Map();

// FileChangeType from LSP spec
export const FileChangeType = { Created: 1, Changed: 2, Deleted: 3 } as const;

// LSP log buffer
export interface LspLogEntry {
    timestamp: number;
    level: 'error' | 'warn' | 'info' | 'log';
    message: string;
}

const MAX_LOG_ENTRIES = 200;
const lspLogBuffer: LspLogEntry[] = [];
const lspLogListeners: Set<() => void> = new Set();

export namespace LspLog {
    export function entries(): readonly LspLogEntry[] {
        return lspLogBuffer;
    }
    export function push(level: LspLogEntry['level'], message: string) {
        lspLogBuffer.push({ timestamp: Date.now(), level, message });
        if (lspLogBuffer.length > MAX_LOG_ENTRIES) {
            lspLogBuffer.splice(0, lspLogBuffer.length - MAX_LOG_ENTRIES);
        }
        for (const listener of lspLogListeners) listener();
    }
    export function clear() {
        lspLogBuffer.length = 0;
        for (const listener of lspLogListeners) listener();
    }
    export function subscribe(fn: () => void) {
        lspLogListeners.add(fn);
        return () => { lspLogListeners.delete(fn); };
    }
}

export type ClientOptions = {
    language: string,
    path: string,
    fs: VfsInterface,
    libFiles?: Record<string, string>,
}

// ── Pluggable language servers ──────────────────────────────────────────────
//
// A code block's LSP can be served two ways:
//   1. An IN-BROWSER server (the built-in Volar TypeScript worker) — `LSP.worker`.
//   2. A REMOTE server reached over some transport (e.g. rust-analyzer spawned on a
//      host and bridged over icanhaz/wRPC) — supplied by a `RemoteLspProvider`.
//
// Both drive the same `@codemirror/lsp-client` `LSPClient`; they differ only in how
// the transport is obtained and in the workspace/URI model (a remote native server
// reads real host paths, not the in-browser virtual FS). A provider is *injected*
// by the host app, so codeblock stays decoupled from any particular connection.
// **With no provider set, behaviour is exactly as before** — the in-browser servers
// run and every other language has no LSP.

/**
 * A language server reachable over `transport`, with the workspace + path↔URI
 * mapping it expects. The built-in worker uses a virtual `file:///<path>` model;
 * a remote native server uses real host URIs under a real workspace `rootUri`.
 */
export interface LspConnection {
    transport: Transport;
    /** The LSP `initialize` rootUri (a real workspace for a native server). */
    rootUri: string;
    /** Map a code block's VFS path → the document URI the server expects. */
    uriForPath: (path: string) => string;
    /** Inverse of `uriForPath`, for cross-file navigation (Go to Definition). */
    pathForUri: (uri: string) => string;
}

/**
 * Supplies an `LspConnection` for the languages it serves. Injected via
 * {@link setRemoteLspProvider} by the host app when an out-of-browser connection
 * exists (e.g. icanhaz/wRPC wiring rust-analyzer); generic across languages — adding
 * one is registering its server, not touching codeblock.
 */
export interface RemoteLspProvider {
    /** Does this provider serve `language`? (Cheap — checked before connecting.) */
    serves(language: string): boolean;
    /** Establish a connection for `opts`, or null to defer to the built-in servers. */
    connect(opts: ClientOptions): Promise<LspConnection | null>;
}

/** A live language server plus the path↔URI mapping its connection uses. */
interface LspHandle {
    client: LSPClient;
    uriForPath: (path: string) => string;
    pathForUri: (uri: string) => string;
}

let remoteLspProvider: RemoteLspProvider | null = null;

/**
 * Register the connection-backed LSP provider (e.g. rust-analyzer over wRPC), or
 * pass `null` to clear it (→ only the built-in in-browser servers run). The host app
 * calls this once it has a connection; without it, codeblock's LSP behaviour is
 * unchanged.
 */
export function setRemoteLspProvider(provider: RemoteLspProvider | null): void {
    remoteLspProvider = provider;
}

// ── The built-in server's lifetime ──────────────────────────────────────────
//
// A language server is costly: the TypeScript one is the compiler, its lib
// files and the project it loads, 100-330 MiB (m4-eznote.md). It used to
// live as long as the page; now it lives as long as a file uses it. Each
// view showing a file of the language holds one reference (a view plugin
// bundled with the client's own, so the reference goes when the view is
// destroyed or its file changes language); when the last goes, the server
// is stopped after `stopDelay`: the client is disconnected, the worker
// terminated, and the next file of the language starts a new one.
//
// The delay is there because a fence is often re-made rather than kept (a
// note's node view re-drawn, a note left and come back to): restarting
// costs the server's whole start (seconds of CPU), so a reference that
// comes back soon keeps it.
//
// The worker is a dedicated `Worker` per page, not a `SharedWorker`: a page
// cannot stop a SharedWorker (it ends only when no page holds it, and
// closing a port does not tell it), and WebKit runs one as a process of its
// own, about 25 MiB PSS of baseline more (m4-eznote.md). The SharedWorker
// shared little: each page's connection had its own server in it; only the
// compiler's code was loaded once for all of a browser's tabs. That is the
// trade: a reader with several demo tabs open loads the compiler once per
// tab that shows a TypeScript file.
//
// A remote server (a `RemoteLspProvider`'s) is the host's and is not
// stopped here: its references are counted but its connection is kept, as
// before.
// TODO: release a remote connection with its last view too, if a provider
// wants it (a `release()` on `LspConnection`).

/** One language's client: its start, its references, its stop. */
interface ServerEntry {
    init: Promise<LspHandle | null>;
    handle: LspHandle | null;
    /** Views holding the client's plugin. */
    views: number;
    /** `LSP.client` calls waiting on `init`: a stop waits for them too, or
     *  a file that asked a moment before the last view went would get a
     *  plugin for a stopped server. */
    waiting: number;
    timer: ReturnType<typeof setTimeout> | null;
    /** Terminate what this page started for the server (the built-in
     *  worker); null for a remote connection, which is kept. */
    release: (() => void) | null;
}

const serverEntries: Map<string, ServerEntry> = new Map();
const serverListeners: Set<() => void> = new Set();
let stopDelay = 5000;

/**
 * How long a built-in language server outlives the last file using it, in
 * milliseconds (5000 by default; 0 stops it as soon as the last view lets
 * go). A host trades memory for restarts with it; tests set 0.
 */
export function setLanguageServerStopDelay(ms: number): void {
    stopDelay = Math.max(0, ms);
}

/** A language server this page holds, as `LSP.servers()` reports it. */
export interface LanguageServerState {
    language: string;
    /** Views showing a file the server serves. */
    views: number;
    /** `starting` until the client has its connection; `running` after. */
    state: 'starting' | 'running';
    /** Started by this page (the built-in worker), so stopped with its
     *  last view; false for a remote provider's connection. */
    builtIn: boolean;
}

/** The language servers this page holds now (`LSP.servers`). */
export function languageServers(): LanguageServerState[] {
    return LSP.servers();
}

/** Call `fn` whenever `languageServers()` may have changed; returns the
 *  unsubscribe. */
export function onLanguageServersChange(fn: () => void): () => void {
    return LSP.subscribeServers(fn);
}

function serversChanged() {
    for (const listener of serverListeners) listener();
}

/** Stop `language`'s server now if nothing uses it or waits on it. */
function stopIfUnused(language: string, entry: ServerEntry) {
    if (entry.views > 0 || entry.waiting > 0 || !entry.release) return;
    if (serverEntries.get(language) !== entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    serverEntries.delete(language);
    clients.delete(language);
    entry.handle?.client.disconnect();
    entry.release();
    LspLog.push('info', `[lsp] stopped the ${language} language server: no file uses it`);
    serversChanged();
}

/** After the last reference goes: stop when the delay has passed with none
 *  come back. Always a timer, even for no delay: a file that has just been
 *  given its plugin puts it in its view in microtasks, before the timer. */
function scheduleStop(language: string, entry: ServerEntry) {
    if (entry.views > 0 || entry.waiting > 0 || !entry.release) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
        entry.timer = null;
        stopIfUnused(language, entry);
    }, stopDelay);
}

function holdServer(entry: ServerEntry) {
    entry.views++;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
}

/** The reference a view holds: counted while the plugin is in the view. */
function serverReference(language: string, entry: ServerEntry): Extension {
    return ViewPlugin.define(() => {
        holdServer(entry);
        serversChanged();
        return {
            destroy() {
                entry.views--;
                serversChanged();
                scheduleStop(language, entry);
            },
        };
    });
}

/** What the built-in worker exposes (javascript.worker.ts). */
type LanguageServerWorker = {
    createLanguageServer(config: { fsPort: MessagePort; libFiles?: Record<string, string> }): Promise<MessagePort>;
};

/** The worker script for a built-in language, if there is one. */
function builtInWorker(language: string): Worker | null {
    switch (language) {
        case 'javascript':
        case 'typescript':
            return new Worker(new URL('../workers/javascript.worker.js', import.meta.url), { type: 'module', name: 'typescript-language-server' });
        default:
            return null;
    }
}

export namespace LSP {
    /**
     * Start a built-in server for `language` in a worker of its own: the
     * port its LSP messages cross, and `release`, which terminates the
     * worker and hangs up the filesystem served to it. Null for a language
     * with no built-in server.
     */
    export async function worker(language: string, fs: VfsInterface, libFiles?: Record<string, string>): Promise<{ lspPort: MessagePort, release: () => void } | null> {
        const w = builtInWorker(language);
        if (!w) return null;
        const api = Comlink.wrap<LanguageServerWorker>(w);

        // A port to the editor's own filesystem for the language server,
        // always served from this thread, so that the stop can hang it up.
        // Not `fs.connect()`, the direct port a worker-served store (the
        // demo's OPFS vault) hands out: its far end waits for a port
        // `close` event that neither Chromium nor Firefox fires when the
        // worker holding the port is terminated, so each start and stop
        // would leave a peer and its port in the store's worker. The cost:
        // the server's reads cross this thread on the way to such a store
        // (a hop; the server reads its files once, then from its cache).
        const channel = new MessageChannel();
        const served: Peer = serveVfs(fs, channel.port1);
        const fsPort = channel.port2;

        let lspPort: MessagePort | undefined;
        const release = () => {
            // No LSP `shutdown`/`exit` first: the server keeps nothing
            // that must be written, and terminating ends it at once.
            lspPort?.close();
            served.close('the language server stopped');
            api[Comlink.releaseProxy]();
            w.terminate();
        };
        try {
            lspPort = await api.createLanguageServer(Comlink.transfer({ fsPort, libFiles }, [fsPort]));
        } catch (e) {
            release();
            throw e;
        }
        lspPort.start();
        return { lspPort, release };
    }

    /**
     * Resolve how to reach a language server for `opts`: a configured remote provider
     * (connection-gated) wins for the languages it serves; otherwise the built-in
     * in-browser worker (TS/JS); otherwise no LSP — exactly the prior behaviour.
     */
    async function resolveConnection(opts: ClientOptions): Promise<{ conn: LspConnection, release: (() => void) | null } | null> {
        if (remoteLspProvider?.serves(opts.language)) {
            const conn = await remoteLspProvider.connect(opts);
            if (conn) return { conn, release: null };
            // The provider declined (transient / not ready) — fall through to a
            // built-in server rather than leaving the block with no LSP.
        }
        const result = await worker(opts.language, opts.fs, opts.libFiles);
        if (!result) return null;
        return {
            conn: {
                transport: messagePortTransport(result.lspPort),
                rootUri: 'file:///',
                uriForPath: (p) => `file:///${p}`,
                pathForUri: (uri) => decodeURIComponent(uri.replace(/^file:\/\/\//, '')),
            },
            release: result.release,
        };
    }

    /** Connect a client for `language` (once per language while it runs). */
    async function startClient(entry: ServerEntry, { language, path, fs, libFiles }: ClientOptions): Promise<LspHandle | null> {
        const resolved = await resolveConnection({ language, path, fs, libFiles });
        if (!resolved) return null;
        const { conn } = resolved;
        entry.release = resolved.release;

        const lspClient = new LSPClient({
            rootUri: conn.rootUri,
            timeout: 30000,
            extensions: languageServerExtensions(),
            notificationHandlers: {
                "window/logMessage": (_client, params: { type: number; message: string }) => {
                    const level = params.type === 1 ? 'error' : params.type === 2 ? 'warn' : params.type === 3 ? 'info' : 'log';
                    LspLog.push(level, params.message);
                    return false; // fall through to default handler (console)
                }
            },
        });
        lspClient.connect(conn.transport);

        // Override displayFile to support cross-file navigation
        // (e.g. Go to Definition jumping to a different file).
        const origDisplayFile = lspClient.workspace.displayFile.bind(lspClient.workspace);
        lspClient.workspace.displayFile = async (uri: string): Promise<EditorView | null> => {
            // Check if already open in a view
            const existing = await origDisplayFile(uri);
            if (existing) return existing;

            // Map the server's URI back to a VFS path (per the connection's
            // model — virtual file:/// for the worker, real host paths remote).
            const filePath = conn.pathForUri(uri);
            if (!filePath) return null;

            // Find any active view for this client
            const file = lspClient.workspace.files[0];
            const view = file?.getView() ?? null;
            if (!view) return null;

            // Dispatch openFileEffect and wait for the file to load
            view.dispatch({ effects: openFileEffect.of({ path: filePath }) });
            // Poll until the file is loaded (currentFileField.loading becomes false)
            return new Promise<EditorView | null>((resolve) => {
                let attempts = 0;
                const check = () => {
                    const state = view.state.field(currentFileField);
                    if (!state.loading && state.path === filePath) {
                        resolve(view);
                    } else if (++attempts > 100) {
                        resolve(null); // timeout after ~5s
                    } else {
                        setTimeout(check, 50);
                    }
                };
                setTimeout(check, 50);
            });
        };

        const handle: LspHandle = { client: lspClient, uriForPath: conn.uriForPath, pathForUri: conn.pathForUri };
        clients.set(language, handle);
        entry.handle = handle;
        serversChanged();
        return handle;
    }

    export async function client(opts: ClientOptions): Promise<Extension | null> {
        const { language, path } = opts;
        // One client per language while it runs, even when several code
        // blocks ask at once: the first call starts it, the others wait on
        // the same promise.
        let entry = serverEntries.get(language);
        if (!entry) {
            const created: ServerEntry = { init: null!, handle: null, views: 0, waiting: 0, timer: null, release: null };
            created.init = startClient(created, opts).catch((e) => {
                // A start that failed is not cached: the next file tries again.
                if (serverEntries.get(language) === created) serverEntries.delete(language);
                serversChanged();
                throw e;
            });
            serverEntries.set(language, created);
            entry = created;
            serversChanged();
        }
        entry.waiting++;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        let handle: LspHandle | null;
        try {
            handle = await entry.init;
        } finally {
            entry.waiting--;
            // The caller puts the plugin in its view in this same turn
            // (microtasks only), before the stop's timer can fire. A
            // caller that drops it (its file changed meanwhile) leaves no
            // reference, and the stop goes ahead.
            scheduleStop(language, entry);
        }
        // A language with no server is cached as such (the entry stays,
        // with no handle), as before.
        if (!handle) return null;
        return [handle.client.plugin(handle.uriForPath(path), language), serverReference(language, entry)];
    }

    /** The language servers this page holds now. */
    export function servers(): LanguageServerState[] {
        return [...serverEntries.entries()]
            .filter(([, entry]) => entry.handle || entry.waiting > 0)
            .map(([language, entry]) => ({
                language,
                views: entry.views,
                state: entry.handle ? 'running' : 'starting',
                builtIn: entry.release !== null,
            }));
    }

    /** Call `fn` whenever `servers()` may have changed; returns the unsubscribe. */
    export function subscribeServers(fn: () => void): () => void {
        serverListeners.add(fn);
        return () => { serverListeners.delete(fn); };
    }

    /**
     * Notify all connected LSP clients that a file was created, changed, or deleted.
     * This sends workspace/didChangeWatchedFiles so the server re-evaluates the project.
     */
    export function notifyFileChanged(path: string, type: number = FileChangeType.Changed) {
        for (const handle of clients.values()) {
            handle.client.notification("workspace/didChangeWatchedFiles", {
                changes: [{ uri: handle.uriForPath(path), type }]
            });
        }
    }

    /**
     * Notify connected LSP servers that an OPEN document was saved (textDocument/didSave).
     * This is what triggers on-save analysis — e.g. rust-analyzer's cargo-check/flycheck, the
     * source of "cannot find ..."/borrow/type errors that do NOT run off the live edit buffer.
     * Without it those diagnostics never update until the file is reopened.
     */
    export function notifyFileSaved(path: string, text?: string) {
        for (const handle of clients.values()) {
            handle.client.notification("textDocument/didSave", {
                textDocument: { uri: handle.uriForPath(path) },
                ...(text != null ? { text } : {}),
            });
        }
    }
}
