// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { fixturePage, PREVIEW_FIXTURE, previewRoute, type PreviewNetwork, type PreviewResponse } from './link-preview-server'

/**
 * The demo's `/__preview` route over a fake network: pages and redirects
 * from a table, names resolved from another, every request recorded.
 */
function fakeNetwork(pages: Record<string, () => PreviewResponse>, names: Record<string, string[]> = {}) {
    const requests: { url: string; headers: Headers; redirect?: string }[] = []
    const network: PreviewNetwork = {
        lookup: async (host) => names[host] ?? ['93.184.216.34'],
        fetch: async (input, init) => {
            const url = input
            requests.push({ url, headers: new Headers(init.headers), redirect: init.redirect })
            const page = pages[url]
            return page ? page() : (new Response('missing', { status: 404 }) as unknown as PreviewResponse)
        },
    }
    return { network, requests }
}

const response = (body: string | null, init: ResponseInit) => new Response(body, init) as unknown as PreviewResponse
const html = (body: string, type = 'text/html; charset=utf-8') => () => response(body, { headers: { 'content-type': type } })
const route = (url: string, network: PreviewNetwork, log?: (line: string) => void) => previewRoute(`/?url=${encodeURIComponent(url)}`, network, log)

/** Told as a failure, so the editor asks again; never as "no preview". */
const FAILED = { status: 502, body: 'null' }

describe('the /__preview route', () => {
    it('answers the harness’s own target from the dev server’s loopback page, and only that loopback page', async () => {
        const own = 'http://127.0.0.1:5175'
        const { network, requests } = fakeNetwork({ [`${own}/__preview-fixture/page`]: html(fixturePage(own)) })
        const preview = JSON.parse((await previewRoute(`/?url=${encodeURIComponent(`${PREVIEW_FIXTURE}typed-1`)}`, network, undefined, own)).body)
        expect(preview).toEqual({ title: 'The harness’s own page', description: expect.stringContaining('fixed page'), image: `${own}/__preview-fixture/card.svg`, siteName: 'ezco harness' })
        expect(requests.map((r) => r.url)).toEqual([`${own}/__preview-fixture/page`])
        // The loopback page named directly is still refused.
        expect(await previewRoute(`/?url=${encodeURIComponent(`${own}/__preview-fixture/page`)}`, network, undefined, own)).toEqual(FAILED)
        expect(requests).toHaveLength(1)
    })

    it('answers with the page’s preview, asking with a plain User-Agent and handling redirects itself', async () => {
        const { network, requests } = fakeNetwork({
            'https://example.com/a': () => response(null, { status: 301, headers: { location: '/b' } }),
            'https://example.com/b': html('<title>B</title><meta property="og:image" content="/i.png">'),
        })
        expect(JSON.parse((await route('https://example.com/a', network)).body)).toEqual({ title: 'B', image: 'https://example.com/i.png' })
        expect(requests.map((r) => r.url)).toEqual(['https://example.com/a', 'https://example.com/b'])
        expect(requests[0].redirect).toBe('manual')
        expect(requests[0].headers.get('user-agent')).toMatch(/^ezco-link-preview\//)
        expect(requests[0].headers.get('cookie')).toBeNull()
    })

    it('answers null for a page that is not HTML, and for one without tags', async () => {
        const { network } = fakeNetwork({
            'https://example.com/pdf': html('%PDF', 'application/pdf'),
            'https://example.com/empty': html('<p>nothing</p>'),
        })
        expect(await route('https://example.com/pdf', network)).toEqual({ status: 200, body: 'null' })
        expect(await route('https://example.com/empty', network)).toEqual({ status: 200, body: 'null' })
    })

    it('refuses private addresses, by literal, by name and after a redirect, without fetching them', async () => {
        const lines: string[] = []
        const { network, requests } = fakeNetwork(
            { 'https://example.com/out': () => response(null, { status: 302, headers: { location: 'http://intranet.example/' } }) },
            { 'intranet.example': ['10.0.0.5'], 'rebind.example': ['93.184.216.34', '127.0.0.1'] },
        )
        for (const url of ['http://127.0.0.1:5178/', 'http://localhost/', 'http://[::1]/', 'http://rebind.example/', 'file:///etc/passwd']) {
            expect(await route(url, network, (l) => lines.push(l))).toEqual(FAILED)
        }
        expect(requests).toEqual([])
        expect(await route('https://example.com/out', network, (l) => lines.push(l))).toEqual(FAILED)
        expect(requests.map((r) => r.url)).toEqual(['https://example.com/out'])
        expect(lines.some((l) => l.includes('private address'))).toBe(true)
    })

    it('stops after five redirects', async () => {
        const pages: Record<string, () => PreviewResponse> = {}
        for (let i = 0; i < 10; i++) pages[`https://example.com/${i}`] = () => response(null, { status: 302, headers: { location: `/${i + 1}` } })
        const { network, requests } = fakeNetwork(pages)
        expect(await route('https://example.com/0', network)).toEqual(FAILED)
        expect(requests.length).toBe(6)
    })

    it('reads no more than 512 KB of a page', async () => {
        const big = '<title>Big</title>' + 'x'.repeat(2 * 1024 * 1024) + '<meta name="description" content="past the cap">'
        const { network } = fakeNetwork({ 'https://example.com/big': html(big) })
        expect(JSON.parse((await route('https://example.com/big', network)).body)).toEqual({ title: 'Big' })
    })
})
