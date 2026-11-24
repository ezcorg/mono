// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Where the browser keeps the vault (m3 `idb`)
// ==============================================================================
//
// The maintainer (operator messages m9, m10): Firefox's OPFS costs tens to
// hundreds of milliseconds per file on a real disk, so the demo's first open
// took a minute or more and the title bar's first search many seconds.
// Storage now keeps the vault in IndexedDB in Firefox and in the OPFS
// elsewhere; `?storage=` forces either. Nothing moves a vault between the
// two: switching is a recipe, Export vault, Clear vault, switch
// `storage.backend`, reload, Import vault.
//
// One side: nothing here is live. Each scenario opens the plain demo in a
// fresh context of its own (a fresh profile: the first open pays the
// snapshot's restore). Run Firefox with `--ff-disk` to measure what a
// person on a disk pays (tmpfs hides the OPFS's fsyncs).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { typeKeys, clickOn, waitFor, pinned } from './lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const { readZip } = await import(path.join(here, '..', '..', 'storage', 'dist', 'index.js'))

const engineOf = (page) => page.context().browser()?.browserType().name() ?? 'firefox'
const field = (page) => page.locator('.mac-titlebar .cm-toolbar-input').first()
const status = (page) => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-status')?.textContent ?? '')
const labels = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result-label')].map((r) => r.textContent ?? ''))

/** The plain demo at `query` in a fresh context; how long until the editor
 *  stood with its note. */
async function openDemo(t, query) {
    const context = await t.newContext()
    const page = await context.newPage()
    const t0 = Date.now()
    // (Pinned: the single editor without sharing, the page these were
    // written against; lib.mjs.)
    await page.goto(`${t.url}${pinned(query)}`, { waitUntil: 'domcontentloaded' })
    await waitFor(page, () => page.evaluate(() => !!window.editor && !!window.storageBackend && window.editor.getText().length > 0), 600_000, 'the demo to open')
    return { page, openMs: Date.now() - t0 }
}

/** The title bar's search as a person uses it: click, `query` typed, the
 *  rows of the notes that say it (the vault's index read every note). */
async function search(page, query, t) {
    await field(page).click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, query)
    const t0 = Date.now()
    let searching = false
    await waitFor(page, async () => {
        if ((await status(page)) === 'Searching…') searching = true
        return (await labels(page)).some((l) => /\.md\d+:/.test(l))
    }, 300_000, `rows of notes saying "${query}"`)
    const ms = Date.now() - t0
    t?.log(`"Searching…" ${searching ? 'shown' : 'not shown'} while it waited`)
    // A search that keeps one waiting says so.
    if (t && ms > 2000) t.expect(searching, `a ${ms} ms search says "Searching…" meanwhile`)
    await page.keyboard.press('Escape')
    return ms
}

/** The Commands mode by its key from the note, `name` typed, its row first. */
async function command(page, name) {
    // The last line put away: Escape in the field, or a click in the note
    // when the note has the focus (after an import opened one).
    if (await status(page)) {
        const inField = await page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input'))
        if (inField) await page.keyboard.press('Escape')
        else await page.locator('.mac-editor .tiptap.ProseMirror').first().click({ position: { x: 30, y: 10 } })
        await waitFor(page, async () => !(await status(page)), 3000, 'the status line to go')
    }
    await page.locator('.ezco-mde-body').first().click({ position: { x: 30, y: 10 } })
    await page.keyboard.press(engineOf(page) === 'firefox' ? 'Control+Alt+KeyP' : 'Control+Shift+KeyP')
    await waitFor(page, () => page.evaluate(() => document.activeElement?.placeholder === 'Commands'), 3000, 'the Commands mode')
    await typeKeys(page, name)
    await waitFor(page, async () => (await labels(page))[0] === name, 3000, `the row ${name}`)
}

/** What the status line says once it starts with one of `starts`. */
const said = (page, starts, ms) => waitFor(page, async () => {
    const line = await status(page)
    return starts.some((s) => line.startsWith(s)) ? line : null
}, ms, `the status line to say ${starts.join(' or ')}`)

/** `storage.backend` set to `backend` as a person does it: `Setting` typed
 *  in the field (its settings mode), `backend`, the arrows to its row and
 *  Enter, again until the preference follows (the choice cycles auto, opfs,
 *  indexeddb; a change of store puts a line in the title bar in place of
 *  the list, so each press starts from the field). Returns that line (the
 *  last one said), or ''. */
async function chooseStore(page, backend, beforeLeaving) {
    const pref = () => page.evaluate(() => localStorage.getItem('ezco-storage:backend') ?? 'auto')
    let line = ''
    for (let i = 0; i < 3 && (await pref()) !== backend; i++) {
        // Out of any mode and any line first (Escape, as often as it takes),
        // then into the field.
        const atRest = () => page.evaluate(() => !document.querySelector('.mac-titlebar .cm-toolbar-input').value.startsWith('settings/') && !document.querySelector('.mac-titlebar .cm-search-status'))
        for (let j = 0; j < 3 && !(await atRest()); j++) await page.keyboard.press('Escape')
        await waitFor(page, atRest, 3000, 'the field at rest')
        await field(page).click()
        await page.keyboard.press('Control+KeyA')
        await typeKeys(page, 'Setting')
        await waitFor(page, () => page.evaluate(() => document.activeElement?.value === 'settings/'), 3000, 'the settings mode')
        await typeKeys(page, 'backend')
        const rowAt = async () => (await labels(page)).findIndex((l) => l.startsWith('Storage › Backend'))
        await waitFor(page, async () => (await rowAt()) >= 0, 3000, 'the backend row')
        const selected = () => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result')].findIndex((r) => r.classList.contains('selected') || r.getAttribute('aria-selected') === 'true'))
        const at = await rowAt()
        for (let from = await selected(); from < at; from++) await page.keyboard.press('ArrowDown')
        for (let from = await selected(); from > at; from--) await page.keyboard.press('ArrowUp')
        const before = await pref()
        await page.keyboard.press('Enter')
        await waitFor(page, async () => (await pref()) !== before, 5000, 'the setting to change the preference')
        // A change to a store the vault is not in is said in the title bar,
        // once the list is drawn again; one back to it is not.
        const now = await pref()
        const resolved = now === 'auto' ? (engineOf(page) === 'firefox' ? 'indexeddb' : 'opfs') : now
        const where = await page.evaluate(() => window.storageBackend)
        line = resolved !== where ? await waitFor(page, () => status(page), 5000, 'the word on the change') : ''
        if (line && (await rowAt()) < 0) throw new Error('the word on the change took the settings list’s place')
    }
    await beforeLeaving?.()
    await page.keyboard.press('Escape')
    return line
}

/** What the title bar says on its own (a status line), within `ms`. */
const notice = (page, start, ms) => waitFor(page, async () => ((await status(page)).startsWith(start) ? status(page) : null), ms, `a status line "${start}…"`)

const forced = (backend) => ({
    name: `storage-forced-${backend}`,
    tags: ['storage'],
    async run(t) {
        t.step(`open the demo with ?storage=${backend}`)
        const { page, openMs } = await openDemo(t, `?storage=${backend}`)
        const where = await page.evaluate(() => ({ backend: window.storageBackend, restoreMs: window.storageOpenMs }))
        t.log(`first open: ${openMs} ms (the store opened, the snapshot restored, in ${where.restoreMs} ms); the vault is in ${where.backend}`)
        t.eq(where.backend, backend, 'the vault is in the store asked for')
        await t.shot(page, 'opened')
        t.step('the title bar finds notes by their text')
        const ms = await search(page, 'storage', t)
        t.log(`first title-bar search: ${ms} ms after the last key`)
        t.eq(await page.evaluate(() => [...document.querySelectorAll('.dev-subtitle')].map((e) => e.textContent).find((x) => x?.startsWith('vault in'))), `vault in ${backend === 'opfs' ? 'the OPFS' : 'IndexedDB'}`, 'the header says which store')
        await t.shot(page, 'searched')
    },
})

export const scenarios = [
    forced('indexeddb'),
    forced('opfs'),
    {
        name: 'storage-switch-without-recipe',
        tags: ['storage'],
        async run(t) {
            const { page } = await openDemo(t, '')
            const first = await page.evaluate(() => window.storageBackend)
            const target = first === 'indexeddb' ? 'opfs' : 'indexeddb'
            const names = { opfs: 'the OPFS', indexeddb: 'IndexedDB' }
            t.step(`flip storage.backend to ${target}, nothing else`)
            const told = await chooseStore(page, target, () => t.shot(page, 'flipped'))
            t.log(told)
            t.expect(told.startsWith(`The next reload opens ${names[target]}`), 'the change is said in the title bar')
            t.expect(/Export vault and Clear vault now, then reload and use Import vault/.test(told), 'with the recipe')
            t.step('reload')
            await page.reload({ waitUntil: 'domcontentloaded' })
            await waitFor(page, () => page.evaluate(() => !!window.editor && !!window.storageBackend), 600_000, 'the demo to open again')
            t.eq(await page.evaluate(() => window.storageBackend), target, 'the other store')
            const at = await notice(page, `Your vault in ${names[first]} has `, 30_000)
            t.log(at)
            t.expect(new RegExp(`this is ${names[target]}'s`).test(at), 'the open says whose vault this is')
            await t.shot(page, 'reopened')
        },
    },
    {
        name: 'storage-switch-recipe',
        tags: ['storage'],
        async run(t) {
            const { page, openMs } = await openDemo(t, '')
            const first = await page.evaluate(() => window.storageBackend)
            const target = first === 'indexeddb' ? 'opfs' : 'indexeddb'
            const names = { opfs: 'the OPFS', indexeddb: 'IndexedDB' }
            t.log(`opened in ${openMs} ms, the vault in ${first}; switching to ${target}`)
            t.eq(first, engineOf(page) === 'firefox' ? 'indexeddb' : 'opfs', 'the engine’s store by default')

            // The link previews' fetches are refused: the editor's cache of
            // them (`.vault/state/`) is written whenever one lands, before or
            // after the import, and is not what this compares.
            await page.route('**/__preview**', (route) => route.abort())

            t.step(`storage.backend set explicitly to ${first}, the store it is in`)
            t.log(await chooseStore(page, first))

            t.step('type a line of one’s own')
            const words = `Typed before the switch ${Math.random().toString(36).slice(2, 7)}.`
            // Clicked until the note holds the focus, as a person clicks
            // again when the caret does not show.
            for (let i = 0; i < 3; i++) {
                // The note's own last paragraph (a comment card is an
                // `.ezco-mde-body` too).
                await clickOn(page, page.locator('.mac-editor .tiptap.ProseMirror').first().locator(':scope > p').filter({ hasText: /\S/ }).last())
                if (await page.evaluate(() => document.activeElement === window.editor.view.dom)) break
            }
            await page.keyboard.press('Control+End')
            await page.keyboard.press('Enter')
            await typeKeys(page, words)
            await waitFor(page, () => page.evaluate(() => !window.editor.storage.persistence.unsaved()), 15_000, 'the note saved')
            t.expect(await page.evaluate((w) => window.editor.getText().includes(w), words), 'the line is in the note')
            t.log(`the note is ${await page.evaluate(() => window.editor.storage.persistence.options.filepath)}`)

            t.step('Export vault')
            await command(page, 'Export vault')
            const [download] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), page.keyboard.press('Enter')])
            const archive = path.join(here, '..', 'tmp', 'scenarios', `${t.browser}-${download.suggestedFilename()}`)
            fs.mkdirSync(path.dirname(archive), { recursive: true })
            await download.saveAs(archive)
            t.log(await said(page, ['Exported'], 10_000))
            await t.shot(page, 'exported')

            t.step('Clear vault: asked what is lost, then Enter')
            await command(page, 'Clear vault')
            await page.keyboard.press('Enter')
            // The question is asked in the list now (mission 4, B5: the field says
            // a word, the act and Cancel are rows, the detail a row's line).
            const detail = await said(page, ['Deletes all'], 5000)
            t.log(detail)
            t.expect(/version-log|notes and other files/.test(detail), 'the question says what is lost')
            await t.shot(page, 'clear-asked')
            await page.keyboard.press('Enter')
            t.log(await said(page, ['Cleared the vault'], 60_000))
            t.eq(await page.evaluate(() => window.editor.getText()), '', 'the note is gone')

            t.step(`switch storage.backend to ${target} in the palette's settings`)
            t.log(await chooseStore(page, target, () => t.shot(page, 'switched')))
            t.log(`storage's preference: ${await page.evaluate(() => localStorage.getItem('ezco-storage:backend'))}`)

            t.step('reload')
            await page.reload({ waitUntil: 'domcontentloaded' })
            await waitFor(page, () => page.evaluate(() => !!window.editor && !!window.storageBackend), 120_000, 'the demo to open again')
            t.eq(await page.evaluate(() => window.storageBackend), target, 'the vault is in the store switched to')
            t.eq(await page.evaluate(() => window.editor.getText()), '', 'and empty there (a cleared demo seeds nothing)')
            t.eq(await field(page).inputValue(), '', 'the field names no file (there is none)')
            // The settings mode says which store is in use, beside the row.
            await field(page).click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'Setting')
            await waitFor(page, () => page.evaluate(() => document.activeElement?.value === 'settings/'), 3000, 'the settings mode')
            await typeKeys(page, 'backend')
            const aside = await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result')].find((r) => r.querySelector('.cm-search-result-label')?.textContent?.startsWith('Storage › Backend'))?.querySelector('.cm-search-result-aside')?.textContent ?? null), 3000, 'the row and its word')
            const backendLabel = (await labels(page)).find((l) => l.startsWith('Storage › Backend'))
            t.log(`${backendLabel} · ${aside}`)
            t.eq(aside, `in use: ${names[target]}`, 'beside the row: the store in use')
            t.expect(backendLabel?.toLowerCase().endsWith(target), 'the row says the store chosen')
            await t.shot(page, 'setting-after-reload')
            await page.keyboard.press('Escape')
            await t.shot(page, 'reloaded')

            t.step('Import vault')
            await command(page, 'Import vault')
            const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')])
            const t0 = Date.now()
            await chooser.setFiles(archive)
            const progress = new Set()
            const imported = await waitFor(page, async () => {
                const line = await status(page)
                if (line.startsWith('Importing…')) progress.add(line)
                return line.startsWith('Imported') || line.startsWith('Not imported') ? line : null
            }, 300_000, 'the import to end')
            t.log(`progress seen: ${JSON.stringify([...progress])}`)
            if (Date.now() - t0 > 3000) t.expect(progress.size > 1, 'a long import says how far it is')
            t.log(`${imported} (${Date.now() - t0} ms)`)
            t.expect(imported.startsWith('Imported'), 'the archive is imported')
            // The vault was opened empty, with no note: test.md by the
            // title bar's search, as a person opens it.
            await waitFor(page, async () => {
                if (await status(page)) await page.keyboard.press('Escape')
                await field(page).click()
                await page.keyboard.press('Control+KeyA')
                await typeKeys(page, 'test.md')
                // Up to a minute: a search over Firefox's OPFS on a disk reads
                // every hit's file (~13 s here), and typing again restarts it.
                const row = await waitFor(page, async () => (await labels(page)).some((l) => l.startsWith('test.md')), 60_000, 'the row test.md').catch(() => false)
                if (!row) return false
                await page.locator('.mac-titlebar .cm-search-result-label', { hasText: /^test\.md/ }).first().click()
                return waitFor(page, () => page.evaluate((w) => window.editor.getText().includes(w), words), 20_000, 'the typed line back in the note').catch(() => false)
            }, 300_000, 'test.md opened, the typed line in it')
            await t.shot(page, 'imported')

            t.step('the vault against the archive (an export of it, entry by entry)')
            await command(page, 'Export vault')
            // Reading every file back out of Firefox's OPFS takes a while.
            const [again] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), page.keyboard.press('Enter')])
            const after = `${archive}.after.zip`
            await again.saveAs(after)
            const read = async (file) => new Map((await readZip(new Uint8Array(fs.readFileSync(file)))).map((e) => [e.path, e.kind === 'dir' ? 'dir' : Buffer.from(e.data).toString('base64')]))
            const a = await read(archive)
            const b = await read(after)
            const differ = [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p) !== b.get(p))
            t.log(`${a.size} entries exported, ${b.size} after; differing: ${JSON.stringify(differ)}`)
            // Only the `storage.backend` value may differ (the switch, in the
            // settings file and its last-good copy); every other byte of
            // every entry, `.settings/` included, as exported.
            const valueless = (text) => text.replace(/(backend:\s*)(auto|opfs|indexeddb)/g, '$1…').replace(/("backend":\s*")(auto|opfs|indexeddb)"/g, '$1…"')
            const text = (m, p) => (m.get(p) === undefined || m.get(p) === 'dir' ? m.get(p) : valueless(Buffer.from(m.get(p), 'base64').toString('utf8')))
            const unexpected = differ.filter((p) => text(a, p) !== text(b, p))
            t.eq(unexpected, [], 'every entry as exported but the storage.backend value')
            t.expect(differ.every((p) => p.startsWith('.settings/')), 'what differs is in the settings')

            t.step('reload again: still there')
            await page.reload({ waitUntil: 'domcontentloaded' })
            await waitFor(page, () => page.evaluate((w) => !!window.editor && window.editor.getText().includes(w), words), 120_000, 'the note with the typed line')
            t.eq(await page.evaluate(() => window.storageBackend), target, 'the vault stays in the store switched to')
            t.eq(await page.evaluate(() => localStorage.getItem('ezco-storage:backend')), target, 'the preference names it')
            t.log(`first title-bar search in ${target}: ${await search(page, 'storage', t)} ms`)
            await t.shot(page, 'after')
        },
    },
]
