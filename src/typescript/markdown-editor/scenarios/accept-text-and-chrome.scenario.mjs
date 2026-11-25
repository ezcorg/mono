// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream `text-and-chrome` (B5): the builder's matrix
// ==============================================================================
//
// Typing replacements, icons, nested lists' type, a CSS file in the vault,
// the player bar gone, the link popover's icons, the toolbar's
// confirmations in its dropdown, and the outline (and every chrome panel)
// patched in place rather than redrawn. Real input only; the page is read
// to assert; every wait is on exposed state (lib.mjs, the test surface).

import { answered, clickOn, drawn, fileOpen, frames, idle, markdownOf, openFile, openPalette, selectionRead, sharedPair, stillOf, typeAt, typeKeys, waitFor } from './lib.mjs'

/** The demo's own note, alone (no share): the plain demo's page. */
const solo = (t) => t.side('solo', '?ws')

/** A fresh paragraph under the note's title (`sharing.md`'s heading):
 *  End, Enter. */
async function freshLine(page) {
    await typeAt(page, page.locator('.ezco-mde-body > h1').first(), '')
    await page.keyboard.press('Enter')
    await drawn(page)
}


/** A drawn icon that is an emoji: one shown in colour (emoji presentation
 *  not asked to be text with U+FE0E, or a pictograph asked to be one with
 *  U+FE0F), and the framed picture, which no text face has. */
const EMOJI = /\p{Emoji_Presentation}(?!\uFE0E)|\p{Extended_Pictographic}\uFE0F|\u{1F5BC}/u

/** The icons of the menu `selector` (the last one open) with an emoji. */
const emojiIn = (page, selector) => page.evaluate(([sel, src]) => {
    const re = new RegExp(src, 'u')
    const menu = [...document.querySelectorAll(sel)].at(-1)
    return [...(menu?.querySelectorAll('.ezco-mde-context-menu-item') ?? [])]
        .map((i) => ({ label: [...i.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(''), icon: i.querySelector('.ezco-mde-context-menu-item-icon')?.textContent ?? '' }))
        .filter((r) => re.test(r.icon))
}, [selector, EMOJI.source])

/** The selection menu over the caret's line (Shift+Home), by its button. */
async function selectionMenu(page) {
    await page.keyboard.press('End')
    await page.keyboard.press('Shift+Home')
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-selection-menu-btn')].some((b) => b.style.opacity === '1')), 3000, 'the selection button')
    const button = await page.evaluateHandle(() => [...document.querySelectorAll('.ezco-mde-selection-menu-btn')].find((b) => b.style.opacity === '1'))
    const box = await button.boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.locator('.ezco-mde-selection-menu').last().waitFor({ timeout: 3000 })
    await stillOf(page, '.ezco-mde-selection-menu')
}

/**
 * The nested list the caret's line is in, made another kind, by the
 * pointer: the line selected, the selection menu's button pressed, "Turn
 * into list" pressed open, and the row whose sentence (its title: "Nested
 * list to numbers"; its label is the kind alone) matches `pattern`
 * pressed. A nested list's kind is the selection menu's since m8 C3, and
 * behind that row since m10. The submenu's rows, as [label, title]; a
 * missing row is a failed expectation.
 */
async function nestedKind(t, page, pattern) {
    await selectionMenu(page)
    const menu = page.locator('.ezco-mde-selection-menu').last()
    const fold = menu.locator(':scope > .ezco-mde-context-menu-item[aria-haspopup="menu"]', { hasText: 'Turn into list' })
    if (!(await fold.count())) {
        t.expect(false, `a "Turn into list" row (menu: ${JSON.stringify(await menu.locator(':scope > .ezco-mde-context-menu-item').allTextContents())})`)
        await page.keyboard.press('Escape')
        return []
    }
    await fold.click()
    const rows = menu.locator('.ezco-mde-context-submenu .ezco-mde-context-menu-item')
    await rows.first().waitFor({ timeout: 3000 })
    const kinds = await rows.evaluateAll((items) => items.map((i) => [[...i.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(''), i.title]))
    const at = kinds.findIndex(([, title]) => pattern.test(title))
    if (at < 0) {
        t.expect(false, `a row ${pattern} under "Turn into list" (rows: ${JSON.stringify(kinds)})`)
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        return kinds
    }
    await rows.nth(at).click()
    await waitFor(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-selection-menu')), 3000, 'the menu closed')
    await idle(page)
    return kinds
}

// ------------------------------------------------------------------------------
// The title bar's field and the file shown as code
// ------------------------------------------------------------------------------

const FIELD = '.mac-titlebar .cm-toolbar-input'
const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-results .cm-search-result-label')].map((r) => r.textContent.trim()))
const selectedOf = (page) => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
/** The text of the file shown as code. */
const codeText = (page) => page.evaluate(() => { const c = [...document.querySelectorAll('.mac-window .cm-content')].find((x) => x.getBoundingClientRect().height > 0); const v = c?.cmView?.view ?? c?.closest('.cm-editor')?.cmView?.view; return v ? v.state.doc.toString() : (c?.innerText ?? '') })
const lastLine = async (page) => (await codeText(page)).split('\n').at(-1)

/** Until the row `label` shows, then ↓ to it. */
async function pick(page, label) {
    await waitFor(page, async () => (await rowsOf(page)).includes(label), 10_000, `the row ${label}`)
    for (let i = 0; i < 12 && (await selectedOf(page)) !== label; i++) await page.keyboard.press('ArrowDown')
}

/** A new file by the field: its name, "Create new file", Enter; open. */
async function newFile(page, name) {
    await page.locator(FIELD).click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await pick(page, `Create new file "${name}"`)
    await page.keyboard.press('Enter')
    await waitFor(page, () => page.evaluate((n) => window.editor.storage.persistence.options.filepath === n, name), 30_000, `the new file ${name}`)
    await idle(page)
}

/** The device settings file, by the settings/ mode; its code view. */
async function openDeviceSettings(page) {
    const field = page.locator(FIELD)
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, 'setting')
    await waitFor(page, async () => (await field.inputValue()).startsWith('settings/'), 10_000, 'the settings/ mode')
    await typeKeys(page, 'settings file')
    await waitFor(page, async () => (await rowsOf(page)).some((r) => r.startsWith('Open the settings file')), 5000, 'the row')
    for (let i = 0; i < 6 && !(await selectedOf(page)).startsWith('Open the settings file'); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await field.inputValue()).endsWith('.yaml'), 30_000, 'the settings file')
    await idle(page)
    return page.locator('.mac-window .cm-content:visible').first()
}

/** In the code view, after its text (or over it, `clear`): each of
 *  `lines` on a line of its own (the editor's own indent taken back, as a
 *  person does), then ⌘S. */
async function appendLines(page, code, lines, { clear = false } = {}) {
    await code.click()
    await frames(page)
    if (clear) {
        await page.keyboard.press('Control+KeyA')
        await page.keyboard.press('Backspace')
    }
    await page.keyboard.press('Control+End')
    await frames(page)
    for (const line of lines) {
        if ((await codeText(page)).length) await page.keyboard.press('Enter')
        for (let k = 0; k < 8 && /^\s+$/.test(await lastLine(page)); k++) await page.keyboard.press('Backspace')
        await typeKeys(page, line)
    }
    await page.keyboard.press('Control+KeyS')
    await idle(page)
}

/** The colour the note's list text is drawn in. */
const inkOf = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.mac-window .ezco-mde-body li p')).color)

// ------------------------------------------------------------------------------
// The chrome's DOM, watched (testing.ts: `watchChrome`, `chromeMutations`)
// ------------------------------------------------------------------------------

const watchChrome = (page) => page.evaluate(() => window.editor.storage.testing.watchChrome())
const mutations = (page) => page.evaluate(() => window.editor.storage.testing.chromeMutations(true))

/** `text` typed a key at a time, the chrome's changes read after each
 *  (once the editor has drawn the key and is idle). */
async function typeWatched(page, text) {
    await watchChrome(page)
    const per = []
    for (const ch of text) {
        await page.keyboard.type(ch)
        await drawn(page)
        await idle(page)
        await frames(page)
        per.push(await mutations(page))
    }
    return per
}

/** The worst a run of keys did to `panel`. */
const worst = (per, panel) => per.reduce((w, m) => ({ added: Math.max(w.added, m[panel].added), removed: Math.max(w.removed, m[panel].removed), text: Math.max(w.text, m[panel].text), rootReplaced: w.rootReplaced || m[panel].rootReplaced, samples: w.samples.length ? w.samples : m[panel].samples }), { added: 0, removed: 0, text: 0, rootReplaced: false, samples: [] })

export const scenarios = [
    // --------------------------------------------------------------------------
    // 1. The em dash and ellipsis replacements
    // --------------------------------------------------------------------------
    {
        name: 'tc-typography-undo-sticks',
        tags: ['text-and-chrome', 'typography'],
        async run(t) {
            const page = await solo(t)
            const line = () => page.evaluate(() => window.editor.state.selection.$from.parent.textContent)
            // Mission 5 (chrome-2): on by default, and an undo is the
            // automatic transactions' own (automatic.ts): Ctrl+Z gives the
            // note back as before the key, the same key right after is typed
            // plain, and with anything in between the rule fires again.
            t.step('on by default: `--` and `...` replaced')
            await freshLine(page)
            await typeKeys(page, 'Plain-- and... ')
            t.eq(await line(), 'Plain\u2014 and\u2026 ', 'replaced by default')
            await freshLine(page)
            t.step('type "Wait-- " : the hyphens become an em dash on the space')
            await typeKeys(page, 'Wait-- ')
            t.eq(await line(), 'Wait\u2014 ', 'the em dash replaces the two hyphens')
            t.step('Ctrl+Z gives the hyphens back, as before the space; the space again: typed plain')
            await page.keyboard.press('Control+KeyZ')
            await drawn(page)
            t.eq(await line(), 'Wait--', 'the hyphens are back, the space not typed')
            await typeKeys(page, ' ')
            t.eq(await line(), 'Wait-- ', 'the space typed plain')
            t.step('something in between (x, two Backspaces), then the space: the rule fires again')
            await typeKeys(page, 'x')
            await page.keyboard.press('Backspace')
            await page.keyboard.press('Backspace')
            await drawn(page)
            await typeKeys(page, ' then... more')
            t.eq(await line(), 'Wait\u2014 then\u2026 more', 'the dash made again, the ellipsis made')
            t.step('Ctrl+Z on an ellipsis, then a dot: the dots stay')
            await typeKeys(page, ' so...')
            t.eq(await line(), 'Wait\u2014 then\u2026 more so\u2026', 'the ellipsis is made')
            await page.keyboard.press('Control+KeyZ')
            await drawn(page)
            await typeKeys(page, '. end')
            t.eq(await line(), 'Wait\u2014 then\u2026 more so... end', 'the dots stay as typed')
            t.step('in inline code: nothing is replaced')
            await typeKeys(page, ' `a -- b... c`')
            await typeKeys(page, ' ok')
            t.eq(await line(), 'Wait\u2014 then\u2026 more so... end a -- b... c ok', 'code untouched')
            await t.shot(page, 'typed')
            await idle(page)
            const md = (await markdownOf(page)).split('\n').find((l) => l.startsWith('Wait')) ?? ''
            t.eq(md, 'Wait\u2014 then\u2026 more so... end `a -- b... c` ok', 'the Markdown written')
        },
    },
    // --------------------------------------------------------------------------
    // 2. Emoji icons out
    // --------------------------------------------------------------------------
    {
        name: 'tc-icons-no-emoji-in-menus',
        tags: ['text-and-chrome', 'icons'],
        async run(t) {
            const page = await solo(t)
            t.step('the selection menu (Link, Comment)')
            await clickOn(page, page.locator('.ezco-mde-body > h1').first())
            await selectionMenu(page)
            t.eq(await emojiIn(page, '.ezco-mde-selection-menu'), [], 'no emoji in the selection menu')
            await t.shot(page, 'selection-menu')
            await page.keyboard.press('Escape')
            t.step('the callout kinds (Danger, Warning)')
            await freshLine(page)
            await typeKeys(page, '/callout')
            await waitFor(page, () => page.evaluate(() => document.querySelector('.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-title')?.textContent === 'Callout'), 3000, 'the / menu on Callout')
            await page.keyboard.press('Enter')
            await page.locator('.ezco-mde-callout-menu').waitFor({ timeout: 3000 })
            await stillOf(page, '.ezco-mde-callout-menu')
            t.eq(await emojiIn(page, '.ezco-mde-callout-menu'), [], 'no emoji in the callout kinds')
            await t.shot(page, 'callout-kinds')
            await page.keyboard.press('Enter')
            await typeKeys(page, 'A callout')
            t.step('the callout’s block menu')
            await page.keyboard.press('Control+Slash')
            await page.locator('.ezco-mde-block-action-menu').last().waitFor({ timeout: 3000 })
            await stillOf(page, '.ezco-mde-block-action-menu')
            t.eq(await emojiIn(page, '.ezco-mde-block-action-menu'), [], 'no emoji in the block menu')
            await t.shot(page, 'callout-block-menu')
            await page.keyboard.press('Escape')
        },
    },
    // --------------------------------------------------------------------------
    // 3. A nested list's kind
    // --------------------------------------------------------------------------
    {
        name: 'tc-nested-list-kind',
        tags: ['text-and-chrome', 'lists'],
        async run(t) {
            const page = await solo(t)
            t.step('a nested list typed under the first item')
            await typeAt(page, page.locator('.ezco-mde-body li p').first(), '')
            await page.keyboard.press('Enter')
            await page.keyboard.press('Tab')
            await typeKeys(page, 'nested one')
            await page.keyboard.press('Enter')
            await typeKeys(page, 'nested two')
            await idle(page)
            const before = await markdownOf(page)
            t.expect(/\n {3}1\. nested one\n {3}2\. nested two\n/.test(before), 'the nested list is numbered as its parent')
            t.step('Ctrl+/ in it: the block menu offers no nested list’s kind (m8 C3)')
            await page.keyboard.press('Control+Slash')
            const blockMenu = page.locator('.ezco-mde-block-action-menu').last()
            await blockMenu.waitFor({ timeout: 3000 })
            await stillOf(page, '.ezco-mde-block-action-menu')
            const itemLabels = (m) => [...m.querySelectorAll('.ezco-mde-context-menu-item')].map((i) => [...i.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(''))
            t.eq((await blockMenu.evaluate(itemLabels)).filter((l) => l.startsWith('Nested list to')), [], 'none in the block menu')
            await page.keyboard.press('Escape')
            await waitFor(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-block-action-menu')), 3000, 'the block menu to close')
            t.step('the item’s text selected: the selection menu offers the nested list’s kinds')
            await page.keyboard.press('Shift+Home')
            const button = page.locator('.ezco-mde-selection-menu-btn')
            await waitFor(page, () => button.evaluate((b) => b.style.opacity === '1'), 3000, 'the selection menu’s button')
            await button.click()
            const menu = page.locator('.ezco-mde-selection-menu').last()
            await menu.waitFor({ timeout: 3000 })
            await stillOf(page, '.ezco-mde-selection-menu')
            // One row folds the kinds (m10 item 6b): "Turn into list",
            // its nested list opened by → with the keys.
            const focusedLabel = () => page.evaluate(() => [...(document.activeElement?.childNodes ?? [])].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(''))
            const labels = await menu.evaluate(itemLabels)
            t.eq(labels.filter((l) => l.startsWith('Nested list to')), [], 'no kind is a row of the menu itself')
            t.eq(labels.filter((l) => l === 'Turn into list').length, 1, 'one row for the nested list’s kinds')
            for (let i = 0; i < 20 && (await focusedLabel()) !== 'Turn into list'; i++) await page.keyboard.press('ArrowDown')
            await page.keyboard.press('ArrowRight')
            const kinds = page.locator('.ezco-mde-selection-menu .ezco-mde-context-submenu')
            await kinds.waitFor({ timeout: 3000 })
            // Each row is its kind alone; its title keeps the sentence.
            // Every kind, the list's own marked (mission 11, A4: it was left out).
            t.eq(await kinds.evaluate(itemLabels), ['Bullets', 'Dashes', 'Numbers', 'Letters', 'Tasks'], 'the nested list’s kinds')
            t.eq(await kinds.evaluate((m) => [...m.querySelectorAll('.ezco-mde-context-menu-item')].filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.title)), ['Nested list to numbers'], 'the list’s own kind is marked')
            t.eq(await kinds.evaluate((m) => [...m.querySelectorAll('.ezco-mde-context-menu-item')].map((i) => i.title)), ['Nested list to bullets', 'Nested list to dashes', 'Nested list to numbers', 'Nested list to letters', 'Nested list to tasks'], 'each row’s title says what it does')
            await t.shot(page, 'menu')
            t.step('to tasks, by the keyboard')
            for (let i = 0; i < 20 && (await focusedLabel()) !== 'Tasks'; i++) await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
            await waitFor(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-selection-menu')), 3000, 'the menu to close')
            await idle(page)
            const after = await markdownOf(page)
            t.expect(after.includes('   * [ ] nested one\n   * [ ] nested two\n'), `the nested list is a task list (${JSON.stringify(after.slice(0, 260))})`)
            t.expect(/^1\. \*\*Share it\*\*/m.test(after) && /^2\. \*\*Open the link/m.test(after) && /^3\. \*\*Edit together/m.test(after), 'the parent list is still numbered, its items kept')
            t.step('typing goes on in the nested item')
            await page.keyboard.press('End')
            await typeKeys(page, ' still here')
            t.eq(await page.evaluate(() => window.editor.state.selection.$from.parent.textContent), 'nested two still here', 'the caret stayed in its item')
            await t.shot(page, 'tasks')
        },
    },
    // --------------------------------------------------------------------------
    // 4. A CSS file in the vault
    // --------------------------------------------------------------------------
    {
        name: 'tc-css-file-colours-the-note',
        tags: ['text-and-chrome', 'css'],
        async run(t) {
            const page = await solo(t)
            const ink = await inkOf(page)
            t.step('a CSS file made and typed in the title bar')
            await newFile(page, 'tc-theme.css')
            const code = page.locator('.mac-window .cm-content:visible').first()
            await appendLines(page, code, ['.ezco-mde-body li p { color: rgb(200, 30, 40);', 'background: url(https://example.org/t.png) }'], { clear: true })
            t.log('the file:', JSON.stringify(await codeText(page)))
            t.step('the device settings file names it')
            const settings = await openDeviceSettings(page)
            await appendLines(page, settings, ['editor:', '  css: tc-theme.css'], { clear: true })
            t.log('the settings:', JSON.stringify(await codeText(page)))
            t.step('the note, in the sheet’s colour')
            await openFile(page, 'sharing.md')
            await fileOpen(page, 'sharing.md')
            await idle(page)
            await t.within(page, async () => (await inkOf(page)) === 'rgb(200, 30, 40)', 5000, `the note in rgb(200, 30, 40) (was ${ink})`)
            const state = await page.evaluate(() => window.editor.storage.testing.state().userCss)
            t.log('userCss:', JSON.stringify(state))
            t.expect(state?.applied && state.problems.some((p) => p.includes('example.org')), 'the sheet applied, its remote url() refused and said')
            // What the toolbar's field says of the sheet (the save dot that
            // also said it is gone, mission 5).
            const dot = await page.evaluate(() => window.editor.storage.userCss?.trouble() ?? '')
            t.expect(dot.includes('not fetched'), `the field is told what was refused (${dot})`)
            await t.shot(page, 'coloured')
            t.step('the file changed: the note follows')
            await openFile(page, 'tc-theme.css')
            await waitFor(page, async () => (await codeText(page)).includes('rgb(200'), 10_000, 'the sheet open')
            const again = page.locator('.mac-window .cm-content:visible').first()
            await again.click()
            await page.keyboard.press('Control+KeyA')
            await page.keyboard.press('Backspace')
            await typeKeys(page, '.ezco-mde-body li p { color: rgb(20, 120, 40) }')
            await page.keyboard.press('Control+KeyS')
            await idle(page)
            await openFile(page, 'sharing.md')
            await fileOpen(page, 'sharing.md')
            await t.within(page, async () => (await inkOf(page)) === 'rgb(20, 120, 40)', 5000, 'the note in the new colour')
            await t.shot(page, 'changed')
        },
    },
    // --------------------------------------------------------------------------
    // Critic (m4): a remote url() through a custom property
    // --------------------------------------------------------------------------
    {
        // The loader reads a declaration's value for `url(`; a custom
        // property keeps its value as written, so an escaped `\75 rl(` there
        // is not seen, and a rule using it through `var()` is a real `url()`
        // when the property is substituted: the page fetches the host.
        name: 'tc-critic-css-var-url-not-fetched',
        tags: ['text-and-chrome', 'css', 'critic'],
        async run(t) {
            const page = await solo(t)
            const asked = []
            page.on('request', (request) => { if (request.url().includes('example.org')) asked.push(request.url()) })
            t.step('a CSS file holding an escaped url() in a custom property')
            await newFile(page, 'tc-critic.css')
            const code = page.locator('.mac-window .cm-content:visible').first()
            await appendLines(page, code, ['.ezco-mde-body li p { color: rgb(200, 30, 40); --bg: \\75 rl(https://example.org/critic.png);', 'background-image: var(--bg) }'], { clear: true })
            t.log('the file:', JSON.stringify(await codeText(page)))
            const settings = await openDeviceSettings(page)
            await appendLines(page, settings, ['editor:', '  css: tc-critic.css'], { clear: true })
            await openFile(page, 'sharing.md')
            await fileOpen(page, 'sharing.md')
            await idle(page)
            await t.within(page, async () => (await inkOf(page)) === 'rgb(200, 30, 40)', 5000, 'the sheet applied')
            const image = await page.evaluate(() => getComputedStyle(document.querySelector('.mac-window .ezco-mde-body li p')).backgroundImage)
            t.log('background-image:', image, 'requests:', JSON.stringify(asked))
            t.expect(!/example\.org/.test(image), `no remote url() reaches the note (${image})`)
            t.expect(asked.length === 0, `the page asked nothing of example.org (${asked.length})`)
        },
    },
    // --------------------------------------------------------------------------
    // 5. The player bar gone; the × kept
    // --------------------------------------------------------------------------
    {
        name: 'tc-player-without-bar',
        tags: ['text-and-chrome', 'embeds'],
        async run(t) {
            const page = await solo(t)
            await openFile(page, 'embeds.md')
            await fileOpen(page, 'embeds.md')
            await idle(page)
            const VIMEO = 'https://vimeo.com/76979871'
            const player = page.locator(`.ezco-mde-body p:has(a[href="${VIMEO}"]) .ezco-mde-player`)
            await player.scrollIntoViewIfNeeded()
            t.step('pressed: the player loads, no bar over it')
            await player.locator('.ezco-mde-player-card').click()
            await t.within(page, async () => (await player.evaluate((p) => p.classList.contains('is-loaded'))), 3000, 'the player loaded')
            t.eq(await player.locator('.ezco-mde-player-bar').count(), 0, 'no bar')
            t.step('the × still there, reached by Tab from the player')
            await player.hover()
            await stillOf(page, '.ezco-mde-player.is-loaded')
            await t.shot(page, 'loaded')
            const x = player.locator('.ezco-mde-player-remove')
            t.eq(await x.count(), 1, 'the × kept on the loaded player')
            await player.evaluate((p) => p.focus())
            await page.keyboard.press('Tab')
            t.expect(await x.evaluate((b) => document.activeElement === b).catch(() => false), 'Tab from the player reaches the ×')
            const box = await x.boundingBox().catch(() => null)
            const frame = await player.locator('iframe').boundingBox().catch(() => null)
            t.log('×:', JSON.stringify(box), 'frame:', JSON.stringify(frame))
            t.expect(box && frame && (box.y + box.height / 2 <= frame.y || box.x + box.width / 2 >= frame.x + frame.width), 'the × stands at the frame’s corner, not over its middle')
            await t.shot(page, 'x-focused')
            t.step('Escape puts the card back')
            await page.keyboard.press('Escape')
            await t.within(page, async () => !(await player.evaluate((p) => p.classList.contains('is-loaded'))), 3000, 'the card back')
            t.step('the × by the keyboard on the loaded player: the line kept, marked plain')
            await player.locator('.ezco-mde-player-card').click()
            await t.within(page, async () => (await player.evaluate((p) => p.classList.contains('is-loaded'))), 3000, 'the player loaded again')
            await player.evaluate((p) => p.focus())
            await page.keyboard.press('Tab')
            await page.keyboard.press('Enter')
            await idle(page)
            const md = await markdownOf(page)
            t.expect(md.includes(`[${VIMEO}]{.nopreview}`), 'the line marked plain, the link kept')
        },
    },
    // --------------------------------------------------------------------------
    // 6. The popover's "Show player": an icon on the input's line
    // --------------------------------------------------------------------------
    {
        name: 'tc-popover-show-player-icon',
        tags: ['text-and-chrome', 'embeds'],
        async run(t) {
            const page = await solo(t)
            await openFile(page, 'embeds.md')
            await fileOpen(page, 'embeds.md')
            await idle(page)
            const CODEPEN = 'https://codepen.io/team/codepen/pen/PNaGbb'
            const line = page.locator(`.ezco-mde-body p:has(a[href="${CODEPEN}"])`)
            await line.scrollIntoViewIfNeeded()
            t.step('the player removed by its ×: the link stays, plain')
            await line.locator('.ezco-mde-player-card').hover()
            await line.locator('.ezco-mde-player-remove').click()
            await idle(page)
            t.expect((await markdownOf(page)).includes(`[${CODEPEN}]{.nopreview}`), 'the line marked plain')
            t.step('the caret in the link: the popover, its put-back icon on the input’s line')
            const a = line.locator(`a[href="${CODEPEN}"]`).first()
            const box = await a.boundingBox()
            await clickOn(page, a)
            void box
            const popover = page.locator('.ezco-mde-link-popover').filter({ has: page.locator('.ezco-mde-link-popover-action') }).first()
            await popover.waitFor({ timeout: 5000 })
            await stillOf(page, '.ezco-mde-link-popover')
            const look = await popover.evaluate((form) => {
                const input = form.querySelector('.ezco-mde-link-popover-input').getBoundingClientRect()
                const action = form.querySelector('.ezco-mde-link-popover-action')
                const r = action.getBoundingClientRect()
                return { label: action.getAttribute('aria-label'), title: action.title, text: action.textContent.trim(), svg: !!action.querySelector('svg'), sameLine: Math.abs((r.top + r.bottom) / 2 - (input.top + input.bottom) / 2) <= 2, right: r.left >= input.right - 1 }
            })
            t.log('the control:', JSON.stringify(look))
            t.expect(look.svg && look.text === '', 'an icon, no words')
            t.expect(/player/i.test(look.title) && look.title === look.label, 'its title says what it does')
            t.expect(look.sameLine && look.right, 'on the input’s line, after it')
            await t.shot(page, 'popover')
            t.step('reached by the keyboard: Tab from the input, Enter')
            await page.locator('.ezco-mde-link-popover-input:visible').first().focus()
            await page.keyboard.press('Tab')
            t.expect(await page.evaluate(() => document.activeElement?.classList.contains('ezco-mde-link-popover-action')), 'Tab from the input reaches the icon first')
            await page.keyboard.press('Enter')
            await idle(page)
            await t.within(page, async () => (await line.locator('.ezco-mde-player').count()) === 1, 3000, 'the player back')
            t.expect(!(await markdownOf(page)).includes(`[${CODEPEN}]{.nopreview}`), 'the line a bare URL again')
        },
    },
    // --------------------------------------------------------------------------
    // 7. The toolbar's confirmations in its dropdown
    // --------------------------------------------------------------------------
    {
        name: 'tc-toolbar-delete-asks-in-the-list',
        tags: ['text-and-chrome', 'toolbar'],
        async run(t) {
            const page = await solo(t)
            // 1000 wide, where the question in the field was cut off.
            await page.setViewportSize({ width: 1000, height: 760 })
            const name = 'tc-notes/a-rather-long-name-for-a-note-to-delete.md'
            await newFile(page, name)
            t.step('the file’s row, Delete: the question in the list')
            const field = page.locator(FIELD)
            await field.click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'a-rather-long-name')
            await waitFor(page, async () => (await rowsOf(page)).includes(name), 10_000, 'the file’s row')
            await pick(page, name)
            await page.keyboard.press('Delete')
            await waitFor(page, async () => (await page.locator('.mac-titlebar .cm-toolbar-panel').getAttribute('data-asking')) === 'Delete?', 3000, 'the field to ask')
            t.eq(await rowsOf(page), [`Delete "${name}"`, 'Cancel'], 'the act and its "no" as rows')
            t.eq(await selectedOf(page), `Delete "${name}"`, 'the act selected first')
            const fits = await page.evaluate(() => { const l = document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label'); return l ? l.scrollWidth <= l.clientWidth + 1 : false })
            t.expect(fits, 'the question is read whole (not cut off)')
            await stillOf(page, '.mac-titlebar .cm-search-results')
            await t.shot(page, 'asked')
            t.step('↓, Enter on "Cancel": nothing deleted')
            await page.keyboard.press('ArrowDown')
            t.eq(await selectedOf(page), 'Cancel', '↓ selects "Cancel"')
            await page.keyboard.press('Enter')
            await idle(page)
            t.expect((await page.locator('.mac-titlebar .cm-toolbar-panel').getAttribute('data-asking')) === null, 'the question put away')
            t.step('asked again, Escape: nothing deleted')
            await field.click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'a-rather-long-name')
            await waitFor(page, async () => (await rowsOf(page)).includes(name), 10_000, 'the file’s row again')
            await pick(page, name)
            await page.keyboard.press('Delete')
            await waitFor(page, async () => (await page.locator('.mac-titlebar .cm-toolbar-panel').getAttribute('data-asking')) === 'Delete?', 3000, 'the field to ask again')
            await page.keyboard.press('Escape')
            await idle(page)
            t.step('asked a third time, Enter: deleted')
            await field.click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'a-rather-long-name')
            await waitFor(page, async () => (await rowsOf(page)).includes(name), 10_000, 'the file’s row, still there')
            await pick(page, name)
            await page.keyboard.press('Delete')
            await waitFor(page, async () => (await page.locator('.mac-titlebar .cm-toolbar-panel').getAttribute('data-asking')) === 'Delete?', 3000, 'the field to ask a third time')
            await page.keyboard.press('Enter')
            await idle(page)
            await field.click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'a-rather-long-name')
            await answered(page)
            t.expect(!(await rowsOf(page)).includes(name), 'the file is gone')
            await page.keyboard.press('Escape')
        },
    },
    // --------------------------------------------------------------------------
    // 8. The outline (and every chrome panel) patched, never redrawn
    // --------------------------------------------------------------------------
    {
        name: 'tc-outline-patched-in-place',
        tags: ['text-and-chrome', 'outline', 'flash'],
        async run(t) {
            const page = await t.side('reader', '')
            // A known note (the plain page opens the last one seen).
            await openFile(page, 'test.md')
            await fileOpen(page, 'test.md')
            await idle(page)
            const outline = page.locator('.ezco-mde-sidebar')
            await outline.waitFor({ timeout: 10_000 })
            t.step('typing in a heading: the outline row’s text changes, no element')
            await typeAt(page, page.locator('.ezco-mde-body h3').first(), '')
            const typed = await typeWatched(page, ' typed')
            t.log('outline per key:', JSON.stringify(typed.map((m) => m.outline)))
            const w = worst(typed, 'outline')
            t.eq({ added: w.added, removed: w.removed, rootReplaced: w.rootReplaced }, { added: 0, removed: 0, rootReplaced: false }, 'no outline element removed or added while typing in a heading')
            t.expect(typed.every((m) => m.outline.text > 0), 'each key reached the outline’s text')
            const rows = await outline.locator('.ezco-mde-sidebar-link').allTextContents()
            t.expect(rows.some((r) => r.endsWith(' typed')), 'the outline says the new text')
            t.step('Backspace in the heading: the same')
            await watchChrome(page)
            const erased = []
            for (let i = 0; i < 3; i++) {
                await page.keyboard.press('Backspace')
                await drawn(page)
                await idle(page)
                await frames(page)
                erased.push(await mutations(page))
            }
            const e = worst(erased, 'outline')
            t.eq({ added: e.added, removed: e.removed, rootReplaced: e.rootReplaced }, { added: 0, removed: 0, rootReplaced: false }, 'no outline element removed or added on Backspace')
            t.step('a new heading: its row alone added')
            await page.keyboard.press('End')
            await page.keyboard.press('Enter')
            await watchChrome(page)
            await typeKeys(page, '### ')
            await idle(page)
            await frames(page)
            const made = (await mutations(page)).outline
            t.log('a new heading:', JSON.stringify(made))
            t.expect(!made.rootReplaced && made.removed === 0 && made.added <= 2, 'one row (li and a) added, nothing removed')
            const named = await typeWatched(page, 'New one')
            const n = worst(named, 'outline')
            t.eq({ added: n.added, removed: n.removed, rootReplaced: n.rootReplaced }, { added: 0, removed: 0, rootReplaced: false }, 'typing its title: text only')
            await t.shot(page, 'typed')
        },
    },
    {
        name: 'tc-chrome-panels-still-while-typing',
        tags: ['text-and-chrome', 'flash'],
        async run(t) {
            // In a workspace (`?tabs`): the pane's head is a toolbar of its
            // own (`.cm-toolbar-panel`), watched with the rest.
            const page = await t.side('reader', '?tabs')
            t.step('test.md, every panel open: the outline, the file tree, the comments, the pane head, the status')
            // By the pane head's field (there is no title bar's here).
            await page.locator('.ezco-mde-pane .cm-toolbar-input').first().click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'test.md')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-pane .cm-search-result-label')].some((r) => r.textContent?.trim() === 'test.md')), 10_000, 'a row for test.md')
            await page.keyboard.press('Enter')
            await fileOpen(page, 'test.md')
            await idle(page)
            await page.locator('.ezco-mde-sidebar').waitFor({ timeout: 10_000 })
            await clickOn(page, page.locator('.ezco-mde-body h2').first())
            await page.keyboard.press('Control+Shift+KeyE')
            await page.locator('.ezco-mde-files .ezco-mde-files-item').first().waitFor({ timeout: 5000 })
            // Until the tree (and every panel) has done drawing: a frame with
            // nothing changed in any of them.
            await watchChrome(page)
            for (let i = 0; i < 40; i++) {
                await idle(page)
                await frames(page)
                const m = await mutations(page)
                if (Object.values(m).every((p) => !p.added && !p.removed && !p.text)) break
            }
            const open = await page.evaluate(() => ({ outline: !!document.querySelector('.ezco-mde-sidebar'), files: !!document.querySelector('.ezco-mde-files'), comments: !!document.querySelector('.ezco-mde-comment-margin'), toolbar: !!document.querySelector('.ezco-mde-pane .cm-toolbar-panel') }))
            // (No status: the save dot, the only indicator a workspace showed
            // without a share, is gone, mission 5. Its slot is still watched.)
            t.log('open:', JSON.stringify(open))
            t.expect(Object.values(open).every(Boolean), 'every panel is open')
            t.step('typing in a paragraph, in a heading')
            await typeAt(page, page.locator('.ezco-mde-body > p').first(), '')
            const inProse = await typeWatched(page, ' more words')
            await typeAt(page, page.locator('.ezco-mde-body h2').first(), '')
            const inHeading = await typeWatched(page, ' too')
            const all = [...inProse, ...inHeading]
            const report = Object.fromEntries(['outline', 'files', 'comments', 'links', 'toolbar', 'status'].map((p) => [p, worst(all, p)]))
            t.log('worst per key:', JSON.stringify(report))
            for (const [panel, w] of Object.entries(report)) {
                t.expect(!w.rootReplaced, `${panel}: its root is never replaced`)
                // Typing changes no panel's elements: text alone (the outline's).
                t.expect(w.removed === 0 && w.added === 0, `${panel}: no element added or removed by a key (added ${w.added}, removed ${w.removed}: ${w.samples.join(', ')})`)
            }
            await t.shot(page, 'panels')
        },
    },
]

// ==============================================================================
// The acceptance pass (2026-11-04): the items as the maintainer wrote them
// ==============================================================================
//
// Written without the stream's code: each item done as asked, then at most
// three things a reader would try next. The helpers above are reused; the
// flash cases watch the DOM with an observer of their own (not the test
// surface's `watchChrome`), so they do not take the builder's measure on
// trust.

/** The line the caret is in. */
const caretLine = (page) => page.evaluate(() => window.editor.state.selection.$from.parent.textContent)

/** The device settings file replaced by `lines`, saved; back to `note`. */
async function settingsAre(page, lines, note = 'sharing.md') {
    const settings = await openDeviceSettings(page)
    await appendLines(page, settings, lines, { clear: true })
    await openFile(page, note)
    await fileOpen(page, note)
    await idle(page)
}

/** Every emoji drawn in `selector`'s last match (its whole text). */
const emojiTextIn = (page, selector) => page.evaluate(([sel, src]) => {
    const re = new RegExp(src, 'gu')
    const el = [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().height > 0).at(-1)
    if (!el) return null
    return [...(el.textContent ?? '').matchAll(re)].map((m) => m[0])
}, [selector, EMOJI.source])

/** A press of Ctrl+Shift+<key> the editor reads as ⌘⇧<key>. */
const chord = (page, key) => page.keyboard.press(`Control+Shift+Key${key}`)

/** An observer of the chrome's panels: every element removed from inside
 *  (or as) one of them, and the fewest outline rows seen in any frame. */
const PANELS = ['.ezco-mde-sidebar', '.ezco-mde-files', '.ezco-mde-comment-margin', '.cm-toolbar-panel']
async function watchPanels(page) {
    await page.evaluate((panels) => {
        const w = { removed: {}, minRows: Infinity, frames: 0, stop: false }
        for (const p of panels) w.removed[p] = 0
        const which = (node) => panels.find((p) => node.nodeType === 1 && (node.matches?.(p) || node.querySelector?.(p)))
        w.observer = new MutationObserver((records) => {
            for (const r of records) {
                const inside = panels.find((p) => r.target.closest?.(p))
                for (const n of r.removedNodes) {
                    const p = inside ?? which(n)
                    if (p && n.nodeType === 1) w.removed[p] += 1
                }
            }
        })
        w.observer.observe(document.body, { subtree: true, childList: true })
        const sample = () => {
            if (w.stop) return
            const rows = document.querySelectorAll('.ezco-mde-sidebar .ezco-mde-sidebar-link').length
            w.minRows = Math.min(w.minRows, rows)
            w.frames += 1
            requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
        // The outline's elements as they are now: each must still be the
        // one drawn after the keys (patched in place, not drawn again).
        w.kept = [...document.querySelectorAll('.ezco-mde-sidebar *')]
        window.__accWatch = w
    }, PANELS)
}
const panelsSeen = (page) => page.evaluate(() => {
    const w = window.__accWatch
    w.stop = true
    w.observer.disconnect()
    const lost = w.kept.filter((e) => !e.isConnected)
    return { removed: w.removed, minRows: w.minRows, frames: w.frames, lost: lost.length, kept: w.kept.length, lostWhat: lost.slice(0, 6).map((e) => `${e.tagName.toLowerCase()}.${e.className}:${e.textContent.slice(0, 30)}`) }
})

export const acceptance = [
    // --------------------------------------------------------------------------
    // Item 1: `--` and `...`, configurable, an undo that sticks
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-typography-as-asked',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            t.step('both on in the settings file')
            await settingsAre(page, ['typography:', '  emDash: true', '  ellipsis: true'])
            await freshLine(page)
            t.step('"one -- two": an em dash; Ctrl+Z; typing on: not again')
            await typeKeys(page, 'one -- ')
            t.eq(await caretLine(page), 'one — ', 'the em dash made on the space')
            // Ctrl+Z at once, as a person who sees the dash appear does.
            await page.keyboard.press('Control+KeyZ')
            await drawn(page)
            const undone = await caretLine(page)
            t.log('after Ctrl+Z:', JSON.stringify(undone))
            t.expect(undone.startsWith('one --'), `the hyphens back (${JSON.stringify(undone)})`)
            await typeKeys(page, 'two and more text')
            const kept = await caretLine(page)
            t.expect(kept.includes('--') && !kept.includes('—'), `the hyphens stay as typed on (${JSON.stringify(kept)})`)
            await t.shot(page, 'dash-undone')
            t.step('"wait..." an ellipsis; Ctrl+Z; typing on: not again')
            await typeKeys(page, ' wait...')
            t.expect((await caretLine(page)).endsWith('wait…'), `the ellipsis made (${JSON.stringify(await caretLine(page))})`)
            await page.keyboard.press('Control+KeyZ')
            await drawn(page)
            t.log('after Ctrl+Z:', JSON.stringify(await caretLine(page)))
            await typeKeys(page, ' go on')
            const dots = await caretLine(page)
            // (m5: Ctrl+Z is the note as before the third dot.)
            t.expect(dots.includes('wait.. go on') && !dots.includes('…'), `the dots stay as typed on (${JSON.stringify(dots)})`)
            t.step('inline code: nothing replaced, `…` neither')
            await typeKeys(page, ' `x... -- y` ok')
            const code = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body code')].map((c) => c.textContent).filter((s) => s.includes('x.')))
            t.eq(code, ['x... -- y'], 'the code as typed')
            await t.shot(page, 'on')
            await idle(page)
            t.step('both off in the settings file: nothing replaced')
            await settingsAre(page, ['typography:', '  emDash: false', '  ellipsis: false'])
            await freshLine(page)
            await typeKeys(page, 'off -- and... done')
            t.eq(await caretLine(page), 'off -- and... done', 'nothing replaced when off')
            await typeKeys(page, ' `p... -- q` z')
            const off = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body code')].map((c) => c.textContent).filter((s) => s.includes('p.')))
            t.eq(off, ['p... -- q'], 'inline code as typed when off')
            await t.shot(page, 'off')
        },
    },
    {
        name: 'accept-tc-typography-neighbours',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            await settingsAre(page, ['typography:', '  emDash: true', '  ellipsis: true'])
            t.step('n1: an undo does not switch the rule off for the next "--"')
            await freshLine(page)
            await typeKeys(page, 'first -- ')
            await page.keyboard.press('Control+KeyZ')
            await drawn(page)
            await typeKeys(page, 'x then second -- y')
            const line = await caretLine(page)
            t.log('line:', JSON.stringify(line))
            t.expect(line.includes('second — y'), `a later "--" still replaced (${JSON.stringify(line)})`)
            t.step('n2: Backspace right after the dash gives the hyphens back, kept')
            await freshLine(page)
            await typeKeys(page, 'back -- ')
            const made = await caretLine(page)
            await page.keyboard.press('Backspace')
            await drawn(page)
            const after = await caretLine(page)
            await typeKeys(page, ' on')
            const on = await caretLine(page)
            t.log('made:', JSON.stringify(made), 'after Backspace:', JSON.stringify(after), 'typed on:', JSON.stringify(on))
            t.expect(made.includes('—'), 'the dash made')
            t.expect(on.includes('--') && !on.includes('—'), `the hyphens back and kept (${JSON.stringify(on)})`)
            t.step('n3: an arrow and an HTML comment are left alone')
            await freshLine(page)
            await typeKeys(page, 'a --> b and <!-- c')
            t.eq(await caretLine(page), 'a --> b and <!-- c', 'arrow and comment kept')
            t.step('n3b: in a list item and a heading, the dash is made')
            await page.keyboard.press('Enter')
            await typeKeys(page, '- item -- dash')
            const li = await caretLine(page)
            await page.keyboard.press('Enter')
            await page.keyboard.press('Enter')
            await typeKeys(page, '## Head -- ing')
            const h = await caretLine(page)
            t.log('li:', JSON.stringify(li), 'h:', JSON.stringify(h))
            t.expect(li === 'item — dash' && h === 'Head — ing', 'made in a list item and a heading')
            await t.shot(page, 'neighbours')
        },
    },
    // --------------------------------------------------------------------------
    // Item 2: no emoji icons in any menu
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-icons-every-menu',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            const found = {}
            t.step('the selection menu')
            await clickOn(page, page.locator('.ezco-mde-body li p').first())
            await selectionMenu(page)
            found.selection = await emojiTextIn(page, '.ezco-mde-selection-menu')
            await t.shot(page, 'selection')
            await page.keyboard.press('Escape')
            t.step('the block menu (Ctrl+/) on the list')
            await clickOn(page, page.locator('.ezco-mde-body li p').first())
            await page.keyboard.press('Control+Slash')
            await page.locator('.ezco-mde-block-action-menu').last().waitFor({ timeout: 3000 })
            await stillOf(page, '.ezco-mde-block-action-menu')
            found.block = await emojiTextIn(page, '.ezco-mde-block-action-menu')
            await t.shot(page, 'block')
            await page.keyboard.press('Escape')
            t.step('the slash menu, every row (scrolled through)')
            await freshLine(page)
            await typeKeys(page, '/')
            await page.locator('.ezco-mde-slash-item').first().waitFor({ timeout: 3000 })
            const slashAll = await page.evaluate((src) => {
                const re = new RegExp(src, 'gu')
                return [...document.querySelectorAll('.ezco-mde-slash-item')].flatMap((i) => [...(i.textContent ?? '').matchAll(re)].map((m) => `${m[0]} in ${i.querySelector('.ezco-mde-slash-item-title')?.textContent}`))
            }, EMOJI.source)
            found.slash = slashAll
            await t.shot(page, 'slash')
            await page.keyboard.press('Escape')
            await page.keyboard.press('Backspace')
            t.step('the callout kinds')
            await typeKeys(page, '/callout')
            await waitFor(page, () => page.evaluate(() => document.querySelector('.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-title')?.textContent === 'Callout'), 3000, 'Callout')
            await page.keyboard.press('Enter')
            await page.locator('.ezco-mde-callout-menu').waitFor({ timeout: 3000 })
            await stillOf(page, '.ezco-mde-callout-menu')
            found.callout = await emojiTextIn(page, '.ezco-mde-callout-menu')
            await t.shot(page, 'callout')
            await page.keyboard.press('Escape')
            t.step('the palette, commands')
            await openPalette(page)
            await answered(page)
            found.palette = await emojiTextIn(page, '.mac-titlebar .cm-search-results')
            await t.shot(page, 'palette')
            await page.keyboard.press('Escape')
            t.step('the link popover (caret in a link)')
            await openFile(page, 'test.md')
            await fileOpen(page, 'test.md')
            const linkItem = page.locator('.ezco-mde-body li p', { hasText: 'manual' }).first()
            await typeAt(page, linkItem, '')
            for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
            await selectionRead(page)
            await page.locator('.ezco-mde-link-popover').first().waitFor({ timeout: 5000 }).catch(() => t.expect(false, 'a link popover with the caret in the link'))
            found.popover = await emojiTextIn(page, '.ezco-mde-link-popover')
            await t.shot(page, 'popover')
            await page.keyboard.press('Escape')
            t.step('n1: the file tree')
            await chord(page, 'E')
            await page.locator('.ezco-mde-files .ezco-mde-files-item').first().waitFor({ timeout: 5000 })
            found.tree = await emojiTextIn(page, '.ezco-mde-files')
            await t.shot(page, 'tree')
            await chord(page, 'E')
            t.step('n2: the code block’s toolbar and its list')
            const fence = page.locator('.ezco-mde-body .cm-toolbar-input').first()
            await fence.scrollIntoViewIfNeeded()
            await fence.click()
            await frames(page)
            found.fence = await page.evaluate((src) => {
                const re = new RegExp(src, 'gu')
                const panel = document.activeElement?.closest('.cm-editor, .ezco-mde-codeblock') ?? document.activeElement?.closest('.cm-toolbar-panel')?.parentElement
                return [...(panel?.textContent ?? '').matchAll(re)].map((m) => m[0])
            }, EMOJI.source)
            await t.shot(page, 'fence')
            await page.keyboard.press('Escape')
            t.step('n3: the table’s block menu')
            await clickOn(page, page.locator('.ezco-mde-body td').first())
            await page.keyboard.press('Control+Slash')
            await page.locator('.ezco-mde-block-action-menu').last().waitFor({ timeout: 3000 }).catch(() => t.log('no block menu in a table cell'))
            found.table = await emojiTextIn(page, '.ezco-mde-block-action-menu')
            await t.shot(page, 'table')
            await page.keyboard.press('Escape')
            t.log('emoji found:', JSON.stringify(found))
            for (const [where, list] of Object.entries(found)) t.expect(list === null || list.length === 0, `no emoji in ${where} (${JSON.stringify(list)})`)
        },
    },
    // --------------------------------------------------------------------------
    // Item 3: a nested list's type, the parent kept
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-nested-kind-by-mouse',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            t.step('a nested list under item 1 (numbered, as typed)')
            await typeAt(page, page.locator('.ezco-mde-body li p').first(), '')
            await page.keyboard.press('Enter')
            await page.keyboard.press('Tab')
            await typeKeys(page, 'inner alpha')
            await page.keyboard.press('Enter')
            await typeKeys(page, 'inner beta')
            await idle(page)
            // (Until mission 10's fix round this scenario asked the block
            // menu, which has offered no nested list's kind since m8 C3.)
            t.step('the nested item’s line selected: the selection menu’s "Turn into list", by the pointer')
            await clickOn(page, page.locator('.ezco-mde-body li li p', { hasText: 'inner beta' }).first())
            const kinds = await nestedKind(t, page, /nested.*bullet/i)
            t.log('kinds:', JSON.stringify(kinds))
            t.expect(kinds.some(([label, title]) => label === 'Bullets' && title === 'Nested list to bullets'), 'the fold offers the nested list to bullets')
            const md = await markdownOf(page)
            t.log('md:', JSON.stringify(md.slice(md.indexOf('1. **Share'), md.indexOf('2. **Open'))))
            t.expect(/\n {2,4}[-*+] inner alpha\n {2,4}[-*+] inner beta\n/.test(md), 'the nested list is bullets')
            t.expect(/^1\. \*\*Share it/m.test(md) && /^2\. \*\*Open/m.test(md) && /^3\. \*\*Edit/m.test(md), 'the parent still numbered')
            await t.shot(page, 'bullets')
        },
    },
    {
        name: 'accept-tc-nested-kind-neighbours',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            // (As `accept-tc-nested-kind-by-mouse`: the selection menu's
            // fold, where this once asked the block menu.)
            const toKind = (pattern) => nestedKind(t, page, pattern)
            t.step('n1: a task sublist under a task (test.md): to numbers, the tasks kept')
            await openFile(page, 'test.md')
            await fileOpen(page, 'test.md')
            await typeAt(page, page.locator('.ezco-mde-body li li p', { hasText: 'Subtask 2.1' }).first(), '')
            await toKind(/nested.*(number|1\.)/i)
            let md = await markdownOf(page)
            t.log('tasks:', JSON.stringify(md.slice(md.indexOf('#### Tasks'), md.indexOf('### Tables'))))
            t.expect(/\n {2,4}1\. (\[ \] )?Subtask 2\.1/.test(md), 'the subtask numbered')
            t.expect(md.includes('* [ ] Task 2 (Pending)') && md.includes('* [ ] Task 3'), 'the parent tasks kept')
            await t.shot(page, 'tasks')
            t.step('n2: three levels, the middle one to tasks: top and bottom kept')
            // In sharing.md: after test.md's title (inline code) a new line
            // goes on in code (TipTap keeps the marks on Enter).
            await openFile(page, 'sharing.md')
            await fileOpen(page, 'sharing.md')
            await freshLine(page)
            await typeKeys(page, '- top')
            await page.keyboard.press('Enter')
            await page.keyboard.press('Tab')
            await typeKeys(page, 'middle')
            await page.keyboard.press('Enter')
            await page.keyboard.press('Tab')
            await typeKeys(page, 'bottom')
            await idle(page)
            { const m = await markdownOf(page); t.log('typed three:', JSON.stringify(m.slice(0, 300))) }
            await typeAt(page, page.locator('.ezco-mde-body li li p', { hasText: /^middle$/ }).first(), '')
            await toKind(/nested.*task/i)
            md = await markdownOf(page)
            const at = md.indexOf('- top') >= 0 ? md.indexOf('- top') : md.indexOf('* top')
            t.log('three:', JSON.stringify(md.slice(at, at + 80)))
            t.expect(/[-*] top\n {2,4}[-*] \[ \] middle\n {4,8}[-*] bottom/.test(md), 'middle to tasks, top and bottom bullets')
            await t.shot(page, 'three-levels')
            t.step('n3: a nested list in a quote')
            await freshLine(page)
            await typeKeys(page, '> - quoted')
            await page.keyboard.press('Enter')
            await page.keyboard.press('Tab')
            await typeKeys(page, 'deeper')
            await idle(page)
            await toKind(/nested.*(number|1\.)/i)
            md = await markdownOf(page)
            t.log('quote:', JSON.stringify(md.slice(md.indexOf('quoted') - 6, md.indexOf('quoted') + 30)))
            t.expect(/> [-*] quoted\n> {2,4}1\. deeper/.test(md), 'the quoted nested list numbered, its parent bullets')
            await t.shot(page, 'quote')
        },
    },
    // --------------------------------------------------------------------------
    // Item 4: editor.css, a vault file
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-css-as-asked',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            const h1 = () => page.evaluate(() => getComputedStyle(document.querySelector('.mac-window .ezco-mde-body h1')).color)
            const was = await h1()
            t.step('a file in a folder, typed in the editor, saved')
            await newFile(page, 'styles/look.css')
            const code = page.locator('.mac-window .cm-content:visible').first()
            await appendLines(page, code, ['h1 { color: rgb(10, 100, 200) }', '.ezco-mde-body blockquote, .ezco-mde-body li p { letter-spacing: 2px }'], { clear: true })
            t.step('named by editor.css in the settings file')
            await settingsAre(page, ['editor:', '  css: styles/look.css'])
            await t.within(page, async () => (await h1()) === 'rgb(10, 100, 200)', 5000, `the title in rgb(10, 100, 200) (was ${was})`)
            const spacing = await page.evaluate(() => getComputedStyle(document.querySelector('.mac-window .ezco-mde-body li p')).letterSpacing)
            t.eq(spacing, '2px', 'the list text spaced')
            await t.shot(page, 'styled')
            t.step('n1: a reload keeps it')
            await page.reload()
            await page.waitForFunction(() => window.editor?.storage?.testing, null, { timeout: 30_000 })
            await idle(page)
            await t.within(page, async () => (await h1()) === 'rgb(10, 100, 200)', 10_000, 'still styled after a reload')
            t.step('n2: a path that is not there: the note as before, said')
            await settingsAre(page, ['editor:', '  css: styles/nothing-here.css'])
            await t.within(page, async () => (await h1()) === was, 5000, 'the title back to its colour')
            const state = await page.evaluate(() => window.editor.storage.testing.state().userCss ?? null)
            const dot = await page.evaluate(() => window.editor.storage.userCss?.trouble() ?? '')
            t.log('userCss:', JSON.stringify(state), 'dot:', JSON.stringify(dot))
            t.expect(/nothing-here|not found|missing|no such/i.test(JSON.stringify(state) + dot), 'the missing file is said somewhere')
            await t.shot(page, 'missing')
            t.step('n3: the setting emptied: styles gone without a reload')
            await settingsAre(page, ['editor:', '  css: styles/look.css'])
            await t.within(page, async () => (await h1()) === 'rgb(10, 100, 200)', 5000, 'styled again')
            await settingsAre(page, ['editor:', '  css: ""'])
            await t.within(page, async () => (await h1()) === was, 5000, 'the title back when the setting is emptied')
            await t.shot(page, 'emptied')
        },
    },
    // --------------------------------------------------------------------------
    // Item 5: the player bar gone
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-player-bar-gone',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            await openFile(page, 'embeds.md')
            await fileOpen(page, 'embeds.md')
            const bars = () => page.locator('.ezco-mde-player-bar').count()
            t.step('the YouTube card pressed: loaded, no bar')
            const YT = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'
            const yt = page.locator(`.ezco-mde-body p:has(> a[href="${YT}"]) .ezco-mde-player, .ezco-mde-body p:has(a[href="${YT}"]) .ezco-mde-player`).first()
            await yt.scrollIntoViewIfNeeded()
            await yt.locator('.ezco-mde-player-card').click()
            await t.within(page, async () => yt.evaluate((p) => p.classList.contains('is-loaded')), 3000, 'loaded')
            await yt.hover()
            await stillOf(page, '.ezco-mde-player.is-loaded')
            t.eq(await bars(), 0, 'no player bar')
            await t.shot(page, 'loaded')
            t.step('stopped: Escape from the loaded player gives the card back')
            await yt.evaluate((p) => p.focus())
            await page.keyboard.press('Escape')
            await t.within(page, async () => !(await yt.evaluate((p) => p.classList.contains('is-loaded'))), 3000, 'the card back')
            t.step('removed by Backspace: the card selected by the arrows, Backspace, the line gone')
            const before = await markdownOf(page)
            await typeAt(page, page.locator('.ezco-mde-body p', { hasText: 'Each URL on a line of its own' }).first(), '')
            // ↓ to the YouTube line, ↓ into its card (README: Keys).
            for (let i = 0; i < 2; i++) {
                await page.keyboard.press('ArrowDown')
                await drawn(page)
                t.log('after ↓:', JSON.stringify(await page.evaluate(() => { const s = window.editor.state.selection; return { kind: s.constructor.name, node: s.node?.type.name ?? null, text: s.$from.parent.textContent.slice(0, 50), focus: document.activeElement?.className } })))
            }
            await t.shot(page, 'selected')
            await page.keyboard.press('Backspace')
            await idle(page)
            const after = await markdownOf(page)
            t.log('removed lines:', JSON.stringify(before.split('\n').filter((l) => !after.split('\n').includes(l))))
            t.expect(!after.split('\n').includes(YT) && after.includes('https://vimeo.com/76979871'), 'the YouTube line removed by Backspace, the next one kept')
            t.step('n1: the explicit form ![title](url) loaded: no bar')
            // Held as the element it is now: a filter on the card would
            // move to another player once this one's card is gone.
            const ex = page.locator('.ezco-mde-body .ezco-mde-player').nth((await page.locator('.ezco-mde-body .ezco-mde-player').count()) - 1)
            await ex.scrollIntoViewIfNeeded()
            await ex.locator('.ezco-mde-player-card').click()
            await t.within(page, async () => ex.evaluate((p) => p.classList.contains('is-loaded')), 3000, 'the explicit one loaded')
            t.eq(await bars(), 0, 'no bar on the explicit form')
            t.step('n2: a player made by /embed: no bar')
            await page.keyboard.press('Escape')
            await typeAt(page, page.locator('.ezco-mde-body p').last(), '')
            await page.keyboard.press('Enter')
            await typeKeys(page, '/embed')
            await waitFor(page, () => page.evaluate(() => /embed/i.test(document.querySelector('.ezco-mde-slash-item.is-selected')?.textContent ?? '')), 3000, 'the embed row')
            await page.keyboard.press('Enter')
            await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-embed-prompt')), 5000, 'the prompt')
            await typeKeys(page, 'https://vimeo.com/22439234')
            await page.keyboard.press('Enter')
            await waitFor(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-embed-prompt')), 5000, 'the prompt closed')
            await idle(page)
            const made = page.locator('.ezco-mde-body .ezco-mde-player').nth((await page.locator('.ezco-mde-body .ezco-mde-player').count()) - 1)
            await made.scrollIntoViewIfNeeded()
            const loadedAlready = await made.evaluate((p) => p.classList.contains('is-loaded'))
            t.log('the /embed player loaded on its own:', loadedAlready)
            if (!loadedAlready) await made.locator('.ezco-mde-player-card').click()
            await t.within(page, async () => made.evaluate((p) => p.classList.contains('is-loaded')), 3000, 'the new one loaded')
            await made.hover()
            t.eq(await bars(), 0, 'no bar on a player made by /embed')
            await t.shot(page, 'embedded')
        },
    },
    // --------------------------------------------------------------------------
    // Item 6: "Show player" an icon on the input's line
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-popover-player-icon',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            await openFile(page, 'embeds.md')
            await fileOpen(page, 'embeds.md')
            const SP = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'
            const line = page.locator(`.ezco-mde-body p:has(a[href="${SP}"])`).first()
            await line.scrollIntoViewIfNeeded()
            t.step('the × on the card: a plain link')
            await line.locator('.ezco-mde-player-card').hover()
            await line.locator('.ezco-mde-player-remove').click()
            await idle(page)
            t.step('the caret in the link: the popover; the icon beside the input')
            await typeAt(page, line, '')
            await page.keyboard.press('ArrowLeft')
            await page.keyboard.press('ArrowLeft')
            await selectionRead(page)
            const pop = page.locator('.ezco-mde-link-popover:visible').first()
            await pop.waitFor({ timeout: 5000 })
            await stillOf(page, '.ezco-mde-link-popover')
            const look = await pop.evaluate((p) => {
                const input = p.querySelector('input')?.getBoundingClientRect()
                return {
                    text: p.textContent.trim(),
                    buttons: [...p.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').map((b) => { const r = b.getBoundingClientRect(); return { title: b.title || b.getAttribute('aria-label'), text: b.textContent.trim(), svg: !!b.querySelector('svg'), mid: (r.top + r.bottom) / 2 } }),
                    inputMid: input ? (input.top + input.bottom) / 2 : null,
                }
            })
            t.log('popover:', JSON.stringify(look))
            t.expect(!/show player/i.test(look.text), 'no "Show player" words')
            const icon = look.buttons.find((b) => /player/i.test(b.title ?? ''))
            t.expect(icon && icon.svg && icon.text === '' && Math.abs(icon.mid - look.inputMid) <= 3, 'an icon titled for the player on the input’s line')
            await t.shot(page, 'popover')
            t.step('the icon clicked: the player back')
            const act = pop.locator('button[title*="layer" i], button[aria-label*="layer" i]').first()
            await act.hover()
            await t.shot(page, 'hover')
            await act.click()
            await idle(page)
            await t.within(page, async () => (await line.locator('.ezco-mde-player').count()) === 1, 3000, 'the player back')
            t.step('n1: a link to example.com: no player icon')
            await openFile(page, 'test.md')
            await fileOpen(page, 'test.md')
            await typeAt(page, page.locator('.ezco-mde-body li p', { hasText: 'manual' }).first(), '')
            for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
            await selectionRead(page)
            // The popover holding this link (another, put away, can stay in the page).
            const gpop = page.locator('.ezco-mde-link-popover:visible').filter({ has: page.locator('input[value*="google"]') }).first()
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-link-popover input')].some((i) => i.value.includes('google') && i.getBoundingClientRect().height > 0)), 5000, 'the google popover')
            const plain = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-link-popover')].filter((p) => [...p.querySelectorAll('input')].some((i) => i.value.includes('google'))).flatMap((p) => [...p.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').map((b) => b.title || b.getAttribute('aria-label') || b.textContent.trim())))
            const stale = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-link-popover')].map((p) => ({ value: p.querySelector('input')?.value, box: p.getBoundingClientRect().toJSON(), display: getComputedStyle(p).display, vis: getComputedStyle(p).visibility })))
            t.log('popovers in the page:', JSON.stringify(stale))
            void gpop
            void ((p) => [...p.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').map((b) => b.title || b.getAttribute('aria-label') || b.textContent.trim()))
            t.log('plain link buttons:', JSON.stringify(plain))
            t.expect(!plain.some((b) => /player/i.test(b)), 'no player icon for a link with no player')
            await t.shot(page, 'plain-link')
            await page.keyboard.press('Escape')
            t.step('n2: the youtu.be link in a sentence: what its popover offers')
            await openFile(page, 'embeds.md')
            await fileOpen(page, 'embeds.md')
            const prose = page.locator('.ezco-mde-body p', { hasText: 'A URL with text around it' }).first()
            await typeAt(page, prose, '')
            for (let i = 0; i < 24; i++) await page.keyboard.press('ArrowLeft')
            await selectionRead(page)
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-link-popover input')].some((i) => i.value.includes('youtu.be') && i.getBoundingClientRect().height > 0)), 5000, 'the youtu.be popover').catch(() => t.log('no youtu.be popover'))
            const inProse = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-link-popover')].filter((p) => [...p.querySelectorAll('input')].some((i) => i.value.includes('youtu.be'))).flatMap((p) => [...p.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').map((b) => b.title || b.getAttribute('aria-label') || b.textContent.trim())))
            t.log('youtu.be in prose, popover buttons:', JSON.stringify(inProse))
            await t.shot(page, 'prose-link')
            t.step('n3: dark: the icon seen')
            await page.keyboard.press('Escape')
            await page.locator('.mac-titlebar button, .mac-titlebar [role="button"]').filter({ hasText: '☾' }).first().click().catch(() => t.log('no dark toggle'))
            const SC = 'https://soundcloud.com/forss/flickermood'
            const sc = page.locator(`.ezco-mde-body p:has(a[href="${SC}"])`).first()
            await sc.scrollIntoViewIfNeeded()
            await sc.locator('.ezco-mde-player-card').hover()
            await sc.locator('.ezco-mde-player-remove').click()
            await idle(page)
            await typeAt(page, sc, '')
            await page.keyboard.press('ArrowLeft')
            await selectionRead(page)
            await page.locator('.ezco-mde-link-popover:visible').first().waitFor({ timeout: 5000 })
            await stillOf(page, '.ezco-mde-link-popover')
            await t.shot(page, 'popover-dark')
        },
    },
    // --------------------------------------------------------------------------
    // Item 7: the toolbar's confirmations in its dropdown, focused
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-toolbar-confirm-as-asked',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            const name = 'accept-notes/quite-a-long-file-name-that-a-person-might-write.md'
            await newFile(page, name)
            const field = page.locator(FIELD)
            t.step('Ctrl+P, the file’s name, its "Delete" row by the mouse')
            await clickOn(page, page.locator('.ezco-mde-body').first())
            await page.keyboard.press('Control+KeyP')
            await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 3000, 'the palette')
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, name)
            await answered(page)
            const rows = await rowsOf(page)
            t.log('rows:', JSON.stringify(rows))
            const del = page.locator('.mac-titlebar .cm-search-result-label', { hasText: /^Delete/ }).first()
            t.expect((await del.count()) === 1, 'a Delete row')
            await del.click()
            await waitFor(page, async () => (await rowsOf(page)).some((r) => r === 'Cancel'), 3000, 'the question as rows')
            await stillOf(page, '.mac-titlebar .cm-search-results')
            const asked = await page.evaluate(() => ({
                rows: [...document.querySelectorAll('.mac-titlebar .cm-search-result-label')].map((r) => r.textContent.trim()),
                selected: document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim(),
                focus: document.activeElement?.className,
                value: document.querySelector('.mac-titlebar .cm-toolbar-input')?.value,
                placeholder: document.querySelector('.mac-titlebar .cm-toolbar-input')?.placeholder,
                whole: [...document.querySelectorAll('.mac-titlebar .cm-search-result-label')].every((l) => l.scrollWidth <= l.clientWidth + 1),
            }))
            t.log('asked:', JSON.stringify(asked))
            t.expect(asked.rows.some((r) => r.startsWith('Delete') && r.includes(name)) && asked.rows.includes('Cancel'), 'the question and its options in the dropdown')
            t.expect(/cm-toolbar-input|cm-search-result/.test(asked.focus ?? ''), `the focus on the question (${asked.focus})`)
            t.expect(asked.selected?.startsWith('Delete'), 'the act selected')
            t.expect(asked.whole, 'every row read whole')
            await t.shot(page, 'asked')
            t.step('"Cancel" clicked: kept')
            await page.locator('.mac-titlebar .cm-search-result-label', { hasText: 'Cancel' }).first().click()
            await idle(page)
            await field.click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'quite-a-long-file')
            await answered(page)
            t.expect((await rowsOf(page)).includes(name), 'the file still there')
            t.step('asked again, Enter: deleted')
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, name)
            await answered(page)
            await page.locator('.mac-titlebar .cm-search-result-label', { hasText: /^Delete/ }).first().click()
            await waitFor(page, async () => (await rowsOf(page)).some((r) => r === 'Cancel'), 3000, 'asked again')
            await page.keyboard.press('Enter')
            await idle(page)
            await field.click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'quite-a-long-file')
            await answered(page)
            t.expect(!(await rowsOf(page)).includes(name), 'deleted')
            await page.keyboard.press('Escape')
        },
    },
    {
        name: 'accept-tc-toolbar-confirm-neighbours',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await solo(t)
            const field = page.locator(FIELD)
            t.step('n1: 600 wide: the question read whole')
            await page.setViewportSize({ width: 600, height: 760 })
            const name = 'accept-narrow/another-rather-long-name-of-a-note.md'
            await newFile(page, name)
            await field.click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'another-rather')
            await pick(page, name)
            await page.keyboard.press('Delete')
            await waitFor(page, async () => (await rowsOf(page)).includes('Cancel'), 3000, 'asked')
            await stillOf(page, '.mac-titlebar .cm-search-results')
            const narrow = await page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result-label')].map((l) => ({ text: l.textContent.trim(), whole: l.scrollWidth <= l.clientWidth + 1, right: l.getBoundingClientRect().right })))
            t.log('narrow:', JSON.stringify(narrow), 'width', 600)
            t.expect(narrow.every((r) => r.whole && r.right <= 600), 'each row whole, inside the window')
            await t.shot(page, 'narrow')
            await page.keyboard.press('Escape')
            await page.setViewportSize({ width: 1280, height: 760 })
            t.step('n2: the palette’s clearing of the vault: asked in the list, focused; Escape keeps it')
            await openPalette(page)
            await typeKeys(page, 'clear')
            await answered(page)
            const cmdRows = await rowsOf(page)
            t.log('clear rows:', JSON.stringify(cmdRows))
            const clear = cmdRows.find((r) => /clear/i.test(r) && /vault/i.test(r))
            if (clear) {
                await pick(page, clear)
                await page.keyboard.press('Enter')
                // Its "no" is "Cancel" here (one word for every question).
                await waitFor(page, async () => (await rowsOf(page)).some((r) => r === 'Cancel' || r === 'Cancel'), 3000, 'the clear question in the list')
                await stillOf(page, '.mac-titlebar .cm-search-results')
                const q = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.mac-titlebar .cm-search-result-label')].map((r) => r.textContent.trim()), selected: document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim(), focus: document.activeElement?.className, placeholder: document.querySelector('.mac-titlebar .cm-toolbar-input')?.placeholder }))
                t.log('clear question:', JSON.stringify(q))
                t.expect(/cm-toolbar-input/.test(q.focus ?? ''), 'the field holds the focus on the question')
                await t.shot(page, 'clear-asked')
                await page.keyboard.press('Escape')
                await idle(page)
                await openFile(page, 'test.md')
                await fileOpen(page, 'test.md')
                t.expect(true, 'the vault kept (test.md opens)')
            } else t.expect(false, 'a row to clear the vault')
            t.step('n3: a ?tabs pane’s field asks in its own list')
            const tabs = await t.side('tabs', '?tabs')
            const paneField = tabs.locator('.ezco-mde-pane .cm-toolbar-input').first()
            await paneField.click()
            await tabs.keyboard.press('Control+KeyA')
            await typeKeys(tabs, 'test.md')
            await waitFor(tabs, () => tabs.evaluate(() => [...document.querySelectorAll('.ezco-mde-pane .cm-search-result-label')].some((r) => r.textContent?.trim() === 'test.md')), 10_000, 'test.md row')
            for (let i = 0; i < 8 && !(await tabs.evaluate(() => document.querySelector('.ezco-mde-pane .cm-search-results .selected .cm-search-result-label')?.textContent.trim() === 'test.md')); i++) await tabs.keyboard.press('ArrowDown')
            await tabs.keyboard.press('Delete')
            await waitFor(tabs, () => tabs.evaluate(() => [...document.querySelectorAll('.ezco-mde-pane .cm-search-result-label')].some((r) => r.textContent?.trim() === 'Cancel')), 3000, 'the pane asks in its list')
            const pane = await tabs.evaluate(() => ({ rows: [...document.querySelectorAll('.ezco-mde-pane .cm-search-result-label')].map((r) => r.textContent.trim()), focus: document.activeElement?.className }))
            t.log('pane:', JSON.stringify(pane))
            t.expect(pane.rows.some((r) => r.startsWith('Delete')), 'the act a row in the pane')
            await t.shot(tabs, 'pane-asked')
            await tabs.keyboard.press('Escape')
        },
    },
    // --------------------------------------------------------------------------
    // Item 8: no flash in the outline (and the other panels)
    // --------------------------------------------------------------------------
    {
        name: 'accept-tc-outline-no-flash-as-asked',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await t.side('reader', '?ws')
            await openFile(page, 'test.md')
            await fileOpen(page, 'test.md')
            await page.locator('.ezco-mde-sidebar').waitFor({ timeout: 10_000 })
            t.step('the file tree and the comments panel opened')
            await clickOn(page, page.locator('.ezco-mde-body h2').first())
            await chord(page, 'E')
            await page.locator('.ezco-mde-files .ezco-mde-files-item').first().waitFor({ timeout: 5000 })
            await clickOn(page, page.locator('.ezco-mde-body h2').first())
            await chord(page, 'M')
            await frames(page)
            const open = await page.evaluate(() => ({ outline: !!document.querySelector('.ezco-mde-sidebar'), files: !!document.querySelector('.ezco-mde-files'), comments: !!document.querySelector('.ezco-mde-comment-margin, .ezco-mde-comments-panel, [class*="comment-panel"]') }))
            t.log('open:', JSON.stringify(open))
            await idle(page)
            await frames(page)
            t.step('typing in a heading, then Backspace')
            await typeAt(page, page.locator('.ezco-mde-body h3').first(), '')
            await watchPanels(page)
            await typeKeys(page, ' and a longer title')
            for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
            await idle(page)
            await frames(page)
            const seen = await panelsSeen(page)
            t.log('seen:', JSON.stringify(seen))
            t.expect(Object.values(seen.removed).every((n) => n === 0), `no panel element removed (${JSON.stringify(seen.removed)})`)
            t.expect(seen.lost === 0, `the outline’s elements are the same ones (${seen.lost} of ${seen.kept} replaced)`)
            t.expect(seen.minRows > 0, `the outline never empty in a frame (fewest rows ${seen.minRows} over ${seen.frames} frames)`)
            const rows = await page.locator('.ezco-mde-sidebar .ezco-mde-sidebar-link').allTextContents()
            t.expect(rows.some((r) => r.includes('and a longer t')), 'the outline says the new title')
            await t.shot(page, 'typed')
        },
    },
    {
        name: 'accept-tc-outline-no-flash-in-tabs',
        tags: ['text-and-chrome', 'accept'],
        async run(t) {
            const page = await t.side('reader', '?tabs')
            await page.locator('.ezco-mde-pane .cm-toolbar-input').first().click()
            await page.keyboard.press('Control+KeyA')
            await typeKeys(page, 'test.md')
            await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-pane .cm-search-result-label')].some((r) => r.textContent?.trim() === 'test.md')), 10_000, 'a row for test.md')
            await page.keyboard.press('Enter')
            await fileOpen(page, 'test.md')
            await page.locator('.ezco-mde-sidebar').waitFor({ timeout: 10_000 })
            await clickOn(page, page.locator('.ezco-mde-body h2').first())
            await chord(page, 'E')
            await page.locator('.ezco-mde-files .ezco-mde-files-item').first().waitFor({ timeout: 5000 })
            await idle(page)
            await frames(page)
            t.step('typing in a heading in the pane')
            await typeAt(page, page.locator('.ezco-mde-body h3').first(), '')
            await watchPanels(page)
            await typeKeys(page, ' in a pane')
            await idle(page)
            await frames(page)
            const seen = await panelsSeen(page)
            t.log('seen:', JSON.stringify(seen))
            t.expect(Object.values(seen.removed).every((n) => n === 0), `no panel element removed (${JSON.stringify(seen.removed)})`)
            t.expect(seen.lost === 0 && seen.minRows > 0, `outline kept, never empty (lost ${seen.lost}, fewest ${seen.minRows})`)
            await t.shot(page, 'typed')
            t.step('n1: a new heading and one taken away: the other rows kept')
            await page.keyboard.press('End')
            await page.keyboard.press('Enter')
            await watchPanels(page)
            await typeKeys(page, '## Fresh heading')
            await idle(page)
            await frames(page)
            const added = await panelsSeen(page)
            await watchPanels(page)
            await page.keyboard.press('Home')
            await page.keyboard.press('Backspace')
            await idle(page)
            await frames(page)
            const gone = await panelsSeen(page)
            t.log('added:', JSON.stringify(added), 'gone:', JSON.stringify(gone))
            t.expect(added.lost === 0 && added.minRows > 0, `a heading added: the others kept (lost ${added.lost})`)
            const left = await page.locator('.ezco-mde-sidebar .ezco-mde-sidebar-link').count()
            t.log('rows left:', left, 'md near:', JSON.stringify((await markdownOf(page)).split('\n').filter((l) => l.includes('Bring-your-own'))))
            t.expect(gone.minRows >= left, `a heading taken away: no frame with fewer rows than after (fewest ${gone.minRows}, after ${left}; re-created: ${JSON.stringify(gone.lostWhat)})`)
            await t.shot(page, 'added-removed')
        },
    },
    {
        name: 'accept-tc-outline-no-flash-peer-types',
        tags: ['text-and-chrome', 'accept', 'live'],
        async run(t) {
            // n2: another person types in the shared note's heading: the
            // host's outline follows without being drawn again.
            const { host, peer } = await sharedPair(t, 'edit')
            await host.locator('.ezco-mde-sidebar').waitFor({ timeout: 10_000 })
            await peer.locator('.ezco-mde-sidebar').waitFor({ timeout: 10_000 }).catch(() => t.log('no outline on the peer'))
            await t.settled([host, peer])
            await watchPanels(host)
            await watchPanels(peer)
            t.step('the peer types in the title')
            await typeAt(peer, peer.locator('.ezco-mde-body h1').first(), ' by peer')
            await t.settled([host, peer])
            await t.within(host, async () => (await host.locator('.ezco-mde-sidebar .ezco-mde-sidebar-link').allTextContents()).some((r) => r.includes('by peer')), 5000, 'the host’s outline says it')
            await frames(host)
            const h = await panelsSeen(host)
            const p = await panelsSeen(peer)
            t.log('host:', JSON.stringify(h), 'peer:', JSON.stringify(p))
            t.expect(h.removed['.ezco-mde-sidebar'] === 0 && h.lost === 0 && h.minRows > 0, 'the host’s outline patched in place')
            t.expect(p.removed['.ezco-mde-sidebar'] === 0 && p.lost === 0, 'the peer’s outline patched in place')
            await t.shots('peer-typed')
        },
    },
]
scenarios.push(...acceptance)
