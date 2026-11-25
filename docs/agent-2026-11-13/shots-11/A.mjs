#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Mission 11, item A: the seven fixes, each as pictures of the demo
// (`pnpm dev` in src/typescript/markdown-editor), before and after from one
// script so the scenes are the same.
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node A.mjs --base http://127.0.0.1:5181 \
//       --out <dir> --suffix before|after [--only A2] [--only A6-row]
//
// `--out` has no default: mission 10's scripts wrote into the hand-off
// when run as documented. `--only` takes any part of a shot's name. Every
// scene opens a fresh context (an empty vault), writes one note of its own
// and drives the page by keys and the pointer. A scene that fails says so
// and the run goes on: the exit code is the number of scenes that failed.
//
// The real window (eznote under Xvfb and a headless sway) is `eznote.sh`
// beside this file.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const editorPkg = path.resolve(here, '../../../src/typescript/markdown-editor/package.json')
const { chromium } = createRequire(editorPkg)('playwright')
const args = process.argv.slice(2)
const arg = (name, fallback) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : fallback
}
const base = arg('--base', 'http://127.0.0.1:5181').replace(/\/$/, '')
const out = arg('--out', '')
const suffix = arg('--suffix', 'after')
const only = args.flatMap((a, i) => (a === '--only' ? [args[i + 1]] : []))
if (!out) {
    console.error('A.mjs: --out <dir> is required (there is no default)')
    process.exit(64)
}
fs.mkdirSync(out, { recursive: true })
const wanted = (name) => !only.length || only.some((part) => name.includes(part))
const after = suffix !== 'before'

/** The scene's note: one H1, paragraphs, two H2, a nested list of each
 *  kind, a callout and a table. */
const NOTE = 'Orchard plan.md'
const TEXT = `# Orchard plan

A year in the orchard, one season at a time.

## Winter

Prune the apple trees before the buds swell.

- Tools
  - Sharpen the saw
  - Oil the shears
- Orders
  1. New blades
  2. Grafting wax

## Spring

> [!note] Frost
> Cover the blossom on cold nights.

| Tree | Planted |
|---|---|
| Bramley | 2019 |
| Egremont | 2021 |

### Grafting

Whip and tongue on the young stock.
`
/** A longer note for the outline's scenes: each part more than a window
 *  tall, so any heading can be brought to the pane's top and be the
 *  current one. */
const PART = 'The work of the season, written out at length so that this part of the note is taller than the window it is read in. '.repeat(9)
const LONG = `# Orchard plan\n\n${PART}\n\n## Winter\n\n${PART}\n\n## Summer\n\n${PART}\n\n### Grafting\n\n${PART}\n\n### Thinning\n\n${PART}\n\n## Autumn\n\n${PART}\n`
const CODE = 'src/prune.ts'
const MENU = '.ezco-mde-context-menu'
const PAGE = '.ezco-mde-settings'
const TOGGLE = '.ezco-mde-side-toggle:visible'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN ?? '/work/bin/pw-chromium' })
let failed = 0

/** The demo at `width`, in `theme`: the workspace (`?tabs&nopeer`, the
 *  page mission 10's shots were taken on) unless `query` says otherwise,
 *  its header out of the picture, the scene's note shown. */
async function open({ width = 1400, height = 700, theme = 'light', query = '?tabs&nopeer', scale = 1, tabs = 'top', panel = true, extraTabs = true, text = TEXT } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, deviceScaleFactor: scale })
    const page = await context.newPage()
    page.on('pageerror', (e) => console.error('  page error:', e.message))
    await page.goto(`${base}/${query}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 30000 })
    await page.waitForTimeout(600)
    if (theme === 'dark') await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); window.editor.commands.setCodeblockTheme({ dark: true }) })
    await page.addStyleTag({ content: '.dev-header, .dev-output { display: none !important } .dev-page { padding-top: 12px !important }' })
    const workspace = await page.evaluate(() => !!window.workspace)
    await page.evaluate(async ([note, text, code]) => {
        const fs = window.editor.storage.persistence.options.fs
        await fs.mkdir('src', { recursive: true }).catch(() => {})
        await fs.writeFile(note, text)
        await fs.writeFile(code, 'export const prune = (tree: string) => `pruned ${tree}`\n')
    }, [NOTE, text, CODE])
    if (workspace) {
        // Three tabs: the demo's note, the scene's (shown), a code file.
        await page.evaluate(async ([note, code, extra]) => {
            window.workspace.open(note, { newTab: true })
            await new Promise((r) => setTimeout(r, 500))
            if (extra) {
                window.workspace.open(code, { newTab: true })
                await new Promise((r) => setTimeout(r, 500))
                const pane = window.workspace.panes()[0]
                pane.tabs.activate(pane.tabs.tabs()[1].id)
            }
        }, [NOTE, CODE, extraTabs])
    } else {
        await page.evaluate((note) => window.editor.storage.persistence.loadFile(note), NOTE)
    }
    await page.waitForFunction(() => window.editor.getText().includes('Orchard plan'), null, { timeout: 15000 })
    await page.waitForTimeout(400)
    if (tabs === 'side') await setting(page, 'layout.tabs', 'side')
    if (!panel) await setting(page, 'layout.sidePanel', false)
    await rest(page)
    return page
}
/** A setting written as the menu and the settings page write it. */
async function setting(page, key, value) {
    await page.evaluate(([key, value]) => (window.workspace?.settings ?? window.editor.storage.settings).set(key, value), [key, value])
    await page.waitForTimeout(700)
}
/** As the window is before anything is touched: the pointer off the note,
 *  the note at its top and without the caret. */
async function rest(page, ms = 350) {
    const size = page.viewportSize()
    await page.mouse.move(size.width - 6, size.height - 6)
    await page.evaluate(() => { for (const body of document.querySelectorAll('.ezco-mde-pane-body')) body.scrollTop = 0 })
    await page.waitForTimeout(ms)
}
const blur = (page) => page.evaluate(() => { window.editor?.commands.blur(); if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
async function shoot(page, name, clip) {
    if (!wanted(name)) return
    await page.screenshot({ path: path.join(out, `${name}-${suffix}.png`), ...(clip ? { clip } : {}) })
    console.log(`${name}-${suffix}.png`)
}
/** A clip from the window's top-left corner (8px of the page round it). */
async function corner(page, width, height) {
    const box = await page.locator('.mac-window').first().boundingBox()
    const view = page.viewportSize()
    const x = Math.max(0, box.x - 8), y = Math.max(0, box.y - 8)
    return { x, y, width: Math.min(width, view.width - x), height: Math.min(height, view.height - y) }
}
/** The box round what `selectors` match, padded, kept inside the view. */
async function around(page, selectors, pad = 16) {
    const boxes = []
    for (const selector of selectors) for (const el of await page.locator(selector).all()) {
        const box = await el.boundingBox().catch(() => null)
        if (box && box.width && box.height) boxes.push(box)
    }
    if (!boxes.length) return undefined
    const view = page.viewportSize()
    const x0 = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad), y0 = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad)
    const x1 = Math.min(view.width, Math.max(...boxes.map((b) => b.x + b.width)) + pad), y1 = Math.min(view.height, Math.max(...boxes.map((b) => b.y + b.height)) + pad)
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}
/** A scene, named for `--only`; its failure is said and counted. */
async function scene(name, run) {
    if (!wanted(name)) return
    let page
    try {
        page = await run((p) => (page = p))
    } catch (error) {
        failed++
        console.error(`FAILED ${name}: ${String(error.message ?? error).split('\n')[0]}`)
    } finally {
        await page?.context().close().catch(() => {})
    }
}
/** The caret put in the block whose text has `text`: before the words,
 *  with `chars` of them selected, or (a negative `chars`) after them. The
 *  note focused. */
async function caretIn(page, text, chars = 0) {
    await page.evaluate(([text, chars]) => {
        const editor = window.editor
        let at = null
        editor.state.doc.descendants((node, pos) => {
            if (at === null && node.isTextblock && node.textContent.includes(text)) at = pos + 1 + node.textContent.indexOf(text)
        })
        if (at === null) throw new Error(`no block says ${text}`)
        editor.chain().focus().setTextSelection(chars > 0 ? { from: at, to: at + chars } : chars < 0 ? at + text.length : at).run()
    }, [text, chars])
    await page.waitForTimeout(250)
}
const closeMenus = async (page) => {
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
}
const rowNamed = (page, label) => page.locator(`${MENU} [role="menuitem"]`).filter({ hasText: label }).first()
/** The selection's menu from the keys, the fold `label` opened if it is there. */
async function selectionMenu(page, fold) {
    await page.keyboard.press('Shift+F10')
    await page.locator(`${MENU}.ezco-mde-selection-menu`).waitFor({ timeout: 5000 })
    await page.waitForTimeout(250)
    if (fold && (await rowNamed(page, fold).count())) {
        await rowNamed(page, fold).hover()
        await page.keyboard.press('ArrowRight')
        await page.waitForTimeout(350)
    }
}
/** The block's menu from its key (`keys.blockMenu`), the fold opened. */
async function blockMenu(page, fold) {
    await page.keyboard.press('Control+Slash')
    await page.locator(`${MENU}.ezco-mde-block-action-menu`).waitFor({ timeout: 5000 })
    await page.waitForTimeout(250)
    if (fold && (await rowNamed(page, fold).count())) {
        await rowNamed(page, fold).hover()
        await page.keyboard.press('ArrowRight')
        await page.waitForTimeout(350)
    }
}
const menuClip = (page) => around(page, [MENU], 28).then((box) => box && ({ ...box, x: Math.max(0, box.x - 260), width: Math.min(page.viewportSize().width - Math.max(0, box.x - 260), box.width + 260) }))
const THEMES = ['light', 'dark']

try {
    // ==========================================================================
    // A1: the side panel's button, in every state of the panel and the tabs
    // ==========================================================================
    for (const theme of THEMES) {
        for (const [tabs, panel] of [['top', true], ['top', false], ['side', true], ['side', false]]) {
            const name = `A1-button-${theme}-tabs-${tabs}-panel-${panel ? 'shown' : 'hidden'}`
            await scene(name, async (keep) => {
                const page = keep(await open({ theme, tabs, panel, scale: 2, height: 420 }))
                await blur(page)
                await shoot(page, name, await corner(page, 560, 150))
                return page
            })
        }
        // A pane under 720px: the drawer closed, then opened by the button.
        await scene(`A1-button-${theme}-700`, async (keep) => {
            const page = keep(await open({ theme, width: 700, scale: 2, height: 420 }))
            await blur(page)
            await shoot(page, `A1-button-${theme}-700-drawer-closed`, await corner(page, 560, 150))
            await page.locator(TOGGLE).first().click()
            await rest(page)
            await shoot(page, `A1-button-${theme}-700-drawer-open`, await corner(page, 560, 150))
            return page
        })
        // The single editor.
        for (const panel of [true, false]) {
            const name = `A1-button-${theme}-single-editor-panel-${panel ? 'shown' : 'hidden'}`
            await scene(name, async (keep) => {
                const page = keep(await open({ theme, query: '?notabs&nopeer', panel, scale: 2, height: 420 }))
                await blur(page)
                await shoot(page, name, await corner(page, 560, 150))
                return page
            })
        }
    }
    // A split's two panes (each 900px: both keep their panels).
    await scene('A1-button-light-split', async (keep) => {
        const page = keep(await open({ width: 1800, tabs: 'side', height: 420 }))
        await page.evaluate(() => window.editor.commands.focus())
        await page.keyboard.press('Control+Backslash')
        await page.waitForTimeout(900)
        await page.keyboard.press('Escape')
        await rest(page)
        await shoot(page, 'A1-button-light-split', await corner(page, 1800, 150))
        return page
    })

    // ==========================================================================
    // A2: the bar while the tabs are in the side panel
    // ==========================================================================
    for (const theme of THEMES) {
        await scene(`A2-bar-side-tabs-${theme}`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', height: 560 }))
            await blur(page)
            await shoot(page, `A2-bar-side-tabs-${theme}`, await corner(page, 1400, 300))
            if (theme === 'light') await shoot(page, 'A2-window-side-tabs-light')
            // The bar alone, twice the size.
            const zoom = keep(await open({ theme, tabs: 'side', height: 420, scale: 2 }))
            await page.context().close()
            await blur(zoom)
            await shoot(zoom, `A2-bar-side-tabs-${theme}-zoom`, await corner(zoom, 1400, 64))
            // Pointed at.
            // (The pill where there is one; before it, the field as a title.)
            const search = zoom.locator('.ezco-mde-pane-bar:not([hidden]) > .ezco-mde-bar-search:visible')
            const pill = (await search.count()) ? search.first() : zoom.locator('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input').first()
            await pill.hover()
            await zoom.waitForTimeout(250)
            await shoot(zoom, `A2-bar-side-tabs-${theme}-zoom-hover`, await corner(zoom, 1400, 64))
            // Pressed: the field, with its list.
            await pill.click()
            await zoom.waitForTimeout(700)
            await shoot(zoom, `A2-bar-side-tabs-${theme}-pressed`, await corner(zoom, 1400, 330))
            await zoom.keyboard.type('prune')
            await zoom.waitForTimeout(700)
            await shoot(zoom, `A2-bar-side-tabs-${theme}-typed`, await corner(zoom, 1400, 330))
            return zoom
        })
        // By its key (a scene of its own, so `--only by-key` retakes it):
        // the note pressed, then the palette's key. The key is pressed
        // once the note has the focus and the shot taken once the field
        // has it: this scene used to press the key in the same turn as
        // `commands.focus()`, whose focus lands a frame later, and shot
        // the resting pill under the name "by key".
        await scene(`A2-bar-side-tabs-${theme}-by-key`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', height: 420, scale: 2 }))
            await page.locator('.ezco-mde-pane-body:not([hidden]) .ProseMirror').first().click({ position: { x: 300, y: 120 } })
            await page.waitForFunction(() => window.editor.view.hasFocus(), null, { timeout: 5000 })
            await page.keyboard.press('Control+p')
            await page.waitForFunction(() => document.activeElement?.classList.contains('cm-toolbar-input') && document.querySelectorAll('.ezco-mde-pane-bar:not([hidden]) .cm-search-result').length > 0, null, { timeout: 5000 })
            await page.mouse.move(page.viewportSize().width - 6, page.viewportSize().height - 6)
            await page.waitForTimeout(400)
            await shoot(page, `A2-bar-side-tabs-${theme}-by-key`, await corner(page, 1400, 330))
            return page
        })
        // A code file's tab shown: the bar's middle must not step.
        await scene(`A2-bar-side-tabs-${theme}-code-file`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', height: 420 }))
            await page.evaluate(() => { const pane = window.workspace.panes()[0]; pane.tabs.activate(pane.tabs.tabs()[2].id) })
            await page.waitForTimeout(800)
            await blur(page)
            await rest(page)
            await shoot(page, `A2-bar-side-tabs-${theme}-code-file`, await corner(page, 1400, 200))
            return page
        })
        // A new tab from the side list's row: the field asks what to open.
        await scene(`A2-bar-side-tabs-${theme}-new-tab`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', height: 560 }))
            await page.locator('.ezco-mde-side-tabs-add:visible, .ezco-mde-side-tabs-new:visible').first().click()
            await page.waitForTimeout(900)
            await shoot(page, `A2-bar-side-tabs-${theme}-new-tab`, await corner(page, 1400, 330))
            return page
        })
        // With the tabs in the bar nothing changes: the wish `top`, the
        // panel hidden, and a pane under 720px.
        await scene(`A2-bar-top-tabs-${theme}`, async (keep) => {
            const page = keep(await open({ theme, height: 420 }))
            await blur(page)
            await shoot(page, `A2-bar-top-tabs-${theme}`, await corner(page, 1400, 200))
            return page
        })
        await scene(`A2-bar-side-tabs-${theme}-panel-hidden`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', panel: false, height: 420 }))
            await blur(page)
            await shoot(page, `A2-bar-side-tabs-${theme}-panel-hidden`, await corner(page, 1400, 200))
            return page
        })
        await scene(`A2-bar-side-tabs-${theme}-700`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', width: 700, height: 420 }))
            await blur(page)
            await shoot(page, `A2-bar-side-tabs-${theme}-700`, await corner(page, 716, 200))
            return page
        })
        // 900px: the least window whose pane still lists its tabs at ease.
        await scene(`A2-bar-side-tabs-${theme}-900`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', width: 900, height: 420 }))
            await blur(page)
            await shoot(page, `A2-bar-side-tabs-${theme}-900`, await corner(page, 916, 200))
            return page
        })
        // The alternative, not built: nothing between the button and the
        // chevron. A rule put into the page by this script, never the
        // product's.
        if (after) await scene(`A2-alt-empty-bar-${theme}`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', height: 560 }))
            await page.addStyleTag({ content: '.ezco-mde-pane.is-side-tabs > .ezco-mde-pane-head .ezco-mde-bar-search, .ezco-mde-pane.is-side-tabs > .ezco-mde-pane-head .cm-toolbar-panel:not(:focus-within) { visibility: hidden !important }' })
            await blur(page)
            await rest(page)
            if (wanted(`A2-alt-empty-bar-${theme}`)) {
                await page.screenshot({ path: path.join(out, `A2-alt-empty-bar-${theme}.png`), clip: await corner(page, 1400, 300) })
                console.log(`A2-alt-empty-bar-${theme}.png`)
            }
            return page
        })
    }

    // ==========================================================================
    // A6: the top row's controls on its centre line; the side panel's rows
    // and the settings page's, twice the size
    // ==========================================================================
    for (const theme of THEMES) {
        for (const [width, scale] of [[900, 2], [700, 2], [480, 2], [900, 1.5]]) {
            const tag = `${width}${scale === 1.5 ? '-150pc' : ''}`
            await scene(`A6-row-${theme}-${tag}`, async (keep) => {
                const page = keep(await open({ theme, width, scale, height: 420 }))
                await blur(page)
                await shoot(page, `A6-row-${theme}-${tag}`, await corner(page, width + 16, 72))
                return page
            })
        }
        await scene(`A6-row-${theme}-900-side-tabs`, async (keep) => {
            const page = keep(await open({ theme, width: 900, scale: 2, tabs: 'side', height: 420 }))
            await blur(page)
            await shoot(page, `A6-row-${theme}-900-side-tabs`, await corner(page, 916, 72))
            return page
        })
        await scene(`A6-row-${theme}-900-single-editor`, async (keep) => {
            const page = keep(await open({ theme, width: 900, scale: 2, query: '?notabs&nopeer', height: 420 }))
            await blur(page)
            await shoot(page, `A6-row-${theme}-900-single-editor`, await corner(page, 916, 72))
            return page
        })
        // The side panel: the tab list, the outline, the file tree.
        await scene(`A6-side-panel-${theme}`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', scale: 2, height: 760 }))
            await page.evaluate(() => window.editor.commands.toggleFileTree())
            await page.waitForTimeout(700)
            await blur(page)
            await rest(page)
            await shoot(page, `A6-side-panel-${theme}`, await corner(page, 270, 700))
            return page
        })
    }

    // ==========================================================================
    // A5: what is chosen, shown or current is never bold
    // ==========================================================================
    for (const theme of THEMES) {
        await scene(`A5-side-list-${theme}`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', scale: 2, height: 560 }))
            await blur(page)
            await shoot(page, `A5-side-list-${theme}`, await corner(page, 270, 330))
            return page
        })
        await scene(`A5-outline-and-tree-${theme}`, async (keep) => {
            const page = keep(await open({ theme, scale: 2, height: 760 }))
            await page.evaluate(() => window.editor.commands.toggleFileTree())
            await page.waitForTimeout(700)
            await caretIn(page, 'Prune the apple trees')
            await rest(page)
            await shoot(page, `A5-outline-and-tree-${theme}`, await around(page, ['.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail'], 12))
            await shoot(page, `A5-strip-${theme}`, await corner(page, 620, 56))
            return page
        })
        // The outline's current entry is not bold for being current: its
        // top-level entries (a note's H1) are the heavier face at rest too,
        // a level's weight. Shown with an H2 and an H3 current beside the
        // H1, which is then not current and still the heavier.
        for (const [level, heading] of [['h2', 'Summer'], ['h3', 'Grafting']]) {
            for (const tabs of ['top', 'side']) {
                const name = `A5-outline-${level}-current-${theme}${tabs === 'side' ? '-side-tabs' : ''}`
                await scene(name, async (keep) => {
                    const page = keep(await open({ theme, scale: 2, height: 520, tabs, text: LONG, extraTabs: false }))
                    await page.evaluate((heading) => {
                        const body = [...document.querySelectorAll('.ezco-mde-pane-body')].find((b) => !b.hidden)
                        const at = [...body.querySelectorAll('.ezco-mde-body :is(h1, h2, h3)')].find((h) => h.textContent === heading)
                        body.scrollTop += at.getBoundingClientRect().top - body.getBoundingClientRect().top - 8
                    }, heading)
                    await page.waitForFunction((heading) => [...document.querySelectorAll('.ezco-mde-pane-body:not([hidden]) .ezco-mde-sidebar-link.is-active')].some((a) => a.textContent === heading), heading, { timeout: 8000 })
                    await blur(page)
                    const size = page.viewportSize()
                    await page.mouse.move(size.width - 6, size.height - 6)
                    await page.waitForTimeout(500)
                    await shoot(page, name, await corner(page, 760, 330))
                    return page
                })
            }
        }
        await scene(`A5-settings-sidebar-${theme}`, async (keep) => {
            const page = keep(await open({ theme, scale: 2, height: 700 }))
            await page.evaluate(() => window.workspace.openSettings())
            await page.locator(PAGE).waitFor({ timeout: 8000 })
            await page.locator(`${PAGE} [role="tab"]`).filter({ hasText: 'Typing' }).click()
            await rest(page)
            await shoot(page, `A5-settings-sidebar-${theme}`, await around(page, [`${PAGE} [role="tablist"]`], 8))
            return page
        })
        await scene(`A5-settings-pills-${theme}-700`, async (keep) => {
            const page = keep(await open({ theme, width: 700, scale: 2, height: 560 }))
            await page.evaluate(() => window.workspace.openSettings())
            await page.locator(PAGE).waitFor({ timeout: 8000 })
            await page.locator(`${PAGE} [role="tab"]`).filter({ hasText: 'Layout' }).click()
            await rest(page)
            await shoot(page, `A5-settings-pills-${theme}-700`, await around(page, [`${PAGE} [role="tablist"]`], 8))
            return page
        })
        await scene(`A5-menus-${theme}`, async (keep) => {
            const page = keep(await open({ theme, scale: 2, height: 620 }))
            // The app's menu: the theme's chosen segment.
            await page.locator('.ezco-mde-app-menu-button:visible').first().click()
            await page.locator(MENU).first().waitFor({ timeout: 5000 })
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('ArrowDown')
            await page.waitForTimeout(300)
            await shoot(page, `A5-app-menu-${theme}`, await around(page, [MENU], 16))
            await closeMenus(page)
            // The field's list: its highlighted row.
            await page.evaluate(() => window.editor.commands.focus())
            await page.keyboard.press('Control+p')
            await page.waitForTimeout(700)
            await page.keyboard.press('ArrowDown')
            await page.waitForTimeout(250)
            await shoot(page, `A5-field-list-${theme}`, await around(page, ['.ezco-mde-pane-bar:not([hidden]) .cm-search-results'], 24))
            await closeMenus(page)
            // A quote's selection menu: the checked row.
            await caretIn(page, 'Cover the blossom', 5)
            await selectionMenu(page)
            await shoot(page, `A5-selection-menu-${theme}`, await around(page, [MENU], 16))
            return page
        })
    }

    // ==========================================================================
    // A7: the settings page's sidebar and surfaces
    // ==========================================================================
    for (const theme of THEMES) {
        for (const width of [1400, 700]) {
            const tag = width === 1400 ? '' : `-${width}`
            await scene(`A7-settings-${theme}${tag}`, async (keep) => {
                const page = keep(await open({ theme, width, height: 760 }))
                await page.evaluate(() => window.workspace.openSettings())
                await page.locator(PAGE).waitFor({ timeout: 8000 })
                await blur(page)
                await rest(page)
                await shoot(page, `A7-settings-${theme}${tag}`)
                // Beside it, a note with its side panel: the surfaces to match.
                if (width === 1400) {
                    await page.locator(`${PAGE} [role="tab"]`).filter({ hasText: 'Layout' }).click()
                    await rest(page)
                    await shoot(page, `A7-settings-${theme}-layout`, await corner(page, 1100, 420))
                    await page.evaluate(() => { const pane = window.workspace.panes()[0]; pane.tabs.activate(pane.tabs.tabs()[1].id) })
                    await page.waitForTimeout(700)
                    await blur(page)
                    await rest(page)
                    await shoot(page, `A7-note-for-comparison-${theme}`)
                }
                return page
            })
        }
        await scene(`A7-settings-sidebar-top-${theme}`, async (keep) => {
            const page = keep(await open({ theme, scale: 2, height: 560 }))
            await page.evaluate(() => window.workspace.openSettings())
            await page.locator(PAGE).waitFor({ timeout: 8000 })
            await blur(page)
            await rest(page)
            await shoot(page, `A7-settings-sidebar-top-${theme}`, await corner(page, 520, 220))
            return page
        })
        await scene(`A7-settings-${theme}-side-tabs`, async (keep) => {
            const page = keep(await open({ theme, tabs: 'side', height: 760 }))
            await page.evaluate(() => window.workspace.openSettings())
            await page.locator(PAGE).waitFor({ timeout: 8000 })
            await blur(page)
            await rest(page)
            await shoot(page, `A7-settings-${theme}-side-tabs`)
            return page
        })
        await scene(`A7-settings-${theme}-single-editor`, async (keep) => {
            const page = keep(await open({ theme, query: '?notabs&nopeer', height: 760 }))
            await page.evaluate(() => window.editor.commands.openSettings())
            await page.locator(PAGE).waitFor({ timeout: 8000 })
            await blur(page)
            await rest(page)
            await shoot(page, `A7-settings-${theme}-single-editor`)
            return page
        })
    }

    // ==========================================================================
    // A3: the heading levels each menu offers, in an H1, a paragraph, an H2
    // ==========================================================================
    const BLOCKS = [['h1', 'Orchard plan'], ['paragraph', 'A year in the orchard'], ['h2', 'Winter']]
    for (const theme of THEMES) {
        for (const [tag, text] of BLOCKS) {
            if (theme === 'dark' && tag !== 'h1') continue
            await scene(`A3-selection-${tag}-${theme}`, async (keep) => {
                const page = keep(await open({ theme, height: 760, extraTabs: false }))
                await caretIn(page, text, 5)
                await selectionMenu(page, 'Turn into heading')
                await shoot(page, `A3-selection-${tag}-${theme}`, await menuClip(page))
                return page
            })
            await scene(`A3-block-${tag}-${theme}`, async (keep) => {
                const page = keep(await open({ theme, height: 760, extraTabs: false }))
                await caretIn(page, text)
                await blockMenu(page, 'Turn into heading')
                await shoot(page, `A3-block-${tag}-${theme}`, await menuClip(page))
                return page
            })
        }
    }
    await scene('A3-selection-h1-light-700', async (keep) => {
        const page = keep(await open({ width: 700, height: 760, extraTabs: false }))
        await caretIn(page, 'Orchard plan', 5)
        await selectionMenu(page, 'Turn into heading')
        await shoot(page, 'A3-selection-h1-light-700')
        return page
    })
    await scene('A3-slash-heading-light', async (keep) => {
        const page = keep(await open({ height: 760, extraTabs: false }))
        // (The caret after the note's last words: a new paragraph, then the slash.)
        await caretIn(page, 'Whip and tongue on the young stock.', -1)
        await page.keyboard.press('Enter')
        await page.keyboard.type('/head')
        await page.waitForTimeout(600)
        await page.locator('.ezco-mde-slash-menu').waitFor({ timeout: 5000 })
        await shoot(page, 'A3-slash-heading-light', await around(page, ['.ezco-mde-slash-menu'], 60))
        return page
    })

    // ==========================================================================
    // A4: "Nested list to …" and the other families of sibling entries
    // ==========================================================================
    for (const theme of THEMES) {
        await scene(`A4-selection-nested-list-${theme}`, async (keep) => {
            const page = keep(await open({ theme, height: 760, extraTabs: false }))
            await caretIn(page, 'Sharpen the saw', 7)
            await selectionMenu(page, 'Turn into list')
            await shoot(page, `A4-selection-nested-list-${theme}`, await menuClip(page))
            return page
        })
        await scene(`A4-block-nested-list-${theme}`, async (keep) => {
            const page = keep(await open({ theme, height: 760, extraTabs: false }))
            await caretIn(page, 'Sharpen the saw')
            await blockMenu(page, 'Turn into list')
            await shoot(page, `A4-block-nested-list-${theme}`, await menuClip(page))
            return page
        })
        await scene(`A4-palette-nested-list-${theme}`, async (keep) => {
            const page = keep(await open({ theme, height: 760, extraTabs: false }))
            await caretIn(page, 'Sharpen the saw')
            await page.keyboard.press('Control+Shift+p')
            await page.waitForTimeout(600)
            await page.keyboard.type('nested')
            await page.waitForTimeout(700)
            await shoot(page, `A4-palette-nested-list-${theme}`, await corner(page, 1000, 330))
            // The fold opened (after mission 11): the kinds, the list's own marked.
            if (await page.locator('.cm-search-result.cm-command-fold').count()) {
                await page.keyboard.press('ArrowRight')
                await page.waitForTimeout(500)
                await shoot(page, `A4-palette-nested-list-${theme}-kinds`, await corner(page, 1000, 330))
            }
            return page
        })
    }
    // (The fold each block's menu has after mission 11, where it has one:
    // before it, the rows are flat and nothing opens.)
    for (const [tag, text, fold] of [['paragraph', 'Prune the apple trees', 'Turn into list'], ['list', 'Tools', 'Turn into list'], ['callout', 'Cover the blossom', 'Callout kind'], ['table', 'Bramley', 'Rows']]) {
        await scene(`A4-block-${tag}-light`, async (keep) => {
            const page = keep(await open({ height: 760, extraTabs: false }))
            await caretIn(page, text)
            await blockMenu(page, fold)
            await shoot(page, `A4-block-${tag}-light`, await menuClip(page))
            return page
        })
        await scene(`A4-selection-${tag}-light`, async (keep) => {
            const page = keep(await open({ height: 760, extraTabs: false }))
            await caretIn(page, text, 4)
            await selectionMenu(page, fold)
            await shoot(page, `A4-selection-${tag}-light`, await menuClip(page))
            return page
        })
    }
} finally {
    await browser.close()
}
if (failed) console.error(`${failed} scene(s) failed`)
process.exit(failed)
