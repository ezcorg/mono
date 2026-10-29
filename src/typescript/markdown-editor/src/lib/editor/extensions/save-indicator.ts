import { Extension } from '@tiptap/core'
import { settingsOf } from '../settings'
import { ContextMenu, isItem, type ContextMenuEntry } from '../ui/context-menu'
import { menuPopover, type Popover } from '../ui/popover'
import { placeAtChromeEnd } from '../ui/chrome-end'
import { persistenceOf } from './filesystem'

// ==============================================================================
// The save indicator: a dot at the chrome's end
// ==============================================================================
//
// Saved, unsaved, or being written, with whether autosave is on in its
// `title`; a press (or Enter) opens a small menu: "Save now" and the
// "Save as you type" switch (`files.autosave`, the reader's choice over the
// host's `fs.autoSave`). Quiet: shown while a share is open (where the
// chrome's end holds the live status too), while edits wait with autosave
// off, and while a save is pending or under way for longer than a moment
// (with autosave on every keystroke is "unsaved" for half a second: that
// is not worth a blink). Nothing otherwise.

export type SaveState = 'saved' | 'dirty' | 'saving'

/** How long a pending or running save goes unshown (ms). */
const MOMENT = 1000

export const SaveIndicator = Extension.create({
    name: 'saveIndicator',

    onCreate() {
        const editor = this.editor
        const persistence = persistenceOf(editor)
        if (!persistence) return
        const dom = document.createElement('button')
        dom.type = 'button'
        dom.className = 'ezco-mde-save-dot'
        dom.setAttribute('aria-haspopup', 'menu')
        dom.hidden = true
        let since = 0
        let menu: Popover | null = null

        const state = (): SaveState => (persistence.saving > 0 ? 'saving' : persistence.dirty ? 'dirty' : 'saved')
        const shared = () => !!(editor.storage as unknown as { share?: { state?: unknown } }).share?.state

        let timer: ReturnType<typeof setTimeout> | null = null
        const draw = () => {
            if (editor.isDestroyed) return
            placeAtChromeEnd(editor, dom, 1)
            const now = state()
            const auto = persistence.autoSave()
            if (now === 'saved') since = 0
            else if (!since) since = Date.now()
            const late = since > 0 && Date.now() - since >= MOMENT
            // An editor that may not write its note (a share read or commented
            // on): no dot, as nothing here is saved (the live status says
            // "read only").
            const writes = (editor.storage as unknown as { share?: { mayWrite?: () => boolean } }).share?.mayWrite?.() !== false
            dom.hidden = !writes || !persistence.options.filepath || !(shared() || (now === 'dirty' && !auto) || (now !== 'saved' && late))
            dom.dataset.state = now
            const words = now === 'saving' ? 'Saving…' : now === 'dirty' ? 'Unsaved changes' : 'Saved'
            dom.title = `${words} · autosave ${auto ? 'on' : 'off'}`
            dom.setAttribute('aria-label', dom.title)
            // Looked at again while not saved: "a moment" passes without an event.
            if (timer) clearTimeout(timer)
            timer = now === 'saved' ? null : setTimeout(draw, 250)
        }

        dom.addEventListener('mousedown', (event) => event.preventDefault())
        dom.addEventListener('click', () => {
            if (menu) {
                menu.hide()
                return
            }
            const settings = settingsOf(editor)
            const auto = persistence.autoSave()
            const items: ContextMenuEntry[] = [
                { label: 'Save now', disabled: state() === 'saved', onSelect: () => void persistence.save().then(draw) },
                ...(settings
                    ? [{
                        label: 'Save as you type',
                        checked: auto,
                        onSelect: () => void settings.set('files.autosave', !auto).then(() => {
                            // Turned on with edits waiting: written now.
                            if (!auto && persistence.dirty) void persistence.save()
                            draw()
                        }),
                    }]
                    : []),
            ]
            const close = () => menu?.hide()
            const context = new ContextMenu({
                className: 'ezco-mde-save-menu',
                items: items.map((item) => (isItem(item) ? { ...item, onSelect: () => { close(); item.onSelect() } } : item)),
                onClose: close,
            })
            dom.setAttribute('aria-expanded', 'true')
            menu = menuPopover(dom, context, {
                placement: 'bottom-end',
                flip: ['top-end'],
                onHide: () => {
                    menu = null
                    dom.setAttribute('aria-expanded', 'false')
                    if (!editor.isDestroyed && dom.isConnected) dom.focus()
                },
            })
        })

        const offFile = persistence.subscribe(draw)
        editor.on('transaction', draw)
        const offShare = (editor.storage as unknown as { share?: { subscribe?: (fn: () => void) => () => void } }).share?.subscribe?.(draw)
        const offSettings = settingsOf(editor)?.subscribe(draw)
        ;(this.storage as { stop?: () => void }).stop = () => {
            offFile()
            offShare?.()
            offSettings?.()
            editor.off('transaction', draw)
            if (timer) clearTimeout(timer)
            menu?.hide()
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
