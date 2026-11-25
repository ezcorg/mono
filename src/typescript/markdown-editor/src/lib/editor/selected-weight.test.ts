// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, type Workspace, type WorkspacePane } from '../workspace'
import { settingsOf } from './settings'
import { setTabsPlacement } from './ui/tabs-placement'
import { styleModule } from './styles'
import { focusedLabel, frames, waitFor } from '../../test/utils'

/**
 * Mission 11, A5: a selected thing is never bold.
 *
 * The maintainer: "Nothing else in the application has bold text (or
 * shouldn't) when selected, so why do the vertical tabs?" What is shown,
 * chosen, current, active or checked says so by its fill or its colour,
 * never by its weight: a heavier face is wider, so the words step
 * sideways as the choice moves, and it reads as a heading.
 *
 * Two guards. A table of the states a person meets, each driven into
 * being and its two forms' computed `font-weight` compared (a state added
 * later is a row added here). And a sweep of the editor's own style sheet
 * for any rule that sets a weight under a selector that names a state,
 * which reaches the states the table does not drive (the comments' cards,
 * the history's entries, a suggestion menu's row).
 */

const SECTION = (name: string) => `## ${name}\n\n${'A paragraph of this part, long enough to fill a few lines of the note’s column. '.repeat(14)}\n`
const FILES: Record<string, string> = {
    'a.md': `# Alpha\n\ntext of alpha\n\n> A quoted line of alpha.\n\n${['One', 'Two', 'Three', 'Four'].map(SECTION).join('\n')}`,
    'b.md': '# Beta\n\ntext of beta\n',
    'c.md': '# Gamma\n\ntext of gamma\n',
}

let made: { workspace: Workspace; element: HTMLElement; vault: Vault }[] = []
afterEach(async () => {
    for (const { workspace, element, vault } of made.splice(0)) {
        for (const editor of workspace.panes().flatMap((pane) => pane.editors())) {
            const settings = settingsOf(editor)
            if (!settings) continue
            await settings.unset('layout.tabs').catch(() => {})
            break
        }
        workspace.destroy()
        element.remove()
        vault.close()
    }
})

async function open(width = 1200) {
    const vault = await Vault.open(memoryVfs(FILES), { watch: false })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${width}px`, height: '640px' })
    document.body.appendChild(element)
    const workspace = createWorkspace({
        element,
        open: 'b.md',
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, links: { resolver: vault.links, index: vault.links }, search: vault.search, files: vault.files, sidebar: {}, fileTree: {} }),
    })
    made.push({ workspace, element, vault })
    const pane = workspace.panes()[0]
    await waitFor(() => pane.editor.getText().includes('text of beta'), 5000)
    await settingsOf(pane.editor)!.ready
    for (const path of ['c.md', 'a.md']) {
        workspace.open(path, { newTab: true, pane })
        await waitFor(() => pane.tabs.active()?.path === path, 5000)
    }
    await waitFor(() => pane.editor.getText().includes('text of alpha') && !!bar(pane)?.querySelector('.cm-toolbar-input'), 5000)
    await frames(4)
    return { workspace, element, pane }
}

const bar = (pane: WorkspacePane) => pane.element.querySelector<HTMLElement>('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])')
const body = (pane: WorkspacePane) => pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-body:not([hidden])')!
const drawn = (element: Element | null | undefined): element is HTMLElement => !!element && element.getClientRects().length > 0
const first = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find(drawn) ?? null

/** A state: how it is brought about, and its two forms. `rest` and
 *  `chosen` select the element whose words would be bold. */
interface State {
    what: string
    make: (at: { workspace: Workspace; element: HTMLElement; pane: WorkspacePane }) => Promise<void>
    rest: string
    chosen: string
}

const SHOWN = '.ezco-mde-pane-body:not([hidden])'
const BAR = '.ezco-mde-pane-bar:not([hidden])'
const escape = async () => {
    for (let i = 0; i < 3; i++) await userEvent.keyboard('{Escape}')
}
/** The caret in the block of the shown note that says `text`: before the
 *  words, with `chars` of them selected, or (a negative `chars`) after them. */
async function select(pane: WorkspacePane, text: string, chars = 0) {
    let at: number | null = null
    pane.editor.state.doc.descendants((node, pos) => {
        if (at === null && node.isTextblock && node.textContent.includes(text)) at = pos + 1 + node.textContent.indexOf(text)
    })
    if (at === null) throw new Error(`no block says ${text}`)
    pane.editor.chain().focus().setTextSelection(chars > 0 ? { from: at, to: at + chars } : chars < 0 ? at + text.length : at).run()
    // (Tiptap's focus lands a frame later.)
    await waitFor(() => pane.editor.view.hasFocus(), 3000)
}

const STATES: State[] = [
    {
        what: 'the top strip: the shown tab against the others',
        make: async () => {},
        rest: `${BAR} .cm-toolbar-tab:not(.cm-toolbar-tab-add) .cm-toolbar-tab-label`,
        chosen: `${BAR} .cm-toolbar-input`,
    },
    {
        // (The outline's top-level entries were 600 at rest and when
        // current alike, a level's weight: the bold row at the top of
        // every note, under the tab list, read as a selected thing in
        // bold. The lead's decision, A fix 2: the level is told by its
        // indent and ink, not by its weight.)
        what: 'the outline: a note’s H1, current (the note at its top), against a heading of another level',
        make: async () => {
            await waitFor(() => !!first(`${SHOWN} .ezco-mde-sidebar-link[data-level="1"].is-active`), 5000)
        },
        rest: `${SHOWN} .ezco-mde-sidebar-link[data-level="2"]:not(.is-active)`,
        chosen: `${SHOWN} .ezco-mde-sidebar-link[data-level="1"].is-active`,
    },
    {
        what: 'the outline: the current heading against another of its level',
        make: async ({ pane }) => {
            // The third part brought to the top of the pane: its entry lit.
            const heading = [...pane.editor.view.dom.querySelectorAll('h2')][2] as HTMLElement
            body(pane).scrollTop += heading.getBoundingClientRect().top - body(pane).getBoundingClientRect().top - 8
            await waitFor(() => !!first(`${SHOWN} .ezco-mde-sidebar-link[data-level="2"].is-active`), 5000)
        },
        rest: `${SHOWN} .ezco-mde-sidebar-link[data-level="2"]:not(.is-active)`,
        chosen: `${SHOWN} .ezco-mde-sidebar-link[data-level="2"].is-active`,
    },
    {
        what: 'the outline: a note’s H1 at rest against a heading of another level',
        make: async () => {},
        rest: `${SHOWN} .ezco-mde-sidebar-link[data-level="2"]:not(.is-active)`,
        chosen: `${SHOWN} .ezco-mde-sidebar-link[data-level="1"]:not(.is-active)`,
    },
    {
        what: 'the file tree: the open file against another file',
        make: async ({ pane }) => {
            ;(pane.editor.commands as unknown as { toggleFileTree: () => boolean }).toggleFileTree()
            await waitFor(() => !!first(`${SHOWN} .ezco-mde-files-item.is-current`), 5000)
        },
        rest: `${SHOWN} .ezco-mde-files-item:not(.is-current):not(.is-folder) .ezco-mde-files-name`,
        chosen: `${SHOWN} .ezco-mde-files-item.is-current .ezco-mde-files-name`,
    },
    {
        what: 'the side list of tabs: the shown tab against the others',
        make: async ({ pane }) => {
            expect(setTabsPlacement(pane.editor, 'side')).toBe(true)
            await waitFor(() => !!first(`${SHOWN} .ezco-mde-side-tabs-row[aria-selected="true"]`), 5000)
        },
        rest: `${SHOWN} .ezco-mde-side-tabs-row[aria-selected="false"] .ezco-mde-side-tabs-name`,
        chosen: `${SHOWN} .ezco-mde-side-tabs-row[aria-selected="true"] .ezco-mde-side-tabs-name`,
    },
    {
        what: 'the outline under the side list: the current heading (a tint and a bar there)',
        make: async () => {},
        rest: `${SHOWN} .ezco-mde-sidebar-link[data-level="2"]:not(.is-active)`,
        chosen: `${SHOWN} .ezco-mde-sidebar-link[data-level="2"].is-active`,
    },
    {
        what: 'the field’s list: the highlighted row against the others',
        make: async ({ pane }) => {
            await userEvent.click(first(`${BAR} .ezco-mde-bar-search`)!)
            await waitFor(() => document.activeElement === bar(pane)!.querySelector('.cm-toolbar-input') && document.querySelectorAll(`${BAR} .cm-search-result`).length > 1, 5000)
            await userEvent.keyboard('{ArrowDown}')
            await waitFor(() => !!first(`${BAR} .cm-search-result.selected`), 3000)
        },
        rest: `${BAR} .cm-search-result:not(.selected) .cm-search-result-label`,
        chosen: `${BAR} .cm-search-result.selected .cm-search-result-label`,
    },
    {
        what: 'the slash menu: the highlighted row against the others',
        make: async ({ pane }) => {
            await escape()
            // (A new paragraph after the note's first: the caret at its end.)
            await select(pane, 'text of alpha', -1)
            await userEvent.keyboard('{Enter}/')
            await waitFor(() => !!first('.ezco-mde-slash-item.is-selected') && !!first('.ezco-mde-slash-item:not(.is-selected)'), 5000)
        },
        rest: '.ezco-mde-slash-item:not(.is-selected) .ezco-mde-slash-item-title',
        chosen: '.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-title',
    },
    {
        what: 'a menu: the row that has the focus against the others',
        make: async ({ pane }) => {
            await escape()
            await userEvent.keyboard('{Backspace}')
            await select(pane, 'A quoted line', 8)
            await frames(2)
            await userEvent.keyboard('{Shift>}{F10}{/Shift}')
            await waitFor(() => !!first('.ezco-mde-selection-menu .ezco-mde-context-menu-item:focus'), 5000)
        },
        rest: '.ezco-mde-selection-menu > .ezco-mde-context-menu-item:not(:focus)',
        chosen: '.ezco-mde-selection-menu > .ezco-mde-context-menu-item:focus',
    },
    {
        what: 'a menu: the marked row of a set of choices (a heading’s own level) against the others',
        make: async ({ pane }) => {
            await escape()
            await select(pane, 'Two', 3)
            await frames(2)
            await userEvent.keyboard('{Shift>}{F10}{/Shift}')
            await waitFor(() => !!first('.ezco-mde-selection-menu .ezco-mde-context-menu-item:focus'), 5000)
            for (let i = 0; i < 30 && focusedLabel() !== 'Turn into heading'; i++) await userEvent.keyboard('{ArrowDown}')
            await userEvent.keyboard('{ArrowRight}')
            await waitFor(() => !!first('.ezco-mde-context-submenu .ezco-mde-context-menu-item[aria-checked="true"]'), 3000)
        },
        rest: '.ezco-mde-context-submenu .ezco-mde-context-menu-item[aria-checked="false"]:not(:focus)',
        chosen: '.ezco-mde-context-submenu .ezco-mde-context-menu-item[aria-checked="true"]',
    },
    {
        what: 'the settings page’s sidebar: the chosen section against the others',
        make: async ({ workspace }) => {
            await escape()
            workspace.openSettings()
            await waitFor(() => !!first(`${SHOWN} .ezco-mde-settings-tab[aria-selected="true"]`), 5000)
            // Another section than the first, chosen by a press.
            await userEvent.click([...document.querySelectorAll<HTMLElement>(`${SHOWN} .ezco-mde-settings-tab`)].filter(drawn)[2])
            await frames(2)
        },
        rest: `${SHOWN} .ezco-mde-settings-tab[aria-selected="false"] .ezco-mde-settings-tab-label`,
        chosen: `${SHOWN} .ezco-mde-settings-tab[aria-selected="true"] .ezco-mde-settings-tab-label`,
    },
    {
        what: 'a segmented control (the settings page’s Theme): the chosen segment against the others',
        make: async () => {
            await userEvent.click([...document.querySelectorAll<HTMLElement>(`${SHOWN} .ezco-mde-settings-tab`)].filter(drawn)[0])
            await waitFor(() => !!first(`${SHOWN} .ezco-mde-settings .ezco-mde-segment[aria-checked="true"]`), 3000)
        },
        rest: `${SHOWN} .ezco-mde-settings .ezco-mde-segment[aria-checked="false"]`,
        chosen: `${SHOWN} .ezco-mde-settings .ezco-mde-segment[aria-checked="true"]`,
    },
    {
        what: 'the settings page under 720px: the chosen pill against the others',
        make: async ({ element }) => {
            element.style.width = '700px'
            await waitFor(() => {
                const pills = [...document.querySelectorAll<HTMLElement>(`${SHOWN} .ezco-mde-settings-tab`)].filter(drawn)
                return pills.length > 1 && Math.abs(pills[0].getBoundingClientRect().top - pills[1].getBoundingClientRect().top) < 1
            }, 5000)
        },
        rest: `${SHOWN} .ezco-mde-settings-tab[aria-selected="false"] .ezco-mde-settings-tab-label`,
        chosen: `${SHOWN} .ezco-mde-settings-tab[aria-selected="true"] .ezco-mde-settings-tab-label`,
    },
]

describe('Mission 11, A5: a selected thing is never bold', () => {
    it('every state in the table has the weight of its rest form, and the same width of words', async () => {
        const at = await open()
        const found: string[] = []
        const seen: string[] = []
        for (const state of STATES) {
            try {
                await state.make(at)
            } catch (error) {
                found.push(`${state.what}: could not be brought about (${String((error as Error).message ?? error)})`)
                continue
            }
            await frames(2)
            const rest = first(state.rest)
            const chosen = first(state.chosen)
            if (!rest || !chosen) {
                found.push(`${state.what}: ${!rest ? 'no rest form' : 'no chosen form'} was drawn`)
                continue
            }
            seen.push(state.what)
            const [a, b] = [getComputedStyle(rest).fontWeight, getComputedStyle(chosen).fontWeight]
            if (a !== b) found.push(`${state.what}: ${b} when chosen, ${a} at rest`)
        }
        expect(found.join('\n')).toBe('')
        expect(seen.length).toBe(STATES.length)
    })

    it('choosing a settings section moves no other label: no room is kept for a bold form any more', async () => {
        const at = await open(700)
        at.workspace.openSettings()
        await waitFor(() => !!first(`${SHOWN} .ezco-mde-settings-tab[aria-selected="true"]`), 5000)
        await frames(4)
        const pills = () => [...document.querySelectorAll<HTMLElement>(`${SHOWN} .ezco-mde-settings-tab`)].filter(drawn)
        // Each label is as wide as its words (the room for a 600 form,
        // measured in script by `reserve`, is gone with the weight).
        for (const pill of pills()) {
            const label = pill.querySelector<HTMLElement>('.ezco-mde-settings-tab-label')!
            const range = document.createRange()
            range.selectNodeContents(label)
            expect(Math.abs(label.getBoundingClientRect().width - range.getBoundingClientRect().width)).toBeLessThanOrEqual(0.5)
            expect(label.style.minWidth).toBe('')
        }
        const widths = () => pills().map((pill) => Math.round(pill.getBoundingClientRect().width * 100) / 100)
        const before = widths()
        await userEvent.click(pills()[1])
        await waitFor(() => pills()[1].getAttribute('aria-selected') === 'true', 3000)
        await frames(2)
        expect(widths()).toEqual(before)
    })

    it('no rule of the editor’s style sheet sets a weight under a selector that names a state', () => {
        // What a state is called in a selector: ARIA's own words, the
        // classes the chrome uses, and the pseudo-classes of a choice.
        const STATE = /aria-(selected|checked|current|pressed|expanded)|\.is-(active|current|selected|shown|open|chosen|checked|in-view|unread|peek|focused|dirty|lit)\b|\.selected\b|:checked|:focus|:hover|:active|\[data-(active|selected|current|state)/
        const offending: string[] = []
        for (const rule of styleModule.getRules().split('}')) {
            const [selector, declarations] = rule.split('{')
            if (!declarations || !STATE.test(selector)) continue
            if (/(^|;)\s*(font-weight|font)\s*:/.test(declarations)) offending.push(`${selector.trim()} { ${declarations.trim()} }`)
        }
        expect(offending.join('\n')).toBe('')
    })
})
