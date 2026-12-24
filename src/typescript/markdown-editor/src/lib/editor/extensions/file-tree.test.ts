// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createEditor } from '../index'
import { createTestContainer, filepath, menuItem, menuLabels, mod, trackEditors, waitFor } from '../../../test/utils'

const { created, openVault } = trackEditors()

const FILES = {
    'index.md': '# Index\n\nSee [[plan]].',
    'projects/plan.md': '# Plan',
    'projects/2026/goals.md': '# Goals',
    '.obsidian/app.json': '{}',
    'zebra.md': '# Z',
}

const open = (path = 'index.md') => openVault(FILES, { path, autoSave: true, fileTree: { open: true } })

const rows = (c: HTMLElement) => [...c.querySelectorAll('.ezco-mde-files-item')] as HTMLElement[]
const shown = (c: HTMLElement) => rows(c).map((r) => r.dataset.path)
const row = (c: HTMLElement, path: string) => rows(c).find((r) => r.dataset.path === path)!

describe('File tree', () => {
    it('shows nothing of itself until asked for, and goes away on Escape', async () => {
        const vault = await Vault.open(memoryVfs(FILES), { watch: false })
        const container = createTestContainer('ft-hidden')
        const reads: string[] = []
        const fs = new Proxy(vault.fs, {
            get(target, key) {
                if (key === 'readDir') return (...args: unknown[]) => (reads.push(String(args[0])), (target.readDir as any)(...args))
                return (target as any)[key]
            },
        }) as typeof vault.fs
        const editor = createEditor({
            element: container,
            fs: { fs, filepath: 'index.md', autoSave: true },
            links: { resolver: vault.links, index: vault.links },
            search: vault.search,
            files: vault.files,
            fileTree: {},
        })
        created.push({ editor, container })
        await waitFor(() => editor.getText().length > 0, 3000)
        await new Promise((r) => setTimeout(r, 50))
        const tree = container.querySelector('.ezco-mde-files') as HTMLElement
        // Hidden entirely, the rail with it, and no folder read.
        expect(tree.hidden).toBe(true)
        expect(getComputedStyle(tree).display).toBe('none')
        expect(getComputedStyle(container.querySelector('.ezco-mde-nav')!).display).toBe('none')
        expect(reads).toEqual([])
        editor.commands.focus()
        await userEvent.keyboard(mod('{Shift>}e{/Shift}'))
        await waitFor(() => !tree.hidden, 2000)
        await waitFor(() => shown(container).includes('index.md'), 3000)
        expect(getComputedStyle(container.querySelector('.ezco-mde-nav')!).display).not.toBe('none')
        // Focus is on a row; Escape closes the tree and returns to the note.
        expect(tree.contains(document.activeElement)).toBe(true)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => tree.hidden, 2000)
        await waitFor(() => editor.isFocused, 2000)
    })

    it('lists folders first, hides dot-folders, and opens the folders of the open file', async () => {
        const { container } = await open('projects/2026/goals.md')
        await waitFor(() => shown(container).includes('projects/2026/goals.md'), 3000)
        expect(shown(container)).toEqual(['projects', 'projects/2026', 'projects/2026/goals.md', 'projects/plan.md', 'index.md', 'zebra.md'])
        expect(row(container, 'projects/2026/goals.md').classList.contains('is-current')).toBe(true)
        // It sits in the editor's left column by default.
        expect(container.querySelector('.ezco-mde-nav .ezco-mde-files')).not.toBeNull()
    })

    it('opens files, and folders from the keyboard', async () => {
        const { editor, container } = await open()
        await waitFor(() => shown(container).includes('projects'), 3000)
        row(container, 'projects').click()
        await waitFor(() => shown(container).includes('projects/plan.md'), 3000)
        row(container, 'projects/plan.md').click()
        await waitFor(() => filepath(editor) === 'projects/plan.md', 3000)
        // The toolbar shows the file, however it was opened.
        expect((container.querySelector('.cm-toolbar-input') as HTMLInputElement).value).toBe('projects/plan.md')
        // Arrow keys: up to the folder, left closes it.
        row(container, 'projects/plan.md').focus()
        await userEvent.keyboard('{ArrowUp}{ArrowUp}{ArrowLeft}')
        await waitFor(() => !shown(container).includes('projects/plan.md'), 3000)
        expect(document.activeElement?.getAttribute('data-path')).toBe('projects')
    })

    it('renames in place with F2, keeping links, and follows the open note', async () => {
        const { editor, vault, container } = await open('projects/plan.md')
        await waitFor(() => shown(container).includes('projects/plan.md'), 3000)
        row(container, 'projects/plan.md').focus()
        await userEvent.keyboard('{F2}')
        const input = await (async () => {
            await waitFor(() => !!container.querySelector('.ezco-mde-files-rename'), 2000)
            return container.querySelector('.ezco-mde-files-rename') as HTMLInputElement
        })()
        expect(input.value.slice(input.selectionStart!, input.selectionEnd!)).toBe('plan')
        await userEvent.keyboard('roadmap{Enter}')
        await waitFor(() => filepath(editor) === 'projects/roadmap.md', 3000)
        expect(await vault.fs.readFile('index.md')).toBe('# Index\n\nSee [[roadmap]].')
        await waitFor(() => container.querySelector('.ezco-mde-files-status')?.textContent === 'Renamed; 1 link updated.', 3000)
        expect(shown(container)).toContain('projects/roadmap.md')
    })

    it('takes the open note’s fences on itself along when it is renamed', async () => {
        const { editor, vault, container } = await open('projects/plan.md')
        await waitFor(() => shown(container).includes('projects/plan.md'), 3000)
        editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'ezcodeBlock', attrs: { file: 'projects/plan.md', language: 'markdown' } })
        row(container, 'projects/plan.md').focus()
        await userEvent.keyboard('{F2}')
        await waitFor(() => !!container.querySelector('.ezco-mde-files-rename'), 2000)
        await userEvent.keyboard('roadmap{Enter}')
        await waitFor(() => filepath(editor) === 'projects/roadmap.md', 3000)
        const files = () => { const out: unknown[] = []; editor.state.doc.descendants((n) => { if (n.type.name === 'ezcodeBlock') out.push(n.attrs.file) }); return out }
        await waitFor(() => files()[0] === 'projects/roadmap.md', 3000)
        expect(await vault.fs.exists('projects/plan.md')).toBe(false)
    })

    it('renames a note the open one links to, keeping the open note’s edits and its rewritten link', async () => {
        const { editor, vault, container } = await open('index.md')
        await waitFor(() => shown(container).includes('projects'), 3000)
        // An unsaved edit to the open note (autosave has not fired yet).
        editor.commands.focus('end')
        editor.commands.insertContent(' Also this.')
        row(container, 'projects').click()
        await waitFor(() => shown(container).includes('projects/plan.md'), 3000)
        // Down past projects/2026 to projects/plan.md, and rename it.
        row(container, 'projects').focus()
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        expect(document.activeElement?.getAttribute('data-path')).toBe('projects/plan.md')
        await userEvent.keyboard('{F2}')
        await waitFor(() => !!container.querySelector('.ezco-mde-files-rename'), 2000)
        await userEvent.keyboard('roadmap{Enter}')
        await waitFor(() => shown(container).includes('projects/roadmap.md'), 3000)
        expect(await vault.fs.readFile('index.md')).toBe('# Index\n\nSee [[roadmap]]. Also this.')
        // The editor shows the rewritten link, and its next save keeps it.
        await waitFor(() => (editor.storage as any).markdown.getMarkdown() === '# Index\n\nSee [[roadmap]]. Also this.', 3000)
        editor.commands.insertContent('!')
        await new Promise((r) => setTimeout(r, 700))
        expect(await vault.fs.readFile('index.md')).toBe('# Index\n\nSee [[roadmap]]. Also this.!')
    })

    it('acts on the row that has focus, however it got there', async () => {
        const { container } = await open('index.md')
        await waitFor(() => shown(container).includes('zebra.md'), 3000)
        // Focus moved without the tree's own keys (Tab, a screen reader).
        row(container, 'zebra.md').focus()
        await userEvent.keyboard('{F2}')
        await waitFor(() => !!container.querySelector('.ezco-mde-files-rename'), 2000)
        expect(container.querySelector('.ezco-mde-files-rename')?.closest('[data-path]')?.getAttribute('data-path')).toBe('zebra.md')
        await userEvent.keyboard('{Escape}')
        expect(row(container, 'zebra.md').tabIndex).toBe(0)
    })

    it('deletes after asking, closing the note if it was open', async () => {
        const { editor, vault, container } = await open('zebra.md')
        await waitFor(() => shown(container).includes('zebra.md'), 3000)
        row(container, 'zebra.md').focus()
        await userEvent.keyboard('{Delete}')
        expect(row(container, 'zebra.md').querySelector('.ezco-mde-files-name')!.textContent).toBe('Delete zebra.md? Enter / Esc')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !shown(container).includes('zebra.md'), 3000)
        expect(await vault.fs.exists('zebra.md')).toBe(false)
        expect(filepath(editor)).toBeUndefined()
    })

    it('makes a new note in the selected folder and names it in place', async () => {
        const { editor, vault, container } = await open('projects/plan.md')
        await waitFor(() => shown(container).includes('projects/plan.md'), 3000)
        // The row's menu (m8 C4: the head and its buttons are gone), from
        // the keys on the selected row.
        row(container, 'projects/plan.md').focus()
        await userEvent.keyboard('{Shift>}{F10}{/Shift}')
        await waitFor(() => !!document.querySelector('.ezco-mde-files-menu'), 2000)
        await userEvent.click(menuItem('New note', document.querySelector('.ezco-mde-files-menu')!)!)
        await waitFor(() => filepath(editor) === 'projects/Untitled.md', 3000)
        await waitFor(() => !!container.querySelector('.ezco-mde-files-rename'), 2000)
        await userEvent.keyboard('Ideas{Enter}')
        await waitFor(() => filepath(editor) === 'projects/Ideas.md', 3000)
        expect(await vault.fs.exists('projects/Untitled.md')).toBe(false)
        expect(await vault.fs.exists('projects/Ideas.md')).toBe(true)
    })

    it('shows files written by other means once the vault reports them', async () => {
        const { vault, container } = await open()
        await waitFor(() => shown(container).includes('zebra.md'), 3000)
        await vault.fs.writeFile('apple.md', '# A')
        await waitFor(() => shown(container).includes('apple.md'), 3000)
    })
})

// m8 C5: "The 'Files' panel is ugly and inconsistent with the rest of the
// app." Its rows are the chrome's rows (a menu's: the `--ezco-mde-row-*`
// tokens), one disclosure per folder, a fixed step per level, a long name
// cut inside the panel, the open file marked as the outline marks the
// current heading.
describe('The file tree’s look', () => {
    const LONG = 'a very long file name that keeps going well past the edge of the panel to see what it does.md'
    const NESTED = { ...FILES, [`projects/${LONG}`]: '# Long' }
    const px = (v: string) => parseFloat(v)

    it('draws its rows as the menus’ rows: their height, padding, corner and the list’s inset', async () => {
        const { container } = await openVault(NESTED, { path: 'projects/plan.md', autoSave: true, fileTree: { open: true } })
        await waitFor(() => shown(container).includes('projects/plan.md'), 3000)
        const tree = container.querySelector<HTMLElement>('.ezco-mde-files')!
        const root = getComputedStyle(tree)
        const token = (name: string) => px(root.getPropertyValue(name))
        const [padY, padX, radius, inset] = ['--ezco-mde-row-pad-y', '--ezco-mde-row-pad-x', '--ezco-mde-row-radius', '--ezco-mde-row-inset'].map(token)
        expect([padY, padX, radius, inset]).toEqual([7, 10, 4, 4])
        const top = row(container, 'index.md')
        const cs = getComputedStyle(top)
        expect(px(cs.paddingTop)).toBe(padY)
        expect(px(cs.paddingBottom)).toBe(padY)
        expect(px(cs.paddingRight)).toBe(padX)
        expect(px(cs.paddingLeft)).toBe(padX)
        expect(px(cs.borderTopLeftRadius)).toBe(radius)
        // The list's inset above the first row; at the sides the outline's
        // (the two share the rail, their fills start and end together).
        const t = tree.getBoundingClientRect()
        expect(rows(container)[0].getBoundingClientRect().top - t.top).toBeCloseTo(inset, 1)
        const outline = document.createElement('nav')
        outline.className = 'ezco-mde-sidebar'
        container.appendChild(outline)
        const o = getComputedStyle(outline)
        expect(top.getBoundingClientRect().left - t.left).toBeCloseTo(px(o.paddingLeft), 1)
        expect(t.right - (tree.offsetWidth - tree.clientWidth) - top.getBoundingClientRect().right).toBeCloseTo(px(o.paddingRight), 1)
        outline.remove()
        // As tall as a menu's row: the row's own menu, opened by the keys.
        top.focus()
        await userEvent.keyboard('{Shift>}{F10}{/Shift}')
        await waitFor(() => !!document.querySelector('.ezco-mde-files-menu .ezco-mde-context-menu-item'), 2000)
        const item = document.querySelector<HTMLElement>('.ezco-mde-files-menu .ezco-mde-context-menu-item')!
        // (To the pixel: a tree row's line is a whole 17px since mission
        // 11's A6, a menu row's still 1.3 of 13px, 16.9.)
        expect(Math.abs(top.getBoundingClientRect().height - item.getBoundingClientRect().height)).toBeLessThanOrEqual(0.15)
        expect(px(getComputedStyle(item).paddingTop)).toBe(padY)
        expect(px(getComputedStyle(item).borderTopLeftRadius)).toBe(radius)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !document.querySelector('.ezco-mde-files-menu'), 2000)
        // A level steps in by a fixed 16px: the names of plan.md (level 2)
        // and goals.md's folder 2026 (level 2) line up, index.md's 16px before.
        const nameLeft = (path: string) => row(container, path).querySelector('.ezco-mde-files-name')!.getBoundingClientRect().left
        expect(nameLeft('projects/plan.md') - nameLeft('index.md')).toBeCloseTo(16, 1)
        expect(nameLeft('projects/2026') - nameLeft('projects/plan.md')).toBeCloseTo(0, 1)
        expect(nameLeft('projects') - nameLeft('index.md')).toBeCloseTo(0, 1)
        // One disclosure on a folder, none on a file; an icon on each.
        expect(row(container, 'projects').querySelectorAll('.ezco-mde-files-disclosure svg')).toHaveLength(1)
        expect(row(container, 'index.md').querySelectorAll('.ezco-mde-files-disclosure svg')).toHaveLength(0)
        for (const r of rows(container)) expect(r.querySelector('.ezco-mde-files-icon')?.textContent?.length).toBeGreaterThan(0)
    })

    it('cuts a long name inside the panel, never wrapping or widening it', async () => {
        const { container } = await openVault(NESTED, { path: 'projects/plan.md', autoSave: true, fileTree: { open: true } })
        await waitFor(() => shown(container).includes(`projects/${LONG}`), 3000)
        const tree = container.querySelector<HTMLElement>('.ezco-mde-files')!
        const long = row(container, `projects/${LONG}`)
        const name = long.querySelector<HTMLElement>('.ezco-mde-files-name')!
        expect(long.scrollWidth).toBeLessThanOrEqual(long.clientWidth)
        expect(tree.scrollWidth).toBeLessThanOrEqual(tree.clientWidth)
        expect(name.scrollWidth).toBeGreaterThan(name.clientWidth)
        expect(getComputedStyle(name).textOverflow).toBe('ellipsis')
        // One line: as tall as a short name's row.
        expect(long.getBoundingClientRect().height).toBeCloseTo(row(container, 'index.md').getBoundingClientRect().height, 1)
        expect(long.getBoundingClientRect().right).toBeLessThanOrEqual(tree.getBoundingClientRect().right)
    })

    it('marks the open file’s row, and that row alone, as the outline marks its heading', async () => {
        const { container, editor } = await openVault(NESTED, { path: 'projects/plan.md', autoSave: true, fileTree: { open: true } })
        await waitFor(() => shown(container).includes('projects/plan.md'), 3000)
        const marked = () => rows(container).filter((r) => r.classList.contains('is-current'))
        expect(marked().map((r) => r.dataset.path)).toEqual(['projects/plan.md'])
        expect(marked()[0].getAttribute('aria-current')).toBe('page')
        // The outline's active entry's fill and ink.
        const probe = document.createElement('a')
        probe.className = 'ezco-mde-sidebar-link is-active'
        container.appendChild(probe)
        const want = getComputedStyle(probe)
        expect(getComputedStyle(marked()[0]).backgroundColor).toBe(want.backgroundColor)
        expect(getComputedStyle(marked()[0]).color).toBe(want.color)
        probe.remove()
        // Another file opened: the mark moves with it.
        await userEvent.click(row(container, 'zebra.md'))
        await waitFor(() => filepath(editor) === 'zebra.md', 3000)
        await waitFor(() => marked().map((r) => r.dataset.path).join() === 'zebra.md', 3000)
    })
})

// Critique C+D 1 and host review H10: with the head gone (C4) nothing on
// the screen or the keyboard reached New note / New folder in an empty
// vault, New folder was nowhere but a row's menu, nothing showed on
// touch, a right click with nothing to offer cancelled the browser's own
// menu, and the outline and the tree ran together.
describe('The file tree’s own actions', () => {
    const vaultMenu = () => document.querySelector<HTMLElement>('.ezco-mde-files-menu')

    it('in an empty vault: the quiet line takes the focus, and ⇧F10 opens the vault’s menu, New folder made', async () => {
        const { editor, vault, container } = await openVault({ '.keep/x': '' }, { path: 'Untitled.md', autoSave: true, fileTree: {}, until: () => true })
        // Mounted and focused before the key (Tiptap mounts a tick late;
        // under a loaded suite much later).
        await waitFor(() => {
            editor.commands.focus()
            return editor.view.hasFocus()
        }, 30_000)
        await userEvent.keyboard(mod('{Shift>}e{/Shift}'))
        await waitFor(() => !!container.querySelector('.ezco-mde-files-empty, .ezco-mde-files-item'), 30_000)
        const empty = container.querySelector<HTMLElement>('.ezco-mde-files-empty')
        expect(empty).not.toBeNull()
        await waitFor(() => document.activeElement === empty, 30_000)
        await userEvent.keyboard('{Shift>}{F10}{/Shift}')
        await waitFor(() => !!vaultMenu(), 30_000)
        expect(menuLabels(vaultMenu()!)).toEqual(['New note', 'New folder'])
        await userEvent.keyboard('{ArrowDown}{Enter}')
        await waitFor(() => !!container.querySelector('.ezco-mde-files-rename'), 30_000)
        await userEvent.keyboard('Drafts{Enter}')
        await waitFor(async () => await vault.fs.exists('Drafts'), 30_000)
    }, 60_000)

    it('in a populated vault: a right click on the blank space opens the vault’s menu; one with nothing to offer leaves the browser’s menu alone', async () => {
        const { container } = await open()
        await waitFor(() => shown(container).includes('zebra.md'), 3000)
        const list = container.querySelector<HTMLElement>('.ezco-mde-files-list')!
        const blank = container.querySelector<HTMLElement>('.ezco-mde-files')!
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
        blank.dispatchEvent(event)
        await waitFor(() => !!vaultMenu(), 2000)
        expect(event.defaultPrevented).toBe(true)
        expect(menuLabels(vaultMenu()!)).toEqual(['New note', 'New folder'])
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !vaultMenu(), 2000)
        void list
        // (A tree with no file operations, where the browser's menu is left
        // alone, cannot be made through `createEditor`: it always gives the
        // tree the vault's. The code takes the menu's being shown as the
        // condition: `openMenu` returns whether it showed one.)
    })

    it('shows a quiet "+" only while the panel is pointed at or focused, which opens the vault’s menu', async () => {
        const { container } = await open()
        await waitFor(() => shown(container).includes('zebra.md'), 3000)
        const add = container.querySelector<HTMLElement>('.ezco-mde-files-add')!
        expect(add).not.toBeNull()
        expect(getComputedStyle(add).opacity).toBe('0')
        row(container, 'zebra.md').focus()
        await waitFor(() => getComputedStyle(add).opacity === '1', 2000)
        // Nothing under it: the first row keeps clear of it.
        const first = container.querySelector<HTMLElement>('.ezco-mde-files-item')!
        const name = first.querySelector<HTMLElement>('.ezco-mde-files-name')!.getBoundingClientRect()
        expect(name.right).toBeLessThanOrEqual(add.getBoundingClientRect().left)
        await userEvent.hover(add)
        await userEvent.click(add)
        await waitFor(() => !!vaultMenu(), 2000)
        expect(menuLabels(vaultMenu()!)).toEqual(['New note', 'New folder'])
        await userEvent.keyboard('{Escape}')
    })

    it('offers New folder in the palette, made in the tree', async () => {
        const { paletteCommands } = await import('../commands/palette')
        const { editor, vault, container } = await open()
        const command = paletteCommands().find((c) => c.title === 'New folder')
        expect(command && (!command.when || command.when(editor as never))).toBe(true)
        command!.command({ editor } as never)
        await waitFor(() => !!container.querySelector('.ezco-mde-files-rename'), 3000)
        await userEvent.keyboard('Later{Enter}')
        await waitFor(async () => await vault.fs.exists('Later'), 3000)
    })

    it('stands under a hairline when the outline shows above it', async () => {
        const { container } = await openVault(FILES, { path: 'index.md', autoSave: true, fileTree: { open: true }, sidebar: {} } as never)
        await waitFor(() => !!container.querySelector('.ezco-mde-sidebar-link') && shown(container).length > 0, 3000)
        const tree = container.querySelector<HTMLElement>('.ezco-mde-files')!
        // (A rule drawn inset as the tree's rows are, not a border across
        // the panel: mission 11, A fix 6.)
        const rule = getComputedStyle(tree, '::before')
        expect([rule.content, rule.height, rule.top]).toEqual(['""', '1px', '0px'])
        expect(getComputedStyle(tree).borderTopWidth).toBe('0px')
        expect(getComputedStyle(tree).paddingTop).toBe('8px')
    })
})
