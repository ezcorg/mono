// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, afterEach } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { frames, posOf, tick, trackEditors, waitFor } from '../../../test/utils'
import { linkPreviewsOf } from './extension'
import type { LinkPreviewHost } from './extension'
import type { LinkPreviewData } from './parse'
import { cachePath } from './cache'
import imagePath from './__fixtures__/card.svg?no-inline'
import widePath from './__fixtures__/wide.svg?no-inline'

/**
 * Link previews in a real browser, with a fake fetcher standing in for the
 * host (no network): what it is asked for is recorded, and it answers with
 * canned previews, null, or nothing until its signal aborts.
 */
const { make, openVault } = trackEditors({
    also: () => document.querySelectorAll('.ezco-mde-link-card.is-floating, .ezco-mde-link-popover').forEach((c) => c.closest('[data-tippy-root]')?.remove()),
})

const IMAGE = new URL(imagePath, location.href).href
const SHIP = 'https://blog.example.com/posts/ship-it'
const PLAIN = 'https://example.com/plain'
const NONE = 'https://example.com/none'
const SLOW = 'https://slow.example.com/'

const PREVIEWS: Record<string, LinkPreviewData | null | 'hang'> = {
    [SHIP]: { title: 'Ship it & see', description: 'How we release on Fridays, and why it is fine. '.repeat(4).trim(), image: IMAGE, siteName: 'The Example Blog' },
    [PLAIN]: { title: 'A page without Open Graph', description: 'Only the page’s own tags.' },
    [NONE]: null,
    [SLOW]: 'hang',
}

/** A host whose `fetch` records every call and answers from `PREVIEWS`. */
function fakeHost(options: Partial<LinkPreviewHost> = {}, fake: { delay?: number; answers?: Record<string, LinkPreviewData | null> } = {}) {
    const calls: string[] = []
    const signals: AbortSignal[] = []
    // `offline`: every fetch throws, as a host's does with no network.
    const state = { offline: false, running: 0, mostAtOnce: 0 }
    const host: LinkPreviewHost = {
        hoverDelay: 300,
        ...options,
        fetch: async (url, signal) => {
            calls.push(url)
            signals.push(signal)
            if (state.offline) throw new TypeError('Failed to fetch')
            const answer = fake.answers?.[url] ?? PREVIEWS[url]
            if (answer === 'hang') return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
            state.running++
            state.mostAtOnce = Math.max(state.mostAtOnce, state.running)
            await tick(fake.delay ?? 20)
            state.running--
            return answer ?? null
        },
    }
    return { host, calls, signals, state }
}

const cards = (root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>('.ezco-mde-body .ezco-mde-link-card')]
const floatingCard = () => document.querySelector<HTMLElement>('.ezco-mde-link-card.is-floating')
const markdown = (editor: { storage: any }) => editor.storage.markdown.getMarkdown() as string
const popover = () => document.querySelector<HTMLElement>('.ezco-mde-link-popover')
const popoverShown = () => !!popover()?.isConnected && getComputedStyle(popover()!).display !== 'none'
const popoverCard = () => popover()?.querySelector<HTMLElement>('.ezco-mde-link-card.is-in-popover') ?? null

afterEach(() => vi.restoreAllMocks())

describe('A URL on its own line', () => {
    it('gets a card under its paragraph, from the fetcher’s preview; the text and the Markdown stay as they were', async () => {
        const { host, calls } = fakeHost()
        const source = `Before the link.\n\n${SHIP}\n\nAfter the link.`
        const { editor, container } = make(source, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        const card = cards(container)[0]
        // In the URL's paragraph, after its text (the embeds' seam draws it):
        // below the URL's line and within the note's column.
        const para = card.closest('p')!
        expect(para.parentElement).toBe(editor.view.dom)
        expect(card.classList.contains('ezco-mde-own-line-card')).toBe(true)
        const url = para.querySelector<HTMLElement>(`a[href="${SHIP}"]:not(.ezco-mde-link-card-link)`)!
        expect(url.textContent).toBe(SHIP)
        const p = url.getBoundingClientRect()
        const c = card.getBoundingClientRect()
        expect(c.top).toBeGreaterThanOrEqual(p.bottom)
        expect(c.left).toBeGreaterThanOrEqual(para.getBoundingClientRect().left - 1)
        expect(c.right).toBeLessThanOrEqual(editor.view.dom.getBoundingClientRect().right + 1)
        expect(c.height).toBeGreaterThan(40)
        // What the fetcher said.
        expect(card.querySelector('.ezco-mde-link-card-site')?.textContent).toBe('The Example Blog')
        expect(card.querySelector('.ezco-mde-link-card-title')?.textContent).toBe('Ship it & see')
        expect(card.querySelector('.ezco-mde-link-card-description')?.textContent).toBe(PREVIEWS[SHIP] && typeof PREVIEWS[SHIP] === 'object' ? PREVIEWS[SHIP]!.description : '')
        const img = card.querySelector<HTMLImageElement>('.ezco-mde-link-card-image')!
        expect(img.src).toBe(IMAGE)
        expect(img.referrerPolicy).toBe('no-referrer')
        await waitFor(() => img.complete && img.naturalWidth > 0, 3000)
        // The image at the right of the text.
        expect(img.getBoundingClientRect().left).toBeGreaterThanOrEqual(card.querySelector('.ezco-mde-link-card-text')!.getBoundingClientRect().right - 1)
        // The description cut to two lines.
        const desc = card.querySelector<HTMLElement>('.ezco-mde-link-card-description')!
        const lh = parseFloat(getComputedStyle(desc).lineHeight)
        expect(desc.getBoundingClientRect().height).toBeLessThanOrEqual(2 * lh + 1)
        // In the chrome's face.
        expect(getComputedStyle(card).fontFamily).toBe(getComputedStyle(editor.view.dom).getPropertyValue('--ezco-mde-chrome-font').trim())
        // The note is as it was: its text, its Markdown.
        expect(editor.state.doc.child(1).textContent).toBe(SHIP)
        expect(markdown(editor)).toBe(`Before the link.\n\n${SHIP}\n\nAfter the link.`)
        expect(editor.getText()).not.toContain('Ship it')
        expect(calls).toEqual([SHIP])
    })

    it('draws nothing while the preview loads, and nothing for a page with none', async () => {
        const { host, calls, signals } = fakeHost({ timeout: 200 })
        const { container } = make(`${NONE}\n\n${SLOW}`, { linkPreview: host })
        await waitFor(() => calls.length === 2, 2000)
        expect(cards(container)).toEqual([])
        // The slow one is given up when its time is out: its signal aborts.
        await waitFor(() => signals[calls.indexOf(SLOW)].aborted, 2000)
        await frames(3)
        expect(cards(container)).toEqual([])
    })

    it('is fetched once per URL: across edits, re-renders, and two editors sharing the host', async () => {
        const { host, calls } = fakeHost()
        const first = make(`${SHIP}\n\nText.`, { linkPreview: host })
        await waitFor(() => cards(first.container).length === 1, 3000)
        // Edits elsewhere keep the card, the same element.
        const card = cards(first.container)[0]
        first.editor.commands.insertContentAt(posOf(first.editor, 'Text.'), 'More ')
        await tick(400)
        expect(cards(first.container)[0]).toBe(card)
        // A second editor with the same host draws from the same cache.
        const second = make(`Again:\n\n${SHIP}`, { linkPreview: host })
        await waitFor(() => cards(second.container).length === 1, 3000)
        first.editor.commands.setContent(`${SHIP}`)
        await tick(400)
        expect(cards(first.container).length).toBe(1)
        expect(calls).toEqual([SHIP])
    })

    it('fetches nothing and draws nothing without the host’s `linkPreview`', async () => {
        const fetchSpy = vi.spyOn(window, 'fetch')
        const { editor, container } = make(`${SHIP}`)
        await tick(500)
        expect(linkPreviewsOf(editor)).toBeNull()
        expect(cards(container)).toEqual([])
        expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes('example.com'))).toEqual([])
        // The settings offer nothing about previews either.
        expect(Object.keys((editor.storage as any).settings.schema.properties)).not.toContain('linkPreviews')
    })

    it('does not ask again for a page with no preview within a day', async () => {
        const { host, calls } = fakeHost()
        const a = make(`${NONE}`, { linkPreview: host })
        await waitFor(() => calls.length === 1, 2000)
        await tick(100)
        a.editor.commands.setContent(`${NONE}\n\nagain`)
        make(`${NONE}`, { linkPreview: host })
        await tick(600)
        expect(calls).toEqual([NONE])
    })
})

describe('The cache in the vault', () => {
    it('is written under the identity’s state, and read back by a new editor without a fetch; a stale entry is fetched again', async () => {
        const { host, calls } = fakeHost({ identity: 'theo' })
        const opened = await openVault({ 'Links.md': `${SHIP}\n` }, { identity: 'theo', linkPreview: host })
        await waitFor(() => cards(opened.container).length === 1, 3000)
        const file = cachePath('theo')
        expect(file).toBe('.vault/state/theo/link-previews.json')
        await linkPreviewsOf(opened.editor)!.cache!.flush()
        const text = await opened.fs.readFile(file)
        const saved = JSON.parse(text)
        expect(saved.version).toBe(1)
        expect(saved.previews[SHIP].preview.title).toBe('Ship it & see')
        // A new vault over a copy of the files (another session): drawn from
        // the file, nothing fetched.
        const later = fakeHost({ identity: 'theo' })
        const again = await openVault({ 'Links.md': `${SHIP}\n`, [file]: text }, { identity: 'theo', linkPreview: later.host })
        await waitFor(() => cards(again.container).length === 1, 3000)
        await tick(400)
        expect(later.calls).toEqual([])
        expect(calls).toEqual([SHIP])
        // Eight days on, the preview is stale: shown, and fetched again.
        const old = JSON.parse(text)
        old.previews[SHIP].fetchedAt = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString()
        const stale = fakeHost({ identity: 'theo' })
        const third = await openVault({ 'Links.md': `${SHIP}\n`, [file]: JSON.stringify(old) }, { identity: 'theo', linkPreview: stale.host })
        await waitFor(() => cards(third.container).length === 1, 3000)
        await waitFor(() => stale.calls.length === 1, 2000)
        expect(stale.calls).toEqual([SHIP])
    })

    it('stays in memory without an identity: nothing written into the vault', async () => {
        const { host } = fakeHost()
        const vault = await Vault.open(memoryVfs({ 'Links.md': `${SHIP}\n` }), { watch: false })
        const opened = await openVault({}, { vault, path: 'Links.md', linkPreview: host })
        await waitFor(() => cards(opened.container).length === 1, 3000)
        await linkPreviewsOf(opened.editor)!.cache!.flush()
        expect(await vault.fs.exists('.vault/state')).toBe(false)
    })
})

describe('Turning previews off', () => {
    it('per link: the card’s × writes `{.nopreview}`, the card goes, and the Markdown round-trips with it', async () => {
        const { host, calls } = fakeHost()
        const { editor, container } = make(`Read this:\n\n${SHIP}\n\nThen this.`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        const card = cards(container)[0]
        await userEvent.hover(card)
        const hide = card.querySelector<HTMLButtonElement>('.ezco-mde-link-card-hide')!
        expect(hide.getAttribute('aria-label')).toBe('Hide preview')
        await waitFor(() => getComputedStyle(hide).opacity === '1', 2000)
        await userEvent.click(hide)
        await waitFor(() => cards(container).length === 0, 2000)
        const written = markdown(editor)
        expect(written).toBe(`Read this:\n\n[${SHIP}]{.nopreview}\n\nThen this.`)
        // Read back, it is the same, and still a link.
        const again = make(written, { linkPreview: host })
        await tick(600)
        expect(markdown(again.editor)).toBe(written)
        expect(again.container.querySelector(`.ezco-mde-body a[href="${SHIP}"]`)).not.toBeNull()
        expect(cards(again.container)).toEqual([])
        expect(calls).toEqual([SHIP])
    })

    it('per link: a note loaded with the marker fetches nothing, nor does a click into it; the popover’s “Preview” fetches, and its pin takes the marker away', async () => {
        const { host, calls } = fakeHost({ hover: false })
        const { editor, container } = make(`[${PLAIN}]{.nopreview}\n\nText.`, { linkPreview: host })
        await tick(600)
        expect(calls).toEqual([])
        expect(cards(container)).toEqual([])
        // A click into the link: the popover offers the preview, fetches nothing.
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(() => !!popover()?.querySelector('.ezco-mde-link-popover-ask'), 3000)
        await tick(600)
        expect(calls).toEqual([])
        expect(popoverCard()).toBeNull()
        // Pressed: fetched, the card shown with its pin.
        await userEvent.click(popover()!.querySelector<HTMLElement>('.ezco-mde-link-popover-ask')!)
        await waitFor(() => !!popoverCard(), 3000)
        expect(calls).toEqual([PLAIN])
        const pin = popover()!.querySelector<HTMLButtonElement>('.ezco-mde-link-popover-restore[data-kind="pin"]')!
        expect(pin.hidden).toBe(false)
        expect(pin.getAttribute('aria-label')).toBe('Show in note')
        await userEvent.click(pin)
        await waitFor(() => cards(container).length === 1, 3000)
        expect(markdown(editor)).toBe(`${PLAIN}\n\nText.`)
        await waitFor(() => !popoverShown(), 2000)
        expect(calls).toEqual([PLAIN])
    })

    it('per link: the popover has no “Hide preview” row; the card’s own × marks the link plain', async () => {
        const { host } = fakeHost()
        const { editor, container } = make(`${PLAIN}`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        editor.commands.setTextSelection(4)
        await waitFor(popoverShown, 2000)
        await tick(500)
        expect(popover()!.textContent).not.toContain('preview')
        // The card is the note's: none in the popover.
        expect(popoverCard()).toBeNull()
    })

    it('per note: `previews: false` in the front matter fetches and draws nothing', async () => {
        const { host, calls } = fakeHost()
        const { container } = make(`---\npreviews: false\n---\n\n${SHIP}\n\nSee [the post](${PLAIN}).`, { linkPreview: host })
        await tick(600)
        const a = container.querySelector<HTMLElement>(`.ezco-mde-body a[href="${PLAIN}"]`)!
        await userEvent.hover(a)
        await tick(600)
        expect(calls).toEqual([])
        expect(cards(container)).toEqual([])
        expect(floatingCard()).toBeNull()
    })

    it('per editor: the setting `linkPreviews.cards` off takes the cards away; the host’s `cards: false` is the default it overrides', async () => {
        const { host } = fakeHost()
        const { editor, container } = make(`${SHIP}`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        const settings = (editor.storage as any).settings
        await settings.ready
        await settings.set('linkPreviews.cards', false)
        await waitFor(() => cards(container).length === 0, 2000)
        // Taken away again, the choice falls back to the default (on).
        await settings.config.unset('linkPreviews.cards', settings.chromeScope)
        await waitFor(() => cards(container).length === 1, 2000)

        const off = fakeHost({ cards: false })
        const second = make(`${SHIP}`, { linkPreview: off.host })
        await tick(600)
        expect(cards(second.container)).toEqual([])
        expect(off.calls).toEqual([])
    })
})

describe('A link in prose', () => {
    const SENTENCE = `We wrote about it in [the release post](${SHIP}) last week, and more besides so the line wraps a little further on.`

    it('floats a card by the link after the pointer rests on it, not before, and never moves the text', async () => {
        const { host, calls } = fakeHost({ hoverDelay: 400 })
        const { container } = make(SENTENCE, { linkPreview: host })
        await frames(3)
        const para = container.querySelector<HTMLElement>('.ezco-mde-body > p')!
        const before = para.getBoundingClientRect().toJSON()
        const a = para.querySelector<HTMLElement>('a')!
        await userEvent.hover(a)
        await tick(200)
        expect(floatingCard()).toBeNull()
        expect(calls).toEqual([])
        await waitFor(() => !!floatingCard(), 2000)
        const card = floatingCard()!
        expect(card.querySelector('.ezco-mde-link-card-title')?.textContent).toBe('Ship it & see')
        // Below the link, floating: the paragraph has not moved or grown.
        expect(card.getBoundingClientRect().top).toBeGreaterThanOrEqual(a.getBoundingClientRect().bottom)
        expect(para.getBoundingClientRect().toJSON()).toEqual(before)
        expect(cards(container)).toEqual([])
        // Away from the link (and the card), it goes.
        await userEvent.hover(container.querySelector('.ezco-mde-body')!, { position: { x: 5, y: 5 } })
        await userEvent.unhover(a)
        await waitFor(() => !floatingCard(), 2000)
    })

    it('floats no card on hover when `linkPreviews.hover` is off, and none for a URL whose card is drawn', async () => {
        const { host, calls } = fakeHost({ hover: false, hoverDelay: 100 })
        const { container } = make(SENTENCE, { linkPreview: host })
        await frames(3)
        await userEvent.hover(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await tick(500)
        expect(floatingCard()).toBeNull()
        expect(calls).toEqual([])
    })

})

describe('The link popover’s preview', () => {
    const SENTENCE = `We wrote about it in [the release post](${SHIP}) last week.`

    it('shows a link in prose’s card under the input: the same card, within the popover’s width, no pin', async () => {
        const { host, calls } = fakeHost()
        const { editor, container } = make(SENTENCE, { linkPreview: host })
        await frames(3)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(() => !!popoverCard(), 3000)
        const card = popoverCard()!
        expect(card.querySelector('.ezco-mde-link-card-title')?.textContent).toBe('Ship it & see')
        expect(popover()!.querySelector<HTMLButtonElement>('.ezco-mde-link-popover-restore')?.hidden ?? true).toBe(true)
        // Under the input, inside the popover, which stays within tippy's 350px.
        const input = popover()!.querySelector('.ezco-mde-link-popover-input')!.getBoundingClientRect()
        const box = card.getBoundingClientRect()
        const outer = popover()!.getBoundingClientRect()
        expect(box.top).toBeGreaterThanOrEqual(input.bottom)
        expect(box.left).toBeGreaterThanOrEqual(outer.left)
        expect(box.right).toBeLessThanOrEqual(outer.right)
        expect(outer.width).toBeLessThanOrEqual(350)
        // The popover stays over its link and on screen (placed again as it grew).
        const link = container.querySelector<HTMLElement>('.ezco-mde-body a')!.getBoundingClientRect()
        expect(outer.bottom <= link.top + 1 || outer.top >= link.bottom - 1).toBe(true)
        expect(outer.top).toBeGreaterThanOrEqual(0)
        expect(calls).toEqual([SHIP])
        expect(markdown(editor)).toBe(SENTENCE)
    })

    it('follows the input as it is edited, after a pause, through the cache: the typed URL previews before it is saved', async () => {
        const { host, calls } = fakeHost()
        const { editor, container } = make(SENTENCE, { linkPreview: host })
        await frames(3)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(() => !!popoverCard(), 3000)
        const input = popover()!.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')!
        await userEvent.click(input)
        await userEvent.keyboard('{Control>}a{/Control}')
        await userEvent.keyboard(PLAIN)
        // Not before the pause: the old card stays meanwhile.
        await tick(150)
        expect(calls).toEqual([SHIP])
        await waitFor(() => popoverCard()?.querySelector('.ezco-mde-link-card-title')?.textContent === 'A page without Open Graph', 3000)
        // One fetch for the whole typed URL, none for its prefixes.
        expect(calls).toEqual([SHIP, PLAIN])
        // Nothing saved yet.
        expect(markdown(editor)).toBe(SENTENCE)
        // A URL without a preview: the card goes.
        await userEvent.keyboard('{Control>}a{/Control}')
        await userEvent.keyboard(NONE)
        await waitFor(() => !popoverCard(), 3000)
        // Back to the first: from the cache, no new fetch.
        await userEvent.keyboard('{Control>}a{/Control}')
        await userEvent.keyboard(SHIP)
        await waitFor(() => !!popoverCard(), 3000)
        expect(calls).toEqual([SHIP, PLAIN, NONE])
        // A provider's URL is its player's: nothing fetched, no card.
        await userEvent.keyboard('{Control>}a{/Control}')
        await userEvent.keyboard('https://youtu.be/dQw4w9WgXcQ')
        await waitFor(() => !popoverCard(), 3000)
        await tick(600)
        expect(calls).toEqual([SHIP, PLAIN, NONE])
    })

    it('is reached by Tab: input → the pin (on the input’s line) → Apply → the card; Escape cancels from the card', async () => {
        const { host } = fakeHost()
        const { editor, container } = make(`[${SHIP}]{.nopreview}\n\nText.`, { linkPreview: host })
        await frames(3)
        // In the cache already (a link marked plain is shown from it, not fetched).
        await linkPreviewsOf(editor)!.cache!.request(SHIP, host.fetch)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(() => !!popoverCard(), 3000)
        const input = popover()!.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')!
        await userEvent.click(input)
        const order: string[] = []
        for (let i = 0; i < 3; i++) {
            await userEvent.tab()
            order.push((document.activeElement as HTMLElement).className.split(' ')[0])
        }
        expect(order).toEqual(['ezco-mde-link-popover-restore', 'ezco-mde-link-popover-apply', 'ezco-mde-link-card-link'])
        // Back to the pin; Enter puts the card back into the note.
        await userEvent.tab({ shift: true })
        await userEvent.tab({ shift: true })
        await userEvent.keyboard('{Enter}')
        await waitFor(() => cards(container).length === 1, 3000)
        expect(markdown(editor)).toBe(`${SHIP}\n\nText.`)

        // Escape from the card in another popover: cancelled, the note focused.
        const second = make(SENTENCE, { linkPreview: host })
        await frames(3)
        await userEvent.click(second.container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(() => !!popoverCard(), 3000)
        await userEvent.click(popover()!.querySelector('.ezco-mde-link-popover-input')!)
        await userEvent.tab()
        await userEvent.tab()
        expect(document.activeElement).toBe(popoverCard()!.querySelector('.ezco-mde-link-card-link'))
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !popoverShown(), 2000)
        expect(document.activeElement).toBe(second.editor.view.dom)
    })

    it('shows nothing and fetches nothing in a note with `previews: false`, nor with the setting `linkPreviews.popover` off', async () => {
        // (No hover cards: the click rests the pointer on the link.)
        const { host, calls } = fakeHost({ hover: false })
        const { container } = make(`---\npreviews: false\n---\n\n${SENTENCE}`, { linkPreview: host })
        await frames(3)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(popoverShown, 2000)
        await tick(600)
        expect(popoverCard()).toBeNull()
        expect(calls).toEqual([])

        const other = make(SENTENCE, { linkPreview: host })
        const settings = (other.editor.storage as any).settings
        await settings.ready
        await settings.set('linkPreviews.popover', false)
        await userEvent.click(other.container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(popoverShown, 2000)
        await tick(600)
        expect(popoverCard()).toBeNull()
        expect(calls).toEqual([])
        await settings.config.unset('linkPreviews.popover', settings.chromeScope)
    })

    it('follows the host’s `popover` unless the reader chose: `{ popover: false }` fetches and shows nothing; the reader’s “on” overrides it', async () => {
        const { host, calls } = fakeHost({ popover: false, hover: false })
        const { editor, container } = make(SENTENCE, { linkPreview: host })
        await frames(3)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(popoverShown, 2000)
        await tick(600)
        expect(popoverCard()).toBeNull()
        expect(calls).toEqual([])
        const settings = (editor.storage as any).settings
        await settings.ready
        await settings.set('linkPreviews.popover', true)
        const second = make(SENTENCE, { linkPreview: host })
        await frames(3)
        await userEvent.click(second.container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(() => !!popoverCard(), 3000)
        expect(calls).toEqual([SHIP])
        await settings.config.unset('linkPreviews.popover', settings.chromeScope)
    })

    it('with previews off at the host (`cards: false, hover: false`), a click on links marked plain fetches nothing', async () => {
        const { host, calls } = fakeHost({ cards: false, hover: false })
        const { container } = make(`[${SHIP}]{.nopreview}\n\nSee [${PLAIN}]{.nopreview} here.`, { linkPreview: host })
        await frames(3)
        for (const a of container.querySelectorAll<HTMLElement>('.ezco-mde-body a')) {
            await userEvent.click(a)
            await waitFor(popoverShown, 2000)
            await tick(500)
            // Closed again, so it covers nothing of the next link.
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !popoverShown(), 2000)
        }
        expect(container.querySelectorAll('.ezco-mde-body a').length).toBe(2)
        expect(calls).toEqual([])
        expect(popoverCard()).toBeNull()
    })

    it('the popover’s card is a real `<a href>` (outside the editing host); the note’s is a span', async () => {
        const { host } = fakeHost()
        const { container } = make(`${SENTENCE}\n\n${PLAIN}`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        expect(cards(container)[0].querySelector('.ezco-mde-link-card-link')!.tagName).toBe('SPAN')
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body p a')!)
        await waitFor(() => !!popoverCard(), 3000)
        const a = popoverCard()!.querySelector<HTMLAnchorElement>('.ezco-mde-link-card-link')!
        expect(a.tagName).toBe('A')
        expect(a.getAttribute('href')).toBe(SHIP)
        expect(a.rel).toContain('noopener')
    })

    it('Backspace in an empty input while an input method composes edits the composition, not the link', async () => {
        const { container, editor } = make(SENTENCE)
        await frames(3)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(popoverShown, 2000)
        const input = popover()!.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')!
        await userEvent.click(input)
        await userEvent.keyboard('{Control>}a{/Control}{Backspace}')
        expect(input.value).toBe('')
        // (No real IME here: the composing Backspace an input method sends.)
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', isComposing: true, bubbles: true, cancelable: true }))
        await tick(100)
        expect(markdown(editor)).toBe(SENTENCE)
        expect(popoverShown()).toBe(true)
    })

    it('is absent without the host’s `linkPreview`', async () => {
        const { container } = make(SENTENCE)
        await frames(3)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(popoverShown, 2000)
        await tick(600)
        expect(popoverCard()).toBeNull()
        expect(popover()!.querySelector<HTMLElement>('.ezco-mde-link-popover-preview')!.hidden).toBe(true)
    })
})

describe('From the keyboard', () => {
    it('↓ from an own-line URL goes into its card, Enter follows the link, ↑ and Escape come back', async () => {
        const open = vi.spyOn(window, 'open').mockImplementation(() => null)
        const { host } = fakeHost()
        const { editor, container } = make(`Intro.\n\n${SHIP}\n\nOutro.`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        editor.commands.focus(posOf(editor, SHIP) + 5)
        await frames(2)
        await userEvent.keyboard('{ArrowDown}')
        const link = cards(container)[0].querySelector('.ezco-mde-link-card-link')
        expect(document.activeElement).toBe(link)
        await userEvent.keyboard('{Enter}')
        expect(open).toHaveBeenCalledWith(SHIP, '_blank')
        await userEvent.keyboard('{Escape}')
        expect(document.activeElement).toBe(editor.view.dom)
        expect(editor.state.selection.$from.parent.textContent).toBe(SHIP)
        // ↑ from the block under it goes into the card too; ↑ again leaves
        // it for the URL's line, ↓ for the block under it.
        editor.commands.focus(posOf(editor, 'Outro.') + 1)
        await frames(2)
        await userEvent.keyboard('{ArrowUp}')
        expect(document.activeElement).toBe(link)
        await userEvent.keyboard('{ArrowUp}')
        expect(document.activeElement).toBe(editor.view.dom)
        expect(editor.state.selection.$from.parent.textContent).toBe(SHIP)
        await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard('{ArrowDown}')
        expect(document.activeElement).toBe(editor.view.dom)
        expect(editor.state.selection.$from.parent.textContent).toBe('Outro.')
        expect(markdown(editor)).toBe(`Intro.\n\n${SHIP}\n\nOutro.`)
    })

    it('Tab in a link in prose floats its card and focuses it', async () => {
        const { host } = fakeHost()
        const { editor } = make(`Read [the post](${PLAIN}) today.`, { linkPreview: host })
        await frames(3)
        // Asked for once (by the popover's offer or a hover), then at hand for Tab.
        await linkPreviewsOf(editor)!.cache!.request(PLAIN, host.fetch)
        editor.commands.focus(posOf(editor, 'the post') + 3)
        await frames(2)
        await userEvent.keyboard('{Tab}')
        await waitFor(() => !!floatingCard(), 2000)
        await waitFor(() => document.activeElement === floatingCard()!.querySelector('.ezco-mde-link-card-link'), 2000)
        // A real `<a>` (outside the editing host): Enter follows it, once.
        expect(floatingCard()!.querySelector('.ezco-mde-link-card-link')!.tagName).toBe('A')
        const open = vi.spyOn(window, 'open').mockImplementation(() => null)
        await userEvent.keyboard('{Enter}')
        expect(open).toHaveBeenCalledTimes(1)
        expect(open).toHaveBeenCalledWith(PLAIN, '_blank')
    })
})

describe('Markdown', () => {
    it('writes an autolink’s address as it is, underscores and all', async () => {
        const source = '<https://example.com/a_b_c*d>\n\n[https://example.com/x_y]{.nopreview}'
        const { editor } = make(source)
        await frames()
        expect(editor.getJSON().content?.[0].content?.[0].marks?.[0].attrs?.href).toBe('https://example.com/a_b_c*d')
        expect(markdown(editor)).toBe(source)
    })
})

describe('Review fixes', () => {
    it('a note’s `previews: true` speaks only where the reader has not chosen', async () => {
        const { host, calls } = fakeHost({ cards: false })
        const source = `---\npreviews: true\n---\n\n${SHIP}`
        const { editor, container } = make(source, { linkPreview: host })
        // Over the host's `cards: false`, with no choice of the reader's: on.
        await waitFor(() => cards(container).length === 1, 3000)
        const settings = (editor.storage as any).settings
        await settings.ready
        // The reader's "off" wins over the note's "true".
        await settings.set('linkPreviews.cards', false)
        await waitFor(() => cards(container).length === 0, 2000)
        expect(calls).toEqual([SHIP])
    })

    it('offline, nothing is kept: the card comes once the browser is back online', async () => {
        const { host, calls, state } = fakeHost({ identity: 'theo' })
        state.offline = true
        const opened = await openVault({ 'Links.md': `${SHIP}\n` }, { identity: 'theo', linkPreview: host })
        await waitFor(() => calls.length === 1, 3000)
        await tick(300)
        expect(cards(opened.container)).toEqual([])
        // No answer is stored: neither in memory nor in the file.
        const cache = linkPreviewsOf(opened.editor)!.cache!
        expect(cache.peek(SHIP)).toBeUndefined()
        await cache.flush()
        expect(await opened.fs.exists(cachePath('theo'))).toBe(false)
        // Backing off: an edit does not ask again.
        opened.editor.commands.insertContentAt(opened.editor.state.doc.content.size, 'More.')
        await tick(400)
        expect(calls.length).toBe(1)
        // Online again: asked again, and drawn.
        state.offline = false
        window.dispatchEvent(new Event('online'))
        await waitFor(() => cards(opened.container).length === 1, 3000)
        expect(calls).toEqual([SHIP, SHIP])
    })

    it('a URL with a fragment is the page without it: one fetch, sent without the fragment', async () => {
        const { host, calls } = fakeHost()
        const { container, editor } = make(`${SHIP}#comments\n\n${SHIP}`, { linkPreview: host })
        await waitFor(() => cards(container).length === 2, 3000)
        expect(calls).toEqual([SHIP])
        expect(markdown(editor)).toBe(`${SHIP}#comments\n\n${SHIP}`)
    })

    it('a URL on its own line in a list item gets its card in the item', async () => {
        const { host } = fakeHost()
        const { container, editor } = make(`- First\n- ${SHIP}\n- Third`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1, 3000)
        const card = cards(container)[0]
        const item = card.closest('li')!
        expect(item).not.toBeNull()
        const url = item.querySelector<HTMLElement>(`p > a[href="${SHIP}"]`)!
        expect(url.textContent).toBe(SHIP)
        expect(card.closest('p')).toBe(url.parentElement)
        expect(card.getBoundingClientRect().top).toBeGreaterThanOrEqual(url.getBoundingClientRect().bottom)
        expect(markdown(editor)).toBe(`- First\n- ${SHIP}\n- Third`)
    })

    it('Tab in a table cell moves to the next cell, link or not', async () => {
        const { host } = fakeHost()
        const { editor } = make(`| a | b |\n| - | - |\n| see [the post](${PLAIN}) | next |`, { linkPreview: host })
        await frames(3)
        await linkPreviewsOf(editor)!.cache!.request(PLAIN, host.fetch)
        editor.commands.focus(posOf(editor, 'the post') + 2)
        await frames(2)
        await userEvent.keyboard('{Tab}')
        await frames(2)
        expect(floatingCard()).toBeNull()
        expect(editor.state.selection.$from.parent.textContent).toBe('next')
    })

    it('Tab on a link in prose whose preview is not in yet waits for it, then opens the card', async () => {
        const { host, calls } = fakeHost({}, { delay: 300 })
        const { editor } = make(`Read [the post](${PLAIN}) today.`, { linkPreview: host })
        await frames(3)
        editor.commands.focus(posOf(editor, 'the post') + 3)
        await frames(2)
        await userEvent.keyboard('{Tab}')
        // The press is the card's: the focus stays in the note meanwhile.
        expect(document.activeElement).toBe(editor.view.dom)
        expect(calls).toEqual([PLAIN])
        await waitFor(() => document.activeElement === floatingCard()?.querySelector('.ezco-mde-link-card-link'), 3000)
    })

    it('fetches at most four pages at once', async () => {
        const answers: Record<string, LinkPreviewData> = {}
        const urls = Array.from({ length: 10 }, (_, i) => `https://many.example.com/${i}`)
        for (const url of urls) answers[url] = { title: url }
        const { host, calls, state } = fakeHost({}, { delay: 150, answers })
        const { container } = make(urls.join('\n\n'), { linkPreview: host })
        await waitFor(() => cards(container).length === 10, 5000)
        expect(calls.length).toBe(10)
        expect(state.mostAtOnce).toBe(4)
    })

    it('shows a wide image whole in a wider frame, a near-square one cropped', async () => {
        const wide = new URL(widePath, location.href).href
        const { host } = fakeHost({}, { answers: { [PLAIN]: { title: 'Wide', image: wide } } })
        const { container } = make(`${PLAIN}\n\n${SHIP}`, { linkPreview: host })
        await waitFor(() => cards(container).length === 2 && [...container.querySelectorAll<HTMLImageElement>('.ezco-mde-link-card-image')].every((i) => i.naturalWidth > 0), 3000)
        await frames(2)
        const [wideCard, squareCard] = cards(container)
        const wideFrame = wideCard.querySelector<HTMLElement>('.ezco-mde-link-card-media')!
        expect(wideFrame.classList.contains('is-wide')).toBe(true)
        expect(getComputedStyle(wideFrame.querySelector('img')!).objectFit).toBe('contain')
        expect(squareCard.querySelector('.ezco-mde-link-card-media')!.classList.contains('is-wide')).toBe(false)
        expect(wideFrame.getBoundingClientRect().width).toBeGreaterThan(squareCard.querySelector('.ezco-mde-link-card-media')!.getBoundingClientRect().width)
    })
})

describe('The seam with the players (rich-embeds.ts)', () => {
    const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'

    it('a provider’s URL gets its player, not a preview, and nothing is fetched for it', async () => {
        const { host, calls } = fakeHost()
        const { container } = make(`${VIDEO}\n\n${SHIP}`, { linkPreview: host })
        await waitFor(() => cards(container).length === 1 && !!container.querySelector('.ezco-mde-player'), 3000)
        await tick(400)
        expect(calls).toEqual([SHIP])
        expect(container.querySelector('.ezco-mde-player')!.closest('p')!.textContent).toContain(VIDEO)
    })

    it('`{.nopreview}` stops the player too', async () => {
        const { host, calls } = fakeHost()
        const { container, editor } = make(`[${VIDEO}]{.nopreview}`, { linkPreview: host })
        await tick(500)
        expect(container.querySelector('.ezco-mde-player')).toBeNull()
        expect(cards(container)).toEqual([])
        expect(calls).toEqual([])
        expect(markdown(editor)).toBe(`[${VIDEO}]{.nopreview}`)
        // And without link previews at all.
        const plain = make(`[${VIDEO}]{.nopreview}\n\n${VIDEO}`)
        await waitFor(() => plain.container.querySelectorAll('.ezco-mde-player').length === 1, 3000)
        expect(plain.container.querySelector('.ezco-mde-player')!.closest('p')!.textContent).not.toContain('nopreview')
    })

    it('the × on a pasted link writes the marker bare: `[https://…]{.nopreview}`', async () => {
        const { host } = fakeHost()
        const { editor, container } = make('Intro.', { linkPreview: host })
        await frames(2)
        // A link made in the editor (pasted), with no form of its own.
        editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'paragraph', content: [{ type: 'text', text: PLAIN, marks: [{ type: 'link', attrs: { href: PLAIN } }] }] })
        await waitFor(() => cards(container).length === 1, 3000)
        expect(markdown(editor)).toBe(`Intro.\n\n<${PLAIN}>`)
        const card = cards(container)[0]
        await userEvent.hover(card)
        await userEvent.click(card.querySelector<HTMLButtonElement>('.ezco-mde-link-card-hide')!)
        await waitFor(() => cards(container).length === 0, 2000)
        expect(markdown(editor)).toBe(`Intro.\n\n[${PLAIN}]{.nopreview}`)
    })
})
