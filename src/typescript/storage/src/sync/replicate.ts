// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Keeping a log replicated: every connection a transport accepts or opens
 * is served, and synced when it opens and whenever the log changes.
 *
 * A change reaches the log by a write through it (`put`, `move`, `remove`),
 * by a replica's versions applied to it, or by the files changing under it:
 * the files are watched, and a changed path is looked at (`head`), which
 * records what changed as a version. A file the watch saw go is recorded as
 * deleted (`remove`) only once it has stayed gone for `confirmDelete`. Each
 * change schedules one exchange with every connected replica, gathered over
 * a short delay, never two at once with one replica (a change during an
 * exchange runs another after it). What a replica sent is applied here and
 * then offered to the others, which is how a version crosses replicas that
 * are not connected to each other; what was refused is never offered.
 *
 * There is no "while I was away": a replica learns of a version only from
 * a connected one that has it.
 */
import { isHidden, normalizePath } from '../path.js'
import type { VersionLog } from '../versions.js'
import { serveSync, type SyncOptions, type SyncReport, type SyncSession } from './protocol.js'
import type { Transport } from './transport.js'

export interface ReplicateOptions extends SyncOptions {
    /** Addresses to connect to at once (a share link's peers). One that does
     *  not answer is reported and skipped. */
    peers?: string[]
    /** Watch the files for changes made outside the log (default true). */
    watch?: boolean
    /** The transport channel (a share's id): connections are opened on it,
     *  and only its connections are accepted (default ''). */
    channel?: string
    /** Milliseconds a file the watch saw go must stay gone before its
     *  delete is recorded (default 500): an editor saving by delete then
     *  rename puts it back sooner, and no delete is recorded. */
    confirmDelete?: number
    /** Milliseconds to gather a burst of changes into one exchange (20). */
    delay?: number
    onSync?: (report: SyncReport, remote: string | undefined) => void
    onError?: (error: unknown, remote: string | undefined) => void
}

export interface Replication {
    /** Connect to another replica and sync with it. */
    connect(address: string): Promise<SyncSession>
    /** The replicas connected now. */
    readonly sessions: ReadonlySet<SyncSession>
    /** Sync with every connected replica now. */
    syncAll(): Promise<void>
    /** Resolves when no exchange is running or due. */
    idle(): Promise<void>
    /** Stop: close every connection (the transport stays open). */
    close(): void
}

export function replicate(log: VersionLog, transport: Transport, options: ReplicateOptions = {}): Replication {
    const delay = options.delay ?? 20
    const sessions = new Set<SyncSession>()
    const running = new Map<SyncSession, Promise<void>>()
    const again = new Set<SyncSession>()
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | null = null

    const fail = (error: unknown, session?: SyncSession) => options.onError?.(error, session?.remote)

    /** One exchange with `session`, or another after the one running. */
    const exchange = (session: SyncSession): Promise<void> => {
        const current = running.get(session)
        if (current) {
            again.add(session)
            return current
        }
        const run = (async () => {
            do {
                again.delete(session)
                if (!sessions.has(session)) return
                try {
                    // Not inside `onSync?.(…)`: an optional call skips its
                    // arguments when there is nothing to call.
                    const report = await session.sync()
                    options.onSync?.(report, session.remote)
                } catch (error) {
                    fail(error, session)
                }
            } while (again.has(session))
        })().finally(() => running.delete(session))
        running.set(session, run)
        return run
    }

    const schedule = () => {
        if (timer || stop.signal.aborted) return
        timer = setTimeout(() => {
            timer = null
            for (const session of sessions) void exchange(session)
        }, delay)
    }

    const add = (session: SyncSession) => {
        sessions.add(session)
        void session.done.then(() => sessions.delete(session))
        return session
    }

    const unsubscribe = log.subscribe(schedule)

    // Connections others open.
    void (async () => {
        try {
            for await (const connection of transport.accept(options.channel ?? '')) {
                if (stop.signal.aborted) {
                    connection.close?.()
                    break
                }
                add(serveSync(log, connection, options))
            }
        } catch (error) {
            fail(error)
        }
    })()

    // The files, for changes made outside the log.
    const confirming = new Map<string, ReturnType<typeof setTimeout>>()
    const confirmDelete = (path: string) => {
        if (confirming.has(path)) return
        confirming.set(
            path,
            setTimeout(async () => {
                confirming.delete(path)
                if (stop.signal.aborted || (await log.fs.exists(path).catch(() => true))) return
                await log.remove(path).catch((error) => fail(error))
            }, options.confirmDelete ?? 500),
        )
    }
    if (options.watch !== false) {
        void (async () => {
            try {
                for await (const event of log.fs.watch('/', { signal: stop.signal })) {
                    const path = normalizePath(event.filename)
                    if (!path || isHidden(path)) continue
                    if (options.paths && !options.paths.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p))) continue
                    if (options.scope && !options.scope(path)) continue
                    if (!(await log.fs.exists(path).catch(() => true))) {
                        confirmDelete(path)
                        continue
                    }
                    // A folder: nothing to record.
                    await log.head(path).catch(() => {})
                }
            } catch {
                // A store that cannot watch: changes reach the log by its writes.
            }
        })()
    }

    const replication: Replication = {
        sessions,
        async connect(address) {
            const connection = await transport.connect(address, options.channel ?? '')
            const session = add(serveSync(log, connection, options))
            await exchange(session)
            return session
        },
        async syncAll() {
            await Promise.all([...sessions].map(exchange))
        },
        async idle() {
            for (;;) {
                if (timer) await new Promise((resolve) => setTimeout(resolve, delay + 1))
                const pending = [...running.values()]
                if (!pending.length && !timer) return
                await Promise.allSettled(pending)
            }
        },
        close() {
            stop.abort()
            unsubscribe()
            for (const timer of confirming.values()) clearTimeout(timer)
            confirming.clear()
            if (timer) clearTimeout(timer)
            timer = null
            for (const session of sessions) session.close('replication stopped')
            sessions.clear()
        },
    }

    for (const address of options.peers ?? []) {
        replication.connect(address).catch((error) => fail(error))
    }
    return replication
}
