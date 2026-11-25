// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Acceptance (mission 3, stream `chrome`): items 8, 9 and 10, as a person
// tries them, in two browsers on one share where it matters
// ==============================================================================
//
// Written by the acceptance passes, not the builder. Real input only; the
// page is read to assert. One matrix for the stream (operator message m8):
// the three passes' files (`accept-`, `accept2-`, `accept3-chrome`, in git
// history) folded into one, deduplicated:
//
// - the Commands hold actions, never block insertions (pass 1);
// - the indicators beside the field in two browsers (pass 1);
// - autosave on and off around typed lines, in a note (pass 1) and in the
//   device settings file (pass 1's rounds and pass 2's "on, a line at once;
//   off, a line at once" were the same sequence: pass 2's, the stricter,
//   is kept, under pass 1's name);
// - a new file typed into straight after the press (pass 2);
// - the settings file's neighbours: a key line under the autosave line, a
//   comments-only file, a broken file and its repair (pass 3).
//
// No sleeps: each step waits for the state it needs (lib.mjs: `idle`, the
// rows, the dot). The resets that left a persistent profile as found are
// gone with the profile: every scenario starts in fresh contexts.
//
// What the passes found, kept as the records say: on wip/chrome at e28a35c
// a new file's first keys were lost and a toggle's write landing mid-line
// dropped a space (both fixed since); at 9b7e15f a broken file's dot said
// "Saved" (fixed) and Repair throws the person's comment away (logged, not
// asserted: what Repair should keep is the maintainer's call).

import { typeKeys, answered, clickOn, drawn, fileOpen, frames, idle, menuShown, openFile, openPalette, ready, selectionRead, settled, sharedPair, stateOf, stillOf, textOf, typeAt, waitFor } from './lib.mjs'

const BLOCKS = ['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6', 'Bullet list', 'Numbered list', 'Task list', 'Code block', 'Quote', 'Callout', 'Table', 'Divider']

// ------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------

const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-results .cm-search-result-label')].map((r) => r.textContent.trim()))
const selectedOf = (page) => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
/** The save as the save dot said it (the dot is gone, mission 5): read from
 *  the test surface, its title the dot's words (a settings file's trouble,
 *  else saved or not, then autosave on or off). */
const dotOf = (page) => page.evaluate(() => {
    const e = window.editor
    const save = e?.storage.testing?.state().save
    if (!save) return null
    const trouble = e.storage.settings?.trouble?.()?.message
    const words = trouble ?? (save.state === 'saved' ? 'Saved' : save.state === 'saving' ? 'Saving…' : 'Unsaved changes')
    return { shown: true, state: save.state, title: `${words} · autosave ${save.autosave ? 'on' : 'off'}` }
})
const autosaveOf = async (page) => (await dotOf(page))?.title.match(/autosave (on|off)/)?.[1]
/** The text of the file shown as code (the settings file). */
const codeText = (page) => page.evaluate(() => { const c = [...document.querySelectorAll('.mac-window .cm-content')].find((x) => x.getBoundingClientRect().height > 0); const v = c?.cmView?.view ?? c?.closest('.cm-editor')?.cmView?.view; return v ? v.state.doc.toString() : (c?.innerText ?? '') })
const lastLine = async (page) => (await codeText(page)).split('\n').at(-1)

/** The indicators of the page's title bar: shown ones, and whether any sits in the field. */
const indicatorsOf = (page) => page.evaluate(() => {
    const tb = document.querySelector('.mac-titlebar')
    const field = tb.querySelector('.cm-toolbar-input-container').getBoundingClientRect()
    return [...tb.querySelectorAll('.ezco-mde-live-status, .ezco-mde-save-dot')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0).map((e) => {
        const r = e.getBoundingClientRect()
        return { cls: e.className, inField: !!e.closest('.cm-toolbar-input-container') || (r.x < field.right && r.right > field.x && r.y < field.bottom && r.bottom > field.y) }
    })
})

// ------------------------------------------------------------------------------
// Acting
// ------------------------------------------------------------------------------

/** Until the row `label` shows, then ↓ to it. */
async function pick(page, label) {
    await waitFor(page, async () => (await rowsOf(page)).includes(label), 10_000, `the row ${label}`)
    for (let i = 0; i < 10 && (await selectedOf(page)) !== label; i++) await page.keyboard.press('ArrowDown')
}

/** A command by the commands key: `query` typed, `label`'s row, Enter. */
async function command(page, query, label) {
    await openPalette(page)
    await typeKeys(page, query)
    await pick(page, label)
    await page.keyboard.press('Enter')
}

/** A command from the title bar's field (`>` and its name): the editor's
 *  keys do not reach from a file shown as code. */
async function viaCommands(page, label) {
    await page.locator('.mac-titlebar .cm-toolbar-input').click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, '>')
    await typeKeys(page, label)
    await pick(page, label)
    await page.keyboard.press('Enter')
}

/** The autosave switch, as the save dot's menu flipped it: now the
 *  palette's pair of commands (the dot is gone, mission 5). */
async function viaDot(page) {
    const on = (await autosaveOf(page)) === 'on'
    await viaCommands(page, on ? 'Stop saving as you type' : 'Save as you type')
}

/** The autosave switch flipped (by the dot or the commands), and until the
 *  dot says the new state and the choice is written. */
async function flip(page, by, want) {
    if (by === 'dot') await viaDot(page)
    else await viaCommands(page, want === 'on' ? 'Save as you type' : 'Stop saving as you type')
    await waitFor(page, async () => (await autosaveOf(page)) === want, 5000, `autosave ${want}`)
}

/** A new note of its own: the field, its name, "Create new file", until
 *  it is open. */
async function newNote(page, name) {
    await page.locator('.mac-titlebar .cm-toolbar-input').click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await pick(page, `Create new file "${name}"`)
    await page.keyboard.press('Enter')
    // Open, not only named in the field (it names the file being typed
    // as soon as it is typed; the note follows a moment later).
    await waitFor(page, () => page.evaluate((n) => window.editor.storage.persistence.options.filepath === n && document.querySelector('.mac-titlebar .cm-toolbar-input').value.endsWith(n), name), 30_000, `the new note ${name}`)
    await idle(page)
}

async function typeLineAtEnd(page, text) {
    // Into the note's last paragraph, not the body's top corner: that is
    // the hidden front matter's handle since chrome-2 (a click there opens
    // the front matter, and the keys went elsewhere).
    await page.locator('.ezco-mde-body > p').last().click()
    await selectionRead(page)
    await page.keyboard.press('Control+End')
    await selectionRead(page)
    await page.keyboard.press('Enter')
    await typeKeys(page, text)
}

async function typeLineInList(page, text) {
    // (typeAt: the click at the line's start, End, the block found again
    // if it is drawn again meanwhile.)
    await typeAt(page, page.locator('.ezco-mde-body li p').last(), '')
    await page.keyboard.press('Enter')
    await typeKeys(page, text)
}

/** The device settings file, by the settings/ mode; its code view. */
async function openDeviceSettings(page) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input')
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, 'setting')
    await waitFor(page, async () => (await field.inputValue()).startsWith('settings/'), 10_000, 'the settings/ mode')
    await typeKeys(page, 'settings file')
    await waitFor(page, async () => (await rowsOf(page)).some((r) => r.startsWith('Open the settings file')), 5000, 'the row')
    for (let i = 0; i < 6 && !(await selectedOf(page)).startsWith('Open the settings file'); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await field.inputValue()).endsWith('.yaml') && (await codeText(page)).trim().length > 0, 30_000, 'the settings file')
    await idle(page)
    return page.locator('.mac-window .cm-content:visible').first()
}

/** In the code view: click, the caret to the end, Enter, `text`. (The
 *  code view reads the caret on the browser's selectionchange: two frames
 *  after a key it has.) */
async function codeLine(page, code, text) {
    await code.click()
    await frames(page)
    await page.keyboard.press('Control+End')
    await frames(page)
    await page.keyboard.press('Enter')
    await typeKeys(page, text)
}

/** Select all, type `lines` (Enter between them), ⌘S; until written. */
async function replaceWith(page, code, lines) {
    await code.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.press('Backspace')
    for (const [i, l] of lines.entries()) {
        if (i) await page.keyboard.press('Enter')
        // a person takes back the editor's own indent and types the line as meant
        for (let k = 0; k < 8 && (await lastLine(page)).length; k++) await page.keyboard.press('Backspace')
        await typeKeys(page, l)
    }
    await page.keyboard.press('Control+KeyS')
    await idle(page)
}

const tagOf = () => Math.random().toString(36).slice(2, 6)

// ------------------------------------------------------------------------------
// The matrix
// ------------------------------------------------------------------------------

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
                await typeKeys(host, q)
                // The rows answer the query.
                await answered(host)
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
            t.step('before sharing: nothing (no presence before a share; the save dot is gone)')
            const before = await indicatorsOf(host)
            t.eq(before, [], 'no indicator before a share')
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
                t.expect(/live-status/.test(at ?? ''), `${side}: Tab from the field goes to an indicator (got ${at})`)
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
        async run(t) {
            const host = await t.host()
            if ((await autosaveOf(host)) === 'off') await command(host, 'Save as you type', 'Save as you type')
            await t.within(host, async () => (await autosaveOf(host)) === 'on', 3000, 'autosave on at the start')
            const tag = tagOf()
            const name = `accept-${tag}.md`
            t.step(`a new note, ${name}`)
            await newNote(host, name)
            await typeLineAtEnd(host, `A note for the rounds ${tag}.`)
            const lines = []
            for (let i = 1; i <= 8; i++) {
                t.step(`round ${i}: on, a line, off at once`)
                if ((await autosaveOf(host)) === 'off') {
                    if ((await dotOf(host))?.shown) await viaDot(host)
                    else await command(host, 'Save as you type', 'Save as you type')
                }
                const line = `Round ${i} ${tag}.`
                lines.push(line)
                await typeLineAtEnd(host, line)
                const t0 = Date.now()
                await command(host, 'Stop saving', 'Stop saving as you type')
                t.log(`round ${i}: off ${Date.now() - t0} ms after the line`)
                await t.within(host, async () => (await autosaveOf(host)) === 'off', 2000, `round ${i}: autosave off`)
            }
            await idle(host)
            t.step('after the rounds')
            const text = await textOf(host)
            t.eq(lines.filter((l) => !text.includes(l)), [], 'every line in the note')
            t.eq(await autosaveOf(host), 'off', 'the setting stays off')
            // The dot tells the truth: unsaved, or every line in the file (the
            // last round's "on" writes the edits waiting when its setting
            // lands, which on a slow disk is after that round's line).
            await t.within(host, async () => (await dotOf(host))?.state !== 'saving', 30_000, 'the queued writes to land')
            const onDisk = await host.evaluate((n) => window.editor.storage.persistence.options.fs.readFile(n).then(String).catch(() => ''), name)
            const dotNow = (await dotOf(host))?.state
            t.expect(dotNow === 'dirty' || (dotNow === 'saved' && lines.every((l) => onDisk.includes(l))), `the dot says unsaved, or every line is in the file (dot ${dotNow})`)
            await t.shot(host, 'rounds')
            await host.keyboard.press('Control+KeyS')
            await t.within(host, async () => (await dotOf(host))?.state === 'saved', 5000, 'saved after Ctrl+S')
            t.step('reload')
            await host.reload({ waitUntil: 'domcontentloaded' })
            await ready(host, { withText: true })
            if (!(await host.evaluate((n) => document.querySelector('.mac-titlebar .cm-toolbar-input').value.endsWith(n), name))) {
                await host.locator('.mac-titlebar .cm-toolbar-input').click()
                await host.keyboard.press('Control+KeyA')
                await typeKeys(host, name)
                await waitFor(host, async () => (await rowsOf(host)).some((r) => r.includes(name) && !r.startsWith('Create') && !r.startsWith('Save as') && !r.startsWith('Rename')), 30_000, `a row for ${name}`)
                await host.keyboard.press('Enter')
                await waitFor(host, () => host.evaluate((n) => window.editor.storage.persistence.options.filepath === n, name), 30_000, `${name} open again`)
                await idle(host)
            }
            const after = await textOf(host)
            t.eq(lines.filter((l) => !after.includes(l)), [], 'every line after the reload')
            t.eq(await autosaveOf(host), 'off', 'the setting still off after the reload')
            await t.shot(host, 'reloaded')
        },
    },
    {
        // The maintainer's exact report: editing the device settings file,
        // the toggle flipped while there are unsaved lines; each round turns
        // it on (by the dot, then by the commands, in turn) and types a line
        // at once, then off and a line at once. (Pass 2; on a slow disk the
        // setting's write once landed mid-line and dropped a typed space,
        // `k1: v` -> `k1:v`, which broke the YAML and every later toggle.)
        name: 'accept-chrome-settings-file-rounds',
        tags: ['chrome', 'accept', 'save'],
        async run(t) {
            const host = await t.host()
            const errors = []
            host.on('pageerror', (e) => errors.push(e.message))
            t.step('the device settings file')
            const code = await openDeviceSettings(host)
            if ((await autosaveOf(host)) === 'on') await flip(host, 'dot', 'off')
            await idle(host)
            const tag = tagOf()
            const lines = []
            for (let i = 1; i <= 8; i++) {
                t.step(`round ${i}: on (${i % 2 ? 'dot' : 'commands'}), a line at once; off, a line at once`)
                i % 2 ? await viaDot(host) : await viaCommands(host, 'Save as you type')
                const a = `# round ${i}a ${tag} typed at once after turning it on`
                lines.push(a)
                await codeLine(host, code, a)
                i % 2 ? await viaCommands(host, 'Stop saving as you type') : await viaDot(host)
                const b = `# round ${i}b ${tag} typed at once after turning it off`
                lines.push(b)
                await codeLine(host, code, b)
            }
            await idle(host)
            t.step('after the rounds')
            const text = await codeText(host)
            t.eq(lines.filter((l) => !text.split('\n').some((x) => x.trim() === l)), [], 'every line whole')
            t.eq(await autosaveOf(host), 'off', 'the setting ends off')
            t.eq(errors, [], 'no page error')
            await t.shot(host, 'rounds')
        },
    },
    {
        // Pass 2: the first keys typed into a new file straight after the
        // press were lost (Chromium, Firefox on tmpfs: the first one;
        // Firefox on disk: all of the first 3-4 s, "Creating …" shown).
        name: 'accept-chrome-new-file-typed-at-once',
        tags: ['chrome', 'accept'],
        async run(t) {
            const host = await t.host()
            const tag = tagOf()
            const name = `fresh-${tag}.md`
            const words = `Typed straight after the press ${tag}.`
            t.step(`the field: ${name}, Create new file, Enter, and type at once`)
            await host.locator('.mac-titlebar .cm-toolbar-input').click()
            await host.keyboard.press('Control+KeyA')
            await typeKeys(host, name)
            await pick(host, `Create new file "${name}"`)
            await host.keyboard.press('Enter')
            await typeKeys(host, words)
            await t.shot(host, 'typed')
            await t.within(host, () => host.evaluate((n) => window.editor.storage.persistence.options.filepath === n, name), 30_000, 'the new note open')
            // The held keys typed into what opened, and drawn.
            await idle(host)
            await frames(host)
            const text = await host.evaluate(() => window.editor.getText())
            t.expect(text.includes(words), `every key typed after the press is in the new note (it has ${JSON.stringify(text.slice(0, 60))})`)
            await t.shot(host, 'after')
        },
    },
    {
        name: 'accept-chrome-key-line-under-autosave',
        tags: ['chrome', 'accept', 'save'],
        async run(t) {
            const host = await t.host()
            const errors = []
            host.on('pageerror', (e) => errors.push(e.message))
            t.step('the device settings file with the autosave key')
            const code = await openDeviceSettings(host)
            const tag = tagOf()
            await replaceWith(host, code, [`# keyline ${tag}`, 'files:', '  autosave: true'])
            if ((await autosaveOf(host)) === 'off') await flip(host, 'dot', 'on')
            const keys = []
            for (let i = 1; i <= 6; i++) {
                const off = i % 2 === 1
                t.step(`round ${i}: ${off ? 'off by the dot' : 'on by the commands'}, then a key line typed under the autosave line at once`)
                off ? await viaDot(host) : await viaCommands(host, 'Save as you type')
                await host.locator('.mac-window .cm-line', { hasText: 'autosave:' }).first().click()
                await frames(host)
                await host.keyboard.press('End')
                await frames(host)
                await host.keyboard.press('Enter')
                const key = `k${i}${tag}: typed under the autosave line`
                keys.push(key)
                await typeKeys(host, key)
                await idle(host)
                t.eq(await autosaveOf(host), off ? 'off' : 'on', `round ${i}: the setting where left`)
            }
            await host.keyboard.press('Control+KeyS')
            await idle(host)
            const text = await codeText(host)
            t.eq(keys.filter((k) => !text.split('\n').some((l) => l.trim() === k)), [], 'every key line whole')
            t.expect(!/\{/.test(text), 'block style, no flow map')
            t.eq(errors, [], 'no page error')
            await t.shot(host, 'keys')
        },
    },
    {
        name: 'accept-chrome-comment-only-then-toggle',
        tags: ['chrome', 'accept', 'save'],
        async run(t) {
            const host = await t.host()
            t.step('the device file holds only a comment')
            const code = await openDeviceSettings(host)
            const comment = `# just a note to myself ${tagOf()}`
            await replaceWith(host, code, [comment])
            await t.shot(host, 'comment-only')
            const before = await autosaveOf(host)
            t.step('the dot\'s switch')
            await viaDot(host)
            await t.within(host, async () => (await autosaveOf(host)) !== before, 5000, 'the setting changed')
            // The choice written into the file shown, block style.
            await t.within(host, async () => /^files:\n {2}autosave: (true|false)$/m.test(await codeText(host)), 5000, 'the choice in the file, block style')
            await idle(host)
            const text = await codeText(host)
            t.expect(text.includes(comment), `the comment kept (the file: ${JSON.stringify(text)})`)
            t.expect(!/\{/.test(text), 'block style, no flow map')
            await t.shot(host, 'toggled')
        },
    },
    {
        name: 'accept-chrome-broken-then-repair',
        tags: ['chrome', 'accept', 'save'],
        async run(t) {
            const host = await t.host()
            const errors = []
            host.on('pageerror', (e) => errors.push(e.message))
            t.step('a good device file with a comment of mine')
            const code = await openDeviceSettings(host)
            const mine = `# mine ${tagOf()}: keep me`
            await replaceWith(host, code, [mine, 'files:', '  autosave: true'])
            t.step('break it on purpose: `foo: [` on a new line, ⌘S')
            await code.click()
            await host.keyboard.press('Control+End')
            await host.keyboard.press('End')
            await host.keyboard.press('Enter')
            for (let k = 0; k < 4 && (await lastLine(host)).length; k++) await host.keyboard.press('Backspace')
            await typeKeys(host, 'foo: [')
            // the editor closes the bracket (`foo: []` parses); a person deletes the `]`
            if ((await lastLine(host)).endsWith('[]')) await host.keyboard.press('Delete')
            await host.keyboard.press('Control+KeyS')
            await idle(host)
            await host.mouse.move(10, 500)
            await t.shot(host, 'broken-saved')
            const d = await t.within(host, async () => { const dot = await dotOf(host); return dot && !/^Saved/.test(dot.title) && dot }, 5000, 'the dot to say the file is broken once saved')
            t.log('the dot:', JSON.stringify(d ?? (await dotOf(host))))
            t.step('the palette: Repair the settings file (the save dot that had it is gone)')
            await viaCommands(host, 'Repair the settings file')
            await t.within(host, async () => !/foo: \[$/m.test(await codeText(host)), 5000, 'the broken line gone')
            await idle(host)
            const text = await codeText(host)
            t.log('after Repair:', JSON.stringify(text), 'comment kept:', text.includes(mine))
            await t.shot(host, 'repaired')
            const a0 = await autosaveOf(host)
            await viaDot(host)
            await t.within(host, async () => (await autosaveOf(host)) !== a0, 5000, 'a toggle takes after the repair')
            await viaDot(host)
            await t.within(host, async () => (await autosaveOf(host)) === a0, 5000, 'and back')
            await idle(host)
            t.eq(errors, [], 'no page error')
        },
    },
]

// ------------------------------------------------------------------------------
// Final acceptance pass (2026-10-31): the neighbours of items 7, 8, 9
// ------------------------------------------------------------------------------

/** The block menu (Ctrl+/) where the caret is; its rows' own text and any
 *  label element, then Escape. */
async function blockMenuAt(t, page, name) {
    await page.keyboard.press('Control+Slash')
    const menu = page.locator('.ezco-mde-block-action-menu').last()
    const shown = await menu.waitFor({ timeout: 3000 }).then(() => true, () => false)
    if (!t.expect(shown, `${name}: Ctrl+/ opens the block menu`)) return
    await stillOf(page, '.ezco-mde-block-action-menu')
    const rows = await menu.evaluate((m) => [...m.querySelectorAll('.ezco-mde-context-menu-item')].map((i) => ({ own: [...i.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(''), all: i.textContent.trim() })))
    t.log(`${name}: ${JSON.stringify(rows)}`)
    t.eq(await page.locator('[class*="context-menu-item-label"]').count(), 0, `${name}: no -item-label element`)
    t.expect(rows.length > 0 && rows.every((r) => r.own.length > 0), `${name}: every row's label is the item's own text`)
    await t.shot(page, name)
    await page.keyboard.press('Escape')
    await drawn(page)
}

/** A new paragraph at the note's end (out of the closing list), the caret in it. */
async function endParagraph(page) {
    await clickOn(page, page.locator('.ezco-mde-body h1').first())
    await page.keyboard.press('Control+End')
    await selectionRead(page)
    await page.keyboard.press('Enter')
    const inList = await page.evaluate(() => { const $h = window.editor.state.selection.$head; for (let d = $h.depth; d > 0; d--) if ($h.node(d).type.name === 'listItem') return true; return false })
    if (inList) await page.keyboard.press('Enter')
}

scenarios.push(
    {
        // Item 7: the menus the earlier passes did not open (a table's, a
        // list item's, a quote's, a heading's), and the stylesheets: no
        // rule for the class is left either.
        name: 'final-menus-without-label',
        tags: ['chrome', 'accept', 'final', 'item-7'],
        async run(t) {
            const host = await t.host()
            t.step('no stylesheet rule names the class')
            const rules = await host.evaluate(() => { const out = []; for (const sh of document.styleSheets) { let rs; try { rs = sh.cssRules } catch { continue } for (const r of rs) if (r.cssText.includes('context-menu-item-label')) out.push(r.cssText.slice(0, 120)) } return out })
            t.eq(rules, [], 'no CSS rule for -item-label')
            t.step('a heading’s menu')
            await clickOn(host, host.locator('.ezco-mde-body h1').first())
            await blockMenuAt(t, host, 'heading-menu')
            t.step('a list item’s menu')
            await typeAt(host, host.locator('.ezco-mde-body li p').first(), '')
            await blockMenuAt(t, host, 'list-item-menu')
            t.step('a quote’s menu')
            await endParagraph(host)
            await typeKeys(host, '> A quote for its menu')
            await blockMenuAt(t, host, 'quote-menu')
            t.step('a table’s menu')
            await host.keyboard.press('Enter')
            await host.keyboard.press('Enter')
            await typeKeys(host, '/table')
            await menuShown(host, 'table')
            await host.keyboard.press('Enter')
            await waitFor(host, () => host.evaluate(() => { const $h = window.editor.state.selection.$head; for (let d = $h.depth; d > 0; d--) if (/table/.test($h.node(d).type.name)) return true; return false }), 3000, 'the caret in the table')
            await typeKeys(host, 'cell')
            await blockMenuAt(t, host, 'table-menu')
            t.step('the whole page: no element of the class anywhere')
            t.eq(await host.locator('[class*="context-menu-item-label"]').count(), 0, 'none in the page')
        },
    },
    {
        // Item 8 from both ends: the Commands hold no insertion (by the
        // palette key and by `>` in the field), and `/` holds no action.
        name: 'final-commands-and-slash-apart',
        tags: ['chrome', 'accept', 'final', 'item-8'],
        async run(t) {
            const host = await t.host()
            const INSERTS = ['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6', 'Bullet list', 'Numbered list', 'Task list', 'Code block', 'Terminal', 'Quote', 'Callout', 'Math block', 'Footnote', 'Embed', 'Table', 'Divider', 'Front matter']
            t.step('`>` typed in the title bar: the Commands')
            await host.locator('.mac-titlebar .cm-toolbar-input').click()
            await host.keyboard.press('Control+KeyA')
            await typeKeys(host, '>')
            await answered(host)
            const all = await rowsOf(host)
            t.log(`> rows: ${all.join(' | ')}`)
            t.expect(all.length > 0 && !all.some((r) => INSERTS.includes(r)), 'the `>` Commands: no insertion')
            for (const q of ['embed', 'table', 'code', 'divider', 'front']) {
                await host.keyboard.press('Control+KeyA')
                await typeKeys(host, `>${q}`)
                await answered(host)
                const rows = await rowsOf(host)
                t.expect(!rows.some((r) => INSERTS.includes(r)), `">${q}" offers no insertion (${rows.join(', ')})`)
            }
            await t.shot(host, 'commands')
            await host.keyboard.press('Escape')
            t.step('`/` in the note: no action')
            await endParagraph(host)
            for (const q of ['share', 'save', 'settings', 'live']) {
                await typeKeys(host, `/${q}`)
                await frames(host)
                const titles = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-slash-menu:not(.ezco-mde-callout-menu) .ezco-mde-slash-item-title')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.textContent))
                t.log(`/${q}: ${titles.join(', ')}`)
                t.expect(titles.every((x) => INSERTS.includes(x)), `"/${q}" offers insertions only (${titles.join(', ')})`)
                await host.keyboard.press('Escape')
                for (let i = 0; i <= q.length; i++) await host.keyboard.press('Backspace')
            }
            await typeKeys(host, '/head')
            await menuShown(host, 'Heading')
            const heads = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-slash-item-title')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.textContent))
            t.expect(heads.includes('Heading 1'), `"/head" offers Heading 1 (${heads.join(', ')})`)
            await t.shot(host, 'slash')
            await host.keyboard.press('Escape')
        },
    },
    {
        // Item 9: the settings file's own text governs the switch: written
        // by hand (`autosave: false`, ⌘S), the toggle says off and holds in
        // an ordinary note; written back to true by hand, it says on.
        name: 'final-autosave-by-the-file-text',
        tags: ['chrome', 'accept', 'final', 'item-9'],
        async run(t) {
            const host = await t.host()
            const tag = tagOf()
            t.step('the device settings file: autosave false, typed, ⌘S')
            let code = await openDeviceSettings(host)
            await replaceWith(host, code, [`# by hand ${tag}`, 'files:', '  autosave: false'])
            await t.within(host, async () => (await autosaveOf(host)) === 'off', 5000, 'the dot says autosave off')
            await t.shot(host, 'file-off')
            t.step('sharing.md: typed, unsaved, still off')
            await openFile(host, 'sharing.md')
            await fileOpen(host, 'sharing.md')
            const words = ` typed with the file off ${tag}`
            await typeAt(host, host.locator('.ezco-mde-body h1').first(), words)
            await t.within(host, async () => (await dotOf(host))?.state === 'dirty', 3000, 'the dot says unsaved')
            await idle(host)
            t.eq(await autosaveOf(host), 'off', 'still off after typing')
            t.eq((await dotOf(host))?.state, 'dirty', 'still unsaved once idle')
            const disk = () => host.evaluate(() => window.editor.storage.persistence.options.fs.readFile('sharing.md').then(String).catch(() => ''))
            t.expect(!(await disk()).includes(words.trim()), 'nothing written')
            await t.shot(host, 'note-dirty')
            await host.keyboard.press('Control+KeyS')
            await t.within(host, async () => (await dotOf(host))?.state === 'saved', 5000, '⌘S: saved')
            t.expect((await disk()).includes(words.trim()), '⌘S wrote the words')
            t.step('the file again: autosave true by hand, ⌘S')
            code = await openDeviceSettings(host)
            t.expect(/autosave: false/.test(await codeText(host)), 'the file still says false')
            await replaceWith(host, code, [`# by hand ${tag}`, 'files:', '  autosave: true'])
            await t.within(host, async () => (await autosaveOf(host)) === 'on', 5000, 'the dot says autosave on')
            t.step('sharing.md: typed, written by itself')
            await openFile(host, 'sharing.md')
            await fileOpen(host, 'sharing.md')
            const more = ` typed with the file on ${tag}`
            await typeAt(host, host.locator('.ezco-mde-body h1').first(), more)
            await t.within(host, async () => (await disk()).includes(more.trim()), 10_000, 'written as typed')
            await t.within(host, async () => (await dotOf(host))?.state === 'saved', 5000, 'the dot says saved')
            await t.shot(host, 'note-saved')
        },
    },
)

// Item 9 on a live share: what the host's dot says while the peer types,
// with autosave on (written, saved) and off (unsaved until ⌘S).
for (const mode of ['on', 'off']) {
    scenarios.push({
        name: `final-dot-while-the-peer-types-${mode}`,
        tags: ['chrome', 'accept', 'final', 'item-9', 'live'],
        async run(t) {
            const host = await t.host()
            if ((await autosaveOf(host)) !== mode) await flip(host, 'dot', mode)
            const { peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            await idle(host)
            const before = (await dotOf(host))?.state
            t.log(`host dot before: ${JSON.stringify(await dotOf(host))}; peer dot: ${JSON.stringify(await dotOf(peer))}`)
            t.step(`the peer types (host autosave ${mode})`)
            const words = `peer ${tagOf()} typed`
            await typeLineInList(peer, words)
            await t.within(host, async () => (await textOf(host)).includes(words), 5000, 'the host shows the words')
            await settled([host, peer])
            const disk = () => host.evaluate(() => window.editor.storage.persistence.options.fs.readFile('sharing.md').then(String).catch(() => ''))
            const dot = await dotOf(host)
            t.log(`host dot after: ${JSON.stringify(dot)} (before ${before}); peer dot: ${JSON.stringify(await dotOf(peer))}`)
            if (mode === 'on') {
                await t.within(host, async () => (await disk()).includes(words), 10_000, 'autosave on: the peer’s words written to the host’s file')
                await t.within(host, async () => (await dotOf(host))?.state === 'saved', 5000, 'autosave on: the dot says saved')
            } else {
                t.eq(dot?.state, 'dirty', 'autosave off: the host’s dot says unsaved')
                t.expect(!(await disk()).includes(words), 'autosave off: nothing written yet')
                await host.locator('.ezco-mde-body h1').first().click()
                await host.keyboard.press('Control+KeyS')
                await t.within(host, async () => (await disk()).includes(words) && (await dotOf(host))?.state === 'saved', 5000, '⌘S: written, saved')
            }
            await t.shots(`after-${mode}`)
        },
    })
}
