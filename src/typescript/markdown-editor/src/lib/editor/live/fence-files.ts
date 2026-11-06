// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { conflictCopyName } from '@joinezco/storage'
import { persistenceOf } from '../extensions/filesystem'
import { namesNote } from '../extensions/self-fence'
import { CHECK_ICON, CLOSE_ICON } from '../ui/icons'
import { ContextMenu } from '../ui/context-menu'
import { menuPopover, type Popover } from '../ui/popover'
import type { LiveStorage } from './live'
import { shareOf, viewOf } from './share'
import { nameOwn, namedOwn, vaultPath, writablePath } from './share-paths'
import { NAMED_HERE } from '../extensions/code-inner'
import { cleanDoodle, isDoodle } from '../extensions/doodle'

// ==============================================================================
// A live note's fences named by a file, written through to their files
// ==============================================================================
//
// Live, a fence named by a file holds the note's text, not the file's: the
// shared document is its source of truth, and every replica reading the
// file into it would be an edit by everyone who opens the note (codeblock's
// `detached`). The replica that writes the note (the owner: the sharer
// while it is live) writes each named fence's text to its file, a moment
// after it changes, within two rules:
//
// 1. Only files the share covers (its metadata's paths: `ShareStorage.
//    covers`), or a file this replica's person consented to (✓ on a
//    proposed file, below, or on a commenter's suggested file). Never a
//    hidden path (`.settings/…`, `.vault/…`) or one that is no vault path
//    (`../escape.md`), whoever named the fence. An edit grant covers the
//    share's documents, not the host's vault: a fence a peer names after
//    any other file is shown to the owner as a *proposed file* (its name,
//    "new file" or "a file of this name exists", ✓ and ×), and nothing is
//    written until ✓.
// 2. Agreement is this replica's own record: the text it read from the file
//    when it first saw the fence this session (or wrote to it since). The
//    fence is written over the file only while the file is still that text
//    and the fence agreed with it then; a file changed elsewhere, or one
//    the fence never agreed with, is never written: an edited fence's text
//    goes to a conflict copy beside it. The file's current content equal
//    to the fence's (which a peer can arrange) is never taken as agreement.
//
// A region (`file#L2-L5`) is a view of some lines and is left alone.
// TODO: write a region's lines through as the code block does off line.

const fenceFilesKey = new PluginKey<DecorationSet>('liveFenceFiles')

/** How long after the last change a fence's file is written (ms). */
const SETTLE_MS = 600

interface Files {
    exists(path: string): Promise<boolean>
    readFile(path: string): Promise<string>
    writeFile(path: string, data: string): Promise<void>
    mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
}

/** This replica's record of a file: what it read or wrote there last, and
 *  whether the fence agreed with it when first seen (or was written there). */
interface Baseline {
    file: string | null
    agreed: boolean
    /** The fence's text when first seen: an unedited fence writes nothing. */
    fence: string
}

/** Files this replica's person consented to write from a fence (a proposed
 *  file accepted), with the text written: the record rule 2 starts from. */
const consented = new WeakMap<Editor, Map<string, string>>()
export function consentTo(editor: Editor, path: string, written: string): void {
    if (!consented.has(editor)) consented.set(editor, new Map())
    consented.get(editor)!.set(path, written)
}

/** A conflict copy's name for `path` that no file has yet: the copy named
 *  by `id`, else the same with " 2", " 3"… (a copy of that name may be
 *  there already, from an earlier choice: never written over). */
export async function freeCopyName(files: { exists(path: string): Promise<boolean> }, path: string, id: string): Promise<string> {
    const first = conflictCopyName(path, { id })
    if (!(await files.exists(first).catch(() => false))) return first
    const dot = first.lastIndexOf('.')
    const slash = first.lastIndexOf('/')
    const [stem, ext] = dot > slash + 1 ? [first.slice(0, dot), first.slice(dot)] : [first, '']
    for (let n = 2; ; n++) {
        const candidate = `${stem} ${n}${ext}`
        if (!(await files.exists(candidate).catch(() => false))) return candidate
    }
}

/** Whether a fence named `path` may be written to the vault at all
 *  (`share-paths.ts`): re-exported for the suggestions. */
export { writablePath }

/** The named fences of a note: path → text (the first of a name wins). */
function namedFences(doc: PMNode): Map<string, string> {
    const fences = new Map<string, string>()
    doc.descendants((node) => {
        // A doodle's file holds its sheet and strokes alone (`cleanDoodle`):
        // whatever else a peer's client wrote into the fence stays in the
        // note's text and never reaches the file.
        if (node.type.name === 'ezcodeBlock' && node.attrs.file && !node.attrs.lines && !fences.has(node.attrs.file)) fences.set(node.attrs.file, isDoodle(node.attrs) ? cleanDoodle(node.textContent) : node.textContent)
        return !node.isTextblock
    })
    return fences
}

async function write(editor: Editor, files: Files, path: string, text: string): Promise<void> {
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    if (parent) await files.mkdir(parent, { recursive: true }).catch(() => {})
    const versions = persistenceOf(editor)?.options.versions as { keeps(p: string): boolean; head(p: string): Promise<{ id: string } | null>; put(p: string, base: string | null, c: string): Promise<unknown> } | undefined
    if (versions?.keeps(path)) await versions.put(path, (await versions.head(path))?.id ?? null, text)
    else await files.writeFile(path, text)
}

/** A proposed file (rule 1) as the owner sees it. */
interface Proposal {
    path: string
    exists: boolean
    /** Never written, whatever the person says: a hidden path, or one out
     *  of the vault. Shown so the person knows it was not. */
    refused?: 'hidden' | 'outside'
}

export function fenceFilesPlugin(editor: Editor, storage: LiveStorage): Plugin {
    const baselines = new Map<string, Baseline>()
    // Conflict copies made this session, by the file they stand beside.
    const copies = new Map<string, string>()
    // Proposed files (fences naming a file the share does not cover), and
    // those the person put away with ×.
    let proposals: Proposal[] = []
    const declined = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | null = null
    let writing: Promise<void> = Promise.resolve()

    let syncing = 0
    // Whether a write waits or runs (the test surface's `fence-files`).
    pendingWrites.set(editor, () => timer !== null || syncing > 0)

    const filesOf = () => persistenceOf(editor)?.options.fs as unknown as Files | undefined
    const writer = () => storage.live && storage.owner() && !storage.readOnly()
    const covered = (path: string) => !!shareOf(editor)?.covers?.(path) || !!consented.get(editor)?.has(path) || namedOwn(editor, path)

    const sync = async (doc: PMNode) => {
        const files = filesOf()
        if (!files || !writer()) return
        const next: Proposal[] = []
        for (const [path, text] of namedFences(doc)) {
            // Rule 1: never a hidden path or a path out of the vault, and
            // never the note itself (its writer writes it as the note).
            if (namesNote(path, persistenceOf(editor)?.options.filepath)) continue
            if (!writablePath(path)) {
                if (!declined.has(path)) next.push({ path, exists: false, refused: vaultPath(path) === null ? 'outside' : 'hidden' })
                continue
            }
            try {
                const exists = await files.exists(path)
                if (!covered(path)) {
                    // This replica's own file, its text withheld from the
                    // note (an empty fence naming it: the live-boundary
                    // stream's 5b): nothing proposed, nothing to write.
                    if (exists && text === '') continue
                    if (!declined.has(path)) next.push({ path, exists })
                    continue
                }
                const now = exists ? await files.readFile(path) : null
                const given = consented.get(editor)?.get(path)
                if (!baselines.has(path)) {
                    // First sight: this replica's own read. Consent records
                    // the text this replica wrote then.
                    baselines.set(path, given !== undefined ? { file: given, agreed: true, fence: given } : { file: now, agreed: now === null || now === text, fence: text })
                }
                const base = baselines.get(path)!
                if (text === base.fence && text === now) continue
                if (base.agreed && now === base.file) {
                    if (now !== text) await write(editor, files, path, text)
                    baselines.set(path, { file: text, agreed: true, fence: text })
                } else if (text !== base.fence) {
                    // Rule 2: changed elsewhere, or never agreed: a copy.
                    // A name no file has yet, kept for the session: never an
                    // earlier session's copy written over.
                    const copy = copies.get(path) ?? (await freeCopyName(files, path, (storage.docId ?? 'live').replace(/[^\w-]/g, '').slice(0, 8) || 'live'))
                    if (!copies.has(path)) console.warn(`live: ${path} differs from what this replica last read there; the fence's text is kept at ${copy}`)
                    copies.set(path, copy)
                    const kept = (await files.exists(copy)) ? await files.readFile(copy) : null
                    if (kept !== text) await write(editor, files, copy, text)
                }
            } catch (error) {
                console.error(`live: could not write ${path} from its fence`, error)
            }
        }
        const changed = JSON.stringify(next) !== JSON.stringify(proposals)
        proposals = next
        if (changed) redraw()
    }

    const schedule = (doc: PMNode) => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
            timer = null
            syncing++
            writing = writing.then(() => sync(doc)).finally(() => syncing--)
        }, SETTLE_MS)
    }

    const redraw = () => {
        const view = viewOf(editor)
        if (view) view.dispatch(view.state.tr.setMeta(fenceFilesKey, true))
    }

    /** ✓ on a proposed file: create it (or, when the name is taken here,
     *  ask: keep yours, or theirs as a conflict copy). */
    const approve = async (view: EditorView, proposal: Proposal, at: HTMLElement) => {
        const files = filesOf()
        const named = namedFences(view.state.doc).get(proposal.path)
        if (!files || named === undefined || !writablePath(proposal.path)) return
        const text: string = named
        const exists = await files.exists(proposal.path)
        if (!exists) {
            await write(editor, files, proposal.path, text)
            consentTo(editor, proposal.path, text)
            schedule(view.state.doc)
            return
        }
        let menu: Popover | null = null
        const copy = conflictCopyName(proposal.path, { id: (storage.docId ?? 'live').replace(/[^\w-]/g, '').slice(0, 6) || 'live' })
        menu = menuPopover(at, new ContextMenu({
            className: 'ezco-mde-suggestion-file-menu',
            items: [
                {
                    // Nothing of yours goes into the note: your file is left
                    // as it is, and the fence keeps the peer's text.
                    label: `Keep your ${proposal.path} (its contents stay private)`,
                    onSelect: () => {
                        menu?.hide()
                        declined.add(proposal.path)
                        schedule(view.state.doc)
                    },
                },
                {
                    label: `Save theirs as ${copy}`,
                    onSelect: () => {
                        menu?.hide()
                        void (async () => {
                            const free = await freeCopyName(files, proposal.path, (storage.docId ?? 'live').replace(/[^\w-]/g, '').slice(0, 6) || 'live')
                            await write(editor, files, free, text)
                            consentTo(editor, free, text)
                            renameFence(view, proposal.path, free)
                        })()
                    },
                },
            ],
            onClose: () => menu?.hide(),
        }), { placement: 'bottom-start' })
    }

    const decorate = (state: EditorState): DecorationSet => {
        // Anyone else live (a peer who named the fence) is told of a name
        // never written, from the note alone: a hidden path or one out of
        // the vault (what may be proposed is the writer's to decide).
        if (storage.live && !writer()) {
            const refused: Proposal[] = []
            for (const path of namedFences(state.doc).keys()) {
                if (!writablePath(path) && !declined.has(path)) refused.push({ path, exists: false, refused: vaultPath(path) === null ? 'outside' : 'hidden' })
            }
            proposals = refused
        }
        if (proposals.length === 0 || !storage.live) return DecorationSet.empty
        const decorations: Decoration[] = []
        state.doc.descendants((node, pos) => {
            if (node.type.name !== 'ezcodeBlock' || !node.attrs.file) return !node.isTextblock
            const proposal = proposals.find((p) => p.path === node.attrs.file)
            if (!proposal) return false
            decorations.push(Decoration.widget(pos, (view) => proposalRow(view, proposal), { side: -1, key: `proposal-${proposal.path}-${proposal.exists}`, stopEvent: () => true, ignoreSelection: true }))
            return false
        })
        return DecorationSet.create(state.doc, decorations)
    }

    const proposalRow = (view: EditorView, proposal: Proposal): HTMLElement => {
        const row = document.createElement('div')
        row.className = 'ezco-mde-file-proposal'
        row.contentEditable = 'false'
        row.dataset.file = proposal.path
        const name = document.createElement('span')
        name.className = 'ezco-mde-suggestion-fence-name'
        name.textContent = proposal.path
        const tag = document.createElement('span')
        tag.className = `ezco-mde-suggestion-fence-tag${proposal.exists || proposal.refused ? ' is-conflict' : ''}`
        tag.textContent = proposal.refused === 'hidden' ? 'a hidden path: not written' : proposal.refused === 'outside' ? 'not a path in the vault: not written' : proposal.exists ? 'a file of this name exists: not written' : 'new file: not written yet'
        const controls = document.createElement('span')
        controls.className = 'ezco-mde-file-proposal-controls'
        const button = (icon: string, kind: string, title: string, press: (b: HTMLButtonElement) => void) => {
            const b = document.createElement('button')
            b.type = 'button'
            b.className = `ezco-mde-suggestion-button ${kind}`
            b.innerHTML = icon
            b.title = title
            b.setAttribute('aria-label', title)
            b.addEventListener('mousedown', (event) => event.preventDefault())
            b.addEventListener('click', () => press(b))
            return b
        }
        if (!proposal.refused) controls.append(button(CHECK_ICON, 'is-accept', proposal.exists ? `Write ${proposal.path} from this fence? A file of this name exists here: choose` : `Create ${proposal.path} in your vault from this fence`, (b) => void approve(view, proposal, b)))
        controls.append(
            button(CLOSE_ICON, 'is-reject', proposal.refused ? 'Put this notice away' : `Do not write ${proposal.path}`, () => {
                declined.add(proposal.path)
                proposals = proposals.filter((p) => p.path !== proposal.path)
                redraw()
            }),
        )
        row.append(name, tag, controls)
        return row
    }

    return new Plugin<DecorationSet>({
        key: fenceFilesKey,
        state: {
            init: () => DecorationSet.empty,
            apply: (tr, set, _old, state) => {
                // A name the writer's person gave in a fence's own field: their
                // own new file, made as off line (no proposal, item 3). A
                // name a peer gives arrives as a change, without this meta.
                // Only a *new* file: one this vault has stays under the
                // share's rule (5b: shown from disk, kept out of the note).
                const named = tr.getMeta(NAMED_HERE) as string | undefined
                const files = filesOf()
                if (named && files && writer() && writablePath(named) && !namedOwn(editor, named)) {
                    void files.exists(named).catch(() => true).then((exists) => {
                        if (exists) return
                        nameOwn(editor, named)
                        const view = viewOf(editor)
                        if (view) schedule(view.state.doc)
                    })
                }
                // A name given here (the field, or ```name typed) to a file
                // the share covers and this replica holds: its text read
                // into the fence, once, as this person's edit, so the note
                // (and everyone in it) has the file's text. Live, the block
                // reads no file (codeblock's `detached`), and such a fence
                // stayed empty for everyone while the file was full (m5
                // suggest item 2). Not a file the share does not cover:
                // that one is shown from disk and kept out of the note (5b).
                if (named && files && storage.live && !storage.readOnly() && writablePath(named) && covered(named) && !namesNote(named, persistenceOf(editor)?.options.filepath)) {
                    void files.exists(named).catch(() => false).then(async (exists) => {
                        if (!exists) return
                        const text = await files.readFile(named).catch(() => '')
                        const view = viewOf(editor)
                        if (!text || !view || !storage.live) return
                        let at: number | null = null
                        view.state.doc.descendants((node, pos) => {
                            if (at === null && node.type.name === 'ezcodeBlock' && node.attrs.file === named && !node.attrs.lines && node.content.size === 0) at = pos
                            return at === null && !node.isTextblock
                        })
                        if (at === null) return
                        // What this replica read, and the fence now its text:
                        // agreed (rule 2), so the fence's later edits are
                        // written through.
                        baselines.set(named, { file: text, agreed: true, fence: text })
                        view.dispatch(view.state.tr.insertText(text, at + 1))
                    })
                }
                return tr.getMeta(fenceFilesKey) || (tr.docChanged && storage.live && !writer()) ? decorate(state) : tr.docChanged ? set.map(tr.mapping, tr.doc) : set
            },
        },
        props: { decorations: (state) => fenceFilesKey.getState(state) },
        view: (view) => {
            let wasLive = storage.live
            if (wasLive) schedule(view.state.doc)
            return {
                update: (view, previous) => {
                    if (!storage.live) {
                        wasLive = false
                        return
                    }
                    // Live just now ("Edit live"), or a named fence changed.
                    const started = !wasLive
                    wasLive = true
                    if (started) return schedule(view.state.doc)
                    if (previous.doc === view.state.doc) return
                    const before = namedFences(previous.doc)
                    const after = namedFences(view.state.doc)
                    if (after.size !== before.size || [...after].some(([path, text]) => before.get(path) !== text)) schedule(view.state.doc)
                },
                destroy: () => {
                    if (timer) clearTimeout(timer)
                    // Cleared, not only stopped: `fenceFilesPending` reads it.
                    timer = null
                },
            }
        },
    })
}

/** Name the fence called `from` by `to` (a local edit, so everyone's note). */
function renameFence(view: EditorView, from: string, to: string): void {
    let at: number | null = null
    view.state.doc.descendants((node, pos) => {
        if (at !== null) return false
        if (node.type.name === 'ezcodeBlock' && node.attrs.file === from) at = pos
        return !node.isTextblock
    })
    if (at === null) return
    const node = view.state.doc.nodeAt(at)!
    view.dispatch(view.state.tr.setNodeMarkup(at, undefined, { ...node.attrs, file: to }))
}

const pendingWrites = new WeakMap<Editor, () => boolean>()

/** Whether the live writer of `editor`'s fence files has a write waiting
 *  (its settle pause) or running: what a test waits on (testing.ts). */
export const fenceFilesPending = (editor: Editor): boolean => pendingWrites.get(editor)?.() ?? false
