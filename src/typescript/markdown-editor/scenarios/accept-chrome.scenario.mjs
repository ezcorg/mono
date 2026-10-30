// ==============================================================================
// Acceptance (mission 3, stream `chrome`): the maintainer's items 8, 9 and 10,
// as a person tries them, in two browsers on one share where it matters.
// ==============================================================================
//
// Written by the acceptance pass, not the builder. Real input only; the
// page is read to assert.

import { sharedPair, openPalette, waitFor, textOf } from './lib.mjs'

const BLOCKS = ['Heading 1', 'Heading 2', 'Heading 3', 'Bullet list', 'Numbered list', 'Task list', 'Code block', 'Quote', 'Callout', 'Table', 'Divider']

const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-results .cm-search-result-label')].map((r) => r.textContent.trim()))
const dotOf = (page) => page.evaluate(() => { const d = document.querySelector('.mac-titlebar-indicators .ezco-mde-save-dot'); const r = d?.getBoundingClientRect(); return d && { shown: !d.hidden && r.width > 0, state: d.dataset.state, title: d.title } })
const autosaveOf = async (page) => (await dotOf(page))?.title.match(/autosave (on|off)/)?.[1]

/** The indicators of the page's title bar: shown ones, and whether any sits in the field. */
const indicatorsOf = (page) => page.evaluate(() => {
    const tb = document.querySelector('.mac-titlebar')
    const field = tb.querySelector('.cm-toolbar-input-container').getBoundingClientRect()
    return [...tb.querySelectorAll('.ezco-mde-live-status, .ezco-mde-save-dot')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0).map((e) => {
        const r = e.getBoundingClientRect()
        return { cls: e.className, inField: !!e.closest('.cm-toolbar-input-container') || (r.x < field.right && r.right > field.x && r.y < field.bottom && r.bottom > field.y) }
    })
})

async function command(page, query, label) {
    await openPalette(page)
    await page.keyboard.type(query, { delay: 10 })
    await waitFor(page, async () => (await rowsOf(page)).includes(label), 4000, `the row "${label}"`)
    for (let i = 0; i < 6; i++) {
        const sel = await page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim())
        if (sel === label) break
        await page.keyboard.press('ArrowDown')
    }
    await page.keyboard.press('Enter')
}

/** A new note of its own (the demo's seeds are rewritten on each load under the runner,
 *  so a reload check needs a file that is not a seed): the field, its name, "Create new file". */
async function newNote(page, name) {
    await page.locator('.mac-titlebar .cm-toolbar-input').click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type(name, { delay: 15 })
    const label = `Create new file "${name}"`
    await waitFor(page, async () => (await rowsOf(page)).includes(label), 60_000, `the row ${label}`)
    for (let i = 0; i < 8; i++) {
        const sel = await page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim())
        if (sel === label) break
        await page.keyboard.press('ArrowDown')
    }
    await page.keyboard.press('Enter')
    // Open, not only named in the field (it names the file being typed
    // as soon as it is typed; the note follows a moment later on a slow
    // disk).
    await waitFor(page, () => page.evaluate((n) => window.editor.storage.persistence.options.filepath === n && document.querySelector('.mac-titlebar .cm-toolbar-input').value.endsWith(n), name), 30_000, `the new note ${name}`)
}

async function typeLineAtEnd(page, text) {
    await page.locator('.ezco-mde-body').first().click({ position: { x: 40, y: 10 } })
    await page.waitForTimeout(120)
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(text, { delay: 20 })
}

async function typeLineInList(page, text) {
    const last = page.locator('.ezco-mde-body li p').last()
    await last.scrollIntoViewIfNeeded()
    await last.click()
    // The caret lands a moment after the click (seen ~50 ms in Chromium).
    await page.waitForTimeout(120)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(text, { delay: 20 })
}

export const scenarios = [
    {
        name: 'accept-chrome-commands-are-actions',
        tags: ['chrome', 'accept'],
        async run(t) {
            const host = await t.host()
            t.step('the commands key, nothing typed')
            await openPalette(host)
            const all = await rowsOf(host)
            t.log(`rows: ${all.join(' | ')}`)
            t.expect(!all.some((r) => BLOCKS.includes(r)), `no block insertion among the commands (${all.join(', ')})`)
            t.expect(all.includes('Share this note…'), 'Share this note… is a command')
            await t.shot(host, 'commands')
            for (const q of ['head', 'list', 'quote', 'table']) {
                await host.keyboard.press('Control+KeyA')
                await host.keyboard.press('Backspace')
                await host.keyboard.type(q, { delay: 20 })
                await host.waitForTimeout(250)
                const rows = await rowsOf(host)
                t.expect(!rows.some((r) => BLOCKS.includes(r)), `"${q}" offers no block insertion (${rows.join(', ')})`)
            }
            await host.keyboard.press('Escape')
        },
    },
    {
        name: 'accept-chrome-indicators-two-browsers',
        tags: ['chrome', 'accept', 'live'],
        async run(t) {
            const host = await t.host()
            t.step('before sharing: the save dot alone')
            // (The save dot shows whenever a file is open: the lead's F6
            // decision, after this pass; no presence before a share.)
            const before = await indicatorsOf(host)
            t.eq(before.map((x) => x.cls.includes('save-dot') ? 'save-dot' : x.cls), ['save-dot'], 'only the save dot before a share')
            const { peer } = await sharedPair(t, 'edit')
            t.step('joined: the indicators, outside the field, both sides')
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const ind = await t.within(page, async () => { const i = await indicatorsOf(page); return i.some((x) => x.cls.includes('live-status')) && i }, 5000, `${side}: the presence indicator`)
                t.expect(ind && !ind.some((x) => x.inField), `${side}: no indicator inside the field (${JSON.stringify(ind)})`)
            }
            await t.shots('indicators')
            t.step('the presence detail, both sides')
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                await page.locator('.mac-titlebar .ezco-mde-live-status').click()
                const menu = await t.within(page, () => page.evaluate(() => { const m = document.querySelector('.ezco-mde-live-pane'); return m && m.getBoundingClientRect().height > 0 && { labels: m.querySelectorAll('[class*=item-label]').length } }), 3000, `${side}: the presence detail`)
                t.expect(menu && menu.labels === 0, `${side}: no -item-label in the presence detail`)
                await t.shot(page, `presence-${side}`)
                await page.keyboard.press('Escape')
            }
            t.step('Tab from the field reaches the indicators')
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                await page.locator('.mac-titlebar .cm-toolbar-input').click()
                await page.keyboard.press('Tab')
                const at = await page.evaluate(() => document.activeElement?.className)
                t.expect(/live-status|save-dot/.test(at ?? ''), `${side}: Tab from the field goes to an indicator (got ${at})`)
                await page.keyboard.press('Escape')
            }
            t.step('the peer types; the host sees it')
            const words = ` peer ${Math.random().toString(36).slice(2, 7)}`
            await typeLineInList(peer, words.trim())
            await t.within(host, async () => (await textOf(host)).includes(words.trim()), 5000, 'the host to show the peer\'s words')
            await t.shots('typed')
        },
    },
    {
        name: 'accept-chrome-autosave-rounds',
        tags: ['chrome', 'accept', 'save'],
        timeout: 900_000,
        async run(t) {
            const host = await t.host()
            if ((await autosaveOf(host)) === 'off') await command(host, 'Save as you type', 'Save as you type')
            await t.within(host, async () => (await autosaveOf(host)) === 'on', 3000, 'autosave on at the start')
            const tag = Math.random().toString(36).slice(2, 6)
            const name = `accept-${tag}.md`
            t.step(`a new note, ${name}`)
            await newNote(host, name)
            await typeLineAtEnd(host, `A note for the rounds ${tag}.`)
            const lines = []
            for (let i = 1; i <= 8; i++) {
                t.step(`round ${i}: on, a line, off within a second`)
                if ((await autosaveOf(host)) === 'off') {
                    const dot = await dotOf(host)
                    if (dot?.shown) {
                        await host.locator('.mac-titlebar-indicators .ezco-mde-save-dot').click()
                        await host.locator('.ezco-mde-save-menu [role=menuitemcheckbox]').click()
                    } else await command(host, 'Save as you type', 'Save as you type')
                }
                const line = `Round ${i} ${tag}.`
                lines.push(line)
                await typeLineAtEnd(host, line)
                const t0 = Date.now()
                await command(host, 'Stop saving', 'Stop saving as you type')
                t.log(`round ${i}: off ${Date.now() - t0} ms after the line`)
                await t.within(host, async () => (await autosaveOf(host)) === 'off', 2000, `round ${i}: autosave off`)
            }
            await host.waitForTimeout(2500)
            t.step('after the rounds')
            const text = await textOf(host)
            t.eq(lines.filter((l) => !text.includes(l)), [], 'every line in the note')
            t.eq(await autosaveOf(host), 'off', 'the setting stays off')
            // The dot tells the truth: unsaved, or every line in the file (the
            // last round's "on" writes the edits waiting when its setting
            // lands, which on a slow disk is after that round's line).
            // (Writes queued on a slow disk: the dot says "saving" until
            // the last has landed.)
            await t.within(host, async () => (await dotOf(host))?.state !== 'saving', 30_000, 'the queued writes to land')
            const onDisk = await host.evaluate((n) => window.editor.storage.persistence.options.fs.readFile(n).then(String).catch(() => ''), name)
            const dotNow = (await dotOf(host))?.state
            t.expect(dotNow === 'dirty' || (dotNow === 'saved' && lines.every((l) => onDisk.includes(l))), `the dot says unsaved, or every line is in the file (dot ${dotNow})`)
            await t.shot(host, 'rounds')
            await host.keyboard.press('Control+KeyS')
            await t.within(host, async () => (await dotOf(host))?.state === 'saved', 5000, 'saved after Ctrl+S')
            t.step('reload')
            await host.reload({ waitUntil: 'domcontentloaded' })
            await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 120_000 })
            await host.waitForTimeout(1500)
            if (!(await host.evaluate((n) => document.querySelector('.mac-titlebar .cm-toolbar-input').value.endsWith(n), name))) {
                await host.locator('.mac-titlebar .cm-toolbar-input').click()
                await host.keyboard.press('Control+KeyA')
                await host.keyboard.type(name, { delay: 15 })
                await waitFor(host, async () => (await rowsOf(host)).some((r) => r.includes(name) && !r.startsWith('Create') && !r.startsWith('Save as') && !r.startsWith('Rename')), 60_000, `a row for ${name}`)
                await host.keyboard.press('Enter')
                await waitFor(host, () => host.evaluate((n) => window.editor.storage.persistence.options.filepath === n, name), 30_000, `${name} open again`)
                await host.waitForTimeout(800)
            }
            const after = await textOf(host)
            t.eq(lines.filter((l) => !after.includes(l)), [], 'every line after the reload')
            t.eq(await autosaveOf(host), 'off', 'the setting still off after the reload')
            await t.shot(host, 'reloaded')
            // Leave the profile as found.
            await command(host, 'Save as you type', 'Save as you type')
        },
    },
    {
        // The maintainer's exact report: editing the device settings file,
        // the toggle flipped while there are unsaved lines.
        name: 'accept-chrome-settings-file-rounds',
        tags: ['chrome', 'accept', 'save'],
        timeout: 900_000,
        async run(t) {
            const host = await t.host()
            const errors = []
            host.on('pageerror', (e) => errors.push(e.message))
            t.step('the device settings file, by the settings/ mode')
            const field = host.locator('.mac-titlebar .cm-toolbar-input')
            await field.click()
            await host.keyboard.press('Control+KeyA')
            await host.keyboard.type('setting', { delay: 40 })
            await waitFor(host, () => host.evaluate(() => document.querySelector('.mac-titlebar .cm-toolbar-input').value.startsWith('settings/')), 60_000, 'the settings/ mode')
            await host.keyboard.type('settings file', { delay: 15 })
            await waitFor(host, async () => (await rowsOf(host)).some((r) => r.startsWith('Open the settings file')), 5000, 'the settings file row')
            for (let i = 0; i < 6; i++) {
                const sel = await host.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent ?? '')
                if (sel.startsWith('Open the settings file')) break
                await host.keyboard.press('ArrowDown')
            }
            await host.keyboard.press('Enter')
            await waitFor(host, () => host.evaluate(() => document.querySelector('.mac-titlebar .cm-toolbar-input').value.endsWith('.yaml') && [...document.querySelectorAll('.mac-window .cm-content')].some((c) => c.getBoundingClientRect().height > 0)), 30_000, 'the settings file')
            await host.waitForTimeout(1000)
            const code = host.locator('.mac-window .cm-content:visible').first()
            const textOfCode = () => host.evaluate(() => [...document.querySelectorAll('.mac-window .cm-content')].find((c) => c.getBoundingClientRect().height > 0)?.innerText ?? '')
            const typeCodeLine = async (text) => { await code.click(); await host.keyboard.press('Control+End'); await host.keyboard.press('Enter'); await host.keyboard.type(text, { delay: 25 }) }
            const viaCommands = async (label) => { await field.click(); await host.keyboard.press('Control+KeyA'); await host.keyboard.type('>'); await host.keyboard.type(label, { delay: 10 }); await waitFor(host, async () => (await rowsOf(host)).includes(label), 4000, label); for (let i = 0; i < 4; i++) { if ((await host.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim())) === label) break; await host.keyboard.press('ArrowDown') } await host.keyboard.press('Enter') }
            if ((await autosaveOf(host)) === 'on') await viaCommands('Stop saving as you type')
            await t.within(host, async () => (await autosaveOf(host)) === 'off', 5000, 'autosave off to begin')
            const tag = Math.random().toString(36).slice(2, 6)
            await typeCodeLine(`# start ${tag}`)
            const lines = []
            for (let i = 1; i <= 8; i++) {
                t.step(`round ${i}`)
                const dot = await dotOf(host)
                if (dot?.shown) {
                    await host.locator('.mac-titlebar-indicators .ezco-mde-save-dot').click()
                    await host.locator('.ezco-mde-save-menu [role=menuitemcheckbox]').click()
                } else await viaCommands('Save as you type')
                const line = `# round ${i} ${tag}`
                lines.push(line)
                await typeCodeLine(line)
                await viaCommands('Stop saving as you type')
                await t.within(host, async () => (await autosaveOf(host)) === 'off', 4000, `round ${i}: off`)
            }
            await host.waitForTimeout(2500)
            t.step('after the rounds')
            const text = await textOfCode()
            t.eq(lines.filter((l) => !text.includes(l)), [], 'every line whole in the settings file')
            t.eq(await autosaveOf(host), 'off', 'the setting stays off')
            t.eq(errors, [], 'no page error')
            await t.shot(host, 'rounds')
            // Leave the profile as found: the file back to a comment alone
            // (the default settings), saved.
            await code.click(); await host.keyboard.press('Control+KeyA'); await host.keyboard.press('Backspace')
            await host.keyboard.type('# reset by the acceptance pass', { delay: 5 })
            await host.keyboard.press('Control+KeyS')
            await host.waitForTimeout(1500)
        },
    },
]
