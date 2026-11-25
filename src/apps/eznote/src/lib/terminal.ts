// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The editor's `terminal` option for eznote: each terminal block's shell is
 * a PTY on the Tauri side (`src-tauri/src/terminal.rs`, the `terminal`
 * plugin), the user's login shell in the notes folder.
 *
 * Output comes through a `Channel` of the `open` call (raw bytes, in order,
 * for this block alone); keystrokes go back by `write`, one call at a time:
 * the commands are async on the Rust side, so two calls in flight at once
 * could run in either order, and keys typed fast would arrive shuffled.
 * What is typed while a write is in flight is sent with the next one.
 *
 * For the editor's terminal history (the markdown editor's
 * `docs/terminal-history.md`): a handle says where its shell is (`cwd`,
 * the Tauri side reading it from the process; nothing on a platform that
 * cannot say), and a terminal restored from its record is opened where the
 * last session was (`hostCwd`, a path of this machine, used only if it is
 * still a directory; else the note's folder as ever).
 *
 * Every session this page opened is closed when the page goes
 * (`pagehide`: a reload, the dev server's full reload). The Tauri side
 * also kills a webview's sessions as it starts loading a page, which is
 * the guarantee; this is the courtesy, and covers a page torn down
 * without a load after it.
 */
import { Channel, invoke } from '@tauri-apps/api/core'
import type { TerminalHandle, TerminalHost } from '@joinezco/markdown-editor'

/** A raw channel message as it arrives (an `ArrayBuffer`; a JSON array of
 *  numbers, should the runtime ever send one that way). */
function bytesOf(message: unknown): Uint8Array {
    if (message instanceof ArrayBuffer) return new Uint8Array(message)
    if (ArrayBuffer.isView(message)) return new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
    if (Array.isArray(message)) return Uint8Array.from(message as number[])
    return new Uint8Array()
}

/** The sessions this page has open, closed with it. */
const opened = new Set<number>()
if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
        for (const id of opened) void invoke('plugin:terminal|close', { id }).catch(() => {})
        opened.clear()
    })
}

/** Terminals in `notesDir`: a note's folder (`cwd`, a path in the vault)
 *  is the shell's working directory. */
export function tauriTerminal(notesDir: string): TerminalHost {
    return {
        async open({ cols, rows, cwd, hostCwd }) {
            let onOutput: ((bytes: Uint8Array) => void) | null = null
            let onExit: ((code: number) => void) | null = null
            const early: Uint8Array[] = []
            let exitCode: number | null = null

            // Set once `open` answers; declared first, since an exit names it.
            let id = -1
            const output = new Channel<unknown>((message) => {
                const bytes = bytesOf(message)
                if (onOutput) onOutput(bytes)
                else early.push(bytes)
            })
            const exit = new Channel<number>((code) => {
                exitCode = code
                opened.delete(id)
                onExit?.(code)
            })

            const relative = (cwd ?? '').replace(/^\/+/, '')
            id = await invoke<number>('plugin:terminal|open', {
                cols,
                rows,
                cwd: relative ? `${notesDir}/${relative}` : notesDir,
                // Where this terminal's last session was, from its record:
                // an absolute path already, never joined to the vault's.
                ...(hostCwd ? { hostCwd } : {}),
                // The vault's folder: a directory from a record is taken
                // only inside it or the user's home (the Rust side checks).
                vault: notesDir,
                output,
                exit,
            })

            if (exitCode === null) opened.add(id)

            // Keystrokes, one write in flight at a time.
            let pending = ''
            let sending = false
            const flush = async () => {
                if (sending) return
                sending = true
                try {
                    while (pending) {
                        const data = pending
                        pending = ''
                        await invoke('plugin:terminal|write', { id, data }).catch(() => {
                            // The shell has gone: what was typed goes nowhere.
                        })
                    }
                } finally {
                    sending = false
                }
            }

            const handle: TerminalHandle = {
                onOutput(cb) {
                    onOutput = cb
                    for (const bytes of early.splice(0)) cb(bytes)
                },
                onExit(cb) {
                    onExit = cb
                    if (exitCode !== null) cb(exitCode)
                },
                write(data) {
                    if (exitCode !== null) return
                    pending += data
                    void flush()
                },
                resize(cols, rows) {
                    if (exitCode === null) void invoke('plugin:terminal|resize', { id, cols, rows }).catch(() => {})
                },
                close() {
                    opened.delete(id)
                    void invoke('plugin:terminal|close', { id }).catch(() => {})
                },
                // Where the shell is now; nothing once it has exited, or
                // where the platform cannot say.
                async cwd() {
                    if (exitCode !== null) return null
                    return invoke<string | null>('plugin:terminal|cwd', { id }).catch(() => null)
                },
            }
            return handle
        },
    }
}
