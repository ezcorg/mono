import { Extension, type Editor } from '@tiptap/core'
import { shareOf, viewOf } from './share'
import { liveOf, shortKey } from './live'

// ==============================================================================
// The sync status line: one quiet line at the note's foot
// ==============================================================================
//
// Shown while a share is open in the editor (or always, when the host asks
// with `share.status`): nothing shows otherwise. It says who the note is
// synced with and when, or that it waits for a peer; in live mode, the
// heads the note is verified to, or that provenance is broken (a change by a
// key without a grant was refused). In the chrome's face at 13px, muted, so
// it reads as the editor's and not the note's.

/** How long ago, quietly: no second-by-second count. */
function ago(ms: number): string {
    const minutes = Math.floor(ms / 60_000)
    if (minutes < 1) return 'just now'
    if (minutes < 2) return 'a minute ago'
    if (minutes < 60) return `${minutes} min ago`
    const hours = Math.floor(minutes / 60)
    return hours < 2 ? 'an hour ago' : `${hours} h ago`
}

/** The status line's words for an editor's state now. */
export function statusText(editor: Editor, now = Date.now()): string | null {
    const share = shareOf(editor)
    const live = liveOf(editor)
    const state = share?.state
    if (!state && !share?.options?.status && !live?.live) return null
    const parts: string[] = []
    if (state) {
        const peers = share!.peers()
        if (peers === 0) parts.push('waiting for a peer')
        else {
            let synced = `synced with ${peers} peer${peers === 1 ? '' : 's'}`
            if (state.lastSync) synced += ` · ${ago(now - state.lastSync)}`
            parts.push(synced)
        }
    } else if (share?.options) {
        parts.push('not shared')
    }
    if (live?.live && live.session) {
        const session = live.session
        const waiting = session.waiting()
        const pending = session.suggestions().filter((s) => !s.dropped).length
        if (live.provenance) {
            const who = shortKey(live.provenance.author)
            parts.push(live.provenance.why === 'read' ? `a change by ${who} who may not edit was refused` : live.provenance.why === 'grant' ? `provenance broken: a change by ${who} under another’s grant` : `provenance broken: a change by ${who} without a grant`)
        } else if (waiting > 0) {
            parts.push(`live · ${waiting} change${waiting === 1 ? '' : 's'} waiting`)
        } else if (pending > 0) {
            parts.push(`live · ${pending} suggestion${pending === 1 ? '' : 's'} pending`)
        } else {
            parts.push(`live · verified to ${session.heads().map((head) => head.slice(0, 8)).join(', ')}`)
        }
        if (live.readOnly()) parts.push('read only')
    }
    return parts.join(' · ')
}

export const SyncStatus = Extension.create({
    name: 'syncStatus',

    onCreate() {
        const editor = this.editor
        const line = document.createElement('div')
        line.className = 'ezco-mde-sync-status'
        line.setAttribute('role', 'status')
        line.setAttribute('aria-live', 'polite')
        const draw = () => {
            const view = viewOf(editor)
            if (!view) return
            const text = statusText(editor)
            line.hidden = text === null
            if (text !== null && line.textContent !== text) line.textContent = text
            // At the note's foot, in the note's column (the body's host).
            const host = view.dom.parentElement
            if (host && line.parentElement !== host) host.append(line)
        }
        const unsubscribe = [shareOf(editor)?.subscribe(draw), liveOf(editor)?.subscribe(draw)]
        ;(this.storage as { stop?: () => void }).stop = () => {
            for (const off of unsubscribe) off?.()
            line.remove()
        }
        requestAnimationFrame(draw)
    },

    addStorage() {
        return {} as { stop?: () => void }
    },

    onDestroy() {
        ;(this.storage as { stop?: () => void }).stop?.()
    },
})
