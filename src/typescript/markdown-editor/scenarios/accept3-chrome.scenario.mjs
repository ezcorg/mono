// ==============================================================================
// Acceptance, third pass (mission 3, stream `chrome`): item 9's settings-file
// neighbours, as a person meets them.
// ==============================================================================
//
// Written by the acceptance pass, not the builder. Real input only; the page
// is read to assert. On wip/chrome at 9b7e15f:
// - a new key line typed straight under the autosave line, around toggles: passes;
// - a comments-only device file, then the dot's switch: the comment kept, block
//   style: passes;
// - a settings file broken on purpose (`foo: [`, ⌘S): the dot keeps saying
//   "Saved" until a reload or a toggle (fails, honestly); "Repair the settings
//   file" in the dot's menu makes it parse and toggles work again (passes), but
//   throws the person's comment away (logged, not asserted: what Repair should
//   keep is the maintainer's call).

import { waitFor } from './lib.mjs'

const DOT = '.mac-titlebar .ezco-mde-save-dot'
const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-results .cm-search-result-label')].map((r) => r.textContent.trim()))
const selectedOf = (page) => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
const dotOf = (page) => page.evaluate((s) => { const d = [...document.querySelectorAll(s)].find((e) => !e.hidden && e.getBoundingClientRect().width > 0); return d ? { state: d.dataset.state, title: d.title } : null }, DOT)
const autosaveOf = async (page) => (await dotOf(page))?.title.match(/autosave (on|off)/)?.[1]
const codeText = (page) => page.evaluate(() => { const c = [...document.querySelectorAll('.mac-window .cm-content')].find((x) => x.getBoundingClientRect().height > 0); const v = c?.cmView?.view ?? c?.closest('.cm-editor')?.cmView?.view; return v ? v.state.doc.toString() : (c?.innerText ?? '') })
const lastLine = async (page) => (await codeText(page)).split('\n').at(-1)

async function openDeviceSettings(page) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input')
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type('setting', { delay: 40 })
    await waitFor(page, async () => (await field.inputValue()).startsWith('settings/'), 60_000, 'the settings/ mode')
    await page.keyboard.type('settings file', { delay: 15 })
    await waitFor(page, async () => (await rowsOf(page)).some((r) => r.startsWith('Open the settings file')), 5000, 'the row')
    for (let i = 0; i < 6 && !(await selectedOf(page)).startsWith('Open the settings file'); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await field.inputValue()).endsWith('.yaml') && (await codeText(page)).trim().length > 0, 60_000, 'the settings file')
    await page.waitForTimeout(500)
    return page.locator('.mac-window .cm-content:visible').first()
}

async function viaDot(page) {
    await page.locator(DOT).first().click()
    const item = page.locator('.ezco-mde-save-menu [role=menuitemcheckbox]')
    await item.waitFor({ timeout: 3000 })
    await item.click()
    if (await page.locator('.ezco-mde-save-menu').isVisible().catch(() => false)) await page.keyboard.press('Escape')
}

async function viaCommands(page, label) {
    await page.locator('.mac-titlebar .cm-toolbar-input').click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type('>')
    await page.keyboard.type(label, { delay: 10 })
    await waitFor(page, async () => (await rowsOf(page)).includes(label), 6000, `the row ${label}`)
    for (let i = 0; i < 10 && (await selectedOf(page)) !== label; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
}

/** Select all, type `lines` (Enter between them), ⌘S. */
async function replaceWith(page, code, lines) {
    await code.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.press('Backspace')
    for (const [i, l] of lines.entries()) {
        if (i) await page.keyboard.press('Enter')
        // a person takes back the editor's own indent and types the line as meant
        for (let k = 0; k < 8 && (await lastLine(page)).length; k++) await page.keyboard.press('Backspace')
        await page.keyboard.type(l, { delay: 8 })
    }
    await page.keyboard.press('Control+KeyS')
    await page.waitForTimeout(1500)
}

const reset = async (page, code) => replaceWith(page, code, ['# reset by acceptance pass 3'])

export const scenarios = [
    {
        name: 'accept3-chrome-key-line-under-autosave',
        tags: ['chrome', 'accept', 'save'],
        timeout: 600_000,
        async run(t) {
            const host = await t.host()
            const errors = []
            host.on('pageerror', (e) => errors.push(e.message))
            t.step('the device settings file with the autosave key')
            const code = await openDeviceSettings(host)
            const tag = Math.random().toString(36).slice(2, 6)
            await replaceWith(host, code, [`# keyline ${tag}`, 'files:', '  autosave: true'])
            if ((await autosaveOf(host)) === 'off') await viaDot(host)
            const keys = []
            for (let i = 1; i <= 6; i++) {
                const off = i % 2 === 1
                t.step(`round ${i}: ${off ? 'off by the dot' : 'on by the commands'}, then a key line typed under the autosave line at once`)
                off ? await viaDot(host) : await viaCommands(host, 'Save as you type')
                await host.locator('.mac-window .cm-line', { hasText: 'autosave:' }).first().click()
                await host.waitForTimeout(30)
                await host.keyboard.press('End')
                await host.waitForTimeout(30)
                await host.keyboard.press('Enter')
                const key = `k${i}${tag}: typed under the autosave line`
                keys.push(key)
                await host.keyboard.type(key, { delay: 40 })
                await host.waitForTimeout(500)
                t.eq(await autosaveOf(host), off ? 'off' : 'on', `round ${i}: the setting where left`)
            }
            await host.keyboard.press('Control+KeyS')
            await host.waitForTimeout(1500)
            const text = await codeText(host)
            t.eq(keys.filter((k) => !text.split('\n').some((l) => l.trim() === k)), [], 'every key line whole')
            t.expect(!/\{/.test(text), 'block style, no flow map')
            t.eq(errors, [], 'no page error')
            await t.shot(host, 'keys')
            await reset(host, code)
        },
    },
    {
        name: 'accept3-chrome-comment-only-then-toggle',
        tags: ['chrome', 'accept', 'save'],
        timeout: 600_000,
        async run(t) {
            const host = await t.host()
            t.step('the device file holds only a comment')
            const code = await openDeviceSettings(host)
            const tag = Math.random().toString(36).slice(2, 6)
            const comment = `# just a note to myself ${tag}`
            await replaceWith(host, code, [comment])
            await t.shot(host, 'comment-only')
            const before = await autosaveOf(host)
            t.step('the dot\'s switch')
            await viaDot(host)
            await host.waitForTimeout(1500)
            const text = await codeText(host)
            t.expect(text.includes(comment), `the comment kept (the file: ${JSON.stringify(text)})`)
            t.expect(/^files:\n {2}autosave: (true|false)$/m.test(text) && !/\{/.test(text), 'block style')
            t.expect((await autosaveOf(host)) !== before, 'the setting changed')
            await t.shot(host, 'toggled')
            await viaDot(host)
            await reset(host, code)
        },
    },
    {
        name: 'accept3-chrome-broken-then-repair',
        tags: ['chrome', 'accept', 'save'],
        timeout: 600_000,
        async run(t) {
            const host = await t.host()
            const errors = []
            host.on('pageerror', (e) => errors.push(e.message))
            t.step('a good device file with a comment of mine')
            const code = await openDeviceSettings(host)
            const tag = Math.random().toString(36).slice(2, 6)
            const mine = `# mine ${tag}: keep me`
            await replaceWith(host, code, [mine, 'files:', '  autosave: true'])
            t.step('break it on purpose: `foo: [` on a new line, ⌘S')
            await code.click()
            await host.keyboard.press('Control+End')
            await host.keyboard.press('End')
            await host.keyboard.press('Enter')
            for (let k = 0; k < 4 && (await lastLine(host)).length; k++) await host.keyboard.press('Backspace')
            await host.keyboard.type('foo: [', { delay: 50 })
            // the editor closes the bracket (`foo: []` parses); a person deletes the `]`
            if ((await lastLine(host)).endsWith('[]')) await host.keyboard.press('Delete')
            await host.keyboard.press('Control+KeyS')
            await host.waitForTimeout(2000)
            await host.mouse.move(10, 500)
            await t.shot(host, 'broken-saved')
            const d = await dotOf(host)
            t.expect(d && !/^Saved/.test(d.title), `the dot says the file is broken once saved (it says ${JSON.stringify(d?.title)})`)
            t.step('the dot\'s menu: Repair the settings file')
            await host.locator(DOT).first().click()
            await host.locator('.ezco-mde-save-menu').waitFor({ timeout: 3000 })
            await t.shot(host, 'menu')
            const repair = host.locator('.ezco-mde-save-menu [role^=menuitem]', { hasText: /repair/i })
            t.eq(await repair.count(), 1, 'a Repair entry')
            if (await repair.count()) await repair.first().click()
            await host.waitForTimeout(1500)
            const text = await codeText(host)
            t.log('after Repair:', JSON.stringify(text), 'comment kept:', text.includes(mine))
            await t.shot(host, 'repaired')
            t.expect(!/foo: \[$/m.test(text), 'the broken line is gone')
            const a0 = await autosaveOf(host)
            await viaDot(host)
            await host.waitForTimeout(800)
            t.expect((await autosaveOf(host)) !== a0, 'a toggle takes after the repair')
            await viaDot(host)
            await host.waitForTimeout(800)
            t.eq(errors, [], 'no page error')
            await reset(host, code)
        },
    },
]
