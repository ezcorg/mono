// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The editor's host: where a note's files live and where its programs and
 * models run (docs/agent-2026-11-13/sdk.md, "The rule: one host for
 * everything").
 *
 * A shell (a page, a native window) may give the editor its functions one
 * by one (`fs`, `terminal`, `inference`), as it always could. Or it gives
 * **one host**, and then all three come from it: files on one machine
 * beside a shell on another is the case that makes no sense, and a host
 * option removes it by construction. Given a host, the editor refuses any
 * of the three from elsewhere (`takenFromHost`), and says which host it is
 * on (the app menu's foot, the settings page).
 *
 * The editor knows nothing of what a host is made of: the platform's own
 * (a browser's storage, a disk through a native shell) and a capability
 * daemon are both this interface to it. Choosing one is the shell's, with
 * `@joinezco/icanhaz-sdk`'s `chooseHost`.
 */
import { Extension, type Editor } from '@tiptap/core'
import type { VfsInterface } from '@joinezco/storage'
import type { Inference } from './inference'
import type { TerminalHost } from './extensions/terminal'

/** How the host is, right now. `away`: it does not answer (a daemon that
 *  stopped); `refused`: it answers and says no (a grant revoked). Either
 *  way its functions stop and nothing else steps in. */
export interface HostState {
    status: 'ready' | 'away' | 'refused'
    /** A sentence for a person: what happened ("icanhaz revoked the
     *  files"), or, of a host that is fine, how the editor came to be on
     *  it when that needs saying ("icanhaz was not found at this start"). */
    detail?: string
}

/** Something a person can do about the host, offered beside its line
 *  ("Ask again", "Choose the host again"). */
export interface HostAction {
    label: string
    run(): void
}

export interface EditorHost {
    /** The host's name on its line: "This computer", "icanhaz on this
     *  computer". */
    readonly label: string
    /** More, for the settings page: where the files are, why this host. */
    readonly detail?: string
    /** The files (necessary: a host without them is not a host). */
    readonly fs: VfsInterface
    /** Terminal blocks' shells; absent where the host runs none. */
    readonly terminal?: TerminalHost
    /** Why this host opens no terminals, as a sentence a terminal block
     *  shows in the terminal's place ("Terminals are off for this
     *  page…"). Read only when `terminal` is absent; without it the block
     *  says how to link a host, which is wrong on a host that is linked
     *  and has them turned off. */
    readonly noTerminal?: string
    /** The prose actions' model; absent where the host has none. */
    readonly inference?: Inference
    /** How it is now; `ready` when absent. */
    state?(): HostState
    /** Hear a change of `state()`. Returns the way to stop hearing. */
    subscribe?(listener: () => void): () => void
    /** What can be done about it, asked each time the line is drawn. */
    actions?(): HostAction[]
}

/**
 * The same host with a view laid over its files: a shell that keeps a
 * vault over the host's files gives the editor the vault's. `over` is
 * handed the host's own files and returns the view, so a view cannot be
 * built from some other filesystem by a slip: what it reads and writes is
 * the host's. Everything else is the host's still.
 *
 * The editor can check `fs`, `terminal` and `inference` against the host
 * (`takenFromHost`), not the options a vault supplies (`files`,
 * `versions`, `search`, `links`, `fileTree`, `settings`, `share`): those
 * are the vault's, and so the host's only when the vault was opened over
 * the host's files. Opening it here, in `over`, is what makes that so.
 */
export function overHost(host: EditorHost, over: (fs: VfsInterface) => VfsInterface): EditorHost {
    return {
        label: host.label,
        detail: host.detail,
        fs: over(host.fs),
        terminal: host.terminal,
        noTerminal: host.noTerminal,
        inference: host.inference,
        state: host.state ? () => host.state!() : undefined,
        subscribe: host.subscribe ? (listener) => host.subscribe!(listener) : undefined,
        actions: host.actions ? () => host.actions!() : undefined,
    }
}

/** The options a host fills. */
interface Hosted {
    host?: EditorHost
    fs?: { fs?: VfsInterface }
    terminal?: TerminalHost
    inference?: Inference
    toolbar?: { fs?: VfsInterface } | false
}

/**
 * `options` with the host's functions in their places. A function given
 * beside the host that is not the host's own is a mix, and throws: the
 * rule is enforced here, where the editor is made, so no shell can write
 * the mix by accident. (Without `host` nothing is checked: the options
 * work one by one as before, and a shell that mixes them wrote it down.)
 */
export function takenFromHost<O extends Hosted>(options: O): O {
    const host = options.host
    if (!host) return options
    const mixed = (name: string): never => {
        throw new Error(
            `markdown-editor: \`host\` (${host.label}) gives the files, the terminals and the model; \`${name}\` was also given, from somewhere else. One host for everything: leave \`${name}\` out, or leave \`host\` out and give each function yourself.`,
        )
    }
    if (options.fs?.fs && options.fs.fs !== host.fs) mixed('fs.fs')
    if (options.terminal && options.terminal !== host.terminal) mixed('terminal')
    if (options.inference && options.inference !== host.inference) mixed('inference')
    if (options.toolbar && options.toolbar.fs && options.toolbar.fs !== host.fs) mixed('toolbar.fs')
    return {
        ...options,
        fs: { ...options.fs, fs: host.fs },
        terminal: host.terminal,
        inference: host.inference,
    }
}

// ==============================================================================
// Words the host did not take
// ==============================================================================

/** The editor's file state, as the notice needs it (filesystem.ts's
 *  storage, read by its name: that module tells this one of a failed
 *  save, so this one does not import it). */
interface Persisted {
    unsaved?(): boolean
    watchUnsaved?(listener: () => void): unknown
    save?(): Promise<unknown>
}
const persisted = (editor: Editor): Persisted | undefined => (editor.storage as unknown as { persistence?: Persisted }).persistence

/** Whether `editor` holds words its host will not take now: unsaved
 *  edits, on a host that is away or refuses. */
export function lostWords(editor: Editor | null | undefined): boolean {
    if (!editor || editor.isDestroyed) return false
    const state = hostOf(editor)?.state?.()
    return !!state && state.status !== 'ready' && !!persisted(editor)?.unsaved?.()
}

/** The note's text, as it would have been saved. */
const textOf = (editor: Editor): string => (editor.storage as unknown as { markdown?: { getMarkdown(): string } }).markdown?.getMarkdown() ?? editor.getText()

/** Sent on the document when an editor's host changes its status: for
 *  chrome outside the editor that shows it unasked. */
export const HOST_STATE_EVENT = 'ezco-mde-host-state'

interface HostNotice {
    /** A save of the note failed with `error`. */
    saveFailed(error: unknown): void
    destroy(): void
}
const notices = new WeakMap<Editor, HostNotice>()

/** filesystem.ts: a save of `editor`'s note failed. Said over the note
 *  when the editor has a host (it stays said: the words are still only
 *  in the window). */
export function saveFailed(editor: Editor, error: unknown): void {
    notices.get(editor)?.saveFailed(error)
}

/**
 * Ask before `editor`'s words are let go (its tab closed, its window
 * closed or started again): a host that went away or refused has not
 * taken them, and nothing else will. The note's text is offered to the
 * clipboard, which is an act of the person's, not another host stepping
 * in. `proceed` runs only on the press that says so.
 */
export function askBeforeLosing(editor: Editor, options: { proceed: () => void; verb: string }): void {
    const host = hostOf(editor)
    document.querySelector('.ezco-mde-host-ask')?.remove()
    const overlay = document.createElement('div')
    overlay.className = 'ezco-mde-host-ask'
    overlay.setAttribute('role', 'alertdialog')
    overlay.setAttribute('aria-modal', 'true')
    const box = document.createElement('div')
    box.className = 'ezco-mde-host-ask-box'
    const title = document.createElement('div')
    title.className = 'ezco-mde-host-ask-title'
    title.textContent = 'This note has words that were not saved'
    const words = document.createElement('div')
    words.className = 'ezco-mde-host-ask-detail'
    const word = host ? hostWord(host) : null
    words.textContent = `${host ? `${host.label} did not take them` : 'They could not be saved'}${word ? `: ${word.replace(/^Not saved: /, '')}` : ''}. Copy the note’s text first, and paste it where it belongs after.`
    const row = document.createElement('div')
    row.className = 'ezco-mde-host-ask-actions'
    const close = () => overlay.remove()
    const button = (label: string, press: () => void, kind = '') => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = `ezco-mde-settings-button ${kind}`.trim()
        b.textContent = label
        b.addEventListener('click', press)
        row.appendChild(b)
        return b
    }
    const copy = button('Copy this note’s text', () => void navigator.clipboard?.writeText(textOf(editor)).catch(() => {}), 'is-primary')
    button(options.verb, () => {
        close()
        options.proceed()
    })
    button('Cancel', close)
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') close()
    })
    box.append(title, words, row)
    overlay.appendChild(box)
    document.body.appendChild(overlay)
    copy.focus()
}

/**
 * Let go of `editors` (close them, start the window again) without
 * losing words: what can still be saved is saved first; if one then holds
 * words its host did not take, the person is asked (`askBeforeLosing`),
 * else `proceed` runs.
 */
export async function leaveSafely(editors: readonly Editor[], options: { proceed: () => void; verb: string }): Promise<void> {
    for (const editor of editors) {
        if (editor.isDestroyed || !persisted(editor)?.unsaved?.()) continue
        // A host that is there takes the save; one that went fails it,
        // which is what is asked about below.
        await persisted(editor)?.save?.().catch(() => {})
    }
    const holding = editors.find((editor) => lostWords(editor))
    if (holding) askBeforeLosing(holding, options)
    else options.proceed()
}

/** Keeps the host where the chrome finds it (`hostOf`), and says over
 *  the note when the host has not taken its words. */
export const HostExtension = Extension.create<{ host: EditorHost | null }, { host: EditorHost | null }>({
    name: 'editorHost',
    addOptions() {
        return { host: null }
    },
    addStorage() {
        return { host: null }
    },
    onBeforeCreate() {
        this.storage.host = this.options.host
    },
    onCreate() {
        const editor = this.editor
        const host = this.options.host
        if (!host || typeof document === 'undefined') return

        // ---- The line over the note. It stays while the host is not
        // ready or a save has failed and the words are still unsaved:
        // there is nothing to dismiss, the words are only in the window.
        const dom = document.createElement('div')
        dom.className = 'ezco-mde-conflict ezco-mde-host-notice'
        dom.setAttribute('role', 'alert')
        dom.hidden = true
        const message = document.createElement('span')
        message.className = 'ezco-mde-conflict-message'
        const actions = document.createElement('span')
        actions.className = 'ezco-mde-host-notice-actions'
        dom.append(message, actions)
        ;(editor.view.dom as HTMLElement).before(dom)

        /** The last failed save's words, while the note is still unsaved. */
        let failure: string | null = null
        const button = (label: string, press: () => void) => {
            const b = document.createElement('button')
            b.type = 'button'
            b.className = 'ezco-mde-conflict-button is-link'
            b.textContent = label
            b.addEventListener('click', press)
            return b
        }
        let said: string | null = null
        const draw = () => {
            if (editor.isDestroyed) return
            const state = host.state?.() ?? { status: 'ready' as const }
            // Told to whatever else shows the host without being asked
            // (the app menu's button): when its status changes.
            if (said !== state.status) {
                said = state.status
                document.dispatchEvent(new CustomEvent(HOST_STATE_EVENT))
            }
            const unsaved = !!persisted(editor)?.unsaved?.()
            if (!unsaved) failure = null
            const gone = state.status !== 'ready'
            if (!gone && !failure) {
                show(false)
                return
            }
            const why = (gone ? state.detail : failure) ?? (state.status === 'away' ? `${host.label} is not answering` : `${host.label} refused`)
            // "Not saved" when there are words to lose; a host that went
            // under a saved note says what is to come.
            message.textContent = unsaved
                ? `Not saved: ${why.replace(/^Not saved: /, '')}.`.replace(/\.\.$/, '.')
                : `${why.replace(/^Not saved: /, '')}. What is written here from now on is not saved.`
            // Drawn again only when what is offered changed: this runs at
            // every keystroke and press, and a button replaced under a
            // press never hears it.
            const offered = host.actions?.() ?? []
            const key = offered.map((action) => action.label).join('\n')
            if (actions.dataset.offered !== key || !actions.childElementCount) {
                actions.dataset.offered = key
                actions.replaceChildren(
                    // (Asked again at the press: the host's actions are
                    // made anew each time it is asked.)
                    ...offered.map((action, index) => button(action.label, () => (host.actions?.() ?? [])[index]?.run())),
                    button('Copy this note’s text', () => void navigator.clipboard?.writeText(textOf(editor)).catch(() => {})),
                )
            }
            show(true)
        }
        /** The line shown or taken away. It moves the note under it, so
         *  whatever places things by the blocks' boxes (the gutter's
         *  glyphs) is asked to place them again: an empty transaction, a
         *  frame later, once on each change. */
        const show = (shown: boolean) => {
            if (dom.hidden === !shown) return
            dom.hidden = !shown
            requestAnimationFrame(() => {
                if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
            })
        }
        const unsubscribe = host.subscribe?.(draw)
        persisted(editor)?.watchUnsaved?.(draw)
        editor.on('transaction', draw)
        notices.set(editor, {
            saveFailed(error) {
                failure = error instanceof Error ? error.message : String(error)
                draw()
            },
            destroy() {
                unsubscribe?.()
                editor.off('transaction', draw)
                dom.remove()
            },
        })
        draw()
    },
    onDestroy() {
        notices.get(this.editor)?.destroy()
        notices.delete(this.editor)
    },
})

/** The host `editor` was given, or null (its functions were given one by
 *  one, or it has none). */
export function hostOf(editor: Editor | null | undefined): EditorHost | null {
    return ((editor?.storage as unknown as { editorHost?: { host: EditorHost | null } } | undefined)?.editorHost?.host) ?? null
}

/** The host's line: its name, and in a word what is wrong when
 *  something is. Short: it stands in a menu, whose rows do not wrap. The
 *  sentence that says more is `hostWord`. */
export function hostLine(host: EditorHost): string {
    const status = host.state?.().status ?? 'ready'
    return `Host: ${host.label}${status === 'ready' ? '' : status === 'away' ? ' (not answering)' : ' (refused)'}`
}

/** The sentence under the host's line, when its state has one. */
export function hostWord(host: EditorHost): string | null {
    return host.state?.().detail ?? null
}
