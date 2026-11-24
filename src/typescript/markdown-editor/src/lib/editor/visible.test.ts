// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { frames, trackEditors, waitFor } from '../../test/utils'
import cardImage from './link-preview/__fixtures__/card.svg?no-inline'
import { shareLink } from '@joinezco/vault'
import { harnessFor } from '../../test/live/people'
import { openShareDialog } from './live/share-dialog'
import { shareOf } from './live/share'
import { liveOf } from './live/live'
import { initLive } from './live/sync-plugin'
import { settingsOf } from './settings'

/**
 * What the editor draws is there to be seen: every block's glyph in the
 * gutter, a code block's toolbar and its icon, a callout's icon and title,
 * the front matter's header, a fold's chevron and ellipsis, a provider's
 * card under its URL, the indicator
 * beside the active block, and the editor's own toolbar. Each is checked
 * in a real browser for a box of some size, for being painted (no
 * `display: none`, `visibility: hidden` or zero opacity up the tree) and
 * for holding something (text, or a drawing), so a glyph that renders to
 * nothing (`</>` once taken for markup) or a style that hides a part is
 * caught here rather than by eye.
 */
const { openVault, make } = trackEditors()
const live = harnessFor()

const NOTE = [
    '---',
    'title: Seen',
    '---',
    '',
    '# Heading',
    '',
    'A paragraph of text.',
    '',
    '* A bullet',
    '',
    '1. A number',
    '',
    '- [ ] A task',
    '',
    '> A quote',
    '',
    '> [!tip] A tip',
    '> Its body.',
    '',
    '| a | b |',
    '| - | - |',
    '| 1 | 2 |',
    '',
    '```ts',
    'const answer = 42',
    '```',
    '',
    '---',
    '',
    'https://youtu.be/dQw4w9WgXcQ',
    '',
    'The last paragraph.',
].join('\n')

/** Why `el` cannot be seen, or null when it can. */
function unseen(el: Element | null, what: string): string | null {
    if (!el) return `${what}: not in the document`
    const box = el.getBoundingClientRect()
    if (box.width < 1 || box.height < 1) return `${what}: no box (${box.width}×${box.height})`
    for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.display === 'none') return `${what}: display none on ${node.tagName.toLowerCase()}.${[...node.classList].join('.')}`
        if (style.visibility === 'hidden') return `${what}: visibility hidden on ${node.tagName.toLowerCase()}`
        if (parseFloat(style.opacity) === 0) return `${what}: opacity 0 on ${node.tagName.toLowerCase()}.${[...node.classList].join('.')}`
        if (node === document.body) break
    }
    return null
}

/** `unseen`, and empty as well: nothing drawn in it (no text, no SVG, no generated content). */
function blank(el: Element | null, what: string): string | null {
    const why = unseen(el, what)
    if (why) return why
    const text = el!.textContent?.trim() ?? ''
    const drawn = !!el!.querySelector('svg')
    const before = getComputedStyle(el!, '::before').content
    const generated = before !== 'none' && before !== 'normal' && before !== '""'
    return text || drawn || generated ? null : `${what}: nothing in it`
}

describe('What the editor draws can be seen', () => {
    it('every block’s glyph, the code block’s toolbar, the callout, the front matter, a fold, the indicator and the toolbar', async () => {
        const { editor, container } = await openVault(
            { 'Seen.md': NOTE },
            { path: 'Seen.md', identity: 'theo', autoSave: true, size: { width: 900, height: 700, scroll: true }, services: ['resolver', 'index', 'search', 'files'] },
        )
        await waitFor(() => !!container.querySelector('.ezco-mde-body > .cm-editor .cm-toolbar-state-icon') && !!container.querySelector('.ezco-mde-gutter .ezco-mde-block-icon'), 5000)
        await frames(3)
        const problems: string[] = []
        const note = (why: string | null) => why && problems.push(why)

        // A glyph in the gutter for every block of the note, each with something in it.
        const glyphs = [...container.querySelectorAll<HTMLElement>('.ezco-mde-gutter .ezco-mde-block-icon')]
        expect(glyphs.length).toBe(editor.state.doc.childCount)
        for (const glyph of glyphs) note(blank(glyph, `the ${glyph.dataset.blockType} glyph`))
        expect(glyphs.find((g) => g.dataset.blockType === 'ezcodeBlock')?.textContent).toBe('</>')

        // The code block's toolbar: its icon (a glyph of the icon font) and its field.
        const code = container.querySelector<HTMLElement>('.ezco-mde-body > .cm-editor')!
        note(blank(code.querySelector('.cm-toolbar-state-icon'), 'the code block’s toolbar icon'))
        note(unseen(code.querySelector('.cm-toolbar-input'), 'the code block’s field'))
        note(unseen(code.querySelector('.cm-line'), 'the code'))

        // The callout's icon and title; the front matter's resting line (hidden
        // by default since m5: a blank line with a box, its glyph in the
        // gutter checked above), then shown, its key and its value.
        note(blank(container.querySelector('.ezco-mde-callout-icon'), 'the callout’s icon'))
        note(blank(container.querySelector('.ezco-mde-callout-title'), 'the callout’s title'))
        note(unseen(container.querySelector('.ezco-mde-fm-rest.is-hidden'), 'the front matter’s hidden line'))
        await settingsOf(editor)!.set('frontMatter.summary', 'properties')
        await waitFor(() => !!container.querySelector('.ezco-mde-fm-rest-key'), 3000)
        await frames(2)
        note(blank(container.querySelector('.ezco-mde-fm-rest'), 'the front matter’s resting line'))
        note(blank(container.querySelector('.ezco-mde-fm-rest-key'), 'the front matter’s key'))
        note(blank(container.querySelector('.ezco-mde-fm-rest-value'), 'the front matter’s value'))

        // A provider's card under its URL: the play disc, its name and label.
        note(blank(container.querySelector('.ezco-mde-player-card'), 'the provider’s card'))
        note(blank(container.querySelector('.ezco-mde-player-play')?.parentElement ?? null, 'the card’s play glyph'))
        note(unseen(container.querySelector('.ezco-mde-player-play'), 'the card’s play glyph'))
        note(blank(container.querySelector('.ezco-mde-player-name'), 'the card’s provider'))
        note(blank(container.querySelector('.ezco-mde-player-label'), 'the card’s label'))

        // The editor's own toolbar, with its icon.
        note(blank(container.querySelector('.ezco-mde-toolbar .cm-toolbar-state-icon'), 'the toolbar’s icon'))
        note(unseen(container.querySelector('.ezco-mde-toolbar .cm-toolbar-input'), 'the toolbar’s field'))

        // The indicator beside the active block, once the note is focused.
        editor.commands.focus(3)
        const indicator = container.querySelector<HTMLElement>('.ezco-mde-block-action-btn')!
        await waitFor(() => indicator.style.opacity === '1', 2000)
        note(unseen(indicator, 'the block indicator'))

        // A fold: its chevron in the gutter and its ellipsis after the line.
        const paragraph = editor.state.doc.child(2)
        expect(paragraph.type.name).toBe('paragraph')
        let at = 0
        editor.state.doc.forEach((_child, offset, i) => {
            if (i === 2) at = offset
        })
        expect(editor.commands.foldBlocks(at, at + paragraph.nodeSize)).toBe(true)
        await frames(3)
        note(blank(container.querySelector('.ezco-mde-block-icon.is-fold'), 'the fold’s chevron'))
        note(blank(container.querySelector('.ezco-mde-fold-ellipsis'), 'the fold’s ellipsis'))

        expect(problems).toEqual([])
    })

    it('a comment’s thread: its tag, the byline, the text, the tools pointed at, a reaction and React, a reply’s field, the reply field, a panel card and its quote', async () => {
        const files = {
            'Seen.md': '# Seen\n\nA paragraph worth a comment.\n',
            'comments/Seen/alice 2026-09-13 12.01.md': '![[Seen#:~:text=worth%20a%20comment]]\n\nA first word.\n',
            'comments/Seen/bob 2026-09-13 12.02.md': '![[comments/Seen/alice 2026-09-13 12.01#:~:text=A%20first%20word.]]\n\nA reply.\n',
        }
        const { editor, container } = await openVault(files, {
            path: 'Seen.md',
            identity: 'theo',
            autoSave: true,
            size: { width: 1100, height: 700, scroll: true },
            services: ['resolver', 'index', 'search', 'files', 'comments'],
            comments: { author: 'theo' },
        })
        const comments = (editor.storage as any).comments
        await waitFor(() => comments.comments().length === 1 && !!container.querySelector('.ezco-mde-body .ezco-mde-comment-tag'), 5000)
        const id = comments.comments()[0].id
        const bob = comments.comments()[0].replies[0].id
        await editor.commands.reactToComment(id, '👍')
        await waitFor(() => comments.comments()[0].reactions.length === 1, 3000)
        const problems: string[] = []
        const note = (why: string | null) => why && problems.push(why)
        note(blank(container.querySelector('.ezco-mde-body .ezco-mde-comment-tag'), 'the comment’s tag'))
        editor.commands.focusComment(id)
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card:not([hidden]) .ezco-mde-comment-reaction'), 3000)
        await frames(3)
        const card = container.querySelector<HTMLElement>('.ezco-mde-comment-card:not([hidden])')!
        const message = (cid: string) => card.querySelector<HTMLElement>(`.ezco-mde-comment-message[data-comment="${cid}"]`)!
        note(blank(card.querySelector('.ezco-mde-comment-avatar'), 'the byline’s avatar'))
        note(blank(card.querySelector('.ezco-mde-comment-author'), 'the byline’s author'))
        note(blank(card.querySelector('.ezco-mde-comment-time'), 'the byline’s time'))
        note(blank(card.querySelector('.ezco-mde-comment-body'), 'the comment’s text'))
        note(blank(card.querySelector('.ezco-mde-comment-reaction'), 'a reaction'))
        note(blank(card.querySelector('.ezco-mde-comment-reply-field'), 'the thread’s Reply… field'))
        // The tools by a byline, shown once its message is pointed at.
        await userEvent.hover(message(bob).querySelector('.ezco-mde-comment-author') as HTMLElement)
        await waitFor(() => getComputedStyle(message(bob).querySelector('.ezco-mde-comment-tools')!).opacity === '1', 2000)
        // React at the end of the reactions' row (m5 comments-3), shown too.
        await waitFor(() => getComputedStyle(message(bob).querySelector('.ezco-mde-comment-reactions > .is-react')!).opacity === '1', 2000)
        note(blank(message(bob).querySelector('.ezco-mde-comment-reactions > .is-react'), 'a reply’s React'))
        note(blank(message(bob).querySelector('.ezco-mde-comment-tool-button.is-reply'), 'a reply’s Reply'))
        note(blank(message(bob).querySelector('.ezco-mde-comment-menu-button'), 'a reply’s menu'))
        // Pressed as a person presses it (m9 U5): a script's `.click()` left
        // the focus in the note, where the test had put it, and the
        // composer takes the focus a frame later (`Composer.focus`), so an
        // Escape sent at once reached the note and closed the card, with
        // the reply still open in it (6 runs in 20 alone on a busy machine).
        await userEvent.click(message(bob).querySelector('.ezco-mde-comment-tool-button.is-reply') as HTMLButtonElement)
        await waitFor(() => !!card.querySelector('.ezco-mde-comment-reply.is-nested .ezco-mde-comment-text'), 2000)
        note(unseen(card.querySelector('.ezco-mde-comment-reply.is-nested .ezco-mde-comment-reply-field'), 'the reply’s field'))
        // Escape in the reply's field, once it holds the caret, as a
        // person sees it before pressing.
        await waitFor(() => !!document.activeElement?.closest('.ezco-mde-comment-reply.is-nested .ezco-mde-comment-reply-field'), 2000)
        // The panel's card, beside the note, not looked at (its quote and
        // its replies' count): Escape puts the composer away, then the card.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !card.querySelector('.ezco-mde-comment-reply.is-nested'), 2000)
        editor.commands.focusComment(null)
        await waitFor(() => !comments.active(), 2000)
        editor.commands.toggleCommentsPanel()
        await waitFor(() => !container.querySelector('.ezco-mde-comment-margin')!.classList.contains('is-floating'), 3000)
        await frames(3)
        note(blank(container.querySelector('.ezco-mde-comments .ezco-mde-comment-card'), 'a panel card'))
        note(blank(container.querySelector('.ezco-mde-comments .ezco-mde-comment-quoted-text'), 'a panel card’s quote'))
        note(blank(container.querySelector('.ezco-mde-comments .ezco-mde-comment-replies-summary'), 'a panel card’s reply count'))
        editor.commands.toggleCommentsPanel()
        expect(problems).toEqual([])
    })

    it('a terminal block: its tab, its icon, and the terminal, or the message saying how to get one', async () => {
        const TERMINAL = 'A shell:\n\n```terminal\n```\n\nAfter.'
        const problems: string[] = []
        const note = (why: string | null) => why && problems.push(why)
        // Without a terminal option: the message in its place.
        const refused = await openVault({ 'Shell.md': TERMINAL }, { path: 'Shell.md', size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!refused.container.querySelector('.ezco-mde-terminal-message'), 5000)
        note(blank(refused.container.querySelector('.cm-editor[data-terminal] .cm-toolbar-state-icon'), 'the terminal’s icon'))
        note(unseen(refused.container.querySelector('.cm-editor[data-terminal] .cm-toolbar-input'), 'the terminal’s tab'))
        note(blank(refused.container.querySelector('.ezco-mde-terminal-prompt'), 'the no-shell message’s prompt'))
        note(blank(refused.container.querySelector('.ezco-mde-terminal-message-line'), 'the no-shell message'))
        note(blank(refused.container.querySelector('.ezco-mde-terminal-message a'), 'the no-shell message’s link'))
        // With one: xterm's screen, with the prompt on it.
        const prompt = new TextEncoder().encode('$ ')
        const shown = await openVault({ 'Shell.md': TERMINAL }, {
            path: 'Shell.md',
            size: { width: 900, height: 700, scroll: true },
            terminal: { open: async () => ({ onOutput: (cb) => cb(prompt), write() {}, resize() {}, onExit() {}, close() {} }) },
        })
        await waitFor(() => (shown.container.querySelector('.ezco-mde-terminal .xterm-rows')?.textContent ?? '').includes('$'), 5000)
        note(blank(shown.container.querySelector('.ezco-mde-terminal .xterm-rows'), 'the terminal’s screen'))
        expect(problems).toEqual([])
    })

    it('a doodle: the sheet, its strokes, the inks, the picker, the widths, the brush, Undo, the file’s name and its mark in the gutter', async () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 480" data-doodle="1">\n<path data-author="ann" data-t="1" data-ink="blue" stroke="#2490e9" stroke-width="6" fill="none" d="M100 100L400 300"/>\n</svg>\n'
        const problems: string[] = []
        const note = (why: string | null) => why && problems.push(why)
        const { container } = await openVault({ 'Sketch.md': `A sketch:\n\n\`\`\`doodle sketch.svg\n${svg}\`\`\`\n\nAfter.`, 'sketch.svg': svg }, { path: 'Sketch.md', size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!container.querySelector('.ezco-mde-doodle-sheet g > path') && !!container.querySelector('.ezco-mde-block-icon[data-block-type="ezcodeBlock"] svg'), 5000)
        // No tab (m10 item 6a): the file's name stands in the tools' row,
        // and the gutter's mark is a drawn pencil, inside the window.
        note(blank(container.querySelector('.ezco-mde-doodle-name'), 'the doodle’s file name'))
        const mark = container.querySelector('.ezco-mde-block-icon[data-block-type="ezcodeBlock"]')
        note(blank(mark, 'the doodle’s mark in the gutter'))
        const markBox = mark!.getBoundingClientRect()
        const frame = container.querySelector('.ezco-mde-doodle')!.getBoundingClientRect()
        if (markBox.top < frame.top || markBox.bottom > frame.bottom) problems.push(`the doodle’s mark in the gutter: at ${markBox.top}, off its frame (${frame.top} to ${frame.bottom})`)
        note(blank(container.querySelector('.ezco-mde-doodle-picker'), 'the colour picker'))
        note(unseen(container.querySelector('.ezco-mde-doodle-sheet'), 'the doodle’s sheet'))
        const path = container.querySelector<SVGPathElement>('.ezco-mde-doodle-sheet g > path')!
        note(unseen(path, 'a stroke'))
        if (getComputedStyle(path).stroke === 'none') problems.push('a stroke: no colour')
        // A swatch and a width are drawn by their `::before` (a dot, a bar).
        // (A recent colour's swatch is hidden until a colour is picked.)
        for (const el of container.querySelectorAll('.ezco-mde-doodle-ink:not([hidden]), .ezco-mde-doodle-width')) {
            const what = el.getAttribute('aria-label') ?? 'a tool'
            note(unseen(el, what))
            const mark = getComputedStyle(el, '::before')
            if (parseFloat(mark.width) < 1 || parseFloat(mark.height) < 1 || mark.backgroundColor === 'rgba(0, 0, 0, 0)') problems.push(`${what}: its mark is not drawn`)
        }
        note(blank(container.querySelector('.ezco-mde-doodle-undo'), 'Undo'))
        note(blank(container.querySelector('.ezco-mde-doodle-brush-button'), 'Brush'))
        // The brush's panel, once asked for: its tips, the sliders, the tip pad.
        container.querySelector<HTMLButtonElement>('.ezco-mde-doodle-brush-button')!.click()
        await waitFor(() => !!container.querySelector('.ezco-mde-doodle-brush:not([hidden]) .ezco-mde-doodle-tip'), 3000)
        for (const el of container.querySelectorAll('.ezco-mde-doodle-tip')) note(blank(el, el.getAttribute('aria-label') ?? 'a tip'))
        for (const el of container.querySelectorAll('.ezco-mde-doodle-range input')) note(unseen(el, el.getAttribute('aria-label') ?? 'a slider'))
        note(unseen(container.querySelector('.ezco-mde-doodle-pad'), 'the tip pad'))
        expect(problems).toEqual([])
    })

    it('a link preview’s card: its site, title, description, image and ×', async () => {
        const image = new URL(cardImage, location.href).href
        const { container } = make('Intro.\n\nhttps://blog.example.com/posts/ship-it\n\nOutro.', {
            linkPreview: { fetch: async () => ({ title: 'Ship it', description: 'How we release.', image, siteName: 'The Example Blog' }) },
        })
        await waitFor(() => !!container.querySelector('.ezco-mde-link-card'), 3000)
        const card = container.querySelector<HTMLElement>('.ezco-mde-link-card')!
        await waitFor(() => (card.querySelector<HTMLImageElement>('.ezco-mde-link-card-image')?.naturalWidth ?? 0) > 0, 3000)
        const problems = [
            blank(card, 'the card'),
            blank(card.querySelector('.ezco-mde-link-card-site'), 'the card’s site'),
            blank(card.querySelector('.ezco-mde-link-card-title'), 'the card’s title'),
            blank(card.querySelector('.ezco-mde-link-card-description'), 'the card’s description'),
            unseen(card.querySelector('.ezco-mde-link-card-image'), 'the card’s image'),
        ].filter(Boolean)
        // The × is drawn but faint until the card is pointed at or focused.
        card.querySelector<HTMLElement>('.ezco-mde-link-card-link')!.focus()
        await frames(2)
        const hide = blank(card.querySelector('.ezco-mde-link-card-hide'), 'the card’s ×')
        expect([...problems, hide].filter(Boolean)).toEqual([])
    })

    it('the link popover: its input, the × in it, Apply, and the preview card with its pin', async () => {
        const image = new URL(cardImage, location.href).href
        const { editor, container } = make('[https://blog.example.com/posts/ship-it]{.nopreview}\n\nOutro.', {
            linkPreview: { fetch: async () => ({ title: 'Ship it', description: 'How we release.', image, siteName: 'The Example Blog' }) },
        })
        await frames(2)
        editor.commands.setTextSelection(4)
        const popover = () => document.querySelector<HTMLElement>('.ezco-mde-link-popover')
        // A link marked plain: "Preview" first (nothing fetched before it).
        await waitFor(() => !!popover()?.querySelector('.ezco-mde-link-popover-ask'), 3000)
        const ask = blank(popover()!.querySelector('.ezco-mde-link-popover-ask'), 'the popover’s “Preview”')
        popover()!.querySelector<HTMLElement>('.ezco-mde-link-popover-ask')!.click()
        await waitFor(() => !!popover()?.querySelector('.ezco-mde-link-card'), 3000)
        const p = popover()!
        await waitFor(() => (p.querySelector<HTMLImageElement>('.ezco-mde-link-card-image')?.naturalWidth ?? 0) > 0, 3000)
        const problems = [
            unseen(p.querySelector('.ezco-mde-link-popover-input'), 'the popover’s input'),
            blank(p.querySelector('.ezco-mde-link-popover-clear'), 'the input’s ×'),
            blank(p.querySelector('.ezco-mde-link-popover-apply'), 'the Apply glyph'),
            blank(p.querySelector('.ezco-mde-link-card-title'), 'the popover card’s title'),
            unseen(p.querySelector('.ezco-mde-link-card-image'), 'the popover card’s image'),
            blank(p.querySelector('.ezco-mde-link-popover-restore[data-kind="pin"]'), 'the popover’s pin, on the input’s line'),
            ask,
        ].filter(Boolean)
        expect(problems).toEqual([])
        void container
    })

    it('a player’s ×, on the card and on the loaded player, and the popover’s “Show player”', async () => {
        const local = { name: 'Local', match: (url: URL) => (url.hostname === 'player.test' ? { id: 'abc' } : null), src: () => '/src/test/fixtures/media/player.html', aspect: 16 / 9 }
        const { editor, container } = make('https://player.test/watch/abc\n\nOutro.', { embeds: { providers: [local] } })
        await waitFor(() => !!container.querySelector('.ezco-mde-player-card'), 3000)
        // The × is faint until the card is pointed at (or focused).
        await userEvent.hover(container.querySelector<HTMLElement>('.ezco-mde-player-card')!)
        await frames(2)
        const problems = [blank(container.querySelector('.ezco-mde-player-remove'), 'the player card’s ×')]
        container.querySelector<HTMLElement>('.ezco-mde-player-card')!.click()
        await waitFor(() => !!container.querySelector('.ezco-mde-player-frame'), 2000)
        // Loaded: no bar, the × at the frame's corner (seen while pointed at).
        await userEvent.hover(container.querySelector<HTMLElement>('.ezco-mde-player-frame')!)
        await frames(2)
        problems.push(
            blank(container.querySelector('.ezco-mde-player.is-loaded > .ezco-mde-player-remove'), 'the loaded player’s ×'),
            unseen(container.querySelector('.ezco-mde-player-frame'), 'the player’s frame'),
        )
        container.querySelector<HTMLElement>('.ezco-mde-player-remove')!.click()
        await waitFor(() => !container.querySelector('.ezco-mde-player'), 2000)
        editor.commands.setTextSelection(4)
        await waitFor(() => !!document.querySelector('.ezco-mde-link-popover-action'), 3000)
        problems.push(blank(document.querySelector('.ezco-mde-link-popover-action'), 'the popover’s “Show player”'))
        expect(problems.filter(Boolean)).toEqual([])
        document.querySelector('.ezco-mde-link-popover')?.closest('[data-tippy-root]')?.remove()
    })

    it('the vault’s preparation: its line in the toolbar, said by the host, gone at the end', async () => {
        const { editor, container } = await openVault({ 'Seen.md': '# Seen\n' }, { path: 'Seen.md', identity: 'theo' })
        await waitFor(() => !!container.querySelector('.ezco-mde-toolbar .cm-toolbar-input'), 5000)
        const { showVaultProgress } = await import('./extensions/vault-progress')
        const { testingOf } = await import('./testing')
        showVaultProgress(editor, { done: 3, total: 9 })
        const line = () => container.querySelector('.ezco-mde-toolbar .cm-search-progress')
        await waitFor(() => line()?.textContent === 'Preparing the vault… 3/9', 2000)
        await frames(2)
        expect(blank(line(), 'the preparation’s line')).toBeNull()
        expect(testingOf(editor)!.state().restore).toEqual({ done: 3, total: 9, active: true, drawn: true, error: null })
        expect(testingOf(editor)!.state().busy).toContain('restore')
        const drawn = line()
        showVaultProgress(editor, { done: 6, total: 9 })
        await waitFor(() => line()?.textContent === 'Preparing the vault… 6/9', 2000)
        // The same line, its text changed in place.
        expect(line()).toBe(drawn)
        showVaultProgress(editor, null)
        await waitFor(() => !line(), 2000)
        expect(testingOf(editor)!.state().restore).toEqual({ done: 6, total: 9, active: false, drawn: false, error: null })
        expect(testingOf(editor)!.state().busy).not.toContain('restore')
    })

    it('the history panel: an entry’s disc, name, time, words and quote, its acts, and the entry drawn in place of the note', async () => {
        const { editor, container, vault } = await openVault({ 'Seen.md': '# Seen\n\nA first line.\n' }, { path: 'Seen.md', identity: 'theo', services: ['versions'] })
        await vault.versions.head('Seen.md')
        editor.commands.focus('end')
        editor.commands.insertContent(' And a second.')
        await (editor.storage as any).persistence.save()
        const panel = (editor.storage as any).historyPanel
        // Every save its own entry.
        panel.gap = 0
        panel.open()
        await waitFor(() => panel.state().entries.length === 2 && !panel.state().busy, 5000)
        const row = container.querySelector('.ezco-mde-history-entry') as HTMLElement
        for (const [selector, what] of [
            ['.ezco-mde-history-avatar', 'the writer’s disc'],
            ['.ezco-mde-history-name', 'the writer’s name'],
            ['.ezco-mde-history-time', 'the time'],
            ['.ezco-mde-history-what', 'what it did'],
            ['.ezco-mde-history-quote', 'its words'],
        ] as const) expect(blank(row.querySelector(selector), what)).toBeNull()
        await userEvent.click(row)
        await waitFor(() => panel.state().shown !== null, 3000)
        await frames(2)
        const preview = container.querySelector('.ezco-mde-history-preview')
        expect(blank(preview?.querySelector('.ezco-mde-history-preview-head') ?? null, 'the line over the entry shown')).toBeNull()
        expect(blank(preview?.querySelector('.ezco-mde-suggestion-ins') ?? null, 'the words it put in')).toBeNull()
        for (const button of row.querySelectorAll('.ezco-mde-history-button')) expect(blank(button, button.textContent ?? 'an act')).toBeNull()
        expect(row.querySelectorAll('.ezco-mde-history-button').length).toBe(2)
    })

    // m8 C4: "Remove the title elements from every panel that has one
    // ('Document', 'Files', 'Linked from', …)". Every side panel shown at
    // once, its rows drawn, and none draws a heading: no element named a
    // title or a header, no `h1`–`h6`, no `role="heading"`, and no line of
    // the panel's own name. Each keeps its accessible name.
    it('no panel draws a heading: the outline, the files, the links, the history and the comments; each keeps its name', async () => {
        const files = {
            'Seen.md': '# Seen\n\n## A section\n\nA line linking [[Missing]].\n',
            'Other.md': '# Other\n\nSee [[Seen]].\n',
            'folder/Inner.md': '# Inner\n',
        }
        const { editor, container, vault } = await openVault(files, {
            path: 'Seen.md',
            identity: 'theo',
            services: ['resolver', 'index', 'search', 'files', 'versions'],
            size: { width: 1500, height: 800, scroll: true },
            // As the demo makes it: a title given to the outline.
            sidebar: { title: 'Document' },
            fileTree: { open: true },
            links: { panel: { open: true } },
        } as never)
        await vault.versions.head('Seen.md')
        const history = (editor.storage as any).historyPanel
        history.open()
        await waitFor(() => history.state().entries.length > 0 && !history.state().busy, 5000)
        await waitFor(() => !!container.querySelector('.ezco-mde-sidebar-link') && !!container.querySelector('.ezco-mde-files-item') && !!container.querySelector('.ezco-mde-links-link'), 5000)
        await frames(3)
        const panels: [string, string, string][] = [
            ['.ezco-mde-sidebar', 'the outline', 'Document outline'],
            ['.ezco-mde-files', 'the files', 'Files'],
            ['.ezco-mde-links', 'the links', 'Links'],
            ['.ezco-mde-history-panel', 'the history', 'History'],
        ]
        const problems: string[] = []
        const headings = (panel: Element) => [...panel.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], [class*="-title"], [class*="-header"]')]
        for (const [selector, what, name] of panels) {
            const panel = container.querySelector(selector)
            const why = unseen(panel, what)
            if (why) {
                problems.push(why)
                continue
            }
            expect(panel!.getAttribute('aria-label'), what).toBe(name)
            for (const heading of headings(panel!)) if (!unseen(heading, '')) problems.push(`${what}: a heading drawn (${heading.className || heading.tagName}: "${heading.textContent}")`)
            // No line saying what the panel is (its name, the old titles).
            const lines = [...panel!.querySelectorAll('*')].filter((e) => e.children.length === 0 && !unseen(e, '')).map((e) => e.textContent?.trim().toLowerCase())
            for (const title of ['document', 'files', 'linked from', 'not written yet', 'history', 'comments']) if (lines.some((l) => l === title || l?.startsWith(`${title} ·`))) problems.push(`${what}: a line "${title}"`)
        }
        // The comments panel had no head already (the others follow it).
        const comments = container.querySelector('.ezco-mde-comment-margin')
        expect(comments?.getAttribute('aria-label')).toBe('Comments')
        expect(headings(comments!).filter((h) => !unseen(h, ''))).toEqual([])
        expect(problems).toEqual([])
    })

    it('the /embed prompt: its input, Apply, and the line saying why a snippet is refused', async () => {
        const { editor } = make('Intro.')
        await frames(2)
        const { openEmbedPrompt } = await import('./extensions/embed-command')
        openEmbedPrompt(editor, 1, { value: '<iframe src="https://tracker.example/x"></iframe>', notice: 'No player is known for tracker.example: nothing embedded.' })
        await waitFor(() => !!document.querySelector('.ezco-mde-embed-prompt'), 2000)
        const p = document.querySelector<HTMLElement>('.ezco-mde-embed-prompt')!
        const problems = [
            unseen(p.querySelector('.ezco-mde-link-popover-input'), 'the prompt’s input'),
            blank(p.querySelector('.ezco-mde-link-popover-apply'), 'the prompt’s Apply'),
            blank(p.querySelector('.ezco-mde-embed-prompt-notice'), 'the prompt’s notice'),
        ].filter(Boolean)
        expect(problems).toEqual([])
        p.closest('[data-tippy-root]')?.remove()
    })

    it('sharing and live mode: the share dialog, the status line, a writer’s tint and card, a peer’s caret, a suggestion’s controls', async () => {
        await initLive()
        const { alice } = await live.shared()
        openShareDialog(alice.editor)
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog'), 2000)
        const problems = [
            blank(document.querySelector('.ezco-mde-share-dialog'), 'the share dialog'),
            blank(document.querySelector('.ezco-mde-share-dialog [aria-checked="true"]'), 'a chosen row of the dialog'),
        ]
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        ;(document.querySelector('.ezco-mde-share-dialog') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        const share = shareOf(alice.editor)!.state!.share
        const bob = await live.join('bob', await shareLink(share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' }))
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        // The live status at the toolbar's end: the other's circle, the
        // state's dot, and its detail.
        await waitFor(() => !!alice.container.querySelector('.ezco-mde-live-status:not([hidden]) .ezco-mde-live-avatar'), 4000)
        problems.push(
            blank(alice.container.querySelector('.ezco-mde-live-avatar'), 'a peer’s circle'),
            unseen(alice.container.querySelector('.ezco-mde-live-dot'), 'the live state’s dot'),
        )
        ;(alice.container.querySelector('.ezco-mde-live-status') as HTMLElement).click()
        await waitFor(() => !!document.querySelector('.ezco-mde-live-pane'), 2000)
        problems.push(
            blank(document.querySelector('.ezco-mde-live-pane-head'), 'the detail’s head'),
            blank(document.querySelector('.ezco-mde-live-person'), 'a person in the detail'),
            blank(document.querySelector('.ezco-mde-live-pane-sync'), 'the sync state in words'),
        )
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await waitFor(() => !document.querySelector('.ezco-mde-live-pane'), 2000)
        live.insert(bob, ' A suggestion.', 'First paragraph.')
        bob.editor.commands.setTextSelection(1)
        await live.until([alice, bob], () => !!alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls') && !!alice.editor.view.dom.querySelector('.ezco-mde-presence'))
        problems.push(
            blank(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls'), 'a suggestion’s controls'),
            blank(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls .is-accept'), 'a suggestion’s ✓'),
            blank(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls .is-reject'), 'a suggestion’s ×'),
            blank(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins'), 'a suggestion’s insertion'),
            // The suggester's own: her words marked pending, the × that withdraws them.
            blank(bob.editor.view.dom.querySelector('.ezco-mde-suggestion-pending'), 'one’s own pending suggestion'),
            blank(bob.editor.view.dom.querySelector('.ezco-mde-suggestion-withdraw .is-withdraw'), 'one’s own suggestion’s ×'),
            unseen(alice.editor.view.dom.querySelector('.ezco-mde-presence-bar'), 'a peer’s caret'),
            blank(alice.editor.view.dom.querySelector('.ezco-mde-presence-name'), 'a peer’s name tag'),
        )
        // A peer's selection: a tint over their range, under the text.
        bob.editor.commands.setTextSelection({ from: 1, to: bob.editor.state.doc.content.size - 1 })
        await live.until([alice, bob], () => !!alice.editor.view.dom.querySelector('.ezco-mde-presence-selection'))
        const selected = [...alice.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-presence-selection')].find((span) => span.textContent?.includes('First')) ?? null
        problems.push(blank(selected, 'a peer’s selection'))
        if (selected && getComputedStyle(selected).backgroundColor === 'rgba(0, 0, 0, 0)') problems.push('a peer’s selection: no tint')
        await settingsOf(alice.editor)!.set('live.showAuthors', true)
        await waitFor(() => !!alice.editor.view.dom.querySelector('.ezco-mde-author'), 3000)
        // One in the note's text (the front matter's, hidden at rest, has no box).
        const tinted = [...alice.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-author')].find((span) => span.textContent?.includes('First'))!
        problems.push(blank(tinted, 'a writer’s tint'))
        tinted.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        await waitFor(() => !!document.querySelector('.ezco-mde-author-card'), 2000)
        problems.push(blank(document.querySelector('.ezco-mde-author-card-name'), 'the writer’s card'))
        await settingsOf(alice.editor)!.set('live.showAuthors', false)
        expect(problems.filter(Boolean)).toEqual([])
    })
})

