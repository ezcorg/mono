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

/** Keeps the host where the chrome finds it (`hostOf`). */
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
