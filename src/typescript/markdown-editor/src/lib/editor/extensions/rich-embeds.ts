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
 * `[url](url)`, a pasted URL) or none of it is a link at all. A link whose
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
    return href === url ? url : null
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
            const card = playerCard(provider, match, (direction) => leaveCard(view, getPos(), direction))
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

/**
 * A provider's card, and its player once pressed. The card is drawn from
 * the match alone: the provider's name, the label (or a `title` a preview
 * filled in), the host the player would load from, and, when a preview
 * gave one, its `image` as a poster. Enter or Space (or a click) loads the
 * player; Escape or × puts the card back; the arrows leave it for the note.
 */
export function playerCard(provider: EmbedProvider, match: EmbedMatch, leave: Leave): PlayerCard {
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
    const tab = opensInTab(provider, match)

    const dom = span('ezco-mde-player')
    dom.contentEditable = 'false'
    dom.dataset.provider = provider.name
    if (tab) dom.dataset.opens = 'tab'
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
    if (tab) text.append(span('ezco-mde-player-host', from ? `Opens ${from} in a new tab` : 'Opens in a new tab'))
    else if (from) text.append(span('ezco-mde-player-host', `Loads from ${from} when pressed`))
    card.append(tab ? openGlyph() : playGlyph(), text)
    if (match.image) {
        dom.classList.add('has-image')
        card.style.backgroundImage = `url("${String(match.image).replace(/"/g, '%22')}")`
    }
    dom.append(card)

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
        // Sandboxed (unless the provider cannot be: a PDF), no referrer
        // unless the provider needs one, lazy, and credentialless: no
        // cookies of the provider's go with it, and a page whose host
        // isolates it (COEP) may still load a frame that does not.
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
        const close = document.createElement('button')
        close.type = 'button'
        close.className = 'ezco-mde-player-close'
        close.textContent = '×'
        close.title = 'Close the player (Esc)'
        close.setAttribute('aria-label', 'Close the player')
        close.addEventListener('click', (e) => {
            e.preventDefault()
            unload()
        })
        dom.classList.add('is-loaded')
        if (typeof aspect === 'number') dom.style.aspectRatio = String(aspect)
        // The height is the frame's (a player picks its layout by it:
        // Spotify's at 152 px is its compact one, at 150 its mini one), so
        // the box's border goes on top.
        else dom.style.height = `calc(${aspect.height}px + 2px)`
        // A tall player (a short) is not wider than its height allows.
        if (typeof aspect === 'number' && aspect < 1) dom.style.maxWidth = `${Math.round(480 * aspect)}px`
        dom.tabIndex = -1
        card.remove()
        dom.append(frame, close)
        dom.focus({ preventScroll: true })
    }
    const unload = () => {
        if (!frame) return
        const hadFocus = dom.contains(document.activeElement) || document.activeElement === frame
        frame.remove()
        frame = null
        dom.querySelector('.ezco-mde-player-close')?.remove()
        dom.classList.remove('is-loaded')
        dom.style.aspectRatio = ''
        dom.style.height = ''
        dom.style.maxWidth = ''
        dom.removeAttribute('tabindex')
        dom.append(card)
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
        if (e.target !== card && e.target !== dom && !(e.target as HTMLElement).classList?.contains('ezco-mde-player-close')) return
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
 *  up to that text's end, down to the next block's start. */
export function leaveCard(view: EditorView, pos: number | undefined, direction: 'up' | 'down'): void {
    if (pos === undefined || view.isDestroyed) return
    const { doc } = view.state
    const at = Math.min(pos, doc.content.size)
    let selection: Selection | null
    if (direction === 'up') selection = TextSelection.create(doc, at)
    else selection = Selection.findFrom(doc.resolve(Math.min(at + 1, doc.content.size)), 1, true) ?? TextSelection.create(doc, at)
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView())
    view.focus()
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

export const RichEmbeds = Extension.create<RichEmbedsOptions, RichEmbedsStorage>({
    name: 'richEmbeds',

    addOptions() {
        return { providers: DEFAULT_EMBED_PROVIDERS, cases: [] }
    },

    addStorage() {
        return { providers: DEFAULT_EMBED_PROVIDERS, cases: [playerCase] }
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
                    handleKeyDown(view, event) {
                        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
                        const { selection } = view.state
                        // A card held as an image (`![](url)`), selected: Enter
                        // or Space presses it.
                        if (selection instanceof NodeSelection && (event.key === 'Enter' || event.key === ' ')) {
                            const card = (view.nodeDOM(selection.from) as HTMLElement | null)?.querySelector<HTMLElement>('.ezco-mde-player-card')
                            if (!card) return false
                            event.preventDefault()
                            card.click()
                            return true
                        }
                        if (!selection.empty || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return false
                        const { $from } = selection
                        // Down from a URL's line goes into its card; up from
                        // the block under one, too.
                        // (The card is inside the paragraph, under its text,
                        // so `endOfTextblock` would see it as a line of the
                        // paragraph: a URL's line goes down into it from
                        // anywhere on it.)
                        if (event.key === 'ArrowDown') return enterCard(cardAt(view, $from.end()), event)
                        // Up from the block's first line enters the card of
                        // the block above. A URL's line with its own card is
                        // not asked `endOfTextblock`: the card is part of its
                        // lines (the widget right after the text), so that
                        // says false at the URL's end, and ↑ moved natively
                        // to the URL above, over its card. Its first line is
                        // read from the coordinates instead.
                        const first = cardAt(view, $from.end()) ? onFirstLine(view, $from.pos, $from.start()) : view.endOfTextblock('up')
                        if (!first || $from.depth < 1) return false
                        const above = Selection.findFrom(view.state.doc.resolve($from.before()), -1, true)
                        if (!above) return false
                        return enterCard(cardAt(view, above.$from.end()), event)
                    },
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
