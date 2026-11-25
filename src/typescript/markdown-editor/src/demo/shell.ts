// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The demo's stand-in shell: a `TerminalHost` that runs in the page.
 *
 * The demo has no machine behind it, so a ```` ```terminal ```` fence there
 * had nothing to open and showed how to link a host. That left the
 * terminal's history (`docs/terminal-history.md`) with nowhere to be tried
 * outside eznote. This is a few built-in commands over the demo's vault,
 * enough to print something, scroll it, colour it and move about, so a
 * record can be made, the page reloaded, and the record seen.
 *
 * It says what it is in its first line, and every time `help` is asked: it
 * runs no program, reaches no network and no disk but the demo's vault,
 * which it only lists. `?noshell` turns it off (the page as it was: a
 * terminal block says how to link a host, or shows its record read-only).
 *
 * It answers `cwd()` with its directory (a folder of the vault) and starts
 * where `hostCwd` says when that is still a folder: the same two optional
 * members a real host implements, so the demo exercises them.
 */
import { FileType, isHidden, joinPath, normalizePath, type VfsInterface } from '@joinezco/storage'
import type { TerminalHandle, TerminalHost } from '../lib/editor/extensions/terminal'

const DIM = '\x1b[2m'
const OFF = '\x1b[0m'

/** The first line of every session: what this is, plainly. */
export const STAND_IN_BANNER = 'demo shell, a stand-in in this page: no programs run. Type help.'

const HELP = [
    'This is the demo\'s stand-in shell, not a real one. Built in:',
    '  help            this list',
    '  ls [-a] [dir]   the vault\'s files (-a: the hidden ones too)',
    '  cd [dir]        move about the vault',
    '  pwd             where you are',
    '  echo text       print text',
    '  colours         the terminal\'s sixteen colours',
    '  seq n           the numbers 1 to n, one a line (try 1500: more than is kept)',
    '  date            the time',
    '  clear           clear the screen and the scrollback',
    '  exit            end the session',
]

/**
 * The demo's shell over `fs` (the vault's files). Its directories are the
 * vault's folders: the `cwd` the editor gives (the note's folder, a vault
 * path) is where a new session starts.
 */
export function standInShell(fs: VfsInterface): TerminalHost {
    const isFolder = async (path: string) => {
        if (path === '') return true
        try {
            return (await fs.stat(path))?.type === FileType.Directory
        } catch {
            return false
        }
    }
    return {
        async open({ cwd, hostCwd }) {
            let output: ((bytes: Uint8Array) => void) | null = null
            let onExit: ((code: number) => void) | null = null
            const pending: Uint8Array[] = []
            let exited = false
            const encoder = new TextEncoder()
            const print = (text: string) => {
                const bytes = encoder.encode(text)
                if (output) output(bytes)
                else pending.push(bytes)
            }
            const say = (...lines: string[]) => print(lines.map((line) => `${line}\r\n`).join(''))

            // Where the session is: a folder of the vault, '' for its top.
            // A restored session starts where the last one was, if that is
            // still a folder; else in the note's folder.
            const wanted = normalizePath(hostCwd ?? '')
            let dir = hostCwd !== undefined && (await isFolder(wanted)) ? wanted : normalizePath(cwd ?? '')
            if (!(await isFolder(dir))) dir = ''
            const prompt = () => print(`\x1b[32mdemo${OFF}:\x1b[34m/${dir}${OFF}$ `)
            const resolve = (arg: string) => {
                const parts = (arg.startsWith('/') ? arg : joinPath(dir, arg)).split('/')
                const out: string[] = []
                for (const part of parts) {
                    if (!part || part === '.') continue
                    if (part === '..') out.pop()
                    else out.push(part)
                }
                return out.join('/')
            }

            const run = async (line: string) => {
                const [command, ...args] = line.trim().split(/\s+/)
                switch (command) {
                    case '':
                        break
                    case 'help':
                        say(...HELP)
                        break
                    case 'echo':
                        say(line.trim().slice(5))
                        break
                    case 'pwd':
                        say(`/${dir}`)
                        break
                    case 'date':
                        say(new Date().toString())
                        break
                    case 'cd': {
                        const to = resolve(args[0] ?? '/')
                        if (await isFolder(to)) dir = to
                        else say(`cd: ${args[0]}: no such folder`)
                        break
                    }
                    case 'ls': {
                        const all = args.includes('-a')
                        const at = resolve(args.find((arg) => !arg.startsWith('-')) ?? '.')
                        if (!(await isFolder(at))) {
                            say(`ls: ${at}: no such folder`)
                            break
                        }
                        const entries = (await fs.readDir(at)).filter(([name]) => all || !isHidden(name)).sort(([a], [b]) => a.localeCompare(b))
                        for (const [name, type] of entries) say(type === FileType.Directory ? `\x1b[1;34m${name}/${OFF}` : name)
                        break
                    }
                    case 'colours':
                    case 'colors':
                        say(Array.from({ length: 8 }, (_, i) => `\x1b[4${i}m  ${OFF}`).join('') + '  ' + Array.from({ length: 8 }, (_, i) => `\x1b[3${i}mAa${OFF}`).join(' '))
                        say(Array.from({ length: 8 }, (_, i) => `\x1b[10${i}m  ${OFF}`).join('') + '  ' + Array.from({ length: 8 }, (_, i) => `\x1b[9${i}mAa${OFF}`).join(' '))
                        break
                    case 'seq': {
                        // Capped: a number typed with too many noughts must
                        // not hang the page.
                        const n = Math.min(Math.max(Number.parseInt(args[0] ?? '10', 10) || 0, 0), 20_000)
                        // In batches, so the page draws between them.
                        for (let i = 1; i <= n; i += 500) {
                            print(Array.from({ length: Math.min(500, n - i + 1) }, (_, j) => `${i + j}\r\n`).join(''))
                            await new Promise((r) => setTimeout(r))
                        }
                        break
                    }
                    case 'clear':
                        print('\x1b[H\x1b[2J\x1b[3J')
                        break
                    case 'exit':
                        exited = true
                        onExit?.(0)
                        return
                    default:
                        say(`${command}: not in the demo's stand-in shell (try help)`)
                }
                prompt()
            }

            // The line being typed. A real shell's line editing is the
            // tty's and readline's; here it is the least that reads right:
            // echo, Backspace, Enter, Ctrl+C, Ctrl+L. Escape sequences
            // (arrows) are dropped.
            let line = ''
            let running: Promise<void> = Promise.resolve()
            const type = (data: string) => {
                // eslint-disable-next-line no-control-regex
                for (const key of data.replace(/\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Z]/g, '')) {
                    if (key === '\r') {
                        const entered = line
                        line = ''
                        print('\r\n')
                        running = running.then(() => run(entered)).catch((error) => {
                            say(`${String((error as Error)?.message ?? error)}`)
                            prompt()
                        })
                    } else if (key === '\x7f' || key === '\b') {
                        if (!line) continue
                        line = [...line].slice(0, -1).join('')
                        print('\b \b')
                    } else if (key === '\x03') {
                        line = ''
                        print('^C\r\n')
                        prompt()
                    } else if (key === '\x0c') {
                        print('\x1b[H\x1b[2J')
                        prompt()
                        print(line)
                    } else if (key >= ' ') {
                        line += key
                        print(key)
                    }
                }
            }

            say(`${DIM}${STAND_IN_BANNER}${OFF}`)
            prompt()

            const handle: TerminalHandle = {
                onOutput(cb) {
                    output = cb
                    for (const bytes of pending.splice(0)) cb(bytes)
                },
                write(data) {
                    if (!exited) type(data)
                },
                resize() {},
                onExit(cb) {
                    onExit = cb
                    if (exited) cb(0)
                },
                close() {
                    exited = true
                },
                cwd: async () => `/${dir}`,
            }
            return handle
        },
    }
}
