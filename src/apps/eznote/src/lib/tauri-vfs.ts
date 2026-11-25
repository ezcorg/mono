// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Host-filesystem adapter for `@joinezco/markdown-editor`.
 *
 * The editor (and its file-search toolbar) talk to storage through
 * `@joinezco/storage`'s `VfsInterface` — `readFile` / `writeFile` /
 * `readDir` / `stat` / … . This module implements that interface on top of
 * Tauri's `@tauri-apps/plugin-fs`, so notes live as real files on the host
 * disk under `~/Documents/eznote/`.
 *
 * Every path the editor hands over — bare note names (`Untitled-….md`),
 * `.`/empty, or a rooted path like `/` or `/attachments/a.png` — is
 * resolved *inside* the notes directory. The editor's file browser and search
 * indexer treat `/` as the root of the workspace, so a leading slash means
 * "the notes dir", never the host filesystem root (which the Tauri fs scope
 * would refuse anyway).
 */
import {
    readTextFile,
    writeTextFile,
    readFile as fsReadFile,
    writeFile as fsWriteFile,
    rename as fsRename,
    mkdir as fsMkdir,
    exists as fsExists,
    readDir as fsReadDir,
    stat as fsStat,
    lstat as fsLstat,
    remove as fsRemove,
    watch as fsWatch,
} from '@tauri-apps/plugin-fs'
import { invoke } from '@tauri-apps/api/core'
import { FileType, type VfsInterface, type WatchEvent } from '@joinezco/storage'
import { watchEventsOf } from './watch-events'


/** Create a host-filesystem VFS rooted at the absolute directory `base`. */
export function createTauriVfs(base: string): VfsInterface {
    // Everything resolves under `base`: strip any leading `/` or `./`
    // segments (the editor's VFS convention roots the workspace at `/`), and
    // `.`/empty means the dir itself. A caller that already has the absolute
    // notes-dir path is left alone.
    const resolve = (p: string): string => {
        if (p.startsWith(base)) return p
        const rel = p.replace(/^(?:\.?\/)+/, '').replace(/^\.$/, '')
        return rel ? `${base}/${rel}` : base
    }

    // ---- The editor's terminal records (`.terminal/` at the vault's
    // root: the markdown editor's terminal-history.ts). They hold whatever
    // a terminal printed, secrets included, so here they are the user's
    // alone: the folder `0700`, its files `0600` (the fs plugin would make
    // them with the umask's, readable by anyone who can reach the vault),
    // what an earlier build or a sync tool left there tightened once
    // before the first write (the `terminal` plugin's `secure`, which also
    // refuses a folder that is a link), and nothing written through a
    // link: a vault that was cloned or synced can hold
    // `.terminal/x.log -> ../plan.md`, and the write would land on the note.
    const HISTORY = '.terminal'
    const historyDir = `${base}/${HISTORY}`
    const inHistory = (resolved: string) => resolved.startsWith(`${historyDir}/`)
    const isLink = (resolved: string) => fsLstat(resolved).then((info) => info.isSymlink, () => false)
    let secured: Promise<void> | null = null
    const secure = () => (secured ??= invoke<void>('plugin:terminal|secure', { dir: historyDir }).catch((error) => {
        // Asked again at the next write: the folder may not be there yet.
        secured = null
        throw error
    }))

    return {
        async readFile(path) {
            return readTextFile(resolve(path))
        },

        async writeFile(path, data) {
            const to = resolve(path)
            if (!inHistory(to)) {
                await writeTextFile(to, data)
                return
            }
            await secure()
            if (await isLink(to)) throw new Error(`${path} is a link: a terminal record is never written through one`)
            await writeTextFile(to, data, { mode: 0o600 })
        },

        async readBytes(path) {
            return fsReadFile(resolve(path))
        },

        async writeBytes(path, data) {
            await fsWriteFile(resolve(path), data)
        },

        async rename(oldPath, newPath) {
            await fsRename(resolve(oldPath), resolve(newPath))
        },

        async mkdir(path, options) {
            const dir = resolve(path)
            await fsMkdir(dir, dir === historyDir ? { recursive: options.recursive, mode: 0o700 } : { recursive: options.recursive })
        },

        async exists(path) {
            return fsExists(resolve(path))
        },

        async unlink(path) {
            await fsRemove(resolve(path))
        },

        async readDir(path) {
            const entries = await fsReadDir(resolve(path))
            return entries.map((e): [string, FileType] => {
                const type = e.isDirectory
                    ? FileType.Directory
                    : e.isSymlink
                        ? FileType.SymbolicLink
                        : FileType.File
                return [e.name, type]
            })
        },

        async stat(path) {
            try {
                // A record, and the records' folder, are looked at as what
                // they are, a link as a link (the editor takes only a file
                // for a record, and writes under no linked folder);
                // anything else as what it points at, as ever.
                const at = resolve(path)
                const info = (at === historyDir || inHistory(at)) && (await isLink(at)) ? await fsLstat(at) : await fsStat(at)
                const type = info.isDirectory
                    ? FileType.Directory
                    : info.isSymlink
                        ? FileType.SymbolicLink
                        : FileType.File
                return {
                    name: path,
                    size: info.size,
                    mtime: info.mtime ?? null,
                    atime: info.atime ?? null,
                    ctime: info.birthtime ?? info.mtime ?? null,
                    type,
                }
            } catch {
                return null
            }
        },

        // Best-effort file watching, bridged from plugin-fs's callback API into
        // the async-generator shape the interface expects. If the platform
        // denies/disallows watching, the generator simply idles until aborted —
        // the editor's autosave doesn't depend on it, and the toolbar tolerates
        // its absence.
        async *watch(path, { signal }) {
            const queue: WatchEvent[] = []
            let wake: (() => void) | null = null
            const push = (e: WatchEvent) => {
                queue.push(e)
                wake?.()
                wake = null
            }

            let unwatch: (() => void) | undefined
            const watched = resolve(path)
            try {
                unwatch = await fsWatch(
                    watched,
                    // Every path the event names: a rename carries both sides.
                    (event: any) => {
                        for (const e of watchEventsOf(watched, event)) push(e)
                    },
                    { recursive: true },
                )
            } catch {
                // watching unavailable — fall through to the abort-only loop
            }

            const onAbort = () => wake?.()
            signal.addEventListener('abort', onAbort, { once: true })
            try {
                while (!signal.aborted) {
                    if (queue.length) {
                        yield queue.shift()!
                        continue
                    }
                    await new Promise<void>((r) => {
                        wake = r
                    })
                }
            } finally {
                signal.removeEventListener('abort', onAbort)
                unwatch?.()
            }
        },
    }
}

// The notes directory is the command line's to decide (src-tauri/src/cli.rs:
// `~/Documents/eznote` by default, made there); the page asks for it with
// the `launch` command.

/** A fresh, collision-resistant name for a new untitled scratch note. */
export function newScratchPath(): string {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    return `Untitled-${stamp}.md`
}

/** Most-recently-modified `*.md` in the notes dir, or null if there are none. */
export async function latestNotePath(fs: VfsInterface): Promise<string | null> {
    let entries: [string, FileType][]
    try {
        entries = await fs.readDir('.')
    } catch {
        return null
    }
    const md = entries.filter(
        ([name, type]) => type === FileType.File && name.toLowerCase().endsWith('.md'),
    )
    if (!md.length) return null

    let best: { name: string; mtime: number } | null = null
    for (const [name] of md) {
        const info = await fs.stat(name)
        const mtime = info?.mtime ? new Date(info.mtime).getTime() : 0
        if (!best || mtime > best.mtime) best = { name, mtime }
    }
    return best?.name ?? null
}
