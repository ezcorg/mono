// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs, type VfsInterface } from '@joinezco/storage'
import { documentId, MarkdownEditor } from '../index'
import { actionsForNode } from './block-actions'
import { filepath, frames, getMarkdownContent, menuLabels, mod, trackEditors, waitFor } from '../../../test/utils'
import { settingsOf } from '../settings'

const editors = trackEditors()
const { make, typing } = editors

const view = (container: HTMLElement) => container.querySelector('.ezco-mde-front-matter') as HTMLElement

describe('Front matter syntax', () => {
    const roundTrips = [
        '---\nid: 01J9K0000000000000000000AA\ntitle: Plan\ntags: [a, b]\n---\n\n# Title',
        '---\n---\n\nAn empty block of properties.',
        '---\nclosed: the YAML way\n...\n\nbody',
        '---\nonly: properties\n---',
        '---\n# a YAML comment, kept\nlist:\n  - one\n  - two\n---\n\ntext',
        '---\nid: X\n\n---\n\nA blank line before the closing fence.',
        '---\n\nid: X\n---\n\nA blank line after the opening one.',
        // What a person writes, every shape kept as written.
        '---\n# kept: a comment\nid: X  # and a trailing one\ntags: [a, "b c"]\nlist:\n  - one\n  -   two\nquoted: \'single\'\nlink: "[[Other note]]"\nbody: |\n  Two lines\n    indented\nfolded: >-\n  one\n  two\nnested:\n  key: value\nanchor: &a 1\nref: *a\n---\n\n# Title',
    ]

    it.each(roundTrips)('round-trips %j byte for byte', (md) => {
        const { editor } = make({ content: md })
        expect(editor.state.doc.firstChild?.type.name).toBe('frontMatter')
        expect(getMarkdownContent(editor)).toBe(md)
    })

    it('is front matter only at the very start, and only when closed', () => {
        for (const md of ['---\n\nA rule, then text.', '# Title\n\n---\n\nlater: rule']) {
            const { editor } = make({ content: md })
            expect(editor.state.doc.firstChild?.type.name).not.toBe('frontMatter')
            expect(getMarkdownContent(editor)).toBe(md)
        }
    })

    it('stays text when turned off', () => {
        const { editor } = make({ content: '---\na: 1\n---\n\nx', frontMatter: false })
        expect(editor.state.doc.firstChild?.type.name).not.toBe('frontMatter')
    })
})

describe('Front matter view', () => {
    /** The fold as a setting (these editors keep their settings in this browser). */
    const settings = (editor: MarkdownEditor) => settingsOf(editor)!
    const rest = (container: HTMLElement) => view(container).querySelector<HTMLElement>('.ezco-mde-fm-rest')
    const isOpen = (container: HTMLElement) => view(container).classList.contains('is-open')
    const inYaml = (editor: MarkdownEditor) => editor.state.selection.$from.parent.type.name === 'frontMatter'
    /** What a reader sees of the open YAML: the text not hidden by decoration. */
    const shown = (container: HTMLElement) => {
        const walk = (node: Node): string => {
            if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
            if (node instanceof HTMLElement && getComputedStyle(node).display === 'none') return ''
            return [...node.childNodes].map(walk).join('')
        }
        return walk(view(container))
    }
    /** The editor mounted, the caret at the start of the body (where loading puts it). */
    const settled = async (editor: MarkdownEditor, summary: 'properties' | null = 'properties') => {
        await frames()
        await waitFor(() => !!editor.state.doc.firstChild && !inYaml(editor), 3000)
        await settingsOf(editor)?.ready
        // These cases are about the resting line's words: the default since
        // m5 is `hidden` (a blank line), its own case below.
        if (summary) await settingsOf(editor)?.set('frontMatter.summary', summary)
        else await settingsOf(editor)?.unset('frontMatter.summary')
        await frames()
    }
    const bodyFirstLine = (editor: MarkdownEditor) => editor.state.doc.firstChild!.nodeSize + 1

    const SIX = '---\nid: 01JB7Q2M\ntitle: Field notes\ntags:\n  - design\n  - editor\ndate: 2026-10-26\ndraft: true\nrelated: "[[Other note]]"\n---\n\n# Field notes\n\nBody.'

    it('rests hidden by default: a blank line, nothing in it, opened by a press, Enter, or the caret moved up', async () => {
        const { editor, container } = make({ content: SIX })
        await settled(editor, null)
        expect(isOpen(container)).toBe(false)
        const line = rest(container)!
        expect(line.classList.contains('is-hidden')).toBe(true)
        expect(line.textContent).toBe('')
        // A line's height, so the caret has somewhere to go and the title
        // does not stand at the very top.
        expect(line.getBoundingClientRect().height).toBeGreaterThan(15)
        expect(shown(container)).toBe('')
        // The caret moved up from the title opens it.
        editor.commands.focus(bodyFirstLine(editor))
        await frames()
        await userEvent.keyboard('{Home}{ArrowUp}')
        await waitFor(() => isOpen(container), 2000)
        expect(inYaml(editor)).toBe(true)
        // Escape: hidden again.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !isOpen(container), 2000)
        // A press on the blank line opens it.
        await userEvent.click(rest(container)!)
        await waitFor(() => isOpen(container), 2000)
    })

    it('rests as one muted line of the values in the chrome face, `id` and a repeated `title` left out', async () => {
        const { editor, container } = make({ content: SIX })
        await settled(editor)
        expect(isOpen(container)).toBe(false)
        // Links lead (a press follows them); the rest in the order written.
        expect(rest(container)!.textContent).toBe('relatedOther note · tagsdesign, editor · date2026-10-26 · drafttrue')
        expect([...rest(container)!.querySelectorAll('.ezco-mde-fm-rest-key')].map((k) => k.textContent)).toEqual(['related', 'tags', 'date', 'draft'])
        expect(rest(container)!.querySelector('.ezco-mde-wikilink')?.textContent).toBe('Other note')
        // One line of 13px chrome type; the YAML itself is not drawn.
        const style = getComputedStyle(rest(container)!)
        expect(style.fontSize).toBe('13px')
        expect(style.fontFamily).toBe(getComputedStyle(container.querySelector('.ezco-mde-body')!).getPropertyValue('--ezco-mde-chrome-font').trim())
        expect(style.whiteSpace).toBe('nowrap')
        expect(style.textOverflow).toBe('ellipsis')
        const height = view(container).getBoundingClientRect().height
        expect(height).toBeGreaterThan(15)
        expect(height).toBeLessThan(26)
        expect(shown(container)).toBe(rest(container)!.textContent)
        // A title the heading does not repeat is shown.
        const other = make({ content: SIX.replace('# Field notes', '# Something else') })
        await settled(other.editor)
        expect(rest(other.container)!.textContent).toMatch(/^relatedOther note · titleField notes · tags/)
        // The YAML is untouched by all of it.
        expect(getMarkdownContent(editor)).toBe(SIX)
    })

    it('shows one property as one pair, and nothing at all when nothing is left to show', async () => {
        const one = make({ content: '---\nid: X\nstatus: done\n---\n\n# A' })
        await settled(one.editor)
        expect(rest(one.container)!.textContent).toBe('statusdone')
        for (const content of ['---\n---\n\n# A', '---\nid: X\n---\n\n# A', '---\ntitle: A\n---\n\n# A']) {
            const { editor, container } = make({ content })
            await settled(editor)
            expect(rest(container)).toBeNull()
            expect(view(container).getBoundingClientRect().height).toBe(0)
            // The title stands where it would without front matter.
            const h1 = container.querySelector('h1')!
            expect(getComputedStyle(h1).marginTop).toBe('0px')
        }
    })

    it('opens by ↑ from the first line, a press on the line, or Tab and Enter; closes by Escape or ↓', async () => {
        const { editor, container } = make({ content: SIX })
        await settled(editor)
        await userEvent.click(container.querySelector('h1')!)
        editor.commands.setTextSelection(bodyFirstLine(editor))
        await userEvent.keyboard('{ArrowUp}')
        await waitFor(() => isOpen(container) && inYaml(editor), 2000)
        // The caret at the YAML's end; the YAML in the code face, 13px, no surface.
        expect(editor.state.selection.from).toBe(editor.state.doc.firstChild!.nodeSize - 1)
        const pre = getComputedStyle(view(container))
        expect(pre.fontFamily).toContain('monospace')
        expect(pre.fontSize).toBe('13px')
        expect(pre.backgroundColor).toBe('rgba(0, 0, 0, 0)')
        expect(pre.borderTopWidth).toBe('0px')
        expect(rest(container)).toBeNull()
        // ↓ past the last line: out, to the title, closed again.
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() => !isOpen(container), 2000)
        expect(editor.state.selection.$from.parent.type.name).toBe('heading')
        // A press on the line.
        await userEvent.click(rest(container)!.querySelector('.ezco-mde-fm-rest-key')!)
        await waitFor(() => isOpen(container) && inYaml(editor) && editor.view.hasFocus(), 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !isOpen(container), 2000)
        expect(editor.state.selection.$from.parent.type.name).toBe('heading')
        // Focusable: Tab from the note reaches the line, Enter opens it.
        rest(container)!.focus()
        expect(document.activeElement).toBe(rest(container))
        await userEvent.keyboard('{Escape}')
        expect(document.activeElement).toBe(editor.view.dom)
        await userEvent.tab()
        expect(document.activeElement).toBe(rest(container))
        await userEvent.keyboard('{Enter}')
        await waitFor(() => isOpen(container) && inYaml(editor) && editor.view.hasFocus(), 2000)
        // Typed in, the note has exactly what was typed; ⌘Z takes it back.
        await userEvent.keyboard('{Enter}kind: note')
        expect(getMarkdownContent(editor)).toBe(SIX.replace('"[[Other note]]"\n', '"[[Other note]]"\nkind: note\n'))
        await userEvent.keyboard('{Escape}')
        await waitFor(() => rest(container)?.textContent?.endsWith('kindnote') ?? false, 2000)
        editor.commands.undo()
        expect(getMarkdownContent(editor)).toBe(SIX)
    })

    it('keeps the indent and a list’s dash on Enter, indents after a bare key, and ends a list on an empty entry', async () => {
        const { editor, container } = make({ content: '---\nid: X\ntags:\n  - a\n---\n\n# A' })
        await settled(editor)
        editor.commands.editFrontMatter()
        await waitFor(() => inYaml(editor) && editor.view.hasFocus(), 2000)
        await userEvent.keyboard('{Enter}b{Enter}{Enter}links:{Enter}- one{Enter}{Enter}author:{Enter}name: Theo{Enter}mail: t@x')
        // After a bare key the indent alone: a map or a list is the writer's call.
        expect(getMarkdownContent(editor)).toBe('---\nid: X\ntags:\n  - a\n  - b\nlinks:\n  - one\nauthor:\n  name: Theo\n  mail: t@x\n---\n\n# A')
        expect(isOpen(container)).toBe(true)
    })

    it('mutes keys, dashes, quotes and comments, fades `id`, and draws a link as its name off the caret’s line', async () => {
        const { editor, container } = make({ content: '---\nid: X\n# why\ntags:\n  - a\nrelated: "[[Other note]]"\nalias: "[[Other note|the other]]"\n---\n\n# A' })
        await settled(editor)
        editor.commands.editFrontMatter()
        await waitFor(() => isOpen(container), 2000)
        const opacity = (sel: string) => Number(getComputedStyle(view(container).querySelector(sel)!).opacity)
        expect(opacity('.ezco-mde-fm-key')).toBeLessThan(1)
        expect(opacity('.ezco-mde-fm-punct')).toBeLessThan(1)
        expect(opacity('.ezco-mde-fm-comment')).toBeLessThan(1)
        expect(opacity('.ezco-mde-fm-quiet')).toBeLessThan(0.5)
        // The caret is on the last line (the alias's): that link shows as
        // written, the other as its name.
        expect(shown(container)).toBe('id: X\n# why\ntags:\n  - a\nrelated: Other note\nalias: "[[Other note|the other]]"')
        const named = view(container).querySelector('.ezco-mde-fm-link.is-named')!
        expect(getComputedStyle(named).color).toBe(getComputedStyle(container.querySelector('.ezco-mde-body')!).getPropertyValue('--ezco-mde-link-color').trim().replace(/^#(..)(..)(..)$/, (_, r, g, b) => `rgb(${parseInt(r, 16)}, ${parseInt(g, 16)}, ${parseInt(b, 16)})`))
        await userEvent.keyboard('{ArrowUp}')
        await waitFor(() => shown(container).includes('related: "[[Other note]]"'), 2000)
        expect(shown(container)).toContain('alias: the other')
    })

    it('underlines a line the YAML parser rejects, and keeps it as written', async () => {
        const md = '---\nid: X\ndraft true\ntags: [a\n---\n\n# A'
        const { editor, container } = make({ content: md })
        await settled(editor)
        editor.commands.editFrontMatter()
        await waitFor(() => isOpen(container), 2000)
        const bad = [...view(container).querySelectorAll<HTMLElement>('.ezco-mde-fm-invalid')]
        expect(bad.length).toBeGreaterThan(0)
        expect(bad[0].textContent).toBe('draft true')
        expect(bad[0].title).toMatch(/^Not valid YAML, kept as written/)
        expect(getComputedStyle(bad[0]).textDecorationLine).toBe('underline')
        expect(getComputedStyle(bad[0]).textDecorationStyle).toBe('wavy')
        // Valid YAML has no underline.
        const good = make({ content: SIX })
        await settled(good.editor)
        good.editor.commands.editFrontMatter()
        await waitFor(() => isOpen(good.container), 2000)
        expect(view(good.container).querySelector('.ezco-mde-fm-invalid')).toBeNull()
        expect(getMarkdownContent(editor)).toBe(md)
    })

    it('shows a count, or nothing, as `frontMatter.summary` says, and leaves out `frontMatter.quiet`', async () => {
        const { editor, container } = make({ content: SIX })
        await settled(editor)
        await settings(editor).set('frontMatter.summary', 'count')
        await waitFor(() => rest(container)?.textContent === '5 properties', 2000)
        await settings(editor).set('frontMatter.summary', 'none')
        await waitFor(() => rest(container) === null && view(container).getBoundingClientRect().height === 0, 2000)
        await settings(editor).set('frontMatter.summary', 'properties')
        await settings(editor).set('frontMatter.quiet', ['id', 'tags', 'draft'])
        await waitFor(() => rest(container)?.textContent === 'relatedOther note · date2026-10-26', 2000)
        await settings(editor).set('frontMatter.quiet', [])
        await waitFor(() => rest(container)?.textContent?.startsWith('relatedOther note · id01JB7Q2M · tags') ?? false, 2000)
    })

    it('cuts a long line at the column’s edge, links first, the whole of it on hover', async () => {
        const md = '---\nid: X\ntitle: A long list of properties\nstatus: in review\nauthor: Theo Brockman\ntags: [design, editor, front matter, properties]\ndate: 2026-10-26\ndraft: true\nsource: "[[Field survey]]"\nrelated: "[[Other note]]"\n---\n\n# Short'
        const { editor, container } = make({ content: md, size: { width: 1000 } })
        await settled(editor)
        const line = rest(container)!
        // Links lead, so they are seen however narrow the column.
        expect([...line.querySelectorAll('.ezco-mde-fm-rest-key')].map((k) => k.textContent).slice(0, 2)).toEqual(['source', 'related'])
        // One line, cut with an ellipsis.
        expect(line.scrollWidth).toBeGreaterThan(line.clientWidth)
        expect(view(container).getBoundingClientRect().height).toBeLessThan(26)
        expect(line.title).toBe('source: Field survey · related: Other note · title: A long list of properties · status: in review · author: Theo Brockman · tags: design, editor, front matter, properties · date: 2026-10-26 · draft: true')
        expect(line.getAttribute('aria-label')).toContain(line.title)
    })

    it('shows nothing at all for front matter that is only an `id`', async () => {
        const { editor, container } = make({ content: '---\nid: 01JB7Q2M\n---\n\n# A' })
        await settled(editor)
        expect(rest(container)).toBeNull()
        expect(view(container).getBoundingClientRect().height).toBe(0)
        expect(getComputedStyle(container.querySelector('h1')!).marginTop).toBe('0px')
        // It is still there to go into.
        editor.commands.editFrontMatter()
        await waitFor(() => isOpen(container) && shown(container) === 'id: 01JB7Q2M', 2000)
    })

    it('draws again when the settings arrive after the note', async () => {
        const first = make({ content: SIX })
        await settled(first.editor)
        await settings(first.editor).set('frontMatter.summary', 'count')
        // A second editor reads the same files: drawn with the defaults
        // first, then as the files say once they are read.
        const { editor, container } = make({ content: SIX })
        await settingsOf(editor)!.ready
        await waitFor(() => rest(container)?.textContent === '5 properties', 2000)
    })

    it('folds and stays open by its own switch in an editor without settings', async () => {
        const { editor, container } = make({ content: '---\nid: X1\nstatus: done\n---\n\n# Body', settings: false })
        await settled(editor)
        expect(settingsOf(editor)).toBeNull()
        expect(isOpen(container)).toBe(false)
        const fold = () => actionsForNode(editor.state.doc.firstChild!, editor).find((a) => a.label === 'Collapse when not editing')!
        expect(fold().checked).toBe(true)
        fold().run({ editor, pos: 0, node: editor.state.doc.firstChild! })
        await waitFor(() => isOpen(container), 2000)
        expect(fold().checked).toBe(false)
        await userEvent.click(container.querySelector('h1')!)
        await frames()
        expect(isOpen(container)).toBe(true)
        fold().run({ editor, pos: 0, node: editor.state.doc.firstChild! })
        await waitFor(() => !isOpen(container), 2000)
        // Hidden at rest, the default without settings too (m5).
        expect(rest(container)?.classList.contains('is-hidden')).toBe(true)
        expect(rest(container)?.textContent).toBe('')
        // Nothing kept of its own: a new editor folds by the default.
        expect(Object.keys(localStorage).filter((k) => k.includes('front-matter'))).toEqual([])
    })

    it('stays open when told to, from the block action, and the choice is a setting', async () => {
        const { editor, container } = make({ content: '---\nid: X1\nstatus: done\n---\n\n# Body' })
        await settled(editor)
        expect(isOpen(container)).toBe(false)
        const fold = () => actionsForNode(editor.state.doc.firstChild!, editor).find((a) => a.label === 'Collapse when not editing')!
        expect(fold().checked).toBe(true)
        fold().run({ editor, pos: 0, node: editor.state.doc.firstChild! })
        await waitFor(() => isOpen(container), 2000)
        expect(fold().checked).toBe(false)
        expect(settings(editor).get('frontMatter.collapsed')).toBe(false)
        await waitFor(() => Object.keys(localStorage).some((k) => k.startsWith('ezco-settings:') && localStorage.getItem(k)!.includes('collapsed: false')), 2000)
        // The caret elsewhere, it stays open.
        await userEvent.click(container.querySelector('h1')!)
        await frames()
        expect(isOpen(container)).toBe(true)
        // The next editor opens the way this one was left.
        const next = make({ content: '---\nid: X2\nstatus: done\n---\n\n# Other' })
        await settled(next.editor)
        await waitFor(() => isOpen(next.container), 2000)
        fold().run({ editor, pos: 0, node: editor.state.doc.firstChild! })
        await waitFor(() => !isOpen(container), 2000)
        expect(settings(editor).get('frontMatter.collapsed')).toBe(true)
    })

    it('offers its own actions, shows what a property looks like while empty, and goes on Backspace', async () => {
        const { editor, container } = make({ content: '---\n---\n\n# Body' })
        await settled(editor)
        expect(actionsForNode(editor.state.doc.firstChild!, editor).map((a) => a.label)).toEqual(['Edit properties', 'Add property', 'Collapse when not editing', 'Delete'])
        editor.commands.editFrontMatter()
        await waitFor(() => inYaml(editor) && editor.view.hasFocus(), 2000)
        expect(view(container).querySelector('.ezco-mde-fm-placeholder')?.textContent).toBe('key: value')
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => editor.state.doc.firstChild?.type.name === 'heading', 2000)
        expect(getMarkdownContent(editor)).toBe('# Body')
    })

    it('has the same gutter menu at rest, open or selected whole: nothing turns into a heading', async () => {
        const { editor, container } = make({ content: '---\nid: X1\nstatus: done\n---\n\n# Body\n\nText.' })
        await settled(editor)
        const menu = () => document.querySelector<HTMLElement>('.ezco-mde-block-action-menu')
        const labels = () => menuLabels(menu()!)
        const expected = ['Edit properties', 'Add property', 'Collapse when not editing', 'Delete']
        await userEvent.click(editor.view.dom.querySelector('h1')!)
        await waitFor(() => container.querySelectorAll('.ezco-mde-block-icon').length >= 3, 2000)
        const glyph = [...container.querySelectorAll<HTMLElement>('.ezco-mde-block-icon')].find((g) => g.dataset.blockType === 'frontMatter')!
        await userEvent.click(glyph)
        await waitFor(() => !!menu(), 2000)
        expect(labels()).toEqual(expected)
        expect(isOpen(container)).toBe(false)
        expect(view(container).classList.contains('ProseMirror-selectednode')).toBe(true)
        expect(menu()!.querySelector('[role="menuitemcheckbox"]')?.getAttribute('aria-checked')).toBe('true')
        // "Edit properties" puts the caret in the YAML.
        await userEvent.click([...menu()!.querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item')].find((i) => i.textContent?.includes('Edit properties'))!)
        await waitFor(() => isOpen(container) && inYaml(editor) && editor.view.hasFocus(), 2000)
        const indicator = container.querySelector('.ezco-mde-block-action-btn') as HTMLElement
        await waitFor(() => indicator.style.opacity === '1' && indicator.dataset.blockType === 'frontMatter', 2000)
        await userEvent.click(indicator)
        await waitFor(() => !!menu(), 2000)
        expect(labels()).toEqual(expected)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
        expect(editor.state.doc.firstChild?.type.name).toBe('frontMatter')
    })
})

describe('Links in front matter', () => {
    const files = {
        'index.md': '---\nid: X\nrelated: "[[Other note]]"\n---\n\n# Index',
        'Other note.md': '# Other note\n\nThere.',
    }
    const open = (editor: MarkdownEditor) => editor.state.selection.$from.parent.type.name === 'frontMatter' && editor.view.hasFocus()

    it('completes `[[` in a value with the vault’s notes, and writes the quotes YAML needs', async () => {
        const { editor } = await editors.openVault(files, { path: 'index.md', services: ['resolver'], until: (e) => e.getText().includes('Index') })
        await frames()
        editor.commands.editFrontMatter()
        await waitFor(() => open(editor), 2000)
        const menu = () => document.querySelector<HTMLElement>('.ezco-mde-wikilink-menu')
        await userEvent.keyboard('{Enter}see: [[[[Oth')
        await waitFor(() => !!menu()?.textContent?.includes('Other note'), 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(editor).includes('see: "[[Other note]]"\n---'), 2000)
        // In a list, quoted too (Enter on the empty entry after it ends the
        // list); after a quote already typed, closed with the same quote.
        await userEvent.keyboard('{Enter}more:{Enter}- [[[[Oth')
        await waitFor(() => !!menu()?.textContent?.includes('Other note'), 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(editor).includes('more:\n  - "[[Other note]]"\n---'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(editor).includes('more:\n  - "[[Other note]]"\n  - \n---'), 2000)
        await userEvent.keyboard('{Enter}q: \'[[[[Oth')
        await waitFor(() => !!menu()?.textContent?.includes('Other note'), 3000)
        await userEvent.keyboard('{Tab}')
        await waitFor(() => getMarkdownContent(editor).includes('more:\n  - "[[Other note]]"\nq: \'[[Other note]]\'\n---'), 2000)
    })

    it('follows a link by ⌘/Ctrl-Enter in the YAML, and by a press on the resting line', async () => {
        const { editor } = await editors.openVault(files, { path: 'index.md', services: ['resolver'], until: (e) => e.getText().includes('Index') })
        await frames()
        editor.commands.editFrontMatter()
        await waitFor(() => open(editor), 2000)
        const text = editor.state.doc.firstChild!.textContent
        editor.commands.setTextSelection(1 + text.indexOf('Other') + 2)
        await userEvent.keyboard(mod('{Enter}'))
        await waitFor(() => filepath(editor) === 'Other note.md', 3000)
        expect(getMarkdownContent(editor)).toBe('# Other note\n\nThere.')

        const again = await editors.openVault(files, { path: 'index.md', services: ['resolver'], until: (e) => e.getText().includes('Index') })
        // The resting line's words (hidden by default since m5).
        await settingsOf(again.editor)?.set('frontMatter.summary', 'properties')
        await waitFor(() => !!again.container.querySelector('.ezco-mde-fm-rest .ezco-mde-wikilink'), 2000)
        await frames()
        const link = again.container.querySelector<HTMLElement>('.ezco-mde-fm-rest .ezco-mde-wikilink')!
        expect(link.textContent).toBe('Other note')
        await userEvent.click(link)
        await waitFor(() => filepath(again.editor) === 'Other note.md', 3000)
    })
})

describe('Writing front matter', () => {
    /** The caret in the front matter, the editor focused. */
    const inYaml = (editor: MarkdownEditor) => editor.state.selection.$from.parent.type.name === 'frontMatter' && editor.view.hasFocus()
    const dashes = () => document.querySelector<HTMLElement>('.ezco-mde-dashes-menu')
    const titles = () => [...document.querySelectorAll<HTMLElement>('.ezco-mde-dashes-menu .ezco-mde-slash-item-title')].map((t) => t.textContent)

    it('asks whether `---` on the first line is front matter or a divider, and makes the one chosen', async () => {
        const { editor } = await typing('')
        await userEvent.keyboard('---')
        await waitFor(() => !!dashes(), 2000)
        expect(titles()).toEqual(['Front matter', 'Divider'])
        // Still text until chosen: no divider was made.
        expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
        expect(editor.state.doc.firstChild?.textContent).toBe('---')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => editor.state.doc.firstChild?.type.name === 'frontMatter' && inYaml(editor), 2000)
        expect(dashes()).toBeNull()
        await userEvent.keyboard('title: Plan')
        await waitFor(() => getMarkdownContent(editor) === '---\ntitle: Plan\n---', 2000)

        // The other answer: a divider, as the input rule would have made.
        const other = await typing('')
        await userEvent.keyboard('---')
        await waitFor(() => !!dashes(), 2000)
        await userEvent.keyboard('{ArrowDown}{Enter}')
        await waitFor(() => other.editor.state.doc.firstChild?.type.name === 'horizontalRule', 2000)
        expect(dashes()).toBeNull()
    })

    it('leaves the dashes as text on Escape, and makes a divider at once anywhere else', async () => {
        const { editor } = await typing('')
        await userEvent.keyboard('---')
        await waitFor(() => !!dashes(), 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !dashes(), 2000)
        expect(editor.state.doc.firstChild?.textContent).toBe('---')
        // Not asked again until typed on.
        editor.commands.setTextSelection(2)
        editor.commands.setTextSelection(4)
        await new Promise((r) => setTimeout(r, 50))
        expect(dashes()).toBeNull()

        // In a second block the dashes are a divider, no question asked.
        const later = await typing('Text')
        await userEvent.keyboard('{Enter}---')
        await waitFor(() => later.editor.state.doc.childCount >= 2 && later.editor.state.doc.child(1).type.name === 'horizontalRule', 2000)
        expect(dashes()).toBeNull()

        // With front matter already, the first body line's dashes are a divider too.
        const has = make({ content: '---\nid: X\n---\n\nBody' })
        await waitFor(() => has.editor.state.doc.childCount === 2, 2000)
        await userEvent.click(has.editor.view.dom)
        has.editor.commands.setTextSelection(has.editor.state.doc.firstChild!.nodeSize + 1)
        await userEvent.keyboard('{Enter}{ArrowUp}---')
        await waitFor(() => has.editor.state.doc.content.content.some((n) => n.type.name === 'horizontalRule'), 2000)
        expect(dashes()).toBeNull()
    })

    it('comes from the slash menu: made and opened, or opened when the note has some', async () => {
        const { editor } = await typing('')
        await userEvent.keyboard('/front')
        await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => editor.state.doc.firstChild?.type.name === 'frontMatter' && inYaml(editor), 2000)
        await userEvent.keyboard('a: 1')
        await waitFor(() => getMarkdownContent(editor) === '---\na: 1\n---', 2000)
        // Again, from the body: the same block opens, the caret at its end.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => editor.state.selection.$from.parent.type.name === 'paragraph', 2000)
        await userEvent.keyboard('/front{Enter}')
        await waitFor(() => inYaml(editor), 2000)
        await userEvent.keyboard('{Enter}b: 2')
        await waitFor(() => getMarkdownContent(editor) === '---\na: 1\nb: 2\n---', 2000)
    })

    it('is given to every note when the host asks (`ensure`), empty, outside the undo history', async () => {
        const { editor } = make({ content: '# A', frontMatter: { ensure: true } })
        await waitFor(() => editor.state.doc.firstChild?.type.name === 'frontMatter', 2000)
        expect(getMarkdownContent(editor)).toBe('---\n---\n\n# A')
        editor.commands.undo()
        expect(getMarkdownContent(editor)).toBe('---\n---\n\n# A')

        const fs = memoryVfs({ 'a.md': '# A\n\nBody.' })
        const opened = make({ fs: { fs, filepath: 'a.md', autoSave: true }, frontMatter: { ensure: true } })
        await waitFor(() => opened.editor.state.doc.firstChild?.type.name === 'frontMatter', 3000)
        await new Promise((r) => setTimeout(r, 700))
        expect(await fs.readFile('a.md')).toBe('---\n---\n\n# A\n\nBody.')
    })
})

describe('Note identity', () => {
    async function openNote(fs: VfsInterface, path: string) {
        let n = 0
        const { editor } = make({
            fs: { fs, filepath: path, autoSave: true },
            frontMatter: { assignId: () => `ID${++n}` },
        })
        return editor
    }

    it('gives a note opened without an id one, saved and outside the undo history', async () => {
        const fs = memoryVfs({ 'a.md': '# A\n\nBody.' })
        const editor = await openNote(fs, 'a.md')
        await waitFor(() => documentId(editor) === 'ID1', 3000)
        await new Promise((r) => setTimeout(r, 700))
        expect(await fs.readFile('a.md')).toBe('---\nid: ID1\n---\n\n# A\n\nBody.')
        editor.commands.undo()
        expect(documentId(editor)).toBe('ID1')
    })

    it('adds the id to front matter that lacks one, and fills an empty `id:`', async () => {
        const fs = memoryVfs({ 'b.md': '---\ntitle: B\n---\n\nx', 'c.md': '---\nid:\ntitle: C\n---\n\nx' })
        const b = await openNote(fs, 'b.md')
        await waitFor(() => documentId(b) === 'ID1', 3000)
        expect(getMarkdownContent(b)).toBe('---\nid: ID1\ntitle: B\n---\n\nx')
        const c = await openNote(fs, 'c.md')
        await waitFor(() => documentId(c) === 'ID1', 3000)
        expect(getMarkdownContent(c)).toBe('---\nid: ID1\ntitle: C\n---\n\nx')
    })

    it('leaves a note that has one alone, and never writes without being asked', async () => {
        const fs = memoryVfs({ 'd.md': '---\nid: KEEP\n---\n\nx', 'e.md': '# E' })
        const d = await openNote(fs, 'd.md')
        await waitFor(() => documentId(d) === 'KEEP', 3000)
        const { editor: e } = make({ fs: { fs, filepath: 'e.md', autoSave: true } })
        await waitFor(() => e.getText().includes('E'), 3000)
        await new Promise((r) => setTimeout(r, 700))
        expect(await fs.readFile('d.md')).toBe('---\nid: KEEP\n---\n\nx')
        expect(await fs.readFile('e.md')).toBe('# E')
        expect(documentId(e)).toBeNull()
    })
})
