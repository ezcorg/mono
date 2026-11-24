// SPDX-License-Identifier: AGPL-3.0-only
// Item 6b's shots: the selection menu before and after its icons, its
// shortcuts and its two folds ("Turn into heading", "Turn into list"), and
// the block menu, which the item leaves as it was (mission 10).
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node 6-menus.mjs --base http://127.0.0.1:5175/ --suffix before|after [--only dark-narrow]
//
// Light and dark, 1400 and 700. Driven as a person does: the selection
// dragged with the pointer, the menu by ⇧F10, a row pointed at, a submenu
// pressed open; the block menu by a press on the block's handle. The same
// script takes the "before" from a tree without submenus: where there is
// no folding row to open, it points at the first of the rows that row
// folds.
import { eachCondition, boxAround, settle, PLAN } from './6-lib.mjs'

const MENU = '.ezco-mde-context-menu'
const rowNamed = (page, name) => page.locator(`${MENU} [role^="menuitem"]`).filter({ hasText: name }).first()

/** Open the submenu behind the row `folded` names, as a pointer does (a
 *  press); on a tree without it, point at the row `first` names instead. */
async function openFold(page, folded, first) {
    const row = page.locator(`${MENU} [aria-haspopup="menu"]`).filter({ hasText: folded }).first()
    if (await row.count()) {
        await row.click()
        await page.waitForFunction(() => document.querySelectorAll('.ezco-mde-context-menu').length > 1, null, { timeout: 3000 }).catch(() => {})
    } else {
        await rowNamed(page, first).hover()
    }
    await settle(page, 300)
}

/** What a menu shot is cropped to: the menus and the note's lines around them. */
const menuClip = (page, around = []) => boxAround(page, [MENU, ...around], { l: 48, t: 48, r: 48, b: 32 })

const closeMenus = async (page) => {
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
    await settle(page, 200)
}

await eachCondition(PLAN, async (page, _condition, shoot) => {
    // ---- The selection menu over the nested list: a drag, then ⇧F10.
    const from = await page.locator('.ezco-mde-body li', { hasText: 'New blades ordered' }).last().boundingBox()
    const to = await page.locator('.ezco-mde-body li', { hasText: 'Fit them the weekend after' }).last().boundingBox()
    await page.mouse.move(from.x + 60, from.y + 14)
    await page.mouse.down()
    await page.mouse.move(to.x + 180, to.y + 14, { steps: 8 })
    await page.mouse.up()
    await settle(page, 300)
    await page.keyboard.press('Shift+F10')
    await page.locator(`${MENU}.ezco-mde-selection-menu`).waitFor({ timeout: 5000 })
    await settle(page, 300)
    const list = '.ezco-mde-body > ul'
    // Open by the key: the first row holds the keyboard's focus.
    await shoot('6-selection-{c}-open', await menuClip(page, [list]))
    await rowNamed(page, 'Italic').hover()
    await settle(page, 200)
    await shoot('6-selection-{c}-hover', await menuClip(page, [list]))
    await openFold(page, 'Turn into list', 'Nested list to bullets')
    await shoot('6-selection-{c}-list', await menuClip(page, [list]))
    await shoot('6-menus-{c}-whole')
    await closeMenus(page)

    // ---- The selection menu in a paragraph, the last word of its first
    // line selected (a double click): the heading rows. At 700 the menu
    // stands by the window's right edge, and a submenu has no room on that
    // side (the flip).
    const para = page.locator('.ezco-mde-body > p', { hasText: 'Is it worth grafting' }).first()
    const word = await page.evaluate(() => {
        // The last word of the paragraph's first line: its box, from the text.
        const p = [...document.querySelectorAll('.ezco-mde-body > p')].find((e) => e.textContent.includes('Is it worth grafting'))
        const text = p.firstChild
        const range = document.createRange()
        const top = (() => { range.setStart(text, 0); range.setEnd(text, 1); return range.getBoundingClientRect().top })()
        let last = null
        for (const m of text.data.matchAll(/[A-Za-z]+/g)) {
            range.setStart(text, m.index); range.setEnd(text, m.index + m[0].length)
            const r = range.getBoundingClientRect()
            if (Math.abs(r.top - top) < 4) last = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        }
        return last
    })
    await page.mouse.dblclick(word.x, word.y)
    await settle(page, 300)
    await page.keyboard.press('Shift+F10')
    await page.locator(`${MENU}.ezco-mde-selection-menu`).waitFor({ timeout: 5000 })
    await settle(page, 300)
    // The paragraph whose words are selected: the second of the note's.
    const block = '.ezco-mde-body > p:nth-of-type(2)'
    await openFold(page, 'Turn into heading', 'Heading 1')
    await shoot('6-selection-{c}-heading', await menuClip(page, [block]))
    await closeMenus(page)

    // ---- The block menu (left as it was): a press on a paragraph's handle,
    // then a row pointed at.
    await para.click({ position: { x: 30, y: 8 } })
    await settle(page, 300)
    await page.locator('.ezco-mde-block-action-btn').first().click({ position: { x: 8, y: 8 } }).catch(async () => page.keyboard.press('Control+Slash'))
    await page.locator(`${MENU}.ezco-mde-block-action-menu`).waitFor({ timeout: 5000 })
    await settle(page, 300)
    await shoot('6-block-{c}-open', await menuClip(page, [block]))
    await rowNamed(page, 'Numbered list').hover()
    await settle(page, 200)
    await shoot('6-block-{c}-hover', await menuClip(page, [block]))
    await closeMenus(page)
})
