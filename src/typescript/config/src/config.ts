// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Settings as files in a folder of any filesystem, read live.
 *
 * A schema (`schema.ts`) says what the settings are and what they are by
 * default. What a person chooses goes in files under a known folder
 * (`.settings` by default), one file per scope, YAML by default (or JSON):
 *
 *     .settings/schema.json                  what the files may say
 *     .settings/<user>/global.yaml           everywhere this user opens the vault
 *     .settings/<user>/devices/<device>.yaml on this device
 *     .settings/<user>/instances/<id>.yaml   in this editor instance (a host's name for it)
 *
 * (Without a user: the same, right under the folder.) A value in a more
 * specific scope wins over a less specific one, and any over the default.
 * The files are watched, so an edit made in any editor, or by a sync of
 * the folder from another device, reaches every reader; a value a file
 * gets wrong is left out, and reported, rather than read.
 *
 * Whose settings these are is the `user` who opens them. Another's
 * (`of`) can be read, and written only where that user's own global
 * file says so (`access: { editors: [name, …] }`, or `'*'`).
 */
import { Document, isMap, parseDocument, parse as parseYaml } from 'yaml'
import { check, defaultsOf, fieldsOf, getAt, isObject, merge, setAt, type Field, type Problem, type Schema } from './schema.js'

export type Scope = 'global' | 'device' | 'instance'
/** The scopes, least specific first. */
export const SCOPES: readonly Scope[] = ['global', 'device', 'instance']
export type Format = 'yaml' | 'json'

/** What the files are kept in: the part of `@joinezco/storage`'s
 *  `VfsInterface` settings need (any of its filesystems will do). */
export interface ConfigFiles {
    readFile(path: string): Promise<string>
    writeFile(path: string, data: string): Promise<void>
    exists(path: string): Promise<boolean>
    mkdir(path: string, options: { recursive: boolean }): Promise<void>
    watch?(path: string, options: { signal: AbortSignal }): AsyncIterable<{ filename: string }>
}

export interface ConfigOptions {
    fs: ConfigFiles
    schema: Schema
    /** Who is reading and writing (an identity). Without one the settings
     *  are the vault's own, under the folder itself. */
    user?: string
    /** Whose settings to open, when not one's own. */
    of?: string
    /** This device's name or id (`deviceId()`); without it there is no
     *  device scope. */
    device?: string
    /** The host's name for this editor instance; without it there is no
     *  instance scope. */
    instance?: string
    /** The folder, vault-relative (`.settings`). */
    root?: string
    /** What a new file is written as (`yaml`); an existing file keeps its kind. */
    format?: Format
    /** Keep `schema.json` in the folder, for other editors to validate the
     *  files against (on by default; written with the first file). */
    writeSchema?: boolean
}

export interface ScopeProblem extends Problem {
    scope: Scope
}

export class NotPermitted extends Error {
    constructor(user: string | undefined, of: string) {
        super(`${user ?? 'This vault'} may not change ${of}'s settings: ${of}'s global settings would have to say \`access: { editors: [${JSON.stringify(user ?? '*')}] }\``)
        this.name = 'NotPermitted'
    }
}

/** The reserved top-level setting: who else may edit these. */
const ACCESS: Schema = {
    type: 'object',
    title: 'Access',
    description: 'Who else may change these settings: names, or "*" for anyone.',
    properties: { editors: { type: 'array', items: { type: 'string' } } },
}

const EXTENSIONS: Record<Format, string> = { yaml: 'yaml', json: 'json' }
/** The file kinds read, in the order tried for a scope. */
const READ_EXTENSIONS = ['yaml', 'yml', 'json']

type Values = Record<string, unknown>

export class Config<T extends Values = Values> {
    /** The schema, with `access` among its properties. */
    readonly schema: Schema
    readonly defaults: T
    readonly root: string
    readonly user: string | undefined
    /** Whose settings these are. */
    readonly of: string | undefined
    readonly device: string | undefined
    readonly instance: string | undefined
    readonly format: Format
    private readonly fs: ConfigFiles
    private readonly files = new Map<Scope, { path: string; values: Values; text: string }>()
    private merged: T
    private problemList: ScopeProblem[] = []
    private readonly listeners = new Set<(config: Config<T>) => void>()
    private readonly stop = new AbortController()
    private reading: Promise<void> | null = null
    /** The last values kept beside each file (`keepGood`), as written. */
    private goodKept = new Map<string, string>()
    private writeSchema = true
    /** Writes, one after another: two sets of one file each see the other's. */
    private writing: Promise<unknown> = Promise.resolve()
    private again = false
    private timer: ReturnType<typeof setTimeout> | null = null

    private constructor(options: ConfigOptions) {
        this.fs = options.fs
        this.schema = withAccess(options.schema)
        this.defaults = defaultsOf(this.schema) as T
        this.root = folder(options.root ?? '.settings')
        this.user = segment('user', options.user)
        this.of = segment('of', options.of) ?? this.user
        this.device = segment('device', options.device)
        this.instance = segment('instance', options.instance)
        this.format = options.format ?? 'yaml'
        this.merged = this.defaults
    }

    /** The settings read, and watched from here on. (Nothing is written
     *  by opening them: `schema.json` goes beside the files with the first
     *  file written.) */
    static async open<T extends Values = Values>(options: ConfigOptions): Promise<Config<T>> {
        const config = new Config<T>(options)
        config.writeSchema = options.writeSchema !== false
        await config.reload()
        config.watch()
        return config
    }

    /** The scopes there are: `global`, and `device` and `instance` when named. */
    scopes(): Scope[] {
        return SCOPES.filter((scope) => scope === 'global' || (scope === 'device' ? !!this.device : !!this.instance))
    }

    /** The folder a user's files are in. */
    private folder(): string {
        return this.of ? `${this.root}/${this.of}` : this.root
    }

    /** Where a scope's file goes when it is made. */
    private fileFor(scope: Scope, format = this.format): string | null {
        const ext = EXTENSIONS[format]
        if (scope === 'global') return `${this.folder()}/global.${ext}`
        if (scope === 'device') return this.device ? `${this.folder()}/devices/${this.device}.${ext}` : null
        return this.instance ? `${this.folder()}/instances/${this.instance}.${ext}` : null
    }

    /** The file a scope's values are in: the one there is, else the one a
     *  write would make. */
    file(scope: Scope): string | null {
        return this.files.get(scope)?.path ?? this.fileFor(scope)
    }

    /** Where the schema is kept beside the files. */
    get schemaFile(): string {
        return `${this.root}/schema.json`
    }

    /** Every value, the scopes laid over the defaults. */
    get(): T
    /** The value at a dotted `path` (`comments.openOnClick`). */
    get<V = unknown>(path: string): V
    get(path?: string): unknown {
        return path ? getAt(this.merged, path) : this.merged
    }

    /** What a scope's own file says (nothing from below it). */
    at(scope: Scope): Values {
        return this.files.get(scope)?.values ?? {}
    }

    /** What the files got wrong, if anything. */
    problems(): ScopeProblem[] {
        return this.problemList
    }

    /** The fields a generated UI shows (`access` is the file's alone). */
    fields(): Field[] {
        return fieldsOf(this.schema).filter((f) => f.path !== 'access' && !f.path.startsWith('access.'))
    }

    /** Whether `user` may write these settings. */
    async permitted(): Promise<boolean> {
        if (!this.of || this.of === this.user) return true
        const editors = getAt(this.at('global'), 'access.editors')
        return Array.isArray(editors) && editors.some((e) => e === '*' || e === this.user)
    }

    /** Set the value at `path` in `scope`'s file (`undefined` takes it out);
     *  the value is there to read at once, and in the file soon after. */
    set(path: string, value: unknown, scope: Scope = 'global'): Promise<void> {
        const next = this.writing.then(() => this.put(path, value, scope))
        this.writing = next.catch(() => undefined)
        return next
    }

    private async put(path: string, value: unknown, scope: Scope): Promise<void> {
        if (!(await this.permitted())) throw new NotPermitted(this.user, this.of!)
        const current = this.files.get(scope)
        const target = current?.path ?? this.fileFor(scope)
        if (!target) throw new Error(`There is no ${scope} scope here: no ${scope} was named`)
        const values = setAt(current?.values ?? {}, path, value)
        const text = this.serialize(target, current?.text, path, value)
        // Never a file the parser cannot read back (the file kept as it
        // was): a settings file that does not parse takes no more choices.
        if (!this.readsBack(target, text, path, value)) throw new Error(`[config] Not written: ${target} would not read back with ${path} set`)
        this.files.set(scope, { path: target, values, text })
        this.recompute()
        this.notify()
        await this.write(target, text)
    }

    /** What `set(path, value, scope)` would write to the scope's file now,
     *  without writing it (null where there is no such scope): for a caller
     *  that must know the result first (the editor's open settings file,
     *  checking the text its view would show). */
    textFor(scope: Scope, path: string, value: unknown): string | null {
        const current = this.files.get(scope)
        const target = current?.path ?? this.fileFor(scope)
        if (!target) return null
        return this.serialize(target, current?.text, path, value)
    }

    /** `text` to `path`, its folder made, the schema beside the files. */
    private async write(path: string, text: string) {
        const dir = path.slice(0, path.lastIndexOf('/'))
        if (dir) await this.fs.mkdir(dir, { recursive: true })
        await this.fs.writeFile(path, text)
        // The schema beside the files is for other editors: a write of the
        // settings is done once the settings file is (an editor showing that
        // file takes it in then; on a slow filesystem, OPFS in Firefox, the
        // schema's write took seconds more).
        if (this.writeSchema) void this.keepSchema().catch((error) => console.warn('[config] The schema could not be written beside the settings', error))
    }

    /**
     * A settings file that no longer parses, made whole again: its text kept
     * beside it as `<file>.bak`, the file written afresh (block style, the
     * schema's line) from the values last read from it. Nothing when it
     * parses. The `.bak`'s path, or null.
     */
    repair(scope: Scope = 'global'): Promise<string | null> {
        const next = this.writing.then(async () => {
            const current = this.files.get(scope)
            const target = current?.path ?? this.fileFor(scope)
            if (!target || !(await this.fs.exists(target))) return null
            const text = await this.fs.readFile(target)
            if (target.endsWith('.json')) {
                try {
                    JSON.parse(text)
                    return null
                } catch {
                    // Repaired below, from the values last read.
                }
            } else if (!parseDocument(text).errors.length) return null
            const bak = `${target}.bak`
            await this.fs.writeFile(bak, text)
            const good = current?.values && Object.keys(current.values).length ? current.values : ((await this.lastGood(target)) ?? current?.values ?? {})
            const fresh = target.endsWith('.json') ? JSON.stringify(good, null, 2) + '\n' : this.mend(target, text, good)
            await this.write(target, fresh)
            const read = target.endsWith('.json') ? good : (parseYaml(fresh) as Values | null) ?? {}
            const checked = check(this.schema, read, '')
            const values = (isObject(checked.value) ? checked.value : {}) as Values
            this.files.set(scope, { path: target, values, text: fresh })
            this.problemList = this.problemList.filter((problem) => problem.scope !== scope)
            this.recompute()
            this.notify()
            void this.keepGood(target, values)
            return bak
        })
        this.writing = next.catch(() => undefined)
        return next
    }

    /**
     * A YAML file that does not parse, mended: the lines the parser stops at
     * taken out one by one (a few at most), so the comments and every key
     * that parses stay; then any value last read that is no longer there
     * put back, so no choice falls to its default. Block style.
     */
    private mend(target: string, text: string, good: Values): string {
        const lines = text.split('\n')
        let doc = parseDocument(text)
        for (let dropped = 0; doc.errors.length && dropped < 8 && lines.length; dropped++) {
            const at = doc.errors[0].linePos?.[0]?.line
            const index = at !== undefined ? Math.min(Math.max(at - 1, 0), lines.length - 1) : lines.length - 1
            lines.splice(index, 1)
            doc = parseDocument(lines.join('\n'))
        }
        if (doc.errors.length) doc = parseDocument(this.serialize(target, undefined, '', undefined))
        if (doc.contents == null) doc.contents = doc.createNode({}) as never
        if (isMap(doc.contents) && doc.contents.flow) doc.contents.flow = false
        const leaves = (value: unknown, path: string[]): [string[], unknown][] =>
            isObject(value) && !Array.isArray(value) ? Object.entries(value as Values).flatMap(([key, inner]) => leaves(inner, [...path, key])) : [[path, value]]
        for (const [keys, value] of leaves(good, [])) {
            if (!keys.length || doc.hasIn(keys)) continue
            try {
                // A parent left empty (`comments:` after its broken line
                // went) becomes a map again; one holding something else is
                // left as the person wrote it.
                let blocked = false
                for (let i = 1; i < keys.length && !blocked; i++) {
                    const node = doc.getIn(keys.slice(0, i), true) as { value?: unknown } | undefined
                    if (node === undefined || isMap(node)) continue
                    if (node === null || node.value === null || node.value === undefined) doc.setIn(keys.slice(0, i), doc.createNode({}))
                    else blocked = true
                }
                if (blocked) continue
                doc.setIn(keys, value)
            } catch {
                // A path through something that is not a map now: left.
            }
        }
        return doc.toString()
    }

    /** Where a file's last values that read well are kept, beside it. */
    private goodPath(target: string): string {
        const slash = target.lastIndexOf('/')
        return `${target.slice(0, slash + 1)}.${target.slice(slash + 1)}.good.json`
    }

    /** The values last read well from `target`, kept beside it, if any. */
    private async lastGood(target: string): Promise<Values | null> {
        try {
            const kept = JSON.parse(await this.fs.readFile(this.goodPath(target)))
            return isObject(kept) ? (kept as Values) : null
        } catch {
            return null
        }
    }

    /** Keep `values` as the last read well from `target` (when they changed). */
    private async keepGood(target: string, values: Values): Promise<void> {
        const text = JSON.stringify(values)
        if (this.goodKept.get(target) === text) return
        this.goodKept.set(target, text)
        await this.fs.writeFile(this.goodPath(target), text + '\n').catch(() => undefined)
    }

    async unset(path: string, scope: Scope = 'global'): Promise<void> {
        return this.set(path, undefined, scope)
    }

    /** The scope's file, made (empty but for the schema's name) when there
     *  is none yet: for opening it to edit. Its path. */
    ensure(scope: Scope): Promise<string> {
        const next = this.writing.then(() => this.make(scope))
        this.writing = next.catch(() => undefined)
        return next
    }

    private async make(scope: Scope): Promise<string> {
        const have = this.files.get(scope)
        if (have) return have.path
        const target = this.fileFor(scope)
        if (!target) throw new Error(`There is no ${scope} scope here: no ${scope} was named`)
        if (!(await this.permitted())) throw new NotPermitted(this.user, this.of!)
        const text = this.serialize(target, undefined, '', undefined)
        this.files.set(scope, { path: target, values: {}, text })
        await this.write(target, text)
        return target
    }

    /** What the files say, laid over one another, without the defaults:
     *  the value at `path` someone chose, or undefined. */
    chosen(path: string): unknown {
        let merged: Values = {}
        for (const scope of SCOPES) {
            const file = this.files.get(scope)
            if (file) merged = merge(merged, file.values)
        }
        return getAt(merged, path)
    }

    /** Hear every change: a `set` here (at once), or the files (as read). */
    subscribe(listener: (config: Config<T>) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    /** Read the files again (they are watched; this is for when they cannot be). */
    reload(): Promise<void> {
        if (this.reading) {
            this.again = true
            return this.reading
        }
        // On the writes' chain: after the writes under way, before any made
        // after it. A read that started before a write landed and finished
        // after it put the file's old values back over the ones just set.
        const read = this.writing.then(async () => {
            do {
                this.again = false
                await this.read()
            } while (this.again)
        })
        this.writing = read.catch(() => undefined)
        this.reading = read.finally(() => (this.reading = null))
        return this.reading
    }

    close() {
        this.stop.abort()
        if (this.timer) clearTimeout(this.timer)
        this.listeners.clear()
    }

    // ── Files ──────────────────────────────────────────────────────────

    private async read() {
        const was = JSON.stringify([...this.files.values()].map((f) => [f.path, f.values]))
        const files = new Map<Scope, { path: string; values: Values; text: string }>()
        const problems: ScopeProblem[] = []
        for (const scope of this.scopes()) {
            const found = await this.find(scope)
            if (!found) continue
            const { path, text } = found
            let raw: unknown
            try {
                raw = path.endsWith('.json') ? JSON.parse(text) : parseYaml(text)
            } catch (error) {
                problems.push({ scope, path: '', message: `${path} could not be read: ${(error as Error).message}` })
                // The values last read from it stand meanwhile (a file broken
                // by a slip of the keys does not turn every choice in it back
                // to its default), and `repair` writes them afresh.
                files.set(scope, { path, values: this.files.get(scope)?.values ?? (await this.lastGood(path)) ?? {}, text })
                continue
            }
            const checked = check(this.schema, raw ?? {}, '')
            problems.push(...checked.problems.map((p) => ({ scope, ...p })))
            const values = (isObject(checked.value) ? checked.value : {}) as Values
            files.set(scope, { path, values, text })
            void this.keepGood(path, values)
        }
        this.files.clear()
        for (const [scope, file] of files) this.files.set(scope, file)
        const problemsWere = JSON.stringify(this.problemList)
        this.problemList = problems
        this.recompute()
        // Told when the values change, and when the problems do: a file
        // saved broken keeps its values (the last read well) but must say
        // so at once.
        if (JSON.stringify([...this.files.values()].map((f) => [f.path, f.values])) !== was || JSON.stringify(problems) !== problemsWere) this.notify()
    }

    /** The file a scope has, of any kind. */
    private async find(scope: Scope): Promise<{ path: string; text: string } | null> {
        const base = this.fileFor(scope, 'yaml')?.replace(/\.yaml$/, '')
        if (!base) return null
        for (const ext of READ_EXTENSIONS) {
            const path = `${base}.${ext}`
            if (!(await this.fs.exists(path).catch(() => false))) continue
            try {
                return { path, text: await this.fs.readFile(path) }
            } catch {
                return null
            }
        }
        return null
    }

    private recompute() {
        let merged: Values = this.defaults
        for (const scope of SCOPES) {
            const file = this.files.get(scope)
            if (file) merged = merge(merged, file.values)
        }
        this.merged = merged as T
    }

    /** Every listener told; one that throws is reported, and the rest
     *  (and the write under way) go on. */
    private notify() {
        for (const listener of this.listeners) {
            try {
                listener(this)
            } catch (error) {
                console.error('[config] A settings listener failed', error)
            }
        }
    }

    /** The file's text with `value` at `path`: a YAML document keeps its
     *  comments and order; JSON is written afresh. A new YAML file names
     *  the schema for other editors. */
    private serialize(path: string, text: string | undefined, dotted: string, value: unknown): string {
        const keys = dotted ? dotted.split('.') : []
        if (path.endsWith('.json')) {
            let values: Values = {}
            try {
                const parsed = text ? JSON.parse(text) : {}
                if (isObject(parsed)) values = parsed
            } catch {
                // Written afresh.
            }
            return JSON.stringify(dotted ? setAt(values, dotted, value) : values, null, 2) + '\n'
        }
        const parsed = text ? parseDocument(text) : null
        const up = path.slice(this.root.length + 1).split('/').length - 1
        const schemaLine = ` yaml-language-server: $schema=${'../'.repeat(up)}schema.json`
        let doc: Document
        if (parsed && isMap(parsed.contents)) doc = parsed
        else if (parsed && parsed.contents == null && !parsed.errors.length) {
            // A file of comments alone (`# just a note to myself`): its
            // comments kept, a map put under them.
            doc = parsed
            doc.contents = doc.createNode({}) as never
            if (!/yaml-language-server/.test(doc.commentBefore ?? '')) doc.commentBefore = doc.commentBefore ? `${schemaLine}\n${doc.commentBefore}` : schemaLine
        } else {
            doc = new Document({})
            doc.commentBefore = schemaLine
        }
        // Block style, never `{ files: { autosave: false } }`: an emptied
        // file reads `{}`, a flow map, and what was set into it stayed flow.
        const block = (node: unknown) => {
            if (isMap(node) && node.flow) node.flow = false
        }
        block(doc.contents)
        if (!keys.length) return doc.toString()
        if (value === undefined) {
            // Nothing to take out where the path's parents are not there (or
            // not maps): `deleteIn` throws on those.
            try {
                if (doc.hasIn(keys)) doc.deleteIn(keys)
            } catch {
                return doc.toString()
            }
        } else doc.setIn(keys, value)
        // The maps along the path, block style too.
        for (let i = 1; i < keys.length; i++) block(doc.getIn(keys.slice(0, i), true))
        return doc.toString()
    }

    /** Whether `text`, as `path`'s format, reads back with `value` at
     *  `dotted`: what is written must be what the next read finds. */
    private readsBack(path: string, text: string, dotted: string, value: unknown): boolean {
        let read: unknown
        if (path.endsWith('.json')) {
            try {
                read = JSON.parse(text)
            } catch {
                return false
            }
        } else {
            const doc = parseDocument(text)
            if (doc.errors.length) return false
            read = doc.toJS()
        }
        if (!dotted) return true
        return JSON.stringify(getAt(isObject(read) ? read : {}, dotted)) === JSON.stringify(value)
    }

    private async keepSchema() {
        const text = JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#', ...this.schema }, null, 2) + '\n'
        const have = (await this.fs.exists(this.schemaFile)) ? await this.fs.readFile(this.schemaFile) : null
        if (have === text) return
        await this.fs.mkdir(this.root, { recursive: true })
        await this.fs.writeFile(this.schemaFile, text)
    }

    private watch() {
        if (!this.fs.watch) return
        const folder = this.folder()
        void (async () => {
            try {
                for await (const event of this.fs.watch!(this.root, { signal: this.stop.signal })) {
                    const name = event.filename.replace(/^\/+/, '')
                    // Our folder's files (the watched path may be reported
                    // from the root or from the folder itself).
                    if (name.startsWith(folder) || name.startsWith(folder.slice(this.root.length + 1)) || name === this.schemaFile) this.later()
                }
            } catch {
                // Not watched (the folder is not there yet, or the
                // filesystem cannot): `reload` is the way.
            }
        })()
    }

    private later() {
        if (this.timer) clearTimeout(this.timer)
        this.timer = setTimeout(() => {
            this.timer = null
            void this.reload()
        }, 30)
    }
}

/** A name that is one path segment and nothing more: a host may take a
 *  user, a device or an instance name from somewhere it does not control
 *  (a URL, say), and `..` or a `/` in one would reach past the folder. */
function segment(what: string, name: string | undefined): string | undefined {
    if (name === undefined) return undefined
    if (!name || name === '.' || name === '..' || /[/\\\u0000-\u001f]/.test(name)) throw new Error(`Not a name for ${what}: ${JSON.stringify(name)}`)
    return name
}

/** The folder, vault-relative, without a trailing slash or a `..` in it. */
function folder(root: string): string {
    const clean = root.replace(/^\/+|\/+$/g, '')
    if (!clean || clean.split('/').some((part) => !part || part === '.' || part === '..') || /[\\\u0000-\u001f]/.test(clean)) throw new Error(`Not a folder for settings: ${JSON.stringify(root)}`)
    return clean
}

/** `schema` with the reserved `access` setting among its properties. */
function withAccess(schema: Schema): Schema {
    if (schema.properties?.access) return schema
    return { ...schema, type: 'object', properties: { ...schema.properties, access: ACCESS } }
}
