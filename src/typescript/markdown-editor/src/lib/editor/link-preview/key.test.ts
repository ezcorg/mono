// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { previewKey, samePage } from './key'

/**
 * A preview's identity (`previewKey`): the spellings of one page are one
 * key, so a link whose target is edited from `https://ogp.me/` to
 * `https://ogp.me` keeps its card and is not fetched again (m3-links, 3).
 */
describe('previewKey', () => {
    const table: [string, string][] = [
        // A trailing slash, on the root and on a path.
        ['https://ogp.me/', 'https://ogp.me'],
        ['https://ogp.me', 'https://ogp.me'],
        ['https://ogp.me/docs/', 'https://ogp.me/docs'],
        // The fragment names a place in the page.
        ['https://ogp.me/#types', 'https://ogp.me'],
        ['https://ogp.me/docs/?a=1#x', 'https://ogp.me/docs?a=1'],
        // The host's and the scheme's case, a default port.
        ['HTTPS://OGP.ME/', 'https://ogp.me'],
        ['https://ogp.me:443/', 'https://ogp.me'],
        ['http://ogp.me:80/', 'https://ogp.me'],
        // http and https on one host: one site.
        ['http://ogp.me/', 'https://ogp.me'],
        // Userinfo (never part of the page): the host alone.
        ['https://user:pw@ogp.me/', 'https://ogp.me'],
        // Kept apart: the path's case, the query, www., another port.
        ['https://ogp.me/Docs', 'https://ogp.me/Docs'],
        ['https://ogp.me/?lang=fr', 'https://ogp.me?lang=fr'],
        ['https://www.ogp.me/', 'https://www.ogp.me'],
        ['https://ogp.me:8443/', 'https://ogp.me:8443'],
        // Not a web URL: itself, less its fragment.
        ['mailto:a@b.c', 'mailto:a@b.c'],
        ['not a url#x', 'not a url'],
    ]
    it.each(table)('%s → %s', (url, key) => {
        expect(previewKey(url)).toBe(key)
        // A key is its own key.
        expect(previewKey(previewKey(url))).toBe(previewKey(url))
    })

    it('samePage says whether two targets are one page', () => {
        expect(samePage('https://ogp.me/', 'https://ogp.me')).toBe(true)
        expect(samePage('https://ogp.me/', 'http://OGP.me/#x')).toBe(true)
        expect(samePage('https://ogp.me/', 'https://ogp.me/docs')).toBe(false)
        expect(samePage('https://ogp.me/', 'https://www.ogp.me/')).toBe(false)
    })
})
