// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The critique's shots and measurements
// ==============================================================================
//
// Every pane as it is, from the running demo (`pnpm dev --port 5191` in
// markdown-editor, the workspace `?tabs`, which is eznote's `chrome:
// 'window'` layout), in four conditions: light and dark, wide (1440) and
// narrow (700, the narrowest at which the rail is still drawn). The vault is
// seed.mjs's. Each scene writes `current/<scene>-<theme>-<width>.png` and
// its measurements into `current/measurements.json`, which build-page.mjs
// turns into the page's tables.
//
//   node seed.mjs && node capture.mjs [scene …]
import fs from 'node:fs'
import path from 'node:path'
import { launch, openWorkspace, openNote, command, settle, focusNote, OUT, WIDE, NARROW, ensureDir, PROFILE } from './lib.mjs'
import { readPane, readHover, readFocus, describeFocus } from './measure.mjs'
import { MAIN, QUIET, DOODLE } from './vault.mjs'

const CONDITIONS = [
    { theme: 'light', size: WIDE, tag: 'wide' },
    { theme: 'dark', size: WIDE, tag: 'wide' },
    { theme: 'light', size: NARROW, tag: 'narrow' },
    { theme: 'dark', size: NARROW, tag: 'narrow' },
]

// ------------------------------------------------------------------------------
// The panes, each with how it is opened and what its rows are
// ------------------------------------------------------------------------------

const FILES = { pane: '.ezco-mde-files', row: '.ezco-mde-files-item', label: '.ezco-mde-files-name', selected: '.ezco-mde-files-item.is-current' }
const OUTLINE = { pane: '.ezco-mde-sidebar', row: '.ezco-mde-sidebar-link', selected: '.ezco-mde-sidebar-link.is-active' }
const LINKS = { pane: '.ezco-mde-links', row: '.ezco-mde-links-link', label: '.ezco-mde-links-name', selected: null }
const COMMENTS = { pane: '.ezco-mde-comment-margin', row: '.ezco-mde-comment-card', label: '.ezco-mde-comment-author', selected: null }
const HISTORY = { pane: '.ezco-mde-history-panel', row: '.ezco-mde-history-entry', label: '.ezco-mde-history-name', selected: '.ezco-mde-history-entry.is-selected' }
const PALETTE = { pane: '.ezco-mde-pane-head .cm-search-results, .cm-search-results', row: '.cm-search-result', label: '.cm-search-result-label', selected: '.cm-search-result.selected' }
const MENU = { pane: '.ezco-mde-context-menu:not(.ezco-mde-share-dialog), [role="menu"]', row: '[role="menuitem"]', selected: null }
const HEAD = { pane: '.ezco-mde-pane-head', row: '.cm-toolbar-tab:not(.cm-toolbar-tab-add), .cm-toolbar-input-container', label: '.cm-toolbar-tab-label, .cm-toolbar-input', selected: '.cm-toolbar-input-container' }

/** Scroll the note so `text` stands near the top of its pane. */
const scrollTo = async (page, text) => {
    const box = await page.evaluate((t) => {
        const el = [...document.querySelectorAll('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body p')].find((e) => e.textContent.includes(t))
        const r = el?.getBoundingClientRect()
        return r ? { top: r.top } : null
    }, text)
    if (!box) return
    // By the wheel, as a person scrolls (the outline follows a scroll).
    const size = page.viewportSize()
    await page.mouse.move(size.width / 2, size.height / 2)
    await page.mouse.wheel(0, box.top - 120)
    await settle(page, 500)
}

/** The comments panel open (⌘⇧M's command; the panel's state checked, since
 *  a kept choice can have it open already). */
const openComments = async (page) => {
    const open = () => page.evaluate(() => !!document.querySelector('.ezco-mde-comment-margin:not([hidden])')?.getBoundingClientRect().width)
    if (!(await open())) await page.evaluate(() => window.editor.commands.toggleCommentsPanel())
    await settle(page, 800)
}

/** Whether the focused element draws a visible ring (an outline, or an
 *  inset box-shadow of 1.5px or more), said after its description. */
const ringOf = (page) =>
    page.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body) return ''
        const s = getComputedStyle(el)
        const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0
        // A ring: a box-shadow of 0 0 0 Npx (N of 1.5 or more), inset or
        // outside the element (the second reader: buttons draw theirs
        // outside, and the first test counted inset rings only).
        const shadow = /0px 0px 0px (1\.5|2|3)px/.test(s.boxShadow)
        const ownBubble = el.querySelector(':scope > .ezco-mde-history-bubble')
        const bubble = ownBubble && getComputedStyle(ownBubble).boxShadow.includes('0px 0px 0px')
        return outline || shadow || bubble ? ' [ring]' : ' [no ring]'
    })

const SCENES = {
    // The pane bar with one tab: the title row eznote shows most.
    'panebar': { measure: HEAD, setup: async () => {} },
    // Eight tabs in two panes (five and three).
    'tabs8': {
        measure: HEAD,
        setup: async (page) => {
            for (const note of ['Inbox.md', 'garden/Soil tests.md', 'garden/varieties/Apples.md', 'Reading list.md']) await openNote(page, note, { newTab: true })
            await page.evaluate(() => window.workspace.cycleTab(-1))
            await page.evaluate(() => window.workspace.cycleTab(-1))
            await page.evaluate(() => window.workspace.split('row'))
            await settle(page, 400)
            for (const [i, note] of ['garden/Orchard map.md', 'writing/Notes from Ruth.md', 'journal/2026/2026-11-17.md'].entries()) await openNote(page, note, { newTab: i > 0 })
            await page.evaluate(() => window.workspace.cycleTab(-1))
            await settle(page, 600)
        },
    },
    'files': {
        measure: FILES,
        setup: async (page) => {
            await command(page, 'Toggle files panel')
            // Two folders open, as a person browsing would have them.
            for (const folder of ['garden/varieties', 'journal']) {
                const row = page.locator(`.ezco-mde-files-item[data-path="${folder}"]`)
                if ((await row.getAttribute('aria-expanded')) === 'false') await row.click()
            }
            await settle(page, 400)
        },
    },
    'outline': {
        measure: OUTLINE,
        setup: async (page) => {
            await scrollTo(page, 'The Bramley by the gate')
            await settle(page, 500)
        },
    },
    'links': {
        measure: LINKS,
        setup: async (page) => {
            await command(page, 'Toggle links panel')
            await settle(page, 800)
            await page.locator('.ezco-mde-links').scrollIntoViewIfNeeded()
            await page.evaluate(() => document.querySelector('.ezco-mde-links')?.scrollIntoView({ block: 'center' }))
            await settle(page, 400)
        },
    },
    'comments': {
        measure: COMMENTS,
        setup: async (page) => {
            await openComments(page)
            await scrollTo(page, 'The Bramley by the gate')
            await settle(page, 800)
        },
    },
    'history': {
        measure: HISTORY,
        setup: async (page) => {
            await command(page, 'Toggle history panel')
            await settle(page, 1200)
        },
    },
    // An entry shown: the note put aside for the version, the change drawn.
    'history-shown': {
        measure: HISTORY,
        setup: async (page) => {
            await command(page, 'Toggle history panel')
            await settle(page, 1200)
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
            await settle(page, 1200)
        },
        conditions: [CONDITIONS[0], CONDITIONS[1]],
    },
    // ---- Empty states: a note with no heading, no link either way, no
    // comment and no version but its first.
    'empty-outline': { note: QUIET, measure: OUTLINE, setup: async () => {}, conditions: [CONDITIONS[0], CONDITIONS[1]] },
    'empty-links': { note: QUIET, measure: LINKS, setup: async (page) => command(page, 'Toggle links panel'), conditions: [CONDITIONS[0], CONDITIONS[1]] },
    'empty-comments': { note: QUIET, measure: COMMENTS, setup: async (page) => openComments(page), conditions: [CONDITIONS[0], CONDITIONS[1]] },
    'empty-history': { note: QUIET, measure: HISTORY, setup: async (page) => { await command(page, 'Toggle history panel'); await settle(page, 1200) }, conditions: [CONDITIONS[0], CONDITIONS[1]] },

    // ---- The rest of the panes, in the brief's order.
    // Settings: the field's settings mode, by the palette's command.
    'settings': {
        measure: PALETTE,
        setup: async (page) => {
            await command(page, 'Settings')
            await settle(page, 800)
        },
    },
    // An error state a person can meet: the settings file made unreadable
    // (a bracket left open), then the settings asked for. Put back after.
    'settings-broken': {
        measure: PALETTE,
        setup: async (page) => {
            await command(page, 'Settings')
            await settle(page, 600)
            const file = await page.evaluate(() => /\(([^)]+\.yaml)\)/.exec([...document.querySelectorAll('.cm-search-result')].map((r) => r.textContent).join('\n'))?.[1] ?? null)
            await page.keyboard.press('Escape')
            await page.keyboard.press('Escape')
            if (!file) throw new Error('no settings file named')
            const fsOf = 'window.editor.storage.persistence.options.fs'
            const before = await page.evaluate(`${fsOf}.readFile(${JSON.stringify(file)}).then((b) => typeof b === 'string' ? b : new TextDecoder().decode(b)).catch(() => '')`)
            await page.evaluate(`${fsOf}.writeFile(${JSON.stringify(file)}, ${JSON.stringify('note:\n  measure: [38\n')})`)
            await settle(page, 1200)
            await command(page, 'Settings')
            await settle(page, 800)
            page.once('close', () => {})
            // Put back once shot: the next scene's load reads it.
            page.__restore = () => page.evaluate(`${fsOf}.writeFile(${JSON.stringify(file)}, ${JSON.stringify(before)})`)
        },
        conditions: [CONDITIONS[0], CONDITIONS[1]],
    },
    // "The overview": no pane has this name; read as the vault seen whole,
    // which is the palette's browsing at `/` (and a new tab's menu).
    'overview': {
        measure: PALETTE,
        setup: async (page) => {
            await focusNote(page)
            await page.keyboard.press('Control+KeyP')
            await page.keyboard.type('/', { delay: 20 })
            await settle(page, 800)
        },
    },
    'newtab': {
        measure: PALETTE,
        setup: async (page) => {
            await page.locator('.cm-toolbar-tab-add').first().click()
            await settle(page, 800)
        },
        conditions: [CONDITIONS[0], CONDITIONS[1]],
    },
    // A doodle with a few strokes drawn by the pointer.
    'doodle': {
        note: DOODLE,
        measure: null,
        setup: async (page) => {
            const sheet = page.locator('.ezco-mde-doodle-sheet').first()
            await sheet.waitFor({ timeout: 10_000 })
            await sheet.scrollIntoViewIfNeeded()
            const box = await sheet.boundingBox()
            if ((await sheet.locator('path').count()) < 3) {
                // Three trees and a path, once per profile (the file keeps them).
                const stroke = async (points) => {
                    await page.mouse.move(box.x + points[0][0] * box.width, box.y + points[0][1] * box.height)
                    await page.mouse.down()
                    for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x * box.width, box.y + y * box.height, { steps: 6 })
                    await page.mouse.up()
                }
                const circle = (cx, cy, r) => Array.from({ length: 17 }, (_, i) => [cx + r * Math.cos((i / 16) * 2 * Math.PI), cy + r * 1.6 * Math.sin((i / 16) * 2 * Math.PI)])
                await stroke(circle(0.2, 0.35, 0.06))
                await stroke(circle(0.45, 0.3, 0.07))
                await stroke(circle(0.72, 0.4, 0.05))
                await stroke([[0.05, 0.85], [0.3, 0.75], [0.55, 0.8], [0.8, 0.7], [0.95, 0.72]])
            }
            await settle(page, 600)
            await sheet.hover()
            await settle(page, 300)
        },
    },
    // A selection over the nested list, its menu by Shift+F10.
    'selection-menu': {
        measure: MENU,
        setup: async (page) => {
            await scrollTo(page, 'Secateurs')
            const from = page.locator('.ezco-mde-body li', { hasText: 'New blades ordered' }).first()
            const to = page.locator('.ezco-mde-body li', { hasText: 'Fit them the weekend after' }).last()
            const a = await from.boundingBox()
            const b = await to.boundingBox()
            await page.mouse.move(a.x + 60, a.y + 14)
            await page.mouse.down()
            await page.mouse.move(b.x + 200, b.y + 14, { steps: 8 })
            await page.mouse.up()
            await settle(page, 400)
            await page.keyboard.press('Shift+F10')
            await settle(page, 600)
        },
        keepPointer: true,
    },
    // The block menu (⌘/) on a paragraph.
    'block-menu': {
        measure: MENU,
        setup: async (page) => {
            await scrollTo(page, 'The Bramley by the gate')
            // As a person opens it: a press on the block's handle in the gutter.
            const para = page.locator('.ezco-mde-body p', { hasText: 'The Bramley by the gate' }).first()
            await para.click({ position: { x: 30, y: 8 } })
            await para.hover()
            await settle(page, 300)
            const handle = page.locator('.ezco-mde-block-icon:visible, .ezco-mde-block-action-btn:visible').first()
            if (await handle.count()) await handle.click()
            else await page.keyboard.press('Control+Slash')
            await settle(page, 600)
        },
        keepPointer: true,
    },
    // The palette with a query: files by name, notes by text.
    'palette': {
        measure: PALETTE,
        setup: async (page) => {
            await focusNote(page)
            await page.keyboard.press('Control+KeyP')
            await page.keyboard.type('prun', { delay: 30 })
            await settle(page, 800)
        },
    },
    // A question asked in the list: Delete on a file's row while browsing.
    'confirm': {
        measure: PALETTE,
        setup: async (page) => {
            await focusNote(page)
            await page.keyboard.press('Control+KeyP')
            await page.keyboard.type('/garden', { delay: 30 })
            await settle(page, 400)
            // Into the folder (its row's Enter), then to the file.
            await page.keyboard.press('Enter')
            await settle(page, 600)
            const rows = await page.evaluate(() => [...document.querySelectorAll('.cm-search-result')].map((r) => r.textContent.trim()))
            const at = rows.findIndex((r) => r.includes('Soil tests'))
            for (let i = 0; i < at; i++) await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Delete')
            await settle(page, 600)
        },
        conditions: [CONDITIONS[0], CONDITIONS[1]],
    },
    // The share dialog: sharing is off in eznote (no transport), on in the
    // demo with `?ws`, where the page is the single editor.
    'share': {
        query: 'ws',
        measure: null,
        setup: async (page) => {
            await command(page, 'Share this note')
            await page.locator('.ezco-mde-share-dialog').waitFor({ timeout: 5000 })
            await settle(page, 500)
        },
        conditions: [CONDITIONS[0], CONDITIONS[1]],
    },
}

// ------------------------------------------------------------------------------
// The run
// ------------------------------------------------------------------------------

ensureDir(OUT)
// The second round: `DESIGNS_OVERRIDE=<css>` injects a style sheet (the
// system as CSS) into the real demo after it opens, and `DESIGNS_PREFIX`
// names its shots and measurements apart (`sys-…`, `sys-measurements.json`).
const OVERRIDE = process.env.DESIGNS_OVERRIDE ? fs.readFileSync(process.env.DESIGNS_OVERRIDE, 'utf8') : null
const PREFIX = process.env.DESIGNS_PREFIX ?? ''
const inject = async (page) => {
    if (!OVERRIDE) return
    await page.addStyleTag({ content: OVERRIDE })
    await settle(page, 200)
}
const resultsFile = path.join(OUT, `${PREFIX}measurements.json`)
const results = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : {}
const wanted = process.argv.slice(2)
const names = wanted.length ? wanted.filter((n) => SCENES[n]) : Object.keys(SCENES)

const context = await launch()
try {
    for (const name of names) {
        const scene = SCENES[name]
        if (!scene) throw new Error(`no scene ${name}`)
        results[name] = {}
        for (const condition of scene.conditions ?? CONDITIONS) {
            const key = `${condition.theme}-${condition.tag}`
            const page = context.pages()[0] ?? (await context.newPage())
            await page.setViewportSize(condition.size)
            const opened = await openWorkspace(context, { dark: condition.theme === 'dark', path: scene.note ?? MAIN, query: scene.query })
            await inject(opened)
            await scene.setup(opened)
            await settle(opened, 300)
            if (!scene.keepPointer) await opened.mouse.move(condition.size.width - 2, condition.size.height - 2)
            const file = `${PREFIX}${name}-${key}.png`
            await opened.screenshot({ path: path.join(OUT, file) })
            const m = scene.measure ? await readPane(opened, scene.measure) : null
            const hover = m && scene.measure ? await readHover(opened, scene.measure).catch(() => null) : null
            const focus = m && scene.measure ? await readFocus(opened, scene.measure).catch(() => null) : null
            results[name][key] = { file, pane: m, hover, focus }
            if (opened.__restore) {
                await opened.__restore()
                delete opened.__restore
            }
            console.log(name, key, m ? `${m.rows.length} rows, ${m.rect.width}x${m.rect.height}` : 'pane not drawn')
        }
        fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1))
    }

    // ---- An empty vault: a profile of its own with nothing written, the
    // tree asked for.
    if (wanted.includes('emptyvault')) {
        const { launch: launchAt } = await import('./lib.mjs')
        const empty = await launchAt(WIDE, `${PROFILE}-empty`)
        results.emptyvault = {}
        for (const condition of [CONDITIONS[0], CONDITIONS[1]]) {
            const key = `${condition.theme}-${condition.tag}`
            const opened = await openWorkspace(empty, { dark: condition.theme === 'dark' })
            await opened.evaluate(() => window.editor.commands.toggleFileTree())
            await settle(opened, 800)
            await opened.mouse.move(condition.size.width - 2, condition.size.height - 2)
            const file = `emptyvault-${key}.png`
            await opened.screenshot({ path: path.join(OUT, file) })
            results.emptyvault[key] = { file, pane: await readPane(opened, FILES) }
        }
        await empty.close()
        fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1))
        console.log('emptyvault done')
    }

    // ---- The tokens: every `--ezco-mde-*` (and codeblock's `--cm-*` the
    // strip maps) the page's sheets declare, computed on the root in each
    // theme, for the mock-ups' sheet (tokens.css, made by build-tokens.mjs).
    if (!wanted.length || wanted.includes('tokens')) {
        const tokens = {}
        for (const theme of ['light', 'dark']) {
            const page = context.pages()[0]
            await page.setViewportSize(WIDE)
            const opened = await openWorkspace(context, { dark: theme === 'dark', path: MAIN })
            tokens[theme] = await opened.evaluate(() => {
                const names = new Set()
                const walk = (rules) => {
                    for (const rule of rules) {
                        if (rule.style) for (const name of rule.style) if (name.startsWith('--ezco-mde-') || name.startsWith('--cm-')) names.add(name)
                        if (rule.cssRules) walk(rule.cssRules)
                    }
                }
                for (const sheet of document.styleSheets) {
                    try { walk(sheet.cssRules) } catch { /* a sheet of another origin */ }
                }
                const style = getComputedStyle(document.documentElement)
                return Object.fromEntries([...names].sort().map((n) => [n, style.getPropertyValue(n).trim()]).filter(([, v]) => v))
            })
        }
        fs.writeFileSync(path.join(OUT, 'tokens.json'), JSON.stringify(tokens, null, 1))
        console.log('tokens', Object.keys(tokens.light).length, Object.keys(tokens.dark).length)
    }

    // ---- The keyboard: from the note, Tab twenty times with the tree and
    // the links open, and the arrows in the tree and the outline.
    if (!wanted.length || wanted.includes('keyboard')) {
        const page = context.pages()[0]
        await page.setViewportSize(WIDE)
        const opened = await openWorkspace(context, { path: MAIN })
        await inject(opened)
        await opened.evaluate(() => { window.editor.commands.toggleFileTree(); window.editor.commands.toggleLinksPanel() })
        await settle(opened, 800)
        await focusNote(opened)
        const tab = []
        for (let i = 0; i < 20; i++) {
            await opened.keyboard.press('Tab')
            tab.push(`${await describeFocus(opened)}${await ringOf(opened)}`)
        }
        console.log('tab', JSON.stringify(tab, null, 1))
        const back = []
        // Tab reached the tab's field, which opens the palette's list over
        // the note: away with it first.
        await opened.keyboard.press('Escape')
        await opened.keyboard.press('Escape')
        await focusNote(opened)
        for (let i = 0; i < 12; i++) {
            await opened.keyboard.press('Shift+Tab')
            back.push(await describeFocus(opened))
        }
        // The tree: its current row focused, then the arrows.
        await opened.locator('.ezco-mde-files-item.is-current').focus()
        const tree = [await describeFocus(opened)]
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End', 'ArrowRight']) {
            await opened.keyboard.press(key)
            tree.push(`${key} → ${await describeFocus(opened)}${await ringOf(opened)}`)
        }
        // The outline: its first link focused, then the arrows.
        await opened.locator('.ezco-mde-sidebar-link:visible').first().focus()
        const outline = [await describeFocus(opened)]
        for (const key of ['ArrowDown', 'ArrowDown', 'Tab', 'Tab', 'Enter']) {
            await opened.keyboard.press(key)
            outline.push(`${key} → ${await describeFocus(opened)}${await ringOf(opened)}`)
        }
        results.keyboard = { tab, back, tree, outline }
        fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1))
        console.log('keyboard', JSON.stringify(results.keyboard, null, 1))
    }
} finally {
    await context.close()
}
void PROFILE
