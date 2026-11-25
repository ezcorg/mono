// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { denied, isLoopbackWs, pageLink } from './page'

describe('A page’s route', () => {
    it('connects to this computer only', async () => {
        for (const local of ['ws://127.0.0.1:7777', 'ws://localhost:7777', 'ws://[::1]:7777']) expect(isLoopbackWs(local)).toBe(true)
        // Another machine, another scheme, a name that only looks local,
        // credentials in the address, and no address at all.
        for (const other of ['ws://example.com:7777', 'wss://127.0.0.1:7777', 'http://127.0.0.1:7777', 'ws://127.0.0.1.example.com:7777', 'ws://127.0.0.1@example.com:7777', 'ws://192.168.1.10:7777', '']) {
            expect(isLoopbackWs(other), other).toBe(false)
        }
        // Refused before any socket is opened: the probe says why, and a
        // connect would throw.
        const link = pageLink({ ws: 'ws://example.com:7777', asker: 'http://localhost:5173' })
        expect(await link.probe()).toMatchObject({ there: false, untrusted: true })
        await expect(link.connect()).rejects.toMatchObject({ outcome: 'refused' })
    })

    it('tells a person who said no from a page the daemon has not met, and a daemon that cannot from both', () => {
        const who = 'http://localhost:5173'
        expect(denied('files', { tag: 'user-rejected' }, who)).toMatchObject({ outcome: 'refused', message: `icanhaz refused the files for ${who}: it was declined at the tray` })
        const stranger = denied('files', { tag: 'not-authorized' }, who)
        expect(stranger.outcome).toBe('refused')
        expect(stranger.message).toContain(`under Hosts, approve ${who}`)
        // What the approval is worth is said where it is asked for.
        expect(stranger.message).toContain('any program on this computer that claims it')
        expect(denied('model', { tag: 'no-provider' }, who).outcome).toBe('lacking')
        expect(denied('terminal', { tag: 'unsupported', val: 'no jailed shell here' }, who)).toMatchObject({ outcome: 'lacking', message: 'this icanhaz cannot give a terminal: no jailed shell here' })
        expect(denied('files', { tag: 'revoked' }, who).outcome).toBe('refused')
    })
})
