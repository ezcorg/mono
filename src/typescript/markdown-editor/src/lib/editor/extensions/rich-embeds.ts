// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Rich embeds: video, audio and PDFs from the vault, and providers'
 * players (YouTube, Vimeo, SoundCloud, Bandcamp, CodePen, a PDF on the
 * web), shown in the note while the Markdown stays what was written:
 *
 * - `![alt](clip.mp4)`, `![[clip.mp4|400]]`: a `<video controls>` over the
 *   file's bytes (an object URL, as images are read), sized by the alt's
 *   or the alias's `|width`; `.mp3` and the like an `<audio controls>`;
 *   `![[paper.pdf]]`, `![](paper.pdf)` the browser's PDF viewer in a frame.
 *   These are the image and embed nodes' own views (`image.ts`,
 *   `embed.ts`), drawn by `mediaView` here.
 * - A provider's URL on its own line, or as `![](url)`: a card naming the
 *   provider and what the URL says (an id, a track), then, pressed, the
 *   player in a sandboxed frame (or, for what is not framed here, a PDF
 *   from the web or a Bandcamp page, the URL in a new tab). Nothing is asked of the provider before
 *   the press. On its own line the card is a widget decoration under the
 *   link's text (the paragraph stays the paragraph it was: a link, written
 *   back as it was read); as an image it is the image node's view.
 *
 * Nothing here changes a node or what is written: every embed is a view
 * over a node the note already had.
 */
import { Extension, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { settingsOf } from '../settings'
import { DEFAULT_EMBED_PROVIDERS, DEFAULT_SANDBOX, aspectOf, matchProvider, opensInTab, type EmbedContext, type EmbedMatch, type EmbedProvider } from './embed-providers'
import type { MediaKind } from './assets'
import { glyph } from '../ui/dom'
import { CLOSE_ICON } from '../ui/icons'
import { samePage } from '../link-preview/key'

export interface RichEmbedsOptions {
    /** The providers whose URLs show as players (`DEFAULT_EMBED_PROVIDERS`
     *  unless the host gives its own; `[]` for none). */
    providers: readonly EmbedProvider[]
    /** Cases for a URL on its own line asked after the player's
     *  (`OwnLineCase`): a link preview's card, say. */
    cases?: readonly OwnLineCase[]
}

export interface RichEmbedsStorage {
    providers: readonly EmbedProvider[]
    /** The cases a URL on its own line is asked through (`OwnLineCase`). */
    cases: readonly OwnLineCase[]
}


/** Player frames whose page has loaded (testing.ts reads it). */
export const loadedFrames = new WeakSet<HTMLIFrameElement>()
// ==============================================================================
// What a reader chose
// ==============================================================================

/** Whether providers' URLs show as players (`embeds.players`), and the
 *  providers this editor knows. Off, or with no list, a URL is a link. */
export function providersOf(editor: Editor): readonly EmbedProvider[] {
    if (settingsOf(editor)?.get('embeds.players') === false) return []
    return configuredProviders(editor)
}

/** The providers the host gave, whether or not the reader shows them: a
 *  URL one of them knows is never loaded as an image either way. */
export function configuredProviders(editor: Editor): readonly EmbedProvider[] {
    return ((editor.storage as unknown as Record<string, unknown>).richEmbeds as RichEmbedsStorage | undefined)?.providers ?? []
}

/** Whether vault video, audio and PDFs play in the note (`embeds.media`);
 *  off, each is a quiet card naming the file. */
export function mediaShown(editor: Editor): boolean {
    return settingsOf(editor)?.get('embeds.media') !== false
}

// ==============================================================================
// A URL on its own line: the one rule
// ==============================================================================

/**
 * The URL a paragraph is, when it holds nothing else: its text, spaces
 * at either end aside, is one `http(s)` URL, and either the whole of it is
 * one link to that URL (a bare URL autolinked by the parser, `<url>`,
 * `[url](url)`, a pasted URL; the text and the target the same page,
 * `samePage`) or none of it is a link at all. A link whose
 * text is not its URL (`[the talk](https://youtu.be/…)`), a URL with text
 * around it, two URLs, a hard break: null, and the paragraph is what it
 * is.
 */
export function ownLineUrl(paragraph: PMNode): string | null {
    if (paragraph.type.name !== 'paragraph' || paragraph.childCount === 0) return null
    const text = paragraph.textContent
    const url = text.trim()
    if (!/^https?:\/\/\S+$/i.test(url)) return null
    let href: string | null | undefined
    let whole = true
    paragraph.forEach((child) => {
        if (!child.isText) return void (whole = false)
        const link = child.marks.find((m) => m.type.name === 'link')
        const own = link ? String(link.attrs.href) : null
        // The spaces at the ends may sit outside the link.
        if (!own && !child.text!.trim()) return
        if (href === undefined) href = own
        else if (href !== own) whole = false
    })
    if (!whole) return null
    if (href === null || href === undefined) return url
    // The link's text names the page its target does, spelled alike or
    // not (`[https://ogp.me/](https://ogp.me)`, `samePage`): the target is
    // the URL the line stands for.
    return samePage(href, url) ? href : null
}

/**
 * What a URL on its own line becomes: a list of cases, each asked in turn
 * until one draws a card. The one place the choice is made:
 *
 *     a provider knows it   → its player card   (`playerCase`, first)
 *     a later case          → its card           (stream E's link preview)
 *     none                  → the link as it is
 *
 * A case is synchronous: one whose data is not in yet (a preview being
 * fetched) returns null and, when it is in, asks for the cards to be drawn
 * again (`redrawOwnLines`). A card is kept across redraws and edits
 * elsewhere while its `key` stays the same; a new key draws it anew.
 */
export interface OwnLineCard {
    /** Names what is drawn (`player:YouTube:https://…`, a preview's URL
     *  and fetch time). */
    key: string
    /** The card's element, drawn inside the paragraph after its text.
     *  `getPos` is the paragraph's content end (where the caret goes when
     *  the keyboard leaves the card upwards). Its root is given the class
     *  `ezco-mde-own-line-card`; ↓ from the URL's line focuses its first
     *  `[tabindex="0"]` (or the root, when it has a tabindex). */
    widget(view: EditorView, getPos: () => number | undefined): HTMLElement
    /** Called when the card is taken out of the note. */
    destroy?(dom: HTMLElement): void
}

/** One case of the rule: a card for `href` (the URL `paragraph` is alone),
 *  or null to leave it to the next case. */
export type OwnLineCase = (editor: Editor, href: string, paragraph: PMNode) => OwnLineCard | null

/** The first case: a provider's player card, when the reader shows players
 *  and a provider knows the URL. */
export const playerCase: OwnLineCase = (editor, href) => {
    const found = matchProvider(providersOf(editor), href)
    if (!found) return null
    const { provider, match } = found
    return {
        key: `player:${provider.name}:${href}`,
        widget(view, getPos) {
            const card = playerCard(provider, match, (direction) => leaveCard(view, getPos(), direction), {
                // The × keeps the link and marks it plain (`{.nopreview}`):
                // the player does not come back on the next load.
                onRemove: () => {
                    const end = getPos()
                    if (end !== undefined) markPlain(view, end, true)
                    view.focus()
                },
            })
            ;(card.dom as HTMLElement & { ezcoCard?: PlayerCard }).ezcoCard = card
            return card.dom
        },
        destroy: (dom) => (dom as HTMLElement & { ezcoCard?: PlayerCard }).ezcoCard?.destroy(),
    }
}

/** The cases an editor asks, in order: the player first, then those added
 *  (`addOwnLineCase`, or `RichEmbeds.configure({ cases })`). */
function casesOf(editor: Editor): readonly OwnLineCase[] {
    return ((editor.storage as unknown as Record<string, unknown>).richEmbeds as RichEmbedsStorage | undefined)?.cases ?? [playerCase]
}

/** Add a case after those there (an extension's `onCreate`); returns its
 *  removal. The cards are drawn again either way. */
export function addOwnLineCase(editor: Editor, ownLineCase: OwnLineCase): () => void {
    const storage = (editor.storage as unknown as Record<string, unknown>).richEmbeds as RichEmbedsStorage | undefined
    if (!storage) return () => {}
    storage.cases = [...storage.cases, ownLineCase]
    redrawOwnLines(editor.view)
    return () => {
        storage.cases = storage.cases.filter((c) => c !== ownLineCase)
        if (!editor.isDestroyed) redrawOwnLines(editor.view)
    }
}

/** Ask every case again (its data came in, a choice changed). */
export function redrawOwnLines(view: EditorView): void {
    if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(richEmbedsKey, true))
}

/** The class of a bracketed span that marks a URL plain:
 *  `[https://example.com]{.nopreview}` is the link as it is, whatever a
 *  case would draw (no player, no preview card, no hover card). */
export const NO_PREVIEW_CLASS = 'nopreview'

/** Whether every part of `paragraph` that is a link is marked plain (a
 *  span with `NO_PREVIEW_CLASS`), and some part is. */
export function markedPlain(paragraph: PMNode): boolean {
    let linked = false
    let plain = true
    paragraph.forEach((child) => {
        if (!child.isText || !child.marks.some((m) => m.type.name === 'link')) return
        linked = true
        const span = child.marks.find((m) => m.type.name === 'span')
        plain &&= !!span && String(span.attrs.classes ?? '').split(/\s+/).includes(NO_PREVIEW_CLASS)
    })
    return linked && plain
}

/** The link's text in the paragraph whose content ends at `end`: from its
 *  first linked character to its last (the spaces the rule allows at
 *  either end left out). */
export function linkRangeBefore(doc: PMNode, end: number): { from: number; to: number } | null {
    const $end = doc.resolve(end)
    const start = $end.start()
    let from = -1
    let to = -1
    $end.parent.forEach((child, offset) => {
        if (!child.isText || !child.marks.some((m) => m.type.name === 'link')) return
        if (from < 0) from = start + offset
        to = start + offset + child.nodeSize
    })
    return from < 0 ? null : { from, to }
}

/** The span marks over `from…to` with `nopreview` added or taken away; a
 *  span left with nothing to say goes. Returns whether anything changed.
 *  The one marker for "the link as it is": the preview card's × and the
 *  player's × write it, the link popover's pin and "Show player" take it
 *  away. */
export function setPlain(view: EditorView, from: number, to: number, plain: boolean): boolean {
    const { state } = view
    const type = state.schema.marks.span
    if (!type || from >= to) return false
    const tr = state.tr
    const spanOf = (marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[]) => marks.find((m) => m.type.name === 'span')
    const existing = spanOf(state.doc.resolve(from + 1).marks()) ?? spanOf(state.doc.nodeAt(from)?.marks ?? [])
    const classes = String(existing?.attrs.classes ?? '').split(/\s+/).filter(Boolean)
    const next = plain ? [...new Set([...classes, NO_PREVIEW_CLASS])] : classes.filter((c) => c !== NO_PREVIEW_CLASS)
    if (next.join(' ') === classes.join(' ')) return false
    const id = existing?.attrs.id ?? null
    const attributes = (existing?.attrs.attributes ?? {}) as Record<string, string>
    tr.removeMark(from, to, type)
    // `raw: null`: the attribute list is written anew from what it says.
    if (id || next.length || Object.keys(attributes).length) tr.addMark(from, to, type.create({ id, classes: next.join(' '), attributes, raw: null }))
    view.dispatch(tr)
    return true
}

/** Mark plain (or not) the URL whose paragraph's content ends at `end`. */
export function markPlain(view: EditorView, end: number, plain: boolean): boolean {
    if (view.isDestroyed) return false
    const range = linkRangeBefore(view.state.doc, Math.min(end, view.state.doc.content.size))
    return !!range && setPlain(view, range.from, range.to, plain)
}

/** Every URL on its own line in `doc` a card may stand under: not in a
 *  table's cell, code or the front matter. */
export function ownLines(doc: PMNode): { pos: number; node: PMNode; href: string }[] {
    const out: { pos: number; node: PMNode; href: string }[] = []
    doc.descendants((node, pos, parent) => {
        if (node.type.name !== 'paragraph') return !node.isTextblock && !NOT_IN.has(node.type.name) && !node.type.spec.code
        if (parent && NOT_IN.has(parent.type.name)) return false
        const href = ownLineUrl(node)
        if (href) out.push({ pos, node, href })
        return false
    })
    return out
}

/** The card a URL on its own line gets, from the first case that draws one;
 *  none for a URL marked plain (`markedPlain`). */
export function ownLineCard(editor: Editor, href: string, paragraph: PMNode): OwnLineCard | null {
    if (markedPlain(paragraph)) return null
    for (const ownLineCase of casesOf(editor)) {
        const card = ownLineCase(editor, href, paragraph)
        if (card) return card
    }
    return null
}

/** Blocks a URL on its own line is not embedded in: a table's cell keeps
 *  a link (a player in a cell would stretch the table). */
const NOT_IN: ReadonlySet<string> = new Set(['tableCell', 'tableHeader'])

// ==============================================================================
// The card, and the player behind it
// ==============================================================================

const SVG = 'http://www.w3.org/2000/svg'

/** The play glyph: a disc with a triangle, in the accent. */
function playGlyph(): SVGElement {
    const svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.classList.add('ezco-mde-player-play')
    const disc = document.createElementNS(SVG, 'circle')
    disc.setAttribute('cx', '12')
    disc.setAttribute('cy', '12')
    disc.setAttribute('r', '11')
    const triangle = document.createElementNS(SVG, 'path')
    triangle.setAttribute('d', 'M9.5 7.5v9l7-4.5z')
    svg.append(disc, triangle)
    return svg
}

function span(className: string, text = ''): HTMLSpanElement {
    const el = document.createElement('span')
    el.className = className
    if (text) el.textContent = text
    return el
}

/** The open glyph: an arrow out of a box, for a card that opens a tab. */
function openGlyph(): SVGElement {
    const svg = playGlyph()
    svg.replaceChildren()
    const disc = document.createElementNS(SVG, 'circle')
    disc.setAttribute('cx', '12')
    disc.setAttribute('cy', '12')
    disc.setAttribute('r', '11')
    const arrow = document.createElementNS(SVG, 'path')
    arrow.setAttribute('d', 'M10 7h7v7h-1.8v-3.9l-6 6-1.3-1.3 6-6H10z')
    svg.append(disc, arrow)
    return svg
}

/** Six hex digits for a computed colour (`rgb(…)`), or null. */
function hex(color: string): string | null {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(color)
    return m ? [m[1], m[2], m[3]].map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('') : null
}

/** The note's colours where `el` stands, as a player's URL takes them. */
function themeOf(el: HTMLElement): EmbedContext {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--ezco-mde-fg);background-color:var(--ezco-mde-bg);border-color:var(--ezco-mde-accent);border-style:solid'
    el.append(probe)
    const style = getComputedStyle(probe)
    const background = hex(style.backgroundColor) ?? 'ffffff'
    const colors = { background, text: hex(style.color) ?? '000000', accent: hex(style.borderTopColor) ?? '0687f5' }
    probe.remove()
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(background.slice(i, i + 2), 16))
    return { dark: 0.299 * r + 0.587 * g + 0.114 * b < 128, colors }
}

/** Where the caret goes when the keyboard leaves a card. */
export type Leave = (direction: 'up' | 'down') => void

export interface PlayerCard {
    dom: HTMLElement
    /** Load the player (what a press does). */
    press(): void
    /** Back to the card. */
    unload(): void
    destroy(): void
}

export interface PlayerCardOptions {
    /** Take the player out of the note, the link kept (an own-line URL's
     *  card: the × marks the URL plain, `markPlain`). Without it the card
     *  has no ×. */
    onRemove?: () => void
}

/**
 * Whether a player from another origin cannot be framed in this page: the
 * page isolates itself (COEP, so `crossOriginIsolated`), and this engine
 * has no `<iframe credentialless>` to let a provider's page in anyway
 * (Firefox, Safari). There the frame shows the browser's error page
 * (Firefox: NS_ERROR_DOM_COEP_FAILED), so the card opens the player in a
 * new tab instead and says why. The demo no longer isolates itself; a host
 * that does meets this.
 */
export function playerBlockedHere(): boolean {
    if (typeof window === 'undefined' || !window.crossOriginIsolated) return false
    return !('credentialless' in HTMLIFrameElement.prototype)
}

/**
 * A provider's card, and its player once pressed. The card is drawn from
 * the match alone: the provider's name, the label (or a `title` a preview
 * filled in), the host the player would load from, and, when a preview
 * gave one, its `image` as a poster. Enter or Space (or a click) loads the
 * player; Escape or "Stop" puts the card back; the arrows leave it for the
 * note. With `onRemove`, an × at the card's corner (and "Remove" on the
 * loaded player's bar) takes the player out of the note.
 *
 * The loaded player stands under a bar of its own (the provider, the
 * label, Stop, Remove), as a code block's window has one: the controls
 * once floated over the frame's top right corner, over the provider's own
 * controls there (YouTube's "Share", SoundCloud's buttons).
 */
export function playerCard(provider: EmbedProvider, match: EmbedMatch, leave: Leave, options: PlayerCardOptions = {}): PlayerCard {
    const src = provider.src(match)
    let from = ''
    let sameOrigin = false
    try {
        const url = new URL(src, document.baseURI)
        from = url.hostname
        sameOrigin = url.origin === location.origin
    } catch {
        from = ''
    }
    const label = match.title || match.label || match.id
    // Framed nowhere here: opens in a tab (a PDF, Bandcamp's page), or a
    // frame this page would block (`playerBlockedHere`).
    const blocked = !sameOrigin && !opensInTab(provider, match) && playerBlockedHere()
    const tab = opensInTab(provider, match) || blocked

    const dom = span('ezco-mde-player')
    dom.contentEditable = 'false'
    dom.dataset.provider = provider.name
    if (tab) dom.dataset.opens = 'tab'
    if (blocked) dom.dataset.blocked = 'coep'
    const aspect = aspectOf(provider, match)

    const card = span('ezco-mde-player-card')
    card.tabIndex = 0
    card.setAttribute('role', tab ? 'link' : 'button')
    card.setAttribute('aria-label', tab ? `Open ${provider.name}: ${label} in a new tab` : `Play ${provider.name}: ${label}${from ? ` (loads from ${from})` : ''}`)
    const text = span('ezco-mde-player-text')
    const name = span('ezco-mde-player-name', provider.name)
    const what = span('ezco-mde-player-label', label)
    what.title = label
    text.append(name, what)
    if (blocked) text.append(span('ezco-mde-player-host', `This page blocks embedded players: opens ${from || 'it'} in a new tab`))
    else if (tab) text.append(span('ezco-mde-player-host', from ? `Opens ${from} in a new tab` : 'Opens in a new tab'))
    else if (from) text.append(span('ezco-mde-player-host', `Loads from ${from} when pressed`))
    card.append(tab ? openGlyph() : playGlyph(), text)
    if (match.image) {
        dom.classList.add('has-image')
        card.style.backgroundImage = `url("${String(match.image).replace(/"/g, '%22')}")`
    }
    dom.append(card)
    // The × at the card's corner, shown on hover or focus as the link
    // preview card's is.
    const remove = options.onRemove
    const removeGlyph = remove ? glyph(CLOSE_ICON, 'Remove the player (the link stays)', 'ezco-mde-player-remove', () => remove()) : null
    if (removeGlyph) {
        // A button the keyboard reaches as the preview card's ×: Tab from
        // the focused card, then Enter or Space (Backspace or Delete on the
        // card removes the whole embed instead, line and all).
        dom.append(removeGlyph)
    }

    let frame: HTMLIFrameElement | null = null
    const press = () => {
        if (frame) return
        if (tab) {
            // Nothing framed: the page opens on its own, knowing nothing of
            // the note (no opener, no referrer).
            window.open(src, '_blank', 'noopener,noreferrer')
            return
        }
        // The player's address again, with the note's colours as they are
        // now (a player that takes them: Bandcamp's).
        const themed = provider.src(match, themeOf(dom))
        frame = document.createElement('iframe')
        frame.className = 'ezco-mde-player-frame'
        // Loaded, kept beside the frame (no attribute: a widget's DOM change
        // is one the view observes): the test surface reads it.
        const made = frame
        made.addEventListener('load', () => loadedFrames.add(made), { once: true })
        // Sandboxed (unless the provider cannot be: a PDF), no referrer
        // unless the provider needs one, lazy, and credentialless: no
        // cookies of the provider's go with it, and a page whose host
        // isolates it (COEP) may still load a frame that does not (in
        // Chromium; elsewhere `playerBlockedHere` keeps the frame out).
        // A player served from the note's own origin (a host's, or the
        // tests') would, with `allow-same-origin`, be the note: it gets an
        // opaque origin instead.
        const tokens = provider.sandbox === undefined ? DEFAULT_SANDBOX : provider.sandbox
        const sandbox = tokens !== null && sameOrigin ? tokens.split(/\s+/).filter((t) => t !== 'allow-same-origin').join(' ') : tokens
        if (sandbox !== null) frame.setAttribute('sandbox', sandbox)
        if (provider.allow) frame.setAttribute('allow', provider.allow)
        frame.setAttribute('allowfullscreen', '')
        frame.setAttribute('credentialless', '')
        frame.referrerPolicy = provider.referrerPolicy ?? 'no-referrer'
        frame.loading = 'lazy'
        frame.title = `${provider.name}: ${label}`
        frame.src = themed
        // The frame's shape: a provider's fixed `{ height }` is the
        // frame's own (a player picks its layout by it: Spotify's at 152 px
        // is its compact one, at 150 its mini one); else its aspect.
        if (typeof aspect === 'number') frame.style.aspectRatio = String(aspect)
        else frame.style.height = `${aspect.height}px`
        // A tall player (a short) is not wider than its height allows.
        if (typeof aspect === 'number' && aspect < 1) dom.style.maxWidth = `${Math.round(480 * aspect)}px`

        // No bar over the frame (the maintainer: Stop and Remove are
        // already Escape, Backspace on the selected block, and the ×): the
        // × stays, at the frame's corner (styles.ts), the way to remove a
        // player and keep its link; Tab from the player reaches it.
        dom.classList.add('is-loaded')
        dom.tabIndex = -1
        card.remove()
        dom.append(frame)
        dom.focus({ preventScroll: true })
        // Pressed by Enter on a selected `![](url)`, the note can take the
        // focus back as the key's selection is drawn (Chromium, now and
        // then): taken again a frame later, so Escape reaches the player
        // (with no bar, the keyboard's way back to the card).
        requestAnimationFrame(() => {
            const active = document.activeElement as HTMLElement | null
            if (frame && active && active !== dom && active.classList.contains('ProseMirror') && active.contains(dom)) dom.focus({ preventScroll: true })
        })
    }
    const unload = () => {
        if (!frame) return
        const hadFocus = dom.contains(document.activeElement) || document.activeElement === frame
        frame.remove()
        frame = null
        dom.classList.remove('is-loaded')
        dom.style.maxWidth = ''
        dom.removeAttribute('tabindex')
        // The card back before the ×, as it was drawn.
        dom.insertBefore(card, dom.firstChild)
        if (hadFocus) card.focus({ preventScroll: true })
    }

    card.addEventListener('click', (e) => {
        e.preventDefault()
        press()
    })
    // A press is the card's own: the note neither takes the focus nor puts
    // the caret there.
    card.addEventListener('mousedown', (e) => e.stopPropagation())
    dom.addEventListener('keydown', (e) => {
        // The card's keys, the loaded player's (Escape puts the card back),
        // and Escape on the × too (it stands for the player).
        const onX = e.target === removeGlyph
        if (e.target !== card && e.target !== dom && !(onX && e.key === 'Escape')) return
        if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            press()
        } else if (e.key === 'Escape') {
            e.preventDefault()
            if (frame) unload()
            else leave('up')
        } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target !== frame) {
            e.preventDefault()
            leave(e.key === 'ArrowUp' ? 'up' : 'down')
        } else return
        e.stopPropagation()
    })
    return { dom, press, unload, destroy: () => unload() }
}

/** The card for what is not shown: a provider's URL with the players
 *  off, a vault file with media off. Names it, quietly; loads nothing. */
export function quietCard(text: string, title = text): HTMLElement {
    const card = span('ezco-mde-embed-card ezco-mde-media-card', text)
    card.title = title
    return card
}

// ==============================================================================
// Video, audio and PDFs
// ==============================================================================

/**
 * The element a media file shows as, over `src` (an object URL for a
 * vault file, the URL itself for one on the web). A file on the web loads
 * nothing until it is played (`preload="none"`); a vault file reads its
 * length and first frame from the bytes already here.
 */
export function mediaElement(kind: MediaKind, src: string, options: { width?: number; height?: number; title?: string; remote?: boolean }): HTMLElement {
    if (kind === 'pdf') {
        // The browser's own viewer, in a frame without a sandbox: Chromium
        // shows no PDF in a sandboxed frame. `src` is the vault's bytes
        // typed `application/pdf` here, not sniffed (`pdfUrlFor`): a `data:`
        // URL, whose document has an opaque origin, or past its size limit
        // a same-origin object URL.
        const frame = document.createElement('iframe')
        frame.className = 'ezco-mde-media ezco-mde-media--pdf'
        frame.src = src
        frame.title = options.title ?? 'PDF'
        frame.loading = 'lazy'
        frame.referrerPolicy = 'no-referrer'
        if (options.width) frame.style.width = `${options.width}px`
        if (options.height) frame.style.height = `${options.height}px`
        return frame
    }
    const el = document.createElement(kind)
    el.className = `ezco-mde-media ezco-mde-media--${kind}`
    el.controls = true
    el.preload = options.remote ? 'none' : 'metadata'
    if (options.title) el.title = options.title
    if (options.width) el.style.width = `${options.width}px`
    if (options.height && kind === 'video') el.style.height = `${options.height}px`
    if (kind === 'video') (el as HTMLVideoElement).playsInline = true
    el.src = src
    return el
}

// ==============================================================================
// The extension: cards under URLs on their own lines, and their keys
// ==============================================================================

export const richEmbedsKey = new PluginKey<DecorationSet>('richEmbeds')

/** Where a card's paragraph is, for the keys: the widget sits at its end. */
interface CardSpec {
    key: string
    card: true
}

function decorations(editor: Editor, state: EditorState): DecorationSet {
    const decos: Decoration[] = []
    for (const { pos, node, href } of ownLines(state.doc)) {
        const card = ownLineCard(editor, href, node)
        if (!card) continue
        decos.push(
            Decoration.widget(
                pos + node.nodeSize - 1,
                (view: EditorView, getPos: () => number | undefined) => {
                    const dom = card.widget(view, getPos)
                    dom.classList.add('ezco-mde-own-line-card')
                    dom.addEventListener('keydown', (event) => {
                        cardClipboardKey(view, getPos, dom, event)
                        cardKeys(view, getPos, dom, event)
                    })
                    dom.addEventListener('copy', (event) => cardClipboard(view, getPos, dom, event))
                    dom.addEventListener('cut', (event) => cardClipboard(view, getPos, dom, event))
                    return dom
                },
                {
                    key: card.key,
                    card: true,
                    side: 1,
                    ignoreSelection: true,
                    stopEvent: () => true,
                    destroy: (dom: Node) => card.destroy?.(dom as HTMLElement),
                } satisfies CardSpec & Record<string, unknown>,
            ),
        )
    }
    return DecorationSet.create(state.doc, decos)
}

/** The keyboard leaves a card at `pos` (the end of its paragraph's text):
 *  up to that text's end, down to the next block's start (or onto the
 *  embed standing alone there, `landing`). */
export function leaveCard(view: EditorView, pos: number | undefined, direction: 'up' | 'down'): void {
    if (pos === undefined || view.isDestroyed) return
    const { doc } = view.state
    const at = Math.min(pos, doc.content.size)
    let selection: Selection | null
    if (direction === 'up') selection = TextSelection.create(doc, at)
    else selection = landing(view, doc, Math.min(at + 1, doc.content.size), 1) ?? TextSelection.create(doc, at)
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView())
    view.focus()
}

// ==============================================================================
// An embed as a block the keys select and remove (m3-links, items 4 and 6)
// ==============================================================================
//
// Two kinds of embed stand in the note as blocks:
//
// - a URL on its own line with its card (a player, a preview): the card is
//   a widget, no position of its own, so "selected" is the card holding the
//   focus (its accent outline), as ↓ from the URL's line has always done;
// - `![title](provider-url)` (or a video, a track, a PDF) alone in its
//   paragraph: an inline atom, selected as a node (`NodeSelection`).
//
// Either is reached by every arrow from the blocks beside it (↓ ↑, and → at
// the end of the block before, ← at the start of the block after), left by
// every arrow, and removed by Backspace or Delete once selected: the
// embed's whole paragraph goes (the URL line and its player, or the
// `![](…)`), as a selected code block goes, and the undo brings it back.
// The × on a card is the other removal: the player (or the preview) goes,
// the link stays, marked plain. Backspace at the start of the block after
// an embed, or Delete at the end of the block before, first selects it,
// as ProseMirror does beside any atom, rather than join the URL's line
// with the text (which turned two URL lines into one line of two links).

/** What an embed atom's view draws (image.ts, embed.ts): a player, a quiet
 *  card, a video, a track, a PDF; not a plain image. */
const EMBED_ATOM = '.ezco-mde-image[data-kind]:not([data-kind="image"]), .ezco-mde-embed--media'

/** The position of the embed atom `paragraph` (at `pos`) holds alone, or
 *  null. Its view is asked what it draws. */
function embedAtomIn(view: EditorView, paragraph: PMNode, pos: number): number | null {
    if (paragraph.type.name !== 'paragraph' || paragraph.childCount !== 1) return null
    const child = paragraph.firstChild!
    if (!child.isAtom || child.isText) return null
    const dom = view.nodeDOM(pos + 1) as HTMLElement | null
    return dom?.matches?.(EMBED_ATOM) ? pos + 1 : null
}

/** Where the caret lands moving from `pos` in direction `dir`: the next
 *  text position, or the embed atom alone in the block there, selected. */
function landing(view: EditorView, doc: PMNode, pos: number, dir: 1 | -1): Selection | null {
    const found = Selection.findFrom(doc.resolve(pos), dir, true)
    if (!found) return null
    const $at = found.$from
    if ($at.depth >= 1) {
        const atom = embedAtomIn(view, $at.parent, $at.before())
        if (atom !== null) return NodeSelection.create(doc, atom)
    }
    return found
}

/** Take the block at `pos` (its paragraph) out of the note, the caret to
 *  the block after it (or before, at the note's end), the note focused. */
function removeBlock(view: EditorView, pos: number): void {
    const { state } = view
    let from = pos
    let node = state.doc.nodeAt(pos)
    if (!node) return
    // The embed's paragraph the only content of a list item: the item goes
    // with it (an empty bullet would stay), and a list left with no item
    // too, up to the note.
    for (let $at = state.doc.resolve(from); $at.depth > 0 && $at.parent.childCount === 1 && LIST_PARTS.has($at.parent.type.name); $at = state.doc.resolve(from)) {
        from = $at.before()
        node = $at.parent
    }
    const tr = state.tr
    const $from = state.doc.resolve(from)
    // The only block of the note (or of a quote, a callout): an empty
    // paragraph stays in its place.
    if ($from.parent.childCount === 1) tr.replaceWith(from, from + node.nodeSize, state.schema.nodes.paragraph.create())
    else tr.delete(from, from + node.nodeSize)
    const at = Math.min(from, tr.doc.content.size)
    tr.setSelection(Selection.findFrom(tr.doc.resolve(at), 1, true) ?? Selection.findFrom(tr.doc.resolve(at), -1, true) ?? Selection.atStart(tr.doc))
    view.dispatch(tr.scrollIntoView())
    view.focus()
}

/** The nodes a removed embed takes with it when it was all they held. */
const LIST_PARTS: ReadonlySet<string> = new Set(['listItem', 'taskItem', 'bulletList', 'orderedList', 'taskList'])

/**
 * The keys on an own-line card holding the focus (its root's `keydown`,
 * after the card's own: Enter, Space, Escape, ↑ and ↓ are theirs). ← and →
 * leave it as ↑ and ↓ do; Backspace and Delete remove the embed, its URL's
 * line with it; a letter typed replaces it (as a selected image's). Keys in the card's controls (Stop, Remove) or a loaded
 * player's frame are theirs.
 */
function cardKeys(view: EditorView, getPos: () => number | undefined, root: HTMLElement, event: KeyboardEvent): void {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target as HTMLElement
    const focusable = root.querySelector<HTMLElement>('[tabindex="0"]') ?? root
    if (target !== focusable && target !== root) return
    const end = getPos()
    if (end === undefined) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        leaveCard(view, end, event.key === 'ArrowLeft' ? 'up' : 'down')
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
        const $end = view.state.doc.resolve(Math.min(end, view.state.doc.content.size))
        if ($end.depth < 1) return
        removeBlock(view, $end.before())
    } else if (event.key.length === 1 && event.key !== ' ' && !event.isComposing) {
        // A letter typed on the selected card replaces the embed, as it
        // replaces a selected image or code block: its paragraph becomes
        // the letter typed, the caret after it.
        const $end = view.state.doc.resolve(Math.min(end, view.state.doc.content.size))
        if ($end.depth < 1) return
        const { state } = view
        const tr = state.tr.replaceWith($end.before(), $end.after(), state.schema.nodes.paragraph.create(null, state.schema.text(event.key)))
        tr.setSelection(TextSelection.create(tr.doc, $end.before() + 2))
        view.dispatch(tr.scrollIntoView())
        view.focus()
    } else return
    event.preventDefault()
    event.stopPropagation()
}

/**
 * Copy and cut on an own-line card holding the focus (selected, as by ↓
 * from its URL's line): the embed's block on the clipboard, as ProseMirror
 * puts a selected block there (its Markdown as the text, the slice as
 * HTML, so a paste in the note brings the block back whole), and on cut
 * the block taken out as Backspace takes it. The card is a widget (the
 * view's `stopEvent` keeps its events from ProseMirror) and the note's
 * selection a caret, so ProseMirror's own copy had nothing to copy: Ctrl+X
 * removed nothing (final-caret-embed-cut-paste). In the card's controls or
 * a loaded player's frame the event is theirs.
 */
function cardClipboard(view: EditorView, getPos: () => number | undefined, root: HTMLElement, event: ClipboardEvent): void {
    const target = event.target as HTMLElement
    if (event.defaultPrevented || !event.clipboardData || !onCardTarget(root, target)) return
    const block = cardBlock(view, getPos)
    if (!block) return
    clipboardAsked.delete(root)
    event.preventDefault()
    event.clipboardData.clearData()
    event.clipboardData.setData('text/html', block.html)
    event.clipboardData.setData('text/plain', block.text)
    if (event.type === 'cut' && view.editable) removeBlock(view, block.from)
}

/** The card's own focus target, or its root: not a control in it. */
function onCardTarget(root: HTMLElement, target: HTMLElement): boolean {
    const focusable = root.querySelector<HTMLElement>('[tabindex="0"]') ?? root
    return target === focusable || target === root
}

/** The block of the card whose widget is at `getPos()`: where it starts,
 *  and as the clipboard takes it from ProseMirror. */
function cardBlock(view: EditorView, getPos: () => number | undefined): { from: number; html: string; text: string } | null {
    const end = getPos()
    if (end === undefined) return null
    const $end = view.state.doc.resolve(Math.min(end, view.state.doc.content.size))
    if ($end.depth < 1) return null
    const from = $end.before()
    const { dom, text } = view.serializeForClipboard(view.state.doc.slice(from, $end.after()))
    return { from, html: dom.innerHTML, text }
}

/** Cards whose Ctrl+C or Ctrl+X waits for its clipboard event. */
const clipboardAsked = new WeakSet<HTMLElement>()

/**
 * Ctrl+C or Ctrl+X on a focused card: the browser's own event, when it
 * sends one (Chromium does, to the focused card), is `cardClipboard`'s.
 * Firefox sends none with nothing selected; then, after the key, the
 * block is written by the async clipboard (the key is the person's
 * activation), and cut out.
 */
function cardClipboardKey(view: EditorView, getPos: () => number | undefined, root: HTMLElement, event: KeyboardEvent): void {
    const key = event.key.toLowerCase()
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || (key !== 'c' && key !== 'x')) return
    if (!onCardTarget(root, event.target as HTMLElement)) return
    clipboardAsked.add(root)
    setTimeout(() => {
        if (!clipboardAsked.has(root)) return
        clipboardAsked.delete(root)
        const block = cardBlock(view, getPos)
        const clipboard = navigator.clipboard
        if (!block || !clipboard) return
        // The block as it was copied: only that one is cut.
        const taken = view.state.doc.nodeAt(block.from)
        const written = typeof ClipboardItem !== 'undefined' && clipboard.write
            ? clipboard.write([new ClipboardItem({ 'text/html': new Blob([block.html], { type: 'text/html' }), 'text/plain': new Blob([block.text], { type: 'text/plain' }) })])
            : clipboard.writeText(block.text)
        void written.then(
            () => {
                // Looked up again: a change arriving meanwhile (a peer's,
                // live) moves the block; the card's widget moves with it
                // (`getPos`), and a card gone took its block with it.
                const now = key === 'x' && view.editable && !view.isDestroyed ? cardBlock(view, getPos) : null
                if (now && taken && view.state.doc.nodeAt(now.from)?.eq(taken)) removeBlock(view, now.from)
            },
            (error) => console.warn('[RichEmbeds] The embed could not be put on the clipboard:', error),
        )
    })
}

/** The embed beside the caret's block in direction `dir`: an own-line card
 *  to focus (`card`), or an atom to select (`atom`), or null. `$from` is the
 *  caret; the block beside is the one a move off this block's edge reaches. */
function embedBeside(view: EditorView, $from: Selection['$from'], dir: 1 | -1): { card: HTMLElement } | { atom: number } | null {
    if ($from.depth < 1) return null
    const edge = dir > 0 ? $from.after() : $from.before()
    const next = Selection.findFrom(view.state.doc.resolve(edge), dir, true)
    if (!next) return null
    const $next = next.$from
    if (dir < 0) {
        // The block above: its card hangs at its end.
        const card = cardAt(view, $next.end())
        if (card) return { card }
    }
    if ($next.depth >= 1) {
        const atom = embedAtomIn(view, $next.parent, $next.before())
        if (atom !== null) return { atom }
    }
    return null
}

/** Go to what `embedBeside` found: focus the card, or select the atom.
 *  True when the key was taken. */
function goTo(view: EditorView, beside: ReturnType<typeof embedBeside>, event: KeyboardEvent): boolean {
    if (!beside) return false
    if ('card' in beside) return enterCard(beside.card, event)
    event.preventDefault()
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, beside.atom)).scrollIntoView())
    return true
}

/** The card a paragraph ending at `end` (its content's end) carries. */
function cardAt(view: EditorView, end: number): HTMLElement | null {
    const set = richEmbedsKey.getState(view.state)
    const [widget] = set?.find(end, end, (spec) => !!spec.card) ?? []
    if (!widget) return null
    const { node } = view.domAtPos(end)
    const p = (node.nodeType === 1 ? (node as HTMLElement) : node.parentElement)?.closest('p')
    const root = p?.querySelector<HTMLElement>('.ezco-mde-own-line-card')
    if (!root) return null
    return root.querySelector<HTMLElement>('[tabindex="0"]') ?? (root.hasAttribute('tabindex') ? root : null)
}

/** Whether `pos` is on the same visual line as its textblock's start. */
function onFirstLine(view: EditorView, pos: number, start: number): boolean {
    const at = view.coordsAtPos(pos, -1)
    const top = view.coordsAtPos(start, 1)
    return Math.abs(at.top - top.top) < Math.max(2, (top.bottom - top.top) / 2)
}

/**
 * Focus a card's target for an arrow key, and take the key only when the
 * focus went there. An engine may refuse the focus (Firefox does for an
 * `<a>` inside the editing host, which the link preview's card once was):
 * a key taken then would leave the caret where it was, the arrow doing
 * nothing; left to the editor, it at least moves the caret on.
 */
function enterCard(card: HTMLElement | null, event: KeyboardEvent): boolean {
    if (!card) return false
    card.focus()
    if (document.activeElement !== card) return false
    event.preventDefault()
    return true
}

/**
 * The seam's keys: ↓ and ↑ into and out of an own-line card, ← and → too,
 * an embed atom selected by the arrows and removed by Backspace or Delete,
 * Enter or Space pressing a selected `![](url)` card. `which` says which
 * of the two plugins asks (`RichEmbedKeys` the deletes, early; the seam's
 * own plugin the rest).
 */
function embedKeyDown(view: EditorView, event: KeyboardEvent, which: 'arrows' | 'deletes'): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
    // Backspace and Delete are asked ahead of the editor's own keymap (which
    // would join the blocks), the arrows where they always were (after the
    // menus that take them while open).
    const deletes = event.key === 'Backspace' || event.key === 'Delete'
    if (deletes !== (which === 'deletes')) return false
    const { selection } = view.state
    if (selection instanceof NodeSelection) {
        // A card held as an image (`![](url)`), selected: Enter
        // or Space presses it.
        if (event.key === 'Enter' || event.key === ' ') {
            const card = (view.nodeDOM(selection.from) as HTMLElement | null)?.querySelector<HTMLElement>('.ezco-mde-player-card')
            if (!card) return false
            event.preventDefault()
            card.click()
            return true
        }
        // An embed alone in its paragraph, selected: the
        // arrows leave its block, Backspace and Delete take
        // the block out.
        const $at = selection.$from
        if ($at.depth < 1 || embedAtomIn(view, $at.parent, $at.before()) !== selection.from) return false
        if (event.key === 'Backspace' || event.key === 'Delete') {
            event.preventDefault()
            removeBlock(view, $at.before())
            return true
        }
        const dir = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
        if (!dir) return false
        const beside = embedBeside(view, view.state.doc.resolve(selection.from + 1), dir)
        if (beside) return goTo(view, beside, event)
        const next = landing(view, view.state.doc, dir > 0 ? $at.after() : $at.before(), dir)
        if (!next) return false
        event.preventDefault()
        view.dispatch(view.state.tr.setSelection(next).scrollIntoView())
        return true
    }
    if (!selection.empty) return false
    const { $from } = selection
    const atEnd = $from.pos === $from.end()
    const atStart = $from.pos === $from.start()
    switch (event.key) {
        case 'ArrowDown': {
            // Down from a URL's line goes into its card.
            // (The card is inside the paragraph, under its
            // text, so `endOfTextblock` would see it as a line
            // of the paragraph: a URL's line goes down into it
            // from anywhere on it.)
            const own = cardAt(view, $from.end())
            if (own) return enterCard(own, event)
            // From the last line of a block onto an embed
            // alone in the block below.
            if (!view.endOfTextblock('down')) return false
            const beside = embedBeside(view, $from, 1)
            return !!beside && 'atom' in beside && goTo(view, beside, event)
        }
        case 'ArrowRight':
        case 'Delete': {
            // At the end of a URL's line: its card. At the end
            // of any block: the embed alone in the next.
            if (!atEnd) return false
            const own = cardAt(view, $from.end())
            if (own) return enterCard(own, event)
            const beside = embedBeside(view, $from, 1)
            return !!beside && 'atom' in beside && goTo(view, beside, event)
        }
        case 'ArrowUp': {
            // Up from the block's first line enters the card
            // (or the embed) of the block above. A URL's line
            // with its own card is not asked `endOfTextblock`:
            // the card is part of its lines (the widget right
            // after the text), so that says false at the URL's
            // end, and ↑ moved natively to the URL above, over
            // its card. Its first line is read from the
            // coordinates instead.
            const first = cardAt(view, $from.end()) ? onFirstLine(view, $from.pos, $from.start()) : view.endOfTextblock('up')
            if (!first) return false
            return goTo(view, embedBeside(view, $from, -1), event)
        }
        case 'ArrowLeft':
        case 'Backspace': {
            // At a block's start: the embed before it, selected
            // (never joined into its URL's line).
            if (!atStart) return false
            return goTo(view, embedBeside(view, $from, -1), event)
        }
    }
    return false
}

/** The deletes of `embedKeyDown`, ahead of the editor's keymap (priority
 *  100: its Backspace joins a block into the URL's line above). */
const RichEmbedKeys = Extension.create({
    name: 'richEmbedKeys',
    priority: 120,
    addProseMirrorPlugins() {
        return [new Plugin({ key: new PluginKey('richEmbedKeys'), props: { handleKeyDown: (view, event) => embedKeyDown(view, event, 'deletes') } })]
    },
})

export const RichEmbeds = Extension.create<RichEmbedsOptions, RichEmbedsStorage>({
    name: 'richEmbeds',

    addOptions() {
        return { providers: DEFAULT_EMBED_PROVIDERS, cases: [] }
    },

    addStorage() {
        return { providers: DEFAULT_EMBED_PROVIDERS, cases: [playerCase] }
    },

    addExtensions() {
        return [RichEmbedKeys]
    },

    onBeforeCreate() {
        this.storage.providers = this.options.providers
        this.storage.cases = [playerCase, ...(this.options.cases ?? [])]
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        return [
            new Plugin<DecorationSet>({
                key: richEmbedsKey,
                state: {
                    init: (_config, state) => decorations(editor, state),
                    apply: (tr, set, _old, state) => (tr.docChanged || tr.getMeta(richEmbedsKey) ? decorations(editor, state) : set),
                },
                props: {
                    decorations: (state) => richEmbedsKey.getState(state),
                    handleKeyDown: (view, event) => embedKeyDown(view, event, 'arrows'),
                },
                view(view) {
                    // A reader's choice (`embeds.players`) redraws the cards.
                    const off = settingsOf(editor)?.subscribe(() => redrawOwnLines(view))
                    return { destroy: () => off?.() }
                },
            }),
        ]
    },
})
