// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterEach, vi } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { frames, tick, trackEditors, waitFor } from '../../../test/utils'
import type { LinkPreviewHost } from './extension'

/** The popover's pin: on its input's line (mission 4), shown. */
const pinOf = () => [...document.querySelectorAll<HTMLButtonElement>('.ezco-mde-link-popover-restore[data-kind="pin"]')].find((b) => !b.hidden) ?? null

/**
 * A link whose target is edited in the link popover (m3-links, item 3),
 * with real clicks and keys, in Chromium and Firefox. The maintainer's
 * sequence: the own-line `https://ogp.me/` with its card, the caret into
 * it, the target edited to `https://ogp.me`, Enter. It became
 * `[https://ogp.me/](https://ogp.me)`, a link in prose, and the card went;
 * while editing, the popover showed a second card of the same page, and
 * for a card hidden by its × the pin went as soon as the target was edited.
 */
const { make } = trackEditors({
    also: () => document.querySelectorAll('.ezco-mde-link-card.is-floating, .ezco-mde-link-popover').forEach((c) => c.closest('[data-tippy-root]')?.remove()),
})
afterEach(() => vi.restoreAllMocks())

const OGP = 'https://ogp.example/'
const OGP_BARE = 'https://ogp.example'
const OTHER = 'https://other.example/page'

/** A host that answers every URL with a preview named after its key, and
 *  records what it was asked. */
function fakeHost() {
    const calls: string[] = []
    const host: LinkPreviewHost = {
        hover: false,
        fetch: async (url) => {
            calls.push(url)
            await tick(10)
            return { title: url.includes('other') ? 'The other page' : 'Open Graph', description: 'A page.' }
        },
    }
    return { host, calls }
}

const cards = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('.ezco-mde-body .ezco-mde-own-line-card.ezco-mde-link-card')]
const markdown = (editor: { storage: any }) => editor.storage.markdown.getMarkdown() as string
const popover = () => [...document.querySelectorAll<HTMLElement>('.ezco-mde-link-popover')].find((p) => p.isConnected && p.getBoundingClientRect().height > 0) ?? null
const popoverCard = () => popover()?.querySelector<HTMLElement>('.ezco-mde-link-card.is-in-popover') ?? null
const input = () => popover()!.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')!

/** Click into the link's text, wait for its popover, click into its input
 *  at the end. */
async function editTarget(container: HTMLElement, href: string) {
    await userEvent.click(container.querySelector<HTMLElement>(`.ezco-mde-body a[href="${href}"]`)!)
    await waitFor(() => input()?.value === href, 3000)
    await userEvent.click(input())
    await userEvent.keyboard('{End}')
}

describe('A link’s preview when its target is edited', () => {
    it('the maintainer’s sequence: https://ogp.me/ → https://ogp.me, Enter: the same bare URL, its card kept, nothing fetched again', async () => {
        const { host, calls } = fakeHost()
        const note = `Above.\n\n${OGP}\n\nBelow.`
        const { editor, container } = make(note, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        expect(calls).toEqual([OGP])

        await editTarget(container, OGP)
        await userEvent.keyboard('{Backspace}')
        expect(input().value).toBe(OGP_BARE)
        // The popover's preview follows the input after its rest: the same
        // page, whose card the note shows, so none here.
        await tick(700)
        expect(popoverCard()).toBeNull()
        expect(calls).toEqual([OGP])

        await userEvent.keyboard('{Enter}')
        await frames(3)
        expect(markdown(editor)).toBe(`Above.\n\n${OGP_BARE}\n\nBelow.`)
        await tick(400)
        // The card stands (drawn again with the line's new text, from the
        // cache: its key is the page's), not fetched again.
        expect(cards(container)).toHaveLength(1)
        expect(cards(container)[0].dataset.linkPreview).toBe(OGP_BARE)
        expect(calls).toEqual([OGP])
    })

    it('another page: the line stays a bare URL and gets that page’s card', async () => {
        const { host, calls } = fakeHost()
        const { editor, container } = make(`${OGP}\n\nBelow.`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        await editTarget(container, OGP)
        await userEvent.keyboard(`{Control>}a{/Control}${OTHER}{Enter}`)
        await waitFor(() => cards(container)[0]?.dataset.linkPreview === OTHER, 3000)
        expect(markdown(editor)).toBe(`${OTHER}\n\nBelow.`)
        expect(calls).toEqual([OGP, OTHER])
    })

    it('keeps the form a URL was written in (`<url>`), and the text of a link in prose', async () => {
        const { host } = fakeHost()
        const { editor, container } = make(`<${OGP}>\n\nSee [the protocol](${OGP}).`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        await editTarget(container, OGP)
        await userEvent.keyboard('{Backspace}{Enter}')
        await frames(3)
        expect(markdown(editor)).toBe(`<${OGP_BARE}>\n\nSee [the protocol](${OGP}).`)
        const prose = [...container.querySelectorAll<HTMLElement>(`.ezco-mde-body a[href="${OGP}"]`)].at(-1)!
        await userEvent.click(prose)
        await waitFor(() => input()?.value === OGP, 3000)
        await userEvent.click(input())
        await userEvent.keyboard('{End}{Backspace}{Enter}')
        await frames(3)
        expect(markdown(editor)).toBe(`<${OGP_BARE}>\n\nSee [the protocol](${OGP_BARE}).`)
    })

    it('a card hidden by its ×: the popover’s pin stays while the target is edited, and puts the card back with the target as edited', async () => {
        const { host, calls } = fakeHost()
        const { editor, container } = make(`${OGP}\n\nBelow.`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        await userEvent.hover(cards(container)[0])
        await userEvent.click(cards(container)[0].querySelector<HTMLElement>('.ezco-mde-link-card-hide')!)
        await waitFor(() => markdown(editor) === `[${OGP}]{.nopreview}\n\nBelow.`, 3000)
        expect(cards(container)).toEqual([])

        await editTarget(container, OGP)
        await waitFor(() => !!popoverCard() && !!pinOf(), 3000)
        await userEvent.keyboard('{Backspace}')
        await tick(700)
        const pin = pinOf()
        expect(pin?.getAttribute('aria-label')).toBe('Show in note')
        await userEvent.click(pin!)
        await waitFor(() => cards(container).length === 1, 3000)
        expect(markdown(editor)).toBe(`${OGP_BARE}\n\nBelow.`)
        expect(calls).toEqual([OGP])
    })

    it('the URL’s text edited in the note (Backspace at its end): the target follows, the line stays bare, its card stays, nothing fetched again', async () => {
        const { host, calls } = fakeHost()
        const note = `Above.\n\n${OGP}\n\nSee <${OGP}> and [the protocol](${OGP}).`
        const { editor, container } = make(note, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        const own = container.querySelector<HTMLElement>(`.ezco-mde-body p a[href="${OGP}"]`)!
        const box = own.getBoundingClientRect()
        await userEvent.click(own, { position: { x: box.width - 1, y: box.height / 2 } })
        await userEvent.keyboard('{End}{Backspace}')
        await frames(3)
        expect(markdown(editor)).toBe(`Above.\n\n${OGP_BARE}\n\nSee <${OGP}> and [the protocol](${OGP}).`)
        await tick(400)
        expect(cards(container).map((c) => c.dataset.linkPreview)).toEqual([OGP_BARE])
        expect(calls).toEqual([OGP])
        // `<url>` in a sentence: its text edited, its target with it.
        const angle = [...container.querySelectorAll<HTMLElement>(`.ezco-mde-body a[href="${OGP}"]`)].find((a) => a.textContent === OGP)!
        const abox = angle.getBoundingClientRect()
        await userEvent.click(angle, { position: { x: abox.width - 1, y: abox.height / 2 } })
        await userEvent.keyboard('{Backspace}')
        await frames(3)
        // A link written [text](href) keeps its target: only its text is its own.
        expect(markdown(editor)).toBe(`Above.\n\n${OGP_BARE}\n\nSee <${OGP_BARE}> and [the protocol](${OGP}).`)
        const prose = [...container.querySelectorAll<HTMLElement>('.ezco-mde-body a')].find((a) => a.textContent === 'the protocol')!
        const pbox = prose.getBoundingClientRect()
        await userEvent.click(prose, { position: { x: pbox.width - 1, y: pbox.height / 2 } })
        await userEvent.keyboard('{Escape}')
        await userEvent.keyboard('{Backspace}')
        await frames(3)
        expect(markdown(editor)).toBe(`Above.\n\n${OGP_BARE}\n\nSee <${OGP_BARE}> and [the protoco](${OGP}).`)
    })
})
