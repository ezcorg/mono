// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { StyleModule } from 'style-mod'
import { ContextMenu, sectioned, type ContextMenuEntry } from './context-menu'
import { styleModule } from '../styles'
import { focusedLabel, menuItem, menuLabels, waitFor } from '../../../test/utils'
import { MENU_ICONS } from './icons'

/**
 * The menu component on its own, driven by real keys and presses: what it
 * renders (items, a separator, a switch, a disabled item), where the focus
 * goes (first enabled item, arrows wrapping and skipping the disabled,
 * Home/End, a hover), what runs (Enter, Space, a click) and how it closes
 * (Escape, Tab). A letter typed moves nothing: the menu has no type-ahead.
 */
describe('ContextMenu', () => {
    const made: ContextMenu[] = []
    afterEach(() => {
        made.forEach((m) => m.destroy())
        made.length = 0
    })
    // The pointer parked in a far corner before every case: the rows take
    // the focus on `mouseenter`, and a menu made here stands at the page's
    // top left, where an earlier file's test may have left the pointer (a
    // press on a code block's tab, say), under the arrow keys.
    beforeEach(async () => {
        const corner = document.createElement('div')
        corner.style.cssText = 'position: fixed; right: 0; bottom: 0; width: 8px; height: 8px;'
        document.body.append(corner)
        await userEvent.hover(corner)
        corner.remove()
    })

    /** A menu of `entries` in the document, keys live, the first item focused. */
    function open(entries: ContextMenuEntry[], onClose?: (reason: 'escape' | 'tab') => void): ContextMenu {
        const menu = new ContextMenu({ items: entries, className: 'test-menu', onClose })
        document.body.append(menu.dom)
        menu.enable()
        menu.focus()
        made.push(menu)
        return menu
    }

    const focused = focusedLabel

    function items() {
        const ran: string[] = []
        const entries: ContextMenuEntry[] = [
            { label: 'Cut', icon: '✂', onSelect: () => ran.push('Cut') },
            { label: 'Copy', icon: '⎘', onSelect: () => ran.push('Copy') },
            { label: 'Paste', icon: '📋', disabled: true, onSelect: () => ran.push('Paste') },
            { type: 'separator' },
            { label: 'Wrap lines', checked: true, onSelect: () => ran.push('Wrap lines') },
            { label: 'Delete', icon: '✕', onSelect: () => ran.push('Delete') },
        ]
        return { ran, entries }
    }

    it('renders items as menuitems (glyph then label), a separator, a disabled item and a checked switch', () => {
        const { entries } = items()
        const menu = open(entries)
        expect(menu.dom.getAttribute('role')).toBe('menu')
        expect(menu.dom.classList.contains('ezco-mde-context-menu')).toBe(true)
        expect(menu.dom.classList.contains('test-menu')).toBe(true)
        expect(menuLabels(menu.dom)).toEqual(['Cut', 'Copy', 'Paste', 'Wrap lines', 'Delete'])
        const cut = menuItem('Cut', menu.dom)!
        expect(cut.tagName).toBe('BUTTON')
        expect((cut as HTMLButtonElement).type).toBe('button')
        expect(cut.getAttribute('role')).toBe('menuitem')
        expect(cut.firstElementChild?.className).toBe('ezco-mde-context-menu-item-icon')
        expect(cut.firstElementChild?.textContent).toBe('✂')
        // The label is the item's bare text after the glyph: no element of its own.
        expect(cut.lastChild?.nodeType).toBe(Node.TEXT_NODE)
        expect(cut.lastChild?.textContent).toBe('Cut')
        expect(cut.querySelector('.ezco-mde-context-menu-item-label')).toBeNull()
        // The separator stands between the groups, as a separator.
        const separator = menu.dom.querySelector('.ezco-mde-context-menu-separator')!
        expect(separator.getAttribute('role')).toBe('separator')
        expect(separator.previousElementSibling).toBe(menuItem('Paste', menu.dom))
        expect(separator.nextElementSibling).toBe(menuItem('Wrap lines', menu.dom))
        // A disabled item is disabled for the pointer and the screen reader.
        const paste = menuItem('Paste', menu.dom) as HTMLButtonElement
        expect(paste.disabled).toBe(true)
        expect(paste.getAttribute('aria-disabled')).toBe('true')
        // A setting is a checkbox item with a switch drawn at its end.
        const wrap = menuItem('Wrap lines', menu.dom)!
        expect(wrap.getAttribute('role')).toBe('menuitemcheckbox')
        expect(wrap.getAttribute('aria-checked')).toBe('true')
        expect(wrap.lastElementChild?.className).toBe('ezco-mde-context-menu-switch')
        expect(wrap.lastElementChild?.getAttribute('aria-hidden')).toBe('true')
        expect(wrap.querySelector('.ezco-mde-context-menu-item-icon')).toBeNull()
        const off = open([{ label: 'Off', checked: false, onSelect: () => {} }])
        expect(menuItem('Off', off.dom)?.getAttribute('aria-checked')).toBe('false')
    })

    it('lays the bare label out as the label span did: 13px rows, the text after the glyph column, a switch and a check at the end', () => {
        StyleModule.mount(document, styleModule)
        const menu = open([
            { label: 'Cut', icon: '✂', onSelect: () => {} },
            { label: 'Plain', onSelect: () => {} },
            { label: 'Wrap lines', checked: true, onSelect: () => {} },
            { label: 'Note', icon: '✎', selected: true, onSelect: () => {} },
        ])
        const box = (el: Element) => el.getBoundingClientRect()
        /** Where an item's own text is drawn. */
        const text = (item: Element) => {
            const range = document.createRange()
            range.selectNodeContents([...item.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!)
            return range.getBoundingClientRect()
        }
        const [cut, plain, wrap, note] = ['Cut', 'Plain', 'Wrap lines', 'Note'].map((label) => menuItem(label, menu.dom)!)
        // The numbers the label span gave (measured before it went, in
        // Chromium and Firefox; the line was 1.3, 16.9px): rows 7px + a 17px line + 7px, the text 10px
        // in, or 40px after a 20px glyph and the 10px gap.
        for (const item of [cut, plain, wrap, note]) {
            expect(getComputedStyle(item).fontSize).toBe('13px')
            expect(box(item).height).toBe(31)
            // On the row's middle.
            expect(Math.abs((text(item).top + text(item).bottom) / 2 - (box(item).top + box(item).bottom) / 2)).toBeLessThanOrEqual(0.5)
        }
        expect(text(cut).left - box(cut).left).toBeCloseTo(40, 0)
        expect(text(plain).left - box(plain).left).toBeCloseTo(10, 0)
        // The switch and the check stand at the item's end, its padding in.
        const end = (item: Element, part: string) => box(item).right - box(item.querySelector(part)!).right
        expect(end(wrap, '.ezco-mde-context-menu-switch')).toBeCloseTo(10, 0)
        expect(end(note, '.ezco-mde-context-menu-check')).toBeCloseTo(10, 0)
    })

    it('focuses the first enabled item, and only that one is in the tab order', () => {
        const { entries } = items()
        const menu = open(entries)
        expect(focused()).toBe('Cut')
        expect(menuItem('Cut', menu.dom)?.tabIndex).toBe(0)
        expect(menuItem('Copy', menu.dom)?.tabIndex).toBe(-1)
        // A first item that is disabled is skipped.
        const skipping = open([{ label: 'Gone', disabled: true, onSelect: () => {} }, { label: 'Here', onSelect: () => {} }])
        expect(focused()).toBe('Here')
        expect(menuItem('Here', skipping.dom)?.tabIndex).toBe(0)
        expect(menuItem('Gone', skipping.dom)?.tabIndex).toBe(-1)
    })

    it('moves with the arrows, skipping the disabled item and wrapping at the ends; Home and End jump', async () => {
        const { entries } = items()
        open(entries)
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Copy')
        // Paste is disabled: the arrow goes past it.
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Wrap lines')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Delete')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Cut')
        await userEvent.keyboard('{ArrowUp}')
        expect(focused()).toBe('Delete')
        await userEvent.keyboard('{ArrowUp}{ArrowUp}')
        expect(focused()).toBe('Copy')
        await userEvent.keyboard('{Home}')
        expect(focused()).toBe('Cut')
        await userEvent.keyboard('{End}')
        expect(focused()).toBe('Delete')
        // Only the focused item is in the tab order.
        expect([...document.querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item')].map((i) => i.tabIndex)).toEqual([-1, -1, -1, -1, 0])
    })

    it('runs the focused item on Enter and on Space, and an item on a press; a disabled item never runs', async () => {
        const { ran, entries } = items()
        const menu = open(entries)
        await userEvent.keyboard('{ArrowDown}{Enter}')
        expect(ran).toEqual(['Copy'])
        await userEvent.keyboard('{Home} ')
        expect(ran).toEqual(['Copy', 'Cut'])
        await userEvent.click(menuItem('Delete', menu.dom)!)
        expect(ran).toEqual(['Copy', 'Cut', 'Delete'])
        // A switch runs its `onSelect` too (the host turns it).
        await userEvent.click(menuItem('Wrap lines', menu.dom)!)
        expect(ran).toEqual(['Copy', 'Cut', 'Delete', 'Wrap lines'])
        menuItem('Paste', menu.dom)!.click()
        expect(ran).toEqual(['Copy', 'Cut', 'Delete', 'Wrap lines'])
    })

    it('pointing at an item focuses it, so the keys go on from there', async () => {
        const { entries } = items()
        const menu = open(entries)
        await userEvent.hover(menuItem('Wrap lines', menu.dom)!)
        expect(focused()).toBe('Wrap lines')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Delete')
        // Pointing at the disabled item moves nothing.
        await userEvent.hover(menuItem('Paste', menu.dom)!)
        expect(focused()).toBe('Delete')
    })

    it('closes on Escape and on Tab, each with its reason, and runs nothing', async () => {
        const { ran, entries } = items()
        const onClose = vi.fn()
        open(entries, onClose)
        await userEvent.keyboard('{Escape}')
        expect(onClose).toHaveBeenCalledTimes(1)
        expect(onClose).toHaveBeenLastCalledWith('escape')
        await userEvent.keyboard('{Tab}')
        expect(onClose).toHaveBeenCalledTimes(2)
        expect(onClose).toHaveBeenLastCalledWith('tab')
        // Tab was prevented: the focus did not wander off through the items.
        expect(focused()).toBe('Cut')
        expect(ran).toEqual([])
    })

    it('has no type-ahead: a letter typed moves the focus nowhere', async () => {
        const { ran, entries } = items()
        open(entries)
        await userEvent.keyboard('d')
        expect(focused()).toBe('Cut')
        expect(ran).toEqual([])
    })

    it('hears no key once disabled, and is gone once destroyed', async () => {
        const { entries } = items()
        const menu = open(entries)
        menu.disable()
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Cut')
        // Enabling twice attaches one listener: one arrow moves one step.
        menu.enable()
        menu.enable()
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Copy')
        menu.destroy()
        expect(menu.dom.isConnected).toBe(false)
        await userEvent.keyboard('{ArrowDown}')
        expect(document.activeElement).toBe(document.body)
    })
})

describe('ContextMenu, in sections', () => {
    it('`sectioned` puts a line between one section and the next, in the order they first appear; the arrows pass over it', async () => {
        const ran: string[] = []
        const actions = [
            { label: 'Numbered list', section: 'Turn into' },
            { label: 'Task list', section: 'Turn into' },
            { label: 'Dashed list', section: 'List' },
            { label: 'Delete', section: 'Block' },
            { label: 'Lift', section: 'List' },
        ]
        const menu = new ContextMenu({
            className: 'test-menu',
            items: sectioned(actions, (a) => ({ label: a.label, onSelect: () => ran.push(a.label) })),
        })
        document.body.append(menu.dom)
        menu.enable()
        menu.focus()
        try {
            expect(menuLabels(menu.dom)).toEqual(['Numbered list', 'Task list', 'Dashed list', 'Lift', 'Delete'])
            const separators = [...menu.dom.querySelectorAll('.ezco-mde-context-menu-separator')]
            expect(separators.length).toBe(2)
            expect(separators[0].previousElementSibling).toBe(menuItem('Task list', menu.dom))
            expect(separators[0].nextElementSibling).toBe(menuItem('Dashed list', menu.dom))
            expect(separators[1].nextElementSibling).toBe(menuItem('Delete', menu.dom))
            expect(menu.dom.querySelector('.ezco-mde-context-menu-title, .ezco-mde-context-menu-heading')).toBeNull()
            const focused = focusedLabel
            expect(focused()).toBe('Numbered list')
            await userEvent.keyboard('{ArrowDown}')
            expect(focused()).toBe('Task list')
            await userEvent.keyboard('{ArrowDown}')
            expect(focused()).toBe('Dashed list')
            await userEvent.keyboard('{End}')
            expect(focused()).toBe('Delete')
            await userEvent.keyboard('{ArrowDown}')
            expect(focused()).toBe('Numbered list')
            await userEvent.keyboard('{Enter}')
            expect(ran).toEqual(['Numbered list'])
        } finally {
            menu.destroy()
        }
    })
})

/**
 * Mission 10, item 6b: an item may show the key that does the same at its
 * end, and may open a nested list beside itself. Keys: → or Enter opens it
 * with its first item chosen, ← or Escape goes back to the item, ↑/↓ move
 * within, Enter runs. Pointer: a press opens it at once, pointing after a
 * pause, leaving closes it after one. Placed beside its item, on the other
 * side where there is no room, inside the window.
 */
describe('ContextMenu, shortcuts and submenus', () => {
    const made: ContextMenu[] = []
    afterEach(() => {
        made.forEach((m) => m.destroy())
        made.length = 0
    })
    beforeEach(async () => {
        StyleModule.mount(document, styleModule)
        const corner = document.createElement('div')
        corner.style.cssText = 'position: fixed; right: 0; bottom: 0; width: 8px; height: 8px;'
        document.body.append(corner)
        await userEvent.hover(corner)
        corner.remove()
    })

    /** A menu with a key on one item and a nested list behind another,
     *  standing at `place` in the window, keys live, its first item focused. */
    function open(place = 'left: 40px; top: 40px;') {
        const ran: string[] = []
        const closed: string[] = []
        const entries: ContextMenuEntry[] = [
            { label: 'Bold', icon: MENU_ICONS.bold, shortcut: 'Ctrl+B', onSelect: () => ran.push('Bold') },
            {
                label: 'Turn into list',
                icon: MENU_ICONS.list,
                onSelect: () => ran.push('Turn into list'),
                submenu: [
                    { label: 'Bullets', icon: MENU_ICONS.bullets, onSelect: () => ran.push('Bullets') },
                    { label: 'Numbers', icon: MENU_ICONS.numbers, shortcut: 'Ctrl+7', onSelect: () => ran.push('Numbers') },
                    { label: 'Letters', icon: MENU_ICONS.letters, disabled: true, onSelect: () => ran.push('Letters') },
                    { label: 'Tasks', icon: MENU_ICONS.tasks, onSelect: () => ran.push('Tasks') },
                ],
            },
            { type: 'separator' },
            { label: 'Comment', icon: MENU_ICONS.comment, onSelect: () => ran.push('Comment') },
        ]
        const menu = new ContextMenu({ items: entries, className: 'test-menu', onClose: (reason) => closed.push(reason) })
        menu.dom.style.cssText = `position: fixed; ${place}`
        document.body.append(menu.dom)
        menu.enable()
        menu.focus()
        made.push(menu)
        return { menu, ran, closed }
    }
    const focused = focusedLabel
    const sub = (menu: ContextMenu) => menu.dom.querySelector<HTMLElement>('.ezco-mde-context-submenu')
    const fold = (menu: ContextMenu) => menuItem('Turn into list', menu.dom)!
    const box = (el: Element) => el.getBoundingClientRect()

    it('shows an item’s key at its end, muted, apart from its label; an item without one shows nothing', () => {
        const { menu } = open()
        const bold = menuItem('Bold', menu.dom)!
        const key = bold.querySelector<HTMLElement>('.ezco-mde-context-menu-shortcut')!
        expect(key.textContent).toBe('Ctrl+B')
        // The label is still the item's bare text, the key an element
        // after it (read with the item's name).
        expect(menuLabels(menu.dom)).toEqual(['Bold', 'Turn into list', 'Comment'])
        expect(bold.lastElementChild).toBe(key)
        expect(key.hasAttribute('aria-hidden')).toBe(false)
        // At the item's end, its padding in; quieter and a size down.
        expect(box(bold).right - box(key).right).toBeCloseTo(10, 0)
        expect(getComputedStyle(key).fontSize).toBe('12px')
        const comment = menuItem('Comment', menu.dom)!
        expect(getComputedStyle(key).color).not.toBe(getComputedStyle(comment).color)
        expect(comment.querySelector('.ezco-mde-context-menu-shortcut')).toBeNull()
        // The rows are no taller for it.
        for (const item of menu.dom.querySelectorAll('.ezco-mde-context-menu-item')) expect(box(item).height).toBe(31)
    })

    it('marks an item that opens a nested list: a popup said, a chevron drawn, nothing nested in the document until it opens', () => {
        const { menu } = open()
        expect(fold(menu).getAttribute('aria-haspopup')).toBe('menu')
        expect(fold(menu).getAttribute('aria-expanded')).toBe('false')
        const chevron = fold(menu).querySelector('.ezco-mde-context-menu-chevron svg')!
        expect([box(chevron).width, box(chevron).height]).toEqual([16, 16])
        expect(sub(menu)).toBeNull()
        expect(menuItem('Bold', menu.dom)!.hasAttribute('aria-haspopup')).toBe(false)
        // The icons: one 16px box each, one column.
        const icons = [...menu.dom.querySelectorAll('.ezco-mde-context-menu-item-icon > svg')].map(box)
        expect(icons.map((i) => [i.width, i.height])).toEqual([[16, 16], [16, 16], [16, 16]])
        expect(new Set(icons.map((i) => i.left)).size).toBe(1)
    })

    it('→ opens the nested list with its first item chosen, ↑/↓ move within it, ← returns to the item', async () => {
        const { menu, ran, closed } = open()
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Turn into list')
        await userEvent.keyboard('{ArrowRight}')
        expect(focused()).toBe('Bullets')
        expect(fold(menu).getAttribute('aria-expanded')).toBe('true')
        expect(sub(menu)!.getAttribute('role')).toBe('menu')
        expect(sub(menu)!.getAttribute('aria-label')).toBe('Turn into list')
        expect(menuLabels(sub(menu)!)).toEqual(['Bullets', 'Numbers', 'Letters', 'Tasks'])
        // Within it: over the disabled item, round the ends, Home and End.
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Numbers')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Tasks')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Bullets')
        await userEvent.keyboard('{ArrowUp}')
        expect(focused()).toBe('Tasks')
        await userEvent.keyboard('{Home}')
        expect(focused()).toBe('Bullets')
        // → on an item with nothing behind it does nothing.
        await userEvent.keyboard('{ArrowRight}')
        expect(focused()).toBe('Bullets')
        // ← back to the item: the list gone, the item not expanded.
        await userEvent.keyboard('{ArrowLeft}')
        expect(focused()).toBe('Turn into list')
        expect(sub(menu)).toBeNull()
        expect(fold(menu).getAttribute('aria-expanded')).toBe('false')
        // ← at the top does nothing; nothing ran, nothing closed.
        await userEvent.keyboard('{ArrowLeft}')
        expect(focused()).toBe('Turn into list')
        expect(ran).toEqual([])
        expect(closed).toEqual([])
    })

    it('Enter and Space open it too, Enter in it runs the item chosen; the folding item itself never runs', async () => {
        const { menu, ran } = open()
        await userEvent.keyboard('{ArrowDown}{Enter}')
        expect(focused()).toBe('Bullets')
        await userEvent.keyboard('{ArrowLeft}')
        await userEvent.keyboard(' ')
        expect(focused()).toBe('Bullets')
        await userEvent.keyboard('{ArrowDown}{Enter}')
        expect(ran).toEqual(['Numbers'])
        expect(sub(menu)).not.toBeNull()
    })

    it('Escape steps back to the item, then closes the menu; Tab closes it from inside the nested list', async () => {
        const { menu, closed } = open()
        await userEvent.keyboard('{ArrowDown}{ArrowRight}')
        expect(focused()).toBe('Bullets')
        await userEvent.keyboard('{Escape}')
        expect(focused()).toBe('Turn into list')
        expect(sub(menu)).toBeNull()
        expect(closed).toEqual([])
        await userEvent.keyboard('{Escape}')
        expect(closed).toEqual(['escape'])
        await userEvent.keyboard('{ArrowRight}')
        expect(focused()).toBe('Bullets')
        await userEvent.keyboard('{Tab}')
        expect(closed).toEqual(['escape', 'tab'])
    })

    it('a press opens it at once, the focus staying on the item; pointing at it opens it after a pause, and leaving closes it after one', async () => {
        const { menu, ran } = open()
        await userEvent.click(fold(menu))
        // At once: no wait.
        expect(sub(menu)).not.toBeNull()
        expect(focused()).toBe('Turn into list')
        expect(ran).toEqual([])
        // The pointer into the list: the item pointed at is the chosen
        // one, the list stays, and its item stays marked, quietly.
        await userEvent.hover(menuItem('Numbers', sub(menu)!)!)
        expect(focused()).toBe('Numbers')
        await userEvent.hover(menuItem('Tasks', sub(menu)!)!)
        expect(focused()).toBe('Tasks')
        expect(sub(menu)).not.toBeNull()
        expect(fold(menu).getAttribute('aria-expanded')).toBe('true')
        expect(getComputedStyle(fold(menu)).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        expect(getComputedStyle(fold(menu)).backgroundColor).not.toBe(getComputedStyle(menuItem('Tasks', sub(menu)!)!).backgroundColor)
        // Leaving for another item: it closes, after its pause.
        await userEvent.hover(menuItem('Comment', menu.dom)!)
        expect(focused()).toBe('Comment')
        await waitFor(() => !sub(menu), 3000)
        expect(fold(menu).getAttribute('aria-expanded')).toBe('false')
        // Pointing at the item: it opens, with no press; the focus is the item's.
        await userEvent.hover(fold(menu))
        await waitFor(() => !!sub(menu), 3000)
        expect(focused()).toBe('Turn into list')
        // A press on an item of it runs that item.
        await userEvent.click(menuItem('Tasks', sub(menu)!)!)
        expect(ran).toEqual(['Tasks'])
    })

    it('with the list opened by the pointer, → goes into it and ↓ leaves it behind', async () => {
        const { menu } = open()
        await userEvent.click(fold(menu))
        expect(focused()).toBe('Turn into list')
        await userEvent.keyboard('{ArrowRight}')
        expect(focused()).toBe('Bullets')
        await userEvent.keyboard('{ArrowLeft}')
        await userEvent.click(fold(menu))
        expect(sub(menu)).not.toBeNull()
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Comment')
        expect(sub(menu)).toBeNull()
    })

    it('stands beside its item: to the right, level with it; to the left where the right has no room; never past the window', async () => {
        const width = document.documentElement.clientWidth
        const height = document.documentElement.clientHeight
        const inside = (el: Element) => {
            const r = box(el)
            // (Half a pixel's grace: a rect's edges are fractions of one.)
            return r.left >= 7.5 && r.top >= 7.5 && r.right <= width - 7.5 && r.bottom <= height - 7.5
        }
        const apart = (a: DOMRect, b: DOMRect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top

        const left = open('left: 40px; top: 40px;')
        await userEvent.keyboard('{ArrowDown}{ArrowRight}')
        let s = sub(left.menu)!
        expect(s.dataset.side).toBe('right')
        expect(box(s).left - box(left.menu.dom).right).toBeCloseTo(4, 0)
        expect(box(menuItem('Bullets', s)!).top).toBeCloseTo(box(fold(left.menu)).top, 0)
        expect(inside(s)).toBe(true)
        expect(apart(box(s), box(fold(left.menu)))).toBe(true)
        left.menu.destroy()

        // By the window's right edge: flipped.
        const right = open('right: 12px; top: 40px;')
        await userEvent.keyboard('{ArrowDown}{ArrowRight}')
        s = sub(right.menu)!
        expect(s.dataset.side).toBe('left')
        expect(box(right.menu.dom).left - box(s).right).toBeCloseTo(4, 0)
        expect(box(menuItem('Bullets', s)!).top).toBeCloseTo(box(fold(right.menu)).top, 0)
        expect(inside(s)).toBe(true)
        expect(apart(box(s), box(fold(right.menu)))).toBe(true)
        right.menu.destroy()

        // By the window's foot: moved up to stay in, still beside its item.
        const foot = open('left: 40px; bottom: 12px;')
        await userEvent.keyboard('{ArrowDown}{ArrowRight}')
        s = sub(foot.menu)!
        expect(box(s).top).toBeLessThan(box(fold(foot.menu)).top - 4)
        expect(inside(s)).toBe(true)
        expect(apart(box(s), box(fold(foot.menu)))).toBe(true)
    })

    it('a nested list opened by the keys under a pointer at rest keeps the keys’ choice', async () => {
        // The pointer parked where the nested list's second item will
        // stand: the list arriving under it is not the pointer moving.
        const probe = open()
        await userEvent.keyboard('{ArrowDown}{ArrowRight}')
        const spot = box(menuItem('Numbers', sub(probe.menu)!)!)
        probe.menu.destroy()
        const park = document.createElement('div')
        park.style.cssText = `position: fixed; left: ${spot.left + 20}px; top: ${spot.top + 10}px; width: 4px; height: 4px;`
        document.body.append(park)
        await userEvent.hover(park)
        park.remove()
        const { menu } = open()
        await userEvent.keyboard('{ArrowDown}{ArrowRight}')
        expect(sub(menu)).not.toBeNull()
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        expect(focused()).toBe('Bullets')
    })

    it('goes with the menu: destroyed with it, and no key is heard after', async () => {
        const { menu, ran } = open()
        await userEvent.keyboard('{ArrowDown}{ArrowRight}')
        const nested = sub(menu)!
        menu.destroy()
        expect(nested.isConnected).toBe(false)
        await userEvent.keyboard('{Enter}')
        expect(ran).toEqual([])
    })
})
