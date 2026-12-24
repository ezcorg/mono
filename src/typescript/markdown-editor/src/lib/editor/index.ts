// SPDX-License-Identifier: AGPL-3.0-only
import { AnyExtension, Editor, EditorOptions, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Code } from '@tiptap/extension-code';
import { MarkKeys } from './extensions/mark-keys';
import { SettingsPage } from './extensions/settings-page';
import { TableKit } from '@tiptap/extension-table'
import { MarkdownTable, MarkdownTableRow } from './extensions/table'
import { Markdown, MarkdownStorage } from 'tiptap-markdown';
import { StyleModule } from 'style-mod';

import { ExtendedCodeblock } from './extensions/codeblock';
import { ExtendedTaskItem } from './extensions/taskitem';
import { FileSystem, FileSystemOptions, persistenceOf, type FileSystemStorage } from './extensions/filesystem';
import { ConflictNotice } from './extensions/conflict-notice';
import { ProseAI } from './extensions/prose-ai';
import type { FileVersions } from '@joinezco/codeblock';
import type { TerminalHost } from './extensions/terminal';
import { noteRenamed, removeHistoriesOf, type TerminalHistoryTiming } from './extensions/terminal-history';
import { styleModule } from './styles';
import { el } from './ui/dom';
import { ExtendedLink } from './extensions/link';
import type { EmbedProvider } from './extensions/embed-providers';
import { Settings, settingsOf, type SettingsOptions } from './settings';
import { settingsFileExtensions } from './settings-file';
import { LinkMenu } from './extensions/link-menu';
import { LinkPreviews, type LinkPreviewHost } from './link-preview/extension';
import { SlashCommands, SlashCommand } from './extensions/slash-commands';
import { EmojiPicker } from './extensions/emoji-picker';
import { Toolbar, ToolbarOptions } from './extensions/toolbar';
import { InlineCodeExit } from './extensions/inline-code';
import { Typography } from './extensions/typography';
import { Automatic } from './extensions/automatic';
import { WrapSelection } from './extensions/wrap-selection';
import { MarkdownBlockPaste } from './extensions/markdown-paste';
import { BlockActions, BlockActionsOptions } from './extensions/block-actions';
import { Folding } from './extensions/folding';
import { CodeTabs } from './extensions/code-tabs';
import { SelectionMenu } from './extensions/selection-menu';
import { Sidebar, SidebarOptions } from './extensions/sidebar';
import { BulletList, OrderedList, OrderedListStart, DashListKeymap, ListItemBackspace, TaskList } from './extensions/lists';
import { Paragraph } from './extensions/paragraph';
import { ExtendedHorizontalRule } from './extensions/horizontal-rule';
import { PathComplete } from './extensions/path-complete';
import { HeadingAnchors } from './extensions/heading-anchors';
import type { WikilinkOptions } from './extensions/wikilink';
import { LinksPanel, LinksPanelOptions } from './extensions/links-panel';
import type { FrontMatterOptions } from './extensions/front-matter';
import type { MathOptions } from './extensions/math';
import type { ImageOptions } from './extensions/image';
import { FileTree, FileTreeOptions } from './extensions/file-tree';
import { Comments } from './extensions/comments';
import { CommentMarks } from './extensions/comment-gutter';
import { CommentMargin, type CommentLayout } from './extensions/comment-margin';
import { HistoryPanel } from './extensions/history-panel';
import { CommentInline } from './extensions/comment-inline';
import { commentsEnabled } from './extensions/comments-feature';
import { RailToggle } from './extensions/rail';
import { revealFragment } from './extensions/fragment';
import { fileOperations, normalizePath, type FileOperations, type FileSearch, type VfsInterface } from '@joinezco/storage';
import { Vault, type CommentIndex, type LinkIndex, type LinkResolution, type LinkResolver, type Reactions } from '@joinezco/vault';
import type { Inference } from './inference';
import { HostExtension, takenFromHost, type EditorHost } from './host';
import { defaultSlashCommands } from './commands';
import { ShareFeature, type ShareHostOptions } from './live/share';
import { Live, shortKey, type LiveHostOptions } from './live/live';
import { SyncStatus } from './live/status';
import { UserCss } from './extensions/user-css';
import { Testing } from './testing';
import { SteadyTop } from './extensions/steady-top';
import { AutomergeSchema } from './live/automerge-adapter';
import { liveCommands } from './live/commands';
import { paletteCommands } from './commands/palette';

// Override native caret blink speed on browsers that support caret-animation (Firefox 130+/Zen)
let caretBlinkInjected = false;
function injectCaretBlink() {
    if (caretBlinkInjected) return;
    caretBlinkInjected = true;
    const style = document.createElement('style');
    style.textContent = `
@supports (caret-animation: manual) {
    .ezco-mde-body {
        caret-animation: manual;
    }
    .ezco-mde-body:focus {
        animation: ezco-mde-caret-blink 530ms step-end infinite;
    }
    @keyframes ezco-mde-caret-blink {
        from, 50% { caret-color: currentColor; }
        50.1%, to { caret-color: transparent; }
    }
}`;
    document.head.appendChild(style);
}

/**
 * Mount the editor's stylesheet (the `.ezco-mde*` chrome/content styles, theme
 * variables, and the caret-blink enhancement).
 *
 * `createEditor` calls this for you. Call it yourself when you compose an editor
 * from the individually-exported extensions via `new Editor({ extensions: [...] })`,
 * so the styles + theme vars are present. Idempotent — style-mod dedupes, and the
 * caret rule is injected once. Pass a `ShadowRoot` to mount the styles inside a
 * shadow tree. No-op during SSR (no `document`).
 */
export function mountStyles(target?: Document | ShadowRoot): void {
    if (typeof document === 'undefined') return;
    StyleModule.mount(target ?? document, styleModule);
    injectCaretBlink();
}

// Shared Markdown (de)serialization config, identical across setups so a document
// round-trips the same regardless of which bundle built the editor.
import { MARKDOWN_OPTIONS } from './extensions/markdown-options';
import { syntaxExtensions } from './minimal';
export { minimalSetup } from './minimal';

/** Feature options shared by `markdownSetup` and `createEditor`. */
export type MarkdownSetupOptions = {
    /** Extra extensions appended after the defaults. */
    extensions?: AnyExtension[];
    /**
     * The one host of this editor: where its files live and where its
     * terminals and its model run (`host.ts`). Given, the editor takes
     * `fs.fs`, `terminal` and `inference` from it, and any of those given
     * beside it from somewhere else throws (one host for everything:
     * a terminal on one machine beside files on another makes no sense).
     * The app's menu and the settings page say which host it is. Without
     * it the three options work one by one, as before.
     */
    host?: EditorHost;
    /** Virtual-filesystem integration (file open/save, autosave). */
    fs?: FileSystemOptions;
    /** File-search toolbar. Pass options to configure, or `false` to omit it. */
    toolbar?: ToolbarOptions | false;
    /** Auto-generated document outline/sidebar — opt-in: built only when set. */
    sidebar?: SidebarOptions;
    /** Block-action indicator. Pass options to configure, or `false` to omit it. */
    blockActions?: BlockActionsOptions | false;
    /** Embedded CodeMirror code blocks. Pass `{ settings }`, or `false` to omit
     *  the (heavy, multi-hundred-KB) extension entirely — code fences then fall
     *  back to whatever code-block node is otherwise registered. */
    codeblock?: {
        settings?: Record<string, unknown>;
        /** Give an unnamed fence of a language with services (`ts`, `py`,
         *  `rs`, `go`) a hidden stand-in file beside the note, so completions
         *  and diagnostics work: a file the editor writes into the host's
         *  filesystem, so off unless the host asks. */
        standIns?: boolean;
        /** When a fence's language server starts: `open` (default) with
         *  the fence, so diagnostics show at rest; `focus` when the fence is
         *  first focused, so a note that is only read starts none (the
         *  TypeScript server is a worker of about 100 MB). codeblock's
         *  `languageServer`. */
        languageServer?: 'open' | 'focus';
    } | false;
    /**
     * Opens the shells of terminal blocks (```` ```terminal ```` fences,
     * the "Terminal" slash command, "Terminal" in an empty fence's
     * dropdown). `open({ cols, rows, cwd })` resolves to a
     * `TerminalHandle`: `onOutput(cb)` takes the shell's bytes, `write`
     * sends keystrokes, `resize(cols, rows)` the new size, `onExit(cb)`
     * hears the exit code, `close()` ends the session when the block goes.
     * `cwd` is the note's folder in the editor's filesystem. Without it a
     * terminal block says, in the terminal's face, how to link a host
     * (install icanhaz, open the note in eznote), and its fence is kept as
     * written. Never used by an editor that only shows (`editable: false`).
     */
    terminal?: TerminalHost;
    /** The terminal history's windows (docs/terminal-history.md): when a
     *  record is written and how long one outlives its block. For tests
     *  and hosts with reasons; the defaults are the design's. */
    terminalHistory?: TerminalHistoryTiming;
    /** Slash-command menu. Pass a custom command list, or `false` to omit it. */
    slashCommands?: SlashCommand[] | false;
    /** `:`-triggered emoji picker (dataset lazy-loaded on first use). `false` omits it. */
    emoji?: boolean;
    /** Text-selection formatting menu. `false` omits it. */
    selectionMenu?: boolean;
    /** Paths completed from the vault's files as they are typed after a
     *  backtick (inline code) or as a Markdown link's destination. `false`
     *  omits it. */
    pathComplete?: boolean;
    /** Link hover/edit popover. `false` omits it. */
    linkMenu?: boolean;
    /** Links between notes. The editor parses and renders wikilinks on its
     *  own; what they point at comes from the host's `resolver`, and the
     *  backlinks panel from its `index` (a `Vault`'s `links` from
     *  `@joinezco/vault` is both). */
    links?: LinksOptions;
    /** Front matter (a note's YAML properties). Pass `{ assignId }` to give
     *  notes opened without an `id:` one; `false` leaves front matter as text. */
    frontMatter?: FrontMatterOptions | false;
    /** `$…$` and `$$…$$` math. Pass `{ renderer }` to typeset with something
     *  other than KaTeX; `false` leaves dollars as text. */
    math?: Partial<MathOptions> | false;
    /** `[^1]` footnotes. `false` leaves them as text. */
    footnotes?: boolean;
    /** `> [!note]` callouts. `false` leaves them as plain quotes. */
    callouts?: boolean;
    /** Images. `attachments` is the vault folder pasted and dropped images are
     *  stored in (default `attachments`); `false` leaves pasting to the browser. */
    images?: Partial<ImageOptions>;
    /** Video, audio and providers' players. `providers` are the players a
     *  URL on its own line (or `![](url)`) shows as, behind a card that
     *  loads nothing until pressed: `DEFAULT_EMBED_PROVIDERS` (YouTube,
     *  Vimeo, SoundCloud, Bandcamp, CodePen, a PDF on the web) unless
     *  given; `[]` for none. Each is an `EmbedProvider`: a `name`, a pure
     *  `match(url)` (what the card shows, read from the URL alone), a
     *  `src(match)` (the player's address), the frame's `sandbox`, `allow`
     *  and `referrerPolicy`, and its `aspect`. Whether they show at all is
     *  the reader's (`embeds.players`, `embeds.media`). */
    embeds?: EmbedsOptions;
    /** Finds files by name and notes by their text, for the toolbar (the
     *  command palette) and embedded codeblocks. */
    search?: FileSearch;
    /** Creates, moves and deletes files for the toolbar and codeblocks. */
    files?: FileOperations;
    /** A model, for prose actions (rewrite, summarize, continue, an
     *  instruction): icanhaz's `inference` capability, a provider's API, a
     *  local model. Without it none is offered. */
    inference?: Inference;
    /** Previews of links (Open Graph): a card under a URL on its own line,
     *  a floating card for a link in prose on hover. The host fetches
     *  (`fetch(url, signal)`: a page's title, description, image and site
     *  name, or null); the editor caches what it gets (a week; a day for
     *  none), in the identity's vault state when there is one. Without it
     *  nothing is fetched and no card is drawn. */
    linkPreview?: LinkPreviewHost;
    /** The note's history beside it, on request (⌥⌘Y, the palette's "Show
     *  history"): its saved versions (the editor's `versions`, else
     *  `history.versions`, a log read for the history alone) and, live, its
     *  changes; an entry shown in place of the note, restored or undone.
     *  `false` for none. */
    history?: { versions?: unknown; gap?: number } | false;
    /** Every file's version log (a vault's `versions`): loads and saves go
     *  through it, a save naming the version it was made on; one made on a
     *  stale version is kept as a conflict copy. Without it, files are read
     *  and written as they are. */
    versions?: FileVersions;
    /** The vault as a tree of folders and files — opt-in: built only when set. */
    fileTree?: Omit<FileTreeOptions, 'files' | 'subscribe'>;
    /** Comment threads (the comments RFC). A note's threads are read and
     *  shown whatever is given here; `false` leaves them in the note unshown.
     *  The work is not finished and is off for every editor for now
     *  (`extensions/comments-feature.ts`): until it ships only `author` is
     *  read, as the vault's identity and whose settings are read. */
    comments?: CommentsSetupOptions | false;
    /** The reader's settings (`settings.ts`): files in the editor's
     *  filesystem (`.settings/`), in scopes, the toolbar's `settings` mode
     *  and the settings file as code to change them. On by default (in
     *  memory when there is no filesystem); `false` leaves every choice the
     *  editor's own. */
    settings?: SettingsOptions | false;
    /** The notice over the note when a save was refused for a conflict
     *  (default on). `false` for an editor that only shows a document. */
    conflictNotice?: boolean;
    /**
     * Sharing (RFC §3.1): the palette's "Share this note…" (what, who may
     * do what, Enter for the link) and "Open share link…" (or
     * `editor.storage.share.open(link)`), and the sync status line while a
     * share is open. `vault` is the note's vault (its log signing as
     * `device`), `store(id)` keeps a share (a store of its own), `device`
     * is this device's key (the transport's identity), `transport` reaches
     * the peers (nothing replicates without one), `keys` keeps the admin
     * secret (the vault's `fileKeyStore` by default), `status: true` shows
     * the status line always, `open(share, path)` opens a joined share's
     * note elsewhere. The comments' author defaults to the device key's
     * start. See `live/share.ts`.
     */
    share?: ShareHostOptions;
    /**
     * Live mode (RFC §3.2): the palette's "Edit live" and "Stop editing
     * live", the note as an Automerge document synced with the share's
     * peers, every change signed and judged by the share's auth log, who
     * wrote what as a tint ("Show who wrote what", `live.showAuthors`).
     * `signer` and `verify` default from `share`; `true` takes every
     * default. Implied by `share`. See `live/live.ts`.
     */
    live?: LiveHostOptions | true;
}

export interface EmbedsOptions {
    /** The providers whose URLs show as players; `DEFAULT_EMBED_PROVIDERS` by default. */
    providers?: readonly EmbedProvider[];
}

export interface CommentsSetupOptions {
    /** The handle comments are written as. Without it threads are shown,
     *  not written. */
    author?: string;
    /** Comments about the note, wherever they live (a vault's `comments`);
     *  the editor's own vault's when it made one. */
    index?: CommentIndex;
    /** Reactions and resolution, per identity (a vault's `reactions`); the
     *  editor's own vault's, as `author`, when it made one. */
    reactions?: Reactions;
    /** A click on commented text looks at its comment (off by default:
     *  the comment's mark in the column beside the note is the way to it,
     *  and a click on the text only places the caret). */
    openOnClick?: boolean;
    /** How comments are shown, or `false` for not at all (a host showing
     *  them its own way reads them from `editor.storage.comments`).
     *  `layout: 'float'` shows nothing beside the note: a comment opens
     *  over the note's edge, by its text, from its mark. `layout: 'column'`
     *  keeps every comment in a column beside the note, level with its
     *  text; `layout: 'panel'` (the default) in a list beside the note
     *  that scrolls on its own (`createEditor` makes the column; `mount`
     *  puts it elsewhere). `inline: false` floats an open comment over the
     *  note's edge where nothing beside the note shows them, instead of
     *  standing it within the note under its text. */
    margin?: { mount?: SidebarOptions['mount']; layout?: CommentLayout; inline?: boolean } | false;
}

export type LinksOptions = Pick<WikilinkOptions, 'resolver' | 'open'> & {
    /** The vault's link index: backlinks, dangling links, link-keeping renames. */
    index?: LinkIndex;
    /** The links panel (shown when there is an `index`). `false` omits it. */
    panel?: Omit<LinksPanelOptions, 'index'> | false;
};

export type MarkdownEditorOptions = Partial<EditorOptions> & MarkdownSetupOptions;

export type MarkdownEditor = Editor & {
    storage: {
        markdown: MarkdownStorage;
    } & Record<string, any>;
}

/** What the editor reaches the vault through. */
interface VaultServices {
    fs?: VfsInterface;
    search?: FileSearch;
    files?: FileOperations;
    resolver?: LinkResolver;
    versions?: FileVersions;
    comments?: CommentIndex;
    reactions?: Reactions;
    /** Be told when the vault changed. */
    subscribe?: (listener: () => void) => () => void;
    /** A vault the editor made for itself, to close with the editor. */
    owned?: Vault;
}

/**
 * The host's vault services, and, for any it left out while giving a
 * filesystem, a `Vault` of the editor's own over that filesystem. The editor
 * then writes through the vault's observed filesystem, so its index follows
 * every save, and the vault follows the store's own changes too (a move made
 * by the host's link index, a file written by another program), where the
 * store can report them. A rename keeps links as the host's link index means
 * them when there is one (the vault's own rewrite would follow different rules).
 */
function vaultServices(options: MarkdownSetupOptions): VaultServices {
    const hostSubscribe = options.links?.index?.subscribe ?? options.links?.resolver?.subscribe;
    const given: VaultServices = {
        fs: options.fs?.fs,
        search: options.search,
        files: options.files,
        resolver: options.links?.resolver,
        versions: options.versions,
        comments: options.comments ? options.comments.index : undefined,
        reactions: options.comments ? options.comments.reactions : undefined,
        subscribe: hostSubscribe,
    };
    if (!given.fs || (given.search && given.files && given.resolver)) return given;
    const vault = new Vault(given.fs, { identity: options.comments ? options.comments.author : undefined });
    const index: LinkIndex | undefined = options.links?.index;
    const files = options.files ?? (index ? { ...fileOperations(vault.fs), rename: (a: string, b: string) => index.rename(a, b) } : vault.files);
    return {
        fs: vault.fs,
        search: given.search ?? vault.search,
        files,
        resolver: given.resolver ?? vault.links,
        // Versions only when the host asks: a folder given as `fs` alone gets
        // no `.vault/` of records it did not ask for.
        versions: given.versions,
        comments: given.comments ?? vault.comments,
        reactions: given.reactions ?? vault.reactions,
        subscribe: hostSubscribe ?? ((listener) => vault.subscribe(listener)),
        owned: vault,
    };
}

/** Closes the vault the editor made for itself when the editor goes. */
const ownedVault = (vault: Vault) =>
    Extension.create({
        name: 'ownedVault',
        onDestroy() {
            vault.close();
        },
    });

/** Slash commands for prose actions, offered when there is a model. */
const proseSlashCommands: SlashCommand[] = [
    {
        title: 'Ask AI',
        description: 'Tell a model what to write here',
        icon: '✦',
        kind: 'insert',
        command: ({ editor, range }) => editor.chain().focus().deleteRange(range).runProseAction('ask').run(),
    },
    {
        title: 'Continue writing',
        description: 'A model writes on from here',
        icon: '✦',
        kind: 'insert',
        command: ({ editor, range }) => editor.chain().focus().deleteRange(range).runProseAction('continue').run(),
    },
    {
        title: 'Summarize note',
        description: 'A model sums the note up here',
        icon: '✦',
        kind: 'insert',
        command: ({ editor, range }) => editor.chain().focus().deleteRange(range).runProseAction('summarize').run(),
    },
]

/**
 * `files` whose renames keep the open note consistent: its unsaved edits are
 * written before links are rewritten (so the rewrite reads them), and it is
 * re-read afterwards if the rename changed it, so the next save does not put
 * the old links back. The file tree, the palette and code blocks all rename
 * through this.
 */
function keepingOpenNote(files: FileOperations | undefined, open: () => FileSystemStorage | undefined): FileOperations | undefined {
    if (!files) return files;
    return {
        create: (path, content, options) => files.create(path, content, options),
        mkdir: (path) => files.mkdir(path),
        // A note's terminal records go with it (terminal-history.ts): read
        // from the note before it is gone.
        async remove(path) {
            await removeHistoriesOf(open()?.options.fs, path);
            return files.remove(path);
        },
        async rename(oldPath, newPath) {
            // (A terminal with no link tells a rename of its note from
            // another note's load by this: terminal-history.ts.)
            noteRenamed(oldPath, newPath);
            await open()?.save();
            const count = await files.rename(oldPath, newPath);
            await open()?.refresh();
            return count;
        },
    };
}

/**
 * The default extension set — every feature the editor ships with, each a
 * standalone Tiptap unit. This is the CodeMirror-`basicSetup` analog: spread it
 * into `new Editor({ extensions: markdownSetup(opts) })` for the full experience,
 * toggle pieces off (e.g. `{ codeblock: false, emoji: false }`), or ignore it
 * entirely and compose your own from the individually-exported extensions.
 * `createEditor` is a thin wrapper over this that also builds the default layout.
 *
 * The order matches Tiptap's extension-priority expectations (e.g.
 * `MarkdownBlockPaste` must precede `Markdown`); preserve it when customizing.
 */
export function markdownSetup(options: MarkdownSetupOptions = {}): AnyExtension[] {
    // The host's functions in their places, or a throw for a mix.
    options = takenFromHost(options);
    // A device's key, given for sharing, is who comments are written as
    // when the host names nobody.
    if (options.share?.device && options.comments !== false && !options.comments?.author) {
        options = { ...options, comments: { ...options.comments, author: shortKey(options.share.device.id) } };
    }
    const liveHost: LiveHostOptions | null = options.live === true ? {} : options.live ?? (options.share ? {} : null);
    const { toolbar, blockActions, sidebar } = options;
    let persistence: FileSystemStorage | undefined;
    const given = vaultServices(options);
    const services = { ...given, files: keepingOpenNote(given.files, () => persistence) };
    const base = Array.isArray(options.slashCommands) ? options.slashCommands : defaultSlashCommands;
    const commands = [
        ...base,
        ...(options.inference ? proseSlashCommands : []),
    ];
    // What every editor inside this one (a comment's text in a card, an
    // embedded note) is built from: this setup without the chrome
    // around the note. A link followed inside opens in the note's editor.
    const hostOf = (inner: Editor): Editor | undefined => (inner.storage as any).hostEditor as Editor | undefined;
    const openInHost = async (resolution: LinkResolution, fragment: string | null, inner: Editor) => {
        const host = hostOf(inner);
        if (options.links?.open) return options.links.open(resolution, fragment, host ?? inner);
        const p = host ? persistenceOf(host) : undefined;
        if (!host || typeof p?.loadFile !== 'function') return;
        if (normalizePath(p.options.filepath ?? '') !== normalizePath(resolution.path)) await p.loadFile(resolution.path, { create: !resolution.exists });
        if (fragment) revealFragment(host, fragment);
    };
    const innerSetup = (): AnyExtension[] =>
        markdownSetup({
            fs: services.fs ? { fs: services.fs, autoSave: false } : undefined,
            search: services.search,
            files: services.files,
            links: { resolver: services.resolver, open: openInHost },
            codeblock: options.codeblock,
            embeds: options.embeds,
            inference: options.inference,
            frontMatter: false,
            footnotes: false,
            callouts: false,
            toolbar: false,
            blockActions: false,
            selectionMenu: false,
            linkMenu: false,
            comments: false,
            conflictNotice: false,
            fileTree: undefined,
            sidebar: undefined,
            settings: false,
            history: false,
        });
    // The read-only copy of the note an entry of its history is drawn on
    // (history-panel.ts): the note's syntax (its properties, footnotes and
    // callouts too), no chrome, no file of its own.
    const previewSetup = (): AnyExtension[] =>
        markdownSetup({
            search: services.search,
            files: services.files,
            links: { resolver: services.resolver, open: openInHost },
            codeblock: { ...options.codeblock, standIns: false },
            embeds: options.embeds,
            frontMatter: options.frontMatter,
            toolbar: false,
            blockActions: false,
            selectionMenu: false,
            linkMenu: false,
            comments: false,
            conflictNotice: false,
            fileTree: undefined,
            sidebar: undefined,
            settings: false,
            history: false,
        });
    return [
        ...(given.owned ? [ownedVault(given.owned)] : []),
        ProseAI.configure({ inference: options.inference }),
        ...(options.host ? [HostExtension.configure({ host: options.host })] : []),
        ...(options.conflictNotice === false ? [] : [ConflictNotice]),
        FileSystem.configure({
            ...options.fs,
            fs: services.fs,
            versions: services.versions,
            follow: services.subscribe,
            bind: (storage) => (persistence = storage),
            // A settings file opened as code is read with its schema.
            extensionsFor: (path, editor) => {
                const settings = settingsOf(editor);
                return settings && settings.isSettingsFile(path) && !path.endsWith('/schema.json') ? settingsFileExtensions(path, settings.schema, settings) : null;
            },
        }),
        // No save indicator (the maintainer: "Remove the ezco-mde-save-dot"):
        // a workspace's tab says unsaved with its dot, the palette saves and
        // switches autosave, and a settings file or style sheet in trouble
        // is said in the toolbar's field (toolbar.ts, `tellProblem`).
        // A style sheet of the reader's from the vault (`editor.css`).
        ...(services.fs ? [UserCss.configure({ subscribe: services.subscribe })] : []),
        // The test surface (`editor.storage.testing`, testing.ts): read-only.
        Testing,
        // A note at its top stays there under a load and its id's line,
        // where the view stands in for scroll anchoring (WebKit).
        SteadyTop,
        // The reader's settings, over the editor's own (read where each
        // choice is made). First: what follows may read them as it is made.
        ...(options.settings !== false
            ? [Settings.configure({
                ...options.settings,
                fs: options.settings?.fs ?? services.fs,
                user: options.settings?.user ?? (options.comments !== false ? options.comments?.author : undefined),
            }),
            // The settings as a page (the app's menu, ⌘,): in the note's
            // place, or a workspace's tab (extensions/settings-page.ts).
            SettingsPage]
            : []),
        ExtendedLink.configure({}),
        ...syntaxExtensions({ ...options, links: { ...options.links, resolver: services.resolver }, embeds: { render: innerSetup, providers: options.embeds?.providers } }),
        StarterKit.configure({
            // Our own code block (extensions/codeblock.ts), lists
            // (extensions/lists.ts: markers, letters, kinds switched), paragraph
            // (survives blank-line runs across a Markdown round-trip), link
            // (extensions/link.ts, click-to-follow + inline editor), document
            // (room for front matter) and text (escaping) replace StarterKit's —
            // disable those so there are no duplicate-name clashes.
            codeBlock: false,
            bulletList: false,
            orderedList: false,
            paragraph: false,
            link: false,
            document: false,
            text: false,
            // Ours (extensions/hard-break.ts) keeps how a break was typed.
            hardBreak: false,
            // Ours (extensions/blockquote.ts) keeps a quote under its paragraph.
            blockquote: false,
            // The divider (extensions/horizontal-rule.ts) leaves `---` on a
            // note's first line to the front matter extension's question.
            horizontalRule: false,
            // Ours, below.
            code: false,
        }),
        // Code is never touched by typing replacements: ours skip the
        // mark (extensions/typography.ts), and these ask the platform's
        // (WebKit's smart dashes, autocorrect) and spellcheck to. A new
        // line begun after code at a line's end is plain.
        Code.extend({ keepOnSplit: false }).configure({ HTMLAttributes: { spellcheck: 'false', autocorrect: 'off' } }),
        // The marks' keys, read from the settings at each press (`keys.bold`…).
        MarkKeys,
        Paragraph,
        ExtendedHorizontalRule,
        BulletList,
        OrderedList,
        OrderedListStart,
        DashListKeymap,
        ListItemBackspace,
        // Real header anchors: each heading gets a slug `id` (DOM-only, via
        // decorations — never serialized), so an outline can link to `#id`.
        HeadingAnchors,
        InlineCodeExit,
        // Every automatic transaction's undo, and the key it armed
        // (automatic.ts): first of all the extensions, by its priority.
        Automatic,
        // Dashes, ellipses and quotes as typed (settings `typography.*`;
        // never in code).
        Typography,
        // A path typed after a backtick, or as a link's destination, is
        // completed from the vault's files.
        ...(options.pathComplete !== false ? [PathComplete] : []),
        // Adjacent fences as one window with tabs (extensions/code-tabs.ts).
        CodeTabs,
        // Wrap a non-empty selection on ` (inline code), [ (brackets), " (quotes).
        WrapSelection,
        // Must come before `Markdown` so our higher-priority clipboardTextParser
        // handles block-level paste content tiptap-markdown's inline parser drops.
        MarkdownBlockPaste,
        Markdown.configure(MARKDOWN_OPTIONS),
        // Embedded codeblocks soft-wrap by default; opt out (or drop the heavy
        // CodeMirror extension entirely) via `options.codeblock`.
        ...(options.codeblock !== false
            ? [ExtendedCodeblock.configure({
                settings: options.codeblock?.settings ?? {},
                standIns: options.codeblock?.standIns ?? false,
                languageServer: options.codeblock?.languageServer ?? 'open',
                search: services.search,
                files: services.files,
                terminal: options.terminal,
                // Why the host opens none, where it says (host.ts).
                noTerminal: options.host && !options.host.terminal ? options.host.noTerminal : undefined,
                terminalHistory: options.terminalHistory,
            })]
            : []),
        TaskList,
        ExtendedTaskItem.configure({ nested: true }),
        TableKit.configure({ table: false, tableRow: false }),
        MarkdownTableRow,
        // Columns are not resizable: Markdown keeps no widths, and the
        // resizing plugin's own table node view makes Tiptap build every
        // node view (each fence's CodeMirror) a second time when it adds
        // its plugins after the view is made.
        MarkdownTable.configure({ resizable: false, allowTableNodeSelection: true }),
        ...(options.slashCommands !== false
            ? [SlashCommands.configure({ commands })]
            : []),
        // Emoji picker: `:` + 2+ chars opens a searchable grid; its ~550KB dataset
        // is dynamically imported on first use (not at editor load).
        ...(options.emoji !== false ? [EmojiPicker] : []),
        // The toolbar (also the command palette) reads its fs/filepath from
        // `options.toolbar` when given, otherwise the editor's filesystem, so a
        // consumer can configure just `mount`/`className` and still get file
        // search, file management and the editor's commands.
        ...(toolbar !== false
            ? [Toolbar.configure({
                fs: toolbar?.fs ?? services.fs,
                search: toolbar?.search ?? services.search,
                files: toolbar?.files ?? services.files,
                commands: [
                    ...(toolbar?.commands ?? (options.slashCommands !== false ? commands : [])),
                    // The palette's own actions (saving, the panels), and sharing
                    // and live mode when the host asked. The insertions above
                    // are left out by the palette (`kind: 'insert'`).
                    ...paletteCommands(),
                    ...liveCommands({ share: !!options.share, live: !!liveHost }),
                ],
                filepath: toolbar?.filepath ?? options.fs?.filepath,
                mount: toolbar?.mount,
                indicators: toolbar?.indicators,
                start: toolbar?.start,
                vault: toolbar?.vault,
                // A host's (a workspace's) tabs in the title bar.
                ...(toolbar?.tabs ? { tabs: toolbar.tabs } : {}),
                className: toolbar?.className,
                autoHide: toolbar?.autoHide ?? false,
                ...(toolbar && toolbar.joinTimeout !== undefined ? { joinTimeout: toolbar.joinTimeout } : {}),
            })]
            : []),
        ...(blockActions !== false
            ? [BlockActions.configure({ mount: blockActions?.mount }), Folding]
            : []),
        ...(options.selectionMenu !== false ? [SelectionMenu] : []),
        // Sharing and live mode (live/), when the host gave them.
        ...(options.share ? [ShareFeature.configure({ host: options.share })] : []),
        ...(liveHost ? [AutomergeSchema, Live.configure({ host: liveHost }), SyncStatus] : []),
        ...(options.linkMenu !== false ? [LinkMenu] : []),
        // Link previews, only when the host fetches them.
        ...(options.linkPreview
            ? [LinkPreviews.configure({
                host: options.linkPreview,
                fs: services.fs,
                identity: options.comments ? options.comments.author : undefined,
            })]
            : []),
        // The links panel: whenever the host supplies a link index.
        ...(options.links?.index && options.links.panel !== false
            ? [LinksPanel.configure({ ...options.links.panel, index: options.links.index })]
            : []),
        // The file tree is opt-in (built only when `fileTree` is set).
        ...(options.fileTree
            ? [FileTree.configure({ ...options.fileTree, files: services.files, subscribe: services.subscribe })]
            : []),
        // Comments: the note's threads (and those written elsewhere) found and
        // highlighted, and a margin to read and write them in. Off until the
        // work ships (comments-feature.ts), whatever the host asked for.
        ...(commentsEnabled() && options.comments !== false
            ? [
                Comments.configure({ author: options.comments?.author, index: services.comments, reactions: services.reactions, openOnClick: options.comments?.openOnClick ?? false }),
                // Each comment's mark in the annotation column beside the note.
                CommentMarks,
                ...(options.comments?.margin !== false
                    ? [
                        CommentMargin.configure({
                            mount: options.comments?.margin?.mount,
                            layout: options.comments?.margin?.layout ?? 'float',
                            inline: options.comments?.margin?.inline,
                            // A comment is written and shown in this editor, in
                            // small: the same syntax and code blocks over the
                            // same files, without the chrome around the note.
                            composer: innerSetup,
                        }),
                        // A comment opened within the note, under its text (comment-inline.ts).
                        CommentInline,
                    ]
                    : []),
            ]
            : []),
        // The note's history beside it, on request (history-panel.ts).
        ...(options.history !== false && (options.fs || options.versions)
            ? [HistoryPanel.configure({ preview: previewSetup, versions: options.history ? options.history.versions : undefined, gap: options.history ? options.history.gap : undefined })]
            : []),
        // The rail's fold, when there is a rail to fold (an outline, a file tree).
        ...(sidebar || options.fileTree ? [RailToggle] : []),
        // The outline is opt-in (generated only when `sidebar` is set).
        ...(sidebar
            ? [Sidebar.configure({
                mount: sidebar.mount,
                className: sidebar.className,
                title: sidebar.title,
            })]
            : []),
        ...(options.extensions || []),
    ];
}

/**
 * Create a Markdown-ready Tiptap Editor with the default extensions, the default
 * layout (a `.ezco-mde` wrapper of toolbar slot + [navbar | block-action gutter |
 * editable]), and the stylesheet mounted.
 *
 * A thin convenience wrapper over `markdownSetup` — for full control, build the
 * editor yourself: `new Editor({ extensions: markdownSetup(opts) })` (then call
 * `mountStyles()`), or compose from the individually-exported extensions.
 *
 * @param options Feature options plus any Tiptap `EditorOptions` overrides.
 * @returns An instance of Tiptap Editor.
 */
export function createEditor(options: MarkdownEditorOptions = {}): MarkdownEditor {
    // Before anything is built: a mix of hosts makes no editor at all.
    options = takenFromHost(options)
    const userEl = options.element as HTMLElement | undefined

    // `.ezco-mde` is a PARENT wrapper that owns the editor's default layout: a
    // (stationary) toolbar slot above a content row of [navbar | block-action
    // gutter | editable]. Chrome defaults into these slots, but any piece can be
    // relocated via its own `mount` option. Built up front so the extensions can
    // mount into the slots during editor creation. (No element → headless; we
    // skip the wrapper and keep `.ezco-mde` on the editable itself.)
    let toolbarSlot: HTMLElement | undefined
    let navHost: HTMLElement | undefined
    let gutter: HTMLElement | undefined
    let bodyHost: HTMLElement | undefined
    let annotations: HTMLElement | undefined
    let commentsHost: HTMLElement | undefined
    if (userEl && typeof document !== 'undefined') {
        const wrapper = el('div', 'ezco-mde')
        toolbarSlot = el('div', 'ezco-mde-toolbar-slot')
        const content = el('div', 'ezco-mde-content')
        navHost = el('div', 'ezco-mde-nav')
        // The gutter exists only to hold the block-action indicator: with block
        // actions off there is nothing to hold, so the column isn't built at all
        // (a built one keeps its 48px even when empty).
        if (options.blockActions !== false) gutter = el('div', 'ezco-mde-gutter')
        bodyHost = el('div', 'ezco-mde-body-host')
        // The annotation column right of the note (comment-gutter.ts): each
        // comment's mark on the line its text starts on. Neither column is
        // built while the comments work is off (comments-feature.ts).
        const comments = commentsEnabled() && options.comments !== false ? options.comments : false
        if (comments !== false) annotations = el('div', 'ezco-mde-annotations')
        // A column for comments, right of that: the panel that scrolls on
        // its own (the default, when there is room past the note's text
        // column) or a column level with the text. With `layout: 'float'`
        // comments float over the note's edge and take no room.
        const layout = comments !== false && comments?.margin !== false ? comments?.margin?.layout ?? 'float' : undefined
        if (layout === 'column' || layout === 'panel') commentsHost = el('div', 'ezco-mde-comments')
        content.append(...[navHost, gutter, bodyHost, annotations, commentsHost].filter((host): host is HTMLElement => !!host))
        wrapper.append(toolbarSlot, content)
        userEl.appendChild(wrapper)
    }
    /** A default `mount` for a piece of chrome → its slot (only when we built
     *  the wrapper). */
    const slotMount = (slot: HTMLElement | undefined) => (slot ? () => slot : undefined)

    // Default the chrome into the wrapper's slots (unless the consumer passed its
    // own `mount`, or opted the piece out with `false`), then build the default
    // extension set from the merged options.
    const setupOptions: MarkdownSetupOptions = {
        ...options,
        toolbar: options.toolbar === false
            ? false
            : { ...options.toolbar, mount: options.toolbar?.mount ?? slotMount(toolbarSlot) },
        blockActions: options.blockActions === false
            ? false
            : { ...options.blockActions, mount: options.blockActions?.mount ?? slotMount(gutter) },
        sidebar: options.sidebar
            ? { ...options.sidebar, mount: options.sidebar.mount ?? slotMount(navHost) }
            : undefined,
        fileTree: options.fileTree
            ? { ...options.fileTree, mount: options.fileTree.mount ?? slotMount(navHost) }
            : undefined,
        comments: options.comments === false
            ? false
            : {
                ...options.comments,
                margin: options.comments?.margin === false
                    ? false
                    : { ...options.comments?.margin, mount: options.comments?.margin?.mount ?? slotMount(commentsHost) },
            },
    }

    // `element` and `extensions` are handled explicitly (extras are folded into
    // `setupOptions` for `markdownSetup`), so keep them out of the spread that
    // applies the consumer's remaining Tiptap options.
    const { element: _ignoredElement, extensions: _extraExtensions, ...restOptions } = options

    const editor = new Editor({
        extensions: markdownSetup(setupOptions),
        editorProps: {
            attributes: options.editorProps?.attributes || {},
            ...(options.editorProps || {}),
        },
        content: options.content || '',
        onUpdate: options.onUpdate || (() => { }),
        // The note takes focus when it is made, where its selection is,
        // unless the host says otherwise (`false`): it is what the host is
        // for. Passed through as given: `undefined` is what Tiptap focuses
        // on without moving the selection (`true` would move it to the start).
        autofocus: options.autofocus,
        // `editable`, `injectCSS` and the rest come with the consumer's
        // options below, only when given: passed as `undefined` they would
        // override Tiptap's defaults (an `editable: undefined` made
        // `editor.isEditable` false, and every code block read-only).
        ...restOptions,
        // Mount ProseMirror into the wrapper's body host (or the consumer's
        // element if no wrapper was built). With neither (headless), leave
        // `element` UNSET so Tiptap creates its own detached view — explicitly
        // passing `element: undefined` would instead leave the view unmounted.
        ...((bodyHost ?? userEl) ? { element: bodyHost ?? userEl } : {}),
    });
    // The editable carries `.ezco-mde-body` (the content styles). With no
    // wrapper (headless), it also keeps `.ezco-mde` so the theme vars resolve.
    editor.view.dom.classList.add('ezco-mde-body');
    if (!bodyHost) editor.view.dom.classList.add('ezco-mde');

    mountStyles();
    loadNoteFace(editor);
    return editor as MarkdownEditor;
}

/**
 * The note's face asked for as the editor is made, not when the first text
 * set in it is drawn (the browser's way): a note that arrives later (a
 * joiner's, into an empty editor) was drawn in the fallback face, then
 * reflowed a moment later when its own face had loaded, its lines
 * rewrapped under a click made in between, and the person's first keys
 * went to whatever line had moved there (the end of the list, in the
 * acc3-first-keys scenarios). Whatever face the note is set in (a host's
 * own included) is the one asked for, so a host that sets its own still
 * never downloads ours.
 */
function loadNoteFace(editor: Editor): void {
    if (typeof document === 'undefined' || !document.fonts?.load) return
    const ask = () => {
        if (editor.isDestroyed || !editor.view.dom.isConnected) return
        const style = getComputedStyle(editor.view.dom)
        // Upright and italic (a face of its own in ours; bold is the same
        // variable file): a note's emphasis reflowed its line as well.
        for (const slant of ['', 'italic ']) void document.fonts.load(`${slant}${style.fontSize} ${style.fontFamily}`).catch(() => {})
    }
    // A host's element may join the page after the editor is made.
    if (editor.view.dom.isConnected) ask()
    else requestAnimationFrame(ask)
}

// ── Individual extensions ───────────────────────────────────────────────────
// Every feature is a standalone Tiptap extension/node/mark. Export them so a
// consumer can compose a custom editor (`new Editor({ extensions: [...] })`)
// instead of taking the whole `markdownSetup`/`createEditor` bundle — import only
// what you use and the rest tree-shakes away (`sideEffects: false`). The setup
// functions above use these same units.
export { FileSystem } from './extensions/filesystem';
export { ConflictNotice } from './extensions/conflict-notice';
export { ProseAI, type ProseAIOptions } from './extensions/prose-ai';
export { openDocuments, type OpenDocuments, type OpenDocument, type TextEdit, type TextRange, type TextPosition, type EditResult } from './extensions/edits';
export type { FileSystemOptions, FileSystemStorage, FileEvent, LoadOptions } from './extensions/filesystem';
export { ExtendedLink } from './extensions/link';
export { Settings, settingsOf, EditorSettingsSchema, editorSettingsJsonSchema } from './settings';
export { SettingsPage, settingsPageOf, SECTIONS as SETTINGS_SECTIONS, LEFT_TO_FILES, type SettingsPageHost, type SettingsPageStorage } from './extensions/settings-page';

// Where a workspace's tabs are (`layout.tabs`): what a host's control says and runs.
export { tabsPlacement, setTabsPlacement, type TabsPlacement } from './ui/tabs-placement';
export type { SettingsOptions, SettingsStorage, EditorSettings, SettingPath } from './settings';
export { Testing, testingOf } from './testing';
export type { TestState, Busy } from './testing';
export { vaultCommands, type VaultArchiveOptions } from './vault-archive';
export { clearToolbarStatus, showToolbarStatus, openToolbarField } from './extensions/toolbar';
export { showVaultProgress, vaultProgressOf, type VaultProgress, type VaultProgressError } from './extensions/vault-progress';
export { Wikilink, WikilinkKeys, wikilinkLabel } from './extensions/wikilink';
export { LinksPanel } from './extensions/links-panel';
export { FrontMatter, FrontMatterDocument, documentId } from './extensions/front-matter';
export type { FrontMatterOptions } from './extensions/front-matter';
export { Mathematics, MathInline, MathBlock, katexRenderer } from './extensions/math';
export type { MathOptions, MathRenderer } from './extensions/math';
export { FootnoteReference, FootnoteDefinition } from './extensions/footnote';
export { Span, parseSpanAttributes, formatSpanAttributes, type SpanAttributes } from './extensions/span';
export { Comments, commentsKey, commentAt, authorOf, commentFileName, commentsFolderFor, RESOLVED, DELETED_BODY } from './extensions/comments';
export type { CommentsOptions, CommentsStorage, CommentTarget, CommentInfo, WebAnnotation } from './extensions/comments';
export { CommentMargin, type CommentMarginOptions } from './extensions/comment-margin';
export { HistoryPanel, type HistoryPanelOptions, type HistoryState } from './extensions/history-panel';
export { loadHistory, undoParts, type HistoryEntry } from './extensions/history';
export { CommentMarks } from './extensions/comment-gutter';
export { CommentInline } from './extensions/comment-inline';
export { Callout, CalloutTitle, CalloutKindMenu, CALLOUT_KINDS, calloutIcon, calloutType, type CalloutKind } from './extensions/callout';
export { SourceView } from './extensions/source-view';
export { MarkdownText } from './extensions/text';
export { Image, attachImages } from './extensions/image';
export type { ImageOptions } from './extensions/image';
export { Embed } from './extensions/embed';
export { RichEmbeds, ownLineUrl, ownLineCard, ownLines, markedPlain, leaveCard, NO_PREVIEW_CLASS, addOwnLineCase, redrawOwnLines, playerCase, playerCard, type OwnLineCard, type OwnLineCase, type RichEmbedsOptions, type RichEmbedsStorage } from './extensions/rich-embeds';
export { DEFAULT_EMBED_PROVIDERS, matchProvider, embedSnippet, youtube, vimeo, spotify, soundcloud, bandcamp, appleMusic, codepen, loom, figma, pdf as pdfProvider, type EmbedProvider, type EmbedMatch, type EmbedSnippet } from './extensions/embed-providers';
export { openEmbedPrompt, readEmbedInput, insertEmbed } from './extensions/embed-command';
export { FileTree } from './extensions/file-tree';
export type { FileTreeOptions } from './extensions/file-tree';
export type { LinksPanelOptions } from './extensions/links-panel';
export type { WikilinkOptions, WikilinkStorage } from './extensions/wikilink';
export { findFragment, revealFragment } from './extensions/fragment';
export { ExtendedCodeblock, codeblockRegistry } from './extensions/codeblock';
export { askBeforeLosing, hostOf, hostLine, hostWord, leaveSafely, lostWords, overHost, takenFromHost, type EditorHost, type HostAction, type HostState } from './host';
export { mountTerminal, isTerminal, TERMINAL_LANGUAGE, TERMINAL_ROWS, type TerminalHandle, type TerminalHost, type MountedTerminal } from './extensions/terminal';
// A terminal's stored history (docs/terminal-history.md): for a host that
// wants every record written before it lets its page go, or draws a
// terminal of its own with `mountTerminal`.
export { saveTerminalHistories, clearTerminalHistory, type TerminalState } from './extensions/terminal';
export { terminalHistory, isHistoryPath, parseRecord as parseTerminalRecord, HISTORY_DIR as TERMINAL_HISTORY_DIR, type TerminalHistory, type TerminalHistoryOptions, type TerminalRecord } from './extensions/terminal-history';
export { isDoodle, parseDoodle, addStroke, removeLastStroke, emptyDoodle, strokeMarkup, DOODLE_LANGUAGE, DOODLE_WIDTH, DOODLE_HEIGHT, INKS as DOODLE_INKS, type Stroke as DoodleStroke } from './extensions/doodle';
export type { ExtendedCodeblockOptions } from './extensions/codeblock';
export { ExtendedTaskItem } from './extensions/taskitem';
export type { ExtendedTaskItemOptions } from './extensions/taskitem';
export { Paragraph } from './extensions/paragraph';
export { ExtendedHorizontalRule } from './extensions/horizontal-rule';
export { PathComplete, completions as pathCompletions, type PathCompletion } from './extensions/path-complete';
export { BulletList, OrderedList, OrderedListStart, DashListKeymap, retypeListItem, orderedLabel, letterIndex, ListItemBackspace } from './extensions/lists';
export type { ListTarget } from './extensions/lists';
export { HeadingAnchors } from './extensions/heading-anchors';
export { InlineCodeExit } from './extensions/inline-code';
export { Typography } from './extensions/typography';
export { Automatic, markAutomatic, undoAutomatic, automaticState } from './extensions/automatic';
export { WrapSelection } from './extensions/wrap-selection';
export { MarkdownBlockPaste } from './extensions/markdown-paste';
export { SlashCommands } from './extensions/slash-commands';
export type { SlashCommand, SlashCommandsOptions } from './extensions/slash-commands';
export { EmojiPicker, prefetchEmojiData } from './extensions/emoji-picker';
export type { EmojiPickerOptions } from './extensions/emoji-picker';
export { SelectionMenu } from './extensions/selection-menu';
export { LinkMenu } from './extensions/link-menu';
export { LinkPreviews, linkPreviewsOf, ownLineLink, notePreviews, previewsAllowed } from './link-preview/extension';
export type { LinkPreviewHost, LinkPreviewsOptions, LinkPreviewsStorage, OwnLineLink } from './link-preview/extension';
export { parseLinkPreview, decodeHtml, MAX_PAGE_BYTES, type LinkPreviewData } from './link-preview/parse';
export { LinkPreviewCache, cachePath, PREVIEW_FRESH_MS, PREVIEW_FAILED_MS, PREVIEW_TIMEOUT_MS, type LinkPreviewFetch, type CachedPreview } from './link-preview/cache';
export { Toolbar } from './extensions/toolbar';
export type { ToolbarOptions, ToolbarMount, EditorTabs } from './extensions/toolbar';
export { Sidebar } from './extensions/sidebar';
export type { SidebarOptions, SidebarMount } from './extensions/sidebar';
export { BlockActions } from './extensions/block-actions';
export { Folding, foldsOf, foldAt, type Fold } from './extensions/folding';
export { CodeTabs, codeTabsAt, activeBlockOf, isHiddenCodeTab, keepApartFromCodeAbove } from './extensions/code-tabs';
export { codeRuns, codeRunAt, type CodeRun } from './extensions/code-runs';
export type { BlockActionsOptions, BlockActionsMount } from './extensions/block-actions';
export { defaultSlashCommands } from './commands';
export { slugify, computeHeadingSlugs } from './extensions/slug-utils';
export type { HeadingSlug } from './extensions/slug-utils';

// Sharing and live mode (live/).
export { ShareFeature, shareOf, type ShareHostOptions, type ShareState, type ShareStorage } from './live/share';
export { Live, liveOf, liveSigner, shareVerify, liveChannel, hueOf, type LiveHostOptions, type LiveStorage } from './live/live';
export { SyncStatus, statusText } from './live/status';
export { openShareDialog, openShareLinkDialog } from './live/share-dialog';
