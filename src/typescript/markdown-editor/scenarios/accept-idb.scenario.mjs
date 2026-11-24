// SPDX-License-Identifier: AGPL-3.0-only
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
import { clickOn, typeKeys, fileOpen, frames, idle, joinByToolbar, pasteText, ready, shareNote, stateOf, titleBarOf, typeAt, waitFor } from './lib.mjs'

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
    // Handled now, awaited below: if the title bar throws first, the wait
    // would reject later, unheard, when the context closes.
    wait.catch(() => {})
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
            await page.goto(t.plain, { waitUntil: 'domcontentloaded' })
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
            // The comment read back: its note's reading holds it (waited
            // for, not slept on: over Firefox's OPFS on a disk the
            // comment's document is read in seconds, not two), and its tag
            // is in the line. Since study 01 "In the line" (m4 comments,
            // item 2) a thread's words show only once it is open: the one
            // just posted is opened once, as it is posted, and never again
            // on a later reading, so the text is not on the page by itself
            // after the reload. A press on its tag opens it, as a person
            // would.
            const found = await waitFor(page, () => page.evaluate((words) => {
                const id = window.editor.storage.comments.comments().find((x) => x.body.includes(words))?.id
                if (!id) return null
                const i = [...document.querySelectorAll('.ezco-mde-body .ezco-mde-comment-tag')].findIndex((tag) => JSON.parse(tag.dataset.comments ?? '[]').includes(id))
                return i < 0 ? null : String(i)
            }, comment), 60_000, 'my comment read back, its tag drawn').catch(() => null)
            t.expect(found !== null, 'my comment is read back after the recipe, its tag in the line')
            if (found !== null) {
                await clickOn(page, page.locator('.ezco-mde-body .ezco-mde-comment-tag').nth(Number(found)))
                const shows = await waitFor(page, () => bodyHas(page, comment), 10_000, 'my comment').catch(() => false)
                t.expect(shows, 'my comment shows after the recipe, its tag pressed')
            }
            await t.shot(page, 'my-note-after')
            const second = path.join(dir, `${t.browser}-second.zip`)
            await download(page, t, second)
            const differ = archiveDiff(first, second).filter((name) => !name.startsWith('.settings/') && name !== '.vault/state/theo/link-previews.json')
            t.eq(differ, [], 'the archive exported again holds the same files')
        },
    },
]

// ------------------------------------------------------------------------------
// Final acceptance pass (2026-10-31): the recipe on a vault with a share
// and a settings file of one's own
// ------------------------------------------------------------------------------
//
// The brief's vault: a note, a settings file and a share. The host (`?ws`)
// shares sharing.md, a peer joins and types, leaves; the host writes a line
// of its own into its device settings file; then the recipe. After it: the
// settings line is there, the peer's words are there, and the old link
// still opens the note for a new peer, live.

/** The device settings file by the settings mode's "Open the settings file". */
async function openDeviceSettingsFile(page) {
    await page.keyboard.press('Escape')
    await field(page).click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, 'setting')
    await waitFor(page, async () => (await field(page).inputValue()).startsWith('settings/'), 10_000, 'the settings/ mode')
    await typeKeys(page, 'settings file')
    await waitFor(page, async () => (await rows(page)).some((r) => r.startsWith('Open the settings file')), 5000, 'the row')
    for (let i = 0; i < 6; i++) {
        const sel = await page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
        if (sel.startsWith('Open the settings file')) break
        await page.keyboard.press('ArrowDown')
    }
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await field(page).inputValue()).endsWith('.yaml'), 30_000, 'the settings file')
    await idle(page)
}
const codeOf = (page) => page.evaluate(() => window.editor.storage.persistence.codeView?.state.doc.toString() ?? '')

scenarios.push({
    name: 'final-switch-recipe-share-and-settings',
    tags: ['storage', 'idb', 'accept', 'final'],
    timeout: 900_000,
    async run(t) {
        const context = await t.newContext()
        const host = await context.newPage()
        const dir = t.dir
        fs.mkdirSync(dir, { recursive: true })
        await host.goto(t.address('?ws'), { waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true, timeout: 400_000 })
        const target = t.browser === 'firefox' ? 'opfs' : 'indexeddb'
        const tag = `${t.browser.slice(0, 2)}${Date.now() % 100000}`

        t.step('the host shares sharing.md; a peer joins and types; the peer leaves')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await joinByToolbar(peer, link)
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        const words = ` peer before the switch ${tag}`
        await typeAt(peer, peer.locator('.ezco-mde-body h1').first(), words)
        await t.within(host, async () => (await textOf(host)).includes(words.trim()), 5000, 'the host shows the peer’s words')
        await idle(host)
        await t.leave(peer)
        t.log(`share before: ${JSON.stringify((await stateOf(host))?.share)}`)

        t.step('a line of the host’s own in its device settings file, ⌘S')
        await openDeviceSettingsFile(host)
        const settingsPath = await host.evaluate(() => window.editor.storage.persistence.options.filepath)
        const line = `# mine before the switch ${tag}`
        await host.locator('.mac-window .cm-content:visible').first().click()
        await host.keyboard.press('Control+End')
        await host.keyboard.press('Enter')
        for (let k = 0; k < 8 && (await codeOf(host)).split('\n').at(-1).length; k++) await host.keyboard.press('Backspace')
        await typeKeys(host, line)
        await host.keyboard.press('Control+KeyS')
        await idle(host)
        t.expect((await codeOf(host)).includes(line), 'the line in the settings file')
        await openNote(host, 'sharing.md')

        t.step('Export vault, Clear vault, the setting, reload, Import vault')
        const archive = path.join(dir, `${t.browser}-final.zip`)
        await download(host, t, archive)
        await titleBar(host, '>Clear vault', 'Clear vault')
        const asked = await waitFor(host, async () => (await said(host)).find((r) => r.includes('Nothing brings them back')), 5000, 'the confirmation')
        t.log(`asked: ${asked}`)
        await host.keyboard.press('Enter')
        const cleared = await waitFor(host, async () => (await said(host)).some((r) => r.startsWith('Cleared the vault')), 30_000, 'Cleared the vault').catch(() => false)
        if (!cleared) t.log(`after Enter the title bar says ${JSON.stringify(await titleBarOf(host))}; busy ${JSON.stringify((await stateOf(host))?.busy)}; file ${JSON.stringify((await stateOf(host))?.file)}`)
        t.expect(cleared, 'Clear vault says "Cleared the vault" with a share open')
        // The share ends with the vault (the final-fixes decision, README
        // "The whole vault"): live mode stopped, the presence gone, the
        // share closed and forgotten, the note closed, the field empty.
        const after = await stateOf(host)
        t.log(`after the clear: share ${JSON.stringify(after?.share)} live ${JSON.stringify(after?.live && { on: after.live.on, suspended: after.live.suspended })} status ${JSON.stringify(after?.status)} file ${JSON.stringify(after?.file.path)}`)
        t.eq(after?.share ?? null, null, 'the share closed by the clear')
        t.expect(!after?.live?.on && !after?.live?.suspended, 'live mode stopped by the clear')
        t.eq(after?.status ?? null, null, 'the presence ring gone')
        t.eq(after?.file.path ?? null, null, 'the note closed')
        t.expect((await field(host).inputValue()) !== 'sharing.md', 'the field no longer names the deleted sharing.md')
        t.eq(await host.evaluate(() => sessionStorage.getItem('ezco-demo-open-share')), null, 'the demo no longer keeps the share for a reload')
        await t.shot(host, 'cleared')
        let row = await backendRow(host)
        for (let i = 0; i < 4 && !row.toLowerCase().endsWith(target); i++) {
            await host.keyboard.press('ArrowDown')
            await host.keyboard.press('Enter')
            const was = row
            await waitFor(host, async () => (await backendRow(host)) !== was, 5000, 'the row to change')
            row = await backendRow(host)
        }
        t.expect(row.toLowerCase().endsWith(target), `the setting reads ${target}: ${row}`)
        await host.keyboard.press('Escape')
        await idle(host)
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { timeout: 400_000 })
        await host.keyboard.press('Escape')
        const chooser = host.waitForEvent('filechooser', { timeout: 15_000 })
        await titleBar(host, '>Import vault', 'Import vault')
        await (await chooser).setFiles(archive)
        const result = await waitFor(host, async () => (await said(host)).find((r) => /^(Imported|Not imported)/.test(r)), 600_000, 'the import to finish')
        t.log(result)
        t.expect(result.startsWith('Imported'), `imported: ${result}`)
        t.eq(await host.evaluate(() => window.storageBackend), target, `the vault in ${target}`)
        await t.shot(host, 'imported')

        t.step('the settings line, the peer’s words, the share')
        await openDeviceSettingsFile(host)
        t.eq(await host.evaluate(() => window.editor.storage.persistence.options.filepath), settingsPath, 'the same device settings file')
        await t.within(host, async () => (await codeOf(host)).includes(line), 10_000, 'my settings line back')
        await openNote(host, 'sharing.md')
        t.expect((await textOf(host)).includes(words.trim()), 'the peer’s words back in sharing.md')
        t.log(`share after: ${JSON.stringify((await stateOf(host))?.share)}`)
        await t.shot(host, 'after')

        t.eq((await stateOf(host))?.share ?? null, null, 'no share after the recipe (it does not travel with the vault)')

        t.step('a new peer pastes the old link: told it is not opened')
        const peer2 = await t.side('peer2')
        await peer2.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await pasteText(peer2, link)
        await waitFor(peer2, async () => (await said(peer2)).some((r) => /Open share link/.test(r)), 5000, 'the "Open share link" prompt')
        await peer2.keyboard.press('Enter')
        // The toolbar's join waits for a peer (2 s at the fast timing, 20 s
        // otherwise) before it says so.
        const told = await waitFor(peer2, async () => /^Not opened/.test((await stateOf(peer2))?.toolbar?.status ?? ''), 40_000, 'the new peer told the link opens nothing').then(() => true, () => false)
        t.log(`the new peer's field: ${JSON.stringify((await stateOf(peer2))?.toolbar)}`)
        t.expect(told, 'the old link opens nothing after the recipe, and the new peer is told')
        t.expect(!(await textOf(peer2)).includes(words.trim()), 'nothing of the note reaches the new peer')
        await t.shots('rejoined')
    },
})

// ------------------------------------------------------------------------------
// Final re-pass (2026-10-31, tip dae61cc5): the vault commands on a joiner
// (a vault of its own, `?ws`) and on a host with a peer joined, and the
// switch recipe done by a joiner (the final-fixes: "the vault commands act
// on the person's own vault").
// ------------------------------------------------------------------------------

const lastParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()
const fresh = (who) => `${who} wrote this ${Math.random().toString(36).slice(2, 7)}.`
const ownFile = (page, name = 'sharing.md') => page.evaluate((n) => window.editor.storage.share.options.vault.fs.readFile(n).then(String).catch(() => null), name)

/** One file's text out of a zip archive (null when it is not there). */
function archiveFile(zip, name) {
    const code = `import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = [n for n in z.namelist() if n == sys.argv[2] or n.endswith('/' + sys.argv[2])]
sys.stdout.write(z.read(names[0]).decode('utf8') if names else '\\0')`
    const run = spawnSync('python3', ['-I', '-c', code, zip, name], { encoding: 'utf8' })
    if (run.status !== 0) throw new Error(`reading the archive: ${run.stderr}`)
    return run.stdout === '\0' ? null : run.stdout
}

/** Import vault from `archive`; a question on the way answered with Enter;
 *  the line it ends with. */
async function importVault(page, archive) {
    await page.keyboard.press('Escape')
    let chosen = null
    const chooser = page.waitForEvent('filechooser', { timeout: 60_000 }).then((c) => (chosen = c), () => null)
    await titleBar(page, '>Import vault', 'Import vault')
    // Into a vault that has files the command may ask first: what it says
    // is logged by the caller (returned with the result), Enter answers.
    let asked = null
    await waitFor(page, async () => {
        if (chosen) return true
        const lines = await said(page)
        // Refused before any file is asked for (a vault with files).
        if (lines.some((r) => /^Not imported/.test(r))) return true
        const question = lines.find((r) => /\?|Replace|Overwrite|Nothing brings|Enter/i.test(r))
        if (question && !asked) {
            asked = question
            await page.keyboard.press('Enter')
        }
        return false
    }, 30_000, 'the file chooser').catch(async (e) => { throw new Error(`${e.message}; the bar: ${JSON.stringify(await titleBarOf(page))}`) })
    if (!chosen) return (await said(page)).find((r) => /^Not imported/.test(r))
    await chosen.setFiles(archive)
    let answered = false
    return waitFor(page, async () => {
        const lines = await said(page)
        const done = lines.find((r) => /^(Imported|Not imported)/.test(r))
        if (done) return done
        if (!answered && lines.some((r) => /\?|Replace|Overwrite|Nothing brings/i.test(r))) {
            answered = true
            await page.keyboard.press('Enter')
        }
        return null
    }, 300_000, 'the import to finish').then((line) => (asked ? `asked "${asked}"; ${line}` : line))
}

/** The peer (`?ws`, a vault of its own) writes in its own sharing.md, the
 *  host shares and writes, the peer joins by the title bar. */
async function joinerWithOwnVault(t) {
    const host = await t.host()
    const peer = await t.side('peer', '?ws')
    const own = fresh('Own')
    await typeAt(peer, lastParagraph(peer), ` ${own}`)
    await idle(peer)
    t.expect((await ownFile(peer))?.includes(own), 'the peer’s own words in its own sharing.md')
    const link = await shareNote(host, 'edit')
    await host.keyboard.press('Escape')
    const hostWords = fresh('Host')
    await typeAt(host, lastParagraph(host), ` ${hostWords}`)
    await idle(host)
    await joinByToolbar(peer, link)
    await t.within(peer, async () => (await stateOf(peer))?.live?.ready && (await textOf(peer)).includes(hostWords), 10_000, 'the peer live on the host’s note')
    return { host, peer, link, own, hostWords }
}

scenarios.push(
    {
        name: 'final2-joiner-export-import',
        tags: ['storage', 'accept', 'final2', 'share'],
        timeout: 300_000,
        async run(t) {
            const { host, peer, own, hostWords } = await joinerWithOwnVault(t)
            fs.mkdirSync(t.dir, { recursive: true })
            const hostBefore = await textOf(host)
            t.step('the joiner exports its vault')
            const archive = path.join(t.dir, `${t.browser}-joiner.zip`)
            await download(peer, t, archive)
            const inZip = archiveFile(archive, 'sharing.md')
            t.log(`the archive's sharing.md ends ${JSON.stringify(inZip?.slice(-120))}`)
            t.expect(inZip?.includes(own), 'the archive holds the joiner’s own sharing.md')
            t.expect(!inZip?.includes(hostWords), 'not the share’s copy (no host words in it)')
            t.log(`still joined after the export: ${JSON.stringify((await stateOf(peer))?.share)} live ${(await stateOf(peer))?.live?.ready}`)
            t.expect((await stateOf(peer))?.live?.ready, 'the joiner still live after the export')
            await t.shots('exported')
            t.step('the joiner imports it back (into its own vault, which has files)')
            const result = await importVault(peer, archive)
            t.log(result)
            // Import goes into an empty vault only (README, "The whole
            // vault"): refused here, and the count must be the joiner's
            // own vault's, not the share's one-note copy.
            const count = Number(/holds (\d+) files/.exec(result ?? '')?.[1] ?? 0)
            t.expect(/^Not imported/.test(result ?? '') && count > 10, `refused, counting the joiner’s own vault: ${result}`)
            t.expect((await stateOf(peer))?.live?.ready, 'the joiner still live after the refusal')
            await idle(peer)
            const s = await stateOf(peer)
            t.log(`after the import: share ${JSON.stringify(s?.share)} live ${s?.live?.ready} file ${JSON.stringify(s?.file.path)} shows host words ${(await textOf(peer)).includes(hostWords)} own words ${(await textOf(peer)).includes(own)}`)
            const mine = await ownFile(peer)
            t.expect(mine?.includes(own) && !mine?.includes(hostWords), 'the joiner’s own sharing.md is its own after the import')
            await idle(host)
            t.eq(await textOf(host), hostBefore, 'the host’s note untouched by the joiner’s export and import')
            if (s?.share) {
                t.step('still joined: the joiner types, the host sees it')
                const words = fresh('After import')
                await typeAt(peer, lastParagraph(peer), ` ${words}`)
                await t.within(host, async () => (await textOf(host)).includes(words), 8000, 'the host shows what the joiner typed after the import')
                t.expect(!(await ownFile(peer))?.includes(words), 'not written into the joiner’s own sharing.md')
            }
            await t.shots('imported')
        },
    },
    {
        name: 'final2-host-export-import-with-peer',
        tags: ['storage', 'accept', 'final2', 'share'],
        timeout: 300_000,
        async run(t) {
            const { host, peer } = await (async () => {
                const host = await t.host()
                const link = await shareNote(host, 'edit')
                await host.keyboard.press('Escape')
                const peer = await t.peer()
                await joinByToolbar(peer, link)
                await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
                return { host, peer }
            })()
            fs.mkdirSync(t.dir, { recursive: true })
            const words = fresh('Peer')
            await typeAt(peer, lastParagraph(peer), ` ${words}`)
            await t.within(host, async () => (await textOf(host)).includes(words), 8000, 'the host shows the peer’s words')
            await t.settled([host, peer])
            t.step('the host exports its vault')
            const archive = path.join(t.dir, `${t.browser}-host.zip`)
            await download(host, t, archive)
            const inZip = archiveFile(archive, 'sharing.md')
            t.expect(inZip?.includes(words), 'the archive’s sharing.md holds the peer’s words')
            t.expect((await stateOf(peer))?.live?.people.some((p) => !p.away), 'the peer still sees the host after the export')
            t.step('the host imports the archive back, the peer joined')
            const result = await importVault(host, archive)
            t.log(result)
            t.expect(/^Not imported/.test(result ?? ''), `refused into a vault with files: ${result}`)
            await idle(host)
            const hs = await stateOf(host)
            t.log(`host after the import: share ${JSON.stringify(hs?.share)} live ${hs?.live?.ready} file ${JSON.stringify(hs?.file.path)}; peer people ${JSON.stringify((await stateOf(peer))?.live?.people)}`)
            await t.shots('imported')
            t.step('the host types in sharing.md')
            if (!hs?.file.path) await openNote(host, 'sharing.md')
            const after = fresh('Host after import')
            await typeAt(host, lastParagraph(host), ` ${after}`)
            await idle(host)
            for (const [side, page] of [['host', host], ['peer', peer]]) t.eq((await textOf(page)).split(words).length - 1, 1, `the peer’s words once on the ${side}`)
            if ((await stateOf(host))?.share && (await stateOf(host))?.live?.ready) {
                await t.within(peer, async () => (await textOf(peer)).includes(after), 8000, 'the share still live: the peer shows what the host typed')
            } else {
                await t.within(peer, async () => !(await stateOf(peer))?.live?.people.some((p) => !p.away), 8000, 'the share ended: the peer sees the host gone')
            }
            await t.shots('typed')
        },
    },
    {
        // The recipe on a joiner with a vault of its own: Export, Clear
        // (which leaves the share), the setting, reload, Import; its own
        // words back; the link pasted again joins again, live.
        name: 'final2-joiner-switch-recipe',
        tags: ['storage', 'idb', 'accept', 'final2', 'share'],
        timeout: 900_000,
        async run(t) {
            const { host, peer, link, own, hostWords } = await joinerWithOwnVault(t)
            fs.mkdirSync(t.dir, { recursive: true })
            const target = t.browser === 'firefox' ? 'opfs' : 'indexeddb'
            const hostBefore = await textOf(host)
            t.step('Export, Clear vault on the joiner')
            const archive = path.join(t.dir, `${t.browser}-joiner-recipe.zip`)
            await download(peer, t, archive)
            await titleBar(peer, '>Clear vault', 'Clear vault')
            await waitFor(peer, async () => (await said(peer)).some((r) => r.includes('Nothing brings them back')), 5000, 'the confirmation')
            await peer.keyboard.press('Enter')
            const cleared = await waitFor(peer, async () => (await said(peer)).some((r) => r.startsWith('Cleared the vault')), 30_000, 'Cleared the vault').catch(() => false)
            t.expect(cleared, 'the joiner told its vault was cleared')
            t.eq((await stateOf(peer))?.share ?? null, null, 'the joiner left the share')
            await t.within(host, async () => !(await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host sees the joiner gone')
            await idle(host)
            t.eq(await textOf(host), hostBefore, 'the host’s note untouched')
            t.step(`the setting to ${target}, reload, Import`)
            let row = await backendRow(peer)
            for (let i = 0; i < 4 && !row.toLowerCase().endsWith(target); i++) {
                await peer.keyboard.press('ArrowDown')
                await peer.keyboard.press('Enter')
                const was = row
                await waitFor(peer, async () => (await backendRow(peer)) !== was, 5000, 'the row to change')
                row = await backendRow(peer)
            }
            t.expect(row.toLowerCase().endsWith(target), `the setting reads ${target}: ${row}`)
            await peer.keyboard.press('Escape')
            await idle(peer)
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer, { timeout: 400_000 })
            t.eq((await stateOf(peer))?.share ?? null, null, 'no share after the reload (it was left)')
            const result = await importVault(peer, archive)
            t.log(result)
            t.expect(/(^|; )Imported/.test(result), `imported: ${result}`)
            t.eq(await peer.evaluate(() => window.storageBackend), target, `the vault in ${target}`)
            t.expect((await ownFile(peer))?.includes(own), 'the joiner’s own words back in its own sharing.md')
            t.step('the link pasted again')
            await joinByToolbar(peer, link)
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready && (await textOf(peer)).includes(hostWords), 10_000, 'joined again, live, the host’s note shown')
            await t.within(host, async () => (await stateOf(host))?.live?.people.filter((p) => !p.away).length === 1, 10_000, 'the host sees the joiner again')
            const words = fresh('Back')
            await typeAt(peer, lastParagraph(peer), ` ${words}`)
            await t.within(host, async () => (await textOf(host)).includes(words), 8000, 'the host shows what the joiner typed')
            t.expect(!(await ownFile(peer))?.includes(hostWords), 'the share’s words not in the joiner’s own sharing.md')
            await t.shots('rejoined')
        },
    },
)
