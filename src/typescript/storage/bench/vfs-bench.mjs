#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The storage benchmark: the maintainer's shape (Mozilla bug 2072928:
// 2,000 files of 4 KiB, each created, written, closed, then deleted) in a
// dedicated worker of each browser, raw and through each backend, printing
// the cost per file.
//
//   pnpm build && node bench/vfs-bench.mjs [--browser chromium|firefox|both]
//       [--files 2000] [--size 4096] [--opfs-files 200] [--case <substring>]
//
// Each browser runs in a fresh persistent profile under `tmp/` (this
// package's, on the same disk as the checkout), so Firefox's OPFS and
// IndexedDB pay the disk's real fsyncs; a profile on tmpfs measures
// something else (the harness note: 182 s against 1.5 s for the demo's
// first open). `--opfs-files` caps the OPFS cases, which in Firefox on a
// slow disk cost a third of a second a file (2,000 would take ten minutes);
// the cost is per file, so the cap changes the total, not the per-file number.
// Chromium runs every case at `--files`.
// CHROMIUM_BIN / FIREFOX_BIN name the browsers to run (else Playwright's).
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox } from 'playwright'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`)
    return i < 0 ? fallback : process.argv[i + 1]
}
const files = Number(arg('files', 2000))
const size = Number(arg('size', 4096))
const opfsFiles = Number(arg('opfs-files', 200))
const only = arg('case', null)
const which = arg('browser', 'both')
const browsers = which === 'both' ? ['chromium', 'firefox'] : [which]
const ALL_CASES = [
    'opfs raw (sync handle)',
    'idb raw (a transaction a file)',
    'idb raw (one transaction)',
    'opfs vfs (a file at a time)',
    'opfs vfs (batch)',
    'indexeddb vfs (a file at a time)',
    'indexeddb vfs (batch)',
]

// ==============================================================================
// A static server for the built package and the bench page (loopback only)
// ==============================================================================

const types = { '.js': 'text/javascript', '.html': 'text/html', '.map': 'application/json' }
const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const file = path.normalize(path.join(root, url.pathname))
    const allowed = file.startsWith(path.join(root, 'dist') + path.sep) || file.startsWith(path.join(root, 'bench') + path.sep)
    if (!allowed || !fs.existsSync(file)) {
        res.writeHead(404).end()
        return
    }
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' })
    fs.createReadStream(file).pipe(res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

// ==============================================================================
// Each browser, a fresh profile on disk
// ==============================================================================

const executables = { chromium: process.env.CHROMIUM_BIN, firefox: process.env.FIREFOX_BIN }
const report = []
for (const name of browsers) {
    const profile = path.join(root, 'tmp', `bench-profile-${name}`)
    fs.rmSync(profile, { recursive: true, force: true })
    fs.mkdirSync(profile, { recursive: true })
    const type = name === 'chromium' ? chromium : firefox
    const context = await type.launchPersistentContext(profile, {
        headless: true,
        ...(executables[name] ? { executablePath: executables[name] } : {}),
    })
    try {
        const page = context.pages()[0] ?? (await context.newPage())
        page.on('console', (m) => {
            if (m.text().startsWith('progress ')) console.error(`[${name}] ${m.text().slice(9)}`)
        })
        await page.goto(`${origin}/bench/index.html`)
        await page.waitForFunction(() => typeof window.bench === 'function')
        const version = context.browser()?.version() ?? (await page.evaluate(() => navigator.userAgent))
        // Only Firefox's OPFS needs the cap.
        const cap = name === 'firefox' ? opfsFiles : files
        const limits = {
            'opfs raw (sync handle)': cap,
            'opfs vfs (a file at a time)': cap,
            'opfs vfs (batch)': cap,
        }
        const results = await page.evaluate((params) => window.bench(params), {
            files,
            size,
            limits,
            cases: only ? ALL_CASES.filter((c) => c.includes(only)) : ALL_CASES,
        })
        report.push({ browser: name, version, profile, results })
    } finally {
        await context.close()
    }
}
server.close()

// ==============================================================================
// The table
// ==============================================================================

console.log(`\n${files} files of ${size} bytes (Firefox's OPFS cases capped at ${opfsFiles}); ms per file\n`)
console.log(['browser', 'case', 'files', 'write', 'read', 'delete', 'total s'].join('\t'))
for (const { browser, results } of report) {
    for (const r of results) {
        const cells = r.error ? [`error: ${r.error}`] : r.skipped ? [`skipped: ${r.skipped}`] : [r.write ?? '', r.read ?? '', r.remove ?? '', ((r.totalMs ?? 0) / 1000).toFixed(1)]
        console.log([browser, r.name, r.files, ...cells].join('\t'))
    }
}
fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
fs.writeFileSync(path.join(root, 'tmp', 'bench.json'), JSON.stringify(report, null, 2))
