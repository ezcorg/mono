// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, type Editor } from '@tiptap/core'
import { covers, type Role } from '@joinezco/vault'
import { settingsOf } from '../settings'
import { ContextMenu, isItem, type ContextMenuEntry } from '../ui/context-menu'
import { menuPopover, type Popover } from '../ui/popover'
import { placeAtChromeEnd } from '../ui/chrome-end'
import { shareOf, viewOf } from './share'
import { persistenceOf } from '../extensions/filesystem'
import { hueOf, liveOf, shortKey } from './live'
import { suggestionGroups } from './workspace'

// ==============================================================================
// Who is here, and how the note is synced: a small part of the toolbar
// ==============================================================================
//
// At the toolbar's right end (ui/chrome-end.ts; without a toolbar, quiet in
// the note's top right corner), shown only while a share is open or the note
// is live (or always, when the host asks with `share.status`): up to three
// of the others as 20px circles with their initials in their writer's hue
// (their name and role in the `title`), "+N" past three, and a dot for the
// state (synced, syncing, waiting for a peer, a provenance problem). A press
// or Enter opens the detail in the context menu's surface: who, with their
// role and when they were last heard from; what is shared and what this
// holder may do; the sync state in words (the line that used to stand at
// the note's foot); the provenance warning; and "Edit live" or "Stop
// editing live", "Show who wrote what". No change hash anywhere: there is
// no history to look one up in.

/** How long ago, quietly: no second-by-second count. */
export function ago(ms: number): string {
    const minutes = Math.floor(ms / 60_000)
    if (minutes < 1) return 'just now'
    if (minutes < 2) return 'a minute ago'
    if (minutes < 60) return `${minutes} min ago`
    const hours = Math.floor(minutes / 60)
    return hours < 2 ? 'an hour ago' : `${hours} h ago`
}

/** The sync state in words: with whom and when, and the live state; null
 *  when nothing is shared or live (and the host does not ask for it). */
export function syncText(editor: Editor, now = Date.now()): string | null {
    const share = shareOf(editor)
    const live = liveOf(editor)
    const state = share?.state
    if (!state && !share?.options?.status && !live?.live) return null
    const parts: string[] = []
    if (state) {
        // Live, the people in the live note's connections (a peer syncs the
        // share with the host alone, yet three may be in the note).
        const peers = live?.live ? Math.max(live.people().length, share!.peers()) : share!.peers()
        if (peers === 0) parts.push('waiting for a peer')
        else {
            let synced = `synced with ${peers} peer${peers === 1 ? '' : 's'}`
            if (state.lastSync) synced += ` · ${ago(now - state.lastSync)}`
            parts.push(synced)
        }
    } else if (share?.options) {
        parts.push('not shared')
    }
    // Opened to read or comment, not live: nothing typed here is written.
    if (state && share!.mayWrite() === false && !live?.live) parts.push(covers(state.share.role, 'comment') ? 'comment only' : 'read only')
    // Honest about where the others are: connected, but left the note
    // for another file (`away`); or this editor left the live note.
    const elsewhere = live?.live ? live.people().filter((person) => person.away).length : 0
    if (elsewhere) parts.push(`${elsewhere === 1 ? '1 peer' : `${elsewhere} peers`} elsewhere in the share`)
    if (!live?.live && live?.suspended()) parts.push('away from the live note')
    // A joiner's live start that ended without the note (live.ts,
    // `giveUp`): not live, and why, in plain words; what is typed is the
    // note's as when not live (saved, if this holder may edit).
    if (state && !live?.live && live?.notLive) {
        const saved = share!.mayWrite() === false ? '' : '; your edits are saved'
        parts.push(live.notLive.why === 'other-link' ? `not live: the sharer is live on this note by another link${saved}` : `not live: no answer from the sharer${saved}`)
    }
    // A joiner while the sharer is not on the note: the sharer's replica is
    // what carries the note between its shares (a bridge, m5), so anyone
    // holding it by another of the sharer's links sees these edits only
    // when the sharer is back.
    if (state && live?.live && live.session?.ready && live.bridgedHeard && state.share.metadata.creator !== state.share.device.id) {
        const creator = state.share.metadata.creator
        if (!live.people().some((person) => person.key === creator && !person.away)) parts.push('sharer away: others with this note by another link see your edits when the sharer is back')
    }
    // A joiner's keys held for a document slow to come (`liveByDefault`):
    // said, not left under "synced … live" in silence.
    if (live?.live && live.waitingForNote && !live.session?.ready) parts.push(`waiting for the note from ${live.nameOf(live.waitingForNote)}…`)
    if (live?.live && live.session) {
        const session = live.session
        const waiting = session.waiting()
        // Suggestions as shown: a stretch of one suggester's work is one.
        const pending = viewOf(editor) ? suggestionGroups(session, editor.state.doc).length : 0
        if (waiting > 0) parts.push(`live · ${waiting} change${waiting === 1 ? '' : 's'} waiting`)
        else if (pending > 0) parts.push(`live · ${pending} suggestion${pending === 1 ? '' : 's'} pending`)
        else if (!live.provenance) parts.push('live · verified')
        else parts.push('live')
        if (live.readOnly()) parts.push('read only')
    }
    return parts.join(' · ')
}

/** The other shares open in this editor than the current one, in words:
 *  `Also shared: test.md · 1 peer · live, away` (its note left live). */
export function otherSharesText(editor: Editor): string[] {
    const share = shareOf(editor)
    const current = share?.state
    const away = new Set(liveOf(editor)?.awayFrom?.().map((slot) => slot.share) ?? [])
    return (share?.shares?.() ?? [])
        .filter((state) => state !== current)
        .map((state) => {
            const peers = new Set([...(state.replication?.sessions ?? [])].map((session) => session.remote).filter(Boolean)).size
            const parts = [`Also shared: ${state.share.metadata.entry}`, peers ? `${peers} peer${peers === 1 ? '' : 's'}` : 'waiting for a peer']
            if (away.has(state.share.id)) parts.push('live, away')
            const bridge = liveOf(editor)?.bridges?.().find((each) => each.share === state.share.id)
            if (bridge) parts.push(`live, bridged${bridge.peers ? '' : ' (nobody there yet)'}`)
            // The note shown is in this share too, live on the other one
            // only (\`live.bridge\` off).
            else {
                const note = persistenceOf(editor)?.options.filepath
                if (liveOf(editor)?.live && note && state.share.covers(note) && state.share.secretFor('admin')) parts.push('live with this link only: the other link’s people are not live with you (setting live.bridge)')
            }
            return parts.join(' · ')
        })
}

/** The provenance warning, when a change was refused. */
export function provenanceText(editor: Editor): string | null {
    const provenance = liveOf(editor)?.provenance
    if (!liveOf(editor)?.live || !provenance) return null
    const who = shortKey(provenance.author)
    return provenance.why === 'read' ? `a change by ${who} who may not edit was refused` : provenance.why === 'grant' ? `provenance broken: a change by ${who} under another’s grant` : `provenance broken: a change by ${who} without a grant`
}

/** Everything in words (the component's `title`, a host's status line). */
export function statusText(editor: Editor, now = Date.now()): string | null {
    const sync = syncText(editor, now)
    if (sync === null) return null
    const provenance = provenanceText(editor)
    return provenance ? `${sync} · ${provenance}` : sync
}

/** The state the dot shows. */
export type LiveState = 'synced' | 'syncing' | 'waiting' | 'problem' | 'idle'

export function liveState(editor: Editor): LiveState | null {
    if (syncText(editor) === null) return null
    if (provenanceText(editor)) return 'problem'
    const share = shareOf(editor)
    const live = liveOf(editor)
    // Shown by the host's wish (`share.status`) with nothing shared: neutral.
    if (!share?.state && !live?.live) return 'idle'
    const peers = Math.max(share?.peers() ?? 0, live?.session?.livePeers().length ?? 0)
    if (share?.state && peers === 0) return 'waiting'
    if (live?.live && live.session && (!live.session.ready || live.session.waiting() > 0)) return 'syncing'
    if (share?.state && !share.state.lastSync && !live?.live) return 'syncing'
    return 'synced'
}

/** One of the others: their key, name, role and hue, and when last heard. */
export interface Peer {
    key: string
    name: string
    role: Role | null
    seen: number | null
    hue: number
    /** In this note now: live on it with this editor (not away in another
     *  file), or, while nobody here is live, a holder syncing the share
     *  this note belongs to. Else elsewhere in the share. */
    here: boolean
}

/** The others this note is shared with now (the live peers and the
 *  replicas syncing the share), most recently heard first. */
export function peersOf(editor: Editor): Peer[] {
    const share = shareOf(editor)
    const live = liveOf(editor)
    const s = share?.state?.share
    const me = s?.device.id ?? shareOf(editor)?.options?.device.id
    const seen = new Map<string, number | null>()
    // Who is in this note (5b): live, those live on it and not away in
    // another file; not live, the share's holders while this note is one of
    // the share's (and this editor has not just left a live note for it).
    const here = new Set<string>()
    const isLive = !!live?.live
    for (const person of live?.people() ?? []) {
        seen.set(person.key, Math.max(seen.get(person.key) ?? 0, person.seen ?? 0) || null)
        if (isLive && !person.away) here.add(person.key)
    }
    const plainHere = !isLive && !live?.suspended() && live?.mayGoLive() !== false
    for (const session of share?.state?.replication?.sessions ?? []) {
        if (!session.remote) continue
        seen.set(session.remote, Math.max(seen.get(session.remote) ?? 0, share?.state?.lastSync ?? 0) || null)
        if (plainHere) here.add(session.remote)
    }
    if (me) seen.delete(me)
    return [...seen]
        .map(([key, at]) => ({ key, name: live?.nameOf(key) ?? shortKey(key), role: s?.auth.roleOf(key) ?? null, seen: at, hue: hueOf(key), here: here.has(key) }))
        .sort((a, b) => Number(b.here) - Number(a.here) || (b.seen ?? 0) - (a.seen ?? 0) || a.key.localeCompare(b.key))
}

/** A name's initials: the first letters of two words, else its first two. */
export function initials(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean)
    return words.length > 1 ? (words[0][0] + words[1][0]).toUpperCase() : name.slice(0, 2)
}

const ROLE: Record<Role, string> = { admin: 'owner', contribute: 'can edit', comment: 'can comment', read: 'can read' }
const YOU: Record<Role, string> = { admin: 'yours', contribute: 'you can edit', comment: 'you can comment', read: 'you can read' }
const SCOPE: Record<string, string> = { note: 'This note', linked: 'This note and the notes it links to', all: 'The whole vault' }

/** At most this many of the others drawn; the rest a "+N". */
const SHOWN = 3

function avatar(peer: Peer): HTMLElement {
    const dot = document.createElement('span')
    dot.className = 'ezco-mde-live-avatar'
    dot.dataset.authorHue = String(peer.hue)
    dot.dataset.author = peer.key
    dot.textContent = initials(peer.name)
    dot.title = peer.role ? `${peer.name} · ${ROLE[peer.role]}` : peer.name
    return dot
}

/** The detail: who, what is shared, the state in words, then the actions. */
function openPane(editor: Editor, anchor: HTMLElement, onClose: (chosen: boolean) => void): Popover {
    const live = liveOf(editor)
    const share = shareOf(editor)?.state?.share
    const info = document.createElement('div')
    info.className = 'ezco-mde-live-pane-info'
    if (share) {
        const head = document.createElement('div')
        head.className = 'ezco-mde-live-pane-head'
        head.textContent = `${SCOPE[share.metadata.scope] ?? share.metadata.scope} · ${YOU[share.role ?? 'read']}`
        info.append(head)
    }
    const peers = peersOf(editor)
    for (const peer of peers) {
        const row = document.createElement('div')
        row.className = 'ezco-mde-live-person'
        const name = document.createElement('span')
        name.className = 'ezco-mde-live-person-name'
        name.textContent = peer.name
        const detail = document.createElement('span')
        detail.className = 'ezco-mde-live-person-detail'
        detail.textContent = [peer.role ? ROLE[peer.role] : null, peer.here ? (peer.seen ? ago(Date.now() - peer.seen) : null) : 'elsewhere in the share'].filter(Boolean).join(' · ')
        if (!peer.here) row.classList.add('is-elsewhere')
        row.append(avatar(peer), name, detail)
        info.append(row)
    }
    const sync = document.createElement('div')
    sync.className = 'ezco-mde-live-pane-sync'
    sync.textContent = syncText(editor) ?? ''
    info.append(sync)
    // The other shares open here (a share per note): a line each, so the
    // person sees that sharing test.md did not end sharing.md's.
    for (const line of otherSharesText(editor)) {
        const other = document.createElement('div')
        other.className = 'ezco-mde-live-pane-other'
        other.textContent = line
        info.append(other)
    }
    const provenance = provenanceText(editor)
    if (provenance) {
        const warning = document.createElement('div')
        warning.className = 'ezco-mde-live-pane-warning'
        warning.setAttribute('role', 'alert')
        warning.textContent = provenance
        info.append(warning)
    }
    const settings = settingsOf(editor)
    const items: ContextMenuEntry[] = []
    if (live && (live.live || live.mayGoLive())) {
        items.push(
            live.live
                ? { label: 'Stop editing live', onSelect: () => void live.stop() }
                : { label: 'Edit live', onSelect: () => void live.start().catch((error) => console.warn('Edit live:', error)) },
        )
    }
    if (live) {
        if (settings) items.push({ label: 'Show who wrote what', checked: !!settings.get('live.showAuthors'), onSelect: () => void settings.set('live.showAuthors', !settings.get('live.showAuthors')) })
    }
    let popup: Popover | null = null
    let chosen = false
    const close = () => popup?.hide()
    const menu = new ContextMenu({
        className: 'ezco-mde-live-pane',
        items: items.map((item) => (isItem(item) ? { ...item, onSelect: () => { chosen = true; close(); item.onSelect?.() } } : item)),
        onClose: close,
    })
    menu.dom.prepend(info)
    if (items.length) {
        const line = document.createElement('div')
        line.className = 'ezco-mde-context-menu-separator'
        line.setAttribute('role', 'separator')
        info.after(line)
    }
    popup = menuPopover(anchor, menu, { placement: 'bottom-end', flip: ['top-end', 'bottom-start', 'top-start'], onHide: () => onClose(chosen) })
    return popup
}

export const SyncStatus = Extension.create({
    name: 'syncStatus',

    onCreate() {
        const editor = this.editor
        // One button: the others' circles, "+N", the state's dot.
        const dom = document.createElement('button')
        dom.type = 'button'
        dom.className = 'ezco-mde-live-status'
        dom.setAttribute('aria-haspopup', 'menu')
        dom.setAttribute('aria-expanded', 'false')
        dom.hidden = true
        let pane: Popover | null = null
        // Pressed: the detail (a press while it is open closes it).
        dom.addEventListener('mousedown', (event) => event.preventDefault())
        dom.addEventListener('click', () => {
            if (pane) {
                pane.hide()
                return
            }
            dom.setAttribute('aria-expanded', 'true')
            // Put away, the focus goes back to the button; an action chosen,
            // to the note.
            pane = openPane(editor, dom, (chosen) => {
                pane = null
                dom.setAttribute('aria-expanded', 'false')
                if (editor.isDestroyed) return
                if (chosen) editor.commands.focus()
                else if (dom.isConnected) dom.focus()
            })
        })
        let drawn = ''
        const draw = () => {
            if (!viewOf(editor)) return
            placeAtChromeEnd(editor, dom, 0)
            const state = liveState(editor)
            dom.hidden = state === null
            if (state === null) return
            // Circles for those in this note only; the others are in the
            // detail, "elsewhere in the share".
            const peers = peersOf(editor).filter((peer) => peer.here)
            const text = statusText(editor) ?? ''
            const key = JSON.stringify([state, text, peers.map((p) => [p.key, p.name, p.role])])
            if (key === drawn) return
            drawn = key
            dom.dataset.state = state
            dom.title = text
            dom.setAttribute('aria-label', `Shared: ${text}`)
            const parts: HTMLElement[] = peers.slice(0, SHOWN).map(avatar)
            if (peers.length > SHOWN) {
                const more = document.createElement('span')
                more.className = 'ezco-mde-live-more'
                more.textContent = `+${peers.length - SHOWN}`
                more.title = peers.slice(SHOWN).map((p) => p.name).join(', ')
                parts.push(more)
            }
            const dot = document.createElement('span')
            dot.className = 'ezco-mde-live-dot'
            dot.dataset.state = state
            parts.push(dot)
            dom.replaceChildren(...parts)
        }
        // Drawn once a frame at most: a peer's change notifies several times.
        let soon = 0
        const drawSoon = () => {
            if (!soon) soon = requestAnimationFrame(() => {
                soon = 0
                draw()
            })
        }
        const unsubscribe = [shareOf(editor)?.subscribe(drawSoon), liveOf(editor)?.subscribe(drawSoon), settingsOf(editor)?.subscribe(drawSoon)]
        ;(this.storage as { stop?: () => void }).stop = () => {
            for (const off of unsubscribe) off?.()
            cancelAnimationFrame(soon)
            pane?.hide()
            dom.remove()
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
