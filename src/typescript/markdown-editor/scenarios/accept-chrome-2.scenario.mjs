// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 5, stream `chrome-2`: the builder's matrix
// ==============================================================================
//
// The settings file (a stray `s`, a broken file said and repaired, the
// file's row second), the delete question keeping the name, the content
// column's place across files (and the layout-shift check over a table of
// transitions), lists' code blocks, the front matter at rest, the code
// host's width, typing replacements and quotes, the quote wrap, and the
// one rule that an undone automatic transaction is not done again by the
// same next key. Real input only; the page is read to assert; every wait
// is on exposed state (lib.mjs, the test surface).

import { columnOf, drawn, fileOpen, frames, idle, layoutShifts, markdownOf, pasteIntoNote, ready, selectionRead, stateOf, typeAt, typeKeys, waitFor } from './lib.mjs'

/** The demo's own note, alone (no share). */
const solo = (t) => t.side('solo', '?ws')

// ------------------------------------------------------------------------------
// The title bar's field and the file shown as code
// ------------------------------------------------------------------------------

const FIELD = '.mac-titlebar .cm-toolbar-input'
const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-results .cm-search-result-label')].map((r) => r.textContent.trim()))
const selectedOf = (page) => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
/** The file shown as code: its view (text, caret, focus). */
const codeState = (page) => page.evaluate(() => {
    const v = window.editor.storage.persistence.codeView
    return v ? { text: v.state.doc.toString(), head: v.state.selection.main.head, focused: v.hasFocus } : null
})
const codeText = async (page) => (await codeState(page))?.text ?? ''
/** The device settings file as stored (read through the editor's fs). */
const deviceFile = (page) => page.evaluate(async () => {
    const s = window.editor.storage.settings
    const path = s.file('device')
    const fs = window.editor.storage.persistence.options.fs
    return { path, text: (await fs.exists(path)) ? await fs.readFile(path) : null }
})

/** The settings mode, by the field: click, type `setting`, until `settings/`. */
async function settingsMode(page) {
    const field = page.locator(FIELD)
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, 'setting')
    await waitFor(page, async () => (await field.inputValue()).startsWith('settings/'), 10_000, 'the settings/ mode')
    await waitFor(page, async () => (await rowsOf(page)).length > 0, 5000, 'the settings rows')
}

/** The device settings file opened from the settings mode's row. */
async function openDeviceSettings(page) {
    await settingsMode(page)
    await waitFor(page, async () => (await rowsOf(page)).some((r) => r.startsWith('Open the settings file')), 5000, 'the row')
    for (let i = 0; i < 40 && !(await selectedOf(page)).startsWith('Open the settings file'); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await page.locator(FIELD).inputValue()).endsWith('.yaml'), 30_000, 'the settings file')
    await idle(page)
    await waitFor(page, async () => !!(await codeState(page)), 10_000, 'the code view')
}

// ==============================================================================
// The scenarios
// ==============================================================================

/** Until the row `label` shows, then ↓ to it. */
async function pick(page, label) {
    await waitFor(page, async () => (await rowsOf(page)).includes(label), 10_000, `the row ${label}`)
    for (let i = 0; i < 12 && (await selectedOf(page)) !== label; i++) await page.keyboard.press('ArrowDown')
}

/** A new file by the field (the title bar's, or `field`): its name,
 *  "Create new file", Enter; open. */
async function newFile(page, name, field = FIELD) {
    await page.locator(field).first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.trim() === n), `Create new file "${name}"`), 10_000, 'the create row')
    for (let i = 0; i < 12 && !(await page.evaluate(() => document.activeElement?.closest('.cm-toolbar-panel')?.querySelector('.cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')).startsWith('Create new file'); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, () => page.evaluate((n) => window.editor.storage.persistence.options.filepath === n, name), 30_000, `the new file ${name}`)
    await idle(page)
}

/** The title bar's question standing (codeblock's `data-asking`). */
const askingOf = (page) => page.locator('.mac-titlebar .cm-toolbar-panel').first().getAttribute('data-asking')

// ------------------------------------------------------------------------------
// The layout-shift table (lib.mjs's `layoutShifts`)
// ------------------------------------------------------------------------------

const WIDE = { width: 1600, height: 900 }
const OUTLINED = 'c2-outlined.md'
const PLAIN = 'c2-plain.md'

/** The two notes the table opens: one with headings (an outline), one
 *  without; made by the field (`field`), typed as a person does. */
async function twoNotes(page, field = FIELD) {
    await newFile(page, PLAIN, field)
    await page.locator('.ezco-mde-body').first().click()
    await typeKeys(page, 'A plain note, nothing to outline, long enough to fill the measure of the column from one side to the other.')
    await idle(page)
    await newFile(page, OUTLINED, field)
    await page.locator('.ezco-mde-body').first().click()
    await typeKeys(page, '# Outlined')
    await page.keyboard.press('Enter')
    await typeKeys(page, 'A note with headings, long enough to fill the measure of the column from one side to the other.')
    await page.keyboard.press('Enter')
    await typeKeys(page, '## Second')
    await page.keyboard.press('Enter')
    await typeKeys(page, 'More.')
    await idle(page)
}

/** Until the rail shows (or not) a panel, drawn. */
const railShows = (page, selector, shown) =>
    waitFor(page, () => page.evaluate(([sel, want]) => [...document.querySelectorAll(sel)].some((el) => el.getBoundingClientRect().width > 0) === want, [selector, shown]), 5000, `${selector} ${shown ? 'shown' : 'gone'}`)

/** A key pressed in the note, then until `until(page)`. */
const keyThen = (key, until) => async (page) => {
    await page.locator('.ezco-mde-body').first().click()
    await page.keyboard.press(key)
    await until(page)
    await idle(page)
}

/** The single editor's transitions. */
const SINGLE = [
    { name: 'open a note without an outline', act: async (page) => { await openByField(page, PLAIN) } },
    { name: 'open a note with an outline', act: async (page) => { await openByField(page, OUTLINED) } },
    { name: 'the file tree shown (⌘⇧E)', act: keyThen('Control+Shift+KeyE', (p) => railShows(p, '.ezco-mde-files', true)) },
    { name: 'the file tree put away (⌘⇧E)', act: keyThen('Control+Shift+KeyE', (p) => railShows(p, '.ezco-mde-files', false)) },
    { name: 'the rail folded (⌘⌥B)', act: keyThen('Control+Alt+KeyB', (p) => waitFor(p, () => p.evaluate(() => !!document.querySelector('.ezco-mde-rail.is-collapsed')), 5000, 'the rail folded')) },
    { name: 'the rail unfolded (⌘⌥B)', act: keyThen('Control+Alt+KeyB', (p) => waitFor(p, () => p.evaluate(() => !document.querySelector('.ezco-mde-rail.is-collapsed')), 5000, 'the rail unfolded')) },
    { name: 'open the demo’s note (an outline, comments)', act: async (page) => { await openByField(page, 'test.md') } },
    { name: 'the comments panel shown (⌘⇧M)', act: keyThen('Control+Shift+KeyM', (p) => railShows(p, '.ezco-mde-comments .ezco-mde-comment-margin', true)) },
    { name: 'the comments panel put away (⌘⇧M)', act: keyThen('Control+Shift+KeyM', (p) => railShows(p, '.ezco-mde-comments .ezco-mde-comment-margin', false)) },
    { name: 'back to the note without an outline', act: async (page) => { await openByField(page, PLAIN) } },
]

/** The single editor's table at `width` (right to left with `rtl`: the
 *  page's `dir` set before the notes are made, as a host sets it). */
const layoutCase = (name, width, rtl = false) => ({
    name,
    tags: ['chrome-2', 'layout'],
    async run(t) {
        const page = await solo(t)
        await page.setViewportSize({ width, height: 900 })
        if (rtl) await page.evaluate(() => { document.documentElement.dir = 'rtl' })
        await twoNotes(page)
        await openByField(page, PLAIN)
        t.log('the column:', JSON.stringify(await columnOf(page)))
        if (width === 1600 && !rtl) await t.shots('plain')
        // The comments panel takes the room beside the note it needs (360px,
        // the maintainer: "with little room the note narrows"): under about
        // 1600 wide that room is the centring's, and the note moves or
        // narrows by design. Measured and logged there, not asserted
        // (`moves`); at 1600 it must not move.
        const PANEL = /comments panel/
        const table = width < 1600 ? SINGLE.map((row) => (PANEL.test(row.name) ? { ...row, moves: 'the panel takes the centring’s room below 1600 wide' } : row)) : SINGLE
        await layoutShifts(t, page, table)
        if (width === 1600 && !rtl) await t.shots('after-table')
    },
})

/** A note opened by the title bar's field, until loaded. */
async function openByField(page, name, field = FIELD) {
    await page.locator(field).first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.trim() === n), name), 5000, `a row for ${name}`)
    for (let i = 0; i < 12 && !(await page.evaluate(() => document.activeElement?.closest('.cm-toolbar-panel')?.querySelector('.cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')).startsWith(name); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await fileOpen(page, name)
    await frames(page)
}

// ------------------------------------------------------------------------------
// Typing in the note
// ------------------------------------------------------------------------------

/** A fresh paragraph under the note's title: End, Enter. */
async function freshLine(page) {
    await typeAt(page, page.locator('.ezco-mde-body > h1').first(), '')
    await page.keyboard.press('Enter')
    await drawn(page)
}

/** The caret's textblock's text. */
const caretLine = (page) => page.evaluate(() => window.editor.state.selection.$from.parent.textContent)
/** The automatic transactions' state (automatic.ts, on the test surface). */
const automaticOf = async (page) => (await stateOf(page))?.automatic ?? null

/** In the code view, at its end: each of `lines` on a line of its own
 *  (the view's own indent taken back, as a person does). Not saved. */
async function typeLines(page, lines) {
    await page.locator('.mac-window .ezco-mde-code-host .cm-content').click()
    await page.keyboard.press('Control+End')
    await frames(page)
    for (const line of lines) {
        if ((await codeText(page)).length && !(await codeText(page)).endsWith('\n')) await page.keyboard.press('Enter')
        else if ((await codeText(page)).split('\n').at(-1) !== '') await page.keyboard.press('Enter')
        for (let k = 0; k < 8 && /^\s+$/.test((await codeText(page)).split('\n').at(-1)); k++) await page.keyboard.press('Backspace')
        await typeKeys(page, line)
    }
}

/** ⌘S in the file shown as code, its view focused first. */
async function saveCode(page) {
    await page.locator('.mac-window .ezco-mde-code-host .cm-content').click()
    await waitFor(page, () => page.evaluate(() => !!window.editor.storage.persistence.codeView?.hasFocus), 5000, 'the code focused')
    await page.keyboard.press('Control+KeyS')
    await waitFor(page, async () => !(await settingsState(page)).dirty, 5000, 'the file saved')
}

/** The autosave switch flipped, as the save dot's "Save as you type" did:
 *  now the palette's pair of commands from the title bar's field (tabs-2
 *  removed the dot), until the test surface says the new state. */
async function flipAutosaveByDot(page) {
    const on = (await stateOf(page))?.save?.autosave
    const label = on ? 'Stop saving as you type' : 'Save as you type'
    await page.locator(FIELD).click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, '>')
    await typeKeys(page, label)
    await pick(page, label)
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await stateOf(page))?.save?.autosave === !on, 5000, `autosave ${on ? 'off' : 'on'}`)
}

/** A switch flipped from the settings mode: `filter` typed, ↓ to the row
 *  matching `row`, Enter; then Escape. */
async function flipBySettingsMode(page, filter, row) {
    await settingsMode(page)
    await typeKeys(page, filter)
    await waitFor(page, async () => (await rowsOf(page)).some((r) => row.test(r)), 5000, `the row ${row}`)
    for (let i = 0; i < 8 && !row.test(await selectedOf(page)); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
}

/** Until every write of a setting has landed (the test surface's
 *  `settings.writing`) and the editor is idle. */
async function settingsWritten(page) {
    await waitFor(page, async () => ((await stateOf(page))?.settings?.writing ?? 0) === 0, 15_000, 'the settings written')
    await idle(page)
}

/** What the settings say of the files: problems, the view's text, the file's. */
const settingsState = (page) => page.evaluate(async () => {
    const s = window.editor.storage.settings
    const fs = window.editor.storage.persistence.options.fs
    const path = s.file('device')
    return {
        problems: s.config.problems().map((p) => p.message.split('\n')[0]),
        trouble: s.trouble()?.message.split('\n')[0] ?? null,
        file: (await fs.exists(path)) ? await fs.readFile(path) : null,
        bak: (await fs.exists(`${path}.bak`)) ? await fs.readFile(`${path}.bak`) : null,
        view: window.editor.storage.persistence.codeView?.state.doc.toString() ?? null,
        dirty: window.editor.storage.persistence.codeDirty,
    }
})
const count = (text, re) => (text.match(re) ?? []).length

export const scenarios = [
    // --------------------------------------------------------------------------
    // 1. The settings file: a choice made while it is being edited, a broken
    //    file said and repaired; 2. its row second.
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-settings-choice-into-edited-file',
        tags: ['chrome-2', 'settings'],
        async run(t) {
            const page = await solo(t)
            t.step('the device file opened from the settings mode: its row is second')
            await settingsMode(page)
            const rows = await rowsOf(page)
            t.log('rows:', JSON.stringify(rows.slice(0, 4)))
            t.expect(rows[0]?.startsWith('Change settings for'), `the scope first (${rows[0]})`)
            t.expect(rows[1]?.startsWith('Open the settings file'), `the file's row second (${rows[1]})`)
            await t.shots('settings-rows')
            await page.keyboard.press('Escape')
            await openDeviceSettings(page)
            t.step('autosave off from the dot (the file not being edited: written and taken in)')
            await flipAutosaveByDot(page)
            await settingsWritten(page)
            await t.within(page, async () => /autosave: false/.test((await settingsState(page)).view ?? ''), 5000, 'the choice shown in the file')

            t.step('lines typed, not saved (autosave off); a switch flipped from the settings mode meanwhile')
            await typeLines(page, ['editor:', '  measure: 40'])
            t.expect((await settingsState(page)).dirty, 'the typed lines unsaved')
            await flipBySettingsMode(page, 'ellipsis', /Ellipsis/)
            await settingsWritten(page)
            let st = await settingsState(page)
            t.log('after:', JSON.stringify(st))
            t.eq(st.problems, [], 'the file parses')
            t.expect(st.dirty, 'the typed lines still unsaved (the choice taken in under them)')
            t.eq([count(st.view, /^typography:/gm), count(st.view, /^editor:/gm), count(st.view, /measure: 40/g), count(st.view, /ellipsis: false/g)], [1, 1, 1, 1], 'the view: the typed lines and the choice')
            t.eq([count(st.file, /ellipsis: false/g), count(st.file, /measure: 40/g)], [1, 0], 'the file: the choice alone')
            await saveCode(page)
            await idle(page)
            st = await settingsState(page)
            t.expect(st.view === st.file && st.problems.length === 0, `saved by ⌘S as it shows, parsing (${JSON.stringify(st)})`)

            t.step('autosave on; a key half typed (a lone `s`): not written as you type; a switch flipped: refused, said, nothing laid beside it')
            await flipAutosaveByDot(page)
            await settingsWritten(page)
            await typeLines(page, ['s'])
            await idle(page)
            t.expect((await stateOf(page)).file.unsaved, 'the half-typed key not written as you type')
            await flipBySettingsMode(page, 'em dash', /Em dash/)
            await settingsWritten(page)
            st = await settingsState(page)
            t.log('after:', JSON.stringify(st))
            t.expect(/not saved/i.test(st.trouble ?? ''), `the choice refused, said (${st.trouble})`)
            t.eq(count(st.view, /^files:/gm), 1, 'no second files: laid beside the half-typed key')
            t.expect(!/\ns\n?$/.test(st.file ?? ''), 'the file as saved has no lone s')

            t.step('saved broken (Ctrl+S): said in the file’s window and in the settings mode, with the repair')
            await saveCode(page)
            await idle(page)
            await t.within(page, async () => (await settingsState(page)).problems.some((p) => /could not be read/.test(p)), 5000, 'the file not read')
            const line = page.locator('.mac-window .ezco-mde-settings-trouble')
            await t.within(page, () => line.isVisible(), 5000, 'the window’s line')
            t.log('the line:', await line.textContent())
            await t.shots('broken-window')
            await settingsMode(page)
            const broken = await rowsOf(page)
            t.log('rows:', JSON.stringify(broken.slice(0, 4)))
            t.expect(broken[1]?.startsWith('Open the settings file'), 'the file’s row still second')
            t.expect(broken[2]?.startsWith('Repair the settings file'), `the repair third (${broken[2]})`)
            await t.shots('broken-rows')
            for (let i = 0; i < 6 && !(await selectedOf(page)).startsWith('Repair'); i++) await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
            await t.within(page, async () => (await settingsState(page)).problems.length === 0, 10_000, 'the file repaired')
            await idle(page)
            st = await settingsState(page)
            t.log('repaired:', JSON.stringify(st))
            t.expect(/\ns\n?$/.test(st.bak ?? ''), 'the broken text kept in the .bak')
            t.expect(!/^s$/m.test(st.view ?? ''), 'the view shows the repaired text')
            await t.within(page, async () => !(await line.isVisible()), 5000, 'the window’s line gone')
            t.expect(!(await rowsOf(page)).some((r) => r.startsWith('Repair')), 'the repair row gone')
            await t.shots('repaired')
        },
    },
    // --------------------------------------------------------------------------
    // 3. The delete question keeps the file's name in the field
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-delete-keeps-the-name',
        tags: ['chrome-2', 'toolbar'],
        async run(t) {
            const page = await solo(t)
            const name = 'c2-notes/a-note-to-delete.md'
            await newFile(page, name)
            const field = page.locator(FIELD)
            for (const answer of ['Cancel', 'Backspace', 'Delete']) {
                t.step(`the file's row, Delete: the field keeps the name; then ${answer}`)
                await field.click()
                await page.keyboard.press('Control+KeyA')
                await typeKeys(page, 'a-note-to-delete')
                await pick(page, name)
                await page.keyboard.press('Delete')
                await waitFor(page, async () => (await askingOf(page)) === 'Delete?', 3000, 'the question')
                t.eq(await field.inputValue(), name, 'the field keeps the file’s name')
                t.expect(await field.evaluate((f) => f.readOnly), 'read-only while asked')
                t.expect((await field.getAttribute('placeholder')) !== 'Delete?', 'no "Delete?" in the field')
                t.eq(await rowsOf(page), [`Delete "${name}"`, 'Cancel'], 'the act and its "no" as rows')
                if (answer === 'Cancel') {
                    await typeKeys(page, 'x')
                    t.eq(await field.inputValue(), name, 'a key typed does not change the name')
                    await t.shots('asked')
                    await page.keyboard.press('ArrowDown')
                    await page.keyboard.press('Enter')
                } else if (answer === 'Backspace') {
                    await page.keyboard.press('Backspace')
                } else {
                    await page.keyboard.press('Enter')
                }
                await t.within(page, async () => (await askingOf(page)) === null, 5000, 'the question put away')
                await idle(page)
                t.expect(!(await field.evaluate((f) => f.readOnly)), 'the field editable again')
                const exists = await page.evaluate((n) => window.editor.storage.persistence.options.fs.exists(n), name)
                t.eq(exists, answer !== 'Delete', answer === 'Delete' ? 'deleted' : 'not deleted')
            }
        },
    },

    // --------------------------------------------------------------------------
    // 4. The content column's place across files and panels (the table)
    // --------------------------------------------------------------------------
    // The table at the widths a person's window has (the lead, m5 fix
    // round: 1100, 1200, 1400, 1600, and right to left at 1200): wherever
    // the note is at its max width it does not move.
    ...[1100, 1200, 1400, 1600].map((width) => layoutCase(`chrome-2-layout-shift${width === 1600 ? '' : `-${width}`}`, width)),
    layoutCase('chrome-2-layout-shift-rtl-1200', 1200, true),
    {
        name: 'chrome-2-layout-shift-tabs',
        tags: ['chrome-2', 'layout', 'tabs-splits'],
        async run(t) {
            const page = await t.side('tabs', '?tabs')
            await page.setViewportSize(WIDE)
            await fileOpen(page, 'test.md')
            const PANE_FIELD = '.ezco-mde-pane-head .cm-toolbar-input'
            await twoNotes(page, PANE_FIELD)
            // The two notes in two tabs of the pane: the plain one opened in a
            // new tab (⌘⌥N, its field open), the outlined one where it was.
            await page.keyboard.press('Control+Alt+KeyN')
            await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the new tab’s field')
            await typeKeys(page, PLAIN)
            await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.trim() === n), PLAIN), 5000, 'the plain note’s row')
            await page.keyboard.press('Enter')
            await fileOpen(page, PLAIN)
            await page.locator('.ezco-mde-pane .ezco-mde-body:visible').first().click()
            await t.shots('two-tabs')
            const tab = (key, name) => ({ name: `switch tabs to ${name} (${key})`, act: async (p) => { await p.keyboard.press(key); await fileOpen(p, name); await frames(p) } })
            await layoutShifts(t, page, [tab('Control+Alt+Comma', OUTLINED), tab('Control+Alt+Period', PLAIN), tab('Control+Alt+Comma', OUTLINED)])
        },
    },
    // --------------------------------------------------------------------------
    // 8. Typing replacements on by default, with quotes; never in code
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-typing-replacements',
        tags: ['chrome-2', 'typography'],
        async run(t) {
            const page = await solo(t)
            t.step('on by default: dashes, ellipses, quotes, apostrophes')
            await freshLine(page)
            await typeKeys(page, `"Yes," she said -- it's done... ('so' one--two)`)
            t.eq(await caretLine(page), '“Yes,” she said — it’s done… (‘so’ one—two)', 'replaced as typed')
            t.step('a quote after a dash made by the same key opens: said--"no"')
            await page.keyboard.press('Enter')
            await typeKeys(page, 'said--"no"')
            t.eq(await caretLine(page), 'said—“no”', 'the dash, then an opening quote')
            t.step('not in a link’s destination or an HTML tag’s attribute')
            await page.keyboard.press('Enter')
            await typeKeys(page, `[x](https://ex.com/it's--x) and <span title="it's--y">`)
            const typedMd = await markdownOf(page)
            t.expect(typedMd.includes("(https://ex.com/it's--x)") && typedMd.includes(`title="it's--y"`), `as typed (${typedMd.split('\n').find((l) => l.includes('ex.com')) ?? ''})`)
            t.step('not a flag, an arrow, an HTML comment or a divider’s hyphens')
            await page.keyboard.press('Enter')
            await typeKeys(page, 'use --verbose, a --> b, <!-- c, x---y')
            t.eq(await caretLine(page), 'use --verbose, a --> b, <!-- c, x---y', 'left as typed')
            t.step('never in inline code')
            await page.keyboard.press('Enter')
            await typeKeys(page, '`say "a" -- b...` after')
            t.expect((await markdownOf(page)).includes('`say "a" -- b...` after'), 'the code span as typed')
            await t.shots('typed')
            t.step('never in the title bar’s field')
            await page.locator(FIELD).click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, `"a" -- it's`)
            t.eq(await page.locator(FIELD).inputValue(), `"a" -- it's`, 'the field as typed')
            await page.keyboard.press('Escape')
            t.step('never in a code block')
            await typeAt(page, page.locator('.ezco-mde-body > p').last(), '')
            await page.keyboard.press('Enter')
            await typeKeys(page, '```')
            const inField = () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]'))
            const inCode = () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-content') && !!document.activeElement.closest('.cm-editor[data-fence]'))
            await waitFor(page, inField, 5000, 'the fence’s field')
            await typeKeys(page, 'c2-quotes.py')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes('c2-quotes.py'))), 10_000, 'the row to make it')
            await page.keyboard.press('Enter')
            if (!(await waitFor(page, inCode, 3000, 'the code').catch(() => false))) await page.keyboard.press('ArrowDown')
            await waitFor(page, inCode, 5000, 'the caret in the code')
            await idle(page)
            await typeKeys(page, `x = "a" -- 'b'...`)
            await idle(page)
            t.expect((await markdownOf(page)).includes(`x = "a" -- 'b'...`), `the fence as typed (${(await markdownOf(page)).slice(-80)})`)
            await t.shots('code')
        },
    },
    // --------------------------------------------------------------------------
    // 9-10. The quote wrap, and an undone automatic change not made again by
    //       the same next key (one kind of each with real keys)
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-undo-not-reapplied',
        tags: ['chrome-2', 'typography', 'automatic'],
        async run(t) {
            const page = await solo(t)
            const kinds = [
                { name: 'em dash', rule: 'typography.emDash', before: 'Wait--', select: 0, key: ' ', fired: 'Wait— ', plain: 'Wait-- ' },
                { name: 'quote', rule: 'typography.doubleQuotes', before: 'she said ', select: 0, key: '"', fired: 'she said “', plain: 'she said "' },
                { name: 'apostrophe', rule: 'typography.singleQuotes', before: 'it', select: 0, key: "'", fired: 'it’', plain: "it'" },
                { name: 'quote wrap', rule: 'wrap-quotes', before: 'pick this', select: 4, key: '"', fired: 'pick “this”', plain: 'pick "' },
                { name: 'a list (an input rule)', rule: 'input-rule', before: '- ', select: 0, key: 'x', list: true, plain: '- x' },
            ]
            for (const kind of kinds) {
                t.step(`${kind.name}: fired, Ctrl+Z, the same key typed plain, then fired again after something in between`)
                await freshLine(page)
                await typeKeys(page, kind.before)
                const select = async () => { for (let i = 0; i < kind.select; i++) await page.keyboard.press('Shift+ArrowLeft'); await drawn(page) }
                await select()
                await page.keyboard.type(kind.key)
                await drawn(page)
                if (kind.list) t.expect(await page.evaluate(() => window.editor.state.selection.$from.node(-1)?.type.name === 'listItem'), 'a list item made')
                else t.eq(await caretLine(page), kind.fired, 'fired')
                if (kind.name === 'quote wrap') await t.shots('wrapped')
                await page.keyboard.press('Control+KeyZ')
                await drawn(page)
                t.eq((await automaticOf(page))?.armed ?? null, kind.rule, 'the key armed')
                await page.keyboard.type(kind.key)
                await drawn(page)
                t.eq(await caretLine(page), kind.plain, 'typed plain')
                // Something in between: the key taken back, the caret away and back.
                await page.keyboard.press('Backspace')
                if (kind.select) await typeKeys(page, 'this')
                await page.keyboard.press('ArrowLeft')
                await page.keyboard.press('ArrowRight')
                await drawn(page)
                await select()
                await page.keyboard.type(kind.key)
                await drawn(page)
                if (kind.list) t.expect(await page.evaluate(() => window.editor.state.selection.$from.node(-1)?.type.name === 'listItem'), 'a list item made again')
                else t.eq(await caretLine(page), kind.fired, 'fired again')
                // Out of a list made, for the next kind.
                if (kind.list) { await page.keyboard.press('Enter'); await page.keyboard.press('Enter') }
                await page.keyboard.press('End')
            }
            await t.shots('done')
        },
    },
    // --------------------------------------------------------------------------
    // 5. A code block in a list item is one card
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-list-fence-one-card',
        tags: ['chrome-2', 'lists', 'codeblock'],
        async run(t) {
            const page = await solo(t)
            await newFile(page, 'c2-list-fence.md')
            await page.locator('.ezco-mde-body').first().click()
            await pasteIntoNote(page, '- an item with code\n\n  ```js\n  const inItem = 2\n  ```\n\n- [ ] a task with code\n\n  ```js\n  const inTask = 3\n  ```\n')
            await waitFor(page, () => page.evaluate(() => document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-scroller').length === 2), 10_000, 'the two windows')
            await idle(page)
            const gaps = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].map((w) => Math.round(w.querySelector('.cm-scroller').getBoundingClientRect().top - w.querySelector('.cm-panels-top').getBoundingClientRect().bottom)))
            t.eq(gaps, [0, 0], 'the bar on the code, no gap')
            await t.shots('list-fences')
        },
    },
    // --------------------------------------------------------------------------
    // 6. The front matter hidden at rest
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-front-matter-hidden',
        tags: ['chrome-2', 'front-matter'],
        async run(t) {
            const page = await solo(t)
            await newFile(page, 'c2-properties.md')
            await page.locator('.ezco-mde-body').first().click()
            // An empty note to paste the whole file into.
            await page.keyboard.press('Control+KeyA')
            await page.keyboard.press('Backspace')
            await drawn(page)
            await pasteIntoNote(page, '---\ntags: [design, editor]\ndate: 2026-11-06\n---\n\n# With properties\n\nThe body.\n')
            await waitFor(page, () => page.evaluate(() => window.editor.state.doc.firstChild?.type.name === 'frontMatter'), 5000, 'the front matter')
            // Into the body, as a person reads it.
            await typeAt(page, page.locator('.ezco-mde-body > p').last(), '')
            await idle(page)
            const rest = () => page.evaluate(() => { const l = document.querySelector('.ezco-mde-body .ezco-mde-fm-rest'); const fm = document.querySelector('.ezco-mde-body .ezco-mde-front-matter'); return l ? { hidden: l.classList.contains('is-hidden'), text: l.textContent, height: Math.round(l.getBoundingClientRect().height), open: fm.classList.contains('is-open') } : { open: !!fm?.classList.contains('is-open') } })
            t.step('at rest: a blank line, nothing in it')
            const at = await rest()
            t.eq([at.hidden, at.text, at.height > 15, at.open], [true, '', true, false], 'hidden at rest, a line’s height')
            await t.shots('rest')
            t.step('the caret moved up from the title opens it')
            await typeAt(page, page.locator('.ezco-mde-body > h1').first(), '')
            await page.keyboard.press('Home')
            await page.keyboard.press('ArrowUp')
            await drawn(page)
            await t.within(page, async () => (await rest()).open, 3000, 'the YAML open')
            await t.shots('open')
            t.step('Escape: hidden again')
            await page.keyboard.press('Escape')
            await drawn(page)
            await t.within(page, async () => !(await rest()).open, 3000, 'hidden again')
            t.step('a press on the blank line opens it')
            await page.locator('.ezco-mde-body .ezco-mde-fm-rest').click()
            await t.within(page, async () => (await rest()).open, 3000, 'open by a press')
        },
    },
    // --------------------------------------------------------------------------
    // 7. A code file's editor as wide as the code host
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-code-host-full-width',
        tags: ['chrome-2', 'code-files'],
        async run(t) {
            const page = await solo(t)
            await page.setViewportSize(WIDE)
            await openByField(page, 'example.ts')
            await waitFor(page, () => page.evaluate(() => !!document.querySelector('.ezco-mde-code-host .cm-editor')), 10_000, 'the code view')
            await idle(page)
            const widths = await page.evaluate(() => { const host = document.querySelector('.ezco-mde-code-host'); const cm = host.querySelector('.cm-editor'); return { host: Math.round(host.getBoundingClientRect().width), editor: Math.round(cm.getBoundingClientRect().width), width: getComputedStyle(cm).width } })
            t.log('widths:', JSON.stringify(widths))
            t.eq(widths.editor, widths.host, 'the editor as wide as its host')
            await t.shots('code-file')
        },
    },

    // --------------------------------------------------------------------------
    // The critic's cases (m5): each fails on the branch as reviewed.
    // --------------------------------------------------------------------------
    {
        // The writer still breaks the file: a choice laid into the open file
        // under unsaved lines that parse and already hold the choice's group
        // (`typography:` typed, then a typing switch flipped) stands as a
        // second `typography:` block in the view (refreshCode merges by
        // lines); the view no longer parses, and ⌘S writes it so. The
        // builder's SESSION.md names the case; the guard is on text that
        // does not parse before the choice, not after it is laid in.
        name: 'chrome-2-critic-choice-into-same-group',
        tags: ['chrome-2', 'settings', 'critic'],
        async run(t) {
            const page = await solo(t)
            await openDeviceSettings(page)
            await flipAutosaveByDot(page)
            await settingsWritten(page)
            t.step('typed, not saved: a typography group that parses')
            await typeLines(page, ['typography:', '  emDash: false'])
            t.expect((await settingsState(page)).dirty, 'the typed lines unsaved')
            await flipBySettingsMode(page, 'ellipsis', /Ellipsis/)
            await settingsWritten(page)
            const st = await settingsState(page)
            t.log('after:', JSON.stringify(st))
            const parses = await page.evaluate((text) => window.editor.storage.settings.parses(window.editor.storage.settings.file('device'), text), st.view ?? '')
            t.expect(parses, `the view still parses after the choice (${JSON.stringify(st.view)})`)
            t.eq(count(st.view ?? '', /^typography:/gm), 1, 'one typography group in the view')
        },
    },
    {
        // The column moves across the transitions at a width where it is at
        // its max width but the balancing spacer does not fit whole (1100 to
        // about 1330 wide: a 13-inch laptop's window): the builder's table
        // ran at 1600 only. Seen by the critic: 1200 wide, the rail folded,
        // the column moves 60 px (110 px at 1100), in both browsers, LTR and RTL.
        name: 'chrome-2-critic-layout-shift-1200',
        tags: ['chrome-2', 'layout', 'critic'],
        async run(t) {
            const page = await solo(t)
            await page.setViewportSize({ width: 1200, height: 900 })
            await twoNotes(page)
            await openByField(page, PLAIN)
            t.log('the column:', JSON.stringify(await columnOf(page)))
            await layoutShifts(t, page, SINGLE.slice(0, 6))
        },
    },
    {
        // Typing replacements inside syntax that is not prose: a wikilink's
        // target (`[[it's]]` names another note once curled), math
        // (`$f'(x)$`, LaTeX's prime), a bare URL (`a--b` in its path).
        // Seen by the critic: `[[it’s—here]]`, `$f’(x)…$`,
        // `https://ex.com/a—b`, in both browsers.
        name: 'chrome-2-critic-replacements-in-syntax',
        tags: ['chrome-2', 'typography', 'critic'],
        async run(t) {
            const page = await solo(t)
            for (const text of ["see [[it's--here]] ok", "the $f'(x)...$ ok", 'go https://ex.com/a--b ok']) {
                t.step(text)
                await freshLine(page)
                await typeKeys(page, text)
                await idle(page)
                const md = await markdownOf(page)
                const key = text.match(/\[\[.*\]\]|\$.*\$|https:\S+/)[0]
                t.expect(md.includes(key), `${key} as typed (${md.split('\n').find((l) => l.startsWith(text.slice(0, 3))) ?? ''})`)
            }
        },
    },
]

// ==============================================================================
// The acceptance pass (m5, 2026-11-06): the items as the maintainer does them
// ==============================================================================
//
// Written by the acceptance pass, who had not read the stream's code: each
// item done as the maintainer describes it (the settings file open while
// the dropdown chooses, a code block typed into a list, front matter
// reached by its block action, the replacements and the quote wrap typed,
// Markdown files opened in tabs at a wide window), then at most three
// neighbours a person tries next. Named `chrome-2-accept-*`.

/** The fence's field and code, for a code block made by typing ```. */
const fenceField = () => !!document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]')
const fenceCode = () => !!document.activeElement?.classList.contains('cm-content') && !!document.activeElement.closest('.cm-editor[data-fence]')

/** ``` typed where the caret is, the fence's file `name` made by its field,
 *  then `code` typed in it. */
async function typedFence(page, name, code) {
    await typeKeys(page, '```')
    await waitFor(page, () => page.evaluate(fenceField), 5000, 'the fence’s field')
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(n)), name), 10_000, 'the row to make it')
    await page.keyboard.press('Enter')
    if (!(await waitFor(page, () => page.evaluate(fenceCode), 3000, 'the code').catch(() => false))) await page.keyboard.press('ArrowDown')
    await waitFor(page, () => page.evaluate(fenceCode), 5000, 'the caret in the code')
    await idle(page)
    await typeKeys(page, code)
    await idle(page)
}

/** The gap between each fence's bar and its code, in the note. */
const fenceGaps = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].map((w) => {
    const bar = w.querySelector('.cm-panels-top')
    const code = w.querySelector('.cm-scroller')
    return bar && code ? Math.round(code.getBoundingClientRect().top - bar.getBoundingClientRect().bottom) : null
}))

/** A word of the note double-clicked with the mouse (its box read off a Range). */
async function doubleClickWord(page, word) {
    const at = await page.evaluate((w) => {
        const walker = document.createTreeWalker(document.querySelector('.ezco-mde-body'), NodeFilter.SHOW_TEXT)
        let hit = null
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.data.includes(w)) hit = n
        for (const n of hit ? [hit] : []) {
            const i = n.data.lastIndexOf(w)
            const r = document.createRange()
            r.setStart(n, i)
            r.setEnd(n, i + w.length)
            const b = r.getBoundingClientRect()
            return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
        }
        return null
    }, word)
    if (!at) throw new Error(`no word ${word}`)
    await page.mouse.dblclick(at.x, at.y)
    await selectionRead(page)
    await drawn(page)
}
const selectedText = (page) => page.evaluate(() => { const { from, to } = window.editor.state.selection; return window.editor.state.doc.textBetween(from, to) })

/** A file opened in a new tab of the pane (⌘⌥N, its field, the row, Enter). */
async function openInNewTab(page, name) {
    await page.keyboard.press('Control+Alt+KeyN')
    await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the new tab’s field')
    await typeKeys(page, name)
    const labels = () => page.evaluate(() => [...(document.activeElement?.closest('.cm-toolbar-panel')?.querySelectorAll('.cm-search-results .cm-search-result-label') ?? [])].map((r) => r.textContent.trim()))
    const sel = () => page.evaluate(() => document.activeElement?.closest('.cm-toolbar-panel')?.querySelector('.cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
    const ok = await waitFor(page, async () => (await labels()).some((l) => l.includes(name)), 10_000, `a row for ${name}`).catch(() => false)
    if (ok === false) throw new Error(`no row for ${name}: ${JSON.stringify(await labels())}`)
    await page.keyboard.press('Enter')
    await fileOpen(page, name, 20_000)
    await frames(page)
}

const ACCEPTANCE = [
    // --------------------------------------------------------------------------
    // Item 1 (and 2): the settings file open while the dropdown chooses
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-accept-settings-open-while-choosing',
        tags: ['chrome-2', 'settings', 'accept'],
        async run(t) {
            const page = await solo(t)
            await openDeviceSettings(page)
            t.log('opened:', JSON.stringify(await settingsState(page)))
            t.step('a comment typed into the open file')
            await typeLines(page, ['# my laptop'])
            await idle(page)
            if ((await settingsState(page)).dirty) await saveCode(page)
            t.step('three switches chosen from the dropdown, the file open, by typing in the field')
            for (const [filter, row] of [['em dash', /Em dash/], ['ellipsis', /Ellipsis/], ['double', /[Dd]ouble/]]) {
                await flipBySettingsMode(page, filter, row)
                await settingsWritten(page)
            }
            const st = await settingsState(page)
            t.log('after:', JSON.stringify(st))
            t.eq(st.problems, [], 'the file parses')
            t.eq(st.trouble, null, 'nothing said wrong')
            t.expect(!/^\s*(s|se|set|sett|setting|em dash|ellipsis|double)\s*$/m.test(st.view ?? ''), 'no keys of the field in the open file')
            t.expect((st.view ?? '').includes('# my laptop'), 'the comment kept in the view')
            t.expect((st.file ?? '').includes('# my laptop'), 'the comment kept in the file')
            t.eq([count(st.file ?? '', /emDash: false/g), count(st.file ?? '', /ellipsis: false/g), count(st.file ?? '', /doubleQuotes: false/g)], [1, 1, 1], 'the three choices in the file')
            t.eq(count(st.view ?? '', /^typography:/gm), 1, 'one typography group')
            t.step('the rows: device first, the file second (item 2)')
            await settingsMode(page)
            const rows = await rowsOf(page)
            t.log('rows:', JSON.stringify(rows.slice(0, 5)))
            t.expect(rows[1]?.startsWith('Open the settings file'), `the file’s row second (${rows[1]})`)
            await t.shots('chosen')
            await page.keyboard.press('Escape')
        },
    },
    {
        // Neighbours: the file broken by hand and saved; a switch chosen while
        // it is broken; the page reloaded with it broken.
        name: 'chrome-2-accept-settings-broken-by-hand',
        tags: ['chrome-2', 'settings', 'accept'],
        async run(t) {
            const page = await solo(t)
            await openDeviceSettings(page)
            t.step('a stray line typed and saved (⌘S)')
            await typeLines(page, ['oops'])
            await saveCode(page).catch(() => {})
            await idle(page)
            await t.within(page, async () => (await settingsState(page)).problems.length > 0, 5000, 'the file said unread')
            const line = page.locator('.mac-window .ezco-mde-settings-trouble')
            await t.within(page, () => line.isVisible(), 5000, 'the window says so')
            t.log('the line:', await line.textContent().catch(() => null))
            await t.shots('broken')
            t.step('a switch chosen while it is broken')
            await flipBySettingsMode(page, 'ellipsis', /Ellipsis/)
            await settingsWritten(page)
            let st = await settingsState(page)
            t.log('chosen while broken:', JSON.stringify(st))
            t.expect((st.file ?? '').includes('oops') || (st.bak ?? '').includes('oops'), 'the hand-typed text not lost')
            t.expect(st.trouble !== null || st.problems.length > 0, 'still said')
            t.expect(count(st.file ?? '', /^typography:/gm) <= 1, 'no second group laid in')
            // (Fix round 2: said as a broken file, with its repair, never the
            // YAML library's words.)
            t.expect(/does not parse/.test(st.trouble ?? '') && /Repair/.test(st.trouble ?? '') && !/Document with errors/.test(st.trouble ?? ''), `said as a broken file, the repair offered (${st.trouble})`)
            await t.shots('chosen-while-broken')
            t.step('reloaded: said where a person looks, the repair offered')
            await page.reload()
            await ready(page)
            await idle(page)
            await settingsMode(page)
            const rows = await rowsOf(page)
            t.log('rows after reload:', JSON.stringify(rows.slice(0, 5)))
            t.expect(rows.some((r) => r.startsWith('Repair')), 'the repair row after a reload')
            // The words the toolbar's field says (toolbar.ts's tellProblem:
            // the settings' trouble), where the save dot's title said them
            // before tabs-2 removed the dot.
            const said = await page.evaluate(() => window.editor.storage.settings?.trouble()?.message ?? null)
            t.log('the field says:', JSON.stringify(said))
            t.expect(!!said && /does not parse|not read/.test(said) && !/\n|\^/.test(said) && !/save dot/.test(said), `the field's words clean, no parser excerpt, nothing gone named (${said})`)
            await t.shots('reloaded')
            for (let i = 0; i < 8 && !(await selectedOf(page)).startsWith('Repair'); i++) await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
            await t.within(page, async () => (await settingsState(page)).problems.length === 0, 10_000, 'repaired')
            st = await settingsState(page)
            t.log('repaired:', JSON.stringify(st))
        },
    },
    // --------------------------------------------------------------------------
    // Item 3: the delete question in a code block's field
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-accept-delete-in-codeblock',
        tags: ['chrome-2', 'toolbar', 'codeblock', 'accept'],
        async run(t) {
            const page = await solo(t)
            await newFile(page, 'c2-acc-del.md')
            await page.locator('.ezco-mde-body').first().click()
            await typedFence(page, 'c2-acc-gone.py', 'x = 1')
            const field = page.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input').first()
            const panel = page.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-panel').first()
            const sel = () => page.evaluate(() => document.activeElement?.closest('.cm-toolbar-panel')?.querySelector('.cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
            for (const answer of ['Escape', 'Delete']) {
                t.step(`the fence's field: the file's row, Delete; then ${answer}`)
                await field.click()
                await page.keyboard.press('Control+KeyA')
                await typeKeys(page, 'c2-acc-gone')
                await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-search-result-label')].some((r) => r.textContent.trim().endsWith('c2-acc-gone.py'))), 10_000, 'the file’s row')
                for (let i = 0; i < 8 && !(await sel()).endsWith('c2-acc-gone.py'); i++) await page.keyboard.press('ArrowDown')
                await page.keyboard.press('Delete')
                await waitFor(page, async () => (await panel.getAttribute('data-asking')) !== null, 3000, 'the question')
                const value = await field.inputValue()
                t.log('asked:', value, await panel.getAttribute('data-asking'), JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-search-result-label')].map((r) => r.textContent.trim()))))
                t.expect(value.endsWith('c2-acc-gone.py'), `the field keeps the file’s name (${value})`)
                t.expect(!/Delete\?/.test(value) && (await field.getAttribute('placeholder')) !== 'Delete?', 'no "Delete?" in the field')
                if (answer === 'Escape') await t.shots('asked')
                await page.keyboard.press(answer === 'Escape' ? 'Escape' : 'Enter')
                await t.within(page, async () => (await panel.getAttribute('data-asking')) === null, 5000, 'the question put away')
                await idle(page)
                const exists = await page.evaluate(() => window.editor.storage.persistence.options.fs.exists('c2-acc-gone.py'))
                t.eq(exists, answer !== 'Delete', answer === 'Delete' ? 'deleted' : 'kept')
                if (answer === 'Escape') t.expect(!(await field.evaluate((f) => f.readOnly)), 'the field editable again')
            }
        },
    },
    // --------------------------------------------------------------------------
    // Item 4: Markdown files in tabs, wide: the column stays
    // --------------------------------------------------------------------------
    ...[1600, 1300].map((width) => ({
        name: `chrome-2-accept-layout-tabs-${width}`,
        tags: ['chrome-2', 'layout', 'accept'],
        async run(t) {
            const page = await t.side('tabs', '?tabs')
            await page.setViewportSize({ width, height: 900 })
            await fileOpen(page, 'test.md')
            // Into the note first (with --dark the theme's button holds the focus).
            await page.locator('.ezco-mde-pane .ezco-mde-body').first().click()
            const files = ['README.md', 'scratch.md', 'example.ts', 'docs/settings.md']
            for (const f of files) await openInNewTab(page, f)
            await page.locator('.ezco-mde-pane .ezco-mde-body').first().click().catch(() => {})
            const seen = []
            // Back through the tabs (⌘⌥,) and forward again, each read.
            for (const key of ['Control+Alt+Comma', 'Control+Alt+Comma', 'Control+Alt+Comma', 'Control+Alt+Comma', 'Control+Alt+Period', 'Control+Alt+Period', 'Control+Alt+Period']) {
                await page.keyboard.press(key)
                await idle(page)
                await frames(page)
                const s = await stateOf(page)
                const col = await columnOf(page)
                seen.push({ file: s?.file.path, col })
                t.log(s?.file.path, JSON.stringify(col))
            }
            const md = seen.filter((s) => /\.md$/.test(s.file ?? '') && s.col)
            const ref = md[0]?.col
            for (const s of md) {
                t.expect(s.col.atMax, `${s.file}: at its max width (${JSON.stringify(s.col)})`)
                t.expect(Math.abs(s.col.left - ref.left) <= 2 && Math.abs(s.col.width - ref.width) <= 2, `${s.file}: the column at ${s.col.left}/${s.col.width}, not ${ref.left}/${ref.width}`)
            }
            t.expect(new Set(md.map((s) => s.file)).size >= 3, `three Markdown tabs seen (${md.map((s) => s.file)})`)
            if (width === 1600) await t.shots('tabs')
        },
    })),
    // --------------------------------------------------------------------------
    // Item 5: a code block typed into a list (and nested, ordered, quoted)
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-accept-list-fence-typed',
        tags: ['chrome-2', 'lists', 'codeblock', 'accept'],
        async run(t) {
            const page = await solo(t)
            await newFile(page, 'c2-acc-list.md')
            await page.locator('.ezco-mde-body').first().click()
            t.step('a list item, Enter, ``` typed in the item')
            await typeKeys(page, '- an item with code')
            await page.keyboard.press('Enter')
            await typedFence(page, 'c2-acc-list.js', 'const typed = 1')
            t.log('md:', JSON.stringify(await markdownOf(page)))
            t.expect(await page.evaluate(() => !!document.querySelector('.ezco-mde-body li .cm-editor[data-fence]')), 'the code block inside the item')
            t.eq(await fenceGaps(page), [0], 'the typed one: no gap under the bar')
            const shownIn = (p) => p.evaluate(() => ({
                code: [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-content')].map((c) => c.innerText.trim()),
                creating: [...document.querySelectorAll('.mac-window *')].filter((e) => !e.children.length && /^Creating /.test(e.textContent.trim()) && e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim()),
            }))
            const inList = await shownIn(page)
            t.log('in the list, shown:', JSON.stringify(inList))
            t.expect(inList.code.some((c) => c.includes('const typed = 1')) && inList.creating.length === 0, `the typed code shown, nothing left saying "Creating" (${JSON.stringify(inList)})`)
            await t.shots('typed')
            t.step('the control: the same at the note’s top level')
            await newFile(page, 'c2-acc-top.md')
            await page.locator('.ezco-mde-body').first().click()
            await typedFence(page, 'c2-acc-top.js', 'const top = 1')
            const atTop = await shownIn(page)
            t.log('at the top level, shown:', JSON.stringify(atTop))
            t.expect(atTop.code.some((c) => c.includes('const top = 1')) && atTop.creating.length === 0, `top level: the typed code shown, nothing left saying "Creating" (${JSON.stringify(atTop)})`)
            await t.shots('top-level')
            t.step('neighbours: nested, ordered, in a quote (pasted below)')
            await newFile(page, 'c2-acc-list-2.md')
            await page.locator('.ezco-mde-body').first().click()
            await pasteIntoNote(page, '- outer\n  - inner\n\n    ```js\n    nested()\n    ```\n\n1. ordered\n\n   ```js\n   ordered()\n   ```\n\n> quoted\n>\n> ```js\n> inQuote()\n> ```\n')
            await waitFor(page, () => page.evaluate(() => document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-scroller').length >= 3), 10_000, 'the three windows')
            await idle(page)
            await drawn(page)
            const gaps = await fenceGaps(page)
            t.log('gaps:', JSON.stringify(gaps))
            t.eq(gaps, [0, 0, 0], 'no gap under any bar')
            await t.shots('list-fences')
        },
    },
    // --------------------------------------------------------------------------
    // Item 6: front matter typed, hidden, reached by its block action
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-accept-front-matter-block-action',
        tags: ['chrome-2', 'front-matter', 'accept'],
        async run(t) {
            const page = await solo(t)
            await newFile(page, 'c2-acc-fm.md')
            await page.locator('.ezco-mde-body').first().click()
            await page.keyboard.press('Control+KeyA')
            await page.keyboard.press('Backspace')
            await drawn(page)
            t.step('--- typed on the first line: front matter chosen')
            await typeKeys(page, '---')
            const labels = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-context-menu-item, .ezco-mde-slash-item, [role=option]')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim()))
            t.log('asked:', JSON.stringify(labels))
            const choice = page.locator('.ezco-mde-context-menu-item, .ezco-mde-slash-item, [role=option]', { hasText: /front matter/i }).filter({ visible: true }).first()
            if (await choice.count()) await choice.click()
            else await page.keyboard.press('Enter')
            await waitFor(page, () => page.evaluate(() => window.editor.state.doc.firstChild?.type.name === 'frontMatter'), 5000, 'the front matter')
            t.step('properties typed, with quotes and dashes (never replaced in front matter)')
            await typeKeys(page, `title: "It's -- here..."`)
            await page.keyboard.press('Enter')
            await typeKeys(page, 'tags: [a, b]')
            await idle(page)
            const md1 = await markdownOf(page)
            t.log('md:', JSON.stringify(md1))
            t.expect(md1.startsWith(`---\ntitle: "It's -- here..."\ntags: [a, b]\n---`), 'the YAML as typed')
            t.step('Escape: hidden, a blank line')
            await page.keyboard.press('Escape')
            await drawn(page)
            const rest = () => page.evaluate(() => { const l = document.querySelector('.ezco-mde-body .ezco-mde-fm-rest'); const fm = document.querySelector('.ezco-mde-body .ezco-mde-front-matter'); return { line: l ? { hidden: l.classList.contains('is-hidden'), text: l.textContent, h: Math.round(l.getBoundingClientRect().height) } : null, open: !!fm?.classList.contains('is-open'), yamlShown: [...(fm?.querySelectorAll('*') ?? [])].some((e) => /title:/.test(e.textContent) && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden') } })
            const r1 = await rest()
            t.log('rest:', JSON.stringify(r1))
            t.expect(!r1.open && !r1.yamlShown, 'nothing of the YAML shown at rest')
            await typeKeys(page, ' ')
            await page.keyboard.press('Backspace')
            await page.locator('.ezco-mde-body').first().click({ position: { x: 200, y: 400 } }).catch(() => {})
            await drawn(page)
            await t.shots('rest')
            t.step('its block action: Edit properties')
            const blank = page.locator('.ezco-mde-body .ezco-mde-fm-rest, .ezco-mde-body .ezco-mde-front-matter').first()
            await blank.hover()
            await drawn(page)
            // The front matter's glyph (`---`) in the gutter: the leaf drawn
            // with that text, outside the note's own text.
            const glyph = await page.evaluate(() => [...document.querySelectorAll('.mac-window *')].filter((e) => !e.children.length && e.textContent.trim() === '---' && !e.closest('.ezco-mde-front-matter .cm-content, .cm-content') && e.getBoundingClientRect().height > 0).map((e) => { const r = e.getBoundingClientRect(); return { cls: e.className, x: r.left + r.width / 2, y: r.top + r.height / 2 } }))
            t.log('the glyph:', JSON.stringify(glyph))
            t.expect(glyph.length > 0, 'the front matter’s glyph in the gutter')
            if (!glyph.length) throw new Error('no glyph to press')
            await page.mouse.move(glyph[0].x, glyph[0].y)
            await page.mouse.click(glyph[0].x, glyph[0].y)
            const menu = page.locator('.ezco-mde-block-action-menu').last()
            await menu.waitFor({ timeout: 3000 })
            const items = await menu.locator('.ezco-mde-context-menu-item').allTextContents()
            t.log('block menu:', JSON.stringify(items))
            await t.shots('block-menu')
            await menu.locator('.ezco-mde-context-menu-item', { hasText: /properties/i }).first().click()
            await t.within(page, async () => (await rest()).open, 3000, 'the YAML open')
            const caret = await page.evaluate(() => ({ node: window.editor.state.selection.$from.parent.type.name, focused: window.editor.view.hasFocus(), active: document.activeElement?.className ?? null }))
            t.log('the caret:', JSON.stringify(caret))
            t.expect(caret.node === 'frontMatter' && caret.focused, `the caret in the YAML, the note focused (${JSON.stringify(caret)})`)
            await t.shots('open')
            t.step('Escape: hidden again, the text kept byte for byte')
            await page.keyboard.press('Escape')
            await drawn(page)
            await t.within(page, async () => !(await rest()).open, 3000, 'hidden again')
            t.expect((await markdownOf(page)).startsWith(`---\ntitle: "It's -- here..."\ntags: [a, b]\n---`), 'the YAML unchanged')
        },
    },
    // --------------------------------------------------------------------------
    // Item 7: a code file's editor fills the code host
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-accept-code-host-width',
        tags: ['chrome-2', 'code-files', 'accept'],
        async run(t) {
            const page = await solo(t)
            const widthsOf = () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-code-host')].filter((h) => h.getBoundingClientRect().width > 0).map((host) => { const cm = host.querySelector('.cm-editor'); const s = getComputedStyle(host); return { host: Math.round(host.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)), editor: Math.round(cm?.getBoundingClientRect().width ?? -1), width: cm ? getComputedStyle(cm).width : null, max: cm ? getComputedStyle(cm).maxWidth : null } }))
            for (const width of [1600, 1000]) {
                await page.setViewportSize({ width, height: 900 })
                t.step(`a short code file, ${width} wide`)
                if (width === 1600) {
                    await newFile(page, 'c2-acc-short.ts')
                    await page.locator('.ezco-mde-code-host .cm-content').first().click()
                    await typeKeys(page, 'let a = 1')
                    await idle(page)
                }
                await drawn(page)
                const w = await widthsOf()
                t.log(width, JSON.stringify(w))
                t.expect(w.length === 1 && Math.abs(w[0].editor - w[0].host) <= 1, `the editor fills its host (${JSON.stringify(w)})`)
                if (width === 1600) await t.shots('short')
            }
            t.step('in a pane of ?tabs')
            const tabs = await t.side('tabs', '?tabs')
            await tabs.setViewportSize({ width: 1600, height: 900 })
            await fileOpen(tabs, 'test.md')
            await tabs.locator('.ezco-mde-pane .ezco-mde-body').first().click()
            await openInNewTab(tabs, 'example.ts')
            await drawn(tabs)
            const w2 = await tabs.evaluate(() => [...document.querySelectorAll('.ezco-mde-code-host')].filter((h) => h.getBoundingClientRect().width > 0).map((host) => { const cm = host.querySelector('.cm-editor'); const s = getComputedStyle(host); return { host: Math.round(host.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)), editor: Math.round(cm?.getBoundingClientRect().width ?? -1) } }))
            t.log('tabs:', JSON.stringify(w2))
            t.expect(w2.length >= 1 && w2.every((x) => Math.abs(x.editor - x.host) <= 1), `the pane’s editor fills its host (${JSON.stringify(w2)})`)
            await t.shot(tabs, 'tabs-code')
        },
    },
    // --------------------------------------------------------------------------
    // Answer 3: the replacements on by default, in a heading, a quote, a list
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-accept-replacements-blocks',
        tags: ['chrome-2', 'typography', 'accept'],
        async run(t) {
            const page = await solo(t)
            t.step('the switches, on, in the settings mode')
            await settingsMode(page)
            await typeKeys(page, 'quotes')
            await waitFor(page, async () => (await rowsOf(page)).length > 0, 5000, 'rows')
            t.log('rows:', JSON.stringify(await rowsOf(page)))
            await page.keyboard.press('Escape')
            const cases = [
                ['## "Quoted" heading\'s', '“Quoted” heading’s', 'heading'],
                ['> "she said \'hi\'" yes -- ok...', '“she said ‘hi’” yes — ok…', 'blockquote'],
                ['- it\'s "a" list -- item', 'it’s “a” list — item', 'listItem'],
            ]
            for (const [typed, want, kind] of cases) {
                t.step(`${kind}: ${typed}`)
                await freshLine(page)
                await typeKeys(page, typed)
                await drawn(page)
                const got = await page.evaluate(() => { const $f = window.editor.state.selection.$from; return { text: $f.parent.textContent, kinds: [...Array($f.depth + 1).keys()].map((d) => $f.node(d).type.name) } })
                t.log(JSON.stringify(got))
                t.expect(got.kinds.includes(kind), `in a ${kind} (${got.kinds})`)
                t.eq(got.text, want, `replaced in a ${kind}`)
                await page.keyboard.press('Enter')
                await page.keyboard.press('Enter')
                if (kind === 'blockquote') await page.keyboard.press('Enter')
            }
            await t.shots('blocks')
        },
    },
    // --------------------------------------------------------------------------
    // Item 9: `"` over a word chosen with the mouse, ⌘Z, the same key; and
    // something in between
    // --------------------------------------------------------------------------
    {
        name: 'chrome-2-accept-wrap-by-mouse',
        tags: ['chrome-2', 'typography', 'automatic', 'accept'],
        async run(t) {
            const page = await solo(t)
            await freshLine(page)
            await typeKeys(page, 'Pick the right word here')
            await idle(page)
            t.step('a word double-clicked, "')
            await doubleClickWord(page, 'right')
            t.eq(await selectedText(page), 'right', 'the word selected')
            await page.keyboard.type('"')
            await drawn(page)
            t.eq(await caretLine(page), 'Pick the “right” word here', 'wrapped')
            t.log('selected after the wrap:', JSON.stringify(await selectedText(page)))
            await t.shots('wrapped')
            t.step('⌘Z: back as before the key, the word still selected')
            await page.keyboard.press('Control+KeyZ')
            await drawn(page)
            t.eq(await caretLine(page), 'Pick the right word here', 'undone')
            t.eq(await selectedText(page), 'right', 'the word selected again')
            t.step('the same key: a plain replacement')
            await page.keyboard.type('"')
            await drawn(page)
            const plain = await caretLine(page)
            t.log('plain:', plain)
            t.expect(plain === 'Pick the " word here', `replaced, plain (${plain})`)
            t.step('something in between (Backspace, the word typed back), then the word again: wrapped')
            await page.keyboard.press('Backspace')
            await typeKeys(page, 'right')
            // By the keyboard this time: a second double-click this soon after
            // the first is a triple click to ProseMirror (its 500 ms window,
            // the harness's pace, not a person's), which takes the paragraph.
            await page.keyboard.press('Control+Shift+ArrowLeft')
            await drawn(page)
            t.log('selected again:', JSON.stringify(await selectedText(page)))
            await page.keyboard.type('"')
            await drawn(page)
            t.eq(await caretLine(page), 'Pick the “right” word here', 'wrapped again')
            t.log('the note:', JSON.stringify((await markdownOf(page)).slice(0, 200)))
            t.log('the selection after it:', JSON.stringify(await page.evaluate(() => { const { from, to } = window.editor.state.selection; const d = window.getSelection(); return { from, to, dom: d?.toString(), domCollapsed: d?.isCollapsed } })))
            await page.keyboard.press('End')
            await drawn(page)
            const end1 = await page.evaluate(() => { const { $head, empty } = window.editor.state.selection; return { empty, offset: $head.parentOffset, size: $head.parent.content.size } })
            t.log('after End:', JSON.stringify(end1))
            t.expect(end1.empty && end1.offset === end1.size, `End after the wrap made again: the caret at the line’s end (${JSON.stringify(end1)})`)
            t.step('neighbour: a selection across bold text')
            await page.keyboard.press('End')
            // Chromium reads the caret a task later: read before Enter.
            await selectionRead(page)
            await page.keyboard.press('Enter')
            await typeKeys(page, 'Make **this bold** part')
            await drawn(page)
            for (let i = 0; i < 'this bold part'.length; i++) await page.keyboard.press('Shift+ArrowLeft')
            await drawn(page)
            t.eq(await selectedText(page), 'this bold part', 'selected across the bold')
            await page.keyboard.type('"')
            await drawn(page)
            await idle(page)
            t.eq(await caretLine(page), 'Make “this bold part”', 'wrapped across the bold')
            t.log('the note:', JSON.stringify((await markdownOf(page)).slice(0, 200)))
            await page.keyboard.press('End')
            await drawn(page)
            const atEnd = await page.evaluate(() => { const { $head, empty } = window.editor.state.selection; return { empty, offset: $head.parentOffset, size: $head.parent.content.size } })
            t.log('after End:', JSON.stringify(atEnd))
            t.expect(atEnd.empty && atEnd.offset === atEnd.size, `End after the wrap: the caret at the line’s end (${JSON.stringify(atEnd)})`)
            const md = await markdownOf(page)
            t.log('md line:', md.split('\n').find((l) => l.startsWith('Make')))
            t.expect(md.includes('**this bold**'), 'the bold kept')
            t.step('neighbour: the whole line (Shift+Home), ", then End, Enter and a new line typed')
            await freshLine(page)
            await typeKeys(page, 'A whole line quoted')
            await page.keyboard.press('Shift+Home')
            await drawn(page)
            await page.keyboard.type('"')
            await drawn(page)
            t.eq(await caretLine(page), '“A whole line quoted”', 'the line wrapped')
            await page.keyboard.press('End')
            await drawn(page)
            await page.keyboard.press('Enter')
            await typeKeys(page, 'then the next')
            await idle(page)
            const after = await markdownOf(page)
            t.log('the note:', JSON.stringify(after.slice(0, 260)))
            t.expect(after.includes('“A whole line quoted”\n\nthen the next'), 'End leaves the wrap; the next line typed under it')
            t.step('neighbour: a word selected by ⌘⇧←, ", then End, Enter and a line typed')
            await freshLine(page)
            await typeKeys(page, 'one two three')
            await page.keyboard.press('Control+Shift+ArrowLeft')
            await drawn(page)
            t.eq(await selectedText(page), 'three', 'the last word selected')
            await page.keyboard.type('"')
            await drawn(page)
            t.eq(await caretLine(page), 'one two “three”', 'wrapped')
            await page.keyboard.press('End')
            await drawn(page)
            const end2 = await page.evaluate(() => { const { $head, empty } = window.editor.state.selection; return { empty, offset: $head.parentOffset, size: $head.parent.content.size } })
            t.log('after End:', JSON.stringify(end2))
            t.expect(end2.empty && end2.offset === end2.size, `End after the wrap: the caret at the line’s end (${JSON.stringify(end2)})`)
            await page.keyboard.press('Enter')
            await typeKeys(page, 'four')
            await idle(page)
            const md3 = await markdownOf(page)
            t.expect(md3.includes('one two “three”\n\nfour'), `the wrap kept, the new line under it (${JSON.stringify(md3.slice(0, 200))})`)
            await t.shots('done')
        },
    },
]

scenarios.push(...ACCEPTANCE)

void drawn
