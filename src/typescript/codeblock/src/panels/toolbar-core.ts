// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Shared toolbar core — host-agnostic toolbar logic for file search, browse,
 * naming, delete/overwrite confirmation, settings, and import.
 *
 * Both the CodeMirror panel adapter (toolbar.ts) and the Tiptap/ProseMirror
 * adapter (markdown-editor toolbar.ts) instantiate ToolbarCore with
 * host-specific callbacks.
 */

import { extOrLanguageToLanguageId } from "../lsps";
import { Seti } from "@m234/nerd-fonts/fs";
import { fileOperations, pathTaken, type FileOperations, type FileSearch, type SearchHit, type VfsInterface } from "@joinezco/storage";
import { StyleModule } from "style-mod";
import { TabStrip } from "./tab-strip";
import { vscodeStyleMod } from "../themes/vscode";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type NerdIcon = { value: string; hexCode: number; color?: string };

export interface CommandResult {
    id: string;
    type: 'create-file' | 'save-as' | 'rename-file' | 'delete-file' | 'import-local-files' | 'import-local-folder' | 'open-file' | 'settings' | 'file-action' | 'clear-filesystem' | 'host-command' | 'vault-command';
    icon: string;
    iconColor?: string;
    query: string;
    requiresInput?: boolean;
    action?: () => void;
    /** A vault command's (`ToolbarHost.vaultCommands`). */
    vault?: VaultCommand;
    /** A host command's `lead` (`HostCommand.lead`). */
    lead?: boolean;
    /** A host command that answers the query as a whole
     *  (`HostCommand.prompt`): its label while it is offered as the
     *  prompt, first and selected. */
    prompt?: string;
    /** Shown as the prompt now (rather than among the actions). */
    prompting?: boolean;
    /** A quiet second line of the row (`HostCommand.detail`). */
    detail?: string;
    /** A host command's kinds (`HostCommand.choices`): the row folds them. */
    choices?: HostCommand['choices'];
    /** A mark at the row's end: a fold's chevron, the check of the kind
     *  in force. */
    aside?: string;
}

export interface FileActionEntry {
    extensions: string[];
    label: string;
    icon: string;
    action: () => void;
}

export interface SettingsEntry {
    id: string;
    settingKey: string;
    type: 'settings-toggle' | 'settings-cycle' | 'settings-input' | 'settings-action';
    icon: string;
    currentValue: string;
    /** A quiet word at the row's end, beside its label (not in it): what
     *  is in effect where the value alone does not say (the store in use). */
    detail?: string;
}

export interface BrowseEntry {
    id: string;
    type: 'browse-directory' | 'browse-file' | 'browse-parent';
    icon: string;
    iconColor?: string;
    fullPath: string;
}

/** A file the search found; `id` is its path. */
export type FileResult = SearchHit & { id: string };

/** A command the host offers in the toolbar (the editor's, when the toolbar
 *  is its command palette). */
/**
 * A command on the whole vault the host offers (Export vault, Import vault,
 * Clear vault), listed in the Commands mode after the import commands.
 */
export interface VaultCommand {
    id: string;
    icon?: string;
    /** Asked before `run`: what a confirmation should say (shown in the
     *  list, with Enter to go on and Escape to stop), or null to run at
     *  once. For a command that loses something, it says what. */
    confirm?(): Promise<string | null>;
    /** Do it; what it did (or what stopped it) goes in the status line.
     *  `say` puts a line there meanwhile (a long import's progress). */
    run(say: (text: string) => void): Promise<string | void>;
}

export interface HostCommand {
    id: string;
    icon?: string;
    /** Extra words it is found by. */
    keywords?: string[];
    /** Listed first, above the files and the file commands, when the query
     *  begins its name (`term` for "Terminal"): typed for, it is what Enter
     *  should take. Off by default, so a palette's commands keep below the
     *  files they share letters with. */
    lead?: boolean;
    /** The command answers the query as a whole (a share link pasted
     *  into the field): offered at once as the first row, selected, under
     *  this label, so Enter takes it. Declined (Escape, or typing on), it
     *  stays among the actions under its `id`. */
    prompt?: string;
    /** A quiet line beside the label (what a link grants, say). */
    detail?: string;
    /**
     * The command is one choice among kinds (a nested list turned into
     * bullets, numbers, letters…): its row folds them, as a menu's
     * "Turn into list" does. A chevron stands at the row's end; Enter, →
     * or a press replaces the list with the kinds, the one in force
     * (`current`) marked with a check and selected; Enter or a press
     * takes one, ← or Escape goes back to the commands. Asked when the
     * row is opened, so the kinds are the state's then. `run` is not
     * called for such a command.
     */
    choices?(): HostChoice[];
    run(): void;
}

/** One kind of a `HostCommand` with `choices`. */
export interface HostChoice {
    id: string;
    /** Its own mark: a glyph of the icon face, or an `<svg>` drawing
     *  (the host's own markup). The command's icon without one. */
    icon?: string;
    /** The kind in force now. */
    current?: boolean;
    run(): void;
}

export type SearchResult = FileResult | CommandResult | BrowseEntry | SettingsEntry;

/** A tab of the group the toolbar's block stands in (`ToolbarHost.tabs`).
 *  The active one is the field itself; the others are drawn beside it,
 *  each with its icon, its label and a close button, and "+" after the
 *  last. `id` is the host's own (an index in the group, say). */
export interface ToolbarTab {
    id: string;
    label: string;
    icon: string;
    iconColor?: string;
    active: boolean;
    /** Edits not yet written: the tab's close button shows a dot until
     *  pointed at (an editor's tabs; a code window's never say it). */
    dirty?: boolean;
    /** The tab's block is proposed for removal (a host's suggestion): its
     *  name drawn struck (`cm-toolbar-tab-struck`; the field's, when it is
     *  the shown one, `cm-toolbar-field-struck`). */
    struck?: boolean;
}

export interface NamingMode {
    active: boolean;
    type: 'create-file' | 'save-as' | 'rename-file';
    originalQuery: string;
    languageExtension?: string;
}

export interface BrowseMode {
    active: boolean;
    currentPath: string;
    filter: string;
}

export interface SettingsMode {
    active: boolean;
    filter: string;
    editing: string | null;
}

/** The host's commands alone, entered by typing `>` first (as in a
 *  command palette): the `>` taken off the field, which then holds the
 *  name being searched for. */
export interface CommandMode {
    active: boolean;
}

export interface DeleteMode {
    active: boolean;
    filePath: string;
}

export interface OverwriteMode {
    active: boolean;
    filePath: string;
    action: 'save-as' | 'create-file' | 'rename';
    oldPath?: string;
}

// ---------------------------------------------------------------------------
// Intent detection — determines result prioritization
// ---------------------------------------------------------------------------
export type ToolbarIntent =
    | 'file-search'    // Looking for a specific file
    | 'file-create'    // Wants to create a new file
    | 'file-action'    // Wants rename/save-as/delete
    | 'browse'         // Wants to browse the file system
    | 'settings'       // Wants to change settings
    | 'command'        // Wants a specific command (import)
    | 'language'       // Typed a language name
    | 'unknown';       // Can't determine intent

// ---------------------------------------------------------------------------
// Host interface — implemented by CM and Tiptap adapters
// ---------------------------------------------------------------------------
export interface ToolbarHost {
    fs: VfsInterface;
    /** Finds files by path and name (and notes by their text). Without it the
     *  toolbar offers commands and browsing only. */
    search?: FileSearch;
    /** Creates, moves and deletes files. Defaults to plain operations over
     *  `fs`; a vault's keeps links working through a rename. */
    files?: FileOperations;
    cwd?: string;
    filepath?: string;
    language?: string;
    /** The field's muted placeholder at rest for a block with neither a
     *  file nor a language (`CodeblockConfig.blankLabel`). */
    blankLabel?: string;

    /** Tell the host to open a file; `find` is text to reveal in it (a
     *  search hit in the file's content). */
    /** Open `path`; a promise when the host can say when it is open (the
     *  field names a new file only then: see `createBlankFile`). */
    openFile(path: string, options?: { skipSave?: boolean; find?: string; newTab?: boolean }): void | Promise<void>;
    /** Hold (or let go of) the input of what the host shows the open file
     *  in, while a new file is made and opened: keys typed meanwhile must
     *  not land in the file being left. */
    holdInput?(on: boolean): void;
    /** Get the current document content (for save-as). */
    getDocContent(): string;
    /** Move focus from toolbar to editor body. */
    focusEditor(): void;
    /** Notify that a file was created/changed/deleted on the VFS. */
    notifyFileChanged?(path: string, type: number): void;
    /** Write the open file's unsaved edits now, autosave or not, before the
     *  toolbar moves it. Only the host knows what the open document is (text
     *  or an image, which view holds it), so the toolbar never writes it. */
    persist(): Promise<void>;
    /** Put the open file down without writing its unsaved edits: it is about
     *  to be deleted. */
    closeFile(): void | Promise<void>;
    /** Make the unnamed block one of `language` (an extension, `yml`):
     *  "Create new file" for a language, with Enter on an empty name in
     *  place of a name. The block keeps no file; a host that gives unnamed
     *  blocks a stand-in file does so as it would for a fence of that
     *  language. Without this, a name is required. */
    setLanguage?(language: string): void;
    /** Commands the host offers, matched against the query. */
    commands?(query: string): HostCommand[];
    /** The block holds no file (the markdown editor's terminal): no file
     *  is searched for, and no file command (save, create, rename, open,
     *  import, delete) is offered; the host's commands and the settings
     *  are. */
    fileless?: boolean;
    /** Whether files may be named here (made, saved as, renamed, deleted):
     *  false for a share held to read or comment, whose log refuses them.
     *  The commands that take a name are then not offered. */
    mayNameFiles?: () => boolean;
    /** The block names a file without holding it (`CodeblockConfig.detached`):
     *  creating, saving as or renaming only names the block. Nothing is
     *  written, and a name taken in this filesystem is no overwrite. */
    detached?: boolean;
    /** The tabs of the group the block stands in, in order, this block's
     *  `active`. Given, the field is drawn as a tab among them, with "+"
     *  after the last; the host calls `refreshTabs()` when they change. */
    tabs?(): ToolbarTab[];
    /** A tab pressed: the host shows that block in the field's place. */
    activateTab?(id: string): void;
    /** A tab's close button pressed. */
    closeTab?(id: string): void;
    /** "+" pressed: the host adds a block to the group and opens its field. */
    addTab?(): void;
    /** "+" stands after the strip, outside the box that scrolls (a host's
     *  bar of tabs: tab-strip.ts), not after the last tab inside it. */
    addAfterStrip?: boolean;
    /** The host opens a file in a new tab when asked (`openFile`'s
     *  `newTab`): ⌘/Ctrl with Enter or a click on a file's row asks so.
     *  Without it those are Enter and a click (a code window's tabs are
     *  fences, not files the host keeps open). */
    newTabs?: boolean;
    /** Get the current file path from host state (may differ from initial filepath). */
    getCurrentFilePath?(): string | null;
    /** Whether autosave is enabled. */
    isAutosaveEnabled?(): boolean;

    // Settings support (optional)
    buildSettingsEntries?(filter: string): SettingsEntry[];
    handleSettingsEntry?(entry: SettingsEntry): void;
    confirmSettingsEdit?(key: string, rawValue: string): void;

    // File actions (optional, e.g. SVG preview toggle)
    fileActions?: FileActionEntry[];

    /** Delete every file in the editor's filesystem (and nothing else: an
     *  origin's other vaults are not the editor's). */
    onClearFilesystem?(): Promise<void>;

    /** Commands on the whole vault (export, import, clear), offered in the
     *  Commands mode beside the import commands. */
    vaultCommands?(): VaultCommand[];

    // Navigation history (optional)
    goBack?(): boolean;
    goForward?(): boolean;
    canGoBack?(): boolean;
    canGoForward?(): boolean;

    /**
     * Optional AI-powered intent classification. Called with a debounce
     * when heuristics can't confidently determine intent. Should return
     * a ToolbarIntent or null if AI is unavailable / declines to answer.
     */
    classifyIntent?(query: string, context: { currentFile: string | null }): Promise<ToolbarIntent | null>;
}

// ---------------------------------------------------------------------------
// Icon utilities
// ---------------------------------------------------------------------------
const FALLBACK_ICON: NerdIcon = { value: '\ue64e', hexCode: 0xe64e };

/** Icons for the kinds of block Seti has none for, by the extension a
 *  language's icon is looked up as (`file.terminal`): the markdown
 *  editor's terminal. */
const EXTRA_ICONS: Record<string, NerdIcon> = {
    '.terminal': { value: '\uf120', hexCode: 0xf120 },
};

export function setiIconForPath(filePath: string): NerdIcon {
    const base = filePath.split('/').pop() || filePath;
    const byBase = Seti.byBaseSeti.get(base);
    if (byBase) return byBase;
    const extra = EXTRA_ICONS[base.slice(base.lastIndexOf('.'))];
    if (extra && base.includes('.')) return extra;
    let dot = base.indexOf('.');
    if (dot < 0) return FALLBACK_ICON;
    let ext = base.slice(dot);
    for (;;) {
        const byExt = Seti.byExtensionSeti.get(ext);
        if (byExt) return byExt;
        dot = ext.indexOf('.', 1);
        if (dot === -1) break;
        ext = ext.slice(dot);
    }
    return FALLBACK_ICON;
}

export function getFileIcon(path: string): { glyph: string; color: string } {
    const result = setiIconForPath(path);
    return { glyph: result.value, color: result.color || '' };
}

/** A language's icon: its file's, by the extension the language is written
 *  with (`javascript` → `.js`), so a block named by its language (an
 *  unnamed block's field) shows the icon its file would. */
function getLanguageIcon(query: string): { glyph: string; color: string } {
    return getFileIcon(`file.${languageToFileExtension(query)}`);
}

// ---------------------------------------------------------------------------
// Language utilities
// ---------------------------------------------------------------------------
function isValidProgrammingLanguage(query: string): boolean {
    const lowerQuery = query.toLowerCase();
    return Object.keys(extOrLanguageToLanguageId).some(key =>
        key.toLowerCase() === lowerQuery ||
        extOrLanguageToLanguageId[key].toLowerCase() === lowerQuery
    );
}

function languageToFileExtension(langOrExt: string): string {
    const nameToExt: Record<string, string> = {
        javascript: 'js', typescript: 'ts', python: 'py', ruby: 'rb',
        csharp: 'cs', kotlin: 'kt', rust: 'rs', haskell: 'hs',
        perl: 'pl', bash: 'sh', shell: 'sh', mysql: 'sql', markdown: 'md',
    };
    return nameToExt[langOrExt.toLowerCase()] || langOrExt.toLowerCase();
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
export const SEARCH_ICON = '\uf002';
/** A question's glyphs (the field's and its rows'; the trash is TRASH_ICON): nf-fa-warning, nf-fa-times. */
const WARNING_ICON = '\uf071';
const CANCEL_ICON = '\uf00d';
const ELLIPSIS_ICON = '\uf141';
export const DEFAULT_FILE_ICON = '\ue64e';
export const COG_ICON = '\uf013';
export const FOLDER_ICON = '\ue613';
// FontAwesome "folder-open" (U+F07C). The Seti open-folder glyph (U+E614)
// renders as a stray "#" in fonts that don't carry that private-use slot,
// whereas the FontAwesome range is reliably present -- and an open folder
// reads more idiomatically as "browse/open a file" than a hash ever did.
export const FOLDER_OPEN_ICON = '\uf07c';
const PARENT_DIR_ICON = '\uf112';

/** The command mode's glyph and a command's default icon: Material's
 *  "chevron-right-box-outline" (nf-md, U+F09DB), the `>` that enters the
 *  mode in a box. Not the terminal's (U+F120), which a terminal tab shows. */
export const COMMAND_ICON = String.fromCodePoint(0xf09db);

/** What `showProgress` says: how far a host's preparation of the files
 *  has come, or that it failed. */
export type ToolbarProgress = { done: number; total: number; label?: string } | { error: string };

/** How long a search may take before the list says "Searching…": past what
 *  reads as at once, so a quick search never flashes it. */
const SEARCHING_AFTER_MS = 300;

/** FontAwesome "trash" (U+F1F8): the delete command. */
const TRASH_ICON = String.fromCharCode(0xf1f8);

const FileChangeType = { Created: 1, Changed: 2, Deleted: 3 } as const;
const mod = (n: number, m: number) => ((n % m) + m) % m;

// Type guards
export function isCommandResult(result: SearchResult): result is CommandResult {
    return 'type' in result && (result as CommandResult).query !== undefined;
}
export function isBrowseEntry(result: SearchResult): result is BrowseEntry {
    return 'type' in result && ('fullPath' in result);
}
export function isSettingsEntry(result: SearchResult): result is SettingsEntry {
    return 'type' in result && ('settingKey' in result);
}
export function isFileResult(result: SearchResult): result is FileResult {
    return 'match' in result && 'path' in result;
}

// Nerd font injection (idempotent). The "Propo" build of the font: its
// icons' advance widths are their drawn widths, so an icon centred or
// right-aligned by its box lands where it looks. (The plain build keeps
// every icon to one text cell and lets the drawing overhang to the right
// by about another cell, which put every icon a few pixels right of where
// its box was.) Letters and digits stay monospace in both builds, so `ch`
// still measures a text cell.
let nerdFontInjected = false;
function injectNerdFontFace() {
    if (nerdFontInjected) return;
    nerdFontInjected = true;
    const style = document.createElement('style');
    style.textContent = `@font-face {
  font-family: 'UbuntuMono NF';
  src: url('/fonts/UbuntuMonoNerdFontPropo-Regular.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
  font-display: swap;
}`;
    document.head.appendChild(style);
}


// ---------------------------------------------------------------------------
// Standalone toolbar styles (not scoped to .cm-editor)
// ---------------------------------------------------------------------------
/** The toolbar's type: 3px under the code's (`--cm-toolbar-font-size`, themes/vscode.ts). */
const TFS = 'var(--cm-toolbar-font-size, var(--cm-font-size, 16px))';

const toolbarStyleModule = new StyleModule({
    '.cm-toolbar-panel': {
        padding: '0',
        background: 'var(--cm-toolbar-background)',
        display: 'flex',
        alignItems: 'center',
        position: 'relative',
    },
    '.cm-toolbar-input': {
        fontFamily: 'var(--cm-font-family)',
        lineHeight: '1.4',
        border: 'none',
        background: 'transparent',
        outline: 'none',
        fontSize: TFS,
        color: 'var(--cm-toolbar-color)',
        padding: 0,
        paddingInline: '6px 2px',
        width: '100%',
        flex: 1,
    },
    // In the toolbar's colour, for what stands beside the field (the
    // active tab's close button): the field sets its own, the container
    // would otherwise inherit the page's.
    '.cm-toolbar-input-container': {
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        flex: 1,
        color: 'var(--cm-toolbar-color)',
    },
    // The strip's own rules (its row, the tabs, the close button and the
    // dirty dot) are tab-strip.ts's: it mounts them with the strip.
    // Sized to the FULL gutter width (line numbers + fold gutter) —
    // matching `.cm-search-result-icon-container` below — so the toolbar
    // input that follows starts at the same x as the code content (which
    // begins after the full gutter) AND as the dropdown result labels.
    // The glyph inside (width `--cm-gutter-lineno-width`, right-aligned)
    // still lines up with the line-number column. Kept in sync with the
    // scoped rule in themes/index.ts (which wins when the toolbar is
    // inside a `.cm-editor`); this standalone copy covers detached use.
    '.cm-toolbar-state-icon-container': {
        width: 'var(--cm-gutter-width, 2em)',
        minWidth: 'var(--cm-icon-col-width, 2em)',
        display: 'flex',
        // Never squeezed when the strip's tabs outgrow the bar: the strip scrolls.
        flex: 'none',
    },
    // The icon's drawn right edge sits where the line numbers' does: 3px
    // (CodeMirror's gutter padding) in from the column's edge.
    '.cm-toolbar-state-icon': {
        fontSize: TFS,
        color: 'var(--cm-foreground)',
        fontFamily: 'var(--cm-icon-font-family)',
        paddingInlineEnd: '3px',
        textAlign: 'end',
        boxSizing: 'border-box',
        width: 'var(--cm-gutter-lineno-width, 2em)',
        minWidth: 'var(--cm-icon-col-width, 2em)',
        transition: 'opacity 0.15s ease',
    },
    // `cm-toolbar-compact` (CodeblockConfig.toolbarLayout: 'compact'): the icon column hugs the text instead of
    // matching the editor's gutter — for a toolbar hosted away from the editor.
    '.cm-toolbar-panel.cm-toolbar-compact .cm-toolbar-state-icon-container, .cm-toolbar-panel.cm-toolbar-compact .cm-search-result > .cm-search-result-icon-container': {
        width: 'auto',
        minWidth: '0',
    },
    '.cm-toolbar-panel.cm-toolbar-compact .cm-toolbar-state-icon, .cm-toolbar-panel.cm-toolbar-compact .cm-search-result > .cm-search-result-icon-container > .cm-search-result-icon': {
        width: 'auto',
        minWidth: '0',
        paddingRight: '1ch',
        textAlign: 'left',
    },
    '.cm-search-results': {
        position: 'absolute',
        top: '100%',
        margin: '0',
        padding: '0',
        background: 'var(--cm-toolbar-background)',
        fontFamily: 'var(--cm-font-family)',
        fontSize: TFS,
        listStyleType: 'none',
        width: '100%',
        maxHeight: `calc(${TFS} * 1.4 * 10)`,
        overflowY: 'auto',
        zIndex: '200',
        '&:empty': {
            display: 'none',
        },
    },
    '.cm-search-result': {
        color: 'var(--cm-search-result-color)',
        display: 'flex',
        cursor: 'pointer',
        lineHeight: '1.4',
        '&.cm-command-result, &.cm-show-more-result': {
            color: 'var(--cm-command-result-color)',
        },
        '& > .cm-search-result-icon-container': {
            width: 'var(--cm-gutter-width, 2em)',
            minWidth: 'var(--cm-icon-col-width, 2em)',
            '& > .cm-search-result-icon': {
                fontSize: TFS,
                textAlign: 'end',
                paddingInlineEnd: '3px',
                boxSizing: 'border-box',
                width: 'var(--cm-gutter-lineno-width, 2em)',
                minWidth: 'var(--cm-icon-col-width, 2em)',
            },
        },
        // macOS-style single highlight: only the `.selected` row is coloured.
        // There's deliberately no `&:hover` rule — pointing at a row instead
        // moves `selectedIndex` to it (see renderItem's `mouseenter`), so the
        // pointer and the keyboard drive the *same* single highlight rather
        // than lighting up two rows at once.
        '&.selected': {
            '& div': { color: 'var(--cm-search-result-color-selected)' },
            backgroundColor: 'var(--cm-search-result-select-bg)',
        },
        '& > .cm-search-result-label': {
            flex: 1,
            padding: 0,
            paddingInline: '6px 2px',
            minWidth: '0',
            // One line a row: a long name (a share link) is cut, whole in
            // the row's title.
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
        },
        // A settings row's word on what is in effect, at its end.
        '& > .cm-search-result-aside': {
            padding: '0 8px 0 4px',
            opacity: '0.7',
            fontSize: '0.85em',
            whiteSpace: 'nowrap',
            alignSelf: 'center',
        },
        // A drawn icon in the glyphs' column: at the column's end, as a
        // glyph is, and on the row's middle.
        '& .cm-search-result-icon.cm-search-result-icon-drawn': {
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
        },
        '& .cm-search-result-icon.cm-search-result-icon-drawn > svg': {
            display: 'block',
            width: '1.15em',
            height: '1.15em',
        },
        // A fold's chevron or the check of the kind in force: a mark, at
        // the row's own size.
        '& > .cm-search-result-aside.cm-search-result-mark': {
            fontSize: '1em',
            padding: '0 8px 0 12px',
        },
        // A content hit: the line it matched, under its path.
        '& .cm-search-result-snippet': {
            display: 'block',
            opacity: '0.7',
            fontSize: '0.85em',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
        },
    },
    // A line of what a command is doing or did (`showStatus`): not a row.
    '.cm-search-status': {
        padding: '4px 8px',
        opacity: '0.8',
        whiteSpace: 'normal',
        cursor: 'default',
    },
    // A preparation that failed (`showProgress({ error })`): the host's
    // danger colour (the editor's `--ezco-mde-danger`), else codeblock's own.
    '.cm-search-status.is-error': {
        color: 'var(--cm-toolbar-danger, var(--ezco-mde-danger, #d33))',
        opacity: '1',
    },
    // A line between the list's sections (files, file commands, actions, settings).
    // (`--cm-search-separator`: a host's own rule colour, or none at all
    // where it separates the groups by space alone.)
    '.cm-search-separator': {
        height: '1px',
        margin: '3px 0',
        background: 'var(--cm-search-separator, color-mix(in srgb, var(--cm-search-result-color) 18%, transparent))',
    },
});

let toolbarStylesMounted = false;
function mountToolbarStyles() {
    if (toolbarStylesMounted) return;
    toolbarStylesMounted = true;
    StyleModule.mount(document, toolbarStyleModule);
    StyleModule.mount(document, vscodeStyleMod);
}

// ---------------------------------------------------------------------------
// ToolbarCore
// ---------------------------------------------------------------------------
const SHOW_MORE_SENTINEL: unique symbol = Symbol('show-more');
/** The mark at the end of a row that folds its kinds, and of the kind in force. */
const FOLD_MARK = '›';
const CHECK_MARK = '✓';
/** What makes a host command's row a fold (`HostCommand.choices`). */
const folding = (command: HostCommand): Pick<CommandResult, 'choices' | 'aside'> =>
    command.choices ? { choices: () => command.choices!(), aside: FOLD_MARK } : {};
type VisibleItem = SearchResult | typeof SHOW_MORE_SENTINEL;
const MAX_COLLAPSED_FILE_RESULTS = 3;

/** The pointer's last place on the page, for `hoverSelect`. */
const lastPointer = { x: NaN, y: NaN };
if (typeof document !== "undefined") {
    document.addEventListener("mousemove", (e) => { lastPointer.x = e.clientX; lastPointer.y = e.clientY; }, { capture: true, passive: true });
}

export class ToolbarCore {
    // Public DOM elements — hosts may need to reference these
    readonly dom: HTMLElement;
    readonly stateIconContainer: HTMLElement;
    readonly stateIcon: HTMLElement;
    readonly inputContainer: HTMLElement;
    readonly input: HTMLInputElement;
    readonly resultsList: HTMLElement;
    /** The row of the tabs and the field, scrolled sideways when they outgrow the bar. */
    readonly strip: HTMLElement;
    /** The group's tabs before and after the field, and the field's own close button (`ToolbarHost.tabs`). */
    readonly tabsBefore: HTMLElement;
    readonly tabsAfter: HTMLElement;
    readonly closeButton: HTMLButtonElement;
    /** The strip itself (tab-strip.ts): shared with every tab strip there is. */
    readonly tabStrip: TabStrip;

    private host: ToolbarHost;
    private fileOps: FileOperations;
    /** Bumped per query, so a slow search cannot overwrite a newer one. */
    private searchToken = 0;
    /** The search for what is typed now, while it runs: Enter waits for it,
     *  so it acts on these results and not an earlier keystroke's. */
    private searching: Promise<void> | null = null;

    /** Run `search` as the current search, known to Enter while it runs. */
    private async asCurrentSearch(search: () => Promise<void>): Promise<void> {
        // A search under way is said on the panel (`data-searching`), for a
        // test to wait on rather than sleep: with `data-answered` (the
        // field's text the list was last drawn for, `setResults`) it says
        // the list answers what is typed.
        this.dom.dataset.searching = "true";
        const running = search();
        const tracked: Promise<void> = running.catch(() => {}).finally(() => {
            if (this.searching === tracked) {
                this.searching = null;
                delete this.dom.dataset.searching;
            }
        });
        this.searching = tracked;
        return running;
    }

    /** Forget any search still running: its results would reopen the list. */
    private dropSearch() {
        this.searchToken++;
        this.searching = null;
        delete this.dom.dataset.searching;
    }
    private selectedIndex = 0;
    private namingMode: NamingMode = { active: false, type: 'create-file', originalQuery: '' };
    private browseMode: BrowseMode = { active: false, currentPath: '/', filter: '' };
    private settingsMode: SettingsMode = { active: false, filter: '', editing: null };
    private deleteMode: DeleteMode = { active: false, filePath: '' };
    private commandMode: CommandMode = { active: false };
    /** A host command answering the query as a whole (`HostCommand.prompt`)
     *  is offered as the prompt once, when the query first becomes one it
     *  answers (a link pasted): declined by Escape or by typing on, it is
     *  an ordinary action until the query is something else. */
    private promptDeclined = false;
    private lastPromptable = false;
    /** What the list was ranked from, to rank it again without the prompt. */
    private ranked: { files: SearchResult[]; commands: CommandResult[]; intent: ToolbarIntent } | null = null;
    private overwriteMode: OverwriteMode = { active: false, filePath: '', action: 'create-file' };
    private inputTouched = false;
    /** The path the toolbar itself asked the host to open, until the host reports a file. */
    private opening: string | null = null;
    /** The field typed in since `opening` was asked for. */
    private typedSinceOpen = false;
    /** What the field says instead of the path (the language of an unnamed
     *  block whose file is a stand-in); back to it whenever the field resets. */
    private shownAs: string | null = null;
    /** The glyph the field shows at rest with `shownAs`, when the host
     *  gave one (a title that is no language: "Settings" and its cog). */
    private shownIcon: string | null = null;
    private resultsExpanded = false;
    private visibleItems: VisibleItem[] = [];
    private results: SearchResult[] = [];
    private currentFilePath: string | null;
    private handleClickOutsideBound: (event: Event) => void;
    /** The pointer over the toolbar: the state icon is the search's then. */
    private hovered = false;

    // AI intent classification state
    private aiClassifyTimer: ReturnType<typeof setTimeout> | null = null;
    private aiClassifyAbort: AbortController | null = null;
    private lastIntent: ToolbarIntent = 'unknown';

    constructor(host: ToolbarHost) {
        this.host = host;
        this.fileOps = host.files ?? fileOperations(host.fs);
        this.currentFilePath = host.filepath || null;

        injectNerdFontFace();
        mountToolbarStyles();

        // --- DOM ---
        this.dom = document.createElement("div");
        this.dom.className = "cm-toolbar-panel";

        this.stateIconContainer = document.createElement("div");
        this.stateIconContainer.className = "cm-toolbar-state-icon-container";
        this.stateIcon = document.createElement("div");
        this.stateIcon.className = "cm-toolbar-state-icon";
        this.setGlyph(SEARCH_ICON);
        this.stateIconContainer.appendChild(this.stateIcon);
        this.inputContainer = document.createElement("div");
        this.inputContainer.className = "cm-toolbar-input-container";
        this.input = document.createElement("input");
        this.input.type = "text";
        this.input.value = host.filepath || host.language || "";
        this.input.placeholder = this.restingPlaceholder();
        this.input.className = "cm-toolbar-input";
        // Paths, languages and commands, not prose: no squiggles under
        // `App.tsx`, no capital put on a path by a phone's keyboard.
        this.input.spellcheck = false;
        this.input.autocomplete = "off";
        this.input.setAttribute("autocapitalize", "off");
        this.input.setAttribute("autocorrect", "off");
        this.inputContainer.appendChild(this.input);

        // The strip (tab-strip.ts): the group's tabs before and after the
        // field, "+" after the last, the field's own close button. Empty,
        // and hidden, for a host without tabs.
        this.tabStrip = new TabStrip(this.stateIconContainer, this.inputContainer, () => ({
            activate: (id) => this.host.activateTab?.(id),
            close: (id) => this.host.closeTab?.(id),
            add: () => this.host.addTab?.(),
        }), (start, left) => {
            if (this.dom.style.getPropertyValue("--cm-toolbar-tab-start") !== start) this.dom.style.setProperty("--cm-toolbar-tab-start", start);
            if (this.dom.style.getPropertyValue("--cm-toolbar-tab-left") !== left) this.dom.style.setProperty("--cm-toolbar-tab-left", left);
        }, { addAfterStrip: !!host.addAfterStrip });
        this.strip = this.tabStrip.dom;
        this.tabsBefore = this.tabStrip.tabsBefore;
        this.tabsAfter = this.tabStrip.tabsAfter;
        this.closeButton = this.tabStrip.closeButton;
        this.dom.appendChild(this.strip);

        this.resultsList = document.createElement("ul");
        this.resultsList.className = "cm-search-results";
        this.dom.appendChild(this.resultsList);

        // --- Event wiring ---
        this.handleClickOutsideBound = this.handleClickOutside.bind(this);

        this.input.addEventListener("click", () => this.onInputClick());
        this.input.addEventListener("input", (e) => this.onInputChange(e));
        this.input.addEventListener("keydown", (e) => this.onInputKeydown(e));
        // At rest the state icon is the open file's; the search's while the
        // field is being used or pointed at.
        this.input.addEventListener("focus", () => this.updateStateIcon());
        this.input.addEventListener("blur", () => this.updateStateIcon());
        // Pointed at: the field and its icon, not the whole bar (a group's
        // other tabs are the bar's too, and pointing at one is not a search).
        for (const part of [this.stateIconContainer, this.inputContainer]) {
            part.addEventListener("pointerenter", () => { this.hovered = true; this.updateStateIcon(); });
            part.addEventListener("pointerleave", () => { this.hovered = false; this.updateStateIcon(); });
        }
        this.updateStateIcon();
        this.refreshTabs();
    }

    /** The group's tabs drawn again from the host (`ToolbarHost.tabs`):
     *  the active one is the field, the others stand before and after it
     *  in the group's order, "+" after the last (tab-strip.ts). Where the
     *  field stands is published as `--cm-toolbar-tab-start` (and
     *  `--cm-toolbar-tab-left`) for the dropdown to hang from. */
    refreshTabs() {
        const tabs = (this.host.tabs?.() ?? []).map((tab) => (tab.active && this.fieldDirty ? { ...tab, dirty: true } : tab));
        this.tabStrip.update(tabs);
        this.dom.classList.toggle("cm-toolbar-tabbed", this.tabStrip.tabbed);
        // Whether the field is the first thing in the strip: a code window
        // lays the first tab out on the gutter's column.
        this.dom.classList.toggle("cm-toolbar-first-active", this.tabStrip.firstActive);
    }

    private settleStrip() {
        this.tabStrip.settle();
    }

    /** The field's own file has unsaved edits (a code view's, told by its
     *  editor): its tab shows the dot, whatever the host's tabs say. */
    private fieldDirty = false;
    setFieldDirty(on: boolean) {
        if (this.fieldDirty === on) return;
        this.fieldDirty = on;
        this.refreshTabs();
    }

    private placeTab() {
        this.tabStrip.place();
    }

    // -----------------------------------------------------------------------
    // Public API — called by host adapters
    // -----------------------------------------------------------------------

    /** Update the current file path (called when the host opens a new file).
     *  `shownAs` is what the field says instead of the path (the language of
     *  an unnamed block whose file is a stand-in; a title, with `icon` its
     *  glyph, for what is no file: a settings page). A file that opens on its
     *  own (a region loading, a link followed) while the field is being typed
     *  in does not take the typing: the field names it once left or reset. */
    setFilePath(path: string | null, shownAs?: string, icon?: string) {
        const asked = this.opening !== null && ToolbarCore.splitLines(this.opening).file === path;
        this.opening = null;
        // Typing is kept: a file that opens on its own, or the one asked for
        // arriving after the field was typed in again (a new tab's code file
        // read slowly, the next name already being typed over it).
        const typing = (!asked || this.typedSinceOpen) && this.inputTouched && document.activeElement === this.input;
        this.currentFilePath = path;
        this.shownAs = shownAs ?? null;
        this.shownIcon = shownAs !== undefined ? icon ?? null : null;
        if (typing || this.namingMode.active || this.settingsMode.active) return;
        this.input.value = shownAs ?? path ?? '';
        this.inputTouched = false;
        this.updateStateIcon();
        this.fieldChanged();
    }

    /** The field's text changed, so its width may have (it is sized to its
     *  content where the host says so): once laid out, the field is kept in
     *  view in the strip and the strip's edges marked. */
    private fieldChanged() {
        this.settleStrip();
    }

    /** Ask the host for `path`: a file the toolbar opens is named in the field when it arrives. */
    private open(path: string, options?: { skipSave?: boolean; find?: string; newTab?: boolean }): Promise<void> {
        // A file asked for in a new tab opens in another editor: this field
        // never names it.
        if (!options?.newTab) {
            this.opening = path;
            this.typedSinceOpen = false;
        }
        return Promise.resolve(this.host.openFile(path, options));
    }

    /** A query's file and, after `#`, the lines asked for (`src/a.ts#L3-L9`). */
    private static splitLines(query: string): { file: string; lines: string } {
        const m = /^(.*?)(#L\d+(?:-L\d+)?)\s*$/i.exec(query);
        return m ? { file: m[1], lines: m[2] } : { file: query, lines: '' };
    }

    /** Get the current search results. */
    getResults(): SearchResult[] { return this.results; }

    destroy() {
        this.cancelAiClassify();
        this.tabStrip.destroy();
        document.removeEventListener("click", this.handleClickOutsideBound);
    }

    // -----------------------------------------------------------------------
    // Search results
    // -----------------------------------------------------------------------
    private setResults(results: SearchResult[]) {
        this.dom.dataset.answered = this.input.value;
        this.results = results;
        this.updateDropdown();
        if (results.length === 0) {
            document.removeEventListener("click", this.handleClickOutsideBound);
        }
        this.updateStateIcon();
    }

    private getCurrentFilePath(): string | null {
        return this.host.getCurrentFilePath?.() ?? this.currentFilePath;
    }

    // -----------------------------------------------------------------------
    // Command generation
    // -----------------------------------------------------------------------
    private createCommandResults(query: string, searchResults: SearchResult[]): CommandResult[] {
        const commands: CommandResult[] = [];
        const currentPath = this.getCurrentFilePath();
        const hasValidFile = !!currentPath;
        const hasContent = this.host.getDocContent().length > 0;
        const isLanguageQuery = isValidProgrammingLanguage(query);
        // "Exact match" = the typed query refers to an existing file.
        // Two ways to confirm: the search index returned it as the top
        // hit, *or* the query is literally the currently-open file's
        // path (which is the case the moment the user clicks into the
        // input without typing — the input is pre-populated with the
        // current path). The path check is what suppresses bogus
        // "Create new file 'X'" / "Rename to 'X'" entries when X is
        // already open.
        const hasExactFileMatch = this.queryMatchesExistingFile(query, searchResults);
        // No file here: none of the file's commands, nor its history; the
        // host's commands and the settings only.
        if (this.host.fileless) return this.hostAndSettingsCommands(query, commands);

        // A holder who may write no file (a share read or commented on) is
        // offered none of the commands that make, move or delete one.
        const naming = this.host.mayNameFiles?.() !== false;
        // Save as
        if (naming && (hasContent || hasValidFile)) {
            if (!query.trim()) {
                commands.push({ id: 'Save as', type: 'save-as', icon: DEFAULT_FILE_ICON, query: '', requiresInput: true });
            } else if (!hasExactFileMatch) {
                const langIcon = isLanguageQuery ? getLanguageIcon(query) : null;
                commands.push({
                    id: isLanguageQuery ? "Save as" : `Save as "${query}"`,
                    type: 'save-as', icon: langIcon?.glyph || DEFAULT_FILE_ICON,
                    iconColor: langIcon?.color, query, requiresInput: isLanguageQuery,
                });
            }
        }

        // Create new file
        if (!naming) {
            // None, and why (a name typed would otherwise seem ignored).
            if (query.trim() && !hasExactFileMatch) commands.push({ id: 'No file can be named here: this share is read or commented on', type: 'file-action', icon: '\uf05a', query: '', action: () => {} });
        } else if (!query.trim()) {
            commands.push({ id: 'Create new file', type: 'create-file', icon: DEFAULT_FILE_ICON, query: '', requiresInput: true });
        } else if (!hasExactFileMatch) {
            const langIcon = isLanguageQuery ? getLanguageIcon(query) : null;
            commands.push({
                id: isLanguageQuery ? "Create new file" : `Create new file "${query}"`,
                type: 'create-file', icon: langIcon?.glyph || DEFAULT_FILE_ICON,
                iconColor: langIcon?.color, query, requiresInput: isLanguageQuery,
            });
        }

        // Rename
        if (naming && query.trim() && hasValidFile && !isLanguageQuery && !hasExactFileMatch) {
            commands.push({ id: `Rename to "${query}"`, type: 'rename-file', icon: '\uf044', query });
        }

        // Open file (browse)
        commands.push({ id: 'Open file', type: 'open-file', icon: FOLDER_OPEN_ICON, query: '' });

        // Import
        commands.push({ id: 'Import file(s)', type: 'import-local-files', icon: '\uf15b', query: '' });
        commands.push({ id: 'Import folder', type: 'import-local-folder', icon: FOLDER_ICON, query: '' });

        // Delete, last of the file commands: the file the query names (the
        // open one, when the field was only clicked into), asked about
        // before it goes. The Delete key on a result does the same, less
        // visibly. Never first: a bare Enter on an untouched field lands on
        // "Save as".
        if (naming && hasExactFileMatch) {
            const { file } = ToolbarCore.splitLines(query.trim());
            commands.push({ id: `Delete "${file}"`, type: 'delete-file', icon: TRASH_ICON, query: file });
        }

        // File actions
        if (hasValidFile && currentPath) {
            const ext = currentPath.split('.').pop()?.toLowerCase() || '';
            for (const entry of (this.host.fileActions || [])) {
                if (entry.extensions.includes(ext)) {
                    commands.push({ id: entry.label, type: 'file-action', icon: entry.icon, query: '', action: entry.action });
                }
            }
        }

        // Navigation
        if (this.host.canGoBack?.()) {
            commands.push({ id: 'Go back', type: 'file-action', icon: '\uf060', query: '', action: () => this.host.goBack?.() });
        }
        if (this.host.canGoForward?.()) {
            commands.push({ id: 'Go forward', type: 'file-action', icon: '\uf061', query: '', action: () => this.host.goForward?.() });
        }

        return this.hostAndSettingsCommands(query, commands);
    }

    /** `commands`, then the host's own (matched against the query), then
     *  Settings, last: not about the file or the note, and wanted least often. */
    private hostAndSettingsCommands(query: string, commands: CommandResult[]): CommandResult[] {
        const hosted = this.host.commands?.(query) ?? [];
        // A query a host command answers as a whole (a share link) is not a
        // name: no "Create new file", "Save as" or "Rename to" of it, while
        // the prompt is offered or after it is declined (Enter on the row
        // left selected would have made a file named by the link).
        if (hosted.some((command) => command.prompt)) {
            for (let i = commands.length - 1; i >= 0; i--) {
                if (commands[i].type === 'create-file' || commands[i].type === 'save-as' || commands[i].type === 'rename-file') commands.splice(i, 1);
            }
        }
        for (const command of hosted) {
            commands.push({ id: command.id, type: 'host-command', icon: command.icon ?? COMMAND_ICON, query, lead: command.lead, prompt: command.prompt, detail: command.detail, action: () => command.run(), ...folding(command) });
        }
        if (this.host.buildSettingsEntries) {
            commands.push({ id: 'Settings', type: 'settings', icon: COG_ICON, query: '' });
        }
        return commands;
    }

    // -----------------------------------------------------------------------
    // Intent detection & result prioritization
    // -----------------------------------------------------------------------

    /** Command keyword patterns for intent detection */
    private static readonly COMMAND_PATTERNS: [RegExp, ToolbarIntent][] = [
        [/^(create|new|add|touch)\b/i, 'file-create'],
        [/^(open|browse|find|explore|ls|dir)\b/i, 'browse'],
        [/^(rename|mv|move|save|export)\b/i, 'file-action'],
        [/^(import|upload)\b/i, 'command'],
        [/^(settings?|config|prefs?|preferences?|options?)\b/i, 'settings'],
        [/^(theme|dark|light|font|color)\b/i, 'settings'],
    ];

    /**
     * Analyze input query to detect user intent using heuristics.
     * Returns a confidence-weighted intent.
     */
    /** True when `query` refers to a file that already exists — either the
     *  search found a file at exactly that path, or it's literally the open
     *  file. Used to tell "open/search this file" apart from "create this
     *  new file". */
    private queryMatchesExistingFile(query: string, searchResults: SearchResult[]): boolean {
        const currentPath = this.getCurrentFilePath();
        const { file } = ToolbarCore.splitLines(query);
        return searchResults.some((r) => r.id === file) ||
            (currentPath !== null && currentPath === file);
    }

    /** The section of the list a result stands in, a line between one
     *  section and the next: the files found, the commands about files
     *  (save, create, rename, open, import, delete), what the file or the
     *  host can do, and the settings. */
    private static sectionOf(result: VisibleItem): string {
        if (result === SHOW_MORE_SENTINEL || !isCommandResult(result)) return 'files';
        if (result.prompting) return 'prompt';
        switch (result.type) {
            case 'settings': return 'settings';
            case 'file-action': case 'host-command': return 'actions';
            default: return 'file';
        }
    }

    /** A complete filename with an extension, e.g. `readme.md`, `src/main.ts`. */
    private static readonly COMPLETE_FILENAME = /[^/\\]\.\w{1,10}$/;

    private detectIntent(query: string, searchResults: SearchResult[]): { intent: ToolbarIntent; confidence: number } {
        const q = query.trim();
        if (!q) return { intent: 'unknown', confidence: 0 };
        const ql = q.toLowerCase();
        const hasFileResults = searchResults.length > 0;
        // A complete, valid filepath that doesn't already exist is a create —
        // not a search — so the create-file commands get promoted to the top.
        const completeNewFile =
            ToolbarCore.COMPLETE_FILENAME.test(q) && !this.queryMatchesExistingFile(q, searchResults);

        // Direct path: contains slash or starts with dot — clearly looking for a file
        if (q.includes('/')) {
            if (q.endsWith('/')) return { intent: 'browse', confidence: 0.9 };
            if (completeNewFile) return { intent: 'file-create', confidence: 0.85 };
            return { intent: 'file-search', confidence: 0.85 };
        }
        if (q.startsWith('.')) return { intent: 'file-search', confidence: 0.8 };

        // File extension pattern: e.g. "main.ts", "readme.md"
        if (ToolbarCore.COMPLETE_FILENAME.test(q)) {
            return { intent: completeNewFile ? 'file-create' : 'file-search', confidence: 0.8 };
        }

        // Command keywords
        for (const [pattern, intent] of ToolbarCore.COMMAND_PATTERNS) {
            if (pattern.test(ql)) return { intent, confidence: 0.85 };
        }

        // Language name — could be creating a file in that language
        if (isValidProgrammingLanguage(ql)) return { intent: 'language', confidence: 0.7 };

        // If there are file results, likely searching for a file
        if (hasFileResults) return { intent: 'file-search', confidence: 0.6 };

        // Default: ambiguous
        return { intent: 'unknown', confidence: 0.3 };
    }

    /**
     * Reorder results based on detected intent. Commands matching the
     * intent are promoted above other commands; for some intents,
     * commands are promoted above file results entirely. A host command
     * that asks to lead (`HostCommand.lead`) and that the query names
     * (`term` for "Terminal") comes before everything.
     */
    private prioritizeResults(
        fileResults: SearchResult[],
        commands: CommandResult[],
        intent: ToolbarIntent,
        prompt = false,
    ): SearchResult[] {
        // The prompt (a command answering the whole query) before anything,
        // under its prompt's label; declined, it is one of the actions.
        const prompts = prompt ? commands.filter((c) => c.prompt) : [];
        const offered = prompts.map((c): CommandResult => ({ ...c, id: c.prompt!, prompting: true }));
        const rest = commands.filter((c) => !prompts.includes(c));
        const named = rest.filter((c) => {
            const q = c.query.trim().toLowerCase();
            return c.type === 'host-command' && c.lead === true && q.length > 0 && c.id.toLowerCase().startsWith(q);
        });
        return [...offered, ...named, ...this.prioritizeByIntent(fileResults, rest.filter((c) => !named.includes(c)), intent)];
    }

    private prioritizeByIntent(
        fileResults: SearchResult[],
        commands: CommandResult[],
        intent: ToolbarIntent,
    ): SearchResult[] {
        switch (intent) {
            case 'file-search':
                // Files first (default behavior), but boost exact/prefix matches
                return [...fileResults, ...commands];

            case 'file-create': {
                // Create the new file first, then the "save/rename the current
                // file to this path" actions, then any incidental matches, then
                // the rest.
                const create = commands.filter(c => c.type === 'create-file');
                const saveRename = commands.filter(c => c.type === 'save-as' || c.type === 'rename-file');
                const rest = commands.filter(c =>
                    c.type !== 'create-file' && c.type !== 'save-as' && c.type !== 'rename-file');
                return [...create, ...saveRename, ...fileResults, ...rest];
            }

            case 'file-action': {
                // Promote rename/save-as above files
                const actions = commands.filter(c =>
                    c.type === 'rename-file' || c.type === 'save-as');
                const rest = commands.filter(c =>
                    c.type !== 'rename-file' && c.type !== 'save-as');
                return [...actions, ...fileResults, ...rest];
            }

            case 'browse': {
                // Promote "Open file" command
                const browse = commands.filter(c => c.type === 'open-file');
                const rest = commands.filter(c => c.type !== 'open-file');
                return [...browse, ...fileResults, ...rest];
            }

            case 'settings': {
                // Settings command first
                const settings = commands.filter(c => c.type === 'settings');
                const rest = commands.filter(c => c.type !== 'settings');
                return [...settings, ...fileResults, ...rest];
            }

            case 'command': {
                // Promote the import commands
                const promoted = commands.filter(c =>
                    c.type === 'import-local-files' || c.type === 'import-local-folder');
                const rest = commands.filter(c =>
                    c.type !== 'import-local-files' && c.type !== 'import-local-folder');
                return [...promoted, ...fileResults, ...rest];
            }

            case 'language': {
                // Language-specific: create/save-as first (they'll have the language context)
                const langCmds = commands.filter(c => c.type === 'create-file' || c.type === 'save-as');
                const rest = commands.filter(c => c.type !== 'create-file' && c.type !== 'save-as');
                return [...langCmds, ...fileResults, ...rest];
            }

            default:
                return [...fileResults, ...commands];
        }
    }

    // -----------------------------------------------------------------------
    // Rendering
    // -----------------------------------------------------------------------
    private renderItem(result: SearchResult, i: number): HTMLElement {
        const li = document.createElement("li");
        let resultClass = 'cm-file-result';
        if (isSettingsEntry(result)) resultClass = 'cm-command-result';
        else if (isCommandResult(result)) resultClass = 'cm-command-result';
        else if (isBrowseEntry(result)) resultClass = result.type === 'browse-file' ? 'cm-file-result' : 'cm-browse-dir-result';
        li.className = `cm-search-result ${resultClass}`;

        const iconContainer = document.createElement("div");
        iconContainer.className = "cm-search-result-icon-container";
        const resultIcon = document.createElement("div");
        resultIcon.className = "cm-search-result-icon";

        if (isSettingsEntry(result)) {
            resultIcon.style.fontFamily = '';
            resultIcon.textContent = result.icon;
        } else {
            resultIcon.style.fontFamily = 'var(--cm-icon-font-family)';
            if (isBrowseEntry(result)) {
                resultIcon.textContent = result.icon;
                if (result.iconColor) resultIcon.style.color = result.iconColor;
            } else if (isCommandResult(result)) {
                // A host's drawn icon (a kind of a command with `choices`:
                // its own mark, as a menu draws it) or a glyph of the face.
                // The markup is the host's code, never a name or a path.
                if (result.icon.startsWith('<svg')) { resultIcon.style.fontFamily = ''; resultIcon.innerHTML = result.icon; resultIcon.classList.add('cm-search-result-icon-drawn'); }
                else resultIcon.textContent = result.icon;
                if (result.iconColor) resultIcon.style.color = result.iconColor;
            } else {
                const icon = getFileIcon(result.id);
                resultIcon.textContent = icon.glyph;
                if (icon.color) resultIcon.style.color = icon.color;
            }
        }
        iconContainer.appendChild(resultIcon);
        li.appendChild(iconContainer);

        const resultLabel = document.createElement("div");
        resultLabel.className = "cm-search-result-label";
        resultLabel.textContent = result.id;
        if (isFileResult(result) && result.match === 'content' && result.snippet) {
            const snippet = document.createElement("span");
            snippet.className = "cm-search-result-snippet";
            snippet.textContent = result.line ? `${result.line}: ${result.snippet}` : result.snippet;
            resultLabel.appendChild(snippet);
        } else if (isCommandResult(result) && result.detail) {
            const detail = document.createElement("span");
            detail.className = "cm-search-result-snippet";
            detail.textContent = result.detail;
            resultLabel.appendChild(detail);
        }
        if (isCommandResult(result) && result.prompting) li.classList.add("cm-command-prompt");
        li.appendChild(resultLabel);
        if (isSettingsEntry(result) && result.detail) {
            const aside = document.createElement("div");
            aside.className = "cm-search-result-aside";
            aside.textContent = result.detail;
            li.appendChild(aside);
        }
        // A fold's chevron, or the check of the kind in force.
        if (isCommandResult(result) && result.aside) {
            const aside = document.createElement("div");
            aside.className = "cm-search-result-aside cm-search-result-mark";
            aside.setAttribute("aria-hidden", "true");
            aside.textContent = result.aside;
            li.appendChild(aside);
            if (result.choices) { li.classList.add("cm-command-fold"); li.setAttribute("aria-haspopup", "true"); }
            else li.setAttribute("aria-current", "true");
        }

        if (i === this.selectedIndex) li.classList.add("selected");
        li.addEventListener("mousedown", (ev) => ev.preventDefault());
        li.addEventListener("mouseenter", (ev) => this.hoverSelect(i, ev));
        li.addEventListener("mousemove", (ev) => this.hoverSelect(i, ev));
        li.addEventListener("click", (ev) => { ev.stopPropagation(); this.withNewTab(ev, () => this.selectResult(result)); });
        return li;
    }

    /** macOS-style hover: pointing at a row makes it *the* selected row, so
     *  there's only ever one highlight and keyboard nav continues from the
     *  pointed-at item. */
    private hoverSelect(i: number, event: MouseEvent) {
        // A row drawn under a pointer at rest is not pointed at: the list
        // redrawn as a name is typed (or opened by a key wherever the
        // pointer was left) sent `mouseenter` to the row that came under
        // it, which took the selection, and Enter ran that row ("Delete
        // …?", "Import folder") instead of the file typed. Only a pointer
        // that moved since the list was drawn selects (browsers also send
        // moves of their own after a layout, at the same place).
        if (event.clientX === this.pointerAtDraw.x && event.clientY === this.pointerAtDraw.y) return;
        if (this.selectedIndex === i) return;
        this.selectedIndex = i;
        this.highlightSelection(false);
    }

    /** Reflect `selectedIndex` onto the already-rendered rows *in place*
     *  (toggle the `.selected` class) instead of rebuilding the list.
     *
     *  This is what lets keyboard nav take precedence over the mouse: a full
     *  `updateDropdown()` re-render replaces the row under a stationary
     *  cursor, and the browser fires a fresh `mouseenter` on the new element
     *  — which would snap the selection straight back to the hovered row,
     *  defeating the arrow keys. Toggling a class moves no DOM, so no
     *  `mouseenter` fires and the keyboard selection holds until the pointer
     *  actually moves again. (It's also far cheaper per keystroke.)
     *
     *  `scrollIntoView` is true for keyboard moves (keep the active row
     *  visible while arrowing a long list) and false for hover (the row is
     *  already under the cursor, so scrolling would yank the list around). */
    private highlightSelection(scrollIntoView: boolean) {
        const items = this.resultsList.querySelectorAll<HTMLElement>('.cm-search-result');
        items.forEach((el, idx) => el.classList.toggle('selected', idx === this.selectedIndex));
        if (scrollIntoView) {
            const sel = items[this.selectedIndex];
            // The list scrolled brings another row under the pointer at rest:
            // not pointed at, as after a redraw.
            this.pointerAtDraw = { ...lastPointer };
            if (sel) sel.scrollIntoView({ block: 'nearest' });
        }
    }

    /** Where the pointer was when the list was last drawn (`hoverSelect`). */
    private pointerAtDraw = { x: NaN, y: NaN };

    private updateDropdown() {
        this.pointerAtDraw = { ...lastPointer };
        const results = this.results;
        const children: HTMLElement[] = [];

        // Preserve the prioritized order: commands that come *before* the first
        // file result stay pinned at the top (e.g. "Create new file" for a
        // complete, new filepath), the file results are collapsed in the
        // middle, and the remaining commands follow. Without this split the
        // collapse logic would force every command below every file result,
        // undoing `prioritizeResults`' create-first ordering.
        const leadingCommands: SearchResult[] = [];
        const fileResults: SearchResult[] = [];
        const trailingCommands: SearchResult[] = [];
        let seenFile = false;
        for (const r of results) {
            const isCommand = isCommandResult(r) || isBrowseEntry(r) || isSettingsEntry(r);
            if (!isCommand) { fileResults.push(r); seenFile = true; }
            else if (seenFile) trailingCommands.push(r);
            else leadingCommands.push(r);
        }

        const total = fileResults.length;
        const shouldCollapse = !this.resultsExpanded && total > MAX_COLLAPSED_FILE_RESULTS;
        const visibleFileCount = shouldCollapse ? MAX_COLLAPSED_FILE_RESULTS - 1 : total;
        const hiddenCount = total - visibleFileCount;

        this.visibleItems = [];
        for (const cmd of leadingCommands) this.visibleItems.push(cmd);
        for (let i = 0; i < visibleFileCount; i++) this.visibleItems.push(fileResults[i]);
        if (shouldCollapse) this.visibleItems.push(SHOW_MORE_SENTINEL);
        for (const cmd of trailingCommands) this.visibleItems.push(cmd);

        this.visibleItems.forEach((item, i) => {
            // A line between one section and the next. Not a row: the arrows
            // pass over it (`highlightSelection` counts `.cm-search-result`s).
            if (i > 0 && ToolbarCore.sectionOf(this.visibleItems[i - 1]) !== ToolbarCore.sectionOf(item)) {
                const line = document.createElement("li");
                line.className = "cm-search-separator";
                line.setAttribute("role", "separator");
                children.push(line);
            }
            if (item === SHOW_MORE_SENTINEL) {
                const li = document.createElement("li");
                li.className = "cm-search-result cm-show-more-result";
                const ic = document.createElement("div"); ic.className = "cm-search-result-icon-container";
                const icon = document.createElement("div"); icon.className = "cm-search-result-icon";
                icon.style.fontFamily = 'var(--cm-icon-font-family)';
                icon.textContent = ELLIPSIS_ICON;
                ic.appendChild(icon); li.appendChild(ic);
                const label = document.createElement("div"); label.className = "cm-search-result-label";
                label.textContent = `Show ${hiddenCount} more result${hiddenCount === 1 ? '' : 's'}`;
                li.appendChild(label);
                if (i === this.selectedIndex) li.classList.add("selected");
                li.addEventListener("mousedown", ev => ev.preventDefault());
                li.addEventListener("mouseenter", (ev) => this.hoverSelect(i, ev));
                li.addEventListener("mousemove", (ev) => this.hoverSelect(i, ev));
                li.addEventListener("click", ev => { ev.stopPropagation(); this.expandResults(); });
                children.push(li);
            } else {
                children.push(this.renderItem(item, i));
            }
        });

        this.resultsList.replaceChildren(...children);
        const sel = this.resultsList.querySelector('.selected') as HTMLElement;
        if (sel) sel.scrollIntoView({ block: 'nearest' });
        this.placeTab();
    }

    /** The rest of the files shown. The selection stays where it was: on
     *  the "Show more" row's index, which is now the first file it hid. */
    private expandResults() {
        this.resultsExpanded = true;
        this.updateDropdown();
    }

    // -----------------------------------------------------------------------
    // Result selection
    // -----------------------------------------------------------------------
    private selectResult(result: SearchResult) {
        this.dropSearch();
        if (isSettingsEntry(result)) {
            this.handleSettingsEntry(result);
        } else if (isBrowseEntry(result)) {
            this.navigateBrowse(result);
        } else if (isCommandResult(result)) {
            this.handleCommandResult(result);
        } else {
            this.handleSearchResult(result);
        }
    }

    private handleSearchResult(result: FileResult) {
        const query = this.input.value.trim();
        // The lines asked for go with the file (`a.ts#L3-L9` opens those lines).
        const { lines } = ToolbarCore.splitLines(query);
        const path = lines ? result.id + lines : result.id;
        const newTab = this.newTabPress;
        // In a new tab, this one keeps its file: the field says it again.
        // (Untouched again: the tab shown next names its file here.)
        if (newTab) { this.resetInputToCurrentFile(); this.inputTouched = false; }
        else this.input.value = path;
        this.setResults([]);
        const options = { ...(result.match === 'content' ? { find: query } : {}), ...(newTab ? { newTab: true } : {}) };
        this.open(path, Object.keys(options).length ? options : undefined);
    }

    private handleCommandResult(command: CommandResult) {
        // A file command or the settings from the command mode: out of it
        // first, into the mode the command opens.
        if (this.commandMode.active && command.type !== 'host-command' && command.type !== 'file-action') this.exitCommandMode();
        if (command.type === 'settings') {
            this.enterSettingsMode();
        } else if (command.type === 'open-file') {
            this.enterBrowseMode();
        } else if (command.type === 'save-as') {
            if (command.requiresInput) {
                const ext = command.query ? languageToFileExtension(command.query) : undefined;
                this.enterNamingMode('save-as', command.query, ext);
            } else {
                const p = command.query.includes('.') ? command.query : `${command.query}.txt`;
                void this.createFlow(p, 'save-as', () => this.createAndOpenFile(p));
            }
        } else if (command.type === 'create-file') {
            if (command.requiresInput) {
                const ext = command.query ? languageToFileExtension(command.query) : undefined;
                this.enterNamingMode('create-file', command.query, ext);
            } else {
                const p = command.query.includes('.') ? command.query : `${command.query}.txt`;
                // In a new tab where asked for (⌘/Ctrl): read now, the press
                // is over by the time the file is made.
                const newTab = this.newTabPress;
                void this.createFlow(p, 'create-file', () => this.createBlankFile(p, newTab));
            }
        } else if (command.type === 'delete-file') {
            this.enterDeleteMode(command.query);
        } else if (command.type === 'rename-file') {
            const currentPath = this.getCurrentFilePath();
            if (currentPath) {
                const newPath = command.query.includes('.') ? command.query : `${command.query}.txt`;
                this.input.value = newPath;
                this.checkOverwriteAndExecute(newPath, 'rename', () => this.performRename(currentPath, newPath), currentPath);
            }
        } else if (command.type === 'import-local-files') {
            this.triggerFileImport(false);
        } else if (command.type === 'import-local-folder') {
            this.triggerFileImport(true);
        } else if (command.type === 'vault-command' && command.vault) {
            void this.runVaultCommand(command.vault);
        } else if (command.type === 'host-command' && command.choices) {
            this.enterChoiceMode(command);
        } else if ((command.type === 'file-action' || command.type === 'host-command') && command.action) {
            if (this.choiceMode.active) this.exitChoiceMode();
            if (this.commandMode.active) this.exitCommandMode();
            this.setResults([]);
            this.resetInputToCurrentFile();
            command.action();
            // A command that leaves the focus in the field leaves the
            // file's name in it again: selected, so what is typed next
            // replaces it (unselected, the next word was appended to the
            // name and offered as a file to create).
            if (document.activeElement === this.input && !this.isAnyModeActive()) this.input.select();
        }
    }

    // -----------------------------------------------------------------------
    // State icon
    // -----------------------------------------------------------------------
    /** What the state icon shows: a mode's own glyph; otherwise, at rest, the
     *  open file's icon in its colour (what the field names), and the search
     *  glyph while the field is focused, has results, or is pointed at. The
     *  colour is the file's own only for the file icon. */
    /** The glyph in the state icon, written into its own text node, so
     *  anything a host hangs inside the icon is left where it is. */
    private glyphNode: Text | null = null;
    private setGlyph(glyph: string) {
        if (!this.glyphNode || this.glyphNode.parentNode !== this.stateIcon) {
            this.glyphNode = document.createTextNode('');
            this.stateIcon.textContent = '';
            this.stateIcon.appendChild(this.glyphNode);
        }
        if (this.glyphNode.data !== glyph) this.glyphNode.data = glyph;
    }

    updateStateIcon() {
        let color = '';
        if (this.namingMode.active) {
            this.setGlyph((this.namingMode.type === 'create-file' || this.namingMode.type === 'save-as') ? DEFAULT_FILE_ICON : '\uf044');
        } else if (this.settingsMode.active) {
            this.setGlyph(COG_ICON);
        } else if (this.commandMode.active) {
            this.setGlyph(COMMAND_ICON);
        } else if (this.browseMode.active || this.deleteMode.active || this.overwriteMode.active || this.clearFilesystemPending) {
            return;
        } else {
            const path = this.getCurrentFilePath();
            const searching = document.activeElement === this.input || this.results.length > 0 || this.hovered;
            const named = this.shownAs && this.shownIcon ? { glyph: this.shownIcon, color: '' } : this.shownAs ? getLanguageIcon(this.shownAs) : path ? getFileIcon(path) : this.host.language ? getLanguageIcon(this.host.language) : null;
            if (!searching && named) {
                this.setGlyph(named.glyph);
                color = named.color;
            } else {
                this.setGlyph(SEARCH_ICON);
            }
        }
        if (this.stateIcon.style.color !== color) this.stateIcon.style.color = color;
    }

    // -----------------------------------------------------------------------
    // Naming mode
    // -----------------------------------------------------------------------
    private enterNamingMode(type: NamingMode['type'], originalQuery: string, languageExtension?: string) {
        this.namingMode = { active: true, type, originalQuery, languageExtension };
        this.updateStateIcon();
        this.input.value = '';
        // A name is optional for a new file of a language where the host
        // keeps unnamed blocks: Enter alone makes the block one of that
        // language and nothing on disk is named.
        const optional = type === 'create-file' && !!languageExtension && this.canSkipNaming();
        this.input.placeholder = languageExtension
            ? optional ? `filename.${languageExtension} (or Enter for an unnamed ${languageExtension} block)` : `filename.${languageExtension}`
            : 'filename';
        this.input.focus();
        this.setResults([]);
    }

    /** Whether "Create new file" for a language may go without a name. */
    private canSkipNaming(): boolean {
        return typeof this.host.setLanguage === 'function';
    }

    private exitNamingMode() {
        this.namingMode = { active: false, type: 'create-file', originalQuery: '' };
        this.updateStateIcon();
        this.input.placeholder = this.restingPlaceholder();
    }

    private executeNamingMode(filename: string) {
        if (!this.namingMode.active) return;
        if (!filename.trim()) {
            // No name given: for a new file of a language, the block becomes
            // an unnamed one of that language (the host's affair: a stand-in
            // file where it keeps them). A save or a rename needs a name.
            const { type, languageExtension } = this.namingMode;
            if (type !== 'create-file' || !languageExtension || !this.canSkipNaming()) return;
            this.exitNamingMode();
            this.setResults([]);
            this.input.value = languageExtension;
            this.inputTouched = false;
            this.host.setLanguage!(languageExtension);
            this.host.focusEditor();
            return;
        }
        const resolvePath = (fn: string) => this.namingMode.languageExtension && !fn.includes('.')
            ? `${fn}.${this.namingMode.languageExtension}` : fn;

        if (this.namingMode.type === 'save-as') {
            const p = resolvePath(filename);
            this.exitNamingMode();
            void this.createFlow(p, 'save-as', () => this.createAndOpenFile(p));
        } else if (this.namingMode.type === 'create-file') {
            const p = resolvePath(filename);
            this.exitNamingMode();
            void this.createFlow(p, 'create-file', () => this.createBlankFile(p));
        } else if (this.namingMode.type === 'rename-file') {
            const currentPath = this.getCurrentFilePath();
            if (currentPath) {
                const newPath = filename.includes('.') ? filename : `${filename}.txt`;
                this.input.value = newPath;
                this.exitNamingMode();
                this.checkOverwriteAndExecute(newPath, 'rename', () => this.performRename(currentPath, newPath), currentPath);
            }
        }
    }

    // -----------------------------------------------------------------------
    // Browse mode
    // -----------------------------------------------------------------------
    private async enterBrowseMode(startPath?: string) {
        const browsePath = startPath || this.host.cwd || '/';
        this.browseMode = { active: true, currentPath: browsePath, filter: '' };
        this.setGlyph(FOLDER_OPEN_ICON);
        this.input.value = browsePath.endsWith('/') ? browsePath : browsePath + '/';
        this.input.placeholder = '';
        this.input.focus();
        await this.refreshBrowseEntries();
        document.addEventListener("click", this.handleClickOutsideBound);
    }

    private async refreshBrowseEntries() {
        if (!this.browseMode.active) return;
        const { fs } = this.host;
        const dir = this.browseMode.currentPath;
        try {
            const entries = await fs.readDir(dir);
            const browseResults: BrowseEntry[] = [];
            if (dir !== '/' && dir !== '') {
                const parentPath = dir.split('/').slice(0, -1).join('/') || '/';
                browseResults.push({ id: '..', type: 'browse-parent', icon: PARENT_DIR_ICON, fullPath: parentPath });
            }
            const dirs: BrowseEntry[] = [];
            const files: BrowseEntry[] = [];
            for (const [name, fileType] of entries) {
                if (name.startsWith('.')) continue;
                const fullPath = dir === '/' ? `${name}` : `${dir}/${name}`;
                if (fileType === 2) {
                    dirs.push({ id: name + '/', type: 'browse-directory', icon: FOLDER_ICON, fullPath });
                } else {
                    const icon = getFileIcon(name);
                    files.push({ id: name, type: 'browse-file', icon: icon.glyph, iconColor: icon.color, fullPath });
                }
            }
            dirs.sort((a, b) => a.id.localeCompare(b.id));
            files.sort((a, b) => a.id.localeCompare(b.id));
            const filter = this.browseMode.filter.toLowerCase();
            const filtered = [...browseResults, ...dirs, ...files].filter(e =>
                e.type === 'browse-parent' || e.id.toLowerCase().includes(filter)
            );
            this.selectedIndex = 0;
            this.setResults(filtered);
        } catch {
            this.selectedIndex = 0;
            this.setResults([]);
        }
    }

    private async navigateBrowse(entry: BrowseEntry) {
        if (entry.type === 'browse-file') {
            const path = entry.fullPath;
            this.exitBrowseMode();
            this.input.value = path;
            this.setResults([]);
            this.open(path);
        } else {
            this.browseMode.currentPath = entry.fullPath;
            this.browseMode.filter = '';
            this.input.value = entry.fullPath === '/' ? '/' : entry.fullPath + '/';
            this.selectedIndex = 0;
            await this.refreshBrowseEntries();
        }
    }

    private exitBrowseMode() {
        this.browseMode = { active: false, currentPath: '/', filter: '' };
        this.updateStateIcon();
        this.input.placeholder = this.restingPlaceholder();
    }

    // -----------------------------------------------------------------------
    // Settings mode
    // -----------------------------------------------------------------------
    /** What is still to be typed of `settings/` when the mode came on early. */
    private settingsOwed = '';
    /** The mode came on by the word typed, which may yet be a file's name. */
    private settingsByWord = false;

    private enterSettingsMode(filter = '') {
        if (!this.host.buildSettingsEntries) return;
        this.settingsOwed = '';
        this.settingsByWord = false;
        this.settingsMode = { active: true, filter, editing: null };
        this.setGlyph(COG_ICON);
        this.input.value = 'settings/' + filter;
        this.input.placeholder = '';
        this.input.focus();
        this.selectedIndex = 0;
        this.setResults(this.host.buildSettingsEntries(filter));
        document.addEventListener("click", this.handleClickOutsideBound);
    }

    private exitSettingsMode() {
        this.settingsMode = { active: false, filter: '', editing: null };
        this.updateStateIcon();
        this.input.placeholder = this.restingPlaceholder();
    }

    private handleSettingsEntry(entry: SettingsEntry) {
        if (entry.type === 'settings-action' && entry.settingKey === 'clearFilesystem') {
            this.exitSettingsMode();
            this.enterClearFilesystemConfirm();
            return;
        }
        this.host.handleSettingsEntry?.(entry);
        if (entry.type === 'settings-input') {
            this.settingsMode.editing = entry.settingKey;
            this.input.value = entry.currentValue;
            this.input.select();
        }
    }

    refreshSettingsEntries() {
        if (!this.settingsMode.active || !this.host.buildSettingsEntries) return;
        const entries = this.host.buildSettingsEntries(this.settingsMode.filter);
        this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, entries.length - 1));
        this.setResults(entries);
    }

    private confirmSettingsEdit() {
        if (!this.settingsMode.editing) return;
        this.host.confirmSettingsEdit?.(this.settingsMode.editing, this.input.value.trim());
        this.settingsMode.editing = null;
        this.input.value = 'settings/' + this.settingsMode.filter;
        queueMicrotask(() => this.refreshSettingsEntries());
    }

    private cancelSettingsEdit() {
        this.settingsMode.editing = null;
        this.input.value = 'settings/' + this.settingsMode.filter;
    }

    // -----------------------------------------------------------------------
    // Command mode
    // -----------------------------------------------------------------------
    // `>` typed (or pasted) first, or the host's key for its commands:
    // the field holds the name of a command being looked for, the `>`
    // taken off (it is the mode, shown by the state icon and a "Commands"
    // placeholder). Escape leaves it, as Backspace on the empty field does.
    // The host is still asked with the `>` (`commands('>' + name)`): that
    // was the query's form for "the commands alone", and hosts keep it.

    /** Whether the host has any command to offer: a fence's own toolbar
     *  may have none, and `>` there is text, not an empty mode. */
    private offersCommands(): boolean {
        return (this.host.commands?.('>') ?? []).length > 0;
    }

    /** One line in place of the list, saying what a command is doing or
     *  did ("Joining…", "Not opened: …"): not a row, so Enter and the
     *  arrows pass it by; Escape, a click outside or typing put it away. */
    showStatus(text: string, options: { below?: boolean } = {}) {
        const line = document.createElement("li");
        line.className = "cm-search-status";
        line.setAttribute("role", "status");
        line.textContent = text;
        // Under the list, which stays as it is (the settings mode's rows,
        // which a second press goes on cycling).
        if (options.below && this.results.length) {
            this.resultsList.querySelector(":scope > .cm-search-status")?.remove();
            this.resultsList.appendChild(line);
            return;
        }
        this.dropSearch();
        this.setResults([]);
        this.resultsList.replaceChildren(line);
        document.addEventListener("click", this.handleClickOutsideBound);
    }

    // ── A loading state: how far the files' preparation has come ──────────
    //
    // A host opening a vault from a snapshot (storage's `browserVfs` with
    // `onProgress`) says how far it is with `showProgress`: one status
    // line, "Preparing the vault… 120/240", its text changed in place as
    // the count moves (never drawn again), and gone at the end. Put away by
    // the person (Escape, typing; not a click outside), it stays away until the
    // next preparation: the count is the host's news, not a question.

    /** Whether this preparation's line was put up (and, gone since, put
     *  away by the person). */
    private progressShown = false;

    /** The progress line, while it stands. */
    private progressLine(): HTMLElement | null {
        return this.resultsList.querySelector<HTMLElement>(":scope > .cm-search-status.cm-search-progress");
    }

    /** How far the preparation of the files has come (`done` of `total`),
     *  or null when it is over. `label` replaces "Preparing the vault…". */
    showProgress(progress: ToolbarProgress | null) {
        const line = this.progressLine();
        if (!progress) {
            this.progressShown = false;
            if (line) this.clearStatus();
            delete this.dom.dataset.progress;
            return;
        }
        // The preparation failed (a snapshot that is not one): said in the
        // same line, in the danger colour, until put away (Escape, typing).
        // It ends the preparation: the next count is a new one.
        if ("error" in progress) {
            this.dom.dataset.progress = "error";
            this.progressShown = false;
            if (line) {
                line.textContent = progress.error;
                line.classList.add("is-error");
                return;
            }
            if (this.resultsList.childElementCount > 0) return;
            this.showStatus(progress.error);
            this.resultsList.lastElementChild?.classList.add("cm-search-progress", "is-error");
            document.removeEventListener("click", this.handleClickOutsideBound);
            return;
        }
        const text = `${progress.label ?? "Preparing the vault…"} ${progress.done}/${progress.total}`;
        // On the panel too, for a host's test to read without the list.
        this.dom.dataset.progress = `${progress.done}/${progress.total}`;
        if (line) {
            line.classList.remove("is-error");
            if (line.textContent !== text) line.textContent = text;
            return;
        }
        // Put away already, or the list is in use (rows, another line):
        // the count is not drawn over what the person is reading.
        if (this.progressShown || this.resultsList.childElementCount > 0) return;
        this.progressShown = true;
        this.showStatus(text);
        this.resultsList.lastElementChild?.classList.add("cm-search-progress");
        // A click elsewhere does not put it away (a status line's rule): the
        // person clicking into the empty note while the files are prepared
        // still wants to know how far it is. Escape or typing in the field
        // do.
        document.removeEventListener("click", this.handleClickOutsideBound);
    }

    /** The line `showStatus` put up, taken down: what it said is done
     *  ("Joining…" once the note is open). Nothing when it is gone already
     *  (put away, or the list shows rows again). */
    clearStatus() {
        if (!this.resultsList.querySelector(".cm-search-status")) return;
        this.resultsList.replaceChildren();
        this.setResults([]);
    }

    /** The host's commands matching `name`, then the palette's own actions
     *  a person looks for among commands (open, create and import files,
     *  the settings), by their names: the same rows the plain palette
     *  offers, each running as it does there. */
    private commandResults(name: string): CommandResult[] {
        const hosted = (this.host.commands?.(`>${name}`) ?? []).map((command) => ({
            id: command.id, type: 'host-command' as const, icon: command.icon ?? COMMAND_ICON, query: name, detail: command.detail, action: () => command.run(), ...folding(command),
        }));
        const q = name.trim().toLowerCase();
        const own: CommandResult[] = this.host.fileless ? [] : [
            { id: 'Open file', type: 'open-file', icon: FOLDER_OPEN_ICON, query: '' },
            // (None that names a file where none may be: `mayNameFiles`.)
            ...(this.host.mayNameFiles?.() === false ? [] : [{ id: 'Create new file', type: 'create-file' as const, icon: DEFAULT_FILE_ICON, query: '', requiresInput: true }]),
            { id: 'Import file(s)', type: 'import-local-files', icon: '\uf15b', query: '' },
            { id: 'Import folder', type: 'import-local-folder', icon: FOLDER_ICON, query: '' },
            ...(this.host.vaultCommands?.() ?? []).map((vault): CommandResult => ({ id: vault.id, type: 'vault-command', icon: vault.icon ?? COMMAND_ICON, query: '', vault })),
        ];
        if (this.host.buildSettingsEntries) own.push({ id: 'Settings', type: 'settings', icon: COG_ICON, query: '' });
        return [...hosted, ...own.filter((command) => !q || command.id.toLowerCase().includes(q))];
    }

    private enterCommandMode(name: string) {
        this.dropSearch();
        this.cancelAiClassify();
        this.lastIntent = 'command';
        this.commandMode = { active: true };
        this.input.value = name;
        this.input.placeholder = 'Commands';
        this.updateStateIcon();
        this.fieldChanged();
        this.selectedIndex = 0;
        this.setResults(this.commandResults(name));
        document.addEventListener("click", this.handleClickOutsideBound);
    }

    private exitCommandMode() {
        this.commandMode = { active: false };
        this.input.placeholder = this.restingPlaceholder();
        this.updateStateIcon();
    }

    // -----------------------------------------------------------------------
    // Leaving a mode for the plain palette
    // -----------------------------------------------------------------------
    /** Out of whatever mode the field is in, to the palette as ⌘P opens
     *  it: the field empty and focused, the commands for an empty query
     *  listed. Backspace or Delete on an empty field brings it here: the
     *  mode is what the field held, and taking it away is one more
     *  Backspace, as in a command palette. Not back to the open file's
     *  path: the field is still being used. */
    private leaveToPalette() {
        this.dropSearch();
        this.cancelAiClassify();
        if (this.namingMode.active) this.exitNamingMode();
        if (this.settingsMode.active) this.exitSettingsMode();
        if (this.browseMode.active) this.exitBrowseMode();
        if (this.deleteMode.active) this.exitDeleteMode();
        if (this.overwriteMode.active) this.exitOverwriteMode();
        if (this.clearFilesystemPending) this.exitClearFilesystemConfirm();
        if (this.choiceMode.active) this.exitChoiceMode();
        if (this.commandMode.active) this.exitCommandMode();
        this.promptDeclined = false;
        this.lastPromptable = false;
        this.lastIntent = 'unknown';
        this.input.value = '';
        this.inputTouched = true;
        this.resultsExpanded = false;
        this.selectedIndex = 0;
        this.fieldChanged();
        this.setResults(this.createCommandResults('', []));
        document.addEventListener("click", this.handleClickOutsideBound);
    }

    // -----------------------------------------------------------------------
    // Delete mode
    // -----------------------------------------------------------------------
    private enterDeleteMode(filePath: string) {
        this.deleteMode = { active: true, filePath };
        // The field keeps the file's name (m5: the field turned into
        // "Delete?" said again what the row under it asks): read-only
        // while the question stands, so a key typed cannot change which
        // file it names; Enter, the arrows and Escape still answer.
        this.askInList('Delete?', TRASH_ICON, [
            { label: `Delete "${filePath}"`, icon: TRASH_ICON, run: () => this.confirmDelete() },
            { label: 'Cancel', icon: CANCEL_ICON, run: () => this.cancelConfirmation() },
        ], undefined, filePath);
    }

    private exitDeleteMode() {
        this.deleteMode = { active: false, filePath: '' };
        // Read-only again only if nothing else holds the field (a file being
        // made and opened, `holdSwitch`, holds it too).
        if (this.holding === 0) this.input.readOnly = false;
        this.restoreAskLabel();
        delete this.dom.dataset.asking;
        this.updateStateIcon();
        this.input.placeholder = this.restingPlaceholder();
    }

    private async confirmDelete() {
        if (!this.deleteMode.active) return;
        const path = this.deleteMode.filePath;
        try {
            const currentPath = this.getCurrentFilePath();
            const wasOpen = currentPath === path;
            // Put down first, so no pending save lands after the delete and
            // brings the file back.
            if (wasOpen) await this.host.closeFile();
            try {
                await this.fileOps.remove(path);
            } catch (error) {
                this.exitDeleteMode();
                return this.failed('Not deleted', error);
            }
            this.host.notifyFileChanged?.(path, FileChangeType.Deleted);
            this.exitDeleteMode();
            this.setResults([]);
            this.resetInputToCurrentFile();
            if (wasOpen) this.input.value = '';
        } catch (e) {
            console.error('Failed to delete file:', e);
            this.exitDeleteMode();
        }
    }

    // -----------------------------------------------------------------------
    // Clear filesystem confirmation
    // -----------------------------------------------------------------------
    private clearFilesystemPending = false;
    /** What Enter does while a confirmation stands (the host's clear by
     *  default; a vault command's own). */
    private pendingConfirm: (() => Promise<void>) | null = null;

    /** Ask before acting: the field says `word`, the list offers `yes`
     *  (selected) and Cancel, and `detail`, when given, stands under them
     *  (what is about to be lost, at a length a field would cut). */
    private enterClearFilesystemConfirm(word = 'Delete all?', yes = 'Delete every file here', detail?: string, action?: () => Promise<void>) {
        this.clearFilesystemPending = true;
        this.pendingConfirm = action ?? null;
        this.askInList(word, TRASH_ICON, [
            { label: yes, icon: TRASH_ICON, run: () => this.confirmClearFilesystem() },
            { label: 'Cancel', icon: CANCEL_ICON, run: () => this.cancelConfirmation() },
        ], detail);
    }

    // -----------------------------------------------------------------------
    // A question asked in the list
    // -----------------------------------------------------------------------
    //
    // Deleting a file, replacing one, clearing the vault: the question and
    // its answers are rows of the dropdown, the first (the act) selected,
    // and the field says one short word ("Delete?"). The question once
    // stood in the field's placeholder, whose width cut it off ("Delete
    // "notes/a long na…"). Enter takes the selected row, the arrows move,
    // a click takes any, Escape (or a click elsewhere) is the last, the "no".

    // -----------------------------------------------------------------------
    // A command's kinds (`HostCommand.choices`)
    // -----------------------------------------------------------------------
    //
    // The palette's fold. A menu folds a family of sibling choices behind
    // one row with a nested list beside it; this list has no "beside", so
    // the kinds take the list's place (as a question's answers do) and ←
    // or Escape puts the commands back as they were. The field says the
    // command while its kinds stand, and takes no typing.

    private choiceMode: { active: boolean; back: (() => void) | null } = { active: false, back: null };

    private enterChoiceMode(command: CommandResult) {
        const kinds = command.choices?.() ?? [];
        if (!kinds.length) return;
        // The way back: the list this row stood in, asked for again.
        const typed = this.input.value;
        const wasCommands = this.commandMode.active;
        const placeholder = this.input.placeholder;
        this.choiceMode = {
            active: true,
            back: () => {
                this.input.placeholder = placeholder;
                if (wasCommands) this.enterCommandMode(typed);
                else {
                    this.input.value = typed;
                    this.input.dispatchEvent(new Event("input", { bubbles: true }));
                }
                // The row left is the row come back to.
                const at = this.results.findIndex((r) => isCommandResult(r) && r.id === command.id);
                if (at >= 0) { this.selectedIndex = at; this.highlightSelection(true); }
            },
        };
        if (wasCommands) this.commandMode = { active: false };
        this.setGlyph(command.icon);
        this.input.value = '';
        this.input.readOnly = true;
        this.input.placeholder = command.id;
        if (this.askLabel === null) this.askLabel = this.input.getAttribute('aria-label') ?? '';
        this.input.setAttribute('aria-label', `${command.id}: choose one, Escape to go back`);
        this.input.focus();
        this.selectedIndex = Math.max(0, kinds.findIndex((kind) => kind.current));
        this.setResults(kinds.map((kind): CommandResult => ({
            id: kind.id,
            type: 'host-command',
            icon: kind.icon ?? command.icon,
            query: '',
            action: () => kind.run(),
            ...(kind.current ? { aside: CHECK_MARK } : {}),
        })));
        this.dom.dataset.asking = command.id;
        document.addEventListener("click", this.handleClickOutsideBound);
    }

    /** The kinds put away: the field its own again. Nothing is listed. */
    private exitChoiceMode() {
        this.choiceMode = { active: false, back: null };
        this.input.readOnly = this.holding > 0;
        this.input.placeholder = this.restingPlaceholder();
        this.restoreAskLabel();
        delete this.dom.dataset.asking;
        this.updateStateIcon();
    }

    /** ← or Escape among the kinds: the commands again, the folding row selected. */
    private leaveChoices() {
        const back = this.choiceMode.back;
        this.exitChoiceMode();
        back?.();
    }

    /** The field says `word` (or keeps `keep`, read-only: the file a
     *  delete names); `answers` are the rows, the first selected. */
    private askInList(word: string, glyph: string, answers: Array<{ label: string; icon: string; run: () => void | Promise<void> }>, detail?: string, keep?: string) {
        this.setGlyph(glyph);
        this.input.value = keep ?? '';
        this.input.readOnly = keep !== undefined || this.holding > 0;
        this.input.placeholder = keep !== undefined ? '' : word;
        // The question in accessible text too: the field's value is the
        // file's name now, and its placeholder no longer says it.
        if (this.askLabel === null) this.askLabel = this.input.getAttribute('aria-label') ?? '';
        this.input.setAttribute('aria-label', keep !== undefined ? `${answers[0]?.label ?? word}? Enter to confirm, Escape to cancel` : word);
        this.input.focus();
        this.selectedIndex = 0;
        this.setResults(answers.map((answer) => ({
            id: answer.label,
            type: 'file-action' as const,
            icon: answer.icon,
            query: '',
            action: () => void answer.run(),
        })));
        this.dom.dataset.asking = word;
        if (detail) this.showStatus(detail, { below: true });
        document.addEventListener("click", this.handleClickOutsideBound);
    }

    /** The field's own aria-label while a question stands (null: none asked). */
    private askLabel: string | null = null;
    private restoreAskLabel() {
        if (this.askLabel === null) return;
        if (this.askLabel) this.input.setAttribute('aria-label', this.askLabel);
        else this.input.removeAttribute('aria-label');
        this.askLabel = null;
    }

    /** Whether a question stands in the list. */
    private isAsking(): boolean {
        return this.deleteMode.active || this.overwriteMode.active || this.clearFilesystemPending || this.choiceMode.active;
    }

    /** The question put away unanswered: nothing done, the field as it was. */
    private cancelConfirmation() {
        if (this.choiceMode.active) this.exitChoiceMode();
        if (this.deleteMode.active) this.exitDeleteMode();
        if (this.overwriteMode.active) this.exitOverwriteMode();
        if (this.clearFilesystemPending) this.exitClearFilesystemConfirm();
        this.setResults([]);
        this.resetInputToCurrentFile();
    }

    private exitClearFilesystemConfirm() {
        this.clearFilesystemPending = false;
        this.restoreAskLabel();
        delete this.dom.dataset.asking;
        this.pendingConfirm = null;
        this.updateStateIcon();
        this.input.placeholder = this.restingPlaceholder();
        this.clearStatus();
    }

    private async confirmClearFilesystem() {
        if (!this.clearFilesystemPending) return;
        const action = this.pendingConfirm;
        this.exitClearFilesystemConfirm();
        this.setResults([]);
        this.resetInputToCurrentFile();
        if (action) await action();
        else await this.host.onClearFilesystem?.();
    }

    /** A vault command: confirmed first when it asks to be, then run, what
     *  it did (or what stopped it) put in the status line. */
    private async runVaultCommand(command: VaultCommand) {
        if (this.commandMode.active) this.exitCommandMode();
        this.setResults([]);
        const run = async () => {
            try {
                const said = await command.run((text) => this.showStatus(text));
                // The field names the file open now (an import may have
                // opened one where none was).
                if (!this.isAnyModeActive()) this.resetInputToCurrentFile();
                if (said) this.showStatus(said);
            } catch (error) {
                this.showStatus(`${command.id}: ${String((error as Error)?.message ?? error)}`);
            }
        };
        const detail = await command.confirm?.();
        if (detail) {
            // The field a word; the question's rows and the detail in the list.
            this.enterClearFilesystemConfirm(`${command.id}?`, command.id, detail, run);
            return;
        }
        this.resetInputToCurrentFile();
        await run();
    }

    // -----------------------------------------------------------------------
    // Overwrite mode
    // -----------------------------------------------------------------------
    private enterOverwriteMode(filePath: string, action: OverwriteMode['action'], oldPath?: string) {
        this.overwriteMode = { active: true, filePath, action, oldPath };
        this.askInList('Replace?', WARNING_ICON, [
            { label: `Replace "${filePath}"`, icon: WARNING_ICON, run: () => this.confirmOverwrite() },
            { label: 'Cancel', icon: CANCEL_ICON, run: () => this.cancelConfirmation() },
        ]);
    }

    private exitOverwriteMode() {
        this.overwriteMode = { active: false, filePath: '', action: 'create-file' };
        this.restoreAskLabel();
        delete this.dom.dataset.asking;
        this.updateStateIcon();
        this.input.placeholder = this.restingPlaceholder();
    }

    private async confirmOverwrite() {
        if (!this.overwriteMode.active) return;
        const { filePath, action, oldPath } = this.overwriteMode;
        this.exitOverwriteMode();
        if (action === 'save-as') { this.input.value = filePath; await this.createAndOpenFile(filePath); }
        else if (action === 'create-file') { this.input.value = filePath; await this.createBlankFile(filePath); }
        else if (action === 'rename' && oldPath) { this.input.value = filePath; await this.performRename(oldPath, filePath); }
    }

    private async checkOverwriteAndExecute(path: string, action: OverwriteMode['action'], execute: () => void | Promise<void>, oldPath?: string) {
        // A name only: no file is written, so none is replaced.
        if (this.host.detached) {
            this.setResults([]);
            this.open(path, { skipSave: true });
            return;
        }
        // A rename to another spelling of the same name is not a replacement,
        // even where the disk says a file of that name exists (it is this one).
        const exists = await pathTaken(this.host.fs, path, action === 'rename' ? oldPath : undefined);
        if (exists) this.enterOverwriteMode(path, action, oldPath);
        else await execute();
    }

    // -----------------------------------------------------------------------
    // File operations
    // -----------------------------------------------------------------------
    /** A file command that failed, said in the field's line; the field
     *  back on the file shown (it never names a file not open). */
    private failed(what: string, error: unknown) {
        console.warn(`${what}:`, error);
        this.resetInputToCurrentFile();
        this.showStatus(`${what}: ${String((error as Error)?.message ?? error)}`);
    }

    // (TODO: a name already taken asks first, and the answer opens it in this tab.)
    private createBlankFile(pathToOpen: string, newTab = false) {
        // Reaching here with a file at the path means the overwrite was confirmed.
        return this.switchTo(pathToOpen, () => this.fileOps.create(pathToOpen, '', { overwrite: true }), newTab);
    }

    private createAndOpenFile(pathToOpen: string) {
        return this.switchTo(pathToOpen, () => this.fileOps.create(pathToOpen, this.host.getDocContent(), { overwrite: true }));
    }

    /**
     * Make a file and open it as one step: from the press until it is open
     * (the check for a file of that name, the write, the load: seconds on a
     * slow disk) the field names the file still open, "Creating …" under
     * it, takes no keys, and the host holds the note's input
     * (`holdInput`), so nothing typed meanwhile lands in the old file; the
     * field names the new file once it is open. A name already taken asks
     * first (the overwrite question), as before.
     */
    private async createFlow(pathToOpen: string, action: 'save-as' | 'create-file', run: () => Promise<void>) {
        // Detached (a live note's fence): a name only, nothing written.
        if (this.host.detached) {
            this.setResults([]);
            this.open(pathToOpen, { skipSave: true });
            return;
        }
        this.holdSwitch(pathToOpen);
        try {
            if (await pathTaken(this.host.fs, pathToOpen)) {
                this.releaseSwitch();
                this.input.value = pathToOpen;
                this.enterOverwriteMode(pathToOpen, action);
                return;
            }
            await run();
        } finally {
            if (this.holding > 0) this.releaseSwitch();
        }
    }

    private async switchTo(pathToOpen: string, make: () => Promise<unknown>, newTab = false) {
        this.holdSwitch(pathToOpen);
        try {
            await make();
        } catch (error) {
            // Refused (a share's log, a disk): said, and the field back on
            // the file shown; nothing opened.
            this.releaseSwitch();
            return this.failed('Not created', error);
        }
        try {
            this.host.notifyFileChanged?.(pathToOpen, FileChangeType.Created);
            await this.open(pathToOpen, newTab ? { newTab } : undefined).catch(console.error);
        } finally {
            this.releaseSwitch();
            if (!this.holding) this.setResults([]);
        }
        // In a new tab, this one keeps its file (as `handleSearchResult`).
        if (newTab) { this.resetInputToCurrentFile(); this.inputTouched = false; }
        else this.setFilePath(pathToOpen);
    }

    /** Holds while a file is made and opened (counted: the flow and its
     *  step both hold). */
    private holding = 0;
    private holdSwitch(pathToOpen: string) {
        if (this.holding++ > 0) return;
        this.input.value = this.getCurrentFilePath() ?? '';
        this.input.readOnly = true;
        this.showStatus(`Creating ${pathToOpen}…`);
        this.creatingLine = this.resultsList.querySelector<HTMLElement>(":scope > .cm-search-status");
        this.host.holdInput?.(true);
    }
    /** The "Creating …" line while a file is made and opened. */
    private creatingLine: HTMLElement | null = null;
    private releaseSwitch() {
        if (this.holding === 0 || --this.holding > 0) return;
        // A delete's question holds the field read-only too.
        this.input.readOnly = this.deleteMode.active;
        this.host.holdInput?.(false);
        // The file exists (or was refused, which says so in a line of its
        // own): "Creating …" goes. It once stayed over the new note or the
        // fence's code until something else drew the list (m4's final
        // pass, m5 acceptance): the inner step's release found the outer
        // flow still holding and left the line, and the outer one never
        // took it down.
        if (this.creatingLine?.isConnected) this.clearStatus();
        this.creatingLine = null;
    }

    private async performRename(oldPath: string, newPath: string) {
        try {
            // The open document is the file being moved: its edits go first.
            await this.host.persist();
            // Reaching here with a file at `newPath` means the overwrite was confirmed.
            if (await pathTaken(this.host.fs, newPath, oldPath)) await this.fileOps.remove(newPath);
            await this.fileOps.rename(oldPath, newPath);
        } catch (e) {
            return this.failed('Not renamed', e);
        }
        this.host.notifyFileChanged?.(oldPath, FileChangeType.Deleted);
        this.host.notifyFileChanged?.(newPath, FileChangeType.Created);
        this.setResults([]);
        this.open(newPath, { skipSave: true });
    }

    private async importFiles(files: FileList) {
        for (const file of files) {
            const path = file.webkitRelativePath || file.name;
            // As bytes, whatever the name says: decoding as text would change
            // a file that is not UTF-8 (or strip a BOM), and the editor tells
            // text from bytes when it opens the file.
            await this.fileOps.create(path, new Uint8Array(await file.arrayBuffer()), { overwrite: true });
            this.host.notifyFileChanged?.(path, FileChangeType.Created);
        }
        if (files.length > 0) {
            const first = files[0].webkitRelativePath || files[0].name;
            this.open(first);
        }
    }

    private triggerFileImport(folder: boolean) {
        this.setResults([]);
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        if (folder) fileInput.setAttribute('webkitdirectory', '');
        else fileInput.multiple = true;
        fileInput.addEventListener('change', () => { if (fileInput.files?.length) this.importFiles(fileInput.files); });
        fileInput.click();
    }

    // -----------------------------------------------------------------------
    // Input helpers
    // -----------------------------------------------------------------------
    /** The placeholder outside any mode: the host's blank label for a block
     *  with neither a file nor a language, else none. */
    private restingPlaceholder(): string {
        return this.host.filepath || this.host.language ? '' : this.host.blankLabel ?? '';
    }

    resetInputToCurrentFile() {
        this.promptDeclined = false;
        this.lastPromptable = false;
        const currentPath = this.getCurrentFilePath();
        this.input.value = this.shownAs ?? (currentPath || this.host.language || '');
        this.fieldChanged();
    }

    private handleClickOutside(event: Event) {
        if (!this.dom.contains(event.target as Node)) this.rest();
    }

    /** The field put back to rest, as a press elsewhere puts it: any mode
     *  left, the list away, the open file named. For a host that moved the
     *  focus out of the field itself (a file it opened in an empty tab
     *  whose field was asking for one). */
    rest() {
        // A question left unanswered is a "no".
        if (this.isAsking()) return this.cancelConfirmation();
        if (this.settingsMode.active) this.exitSettingsMode();
        if (this.browseMode.active) this.exitBrowseMode();
        if (this.commandMode.active) this.exitCommandMode();
        this.setResults([]);
        this.resetInputToCurrentFile();
        this.updateStateIcon();
    }

    // -----------------------------------------------------------------------
    // Input event handlers
    // -----------------------------------------------------------------------
    /** Files matching `query`, from the host's search. */
    private async searchFiles(query: string, limit: number): Promise<FileResult[]> {
        if (!this.host.search || !query.trim() || this.host.fileless) return [];
        // A search that keeps the person waiting (a vault whose index is
        // still being read: Firefox's OPFS, many seconds) says so, in place
        // of an empty list, until its rows come.
        const token = this.searchToken;
        const waiting = setTimeout(() => {
            if (token !== this.searchToken || document.activeElement !== this.input || !this.inputTouched) return;
            const line = document.createElement("li");
            line.className = "cm-search-status";
            line.setAttribute("role", "status");
            line.textContent = "Searching…";
            this.setResults([]);
            this.resultsList.replaceChildren(line);
        }, SEARCHING_AFTER_MS);
        try {
            const hits = await this.host.search.search(query, { limit }).catch(() => []);
            return hits.map((hit) => ({ ...hit, id: hit.path }));
        } finally {
            clearTimeout(waiting);
        }
    }

    private async onInputClick() {
        if (this.namingMode.active || this.settingsMode.active || this.browseMode.active) return;
        this.resultsExpanded = false;
        const query = this.input.value;
        const token = ++this.searchToken;
        // In the command mode (or a field a host filled with `>`): the commands.
        if (this.commandMode.active || (query.startsWith('>') && this.offersCommands())) {
            this.enterCommandMode(this.commandMode.active ? query : query.slice(1).replace(/^\s+/, ''));
            return;
        }
        await this.asCurrentSearch(async () => {
            let results: SearchResult[] = [];
            if (query.trim()) {
                // Even on the "untouched" path (user just clicked into the
                // input without typing, so input.value is the current file
                // path), we still need to run the FS search so
                // `createCommandResults` can detect that the query matches
                // an existing file. Without this, `hasExactFileMatch` is
                // always false on first open and the dropdown shows
                // nonsensical "Create new file 'X'" / "Rename to 'X'"
                // entries for the file the user already has open.
                const searchResults: SearchResult[] = await this.searchFiles(query, 100);
                if (token !== this.searchToken) return;
                if (!this.inputTouched) {
                    results = this.createCommandResults(query, searchResults);
                } else {
                    const commands = this.createCommandResults(query, searchResults);
                    const { intent } = this.detectIntent(query, searchResults);
                    results = this.prioritizeResults(searchResults, commands, intent);
                }
            } else {
                results = this.createCommandResults('', []);
            }
            this.setResults(results);
            document.addEventListener("click", this.handleClickOutsideBound);
        });
    }

    private async onInputChange(event: Event) {
        const query = (event.target as HTMLInputElement).value;
        const token = ++this.searchToken;
        this.selectedIndex = 0;
        this.inputTouched = true;
        this.typedSinceOpen = true;
        this.resultsExpanded = false;

        if (this.deleteMode.active || this.overwriteMode.active || this.clearFilesystemPending) { this.input.value = ''; return; }
        if (this.namingMode.active) return;
        if (this.settingsMode.active && this.settingsMode.editing) return;

        if (this.settingsMode.active) {
            const prefix = 'settings/';
            let filter = query.startsWith(prefix) ? query.slice(prefix.length) : query;
            // Typed over from the start: nothing of the word is owed.
            if (!query.startsWith(prefix)) { this.settingsOwed = ''; this.settingsByWord = false; }
            // `settings.md`, `settings-old`: a file's name after all.
            if (this.settingsByWord && /^[.\-_]/.test(filter)) {
                const word = prefix.slice(0, prefix.length - this.settingsOwed.length).replace('/', '');
                this.settingsByWord = false;
                this.exitSettingsMode();
                this.input.value = word + filter;
                return this.onInputChange(event);
            }
            // The mode came on at `setting`, before the word was typed out:
            // its last letters are not a filter.
            if (this.settingsOwed) {
                let took = 0;
                while (took < filter.length && filter[took].toLowerCase() === this.settingsOwed[took]) took++;
                this.settingsOwed = took === filter.length ? this.settingsOwed.slice(took) : '';
                if (took) {
                    filter = filter.slice(took);
                    this.input.value = prefix + filter;
                }
            }
            this.settingsMode.filter = filter;
            this.refreshSettingsEntries();
            return;
        }
        if (this.browseMode.active) {
            // The field emptied (selected and cut, say): out of the mode.
            if (query === '') { this.leaveToPalette(); return; }
            const prefix = this.browseMode.currentPath === '/' ? '/' : this.browseMode.currentPath + '/';
            const filter = query.startsWith(prefix) ? query.slice(prefix.length) : query;
            // If the user has typed a complete filename inside the browsed
            // directory (e.g. `src/example.md`), they're creating a file, not
            // navigating — leave browse mode and fall through to the normal
            // search/create flow so the create-file commands are offered for
            // the full path. Otherwise keep filtering the directory listing.
            if (ToolbarCore.COMPLETE_FILENAME.test(filter.trim())) {
                this.exitBrowseMode();
            } else {
                this.browseMode.filter = filter;
                this.refreshBrowseEntries();
                return;
            }
        }

        // The command mode: what is typed is a command's name.
        if (this.commandMode.active) {
            // A space typed right after the `>` (`> fold`) is not the name's.
            if (/^\s/.test(query)) this.input.value = query.replace(/^\s+/, '');
            this.setResults(this.commandResults(this.input.value));
            return;
        }
        // `settings/…` typed or pasted: the settings mode, narrowed by
        // what follows the `/` (the mode's own form of the field).
        const settingsQuery = /^settings\/(.*)$/is.exec(query);
        if (settingsQuery && this.host.buildSettingsEntries) {
            this.dropSearch();
            this.enterSettingsMode(settingsQuery[1]);
            return;
        }
        // `>` typed or pasted first: into the command mode, the `>` (and
        // the space after it, as a copied `> Callout` has) taken off.
        if (query.startsWith('>') && this.offersCommands()) {
            this.enterCommandMode(query.slice(1).replace(/^\s+/, ''));
            return;
        }
        await this.asCurrentSearch(async () => {
            let results: SearchResult[] = [];
            if (query.trim()) {
                const searchResults: SearchResult[] = await this.searchFiles(ToolbarCore.splitLines(query).file, 200);
                if (token !== this.searchToken) return;
                const commands = this.createCommandResults(query, searchResults);
                const { intent, confidence } = this.detectIntent(query, searchResults);
                this.lastIntent = intent;

                // Auto-enter modes for high-confidence structural intents
                if (confidence >= 0.85) {
                    if (intent === 'browse' && query.endsWith('/')) {
                        this.enterBrowseMode(query === '/' ? '/' : query.replace(/\/+$/, ''));
                        return;
                    }
                    if (intent === 'settings' && /^settings?\/?$/i.test(query.trim())) {
                        this.enterSettingsMode();
                        this.settingsOwed = 'settings/'.slice(query.trim().length);
                        this.settingsByWord = true;
                        return;
                    }
                }

                // A command answering the whole query (a link) is offered as
                // the prompt when the query has just become one it answers;
                // typed on from there, it was declined.
                const promptable = commands.some((c) => c.prompt);
                const prompt = promptable && !this.lastPromptable && !this.promptDeclined;
                if (!promptable) this.promptDeclined = false;
                this.lastPromptable = promptable;
                this.ranked = { files: searchResults, commands, intent };
                results = this.prioritizeResults(searchResults, commands, intent, prompt);

                // Schedule AI classification for low-confidence intents
                this.scheduleAiClassify(query, searchResults, commands, confidence);
            } else {
                this.lastIntent = 'unknown';
                this.lastPromptable = false;
                this.promptDeclined = false;
                results = this.createCommandResults('', []);
                this.cancelAiClassify();
            }
            this.setResults(results);
        });
    }

    /**
     * Schedule a debounced AI intent classification request.
     * Only fires when heuristic confidence is low and AI is available.
     */
    private scheduleAiClassify(
        query: string,
        fileResults: SearchResult[],
        commands: CommandResult[],
        confidence: number,
    ) {
        this.cancelAiClassify();
        if (confidence >= 0.75 || !this.host.classifyIntent) return;

        this.aiClassifyTimer = setTimeout(async () => {
            const ctrl = new AbortController();
            this.aiClassifyAbort = ctrl;
            try {
                const aiIntent = await this.host.classifyIntent!(query, {
                    currentFile: this.getCurrentFilePath(),
                });
                if (ctrl.signal.aborted || !aiIntent) return;
                // Only re-prioritize if the input hasn't changed
                if (this.input.value === query) {
                    this.lastIntent = aiIntent;
                    const reordered = this.prioritizeResults(fileResults, commands, aiIntent);
                    this.setResults(reordered);
                }
            } catch { /* AI unavailable — silently degrade */ }
        }, 500);
    }

    private cancelAiClassify() {
        if (this.aiClassifyTimer) { clearTimeout(this.aiClassifyTimer); this.aiClassifyTimer = null; }
        if (this.aiClassifyAbort) { this.aiClassifyAbort.abort(); this.aiClassifyAbort = null; }
    }

    private onInputKeydown(event: KeyboardEvent) {
        // Backspace or Delete on an empty field leaves the mode it is in
        // for the plain palette (`leaveToPalette`). Empty means nothing
        // typed: the settings mode's `settings/` and the browse mode's `/`
        // at the root are the mode's own marks, as `>` is, so a Backspace
        // there leaves too. (Deeper in the browse mode Backspace goes up a
        // folder, below; Delete on a file's row asks to delete the file.)
        // A value being typed for a setting is left for the settings list.
        if ((event.key === "Backspace" || event.key === "Delete") && !event.altKey && !event.ctrlKey && !event.metaKey) {
            if (this.settingsMode.active && this.settingsMode.editing) {
                if (this.input.value === '') { event.preventDefault(); this.cancelSettingsEdit(); }
            } else if (this.isAnyModeActive() && (
                this.input.value === '' ||
                // A delete's question keeps the file's name in the field
                // (read-only): Backspace there is the "no", as on the
                // empty field the other questions leave.
                (this.deleteMode.active && this.input.readOnly) ||
                // The mode's mark alone, the caret at its end (a selection
                // is text being deleted, and a caret inside the mark
                // deletes a character, not the mode).
                (this.input.selectionStart === this.input.selectionEnd && this.input.selectionEnd === this.input.value.length && (
                    (this.settingsMode.active && this.settingsMode.filter === '') ||
                    (this.browseMode.active && event.key === "Backspace" && this.browseMode.filter === '' && (this.browseMode.currentPath === '/' || this.browseMode.currentPath === ''))
                ))
            )) {
                event.preventDefault();
                this.leaveToPalette();
                return;
            }
        }
        // Command mode: the list is the commands; Escape leaves the mode.
        if (this.commandMode.active && event.key === "Escape") {
            event.preventDefault(); this.exitCommandMode(); this.setResults([]); this.resetInputToCurrentFile(); this.input.blur();
            return;
        }
        // Escape with a prompt offered declines it: the list stays, the
        // prompt among the actions; a second Escape closes the list.
        if (event.key === "Escape" && this.ranked && this.results.some((r) => isCommandResult(r) && r.prompting)) {
            event.preventDefault();
            this.promptDeclined = true;
            this.selectedIndex = 0;
            const { files, commands, intent } = this.ranked;
            this.setResults(this.prioritizeResults(files, commands, intent, false));
            return;
        }
        // A question in the list (delete, replace, clear): its rows by the
        // arrows, Enter the selected, Escape the "no"; nothing is typed.
        if (this.isAsking()) {
            const results = this.results;
            if (event.key === "ArrowDown" && results.length) { this.selectedIndex = mod(this.selectedIndex + 1, results.length); this.highlightSelection(true); }
            else if (event.key === "ArrowUp" && results.length) { this.selectedIndex = mod(this.selectedIndex - 1, results.length); this.highlightSelection(true); }
            else if (event.key === "Enter" && results[this.selectedIndex]) this.selectResult(results[this.selectedIndex]);
            else if (this.choiceMode.active && (event.key === "Escape" || event.key === "ArrowLeft")) this.leaveChoices();
            else if (event.key === "Escape") this.cancelConfirmation();
            event.preventDefault();
            return;
        }
        // Naming mode
        if (this.namingMode.active) {
            if (event.key === "Enter") { event.preventDefault(); this.executeNamingMode(this.input.value); }
            else if (event.key === "Escape") { event.preventDefault(); this.exitNamingMode(); this.input.value = this.namingMode.originalQuery; }
            return;
        }
        // Settings mode
        if (this.settingsMode.active) {
            const results = this.results;
            if (this.settingsMode.editing) {
                if (event.key === "Enter") { event.preventDefault(); this.confirmSettingsEdit(); }
                else if (event.key === "Escape") { event.preventDefault(); this.cancelSettingsEdit(); }
                return;
            }
            if (event.key === "ArrowDown") { event.preventDefault(); if (results.length) { this.selectedIndex = mod(this.selectedIndex + 1, results.length); this.highlightSelection(true); } }
            else if (event.key === "ArrowUp") { event.preventDefault(); if (results.length) { this.selectedIndex = mod(this.selectedIndex - 1, results.length); this.highlightSelection(true); } }
            else if (event.key === "Enter" && results.length && this.selectedIndex >= 0) { event.preventDefault(); this.selectResult(results[this.selectedIndex]); }
            else if (event.key === "Escape") { event.preventDefault(); this.exitSettingsMode(); this.setResults([]); this.resetInputToCurrentFile(); this.input.blur(); }
            return;
        }
        // Browse mode
        if (this.browseMode.active) {
            const results = this.results;
            if (event.key === "ArrowDown") { event.preventDefault(); if (results.length) { this.selectedIndex = mod(this.selectedIndex + 1, results.length); this.highlightSelection(true); } }
            else if (event.key === "ArrowUp") { event.preventDefault(); if (results.length) { this.selectedIndex = mod(this.selectedIndex - 1, results.length); this.highlightSelection(true); } }
            else if (event.key === "Enter" && results.length && this.selectedIndex >= 0) { event.preventDefault(); this.selectResult(results[this.selectedIndex]); }
            else if (event.key === "Backspace") {
                if (this.browseMode.filter === '' && this.browseMode.currentPath !== '/') {
                    event.preventDefault();
                    const parentPath = this.browseMode.currentPath.split('/').slice(0, -1).join('/') || '/';
                    this.browseMode.currentPath = parentPath;
                    this.input.value = parentPath === '/' ? '/' : parentPath + '/';
                    this.refreshBrowseEntries();
                }
            }
            else if (event.key === "Delete" && results.length && this.selectedIndex >= 0 && !this.textSelected()) {
                const result = results[this.selectedIndex];
                if (isBrowseEntry(result) && result.type === 'browse-file') {
                    event.preventDefault(); this.exitBrowseMode(); this.enterDeleteMode(result.fullPath);
                }
            }
            else if (event.key === "Escape") { event.preventDefault(); this.exitBrowseMode(); this.setResults([]); this.resetInputToCurrentFile(); this.input.blur(); }
            return;
        }
        // → on a row that folds its kinds opens them, as in a menu (with
        // the caret at the end of what is typed: inside it, the arrow is
        // the text's).
        if (event.key === "ArrowRight" && this.input.selectionStart === this.input.value.length && this.input.selectionEnd === this.input.value.length) {
            const item = this.visibleItems[this.selectedIndex];
            if (item && item !== SHOW_MORE_SENTINEL && isCommandResult(item) && item.choices) {
                event.preventDefault();
                this.selectResult(item);
                return;
            }
        }
        // Normal search mode — navigate visibleItems
        if (event.key === "ArrowDown") {
            event.preventDefault();
            if (this.visibleItems.length) { this.selectedIndex = mod(this.selectedIndex + 1, this.visibleItems.length); this.highlightSelection(true); }
            else { this.host.focusEditor(); }
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            if (this.visibleItems.length) { this.selectedIndex = mod(this.selectedIndex - 1, this.visibleItems.length); this.highlightSelection(true); }
        } else if (event.key === "Enter" && (this.searching || (this.visibleItems.length && this.selectedIndex >= 0))) {
            event.preventDefault();
            void this.enterSelected(this.hasTabs() && (event.metaKey || event.ctrlKey));
        } else if (event.key === "Delete" && this.visibleItems.length && this.selectedIndex >= 0 && !this.textSelected()) {
            const item = this.visibleItems[this.selectedIndex];
            if (item !== SHOW_MORE_SENTINEL && !isCommandResult(item) && !isBrowseEntry(item) && !isSettingsEntry(item)) {
                event.preventDefault(); this.enterDeleteMode(item.id);
            }
        } else if (event.key === "Escape") {
            event.preventDefault(); this.dropSearch(); this.setResults([]); this.resetInputToCurrentFile(); this.input.blur();
        }
    }

    /** Text selected in the field: Delete then deletes that text, never
     *  the file on the selected row (select-all and Delete to clear the
     *  field asked to delete the open file). */
    private textSelected(): boolean {
        return this.input.selectionStart !== this.input.selectionEnd;
    }

    /** Enter on the selected result of what is typed now: while its search
     *  runs, the list shown belongs to an earlier keystroke. */
    private async enterSelected(newTab = false) {
        const query = this.input.value;
        while (this.searching) await this.searching;
        if (this.input.value !== query) return;
        if (!this.visibleItems.length || this.selectedIndex < 0) return;
        const item = this.visibleItems[this.selectedIndex];
        if (item === SHOW_MORE_SENTINEL) this.expandResults();
        else if (newTab) { this.newTabPress = true; try { this.selectResult(item); } finally { this.newTabPress = false; } }
        else this.selectResult(item);
    }

    /** Whether the host opens files in new tabs (`ToolbarHost.newTabs`):
     *  then ⌘/Ctrl with Enter or a click on a file's row asks for one. */
    private hasTabs(): boolean {
        return this.host.newTabs === true;
    }

    /** A file's row chosen with ⌘/Ctrl held, where there are tabs: the
     *  file is asked for in a new tab (`openFile`'s `newTab`). */
    private newTabPress = false;
    private withNewTab(event: MouseEvent, run: () => void) {
        this.newTabPress = this.hasTabs() && (event.metaKey || event.ctrlKey);
        try { run(); } finally { this.newTabPress = false; }
    }

    // -----------------------------------------------------------------------
    // Mode queries (for host adapters)
    // -----------------------------------------------------------------------
    isSettingsModeActive(): boolean { return this.settingsMode.active; }
    isBrowseModeActive(): boolean { return this.browseMode.active; }
    isNamingModeActive(): boolean { return this.namingMode.active; }
    /** The most recently detected intent from the toolbar input. */
    getLastIntent(): ToolbarIntent { return this.lastIntent; }
    isCommandModeActive(): boolean { return this.commandMode.active; }
    isAnyModeActive(): boolean {
        return this.namingMode.active || this.settingsMode.active || this.commandMode.active ||
            this.browseMode.active || this.deleteMode.active || this.overwriteMode.active ||
            this.clearFilesystemPending || this.choiceMode.active;
    }
}
