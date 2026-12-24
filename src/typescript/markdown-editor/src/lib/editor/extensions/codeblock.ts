// SPDX-License-Identifier: AGPL-3.0-only
import { Plugin, PluginKey, Selection, TextSelection, type Transaction as PMTransaction } from '@tiptap/pm/state';
import { Node, mergeAttributes, InputRule, type Editor } from '@tiptap/core';
import type { NodeType, Node as PMNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { fileReadMeta, persistenceOf } from './filesystem';
import { MARKDOWN_PASTE } from './markdown-paste';
import { namesNote } from './self-fence';
export { namesNote } from './self-fence';
import { basicSetup, codeblock, collab, setCodeSuggestions, setPeerCarets, currentFileField, fileChangeBus, openFileEffect, persistFile, UNDERLYING_FS, ExtensionOrLanguage, extOrLanguageToLanguageId, formatLineRange, lineRange, refreshTabsEffect, regionField, setThemeEffect, syncFromHost, onUnsavedChange, type FileVersions } from '@joinezco/codeblock'
import { codeTabsAt, keepApartFromCodeAbove, refreshCodeTabs } from './code-tabs';
import { innerDrawings, NAMED_HERE } from './code-inner';
import { clearTerminalHistory, CLEAR_HISTORY_ICON, isTerminal, mountTerminal, TERMINAL_ICON, TERMINAL_LANGUAGE, type MountedTerminal, type TerminalHost } from './terminal';
import { showToolbarStatus } from './toolbar';
import { type TerminalHistoryTiming, noteMovedTo, HISTORY_ORPHAN_GRACE, isHistoryPath, removeHistories, terminalHistory } from './terminal-history';
import { settingsOf } from '../settings';
import { cleanDoodle, DOODLE_LANGUAGE, isDoodle, mountDoodle, type MountedDoodle } from './doodle';
import { basename, dirname, fileOperations, joinPath, pathTaken, FileType, type FileOperations, type FileSearch, type FileStat, type VfsInterface } from '@joinezco/storage'
import { browserVfs } from '@joinezco/storage/browser'
import { EditorView, ViewUpdate, KeyBinding, keymap } from '@codemirror/view';
import { Compartment, EditorState, Transaction } from "@codemirror/state";
import { exitCode } from '@tiptap/pm/commands';
import { redo, undo } from '@tiptap/pm/history'
import { MarkdownNodeSpec } from 'tiptap-markdown';

// Function to reassign z-index values to all codeblocks in DOM order
function reassignZIndexes() {
    // The note's code windows are left out: each is its own stacking context
    // (styles.ts, `isolation`), raised only while it holds the focus (its
    // dropdown over the windows below). Numbered here, a window followed by
    // many stood over everything the note draws above it at a lower number:
    // a peer's caret tag (suggest-critic-caret-tag-over-a-window-with-more-below).
    const editors = [...document.querySelectorAll<HTMLElement>('.cm-editor')].filter((editor) => {
        if (!editor.closest('.ezco-mde-body')) return true;
        editor.style.zIndex = '';
        return false;
    });
    editors.forEach((editor, index) => {
        // Assign z-index from highest (n) to lowest (0) based on DOM order
        // This ensures later codeblocks (lower in document) have higher z-index
        (editor as HTMLElement).style.zIndex = (editors.length - index).toString();
    });
}

// Global registry for codeblock instances
class CodeblockRegistry {
    private static instance: CodeblockRegistry;
    private codeblocks: Set<EditorView> = new Set();

    static getInstance(): CodeblockRegistry {
        if (!CodeblockRegistry.instance) {
            CodeblockRegistry.instance = new CodeblockRegistry();
        }
        return CodeblockRegistry.instance;
    }

    register(view: EditorView): void {
        this.codeblocks.add(view);
    }

    unregister(view: EditorView): void {
        this.codeblocks.delete(view);
    }

    setTheme(options: { dark: boolean }): void {
        this.codeblocks.forEach(view => {
            view.dispatch({
                effects: setThemeEffect.of(options)
            })
        });
    }

    getCount(): number {
        return this.codeblocks.size;
    }
}

/** Editors applying a transaction that puts a whole document in place. */
const settingDocument = new WeakMap<object, boolean>();

export const codeblockRegistry = CodeblockRegistry.getInstance();

/**
 * Resolve the light/dark mode the editor is rendered in, so an embedded
 * codeblock matches it by default. An explicit `data-theme` on the editor
 * (or any ancestor) wins; otherwise we follow the OS colour-scheme.
 */
export function isDarkMode(reference?: Element | null): boolean {
    if (typeof document !== 'undefined') {
        const themed = (reference ?? document.body)?.closest?.('[data-theme]') as HTMLElement | null;
        const explicit = themed?.getAttribute('data-theme');
        if (explicit === 'dark') return true;
        if (explicit === 'light') return false;
    }
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false;
}

/**
 * Measure the editor's base paragraph font size in px (resolving
 * `--ezco-mde-text-base` where the editor is: a comment bubble or an
 * embedded note sets its own), so an embedded codeblock can default to the
 * same size — keeping prose and code at one scale unless a consumer
 * overrides it. Returns null if it can't be measured.
 */
/** The code's size in a note's block unless the host sets `settings.fontSize`. */
export const DEFAULT_CODE_FONT_PX = 16;

export function measureBaseFontPx(near: HTMLElement | null): number | null {
    if (typeof document === 'undefined') return null;
    const probe = document.createElement('span');
    probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;font-size:var(--ezco-mde-text-base)';
    // Beside the editable, not in it (the editor would take the probe for an
    // edit), where the same variables apply.
    (near?.parentElement ?? document.body).appendChild(probe);
    const px = parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    return Number.isFinite(px) && px > 0 ? px : null;
}

// When the editor is in "system" mode (no pinned `data-theme`), keep all
// codeblocks in step with the OS colour-scheme as it changes. Set up once.
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
        if (typeof document !== 'undefined' && document.querySelector('[data-theme]')) return;
        codeblockRegistry.setTheme({ dark: mql.matches });
    };
    if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onChange);
    else if (typeof (mql as any).addListener === 'function') (mql as any).addListener(onChange);
}

let fsWorkerPromise: Promise<VfsInterface> | null = null;

/** Where a codeblock's files live when the editor has no filesystem of its
 *  own: the origin's `codeblock` vault. */
function getFileSystemWorker(): Promise<VfsInterface> {
    if (!fsWorkerPromise) {
        fsWorkerPromise = browserVfs('codeblock');
    }
    return fsWorkerPromise;
}

/**
 * A fence's info string, as markdown-it puts it on the `<code>` (its first
 * word, after the class prefix): a language (`rust`), a file (`src/lib.rs`),
 * or some lines of one (`src/lib.rs#L40-L80`, GitHub's fragment for lines).
 * A word with a dot in it is a file.
 */
function fenceInfo(element: HTMLElement, prefix: string): { file: string | null; lines: string | null; language: string | undefined } {
    const code = element.querySelector('code');
    const className = code?.getAttribute('class') ?? '';
    const word = className.split(/\s+/).find((c) => c.startsWith(prefix))?.slice(prefix.length) ?? (className || undefined);
    // A doodle (doodle.ts): ```` ```doodle <file> ````, the kind, then the
    // file it draws (its second word, kept by `keepFenceInfo`).
    if (word === DOODLE_LANGUAGE) {
        const file = (code?.getAttribute('data-info') ?? '').trim().split(/\s+/)[1] ?? '';
        return { file: file || null, lines: null, language: DOODLE_LANGUAGE };
    }
    if (!word || !word.includes('.')) return { file: null, lines: null, language: word };
    const hash = word.indexOf('#');
    const range = hash > 0 ? lineRange(word.slice(hash + 1)) : null;
    const file = range ? word.slice(0, hash) : word;
    const ext = file.split('.').pop()?.toLowerCase() || '';
    return {
        file,
        lines: range ? formatLineRange(range) : null,
        language: extOrLanguageToLanguageId[ext as ExtensionOrLanguage] || 'markdown',
    };
}

/**
 * The file extension a language's stand-in file gets, for the languages
 * that have language services: an unnamed fence of one of these
 * (```` ```ts ````) is opened as a hidden file beside the note so the
 * services see it (`shadowPath`); any other language has none to gain.
 */
const SHADOW_EXT: Record<string, string> = {
    ts: 'ts', typescript: 'ts', mts: 'mts', cts: 'cts', tsx: 'tsx',
    js: 'js', javascript: 'js', mjs: 'mjs', cjs: 'cjs', jsx: 'jsx',
    py: 'py', python: 'py',
    rs: 'rs', rust: 'rs',
    go: 'go',
};

/**
 * Where an unnamed fence's stand-in file goes: hidden beside the note,
 * named by the note and by the fence's place among the note's unnamed
 * fences of that language (`.plan.2.ts` for the second ```` ```ts ```` fence
 * of `plan.md`), so the same fence finds the same file each time the note
 * opens and no file is made that a later open would not use again. The
 * note is the source of truth: the file is written from the fence before
 * the fence opens it, and hidden files are outside the vault's index.
 * Null for a named fence, a language without services, or an editor with
 * no note to put it beside.
 */
/**
 * The stand-in files a note has no use for any more: `.<stem>.<n>.<ext>`
 * beside it with `n` past the count of its unnamed fences of that
 * language. Removed when the note is loaded, so a fence deleted from the
 * note does not leave its file to a language service's project.
 */
export async function removeStaleStandIns(fs: VfsInterface, note: string, doc: PMNode, type: PMNode['type']): Promise<string[]> {
    // Counted as `shadowPath` numbers them: every fence at any depth. Counted
    // over the top level alone, a note whose fences stand in a list or a
    // quote had its stand-ins removed as it opened, while its blocks were
    // writing and opening them.
    const counts = new Map<string, number>();
    doc.descendants((child) => {
        if (child.type !== type) return true;
        if (child.attrs.file) return false;
        const ext = SHADOW_EXT[String(child.attrs.language ?? '').toLowerCase()];
        if (ext) counts.set(ext, (counts.get(ext) ?? 0) + 1);
        return false;
    });
    const stem = basename(note).replace(/\.[^.]*$/, '');
    const folder = dirname(note);
    const pattern = new RegExp(`^\\.${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(\\d+)\\.([a-z]+)$`);
    const removed: string[] = [];
    let entries: [string, unknown][] = [];
    try {
        entries = (await fs.readDir(folder || '/')) as [string, unknown][];
    } catch {
        return removed;
    }
    for (const [name] of entries) {
        const m = pattern.exec(name);
        if (!m) continue;
        if (Number(m[1]) <= (counts.get(m[2]) ?? 0)) continue;
        const path = joinPath(folder, name);
        try {
            await fs.unlink(path);
            removed.push(path);
        } catch {
            // Left for next time.
        }
    }
    return removed;
}

/** Whether a block's code takes the caret: not while it is hidden (a
 *  terminal's, a fold's), see `hideCode` in the node view. */
const hiddenCode = new Compartment();
const notEditable = EditorView.editable.of(false);

/**
 * `fs` for a block whose stand-in `path` is being written with `text`: a
 * read of that file waits for the write (the note is the source of truth:
 * the block must not open what an earlier session left there).
 *
 * So the block is drawn as its window at once and opens its file when the
 * file is there. It used to wait for the write before it was built at all:
 * in Firefox, whose OPFS writes queue at some 100ms each behind the
 * filesystem's start, every unnamed fence of a language with services
 * stood plain (no bar, no tabs, no line numbers) for one to three seconds
 * after the note opened, longer with more of them, and for good if a
 * write never answered.
 *
 * A write of the stand-in that fails (the first or a later save) is not
 * the note's loss: the fence holds the code. The file is then answered
 * from the text last given to it (it exists, it reads as that text), so
 * the block keeps its code; once a write lands, the store answers again.
 * A failed save is said once, not on every keystroke's save. Answering
 * "no such file" instead made codeblock open an empty file and write the
 * empty text into the fence.
 *
 * The wrapper names the filesystem it wraps (`UNDERLYING_FS`), so
 * codeblock's change notifications for the stand-in still reach the other
 * views of it on the same store.
 */
function standInFs(fs: VfsInterface, path: string, text: string): VfsInterface {
    // The text the store could not take, while it could not; null once it has.
    let unwritten: string | null = null;
    let warned = false;
    const write = (data: string) =>
        fs.writeFile(path, data).then(
            () => {
                unwritten = null;
            },
            (error) => {
                unwritten = data;
                if (!warned) console.warn('The stand-in file for an unnamed code block could not be written; the fence keeps its code:', error);
                warned = true;
            },
        );
    const written = write(text);
    const stat = (): FileStat => ({ type: FileType.File, size: new TextEncoder().encode(unwritten ?? '').length });
    return new Proxy(fs, {
        get(target, prop) {
            if (prop === UNDERLYING_FS) return target;
            const value = Reflect.get(target, prop, target);
            if (typeof value !== 'function') return value;
            switch (prop) {
                case 'readFile':
                    return (p: string) => (p === path ? written.then(() => (unwritten !== null ? unwritten : target.readFile(p))) : target.readFile(p));
                case 'readBytes':
                    return (p: string) => (p === path ? written.then(() => (unwritten !== null ? new TextEncoder().encode(unwritten) : target.readBytes(p))) : target.readBytes(p));
                case 'exists':
                    return (p: string) => (p === path ? written.then(() => (unwritten !== null ? true : target.exists(p))) : target.exists(p));
                case 'stat':
                    return (p: string) => (p === path ? written.then(() => (unwritten !== null ? stat() : target.stat(p))) : target.stat(p));
                case 'writeFile':
                    return (p: string, data: string) => (p === path ? written.then(() => write(data)) : target.writeFile(p, data));
                default:
                    return value.bind(target);
            }
        },
    });
}

function shadowPath(doc: PMNode, pos: number, node: PMNode, note: string | null | undefined): string | null {
    if (node.attrs.file || !note) return null;
    const ext = SHADOW_EXT[String(node.attrs.language ?? '').toLowerCase()];
    if (!ext) return null;
    // Numbered over every fence of the note in document order, nested ones
    // (in a list item, a quote) included: two fences of one language that
    // shared a number shared a file, and one's text overwrote the other's.
    let n = 0;
    doc.descendants((child, at) => {
        if (at > pos) return false;
        if (child.type !== node.type) return true;
        if (!child.attrs.file && SHADOW_EXT[String(child.attrs.language ?? '').toLowerCase()] === ext) n++;
        return false;
    });
    const stem = basename(note).replace(/\.[^.]*$/, '');
    return joinPath(dirname(note), `.${stem}.${n}.${ext}`);
}

export interface ExtendedCodeblockOptions {
    /**
     * Default CodeMirror editor settings applied to every embedded
     * codeblock. Merged over the extension's own defaults (line wrap on),
     * so a consumer can override any of them, e.g.
     * `ExtendedCodeblock.configure({ settings: { lineWrap: false } })`.
     */
    settings: Record<string, unknown>;
    /** Attributes spread onto the rendered `<code>` element. */
    HTMLAttributes: Record<string, unknown>;
    /** Class prefix used when parsing/serializing the language (default `language-`). */
    languageClassPrefix: string;
    /** Write a stand-in file beside the note for an unnamed fence of a
     *  language with services (see `shadowPath`). Off by default: it puts
     *  files in the host's filesystem. */
    standIns: boolean;
    /** When each block's language server starts (codeblock's
     *  `languageServer`): `open` by default, `focus` to wait for the
     *  block's first focus. */
    languageServer: 'open' | 'focus';
    /** Finds files for each codeblock's toolbar (the editor's vault search). */
    search?: FileSearch;
    /** Creates, moves and deletes files for each codeblock's toolbar. */
    files?: FileOperations;
    /** Opens the shells of ```` ```terminal ```` fences (terminal.ts).
     *  Without it, they say how to link one (terminal.ts, `noShell`). */
    terminal?: TerminalHost;
    /** Without `terminal`: why there is none, in the host's words, shown
     *  in the block in place of how to link a host. */
    noTerminal?: string;
    /** The terminal history's windows (terminal-history.ts). */
    terminalHistory?: TerminalHistoryTiming;
}

/** markdown-it draws a fence's first info word alone (its class): a
 *  doodle's file is the second, and so is the file a terminal keeps its
 *  history in (terminal-history.ts), and words after any other language
 *  (`title="a"`) are the note's to keep, so the whole info string is kept
 *  on the `<code>` as `data-info`. Once per instance. */
function keepFenceInfo(markdownit: any): void {
    if (markdownit.__ezcoFenceInfo) return;
    markdownit.__ezcoFenceInfo = true;
    const fence = markdownit.renderer.rules.fence;
    markdownit.renderer.rules.fence = (tokens: any[], idx: number, options: any, env: any, self: any) => {
        const token = tokens[idx];
        const info = String(token.info ?? '').trim();
        if (/\s/.test(info)) token.attrSet('data-info', info);
        return fence(tokens, idx, options, env, self);
    };
}

/** Backticks for a fence around `code`: three, or one more than the
 *  longest bare run opening a line in it (backticks and nothing else, which
 *  is what a closing fence is), so a fence inside stays inside. A run with
 *  a language or a path after it (````ts`) can only open a fence, never
 *  close one, and needs nothing. */
export function fenceFor(code: string): string {
    let longest = 2;
    for (const run of code.match(/^ {0,3}`{3,}[ \t]*$/gm) ?? []) longest = Math.max(longest, run.trim().length);
    return '`'.repeat(longest + 1);
}

/** Who draws in a doodle here: the start of this device's key (a share's
 *  device, which signs the live changes too), else `local`. */
function doodleAuthor(editor: any): string {
    const id = (editor.storage as any).share?.options?.device?.id;
    return typeof id === 'string' && id ? id.replace(/[^\w-]/g, '').slice(0, 12) || 'local' : 'local';
}

/**
 * A doodle follows its file while the note is not live: a replica's strokes
 * taken in by the version log (a share's sync after drawing apart; storage
 * merges the two drawings, merge.ts) reach the sheet. Codeblock's views
 * hear only one another's saves (`fileChangeBus`), not a log's, so on a
 * change of the file's log this view's strokes not yet written are written
 * first (a write on the version before is merged with the head by the log,
 * not kept as a copy), then the head's text is given to the view as a
 * file's change (`fileChangeBus.notify`: no edit, the view's next save made
 * on that version). Live, the note's document carries the strokes and its
 * writer writes the file: nothing to take.
 *
 * TODO: the same for every named fence (a file edited on a replica while
 * not live is shown only once the note is read again); a text fence's
 * unsaved typing would need the change mapped under it, as the settings
 * view's `refreshCode` does.
 */
function followDoodleFile(editor: Editor, cm: EditorView): (() => void) | null {
    const persistence = persistenceOf(editor);
    const log = persistence?.options.versions as (FileVersions & { subscribe?(listener: (path: string) => void): () => void }) | undefined;
    const fs = persistence?.options.fs;
    if (!log?.subscribe || !fs) return null;
    let taking: Promise<void> = Promise.resolve();
    const live = () => !!(editor.storage as unknown as Record<string, { live?: boolean } | undefined>).liveSession?.live;
    return log.subscribe((changed) => {
        const path = cm.state.field(currentFileField, false)?.path;
        if (!path || changed.replace(/^\/+/, '') !== path.replace(/^\/+/, '') || live()) return;
        taking = taking.then(async () => {
            // A stroke or an Undo made during the awaits must not be written
            // over: the head is given to the view only while the view still
            // holds what was persisted; otherwise that edit is persisted too
            // (merged by the log) and the head read again.
            for (let tries = 0; tries < 8; tries++) {
                const before = cm.state.doc.toString();
                await persistFile(cm);
                const head = await log.head(path);
                if (!head || live()) return;
                const text = new TextDecoder().decode(await log.read(head));
                if (cm.state.doc.toString() !== before) continue;
                if (text !== before) fileChangeBus.notify(fs, path, text, null, head.id);
                return;
            }
        }).catch(() => {});
    });
}

/** Why this reader may not draw in a doodle, in a word, or null: a
 *  commenter's or a reader's share (a commenter's stroke is refused, not
 *  held as a suggestion: m4-doodle.md), a note only shown. */
function doodleRefusal(editor: any, cm: EditorView): string | null {
    const share = (editor.storage as any).share;
    if (share?.mayWrite?.() === false) {
        return share.state?.share?.role === 'comment'
            ? 'Drawing needs edit rights: you may comment on this note'
            : 'This share is read only: drawing needs edit rights';
    }
    if ((editor.storage as any).liveSession?.live && (editor.storage as any).liveSession?.readOnly?.()) return 'This share is read only: drawing needs edit rights';
    // A file still being read is read-only to CodeMirror for a moment
    // (codeblock's `fileReadOnly`): no refusal (the tools stay, nothing
    // flashes), and the press waits for it (`DoodleHost.reading`).
    const loading = !!cm.state.field(currentFileField, false)?.loading;
    if (editor.options.editable === false || (cm.state.readOnly && !loading)) return 'This drawing is only shown here';
    return null;
}

/** Write `text` to `path` unless the file is there: through the version
 *  log when it keeps the path (codeblock reads it from there). */
async function writeMissing(fs: VfsInterface, versions: FileVersions | undefined, path: string, text: string): Promise<void> {
    if (versions?.keeps(path)) {
        if (await versions.head(path)) return;
        const parent = dirname(path);
        if (parent) await fs.mkdir(parent, { recursive: true }).catch(() => {});
        await versions.put(path, null, text);
        return;
    }
    if (await fs.exists(path)) return;
    const parent = dirname(path);
    if (parent) await fs.mkdir(parent, { recursive: true }).catch(() => {});
    await fs.writeFile(path, text);
}

// ==============================================================================
// Self-fences: a fence naming the note it is in
// ==============================================================================
//
// A fence named by the note's own path (```` ```plan.md ```` in `plan.md`)
// would read the note's file into the note: every open doubled it, every
// save wrote the copy, and a self-fence read back held the note inside the
// note. The rule (docs/agent-2026-10-26/m4-self-reference.md): such a fence
// is a read-only window on the note's own Markdown as the editor holds it
// now (never the file), a region fence on those lines of it. Its body is
// never shown and nothing fills it: one made here (typed, named in the
// field, pasted) is empty, one read from the file or a peer is written back
// as read, so the Markdown round-trips. Keys typed in the window are
// dropped (read-only). Nesting stops at one level by construction: the
// window shows the note's source as text, and its own fence is one line of
// it.

/**
 * The open note's path on every fence named by a file, as a node decoration
 * (`data-note`): when the note's path changes (another note loaded, Save as,
 * a rename) the decoration does, so ProseMirror calls each such view's
 * `update` even for a node that did not change, and a view that was a
 * self-fence and no longer is (or the other way) is made again. The path is
 * read when the decorations are drawn: the persistence sets it before it
 * puts the new note in place.
 */
const noteDecorationsOf = new WeakMap<PMNode, { note: string; set: DecorationSet }>();
function noteDecorations(editor: Editor, type: NodeType) {
    return new Plugin({
        key: new PluginKey('selfFenceNote'),
        props: {
            decorations(state) {
                const note = persistenceOf(editor)?.options.filepath ?? '';
                const cached = noteDecorationsOf.get(state.doc);
                if (cached && cached.note === note) return cached.set;
                const found: Decoration[] = [];
                state.doc.descendants((node, pos) => {
                    if (node.type !== type) return true;
                    // A terminal too: its view must hear that the note under
                    // it changed (a fence equal to the one it was drawn for,
                    // in another note, is otherwise reused without a word,
                    // its shell still running), to tell a rename from
                    // another note (`update`, below).
                    if (node.attrs.file || isTerminal(node.attrs)) found.push(Decoration.node(pos, pos + node.nodeSize, { 'data-note': note }));
                    return false;
                });
                const set = DecorationSet.create(state.doc, found);
                noteDecorationsOf.set(state.doc, { note, set });
                return set;
            },
        },
    });
}

/**
 * The records of terminal blocks taken out of the note
 * (terminal-history.ts, `docs/terminal-history.md` section 7): no orphan
 * files pile up as terminals come and go.
 *
 * A record named by a fence of this note that no fence names any more is
 * deleted `HISTORY_ORPHAN_GRACE` later, or when the note is closed (another
 * loads, the editor goes), unless a fence names it again first: an undo or
 * a move brings a block back with its history. Not at once, and not at the
 * next save: a cut and a paste are two changes with a save between them.
 *
 * A load is never a removal (the document replaced is another note's), and
 * a record another note wrote is never this note's to delete
 * (`removeHistories`).
 */
function terminalRecordKeeper(editor: Editor, type: NodeType, grace = HISTORY_ORPHAN_GRACE) {
    const named = (doc: PMNode) => {
        const found = new Set<string>();
        doc.descendants((node) => {
            if (node.type !== type) return !node.isTextblock;
            if (isTerminal(node.attrs) && isHistoryPath(node.attrs.history)) found.add(node.attrs.history);
            return false;
        });
        return found;
    };
    return new Plugin({
        key: new PluginKey('terminalRecords'),
        view: (view) => {
            // Every record a fence of this note has named since it loaded,
            // and those no fence names now, each with its timer.
            let seen = named(view.state.doc);
            let note = persistenceOf(editor)?.options.filepath;
            const leaving = new Map<string, ReturnType<typeof setTimeout>>();
            const drop = (path: string, of: string | undefined) => {
                leaving.delete(path);
                seen.delete(path);
                const fs = persistenceOf(editor)?.options.fs;
                if (fs) void removeHistories(fs, [path], of);
            };
            // The note is closing: what it dropped goes now, except what
            // `kept` (the document taking its place) still names.
            const settle = (kept: Set<string>) => {
                for (const [path, timer] of leaving) {
                    clearTimeout(timer);
                    if (kept.has(path)) leaving.delete(path);
                    else drop(path, note);
                }
            };
            const offLoad = persistenceOf(editor)?.subscribe((event) => {
                if (event.type !== 'load') return;
                const now = named(editor.state.doc);
                settle(now);
                seen = now;
                note = persistenceOf(editor)?.options.filepath;
            });
            return {
                update(view, prev) {
                    if (view.state.doc === prev.doc || persistenceOf(editor)?.loadingFile) return;
                    const now = named(view.state.doc);
                    for (const path of now) {
                        seen.add(path);
                        const timer = leaving.get(path);
                        if (timer === undefined) continue;
                        clearTimeout(timer);
                        leaving.delete(path);
                    }
                    for (const path of seen) {
                        if (now.has(path) || leaving.has(path)) continue;
                        const of = note;
                        leaving.set(path, setTimeout(() => drop(path, of), grace));
                    }
                },
                destroy() {
                    offLoad?.();
                    settle(new Set());
                },
            };
        },
    });
}

/** The note's next path, while its own title bar moves it (Save as, Rename:
 *  `noteMoving`): taken when that path loads. */
const moving = new WeakMap<object, { from: string; to: string }>();

/**
 * The open note is being moved from `from` to `to` by its own toolbar (a
 * Save as writes its Markdown to `to`, a rename moves its file there; either
 * opens `to` next). A self-fence means "this note", so when `to` loads its
 * fences naming `from` are named `to` (an edit, saved like any: the Markdown
 * written names the note by its new name). Any other load forgets it.
 */
export function noteMoving(editor: Editor, from: string, to: string): void {
    moving.set(editor, { from, to });
}

/** On each load of the note: the move asked for (`noteMoving`), if it is
 *  this path's. */
function followMove(editor: Editor, type: NodeType, path: string): void {
    const move = moving.get(editor);
    moving.delete(editor);
    if (!move || !namesNote(move.to, path) || namesNote(move.from, path)) return;
    let view;
    try {
        view = editor.view;
    } catch {
        return;
    }
    const tr = view.state.tr;
    view.state.doc.descendants((node, pos) => {
        if (node.type !== type) return true;
        if (namesNote(node.attrs.file, move.from)) tr.setNodeMarkup(pos, undefined, { ...node.attrs, file: path });
        return false;
    });
    if (tr.docChanged) view.dispatch(tr.setMeta('addToHistory', false));
}

/** The note's Markdown for each document shown, as a self-fence shows
 *  it: every self-fence in it empty (a body read from the file is kept in
 *  the note and written back, but never shown, here either). Cached per
 *  document, so several self-fences serialize the note once per change. */
const markdownOfDoc = new WeakMap<PMNode, string>();
function noteMarkdown(editor: Editor): string {
    const doc = editor.state.doc;
    let md = markdownOfDoc.get(doc);
    if (md === undefined) {
        const markdown = (editor.storage as unknown as { markdown?: { getMarkdown(): string; serializer?: { serialize(doc: PMNode): string } } }).markdown;
        const note = persistenceOf(editor)?.options.filepath;
        const bodies: { from: number; to: number }[] = [];
        doc.descendants((node, pos) => {
            if (node.type.name !== 'ezcodeBlock') return true;
            if (node.content.size > 0 && namesNote(node.attrs.file, note)) bodies.push({ from: pos + 1, to: pos + node.nodeSize - 1 });
            return false;
        });
        if (bodies.length && markdown?.serializer) {
            const tr = editor.state.tr;
            for (const { from, to } of bodies.reverse()) tr.delete(from, to);
            md = markdown.serializer.serialize(tr.doc);
        } else {
            md = markdown?.getMarkdown() ?? '';
        }
        markdownOfDoc.set(doc, md);
    }
    return md;
}

/** What a self-fence shows: the note's Markdown, or its lines `from`-`to`
 *  (numbered as the file numbers them) for a region. */
function selfText(editor: Editor, region: { from: number; to: number } | null): string {
    const md = noteMarkdown(editor);
    return region ? md.split('\n').slice(region.from - 1, region.to).join('\n') : md;
}

/** A transaction that brings text into the note from the clipboard or a
 *  drop (ProseMirror's own paste, and `markdown-paste.ts`'s, which says so). */
const pastes = (tr: PMTransaction) => tr.getMeta('paste') === true || tr.getMeta(MARKDOWN_PASTE) === true || tr.getMeta('uiEvent') === 'paste' || tr.getMeta('uiEvent') === 'drop';

/**
 * A pasted or dropped self-fence comes in empty: the body pasted with it is
 * a copy of some note's text, which the window would never show, and which
 * would otherwise ride along in the file. A body read from the file or
 * arriving from a peer is left as it is (written back as read).
 */
function emptyPastedSelfFences(editor: Editor, type: NodeType) {
    return new Plugin({
        key: new PluginKey('selfFencePaste'),
        appendTransaction(transactions, _old, state) {
            if (!transactions.some((tr) => tr.docChanged && pastes(tr))) return null;
            const note = persistenceOf(editor)?.options.filepath;
            if (!note) return null;
            // Where the pasted text landed, in the document as it is now:
            // each pasting step's new range, mapped through the steps and
            // transactions after it.
            const landed: { from: number; to: number }[] = [];
            transactions.forEach((tr, k) => {
                if (!tr.docChanged || !pastes(tr)) return;
                tr.steps.forEach((step, i) => step.getMap().forEach((_from, _to, from, to) => {
                    let a = from, b = to;
                    const rest = [tr.mapping.slice(i + 1), ...transactions.slice(k + 1).map((t) => t.mapping)];
                    for (const m of rest) { a = m.map(a, -1); b = m.map(b, 1); }
                    landed.push({ from: a, to: b });
                }));
            });
            const bodies: { from: number; to: number }[] = [];
            for (const range of landed) state.doc.nodesBetween(range.from, range.to, (node, pos) => {
                if (node.type !== type) return true;
                if (node.content.size > 0 && namesNote(node.attrs.file, note) && !bodies.some((b) => b.from === pos + 1)) bodies.push({ from: pos + 1, to: pos + node.nodeSize - 1 });
                return false;
            });
            if (!bodies.length) return null;
            const tr = state.tr;
            for (const { from, to } of bodies.sort((a, b) => b.from - a.from)) tr.delete(from, to);
            return tr;
        },
    });
}

export const ExtendedCodeblock = Node.create<ExtendedCodeblockOptions>({
    name: 'ezcodeBlock', // Unique name for your node
    group: 'block', // Belongs to the 'block' group (like paragraph, heading)
    content: 'text*', // Can contain text content
    marks: '', // No marks (like bold, italic) allowed inside
    defining: true, // A defining node encapsulates its content
    code: true, // Indicates this node represents code
    isolating: true, // Content inside is isolated from outside editing actions

    addOptions() {
        return {
            // Long lines inside prose shouldn't force a horizontal scrollbar,
            // so embedded codeblocks soft-wrap by default. Override per-editor
            // via `ExtendedCodeblock.configure({ settings: { lineWrap: false } })`.
            settings: { lineWrap: true },
            standIns: false,
            languageServer: 'open',
            HTMLAttributes: {},
            languageClassPrefix: 'language-',
        };
    },

    addAttributes() {
        return {
            language: {
                // None: a fence with no info string is read as one and
                // written back as one (```` ``` ````). It was `'markdown'`,
                // which every plain fence gained on its first save. A block
                // with none is shown as plain text, as one typed with ```
                // always was.
                default: '',
                // A language, or the one a file's extension names.
                parseHTML: element => fenceInfo(element, this.options.languageClassPrefix ?? 'language-').language,
                // Render language back to HTML structure
                renderHTML: attributes => {

                    if (!attributes.language || attributes.language === 'plaintext') {
                        return {}; // No class needed for plaintext
                    }
                    return {
                        // Add class="language-js" (or ts, py etc) to the inner <code> tag
                        class: `language-${attributes.language}`,
                    }
                },
            },
            file: {
                default: null,
                // The file the block shows (and saves to).
                parseHTML: element => fenceInfo(element, this.options.languageClassPrefix ?? 'language-').file,
            },
            // Whether the block was read (from the note, or pasted): such a
            // block is the note's, never a stub of this session's that
            // Escape in its field may give up. Not rendered, so a block
            // copied within the editor is read again on the paste.
            fromNote: {
                default: false,
                rendered: false,
                parseHTML: () => true,
            },
            // A doodle fence's info string past its file (```` ```doodle a.svg x ````:
            // `x`), kept so the fence is written back as it was read. A
            // terminal's past its history link, or past `terminal` when
            // its second word is no link (kept, never followed). Any other
            // fence's past its language or file.
            infoRest: {
                default: null,
                rendered: false,
                parseHTML: (element) => {
                    const words = (element.querySelector('code')?.getAttribute('data-info') ?? '').trim().split(/\s+/);
                    if (words[0] === TERMINAL_LANGUAGE) return words.slice(isHistoryPath(words[1]) ? 2 : 1).join(' ') || null;
                    return words.slice(words[0] === DOODLE_LANGUAGE ? 2 : 1).join(' ') || null;
                },
            },
            // The file a terminal's history is kept in (terminal-history.ts):
            // ```` ```terminal .terminal/k3x9qa7b.log ````, the info string's
            // second word, and only a word of that exact shape (the word
            // comes from the note, and the terminal writes and deletes the
            // file it names). Not `file`: codeblock would open it as the
            // fence's text, and a terminal is a fence with none. Not
            // rendered: a block copied and pasted is another terminal, and
            // takes a record of its own.
            history: {
                default: null,
                rendered: false,
                parseHTML: (element) => {
                    const words = (element.querySelector('code')?.getAttribute('data-info') ?? '').trim().split(/\s+/);
                    return words[0] === TERMINAL_LANGUAGE && isHistoryPath(words[1]) ? words[1] : null;
                },
            },
            lines: {
                default: null,
                // Which of the file's lines the block shows (`L40-L80`), as
                // they are numbered in the file now; null for all of them.
                parseHTML: element => fenceInfo(element, this.options.languageClassPrefix ?? 'language-').lines,
                renderHTML: () => ({}),
            },
        };
    },


    addStorage() {
        return {
            markdown: {
                serialize(state, node) {

                    // A fence longer than any the code holds (a file of Markdown
                    // with fences in it), so the code stays one block when read.
                    const fence = fenceFor(node.textContent);
                    // The info string's further words, as they were read.
                    const rest = node.attrs.infoRest ? ` ${node.attrs.infoRest}` : '';
                    if (node.attrs.language === DOODLE_LANGUAGE && node.attrs.file) {
                        state.write(`${fence}${DOODLE_LANGUAGE} ${node.attrs.file}${rest}\n`);
                    } else if (node.attrs.file) {
                        state.write(`${fence}${node.attrs.file}${node.attrs.lines ? `#${node.attrs.lines}` : ''}${rest}\n`);
                    } else if (node.attrs.language === TERMINAL_LANGUAGE && (node.attrs.history || node.attrs.infoRest)) {
                        // A terminal's history link, and any words after it.
                        state.write(`${fence}${TERMINAL_LANGUAGE}${node.attrs.history ? ` ${node.attrs.history}` : ''}${rest}\n`);
                    } else {
                        state.write(fence + (node.attrs.language ? `${node.attrs.language}${rest}` : "") + "\n");
                    }
                    // An empty body writes no line: `state.text('')` would
                    // still put down the container's prefix (a quote's
                    // `> `, an item's indent) as a line of its own, which
                    // reads back as a body of one blank line.
                    if (node.textContent) state.text(node.textContent, false);
                    state.ensureNewLine();
                    state.write(fence);
                    state.closeBlock(node);
                },
                parse: {
                    setup(markdownit) {
                        markdownit.set({
                            langPrefix: this.options.languageClassPrefix ?? 'language-',
                        });
                        keepFenceInfo(markdownit);
                    },
                    updateDOM(element) {
                        element.innerHTML = element.innerHTML.replace(/\n<\/code><\/pre>/g, '</code></pre>')
                    },
                },
            } as MarkdownNodeSpec
        }
    },

    // How to parse this node from HTML
    parseHTML() {
        return [
            {
                tag: 'pre', // Matches <pre> elements
                // Optional: preserveWhitespace: 'full', // Keep all whitespace
                // Ensure it has a <code> tag directly inside for specificity
                contentElement: 'code', // Tell tiptap content is inside the code tag
            },
        ];
    },

    // How to render this node back to HTML
    renderHTML({ HTMLAttributes }) {
        // mergeAttributes correctly handles the language attribute rendering defined above
        // It renders a <pre> tag, and inside it a <code> tag with the language class
        return ['pre', ['code', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0]];
        // The '0' is a "hole" where the content (text) will be rendered
    },

    // Register input rules (e.g., ``` or ~~~ at the start of a line)
    // Shift+ArrowUp/Down from the prose beside a fence: the selection runs
    // over the fence (and the group of fences it stands in) to the next
    // prose block's near edge. The fence's node view is CodeMirror inside
    // `contenteditable="false"`: Chromium's native extension stops at it
    // (the selection never got past the paragraph's start or end:
    // accept-ps-1-fence), and a head put inside the code would reach the
    // node view's `setSelection`, which focuses its field. Firefox went
    // through natively, line by line into the code; both now take the
    // fence whole, as a drag over it does. Where no prose lies beyond (a
    // fence that starts or ends the note), the native key is left alone.
    // A press on the note just under a code window (the empty paragraph
    // after it, or the note's own padding when the window ends the note)
    // places the caret in the note. Chromium resolved such a press to the
    // nearest text, which for a window is in it (its bar's: a doodle's
    // code is hidden), so the caret went into the fence and the
    // node view's `setSelection` focused the file-name field, where typing
    // offered to rename the file (accept-dd-n-two-doodles-one-note).
    // Under a window ending the note, a paragraph is put there for the
    // caret, as Firefox did.
    addProseMirrorPlugins() {
        const type = this.type;
        return [
            // Self-fences (above): a pasted one comes in empty; each named
            // fence carries the note's path.
            emptyPastedSelfFences(this.editor, this.type),
            noteDecorations(this.editor, this.type),
            terminalRecordKeeper(this.editor, this.type, this.options.terminalHistory?.orphanGrace),
            new Plugin({
                // A capturing listener on the editable, ahead of
                // ProseMirror's own: the press is taken before the
                // browser places a caret, and ProseMirror never sees it.
                view: (view) => {
                    const press = (event: MouseEvent): boolean => {
                            const target = event.target as HTMLElement | null;
                            if (event.button !== 0 || !view.editable || !target || !view.dom.contains(target) || target.closest('.cm-editor')) return false;
                            const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
                            if (!at) return false;
                            let pos: number | null = null;
                            let tr = view.state.tr;
                            if (target !== view.dom) {
                                // An empty textblock right after a window:
                                // ProseMirror resolves the press to it, but
                                // Chromium puts its caret in the window's
                                // bar (the nearest text), and that caret,
                                // read back, is the fence's.
                                try {
                                    pos = view.posAtDOM(target, 0);
                                } catch {
                                    return false;
                                }
                                const $pos = view.state.doc.resolve(pos);
                                if (!$pos.parent.isTextblock || $pos.parent.type === type || $pos.parent.content.size > 0) return false;
                                const before = view.state.doc.resolve($pos.before()).nodeBefore;
                                if (before?.type !== type) return false;
                            } else {
                                if (view.state.doc.resolve(at.pos).parent.type !== type) return false;
                                // The note's own box under a window (its
                                // padding, the gap before the next block):
                                // the next textblock's start, or a new
                                // paragraph after the window when none follows.
                                const $at = view.state.doc.resolve(at.pos);
                                const fencePos = $at.before();
                                const fence = view.state.doc.nodeAt(fencePos);
                                const fenceDom = view.nodeDOM(fencePos) as HTMLElement | null;
                                if (!fence || !fenceDom || event.clientY <= fenceDom.getBoundingClientRect().bottom) return false;
                                const after = fencePos + fence.nodeSize;
                                const next = Selection.findFrom(view.state.doc.resolve(after), 1, true);
                                if (next instanceof TextSelection && next.$from.parent.type !== type) {
                                    pos = next.from;
                                } else {
                                    try {
                                        tr = tr.insert(after, view.state.schema.nodes.paragraph.create());
                                    } catch {
                                        return false;
                                    }
                                    pos = after + 1;
                                }
                            }
                            event.preventDefault();
                            view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos)));
                            view.focus();
                            return true;
                    };
                    const listener = (event: MouseEvent) => {
                        if (press(event)) event.stopImmediatePropagation();
                    };
                    view.dom.addEventListener('mousedown', listener, true);
                    return { destroy: () => view.dom.removeEventListener('mousedown', listener, true) };
                },
            }),
        ];
    },

    addKeyboardShortcuts() {
        const across = (dir: -1 | 1) => () => {
            const { view, state } = this.editor
            const { selection } = state
            if (!(selection instanceof TextSelection)) return false
            const $head = selection.$head
            if (!$head.parent.isTextblock || $head.parent.type === this.type || $head.depth < 1) return false
            if (!view.endOfTextblock(dir < 0 ? 'up' : 'down')) return false
            // Over every fence standing on that side, side by side.
            let edge = dir < 0 ? $head.before() : $head.after()
            let crossed = false
            for (;;) {
                const $edge = state.doc.resolve(edge)
                const node = dir < 0 ? $edge.nodeBefore : $edge.nodeAfter
                if (!node || node.type !== this.type) break
                edge += dir * node.nodeSize
                crossed = true
            }
            if (!crossed) return false
            const beyond = Selection.findFrom(state.doc.resolve(edge), dir, true)
            if (!beyond || beyond.$head.parent.type === this.type) return false
            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, selection.anchor, beyond.head)).scrollIntoView())
            return true
        }
        return { 'Shift-ArrowUp': across(-1), 'Shift-ArrowDown': across(1) }
    },

    addInputRules() {
        const parseLanguageAttributes = (input: string | undefined) => {
            if (!input) return { language: 'markdown' };

            // If input contains a dot, treat it as a filename, and
            // `file#L40-L80` as some of its lines
            if (input.includes('.')) {
                const hash = input.indexOf('#');
                const range = hash > 0 ? lineRange(input.slice(hash + 1)) : null;
                const file = range ? input.slice(0, hash) : input;
                const ext = file.split('.').pop()?.toLowerCase() || '';
                const lang = extOrLanguageToLanguageId[ext as ExtensionOrLanguage] || 'markdown'
                return { file, lines: range ? formatLineRange(range) : null, language: lang };
            }

            // Otherwise, check if it's a language name
            const matchingLanguage = Object.entries(extOrLanguageToLanguageId).find(([ext, lang]) => {
                return lang.includes(input) || ext === input;
            })

            if (matchingLanguage) {
                return { language: matchingLanguage[1], file: null };
            }

            return { language: 'markdown' };
        };

        // Turn the matched "```"/"```lang" trigger into a codeblock.
        //
        // The default `textblockTypeInputRule` only converts the current
        // textblock in place. That fails inside a list item, whose schema
        // (`paragraph block*`) requires a *leading paragraph* — you can't
        // replace that required paragraph with a codeblock. So when an
        // in-place conversion isn't valid but we're inside a list item,
        // insert the codeblock as the next block *within* the item. It
        // then renders indented to the item's level (an "indented
        // codeblock") and round-trips to markdown as a fenced block nested
        // under the list item.
        const codeblockType = this.type;
        const applyCodeblock = (
            state: any,
            range: { from: number; to: number },
            attrs: Record<string, unknown>,
        ): null | void => {
            const { tr } = state;
            const $start = state.doc.resolve(range.from);
            const type = codeblockType as NodeType;

            const canReplaceInPlace = $start
                .node(-1)
                .canReplaceWith($start.index(-1), $start.indexAfter(-1), type);

            // A file named as the fence is typed (```example.ts): named
            // here, as one named in its field is (live, fence-files.ts reads
            // a covered file's text into it).
            if (typeof attrs.file === 'string' && attrs.file) tr.setMeta(NAMED_HERE, attrs.file);
            if (canReplaceInPlace) {
                tr.delete(range.from, range.to).setBlockType(range.from, range.from, type, attrs);
                // Apart from a code block above it: the block's own "+"
                // joins its group (code-tabs.ts).
                keepApartFromCodeAbove(tr);
                return;
            }

            const containerName = $start.node(-1)?.type.name;
            if (containerName !== 'listItem' && containerName !== 'taskItem') {
                // Nowhere valid to put a codeblock here — leave the text as
                // typed rather than silently swallowing it.
                return null;
            }

            const node = type.createAndFill(attrs);
            if (!node) return null;

            // ``` typed in a new, empty item after another (Enter at the end
            // of "- an item", then ```): the reader is writing code under
            // that item, not a bullet with nothing on it. The item cannot
            // start with the fence (its schema wants a paragraph first), so
            // the empty item goes and the fence becomes the last block of
            // the item before it: `- an item\n\n  ```ts`, still in the list,
            // at its indent. The first item of a list keeps the rule below
            // (an empty paragraph, then the fence): there is no item before
            // it to take the code.
            // TODO: a list item whose schema allowed a leading code block
            // would let the fence replace the empty paragraph in place.
            const item = $start.node(-1);
            const list = $start.node(-2);
            const itemIndex = $start.index(-2);
            const onlyTrigger = $start.parent.content.size === range.to - range.from && item.childCount === 1;
            if (onlyTrigger && list && itemIndex > 0 && list.child(itemIndex - 1).type === item.type) {
                const itemPos = $start.before(-1);
                tr.delete(itemPos, $start.after(-1));
                // The previous item ends where the deleted one began: its
                // last block slot is just inside its closing token.
                const insertAt = itemPos - 1;
                tr.insert(insertAt, node);
                tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 1)));
                return;
            }

            // Drop the trigger text, then insert the codeblock as the
            // sibling block right after the (now possibly empty) paragraph.
            tr.delete(range.from, range.to);
            const $pos = tr.doc.resolve(tr.mapping.map(range.from));
            const insertAt = $pos.after($pos.depth);
            tr.insert(insertAt, node);
            // Park the selection inside the new codeblock so its NodeView
            // takes focus (empty codeblocks open their language toolbar).
            tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 1)));
        };

        return [
            // ```language + space — more specific, checked first. Tildes
            // open a fence as backticks do (CommonMark's other fence; the
            // maintainer types ~~~, m5 suggest item 2).
            new InputRule({
                find: /^(?:```|~~~)([^\s`~]+)\s$/,
                handler: ({ state, range, match }) =>
                    applyCodeblock(state, range, parseLanguageAttributes(match[1]?.trim())),
            }),
            // ``` alone — triggers immediately on the third backtick
            new InputRule({
                find: /^(?:```|~~~)$/,
                handler: ({ state, range }) =>
                    applyCodeblock(state, range, { language: '' }),
            }),
        ];
    },

    addNodeView() {
        // Snapshot the configured defaults; `lineWrap: true` unless a
        // consumer overrode it via `configure({ settings })`.
        const codeblockSettings = { lineWrap: true, ...(this.options.settings || {}) };
        return ({ editor, node, getPos, innerDecorations }: any) => {
            const { view, schema } = editor;
            let updating = false;
            let cm: EditorView;
            // A fence naming the note it is in (see "Self-fences" above):
            // a read-only window on the note's Markdown, nothing read or
            // written, nothing forwarded. Fixed for the view: a name given
            // or taken away in its field builds the block again.
            const notePath = () => persistenceOf(editor)?.options.filepath;
            const self = namesNote(node.attrs.file, notePath());

            // A fence naming a file the open share does not cover (5b): the
            // block shows the file, read from the file, but none of its text
            // ever goes into the note (whose fence bodies travel with the
            // share, live or synced), and the note's body is never pushed
            // into the block (which would write it over the file). Asked of
            // the share at each turn: a share made after the block was.
            // `opened`: the file the block's field opened, which the note
            // may not name (live, the field's choice stays the block's: a
            // fence typed live and named in its field read the file in and
            // sent it, its node never named).
            const outsideShare = (opened?: string | null) => [node.attrs.file, opened].some((path) => !!path && (editor.storage as any).share?.covers?.(path) === false)
            // Live, the block is `detached` (its name without its file: the
            // text is the shared document's) unless it names a file outside
            // the share that this replica holds: that one is shown from disk,
            // read-only, and none of it goes into the note (5b). A file this
            // replica does not hold (a peer proposing a new one, a joiner's
            // fence) has no private text to keep: detached, typed and sent.
            // Settled once the filesystem is there (below); detached until.
            let detachedHere = !!(editor.storage as any).liveSession?.live && !outsideShare()
            const privateView = () => !detachedHere
            // A joiner's view of a fence withheld by the vault's holder.
            let withheld = false
            const forwardUpdate = (cmView: EditorView, update: ViewUpdate) => {
                if (updating) return
                // A self-fence's text is the note's own, shown: none of it
                // (nor its caret, in text the node does not hold) is the note's.
                if (self) return
                // A fence just pointed at the note in its field read the
                // note's file: that read never goes into the note (the block
                // is made again as a self-fence, `syncFileAttrs`).
                if (update.docChanged && namesNote(update.state.field(currentFileField, false)?.path, notePath())) return
                // A file outside the share shown from disk: nothing of it
                // goes into the note (5b). A detached block (live, no such
                // file here) is the note's text and goes on as any.
                if (privateView() && outsideShare(update.state.field(currentFileField, false)?.path)) return
                // A block hidden behind another tab (code-tabs.ts) never
                // moves the note's caret: it may still hold the focus just
                // after the tab was chosen, and its selection, forwarded
                // (with the tabs refresh, or a focus change batched into it),
                // would read as the caret leaving the group.
                if (hiddenDrawn && !update.docChanged) return
                // Allow forwarding updates even when not focused during initial file loading
                // This ensures that asynchronously loaded file content gets propagated to ProseMirror
                const pos = getPos()
                if (pos === undefined) return

                let offset = pos + 1, { main } = update.state.selection
                let selFrom = offset + main.from, selTo = offset + main.to
                let pmSel = view.state.selection

                // A file's text arriving as the block already has it (its
                // fence body, or a stand-in written from it) changes nothing
                // in the note: no transaction, so nothing to save.
                const same = update.docChanged && update.state.doc.toString() === view.state.doc.nodeAt(pos)?.textContent
                if (same && !cmView.hasFocus) return

                if ((update.docChanged && !same) || pmSel.from != selFrom || pmSel.to != selTo) {
                    let tr = view.state.tr

                    // Ensure we're working within valid document bounds
                    const docLength = tr.doc.content.size

                    if (!same) update.changes.iterChanges((fromA, toA, fromB, toB, text) => {
                        const replaceFrom = offset + fromA
                        const replaceTo = offset + toA

                        // Validate positions are within bounds
                        if (replaceFrom < 0 || replaceTo > docLength || replaceFrom > replaceTo) {
                            console.warn('Invalid position range, skipping change:', { replaceFrom, replaceTo, docLength })
                            return
                        }

                        if (text.length)
                            tr.replaceWith(replaceFrom, replaceTo, schema.text(text.toString()))
                        else
                            tr.delete(replaceFrom, replaceTo)
                        offset += (toB - fromB) - (toA - fromA)
                    })

                    // A file's contents arriving (kept out of CodeMirror's
                    // history) are kept out of the note's too: undoing them
                    // would be an edit, and would write the lines the note
                    // had back over the file's.
                    if (update.transactions.length && update.transactions.every((t) => t.annotation(Transaction.addToHistory) === false)) {
                        tr.setMeta('addToHistory', false)
                        tr.setMeta(fileReadMeta, true)
                    }

                    // The note's caret follows CodeMirror's only while CodeMirror
                    // holds the focus. A change made without it (a file's text
                    // arriving as the note loads, seconds later in Firefox) maps
                    // the note's selection instead: setting it to CodeMirror's put
                    // the caret into this block, and with the note focused (it
                    // takes the focus on mount, or the reader had just clicked)
                    // ProseMirror called `setSelection` below, which focused the
                    // toolbar's field and scrolled the page to it.
                    if (cmView.hasFocus) {
                        const finalDocLength = tr.doc.content.size
                        const clampedSelFrom = Math.max(0, Math.min(selFrom, finalDocLength))
                        const clampedSelTo = Math.max(0, Math.min(selTo, finalDocLength))

                        if (clampedSelFrom <= finalDocLength && clampedSelTo <= finalDocLength) {
                            tr.setSelection(TextSelection.create(tr.doc, clampedSelFrom, clampedSelTo))
                        }
                    }

                    view.dispatch(tr)
                }
            }

            const maybeEscape = (unit: any, dir: any) => {
                let { state } = cm, { main }: any = state.selection
                if (!main.empty) return false
                if (unit == "line") main = state.doc.lineAt(main.head)
                if (dir < 0 ? main.from > 0 : main.to < state.doc.length) return false

                // ArrowUp from first line: focus toolbar instead of escaping to ProseMirror
                if (dir < 0) {
                    const toolbarInput = cm.dom.querySelector<HTMLInputElement>('.cm-toolbar-input');
                    if (toolbarInput) {
                        toolbarInput.focus();
                        return true;
                    }
                }

                // @ts-ignore
                let targetPos = getPos() + (dir < 0 ? 0 : node.nodeSize)
                let selection = Selection.near(view.state.doc.resolve(targetPos), dir)
                let tr = view.state.tr.setSelection(selection).scrollIntoView()
                view.dispatch(tr)
                view.focus()
                return true;
            }

            const maybeExit = () => {
                // When the codeblock lives inside a list item, "exiting" it
                // should continue the list — add a new sibling list item
                // after the current one and drop the cursor into it. This is
                // the intuitive counterpart to pressing Enter in a list.
                // (The default `exitCode` only adds a paragraph *inside* the
                // current item, and won't fire at all when there's no block
                // after the codeblock — so Shift-Enter felt like it did
                // nothing for indented codeblocks.)
                const pos = getPos();
                if (pos !== undefined) {
                    const $pos = view.state.doc.resolve(pos);
                    let liDepth = -1;
                    for (let d = $pos.depth; d > 0; d--) {
                        const name = $pos.node(d).type.name;
                        if (name === 'listItem' || name === 'taskItem') { liDepth = d; break; }
                    }
                    if (liDepth >= 0) {
                        const itemType = $pos.node(liDepth).type;
                        const attrs = itemType.name === 'taskItem' ? { checked: false } : null;
                        const newItem = itemType.createAndFill(attrs);
                        if (newItem) {
                            const insertAt = $pos.after(liDepth);
                            const tr = view.state.tr.insert(insertAt, newItem);
                            tr.setSelection(Selection.near(tr.doc.resolve(insertAt + 1)));
                            view.dispatch(tr.scrollIntoView());
                            view.focus();
                            return true;
                        }
                    }
                }

                if (!exitCode(view.state, view.dispatch)) return false;
                view.focus();
                return true;
            }

            const maybeDelete = () => {
                // if the codeblock is empty, delete it and move our cursor to the previous position
                // (a self-fence's node is empty but its window is not:
                // Backspace in it is a key dropped, as any other)
                if (node.textContent.length == 0 && !self) {
                    const pos = getPos();

                    if (pos !== undefined) {
                        let selection = Selection.near(view.state.doc.resolve(pos), -1)
                        let tr = view.state.tr.setSelection(selection).scrollIntoView()
                        tr.delete(pos, pos + node.nodeSize)
                        view.dispatch(tr)
                        view.focus()
                        return true;
                    }
                }
                return false;
            }

            const codemirrorKeymap = () => {
                return [
                    { key: "Backspace", run: maybeDelete },
                    { key: "ArrowUp", run: () => maybeEscape("line", -1) },
                    { key: "ArrowLeft", run: () => maybeEscape("char", -1) },
                    { key: "ArrowDown", run: () => maybeEscape("line", 1) },
                    { key: "ArrowRight", run: () => maybeEscape("char", 1) },
                    { key: "Shift-Enter", run: maybeExit },
                    { key: "Ctrl-Enter", run: maybeExit },
                    // A self-fence's window takes the undo keys and does
                    // nothing: nothing typed there is kept, and the note's
                    // history (an edit elsewhere) is not what a key pressed
                    // in the window means.
                    {
                        key: "Ctrl-z", mac: "Cmd-z",
                        run: () => self || undo(view.state, view.dispatch)
                    },
                    {
                        key: "Shift-Ctrl-z", mac: "Shift-Cmd-z",
                        run: () => self || redo(view.state, view.dispatch)
                    },
                    {
                        key: "Ctrl-y", mac: "Cmd-y",
                        run: () => self || redo(view.state, view.dispatch)
                    }
                ] as KeyBinding[]
            }

            // Keep the ProseMirror node's `file`/`language` attributes in
            // sync with the codeblock's live state. The filename can change
            // *inside* CodeMirror — when the user picks/creates a file via
            // the codeblock toolbar it updates `currentFileField` but not
            // the PM node. Without this sync the node attr stays stale, so
            // (a) the file is dropped from serialized markdown and (b) if
            // the NodeView is ever recreated (e.g. an edit to a sibling
            // list item reflows the list) it reloads from the stale attr
            // and loses the filename + syntax/semantic highlighting.
            // A region's lines move in their file (added above, found where
            // they went) and grow or shrink with edits: `lines` follows.
            /** The stand-in file of an unnamed fence, once it has one. */
            let shadow: string | null = null;
            const syncFileAttrs = (update: ViewUpdate) => {
                if (updating) return;
                // In live mode the block holds its name without the file
                // (codeblock's `detached`, below): a name given in the field
                // is the fence's, and reaches the others with the note; its
                // lines stay the note's (no region is read live). A file the
                // share does not cover that this replica holds is shown from
                // disk (5b: `privateView`), the note keeping its name and
                // none of its text: its name syncs too.
                const next = update.state.field(currentFileField, false);
                if (!next || next.loading) return;
                // A stand-in is the fence's for language services only: the
                // fence stays unnamed in the note.
                if (shadow !== null && next.path === shadow) return;
                const prev = update.startState.field(currentFileField, false);
                const region = update.state.field(regionField, false) ?? null;
                if (prev && prev.path === next.path && prev.language === next.language &&
                    region === (update.startState.field(regionField, false) ?? null)) return;

                const pos = getPos();
                if (pos === undefined) return;
                const current = view.state.doc.nodeAt(pos);
                if (!current || current.type !== node.type) return;

                const newFile = next.path ?? null;
                // A doodle stays one whatever its file's extension says
                // (an `.svg` reads as XML): renamed in its field, it draws
                // the file named.
                const newLang = current.attrs.language === DOODLE_LANGUAGE && newFile ? DOODLE_LANGUAGE : next.language ?? current.attrs.language ?? 'markdown';
                const newLines = live ? current.attrs.lines ?? null : region ? formatLineRange(region) : null;
                if (current.attrs.file === newFile && current.attrs.language === newLang && current.attrs.lines === newLines) return;
                // The same language under another name (`ts` for `javascript`)
                // is no change: a note is not rewritten for being opened.
                const id = (lang: unknown) => extOrLanguageToLanguageId[String(lang ?? '').toLowerCase() as ExtensionOrLanguage] ?? lang;
                if (current.attrs.file === newFile && current.attrs.lines === newLines && id(current.attrs.language) === id(newLang)) return;

                const tr = view.state.tr.setNodeMarkup(pos, undefined, {
                    ...current.attrs,
                    file: newFile,
                    language: newLang,
                    lines: newLines,
                });
                // Named for the note itself, or a self-fence named for another
                // file: the block is made again as its kind. One becoming a
                // self-fence is emptied (an edit, undoable): a self-fence
                // holds nothing of its own. The caret goes after it, as the
                // old view's field (which held the focus) goes with it.
                if (namesNote(newFile, notePath()) !== self) {
                    if (!self && current.content.size) tr.delete(pos + 1, pos + current.nodeSize - 1);
                    const made = tr.doc.nodeAt(pos)!;
                    tr.setSelection(Selection.findFrom(tr.doc.resolve(pos + made.nodeSize), 1, true) ?? Selection.near(tr.doc.resolve(pos + made.nodeSize), -1));
                    view.dispatch(tr);
                    view.focus();
                    return;
                }
                // Named here, in this field (live: the writer's consent to
                // make the file, fence-files.ts).
                if (newFile && current.attrs.file !== newFile) tr.setMeta(NAMED_HERE, newFile);
                // Where the lines are is the file's doing, not an edit to undo.
                if (current.attrs.file === newFile && current.attrs.language === newLang) tr.setMeta('addToHistory', false);
                // An unnamed block given a language with services (the
                // toolbar's "Create new file", its naming skipped) is built
                // again so it gets its stand-in file, as a fence of that
                // language read from the note would: this view was made
                // without one. The new view takes the focus (not the
                // toolbar, as a fence just typed would).
                const standIn = newFile === null && current.attrs.file === null && this.options.standIns && shadowPath(tr.doc, pos, tr.doc.nodeAt(pos)!, persistenceOf(editor)?.options.filepath) !== null;
                if (standIn) {
                    adoptingStandIn.add(tr.doc.nodeAt(pos)!);
                    view.dispatch(tr);
                    return;
                }
                // Live, a name outside the share: the block is made again, so
                // it is the right kind (`detachedHere`): this replica's own
                // file shown from disk (and kept out of the note), or, named
                // here for a file this replica does not hold, still detached
                // (`namedHere`: the caret may be in the field, not the block).
                if (live && newFile && current.attrs.file !== newFile && outsideShare(newFile)) {
                    const made = tr.doc.nodeAt(pos)!;
                    namedHere.add(made);
                    // The caret after the block, in the note: the old view (and
                    // its field, which held the focus) goes, and a selection
                    // left inside the new one sent every later focus into its
                    // field (a click elsewhere in the note typed into it). A
                    // detached block takes the focus back into its code below.
                    const after = Selection.findFrom(tr.doc.resolve(pos + made.nodeSize), 1, true) ?? Selection.near(tr.doc.resolve(pos + made.nodeSize), -1);
                    tr.setSelection(after);
                    view.dispatch(tr);
                    return;
                }
                updating = true;
                try {
                    view.dispatch(tr);
                } finally {
                    updating = false;
                }
            };

            // In an editor that only shows (a comment's text in a card, an
            // embedded note), the code is only shown too: nothing typed, and
            // a fence named by a file never written through to it. The
            // option, not `editor.isEditable`: the node views of a note given
            // at creation are built before the editor has its view, when
            // `isEditable` is still false.
            // A live session runs (`live/sync-plugin.ts`): the CRDT is the
            // note's source of truth, so a fence named by a file neither
            // reads it nor writes it (each replica re-reading it would be an
            // edit by everyone who opens the note), and an unnamed one gets
            // no stand-in. The block shows its body as the note has it.
            const live = !!(editor.storage as any).liveSession?.live;
            // A share's reader or commenter may write none of its files
            // (`share.mayWrite`): opening writes nothing (a missing file is
            // not created, no stand-in is written), and a fence named by a
            // file only shows it, as an edit could not be saved. Live, the
            // fence is the note's text, which a commenter suggests changes to.
            const mayWrite = (editor.storage as any).share?.mayWrite?.() !== false;
            // Outside the share (above): a window on a file of this replica's
            // own, read-only while live (an edit there would reach no one)
            // and for anyone whose files are the share's store (a joiner:
            // it holds no such file, sees the fence empty, writes none).
            const outside = outsideShare();
            const inShareStore = !!persistenceOf(editor)?.options.fs && persistenceOf(editor)?.options.fs === (editor.storage as any).share?.state?.share?.store;
            const shown = editor.options.editable === false || (!mayWrite && !live && node.attrs.file) || (outside && (live || !mayWrite || inShareStore)) ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [];
            // Create initial state without codeblock extension
            const initialState = EditorState.create({
                doc: node.textContent || '',
                extensions: [
                    keymap.of(codemirrorKeymap()),
                    basicSetup,
                    EditorView.updateListener.of((update) => { forwardUpdate(cm, update) }),
                    ...shown,
                    // A terminal's code is hidden from the start (`hideCode`).
                    hiddenCode.of(isTerminal(node.attrs) || isDoodle(node.attrs) ? notEditable : []),
                    // Others' carets and suggestions (code-inner.ts), drawn
                    // before the file is there too.
                    collab(),
                ]
            });

            cm = new EditorView({ state: initialState });
            // Its file's unsaved edits came or went: the group's strips say
            // it on its tab (the dot), each drawn again (code-tabs.ts).
            const offUnsaved = onUnsavedChange(cm, () => {
                const pos = getPos();
                if (pos !== undefined && !destroyed) refreshCodeTabs(editor.view, pos);
            });

            // What the note's decorations inside this fence ask CodeMirror
            // to draw (code-inner.ts: the others' carets and selections,
            // suggestions and their controls): handed to codeblock's
            // drawing whenever they change. `updating`: the dispatch is no
            // edit or caret of this reader's, and must not move the note's
            // caret (forwardUpdate).
            let inner = innerDecorations;
            let innerDrawn: string | null = null;
            let innerQueued = false;
            const drawInner = (force = false) => {
                const { carets, suggestions, signature } = innerDrawings(inner);
                if (!force && signature === innerDrawn) return;
                innerDrawn = signature;
                const was = updating;
                updating = true;
                try {
                    cm.dispatch({ effects: [setPeerCarets.of(carets), setCodeSuggestions.of(suggestions)] });
                } finally {
                    updating = was;
                }
            };
            drawInner(true);
            const dom = cm.dom;
            // A fence of the note, at any depth, which the window chrome
            // (styles.ts) keys off: the front matter's editor and the
            // code host are CodeMirror too and are not windows. CodeMirror
            // rewrites the element's class, never this attribute.
            dom.setAttribute('data-fence', '');
            // A window on the note itself (tests, a host's styles).
            if (self) dom.setAttribute('data-self-fence', '');
            // A terminal's code and a folded block's are laid out with no
            // height (styles.ts), so the gutter keeps its width. Laid out,
            // Firefox could put its caret in that zero-high text on
            // ArrowDown, and keys typed went into the hidden body (a
            // terminal's `kept` became `keabcpt`): hidden, the code is not
            // editable (`contenteditable="false"`, an island the caret steps
            // over, as it did over `display: none`) and `inert`.
            let codeHidden = isTerminal(node.attrs) || isDoodle(node.attrs);
            const hideCode = (folded: boolean) => {
                const hidden = terminalBlock || doodleBlock || folded;
                if (cm.scrollDOM.inert !== hidden) cm.scrollDOM.inert = hidden;
                if (hidden === codeHidden) return;
                codeHidden = hidden;
                cm.dispatch({ effects: hiddenCode.reconfigure(hidden ? notEditable : []) });
            };

            // A ```terminal fence (terminal.ts): the same window, a shell
            // where the code would be. The code (the fence's body, kept
            // as it was read) stays in CodeMirror, hidden; the terminal's
            // box goes after the scroller, in the editor's element, which
            // CodeMirror leaves alone (it observes only its content).
            const terminalBlock = isTerminal(node.attrs);
            let terminal: MountedTerminal | null = null;
            let terminalBox: HTMLElement | null = null;
            // The terminal's history (terminal-history.ts): the record its
            // fence names, in the note's own filesystem. Kept only for a
            // note that is a file (an editor given text alone has nowhere
            // to keep one) and while `terminal.history` is on, read at
            // each use so the setting takes effect at once.
            let terminalNote = notePath();
            // Where the note is and whether records are kept, as last
            // known: the block's last write is made as the editor goes,
            // when its storage may already be taken down.
            let terminalAt: { fs: VfsInterface | undefined; note: string | undefined; on: boolean } = { fs: undefined, note: undefined, on: true };
            let terminalGone = false;
            const terminalWhere = () => {
                // (Once this view is going, nothing is read again: the
                // settings taken down answer with their defaults.)
                const gone = terminalGone || editor.isDestroyed;
                const persistence = gone ? undefined : persistenceOf(editor);
                const settings = gone ? undefined : settingsOf(editor);
                if (persistence?.options.fs && persistence.options.filepath) terminalAt = { fs: persistence.options.fs, note: persistence.options.filepath, on: settings ? settings.get('terminal.history') !== false : terminalAt.on };
                return terminalAt;
            };
            terminalWhere();
            // This view's own write of the fence's link (`name`): the one
            // change of `history` its `update` lets through.
            let namingTerminal = false;
            const terminalRecord = !terminalBlock ? undefined : terminalHistory({
                fs: () => terminalWhere().fs,
                note: () => terminalWhere().note,
                path: () => node.attrs.history ?? null,
                // A fence with no link is given one at its first record: a
                // change to the note of one word, made once, outside the
                // undo history (an undo must not unlink a terminal).
                name: (path) => {
                    const at = getPos();
                    const current = at === undefined || destroyed || editor.isDestroyed ? null : view.state.doc.nodeAt(at);
                    if (at === undefined || !current || current.type !== node.type || !editor.isEditable) return false;
                    if ((editor.storage as any).share?.mayWrite?.() === false) return false;
                    namingTerminal = true;
                    try {
                        view.dispatch(view.state.tr.setNodeMarkup(at, undefined, { ...current.attrs, history: path }).setMeta('addToHistory', false));
                    } finally {
                        namingTerminal = false;
                    }
                    return true;
                },
                enabled: () => !!terminalWhere().fs && terminalWhere().on,
                ready: () => settingsOf(editor)?.ready,
                say: (text) => {
                    if (!editor.isDestroyed) showToolbarStatus(editor, text);
                },
                timing: this.options.terminalHistory,
            });
            if (terminalBlock) {
                dom.setAttribute('data-terminal', '');
                hideCode(false);
                terminalBox = document.createElement('div');
                terminalBox.className = 'ezco-mde-terminal';
                dom.appendChild(terminalBox);
                // The hidden code never holds the focus: whatever sends it
                // there (the toolbar's ArrowDown, a caret arrowed in) means
                // the terminal.
                cm.contentDOM.addEventListener('focus', () => terminal?.focus());
            }

            // A ```doodle <file> fence (doodle.ts): the same window, a
            // drawing where the code would be. The code is the file's text
            // (the SVG), hidden; the drawing is drawn from it and a stroke is
            // a change to it, so the file, the note and live mode carry it as
            // any named fence's text. The box goes after the scroller, as the
            // terminal's does.
            const doodleBlock = isDoodle(node.attrs);
            let doodle: MountedDoodle | null = null;
            const doodleAccess = () => doodle?.access();
            let offDoodleFile: (() => void) | null = null;
            let doodleBox: HTMLElement | null = null;
            if (doodleBlock) {
                dom.setAttribute('data-doodle', '');
                hideCode(false);
                doodleBox = document.createElement('div');
                doodleBox.dataset.file = node.attrs.file;
                dom.appendChild(doodleBox);
                cm.contentDOM.addEventListener('focus', () => doodle?.focus());
            }

            // Reassign z-indexes for all codeblocks whenever a new one is created
            // This ensures proper stacking order based on DOM position
            reassignZIndexes();

            // Handle toolbar-input keys that need to act on the surrounding
            // ProseMirror document rather than the codeblock's search box.
            dom.addEventListener('keydown', (e) => {
                const target = e.target as HTMLElement;
                if (!target.classList.contains('cm-toolbar-input')) return;

                if (e.key === 'ArrowUp') {
                    // Check if the dropdown is open — if so, let toolbar handle it
                    const dropdown = dom.querySelector('.cm-search-results');
                    if (dropdown && dropdown.children.length > 0) return;

                    e.preventDefault();
                    e.stopPropagation();
                    // @ts-ignore
                    const pos = getPos();
                    if (pos !== undefined) {
                        let selection = Selection.near(view.state.doc.resolve(pos), -1);
                        let tr = view.state.tr.setSelection(selection).scrollIntoView();
                        view.dispatch(tr);
                        view.focus();
                    }
                } else if (e.key === 'Escape') {
                    // Aborting the language/file picker on a codeblock that's
                    // still empty — i.e. one just created by typing ``` , with no
                    // language chosen, no file, and no body — should remove the
                    // stub rather than leave an empty codeblock behind. A
                    // codeblock with real content lets Escape fall through to the
                    // toolbar's normal reset/blur. So does an empty plain fence
                    // read from the note (`fromNote`): one key would change the file.
                    const pos = getPos();
                    if (pos === undefined) return;
                    const current = view.state.doc.nodeAt(pos);
                    const stillEmpty = !!current && current.type === node.type &&
                        current.textContent.length === 0 &&
                        !current.attrs.file && !current.attrs.fromNote &&
                        (!current.attrs.language || current.attrs.language === '');
                    if (!stillEmpty) return;

                    e.preventDefault();
                    e.stopPropagation();
                    // Replace the stub with an empty paragraph so the caret lands
                    // back where the user was (and the doc never ends up with an
                    // invalid/empty top node).
                    const paragraph = view.state.schema.nodes.paragraph;
                    const filler = paragraph?.createAndFill();
                    const tr = filler
                        ? view.state.tr.replaceWith(pos, pos + current.nodeSize, filler)
                        : view.state.tr.delete(pos, pos + current.nodeSize);
                    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos + 1, tr.doc.content.size))))
                        .scrollIntoView();
                    view.dispatch(tr);
                    view.focus();
                } else if (e.key === 'Backspace' || e.key === 'Delete') {
                    // Mirror the "clear the code, then Backspace deletes the
                    // block" affordance on the toolbar/filepath field: once that
                    // field has been cleared, a further Backspace/Delete removes
                    // the whole codeblock (instead of no-op'ing on the already-
                    // empty input).
                    const input = target as HTMLInputElement;
                    if (input.value !== '') return;
                    const pos = getPos();
                    if (pos === undefined) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const selection = Selection.near(view.state.doc.resolve(pos), -1);
                    const tr = view.state.tr.setSelection(selection).scrollIntoView();
                    tr.delete(pos, pos + node.nodeSize);
                    view.dispatch(tr);
                    view.focus();
                }
            }, true);

            // Whether this editor's caret is in the block (a fence made here
            // by typing or a command has it; one arriving from a peer not).
            const caretWithin = () => {
                const at = getPos();
                const { from } = view.state.selection;
                return at !== undefined && from >= at && from <= at + node.nodeSize;
            };
            // Track whether this codeblock was created empty (e.g. via ``` input rule)
            const adopting = adoptingStandIn.has(node);
            // Made empty by the reader (the ``` input rule, the slash
            // command, a tab's "+"), not read from a note: a note loading
            // (`loadingFile`, its text set) or the editor's first content
            // (before Tiptap calls it initialized) builds its blocks too,
            // and an empty fence there took the focus into its field and
            // scrolled the page to it on every load.
            const fromLoad = !editor.isInitialized || !!persistenceOf(editor)?.loadingFile;
            const wasCreatedEmpty = !node.textContent && !node.attrs.file && !adopting && !fromLoad;
            // The group's tabs as last drawn (the decoration's `tabs`, code-tabs.ts).
            let tabsDrawn: string | undefined;
            // Whether the block is a group's hidden one, from the decoration
            // (the attribute reaches the element only after `update`).
            let hiddenDrawn = false;
            let ready = false;

            // Use the editor's filesystem if available (so codeblocks can resolve
            // file references seeded into the same filesystem), otherwise fall back
            // to a standalone worker.
            const editorFs = persistenceOf(editor)?.options.fs;
            // And its version log, when the host gave one: a file's lines are
            // saved on the version they were read as.
            const versions: FileVersions | undefined = editorFs ? persistenceOf(editor)?.options.versions : undefined;
            const fsPromise = editorFs ? Promise.resolve(editorFs) : getFileSystemWorker();
            const { search, files } = this.options;
            // The filesystem may arrive after the view is gone (a note closed,
            // an editor destroyed, while it was still being opened).
            let destroyed = false;
            fsPromise.then(async fs => {
                if (destroyed || editor.isDestroyed) return;
                // An unnamed fence of a language with services gets a stand-in
                // file beside the note, written from the fence (the note is the
                // source of truth) before the fence opens it.
                // (`standInFs`: the block is built now and reads the file once written.)
                // Live: a file outside the share that this replica holds is
                // shown from disk; any other fence is detached.
                // Two kinds of fence name a file outside the share: one this
                // replica holds (shown from disk, read-only), and one that
                // arrived from the note empty and is not being made here (a
                // peer's view of the host's private file: empty, read-only,
                // 5b). A fence being named here (the caret in it: a peer
                // proposing a new file) stays detached, typed and sent.
                if (live && outside && !self) {
                    const onDisk = await fs.exists(node.attrs.file).catch(() => false);
                    const named = namedHere.has(node);
                    // Only a joiner (its files the share's store) is shown a
                    // fence withheld by the vault's holder; the holder itself,
                    // not holding the file, has nothing withheld: the note's text.
                    const arrived = inShareStore && !node.textContent && !caretWithin() && !named;
                    namedHere.delete(node);
                    detachedHere = !(onDisk || arrived);
                    // Made again for the name just given, detached: the code is
                    // where to type next, as after a stand-in is adopted (a
                    // file shown from disk takes no focus: it is read-only).
                    if (named && detachedHere) requestAnimationFrame(() => {
                        if (!destroyed) cm.focus();
                    });
                    // What kind the block is, on its element (tests, a host's styles).
                    dom.setAttribute('data-live-file', onDisk ? 'disk' : arrived ? 'withheld' : 'note');
                    withheld = arrived;
                }
                if (destroyed || editor.isDestroyed) return;
                // A doodle whose file is not there yet (made by the slash
                // command, or a note brought from elsewhere): the file is
                // written from the fence first, as codeblock would create it
                // empty. The fence is the drawing until then (drawn from it).
                if (doodleBlock && !live && mayWrite && !outside && node.textContent) {
                    // Its clean form (`cleanDoodle`): a note brought from
                    // elsewhere is no more trusted than a peer.
                    await writeMissing(fs, versions, node.attrs.file, cleanDoodle(node.textContent)).catch((error) => console.warn(`The doodle's file ${node.attrs.file} could not be written:`, error));
                    if (destroyed || editor.isDestroyed) return;
                }
                // A self-fence is read-only, but takes a caret and a selection
                // (to copy from): keys typed in it change nothing.
                const shownHere = self ? (editor.options.editable === false ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [EditorState.readOnly.of(true)])
                    : detachedHere && live ? (editor.options.editable === false ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []) : shown;
                const at = getPos();
                shadow = !self && !live && mayWrite && this.options.standIns && editorFs && at !== undefined ? shadowPath(view.state.doc, at, node, persistenceOf(editor)?.options.filepath) : null;
                // The window's lines: the note's, never the node's body.
                const selfRange = self ? lineRange(node.attrs.lines) ?? null : null;
                const shownText = self ? selfText(editor, selfRange) : node.textContent || '';
                const blockFs = shadow ? standInFs(fs, shadow, node.textContent) : fs;
                // The code is set at 16px unless the host says otherwise
                // (`settings.fontSize`): smaller than the prose, as code in
                // a note is, and the same whatever the prose's size, so a
                // block reads as the embedded window it is drawn as (the
                // toolbar in it 3px smaller still, codeblock's
                // `--cm-toolbar-font-size`).
                const resolvedSettings = { fontSize: DEFAULT_CODE_FONT_PX, ...codeblockSettings };
                // Reconfigure with codeblock extension once fs is ready
                cm.setState(EditorState.create({
                    doc: shownText,
                    extensions: [
                        ...shownHere,
                        hiddenCode.of(codeHidden ? notEditable : []),
                        keymap.of(codemirrorKeymap()),
                        basicSetup,
                        EditorView.updateListener.of((update) => forwardUpdate(cm, update)),
                        EditorView.updateListener.of(syncFileAttrs),
                        // The theme switched: the terminal's colours read
                        // again once CodeMirror's theme class has changed.
                        // A doodle's text changed (a stroke here, a peer's, the
                        // file read in): its drawing follows.
                        ...(doodleBlock ? [EditorView.updateListener.of((update) => {
                            if (update.docChanged) doodle?.redraw();
                            else doodle?.access();
                        })] : []),
                        ...(terminalBlock ? [EditorView.updateListener.of((update) => {
                            if (update.transactions.some((t) => t.effects.some((e) => e.is(setThemeEffect)))) requestAnimationFrame(() => terminal?.retheme());
                        })] : []),
                        codeblock({
                            content: shownText,
                            fs: blockFs,
                            language: node.attrs.language,
                            // A fence with neither (```` ``` ````) is plain
                            // text: so its field says, muted, at rest. Never
                            // written: the fence stays without an info string.
                            blankLabel: 'text',
                            // Live, the fence keeps its name but not its file: the
                            // text is the note's (the shared document's), the name
                            // only names it (codeblock's `detached`); a file outside
                            // the share this replica holds is shown from disk (5b).
                            // A self-fence is detached too: its name (and its
                            // lines, numbered as the note numbers them), the
                            // note's text set here (`showSelf`), no file.
                            filepath: self || detachedHere ? node.attrs.file ?? undefined : shadow ?? node.attrs.file,
                            detached: self || detachedHere,
                            // A doodle's SVG is drawn by the doodle, from its
                            // strokes alone (doodle.ts), never as the file's markup.
                            svgPreview: !doodleBlock,
                            anonymous: shadow !== null,
                            range: self ? selfRange ?? undefined : !live && node.attrs.file ? lineRange(node.attrs.lines) ?? undefined : undefined,
                            // A stand-in has no history worth keeping.
                            versions: shadow || self ? undefined : versions,
                            create: mayWrite && !outside && !self,
                            // The field names files as the title bar may: not
                            // where the share's grant writes none (asked at
                            // each listing).
                            // Live and detached, a name only names the fence (nothing is
                            // written): a commenter may name one, as a suggestion.
                            languageServer: this.options.languageServer,
                            mayNameFiles: () => (editor.storage as any).share?.mayWrite?.() !== false || (live && detachedHere),
                            search,
                            files,
                            // The group's tabs in the toolbar (code-tabs.ts):
                            // the ids are indexes in the group, read against
                            // the block's position now, so none goes stale.
                            tabs: () => {
                                const pos = getPos();
                                return pos === undefined ? [] : codeTabsAt(editor.state, pos, editor.view);
                            },
                            activateTab: (id: string) => {
                                const pos = getPos();
                                if (pos !== undefined) editor.commands.activateCodeTab(pos, Number(id));
                            },
                            closeTab: (id: string) => {
                                const pos = getPos();
                                if (pos !== undefined) editor.commands.closeCodeTab(pos, Number(id));
                            },
                            addTab: () => {
                                const pos = getPos();
                                if (pos !== undefined) editor.commands.addCodeTab(pos);
                            },
                            // A terminal holds no file: its field offers none.
                            fileless: terminalBlock,
                            // An empty fence may become a terminal instead
                            // (its field's dropdown, "Terminal"): the block
                            // is drawn again as one.
                            commands: (query: string) => {
                                // A terminal's own: its history cleared
                                // (the block's menu has the same row).
                                if (terminalBlock && editor.options.editable !== false) {
                                    // (The field at rest holds the tab's own name.)
                                    const q = query.replace(/^>/, '').trim().toLowerCase();
                                    if (q && q !== TERMINAL_LANGUAGE && !['clear history', 'history', 'forget'].some((word) => word.startsWith(q))) return [];
                                    return [{
                                        id: 'Clear history',
                                        icon: CLEAR_HISTORY_ICON,
                                        keywords: ['forget', 'scrollback'],
                                        run: () => {
                                            const at = getPos();
                                            if (at !== undefined) void clearTerminalHistory(editor, at);
                                        },
                                    }];
                                }
                                if (terminalBlock || editor.options.editable === false) return [];
                                const pos = getPos();
                                const current = pos === undefined ? null : view.state.doc.nodeAt(pos);
                                if (!current || current.type !== node.type || current.textContent || current.attrs.file) return [];
                                const q = query.trim().toLowerCase();
                                if (q && !['terminal', 'shell', 'console'].some((word) => word.startsWith(q))) return [];
                                return [{
                                    id: 'Terminal',
                                    icon: TERMINAL_ICON,
                                    keywords: ['shell', 'console'],
                                    lead: true,
                                    run: () => {
                                        const at = getPos();
                                        const block = at === undefined ? null : view.state.doc.nodeAt(at);
                                        if (at === undefined || !block || block.type !== node.type) return;
                                        const tr = view.state.tr.setNodeMarkup(at, undefined, { ...block.attrs, language: TERMINAL_LANGUAGE, file: null, lines: null });
                                        // The caret inside, so the terminal drawn takes the focus.
                                        tr.setSelection(TextSelection.create(tr.doc, at + 1));
                                        const made = tr.doc.nodeAt(at);
                                        if (made) focusOnMount.add(made);
                                        view.dispatch(tr);
                                    },
                                }];
                            },
                            // Match the editor's light/dark mode rather
                            // than forcing dark; respects an explicit
                            // `data-theme`, else follows the OS.
                            dark: isDarkMode(view.dom),
                            // Soft-wrap by default + match the editor font
                            // size (configurable via the `settings` option).
                            settings: resolvedSettings,
                            // The note's "Save as you type" (`files.autosave`),
                            // asked at each edit: off, a named fence's file
                            // waits for a save (⌘S) as the note does.
                            autosave: () => persistenceOf(editor)?.autoSave() ?? true,
                        }),
                    ]
                }));

                ready = true;
                // The state was replaced: what is drawn inside, again.
                drawInner(true);
                // The note may have changed while the block was being made.
                if (self) showSelf();
                if (doodleBlock && doodleBox) {
                    doodle = mountDoodle(doodleBox, {
                        text: () => cm.state.doc.toString(),
                        // A change of the code, forwarded to the note as any
                        // edit of the block (`forwardUpdate`), saved to the
                        // file by codeblock (off line) or by live mode's writer.
                        // Every write is the file's clean form (`cleanDoodle`):
                        // a foreign file's `<script>`, `on*` attributes and
                        // any other markup go with the first stroke or
                        // Undo, so a doodle file this editor wrote never
                        // carries them. A file already clean (every one this
                        // editor made) gets the change alone, as two
                        // insertions at one place for the live merge.
                        change: (change) => {
                            const text = cm.state.doc.toString();
                            const next = text.slice(0, change.from) + change.insert + text.slice(change.to);
                            const clean = cleanDoodle(next);
                            cm.dispatch({ changes: clean === next ? change : { from: 0, to: text.length, insert: clean }, userEvent: 'input.doodle' });
                        },
                        author: () => doodleAuthor(editor),
                        refusal: () => doodleRefusal(editor, cm),
                        reading: () => !!cm.state.field(currentFileField, false)?.loading,
                        file: () => node.attrs.file,
                        // The file renamed and the fence with it, as the
                        // code window's tab did it (codeblock's toolbar,
                        // "Rename to …": the drawing written, the file
                        // moved by the host's file operations, which keep
                        // its versions and the links to it, then opened
                        // under its new name, from which the fence's own
                        // name follows: `syncFileAttrs`). The words of a
                        // refusal, or null once it is done.
                        rename: async (to) => {
                            const from = cm.state.field(currentFileField, false)?.path ?? node.attrs.file;
                            const refused = doodleRefusal(editor, cm);
                            if (refused) return refused;
                            // Live, the note's document carries the name
                            // and its writer writes the files: a move made
                            // here would be undone by the next write.
                            // TODO: renaming while live (the name through
                            // the note, the move by the writer).
                            if (live) return 'Rename it when the note is not live';
                            if (!mayWrite || outside) return 'This file cannot be renamed from here';
                            try {
                                await persistFile(cm);
                                if (await pathTaken(fs, to, from)) return `${to.split('/').pop()} is taken already`;
                                await (files ?? fileOperations(fs)).rename(from, to);
                            } catch (error) {
                                return `Not renamed: ${error instanceof Error ? error.message : String(error)}`;
                            }
                            // This view gone while the file moved (the
                            // block cut and put back, an undo): the file
                            // is under its new name all the same, and a
                            // fence still naming the old one names a file
                            // that is gone (host review m118, finding 4).
                            // Renamed through the note, where another
                            // view draws it.
                            // TODO: the editor showing another note by
                            // now: the note it left keeps the old name on
                            // disk (the vault's own rename rewrites links
                            // to the file, not fences).
                            if (destroyed) {
                                if (editor.isDestroyed) return null;
                                const tr = editor.state.tr;
                                editor.state.doc.descendants((child: PMNode, pos: number) => {
                                    if (child.type === node.type && (child.attrs.file === from || child.attrs.file === node.attrs.file)) tr.setNodeMarkup(pos, undefined, { ...child.attrs, file: to });
                                });
                                if (tr.docChanged) editor.view.dispatch(tr);
                                return null;
                            }
                            cm.dispatch({ effects: openFileEffect.of({ path: to, skipSave: true }) });
                            return null;
                        },
                        // The reader's picked colours and drawn tip: settings
                        // (`doodle.*`), written to the chrome's scope.
                        prefs: {
                            colours: () => settingsOf(editor)?.get('doodle.colours') ?? [],
                            customTip: () => settingsOf(editor)?.get('doodle.customTip') ?? '',
                            remember: (choice) => {
                                const settings = settingsOf(editor);
                                if (!settings) return;
                                const write = 'colours' in choice ? settings.set('doodle.colours', choice.colours) : settings.set('doodle.customTip', choice.customTip);
                                write.catch(() => {});
                            },
                        },
                    });
                    // Whether this reader may draw changes with the editor
                    // (its input held while live mode starts, a role learnt):
                    // asked again after every transaction, a cheap check.
                    editor.on('transaction', doodleAccess);
                    editor.on('update', doodleAccess);
                    offDoodleFile = followDoodleFile(editor, cm);
                }
                if (terminalBlock && terminalBox) {
                    // The note's folder, as a path in the editor's filesystem.
                    const note = persistenceOf(editor)?.options.filepath;
                    terminal = mountTerminal(terminalBox, editor.options.editable === false ? undefined : this.options.terminal, {
                        font: cm.contentDOM,
                        readOnly: editor.options.editable === false,
                        absent: this.options.noTerminal,
                        cwd: note ? dirname(note) || '/' : undefined,
                        history: terminalRecord,
                        timing: this.options.terminalHistory,
                        // The box took its height after the note was laid
                        // out (its record is read from a file first): an
                        // empty transaction, so every plugin view that
                        // places things by the blocks' boxes does so again.
                        // (The gutter's glyph for the block after a
                        // terminal stood where the empty box had ended,
                        // in eznote's WebKit, until the next edit.)
                        drawn: () => {
                            if (!destroyed && !editor.isDestroyed) view.dispatch(view.state.tr.setMeta('addToHistory', false));
                        },
                    });
                    // Made with the caret in it (the slash command, the
                    // dropdown's "Terminal"): typing goes to the shell. A
                    // note opened with terminals in it takes no focus.
                    const at = getPos();
                    const { from } = view.state.selection;
                    if (focusOnMount.has(node) || (at !== undefined && from > at && from < at + node.nodeSize && view.hasFocus())) terminal.focus();
                    focusOnMount.delete(node);
                } else if (wasCreatedEmpty && caretWithin()) {
                    // If created via input rule (empty), focus toolbar and open dropdown.
                    // Only for a fence made here, with the caret in it: an
                    // empty fence a peer made (live) arrives with the caret
                    // elsewhere, and took this editor's focus and opened its
                    // dropdown.
                    requestAnimationFrame(() => {
                        const toolbarInput = cm.dom.querySelector<HTMLInputElement>('.cm-toolbar-input');
                        if (toolbarInput) {
                            toolbarInput.focus();
                            toolbarInput.click();
                        }
                    });
                } else if (adopting) {
                    // Built again for its stand-in: the code is where to type next.
                    adoptingStandIn.delete(node);
                    requestAnimationFrame(() => {
                        if (!destroyed) cm.focus();
                    });
                }
            }).catch(error => {
                console.error('Failed to initialize filesystem worker:', error);
            });

            // A self-fence follows the note: after each change of the note
            // (typed here, a peer's, a load), once per frame, the window is
            // given the note's Markdown as it is now, the lines its region
            // names. Not an edit of anyone's: `updating`, out of history.
            let selfQueued = false;
            const showSelf = () => {
                if (!self || destroyed || !ready || editor.isDestroyed) return;
                const text = selfText(editor, cm.state.field(regionField, false) ?? null);
                const current = cm.state.doc.toString();
                if (text === current) return;
                let start = 0, curEnd = current.length, newEnd = text.length;
                while (start < curEnd && current.charCodeAt(start) === text.charCodeAt(start)) ++start;
                while (curEnd > start && newEnd > start && current.charCodeAt(curEnd - 1) === text.charCodeAt(newEnd - 1)) { curEnd--; newEnd--; }
                updating = true;
                try {
                    cm.dispatch({ changes: { from: start, to: curEnd, insert: text.slice(start, newEnd) }, annotations: [Transaction.addToHistory.of(false), syncFromHost.of(true)] });
                } finally {
                    updating = false;
                }
            };
            const onNoteChange = ({ transaction }: { transaction: PMTransaction }) => {
                if (!transaction.docChanged || selfQueued) return;
                selfQueued = true;
                requestAnimationFrame(() => {
                    selfQueued = false;
                    showSelf();
                });
            };
            if (self) editor.on('transaction', onNoteChange);

            // Register the codeblock instance
            codeblockRegistry.register(cm);

            return {
                dom,
                setSelection(anchor, head) {
                    // A terminal's text is not for editing: the caret
                    // arriving means the shell.
                    if (terminalBlock) {
                        terminal?.focus();
                        return;
                    }
                    // If the codeblock wasn't focused (entering from outside),
                    // direct to the toolbar input for keyboard navigation —
                    // EXCEPT when the user is selecting text inside a hover or
                    // diagnostic tooltip rendered within this codeblock. Those
                    // tooltips live in the CodeMirror DOM, so dragging a
                    // selection across one makes ProseMirror's DOM observer call
                    // setSelection; stealing focus to the toolbar there collapses
                    // the selection and reads as "my selection jumped into the
                    // search box". Leave the tooltip selection alone instead.
                    if (!cm.hasFocus) {
                        const sel = typeof window !== 'undefined' ? window.getSelection() : null;
                        const anchorNode = sel?.anchorNode ?? null;
                        const anchorEl = anchorNode
                            ? (anchorNode.nodeType === 1
                                ? (anchorNode as Element)
                                : anchorNode.parentElement)
                            : null;
                        if (anchorEl?.closest('.cm-tooltip')) return;
                        const toolbarInput = cm.dom.querySelector<HTMLInputElement>('.cm-toolbar-input');
                        if (toolbarInput) {
                            toolbarInput.focus();
                            return;
                        }
                    }
                    cm.focus()
                    updating = true
                    cm.dispatch({ selection: { anchor, head } })
                    updating = false
                },
                destroy() {
                    destroyed = true;
                    offUnsaved();
                    if (self) editor.off('transaction', onNoteChange);
                    terminalGone = true;
                    terminal?.destroy();
                    doodle?.destroy();
                    if (doodle) {
                        editor.off('transaction', doodleAccess);
                        editor.off('update', doodleAccess);
                    }
                    offDoodleFile?.();
                    // Unregister before destroying
                    codeblockRegistry.unregister(cm);
                    cm.destroy();
                    requestAnimationFrame(reassignZIndexes);
                },
                selectNode() { if (terminal) terminal.focus(); else if (doodle) doodle.focus(); else cm.focus() },
                stopEvent() { return true },
                update(updated, decorations, innerDecorations) {
                    if (updated.type != node.type) return false
                    // Drawn once this update is over: it may run inside one of
                    // CodeMirror's (a change of this block forwarded to the
                    // note, `forwardUpdate`), where a dispatch to it throws.
                    inner = innerDecorations
                    if (!innerQueued) {
                        innerQueued = true
                        queueMicrotask(() => {
                            innerQueued = false
                            if (!destroyed) drawInner()
                        })
                    }
                    // The group's tabs changed (code-tabs.ts): drawn again.
                    const tabs = (decorations as readonly { spec?: { tabs?: string } }[]).find((d) => d.spec?.tabs !== undefined)?.spec?.tabs;
                    hiddenDrawn = (decorations as readonly { type?: { attrs?: Record<string, string> } }[]).some((d) => d.type?.attrs?.['data-tab-hidden'] === 'true');
                    hideCode((decorations as readonly { type?: { attrs?: Record<string, string> } }[]).some((d) => d.type?.attrs?.['data-fold'] === 'head'));
                    if (tabs !== tabsDrawn) {
                        tabsDrawn = tabs;
                        if (ready && !destroyed) cm.dispatch({ effects: refreshTabsEffect.of(null) });
                    }
                    // The embedded CodeMirror is configured for a specific
                    // language/file at creation and can't hot-swap them. When
                    // the whole document is replaced (the toolbar's open-file
                    // does `setContent`), ProseMirror reconciles codeblocks by
                    // position and may reuse THIS NodeView for a *different*
                    // codeblock — one with another language or filename. Left
                    // alone, CodeMirror would keep rendering the previous file's
                    // language (e.g. an unnamed `sh` block bleeding into a
                    // reopened doc's `javascript` block). Bail out so PM rebuilds
                    // the NodeView from the new attrs. Attr writes that originate
                    // from this codeblock (syncFileAttrs) set `updating`, so the
                    // codeblock's own file picks don't trip this and lose focus.
                    if (!updating &&
                        (updated.attrs.language !== node.attrs.language ||
                            updated.attrs.file !== node.attrs.file ||
                            updated.attrs.lines !== node.attrs.lines)) {
                        return false
                    }
                    // The same fence in another note (a load that reused the
                    // view): a self-fence there or no longer one, made again.
                    if (namesNote(updated.attrs.file, notePath()) !== self) return false
                    // A terminal's view, its fence's link or its note changed
                    // by someone else (this view's own naming is let through).
                    if (terminalBlock && !namingTerminal) {
                        const relinked = updated.attrs.history !== node.attrs.history
                        // The note's path changed: the same note moved (its
                        // own title bar, `noteMoving`; the editor's files,
                        // `noteMovedTo`), or another note loaded into this
                        // view. A fence that kept its link is the same
                        // terminal either way; one with no link, or another
                        // link, in another note is another terminal: made
                        // again, or this shell would go on in that note and
                        // write its screen into that fence's record.
                        const moved = moving.get(editor)
                        const elsewhere = notePath() !== terminalNote && !(moved !== undefined && moved.from === terminalNote && moved.to === notePath()) && !noteMovedTo(terminalNote, notePath())
                        if (elsewhere && (relinked || !updated.attrs.history)) return false
                        // The link changed in the same note: another pane's
                        // editor or a live peer named the fence first, or
                        // took the link off. A view that has not written a
                        // record under its own goes on, its shell kept,
                        // under the link it was given. One that has is the
                        // terminal of a record that is no longer this
                        // fence's: made again.
                        if (relinked && terminalRecord?.wrote()) return false
                        if (relinked) queueMicrotask(() => terminalRecord?.relinked())
                    }
                    terminalNote = notePath()
                    node = updated
                    if (updating) return true
                    // A self-fence shows the note, whatever its body says
                    // (`showSelf`, on the note's change).
                    if (self) return true
                    // A fence a joiner took for one withheld (empty, naming a
                    // file outside the share) that gets text after all: another
                    // peer's new file, typed into. Made again, detached.
                    if (withheld && updated.textContent) return false
                    // Outside the share and shown from disk: the block keeps the
                    // file's text, whatever the note's body (emptied,
                    // `emptyUncoveredFences`). Detached, it is the note's text.
                    if (privateView() && outsideShare(cm.state.field(currentFileField, false)?.path)) return true

                    let newText = updated.textContent, curText = cm.state.doc.toString()
                    // The note set again from its file (a refresh, a load of
                    // the same note): a block that shows a file (a fence named
                    // by one, a region) keeps the file's text, never the fence
                    // body the note was written with (empty, or a stale copy),
                    // which CodeMirror would take for an edit and autosave
                    // would write over the file. The note is given the file's
                    // text back as a file read (not an edit) once this update
                    // is done. Live, a fence is the note's text, as ever.
                    const fromNote = !!persistenceOf(editor)?.loadingFile || !!settingDocument.get(editor)
                    const showsFile = !!node.attrs.file && !(editor.storage as any).liveSession?.live && !!persistenceOf(editor)?.options.fs
                    if (fromNote && showsFile && ready && newText != curText) {
                        setTimeout(() => {
                            const at = getPos()
                            if (destroyed || editor.isDestroyed || at === undefined) return
                            const block = view.state.doc.nodeAt(at)
                            const text = cm.state.doc.toString()
                            if (!block || block.textContent === text) return
                            const tr = view.state.tr.replaceWith(at + 1, at + block.nodeSize - 1, text ? view.state.schema.text(text) : [])
                            view.dispatch(tr.setMeta('addToHistory', false).setMeta(fileReadMeta, true))
                        })
                        return true
                    }
                    if (newText != curText) {
                        let start = 0, curEnd = curText.length, newEnd = newText.length
                        while (start < curEnd &&
                            curText.charCodeAt(start) == newText.charCodeAt(start)) {
                            ++start
                        }
                        while (curEnd > start && newEnd > start &&
                            curText.charCodeAt(curEnd - 1) == newText.charCodeAt(newEnd - 1)) {
                            curEnd--
                            newEnd--
                        }
                        updating = true
                        try {
                            cm.dispatch({
                                changes: {
                                    from: start, to: curEnd,
                                    insert: newText.slice(start, newEnd)
                                },
                                // From the note as it was read (a refresh): the
                                // block's copy brought in line, not an edit to save.
                                ...(fromNote ? { annotations: syncFromHost.of(true) } : {}),
                            })
                        } finally {
                            // Never left set: every later change of the note
                            // would be kept from the block (a dispatch that
                            // threw once froze a fence's text).
                            updating = false
                        }
                    }
                    return true
                }
            };
        }
    },

    addCommands() {
        return {
            setCodeblockTheme: (options) => () => {
                codeblockRegistry.setTheme(options);
                return true;
            },
        };
    },

    onCreate() {
        // Whether the transaction being applied puts a whole document in
        // place (`setContent`, a load): the node views' `update` reads it
        // to tell the note set again from an edit (see `fromNote`).
        const editor = this.editor;
        editor.on('beforeTransaction', ({ transaction }) => {
            settingDocument.set(editor, transaction.steps.some((step) => (step as unknown as { from?: number }).from === 0 && (step as unknown as { to?: number }).to === transaction.before.content.size));
        });
        editor.on('transaction', () => settingDocument.delete(editor));
        const type = this.type;
        const persistence = persistenceOf(editor);
        // Self-fences follow the note when its own toolbar moves it.
        const offMoves = persistence?.subscribe((event) => {
            if (event.type === 'load') followMove(editor, type, event.path);
        });
        if (offMoves) moveCleanups.set(editor, offMoves);
        if (!this.options.standIns) return;
        // Stand-ins a loaded note has no fence for any more go when it opens.
        const off = persistence?.subscribe((event) => {
            const fs = persistence.options.fs;
            if (event.type !== 'load' || !fs || persistence.options.filepath !== event.path) return;
            void removeStaleStandIns(fs, event.path, editor.state.doc, type).catch(() => {});
        });
        if (off) standInCleanups.set(editor, off);
    },

    onDestroy() {
        standInCleanups.get(this.editor)?.();
        standInCleanups.delete(this.editor);
        moveCleanups.get(this.editor)?.();
        moveCleanups.delete(this.editor);
    },
});

const standInCleanups = new WeakMap<object, () => void>();
const moveCleanups = new WeakMap<object, () => void>();
/** Blocks whose view is being built again to take a stand-in file (see
 *  `syncFileAttrs`): the new view focuses the code, not the toolbar. */
const adoptingStandIn = new WeakSet<PMNode>();
/** Fences named in this replica's field just now (live, outside the share):
 *  made again as their kind, a name typed here not taken for one arrived. */
const namedHere = new WeakSet<PMNode>();
/** Terminals just made from a fence's dropdown, whose new view takes the
 *  focus (the field that had it is gone with the old view). */
const focusOnMount = new WeakSet<PMNode>();

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        ezcodeBlock: {
            /**
             * Set the codeblock theme to dark or light mode.
             * @param options - An object with a `dark` boolean property.
             * @example editor.commands.setCodeblockTheme({ dark: true })
             */
            setCodeblockTheme: (options: { dark: boolean }) => ReturnType
        }
    }
}

/**
 * The bodies of the fences that name a file the open share does not cover
 * (`ShareStorage.covers`) emptied in the note (5b), as a file read: not an
 * edit, nothing saved by it, out of the history. A body read from such a
 * file before the share was made (or the note opened under it) would go to
 * the peers with the note's text, live or synced. The blocks keep showing
 * their files (their node views stop syncing with the note).
 */
export function emptyUncoveredFences(editor: Editor): boolean {
    const share = (editor.storage as { share?: { covers?: (path: string) => boolean } }).share
    if (!share?.covers || editor.isDestroyed) return false
    const ranges: { from: number; to: number }[] = []
    editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'ezcodeBlock' && node.attrs.file && node.content.size > 0 && share.covers!(node.attrs.file) === false) ranges.push({ from: pos + 1, to: pos + node.nodeSize - 1 })
        return true
    })
    if (!ranges.length) return false
    let view
    try {
        view = editor.view
    } catch {
        return false // not mounted yet: its blocks have read nothing
    }
    const tr = view.state.tr
    for (const { from, to } of ranges.reverse()) tr.delete(from, to)
    view.dispatch(tr.setMeta('addToHistory', false).setMeta(fileReadMeta, true))
    return true
}

