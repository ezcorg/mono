// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { createEditor } from '../index'
import { frames, trackEditors, waitFor } from '../../../test/utils'

/** The outline follows the reader, and a click on it is believed. */

const { created } = trackEditors()

const NOTE = ['# Start', ...Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1} of the first part.`), '## Middle', 'A line.', '## End', 'The last line.'].join('\n\n')

describe('The outline', () => {
    it('lights the entry clicked, though its heading cannot reach the top, and the last one at the end', async () => {
        const container = document.createElement('div')
        container.style.cssText = 'width: 900px; height: 420px; overflow-y: auto;'
        document.body.append(container)
        const editor = createEditor({ element: container, content: NOTE, sidebar: {} })
        created.push({ editor, container })
        await waitFor(() => container.querySelectorAll('.ezco-mde-sidebar-link').length === 3, 5000)
        const links = [...container.querySelectorAll<HTMLElement>('.ezco-mde-sidebar-link')]
        expect(links[0].classList.contains('is-active')).toBe(true)
        // "End" cannot reach the top of so short a document; clicked, it is lit all the same.
        links[2].click()
        await waitFor(() => container.scrollTop + container.clientHeight >= container.scrollHeight - 2, 3000)
        await new Promise((r) => setTimeout(r, 1400))
        expect(links[2].classList.contains('is-active')).toBe(true)
        // Scrolled back up by hand, the entry for the top lights again.
        container.scrollTop = 0
        container.dispatchEvent(new Event('scroll'))
        await waitFor(() => links[0].classList.contains('is-active'), 2000)
        // Scrolled to the end by hand, the last heading in view is lit.
        container.scrollTop = container.scrollHeight
        container.dispatchEvent(new Event('scroll'))
        await waitFor(() => links[2].classList.contains('is-active'), 2000)
    })

    it('scrolls itself to keep the lit entry in view, never the note', async () => {
        const container = document.createElement('div')
        container.style.cssText = 'width: 900px; height: 300px; overflow-y: auto;'
        document.body.append(container)
        const many = Array.from({ length: 40 }, (_, i) => `## Section ${i + 1}\n\nA line or two under it.`).join('\n\n')
        const editor = createEditor({ element: container, content: `# Start\n\n${many}`, sidebar: {} })
        created.push({ editor, container })
        await waitFor(() => container.querySelectorAll('.ezco-mde-sidebar-link').length === 41, 5000)
        const rail = container.querySelector('.ezco-mde-rail') as HTMLElement
        await waitFor(() => rail.scrollHeight > rail.clientHeight, 3000)
        // The note takes focus a moment after it is made, and brings its
        // caret into view: scroll after that, not before.
        await waitFor(() => editor.isFocused, 3000)
        expect(rail.scrollTop).toBe(0)
        container.scrollTop = container.scrollHeight
        container.dispatchEvent(new Event('scroll'))
        const links = [...container.querySelectorAll<HTMLElement>('.ezco-mde-sidebar-link')]
        await waitFor(() => links[40].classList.contains('is-active'), 2000)
        const inView = () => {
            const lit = links[40].getBoundingClientRect()
            const frame = rail.getBoundingClientRect()
            return lit.bottom <= frame.bottom + 1 && lit.top >= frame.top - 1
        }
        await waitFor(inView, 3000)
        expect(rail.scrollTop).toBeGreaterThan(0)
        // The note stayed where the reader put it.
        expect(container.scrollTop + container.clientHeight).toBeGreaterThanOrEqual(container.scrollHeight - 2)
    })

    it('is patched in place as headings are typed, added and taken out: no row drawn again but the one that changed', async () => {
        const container = document.createElement('div')
        container.style.cssText = 'width: 900px; height: 420px; overflow-y: auto;'
        document.body.append(container)
        const editor = createEditor({ element: container, content: '# Start\n\nText.\n\n## Middle\n\nMore.\n\n## End\n\nLast.', sidebar: {} })
        created.push({ editor, container })
        const items = () => [...container.querySelectorAll<HTMLElement>('.ezco-mde-sidebar-item')]
        await waitFor(() => items().length === 3, 5000)
        const before = items()
        const texts = before.map((li) => li.querySelector('a')!.firstChild)
        // Typing in "Middle": its text node takes the characters; every row
        // and every text node is the one drawn before.
        await frames()
        editor.commands.focus()
        let middleEnd = -1
        editor.state.doc.descendants((node, pos) => {
            if (node.type.name === 'heading' && node.textContent === 'Middle') middleEnd = pos + node.nodeSize - 1
        })
        editor.commands.setTextSelection(middleEnd)
        // Tiptap's focus lands a frame later.
        await waitFor(() => editor.view.hasFocus(), 2000)
        await frames()
        await userEvent.keyboard(' part')
        await waitFor(() => items()[1].textContent === 'Middle part', 2000)
        expect(items()).toEqual(before)
        expect(items().map((li) => li.querySelector('a')!.firstChild)).toEqual(texts)
        // Backspace: the same.
        await userEvent.keyboard('{Backspace}{Backspace}')
        await waitFor(() => items()[1].textContent === 'Middle pa', 2000)
        expect(items()).toEqual(before)
        // A heading added after it: one row more, the three kept.
        await userEvent.keyboard('{End}{Enter}### Added')
        await waitFor(() => items().length === 4 && items()[2].textContent === 'Added', 2000)
        expect([items()[0], items()[1], items()[3]]).toEqual(before)
        // Its level shows as depth, set on its row.
        expect(items()[2].style.getPropertyValue('--depth')).toBe('2')
        // Taken out by undoing it: the row goes, the first and last stay.
        for (let i = 0; i < 6 && items().length !== 3; i++) {
            await userEvent.keyboard('{Control>}z{/Control}')
            await frames()
        }
        expect(items().length).toBe(3)
        expect([items()[0], items()[2]]).toEqual([before[0], before[2]])
    })
})
