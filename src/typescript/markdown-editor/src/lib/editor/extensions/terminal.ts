// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Terminals in the note: a ```` ```terminal ```` fence is a code window
 * whose code area is a live shell (xterm.js) instead of CodeMirror's text.
 *
 * It is a code block like any other (`ezcodeBlock`, language `terminal`),
 * so everything a fence has it has for free: the window's bar and its tab
 * (a terminal icon and "terminal"), "+" and ×, a group with the fences
 * beside it (code-tabs.ts), folding, copying, and its Markdown, which is
 * the fence it was read from, body and all, written back as it was (the
 * body is the block's text, never shown and never changed). Only the node
 * view differs (codeblock.ts): the scroller is hidden and the terminal is
 * drawn where it stood.
 *
 * The shell is the host's: the editor's `terminal` option opens one
 * (`TerminalHost.open`) and gets a `TerminalHandle` back, the bytes in
 * and the keystrokes out. eznote opens a PTY on its Tauri side, icanhaz-web
 * one through the daemon's consent-gated terminal capability. An editor
 * without the option draws the window with a message in the terminal's
 * face saying how to link one (`noShell`), and the fence is kept all the
 * same.
 *
 * What a terminal showed is kept across closing and reopening the editor
 * (mission 11, `docs/terminal-history.md`): its screen and scrollback are
 * serialised into a hidden file the fence names (terminal-history.ts), and
 * a reopened block shows that record, faded and ended by a rule, with a
 * new shell started under it on the first key.
 */
import { showToolbarStatus } from './toolbar'
import { bytesOf, type Cleared, CUT_MARK, HISTORY_MAX_BYTES, HISTORY_SAVE_MAX_WAIT, HISTORY_SAVE_PAUSE, HISTORY_SCROLLBACK, type TerminalHistory, type TerminalHistoryTiming, type TerminalRecord, type TerminalSnapshot } from './terminal-history'

/** The fence's language, which makes a code block a terminal. */
export const TERMINAL_LANGUAGE = 'terminal'

/** The tab's glyph: Font Awesome's terminal, in the icon font. */
export const TERMINAL_ICON = ''

/**
 * A live terminal session, as the host hands it to the editor.
 *
 * Output may arrive before `onOutput` is called (the shell's prompt); a
 * host keeps it and hands it over when the callback is set, and the same
 * for an exit. `close` ends the session (the shell is killed) and is
 * called once, when the block goes; calling it after the shell exited is
 * no error.
 */
export interface TerminalHandle {
    /** The shell's output, as bytes (UTF-8, escape sequences and all). */
    onOutput(cb: (bytes: Uint8Array) => void): void
    /** Keystrokes and pastes, as xterm.js reports them. */
    write(data: string): void
    /** The terminal's new size, in cells. */
    resize(cols: number, rows: number): void
    /** The shell exited with `code`. */
    onExit(cb: (code: number) => void): void
    close(): void
    /**
     * Optional: the shell's working directory now, as a path of the host's
     * own (absolute on its disk), or nothing when it cannot say. Asked when
     * the terminal's history is written; the answer is kept in the record
     * and handed back to `open` as `hostCwd` when the editor is reopened.
     * A host without it (one that does not choose directories, a platform
     * with no way to ask) leaves it out: the next shell starts at `cwd`.
     */
    cwd?(): Promise<string | null | undefined>
}

/** What the host gives the editor's `terminal` option. */
export interface TerminalHost {
    /**
     * Open a terminal of `cols` × `rows` cells. `cwd` is the note's folder,
     * as a path in the editor's filesystem (`/` for a note at the top);
     * the host maps it to a real directory or starts wherever it likes.
     * A rejection is shown in the block, in the place of the terminal.
     *
     * `hostCwd` is optional, and given only for a terminal restored from
     * its history: what an earlier session's `TerminalHandle.cwd()`
     * answered, a path of the host's own. It was read from a file of the
     * vault, so it is a wish from the page like `cwd`: a host starts there
     * if it is a directory it would let the page choose, else at `cwd`. A
     * host that never answers `cwd()` never gets one and may ignore it.
     */
    open(opts: { cols: number; rows: number; cwd?: string; hostCwd?: string }): Promise<TerminalHandle>
}

/** Whether a code block's attributes make it a terminal: the language, and no file. */
export function isTerminal(attrs: { language?: unknown; file?: unknown }): boolean {
    return attrs.language === TERMINAL_LANGUAGE && !attrs.file
}

/** The terminal's height in rows. Fixed, so the block's height does not
 *  follow the note's width.
 *  TODO: let the reader drag the window taller, and keep the height in the fence's info. */
export const TERMINAL_ROWS = 16

/** A colour from a CSS variable, resolved where `near` is (computed
 *  through a probe: xterm.js takes a colour, not `var()` or `color-mix()`). */
function colourOf(near: HTMLElement, expression: string): string | undefined {
    const probe = document.createElement('span')
    probe.style.cssText = `position:absolute;visibility:hidden;color:${expression}`
    near.appendChild(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour || undefined
}

/** xterm's theme from the code window's own variables: the code area's
 *  surface, the note's ink, the code's caret and selection. The ANSI
 *  palette is xterm's own.
 *  TODO: an ANSI palette drawn from the code theme's highlight colours. */
function themeOf(near: HTMLElement) {
    return {
        background: colourOf(near, 'var(--cm-background, var(--ezco-mde-code-bg))'),
        foreground: colourOf(near, 'var(--ezco-mde-fg)'),
        cursor: colourOf(near, 'var(--cm-caret, var(--ezco-mde-fg))'),
        cursorAccent: colourOf(near, 'var(--cm-background, var(--ezco-mde-code-bg))'),
        selectionBackground: colourOf(near, 'var(--cm-selection, var(--ezco-mde-accent))'),
    }
}

/** xterm.js and its fit addon, loaded the first time a terminal is drawn
 *  (some 300KB an editor without terminals never fetches), with its CSS. */
let xterm: Promise<[typeof import('@xterm/xterm'), typeof import('@xterm/addon-fit'), typeof import('@xterm/addon-serialize')]> | null = null
const loadXterm = () =>
    (xterm ??= Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/addon-serialize'), import('@xterm/xterm/css/xterm.css')]).then(([x, fit, serialize]) => [x, fit, serialize]))

/** Where a terminal's session stands. `waiting`: a record is shown and no
 *  shell runs until a key is typed. `none`: no shell can run here. */
export type TerminalSession = 'none' | 'waiting' | 'opening' | 'running' | 'exited'

/** A terminal as a test reads it (`editor.storage.testing`'s `terminals`). */
export interface TerminalState {
    session: TerminalSession
    cols: number
    rows: number
    /** The normal buffer, scrollback and screen, row by row, each row's
     *  trailing blanks off and the blank rows at the end left out. */
    lines: string[]
    /** How many rows from the top are the restored record's (drawn faded). */
    restored: number
    /** Records written by this view since it was mounted. */
    saves: number
    /** False once this view was told it may not write its record (a newer
     *  one, not its own, was found on disk). */
    recorded: boolean
    /** Output not yet written to the record. */
    unsaved: boolean
}

export interface MountedTerminal {
    /** Put the keyboard's focus in the terminal. */
    focus(): void
    /** Read the theme's colours again (the editor's theme changed). */
    retheme(): void
    /** Close the session and take the terminal down, its history written first. */
    destroy(): void
    /** Delete the stored history and empty the scrollback; the running
     *  session and its prompt line stay. Says what became of the record. */
    clearHistory(): Promise<Cleared>
    /** Write the history now, if anything was printed since it was last
     *  written. Resolves once the file is. */
    saveHistory(quick?: boolean): Promise<void>
    /** What a test reads. */
    state(): TerminalState
}

/** The terminals drawn, by their box (`.ezco-mde-terminal`): the test
 *  surface reads them from the DOM. */
const mounted = new WeakMap<HTMLElement, MountedTerminal>()
export const terminalAt = (box: HTMLElement): MountedTerminal | undefined => mounted.get(box)

/** Every terminal drawn in the page, to write their histories before it
 *  goes (a host's quit). Resolves once all are written. */
const all = new Set<MountedTerminal>()
export const saveTerminalHistories = (): Promise<void> => Promise.all([...all].map((terminal) => terminal.saveHistory())).then(() => {})

/** "Clear history" in a terminal's field dropdown: the icon font's eraser. */
export const CLEAR_HISTORY_ICON = '\uf12d'

/**
 * Clear the history of the terminal block at `pos`: its record deleted,
 * its scrollback emptied, the running session kept; said in the toolbar's
 * status line. False when the block there is no terminal drawn.
 */
export async function clearTerminalHistory(editor: { view: { nodeDOM(pos: number): Node | null } }, pos: number): Promise<boolean> {
    const dom = editor.view.nodeDOM(pos) as HTMLElement | null
    const box = dom?.querySelector?.<HTMLElement>(':scope > .ezco-mde-terminal')
    const terminal = box ? terminalAt(box) : undefined
    if (!terminal) return false
    const did = await terminal.clearHistory()
    // What was done, as it was done: the line is not a wish.
    const said = {
        cleared: 'Terminal history cleared',
        kept: 'Cleared here; the record is another note’s, and was kept',
        failed: 'The terminal’s record could not be deleted',
    }[did]
    // A tick later: asked from a menu, the press that asked is still on
    // its way up, and the toolbar takes a press outside it for "put the
    // line away".
    setTimeout(() => showToolbarStatus(editor, said))
    return true
}

/** Where to get icanhaz, the host that links an editor to a shell.
 *  TODO: a placeholder: the maintainer sets the real address. */
export const ICANHAZ_URL = 'https://ezco.gg/icanhaz'

/**
 * What a terminal block shows where there is no shell to open: drawn in
 * the terminal's own box and face, as a terminal would print it, so the
 * block reads as a terminal waiting for a host rather than as a broken
 * one. A prompt, what the block is for, and how to get there: install
 * icanhaz, then open the note in eznote or link the host. A note only
 * shown (`readOnly`) gets the first line alone: nothing there can run.
 * A host that is linked and opens no terminals says why itself (`words`,
 * the host's `noTerminal`): that sentence stands alone, since "install
 * icanhaz" is not what its reader needs.
 *
 * Its height is its lines (compact), not the terminal's sixteen rows: a
 * box of mostly blank rows read as something failed to draw.
 */
function noShell(host: HTMLElement, font: HTMLElement, readOnly: boolean, words?: string): void {
    const box = document.createElement('div')
    box.className = 'ezco-mde-terminal-message'
    // The code's face and size (the block's hidden code), as xterm takes them.
    const face = getComputedStyle(font)
    box.style.fontFamily = face.fontFamily
    box.style.fontSize = face.fontSize
    const line = (...parts: (string | Node)[]) => {
        const row = document.createElement('div')
        row.className = 'ezco-mde-terminal-message-line'
        row.append(...parts)
        box.append(row)
        return row
    }
    const prompt = document.createElement('span')
    prompt.className = 'ezco-mde-terminal-prompt'
    prompt.textContent = '$'
    line(prompt, words ? ` ${words}` : ' This editor can run a shell here once it is linked to a host.')
    if (!readOnly && !words) {
        const link = document.createElement('a')
        link.href = ICANHAZ_URL
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.textContent = ICANHAZ_URL.replace(/^https?:\/\//, '')
        line('  1. Install icanhaz: ', link)
        line('  2. Open this note in eznote, or link the host.')
    }
    host.replaceChildren(box)
}

// ==============================================================================
// The restored record's rule
// ==============================================================================

/** When a record was written, as its rule says it: the day and the minute,
 *  the year too when it is not this one. */
function whenOf(saved: string): string {
    const date = new Date(saved)
    if (Number.isNaN(date.getTime())) return 'an earlier session'
    const sameYear = date.getFullYear() === new Date().getFullYear()
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit' }).format(date)
}

/** What ends a restored record, by where the block stands. */
const RULE_TAILS = {
    waiting: 'press a key to start a new session',
    running: 'the session below is new',
    none: 'no shell is linked here',
    shown: 'this note is only shown: no shell runs here',
}

/**
 * The line between a restored record and whatever follows it: when the
 * record is from, anything about it the reader should not have to guess (a
 * write cut short, a full-screen program that was open, another view
 * keeping the history), and what happens next.
 */
function ruleOf(record: TerminalRecord, tail: keyof typeof RULE_TAILS, owner: boolean, where?: string): string {
    const parts = [`restored from ${whenOf(record.saved)}${record.complete ? '' : ' (incomplete)'}`]
    if (record.alt) parts.push('a full-screen program was open and is not restored')
    if (!owner) parts.push('another view keeps this history')
    // Where the new shell starts: the directory comes from the record,
    // which can name any directory on the disk, so the reader is told
    // before a key is typed there (where it will be asked to start) and
    // after (where the host says it is: the record's directory may be gone).
    if (tail === 'waiting' && where) parts.push(`${RULE_TAILS.waiting} in ${shortDir(where)}`)
    else parts.push(RULE_TAILS[tail])
    if (tail === 'running' && where) parts.push(`in ${shortDir(where)}`)
    return `── ${parts.join(' · ')} ──`
}

/** A directory as a prompt would write it: the home folder as `~`. The
 *  editor does not know the host's home, so it goes by the usual places
 *  (`/home/<user>`, `/Users/<user>`, `/root`, `C:\Users\<user>`). */
function shortDir(dir: string): string {
    return dir.replace(/^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)(?=$|[/\\])/, '~')
}

/**
 * Written after a record's body: whatever the body left switched on is
 * switched off, so the new session starts in a terminal as a shell expects
 * one. The body has been through `sanitised` by then, which lets no mode
 * through; this is the second guard, should that ever change: mouse reporting, bracketed paste,
 * application cursor keys, origin mode (rows would be counted from a
 * scroll region's top when the rule is placed), a hidden cursor, a scroll
 * region (set between a saved and a restored cursor, since setting it
 * homes the cursor).
 */
/** Rows kept free under the scrollback's cap in a cut record: the cut's
 *  mark and the rule (three rows at most, in a narrow terminal). */
const MARK_ROOM = 4

const MODES_OFF = '\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?1016l\x1b[?2004l\x1b[?1l\x1b[?6l\x1b[?7h\x1b[4l\x1b(B\x1b)B\x0f\x1b>\x1b[?25h\x1b[0m\x1b7\x1b[r\x1b8'

/**
 * What puts a terminal's cursor on the row after its last row that holds
 * text, with that row and those under it erased: where a rule goes (the
 * screen's first row when the screen is blank; a line feed from the last
 * row with text otherwise, which scrolls at the bottom).
 */
function afterLastRow(terminal: import('@xterm/xterm').Terminal): string {
    const buffer = terminal.buffer.normal
    let last = buffer.length - 1
    while (last >= 0 && !(buffer.getLine(last)?.translateToString(true) ?? '').trim()) last--
    const row = Math.max(last - buffer.baseY, -1)
    return `\x1b[0m${row < 0 ? '\x1b[H' : `\x1b[${row + 1};1H\r\n`}\x1b[J`
}

/**
 * A record's body with nothing in it but what a screen holds: text, its
 * colours, and where the cursor is.
 *
 * A record is a file, and a file can be anyone's (a cloned vault, a sync
 * tool). Written straight into the terminal the reader will type in, it
 * could leave anything switched on that xterm.js knows how to switch:
 * focus reports that are sent as if typed, an old mouse protocol, wrapping
 * off, insert mode, the line-drawing character set, a title, a link. No
 * list of "modes to switch off again" keeps up with that. So the body is
 * written into a terminal that is never drawn and never listened to, and
 * that terminal's normal buffer is serialised as this editor serialises
 * its own, modes left out: what reaches the visible terminal is our own
 * serialiser's output, whatever went in.
 *
 * The cost is parsing a record twice (256 KB at most).
 */
async function sanitised(record: TerminalRecord, Terminal: typeof import('@xterm/xterm').Terminal, SerializeAddon: typeof import('@xterm/addon-serialize').SerializeAddon, rule?: string): Promise<string> {
    const scratch = new Terminal({ cols: record.cols, rows: record.rows, scrollback: HISTORY_SCROLLBACK, allowProposedApi: true })
    try {
        const serializer = new SerializeAddon()
        scratch.loadAddon(serializer)
        await new Promise<void>((done) => scratch.write(record.body, done))
        // With `rule`: ended by it, as a restored record is on screen (for
        // a view that records on from a record it does not show).
        if (rule !== undefined) {
            if (scratch.buffer.active.type === 'alternate') await new Promise<void>((done) => scratch.write('\x1b[?1049l', done))
            await new Promise<void>((done) => scratch.write(`${afterLastRow(scratch)}\x1b[2m${rule}\x1b[0m`, done))
        }
        return serializer.serialize({ excludeAltBuffer: true, excludeModes: true })
    } finally {
        scratch.dispose()
    }
}

// ==============================================================================
// The terminal
// ==============================================================================

/**
 * Draw a terminal into `host` and connect it to a session the `terminal`
 * host opens. The font is the code's (`font` names an element whose
 * computed font it takes, the block's hidden code). Without a host, a
 * message in the terminal's face says how to get one (`noShell`).
 *
 * With a `history` (terminal-history.ts), the block's stored record is
 * drawn first, faded and ended by a rule, and the shell is opened on the
 * first key typed rather than at once: reopening a note runs nothing
 * nobody asked for. With no host, the record is shown all the same, read
 * only. What the session prints is written back to the record a moment
 * after it stops, when the shell exits, and when the block goes.
 *
 * `drawn` is called once the box has its content and its height (the
 * terminal, or the message in its place): the record is read from a file
 * first, so that is some time after the block around it was laid out, and
 * whatever placed things by the block's first height places them again.
 */
export function mountTerminal(host: HTMLElement, terminal: TerminalHost | undefined, options: { font: HTMLElement; cwd?: string; readOnly?: boolean; absent?: string; history?: TerminalHistory; drawn?: () => void; timing?: TerminalHistoryTiming }): MountedTerminal {
    const notice = (text: string) => {
        const line = document.createElement('div')
        line.className = 'ezco-mde-terminal-notice'
        line.textContent = text
        host.replaceChildren(line)
    }
    const history = options.history

    let destroyed = false
    let handle: TerminalHandle | null = null
    let term: import('@xterm/xterm').Terminal | null = null
    let serializer: import('@xterm/addon-serialize').SerializeAddon | null = null
    let observer: ResizeObserver | null = null
    let session: TerminalSession = terminal ? 'opening' : 'none'
    // Asked for before the terminal was drawn: given when it is.
    let focusWanted = false
    // Typed before the session opened (the key that starts it): sent when it has.
    let typed = ''
    // Whether the reader has given the terminal any input of their own.
    let asked = false

    // ---- The restored record, and how much of the buffer is still it.
    let record: TerminalRecord | null = null
    let owner = true
    // The rule's first row, and the first row that is not the record's
    // (the same row until a program moves into the record's rows).
    let rule: import('@xterm/xterm').IMarker | null = null
    // Kept as a marker on the record's *last* row, not on the first row
    // after it: xterm forgets the markers of a row it erases, and the row
    // after the record is the first a program erases (Ctrl+L). `restored()`
    // is how many rows from the top are the record's.
    let edge: import('@xterm/xterm').IMarker | null = null
    const restored = () => (edge && !edge.isDisposed ? edge.line + 1 : 0)
    const restoreUpTo = (rows: number) => {
        edge?.dispose()
        edge = null
        if (!term || rows <= 0) return
        const buffer = term.buffer.normal
        edge = term.registerMarker(rows - 1 - (buffer.baseY + buffer.cursorY))
    }
    let fades: { decoration: import('@xterm/xterm').IDecoration; marker: import('@xterm/xterm').IMarker }[] = []

    // ---- Writing the record.
    // Output since the last write; a snapshot being made (the host asked
    // where its shell is); older output dropped at some point.
    let dirty = false
    let asking = false
    // How many times the history was cleared: a write that began before a
    // clearing must not land after it.
    let clears = 0
    // How much has been printed: a write knows whether more came while it
    // was being made.
    let outputs = 0
    const savePause = options.timing?.pause ?? HISTORY_SAVE_PAUSE
    const saveMaxWait = options.timing?.maxWait ?? HISTORY_SAVE_MAX_WAIT
    let everCut = false
    let saves = 0
    // This view records on from a record it does not show (another view's,
    // which wrote after this one was drawn; one the setting hid): that
    // record and its rule, serialised, under which every snapshot puts
    // this view's own session. And where that session starts in the
    // buffer, with what was last serialised of it.
    let joined: string | null = null
    let ownStart: import('@xterm/xterm').IMarker | null = null
    let ownLast = ''
    let lastCwd: string | undefined
    // The note's folder as the host names it (where a session given no
    // directory starts), from the record or from the first such session.
    let folder: string | undefined
    let pause: ReturnType<typeof setTimeout> | null = null
    let longest: ReturnType<typeof setTimeout> | null = null

    const written = (data: string | Uint8Array) => new Promise<void>((done) => (term ? term.write(data, done) : done()))

    // --------------------------------------------------------------------------
    // The record's rows, faded
    // --------------------------------------------------------------------------

    // One overlay per restored row (xterm draws a decoration only while its
    // own row is on screen, so one tall overlay would vanish as its first
    // row scrolled out). Drawn again after a resize: reflow joins and
    // splits rows, and each row needs exactly one.
    const unfade = (from = 0) => {
        fades = fades.filter(({ decoration, marker }) => {
            if (!marker.isDisposed && marker.line < from) return true
            decoration.dispose()
            marker.dispose()
            return false
        })
    }
    const fade = () => {
        // Markers are made on the active buffer: while a full-screen
        // program holds the alternate one, the rows stay as they are, and
        // are drawn again when it leaves (`onBufferChange`).
        if (!term || term.buffer.active.type !== 'normal') return
        unfade()
        const rows = restored()
        if (!rows) return
        const buffer = term.buffer.normal
        const cursor = buffer.baseY + buffer.cursorY
        for (let line = 0; line < rows; line++) {
            const marker = term.registerMarker(line - cursor)
            const decoration = term.registerDecoration({ marker, x: 0, width: term.cols, layer: 'top' })
            if (!decoration) {
                marker.dispose()
                continue
            }
            decoration.onRender((element) => element.classList.add('ezco-mde-terminal-restored'))
            fades.push({ decoration, marker })
        }
    }
    // The running program is sending its cursor to `line`: from there down,
    // the rows are its to write, and no longer drawn as the record's.
    // (A program that homes the cursor and repaints, `top`, or erases the
    // screen, Ctrl+L, would otherwise print fresh output faded.)
    // TODO: scroll regions and reverse index also reach old rows; not caught.
    const retire = (line: number) => {
        if (!term || term.buffer.active.type !== 'normal' || line >= restored()) return
        const buffer = term.buffer.normal
        const from = Math.max(line, buffer.baseY)
        unfade(from)
        restoreUpTo(from)
    }

    // --------------------------------------------------------------------------
    // The rule
    // --------------------------------------------------------------------------

    // The rule is text in the buffer, dim, on rows of its own: it stays in
    // the next record, so each session's start remains in the history.
    const drawRule = async (tail: keyof typeof RULE_TAILS, where?: string) => {
        if (!term || !record) return
        const buffer = term.buffer.normal
        const text = `\x1b[2m${ruleOf(record, tail, owner, where)}\x1b[0m`
        if (rule && !rule.isDisposed && rule.line >= buffer.baseY) {
            // Said again (the session started): over the rule as it stands,
            // however many rows it wrapped to.
            const up = buffer.baseY + buffer.cursorY - rule.line
            await written(`${up > 0 ? `\x1b[${up}A` : ''}\r\x1b[J${text}`)
            return
        }
        // The first rule goes on the row after the record's last row that
        // holds text, wherever the record left its cursor: a session saved
        // with its cursor stepped back up (a list drawn under the line), or
        // a record made to home it, would otherwise have the rule written
        // over a row of its text, the rows under it left unfaded as if
        // fresh, and erased when a session starts. So the cursor is put
        // there (the screen's first row when the screen is blank; a line
        // feed from the last row with text otherwise, which scrolls at the
        // bottom), and what the row and those under it hold is erased
        // before the rule is written.
        await written(afterLastRow(term))
        if (!term) return
        rule = term.registerMarker(0)
        restoreUpTo(buffer.baseY + buffer.cursorY)
        await written(text)
    }

    // --------------------------------------------------------------------------
    // The snapshot
    // --------------------------------------------------------------------------

    // The normal buffer as text and escape sequences, capped. The oldest
    // rows go first: by the scrollback's length (xterm trims them itself),
    // then, over the bytes' cap, by serialising fewer rows until it fits
    // (whole rows, so the first kept row's colours are right).
    const snapshot = (cwd?: string): TerminalSnapshot => {
        const shown = term!
        const normal = shown.buffer.normal
        if (joined !== null) {
            // This view's own session alone, from its first row (the whole
            // buffer once that row has scrolled out of it), after the
            // record it joined. A range is serialised from the buffer on
            // show: while a full-screen program holds the other one, what
            // was last taken stands.
            const from = ownStart && !ownStart.isDisposed ? ownStart.line : 0
            if (shown.buffer.active.type === 'normal') ownLast = serializer!.serialize({ range: { start: from, end: normal.length - 1 }, excludeModes: true })
            let body = `${joined}\r\n${ownLast}`
            let cut = everCut
            // Over the cap, the oldest goes first: the record that was joined.
            if (bytesOf(body) > HISTORY_MAX_BYTES) {
                body = `\x1b[2m${CUT_MARK}\x1b[0m\r\n${ownLast}`
                cut = true
            }
            return { cols: shown.cols, rows: shown.rows, ...(cwd ? { cwd } : {}), ...(folder ? { folder } : {}), cut, alt: shown.buffer.active.type === 'alternate', body }
        }
        const serialise = (rows: number) => serializer!.serialize({ scrollback: rows, excludeAltBuffer: true, excludeModes: true })
        let cut = everCut || normal.length >= HISTORY_SCROLLBACK + shown.rows
        let scrollback = Math.max(0, normal.length - shown.rows)
        // An earlier cut's mark, still the first row: left out of the rows
        // and written again below, so there is never more than one.
        const marked = normal.getLine(0)?.translateToString(true) === CUT_MARK
        const skipped = marked && scrollback > 0
        if (skipped) scrollback--
        // Room for the mark's row (and the rule's, which may wrap) under the
        // scrollback's cap, or the mark would be trimmed on restoring.
        if (cut) scrollback = Math.min(scrollback, HISTORY_SCROLLBACK - MARK_ROOM)
        let body = serialise(scrollback)
        for (let weight = bytesOf(body); weight > HISTORY_MAX_BYTES && scrollback > 0; weight = bytesOf(body)) {
            scrollback = Math.floor(scrollback * Math.min(0.9, HISTORY_MAX_BYTES / weight))
            body = serialise(scrollback)
            cut = true
        }
        if (cut && (skipped || !marked)) body = `\x1b[2m${CUT_MARK}\x1b[0m\r\n${body}`
        everCut = cut
        return { cols: shown.cols, rows: shown.rows, ...(cwd ? { cwd } : {}), ...(folder ? { folder } : {}), cut, alt: shown.buffer.active.type === 'alternate', body }
    }

    // Where the shell is, if the host can say; else where it last said.
    // A host that does not answer in half a second is not waited for.
    // The directory a record asks its next shell to start in, when that is
    // not simply the note's folder: said in the rule, since a record can
    // name any directory on the disk.
    const elsewhere = (of: TerminalRecord): string | undefined => (of.cwd && of.cwd !== of.folder ? of.cwd : undefined)
    const askedCwd = async (of: TerminalHandle): Promise<string | undefined> => {
        if (!of.cwd) return undefined
        try {
            const answer = await Promise.race([of.cwd(), new Promise<undefined>((r) => setTimeout(() => r(undefined), 500))])
            return typeof answer === 'string' && answer ? answer : undefined
        } catch {
            // The host could not say.
            return undefined
        }
    }
    const currentCwd = async (): Promise<string | undefined> => {
        if (!handle || session !== 'running') return lastCwd
        lastCwd = (await askedCwd(handle)) ?? lastCwd
        return lastCwd
    }

    const unschedule = () => {
        if (pause) clearTimeout(pause)
        if (longest) clearTimeout(longest)
        pause = longest = null
    }
    // `quick`: the page is going, and an answer from the host would come
    // too late; the directory last heard is written.
    const save = async (quick = false): Promise<void> => {
        unschedule()
        if (!history || !term || !serializer || !dirty || asking || !history.enabled()) return
        // Asked before the screen is serialised: a view that records no
        // more has nothing left to write, and one that must wait (another
        // view is the writer; a write just failed) asks again later, at
        // no cost meanwhile.
        const may = history.mayWrite()
        if (may === 'never') {
            dirty = false
            return
        }
        if (may > 0) {
            pause = setTimeout(() => void save(), may)
            return
        }
        asking = true
        const cleared = clears
        const printed = outputs
        let written = false
        try {
            const cwd = quick ? lastCwd : await currentCwd()
            // Taken down while the host was asked: `destroy` wrote the
            // record. Cleared while it was asked: what would be written now
            // is the screen as it was, which the reader has just asked to
            // forget.
            if (!term || destroyed || cleared !== clears) return
            written = await history.save(snapshot(cwd))
        } finally {
            asking = false
        }
        if (destroyed || cleared !== clears) return
        // Only a write that landed makes the output written: one that
        // failed or was refused is tried again, without waiting for more
        // to be printed.
        if (written) {
            saves++
            if (printed === outputs) dirty = false
        }
        if (dirty && !pause) pause = setTimeout(() => void save(), written ? savePause : saveMaxWait)
    }
    // A moment after output stops, and every so often while it keeps coming.
    const outputArrived = () => {
        if (!history) return
        // The first output of a session: the fence is given its link while
        // the note can still be changed (`TerminalHistory.link`).
        if (!dirty && !saves) history.link()
        dirty = true
        outputs++
        if (pause) clearTimeout(pause)
        pause = setTimeout(() => void save(), savePause)
        longest ??= setTimeout(() => void save(), saveMaxWait)
    }

    // --------------------------------------------------------------------------
    // The session
    // --------------------------------------------------------------------------

    const open = async () => {
        if (!terminal || !term || session === 'running') return
        session = 'opening'
        const shown = term
        try {
            handle = await terminal.open({ cols: shown.cols, rows: shown.rows, cwd: options.cwd, ...(record?.cwd ? { hostCwd: record.cwd } : {}) })
        } catch (error) {
            if (destroyed) return
            session = 'exited'
            const said = `The terminal did not open: ${error instanceof Error ? error.message : String(error)}`
            if (record) {
                // The record stays on show; the refusal is said under its rule.
                shown.write(`\r\n\x1b[2m${said}\x1b[0m\r\n`)
                return
            }
            term.dispose()
            term = null
            notice(said)
            return
        }
        if (destroyed) {
            handle.close()
            return
        }
        const opened = handle
        if (record) {
            // The rule, said again now that a shell runs, with where the
            // host says it is if the record asked for a directory (it may
            // have fallen back to the note's folder). The shell's first
            // output waits for this: a host keeps what it prints until
            // `onOutput` is called.
            const where = elsewhere(record) ? await askedCwd(opened) : undefined
            if (where) lastCwd = where
            await drawRule('running', where)
            await written('\r\n')
            ownStart = shown.registerMarker(0)
            // Taken down, or its record cleared, while the rule was drawn.
            if (destroyed) {
                opened.close()
                return
            }
        }
        session = 'running'
        opened.onOutput((bytes) => {
            shown.write(bytes)
            outputArrived()
        })
        opened.onExit((code) => {
            session = 'exited'
            shown.write(`\r\n\x1b[2m[exited${code ? ` with ${code}` : ''}]\x1b[0m\r\n`, () => {
                dirty = true
                void save()
            })
        })
        shown.onResize(({ cols, rows }) => opened.resize(cols, rows))
        if (typed) opened.write(typed)
        typed = ''
        // Where the shell starts, heard now: a shell that exits before the
        // first write still leaves its directory in the record. Started
        // with no directory of the record's, that is the note's folder.
        const asked = !!record?.cwd
        void currentCwd().then((dir) => {
            if (dir && !asked) folder = dir
        })
    }

    // What this view shows of the record is forgotten: asked here ("Clear
    // history"), or in another view of the same record. The restored rows
    // and the scrollback go; a running session and the line its prompt is
    // on stay.
    // The screen is emptied first, at once; `after` (the record's deletion,
    // when it was asked here) is waited for before a shell is started in
    // its place, so nothing of the old screen can be written in between.
    const dropRecord = async (after?: Promise<unknown>) => {
        unschedule()
        clears++
        dirty = false
        everCut = false
        record = null
        joined = null
        ownLast = ''
        unfade()
        restoreUpTo(0)
        rule?.dispose()
        rule = null
        if (!term || destroyed) return
        if (session === 'none') {
            // Nothing left to show, and no shell: how to link one.
            observer?.disconnect()
            term.dispose()
            term = null
            noShell(host, options.font, !!options.readOnly, options.absent)
            return
        }
        if (session === 'waiting') {
            // A terminal with no record starts its shell, as a new one does.
            term.reset()
            await after
            await open()
            return
        }
        // The scrollback and the screen go; the line the prompt is on stays.
        term.clear()
    }
    history?.onCleared(() => void dropRecord().catch(failed))
    // Asked by the history when a newer record than this view holds is
    // found where it would write, and may be joined (terminal-history.ts).
    history?.onNewer(async (newer) => {
        if (!term || !serializer || destroyed) return null
        const [{ Terminal }, , { SerializeAddon }] = await loadXterm()
        const prefix = await sanitised(newer, Terminal, SerializeAddon, ruleOf(newer, 'running', true))
        if (!term || destroyed) return null
        joined = prefix
        everCut = newer.cut
        return snapshot(lastCwd)
    })

    void (async () => {
        const loaded = history ? await history.load(!!terminal).catch(() => null) : null
        if (destroyed) return
        if (!terminal && !loaded) {
            noShell(host, options.font, !!options.readOnly, options.absent)
            options.drawn?.()
            return
        }
        record = loaded?.record ?? null
        owner = loaded?.owner ?? true
        everCut = !!record?.cut
        folder = record?.folder

        const [{ Terminal }, { FitAddon }, { SerializeAddon }] = await loadXterm()
        if (destroyed) return
        const font = getComputedStyle(options.font)
        term = new Terminal({
            fontFamily: font.fontFamily,
            fontSize: parseFloat(font.fontSize) || 14,
            // A record is written into a terminal of the size it was taken
            // at, then fitted: xterm's reflow rewraps what was soft-wrapped.
            ...(record ? { cols: record.cols } : {}),
            rows: record?.rows ?? TERMINAL_ROWS,
            cursorBlink: true,
            theme: themeOf(host),
            // The note scrolls; the terminal keeps a modest scrollback of
            // its own, which is also the most a record holds.
            scrollback: HISTORY_SCROLLBACK,
            // No shell behind it: nothing typed goes anywhere.
            disableStdin: !terminal,
            // Decorations (the restored rows' fade) are a proposed API in
            // xterm.js 5: asked for by name, used for nothing else.
            allowProposedApi: true,
        })
        const shown = term
        const fit = new FitAddon()
        shown.loadAddon(fit)
        serializer = new SerializeAddon()
        shown.loadAddon(serializer)

        // Keys go to the session; the first one typed under a record
        // starts it, and is typed into it. Nothing is heard until the
        // record is in (`listening`): a record that asks the terminal a
        // question (a device status request, in a file from anywhere)
        // gets its answer dropped here, never typed into a shell.
        // And under a record, nothing starts a shell but the reader's own
        // input (`asked`, below): what a terminal sends of itself (a focus
        // report, a mouse report, had a record managed to switch one on)
        // is not a key, and a press to select text must start nothing.
        let listening = false
        shown.onData((data) => {
            if (!listening || !terminal) return
            if (handle && session === 'running') handle.write(data)
            else if (session === 'opening') typed += data
            else if (session === 'waiting' && asked) {
                typed += data
                void open().catch(failed)
            }
        })

        // The record, before the terminal is drawn: no frame of half of it.
        if (record) {
            // Not the record's own bytes: what a terminal that was never
            // drawn made of them, serialised again (`sanitised`).
            await written(await sanitised(record, Terminal, SerializeAddon))
            if (shown.buffer.active.type === 'alternate') await written('\x1b[?1049l')
            await written(MODES_OFF)
            if (destroyed) return
        }

        shown.open(host)
        if (focusWanted) shown.focus()
        // The reader typed, pasted or composed something in the terminal.
        // Heard on the way down (capture, on the terminal's box): xterm's
        // own listener on its textarea sends the key at once, and this
        // must already be known by then.
        for (const event of ['keydown', 'paste', 'compositionstart', 'beforeinput']) host.addEventListener(event, () => (asked = true), true)

        // Columns from the width; rows fixed (TERMINAL_ROWS). A block
        // hidden behind another tab measures nothing and keeps its size.
        const cols = () => fit.proposeDimensions()?.cols
        const fitWidth = () => {
            const c = cols()
            if (term && c && c > 1 && (c !== term.cols || term.rows !== TERMINAL_ROWS)) term.resize(c, TERMINAL_ROWS)
        }
        fitWidth()
        // A frame later: resized inside the observer's callback, the
        // terminal changes the size it is observing, and the browser
        // reports a loop.
        observer = new ResizeObserver(() => requestAnimationFrame(() => {
            if (!destroyed) fitWidth()
        }))
        observer.observe(host)
        // (A frame later: xterm sizes its screen as it first renders.)
        requestAnimationFrame(() => {
            if (!destroyed) options.drawn?.()
        })

        if (record) {
            await drawRule(!terminal ? (options.readOnly ? 'shown' : 'none') : 'waiting', elsewhere(record))
            if (destroyed) return
            fade()
            shown.onResize(() => requestAnimationFrame(() => {
                if (!destroyed) fade()
            }))
            shown.buffer.onBufferChange(() => fade())
            // Where a program sends its cursor (`retire`): to a row (H, f,
            // d), up some rows (A, F), or erasing the screen above it (J 1,
            // J 2). Each handler only looks, and lets xterm do the work.
            const first = (params: (number | number[])[]) => (typeof params[0] === 'number' && params[0] > 0 ? params[0] : 1)
            const base = () => shown.buffer.normal.baseY
            for (const final of ['H', 'f', 'd']) shown.parser.registerCsiHandler({ final }, (params) => (retire(base() + first(params) - 1), false))
            for (const final of ['A', 'F']) shown.parser.registerCsiHandler({ final }, (params) => (retire(base() + shown.buffer.normal.cursorY - first(params)), false))
            shown.parser.registerCsiHandler({ final: 'J' }, (params) => {
                if (params[0] === 1 || params[0] === 2) retire(base())
                // The scrollback erased: what was cut went with it.
                if (params[0] === 3) everCut = false
                return false
            })
        }

        if (!terminal) return
        listening = true
        if (record) session = 'waiting'
        else await open()
    })().catch((error) => failed(error))

    function failed(error: unknown) {
        console.error('The terminal could not be drawn:', error)
        if (!destroyed) notice('The terminal could not be drawn')
    }

    const self: MountedTerminal = {
        focus() {
            focusWanted = true
            term?.focus()
        },
        retheme() {
            if (term) term.options.theme = themeOf(host)
        },
        destroy() {
            destroyed = true
            all.delete(self)
            mounted.delete(host)
            unschedule()
            observer?.disconnect()
            // What was printed since the last write, written as the block
            // goes: serialised now (the terminal is about to be disposed),
            // the write let run on its own.
            if (history && term && serializer && dirty && history.enabled() && history.mayWrite() !== 'never') void history.save(snapshot(lastCwd)).finally(() => history.release())
            else history?.release()
            handle?.close()
            // Disposed a tick later: xterm sizes its scroll area from a
            // timer it sets as it is opened, and a terminal disposed before
            // that timer runs (a block removed, a note left, the moment it
            // was drawn) throws from it.
            const gone = term
            term = null
            setTimeout(() => gone?.dispose())
        },
        async clearHistory() {
            unschedule()
            clears++
            dirty = false
            // The screen before the file: a write that slips in between
            // has nothing of the old screen to write.
            const clearing = history?.clear() ?? Promise.resolve<Cleared>('cleared')
            await dropRecord(clearing)
            return clearing
        },
        saveHistory: (quick = false) => save(quick),
        state() {
            const lines: string[] = []
            if (term) {
                const buffer = term.buffer.normal
                // (Trailing blanks off: xterm trims only cells never written.)
                for (let i = 0; i < buffer.length; i++) lines.push((buffer.getLine(i)?.translateToString(true) ?? '').trimEnd())
                while (lines.length && !lines[lines.length - 1]) lines.pop()
            }
            return { session, cols: term?.cols ?? 0, rows: term?.rows ?? 0, lines, restored: restored(), saves, recorded: history?.recording() ?? true, unsaved: dirty }
        },
    }
    mounted.set(host, self)
    all.add(self)
    return self
}

// The page hidden or going: every terminal's history is written while it
// still can be. Best effort: a page torn down does not wait for a write.
if (typeof document !== 'undefined') {
    const flush = () => {
        for (const terminal of all) void terminal.saveHistory(true)
    }
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush()
    })
    window.addEventListener('pagehide', flush)
}
