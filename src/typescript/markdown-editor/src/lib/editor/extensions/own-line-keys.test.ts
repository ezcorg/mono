// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, afterEach } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { frames, getMarkdownContent, trackEditors, waitFor } from '../../../test/utils'
import type { EmbedProvider } from './embed-providers'

/**
 * The caret across a card under a URL on its own line (rich-embeds.ts's
 * keys), driven by real clicks and arrows, for both kinds of card: a link
 * preview's and a player's. Run in Chromium (the default config) and in
 * Firefox (`vitest.firefox.config.ts`): Firefox refused the focus to the
 * preview card's `<a>`, so ↓ and ↑ did nothing there.
 *
 * The rule, as for a group of code tabs: ↓ from the line above lands on
 * the URL's line, ↓ again enters the card, ↓ leaves it for the block
 * below; ↑ walks the same steps back.
 */
const { make } = trackEditors()

afterEach(() => vi.restoreAllMocks())

const SHIP = 'https://blog.example.com/posts/ship-it'
const PLAYER_URL = 'https://player.test/watch/abc'
const local: EmbedProvider = {
    name: 'Local',
    match: (url) => (url.hostname === 'player.test' ? { id: 'abc' } : null),
    src: () => '/src/test/fixtures/media/player.html',
    aspect: 16 / 9,
}
const host = { fetch: async () => ({ title: 'Ship it', description: 'How we release.', siteName: 'The Example Blog' }) }

const kinds = [
    { kind: 'a link preview', url: SHIP, options: { linkPreview: host }, target: '.ezco-mde-link-card-link' },
    { kind: 'a player', url: PLAYER_URL, options: { embeds: { providers: [local] } }, target: '.ezco-mde-player-card' },
] as const

/** Where the keyboard is: in the card, or the caret's paragraph and offset. */
function where(editor: { view: { dom: Element }; state: any }, container: HTMLElement, target: string): string {
    const active = document.activeElement
    if (active && active === container.querySelector(target)) return 'card'
    if (active !== editor.view.dom) return `elsewhere (${active?.tagName ?? 'none'})`
    const { $from } = editor.state.selection
    return `${$from.parent.textContent.slice(0, 10)}@${$from.parentOffset}`
}

describe('The caret across a card under a URL on its own line', () => {
    it.each(kinds)('with $kind: ↓ above → the URL’s line → the card → below, and ↑ back the same way', async ({ url, options, target }) => {
        const note = `The paragraph above.\n\n${url}\n\nThe paragraph below.`
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector(target), 3000)
        await frames(2)
        const [above, line, below] = [...editor.view.dom.querySelectorAll(':scope > p')] as HTMLElement[]
        // A real click towards the end of the paragraph above.
        const box = above.getBoundingClientRect()
        await userEvent.click(above, { position: { x: Math.min(box.width - 4, 120), y: box.height / 2 } })
        await frames(2)
        expect(where(editor, container, target)).toMatch(/^The paragr@/)

        const steps: string[] = []
        for (let i = 0; i < 3; i++) {
            await userEvent.keyboard('{ArrowDown}')
            steps.push(where(editor, container, target))
        }
        expect(steps[0]).toMatch(/^https:\/\/..@\d+$/)
        expect(steps.slice(1)).toEqual(['card', 'The paragr@0'])
        // The focus in the card is seen: the card's own box, under its line.
        await userEvent.keyboard('{ArrowUp}')
        expect(where(editor, container, target)).toBe('card')
        const card = container.querySelector<HTMLElement>(target)!
        expect(card.getBoundingClientRect().top).toBeGreaterThanOrEqual(line.querySelector('a')!.getBoundingClientRect().bottom - 1)
        expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(below.getBoundingClientRect().top + 1)
        await userEvent.keyboard('{ArrowUp}')
        expect(where(editor, container, target)).toBe(`${url.slice(0, 10)}@${url.length}`)
        await userEvent.keyboard('{ArrowUp}')
        expect(where(editor, container, target)).toMatch(/^The paragr@/)
        expect(editor.state.selection.$from.parent.textContent).toBe('The paragraph above.')

        // ↑ from the start of the paragraph below (a real click) enters it.
        await userEvent.click(below, { position: { x: 2, y: below.getBoundingClientRect().height / 2 } })
        await frames(2)
        expect(where(editor, container, target)).toBe('The paragr@0')
        await userEvent.keyboard('{ArrowUp}')
        expect(where(editor, container, target)).toBe('card')
        // Nothing of this is written.
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it.each([
        { kind: 'two players', first: PLAYER_URL, second: 'https://player.test/watch/def', options: { embeds: { providers: [local] } } },
        { kind: 'a preview card over a player', first: SHIP, second: PLAYER_URL, options: { linkPreview: host, embeds: { providers: [local] } } },
        { kind: 'a player over a preview card', first: PLAYER_URL, second: SHIP, options: { linkPreview: host, embeds: { providers: [local] } } },
    ])('stacked ($kind): ↑ from the lower URL’s line enters the upper card, not the upper URL’s line', async ({ first, second, options }) => {
        const note = `Above.\n\n${first}\n\n${second}\n\nBelow.`
        const { editor, container } = make(note, options)
        await waitFor(() => container.querySelectorAll('.ezco-mde-own-line-card').length === 2, 3000)
        await frames(2)
        const [upper, lower] = [...container.querySelectorAll<HTMLElement>('.ezco-mde-own-line-card')].map((c) => c.querySelector<HTMLElement>('[tabindex="0"]')!)
        const state = () => {
            const active = document.activeElement
            if (active === upper) return 'upper card'
            if (active === lower) return 'lower card'
            const { $from } = editor.state.selection
            return `${$from.parent.textContent === first ? 'upper line' : $from.parent.textContent === second ? 'lower line' : $from.parent.textContent}@${$from.parentOffset}`
        }
        // From the paragraph below (a real click at its start), ↑ walks it all.
        const below = [...editor.view.dom.querySelectorAll<HTMLElement>(':scope > p')].at(-1)!
        await userEvent.click(below, { position: { x: 2, y: below.getBoundingClientRect().height / 2 } })
        await frames(2)
        const steps: string[] = []
        for (let i = 0; i < 5; i++) {
            await userEvent.keyboard('{ArrowUp}')
            steps.push(state())
        }
        expect(steps.slice(0, 4)).toEqual(['lower card', `lower line@${second.length}`, 'upper card', `upper line@${first.length}`])
        expect(steps[4]).toMatch(/^Above\.@\d$/)
        // From the middle of the lower URL's text (a real click), ↑ too.
        await userEvent.click(lower.closest('p')!.querySelector('a')!)
        await frames(2)
        await userEvent.keyboard('{ArrowUp}')
        expect(state()).toBe('upper card')
        // And ↓ back down the same steps.
        const down: string[] = []
        for (let i = 0; i < 3; i++) {
            await userEvent.keyboard('{ArrowDown}')
            down.push(state())
        }
        expect(down).toEqual(['lower line@0', 'lower card', 'Below.@0'])
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it('Enter on a preview card follows its link (the card is a span playing one)', async () => {
        const open = vi.spyOn(window, 'open').mockImplementation(() => null)
        const { editor, container } = make(`Above.\n\n${SHIP}\n\nBelow.`, { linkPreview: host })
        await waitFor(() => !!container.querySelector('.ezco-mde-link-card-link'), 3000)
        await frames(2)
        const line = editor.view.dom.querySelectorAll(':scope > p')[1] as HTMLElement
        await userEvent.click(line.querySelector('a')!)
        await frames(2)
        await userEvent.keyboard('{ArrowDown}')
        const link = container.querySelector<HTMLElement>('.ezco-mde-link-card-link')!
        expect(document.activeElement).toBe(link)
        expect(link.getAttribute('role')).toBe('link')
        await userEvent.keyboard('{Enter}')
        expect(open).toHaveBeenCalledWith(SHIP, '_blank')
        // Nothing typed into the note.
        expect(getMarkdownContent(editor)).toBe(`Above.\n\n${SHIP}\n\nBelow.`)
    })

    it.each(kinds)('with $kind at the note’s ends: ↑ from the URL’s line at the top and ↓ out of the card at the bottom stay in the note', async ({ url, options, target }) => {
        const { editor, container } = make(url, options)
        await waitFor(() => !!container.querySelector(target), 3000)
        await frames(2)
        const line = editor.view.dom.querySelector<HTMLElement>(':scope > p')!
        await userEvent.click(line.querySelector('a')!)
        await frames(2)
        await userEvent.keyboard('{ArrowDown}')
        expect(where(editor, container, target)).toBe('card')
        await userEvent.keyboard('{ArrowDown}')
        expect(editor.view.hasFocus()).toBe(true)
        expect(editor.state.selection.$from.parent.textContent).toBe(url)
        await userEvent.keyboard('{ArrowUp}')
        expect(editor.view.hasFocus()).toBe(true)
        expect(getMarkdownContent(editor)).toBe(url)
    })
})
