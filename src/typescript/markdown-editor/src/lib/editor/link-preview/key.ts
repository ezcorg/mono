// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What makes two link targets the same page, for a preview.
 *
 * A link whose target is edited from `https://ogp.me/` to `https://ogp.me`
 * is the same link to the same page: its card must follow it, not vanish and
 * be fetched again as a stranger's (m3-links, item 3). `previewKey` folds
 * the spellings that name one page into one key:
 *
 * - the fragment (`#…` names a place in the page, and is never sent);
 * - the case of the scheme and the host, and a default port (`:443`,
 *   `:80`), as the URL parser already reads them;
 * - a trailing slash on the path (`/docs/` and `/docs`; `/` and nothing);
 * - `http` and `https` on the same host and port: one site, one card;
 * - userinfo (`https://user:pw@host/`): the host alone is the page.
 *   The fetch still goes to the URL as written (`LinkPreviewCache.request`),
 *   so a site served over `http` alone is still reached.
 *
 * Kept apart: the path's case (servers differ), the query, `www.` (another
 * host), another port. Anything the URL parser refuses is its own key, less
 * its fragment.
 *
 * No imports: the embeds' seam (`rich-embeds.ts`) uses it too, and the link
 * preview imports the seam.
 */
export function previewKey(url: string): string {
    const hash = url.indexOf('#')
    const bare = hash < 0 ? url : url.slice(0, hash)
    let parsed: URL
    try {
        parsed = new URL(bare)
    } catch {
        return bare
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return bare
    const path = parsed.pathname.replace(/\/+$/, '')
    return `https://${parsed.host}${path}${parsed.search}`
}

/** Whether `a` and `b` name the same page for a preview (`previewKey`). */
export function samePage(a: string, b: string): boolean {
    return a === b || previewKey(a) === previewKey(b)
}
