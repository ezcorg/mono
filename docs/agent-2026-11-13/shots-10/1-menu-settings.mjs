// SPDX-License-Identifier: AGPL-3.0-only
// Item 1's shots: the title bar's theme toggle before, and after it the
// menu's button, the menu and the settings page (mission 10).
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node 1-menu-settings.mjs --base http://127.0.0.1:5175/ --suffix before|after [--only dark-narrow]
//
// The demo's workspace, drawn as eznote draws it (6-lib.mjs). Light and
// dark, 1400 and 700 (and the menu at 480). Driven as a person does: the
// button pointed at, reached by Tab, pressed; the menu's rows by the
// arrows; the settings page by the menu's row, its sections by a press.
// On a tree from before the item only the first scene exists (the toggle
// where the button stands now).
//
// eznote's four title rows are shot from its browser suite
// (src/apps/eznote/src/title-row-shots.browser.tsx).
import { eachCondition, boxAround, settle, CONDITIONS, PLAN, SUFFIX } from './6-lib.mjs'

const BUTTON = '.ezco-mde-app-menu-button'
const MENU = '.ezco-mde-app-menu'
const PAGE = '.ezco-mde-settings-page'
/** What stands at the title bar's end: the button, or the toggle before it. */
const END = `${BUTTON}, .theme-toggle`
const endClip = (page) => boxAround(page, [END], { l: 300, t: 12, r: 12, b: 48 })

/** The 480px window too, for the menu alone (it must stay inside it). */
const PHONE = [
    { theme: 'light', width: 480, tag: '-480' },
    { theme: 'dark', width: 480, tag: '-480' },
]
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : ''
const phone = PHONE.filter((c) => !ONLY || `${c.theme}${c.tag}`.includes(ONLY))

/** The button reached by the keyboard: focused, then away and back by
 *  Tab, so the ring is the keyboard's. */
async function tabTo(page) {
    await page.locator(BUTTON).focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await page.waitForFunction((sel) => document.activeElement?.matches(sel), BUTTON, { timeout: 3000 })
}
const menuClip = (page) => boxAround(page, [MENU, BUTTON], { l: 80, t: 12, r: 12, b: 32 })

await eachCondition(PLAN, async (page, condition, shoot) => {
    // ---- At rest: the title bar's end, and the whole window.
    await page.mouse.move(200, 400)
    await settle(page, 300)
    await shoot('1-button-{c}-rest', await endClip(page))
    await shoot('1-window-{c}-rest')
    if (SUFFIX === 'before' || !(await page.locator(BUTTON).count())) return

    // ---- The button pointed at, and with the keyboard's focus.
    await page.locator(BUTTON).hover()
    await settle(page, 300)
    await shoot('1-button-{c}-hover', await endClip(page))
    await page.mouse.move(200, 400)
    await tabTo(page)
    await settle(page, 200)
    await shoot('1-button-{c}-focus', await endClip(page))

    // ---- The menu, opened from the keys (Enter): the Theme row has the
    // keyboard. Then a row pointed at.
    await page.keyboard.press('Enter')
    await page.locator(MENU).waitFor({ timeout: 5000 })
    await settle(page, 300)
    await shoot('1-menu-{c}-open', await menuClip(page))
    await shoot('1-window-{c}-menu')
    await page.locator(`${MENU} [role="menuitem"]`).filter({ hasText: 'Command palette' }).hover()
    await settle(page, 200)
    await shoot('1-menu-{c}-hover', await menuClip(page))
    await page.keyboard.press('Escape')
    await settle(page, 200)
})

// ---- The menu in a 480px window.
if (SUFFIX !== 'before' && phone.length) {
    await eachCondition(PLAN, async (page, _condition, shoot) => {
        if (!(await page.locator(BUTTON).count())) return
        await tabTo(page)
        await page.keyboard.press('Enter')
        await page.locator(MENU).waitFor({ timeout: 5000 })
        await settle(page, 300)
        await shoot('1-menu-{c}-open')
        await page.keyboard.press('Escape')
    }, phone)
}
void CONDITIONS
void PAGE
