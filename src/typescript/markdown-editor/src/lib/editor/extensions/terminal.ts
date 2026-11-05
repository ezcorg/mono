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
 */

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
}

/** What the host gives the editor's `terminal` option. */
export interface TerminalHost {
    /**
     * Open a terminal of `cols` × `rows` cells. `cwd` is the note's folder,
     * as a path in the editor's filesystem (`/` for a note at the top);
     * the host maps it to a real directory or starts wherever it likes.
     * A rejection is shown in the block, in the place of the terminal.
     */
    open(opts: { cols: number; rows: number; cwd?: string }): Promise<TerminalHandle>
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
let xterm: Promise<[typeof import('@xterm/xterm'), typeof import('@xterm/addon-fit')]> | null = null
const loadXterm = () =>
    (xterm ??= Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css')]).then(([x, fit]) => [x, fit]))

export interface MountedTerminal {
    /** Put the keyboard's focus in the terminal. */
    focus(): void
    /** Read the theme's colours again (the editor's theme changed). */
    retheme(): void
    /** Close the session and take the terminal down. */
    destroy(): void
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
 *
 * Its height is its lines (compact), not the terminal's sixteen rows: a
 * box of mostly blank rows read as something failed to draw.
 */
function noShell(host: HTMLElement, font: HTMLElement, readOnly: boolean): void {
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
    line(prompt, ' This editor can run a shell here once it is linked to a host.')
    if (!readOnly) {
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

/**
 * Draw a terminal into `host` and connect it to a session the `terminal`
 * host opens. The font is the code's (`font` names an element whose
 * computed font it takes, the block's hidden code). Without a host, a
 * message in the terminal's face says how to get one (`noShell`).
 */
export function mountTerminal(host: HTMLElement, terminal: TerminalHost | undefined, options: { font: HTMLElement; cwd?: string; readOnly?: boolean }): MountedTerminal {
    const notice = (text: string) => {
        const line = document.createElement('div')
        line.className = 'ezco-mde-terminal-notice'
        line.textContent = text
        host.replaceChildren(line)
    }
    if (!terminal) {
        noShell(host, options.font, !!options.readOnly)
        return { focus() {}, retheme() {}, destroy() {} }
    }

    let destroyed = false
    let handle: TerminalHandle | null = null
    let term: import('@xterm/xterm').Terminal | null = null
    let observer: ResizeObserver | null = null
    // Typed before the session opened: sent when it has.
    let focusWanted = false

    void (async () => {
        const [{ Terminal }, { FitAddon }] = await loadXterm()
        if (destroyed) return
        const font = getComputedStyle(options.font)
        term = new Terminal({
            fontFamily: font.fontFamily,
            fontSize: parseFloat(font.fontSize) || 14,
            rows: TERMINAL_ROWS,
            cursorBlink: true,
            theme: themeOf(host),
            // The note scrolls; the terminal keeps a modest scrollback of its own.
            scrollback: 1000,
        })
        const fit = new FitAddon()
        term.loadAddon(fit)
        term.open(host)
        if (focusWanted) term.focus()

        // Columns from the width; rows fixed (TERMINAL_ROWS). A block
        // hidden behind another tab measures nothing and keeps its size.
        const cols = () => fit.proposeDimensions()?.cols
        const fitWidth = () => {
            const c = cols()
            if (term && c && c > 1 && c !== term.cols) term.resize(c, TERMINAL_ROWS)
        }
        fitWidth()
        // A frame later: resized inside the observer's callback, the
        // terminal changes the size it is observing, and the browser
        // reports a loop.
        observer = new ResizeObserver(() => requestAnimationFrame(() => {
            if (!destroyed) fitWidth()
        }))
        observer.observe(host)

        try {
            handle = await terminal.open({ cols: term.cols, rows: term.rows, cwd: options.cwd })
        } catch (error) {
            if (destroyed) return
            term.dispose()
            term = null
            notice(`The terminal did not open: ${error instanceof Error ? error.message : String(error)}`)
            return
        }
        if (destroyed) {
            handle.close()
            return
        }
        const opened = handle
        const shown = term
        opened.onOutput((bytes) => shown.write(bytes))
        opened.onExit((code) => shown.write(`\r\n\x1b[2m[exited${code ? ` with ${code}` : ''}]\x1b[0m\r\n`))
        shown.onData((data) => opened.write(data))
        shown.onResize(({ cols, rows }) => opened.resize(cols, rows))
    })().catch((error) => {
        console.error('The terminal could not be drawn:', error)
        if (!destroyed) notice('The terminal could not be drawn')
    })

    return {
        focus() {
            focusWanted = true
            term?.focus()
        },
        retheme() {
            if (term) term.options.theme = themeOf(host)
        },
        destroy() {
            destroyed = true
            observer?.disconnect()
            handle?.close()
            term?.dispose()
        },
    }
}
