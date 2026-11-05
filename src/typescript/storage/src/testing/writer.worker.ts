// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A worker for the browser tests: given a port to a vault, it writes one
 * file over and over with bytes of its own (`fill`), reading it between
 * writes, and reports how many reads were torn (not one writer's whole
 * bytes), which no store may ever show.
 */
import { remoteVfs } from '../remote.js'

self.onmessage = async (event: MessageEvent) => {
    const { port, path, fill, size, rounds } = event.data as { port: MessagePort; path: string; fill: number; size: number; rounds: number }
    const fs = remoteVfs(port)
    let torn = 0
    let reads = 0
    for (let i = 0; i < rounds; i++) {
        await fs.writeBytes(path, new Uint8Array(size).fill(fill))
        const back = await fs.readBytes(path)
        reads++
        if (back.byteLength !== size || new Set(back).size !== 1) torn++
    }
    fs.close()
    ;(self as unknown as Worker).postMessage({ torn, reads })
}
