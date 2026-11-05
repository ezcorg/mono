// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The previews the host has fetched, kept so a link is fetched once a week
 * at most, whatever the editors, notes and sessions that show it.
 *
 * In memory, and, when the editor is over a vault and knows whose eyes it
 * serves (an identity), in one file of that identity's state:
 *
 *     .vault/state/<identity>/link-previews.json
 *     {"version":1,"previews":{"https://…":{"fetchedAt":"2026-10-27T07:00:00.000Z","preview":{"title":"…"}}}}
 *
 * One file rather than one per hashed URL: it is read once when the first
 * link wants a preview and written (debounced) after fetches, a vault that
 * syncs carries one small file instead of hundreds, and there is no hash to
 * agree on between hosts. A cap on its entries (the oldest go first) keeps it
 * small. Under the identity, beside its reactions, rather than shared: which
 * pages a person's notes made their machine fetch is theirs, and a shared
 * vault should not tell one reader what another opened.
 *
 * A preview is fresh for seven days; a page that had none is asked again
 * after a day. A fetch that failed (offline, a timeout) is no answer: it is
 * kept in memory only, as a backoff (a minute, doubling to an hour, or
 * until the browser is back online). A stale preview is still shown while
 * it is fetched again. One request per URL is in flight at a time, four at
 * most in all, and each is given eight seconds (its signal aborts then).
 * The key is the page (`previewKey`): `https://ogp.me/` and `https://ogp.me`
 * are one entry, one fetch.
 */
import { joinPath, type VfsInterface } from '@joinezco/storage'
import type { LinkPreviewData } from './parse'
import { previewKey } from './key'

/** How long a preview is fresh. */
export const PREVIEW_FRESH_MS = 7 * 24 * 60 * 60 * 1000
/** How long a page with no preview (or a failed fetch) is not asked again. */
export const PREVIEW_FAILED_MS = 24 * 60 * 60 * 1000
/** How long a fetch may take before its signal aborts. */
export const PREVIEW_TIMEOUT_MS = 8000
/** How long a URL whose fetch failed (offline, a timeout) is not asked
 *  again, at first; doubled on each failure up to the most. */
export const BACKOFF_FIRST_MS = 60 * 1000
const BACKOFF_MAX_MS = 60 * 60 * 1000
/** How many fetches run at once. */
const MAX_CONCURRENT = 4
/** How many previews the file keeps. */
const MAX_ENTRIES = 2000
/** How long after a fetch the file is written (fetches come in bursts as a
 *  note opens). */
const WRITE_DELAY_MS = 800

/** What the host fetches with: a page's preview, or null when it has none. */
export type LinkPreviewFetch = (url: string, signal: AbortSignal) => Promise<LinkPreviewData | null>

export interface CachedPreview {
    /** When it was fetched (ms since the epoch). */
    fetchedAt: number
    /** null: the page had no preview, or the fetch failed. */
    preview: LinkPreviewData | null
}

interface CacheFile {
    version: 1
    previews: Record<string, { fetchedAt: string; preview: LinkPreviewData | null }>
}

/** Where a cache is kept besides memory. */
export interface CacheStore {
    fs: VfsInterface
    /** The file, vault-relative. */
    path: string
}

/** The file for `identity` in the vault's state directory (`.vault` unless
 *  the vault keeps its state elsewhere). */
export function cachePath(identity: string, stateDir = '.vault'): string {
    return joinPath(stateDir, 'state', identity, 'link-previews.json')
}

export class LinkPreviewCache {
    private entries = new Map<string, CachedPreview>()
    private inFlight = new Map<string, Promise<LinkPreviewData | null>>()

    /** Fetches in flight (tests wait for none: testing.ts). */
    get pending(): number {
        return this.inFlight.size
    }
    /** The URLs asked of the host, in order (the last 200): the test
     *  surface's count of what a peer's typing made this editor fetch. */
    readonly asked: string[] = []
    private listeners = new Set<(url: string) => void>()
    private loaded: Promise<void> | null = null
    private writeTimer: ReturnType<typeof setTimeout> | null = null
    private writing: Promise<void> = Promise.resolve()
    /** What changed since the file was last written. */
    private dirty = new Set<string>()

    constructor(
        private readonly store: CacheStore | null,
        private readonly options: { timeout?: number; now?: () => number } = {},
    ) {}

    private now(): number {
        return this.options.now?.() ?? Date.now()
    }

    /** Read the file, once; the memory cache has nothing to read. */
    load(): Promise<void> {
        if (!this.loaded) {
            this.loaded = (async () => {
                if (!this.store) return
                for (const [url, entry] of await readFile(this.store)) {
                    const mine = this.entries.get(url)
                    if (!mine || mine.fetchedAt < entry.fetchedAt) this.entries.set(url, entry)
                }
                for (const url of this.entries.keys()) this.notify(url)
            })()
        }
        return this.loaded
    }

    /** What is known of `url` now, fresh or stale: what a card draws from. */
    peek(url: string): CachedPreview | undefined {
        return this.entries.get(previewKey(url))
    }

    /** Whether `url` should be fetched: its entry is missing or past its
     *  age, and it is not backing off after a failed fetch. */
    stale(url: string): boolean {
        const key = previewKey(url)
        if (this.backoff.has(key) && !this.retryable.has(key)) return false
        const entry = this.entries.get(key)
        if (!entry) return true
        return this.now() - entry.fetchedAt >= (entry.preview ? PREVIEW_FRESH_MS : PREVIEW_FAILED_MS)
    }

    /** Be told when `url`'s entry changes (a fetch landed, the file was read)
     *  or it may be fetched again (a backoff ended): given the cache's key
     *  (`previewKey`). */
    subscribe(listener: (url: string) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    private notify(url: string): void {
        for (const listener of this.listeners) listener(url)
    }

    /**
     * `url`'s preview: the cached one while it is fresh (or while a failed
     * fetch backs off), else fetched with `fetch`, joining a fetch already in
     * flight for it, and queued behind `MAX_CONCURRENT` others.
     *
     * Only an answer is kept: a preview for a week, a page's "none" (null)
     * for a day. A fetch that throws, aborts or outlasts the timeout is not
     * an answer (the machine may be offline): nothing is stored, a stale
     * preview stays, and the URL is not asked again for a minute, then two,
     * up to an hour, or until the browser says it is back online.
     */
    async request(url: string, fetch: LinkPreviewFetch): Promise<LinkPreviewData | null> {
        await this.load()
        const key = previewKey(url)
        if (!this.stale(key)) return this.entries.get(key)?.preview ?? null
        const running = this.inFlight.get(key)
        if (running) return running
        const hash = url.indexOf('#')
        const asWritten = hash < 0 ? url : url.slice(0, hash)
        this.asked.push(asWritten)
        if (this.asked.length > 200) this.asked.splice(0, this.asked.length - 200)
        const result = this.slot(() => this.fetchOnce(asWritten, fetch)).then((outcome) => {
            this.inFlight.delete(key)
            if (outcome.ok) {
                this.backoff.delete(key)
                this.retryable.delete(key)
                this.entries.set(key, { fetchedAt: this.now(), preview: outcome.preview })
                this.dirty.add(key)
                this.scheduleWrite()
            } else {
                this.backOff(key)
            }
            this.notify(key)
            return outcome.ok ? outcome.preview : (this.entries.get(key)?.preview ?? null)
        })
        this.inFlight.set(key, result)
        return result
    }

    /** One fetch, given `timeout` from when it starts (not from when it was
     *  queued). The race ends a fetcher that does not heed its signal. */
    private async fetchOnce(url: string, fetch: LinkPreviewFetch): Promise<{ ok: true; preview: LinkPreviewData | null } | { ok: false }> {
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        const timedOut = new Promise<{ ok: false }>((resolve) => {
            timer = setTimeout(() => {
                controller.abort(new DOMException('The link preview took too long', 'TimeoutError'))
                resolve({ ok: false })
            }, this.options.timeout ?? PREVIEW_TIMEOUT_MS)
        })
        const fetched = Promise.resolve()
            .then(() => fetch(url, controller.signal))
            .then(
                (value) => ({ ok: true as const, preview: sanitize(value) }),
                () => ({ ok: false as const }),
            )
        try {
            return await Promise.race([fetched, timedOut])
        } finally {
            clearTimeout(timer)
        }
    }

    // ── At most MAX_CONCURRENT fetches at once ────────────────────────────
    // A note of fifty own-line URLs is fifty requests, not fifty at once.
    // TODO: fetch only what is near the viewport.
    private running = 0
    private queue: (() => void)[] = []

    private async slot<T>(work: () => Promise<T>): Promise<T> {
        if (this.running >= MAX_CONCURRENT) await new Promise<void>((resolve) => this.queue.push(resolve))
        this.running++
        try {
            return await work()
        } finally {
            this.running--
            this.queue.shift()?.()
        }
    }

    // ── Backing off after failed fetches (memory only) ─────────────────────
    private backoff = new Map<string, { delay: number; timer?: ReturnType<typeof setTimeout> }>()
    private onlineHeard = false

    private backOff(key: string): void {
        const was = this.backoff.get(key)
        if (was) clearTimeout(was.timer)
        const delay = was ? Math.min(was.delay * 2, BACKOFF_MAX_MS) : BACKOFF_FIRST_MS
        const timer = setTimeout(() => {
            // Askable again (the delay is kept, to double on the next failure).
            this.backoff.set(key, { delay })
            this.retryable.add(key)
            this.notify(key)
        }, delay)
        this.retryable.delete(key)
        this.backoff.set(key, { delay, timer })
        this.listenForOnline()
    }

    /** Keys whose backoff has run out: still remembered for its delay, but
     *  fetchable. */
    private retryable = new Set<string>()

    private listenForOnline(): void {
        if (this.onlineHeard || typeof window === 'undefined') return
        this.onlineHeard = true
        window.addEventListener('online', () => {
            for (const [key, { timer }] of this.backoff) {
                clearTimeout(timer)
                this.notify(key)
            }
            this.backoff.clear()
            this.retryable.clear()
        })
    }

    private scheduleWrite(): void {
        if (!this.store || this.writeTimer) return
        this.writeTimer = setTimeout(() => {
            this.writeTimer = null
            void this.flush()
        }, WRITE_DELAY_MS)
    }

    /** Write what changed into the file now, merged with what the file holds
     *  (another editor, another window may have written meanwhile: the newer
     *  fetch of a URL wins). The read, merge and write are not locked
     *  against another process doing the same: one may overwrite the
     *  other's new entries, which costs those URLs a fetch again, no more. */
    flush(): Promise<void> {
        if (this.writeTimer) {
            clearTimeout(this.writeTimer)
            this.writeTimer = null
        }
        const store = this.store
        if (!store || !this.dirty.size) return this.writing
        const changed = [...this.dirty]
        this.dirty.clear()
        this.writing = this.writing.then(async () => {
            const merged = await readFile(store)
            for (const url of changed) {
                const entry = this.entries.get(url)
                const theirs = merged.get(url)
                if (entry && (!theirs || theirs.fetchedAt <= entry.fetchedAt)) merged.set(url, entry)
            }
            const kept = [...merged].sort((a, b) => b[1].fetchedAt - a[1].fetchedAt).slice(0, MAX_ENTRIES)
            const file: CacheFile = { version: 1, previews: {} }
            for (const [url, entry] of kept) file.previews[url] = { fetchedAt: new Date(entry.fetchedAt).toISOString(), preview: entry.preview }
            const folder = store.path.slice(0, store.path.lastIndexOf('/'))
            try {
                if (folder && !(await store.fs.exists(folder))) await store.fs.mkdir(folder, { recursive: true })
                await store.fs.writeFile(store.path, `${JSON.stringify(file, null, 1)}\n`)
            } catch (error) {
                console.warn('[LinkPreviews] The cache could not be written', error)
            }
        })
        return this.writing
    }
}

/** The file's entries; nothing when it is missing or unreadable (it is a
 *  cache: the worst is a fetch again). */
async function readFile(store: CacheStore): Promise<Map<string, CachedPreview>> {
    const out = new Map<string, CachedPreview>()
    let text: string
    try {
        if (!(await store.fs.exists(store.path))) return out
        text = await store.fs.readFile(store.path)
    } catch {
        return out
    }
    try {
        const file = JSON.parse(text) as Partial<CacheFile>
        for (const [url, entry] of Object.entries(file.previews ?? {})) {
            const at = Date.parse(entry?.fetchedAt ?? '')
            if (Number.isFinite(at)) out.set(previewKey(url), { fetchedAt: at, preview: sanitize(entry.preview) })
        }
    } catch {
        // A file cut short or edited by hand: start over.
    }
    return out
}

/** What a host returned, as the card may draw it: strings only, the image an
 *  `http(s)` URL (anything else, a `javascript:` or a vault path, dropped),
 *  null when nothing is left to show. */
export function sanitize(value: unknown): LinkPreviewData | null {
    if (!value || typeof value !== 'object') return null
    const v = value as Record<string, unknown>
    const text = (x: unknown, max: number) => (typeof x === 'string' && x.trim() ? x.replace(/\s+/g, ' ').trim().slice(0, max) : undefined)
    const out: LinkPreviewData = {}
    const title = text(v.title, 300)
    const description = text(v.description, 600)
    const siteName = text(v.siteName, 300)
    let image: string | undefined
    if (typeof v.image === 'string') {
        try {
            const url = new URL(v.image)
            if (url.protocol === 'http:' || url.protocol === 'https:') image = url.href
        } catch {
            /* not a URL: no image */
        }
    }
    if (title) out.title = title
    if (description) out.description = description
    if (image) out.image = image
    if (siteName) out.siteName = siteName
    return title || description ? out : null
}

/** The cache's key for `url` (`key.ts`: the fragment, a trailing slash,
 *  the scheme, the host's case and a default port folded away). */
export { previewKey } from './key'

// ==============================================================================
// One cache per place
// ==============================================================================

// Editors over the same vault file share its cache (the same object, so one
// fetch serves both, and their writes do not race); editors without a file
// share one per host interface, so two editors a host made with the same
// `linkPreview` fetch a URL once between them.
const byFile = new WeakMap<VfsInterface, Map<string, LinkPreviewCache>>()
const byHost = new WeakMap<object, LinkPreviewCache>()

export function cacheFor(host: object, store: CacheStore | null, options: { timeout?: number } = {}): LinkPreviewCache {
    if (store) {
        let files = byFile.get(store.fs)
        if (!files) byFile.set(store.fs, (files = new Map()))
        let cache = files.get(store.path)
        if (!cache) files.set(store.path, (cache = new LinkPreviewCache(store, options)))
        return cache
    }
    let cache = byHost.get(host)
    if (!cache) byHost.set(host, (cache = new LinkPreviewCache(null, options)))
    return cache
}
