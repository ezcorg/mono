// SPDX-License-Identifier: AGPL-3.0-only
import type { DeviceTransport } from '@joinezco/iroh-web'
import type { DeviceKey } from '@joinezco/vault'

import { IROH_NOT_BUILT as NOT_BUILT } from './sharing'

/**
 * The device's iroh endpoint, named by its device key: the seed is the
 * endpoint's secret, so the endpoint id is the same Ed25519 key, and
 * `deviceTransport` writes it the vault's way (what `replicateShare` checks).
 *
 * Loaded only for `?iroh` (`App.tsx`), and the package itself only here, by
 * a dynamic import: its wasm needs a Rust build, which neither the default
 * demo nor the editor's typecheck (the module's types are the demo's own,
 * `iroh-web.d.ts`) may need. Not built (no `dist/`, so the import fails, or
 * a TypeScript-only `dist/`, so the worker fails): `IROH_NOT_BUILT`.
 */
export async function irohFor(device: DeviceKey): Promise<DeviceTransport> {
    let iroh: typeof import('@joinezco/iroh-web')
    try {
        iroh = await import('@joinezco/iroh-web')
    } catch (error) {
        throw new Error(NOT_BUILT, { cause: error })
    }
    const endpoint = await iroh.irohTransport({ secret: device.seed }).catch((error: Error) => {
        throw /The iroh worker failed/.test(error.message) ? new Error(NOT_BUILT, { cause: error }) : error
    })
    const transport = iroh.deviceTransport(endpoint)
    if (transport.identity !== device.id) {
        await transport.close()
        throw new Error('The iroh endpoint is not this device key')
    }
    return transport
}
