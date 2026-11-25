// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { commands, userEvent } from '@vitest/browser/context'
import { FileType, isHidden, memoryVfs, type FileOperations, type VfsInterface } from '@joinezco/storage'
import { shareClosure } from '@joinezco/vault'
import type { TerminalHandle, TerminalHost, TerminalState } from './terminal'
import { clearTerminalHistory, TERMINAL_ROWS } from './terminal'
import { SECTIONS } from './settings-page'
import { noteMoving } from './codeblock'
import { terminalHistory, listHistories, removeAllHistories, CUT_MARK, encodeRecord, HISTORY_DIR, HISTORY_MAX_BYTES, HISTORY_SCROLLBACK, historyPathsIn, isHistoryPath, parseRecord } from './terminal-history'
import { getMarkdownContent, menuItem, trackEditors, waitFor } from '../../../test/utils'
import { settingsOf, type MarkdownEditor } from '..'

/**
 * A terminal block's history (terminal-history.ts, docs/terminal-history.md):
 * what it showed is kept in a hidden file its fence names, and shown again
 * when the editor is reopened.
 *
 * The host here is scripted: a test prints what a shell would print and
 * reads what was typed. "Closing the editor" is destroying it; "reopening"
 * is a new editor on the same vault and note.
 */
declare module '@vitest/browser/context' {
    interface BrowserCommands {
        pointerStroke(points: [number, number][]): Promise<void>
    }
}

const { openVault } = trackEditors()

interface Session {
    opts: { cols: number; rows: number; cwd?: string; hostCwd?: string }
    written: string[]
    closed: boolean
    /** Where the shell says it is (null: this host cannot say). */
    cwd: string | null
    print(text: string): void
    exit(code: number): void
    /** With `holdCwd`: the answers to `cwd()` not yet given, each let go by calling it. */
    held: (() => void)[]
}

/** A host whose shells print what the test tells them to. `cwd`: where a
 *  new shell says it is, unless it was handed a directory to start in. */
function scriptedHost(options: { cwd?: string | null; prompt?: string; holdCwd?: boolean } = {}) {
    const sessions: Session[] = []
    const host: TerminalHost = {
        async open(opts) {
            let output: ((bytes: Uint8Array) => void) | null = null
            let onExit: ((code: number) => void) | null = null
            const pending: Uint8Array[] = []
            const session: Session = {
                opts,
                written: [],
                closed: false,
                cwd: options.cwd === null ? null : opts.hostCwd ?? options.cwd ?? '/home/theo/notes',
                print(text) {
                    const bytes = new TextEncoder().encode(text)
                    if (output) output(bytes)
                    else pending.push(bytes)
                },
                exit: (code) => onExit?.(code),
                held: [],
            }
            sessions.push(session)
            if (options.prompt !== '') session.print(options.prompt ?? '$ ')
            const handle: TerminalHandle = {
                onOutput(cb) {
                    output = cb
                    for (const bytes of pending.splice(0)) cb(bytes)
                },
                write: (data) => void session.written.push(data),
                resize() {},
                onExit: (cb) => void (onExit = cb),
                close: () => void (session.closed = true),
                ...(options.cwd === null ? {} : { cwd: () => (options.holdCwd ? new Promise<string | null>((answer) => session.held.push(() => answer(session.cwd))) : Promise.resolve(session.cwd)) }),
            }
            return handle
        },
    }
    return { host, sessions }
}

/** What a crafted record leaves switched on, beyond what `MODES_OFF`
 *  first knew of: focus reports, the X10 mouse with pixel coordinates,
 *  wrapping off, insert mode, the line-drawing character set, the
 *  application keypad. */
const CRAFTED_MODES = '\x1b[?1004h\x1b[?9h\x1b[?1016h\x1b[?7l\x1b[4h\x1b(0\x1b='

const NOTE = '# Release\n\nRun the checks.\n\n```terminal\n```\n\nThen tag it.\n'
const terminals = (editor: MarkdownEditor) => (editor.storage as any).testing.state().terminals as TerminalState[]
const windows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.cm-editor[data-terminal]')]
const screenOf = (c: HTMLElement) => c.querySelector<HTMLElement>('.cm-editor[data-terminal] .xterm-screen')!
/**
 * A press in the middle of the terminal's screen, by the real pointer
 * (vitest.config.ts, `pointerStroke`). Not `userEvent.click(element)`: it
 * finds the element again by its text, and a terminal's text changes under
 * it (the rule redrawn as a session starts, xterm's own measuring element).
 */
async function press(container: HTMLElement): Promise<void> {
    const screen = screenOf(container)
    screen.scrollIntoView({ block: 'center' })
    const box = screen.getBoundingClientRect()
    await commands.pointerStroke([[box.left + box.width / 2, box.top + box.height / 2]])
}
const linkOf = (markdown: string) => /```terminal (\S+)/.exec(markdown)?.[1] ?? null
/** The rule's text, however many rows it wrapped to (spaces left out: a
 *  row's trailing blank is not in `lines`). */
const ruleIn = (lines: string[]) => lines.slice(lines.findIndex((line) => line.startsWith('── restored'))).join('').replace(/\s+/g, '')
const records = (fs: VfsInterface) => listHistories(fs)

type Opened = Awaited<ReturnType<typeof openVault>>

/** An editor on `path` of a vault, its terminal drawn. */
async function open(files: Record<string, string>, host: TerminalHost | undefined, options: Parameters<typeof openVault>[1] = {}): Promise<Opened> {
    const opened = await openVault(files, { terminal: host, autoSave: true, size: { width: 900, height: 700, scroll: true }, ...options })
    await waitFor(() => windows(opened.container).length > 0 && windows(opened.container).every((w) => (w.querySelector(':scope > .ezco-mde-terminal')?.childElementCount ?? 0) > 0), 8000)
    return opened
}

/** The same vault and note in a new editor: the editor reopened. */
const reopen = (from: Opened, host: TerminalHost | undefined, options: Parameters<typeof openVault>[1] = {}) => open({}, host, { vault: from.vault, path: from.persistence.options.filepath, ...options })

/** A session run in `opened`'s terminal: started, `printed` shown, the record written and the note saved with its link. */
async function ran(opened: Opened, sessions: Session[], printed: string, at = 0) {
    await waitFor(() => sessions.length > at && terminals(opened.editor)[0]?.session === 'running', 5000)
    sessions[at].print(printed)
    await waitFor(() => terminals(opened.editor)[0].saves > 0 && !terminals(opened.editor)[0].unsaved, 8000)
    await waitFor(async () => !!linkOf(await opened.fs.readFile(opened.persistence.options.filepath!)), 5000)
    return linkOf(getMarkdownContent(opened.editor))!
}

describe('Terminal history', () => {
    it('shows the same screen and scrollback after the editor is closed and reopened, starts no shell until a key, and hands the working directory back', async () => {
        const first = scriptedHost()
        const a = await open({ 'release.md': NOTE }, first.host)
        // The shell starts in the note's folder, and is taken elsewhere (a `cd`).
        await waitFor(() => first.sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        first.sessions[0].cwd = '/home/theo/notes/api'
        // Forty lines: more than the screen's sixteen, so the scrollback is in it.
        const out = Array.from({ length: 40 }, (_, i) => `check ${i + 1} ok`).join('\r\n')
        const link = await ran(a, first.sessions, `make check\r\n${out}\r\n$ `)
        expect(isHistoryPath(link)).toBe(true)
        // The note holds the link and nothing of what was printed.
        expect(getMarkdownContent(a.editor)).toBe(NOTE.trim().replace('```terminal', `\`\`\`terminal ${link}`))
        const before = terminals(a.editor)[0]
        expect(before.lines.length).toBe(42)
        expect(before.lines[0]).toBe('$ make check')
        expect(before.lines[41]).toBe('$')

        a.editor.destroy()
        const second = scriptedHost()
        const b = await reopen(a, second.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        const after = terminals(b.editor)[0]
        // Row by row, then the rule on a row of its own.
        expect(after.lines.slice(0, before.lines.length)).toEqual(before.lines)
        // (The rule may wrap: its rows are joined, spaces left out.)
        expect(after.lines[before.lines.length]).toMatch(/^── restored from /)
        expect(ruleIn(after.lines)).toMatch(/·pressakeytostartanewsessionin~\/notes\/api──$/)
        expect(after.rows).toBe(TERMINAL_ROWS)
        expect(after.cols).toBe(before.cols)
        // Every row of the record is drawn as one, and none after it.
        expect(after.restored).toBe(before.lines.length)
        await waitFor(() => b.container.querySelectorAll('.xterm-decoration.ezco-mde-terminal-restored').length > 0, 3000)
        const faded = b.container.querySelector<HTMLElement>('.xterm-decoration.ezco-mde-terminal-restored')!
        expect(getComputedStyle(faded).opacity).toBe('0.5')
        expect(faded.getBoundingClientRect().width).toBeGreaterThan(screenOf(b.container).getBoundingClientRect().width - 2)
        // No shell was started by opening the note.
        expect(second.sessions.length).toBe(0)

        // A key in the terminal: a shell, where the last one was, and the key typed into it.
        await press(b.container)
        await waitFor(() => document.activeElement?.classList.contains('xterm-helper-textarea') === true, 2000)
        expect(second.sessions.length).toBe(0)
        await userEvent.keyboard('l')
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        expect(second.sessions[0].opts.hostCwd).toBe('/home/theo/notes/api')
        expect(second.sessions[0].opts.cwd).toBe('/')
        await waitFor(() => second.sessions[0].written.join('') === 'l', 3000)
        // The rule now says a session runs, and the prompt is under it, not faded.
        await waitFor(() => terminals(b.editor)[0].lines.at(-1) === '$', 3000)
        const running = terminals(b.editor)[0]
        // …and where the new shell is, as the host said once it had started.
        expect(running.lines[before.lines.length]).toMatch(/^── restored from /)
        expect(running.lines.slice(before.lines.length, -1).join('').replace(/\s+/g, '')).toMatch(/·thesessionbelowisnew·in~\/notes\/api──$/)
        expect(running.restored).toBe(before.lines.length)
    })

    it('stores and restores the same for a host that cannot say where its shell is and takes no directory (icanhaz-web\'s shape)', async () => {
        // `icanhazTerminal`: `open` reads `cols` and `rows` alone, and its
        // handle has no `cwd()`. The record is the editor's own work, so
        // nothing of it may depend on what a host can say.
        const sessions: { opts: object; print(text: string): void; written: string[] }[] = []
        const host: TerminalHost = {
            open: async (req) => {
                let output: ((bytes: Uint8Array) => void) | null = null
                const pending: Uint8Array[] = []
                const session = {
                    // What a host that forwards only the size sees of the request.
                    opts: { cols: req.cols, rows: req.rows },
                    written: [] as string[],
                    print(text: string) {
                        const bytes = new TextEncoder().encode(text)
                        if (output) output(bytes)
                        else pending.push(bytes)
                    },
                }
                sessions.push(session)
                session.print('host$ ')
                return {
                    onOutput(cb) {
                        output = cb
                        for (const bytes of pending.splice(0)) cb(bytes)
                    },
                    write: (data) => void session.written.push(data),
                    resize() {},
                    onExit() {},
                    close() {},
                }
            },
        }
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        sessions[0].print(`uname -a\r\n${Array.from({ length: 30 }, (_, i) => `\x1b[3${i % 8}mline ${i + 1}\x1b[0m`).join('\r\n')}\r\nhost$ `)
        await waitFor(() => terminals(a.editor)[0].saves > 0 && !terminals(a.editor)[0].unsaved, 8000)
        const path = linkOf(getMarkdownContent(a.editor))!
        const record = parseRecord(await a.fs.readFile(path))!
        // No directory in the record: the host never said one.
        expect(record.cwd).toBeUndefined()
        expect(record.complete).toBe(true)
        expect(await a.fs.readFile(path)).not.toContain('"cwd"')
        const before = terminals(a.editor)[0].lines
        expect(before.length).toBe(32)
        await waitFor(async () => !!linkOf(await a.fs.readFile('release.md')), 5000)
        a.editor.destroy()

        const b = await reopen(a, host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines.slice(0, before.length)).toEqual(before)
        expect(terminals(b.editor)[0].restored).toBe(before.length)
        expect(sessions.length).toBe(1)
        // A key: a new session, asked for with a size and the note's folder, and no directory of the host's.
        const asked: object[] = []
        const openOf = host.open
        host.open = (req) => (asked.push(req), openOf(req))
        await press(b.container)
        await userEvent.keyboard('w')
        await waitFor(() => sessions.length === 2 && terminals(b.editor)[0].session === 'running', 5000)
        expect(asked).toEqual([{ cols: terminals(b.editor)[0].cols, rows: TERMINAL_ROWS, cwd: '/' }])
        await waitFor(() => sessions[1].written.join('') === 'w', 3000)
        // And its output is recorded in turn.
        sessions[1].print('second session\r\nhost$ ')
        await waitFor(async () => parseRecord(await b.fs.readFile(path))!.body.includes('second session'), 8000)
        expect(parseRecord(await b.fs.readFile(path))!.cwd).toBeUndefined()
    })

    it('writes the record when the shell exits and when the editor is closed, not only after a pause', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        sessions[0].print('echo one\r\none\r\n')
        sessions[0].exit(0)
        await waitFor(async () => (await records(a.fs)).length === 1, 5000)
        const [path] = await records(a.fs)
        await waitFor(async () => parseRecord(await a.fs.readFile(path))?.body.includes('[exited]') === true, 5000)

        // Closed right after output, before any pause has passed.
        const b = await open({ 'other.md': NOTE }, host)
        await waitFor(() => sessions.length === 2 && terminals(b.editor)[0]?.session === 'running', 5000)
        sessions[1].print('echo two\r\ntwo\r\n$ ')
        await waitFor(() => terminals(b.editor)[0].lines.includes('two'), 3000)
        expect(terminals(b.editor)[0].saves).toBe(0)
        b.editor.destroy()
        await waitFor(async () => (await records(b.fs)).length === 1, 5000)
        const record = parseRecord(await b.fs.readFile((await records(b.fs))[0]))!
        expect(record.body).toContain('two')
        expect(record.note).toBe('other.md')
        expect(record.complete).toBe(true)
        expect(sessions[1].closed).toBe(true)
    })

    it('keeps the last rows when more is printed than the cap, and marks the cut', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        // More rows than the scrollback holds.
        const total = HISTORY_SCROLLBACK + 300
        await ran(a, sessions, `${Array.from({ length: total }, (_, i) => `row ${i + 1}`).join('\r\n')}\r\n$ `)
        const path = linkOf(getMarkdownContent(a.editor))!
        const record = parseRecord(await a.fs.readFile(path))!
        expect(record.cut).toBe(true)
        a.editor.destroy()

        const b = await reopen(a, scriptedHost().host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        const { lines } = terminals(b.editor)[0]
        // The oldest end went; the mark stands where it was cut; the newest rows are all there.
        expect(lines[0]).toBe(CUT_MARK)
        // (Rows printed, and the prompt's; less the rows a cut record keeps.)
        expect(lines[1]).toBe(`row ${total + 1 - (HISTORY_SCROLLBACK - 4 + TERMINAL_ROWS) + 1}`)
        expect(lines.at(-3)).toBe(`row ${total}`)
        expect(lines.at(-2)).toBe('$')
        expect(lines.at(-1)).toMatch(/^── restored from /)
        expect(lines.length).toBeLessThanOrEqual(HISTORY_SCROLLBACK + TERMINAL_ROWS)
        // A second cut record carries one mark, not two.
        b.editor.destroy()
    })

    it('keeps a record under the bytes cap by dropping the oldest rows', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        // Rows heavy with bytes (a colour change every four characters,
        // three bytes a character): whatever the terminal's width, the
        // rows the scrollback holds weigh well over the bytes' cap.
        const wide = (i: number) => `${String(i).padStart(4, '0')} ${Array.from({ length: 72 }, (_, j) => `\x1b[3${j % 8}m€€€€`).join('')}\x1b[0m`
        const path = await ran(a, sessions, `${Array.from({ length: 600 }, (_, i) => wide(i + 1)).join('\r\n')}\r\n$ `)
        const text = await a.fs.readFile(path)
        const record = parseRecord(text)!
        expect(new TextEncoder().encode(record.body).length).toBeLessThanOrEqual(HISTORY_MAX_BYTES + 100)
        expect(record.cut).toBe(true)
        expect(record.body).toContain(CUT_MARK)
        expect(record.body).toContain('0600 ')
        expect(record.body).not.toContain('0001 ')
    })

    it('clears a terminal\'s history from the block\'s menu: the record deleted, the scrollback emptied, the session kept, and said', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        const path = await ran(a, sessions, `${Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\r\n')}\r\n$ `)
        expect(await a.fs.exists(path)).toBe(true)
        const glyph = [...a.container.querySelectorAll<HTMLElement>('.ezco-mde-gutter .ezco-mde-block-icon')].find((g) => g.dataset.blockType === 'ezcodeBlock')!
        await userEvent.click(glyph)
        await waitFor(() => !!menuItem('Clear history'), 2000)
        await userEvent.click(menuItem('Clear history')!)
        await waitFor(async () => !(await a.fs.exists(path)), 3000)
        await waitFor(() => terminals(a.editor)[0].lines.length === 1, 3000)
        // The line the prompt is on stays, and the shell with it.
        expect(terminals(a.editor)[0].lines).toEqual(['$'])
        expect(terminals(a.editor)[0].session).toBe('running')
        expect(sessions[0].closed).toBe(false)
        await waitFor(() => (a.editor.storage as any).testing.state().toolbar?.status === 'Terminal history cleared', 3000).catch(() => { throw new Error(`status: ${JSON.stringify((a.editor.storage as any).testing.state().toolbar)}`) })
        // The link stays: what is printed next is recorded again, in the same file.
        expect(linkOf(getMarkdownContent(a.editor))).toBe(path)
        sessions[0].print('after\r\n$ ')
        await waitFor(async () => (await a.fs.exists(path)) && parseRecord(await a.fs.readFile(path))!.body.includes('after'), 8000)
        expect(parseRecord(await a.fs.readFile(path))!.body).not.toContain('line 30')
    })

    it('offers "Clear history" in the terminal\'s own field, and clearing a record not yet started under starts a plain terminal', async () => {
        const first = scriptedHost()
        const a = await open({ 'release.md': NOTE }, first.host)
        const path = await ran(a, first.sessions, 'secret-token-123\r\n$ ')
        a.editor.destroy()
        const second = scriptedHost()
        const b = await reopen(a, second.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        const field = windows(b.container)[0].querySelector<HTMLInputElement>('.cm-toolbar-input')!
        await userEvent.click(field)
        await waitFor(() => [...windows(b.container)[0].querySelectorAll('.cm-search-result-label')].some((l) => l.textContent === 'Clear history'), 3000)
        const row = [...windows(b.container)[0].querySelectorAll<HTMLElement>('.cm-search-result')].find((r) => r.querySelector('.cm-search-result-label')?.textContent === 'Clear history')!
        await userEvent.click(row)
        await waitFor(async () => !(await b.fs.exists(path)), 3000)
        // Nothing of the record is left on screen, and a shell runs, as in a new terminal.
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        expect(terminals(b.editor)[0].lines.join('\n')).not.toContain('secret-token-123')
        expect(terminals(b.editor)[0].restored).toBe(0)
    })

    it('follows a renamed and a moved note, and gives a copied note a record of its own without touching the original\'s', async () => {
        const first = scriptedHost()
        const a = await open({ 'release.md': NOTE, 'archive/keep.md': 'x' }, first.host, { services: ['resolver', 'index', 'search', 'files'] })
        const path = await ran(a, first.sessions, 'tagged v1\r\n$ ')
        const original = await a.fs.readFile(path)
        a.editor.destroy()

        // Renamed, then moved to another folder: the link is a vault path, the file untouched.
        await a.vault.files.rename('release.md', 'shipping.md')
        await a.vault.files.rename('shipping.md', 'archive/shipping.md')
        expect(linkOf(await a.fs.readFile('archive/shipping.md'))).toBe(path)
        expect(await a.fs.readFile(path)).toBe(original)
        const second = scriptedHost()
        const b = await open({}, second.host, { vault: a.vault, path: 'archive/shipping.md' })
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines[0]).toBe('$ tagged v1')
        // Its next write is the same file, now the moved note's.
        await press(b.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        second.sessions[0].print('moved\r\n$ ')
        await waitFor(async () => parseRecord(await b.fs.readFile(path))?.note === 'archive/shipping.md', 8000)
        expect(linkOf(getMarkdownContent(b.editor))).toBe(path)
        expect((await records(b.fs)).length).toBe(1)
        b.editor.destroy()
        await waitFor(async () => parseRecord(await b.fs.readFile(path))!.body.includes('moved'), 5000)
        const moved = await b.fs.readFile(path)

        // Copied: the copy shows the original's record…
        await b.fs.writeFile('copy.md', await b.fs.readFile('archive/shipping.md'))
        const third = scriptedHost()
        const c = await open({}, third.host, { vault: a.vault, path: 'copy.md' })
        await waitFor(() => terminals(c.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(c.editor)[0].lines).toContain('$ moved')
        // …and at its first write takes a file of its own, the original's as it was.
        await press(c.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => third.sessions.length === 1 && terminals(c.editor)[0].session === 'running', 5000)
        third.sessions[0].print('in the copy\r\n$ ')
        await waitFor(() => !!linkOf(getMarkdownContent(c.editor)) && linkOf(getMarkdownContent(c.editor)) !== path, 8000)
        const own = linkOf(getMarkdownContent(c.editor))!
        await waitFor(async () => (await c.fs.exists(own)) && parseRecord(await c.fs.readFile(own))!.body.includes('in the copy'), 5000)
        expect(parseRecord(await c.fs.readFile(own))!.note).toBe('copy.md')
        expect(await c.fs.readFile(path)).toBe(moved)
        expect(linkOf(await c.fs.readFile('archive/shipping.md'))).toBe(path)
    })

    it('restores what a control-sequence-heavy session left on the normal screen, and none of its modes', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        const E = '\x1b'
        sessions[0].print(
            [
                // Colours: 16, 256 and true colour, bold and underline.
                `${E}[1;31mred${E}[0m ${E}[38;5;208morange${E}[0m ${E}[38;2;10;200;120mgreen${E}[0m ${E}[4munder${E}[0m\r\n`,
                // Cursor movement: written out of order, a column rewritten.
                `abc${E}[2Dxy\r\n`,
                `second${E}[1A${E}[10Gup${E}[1B\r\n`,
                // A progress bar that rewrites its line: only the last frame stays.
                `[#    ] 20%\r[###  ] 60%\r[#####] 100%\r\n`,
                // Wide and combining characters.
                `漢字 é 🙂 done\r\n`,
                // A full-screen program entered and left: nothing of it stays.
                `${E}[?1049h${E}[2J${E}[HVIM - not kept${E}[?1049l`,
                // Bracketed paste and mouse reporting left on, application cursor keys too.
                `${E}[?2004h${E}[?1000h${E}[?1006h${E}[?1h`,
                `$ `,
            ].join(''),
        )
        await waitFor(() => terminals(a.editor)[0].saves > 0 && !terminals(a.editor)[0].unsaved, 8000)
        const before = terminals(a.editor)[0].lines
        expect(before).toEqual(['$ red orange green under', 'axy      up', 'second', '[#####] 100%', '漢字 e\u0301 🙂 done', '$'])
        const path = linkOf(getMarkdownContent(a.editor))!
        const record = parseRecord(await a.fs.readFile(path))!
        expect(record.alt).toBe(false)
        expect(record.body).not.toContain('VIM')
        expect(record.body).not.toContain('?2004h')
        expect(record.body).not.toContain('?1000h')
        // Colours are in the record as colours.
        expect(record.body).toContain('38;5;208')
        expect(record.body).toContain('38;2;10;200;120')
        a.editor.destroy()

        const second = scriptedHost()
        const b = await reopen(a, second.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines.slice(0, before.length)).toEqual(before)
        // The colour is drawn (xterm's DOM renderer classes the 256-colour
        // cells; it may draw one word in several spans, so they are joined).
        await waitFor(() => [...b.container.querySelectorAll('.xterm-rows .xterm-fg-208')].map((span) => span.textContent).join('') === 'orange', 3000)
        // The new session gets a terminal with nothing switched on: a paste
        // is typed as it is, and a click sends no mouse report.
        await press(b.container)
        await userEvent.keyboard('x')
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        await press(b.container)
        await userEvent.keyboard('{ArrowUp}')
        await waitFor(() => second.sessions[0].written.join('').endsWith('\x1b[A'), 3000)
        expect(second.sessions[0].written.join('')).toBe('x\x1b[A')
    })

    it('says a full-screen program was open when the record was written, and restores the screen under it', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        sessions[0].print('vim notes.txt\r\n\x1b[?1049h\x1b[2J\x1b[H~ VIM ~ unsaved buffer')
        await waitFor(() => terminals(a.editor)[0].saves > 0 && !terminals(a.editor)[0].unsaved, 8000)
        // The record says one was open, and holds none of its screen.
        const stored = parseRecord(await a.fs.readFile(linkOf(getMarkdownContent(a.editor))!))!
        expect(stored.alt).toBe(true)
        expect(stored.body).not.toContain('VIM')
        expect(stored.body).not.toContain('1049')
        a.editor.destroy()
        const b = await reopen(a, scriptedHost().host, { size: { width: 1500, height: 700, scroll: true } })
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        const { lines } = terminals(b.editor)[0]
        expect(lines[0]).toBe('$ vim notes.txt')
        expect(lines.join('\n')).not.toContain('VIM')
        expect(ruleIn(lines)).toContain('·afull-screenprogramwasopenandisnotrestored·pressakeytostartanewsession──')
    })

    it('writes nothing with the setting off: no record, no link, a shell at once, and a record already there is not shown', async () => {
        // Turned off in an editor with no terminal, as on the settings page.
        const plain = await openVault({ 'plain.md': 'A note.', 'release.md': NOTE }, { path: 'plain.md', autoSave: true })
        await settingsOf(plain.editor)!.ready
        await settingsOf(plain.editor)!.set('terminal.history', false)
        plain.editor.destroy()
        const first = scriptedHost()
        const a = await open({}, first.host, { vault: plain.vault, path: 'release.md' })
        await waitFor(() => first.sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        first.sessions[0].print('printed with history off\r\n')
        first.sessions[0].exit(0)
        await waitFor(() => terminals(a.editor)[0].lines.includes('[exited]'), 3000)
        a.editor.destroy()
        // Long enough for a write to have landed, had one been started.
        await new Promise((r) => setTimeout(r, 300))
        expect(await records(a.fs)).toEqual([])
        expect(linkOf(await a.fs.readFile('release.md'))).toBe(null)

        // A record from when it was on: left where it is, not shown, a shell at once.
        const path = `${HISTORY_DIR}/earlier1.log`
        await a.fs.mkdir(HISTORY_DIR, { recursive: true })
        const old = encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body: 'from before\r\n$ ' }, '2026-11-20T10:00:00.000Z', 'release.md')
        await a.fs.writeFile(path, old)
        await a.fs.writeFile('release.md', NOTE.replace('```terminal', `\`\`\`terminal ${path}`))
        const second = scriptedHost()
        const b = await reopen(a, second.host)
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0]?.session === 'running', 5000)
        expect(terminals(b.editor)[0].lines.join('\n')).not.toContain('from before')
        second.sessions[0].print('more\r\n')
        b.editor.destroy()
        await new Promise((r) => setTimeout(r, 300))
        expect(await b.fs.readFile(path)).toBe(old)
        await settingsOf(b.editor)?.config?.unset('terminal.history', 'device').catch(() => {})
    })

    it('keeps the record out of a share of the note, the version log and the file tree: a hidden path', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host, { services: ['resolver', 'index', 'search', 'files', 'versions'] })
        const path = await ran(a, sessions, 'export TOKEN=hunter2\r\n$ ')
        expect(isHidden(path)).toBe(true)
        // A share of the note takes the note and what it embeds: not the record.
        expect(await shareClosure(a.vault, 'release.md', 'note')).toEqual(['release.md'])
        // A share of everything lists the vault's paths: not the record either.
        expect(await shareClosure(a.vault, 'release.md', 'all')).not.toContain(path)
        // The version log keeps none of it, and the note's versions hold only the link.
        expect(a.vault.versions.keeps(path)).toBe(false)
        expect(await a.vault.versions.paths()).not.toContain(path)
        expect(await a.fs.readFile('release.md')).not.toContain('hunter2')
        expect((await a.vault.paths()).some((p) => p.startsWith(HISTORY_DIR))).toBe(false)
    })

    it('lets one of two views of a note write the record, and the other record on from the writer\'s history once the writer is gone', async () => {
        const one = scriptedHost()
        const a = await open({ 'release.md': NOTE }, one.host)
        const path = await ran(a, one.sessions, 'first view\r\n$ ')
        // A second tab on the same note: the record as it was, a shell of its own on a key.
        const two = scriptedHost()
        const b = await reopen(a, two.host, { size: { width: 1500, height: 700, scroll: true } })
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines[0]).toBe('$ first view')
        expect(ruleIn(terminals(b.editor)[0].lines)).toContain('·anotherviewkeepsthishistory·pressakeytostartanewsession──')
        await press(b.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => two.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        expect(two.sessions[0]).not.toBe(one.sessions[0])
        two.sessions[0].print('second view\r\n$ ')
        one.sessions[0].print('first again\r\n$ ')
        await waitFor(async () => parseRecord(await a.fs.readFile(path))!.body.includes('first again'), 8000)
        // The second view wrote nothing, however long it had.
        expect(terminals(b.editor)[0].saves).toBe(0)
        expect(parseRecord(await a.fs.readFile(path))!.body).not.toContain('second view')
        expect((await records(a.fs)).length).toBe(1)

        // The first view closed. The second holds the record as it was
        // when it opened: written as it stands, its copy would take the
        // first view's later history with it. It records on from what the
        // first view left instead: that history, a rule, its own session.
        a.editor.destroy()
        await waitFor(async () => parseRecord(await a.fs.readFile(path))!.body.includes('first again'), 3000)
        two.sessions[0].print('still here\r\n$ ')
        await waitFor(async () => parseRecord(await b.fs.readFile(path))!.body.includes('still here'), 12000)
        expect(terminals(b.editor)[0].recorded).toBe(true)
        b.editor.destroy()
        await new Promise((r) => setTimeout(r, 300))
        // Reopened: the first view's whole history, then the second's session from its start, nothing twice.
        const c = await reopen(a, scriptedHost().host)
        await waitFor(() => terminals(c.editor)[0]?.session === 'waiting', 5000)
        const lines = terminals(c.editor)[0].lines
        const at = (text: string) => lines.findIndex((line) => line.includes(text))
        expect(at('first view')).toBe(0)
        expect(at('first again')).toBeGreaterThan(at('first view'))
        expect(at('second view')).toBeGreaterThan(at('first again'))
        expect(at('still here')).toBeGreaterThan(at('second view'))
        for (const text of ['first view', 'first again', 'second view', 'still here']) expect(lines.filter((line) => line.includes(text)).length).toBe(1)
        // A rule stands between the two views' parts.
        expect(lines.slice(at('first again'), at('second view')).some((line) => line.startsWith('── restored from'))).toBe(true)
    })

    it('never overwrites a record another window wrote since this view last read or wrote it', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        const path = await ran(a, sessions, 'this window\r\n$ ')
        expect(terminals(a.editor)[0].recorded).toBe(true)
        // Another window of the app (a page of its own: nothing in this
        // one knows of it) writes the record, an hour of history later.
        const theirs = encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body: 'the other window, an hour on\r\n$ ' }, new Date(Date.now() + 3_600_000).toISOString(), 'release.md')
        await a.fs.writeFile(path, theirs)
        sessions[0].print('more here\r\n$ ')
        await waitFor(() => terminals(a.editor)[0].recorded === false, 8000)
        expect(await a.fs.readFile(path)).toBe(theirs)
        a.editor.destroy()
        await new Promise((r) => setTimeout(r, 400))
        expect(await a.fs.readFile(path)).toBe(theirs)
        // Reopened, the view reads what is there and records on from it.
        const again = scriptedHost()
        const b = await reopen(a, again.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines[0]).toBe('the other window, an hour on')
        await press(b.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => again.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        again.sessions[0].print('and on\r\n$ ')
        await waitFor(async () => parseRecord(await b.fs.readFile(path))!.body.includes('and on'), 8000)
        expect(parseRecord(await b.fs.readFile(path))!.body).toContain('the other window, an hour on')
    })

    it('shows a stored record read-only where no shell is linked, and says so', async () => {
        const first = scriptedHost()
        const a = await open({ 'release.md': NOTE }, first.host)
        await ran(a, first.sessions, 'built in 4.2s\r\n$ ')
        a.editor.destroy()
        const b = await reopen(a, undefined)
        await waitFor(() => terminals(b.editor)[0]?.session === 'none', 5000)
        const { lines } = terminals(b.editor)[0]
        expect(lines[0]).toBe('$ built in 4.2s')
        expect(lines.at(-1)).toMatch(/^── restored from .+ · no shell is linked here ──$/)
        // Typing there goes nowhere, and nothing is written back.
        await press(b.container)
        await userEvent.keyboard('ls{Enter}')
        expect(terminals(b.editor)[0].lines).toEqual(lines)
        // A view with no shell never becomes the record's writer: with it
        // still open, a terminal on the same note records as the only one.
        const second = scriptedHost()
        const live = await reopen(a, second.host)
        await waitFor(() => terminals(live.editor)[0]?.session === 'waiting', 5000)
        expect(ruleIn(terminals(live.editor)[0].lines)).not.toContain('anotherview')
        await press(live.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => second.sessions.length === 1 && terminals(live.editor)[0].session === 'running', 5000)
        second.sessions[0].print('beside a preview\r\n$ ')
        const path = linkOf(getMarkdownContent(live.editor))!
        await waitFor(async () => parseRecord(await live.fs.readFile(path))!.body.includes('beside a preview'), 8000)
        // A note with no record still says how to link a shell.
        const c = await open({ 'fresh.md': NOTE }, undefined)
        expect(terminals(c.editor)).toEqual([])
        expect(c.container.querySelector('.ezco-mde-terminal-message')?.textContent).toContain('once it is linked to a host')
    })

    it('follows only a link of the record\'s own shape, and types nothing a crafted record asks the terminal to answer', async () => {
        // A fence naming a note as its "history": kept as written, never read, written or deleted.
        const NAMED = NOTE.replace('```terminal', '```terminal plan.md keep')
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NAMED, 'plan.md': '# Plan\n\nShip it.\n' }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        sessions[0].print('output\r\n$ ')
        await waitFor(() => terminals(a.editor)[0].saves > 0, 8000)
        expect(await a.fs.readFile('plan.md')).toBe('# Plan\n\nShip it.\n')
        // It was given a link of its own, the words after it kept.
        await waitFor(() => !!linkOf(getMarkdownContent(a.editor)), 3000)
        expect(getMarkdownContent(a.editor)).toMatch(/```terminal \.terminal\/[a-z0-9]{8}\.log plan\.md keep\n/)
        expect(isHistoryPath('.terminal/../plan.log')).toBe(false)
        expect(isHistoryPath('.terminal/a/b.log')).toBe(false)
        expect(isHistoryPath('/.terminal/abc.log')).toBe(false)
        // A file far over what a record can weigh is not read as one.
        expect(parseRecord(encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body: 'x'.repeat(4 * HISTORY_MAX_BYTES) }, '2026-11-20T10:00:00.000Z'))).toBe(null)
        expect(parseRecord(encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body: 'ok' }, '2026-11-20T10:00:00.000Z'))?.body).toBe('ok')
        expect(parseRecord(encodeRecord({ cols: 100000, rows: 16, cut: false, alt: false, body: 'ok' }, '2026-11-20T10:00:00.000Z'))).toBe(null)
        expect(historyPathsIn('```terminal ../x.log\n```\n\n```terminal .terminal/ok_1.log\n```')).toEqual(['.terminal/ok_1.log'])
        a.editor.destroy()

        // A record from elsewhere that asks the terminal what it is (DA) and
        // where its cursor is (DSR), and switches mouse reporting on.
        const path = `${HISTORY_DIR}/crafted1.log`
        const b0 = await open({ 'crafted.md': NOTE.replace('```terminal', `\`\`\`terminal ${path}`), [path]: encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body: `hello\x1b[c\x1b[6n\x1b[?1000h\x1b[?2004h\x1b[?1h${CRAFTED_MODES}\r\n` }, '2026-11-20T10:00:00.000Z', 'crafted.md') }, undefined)
        b0.editor.destroy()
        const second = scriptedHost()
        const b = await reopen(b0, second.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines[0]).toBe('hello')
        // A press alone starts nothing, though the record asked for focus
        // reports (which xterm would send as input) and for the old mouse
        // protocol: the terminal is focused, pressed again, left and come
        // back to, and no shell has started.
        await press(b.container)
        await waitFor(() => document.activeElement?.classList.contains('xterm-helper-textarea') === true, 3000)
        await press(b.container)
        ;(document.activeElement as HTMLElement).blur()
        await press(b.container)
        await waitFor(() => document.activeElement?.classList.contains('xterm-helper-textarea') === true, 3000)
        await new Promise((r) => setTimeout(r, 200))
        expect(second.sessions.length).toBe(0)
        expect(terminals(b.editor)[0].session).toBe('waiting')
        await userEvent.keyboard('a')
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        // Its modes are off too: an arrow is the plain sequence, not the
        // application one the record asked for; a press and a change of
        // focus type nothing into the shell.
        await press(b.container)
        ;(document.activeElement as HTMLElement).blur()
        await press(b.container)
        await userEvent.keyboard('{ArrowUp}')
        await waitFor(() => second.sessions[0].written.join('').length > 1, 3000)
        expect(second.sessions[0].written.join('')).toBe('a\x1b[A')
        // And the new session is drawn as it prints: letters as letters
        // (the record chose the line-drawing set), a long line wrapped
        // (the record switched wrapping off).
        const cols = terminals(b.editor)[0].cols
        second.sessions[0].print(`lqk\r\n${'x'.repeat(cols + 5)}\r\n$ `)
        await waitFor(() => terminals(b.editor)[0].lines.at(-1) === '$', 3000)
        const shown = terminals(b.editor)[0].lines
        expect(shown.at(-4)).toBe('$ lqk')
        expect(shown.at(-3)).toBe('x'.repeat(cols))
        expect(shown.at(-2)).toBe('xxxxx')
    })

    it('deletes the record of a block taken out of the note when the note is closed, keeps it through an undo, and deletes a deleted note\'s', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE, 'other.md': NOTE }, host)
        const path = await ran(a, sessions, 'kept?\r\n$ ')
        // The block deleted, then brought back by an undo: the record is there.
        const at = (() => {
            let found = -1
            a.editor.state.doc.descendants((node, pos) => {
                if (node.type.name === 'ezcodeBlock') found = pos
                return false
            })
            return found
        })()
        a.editor.chain().focus().deleteRange({ from: at, to: at + a.editor.state.doc.nodeAt(at)!.nodeSize }).run()
        await waitFor(() => windows(a.container).length === 0, 3000)
        a.editor.commands.undo()
        await waitFor(() => windows(a.container).length === 1, 3000)
        expect(await a.fs.exists(path)).toBe(true)
        // Deleted for good, and the note closed: the record goes.
        const again = (() => {
            let found = -1
            a.editor.state.doc.descendants((node, pos) => {
                if (node.type.name === 'ezcodeBlock') found = pos
                return false
            })
            return found
        })()
        a.editor.chain().focus().deleteRange({ from: again, to: again + a.editor.state.doc.nodeAt(again)!.nodeSize }).run()
        await waitFor(() => windows(a.container).length === 0, 3000)
        expect(await a.fs.exists(path)).toBe(true)
        a.editor.destroy()
        await waitFor(async () => !(await a.fs.exists(path)), 5000)

        // A note deleted through the editor's files: its record with it.
        const second = scriptedHost()
        const b = await open({}, second.host, { vault: a.vault, path: 'other.md' })
        const other = await ran(b, second.sessions, 'in other\r\n$ ')
        await b.persistence.close({ discard: true })
        await waitFor(async () => parseRecord(await b.fs.readFile(other))!.body.includes('in other'), 5000)
        // (The file operations every part of the editor deletes through.)
        const files = b.editor.extensionManager.extensions.find((e) => e.name === 'ezcodeBlock')!.options.files as FileOperations
        await files.remove('other.md')
        expect(await b.fs.exists('other.md')).toBe(false)
        expect(await b.fs.exists(other)).toBe(false)
    })
})

/** A vault holding `note.md`, whose terminal fence names a record with `body`. */
function stored(body: string, header: { note?: string; saved?: string } = {}): { path: string; files: Record<string, string> } {
    const path = `${HISTORY_DIR}/stored01.log`
    return {
        path,
        files: {
            'note.md': NOTE.replace('```terminal', `\`\`\`terminal ${path}`),
            [path]: encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body }, header.saved ?? '2026-11-20T10:00:00.000Z', header.note ?? 'note.md'),
        },
    }
}
/** Where the note's (first) terminal block is. */
function blockAt(editor: MarkdownEditor): number {
    let found = -1
    editor.state.doc.descendants((node, pos) => {
        if (found < 0 && node.type.name === 'ezcodeBlock') found = pos
        return false
    })
    return found
}
/** The rows drawn faded now (xterm keeps a scrolled-out row's overlay in the page, not displayed). */
const fadedRows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.xterm-decoration.ezco-mde-terminal-restored')].filter((row) => getComputedStyle(row).display !== 'none').length

/**
 * The fresh critic's findings (mission 11, C's fix round): each case is
 * the probe that showed one, and failed before its fix.
 */
describe('Terminal history, after the critique', () => {
    it('ends a record with the rule after its last row wherever its cursor was left, fades all of it, and erases none of it when a session starts', async () => {
        // An honest session: five rows, then the cursor stepped back up
        // three (a completion list drawn under the line, a progress
        // display saved mid-run).
        const first = scriptedHost()
        const a = await open({ 'release.md': NOTE }, first.host)
        await waitFor(() => first.sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        first.sessions[0].print('one\r\ntwo\r\nthree\r\nfour\r\nfive\x1b[3A')
        await waitFor(() => terminals(a.editor)[0].saves > 0 && !terminals(a.editor)[0].unsaved, 8000)
        await waitFor(async () => !!linkOf(await a.fs.readFile('release.md')), 5000)
        a.editor.destroy()
        const second = scriptedHost()
        const b = await reopen(a, second.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        const rows = ['$ one', 'two', 'three', 'four', 'five']
        expect(terminals(b.editor)[0].lines.slice(0, 5)).toEqual(rows)
        expect(terminals(b.editor)[0].lines[5]).toMatch(/^── restored from .+ press a key/)
        expect(terminals(b.editor)[0].lines.length).toBe(6)
        expect(terminals(b.editor)[0].restored).toBe(5)
        await waitFor(() => fadedRows(b.container) === 5, 3000)
        // The first key: the record's rows all still there, the prompt under the rule.
        await press(b.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].lines.at(-1) === '$', 5000)
        expect(terminals(b.editor)[0].lines.slice(0, 5)).toEqual(rows)
        expect(terminals(b.editor)[0].lines[5]).toMatch(/^── restored from .+ the session below is new ──$/)
        expect(terminals(b.editor)[0].lines.length).toBe(7)
    })

    it('leaves nothing of a cleared terminal on disk when a write was under way as it was cleared', async () => {
        // A host slow to say where its shell is: the write waits on it.
        const { host, sessions } = scriptedHost({ holdCwd: true })
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        // (The directory asked for as the session opens: answered.)
        await waitFor(() => sessions[0].held.length === 1, 3000)
        sessions[0].held.shift()!()
        sessions[0].print('export TOKEN=hunter2\r\n$ ')
        // The write has begun: it is asking the host, and waits.
        await waitFor(() => sessions[0].held.length === 1, 8000)
        const path = linkOf(getMarkdownContent(a.editor))!
        const clearing = clearTerminalHistory(a.editor, blockAt(a.editor))
        // The host answers while the clearing is under way.
        sessions[0].held.shift()!()
        await clearing
        expect(terminals(a.editor)[0].lines).toEqual(['$'])
        // Long enough for the write to have landed, had it gone on.
        await new Promise((r) => setTimeout(r, 800))
        expect(await a.fs.exists(path)).toBe(false)
        // And nothing brings it back when the note is closed.
        a.editor.destroy()
        await new Promise((r) => setTimeout(r, 300))
        expect(await a.fs.exists(path)).toBe(false)
    })

    it('deletes the record when "Clear history" is asked in a view that is not its writer, clears the other view too, and says what it did', async () => {
        const one = scriptedHost()
        const a = await open({ 'release.md': NOTE }, one.host)
        const path = await ran(a, one.sessions, 'export TOKEN=hunter2\r\n$ ')
        // A second view of the note, which is not the record's writer.
        const two = scriptedHost()
        const b = await reopen(a, two.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines.join('\n')).toContain('hunter2')
        expect(await clearTerminalHistory(b.editor, blockAt(b.editor))).toBe(true)
        // The file is gone, and the line said so truthfully.
        expect(await b.fs.exists(path)).toBe(false)
        await waitFor(() => (b.editor.storage as any).testing.state().toolbar?.status === 'Terminal history cleared', 3000)
        expect(terminals(b.editor)[0].lines.join('\n')).not.toContain('hunter2')
        // The writer's view dropped what it showed of it, and keeps its session.
        await waitFor(() => !terminals(a.editor)[0].lines.join('\n').includes('hunter2'), 3000)
        expect(terminals(a.editor)[0].session).toBe('running')
        expect(one.sessions[0].closed).toBe(false)
        // Nothing either view prints or does brings the token back.
        one.sessions[0].print('after\r\n$ ')
        await waitFor(async () => (await a.fs.exists(path)) && parseRecord(await a.fs.readFile(path))!.body.includes('after'), 8000)
        expect(parseRecord(await a.fs.readFile(path))!.body).not.toContain('hunter2')
    })

    it('does not write a cleared record back from another view that still showed it', async () => {
        const one = scriptedHost()
        const a = await open({ 'release.md': NOTE }, one.host)
        const path = await ran(a, one.sessions, 'export TOKEN=hunter2\r\n$ ')
        const two = scriptedHost()
        const b = await reopen(a, two.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines.join('\n')).toContain('hunter2')
        // The writer clears, and is closed.
        expect(await clearTerminalHistory(a.editor, blockAt(a.editor))).toBe(true)
        expect(await a.fs.exists(path)).toBe(false)
        a.editor.destroy()
        // The other view no longer shows it; a session there records its own output alone.
        await waitFor(() => !terminals(b.editor)[0].lines.join('\n').includes('hunter2'), 3000)
        await waitFor(() => two.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        two.sessions[0].print('one line\r\n$ ')
        await waitFor(async () => (await b.fs.exists(path)) && parseRecord(await b.fs.readFile(path))!.body.includes('one line'), 8000)
        expect(parseRecord(await b.fs.readFile(path))!.body).not.toContain('hunter2')
    })

    it('says a copy\'s clearing kept the original\'s record, and keeps it', async () => {
        const { files, path } = stored('the original\'s output\r\n$ ')
        const original = files[path]
        const { host, sessions } = scriptedHost()
        // A copy of the note: its fence names the original's record.
        const a = await open({ ...files, 'copy.md': files['note.md'] }, host, { path: 'copy.md' })
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting', 5000)
        expect(await clearTerminalHistory(a.editor, blockAt(a.editor))).toBe(true)
        await waitFor(() => (a.editor.storage as any).testing.state().toolbar?.status === 'Cleared here; the record is another note’s, and was kept', 3000)
        expect(await a.fs.readFile(path)).toBe(original)
        // The copy no longer shows it, nor names it.
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0].session === 'running', 5000)
        expect(terminals(a.editor)[0].lines.join('\n')).not.toContain('original')
        expect(linkOf(getMarkdownContent(a.editor))).not.toBe(path)
    })

    it('takes a renamed note for the same note even once its old name is another note\'s, and deletes its record with its block', async () => {
        const first = scriptedHost()
        const a = await open({ 'Untitled.md': NOTE }, first.host)
        const path = await ran(a, first.sessions, 'earlier history\r\n$ ')
        a.editor.destroy()
        await waitFor(async () => parseRecord(await a.fs.readFile(path))?.note === 'Untitled.md', 3000)
        // Renamed, and a new note made under the default name it had.
        await a.vault.files.rename('Untitled.md', 'Plan.md')
        await a.fs.writeFile('Untitled.md', '# Another note\n')
        const second = scriptedHost()
        const b = await open({}, second.host, { vault: a.vault, path: 'Plan.md' })
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        await press(b.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
        second.sessions[0].print('typed after the rename\r\n$ ')
        await waitFor(async () => parseRecord(await b.fs.readFile(path))?.body.includes('typed after the rename') === true, 8000)
        // The same link, the one record, now the renamed note's.
        expect(linkOf(getMarkdownContent(b.editor))).toBe(path)
        expect(await records(b.fs)).toEqual([path])
        expect(parseRecord(await b.fs.readFile(path))!.note).toBe('Plan.md')
        b.editor.destroy()

        // The same again, without typing: the record still says the old
        // name, which is another note's now. Its block removed, it goes.
        await b.vault.files.rename('Plan.md', 'Roadmap.md')
        await b.fs.writeFile('Plan.md', '# A new plan\n')
        const c = await open({}, scriptedHost().host, { vault: a.vault, path: 'Roadmap.md' })
        await waitFor(() => terminals(c.editor)[0]?.session === 'waiting', 5000)
        const at = blockAt(c.editor)
        c.editor.chain().focus().deleteRange({ from: at, to: at + c.editor.state.doc.nodeAt(at)!.nodeSize }).run()
        await waitFor(() => windows(c.container).length === 0, 3000)
        c.editor.destroy()
        await waitFor(async () => !(await c.fs.exists(path)), 5000)
    })

    it('never deletes the original\'s record from a copy: not with the copy\'s block, nor with the copy', async () => {
        const { files, path } = stored('the original\'s output\r\n$ ')
        const original = files[path]
        // A copy of the note, its fence naming the original's record; the block removed, the note closed.
        const a = await open({ ...files, 'copy.md': files['note.md'], 'second copy.md': files['note.md'] }, scriptedHost().host, { path: 'copy.md' })
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting', 5000)
        const at = blockAt(a.editor)
        a.editor.chain().focus().deleteRange({ from: at, to: at + a.editor.state.doc.nodeAt(at)!.nodeSize }).run()
        await waitFor(() => windows(a.container).length === 0, 3000)
        const files_ = a.editor.extensionManager.extensions.find((e) => e.name === 'ezcodeBlock')!.options.files as FileOperations
        a.editor.destroy()
        // Another copy, deleted whole through the editor's files.
        await files_.remove('second copy.md')
        expect(await a.fs.exists('second copy.md')).toBe(false)
        // Long enough for either deletion to have landed, had one been made.
        await new Promise((r) => setTimeout(r, 400))
        expect(await a.fs.readFile(path)).toBe(original)
    })

    it('says on the settings page where the output goes and what carries it, without claiming it is never shared', () => {
        const row = SECTIONS.flatMap((section) => section.cards.flatMap((card) => card.rows)).find((r) => r.path === 'terminal.history')!
        expect(row.label).toBe('Keep terminal history')
        expect(row.hint).toContain('secrets included')
        expect(row.hint).not.toMatch(/never shared/i)
        expect(row.hint).toContain('does not send it with a share or a live session')
        expect(row.hint).toContain('an export, a backup or a sync tool of the vault’s folder includes it')
        expect(row.hint).toContain('git is told to ignore it')
    })

    it('tells git to ignore the records\' folder: an ignore file beside the first record, which is no record and is left by every deletion', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host)
        const path = await ran(a, sessions, 'export TOKEN=hunter2\r\n$ ')
        expect(await a.fs.readFile(`${HISTORY_DIR}/.gitignore`)).toBe('*\n')
        // Not a record: not counted, not listed, not deleted with them.
        expect(await listHistories(a.fs)).toEqual([path])
        expect(await removeAllHistories(a.fs)).toBe(1)
        expect(await a.fs.readFile(`${HISTORY_DIR}/.gitignore`)).toBe('*\n')
        // A folder from before the ignore file (an earlier build's) gets one at the next write.
        await a.fs.unlink(`${HISTORY_DIR}/.gitignore`)
        sessions[0].print('more\r\n$ ')
        await waitFor(async () => (await a.fs.exists(path)) && parseRecord(await a.fs.readFile(path))!.body.includes('more'), 8000)
        expect(await a.fs.readFile(`${HISTORY_DIR}/.gitignore`)).toBe('*\n')
    })

    it('says in the rule where the new shell really started when the directory it was in is gone, and nothing where the host cannot say', async () => {
        // The record's directory no longer exists: this host starts elsewhere.
        const path = `${HISTORY_DIR}/stored02.log`
        const files = {
            'note.md': NOTE.replace('```terminal', `\`\`\`terminal ${path}`),
            [path]: encodeRecord({ cols: 80, rows: 16, cwd: '/home/theo/src/deleted-checkout', cut: false, alt: false, body: 'built\r\n$ ' }, '2026-11-20T10:00:00.000Z', 'note.md'),
        }
        const { host, sessions } = scriptedHost({ cwd: '/home/theo/notes' })
        const hostOpen = host.open
        host.open = (opts) => hostOpen({ cols: opts.cols, rows: opts.rows, cwd: opts.cwd })
        const a = await open(files, host)
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting', 5000)
        // Before: where it will be asked to start.
        expect(ruleIn(terminals(a.editor)[0].lines)).toMatch(/·pressakeytostartanewsessionin~\/src\/deleted-checkout──$/)
        await press(a.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0].lines.at(-1) === '$', 5000)
        // After: where it is.
        expect(terminals(a.editor)[0].lines.slice(2, -1).join('').replace(/\s+/g, '')).toMatch(/·thesessionbelowisnew·in~\/notes──$/)
        a.editor.destroy()

        // A record with no directory (the host never said): the rule names none.
        const plain = stored('built\r\n$ ')
        const second = scriptedHost({ cwd: null })
        const b = await open(plain.files, second.host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(b.editor)[0].lines.at(-1)).toMatch(/· press a key to start a new session ──$/)
        await press(b.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => second.sessions.length === 1 && terminals(b.editor)[0].lines.at(-1) === '$', 5000)
        expect(terminals(b.editor)[0].lines.at(-2)).toMatch(/· the session below is new ──$/)
    })

    it('deletes all terminal history from the settings row: every record, orphans too, counted before and after, and what open terminals show of it', async () => {
        // Two records: the note's, and one no fence names (an orphan).
        const { files, path } = stored('export TOKEN=hunter2\r\n$ ')
        const orphan = `${HISTORY_DIR}/orphan01.log`
        const { host, sessions } = scriptedHost()
        const a = await open({ ...files, [orphan]: encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body: 'old secret\r\n' }, '2026-10-01T10:00:00.000Z', 'gone.md') }, host)
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(a.editor)[0].lines.join('\n')).toContain('hunter2')
        // The settings page, Notes: the row says how many are kept, on or off.
        a.editor.commands.showSettingsPage('notes')
        const row = () => a.container.querySelector<HTMLElement>('.ezco-mde-settings-row[data-path="terminal.history"]')
        await waitFor(() => /2 terminal records are kept in this vault/.test(row()?.querySelector('.ezco-mde-settings-under')?.textContent ?? ''), 5000)
        const button = [...row()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Delete all terminal history')!
        expect(button).toBeTruthy()
        button.click()
        await waitFor(async () => (await records(a.fs)).length === 0, 5000)
        expect(await a.fs.exists(path)).toBe(false)
        expect(await a.fs.exists(orphan)).toBe(false)
        await waitFor(() => /Deleted 2 terminal records/.test(row()?.querySelector('.ezco-mde-settings-under')?.textContent ?? ''), 3000)
        // The open terminal no longer shows it (and, with no record, runs a shell), and nothing writes it back.
        await waitFor(() => sessions.length === 1 && !terminals(a.editor)[0].lines.join('\n').includes('hunter2'), 5000)
        sessions[0].print('fresh\r\n$ ')
        await waitFor(async () => (await a.fs.exists(path)) && parseRecord(await a.fs.readFile(path))!.body.includes('fresh'), 8000)
        expect(parseRecord(await a.fs.readFile(path))!.body).not.toContain('hunter2')
    })

    it('does not claim the record for a view that is gone when a write was queued behind another as it went', async () => {
        // The binding alone, over a filesystem slow to write: a write in
        // flight, a second queued behind it (the shell's exit), the view
        // taken down, and a new view of the same fence (an undo).
        const files = memoryVfs({ 'note.md': NOTE })
        let slow = true
        const fs: VfsInterface = { ...files, writeFile: async (path, data) => {
            if (slow && path.endsWith('.log')) await new Promise((r) => setTimeout(r, 150))
            return files.writeFile(path, data)
        } }
        const path = `${HISTORY_DIR}/queued01.log`
        const binding = () => terminalHistory({ fs: () => fs, note: () => 'note.md', path: () => path, name: () => false, enabled: () => true })
        const snapshot = (body: string) => ({ cols: 80, rows: 16, cut: false, alt: false, body })
        const gone = binding()
        const first = gone.save(snapshot('first'))
        // (On its way to the disk before the second is asked for.)
        await new Promise((r) => setTimeout(r, 30))
        const second = gone.save(snapshot('second'))
        gone.release()
        const next = binding()
        expect(await first).toBe(true)
        expect(await second).toBe(false)
        slow = false
        // The new view is the record's writer, and writes.
        expect((await next.load())?.owner).toBe(true)
        expect(await next.save(snapshot('the new view'))).toBe(true)
        expect(parseRecord(await fs.readFile(path))!.body).toBe('the new view')
    })

    it('keeps a running shell when its fence is given a link from outside (another pane, a live peer), and records under that link', async () => {
        // A shell that has printed nothing yet: its fence has no link.
        const { host, sessions } = scriptedHost({ prompt: '' })
        const a = await open({ 'release.md': NOTE }, host)
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        expect(linkOf(getMarkdownContent(a.editor))).toBe(null)
        // The link arrives as a peer's naming of the fence would: a change of the attribute this view did not make.
        const path = `${HISTORY_DIR}/peers001.log`
        const at = blockAt(a.editor)
        a.editor.view.dispatch(a.editor.state.tr.setNodeMarkup(at, undefined, { ...a.editor.state.doc.nodeAt(at)!.attrs, history: path }))
        await new Promise((r) => setTimeout(r, 300))
        // The same shell, still running: nothing was rebuilt.
        expect(sessions.length).toBe(1)
        expect(sessions[0].closed).toBe(false)
        expect(terminals(a.editor)[0].session).toBe('running')
        // And what it prints is recorded under the link it was given.
        sessions[0].print('npm run build\r\ndone\r\n$ ')
        await waitFor(async () => (await a.fs.exists(path)) && parseRecord(await a.fs.readFile(path))!.body.includes('done'), 8000)
        expect(linkOf(getMarkdownContent(a.editor))).toBe(path)
        expect(await records(a.fs)).toEqual([path])
        // A view that has written its record is another matter: a different link is a different terminal.
        const other = `${HISTORY_DIR}/other001.log`
        a.editor.view.dispatch(a.editor.state.tr.setNodeMarkup(blockAt(a.editor), undefined, { ...a.editor.state.doc.nodeAt(blockAt(a.editor))!.attrs, history: other }))
        await waitFor(() => sessions[0].closed, 3000)
    })

    it('keeps a running shell through a rename of its note with the setting off, when its fence has no link to tell it by', async () => {
        const plain = await openVault({ 'plain.md': 'A note.', 'release.md': NOTE }, { path: 'plain.md', autoSave: true })
        await settingsOf(plain.editor)!.ready
        await settingsOf(plain.editor)!.set('terminal.history', false)
        plain.editor.destroy()
        const { host, sessions } = scriptedHost()
        const a = await open({}, host, { vault: plain.vault, path: 'release.md' })
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        sessions[0].print('long job running\r\n')
        // Renamed as the file tree renames the open note: the file moved, the note loaded from its new path.
        const files = a.editor.extensionManager.extensions.find((e) => e.name === 'ezcodeBlock')!.options.files as FileOperations
        await files.rename('release.md', 'shipping.md')
        await a.persistence.loadFile('shipping.md')
        await waitFor(() => a.persistence.options.filepath === 'shipping.md' && windows(a.container).length === 1, 5000)
        await new Promise((r) => setTimeout(r, 300))
        expect(sessions.length).toBe(1)
        expect(sessions[0].closed).toBe(false)
        expect(terminals(a.editor)[0].lines.join('\n')).toContain('long job running')
        // Another note loaded in its place is another terminal: that shell ends.
        // (A fence equal to this one, in a note of another shape and in one of the same.)
        await a.fs.writeFile('other.md', NOTE.replace('Release', 'Another note'))
        await a.persistence.loadFile('other.md')
        await waitFor(() => sessions[0].closed, 5000)
        await settingsOf(a.editor)?.config?.unset('terminal.history', 'device').catch(() => {})
    })

    it('does not write a copy\'s session over the original\'s record when the setting is turned on after the copy was opened', async () => {
        const { files, path } = stored('the original\'s output\r\n$ ')
        const original = files[path]
        const plain = await openVault({ ...files, 'copy.md': files['note.md'], 'plain.md': 'A note.' }, { path: 'plain.md', autoSave: true })
        await settingsOf(plain.editor)!.ready
        await settingsOf(plain.editor)!.set('terminal.history', false)
        plain.editor.destroy()
        // The copy opened with the setting off: nothing is read, a shell at once.
        const { host, sessions } = scriptedHost()
        const a = await open({}, host, { vault: plain.vault, path: 'copy.md' })
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        // Turned on; the copy's shell prints.
        await settingsOf(a.editor)!.set('terminal.history', true)
        sessions[0].print('the copy\'s output\r\n$ ')
        await waitFor(() => !!linkOf(getMarkdownContent(a.editor)) && linkOf(getMarkdownContent(a.editor)) !== path, 8000)
        const own = linkOf(getMarkdownContent(a.editor))!
        await waitFor(async () => (await a.fs.exists(own)) && parseRecord(await a.fs.readFile(own))!.body.includes('the copy'), 8000)
        expect(await a.fs.readFile(path)).toBe(original)
        await settingsOf(a.editor)?.config?.unset('terminal.history', 'device').catch(() => {})
    })

    it('gives a note saved under another name a record of its own, and leaves the first note\'s to it', async () => {
        const first = scriptedHost()
        const a = await open({ 'release.md': NOTE }, first.host)
        const path = await ran(a, first.sessions, 'before the save as\r\n$ ')
        const original = await a.fs.readFile(path)
        // "Save as": the note's Markdown written to another name, the first kept, the new one opened in this editor.
        noteMoving(a.editor, 'release.md', 'release copy.md')
        await a.fs.writeFile('release copy.md', await a.fs.readFile('release.md'))
        await a.persistence.loadFile('release copy.md')
        await waitFor(() => a.persistence.options.filepath === 'release copy.md', 5000)
        // The shell goes on (the same note, to the reader), and what it prints from here is the new note's.
        expect(first.sessions[0].closed).toBe(false)
        first.sessions[0].print('after the save as\r\n$ ')
        await waitFor(() => !!linkOf(getMarkdownContent(a.editor)) && linkOf(getMarkdownContent(a.editor)) !== path, 8000)
        const own = linkOf(getMarkdownContent(a.editor))!
        await waitFor(async () => (await a.fs.exists(own)) && parseRecord(await a.fs.readFile(own))!.body.includes('after the save as'), 8000)
        expect(parseRecord(await a.fs.readFile(own))!.note).toBe('release copy.md')
        expect(await a.fs.readFile(path)).toBe(original)
        // Deleting the new note (saved with its link) takes its own record, not the first note's.
        await waitFor(async () => linkOf(await a.fs.readFile('release copy.md')) === own, 5000)
        const files = a.editor.extensionManager.extensions.find((e) => e.name === 'ezcodeBlock')!.options.files as FileOperations
        await a.persistence.close({ discard: true })
        await files.remove('release copy.md')
        await waitFor(async () => !(await a.fs.exists(own)), 5000)
        expect(await a.fs.readFile(path)).toBe(original)
    })

    it('reads no file over a megabyte as a record, to show it or to delete it: its size is asked first', async () => {
        const { files, path } = stored('small\r\n$ ')
        const inner = memoryVfs(files)
        const read: string[] = []
        // A file a sync conflict or a cloned vault left: two gigabytes, by its stat.
        const fs: VfsInterface = {
            ...inner,
            stat: async (p) => (p === path ? { ...(await inner.stat(p))!, size: 2 * 1024 ** 3 } : inner.stat(p)),
            readFile: async (p) => {
                read.push(p)
                return inner.readFile(p)
            },
        }
        const { host, sessions } = scriptedHost()
        const a = await open({}, host, { on: fs, path: 'note.md' })
        // Not shown: a terminal with no record, its shell at once.
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        expect(terminals(a.editor)[0].restored).toBe(0)
        // Nor read when its block goes and the note is closed.
        const at = blockAt(a.editor)
        a.editor.chain().focus().deleteRange({ from: at, to: at + a.editor.state.doc.nodeAt(at)!.nodeSize }).run()
        a.editor.destroy()
        await new Promise((r) => setTimeout(r, 400))
        expect(read.filter((p) => p === path)).toEqual([])
    })

    it('writes a record beside itself and moves it into place, keeps the old one when a write fails, says so once, backs off, and writes when it can again', async () => {
        const inner = memoryVfs({ 'release.md': NOTE })
        const ops: string[] = []
        let full = false
        const fs: VfsInterface = {
            ...inner,
            writeFile: async (p, data) => {
                if (p.startsWith(`${HISTORY_DIR}/`) && p !== `${HISTORY_DIR}/.gitignore`) {
                    ops.push(`write ${p}`)
                    if (full) throw new Error('No space left on device')
                }
                return inner.writeFile(p, data)
            },
            rename: async (from, to) => {
                ops.push(`rename ${from} ${to}`)
                return inner.rename(from, to)
            },
            unlink: async (p) => {
                ops.push(`unlink ${p}`)
                return inner.unlink(p)
            },
        }
        const { host, sessions } = scriptedHost()
        const a = await open({}, host, { on: fs, path: 'release.md', terminalHistory: { pause: 100, maxWait: 300 } })
        const path = await ran(a, sessions, 'first\r\n$ ')
        // Never written in place: beside itself, then moved over the old one in one step.
        expect(ops.filter((op) => op === `write ${path}`)).toEqual([])
        expect(ops).toContain(`write ${path}.tmp`)
        expect(ops).toContain(`rename ${path}.tmp ${path}`)
        const good = await fs.readFile(path)

        // The disk fills. The record that was good stays as it was.
        full = true
        ops.length = 0
        sessions[0].print('while the disk is full\r\n$ ')
        await waitFor(() => (a.editor.storage as any).testing.state().toolbar?.status === 'The terminal’s history could not be written: No space left on device', 5000)
        await new Promise((r) => setTimeout(r, 1500))
        expect(await fs.readFile(path)).toBe(good)
        // Tried again, each time after longer: not every tick (fifteen of them in that time).
        const tries = ops.filter((op) => op.startsWith('write ')).length
        expect(tries).toBeGreaterThan(0)
        expect(tries).toBeLessThanOrEqual(4)

        // Room again: written without anything more being printed.
        full = false
        await waitFor(async () => parseRecord(await fs.readFile(path))!.body.includes('while the disk is full'), 8000)
        await waitFor(() => !terminals(a.editor)[0].unsaved, 3000)
    })

    it('leaves nothing beside the record when the move into place is refused (a host whose scope refuses a linked record\'s name)', async () => {
        const inner = memoryVfs({ 'release.md': NOTE })
        let refused = false
        const fs: VfsInterface = {
            ...inner,
            rename: async (from, to) => {
                if (refused) throw new Error(`forbidden path: ${to}`)
                return inner.rename(from, to)
            },
        }
        const { host, sessions } = scriptedHost()
        const a = await open({}, host, { on: fs, path: 'release.md', terminalHistory: { pause: 100, maxWait: 300 } })
        const path = await ran(a, sessions, 'first\r\n$ ')
        const good = await fs.readFile(path)
        refused = true
        sessions[0].print('export TOKEN=hunter2\r\n$ ')
        await waitFor(() => /could not be written: forbidden path/.test((a.editor.storage as any).testing.state().toolbar?.status ?? ''), 5000)
        await new Promise((r) => setTimeout(r, 300))
        // The record as it was, and what was to replace it not left lying beside it.
        expect(await fs.readFile(path)).toBe(good)
        expect((await fs.readDir(HISTORY_DIR)).map(([name]) => name).sort()).toEqual(['.gitignore', path.slice(HISTORY_DIR.length + 1)].sort())
    })

    it('writes nothing through a link: a leftover beside the record is removed first, and a records\' folder that is a link is refused and said', async () => {
        const inner = memoryVfs({ 'release.md': NOTE, 'plan.md': '# Plan\n' })
        const ops: string[] = []
        let linkedFolder = false
        const fs: VfsInterface = {
            ...inner,
            stat: async (p) => (linkedFolder && p === HISTORY_DIR ? { type: FileType.SymbolicLink, size: 0 } : inner.stat(p)),
            writeFile: async (p, data) => {
                ops.push(`write ${p}`)
                return inner.writeFile(p, data)
            },
            unlink: async (p) => {
                ops.push(`unlink ${p}`)
                return inner.unlink(p)
            },
        }
        const { host, sessions } = scriptedHost()
        const a = await open({}, host, { on: fs, path: 'release.md', terminalHistory: { pause: 100, maxWait: 300 } })
        const path = await ran(a, sessions, 'first\r\n$ ')
        // Something stands where the next write would be made (in a cloned vault, a link to a note).
        await inner.writeFile(`${path}.tmp`, 'planted')
        ops.length = 0
        sessions[0].print('second\r\n$ ')
        await waitFor(async () => parseRecord(await fs.readFile(path))!.body.includes('second'), 5000)
        // Removed, then written: never written into.
        expect(ops.indexOf(`unlink ${path}.tmp`)).toBeGreaterThanOrEqual(0)
        expect(ops.indexOf(`unlink ${path}.tmp`)).toBeLessThan(ops.indexOf(`write ${path}.tmp`))
        // The folder itself a link: nothing is written under it.
        linkedFolder = true
        ops.length = 0
        sessions[0].print('third\r\n$ ')
        await waitFor(() => /is a link/.test((a.editor.storage as any).testing.state().toolbar?.status ?? ''), 5000)
        await new Promise((r) => setTimeout(r, 500))
        expect(ops.filter((op) => op.startsWith(`write ${HISTORY_DIR}/`))).toEqual([])
        expect(parseRecord(await fs.readFile(path))!.body).not.toContain('third')
    })

    it('deletes a removed block\'s record once the grace is over with the note still open, and not if an undo brings the block back first', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host, { terminalHistory: { orphanGrace: 500 } })
        const path = await ran(a, sessions, 'kept?\r\n$ ')
        const remove = () => {
            const at = blockAt(a.editor)
            a.editor.chain().focus().deleteRange({ from: at, to: at + a.editor.state.doc.nodeAt(at)!.nodeSize }).run()
        }
        // Removed, and back by an undo inside the grace: still there well after the grace would have ended.
        remove()
        await waitFor(() => windows(a.container).length === 0, 3000)
        await new Promise((r) => setTimeout(r, 150))
        a.editor.commands.undo()
        await waitFor(() => windows(a.container).length === 1, 3000)
        await new Promise((r) => setTimeout(r, 900))
        expect(await a.fs.exists(path)).toBe(true)
        // Removed and left removed: gone when the grace is over, the note still open.
        remove()
        await waitFor(() => windows(a.container).length === 0, 3000)
        expect(await a.fs.exists(path)).toBe(true)
        await waitFor(async () => !(await a.fs.exists(path)), 3000)
        expect(a.editor.isDestroyed).toBe(false)
    })

    it('says a record whose write was cut short is incomplete, and shows what is there', async () => {
        const { files, path } = stored('all of it was here\r\nand this row was n')
        // The header promises more than the file holds.
        files[path] = files[path].replace(/"length":\d+/, '"length":4096')
        const a = await open(files, scriptedHost().host)
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(a.editor)[0].lines.slice(0, 2)).toEqual(['all of it was here', 'and this row was n'])
        expect(ruleIn(terminals(a.editor)[0].lines)).toMatch(/^──restoredfrom.+\(incomplete\)·pressakey/)
        // A whole one says no such thing.
        a.editor.destroy()
        const whole = await open(stored('all of it\r\n$ ').files, scriptedHost().host)
        await waitFor(() => terminals(whole.editor)[0]?.session === 'waiting', 5000)
        expect(ruleIn(terminals(whole.editor)[0].lines)).not.toContain('incomplete')
    })

    it('takes the fade off the rows a program repaints from the top (Ctrl+L, top), and keeps it on those scrolled out of its reach', async () => {
        // A record longer than the screen: some rows in the scrollback, some on screen.
        const rows = Array.from({ length: 24 }, (_, i) => `old ${i + 1}`)
        const { host, sessions } = scriptedHost()
        const a = await open(stored(`${rows.join('\r\n')}\r\n$ `).files, host)
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting', 5000)
        const restored = terminals(a.editor)[0].restored
        expect(restored).toBe(25)
        await press(a.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0].session === 'running', 5000)
        // The program homes the cursor and erases the screen, then prints.
        sessions[0].print('\x1b[H\x1b[2Jfresh output\r\n$ ')
        await waitFor(() => terminals(a.editor)[0].lines.includes('fresh output'), 3000)
        const after = terminals(a.editor)[0]
        // Only rows above the screen are still the record's: none on screen is drawn faded.
        expect(after.restored).toBeLessThan(restored)
        expect(after.restored).toBe(after.lines.indexOf('fresh output'))
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        expect(fadedRows(a.container)).toBe(0)
    })

    it('writes the record while output keeps coming, not only once it stops', async () => {
        const { host, sessions } = scriptedHost()
        const a = await open({ 'release.md': NOTE }, host, { terminalHistory: { pause: 600, maxWait: 1200 } })
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        // A line every 100 ms for three seconds: never a pause of 600 ms.
        let n = 0
        const steady = setInterval(() => sessions[0].print(`tick ${++n}\r\n`), 100)
        try {
            await waitFor(() => terminals(a.editor)[0].saves > 0, 2500)
            // Written while it was still printing.
            expect(n).toBeLessThan(25)
        } finally {
            clearInterval(steady)
        }
    })

    it('waits for the settings before it reads a record: one turned off is not shown by a terminal drawn before they were read', async () => {
        // The binding alone: the setting reads as its default (on) until the settings have come.
        const { files, path } = stored('printed before it was turned off\r\n$ ')
        const fs = memoryVfs(files)
        let on = true
        const settings = new Promise<void>((read) => setTimeout(() => {
            on = false
            read()
        }, 80))
        const history = terminalHistory({ fs: () => fs, note: () => 'note.md', path: () => path, name: () => false, enabled: () => on, ready: () => settings })
        expect(await history.load()).toBe(null)
        expect(await history.save({ cols: 80, rows: 16, cut: false, alt: false, body: 'x' })).toBe(false)
        expect(await fs.readFile(path)).toBe(files[path])
    })

    it('follows no link that climbs out of the records\' folder, however a note spells it: nothing read, written or deleted there', async () => {
        const NOTES = {
            'deep/a.md': NOTE.replace('```terminal', '```terminal ../x.log'),
            'deep/b.md': NOTE.replace('```terminal', '```terminal .terminal/../../x.log'),
            'deep/c.md': NOTE.replace('```terminal', '```terminal .terminal/../plan.md'),
        }
        const sentinels = { 'x.log': 'not a record: a file of the vault\n', 'deep/x.log': 'nor this\n', 'plan.md': '# Plan\n', '.terminal/x.log': encodeRecord({ cols: 80, rows: 16, cut: false, alt: false, body: 'someone else\'s record\r\n' }, '2026-11-20T10:00:00.000Z', 'elsewhere.md') }
        let vault: Opened | null = null
        for (const note of Object.keys(NOTES)) {
            const { host, sessions } = scriptedHost()
            const a: Opened = vault ? await open({}, host, { vault: vault.vault, path: note }) : await open({ ...NOTES, ...sentinels }, host, { path: note })
            vault ??= a
            // Nothing is shown of any file the word could mean: a shell at once.
            await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
            expect(terminals(a.editor)[0].restored).toBe(0)
            sessions[0].print('output\r\n$ ')
            await waitFor(() => terminals(a.editor)[0].saves > 0, 8000)
            // The fence took a link of its own, the word kept after it as written.
            const fence = /```terminal (\S+) (\S+)/.exec(getMarkdownContent(a.editor))!
            expect(isHistoryPath(fence[1])).toBe(true)
            expect(fence[2]).toBe(/```terminal (\S+)/.exec(NOTES[note as keyof typeof NOTES])![1])
            // Cleared, its block removed, the note closed: every deletion there is.
            await clearTerminalHistory(a.editor, blockAt(a.editor))
            const at = blockAt(a.editor)
            a.editor.chain().focus().deleteRange({ from: at, to: at + a.editor.state.doc.nodeAt(at)!.nodeSize }).run()
            a.editor.destroy()
            await new Promise((r) => setTimeout(r, 300))
            for (const [path, text] of Object.entries(sentinels)) expect(await a.fs.readFile(path)).toBe(text)
        }
    })

    it('keeps one writer a record in each vault: two vaults of one page holding copies of a note both record', async () => {
        // The demo's `?peer=2` shape: two vaults in one page, the same note
        // in each, its fence naming the same record path.
        const { files, path } = stored('shared past\r\n$ ')
        const one = scriptedHost()
        const two = scriptedHost()
        const a = await open({ ...files }, one.host)
        const b = await open({ ...files }, two.host)
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting' && terminals(b.editor)[0]?.session === 'waiting', 5000)
        // Neither is told another view keeps its history: they are not views of one record.
        expect(ruleIn(terminals(a.editor)[0].lines)).not.toContain('anotherview')
        expect(ruleIn(terminals(b.editor)[0].lines)).not.toContain('anotherview')
        for (const [opened, host, said] of [[a, one, 'in the first vault'], [b, two, 'in the second vault']] as const) {
            await press(opened.container)
            await userEvent.keyboard('{Enter}')
            await waitFor(() => host.sessions.length === 1 && terminals(opened.editor)[0].session === 'running', 5000)
            host.sessions[0].print(`${said}\r\n$ `)
        }
        await waitFor(async () => parseRecord(await a.fs.readFile(path))!.body.includes('in the first vault'), 8000)
        await waitFor(async () => parseRecord(await b.fs.readFile(path))!.body.includes('in the second vault'), 8000)
        expect(parseRecord(await a.fs.readFile(path))!.body).not.toContain('second vault')
        expect(terminals(a.editor)[0].recorded && terminals(b.editor)[0].recorded).toBe(true)
        // Clearing one vault's leaves the other's.
        await clearTerminalHistory(a.editor, blockAt(a.editor))
        expect(await a.fs.exists(path)).toBe(false)
        await new Promise((r) => setTimeout(r, 300))
        expect(parseRecord(await b.fs.readFile(path))!.body).toContain('in the second vault')
        expect(terminals(b.editor)[0].lines.join('\n')).toContain('in the second vault')
    })

    for (const first of ['the copy', 'the original'] as const) {
        it(`puts neither note's session in the other's history when a note was copied outside the editor and the original then renamed (${first} opened first)`, async () => {
            const host0 = scriptedHost()
            const a = await open({ 'Untitled.md': NOTE }, host0.host)
            const path = await ran(a, host0.sessions, 'the shared past\r\n$ ')
            a.editor.destroy()
            await waitFor(async () => parseRecord(await a.fs.readFile(path))?.body.includes('the shared past') === true, 3000)
            // Outside the editor: the file copied, the original renamed. The
            // record still names `Untitled.md`, which is gone.
            await a.fs.writeFile('copy.md', await a.fs.readFile('Untitled.md'))
            await a.fs.rename('Untitled.md', 'Plan.md')
            const order = first === 'the copy' ? ['copy.md', 'Plan.md'] : ['Plan.md', 'copy.md']
            const links: Record<string, string> = {}
            for (const note of order) {
                const host = scriptedHost()
                const b = await open({}, host.host, { vault: a.vault, path: note })
                await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
                // Each is shown the past they share.
                expect(terminals(b.editor)[0].lines[0]).toBe('$ the shared past')
                await press(b.container)
                await userEvent.keyboard('{Enter}')
                await waitFor(() => host.sessions.length === 1 && terminals(b.editor)[0].session === 'running', 5000)
                host.sessions[0].print(`typed in ${note}\r\n$ `)
                await waitFor(() => terminals(b.editor)[0].saves > 0 && !terminals(b.editor)[0].unsaved, 8000)
                links[note] = linkOf(getMarkdownContent(b.editor))!
                await waitFor(async () => linkOf(await b.fs.readFile(note)) === links[note], 5000)
                b.editor.destroy()
                await new Promise((r) => setTimeout(r, 200))
            }
            // Two records, one each; each holds the shared past and its own note's session, never the other's.
            expect(links['copy.md']).not.toBe(links['Plan.md'])
            for (const [note, other] of [['copy.md', 'Plan.md'], ['Plan.md', 'copy.md']]) {
                const record = parseRecord(await a.fs.readFile(links[note]))!
                expect(record.note).toBe(note)
                expect(record.body).toContain('the shared past')
                expect(record.body).toContain(`typed in ${note}`)
                expect(record.body).not.toContain(`typed in ${other}`)
            }
            // Nothing a living note names was deleted, and nothing is left that none names.
            expect((await records(a.fs)).sort()).toEqual(Object.values(links).sort())
        })
    }

    it('does not delete a record with a note while another note still names it, and does once none does', async () => {
        const { files, path } = stored('the shared past\r\n$ ')
        // A copy made outside the editor, never opened; the original deleted in the editor.
        const o = await openVault({ ...files, 'copy.md': files['note.md'], 'plain.md': 'A note.' }, { path: 'plain.md', autoSave: true })
        const ops = o.editor.extensionManager.extensions.find((e) => e.name === 'ezcodeBlock')!.options.files as FileOperations
        await ops.remove('note.md')
        expect(await o.fs.exists('note.md')).toBe(false)
        expect(await o.fs.readFile(path)).toBe(files[path])
        // The copy deleted too: no note names the record any more, and it goes.
        await ops.remove('copy.md')
        expect(await o.fs.exists(path)).toBe(false)
    })

    it('takes up a record it never read when the setting is turned on under a running terminal: the old history, a rule, the session from its start', async () => {
        const { files, path } = stored('from before it was turned off\r\n$ ')
        const plain = await openVault({ ...files, 'plain.md': 'A note.' }, { path: 'plain.md', autoSave: true })
        await settingsOf(plain.editor)!.ready
        await settingsOf(plain.editor)!.set('terminal.history', false)
        plain.editor.destroy()
        // Opened with the setting off: the record is not read or shown, a shell at once.
        const { host, sessions } = scriptedHost()
        const a = await open({}, host, { vault: plain.vault, path: 'note.md' })
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0]?.session === 'running', 5000)
        sessions[0].print('printed while it was off\r\n$ ')
        await waitFor(() => terminals(a.editor)[0].lines.includes('$ printed while it was off'), 3000)
        // Turned on. What the terminal prints next is recorded, under the history that was there.
        await settingsOf(a.editor)!.set('terminal.history', true)
        sessions[0].print('printed once it was on\r\n$ ')
        await waitFor(async () => parseRecord(await a.fs.readFile(path))!.body.includes('printed once it was on'), 12000)
        expect(terminals(a.editor)[0].recorded).toBe(true)
        expect(linkOf(getMarkdownContent(a.editor))).toBe(path)
        a.editor.destroy()
        await new Promise((r) => setTimeout(r, 300))
        const b = await reopen(a, scriptedHost().host)
        await waitFor(() => terminals(b.editor)[0]?.session === 'waiting', 5000)
        const lines = terminals(b.editor)[0].lines
        const at = (text: string) => lines.findIndex((line) => line.includes(text))
        expect(at('from before it was turned off')).toBe(0)
        expect(at('printed while it was off')).toBeGreaterThan(0)
        expect(at('printed once it was on')).toBeGreaterThan(at('printed while it was off'))
        expect(lines.slice(0, at('printed while it was off')).some((line) => line.startsWith('── restored from'))).toBe(true)
        await settingsOf(b.editor)?.config?.unset('terminal.history', 'device').catch(() => {})
    })

    it('does not let a record switch its own rule and fade off: one that homes its cursor is still ended and faded whole', async () => {
        const ten = Array.from({ length: 10 }, (_, i) => `forged row ${i + 1}`)
        const { files } = stored(`${ten.join('\r\n')}\x1b[H`)
        const { host, sessions } = scriptedHost()
        const a = await open(files, host)
        await waitFor(() => terminals(a.editor)[0]?.session === 'waiting', 5000)
        expect(terminals(a.editor)[0].lines.slice(0, 10)).toEqual(ten)
        expect(terminals(a.editor)[0].lines[10]).toMatch(/^── restored from .+ press a key/)
        expect(terminals(a.editor)[0].restored).toBe(10)
        await waitFor(() => fadedRows(a.container) === 10, 3000)
        // A longer row under where the rule would have gone leaves no tail after it.
        await press(a.container)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => sessions.length === 1 && terminals(a.editor)[0].lines.at(-1) === '$', 5000)
        expect(terminals(a.editor)[0].lines.slice(0, 10)).toEqual(ten)
        expect(terminals(a.editor)[0].lines.length).toBe(12)
    })
})
