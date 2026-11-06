// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A comment's Markdown shown as the note shows it: a read-only editor of
 * the note's own make (the host's extensions, so the same code blocks over
 * the same files, the same links), so what a card or an embed shows is
 * exactly what the editor would show, a fence inside a fence included.
 * Nothing in it runs: the schema is the sanitizer, and raw HTML is text to
 * the note's parser. Shared by the margin's cards and the embed.
 *
 * A view knows the editor it is shown in (`hostEditor` on its storage), so
 * a link followed inside it opens in the note's editor, not in the view.
 */
import { Editor, Extension, type AnyExtension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { minimalSetup } from '../minimal'
import { el } from '../ui/dom'
import { readKept, writeKept } from '../ui/kept'
import { locateTextFragment } from './fragment'

export interface ReadOnlyView {
    dom: HTMLElement
    editor: Editor
    destroy(): void
}

export interface ReadOnlyOptions {
    /** The extensions to build the view from (the note's setup without its
     *  chrome); a lean set otherwise. */
    extensions?: AnyExtension[]
    /** Classes on the editable, besides `ezco-mde-body`. */
    className?: string
    /** A text fragment (`:~:text=…`) to mark in the text, as the quoted
     *  part of a passage shown with what is around it. */
    highlight?: string | null
}

/** The extensions a view of a note's text is built from when the host
 *  gave none: the syntax, links resolved as the host resolves them. */
export function fallbackExtensions(host: Editor): AnyExtension[] {
    const wikilink = host.extensionManager.extensions.find((e) => e.name === 'wikilink')
    return minimalSetup({
        links: { resolver: wikilink?.options.resolver, open: wikilink?.options.open },
        frontMatter: false,
        footnotes: false,
        callouts: false,
    })
}

/** The quoted part of a passage, marked. */
const highlightOf = (fragment: string) =>
    Extension.create({
        name: 'quotedHighlight',
        addProseMirrorPlugins() {
            return [
                new Plugin({
                    key: new PluginKey('quotedHighlight'),
                    props: {
                        decorations(state) {
                            const found = locateTextFragment(state.doc, fragment, undefined, undefined, true)
                            if (!found) return DecorationSet.empty
                            return DecorationSet.create(state.doc, [Decoration.inline(found.from, found.to, { class: 'ezco-mde-embed-quoted' })])
                        },
                    },
                }),
            ]
        },
    })

/** `markdown`, shown read-only as the note would show it. */
export function renderReadOnly(host: Editor, markdown: string, options: ReadOnlyOptions = {}): ReadOnlyView {
    const dom = el('div', 'ezco-mde-readonly')
    const extensions = [...(options.extensions ?? fallbackExtensions(host))]
    if (options.highlight) extensions.push(highlightOf(options.highlight))
    const editor = new Editor({
        element: dom,
        extensions,
        content: markdown,
        editable: false,
        editorProps: { attributes: { class: `ezco-mde-body ${options.className ?? ''}`.trim() } },
    })
    ;(editor.storage as any).hostEditor = host
    return {
        dom,
        editor,
        destroy() {
            editor.destroy()
            dom.remove()
        },
    }
}

/** `2026-09-13T12:04Z` as the reader's clock shows it; the year when it is
 *  not this one. */
export function when(time: string): string {
    const date = new Date(time)
    if (Number.isNaN(date.getTime())) return time
    const thisYear = date.getFullYear() === new Date().getFullYear()
    return date.toLocaleString(undefined, { year: thisYear ? undefined : 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/**
 * How long ago `time` was, as a byline says it (m5 comments-3, after study
 * 01): `now` under a minute, then `5m`, `1h`, `1d`, `1w` up to four weeks,
 * then the date (`Sep 23`; with the year when it is not this one). The
 * full time is the byline's title (`when`).
 */
export function ago(time: string, now = Date.now()): string {
    const date = new Date(time)
    if (Number.isNaN(date.getTime())) return time
    const minutes = Math.floor((now - date.getTime()) / 60_000)
    // A clock a little ahead of this one's (another device) is "now" too.
    if (minutes < 1) return 'now'
    if (minutes < 60) return `${minutes}m`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h`
    const days = Math.floor(hours / 24)
    if (days < 7) return `${days}d`
    if (days < 28) return `${Math.floor(days / 7)}w`
    const thisYear = date.getFullYear() === new Date(now).getFullYear()
    return date.toLocaleDateString(undefined, { year: thisYear ? undefined : 'numeric', month: 'short', day: 'numeric' })
}

/** A byline's time: `ago` shown, `when` in its title, the instant in `datetime`. */
export function timeElement(time: string, now = Date.now()): HTMLTimeElement {
    const at = el('time', 'ezco-mde-comment-time', ago(time, now))
    at.dateTime = time
    at.title = when(time)
    return at
}

/** The times under `root` brought up to `now`, each in place: a text that
 *  changes has its characters changed, nothing added or taken out (nothing
 *  flashes, and a card is never drawn again for its clock). */
export function refreshTimes(root: ParentNode, now = Date.now()): number {
    let changed = 0
    for (const at of root.querySelectorAll<HTMLTimeElement>('time.ezco-mde-comment-time')) {
        const text = ago(at.dateTime, now)
        const node = at.firstChild
        if (node?.nodeType === Node.TEXT_NODE && node.nodeValue !== text) {
            node.nodeValue = text
            changed++
        }
    }
    return changed
}

/** Who wrote it, as a byline says it: `@alice` when the document's name
 *  signs it with a time, the bare name (a document named by hand) when not. */
export function byline(by: { author: string; time: string }): string {
    return by.time ? `@${by.author}` : by.author
}

// ── Drafts ──────────────────────────────────────────────────────────────────
// What is being written is a draft: kept in this browser (never in the
// note, never seen by anyone else) until it is posted, so a card closed or
// a note reopened does not lose it. Nothing has to be asked for.

const DRAFT_PREFIX = 'ezco-mde-comment-draft:'

export const draftKey = (note: string | null, thread: string, path: string) => `${DRAFT_PREFIX}${note ?? ''}:${thread}:${path}`

export function readDraft(key: string): string | null {
    return readKept(key)
}

export function writeDraft(key: string, markdown: string): void {
    writeKept(key, markdown.trim() ? markdown : null)
}

export function clearDraft(key: string): void {
    writeKept(key, null)
}
