// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import type { TerminalHandle, TerminalHost } from './terminal'
import { TERMINAL_ICON, TERMINAL_ROWS } from './terminal'
import { memoryVfs } from '@joinezco/storage'
import { getMarkdownContent, menuItem, posOf, trackEditors, waitFor } from '../../../test/utils'

/**
 * Terminals in the note (terminal.ts): a ```terminal fence is a code
 * window whose code area is a shell the host opens. Here the host's
 * terminal is a fake that echoes what it is sent, so what is typed comes
 * back to the screen as a shell's line discipline would show it.
 */
const { make } = trackEditors()

/** A host whose terminals echo their input, recording what reached them. */
function echoingHost() {
    const sessions: { opts: { cols: number; rows: number; cwd?: string }; written: string[]; resized: [number, number][]; closed: boolean; exit: (code: number) => void }[] = []
    const host: TerminalHost = {
        async open(opts) {
            let onExit: ((code: number) => void) | null = null
            const session = { opts, written: [] as string[], resized: [] as [number, number][], closed: false, exit: (code: number) => onExit?.(code) }
            sessions.push(session)
            let output: ((bytes: Uint8Array) => void) | null = null
            const pending: Uint8Array[] = []
            const send = (text: string) => {
                const bytes = new TextEncoder().encode(text)
                if (output) output(bytes)
                else pending.push(bytes)
            }
            // A prompt before anyone listens: kept and handed over.
            send('$ ')
            const handle: TerminalHandle = {
                onOutput(cb) {
                    output = cb
                    for (const bytes of pending.splice(0)) cb(bytes)
                },
                write(data) {
                    session.written.push(data)
                    send(data.replace(/\r/g, '\r\n'))
                },
                resize(cols, rows) {
                    session.resized.push([cols, rows])
                },
                onExit(cb) {
                    onExit = cb
                },
                close() {
                    session.closed = true
                },
            }
            return handle
        },
    }
    return { host, sessions }
}

const windows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.cm-editor[data-fence]')]
const shownWindows = (c: HTMLElement) => windows(c).filter((b) => b.getAttribute('data-tab-hidden') !== 'true')
const terminalOf = (b: HTMLElement) => b.querySelector<HTMLElement>(':scope > .ezco-mde-terminal')
/** What the terminal shows, row by row (xterm's DOM renderer). */
const screen = (b: HTMLElement) => [...b.querySelectorAll('.xterm-rows > div')].map((row) => row.textContent ?? '').join('\n')
const field = (b: HTMLElement) => b.querySelector<HTMLInputElement>('.cm-toolbar-input')!
const results = (b: HTMLElement) => [...b.querySelectorAll('.cm-search-result .cm-search-result-label')].map((l) => l.textContent)

async function opened(content: string, terminal?: TerminalHost, count = 1) {
    const made = make({ content, terminal, size: { width: 900, height: 700, scroll: true } })
    await waitFor(() => windows(made.container).length === count && windows(made.container).every((b) => !!b.querySelector('.cm-toolbar-input')), 5000)
    return made
}

describe('Terminal blocks', () => {
    it('reads a ```terminal fence as a code window with xterm where the code would be, and writes the fence back as it was', async () => {
        const { host, sessions } = echoingHost()
        const NOTE = '# Shell\n\nBefore.\n\n```terminal\n```\n\nAfter.'
        const { editor, container } = await opened(NOTE, host)
        const block = windows(container)[0]
        expect(editor.state.doc.child(2).type.name).toBe('ezcodeBlock')
        expect(editor.state.doc.child(2).attrs.language).toBe('terminal')
        expect(block.hasAttribute('data-terminal')).toBe(true)
        // The tab reads "terminal", with the terminal's icon.
        expect(field(block).value).toBe('terminal')
        expect(block.querySelector('.cm-toolbar-state-icon')?.textContent).toBe(TERMINAL_ICON)
        // xterm mounted in the code area's place: the code's scroller hidden,
        // the terminal as wide as the window and some rows tall.
        await waitFor(() => !!terminalOf(block)?.querySelector('.xterm-screen'), 5000)
        // (Laid out with no height, so its gutter keeps its width: the icon
        // column in the bar; nothing of it shown.)
        expect(block.querySelector('.cm-scroller')!.getBoundingClientRect().height).toBe(0)
        expect(getComputedStyle(block.querySelector('.cm-scroller')!).visibility).toBe('hidden')
        const box = terminalOf(block)!.getBoundingClientRect()
        const bar = block.querySelector('.cm-panels-top')!.getBoundingClientRect()
        expect(box.top).toBeGreaterThanOrEqual(bar.bottom - 1)
        expect(box.width).toBeGreaterThan(block.getBoundingClientRect().width - 2)
        const screenBox = terminalOf(block)!.querySelector('.xterm-screen')!.getBoundingClientRect()
        expect(screenBox.height).toBeGreaterThan(TERMINAL_ROWS * 12)
        expect(screenBox.width).toBeGreaterThan(box.width * 0.8)
        // One session, of the terminal's size, in the note's folder.
        await waitFor(() => sessions.length === 1, 3000)
        expect(sessions[0].opts.rows).toBe(TERMINAL_ROWS)
        expect(sessions[0].opts.cols).toBeGreaterThan(40)
        // The prompt sent before the block listened reached the screen.
        await waitFor(() => screen(block).includes('$'), 3000)
        expect(getMarkdownContent(editor)).toBe(NOTE)
    })

    it('keeps a terminal fence\'s body verbatim, never shown, and writes it back', async () => {
        const { host } = echoingHost()
        const NOTE = '```terminal\n$ make test\nok\n```\n\nAfter.'
        const { editor, container } = await opened(NOTE, host)
        await waitFor(() => !!terminalOf(windows(container)[0])?.querySelector('.xterm-screen'), 5000)
        expect(editor.state.doc.child(0).textContent).toBe('$ make test\nok')
        expect(getMarkdownContent(editor)).toBe(NOTE)
    })

    it('sends keystrokes to the session and shows its output', async () => {
        const { host, sessions } = echoingHost()
        const { container } = await opened('```terminal\n```\n\nAfter.', host)
        const block = windows(container)[0]
        await waitFor(() => sessions.length === 1 && screen(block).includes('$'), 5000)
        await userEvent.click(terminalOf(block)!.querySelector('.xterm-screen')!)
        await waitFor(() => document.activeElement?.classList.contains('xterm-helper-textarea') === true, 2000)
        await userEvent.keyboard('echo hello{Enter}')
        await waitFor(() => sessions[0].written.join('').includes('echo hello\r'), 3000)
        await waitFor(() => screen(block).includes('$ echo hello'), 3000)
    })

    it('tells the session its new size when the window narrows, and draws the shell\'s exit', async () => {
        const { host, sessions } = echoingHost()
        const { container } = await opened('```terminal\n```\n\nAfter.', host)
        const block = windows(container)[0]
        await waitFor(() => sessions.length === 1 && screen(block).includes('$'), 5000)
        const wide = sessions[0].opts.cols
        // Narrowed: fewer columns, the rows kept.
        container.style.width = '500px'
        await waitFor(() => sessions[0].resized.length > 0, 3000)
        const [cols, rows] = sessions[0].resized.at(-1)!
        expect(cols).toBeLessThan(wide)
        expect(cols).toBeGreaterThan(20)
        expect(rows).toBe(TERMINAL_ROWS)
        // The shell exits with 3: the terminal says so.
        sessions[0].exit(3)
        await waitFor(() => screen(block).includes('[exited with 3]'), 3000)
    })

    it('offers no file commands in a terminal\'s field: it holds no file', async () => {
        const { host } = echoingHost()
        const { container } = await opened('```terminal\n```\n\nAfter.', host)
        const block = windows(container)[0]
        await userEvent.click(field(block))
        await waitFor(() => results(block).length > 0, 3000)
        // (Its own command, since mission 11: its stored history cleared.)
        expect(results(block)).toEqual(['Clear history', 'Settings'])
    })

    it('is in the slash command list, after "Code block", and makes a terminal with the focus in it', async () => {
        const { host, sessions } = echoingHost()
        const { editor, container } = make({ content: 'Hello', terminal: host, size: { width: 900, height: 700, scroll: true } })
        await userEvent.click(editor.view.dom)
        editor.commands.focus('end')
        await userEvent.keyboard('{Enter}/')
        await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu'), 2000)
        const titles = [...document.querySelectorAll('.ezco-mde-slash-item-title')].map((t) => t.textContent)
        expect(titles.slice(titles.indexOf('Code block'), titles.indexOf('Code block') + 2)).toEqual(['Code block', 'Terminal'])
        await userEvent.keyboard('term')
        await waitFor(() => document.querySelector('.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-title')?.textContent === 'Terminal', 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => windows(container).length === 1 && !!terminalOf(windows(container)[0])?.querySelector('.xterm-screen'), 5000)
        await waitFor(() => sessions.length === 1, 3000)
        // Typing goes to the shell.
        await waitFor(() => document.activeElement?.classList.contains('xterm-helper-textarea') === true, 3000)
        await userEvent.keyboard('ls{Enter}')
        await waitFor(() => sessions[0].written.join('') === 'ls\r', 3000)
        expect(getMarkdownContent(editor)).toBe('Hello\n\n```terminal\n```')
    })

    it('is offered in an empty fence\'s dropdown, first once typed for, and turns the fence into a terminal', async () => {
        const { host, sessions } = echoingHost()
        const { editor, container } = make({ content: 'Hello', terminal: host, size: { width: 900, height: 700, scroll: true } })
        await userEvent.click(editor.view.dom)
        editor.commands.focus('end')
        await userEvent.keyboard('{Enter}```')
        await waitFor(() => windows(container).length === 1, 3000)
        const block = windows(container)[0]
        await waitFor(() => document.activeElement === field(block) && results(block).length > 0, 3000)
        expect(results(block)).toContain('Terminal')
        const row = [...block.querySelectorAll('.cm-search-result')].find((r) => r.querySelector('.cm-search-result-label')?.textContent === 'Terminal')!
        expect(row.querySelector('.cm-search-result-icon')?.textContent).toBe(TERMINAL_ICON)
        // Typed for, it leads the list, so Enter takes it.
        await userEvent.keyboard('term')
        await waitFor(() => results(block)[0] === 'Terminal', 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => windows(container).length === 1 && windows(container)[0].hasAttribute('data-terminal'), 3000)
        await waitFor(() => sessions.length === 1, 5000)
        await waitFor(() => document.activeElement?.classList.contains('xterm-helper-textarea') === true, 3000)
        expect(getMarkdownContent(editor)).toBe('Hello\n\n```terminal\n```')
        // Not offered in a fence that has code, nor in a terminal's own field.
        editor.commands.setContent('```ts\nconst a = 1\n```', { contentType: 'markdown' } as never)
        await waitFor(() => windows(container).length === 1 && !windows(container)[0].hasAttribute('data-terminal') && !!field(windows(container)[0]), 3000)
        await userEvent.click(field(windows(container)[0]))
        await waitFor(() => results(windows(container)[0]).length > 0, 3000)
        expect(results(windows(container)[0])).not.toContain('Terminal')
    })

    it('stands in a group with the fences beside it, a tab of its own reading "terminal" with its icon', async () => {
        const { host } = echoingHost()
        const NOTE = '```ts\nconst a = 1\n```\n\n```terminal\n```\n\nAfter.'
        const { editor, container } = await opened(NOTE, host, 2)
        await waitFor(() => shownWindows(container).length === 1, 3000)
        const first = shownWindows(container)[0]
        const tab = first.querySelector<HTMLElement>('.cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)')!
        expect(tab.querySelector('.cm-toolbar-tab-label')?.textContent).toBe('terminal')
        expect(tab.textContent).toContain(TERMINAL_ICON)
        tab.click()
        await waitFor(() => shownWindows(container)[0] === windows(container)[1], 3000)
        await waitFor(() => !!terminalOf(windows(container)[1])?.querySelector('.xterm-screen'), 5000)
        // Shown, the terminal has its width (it was drawn hidden).
        await waitFor(() => terminalOf(windows(container)[1])!.querySelector('.xterm-screen')!.getBoundingClientRect().width > 400, 3000)
        expect(getMarkdownContent(editor)).toBe(NOTE)
    })

    it('closes the session when the block goes', async () => {
        const { host, sessions } = echoingHost()
        const { editor } = await opened('Before.\n\n```terminal\n```\n\nAfter.', host)
        await waitFor(() => sessions.length === 1, 5000)
        const pos = posOf(editor, 'Before.') + 'Before.'.length + 1
        editor.commands.deleteRange({ from: pos, to: pos + editor.state.doc.nodeAt(pos)!.nodeSize })
        await waitFor(() => sessions[0].closed, 3000)
    })

    it('keeps the bar’s icon column a code block’s: a terminal’s, a folded block’s and a plain fence’s line up', async () => {
        // A terminal shows no code and a folded block hides it: their
        // gutters measured 0, and the first tab's icon column fell to the
        // toolbar's floor (22px against a fence's 34 in the demo), the
        // field's text a dozen pixels left of the fence's beside it.
        const code = Array.from({ length: 12 }, (_, i) => `const n${i} = ${i}`).join('\n')
        const NOTE = `\`\`\`terminal\n\`\`\`\n\nBetween.\n\n\`\`\`ts\nconst a = 1\n\`\`\`\n\nAnd.\n\n\`\`\`ts\n${code}\n\`\`\``
        const { editor, container } = await opened(NOTE, echoingHost().host, 3)
        const [terminal, ts, long] = windows(container)
        const column = (b: HTMLElement) => b.querySelector('.cm-toolbar-state-icon-container')!.getBoundingClientRect()
        const text = (b: HTMLElement) => field(b).getBoundingClientRect().left
        await waitFor(() => !!terminalOf(terminal)?.querySelector('.xterm-screen') && column(ts).width > 0, 5000)
        // Folded from its glyph's menu, as a person folds it.
        await waitFor(() => parseFloat(long.style.getPropertyValue('--cm-gutter-width')) > 0, 3000)
        const unfolded = column(long)
        const glyph = [...container.querySelectorAll<HTMLElement>('.ezco-mde-gutter .ezco-mde-block-icon')].filter((g) => g.dataset.blockType === 'ezcodeBlock').pop()!
        await userEvent.click(glyph)
        await waitFor(() => !!menuItem('Fold'), 2000)
        await userEvent.click(menuItem('Fold')!)
        await waitFor(() => long.getAttribute('data-fold') === 'head', 2000)
        // ArrowDown from the paragraph above and typing: nothing goes into
        // the folded code, and nothing typed is lost.
        await userEvent.click([...container.querySelectorAll('.ezco-mde-body > p')].find((p) => p.textContent === 'And.')!)
        await userEvent.keyboard('{End}{ArrowDown}xyz')
        await new Promise((r) => setTimeout(r, 300))
        expect(getMarkdownContent(editor)).toContain(`\`\`\`ts\n${code}\n\`\`\``)
        expect(getMarkdownContent(editor)).toContain('xyz')
        for (let i = 0; i < 3; i++) await userEvent.keyboard('{Backspace}')
        await new Promise((r) => setTimeout(r, 200))
        if (long.getAttribute('data-fold') !== 'head') {
            // The caret went into the block and opened it (folding's rule): fold it again for the measure.
            editor.commands.foldBlock(posOf(editor, 'And.') + 'And.'.length + 1)
            await waitFor(() => long.getAttribute('data-fold') === 'head', 2000)
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        expect(long.querySelector('.cm-scroller')!.getBoundingClientRect().height).toBe(0)
        for (const [name, block] of [['terminal', terminal], ['folded', long]] as const) {
            expect(Math.abs(column(block).left - column(ts).left), name).toBeLessThanOrEqual(1)
            expect(Math.abs(column(block).width - column(ts).width), name).toBeLessThanOrEqual(1)
            expect(Math.abs(text(block) - text(ts)), name).toBeLessThanOrEqual(1)
        }
        // The fold does not move the column either.
        expect(Math.abs(column(long).width - unfolded.width)).toBeLessThanOrEqual(1)
        expect(getMarkdownContent(editor)).toBe(NOTE)
        // Opened again, its code takes the caret and the keys.
        editor.commands.unfold(posOf(editor, 'And.') + 'And.'.length + 1)
        await waitFor(() => long.getAttribute('data-fold') === null && long.querySelector('.cm-scroller')!.getBoundingClientRect().height > 0, 2000)
        await userEvent.click([...long.querySelectorAll<HTMLElement>('.cm-line')].pop()!)
        await userEvent.keyboard('{End};')
        await waitFor(() => getMarkdownContent(editor).includes('const n11 = 11;'), 2000)
    })

    // Review of 3a: the hidden code is laid out with no height, and Firefox
    // put the caret in it on ArrowDown.
    it('keeps the caret out of a hostless terminal’s hidden body: ArrowDown and typing never reach it', async () => {
        const NOTE = 'Above.\n\n```terminal\nkept\n```\n\nAfter.'
        const { editor, container } = await opened(NOTE)
        await waitFor(() => !!container.querySelector('.ezco-mde-terminal-message'), 5000)
        await userEvent.click(container.querySelector('.ezco-mde-body > p')!)
        await userEvent.keyboard('{End}{ArrowDown}abc')
        await new Promise((r) => setTimeout(r, 300))
        const written = getMarkdownContent(editor)
        expect(written).toContain('```terminal\nkept\n```')
        expect(windows(container)[0].querySelector('.cm-content')!.textContent).toBe('kept')
        // Where it went is the note's (the paragraph after, as before).
        expect(written.replace('```terminal\nkept\n```', '')).toContain('abc')
    })

    it('on a host that opens no terminals and says why, the block says that and not how to link a host', async () => {
        // (Mission 11, D: a page on icanhaz with terminals off read
        // "1. Install icanhaz".) The host's sentence stands alone.
        const NOTE = '# Shell\n\n```terminal\nkept\n```\n\nAfter.'
        const words = 'Terminals are off for this page: turn them on in the menu at the row’s end.'
        const made = make({
            content: NOTE,
            host: { label: 'icanhaz on this computer', fs: memoryVfs({}), noTerminal: words },
            size: { width: 900, height: 700, scroll: true },
        })
        await waitFor(() => windows(made.container).length === 1 && !!terminalOf(windows(made.container)[0])?.querySelector('.ezco-mde-terminal-message'), 5000)
        const message = terminalOf(windows(made.container)[0])!.querySelector<HTMLElement>('.ezco-mde-terminal-message')!
        expect([...message.querySelectorAll('.ezco-mde-terminal-message-line')].map((l) => l.textContent)).toEqual([`$ ${words}`])
        expect(message.querySelector('a')).toBeNull()
        // The fence is kept all the same.
        expect(getMarkdownContent(made.editor)).toContain('```terminal\nkept\n```')
        // A host that has terminals never shows the sentence, whatever it carries.
        const { host: shells } = echoingHost()
        const live = make({
            content: NOTE,
            host: { label: 'icanhaz on this computer', fs: memoryVfs({}), terminal: shells, noTerminal: words },
            size: { width: 900, height: 700, scroll: true },
        })
        await waitFor(() => windows(live.container).length === 1 && !!terminalOf(windows(live.container)[0])?.querySelector('.xterm'), 5000)
        expect(terminalOf(windows(live.container)[0])!.querySelector('.ezco-mde-terminal-message')).toBeNull()
    })

    it('says how to get a shell, in the terminal’s face on its surface, without a terminal option, and keeps the fence', async () => {
        const NOTE = '# Shell\n\n```terminal\nkept\n```\n\nAfter.'
        const { editor, container } = await opened(NOTE)
        const block = windows(container)[0]
        await waitFor(() => !!terminalOf(block)?.querySelector('.ezco-mde-terminal-message'), 5000)
        const message = terminalOf(block)!.querySelector<HTMLElement>('.ezco-mde-terminal-message')!
        const lines = [...message.querySelectorAll('.ezco-mde-terminal-message-line')].map((l) => l.textContent)
        expect(lines).toEqual([
            '$ This editor can run a shell here once it is linked to a host.',
            '  1. Install icanhaz: ezco.gg/icanhaz',
            '  2. Open this note in eznote, or link the host.',
        ])
        // The prompt glyph, and the link out (a new tab, nothing sent).
        expect(message.querySelector('.ezco-mde-terminal-prompt')?.textContent).toBe('$')
        const link = message.querySelector<HTMLAnchorElement>('a')!
        expect(link.href).toBe('https://ezco.gg/icanhaz')
        expect(link.target).toBe('_blank')
        expect(link.rel).toContain('noopener')
        // The code's face and size (not the chrome's), muted, on the
        // terminal's own surface, inside the window's box.
        const code = getComputedStyle(block.querySelector('.cm-content')!)
        expect(getComputedStyle(message).fontFamily).toBe(code.fontFamily)
        expect(getComputedStyle(message).fontSize).toBe(code.fontSize)
        const muted = getComputedStyle(editor.view.dom).getPropertyValue('--ezco-mde-context-menu-item-color-muted').trim()
        const probe = document.createElement('span')
        probe.style.color = muted
        block.append(probe)
        expect(getComputedStyle(message).color).toBe(getComputedStyle(probe).color)
        probe.remove()
        expect(getComputedStyle(terminalOf(block)!).backgroundColor).toBe(getComputedStyle(block.querySelector('.cm-scroller')!).backgroundColor)
        // Compact: its three lines, not the terminal's sixteen rows.
        const box = terminalOf(block)!.getBoundingClientRect()
        const lineHeight = parseFloat(getComputedStyle(message).lineHeight)
        expect(box.height).toBeGreaterThan(3 * lineHeight)
        expect(box.height).toBeLessThan(5 * lineHeight)
        expect(message.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 0.5)
        // Nothing went into the note, which is written as it was read.
        expect(field(block).value).toBe('terminal')
        expect(getMarkdownContent(editor)).toBe(NOTE)
    })

    it('says only that a shell needs a host in a note that is only shown', async () => {
        const NOTE = '```terminal\n```'
        const made = make({ content: NOTE, editable: false, size: { width: 900, height: 400 } })
        await waitFor(() => !!made.container.querySelector('.ezco-mde-terminal-message'), 5000)
        const lines = [...made.container.querySelectorAll('.ezco-mde-terminal-message-line')].map((l) => l.textContent)
        expect(lines).toEqual(['$ This editor can run a shell here once it is linked to a host.'])
        expect(made.container.querySelector('.ezco-mde-terminal-message a')).toBeNull()
    })
})

