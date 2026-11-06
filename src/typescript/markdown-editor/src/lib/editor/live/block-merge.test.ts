// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import * as A from '@automerge/automerge/slim'
import { initLive } from './sync-plugin'

describe('a block marker updated while text is typed right before it', () => {
    it('keeps the text before the marker', async () => {
        await initLive()
        let base = A.init<any>()
        base = A.change(base, (d: any) => {
            d.text = ''
            A.splitBlock(d, ['text'], 0, { type: 'paragraph', parents: [], attrs: {} })
            A.splice(d, ['text'], 1, 0, 'Bravo ')
            A.splitBlock(d, ['text'], 7, { type: 'paragraph', parents: [], attrs: { checked: false } })
            A.splice(d, ['text'], 8, 0, 'Second')
        })
        let host = A.clone(base, { actor: 'aa'.repeat(16) } as any)
        let peer = A.clone(base, { actor: 'bb'.repeat(16) } as any)
        host = A.change(host, (d: any) => A.splice(d, ['text'], 7, 0, 'aobig'))
        peer = A.change(peer, (d: any) => {
            const h = Reflect.get(d, Symbol.for('_am_meta')).handle
            const text = A.getObjectId(d, 'text')!
            const el = h.getWithType(text, 7)
            expect(el[0]).toBe('map')
            const attrs = h.getWithType(el[1], 'attrs')
            expect(attrs[0]).toBe('map')
            h.put(attrs[1], 'checked', true)
        })
        const merged = A.merge(A.clone(host), peer)
        const spans = A.spans(merged, ['text']).map((s: any) => (s.type === 'text' ? s.value : `[${JSON.stringify(s.value.attrs)}]`))
        expect(spans.join('')).toBe('[{}]Bravo aobig[{"checked":true}]Second')
    })
})
