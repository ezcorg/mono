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
import { MAIN, QUIET } from './vault.mjs'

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
}

// ------------------------------------------------------------------------------
// The run
// ------------------------------------------------------------------------------

ensureDir(OUT)
const resultsFile = path.join(OUT, 'measurements.json')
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
            const opened = await openWorkspace(context, { dark: condition.theme === 'dark', path: scene.note ?? MAIN })
            await scene.setup(opened)
            await settle(opened, 300)
            await opened.mouse.move(condition.size.width - 2, condition.size.height - 2)
            const file = `${name}-${key}.png`
            await opened.screenshot({ path: path.join(OUT, file) })
            const m = scene.measure ? await readPane(opened, scene.measure) : null
            const hover = m && scene.measure ? await readHover(opened, scene.measure).catch(() => null) : null
            const focus = m && scene.measure ? await readFocus(opened, scene.measure).catch(() => null) : null
            results[name][key] = { file, pane: m, hover, focus }
            console.log(name, key, m ? `${m.rows.length} rows, ${m.rect.width}x${m.rect.height}` : 'pane not drawn')
        }
        fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1))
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
        await opened.evaluate(() => { window.editor.commands.toggleFileTree(); window.editor.commands.toggleLinksPanel() })
        await settle(opened, 800)
        await focusNote(opened)
        const tab = []
        for (let i = 0; i < 20; i++) {
            await opened.keyboard.press('Tab')
            tab.push(await describeFocus(opened))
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
            tree.push(`${key} → ${await describeFocus(opened)}`)
        }
        // The outline: its first link focused, then the arrows.
        await opened.locator('.ezco-mde-sidebar-link').first().focus()
        const outline = [await describeFocus(opened)]
        for (const key of ['ArrowDown', 'ArrowDown', 'Tab', 'Tab', 'Enter']) {
            await opened.keyboard.press(key)
            outline.push(`${key} → ${await describeFocus(opened)}`)
        }
        results.keyboard = { tab, back, tree, outline }
        fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1))
        console.log('keyboard', JSON.stringify(results.keyboard, null, 1))
    }
} finally {
    await context.close()
}
void PROFILE
