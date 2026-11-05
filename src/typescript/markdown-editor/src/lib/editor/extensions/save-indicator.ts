// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, type Editor } from '@tiptap/core'
import { settingsOf } from '../settings'
import { ContextMenu, isItem, type ContextMenuEntry } from '../ui/context-menu'
import { menuPopover, type Popover } from '../ui/popover'
import { placeAtChromeEnd } from '../ui/chrome-end'
import { persistenceOf } from './filesystem'
import { userCssOf } from './user-css'

// ==============================================================================
// The save indicator: a dot at the chrome's end
// ==============================================================================
//
// Saved, unsaved, or being written, with whether autosave is on in its
// `title`; a press (or Enter) opens a small menu: "Save now" and the
// "Save as you type" switch (`files.autosave`, the reader's choice over the
// host's `fs.autoSave`). Shown whenever a file is open (the lead's
// decision: the state always readable, the switch always in reach), quiet
// at rest: a small muted dot. Unsaved or saving is drawn only with
// autosave off, or once it has lasted a moment (with autosave on every
// keystroke is "unsaved" for half a second: not worth a blink). A setting
// that could not be written turns it the danger colour, the reason in its
// title.

export type SaveState = 'saved' | 'dirty' | 'saving'

/**
 * "Save as you type" on or off (`files.autosave`, in the chrome's scope):
 * the dot's switch and the palette's command. Turned on with edits
 * waiting, they are written at once.
 */
export async function setAutosave(editor: Editor, on: boolean): Promise<void> {
    const settings = settingsOf(editor)
    if (!settings) return
    await settings.set('files.autosave', on)
    const persistence = persistenceOf(editor)
    if (on && persistence?.unsaved()) await persistence.save()
}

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

        // Unsaved in the note or in the code view (a file shown as code).
        const state = (): SaveState => (persistence.saving > 0 ? 'saving' : persistence.unsaved() ? 'dirty' : 'saved')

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
            // Shown whenever a file is open (the lead's decision): the state
            // always readable, the switch always in reach; quiet at rest (a
            // small muted dot).
            dom.hidden = !writes || !persistence.options.filepath
            // Saving as you type, an edit is unsaved for half a second: drawn
            // as saved until it has waited a moment (a blink per word is not
            // quiet); the words still say what is so.
            dom.dataset.state = now !== 'saved' && auto && !late ? 'saved' : now
            const words = now === 'saving' ? 'Saving…' : now === 'dirty' ? 'Unsaved changes' : 'Saved'
            // A setting that could not be written says so here (and in the
            // toolbar's field): never a settings file silently broken.
            // So does a style sheet (`editor.css`) not found or with
            // something refused (user-css.ts).
            const problem = settingsOf(editor)?.trouble()?.message ?? userCssOf(editor)?.trouble() ?? null
            if (problem) dom.dataset.problem = ''
            else delete dom.dataset.problem
            dom.title = problem ? `${problem} · ${words.toLowerCase()} · autosave ${auto ? 'on' : 'off'}` : `${words} · autosave ${auto ? 'on' : 'off'}`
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
                        onSelect: () => void setAutosave(editor, !auto).then(draw),
                    }]
                    : []),
                // A settings file that does not parse never leaves the reader
                // stuck: its text kept in a `.bak` beside it, the file
                // written afresh from what was last read, the switch working
                // again.
                // The style sheet's trouble, said (nothing to press).
                ...(userCssOf(editor)?.trouble()
                    ? [{ type: 'separator' as const }, { label: userCssOf(editor)!.trouble()!, disabled: true, onSelect: () => {} }]
                    : []),
                ...(settings?.trouble()
                    ? [{ type: 'separator' as const }, {
                        label: 'Repair the settings file',
                        onSelect: () => void settings.repair().then(draw),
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
        const offUnsaved = persistence.watchUnsaved(draw)
        editor.on('transaction', draw)
        const offShare = (editor.storage as unknown as { share?: { subscribe?: (fn: () => void) => () => void } }).share?.subscribe?.(draw)
        const offSettings = settingsOf(editor)?.subscribe(draw)
        const offCss = userCssOf(editor)?.subscribe(draw)
        ;(this.storage as { stop?: () => void }).stop = () => {
            offFile()
            offUnsaved()
            offShare?.()
            offSettings?.()
            offCss?.()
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
