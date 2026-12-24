// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs, type VfsInterface } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createEditor, MarkdownEditor, settingsOf as settingsOfEditor } from '../index'
import { frames as raf, getMarkdownContent, mod, rangeOf, tool, trackEditors, viaMenu as choose, waitFor } from '../../../test/utils'
import { authorOf, trimmedToText, type CommentsStorage } from './comments'
import { rangeClass } from './comment-hover'
import { quotedParts, quoteText } from './comment-quote'
import { ago, refreshTimes, when } from './comment-render'

/**
 * Comments in a real browser: measured boxes, so a card that drifts from
 * its text or covers another is caught; real keys into the composers.
 */

const { created, openVault } = trackEditors()

const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} says something worth a comment, number ${i + 1}.`)
const NOTE = ['# Review', ...paragraphs].join('\n\n') + '\n'
const comment = (author: string, minute: string, quote: string, body: string) => [`comments/Review/${author} 2026-09-13 12.${minute}.md`, `![[Review#:~:text=${encodeURIComponent(quote)}]]\n\n${body}\n`] as const
const FILES: Record<string, string> = Object.fromEntries([
    ['Review.md', NOTE],
    comment('alice', '01', 'Paragraph 2 says', 'First.'),
    // Two comments on the same line: the second must go below the first.
    comment('alice', '02', 'worth a comment, number 3', 'Second, a longer comment that wraps onto a few lines in the margin to take room.'),
    comment('alice', '03', 'Paragraph 3 says', 'Third, same line.'),
    comment('alice', '04', 'Paragraph 10 says', 'Done already.'),
    ['comments/Review/bob 2026-09-13 12.05.md', '![[comments/Review/alice 2026-09-13 12.02#:~:text=a%20longer%20comment]]\n\nA reply.\n'],
    ['comments/Review/carol 2026-09-13 12.06.md', '![[comments/Review/bob 2026-09-13 12.05#:~:text=A%20reply.]]\n\nAnd one to that.\n'],
])

type Layout = 'float' | 'column' | 'panel'

/** The settings of an editor: what it keeps its panel's choices in. */
const settingsOf = (editor: MarkdownEditor) => settingsOfEditor(editor)!

async function open(width: number, layout: Layout | undefined, files = FILES, author: string | null = 'theo', openOnClick = false, on?: VfsInterface, inline?: boolean) {
    const vault = await Vault.open(on ?? memoryVfs(files), { watch: false, identity: author ?? undefined })
    // Alice's fourth is resolved (by theo, whoever is looking). (On a
    // filesystem opened before, it is already: a toggle would undo it.)
    if (!on) {
        const resolver = author === 'theo' ? vault : await Vault.open(vault.fs, { watch: false, identity: 'theo' })
        await resolver.reactions.toggle({ doc: 'comments/Review/alice 2026-09-13 12.04.md', ref: 'Review#:~:text=Paragraph%2010%20says' }, '✅')
        if (resolver !== vault) resolver.close()
    }
    const made = await openVault(files, {
        vault,
        path: 'Review.md',
        autoSave: true,
        size: { width, height: 700, scroll: true },
        services: ['resolver', 'index', 'search', 'files', 'comments'],
        comments: { author: author ?? undefined, openOnClick, margin: { ...(layout ? { layout } : {}), ...(inline === undefined ? {} : { inline }) } },
    })
    await waitFor(() => made.comments.comments().some((c) => c.resolved), 3000)
    await frames()
    return made
}

/** Three frames, and every animation in the cards ended. */
const frames = async (n = 3) => {
    await raf(n)
    const moving = [...document.querySelectorAll('.ezco-mde-comment-card, .ezco-mde-comment-inline, .ezco-mde-beside')].flatMap((c) => c.getAnimations({ subtree: true }))
    await Promise.all(moving.map((a) => a.finished.catch(() => {})))
}
/** The editor's margin: in its container, or, a panel over the note's edge, in its frame on the page. */
const margin = (c: HTMLElement) => (c.querySelector('.ezco-mde-comment-margin') ?? document.querySelector('.ezco-mde-comment-overlay-frame .ezco-mde-comment-margin')) as HTMLElement
const within = (c: HTMLElement): HTMLElement => margin(c) ?? c
const idOf = (comments: CommentsStorage, body: string) => comments.comments().find((c) => c.body === body)!.id
/** The cards standing within the note (comment-inline.ts), in their boxes. */
const inlineCards = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.ezco-mde-body > .ezco-mde-comment-inline > .ezco-mde-comment-card, .ezco-mde-body .ezco-mde-comment-inline > .ezco-mde-comment-card')].filter((e) => !e.hidden)
const card = (c: HTMLElement, id: string) =>
    (within(c).querySelector(`.ezco-mde-comment-card[data-comment="${id}"]`) ?? inlineCards(c).find((e) => e.dataset.comment === id) ?? null) as HTMLElement
const visibleCards = (c: HTMLElement) => [...[...within(c).querySelectorAll<HTMLElement>('.ezco-mde-comment-card')].filter((e) => !e.hidden && !margin(c).hidden), ...inlineCards(c)]
const anchorTop = (editor: MarkdownEditor, comments: CommentsStorage, id: string) => editor.view.coordsAtPos(comments.comments().find((c) => c.id === id)!.anchor!).top
/** The words of the pieces matching `selector`, together (a range is drawn
 *  in pieces: its first and last characters apart). */
const wordsOf = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((e) => e.textContent).join('')
const overlap = (a: DOMRect, b: DOMRect) => a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5
const messageOf = (el: HTMLElement, id: string) => el.querySelector(`.ezco-mde-comment-message[data-comment="${id}"]`) as HTMLElement
/** The field of a reply being written to `message` (in its thread, or,
 *  for a comment, at its thread's foot), or of the edit in its bubble. */
const composerIn = (message: HTMLElement) =>
    message.querySelector(
        ':scope > .ezco-mde-comment-thread > .ezco-mde-comment-reply > .ezco-mde-comment-reply-field .ezco-mde-comment-text, :scope > .ezco-mde-comment-reply > .ezco-mde-comment-reply-field .ezco-mde-comment-text, :scope > .ezco-mde-comment-bubble > .ezco-mde-comment-content .ezco-mde-comment-text',
    ) as HTMLElement | null
/** The replies under `message`, when shown. */
const threadOf = (message: HTMLElement) => message.querySelector(':scope > .ezco-mde-comment-thread') as HTMLElement | null
/** `message`'s own tools, by its byline (Reply for a reply, the menu). */
const toolsOf = (message: HTMLElement) => message.querySelector(':scope > .ezco-mde-comment-bubble > .ezco-mde-comment-head > .ezco-mde-comment-tools') as HTMLElement | null
const composerBlockIn = (el: HTMLElement) => el.querySelector('.ezco-mde-comment-message.is-composer, .ezco-mde-comment-reply-field.is-composing') as HTMLElement | null
/** `message`'s React, at the end of its reactions' row (m5 comments-3). */
const reactOf = (message: HTMLElement) => message.querySelector(':scope > .ezco-mde-comment-bubble > .ezco-mde-comment-reactions > .is-react') as HTMLButtonElement | null
/** Choose `label` from a message's chevron menu. */
const viaMenu = (message: HTMLElement, label: string) => choose(tool(message, 'Comment menu'), label, '.ezco-mde-comment-menu')
/** How far a card beside the note has stepped out towards the text (negative: left). */
const shift = (el: HTMLElement) => new DOMMatrix(getComputedStyle(el).transform).m41
const menuLabels = async (message: HTMLElement) => {
    tool(message, 'Comment menu').click()
    await waitFor(() => !!document.querySelector('.ezco-mde-comment-menu'), 2000)
    const labels = [...document.querySelectorAll<HTMLElement>('.ezco-mde-comment-menu .ezco-mde-context-menu-item')].map((b) => b.textContent?.trim())
    const groups = [...document.querySelectorAll('.ezco-mde-comment-menu .ezco-mde-context-menu-separator')].length
    await userEvent.keyboard('{Escape}')
    await waitFor(() => !document.querySelector('.ezco-mde-comment-menu'), 2000)
    menuGroups = groups + 1
    return labels
}
/** How many groups the last menu read had (the lines between them, plus one). */
let menuGroups = 0
/** The comments' tags, at the ends of their ranges in the note (comment-gutter.ts). */
const marks = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.ezco-mde-body .ezco-mde-comment-tag')]
/** The tag of comment `id` (drawn again as its state changes: found afresh each time). */
const markOfIn = (c: HTMLElement, id: string) => marks(c).find((m) => (JSON.parse(m.dataset.comments!) as string[]).includes(id))!
const clickText = async (editor: MarkdownEditor, comments: CommentsStorage, id: string) => {
    const r = comments.comments().find((c) => c.id === id)!.target.range!
    const at = editor.view.coordsAtPos(r.from + 2)
    const box = editor.view.dom.getBoundingClientRect()
    await userEvent.click(editor.view.dom, { position: { x: at.left - box.left, y: at.top - box.top + 4 } })
}
async function write(field: HTMLElement, text: string) {
    await waitFor(() => document.activeElement === field, 2000)
    await userEvent.keyboard(text)
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
}

describe('Comments float over the note', () => {
    it('show nothing until a comment’s tag is pressed, then its thread in a card under its text, and close on Escape; a click on the text only places the caret', async () => {
        const { editor, container, comments } = await open(1100, 'float')
        expect(container.querySelector('.ezco-mde-comments')).toBeNull()
        expect(margin(container).hidden).toBe(true)
        expect(visibleCards(container)).toEqual([])
        const noteWidth = editor.view.dom.getBoundingClientRect().width
        expect(noteWidth).toBeGreaterThan(700)

        // A click on commented text: the caret goes there and nothing opens.
        const first = idOf(comments, 'First.')
        await clickText(editor, comments, first)
        await new Promise((r) => setTimeout(r, 300))
        expect(comments.active()).toBeNull()
        expect(visibleCards(container)).toEqual([])
        expect(editor.state.selection.from).toBeGreaterThanOrEqual(comments.comments().find((c) => c.id === first)!.target.range!.from)
        // A tag at the end of each range, in the line: four ranges, four
        // tags (the second and third start on one line and end apart).
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        const third = idOf(comments, 'Third, same line.')
        await waitFor(() => marks(container).length === 4, 3000)
        const markOf = (id: string) => markOfIn(container, id)
        expect(markOf(second)).not.toBe(markOf(third))
        // The tag stands right after the range's last character, on its line.
        const range = comments.comments().find((c) => c.id === second)!.target.range!
        const end = editor.view.coordsAtPos(range.to, -1)
        const tagBox = markOf(second).getBoundingClientRect()
        expect(Math.abs(tagBox.left - end.right) < 12 || Math.abs(tagBox.right - end.right) < 12).toBe(true)
        expect(tagBox.top).toBeLessThan(end.bottom)
        expect(tagBox.bottom).toBeGreaterThan(end.top)
        // Three messages in the second's thread (bob's reply, carol's to it).
        expect(markOf(second).textContent).toBe('3')
        expect(markOf(third).textContent).toBe('')
        markOf(second).click()
        await waitFor(() => visibleCards(container).length === 1, 2000)
        await frames()
        expect(comments.open()).toEqual([second])
        expect(comments.active()).toBe(second)
        expect(markOf(second).classList.contains('is-open')).toBe(true)
        // The note recedes around the open thread.
        expect(editor.view.dom.classList.contains('is-spotlit')).toBe(true)
        // The card under the range's last line, from its tag, on the note.
        const box = visibleCards(container)[0].getBoundingClientRect()
        expect(box.top).toBeGreaterThanOrEqual(end.bottom)
        expect(box.top - end.bottom).toBeLessThan(24)
        expect(box.right).toBeLessThanOrEqual(editor.view.dom.getBoundingClientRect().right + 9)
        expect(Math.abs(box.left - end.right) < 12 || Math.abs(box.right - editor.view.dom.getBoundingClientRect().right) < 10).toBe(true)
        expect(editor.view.dom.getBoundingClientRect().width).toBe(noteWidth)
        expect(editor.view.dom.contains(visibleCards(container)[0])).toBe(false)
        // The card is one surface (the menus', with their shadow); its
        // messages are flat on it.
        const cardStyle = getComputedStyle(visibleCards(container)[0])
        expect(cardStyle.boxShadow).not.toBe('none')
        expect(cardStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        const bubble = visibleCards(container)[0].querySelector('.ezco-mde-comment-bubble.is-anchor') as HTMLElement
        expect(getComputedStyle(bubble).boxShadow).toBe('none')
        expect(getComputedStyle(bubble).borderTopWidth).toBe('0px')
        expect(getComputedStyle(bubble).getPropertyValue('--ezco-mde-text-base').trim()).toBe('16px')
        // The menu by the byline (no Reply there for the comment: its reply
        // is the field under the thread); React at the end of the
        // reactions' row, shown on the message pointed at (m5 comments-3).
        const top = bubble.parentElement as HTMLElement
        expect(bubble.querySelector('.ezco-mde-comment-foot-row, .ezco-mde-comment-foot')).toBeNull()
        expect([...toolsOf(top)!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Comment menu'])
        expect(reactOf(top)?.getAttribute('aria-label')).toBe('React')
        expect(getComputedStyle(reactOf(top)!).opacity).toBe('0')
        const quick = top.querySelector(':scope > .ezco-mde-comment-reply') as HTMLElement
        expect([...quick.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Reply…'])
        // The tools rest unseen until the message is pointed at.
        expect(getComputedStyle(toolsOf(top)!).opacity).toBe('0')
        // There is no close button: the chevron's menu has Close, in the
        // last of its groups; Reply and React first, then what changes or
        // settles the comment as one group (m5 comments-3), no Open as file.
        expect(tool(visibleCards(container)[0], 'Close')).toBeUndefined()
        expect(await menuLabels(visibleCards(container)[0])).toEqual(['Reply', 'React', 'Edit', 'Resolve', 'Delete', 'Show in comments panel', 'Close'])
        expect(menuGroups).toBe(3)
        expect(document.querySelector('.ezco-mde-comment-menu .ezco-mde-reaction-grid')).toBeNull()
        // The byline: a disc of initials, who, when, then the fold; the tools at the right.
        const head = visibleCards(container)[0].querySelector('.ezco-mde-comment-head') as HTMLElement
        expect([...head.children].map((c) => c.className.split(' ')[0])).toEqual(['ezco-mde-comment-avatar', 'ezco-mde-comment-author', 'ezco-mde-comment-time', 'ezco-mde-comment-fold', 'ezco-mde-comment-tools'])
        expect(head.querySelector('.ezco-mde-comment-avatar')?.textContent).toBe('AL')
        // The comment with its first replies, who and when over each; a
        // reply's own answers behind its count.
        expect(visibleCards(container)[0].querySelectorAll('.ezco-mde-comment-message').length).toBe(2)
        expect(visibleCards(container)[0].querySelector('.ezco-mde-comment-author')?.textContent).toBe('@alice')
        const bob = comments.comments().find((c) => c.id === second)!.replies[0].id
        // Bob's reply has Reply (to bob: nested) and the menu by its
        // byline, React in its reactions' row.
        expect([...toolsOf(messageOf(visibleCards(container)[0], bob))!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Reply to @bob', 'Comment menu'])
        expect(reactOf(messageOf(visibleCards(container)[0], bob))).not.toBeNull()
        expect(tool(messageOf(visibleCards(container)[0], bob), 'Show 1 reply').textContent).toBe('1 reply')
        tool(messageOf(visibleCards(container)[0], bob), 'Show 1 reply').click()
        await waitFor(() => visibleCards(container)[0].querySelectorAll('.ezco-mde-comment-message').length === 3, 2000)
        // The thread nests: carol's answer under bob's, indented on a rule.
        const nested = threadOf(messageOf(visibleCards(container)[0], bob))!
        expect(nested.classList.contains('is-nested')).toBe(true)
        expect(nested.querySelector('.ezco-mde-comment-author')?.textContent).toBe('@carol')
        expect(parseFloat(getComputedStyle(nested).borderLeftWidth)).toBeGreaterThan(0)
        tool(messageOf(visibleCards(container)[0], bob), 'Hide the 1 reply to @bob').click()
        await waitFor(() => visibleCards(container)[0].querySelectorAll('.ezco-mde-comment-message').length === 2, 2000)

        // The tag again closes it; Escape from the card closes it.
        markOf(second).click()
        await waitFor(() => visibleCards(container).length === 0 && comments.active() === null, 2000)
        expect(editor.view.dom.classList.contains('is-spotlit')).toBe(false)
        markOf(second).click()
        await waitFor(() => visibleCards(container).length === 1, 2000)
        visibleCards(container)[0].focus()
        await userEvent.keyboard('{Escape}')
        await waitFor(() => comments.active() === null, 2000)
        expect(margin(container).hidden).toBe(true)
        await waitFor(() => editor.isFocused, 2000)
        // Escape in the note too, the caret left where it was.
        markOf(third).click()
        await waitFor(() => visibleCards(container).length === 1, 2000)
        editor.view.focus()
        const caret = editor.state.selection.head
        await userEvent.keyboard('{Escape}')
        await waitFor(() => comments.active() === null && visibleCards(container).length === 0, 2000)
        expect(editor.state.selection.head).toBe(caret)
        // Open again, a click elsewhere in the note closes what is open.
        markOf(second).click()
        await waitFor(() => visibleCards(container).length === 1, 2000)
        await userEvent.click(editor.view.dom.querySelector('h1') as HTMLElement)
        await waitFor(() => comments.active() === null && visibleCards(container).length === 0, 2000)
    })

    it('steps through the threads in the note’s order with ⌥↓ and ⌥↑, one open at a time', async () => {
        const { editor, container, comments } = await open(1100, 'float')
        await waitFor(() => marks(container).length === 4, 3000)
        const order = comments
            .comments()
            .filter((c) => c.target.range)
            .sort((a, b) => a.target.range!.from - b.target.range!.from)
            .map((c) => c.id)
        editor.commands.setTextSelection(1)
        editor.view.focus()
        await raf(2)
        const markdown = getMarkdownContent(editor)
        await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
        await waitFor(() => comments.active() === order[0], 2000)
        await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
        await waitFor(() => comments.active() === order[1], 2000)
        expect(comments.open()).toEqual([order[1]])
        await waitFor(() => visibleCards(container).length === 1, 2000)
        await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
        await waitFor(() => comments.active() === order[0], 2000)
        // Round the note's start to its last.
        await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
        await waitFor(() => comments.active() === order[order.length - 1], 2000)
        expect(comments.open()).toEqual([order[order.length - 1]])
        // The keys move no text.
        expect(getMarkdownContent(editor)).toBe(markdown)
    })

    it('keeps a resolved comment findable in the note, and reopens it', async () => {
        const { editor, container, comments } = await open(900, 'float')
        const done = idOf(comments, 'Done already.')
        expect(wordsOf(editor.view.dom, '.ezco-mde-comment.is-resolved')).toBe('Paragraph 10 says')
        editor.commands.focusComment(done)
        await waitFor(() => !!card(container, done), 2000)
        expect(card(container, done).textContent).toContain('Resolved')
        await viaMenu(messageOf(card(container, done), done), 'Reopen')
        await waitFor(() => !comments.comments().find((c) => c.id === done)!.resolved, 3000)
    })

    it('floats above code blocks’ toolbars, as the selection menu does', async () => {
        const { container } = await open(900, 'float')
        expect(Number(getComputedStyle(margin(container)).zIndex)).toBeGreaterThan(401)
        expect(Number(getComputedStyle(container.querySelector('.ezco-mde-selection-menu-btn') as HTMLElement).zIndex)).toBeGreaterThan(401)
    })

    it('tells overlapping comments apart, and, asked to open comments on a click, looks at each in turn when their overlap is clicked', async () => {
        const files = { ...FILES, ...Object.fromEntries([comment('dave', '07', 'Paragraph 2 says something', 'Overlapping.')]) }
        const { editor, container, comments } = await open(900, 'float', files, 'theo', true)
        await waitFor(() => comments.comments().length === 5, 3000)
        const overlap = editor.view.dom.querySelector('.ezco-mde-comment-stack') as HTMLElement
        expect(wordsOf(editor.view.dom, '.ezco-mde-comment-stack')).toBe('Paragraph 2 says')
        const narrow = idOf(comments, 'First.')
        const wide = idOf(comments, 'Overlapping.')
        // The narrowest first, then the next, then round again.
        const at = overlap.getBoundingClientRect()
        const box = editor.view.dom.getBoundingClientRect()
        // Clicks apart in time: two in quick succession are a double click.
        const click = async () => {
            await new Promise((r) => setTimeout(r, 600))
            await userEvent.click(editor.view.dom, { position: { x: at.left - box.left + at.width / 2, y: at.top - box.top + at.height / 2 } })
        }
        await click()
        await waitFor(() => comments.active() === narrow, 2000)
        await click()
        await waitFor(() => comments.active() === wide, 2000)
        await click()
        await waitFor(() => comments.active() === narrow, 2000)
        void container
    })

    it('puts a comment on the whole of a document at its top, without highlighting it all', async () => {
        const { editor, container, comments } = await open(1100, 'column')
        // A reply's document: the answer to it quotes the whole of its text.
        await (editor.storage as any).persistence.loadFile('comments/Review/bob 2026-09-13 12.05.md')
        await waitFor(() => comments.comments().length === 1 && comments.comments()[0].author === 'carol', 4000)
        expect(comments.comments()[0].target.whole).toBe(true)
        expect(editor.view.dom.querySelector('.ezco-mde-comment')).toBeNull()
        const carol = comments.comments()[0].id
        await waitFor(() => !!card(container, carol) && card(container, carol).style.top === '0px', 3000)
    })
})

describe('The panel, on request', () => {
    it('shows nothing beside the note until asked; asked (⌘⇧M), every comment beside it, level with its text, the note narrowed where there is little room, no panel where there is none; and stays put away', async () => {
        const wide = await open(1100, undefined)
        await frames()
        expect(margin(wide.container).classList.contains('is-floating')).toBe(true)
        expect(visibleCards(wide.container)).toEqual([])
        wide.editor.view.focus()
        await userEvent.keyboard('{Control>}{Shift>}m{/Shift}{/Control}')
        await waitFor(() => !margin(wide.container).classList.contains('is-floating'), 3000)
        // Anchored by default: each card level with its text (the study's margin cards).
        expect(margin(wide.container).classList.contains('is-panel')).toBe(false)
        await frames()
        expect(visibleCards(wide.container).length).toBe(3)
        // The text column keeps its measure: the panel takes only what is past
        // it, and the gutter keeps to the column's edge.
        const body = wide.editor.view.dom
        expect(body.getBoundingClientRect().width).toBeCloseTo(parseFloat(getComputedStyle(body.parentElement!).maxWidth), 0)
        expect(margin(wide.container).getBoundingClientRect().left).toBeGreaterThanOrEqual(body.getBoundingClientRect().right)
        expect(wide.container.querySelector('.ezco-mde-gutter')!.getBoundingClientRect().right).toBeCloseTo(body.getBoundingClientRect().left, 0)
        const narrow = await open(560, undefined)
        await waitFor(() => margin(narrow.container).classList.contains('is-floating'), 3000)
        // (The panel asked for in the wide editor is the reader's choice, in
        // the files the two share: shown where there is room.)
        expect(narrow.editor.view.dom.getBoundingClientRect().width).toBeGreaterThan(400)
        expect(visibleCards(narrow.container)).toEqual([])
        narrow.editor.commands.focusComment(idOf(narrow.comments, 'First.'))
        await waitFor(() => visibleCards(narrow.container).length === 1, 2000)
        // Without the room at the note's measure, the panel asked for
        // stands beside the note all the same, the note and the panel
        // narrowed (never over the note's edge, nothing sliding, no
        // handle: m4 comments-2).
        const narrowFirst = idOf(narrow.comments, 'First.')
        await viaMenu(messageOf(card(narrow.container, narrowFirst), narrowFirst), 'Show in comments panel')
        await waitFor(() => !margin(narrow.container).classList.contains('is-floating'), 3000)
        await frames()
        expect(visibleCards(narrow.container).length).toBe(3)
        const note = narrow.editor.view.dom.getBoundingClientRect()
        expect(note.width).toBeGreaterThanOrEqual(259)
        const beside = margin(narrow.container).getBoundingClientRect()
        expect(beside.left).toBeGreaterThanOrEqual(note.right)
        expect(beside.right).toBeLessThanOrEqual(narrow.container.getBoundingClientRect().right + 1)
        expect(document.querySelector('.ezco-mde-comment-overlay-frame')).toBeNull()
        expect(tool(margin(narrow.container), 'Show the comments')).toBeUndefined()
        // There is no head: ⌘⇧M puts it away.
        expect(margin(narrow.container).querySelector('.ezco-mde-comment-margin-head')).toBeNull()
        narrow.editor.view.focus()
        await userEvent.keyboard('{Control>}{Shift>}m{/Shift}{/Control}')
        await waitFor(() => margin(narrow.container).classList.contains('is-floating'), 3000)
        // Narrower still, asked for, there is no panel: a thread opens
        // under its tag, as with the panel put away.
        const tiny = await open(380, undefined)
        tiny.editor.view.focus()
        await userEvent.keyboard('{Control>}{Shift>}m{/Shift}{/Control}')
        await frames()
        expect(margin(tiny.container).classList.contains('is-floating')).toBe(true)
        expect(document.querySelector('.ezco-mde-comment-overlay-frame')).toBeNull()
        const tinyFirst = idOf(tiny.comments, 'First.')
        tiny.editor.commands.focusComment(tinyFirst)
        await waitFor(() => visibleCards(tiny.container).length === 1, 2000)
        await userEvent.keyboard('{Control>}{Shift>}m{/Shift}{/Control}')
        // Put away, it stays away: in this note, and in the next opened.
        await waitFor(() => margin(tiny.container).classList.contains('is-floating') && settingsOf(tiny.editor).get('comments.panel') === false, 3000)
        // (In the wide editor, from a card's menu: there is no head.)
        const wideFirst = idOf(wide.comments, 'First.')
        await viaMenu(messageOf(card(wide.container, wideFirst), wideFirst), 'Hide comments panel')
        await waitFor(() => margin(wide.container).classList.contains('is-floating'), 3000)
        expect(visibleCards(wide.container)).toEqual([])
        // The choice is a setting, in this device's file in the vault.
        expect(settingsOf(wide.editor).get('comments.panel')).toBe(false)
        const deviceFile = settingsOf(wide.editor).file('device')!
        expect(deviceFile.startsWith('.settings/theo/devices/')).toBe(true)
        await waitFor(async () => (await wide.vault.fs.exists(deviceFile)) && (await wide.vault.fs.readFile(deviceFile)).includes('panel: false'), 3000)
        const again = await open(1100, undefined, FILES, 'theo', false, wide.vault.fs)
        await waitFor(() => margin(again.container).classList.contains('is-floating'), 3000)
        // Asked for again, it is back, and the choice forgotten.
        const first = idOf(again.comments, 'First.')
        again.editor.commands.focusComment(first)
        await waitFor(() => !!card(again.container, first), 2000)
        await viaMenu(messageOf(card(again.container, first), first), 'Show in comments panel')
        await waitFor(() => !margin(again.container).classList.contains('is-floating'), 3000)
        expect(settingsOf(again.editor).get('comments.panel')).toBe(true)
        // Nothing of the choice in this browser: the vault has it.
        expect(localStorage.getItem('ezco-mde-comments-panel')).toBeNull()
    })
})

describe('A column of comments', () => {
    it('puts each card level with its text, none over another', async () => {
        const { editor, container, comments } = await open(1100, 'column')
        await waitFor(() => [...container.querySelectorAll<HTMLElement>('.ezco-mde-comment-card')].filter((c) => c.style.top !== '').length === 3, 3000)
        const cards = visibleCards(container)
        expect(cards.map((c) => comments.comments().find((x) => x.id === c.dataset.comment)!.body)).toEqual(['First.', 'Second, a longer comment that wraps onto a few lines in the margin to take room.', 'Third, same line.'])
        expect(Math.abs(cards[0].getBoundingClientRect().top - anchorTop(editor, comments, cards[0].dataset.comment!))).toBeLessThan(2)
        for (const c of cards.slice(1)) expect(c.getBoundingClientRect().top).toBeGreaterThanOrEqual(anchorTop(editor, comments, c.dataset.comment!) - 1)
        const boxes = cards.map((c) => c.getBoundingClientRect())
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i], boxes[j])).toBe(false)
        expect(container.querySelector('.ezco-mde-comments .ezco-mde-comment-margin')).not.toBeNull()
        const body = editor.view.dom.getBoundingClientRect()
        for (const b of boxes) expect(b.left).toBeGreaterThanOrEqual(body.right - 1)
    })

    it('brings the card being looked at to its text, the others out of its way', async () => {
        const { editor, container, comments } = await open(1100, 'column')
        const third = idOf(comments, 'Third, same line.')
        await waitFor(() => marks(container).length === 4, 3000)
        // Beside the note, the mark looks at the comment (the second and
        // third share the line: the one after the one looked at).
        markOfIn(container, third).click()
        await waitFor(() => comments.active() !== null, 2000)
        if (comments.active() !== third) markOfIn(container, third).click()
        await waitFor(() => comments.active() === third, 2000)
        await waitFor(() => Math.abs(card(container, third).getBoundingClientRect().top - anchorTop(editor, comments, third)) < 2, 2000)
        expect(card(container, third).classList.contains('is-active')).toBe(true)
        expect(wordsOf(container, '.ezco-mde-comment.is-active')).toBe('Paragraph 3 says')
        // A card whose words are in the frame is at full strength (m4
        // comments-2), in the note's ink, opaque; while one is looked at,
        // the others recede with the note (the spotlight, m5 comments-3),
        // and come back once none is.
        const ink = (id: string) => getComputedStyle(card(container, id).querySelector('.ezco-mde-comment-body') as HTMLElement).color
        const fg = getComputedStyle(editor.view.dom).getPropertyValue('--ezco-mde-fg').trim()
        const probe = document.createElement('span')
        probe.style.color = fg
        document.body.append(probe)
        const fgColour = getComputedStyle(probe).color
        probe.remove()
        await waitFor(() => ink(third) === fgColour, 2000)
        expect(card(container, idOf(comments, 'First.')).classList.contains('is-in-view')).toBe(true)
        await waitFor(() => Number(getComputedStyle(card(container, idOf(comments, 'First.'))).opacity) < 0.5, 2000)
        expect(ink(idOf(comments, 'First.'))).not.toBe(fgColour)
        editor.commands.focusComment(null)
        await waitFor(() => ink(idOf(comments, 'First.')) === fgColour, 2000)
        await waitFor(() => getComputedStyle(card(container, idOf(comments, 'First.'))).opacity === '1', 2000)
        const boxes = visibleCards(container).map((c) => c.getBoundingClientRect())
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i], boxes[j])).toBe(false)
    })

    it('folds resolved comments away until asked for', async () => {
        const { editor, container, comments } = await open(1100, 'column')
        const done = idOf(comments, 'Done already.')
        expect(card(container, done)).toBeNull()
        // (The panel's head is gone: the setting is the switch, from the
        // toolbar's settings or the file.)
        await settingsOf(editor).set('comments.showResolved', true)
        await waitFor(() => !!card(container, done), 2000)
        expect(card(container, done).classList.contains('is-resolved')).toBe(true)
        // Its text in the note in the resolved grey, not the amber: still
        // findable, no longer asking.
        const text = editor.view.dom.querySelector('.ezco-mde-comment.is-resolved') as HTMLElement
        const asking = editor.view.dom.querySelector('.ezco-mde-comment:not(.is-resolved):not(.is-active)') as HTMLElement
        expect(getComputedStyle(text).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        expect(getComputedStyle(text).backgroundColor).not.toBe(getComputedStyle(asking).backgroundColor)
    })

    it('stands beside a narrowed note where there is little room, and floats only where there is none', async () => {
        const { editor, container, comments } = await open(560, 'column')
        await waitFor(() => !margin(container).classList.contains('is-floating'), 2000)
        await frames()
        expect(margin(container).getBoundingClientRect().left).toBeGreaterThanOrEqual(editor.view.dom.getBoundingClientRect().right)
        expect(editor.view.dom.getBoundingClientRect().width).toBeGreaterThanOrEqual(259)
        const tiny = await open(380, 'column')
        await waitFor(() => margin(tiny.container).classList.contains('is-floating'), 2000)
        await frames()
        expect(visibleCards(tiny.container)).toEqual([])
        tiny.editor.commands.focusComment(idOf(tiny.comments, 'First.'))
        await waitFor(() => visibleCards(tiny.container).length === 1, 2000)
        void comments
    })
})

describe('Writing', () => {
    it('writes a new comment from the selection as a document, typed as in the note', async () => {
        const { editor, container, comments, vault } = await open(1100, 'float')
        let from = -1
        editor.state.doc.descendants((node, pos) => {
            if (from < 0 && node.isText && node.text!.includes('number 5')) from = pos + node.text!.indexOf('number 5')
        })
        editor.commands.setTextSelection({ from, to: from + 'number 5'.length })
        editor.commands.startComment()
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text'), 2000)
        const field = container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text') as HTMLElement
        expect(field.classList.contains('ezco-mde-body')).toBe(true)
        expect(wordsOf(container, '.ezco-mde-comment.is-draft')).toBe('number 5')
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.keyboard('Which *five*? ')
        await waitFor(() => !!field.querySelector('em'), 2000)
        // The text is rendered at one size, written or shown.
        const typedSize = getComputedStyle(field).fontSize
        await userEvent.keyboard('{Control>}{Enter}{/Control}')
        await waitFor(() => comments.comments().length === 5, 4000)
        const mine = comments.comments().find((c) => c.author === 'theo')!
        expect(mine.body).toBe('Which *five*?')
        expect(await vault.fs.readFile(mine.ref.source)).toBe('![[Review#:~:text=number%205]]\n\nWhich *five*?\n')
        editor.commands.focusComment(mine.id)
        await waitFor(() => !!card(container, mine.id), 2000)
        const shown = card(container, mine.id).querySelector('.ezco-mde-comment-body') as HTMLElement
        expect(shown.querySelector('em')?.textContent).toBe('five')
        expect(getComputedStyle(shown).fontSize).toBe(typedSize)
    })

    it('writes a new comment over the note, by its text, with the panel beside the note', async () => {
        const { editor, container, comments } = await open(1100, 'panel')
        await waitFor(() => margin(container).classList.contains('is-panel'), 2000)
        await frames()
        const { from, to } = rangeOf(editor, 'number 7')
        editor.commands.setTextSelection({ from, to })
        editor.commands.startComment()
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text'), 2000)
        // (Placed in the next frame.)
        await waitFor(() => (container.querySelector('.ezco-mde-comment-card.is-draft') as HTMLElement).style.top !== '', 2000)
        const draft = container.querySelector('.ezco-mde-comment-card.is-draft') as HTMLElement
        // Over the note, not in the panel: under the end of its text, by it.
        expect(margin(container).contains(draft)).toBe(false)
        expect(editor.view.dom.parentElement!.contains(draft)).toBe(true)
        expect(visibleCards(container).length).toBe(3)
        const end = editor.view.coordsAtPos(to, -1)
        const box = draft.getBoundingClientRect()
        expect(box.top).toBeGreaterThanOrEqual(end.bottom)
        expect(box.top).toBeLessThan(end.bottom + 16)
        expect(box.left).toBeLessThanOrEqual(end.left)
        expect(box.right).toBeLessThanOrEqual(editor.view.dom.getBoundingClientRect().right + 1)
        const field = draft.querySelector('.ezco-mde-comment-text') as HTMLElement
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.keyboard('Seven.')
        await userEvent.keyboard('{Control>}{Enter}{/Control}')
        await waitFor(() => comments.comments().length === 5, 4000)
        await waitFor(() => !container.querySelector('.ezco-mde-comment-card.is-draft'), 2000)
        // Posted, it is in the panel with the rest.
        await waitFor(() => visibleCards(container).length === 4, 3000)
        // Escape puts the composer away without a comment (there is no
        // Cancel: mission 10, item 2).
        editor.commands.setTextSelection({ from, to })
        editor.commands.startComment()
        await waitFor(() => document.activeElement === container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text'), 2000)
        expect(tool(container.querySelector('.ezco-mde-comment-card.is-draft') as HTMLElement, 'Cancel')).toBeUndefined()
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !container.querySelector('.ezco-mde-comment-card.is-draft'), 2000)
        expect(comments.comments().length).toBe(5)
    })

    it('writes a reply in the field under its comment, keeps the draft, and puts it away on Escape', async () => {
        const { editor, container, comments } = await open(900, 'float')
        const first = idOf(comments, 'First.')
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        expect(card(container, first).querySelector('.ezco-mde-comment-composer')).toBeNull()
        // The comment's reply is the field under its thread (study 01's).
        tool(messageOf(card(container, first), first), 'Reply…').click()
        await waitFor(() => !!composerIn(messageOf(card(container, first), first)), 2000)
        // Written in the field itself, which stays (the disc beside it, no
        // "Reply to @…": a reply is not always to the thread's author), its
        // one button in it, an icon named Reply (mission 10, item 2), no
        // Cancel (m5 comments-3).
        const foot = messageOf(card(container, first), first).querySelector(':scope > .ezco-mde-comment-reply') as HTMLElement
        expect(foot.querySelector(':scope > .ezco-mde-comment-avatar')).not.toBeNull()
        expect(foot.querySelector(':scope > .ezco-mde-comment-reply-field.is-composing')).not.toBeNull()
        expect(card(container, first).querySelector('.ezco-mde-comment-reply-to, .is-reply-composer')).toBeNull()
        expect([...foot.querySelectorAll('button')].map((b) => [b.getAttribute('aria-label'), b.textContent])).toEqual([['Reply', '']])
        expect(foot.querySelector('[data-placeholder]')?.getAttribute('data-placeholder')).toBe('Reply…')
        const field = composerIn(messageOf(card(container, first), first))!
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.keyboard('Half a thought')
        await waitFor(() => localStorage.getItem(`ezco-mde-comment-draft:Review.md:${first}:reply`) === 'Half a thought', 2000)
        // Escape puts it away, the field back and holding the focus; Escape
        // again closes the card.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !composerIn(messageOf(card(container, first), first)), 2000)
        expect(comments.active()).toBe(first)
        await waitFor(() => document.activeElement === tool(messageOf(card(container, first), first), 'Reply…'), 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => comments.active() === null, 2000)
        expect(margin(container).hidden).toBe(true)
        await waitFor(() => editor.isFocused, 2000)
        // The comment's mark carries the dot of a reply being drafted.
        await waitFor(() => markOfIn(container, first).classList.contains('has-draft'), 2000)
        expect(markOfIn(container, first).title).toBe('Comment by @alice')
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        tool(messageOf(card(container, first), first), 'Reply…').click()
        await waitFor(() => composerIn(messageOf(card(container, first), first))?.textContent === 'Half a thought', 2000)
        await write(composerIn(messageOf(card(container, first), first))!, ' and the rest.')
        await waitFor(() => comments.comments().find((c) => c.id === first)!.replies.length === 1, 4000)
        expect(comments.comments().find((c) => c.id === first)!.replies[0].body).toBe('Half a thought and the rest.')
        expect(localStorage.getItem(`ezco-mde-comment-draft:Review.md:${first}:reply`)).toBeNull()
        await waitFor(() => !markOfIn(container, first).classList.contains('has-draft'), 2000)
        // The reply shows under its comment; nothing more is offered until asked.
        await waitFor(() => !!messageOf(card(container, first), comments.comments().find((c) => c.id === first)!.replies[0].id), 2000)
        expect(composerBlockIn(card(container, first))).toBeNull()
        expect(threadOf(messageOf(card(container, first), first))?.children.length).toBe(1)
        expect(tool(messageOf(card(container, first), first), 'Reply…')).not.toBeUndefined()
    })

    it('writes a reply at length as a file: the editor becomes the reply’s, its reference a portal to the passage', async () => {
        const { editor, container, comments, vault } = await open(900, 'float')
        const first = idOf(comments, 'First.')
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        tool(messageOf(card(container, first), first), 'Reply…').click()
        await waitFor(() => document.activeElement === composerIn(messageOf(card(container, first), first)), 2000)
        await userEvent.keyboard('Started here')
        // No menu offers the long way any more (m5 comments-3: the
        // maintainer is weighing where it belongs); the command still
        // makes the document and opens it as the note.
        expect(composerBlockIn(card(container, first))!.querySelector('.ezco-mde-comment-menu-button')).toBeNull()
        editor.commands.replyToComment(first, 'Started here', { open: true })
        // The reply's document, loaded as the note (the comments shown are
        // then the reply's own): its reference quotes the comment it answers,
        // and what was typed is under it.
        await waitFor(() => /^comments\/Review\/theo /.test((editor.storage as any).persistence.options.filepath ?? ''), 4000)
        const path = (editor.storage as any).persistence.options.filepath as string
        expect(await vault.fs.readFile(path)).toMatch(/^!\[\[comments\/Review\/alice 2026-09-13 12\.01#:~:text=First\.\]\]\n\nStarted here\n$/)
        // Its reference is a portal: the quoted words, who wrote them, the line.
        await waitFor(() => !!editor.view.dom.querySelector('.ezco-mde-embed--passage .ezco-mde-embed-body'), 3000)
        expect(editor.view.dom.querySelector('.ezco-mde-embed--passage .ezco-mde-embed-content')?.textContent?.trim()).toBe('First.')
        expect(editor.view.dom.querySelector('.ezco-mde-embed-meta')?.textContent).toBe('@alice · line 3')
        expect(editor.getText()).toContain('Started here')
    })

    it('reacts by the reactions’ React (and the menu’s) and the full grid, resolves and closes, and shows the four most given reactions', async () => {
        const { editor, container, comments, vault } = await open(1100, 'column')
        const third = idOf(comments, 'Third, same line.')
        editor.commands.focusComment(third)
        await waitFor(() => card(container, third)?.classList.contains('is-active'), 2000)
        // React, at the reactions' row's end, opens on the reactions to
        // give: the common ones, two rows. The menu has React and Reply
        // too (m5 comments-3).
        const react = () => reactOf(messageOf(card(container, third), third))!
        const labels = await menuLabels(messageOf(card(container, third), third))
        expect(labels.slice(0, 2)).toEqual(['Reply', 'React'])
        react().click()
        await waitFor(() => !!document.querySelector('.ezco-mde-reactions .ezco-mde-reaction-grid'), 2000)
        const block = document.querySelector('.ezco-mde-reaction-grid') as HTMLElement
        const quick = [...block.querySelectorAll<HTMLElement>('.ezco-mde-emoji-cell:not(.is-more)')].map((c) => c.textContent)
        expect(quick.slice(0, 8)).toEqual(['👍', '👎', '😄', '🎉', '😕', '❤️', '🚀', '👀'])
        expect(block.getBoundingClientRect().height).toBeGreaterThan(55)
        expect(block.getBoundingClientRect().height).toBeLessThan(80)
        const quickRow = document.querySelector('.ezco-mde-reactions')!.closest('.tippy-box')!.getBoundingClientRect()
        expect(Math.abs(quickRow.top - react().getBoundingClientRect().bottom)).toBeLessThan(24)
        tool(block, 'React 👍').click()
        await waitFor(() => !document.querySelector('.ezco-mde-reactions'), 2000)
        await waitFor(() => !!card(container, third).querySelector('.ezco-mde-comment-reaction'), 3000)
        expect(card(container, third).querySelector('.ezco-mde-comment-reaction')?.textContent).toBe('👍 1')
        expect(card(container, third).querySelector('.ezco-mde-comment-reaction')?.getAttribute('aria-pressed')).toBe('true')
        // Under the text, in the bubble: the reactions given.
        expect(card(container, third).querySelector('.ezco-mde-comment-bubble > .ezco-mde-comment-reactions > .ezco-mde-comment-reaction')).not.toBeNull()
        // The reaction given is lit; the last cell opens the full grid, which
        // opens on the recent row, then the first category, never blank.
        react().click()
        await waitFor(() => !!document.querySelector('.ezco-mde-reaction-grid'), 2000)
        expect(tool(document.querySelector('.ezco-mde-reaction-grid') as HTMLElement, 'React 👍').getAttribute('aria-pressed')).toBe('true')
        tool(document.querySelector('.ezco-mde-reaction-grid') as HTMLElement, 'More emoji').click()
        await waitFor(() => !!document.querySelector('.ezco-mde-emoji-grid .ezco-mde-emoji-cell'), 3000)
        // The grid opens by the React it came from, not somewhere under the card.
        // (The column's cards ease to their places: measured once still.)
        await frames()
        const by = react().getBoundingClientRect()
        const grid = document.querySelector('.ezco-mde-emoji-menu')!.closest('.tippy-box')!.getBoundingClientRect()
        expect(Math.min(Math.abs(grid.top - by.bottom), Math.abs(grid.bottom - by.top))).toBeLessThan(24)
        expect(document.querySelector('.ezco-mde-emoji-heading')?.textContent).toBe('Recent')
        expect(document.querySelector('.ezco-mde-emoji-row .ezco-mde-emoji-cell')?.textContent).toBe('👍')
        expect(document.querySelector('.ezco-mde-emoji-grid .ezco-mde-emoji-cell')?.textContent).toBe('😀')
        // One cell lit at a time, the pointer moving the light.
        const cells = [...document.querySelectorAll<HTMLElement>('.ezco-mde-emoji-grid .ezco-mde-emoji-cell')]
        cells[3].dispatchEvent(new MouseEvent('mouseenter'))
        expect(document.querySelectorAll('.ezco-mde-emoji-cell.is-selected').length).toBe(1)
        expect(cells[3].classList.contains('is-selected')).toBe(true)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !document.querySelector('.ezco-mde-emoji-menu'), 2000)
        react().click()
        await waitFor(() => !!document.querySelector('.ezco-mde-reactions'), 2000)
        tool(document.querySelector('.ezco-mde-reactions') as HTMLElement, 'React 🎉').click()
        await waitFor(() => !document.querySelector('.ezco-mde-reactions'), 2000)
        await waitFor(() => card(container, third).querySelectorAll('.ezco-mde-comment-reaction').length === 2, 3000)
        // A chip of one's own takes the reaction back.
        ;[...card(container, third).querySelectorAll<HTMLButtonElement>('.ezco-mde-comment-reaction')].find((c) => c.textContent === '🎉 1')!.click()
        await waitFor(() => card(container, third).querySelectorAll('.ezco-mde-comment-reaction').length === 1, 3000)
        // Others' reactions, the four most given shown.
        for (const [by, emoji] of [['a', '🎉'], ['b', '🎉'], ['c', '❤️'], ['d', '🚀'], ['e', '👀']]) {
            const other = await Vault.open(vault.fs, { watch: false, identity: by })
            await other.reactions.toggle({ doc: 'comments/Review/alice 2026-09-13 12.03.md', ref: 'Review#:~:text=Paragraph%203%20says' }, emoji)
            other.close()
        }
        await (editor.storage as any).comments.refresh()
        await waitFor(() => comments.comments().find((c) => c.id === third)!.reactions.length === 6, 4000)
        const chips = () => [...card(container, third).querySelectorAll<HTMLElement>('.ezco-mde-comment-reaction')].map((c) => c.textContent)
        // The most given first, then three of the singles, the rest behind +2.
        expect(chips()[0]).toBe('🎉 2')
        expect(chips().length).toBe(4)
        expect(chips()[3]).toBe('+2')
        tool(card(container, third), 'Show all 5 reactions').click()
        await waitFor(() => chips().length === 6, 2000)
        // Resolving closes the card.
        await viaMenu(messageOf(card(container, third), third), 'Resolve')
        await waitFor(() => comments.comments().find((c) => c.id === third)!.resolved, 3000)
        expect(comments.active()).toBeNull()
    })

    it('edits a comment where it is, and deletes one after asking', async () => {
        const { editor, container, comments } = await open(1100, 'column')
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        const bob = comments.comments().find((c) => c.id === second)!.replies[0].id
        editor.commands.focusComment(second)
        await waitFor(() => card(container, second).classList.contains('is-active'), 2000)
        await waitFor(() => !!messageOf(card(container, second), bob), 2000)
        await viaMenu(messageOf(card(container, second), bob), 'Edit')
        await waitFor(() => !!composerIn(messageOf(card(container, second), bob)), 2000)
        expect(messageOf(card(container, second), bob).querySelector(':scope > .ezco-mde-comment-bubble .ezco-mde-comment-body')).toBeNull()
        expect(messageOf(card(container, second), bob).querySelector(':scope > .ezco-mde-comment-bubble')?.classList.contains('is-editing')).toBe(true)
        const field = composerIn(messageOf(card(container, second), bob))!
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.keyboard(' Edited.')
        await userEvent.keyboard('{Control>}{Enter}{/Control}')
        await waitFor(() => comments.comments().find((c) => c.id === second)!.replies[0].body === 'A reply. Edited.', 4000)
        // Carol's answer to bob goes (nobody answered it).
        const carol = comments.comments().find((c) => c.id === second)!.replies[0].replies[0].id
        tool(messageOf(card(container, second), bob), 'Show 1 reply').click()
        await waitFor(() => !!messageOf(card(container, second), carol), 2000)
        await viaMenu(messageOf(card(container, second), carol), 'Delete')
        await waitFor(() => !!tool(messageOf(card(container, second), carol), 'Delete this comment'), 2000)
        tool(messageOf(card(container, second), carol), 'Delete this comment').click()
        await waitFor(() => comments.comments().find((c) => c.id === second)!.replies[0].replies.length === 0, 4000)
        // Bob's, answered before: only a tombstone now.
        await viaMenu(messageOf(card(container, second), second), 'Delete')
        await waitFor(() => !!tool(messageOf(card(container, second), second), 'Delete this comment'), 2000)
        tool(messageOf(card(container, second), second), 'Delete this comment').click()
        await waitFor(() => comments.comments().find((c) => c.id === second)?.body === '[deleted]', 4000)
        expect(messageOf(card(container, second), second).classList.contains('is-deleted')).toBe(true)
    })

    it('shows a comment’s first replies, keeps a reply’s behind its count, and collapses a message with everything under it', async () => {
        const { editor, container, comments } = await open(1100, 'column')
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        const bob = comments.comments().find((c) => c.id === second)!.replies[0].id
        const carol = comments.comments().find((c) => c.id === second)!.replies[0].replies[0].id
        editor.commands.focusComment(second)
        await waitFor(() => !!card(container, second), 2000)
        expect(messageOf(card(container, second), bob)).not.toBeNull()
        expect(messageOf(card(container, second), carol)).toBeNull()
        tool(messageOf(card(container, second), bob), 'Show 1 reply').click()
        await waitFor(() => messageOf(card(container, second), carol) !== null, 2000)
        // [–] on bob: bob to its byline, carol gone with it; [+] brings both back.
        expect(tool(messageOf(card(container, second), bob), 'Collapse').textContent).toBe('[–]')
        tool(messageOf(card(container, second), bob), 'Collapse').click()
        await waitFor(() => messageOf(card(container, second), carol) === null, 2000)
        const folded = messageOf(card(container, second), bob)
        expect(folded.querySelector(':scope > .ezco-mde-comment-bubble')?.classList.contains('is-collapsed')).toBe(true)
        // The byline sits where it did: the chevron stays, the (flat) bubble's padding too.
        expect(tool(folded, 'Comment menu')).not.toBeUndefined()
        expect(getComputedStyle(folded.querySelector(':scope > .ezco-mde-comment-bubble') as HTMLElement).paddingTop).toBe('0px')
        expect(folded.querySelector('.ezco-mde-comment-content')).toBeNull()
        expect(folded.querySelector('.ezco-mde-comment-folded-hint')?.textContent).toBe('1 reply')
        expect(tool(folded, 'Expand').textContent).toBe('[+]')
        tool(folded, 'Expand').click()
        await waitFor(() => messageOf(card(container, second), carol) !== null, 2000)
        // Every message has the fold, the comment itself too.
        expect(tool(messageOf(card(container, second), carol), 'Collapse')).not.toBeUndefined()
        tool(messageOf(card(container, second), second), 'Collapse').click()
        await waitFor(() => messageOf(card(container, second), bob) === null, 2000)
        expect(messageOf(card(container, second), second).querySelector('.ezco-mde-comment-folded-hint')?.textContent).toBe('2 replies')
        tool(messageOf(card(container, second), second), 'Expand').click()
        await waitFor(() => messageOf(card(container, second), bob) !== null, 2000)
    })

    it('writes a reply to a reply in its thread, which opens for it, after its own replies', async () => {
        const { editor, container, comments } = await open(1100, 'column')
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        const bob = comments.comments().find((c) => c.id === second)!.replies[0].id
        const carol = comments.comments().find((c) => c.id === second)!.replies[0].replies[0].id
        editor.commands.focusComment(second)
        await waitFor(() => !!card(container, second), 2000)
        // The comment's replies flat under it (no frame, no count to press).
        const message = () => messageOf(card(container, second), second)
        expect(threadOf(message())?.classList.contains('is-nested')).toBe(false)
        expect(threadOf(message())?.querySelector(`[data-comment="${bob}"]`)).not.toBeNull()
        expect(card(container, second).querySelector('.ezco-mde-comment-thread-frame, .ezco-mde-comment-foot-row, .is-replies')).toBeNull()
        // ↩ by bob's byline: bob's thread opens, the reply field last in
        // it, after carol's answer (whom it answers is where it stands).
        tool(toolsOf(messageOf(card(container, second), bob))!, 'Reply to @bob').click()
        await waitFor(() => !!composerIn(messageOf(card(container, second), bob)), 2000)
        const thread = threadOf(messageOf(card(container, second), bob))!
        expect(thread.classList.contains('is-nested')).toBe(true)
        expect([...thread.children].map((c) => c.getAttribute('data-comment') ?? c.className)).toEqual([carol, 'ezco-mde-comment-reply is-nested'])
        expect(thread.querySelector('.ezco-mde-comment-reply-to')).toBeNull()
        await waitFor(() => document.activeElement === composerIn(messageOf(card(container, second), bob)), 2000)
        // Escape puts that composer away; the thread is still read.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !composerIn(messageOf(card(container, second), bob)), 2000)
        expect(comments.active()).toBe(second)
        expect(card(container, second)).not.toBeNull()
        // Posted, the answer is bob's.
        tool(toolsOf(messageOf(card(container, second), bob))!, 'Reply to @bob').click()
        await write(composerIn(messageOf(card(container, second), bob))!, 'To bob.')
        await waitFor(() => comments.comments().find((c) => c.id === second)!.replies[0].replies.length === 2, 4000)
        await waitFor(() => !!threadOf(messageOf(card(container, second), bob))?.textContent?.includes('To bob.'), 3000)
    })

    it('shows every comment in a panel on request, and puts it away', async () => {
        const { editor, container, comments } = await open(1100, 'float')
        const first = idOf(comments, 'First.')
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        await viaMenu(messageOf(card(container, first), first), 'Show in comments panel')
        await waitFor(() => !margin(container).classList.contains('is-floating'), 3000)
        await frames()
        expect(visibleCards(container).length).toBe(3)
        expect(container.querySelector('.ezco-mde-comments .ezco-mde-comment-margin')).not.toBeNull()
        await viaMenu(messageOf(card(container, first), first), 'Hide comments panel')
        await waitFor(() => margin(container).classList.contains('is-floating'), 3000)
        expect(container.querySelector('.ezco-mde-comments')).toBeNull()
        // Back over the note: the one looked at under its text again.
        expect(margin(container).style.width).toBe('')
        await waitFor(() => !!card(container, first) && !card(container, first).hidden, 2000)
        await frames()
        const box = card(container, first).getBoundingClientRect()
        const end = editor.view.coordsAtPos(comments.comments().find((c) => c.id === first)!.target.range!.to, -1)
        expect(box.top).toBeGreaterThanOrEqual(end.bottom)
        expect(box.top - end.bottom).toBeLessThan(24)
        expect(editor.commands.toggleCommentsPanel()).toBe(true)
        await waitFor(() => !margin(container).classList.contains('is-floating'), 3000)
    })

    it('offers nothing to write or react with without an author', async () => {
        const { container, comments } = await open(1100, 'column', FILES, null)
        const first = idOf(comments, 'First.')
        expect([...toolsOf(messageOf(card(container, first), first))!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Comment menu'])
        expect(card(container, first).querySelector('.ezco-mde-comment-reply')).toBeNull()
        expect(await menuLabels(messageOf(card(container, first), first))).toEqual(['Hide comments panel'])
        expect(reactOf(messageOf(card(container, first), first))).toBeNull()
        expect(card(container, first).querySelector('.ezco-mde-reaction-grid')).toBeNull()
    })

    it('opens an unwritten comment as a file with somewhere to write, saving it as it is typed', async () => {
        const { editor, container, comments, vault } = await open(900, 'float')
        editor.commands.setTextSelection(rangeOf(editor, 'number 7'))
        editor.commands.startComment()
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text'), 2000)
        // Nothing typed yet: no menu offers the long way any more (m5
        // comments-3); the command makes the document and loads it as the note.
        expect(container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-menu-button')).toBeNull()
        editor.commands.addComment({ body: '', ranges: [rangeOf(editor, 'number 7')], open: true })
        await waitFor(() => /^comments\/Review\/theo /.test((editor.storage as any).persistence.options.filepath ?? ''), 4000)
        const path = (editor.storage as any).persistence.options.filepath as string
        // The document exists, holding only its reference: not a comment until
        // something is written under it.
        expect(await vault.fs.readFile(path)).toBe('![[Review#:~:text=number%207]]\n')
        expect(comments.comments().some((c) => c.author === 'theo')).toBe(false)
        // The caret is in a paragraph of its own under the reference, ready for the text.
        await waitFor(() => editor.isFocused && editor.state.selection.$from.parent.type.name === 'paragraph', 2000)
        await userEvent.keyboard('Written as a file.')
        await waitFor(async () => (await vault.fs.readFile(path)).includes('![[Review#:~:text=number%207]]\n\nWritten as a file.'), 4000)
        expect(await vault.fs.exists(path)).toBe(true)
    })

    it('drops a reply opened as a file and left with nothing written', async () => {
        const { editor, container, comments, vault } = await open(900, 'float')
        const first = idOf(comments, 'First.')
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        tool(messageOf(card(container, first), first), 'Reply…').click()
        await waitFor(() => document.activeElement === composerIn(messageOf(card(container, first), first)), 2000)
        editor.commands.replyToComment(first, '', { open: true })
        await waitFor(() => /^comments\/Review\/theo /.test((editor.storage as any).persistence.options.filepath ?? ''), 4000)
        const path = (editor.storage as any).persistence.options.filepath as string
        expect(await vault.fs.exists(path)).toBe(true)
        // Left with nothing under its reference and put down (the note loaded
        // again), the document goes.
        await (editor.storage as any).persistence.loadFile('Review.md')
        await waitFor(async () => !(await vault.fs.exists(path)), 4000)
        await waitFor(() => comments.comments().find((c) => c.id === first)!.replies.length === 0, 3000)
    })

    it('marks a draft comment with a tag of its own at its text’s end, dashed, keeps it there when put down, and brings its composer back from the tag', async () => {
        const { editor, container, comments } = await open(900, 'float')
        await waitFor(() => marks(container).length === 4, 3000)
        const { from, to } = rangeOf(editor, 'number 7')
        const line = () => editor.view.coordsAtPos(from, 1)
        const draftMark = () => marks(container).find((m) => m.dataset.kind === 'draft')
        editor.commands.setTextSelection({ from, to })
        editor.commands.startComment()
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text'), 2000)
        // Being written: a dashed tag of its own after the text, lit.
        await waitFor(() => !!draftMark(), 2000)
        expect(draftMark()!.classList.contains('is-draft')).toBe(true)
        expect(draftMark()!.classList.contains('is-open')).toBe(true)
        expect(draftMark()!.title).toBe('Your comment, being written')
        expect(draftMark()!.querySelector('path')?.getAttribute('stroke-dasharray')).not.toBeNull()
        const box = draftMark()!.getBoundingClientRect()
        expect(box.top + box.height / 2).toBeGreaterThan(line().top)
        expect(box.top + box.height / 2).toBeLessThan(line().bottom)
        expect(marks(container).length).toBe(5)
        // In the accent, not the comments' colour.
        expect(getComputedStyle(draftMark()!).color).not.toBe(getComputedStyle(markOfIn(container, idOf(comments, 'First.'))).color)
        const field = container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text') as HTMLElement
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.keyboard('Half a comment')
        await waitFor(() => localStorage.getItem('ezco-mde-comment-draft:Review.md:new:') === 'Half a comment', 2000)
        expect(localStorage.getItem('ezco-mde-comment-draft:Review.md:new:at')).toBe(':~:text=number%207')
        // Put down (Escape; there is no Cancel): the composer goes, the
        // mark stays, unlit, with the draft.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !container.querySelector('.ezco-mde-comment-card.is-draft'), 2000)
        await waitFor(() => !!draftMark() && !draftMark()!.classList.contains('is-open'), 2000)
        expect(draftMark()!.title).toBe('Your draft comment')
        expect(editor.view.dom.querySelector('.ezco-mde-comment.is-draft')).toBeNull()
        // The mark brings the composer back, on its words, with what was typed.
        draftMark()!.click()
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text'), 2000)
        expect(wordsOf(container, '.ezco-mde-comment.is-draft')).toBe('number 7')
        await waitFor(() => (container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text') as HTMLElement).textContent === 'Half a comment', 2000)
        await waitFor(() => draftMark()?.classList.contains('is-open') === true, 2000)
        // Pressed again while open, the composer takes the focus back.
        ;(editor.view.dom as HTMLElement).focus()
        draftMark()!.click()
        await waitFor(() => document.activeElement === container.querySelector('.ezco-mde-comment-card.is-draft .ezco-mde-comment-text'), 2000)
        // Posted, the draft's mark is a comment's, and nothing is kept.
        await userEvent.keyboard(', finished.')
        await userEvent.keyboard('{Control>}{Enter}{/Control}')
        await waitFor(() => comments.comments().some((c) => c.author === 'theo'), 4000)
        await waitFor(() => !draftMark() && marks(container).length === 5, 3000)
        expect(localStorage.getItem('ezco-mde-comment-draft:Review.md:new:')).toBeNull()
        expect(localStorage.getItem('ezco-mde-comment-draft:Review.md:new:at')).toBeNull()
        const mine = comments.comments().find((c) => c.author === 'theo')!
        expect(mine.body).toBe('Half a comment, finished.')
        expect(markOfIn(container, mine.id).dataset.kind).toBe('comments')
    })

    it('names a second comment made in the same minute after its author too', () => {
        expect(authorOf('comments/Review/theo 2026-09-27 00.25 2.md')).toEqual({ author: 'theo', time: '2026-09-27T00:25' })
        // And the copies a conflict keeps.
        expect(authorOf('comments/Review/theo 2026-09-27 00.25 (conflict a1b2c3).md')).toEqual({ author: 'theo', time: '2026-09-27T00:25' })
        expect(authorOf('comments/Review/theo 2026-09-27 00.25 2 (alice, 2026-09-27 12.04 a1b2c3).md')).toEqual({ author: 'theo', time: '2026-09-27T00:25' })
    })
})

describe('Within the note', () => {
    const paragraphOf = (editor: MarkdownEditor, text: string) => {
        const { node } = editor.view.domAtPos(rangeOf(editor, text).from)
        return (node instanceof HTMLElement ? node : node.parentElement!).closest('p') as HTMLElement
    }
    /** The right edge of a block's own text (not of a box in it). */
    const textRight = (block: HTMLElement) => {
        let right = -Infinity
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.parentElement?.closest('.ezco-mde-comment-inline')) continue
            range.selectNodeContents(node)
            for (const r of range.getClientRects()) if (r.width > 0) right = Math.max(right, r.right)
        }
        return right
    }
    const lineTop = (editor: MarkdownEditor, text: string) => editor.view.coordsAtPos(rangeOf(editor, text).from).top
    const lineHeight = (block: HTMLElement) => parseFloat(getComputedStyle(block).lineHeight)

    it('stands an open comment beside its text, the paragraph in one column and the card in the other, and leaves the Markdown alone', async () => {
        const { editor, container, comments } = await open(900, 'float', FILES, 'theo', false, undefined, true)
        await waitFor(() => marks(container).length === 4, 3000)
        const first = idOf(comments, 'First.')
        const markdown = getMarkdownContent(editor)
        const p2 = paragraphOf(editor, 'Paragraph 2 says')
        const p3 = paragraphOf(editor, 'Paragraph 3 says')
        const gap = p3.getBoundingClientRect().top - p2.getBoundingClientRect().bottom
        const wide = p2.getBoundingClientRect()
        markOfIn(container, first).click()
        await waitFor(() => visibleCards(container).length === 1, 2000)
        await frames()
        const box = card(container, first).parentElement as HTMLElement
        // In a box of the note's own, in the paragraph, which is a row now.
        expect(box.classList.contains('ezco-mde-comment-inline')).toBe(true)
        expect(box.parentElement).toBe(p2)
        expect(p2.classList.contains('ezco-mde-beside')).toBe(true)
        expect(box.getAttribute('contenteditable')).toBe('false')
        const b = box.getBoundingClientRect()
        const p = p2.getBoundingClientRect()
        // The card in the right column, half the paragraph at most, the text in the left one.
        expect(b.width).toBeLessThanOrEqual(300)
        expect(b.width).toBeGreaterThan(200)
        expect(b.right).toBeCloseTo(p.right, 0)
        expect(textRight(p2)).toBeLessThanOrEqual(b.left - 8)
        expect(parseFloat(getComputedStyle(p2).paddingRight)).toBeCloseTo(b.width + 16, 0)
        expect(p.width).toBeCloseTo(wide.width, 0)
        // Level with the line its text starts on, in the paragraph, which holds it; what follows is below it.
        expect(Math.abs(b.top - lineTop(editor, 'Paragraph 2 says'))).toBeLessThan(lineHeight(p2))
        expect(b.top).toBeGreaterThanOrEqual(p.top)
        expect(p.bottom).toBeGreaterThanOrEqual(b.bottom - 1)
        expect(p3.getBoundingClientRect().top).toBeGreaterThanOrEqual(p.bottom)
        for (const other of editor.view.dom.querySelectorAll(':scope > p')) if (other !== p2) expect(overlap(other.getBoundingClientRect(), b)).toBe(false)
        expect(getComputedStyle(card(container, first)).position).toBe('relative')
        // The card is the chrome's, not the note's: its own face, at the chrome's size.
        expect(getComputedStyle(box).fontSize).toBe('13px')
        expect(getComputedStyle(card(container, first).querySelector('.ezco-mde-comment-bubble') as HTMLElement).boxShadow).not.toBe('none')
        // The note's text is as it was, and so is its Markdown.
        expect(getMarkdownContent(editor)).toBe(markdown)
        expect(editor.state.doc.textContent).not.toContain('First.')
        expect(markOfIn(container, first).classList.contains('is-open')).toBe(true)
        // Escape in the card: the column is given back, the paragraphs are as they were, the note has the focus.
        card(container, first).focus()
        await userEvent.keyboard('{Escape}')
        await waitFor(() => comments.active() === null && !editor.view.dom.querySelector('.ezco-mde-comment-inline'), 3000)
        expect(p2.classList.contains('ezco-mde-beside')).toBe(false)
        expect(p2.style.paddingRight).toBe('')
        expect(p2.style.minHeight).toBe('')
        expect(p2.getBoundingClientRect().height).toBeCloseTo(wide.height, 0)
        expect(p3.getBoundingClientRect().top - p2.getBoundingClientRect().bottom).toBeCloseTo(gap, 0)
        expect(getMarkdownContent(editor)).toBe(markdown)
        await waitFor(() => editor.isFocused, 2000)
    })

    it('slides the card in from under the mark as the paragraph narrows into its column, and back out as the column is given back', async () => {
        const { editor, container, comments } = await open(900, 'float', FILES, 'theo', false, undefined, true)
        await waitFor(() => marks(container).length === 4, 3000)
        const first = idOf(comments, 'First.')
        const p2 = paragraphOf(editor, 'Paragraph 2 says')
        const p3 = paragraphOf(editor, 'Paragraph 3 says')
        const p3Top = p3.getBoundingClientRect().top
        const wide = p2.getBoundingClientRect()
        markOfIn(container, first).click()
        await waitFor(() => visibleCards(container).length === 1, 2000)
        const box = card(container, first).parentElement as HTMLElement
        const moving = () => p2.getAnimations({ subtree: true }).filter((a) => a.playState !== 'finished')
        await waitFor(() => moving().length === 2, 2000)
        for (const a of moving()) a.pause()
        // At the start: the paragraph as it was, at its full width, the
        // card wholly right of it, clipped, level with the mark's line.
        for (const a of moving()) a.currentTime = 0
        await raf(1)
        let b = box.getBoundingClientRect()
        let p = p2.getBoundingClientRect()
        const mark = markOfIn(container, first).getBoundingClientRect()
        expect(parseFloat(getComputedStyle(p2).paddingRight)).toBe(0)
        expect(p.height).toBeCloseTo(wide.height, 0)
        expect(p3.getBoundingClientRect().top).toBeCloseTo(p3Top, 0)
        expect(b.left).toBeGreaterThanOrEqual(p.right)
        // (From the note's right edge: the tag is in the line now, not in
        // the column beside it.)
        expect(b.left).toBeGreaterThanOrEqual(mark.right)
        expect(Math.abs(b.top - lineTop(editor, 'Paragraph 2 says'))).toBeLessThan(lineHeight(p2))
        expect(getComputedStyle(p2).overflow).toBe('clip')
        // Half way: the column part open and the text in it, the card part way in.
        for (const a of moving()) a.currentTime = 150
        await raf(1)
        b = box.getBoundingClientRect()
        p = p2.getBoundingClientRect()
        const pad = parseFloat(getComputedStyle(p2).paddingRight)
        expect(pad).toBeGreaterThan(0)
        expect(pad).toBeLessThan(b.width + 16)
        expect(b.left).toBeLessThan(p.right)
        expect(b.right).toBeGreaterThan(p.right)
        expect(textRight(p2)).toBeLessThanOrEqual(p.right - pad + 1)
        // At rest: the card in its column, the paragraph holding it, nothing clipped.
        for (const a of moving()) a.finish()
        await frames()
        b = box.getBoundingClientRect()
        p = p2.getBoundingClientRect()
        expect(b.right).toBeCloseTo(p.right, 0)
        expect(parseFloat(getComputedStyle(p2).paddingRight)).toBeCloseTo(b.width + 16, 0)
        expect(p.bottom).toBeGreaterThanOrEqual(b.bottom - 1)
        // Closing: the same way back out, the column closing behind it.
        card(container, first).focus()
        await userEvent.keyboard('{Escape}')
        await waitFor(() => moving().length === 2, 2000)
        for (const a of moving()) a.pause()
        for (const a of moving()) a.currentTime = 150
        await raf(1)
        b = box.getBoundingClientRect()
        p = p2.getBoundingClientRect()
        expect(b.right).toBeGreaterThan(p.right + 1)
        expect(parseFloat(getComputedStyle(p2).paddingRight)).toBeLessThan(b.width + 16)
        expect(parseFloat(getComputedStyle(p2).paddingRight)).toBeGreaterThan(0)
        for (const a of moving()) a.finish()
        await waitFor(() => comments.active() === null && !editor.view.dom.querySelector('.ezco-mde-comment-inline'), 3000)
        expect(p3.getBoundingClientRect().top).toBeCloseTo(p3Top, 0)
        expect(p2.style.paddingRight).toBe('')
    })

    it('opens two comments on a paragraph one under the other beside it, and a click elsewhere closes them', async () => {
        const { editor, container, comments } = await open(900, 'float', FILES, 'theo', false, undefined, true)
        await waitFor(() => marks(container).length === 4, 3000)
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        const third = idOf(comments, 'Third, same line.')
        // (A tag opens its own thread and closes the others: two stand open
        // together as a stack does, or as the command opens them.)
        markOfIn(container, second).click()
        await waitFor(() => visibleCards(container).length === 1, 2000)
        await frames()
        editor.commands.toggleComments([third])
        await waitFor(() => visibleCards(container).length === 2, 2000)
        await frames()
        const p3 = paragraphOf(editor, 'Paragraph 3 says')
        const p4 = paragraphOf(editor, 'Paragraph 4 says')
        const [upper, lower] = visibleCards(container).map((c) => c.getBoundingClientRect()).sort((a, b) => a.top - b.top)
        const p = p3.getBoundingClientRect()
        expect(lower.top).toBeGreaterThanOrEqual(upper.bottom)
        expect(upper.top).toBeGreaterThanOrEqual(p.top)
        expect(p.bottom).toBeGreaterThanOrEqual(lower.bottom - 1)
        expect(textRight(p3)).toBeLessThanOrEqual(Math.min(upper.left, lower.left) - 8)
        expect(p4.getBoundingClientRect().top).toBeGreaterThanOrEqual(p.bottom)
        await userEvent.click(editor.view.dom.querySelector('h1') as HTMLElement)
        await waitFor(() => comments.active() === null && visibleCards(container).length === 0, 3000)
        expect(editor.view.dom.querySelector('.ezco-mde-comment-inline')).toBeNull()
        expect(p3.classList.contains('ezco-mde-beside')).toBe(false)
        expect(p3.style.paddingRight).toBe('')
    })

    it('stands the card under the paragraph instead where the reader asks, moving what follows down', async () => {
        const { editor, container, comments } = await open(900, 'float', FILES, 'theo', false, undefined, true)
        await settingsOf(editor).set('comments.beside', false)
        const first = idOf(comments, 'First.')
        const p2 = paragraphOf(editor, 'Paragraph 2 says')
        const p3 = paragraphOf(editor, 'Paragraph 3 says')
        const gap = p3.getBoundingClientRect().top - p2.getBoundingClientRect().bottom
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        await frames()
        const box = card(container, first).parentElement as HTMLElement
        // In a box of the note's own after the paragraph, before the next, the column's width; the card in it at the left.
        expect(box.previousElementSibling).toBe(p2)
        expect(box.nextElementSibling).toBe(p3)
        expect(p2.classList.contains('ezco-mde-beside')).toBe(false)
        const b = box.getBoundingClientRect()
        expect(b.width).toBeCloseTo(p2.getBoundingClientRect().width, 0)
        expect(card(container, first).getBoundingClientRect().width).toBeLessThanOrEqual(480)
        expect(card(container, first).getBoundingClientRect().left).toBeCloseTo(b.left, 0)
        expect(p3.getBoundingClientRect().top - p2.getBoundingClientRect().bottom).toBeGreaterThan(gap + b.height - 1)
        for (const other of editor.view.dom.querySelectorAll(':scope > p')) expect(overlap(other.getBoundingClientRect(), b)).toBe(false)
        // Beside again when asked.
        await settingsOf(editor).set('comments.beside', true)
        await waitFor(() => card(container, first)?.parentElement?.parentElement === p2, 3000)
        await frames()
        expect(p2.classList.contains('ezco-mde-beside')).toBe(true)
        expect(editor.view.dom.querySelector(':scope > .ezco-mde-comment-inline')).toBeNull()
    })

    it('writes a reply within the note without touching the note', async () => {
        const { editor, container, comments } = await open(900, 'float', FILES, 'theo', false, undefined, true)
        const first = idOf(comments, 'First.')
        const markdown = getMarkdownContent(editor)
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        expect(editor.view.dom.contains(card(container, first))).toBe(true)
        tool(messageOf(card(container, first), first), 'Reply…').click()
        const field = () => composerIn(messageOf(card(container, first), first))!
        await waitFor(() => !!field() && document.activeElement === field(), 2000)
        await userEvent.keyboard('From within the note.')
        await waitFor(() => field().textContent === 'From within the note.', 2000)
        expect(getMarkdownContent(editor)).toBe(markdown)
        expect(editor.state.doc.textContent).not.toContain('From within')
        await userEvent.keyboard('{Control>}{Enter}{/Control}')
        await waitFor(() => comments.comments().find((c) => c.id === first)!.replies.length === 1, 4000)
        expect(comments.comments().find((c) => c.id === first)!.replies[0].body).toBe('From within the note.')
        expect(getMarkdownContent(editor)).toBe(markdown)
    })

    it('floats over the note instead where the host asks, and comes within it when the reader does', async () => {
        const { editor, container, comments } = await open(900, 'float', FILES, 'theo', false, undefined, false)
        const first = idOf(comments, 'First.')
        editor.commands.focusComment(first)
        await waitFor(() => !!card(container, first), 2000)
        await frames()
        expect(margin(container).contains(card(container, first))).toBe(true)
        expect(editor.view.dom.querySelector('.ezco-mde-comment-inline')).toBeNull()
        expect(getComputedStyle(card(container, first)).position).toBe('absolute')
        expect(margin(container).hidden).toBe(false)
        // The reader's choice is over the host's.
        await settingsOf(editor).set('comments.inline', true)
        await waitFor(() => !!card(container, first) && editor.view.dom.contains(card(container, first)), 3000)
        expect(margin(container).hidden).toBe(true)
        await settingsOf(editor).set('comments.inline', false)
        await waitFor(() => !!card(container, first) && margin(container).contains(card(container, first)), 3000)
        expect(editor.view.dom.querySelector('.ezco-mde-comment-inline')).toBeNull()
    })
})

describe('What a comment shows', () => {
    const openWith = async (files: Record<string, string>, layout: Layout = 'column', width = 1100, inline?: boolean) => {
        const vault = await Vault.open(memoryVfs(files), { watch: false, identity: 'theo' })
        const container = document.createElement('div')
        container.style.cssText = `width: ${width}px; height: 700px; overflow-y: auto;`
        document.body.append(container)
        const editor = createEditor({
            element: container,
            fs: { fs: vault.fs, filepath: 'Review.md', autoSave: true },
            links: { resolver: vault.links, index: vault.links },
            search: vault.search,
            files: vault.files,
            comments: { author: 'theo', index: vault.comments, reactions: vault.reactions, margin: { layout, ...(inline === undefined ? {} : { inline }) } },
        })
        created.push({ editor, container, vault })
        const comments = (editor.storage as any).comments as CommentsStorage
        return { editor, container, vault, comments }
    }

    it('shows a fence named by a file as the note does, the file’s lines in a code block, even with fences inside', async () => {
        // A Markdown file with a fence in it, quoted in a fence named by it:
        // the outer fence is longer, as the editor writes it.
        const inner = '# A\n\n```ts\nconst x = 1\n```\n\nafter\n'
        const files = {
            'Review.md': NOTE,
            'notes.md': inner,
            'comments/Review/alice 2026-09-13 12.09.md': '![[Review#:~:text=Paragraph%201%20says]]\n\n' + '````notes.md\n' + inner + '````\n\nSaid about it.\n',
        }
        const { editor, container, comments } = await openWith(files)
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card .ezco-mde-comment-body .cm-content'), 6000)
        const body = container.querySelector('.ezco-mde-comment-card .ezco-mde-comment-body') as HTMLElement
        await waitFor(() => !!body.querySelector('.cm-content')?.textContent?.includes('after'), 6000)
        // One code block holding the whole file; the text after it a paragraph of the comment.
        expect(body.querySelectorAll('.cm-editor').length).toBe(1)
        expect([...body.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Said about it.'])
        // Shown, not written: nothing can be typed into the block.
        expect(body.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false')
        // The same document in the editor itself keeps its fence when written back.
        editor.commands.openCommentAsNote(comments.comments()[0].id)
        await waitFor(() => (editor.storage as any).persistence.options.filepath === 'comments/Review/alice 2026-09-13 12.09.md', 4000)
        await waitFor(() => !!editor.view.dom.querySelector('.cm-content'), 4000)
        expect(getMarkdownContent(editor)).toContain('\n````notes.md\n')
    })

    it('folds a long comment after a few lines, with the fold to open it', async () => {
        const long = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} of a long comment.`).join('\n\n')
        const { container } = await openWith({ 'Review.md': NOTE, 'comments/Review/alice 2026-09-13 12.09.md': `![[Review#:~:text=Paragraph%201%20says]]\n\n${long}\n` })
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-content.is-clamped'), 5000)
        const content = container.querySelector('.ezco-mde-comment-content') as HTMLElement
        const more = tool(container.querySelector('.ezco-mde-comment-card') as HTMLElement, 'Show the whole text')
        expect(more.hidden).toBe(false)
        expect(more.textContent).toBe('Show more')
        const folded = content.getBoundingClientRect().height
        more.click()
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-content.is-expanded'), 2000)
        await frames()
        expect(container.querySelector('.ezco-mde-comment-content.is-clamped')).toBeNull()
        expect((container.querySelector('.ezco-mde-comment-content') as HTMLElement).getBoundingClientRect().height).toBeGreaterThan(folded * 2)
        expect(tool(container.querySelector('.ezco-mde-comment-card') as HTMLElement, 'Fold the text').textContent).toBe('Show less')
    })

    it('folds a comment whose quoted document arrives after the comment is shown', async () => {
        const other = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the other note.`).join('\n\n')
        // The quote shares its line with text: alone on a line it would be a reference of its own.
        const files = { 'Review.md': NOTE, 'Other.md': other + '\n', 'comments/Review/alice 2026-09-13 12.09.md': '![[Review#:~:text=Paragraph%201%20says]]\n\nSee this: ![[Other]]\n' }
        const { container } = await openWith(files)
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card .ezco-mde-comment-body .ezco-mde-embed--note .ezco-mde-embed-body'), 6000)
        // The quoted note, read after the card was drawn, is what makes the text long: it is folded all the same.
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-content.is-clamped'), 5000)
        const more = tool(container.querySelector('.ezco-mde-comment-card') as HTMLElement, 'Show the whole text')
        expect(more.hidden).toBe(false)
        expect(more.textContent).toBe('Show more')
    })

    // (Floating over the note, `inline: false`: a card within the note has
    // the note's own scroll to be seen by.)
    it('keeps a floating card within the note’s frame, scrolling inside it', async () => {
        const long = Array.from({ length: 80 }, (_, i) => `Reply line ${i + 1}.`).join('\n\n')
        const files = {
            'Review.md': NOTE,
            'comments/Review/alice 2026-09-13 12.09.md': '![[Review#:~:text=Paragraph%201%20says]]\n\nShort.\n',
            'comments/Review/bob 2026-09-13 12.10.md': `![[comments/Review/alice 2026-09-13 12.09#:~:text=Short.]]\n\n${long}\n`,
        }
        const { editor, container, comments } = await openWith(files, 'float', 900, false)
        await waitFor(() => comments.comments().length === 1 && comments.comments()[0].replies.length === 1, 5000)
        editor.commands.focusComment(comments.comments()[0].id)
        await waitFor(() => visibleCards(container).length === 1, 2000)
        await waitFor(() => visibleCards(container)[0].querySelectorAll('.ezco-mde-comment-message').length === 2, 2000)
        const reply = comments.comments()[0].replies[0].id
        await waitFor(() => !tool(messageOf(visibleCards(container)[0], reply), 'Show the whole text').hidden, 3000)
        tool(messageOf(visibleCards(container)[0], reply), 'Show the whole text').click()
        await frames()
        const frame = container.getBoundingClientRect()
        expect(visibleCards(container)[0].getBoundingClientRect().height).toBeLessThanOrEqual(frame.height - 15)
        // Grown, the card stays under its text; the note is scrolled so the
        // whole of it is in the frame.
        await waitFor(() => {
            const box = visibleCards(container)[0].getBoundingClientRect()
            return box.top >= frame.top && box.bottom <= frame.bottom
        }, 4000)
        const inside = visibleCards(container)[0].querySelector('.ezco-mde-comment-inside') as HTMLElement
        expect(inside.scrollHeight).toBeGreaterThan(inside.clientHeight)
    })

    it('scrolls a floating card under the last lines into view, growing the note’s end for it, and gives the end back', async () => {
        // A comment on the last paragraph: its card has nowhere to be but
        // under the note's end.
        const longer = ['# Review', ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the longer part, nothing to say.`), ...paragraphs].join('\n\n') + '\n'
        const files = { ...FILES, 'Review.md': longer, ...Object.fromEntries([comment('erin', '08', 'Paragraph 12 says', 'At the end.')]) }
        const { editor, container, comments } = await openWith(files, 'float', 900, false)
        await waitFor(() => comments.comments().some((c) => c.body === 'At the end.'), 4000)
        const scroller = container
        const last = comments.comments().find((c) => c.body === 'At the end.')!
        scroller.scrollTop = scroller.scrollHeight
        const before = scroller.scrollHeight
        editor.commands.focusComment(last.id)
        await waitFor(() => !!card(container, last.id), 2000)
        const host = editor.view.dom.parentElement as HTMLElement
        await waitFor(() => parseFloat(host.style.paddingBottom || '0') > 0, 3000)
        expect(scroller.scrollHeight).toBeGreaterThan(before)
        await waitFor(() => {
            const box = card(container, last.id).getBoundingClientRect()
            const frame = scroller.getBoundingClientRect()
            return box.bottom <= frame.bottom + 1 && box.top >= editor.view.coordsAtPos(last.target.range!.to, -1).bottom - 1
        }, 4000)
        // Under its text still, not moved above it.
        expect(card(container, last.id).getBoundingClientRect().top).toBeGreaterThanOrEqual(editor.view.coordsAtPos(last.target.range!.to, -1).bottom)
        // Closed, the note's end is given back.
        editor.commands.focusComment(null)
        await waitFor(() => comments.active() === null, 2000)
        await waitFor(() => !host.style.paddingBottom, 2000)
    })

    // A scenario pressed a card's chevron while the note still slid for
    // the card (Firefox's smooth scroll, ~600 ms) and missed it. The test
    // surface says when the note stands: then the card is in the frame and
    // stays where it is.
    it('says the note is scrolling for a card until it stands, the card then in the frame and still', async () => {
        const longer = ['# Review', ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the longer part, nothing to say.`), ...paragraphs].join('\n\n') + '\n'
        const files = { ...FILES, 'Review.md': longer, ...Object.fromEntries([comment('erin', '08', 'Paragraph 12 says', 'At the end.')]) }
        const { editor, container, comments } = await openWith(files, 'float', 900, false)
        await waitFor(() => comments.comments().some((c) => c.body === 'At the end.'), 4000)
        const last = comments.comments().find((c) => c.body === 'At the end.')!
        container.scrollTop = container.scrollHeight
        const scrolling = () => editor.storage.testing.state().comments?.scrolling
        expect(scrolling()).toBe(false)
        editor.commands.focusComment(last.id)
        await waitFor(() => !!card(container, last.id), 2000)
        // The card's own scroll into the frame starts once it is drawn.
        await waitFor(() => {
            const frame = container.getBoundingClientRect()
            const box = card(container, last.id).getBoundingClientRect()
            return scrolling() === false && box.top >= frame.top && box.bottom <= frame.bottom + 1
        }, 4000)
        const at = card(container, last.id).getBoundingClientRect().top
        await frames()
        await frames()
        expect(card(container, last.id).getBoundingClientRect().top).toBeCloseTo(at, 0)
    })

    // At the note's top another comment's text ("First", one paragraph
    // above) is nearer the reading line, and a layout that scrolls nothing
    // once gave it the mark.
    it('marks the comment looked at the current one at the note’s top, where another is nearer the reading line', async () => {
        const files = { ...FILES, 'Review.md': ['# Review', ...paragraphs, ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the longer part, nothing to say.`)].join('\n\n') + '\n' }
        const { editor, container, comments } = await open(1400, 'panel', files)
        await waitFor(() => margin(container).classList.contains('is-panel'), 2000)
        await frames()
        expect(container.scrollTop).toBe(0)
        const third = idOf(comments, 'Third, same line.')
        editor.commands.focusComment(third)
        await waitFor(() => card(container, third).classList.contains('is-active'), 2000)
        await frames()
        expect(card(container, third).classList.contains('is-current')).toBe(true)
    })

    it('puts the caret where the note is clicked after a card was, and the keys land there', async () => {
        // Chromium: a click into the note after a comment card had the focus
        // closed the comment on the release, before ProseMirror read the
        // caret the browser placed; that transaction wrote the old caret
        // back, and the keys went where it was before the card.
        const files = { ...FILES, 'Review.md': ['# Review', ...paragraphs, ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the longer part, nothing to say.`)].join('\n\n') + '\n' }
        const { editor, container, comments } = await open(1400, 'panel', files)
        await waitFor(() => margin(container).classList.contains('is-panel'), 2000)
        await frames()
        const paragraph = (start: string) => [...editor.view.dom.querySelectorAll('p')].find((p) => p.textContent!.startsWith(start)) as HTMLElement
        const clickEnd = async (p: HTMLElement) => {
            p.scrollIntoView({ block: 'center' })
            await frames()
            const text = p.lastChild as Text
            const range = document.createRange()
            range.setStart(text, text.length - 1)
            range.setEnd(text, text.length)
            const at = range.getBoundingClientRect()
            const box = p.getBoundingClientRect()
            await userEvent.click(p, { position: { x: at.right - box.left - 1, y: at.top - box.top + at.height / 2 } })
            await frames()
        }
        await clickEnd(paragraph('Paragraph 8 '))
        expect(editor.state.selection.$from.parent.textContent).toMatch(/^Paragraph 8 /)
        const first = idOf(comments, 'First.')
        const looked = card(container, first)
        await userEvent.click((looked.querySelector('.ezco-mde-readonly') as HTMLElement | null) ?? looked)
        await waitFor(() => comments.active() === first, 2000)
        await frames(10)
        // A moment, as a person takes: two presses within half a second
        // near the same spot are a double click to ProseMirror.
        await new Promise((r) => setTimeout(r, 600))
        // A page busy as the demo is: the release reaches the page before
        // the browser's selectionchange does (input goes first), as it did
        // there. Without it the test's click is slow enough that ProseMirror
        // reads the caret before the release.
        const busy = () => {
            const until = performance.now() + 60
            while (performance.now() < until) {
                // (busy)
            }
        }
        document.addEventListener('mousedown', busy, { capture: true, once: true })
        await clickEnd(paragraph('Paragraph 5 '))
        await userEvent.keyboard(' Typed here.')
        await waitFor(() => paragraph('Paragraph 5 ').textContent!.endsWith('number 5. Typed here.'), 2000)
        expect(paragraph('Paragraph 8 ').textContent).toBe('Paragraph 8 says something worth a comment, number 8.')
    })

    it('lists every comment in a panel, in the note’s order, marks the one being read past, and takes the note to one clicked, level with its bubble', async () => {
        // A note long enough to scroll any of its lines to the top.
        const files = { ...FILES, 'Review.md': ['# Review', ...paragraphs, ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the longer part, nothing to say.`)].join('\n\n') + '\n' }
        const { editor, container, comments } = await open(1100, 'panel', files)
        await waitFor(() => margin(container).classList.contains('is-panel'), 2000)
        // Read from the note's end, where the load once left it (the mount's
        // focus scrolled to a caret at the end; it starts at the top now).
        // At the top, "First" is nearest the reading line and the spy takes
        // "current" from the comment looked at (SESSION.md, m3 focus).
        container.scrollTop = container.scrollHeight
        await frames()
        const cards = visibleCards(container)
        expect(cards.map((c) => comments.comments().find((x) => x.id === c.dataset.comment)!.body)).toEqual(['First.', 'Second, a longer comment that wraps onto a few lines in the margin to take room.', 'Third, same line.'])
        // In the flow, one under the other, not placed by hand.
        for (const c of cards) expect(c.style.top).toBe('')
        for (let i = 1; i < cards.length; i++) expect(cards[i].getBoundingClientRect().top).toBeGreaterThan(cards[i - 1].getBoundingClientRect().bottom - 1)
        expect(getComputedStyle(margin(container)).position).toBe('sticky')
        const third = idOf(comments, 'Third, same line.')
        editor.commands.focusComment(third)
        await waitFor(() => card(container, third).classList.contains('is-active'), 2000)
        await frames()
        const m = margin(container).getBoundingClientRect()
        const box = card(container, third).getBoundingClientRect()
        expect(box.top).toBeGreaterThanOrEqual(m.top - 1)
        expect(box.bottom).toBeLessThanOrEqual(m.bottom + 1)
        // The head stays while the list scrolls.
        expect(getComputedStyle(margin(container).querySelector('.ezco-mde-comment-list') as HTMLElement).overflowY).toBe('auto')
        expect(getComputedStyle(margin(container)).overflowY).not.toBe('auto')
        // The comment looked at is the current one. Looking at it does not
        // step its card out: only the note's scroll does that (so a card
        // clicked and one read past are never both stepped out).
        expect(card(container, third).classList.contains('is-current')).toBe(true)
        await frames()
        expect(shift(card(container, third))).toBe(0)
        // As the note is read past commented text, that comment is the current one.
        const done = idOf(comments, 'Done already.')
        // (The panel's head is gone: the setting is the switch, from the
        // toolbar's settings or the file.)
        await settingsOf(editor).set('comments.showResolved', true)
        await waitFor(() => !!card(container, done), 2000)
        const textTop = (id: string) => editor.view.coordsAtPos(comments.comments().find((c) => c.id === id)!.target.range!.from, 1).top
        const frame = container.getBoundingClientRect()
        container.scrollTop += textTop(done) - (frame.top + frame.height * 0.3)
        container.dispatchEvent(new Event('scroll'))
        await waitFor(() => card(container, done).classList.contains('is-current'), 2000)
        expect(container.querySelectorAll('.ezco-mde-comment-card.is-current').length).toBe(1)
        // Its text at the reading line, the card has stepped out all the way
        // (32px); the others, far from the line, not at all; the note
        // scrolled on, it steps back in by how far the text is.
        await waitFor(() => shift(card(container, done)) < -31, 2000)
        expect(shift(card(container, third))).toBe(0)
        container.scrollTop -= frame.height * 0.2
        container.dispatchEvent(new Event('scroll'))
        await waitFor(() => shift(card(container, done)) > -31 && shift(card(container, done)) < -1, 2000)
        container.scrollTop = 0
        container.dispatchEvent(new Event('scroll'))
        await waitFor(() => !card(container, done).classList.contains('is-current'), 2000)
        expect(container.querySelectorAll('.ezco-mde-comment-card.is-current').length).toBe(1)
        await waitFor(() => shift(card(container, done)) === 0, 2000)
        // A click on a comment's bubble takes the note to its text, level
        // with the top of the bubble, and lights the comment.
        // (The card is drawn again as it becomes the one looked at: its bubble is found again.)
        const bubble = () => card(container, done).querySelector('.ezco-mde-comment-bubble.is-anchor') as HTMLElement
        expect(getComputedStyle(bubble()).cursor).toBe('pointer')
        bubble().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
        await waitFor(() => comments.active() === done, 2000)
        await waitFor(() => Math.abs(textTop(done) - bubble().getBoundingClientRect().top) < 2, 4000)
        expect(card(container, done).classList.contains('is-current')).toBe(true)
        expect(getComputedStyle(bubble()).borderTopColor).not.toBe(getComputedStyle(card(container, idOf(comments, 'First.')).querySelector('.ezco-mde-comment-bubble.is-anchor') as HTMLElement).borderTopColor)
    })

    it('takes the note to a comment clicked on its text, and anchors the cards to their text by the setting, keeping the choice', async () => {
        // The commented paragraphs far enough down the note for it to scroll
        // any of them level with a bubble.
        const files = { ...FILES, 'Review.md': ['# Review', ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the longer part, nothing to say.`), ...paragraphs].join('\n\n') + '\n' }
        const { editor, container, comments, vault } = await open(1100, 'panel', files)
        await waitFor(() => margin(container).classList.contains('is-panel'), 2000)
        await frames()
        const third = idOf(comments, 'Third, same line.')
        const textTop = () => editor.view.coordsAtPos(comments.comments().find((c) => c.id === third)!.target.range!.from, 1).top
        // A click on the comment's own text (most of the bubble), not only
        // on the bubble's edge, takes the note there.
        const body = () => card(container, third).querySelector('.ezco-mde-comment-body') as HTMLElement
        await userEvent.click(body())
        await waitFor(() => comments.active() === third, 2000)
        const bubble = () => card(container, third).querySelector('.ezco-mde-comment-bubble.is-anchor') as HTMLElement
        await waitFor(() => Math.abs(textTop() - bubble().getBoundingClientRect().top) < 2, 4000)
        // The setting (the panel's head and its switches are gone): the
        // cards anchored to their text, level with it, scrolling with the
        // note (a column), rather than a list of their own.
        await settingsOf(editor).set('comments.anchored', true)
        await waitFor(() => !margin(container).classList.contains('is-panel') && !margin(container).classList.contains('is-floating'), 2000)
        await frames()
        for (const c of visibleCards(container)) expect(c.style.top).not.toBe('')
        expect(getComputedStyle(margin(container)).position).not.toBe('sticky')
        // The one looked at exactly at its text (the others make way for it).
        expect(Math.abs(card(container, third).getBoundingClientRect().top - anchorTop(editor, comments, third))).toBeLessThan(2)
        // Anchored, the cards are still: none steps out as the note scrolls.
        container.scrollTop += 120
        container.dispatchEvent(new Event('scroll'))
        await frames()
        for (const c of visibleCards(container)) expect(shift(c)).toBe(0)
        expect(container.querySelectorAll('.ezco-mde-comment-card.is-current').length).toBeLessThanOrEqual(1)
        // No head over the column (m4 comments-2).
        expect(margin(container).querySelector('.ezco-mde-comment-margin-head')).toBeNull()
        expect(margin(container).getBoundingClientRect().height).toBeGreaterThanOrEqual(editor.view.dom.getBoundingClientRect().height - 1)
        // Kept, as a setting in the vault: another editor on it opens
        // anchored; the switch is on, and turns off.
        expect(settingsOf(editor).get('comments.anchored')).toBe(true)
        const deviceFile = settingsOf(editor).file('device')!
        await waitFor(async () => (await vault.fs.exists(deviceFile)) && (await vault.fs.readFile(deviceFile)).includes('anchored: true'), 3000)
        const again = await open(1100, 'panel', files, 'theo', false, vault.fs)
        await waitFor(() => again.container.querySelectorAll('.ezco-mde-comment-card').length === 3, 3000)
        await waitFor(() => !margin(again.container).classList.contains('is-panel'), 3000)
        await frames()
        for (const c of visibleCards(again.container)) expect(c.style.top).not.toBe('')
        const first = idOf(again.comments, 'First.')
        expect(Math.abs(card(again.container, first).getBoundingClientRect().top - anchorTop(again.editor, again.comments, first))).toBeLessThan(2)
        await settingsOf(again.editor).set('comments.anchored', false)
        await waitFor(() => margin(again.container).classList.contains('is-panel'), 2000)
        expect(settingsOf(again.editor).get('comments.anchored')).toBe(false)
        await settingsOf(again.editor).unset('comments.anchored')
    })

    it('draws the panel cards whose words are in view at full strength, the others quiet, as the note scrolls, drawing nothing again', async () => {
        // The commented paragraphs after a long part: scrolled to the top,
        // their words are out of the frame.
        const files = { ...FILES, 'Review.md': ['# Review', ...paragraphs.slice(0, 3), ...Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the longer part, nothing to say.`), ...paragraphs.slice(3)].join('\n\n') + '\n' }
        for (const layout of ['panel', 'column'] as const) {
            const { editor, container, comments } = await open(1100, layout, files)
            await waitFor(() => !margin(container).classList.contains('is-floating'), 2000)
            await frames()
            const first = idOf(comments, 'First.')
            const strength = (id: string) => Number(getComputedStyle(card(container, id)).opacity)
            const inFrame = (id: string) => {
                const r = comments.comments().find((c) => c.id === id)!.target.range!
                const top = editor.view.coordsAtPos(r.from).top
                const frame = container.getBoundingClientRect()
                return top < frame.bottom && editor.view.coordsAtPos(r.to).bottom > frame.top
            }
            // At the top: the first comment's words in view, at full strength.
            container.scrollTop = 0
            container.dispatchEvent(new Event('scroll'))
            await frames()
            expect(inFrame(first)).toBe(true)
            await waitFor(() => strength(first) === 1, 2000)
            // Scrolled away from them (with every card's words out of the
            // frame but none): quiet; nothing in the panel added or removed.
            const watched: MutationRecord[] = []
            const observer = new MutationObserver((records) => watched.push(...records))
            observer.observe(margin(container), { subtree: true, childList: true })
            for (let i = 1; i <= 8; i++) {
                container.scrollTop = i * 250
                container.dispatchEvent(new Event('scroll'))
                await raf(2)
            }
            await frames()
            expect(inFrame(first)).toBe(false)
            await waitFor(() => strength(first) < 1, 2000)
            expect(strength(first)).toBeLessThanOrEqual(0.6)
            // Back: full again.
            container.scrollTop = 0
            container.dispatchEvent(new Event('scroll'))
            await frames()
            await waitFor(() => strength(first) === 1, 2000)
            observer.disconnect()
            expect(watched.filter((r) => r.addedNodes.length || r.removedNodes.length)).toEqual([])
            // Pointed at, a quiet card comes up to full strength too.
            container.scrollTop = 2000
            container.dispatchEvent(new Event('scroll'))
            await frames()
            await waitFor(() => strength(first) < 1, 2000)
            await userEvent.hover(card(container, first).querySelector('.ezco-mde-comment-author') as HTMLElement)
            await waitFor(() => strength(first) === 1, 2000)
        }
    })

    it('tags each range at its end, in the line; ranges ending together share one tag; beside a panel a press looks at the comment, or at each in turn', async () => {
        // A fifth comment whose quote ends where the first's does: a stack.
        const files = { ...FILES, ...Object.fromEntries([comment('dave', '07', '2 says', 'Stacked.')]) }
        const { editor, container, comments } = await open(1100, 'panel', files)
        await waitFor(() => margin(container).classList.contains('is-panel'), 2000)
        // Five comments, four range ends: the first and dave's share one
        // tag; the resolved fourth is tagged still, faded.
        await waitFor(() => marks(container).length === 4, 3000)
        const first = idOf(comments, 'First.')
        const stacked = idOf(comments, 'Stacked.')
        const third = idOf(comments, 'Third, same line.')
        const done = idOf(comments, 'Done already.')
        const markOf = (id: string) => markOfIn(container, id)
        expect(markOf(stacked)).toBe(markOf(first))
        expect(markOf(third)).not.toBe(markOf(first))
        expect(markOf(done).classList.contains('is-resolved')).toBe(true)
        expect(markOf(first).classList.contains('is-resolved')).toBe(false)
        expect(markOf(first).querySelector('svg')).not.toBeNull()
        expect(markOf(first).title).toBe('2 comments')
        expect(markOf(first).textContent).toBe('2')
        // In the note's flow, after the range's last character, on its line;
        // nothing in the annotation column or the block gutter.
        const range = comments.comments().find((c) => c.id === first)!.target.range!
        const end = editor.view.coordsAtPos(range.to, -1)
        const box = markOf(first).getBoundingClientRect()
        expect(editor.view.dom.contains(markOf(first))).toBe(true)
        expect(box.top + box.height / 2).toBeGreaterThan(end.top)
        expect(box.top + box.height / 2).toBeLessThan(end.bottom)
        expect(box.right).toBeLessThanOrEqual(editor.view.dom.getBoundingClientRect().right)
        expect((container.querySelector('.ezco-mde-annotations') as HTMLElement).children.length).toBe(0)
        expect(container.querySelectorAll('.ezco-mde-gutter .ezco-mde-comment-tag').length).toBe(0)
        // The note's text is the same with the tags in it.
        expect(editor.getText()).not.toContain('2 comments')
        // A press looks at the comment; on a stack, at each in turn.
        markOf(third).click()
        await waitFor(() => comments.active() === third, 2000)
        await waitFor(() => markOf(third).classList.contains('is-active'), 2000)
        markOf(first).click()
        await waitFor(() => comments.active() === first, 2000)
        markOf(first).click()
        await waitFor(() => comments.active() === stacked, 2000)
        markOf(first).click()
        await waitFor(() => comments.active() === first, 2000)
    })

    it('shows a quoted passage as a portal: its paragraph around it, the words marked, and where they are', async () => {
        const { editor, comments } = await open(1100, 'column')
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        editor.commands.openCommentAsNote(second)
        await waitFor(() => (editor.storage as any).persistence.options.filepath === 'comments/Review/alice 2026-09-13 12.02.md', 4000)
        await waitFor(() => !!editor.view.dom.querySelector('.ezco-mde-embed--passage.has-context .ezco-mde-embed-quoted'), 5000)
        const portal = editor.view.dom.querySelector('.ezco-mde-embed--passage') as HTMLElement
        expect(portal.querySelector('.ezco-mde-embed-quoted')?.textContent).toBe('worth a comment, number 3')
        expect(portal.querySelector('.ezco-mde-embed-content')?.textContent).toBe('Paragraph 3 says something worth a comment, number 3.')
        expect(portal.querySelector('.ezco-mde-embed-meta')?.textContent).toBe('line 7')
        expect(getComputedStyle(portal).borderTopStyle).toBe('solid')
    })

    it('shows the Markdown, and nothing in it runs', async () => {
        const body = '**Bold** and [[Zoology]] <img src="x" onerror="window.__ranImg = 1"> <script>window.__ranScript = 1</script> [x](javascript:alert(1))'
        const files = { 'Review.md': NOTE, 'comments/Review/alice 2026-09-13 12.09.md': `![[Review#:~:text=Paragraph%201%20says]]\n${body}\n` }
        const vault = await Vault.open(memoryVfs(files), { watch: false, identity: 'theo' })
        const container = document.createElement('div')
        container.style.cssText = 'width: 1100px; height: 700px; overflow-y: auto;'
        document.body.append(container)
        const editor = createEditor({
            element: container,
            fs: { fs: vault.fs, filepath: 'Review.md', autoSave: true },
            links: { resolver: vault.links, index: vault.links },
            search: vault.search,
            files: vault.files,
            comments: { author: 'theo', index: vault.comments, reactions: vault.reactions, margin: { layout: 'column' } },
        })
        created.push({ editor, container, vault })
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-card .ezco-mde-comment-body'), 5000)
        const rendered = container.querySelector('.ezco-mde-comment-card .ezco-mde-comment-body') as HTMLElement
        expect(rendered.querySelector('strong')?.textContent).toBe('Bold')
        expect(rendered.querySelector('[data-wikilink]')?.textContent).toBe('Zoology')
        expect(rendered.querySelector('script, [onerror]')).toBeNull()
        expect(rendered.querySelector('a[href^="javascript" i]')).toBeNull()
        await frames()
        expect((window as any).__ranImg).toBeUndefined()
        expect((window as any).__ranScript).toBeUndefined()
    })
})

describe('After study 01 (m5 comments-3)', () => {
    const RICH = [
        '# Rich',
        '',
        'Plain *Italic* and **Bold** text ends here.',
        '',
        '## A heading',
        '',
        'Then a paragraph with a [[Review|wikilink]] in it.',
        '',
        '| Name | Kind |',
        '| --- | --- |',
        '| alpha | first |',
        '| beta | second |',
        '',
        '```ts',
        'const answer = 42',
        'console.log(answer)',
        '```',
        '',
        'An image ![a small cat](cat.png) and an embed ![[Review]] close.',
        '',
    ].join('\n')
    const RICH_FILES: Record<string, string> = {
        ...FILES,
        'Rich.md': RICH,
        'comments/Rich/alice 2026-09-13 12.10.md': '![[Rich#:~:text=Italic%20and%20Bold%20text]]\n\nOn marks.\n',
        'comments/Rich/bob 2026-09-13 12.11.md': '![[comments/Rich/alice 2026-09-13 12.10#:~:text=On%20marks.]]\n\nAgreed.\n',
    }
    async function openRich(layout: Layout) {
        const vault = await Vault.open(memoryVfs(RICH_FILES), { watch: false, identity: 'theo' })
        const made = await openVault(RICH_FILES, {
            vault,
            path: 'Rich.md',
            autoSave: true,
            size: { width: 1100, height: 700, scroll: true },
            services: ['resolver', 'index', 'search', 'files', 'comments'],
            comments: { author: 'theo', margin: { layout } },
        })
        await waitFor(() => made.comments.comments().length === 1, 3000)
        await frames()
        return made
    }

    it('draws a range over marks in pieces that light together, the ends alone reaching past their glyphs', async () => {
        const { editor, container, comments } = await openRich('float')
        const id = comments.comments()[0].id
        const pieces = () => [...container.querySelectorAll<HTMLElement>(`.ezco-mde-body .${rangeClass(id)}`)]
        // One piece per text node, and the first and last characters apart
        // (their own decorations: the only ones reaching past their glyphs).
        await waitFor(() => pieces().length === 6, 2000)
        expect(pieces().map((p) => p.textContent)).toEqual(['I', 'talic', ' and ', 'Bold', ' tex', 't'])
        expect(pieces().map((p) => [p.classList.contains('is-start'), p.classList.contains('is-end')])).toEqual([[true, false], [false, false], [false, false], [false, false], [false, false], [false, true]])
        // No piece reaches over the one before: the italic's last glyph whole.
        const style = (p: HTMLElement) => getComputedStyle(p)
        expect(pieces().slice(1).every((p) => style(p).marginLeft === '0px')).toBe(true)
        expect(pieces().slice(0, -1).every((p) => style(p).marginRight === '0px')).toBe(true)
        expect(style(pieces()[0]).marginLeft).toBe('-3px')
        expect(style(pieces()[5]).marginRight).toBe('-3px')
        const rest = style(pieces()[0]).backgroundColor
        // Pointed at, any piece lights them all (a sheet, not a class on the
        // pieces: ProseMirror would draw the block again).
        await userEvent.hover(pieces()[2])
        await waitFor(() => comments.hovered().includes(id), 2000)
        await waitFor(() => pieces().every((p) => style(p).backgroundColor !== rest && style(p).backgroundColor === style(pieces()[0]).backgroundColor), 2000)
        expect(pieces().every((p) => p.getAttribute('class')!.split(' ').every((c) => !/hover/.test(c)))).toBe(true)
        await userEvent.unhover(pieces()[2])
        await waitFor(() => comments.hovered().length === 0, 2000)
        await waitFor(() => pieces().every((p) => style(p).backgroundColor === rest), 2000)
        // The tag lights the range too.
        await userEvent.hover(markOfIn(container, id))
        await waitFor(() => comments.hovered().includes(id), 2000)
        await userEvent.unhover(markOfIn(container, id))
        void editor
    })

    it('trims a selection ending at a code window’s start to the words chosen', async () => {
        const { editor } = await openRich('float')
        const beta = rangeOf(editor, 'second')
        // The fence's first character's position: its content's start.
        const code = rangeOf(editor, 'const answer').from
        expect(trimmedToText(editor.state.doc, beta.from, code)).toEqual({ from: beta.from, to: beta.to })
        expect(trimmedToText(editor.state.doc, beta.from, code + 5)).toEqual({ from: beta.from, to: code + 5 })
        expect(trimmedToText(editor.state.doc, beta.to, code)).toBeNull()
    })

    it('quotes each kind of range in one line', async () => {
        const { editor } = await openRich('float')
        const span = (a: string, b: string) => [rangeOf(editor, a).from, rangeOf(editor, b).to] as const
        const quote = (a: string, b: string) => quotedParts(editor.state.doc, ...span(a, b))
        // Prose with marks: the words alone.
        const end = rangeOf(editor, ' text ends').from + ' text'.length
        expect(quotedParts(editor.state.doc, rangeOf(editor, 'Italic').from, end)).toEqual([{ kind: 'text', text: 'Italic and Bold text' }])
        // A heading and the paragraph after it, a wikilink by its text.
        expect(quoteText(quote('A heading', 'in it.'))).toBe('A heading Then a paragraph with a wikilink in it.')
        // A table: its cells joined.
        expect(quoteText(quote('alpha', 'second'))).toBe('alpha · first · beta · second')
        // A code block: its first line, in code, "…" after it.
        expect(quote('const answer', 'log(answer)')).toEqual([{ kind: 'code', text: 'const answer = 42 …' }])
        // An image by its alt text, an embed by its name, set apart.
        const media = quote('An image', 'close.')
        expect(media.filter((p) => p.kind === 'embed').map((p) => p.text)).toEqual(['a small cat', 'Review'])
        expect(quoteText(media)).toBe('An image a small cat and an embed Review close.')
        // Across a paragraph into a code block.
        expect(quote('beta', 'const answer').map((p) => p.kind)).toEqual(['text', 'code'])
    })

    it('shows the panel’s card quoting its words on one line, its replies behind their count until looked at', async () => {
        const { editor, container, comments } = await openRich('column')
        const id = comments.comments()[0].id
        await waitFor(() => !!card(container, id), 2000)
        const quoted = () => card(container, id).querySelector('.ezco-mde-comment-bubble.is-anchor > .ezco-mde-comment-quoted') as HTMLElement | null
        const words = () => quoted()?.querySelector('.ezco-mde-comment-quoted-text')?.textContent
        expect(words()).toBe('Italic and Bold text')
        const text = quoted()!.querySelector('.ezco-mde-comment-quoted-text') as HTMLElement
        expect(getComputedStyle(text).fontStyle).toBe('italic')
        expect(getComputedStyle(text).whiteSpace).toBe('nowrap')
        // Not looked at: the comment alone, "1 reply" for the rest.
        expect(card(container, id).querySelectorAll('.ezco-mde-comment-message.is-reply').length).toBe(0)
        expect(card(container, id).querySelector('.ezco-mde-comment-reply')).toBeNull()
        const summary = card(container, id).querySelector('.ezco-mde-comment-replies-summary') as HTMLButtonElement
        expect(summary.textContent).toBe('1 reply')
        summary.click()
        await waitFor(() => comments.active() === id, 2000)
        await waitFor(() => card(container, id).querySelectorAll('.ezco-mde-comment-message.is-reply').length === 1, 2000)
        expect(card(container, id).querySelector('.ezco-mde-comment-replies-summary')).toBeNull()
        expect(card(container, id).querySelector('.ezco-mde-comment-reply')).not.toBeNull()
        await waitFor(() => getComputedStyle(quoted()!.querySelector('.ezco-mde-comment-quoted-text')!).whiteSpace === 'normal', 2000)
        // The words edited in the note: the quote follows, in place.
        const box = quoted()
        editor.commands.insertContentAt(rangeOf(editor, 'Bold').to, 'er')
        await waitFor(() => words() === 'Italic and Bolder text', 2000)
        expect(quoted()).toBe(box)
        // The card's looked-at state has no background of its own.
        expect(getComputedStyle(card(container, id)).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    })

    it('says when in short, the whole time in its title, and keeps the clock in place', async () => {
        const now = Date.parse('2026-09-20T12:00:00Z')
        expect(ago('2026-09-20T11:59:40Z', now)).toBe('now')
        expect(ago('2026-09-20T11:55:00Z', now)).toBe('5m')
        expect(ago('2026-09-20T10:30:00Z', now)).toBe('1h')
        expect(ago('2026-09-19T11:00:00Z', now)).toBe('1d')
        expect(ago('2026-09-12T12:00:00Z', now)).toBe('1w')
        expect(ago('2026-08-01T12:00:00Z', now)).toMatch(/^[A-Z][a-z]{2} \d{1,2}$|^\d{1,2} [A-Z][a-z]{2}$/)
        expect(ago('2025-08-01T12:00:00Z', now)).toMatch(/2025/)
        const { container, comments } = await openRich('float')
        const id = comments.comments()[0].id
        comments.focus(id)
        await waitFor(() => !!card(container, id), 2000)
        const time = card(container, id).querySelector('time.ezco-mde-comment-time') as HTMLTimeElement
        expect(time.title).toBe(when(time.dateTime))
        // Brought up to another moment: the text changes in place, nothing
        // put in or taken out (nothing flashes).
        const seen: MutationRecord[] = []
        const watch = new MutationObserver((records) => seen.push(...records))
        watch.observe(card(container, id), { subtree: true, childList: true, characterData: true })
        expect(refreshTimes(card(container, id), Date.parse(time.dateTime) + 3 * 60_000)).toBeGreaterThan(0)
        await raf(1)
        watch.disconnect()
        expect(time.textContent).toBe('3m')
        expect(seen.filter((r) => r.type === 'childList').length).toBe(0)
        expect(seen.some((r) => r.type === 'characterData')).toBe(true)
    })
})

// ── The composers: one input, one icon button (mission 10, item 2) ─────────
//
// The maintainer asked for the new comment's composer without its head
// (at most the writer's disc in a column of its own), without Cancel, its
// one action an icon with no coloured border, and for Backspace or Delete
// in the empty input to give the draft up. These drive it as a person
// does (the comment's key, typed text, Tab, a click) and measure what was
// asked: boxes, computed borders, where the focus and the draft are.
describe('The composers (mission 10, item 2)', () => {
    const DRAFT = '.ezco-mde-comment-card.is-draft'
    const draftCard = (c: HTMLElement) => c.querySelector(DRAFT) as HTMLElement | null
    const draftField = (c: HTMLElement) => c.querySelector(`${DRAFT} .ezco-mde-comment-text`) as HTMLElement | null
    const draftTag = (c: HTMLElement) => marks(c).find((m) => m.dataset.kind === 'draft')
    const KEPT = 'ezco-mde-comment-draft:Review.md:new:'
    /** A colour as the browser computes it for `value` (a token), on `at`. */
    const colourOf = (at: HTMLElement, value: string) => {
        const probe = document.createElement('span')
        probe.style.color = value
        at.append(probe)
        const colour = getComputedStyle(probe).color
        probe.remove()
        return colour
    }
    const borders = (el: HTMLElement) => {
        const s = getComputedStyle(el)
        return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth]
    }
    /** The lines `el`'s text is laid out in: each line's left and right
     *  edge, top to bottom (a Range's rects, grouped by their tops). */
    const linesOf = (el: HTMLElement) => {
        const rows: { top: number; bottom: number; left: number; right: number }[] = []
        // (Text node by text node: a range over the element also gives
        // the boxes of the blocks it holds whole.)
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const r of range.getClientRects()) {
                if (r.width < 0.5) continue
                const row = rows.find((row) => Math.abs(row.top - r.top) < r.height / 2)
                if (row) {
                    row.left = Math.min(row.left, r.left)
                    row.right = Math.max(row.right, r.right)
                } else rows.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
            }
        }
        return rows.sort((a, b) => a.top - b.top)
    }
    /** A computed colour as [r, g, b, a], channels 0 to 1 (`rgb()`,
     *  `rgba()`, and the `color(srgb …)` a `color-mix` computes to). */
    const rgba = (colour: string): [number, number, number, number] => {
        const n = (colour.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)
        if (colour.startsWith('color(')) return [n[0], n[1], n[2], n[3] ?? 1]
        return [n[0] / 255, n[1] / 255, n[2] / 255, n[3] ?? 1]
    }
    /** WCAG's contrast ratio of two opaque colours. */
    const contrast = (a: string, b: string) => {
        const lum = (c: string) => {
            const [r, g, bl, alpha] = rgba(c)
            expect(alpha).toBe(1)
            const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
            return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl)
        }
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
        return (hi + 0.05) / (lo + 0.05)
    }
    /** The disc a composer's button draws: its fill's box (the button's
     *  content box while the fill is clipped to it, else the whole box). */
    const discOf = (button: HTMLElement) => {
        const s = getComputedStyle(button)
        const r = button.getBoundingClientRect()
        const inset = s.backgroundClip === 'content-box' ? parseFloat(s.paddingTop) : 0
        return { left: r.left + inset, right: r.right - inset, top: r.top + inset, bottom: r.bottom - inset, width: r.width - 2 * inset, height: r.height - 2 * inset }
    }
    /** How many transitions are still running on `el`. */
    const getAnimationsOf = (el: HTMLElement) => el.getAnimations().filter((a) => a.playState === 'running').length
    /** Run `check` with the page in `theme` (the editor follows
     *  `data-theme` on the root), the theme taken off after. */
    async function inTheme(theme: 'light' | 'dark', check: () => Promise<void>) {
        document.documentElement.setAttribute('data-theme', theme)
        try {
            await check()
        } finally {
            document.documentElement.removeAttribute('data-theme')
        }
    }
    /** The composer for a new comment on `words`, opened by its key with
     *  the words selected, its field holding the focus. */
    async function compose(made: { editor: MarkdownEditor; container: HTMLElement }, words: string) {
        const { editor, container } = made
        editor.commands.setTextSelection(rangeOf(editor, words))
        editor.commands.focus()
        await waitFor(() => editor.view.hasFocus(), 2000)
        await userEvent.keyboard(mod('{Alt>}m{/Alt}'))
        await waitFor(() => !!draftCard(container)?.style.top, 2000)
        await waitFor(() => document.activeElement === draftField(container), 2000)
        return { card: draftCard(container)!, field: draftField(container)! }
    }

    it('writes a new comment beside the writer’s disc: no head, no name, no Cancel, one borderless icon button, the card one row tall', async () => {
        const made = await open(1100, 'float')
        const { container } = made
        const { card: draft, field } = await compose(made, 'number 5')
        // No head and no name: the disc alone says who writes.
        expect(draft.querySelector('.ezco-mde-comment-head')).toBeNull()
        expect(draft.querySelector('.ezco-mde-comment-author')).toBeNull()
        expect(draft.textContent).not.toContain('theo')
        expect(draft.textContent).not.toContain('@')
        const disc = draft.querySelector('.ezco-mde-comment-avatar') as HTMLElement
        expect(disc.textContent).toBe('TH')
        // In a column of its own at the input's top left: wholly left of
        // the input, its top within a few px of the input's, its middle on
        // the first line's.
        const input = draft.querySelector('.ezco-mde-comment-input') as HTMLElement
        const discBox = disc.getBoundingClientRect()
        const inputBox = input.getBoundingClientRect()
        expect(discBox.right).toBeLessThanOrEqual(inputBox.left)
        expect(Math.abs(discBox.top - inputBox.top)).toBeLessThanOrEqual(4)
        const line = parseFloat(getComputedStyle(field).lineHeight)
        const firstLine = field.getBoundingClientRect().top + parseFloat(getComputedStyle(field).paddingTop) + line / 2
        expect(Math.abs(discBox.top + discBox.height / 2 - firstLine)).toBeLessThanOrEqual(1.5)
        // One button: an icon, named, with the key in its title; no text
        // and so no "Cancel"; 24px at least; no border of any colour.
        const buttons = [...draft.querySelectorAll('button')]
        expect(buttons.length).toBe(1)
        const post = buttons[0]
        expect(buttons.some((b) => b.textContent?.trim() === 'Cancel')).toBe(false)
        expect(post.getAttribute('aria-label')).toBe('Comment')
        expect(post.textContent).toBe('')
        expect(post.querySelector('svg')).not.toBeNull()
        expect(post.title).toContain('Enter')
        const postBox = post.getBoundingClientRect()
        expect(postBox.width).toBeGreaterThanOrEqual(24)
        expect(postBox.height).toBeGreaterThanOrEqual(24)
        expect(borders(post)).toEqual(['0px', '0px', '0px', '0px'])
        // Nothing typed: disabled and quiet (the muted ink on the menus'
        // faint fill: the same disc, only weaker; the fix round's 5).
        expect(post.disabled).toBe(true)
        expect(getComputedStyle(post).backgroundColor).toBe(colourOf(draft, 'var(--ezco-mde-context-menu-item-bg-hover)'))
        expect(getComputedStyle(post).color).toBe(colourOf(draft, 'var(--ezco-mde-context-menu-item-color-muted)'))
        // The placeholder stays.
        expect(field.querySelector('[data-placeholder]')?.getAttribute('data-placeholder')).toBe('Comment…')
        // Compact: one row of text and the card's padding, not three rows.
        expect(draft.getBoundingClientRect().height).toBeLessThan(line + 32)
        // The card is the menus' surface in their hairline, with their
        // shadow: no accent on the card or on the bubble in it.
        expect(getComputedStyle(draft).borderTopColor).toBe(colourOf(draft, 'var(--ezco-mde-context-menu-border)'))
        expect(getComputedStyle(draft).boxShadow).not.toBe('none')
        const bubble = draft.querySelector('.ezco-mde-comment-bubble') as HTMLElement
        expect(borders(bubble)).toEqual(['0px', '0px', '0px', '0px'])
        expect(getComputedStyle(bubble).outlineStyle).toBe('none')
        expect(getComputedStyle(field).outlineStyle).toBe('none')
        // With text, the button is the one action: enabled, a disc of the
        // ink (the text's colour), never the accent.
        const restTop = postBox.top - draft.getBoundingClientRect().top
        await userEvent.keyboard('Which five?')
        await waitFor(() => !post.disabled, 2000)
        await waitFor(() => getComputedStyle(post).backgroundColor === colourOf(draft, 'var(--ezco-mde-fg)'), 2000)
        expect(getComputedStyle(post).backgroundColor).not.toBe(colourOf(draft, 'var(--ezco-mde-accent)'))
        expect(borders(post)).toEqual(['0px', '0px', '0px', '0px'])
        // It did not move for the text.
        expect(post.getBoundingClientRect().top - draft.getBoundingClientRect().top).toBe(restTop)
        // A long comment grows the input; the button keeps its column at
        // the card's bottom right, the text never under it.
        const before = { right: draft.getBoundingClientRect().right - post.getBoundingClientRect().right, bottom: draft.getBoundingClientRect().bottom - post.getBoundingClientRect().bottom, left: post.getBoundingClientRect().left }
        await userEvent.keyboard(' The paragraph says five and the heading over it says nothing of the kind, so one of the two is out of date by now.')
        await waitFor(() => field.getBoundingClientRect().height > 2.5 * line, 2000)
        await raf(2)
        const after = { right: draft.getBoundingClientRect().right - post.getBoundingClientRect().right, bottom: draft.getBoundingClientRect().bottom - post.getBoundingClientRect().bottom, left: post.getBoundingClientRect().left }
        expect(after.right).toBe(before.right)
        expect(after.left).toBe(before.left)
        expect(Math.abs(after.bottom - before.bottom)).toBeLessThanOrEqual(0.5)
        // The text has the field's whole width (the fix round's 9: no
        // column kept empty beside it); only its last line stops short of
        // the button.
        const rows = linesOf(field)
        expect(rows.length).toBeGreaterThanOrEqual(3)
        const button = post.getBoundingClientRect()
        expect(rows[rows.length - 1].right).toBeLessThanOrEqual(button.left)
        expect(Math.max(...rows.slice(0, -1).map((row) => row.right))).toBeGreaterThan(button.left)
        const inside = draft.querySelector('.ezco-mde-comment-inside') as HTMLElement
        const inner = inside.getBoundingClientRect().right - parseFloat(getComputedStyle(inside).paddingRight)
        expect(inner - input.getBoundingClientRect().right).toBeLessThanOrEqual(0.5)
        expect(post.getBoundingClientRect().bottom).toBeLessThanOrEqual(draft.getBoundingClientRect().bottom)
        void container
    })

    it('gives the draft up on Backspace or Delete in the empty input, and only edits while there is text', async () => {
        const made = await open(1100, 'float')
        const { editor, container } = made
        const selected = rangeOf(editor, 'number 5')
        let { field } = await compose(made, 'number 5')
        await userEvent.keyboard('ab')
        await waitFor(() => localStorage.getItem(KEPT) === 'ab', 2000)
        await waitFor(() => !!draftTag(container), 2000)
        // With text, Backspace deletes a character and nothing else.
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => field.textContent === 'a', 2000)
        expect(draftCard(container)).not.toBeNull()
        // So does Delete: it deletes what is selected, and the key that
        // empties the input does not close it. (Select all rather than a
        // caret key before it: keys a few ms apart outrun the browser's
        // `selectionchange`, and Delete then acts on the caret ProseMirror
        // last knew, the text's end.)
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('{Delete}')
        await waitFor(() => field.textContent === '', 2000)
        await raf(2)
        expect(draftCard(container)).not.toBeNull()
        expect(document.activeElement).toBe(field)
        // Delete in the empty input: the composer closes and nothing is
        // kept, neither the text nor its tag in the line; the caret is back
        // in the note, on the words it was on.
        await userEvent.keyboard('{Delete}')
        await waitFor(() => !draftCard(container), 2000)
        await waitFor(() => !draftTag(container), 2000)
        expect(localStorage.getItem(KEPT)).toBeNull()
        expect(localStorage.getItem(`${KEPT}at`)).toBeNull()
        expect(editor.view.dom.querySelector('.ezco-mde-comment.is-draft')).toBeNull()
        await waitFor(() => editor.view.hasFocus(), 2000)
        // (A caret at the words' end, not the words selected: the next
        // press of the key would have deleted them. Host review m118, 1.)
        expect([editor.state.selection.from, editor.state.selection.to]).toEqual([selected.to, selected.to])
        // Backspace likewise, straight away in a composer nothing was typed in.
        ;({ field } = await compose(made, 'number 5'))
        expect(field.textContent).toBe('')
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => !draftCard(container), 2000)
        await waitFor(() => editor.view.hasFocus(), 2000)
        expect(draftTag(container)).toBeUndefined()
        expect([editor.state.selection.from, editor.state.selection.to]).toEqual([selected.to, selected.to])
        // The words are in the note still.
        expect(editor.state.doc.textBetween(selected.from, selected.to)).toBe('number 5')
        // Nothing comes back on a later press of the comment's key.
        ;({ field } = await compose(made, 'number 5'))
        expect(field.textContent).toBe('')
        // Escape closes as it did: with text, the draft is kept (its
        // dashed tag in the line brings it back); without, nothing is.
        await userEvent.keyboard('Kept')
        await waitFor(() => localStorage.getItem(KEPT) === 'Kept', 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !draftCard(container), 2000)
        await waitFor(() => !!draftTag(container) && !draftTag(container)!.classList.contains('is-open'), 2000)
        expect(localStorage.getItem(KEPT)).toBe('Kept')
        await waitFor(() => editor.view.hasFocus(), 2000)
        draftTag(container)!.click()
        await waitFor(() => draftField(container)?.textContent === 'Kept', 2000)
        await waitFor(() => document.activeElement === draftField(container), 2000)
        // Emptied (select all, Backspace) and Backspace again: gone for good.
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => draftField(container)?.textContent === '', 2000)
        expect(draftCard(container)).not.toBeNull()
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => !draftCard(container), 2000)
        await waitFor(() => !draftTag(container), 2000)
        expect(localStorage.getItem(KEPT)).toBeNull()
    })

    it('closes on a press outside: an empty composer for good, one with text kept as a draft', async () => {
        const made = await open(1100, 'float')
        const { editor, container } = made
        const elsewhere = async () => {
            const at = editor.view.coordsAtPos(rangeOf(editor, 'Paragraph 9').from + 3)
            const box = editor.view.dom.getBoundingClientRect()
            await userEvent.click(editor.view.dom, { position: { x: at.left - box.left, y: at.top - box.top + 6 } })
        }
        // Empty: gone, and nothing kept.
        let { card: draft } = await compose(made, 'number 5')
        // (A press inside the card is not outside: the composer stays.)
        await userEvent.click(draft, { position: { x: 4, y: 4 } })
        await raf(3)
        expect(draftCard(container)).toBe(draft)
        await elsewhere()
        await waitFor(() => !draftCard(container), 2000)
        await waitFor(() => !draftTag(container), 2000)
        expect(localStorage.getItem(KEPT)).toBeNull()
        // The press is the note's: its caret is where it landed.
        await waitFor(() => editor.view.hasFocus() && editor.state.selection.empty, 2000)
        const nine = rangeOf(editor, 'Paragraph 9')
        expect(editor.state.selection.from).toBeGreaterThanOrEqual(nine.from)
        expect(editor.state.selection.from).toBeLessThanOrEqual(nine.to)
        // With text: closed, and kept as a draft, its dashed tag in the
        // line bringing it back with what was typed.
        ;({ card: draft } = await compose(made, 'number 5'))
        await userEvent.keyboard('Half a thought')
        await waitFor(() => localStorage.getItem(KEPT) === 'Half a thought', 2000)
        await elsewhere()
        await waitFor(() => !draftCard(container), 2000)
        await waitFor(() => !!draftTag(container) && !draftTag(container)!.classList.contains('is-open'), 2000)
        expect(draftTag(container)!.classList.contains('is-draft')).toBe(true)
        expect(localStorage.getItem(KEPT)).toBe('Half a thought')
        await waitFor(() => editor.view.hasFocus() && editor.state.selection.empty, 2000)
        draftTag(container)!.click()
        await waitFor(() => draftField(container)?.textContent === 'Half a thought', 2000)
    })

    it('keeps Tab between the input and the button, and posts by the button, by the keyboard or the pointer', async () => {
        const made = await open(1100, 'float')
        const { editor, container, comments } = made
        let { card: draft, field } = await compose(made, 'number 5')
        const post = () => draftCard(container)!.querySelector('button') as HTMLButtonElement
        // Nothing typed: the button is disabled, and Tab stays in the input
        // (never on the page's body).
        await userEvent.keyboard('{Tab}')
        await raf(2)
        expect(document.activeElement).toBe(field)
        await userEvent.keyboard('Five what?')
        await waitFor(() => !post().disabled, 2000)
        // Tab reaches the button, which shows the keyboard's focus;
        // Shift+Tab goes back; Tab from the button comes round to the input.
        await userEvent.keyboard('{Tab}')
        await waitFor(() => document.activeElement === post(), 2000)
        expect(post().matches(':focus-visible')).toBe(true)
        expect(getComputedStyle(post()).outlineStyle).not.toBe('none')
        expect(parseFloat(getComputedStyle(post()).outlineWidth)).toBeGreaterThanOrEqual(2)
        await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.keyboard('{Tab}')
        await waitFor(() => document.activeElement === post(), 2000)
        await userEvent.keyboard('{Tab}')
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
        await waitFor(() => document.activeElement === post(), 2000)
        expect(draftCard(container)).toBe(draft)
        // Enter on the button posts.
        await userEvent.keyboard('{Enter}')
        await waitFor(() => comments.comments().length === 5, 4000)
        await waitFor(() => !draftCard(container), 2000)
        expect(comments.comments().find((c) => c.author === 'theo')!.body).toBe('Five what?')
        await waitFor(() => editor.view.hasFocus(), 2000)
        // A click on the button posts too.
        ;({ card: draft, field } = await compose(made, 'number 7'))
        await userEvent.keyboard('Seven.')
        await waitFor(() => !post().disabled, 2000)
        await userEvent.click(post())
        await waitFor(() => comments.comments().length === 6, 4000)
        await waitFor(() => !draftCard(container), 2000)
        expect(localStorage.getItem(KEPT)).toBeNull()
        // And so does the key, as ever.
        ;({ card: draft, field } = await compose(made, 'number 8'))
        await userEvent.keyboard('Eight.')
        await userEvent.keyboard(mod('{Enter}'))
        await waitFor(() => comments.comments().length === 7, 4000)
        await waitFor(() => !draftCard(container), 2000)
        // Escape with the focus on the button is Escape in the field: the
        // composer closes, what was typed kept, the caret back in the note.
        ;({ card: draft, field } = await compose(made, 'number 9'))
        await userEvent.keyboard('Nine?')
        await waitFor(() => !post().disabled, 2000)
        await userEvent.keyboard('{Tab}')
        await waitFor(() => document.activeElement === post(), 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !draftCard(container), 2000)
        expect(localStorage.getItem(KEPT)).toBe('Nine?')
        await waitFor(() => editor.view.hasFocus(), 2000)
        expect(comments.comments().length).toBe(7)
    })

    it('writes a reply in its field with the icon button inside it: no coloured border, the empty Backspace putting the field back', async () => {
        const { container, comments } = await open(900, 'float')
        const first = idOf(comments, 'First.')
        markOfIn(container, first).click()
        await waitFor(() => !!card(container, first), 2000)
        const message = () => messageOf(card(container, first), first)
        const foot = () => message().querySelector(':scope > .ezco-mde-comment-reply') as HTMLElement
        await userEvent.click(tool(message(), 'Reply…'))
        await waitFor(() => document.activeElement === composerIn(message()), 2000)
        // The reader's disc at its left (as before), no head; one button,
        // an icon named Reply, inside the field's own box.
        expect(foot().querySelector(':scope > .ezco-mde-comment-avatar')).not.toBeNull()
        expect(foot().querySelector('.ezco-mde-comment-head')).toBeNull()
        const buttons = [...foot().querySelectorAll('button')]
        expect(buttons.map((b) => [b.getAttribute('aria-label'), b.textContent])).toEqual([['Reply', '']])
        const post = buttons[0]
        const box = foot().querySelector(':scope > .ezco-mde-comment-reply-field') as HTMLElement
        const inBox = (a: DOMRect, b: DOMRect) => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom
        expect(inBox(post.getBoundingClientRect(), box.getBoundingClientRect())).toBe(true)
        expect(post.getBoundingClientRect().width).toBeGreaterThanOrEqual(24)
        expect(post.getBoundingClientRect().height).toBeGreaterThanOrEqual(24)
        expect(borders(post)).toEqual(['0px', '0px', '0px', '0px'])
        expect(post.disabled).toBe(true)
        // The field written in: a neutral, stronger hairline (the ink at
        // 35%; the fix round's 7), never the accent, and no ring.
        await waitFor(() => getComputedStyle(box).borderTopColor === colourOf(box, 'color-mix(in srgb, var(--ezco-mde-fg) 35%, transparent)'), 2000)
        expect(getComputedStyle(box).borderTopColor).not.toBe(colourOf(box, 'var(--ezco-mde-accent)'))
        expect(getComputedStyle(box).borderTopColor).not.toBe(colourOf(box, 'var(--ezco-mde-context-menu-border)'))
        expect(getComputedStyle(box).boxShadow).toBe('none')
        // The field is one row while its text is one line.
        const resting = box.getBoundingClientRect().height
        await userEvent.keyboard('x')
        await waitFor(() => !post.disabled, 2000)
        expect(box.getBoundingClientRect().height).toBe(resting)
        await waitFor(() => localStorage.getItem(`ezco-mde-comment-draft:Review.md:${first}:reply`) === 'x', 2000)
        // Backspace with text edits; in the empty field it puts the field
        // back to rest ("Reply…", holding the focus) and keeps no draft.
        // The thread stays open.
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => composerIn(message())?.textContent === '', 2000)
        await raf(2)
        expect(composerIn(message())).not.toBeNull()
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => !composerIn(message()), 2000)
        await waitFor(() => document.activeElement === tool(message(), 'Reply…'), 2000)
        expect(localStorage.getItem(`ezco-mde-comment-draft:Review.md:${first}:reply`)).toBeNull()
        expect(comments.active()).toBe(first)
        expect(tool(message(), 'Reply…').getBoundingClientRect().height).toBe(resting)
        // Posted by a click on the button.
        await userEvent.click(tool(message(), 'Reply…'))
        await waitFor(() => document.activeElement === composerIn(message()), 2000)
        await userEvent.keyboard('A reply by the button.')
        await userEvent.click(tool(foot(), 'Reply'))
        await waitFor(() => comments.comments().find((c) => c.id === first)!.replies.length === 1, 4000)
        expect(comments.comments().find((c) => c.id === first)!.replies[0].body).toBe('A reply by the button.')
    })

    it('edits a comment with Save as the icon button and no Cancel: Escape leaves the edit, and Backspace in the emptied text deletes nothing', async () => {
        const { editor, container, comments } = await open(1100, 'float')
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        // (A message of the reader's own to edit.)
        editor.commands.replyToComment(second, 'Mine to edit.')
        await waitFor(() => comments.comments().find((c) => c.id === second)!.replies.some((r) => r.author === 'theo'), 4000)
        const mine = comments.comments().find((c) => c.id === second)!.replies.find((r) => r.author === 'theo')!.id
        markOfIn(container, second).click()
        await waitFor(() => !!card(container, second) && !!messageOf(card(container, second), mine), 2000)
        const message = () => messageOf(card(container, second), mine)
        await viaMenu(message(), 'Edit')
        await waitFor(() => document.activeElement === composerIn(message()), 2000)
        const bubble = message().querySelector(':scope > .ezco-mde-comment-bubble') as HTMLElement
        const buttons = () => [...bubble.querySelectorAll('button')].filter((b) => !b.classList.contains('ezco-mde-comment-fold'))
        expect(buttons().some((b) => b.textContent?.trim() === 'Cancel')).toBe(false)
        const save = tool(bubble, 'Save')
        expect(save.textContent).toBe('')
        expect(save.querySelector('svg')).not.toBeNull()
        expect(save.title).toContain('Enter')
        expect(save.getBoundingClientRect().width).toBeGreaterThanOrEqual(24)
        expect(borders(save)).toEqual(['0px', '0px', '0px', '0px'])
        expect(save.disabled).toBe(false)
        // Emptied, there is nothing to save; Backspace again does nothing
        // more: the edit stays, and so does the comment.
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => composerIn(message())?.textContent === '', 2000)
        await waitFor(() => tool(bubble, 'Save').disabled, 2000)
        await userEvent.keyboard('{Backspace}')
        await userEvent.keyboard('{Delete}')
        await raf(4)
        expect(composerIn(message())).not.toBeNull()
        expect(document.activeElement).toBe(composerIn(message()))
        expect(comments.comments().find((c) => c.id === second)!.replies.find((r) => r.id === mine)?.body).toBe('Mine to edit.')
        // Escape leaves the edit, the text as it was.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !composerIn(message()), 2000)
        expect(message().querySelector(':scope > .ezco-mde-comment-bubble .ezco-mde-comment-body')?.textContent).toBe('Mine to edit.')
        expect(comments.comments().find((c) => c.id === second)!.replies.find((r) => r.id === mine)?.body).toBe('Mine to edit.')
        // Saved by a click on the button.
        await viaMenu(message(), 'Edit')
        await waitFor(() => document.activeElement === composerIn(message()), 2000)
        await userEvent.keyboard(' Edited.')
        await userEvent.click(tool(message(), 'Save'))
        await waitFor(() => comments.comments().find((c) => c.id === second)!.replies.find((r) => r.id === mine)?.body === 'Mine to edit. Edited.', 4000)
    })

    it('keeps an edit not saved when its card closes, and drops it on Escape', async () => {
        const { editor, container, comments } = await open(1100, 'float')
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        editor.commands.replyToComment(second, 'Mine to edit.')
        const reply = () => comments.comments().find((c) => c.id === second)!.replies.find((r) => r.author === 'theo')
        await waitFor(() => !!reply(), 4000)
        const mine = reply()!.id
        const message = () => messageOf(card(container, second), mine)
        const edit = async () => {
            markOfIn(container, second).click()
            await waitFor(() => !!card(container, second) && !!message(), 2000)
            await viaMenu(message(), 'Edit')
            await waitFor(() => document.activeElement === composerIn(message()), 2000)
        }
        await edit()
        await userEvent.keyboard(' And more.')
        await waitFor(() => composerIn(message())?.textContent === 'Mine to edit. And more.', 2000)
        editor.commands.focusComment(null)
        await waitFor(() => !card(container, second), 3000)
        expect(reply()!.body).toBe('Mine to edit.')
        await edit()
        expect(composerIn(message())!.textContent).toBe('Mine to edit. And more.')
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !composerIn(message()), 2000)
        await viaMenu(message(), 'Edit')
        await waitFor(() => document.activeElement === composerIn(message()), 2000)
        expect(composerIn(message())!.textContent).toBe('Mine to edit.')
    })

    // ── The fix round (a fresh reader's findings on the shots) ──

    for (const theme of ['light', 'dark'] as const) {
        it(`the button is an ink disc, 20px in every state, its mark legible on it at rest and pointed at (${theme})`, async () => {
            await inTheme(theme, async () => {
                const made = await open(1100, 'float')
                const { card: draft } = await compose(made, 'number 5')
                const post = draft.querySelector('button.ezco-mde-comment-send') as HTMLButtonElement
                const surface = colourOf(draft, 'var(--ezco-mde-context-menu-bg)')
                const ink = colourOf(draft, 'var(--ezco-mde-fg)')
                const accent = colourOf(draft, 'var(--ezco-mde-accent)')
                // Idle: the same disc, faint.
                expect(post.disabled).toBe(true)
                expect([discOf(post).width, discOf(post).height]).toEqual([20, 20])
                expect(getComputedStyle(post).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
                // The mark: a 12px box, whole pixels inside the disc, drawn
                // at 1.75px.
                const mark = post.querySelector('svg')!
                const m = mark.getBoundingClientRect()
                expect([m.width, m.height]).toEqual([12, 12])
                expect([m.left - discOf(post).left, m.top - discOf(post).top]).toEqual([4, 4])
                expect(getComputedStyle(mark.querySelector('path')!).strokeWidth).toBe('1.75px')
                // Armed: the ink as the disc, the card's surface as the
                // mark; not the accent, which is the writer's disc's alone.
                await userEvent.keyboard('Which five?')
                await waitFor(() => !post.disabled && getComputedStyle(post).backgroundColor === ink, 2000)
                expect(getComputedStyle(post).backgroundColor).not.toBe(accent)
                expect(getComputedStyle(post).color).toBe(surface)
                expect([discOf(post).width, discOf(post).height]).toEqual([20, 20])
                expect(contrast(getComputedStyle(post).color, getComputedStyle(post).backgroundColor)).toBeGreaterThanOrEqual(4.5)
                // Pointed at: a step weaker, the same size, still legible.
                await userEvent.hover(post)
                await waitFor(() => getComputedStyle(post).backgroundColor !== ink && getAnimationsOf(post) === 0, 2000)
                expect(getComputedStyle(post).backgroundColor).not.toBe(accent)
                expect([discOf(post).width, discOf(post).height]).toEqual([20, 20])
                expect(contrast(getComputedStyle(post).color, getComputedStyle(post).backgroundColor)).toBeGreaterThanOrEqual(4.5)
                await userEvent.unhover(post)
            })
        })
    }

    it('the reply field: one face for "Reply…" and what is typed, and the button’s focus ring 3px clear of the field’s hairline', async () => {
        const { container, comments } = await open(900, 'float')
        const first = idOf(comments, 'First.')
        markOfIn(container, first).click()
        await waitFor(() => !!card(container, first), 2000)
        const message = () => messageOf(card(container, first), first)
        const foot = () => message().querySelector(':scope > .ezco-mde-comment-reply') as HTMLElement
        // At rest: "Reply…" in the face and size a reply is typed in.
        const resting = tool(message(), 'Reply…')
        const face = [getComputedStyle(resting).fontFamily, getComputedStyle(resting).fontSize]
        const restBox = resting.getBoundingClientRect()
        await userEvent.click(resting)
        await waitFor(() => document.activeElement === composerIn(message()), 2000)
        const field = foot().querySelector(':scope > .ezco-mde-comment-reply-field') as HTMLElement
        const text = composerIn(message())!
        const empty = text.querySelector('p.is-empty') as HTMLElement
        const hint = getComputedStyle(empty, '::before')
        expect(hint.content).toContain('Reply')
        expect([hint.fontFamily, hint.fontSize]).toEqual(face)
        // Pressed, the field is as wide and as tall as it was.
        const openBox = field.getBoundingClientRect()
        expect([openBox.width, openBox.height]).toEqual([restBox.width, restBox.height])
        expect(restBox.height).toBe(32)
        await userEvent.keyboard('Agreed.')
        const typed = text.querySelector('p') as HTMLElement
        expect([getComputedStyle(typed).fontFamily, getComputedStyle(typed).fontSize]).toEqual(face)
        expect(field.getBoundingClientRect().height).toBe(restBox.height)
        // The button, reached by Tab: its ring on the disc's own edge,
        // so it stands 3px clear of the field's hairline on every side
        // (the second reader: ring, gap and border crowded at 2px).
        const post = tool(foot(), 'Reply')
        await userEvent.keyboard('{Tab}')
        await waitFor(() => document.activeElement === post && post.matches(':focus-visible'), 2000)
        const s = getComputedStyle(post)
        const reach = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth)
        expect(parseFloat(s.outlineWidth)).toBe(2)
        const b = post.getBoundingClientRect()
        const ring = { left: b.left - reach, right: b.right + reach, top: b.top - reach, bottom: b.bottom + reach }
        const disc = discOf(post)
        // (Its inner edge on the disc's.)
        expect(b.left - parseFloat(s.outlineOffset) - disc.left).toBe(0)
        const f = field.getBoundingClientRect()
        const line = parseFloat(getComputedStyle(field).borderTopWidth)
        const clear = [ring.top - (f.top + line), f.right - line - ring.right, f.bottom - line - ring.bottom]
        for (const side of clear) expect(side).toBeGreaterThanOrEqual(3)
        expect(ring.left).toBeGreaterThanOrEqual(f.left + line + 3)
    })

    it('edits a comment where its text stands: a soft fill on the content’s column, Save inside it at its bottom right; the text does not move', async () => {
        const { editor, container, comments } = await open(1100, 'float')
        const second = idOf(comments, 'Second, a longer comment that wraps onto a few lines in the margin to take room.')
        const BODY = 'Mine to edit, and long enough to wrap onto a second and then a third line of the card, so the lines can be compared before and after.'
        editor.commands.replyToComment(second, BODY)
        await waitFor(() => comments.comments().find((c) => c.id === second)!.replies.some((r) => r.author === 'theo'), 4000)
        const mine = comments.comments().find((c) => c.id === second)!.replies.find((r) => r.author === 'theo')!.id
        markOfIn(container, second).click()
        await waitFor(() => !!card(container, second) && !!messageOf(card(container, second), mine), 2000)
        const message = () => messageOf(card(container, second), mine)
        const bubble = () => message().querySelector(':scope > .ezco-mde-comment-bubble') as HTMLElement
        // (Heights from the bubble's top: the note may scroll for the edit.)
        const fromBubble = (rows: { top: number; bottom: number; left: number; right: number }[]) => {
            const top = bubble().getBoundingClientRect().top
            return rows.map((row) => ({ ...row, top: row.top - top, bottom: row.bottom - top }))
        }
        const before = fromBubble(linesOf(bubble().querySelector('.ezco-mde-comment-body') as HTMLElement))
        expect(before.length).toBeGreaterThanOrEqual(3)
        const bubbleHeight = bubble().getBoundingClientRect().height
        const head = (bubble().querySelector(':scope > .ezco-mde-comment-head') as HTMLElement).getBoundingClientRect()
        await viaMenu(message(), 'Edit')
        await waitFor(() => document.activeElement === composerIn(message()), 2000)
        // The text does not move as the edit starts (the second reader:
        // it dropped 5px and its box stood 6px out of the column): every
        // line from the same left edge, at the same height, to the same
        // right edge. Only a last line with no room to spare for Save
        // differs: its last word comes down to a line beside Save.
        const after = fromBubble(linesOf(composerIn(message())!))
        const half = (n: number) => Math.round(n * 2) / 2
        const edges = (rows: { left: number; right: number; top: number }[]) => rows.map((row) => [half(row.left), half(row.right), half(row.top)])
        const ROOM = 36
        const column = composerIn(message())!.getBoundingClientRect().right
        const roomy = column - before[before.length - 1].right >= ROOM
        if (roomy) expect(edges(after)).toEqual(edges(before))
        else {
            expect(edges(after.slice(0, before.length - 1))).toEqual(edges(before.slice(0, -1)))
            expect(after.length).toBe(before.length + 1)
            expect([half(after[before.length - 1].left), half(after[before.length - 1].top)]).toEqual([half(before[before.length - 1].left), half(before[before.length - 1].top)])
            expect(after[after.length - 1].right - after[after.length - 1].left).toBeGreaterThan(8)
        }
        // The box: a soft fill (the menus' row fill) with the reply
        // field's corner and no hairline or outline of its own, drawn
        // round the text where it stands: its left edge the content
        // column's (the byline's), its right edge the column's, which is
        // the reply field's under it.
        const field = bubble().querySelector(':scope > .ezco-mde-comment-content.is-editing') as HTMLElement
        const replyField = card(container, second).querySelector('.ezco-mde-comment-reply > .ezco-mde-comment-reply-field') as HTMLElement
        expect(borders(field)).toEqual(['0px', '0px', '0px', '0px'])
        expect(getComputedStyle(field).outlineStyle).toBe('none')
        expect(getComputedStyle(field).boxShadow).toBe('none')
        expect(getComputedStyle(field).borderTopLeftRadius).toBe(getComputedStyle(replyField).borderTopLeftRadius)
        expect(getComputedStyle(field).backgroundColor).toBe(colourOf(field, 'var(--ezco-mde-context-menu-item-bg-hover)'))
        expect(getComputedStyle(field).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        const f = field.getBoundingClientRect()
        expect(Math.abs(f.left - head.left)).toBeLessThanOrEqual(0.5)
        expect(Math.abs(f.left - before[0].left)).toBeLessThanOrEqual(1)
        expect(Math.abs(f.right - replyField.getBoundingClientRect().right)).toBeLessThanOrEqual(0.5)
        // Its room above and below the text is taken from the gaps round
        // it, not from the text's place: the bubble is no taller for it.
        const lines = linesOf(composerIn(message())!)
        expect(f.top).toBeLessThan(lines[0].top - 2)
        expect(f.bottom).toBeGreaterThan(lines[lines.length - 1].bottom + 2)
        if (roomy) expect(Math.abs(bubble().getBoundingClientRect().height - bubbleHeight)).toBeLessThanOrEqual(0.5)
        // Written in, it is the same: the caret alone says so.
        expect(document.activeElement).toBe(composerIn(message()))
        expect(getComputedStyle(composerIn(message())!).outlineStyle).toBe('none')
        // Save: inside the box, at its bottom right, on the text's last
        // line; no foot, no row of its own.
        expect(bubble().querySelector('.ezco-mde-comment-foot')).toBeNull()
        const save = tool(bubble(), 'Save')
        expect(save.parentElement).toBe(field)
        const disc = discOf(save)
        expect(disc.left).toBeGreaterThanOrEqual(f.left)
        expect(disc.top).toBeGreaterThanOrEqual(f.top)
        // (To a hundredth of a pixel: Firefox lays the field out a hair
        // off the whole pixel.)
        const px = (n: number) => Math.round(n * 100) / 100
        const inset = { right: px(f.right - disc.right), bottom: px(f.bottom - disc.bottom) }
        expect(inset).toEqual({ right: 6, bottom: 6 })
        // The last line stops 8px short of it or more.
        expect(disc.left - lines[lines.length - 1].right).toBeGreaterThanOrEqual(8)
        // No line of the text runs under it, and it has no line to
        // itself: the text's last line is beside it.
        // (A line's middle is its glyphs' box's: the engines differ in
        // where a text's rect starts within its line.)
        const besideLast = (rows: { top: number; bottom: number; right: number }[], button: HTMLElement) => {
            const last = rows[rows.length - 1]
            const d = discOf(button)
            return last.right <= button.getBoundingClientRect().left && Math.abs((d.top + d.bottom) / 2 - (last.top + last.bottom) / 2) <= 2
        }
        expect(besideLast(lines, save)).toBe(true)
        // A text of one line: Save beside it, on its line, the field one
        // row (32px) tall.
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('Short.')
        await waitFor(() => linesOf(composerIn(message())!).length === 1, 2000)
        const one = linesOf(composerIn(message())!)[0]
        const beside = discOf(tool(bubble(), 'Save'))
        expect(one.right).toBeLessThanOrEqual(beside.left)
        expect(Math.abs((beside.top + beside.bottom) / 2 - (one.top + one.bottom) / 2)).toBeLessThanOrEqual(2)
        expect(field.getBoundingClientRect().height).toBeLessThanOrEqual(34)
        expect({ right: px(field.getBoundingClientRect().right - beside.right), bottom: px(field.getBoundingClientRect().bottom - beside.bottom) }).toEqual(inset)
        // Typed on to the line's end: the word that no longer fits beside
        // Save comes down with it, so Save is never alone on a line.
        for (let i = 0; i < 40 && linesOf(composerIn(message())!).length === 1; i++) {
            expect(besideLast(linesOf(composerIn(message())!), tool(bubble(), 'Save'))).toBe(true)
            await userEvent.keyboard(' word')
            await raf(1)
        }
        const wrapped = linesOf(composerIn(message())!)
        expect(wrapped.length).toBe(2)
        expect(wrapped[1].right - wrapped[1].left).toBeGreaterThan(8)
        expect(besideLast(wrapped, tool(bubble(), 'Save'))).toBe(true)
        // One inset from the outer edge for the composers that are boxes:
        // the reply's too (its disc stands right under the edit's).
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !composerIn(message()), 2000)
        // (The card is drawn again at each press: asked for anew.)
        const top = () => messageOf(card(container, second), second)
        await userEvent.click(tool(top(), 'Reply…'))
        await waitFor(() => !!top().querySelector(':scope > .ezco-mde-comment-reply .ezco-mde-comment-reply-field.is-composing button'), 2000)
        const rf = top().querySelector(':scope > .ezco-mde-comment-reply .ezco-mde-comment-reply-field.is-composing') as HTMLElement
        const rd = discOf(rf.querySelector('button') as HTMLElement)
        expect({ right: px(rf.getBoundingClientRect().right - rd.right), bottom: px(rf.getBoundingClientRect().bottom - rd.bottom) }).toEqual(inset)
    })

    it('stops the last line of a new comment 8px short of the send disc, however long it grows', async () => {
        const made = await open(1100, 'float')
        const { container } = made
        const { field } = await compose(made, 'number 5')
        const post = draftCard(container)!.querySelector('button') as HTMLButtonElement
        // Typed to near the first line's end, then a one-letter word at a
        // time across the end and well into the second line: at every
        // width the last line ends 8px or more before the disc (the
        // second reader measured 4), on the disc's own line.
        await userEvent.keyboard('Words enough to come near the end')
        const gaps: number[] = []
        for (let i = 0; i < 60; i++) {
            await userEvent.keyboard(i % 3 ? ' i' : ' l.')
            await raf(1)
            const rows = linesOf(field)
            const last = rows[rows.length - 1]
            const disc = discOf(post)
            gaps.push(disc.left - last.right)
            expect(Math.abs((disc.top + disc.bottom) / 2 - (last.top + last.bottom) / 2)).toBeLessThanOrEqual(2)
        }
        expect(linesOf(field).length).toBeGreaterThanOrEqual(2)
        expect(Math.min(...gaps), `the least gap of ${gaps.length}`).toBeGreaterThanOrEqual(8)
        // (The widths typed are samples. The rule itself: the room kept
        // after the last word is the way from the text's edge to the
        // disc's, and 8px or more.)
        const room = parseFloat(getComputedStyle(field.querySelector('p:last-child') as HTMLElement, '::after').paddingRight)
        expect(room - (field.getBoundingClientRect().right - discOf(post).left)).toBeGreaterThanOrEqual(8)
        // And no more is kept than that and a letter's width: the text
        // comes as near the disc as 8px allows.
        expect(Math.min(...gaps)).toBeLessThan(20)
        // A line that is not the last has the field's whole width: it
        // runs past where the disc begins.
        const rows = linesOf(field)
        expect(Math.max(...rows.slice(0, -1).map((row) => row.right))).toBeGreaterThan(discOf(post).left)
    })

    // ── The host's review (operator message m118) ──

    it('a held Backspace from a draft of one character empties the field and no more: the composer stays, the note keeps its words (m118, 1)', async () => {
        const made = await open(1100, 'float')
        const { editor, container } = made
        const note = editor.getText()
        const { field } = await compose(made, 'number 5')
        // Every keydown the page is given while the key is held, and
        // whether the browser called it a repeat.
        const seen: boolean[] = []
        const watch = (event: KeyboardEvent) => {
            if (event.key === 'Backspace') seen.push(event.repeat)
        }
        document.addEventListener('keydown', watch, true)
        try {
            await userEvent.keyboard('a')
            await waitFor(() => field.textContent === 'a', 2000)
            // Held: the driver presses the key eight times with no release
            // between (`{Backspace>8/}`: Playwright's `keyboard.down` on a
            // key that is down), which the browser delivers as its own
            // repeats, trusted keydowns with `repeat` set. The first
            // deletes the "a"; seven more arrive in the empty field.
            await userEvent.keyboard('{Backspace>8/}')
            expect(seen[0]).toBe(false)
            expect(seen.length).toBe(8)
            expect(seen.slice(1).every((repeat) => repeat)).toBe(true)
        } finally {
            document.removeEventListener('keydown', watch, true)
        }
        await raf(4)
        // The note is as it was (the repeats once closed the composer and
        // went on into the note, deleting the words still selected
        // there), and the repeats gave nothing up: the composer is open
        // and holds the focus.
        expect(editor.getText()).toBe(note)
        expect(draftCard(container)).not.toBeNull()
        expect(document.activeElement).toBe(draftField(container))
        // A press of its own gives the draft up, as before; the note's
        // caret is then at the words' end, so one press more deletes no
        // selection of them.
        const words = rangeOf(editor, 'number 5')
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => !draftCard(container), 2000)
        await waitFor(() => editor.view.hasFocus(), 2000)
        expect(editor.getText()).toBe(note)
        expect([editor.state.selection.from, editor.state.selection.to]).toEqual([words.to, words.to])
    })

    /** The shapes a field can be in with no text in it that are not "an
     *  empty field": what is typed to get there, and what the field then
     *  holds (a selector for its first block). */
    const BLANK_SHAPES: [string, string, string][] = [
        // (A marker becomes its block once a character follows it: the
        // character typed and taken back leaves the empty item.)
        ['an empty bullet', '- a{Backspace}', 'ul:not([data-type="taskList"]) > li'],
        ['an empty task item', '- [[ ] a{Backspace}', 'li[data-type="taskItem"]'],
        ['an empty heading', '# ', 'h1'],
        ['two blank paragraphs', '{Enter}', 'p + p'],
    ]
    /** Whether a composer's text is one empty paragraph: an empty field. */
    const isBlank = (text: HTMLElement | null) => !!text && text.children.length === 1 && text.firstElementChild!.tagName === 'P' && text.textContent === ''

    it('Backspace in a new comment’s field that holds an empty bullet, task, heading or two blank lines edits the field and gives nothing up (m118, 2)', async () => {
        const made = await open(1100, 'float')
        const { container } = made
        for (const [name, typed, shape] of BLANK_SHAPES) {
            const { field } = await compose(made, 'number 5')
            await userEvent.keyboard(typed)
            await waitFor(() => !!field.querySelector(shape) && field.textContent === '', 2000)
            // Backspace takes the marker (or the second line) away, as in
            // the note: the composer stays, the focus in its field.
            await userEvent.keyboard('{Backspace}')
            await waitFor(() => !field.isConnected || !field.querySelector(shape), 2000)
            await raf(2)
            expect(draftCard(container), name).not.toBeNull()
            expect(document.activeElement, name).toBe(draftField(container))
            // Press by press down to one empty paragraph (what a marker
            // taken back leaves is blank lines, which the key clears from
            // the field's start): never closed on the way, and the field
            // is left by Backspace in the end.
            for (let i = 0; i < 6 && !isBlank(draftField(container)); i++) {
                await userEvent.keyboard('{Backspace}')
                await raf(2)
                expect(draftCard(container), name).not.toBeNull()
            }
            expect(isBlank(draftField(container)), name).toBe(true)
            await userEvent.keyboard('{Backspace}')
            await waitFor(() => !draftCard(container), 2000)
        }
    })

    it('the same in a reply’s field: only a field of one empty paragraph is put back by Backspace (m118, 2)', async () => {
        const { container, comments } = await open(900, 'float')
        const first = idOf(comments, 'First.')
        markOfIn(container, first).click()
        await waitFor(() => !!card(container, first), 2000)
        const message = () => messageOf(card(container, first), first)
        for (const [name, typed, shape] of BLANK_SHAPES) {
            await userEvent.click(tool(message(), 'Reply…'))
            await waitFor(() => document.activeElement === composerIn(message()), 2000)
            await userEvent.keyboard(typed)
            await waitFor(() => !!composerIn(message())?.querySelector(shape) && composerIn(message())!.textContent === '', 2000)
            await userEvent.keyboard('{Backspace}')
            await waitFor(() => !composerIn(message()) || !composerIn(message())!.querySelector(shape), 2000)
            await raf(2)
            expect(composerIn(message()), name).not.toBeNull()
            expect(document.activeElement, name).toBe(composerIn(message()))
            for (let i = 0; i < 6 && !isBlank(composerIn(message())); i++) {
                await userEvent.keyboard('{Backspace}')
                await raf(2)
                expect(composerIn(message()), name).not.toBeNull()
            }
            expect(isBlank(composerIn(message())), name).toBe(true)
            await userEvent.keyboard('{Backspace}')
            await waitFor(() => !composerIn(message()), 2000)
            await waitFor(() => document.activeElement === tool(message(), 'Reply…'), 2000)
        }
    })
})
