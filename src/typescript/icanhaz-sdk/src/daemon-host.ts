// SPDX-License-Identifier: AGPL-3.0-only
/**
 * An icanhaz daemon as the editor's host: its files, its shells, its
 * models (sdk.md, "Which function maps to which capability").
 *
 * The files are asked for at once (a host without them is not a host);
 * a terminal and the model each the first time one is wanted, so the
 * consent card appears with a reason, when the person did something.
 * What the daemon refuses, lacks or stops answering **stops here and says
 * so**: this module never reaches for another host, and does not mend a
 * broken connection behind the editor's back (the files' handles and the
 * vault's watch die with it; "Choose the host again" starts clean).
 */
import type { EditorHost, HostAction, HostState, Inference, TerminalHandle, TerminalHost } from '@joinezco/markdown-editor'
import type { VfsInterface } from '@joinezco/storage'
import { Failed, filesystemAlive, openTerminal, workspaceRoot, wrpcFilesystem, type Transport } from '@joinezco/icanhaz-web'
import { editorInference } from './adapters'
import { asHostError, HostError, type DaemonLink, type GrantKind } from './link'

/** What the daemon does for a grant, as this module needs it: the seam
 *  the tests put fakes in. `overTransport` is the real one. */
export interface DaemonFunctions {
    /** The granted directory as a filesystem. */
    mount(grant: string): Promise<VfsInterface>
    /** Is the files' grant still good? `false`: the daemon says no
     *  (revoked, lapsed). Throws when the daemon does not answer. */
    alive(grant: string): Promise<boolean>
    /** Whether what `mount` returned still answers: the daemon keeps a
     *  mounted root for the connection that opened it and no longer. */
    mounted(files: VfsInterface): Promise<boolean>
    /** The host path a files' grant is rooted at. */
    root(grant: string): Promise<string>
    shell(grant: string, size: { cols: number; rows: number }): Promise<TerminalHandle>
    model(grant: () => Promise<string>): Inference
}

export function overTransport(transport: Transport): DaemonFunctions {
    return {
        mount: (grant) => wrpcFilesystem(transport, grant),
        alive: (grant) => filesystemAlive(transport, grant),
        // The root's own listing: one call on the mounted handle.
        mounted: (files) => files.readDir('/').then(() => true, () => false),
        root: (grant) => workspaceRoot(transport, grant),
        shell: (grant, size) => openTerminal(transport, { ...size, grant }),
        model: (grant) => editorInference(transport, grant),
    }
}

export interface DaemonHostOptions {
    /**
     * The notes' folder on this machine (an absolute path). Given, the
     * daemon is this host only if it serves that very folder: the files
     * are then the same directory whether a start lands on the daemon or
     * on the platform's own host. A daemon rooted elsewhere **lacks** the
     * files. Needs a link that can tell (`within`).
     */
    folder?: string
    /** Without `folder`: the directory under the daemon's root to show
     *  (`/`, its whole tree). The daemon's own files, by a person's
     *  explicit choice only. */
    path?: string
    /** Where the daemon's root is remembered once learned, so the glance
     *  is asked once and not at every start. */
    rootMemory?: { get(): string | null; set(root: string | null): void }
    /** The words on each consent card. */
    reasons?: Partial<Record<GrantKind, string>>
    /** The window only shows its notes: the files are asked to read and
     *  follow, not to write. */
    readOnly?: boolean
    /** Terminal blocks on this host. Off: none are asked for. */
    terminals?: boolean
    /** With terminals off: what a terminal block says in the terminal's
     *  place, in the shell's words (where they are turned on). Without
     *  it the editor's block says how to link a host, on a host that is
     *  linked. */
    noTerminals?: string
    /** How long each of its grants lasts, for the cards' words: "until
     *  you revoke it" (an application's), "for ten minutes" (a page's). */
    lasting?: string
    /** Told when the daemon refuses, mid-session, something it had given
     *  (a grant revoked at the tray): a no to remember across starts, so
     *  the next one does not land on another host as if nobody had said
     *  it. Not told of a prompt declined when first asked for a terminal
     *  or the model: that function stops, and is asked again at its next
     *  use. */
    refused?: (detail: string) => void
    /** Rows after the host's own on its line's menu. */
    actions?: () => HostAction[]
}

/** A file error that is the file's own (it is not there, it is a
 *  directory): not worth asking the daemon whether the grant still
 *  stands. `wasi:filesystem`'s codes, as `wrpcFilesystem` words them. */
const ORDINARY = /\b(no-entry|exist|is-directory|not-directory|not-empty|name-too-long|invalid)\b/

/** An icanhaz daemon as an `EditorHost`. Asks for the files and mounts
 *  them before it answers; throws a `HostError` when they are not to be
 *  had (the chooser decides what that means). */
export async function daemonHost(link: DaemonLink, functions: DaemonFunctions, options: DaemonHostOptions = {}): Promise<EditorHost> {
    const lasting = options.lasting ? ` (${options.lasting})` : ''
    const reasons: Record<GrantKind, string> = {
        files: options.readOnly ? `open your notes, to read them${lasting}` : `open and save your notes${lasting}`,
        look: 'see where this icanhaz keeps its files, to know whether your notes folder is among them (read-only, given back at once)',
        terminal: `a terminal block in a note${lasting}`,
        model: `writing help in a note: rewrite, summarize, continue, ask${lasting}`,
        ...options.reasons,
    }

    // ==========================================================================
    // Grants: one per function, kept until the daemon says it is no good
    // ==========================================================================

    const held = new Map<GrantKind, Promise<string>>()
    const grant = (kind: GrantKind, path?: string): Promise<string> => {
        let asked = held.get(kind)
        if (!asked) {
            asked = link.grant(kind, reasons[kind], path === undefined ? undefined : { path, ...(options.readOnly ? { readOnly: true } : {}) })
            held.set(kind, asked)
            // A refusal is not kept: the next ask asks the person again.
            asked.catch(() => held.get(kind) === asked && held.delete(kind))
        }
        return asked
    }
    const forget = (kind: GrantKind) => void held.delete(kind)

    // ==========================================================================
    // Which directory: the notes' own folder, or the daemon's tree
    // ==========================================================================

    let path = options.path ?? '/'
    // A link that places the notes itself (`DaemonLink.files`) is asked
    // for them whole: which directory, in which words, and whether it is
    // the notes' folder are its trusted side's to say, not this page's.
    const given = link.files
        ? await link.files({
              tree: options.folder === undefined,
              fresh: (options.rootMemory?.get() ?? null) === null,
              served: (root) => options.rootMemory?.set(root),
          })
        : null
    if (!given && options.folder !== undefined) {
        const folder = options.folder
        if (!link.within) throw new HostError('lacking', `${link.label} cannot be checked for the folder ${folder} from here`)
        // Where the daemon keeps its files: remembered, else learned by
        // a read-only glance at its root, given back at once. A daemon
        // says its root only through a files' grant, so this costs one
        // prompt, once.
        //
        // What is remembered is trusted only while it serves the notes
        // (the files' own check below then confirms it). A remembered
        // root that does not hold the folder says nothing about the
        // daemon running now: it may have been started again with its
        // root above the notes, as the host's line told its person to.
        // So it is looked at again, at every start, until it serves them.
        let root = options.rootMemory?.get() ?? null
        if (root !== null && (await link.within(root, folder)) === null) root = null
        if (root === null) {
            const look = await grant('look')
            forget('look')
            try {
                // As a person writes a folder: no slash at its end.
                root = (await functions.root(look)).replace(/(.)\/+$/, '$1')
            } catch (error) {
                throw asHostError(error, 'a look at its files', link.asker)
            } finally {
                await link.release?.(look).catch(() => {})
            }
            options.rootMemory?.set(root)
        }
        const relative = await link.within(root, folder)
        if (relative === null) {
            throw new HostError('lacking', `${link.label} serves ${root}, not your notes in ${folder}: start it with its root at or above that folder`)
        }
        path = `/${relative}`
    }

    // ==========================================================================
    // The host's state, and who hears it
    // ==========================================================================

    let state: HostState = { status: 'ready' }
    const listeners = new Set<() => void>()
    const become = (next: HostState) => {
        // What went wrong first is what is said: a later failure is its
        // echo (every call after a revocation fails).
        if (state.status !== 'ready') return
        state = next
        for (const listener of [...listeners]) listener()
    }

    // ==========================================================================
    // Files: asked for and mounted now
    // ==========================================================================

    let filesGrant: string
    let files: VfsInterface
    let root: string
    try {
        filesGrant = given ? given.token : await grant('files', path)
        files = await functions.mount(filesGrant)
        // As a person writes a folder: no slash at its end.
        root = given ? given.root : (await functions.root(filesGrant)).replace(/(.)\/+$/, '$1')
    } catch (error) {
        forget('files')
        throw asHostError(error, 'the files', link.asker)
    }
    // The grant is over the folder asked for: what the daemon says it is
    // rooted at must be the notes' folder itself. A root that moved since
    // it was remembered is found here, before a note is read.
    if (!given && options.folder !== undefined && (await link.within!(root, options.folder)) !== '') {
        options.rootMemory?.set(null)
        await link.release?.(filesGrant).catch(() => {})
        throw new HostError('lacking', `${link.label} serves ${root} there, not your notes in ${options.folder}`)
    }

    /** Why a file call failed, having asked the daemon: the grant is no
     *  good (`refused`), the daemon is gone (`away`), or neither (null:
     *  the error is the file's own). One check answers every call that
     *  failed together. */
    let checking: Promise<HostError | null> | null = null
    const diagnose = (): Promise<HostError | null> =>
        (checking ??= (async () => {
            try {
                if (!(await functions.alive(filesGrant))) {
                    return new HostError('refused', `Not saved: the files' grant for ${link.asker} is no longer good (revoked at the tray, or lapsed)`)
                }
                // The grant stands. If what was mounted at start no longer
                // answers, the daemon was started again (it keeps a root
                // for the connection that opened it): the grant outlived
                // that, the window's files did not. Away, and for good:
                // nothing here opens them again under a vault being read.
                if (await functions.mounted(files)) return null
                return new HostError('away', `${link.label} was started again under this window: what the window had open there is gone`)
            } catch (error) {
                return asHostError(error, 'the files', link.asker)
            } finally {
                setTimeout(() => (checking = null), 0)
            }
        })())

    const guarded = async <T>(call: () => Promise<T>): Promise<T> => {
        try {
            return await call()
        } catch (error) {
            if (error instanceof Error && ORDINARY.test(error.message)) throw error
            const why = await diagnose()
            if (!why) throw error
            become({ status: why.outcome === 'away' ? 'away' : 'refused', detail: why.message })
            if (why.outcome === 'refused') options.refused?.(why.message)
            throw why
        }
    }

    /**
     * A save, whole or not at all. The daemon's client overwrites a file
     * in place and then trims it: a daemon that dies between the two
     * leaves the new text with the old one's tail, which the next start
     * (on either host: the folder is the same) would show as the note. So
     * a note is written to a hidden file beside it and renamed over it,
     * which is one step on the daemon's disk. Hidden, so the vault's index
     * and the file tree pass over it for the moment it exists.
     *
     * TODO: the note's own mode is not carried to the new file (a note
     * made executable loses that at its next save).
     */
    const saveWhole = async (path: string, data: string): Promise<void> => {
        const cut = path.lastIndexOf('/')
        const nonce = Math.random().toString(36).slice(2, 10)
        const beside = `${path.slice(0, cut + 1)}.${path.slice(cut + 1)}.${nonce}.tmp`
        try {
            await files.writeFile(beside, data)
            await files.rename(beside, path)
        } catch (error) {
            // Nothing half done is left where the note is; the stray
            // file, if it was made, goes if the daemon still answers.
            await files.unlink(beside).catch(() => {})
            throw error
        }
    }

    // Every method of the filesystem through the guard. `watch` is a
    // stream, not a call: it ends when the daemon goes.
    const fs = new Proxy({} as VfsInterface, {
        get(_target, name: string) {
            const member = (files as unknown as Record<string, unknown>)[name]
            if (name === 'writeFile') return (path: string, data: string) => guarded(() => saveWhole(path, data))
            if (typeof member !== 'function' || name === 'watch') return typeof member === 'function' ? member.bind(files) : member
            return (...args: unknown[]) => guarded(() => (member as (...a: unknown[]) => Promise<unknown>).apply(files, args))
        },
        has: (_target, name: string) => name in files,
    })

    /** A grant the daemon gave and now refuses: remembered, and thrown on. */
    const revoked = (failure: HostError): HostError => {
        if (failure.outcome === 'refused') options.refused?.(failure.message)
        return failure
    }

    // ==========================================================================
    // Terminals: a grant at the first block, a session per block
    // ==========================================================================

    // The shell starts where the daemon starts it (its user's home): the
    // daemon's interface has no working directory, and typing a `cd` into
    // an unjailed shell on a folder's name is not something to do for the
    // person (a `cwd` in the request, shown at consent, is next.md's).
    const terminal: TerminalHost = {
        async open({ cols, rows }) {
            const token = await grant('terminal')
            try {
                return await functions.shell(token, { cols, rows })
            } catch (error) {
                // The token was no good (revoked since): the next block
                // asks, and the revocation is remembered.
                forget('terminal')
                throw revoked(asHostError(error, 'a terminal', link.asker))
            }
        },
    }

    // ==========================================================================
    // The model: a grant at the first prose action
    // ==========================================================================

    // The web client's `Inference` opens one session and keeps it. A
    // session whose grant was revoked answers nothing for ever, so a
    // failed answer drops it: the next action opens a new one, on a grant
    // asked for again.
    let model: Inference | null = null
    const inference: Inference = {
        async *complete(request, completion) {
            const current = (model ??= functions.model(() => grant('model')))
            try {
                yield* current.complete(request, completion)
            } catch (error) {
                if (completion?.signal?.aborted) throw error
                // The provider's own error: the model failed this once.
                // The session and its grant are good; nothing is asked
                // again, nothing is remembered.
                if (error instanceof Failed) throw new Error(`The model failed: ${error.message}`)
                if (model === current) model = null
                forget('model')
                // A prompt declined just now comes as the link's own
                // error; the daemon refusing a session it had granted is
                // a revocation.
                if (error instanceof HostError) throw error
                throw revoked(asHostError(error, 'a model', link.asker))
            }
        },
    }

    return {
        label: link.label,
        // (Which daemon, when the link proved it: a page's pin.)
        detail: `Notes in ${root} there${link.proved?.() ? ` (the daemon ${link.proved()})` : ''}${options.terminals === false ? '' : '; a terminal starts in its home folder'}`,
        fs,
        terminal: options.terminals === false ? undefined : terminal,
        noTerminal: options.terminals === false ? options.noTerminals : undefined,
        inference,
        state: () => state,
        subscribe(listener) {
            listeners.add(listener)
            return () => void listeners.delete(listener)
        },
        actions: () => options.actions?.() ?? [],
    }
}
