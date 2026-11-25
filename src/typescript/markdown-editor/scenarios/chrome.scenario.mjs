// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The chrome: menus, the Commands, save as you type, the indicators' place
// ==============================================================================
//
// Items 7–10 of the third mission (docs/agent-2026-10-26/m3-chrome.md), on
// the host's page, as the maintainer reached them: keys, clicks, the title
// bar's field. Reading `window.editor` and the vault's files is how a
// scenario checks what is there; every action is real input.

import { typeKeys, clickOn, idle, openPalette, runCommand, selectionRead, shareNote, stateOf, stillOf, waitFor } from './lib.mjs'

/** The block insertions (`kind: 'insert'`): the `/` menu's, never the Commands'. */
const INSERTIONS = ['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6', 'Bullet list', 'Numbered list', 'Task list', 'Code block', 'Terminal', 'Doodle', 'Quote', 'Callout', 'Math block', 'Footnote', 'Embed', 'Table', 'Divider', 'Front matter']

const rows = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result-label')].map((l) => l.textContent))
const heading = (page) => page.locator('.ezco-mde-body h1').first()

/** A paragraph of the scenario's own at the note's end, the caret in it. */
async function ownParagraph(page, text) {
    // Held as a hand holds it: a press released at once, keys right after,
    // is lost in Chromium (lib.mjs's `typeAt`).
    await clickOn(page, heading(page))
    // A caret key's move is read by the editor a moment later in Chromium
    // (its selectionchange): the Enter after it waits for it, as a hand
    // does without trying.
    await selectionRead(page)
    await page.keyboard.press('Control+End')
    await selectionRead(page)
    await page.keyboard.press('Enter')
    // At the end of a list (the sharing note ends with one), the new empty
    // item's Enter leaves the list: a paragraph of its own.
    const inList = await page.evaluate(() => { const $h = window.editor.state.selection.$head; for (let d = $h.depth; d > 0; d--) if ($h.node(d).type.name === 'listItem') return true; return false })
    if (inList) await page.keyboard.press('Enter')
    await typeKeys(page, text)
}

/** The open menu's rows as drawn: the label (the item's own text), its
 *  height, where its text starts, and whether a switch or check stands
 *  at the end (its distance from the item's right edge). */
const menuRows = (page, selector) =>
    page.evaluate((selector) => {
        const menu = [...document.querySelectorAll(selector)].pop()
        if (!menu) return null
        return [...menu.querySelectorAll('.ezco-mde-context-menu-item')].map((item) => {
            const box = item.getBoundingClientRect()
            const text = [...item.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim())
            const range = document.createRange()
            if (text) range.selectNodeContents(text)
            const at = text ? range.getBoundingClientRect() : null
            const end = item.querySelector('.ezco-mde-context-menu-switch, .ezco-mde-context-menu-check')
            return {
                label: text?.textContent.trim() ?? null,
                height: Math.round(box.height * 10) / 10,
                textX: at ? Math.round(at.left - box.left) : null,
                glyph: !!item.querySelector('.ezco-mde-context-menu-item-icon'),
                end: end ? Math.round(box.right - end.getBoundingClientRect().right) : null,
            }
        })
    }, selector)

/** Item 7's checks on one open menu. */
async function checkMenu(t, page, selector, name) {
    await page.locator(selector).last().waitFor({ timeout: 5000 })
    await stillOf(page, selector)
    const items = await menuRows(page, selector)
    t.log(`${name}: ${JSON.stringify(items)}`)
    t.eq(await page.locator('.ezco-mde-context-menu-item-label').count(), 0, `${name}: no label element`)
    t.expect(items?.length > 0 && items.every((i) => i.label), `${name}: every row has its label as text`)
    // Rows as tall as they were (30.9px; Firefox's "Inline code" row wraps
    // its `</>` glyph, before and after alike: SESSION.md).
    t.expect(items.every((i) => Math.abs(i.height - 30.9) < 1 || (t.browser === 'firefox' && i.label === 'Inline code')), `${name}: rows 30.9px`)
    t.expect(items.every((i) => i.textX === (i.glyph ? 40 : 10)), `${name}: the text 10px in, 40px after a glyph`)
    t.expect(items.every((i) => i.end === null || i.end === 10), `${name}: a switch or check at the row's end`)
    await t.shot(page, name)
    await page.keyboard.press('Escape')
}

/** The palette's settings mode narrowed to `filter`, the row holding
 *  `row` chosen by the arrows and Enter. The field is clicked (the editor's
 *  keys do not reach while the focus is in a file shown as code). In
 *  Chromium `setting` typed enters the mode; in Firefox `settings/` does. */
async function settingsRow(page, filter, row) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, 'setting')
    const inMode = () => page.evaluate(() => document.querySelector('.mac-titlebar .cm-toolbar-input').value.startsWith('settings/'))
    // The field has answered what was typed: the mode entered, or rows
    // for "setting" (the Settings row among them).
    await waitFor(page, async () => (await inMode()) || (await rows(page)).some((r) => /^Settings$|Change settings for/.test(r)), 5000, 'the field to answer "setting"')
    if (!(await inMode())) await typeKeys(page, 's/')
    await waitFor(page, inMode, 3000, 'the settings mode')
    await typeKeys(page, filter)
    await waitFor(page, async () => (await rows(page)).some((r) => r.includes(row)), 5000, `the settings row "${row}"`)
    const labels = await rows(page)
    const at = labels.findIndex((r) => r.includes(row))
    const selected = await page.evaluate(() => [...document.querySelectorAll('.cm-search-results li')].findIndex((li) => li.classList.contains('selected')))
    for (let i = Math.max(selected, 0); i < at; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    // (What the row does is waited for by the caller: the file open, the
    // choice written.)
}

/** What the person can see of saving, and what the files say. */
const saveState = (page) =>
    page.evaluate(async () => {
        const e = window.editor
        const settings = e.storage.settings
        const path = settings.file('device')
        const disk = await e.storage.persistence.options.fs.readFile(path).then((t) => (typeof t === 'string' ? t : '')).catch(() => '')
        // The save as the test surface reads it (the save dot is gone).
        const save = e.storage.testing.state().save
        const code = e.storage.persistence.codeView
        return {
            path,
            autosave: settings.get('files.autosave'),
            file: (disk.match(/autosave: (true|false)/) ?? [])[1] ?? 'none',
            disk,
            view: code?.state.doc.toString() ?? null,
            dot: save ? save.state : 'hidden',
            title: save ? `autosave ${save.autosave ? 'on' : 'off'}` : '',
        }
    })

/** Type into the file shown as code, at its end, on a line of its own. */
async function typeInCode(page, text) {
    await page.locator('.ezco-mde-code-host .cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await typeKeys(page, text)
}

export const scenarios = [
    {
        name: 'menu-label',
        tags: ['chrome', 'item-7'],
        async run(t) {
            const host = await t.host()
            await ownParagraph(host, 'A paragraph to open the menus on.')

            t.step('the block menu')
            await host.keyboard.press('Control+Slash')
            await checkMenu(t, host, '.ezco-mde-block-action-menu', 'block-menu')

            t.step('the selection menu')
            await host.keyboard.press('Shift+Home')
            await waitFor(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-selection-menu-btn')].some((b) => b.style.opacity === '1')), 3000, 'the selection button')
            const button = await host.evaluateHandle(() => [...document.querySelectorAll('.ezco-mde-selection-menu-btn')].find((b) => b.style.opacity === '1'))
            const box = await button.boundingBox()
            await host.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
            await checkMenu(t, host, '.ezco-mde-selection-menu', 'selection-menu')

            t.step('a callout’s menu: its kinds checked, a switch')
            // From the paragraph typed above: a new line, `/callout`, Enter;
            // the kind menu, Enter (Note); the caret in the callout.
            await host.keyboard.press('Escape')
            await clickOn(host, host.locator('.ezco-mde-body p', { hasText: 'A paragraph to open the menus on.' }))
            await host.keyboard.press('End')
            await host.keyboard.press('Enter')
            await typeKeys(host, '/callout')
            await waitFor(host, () => host.evaluate(() => document.querySelector('.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-title')?.textContent === 'Callout'), 3000, 'the / menu on Callout')
            await host.keyboard.press('Enter')
            await host.locator('.ezco-mde-callout-menu').waitFor({ timeout: 3000 })
            await host.keyboard.press('Enter')
            const inCallout = () => host.evaluate(() => { const $h = window.editor.state.selection.$head; for (let d = $h.depth; d > 0; d--) if ($h.node(d).type.name === 'callout') return true; return false })
            await waitFor(host, inCallout, 3000, 'the caret in the callout')
            await typeKeys(host, 'Callout body')
            await host.keyboard.press('Control+Slash')
            await host.locator('.ezco-mde-block-action-menu').last().waitFor({ timeout: 3000 })
            const kinds = await menuRows(host, '.ezco-mde-block-action-menu')
            t.expect(kinds?.some((k) => k.label === 'Collapsible' && k.end === 10), 'the callout’s menu: the Collapsible switch')
            // The kinds stand behind one row since mission 11 (A4): "Callout
            // kind", the menu's first, opened by → and closed again by ←.
            t.expect(kinds?.some((k) => k.label === 'Callout kind'), 'the callout’s menu: one row for its kinds')
            await host.keyboard.press('ArrowRight')
            await host.locator('.ezco-mde-block-action-menu .ezco-mde-context-submenu').waitFor({ timeout: 3000 })
            const folded = await menuRows(host, '.ezco-mde-block-action-menu .ezco-mde-context-submenu')
            t.expect(folded?.some((k) => k.label === 'Note' && k.end === 10), 'the callout’s kinds, Note checked')
            await host.keyboard.press('ArrowLeft')
            await waitFor(host, () => host.evaluate(() => !document.querySelector('.ezco-mde-block-action-menu .ezco-mde-context-submenu')), 3000, 'the kinds to close')
            await checkMenu(t, host, '.ezco-mde-block-action-menu', 'callout-menu')

            t.step('the share dialog')
            await runCommand(host, 'Share this note')
            await host.locator('.ezco-mde-share-dialog').waitFor({ timeout: 5000 })
            await checkMenu(t, host, '.ezco-mde-share-dialog', 'share-dialog')

            t.step('shared: the presence detail')
            await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const status = host.locator('.ezco-mde-live-status:visible').first()
            await status.waitFor({ timeout: 10_000 })
            await status.click()
            await checkMenu(t, host, '.ezco-mde-live-pane', 'presence-detail')
        },
    },
    {
        name: 'commands-actions',
        tags: ['chrome', 'item-8'],
        async run(t) {
            const host = await t.host()

            t.step('the commands’ key: actions only')
            await openPalette(host)
            await waitFor(host, async () => (await rows(host)).includes('Save'), 5000, 'the Commands to list Save')
            const listed = await rows(host)
            t.log(`Commands: ${listed.join(' | ')}`)
            t.eq(listed.filter((r) => INSERTIONS.includes(r)), [], 'no block insertion among the Commands')
            for (const action of ['Save', 'Share this note…', 'Open share link…', 'Open file', 'Create new file', 'Import file(s)', 'Import folder', 'Settings', 'Fold this block']) t.expect(listed.includes(action), `the Commands offer "${action}"`)
            t.expect(listed.includes('Save as you type') || listed.includes('Stop saving as you type'), 'the Commands offer the autosave switch')
            await t.shot(host, 'commands')

            t.step('an insertion’s name finds nothing')
            await typeKeys(host, 'heading')
            // The rows filtered by what was typed: "Save" no longer listed.
            await waitFor(host, async () => !(await rows(host)).includes('Save'), 5000, 'the Commands filtered by "heading"')
            t.eq((await rows(host)).filter((r) => INSERTIONS.includes(r)), [], '"heading" finds no insertion')
            await t.shot(host, 'commands-heading')
            await host.keyboard.press('Escape')
            await host.keyboard.press('Escape')

            t.step('`/` holds the insertions, and no action')
            await clickOn(host, heading(host))
            await selectionRead(host)
            await host.keyboard.press('Control+End')
            await selectionRead(host) // (as in `ownParagraph`)
            await host.keyboard.press('Enter')
            await typeKeys(host, '/')
            await waitFor(host, () => host.evaluate(() => !!document.querySelector('.ezco-mde-slash-menu .ezco-mde-slash-item')), 3000, 'the / menu')
            const slash = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-slash-item-title')].map((e) => e.textContent))
            t.eq(slash, INSERTIONS, 'the / menu lists the insertions')
            await t.shot(host, 'slash')
            await host.keyboard.press('Escape')
        },
    },
    {
        name: 'settings-file-autosave',
        tags: ['chrome', 'item-9'],
        async run(t) {
            const host = await t.host()
            // Fresh words per run: a persistent profile keeps the file.
            const run = Math.random().toString(36).slice(2, 7)
            const OFF = `# typed with autosave off ${run}`
            const DOT = `# typed, then on from the palette ${run}`
            const ON = `# typed with autosave on ${run}`
            // A persistent profile may keep an earlier run's choice: on, by
            // the Commands, as a person would put it back.
            if (!(await saveState(host)).autosave) await runCommand(host, 'Save as you type')

            t.step('the device settings file, opened from the settings mode')
            await settingsRow(host, 'open settings', 'Open the settings file')
            await waitFor(host, () => host.evaluate(() => !!window.editor.storage.persistence.codeView && window.editor.storage.persistence.options.filepath?.startsWith('.settings/')), 10_000, 'the settings file open as code')
            await waitFor(host, async () => (await saveState(host)).view !== null && (await saveState(host)).view.length > 0, 15_000, 'the file’s text in the view')
            let s = await saveState(host)
            t.log(`opened ${s.path}: autosave ${s.autosave}, file says ${s.file}`)
            t.eq(s.autosave, true, 'autosave on to start with')
            await t.shot(host, 'settings-open')

            t.step('“Autosave” turned off from the settings mode, the file open')
            await settingsRow(host, 'autosave', 'Autosave')
            await host.keyboard.press('Escape')
            await t.within(host, async () => (await saveState(host)).file === 'false', 20_000, 'the file to say autosave: false')
            await t.within(host, async () => /autosave: false/.test((await saveState(host)).view ?? ''), 20_000, 'the view to show the choice')
            s = await saveState(host)
            t.eq(s.autosave, false, 'autosave off')
            await t.shot(host, 'toggled-off')

            t.step('typed in the file: unsaved, the switch stays off')
            await typeInCode(host, OFF)
            await t.within(host, async () => (await saveState(host)).dot === 'dirty', 3000, 'unsaved')
            // Idle: no save scheduled or under way (autosave's pause would
            // have scheduled one), so none is coming.
            await idle(host)
            s = await saveState(host)
            t.eq(s.autosave, false, 'autosave still off after typing')
            t.eq(s.file, 'false', 'the file still says autosave: false')
            t.expect(!s.disk.includes(OFF), 'nothing written while autosave is off')
            t.eq(s.title, 'autosave off', 'unsaved, autosave off')
            await t.shot(host, 'typed-unsaved')

            t.step('⌘S writes the file, with the choice')
            await host.keyboard.press('Control+KeyS')
            await t.within(host, async () => (await saveState(host)).disk.includes(OFF), 20_000, 'the edits written')
            await t.within(host, async () => (await saveState(host)).dot === 'saved', 5000, 'saved')
            s = await saveState(host)
            t.eq(s.file, 'false', 'the saved file keeps autosave: false')
            t.eq(s.autosave, false, 'autosave still off after the save')
            await t.shot(host, 'saved')

            t.step('typed again, then “Save as you type” on from the palette (the save dot that had it is gone)')
            await typeInCode(host, DOT)
            await t.within(host, async () => (await saveState(host)).dot === 'dirty', 3000, 'unsaved')
            // From the title bar's field (`>`): the editor's keys do not
            // reach from a file shown as code.
            await host.locator('.mac-titlebar .cm-toolbar-input').click()
            await host.keyboard.press('Control+KeyA')
            await typeKeys(host, '>Save as you type')
            await waitFor(host, () => host.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() === 'Save as you type'), 5000, 'the switch selected')
            await host.keyboard.press('Enter')
            await idle(host)
            { const st = await saveState(host); t.log(`after the switch: ${JSON.stringify({ autosave: st.autosave, file: st.file, title: st.title, disk: st.disk.slice(0, 400) })}`) }
            await t.within(host, async () => (await saveState(host)).file === 'true' && (await saveState(host)).disk.includes(DOT), 20_000, 'the file to have the edits and autosave: true')
            await t.within(host, async () => /autosave: true/.test((await saveState(host)).view ?? ''), 10_000, 'the view to show autosave: true')
            t.eq((await saveState(host)).autosave, true, 'autosave on')

            t.step('typed with autosave on: written after a pause')
            await typeInCode(host, ON)
            await t.within(host, async () => (await saveState(host)).disk.includes(ON), 20_000, 'the edit written as typed')
            t.eq((await saveState(host)).autosave, true, 'autosave still on')
            await t.shot(host, 'autosaved')
        },
    },
    {
        name: 'settings-file-race',
        tags: ['chrome', 'item-9'],
        // The critic's race: typed in the settings file with autosave on,
        // "Stop saving as you type" from the field, eight rounds: at once
        // (the save's pause still running), or once the typing's save has
        // landed. (The rounds used to wait 200-800 ms of the clock before
        // the command; the two states those times fell on are waited for
        // instead.) Every typed line must survive, in the view and (after
        // ⌘S) in the file, and the setting must stay off.
        async run(t) {
            const host = await t.host()
            const run = Math.random().toString(36).slice(2, 7)
            /** A command from the title bar's field (`>` and its name):
             *  the editor's keys do not reach from the code view. */
            const command = async (name) => {
                await host.locator('.mac-titlebar .cm-toolbar-input').first().click()
                await host.keyboard.press('Control+KeyA')
                await typeKeys(host, `>${name}`)
                await waitFor(host, async () => (await rows(host)).includes(name), 5000, `the command "${name}"`)
                await host.keyboard.press('Enter')
            }
            if (!(await saveState(host)).autosave) await command('Save as you type')
            await settingsRow(host, 'open settings', 'Open the settings file')
            await waitFor(host, async () => ((await saveState(host)).view ?? '').length > 0, 30_000, 'the settings file open as code')
            const typed = []
            for (const [round, when] of ['at once', 'saved', 'at once', 'saved', 'at once', 'saved', 'at once', 'saved'].entries()) {
                t.step(`round ${round}: typed with autosave on, off ${when}`)
                if (!(await saveState(host)).autosave) await command('Save as you type')
                await t.within(host, async () => !/autosave: false/.test((await saveState(host)).view ?? ''), 20_000, 'the view not to say autosave: false')
                const line = `# race ${round} ${run}`
                typed.push(line)
                await typeInCode(host, line)
                if (when === 'saved') await waitFor(host, async () => !(await stateOf(host)).file.unsaved, 10_000, 'the line saved')
                await command('Stop saving as you type')
                await t.within(host, async () => { const s = await saveState(host); return s.file === 'false' && /autosave: false/.test(s.view ?? '') }, 20_000, 'the file and the view to say autosave: false')
                await idle(host)
                const s = await saveState(host)
                t.eq(s.autosave, false, `round ${round}: the setting stays off`)
                t.eq(s.file, 'false', `round ${round}: the file says off`)
                // (Trimmed: after a mapping's line the YAML view indents a
                // new line, as a person sees it typed.)
                const lines = (s.view ?? '').split('\n').map((l) => l.trim())
                t.eq(typed.filter((l) => !lines.includes(l)), [], `round ${round}: every typed line in the view, whole`)
                await t.shot(host, `round-${round}`)
            }
            t.step('⌘S: every line in the file, the choice kept')
            await host.locator('.ezco-mde-code-host .cm-content').first().click()
            await host.keyboard.press('Control+KeyS')
            await t.within(host, async () => { const d = (await saveState(host)).disk; return typed.every((l) => d.includes(l)) }, 20_000, 'every typed line in the file')
            const s = await saveState(host)
            t.eq(s.file, 'false', 'the file still says off')
            t.eq(s.autosave, false, 'the setting still off')
            await t.shot(host, 'saved')
            // Put back as found, by the Commands.
            await command('Save as you type')
        },
    },
    {
        name: 'indicators-place',
        tags: ['chrome', 'item-10'],
        async run(t) {
            const host = await t.host()
            const place = () =>
                host.evaluate(() => {
                    const r = (el) => {
                        if (!el) return null
                        const b = el.getBoundingClientRect()
                        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width }
                    }
                    const slot = document.querySelector('.mac-titlebar .ezco-mde-chrome-end')
                    return {
                        slot: r(slot),
                        shown: !!slot && getComputedStyle(slot).display !== 'none',
                        presence: !!document.querySelector('.mac-titlebar .ezco-mde-live-status:not([hidden])'),
                        dot: !!document.querySelector('.ezco-mde-save-dot'),
                        ring: (() => { const d = document.querySelector('.mac-titlebar .ezco-mde-live-status:not([hidden]) .ezco-mde-live-dot'); if (!d) return null; const c = getComputedStyle(d); return { width: c.width, ring: c.boxShadow !== 'none', filled: c.backgroundColor !== 'rgba(0, 0, 0, 0)' } })(),
                        inPill: !!document.querySelector('.cm-toolbar-panel .ezco-mde-chrome-end, .cm-toolbar-panel .ezco-mde-live-status'),
                        pill: r(document.querySelector('.mac-titlebar .cm-toolbar-panel')),
                        bar: r(document.querySelector('.mac-titlebar')),
                        toggle: r(document.querySelector('.mac-titlebar .ezco-mde-app-menu-button')),
                    }
                })

            t.step('at rest: nothing (the save dot is gone, mission 5)')
            let p = await place()
            t.log(JSON.stringify(p))
            t.expect(!p.presence, 'no presence before a share')
            t.expect(!p.dot && !p.shown, 'no save dot, and the slot hidden')
            await t.shot(host, 'quiet')

            t.step('shared: the indicators beside the field, before the theme switch')
            await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            await t.within(host, async () => (await place()).shown, 10_000, 'the indicators to show')
            p = await place()
            t.log(JSON.stringify(p))
            t.expect(!p.inPill, 'nothing inside the toolbar’s field')
            t.expect(p.ring?.ring && !p.ring.filled, 'the presence waiting: a hollow ring')
            t.expect(p.slot && p.pill && p.slot.left >= p.pill.right, 'right of the field')
            t.expect(p.slot && p.toggle && p.slot.right <= p.toggle.left, 'left of the theme switch')
            t.expect(p.slot && p.bar && p.slot.top >= p.bar.top && p.slot.bottom <= p.bar.bottom, 'within the title bar’s height')
            await t.shot(host, 'shared')

            t.step('after the field in the keys’ order')
            await host.locator('.mac-titlebar .cm-toolbar-input').first().click()
            await host.keyboard.press('Escape')
            await host.locator('.mac-titlebar .cm-toolbar-input').first().focus()
            await host.keyboard.press('Tab')
            const focused = await host.evaluate(() => document.activeElement?.className ?? '')
            t.expect(/ezco-mde-live-status/.test(focused), `Tab from the field reaches the presence (got "${focused}")`)
            await host.keyboard.press('Enter')
            await t.within(host, async () => (await host.locator('.ezco-mde-context-menu').count()) > 0, 3000, 'Enter on it opens the detail')
            await t.shot(host, 'detail-by-keys')
            await host.keyboard.press('Escape')
        },
    },
]
