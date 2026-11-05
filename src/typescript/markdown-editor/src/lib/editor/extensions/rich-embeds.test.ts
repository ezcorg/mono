// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { frames, getMarkdownContent, posOf, trackEditors, waitFor } from '../../../test/utils'
import { DEFAULT_EMBED_PROVIDERS, aspectOf, matchProvider, opensInTab, type EmbedProvider } from './embed-providers'
import { addOwnLineCase, redrawOwnLines, type OwnLineCase } from './rich-embeds'
import clipUrl from '../../../test/fixtures/media/clip.mp4?url'
import talkUrl from '../../../test/fixtures/media/talk.mp3?url'
import paperUrl from '../../../test/fixtures/media/paper.pdf?url'

/**
 * Video, audio, PDFs and providers' players (rich-embeds.ts), in the
 * browser: what each syntax shows, that the Markdown is what was written,
 * and that a provider is asked for nothing until its card is pressed.
 */
const { make, openVault } = trackEditors()

const bytesOf = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer())

/** A provider whose player is a page of this server: its requests can be
 *  counted (`performance`), and none leaves the machine. */
const PLAYER = '/src/test/fixtures/media/player.html'
const local: EmbedProvider = {
    name: 'Local',
    match: (url) => (url.hostname === 'player.test' && url.pathname.startsWith('/watch/') ? { id: url.pathname.slice('/watch/'.length) } : null),
    src: (match) => `${PLAYER}?id=${encodeURIComponent(match.id)}`,
    aspect: 16 / 9,
}

/** The requests made for the local player so far. */
const playerHits = () => performance.getEntriesByType('resource').filter((e) => e.name.includes(PLAYER)).length
/** Requests to any built-in provider's hosts. */
const providerHits = () =>
    performance.getEntriesByType('resource').filter((e) => /youtube|youtu\.be|vimeo|soundcloud|bandcamp|codepen|example\.org/.test(new URL(e.name).hostname)).length

beforeEach(() => {
    // Every module the suite loads is a resource entry: room for them all,
    // and a clean count for each test.
    performance.setResourceTimingBufferSize(100000)
    performance.clearResourceTimings()
})

/** Every iframe that finished loading under `root` from now on (a frame's
 *  `load` does not bubble, but it is seen on the way down). */
function loadsUnder(root: HTMLElement): HTMLIFrameElement[] {
    const loaded: HTMLIFrameElement[] = []
    root.addEventListener('load', (e) => e.target instanceof HTMLIFrameElement && loaded.push(e.target), true)
    return loaded
}

const cards = (c: ParentNode) => [...c.querySelectorAll<HTMLElement>('.ezco-mde-player')]

describe('Rich embed syntax', () => {
    const roundTrips = [
        '![a clip](clip.mp4)',
        '![a clip|400](media/clip.mp4)',
        '![[clip.mp4|400]]',
        '![talk](talk.mp3) and ![[talk.mp3]]',
        '![[paper.pdf]]',
        '![](paper.pdf)',
        'https://youtu.be/dQw4w9WgXcQ',
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s',
        '<https://vimeo.com/76979871>',
        '[https://codepen.io/team/pen/PNaGbb](https://codepen.io/team/pen/PNaGbb)',
        '![](https://youtu.be/dQw4w9WgXcQ)',
        '![The talk](https://www.youtube.com/watch?v=dQw4w9WgXcQ)',
        'See https://youtu.be/dQw4w9WgXcQ for the talk.',
        'https://example.com/not/a/provider',
        '* https://soundcloud.com/artist/a-track\n* next',
        '> https://artist.bandcamp.com/album/an-album',
        'www.example.com and a@b.co',
        '[t](https://x.com "T") and **https://x.com**',
    ]

    it.each(roundTrips)('round-trips %j byte for byte, cards drawn', async (md) => {
        const { editor } = make({ content: md })
        await frames()
        expect(getMarkdownContent(editor)).toBe(md)
    })
})

describe('A URL on its own line', () => {
    it('shows a provider’s card only for a paragraph that is that URL alone', async () => {
        const { editor, container } = make({
            content: [
                'https://youtu.be/dQw4w9WgXcQ',
                '',
                '  <https://vimeo.com/76979871>  ',
                '',
                'See https://youtu.be/dQw4w9WgXcQ for the talk.',
                '',
                'https://example.com/not/a/provider',
                '',
                '[the talk](https://youtu.be/dQw4w9WgXcQ)',
                '',
                'https://youtu.be/dQw4w9WgXcQ https://youtu.be/dQw4w9WgXcQ',
                '',
                '| a |',
                '| - |',
                '| https://youtu.be/dQw4w9WgXcQ |',
                '',
                '* https://soundcloud.com/artist/a-track',
            ].join('\n'),
        })
        await frames()
        const shown = cards(container)
        expect(shown.map((c) => c.dataset.provider)).toEqual(['YouTube', 'Vimeo', 'SoundCloud'])
        // A URL with text around it, an unknown URL, a titled link, two URLs,
        // a cell: each still a link, and nothing more.
        const links = [...container.querySelectorAll<HTMLAnchorElement>('.ezco-mde-body a[href]')].map((a) => a.getAttribute('href'))
        expect(links).toContain('https://example.com/not/a/provider')
        expect(links.filter((h) => h === 'https://youtu.be/dQw4w9WgXcQ').length).toBe(6)
        // The card stands under its URL, across the column.
        const p = shown[0].closest('p')!
        const link = p.querySelector('a')!.getBoundingClientRect()
        const card = shown[0].getBoundingClientRect()
        expect(card.top).toBeGreaterThanOrEqual(link.bottom - 1)
        expect(card.width).toBeGreaterThan(p.getBoundingClientRect().width - 2)
        expect(card.height).toBeGreaterThan(40)
        expect(container.querySelector('iframe')).toBeNull()
        void editor
    })

    it('draws the built-in providers’ cards from the URL alone: no iframe, no request to any provider', async () => {
        const { container } = make({
            content: [
                'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                'https://vimeo.com/76979871',
                'https://soundcloud.com/artist/a-track',
                'https://artist.bandcamp.com/album/an-album',
                'https://codepen.io/team/pen/PNaGbb',
                'https://example.org/papers/paper.pdf',
                '![](https://youtu.be/dQw4w9WgXcQ)',
            ].join('\n\n'),
        })
        await frames(3)
        const shown = cards(container)
        expect(shown.map((c) => c.dataset.provider)).toEqual(['YouTube', 'Vimeo', 'SoundCloud', 'Bandcamp', 'CodePen', 'PDF', 'YouTube'])
        expect(shown.map((c) => c.querySelector('.ezco-mde-player-label')?.textContent)).toEqual([
            'dQw4w9WgXcQ',
            '76979871',
            'artist · a-track',
            'artist · an album',
            'team · PNaGbb',
            'paper.pdf · example.org',
            'dQw4w9WgXcQ',
        ])
        // Under the tests' COEP, Firefox cannot frame a provider's page: the card
        // says so (`playerBlockedHere`); Chromium's `credentialless` frame can.
        const blocked = window.crossOriginIsolated && !('credentialless' in HTMLIFrameElement.prototype)
        expect(shown[0].querySelector('.ezco-mde-player-host')?.textContent).toBe(blocked ? 'This page blocks embedded players: opens www.youtube-nocookie.com in a new tab' : 'Loads from www.youtube-nocookie.com when pressed')
        // The image syntax draws no `<img>` for a provider's page.
        expect(container.querySelector('.ezco-mde-image img')).toBeNull()
        expect(container.querySelectorAll('iframe').length).toBe(0)
        await new Promise((r) => setTimeout(r, 300))
        expect(providerHits()).toBe(0)
    })
})

describe('Pressing a card', () => {
    const note = 'Above.\n\nhttps://player.test/watch/abc\n\nBelow.'
    const editorWith = async (content = note) => {
        const made = make({ content, embeds: { providers: [local] } })
        await frames()
        return made
    }

    it('loads nothing until a click, then the sandboxed player; Escape unloads it', async () => {
        const { container } = await editorWith()
        const card = container.querySelector<HTMLElement>('.ezco-mde-player-card')!
        expect(card).not.toBeNull()
        await new Promise((r) => setTimeout(r, 300))
        expect(container.querySelectorAll('iframe').length).toBe(0)
        expect(playerHits()).toBe(0)

        const loaded = loadsUnder(container)
        await userEvent.click(card)
        const frame = container.querySelector<HTMLIFrameElement>('.ezco-mde-player iframe')!
        expect(frame).not.toBeNull()
        // The default sandbox, less `allow-same-origin`: this player is
        // served from the note's own origin.
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-presentation')
        expect(frame.getAttribute('src')).toBe(`${PLAYER}?id=abc`)
        expect(frame.referrerPolicy).toBe('no-referrer')
        expect(frame.getAttribute('loading')).toBe('lazy')
        await waitFor(() => loaded.includes(frame), 3000)
        expect(playerHits()).toBe(1)
        // The player's shape: 16:9 across the column.
        const box = frame.getBoundingClientRect()
        expect(Math.abs(box.width / box.height - 16 / 9)).toBeLessThan(0.05)
        // No bar over it (mission 4): Escape is the way back to the card.
        expect(container.querySelector('.ezco-mde-player-bar')).toBeNull()

        await userEvent.keyboard('{Escape}')
        expect(container.querySelectorAll('iframe').length).toBe(0)
        expect(document.activeElement).toBe(container.querySelector('.ezco-mde-player-card'))
    })

    it('is reached and pressed from the keyboard, and left again by the arrows', async () => {
        const { editor, container } = await editorWith()
        editor.commands.focus()
        editor.commands.setTextSelection(posOf(editor, 'https://player.test') + 'https://player.test/watch/abc'.length)
        // Tiptap's focus lands a frame later (and the link popover opens on
        // the caret in the URL): the key once raced both.
        await waitFor(() => editor.view.hasFocus(), 2000)
        await frames()
        await userEvent.keyboard('{ArrowDown}')
        const card = container.querySelector<HTMLElement>('.ezco-mde-player-card')!
        expect(document.activeElement).toBe(card)
        expect(playerHits()).toBe(0)
        const loaded = loadsUnder(container)
        await userEvent.keyboard('{Enter}')
        const frame = container.querySelector<HTMLIFrameElement>('.ezco-mde-player iframe')!
        expect(frame.getAttribute('src')).toBe(`${PLAYER}?id=abc`)
        await waitFor(() => loaded.includes(frame), 3000)
        expect(playerHits()).toBe(1)
        await userEvent.keyboard('{Escape}')
        expect(container.querySelector('iframe')).toBeNull()
        // Down from the card: the next block; up: the URL's line.
        await userEvent.keyboard('{ArrowDown}')
        expect(editor.view.hasFocus()).toBe(true)
        expect(editor.state.selection.$from.parent.textContent).toBe('Below.')
        await userEvent.keyboard('{ArrowUp}')
        expect(document.activeElement).toBe(card)
        await userEvent.keyboard('{ArrowUp}')
        expect(editor.view.hasFocus()).toBe(true)
        expect(editor.state.selection.$from.parent.textContent).toBe('https://player.test/watch/abc')
        // Space presses it too.
        await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard(' ')
        expect(container.querySelector('iframe')).not.toBeNull()
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it('keeps a loaded player while the note is edited elsewhere', async () => {
        const { editor, container } = await editorWith()
        const loaded = loadsUnder(container)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-player-card')!)
        const frame = container.querySelector('iframe')!
        await waitFor(() => loaded.includes(frame), 3000)
        editor.commands.insertContentAt(1, 'More ')
        editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' still')
        await frames()
        await new Promise((r) => setTimeout(r, 200))
        expect(container.querySelector('iframe')).toBe(frame)
        expect(loaded.length).toBe(1)
        expect(playerHits()).toBe(1)
    })

    it('presses a card held as an image, by click and by Enter on the selected image', async () => {
        const { editor, container } = await editorWith('![The talk](https://player.test/watch/xyz)')
        const card = container.querySelector<HTMLElement>('.ezco-mde-image .ezco-mde-player-card')!
        expect(card.querySelector('.ezco-mde-player-label')?.textContent).toBe('The talk')
        expect(container.querySelector('.ezco-mde-image img')).toBeNull()
        expect(playerHits()).toBe(0)
        editor.commands.focus()
        editor.commands.setNodeSelection(1)
        await userEvent.keyboard('{Enter}')
        expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${PLAYER}?id=xyz`)
        // The loaded player takes the focus (a frame after the Enter, which
        // ProseMirror's own focus may come back over): Escape there gives
        // the card back.
        await waitFor(() => !!document.activeElement?.classList.contains('ezco-mde-player'), 2000)
        await userEvent.keyboard('{Escape}')
        expect(container.querySelector('iframe')).toBeNull()
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-player-card')!)
        expect(container.querySelector('iframe')).not.toBeNull()
        expect(getMarkdownContent(editor)).toBe('![The talk](https://player.test/watch/xyz)')
    })
})

describe('Who decides', () => {
    it('honours the host’s list: its own providers, none of the others; `[]` for none', async () => {
        const content = 'https://player.test/watch/abc\n\nhttps://youtu.be/dQw4w9WgXcQ'
        const { container } = make({ content, embeds: { providers: [local] } })
        const { container: none } = make({ content, embeds: { providers: [] } })
        const { container: all } = make({ content })
        await frames()
        expect(cards(container).map((c) => c.dataset.provider)).toEqual(['Local'])
        expect(cards(none)).toEqual([])
        expect(cards(all).map((c) => c.dataset.provider)).toEqual(['YouTube'])
    })

    it('with `embeds.players` off, a URL stays a link and an image of one a quiet card', async () => {
        const { editor, container } = make({ content: 'https://youtu.be/dQw4w9WgXcQ\n\n![](https://youtu.be/dQw4w9WgXcQ)' })
        const settings = (editor.storage as any).settings
        await settings.ready
        await frames()
        expect(cards(container).length).toBe(2)
        await settings.set('embeds.players', false)
        await waitFor(() => cards(container).length === 0, 2000)
        expect(container.querySelector('.ezco-mde-body p a')?.getAttribute('href')).toBe('https://youtu.be/dQw4w9WgXcQ')
        const quiet = container.querySelector('.ezco-mde-image .ezco-mde-media-card')!
        expect(quiet.textContent).toBe('https://youtu.be/dQw4w9WgXcQ')
        expect(container.querySelector('.ezco-mde-image img')).toBeNull()
        expect(getMarkdownContent(editor)).toBe('https://youtu.be/dQw4w9WgXcQ\n\n![](https://youtu.be/dQw4w9WgXcQ)')
        await settings.set('embeds.players', true)
        await waitFor(() => cards(container).length === 2, 2000)
        expect(providerHits()).toBe(0)
    })
})

describe('Video, audio and PDFs from the vault', () => {
    it('plays a video and a track from the vault’s bytes, sized by the alt or alias, and shows a PDF', async () => {
        const [clip, talk, paper] = await Promise.all([bytesOf(clipUrl), bytesOf(talkUrl), bytesOf(paperUrl)])
        const { container, settings } = await openVault(
            {
                'notes/n.md': '# N\n\n![a clip|400](../media/clip.mp4)\n\n![[clip.mp4|300]]\n\n![talk](../media/talk.mp3)\n\n![[talk.mp3]]\n\n![[paper.pdf]]',
                'media/clip.mp4': clip,
                'media/talk.mp3': talk,
                'media/paper.pdf': paper,
            },
            { path: 'notes/n.md', services: ['resolver'], size: { width: 900 } },
        )
        const videos = () => [...container.querySelectorAll<HTMLVideoElement>('video')]
        const audios = () => [...container.querySelectorAll<HTMLAudioElement>('audio')]
        await waitFor(() => videos().length === 2 && audios().length === 2 && !!container.querySelector('.ezco-mde-media--pdf'), 5000)
        for (const el of [...videos(), ...audios()]) {
            expect(el.controls).toBe(true)
            expect(el.src.startsWith('blob:')).toBe(true)
        }
        expect(videos()[0].style.width).toBe('400px')
        expect(videos()[1].style.width).toBe('300px')
        await waitFor(() => videos().every((v) => v.readyState >= 1) && audios().every((a) => a.readyState >= 1), 5000)
        expect(Math.round(videos()[0].duration)).toBe(2)
        expect(Math.round(audios()[0].duration)).toBe(2)
        expect(Math.round(videos()[0].getBoundingClientRect().width)).toBe(400)
        // 320×180 at 400 wide.
        expect(Math.round(videos()[0].getBoundingClientRect().height)).toBe(225)
        const pdf = container.querySelector<HTMLIFrameElement>('.ezco-mde-media--pdf')!
        // A `data:` URL: the frame's document has an opaque origin.
        expect(pdf.src.startsWith('data:application/pdf;base64,')).toBe(true)
        expect(pdf.hasAttribute('sandbox')).toBe(false)
        expect(pdf.getBoundingClientRect().height).toBeGreaterThan(300)

        // `embeds.media` off: a quiet card naming each file.
        await settings!.ready
        await settings!.set('embeds.media', false)
        await waitFor(() => videos().length === 0 && audios().length === 0 && !container.querySelector('.ezco-mde-media--pdf'), 3000)
        expect([...container.querySelectorAll('.ezco-mde-media-card')].map((c) => c.textContent)).toEqual(['clip.mp4', 'talk.mp3'])
        expect([...container.querySelectorAll('.ezco-mde-embed--file')].map((c) => c.textContent)).toEqual(['clip.mp4', 'talk.mp3', 'paper.pdf'])
    })

    it('loads nothing of a video on the web until it is played', async () => {
        const { container } = make({ content: '![a clip](https://example.org/clip.mp4)' })
        await frames()
        const video = container.querySelector('video')!
        expect(video.preload).toBe('none')
        await new Promise((r) => setTimeout(r, 300))
        expect(providerHits()).toBe(0)
    })
})

describe('The built-in providers', () => {
    const src = (url: string) => {
        const found = matchProvider(DEFAULT_EMBED_PROVIDERS, url)
        return found ? { name: found.provider.name, src: found.provider.src(found.match), aspect: aspectOf(found.provider, found.match) } : null
    }

    it('reads each provider’s URLs and builds its privacy-minded player', () => {
        expect(src('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s')).toEqual({ name: 'YouTube', src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&start=90', aspect: 16 / 9 })
        expect(src('https://youtu.be/dQw4w9WgXcQ?t=42')?.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&start=42')
        expect(src('https://youtube.com/shorts/abcdefghijk')).toEqual({ name: 'YouTube', src: 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1', aspect: 9 / 16 })
        expect(src('https://vimeo.com/76979871')?.src).toBe('https://player.vimeo.com/video/76979871?dnt=1&autoplay=1')
        expect(src('https://vimeo.com/76979871/abcdef1234')?.src).toBe('https://player.vimeo.com/video/76979871?dnt=1&autoplay=1&h=abcdef1234')
        expect(src('https://soundcloud.com/artist/a-track')).toEqual({ name: 'SoundCloud', src: 'https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fartist%2Fa-track&auto_play=true&visual=false&show_comments=false', aspect: { height: 166 } })
        expect(src('https://soundcloud.com/artist/sets/a-set')?.aspect).toEqual({ height: 450 })
        expect(src('https://bandcamp.com/EmbeddedPlayer/album=123/size=large/')?.src).toContain('https://bandcamp.com/EmbeddedPlayer/album=123/size=large/bgcol=ffffff/')
        // In the note's colours, when pressed.
        const player = matchProvider(DEFAULT_EMBED_PROVIDERS, 'https://bandcamp.com/EmbeddedPlayer/track=7/')!
        expect(player.provider.src(player.match, { dark: true, colors: { background: '1e1e1e', text: 'e4e4e7', accent: '4aa3ff' } })).toBe('https://bandcamp.com/EmbeddedPlayer/track=7/size=large/bgcol=1e1e1e/linkcol=4aa3ff/artwork=small/tracklist=false/transparent=true/')
        expect(src('https://artist.bandcamp.com/track/a-track')?.src).toBe('https://artist.bandcamp.com/track/a-track')
        expect(src('https://codepen.io/team/pen/PNaGbb')?.src).toBe('https://codepen.io/team/embed/PNaGbb?default-tab=result')
        expect(src('https://codepen.io/team/codepen/pen/PNaGbb')?.src).toBe('https://codepen.io/team/codepen/embed/PNaGbb?default-tab=result')
        expect(src('https://example.org/papers/paper.pdf')?.src).toBe('https://example.org/papers/paper.pdf')
        // A PDF from the web and a Bandcamp page open in a tab; the rest play here.
        const tab = (url: string) => {
            const found = matchProvider(DEFAULT_EMBED_PROVIDERS, url)!
            return opensInTab(found.provider, found.match)
        }
        expect(['https://example.org/papers/paper.pdf', 'https://artist.bandcamp.com/track/a-track', 'https://bandcamp.com/EmbeddedPlayer/album=1/', 'https://youtu.be/dQw4w9WgXcQ'].map(tab)).toEqual([true, true, false, false])
        // Not players: a channel, a profile, a search, a page.
        for (const url of ['https://www.youtube.com/@channel', 'https://vimeo.com/channels/staffpicks', 'https://soundcloud.com/artist', 'https://soundcloud.com/discover/sets', 'https://artist.bandcamp.com/', 'https://codepen.io/team', 'https://example.com/a', 'ftp://example.org/a.pdf']) {
            expect(src(url)).toBeNull()
        }
    })

    it('sandboxes every player, and sends no referrer but to YouTube', () => {
        for (const provider of DEFAULT_EMBED_PROVIDERS) {
            if (provider.name === 'PDF') expect(provider.opensInTab).toBe(true)
            else expect(provider.sandbox).toMatch(/^allow-scripts allow-same-origin/)
            expect(provider.referrerPolicy ?? 'no-referrer').toBe(provider.name === 'YouTube' ? 'strict-origin-when-cross-origin' : 'no-referrer')
        }
    })
})

describe('Cards that open a tab', () => {
    it('opens a PDF from the web and a Bandcamp page in a tab, framing nothing', async () => {
        const opened: unknown[][] = []
        const open = window.open
        window.open = ((...args: unknown[]) => (opened.push(args), null)) as typeof window.open
        try {
            const { container } = make({ content: 'https://example.org/papers/paper.pdf\n\nhttps://artist.bandcamp.com/album/an-album' })
            await frames()
            const [pdf, page] = cards(container)
            expect(pdf.dataset.opens).toBe('tab')
            expect(pdf.querySelector('.ezco-mde-player-host')?.textContent).toBe('Opens example.org in a new tab')
            await userEvent.click(pdf.querySelector<HTMLElement>('.ezco-mde-player-card')!)
            await userEvent.click(page.querySelector<HTMLElement>('.ezco-mde-player-card')!)
            expect(opened).toEqual([
                ['https://example.org/papers/paper.pdf', '_blank', 'noopener,noreferrer'],
                ['https://artist.bandcamp.com/album/an-album', '_blank', 'noopener,noreferrer'],
            ])
            expect(container.querySelector('iframe')).toBeNull()
            expect(providerHits()).toBe(0)
        } finally {
            window.open = open
        }
    })
})

describe('The rule’s cases', () => {
    it('asks a case added after the player’s, which may draw its card once its data is in', async () => {
        const { editor, container } = make({ content: 'https://example.com/a/page\n\nhttps://youtu.be/dQw4w9WgXcQ\n\nhttps://example.com/elsewhere' })
        await frames()
        const asked: string[] = []
        let ready = false
        const preview: OwnLineCase = (_editor, href) => {
            asked.push(href)
            if (!ready || !href.includes('example.com')) return null
            return {
                key: `preview:${href}`,
                widget: () => {
                    const card = document.createElement('span')
                    card.className = 'test-preview'
                    card.tabIndex = 0
                    card.textContent = href
                    return card
                },
            }
        }
        const remove = addOwnLineCase(editor, preview)
        // Asked for the URLs no player took; nothing to draw yet.
        expect(asked).toEqual(['https://example.com/a/page', 'https://example.com/elsewhere'])
        expect(container.querySelectorAll('.test-preview').length).toBe(0)
        ready = true
        redrawOwnLines(editor.view)
        await frames(1)
        expect([...container.querySelectorAll('.test-preview')].map((c) => c.textContent)).toEqual(['https://example.com/a/page', 'https://example.com/elsewhere'])
        expect(cards(container).map((c) => c.dataset.provider)).toEqual(['YouTube'])
        // The keyboard reaches it as it reaches a player's card.
        editor.commands.focus()
        editor.commands.setTextSelection(posOf(editor, 'https://example.com/a') + 3)
        await userEvent.keyboard('{ArrowDown}')
        expect(document.activeElement?.className).toContain('test-preview')
        remove()
        await frames(1)
        expect(container.querySelectorAll('.test-preview').length).toBe(0)
        expect(getMarkdownContent(editor)).toBe('https://example.com/a/page\n\nhttps://youtu.be/dQw4w9WgXcQ\n\nhttps://example.com/elsewhere')
    })

    it('leaves no empty line under a card', async () => {
        const { container } = make({ content: 'https://youtu.be/dQw4w9WgXcQ\n\nAfter.' })
        await frames()
        const card = cards(container)[0]
        const p = card.closest('p')!
        // The paragraph ends with the card (its margin collapses through):
        // no line after it.
        expect(Math.abs(p.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom)).toBeLessThan(1)
        for (const el of p.querySelectorAll('.ProseMirror-separator, .ProseMirror-trailingBreak')) expect(getComputedStyle(el).display).toBe('none')
    })
})
