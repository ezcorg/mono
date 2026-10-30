// ==============================================================================
// Acceptance, second pass (mission 3, stream `chrome`): item 9's neighbours that
// still fail, as a person meets them.
// ==============================================================================
//
// Written by the acceptance pass, not the builder. Real input only; the page
// is read to assert. Both fail on wip/chrome at e28a35c:
// - a new file, typed into straight after the press: the first keys are lost
//   (Chromium, Firefox on tmpfs: the first one; Firefox on disk: all of the
//   first 3-4 s, "Creating …" shown meanwhile);
// - the device settings file, "Save as you type" turned on and a line typed at
//   once: on a slow disk (`--ff-disk`) the setting's write lands mid-line and a
//   typed space is dropped (`# round` -> `#round`, `k1: v` -> `k1:v`, the
//   latter breaking the YAML and every later toggle).

import { openPalette, waitFor } from './lib.mjs'

const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-results .cm-search-result-label')].map((r) => r.textContent.trim()))
const selectedOf = (page) => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
const DOT = '.mac-titlebar .ezco-mde-save-dot'
const autosaveOf = (page) => page.evaluate((s) => [...document.querySelectorAll(s)].find((e) => !e.hidden)?.title.match(/autosave (on|off)/)?.[1], DOT)
const codeText = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-window .cm-content')].find((c) => c.getBoundingClientRect().height > 0)?.innerText ?? '')

async function pick(page, label) {
    await waitFor(page, async () => (await rowsOf(page)).includes(label), 60_000, `the row ${label}`)
    for (let i = 0; i < 10 && (await selectedOf(page)) !== label; i++) await page.keyboard.press('ArrowDown')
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
    await pick(page, label)
    await page.keyboard.press('Enter')
}

export const scenarios = [
    {
        name: 'accept2-chrome-new-file-typed-at-once',
        tags: ['chrome', 'accept'],
        timeout: 600_000,
        async run(t) {
            const host = await t.host()
            const tag = Math.random().toString(36).slice(2, 6)
            const name = `fresh-${tag}.md`
            const words = `Typed straight after the press ${tag}.`
            t.step(`the field: ${name}, Create new file, Enter, and type at once`)
            await host.locator('.mac-titlebar .cm-toolbar-input').click()
            await host.keyboard.press('Control+KeyA')
            await host.keyboard.type(name, { delay: 30 })
            await pick(host, `Create new file "${name}"`)
            await host.keyboard.press('Enter')
            await host.keyboard.type(words, { delay: 35 })
            await t.shot(host, 'typed')
            await t.within(host, () => host.evaluate((n) => window.editor.storage.persistence.options.filepath === n, name), 30_000, 'the new note open')
            await host.waitForTimeout(1500)
            const text = await host.evaluate(() => window.editor.getText())
            t.expect(text.includes(words), `every key typed after the press is in the new note (it has ${JSON.stringify(text.slice(0, 60))})`)
            await t.shot(host, 'after')
        },
    },
    {
        name: 'accept2-chrome-settings-on-then-type',
        tags: ['chrome', 'accept', 'save'],
        timeout: 900_000,
        async run(t) {
            const host = await t.host()
            const errors = []
            host.on('pageerror', (e) => errors.push(e.message))
            t.step('the device settings file')
            const field = host.locator('.mac-titlebar .cm-toolbar-input')
            await field.click()
            await host.keyboard.press('Control+KeyA')
            await host.keyboard.type('setting', { delay: 40 })
            await waitFor(host, () => host.evaluate(() => document.querySelector('.mac-titlebar .cm-toolbar-input').value.startsWith('settings/')), 60_000, 'the settings/ mode')
            await host.keyboard.type('settings file', { delay: 15 })
            await waitFor(host, async () => (await rowsOf(host)).some((r) => r.startsWith('Open the settings file')), 5000, 'the row')
            for (let i = 0; i < 6 && !(await selectedOf(host)).startsWith('Open the settings file'); i++) await host.keyboard.press('ArrowDown')
            await host.keyboard.press('Enter')
            await waitFor(host, async () => (await field.inputValue()).endsWith('.yaml') && (await codeText(host)).trim().length > 0, 60_000, 'the settings file')
            await host.waitForTimeout(1000)
            const code = host.locator('.mac-window .cm-content:visible').first()
            const line = async (text) => {
                await code.click()
                await host.waitForTimeout(40)
                await host.keyboard.press('Control+End')
                await host.waitForTimeout(40)
                await host.keyboard.press('Enter')
                await host.keyboard.type(text, { delay: 40 })
            }
            if ((await autosaveOf(host)) === 'on') await viaDot(host)
            await host.waitForTimeout(1500)
            const tag = Math.random().toString(36).slice(2, 6)
            const lines = []
            for (let i = 1; i <= 8; i++) {
                t.step(`round ${i}: on (${i % 2 ? 'dot' : 'commands'}), a line at once; off, a line at once`)
                i % 2 ? await viaDot(host) : await viaCommands(host, 'Save as you type')
                const a = `# round ${i}a ${tag} typed at once after turning it on`
                lines.push(a)
                await line(a)
                i % 2 ? await viaCommands(host, 'Stop saving as you type') : await viaDot(host)
                const b = `# round ${i}b ${tag} typed at once after turning it off`
                lines.push(b)
                await line(b)
            }
            await host.waitForTimeout(3000)
            t.step('after the rounds')
            const text = await codeText(host)
            t.eq(lines.filter((l) => !text.split('\n').some((x) => x.trim() === l)), [], 'every line whole')
            t.eq(await autosaveOf(host), 'off', 'the setting ends off')
            t.eq(errors, [], 'no page error')
            await t.shot(host, 'rounds')
            await code.click()
            await host.keyboard.press('Control+KeyA')
            await host.keyboard.press('Backspace')
            await host.keyboard.type('# reset by acceptance pass 2', { delay: 5 })
            await host.keyboard.press('Control+KeyS')
            await host.waitForTimeout(2000)
        },
    },
]
