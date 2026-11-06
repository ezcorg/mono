// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Decorations inside a fence, drawn by its code block
// ==============================================================================
//
// A fence's node view is a CodeMirror editor with no `contentDOM`, so
// ProseMirror draws nothing inside it: a decoration at a position in the
// fence (a peer's caret, a suggestion) reaches the node view only as its
// `innerDecorations`, and was drawn by no one (docs/agent-2026-10-26/
// m4-files-collab.md). The plugins that make such decorations mark the ones
// meant for code with a spec below; the node view (codeblock.ts) reads its
// inner decorations at creation and on every update, and hands them to
// codeblock's own drawing (`setPeerCarets`, `setCodeSuggestions`), in
// CodeMirror's positions (an inner decoration's are relative to the
// fence's content start, which is CodeMirror's 0).
//
// The plugins make the decorations as they always did; ProseMirror maps
// them over edits and tells the node view when they change. Nothing here
// knows about live mode.

import type { DecorationSource } from '@tiptap/pm/view'
import type { CodeSuggestion, PeerCaret } from '@joinezco/codeblock'

/** On a widget at a peer's caret: who, and their selection's other end
 *  as a distance from the caret (`anchor - head`; 0 or absent: none). */
export interface CodePeerSpec {
    key: string
    name: string
    anchorDelta?: number
    /** Standing in a suggestion's pending words (codeblock's `inSuggestion`). */
    inSuggestion?: { id: string; offset: number }
    /** False: their selection passes through this fence, their caret is
     *  elsewhere (codeblock's `caret: false`). */
    caret?: false
    attributes?: Record<string, string>
}

/** On a widget at a suggestion's end (`to`): what it replaces (the
 *  `length` before the widget) and proposes, and the host's controls. */
export interface CodeSuggestionSpec {
    id: string
    length: number
    insert?: string
    lines?: 'inserted' | 'deleted'
    /** The suggester's own view (codeblock's `CodeSuggestion.own`). */
    own?: boolean
    attributes?: Record<string, string>
    controls?: () => HTMLElement
    /** Kept controls while this stays the same (codeblock's `controlsKey`). */
    controlsKey?: string
    /** What makes it differ from the last drawn (the plugin's key). */
    signature: string
}

/** A transaction's meta: the fence's name (its file) was given in its own
 *  field on this replica, by the person here (codeblock.ts, `syncFileAttrs`):
 *  live mode's writer takes it as consent to make the file (fence-files.ts). */
export const NAMED_HERE = 'ezcoFenceNamedHere'

/** The spec keys the node view looks for. */
export const CODE_PEER = 'codePeer'
export const CODE_SUGGESTION = 'codeSuggestion'

/** What a fence's inner decorations ask its code block to draw, and a
 *  signature to tell whether it changed. */
export function innerDrawings(inner: DecorationSource | null | undefined): { carets: PeerCaret[]; suggestions: CodeSuggestion[]; signature: string } {
    const carets: PeerCaret[] = []
    const suggestions: CodeSuggestion[] = []
    const parts: string[] = []
    inner?.forEachSet((set) => {
        for (const decoration of set.find()) {
            const spec = decoration.spec as Record<string, unknown>
            const peer = spec[CODE_PEER] as CodePeerSpec | undefined
            if (peer) {
                const head = decoration.from
                const anchor = peer.anchorDelta ? head + peer.anchorDelta : undefined
                carets.push({ key: peer.key, name: peer.name, head, anchor, attributes: peer.attributes, inSuggestion: peer.inSuggestion, ...(peer.caret === false ? { caret: false } : {}) })
                parts.push(`p:${peer.key}:${peer.name}:${head}:${anchor ?? ''}:${JSON.stringify(peer.attributes ?? {})}:${JSON.stringify(peer.inSuggestion ?? null)}:${peer.caret ?? ''}`)
            }
            const suggestion = spec[CODE_SUGGESTION] as CodeSuggestionSpec | undefined
            if (suggestion) {
                const to = decoration.from
                suggestions.push({ id: suggestion.id, from: to - suggestion.length, to, insert: suggestion.insert, lines: suggestion.lines, ...(suggestion.own ? { own: true } : {}), attributes: suggestion.attributes, controls: suggestion.controls, controlsKey: suggestion.controlsKey })
                parts.push(`s:${suggestion.signature}:${to}:${suggestion.length}`)
            }
        }
    })
    return { carets, suggestions, signature: parts.sort().join('|') }
}
