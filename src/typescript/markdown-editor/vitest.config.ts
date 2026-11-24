// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import path from 'path'

/** Press at the first point, move through the others (a few steps each),
 *  release: a stroke by the browser's own mouse, in the test frame's
 *  client coordinates (the frame's offset and scale in the page taken
 *  into account). */
async function pointerStroke(ctx: any, points: [number, number][]): Promise<void> {
    const frame = await ctx.frame()
    const element = await frame.frameElement()
    const box = await element.boundingBox()
    const width: number = await frame.evaluate(() => window.innerWidth)
    const scale = box && width ? box.width / width : 1
    const at = ([x, y]: [number, number]): [number, number] => [(box?.x ?? 0) + x * scale, (box?.y ?? 0) + y * scale]
    // Files run side by side are frames of one page, which may overlap:
    // this one is raised over the others for the stroke, so the mouse
    // reaches it.
    const was = await element.evaluate((el: HTMLElement) => {
        const before = el.style.cssText
        el.style.position = el.style.position || 'relative'
        el.style.zIndex = '2147483647'
        return before
    })
    try {
        const [first, ...rest] = points
        await ctx.page.mouse.move(...at(first))
        await ctx.page.mouse.down()
        for (const point of rest) await ctx.page.mouse.move(...at(point), { steps: 4 })
        await ctx.page.mouse.up()
    } finally {
        await element.evaluate((el: HTMLElement, before: string) => { el.style.cssText = before }, was)
    }
}

/** The same stroke left held at its last point (a drag under way: a key
 *  pressed during it, a look at what is drawn), until `pointerRelease`. */
async function pointerHold(ctx: any, points: [number, number][]): Promise<void> {
    const frame = await ctx.frame()
    const element = await frame.frameElement()
    const box = await element.boundingBox()
    const width: number = await frame.evaluate(() => window.innerWidth)
    const scale = box && width ? box.width / width : 1
    const at = ([x, y]: [number, number]): [number, number] => [(box?.x ?? 0) + x * scale, (box?.y ?? 0) + y * scale]
    // Raised over the frames run beside it until the release (the style
    // before is kept on the element for `pointerRelease` to put back).
    await element.evaluate((el: HTMLElement) => {
        el.dataset.heldStyle = el.style.cssText
        el.style.position = el.style.position || 'relative'
        el.style.zIndex = '2147483647'
    })
    const [first, ...rest] = points
    await ctx.page.mouse.move(...at(first))
    await ctx.page.mouse.down()
    for (const point of rest) await ctx.page.mouse.move(...at(point), { steps: 4 })
}

/** Release the mouse `pointerHold` left pressed. */
async function pointerRelease(ctx: any): Promise<void> {
    const frame = await ctx.frame()
    const element = await frame.frameElement()
    await ctx.page.mouse.up()
    await element.evaluate((el: HTMLElement) => {
        if (el.dataset.heldStyle === undefined) return
        el.style.cssText = el.dataset.heldStyle
        delete el.dataset.heldStyle
    })
}

export default defineConfig({
    // `BAKEOFF_MEASURE=1` runs the live-mode bake-off's measurements
    // (src/lib/editor/live/bakeoff-measure.test.ts), skipped otherwise.
    // `A5_SHOTS=1` takes the live mode's screenshots for the review
    // (src/lib/editor/live/shots.test.ts), skipped otherwise.
    // `STORAGE_BACKEND=opfs|indexeddb` forces the browser store of the
    // tests' vault (`createMockFS`), whatever the engine's default.
    define: {
        __BAKEOFF_MEASURE__: JSON.stringify(process.env.BAKEOFF_MEASURE === '1'),
        __A5_SHOTS__: JSON.stringify(process.env.A5_SHOTS === '1'),
        __STORAGE_BACKEND__: JSON.stringify(process.env.STORAGE_BACKEND ?? ''),
    },
    test: {
        // Enable browser testing
        browser: {
            enabled: true,
            // `CHROMIUM_BIN` names a Chromium to run instead of Playwright's own
            // download (a host whose libraries the download cannot load); unset, as
            // in CI, nothing changes.
            provider: playwright(process.env.CHROMIUM_BIN ? { launchOptions: { executablePath: process.env.CHROMIUM_BIN } } : {}),
            headless: true,
            // Real pointer input, as Playwright's mouse gives it (a doodle's
            // strokes, doodle.test.ts): `pointerStroke(points)` presses at
            // the first point, moves through the rest and releases; points
            // are the test frame's client coordinates.
            // `pointerHold(points)` leaves the button down at the last
            // point (a drag under way) until `pointerRelease()`.
            commands: { pointerStroke, pointerHold, pointerRelease },
            instances: [
                {
                    browser: 'chromium',
                    viewport: {
                        width: 1280,
                        height: 720,
                    },
                },
            ],
        },
        // Test environment setup
        environment: 'happy-dom',
        setupFiles: ['./src/test/utils/setup.ts'],
        // Test file patterns
        include: [
            'src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
            'tests/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'
        ],
        // Global test configuration
        globals: true,
        // Coverage configuration
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json', 'html'],
            exclude: [
                'node_modules/',
                'src/test/',
                '**/*.d.ts',
                '**/*.config.*',
                'dist/',
                'coverage/',
            ],
        },
        // Test timeout
        testTimeout: 10000,
        // Hook timeout
        hookTimeout: 10000,
    },
    // Resolve configuration for tests
    resolve: {
        // One CodeMirror: the fork's own node_modules hold copies of these,
        // and an extension made by another copy of @codemirror/state is not
        // recognised by the editor's.
        dedupe: ['@codemirror/state', '@codemirror/view', '@codemirror/language', '@codemirror/lint', '@codemirror/autocomplete', '@lezer/common', '@lezer/highlight'],
        alias: [
            // Loro's default (bundler) build imports its `.wasm` as an ES
            // module, which Vite does not do without `vite-plugin-wasm`; the
            // base64 build inlines the same wasm and instantiates it itself.
            // Only the live-mode bake-off (`src/lib/editor/live`) loads Loro,
            // and `loro-prosemirror` must see the same module (it checks
            // `instanceof LoroMap`), hence an alias rather than an import.
            { find: /^loro-crdt$/, replacement: path.resolve(__dirname, './node_modules/loro-crdt/base64/index.js') },
            { find: '@', replacement: path.resolve(__dirname, './src') },
            { find: '@/lib', replacement: path.resolve(__dirname, './src/lib') },
            // The emoji picker lazy-loads the ~550KB `emojibase-data` dataset via a
            // dynamic import. In Vite's browser-test mode, discovering that
            // node_modules dep while crawling the test files mid-run triggers a
            // re-optimize + page reload that aborts other concurrently-loading test
            // files (passes warm, fails cold — i.e. flaky in CI). Redirect it to a
            // small local fixture: a local file is never an "optimized dep", so
            // there's nothing to re-bundle, and the heavy dataset stays out of the
            // test graph. The fixture mirrors the real shape so the picker still works.
            { find: 'emojibase-data/en/compact.json', replacement: path.resolve(__dirname, './src/test/fixtures/emoji-stub.json') },
        ],
    },
    // @joinezco/codeblock is a workspace link — exclude it from optimization so
    // Vite serves its source directly. Its transitive deps must be listed with
    // the "package > dep" syntax so Vite can resolve them through the excluded package.
    optimizeDeps: {
        exclude: ['@joinezco/codeblock', '@joinezco/storage', '@joinezco/vault', '@joinezco/config'],
        include: [
            '@joinezco/config > yaml',
            '@joinezco/config > zod',
            // The settings file's schema support (the fork, a workspace
            // package: pre-bundled only because it is named here), loaded
            // when one is opened.
            '@joinezco/codemirror-json-schema',
            '@joinezco/codemirror-json-schema/yaml',
            '@joinezco/codeblock > @codemirror/autocomplete',
            '@joinezco/codeblock > @codemirror/commands',
            '@joinezco/codeblock > @codemirror/lang-cpp',
            '@joinezco/codeblock > @codemirror/lang-css',
            '@joinezco/codeblock > @codemirror/lang-html',
            '@joinezco/codeblock > @codemirror/lang-java',
            '@joinezco/codeblock > @codemirror/lang-javascript',
            '@joinezco/codeblock > @codemirror/lang-less',
            '@joinezco/codeblock > @codemirror/lang-markdown',
            '@joinezco/codeblock > @codemirror/lang-php',
            '@joinezco/codeblock > @codemirror/lang-python',
            '@joinezco/codeblock > @codemirror/lang-rust',
            '@joinezco/codeblock > @codemirror/lang-sass',
            '@joinezco/codeblock > @codemirror/lang-sql',
            '@joinezco/codeblock > @codemirror/lang-xml',
            '@joinezco/codeblock > @codemirror/lang-yaml',
            '@joinezco/codeblock > @codemirror/language',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/clike',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/cmake',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/dockerfile',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/go',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/haskell',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/lua',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/perl',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/properties',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/ruby',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/shell',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/swift',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/toml',
            '@joinezco/codeblock > @codemirror/legacy-modes/mode/vb',
            '@joinezco/codeblock > @codemirror/lint',
            '@joinezco/codeblock > @codemirror/search',
            '@joinezco/codeblock > @lezer/highlight',
            '@joinezco/codeblock > @m234/nerd-fonts/fs',
            '@joinezco/codeblock > @volar/language-service',
            // The TypeScript language server a code block starts in its worker:
            // listed so the first file to open one does not trigger a
            // re-optimize and reload mid-run.
            '@joinezco/codeblock > @volar/language-server/browser',
            '@joinezco/codeblock > volar-service-typescript',
            '@joinezco/codeblock > vscode-languageserver/browser',
            '@joinezco/codeblock > typescript',
            '@joinezco/codeblock > comlink',
            '@joinezco/codeblock > lodash',
            '@joinezco/vault > markdown-it',
            '@joinezco/vault > minisearch',
            '@joinezco/vault > @noble/curves/ed25519',
            '@joinezco/vault > @noble/hashes/blake3',
            '@joinezco/vault > @noble/hashes/utils',
            '@joinezco/storage > @noble/hashes/blake3',
            '@joinezco/storage > @noble/hashes/utils',
            '@joinezco/codeblock > path-browserify',
            '@joinezco/codeblock > @marimo-team/codemirror-ai',
            '@joinezco/codeblock > vscode-languageserver-protocol',
            '@joinezco/codeblock > @codemirror/lsp-client > marked',
            // KaTeX is loaded lazily by the math view, `yaml` by the
            // settings and the front matter's check: listed so the first
            // test to need either does not trigger a re-optimize mid-run.
            'katex',
            'yaml',
            // The terminal block's xterm, imported when the first terminal
            // mounts: listed so that file does not discover it mid-run.
            '@xterm/xterm',
            '@xterm/addon-fit',
            // The live-mode bake-off's CRDTs and their ProseMirror bindings
            // (`src/lib/editor/live/bakeoff.test.ts`): listed so that file
            // does not trigger a re-optimize and reload mid-run.
            '@automerge/automerge/slim',
            '@automerge/automerge/automerge.wasm.base64',
            '@automerge/prosemirror',
            'loro-prosemirror',
            'yjs',
            'y-prosemirror',
        ],
    },
    // Server configuration for tests
    server: {
        headers: {
            'Cross-Origin-Embedder-Policy': 'credentialless',
            'Cross-Origin-Opener-Policy': 'same-origin',
        },
    },
})