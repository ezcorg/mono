import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import type { TerminalHandle, TerminalHost } from './terminal'
import { TERMINAL_ICON, TERMINAL_ROWS } from './terminal'
import { getMarkdownContent, posOf, trackEditors, waitFor } from '../../../test/utils'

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
        expect(getComputedStyle(block.querySelector('.cm-scroller')!).display).toBe('none')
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
        expect(results(block)).toEqual(['Settings'])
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

    it('says "No terminal here" in the chrome\'s type without a terminal option, and keeps the fence', async () => {
        const NOTE = '# Shell\n\n```terminal\nkept\n```\n\nAfter.'
        const { editor, container } = await opened(NOTE)
        const block = windows(container)[0]
        await waitFor(() => !!terminalOf(block)?.querySelector('.ezco-mde-terminal-notice'), 5000)
        const notice = terminalOf(block)!.querySelector<HTMLElement>('.ezco-mde-terminal-notice')!
        expect(notice.textContent).toBe('No terminal here')
        const chrome = getComputedStyle(editor.view.dom).getPropertyValue('--ezco-mde-chrome-font').trim()
        expect(getComputedStyle(notice).fontFamily.replace(/"/g, '')).toBe(chrome.replace(/"/g, ''))
        expect(getComputedStyle(notice).fontSize).toBe('13px')
        expect(field(block).value).toBe('terminal')
        expect(terminalOf(block)!.getBoundingClientRect().height).toBeGreaterThan(20)
        expect(getMarkdownContent(editor)).toBe(NOTE)
    })
})

