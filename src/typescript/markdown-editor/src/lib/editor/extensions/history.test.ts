// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from 'vitest/browser'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { md, trackEditors, waitFor } from '../../../test/utils'
import { loadHistory, markdownBlocks, markdownShape, undoParts, withFileBodies, withoutFileBodies } from './history'
import { diffDocs } from './history-diff'
import type { HistoryPanelStorage } from './history-panel'

const { openVault } = trackEditors()

// ------------------------------------------------------------------------------
// Undoing one change over the later ones (a three-way merge, by words)
// ------------------------------------------------------------------------------

describe('Undoing one change', () => {
    it('takes the change out whole when nothing came after it', () => {
        const result = undoParts('The plan is set.', 'The new plan is set for Monday.', 'The new plan is set for Monday.')
        expect(result.text).toBe('The plan is set.')
        expect(result.skipped).toEqual([])
        expect(result.applied.length).toBeGreaterThan(0)
    })

    it('keeps the later changes made elsewhere in the text', () => {
        const before = 'First line.\n\nSecond line.\n'
        const after = 'First line, edited.\n\nSecond line.\n'
        const now = 'First line, edited.\n\nSecond line, later.\n'
        const result = undoParts(before, after, now)
        expect(result.text).toBe('First line.\n\nSecond line, later.\n')
        expect(result.skipped).toEqual([])
    })

    it('leaves a part a later change touched, and says which', () => {
        const before = 'Ship it on Monday. Tell the team.'
        const after = 'Ship it on Tuesday. Tell the whole team.'
        // Later, "Tuesday" was changed again; "whole" stands as written.
        const now = 'Ship it on Wednesday. Tell the whole team.'
        const result = undoParts(before, after, now)
        expect(result.text).toBe('Ship it on Wednesday. Tell the team.')
        expect(result.applied.map((p) => p.text.trim()).filter(Boolean)).toEqual(['whole'])
        expect(result.skipped.map((p) => p.text)).toEqual(['Tuesday'])
    })

    it('refuses when every part was touched since', () => {
        const result = undoParts('A red door.', 'A blue door.', 'A green door.')
        expect(result.applied).toEqual([])
        expect(result.skipped.map((p) => p.text)).toEqual(['blue'])
        expect(result.text).toBe('A green door.')
    })

    it('takes out an inserted word that later words were written after, a space between', () => {
        expect(undoParts('one three', 'one two three', 'one two and a half three').text).toBe('one and a half three')
    })

    it('leaves an inserted word that later words were written right against', () => {
        const result = undoParts('one three', 'one two three', 'one twofold three')
        expect(result.applied.filter((p) => p.text.trim())).toEqual([])
        expect(result.text).toBe('one twofold three')
    })
})

// ------------------------------------------------------------------------------
// The drawing's regions
// ------------------------------------------------------------------------------

describe('What an entry changed, as regions', () => {
    it('finds two stretches apart as two regions, a word inside a paragraph inline', async () => {
        const { editor } = await openVault({ 'a.md': '# Plan\n\nWe ship on Monday.\n\nThe team is ready.\n' })
        // Before: the note as loaded; after: two words changed far apart.
        const before = editor.state.doc
        editor.commands.setContent('# Plan\n\nWe ship on Tuesday.\n\nThe whole team is ready.\n')
        const after = editor.state.doc
        const regions = diffDocs(before, after)
        expect(regions.length).toBe(2)
        expect(regions.every((r) => r.shape === 'inline')).toBe(true)
        expect(before.textBetween(regions[0].from, regions[0].to)).toBe('Monday')
        expect(regions[0].content.textBetween(0, regions[0].content.size)).toBe('Tuesday')
        expect(regions[1].to - regions[1].from).toBe(0)
        expect(regions[1].content.textBetween(0, regions[1].content.size)).toBe('whole ')
    })

    it('draws a paragraph added as a block', async () => {
        const { editor } = await openVault({ 'a.md': 'One.\n\nThree.\n' })
        const before = editor.state.doc
        editor.commands.setContent('One.\n\nTwo, new.\n\nThree.\n')
        const regions = diffDocs(before, editor.state.doc)
        expect(regions.length).toBe(1)
        expect(regions[0].shape).toBe('block')
        expect(regions[0].from).toBe(regions[0].to)
        expect(regions[0].content.firstChild?.textContent).toBe('Two, new.')
    })
})

// ------------------------------------------------------------------------------
// The panel over a vault's version log
// ------------------------------------------------------------------------------

/** A vault whose log's clock the test moves (each save its own minute). */
async function clockedVault(files: Record<string, string>) {
    let now = Date.UTC(2026, 10, 6, 12, 0)
    const vault = await Vault.open(memoryVfs(files), { versions: { now: () => now } })
    return { vault, later: (minutes: number) => (now += minutes * 60_000) }
}

async function saved(editor: any, text: string, events: { type: string }[]) {
    const saves = events.filter((e) => e.type === 'save').length
    editor.commands.focus('end')
    editor.commands.insertContent(text)
    await (editor.storage.persistence as any).save()
    await waitFor(() => events.filter((e) => e.type === 'save').length > saves, 3000)
}

const panelOf = (editor: any) => editor.storage.historyPanel as HistoryPanelStorage

describe('The history panel', () => {
    it('lists the saves as entries, newest first, grouping those close together', async () => {
        const { vault, later } = await clockedVault({ 'a.md': 'Start.' })
        const { editor, events } = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().length > 0 })
        later(30)
        await saved(editor, ' One.', events)
        later(1)
        await saved(editor, ' Two.', events)
        later(30)
        await saved(editor, ' Three.', events)
        const entries = await loadHistory(editor)
        // "Start." (the first version), then " One." and " Two." a minute
        // apart (one entry), then " Three." half an hour on.
        expect(entries.map((e) => e.after.trim())).toEqual(['Start. One. Two. Three.', 'Start. One. Two.', 'Start.'])
        expect(entries[1].count).toBe(2)
        expect(entries[1].before.trim()).toBe('Start.')
        expect(entries[0].name).toBe('You')
    })

    it('opens by its key, moves by the arrows, shows an entry drawn on the note as it was, and Escape goes back', async () => {
        const { vault, later } = await clockedVault({ 'a.md': 'The plan is set.' })
        const { editor, events, container } = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().length > 0 })
        later(30)
        await saved(editor, ' Ship it Monday.', events)
        later(30)
        await saved(editor, ' Tell the team.', events)
        editor.commands.focus()
        await userEvent.keyboard('{Control>}{Alt>}y{/Alt}{/Control}')
        await waitFor(() => panelOf(editor).state().open && panelOf(editor).state().entries.length === 3 && !panelOf(editor).state().busy, 3000)
        const panel = container.querySelector('.ezco-mde-history-panel') as HTMLElement
        expect(panel.getBoundingClientRect().width).toBeGreaterThan(150)
        // The focus on the newest; ↓ to the one before.
        await waitFor(() => (document.activeElement as HTMLElement)?.dataset.entry === panelOf(editor).state().entries[0].id, 2000)
        await userEvent.keyboard('{ArrowDown}')
        expect(panelOf(editor).state().selected).toBe(panelOf(editor).state().entries[1].id)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => panelOf(editor).state().shown === panelOf(editor).state().entries[1].id, 2000)
        // The note put aside, the copy in its place with " Ship it Monday." put in.
        const note = editor.view.dom as HTMLElement
        expect(note.getBoundingClientRect().height).toBe(0)
        const preview = container.querySelector('.ezco-mde-history-preview') as HTMLElement
        expect(preview.querySelector('.ezco-mde-suggestion-ins')?.textContent).toContain('Ship it Monday.')
        expect(panelOf(editor).state().drawn).toEqual({ struck: 0, inserted: 1, code: 0 })
        // Escape: the note back, the panel still open on the entry.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => panelOf(editor).state().shown === null, 2000)
        expect(note.getBoundingClientRect().height).toBeGreaterThan(0)
        expect(container.querySelector('.ezco-mde-history-preview')).toBeNull()
        expect(panelOf(editor).state().open).toBe(true)
        // Escape again: the panel goes, the focus is the note's.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !panelOf(editor).state().open, 2000)
        await waitFor(() => editor.view.hasFocus(), 2000)
    })

    it('restores a point as a new version, the log only growing', async () => {
        const { vault, later } = await clockedVault({ 'a.md': 'Alpha.' })
        const { editor, events, container } = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().length > 0 })
        later(30)
        await saved(editor, ' Beta.', events)
        later(30)
        await saved(editor, ' Gamma.', events)
        const versionsBefore = (await vault.versions.history('a.md')).length
        panelOf(editor).open()
        await waitFor(() => panelOf(editor).state().entries.length === 3 && !panelOf(editor).state().busy, 3000)
        // The oldest entry ("Alpha."), shown, then Restore.
        const rows = [...container.querySelectorAll<HTMLElement>('.ezco-mde-history-entry')]
        await userEvent.click(rows[2])
        await waitFor(() => panelOf(editor).state().shown === panelOf(editor).state().entries[2].id, 2000)
        const restore = [...container.querySelectorAll<HTMLButtonElement>('.ezco-mde-history-button')].find((b) => b.textContent === 'Restore this version')!
        await userEvent.click(restore)
        await waitFor(() => panelOf(editor).state().writes === 1 && !panelOf(editor).state().busy, 3000)
        expect(md(editor).trim()).toBe('Alpha.')
        const history = await vault.versions.history('a.md')
        expect(history.length).toBe(versionsBefore + 1)
        expect(new TextDecoder().decode(await vault.versions.read(history[0])).trim()).toBe('Alpha.')
        // The newest entry is the restore, said so.
        await waitFor(() => panelOf(editor).state().entries[0]?.restores === panelOf(editor).state().entries[3]?.id, 3000)
    })

    it('undoes one change under a later one, and refuses when the later one rewrote it', async () => {
        const { vault, later } = await clockedVault({ 'a.md': 'Ship it on Monday.' })
        const { editor, events } = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().length > 0 })
        later(30)
        await saved(editor, ' Tell the team.', events)
        later(30)
        await saved(editor, ' Bring cake.', events)
        panelOf(editor).open()
        await waitFor(() => panelOf(editor).state().entries.length === 3 && !panelOf(editor).state().busy, 3000)
        const entries = await loadHistory(editor)
        // Undo " Tell the team." alone: " Bring cake." stays.
        // " Bring cake." was written right against " Tell the team.": only its full stop touched it, no word.
        const result = undoParts(entries[1].before, entries[1].after, md(editor))
        expect(result.text.trim()).toBe('Ship it on Monday. Bring cake.')
        // Written elsewhere (before it, not against it): undone.
        expect(undoParts(entries[1].before, entries[1].after, `Note. ${entries[1].after}`).text.trim()).toBe('Note. Ship it on Monday.')
    })
})

describe('The history of a file shown as code', () => {
    it('draws an entry as text, its words struck and put in, and restores it', async () => {
        const { vault, later } = await clockedVault({ 'a.md': '# A', 'main.ts': 'export const answer = 41\n' })
        const { editor, events, persistence, container } = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().length > 0 })
        await persistence.loadFile('main.ts')
        await waitFor(() => !!persistence.codeView && events.some((e) => e.type === 'load' && e.path === 'main.ts'), 3000)
        later(30)
        const view = persistence.codeView!
        view.dispatch({ changes: { from: view.state.doc.length - 3, to: view.state.doc.length - 1, insert: '42' } })
        await persistence.save()
        await waitFor(async () => (await vault.fs.readFile('main.ts')) === 'export const answer = 42\n', 3000)
        panelOf(editor).open()
        await waitFor(() => panelOf(editor).state().entries.length === 2 && !panelOf(editor).state().busy, 3000)
        const row = container.querySelector('.ezco-mde-history-entry') as HTMLElement
        await userEvent.click(row)
        await waitFor(() => panelOf(editor).state().shown !== null, 2000)
        const code = container.querySelector('.ezco-mde-history-code') as HTMLElement
        expect(code.querySelector('.ezco-mde-suggestion-del')?.textContent).toBe('41')
        expect(code.querySelector('.ezco-mde-suggestion-ins')?.textContent).toBe('42')
        expect((container.querySelector('.ezco-mde-code-host') as HTMLElement).getBoundingClientRect().height).toBe(0)
        // The older entry restored: the code view's text, saved.
        await userEvent.keyboard('{Escape}')
        await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => panelOf(editor).state().shown === panelOf(editor).state().entries[1].id, 2000)
        const restore = [...container.querySelectorAll<HTMLButtonElement>('.ezco-mde-history-button')].find((b) => b.textContent === 'Restore this version')!
        await userEvent.click(restore)
        await waitFor(async () => (await vault.fs.readFile('main.ts')) === 'export const answer = 41\n', 3000)
        expect(persistence.codeView!.state.doc.toString()).toBe('export const answer = 41\n')
    })
})

describe('An entry drawn', () => {
    /** A note saved twice (`first`, then `second`, half an hour apart), the
     *  newer entry shown. */
    async function shown(first: string, second: string) {
        const { vault, later } = await clockedVault({ 'a.md': first })
        const opened = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().length > 0 })
        await vault.versions.head('a.md')
        later(30)
        opened.editor.commands.setContent(second, { contentType: 'markdown' } as any)
        await opened.persistence.save()
        panelOf(opened.editor).open()
        await waitFor(() => panelOf(opened.editor).state().entries.length === 2 && !panelOf(opened.editor).state().busy, 3000)
        await userEvent.click(opened.container.querySelector('.ezco-mde-history-entry') as HTMLElement)
        await waitFor(() => panelOf(opened.editor).state().shown !== null, 2000)
        return opened.container.querySelector('.ezco-mde-history-preview') as HTMLElement
    }

    it('strikes a list item taken out, as a block', async () => {
        const preview = await shown('# A\n\n- one\n- two\n- three\n', '# A\n\n- one\n- three\n')
        const struck = [...preview.querySelectorAll('.ezco-mde-suggestion-del')]
        expect(struck.map((n) => n.textContent)).toEqual(['two'])
        expect(struck[0].tagName).toBe('LI')
    })

    it('draws a change of the properties as a card after them', async () => {
        const preview = await shown('---\ntitle: First\n---\n\nText.\n', '---\ntitle: Second\n---\n\nText.\n')
        const card = preview.querySelector('.ezco-mde-suggestion-properties') as HTMLElement
        expect(card).not.toBeNull()
        expect(card.querySelector('.is-changed')?.textContent).toBe('title: Second')
        expect(card.querySelector('.ezco-mde-suggestion-del')?.textContent).toBe('title: First')
        expect(card.getBoundingClientRect().height).toBeGreaterThan(0)
    })
})

describe('Undoing one change keeps the note’s structure', () => {
    /** Undo `after` back to `before` over `now`, a block at a time, by the editor's parser. */
    async function undo(before: string, after: string, now: string) {
        const { editor } = await openVault({ 'a.md': '# A\n' })
        return undoParts(before, after, now, markdownBlocks(editor), markdownShape(editor))
    }

    it('a fence made of a paragraph, its language given since: refused whole, never half a fence', async () => {
        const result = await undo('Intro.\n\nhello world\n\nOutro.\n', 'Intro.\n\n```\nhello world\n```\n\nOutro.\n', 'Intro.\n\n```python\nhello world\n```\n\nOutro.\n')
        expect(result.applied).toEqual([])
        expect(result.text).toBe('Intro.\n\n```python\nhello world\n```\n\nOutro.\n')
    })

    it('a link whose address changed since: refused whole, no stray bracket', async () => {
        const result = await undo('See the docs today.\n', 'See [the docs](https://a.example) today.\n', 'See [the docs](https://b.example) today.\n')
        expect(result.applied).toEqual([])
        expect(result.text).toBe('See [the docs](https://b.example) today.\n')
    })

    it('emphasis in two places of a paragraph, one word rewritten since: the paragraph left whole', async () => {
        const result = await undo('Make it very clear and soon.\n', 'Make it *very* clear and *soon*.\n', 'Make it *very* clear and *today*.\n')
        expect(result.applied).toEqual([])
        expect(result.text).toBe('Make it *very* clear and *today*.\n')
    })

    it('emphasis whose word was rewritten since, inside the asterisks: the paragraph left whole, never `quite**`', async () => {
        const result = await undo('Make it very clear.\n', 'Make it *very* clear.\n', 'Make it **quite** clear.\n')
        expect(result.applied).toEqual([])
        expect(result.text).toBe('Make it **quite** clear.\n')
    })

    it('emphasis and a word in one paragraph, the word changed since: the emphasis undone, the word left and named', async () => {
        const result = await undo('Make it very clear, Ann.\n', 'Make it *very* clear, Bob.\n', 'Make it *very* clear, Cy.\n')
        expect(result.text).toBe('Make it very clear, Cy.\n')
        expect(result.skipped.map((p) => [p.text, p.why])).toEqual([['Bob', 'changed']])
    })

    it('one word of a sentence fixed since: the rest of the sentence undone, that word left', async () => {
        const result = await undo('Intro.\n', 'Intro. Quince ripens late in autumn.\n', 'Intro. Quince ripens early in autumn.\n')
        expect(result.text).toBe('Intro. early\n')
        expect(result.skipped.filter((p) => p.text.trim()).map((p) => [p.text, p.why])).toEqual([['late', 'changed']])
    })

    it('a table changed in its head and a row, the row changed since: the head undone, the row left whole', async () => {
        const result = await undo('| a | b |\n| - | - |\n| 1 | 2 |\n', '| x | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n', '| x | b |\n| - | - |\n| 1 | 2 |\n| 3 | 5 |\n')
        // The head's word (words alone) undone; the row (its pipes and line) left whole.
        expect(result.text).toBe('| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 5 |\n')
    })

    it('paragraphs made a list, an item changed since: never half a list', async () => {
        // An item's word rewritten right after its marker: the list left whole.
        expect((await undo('Milk\n\nEggs\n', '- Milk\n- Eggs\n', '- Milk\n- Bread\n')).text).toBe('- Milk\n- Bread\n')
        // An item's marker changed since (a task): the list left whole.
        const result = await undo('Milk\n\nEggs\n', '- Milk\n- Eggs\n', '- Milk\n- [ ] Eggs\n')
        expect(result.applied).toEqual([])
        expect(result.text).toBe('- Milk\n- [ ] Eggs\n')
    })

    it('a change in two paragraphs, one touched since: the other undone', async () => {
        const result = await undo('One here.\n\nTwo here.\n', 'One here, more.\n\nTwo here, more.\n', 'One here, more.\n\nTwo here, much more.\n')
        expect(result.text).toBe('One here.\n\nTwo here, much more.\n')
        expect(result.skipped.length).toBeGreaterThan(0)
    })
})

describe('The files named fences show', () => {
    it('are left out of the history’s texts, and put back as they are now', async () => {
        const note = '# A\n\n```main.ts\nexport const x = 1\n```\n\nText.\n'
        expect(withoutFileBodies(note)).toBe('# A\n\n```main.ts\n```\n\nText.\n')
        // An unnamed fence keeps its body.
        expect(withoutFileBodies('```ts\nconst y = 2\n```\n')).toBe('```ts\nconst y = 2\n```\n')
        const { editor } = await openVault({ 'a.md': note, 'main.ts': 'export const x = 1\n', 'other.ts': 'export const other = 3\n' }, { path: 'a.md' })
        await waitFor(() => editor.getText().includes('export const x'), 3000)
        // The note's own fence's body, and a fence the note no longer has read from its file.
        const filled = await withFileBodies(editor, '# Old\n\n```main.ts\n```\n\n```other.ts\n```\n')
        expect(filled).toContain('```main.ts\nexport const x = 1\n```')
        expect(filled).toContain('```other.ts\nexport const other = 3\n```')
    })

    it('are not rewound by a restore or an undo of the note', async () => {
        const { vault, later } = await clockedVault({ 'a.md': '# A\n\n```main.ts\n```\n\nOne.\n', 'main.ts': 'export const answer = 42\n' })
        const { editor, events, container } = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().includes('answer') })
        later(30)
        await saved(editor, ' Two.', events)
        later(30)
        await saved(editor, ' Three.', events)
        expect(await vault.fs.readFile('main.ts')).toBe('export const answer = 42\n')
        panelOf(editor).open()
        await waitFor(() => panelOf(editor).state().entries.length >= 2 && !panelOf(editor).state().busy, 3000)
        // No entry counts the fence's body (the file's text) as the note's words.
        expect(panelOf(editor).state().entries.every((e) => !e.excerpt.includes('answer'))).toBe(true)
        // The oldest restored, then undo of the newest: main.ts as it was.
        const rows = () => [...container.querySelectorAll<HTMLElement>('.ezco-mde-history-entry')]
        await userEvent.click(rows()[rows().length - 1])
        await waitFor(() => panelOf(editor).state().shown !== null, 2000)
        const act = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('.ezco-mde-history-button')].find((b) => b.textContent === label)!
        await userEvent.click(act('Restore this version'))
        await waitFor(() => panelOf(editor).state().writes === 1 && !panelOf(editor).state().busy, 3000)
        expect(await vault.fs.readFile('main.ts')).toBe('export const answer = 42\n')
        expect(md(editor)).toContain('export const answer = 42')
        // The restore itself undone: the text back to "One. Two. Three.".
        await waitFor(() => !!panelOf(editor).state().entries[0]?.restores, 3000)
        await userEvent.click(rows()[0])
        await waitFor(() => panelOf(editor).state().shown === panelOf(editor).state().entries[0].id, 2000)
        await userEvent.click(act('Undo this change'))
        await waitFor(() => panelOf(editor).state().writes === 2 && !panelOf(editor).state().busy, 3000)
        expect(md(editor)).toContain('One. Two. Three.')
        expect(await vault.fs.readFile('main.ts')).toBe('export const answer = 42\n')
    })
})

describe('An entry shown with code in it', () => {
    it('starts no language server and no worker for its fences', async () => {
        const { vault, later } = await clockedVault({ 'a.md': '# A\n\n```ts\nconst a: number = 1\n```\n', 'main.ts': 'export {}\n' })
        const { editor, persistence, container } = await openVault({}, { vault, path: 'a.md', services: ['versions'], until: (e) => e.getText().length > 0 })
        await vault.versions.head('a.md')
        later(30)
        editor.commands.setContent('# A\n\n```ts\nconst a: number = 2\n```\n\n```main.ts\nexport {}\n```\n', { contentType: 'markdown' } as any)
        await persistence.save()
        // Workers made from here on (a language server runs in one).
        const made: string[] = []
        const Original = window.Worker
        window.Worker = class extends Original {
            constructor(url: string | URL, options?: WorkerOptions) {
                super(url, options)
                made.push(String(url))
            }
        } as typeof Worker
        const { languageServers } = await import('@joinezco/codeblock')
        // The note's own fences may have theirs (main.ts, opened as a file).
        const servers = () => JSON.stringify(languageServers())
        try {
            panelOf(editor).open()
            await waitFor(() => panelOf(editor).state().entries.length === 2 && !panelOf(editor).state().busy, 3000)
            const before = servers()
            await userEvent.click(container.querySelector('.ezco-mde-history-entry') as HTMLElement)
            await waitFor(() => panelOf(editor).state().shown !== null && !panelOf(editor).state().busy, 3000)
            const preview = container.querySelector('.ezco-mde-history-preview') as HTMLElement
            await waitFor(() => preview.querySelectorAll('.cm-editor').length >= 1, 3000)
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            expect(made).toEqual([])
            // Nor any server the code block keeps (codeblock's `languageServers`).
            expect(servers()).toBe(before)
            expect(preview.querySelector('.cm-lsp, .cm-tooltip-lint')).toBeNull()
        } finally {
            window.Worker = Original
        }
    })
})
