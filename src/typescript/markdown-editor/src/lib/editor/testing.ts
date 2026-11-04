import { Extension, type Editor } from '@tiptap/core'
import { EditorView as CodeView } from '@codemirror/view'
import { currentFileField } from '@joinezco/codeblock'
import { persistenceOf } from './extensions/filesystem'
import { fenceFilesPending } from './live/fence-files'
import { liveOf } from './live/live'
import { shareOf } from './live/share'
import { settingsOf } from './settings'
import { loadedFrames } from './extensions/rich-embeds'
import { toolbarFieldFor } from './extensions/toolbar'

// ==============================================================================
// The editor's test surface: what a test waits on, read-only
// ==============================================================================
//
// The maintainer's rule (operator message m8): "Fixed sleeps seem like they
// should never be a thing. If there isn't an exposed state allowing the test
// to wait for the correct condition, the state should be exposed." A
// scenario (scenarios/, Playwright) or a vitest suite never sleeps for a
// change to reach the other side, a save to land or a caret to be drawn; it
// waits for the state that says so, read here:
//
//     editor.storage.testing.state()       // a plain, JSON-safe snapshot
//     await editor.storage.testing.whenIdle()
//
// `state()` is built from what the editor keeps already (the persistence,
// the save dot, the live session and its presence, the share, the link
// preview cache, the live writer of fence files): nothing is recorded for
// it, and nothing in it changes the editor. `busy` names whatever is still
// under way; `whenIdle()` resolves when nothing is: no file loading or held
// input, no code block reading its file, no save scheduled or being written, no typing waiting to become a
// live change, nothing being signed, verified or applied, no caret waiting
// to be sent, no share being joined, no preview being fetched, no fence's
// file waiting to be written.
//
// Two pages are in step when both are idle and hold the same changes
// (`live.changes`, the session's change count, applied and held, and the
// same `heads` once nothing is held): the scenarios' `settled(a, b)` in
// lib.mjs. A peer's leaving is seen in `live.people` (its key gone, or
// `away`), which the liveness window decides: a test shortens the window
// (the demo's `?timing=fast`, `LiveHostOptions`) rather than wait it out.
//
// Acting goes through real input, never through this object: it has no
// method that changes anything.

/** Why the editor is not idle: one word per thing under way. */
export type Busy = `host:${string}` | 'settings' | 'loading' | 'blocks' | 'comments' | 'held' | 'save' | 'live-typing' | 'live-work' | 'presence' | 'joining' | 'preview' | 'fence-files' | 'workspace'

export interface TestState {
    /** The open file and its writes. */
    file: {
        path: string | null
        /** A load replacing the document, or a switch to another file. */
        loading: boolean
        /** Input held (a file being made and opened, a joiner's note not
         *  ready): keys typed meanwhile are typed into what opens. */
        held: boolean
        /** Edits not yet written (the note's or the code view's). */
        unsaved: boolean
        /** A save scheduled (autosave's pause) or a write under way. */
        saving: boolean
        /** The file is shown as code (the settings file, a script). */
        code: boolean
        /** The version the file was loaded or last saved as. */
        version: string | null
    }
    /** The note's code blocks, and those still reading their file. */
    blocks: { total: number; loading: number }
    /** The save dot as drawn: its state (`saved`, `dirty`, `saving`) and
     *  title, or null when it is hidden. */
    save: { state: string | null; title: string | null } | null
    /** The live status's words (its `title`), or null when hidden. */
    status: string | null
    /** The live session, or null without live mode. */
    live: {
        /** A session runs on the open note. */
        on: boolean
        /** Live on a note this editor has left for another file. */
        suspended: boolean
        docId: string | null
        /** The note is shown (false while a joiner waits for it). */
        ready: boolean
        readOnly: boolean
        /** This replica writes the note's file. */
        owner: boolean
        /** Edits typed and not yet a change (the flush pause). */
        pending: number
        /** Changes being signed, verified or applied. */
        working: boolean
        /** A peer's changes held for their author's grant or their
         *  dependencies. */
        waiting: number
        /** Changes this replica holds: applied, and kept as suggestions. */
        changes: number
        heads: string[]
        /** When the last change was made here (ms since the epoch), or 0. */
        lastFlush: number
        /** Heartbeats since the session started (a window waited for is
         *  a heartbeat counted, not a sleep). */
        beats: number
        /** The live peers connected now: their key, when last heard from,
         *  and whether they left the note for another file. */
        people: { key: string; seen: number | null; away: boolean }[]
        /** The others' carets: known (by key and name) and drawn in the
         *  note now. */
        carets: { key: string; name: string }[]
        /** The others' carets drawn in the note now: whose, and where (a
         *  document position). */
        drawnCarets: { key: string; pos: number | null }[]
        /** This replica's caret waits to be sent (presence's throttle). */
        presencePending: boolean
        /** Suggestions held (not dropped) and drawn as bars in the note. */
        suggestions: { held: number; drawn: number }
        /** Changes refused, as the status counts them. */
        refused: number
    } | null
    /** The editor's toolbar (the title bar's field in the demo): what the
     *  field says, the text its list was last drawn for (`answered`; the
     *  list answers what is typed when it equals `query` and nothing is
     *  `searching`), and the status line it shows ("Joining…", a vault
     *  command's words), or null. */
    toolbar: { query: string; answered: string | null; searching: boolean; status: string | null } | null
    /** The link popover's preview: the URL it shows and whether one is
     *  coming (its rest, or a fetch), or null without a popover open. */
    popover: { input: string; previewFor: string | null; previewPending: boolean } | null
    /** Players (embeds) in the note: drawn, loaded (pressed: a frame
     *  in), and those frames whose page has loaded. Images: drawn, and
     *  still loading. Not part of `busy` (a provider's page may never
     *  come back offline): wait on them where a step needs them. */
    media: { players: number; playing: number; framesLoaded: number; images: number; imagesLoading: number }
    /** The share open here, or null. */
    share: { id: string; role: string | null; peers: number; joining: boolean } | null
    /** Link previews being fetched. */
    previews: number
    /** The workspace this editor is a pane of (src/lib/workspace), or null
     *  for an editor on its own: every pane's tabs, which is focused, the
     *  splits, and whether a handle is held. */
    workspace: WorkspaceTestState | null
    /** The open note's comments: how many threads, for which note they
     *  were last read, the threads open and the one looked at, the tags
     *  drawn and those unread. */
    comments: { threads: number; readFor: string | null; open: string[]; active: string | null; revealing: string | null; tags: number; unread: number } | null
    busy: Busy[]
}

/** A workspace as its panes' test surfaces read it. */
export interface WorkspaceTestState {
    /** The pane holding the focus (or last to), by its group's id. */
    focused: string | null
    groups: {
        id: string
        /** Its tabs in order; `active` the one shown. */
        tabs: { id: string; path: string | null; title: string; dirty: boolean; active: boolean }[]
        /** The file its editor has open (the shown tab's, once loaded). */
        file: string | null
        /** Its pane's box on the page, in px. */
        rect: { x: number; y: number; width: number; height: number }
    }[]
    /** The splits, outermost first: their direction and first share. */
    splits: { id: string; direction: 'row' | 'column'; fraction: number }[]
    /** A split's handle is being dragged. */
    resizing: boolean
    /** Tab switches (a file loading into a pane) not yet done. */
    switching: number
}

const workspaces = new WeakMap<Editor, () => WorkspaceTestState>()

/** Have `editor`'s test surface read its workspace's state (the
 *  workspace's own call, for each editor it makes). */
export function bindWorkspace(editor: Editor, read: () => WorkspaceTestState): void {
    workspaces.set(editor, read)
}

export interface Testing {
    state(): TestState
    /** Whether nothing is under way (`state().busy` is empty). */
    idle(): boolean
    /** Count the host's `work` (a vault indexing, say) as busy, named
     *  `host:<name>`, until it settles: the editor cannot see a host's
     *  work, and what it draws when that work lands (the comments panel
     *  once the vault's index is read) moves the note. Bookkeeping only:
     *  nothing in the editor changes. */
    track(name: string, work: Promise<unknown>): void
    /** Resolves when the editor is idle; rejects after `timeout` ms (10 s)
     *  naming what was still busy. Checked every 16 ms (a condition polled, not a time waited out). */
    whenIdle(options?: { timeout?: number }): Promise<void>
}

/** The editor's test surface (`editor.storage.testing`). */
export function testingOf(editor: Editor): Testing | undefined {
    return (editor.storage as unknown as Record<string, unknown>).testing as Testing | undefined
}

/** The parts of other modules' storage read here that their own types keep
 *  internal (each is optional: an editor without live mode has none). */
interface Internals {
    session?: {
        ready: boolean
        heads(): string[]
        waiting(): number
        pendingOps?(): number
        busy?(): boolean
        changeCount?(): number
        lastFlushAt?(): number
        beats?: number
        suggestions(): { dropped: boolean }[]
        rejected: unknown[]
    } | null
    presence?: { pending?(): boolean }
}

/** The editor's toolbar field (`toolbar.ts` keeps it per editor). */
function toolbarFieldOf(editor: Editor): HTMLInputElement | null {
    return (toolbarFieldFor as (editor: object) => HTMLInputElement | undefined)(editor) ?? null
}

/** The host's work tracked per editor (`Testing.track`). */
const hostWork = new WeakMap<Editor, Map<string, number>>()

/** Editors whose settings have been read (or failed to be): until then
 *  every reader choice is the default, and a test waits. */
const settingsRead = new WeakSet<Editor>()

function readState(editor: Editor): TestState {
    const busy: Busy[] = []
    const persistence = persistenceOf(editor)
    const live = liveOf(editor) as (ReturnType<typeof liveOf> & Internals) | undefined
    const share = shareOf(editor)
    const dom = (() => {
        try {
            return editor.isDestroyed ? null : editor.view.dom
        } catch {
            return null
        }
    })()
    // The chrome's indicators stand outside the editable (the host's title
    // bar, the chrome's end): looked for in the editor's own document.
    const root = dom?.ownerDocument ?? document

    if (settingsOf(editor) && !settingsRead.has(editor)) busy.push('settings')
    for (const [name, n] of hostWork.get(editor) ?? []) if (n > 0) busy.push(`host:${name}`)

    // The file.
    const loading = !!persistence && (persistence.loadingFile || persistence.switching > 0)
    if (loading) busy.push('loading')
    const held = !!persistence && persistence.heldKeys.length > 0
    if (held) busy.push('held')
    const unsaved = !!persistence?.unsaved()
    // Whether this editor writes its file at all now: a share read or
    // commented on writes nothing, nor does a live replica that is not the
    // file's writer; their unsaved edits are nobody's to wait for.
    const writes = !!persistence?.options.filepath && share?.mayWrite?.() !== false && (live?.live ? live.canSave() : true)
    const saving = !!persistence && (persistence.saving > 0 || persistence.saveTimeout !== null || persistence.codeSaveScheduled() || (writes && unsaved && persistence.autoSave()))
    if (saving) busy.push('save')

    // The code blocks: a block reading its file has not shown it yet (and
    // its text, when it comes, is forwarded into the note).
    const fences = dom ? [...dom.querySelectorAll<HTMLElement>('.cm-editor[data-fence]')] : []
    const blocksLoading = fences.filter((el) => !!CodeView.findFromDOM(el)?.state.field(currentFileField, false)?.loading).length
    if (blocksLoading > 0) busy.push('blocks')

    // The note's comments being read (they land beside the note and move it).
    if (((editor.storage as unknown as { comments?: { reading?: number } }).comments?.reading ?? 0) > 0) busy.push('comments')

    const dot = root.querySelector<HTMLElement>('.ezco-mde-save-dot')
    const status = root.querySelector<HTMLElement>('.ezco-mde-live-status')

    // The live session.
    let liveState: TestState['live'] = null
    if (live) {
        const session = live.session ?? null
        const pending = session?.pendingOps?.() ?? 0
        if (pending > 0) busy.push('live-typing')
        const working = !!session?.busy?.()
        if (working) busy.push('live-work')
        const presencePending = !!live.presence?.pending?.()
        if (presencePending) busy.push('presence')
        if (fenceFilesPending(editor)) busy.push('fence-files')
        liveState = {
            on: !!session,
            suspended: live.suspended(),
            docId: live.docId,
            ready: !!session?.ready,
            readOnly: !!session && live.readOnly(),
            owner: !!session && live.owner(),
            pending,
            working,
            waiting: session?.waiting() ?? 0,
            changes: session?.changeCount?.() ?? 0,
            heads: session ? [...session.heads()].sort() : [],
            lastFlush: session?.lastFlushAt?.() ?? 0,
            beats: session?.beats ?? 0,
            people: live.people(),
            carets: live.carets(),
            drawnCarets: dom
                ? [...dom.querySelectorAll<HTMLElement>('.ezco-mde-presence')].map((el) => {
                      let pos: number | null = null
                      try {
                          pos = editor.view.posAtDOM(el, 0)
                      } catch {}
                      return { key: el.dataset.author ?? '', pos }
                  })
                : [],
            presencePending,
            suggestions: {
                held: session ? session.suggestions().filter((s) => !s.dropped).length : 0,
                drawn: dom ? dom.querySelectorAll('.ezco-mde-suggestion-controls').length : 0,
            },
            refused: session?.rejected.length ?? 0,
        }
    }

    // The share.
    let shareState: TestState['share'] = null
    const opened = share?.state?.share as { id?: string; role?: string | null } | undefined
    const joining = ((share as unknown as { opening?: number } | undefined)?.opening ?? 0) > 0
    if (joining) busy.push('joining')
    if (share && (opened || joining)) shareState = { id: opened?.id ?? '', role: opened?.role ?? null, peers: share.peers(), joining }

    // The toolbar, by its field.
    const field = toolbarFieldOf(editor)
    const panel = field?.closest<HTMLElement>('.cm-toolbar-panel') ?? null
    const toolbar = field
        ? {
              query: field.value,
              answered: panel?.dataset.answered ?? null,
              searching: panel?.dataset.searching === 'true',
              status: panel?.querySelector('.cm-search-status')?.textContent ?? null,
          }
        : null
    // The link popover shown, if any.
    const form = [...root.querySelectorAll<HTMLElement>('.ezco-mde-link-popover')].find((f) => f.getBoundingClientRect().height > 0)
    const popover = form
        ? { input: form.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')?.value ?? '', previewFor: form.dataset.previewFor ?? null, previewPending: form.dataset.previewPending === 'true' }
        : null
    // Players and images.
    const players = dom ? [...dom.querySelectorAll<HTMLElement>('.ezco-mde-player')] : []
    const frames = players.flatMap((p) => [...p.querySelectorAll('iframe')])
    const images = dom ? [...dom.querySelectorAll<HTMLImageElement>('.ezco-mde-image img')] : []
    const media = {
        players: players.length,
        playing: players.filter((p) => p.classList.contains('is-loaded')).length,
        framesLoaded: frames.filter((f) => loadedFrames.has(f)).length,
        images: images.length,
        imagesLoading: images.filter((img) => !img.complete).length,
    }

    // Link previews in flight.
    const cache = (editor.storage as unknown as { linkPreview?: { cache?: { pending?: number } | null } }).linkPreview?.cache
    const previews = cache?.pending ?? 0
    if (previews > 0) busy.push('preview')

    // The workspace this editor is a pane of: a tab switch under way (in any
    // pane) is busy, as a load is.
    const workspace = workspaces.get(editor)?.() ?? null
    if (workspace && workspace.switching > 0) busy.push('workspace')
    // Comments (comments.ts) and their tags (comment-gutter.ts).
    const c = (editor.storage as unknown as { comments?: { comments?: () => unknown[]; readFor?: () => string | null; revealing?: () => string | null; open?: () => string[]; active?: () => string | null } }).comments
    const tags = dom ? [...dom.querySelectorAll<HTMLElement>('.ezco-mde-comment-tag')] : []
    const comments = c?.comments
        ? { threads: c.comments().length, readFor: c.readFor?.() ?? null, open: c.open?.() ?? [], active: c.active?.() ?? null, revealing: c.revealing?.() ?? null, tags: tags.length, unread: tags.filter((t) => t.classList.contains('is-unread')).length }
        : null

    return {
        file: {
            path: persistence?.options.filepath ?? null,
            loading,
            held,
            unsaved,
            saving,
            code: !!persistence?.codeView,
            version: persistence?.version ?? null,
        },
        blocks: { total: fences.length, loading: blocksLoading },
        save: dot && !dot.hidden ? { state: dot.dataset.state ?? null, title: dot.getAttribute('title') } : null,
        status: status && !status.hidden ? status.getAttribute('title') : null,
        live: liveState,
        toolbar,
        popover,
        media,
        share: shareState,
        previews,
        workspace,
        comments,
        busy,
    }
}

export const Testing = Extension.create({
    name: 'testing',

    addStorage() {
        // The editor is not this hook's (Tiptap gives it to the later
        // ones): `onBeforeCreate` hands it over.
        let made: Editor | null = null
        const editor = () => made
        const testing: Testing & { bind(editor: Editor): void } = {
            bind: (e) => (made = e),
            track: (name, work) => {
                const ed = editor()
                if (!ed) return
                const counts = hostWork.get(ed) ?? new Map<string, number>()
                hostWork.set(ed, counts)
                counts.set(name, (counts.get(name) ?? 0) + 1)
                const done = () => counts.set(name, (counts.get(name) ?? 1) - 1)
                work.then(done, done)
            },
            state: () => readState(editor()!),
            idle: () => readState(editor()!).busy.length === 0,
            whenIdle: ({ timeout = 10_000 } = {}) =>
                new Promise<void>((resolve, reject) => {
                    const t0 = performance.now()
                    const check = () => {
                        const ed = editor()
                        if (!ed || ed.isDestroyed) return reject(new Error('the editor is gone'))
                        const { busy } = readState(ed)
                        if (!busy.length) return resolve()
                        if (performance.now() - t0 > timeout) return reject(new Error(`not idle within ${timeout} ms: ${busy.join(', ')}`))
                        setTimeout(check, 16)
                    }
                    check()
                }),
        }
        return testing
    },

    onBeforeCreate() {
        ;(this.storage as { bind(editor: Editor): void }).bind(this.editor)
    },

    onCreate() {
        const editor = this.editor
        const settings = settingsOf(editor)
        if (settings) void settings.ready.then(() => settingsRead.add(editor), () => settingsRead.add(editor))
    },
})
