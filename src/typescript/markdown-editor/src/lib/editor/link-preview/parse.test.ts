// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { decodeHtml, parseLinkPreview } from './parse'
import expected from './__fixtures__/expected.json'

/**
 * The meta scanner over the fixtures in `__fixtures__/`, each read as bytes
 * and decoded the way a host decodes a page (`decodeHtml`), against
 * `expected.json`. eznote's Rust port reads the same files and the same
 * expectations (a copy under its `src/link_preview/fixtures/`).
 */
const fixtures = import.meta.glob('./__fixtures__/*.htm', { query: '?url', import: 'default', eager: true }) as Record<string, string>

async function bytesOf(name: string): Promise<Uint8Array> {
    const url = fixtures[`./__fixtures__/${name}`]
    if (!url) throw new Error(`no fixture ${name}`)
    return new Uint8Array(await (await fetch(url)).arrayBuffer())
}

describe('parseLinkPreview over the fixtures', () => {
    for (const [name, { url, preview }] of Object.entries(expected as Record<string, { url: string; preview: unknown }>)) {
        it(name, async () => {
            const html = decodeHtml(await bytesOf(name), null)
            expect(parseLinkPreview(html, url)).toEqual(preview)
        })
    }

    it('every fixture has an expectation', () => {
        expect(Object.keys(fixtures).map((p) => p.slice('./__fixtures__/'.length)).sort()).toEqual(Object.keys(expected).sort())
    })
})

describe('decodeHtml', () => {
    const cafe = new Uint8Array([0x43, 0x61, 0x66, 0xe9]) // "Café" in latin1 / windows-1252

    it('takes the header’s charset over the page’s', () => {
        const page = new TextEncoder().encode('<meta charset="utf-8">')
        const bytes = new Uint8Array([...page, ...cafe])
        expect(decodeHtml(bytes, 'text/html; charset=ISO-8859-1').endsWith('Café')).toBe(true)
    })

    it('reads the http-equiv form', () => {
        const page = new TextEncoder().encode('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">')
        expect(decodeHtml(new Uint8Array([...page, ...cafe]), 'text/html').endsWith('Café')).toBe(true)
    })

    it('reads UTF-8 by default, and an unknown label as UTF-8', () => {
        const bytes = new TextEncoder().encode('Crème')
        expect(decodeHtml(bytes, null)).toBe('Crème')
        expect(decodeHtml(bytes, 'text/html; charset=x-no-such-thing')).toBe('Crème')
    })
})

describe('parseLinkPreview', () => {
    it('cuts a long description with an ellipsis', () => {
        const long = 'word '.repeat(400)
        const preview = parseLinkPreview(`<title>T</title><meta name="description" content="${long}">`, 'https://example.com/')
        expect(preview?.description?.length).toBe(600)
        expect(preview?.description?.endsWith('…')).toBe(true)
    })

    it('stops at the body', () => {
        expect(parseLinkPreview('<html><head></head><body><title>Late</title></body>', 'https://example.com/')).toBeNull()
    })

    it('finds a title in a page with no head element', () => {
        expect(parseLinkPreview('<title>Bare</title><p>text', 'https://example.com/')).toEqual({ title: 'Bare' })
    })

    it('takes the first <base href>, as HTML does', () => {
        const html = '<base href="https://one.example/a/"><base href="https://two.example/"><meta property="og:title" content="T"><meta property="og:image" content="i.png">'
        expect(parseLinkPreview(html, 'https://example.com/')?.image).toBe('https://one.example/a/i.png')
    })

    it('drops a tag cut off before its end', () => {
        expect(parseLinkPreview('<title>T</title><meta property="og:description" content="cut off her', 'https://example.com/')).toEqual({ title: 'T' })
        expect(parseLinkPreview('<title>T</title><meta property=og:description content=cut', 'https://example.com/')).toEqual({ title: 'T' })
    })

    it('does not take </header> for the end of the head', () => {
        expect(parseLinkPreview('<head><header></header><title>After</title></head>', 'https://example.com/')).toEqual({ title: 'After' })
    })

    it('scans a capped page of end tags quickly', () => {
        const html = '<html><head><title>Fast</title>' + '</a>'.repeat(128 * 1024)
        const started = performance.now()
        expect(parseLinkPreview(html, 'https://example.com/')).toEqual({ title: 'Fast' })
        expect(performance.now() - started).toBeLessThan(1000)
    })
})
