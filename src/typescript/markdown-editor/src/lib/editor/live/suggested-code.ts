// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// A suggested fence, drawn as the code window it would be
// ==============================================================================
//
// A suggestion that adds blocks is drawn as widgets of those blocks
// (workspace.ts, `shapeOf`): a widget runs no node view, so a suggested
// fence used to be a card of its own making (a name row over a `<pre>`),
// unlike every fence of the note, and two suggested fences side by side
// were two cards, never one window with tabs (m4-files-collab.md). Here a
// run of suggested fences is one window built by codeblock itself: a
// read-only, `detached` CodeMirror per fence (its toolbar naming the file,
// its language highlighted, the note's window chrome through `data-fence`),
// the run's fences as its tabs (a press shows that fence's code, as the
// note's own tabs do), every line marked proposed
// (`CodeSuggestion.lines: 'inserted'`), and the host's ✓/× after the code
// through codeblock's `controls`.
//
// The suggester's caret inside such a fence is a codeblock peer caret of
// that window (`showHeldCaret`): presence knows the suggestion and how many
// of its characters stand before the caret; the window knows which fence
// holds that character.

import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { basicSetup, codeblock, getFileIcon, refreshTabsEffect, setCodeSuggestions, setPeerCarets, type PeerCaret } from '@joinezco/codeblock'
import { persistenceOf } from '../extensions/filesystem'
import { DEFAULT_CODE_FONT_PX, isDarkMode } from '../extensions/codeblock'

/** One suggested window as built: its fences' views, where each fence's
 *  text starts among the suggestion's characters, and the suggestion it
 *  shows now (its tip moves as the suggester types on). */
interface SuggestedWindow {
    tip: string
    views: EditorView[]
    /** Characters of the suggestion before each fence's text. */
    starts: number[]
    /** Brought up to date with the suggestion as it is now. */
    update(args: WindowArgs): void
}

/** What a window shows: the suggestion, its fences, where their text
 *  starts, the controls' maker and the attributes of its marks. */
export interface WindowArgs {
    tip: string
    fences: PMNode[]
    starts: number[]
    controls: ((fence: PMNode) => HTMLElement | null) | null
    attributes: Record<string, string>
}

/** The windows drawn now in each editor, by the key their widget is kept
 *  by (one window per suggested run, kept while the suggester types on:
 *  nothing flashes). Per editor: two editors of a page (`?peer`, an
 *  embedded note) draw suggestions of their own. */
const windowsOf = new WeakMap<Editor, Map<string, SuggestedWindow>>()
const windowsIn = (editor: Editor) => {
    if (!windowsOf.has(editor)) windowsOf.set(editor, new Map())
    return windowsOf.get(editor)!
}

/** Carets standing in a suggestion's inserted text, per editor: the
 *  suggestion, the characters before the caret (negative: at the start of
 *  the block whose text starts after that many, `offsetInGroup`), who. */
type Held = { tip: string; offset: number; caret: Omit<PeerCaret, 'head' | 'anchor'> }
const heldOf = new WeakMap<Editor, Map<string, Held>>()
const heldIn = (editor: Editor) => {
    if (!heldOf.has(editor)) heldOf.set(editor, new Map())
    return heldOf.get(editor)!
}

/** Which fence of `window` holds the caret after `offset` characters of
 *  the suggestion (`offsetInGroup`: negative, at the start of the block
 *  whose text starts after `-offset - 1`), and where in it; null when none
 *  does (the caret is in a paragraph of the suggestion). A caret typing on
 *  at a fence's end stays in that fence (the next one starting there). */
function placeIn(window: { starts: number[]; lengths: number[] }, offset: number): { index: number; head: number } | null {
    const chars = offset < 0 ? -offset - 1 : offset
    const ends = window.lengths.map((length, i) => window.starts[i] + length)
    if (offset < 0) {
        const index = window.starts.findIndex((start) => start === chars)
        return index < 0 ? null : { index, head: 0 }
    }
    let index = window.starts.findIndex((start, i) => chars > start && chars <= ends[i])
    if (index < 0) index = window.starts.findIndex((start) => start === chars)
    return index < 0 ? null : { index, head: chars - window.starts[index] }
}

/** Draw (or take away) the carets held in `tip`'s windows. */
function drawHeld(editor: Editor, tip: string): void {
    for (const window of windowsIn(editor).values()) {
        if (window.tip !== tip) continue
        const carets: PeerCaret[][] = window.views.map(() => [])
        for (const { tip: at, offset, caret } of heldIn(editor).values()) {
            if (at !== tip) continue
            const place = placeIn({ starts: window.starts, lengths: window.views.map((view) => view.state.doc.length) }, offset)
            if (place) carets[place.index].push({ ...caret, head: place.head })
        }
        window.views.forEach((view, i) => view.dispatch({ effects: setPeerCarets.of(carets[i]) }))
    }
}

/** A caret of `key` now stands in suggestion `tip`, after `offset` of its
 *  characters (null: in no suggested window), drawn there. */
export function showHeldCaret(editor: Editor, key: string, place: Held | null): void {
    const held = heldIn(editor)
    const was = held.get(key)
    if (place) held.set(key, place)
    else held.delete(key)
    if (was && was.tip !== place?.tip) drawHeld(editor, was.tip)
    if (place) drawHeld(editor, place.tip)
}

/** Bring the kept window `key` up to date (the suggestion grew: its new
 *  text, tip and marks), if it is drawn; whether it is. */
export function updateSuggestedWindow(editor: Editor, key: string, args: WindowArgs): boolean {
    const window = windowsIn(editor).get(key)
    if (!window) return false
    window.update(args)
    return true
}

/** What a fence is called on its tab: its file, its language, or `text`. */
const labelOf = (node: PMNode) => (node.attrs.file as string | null) || (node.attrs.language as string | null) || 'text'

/**
 * The window kept as `key` for a run of suggested fences (`args`). Its
 * controls make the ✓/× (and a proposed file's tag) for the fence shown;
 * null without an editor filesystem to open the blocks on (the card then).
 * Kept while the suggester types on: `updateSuggestedWindow` brings it the
 * new text (as a change, so CodeMirror redraws the lines that changed) and
 * marks; the controls stay the elements drawn (codeblock's `controlsKey`).
 */
export function suggestedWindow(editor: Editor, key: string, first: WindowArgs): { dom: HTMLElement; destroy: () => void } | null {
    const fs = persistenceOf(editor)?.options.fs
    if (!fs) return null
    let args = first
    const dom = document.createElement('div')
    dom.className = 'ezco-mde-suggestion-window ezco-mde-suggestion-ins is-block'
    dom.contentEditable = 'false'
    for (const [name, value] of Object.entries(args.attributes)) dom.setAttribute(name, value)
    // Shown first: the fence a suggester's caret stands in (the one being
    // typed), else the first. Kept after: the owner's choice of tab stays.
    const lengths = args.fences.map((node) => node.textContent.length)
    const typedIn = [...heldIn(editor).values()].filter((h) => h.tip === args.tip).map((h) => placeIn({ starts: args.starts, lengths }, h.offset)).find((place) => place)
    let shown = typedIn?.index ?? 0
    // Until the owner presses a tab, the window follows the fence being
    // typed in (a new fence added to the run is where the caret is).
    let chosen = false
    const views: EditorView[] = []
    /** Every line proposed; the controls after the code of the fence shown. */
    const marks = (i: number) => setCodeSuggestions.of([{
        id: key,
        from: 0,
        to: 0,
        lines: 'inserted',
        attributes: args.attributes,
        controls: args.controls && i === shown ? () => args.controls!(args.fences[i]) ?? document.createElement('span') : undefined,
        controlsKey: `${key}:${i}`,
    }])
    const parts: HTMLElement[] = []
    const show = (index: number) => {
        shown = index
        parts.forEach((part, i) => (part.hidden = i !== shown))
        // Every fence's tabs again (the shown one is its field), and the
        // controls on the shown one only (one pair to press, never one in
        // a hidden tab).
        views.forEach((view, i) => view.dispatch({ effects: [refreshTabsEffect.of(null), marks(i)] }))
    }
    const tabs = () => args.fences.map((node, i) => {
        const icon = getFileIcon((node.attrs.file as string | null) || (node.attrs.language ? `file.${node.attrs.language}` : 'file'))
        return { id: String(i), label: labelOf(node), icon: icon.glyph, iconColor: icon.color, active: i === shown }
    })
    args.fences.forEach((node, i) => {
        const part = document.createElement('div')
        part.className = 'ezco-mde-suggestion-fence'
        if (node.attrs.file) part.dataset.file = node.attrs.file
        part.hidden = i !== shown
        const view = new EditorView({
            parent: part,
            state: EditorState.create({
                doc: node.textContent,
                extensions: [
                    basicSetup,
                    EditorState.readOnly.of(true),
                    EditorView.editable.of(false),
                    codeblock({
                        content: node.textContent,
                        fs: fs as never,
                        language: node.attrs.language || undefined,
                        blankLabel: 'text',
                        // A name only: nothing read, nothing written (the
                        // suggestion is not the note's yet).
                        filepath: (node.attrs.file as string | null) ?? undefined,
                        detached: true,
                        create: false,
                        mayNameFiles: () => false,
                        tabs: args.fences.length > 1 ? tabs : undefined,
                        activateTab: (id: string) => {
                            chosen = true
                            show(Number(id))
                        },
                        // TODO: follow the editor's theme switch (read once here).
                        dark: isDarkMode(editor.view.dom),
                        settings: { fontSize: DEFAULT_CODE_FONT_PX, lineWrap: true },
                    }),
                ],
            }),
        })
        // The note's window chrome (styles.ts keys off it).
        view.dom.setAttribute('data-fence', '')
        view.dispatch({ effects: marks(i) })
        views.push(view)
        parts.push(part)
        dom.append(part)
    })
    const window: SuggestedWindow = {
        tip: args.tip,
        views,
        starts: args.starts,
        update(next) {
            args = next
            window.tip = next.tip
            window.starts = next.starts
            for (const [name, value] of Object.entries(next.attributes)) dom.setAttribute(name, value)
            next.fences.forEach((node, i) => {
                const view = views[i]
                if (!view) return
                // The text as a change of what differs (the suggester's new
                // words), so only those lines are drawn again.
                const now = view.state.doc.toString()
                const text = node.textContent
                let from = 0
                while (from < now.length && from < text.length && now.charCodeAt(from) === text.charCodeAt(from)) from++
                let endNow = now.length
                let endText = text.length
                while (endNow > from && endText > from && now.charCodeAt(endNow - 1) === text.charCodeAt(endText - 1)) {
                    endNow--
                    endText--
                }
                const changes = now === text ? undefined : { from, to: endNow, insert: text.slice(from, endText) }
                view.dispatch({ changes, effects: marks(i) })
            })
            if (!chosen) {
                const lengths = next.fences.map((node) => node.textContent.length)
                const typed = [...heldIn(editor).values()].filter((h) => h.tip === next.tip).map((h) => placeIn({ starts: next.starts, lengths }, h.offset)).find((place) => place)
                if (typed && typed.index !== shown) show(typed.index)
            }
            drawHeld(editor, next.tip)
        },
    }
    windowsIn(editor).set(key, window)
    // Carets already standing in it.
    queueMicrotask(() => drawHeld(editor, window.tip))
    return {
        dom,
        destroy: () => {
            if (windowsIn(editor).get(key) === window) windowsIn(editor).delete(key)
            for (const view of views) view.destroy()
        },
    }
}
