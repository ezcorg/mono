// SPDX-License-Identifier: AGPL-3.0-only
// Item 1's shots: the title bar's theme toggle before, and after it the
// menu's button, the menu and the settings page (mission 10).
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node 1-menu-settings.mjs --base http://127.0.0.1:5175/ --suffix before|after [--only dark-narrow]
//
// The demo's workspace, drawn as eznote draws it (6-lib.mjs). Light and
// dark, 1400 and 700 (and the menu at 480). Driven as a person does: the
// button pointed at, reached by Tab, pressed; the menu opened both ways
// (the pointer: nothing chosen; the keys: the first row has them); the
// settings page by the menu's row, its sections by a press (the chosen
// one filled, no ring) and by the arrows (the ring).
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
    // ---- At rest: the title bar's end, and the whole window. The
    // pointer parked off the note (over it, the block under it shows its
    // bar) and the note without the caret (with it, its block's mark in
    // the margin is lit): as the window is before anything is touched.
    await page.mouse.move(condition.width - 4, 896)
    await page.evaluate(() => window.editor?.commands.blur())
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
    // keyboard, shown as the ring on its chosen segment.
    await page.keyboard.press('Enter')
    await page.locator(MENU).waitFor({ timeout: 5000 })
    await settle(page, 300)
    await shoot('1-menu-{c}-open-keys', await menuClip(page))
    await page.keyboard.press('Escape')
    await page.locator(MENU).waitFor({ state: 'detached', timeout: 5000 })

    // ---- Opened by the pointer, which then rests on the button: nothing
    // chosen, no ring. Then a row pointed at.
    await page.locator(BUTTON).click()
    await page.locator(MENU).waitFor({ timeout: 5000 })
    await settle(page, 300)
    await shoot('1-menu-{c}-open', await menuClip(page))
    await shoot('1-window-{c}-menu')
    await page.locator(`${MENU} [role="menuitem"]`).filter({ hasText: 'Command palette' }).hover()
    await settle(page, 200)
    await shoot('1-menu-{c}-hover', await menuClip(page))
    await page.keyboard.press('Escape')
    await settle(page, 200)

    // ---- The settings page: opened from the menu's row, as a tab.
    await page.locator(BUTTON).click()
    await page.locator(`${MENU} [role="menuitem"]`).filter({ hasText: 'Settings…' }).click()
    await page.locator(PAGE).waitFor({ timeout: 5000 })
    await settle(page, 400)
    const narrow = condition.width < 1000
    const dark = condition.theme === 'dark'
    /** The page (its sidebar and its pane) and the bar over it (the
     *  Settings tab). */
    const pageClip = async () => {
        const box = await boxAround(page, [PAGE], { l: 0, t: 0, r: 0, b: 0 })
        return box ? { x: box.x, y: 0, width: box.width, height: box.y + box.height } : undefined
    }
    const section = (name) => page.locator(`${PAGE} [role="tab"]`).filter({ hasText: name }).click()
    // As it opens: the first section chosen (its fill), no ring anywhere.
    await shoot('1-window-{c}-settings')
    // Every section in light at 1400; four of them in dark; three at 700
    // (the sections as pills: the first, one from the middle, the last, so
    // the row's fade is seen at each edge).
    const names = await page.locator(`${PAGE} [role="tab"]`).allTextContents()
    for (const name of names) {
        const id = name.toLowerCase().replace(/[^a-z]+/g, '-')
        if (narrow ? !['appearance', 'typing', 'advanced'].includes(id) : dark && !['appearance', 'layout', 'typing', 'shortcuts'].includes(id)) continue
        await section(name)
        await page.mouse.move(4, 400)
        await settle(page, 250)
        await shoot(`1-settings-{c}-${id}`, await pageClip())
        // The Shortcuts section is longer than the window: its end too
        // (where a key is changed), once.
        if (id === 'shortcuts' && !narrow && !dark) {
            await page.locator(`${PAGE} .ezco-mde-settings-group`).last().scrollIntoViewIfNeeded()
            await settle(page, 250)
            await shoot('1-settings-{c}-shortcuts-end', await pageClip())
        }
    }

    // ---- The keyboard on the sidebar: the page opened again from the
    // menu (the focus is the page's own), then ↓: the next section chosen
    // and ringed.
    await section('Appearance')
    await page.locator(BUTTON).click()
    await page.locator(`${MENU} [role="menuitem"]`).filter({ hasText: 'Settings…' }).click()
    await page.locator(MENU).waitFor({ state: 'detached', timeout: 5000 })
    await page.waitForFunction((sel) => document.activeElement?.matches(sel), PAGE, { timeout: 5000 })
    await page.keyboard.press('ArrowDown')
    await page.mouse.move(4, 400)
    await settle(page, 250)
    await shoot('1-settings-{c}-sidebar-keys', await pageClip())

    // ---- The note's font as Custom…: the field under the row, typed in.
    if (!narrow) {
        await section('Appearance')
        const font = page.locator(`${PAGE} .ezco-mde-settings-row[data-path="editor.font"]`)
        await font.locator('select').selectOption({ label: 'Custom…' })
        await page.keyboard.type('Georgia')
        await page.keyboard.press('Enter')
        await page.mouse.move(4, 400)
        await settle(page, 400)
        await shoot('1-settings-{c}-font-custom', await pageClip())
        await font.locator('select').selectOption({ label: 'Default (Source Serif 4)' })
        await font.hover()
        await font.locator('.ezco-mde-settings-reset').click()
        await settle(page, 300)
    }

    // ---- A switch with the keyboard's focus (Typing: Tab from the
    // section's row in the sidebar).
    await section('Typing')
    await page.keyboard.press('Tab')
    await settle(page, 200)
    await shoot('1-settings-{c}-switch-focus', await pageClip())

    // ---- Reset: a switch flipped (Space), its row pointed at.
    await page.keyboard.press('Space')
    await settle(page, 500)
    await page.locator(`${PAGE} .ezco-mde-settings-row`).first().hover()
    await settle(page, 300)
    await shoot('1-settings-{c}-reset', await pageClip())
    await page.locator(`${PAGE} .ezco-mde-settings-reset`).first().click()
    await settle(page, 400)

    // ---- A pop-up with the keyboard's focus (Notes: what the folded line
    // shows). Its open list is not shot: it is the platform's own, a
    // window of the browser's that a page's screenshot does not hold.
    if (!narrow) {
        await section('Notes')
        await page.keyboard.press('Tab')
        await page.keyboard.press('Tab')
        await page.keyboard.press('Tab')
        await settle(page, 300)
        await shoot('1-settings-{c}-select-focus', await pageClip())
    }
})

// ---- The menu in a 480px window.
if (SUFFIX !== 'before' && phone.length) {
    await eachCondition(PLAN, async (page, _condition, shoot) => {
        if (!(await page.locator(BUTTON).count())) return
        await page.locator(BUTTON).click()
        await page.locator(MENU).waitFor({ timeout: 5000 })
        await settle(page, 300)
        await shoot('1-menu-{c}-open')
        // ---- The settings page at 480px: the pills, the cards, a row's
        // control beside its label still.
        await page.locator(`${MENU} [role="menuitem"]`).filter({ hasText: 'Settings…' }).click()
        await page.locator(PAGE).waitFor({ timeout: 5000 })
        await page.mouse.move(476, 896)
        await settle(page, 400)
        await shoot('1-settings-{c}-appearance')
    }, phone)
}
void CONDITIONS
