// SPDX-License-Identifier: AGPL-3.0-only
// Item 6a's shots: the doodle surface, before and after it stopped wearing
// a code window's chrome (mission 10).
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node 6-doodle.mjs --base http://127.0.0.1:5175/ --suffix before|after [--only dark-narrow]
//
// Light and dark, 1400 and 700: the doodle at rest with a few strokes drawn
// by the pointer, a tool pointed at, a tool holding the keyboard's focus
// (Tab from the sheet), the file's name being renamed, the brush's panel
// open, and the whole window.
//
// Not shot: the colour picker's own dialog. It is the platform's (a native
// `<input type="color">`), a window of the browser's that a page's
// screenshot does not hold.
import { eachCondition, boxAround, settle, MAP } from './6-lib.mjs'

const WINDOW = '.cm-editor[data-doodle]'
const TOOLS = '.ezco-mde-doodle-tools'

await eachCondition(MAP, async (page, _condition, shoot) => {
    const sheet = page.locator('.ezco-mde-doodle-sheet').first()
    await sheet.waitFor({ timeout: 15_000 })
    await sheet.scrollIntoViewIfNeeded()
    const box = await sheet.boundingBox()

    // Three trees and a path, drawn as a person draws them.
    const stroke = async (points) => {
        await page.mouse.move(box.x + points[0][0] * box.width, box.y + points[0][1] * box.height)
        await page.mouse.down()
        for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x * box.width, box.y + y * box.height, { steps: 6 })
        await page.mouse.up()
    }
    const circle = (cx, cy, r) => Array.from({ length: 25 }, (_, i) => [cx + r * Math.cos((i / 24) * 2 * Math.PI), cy + r * 1.6 * Math.sin((i / 24) * 2 * Math.PI)])
    await stroke(circle(0.2, 0.35, 0.06))
    await stroke(circle(0.45, 0.3, 0.07))
    await stroke(circle(0.72, 0.4, 0.05))
    await stroke([[0.05, 0.85], [0.3, 0.75], [0.55, 0.8], [0.8, 0.7], [0.95, 0.72]])
    await page.waitForFunction(() => document.querySelectorAll('.ezco-mde-doodle-sheet g path').length >= 4, null, { timeout: 5000 })

    // The window with the gutter beside it (where a code window's mark
    // stood) and the paragraph over it.
    const clip = () => boxAround(page, [WINDOW, `${WINDOW} .ezco-mde-doodle-brush`], { l: 72, t: 56, r: 24, b: 24 })
    /** The tools' row alone, a little of the sheet over it. */
    const toolsClip = () => boxAround(page, [TOOLS, `${WINDOW} .ezco-mde-doodle-brush`], { l: 24, t: 72, r: 24, b: 24 })

    // ---- At rest: the pointer away, the note's first line holding the caret.
    await page.locator('.ezco-mde-body > p').first().click({ position: { x: 4, y: 8 } })
    await page.mouse.move(box.x + box.width + 4, 60)
    await settle(page, 400)
    await shoot('6-doodle-{c}-rest', await clip())
    await shoot('6-doodle-{c}-whole')

    // ---- A tool pointed at: the widest line.
    await page.locator(`${TOOLS} .ezco-mde-doodle-width`).last().hover()
    await settle(page, 200)
    await shoot('6-doodle-{c}-hover', await toolsClip())

    // ---- A tool with the keyboard's focus: the sheet focused (a press on
    // it would draw a dot), then Tab twice.
    await sheet.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.mouse.move(box.x + box.width + 4, 60)
    await settle(page, 200)
    await shoot('6-doodle-{c}-focus', await toolsClip())

    // ---- The file's name being renamed (item 6's fix round; nothing to
    // shoot on a tree before it): Tab on from the tools to the name, the
    // row's last stop, and Enter. Escape puts the name back.
    const name = page.locator(`${TOOLS} button.ezco-mde-doodle-name`)
    if (await name.count()) {
        await name.focus()
        await page.keyboard.press('Enter')
        await page.locator(`${TOOLS} .ezco-mde-doodle-name-field`).waitFor({ timeout: 3000 })
        await settle(page, 200)
        await shoot('6-doodle-{c}-rename', await toolsClip())
        await page.keyboard.press('Escape')
        await settle(page, 200)
    }

    // ---- The brush's panel open (a press on the brush).
    await page.locator(`${TOOLS} .ezco-mde-doodle-brush-button`).click()
    await page.mouse.move(box.x + box.width + 4, 60)
    await settle(page, 300)
    await shoot('6-doodle-{c}-brush', await clip())
})
