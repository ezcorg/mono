import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { covers } from '@joinezco/vault'
import { settingsOf } from '../settings'
import { shareOf, viewOf } from './share'
import type { LiveStorage } from './live'
import type { LivePort } from './sync-plugin'

// ==============================================================================
// Suggestions as a workspace, and the others' carets
// ==============================================================================
//
// A commenter's change is held beside the document (sync-plugin.ts). Here it
// is shown in the note, as a workspace (§5's Apply and Discard): what it
// deletes struck through, what it inserts tinted after it, and, for a
// contributor, a small bar with Accept and Reject, reached from the text by
// ↓ (↑ goes back, ←/→ between the buttons, Enter presses). Accept makes a
// contributor's change depending on the suggestion (its author stays the
// suggester); Reject drops it here. A commenter sees their own suggestions
// marked pending until a contributor's change takes them.
//
// Presence: each peer's caret, a thin bar in its writer's hue with a name
// tag, sent on the live channel as a small message when the selection moves
// (at most every 100 ms), dropped when the peer goes or falls silent.

const suggestionsKey = new PluginKey<DecorationSet>('liveSuggestions')
const presenceKey = new PluginKey<DecorationSet>('livePresence')

/** What a suggestion changes: the range of the note it replaces, and with what. */
function suggestionRange(state: EditorState, suggested: EditorState['doc']): { from: number; to: number; inserted: string } | null {
    const start = state.doc.content.findDiffStart(suggested.content)
    if (start == null) return null
    let { a: endA, b: endB } = state.doc.content.findDiffEnd(suggested.content)!
    const overlap = start - Math.min(endA, endB)
    if (overlap > 0) {
        endA += overlap
        endB += overlap
    }
    return { from: start, to: endA, inserted: suggested.textBetween(start, endB, '\n') }
}

function button(label: string, onPress: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ezco-mde-suggestion-button'
    b.textContent = label
    b.addEventListener('mousedown', (event) => event.preventDefault())
    b.addEventListener('click', onPress)
    return b
}

/** The bar under a suggestion: who suggested it, Accept, Reject. */
function bar(view: EditorView, storage: LiveStorage, hash: string, author: string, canAccept: boolean): HTMLElement {
    const dom = document.createElement('span')
    dom.className = 'ezco-mde-suggestion-bar'
    dom.dataset.suggestion = hash
    dom.contentEditable = 'false'
    const who = document.createElement('span')
    who.className = 'ezco-mde-suggestion-who'
    who.textContent = canAccept ? `Suggested by ${storage.nameOf(author)}` : `Suggested by ${storage.nameOf(author)} · pending`
    dom.append(who)
    if (canAccept) {
        const accept = button('Accept', () => {
            storage.session?.acceptSuggestion(hash)
            view.focus()
        })
        accept.classList.add('is-accept')
        const reject = button('Reject', () => {
            storage.session?.rejectSuggestion(hash)
            view.focus()
        })
        dom.append(accept, reject)
        dom.addEventListener('keydown', (event) => {
            const buttons = [accept, reject]
            const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault()
                buttons[(at + 1) % 2].focus()
            } else if (event.key === 'ArrowUp' || event.key === 'Escape') {
                event.preventDefault()
                view.focus()
            }
        })
    }
    return dom
}

export function suggestionsPlugin(editor: Editor, storage: LiveStorage): Plugin {
    const decorate = (state: EditorState): DecorationSet => {
        const session = storage.session
        if (!session) return DecorationSet.empty
        const share = shareOf(editor)?.state?.share
        const canAccept = !share || covers(share.role, 'contribute')
        const decorations: Decoration[] = []
        for (const suggestion of session.suggestions()) {
            if (suggestion.dropped || !suggestion.author) continue
            const suggested = session.suggested(suggestion.hash)
            if (!suggested) continue
            const range = suggestionRange(state, suggested)
            if (!range) continue
            const key = keyOfAuthor(suggestion.author)
            if (range.to > range.from) decorations.push(Decoration.inline(range.from, range.to, { class: 'ezco-mde-suggestion-del', 'data-suggestion': suggestion.hash }))
            decorations.push(Decoration.widget(range.to, () => {
                const ins = document.createElement('span')
                ins.className = 'ezco-mde-suggestion-ins'
                ins.dataset.suggestion = suggestion.hash
                ins.textContent = range.inserted
                return ins
            }, { side: 1, key: `ins-${suggestion.hash}` }))
            decorations.push(Decoration.widget(range.to, (view) => bar(view, storage, suggestion.hash, key, canAccept), { side: 2, key: `bar-${suggestion.hash}-${canAccept}`, stopEvent: () => true, ignoreSelection: true }))
        }
        // A commenter's own suggestions, in their own note: pending.
        if (share && !canAccept) {
            const pending = session.pendingOwn()
            if (pending.size > 0) {
                for (const run of session.authorsBetween(0, state.doc.content.size)) {
                    if (pending.has(run.hash)) decorations.push(Decoration.inline(run.from, run.to, { class: 'ezco-mde-suggestion-pending' }))
                }
            }
        }
        return DecorationSet.create(state.doc, decorations)
    }
    return new Plugin<DecorationSet>({
        key: suggestionsKey,
        state: {
            init: () => DecorationSet.empty,
            apply: (tr, set, _old, state) => (tr.getMeta(suggestionsKey) ? decorate(state) : tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
        },
        props: {
            decorations: (state) => suggestionsKey.getState(state),
            handleKeyDown: (view, event) => {
                // ↓ at the end of the block a suggestion stands in: its bar.
                if (event.key !== 'ArrowDown' || !view.endOfTextblock('down')) return false
                const { $head } = view.state.selection
                const end = $head.end()
                const bars = [...view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-bar')]
                const here = bars.find((dom) => {
                    const pos = view.posAtDOM(dom, 0)
                    return pos >= $head.start() && pos <= end
                })
                const first = here?.querySelector('button')
                if (!first) return false
                event.preventDefault()
                first.focus()
                return true
            },
        },
    })
}

/** Redraw the suggestions (a session update: one held, one accepted). */
export function redrawSuggestions(view: EditorView): void {
    view.dispatch(view.state.tr.setMeta(suggestionsKey, true))
}

const keyOfAuthor = (author: string) => {
    const bytes = new Uint8Array((author.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// ------------------------------------------------------------------------------
// Presence
// ------------------------------------------------------------------------------

interface Caret {
    key: string
    name: string
    hue: number
    cursor: string
    port: LivePort
    seen: number
}

export interface Presence {
    plugin: Plugin
    /** A peer's presence message. */
    receive(body: Record<string, unknown>, from: LivePort): void
    /** The session's peers changed: carets of those gone are dropped. */
    prune(): void
    /** This replica's selection, sent (throttled). */
    send(): void
    carets(): Caret[]
}

export function presence(editor: Editor, storage: LiveStorage, hueOf: (key: string) => number): Presence {
    const carets = new Map<string, Caret>()
    let last = 0
    let pending: ReturnType<typeof setTimeout> | null = null
    let sentCursor: string | null = null
    const enabled = () => settingsOf(editor)?.get('live.presence') !== false && storage.presenceAllowed()

    const decorate = (state: EditorState): DecorationSet => {
        const session = storage.session
        if (!session || !enabled()) return DecorationSet.empty
        const decorations: Decoration[] = []
        for (const caret of carets.values()) {
            const pos = session.positionOf(caret.cursor)
            if (pos === null || pos > state.doc.content.size) continue
            const at = TextSelection.near(state.doc.resolve(pos)).head
            decorations.push(Decoration.widget(at, () => {
                const dom = document.createElement('span')
                dom.className = 'ezco-mde-presence'
                dom.dataset.authorHue = String(caret.hue)
                dom.dataset.author = caret.key
                const tag = document.createElement('span')
                tag.className = 'ezco-mde-presence-name'
                tag.textContent = caret.name
                dom.append(tag)
                return dom
            }, { side: 1, key: `presence-${caret.key}-${caret.name}`, ignoreSelection: true }))
        }
        return DecorationSet.create(state.doc, decorations)
    }

    const redraw = () => {
        viewOf(editor)?.dispatch(editor.state.tr.setMeta(presenceKey, true))
    }

    const send = () => {
        const session = storage.session
        const share = shareOf(editor)?.state?.share
        if (!session || !share || !enabled()) return
        const now = Date.now()
        // The caret as it is when the message goes, not when it was asked for.
        const go = () => {
            pending = null
            const cursor = storage.session?.cursorAt(editor.state.selection.head)
            if (!cursor || cursor === sentCursor) return
            last = Date.now()
            sentCursor = cursor
            session.sendEphemeral({ t: 'presence', key: share.device.id, name: storage.nameOf(share.device.id) === 'You' ? shortName(share) : storage.nameOf(share.device.id), cursor })
        }
        if (now - last >= 100) go()
        else if (!pending) pending = setTimeout(go, 100 - (now - last))
    }

    // This replica's caret again every 10 s, so an idle peer's stays; and
    // carets of peers silent for half a minute go.
    const heartbeat = setInterval(() => {
        sentCursor = null
        send()
    }, 10_000)
    const sweep = setInterval(() => {
        const cutoff = Date.now() - 30_000
        let gone = false
        for (const [key, caret] of carets) if (caret.seen < cutoff) gone = carets.delete(key) || gone
        if (gone) redraw()
    }, 5000)

    const plugin = new Plugin<DecorationSet>({
        key: presenceKey,
        state: {
            init: () => DecorationSet.empty,
            apply: (tr, set, _old, state) => (tr.getMeta(presenceKey) || tr.docChanged ? decorate(state) : set),
        },
        props: { decorations: (state) => presenceKey.getState(state) },
        view: () => ({
            update: (view, previous) => {
                if (!previous.selection.eq(view.state.selection) || previous.doc !== view.state.doc) send()
            },
            destroy: () => {
                clearInterval(sweep)
                clearInterval(heartbeat)
                if (pending) clearTimeout(pending)
            },
        }),
    })

    return {
        plugin,
        receive(body, from) {
            // A peer leaving says so (a `MessagePort`'s close is not heard in
            // every browser): its caret goes.
            if (body.t === 'bye') {
                for (const [key, caret] of carets) if (caret.port === from) carets.delete(key)
                redraw()
                return
            }
            if (body.t !== 'presence' || typeof body.key !== 'string' || typeof body.cursor !== 'string') return
            // The key a caret names must be the one the transport proved at
            // the other end of its connection, where there is one.
            const proven = (from as { remote?: string }).remote
            if (proven !== undefined && proven !== body.key) return
            const share = shareOf(editor)?.state?.share
            // Only a holder's: a caret naming a key with no grant is not drawn.
            if (share && !share.auth.roleOf(body.key)) return
            carets.set(body.key, { key: body.key, name: String(body.name ?? body.key.slice(0, 8)).slice(0, 40), hue: hueOf(body.key), cursor: body.cursor, port: from, seen: Date.now() })
            redraw()
        },
        prune() {
            const peers = new Set(storage.session?.peers() ?? [])
            let gone = false
            for (const [key, caret] of carets) if (!peers.has(caret.port)) gone = carets.delete(key) || gone
            if (gone) redraw()
        },
        send,
        carets: () => [...carets.values()],
    }
}

/** What this device is called to the others: its grant's name, else its key's start. */
function shortName(share: { device: { id: string }; auth: { all(): { kind: string; subject?: string; name?: string }[] } }): string {
    const named = share.auth.all().find((record) => record.kind === 'grant' && record.subject === share.device.id && record.name)
    return named?.name ?? share.device.id.slice(0, 8)
}
