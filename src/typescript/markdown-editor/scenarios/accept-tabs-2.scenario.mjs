// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Acceptance (mission 5, stream `tabs-2`): one tab strip, per-tab state
// ==============================================================================
//
// The maintainer's items, each reproduced here before it was fixed and
// verified here after (m5-tabs-2.md): the save dot gone; "+" without a
// border; a tab's icon and name not moving as it is shown; new tabs at the
// end; no flash of the previous tab's name; a tab kept, not loaded again
// (caret, scroll, undo, dirty); the dirty dot in a code window's tabs; the
// demo's title bar with the tabs; a key between panes; the strip right to
// left.
//
// Read from the page: the workspace's state on the editor's test surface
// (`state().workspace`), the DOM's boxes, and `watchChrome` for what the
// strip puts in and takes out. Acted with real input only. No sleeps.
//
// The keys are the web host's defaults (keys.ts): Ctrl+Alt+N a new tab,
// Ctrl+\ a split right, Ctrl+Alt+O the next pane, Ctrl+Alt+Shift+O the
// pane before.

import { chooseTheme, drawn, fileOpen, frames, idle, menuShown, openPalette, stateOf, typeKeys, waitFor } from './lib.mjs'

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

/** In the page: pane `i`'s toolbar panel that is shown (a pane holds one per
 *  tab once each tab keeps its editor; only the shown tab's is drawn). */
const SHOWN_PANEL = `(i) => {
    const head = document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[i]?.querySelector('.ezco-mde-pane-head')
    return head ? [...head.querySelectorAll('.cm-toolbar-panel')].find((p) => p.checkVisibility({ visibilityProperty: true }) > 0) ?? null : null
}`

/** Pane `i`'s shown field (its head's, not a code block's). */
const fieldOf = (page, i) => pane(page, i).locator('.ezco-mde-pane-head .cm-toolbar-panel:visible .cm-toolbar-input')
/** Pane `i`'s tab (not the shown one) labelled `label`. */
const tabOf = (page, i, label) => pane(page, i).locator('.ezco-mde-pane-head .cm-toolbar-panel:visible .cm-toolbar-tab:not(.cm-toolbar-tab-add)', { hasText: label })
const addOf = (page, i) => pane(page, i).locator('.ezco-mde-pane-head .cm-toolbar-panel:visible .cm-toolbar-tab-add')

/** What pane `i`'s strip shows: its tabs' labels in order (the field's text
 *  for the shown one), which is shown, and which have the dot. */
const stripOf = (page, i) =>
    page.evaluate(([i, shown]) => {
        const panel = eval(shown)(i)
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
    }, [i, SHOWN_PANEL])

/** Pane `i`'s field holds the focus, and its dropdown is open with rows. */
const fieldOpen = (page, i) =>
    page.evaluate(([i, shown]) => {
        const panel = eval(shown)(i)
        const input = panel?.querySelector('.cm-toolbar-input')
        const rows = panel?.querySelectorAll('.cm-search-results .cm-search-result') ?? []
        return !!input && document.activeElement === input && rows.length > 0 && [...rows].some((r) => r.getBoundingClientRect().height > 0)
    }, [i, SHOWN_PANEL])

const rowsOf = (page, i) =>
    page.evaluate(([i, shown]) => [...(eval(shown)(i)?.querySelectorAll('.cm-search-results .cm-search-result-label') ?? [])].map((r) => r.textContent.trim()), [i, SHOWN_PANEL])

/** The scroller of pane `i`'s shown note. */
const SHOWN_BODY = `(i) => {
    const p = document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[i]
    return p ? [...p.querySelectorAll('.ezco-mde-pane-body:not([hidden])')][0] ?? null : null
}`

// ------------------------------------------------------------------------------
// Acting
// ------------------------------------------------------------------------------

const KEYS = {
    newTab: 'Control+Alt+KeyN',
    splitRight: 'Control+Backslash',
    nextPane: 'Control+Alt+KeyO',
    previousPane: 'Control+Alt+Shift+KeyO',
    undo: 'Control+KeyZ',
    save: 'Control+KeyS',
}

/** The demo with tabs, its first pane on `test.md`, the note focused. */
async function openTabs(t, query = '?tabs') {
    const page = await t.side('tabs', query)
    await fileOpen(page, 'test.md')
    await wsWhen(page, (ws) => ws.groups.length === 1 && ws.groups[0].tabs.length === 1, 'one pane, one tab')
    await page.locator('.ezco-mde-pane .ezco-mde-body').first().click()
    await drawn(page)
    return page
}

/** In pane `i`'s open field: `name` typed, its row, then Enter. */
async function chooseInField(page, i, name) {
    await typeKeys(page, name)
    await waitFor(page, async () => (await rowsOf(page, i)).some((r) => r.includes(name)), 5000, `a row for ${name} in pane ${i}`)
    await page.keyboard.press('Enter')
}

/** A new tab by key in pane `i`, `name` chosen in its dropdown. */
async function newTabWith(t, page, i, name) {
    const before = (await wsOf(page)).groups[i].tabs.length
    // The pointer off the dropdown's way (a row under a pointer at rest is
    // not chosen, but a move is).
    await page.mouse.move(5, 5)
    await page.keyboard.press(KEYS.newTab)
    await wsWhen(page, (ws) => ws.groups[i].tabs.length === before + 1, `tab ${before + 1} in pane ${i}`)
    await t.within(page, () => fieldOpen(page, i), 5000, `the new tab’s dropdown open in pane ${i}`)
    await chooseInField(page, i, name)
    await wsWhen(page, (ws) => ws.groups[i].file === name, `${name} in pane ${i}`)
    await idle(page)
}

/** A press into pane `i`'s shown file (its note, or its code view), as a
 *  person clicks into a pane before a key. */
async function focusPane(page, i) {
    const target = pane(page, i).locator('.ezco-mde-pane-body:visible').locator('.ezco-mde-body p:visible, .cm-content:visible').first()
    await target.click()
    await drawn(page)
}

/** Three tabs in the first pane: test.md, example.ts, embeds.md. */
async function threeTabs(t) {
    const page = await openTabs(t)
    await newTabWith(t, page, 0, 'example.ts')
    await newTabWith(t, page, 0, 'embeds.md')
    return page
}

/** A press on pane `i`'s tab `label`, until it is the shown one. */
async function show(page, i, label) {
    const ws = await wsOf(page)
    if (ws.groups[i].tabs.find((tab) => tab.active)?.path === label) return
    await tabOf(page, i, label).first().click()
    await wsWhen(page, (ws) => ws.groups[i].file === label && ws.groups[i].tabs.find((tab) => tab.active)?.path === label, `${label} shown in pane ${i}`)
    await frames(page)
}

/**
 * Where each tab's icon glyph ends and its name starts, from the tab's own
 * inline-start edge, as drawn (the glyph's text box, the name's text: a field's text
 * starts at its content box). For the shown tab, the field.
 */
const tabGeometry = (page, i) =>
    page.evaluate(([i, shown]) => {
        const panel = eval(shown)(i)
        const rtl = getComputedStyle(panel).direction === 'rtl'
        const textBox = (el) => {
            const range = document.createRange()
            range.selectNodeContents(el)
            return range.getBoundingClientRect()
        }
        const from = (box, edge) => Math.round((rtl ? edge.right - box.right : box.left - edge.left) * 10) / 10
        // A glyph is aligned by its inline end (glyphs differ in width).
        const to = (box, edge) => Math.round((rtl ? edge.right - box.left : box.right - edge.left) * 10) / 10
        const out = {}
        for (const tab of panel.querySelectorAll('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')) {
            const edge = tab.getBoundingClientRect()
            out[tab.querySelector('.cm-toolbar-tab-label').textContent] = {
                icon: to(textBox(tab.querySelector('.cm-toolbar-tab-icon')), edge),
                name: from(textBox(tab.querySelector('.cm-toolbar-tab-label')), edge),
                height: Math.round(edge.height),
            }
        }
        const container = panel.querySelector('.cm-toolbar-input-container')
        const input = panel.querySelector('.cm-toolbar-input')
        const edge = container.getBoundingClientRect()
        const s = getComputedStyle(input)
        const r = input.getBoundingClientRect()
        const textStart = rtl ? r.right - parseFloat(s.paddingRight) - parseFloat(s.borderRightWidth) : r.left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth)
        out[input.value] = {
            icon: to(textBox(panel.querySelector('.cm-toolbar-state-icon')), edge),
            name: Math.round((rtl ? edge.right - textStart : textStart - edge.left) * 10) / 10,
            height: Math.round(edge.height),
            shown: true,
        }
        return out
    }, [i, SHOWN_PANEL])

// ------------------------------------------------------------------------------
// The cases
// ------------------------------------------------------------------------------

/**
 * Where the title bar's end control (the app's menu button) stands in the
 * workspace, from where the single editor has it. The same distance from
 * the window's right edge; 3px higher since mission 11's A6: everything in
 * a workspace's row is on the centre line of its 35px head (17px down),
 * and the single editor's bar is 40px with its controls 20px down. Mission
 * 8's C2 had the two on one line by putting the workspace's controls
 * below their row's middle.
 */
const centred = (alone) => ({ ...alone, top: alone.top - 3 })

export const scenarios = [
    // --------------------------------------------------------------------------
    // "Remove the ezco-mde-save-dot."
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-no-save-dot',
        tags: ['tabs-2'],
        async run(t) {
            const page = await t.side('single', '')
            await fileOpen(page, 'test.md')
            await page.locator('.ezco-mde-body p').first().click()
            await drawn(page)
            t.step('typed: unsaved for a moment, saved after')
            await page.keyboard.press('End')
            await page.keyboard.type(' no dot here', { delay: 0 })
            await frames(page)
            t.eq(await page.locator('.ezco-mde-save-dot').count(), 0, 'no save dot while unsaved')
            await idle(page)
            t.eq(await page.locator('.ezco-mde-save-dot').count(), 0, 'no save dot once saved')
            await t.shots('single-no-dot')

            t.step('the palette still saves and switches autosave')
            await openPalette(page)
            await typeKeys(page, 'saving as you type')
            await t.within(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => /saving as you type/i.test(r.textContent))), 5000, 'the autosave switch in the palette')
            await page.keyboard.press('Escape')

            t.step('in the workspace: no dot in a pane head either')
            const tabs = await openTabs(t)
            await tabs.keyboard.press('End')
            await tabs.keyboard.type(' none', { delay: 0 })
            await frames(tabs)
            t.eq(await tabs.locator('.ezco-mde-save-dot').count(), 0, 'no save dot in the workspace')
            await t.shots('tabs-no-dot')
        },
    },

    // --------------------------------------------------------------------------
    // "+" without a border; icon and name kept as a tab is shown; new tabs at
    // the end.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-add-button-as-a-code-window',
        tags: ['tabs-2'],
        async run(t) {
            const page = await openTabs(t)
            await idle(page)
            const code = page.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-tab-add').first()
            await code.scrollIntoViewIfNeeded()
            await page.mouse.move(5, 5)
            await frames(page)
            const look = await page.evaluate((shown) => {
                const of = (el) => {
                    const s = getComputedStyle(el)
                    return {
                        border: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth, s.borderTopStyle].join(' '),
                        radius: s.borderTopLeftRadius,
                        padding: `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`,
                        shadow: s.boxShadow,
                        height: Math.round(el.getBoundingClientRect().height),
                    }
                }
                return {
                    pane: of(eval(shown)(0).querySelector('.cm-toolbar-tab-add')),
                    fence: of(document.querySelector('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-tab-add')),
                }
            }, SHOWN_PANEL)
            t.log('pane +', JSON.stringify(look.pane))
            t.log('fence +', JSON.stringify(look.fence))
            t.eq(look.pane.border, '0px 0px 0px 0px none', 'the pane’s "+" has no border')
            // (But for its height: in a pane it is a button of the row,
            // 22px on the row's centre line, since mission 11's A6; a code
            // window's stands 28px on its bar's floor.)
            t.eq({ ...look.pane, height: look.fence.height }, look.fence, 'the pane’s "+" is the code window’s, but for its height')
            t.eq(look.pane.height, 22, 'the pane’s "+" is a 22px button of the row')
            await t.shots('add-buttons')
        },
    },
    {
        name: 'tabs-2-icon-and-name-stay-as-a-tab-is-shown',
        tags: ['tabs-2'],
        async run(t) {
            const page = await threeTabs(t)
            await page.mouse.move(5, 5)
            const at = {}
            // Each tab measured as a tab (another shown), then as the shown one.
            for (const [label, other] of [['test.md', 'embeds.md'], ['example.ts', 'test.md'], ['embeds.md', 'example.ts']]) {
                t.step(`${label}: as a tab, then shown`)
                await show(page, 0, other)
                const asTab = (await tabGeometry(page, 0))[label]
                await show(page, 0, label)
                await page.mouse.move(5, 5)
                await frames(page)
                const asShown = (await tabGeometry(page, 0))[label]
                at[label] = { asTab, asShown }
                t.log(label, JSON.stringify(asTab), JSON.stringify(asShown))
                t.expect(asTab && asShown && Math.abs(asTab.icon - asShown.icon) <= 0.5, `${label}: the icon stays (${asTab?.icon} as a tab, ${asShown?.icon} shown)`)
                t.expect(asTab && asShown && Math.abs(asTab.name - asShown.name) <= 0.5, `${label}: the name stays (${asTab?.name} as a tab, ${asShown?.name} shown)`)
            }
            // And the same for every tab: a pane's tabs have no gutter to keep.
            t.expect(new Set(Object.values(at).map((m) => m.asTab?.icon)).size === 1, 'every tab’s icon at the same place in it')
            t.expect(new Set(Object.values(at).map((m) => m.asTab?.name)).size === 1, 'every tab’s name at the same place in it')
            await t.shots('third-shown')
        },
    },
    {
        name: 'tabs-2-new-tab-at-the-end',
        tags: ['tabs-2'],
        async run(t) {
            const page = await threeTabs(t)
            t.step('the first tab shown, then "+"')
            await show(page, 0, 'test.md')
            await addOf(page, 0).click()
            const ws = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 4, 'a fourth tab')
            t.eq(ws.groups[0].tabs.map((tab) => [tab.path, tab.active]), [['test.md', false], ['example.ts', false], ['embeds.md', false], [null, true]], 'the new tab is the last, shown')
            const strip = await stripOf(page, 0)
            t.eq(strip.map((s) => (s.add ? '+' : s.shown ? `[${s.label}]` : s.label)).slice(0, 3), ['test.md', 'example.ts', 'embeds.md'], 'the strip: the three, then the new one')
            t.step('the same by key, from the second tab')
            await page.keyboard.press('Escape')
            await show(page, 0, 'example.ts')
            await focusPane(page, 0)
            await page.keyboard.press(KEYS.newTab)
            const ws2 = await wsWhen(page, (ws) => ws.groups[0].tabs.length === 5, 'a fifth tab')
            t.eq(ws2.groups[0].tabs.at(-1).active && ws2.groups[0].tabs.at(-1).path === null, true, 'the key’s new tab is the last too')
            await t.shots('new-at-end')
        },
    },

    // --------------------------------------------------------------------------
    // "[bug] When navigating between tabs, the clicked tab briefly shows the
    // previously activated tab's title."
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-no-flash-of-the-previous-title',
        tags: ['tabs-2'],
        async run(t) {
            const page = await threeTabs(t)
            for (const label of ['test.md', 'example.ts', 'embeds.md', 'test.md']) {
                t.step(`a click on ${label}: every frame drawn after it names ${label}`)
                // Each frame from the click on (the tab is shown on its click;
                // a frame between the button going down and the click still
                // rightly shows the tab before): what the shown field says.
                await page.evaluate((shown) => {
                    window.__fieldFrames = []
                    window.__sampling = false
                    document.addEventListener('click', () => {
                        window.__sampling = true
                        const sample = () => {
                            if (!window.__sampling) return
                            const panel = eval(shown)(0)
                            window.__fieldFrames.push(panel?.querySelector('.cm-toolbar-input')?.value ?? null)
                            requestAnimationFrame(sample)
                        }
                        requestAnimationFrame(sample)
                    }, { once: true, capture: true })
                }, SHOWN_PANEL)
                await show(page, 0, label)
                await idle(page)
                await frames(page)
                const seen = await page.evaluate(() => {
                    window.__sampling = false
                    return [...new Set(window.__fieldFrames)]
                })
                t.eq(seen, [label], `the field named only ${label} from the click on`)
            }
        },
    },

    // --------------------------------------------------------------------------
    // "[bug] Activating a tab seems to reload and re-render the entire tab";
    // caret, scroll and undo kept per tab.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-switch-keeps-the-tab',
        tags: ['tabs-2'],
        async run(t) {
            const page = await openTabs(t)
            await newTabWith(t, page, 0, 'embeds.md')
            await show(page, 0, 'test.md')
            await idle(page)
            t.step('marked: test.md’s note, a paragraph in it and its first code window')
            await page.evaluate(() => {
                window.__kept = {
                    editor: window.editor,
                    body: window.editor.view.dom,
                    paragraph: window.editor.view.dom.querySelector('p'),
                    code: window.editor.view.dom.querySelector('.cm-editor[data-fence]'),
                }
                window.editor.storage.testing.watchChrome()
                window.editor.storage.testing.chromeMutations(true)
                // The whole pane, not one toolbar: every element put in or
                // taken out of its head (every tab's bar) or of the pane
                // itself (its bodies), from here on.
                const pane = document.querySelector('.ezco-mde-workspace > .ezco-mde-pane')
                window.__paneChanges = []
                window.__paneWatch = new MutationObserver((records) => {
                    for (const r of records) for (const n of [...r.addedNodes, ...r.removedNodes]) if (n.nodeType === 1) window.__paneChanges.push(`${r.target === pane ? 'pane' : 'head'}: ${n.className}`)
                })
                window.__paneWatch.observe(pane.querySelector('.ezco-mde-pane-head'), { subtree: true, childList: true })
                window.__paneWatch.observe(pane, { childList: true })
            })
            await show(page, 0, 'embeds.md')
            await show(page, 0, 'test.md')
            await idle(page)
            const kept = await page.evaluate(() => {
                const k = window.__kept
                return {
                    sameEditor: window.editor === k.editor,
                    sameBody: window.editor.view.dom === k.body,
                    paragraph: k.paragraph.isConnected && window.editor.view.dom.contains(k.paragraph),
                    code: !!k.code && k.code.isConnected,
                    toolbar: window.editor.storage.testing.chromeMutations(true).toolbar,
                    pane: (window.__paneWatch.disconnect(), window.__paneChanges),
                }
            })
            t.log(JSON.stringify(kept))
            t.expect(kept.sameEditor && kept.sameBody, 'the tab’s editor is the one it had')
            t.expect(kept.paragraph, 'its paragraph is the same element (not drawn again)')
            t.expect(kept.code, 'its code window is the same element')
            t.eq([kept.toolbar.added, kept.toolbar.removed, kept.toolbar.rootReplaced], [0, 0, false], 'nothing put in or taken out of the strip by two switches')
            t.eq(kept.pane, [], 'nothing put in or taken out of the pane (its head, every bar, its bodies) by two switches')
        },
    },
    {
        name: 'tabs-2-caret-scroll-undo-per-tab',
        tags: ['tabs-2'],
        async run(t) {
            const page = await openTabs(t)
            await newTabWith(t, page, 0, 'embeds.md')
            await show(page, 0, 'test.md')
            await idle(page)
            t.step('in test.md: typed at the end of its first paragraph, then scrolled')
            await page.locator('.ezco-mde-pane-body:visible .ezco-mde-body p').first().click()
            await drawn(page)
            await page.keyboard.press('End')
            await page.keyboard.type(' alpha typed', { delay: 0 })
            await drawn(page)
            const caret = await page.evaluate(() => window.editor.state.selection.head)
            await page.locator('.ezco-mde-pane-body:visible').hover()
            await page.mouse.wheel(0, 900)
            await waitFor(page, () => page.evaluate((body) => eval(body)(0).scrollTop > 300, SHOWN_BODY), 5000, 'the note scrolled')
            await frames(page)
            const scrolled = await page.evaluate((body) => eval(body)(0).scrollTop, SHOWN_BODY)

            t.step('embeds.md shown, typed in')
            await show(page, 0, 'embeds.md')
            await page.locator('.ezco-mde-pane-body:visible .ezco-mde-body p').first().click()
            await drawn(page)
            await page.keyboard.press('End')
            await page.keyboard.type(' beta typed', { delay: 0 })
            await drawn(page)

            t.step('test.md again: its scroll, its caret, and Ctrl+Z undoes its typing')
            await show(page, 0, 'test.md')
            const back = await page.evaluate((body) => ({ scroll: eval(body)(0).scrollTop, head: window.editor.state.selection.head, text: window.editor.getText() }), SHOWN_BODY)
            t.expect(Math.abs(back.scroll - scrolled) <= 2, `the scroll kept (${scrolled} before, ${back.scroll} after)`)
            t.eq(back.head, caret, 'the caret kept')
            t.expect(back.text.includes('alpha typed'), 'the typing there')
            // Back into the note where the caret was (the press took the focus to the strip).
            await page.evaluate(() => window.editor.view.dom.focus())
            await drawn(page)
            await page.keyboard.press(KEYS.undo)
            await t.within(page, () => page.evaluate(() => !window.editor.getText().includes('alpha typed')), 3000, 'Ctrl+Z undoes test.md’s typing')
            t.expect(!(await page.evaluate(() => window.editor.getText().includes('beta typed'))), 'test.md never had embeds.md’s typing')
            await show(page, 0, 'embeds.md')
            t.expect(await page.evaluate(() => window.editor.getText().includes('beta typed')), 'embeds.md keeps its own typing')
            await t.shots('undone')
        },
    },

    // --------------------------------------------------------------------------
    // "[bug] The dirty state of a tab seems to be lost when another tab is
    // activated."
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-dirty-kept-across-switches',
        tags: ['tabs-2'],
        async run(t) {
            const page = await openTabs(t)
            await newTabWith(t, page, 0, 'embeds.md')
            await show(page, 0, 'test.md')
            t.step('autosave off (the palette), then typed in test.md')
            await page.locator('.ezco-mde-pane-body:visible .ezco-mde-body p').first().click()
            await drawn(page)
            await openPalette(page)
            await typeKeys(page, 'stop saving')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => /stop saving as you type/i.test(r.textContent))), 5000, 'the switch')
            await page.keyboard.press('Enter')
            await page.locator('.ezco-mde-pane-body:visible .ezco-mde-body p').first().click()
            await drawn(page)
            await page.keyboard.press('End')
            await page.keyboard.type(' unsaved here', { delay: 0 })
            await t.within(page, async () => (await stripOf(page, 0))?.find((s) => s.label === 'test.md')?.dirty, 3000, 'test.md’s dot')

            t.step('embeds.md shown: test.md’s tab still has its dot')
            await show(page, 0, 'embeds.md')
            await idle(page)
            const strip = await stripOf(page, 0)
            t.eq(strip.find((s) => s.label === 'test.md')?.dirty, true, 'test.md’s tab keeps its dot')
            t.eq((await wsOf(page)).groups[0].tabs.find((tab) => tab.path === 'test.md')?.dirty, true, 'the model says test.md is dirty')
            await t.shots('dirty-behind')

            t.step('back on test.md: still dirty, and Ctrl+S saves it')
            await show(page, 0, 'test.md')
            t.eq((await stripOf(page, 0)).find((s) => s.shown)?.dirty, true, 'the shown tab’s dot')
            await page.evaluate(() => window.editor.view.dom.focus())
            await page.keyboard.press(KEYS.save)
            await t.within(page, async () => (await stripOf(page, 0))?.find((s) => s.shown)?.dirty === false, 5000, 'saved: the dot gone')
        },
    },

    // --------------------------------------------------------------------------
    // "[enhancement] The dirty state indicator looks nice. Copy this into the
    // codeblock tabs."
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-code-window-dirty-dot',
        tags: ['tabs-2'],
        async run(t) {
            const page = await t.side('single', '')
            await fileOpen(page, 'test.md')
            await idle(page)
            const at = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].findIndex((f) => f.querySelector('.cm-toolbar-input')?.value.startsWith('example.ts')))
            t.expect(at >= 0, 'the example.ts window found')
            const fence = page.locator('.ezco-mde-body .cm-editor[data-fence]').nth(at)
            await fence.scrollIntoViewIfNeeded()
            t.step('typed in the example.ts window: its tab says unsaved until written')
            // Every change of the shown tab's close button's class, from here on.
            await page.evaluate(() => {
                const fence = [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].find((f) => f.querySelector('.cm-toolbar-input')?.value.startsWith('example.ts'))
                const close = fence.querySelector('.cm-toolbar-input-container > .cm-toolbar-tab-close')
                window.__dots = []
                new MutationObserver(() => window.__dots.push(close.classList.contains('cm-toolbar-tab-dirty'))).observe(close, { attributes: true, attributeFilter: ['class'] })
            })
            await fence.locator('.cm-content .cm-line').first().click()
            await page.keyboard.press('End')
            await page.keyboard.type(' // dotted', { delay: 0 })
            await idle(page)
            await frames(page)
            const dots = await page.evaluate(() => window.__dots)
            t.log('dot changes', JSON.stringify(dots))
            t.expect(dots.includes(true), 'the dot was shown while the edit was unsaved')
            t.eq(dots.at(-1), false, 'and gone once written')
            await t.shots('code-dot')
        },
    },

    // --------------------------------------------------------------------------
    // "[enhancement] In the pnpm dev demo, ... traffic lights go to the left
    // of any open tabs; resulting titlebar has a white background; theme
    // toggle retains its current position."
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-title-bar-with-the-tabs',
        tags: ['tabs-2'],
        async run(t) {
            const single = await t.side('single', '')
            await fileOpen(single, 'test.md')
            const toggleAlone = await single.evaluate(() => {
                const r = document.querySelector('.ezco-mde-app-menu-button').getBoundingClientRect()
                const w = document.querySelector('.mac-window').getBoundingClientRect()
                return { right: Math.round(w.right - r.right), top: Math.round(r.top - w.top), height: Math.round(r.height) }
            })
            // The menu's last line in the demo (mission 10, M5): what a
            // person reads, not a package's name.
            await single.locator('.ezco-mde-app-menu-button').click()
            // (Its last line: the host's line stands over it, mission 11 D.)
            const about = await single.locator('.ezco-mde-app-menu .ezco-mde-context-menu-note').last().textContent()
            t.expect(/^Markdown editor demo \d+\.\d+\.\d+$/.test(about ?? ''), `the menu's last line names the demo and its build (${about})`)
            await single.keyboard.press('Escape')
            await single.locator('.ezco-mde-app-menu').waitFor({ state: 'detached', timeout: 5000 })
            const page = await openTabs(t)
            await newTabWith(t, page, 0, 'example.ts')
            const bar = async () => page.evaluate(() => {
                const w = document.querySelector('.mac-window').getBoundingClientRect()
                const lights = document.querySelector('.mac-lights').getBoundingClientRect()
                const toggle = document.querySelector('.ezco-mde-app-menu-button').getBoundingClientRect()
                const panes = [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')]
                const heads = panes.map((p) => p.querySelector('.ezco-mde-pane-head'))
                const tabs = heads.map((h) => [...h.querySelectorAll('.cm-toolbar-panel')].find((p) => p.checkVisibility({ visibilityProperty: true }) > 0)?.querySelector('.cm-toolbar-strip').getBoundingClientRect())
                const firstTab = tabs[0]
                // The bar's surface where the lights stand and between the tabs.
                const surface = getComputedStyle(heads[0]).backgroundColor
                const titlebar = getComputedStyle(document.querySelector('.mac-titlebar')).backgroundColor
                const pageBg = getComputedStyle(document.querySelector('.mac-window')).backgroundColor
                const overlap = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
                return {
                    lightsBeforeTabs: lights.right <= firstTab.left - 4,
                    lightsOnTheTabsRow: overlap(lights, firstTab) > 0,
                    tabsAtTheTop: Math.round(firstTab.top - w.top) <= 12,
                    toggle: { right: Math.round(w.right - toggle.right), top: Math.round(toggle.top - w.top), height: Math.round(toggle.height) },
                    toggleClearOfTabs: tabs.every((r) => r.right <= toggle.left || overlap(r, toggle) <= 0),
                    surface, titlebar, pageBg,
                }
            })
            const one = await bar()
            t.log(JSON.stringify(one))
            t.expect(one.lightsBeforeTabs, 'the traffic lights stand left of the tabs')
            t.expect(one.lightsOnTheTabsRow, 'on the tabs’ row')
            t.expect(one.tabsAtTheTop, 'the tabs are the title bar (at the window’s top)')
            t.eq(one.surface, one.pageBg, 'the bar’s surface is the window’s (white in light)')
            t.expect(one.titlebar === 'rgba(0, 0, 0, 0)' || one.titlebar === one.pageBg, `no grey title bar over it (${one.titlebar})`)
            t.eq(one.toggle, centred(toggleAlone), 'the theme toggle where the single editor has it, on the row’s own centre line')
            t.expect(one.toggleClearOfTabs, 'the toggle clear of the tabs')
            await t.shots('title-bar')

            t.step('split right: the lights stay left of the left pane’s tabs, the toggle right of the right pane’s')
            await focusPane(page, 0)
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await page.keyboard.press('Escape')
            await frames(page)
            const two = await bar()
            t.log(JSON.stringify(two))
            t.expect(two.lightsBeforeTabs && two.lightsOnTheTabsRow, 'the lights left of the left pane’s tabs')
            t.eq(two.toggle, centred(toggleAlone), 'the toggle where it was')
            t.expect(two.toggleClearOfTabs, 'the toggle clear of the right pane’s tabs')
            await t.shots('title-bar-split')
        },
    },

    // --------------------------------------------------------------------------
    // From answer 2: a key that moves the focus between panes.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-key-moves-between-panes',
        tags: ['tabs-2'],
        async run(t) {
            const page = await openTabs(t)
            await page.locator('.ezco-mde-pane-body:visible .ezco-mde-body p').first().click()
            await drawn(page)
            const caret = await page.evaluate(() => window.editor.state.selection.head)
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the new pane’s field open')
            await chooseInField(page, 1, 'embeds.md')
            await wsWhen(page, (ws) => ws.groups[1].file === 'embeds.md', 'embeds.md on the right')
            await idle(page)
            const focus = () => page.evaluate(() => {
                const panes = [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')]
                const ws = window.editor.storage.testing.state().workspace
                return {
                    dom: panes.findIndex((p) => p.contains(document.activeElement)),
                    focused: ws.groups.findIndex((g) => g.id === ws.focused),
                    inNote: window.editor.view.hasFocus(),
                }
            })
            await t.within(page, async () => (await focus()).dom === 1, 3000, 'the focus in the right pane')

            t.step('the next pane: the left, its note focused, its caret where it was')
            await page.keyboard.press(KEYS.nextPane)
            await t.within(page, async () => { const f = await focus(); return f.dom === 0 && f.focused === 0 && f.inNote }, 3000, 'the left pane’s note focused')
            t.eq(await page.evaluate(() => window.editor.state.selection.head), caret, 'its caret kept')
            await t.shots('left')

            t.step('again: the right pane (round the end); the pane before, the left')
            await page.keyboard.press(KEYS.nextPane)
            await t.within(page, async () => { const f = await focus(); return f.dom === 1 && f.focused === 1 && f.inNote }, 3000, 'the right pane’s note focused')
            await page.keyboard.press(KEYS.previousPane)
            await t.within(page, async () => { const f = await focus(); return f.dom === 0 && f.focused === 0 }, 3000, 'the pane before: the left')

            t.step('typed after the key: into the left note')
            await page.keyboard.type('Z', { delay: 0 })
            await t.within(page, () => page.evaluate(() => window.editor.getText().includes('Z')), 3000, 'the key’s typing in the left pane')
        },
    },

    // --------------------------------------------------------------------------
    // From answer 2: the strip right to left.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-rtl-strip',
        tags: ['tabs-2'],
        // The page is set right-to-left by the scenario: no control in the
        // demo does it.
        async run(t) {
            const page = await threeTabs(t)
            await page.evaluate(() => { document.documentElement.dir = 'rtl' })
            await show(page, 0, 'example.ts')
            await page.mouse.move(5, 5)
            await frames(page)
            const g = await page.evaluate((shown) => {
                const panel = eval(shown)(0)
                const box = (el) => el.getBoundingClientRect()
                const field = box(panel.querySelector('.cm-toolbar-input-container'))
                const icon = box(panel.querySelector('.cm-toolbar-state-icon-container'))
                const tabs = [...panel.querySelectorAll('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')].map((tab) => ({ label: tab.querySelector('.cm-toolbar-tab-label').textContent, ...tab.getBoundingClientRect().toJSON() }))
                const add = box(panel.querySelector('.cm-toolbar-tab-add'))
                return {
                    iconInTab: icon.left >= field.left - 1 && icon.right <= field.right + 1,
                    iconAtStart: field.right - icon.right <= 3,
                    order: [...tabs.map((tab) => ({ label: tab.label, x: tab.right })), { label: '[field]', x: field.right }].sort((a, b) => b.x - a.x).map((tab) => tab.label),
                    addAtEnd: tabs.every((tab) => add.right <= tab.left + 1) && add.right <= field.left + 1,
                }
            }, SHOWN_PANEL)
            t.log(JSON.stringify(g))
            t.expect(g.iconInTab, 'the shown tab holds its icon')
            t.expect(g.iconAtStart, 'at its inline-start (right) end')
            t.eq(g.order, ['test.md', '[field]', 'embeds.md'], 'the tabs in order from the right')
            t.expect(g.addAtEnd, '"+" at the inline end (left of the last tab)')
            const geometry = await tabGeometry(page, 0)
            const values = Object.values(geometry)
            t.expect(new Set(values.map((m) => m.icon)).size === 1 && new Set(values.map((m) => m.name)).size === 1, `icons and names at one place in every tab, the shown one too (${JSON.stringify(geometry)})`)
            t.step('the dropdown hangs from the shown tab’s inline-start edge')
            await fieldOf(page, 0).click()
            await waitFor(page, () => fieldOpen(page, 0), 5000, 'the dropdown')
            const hangs = await page.evaluate((shown) => {
                const panel = eval(shown)(0)
                const tab = panel.querySelector('.cm-toolbar-input-container').getBoundingClientRect()
                const list = panel.querySelector('.cm-search-results').getBoundingClientRect()
                // (Under the row since mission 11's A6: the shown tab is a
                // box on the row's centre line, 4px of air under it, and
                // the list hangs 4px under the row's hairline; it hung
                // from a tab that stood on the row's floor.)
                return { tabRight: tab.right, listRight: list.right, below: list.top >= tab.bottom && list.top - tab.bottom <= 12 }
            }, SHOWN_PANEL)
            t.log(JSON.stringify(hangs))
            t.expect(Math.abs(hangs.tabRight - hangs.listRight) <= 2 && hangs.below, 'the list under the tab, flush with its right edge')
            await t.shots('rtl')
        },
    },

    // --------------------------------------------------------------------------
    // Critic cases (the stream's critique)
    // --------------------------------------------------------------------------
    {
        // A tab clicked in a strip that overflows stays under the pointer.
        // Each tab's editor has its own toolbar and so its own strip, each
        // with its own sideways scroll: a switch shows another strip, whose
        // scroll is wherever it was last left (0 for one never shown since
        // the strip outgrew the bar), so the strip jumps under the pointer
        // as if drawn again.
        name: 'tabs-2-critic-overflowing-strip-holds-still',
        tags: ['tabs-2'],
        async run(t) {
            const page = await openTabs(t)
            await page.evaluate(async () => {
                const fs = window.editor.storage.persistence.options.fs
                for (let n = 1; n <= 14; n++) await fs.writeFile(`strip-${n}.md`, `# Strip ${n}\n\nA note for the strip.\n`)
            })
            // Fourteen: the tabs shrink before the strip scrolls (m8 C6),
            // and nine now fit at their floors.
            for (let n = 1; n <= 14; n++) await newTabWith(t, page, 0, `strip-${n}.md`)
            // At the strip's very end (its scroll at its limit, where the
            // strip settles after the last tab opened): the tab clicked is
            // the last shrunk one wholly in view, the one nearest the end
            // (m92 H9: a tab there turns into the field, which is wider
            // than the tab was, and the strip, at its limit, moved under
            // the pointer). The strip settled first (it keeps its field in
            // view a moment after each change).
            let last = null
            await waitFor(page, async () => {
                const now = await page.evaluate((shown) => { const s = eval(shown)(0).querySelector('.cm-toolbar-strip'); return `${s.scrollLeft} ${s.scrollWidth}` }, SHOWN_PANEL)
                const same = now === last
                last = now
                // A few frames between looks: longer than its 80 ms second look.
                for (let i = 0; i < 6; i++) await frames(page)
                return same
            }, 10000, 'the strip still')
            await page.mouse.move(5, 5)
            await frames(page)
            // Every shrunk tab wholly in view, from the end, each clicked
            // with the strip at its very end again.
            const look = (name) => page.evaluate(([shown, name]) => {
                const panel = eval(shown)(0)
                const strip = panel.querySelector('.cm-toolbar-strip')
                const s = strip.getBoundingClientRect()
                const tabs = [...panel.querySelectorAll('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')]
                const label = (b) => (b.querySelector('.cm-toolbar-tab-label')?.textContent ?? b.textContent).trim()
                const whole = tabs.filter((b) => { const r = b.getBoundingClientRect(); return r.left >= s.left - 0.5 && r.right <= s.right + 0.5 })
                const tab = name ? tabs.find((b) => label(b) === name) : null
                const atLimit = Math.abs(strip.scrollLeft - (strip.scrollWidth - strip.clientWidth)) <= 1
                return { overflows: strip.scrollWidth > strip.clientWidth, atLimit, scroll: strip.scrollLeft, names: whole.map(label).reverse(), left: tab?.getBoundingClientRect().left ?? null }
            }, [SHOWN_PANEL, name])
            const toEnd = async () => {
                await page.evaluate((shown) => { const s = eval(shown)(0).querySelector('.cm-toolbar-strip'); s.scrollLeft = s.scrollWidth }, SHOWN_PANEL)
                for (let i = 0; i < 12; i++) await frames(page)
            }
            const first = await look(null)
            t.log('in view at the end', JSON.stringify(first))
            t.expect(first.overflows && first.atLimit && first.names.length > 2, 'the strip overflows, scrolled to its very end, shrunk tabs in view')
            const moved = []
            const clicked = []
            for (const name of first.names) {
                await toEnd()
                const before = await look(name)
                if (!before.atLimit || before.left === null) continue
                clicked.push(name)
                await tabOf(page, 0, name).click()
                await wsWhen(page, (ws) => ws.groups[0].file === name, `${name} shown`)
                // After the strip's own second look (80 ms), where it keeps
                // the field in view.
                for (let i = 0; i < 12; i++) await frames(page)
                const after = await page.evaluate((shown) => {
                    const panel = eval(shown)(0)
                    return { scroll: panel.querySelector('.cm-toolbar-strip').scrollLeft, left: panel.querySelector('.cm-toolbar-input-container').getBoundingClientRect().left }
                }, SHOWN_PANEL)
                t.log(name, JSON.stringify({ before, after }))
                if (Math.abs(after.left - before.left) > 3) moved.push(`${name}: ${Math.round(before.left)}px, now ${Math.round(after.left)}px (scroll ${before.scroll} then ${after.scroll})`)
            }
            // m104 H8: the loop skips a tab not in view or a strip not at its
            // limit; it must not pass on nothing.
            t.expect(clicked.length >= first.names.length - 1, `tabs clicked at the very end: ${clicked.length} of ${first.names.length} (${clicked.join(', ')})`)
            t.eq(moved, [], 'each clicked tab stays where it was, the strip at its very end')
            await t.shots('strip-after-click')
        },
    },
    {
        // A tab hidden with its slash menu open takes the menu with it. The
        // menus are the page's (on <body>), not the tab body's, so hiding a
        // tab's body leaves its menu drawn over the tab shown next, and a
        // press on a row edits the hidden note.
        name: 'tabs-2-critic-hidden-tab-leaves-no-menu',
        tags: ['tabs-2'],
        async run(t) {
            const page = await openTabs(t)
            await newTabWith(t, page, 0, 'embeds.md')
            await show(page, 0, 'test.md')
            await page.locator('.ezco-mde-pane-body:visible .ezco-mde-body p').first().click()
            await drawn(page)
            await page.keyboard.press('End')
            await page.keyboard.press('Enter')
            await page.keyboard.type('/', { delay: 0 })
            await menuShown(page)
            const hiddenText = () => page.evaluate(() => window.workspace.panes()[0].editors()[0].storage.markdown.getMarkdown())
            const before = await hiddenText()
            t.step('the next tab by key: test.md hidden')
            await page.keyboard.press('Control+Alt+Period')
            await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md', 'embeds.md shown')
            await frames(page)
            const menu = page.locator('.ezco-mde-slash-menu [aria-selected="true"]').filter({ visible: true })
            const left = await menu.count()
            await t.shots('after-switch')
            t.eq(left, 0, 'no menu of the hidden tab drawn over the shown one')
            if (left) {
                await menu.first().click()
                await frames(page)
            }
            const after = await hiddenText()
            t.expect(after === before, `the hidden note unchanged (${before.length} characters, then ${after.length})`)
        },
    },
]

// ==============================================================================
// The acceptance pass (2026-11-06): the items as the maintainer tries them
// ==============================================================================
//
// Written by the stream's one acceptance pass, without the stream's code:
// each item done as a person does it (clicks, keys, the theme toggle), and
// at most three neighbouring things a person would try next. The pane's
// strip is compared with a code window's strip in the same note, since
// several items ask for the two to be one.

/** In the page: the first code window drawn in the shown note of pane 0
 *  (a group's hidden fences are not drawn). */
const FIRST_FENCE = `() => [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[0].querySelectorAll('.ezco-mde-pane-body .ezco-mde-body .cm-editor[data-fence]')].find((f) => f.checkVisibility({ visibilityProperty: true }) > 0) ?? null`

/** The theme chosen from the app's menu: `Dark` or `Light`. */
async function theme(page, which) {
    await chooseTheme(page, which)
    await frames(page)
}

scenarios.push(
    // --------------------------------------------------------------------------
    // Item 2: "Doesn't seem like this copied/reused cm-toolbar-tabbed quite
    // right": the pane's strip against a code window's in the same note,
    // part by part, light and dark, at rest and under the pointer.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-strip-as-a-code-window',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await threeTabs(t)
            await show(page, 0, 'test.md')
            await idle(page)
            t.step('a second tab in the note’s first code window, by its "+"')
            const fence = page.locator('.ezco-mde-pane-body:visible .ezco-mde-body .cm-editor[data-fence]:visible').first()
            await fence.scrollIntoViewIfNeeded()
            await fence.locator('.cm-toolbar-tab-add').click()
            await t.within(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]')), 5000, 'the code window’s new field focused')
            await typeKeys(page, 'example.ts')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-editor[data-fence] .cm-search-result-label')].some((r) => r.textContent.includes('example.ts'))), 5000, 'a row for example.ts')
            await page.keyboard.press('Enter')
            await idle(page)
            await waitFor(page, () => page.evaluate((f) => eval(f)()?.querySelectorAll('.cm-toolbar-tab:not(.cm-toolbar-tab-add)').length >= 1, FIRST_FENCE), 5000, 'the window has a tab beside its field')
            await page.mouse.move(5, 5)
            await frames(page)

            // The parts of a strip, as drawn: a tab not shown, its icon,
            // name and ×, the shown tab (the field's container), "+".
            const look = (hover) => page.evaluate(([shown, hover, firstFence]) => {
                const css = (el, props) => {
                    if (!el) return null
                    const s = getComputedStyle(el)
                    const out = {}
                    for (const p of props) out[p] = s[p]
                    out.h = Math.round(el.getBoundingClientRect().height * 2) / 2
                    return out
                }
                const BOX = ['borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderBottomWidth', 'borderLeftWidth', 'borderRadius', 'paddingTop', 'paddingLeft', 'paddingRight', 'backgroundColor', 'color', 'fontSize', 'fontFamily', 'fontWeight', 'boxShadow', 'opacity']
                const parts = (root) => {
                    const tab = root.querySelector('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')
                    const field = root.querySelector('.cm-toolbar-input-container')
                    return {
                        tab: css(tab, BOX),
                        tabLabel: css(tab?.querySelector('.cm-toolbar-tab-label'), ['color', 'fontSize', 'fontFamily', 'fontWeight', 'letterSpacing']),
                        tabClose: css(tab?.querySelector('.cm-toolbar-tab-close'), ['color', 'fontSize', 'opacity', 'width', 'visibility']),
                        field: css(field, BOX),
                        input: css(root.querySelector('.cm-toolbar-input'), ['color', 'fontSize', 'fontFamily', 'fontWeight', 'backgroundColor', 'borderTopWidth']),
                        add: css(root.querySelector('.cm-toolbar-tab-add'), BOX),
                        bar: css(root.querySelector('.cm-toolbar-strip') ?? root, ['backgroundColor', 'borderBottomWidth', 'borderBottomColor']),
                    }
                }
                const pane = eval(shown)(0)
                const fence = eval(firstFence)()
                return { pane: parts(pane), fence: parts(fence) }
            }, [SHOWN_PANEL, hover, FIRST_FENCE])

            for (const mode of ['Light', 'Dark']) {
                t.step(`${mode}: each part of the pane’s strip as the code window’s`)
                await theme(page, mode)
                await page.mouse.move(5, 5)
                await frames(page)
                const l = await look(false)
                for (const part of Object.keys(l.pane)) {
                    const a = l.pane[part], b = l.fence[part]
                    if (!a || !b) { t.expect(false, `${mode}: ${part} present in both (pane ${!!a}, fence ${!!b})`); continue }
                    // Shape and size are asserted; the ink and surfaces are
                    // the editor's chrome against the code theme's (the
                    // editor restyles codeblock on purpose): logged only.
                    const SHAPE = ['borderTopWidth', 'borderTopStyle', 'borderBottomWidth', 'borderLeftWidth', 'borderRadius', 'paddingTop', 'paddingLeft', 'paddingRight', 'h', 'width', 'visibility', 'opacity', 'boxShadow']
                    const differ = Object.keys(a).filter((k) => a[k] !== b[k] && part !== 'bar' && (SHAPE.includes(k) || (k === 'fontSize' && part !== 'field')))
                    const inks = Object.keys(a).filter((k) => a[k] !== b[k] && !differ.includes(k))
                    if (inks.length) t.log(mode, part, 'ink (not asserted):', inks.map((k) => `${k}: pane ${a[k]} / fence ${b[k]}`).join('; '))
                    t.log(mode, part, differ.length ? differ.map((k) => `${k}: pane ${a[k]} / fence ${b[k]}`).join('; ') : 'same')
                    // The bar's surface is the pane's own (the title bar):
                    // logged, not asserted. The rest: one look.
                    // Mission 11 (A6): a pane's tabs are boxes on the row's
                    // centre line with equal air over and under them; a
                    // code window's still stand on its bar's floor, the
                    // shown one joined to the code. What differs for that
                    // is said here, and nothing else may.
                    const CENTRED = {
                        tab: ['borderBottomWidth: 1px vs 0px', 'borderRadius: 6px vs 7px 7px 0px 0px', 'h: 26 vs 28'],
                        tabLabel: ['h: 17 vs 18'],
                        field: ['borderBottomWidth: 1px vs 0px', 'borderRadius: 6px vs 7px 7px 0px 0px', 'h: 26 vs 31'],
                        input: ['h: 24 vs 30'],
                        add: ['h: 22 vs 28'],
                    }
                    if (part !== 'bar') t.eq(differ.map((k) => `${k}: ${a[k]} vs ${b[k]}`), CENTRED[part] ?? [], `${mode}: the pane’s ${part} as the code window’s, but for standing on the centre line`)
                }
                await t.shots(`${mode.toLowerCase()}-at-rest`)

                // Neighbour: under the pointer, the "+" and a tab look the same.
                t.step(`${mode}: "+" and a tab under the pointer`)
                for (const which of ['.cm-toolbar-tab-add', '.cm-toolbar-tab:not(.cm-toolbar-tab-add)']) {
                    const hovered = {}
                    await pane(page, 0).locator(`.ezco-mde-pane-head .cm-toolbar-panel:visible ${which}`).first().hover()
                    await frames(page)
                    hovered.pane = await page.evaluate(([shown, which]) => { const s = getComputedStyle(eval(shown)(0).querySelector(which)); return [s.backgroundColor, s.color, s.borderTopWidth, s.borderTopStyle] }, [SHOWN_PANEL, which])
                    await fence.locator(which).first().hover()
                    await frames(page)
                    hovered.fence = await page.evaluate(([which, f]) => { const s = getComputedStyle(eval(f)().querySelector(which)); return [s.backgroundColor, s.color, s.borderTopWidth, s.borderTopStyle] }, [which, FIRST_FENCE])
                    t.log(mode, which, 'hovered', JSON.stringify(hovered))
                    t.eq(hovered.pane.slice(2), hovered.fence.slice(2), `${mode}: ${which}’s border under the pointer as the code window’s`)
                    t.eq(hovered.pane[2], which === '.cm-toolbar-tab-add' ? '0px' : hovered.pane[2], `${mode}: no border on "+" under the pointer`)
                    if (which === '.cm-toolbar-tab-add') await t.shots(`${mode.toLowerCase()}-fence-add-hovered`)
                }
                await page.mouse.move(5, 5)
            }
        },
    },

    // --------------------------------------------------------------------------
    // Item 2, the second clause: a tab's icon and name do not move as it is
    // shown, for every tab and whatever file it has; and the strip itself
    // holds still as the shown tab changes (each tab measured from the
    // window's edge, in each of the three states).
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-tabs-hold-still-as-shown',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await threeTabs(t)
            // Every tab's icon end and name start, from the window's left
            // edge, as drawn (the shown one: its field's text start).
            const where = () => page.evaluate((shown) => {
                const panel = eval(shown)(0)
                const textBox = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect() }
                const out = {}
                for (const tab of panel.querySelectorAll('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')) {
                    out[tab.querySelector('.cm-toolbar-tab-label').textContent] = { icon: Math.round(textBox(tab.querySelector('.cm-toolbar-tab-icon')).right), name: Math.round(textBox(tab.querySelector('.cm-toolbar-tab-label')).left), left: Math.round(tab.getBoundingClientRect().left), right: Math.round(tab.getBoundingClientRect().right) }
                }
                const input = panel.querySelector('.cm-toolbar-input')
                const s = getComputedStyle(input)
                const c = panel.querySelector('.cm-toolbar-input-container').getBoundingClientRect()
                out[input.value] = { icon: Math.round(textBox(panel.querySelector('.cm-toolbar-state-icon')).right), name: Math.round(input.getBoundingClientRect().left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth)), left: Math.round(c.left), right: Math.round(c.right), shown: true }
                out['+'] = { left: Math.round(panel.querySelector('.cm-toolbar-tab-add').getBoundingClientRect().left) }
                return out
            }, SHOWN_PANEL)
            const states = {}
            for (const label of ['test.md', 'example.ts', 'embeds.md']) {
                await show(page, 0, label)
                await page.mouse.move(5, 5)
                await frames(page)
                states[label] = await where()
                t.log(`${label} shown:`, JSON.stringify(states[label]))
                await t.shots(`${label}-shown`)
            }
            for (const tab of ['test.md', 'example.ts', 'embeds.md', '+']) {
                for (const k of ['icon', 'name', 'left', 'right']) {
                    const seen = [...new Set(Object.values(states).map((st) => st[tab]?.[k]).filter((v) => v !== undefined))]
                    t.expect(seen.length <= 1 || Math.max(...seen) - Math.min(...seen) <= 1, `${tab}’s ${k} the same whichever tab is shown (${seen.join(', ')})`)
                }
            }
        },
    },

    // --------------------------------------------------------------------------
    // Item 2, the third clause: new tabs at the end of the list.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-new-tabs-at-the-end',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await threeTabs(t)
            const order = async (i = 0) => (await wsOf(page)).groups[i].tabs.map((tab) => tab.path ?? '(empty)')
            t.step('the first tab shown, "+" clicked, a file chosen')
            await show(page, 0, 'test.md')
            await addOf(page, 0).click()
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new tab’s field open')
            await chooseInField(page, 0, 'sharing.md')
            await wsWhen(page, (ws) => ws.groups[0].file === 'sharing.md', 'sharing.md in the new tab')
            t.eq(await order(), ['test.md', 'example.ts', 'embeds.md', 'sharing.md'], 'the new tab is the last')
            t.eq((await stripOf(page, 0)).filter((x) => !x.add).map((x) => x.label), ['test.md', 'example.ts', 'embeds.md', 'sharing.md'], 'and drawn last')
            await t.shots('plus-from-first')

            // Neighbour: ⌘/Ctrl+Enter on a row of the field's dropdown, from
            // the first tab (the README's "opens it in a new tab").
            t.step('neighbour: Ctrl+Enter on a row, from the first tab')
            await show(page, 0, 'test.md')
            await fieldOf(page, 0).click()
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the field’s dropdown')
            // A press puts the caret in the name (the field is not selected
            // whole): the name selected first, as a person would.
            await page.keyboard.press('Control+A')
            await typeKeys(page, 'scratch')
            await waitFor(page, async () => (await rowsOf(page, 0)).some((r) => r.includes('scratch')), 5000, 'a row for scratch')
            await page.keyboard.press('Control+Enter')
            await t.within(page, async () => (await order()).length === 5, 5000, 'a fifth tab')
            const five = await order()
            t.log(JSON.stringify(five))
            t.eq(five.slice(0, 4), ['test.md', 'example.ts', 'embeds.md', 'sharing.md'], 'the four kept in their order')
            t.expect(/scratch/.test(five[4] ?? ''), `the scratch tab last (${five[4]})`)
            await t.shots('ctrl-enter-from-first')

            // Neighbour: the right pane of a split, from its first tab.
            t.step('neighbour: in a split’s right pane, by key from its first tab')
            await page.keyboard.press('Escape')
            await focusPane(page, 0)
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right pane’s field')
            await chooseInField(page, 1, 'test.md')
            await wsWhen(page, (ws) => ws.groups[1].file === 'test.md', 'test.md on the right')
            await newTabWith(t, page, 1, 'embeds.md')
            await show(page, 1, 'test.md')
            await focusPane(page, 1)
            await newTabWith(t, page, 1, 'sharing.md')
            t.eq(await order(1), ['test.md', 'embeds.md', 'sharing.md'], 'the right pane’s new tab last')
            await t.shots('split-right-pane')
        },
    },

    // --------------------------------------------------------------------------
    // Item 3: "the clicked tab briefly shows the previously activated tab's
    // title/input text". Every frame from the press on, sampled: the shown
    // field's text, every visible field in the pane's head, and the visible
    // note bodies.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-no-flash-of-the-last-title',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await threeTabs(t)
            const arm = (event) => page.evaluate(([event]) => {
                window.__acc = []
                window.__accOn = false
                document.addEventListener(event, () => {
                    window.__accOn = true
                    const sample = () => {
                        if (!window.__accOn) return
                        const p = document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[0]
                        const fields = [...p.querySelectorAll('.ezco-mde-pane-head .cm-toolbar-input')].filter((i) => i.checkVisibility({ visibilityProperty: true }) > 0).map((i) => i.value)
                        const bodies = [...p.querySelectorAll('.ezco-mde-pane-body')].filter((b) => b.checkVisibility({ visibilityProperty: true }) > 0).length
                        window.__acc.push(`${fields.join('|')} bodies=${bodies}`)
                        requestAnimationFrame(sample)
                    }
                    // Painted frames only: the first after the event.
                    requestAnimationFrame(sample)
                }, { once: true, capture: true })
            }, [event])
            const read = () => page.evaluate(() => { window.__accOn = false; return [...new Set(window.__acc)] })

            for (const label of ['test.md', 'embeds.md', 'example.ts']) {
                t.step(`a click on ${label}`)
                await arm('pointerup')
                await show(page, 0, label)
                await idle(page)
                await frames(page)
                const seen = await read()
                t.eq(seen, [`${label} bodies=1`], `from the click on: only ${label}, one body`)
            }

            // Neighbour: the next tab by key (Ctrl+Alt+.).
            t.step('neighbour: the next tab by key')
            await focusPane(page, 0)
            await arm('keydown')
            await page.keyboard.press('Control+Alt+Period')
            await wsWhen(page, (ws) => ws.groups[0].file === 'embeds.md', 'embeds.md shown (the next after example.ts)')
            await idle(page)
            await frames(page)
            const byKey = await read()
            t.expect(byKey.at(-1) === 'embeds.md bodies=1' && !byKey.slice(byKey.indexOf('embeds.md bodies=1')).includes('example.ts bodies=1') && byKey.every((x) => /^(example\.ts|embeds\.md) bodies=1$/.test(x)), `by key: example.ts, then only embeds.md (${JSON.stringify(byKey)})`)

            // Neighbour: the shown tab closed by key: the one shown next
            // never names the closed one once it is shown.
            t.step('neighbour: the shown tab closed by key')
            await focusPane(page, 0)
            await arm('keydown')
            await page.keyboard.press('Control+Alt+KeyW')
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'two tabs left')
            await idle(page)
            await frames(page)
            const closed = await read()
            const next = (await wsOf(page)).groups[0].file
            t.log('after the close', next, JSON.stringify(closed))
            const after = closed.slice(closed.findIndex((x) => !x.startsWith('embeds.md')))
            t.expect(after.every((x) => x === `${next} bodies=1`), `after the close: only ${next} (${JSON.stringify(closed)})`)
            await t.shots('after-close')

            // Neighbour: a tab opened by Ctrl+Enter from the field (its editor
            // perhaps made only when it is first shown), then clicked.
            t.step('neighbour: a tab opened by Ctrl+Enter, then clicked')
            await fieldOf(page, 0).click()
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the dropdown')
            await page.keyboard.press('Control+A')
            await typeKeys(page, 'sharing.md')
            await waitFor(page, async () => (await rowsOf(page, 0)).some((r) => r.includes('sharing.md')), 5000, 'a row for sharing.md')
            await page.keyboard.press('Control+Enter')
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 3, 'a third tab')
            await page.keyboard.press('Escape')
            await idle(page)
            const ws = await wsOf(page)
            t.log('after Ctrl+Enter', JSON.stringify(ws.groups[0].tabs.map((tab) => [tab.path, tab.active])))
            if (ws.groups[0].file !== 'sharing.md') {
                await arm('pointerup')
                await show(page, 0, 'sharing.md')
                await idle(page)
                await frames(page)
                const first = await read()
                t.eq(first, ['sharing.md bodies=1'], 'a tab shown for the first time: only its own name, one body')
            } else {
                t.log('Ctrl+Enter showed the new tab at once')
                const back = ws.groups[0].tabs.find((tab) => !tab.active).path
                await arm('pointerup')
                await show(page, 0, back)
                await idle(page)
                await frames(page)
                t.eq(await read(), [`${back} bodies=1`], `back on ${back}: only its own name`)
            }
        },
    },

    // --------------------------------------------------------------------------
    // Item 4: "Activating a tab seems to reload and re-render the entire tab
    // each time". What a person left in a tab: a code window's second tab
    // shown, the note scrolled to it; a player loaded; a code file's caret.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-a-tab-is-kept',
        tags: ['tabs-2-accept'],
        open: 'a note’s code window is drawn again over a tab round trip (m5-acceptance.md, tabs-2, 2)',
        async run(t) {
            const page = await threeTabs(t)
            await show(page, 0, 'test.md')
            await idle(page)
            t.step('test.md: its first code window given a second tab, shown; the note scrolled there')
            const fence = page.locator('.ezco-mde-pane-body:visible .ezco-mde-body .cm-editor[data-fence]:visible').first()
            await fence.scrollIntoViewIfNeeded()
            await fence.locator('.cm-toolbar-tab-add').click()
            await t.within(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]')), 5000, 'the code window’s new field focused')
            await typeKeys(page, 'example.ts')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-editor[data-fence] .cm-search-result-label')].some((r) => r.textContent.includes('example.ts'))), 5000, 'a row for example.ts')
            await page.keyboard.press('Enter')
            await idle(page)
            const mark = await page.evaluate(([body, f]) => {
                const fence = eval(f)()
                window.__accKept = { fence, field: fence.querySelector('.cm-toolbar-input').value, p: eval(body)(0).querySelector('.ezco-mde-body p') }
                return { field: window.__accKept.field, scroll: eval(body)(0).scrollTop }
            }, [SHOWN_BODY, FIRST_FENCE])
            t.log(JSON.stringify(mark))
            await t.shots('test-left')
            await idle(page)
            await frames(page)
            // The window is drawn again once after its new tab's file is in
            // (before any switch): marked again here, at rest.
            t.log('before leaving, the same window:', await page.evaluate((f) => eval(f)() === window.__accKept.fence, FIRST_FENCE))
            await page.evaluate(([body, f]) => { window.__accKept.fence = eval(f)(); window.__accKept.p = eval(body)(0).querySelector('.ezco-mde-body p') }, [SHOWN_BODY, FIRST_FENCE])
            // A control: at rest, untouched, is the window still the same
            // element a moment later (idle, two frames)?
            await idle(page)
            await frames(page)
            const control = await page.evaluate((f) => eval(f)() === window.__accKept.fence, FIRST_FENCE)
            t.log('control, at rest:', control)
            await page.evaluate(([body, f]) => {
                window.__accKept.fence = eval(f)()
                window.__accRemoved = 0
                new MutationObserver((rs) => { for (const r of rs) for (const n of r.removedNodes) if (n.nodeType === 1 && (n.matches?.('.cm-editor') || n.querySelector?.('.cm-editor'))) window.__accRemoved += 1 }).observe(eval(body)(0), { subtree: true, childList: true })
            }, [SHOWN_BODY, FIRST_FENCE])

            t.step('embeds.md: a player loaded by a press on its card')
            await show(page, 0, 'embeds.md')
            await idle(page)
            const card = pane(page, 0).locator('.ezco-mde-pane-body:visible [role="button"]:visible, .ezco-mde-pane-body:visible button[aria-label*="Play" i]:visible').first()
            const hasCard = (await card.count()) > 0
            if (hasCard) {
                await card.scrollIntoViewIfNeeded()
                await card.click()
                await t.within(page, () => page.evaluate((body) => !!eval(body)(0).querySelector('iframe'), SHOWN_BODY), 5000, 'a player’s frame')
                await page.evaluate((body) => {
                    const frame = eval(body)(0).querySelector('iframe')
                    window.__accFrame = { frame, loads: 0 }
                    frame.addEventListener('load', () => { window.__accFrame.loads += 1 })
                }, SHOWN_BODY)
            } else t.log('no card found in embeds.md')
            await t.shots('player')

            t.step('example.ts: the caret put on line 5')
            await show(page, 0, 'example.ts')
            await idle(page)
            const code = pane(page, 0).locator('.ezco-mde-pane-body:visible .cm-content:visible').first()
            await code.locator('.cm-line').nth(4).click()
            await page.keyboard.press('End')
            await drawn(page)
            // The code view's own selection (its view found from its
            // content element), read, not acted on.
            const CODE_HEAD = `(body) => { const c = eval(body)(0).querySelector('.cm-content'); const v = c?.cmView?.rootView?.view ?? c?.cmView?.view ?? c?.cmTile?.view; return v ? v.state.selection.main.head : null }`
            const codeCaret = await page.evaluate(([f, body]) => eval(f)(body), [CODE_HEAD, SHOWN_BODY])
            const codeScroll = await page.evaluate((body) => eval(body)(0).querySelector('.cm-scroller')?.scrollTop ?? null, SHOWN_BODY)

            t.step('back on test.md: the window’s tab, the scroll, the same elements')
            await show(page, 0, 'test.md')
            await idle(page)
            const back = await page.evaluate(([body, f]) => {
                const fence = eval(f)()
                return { field: fence?.querySelector('.cm-toolbar-input').value, same: fence === window.__accKept.fence, p: window.__accKept.p.isConnected, scroll: eval(body)(0).scrollTop, codeWindowsTakenOut: window.__accRemoved }
            }, [SHOWN_BODY, FIRST_FENCE])
            t.log(JSON.stringify(back))
            t.eq(back.field, mark.field, 'the code window still shows the tab it was left on')
            t.expect(back.same && back.p, 'the same code window and paragraph elements (not drawn again)')
            t.expect(Math.abs(back.scroll - mark.scroll) <= 2, `the scroll kept (${mark.scroll}, then ${back.scroll})`)
            await t.shots('test-back')

            if (hasCard) {
                t.step('neighbour: back on embeds.md, the player still loaded, not loaded again')
                await show(page, 0, 'embeds.md')
                await idle(page)
                const player = await page.evaluate((body) => ({ same: eval(body)(0).querySelector('iframe') === window.__accFrame.frame, loads: window.__accFrame.loads }), SHOWN_BODY)
                t.log(JSON.stringify(player))
                t.expect(player.same, 'the same player frame')
                t.eq(player.loads, 0, 'the frame not loaded again')
                await t.shots('player-back')
            }

            t.step('neighbour: back on example.ts, its caret where it was')
            await show(page, 0, 'example.ts')
            await idle(page)
            const caretBack = await page.evaluate(([f, body]) => eval(f)(body), [CODE_HEAD, SHOWN_BODY])
            t.log('code caret', codeCaret, caretBack, 'scroll', codeScroll)
            t.expect(codeCaret !== null && caretBack === codeCaret, `the code file’s caret kept (${codeCaret}, then ${caretBack})`)
        },
    },

    // --------------------------------------------------------------------------
    // Item 5: "The dirty state of a tab seems to be lost when another tab is
    // activated." Autosave off, so the edits stay unsaved.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-dirty-kept',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await threeTabs(t)
            await show(page, 0, 'test.md')
            await focusPane(page, 0)
            t.step('autosave off; typed in test.md')
            await openPalette(page)
            await typeKeys(page, 'stop saving')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => /stop saving as you type/i.test(r.textContent))), 5000, 'the switch')
            await page.keyboard.press('Enter')
            await focusPane(page, 0)
            await page.keyboard.press('End')
            await page.keyboard.type(' unsaved accept', { delay: 0 })
            await idle(page)
            const dots = async () => Object.fromEntries((await stripOf(page, 0)).filter((x) => !x.add).map((x) => [x.label, x.dirty]))
            t.eq(await dots(), { 'test.md': true, 'example.ts': false, 'embeds.md': false }, 'test.md dotted')

            t.step('example.ts shown and typed in: both dotted')
            await show(page, 0, 'example.ts')
            await pane(page, 0).locator('.ezco-mde-pane-body:visible .cm-content:visible .cm-line').first().click()
            await page.keyboard.press('End')
            await page.keyboard.type(' // unsaved', { delay: 0 })
            await idle(page)
            t.eq(await dots(), { 'test.md': true, 'example.ts': true, 'embeds.md': false }, 'test.md and example.ts dotted')

            t.step('embeds.md shown: both keep their dots')
            await show(page, 0, 'embeds.md')
            await idle(page)
            t.eq(await dots(), { 'test.md': true, 'example.ts': true, 'embeds.md': false }, 'after a switch: the two still dotted')
            await t.shots('two-dirty-behind')
            await theme(page, 'Dark')
            await page.mouse.move(5, 5)
            await t.shots('two-dirty-behind-dark')
            await theme(page, 'Light')

            // Neighbour: Ctrl+S in one saves that one alone.
            t.step('neighbour: Ctrl+S on test.md saves it alone')
            await show(page, 0, 'test.md')
            await focusPane(page, 0)
            await page.keyboard.press(KEYS.save)
            await idle(page)
            await t.within(page, async () => (await dots())['test.md'] === false, 5000, 'test.md’s dot gone')
            t.eq((await dots())['example.ts'], true, 'example.ts still dotted')

            // Neighbour: the dirty tab's × (its dot): closing it writes or asks.
            t.step('neighbour: example.ts closed by its tab’s ×; opened again, the edit is there')
            const close = tabOf(page, 0, 'example.ts').locator('.cm-toolbar-tab-close')
            await close.hover()
            await frames(page)
            await t.shots('dirty-close-hovered')
            await close.click()
            await wsWhen(page, (ws) => ws.groups[0].tabs.length === 2, 'two tabs')
            await idle(page)
            await newTabWith(t, page, 0, 'example.ts')
            const text = await page.evaluate((body) => eval(body)(0).querySelector('.cm-content')?.textContent ?? '', SHOWN_BODY)
            t.expect(text.includes('// unsaved'), 'the closed tab’s edit was kept (written)')

            // Neighbour: the dot of a pane not focused, while typing in another.
            t.step('neighbour: a split; typing on the right; the left pane’s dot stays')
            await show(page, 0, 'test.md')
            await focusPane(page, 0)
            await page.keyboard.press('End')
            await page.keyboard.type(' again', { delay: 0 })
            await idle(page)
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await t.within(page, () => fieldOpen(page, 1), 5000, 'the right field')
            await chooseInField(page, 1, 'embeds.md')
            await wsWhen(page, (ws) => ws.groups[1].file === 'embeds.md', 'embeds.md on the right')
            await focusPane(page, 1)
            await page.keyboard.press('End')
            await page.keyboard.type(' right', { delay: 0 })
            await idle(page)
            const left = (await stripOf(page, 0)).find((x) => x.label === 'test.md')
            t.eq(left?.dirty, true, 'the left pane’s test.md still dotted')
            await t.shots('split-dots')
        },
    },

    // --------------------------------------------------------------------------
    // Item 6: the dirty dot in a code window's tabs, looking as the pane's.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-code-window-dot',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await threeTabs(t)
            await show(page, 0, 'test.md')
            await focusPane(page, 0)
            t.step('autosave off; typed in the note’s example.ts window')
            await openPalette(page)
            await typeKeys(page, 'stop saving')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => /stop saving as you type/i.test(r.textContent))), 5000, 'the switch')
            await page.keyboard.press('Enter')
            const at = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[0].querySelectorAll('.ezco-mde-pane-body .cm-editor[data-fence]')].filter((f) => f.checkVisibility({ visibilityProperty: true })).findIndex((f) => f.querySelector('.cm-toolbar-input')?.value.startsWith('example.ts')))
            const fence = pane(page, 0).locator('.ezco-mde-pane-body:visible .cm-editor[data-fence]:visible').nth(Math.max(at, 0))
            const n = at >= 0 ? 1 : 0
            t.expect(n === 1, 'the example.ts window found')
            await fence.scrollIntoViewIfNeeded()
            await page.evaluate((at) => {
                const f = [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[0].querySelectorAll('.ezco-mde-pane-body .cm-editor[data-fence]')].filter((f) => f.checkVisibility({ visibilityProperty: true }))[at]
                const close = f.querySelector('.cm-toolbar-input-container > .cm-toolbar-tab-close')
                window.__accDots = []
                new MutationObserver(() => window.__accDots.push(close.classList.contains('cm-toolbar-tab-dirty'))).observe(close, { attributes: true, attributeFilter: ['class'] })
            }, at)
            await fence.locator('.cm-content .cm-line').first().click()
            await page.keyboard.press('End')
            await page.keyboard.type(' // dot', { delay: 0 })
            await idle(page)
            await page.mouse.move(5, 5)
            await frames(page)
            const dotOf = () => page.evaluate(([shown]) => {
                const fence = [...document.querySelectorAll('.ezco-mde-pane-body .cm-editor[data-fence]')].find((f) => f.checkVisibility({ visibilityProperty: true }) && f.querySelector('.cm-toolbar-input')?.value.startsWith('example.ts'))
                const d = fence?.querySelector('.cm-toolbar-input-container .cm-toolbar-tab-dirty')
                const p = eval(shown)(0).querySelector('.cm-toolbar-tab-dirty')
                const look = (el) => { if (!el) return null; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), bg: s.backgroundColor, color: s.color, content: getComputedStyle(el, '::before').content + '/' + getComputedStyle(el, '::after').content, radius: s.borderRadius } }
                return { fence: look(d), pane: look(p) }
            }, [SHOWN_PANEL])
            const d = await dotOf()
            t.log(JSON.stringify(d), 'dot changes', JSON.stringify(await page.evaluate(() => window.__accDots)))
            t.expect(!!d.fence, 'at rest after typing (autosave off): the code window’s tab still dotted')
            t.expect(!!d.pane, 'and test.md’s pane tab has it too (the note is unsaved)')
            if (d.fence && d.pane) t.eq([d.fence.w, d.fence.h, d.fence.radius, d.fence.content], [d.pane.w, d.pane.h, d.pane.radius, d.pane.content], 'the code window’s dot drawn as the pane’s')
            await t.shots('code-window-dot')

            // What became of the edit: the file in its own tab (example.ts).
            t.step('autosave off: the code window’s file, in its own tab')
            await show(page, 0, 'example.ts')
            await idle(page)
            const inFile = await page.evaluate((body) => eval(body)(0).querySelector('.cm-content')?.textContent.includes('// dot'), SHOWN_BODY)
            const exDirty = (await stripOf(page, 0)).find((x) => x.shown)?.dirty
            t.log('example.ts tab has the edit:', inFile, 'dirty:', exDirty)
            t.expect(!inFile || exDirty, 'with autosave off, the edit is not written to example.ts behind the person’s back (or its tab says unsaved)')
            await t.shots('example-ts-tab')
            await show(page, 0, 'test.md')
            await idle(page)
            await fence.scrollIntoViewIfNeeded()
            await theme(page, 'Dark')
            await page.mouse.move(5, 5)
            await t.shots('code-window-dot-dark')

            // Neighbour: the dot stays while the code window shows another
            // of its tabs (on the hidden tab).
            t.step('neighbour: the window’s "+" pressed: the dirty tab, hidden, keeps its dot')
            await fence.locator('.cm-toolbar-tab-add').click()
            await t.within(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]')), 5000, 'the window’s new field focused')
            await page.keyboard.press('Escape')
            await idle(page)
            const hidden = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-pane-body .cm-editor[data-fence] .cm-toolbar-tab')].filter((tab) => tab.checkVisibility({ visibilityProperty: true }) && tab.textContent.includes('example.ts')).map((tab) => !!tab.querySelector('.cm-toolbar-tab-dirty')))
            t.log('example.ts as a hidden tab, dotted:', JSON.stringify(hidden))
            // The "+" then Escape leaves no second tab here (the empty one
            // goes), so this neighbour is not reached: logged only.
            t.log(hidden.length ? 'hidden tab found' : 'no hidden example.ts tab: neighbour not reached')
            await t.shots('code-window-hidden-dot-dark')

            // Neighbour: Ctrl+S takes the dot away.
            t.step('neighbour: Ctrl+S, the dot gone')
            await theme(page, 'Light')
            await focusPane(page, 0)
            await page.keyboard.press(KEYS.save)
            await idle(page)
            await t.within(page, () => page.evaluate(() => ![...document.querySelectorAll('.ezco-mde-pane-body .cm-editor[data-fence] .cm-toolbar-tab-dirty')].some((d) => d.checkVisibility({ visibilityProperty: true }))), 5000, 'no code window dot after Ctrl+S')
        },
    },

    // --------------------------------------------------------------------------
    // Item 7: the demo's title bar with the tabs: the lights left of the
    // tabs, a white bar, the theme toggle where it was.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-title-bar',
        tags: ['tabs-2-accept'],
        async run(t) {
            const single = await t.side('single', '')
            await fileOpen(single, 'test.md')
            await idle(single)
            const toggleAt = (p) => p.evaluate(() => {
                const r = document.querySelector('.ezco-mde-app-menu-button').getBoundingClientRect()
                const w = document.querySelector('.mac-window').getBoundingClientRect()
                return { right: Math.round(w.right - r.right), top: Math.round(r.top - w.top) }
            })
            const alone = await toggleAt(single)
            await t.shot(single, 'single-editor')
            const page = await threeTabs(t)
            await page.mouse.move(5, 5)
            const bar = () => page.evaluate(() => {
                const lights = document.querySelector('.mac-lights').getBoundingClientRect()
                const toggle = document.querySelector('.ezco-mde-app-menu-button').getBoundingClientRect()
                const heads = [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')].map((p) => ({ edges: p.dataset.edges, head: p.querySelector('.ezco-mde-pane-head') }))
                const tabs = [...document.querySelectorAll('.ezco-mde-pane-head .cm-toolbar-tab, .ezco-mde-pane-head .cm-toolbar-input-container')].filter((e) => e.checkVisibility({ visibilityProperty: true })).map((e) => e.getBoundingClientRect())
                const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
                // What is drawn at a point of the bar's empty stretch.
                const top = heads.find((h) => (h.edges ?? '').includes('top'))?.head
                const hr = top.getBoundingClientRect()
                const probe = document.elementFromPoint(hr.right - 120, hr.top + hr.height / 2)
                let bg = 'rgba(0, 0, 0, 0)'
                for (let el = probe; el && (bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent'); el = el.parentElement) bg = getComputedStyle(el).backgroundColor
                // What is drawn on top at each light and at "+" (a tab
                // scrolled out of the strip is clipped, not over them).
                const lightsOnTop = [...document.querySelectorAll('.mac-lights > *')].every((l) => { const r = l.getBoundingClientRect(); return l.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) })
                const adds = [...document.querySelectorAll('.ezco-mde-pane-head .cm-toolbar-tab-add')].filter((a) => a.checkVisibility({ visibilityProperty: true }))
                const addsWhole = adds.map((a) => { const r = a.getBoundingClientRect(); return [r.left + 2, r.left + r.width / 2, r.right - 2].every((x) => a.contains(document.elementFromPoint(x, r.top + r.height / 2))) })
                return {
                    lightsOnTop, addsWhole,
                    tabsOverLights: !lightsOnTop,
                    tabsOverToggle: tabs.some((r) => hit(r, toggle) && document.elementFromPoint(Math.min(r.right, toggle.right) - 2, toggle.top + toggle.height / 2)?.closest('.cm-toolbar-tab, .cm-toolbar-input-container')),
                    lightsLeftOfTabs: tabs.every((r) => r.left >= lights.right),
                    barBackground: bg,
                    toggle: { right: Math.round(document.querySelector('.mac-window').getBoundingClientRect().right - toggle.right), top: Math.round(toggle.top - document.querySelector('.mac-window').getBoundingClientRect().top) },
                }
            })
            t.step('light: lights left, white bar, toggle in place')
            const b = await bar()
            t.log(JSON.stringify(b))
            t.expect(b.lightsLeftOfTabs && !b.tabsOverLights, 'the lights left of every tab')
            t.eq(b.barBackground, 'rgb(255, 255, 255)', 'the bar white')
            t.eq(b.toggle, centred(alone), 'the toggle where the single editor has it, on the row’s own centre line')
            await t.shots('title-bar-light')
            t.step('dark: the same')
            await theme(page, 'Dark')
            await page.mouse.move(5, 5)
            t.log(JSON.stringify(await bar()))
            await t.shots('title-bar-dark')
            await theme(page, 'Light')

            // Neighbour: more tabs than the bar holds.
            t.step('neighbour: eight tabs: none under the lights or the toggle')
            for (const f of ['sharing.md', 'scratch.md', 'example.ts', 'test.md', 'embeds.md']) {
                await focusPane(page, 0)
                await page.mouse.move(5, 5)
                await page.keyboard.press(KEYS.newTab)
                await t.within(page, () => fieldOpen(page, 0), 5000, 'the new field')
                await typeKeys(page, f.replace(/\..*/, ''))
                await waitFor(page, async () => (await rowsOf(page, 0)).length > 0, 5000, 'rows')
                await page.keyboard.press('Enter')
                await idle(page)
            }
            await page.mouse.move(5, 5)
            await frames(page)
            const many = await bar()
            t.log((await wsOf(page)).groups[0].tabs.length, 'tabs', JSON.stringify(many))
            t.expect(!many.tabsOverLights, 'no tab under the lights')
            t.expect(!many.tabsOverToggle, 'no tab drawn over the toggle')
            t.expect(many.addsWhole.every(Boolean), `"+" drawn whole, not under the toggle (${JSON.stringify(many.addsWhole)})`)
            t.eq(many.toggle, centred(alone), 'the toggle in place')
            await t.shots('title-bar-many')

            // Neighbour: a split down: the lower pane's head is not under the
            // title bar's chrome, the upper keeps the lights and the toggle.
            t.step('neighbour: split down')
            await focusPane(page, 0)
            await page.keyboard.press('Control+Shift+Backslash')
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await page.keyboard.press('Escape')
            await frames(page)
            const down = await bar()
            t.log(JSON.stringify(down))
            t.expect(!down.tabsOverLights && !down.tabsOverToggle, 'nothing under the lights or the toggle')
            t.eq(down.toggle, centred(alone), 'the toggle in place')
            await t.shots('title-bar-split-down')

            // Neighbour: a narrow window.
            t.step('neighbour: a window 760 px wide')
            await page.setViewportSize({ width: 760, height: 800 })
            await frames(page)
            const narrow = await bar()
            t.log(JSON.stringify(narrow))
            t.expect(!narrow.tabsOverLights && !narrow.tabsOverToggle, 'narrow: nothing drawn over the lights or the toggle')
            t.expect(narrow.addsWhole.every(Boolean), `narrow: every "+" drawn whole (${JSON.stringify(narrow.addsWhole)})`)
            await t.shots('title-bar-narrow')
        },
    },

    // --------------------------------------------------------------------------
    // Answer 2: undo kept per tab in a code file's tab; the pane key to an
    // empty tab; the strip right to left, "+" there.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-answer-2',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await threeTabs(t)
            t.step('example.ts typed in; test.md shown and typed in; back: Ctrl+Z undoes example.ts’s')
            await show(page, 0, 'example.ts')
            await pane(page, 0).locator('.ezco-mde-pane-body:visible .cm-content:visible .cm-line').nth(1).click()
            await page.keyboard.press('End')
            await page.keyboard.type(' // undo me', { delay: 0 })
            await idle(page)
            await show(page, 0, 'test.md')
            await focusPane(page, 0)
            await page.keyboard.press('End')
            await page.keyboard.type(' kept typing', { delay: 0 })
            await idle(page)
            await show(page, 0, 'example.ts')
            await pane(page, 0).locator('.ezco-mde-pane-body:visible .cm-content:visible .cm-line').nth(1).click()
            await page.keyboard.press(KEYS.undo)
            await idle(page)
            const codeText = () => page.evaluate((body) => eval(body)(0).querySelector('.cm-content')?.textContent ?? '', SHOWN_BODY)
            await t.within(page, async () => !(await codeText()).includes('undo me'), 3000, 'Ctrl+Z undid example.ts’s typing')
            await show(page, 0, 'test.md')
            t.expect(await page.evaluate(() => window.editor.getText().includes('kept typing')), 'test.md’s typing not undone')

            t.step('the pane key into a split’s empty tab: its field focused')
            await focusPane(page, 0)
            await page.keyboard.press(KEYS.splitRight)
            await wsWhen(page, (ws) => ws.groups.length === 2, 'two panes')
            await page.keyboard.press('Escape')
            await focusPane(page, 0)
            await page.keyboard.press(KEYS.nextPane)
            await t.within(page, () => page.evaluate(() => {
                const p = document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[1]
                return p.contains(document.activeElement) && document.activeElement.classList.contains('cm-toolbar-input')
            }), 3000, 'the right pane’s field focused')
            await page.keyboard.press(KEYS.nextPane)
            await t.within(page, () => page.evaluate(() => document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[0].contains(document.activeElement) && window.editor.view.hasFocus()), 3000, 'back in the left note')
            await page.keyboard.type('Q', { delay: 0 })
            await t.within(page, () => page.evaluate(() => window.editor.getText().includes('Q')), 3000, 'the typing in the left note')

            t.step('right to left: the strip, and "+" adds at the inline end')
            await page.evaluate(() => { document.documentElement.dir = 'rtl' })
            await frames(page)
            await page.mouse.move(5, 5)
            await t.shots('rtl')
            await addOf(page, 0).click()
            await t.within(page, () => fieldOpen(page, 0), 5000, 'the new field')
            await chooseInField(page, 0, 'sharing.md')
            await wsWhen(page, (ws) => ws.groups[0].file === 'sharing.md', 'sharing.md')
            await page.mouse.move(5, 5)
            await frames(page)
            const xs = await page.evaluate((shown) => {
                const panel = eval(shown)(0)
                return [...panel.querySelectorAll('.cm-toolbar-tab:not(.cm-toolbar-tab-add), .cm-toolbar-input-container')].map((e) => ({ label: e.querySelector('.cm-toolbar-tab-label')?.textContent ?? e.querySelector('.cm-toolbar-input').value, x: Math.round(e.getBoundingClientRect().right) }))
            }, SHOWN_PANEL)
            const order = xs.sort((a, b) => b.x - a.x).map((x) => x.label)
            t.eq(order, ['test.md', 'example.ts', 'embeds.md', 'sharing.md'], 'right to left: the new tab leftmost (the end)')
            await t.shots('rtl-added')
            await theme(page, 'Dark')
            await page.mouse.move(5, 5)
            await t.shots('rtl-dark')
        },
    },

    // --------------------------------------------------------------------------
    // Item 1: "Remove the ezco-mde-save-dot." Typed with autosave off, in
    // the single editor and in a pane: no dot, and nothing else appears in
    // the title bar for it.
    // --------------------------------------------------------------------------
    {
        name: 'tabs-2-accept-no-save-dot',
        tags: ['tabs-2-accept'],
        async run(t) {
            const page = await t.side('single', '')
            await fileOpen(page, 'test.md')
            await page.locator('.ezco-mde-body p').first().click()
            await drawn(page)
            const chrome = () => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar *, .mac-window > :not(.mac-body) *')].filter((e) => e.checkVisibility({ visibilityProperty: true })).length)
            t.step('typed (autosave on): no dot')
            const before = await chrome()
            await page.keyboard.press('End')
            await page.keyboard.type(' typed on', { delay: 0 })
            await frames(page)
            t.eq(await page.locator('.ezco-mde-save-dot').count(), 0, 'no save dot while it saves')
            await idle(page)
            t.step('neighbour: autosave off, typed: no dot; what says unsaved?')
            await openPalette(page)
            await typeKeys(page, 'stop saving')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => /stop saving as you type/i.test(r.textContent))), 5000, 'the switch')
            await page.keyboard.press('Enter')
            await page.locator('.ezco-mde-body p').first().click()
            await page.keyboard.press('End')
            await page.keyboard.type(' typed off', { delay: 0 })
            await idle(page)
            t.eq(await page.locator('.ezco-mde-save-dot').count(), 0, 'no save dot while unsaved')
            const unsaved = await page.evaluate(() => [...document.querySelectorAll('.cm-toolbar-tab-dirty')].filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest('.cm-editor[data-fence]')).length)
            t.log('chrome elements before/after', before, await chrome(), 'tab dots in the single editor’s bar', unsaved)
            await t.shots('single-unsaved')
            await theme(page, 'Dark')
            await page.mouse.move(5, 5)
            await t.shots('single-unsaved-dark')
        },
    },
)

