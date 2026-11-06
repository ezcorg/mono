// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 5, stream `eznote-2`: the TypeScript worker stops when its last
// fence is gone
// ==============================================================================
//
// The maintainer's answer 2 ("Why wouldn't these just be fixed?") on the
// fourth mission's open item: the TypeScript language server, started by a
// ```ts fence, lived as long as the page (721 MiB PSS in eznote with every
// tab closed). Now codeblock counts the code views using it and terminates
// its worker a stop delay after the last one goes (500 ms on the demo's
// `?timing=fast`, 5 s otherwise).
//
// What the page holds is read from the test surface's `languageServers`
// (codeblock's own count): a process is not visible to the harness. The
// memory itself was measured in eznote (m5-eznote-2.md).
//
// The page is the plain demo (`test.md`, which has a ```javascript fence
// and two TypeScript file windows), no sharing: nothing here is live.

import { clickAt, fileOpen, focusedFieldAnswered, frames, idle, markdownOf, openFile, selectionRead, typeKeys, waitFor } from './lib.mjs'

const tag = () => Math.random().toString(36).slice(2, 6)

/** The page's TypeScript server, as codeblock counts it, or null. */
const tsServer = (page) =>
    page.evaluate(() => window.editor.storage.testing.state().languageServers.find((s) => s.language === 'javascript') ?? null)

/** Until the server runs with `views` code views using it. The first
 *  start loads the compiler and the demo's project in a worker: seconds. */
const running = (t, page, views, message) =>
    t.within(page, async () => {
        const s = await tsServer(page)
        return s?.state === 'running' && s.views === views
    }, 60_000, message)

/** Until the page holds no TypeScript server. */
const stopped = (t, page, message) => t.within(page, async () => (await tsServer(page)) === null, 10_000, message)

async function createNote(page, name) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    const selected = () => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected')?.textContent.trim() ?? '')
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result')].some((r) => /Create new file/.test(r.textContent))), 8000, 'the Create new file row')
    for (let i = 0; i < 8 && !/Create new file/.test(await selected()); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await field.inputValue()).includes(name) && (await page.evaluate(() => window.editor.getText().trim() === '')), 20_000, 'the new note')
    await fileOpen(page, name)
}

/** "```" where the caret is, the field named `ts`, the code typed. */
async function typeTsFence(t, page, code) {
    await typeKeys(page, '```')
    await t.within(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 3000, 'the fence’s field takes the focus')
    await typeKeys(page, 'ts')
    await focusedFieldAnswered(page)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await t.within(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-content')), 3000, 'the caret in the code')
    await frames(page)
    await idle(page)
    await typeKeys(page, code)
    await idle(page)
}

/** A click at the end of the note's first paragraph (the one before the
 *  fence), the editor holding the caret there. */
async function clickFirstParagraphEnd(page) {
    const pt = await page.evaluate(() => {
        const p = document.querySelector('.ezco-mde-body p')
        const r = document.createRange()
        r.selectNodeContents(p)
        const rect = [...r.getClientRects()].at(-1)
        return { x: rect.right - 1, y: rect.top + rect.height / 2 }
    })
    await clickAt(page, pt.x, pt.y)
    await waitFor(page, () => page.evaluate(() => window.editor.view.hasFocus()), 2000, 'the note to take the focus')
    await selectionRead(page)
}

export const scenarios = [
    {
        name: 'accept-eznote-2-ts-server-stops-with-last-fence',
        tags: ['accept', 'eznote-2', 'codeblock'],
        async run(t) {
            const page = await t.side('reader', '')
            const name = `ts-${tag()}.md`

            t.step('a new note, a paragraph, a ```ts fence: the server starts')
            await createNote(page, name)
            await typeKeys(page, 'Before the fence.')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, 'const answer: number = 42')
            t.log(`the server: ${JSON.stringify(await tsServer(page))}`)
            await running(t, page, 1, 'the TypeScript server runs, one view using it')
            await t.shots('fence-typed')

            t.step('the fence deleted (the paragraph to the end selected, Backspace): the server stops')
            await clickFirstParagraphEnd(page)
            await page.keyboard.press('Control+Shift+End')
            await page.keyboard.press('Backspace')
            await idle(page)
            t.expect(!(await markdownOf(page)).includes('```'), 'the note holds no fence')
            await stopped(t, page, 'the TypeScript server stopped with its last fence')
            await t.shots('fence-deleted')

            t.step('a fence typed again: a new server starts')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, 'let again = 1')
            await running(t, page, 1, 'a new TypeScript server runs')

            await t.shots('typed-again')
        },
    },
    {
        name: 'accept-eznote-2-ts-server-stops-when-notes-change',
        tags: ['accept', 'eznote-2', 'codeblock'],
        async run(t) {
            const page = await t.side('reader', '')
            const name = `ts-${tag()}.md`
            t.step('a new note with a ```ts fence: the server starts')
            await createNote(page, name)
            await typeTsFence(t, page, 'const answer: number = 42')
            await running(t, page, 1, 'the TypeScript server runs, one view using it')

            t.step('test.md opened: its own ```javascript fence and file windows use the server')
            await openFile(page, 'test.md')
            await fileOpen(page, 'test.md')
            await t.within(page, async () => (await tsServer(page))?.state === 'running', 60_000, 'test.md’s code keeps a TypeScript server running')
            t.log(`on test.md: ${JSON.stringify(await tsServer(page))}`)

            t.step('a note with no code: no fence on the page, the server stops')
            await createNote(page, `plain-${tag()}.md`)
            await typeKeys(page, 'Only prose here.')
            await idle(page)
            await stopped(t, page, 'no TypeScript server on a note with no code')
            await t.shots('no-code')

            t.step('back to the note: the fence drawn again starts it')
            await openFile(page, name)
            await fileOpen(page, name)
            await running(t, page, 1, 'the TypeScript server runs again for the note’s fence')
            await t.shots('back')
        },
    },
]

// ==============================================================================
// The acceptance pass (2026-11-06): the item as the maintainer does it, and
// three neighbours
// ==============================================================================
//
// The demo's walk: a ```ts fence with a type error, its diagnostic seen,
// the fence deleted, another note, back, a new fence typed. Then what a
// person tries next: two fences and one deleted (the other must keep its
// server and its diagnostics), a fence inside a list item, and Undo
// bringing a deleted fence back (its server must start again).

/** The diagnostics drawn in the note's code views (CodeMirror's lint
 *  ranges), errors and warnings. */
const diagnosticsDrawn = (page) =>
    page.evaluate(() => document.querySelectorAll('.ezco-mde-body .cm-editor .cm-lintRange-error, .ezco-mde-body .cm-editor .cm-lintRange-warning').length)

/** Until at least one diagnostic is drawn in the note's code. */
const diagnosed = (t, page, message) => t.within(page, async () => (await diagnosticsDrawn(page)) > 0, 30_000, message)

/** The type error every case types: a string where a number is declared. */
const BAD = "const answer: number = 'forty-two'"

export const acceptanceCases = [
    {
        name: 'accept-eznote-2-demo-walk',
        tags: ['accept', 'eznote-2', 'codeblock'],
        async run(t) {
            const page = await t.side('reader', '')
            const name = `walk-${tag()}.md`

            t.step('a new note, a paragraph, a ```ts fence with a type error: a diagnostic is drawn')
            await createNote(page, name)
            await typeKeys(page, 'Before the fence.')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, BAD)
            await running(t, page, 1, 'the TypeScript server runs, one view using it')
            await diagnosed(t, page, 'the type error is underlined')
            t.log(`diagnostics drawn: ${await diagnosticsDrawn(page)}`)
            await t.shots('diagnostic')

            t.step('the fence deleted: the server stops')
            await clickFirstParagraphEnd(page)
            await page.keyboard.press('Control+Shift+End')
            await page.keyboard.press('Backspace')
            await idle(page)
            t.expect(!(await markdownOf(page)).includes('```'), 'the note holds no fence')
            await stopped(t, page, 'the TypeScript server stopped with its last fence')

            t.step('another note (prose only), then back: still no server')
            await createNote(page, `plain-${tag()}.md`)
            await typeKeys(page, 'Only prose.')
            await idle(page)
            t.eq(await tsServer(page), null, 'no TypeScript server on the prose note')
            await openFile(page, name)
            await fileOpen(page, name)
            await idle(page)
            t.eq(await tsServer(page), null, 'no TypeScript server back on the note, which has no fence now')
            await t.shots('back-no-fence')

            t.step('a new fence typed: a new server starts and diagnoses')
            await clickFirstParagraphEnd(page)
            await page.keyboard.press('Control+End')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, BAD)
            await running(t, page, 1, 'a new TypeScript server runs for the new fence')
            await diagnosed(t, page, 'the new fence’s type error is underlined')
            await t.shots('new-fence-diagnostic')
        },
    },
    {
        name: 'accept-eznote-2-two-fences-delete-one',
        tags: ['accept', 'eznote-2', 'codeblock'],
        async run(t) {
            const page = await t.side('reader', '')
            t.step('two ```ts fences, a paragraph between: two views on one server')
            await createNote(page, `two-${tag()}.md`)
            await typeKeys(page, 'First.')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, 'const first = 1')
            await running(t, page, 1, 'the server runs for the first fence')
            // Out of the first fence (ArrowDown off its last line), a
            // paragraph, the second fence.
            await page.keyboard.press('Control+End')
            await page.keyboard.press('ArrowDown')
            await idle(page)
            await typeKeys(page, 'Second.')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, BAD)
            t.log(`two fences: ${JSON.stringify(await tsServer(page))}; markdown ${JSON.stringify(await markdownOf(page))}`)
            await running(t, page, 2, 'two views use the server')
            await diagnosed(t, page, 'the second fence’s type error is underlined')
            await t.shots('two-fences')

            t.step('the second fence deleted (from the end of "Second." to the end): one view, still running')
            const pt = await page.evaluate(() => {
                const p = [...document.querySelectorAll('.ezco-mde-body p')].find((e) => e.textContent.trim() === 'Second.')
                const r = document.createRange()
                r.selectNodeContents(p)
                const rect = [...r.getClientRects()].at(-1)
                return { x: rect.right - 1, y: rect.top + rect.height / 2 }
            })
            await clickAt(page, pt.x, pt.y)
            await selectionRead(page)
            await page.keyboard.press('Control+Shift+End')
            await page.keyboard.press('Backspace')
            await idle(page)
            t.eq(((await markdownOf(page)).match(/```/g) ?? []).length, 2, 'one fence left (two ``` lines)')
            await running(t, page, 1, 'the server runs, one view using it')

            t.step('a type error typed into the remaining fence: still diagnosed')
            await page.locator('.ezco-mde-body .cm-content').first().click()
            await page.keyboard.press('Control+End')
            await page.keyboard.press('Enter')
            await typeKeys(page, BAD)
            await idle(page)
            await diagnosed(t, page, 'the remaining fence’s new type error is underlined')
            t.eq((await tsServer(page))?.views, 1, 'one view still')
            await t.shots('one-left')
        },
    },
    {
        name: 'accept-eznote-2-fence-in-list-item',
        tags: ['accept', 'eznote-2', 'codeblock'],
        async run(t) {
            const page = await t.side('reader', '')
            t.step('a list item holding a ```ts fence')
            await createNote(page, `list-${tag()}.md`)
            await typeKeys(page, 'Intro.')
            await page.keyboard.press('Enter')
            await typeKeys(page, '- an item')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, BAD)
            const md = await markdownOf(page)
            t.log(`markdown: ${JSON.stringify(md)}`)
            t.expect(/^\s+```ts/m.test(md), 'the fence is inside the list (indented)')
            // Fix round 2: the empty item the Enter made gives its place to
            // the fence, which goes under "an item" (no empty bullet).
            t.expect(!/^\s*-\s*$/m.test(md), 'no empty bullet above the fence')
            t.expect(/- an item\n\n {2}```ts/.test(md), 'the fence is under "an item"')
            await running(t, page, 1, 'the server runs for the list’s fence')
            await diagnosed(t, page, 'the list fence’s type error is underlined')
            await t.shots('list-fence')

            t.step('the list deleted (from the end of "Intro." to the end): the server stops')
            await clickFirstParagraphEnd(page)
            await page.keyboard.press('Control+Shift+End')
            await page.keyboard.press('Backspace')
            await idle(page)
            t.expect(!(await markdownOf(page)).includes('```'), 'the note holds no fence')
            await stopped(t, page, 'the server stopped with the list’s fence')
            await t.shots('list-deleted')
        },
    },
    {
        name: 'accept-eznote-2-undo-brings-fence-back',
        tags: ['accept', 'eznote-2', 'codeblock'],
        async run(t) {
            const page = await t.side('reader', '')
            t.step('a ```ts fence with a type error, deleted, the server stopped')
            await createNote(page, `undo-${tag()}.md`)
            await typeKeys(page, 'Before.')
            await page.keyboard.press('Enter')
            await typeTsFence(t, page, BAD)
            await running(t, page, 1, 'the server runs')
            await diagnosed(t, page, 'the type error is underlined')
            await clickFirstParagraphEnd(page)
            await page.keyboard.press('Control+Shift+End')
            await page.keyboard.press('Backspace')
            await idle(page)
            await stopped(t, page, 'the server stopped with the fence')

            t.step('Undo: the fence back, a server for it, the diagnostic again')
            await page.keyboard.press('Control+KeyZ')
            await idle(page)
            t.expect((await markdownOf(page)).includes('```ts'), 'the fence is back')
            // Fix round 2: Undo restores the selection the deletion had
            // (end of "Before." to the end; Firefox keeps it, Chromium
            // collapses it). It may hold the code, never the window's
            // chrome (Firefox drew it blue over the tab, ×, + and the line
            // number, and copied them).
            const after = await page.evaluate(() => ({ sel: window.editor.state.selection.toJSON(), dom: String(getSelection()) }))
            t.log(`after Undo: ${JSON.stringify(after)}`)
            t.expect(!/[×+]|^1$/m.test(after.dom), `the selection holds none of the code window's chrome (${JSON.stringify(after.dom)})`)
            await running(t, page, 1, 'a server runs for the restored fence')
            await diagnosed(t, page, 'the restored fence’s type error is underlined')
            await t.shots('undone')
        },
    },
]
scenarios.push(...acceptanceCases)
