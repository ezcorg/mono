// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A page's preview, read from its HTML: the Open Graph tags (ogp.me), the
 * Twitter card's where Open Graph says nothing, and the page's own
 * `<title>` and `<meta name="description">` last.
 *
 * Shared by every host that fetches pages for the editor: the demo's dev
 * server runs it in Node, and eznote's Rust command is a port of it, tested
 * against the same fixtures (`__fixtures__/`, copied to
 * `src/apps/eznote/src-tauri/src/link_preview/fixtures/`). It is a scanner,
 * not an HTML parser: a preview needs a handful of tags from the head,
 * which a scan finds without a tree, a DOM, or a dependency. It skips what
 * could hide a fake tag (comments, `<script>`, `<style>`, `<template>`)
 * and stops at the body.
 */

/** What a card shows for a link. Every field is optional: a page may say
 *  only its title. */
export interface LinkPreviewData {
    title?: string
    description?: string
    /** An absolute `http(s)` URL. */
    image?: string
    siteName?: string
}

/** How much of a page a host reads, at most. A head is a few KB; a page that
 *  has not finished its head by half a megabyte has no preview worth the wait. */
export const MAX_PAGE_BYTES = 512 * 1024

/** How long a field may be, in characters: a card shows two lines at most. */
const MAX_TITLE = 300
const MAX_DESCRIPTION = 600

// ==============================================================================
// Decoding the bytes
// ==============================================================================

/**
 * The page's text from its bytes. The charset is the `Content-Type`
 * header's, else a byte-order mark's, else a `<meta charset>` (or its
 * `http-equiv` form) in the first 1024 bytes, else UTF-8: the order the HTML
 * standard's encoding sniffing takes, without its statistical guess.
 */
export function decodeHtml(bytes: Uint8Array, contentType?: string | null): string {
    const label = charsetOf(contentType ?? '') ?? bomCharset(bytes) ?? metaCharset(bytes) ?? 'utf-8'
    try {
        return new TextDecoder(label).decode(bytes)
    } catch {
        // An unknown label (TextDecoder throws a RangeError): read it as UTF-8.
        return new TextDecoder('utf-8').decode(bytes)
    }
}

function charsetOf(value: string): string | null {
    const m = /charset\s*=\s*["']?([\w.:-]+)/i.exec(value)
    return m ? m[1].toLowerCase() : null
}

function bomCharset(bytes: Uint8Array): string | null {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8'
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be'
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
    return null
}

function metaCharset(bytes: Uint8Array): string | null {
    // The prescan reads ASCII: every charset a page can declare in a meta
    // tag is ASCII-compatible there, so latin1 sees the tag as written.
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
    for (const tag of scanTags(head)) {
        if (tag.name !== 'meta') continue
        if (tag.attrs.charset) return tag.attrs.charset.trim().toLowerCase()
        if ((tag.attrs['http-equiv'] ?? '').toLowerCase() === 'content-type') {
            const cs = charsetOf(tag.attrs.content ?? '')
            if (cs) return cs
        }
    }
    return null
}

// ==============================================================================
// Scanning the head
// ==============================================================================

interface Tag {
    name: string
    attrs: Record<string, string>
    /** For `<title>`: the text up to `</title>`. */
    text?: string
}

/** Elements whose content is not markup: a `<meta>` written inside one (a
 *  script building a page, a template) is not the page's. */
const RAW_TEXT = new Set(['script', 'style', 'template', 'noscript', 'textarea'])

/**
 * The start tags of `html`, in order, up to the body: each with its name
 * (lower case) and its attributes (names lower case, values with their
 * character references decoded). A `<title>`'s text comes with it.
 */
function* scanTags(html: string): Generator<Tag> {
    let at = 0
    while (at < html.length) {
        const lt = html.indexOf('<', at)
        if (lt < 0) return
        if (html.startsWith('<!--', lt)) {
            const end = html.indexOf('-->', lt + 4)
            if (end < 0) return
            at = end + 3
            continue
        }
        // A doctype, a processing instruction, an end tag: nothing to read.
        if (html[lt + 1] === '!' || html[lt + 1] === '?' || html[lt + 1] === '/') {
            const end = html.indexOf('>', lt + 1)
            if (end < 0) return
            if (/^<\/head\b/i.test(html.slice(lt, lt + 7))) return
            at = end + 1
            continue
        }
        const nameMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(lt, lt + 64))
        if (!nameMatch) {
            at = lt + 1
            continue
        }
        const name = nameMatch[1].toLowerCase()
        if (name === 'body') return
        const read = readAttributes(html, lt + nameMatch[0].length)
        // A tag cut off (at the size cap) before its `>` is dropped, not
        // taken with what was read of it.
        if (!read) return
        const { attrs, end } = read
        at = end
        if (RAW_TEXT.has(name) || name === 'title') {
            const closer = new RegExp(`</${name}`, 'ig')
            closer.lastIndex = at
            const close = closer.exec(html)?.index ?? -1
            const text = close < 0 ? html.slice(at) : html.slice(at, close)
            if (name === 'title') yield { name, attrs, text: decodeEntities(text) }
            if (close < 0) return
            at = close
            continue
        }
        yield { name, attrs }
    }
}

/** The attributes after a tag's name, from `from` to the tag's `>`, and
 *  where the tag ends; null when the text ends before the `>`. */
function readAttributes(html: string, from: number): { attrs: Record<string, string>; end: number } | null {
    const attrs: Record<string, string> = {}
    let i = from
    const space = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '/'
    while (i < html.length) {
        while (space(html[i])) i++
        if (i >= html.length) break
        if (html[i] === '>') return { attrs, end: i + 1 }
        // The attribute's name: up to space, `=` or the tag's end.
        const start = i
        while (i < html.length && !space(html[i]) && html[i] !== '=' && html[i] !== '>') i++
        const name = html.slice(start, i).toLowerCase()
        while (html[i] === ' ' || html[i] === '\t' || html[i] === '\n' || html[i] === '\r') i++
        let value = ''
        if (html[i] === '=') {
            i++
            while (html[i] === ' ' || html[i] === '\t' || html[i] === '\n' || html[i] === '\r') i++
            const quote = html[i]
            if (quote === '"' || quote === "'") {
                const close = html.indexOf(quote, i + 1)
                const stop = close < 0 ? html.length : close
                value = html.slice(i + 1, stop)
                i = stop + 1
            } else {
                const s = i
                while (i < html.length && !/[\s>]/.test(html[i])) i++
                value = html.slice(s, i)
            }
        }
        // The first of a repeated attribute counts, as in HTML.
        if (name && !(name in attrs)) attrs[name] = decodeEntities(value)
    }
    return null
}

const NAMED: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™',
}

/** Numeric character references and the named ones a title is likely to
 *  hold; any other `&name;` stays as written. */
function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, ref: string) => {
        if (ref[0] === '#') {
            const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
            return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '�'
        }
        return NAMED[ref.toLowerCase()] ?? whole
    })
}

// ==============================================================================
// Choosing the fields
// ==============================================================================

/** Runs of white space as one space, the ends trimmed, cut to `max`
 *  characters (an ellipsis where it was cut). */
function clean(text: string | undefined, max: number): string | undefined {
    const out = text?.replace(/\s+/g, ' ').trim()
    if (!out) return undefined
    const chars = [...out]
    return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : out
}

/** `href` against the page, when it is an `http(s)` URL then. */
function absolute(href: string | undefined, base: string): string | undefined {
    const value = href?.trim()
    if (!value) return undefined
    try {
        const url = new URL(value, base)
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
    } catch {
        return undefined
    }
}

/**
 * The preview of the page at `pageUrl` whose HTML is `html`, or null when it
 * says nothing a card could show (no title and no description).
 *
 * Each field is the first of: the Open Graph tag, the Twitter card's, the
 * page's own (`<title>`, `<meta name="description">`); a site has no name
 * but its Open Graph one (the card writes the host instead). Open Graph is
 * read from `property` or `name` (pages write both). The Twitter card is
 * tried before the page's own tags: a card's title is written for a card,
 * where a `<title>` carries the site's suffix (` | Site`) for a tab.
 */
export function parseLinkPreview(html: string, pageUrl: string): LinkPreviewData | null {
    const meta = new Map<string, string>()
    let title: string | undefined
    let base = pageUrl
    let baseSeen = false
    for (const tag of scanTags(html)) {
        if (tag.name === 'title' && title === undefined) title = tag.text
        // The first `<base href>` is the document's base, as in HTML.
        else if (tag.name === 'base' && tag.attrs.href && !baseSeen) {
            baseSeen = true
            base = absolute(tag.attrs.href, pageUrl) ?? base
        }
        else if (tag.name === 'meta') {
            const key = (tag.attrs.property ?? tag.attrs.name ?? '').trim().toLowerCase()
            const content = tag.attrs.content
            // The first of a repeated tag wins (several `og:image`s: the first is the main one).
            if (key && content !== undefined && !meta.has(key)) meta.set(key, content)
        }
    }
    const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v !== undefined && v.trim() !== '')
    const preview: LinkPreviewData = {}
    const t = clean(first('og:title', 'twitter:title') ?? title, MAX_TITLE)
    const d = clean(first('og:description', 'twitter:description', 'description'), MAX_DESCRIPTION)
    const image = absolute(first('og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src'), base)
    const siteName = clean(first('og:site_name'), MAX_TITLE)
    if (t) preview.title = t
    if (d) preview.description = d
    if (image) preview.image = image
    if (siteName) preview.siteName = siteName
    return preview.title || preview.description ? preview : null
}
