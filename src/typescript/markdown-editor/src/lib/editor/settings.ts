// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The editor's settings: what a reader may choose over the editor's own
 * choices, kept as files (`@joinezco/config`) in the vault the editor is
 * over, in scopes (everywhere, this device, this editor instance), YAML by
 * default. A setting exists wherever the editor's preference over a range
 * of choices might not be the reader's: declare it here (the schema), with
 * its default and a line saying what it does, and read it where the
 * choice is made through `settingsOf(editor)`, so a change in a file (or
 * from the toolbar's settings mode) reaches the feature at once.
 *
 * The schema is the source of the quick UI (the toolbar's `settings`
 * entries, built from `fields()`), of `schema.json` beside the files, and
 * of the completion and checking the settings file gets when opened as
 * code (`settings-file.ts`).
 */
import { Extension, type Editor } from '@tiptap/core'
import { Config, defaultsOf, deviceId, fromZod, z, type ConfigFiles, type Format, type Scope } from '@joinezco/config'
import { localFiles } from './settings-memory'
import { parseDocument } from 'yaml'
import { normalizePath } from '@joinezco/storage'
import { persistenceOf } from './extensions/filesystem'
import { commentsEnabled } from './extensions/comments-feature'
import { KEY_DEFAULTS, KEY_PATTERN, effectiveKey, type KeyPath } from './keys'

/** A key setting: a ProseMirror key name, checked by its form. */
const key = (path: KeyPath, what: string) =>
    z.string().regex(new RegExp(KEY_PATTERN)).default(KEY_DEFAULTS[path]).describe(`${what} A key as ProseMirror names it: \`Mod-\` (⌘ on a Mac, Ctrl elsewhere), \`Alt-\`, \`Shift-\`, \`Ctrl-\` before the key (\`Mod-Shift-p\`); empty for none.`)

export const EditorSettingsSchema = z.object({
    // The host's to apply (a `data-theme` on its root, its window's own
    // theme): the editor's menu and settings page write it, the host
    // reads it (mission 10, item 1). Before the vault is read a host
    // paints from a copy of its own (eznote's localStorage).
    appearance: z
        .object({
            theme: z.enum(['auto', 'light', 'dark']).default('auto').describe('The colours the app is drawn in: light, dark, or auto (whatever the system is set to).'),
            // The chrome's design (mission 11; ui/borders.ts, docs/borderless.md).
            // The host's to apply too: `data-borders` beside `data-theme`.
            borders: z.enum(['lines', 'none']).default('lines').describe('How the window’s parts are told apart: lines (hairlines round bars, panels, cards, menus and fields) or none, the borderless design (tints, space and shadow, with a line only where nothing else will do).'),
        })
        .meta({ title: 'Appearance' }),
    // What stands around the note (mission 10, items 3 and 4). Read by
    // the rail (extensions/rail.ts) and the workspace (src/lib/workspace).
    layout: z
        .object({
            sidePanel: z.boolean().default(true).describe('Show the side panel beside the note (the outline, the files, and the tabs when they are kept there). Off, the note stands alone; the button at the start of the tab bar, the menu or ⌥⌘B brings the panel back.'),
            tabs: z.enum(['top', 'side']).default('top').describe('Where a pane’s tabs are: in the bar over the note (top), or as a list in the side panel (side). With the side panel hidden they are in the bar either way.'),
        })
        .meta({ title: 'Layout' }),
    editor: z
        .object({
            font: z.string().default('').describe('The face the note is set in (a CSS font-family); empty for the editor’s own, Source Serif 4.'),
            measure: z.number().min(20).max(120).default(38).describe('How wide the note’s text column is, in ems of its text size.'),
            css: z.string().default('').describe('A CSS file of the vault (a path such as `theme.css`) laid over the editor’s own styles, read again as it changes. Its rules apply inside the editor; `@import` and any `url()` that is not a file of the vault are not followed.'),
        })
        .meta({ title: 'The note' }),
    // Read at each key by the input rules (extensions/typography.ts).
    typography: z
        .object({
            emDash: z.boolean().default(true).describe('Turn two hyphens typed between words (`one--two`, `one -- two`) into an em dash (—) as you type on; never `---`, an arrow (`-->`) or a flag (`--verbose`). ⌘Z right after gives the hyphens back. Never in code.'),
            ellipsis: z.boolean().default(true).describe('Turn three dots typed (`...`) into an ellipsis (…); ⌘Z right after gives the dots back. Never in code.'),
            doubleQuotes: z.boolean().default(true).describe('Turn straight double quotes into curly ones as you type (an opening “ after a space or a bracket, a closing ” after a word), and wrap a selection in them when you type `"` over it. ⌘Z right after gives the straight quote back. Never in code.'),
            singleQuotes: z.boolean().default(true).describe('Turn straight single quotes and apostrophes into curly ones as you type (‘quoted’, it’s). ⌘Z right after gives the straight quote back. Never in code.'),
        })
        .meta({ title: 'Typing' }),
    // Offered only while the comments work is on (extensions/comments-feature.ts).
    comments: z
        .object({
            panel: z.boolean().default(false).describe('Show every comment in a panel beside the note, where there is room (⌘⇧M shows or hides it).'),
            anchored: z.boolean().default(true).describe('Keep each comment in the panel level with its text, scrolling with the note, rather than in a list of its own.'),
            showResolved: z.boolean().default(false).describe('Keep resolved comments in the panel.'),
            openOnClick: z.boolean().default(false).describe('A click on commented text looks at its comment (the comment’s tag at the end of its words always does).'),
            step: z.number().min(0).max(64).default(32).describe('How far a comment in the panel steps out towards its text as the note is read past it, in pixels.'),
            inline: z.boolean().default(false).describe('Open a comment within the note, its text moving aside for it; off (the default), its card opens under the text it is about, over what follows.'),
            beside: z.boolean().default(true).describe('Open a comment beside the text it is about, the paragraph in one column and the comment in the other; off, under the paragraph.'),
        })
        .meta({ title: 'Comments' }),
    embeds: z
        .object({
            players: z.boolean().default(true).describe('Show a video, track or pen linked on a line of its own as its player (YouTube, Vimeo, SoundCloud, Bandcamp, CodePen), loaded only when pressed; off, the URL stays a link.'),
            media: z.boolean().default(true).describe('Play video and audio and show PDFs from the vault in the note; off, each is a small card naming the file.'),
        })
        .meta({ title: 'Embeds' }),
    frontMatter: z
        .object({
            collapsed: z.boolean().default(true).describe('Fold a note’s properties (its front matter) to one line until the caret goes in.'),
            summary: z.enum(['hidden', 'properties', 'count', 'none']).default('hidden').describe('What the folded line shows: nothing but a blank line (the block’s glyph in the margin, a press or the caret moved up into it opens them), the properties’ values, how many there are, or no line at all.'),
            quiet: z.array(z.string()).default(['id']).describe('Keys the folded line leaves out, drawn faint when open.'),
        })
        .meta({ title: 'Properties' }),
    // Read only where the host gave `linkPreview` (link-preview/extension.ts):
    // without it nothing is fetched, whatever these say.
    linkPreviews: z
        .object({
            cards: z.boolean().default(true).describe('Show a card (title, description, image) under a URL standing on its own line.'),
            hover: z.boolean().default(true).describe('Show a link’s card floating by it when the pointer rests on it.'),
            popover: z.boolean().default(true).describe('Show a link’s card in its link popover, under the address (and the card of an address as it is typed there).'),
        })
        .meta({ title: 'Link previews' }),
    // Read where the editor writes files (extensions/filesystem.ts): the
    // host's `fs.autoSave` is the default until the reader chooses.
    files: z
        .object({
            autosave: z.boolean().default(true).describe('Write the note to its file as you type (a moment after you stop); off, ⌘S or the palette’s “Save” writes it.'),
        })
        .meta({ title: 'Files' }),
    // Read only where the host gave `live` or `share` (live/live.ts).
    live: z
        .object({
            auto: z.boolean().default(true).describe('Edit live as soon as you make a share link or open one (“Share this note…”, “Open share link…”); off, “Edit live” starts it.'),
            showAuthors: z.boolean().default(false).describe('In a note edited live, tint each writer’s text in a colour of their own (and name them on hover).'),
            presence: z.boolean().default(true).describe('In a note edited live, show where the others’ carets are, each with their name.'),
            bridge: z.boolean().default(false).describe('A note you shared by two links: edit live with the people of both at once (your copy carries each side’s typing to the other). Off, live with one share: the other link’s people are not live with you.'),
        })
        .meta({ title: 'Live editing' }),
    // Read by the doodle's tools (extensions/doodle.ts) when they open.
    doodle: z
        .object({
            colours: z.array(z.string().regex(/^#[0-9a-f]{6}$/i)).max(8).default([]).describe('The colours last chosen with a drawing’s colour picker (its last swatch), newest first, offered as swatches beside the inks.'),
            customTip: z.string().default('').describe('The brush tip last drawn in a drawing’s tip pad, as SVG path data in a box from -1 to 1 (empty: none yet). A stroke drawn with it carries the tip in its file.'),
        })
        .meta({ title: 'Drawing' }),
    // Read by a terminal block whenever it would read or write its record
    // (extensions/terminal-history.ts, docs/terminal-history.md).
    terminal: z
        .object({
            history: z.boolean().default(true).describe('Keep what a terminal block showed, so it is there when the note is reopened. What the terminal prints (commands and their output, secrets included) is written to a hidden file in the vault, `.terminal/<id>.log`, which the block’s fence names. The editor never sends it with a share, a live session or the note’s versions; an export, a backup or a sync tool of the vault’s folder includes it, and git is told to ignore the folder (`.terminal/.gitignore`). Off: nothing is written, records already there are not shown and stay until cleared (the block’s menu, “Clear history”).'),
        })
        .meta({ title: 'Terminal' }),
    // Read by the history panel (extensions/history.ts).
    history: z
        .object({
            gap: z.number().min(0).default(5).describe('In the history, one person’s saves or live changes less than this many minutes apart are one entry.'),
        })
        .meta({ title: 'History' }),
    // Offered only where the host keeps its vault in the browser and reads
    // this before opening it (`settings: { browserStorage: true }`): the
    // store is chosen before the vault, and so these files, can be read,
    // so the host writes a change of the choice through to where it reads
    // it from (storage's `setBackendPreference`), and it takes effect on
    // the next open. Nothing moves the vault (the recipe in the
    // description). The editor itself never reads it.
    storage: z
        .object({
            backend: z
                .enum(['auto', 'opfs', 'indexeddb'])
                .default('auto')
                .describe('Where this browser keeps the vault: auto (IndexedDB in Firefox, whose OPFS is slow per file; the OPFS elsewhere), opfs or indexeddb. Takes effect on the next reload, and each store holds a vault of its own: to take this one along, Export vault, Clear vault, switch this, reload, then Import vault (the Commands, ⇧⌘P).'),
        })
        .meta({ title: 'Storage' }),
    // Read at each key (keys.ts), so a change applies at once.
    keys: z
        .object({
            palette: key('keys.palette', 'Opens the palette: files, notes and commands.'),
            commands: key('keys.commands', 'Opens the palette at the commands alone. In Firefox and Safari, which keep ⇧⌘P for a private window, Mod-Alt-p unless one is chosen here.'),
            blockMenu: key('keys.blockMenu', 'Opens the menu of the block the caret is in.'),
            comment: key('keys.comment', 'Writes a comment on the selection (while comments are on).'),
            history: key('keys.history', 'Shows the note’s history beside it, or puts it away.'),
            save: key('keys.save', 'Writes the note to its file now (with autosave off, the way to save), wherever the caret is, in a code block too.'),
            newTab: key('keys.newTab', 'In a workspace (tabs and splits): a new empty tab, its field open to choose a file. Mod-t in eznote, whose keys a browser does not keep.'),
            closeTab: key('keys.closeTab', 'In a workspace: closes the tab shown (the last tab of a pane closes the pane). Mod-w in eznote.'),
            nextTab: key('keys.nextTab', 'In a workspace: the next tab of the pane. In eznote Mod-Shift-] on a Mac, Ctrl-Tab elsewhere.'),
            previousTab: key('keys.previousTab', 'In a workspace: the tab before, in the pane. In eznote Mod-Shift-[ on a Mac, Ctrl-Shift-Tab elsewhere.'),
            splitRight: key('keys.splitRight', 'In a workspace: halves the pane side by side, a new empty tab after it (right, or left in a right-to-left page).'),
            splitDown: key('keys.splitDown', 'In a workspace: halves the pane, a new empty tab below it.'),
            nextPane: key('keys.nextPane', 'In a workspace: the focus to the next pane (round the end), into its file where its caret was.'),
            previousPane: key('keys.previousPane', 'In a workspace: the focus to the pane before.'),
            sidePanel: key('keys.sidePanel', 'Shows the side panel beside the note, or hides it.'),
            settings: key('keys.settings', 'Opens the settings page (in a tab, where there are tabs).'),

            bold: key('keys.bold', 'Makes the selection bold, or takes the bold off it. The selection menu shows this key beside Bold.'),
            italic: key('keys.italic', 'Makes the selection italic, or takes the italic off it.'),
            strike: key('keys.strike', 'Strikes the selection through, or takes the strike off it.'),
            code: key('keys.code', 'Makes the selection inline code, or plain text again.'),
            link: key('keys.link', 'Opens the link field for the selection (or the link the caret is in); on a selection that is all link, takes the link off.'),
        })
        .meta({ title: 'Keys' }),
})

export type EditorSettings = z.infer<typeof EditorSettingsSchema>

/** The schema as JSON Schema: `schema.json` beside the files, and what the
 *  settings file is checked and completed against when opened as code. */
export const editorSettingsJsonSchema = fromZod(EditorSettingsSchema, { title: 'Editor settings', description: 'What the editor does by default, and what you would rather it did.' })

/** The schema without some of its groups: what an editor offers (in the
 *  toolbar, in `schema.json`, to the file opened as code) without the
 *  features they set: `comments` while the comments work is off
 *  (`extensions/comments-feature.ts`), `linkPreviews` without a host's
 *  `linkPreview`. */
function schemaWithout(groups: string[]): typeof editorSettingsJsonSchema {
    if (!groups.length) return editorSettingsJsonSchema
    const properties = { ...(editorSettingsJsonSchema.properties ?? {}) } as Record<string, unknown>
    for (const group of groups) delete properties[group]
    return { ...editorSettingsJsonSchema, properties } as typeof editorSettingsJsonSchema
}

export interface SettingsOptions {
    /** Where the files are kept: the editor's own filesystem by default. */
    fs?: ConfigFiles
    /** Whose settings (an identity): the comments' author by default. */
    user?: string
    /** This device's name; `deviceId()` (kept in this browser) by default.
     *  `false` for no device scope. */
    device?: string | false
    /** The host's name for this editor instance, for settings that are its
     *  alone; without one there is no instance scope. */
    instance?: string
    /** The folder, vault-relative (`.settings`). */
    root?: string
    /** What a new file is written as (`yaml`). */
    format?: Format
    /** Where a choice made from the editor's own chrome (the panel's
     *  switches) goes: the device by default, so a choice made on a laptop
     *  stays the laptop's. */
    chromeScope?: Scope
    /** The host keeps its vault in the browser's storage and honours
     *  `storage.backend` when it next opens it: offer that group (left out
     *  by default, as it means nothing to a host with a disk of its own). */
    browserStorage?: boolean
}

/** A dotted path into the settings (`comments.openOnClick`). */
export type SettingPath =
    | 'appearance.theme'
    | 'appearance.borders'
    | 'layout.sidePanel'
    | 'layout.tabs'
    | 'editor.font'
    | 'editor.measure'
    | 'editor.css'
    | 'typography.emDash'
    | 'typography.ellipsis'
    | 'typography.doubleQuotes'
    | 'typography.singleQuotes'
    | 'comments.panel'
    | 'comments.anchored'
    | 'comments.showResolved'
    | 'comments.openOnClick'
    | 'comments.step'
    | 'comments.inline'
    | 'comments.beside'
    | 'embeds.players'
    | 'embeds.media'
    | 'frontMatter.collapsed'
    | 'frontMatter.summary'
    | 'frontMatter.quiet'
    | 'linkPreviews.cards'
    | 'linkPreviews.hover'
    | 'linkPreviews.popover'
    | 'files.autosave'
    | 'live.auto'
    | 'live.showAuthors'
    | 'live.presence'
    | 'doodle.colours'
    | 'doodle.customTip'
    | 'live.bridge'
    | 'terminal.history'
    | 'history.gap'
    | 'storage.backend'
    | KeyPath

type At<P extends string> = P extends `${infer H}.${infer R}` ? (H extends keyof EditorSettings ? At2<EditorSettings[H], R> : never) : never
type At2<O, R extends string> = R extends keyof O ? O[R] : never

export interface SettingsStorage {
    /** The value at `path`, the files laid over the defaults (the defaults
     *  alone until the files are read). */
    get<P extends SettingPath>(path: P): At<P>
    /** The value at `path` someone chose (in any scope's file), or
     *  undefined: for a feature whose own default is the host's to give. */
    chosen<P extends SettingPath>(path: P): At<P> | undefined
    /** The scopes whose own file holds a choice at `path`, the least
     *  particular first (the last one's is the one in effect): what a Reset
     *  must clear, and how a write to a scope under another's is known to
     *  be hidden. */
    chosenIn(path: SettingPath): Scope[]
    /** The host's default for `path`, over the schema's: a setting whose
     *  default is a host option (`files.autosave` is `fs.autoSave`), so
     *  `get` says what is in effect until the reader chooses. */
    setHostDefault<P extends SettingPath>(path: P, value: At<P>): void
    /** @internal The hosts' defaults, by path. */
    hostDefaults: Record<string, unknown>
    /** A quiet word the host puts beside a setting's row in the toolbar's
     *  settings mode: what is in effect where only the host knows it (the
     *  store the vault is in, for `storage.backend`). Null takes it away. */
    setHostNote(path: SettingPath, note: string | null): void
    /** @internal The hosts' notes, by path. */
    hostNotes: Record<string, string>
    /** Set a value in a scope's file (`chromeScope` by default). When that
     *  file is open in the editor's code view, the view takes the change in
     *  under its unsaved edits (`refresh`): the file being edited is the
     *  store, and a save of a stale view would put the choice back as it
     *  was. */
    set<P extends SettingPath>(path: P, value: At<P>, scope?: Scope): Promise<void>
    /** Take the choice at `path` out of a scope's file (its default again),
     *  as `set` writes. */
    unset(path: SettingPath, scope?: Scope): Promise<void>
    /** @internal `set` and `unset`: `value` undefined takes it out. */
    write(path: string, value: unknown, scope?: Scope): Promise<void>
    /** @internal The write itself, on the file (or the view's chain). */
    put(path: string, value: unknown, scope?: Scope): Promise<void>
    /** Writes of a choice under way (`set`/`unset` until they land or are
     *  refused): the test surface's `settings.writing`. */
    writing: number
    /** @internal What was pressed, by path, while its write is under way. */
    pressed: Record<string, { value: unknown }>
    /** Why the last choice could not be written (the settings file does not
     *  parse, say), until one is: said in the toolbar's field. */
    problem: string | null
    /** @internal The scope whose file the problem is in. */
    problemScope: Scope | null
    /** The settings file that does not parse made whole: its text to a
     *  `.bak` beside it, the file written afresh from the values last read
     *  (`Config.repair`), the problem gone. The `.bak`'s path, or null. */
    repair(scope?: Scope): Promise<string | null>
    /** What is wrong with the settings now, in words, if anything: a choice
     *  not written, or a settings file that does not parse. */
    trouble(): { message: string; scope: Scope } | null
    /** A word for the toolbar's field, once (a file repaired). */
    notice: string | null
    /** @internal The editor these are of (for the file open in it). */
    owner: Editor | null
    /** @internal Tell the listeners (a workspace, after it has put another
     *  editor's word on a write here). */
    notify(): void
    /** Hear every change, from the files or from here. */
    subscribe(listener: () => void): () => void
    /** The store, once the files are read. */
    config: Config<EditorSettings> | null
    /** Resolves once the files are read. */
    ready: Promise<void>
    /** The scope a choice from the chrome goes to. */
    chromeScope: Scope
    /** The schema as JSON Schema. */
    schema: typeof editorSettingsJsonSchema
    /** Whether `text` parses as the settings file `path` (YAML or JSON):
     *  the code view writes a settings file as you type only while it does. */
    parses(path: string, text: string): boolean
    /** Whether `path` is one of the settings files (the editor opens it
     *  as code with the schema's help). */
    isSettingsFile(path: string): boolean
    /** The file a scope's settings are in. */
    file(scope: Scope): string | null
    scopes(): Scope[]
}

/** The editor's settings, or null in an editor made without them. */
export function settingsOf(editor: Editor): SettingsStorage | null {
    const s = (editor.storage as unknown as Record<string, unknown>).settings as SettingsStorage | undefined
    return s && typeof s.get === 'function' ? s : null
}

/** The editor's own choices: what every setting is until a file says otherwise. */
const defaults = defaultsOf(editorSettingsJsonSchema) as EditorSettings

function getAt(value: unknown, path: string): unknown {
    let at: unknown = value
    for (const key of path.split('.')) {
        if (typeof at !== 'object' || at === null) return undefined
        at = (at as Record<string, unknown>)[key]
    }
    return at
}

export const Settings = Extension.create<SettingsOptions, SettingsStorage>({
    name: 'settings',

    addOptions() {
        return { fs: undefined, user: undefined, device: undefined, instance: undefined, root: undefined, format: undefined, chromeScope: 'device' }
    },

    addStorage() {
        // (Tiptap copies what is returned here: the methods reach the
        // store through `this`, the copy, never through a closure.)
        const listeners = new Set<() => void>()
        const storage: SettingsStorage = {
            config: null,
            ready: Promise.resolve(),
            chromeScope: 'device',
            schema: editorSettingsJsonSchema,
            hostDefaults: {},
            pressed: {},
            writing: 0,
            problem: null,
            problemScope: null,
            notice: null,
            owner: null,
            get(path) {
                // A choice being written: what was pressed, at once.
                if (path in this.pressed) return this.pressed[path].value as never
                // The reader's choice, else the host's default, else the schema's.
                if (path in this.hostDefaults) {
                    const chosen = this.config?.chosen(path)
                    return (chosen !== undefined ? chosen : this.hostDefaults[path]) as never
                }
                return (this.config ? this.config.get(path) : getAt(defaults, path)) as never
            },
            setHostDefault(path, value) {
                this.hostDefaults[path] = value
            },
            hostNotes: {},
            setHostNote(path, note) {
                if (note === null) delete this.hostNotes[path]
                else this.hostNotes[path] = note
            },
            chosen(path) {
                if (path in this.pressed) return this.pressed[path].value as never
                return this.config?.chosen(path) as never
            },
            chosenIn(path) {
                const config = this.config
                return config ? config.scopes().filter((scope) => getAt(config.at(scope), path) !== undefined) : []
            },
            set(path, value, scope) {
                return this.write(path, value, scope)
            },
            unset(path, scope) {
                return this.write(path, undefined, scope)
            },
            async write(path, value, scope) {
                // Optimistic: what was pressed is the setting at once (the
                // dot, its menu and the Commands read it), while the write
                // follows. A second press before the first lands is read as
                // the first's result, so it flips the right way; the last
                // press is what stays. A write that fails puts the setting
                // back and says why (`problem`).
                const press = { value }
                this.writing++
                if (value !== undefined) {
                    this.pressed[path] = press
                    // Told a moment later, not inside `set`: a caller setting
                    // two choices in a row (the comments panel's layout and
                    // anchoring) would otherwise hear the first before making
                    // the second, and read its own choice back as it was.
                    queueMicrotask(() => this.notify())
                }
                try {
                    // A settings file being typed in may not parse for a
                    // moment (a key written as you type before its `:`): a
                    // choice made then waits for it to parse again, a few
                    // times over a few seconds, before it is refused.
                    for (let tries = 0; ; tries++) {
                        try {
                            await this.put(path, value, scope)
                            break
                        } catch (error) {
                            const persistence = this.owner ? persistenceOf(this.owner) : undefined
                            // Only while it is being typed in (a key written as
                            // you type before its `:`): a file left broken
                            // refuses the choice at once, and says why.
                            const typing = !!persistence?.codeView && !!persistence.options.filepath && this.isSettingsFile(persistence.options.filepath) && Date.now() - (persistence.codeEditedAt ?? 0) < 3000
                            const unparsed = /Document with errors|would not read back|does not parse/.test(error instanceof Error ? error.message : String(error))
                            if (!typing || !unparsed || tries >= 10 || this.pressed[path] !== press) throw error
                            await new Promise((resolve) => setTimeout(resolve, 700))
                        }
                    }
                    if (this.problem) this.problem = null
                } catch (error) {
                    console.warn('[Settings] Not saved:', error)
                    // A file that does not parse (broken by hand, saved so):
                    // said as that, with the same repair the settings mode
                    // and the palette offer, not the YAML library's
                    // "Document with errors cannot be stringified".
                    const wantedScope = scope ?? this.chromeScope
                    const unread = this.config?.problems().find((p) => p.message.includes('could not be read') && p.scope === (this.config?.scopes().includes(wantedScope) ? wantedScope : 'global'))
                    this.problem = unread
                        ? `Settings not saved: ${this.config?.file(unread.scope) ?? 'the settings file'} does not parse (${brokenLine(unread.message).replace(/^.*? could not be read: /, '')}); Repair it with the palette's "Repair the settings file"`
                        : `Settings not saved: ${error instanceof Error ? error.message.replace(/^\[config\] /, '') : String(error)}`
                    const wanted = scope ?? this.chromeScope
                    this.problemScope = this.config?.scopes().includes(wanted) ? wanted : 'global'
                } finally {
                    this.writing--
                    if (this.pressed[path] === press) delete this.pressed[path]
                    this.notify()
                }
            },
            trouble() {
                if (this.problem) return { message: this.problem, scope: this.problemScope ?? this.chromeScope }
                const unread = this.config?.problems().find((p) => p.message.includes('could not be read'))
                if (!unread) return null
                // Said at once, on every save of the file (⌘S and as you
                // type): a file saved broken is never shown as "Saved".
                // Its first line: the YAML library's message carries an
                // excerpt of the file under it, which read as noise in the
                // save dot's title and the field's status.
                return { message: `Settings file not read: ${brokenLine(unread.message)}`, scope: unread.scope }
            },
            async repair(scope) {
                if (!this.config) await this.ready
                const config = this.config
                if (!config) return null
                const which = scope ?? this.trouble()?.scope ?? this.chromeScope
                const persistence = this.owner ? persistenceOf(this.owner) : undefined
                const file = config.file(which)
                const open = !!(persistence?.codeView && file && persistence.options.filepath && normalizePath(persistence.options.filepath) === normalizePath(file))
                let bak: string | null = null
                const task = async () => {
                    bak = await config.repair(which)
                }
                // The text being edited is what is repaired: saved first,
                // so the repair's rewrite is taken into a view with no
                // edits of its own (taken in under them, the broken lines
                // the person typed would stay in the view, and its next
                // save would break the file again).
                if (open && persistence!.codeDirty) await persistence!.save()
                if (open) await persistence!.writeCodeFile(task)
                else await task()
                if (bak) {
                    this.problem = null
                    this.problemScope = null
                    this.notice = `Repaired ${file}: what did not parse was taken out; the file as it was is in ${bak}`
                }
                this.notify()
                return bak
            },
            async put(path: string, value: unknown, scope?: Scope) {
                if (!this.config) await this.ready
                const config = this.config
                if (!config) return
                const wanted = scope ?? this.chromeScope
                const to = config.scopes().includes(wanted) ? wanted : 'global'
                // The scope's file open as code in this editor: written on the
                // view's own chain (after its writes under way, none during),
                // from the file as it is then (read again), and taken into the
                // view under any edits not yet saved.
                const persistence = this.owner ? persistenceOf(this.owner) : undefined
                const file = config.file(to)
                const open = !!(persistence?.codeView && file && persistence.options.filepath && normalizePath(persistence.options.filepath) === normalizePath(file))
                if (!open) return config.set(path, value, to)
                // With edits not yet saved whose text does not parse (a key
                // half typed, `s` before its `:`), the choice waits (the
                // write's retries, while the person types) and is refused
                // after, saying why: laid in under the half-typed line, it
                // once stood beside it and the view's next save wrote both
                // (the stray `s`, m5 chrome-2). Text that parses takes it
                // under its edits, which stay unsaved (below).
                const view = persistence!.codeView
                if (view && persistence!.codeDirty && !this.parses(file!, view.state.doc.toString())) {
                    throw new Error(`[config] Not written: ${file} as edited does not parse (finish the line, or save it and repair it)`)
                }
                await persistence!.writeCodeFile(async () => {
                    await config.reload()
                    // The view as it would be with the choice taken in under
                    // the unsaved lines, checked before anything is written:
                    // lines that already hold the choice's group (`typography:`
                    // typed, not saved) once got a second such block laid
                    // beside them, and the view's next save wrote a file that
                    // does not parse (the critic, m5). Refused then, as text
                    // half typed is; nothing written.
                    if (persistence!.codeDirty) {
                        const next = config.textFor(to, path, value)
                        const merged = next === null ? null : persistence!.codeMerged(next)
                        if (merged !== null && !this.parses(file!, merged)) {
                            throw new Error(`[config] Not written: ${file} as edited would not read back with ${path} set beside its unsaved lines (it would not parse; save the file first)`)
                        }
                    }
                    await config.set(path, value, to)
                })
            },
            subscribe(listener) {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
            parses(path, text) {
                if (/\.json$/i.test(path)) {
                    try {
                        JSON.parse(text || '{}')
                        return true
                    } catch {
                        return false
                    }
                }
                return parseDocument(text).errors.length === 0
            },
            isSettingsFile(path) {
                const root = this.config?.root ?? '.settings'
                const clean = path.replace(/^\/+/, '')
                return clean === root || clean.startsWith(`${root}/`)
            },
            file(scope) {
                return this.config?.file(scope) ?? null
            },
            scopes() {
                return this.config?.scopes() ?? ['global']
            },
            notify() {
                for (const l of listeners) l()
            },
        }
        return storage
    },

    onBeforeCreate() {
        const storage = this.storage
        const options = this.options
        storage.chromeScope = options.chromeScope ?? 'device'
        storage.owner = this.editor
        // The `Comments` group only while the comments work is on, `Link
        // previews` only when the host fetches them.
        const hasPreviews = this.editor.extensionManager.extensions.some((e) => e.name === 'linkPreviews')
        const hasLive = this.editor.extensionManager.extensions.some((e) => e.name === 'liveSession')
        storage.schema = schemaWithout([
            ...(commentsEnabled() ? [] : ['comments']),
            ...(hasPreviews ? [] : ['linkPreviews']),
            ...(hasLive ? [] : ['live']),
            ...(options.browserStorage ? [] : ['storage']),
        ])
        const fs = options.fs ?? (persistenceOf(this.editor)?.options.fs as ConfigFiles | undefined)
        const notify = () => (storage as SettingsStorage & { notify(): void }).notify()
        storage.ready = (async () => {
            const files: ConfigFiles = fs ?? localFiles()
            const config = await Config.open<EditorSettings>({
                fs: files,
                schema: storage.schema,
                user: options.user ?? ((this.editor.storage as Record<string, any>).comments?.author?.() as string | null | undefined) ?? undefined,
                device: options.device === false ? undefined : options.device ?? deviceId(),
                instance: options.instance,
                root: options.root,
                format: options.format,
                // Nothing of the editor's writes into a vault it was not given.
                writeSchema: !!fs,
            })
            if (this.editor.isDestroyed) {
                config.close()
                return
            }
            storage.config = config
            config.subscribe(notify)
            notify()
        })().catch((error) => {
            console.warn('[Settings] The settings could not be read', error)
        })
    },

    onCreate() {
        // The note's face and measure: the tokens set on the editor's root
        // when a choice differs from the editor's own.
        const storage = this.storage
        const editor = this.editor
        const apply = () => {
            if (editor.isDestroyed) return
            const root = (editor.view.dom.closest('.ezco-mde') as HTMLElement | null) ?? editor.view.dom
            const font = storage.get('editor.font')
            root.style.setProperty('--ezco-mde-font', font || '')
            const measure = storage.get('editor.measure')
            root.style.setProperty('--ezco-mde-measure', measure === 38 ? '' : `calc(var(--ezco-mde-text-base) * ${measure})`)
        }
        apply()
        storage.subscribe(apply)
    },

    onDestroy() {
        this.storage.config?.close()
        this.storage.config = null
    },
})

// ── The toolbar's settings mode ─────────────────────────────────────────

import type { SettingsEntry } from '@joinezco/codeblock'
import { humanize } from '@joinezco/config'

const SCOPE_LABELS: Record<Scope, string> = { global: 'everywhere', device: 'this device', instance: 'this editor' }

/** The scope entry's key, and the file's. */
export const SCOPE_KEY = '$scope'
export const FILE_KEY = '$file'
/** The repair entry's key (a settings file that does not parse). */
export const REPAIR_KEY = '$repair'

/** A settings file's parse error in one line: its path and what the
 *  parser said, without the snippet YAML's message carries under it. */
export function brokenLine(message: string): string {
    return (message.split('\n')[0] ?? message).replace(/:\s*$/, '')
}

/** Whether `q` finds the row that does `verb` to the settings file, as the
 *  row says it or without its article. */
const says = (verb: string, q: string) => `${verb} the settings file`.includes(q) || `${verb} settings file`.includes(q)

/** The toolbar's settings entries: the scope a change goes to, every field
 *  (a switch, a choice to cycle, a value to type), and the file to open. */
export function settingsEntries(settings: SettingsStorage, scope: Scope, filter: string): SettingsEntry[] {
    const q = filter.trim().toLowerCase()
    const entries: SettingsEntry[] = []
    const scopes = settings.scopes()
    if (scopes.length > 1) entries.push({ id: `Change settings for: ${SCOPE_LABELS[scope]}`, settingKey: SCOPE_KEY, type: 'settings-cycle', icon: '\u2B6E', currentValue: scope })
    // The file second (after the scope it is the file of: the maintainer's
    // order, m5), then, when a settings file does not parse, what is wrong
    // with it and its repair: said where a person looks for their
    // settings, not only once in the field's status line.
    const file = settings.file(scope)
    if (file && (!q || says('open', q))) entries.push({ id: `Open the settings file (${file})`, settingKey: FILE_KEY, type: 'settings-action', icon: '\u2261', currentValue: file })
    const unread = settings.config?.problems().find((p) => p.message.includes('could not be read'))
    if (unread && (!q || says('repair', q))) {
        entries.push({ id: `Repair the settings file (${brokenLine(unread.message).replace(/^.*? could not be read: /, '')})`, settingKey: REPAIR_KEY, type: 'settings-action', icon: '\u26A0\uFE0E', currentValue: unread.scope })
    }
    for (const field of settings.config?.fields() ?? []) {
        // A key shows the one in effect (this browser's default where it has one).
        const value = (field.path.startsWith('keys.') ? effectiveKey(settings, field.path as KeyPath) : settings.get(field.path as SettingPath)) as unknown
        const name = [...field.group, field.label].join(' › ')
        if (q && !`${name} ${field.description ?? ''}`.toLowerCase().includes(q)) continue
        if (field.kind === 'boolean') entries.push({ id: `${name}: ${value ? 'on' : 'off'}`, settingKey: field.path, type: 'settings-toggle', icon: value ? '\u2713' : '\u2717', currentValue: String(value) })
        else if (field.kind === 'enum') entries.push({ id: `${name}: ${field.options?.find((o) => o.value === value)?.label ?? String(value)}`, settingKey: field.path, type: 'settings-cycle', icon: '\u21BB', currentValue: String(value), ...(settings.hostNotes?.[field.path] ? { detail: settings.hostNotes[field.path] } : {}) })
        else entries.push({ id: `${name}: ${value === '' ? (field.path.startsWith('keys.') ? 'none' : 'default') : String(value)}`, settingKey: field.path, type: 'settings-input', icon: field.kind === 'number' ? '#' : 'Aa', currentValue: String(value ?? '') })
    }
    return entries
}

/** A switch flipped or a choice cycled from the toolbar (the scope entry
 *  gives the next scope; a value to type is left to `confirmSettingsInput`). */
export async function applySettingsEntry(settings: SettingsStorage, scope: Scope, entry: SettingsEntry): Promise<Scope> {
    if (entry.settingKey === SCOPE_KEY) {
        const scopes = settings.scopes()
        return scopes[(scopes.indexOf(scope) + 1) % scopes.length]
    }
    const field = settings.config?.fields().find((f) => f.path === entry.settingKey)
    if (!field) return scope
    const path = field.path as SettingPath
    if (field.kind === 'boolean') await settings.set(path, !settings.get(path) as never, scope)
    else if (field.kind === 'enum' && field.options?.length) {
        const at = field.options.findIndex((o) => o.value === settings.get(path))
        await settings.set(path, field.options[(at + 1) % field.options.length].value as never, scope)
    }
    return scope
}

/** A value typed for a setting in the toolbar: a number checked against
 *  the field's bounds, text as it is; empty takes the choice away. */
export async function confirmSettingsInput(settings: SettingsStorage, scope: Scope, key: string, raw: string): Promise<boolean> {
    const field = settings.config?.fields().find((f) => f.path === key)
    if (!field) return false
    const path = field.path as SettingPath
    if (!raw.trim()) {
        // Every scope that holds a choice, as the settings page's Reset: one
        // left in another scope would still be in effect.
        const held = settings.chosenIn(path)
        for (const each of held.length ? held : [scope]) await settings.unset(path, each)
        return true
    }
    if (field.kind === 'number') {
        const n = Number(raw)
        if (!Number.isFinite(n) || (field.integer && !Number.isInteger(n))) return false
        if ((field.minimum !== undefined && n < field.minimum) || (field.maximum !== undefined && n > field.maximum)) return false
        await settings.set(path, n as never, scope)
        return true
    }
    // A key is checked by its form: a name the keymap cannot read is refused.
    if (path.startsWith('keys.') && !new RegExp(KEY_PATTERN).test(raw.trim())) return false
    await settings.set(path, raw.trim() as never, scope)
    return true
}

export { humanize }
