// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { page, userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, type Workspace } from '../workspace'
import { settingsOf } from './settings'
import { applyBorders, bordersOf, followBorders, storedBorders } from './ui/borders'
import { createAppMenu } from './ui/app-menu'
import type { EditorHost, HostState } from './host'
import { BORDERS_ATTRIBUTE } from './styles'
import { frames, menuItem, mod, trackEditors, waitFor } from '../../test/utils'
import { KEPT, visibleLines } from '../../../scripts/visible-lines.mjs'

/**
 * The two designs of the chrome (`appearance.borders`, mission 11 B;
 * docs/borderless.md): `lines`, today's, and `none`, borderless. What is
 * held here, in the browser, in both themes:
 *
 * - the switch declares custom properties and nothing else;
 * - `lines` is what it was before the tokens (computed colours);
 * - `none` draws no line outside the kept list (`visible-lines.mjs`), so
 *   a component added later with a border of its own fails here;
 * - adjacent surfaces are far enough apart, and text on them legible;
 * - a control holding the keyboard's focus still wears a ring in `none`;
 * - the setting: the page's row writes it, the root follows, and a host's
 *   copy paints the first frame;
 * - nothing moves between the designs.
 */

// ==============================================================================
// A workspace with one of everything
// ==============================================================================

const NOTE = [
    '# Orchard notes',
    '',
    'Twelve trees stand between the gate and the hawthorn hedge, and the [nursery](https://hedgerow.example/orders) wants an answer.',
    '',
    '> [!note] Before the first frost',
    '> Wrap the two youngest trunks.',
    '',
    '| Tree | Variety |',
    '| --- | --- |',
    '| A1 | Bramley |',
    '',
    '```ts',
    'export const trees = 12',
    '```',
    '```sh',
    'pnpm tally',
    '```',
    '',
    '- [ ] The long-handled loppers',
    '',
    '---',
    '',
    'Is it worth grafting a second variety onto the Bramley?',
    '',
    '## Winter',
    '',
    'The hawthorn first.',
    '',
].join('\n')
const FILES = {
    'orchard.md': NOTE,
    'map.md': '# Map\n\nFrom the gate.\n',
    'comments/orchard/marek 2026-11-20 09.15.md': '![[orchard#:~:text=hawthorn%20hedge]]\n\nI can take these out on Saturday.\n',
}

interface Made {
    workspace: Workspace
    element: HTMLElement
    vault: Vault
    stop: () => void
}
let made: Made[] = []
trackEditors()
afterEach(() => {
    for (const { workspace, element, vault, stop } of made.splice(0)) {
        stop()
        workspace.destroy()
        element.remove()
        vault.close()
    }
    for (const probe of document.querySelectorAll('[data-borderless-probe]')) probe.remove()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute(BORDERS_ATTRIBUTE)
    localStorage.removeItem(COPY)
})

/** The host's copy of the design, as eznote and the demo keep one. */
const COPY = 'test-borders'

/** A workspace on `FILES`, with a host stood in for: the theme and the
 *  design applied to the root from the settings, as a host does. */
async function open(width = 1200) {
    const vault = await Vault.open(memoryVfs(FILES), { watch: false })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${width}px`, height: '720px' })
    document.body.append(element)
    const workspace = createWorkspace({
        element,
        open: 'orchard.md',
        // (With a side panel, as the hosts have: the outline and the files.)
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, toolbar: { fs: vault.fs }, search: vault.search, files: vault.files, links: { resolver: vault.links, index: vault.links }, sidebar: {}, fileTree: {}, comments: { author: 'theo', index: vault.comments, reactions: vault.reactions } }),
    })
    const editor = workspace.focused().editor
    await waitFor(() => editor.getText().includes('Twelve trees'), 8000)
    await settingsOf(editor)!.ready
    const stop = followBorders(workspace.settings, { key: COPY, loaded: () => !!workspace.settings.current()?.config })
    made.push({ workspace, element, vault, stop })
    return { workspace, element, vault, editor }
}

/** The caret in the note, and the note holding the focus (Tiptap's
 *  `focus()` lands a frame later: a key pressed at once goes nowhere). */
async function caretAt(editor: Awaited<ReturnType<typeof open>>['editor'], where: 'start' | 'end') {
    editor.commands.focus(where)
    await waitFor(() => editor.view.hasFocus(), 3000)
    await frames()
}

/** The design chosen as a reader chooses it: the setting written, the
 *  host (here `followBorders`) painting the root. Setting the attribute
 *  by hand would last until the settings next say anything. */
async function design(workspace: Workspace, choice: 'lines' | 'none') {
    await workspace.settings.set('appearance.borders', choice)
    await waitFor(() => bordersOf() === choice, 3000)
    await frames()
}

const root = document.documentElement
const themes = ['light', 'dark'] as const
const setTheme = (theme: 'light' | 'dark') => root.setAttribute('data-theme', theme)

// ==============================================================================
// Colour: what a token computes to, how light it is, how far from another
// ==============================================================================

interface Rgb { r: number; g: number; b: number; a: number }
function parse(value: string): Rgb {
    const srgb = /color\(srgb ([^)]+)\)/.exec(value)
    if (srgb) {
        const [r, g, b, a = 1] = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number)
        return { r: r * 255, g: g * 255, b: b * 255, a }
    }
    const rgb = /rgba?\(([^)]+)\)/.exec(value)
    if (!rgb) throw new Error(`not a colour the test reads: "${value}"`)
    const [r, g, b, a = 1] = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number)
    return { r, g, b, a }
}
const over = (top: Rgb, under: Rgb): Rgb => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 })
/** A CSS colour (a `var()` too) as the root computes it. */
function colour(css: string, property: 'background-color' | 'color' = 'background-color'): Rgb {
    const probe = document.createElement('div')
    probe.setAttribute('data-borderless-probe', '')
    probe.style.setProperty(property, css)
    document.body.append(probe)
    const value = getComputedStyle(probe).getPropertyValue(property)
    probe.remove()
    return parse(value)
}
const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
/** Relative luminance (WCAG), and CIELAB lightness from it. */
const luminance = (c: Rgb) => 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b)
const lightness = (c: Rgb) => {
    const y = luminance(c)
    return y <= 216 / 24389 ? (24389 / 27) * y : 116 * Math.cbrt(y) - 16
}
const ratio = (a: Rgb, b: Rgb) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
}
const token = (name: string) => `var(--ezco-mde-${name})`

// ==============================================================================
// The switch
// ==============================================================================

describe('The borderless design’s switch', () => {
    it('declares custom properties and nothing else, in every sheet of the page (the editor’s, codeblock’s)', async () => {
        await open()
        // Every style rule of the page, the nested ones (a media query's) too.
        const rules: CSSStyleRule[] = []
        const walk = (list: CSSRuleList) => {
            for (const rule of list) {
                if (rule instanceof CSSStyleRule) rules.push(rule)
                if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules?.length) walk((rule as CSSGroupingRule).cssRules)
            }
        }
        for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
            try {
                walk(sheet.cssRules)
            } catch {
                // A sheet of another origin holds nothing of ours.
            }
        }
        const switched = rules.filter((rule) => rule.selectorText.includes(BORDERS_ATTRIBUTE))
        // (The switch is there: a test of nothing would pass too.)
        expect(switched.length).toBeGreaterThan(0)
        const offenders = switched.flatMap((rule) => [...rule.style].filter((property) => !property.startsWith('--')).map((property) => `${rule.selectorText} { ${property} }`))
        expect(offenders).toEqual([])
        // And the design is tokens, not a handful: the switch moves the
        // lines, the surfaces and the elevation.
        const declared = new Set(switched.flatMap((rule) => [...rule.style]))
        for (const name of ['--ezco-mde-line', '--ezco-mde-line-card', '--ezco-mde-line-overlay', '--ezco-mde-line-field', '--ezco-mde-line-row', '--ezco-mde-surface-sunken', '--ezco-mde-surface-raised', '--ezco-mde-surface-overlay', '--ezco-mde-elevation-overlay']) {
            expect(declared.has(name), name).toBe(true)
        }
        // The one line both designs keep is not the switch's to change.
        expect(declared.has('--ezco-mde-line-strong')).toBe(false)
    })
})

// ==============================================================================
// `lines` is what it was
// ==============================================================================

/** Elements built by class alone, read for their edge and their ground. */
function specimen(html: string, selector: string, pseudo?: string): CSSStyleDeclaration {
    const holder = document.createElement('div')
    holder.setAttribute('data-borderless-probe', '')
    holder.innerHTML = html
    document.body.append(holder)
    return getComputedStyle(holder.querySelector(selector)!, pseudo)
}

describe('The `lines` design', () => {
    // The two hairline inks and the two grounds as they stood at c66b820c,
    // before the tokens: what each specimen drew then.
    const then = {
        light: { hairline: 'rgba(0, 0, 0, 0.12)', soft: 'rgba(0, 0, 0, 0.12)', surface: 'rgb(255, 255, 255)', ground: 'rgb(255, 255, 255)' },
        dark: { hairline: 'rgba(245, 245, 245, 0.16)', soft: 'rgba(255, 255, 255, 0.14)', surface: 'rgb(37, 37, 37)', ground: 'rgb(30, 30, 30)' },
    }
    const SPECIMENS: { name: string; html: string; selector: string; edge: 'hairline' | 'soft'; side?: string; fill?: 'surface' | 'ground' | 'clear'; pseudo?: string }[] = [
        { name: 'a menu', html: '<div class="ezco-mde-context-menu"></div>', selector: '.ezco-mde-context-menu', edge: 'hairline', fill: 'surface' },
        { name: 'a menu’s separator', html: '<div class="ezco-mde-context-menu"><div class="ezco-mde-context-menu-separator"></div></div>', selector: '.ezco-mde-context-menu-separator', edge: 'hairline', side: 'background-color' },
        { name: 'the slash menu', html: '<div class="ezco-mde-slash-menu"></div>', selector: '.ezco-mde-slash-menu', edge: 'hairline', fill: 'surface' },
        { name: 'the emoji picker', html: '<div class="ezco-mde-emoji-menu"></div>', selector: '.ezco-mde-emoji-menu', edge: 'hairline', fill: 'surface' },
        { name: 'the emoji picker’s field', html: '<div class="ezco-mde-emoji-menu"><input class="ezco-mde-emoji-search"></div>', selector: '.ezco-mde-emoji-search', edge: 'hairline' },
        { name: 'the link popover', html: '<div class="ezco-mde-link-popover"></div>', selector: '.ezco-mde-link-popover', edge: 'hairline', fill: 'surface' },
        { name: 'a link’s card', html: '<div class="ezco-mde-link-card"></div>', selector: '.ezco-mde-link-card', edge: 'hairline', fill: 'surface' },
        { name: 'a comment’s bubble', html: '<div class="ezco-mde-comment-bubble"></div>', selector: '.ezco-mde-comment-bubble', edge: 'hairline', fill: 'surface' },
        { name: 'a reply’s field', html: '<div class="ezco-mde-comment-reply"><button class="ezco-mde-comment-reply-field"></button></div>', selector: '.ezco-mde-comment-reply-field', edge: 'hairline', fill: 'surface' },
        { name: 'a reaction’s chip', html: '<button class="ezco-mde-comment-reaction"></button>', selector: '.ezco-mde-comment-reaction', edge: 'hairline', fill: 'surface' },
        { name: 'a history entry', html: '<div class="ezco-mde-history-bubble"></div>', selector: '.ezco-mde-history-bubble', edge: 'hairline', fill: 'surface' },
        { name: 'an embedded note', html: '<div class="ezco-mde-embed--note"></div>', selector: '.ezco-mde-embed--note', edge: 'soft' },
        { name: 'a player’s card', html: '<div class="ezco-mde-player-card"></div>', selector: '.ezco-mde-player-card', edge: 'soft' },
        { name: 'a composer’s well', html: '<div class="ezco-mde-comment-input"></div>', selector: '.ezco-mde-comment-input', edge: 'soft', fill: 'ground' },
        { name: 'the backlinks’ rule', html: '<div class="ezco-mde-links"></div>', selector: '.ezco-mde-links', edge: 'soft', side: 'border-top-color' },
        { name: 'the share dialog’s field', html: '<input class="ezco-mde-share-link">', selector: '.ezco-mde-share-link', edge: 'hairline' },
        // The window's own parts, as mission 11's item A left them.
        { name: 'a settings card’s row rule', html: '<div class="ezco-mde-settings-row"></div><div class="ezco-mde-settings-row"></div>', selector: '.ezco-mde-settings-row + .ezco-mde-settings-row', edge: 'hairline', side: 'background-color', pseudo: '::before' },
        { name: 'the settings page’s sidebar', html: '<div class="ezco-mde-settings-side"></div>', selector: '.ezco-mde-settings-side', edge: 'soft', side: 'border-inline-end-color', fill: 'ground' },
        { name: 'a settings field', html: '<input class="ezco-mde-settings-field">', selector: '.ezco-mde-settings-field', edge: 'hairline', fill: 'surface' },
        { name: 'a keycap', html: '<kbd class="ezco-mde-keycap"></kbd>', selector: '.ezco-mde-keycap', edge: 'hairline', fill: 'surface' },
        { name: 'the single editor’s floating bar', html: '<div class="cm-toolbar-panel ezco-mde-toolbar"></div>', selector: '.ezco-mde-toolbar', edge: 'hairline', fill: 'surface' },
    ]
    for (const theme of themes) {
        it(`draws the edges and grounds it drew before the tokens (${theme})`, async () => {
            await open()
            setTheme(theme)
            expect(bordersOf()).toBe('lines')
            const drawn: Record<string, string> = {}
            const expected: Record<string, string> = {}
            for (const each of SPECIMENS) {
                const style = specimen(each.html, each.selector, each.pseudo)
                drawn[each.name] = style.getPropertyValue(each.side ?? 'border-top-color') + (each.fill ? ` on ${style.backgroundColor}` : '')
                expected[each.name] = then[theme][each.edge] + (each.fill ? ` on ${each.fill === 'clear' ? 'rgba(0, 0, 0, 0)' : then[theme][each.fill]}` : '')
            }
            expect(drawn).toEqual(expected)
        })
    }

    for (const theme of themes) {
        it(`draws the pane’s bar, its tabs, the side list’s column and a split’s seam as item A left them (${theme})`, async () => {
            const { element, workspace } = await open()
            setTheme(theme)
            const was = then[theme]
            // The side panel with the tabs in the bar: no ground of its
            // own and as tall as its rows, beside the note's column (in
            // this 1200px pane there is no spare room, so it touches the
            // pane's edge in both designs; the capture's 1400px shows it
            // 63px in).
            const beside = element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail')!
            await waitFor(() => beside.getBoundingClientRect().height > 0, 5000)
            expect(parse(getComputedStyle(beside).backgroundColor).a).toBe(0)
            expect(beside.getBoundingClientRect().height).toBeLessThan(300)
            workspace.open('map.md', { newTab: true })
            await waitFor(() => !!element.querySelector('.ezco-mde-pane-head .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab:not(.cm-toolbar-tab-add)'), 5000)
            const head = getComputedStyle(element.querySelector('.ezco-mde-pane-head')!)
            const bar = element.querySelector('.ezco-mde-pane-head .ezco-mde-pane-bar:not([hidden])')!
            const shown = getComputedStyle(bar.querySelector('.cm-toolbar-input-container')!)
            const other = getComputedStyle(bar.querySelector('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')!)
            const tint = colour('color-mix(in srgb, var(--ezco-mde-fg) 6%, var(--ezco-mde-bg))')
            expect({ edge: head.borderBottomColor, ground: head.backgroundColor }).toEqual({ edge: was.hairline, ground: was.ground })
            expect({ edge: shown.borderTopColor, ground: shown.backgroundColor, shadow: shown.boxShadow }).toEqual({ edge: was.hairline, ground: was.ground, shadow: 'none' })
            expect(other.borderTopColor).toBe(was.hairline)
            expect(parse(other.backgroundColor)).toEqual(tint)

            // The side list's column: its inner hairline in the soft ink,
            // on the note's ground.
            await workspace.settings.set('layout.tabs', 'side')
            await waitFor(() => !!element.querySelector('.ezco-mde-pane.is-side-tabs .ezco-mde-side-tabs-row'), 5000)
            const rail = getComputedStyle(element.querySelector('.ezco-mde-pane.is-side-tabs .ezco-mde-content > .ezco-mde-rail')!)
            expect({ edge: rail.borderInlineEndColor, ground: rail.backgroundColor }).toEqual({ edge: was.soft, ground: was.ground })
            // A split's seam: one pixel of the hairline, in the middle of
            // the handle's nine.
            await workspace.settings.set('layout.tabs', 'top')
            workspace.split('row')
            await waitFor(() => !!element.querySelector('.ezco-mde-split-handle[data-direction="row"]'), 5000)
            const seam = getComputedStyle(element.querySelector('.ezco-mde-split-handle[data-direction="row"]')!, '::before')
            expect({ ink: seam.backgroundColor, width: seam.inlineSize, at: seam.insetInlineStart }).toEqual({ ink: was.hairline, width: '1px', at: '4px' })
        })
    }

    it('keeps a code window on its code theme’s own ground, its edge the hairline', async () => {
        const { element, workspace } = await open()
        const scroller = element.querySelector<HTMLElement>('.cm-editor[data-fence] .cm-scroller')!
        const window = scroller.closest<HTMLElement>('.cm-editor')!
        // The theme's own, whichever it is: the parts follow the window.
        expect(getComputedStyle(scroller).backgroundColor).toBe(parseToRgb(getComputedStyle(window).getPropertyValue('--cm-background')))
        expect(getComputedStyle(scroller).borderTopColor).toBe('rgba(0, 0, 0, 0.12)')
        // A host may run the code theme apart from the note's (dark code
        // in a light note): the window is then the code theme's dark, not
        // a surface of the note's.
        workspace.focused().editor.commands.setCodeblockTheme({ dark: true })
        await waitFor(() => getComputedStyle(scroller).backgroundColor === 'rgb(30, 30, 30)', 3000)
        const tab = element.querySelector<HTMLElement>('.cm-editor[data-fence] .cm-toolbar-input-container')!
        expect(getComputedStyle(tab).backgroundColor).toBe('rgb(30, 30, 30)')
    })
})

/** `#rrggbb` (a theme's own spelling) as the computed `rgb(…)`. */
function parseToRgb(value: string): string {
    const c = colour(value.trim())
    return `rgb(${c.r}, ${c.g}, ${c.b})`
}

// ==============================================================================
// `none`: no line outside the kept list
// ==============================================================================

/** The lines drawn now that the kept list does not name. */
const strays = () => visibleLines(KEPT).filter((line) => !line.kept).map((line) => `${line.component} (${line.kind}) at ${line.where}`)

/** The main scenes, each opened as a person would. `leave` puts the
 *  page back for the next. */
const SCENES: { name: string; enter: (made: Awaited<ReturnType<typeof open>>) => Promise<void>; leave?: (made: Awaited<ReturnType<typeof open>>) => Promise<void> }[] = [
    { name: 'the note at rest', enter: async () => {} },
    {
        name: 'a code window holding the caret',
        enter: async ({ element }) => {
            await userEvent.click(element.querySelector<HTMLElement>('.cm-editor[data-fence] .cm-line')!)
            await frames()
        },
    },
    {
        name: 'the block menu',
        enter: async ({ editor }) => {
            await caretAt(editor, 'start')
            await userEvent.keyboard(mod('/'))
            await waitFor(() => !!document.querySelector('.ezco-mde-context-menu'), 3000)
        },
        leave: async () => {
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !document.querySelector('.ezco-mde-context-menu'), 3000)
        },
    },
    {
        name: 'the slash menu',
        enter: async ({ editor }) => {
            await caretAt(editor, 'end')
            await userEvent.keyboard('{Enter}/')
            await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu'), 3000)
        },
        leave: async () => {
            await userEvent.keyboard('{Escape}{Backspace}')
            await waitFor(() => !document.querySelector('.ezco-mde-slash-menu'), 3000)
        },
    },
    {
        name: 'the bar’s list',
        enter: async ({ editor, element }) => {
            await caretAt(editor, 'start')
            await userEvent.keyboard(mod('p'))
            await waitFor(() => !!element.querySelector('.ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result'), 5000)
        },
        leave: async () => {
            await userEvent.keyboard('{Escape}')
        },
    },
    {
        name: 'three tabs in the bar',
        enter: async ({ workspace, element }) => {
            workspace.open('map.md', { newTab: true })
            await waitFor(() => element.querySelectorAll('.ezco-mde-pane-head .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab:not(.cm-toolbar-tab-add)').length >= 1, 5000)
        },
    },
    {
        name: 'the tabs in the side panel',
        enter: async ({ workspace, element }) => {
            await workspace.settings.set('layout.tabs', 'side')
            await waitFor(() => !!element.querySelector('.ezco-mde-pane.is-side-tabs .ezco-mde-side-tabs-row'), 5000)
        },
        leave: async ({ workspace, element }) => {
            await workspace.settings.set('layout.tabs', 'top')
            await waitFor(() => !element.querySelector('.ezco-mde-pane.is-side-tabs'), 5000)
        },
    },
    {
        name: 'the comments panel',
        enter: async ({ editor, element }) => {
            await waitFor(() => !!element.querySelector('.ezco-mde-comment-tag'), 8000)
            editor.commands.toggleCommentsPanel()
            await waitFor(() => !!element.querySelector('.ezco-mde-comment-card'), 5000)
        },
        leave: async () => {},
    },
    {
        name: 'a split',
        enter: async ({ workspace, editor, element }) => {
            void editor
            void element
            workspace.split('row')
            await waitFor(() => workspace.panes().length === 2 && !!document.querySelector('.ezco-mde-split-handle'), 5000)
        },
    },
    {
        name: 'the settings page',
        enter: async ({ workspace, element }) => {
            workspace.openSettings('appearance')
            await waitFor(() => !!element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-settings-page'), 5000)
        },
    },
]

describe('The `none` design', () => {
    for (const theme of themes) {
        it(`draws no line outside the kept list, in the main scenes (${theme})`, async () => {
            const made = await open()
            setTheme(theme)
            // The detector sees lines at all: in `lines` the code window's
            // hairline, for one, is a stray.
            await frames()
            const before = strays()
            expect(before.some((line) => line.startsWith('.cm-scroller (border)')), before.join('\n')).toBe(true)
            await design(made.workspace, 'none')
            const found: Record<string, string[]> = {}
            for (const scene of SCENES) {
                await scene.enter(made)
                await frames()
                const lines = strays()
                if (lines.length) found[scene.name] = lines
                await scene.leave?.(made)
            }
            expect(found).toEqual({})
        })
    }

    for (const theme of themes) {
        it(`puts each part on its step: the bar and the side list’s column sunken, the note on the ground, cards raised, menus overlays (${theme})`, async () => {
            const { element, workspace, editor } = await open()
            setTheme(theme)
            await design(workspace, 'none')
            const rgb = (c: Rgb) => `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`
            const sunken = rgb(colour(token('surface-sunken')))
            const raised = rgb(colour(token('surface-raised')))
            const overlay = rgb(colour(token('surface-overlay')))
            const groundOf = (selector: string, within: ParentNode = element) => getComputedStyle(within.querySelector(selector)!).backgroundColor
            // (The steps are three colours and the ground a fourth.)
            expect(new Set([sunken, raised, overlay, rgb(colour(token('bg')))]).size).toBe(theme === 'light' ? 3 : 4)
            workspace.open('map.md', { newTab: true })
            await waitFor(() => !!element.querySelector('.ezco-mde-pane-head .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab:not(.cm-toolbar-tab-add)'), 5000)
            expect(groundOf('.ezco-mde-pane-head')).toBe(sunken)
            // The side panel with the tabs in the bar: a column of the
            // bar's surface (in `lines` it has no ground of its own).
            expect(groundOf('.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail')).toBe(sunken)
            // The shown tab is not the bar's colour, and a tab at rest is.
            const bar = element.querySelector('.ezco-mde-pane-head .ezco-mde-pane-bar:not([hidden])')!
            expect(groundOf('.cm-toolbar-input-container', bar)).toBe(rgb(colour(token('surface-tab-shown'))))
            expect(parse(groundOf('.cm-toolbar-tab:not(.cm-toolbar-tab-add)', bar)).a).toBe(0)
            expect(getComputedStyle(bar.querySelector('.cm-toolbar-input-container')!).boxShadow).not.toBe('none')
            // A code window is a raised card, its shown tab one piece with it.
            workspace.closeTab()
            await waitFor(() => !!element.querySelector('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence] .cm-scroller'), 5000)
            expect(groundOf('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence] .cm-scroller')).toBe(raised)
            expect(groundOf('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence] .cm-toolbar-input-container')).toBe(raised)
            // And the only one: a tab that is not shown has no fill (in
            // light its tint was five levels from the shown tab's).
            // (Waited for: a tab's ground changes over 120ms, and is read
            // as a colour between the two on the way.)
            const unshown = () => groundOf('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence] .cm-toolbar-tab:not(.cm-toolbar-tab-add)')
            await waitFor(() => /^rgba?\(/.test(unshown()), 3000)
            expect(parse(unshown()).a).toBe(0)
            // A menu.
            await caretAt(workspace.focused().editor ?? editor, 'start')
            await userEvent.keyboard(mod('/'))
            await waitFor(() => !!document.querySelector('.ezco-mde-context-menu'), 3000)
            expect(groundOf('.ezco-mde-context-menu', document)).toBe(overlay)
            expect(getComputedStyle(document.querySelector('.ezco-mde-context-menu')!).boxShadow).not.toBe('none')
            await userEvent.keyboard('{Escape}')
            // The side list's column, joined to the bar.
            await workspace.settings.set('layout.tabs', 'side')
            await waitFor(() => !!element.querySelector('.ezco-mde-pane.is-side-tabs .ezco-mde-side-tabs-row'), 5000)
            expect(groundOf('.ezco-mde-pane.is-side-tabs .ezco-mde-content > .ezco-mde-rail')).toBe(sunken)
            expect(groundOf('.ezco-mde-side-tabs')).toBe(sunken)
            await workspace.settings.set('layout.tabs', 'top')
            // The settings page: a sunken sidebar, raised cards, on the note's ground.
            workspace.openSettings('appearance')
            await waitFor(() => !!element.querySelector('.ezco-mde-settings-page .ezco-mde-settings-card'), 5000)
            expect(groundOf('.ezco-mde-settings-side')).toBe(sunken)
            expect(groundOf('.ezco-mde-settings-card')).toBe(raised)
            // A control on a card: white on the card's tint in light (a
            // fill there was grey on grey), the fill in dark; told from
            // its card either way.
            const control = parse(groundOf('.ezco-mde-settings-card .ezco-mde-select > select'))
            if (theme === 'light') expect(control).toMatchObject({ r: 255, g: 255, b: 255, a: 1 })
            expect(Math.abs(lightness(over(control, colour(token('surface-raised')))) - lightness(colour(token('surface-raised'))))).toBeGreaterThanOrEqual(4)
        })
    }

    for (const theme of themes) {
        it(`draws selection one way a kind: a tab a lifted pill, a list’s current item the tint with the bar, the solid accent the keyboard’s cursor alone (${theme})`, async () => {
            const { element, workspace, editor } = await open()
            setTheme(theme)
            editor.commands.toggleFileTree()
            await waitFor(() => !!element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-files-item.is-current'), 5000)
            ;(document.activeElement as HTMLElement | null)?.blur?.()
            const rgb = (c: Rgb) => `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`
            const accent = rgb(colour(token('accent')))
            const body = () => element.querySelector('.ezco-mde-pane-body:not([hidden])')!
            /**
             * The selected states, each with its kind (the lead's rule for
             * `none`): a `tab` is a lifted pill of the note's surface, a
             * list's `current` item the pale tint with the 2px bar, and the
             * solid accent is the keyboard's `cursor` in a menu or a list.
             * A state added later is added here with its kind.
             */
            const STATES: { what: string; kind: 'tab' | 'current' | 'cursor'; find: () => HTMLElement | null }[] = [
                { what: 'the bar’s shown tab', kind: 'tab', find: () => element.querySelector('.ezco-mde-pane-head .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-strip > .cm-toolbar-input-container') },
                { what: 'the side list’s shown tab', kind: 'tab', find: () => body().querySelector('.ezco-mde-side-tabs-row[aria-selected="true"]') },
                { what: 'the outline’s current heading', kind: 'current', find: () => body().querySelector('.ezco-mde-sidebar-link.is-active') },
                { what: 'the open file', kind: 'current', find: () => body().querySelector('.ezco-mde-files-item.is-current') },
                { what: 'the settings page’s chosen section', kind: 'current', find: () => element.querySelector('.ezco-mde-settings-tab[aria-selected="true"]') },
                { what: 'a menu’s row under the keyboard', kind: 'cursor', find: () => document.querySelector('.ezco-mde-context-menu-item:focus') },
            ]
            /** How a state is drawn now: its kind as the pixels say it. */
            const drawn = (row: HTMLElement) => {
                const style = getComputedStyle(row)
                // (A ground on its way from one colour to another over the
                // rows' 120ms is read as a space the test does not parse.)
                let ground: Rgb
                try {
                    ground = parse(style.backgroundColor)
                } catch {
                    return 'changing'
                }
                if (style.backgroundColor === accent) return 'cursor'
                if (ground.a > 0 && ground.a < 0.5 && style.boxShadow.includes('inset')) return 'current'
                if (style.backgroundColor === rgb(colour(token('surface-tab-shown'))) && style.boxShadow !== 'none' && !style.boxShadow.includes('inset')) return 'tab'
                return `other (${style.backgroundColor}; ${style.boxShadow})`
            }
            const kindsNow = () => Object.fromEntries(STATES.map((state) => [state.what, state.find()]).filter(([, row]) => !!row).map(([what, row]) => [what, drawn(row as HTMLElement)]))
            const selected = () =>
                [...body().querySelectorAll<HTMLElement>('.ezco-mde-side-tabs-row[aria-selected="true"], .ezco-mde-sidebar-link.is-active, .ezco-mde-files-item.is-current')].map((row) => {
                    const style = getComputedStyle(row)
                    const box = row.getBoundingClientRect()
                    return { what: row.className.split(' ')[0], solid: style.backgroundColor === accent, left: box.left, right: box.right, radius: style.borderTopLeftRadius }
                })
            const gapOver = (lower: string, upper: string) => {
                const rows = [...body().querySelectorAll<HTMLElement>(upper)]
                return body().querySelector(lower)!.getBoundingClientRect().top - rows[rows.length - 1].getBoundingClientRect().bottom
            }
            // `lines`, as it was: the outline's and the files' own rows both
            // the accent's fill, a heading's fill indented with its words.
            // (Waited for: a row's ground changes over 120ms with the theme.)
            await waitFor(() => selected().length === 2 && selected().every((row) => row.solid), 5000)
            expect(selected().map((row) => row.solid)).toEqual([true, true])
            expect(selected().map((row) => row.radius)).toEqual(['5px', '4px'])
            // A heading a level down: its row's box starts 12px further in.
            const lefts = () => [...body().querySelectorAll<HTMLElement>('.ezco-mde-sidebar-link')].map((link) => Math.round(link.getBoundingClientRect().left))
            expect(lefts().length).toBe(2)
            expect(lefts()[1] - lefts()[0]).toBe(12)

            await design(workspace, 'none')
            // The tabs in the bar: its shown tab, and the two lists' items.
            await waitFor(() => selected().length === 2 && !selected().some((row) => row.solid) && !Object.values(kindsNow()).includes('changing'), 5000)
            expect(kindsNow()).toEqual({ 'the bar’s shown tab': 'tab', 'the outline’s current heading': 'current', 'the open file': 'current' })
            const alone = selected()
            // Every heading's row is the same box whatever its depth (the
            // depth is inside it), and one box with the file's row: the
            // same edges, the same radius.
            expect(lefts()[1]).toBe(lefts()[0])
            expect(new Set(alone.map((row) => row.radius)).size).toBe(1)
            expect(Math.abs(alone[0].left - alone[1].left)).toBeLessThanOrEqual(2)
            expect(Math.abs(alone[0].right - alone[1].right)).toBeLessThanOrEqual(2)
            // The outline and the files: more than a row (28px) apart.
            expect(gapOver('.ezco-mde-files-item', '.ezco-mde-sidebar-link')).toBeGreaterThanOrEqual(28)

            // The tabs in the side panel: the shown tab is the same pill
            // there, not a solid slab; the lists' items as they were.
            await workspace.settings.set('layout.tabs', 'side')
            await waitFor(() => selected().length === 3 && kindsNow()['the side list’s shown tab'] === 'tab', 5000)
            await frames()
            expect(kindsNow()).toMatchObject({ 'the side list’s shown tab': 'tab', 'the outline’s current heading': 'current', 'the open file': 'current' })
            expect(selected().some((row) => row.solid)).toBe(false)
            // One corner a kind: the side list's pill has the bar's tabs'.
            expect(selected()[0].radius).toBe('6px')
            expect(gapOver('.ezco-mde-sidebar-link', '.ezco-mde-side-tabs-new')).toBeGreaterThanOrEqual(28)
            // The keyboard on the open file: the accent's ring, not the
            // fill's own ink.
            const file = body().querySelector<HTMLElement>('.ezco-mde-files-item.is-current')!
            // (A key first: a focus set by script counts as the keyboard's
            // only after one.)
            await userEvent.keyboard('{Shift}')
            file.focus()
            await waitFor(() => file.matches(':focus-visible') && getComputedStyle(file).boxShadow.includes('3.5px'), 3000)
            const ring = getComputedStyle(file).boxShadow
            expect(ring).toContain(accent)
            expect(ring).not.toContain('rgb(255, 255, 255)')

            // The solid accent: the keyboard's cursor in a menu.
            await workspace.settings.set('layout.tabs', 'top')
            await caretAt(workspace.focused().editor ?? editor, 'start')
            await userEvent.keyboard(mod('/'))
            await waitFor(() => !!document.querySelector('.ezco-mde-context-menu'), 3000)
            await userEvent.keyboard('{ArrowDown}')
            await waitFor(() => kindsNow()['a menu’s row under the keyboard'] === 'cursor', 3000)
            await userEvent.keyboard('{Escape}')
            // The settings page's chosen section: a list's current item.
            workspace.openSettings('appearance')
            await waitFor(() => kindsNow()['the settings page’s chosen section'] === 'current', 5000)
        })
    }

    it('catches a component that hard-codes a border', async () => {
        const { element, workspace } = await open()
        await design(workspace, 'none')
        expect(strays()).toEqual([])
        // What a component written without the tokens would do.
        const added = document.createElement('div')
        added.className = 'ezco-mde-added-later'
        Object.assign(added.style, { width: '80px', height: '24px', border: '1px solid rgba(127, 127, 127, 0.5)' })
        element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-content')!.append(added)
        expect(strays()).toEqual([expect.stringContaining('.ezco-mde-added-later (border)')])
        // And the same component on a token is quiet.
        added.style.border = `1px solid ${token('line-card')}`
        expect(strays()).toEqual([])
    })

    // --------------------------------------------------------------------------
    // The steps: adjacent surfaces are told apart, and text stays legible
    // --------------------------------------------------------------------------

    // The floors (docs/borderless.md, "The steps"), in CIELAB lightness,
    // the same in both themes since the first reader found 4.4 to 4.9
    // "timid": 6.0 between the note and anything that stands against it
    // (a bar, a side panel, a card, a code window, a field, a menu in
    // dark), 4.0 between two things inside the chrome (a hovered row or a
    // field on its bar, card or menu; a tab pointed at).
    const FLOOR = { note: 6.0, within: 4.0 }
    /** A block inside the note (a card, a code window, a frame): the
     *  second reader found one grey for the chrome and the note's blocks
     *  "half grey slab", so in light a block is a lighter tint of its own
     *  (4.5 or more from the note, and 2 or more lighter than the
     *  chrome); in dark it keeps the note's floor. */
    const BLOCK = { light: 4.5, dark: 6.0 }
    for (const theme of themes) {
        it(`keeps what stands against the note ${FLOOR.note} L* from it and the chrome’s own steps ${FLOOR.within} apart, text on each legible (${theme})`, async () => {
            const { workspace } = await open()
            setTheme(theme)
            await design(workspace, 'none')
            const ground = colour(token('bg'))
            const sunken = colour(token('surface-sunken'))
            const raised = colour(token('surface-raised'))
            const overlay = colour(token('surface-overlay'))
            const field = (under: Rgb) => over(colour(token('surface-field')), under)
            const hover = (under: Rgb) => over(colour(token('context-menu-item-bg-hover')), under)
            const accent = colour(token('accent'))
            /** The pairs that meet in the app, by name. */
            const pairs: Record<string, [Rgb, Rgb]> = {
                'a bar or side panel against the note': [sunken, ground],
                'a card or code window on the note': [raised, ground],
                'a field on the note': [field(ground), ground],
                'a field in a bar': [field(sunken), sunken],
                'a field in a card': [field(raised), raised],
                'a field in a menu': [field(overlay), overlay],
                'the shown tab in its bar': [colour(token('surface-tab-shown')), sunken],
                'a tab pointed at, in its bar': [over(colour(token('surface-tab-hover')), sunken), sunken],
                'the shown tab beside a tab pointed at': [colour(token('surface-tab-shown')), over(colour(token('surface-tab-hover')), sunken)],
                'a split’s seam between two notes': [colour(token('gap-fill')), ground],
                'a hovered row in a side panel': [hover(sunken), sunken],
                'a hovered row in a menu': [hover(overlay), overlay],
            }
            // An overlay is told from what is under it by its surface in
            // dark; in light it is the ground's own white and its shadow
            // carries it (measured below).
            if (theme === 'dark') {
                pairs['a menu over the note'] = [overlay, ground]
                pairs['a menu over a card or code'] = [overlay, raised]
                pairs['a menu over a bar'] = [overlay, sunken]
            }
            const steps = Object.fromEntries(Object.entries(pairs).map(([name, [a, b]]) => [name, Math.round(Math.abs(lightness(a) - lightness(b)) * 10) / 10]))
            // A pair with the note in it takes the note's floor.
            const floorOf = (name: string) => (name === 'a card or code window on the note' ? BLOCK[theme] : name === 'the shown tab beside a tab pointed at' ? 2.0 : pairs[name].includes(ground) ? FLOOR.note : FLOOR.within)
            const close = Object.entries(steps).filter(([name, step]) => step < floorOf(name))
            // The shown tab is the note's colour and the stronger of the
            // two beside a tab pointed at (in dark by 2.3 L*, its shadow
            // and its ink: a hover that can be seen on the dark bar and a
            // tab that is the note's colour leave no more).
            expect(Math.abs(lightness(colour(token('surface-tab-shown'))) - lightness(ground))).toBe(0)
            expect(Math.abs(lightness(colour(token('surface-tab-shown'))) - lightness(sunken))).toBeGreaterThan(Math.abs(lightness(over(colour(token('surface-tab-hover')), sunken)) - lightness(sunken)))
            // In light the chrome is the deepest tint: a block in the note
            // is at least 2 L* lighter than it.
            if (theme === 'light') expect(lightness(raised) - lightness(sunken)).toBeGreaterThanOrEqual(2)
            expect(close, JSON.stringify(steps, null, 1)).toEqual([])

            // Light: the overlay's shadow is there, and dark enough to be
            // an edge on white (its layers' alphas, summed).
            const shadow = getComputedStyle(root).getPropertyValue('--ezco-mde-elevation-overlay')
            const resolved = specimen('<div class="ezco-mde-context-menu"></div>', '.ezco-mde-context-menu').boxShadow
            expect(resolved).not.toBe('none')
            const alphas = [...resolved.matchAll(/rgba?\([^)]*\)/g)].map((m) => parse(m[0]).a)
            expect(alphas.reduce((sum, a) => sum + a, 0), shadow).toBeGreaterThanOrEqual(theme === 'light' ? 0.3 : 0.5)

            // Text: the ink on every surface at 4.5:1, muted ink at 3:1.
            const ink = colour(token('fg'), 'color')
            const menuInk = colour(token('context-menu-color'), 'color')
            const muted = colour(token('context-menu-item-color-muted'), 'color')
            const surfaces: Record<string, Rgb> = { ground, sunken, raised, overlay, 'a field in a bar': field(sunken), 'a field in a card': field(raised), 'a hovered row in a bar': hover(sunken) }
            const legible = Object.fromEntries(
                Object.entries(surfaces).map(([name, surface]) => [name, { ink: Math.round(ratio(over(ink, surface), surface) * 10) / 10, menu: Math.round(ratio(over(menuInk, surface), surface) * 10) / 10, muted: Math.round(ratio(over(muted, surface), surface) * 10) / 10 }]),
            )
            for (const [name, each] of Object.entries(legible)) {
                expect(each.ink, `${name}: ${JSON.stringify(legible)}`).toBeGreaterThanOrEqual(4.5)
                expect(each.menu, name).toBeGreaterThanOrEqual(4.5)
                expect(each.muted, `${name} muted`).toBeGreaterThanOrEqual(3)
            }

            // A selected row (the accent's fill) is told from a hovered
            // row and from the panel it is in, by more than a step.
            expect(Math.abs(lightness(accent) - lightness(hover(sunken)))).toBeGreaterThan(10)
            expect(Math.abs(lightness(accent) - lightness(sunken))).toBeGreaterThan(10)
            expect(Math.abs(lightness(hover(sunken)) - lightness(sunken))).toBeGreaterThanOrEqual(FLOOR.within)
        })
    }

    // --------------------------------------------------------------------------
    // The ring stays
    // --------------------------------------------------------------------------

    it('still rings a control that holds the keyboard’s focus: a menu’s row, the fields, a code window’s tab', async () => {
        const { editor, element, workspace } = await open()
        await design(workspace, 'none')
        /** What marks the focused element: a ring of its own, or the
         *  filled row a list uses for its focus. */
        const marked = () => {
            const el = document.activeElement as HTMLElement
            const style = getComputedStyle(el)
            const ring = visibleLines(KEPT, el.parentElement ?? el).some((line) => line.kind === 'ring' || line.kind === 'border')
            const fill = parse(style.backgroundColor).a > 0
            return { ring, fill, what: `${el.tagName.toLowerCase()}.${el.className}` }
        }
        // A field whose border was its only edge: the link popover's.
        await caretAt(editor, 'start')
        const link = element.querySelector<HTMLElement>('.ezco-mde-body a[href]')!
        await userEvent.click(link)
        await userEvent.keyboard(mod('k'))
        await waitFor(() => !!document.activeElement?.matches('.ezco-mde-link-popover-input'), 3000)
        expect(marked()).toMatchObject({ ring: true })
        // Tab: its buttons wear the ring in turn.
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement?.closest('.ezco-mde-link-popover')).not.toBeNull()
        expect(marked()).toMatchObject({ ring: true })
        await userEvent.keyboard('{Escape}')

        // A menu's row: the focus is the row's fill (as in `lines`).
        await caretAt(editor, 'start')
        await userEvent.keyboard(mod('/'))
        await waitFor(() => !!document.querySelector('.ezco-mde-context-menu'), 3000)
        await userEvent.keyboard('{ArrowDown}')
        expect(document.activeElement?.matches('.ezco-mde-context-menu-item')).toBe(true)
        expect(marked()).toMatchObject({ fill: true })
        await userEvent.keyboard('{Escape}')

        // The emoji picker's search field.
        await caretAt(editor, 'end')
        await userEvent.keyboard('{Enter}:app')
        await waitFor(() => !!document.querySelector('.ezco-mde-emoji-menu'), 10_000)
        const search = document.querySelector<HTMLElement>('.ezco-mde-emoji-search')
        if (search) {
            search.focus()
            await frames()
            expect(marked()).toMatchObject({ ring: true })
        }
        await userEvent.keyboard('{Escape}')
    })

    it('a reply being written in wears the accent’s ring in `none`, and keeps its neutral edge in `lines`', async () => {
        const { workspace } = await open()
        // The field as the composer draws it while it holds the caret.
        const holder = document.createElement('div')
        holder.setAttribute('data-borderless-probe', '')
        holder.innerHTML = '<div class="ezco-mde-comment-reply"><div class="ezco-mde-comment-reply-field is-composing"><input></div></div>'
        document.body.append(holder)
        const field = holder.querySelector<HTMLElement>('.ezco-mde-comment-reply-field')!
        holder.querySelector('input')!.focus()
        const edge = () => ({ colour: getComputedStyle(field).borderTopColor, ring: getComputedStyle(field).boxShadow })
        const accent = colour(token('accent'))
        const isAccent = (value: string) => { const c = parse(value); return Math.abs(c.r - accent.r) < 2 && Math.abs(c.g - accent.g) < 2 && Math.abs(c.b - accent.b) < 2 && c.a === 1 }
        await waitFor(() => { try { parse(edge().colour); return true } catch { return false } }, 3000)
        expect(isAccent(edge().colour)).toBe(false)
        expect(edge().ring).toBe('none')
        await design(workspace, 'none')
        await waitFor(() => { try { return isAccent(edge().colour) } catch { return false } }, 3000)
        expect(edge().ring).not.toBe('none')
    })

    // --------------------------------------------------------------------------
    // Nothing moves
    // --------------------------------------------------------------------------

    it('moves nothing: the bar, a tab, the code window, a table, a menu and its rows are the same boxes in both designs', async () => {
        const { editor, element, workspace } = await open()
        const boxes = async () => {
            await caretAt(editor, 'start')
            await userEvent.keyboard(mod('/'))
            await waitFor(() => !!document.querySelector('.ezco-mde-context-menu'), 3000)
            await frames()
            const measured: Record<string, string> = {}
            const take = (name: string, el: Element | null | undefined) => {
                if (!el) return void (measured[name] = 'absent')
                const r = el.getBoundingClientRect()
                measured[name] = `${r.left},${r.top} ${r.width}x${r.height}`
            }
            take('the pane’s bar', element.querySelector('.ezco-mde-pane-head'))
            take('the shown tab', element.querySelector('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input-container'))
            take('the note’s column', element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body'))
            take('the code window', element.querySelector('.cm-editor[data-fence]:not([data-tab-hidden="true"])'))
            take('the code', element.querySelector('.cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-content'))
            take('a code tab', element.querySelector('.cm-editor[data-fence] .cm-toolbar-tab'))
            take('the table', element.querySelector('.ezco-mde-body table'))
            take('the callout', element.querySelector('.ezco-mde-callout'))
            take('the menu', document.querySelector('.ezco-mde-context-menu'))
            take('a menu’s row', document.querySelector('.ezco-mde-context-menu-item'))
            take('a menu’s second row', document.querySelectorAll('.ezco-mde-context-menu-item')[1])
            take('a menu’s separator', document.querySelector('.ezco-mde-context-menu-separator'))
            take('the side panel', element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail'))
            take('an outline row', element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-sidebar-link'))
            take('the bar’s side panel button', element.querySelector('.ezco-mde-pane-head .ezco-mde-side-toggle'))
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !document.querySelector('.ezco-mde-context-menu'), 3000)
            return measured
        }
        // The window's other states, each measured in both designs: the
        // tabs in the side panel, a split, the settings page.
        const states = async () => {
            const measured: Record<string, string> = {}
            const take = (name: string, el: Element | null | undefined) => {
                if (!el) return void (measured[name] = 'absent')
                const r = el.getBoundingClientRect()
                measured[name] = `${r.left},${r.top} ${r.width}x${r.height}`
            }
            await workspace.settings.set('layout.tabs', 'side')
            await waitFor(() => !!element.querySelector('.ezco-mde-pane.is-side-tabs .ezco-mde-side-tabs-row'), 5000)
            await frames()
            take('side tabs: the panel’s column', element.querySelector('.ezco-mde-pane.is-side-tabs .ezco-mde-content > .ezco-mde-rail'))
            take('side tabs: a row', element.querySelector('.ezco-mde-side-tabs-row'))
            take('side tabs: the search pill', element.querySelector('.ezco-mde-pane-head .ezco-mde-bar-search'))
            take('side tabs: the note’s column', element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body'))
            await workspace.settings.set('layout.tabs', 'top')
            await waitFor(() => !element.querySelector('.ezco-mde-pane.is-side-tabs'), 5000)
            const second = workspace.split('row')
            await waitFor(() => element.querySelectorAll('.ezco-mde-pane').length === 2, 5000)
            await frames()
            const panes = [...element.querySelectorAll('.ezco-mde-pane')]
            take('a split: the first pane', panes[0])
            take('a split: the second pane', panes[1])
            take('a split: the handle', element.querySelector('.ezco-mde-split-handle'))
            workspace.openSettings('appearance')
            await waitFor(() => !!element.querySelector('.ezco-mde-settings-page .ezco-mde-settings-card'), 5000)
            await frames()
            take('settings: the sidebar', element.querySelector('.ezco-mde-settings-side'))
            take('settings: a card', element.querySelector('.ezco-mde-settings-card'))
            take('settings: a row', element.querySelector('.ezco-mde-settings-row'))
            take('settings: a segmented control', element.querySelector('.ezco-mde-settings-row .ezco-mde-segmented'))
            // Back to one pane showing the note.
            for (let i = 0; i < 4 && workspace.panes().length > 1; i++) {
                workspace.closeTab(undefined, second)
                await frames()
            }
            await waitFor(() => element.querySelectorAll('.ezco-mde-pane').length === 1, 5000)
            return measured
        }
        const lines = { ...(await boxes()), ...(await states()) }
        // (Measured, not vacuous: the boxes that matter are there.)
        for (const name of ['the pane’s bar', 'the shown tab', 'the code window', 'the menu', 'a menu’s row', 'the side panel', 'side tabs: the panel’s column', 'side tabs: the search pill', 'a split: the second pane', 'a split: the handle', 'settings: a card', 'settings: the sidebar']) expect(lines[name], name).not.toBe('absent')
        await design(workspace, 'none')
        const none = { ...(await boxes()), ...(await states()) }
        // One thing is moved on purpose (docs/borderless.md, "The side
        // panel docked"): with the tabs in the bar the side panel is
        // beside the note's column in `lines` and a column at the pane's
        // edge in `none`, its rows 8px shorter at their end. The note's
        // column, measured above, is not among what moves.
        const moved = ['the side panel', 'an outline row']
        for (const name of moved) {
            expect(none[name], name).not.toBe(lines[name])
            delete none[name]
            delete lines[name]
        }
        expect(none).toEqual(lines)
        // Docked: at the pane's start edge, from under the bar to the
        // pane's foot.
        const pane = element.querySelector('.ezco-mde-pane')!.getBoundingClientRect()
        const head = element.querySelector('.ezco-mde-pane-head')!.getBoundingClientRect()
        const rail = element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail')!.getBoundingClientRect()
        expect({ left: rail.left, top: rail.top, bottom: rail.bottom }).toEqual({ left: pane.left, top: head.bottom, bottom: pane.bottom })
    })
})

// ==============================================================================
// A host that went away (mission 11, item D): its surfaces on the tokens
// ==============================================================================

/**
 * Item D's surfaces came after the tokens: the line over a note whose
 * save the host did not take, the mark on the menu's button while the
 * host is not ready, and the question before a tab with unsaved words is
 * closed. Held here as any component's are: `lines` draws the question's
 * box as a menu's, `none` draws no line outside the kept list, on the
 * tokens alone.
 *
 * `VITE_B_SHOTS=<dir>` also shoots them, as
 * `B-host-<what>-<design>-<theme>.png` (the demo has no host to lose, so
 * the capture script cannot). The path is taken from this file's folder
 * and must be inside the repository, where the test's server may write:
 * `VITE_B_SHOTS=../../../../../../tmp/b-host-shots` is the root's `tmp/`.
 */
describe('A host that went away, in both designs', () => {
    const SHOTS = import.meta.env.VITE_B_SHOTS as string | undefined
    /** A host whose files take saves until it goes (as host-lost.test.ts's). */
    function hostThatGoes() {
        const files = memoryVfs({ '/note.md': '# Orchard notes\n\nTwelve trees stand between the gate and the hedge.\n' })
        let state: HostState = { status: 'ready' }
        const listeners = new Set<() => void>()
        const host: EditorHost = {
            label: 'icanhaz on this computer',
            fs: {
                ...files,
                async writeFile(path: string, data: string) {
                    if (state.status !== 'ready') throw new Error(state.detail)
                    return files.writeFile(path, data)
                },
            } as typeof files,
            state: () => state,
            subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
            actions: () => (state.status === 'ready' ? [] : [{ label: 'Choose the host again', run: () => {} }]),
        }
        const go = (next: HostState) => {
            state = next
            for (const listener of [...listeners]) listener()
        }
        return { host, go }
    }
    let cleanups: (() => void)[] = []
    afterEach(() => {
        for (const cleanup of cleanups.splice(0)) cleanup()
        document.querySelectorAll('.ezco-mde-host-ask').forEach((each) => each.remove())
    })

    for (const theme of themes) {
        it(`draws the line over the note, the menu button’s mark and the question on the tokens: no stray line in \`none\` (${theme})`, async () => {
            const { host, go } = hostThatGoes()
            const bar = document.createElement('div')
            Object.assign(bar.style, { width: '900px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', background: 'var(--ezco-mde-surface-sunken)' })
            const element = document.createElement('div')
            Object.assign(element.style, { width: '900px', height: '420px', background: 'var(--ezco-mde-bg)', color: 'var(--ezco-mde-fg)' })
            document.body.append(bar, element)
            const workspace = createWorkspace({ element, open: '/note.md', editor: () => ({ host, fs: { autoSave: true } }) })
            const menu = createAppMenu({ workspace: () => workspace })
            bar.appendChild(menu.element)
            cleanups.push(() => {
                menu.destroy()
                workspace.destroy()
                element.remove()
                bar.remove()
            })
            setTheme(theme)
            const editor = workspace.focused().editor
            await waitFor(() => editor.getText().includes('Twelve trees'), 8000)
            const notice = () => document.querySelector<HTMLElement>('.ezco-mde-host-notice:not([hidden])')
            const asking = () => document.querySelector<HTMLElement>('.ezco-mde-host-ask-box')

            // The host goes; the words typed next are not taken.
            go({ status: 'away', detail: 'icanhaz is not answering (the daemon stopped)' })
            await caretAt(editor, 'end')
            await userEvent.keyboard(' Words the host never took.')
            await waitFor(() => !!notice()?.textContent?.includes('Not saved'), 8000)
            await waitFor(() => menu.element.classList.contains('is-host-trouble'), 3000)
            // Closing the tab asks first.
            workspace.closeTab()
            await waitFor(() => !!asking(), 5000)

            for (const choice of ['lines', 'none'] as const) {
                applyBorders(choice)
                // The keyboard is on the question's first button, as it is
                // when the question opens (a key first: a focus set by
                // script counts as the keyboard's only after one).
                const buttons = [...asking()!.querySelectorAll<HTMLElement>('button')]
                await userEvent.keyboard('{Shift}')
                buttons[0].focus()
                await frames(3)
                // In both designs: a ring on the focused button, and one
                // filled primary, the action that loses nothing.
                const first = getComputedStyle(buttons[0])
                expect(buttons[0].textContent).toBe('Copy this note’s text')
                expect(first.outlineStyle !== 'none' && parseFloat(first.outlineWidth) >= 2, `${choice}: the ring`).toBe(true)
                const accentNow = colour(token('accent'))
                const filled = buttons.filter((b) => { const c = parse(getComputedStyle(b).backgroundColor); return c.a === 1 && Math.abs(c.r - accentNow.r) < 2 && Math.abs(c.b - accentNow.b) < 2 })
                expect(filled).toEqual([buttons[0]])
                // The others are told from the box they stand on.
                const under = parse(getComputedStyle(asking()!).backgroundColor)
                if (choice === 'none') expect(Math.abs(lightness(over(parse(getComputedStyle(buttons[1]).backgroundColor), under)) - lightness(under))).toBeGreaterThanOrEqual(4)
                const box = getComputedStyle(asking()!)
                if (choice === 'lines') {
                    // The question's box is a menu's: its surface, its hairline.
                    const menuLike = specimen('<div class="ezco-mde-context-menu"></div>', '.ezco-mde-context-menu')
                    expect({ edge: box.borderTopColor, ground: box.backgroundColor, shadow: box.boxShadow }).toEqual({ edge: menuLike.borderTopColor, ground: menuLike.backgroundColor, shadow: menuLike.boxShadow })
                } else {
                    expect(parse(box.borderTopColor).a).toBe(0)
                    expect(box.boxShadow).not.toBe('none')
                    // The warning's bar on the line over the note is kept (a
                    // conflict's, a callout's); nothing else draws a line.
                    expect(strays()).toEqual([])
                    expect(visibleLines(KEPT, notice()!.parentElement!).filter((line) => line.component === '.ezco-mde-conflict').length).toBeGreaterThan(0)
                }
                if (SHOTS) {
                    await page.screenshot({ path: `${SHOTS}/B-host-ask-${choice}-${theme}.png` })
                    const question = asking()!.parentElement!
                    question.style.display = 'none'
                    await frames(2)
                    await page.screenshot({ path: `${SHOTS}/B-host-notice-${choice}-${theme}.png` })
                    question.style.display = ''
                    buttons[0].focus()
                }
            }
            applyBorders('lines')
        })
    }
})

// ==============================================================================
// The setting
// ==============================================================================

describe('The setting `appearance.borders`', () => {
    const pageOf = (element: HTMLElement) => element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden]) .ezco-mde-settings-page')
    const segment = (page: HTMLElement, label: string) => [...page.querySelectorAll<HTMLElement>('.ezco-mde-settings-row[data-path="appearance.borders"] [role="radio"]')].find((s) => s.textContent === label)!

    it('is `lines` by default; the settings page’s row writes it, the root follows, and the page says which is chosen', async () => {
        const { workspace, element } = await open()
        expect(workspace.settings.get('appearance.borders')).toBe('lines')
        expect(root.hasAttribute(BORDERS_ATTRIBUTE)).toBe(false)
        workspace.openSettings('appearance')
        await waitFor(() => !!pageOf(element), 3000)
        const page = pageOf(element)!
        const row = page.querySelector<HTMLElement>('.ezco-mde-settings-row[data-path="appearance.borders"]')!
        // In plain words: the label, the two choices, one quiet line.
        expect(row.textContent).toContain('Borders')
        expect([...row.querySelectorAll('[role="radio"]')].map((s) => s.textContent)).toEqual(['Lines', 'Borderless'])
        expect(segment(page, 'Lines').getAttribute('aria-checked')).toBe('true')

        await userEvent.click(segment(page, 'Borderless'))
        await waitFor(() => root.getAttribute(BORDERS_ATTRIBUTE) === 'none', 3000)
        expect(workspace.settings.get('appearance.borders')).toBe('none')
        await waitFor(() => segment(pageOf(element)!, 'Borderless').getAttribute('aria-checked') === 'true', 3000)
        // The host's copy is the settings' mirror.
        await waitFor(() => localStorage.getItem(COPY) === 'none', 3000)

        await userEvent.click(segment(pageOf(element)!, 'Lines'))
        await waitFor(() => !root.hasAttribute(BORDERS_ATTRIBUTE), 3000)
        expect(workspace.settings.get('appearance.borders')).toBe('lines')
        await waitFor(() => localStorage.getItem(COPY) === 'lines', 3000)
    })

    it('is in the palette: the one command of the two that would change something', async () => {
        const { workspace, element, editor } = await open()
        const run = async (title: string) => {
            await caretAt(editor, 'start')
            await userEvent.keyboard(mod('{Shift>}p{/Shift}'))
            const field = () => element.querySelector<HTMLInputElement>('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input')!
            await waitFor(() => document.activeElement === field(), 3000)
            await userEvent.keyboard('design')
            const labels = () => [...element.querySelectorAll('.ezco-mde-pane-bar:not([hidden]) .cm-search-result-label')].map((l) => l.textContent)
            await waitFor(() => labels().some((label) => label?.includes('design')), 5000)
            const offered = labels().filter((label) => /design/.test(label ?? ''))
            const row = [...element.querySelectorAll<HTMLElement>('.ezco-mde-pane-bar:not([hidden]) .cm-search-result')].find((r) => r.querySelector('.cm-search-result-label')?.textContent === title)
            if (row) await userEvent.click(row)
            return offered
        }
        expect(await run('Use borderless design')).toEqual(['Use borderless design'])
        await waitFor(() => root.getAttribute(BORDERS_ATTRIBUTE) === 'none', 3000)
        expect(workspace.settings.get('appearance.borders')).toBe('none')
        expect(await run('Use lines design')).toEqual(['Use lines design'])
        await waitFor(() => !root.hasAttribute(BORDERS_ATTRIBUTE), 3000)
    })

    it('a host’s copy paints the first frame: before the settings are read the root is as it was left, and the default does not repaint it', async () => {
        // The copy from the last launch, and settings that have not been
        // read yet: they answer the schema's default.
        localStorage.setItem(COPY, 'none')
        expect(storedBorders(COPY)).toBe('none')
        let loaded = false
        let value: 'lines' | 'none' = 'lines'
        const listeners = new Set<() => void>()
        const settings = { get: () => value, subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)) }
        const stop = followBorders(settings, { key: COPY, loaded: () => loaded })
        // At once, with nothing read: the copy's design, and the copy kept.
        expect(root.getAttribute(BORDERS_ATTRIBUTE)).toBe('none')
        listeners.forEach((listener) => listener())
        expect(root.getAttribute(BORDERS_ATTRIBUTE)).toBe('none')
        expect(localStorage.getItem(COPY)).toBe('none')
        // The settings read: they hold `none` too, and say so.
        loaded = true
        value = 'none'
        listeners.forEach((listener) => listener())
        expect(root.getAttribute(BORDERS_ATTRIBUTE)).toBe('none')
        // Changed elsewhere (the file, a sync): the root and the copy follow.
        value = 'lines'
        listeners.forEach((listener) => listener())
        expect(root.hasAttribute(BORDERS_ATTRIBUTE)).toBe(false)
        expect(localStorage.getItem(COPY)).toBe('lines')
        stop()
        expect(listeners.size).toBe(0)
        // No copy at all (a first launch): the default, `lines`.
        localStorage.removeItem(COPY)
        expect(storedBorders(COPY)).toBe('lines')
    })
})

void menuItem
