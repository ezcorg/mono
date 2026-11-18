// SPDX-License-Identifier: AGPL-3.0-only
// The spec's state matrix as real renders: rows of the real demo, with the
// system's override injected, in each state (rest, hover, current, selected,
// focus, disabled), light and dark, each an element screenshot; and a
// row's measurements for the anatomy. Writes shots/state-<state>-<theme>.png
// and shots/state-anatomy.json.
//
//   node states.mjs
import fs from 'node:fs'
import path from 'node:path'
import { launch, openWorkspace, settle, OUT, WIDE } from './lib.mjs'
import { MAIN } from './vault.mjs'

const override = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../system/override.css'), 'utf8')
const context = await launch(WIDE)
const out = (f) => path.join(OUT, f)
// A row and its neighbours: the shot is the row's box with a margin.
const around = async (page, locator, file) => {
    const b = await locator.boundingBox()
    await page.screenshot({ path: out(file), clip: { x: Math.max(0, b.x - 8), y: b.y - 6, width: b.width + 16, height: b.height + 12 } })
}
try {
    for (const theme of ['light', 'dark']) {
        const page = await openWorkspace(context, { dark: theme === 'dark', path: MAIN })
        await page.addStyleTag({ content: override })
        await page.evaluate(() => window.editor.commands.toggleFileTree())
        await settle(page, 600)
        const row = (name) => page.locator('.ezco-mde-files-item', { hasText: name }).first()
        await page.mouse.move(1400, 880)
        await around(page, row('Soil tests'), `state-rest-${theme}.png`)
        await row('Soil tests').hover()
        await settle(page, 250)
        await around(page, row('Soil tests'), `state-hover-${theme}.png`)
        await page.mouse.move(1400, 880)
        await settle(page, 200)
        await around(page, row('Pruning plan'), `state-current-${theme}.png`)
        // The current row with the keyboard on it: the tint stays, the ring on it.
        await row('Pruning plan').focus()
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowUp')
        await settle(page, 200)
        await around(page, row('Pruning plan'), `state-currentfocus-${theme}.png`)
        // Focus by the keys, as a person reaches it.
        await row('Pruning plan').focus()
        await page.keyboard.press('ArrowDown')
        await settle(page, 200)
        await around(page, row('Soil tests'), `state-focus-${theme}.png`)
        // Selected: a menu's chosen row (the block menu, its first row by the keys).
        await page.locator('.ezco-mde-body p', { hasText: 'The orchard needs' }).first().click({ position: { x: 30, y: 8 } })
        await page.keyboard.press('Control+Slash')
        await settle(page, 400)
        const menu = page.locator('.ezco-mde-context-menu').last()
        if (await menu.count()) {
            await page.keyboard.press('ArrowDown')
            await settle(page, 200)
            const chosen = menu.locator('.ezco-mde-context-menu-item:focus')
            if (await chosen.count()) await around(page, chosen, `state-selected-${theme}.png`)

            // Disabled: a real menu row given aria-disabled by the script
            // (no menu row is disabled in this note), shot as the sheet draws it.
            const other = menu.locator('.ezco-mde-context-menu-item').nth(3)
            await other.evaluate((el) => el.setAttribute('aria-disabled', 'true'))
            await around(page, other, `state-disabled-${theme}.png`)
            await page.keyboard.press('Escape')
            // A menu row pointed at, in a menu opened by the pointer (the
            // block's handle): hover, apart from the keyboard's row. (In a menu
            // the keys have been used in, the browser keeps :focus-visible on
            // a pointed-at row: the CSS stand-in fails there; the page says so.)
            await page.keyboard.press('Escape')
            const para = page.locator('.ezco-mde-body p', { hasText: 'The orchard needs' }).first()
            await para.hover()
            await settle(page, 300)
            const handle = page.locator('.ezco-mde-block-icon:visible, .ezco-mde-block-action-btn:visible').first()
            if (await handle.count()) {
                await handle.click()
                await settle(page, 400)
                const pmenu = page.locator('.ezco-mde-context-menu').last()
                const pointed = pmenu.locator('.ezco-mde-context-menu-item').nth(5)
                await pointed.hover()
                await settle(page, 250)
                await around(page, pointed, `state-menuhover-${theme}.png`)
                await page.keyboard.press('Escape')
            }
        }
        if (theme === 'light') {
            // The anatomy: what the DOM says of a tree row's box.
            const m = await row('Soil tests').evaluate((el) => {
                const r = el.getBoundingClientRect(), s = getComputedStyle(el)
                const name = el.querySelector('.ezco-mde-files-name').getBoundingClientRect()
                const icon = el.querySelector('.ezco-mde-files-icon').getBoundingClientRect()
                return { height: r.height, padTop: s.paddingTop, padBottom: s.paddingBottom, padStart: s.paddingInlineStart, padEnd: s.paddingRight, radius: s.borderTopLeftRadius, gap: s.columnGap, lineHeight: getComputedStyle(el.querySelector('.ezco-mde-files-name')).lineHeight, fontSize: s.fontSize, nameLeft: name.left - r.left, iconLeft: icon.left - r.left, iconWidth: icon.width }
            })
            fs.writeFileSync(out('state-anatomy.json'), JSON.stringify(m, null, 1))
            console.log('anatomy', JSON.stringify(m))
        }
        console.log('states', theme)
    }
} finally {
    await context.close()
}
