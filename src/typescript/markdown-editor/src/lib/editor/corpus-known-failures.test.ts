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

describe('Known round-trip failures', () => {
    // The worst: the alignment is meaning, and it is gone (table.ts writes
    // every separator cell as `---`, though cells carry `align`).
    it.fails('a table\'s alignment row keeps its colons', () => {
        const text = '| Left | Centre | Right |\n| :--- | :---: | ---: |\n| a | b | c |'
        expect(roundTrip(text)).toBe(text)
    })

    // codeblock.ts defaults `language` to 'markdown', so a fence with no
    // info string is written as ```` ```markdown ````.
    it.fails('a fence with no info string stays without one', () => {
        const text = '```\nplain\n```'
        expect(roundTrip(text)).toBe(text)
    })

    it.fails('a table\'s cell padding is kept', () => {
        const text = '| Header 1 | Header 2 |\n|----------|----------|\n| Cell 1   | Cell 2   |'
        expect(roundTrip(text)).toBe(text)
    })

    // paragraph.ts writes an extra blank line as U+00A0; the README says `&nbsp;`.
    it.fails('`&nbsp;` for a blank line is written as it was', () => {
        const text = 'One.\n\n&nbsp;\n\nTwo.'
        expect(roundTrip(text)).toBe(text)
    })

    // Was written back as an autolink `<…>`; round-trips since the embeds
    // work (afe1e9c) writes a link whose text is its address as it was.
    it('a bare URL stays bare', () => {
        const text = 'See https://example.com/plain.'
        expect(roundTrip(text)).toBe(text)
    })

    it.fails('two adjacent lists of different markers keep one blank line between', () => {
        const text = '* A star\n\n- A dash'
        expect(roundTrip(text)).toBe(text)
    })

    it.fails('two adjacent task lists of different markers keep one blank line between', () => {
        const text = '- [ ] A dash task\n\n* [ ] A star task'
        expect(roundTrip(text)).toBe(text)
    })

    // The divider is written `---` whatever it was typed as.
    it.fails('a `***` divider stays `***`', () => {
        const text = 'Above.\n\n***\n\nBelow.'
        expect(roundTrip(text)).toBe(text)
    })

    // The serializer separates a quote's paragraph and a nested quote with a `>` line.
    it.fails('a nested quote right after a line stays without a blank `>` line', () => {
        const text = '> Outer\n> > Inner, nested.'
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
})
