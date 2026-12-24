// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The demo's link previews: a route on Vite's dev server,
 * `/__preview?url=…`, that fetches a page with Node's `fetch` and answers
 * with its preview as JSON (`null` when it has none), for the demo page's
 * `linkPreview` (src/App.tsx). A browser page cannot fetch other origins;
 * the dev server, on the same machine, can.
 *
 * The same posture as eznote's Rust command (src-tauri/src/link_preview):
 * `http(s)` only, no address on this machine or its network (each redirect
 * checked too, five at most), 8 seconds, the first 512 KB, `text/html`
 * only, a plain User-Agent, no cookies (Node's `fetch` keeps none), nothing
 * sent but the request for the page. Parsed by the editor's own scanner
 * (`src/lib/editor/link-preview/parse.ts`).
 */
import type { Plugin } from 'vite'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { decodeHtml, MAX_PAGE_BYTES, parseLinkPreview, type LinkPreviewData } from './src/lib/editor/link-preview/parse'

const USER_AGENT = 'ezco-link-preview/0.1 (+https://github.com/ezcorg/mono)'
const TIMEOUT_MS = 8000
const MAX_REDIRECTS = 5

/** Whether `address` (an IP) is this machine's or its network's: loopback,
 *  private, link-local, unique-local, unspecified, or IPv4-mapped one of those. */
export function isPrivateAddress(address: string): boolean {
    const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(address)
    if (v4) {
        const [a, b] = [Number(v4[1]), Number(v4[2])]
        return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
    }
    const v6 = address.toLowerCase()
    return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6)
}

/** As much of a `Response` as the route reads. */
export interface PreviewResponse {
    status: number
    ok: boolean
    headers: { get(name: string): string | null }
    body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> }; cancel(): Promise<void> } | null
}

/** What the route reaches the network through: Node's own, or a test's fakes. */
export interface PreviewNetwork {
    fetch: (url: string, init: { redirect: 'manual'; signal: AbortSignal; headers: Record<string, string> }) => Promise<PreviewResponse>
    /** Every address `host` resolves to. */
    lookup: (host: string) => Promise<string[]>
}

const nodeNetwork: PreviewNetwork = {
    fetch: (url, init) => fetch(url, init),
    lookup: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
}

/** Refuse a URL whose host is, or resolves to, a private address. (The
 *  lookup here and the one `fetch` makes are separate: a name that
 *  answers differently the second time is not caught. eznote's command
 *  checks the addresses it connects to; the demo's route is for a page on
 *  this machine.) */
async function checkHost(url: URL, network: PreviewNetwork): Promise<void> {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (host === 'localhost' || host.endsWith('.localhost')) throw new Error('a local address')
    const addresses = isIP(host) ? [host] : await network.lookup(host)
    if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error('a private address')
}

/** The page at `start`'s preview, or null. Throws for a URL it refuses. */
export async function fetchPreview(start: string, signal: AbortSignal, network: PreviewNetwork = nodeNetwork): Promise<LinkPreviewData | null> {
    let url = new URL(start)
    for (let hop = 0; ; hop++) {
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not an http(s) URL')
        await checkHost(url, network)
        const response = await network.fetch(url.href, {
            redirect: 'manual',
            signal,
            headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml;q=0.9' },
        })
        if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
            await response.body?.cancel()
            if (hop >= MAX_REDIRECTS) throw new Error('too many redirects')
            url = new URL(response.headers.get('location')!, url)
            continue
        }
        const type = response.headers.get('content-type') ?? ''
        if (!response.ok || !/^\s*(text\/html|application\/xhtml\+xml)\b/i.test(type)) {
            await response.body?.cancel()
            return null
        }
        // The first MAX_PAGE_BYTES of the body, then the connection is dropped.
        const chunks: Uint8Array[] = []
        let size = 0
        const reader = response.body!.getReader()
        while (size < MAX_PAGE_BYTES) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value) continue
            chunks.push(value)
            size += value.byteLength
        }
        await reader.cancel().catch(() => {})
        const bytes = new Uint8Array(Math.min(size, MAX_PAGE_BYTES))
        let at = 0
        for (const chunk of chunks) {
            const part = chunk.subarray(0, bytes.length - at)
            bytes.set(part, at)
            at += part.length
            if (at >= bytes.length) break
        }
        return parseLinkPreview(decodeHtml(bytes, type), url.href)
    }
}

// ------------------------------------------------------------------------------
// The harness's own preview target
// ------------------------------------------------------------------------------
//
// A scenario about a fetched preview once asked for https://ogp.me/, and on
// this machine the route's own fetch of it hit its 8 s timeout now and then
// (while curl answered in 0.1 s): the case was the network's, not the
// editor's. URLs under `PREVIEW_FIXTURE` (a name under example.com, which
// IANA keeps for documentation; `.com`, so the editor's link rules take it
// as any other) are answered from a page this server serves itself at a
// loopback URL, `/__preview-fixture/page` (title, description, image, site
// name), fetched and parsed as any page is; its image is served beside it.
// Only this server's own page is fetched on loopback: any other loopback
// or private URL is still refused.

/** The harness's preview target: a URL under it is the dev server's page. */
export const PREVIEW_FIXTURE = 'https://preview.example.com/'

/** The fixture page, its image at `own` (the dev server's origin). */
export function fixturePage(own: string): string {
    return [
        '<!doctype html><html lang="en"><head><meta charset="utf-8">',
        '<title>A page of the harness</title>',
        '<meta property="og:title" content="The harness’s own page">',
        '<meta property="og:description" content="A fixed page the dev server serves, so a preview case is the editor’s alone.">',
        `<meta property="og:image" content="${own}/__preview-fixture/card.svg">`,
        '<meta property="og:site_name" content="ezco harness">',
        '</head><body><p>Fixed content.</p></body></html>',
    ].join('\n')
}

const FIXTURE_IMAGE = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="126" viewBox="0 0 240 126"><rect width="240" height="126" fill="#5b7fb6"/><text x="120" y="70" font-size="20" text-anchor="middle" fill="#fff">harness</text></svg>'

/** The route's answer for the request path `path` (`?url=…`): the
 *  preview as JSON, or `null` for none, a refusal or a failure (logged).
 *  `own`, the dev server's origin, answers `PREVIEW_FIXTURE`'s URLs from
 *  its fixture page. A page that could not be fetched (a timeout, a
 *  refused address) is a 502, not a page without a preview: the editor
 *  keeps "none" for a day, and asks again after a failure. */
export async function previewRoute(path: string, network: PreviewNetwork, log: (line: string) => void = () => {}, own?: string): Promise<{ status: number; body: string }> {
    const target = new URL(path, 'http://localhost').searchParams.get('url') ?? ''
    if (own && target.startsWith(PREVIEW_FIXTURE)) {
        try {
            const response = await network.fetch(`${own}/__preview-fixture/page`, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': USER_AGENT } })
            const reader = response.body?.getReader()
            const chunks: Uint8Array[] = []
            for (;;) {
                const part = await reader?.read()
                if (!part || part.done) break
                if (part.value) chunks.push(part.value)
            }
            const html = Buffer.concat(chunks).toString('utf8')
            return { status: 200, body: JSON.stringify(parseLinkPreview(html, target)) }
        } catch (error) {
            log(`[link-preview] ${target} (the fixture): ${error instanceof Error ? error.message : String(error)}`)
            return { status: 502, body: 'null' }
        }
    }
    try {
        return { status: 200, body: JSON.stringify(await fetchPreview(target, AbortSignal.timeout(TIMEOUT_MS), network)) }
    } catch (error) {
        log(`[link-preview] ${target}: ${error instanceof Error ? error.message : String(error)}`)
        return { status: 502, body: 'null' }
    }
}

/** The dev server's `/__preview` route. */
export function linkPreviewServer(): Plugin {
    return {
        name: '@joinezco/link-preview',
        configureServer(server) {
            // The fixture: its page and its image (connect's `/__preview`
            // below does not take `/__preview-fixture`: a mount matches at
            // a path segment's end).
            // This server's own origin (its address, not the request's Host
            // header, which a page could name another machine with).
            const ownOrigin = () => {
                const address = server.httpServer?.address()
                const port = address && typeof address === 'object' ? address.port : 5173
                return `http://127.0.0.1:${port}`
            }
            server.middlewares.use('/__preview-fixture', (req, res) => {
                const own = ownOrigin()
                const image = (req.url ?? '').startsWith('/card.svg')
                res.setHeader('content-type', image ? 'image/svg+xml' : 'text/html; charset=utf-8')
                res.setHeader('cache-control', 'no-store')
                res.end(image ? FIXTURE_IMAGE : fixturePage(own))
            })
            server.middlewares.use('/__preview', (req, res) => {
                const own = ownOrigin()
                void previewRoute(req.url ?? '', nodeNetwork, (line) => server.config.logger.info(line), own).then(({ status, body }) => {
                    res.statusCode = status
                    res.setHeader('content-type', 'application/json')
                    res.setHeader('cache-control', 'no-store')
                    res.end(body)
                })
            })
        },
    }
}
