// ==============================================================================
// The storage switch recipe, as the maintainer asked for it (acceptance, idb)
// ==============================================================================
//
// "Export vault", "Clear vault" (its confirmation), the setting
// `storage.backend` switched in the settings mode, a reload, "Import vault"
// from the archive just downloaded; then the vault must be what it was: a
// note of one's own with edits and a comment, the demo's notes, and the
// archive exported again holding the same files (bar the settings file the
// switch wrote and the link-preview cache's timestamps).
//
// It runs in a fresh context of its own (`t.newContext()`), not the host's
// persistent Firefox profile: the recipe moves the vault to the other store,
// and a persistent profile left on it would change every later scenario.
// The switch goes to the store the browser does not pick by itself:
// IndexedDB in Chromium, the OPFS in Firefox.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { typeKeys, fileOpen, frames, idle, ready, titleBarOf, waitFor } from './lib.mjs'

const field = (page) => page.locator('.mac-titlebar .cm-toolbar-input').first()
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].filter((r) => r.getBoundingClientRect().height > 0).map((r) => r.textContent ?? ''))
const textOf = (page) => page.evaluate(() => window.editor.getText())
// What the title bar's dropdown says (its messages are not result rows).
const said = async (page) => (await titleBarOf(page)).rows
const bodyHas = (page, s) => page.evaluate((s) => document.body.innerText.includes(s), s)

/** The title bar: select what it holds, type `text`, click the row `want`. */
async function titleBar(page, text, want) {
    await page.keyboard.press('Escape')
    await field(page).click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, text)
    await waitFor(page, async () => (await rows(page)).some((r) => r.includes(want)), 10_000, `the row "${want}"`)
    // Enter on the first row, as the keyboard person does; a click on a
    // row further down.
    if ((await rows(page))[0]?.includes(want)) await page.keyboard.press('Enter')
    else await page.locator('.cm-search-result-label', { hasText: want }).first().click()
}

/** A note by the title bar's search, retried while the search has no row
 *  for it yet (Firefox's OPFS takes a while after a load). */
async function openNote(page, name, ms = 300_000) {
    await waitFor(page, async () => {
        await page.keyboard.press('Escape')
        await field(page).click()
        await page.keyboard.press('Control+KeyA')
        await typeKeys(page, name)
        // A search over Firefox's OPFS on a disk takes ~13 s after the
        // import (every hit's file read for its line; "Searching…" says so
        // meanwhile): typing it again every 4 s restarted it for ever.
        const found = await waitFor(page, async () => (await rows(page)).some((r) => r.startsWith(name)), 60_000, name).catch(() => false)
        if (!found) return false
        await page.keyboard.press('Enter')
        return true
    }, ms, `${name} by the search`)
    // Open: the persistence's file is it, loaded, its code blocks' files
    // read (the title field naming it says only what was typed).
    await fileOpen(page, name, 60_000)
    await frames(page)
}

/** The settings mode, filtered to the storage backend's row: its words. */
async function backendRow(page) {
    await page.keyboard.press('Escape')
    await field(page).click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.press('Backspace')
    await page.locator('.cm-search-result-label', { hasText: /^Settings$/ }).first().click()
    await typeKeys(page, 'storage')
    await waitFor(page, async () => (await rows(page)).some((r) => r.includes('Storage')), 5000, 'the Storage row')
    return (await rows(page)).find((r) => r.includes('Storage'))
}

async function download(page, t, file) {
    const wait = page.waitForEvent('download', { timeout: 120_000 })
    await titleBar(page, '>Export vault', 'Export vault')
    const d = await wait
    await d.saveAs(file)
    t.log(`exported ${d.suggestedFilename()} (${fs.statSync(file).size} bytes)`)
}

/** The archive's entries (name and content hash) that differ between two. */
function archiveDiff(a, b) {
    const code = `import sys, zipfile, hashlib, json
def load(p):
    z = zipfile.ZipFile(p)
    return {i.filename: hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist() if not i.filename.endswith('/')}
x, y = load(sys.argv[1]), load(sys.argv[2])
print(json.dumps(sorted(k for k in set(x) | set(y) if x.get(k) != y.get(k))))`
    const run = spawnSync('python3', ['-I', '-c', code, a, b], { encoding: 'utf8' })
    if (run.status !== 0) throw new Error(`comparing the archives: ${run.stderr}`)
    return JSON.parse(run.stdout)
}

export const scenarios = [
    {
        name: 'idb-switch-recipe',
        tags: ['storage', 'idb', 'accept'],
        timeout: 900_000,
        async run(t) {
            const context = await t.newContext()
            const page = await context.newPage()
            const dir = t.dir
            fs.mkdirSync(dir, { recursive: true })
            await page.goto(t.url, { waitUntil: 'domcontentloaded' })
            await ready(page, { withText: true, timeout: 400_000 })

            t.step('the store it opened')
            const target = t.browser === 'firefox' ? 'opfs' : 'indexeddb'
            t.eq(await backendRow(page), 'Storage › Backend: Auto', 'the setting at first')
            await page.keyboard.press('Escape')

            t.step('a note of my own: edits and a comment')
            const tag = `${t.browser.slice(0, 2)}${Date.now() % 100000}`
            const mine = `accept-idb-${tag}.md`
            const comment = `A comment of mine, ${tag}.`
            await field(page).click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, mine)
            await waitFor(page, async () => (await rows(page)).some((r) => r.startsWith('Create new file')), 5000, 'Create new file')
            await page.locator('.cm-search-result-label', { hasText: 'Create new file' }).first().click()
            await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('ezco-mde-body')), 10_000, 'the new note to take the focus')
            await typeKeys(page, `# Mine ${tag}\nFirst line of mine.\nSecond line herre`)
            await page.keyboard.press('Backspace')
            await page.keyboard.press('Backspace')
            await typeKeys(page, 'e.')
            await page.locator('.ezco-mde-body p', { hasText: 'First line' }).first().dblclick({ position: { x: 10, y: 8 } })
            await page.locator('.ezco-mde-selection-menu-btn').click()
            await page.locator('.ezco-mde-context-menu-item', { hasText: /comment/i }).first().click()
            // The composer open, its field holding the focus.
            await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('[class*=comment]')), 5000, 'the comment composer')
            await typeKeys(page, comment)
            await page.getByRole('button', { name: /^Comment$/ }).click()
            await t.within(page, () => bodyHas(page, comment), 10_000, 'my comment shows')
            await idle(page)
            await t.shot(page, 'my-note')

            const names = [mine, 'test.md', 'sharing.md', 'docs/remaining.md']
            const before = {}
            for (const name of names) {
                await openNote(page, name, 30_000)
                before[name] = await textOf(page)
            }

            t.step('Export vault')
            const first = path.join(dir, `${t.browser}-first.zip`)
            await download(page, t, first)
            await t.shot(page, 'exported')

            t.step('Clear vault: the confirmation, Enter')
            await titleBar(page, '>Clear vault', 'Clear vault')
            const confirm = await waitFor(page, async () => (await said(page)).find((r) => r.includes('Nothing brings them back')), 5000, 'the confirmation')
            t.log(confirm)
            t.expect(/Deletes all \d+ files/.test(confirm) && /comments/.test(confirm) && /version-log/.test(confirm), 'the confirmation says what is lost')
            await t.shot(page, 'clear-confirmation')
            await page.keyboard.press('Enter')
            await waitFor(page, async () => (await said(page)).some((r) => r.startsWith('Cleared the vault')), 30_000, 'Cleared the vault')
            await t.shot(page, 'cleared')

            t.step(`the setting to ${target}`)
            let row = await backendRow(page)
            for (let i = 0; i < 4 && !row.toLowerCase().endsWith(target); i++) {
                await page.keyboard.press('ArrowDown')
                await page.keyboard.press('Enter')
                const was = row
                await waitFor(page, async () => (await backendRow(page)) !== was, 5000, 'the row to change')
                row = await backendRow(page)
            }
            t.expect(row.toLowerCase().endsWith(target), `the setting reads ${target}: ${row}`)
            await t.shot(page, 'switched')
            await page.keyboard.press('Escape')
            await idle(page)

            t.step('reload')
            await page.reload({ waitUntil: 'domcontentloaded' })
            await ready(page, { timeout: 400_000 })
            await t.shot(page, 'reloaded')
            // What a person checks first: which store this is now.
            const after = await backendRow(page)
            t.expect(after.toLowerCase().endsWith(target), `after the reload the settings mode says the store in use (${target}): ${after}`)
            await t.shot(page, 'setting-after-reload')
            await page.keyboard.press('Escape')

            t.step('Import vault from the archive')
            const chooser = page.waitForEvent('filechooser', { timeout: 15_000 })
            await titleBar(page, '>Import vault', 'Import vault')
            await (await chooser).setFiles(first)
            const result = await waitFor(page, async () => (await said(page)).find((r) => /^(Imported|Not imported)/.test(r)), 600_000, 'the import to finish')
            t.log(result)
            t.expect(result.startsWith('Imported'), `imported: ${result}`)
            await t.shot(page, 'imported')

            t.step('the vault as it was')
            for (const name of names) {
                await openNote(page, name)
                // A fence showing a region of a file (test.md's example.ts
                // lines) fills a moment after its block has read the file:
                // the note as it was, waited for.
                await t.within(page, async () => (await textOf(page)) === before[name], 15_000, `${name} as it was`)
            }
            await openNote(page, mine)
            // Waited for, not slept on: over Firefox's OPFS on a disk the
            // comment's document is read in seconds, not two.
            const shows = await waitFor(page, () => bodyHas(page, comment), 60_000, 'my comment').catch(() => false)
            t.expect(shows, 'my comment shows after the recipe')
            await t.shot(page, 'my-note-after')
            const second = path.join(dir, `${t.browser}-second.zip`)
            await download(page, t, second)
            const differ = archiveDiff(first, second).filter((name) => !name.startsWith('.settings/') && name !== '.vault/state/theo/link-previews.json')
            t.eq(differ, [], 'the archive exported again holds the same files')
        },
    },
]
