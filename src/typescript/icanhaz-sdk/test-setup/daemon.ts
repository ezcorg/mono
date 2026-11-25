// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A real `icanhazd` for one test: a temporary data directory (its store,
 * its socket, its root), a free loopback port, the echo model, and the
 * consent the test is about. Never the real model: the provider's key is
 * taken out of the daemon's environment whatever the shell exports.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
/** Where cargo put the binaries (`CARGO_TARGET_DIR`, else the repo's). */
const TARGET = process.env.CARGO_TARGET_DIR ?? join(REPO, 'target')
export const ICANHAZD = join(TARGET, 'debug', 'icanhazd')
export const ICANHAZ = join(TARGET, 'debug', 'icanhaz')

/** The origin the tests' sockets carry, as a page served there would. */
export const ORIGIN = 'http://localhost:5184'

export interface TestDaemon {
    ws: string
    /** The port of `ws`. */
    port: number
    /** The daemon's own directory (its home); its root is `root` under it. */
    dir: string
    root: string
    /** The operator's command line on the daemon's own socket. */
    icanhaz(...args: string[]): string
    /** Stop the daemon at once, as a crash would. */
    kill(): Promise<void>
    stop(): Promise<void>
}

export interface DaemonOptions {
    /** `auto` approves every request; `deny` refuses every one. */
    consent: 'auto' | 'deny'
    /** The origins on the host list. A list that is not empty makes
     *  `icanhazd` hold every origin to it, as a tray always does. */
    hosts?: string[]
    /** Start the daemon again in a directory an earlier one used. */
    dir?: string
    /** Its root, when not `root` under its directory (a daemon started
     *  again over another folder). */
    root?: string
    /** Its WebSocket's port (an earlier daemon's, to stand where it
     *  stood); a free one otherwise. */
    port?: number
}

function environment(extra: Record<string, string>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
    // The echo backend only: a key in the environment would configure a
    // real provider.
    delete env.ICANHAZ_ANTHROPIC_API_KEY
    return env
}

export async function startDaemon(options: DaemonOptions): Promise<TestDaemon> {
    const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'ic-sdk-'))
    const root = options.root ?? join(dir, 'root')
    mkdirSync(root, { recursive: true })
    const hosts = join(dir, 'hosts.json')
    if (options.hosts) writeFileSync(hosts, JSON.stringify(options.hosts))
    // No `ICANHAZ_DATA_DIR`: with one, `icanhazd` keeps its host list in
    // memory and holds no origin to it. A home of its own instead, so its
    // socket, identity and store are all under `dir` and nothing of the
    // real user's is touched.
    const env = environment({
        HOME: dir,
        ICANHAZ_ROOT: root,
        ICANHAZ_DB: join(dir, 'icanhaz.db'),
        ICANHAZ_DB_KEY: 'test',
        ICANHAZ_PAIRINGS: join(dir, 'pairings.json'),
        ICANHAZ_HOSTS: hosts,
        ICANHAZ_WS_BIND: `127.0.0.1:${options.port ?? 0}`,
        ICANHAZ_WT_BIND: 'none',
        ICANHAZ_IROH: '0',
        ICANHAZ_ECHO: '1',
        ICANHAZ_CONSENT: options.consent,
    })
    delete env.ICANHAZ_DATA_DIR
    const child: ChildProcess = spawn(ICANHAZD, [], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    // Once serving it prints `ICANHAZ_READY [unix:<path>] [ws://…] identity=…`.
    const ws = await new Promise<string>((resolve, reject) => {
        let seen = ''
        const timer = setTimeout(() => reject(new Error(`icanhazd never said it was ready: ${seen}`)), 45_000)
        child.stdout!.on('data', (chunk: Buffer) => {
            seen += chunk.toString()
            const ready = /ICANHAZ_READY.*?(ws:\/\/[0-9.:]+)/.exec(seen)
            if (ready) {
                clearTimeout(timer)
                resolve(ready[1]!)
            }
        })
        child.once('exit', (code) => {
            clearTimeout(timer)
            reject(new Error(`icanhazd exited (${code}) before it was ready: ${seen}`))
        })
    })
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    const end = async (signal: NodeJS.Signals) => {
        if (child.exitCode === null && child.signalCode === null) child.kill(signal)
        // A daemon asked to stop that has not (a client still attached)
        // is stopped: a test's end does not wait on it.
        const impatient = setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), 3000)
        await exited
        clearTimeout(impatient)
    }
    return {
        ws,
        port: Number(new URL(ws).port),
        dir,
        root,
        icanhaz(...args) {
            const run = spawnSync(ICANHAZ, [args[0]!, '--daemon', `unix:${join(dir, 'icanhazd.sock')}`, ...args.slice(1)], { env: environment({ HOME: dir }), encoding: 'utf8' })
            if (run.status !== 0) throw new Error(`icanhaz ${args.join(' ')}: ${run.stderr || run.stdout}`)
            return run.stdout
        },
        kill: () => end('SIGKILL'),
        async stop() {
            await end('SIGTERM')
            if (!options.dir) rmSync(dir, { recursive: true, force: true })
        },
    }
}

/**
 * Make this process's sockets a page's: every WebSocket carries `origin`
 * as its `Origin`, which a browser sets and Node does not. Returns the
 * way to undo it.
 */
export function asPage(origin: string = ORIGIN): () => void {
    const Plain = globalThis.WebSocket
    class FromPage extends Plain {
        constructor(url: string | URL) {
            // undici's second argument takes the handshake's headers.
            super(url, { headers: { origin } } as unknown as string[])
        }
    }
    globalThis.WebSocket = FromPage as typeof WebSocket
    return () => void (globalThis.WebSocket = Plain)
}
