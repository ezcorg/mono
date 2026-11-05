// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { clip, frames, getMarkdownContent, tick, trackEditors, waitFor } from '../../../test/utils'
import { DEFAULT_EMBED_PROVIDERS, aspectOf, embedSnippet, matchProvider } from './embed-providers'

/**
 * iframe embeds (mission 2, 1c): the providers added (Spotify, Apple Music,
 * Loom, Figma), a platform's `<iframe>` code mapped back to its URL, the
 * `/embed` command's prompt, and a snippet pasted into the note. Driven by
 * real keys; nothing here reaches a provider.
 */
const { make } = trackEditors()

const prompt = () => document.querySelector<HTMLFormElement>('.ezco-mde-embed-prompt')
const promptInput = () => prompt()!.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')!
const notice = () => prompt()?.querySelector<HTMLElement>('.ezco-mde-embed-prompt-notice') ?? null

/** Requests to any provider's hosts since the test began. */
const providerHits = () =>
    performance.getEntriesByType('resource').filter((e) => /spotify|apple\.com|loom|figma|youtube|vimeo|soundcloud/.test(new URL(e.name).hostname)).length

beforeEach(() => {
    performance.setResourceTimingBufferSize(100000)
    performance.clearResourceTimings()
    document.querySelectorAll('.ezco-mde-embed-prompt').forEach((p) => p.closest('[data-tippy-root]')?.remove())
})

const TRACK = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'

describe('The providers added', () => {
    const cases: [string, string, string, string | { height: number } | number][] = [
        [TRACK, 'Spotify', 'https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT?utm_source=generator', { height: 152 }],
        ['https://open.spotify.com/intl-de/album/1DFixLWuPkv3KT3TnV35m3?si=abc', 'Spotify', 'https://open.spotify.com/embed/album/1DFixLWuPkv3KT3TnV35m3?utm_source=generator', { height: 352 }],
        ['https://open.spotify.com/episode/512ojhOuo1ktJprKbVcKyQ', 'Spotify', 'https://open.spotify.com/embed/episode/512ojhOuo1ktJprKbVcKyQ?utm_source=generator', { height: 152 }],
        ['https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', 'Spotify', 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M?utm_source=generator', { height: 352 }],
        ['https://music.apple.com/us/album/the-dark-side-of-the-moon/1065973699?i=1065973704', 'Apple Music', 'https://embed.music.apple.com/us/album/the-dark-side-of-the-moon/1065973699?i=1065973704', { height: 175 }],
        ['https://music.apple.com/gb/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb', 'Apple Music', 'https://embed.music.apple.com/gb/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb', { height: 450 }],
        ['https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184', 'Loom', 'https://www.loom.com/embed/0281766fa2d04bb788eaf19e65135184?autoplay=1', 16 / 9],
        ['https://www.figma.com/design/Abc123DEF4567890/My-design?node-id=0-1', 'Figma', `https://www.figma.com/embed?embed_host=ezco&url=${encodeURIComponent('https://www.figma.com/design/Abc123DEF4567890/My-design?node-id=0-1')}`, { height: 450 }],
    ]

    it.each(cases)('%s is %s’s, its player computed from the URL alone', (url, name, src, aspect) => {
        const found = matchProvider(DEFAULT_EMBED_PROVIDERS, url)!
        expect(found.provider.name).toBe(name)
        expect(found.provider.src(found.match)).toBe(src)
        expect(aspectOf(found.provider, found.match)).toEqual(aspect)
        expect(found.provider.sandbox).toContain('allow-scripts')
        expect(found.provider.sandbox).not.toContain('allow-top-navigation')
    })

    it('a malformed escape in a Figma file’s name or a PDF’s does not throw: the segment is the label as written', () => {
        const figma = matchProvider(DEFAULT_EMBED_PROVIDERS, 'https://www.figma.com/design/Abc123DEF4567890/My-%E0%A4%A')!
        expect(figma.provider.name).toBe('Figma')
        expect(figma.match.label).toBe('My %E0%A4%A')
        const pdf = matchProvider(DEFAULT_EMBED_PROVIDERS, 'https://example.org/%E0%A4%A.pdf')!
        expect(pdf.provider.name).toBe('PDF')
        expect(pdf.match.label).toBe('%E0%A4%A.pdf · example.org')
    })

    it('a note holding such a URL as `![](url)` draws its card (nothing throws)', async () => {
        const { container } = make({ content: '![](https://www.figma.com/design/Abc123DEF4567890/My-%E0%A4%A)' })
        await frames(2)
        expect(container.querySelector<HTMLElement>('.ezco-mde-player')?.dataset.provider).toBe('Figma')
    })

    it('Spotify’s frame allows what its player asks for', () => {
        const found = matchProvider(DEFAULT_EMBED_PROVIDERS, TRACK)!
        expect(found.provider.allow).toBe('autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture')
    })

    it.each(['https://open.spotify.com/user/someone', 'https://open.spotify.com/track/short', 'https://music.apple.com/us/browse', 'https://www.loom.com/looms', 'https://www.figma.com/community'])('%s is no player', (url) => {
        expect(matchProvider(DEFAULT_EMBED_PROVIDERS, url)).toBeNull()
    })
})

describe('A player of a fixed height', () => {
    it('gets that height for its frame, the box’s border on top (Spotify’s compact player needs its 152 px)', async () => {
        const local = { name: 'Local', match: (url: URL) => (url.hostname === 'player.test' ? { id: 'a' } : null), src: () => '/src/test/fixtures/media/player.html', aspect: { height: 152 } }
        const { container } = make({ content: 'https://player.test/a', embeds: { providers: [local] } })
        await frames(2)
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-player-card')!)
        const frame = container.querySelector<HTMLIFrameElement>('.ezco-mde-player iframe')!
        expect(frame.getBoundingClientRect().height).toBeCloseTo(152, 0)
    })
})

describe('A platform’s embed code, mapped back to its URL', () => {
    const snippets: [string, string][] = [
        ['<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ?si=x" title="YouTube video player" frameborder="0" allowfullscreen></iframe>', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
        ['<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90"></iframe>', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s'],
        ['<iframe style="border-radius:12px" src="https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT?utm_source=generator" width="100%" height="352" frameBorder="0" allowfullscreen="" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe>', TRACK],
        ['<iframe src="https://player.vimeo.com/video/76979871?h=8272103f6e&amp;badge=0" allow="autoplay"></iframe>', 'https://vimeo.com/76979871/8272103f6e'],
        ['<iframe width="100%" height="166" scrolling="no" frameborder="no" allow="autoplay" src="https://w.soundcloud.com/player/?url=https%3A//soundcloud.com/forss/flickermood&color=%23ff5500"></iframe>', 'https://soundcloud.com/forss/flickermood'],
        ['<iframe width="100%" height="166" src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/293&amp;color=%23ff5500"></iframe><div>credits</div>', 'https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F293'],
        ['<iframe allow="autoplay *; encrypted-media *;" height="175" src="https://embed.music.apple.com/us/album/the-dark-side-of-the-moon/1065973699?i=1065973704"></iframe>', 'https://music.apple.com/us/album/the-dark-side-of-the-moon/1065973699?i=1065973704'],
        ['<iframe src="https://www.loom.com/embed/0281766fa2d04bb788eaf19e65135184" frameborder="0"></iframe>', 'https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184'],
        ['<iframe height="300" src="https://codepen.io/team/codepen/embed/PNaGbb?default-tab=result"></iframe>', 'https://codepen.io/team/codepen/pen/PNaGbb'],
        ['<iframe style="border: 1px solid rgba(0, 0, 0, 0.1);" width="800" height="450" src="https://www.figma.com/embed?embed_host=share&url=https%3A%2F%2Fwww.figma.com%2Fdesign%2FAbc123DEF4567890%2FMy-design" allowfullscreen></iframe>', 'https://www.figma.com/design/Abc123DEF4567890/My-design'],
        ['<iframe style="border: 0; width: 100%; height: 120px;" src="https://bandcamp.com/EmbeddedPlayer/album=2162872411/size=large/bgcol=ffffff/linkcol=0687f5/tracklist=false/artwork=small/transparent=true/" seamless></iframe>', 'https://bandcamp.com/EmbeddedPlayer/album=2162872411/'],
    ]

    it.each(snippets)('%s → %s', (snippet, url) => {
        expect(embedSnippet(DEFAULT_EMBED_PROVIDERS, snippet)).toMatchObject({ url })
        // And the URL it comes to is the same provider's again.
        expect(matchProvider(DEFAULT_EMBED_PROVIDERS, url)).not.toBeNull()
    })

    it('refuses a frame no provider knows, and reads nothing else as a snippet', () => {
        expect(embedSnippet(DEFAULT_EMBED_PROVIDERS, '<iframe src="https://evil.example/x"></iframe>')).toEqual({ refused: 'evil.example' })
        expect(embedSnippet(DEFAULT_EMBED_PROVIDERS, 'https://www.youtube.com/embed/dQw4w9WgXcQ')).toBeNull()
        expect(embedSnippet(DEFAULT_EMBED_PROVIDERS, '<div><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe></div>')).toBeNull()
    })
})

describe('The Markdown forms', () => {
    it.each([`![](${TRACK})`, `![A song](${TRACK})`, TRACK, `Listen: ${TRACK} today.`, '![](https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184)'])('round-trips %j byte for byte', async (md) => {
        const { editor } = make({ content: md })
        await frames()
        expect(getMarkdownContent(editor)).toBe(md)
    })

    it('draws a Spotify URL on its own line and in `![](url)` as Spotify’s card, asking Spotify for nothing', async () => {
        const { container } = make({ content: `${TRACK}\n\n![The song](${TRACK})` })
        await frames(2)
        const cards = [...container.querySelectorAll<HTMLElement>('.ezco-mde-player')]
        expect(cards.map((c) => c.dataset.provider)).toEqual(['Spotify', 'Spotify'])
        expect(cards[1].querySelector('.ezco-mde-player-label')?.textContent).toBe('The song')
        expect(container.querySelectorAll('iframe').length).toBe(0)
        await tick(200)
        expect(providerHits()).toBe(0)
    })
})

describe('/embed', () => {
    /** An editor with the caret in an empty paragraph after "Intro.", the
     *  prompt opened by typing `/embed` and Enter. */
    const openPrompt = async (options = {}) => {
        const made = make({ content: 'Intro.', ...options })
        await frames()
        made.editor.commands.focus('end')
        await userEvent.keyboard('{Enter}/embed')
        await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu, .ezco-mde-suggestion-menu, [data-tippy-root]'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!prompt() && document.activeElement === promptInput(), 2000)
        return made
    }

    it('is a slash command named Embed with its description', async () => {
        const { defaultSlashCommands } = await import('../commands')
        const embed = defaultSlashCommands.find((c) => c.title === 'Embed')!
        expect(embed.description).toBe('A player or page from YouTube, Spotify, Vimeo, SoundCloud… loaded when pressed')
    })

    it('opens a prompt under the caret; a provider’s URL and Enter put `![](url)` in the note, drawn as its card', async () => {
        const { editor, container } = await openPrompt()
        // Nothing written yet: the `/embed` is gone, the paragraph empty.
        expect(getMarkdownContent(editor)).toBe('Intro.')
        expect(promptInput().placeholder).toBe('Paste a link or embed code…')
        // Under the caret's line.
        const caret = editor.view.coordsAtPos(editor.state.selection.from)
        expect(prompt()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(caret.bottom - 1)
        await userEvent.keyboard(`${TRACK}{Enter}`)
        await waitFor(() => !prompt(), 2000)
        expect(getMarkdownContent(editor)).toBe(`Intro.\n\n![](${TRACK})`)
        await waitFor(() => container.querySelector<HTMLElement>('.ezco-mde-player')?.dataset.provider === 'Spotify', 2000)
        expect(container.querySelectorAll('iframe').length).toBe(0)
        await waitFor(() => editor.view.hasFocus())
    })

    it('maps an embed code typed into it back to the provider’s URL', async () => {
        const { editor } = await openPrompt()
        await userEvent.keyboard('<iframe width="560" src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>{Enter}')
        await waitFor(() => !prompt(), 2000)
        expect(getMarkdownContent(editor)).toBe('Intro.\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)')
    })

    it('puts any other URL on its own line as a bare link (a preview card’s place)', async () => {
        const { editor } = await openPrompt()
        await userEvent.keyboard('https://example.com/a-page{Enter}')
        await waitFor(() => !prompt(), 2000)
        expect(getMarkdownContent(editor)).toBe('Intro.\n\nhttps://example.com/a-page')
    })

    it('typed at the end of a list item’s text, puts the embed inside the item, not after the list', async () => {
        const { editor, container } = make({ content: '- First item\n- Second' })
        await frames()
        editor.commands.focus(1 + 1 + 1 + 'First item'.length)
        await userEvent.keyboard(' /embed')
        await waitFor(() => !!document.querySelector('[data-tippy-root]'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!prompt() && document.activeElement === promptInput(), 2000)
        await userEvent.keyboard(`${TRACK}{Enter}`)
        await waitFor(() => !prompt(), 2000)
        const item = container.querySelector('.ezco-mde-body li')!
        expect(item.querySelector('.ezco-mde-player')).not.toBeNull()
        const list = editor.state.doc.firstChild!
        expect(list.childCount).toBe(2)
        expect(list.firstChild!.childCount).toBe(2)
        expect(list.firstChild!.child(1).firstChild!.attrs.src).toBe(TRACK)
        expect(getMarkdownContent(editor)).toContain(`![](${TRACK})`)
        expect(getMarkdownContent(editor).trim().endsWith('- Second')).toBe(true)
    })

    it('typed in the middle of a sentence, splits it around the embed', async () => {
        const { editor } = make({ content: 'Before after.' })
        await frames()
        editor.commands.focus(1 + 'Before'.length)
        await userEvent.keyboard(' /embed')
        await waitFor(() => !!document.querySelector('[data-tippy-root]'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!prompt() && document.activeElement === promptInput(), 2000)
        await userEvent.keyboard(`${TRACK}{Enter}`)
        await waitFor(() => !prompt(), 2000)
        const blocks: string[] = []
        editor.state.doc.forEach((b) => blocks.push(b.firstChild?.type.name === 'image' ? `image ${b.firstChild.attrs.src}` : b.textContent.trim()))
        expect(blocks).toEqual(['Before', `image ${TRACK}`, 'after.'])
    })

    it('refuses an embed code for an unknown host with a quiet line, writing nothing; Escape closes it', async () => {
        const { editor } = await openPrompt()
        await userEvent.keyboard('<iframe src="https://tracker.example/frame"></iframe>{Enter}')
        await waitFor(() => !!notice() && !notice()!.hidden, 2000)
        expect(notice()!.textContent).toBe('No player is known for tracker.example: nothing embedded.')
        expect(getMarkdownContent(editor)).toBe('Intro.')
        expect(document.querySelectorAll('iframe').length).toBe(0)
        // Not a URL at all.
        await userEvent.keyboard('{Control>}a{/Control}just words{Enter}')
        expect(notice()!.textContent).toBe('Paste a link (https://…) or a platform’s embed code.')
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !prompt(), 2000)
        expect(getMarkdownContent(editor)).toBe('Intro.')
        await waitFor(() => editor.view.hasFocus())
    })
})

describe('An embed code pasted into the note', () => {
    it('becomes `![](url)` when a provider knows its `src`', async () => {
        const { editor, container } = make({ content: 'Intro.' })
        await frames()
        editor.commands.focus('end')
        await userEvent.keyboard('{Enter}')
        const pasted = clip(editor.view.dom, 'paste', { text: '<iframe src="https://open.spotify.com/embed/album/1DFixLWuPkv3KT3TnV35m3?utm_source=generator" height="352"></iframe>' })
        expect(pasted.handled).toBe(true)
        expect(getMarkdownContent(editor)).toBe('Intro.\n\n![](https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3)')
        await waitFor(() => container.querySelector<HTMLElement>('.ezco-mde-player')?.dataset.provider === 'Spotify', 2000)
    })

    it('is refused when none does: nothing pasted, the prompt says why', async () => {
        const { editor } = make({ content: 'Intro.' })
        await frames()
        editor.commands.focus('end')
        const pasted = clip(editor.view.dom, 'paste', { text: '<iframe src="https://tracker.example/frame"></iframe>' })
        expect(pasted.handled).toBe(true)
        expect(getMarkdownContent(editor)).toBe('Intro.')
        await waitFor(() => !!notice() && !notice()!.hidden, 2000)
        expect(notice()!.textContent).toContain('tracker.example')
        expect(document.querySelectorAll('.ezco-mde-body iframe').length).toBe(0)
    })
})

describe('With link previews', () => {
    it('fetches nothing for a provider’s URL (its card is computed), and draws the preview card for any other', async () => {
        const calls: string[] = []
        const host = {
            fetch: async (url: string) => {
                calls.push(url)
                return { title: 'A page', siteName: 'Example' }
            },
        }
        const { container } = make({ content: `${TRACK}\n\nhttps://example.com/page\n\n![](https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184)`, linkPreview: host })
        await waitFor(() => !!container.querySelector('.ezco-mde-link-card'), 3000)
        await tick(400)
        expect(calls).toEqual(['https://example.com/page'])
        expect([...container.querySelectorAll<HTMLElement>('.ezco-mde-player')].map((c) => c.dataset.provider)).toEqual(['Spotify', 'Loom'])
    })
})
