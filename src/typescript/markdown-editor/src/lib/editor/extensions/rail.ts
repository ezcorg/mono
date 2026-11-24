// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The rail: the column beside the note that the outline and the file tree
 * share, whether the host gives it (`mount`) or the editor makes one.
 *
 * The rail, not each panel, is what stays in view as the note scrolls:
 * panels pinned on their own pin to the same place and cover each other.
 * It is kept no taller than the scroll area it is in, so all of it can be
 * reached, and scrolls inside itself when its panels are taller.
 *
 * It can be put away (mission 10, item 3). The reader's wish is a setting,
 * `layout.sidePanel`, one for every pane and tab; what turns it is a
 * button at the toolbar's start (in a workspace: the start of each pane's
 * bar, before its first tab), `keys.sidePanel` (⌥⌘B) and the window's
 * menu. The button stands outside the panel, so it is in one place whether
 * the panel is shown or not and covers none of the outline. A panel asked
 * for while the side panel is hidden (⌘⇧E for the file tree) brings it
 * back.
 *
 * A pane too narrow to hold the panel beside the note (under 720px:
 * styles.ts) draws none at rest; there the same button, key and menu row
 * open it over the note as a drawer, which is that pane's own state and
 * never written to the setting (the setting is the wish for a pane with
 * room).
 */
import { Extension, type Editor } from '@tiptap/core'
import type { SidebarMount } from './sidebar'
import { glyph, labelled } from '../ui/dom'
import { SIDE_PANEL_ICON } from '../ui/icons'
import { placeAtChromeStart } from '../ui/chrome-end'
import { observeResize, resolveMount, scrollerOf } from '../ui/layout'
import { hasPopoverWithin } from '../ui/popover'
import { keyFor, keyLabel, keysPlugin, matchesKey } from '../keys'
import { settingsOf } from '../settings'

interface Joined {
    panels: number
    stop: () => void
}

const rails = new WeakMap<HTMLElement, Joined>()
/** The rail an editor's panels went into, by the editor's root. */
const railOf = new WeakMap<HTMLElement, HTMLElement>()

/**
 * Put `panel` in its rail: the container `mount` names, or else a rail made
 * just before `editorRoot` (shared with the other panel). Returns the way to
 * take it out.
 */
export function mountInRail(panel: HTMLElement, mount: SidebarMount | undefined, editorRoot: HTMLElement | null): () => void {
    let rail = resolveMount(mount, editorRoot)
    if (!rail && editorRoot?.parentElement) {
        const parent = editorRoot.parentElement
        rail = [...parent.children].find((el): el is HTMLElement => el.classList.contains('ezco-mde-rail') && el.nextElementSibling === editorRoot) ?? null
        if (!rail) {
            rail = document.createElement('div')
            parent.insertBefore(rail, editorRoot)
        }
    }
    if (!rail) {
        document.body.appendChild(panel)
        return () => panel.remove()
    }
    rail.appendChild(panel)
    if (editorRoot) railOf.set(editorRoot, rail)
    const joined = join(rail)
    return () => {
        panel.remove()
        joined()
    }
}

function join(rail: HTMLElement): () => void {
    let entry = rails.get(rail)
    if (!entry) {
        rail.classList.add('ezco-mde-rail')
        entry = { panels: 0, stop: fit(rail) }
        rails.set(rail, entry)
    }
    entry.panels++
    const joined = entry
    return () => {
        if (--joined.panels > 0) return
        joined.stop()
        rails.delete(rail)
        rail.classList.remove('ezco-mde-rail', 'is-collapsed', 'is-peek')
        rail.style.removeProperty('--ezco-mde-rail-height')
    }
}

/** Whether `rail` is folded away (the reader's wish, in a pane with room). */
export const isCollapsed = (rail: HTMLElement) => rail.classList.contains('is-collapsed')

/** Fold `rail` away, or bring it back. */
export function setCollapsed(rail: HTMLElement, folded: boolean): void {
    rail.classList.toggle('is-collapsed', folded)
}

/** The rail the panels of `editor` are in, if any. */
export function railFor(editor: Editor): HTMLElement | null {
    const root = editor.view.dom.parentElement
    const rail = root ? railOf.get(root) : undefined
    return rail && rails.has(rail) ? rail : null
}

/** Whether `rail`'s pane is too narrow to hold it beside the note. The
 *  container query that leaves the rail out sets the property, so the
 *  script and the styles cannot disagree by a pixel. */
const isNarrow = (rail: HTMLElement) => getComputedStyle(rail).getPropertyValue('--ezco-mde-rail-narrow').trim() === '1'

/** Whether `rail` has anything to show (a note without headings has no
 *  outline; the file tree is there only once asked for). */
const hasContent = (rail: HTMLElement) =>
    [...rail.children].some((panel) => {
        if ((panel as HTMLElement).hidden) return false
        // The outline counts by its rows (it is marked empty only once it
        // has drawn a note without headings, not before its first draw).
        if (panel.classList.contains('ezco-mde-sidebar')) return !!panel.querySelector('.ezco-mde-sidebar-item')
        return true
    })

/**
 * Whether the side panel of `editor` is shown, as the reader sees it: in
 * a pane with room, the wish (`layout.sidePanel`); in a narrow pane,
 * whether its drawer is open. What the button and the menu's words follow.
 */
export function sidePanelShown(editor: Editor): boolean {
    const rail = railFor(editor)
    if (!rail) return false
    return isNarrow(rail) ? rail.classList.contains('is-peek') : !isCollapsed(rail)
}

/**
 * Whether the side panel of `editor` is drawn beside the note: shown, in
 * a pane with room for it. Not the drawer of a narrow pane, which is a
 * look over the note and no part of the layout. What a workspace asks
 * before it lists a pane's tabs there (`layout.tabs: side`): where this
 * is false, the tabs stay in the pane's bar.
 */
export function sidePanelBeside(editor: Editor): boolean {
    const rail = railFor(editor)
    return !!rail && !isNarrow(rail) && !isCollapsed(rail)
}

/** Who is told when an editor's side panel is drawn again (shown, hidden,
 *  its pane grown or shrunk past the line), by editor. */
const watchers = new WeakMap<Editor, Set<() => void>>()

/** Hear when the side panel of `editor` may have changed how it is drawn
 *  (`sidePanelShown`, `sidePanelBeside`). Returns the way to stop. */
export function watchSidePanel(editor: Editor, listener: () => void): () => void {
    let set = watchers.get(editor)
    if (!set) watchers.set(editor, (set = new Set()))
    set.add(listener)
    return () => void set.delete(listener)
}

/** Keep the rail's height to the scroll area it is in. */
function fit(rail: HTMLElement): () => void {
    const scroller = scrollerOf(rail)
    const update = () => {
        const height = scroller ? scroller.clientHeight : window.innerHeight
        if (height > 0) rail.style.setProperty('--ezco-mde-rail-height', `${height}px`)
    }
    update()
    const unobserve = observeResize(scroller ?? document.documentElement, update)
    if (!scroller) window.addEventListener('resize', update)
    return () => {
        unobserve()
        window.removeEventListener('resize', update)
    }
}

export { scrollerOf }

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        rail: {
            /** Show the side panel (the outline, the file tree) or hide it:
             *  the reader's wish in a pane with room, the drawer in a
             *  narrow one. */
            toggleSidePanel: () => ReturnType
            /** `toggleSidePanel`, by its older name. */
            toggleRail: () => ReturnType
        }
    }
}

interface RailStorage {
    /** The wish as this editor has it: the setting's, but for a choice
     *  made here whose write is still under way (the files answer a
     *  moment later; read before then, they would undo the press). */
    wish: boolean
    /** Take a choice made here: drawn at once, written to the setting. */
    setWish: (show: boolean) => void
    /** Take a choice made in another editor over the same settings files
     *  (another tab or pane) at once, ahead of the files' own word of it. */
    follow: (show: boolean, landed: Promise<unknown>) => void
    /** Draw the rail and the button as the wish and the pane's width have them. */
    apply: () => void
    stop: () => void
}

/** The side panel's button, key and state for one editor. */
export const RailToggle = Extension.create<Record<string, never>, RailStorage>({
    name: 'rail',

    addStorage() {
        return { wish: true, setWish: () => {}, follow: () => {}, apply: () => {}, stop: () => {} }
    },

    addCommands() {
        return {
            toggleSidePanel:
                () =>
                ({ editor }) => {
                    const rail = railFor(editor)
                    if (!rail) return false
                    const storage = this.storage
                    // A narrow pane: its drawer, and nothing kept.
                    if (isNarrow(rail)) {
                        setPeek(editor, rail, !rail.classList.contains('is-peek'))
                        storage.apply()
                        return true
                    }
                    const show = isCollapsed(rail)
                    // Drawn at once here; the setting carries it to the
                    // other tabs' and panes' editors (and the next launch).
                    storage.setWish(show)
                    // Shown with nothing in it (no outline in this note, the
                    // files closed): the files, so the press does something.
                    if (show && !hasContent(rail)) (editor.commands as unknown as { toggleFileTree?: () => boolean }).toggleFileTree?.()
                    storage.apply()
                    return true
                },
            toggleRail:
                () =>
                ({ commands }) =>
                    commands.toggleSidePanel(),
        }
    },

    addProseMirrorPlugins() {
        return [keysPlugin(this.editor, 'railKeys', { 'keys.sidePanel': () => this.editor.commands.toggleSidePanel() })]
    },

    onCreate() {
        const editor = this.editor
        const storage = this.storage
        const settings = settingsOf(editor)
        const toggle = glyph(SIDE_PANEL_ICON, 'Side panel', 'ezco-mde-side-toggle', () => void editor.commands.toggleSidePanel())
        const stops: (() => void)[] = []
        toggles.set(editor, toggle)

        /** Writes of the wish made here and not yet landed. */
        let writing = 0
        storage.setWish = (show) => {
            storage.wish = show
            const rail = railFor(editor)
            if (rail) setCollapsed(rail, !show)
            if (!settings) return
            writing++
            const landed = settings.set('layout.sidePanel', show).catch(() => {})
            void landed.finally(() => {
                writing--
                storage.apply()
            })
            // The other tabs' and panes' editors read the same files, each
            // through settings of its own, and hear of the write a moment
            // after it lands (about 140ms, measured in the demo): two panes
            // side by side would fold one after the other. They are told
            // here instead, and the files then say the same.
            for (const [other, theirs] of panels) if (other !== editor && filesOf(other) === filesOf(editor)) theirs.follow(show, landed)
        }
        storage.follow = (show, landed) => {
            storage.wish = show
            writing++
            storage.apply()
            // Until this editor's own settings say it too (or a second
            // has passed: a write refused is the settings' to report).
            const since = Date.now()
            const settle = () => {
                if (editor.isDestroyed) return
                if (settings?.get('layout.sidePanel') === show || Date.now() - since > 1000) {
                    writing--
                    storage.apply()
                } else setTimeout(settle, 20)
            }
            void landed.finally(settle)
        }
        panels.set(editor, storage)

        storage.apply = () => {
            if (editor.isDestroyed) return
            const rail = railFor(editor)
            // An editor whose panels are gone (or not yet in): no button.
            toggle.hidden = !rail
            if (!rail) {
                for (const watcher of [...(watchers.get(editor) ?? [])]) watcher()
                return
            }
            if (settings && writing === 0) storage.wish = settings.get('layout.sidePanel') !== false
            setCollapsed(rail, !storage.wish)
            // A pane with room again: the drawer was the narrow pane's.
            if (!isNarrow(rail) && rail.classList.contains('is-peek')) setPeek(editor, rail, false)
            const shown = sidePanelShown(editor)
            const key = keyLabel(keyFor(editor, 'keys.sidePanel'))
            labelled(toggle, `${shown ? 'Hide' : 'Show'} the side panel${key ? ` (${key})` : ''}`)
            toggle.setAttribute('aria-label', 'Side panel')
            toggle.setAttribute('aria-pressed', String(shown))
            // The drawer open: the button stays filled, as a pressed one.
            toggle.classList.toggle('is-open', rail.classList.contains('is-peek'))
            // Beside the toolbar's start, once the toolbar stands somewhere.
            if (!toggle.isConnected) placeAtChromeStart(editor, toggle)
            for (const watcher of [...(watchers.get(editor) ?? [])]) watcher()
        }

        // The key, with the focus on the button or in the drawer (the
        // note's own keymap hears it only in the note).
        const onKey = (event: KeyboardEvent) => {
            if (matchesKey(keyFor(editor, 'keys.sidePanel'), event) && editor.commands.toggleSidePanel()) event.preventDefault()
        }
        toggle.addEventListener('keydown', onKey)

        const rail = railFor(editor)
        if (rail) {
            rail.addEventListener('keydown', onKey)
            stops.push(() => rail.removeEventListener('keydown', onKey))
            // A panel asked for while the side panel is hidden (⌘⇧E)
            // brings it back: the wish in a pane with room, the drawer in
            // a narrow one.
            if (typeof MutationObserver !== 'undefined') {
                const observer = new MutationObserver((records) => {
                    if (sidePanelShown(editor)) return
                    if (!records.some((record) => (record.target as HTMLElement).parentElement === rail && !(record.target as HTMLElement).hidden)) return
                    if (isNarrow(rail)) setPeek(editor, rail, true)
                    else storage.setWish(true)
                    storage.apply()
                })
                observer.observe(rail, { attributes: true, attributeFilter: ['hidden'], subtree: true })
                stops.push(() => observer.disconnect())
            }
            // The pane's width crossing the line between the two states.
            const scroller = scrollerOf(rail)
            // (A frame later: drawing inside the observer's own callback
            // is the "ResizeObserver loop" the browser complains of.)
            stops.push(observeResize(scroller ?? document.documentElement, () => requestAnimationFrame(() => storage.apply())))
        }
        if (settings) {
            stops.push(settings.subscribe(() => storage.apply()))
            void settings.ready.then(() => storage.apply())
        }
        storage.apply()
        // The toolbar mounts a moment after the editor: the button takes
        // its place then.
        let tries = 0
        const place = () => {
            if (editor.isDestroyed || toggle.isConnected || ++tries > 60) return
            storage.apply()
            if (!toggle.isConnected) requestAnimationFrame(place)
        }
        requestAnimationFrame(place)
        storage.stop = () => {
            panels.delete(editor)
            for (const stop of stops.splice(0)) stop()
            const rail = railFor(editor)
            if (rail) setPeek(editor, rail, false)
            toggle.remove()
        }
    },

    onDestroy() {
        this.storage.stop()
    },
})

// ==============================================================================
// The drawer: the side panel over the note, in a pane too narrow for both
// ==============================================================================

/** Every editor with a side panel, to tell the others of a choice. */
const panels = new Map<Editor, RailStorage>()
/** The files an editor's settings are kept in (the same object for every
 *  tab and pane of one vault; another vault on the page is another). */
const filesOf = (editor: Editor): unknown => (editor.extensionManager.extensions.find((extension) => extension.name === 'settings')?.options as { fs?: unknown } | undefined)?.fs

const peeks = new WeakMap<HTMLElement, () => void>()
/** Each editor's button (the focus goes back to it when Escape closes the drawer). */
const toggles = new WeakMap<Editor, HTMLElement>()

/**
 * Open `rail` over the note as a drawer, or put it away. Open, it closes
 * on Escape (the focus back to the button), on a press outside it, and
 * once an outline row or a file is chosen in it: it was opened to go
 * somewhere.
 */
function setPeek(editor: Editor, rail: HTMLElement, open: boolean): void {
    if (open === rail.classList.contains('is-peek')) return
    rail.classList.toggle('is-peek', open)
    peeks.get(rail)?.()
    peeks.delete(rail)
    if (!open) return
    const storage = (editor.storage as unknown as { rail: RailStorage }).rail
    const close = (refocus: boolean) => {
        const toggle = refocus ? toggles.get(editor) : null
        setPeek(editor, rail, false)
        storage.apply()
        toggle?.focus()
    }
    // Escape closes the drawer when the drawer or its button has the
    // focus, and from the note (a drawer opened by its key leaves the
    // focus there) only when nothing of the note's is open to take it:
    // a slash menu, a link field or a menu is closed by its own Escape
    // first, and a comment being written keeps its own (the focus is in
    // its field, not the note's). Captured, because the note's keymaps
    // mark every Escape handled whether or not they used it, so "not
    // handled" cannot be read on the way out (host review m118, 8).
    const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return
        const active = document.activeElement
        const mine = !!active && (rail.contains(active) || active === toggles.get(editor))
        if (!mine) {
            const note = editor.view.dom
            // (The focus on nothing counts as the note's: a press on the
            // button takes no focus.)
            if (active && active !== document.body && !note.contains(active)) return
            if (hasPopoverWithin(note.closest('.ezco-mde-pane-body') ?? note.parentElement ?? note)) return
        }
        event.preventDefault()
        event.stopPropagation()
        close(mine)
    }
    const onPress = (event: Event) => {
        const target = event.target as Element | null
        if (!target || rail.contains(target) || target.closest('.ezco-mde-side-toggle')) return
        close(false)
    }
    const onChoose = (event: Event) => {
        const target = event.target as Element | null
        // (A tab's row or "New tab", where the tabs are listed in the
        // panel: workspace/side-tabs.ts. Not a row's ×: closing a tab
        // goes nowhere.)
        if (target?.closest('.ezco-mde-side-tabs-close')) return
        if (target?.closest('.ezco-mde-sidebar-link, .ezco-mde-files-item:not(.is-folder), .ezco-mde-side-tabs-row, .ezco-mde-side-tabs-new')) close(false)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPress, true)
    rail.addEventListener('click', onChoose)
    peeks.set(rail, () => {
        document.removeEventListener('keydown', onKey, true)
        document.removeEventListener('pointerdown', onPress, true)
        rail.removeEventListener('click', onChoose)
    })
}
