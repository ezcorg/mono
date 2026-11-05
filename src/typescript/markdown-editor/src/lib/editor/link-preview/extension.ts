// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Link previews: a card for a URL standing on its own line, and a floating
 * card for a link in the prose when it is pointed at (or asked for from the
 * link popover), from a page's Open Graph tags.
 *
 * The editor never fetches anything itself. The host hands it
 * `linkPreview: { fetch(url, signal) }` (eznote a Tauri command, the demo a
 * dev-server route), and the editor keeps what comes back in a cache
 * (`cache.ts`): view state and a file of the identity's state, never the
 * note. Without `linkPreview` this extension is not built at all.
 *
 * Where a preview shows:
 *
 * - A URL on its own line is decided through the embeds' seam
 *   (`rich-embeds.ts`): its rule (`ownLineUrl`, not in a table's cell, code
 *   or the front matter), its list of cases (a provider's player first,
 *   then this card, `previewCase`, else the link as it is), and its card's
 *   place, a widget inside the paragraph after its text: the text stays the
 *   note's and editable, and the Markdown is untouched. This card is drawn
 *   only once its data is in (nothing while it loads, nothing for a page
 *   without a preview); `redrawOwnLines` asks the cases again when it
 *   comes. The keyboard is the seam's: ↓ from the URL's line into the
 *   card, ↑ (or Escape) back (`leaveCard`), Enter follows.
 * - A link inside prose never moves the text: its card floats by the link,
 *   after the pointer has rested on it a moment, or at once from Tab with
 *   the caret in it.
 * - The link popover (`ui/link-popover.ts`) shows the card of the URL in
 *   its input when the note does not show it already (a link in prose, a
 *   URL marked plain, one being typed), following the input as it is
 *   edited; for a URL marked plain its pin takes the marker away
 *   (`popoverPreview`).
 *
 * Turning previews off, most specific first (`previewsAllowed`): a link
 * marked `[https://…]{.nopreview}` (the card's × writes it, the link
 * popover's pin takes it away); a note whose front matter says
 * `previews: false`; the settings `linkPreviews.cards` and
 * `linkPreviews.hover`; a note's `previews: true`; the host's defaults (`linkPreview.cards`,
 * `linkPreview.hover`); and on, when the host gave `linkPreview` at all.
 */
import { Extension, type Editor } from '@tiptap/core'
import type { Mark as PMMark, Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { VfsInterface } from '@joinezco/storage'
import { settingsOf } from '../settings'
import { followHref, retargetLink } from '../extensions/link-menu'
import { samePage } from './key'
import { addOwnLineCase, configuredProviders, leaveCard, linkRangeBefore, markedPlain, NO_PREVIEW_CLASS, ownLineCard, ownLines, ownLineUrl, playerCase, redrawOwnLines, setPlain, type OwnLineCase } from '../extensions/rich-embeds'
import { popover, type Popover } from '../ui/popover'
import type { LinkPopoverPreview } from '../ui/link-popover'
import { matchProvider } from '../extensions/embed-providers'
import { el, glyph } from '../ui/dom'
import { CLOSE_ICON } from '../ui/icons'
import { cacheFor, cachePath, previewKey, type LinkPreviewCache, type LinkPreviewFetch } from './cache'
import type { LinkPreviewData } from './parse'

// ==============================================================================
// The host's interface
// ==============================================================================

/** What a host gives the editor to fetch previews with (`createEditor`'s
 *  `linkPreview`). Only `fetch` is required. */
export interface LinkPreviewHost {
    /**
     * The preview of the page at `url` (an `http(s)` URL), or null when it
     * has none. Abort when `signal` does (the editor gives a fetch eight
     * seconds). Read the page's Open Graph tags; `parseLinkPreview` (this
     * package's `link-preview/parse`) does that from HTML.
     */
    fetch: LinkPreviewFetch
    /** Cards under URLs on their own line, unless the reader's setting
     *  `linkPreviews.cards` says otherwise (default true). */
    cards?: boolean
    /** Floating cards for links in prose on hover, unless the reader's
     *  setting `linkPreviews.hover` says otherwise (default true). */
    hover?: boolean
    /** Where the cache is kept: a vault path, or `false` for memory only.
     *  By default `.vault/state/<identity>/link-previews.json` when the
     *  editor has a filesystem and an identity, else memory. */
    cacheFile?: string | false
    /** Whose cache: the comments' author (the vault's identity) by default. */
    identity?: string
    /** The link's card in the link popover, unless the reader's setting
     *  `linkPreviews.popover` says otherwise (default true). */
    popover?: boolean
    /** How long a fetch may take, in ms (8000). */
    timeout?: number
    /** How long the pointer rests on a link before its card floats, in ms (500). */
    hoverDelay?: number
}

export interface LinkPreviewsOptions {
    host: LinkPreviewHost | null
    /** The filesystem the cache file is kept in. */
    fs?: VfsInterface
    /** The identity, when the host's `linkPreview` names none. */
    identity?: string
}

export interface LinkPreviewsStorage {
    /** The cache this editor reads (shared with every editor over the same file). */
    cache: LinkPreviewCache | null
    /**
     * The preview the link popover shows under its input, for the link at
     * `link` (null while a link is being made): a function from the input's
     * URL to its card (or, for a link marked plain whose card is not
     * cached, an offer of it, fetched on "Preview"), or null when the
     * popover shows none (the note's `previews: false`, the reader's or
     * the host's `popover` off). `done` closes the popover (the pin's work
     * is done).
     */
    popoverPreview(link: { from: number; to: number; href: string } | null, done: () => void): LinkPopoverPreview | null
}

/** The extension's storage, or null in an editor made without `linkPreview`. */
export function linkPreviewsOf(editor: Editor): LinkPreviewsStorage | null {
    const s = (editor.storage as unknown as Record<string, unknown>).linkPreviews as LinkPreviewsStorage | undefined
    return s?.cache ? s : null
}

// ==============================================================================
// The rule for a URL on its own line
// ==============================================================================



const isWebUrl = (href: string) => /^https?:\/\/[^\s]+$/i.test(href)

function spanOf(marks: readonly PMMark[]): PMMark | undefined {
    return marks.find((m) => m.type.name === 'span')
}

function marked(marks: readonly PMMark[]): boolean {
    const span = spanOf(marks)
    return !!span && String(span.attrs.classes ?? '').split(/\s+/).includes(NO_PREVIEW_CLASS)
}

/** A link standing on its own line: its address, and whether it is marked plain. */
export interface OwnLineLink {
    href: string
    nopreview: boolean
}

/** The URL `node` is on its own line (the seam's rule, `ownLineUrl`), and
 *  whether it is marked plain (`markedPlain`); null when it is not one. */
/** Live mode's flush pause and `maxWait` as the host set them (750 ms and
 *  2 s by default, LiveHostOptions): how often a peer's typing arrives. */
export function liveTiming(editor: Editor): { pause: number; maxWait: number } {
    const host = (editor.extensionManager.extensions.find((e) => e.name === 'liveSession')?.options as { host?: { pause?: number; maxWait?: number } | null } | undefined)?.host
    return { pause: host?.pause ?? 750, maxWait: host?.maxWait ?? 2000 }
}

export function ownLineLink(node: PMNode): OwnLineLink | null {
    const href = ownLineUrl(node)
    return href ? { href, nopreview: markedPlain(node) } : null
}

/** What the note's front matter says (`previews: false`), or null when it
 *  says nothing. Read from its lines, as `documentId` reads `id:`. */
export function notePreviews(doc: PMNode): boolean | null {
    const first = doc.firstChild
    if (first?.type.name !== 'frontMatter') return null
    const m = /^previews[ \t]*:[ \t]*['"]?([A-Za-z]+)['"]?[ \t]*(?:#.*)?$/m.exec(first.textContent)
    if (!m) return null
    const value = m[1].toLowerCase()
    if (['false', 'no', 'off'].includes(value)) return false
    if (['true', 'yes', 'on'].includes(value)) return true
    return null
}

/**
 * Whether a preview of `kind` shows, most specific first: the link's own
 * marker, the note's `previews: false`, the reader's setting, the note's
 * `previews: true`, the host's default, and on. A host that wired `linkPreview` decided the editor may reach the
 * network for it; a URL put on a line of its own is put there to be seen,
 * and a hover card waits for the pointer to rest: so on.
 */
export function previewsAllowed(editor: Editor, kind: 'cards' | 'hover', link?: { nopreview: boolean }): boolean {
    const host = (editor.extensionManager.extensions.find((e) => e.name === 'linkPreviews')?.options as LinkPreviewsOptions | undefined)?.host
    if (!host) return false
    if (link?.nopreview) return false
    // A note can turn its previews off; `previews: true` only speaks where
    // the reader has not chosen (it overrides the host's default, never the
    // reader's "off").
    const note = notePreviews(editor.state.doc)
    if (note === false) return false
    const chosen = settingsOf(editor)?.chosen(kind === 'cards' ? 'linkPreviews.cards' : 'linkPreviews.hover')
    if (chosen !== undefined) return chosen
    if (note === true) return true
    return host[kind] ?? true
}

/**
 * Whether the link popover shows a link's preview under its input, most
 * specific first: never in a note that says `previews: false`; else the
 * reader's `linkPreviews.popover`, else the host's `linkPreview.popover`,
 * else on. (A link's own `{.nopreview}` is the popover's business: its
 * card is shown from the cache alone, or fetched when "Preview" is
 * pressed, never on a plain click.)
 */
function popoverPreviews(editor: Editor, host: LinkPreviewHost): boolean {
    if (notePreviews(editor.state.doc) === false) return false
    return settingsOf(editor)?.chosen('linkPreviews.popover') ?? host.popover ?? true
}

/** Whether every text of the link at `from…to` is marked plain. */
function linkMarked(doc: PMNode, from: number, to: number): boolean {
    let all = true
    let any = false
    doc.nodesBetween(from, to, (n) => {
        if (!n.isText) return
        any = true
        all &&= marked(n.marks)
    })
    return any && all
}

/** Every URL on its own line in `doc` a card may stand under (the seam's
 *  `ownLines`), with its marker. */
function ownLineLinks(doc: PMNode): { pos: number; node: PMNode; link: OwnLineLink }[] {
    return ownLines(doc).map(({ pos, node, href }) => ({ pos, node, link: { href, nopreview: markedPlain(node) } }))
}

// ==============================================================================
// The card
// ==============================================================================

/**
 * A card for `href`: the site's name (or host), the title, the description
 * cut to two lines, the image at the right. One link over all of it: a
 * press or Enter follows `href` as the editor follows a link
 * (`followHref`). `onHide` adds the × that marks the link plain.
 */
function card(
    editor: Editor,
    href: string,
    preview: LinkPreviewData,
    options: { floating?: boolean; inPopover?: boolean; onHide?: () => void; onEscape?: () => void; onLeave?: (direction: 'up' | 'down') => void } = {},
): HTMLElement {
    // Spans (drawn as blocks): the card stands inside the paragraph.
    const root = el('span', `ezco-mde-link-card${options.floating ? ' is-floating' : ''}${options.inPopover ? ' is-in-popover' : ''}`)
    root.contentEditable = 'false'
    root.dataset.linkPreview = href
    // In the note, a span playing a link, not an `<a>`: Firefox will not
    // focus an `<a>` anywhere inside an editing host (with or without
    // `href`, under `contenteditable="false"` or not), so ↓ from the URL's
    // line focused nothing there and the caret stood still; a span with a
    // tabindex takes the focus in every engine. Enter and the middle button
    // follow it as a click does; the browser's own link menu ("copy link")
    // is what is lost there. The floating card and the popover's are
    // appended to the body, outside the editing host: there a real `<a>`
    // keeps every gesture of a link.
    const inNote = !options.floating && !options.inPopover
    let link: HTMLElement
    if (inNote) {
        link = el('span', 'ezco-mde-link-card-link')
        link.setAttribute('role', 'link')
        link.dataset.href = href
    } else {
        const a = el('a', 'ezco-mde-link-card-link')
        a.href = href
        a.rel = 'noopener noreferrer nofollow'
        link = a
    }
    // What the seam focuses on ↓ from the URL's line.
    link.tabIndex = 0
    link.setAttribute('aria-label', [preview.title, preview.siteName ?? hostOf(href)].filter(Boolean).join(' · '))
    const text = el('span', 'ezco-mde-link-card-text')
    text.append(el('span', 'ezco-mde-link-card-site', preview.siteName ?? hostOf(href)))
    if (preview.title) text.append(el('span', 'ezco-mde-link-card-title', preview.title))
    if (preview.description) text.append(el('span', 'ezco-mde-link-card-description', preview.description))
    link.append(text)
    if (preview.image) {
        const img = el('img', 'ezco-mde-link-card-image')
        img.alt = ''
        // TODO: an optional `linkPreview.image(url, signal) → Blob | null`,
        // so a host (eznote's command) fetches the image too and the page
        // talks to no third party; until then the image is the card's own.
        // The image is the one request the card itself makes: no referrer (the
        // page should not learn which note linked it), lazily, and gone if it
        // does not load rather than a broken frame.
        img.referrerPolicy = 'no-referrer'
        img.loading = 'lazy'
        img.decoding = 'async'
        img.src = preview.image
        // In a frame of its own, so the text alone sets the card's height and
        // the image is cropped to it (a square logo would make a tall card).
        const frame = el('span', 'ezco-mde-link-card-media')
        frame.append(img)
        img.addEventListener('error', () => frame.remove())
        // A wide image (a site's 2:1 banner) cropped to the square-ish frame
        // is a meaningless strip: wider than 3:2, it is shown whole in a
        // wider frame instead.
        img.addEventListener('load', () => {
            if (img.naturalHeight && img.naturalWidth / img.naturalHeight > 1.5) frame.classList.add('is-wide')
        })
        link.append(frame)
    }
    link.addEventListener('mousedown', (e) => e.preventDefault())
    link.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        followHref(editor, href)
    })
    // The middle button, as on a link (`auxclick`; an `<a>` has its own).
    link.addEventListener('auxclick', (e) => {
        if (!inNote || e.button !== 1) return
        e.preventDefault()
        e.stopPropagation()
        followHref(editor, href)
    })
    root.addEventListener('keydown', (e) => {
        // Enter follows, as on an `<a>` (the note's span is not one; an
        // `<a>` clicks itself on Enter).
        if (inNote && e.key === 'Enter' && e.target === link && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault()
            e.stopPropagation()
            followHref(editor, href)
            return
        }
        // (In the link popover, Escape is the popover's: it cancels.)
        if ((e.key === 'Escape' && options.onEscape) || (e.key === 'Tab' && e.shiftKey && e.target === link && options.floating)) {
            e.preventDefault()
            e.stopPropagation()
            options.onEscape?.()
        } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && options.onLeave) {
            // The arrows leave the card for the note, as a player's do.
            e.preventDefault()
            e.stopPropagation()
            options.onLeave(e.key === 'ArrowUp' ? 'up' : 'down')
        }
    })
    root.append(link)
    if (options.onHide) root.append(glyph(CLOSE_ICON, 'Hide preview', 'ezco-mde-link-card-hide', () => options.onHide!()))
    return root
}

function hostOf(href: string): string {
    try {
        return new URL(href).host.replace(/^www\./, '')
    } catch {
        return href
    }
}

// ==============================================================================
// The extension
// ==============================================================================

const key = new PluginKey('linkPreviews')

/** How long after a change the note's own-line URLs are fetched (a URL
 *  being typed or pasted settles first). */
const FETCH_DELAY_MS = 250

/**
 * The seam's case for a link preview (`OwnLineCase`, after the player's):
 * the card, when the preview is in and allowed; else null, to be asked
 * again when the preview comes (`redrawOwnLines`).
 */
function previewCase(cache: LinkPreviewCache): OwnLineCase {
    return (editor, href, paragraph) => {
        if (!previewsAllowed(editor, 'cards', { nopreview: markedPlain(paragraph) })) return null
        const entry = cache.peek(href)
        if (!entry?.preview) return null
        const preview = entry.preview
        return {
            // The preview drawn: the same card is kept across edits elsewhere
            // (no flicker), a new one drawn when the preview itself changed.
            key: `link-preview:${previewKey(href)}:${entry.fetchedAt}`,
            widget: (view, getPos) =>
                card(editor, href, preview, {
                    onHide: () => {
                        const end = getPos()
                        const range = end === undefined ? null : linkRangeBefore(view.state.doc, end)
                        if (!range) return
                        setPlain(view, range.from, range.to, true)
                        view.focus()
                    },
                    onEscape: () => leaveCard(view, getPos(), 'up'),
                    onLeave: (direction) => leaveCard(view, getPos(), direction),
                }),
        }
    }
}

export const LinkPreviews = Extension.create<LinkPreviewsOptions, LinkPreviewsStorage>({
    name: 'linkPreviews',

    addOptions() {
        return { host: null, fs: undefined, identity: undefined }
    },

    addStorage() {
        return { cache: null, popoverPreview: () => null }
    },

    onBeforeCreate() {
        const { host, fs } = this.options
        if (!host) return
        const identity = host.identity ?? this.options.identity
        const file = host.cacheFile === false ? null : host.cacheFile ?? (identity ? cachePath(identity) : null)
        this.storage.cache = cacheFor(host, fs && file ? { fs, path: file } : null, { timeout: host.timeout })
    },

    onCreate() {
        // The card is a case of the embeds' seam, after the player's.
        if (this.storage.cache) addOwnLineCase(this.editor, previewCase(this.storage.cache))
    },

    onDestroy() {
        void this.storage.cache?.flush()
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        const storage = this.storage
        const host = this.options.host
        if (!host) return []
        const cache = () => storage.cache!
        /** The own-line URLs a peer's change brought (sync-plugin marks a
         *  peer's change `preventAutolink`), with when each came: each waits
         *  to stay the same before it is fetched, whatever changes after
         *  (a key of this editor's elsewhere once had a peer's half-typed
         *  URL fetched at once: the critique). */
        const fromPeer = new Map<string, number>()
        /** Live mode's flush pause: how long a peer's typing may stand
         *  still before it is a change (750 ms by default). */
        const remotePause = () => liveTiming(editor).pause
        /** How long a URL arriving from a peer must stay the same before it
         *  is fetched: live mode's `maxWait`, the longest a peer typing on
         *  goes without making a change. */
        const stillFor = () => liveTiming(editor).maxWait

        // The floating card, for links in the prose.
        let floating: { href: string; popover: Popover; anchor: HTMLElement } | null = null
        const hideFloating = () => {
            const was = floating
            floating = null
            if (!was) return
            was.popover.hide()
            was.popover.destroy()
        }
        const showFloating = (anchor: HTMLElement, href: string, preview: LinkPreviewData, focus: boolean) => {
            if (floating?.href === href && floating.anchor === anchor) {
                if (focus) floating.popover.dom.querySelector<HTMLElement>('.ezco-mde-link-card-link')?.focus()
                return
            }
            hideFloating()
            const content = card(editor, href, preview, {
                floating: true,
                onEscape: () => {
                    hideFloating()
                    editor.view.focus()
                },
            })
            content.addEventListener('mouseenter', () => clearTimeout(leaveTimer))
            content.addEventListener('mouseleave', () => leaveSoon())
            const p = popover(editor.view.dom, content, {
                rect: () => anchor.getBoundingClientRect(),
                placement: 'bottom-start',
                offset: [0, 6],
                maxWidth: 'none',
                onPressOutside: () => hideFloating(),
            })
            floating = { href, popover: p, anchor }
            p.show()
            if (focus) requestAnimationFrame(() => content.querySelector<HTMLElement>('.ezco-mde-link-card-link')?.focus())
        }
        let leaveTimer: ReturnType<typeof setTimeout> | undefined
        const leaveSoon = () => {
            clearTimeout(leaveTimer)
            leaveTimer = setTimeout(() => {
                if (floating && document.activeElement && floating.popover.dom.contains(document.activeElement)) return
                hideFloating()
            }, 200)
        }

        /** The `<a>` drawn for the link at `pos`. */
        const anchorAt = (view: EditorView, pos: number): HTMLElement | null => {
            try {
                const { node } = view.domAtPos(pos + 1)
                const at = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null
                return at?.closest('a') ?? null
            } catch {
                return null
            }
        }

        /** The link the caret is in: its range, address, and whether it is
         *  a URL on its own line (and then the paragraph's position). */
        const linkAtCaret = (state: EditorState) => {
            const { $from, empty } = state.selection
            if (!empty || $from.parent.type.spec.code) return null
            const parent = $from.parent
            const own = ownLineLink(parent)
            const start = $from.start()
            if (own) return { from: start, to: start + parent.content.size, href: own.href, nopreview: own.nopreview, ownLine: true }
            const linkType = state.schema.marks.link
            const mark = $from.marks().find((m) => m.type === linkType) ?? ($from.nodeAfter ? linkType.isInSet($from.nodeAfter.marks) : undefined)
            const href = String(mark?.attrs.href ?? '')
            if (!mark || !isWebUrl(href)) return null
            // The run of text the mark is on that holds the caret.
            type Run = { from: number; to: number; nopreview: boolean }
            let run: Run | null = null
            let found: Run | null = null
            parent.forEach((child, offset) => {
                const at = start + offset
                if (!mark.isInSet(child.marks)) {
                    if (run && run.from <= $from.pos && $from.pos <= run.to) found ??= run
                    run = null
                    return
                }
                run ??= { from: at, to: at, nopreview: true }
                run.to = at + child.nodeSize
                run.nopreview &&= marked(child.marks)
            })
            const last = run as Run | null
            if (last && last.from <= $from.pos && $from.pos <= last.to) found ??= last
            if (!found) return null
            const { from, to, nopreview } = found
            return { from, to, href, nopreview, ownLine: false }
        }

        storage.popoverPreview = (link, done) => {
            if (!popoverPreviews(editor, host)) return null
            return async (href, signal) => {
                if (!isWebUrl(href) || editor.isDestroyed) return null
                // A provider's URL is its player's: nothing of the page is
                // fetched for it, here as in the note.
                if (matchProvider(configuredProviders(editor), href)) return null
                // The link as the note has it: an own-line URL, its paragraph.
                const paragraph = () => (link && link.to <= editor.state.doc.content.size ? editor.state.doc.resolve(link.from).parent : null)
                // The input names the link's own page (`https://ogp.me` for
                // `https://ogp.me/`: `samePage`): the same link, the same card.
                const same = !!link && samePage(link.href, href) && !!paragraph()
                // Whether the link being edited is a URL on its own line
                // (whatever the input says now: it is that link's popover).
                const own = link && paragraph() ? ownLineLink(paragraph()!) : null
                // A card the note shows already (or will, once this fetch
                // lands) needs no second one here.
                const shownInNote = () => same && !!own && !own.nopreview && !!paragraph() && !!ownLineCard(editor, own.href, paragraph()!)
                if (shownInNote()) return null
                // Whether the writer marked this link plain (`{.nopreview}`,
                // on an own-line URL or a link in prose). A URL typed into
                // the input instead is the reader's own ask.
                const marked = same && (own ? own.nopreview : linkMarked(editor.state.doc, link!.from, link!.to))
                // An own-line URL marked plain: the pin takes the marker
                // away, and the card is the note's again, with the target
                // the input says (applied first when it was edited): the
                // way back stays offered while the target is being edited.
                const pin =
                    own?.nopreview && link
                        ? (target: string) => {
                              done()
                              const range = target && target !== link.href && isWebUrl(target) ? retargetLink(editor, link, target) : link
                              setPlain(editor.view, range.from, range.to, false)
                              editor.view.focus()
                          }
                        : undefined
                const draw = (preview: LinkPreviewData) => ({ dom: card(editor, href, preview, { inPopover: true }), pin })
                const cached = cache().peek(href)?.preview
                if (cached) return draw(cached)
                if (marked) {
                    // Nothing fetched for a click on a link marked plain:
                    // "Preview" asks for it.
                    return {
                        ask: async () => {
                            const preview = await cache().request(href, host.fetch)
                            return preview && !editor.isDestroyed ? draw(preview) : null
                        },
                    }
                }
                const preview = await cache().request(href, host.fetch)
                if (!preview || signal.aborted || editor.isDestroyed || shownInNote()) return null
                return draw(preview)
            }
        }

        return [
            new Plugin({
                key,
                appendTransaction: (transactions, before, after) => {
                    if (!transactions.some((tr) => tr.docChanged && tr.getMeta('preventAutolink') === true)) return null
                    const had = new Set(ownLineLinks(before.doc).map(({ link }) => link.href))
                    for (const { link } of ownLineLinks(after.doc)) if (!had.has(link.href) && !fromPeer.has(link.href)) fromPeer.set(link.href, Date.now())
                    return null
                },
                props: {
                    handleKeyDown: (view, event) => {
                        // Tab with the caret in a link in prose floats its card
                        // (an own-line URL's card is the seam's: ↓ reaches it).
                        // Not in a list or a table, where Tab has a job of its
                        // own (indenting, the next cell).
                        if (event.key !== 'Tab' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
                        const { $from } = view.state.selection
                        for (let d = $from.depth; d > 0; d--) if (/^(listItem|taskItem|tableCell|tableHeader)$/.test($from.node(d).type.name)) return false
                        const at = linkAtCaret(view.state)
                        if (!at) return false
                        if (at.ownLine) return false
                        if (!previewsAllowed(editor, 'hover', at)) return false
                        const anchor = anchorAt(view, at.from)
                        if (!anchor) return false
                        event.preventDefault()
                        const preview = cache().peek(at.href)?.preview
                        if (preview) {
                            showFloating(anchor, at.href, preview, true)
                            return true
                        }
                        // Not in yet: the card opens when it is, if the caret is
                        // still in that link (Tab asked for it; nothing else
                        // takes the press meanwhile).
                        const asked = at.href
                        void cache()
                            .request(asked, host.fetch)
                            .then((fetched) => {
                                if (!fetched || editor.isDestroyed || !anchor.isConnected) return
                                if (linkAtCaret(view.state)?.href !== asked) return
                                showFloating(anchor, asked, fetched, true)
                            })
                        return true
                    },
                },
                view: (view) => {
                    // ── Fetching what the note's own-line URLs need ──────────
                    let fetchTimer: ReturnType<typeof setTimeout> | undefined
                    let frame = 0
                    const refresh = () => {
                        if (frame) return
                        frame = requestAnimationFrame(() => {
                            frame = 0
                            if (!editor.isDestroyed) redrawOwnLines(view)
                        })
                    }
                    // A URL another person is typing live arrives a change at
                    // a time (`https://o`, `https://og`, `https://ogp.`), each
                    // an own-line URL of its own: fetched as it came, every
                    // partial one was asked of the host (SESSION.md). After a
                    // change from elsewhere (`preventAutolink`, live mode's
                    // mark on a peer's change) a URL is fetched only once it
                    // has stayed the same for live mode's `maxWait` (2 s by
                    // default): a peer typing on makes a change at least that
                    // often, so a part of a URL never lasts that long.
                    // Weighed: the flush pause alone (the peer's pause between
                    // changes is about that long, and parts were still asked
                    // for); the peer's caret leaving the line (presence lags
                    // the change, so the first parts were asked before the
                    // caret was drawn). The cost: a peer's card comes 2 s
                    // after its URL. A person's own typing is fetched as
                    // before.
                    const fetchSoon = () => {
                        clearTimeout(fetchTimer)
                        const waiting = ownLineLinks(view.state.doc).some(({ link }) => fromPeer.has(link.href))
                        fetchTimer = setTimeout(() => {
                            if (editor.isDestroyed) return
                            let unsettled = false
                            for (const { node, link } of ownLineLinks(view.state.doc)) {
                                // A provider's URL is its player's (nothing of
                                // the page is fetched for it).
                                if (playerCase(editor, link.href, node)) continue
                                if (!previewsAllowed(editor, 'cards', link) || !cache().stale(link.href)) continue
                                // Still being typed, maybe: not yet the same
                                // for `stillFor()` (a peer typing on makes a
                                // change at least that often).
                                const came = fromPeer.get(link.href)
                                if (came !== undefined && Date.now() - came < stillFor()) {
                                    unsettled = true
                                    continue
                                }
                                fromPeer.delete(link.href)
                                void cache().request(link.href, host.fetch)
                            }
                            // A peer's half-typed URLs gone from the note are forgotten.
                            const shown = new Set(ownLineLinks(view.state.doc).map(({ link }) => link.href))
                            for (const href of [...fromPeer.keys()]) if (!shown.has(href)) fromPeer.delete(href)
                            // Asked again a pause later: stood still, fetched.
                            if (unsettled) fetchSoon()
                        }, waiting ? remotePause() : FETCH_DELAY_MS)
                    }
                    // Wanted URLs only: a fetch landing for a link this note
                    // does not draw redraws nothing.
                    // A backoff that ran out (or the browser back online)
                    // notifies too: fetch what is due again.
                    const unsubscribe = cache().subscribe((url) => {
                        if (!ownLineLinks(view.state.doc).some(({ link }) => previewKey(link.href) === url)) return
                        refresh()
                        fetchSoon()
                    })
                    const unsettle = settingsOf(editor)?.subscribe(() => {
                        refresh()
                        fetchSoon()
                    })
                    // Read the file before the first fetch: what it holds is
                    // drawn without asking the host.
                    void cache().load().then(() => {
                        refresh()
                        fetchSoon()
                    })

                    // ── The pointer resting on a link in the prose ──────────
                    let hoverTimer: ReturnType<typeof setTimeout> | undefined
                    let hovered: HTMLAnchorElement | null = null
                    const delay = host.hoverDelay ?? 500
                    const over = (e: MouseEvent) => {
                        const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
                        if (!a || a === hovered) return
                        if (a.closest('.ezco-mde-link-card') || a.hasAttribute('data-wikilink')) return
                        const href = a.getAttribute('href') ?? ''
                        if (!isWebUrl(href)) return
                        let pos: number
                        try {
                            pos = view.posAtDOM(a, 0)
                        } catch {
                            return
                        }
                        const $pos = view.state.doc.resolve(pos)
                        const own = ownLineLink($pos.parent)
                        // A URL with a card of its own (a player, a preview)
                        // needs no other.
                        if (own && ownLineCard(editor, own.href, $pos.parent)) return
                        const nopreview = own ? own.nopreview : marked(view.state.doc.nodeAt(pos)?.marks ?? $pos.marks())
                        if (!previewsAllowed(editor, 'hover', { nopreview })) return
                        hovered = a
                        clearTimeout(hoverTimer)
                        clearTimeout(leaveTimer)
                        hoverTimer = setTimeout(() => {
                            void cache()
                                .request(href, host.fetch)
                                .then((preview) => {
                                    if (preview && hovered === a && a.isConnected) showFloating(a, href, preview, false)
                                })
                        }, delay)
                    }
                    const out = (e: MouseEvent) => {
                        if (!hovered) return
                        const to = e.relatedTarget as Node | null
                        if (to && hovered.contains(to)) return
                        hovered = null
                        clearTimeout(hoverTimer)
                        leaveSoon()
                    }
                    view.dom.addEventListener('mouseover', over)
                    view.dom.addEventListener('mouseout', out)

                    return {
                        update: (v, prev) => {
                            if (v.state.doc !== prev.doc) fetchSoon()
                            // The floating card goes with its link.
                            if (floating && !floating.anchor.isConnected) hideFloating()
                        },
                        destroy: () => {
                            clearTimeout(fetchTimer)
                            clearTimeout(hoverTimer)
                            clearTimeout(leaveTimer)
                            if (frame) cancelAnimationFrame(frame)
                            unsubscribe()
                            unsettle?.()
                            view.dom.removeEventListener('mouseover', over)
                            view.dom.removeEventListener('mouseout', out)
                            hideFloating()
                        },
                    }
                },
            }),
        ]
    },
})
