// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { codeSuggestionsOf, collab, peerCaretsOf, setCodeSuggestions, setPeerCarets } from './collab'

// The seam a host draws other people into the code through: carets and
// selections, and suggestions with the host's controls. Measured in the
// browser: a caret is drawn on the edge of the character it follows.

const views: EditorView[] = []
afterEach(() => {
    for (const view of views) {
        view.destroy()
        view.dom.remove()
    }
    views.length = 0
})

function mount(doc: string): EditorView {
    const parent = document.createElement('div')
    document.body.append(parent)
    const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [collab()] }) })
    views.push(view)
    return view
}

describe('Peer carets', () => {
    it('draws each where it says, at its line and column, on its character’s edge', () => {
        const view = mount('const one = 1\n\tx漢字y')
        // Line 2: after the tab, after the wide characters, at its start.
        for (const column of [0, 1, 2, 4]) {
            view.dispatch({ effects: setPeerCarets.of([{ key: 'carol', name: 'Carol', head: 14 + column }]) })
            const [drawn] = peerCaretsOf(view)
            expect([drawn.line, drawn.column]).toEqual([2, column])
            expect(drawn.rect).not.toBeNull()
            expect(drawn.charX).not.toBeNull()
            // The bar (2px, set 1px left of its box) centred on the edge.
            expect(Math.abs(drawn.rect!.x + drawn.rect!.width / 2 - drawn.charX!)).toBeLessThanOrEqual(1)
        }
        expect(view.dom.querySelector('.cm-peer-caret-name')!.textContent).toBe('Carol')
    })

    it('draws a selection, follows this editor’s edits, and goes when told', () => {
        const view = mount('alpha beta')
        view.dispatch({ effects: setPeerCarets.of([{ key: 'bob', name: 'Bob', head: 10, anchor: 6, attributes: { 'data-author-hue': '2' } }]) })
        expect(view.dom.querySelector('.cm-peer-selection')!.textContent).toBe('beta')
        expect(view.dom.querySelector('.cm-peer-caret')!.getAttribute('data-author-hue')).toBe('2')
        view.dispatch({ changes: { from: 0, insert: 'an ' } })
        expect(peerCaretsOf(view)[0].head).toBe(13)
        view.dispatch({ effects: setPeerCarets.of([]) })
        expect(view.dom.querySelector('.cm-peer-caret, .cm-peer-selection')).toBeNull()
    })
})

describe('Code suggestions', () => {
    it('draws a selection alone with `caret: false` (the person’s caret is elsewhere), and reports no caret for it', () => {
        const view = mount('alpha beta gamma')
        view.dispatch({ effects: setPeerCarets.of([{ key: 'carol', name: 'Carol', head: 0, anchor: 16, caret: false }]) })
        expect(view.dom.querySelector('.cm-peer-selection')!.textContent).toBe('alpha beta gamma')
        expect(view.dom.querySelector('.cm-peer-caret')).toBeNull()
        expect(peerCaretsOf(view)).toEqual([])
    })

    it('strikes what it replaces, draws what it proposes and the host’s controls after it', () => {
        const view = mount('first line')
        let pressed = 0
        const controls = () => {
            const button = document.createElement('button')
            button.className = 'host-accept'
            button.addEventListener('click', () => pressed++)
            return button
        }
        view.dispatch({ effects: setCodeSuggestions.of([{ id: 's1', from: 6, to: 10, insert: 'row', attributes: { 'data-suggestion': 's1' }, controls }]) })
        expect(view.dom.querySelector('.cm-suggestion-del')!.textContent).toBe('line')
        expect(view.dom.querySelector('.cm-suggestion-ins')!.textContent).toBe('row')
        const button = view.dom.querySelector<HTMLButtonElement>('.cm-suggestion-controls .host-accept')!
        button.click()
        expect(pressed).toBe(1)
        // The code itself is untouched: a suggestion is drawn, not applied.
        expect(view.state.doc.toString()).toBe('first line')
        expect(codeSuggestionsOf(view).map((s) => s.id)).toEqual(['s1'])
    })

    it('draws the suggester’s own view: her text tinted in the code, what she took out struck before it, her control after', () => {
        const view = mount('let first = 1 // mine')
        const controls = () => {
            const button = document.createElement('button')
            button.className = 'own-x'
            return button
        }
        // " // mine" (13–21) is hers; she took out "one" where it stood.
        view.dispatch({ effects: setCodeSuggestions.of([{ id: 'own-1', from: 13, to: 21, insert: 'one', own: true, controls }]) })
        expect(view.dom.querySelector('.cm-suggestion-ins')!.textContent).toBe(' // mine')
        const struck = view.dom.querySelector('.cm-suggestion-del')!
        expect(struck.textContent).toBe('one')
        expect(struck.compareDocumentPosition(view.dom.querySelector('.cm-suggestion-ins')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(view.dom.querySelector('.cm-suggestion-controls .own-x')).not.toBeNull()
        // The code itself is unchanged: her text is the code's.
        expect(view.state.doc.toString()).toBe('let first = 1 // mine')
    })

    it('marks every line of a block proposed or removed', () => {
        const view = mount('one\ntwo')
        view.dispatch({ effects: setCodeSuggestions.of([{ id: 'n', from: 0, to: 0, lines: 'inserted' }]) })
        expect(view.dom.querySelectorAll('.cm-suggestion-line-ins').length).toBe(2)
        view.dispatch({ effects: setCodeSuggestions.of([{ id: 'd', from: 0, to: 7, lines: 'deleted' }]) })
        expect(view.dom.querySelectorAll('.cm-suggestion-line-ins').length).toBe(0)
        expect(view.dom.querySelectorAll('.cm-suggestion-line-del').length).toBe(2)
    })
})
