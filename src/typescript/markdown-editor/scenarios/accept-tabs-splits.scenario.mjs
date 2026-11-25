// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Acceptance (mission 4, stream `tabs-splits`): editor tabs and splits
// ==============================================================================
//
// The demo's `?tabs` (a workspace, src/lib/workspace) driven as a person
// does: keys, clicks on the tabs, typing in a pane's field, a drag on a
// split's handle. Read from the page: the workspace's state on the editor's
// test surface (`state().workspace`: each pane's tabs and file, the
// splits, which pane has the focus) and the DOM's boxes. No sleeps: each
// step waits for the state it needs.
//
// The keys are the web host's defaults (keys.ts): Ctrl+Alt+N a new tab,
// Ctrl+Alt+W close it, Ctrl+Alt+. and , the next and the one before,
// Ctrl+\ a split right, Ctrl+Shift+\ a split down. The same in both
// engines (no browser keeps any of them).

import { chooseTheme, drawn, fileOpen, frames, idle, rowShown, stateOf, typeKeys, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------

const wsOf = async (page) => (await stateOf(page))?.workspace ?? null

/** Until the workspace's state satisfies `fn` (and nothing is switching). */
const wsWhen = (page, fn, what, ms = 10_000) =>
    waitFor(page, async () => {
        const ws = await wsOf(page)
        return ws && ws.switching === 0 && fn(ws) ? ws : null
    }, ms, what)

const pane = (page, i) => page.locator('.ezco-mde-workspace > .ezco-mde-pane').nth(i)
/** Pane `i`'s own field (its head's: the code blocks in it have fields too). */
const fieldOf = (page, i) => pane(page, i).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input')

/** What pane `i`'s strip shows: its tabs' labels in order (the field's text
 *  for the shown one), which is shown, and which have the dot. */
const stripOf = (page, i) =>
    page.evaluate((i) => {
        const panel = document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[i]?.querySelector('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-panel')
        if (!panel) return null
        const strip = panel.querySelector('.cm-toolbar-strip')
        const out = []
        for (const child of strip.children) {
            if (child.classList.contains('cm-toolbar-tabs')) {
                for (const tab of child.children) {
                    if (tab.classList.contains('cm-toolbar-tab-add')) out.push({ add: true })
                    else out.push({ label: tab.querySelector('.cm-toolbar-tab-label').textContent, dirty: !!tab.querySelector('.cm-toolbar-tab-dirty') })
                }
            } else if (child.classList.contains('cm-toolbar-input-container')) {
                const input = child.querySelector('.cm-toolbar-input')
                out.push({ label: input.value || input.placeholder, shown: true, dirty: !!child.querySelector('.cm-toolbar-tab-dirty') })
            }
        }
        // "+" stands after the strip, outside what scrolls (m8 C6).
        const add = strip.nextElementSibling
        if (add?.classList.contains('cm-toolbar-tab-add') && !add.hidden) out.push({ add: true })
        return out
    }, i)

/** Pane `i`'s field holds the focus, and its dropdown is open with rows. */
const fieldOpen = (page, i) =>
    page.evaluate((i) => {
        const p = document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[i]
        const input = p?.querySelector('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input')
        const rows = p?.querySelectorAll('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result') ?? []
        return !!input && document.activeElement === input && rows.length > 0 && [...rows].some((r) => r.getBoundingClientRect().height > 0)
    }, i)

/** The rows of pane `i`'s dropdown, by label. */
const rowsOf = (page, i) =>
    page.evaluate((i) => [...(document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[i]?.querySelectorAll('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result-label') ?? [])].map((r) => r.textContent.trim()), i)

const boxOf = (page, i) => pane(page, i).boundingBox()

// ------------------------------------------------------------------------------
// Acting
// ------------------------------------------------------------------------------

const KEYS = {
    newTab: 'Control+Alt+KeyN',
    closeTab: 'Control+Alt+KeyW',
    nextTab: 'Control+Alt+Period',
    previousTab: 'Control+Alt+Comma',
    splitRight: 'Control+Backslash',
    splitDown: 'Control+Shift+Backslash',
}

/** The demo with tabs, its first pane on `test.md`, the note focused. */
async function openTabs(t) {
    const page = await t.side('tabs', '?tabs')
    await fileOpen(page, 'test.md')
    await wsWhen(page, (ws) => ws.groups.length === 1 && ws.groups[0].tabs.length === 1, 'one pane, one tab')
    // Into the note, as a person starts.
    await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body').first().click()
    await drawn(page)
    return page
}

/** In pane `i`'s open field: `name` typed, its row, then Enter (with
 *  `mod`, Ctrl+Enter: a new tab). */
async function chooseInField(page, i, name, { mod = false } = {}) {
    await typeKeys(page, name)
    await waitFor(page, async () => (await rowsOf(page, i)).some((r) => r.includes(name)), 5000, `a row for ${name} in pane ${i}`)
    await page.keyboard.press(mod ? 'Control+Enter' : 'Enter')
}

const builderCases = [
    {
        name: 'tabs-new-by-key-type-and-open',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            t.eq(await stripOf(page, 0), [{ label: 'test.md', shown: true, dirty: false }, { add: true }], 'one tab: the field names test.md, "+" after it')
            await t.shots('one-tab')

            t.step('a new tab by key: empty, its field focused with the dropdown open')
            await page.keyboard.press(KEYS.newTab)
            let ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'a second tab')
            t.eq(ws.groups[0].tabs.map((tab) => [tab.path, tab.active]), [['test.md', false], [null, true]], 'test.md, then the new empty tab, shown')
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s field focused, its dropdown open')
            await t.shots('new-tab')

            t.step('typed into the dropdown, Enter: the file opens in that tab')
            await chooseInField(page, 0, 'example.ts')
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs[1]?.path === 'example.ts' && ws.groups[0].file === 'example.ts', 'example.ts in the second tab')
            t.eq(ws.groups[0].tabs.map((tab) => tab.path), ['test.md', 'example.ts'], 'the two tabs')
            await idle(page)
            t.eq(await stripOf(page, 0), [{ label: 'test.md', dirty: false }, { label: 'example.ts', shown: true, dirty: false }, { add: true }], 'the strip: test.md as a tab, example.ts the field')
            await t.shots('opened-in-tab')
        },
    },
    {
        name: 'tabs-mod-enter-opens-in-a-new-tab',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            t.step('the field, a name, Ctrl+Enter: a new tab, this one kept')
            await fieldOf(page, 0).click()
            await page.keyboard.press('Control+KeyA')
            await chooseInField(page, 0, 'embeds.md', { mod: true })
            const ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2 && ws.groups[0].file === 'embeds.md', 'embeds.md in a new tab')
            t.eq(ws.groups[0].tabs.map((tab) => [tab.path, tab.active]), [['test.md', false], ['embeds.md', true]], 'test.md kept, embeds.md after it, shown')

            t.step('Enter alone opens in the tab shown')
            await fieldOf(page, 0).click()
            await page.keyboard.press('Control+KeyA')
            await chooseInField(page, 0, 'example.ts')
            // (A code file's tab follows once its code view says it is loaded.)
            const after = await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts' && ws.groups[0].tabs[1].path === 'example.ts', 'example.ts in the shown tab')
            t.eq(after.groups[0].tabs.map((tab) => tab.path), ['test.md', 'example.ts'], 'still two tabs: the shown one is example.ts now')
        },
    },
    {
        name: 'tabs-switch-cycle-and-close',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.newTab)
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s field open')
            await chooseInField(page, 0, 'example.ts')
            await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'example.ts open')

            t.step('a press on the other tab shows it')
            await pane(page, 0).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab', { hasText: 'test.md' }).click()
            let ws = await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md shown')
            t.eq(ws.groups[0].tabs.map((tab) => tab.active), [true, false], 'the first tab shown')
            await fileOpen(page, 'test.md')
            t.expect((await page.evaluate(() => window.editor.getText())).includes('This editor supports'), 'the note is test.md’s')
            await t.shots('switched')

            t.step('the keys: next, and the one before, round the ends')
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body').first().click()
            await page.keyboard.press(KEYS.nextTab)
            ws = await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'the next tab: example.ts')
            await page.keyboard.press(KEYS.nextTab)
            ws = await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'round the end: test.md')
            await page.keyboard.press(KEYS.previousTab)
            ws = await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'the one before, round the start: example.ts')

            t.step('the shown tab’s × closes it; the other is shown')
            await pane(page, 0).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input-container > .cm-toolbar-tab-close').click()
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 1 && ws.groups[0].file === 'test.md', 'one tab left: test.md')
            await t.shots('closed-by-x')

            t.step('closing the last tab by key leaves an empty one, its field open')
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body').first().click()
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups.length === 1 && ws.groups[0].tabs.length === 1 && ws.groups[0].tabs[0].path === null && ws.groups[0].file === null, 'an empty tab in the last pane')
            await t.within(page, () => fieldOpen(page, 0), 5000, 'its field focused with the dropdown open')
            await t.shots('last-closed')
        },
    },
    {
        name: 'tabs-dirty-dot',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            t.step('typing in the note: the shown tab has the dot until saved')
            await page.keyboard.press('End')
            await page.keyboard.type(' dotted', { delay: 0 })
            await t.within(page, async () => (await stripOf(page, 0))?.[0]?.dirty, 5000, 'the dot on the shown tab while unsaved')
            await t.shots('dirty')
            await idle(page)
            await t.within(page, async () => (await stripOf(page, 0))?.[0]?.dirty === false && !(await wsOf(page)).groups[0].tabs[0].dirty, 5000, 'the dot gone once saved')
        },
    },
    {
        name: 'splits-right-by-key-open-a-file-there',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            const whole = await boxOf(page, 0)
            t.step('Ctrl+\\: halves side by side, the new pane after, its field open')
            await page.keyboard.press(KEYS.splitRight)
            let ws = await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            t.eq(ws.splits.map((s) => [s.direction, s.fraction]), [['row', 0.5]], 'one split, side by side, halves')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the new pane’s field focused, its dropdown open')
            const [a, b] = [await boxOf(page, 0), await boxOf(page, 1)]
            t.expect(Math.abs(a.width - b.width) <= 1 && Math.abs(a.width + b.width - whole.width) <= 1, `two halves of the pane (${a.width}, ${b.width} of ${whole.width})`)
            t.expect(b.x > a.x && Math.abs(a.y - b.y) <= 1, 'the new pane right of the first, level with it')
            t.eq(ws.focused, ws.groups[1].id, 'the new pane focused')
            await t.shots('split-right')

            t.step('typed into its dropdown: the file opens in the new pane alone')
            await chooseInField(page, 1, 'example.ts')
            ws = await wsWhen(page, (ws) => ws.groups[1].file === 'example.ts', 'example.ts in the right pane')
            t.eq(ws.groups.map((g) => g.file), ['test.md', 'example.ts'], 'the left pane still test.md')
            await t.shots('right-pane-opened')
        },
    },
    {
        name: 'splits-down-by-key',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            t.step('Ctrl+Shift+\\: halves stacked, the new pane below')
            await page.keyboard.press(KEYS.splitDown)
            const ws = await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            t.eq(ws.splits.map((s) => [s.direction, s.fraction]), [['column', 0.5]], 'one split, stacked, halves')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the new pane’s field focused, its dropdown open')
            const [a, b] = [await boxOf(page, 0), await boxOf(page, 1)]
            t.expect(Math.abs(a.height - b.height) <= 1 && b.y > a.y && Math.abs(a.x - b.x) <= 1, `the new pane under the first, as tall (${a.height}, ${b.height})`)
            await chooseInField(page, 1, 'embeds.md')
            await wsWhen(page, (ws) => ws.groups[1].file === 'embeds.md', 'embeds.md below')
            await t.shots('split-down')

            t.step('closing the lower pane’s last tab closes the pane: the first fills the room again')
            await page.keyboard.press(KEYS.closeTab)
            const after = await wsWhen(page, (ws) => ws.groups.length === 1, 'one pane again')
            t.eq(after.splits, [], 'no split left')
            const box = await boxOf(page, 0)
            t.expect(Math.abs(box.height - (a.height + b.height)) <= 1, `the first pane as tall as both were (${box.height})`)
            t.eq(after.focused, after.groups[0].id, 'the first pane focused')
        },
    },
    {
        name: 'splits-resize-by-drag',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            const whole = (await boxOf(page, 0)).width + (await boxOf(page, 1)).width
            const left = (await boxOf(page, 0)).x

            t.step('the handle dragged to 30 %')
            const handle = page.locator('.ezco-mde-split-handle').first()
            const h = await handle.boundingBox()
            await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
            await page.mouse.down()
            await waitFor(page, async () => (await wsOf(page)).resizing, 3000, 'the handle held')
            await page.mouse.move(left + whole * 0.3, h.y + h.height / 2, { steps: 4 })
            await frames(page)
            await page.mouse.up()
            const ws = await wsWhen(page, (ws) => !ws.resizing, 'the handle let go')
            t.expect(Math.abs(ws.splits[0].fraction - 0.3) < 0.01, `the split at 30 % (${ws.splits[0].fraction})`)
            const [a, b] = [await boxOf(page, 0), await boxOf(page, 1)]
            t.expect(Math.abs(a.width - whole * 0.3) <= 2 && Math.abs(a.width + b.width - whole) <= 1, `the panes 30/70 (${a.width}, ${b.width})`)
            await t.shots('resized')

            t.step('past the bound: kept at 15 %')
            await page.mouse.move(left + whole * 0.3, h.y + h.height / 2)
            await page.mouse.down()
            await page.mouse.move(left + 5, h.y + h.height / 2, { steps: 4 })
            await page.mouse.up()
            const kept = await wsWhen(page, (ws) => !ws.resizing, 'let go')
            t.expect(Math.abs(kept.splits[0].fraction - 0.15) < 0.001, `the split kept at 15 % (${kept.splits[0].fraction})`)

            t.step('a double-click on the handle: halves again')
            await handle.dblclick()
            const halves = await wsWhen(page, (ws) => ws.splits[0].fraction === 0.5, 'halves')
            t.eq(halves.splits[0].fraction, 0.5, 'halves')
        },
    },
    {
        name: 'tabs-splits-shots-light-dark-1400-1000',
        tags: ['tabs-splits'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.newTab)
            await t.within(page, () => fieldOpen(page, 0), 5000, 'a new tab’s field')
            await chooseInField(page, 0, 'example.ts')
            await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'example.ts')
            await page.keyboard.press(KEYS.splitRight)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s field open')
            await typeKeys(page, 'emb')
            await waitFor(page, async () => (await rowsOf(page, 1)).some((r) => r.includes('embeds.md')), 5000, 'the dropdown answering')
            for (const width of [1400, 1000]) {
                await page.setViewportSize({ width, height: 900 })
                await frames(page)
                await t.shot(page, `light-${width}`)
            }
            await chooseTheme(page, 'Dark')
            await fieldOf(page, 1).click()
            await waitFor(page, () => fieldOpen(page, 1), 5000, 'the field open again')
            await typeKeys(page, 'emb')
            await waitFor(page, async () => (await rowsOf(page, 1)).some((r) => r.includes('embeds.md')), 5000, 'the dropdown answering again')
            for (const width of [1400, 1000]) {
                await page.setViewportSize({ width, height: 900 })
                await frames(page)
                await t.shot(page, `dark-${width}`)
            }
            t.expect(true, 'shots')
        },
    },
]

// ACCEPTANCE-CASES
// ==============================================================================
// The acceptance pass (2026-11-04): the items taken verbatim, as the
// maintainer would try them, and at most three neighbours each. Written by
// someone who has not read the workspace's code: only the README's "Tabs and
// splits" and "Keys", and what the page shows.
// ==============================================================================

/** Pane `i`'s note text, as drawn (the shown tab's editor). */
const paneText = (page, i) => pane(page, i).locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body').first().innerText()

/** The tab in pane `i`'s strip labelled `label` (not the shown one, which is the field). */
const tabIn = (page, i, label) => pane(page, i).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab', { hasText: label })

/** The split handles, with their boxes and whether each is a column (side by side) one. */
const handlesOf = (page) =>
    page.evaluate(() => [...document.querySelectorAll('.ezco-mde-split-handle')].map((h) => {
        const r = h.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height, sideBySide: r.height > r.width }
    }))

/** A drag of the handle `h` by (dx, dy), waiting on the workspace's `resizing`. */
async function dragHandle(page, h, dx, dy) {
    // A third of the way along, not the middle: where two handles meet (a
    // nested split's), the other one may lie over this one.
    const [cx, cy] = h.sideBySide ? [h.x + h.width / 2, h.y + h.height / 3] : [h.x + h.width / 3, h.y + h.height / 2]
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await waitFor(page, async () => (await wsOf(page)).resizing, 3000, 'the handle held')
    await page.mouse.move(cx + dx, cy + dy, { steps: 5 })
    await frames(page)
    await page.mouse.up()
    return wsWhen(page, (ws) => !ws.resizing, 'the handle let go')
}

/** Into pane `i`'s note (or code view): a click in its body, below its head. */
async function intoNote(page, i) {
    const box = await boxOf(page, i)
    await page.mouse.click(box.x + box.width * 0.6, box.y + Math.min(box.height * 0.5, 200))
    await drawn(page)
}

const acceptCases = [
    // --------------------------------------------------------------------------
    // Item 1: tabs. Open by key and by the title bar, switch, close, dirty.
    // --------------------------------------------------------------------------
    {
        name: 'accept-ts-tabs-open-switch-close-dirty',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await t.shots('start')

            t.step('by key: Ctrl+Alt+N from the note, then a name typed and Enter')
            await page.keyboard.press(KEYS.newTab)
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'a second tab')
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s dropdown open')
            await chooseInField(page, 0, 'example.ts')
            await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'example.ts in the new tab')
            await t.shots('by-key')

            t.step('by the title bar: the "+" clicked, a name typed, Enter')
            await pane(page, 0).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab-add').click()
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 3, 'a third tab')
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the "+" tab’s dropdown open')
            await chooseInField(page, 0, 'embeds.md')
            let ws = await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md', 'embeds.md in the third tab')
            t.eq(ws.groups[0].tabs.map((x) => x.path), ['test.md', 'example.ts', 'embeds.md'], 'three tabs in order')
            await t.shots('by-plus')

            t.step('switch by a click on a tab and by the keys')
            await tabIn(page, 0, 'test.md').click()
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md shown by click')
            t.expect((await paneText(page, 0)).includes('This editor supports'), 'the pane shows test.md’s text')
            await intoNote(page, 0)
            await page.keyboard.press(KEYS.previousTab)
            await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md', 'Ctrl+Alt+, from the first: the last')
            await page.keyboard.press(KEYS.nextTab)
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'Ctrl+Alt+. from the last: the first')

            t.step('dirty: typed in test.md, the dot shows; switched away and back, the words are kept')
            await intoNote(page, 0)
            await page.keyboard.press('Control+End')
            await page.keyboard.type(' acceptance-dirty-words', { delay: 0 })
            await t.within(page, async () => (await stripOf(page, 0))?.find((x) => x.shown)?.dirty, 3000, 'the dot on the shown tab while unsaved')
            await t.shots('dirty')
            await tabIn(page, 0, 'example.ts').click()
            await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'example.ts shown')
            await idle(page)
            t.expect(!(await stripOf(page, 0)).some((x) => x.dirty), 'no dot anywhere once its autosave wrote it (the switch writes nothing)')
            await tabIn(page, 0, 'test.md').click()
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md again')
            await idle(page)
            t.expect((await paneText(page, 0)).includes('acceptance-dirty-words'), 'the typed words kept across the switch')

            t.step('close: a tab not shown by its ×, then the shown one by Ctrl+Alt+W')
            await tabIn(page, 0, 'embeds.md').locator('.cm-toolbar-tab-close').click()
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'embeds.md closed')
            t.eq(ws.groups[0].tabs.map((x) => [x.path, x.active]), [['test.md', true], ['example.ts', false]], 'test.md still shown')
            await intoNote(page, 0)
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 1, 'test.md closed')
            t.eq(ws.groups[0].file, 'example.ts', 'example.ts left, shown')
            await t.shots('closed')
        },
    },
    {
        // Neighbour: the file already open in a tab, opened again (field +
        // Ctrl+Enter). A person expects the tab it is in to be shown, not a
        // second tab of the same file with two editors of one file.
        name: 'accept-ts-tabs-same-file-again',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.newTab)
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s dropdown')
            await chooseInField(page, 0, 'example.ts')
            await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'example.ts')
            t.step('test.md opened again from the field with Ctrl+Enter')
            await fieldOf(page, 0).click()
            await page.keyboard.press('Control+KeyA')
            await chooseInField(page, 0, 'test.md', { mod: true })
            const ws = await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md shown')
            t.log('tabs:', JSON.stringify(ws.groups[0].tabs.map((x) => x.path)))
            t.eq(ws.groups[0].tabs.filter((x) => x.path === 'test.md').length, 1, 'test.md in one tab only (its tab shown)')
            t.eq((await stripOf(page, 0)).find((x) => x.shown)?.label, 'test.md', 'the shown tab’s field names the file it shows')
            await t.shots('same-file-again')
        },
    },
    {
        // Neighbour: Ctrl+click on a file's row in the dropdown (the README
        // says it opens in a new tab).
        name: 'accept-ts-tabs-ctrl-click-row',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await fieldOf(page, 0).click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'embeds.md')
            const row = pane(page, 0).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-search-result', { hasText: 'embeds.md' }).first()
            await row.waitFor({ state: 'visible', timeout: 5000 })
            await row.click({ modifiers: ['Control'] })
            const ws = await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md', 'embeds.md shown')
            t.eq(ws.groups[0].tabs.map((x) => x.path), ['test.md', 'embeds.md'], 'test.md kept, embeds.md in a new tab')
            await idle(page)
            t.eq((await stripOf(page, 0)).map((x) => x.label ?? '+'), ['test.md', 'embeds.md', '+'], 'the strip names them: test.md, then embeds.md the field')
            await t.shots('ctrl-click')
        },
    },
    {
        // Neighbour: close a dirty tab at once (before the save's pause): the
        // words must be written, not lost; opening the file again shows them.
        name: 'accept-ts-tabs-close-dirty-at-once',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.newTab)
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s dropdown')
            await chooseInField(page, 0, 'embeds.md')
            await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md', 'embeds.md')
            await idle(page)
            t.step('typed, then Ctrl+Alt+W at once')
            await intoNote(page, 0)
            await page.keyboard.press('Control+End')
            await page.keyboard.type(' closed-before-saving', { delay: 0 })
            await page.keyboard.press(KEYS.closeTab)
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 1 && ws.groups[0].file === 'test.md', 'back on test.md')
            await idle(page)
            t.step('embeds.md opened again: the words are there')
            await page.keyboard.press(KEYS.newTab)
            await t.within(page, () => fieldOpen(page, 0), 5000, 'a new tab’s dropdown')
            await chooseInField(page, 0, 'embeds.md')
            await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md', 'embeds.md again')
            await idle(page)
            t.expect((await paneText(page, 0)).includes('closed-before-saving'), 'the words typed before closing were written')
            await t.shots('reopened')
        },
    },

    // --------------------------------------------------------------------------
    // Item 2: splits. Both ways by key, the dropdown open and typing, a file
    // there, resize by drag, close.
    // --------------------------------------------------------------------------
    {
        name: 'accept-ts-splits-both-ways-resize-close',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            const whole = await boxOf(page, 0)

            t.step('Ctrl+\\ from the note: a pane on the right, its dropdown open, typing goes there')
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s dropdown open')
            await t.shots('split-right-open')
            await chooseInField(page, 1, 'example.ts')
            let ws = await wsWhen(page, (ws) => ws.groups[1].file === 'example.ts', 'example.ts on the right')
            const [l, r] = [await boxOf(page, 0), await boxOf(page, 1)]
            t.expect(r.x > l.x && Math.abs(l.width - r.width) <= 2, `side by side, halves (${l.width} / ${r.width})`)

            t.step('Ctrl+Shift+\\ from the right pane: it is halved, the new pane below it')
            await page.keyboard.press(KEYS.splitDown)
            ws = await wsWhen(page, (ws) => ws.groups.length === 3, 'three panes')
            await t.within(page, () => fieldOpen(page, 2), 5000, 'the lower pane’s dropdown open')
            await chooseInField(page, 2, 'embeds.md')
            ws = await wsWhen(page, (ws) => ws.groups[2].file === 'embeds.md', 'embeds.md below')
            const [a, b, c] = [await boxOf(page, 0), await boxOf(page, 1), await boxOf(page, 2)]
            t.expect(Math.abs(b.x - c.x) <= 1 && c.y > b.y && Math.abs(b.height - c.height) <= 2, `right column halved (${b.height} / ${c.height})`)
            t.expect(Math.abs(a.height - (b.height + c.height)) <= 12, `the left pane still the full height (${a.height} vs ${b.height}+${c.height})`)
            t.eq(ws.groups.map((g) => g.file), ['test.md', 'example.ts', 'embeds.md'], 'each pane its own file')
            await t.shots('three-panes')

            t.step('the side-by-side handle dragged left by a fifth of the width')
            const hs = await handlesOf(page)
            t.log('handles', JSON.stringify(hs))
            const col = hs.find((h) => h.sideBySide)
            ws = await dragHandle(page, col, -whole.width * 0.2, 0)
            const row = ws.splits.find((s) => s.direction === 'row')
            t.expect(row && Math.abs(row.fraction - 0.3) < 0.02, `the side-by-side split near 30 % (${row?.fraction})`)
            t.step('the stacked handle dragged down')
            const hs2 = await handlesOf(page)
            const stack = hs2.find((h) => !h.sideBySide)
            ws = await dragHandle(page, stack, 0, (b.height + c.height) * 0.2)
            const column = ws.splits.find((s) => s.direction === 'column')
            t.expect(column && Math.abs(column.fraction - 0.7) < 0.03, `the stacked split near 70 % (${column?.fraction})`)
            await t.shots('resized')

            t.step('closing: the lower pane’s tab by Ctrl+Alt+W, then the right pane’s')
            await t.within(page, async () => (await wsOf(page)).focused === (await wsOf(page)).groups[2].id, 3000, 'the lower pane focused after the drag')
            await intoNote(page, 2)
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes again')
            t.eq(ws.groups.map((g) => g.file), ['test.md', 'example.ts'], 'the lower pane gone')
            await intoNote(page, 1)
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups.length === 1, 'one pane again')
            const back = await boxOf(page, 0)
            t.expect(Math.abs(back.width - whole.width) <= 1 && Math.abs(back.height - whole.height) <= 1, `the first pane fills the room again (${back.width}x${back.height})`)
            await t.shots('closed')
        },
    },
    {
        // Neighbour: the same note in both panes; typed in the left, the right
        // shows the words (once saved at least).
        name: 'accept-ts-splits-same-note-both-panes',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.splitRight)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s dropdown open')
            await chooseInField(page, 1, 'test.md')
            await wsWhen(page, (ws) => ws.groups[1].file === 'test.md', 'test.md on the right too')
            await idle(page)
            t.step('typed on the left')
            await intoNote(page, 0)
            await page.keyboard.press('Control+End')
            await page.keyboard.type(' seen-on-both-sides', { delay: 0 })
            await idle(page)
            await t.within(page, async () => (await paneText(page, 1)).includes('seen-on-both-sides'), 5000, 'the right pane shows what the left typed')
            await t.shots('same-note')
        },
    },
    {
        // Neighbour: Escape in a new split's dropdown, then the keys follow the
        // pane a click puts the focus in (a new tab lands in the left pane), and
        // the empty pane closes by Ctrl+Alt+W.
        name: 'accept-ts-splits-escape-and-focus',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.splitDown)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the lower pane’s dropdown open')
            t.step('Escape: the dropdown closes, the pane stays, empty')
            await page.keyboard.press('Escape')
            await frames(page)
            let ws = await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes still')
            t.expect(!(await fieldOpen(page, 1)), 'the dropdown closed')
            await t.shots('escaped')
            t.step('a click in the upper note, Ctrl+Alt+N: the new tab in the upper pane')
            await intoNote(page, 0)
            await t.within(page, async () => { const w = await wsOf(page); return w.focused === w.groups[0].id }, 3000, 'the upper pane focused')
            await page.keyboard.press(KEYS.newTab)
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'two tabs above')
            t.eq(ws.groups[1].tabs.length, 1, 'the lower pane unchanged')
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the upper pane’s new tab’s dropdown open')
            t.step('Escape in that new tab’s dropdown: the new tab stays empty, test.md untouched')
            await page.keyboard.press('Escape')
            await frames(page)
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'still two tabs above')
            t.log('upper pane after Escape:', JSON.stringify(ws.groups[0]), JSON.stringify(await stripOf(page, 0)))
            t.eq(ws.groups[0].tabs.map((x) => [x.path, x.active]), [['test.md', false], [null, true]], 'test.md, then the empty tab shown')
            t.expect(!(await stripOf(page, 0)).find((x) => x.shown)?.label?.includes('test.md'), 'the empty tab’s field does not name test.md')
            await t.shots('upper-new-tab-escaped')
            await tabIn(page, 0, 'test.md').first().click()
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md shown above')
            await idle(page)
            t.expect((await paneText(page, 0)).includes('This editor supports'), 'test.md’s text intact')
            t.step('a click in the empty lower pane, Ctrl+Alt+W: the pane closes')
            await pane(page, 1).click({ position: { x: 400, y: 150 } })
            await t.within(page, async () => { const w = await wsOf(page); return w.focused === w.groups[1].id }, 3000, 'the lower pane focused by a click in it')
            t.log('focus after the click:', await page.evaluate(() => { const a = document.activeElement; return `${a?.tagName}.${a?.className}`.slice(0, 120) }))
            await page.keyboard.press(KEYS.closeTab)
            await t.within(page, async () => (await wsOf(page)).groups.length === 1, 3000, 'one pane left after Ctrl+Alt+W with the focus put in the empty pane by a click')
            if ((await wsOf(page)).groups.length === 2) {
                t.step('the same from the empty pane’s field: clicked, Escape, Ctrl+Alt+W')
                await fieldOf(page, 1).click()
                await page.keyboard.press('Escape')
                await page.keyboard.press(KEYS.closeTab)
                await t.within(page, async () => (await wsOf(page)).groups.length === 1, 3000, 'one pane left after Ctrl+Alt+W from its field')
            }
            if ((await wsOf(page)).groups.length === 2) {
                t.step('the same by the empty tab’s × in the lower pane')
                await pane(page, 1).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input-container > .cm-toolbar-tab-close').click()
                await t.within(page, async () => (await wsOf(page)).groups.length === 1, 3000, 'one pane left after the empty tab’s ×')
            }
            await t.shots('lower-closed')
        },
    },

    // --------------------------------------------------------------------------
    // The demo shows both: the plain demo's header link to `?tabs`.
    // --------------------------------------------------------------------------
    {
        name: 'accept-ts-demo-link',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            // The plain demo, as a person opens it (no share, no `?tabs`).
            const page = await t.side('plain', '')
            const link = page.getByRole('link', { name: /tabs/i }).first()
            await link.waitFor({ state: 'visible', timeout: 5000 })
            await t.shots('plain-demo')
            await link.click()
            await page.waitForURL(/[?&]tabs/, { timeout: 10_000 })
            await wsWhen(page, (ws) => ws.groups.length === 1, 'the workspace', 30_000)
            t.expect(await page.locator('.ezco-mde-workspace > .ezco-mde-pane').count() === 1, 'one pane drawn')
            await t.shots('workspace')
        },
    },
]

export const scenarios = [...builderCases, ...acceptCases]

// CRITIC-CASES
// ==============================================================================
// The critic's cases (2026-11-04): each for something believed broken.
// ==============================================================================

/** The code windows' fields in the note, by what each names. */
const fenceFieldsOf = (page) =>
    page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input')].map((f) => f.value))
/** The fences' info strings as the note writes them. */
const fenceInfosOf = (page) =>
    page.evaluate(() => window.editor.storage.markdown.getMarkdown().split('\n').filter((l) => /^```\S/.test(l)).map((l) => l.slice(3)))
/** Folded ranges drawn in the note's code windows. */
const foldsOf = (page) => page.evaluate(() => document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-foldPlaceholder').length)

const criticCases = [
    {
        // codeblock's `ToolbarCore` now reads ⌘/Ctrl+Enter as "a new tab"
        // wherever `host.tabs()` is non-empty, and every code window has
        // tabs (a lone fence is a group of one). In the single editor, with
        // no workspace, the fence opens the chosen file but the field is
        // reset to the old name (`selectResult`'s `resetInputToCurrentFile`,
        // `open` not setting `opening`). On the base, Ctrl+Enter was Enter.
        name: 'critic-ts-fence-mod-enter-single-editor',
        tags: ['tabs-splits', 'critic'],
        async run(t) {
            const page = await t.side('single', '')
            await fileOpen(page, 'test.md')
            await idle(page)
            const fields = page.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input')
            const at = (await fenceFieldsOf(page)).indexOf('src/App.tsx')
            t.expect(at >= 0, 'the demo note’s `src/App.tsx` window')
            await fields.nth(at).scrollIntoViewIfNeeded()
            await fields.nth(at).click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'embeds.md')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.includes('embeds.md'))), 5000, 'a row for embeds.md')
            t.step('Ctrl+Enter on the row, in a code window of the single editor')
            await page.keyboard.press('Control+Enter')
            await idle(page)
            await t.within(page, async () => {
                const [fields, infos] = [await fenceFieldsOf(page), await fenceInfosOf(page)]
                return fields[at] === 'embeds.md' && infos[at] === 'embeds.md' ? true : null
            }, 5000, 'the window opens embeds.md, its field and its fence naming it (as Enter does)')
            t.log(`fields ${JSON.stringify(await fenceFieldsOf(page))}, fences ${JSON.stringify(await fenceInfosOf(page))}`)
        },
    },
    {
        // The workspace takes its keys on its element in the capture phase
        // and takes them even when they do nothing (one tab: `cycleTab`
        // returns, the action still says true). The web defaults
        // `Mod-Alt-[`/`]` are CodeMirror's `foldAll`/`unfoldAll` (Ctrl-Alt-[
        // off the Mac; Cmd-Alt-[ is `foldCode` on it), and the native ones
        // `Mod-Shift-[`/`]` its `foldCode`/`unfoldCode`: a code window in a
        // workspace no longer folds by key. The single editor is the control.
        name: 'critic-ts-fold-key-in-a-workspace',
        tags: ['tabs-splits', 'critic'],
        async run(t) {
            for (const [side, query] of [['single', ''], ['tabs', '?tabs']]) {
                t.step(`${side}: the caret in the first code window, Ctrl+Alt+[ (CodeMirror’s fold all)`)
                const page = await t.side(side, query)
                await fileOpen(page, 'test.md')
                await idle(page)
                const code = page.locator('.ezco-mde-body .cm-editor[data-fence] .cm-content').first()
                await code.scrollIntoViewIfNeeded()
                await code.locator('.cm-line').first().click()
                await drawn(page)
                t.eq(await foldsOf(page), 0, `${side}: nothing folded yet`)
                await page.keyboard.press('Control+Alt+BracketLeft')
                await t.within(page, async () => ((await foldsOf(page)) > 0 ? true : null), 3000, `${side}: the code folded`)
            }
        },
    },
]
scenarios.push(...criticCases)

// Recorded in the fix round, not fixed (m4-tabs-splits.md, "Open").
scenarios.push(
    {
        name: 'open-ts-narrow-pane-outline',
        tags: ['tabs-splits'],
        // Found open in fix round 1 (the rail kept its outline column in a
        // narrow pane, the note 108 px wide); closed in fix round 2 by a
        // container query on the pane (styles.ts): under 720 px the outline
        // goes, the file tree stays when asked for.
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            const handle = page.locator('.ezco-mde-split-handle').first()
            const h = await handle.boundingBox()
            const left = (await boxOf(page, 0)).x
            const whole = (await boxOf(page, 0)).width + (await boxOf(page, 1)).width
            await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
            await page.mouse.down()
            await page.mouse.move(left + whole * 0.3, h.y + h.height / 2, { steps: 4 })
            await page.mouse.up()
            await wsWhen(page, (ws) => !ws.resizing && Math.abs(ws.splits[0].fraction - 0.3) < 0.01, 'the split at 30 %')
            await frames(page)
            const note = await pane(page, 0).locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body').boundingBox()
            t.expect(note.width >= 280, `the note keeps a readable column in the narrow pane (${Math.round(note.width)} px)`)
        },
    },
    {
        name: 'open-ts-rtl-strip',
        tags: ['tabs-splits'],
        // Was open (the strip's rules were physical); closed by tabs-2: the
        // strip is codeblock's TabStrip, its rules logical and the dropdown
        // placed from the inline-start edge (m5-tabs-2.md). The name kept,
        // as the record. (The page is set right-to-left by the scenario: no
        // control in the demo does it.)
        async run(t) {
            const page = await openTabs(t)
            await page.evaluate(() => { document.documentElement.dir = 'rtl' })
            await frames(page)
            await fieldOf(page, 0).click()
            await waitFor(page, () => fieldOpen(page, 0), 5000, 'the dropdown')
            const geometry = await page.evaluate(() => {
                // The shown tab's bar (a pane keeps a toolbar per tab).
                const head = document.querySelector('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])')
                const tab = head.querySelector('.cm-toolbar-input-container').getBoundingClientRect()
                const icon = head.querySelector('.cm-toolbar-state-icon-container').getBoundingClientRect()
                const list = head.querySelector('.cm-search-results').getBoundingClientRect()
                return { iconInTab: icon.left >= tab.left - 1 && icon.right <= tab.right + 1, hangs: Math.abs(list.right - tab.right) <= 2 }
            })
            t.expect(geometry.iconInTab, 'the shown tab holds its icon')
            t.expect(geometry.hangs, 'the dropdown hangs from the tab’s inline-start edge')
        },
    },
)

// ACCEPT2-CASES
// ==============================================================================
// The second acceptance pass (2026-11-04, on the fix round's code): the items
// taken verbatim again, from the README's "Tabs and splits" and "Keys" and
// what the page shows (the code unread), and at most three neighbours each.
// The keys are the README's web defaults on Linux (KEYS above).
// ==============================================================================

/** The workspace's focus: which pane's index, and whether the DOM focus is in it. */
const focusOf = (page) =>
    page.evaluate(() => {
        const panes = [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')]
        const at = panes.findIndex((p) => p.contains(document.activeElement))
        const ws = window.editor?.storage.testing?.state()?.workspace
        return { dom: at, state: ws ? ws.groups.findIndex((g) => g.id === ws.focused) : -1 }
    })


/** A new tab by key in the focused pane, `name` typed in its dropdown, Enter. */
async function newTabWith(t, page, i, name) {
    const before = (await wsOf(page)).groups[i].tabs.length
    // The pointer off the dropdown's way (see accept2-ts-tabs-exact-name-enter).
    await page.mouse.move(5, 5)
    await page.keyboard.press(KEYS.newTab)
    await wsWhen(page, (ws) => ws.groups[i].tabs.length === before + 1, `tab ${before + 1} in pane ${i}`)
    await t.within(page, () => fieldOpen(page, i), 5000, `the new tab’s dropdown open in pane ${i}`)
    await chooseInField(page, i, name)
    try {
        await wsWhen(page, (ws) => ws.groups[i].file === name, `${name} in pane ${i}`)
    } catch (error) {
        const state = await stateOf(page)
        t.log(`${name} not shown; the pane:`, JSON.stringify(state?.workspace?.groups[i]), 'file:', JSON.stringify(state?.file), 'busy:', JSON.stringify(state?.busy))
        throw error
    }
    await idle(page)
}

const accept2Cases = [
    // --------------------------------------------------------------------------
    // Item 1, as asked: open by key and by the title bar, switch, close, dirty.
    // --------------------------------------------------------------------------
    {
        name: 'accept2-ts-tabs-as-asked',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            const before = await page.evaluate(() => window.editor.storage.markdown.getMarkdown())
            await t.shots('start')

            t.step('Ctrl+Alt+N from the note: a new empty tab, its dropdown open; nothing typed into the note')
            await page.keyboard.press(KEYS.newTab)
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'a second tab')
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s field focused, dropdown open')
            await t.shots('new-tab-open')
            // The empty tab shows no file: nothing of test.md's beside it
            // either (its comments, its outline).
            const leftovers = await pane(page, 0).evaluate((p) => ({
                comments: [...p.querySelectorAll('*')].filter((e) => /comment/i.test(e.className?.toString() ?? '') && e.getBoundingClientRect().height > 0 && /alice|COMMENT/.test(e.textContent ?? '')).length,
                text: p.innerText.includes('@alice'),
            }))
            t.log('beside the empty tab:', JSON.stringify(leftovers))
            await t.within(page, () => pane(page, 0).evaluate((p) => !p.innerText.includes('@alice')), 3000, 'the empty tab shows none of test.md’s comments (within 3 s)')
            await t.shot(page, 'new-tab-3s-on')
            await typeKeys(page, 'examp')
            t.eq(await fieldOf(page, 0).inputValue(), 'examp', 'the typing is in the new tab’s field')
            await waitFor(page, async () => (await rowsOf(page, 0)).some((r) => r.includes('example.ts')), 5000, 'example.ts offered')
            await page.keyboard.press('Enter')
            let ws = await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts' && ws.groups[0].tabs[1]?.path === 'example.ts', 'example.ts in the new tab')
            t.eq(ws.groups[0].tabs.map((x) => x.path), ['test.md', 'example.ts'], 'two tabs')

            t.step('the title bar: the field clicked, a name, Ctrl+Enter: a third tab')
            await fieldOf(page, 0).click()
            await page.keyboard.press('Control+KeyA')
            await chooseInField(page, 0, 'embeds.md', { mod: true })
            ws = await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md' && ws.groups[0].tabs.length === 3, 'embeds.md in a third tab')
            t.eq(ws.groups[0].tabs.map((x) => x.path), ['test.md', 'example.ts', 'embeds.md'], 'three tabs in order')
            await idle(page)
            t.eq((await stripOf(page, 0)).map((x) => x.label ?? '+'), ['test.md', 'example.ts', 'embeds.md', '+'], 'the strip reads test.md, example.ts, embeds.md (the field), +')
            await t.shots('three-tabs')

            t.step('switch: a click on test.md, then Ctrl+Alt+. and Ctrl+Alt+,')
            await tabIn(page, 0, 'test.md').click()
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md by click')
            await idle(page)
            t.eq(await page.evaluate(() => window.editor.storage.markdown.getMarkdown()), before, 'test.md as it was: the new-tab key typed nothing into it')
            await intoNote(page, 0)
            await page.keyboard.press(KEYS.nextTab)
            await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'Ctrl+Alt+.: example.ts')
            t.expect((await focusOf(page)).dom === 0, 'the focus stays in the pane after a key switch')
            await page.keyboard.press(KEYS.previousTab)
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'Ctrl+Alt+,: test.md')

            t.step('dirty: typed, the dot on test.md; saved, the dot goes')
            await intoNote(page, 0)
            await page.keyboard.press('Control+End')
            await page.keyboard.type(' second-pass-dirty', { delay: 0 })
            await t.within(page, async () => (await stripOf(page, 0))?.find((x) => x.shown)?.dirty, 3000, 'the dot on the shown tab while unsaved')
            await t.shots('dirty')
            await idle(page)
            await t.within(page, async () => !(await stripOf(page, 0)).some((x) => x.dirty), 5000, 'no dot once saved')

            t.step('typed again, switched at once by key, back: the words kept')
            await page.keyboard.type(' switched-while-dirty', { delay: 0 })
            await page.keyboard.press(KEYS.nextTab)
            await wsWhen(page, (ws) => ws.groups[0].file === 'example.ts', 'example.ts')
            await idle(page)
            await page.keyboard.press(KEYS.previousTab)
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md again')
            await idle(page)
            t.expect((await paneText(page, 0)).includes('switched-while-dirty'), 'the words typed before the switch are kept')

            t.step('close: example.ts by its ×, then test.md by Ctrl+Alt+W')
            await tabIn(page, 0, 'example.ts').hover()
            await tabIn(page, 0, 'example.ts').locator('.cm-toolbar-tab-close').click()
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'example.ts closed')
            t.eq(ws.groups[0].tabs.map((x) => [x.path, x.active]), [['test.md', true], ['embeds.md', false]], 'test.md still shown, embeds.md beside it')
            await intoNote(page, 0)
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 1, 'test.md closed')
            t.eq(ws.groups[0].file, 'embeds.md', 'embeds.md left and shown')
            t.expect((await focusOf(page)).dom === 0, 'the focus still in the pane after closing by key')
            await t.shots('closed')
        },
    },
    {
        // Item 1 itself: a new tab's dropdown, a file's name typed, Enter,
        // with the pointer resting where the dropdown opens (where the click
        // into the note left it). Seen while opening many tabs: as the list
        // redraws under the still pointer, the row under it becomes the
        // selected one, and Enter runs it ("Import folder", "Delete …?")
        // instead of opening the file. The single editor's title bar, the
        // pointer resting the same way under its field, is the control.
        name: 'accept2-ts-tabs-exact-name-enter',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            const single = await t.side('single', '')
            await fileOpen(single, 'test.md')
            // The selected row: the one the field's Enter takes (its class
            // names it, whatever the exact class is).
            const selectedRow = (p, scope) => p.evaluate((scope) => {
                const rows = [...document.querySelectorAll(`${scope} .cm-search-result`)]
                const row = rows.find((r) => /selected|active/.test(r.className) || r.getAttribute('aria-selected') === 'true')
                return row ? row.textContent.trim().slice(0, 40) : `none of ${rows.length}`
            }, scope)
            // Typed as a person does: the name, the row seen, Enter, the
            // pointer still (a person's hand is on the keys).
            for (const name of ['README.md', 'sharing.md']) {
                t.step(`single editor (control): the field emptied, ${name} typed, its row seen, Enter`)
                await single.bringToFront()
                await single.locator('.cm-toolbar-input').first().click()
                await single.keyboard.press('Control+KeyA')
                await single.keyboard.press('Backspace')
                const sf = await single.locator('.cm-toolbar-input').first().boundingBox()
                await single.mouse.move(sf.x + 120, sf.y + sf.height + 165)
                await typeKeys(single, name)
                await rowShown(single, name)
                t.log(`single editor, ${name}: selected`, await selectedRow(single, ''))
                await single.keyboard.press('Enter')
                await t.within(single, async () => (await stateOf(single))?.file?.path === name, 5000, `control: the single editor opens ${name}`)
                await fileOpen(single, name).catch(() => {})

                t.step(`a new tab by Ctrl+Alt+N, ${name} typed, its row seen, Enter`)
                await page.bringToFront()
                await intoNote(page, 0)
                await page.keyboard.press(KEYS.newTab)
                await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s dropdown')
                const pf = await fieldOf(page, 0).boundingBox()
                await page.mouse.move(pf.x + 120, pf.y + pf.height + 165)
                await typeKeys(page, name)
                await waitFor(page, async () => (await rowsOf(page, 0)).some((r) => r.includes(name)), 5000, `a row for ${name}`)
                const chosen = await selectedRow(page, '.ezco-mde-pane-head')
                t.log(`workspace, ${name}: selected`, chosen)
                await t.shot(page, `${name.replace('.', '-')}-typed`)
                await page.keyboard.press('Enter')
                await t.within(page, async () => (await wsOf(page)).groups[0].file === name, 5000, `${name} opens in the new tab (selected then: ${chosen})`)
                await t.shot(page, `${name.replace('.', '-')}-entered`)
                // Back to one tab for the next name, whatever happened.
                await page.keyboard.press('Escape')
                await intoNote(page, 0)
                await page.keyboard.press(KEYS.closeTab)
                await wsWhen(page, (ws) => ws.groups[0].tabs.length === 1, 'one tab again')
            }
        },
    },
    {
        // Neighbour: "look and function the same as the embedded codeblock
        // ones": the pane's strip beside a code window's strip in the same
        // note, measured.
        name: 'accept2-ts-tabs-look-like-code-window',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await idle(page)
            const code = page.locator('.ezco-mde-body .cm-editor[data-fence]').first()
            await code.scrollIntoViewIfNeeded()
            await drawn(page)
            const m = await page.evaluate(() => {
                const measure = (panel) => {
                    if (!panel) return null
                    const strip = panel.querySelector('.cm-toolbar-strip')
                    const field = panel.querySelector('.cm-toolbar-input')
                    const shown = panel.querySelector('.cm-toolbar-input-container')
                    const add = panel.querySelector('.cm-toolbar-tab-add')
                    const s = getComputedStyle(field)
                    return {
                        stripHeight: Math.round(strip.getBoundingClientRect().height),
                        shownHeight: Math.round(shown.getBoundingClientRect().height),
                        font: `${s.fontSize} ${s.fontFamily.split(',')[0]}`,
                        shownBg: getComputedStyle(shown).backgroundColor,
                        add: !!add,
                        close: !!shown.querySelector('.cm-toolbar-tab-close, .cm-toolbar-tab-dirty'),
                    }
                }
                return {
                    pane: measure(document.querySelector('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-panel')),
                    fence: measure(document.querySelector('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-panel')),
                }
            })
            t.log('pane strip', JSON.stringify(m.pane))
            t.log('fence strip', JSON.stringify(m.fence))
            t.expect(m.pane && m.fence, 'both strips found')
            t.eq(m.pane?.font, m.fence?.font, 'the tab’s type the same')
            // (Not as tall since mission 11's A6: a pane's shown tab is a
            // 26px box on the row's centre line, a code window's 31px,
            // standing on its bar's floor and joined to the code.)
            t.eq([m.pane?.shownHeight, m.fence?.shownHeight], [26, 31], 'the shown tab: a box on the centre line in the pane, on the floor in the code window')
            t.eq([m.pane?.add, m.pane?.close], [m.fence?.add, m.fence?.close], 'the same parts: "+" after the last, × on the shown tab')
            await t.shots('pane-and-fence-strips')
        },
    },
    {
        // Neighbour: more tabs than the bar holds (as a code window's: the
        // strip scrolls sideways, the shown tab brought into view, "+" kept
        // reachable).
        name: 'accept2-ts-tabs-overflow',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.setViewportSize({ width: 1000, height: 800 })
            await frames(page)
            await page.keyboard.press(KEYS.newTab)
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the dropdown')
            // The empty field offers commands only: files the demo seeds, by name.
            // (Names whose typing leaves a "Create new file" row: see
            // accept2-ts-tabs-exact-name-enter for the ones that do not.)
            const names = ['embeds.md', 'example.ts', 'src/test/fixtures/corpus/code.md', 'src/test/fixtures/corpus/embeds.md', 'src/test/fixtures/corpus/lists.md', 'src/test/fixtures/corpus/tables.md']
            t.log('files offered:', JSON.stringify(names))
            await page.keyboard.press('Escape')
            await page.keyboard.press(KEYS.closeTab)
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 1, 'back to one tab')
            await intoNote(page, 0)
            for (const name of names) await newTabWith(t, page, 0, name)
            await frames(page)
            const g = await page.evaluate(() => {
                const head = document.querySelector('.ezco-mde-pane-head')
                // The shown tab's bar (a pane keeps a toolbar per tab).
                const bar = head.querySelector('.ezco-mde-pane-bar:not([hidden])')
                const strip = bar.querySelector('.cm-toolbar-strip')
                const s = strip.getBoundingClientRect()
                const shown = bar.querySelector('.cm-toolbar-input-container').getBoundingClientRect()
                const panel = head.getBoundingClientRect()
                return { scroll: strip.scrollWidth - strip.clientWidth, shownIn: shown.left >= s.left - 1 && shown.right <= s.right + 1 && shown.right <= panel.right + 1, s: [s.left, s.right], shown: [shown.left, shown.right], panel: [panel.left, panel.right] }
            })
            t.log('geometry', JSON.stringify(g))
            t.expect(g.scroll > 0, 'the strip scrolls sideways')
            t.expect(g.shownIn, 'the shown (last opened) tab in view')
            await t.shots('overflow')
            t.step('the wheel over the strip scrolls it; a click on the first tab shows it')
            const strip = pane(page, 0).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-strip')
            const sb = await strip.boundingBox()
            const left0 = await strip.evaluate((s) => s.scrollLeft)
            await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2)
            await page.mouse.wheel(0, -600)
            await t.within(page, async () => (await strip.evaluate((s) => s.scrollLeft)) < left0, 3000, 'the wheel scrolled the strip back')
            await tabIn(page, 0, 'test.md').click()
            await wsWhen(page, (ws) => ws.groups[0].file === 'test.md', 'test.md shown')
            await t.shots('overflow-first')
        },
    },
    {
        // Neighbour: a link followed in a pane opens in that pane's shown tab
        // (README: "the field opens a file in the shown tab (so do a link
        // and the file tree)"), the other pane untouched.
        name: 'accept2-ts-tabs-link-in-a-pane',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.splitRight)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s dropdown')
            await chooseInField(page, 1, 'test.md')
            await wsWhen(page, (ws) => ws.groups[1].file === 'test.md', 'test.md on the right')
            await idle(page)
            const links = await pane(page, 1).locator('.ezco-mde-body a, .ezco-mde-body .wikilink, .ezco-mde-body [data-wikilink]').evaluateAll((as) => as.map((a) => `${a.className}|${a.getAttribute('href') ?? a.dataset.wikilink ?? ''}|${a.textContent.trim()}`))
            t.log('links in test.md:', JSON.stringify(links.slice(0, 12)))
            // An internal link: a wikilink, or a relative `.md` link.
            const internal = pane(page, 1).locator('.ezco-mde-body [data-wikilink], .ezco-mde-body .wikilink, .ezco-mde-body a[href$=".md"]').first()
            t.expect(await internal.count() > 0, 'an internal link in test.md')
            if (!(await internal.count())) return
            await internal.scrollIntoViewIfNeeded()
            const label = (await internal.textContent()).trim()
            t.step(`Ctrl+click on “${label}” in the right pane`)
            await internal.click({ modifiers: ['Control'] })
            const ws = await wsWhen(page, (ws) => ws.groups[1].file !== 'test.md', 'the right pane follows the link', 8000)
            t.log('after:', JSON.stringify(ws.groups.map((g) => [g.file, g.tabs.map((x) => x.path)])))
            t.eq(ws.groups[0].file, 'test.md', 'the left pane untouched')
            t.eq(ws.groups[0].tabs.length, 1, 'no tab added on the left')
            await idle(page)
            t.eq((await stripOf(page, 1)).find((x) => x.shown)?.label, ws.groups[1].file, 'the right pane’s field names the file it followed to')
            await t.shots('link-followed')
        },
    },

    // --------------------------------------------------------------------------
    // Item 2, as asked: both ways by key, the dropdown open and taking
    // typing, a file there, resize by drag, close.
    // --------------------------------------------------------------------------
    {
        name: 'accept2-ts-splits-as-asked',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.setViewportSize({ width: 1400, height: 900 })
            await frames(page)
            const whole = await boxOf(page, 0)

            t.step('Ctrl+\\: a pane on the right, an empty tab, its dropdown open and taking typing')
            await page.keyboard.press(KEYS.splitRight)
            let ws = await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s dropdown open')
            t.eq(ws.groups[1].tabs.map((x) => x.path), [null], 'one empty tab in it')
            await t.shots('split-right')
            await typeKeys(page, 'emb')
            t.eq(await fieldOf(page, 1).inputValue(), 'emb', 'typed into the right pane’s field')
            t.eq(await fieldOf(page, 0).inputValue(), 'test.md', 'the left pane’s field untouched')
            await waitFor(page, async () => (await rowsOf(page, 1)).some((r) => r.includes('embeds.md')), 5000, 'embeds.md offered')
            await t.shots('split-right-typed')
            await page.keyboard.press('Enter')
            ws = await wsWhen(page, (ws) => ws.groups[1].file === 'embeds.md', 'embeds.md on the right')
            await idle(page)
            t.log('the focus after Enter on embeds.md:', await page.evaluate(() => { const a = document.activeElement; return a?.closest('.cm-toolbar-input-container') ? 'field' : a?.closest('.ProseMirror') ? 'note' : `${a?.tagName}`.slice(0, 80) }))
            let [l, r] = [await boxOf(page, 0), await boxOf(page, 1)]
            t.expect(r.x > l.x && Math.abs(l.width - r.width) <= 2 && Math.abs(l.width + r.width - whole.width) <= 12, `side by side, halves (${l.width} / ${r.width} of ${whole.width})`)

            t.step('typed in the right pane: its file only')
            await intoNote(page, 1)
            await page.keyboard.press('Control+End')
            await page.keyboard.type(' typed-in-the-right-pane', { delay: 0 })
            await idle(page)
            t.expect((await paneText(page, 1)).includes('typed-in-the-right-pane'), 'the right pane shows it')
            t.expect(!(await paneText(page, 0)).includes('typed-in-the-right-pane'), 'the left pane does not')

            t.step('a click in the left note, Ctrl+Shift+\\: the left pane halved, the new pane below it')
            await intoNote(page, 0)
            await page.keyboard.press(KEYS.splitDown)
            ws = await wsWhen(page, (ws) => ws.groups.length === 3, 'three panes')
            const fresh = ws.groups.findIndex((g) => g.tabs.length === 1 && g.tabs[0].path === null)
            t.log('panes:', JSON.stringify(ws.groups.map((g) => g.file)), 'splits', JSON.stringify(ws.splits))
            await t.within(page, () => fieldOpen(page, fresh), 5000, 'the lower pane’s dropdown open')
            const [a, c] = [await boxOf(page, 0), await boxOf(page, fresh)]
            t.expect(Math.abs(a.x - c.x) <= 1 && c.y > a.y && Math.abs(a.height - c.height) <= 2 && Math.abs(a.width - c.width) <= 1, `the new pane under the left one, halves (${a.height} / ${c.height})`)
            await chooseInField(page, fresh, 'example.ts')
            ws = await wsWhen(page, (ws) => ws.groups[fresh].file === 'example.ts', 'example.ts below')
            await idle(page)
            await frames(page)
            const where = await page.evaluate(() => { const a = document.activeElement; return a?.closest('.cm-toolbar-input-container') ? 'field' : a?.closest('.cm-content') ? 'code' : `${a?.tagName}.${a?.className}`.slice(0, 80) })
            t.log('the focus after Enter on example.ts:', where)
            t.eq(where, 'code', 'the file chosen, the focus in its code (the field let go)')
            if (where === 'field') {
                // The control: the single editor's title bar, the same file.
                const single = await t.side('single', '')
                await fileOpen(single, 'test.md')
                await single.locator('.cm-toolbar-input').first().click()
                await single.keyboard.press('Control+KeyA')
                await typeKeys(single, 'example.ts')
                await waitFor(single, () => single.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.includes('example.ts'))), 5000, 'a row in the single editor')
                await single.keyboard.press('Enter')
                await fileOpen(single, 'example.ts')
                await idle(single)
                await frames(single)
                t.log('the single editor, focus after Enter on example.ts:', await single.evaluate(() => { const a = document.activeElement; return a?.closest('.cm-toolbar-input-container') ? 'field' : a?.closest('.cm-content') ? 'code' : `${a?.tagName}`.slice(0, 80) }))
            }
            await t.shots('three-panes')

            t.step('the side-by-side handle dragged right to about 65 %')
            const hs = await handlesOf(page)
            const col = hs.find((h) => h.sideBySide)
            ws = await dragHandle(page, col, whole.width * 0.15, 0)
            const row = ws.splits.find((s) => s.direction === 'row')
            t.expect(row && Math.abs(row.fraction - 0.65) < 0.02, `the side-by-side split near 65 % (${row?.fraction})`)
            ;[l, r] = [await boxOf(page, 0), await boxOf(page, 1 === fresh ? 2 : 1)]
            const lower = await boxOf(page, fresh)
            t.expect(Math.abs(l.width - lower.width) <= 1, `both left panes follow the handle (${l.width}, ${lower.width})`)
            t.step('the stacked handle dragged up to about 35 %')
            const stack = (await handlesOf(page)).find((h) => !h.sideBySide)
            ws = await dragHandle(page, stack, 0, -whole.height * 0.15)
            const column = ws.splits.find((s) => s.direction === 'column')
            t.expect(column && Math.abs(column.fraction - 0.35) < 0.03, `the stacked split near 35 % (${column?.fraction})`)
            await t.shots('resized')

            t.step('close the lower pane by its tab’s ×: the upper takes the room')
            await pane(page, fresh).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input-container > .cm-toolbar-tab-close').click()
            ws = await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            t.eq(ws.groups.map((g) => g.file), ['test.md', 'embeds.md'], 'test.md and embeds.md left')
            const up = await boxOf(page, 0)
            t.expect(Math.abs(up.height - whole.height) <= 1, `the left pane full height again (${up.height} of ${whole.height})`)
            t.step('close the right pane by Ctrl+Alt+W: one pane, the whole room')
            await intoNote(page, 1)
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups.length === 1, 'one pane')
            const back = await boxOf(page, 0)
            t.expect(Math.abs(back.width - whole.width) <= 1 && Math.abs(back.height - whole.height) <= 1, `one pane filling the room (${back.width}x${back.height})`)
            t.expect((await focusOf(page)).dom === 0, 'the focus lands in the pane left')
            await t.shots('closed')
        },
    },
    {
        // Neighbour: the same way twice (a pane in a split split again), then
        // the window resized: the fractions kept, the handles on the panes'
        // edges.
        name: 'accept2-ts-splits-twice-and-window-resize',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.setViewportSize({ width: 1400, height: 900 })
            await frames(page)
            const whole = await boxOf(page, 0)
            await page.keyboard.press(KEYS.splitRight)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the second pane’s dropdown')
            t.step('Ctrl+\\ again from the new pane’s open dropdown: that pane halved')
            await page.keyboard.press(KEYS.splitRight)
            let ws = await wsWhen(page, (ws) => ws.groups.length === 3, 'three panes')
            await t.within(page, () => fieldOpen(page, 2), 5000, 'the third pane’s dropdown')
            const ws3 = [await boxOf(page, 0), await boxOf(page, 1), await boxOf(page, 2)].map((b) => Math.round(b.width))
            t.log('widths', JSON.stringify(ws3), 'of', whole.width)
            t.expect(Math.abs(ws3[0] - whole.width / 2) <= 6 && Math.abs(ws3[1] - ws3[2]) <= 2, `halves, the right one halved (${ws3})`)
            t.expect((await boxOf(page, 1)).x < (await boxOf(page, 2)).x, 'the newest pane rightmost')
            await chooseInField(page, 2, 'embeds.md')
            await wsWhen(page, (ws) => ws.groups[2].file === 'embeds.md', 'embeds.md in the third')
            await t.shots('three-across')

            t.step('the window narrowed to 1000: the fractions kept')
            const fractions = (await wsOf(page)).splits.map((s) => s.fraction)
            await page.setViewportSize({ width: 1000, height: 800 })
            await frames(page)
            ws = await wsWhen(page, () => true, 'the workspace')
            t.eq(ws.splits.map((s) => s.fraction), fractions, 'the same fractions')
            const now = [await boxOf(page, 0), await boxOf(page, 1), await boxOf(page, 2)]
            const total = now.reduce((n, b) => n + b.width, 0)
            t.expect(Math.abs(now[0].width / total - 0.5) < 0.02 && Math.abs(now[1].width - now[2].width) <= 2, `the panes keep their shares (${now.map((b) => Math.round(b.width))})`)
            const hs = await handlesOf(page)
            t.expect(hs.length === 2 && hs.every((h) => now.some((b) => Math.abs(b.x + b.width - h.x) <= 6 || Math.abs(h.x + h.width - b.x) <= 6)), `the handles on the panes’ edges (${JSON.stringify(hs.map((h) => Math.round(h.x)))})`)
            await t.shots('narrowed')
        },
    },
    {
        // Neighbour: the keys from inside an empty new pane: Escape out of its
        // dropdown, Ctrl+Shift+\ from there, then Ctrl+Alt+W from the field
        // closes the empty pane.
        name: 'accept2-ts-splits-keys-from-an-empty-pane',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await page.keyboard.press(KEYS.splitRight)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s dropdown')
            await page.keyboard.press('Escape')
            await frames(page)
            t.step('Ctrl+Shift+\\ after Escape: the empty right pane split down')
            await page.keyboard.press(KEYS.splitDown)
            let ws = await wsWhen(page, (ws) => ws.groups.length === 3, 'three panes', 5000)
            await t.within(page, () => fieldOpen(page, 2), 5000, 'the new lower pane’s dropdown')
            const [b, c] = [await boxOf(page, 1), await boxOf(page, 2)]
            t.expect(Math.abs(b.x - c.x) <= 1 && c.y > b.y, 'below the right pane')
            await t.shots('empty-split-down')
            t.step('Ctrl+Alt+W with the dropdown open: the empty lower pane closes')
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes', 5000)
            t.step('the empty right pane: a click in its field, Ctrl+Alt+W')
            await fieldOf(page, 1).click()
            await page.keyboard.press(KEYS.closeTab)
            ws = await wsWhen(page, (ws) => ws.groups.length === 1, 'one pane', 5000)
            t.eq(ws.groups[0].file, 'test.md', 'test.md left')
            await t.shots('back-to-one')
        },
    },
    {
        // Neighbour: tabs per pane: the tab keys in the right pane cycle its
        // tabs only, and "+" in the right pane adds there.
        name: 'accept2-ts-splits-tabs-per-pane',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await openTabs(t)
            await newTabWith(t, page, 0, 'example.ts')
            await page.keyboard.press(KEYS.splitRight)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s dropdown')
            await chooseInField(page, 1, 'embeds.md')
            await wsWhen(page, (ws) => ws.groups[1].file === 'embeds.md', 'embeds.md on the right')
            t.step('"+" in the right pane: a tab there')
            await pane(page, 1).locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab-add').click()
            await wsWhen(page, (ws) => ws.groups[1].tabs.length === 2, 'two tabs on the right')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'its dropdown')
            await chooseInField(page, 1, 'test.md')
            let ws = await wsWhen(page, (ws) => ws.groups[1].file === 'test.md', 'test.md on the right')
            t.eq(ws.groups[0].tabs.map((x) => x.path), ['test.md', 'example.ts'], 'the left pane’s tabs unchanged')
            t.step('Ctrl+Alt+. in the right pane: the right pane cycles, the left stays')
            await intoNote(page, 1)
            await page.keyboard.press(KEYS.nextTab)
            ws = await wsWhen(page, (ws) => ws.groups[1].file === 'embeds.md', 'the right pane back on embeds.md')
            t.eq(ws.groups[0].file, 'example.ts', 'the left pane still on example.ts')
            await t.shots('per-pane')
        },
    },

    // --------------------------------------------------------------------------
    // The demo shows both.
    // --------------------------------------------------------------------------
    {
        name: 'accept2-ts-demo-shows-both',
        tags: ['tabs-splits', 'acceptance'],
        async run(t) {
            const page = await t.side('plain', '')
            await fileOpen(page, 'test.md')
            const link = page.getByRole('link', { name: /tabs and splits/i }).first()
            await link.waitFor({ state: 'visible', timeout: 5000 })
            await t.shots('plain-header')
            await link.click()
            await page.waitForURL(/[?&]tabs/, { timeout: 10_000 })
            await wsWhen(page, (ws) => ws.groups.length === 1, 'the workspace', 30_000)
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body').first().click()
            await drawn(page)
            await page.keyboard.press(KEYS.splitRight)
            await t.within(page, () => fieldOpen(page, 1), 5000, 'a split from the linked page')
            await t.shots('linked-split')
        },
    },
]
scenarios.push(...accept2Cases)
