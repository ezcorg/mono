// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { getMarkdownContent, trackEditors } from '../../test/utils'

/**
 * Documents the editor does not write back as it read them: the forms the
 * live-mode corpus (`src/test/fixtures/corpus`) had to avoid, each kept
 * here as an expected failure so the bug stays visible and its fix shows
 * (an `it.fails` that starts passing fails the suite). Causes, where known,
 * are in SESSION.md. Not fixed in the bake-off's stream on purpose.
 */

const { make } = trackEditors()
const roundTrip = (text: string) => getMarkdownContent(make(text).editor)

const files = import.meta.glob('../../test/fixtures/corpus/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const corpus = Object.entries(files).map(([path, text]): [string, string] => [path.slice(path.lastIndexOf('/') + 1, -3), text])

// The corpus in the editor alone (the bake-off's own round trip runs it
// with the live schema): every document back as written. The final newline
// is the file's (`filesystem.ts` keeps it), which the editor never writes:
// allowed here until it does (see the `it.fails` below).
describe('The corpus', () => {
    it.each(corpus)('%s round-trips', (_name, text) => {
        expect(roundTrip(text)).toBe(text.replace(/\n$/, ''))
    })
})

describe('A fence’s info string', () => {
    it('keeps the words after the language, the file or the terminal', () => {
        for (const info of ['ts title="a b"', 'src/a.ts x', 'terminal zsh', 'js {1,3} showLineNumbers']) {
            const text = `\`\`\`${info}\nlet a = 1\n\`\`\``
            expect(roundTrip(text), info).toBe(text)
        }
    })
})

describe('Known round-trip failures', () => {
    // Was written back as an autolink `<…>`; round-trips since the embeds
    // work (afe1e9c) writes a link whose text is its address as it was.
    it('a bare URL stays bare', () => {
        const text = 'See https://example.com/plain.'
        expect(roundTrip(text)).toBe(text)
    })

    it.fails('a leading blank line is kept', () => {
        const text = '\n# Title'
        expect(roundTrip(text)).toBe(text)
    })

    it.fails('an empty numbered item stays empty', () => {
        const text = '1. One\n2. '
        expect(roundTrip(text)).toBe(text)
    })

    // The serializer writes nothing after the last block; the persistence
    // layer puts a file's final newlines back (filesystem.ts), so a note on
    // disk keeps them, but `getMarkdown` does not have them.
    it.fails('a final newline is kept', () => {
        const text = 'Para.\n'
        expect(roundTrip(text)).toBe(text)
    })

    // Every fence is written with backticks.
    it.fails('a `~~~` fence stays one', () => {
        const text = '~~~\ncode\n~~~'
        expect(roundTrip(text)).toBe(text)
    })

    // markdown-it drops the cells past the header's count, so they are gone
    // before the editor sees the table.
    it.fails('a row with more cells than the header keeps them', () => {
        const text = '| a |\n| --- |\n| x | y |'
        expect(roundTrip(text)).toBe(text)
    })
})
