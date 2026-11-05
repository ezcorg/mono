// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Export vault, Import vault, Clear vault: the toolbar's commands on the
 * whole vault (the editor's filesystem), offered in the Commands mode
 * beside Import file(s) and Import folder when the host asks for them
 * (`toolbar.vault`). They are what moves a vault from one browser store to
 * the other (storage's README, "Switching stores": export, clear, switch
 * `storage.backend`, reload, import), and a backup a person can open.
 *
 * The archive is storage's (`exportVault`, a zip of every file and folder,
 * the version log, comments and settings included). The editor only asks,
 * hands the bytes over (a download unless the host saves them itself) and
 * says what happened in the field's status line.
 */
import type { Editor } from '@tiptap/core'
import type { VaultCommand } from '@joinezco/codeblock'
import { NOT_EMPTY, clearVault, exportVault, importBlockers, importVault, vaultContents, type VfsInterface } from '@joinezco/storage'
import { persistenceOf } from './extensions/filesystem'
import { liveOf } from './live/live'
import { shareOf } from './live/share'
import { leaveShare } from './live/leave'

export interface VaultArchiveOptions {
    /** The archive's file name before its date and `.zip` (`vault`). */
    name?: string
    /** Hand the archive to the person; by default the browser downloads it. */
    save?: (archive: Uint8Array, filename: string) => Promise<void> | void
    /** Ask the person for an archive; by default a file picker. Null: none
     *  chosen. */
    pick?: () => Promise<{ bytes: Uint8Array; name: string } | null>
    /** After Clear vault emptied the vault (a host that seeds a vault as it
     *  opens should stop, or an import there would find it not empty). */
    cleared?: () => void
    /** Before Import vault writes anything (the archive chosen): a host
     *  that follows the vault's files (its settings) holds still until
     *  `imported`, since an import lands file by file on a store without
     *  transactions. */
    importing?: () => void | Promise<void>
    /** After Import vault ended: `ok` when the archive was written. Called
     *  whenever `importing` was. */
    imported?: (ok: boolean) => void | Promise<void>
}

/** The settings folder: the editor writes it as it opens (its schema), so
 *  it does not make a vault "not empty"; an archive's settings replace it. */
const SETTINGS = '.settings'
const isSettings = (path: string) => path === SETTINGS || path.startsWith(`${SETTINGS}/`)

/** Font Awesome glyphs in the toolbar's Nerd Font: out, in, rubbed out. */
const EXPORT_ICON = '\uf019' // fa-download
const IMPORT_ICON = '\uf093' // fa-upload
const CLEAR_ICON = '\uf12d' // fa-eraser

/** The three commands for `editor`, or none without a filesystem. */
export function vaultCommands(editor: Editor, options: VaultArchiveOptions): VaultCommand[] {
    // The person's own vault: on a joiner the editor's files are the joined
    // share's store, and the commands never act on that copy (Clear vault
    // there emptied the share's copy and said "Cleared the vault" while the
    // vault kept every file: critic-joiner-clears-vault).
    const fsOf = (): VfsInterface => {
        const fs = shareOf(editor)?.joinedFrom()?.fs ?? persistenceOf(editor)?.options.fs
        if (!fs) throw new Error('the editor has no vault')
        return fs
    }
    const base = options.name ?? 'vault'

    return [
        {
            id: 'Export vault',
            icon: EXPORT_ICON,
            async run() {
                // The note's unsaved edits are part of the vault.
                await persistenceOf(editor)?.save()
                const archive = await exportVault(fsOf())
                const filename = `${base}-${new Date().toISOString().slice(0, 10)}.zip`
                if (options.save) await options.save(archive, filename)
                else download(archive, filename)
                return `Exported the vault as ${filename} (${sizeOf(archive.byteLength)})`
            },
        },
        {
            id: 'Import vault',
            icon: IMPORT_ICON,
            async run(say) {
                // Refused before a file is asked for: the vault must be empty.
                const held = await importBlockers(fsOf(), { ignore: isSettings })
                if (held.length) {
                    const named = held.slice(0, 3).join(', ')
                    return `Not imported: this vault holds ${held.length} file${held.length === 1 ? '' : 's'} (${named}${held.length > 3 ? ', …' : ''}). Clear vault first, or import into an empty vault.`
                }
                const chosen = await (options.pick ?? pickArchive)()
                if (!chosen) return
                let written = -1
                await options.importing?.()
                try {
                    // In batches of 50, each said: an import into Firefox's
                    // OPFS takes most of a minute.
                    written = await importVault(fsOf(), chosen.bytes, {
                        ignore: isSettings,
                        batchFiles: 50,
                        onProgress: (n, total) => say?.(`Importing… ${n} of ${total}`),
                    })
                } catch (error) {
                    if ((error as { code?: string }).code === NOT_EMPTY) return `Not imported: ${(error as Error).message}`
                    throw error
                } finally {
                    await options.imported?.(written >= 0)
                }
                // The open note, if the archive brought it, as the archive has
                // it (not on a joiner: its note is the share's, untouched).
                const persistence = persistenceOf(editor)
                const open = persistence?.options.filepath
                if (persistence && open && !shareOf(editor)?.joinedFrom() && (await fsOf().exists(open))) await persistence.loadFile(open)
                return `Imported ${written} file${written === 1 ? '' : 's'} from ${chosen.name}`
            },
        },
        {
            id: 'Clear vault',
            icon: CLEAR_ICON,
            async confirm() {
                const c = await vaultContents(fsOf())
                if (!c.files && !c.folders) return null
                const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
                // What a person would miss, by kind, each named only when
                // there is any.
                const parts = [
                    count(c.documents, 'note or other file', 'notes and other files'),
                    c.comments ? `${c.comments} of them comment${c.comments === 1 ? '' : 's'}` : null,
                    c.versions ? `${count(c.versions, 'version-log file')} (every note’s history)` : null,
                    c.settings ? count(c.settings, 'settings file') : null,
                    c.hidden ? count(c.hidden, 'other hidden file') : null,
                    c.folders ? count(c.folders, 'folder') : null,
                ].filter(Boolean)
                return `Deletes all ${c.files} files of this vault: ${parts.join(', ')}. Nothing brings them back; Export vault first to keep a copy. Enter clears it, Escape keeps it.`
            },
            async run() {
                const fs = fsOf()
                // Nothing to clear: nothing done, the share joined here
                // (a `?join` page's vault is empty) left open, and said so.
                if (!(await vaultContents(fs)).files && !(await fs.readDir('')).length) return shareOf(editor)?.joinedFrom() ? 'The vault is empty already; the share stays open (Leave share closes it)' : 'The vault is empty already'
                // A share open here ends with the vault it was made from (its
                // keys and the note are in it): live mode stopped (the peers
                // told `bye`, the presence gone), the share closed and
                // forgotten by the host, so a reload does not open it again.
                // Left open, the session lived on over an empty note and the
                // command's own toolbar was drawn again under it (live
                // mode's end rebuilds the plugin views), so "Cleared the
                // vault" was said nowhere (final-switch-recipe-share-and-settings).
                // An archive of the vault brings the files back, not the
                // share: its store is not the vault's (README, the recipe).
                // A joiner leaves the share it joined first (as "Leave share"
                // does), back on its own vault, which is what is cleared.
                await leaveShare(editor)
                await liveOf(editor)?.stop()
                shareOf(editor)?.forget()
                // Put the open note down unsaved (it is about to go) and let a
                // write of it under way land first, or it would bring it back.
                await persistenceOf(editor)?.close({ discard: true })
                const removed = await clearVault(fs)
                options.cleared?.()
                return `Cleared the vault: ${removed} file${removed === 1 ? '' : 's'} deleted`
            },
        },
    ]
}

/** The browser's download of `bytes` as `filename`. */
function download(bytes: Uint8Array, filename: string): void {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.style.display = 'none'
    document.body.append(link)
    link.click()
    link.remove()
    // After the click has handed the URL to the download.
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** A file picker for one archive; null when the person cancels. */
function pickArchive(): Promise<{ bytes: Uint8Array; name: string } | null> {
    return new Promise((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = '.zip,application/zip'
        input.style.display = 'none'
        const done = (value: { bytes: Uint8Array; name: string } | null) => {
            input.remove()
            resolve(value)
        }
        input.addEventListener('change', () => {
            const file = input.files?.[0]
            if (!file) return done(null)
            void file.arrayBuffer().then((buffer) => done({ bytes: new Uint8Array(buffer), name: file.name }), () => done(null))
        })
        input.addEventListener('cancel', () => done(null))
        document.body.append(input)
        input.click()
    })
}

function sizeOf(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
