// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { MarkdownEditor } from '../index'
import { getMarkdownContent, trackEditors } from '../../../test/utils'
import { formatSpanAttributes, parseSpanAttributes } from './span'

const { make: open } = trackEditors()

describe('A bracketed span’s attributes', () => {
    it('are read and written as Pandoc writes them', () => {
        expect(parseSpanAttributes('#c-1 .a .b key=v quoted="two words"')).toEqual({ id: 'c-1', classes: 'a b', attributes: { key: 'v', quoted: 'two words' } })
        expect(parseSpanAttributes('')).toBeNull()
        expect(parseSpanAttributes('#a #b')).toBeNull()
        expect(parseSpanAttributes('not attributes')).toBeNull()
        expect(formatSpanAttributes({ id: 'c-1', classes: 'a b', attributes: { key: 'v', quoted: 'two words' } })).toBe('{#c-1 .a .b key=v quoted="two words"}')
    })
})

describe('Bracketed spans', () => {
    it('round-trip with their attributes, and leave what is not one alone', () => {
        const md = 'The [quick]{.adjective} fox, [a *b*]{#x .y key="v w" k2=v} and [a link](url).'
        const spans = (editor: MarkdownEditor) => {
            const out: Record<string, unknown>[] = []
            editor.state.doc.descendants((node) => {
                for (const m of node.marks) if (m.type.name === 'span') out.push({ id: m.attrs.id, classes: m.attrs.classes, attributes: m.attrs.attributes })
            })
            return out
        }
        const { editor } = open(md)
        expect(getMarkdownContent(editor)).toBe(md)
        expect(spans(editor)).toEqual([
            { id: null, classes: 'adjective', attributes: {} },
            { id: 'x', classes: 'y', attributes: { key: 'v w', k2: 'v' } },
            { id: 'x', classes: 'y', attributes: { key: 'v w', k2: 'v' } },
        ])
        // Braces with no attribute in them make no span.
        expect(spans(open('[not one]{} here').editor)).toEqual([])
    })

    it('writes attributes as they were written, until they change', () => {
        // Another order, other quoting: kept.
        const md = 'A [word]{.note #n1 key="v"} here.'
        const { editor } = open(md)
        expect(getMarkdownContent(editor)).toBe(md)
        // Changed (a class added): written in canonical form.
        let at = -1
        editor.state.doc.descendants((node, pos) => {
            if (at < 0 && node.isText && node.text === 'word') at = pos
        })
        const mark = editor.state.doc.nodeAt(at)!.marks.find((m) => m.type.name === 'span')!
        editor.view.dispatch(
            editor.state.tr
                .removeMark(at, at + 4, mark)
                .addMark(at, at + 4, mark.type.create({ ...mark.attrs, classes: 'note big' })),
        )
        expect(getMarkdownContent(editor)).toBe('A [word]{#n1 .note .big key=v} here.')
    })
})

