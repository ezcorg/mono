// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { Fragment } from '@tiptap/pm/model'
import { trackEditors } from '../../../test/utils'
import { proposedFiles } from './workspace'

/**
 * The files a suggestion proposes (`proposedFiles`): its fences named by a
 * file no fence of the note names. A fence naming the note itself (a
 * self-fence, codeblock.ts) is a window on the note, never a file to make.
 */

const { make } = trackEditors()

describe('The files a suggestion proposes', () => {
    it('leaves out a fence naming the note itself, however it is spelled', () => {
        const { editor } = make('# Plan')
        const { schema } = editor
        const fence = (file: string, text: string) => schema.nodes.ezcodeBlock.create({ file, language: 'markdown' }, schema.text(text))
        const content = Fragment.from([fence('plan.md', 'a body'), fence('./plan.md', 'another'), fence('new.md', '# New')])
        const proposed = proposedFiles({ content } as never, editor.state.doc, new Map(), 'plan.md')
        expect(proposed.map((file) => file.path)).toEqual(['new.md'])
        // In another note, `plan.md` is a file like any.
        expect(proposedFiles({ content } as never, editor.state.doc, new Map(), 'other.md').map((file) => file.path)).toEqual(['plan.md', './plan.md', 'new.md'])
    })
})
