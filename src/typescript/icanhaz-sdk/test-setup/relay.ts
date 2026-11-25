// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's real link to a daemon, for a test in Node: the Rust half
 * (`eznotelib::icanhaz::Link`: the socket's checks, the application's
 * session, grants held, the pipe's filter) run as a child process
 * (`examples/icanhaz-link.rs`, one JSON line each way), and the page's
 * half as the app has it (`relayTransport` over that pipe, a `DaemonLink`
 * of the same shape as `eznote/src/lib/icanhaz.ts`). What the app joins
 * with Tauri's IPC is joined here with a pipe; everything on either side
 * of the join is the product's own code.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HostError, relayTransport, type DaemonLink, type Outcome, type RelayPipe } from '../src/index'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
const TARGET = process.env.CARGO_TARGET_DIR ?? join(REPO, 'target')
export const LINK = join(TARGET, 'debug', 'examples', 'icanhaz-link')

type Failure = { outcome: Outcome | 'unanswered'; message: string }
/** The link's failure as the SDK's error (as `eznote/src/lib/icanhaz.ts` maps it). */
const hostError = (failure: Failure) => (failure.outcome === 'unanswered' ? new HostError('refused', failure.message, { unanswered: true }) : new HostError(failure.outcome, failure.message))
type Reply = { id: number; ok?: unknown; err?: Failure }
type Event = { stream: number; bytes?: string; ended?: 'end' | 'error'; why?: string }
type Handlers = Parameters<RelayPipe['open']>[1]

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

export interface Relay {
    /** eznote at the daemon whose home was given. */
    link: DaemonLink
    /** Every grant asked for through the link, in order. */
    asked: string[]
    /** The link's process, as a window of eznote that started again:
     *  the same key, a new connection. */
    stop(): void
}

/** Start eznote's link for the daemon in `home`, its key kept in `keys`. */
export function startRelay(home: string, keys: string): Relay {
    if (!existsSync(LINK)) throw new Error(`${LINK} is not built: run src/scripts/check-icanhaz-sdk.sh, which builds it first`)
    mkdirSync(keys, { recursive: true })
    const env = { ...process.env }
    // The child reads nothing of the real user's daemon or model.
    delete env.ICANHAZ_ANTHROPIC_API_KEY
    delete env.ICANHAZ_DATA_DIR
    const child = spawn(LINK, [home, keys], { env, stdio: ['pipe', 'pipe', 'inherit'] })
    const waiting = new Map<number, (reply: Reply) => void>()
    const streams = new Map<number, Handlers>()
    let next = 1
    createInterface({ input: child.stdout! }).on('line', (line) => {
        const message = JSON.parse(line) as Reply | Event
        if ('stream' in message) {
            const on = streams.get(message.stream)
            if (!on) return
            if (message.bytes !== undefined) on.bytes(new Uint8Array(Buffer.from(message.bytes, 'hex')))
            if (message.ended) {
                streams.delete(message.stream)
                if (message.ended === 'end') on.end()
                else on.error(new Error(message.why ?? 'the stream was reset'))
            }
            return
        }
        waiting.get(message.id)?.(message)
        waiting.delete(message.id)
    })
    const request = <T>(op: string, args: Record<string, unknown> = {}, early?: (id: number) => void): Promise<T> =>
        new Promise((resolve, reject) => {
            const id = next++
            waiting.set(id, (reply) => (reply.err ? reject(hostError(reply.err)) : resolve(reply.ok as T)))
            early?.(id)
            child.stdin!.write(`${JSON.stringify({ id, op, ...args })}\n`)
        })

    const pipe: RelayPipe = {
        async open(first, on, options) {
            // The stream's bytes may come on the heels of its id: the
            // handlers are in place when the id is read.
            const id = await new Promise<number>((resolve, reject) => {
                const mine = next++
                waiting.set(mine, (reply) => {
                    if (reply.err) return reject(hostError(reply.err))
                    streams.set(reply.ok as number, on)
                    resolve(reply.ok as number)
                })
                child.stdin!.write(`${JSON.stringify({ id: mine, op: 'open', first: hex(first), end: options?.end === true })}\n`)
            })
            return {
                write: (data) => request<void>('write', { stream: id, data: hex(data) }),
                end: () => request<void>('end', { stream: id }),
                close: () => void request('close', { stream: id }).catch(() => {}),
            }
        },
    }

    const asked: string[] = []
    type Probe = { there: boolean; why: string; untrusted: boolean; fingerprint: string }
    let fingerprint = ''
    return {
        asked,
        link: {
            label: 'icanhaz on this computer',
            asker: 'eznote',
            proof: async () => (fingerprint ? `The key it shows for eznote should read ${fingerprint}` : undefined),
            async probe() {
                const found = await request<Probe>('probe')
                fingerprint = found.fingerprint
                return found.there ? { there: true } : { there: false, why: found.why, untrusted: found.untrusted }
            },
            async connect() {
                await request<void>('connect')
                return relayTransport(pipe)
            },
            grant(kind, reason, options) {
                asked.push(kind)
                return request<string>('grant', { kind: kind === 'files' && options?.readOnly ? 'files-read' : kind, reason, ...(options?.path === undefined ? {} : { path: options.path }) })
            },
            release: (token) => request<void>('release', { token }).catch(() => {}),
            within: (root, folder) => request<string | null>('within', { root, folder }),
        },
        stop: () => void child.kill(),
    }
}
