// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, afterEach } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { frames, getMarkdownContent, tick, trackEditors, waitFor } from '../../../test/utils'
import type { EmbedProvider } from './embed-providers'

/**
 * An embed as a block the keys select and remove, and a player removed by
 * its × (m3-links, items 4 and 6), with real clicks and keys, in Chromium
 * and Firefox. The maintainer: "moving the cursor to a YouTube embed …
 * always moved beyond the embed itself in either direction, couldn't
 * easily delete the embed", and "no way to remove the inserted player".
 *
 * Decided: an embed is selected by every arrow from the blocks beside it
 * (an own-line card by the focus, `![](url)` as a node); Backspace or
 * Delete then removes its whole paragraph (the URL line and its player),
 * as a selected code block goes; the card's × removes only the player and
 * keeps the link, marked `{.nopreview}`.
 */
const { make } = trackEditors({
    also: () => document.querySelectorAll('.ezco-mde-link-popover').forEach((c) => c.closest('[data-tippy-root]')?.remove()),
})
afterEach(() => vi.restoreAllMocks())

const PLAYER_URL = 'https://player.test/watch/abc'
const local: EmbedProvider = {
    name: 'Local',
    match: (url) => (url.hostname === 'player.test' ? { id: url.pathname.split('/').pop() ?? 'abc' } : null),
    src: () => '/src/test/fixtures/media/player.html',
    aspect: 16 / 9,
}
const options = { embeds: { providers: [local] } }

const paragraphs = (editor: { view: { dom: Element } }) => [...editor.view.dom.querySelectorAll<HTMLElement>(':scope > p')]

/** Where the keyboard is: the card (focused), a node selected, or the
 *  caret's paragraph and offset. */
function where(editor: { view: { dom: Element }; state: any }): string {
    const active = document.activeElement as HTMLElement | null
    if (active?.classList.contains('ezco-mde-player-card')) return 'card'
    if (active !== editor.view.dom) return `elsewhere (${active?.tagName ?? 'none'})`
    const { selection } = editor.state
    if (selection.node) return `selected ${selection.node.type.name}`
    const { $from } = selection
    return `${$from.parent.textContent.slice(0, 6)}@${$from.parentOffset}`
}

async function clickAt(el: HTMLElement, side: 'start' | 'end') {
    const box = el.getBoundingClientRect()
    await userEvent.click(el, { position: { x: side === 'start' ? 2 : Math.min(box.width - 2, 60), y: Math.min(box.height / 2, 12) } })
    await frames(2)
    await userEvent.keyboard(side === 'start' ? '{Home}' : '{End}')
}

describe('An own-line player as a block', () => {
    const note = `Above.\n\n${PLAYER_URL}\n\nBelow.`

    it('→ at the URL’s end selects the card, → again the block below; ← walks back', async () => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await clickAt(paragraphs(editor)[1].querySelector('a')!, 'end')
        expect(where(editor)).toBe(`https:@${PLAYER_URL.length}`)
        const steps: string[] = []
        for (const key of ['{ArrowRight}', '{ArrowRight}', '{ArrowLeft}', '{ArrowLeft}']) {
            await userEvent.keyboard(key)
            steps.push(where(editor))
        }
        expect(steps).toEqual(['card', 'Below.@0', 'card', `https:@${PLAYER_URL.length}`])
        // The card shows as selected: the accent outline.
        await userEvent.keyboard('{ArrowRight}')
        expect(getComputedStyle(document.activeElement!).outlineStyle).toBe('solid')
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it.each(['{Backspace}', '{Delete}'])('%s on the selected card removes the URL’s line with its player; the undo brings it back', async (key) => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await clickAt(paragraphs(editor)[0], 'end')
        await userEvent.keyboard('{ArrowDown}')
        expect(where(editor)).toMatch(/^https:@/)
        await userEvent.keyboard('{ArrowDown}')
        expect(where(editor)).toBe('card')
        await userEvent.keyboard(key)
        await frames(2)
        expect(getMarkdownContent(editor)).toBe('Above.\n\nBelow.')
        expect(where(editor)).toBe('Below.@0')
        expect(container.querySelector('.ezco-mde-player')).toBeNull()
        await userEvent.keyboard('{Control>}z{/Control}')
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it.each(['cut', 'copy'] as const)('%s (Ctrl+X, Ctrl+C) on the card reached by ↓ puts its block on the clipboard as Markdown; Ctrl+V brings it back whole', async (how) => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await clickAt(paragraphs(editor)[0], 'end')
        await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard('{ArrowDown}')
        expect(where(editor)).toBe('card')
        await userEvent.keyboard(how === 'cut' ? '{Control>}x{/Control}' : '{Control>}c{/Control}')
        // Cut: the URL's line goes with its player (Firefox writes the
        // clipboard after the key, so the block goes a moment later).
        if (how === 'cut') await waitFor(() => getMarkdownContent(editor) === 'Above.\n\nBelow.', 3000)
        else expect(getMarkdownContent(editor)).toBe(note)
        // (The clipboard is not read here: Chromium denies the test page
        // `readText`. The paste below reads it as the note does.)
        // Pasted after "Below.": the block whole, its player drawn.
        await clickAt(paragraphs(editor).at(-1)!, 'end')
        await userEvent.keyboard('{Enter}')
        await userEvent.keyboard('{Control>}v{/Control}')
        const want = how === 'cut' ? `Above.\n\nBelow.\n\n${PLAYER_URL}` : `${note}\n\n${PLAYER_URL}`
        await waitFor(() => getMarkdownContent(editor).trim() === want, 3000).catch(() => {
            throw new Error(JSON.stringify(getMarkdownContent(editor)))
        })
        await waitFor(() => container.querySelectorAll('.ezco-mde-player-card').length === (how === 'cut' ? 1 : 2), 3000)
    })

    it('a letter typed on the selected card replaces the embed, as on a selected image', async () => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await clickAt(paragraphs(editor)[0], 'end')
        await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard('{ArrowDown}')
        expect(where(editor)).toBe('card')
        await userEvent.keyboard('x')
        await userEvent.keyboard('y')
        await frames(2)
        expect(getMarkdownContent(editor)).toBe('Above.\n\nxy\n\nBelow.')
        expect(container.querySelector('.ezco-mde-player')).toBeNull()
    })

    it('Backspace at the start of the block below selects the card rather than join the lines (two URL lines once became one)', async () => {
        const two = `${PLAYER_URL}\n\nhttps://player.test/watch/def`
        const { editor, container } = make(two, options)
        await waitFor(() => container.querySelectorAll('.ezco-mde-player-card').length === 2, 3000)
        await clickAt(paragraphs(editor)[1].querySelector('a')!, 'start')
        expect(where(editor)).toBe('https:@0')
        await userEvent.keyboard('{Backspace}')
        expect(where(editor)).toBe('card')
        expect(document.activeElement).toBe(container.querySelectorAll('.ezco-mde-player-card')[0])
        expect(getMarkdownContent(editor)).toBe(two)
        await userEvent.keyboard('{Backspace}')
        await frames(2)
        expect(getMarkdownContent(editor)).toBe('https://player.test/watch/def')
    })
})

describe('An embed in a list item', () => {
    it.each([
        { note: `- item one\n- ${PLAYER_URL}\n- item three`, after: '- item one\n- item three', kind: 'the item goes, no empty bullet' },
        { note: `Above.\n\n- ${PLAYER_URL}\n\nBelow.`, after: 'Above.\n\nBelow.', kind: 'a list of that one item goes' },
    ])('Delete on its selected card: $kind; the undo brings it back byte for byte', async ({ note, after }) => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        // The caret at the URL's end (a real click), the link's popover put away.
        await clickAt(container.querySelector<HTMLElement>(`.ezco-mde-body a[href="${PLAYER_URL}"]`)!, 'end')
        await userEvent.keyboard('{Escape}')
        await frames(2)
        expect(where(editor)).toBe(`https:@${PLAYER_URL.length}`)
        await userEvent.keyboard('{ArrowDown}')
        expect(where(editor)).toBe('card')
        await userEvent.keyboard('{Delete}')
        await frames(2)
        expect(getMarkdownContent(editor)).toBe(after)
        await userEvent.keyboard('{Control>}z{/Control}')
        await waitFor(() => getMarkdownContent(editor) === note, 3000)
    })
})

describe('An explicit embed, `![title](url)`, alone in its paragraph', () => {
    const note = `Above.\n\n![A clip](${PLAYER_URL})\n\nBelow.`

    it('↓ and ↑ select it as a node (outlined), and leave it for the blocks beside; → and ← too', async () => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await clickAt(paragraphs(editor)[0], 'end')
        const steps: string[] = []
        for (const key of ['{ArrowDown}', '{ArrowDown}', '{ArrowUp}', '{ArrowUp}', '{ArrowRight}', '{ArrowRight}', '{ArrowLeft}', '{ArrowLeft}']) {
            await userEvent.keyboard(key)
            steps.push(where(editor))
        }
        expect(steps.map((s) => s.replace(/@\d+$/, '@n'))).toEqual(['selected image', 'Below.@n', 'selected image', 'Above.@n', 'selected image', 'Below.@n', 'selected image', 'Above.@n'])
        await userEvent.keyboard('{ArrowDown}')
        const card = container.querySelector<HTMLElement>('.ezco-mde-player-card')!
        expect(getComputedStyle(card).outlineStyle).toBe('solid')
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it('Delete on it removes its paragraph; Backspace at the start of the block below selects it, a second removes it', async () => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await clickAt(paragraphs(editor)[0], 'end')
        await userEvent.keyboard('{ArrowDown}{Delete}')
        await frames(2)
        expect(getMarkdownContent(editor)).toBe('Above.\n\nBelow.')
        await userEvent.keyboard('{Control>}z{/Control}')
        await waitFor(() => getMarkdownContent(editor) === note, 3000)
        await clickAt(paragraphs(editor)[2], 'start')
        await userEvent.keyboard('{Backspace}')
        expect(where(editor)).toBe('selected image')
        await userEvent.keyboard('{Backspace}')
        await frames(2)
        expect(getMarkdownContent(editor)).toBe('Above.\n\nBelow.')
    })
})

describe('Removing an own-line player, the link kept', () => {
    const note = `Above.\n\n${PLAYER_URL}\n\nBelow.`

    it('the card’s × removes the player and writes `[url]{.nopreview}`, which a note read again keeps; the popover’s “Show player” puts it back', async () => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        const player = container.querySelector<HTMLElement>('.ezco-mde-player')!
        await userEvent.hover(player)
        const x = player.querySelector<HTMLElement>('.ezco-mde-player-remove')!
        expect(x.getAttribute('aria-label')).toBe('Remove the player (the link stays)')
        expect(getComputedStyle(x).opacity).toBe('1')
        await userEvent.click(x)
        await waitFor(() => !container.querySelector('.ezco-mde-player'), 3000)
        const plain = `Above.\n\n[${PLAYER_URL}]{.nopreview}\n\nBelow.`
        expect(getMarkdownContent(editor)).toBe(plain)
        expect(container.querySelector(`.ezco-mde-body a[href="${PLAYER_URL}"]`)).not.toBeNull()

        // Read again (another load of the note): still no player.
        const again = make(plain, options)
        await tick(300)
        expect(again.container.querySelector('.ezco-mde-player')).toBeNull()
        expect(getMarkdownContent(again.editor)).toBe(plain)
        again.editor.destroy()

        // The popover on the link: "Show player".
        await userEvent.click(container.querySelector<HTMLElement>(`.ezco-mde-body a[href="${PLAYER_URL}"]`)!)
        await waitFor(() => !!document.querySelector('.ezco-mde-link-popover-action'), 3000)
        const show = document.querySelector<HTMLElement>('.ezco-mde-link-popover-action')
        // An icon on the input's line (mission 4), its title saying what it does.
        expect(show!.textContent).toBe('')
        expect(show!.querySelector('svg')).not.toBeNull()
        expect(show!.getAttribute('aria-label')).toMatch(/player in the note again/)
        const input = document.querySelector('.ezco-mde-link-popover-input')!.getBoundingClientRect()
        const at = show!.getBoundingClientRect()
        expect(Math.abs((at.top + at.bottom) / 2 - (input.top + input.bottom) / 2)).toBeLessThanOrEqual(2)
        await userEvent.click(show!)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it('the × is reached by Tab from the focused card, and Enter on it removes the player, the link kept', async () => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await clickAt(paragraphs(editor)[0], 'end')
        await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard('{ArrowDown}')
        expect(where(editor)).toBe('card')
        await userEvent.keyboard('{Tab}')
        const x = container.querySelector<HTMLElement>('.ezco-mde-player-remove')!
        expect(document.activeElement).toBe(x)
        expect(getComputedStyle(x).opacity).toBe('1')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !container.querySelector('.ezco-mde-player'), 3000)
        expect(getMarkdownContent(editor)).toBe(`Above.\n\n[${PLAYER_URL}]{.nopreview}\n\nBelow.`)
        expect(editor.view.hasFocus()).toBe(true)
    })

    it('a loaded player has no bar: its × stands at the frame’s corner, Tab reaches it, Enter marks the link plain; Escape puts the card back', async () => {
        const { editor, container } = make(note, options)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-player-card')!)
        await waitFor(() => !!container.querySelector('.ezco-mde-player-frame'), 3000)
        const player = container.querySelector<HTMLElement>('.ezco-mde-player')!
        const frame = container.querySelector<HTMLIFrameElement>('.ezco-mde-player-frame')!
        expect(container.querySelector('.ezco-mde-player-bar')).toBeNull()
        expect(player.querySelectorAll('button').length).toBe(1)
        // The frame keeps its shape (16:9 of the column's width).
        const box = frame.getBoundingClientRect()
        expect(box.width / box.height).toBeCloseTo(16 / 9, 1)
        // The × half out of the frame's top-right corner: its centre on
        // the frame's edge, never over the frame's middle.
        const x = player.querySelector<HTMLElement>('.ezco-mde-player-remove')!
        const xr = x.getBoundingClientRect()
        expect(Math.abs(xr.top + xr.height / 2 - box.top)).toBeLessThanOrEqual(2)
        expect(Math.abs(xr.left + xr.width / 2 - box.right)).toBeLessThanOrEqual(2)
        // The loaded player holds the focus; Escape gives the card back.
        expect(document.activeElement).toBe(player)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !container.querySelector('.ezco-mde-player-frame'), 3000)
        expect(document.activeElement).toBe(container.querySelector('.ezco-mde-player-card'))
        // Loaded again: Tab from the player to the ×, Enter.
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!container.querySelector('.ezco-mde-player-frame'), 3000)
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(container.querySelector('.ezco-mde-player-remove'))
        expect(getComputedStyle(document.activeElement!).opacity).toBe('1')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !container.querySelector('.ezco-mde-player'), 3000)
        expect(getMarkdownContent(editor)).toBe(`Above.\n\n[${PLAYER_URL}]{.nopreview}\n\nBelow.`)
    })

    it('round-trips a provider URL marked plain, byte for byte, in its forms', async () => {
        for (const text of [`[${PLAYER_URL}]{.nopreview}`, `Text.\n\n[${PLAYER_URL}]{.nopreview}\n\nMore.`, `[${PLAYER_URL}]{#id .nopreview}`]) {
            const { editor, container } = make(text, options)
            await tick(50)
            expect(getMarkdownContent(editor)).toBe(text)
            expect(container.querySelector('.ezco-mde-player')).toBeNull()
        }
    })
})

describe('A player the page would block', () => {
    const remote: EmbedProvider = { name: 'Remote', match: (url) => (url.hostname === 'remote.test' ? { id: 'x' } : null), src: () => 'https://player.remote.test/embed/x', aspect: 16 / 9 }
    const press = async () => {
        const { container } = make('https://remote.test/watch/x', { embeds: { providers: [remote] } })
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        const open = vi.spyOn(window, 'open').mockImplementation(() => null)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-player-card')!)
        await frames(2)
        return { container, open, player: container.querySelector<HTMLElement>('.ezco-mde-player')! }
    }

    it('plays in the note where the page is not isolated', async () => {
        const { container, open, player } = await press()
        expect(player.dataset.blocked).toBeUndefined()
        expect(open).not.toHaveBeenCalled()
        expect(container.querySelector('iframe.ezco-mde-player-frame')).not.toBeNull()
    })

    // A host's page served with COEP, in an engine without `<iframe
    // credentialless>` (Firefox shows NS_ERROR_DOM_COEP_FAILED in the
    // frame): both made so here, the test pages being served without COEP.
    it('opens in a new tab instead, and says why, where the page is isolated and the engine cannot frame it', async () => {
        vi.stubGlobal('crossOriginIsolated', true)
        const held = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'credentialless')
        if (held) delete (HTMLIFrameElement.prototype as unknown as { credentialless?: boolean }).credentialless
        try {
            const { container, open, player } = await press()
            expect(player.dataset.blocked).toBe('coep')
            expect(player.textContent).toContain('This page blocks embedded players')
            expect(open).toHaveBeenCalledWith('https://player.remote.test/embed/x', '_blank', 'noopener,noreferrer')
            expect(container.querySelector('iframe')).toBeNull()
        } finally {
            if (held) Object.defineProperty(HTMLIFrameElement.prototype, 'credentialless', held)
            vi.unstubAllGlobals()
        }
    })
})
