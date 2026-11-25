// SPDX-License-Identifier: AGPL-3.0-only
// Item B's shots: every surface of the editor's chrome in both designs
// (`lines`, today's; `none`, borderless), both themes, wide and narrow
// (mission 11).
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node B.mjs --base http://127.0.0.1:5182/ --out <dir> \
//       [--scene menu,palette] [--only none-dark] [--design lines] [--jobs 4]
//
// Files are named `B-<surface>-<lines|none>-<theme>[-narrow][-<state>].png`:
// the pair `lines`/`none` is this item's before and after, taken from one
// tree by the setting `appearance.borders`. `--out` has no default: say
// where the pictures go (the hand-off's are `/work/handoff/shots-11`).
//
// A scene is one surface, opened as a person opens it (a key, a press,
// typed text) on a fresh page, so no scene sees another's state.
// `SCENES` is exported: the census (B-census.mjs) walks the same scenes
// and counts the lines each draws.
//
// Not shot, and why: the AI dialog (`.ezco-mde-ai`: the demo does not turn
// the extension on), a provider's player and a PDF frame (they load from
// the network), the colour picker and a `<select>`'s open list (native
// windows a page's screenshot does not hold).
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CONDITIONS, EMBEDS, NOTE, MAP, PLAN, TALKS, boxAround, flag, launch, open, opt, rectOfWords, rest, select, settle, show, still, wanted } from './B-lib.mjs'

const BODY = '.ezco-mde-pane-body:not([hidden]) .ezco-mde-body'
const mod = 'Control'

const HEAD = '.ezco-mde-pane.is-focused > .ezco-mde-pane-head'
/** The shown tab's bar in it (a head holds a bar per tab, the others hidden). */
const BAR = `${HEAD} .ezco-mde-pane-bar:not([hidden])`

/** Two more tabs after the one the scene opened, the last of them shown.
 *  (Never a switch back to an earlier tab: after one, where "+" comes to
 *  rest depends on when the strip measured, 43px apart from run to run.) */
async function moreTabs(page, files) {
    for (const file of files) {
        await page.evaluate((p) => window.workspace.open(p, { newTab: true }), file)
        await page.waitForFunction((p) => window.editor?.storage.persistence?.options.filepath === p && window.editor.getText().length > 0, file, { timeout: 30_000 })
    }
    await still(page, `${BAR} .cm-toolbar-tab-add`)
    await settle(page, 300)
}

/** The caret at the end of the note's last paragraph, on a new empty line. */
async function newLine(page) {
    await page.evaluate(() => window.editor.commands.focus('end'))
    await page.keyboard.press('Enter')
    await settle(page, 150)
}

/** The block of the note holding `selector`, scrolled to the frame's middle. */
async function bring(page, selector) {
    await page.locator(selector).first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await settle(page, 200)
}

/**
 * The scenes. `run(page, condition, shoot)` drives the page and calls
 * `shoot(state, clip)` for each picture (`state` may be empty); the
 * census calls `run` with a `shoot` that counts instead. `query` is the
 * demo's page (`?tabs&nopeer` unless the surface needs sharing), `note`
 * the file open first, `narrow: false` leaves the 700px condition out.
 */
export const SCENES = [
    {
        name: 'window',
        what: 'The whole window: a note with a callout, a table, a code window, a doodle and a comment thread',
        async run(page, c, shoot) {
            await rest(page)
            await shoot('')
            await bring(page, `${BODY} .cm-editor[data-doodle]`)
            await rest(page)
            await shoot('lower')
        },
    },
    {
        name: 'table-callout',
        what: 'A callout and a table: their lines are the writer’s content',
        async run(page, c, shoot) {
            await rest(page)
            await shoot('', await boxAround(page, [`${BODY} .ezco-mde-callout`, `${BODY} table`], { l: 72, t: 24, r: 24, b: 24 }))
        },
    },
    {
        name: 'code',
        what: 'A code window: two fences as tabs, the caret in the code; then its field’s list',
        async run(page, c, shoot) {
            await bring(page, `${BODY} .cm-editor[data-fence]:not([data-doodle])`)
            const clip = () => boxAround(page, [`${BODY} .cm-editor[data-fence]:not([data-doodle]):not([data-tab-hidden="true"])`], { l: 72, t: 40, r: 24, b: 24 })
            await rest(page)
            await shoot('', await clip())
            await page.locator(`${BODY} .cm-editor[data-fence]:not([data-doodle]) .cm-line`).nth(1).click()
            // The pointer off the code: over it, the language server's
            // hover card comes when it likes.
            await page.mouse.move(page.viewportSize().width - 3, page.viewportSize().height - 3)
            await settle(page, 300)
            await shoot('focus', await clip())
            // The field of the shown tab, pressed: the list of files and commands.
            await page.locator(`${BODY} .cm-editor[data-fence]:not([data-doodle]) .cm-toolbar-input`).first().click()
            await page.locator(`${BODY} .cm-editor[data-fence] .cm-search-results .cm-search-result`).first().waitFor({ timeout: 8000 })
            await settle(page, 300)
            await shoot('list', await boxAround(page, [`${BODY} .cm-editor[data-fence]:not([data-doodle]):not([data-tab-hidden="true"])`, `${BODY} .cm-editor[data-fence] .cm-search-results`], { l: 72, t: 40, r: 24, b: 24 }))
        },
    },
    {
        name: 'doodle',
        what: 'The doodle frame: the sheet, its tools, the brush’s panel',
        async run(page, c, shoot) {
            const WINDOW = `${BODY} .cm-editor[data-doodle]`
            await bring(page, WINDOW)
            const sheet = page.locator('.ezco-mde-doodle-sheet').first()
            const box = await sheet.boundingBox()
            const stroke = async (points) => {
                await page.mouse.move(box.x + points[0][0] * box.width, box.y + points[0][1] * box.height)
                await page.mouse.down()
                for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x * box.width, box.y + y * box.height, { steps: 6 })
                await page.mouse.up()
            }
            const circle = (cx, cy, r) => Array.from({ length: 25 }, (_, i) => [cx + r * Math.cos((i / 24) * 2 * Math.PI), cy + r * 1.6 * Math.sin((i / 24) * 2 * Math.PI)])
            await stroke(circle(0.2, 0.35, 0.06))
            await stroke(circle(0.45, 0.3, 0.07))
            await stroke([[0.05, 0.85], [0.3, 0.75], [0.55, 0.8], [0.8, 0.7], [0.95, 0.72]])
            await page.waitForFunction(() => document.querySelectorAll('.ezco-mde-doodle-sheet g path, .ezco-mde-doodle-sheet g line').length >= 3, null, { timeout: 5000 }).catch(() => {})
            const clip = () => boxAround(page, [WINDOW], { l: 72, t: 24, r: 24, b: 24 })
            await rest(page)
            await shoot('', await clip())
            await page.locator(`${WINDOW} .ezco-mde-doodle-brush-button`).click()
            await rest(page)
            await shoot('brush', await clip())
            const name = page.locator(`${WINDOW} button.ezco-mde-doodle-name`)
            if (await name.count()) {
                await name.focus()
                await page.keyboard.press('Enter')
                await page.locator(`${WINDOW} .ezco-mde-doodle-name-field`).waitFor({ timeout: 3000 })
                await settle(page, 200)
                await shoot('rename', await boxAround(page, [`${WINDOW} .ezco-mde-doodle-tools`, `${WINDOW} .ezco-mde-doodle-brush`], { l: 24, t: 72, r: 24, b: 24 }))
            }
        },
    },
    {
        name: 'menu-block',
        what: 'A block’s menu, opened from its mark in the margin',
        async run(page, c, shoot) {
            const r = await rectOfWords(page, 'Twelve trees')
            await page.mouse.move(r.left + 20, (r.top + r.bottom) / 2)
            await page.locator('.ezco-mde-block-action-btn').first().click()
            await page.locator('.ezco-mde-context-menu').first().waitFor({ timeout: 5000 })
            await page.keyboard.press('ArrowDown')
            await settle(page, 250)
            await shoot('', await boxAround(page, ['.ezco-mde-context-menu'], { l: 60, t: 60, r: 160, b: 40 }))
        },
    },
    {
        name: 'menu-selection',
        what: 'The selection’s menu with a nested list open beside it',
        async run(page, c, shoot) {
            await select(page, 'hawthorn hedge')
            await page.locator('.ezco-mde-selection-menu-btn').first().waitFor({ timeout: 5000 })
            await settle(page, 200)
            await shoot('button', await boxAround(page, ['.ezco-mde-selection-menu-btn'], { l: 220, t: 60, r: 120, b: 60 }))
            await page.locator('.ezco-mde-selection-menu-btn').first().click()
            await page.locator('.ezco-mde-context-menu').first().waitFor({ timeout: 5000 })
            const fold = page.locator('.ezco-mde-context-menu [aria-haspopup="menu"], .ezco-mde-context-menu .has-submenu').first()
            if (await fold.count()) {
                await fold.hover()
                await page.keyboard.press('ArrowRight')
            }
            await settle(page, 300)
            await shoot('', await boxAround(page, ['.ezco-mde-context-menu'], { l: 60, t: 80, r: 60, b: 40 }))
        },
    },
    {
        name: 'menu-app',
        what: 'The window’s menu: a segmented control, rows with keys, the build’s line',
        async run(page, c, shoot) {
            await rest(page)
            await page.locator('.ezco-mde-app-menu-button').click()
            await page.locator('.ezco-mde-app-menu').waitFor({ timeout: 5000 })
            await page.locator('.ezco-mde-app-menu [role="menuitem"]').filter({ hasText: 'Command palette' }).hover()
            await settle(page, 250)
            await shoot('', await boxAround(page, ['.ezco-mde-app-menu', '.ezco-mde-app-menu-button'], { l: 80, t: 12, r: 12, b: 40 }))
        },
    },
    {
        name: 'palette',
        what: 'The bar’s field with its list: files, then commands',
        async run(page, c, shoot) {
            await page.evaluate(() => window.editor.commands.focus('start'))
            await page.keyboard.press(`${mod}+p`)
            await page.locator('.ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result').first().waitFor({ timeout: 8000 })
            await still(page, '.ezco-mde-pane-bar:not([hidden]) .cm-search-results')
            await settle(page, 300)
            const clip = () => boxAround(page, ['.ezco-mde-pane-bar:not([hidden]) .cm-search-results', '.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input-container'], { l: 140, t: 12, r: 200, b: 40 })
            await shoot('', await clip())
            await page.keyboard.press('Escape')
            await page.evaluate(() => window.editor.commands.focus('start'))
            await settle(page, 200)
            await page.keyboard.press(`${mod}+Shift+p`)
            await settle(page, 400)
            await page.keyboard.type('side')
            await page.locator('.ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result').first().waitFor({ timeout: 8000 })
            await settle(page, 400)
            await shoot('commands', await clip())
        },
    },
    {
        name: 'popover-slash',
        what: 'The `/` menu at the caret',
        async run(page, c, shoot) {
            await newLine(page)
            await page.keyboard.type('/')
            await page.locator('.ezco-mde-slash-menu').waitFor({ timeout: 5000 })
            await still(page, '.ezco-mde-slash-menu')
            await settle(page, 300)
            await shoot('', await boxAround(page, ['.ezco-mde-slash-menu'], { l: 80, t: 80, r: 80, b: 24 }))
        },
    },
    {
        name: 'popover-wikilink',
        what: 'The `[[` menu at the caret',
        async run(page, c, shoot) {
            await newLine(page)
            await page.keyboard.type('See [[Or')
            await page.locator('.ezco-mde-wikilink-menu').waitFor({ timeout: 5000 })
            await still(page, '.ezco-mde-wikilink-menu')
            await settle(page, 300)
            await shoot('', await boxAround(page, ['.ezco-mde-wikilink-menu'], { l: 120, t: 80, r: 80, b: 24 }))
        },
    },
    {
        name: 'popover-emoji',
        what: 'The emoji picker: its search field, grid and foot',
        async run(page, c, shoot) {
            await newLine(page)
            await page.keyboard.type('Ripe :app')
            await page.locator('.ezco-mde-emoji-menu').waitFor({ timeout: 15_000 })
            await still(page, '.ezco-mde-emoji-menu')
            await settle(page, 400)
            await shoot('', await boxAround(page, ['.ezco-mde-emoji-menu'], { l: 120, t: 80, r: 80, b: 24 }))
        },
    },
    {
        name: 'popover-link',
        what: 'A link’s popover: its field and buttons',
        async run(page, c, shoot) {
            const r = await rectOfWords(page, 'nursery')
            await page.mouse.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
            await page.keyboard.press(`${mod}+k`)
            await page.locator('.ezco-mde-link-popover').waitFor({ timeout: 5000 })
            await still(page, '.ezco-mde-link-popover')
            // The field holding the focus, its address selected: said
            // outright, since the popover's own focus lands a frame or
            // two after it is drawn.
            await page.locator('.ezco-mde-link-popover-input').focus()
            await page.keyboard.press(`${mod}+a`)
            await settle(page, 400)
            await shoot('', await boxAround(page, ['.ezco-mde-link-popover'], { l: 160, t: 80, r: 160, b: 40 }))
        },
    },
    {
        name: 'comment-thread',
        what: 'A comment thread opened from its tag: the card under its words, the reply field',
        async run(page, c, shoot) {
            const tag = page.locator(`${BODY} .ezco-mde-comment-tag`).first()
            await tag.waitFor({ timeout: 15_000 })
            const at = await tag.boundingBox()
            await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
            // (Drawn, and placed under its words: a card has no box until then.)
            await page.waitForFunction(() => [...document.querySelectorAll('.ezco-mde-comment-card')].some((card) => { const r = card.getBoundingClientRect(); return r.height > 40 && r.top > 0 && r.bottom < innerHeight }), null, { timeout: 8000 })
            await rest(page)
            await settle(page, 500)
            const clip = () => boxAround(page, ['.ezco-mde-comment-card'], { l: 120, t: 110, r: 40, b: 40 })
            await shoot('', await clip())
            const field = page.locator('.ezco-mde-comment-card .ezco-mde-comment-reply > .ezco-mde-comment-reply-field').last()
            if (await field.count()) {
                await field.click()
                // The field becomes an editor a frame after the press: keys
                // typed before it holds the focus are lost.
                await page.waitForFunction(() => !!document.activeElement?.closest('.ezco-mde-comment-card') && document.activeElement.isContentEditable, null, { timeout: 5000 })
                await settle(page, 200)
                await page.keyboard.type('Thanks. Saturday it is.')
                await page.waitForFunction(() => [...document.querySelectorAll('.ezco-mde-comment-card')].some((card) => card.textContent.includes('Saturday it is.')), null, { timeout: 5000 })
                await settle(page, 700)
                await shoot('reply', await clip())
            }
        },
    },
    {
        name: 'comment-composer',
        what: 'The composer for a new comment, over the note by its words',
        async run(page, c, shoot) {
            await select(page, 'Twelve trees')
            await page.keyboard.press(`${mod}+Alt+m`)
            const DRAFT = '.ezco-mde-comment-card.is-draft'
            await page.waitForFunction((sel) => !!document.activeElement?.closest(sel), DRAFT, { timeout: 8000 })
            await page.keyboard.type('Thirteen, with the quince.')
            await settle(page, 300)
            await shoot('', await boxAround(page, [DRAFT], { l: 160, t: 110, r: 60, b: 40 }))
        },
    },
    {
        name: 'comments-panel',
        what: 'The comments panel beside the note',
        narrow: false,
        async run(page, c, shoot) {
            await page.locator(`${BODY} .ezco-mde-comment-tag`).first().waitFor({ timeout: 15_000 })
            await page.evaluate(() => window.editor.commands.toggleCommentsPanel())
            await page.locator('.ezco-mde-comment-margin .ezco-mde-comment-card').first().waitFor({ timeout: 8000 })
            await rest(page)
            await shoot('')
        },
    },
    {
        name: 'history',
        what: 'The history panel beside the note',
        narrow: false,
        async run(page, c, shoot) {
            await page.evaluate(() => window.editor.commands.focus('end'))
            await page.keyboard.type(' One more line for the log.')
            await page.keyboard.press(`${mod}+s`)
            await settle(page, 500)
            await page.evaluate(() => window.editor.commands.toggleHistoryPanel())
            await page.locator('.ezco-mde-history-entry').first().waitFor({ timeout: 10_000 })
            // At rest: opening the panel leaves the keyboard's focus on its
            // newest entry, whose ring is not a window nobody has touched.
            await page.evaluate(() => document.activeElement?.blur?.())
            await page.evaluate(() => document.querySelectorAll('.ezco-mde-pane-body').forEach((b) => (b.scrollTop = 0)))
            await rest(page)
            await shoot('')
        },
    },
    {
        name: 'embed',
        what: 'A note embedded in a note',
        note: EMBEDS,
        async run(page, c, shoot) {
            await page.locator(`${BODY} .ezco-mde-embed--note`).first().waitFor({ timeout: 8000 })
            await bring(page, `${BODY} .ezco-mde-embed--note`)
            await rest(page)
            await shoot('', await boxAround(page, [`${BODY} .ezco-mde-embed--note`], { l: 72, t: 60, r: 24, b: 40 }))
        },
    },
    {
        name: 'player',
        what: 'A provider’s player as its card, before it is loaded',
        note: TALKS,
        async run(page, c, shoot) {
            await page.locator(`${BODY} .ezco-mde-player-card`).first().waitFor({ timeout: 8000 })
            await rest(page)
            await shoot('', await boxAround(page, [`${BODY} .ezco-mde-player-card`], { l: 72, t: 60, r: 24, b: 60 }))
        },
    },
    {
        name: 'share',
        what: 'The share dialog: its groups, its field',
        query: '?tabs',
        async run(page, c, shoot) {
            await page.evaluate(() => window.editor.commands.focus('start'))
            await page.keyboard.press(`${mod}+Shift+p`)
            await page.locator('.ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result').first().waitFor({ timeout: 8000 })
            await page.keyboard.type('Share this')
            const row = page.locator('.ezco-mde-pane-bar:not([hidden]) .cm-search-result', { hasText: 'Share this note' }).first()
            await row.waitFor({ timeout: 8000 })
            await still(page, '.ezco-mde-pane-bar:not([hidden]) .cm-search-results')
            await row.click()
            await page.locator('.ezco-mde-share-dialog').waitFor({ timeout: 8000 })
            await page.mouse.move(page.viewportSize().width - 3, page.viewportSize().height - 3)
            await still(page, '.ezco-mde-share-dialog')
            await settle(page, 300)
            await shoot('', await boxAround(page, ['.ezco-mde-share-dialog'], { l: 60, t: 60, r: 60, b: 60 }))
        },
    },
    // ---- The window's own parts: the bar, the tabs, the side panel, a
    // split, the drawer, the settings page.
    {
        name: 'bar',
        what: 'The title row and tab bar: three tabs, the shown one, one pointed at, the keyboard’s ring',
        note: PLAN,
        async run(page, c, shoot) {
            await moreTabs(page, [MAP, NOTE])
            const clip = () => ({ x: 0, y: 0, width: Math.min(c.width, 760), height: 96 })
            await rest(page)
            await shoot('', clip())
            await page.locator(`${BAR} .cm-toolbar-tab:not(.cm-toolbar-tab-add)`).first().hover()
            await settle(page, 250)
            await shoot('hover', clip())
            await page.locator(`${HEAD} .ezco-mde-side-toggle:visible`).first().focus()
            await page.keyboard.press('Tab')
            await page.mouse.move(c.width - 3, 897)
            await settle(page, 250)
            await shoot('focus', clip())
        },
    },
    {
        name: 'side-panel',
        what: 'The side panel beside the note: the outline over the files',
        narrow: false,
        note: MAP,
        async run(page, c, shoot) {
            await page.evaluate(() => window.editor.commands.toggleFileTree())
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-files-item').first().waitFor({ timeout: 8000 })
            // At rest: the command leaves the keyboard's focus on the open
            // file's row, which is not a window nobody has touched.
            await page.evaluate(() => document.activeElement?.blur?.())
            await rest(page)
            await shoot('')
            const clip = () => boxAround(page, ['.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail'], { l: 24, t: 48, r: 120, b: 24 })
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-files-item').nth(1).hover()
            await settle(page, 250)
            await shoot('hover', await clip())
            // The keyboard on the open file's row: its ring.
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-files-item.is-current').first().focus()
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('ArrowUp')
            await page.mouse.move(c.width - 3, 897)
            await settle(page, 250)
            await shoot('focus', await clip())
        },
    },
    {
        name: 'tabs-side',
        what: 'The tabs as a list in the side panel: the shown tab, a row pointed at, the search pill in the bar',
        narrow: false,
        note: PLAN,
        async run(page, c, shoot) {
            await moreTabs(page, [NOTE, MAP])
            await page.evaluate(() => window.workspace.settings.set('layout.tabs', 'side'))
            await page.locator('.ezco-mde-side-tabs-row:visible').first().waitFor({ timeout: 10_000 })
            await rest(page)
            await shoot('')
            await page.locator('.ezco-mde-side-tabs-row:visible').nth(1).hover()
            await settle(page, 250)
            await shoot('hover', { x: 0, y: 0, width: 620, height: 420 })
            await page.locator('.ezco-mde-bar-search:visible').first().hover()
            await settle(page, 250)
            await shoot('pill', { x: 0, y: 0, width: c.width, height: 96 })
            // The three lists in one panel: the tabs, the outline, the files.
            await page.evaluate(() => window.editor.commands.toggleFileTree())
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-files-item').first().waitFor({ timeout: 8000 })
            await page.evaluate(() => document.activeElement?.blur?.())
            await rest(page)
            await shoot('files', { x: 0, y: 0, width: 620, height: 640 })
        },
    },
    {
        name: 'split',
        what: 'Two panes side by side: what tells them apart with no line between them',
        narrow: false,
        async run(page, c, shoot) {
            await page.evaluate(() => window.editor.commands.focus('start'))
            await page.keyboard.press(`${mod}+\\`)
            await page.waitForFunction(() => window.workspace.panes().length === 2, null, { timeout: 8000 })
            await page.evaluate((p) => window.workspace.open(p), PLAN)
            await page.waitForFunction((p) => window.editor?.storage.persistence?.options.filepath === p && window.editor.getText().length > 0, PLAN, { timeout: 30_000 })
            await rest(page)
            await shoot('')
            await shoot('seam', { x: Math.round(c.width / 2) - 260, y: 0, width: 520, height: 300 })
        },
    },
    {
        name: 'drawer',
        what: 'The side panel as a drawer over the note in a narrow window',
        wide: false,
        note: MAP,
        async run(page, c, shoot) {
            await rest(page)
            await page.locator(`${HEAD} .ezco-mde-side-toggle:visible`).first().click()
            await page.locator('.ezco-mde-rail.is-peek').first().waitFor({ timeout: 8000 })
            await page.mouse.move(c.width - 3, 897)
            await settle(page, 400)
            await shoot('')
        },
    },
    {
        name: 'settings',
        what: 'The settings page: its sidebar, its cards, a segmented control, switches, fields, keycaps',
        async run(page, c, shoot) {
            const PAGE = '.ezco-mde-pane-body:not([hidden]) .ezco-mde-settings-page'
            await page.evaluate(() => window.workspace.openSettings('appearance'))
            await page.locator(PAGE).waitFor({ timeout: 8000 })
            await rest(page)
            await shoot('')
            // (Advanced holds the host's row and what item D and C added: where
            // the notes are, the terminal's records.)
            for (const [section, state] of [['Typing', 'typing'], ['Shortcuts', 'shortcuts'], ['Advanced', 'advanced']]) {
                await page.locator(`${PAGE} [role="tab"]`).filter({ hasText: section }).first().click()
                await page.mouse.move(c.width - 3, 897)
                await settle(page, 400)
                await shoot(state)
            }
            // A field written in: the note's font, Custom…
            await page.locator(`${PAGE} [role="tab"]`).filter({ hasText: 'Appearance' }).first().click()
            const font = page.locator(`${PAGE} .ezco-mde-settings-row[data-path="editor.font"]`)
            await font.locator('select').selectOption({ label: 'Custom…' })
            await page.locator(`${PAGE} .ezco-mde-settings-field`).first().waitFor({ timeout: 5000 })
            await page.keyboard.type('Georgia')
            await page.mouse.move(c.width - 3, 897)
            await settle(page, 300)
            await shoot('field', await boxAround(page, [`${PAGE} .ezco-mde-settings-card`], { l: 24, t: 24, r: 24, b: 24 }))
        },
    },
    {
        name: 'host-screen',
        what: 'What stands in the editor’s place while there is no host (item D): the question before a page connects to icanhaz',
        query: '?host=icanhaz&nopeer',
        screen: true,
        narrow: false,
        async run(page, c, shoot) {
            await page.mouse.move(c.width - 3, 897)
            await shoot('', await boxAround(page, ['.ezco-host-screen-box'], { l: 120, t: 80, r: 120, b: 80 }))
        },
    },
    {
        name: 'single',
        what: 'The single editor (no workspace): its floating bar and list',
        query: '?notabs&nopeer',
        narrow: false,
        async run(page, c, shoot) {
            await rest(page)
            await shoot('', { x: 0, y: 0, width: c.width, height: 420 })
        },
    },
]

// ------------------------------------------------------------------------------
// The capture
// ------------------------------------------------------------------------------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const OUT = opt('--out', '')
    if (!OUT) throw new Error('--out <dir>: say where the shots go (the hand-off is /work/handoff/shots-11)')
    fs.mkdirSync(OUT, { recursive: true })
    const jobs = Number(opt('--jobs', '3'))
    const browser = await launch()
    const failed = []
    const work = []
    for (const scene of SCENES.filter((s) => wanted(s.name))) for (const condition of CONDITIONS) if ((scene.narrow !== false || condition.width >= 1000) && (scene.wide !== false || condition.width < 1000)) work.push({ scene, condition })
    const one = async ({ scene, condition }) => {
        let context
        try {
            const opened = await open(browser, condition, { note: scene.note ?? NOTE, query: scene.query, screen: scene.screen })
            context = opened.context
            const shoot = async (state, clip) => {
                const file = `B-${scene.name}-${condition.tag}${state ? `-${state}` : ''}.png`
                await opened.page.screenshot({ path: path.join(OUT, file), ...(clip ? { clip } : {}) })
                console.log('wrote', file)
            }
            await scene.run(opened.page, condition, shoot)
        } catch (error) {
            failed.push(`${scene.name} ${condition.tag}: ${String(error.message).split('\n')[0]}`)
            console.error('FAILED', scene.name, condition.tag, String(error.message).split('\n')[0])
        } finally {
            await context?.close().catch(() => {})
        }
    }
    await Promise.all(Array.from({ length: jobs }, async () => { while (work.length) await one(work.shift()) }))
    await browser.close()
    if (failed.length) {
        console.error(`\n${failed.length} scene(s) failed:\n  ${failed.join('\n  ')}`)
        process.exitCode = 1
    }
    void flag
    void MAP
    void PLAN
    void show
}
