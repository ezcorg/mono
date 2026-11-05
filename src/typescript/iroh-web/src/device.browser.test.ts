// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `deviceTransport` without a relay: the key's two spellings, and how a
 * bare device key is turned into an address (a fake iroh transport records
 * what it was asked to connect to). The relay suite (`iroh.browser.test.ts`)
 * has it over the network.
 */
import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'
import { bytesToHex } from '@noble/hashes/utils'
import type { Connection } from '@joinezco/storage'
import { deviceTransport, endpointOfKey, keyOfEndpoint, type IrohTransport } from './index.js'

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** An iroh transport that answers only the addresses in `answers`. */
function fakeIroh(hex: string, relay: string, answers: Set<string>, asked: string[]): IrohTransport {
    const connection = (remote: string, channel: string): Connection => ({ remote, channel, postMessage() {}, addEventListener() {}, removeEventListener() {} })
    return {
        identity: hex,
        address: `iroh:${hex};relay=${relay}`,
        secret: new Uint8Array(32),
        onlineMs: 0,
        async connect(address, channel = '') {
            asked.push(address)
            if (!answers.has(address)) throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
            return connection(address.slice('iroh:'.length).split(';')[0], channel)
        },
        accept: async function* () {
            yield connection(hex, '')
        },
        close: async () => {},
    }
}

describe('deviceTransport', () => {
    const secret = new Uint8Array(32).map((_, i) => i + 1)
    const hex = bytesToHex(ed25519.getPublicKey(secret))
    const key = base64url(ed25519.getPublicKey(secret))

    it('writes the endpoint id as the device key, and back', () => {
        expect(keyOfEndpoint(hex)).toBe(key)
        expect(endpointOfKey(key)).toBe(hex)
    })

    it('names itself and the other end by device key', async () => {
        const asked: string[] = []
        const transport = deviceTransport(fakeIroh(hex, 'https://relay.one/', new Set([`iroh:${hex};relay=https://relay.two/`]), asked))
        expect(transport.identity).toBe(key)
        expect(transport.address).toBe(`iroh:${hex};relay=https://relay.one/`)
        const connection = await transport.connect(`iroh:${hex};relay=https://relay.two/`, 'share')
        expect(connection.remote).toBe(key)
        expect(connection.channel).toBe('share')
        for await (const accepted of transport.accept()) {
            expect(accepted.remote).toBe(key)
            break
        }
    })

    it('reaches a bare key by the relay it was last seen at, else the key alone, else its own relay', async () => {
        const other = bytesToHex(ed25519.getPublicKey(new Uint8Array(32).fill(9)))
        const otherKey = keyOfEndpoint(other)
        const asked: string[] = []
        const answers = new Set([`iroh:${other};relay=https://relay.one/`])
        const transport = deviceTransport(fakeIroh(hex, 'https://relay.one/', answers, asked))
        // Never seen: the key alone fails, the own relay answers.
        expect((await transport.connect(otherKey)).remote).toBe(otherKey)
        expect(asked).toEqual([`iroh:${other}`, `iroh:${other};relay=https://relay.one/`])
        // Seen at another relay: that one first.
        answers.add(`iroh:${other};relay=https://relay.two/`)
        transport.learn(`iroh:${other};relay=https://relay.two/`)
        asked.length = 0
        await transport.connect(otherKey)
        expect(asked).toEqual([`iroh:${other};relay=https://relay.two/`])
        // Nobody answers anywhere: refused.
        await expect(transport.connect(keyOfEndpoint(hex.replace(/^../, '00')))).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    })
})
