// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 5, stream doodle-2: the brush (colour, tips, size, opacity,
// pressure, a tip of one's own) and the conflict copy, one matrix
// ==============================================================================
//
// The maintainer: "For `/doodle`, include a custom brush color selector
// widget as the last option. Do something similar for the brush itself as
// well (… size/thickness, tip, opacity, etc., if it could work with a
// stylus and also allow creating custom tips — I specifically want to be
// able to do something boxy like in MS Paint …)", and from answer 2: "a
// doodle drawn on two replicas while not live gives a conflict copy
// (decide the merge)". docs/agent-2026-10-26/m5-doodle-2.md has the record.
//
// Strokes are drawn with `page.mouse` (a pen's pressure: Chromium's own
// input, `Input.dispatchMouseEvent` with `pointerType: 'pen'`). Every wait
// is on exposed state (`state().doodles`: strokes as drawn, the brush, the
// tips offered, the panel; lib.mjs's `idle`, `settled`), never a sleep.

import { fileOpen, idle, markdownOf, openFile, runCommand, sharedPair, slash, stateOf, statusOf, typeAt, typeKeys, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------

const fresh = () => Math.random().toString(36).slice(2, 7)

/** The note's doodles as drawn (the test surface). */
const doodlesOf = async (page) => (await stateOf(page))?.doodles ?? []
const firstDoodle = async (page) => (await doodlesOf(page))[0] ?? null

/** Until the first doodle shows `n` strokes. */
const strokesShown = (t, page, n, what) => t.within(page, async () => (await firstDoodle(page))?.strokes.length === n, 10_000, what ?? `${n} strokes drawn`)

/** A file of the page's editor's store, as text. */
const fileOf = (page, path) => page.evaluate((p) => window.editor.storage.persistence.options.fs.readFile(p).then(String).catch(() => null), path)

/** Every file of the page's editor's store whose path matches `pattern`. */
const filesLike = (page, pattern) =>
    page.evaluate(async (source) => {
        const fs = window.editor.storage.persistence.options.fs
        const re = new RegExp(source)
        const out = []
        const walk = async (dir) => {
            for (const [name, type] of await fs.readDir(dir).catch(() => [])) {
                const path = dir ? `${dir}/${name}` : name
                if (name.startsWith('.')) continue
                if (type === 2) await walk(path)
                else if (re.test(path)) out.push(path)
            }
        }
        await walk('')
        return out
    }, pattern.source)

/** The `<path>` lines of an SVG's text that are strokes, as `author/t`. */
const pathKeys = (svg) => [...String(svg ?? '').matchAll(/<path\b[^>]*data-author="([^"]*)"[^>]*data-t="([^"]*)"/g)].map((m) => `${m[1]}/${m[2]}`)
/** A stroke's attributes in an SVG's text, by `author/t`. */
const strokeAttrs = (svg, key) => {
    const line = String(svg ?? '').split('\n').find((l) => l.startsWith('<path') && l.includes(`data-author="${key.split('/')[0]}"`) && l.includes(`data-t="${key.split('/')[1]}"`))
    return line ? Object.fromEntries([...line.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])) : null
}

/** A new note of its own (the title bar's "Create new file"), focused, a
 *  line typed and a new line under it: where `/doodle` goes. */
async function newNote(t, page, name, line) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.startsWith('Create new file'))), 5000, 'Create new file')
    await page.locator('.cm-search-result-label', { hasText: 'Create new file' }).first().click()
    await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('ezco-mde-body')), 10_000, 'the new note focused')
    await typeKeys(page, line)
    await page.keyboard.press('Enter')
    await idle(page)
}

/** A doodle made where the caret is, until it is drawn and its file read. */
async function makeDoodle(t, page) {
    await slash(page, 'doodle', { label: 'Doodle' })
    await t.within(page, async () => (await doodlesOf(page)).length === 1, 10_000, 'the doodle drawn')
    await idle(page)
    return (await firstDoodle(page))?.file
}

/** A stroke on the first doodle's sheet from `from` to `to` (fractions of
 *  the sheet), through `via` points, the pointer moved in steps. */
async function stroke(page, from, to, { via = [], steps = 10 } = {}) {
    const sheet = page.locator('.ezco-mde-doodle-sheet').first()
    await sheet.scrollIntoViewIfNeeded()
    const box = await sheet.boundingBox()
    const at = ([fx, fy]) => [box.x + fx * box.width, box.y + fy * box.height]
    await page.mouse.move(...at(from))
    await page.mouse.down()
    for (const point of [...via, to]) await page.mouse.move(...at(point), { steps })
    await page.mouse.up()
}

/** The brush's panel open (the Brush button), until the test surface says so. */
async function openBrush(t, page) {
    if ((await firstDoodle(page))?.panel) return
    await page.locator('.ezco-mde-doodle-brush-button').first().click()
    await t.within(page, async () => (await firstDoodle(page))?.panel === true, 5000, 'the brush’s panel open')
}

/** A range of the brush's panel set by its keys: Home, then `steps` presses
 *  of ArrowRight (the slider's own step). */
async function setRange(page, label, steps) {
    const input = page.locator(`.ezco-mde-doodle-range input[aria-label="${label}"]`).first()
    await input.focus()
    await page.keyboard.press('Home')
    for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowRight')
}

const brushOf = async (page) => (await firstDoodle(page))?.brush ?? null

/** Joined and live, the live document in. */
async function liveOn(t, page) {
    await t.within(page, async () => /\blive\b/.test((await statusOf(page)) ?? ''), 20_000, 'the status to say live')
    await t.within(page, () => page.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
}

export const scenarios = []

// ------------------------------------------------------------------------------
// Item 1: the colour widget. The last swatch is a colour picker (a native
// colour input behind a swatch); a stroke drawn after picking is in that
// colour, in the editor and in the file; the colour is kept as a recent
// swatch (the setting `doodle.colours`), still there after a reload.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'doodle-2-colour-picker',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-1'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `colour-${id}.md`, `# Colour ${id}`)
        const file = await makeDoodle(t, host)
        t.step('the picker is the last swatch of the colours')
        const swatches = await host.evaluate(() => [...document.querySelector('.ezco-mde-doodle-tools [role="radiogroup"]').children].filter((el) => !el.hidden).map((el) => el.dataset.ink ?? el.className))
        t.log(`swatches ${JSON.stringify(swatches)}`)
        t.eq(swatches.slice(0, 4), ['ink', 'blue', 'red', 'amber'], 'the four inks first')
        t.expect(String(swatches.at(-1)).includes('ezco-mde-doodle-picker'), 'the colour picker last')
        await t.shots('picker-shown')

        t.step('a colour picked (the native input), then a stroke')
        await host.locator('.ezco-mde-doodle-picker input[type="color"]').first().fill('#1a9e5c')
        await t.within(host, async () => (await brushOf(host))?.colour === '#1a9e5c' && (await brushOf(host))?.ink === '', 5000, 'the brush in the picked colour')
        await stroke(host, [0.1, 0.3], [0.8, 0.6], { via: [[0.4, 0.2]] })
        await strokesShown(t, host, 1, 'the stroke drawn')
        const [key] = (await firstDoodle(host)).strokes
        const drawn = await host.evaluate(() => getComputedStyle(document.querySelector('.ezco-mde-doodle-sheet g > path')).stroke)
        t.eq(drawn, 'rgb(26, 158, 92)', 'drawn in the picked colour')
        await idle(host)
        await t.within(host, async () => strokeAttrs(await fileOf(host, file), key)?.stroke === '#1a9e5c', 10_000, 'the file’s stroke in the picked colour')
        t.step('the colour kept as a recent swatch')
        await t.within(host, () => host.evaluate(() => document.querySelector('.ezco-mde-doodle-recent:not([hidden])')?.dataset.colour ?? null).then((c) => c === '#1a9e5c'), 5000, 'a recent swatch of the colour')
        await t.shots('picked')

        t.step('an ink again, then the recent swatch brings the colour back')
        await host.locator('.ezco-mde-doodle-ink[data-ink="blue"]').first().click()
        await t.within(host, async () => (await brushOf(host))?.ink === 'blue', 5000, 'blue chosen')
        await host.locator('.ezco-mde-doodle-recent:not([hidden])').first().click()
        await t.within(host, async () => (await brushOf(host))?.colour === '#1a9e5c', 5000, 'the recent colour chosen')

        t.step('after a reload, the recent colour is still offered')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await openFile(host, `colour-${id}.md`)
        await fileOpen(host, `colour-${id}.md`)
        await idle(host)
        await t.within(host, () => host.evaluate(() => document.querySelector('.ezco-mde-doodle-recent:not([hidden])')?.dataset.colour ?? null).then((c) => c === '#1a9e5c'), 10_000, 'the recent swatch after the reload')
        await strokesShown(t, host, 1, 'the stroke after the reload')
        t.eq(await host.evaluate(() => getComputedStyle(document.querySelector('.ezco-mde-doodle-sheet g > path')).stroke), 'rgb(26, 158, 92)', 'still in its colour')
    },
})

// ------------------------------------------------------------------------------
// Item 2: the brush. Its panel (on request) holds the tips (round, square,
// nib), the size and the opacity; each tip's stroke is data in the file (a
// `<defs>` per tip, the stroke naming it), drawn the same after a reload,
// and the note's Markdown round-trips with the file as the fence's body.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'doodle-2-tips-size-opacity',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-2'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `tips-${id}.md`
        await newNote(t, host, name, `# Tips ${id}`)
        const file = await makeDoodle(t, host)
        t.step('the brush’s panel: hidden until asked')
        t.eq((await firstDoodle(host))?.panel, false, 'no panel at first')
        await openBrush(t, host)
        t.eq((await firstDoodle(host))?.tips, ['round', 'square', 'nib'], 'the tips offered')
        await t.shots('brush-panel')

        t.step('square, bold: MS Paint’s brush')
        await host.locator('.ezco-mde-doodle-tip[data-tip="square"]').first().click()
        await setRange(host, 'Size', 23)
        await t.within(host, async () => (await brushOf(host))?.tip === 'square' && (await brushOf(host))?.size === 24, 5000, 'square, size 24')
        await stroke(host, [0.05, 0.2], [0.3, 0.8], { via: [[0.15, 0.25]] })
        await strokesShown(t, host, 1)

        t.step('the nib in red')
        await host.locator('.ezco-mde-doodle-ink[data-ink="red"]').first().click()
        await host.locator('.ezco-mde-doodle-tip[data-tip="nib"]').first().click()
        await stroke(host, [0.35, 0.7], [0.6, 0.3], { via: [[0.45, 0.2]] })
        await strokesShown(t, host, 2)

        t.step('round at half opacity, in blue')
        await host.locator('.ezco-mde-doodle-ink[data-ink="blue"]').first().click()
        await host.locator('.ezco-mde-doodle-tip[data-tip="round"]').first().click()
        // Home is 10%, each step 5%: eight steps is 50%.
        await setRange(host, 'Opacity', 8)
        await t.within(host, async () => (await brushOf(host))?.opacity === 0.5, 5000, 'opacity 50%')
        await stroke(host, [0.62, 0.8], [0.95, 0.2])
        await strokesShown(t, host, 3)
        await t.shots('three-tips')

        t.step('the file: each tip declared, each stroke naming its own')
        await idle(host)
        const keys = (await firstDoodle(host)).strokes
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 3, 10_000, 'the file holds the three')
        const svg = await fileOf(host, file)
        t.log(svg.split('\n').map((l) => l.slice(0, 160)).join('\n'))
        t.expect(svg.includes('<defs><path id="tip-square" data-tip="square" d="M-1 -1L1 -1 1 1 -1 1Z"/></defs>'), 'the square tip declared in the file')
        t.expect(/<defs><path id="tip-nib" data-tip="nib" d="[^"]+"\/><\/defs>/.test(svg), 'the nib declared in the file')
        const [square, nib, round] = keys.map((k) => strokeAttrs(svg, k))
        t.eq([square?.['data-tip'], square?.['data-size'], square?.fill], ['square', '24', '#1e1e1e'], 'the square stroke: its tip, size, ink')
        t.eq([nib?.['data-tip'], nib?.fill, nib?.['data-ink']], ['nib', '#dd3333', 'red'], 'the nib stroke in red')
        t.eq([round?.['data-tip'], round?.opacity, round?.stroke], [undefined, '0.5', '#2490e9'], 'the round stroke, a line at half opacity')
        // The square's outline keeps the square's angle: every edge
        // horizontal, vertical or along the line (never a turned square).
        t.expect(/Z$/.test(square?.d ?? '') && (square?.d.match(/Z/g)?.length ?? 0) >= 2, 'the square stroke an outline, a polygon per step')

        t.step('the note’s Markdown holds the file as the fence’s body; a reload draws the same')
        const md = await markdownOf(host)
        t.expect(md.includes('```doodle ' + file + '\n' + svg.trimEnd() + '\n```'), 'the fence’s body is the file')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await openFile(host, name)
        await fileOpen(host, name)
        await idle(host)
        await strokesShown(t, host, 3, 'the three after the reload')
        const looks = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-doodle-sheet g > path')].map((p) => ({ tip: p.dataset.tip ?? null, fill: getComputedStyle(p).fill, opacity: p.getAttribute('opacity') })))
        t.log(JSON.stringify(looks))
        t.eq(looks.map((l) => l.tip), ['square', 'nib', null], 'drawn with their tips after the reload')
        t.eq(looks[2].opacity, '0.5', 'the round one at half opacity')
        t.eq(await fileOf(host, file), svg, 'the file unchanged by the reload')
        await t.shots('reloaded')
    },
})

// ------------------------------------------------------------------------------
// Item 2: a tip of one's own, drawn in the tip pad, stamped along a stroke;
// it travels with the drawing: the peer, live, sees the stroke and is
// offered the tip from the file.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'doodle-2-custom-tip-travels',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-2', 'live'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, host)
        await liveOn(t, peer)
        t.step('the host makes a doodle at the end of the shared note')
        await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), '')
        await host.keyboard.press('Enter')
        const file = await makeDoodle(t, host)
        await t.within(peer, async () => (await doodlesOf(peer)).length === 1, 10_000, 'the peer shows the doodle')

        t.step('the host draws a tip (a triangle) in the pad')
        await openBrush(t, host)
        await host.locator('.ezco-mde-doodle-pad').first().scrollIntoViewIfNeeded()
        const pad = await host.locator('.ezco-mde-doodle-pad').first().boundingBox()
        const at = ([fx, fy]) => [pad.x + fx * pad.width, pad.y + fy * pad.height]
        await host.mouse.move(...at([0.2, 0.8]))
        await host.mouse.down()
        for (const p of [[0.5, 0.15], [0.8, 0.8], [0.2, 0.8]]) await host.mouse.move(...at(p), { steps: 4 })
        await host.mouse.up()
        await t.within(host, async () => /^c[a-z0-9]+$/.test((await brushOf(host))?.tip ?? ''), 5000, 'the drawn tip chosen')
        const tip = (await brushOf(host)).tip
        t.expect((await firstDoodle(host)).tips.includes(tip), 'the drawn tip offered among the tips')
        await setRange(host, 'Size', 31)
        await stroke(host, [0.1, 0.45], [0.9, 0.45], { via: [[0.5, 0.3]] })
        await strokesShown(t, host, 1, 'the host’s stroke')
        await t.shots('custom-tip')

        t.step('the peer sees the stroke, and is offered the tip from the drawing')
        await strokesShown(t, peer, 1, 'the peer shows the stroke')
        await t.settled([host, peer])
        await openBrush(t, peer)
        await t.within(peer, async () => (await firstDoodle(peer))?.tips.includes(tip), 5000, 'the peer offered the host’s tip')
        t.eq(await peer.evaluate(() => document.querySelector('.ezco-mde-doodle-sheet g > path')?.dataset.tip ?? null), tip, 'the peer draws the stroke with the tip')
        await peer.locator(`.ezco-mde-doodle-tip[data-tip="${tip}"]`).first().click()
        await stroke(peer, [0.2, 0.15], [0.7, 0.2])
        await strokesShown(t, peer, 2, 'the peer’s stroke with it')
        await strokesShown(t, host, 2, 'the host shows the peer’s stroke')
        await t.settled([host, peer])
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 2, 10_000, 'the host’s file holds both')
        const svg = await fileOf(host, file)
        t.eq((svg.match(new RegExp(`<defs><path id="tip-${tip}"`, 'g')) ?? []).length, 1, 'the tip declared once in the file')
        t.eq(pathKeys(svg).map((k) => strokeAttrs(svg, k)?.['data-tip']), [tip, tip], 'both strokes name it')
        await t.shots('peer-drew-with-it')
    },
})

// ------------------------------------------------------------------------------
// Item 2: a pen's pressure. Chromium only: Playwright's mouse has no
// pressure, and only Chromium's own input (`Input.dispatchMouseEvent`,
// `pointerType: 'pen'`, `force`) sends a pen; Firefox's remote protocol
// has no pen (the harness's limit, not the editor's).
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'doodle-2-pen-pressure',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-2'],
    browsers: ['chromium'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `pen-${id}.md`, `# Pen ${id}`)
        const file = await makeDoodle(t, host)
        const sheet = host.locator('.ezco-mde-doodle-sheet').first()
        await sheet.scrollIntoViewIfNeeded()
        const box = await sheet.boundingBox()
        const cdp = await host.context().newCDPSession(host)
        const pen = (type, f, force) =>
            cdp.send('Input.dispatchMouseEvent', { type, x: box.x + box.width * (0.1 + 0.8 * f), y: box.y + box.height * 0.5, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force })
        t.step('a pen pressed lightly, then harder, along the sheet')
        await pen('mouseMoved', 0, 0)
        await pen('mousePressed', 0, 0.1)
        for (let i = 1; i <= 16; i++) await pen('mouseMoved', i / 16, 0.1 + (0.85 * i) / 16)
        await pen('mouseReleased', 1, 0)
        await strokesShown(t, host, 1, 'the pen’s stroke')
        await idle(host)
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 1, 10_000, 'in the file')
        const svg = await fileOf(host, file)
        const attrs = strokeAttrs(svg, (await firstDoodle(host)).strokes[0])
        t.eq(attrs?.['data-tip'], 'round', 'drawn as a round tip’s outline')
        const heights = (attrs?.d ?? '').split('Z').filter(Boolean).map((poly) => {
            const ys = poly.match(/-?\d+(\.\d+)?/g).map(Number).filter((_, i) => i % 2 === 1)
            return Math.max(...ys) - Math.min(...ys)
        })
        t.log(`heights ${heights.map((h) => h.toFixed(1)).join(' ')}`)
        t.expect(heights.length > 4 && heights.at(-1) > heights[0] * 2, 'wider where pressed harder')
        await t.shots('pressure')
        t.step('a mouse draws at the size chosen (its pressure is 0.5)')
        await stroke(host, [0.1, 0.8], [0.9, 0.8])
        await strokesShown(t, host, 2)
        await idle(host)
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 2, 10_000, 'in the file')
        const mouse = strokeAttrs(await fileOf(host, file), (await firstDoodle(host)).strokes[1])
        t.eq([mouse?.['data-tip'], mouse?.['stroke-width']], [undefined, '6'], 'a line of the chosen width')
    },
})

// ------------------------------------------------------------------------------
// Item 3 (answer 2's leftover): a doodle drawn on two replicas while not
// live. Both go off line, each draws, both come back: the drawing is the
// union of the strokes on both sides, and there is no conflict copy of
// the drawing nor of the note that holds it.
// ------------------------------------------------------------------------------

/**
 * A partition between a context and the relay: every WebSocket of the
 * context goes through Playwright's route, and while `off()` holds, the
 * frames each way are held, to be delivered in order on `on()`. The
 * network's own off line (`context.setOffline`) does not close a socket
 * already open in Chromium (the first run: the host's stroke reached the
 * peer "off line"), and the demo's relay client has no reconnect (ws.ts's
 * TODO), so a link that goes down and comes back is a held link here: to
 * each side, the other has gone quiet and then catches up, as two
 * replicas apart do.
 */
async function partition(context) {
    const state = { apart: false, held: [] }
    await context.routeWebSocket(/.*/, (ws) => {
        const server = ws.connectToServer()
        ws.onMessage((m) => (state.apart ? state.held.push(() => server.send(m)) : server.send(m)))
        server.onMessage((m) => (state.apart ? state.held.push(() => ws.send(m)) : ws.send(m)))
    })
    return {
        off() {
            state.apart = true
        },
        on() {
            state.apart = false
            for (const deliver of state.held.splice(0)) deliver()
        },
    }
}

scenarios.push({
    name: 'doodle-2-off-line-union',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-3', 'share'],
    async run(t) {
        const host = await t.host()
        const peerContext = await t.newContext()
        const link = await partition(peerContext)
        const peer = await t.openIn(peerContext, '?join&ws', 'peer')
        t.step('a note with a doodle and a stroke, shared to edit, the peer joins')
        const id = fresh()
        const name = `apart-${id}.md`
        await newNote(t, host, name, `# Apart ${id}`)
        const file = await makeDoodle(t, host)
        await stroke(host, [0.1, 0.15], [0.4, 0.15])
        await strokesShown(t, host, 1, 'the host’s first stroke')
        await idle(host)
        const { shareNote, joinByToolbar } = await import('./lib.mjs')
        const url = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, url)
        await liveOn(t, host)
        await liveOn(t, peer)
        await strokesShown(t, peer, 1, 'the peer shows the host’s stroke')
        await t.settled([host, peer])

        t.step('both stop editing live')
        await idle(peer)
        await runCommand(peer, 'Stop editing live')
        await runCommand(host, 'Stop editing live')
        await t.within(peer, async () => !(await stateOf(peer))?.live?.on, 8000, 'the peer not live')
        await t.within(host, async () => !(await stateOf(host))?.live?.on, 8000, 'the host not live')
        await idle(host)
        await idle(peer)

        t.step('apart (the link down); each draws')
        link.off()
        await stroke(host, [0.1, 0.3], [0.4, 0.45])
        await stroke(peer, [0.6, 0.3], [0.9, 0.45])
        await strokesShown(t, host, 2, 'the host’s own second stroke')
        await strokesShown(t, peer, 2, 'the peer’s own stroke')
        await idle(host)
        await idle(peer)
        const hostKeys = (await firstDoodle(host)).strokes
        const peerKeys = (await firstDoodle(peer)).strokes
        t.log(`apart: host ${JSON.stringify(hostKeys)} peer ${JSON.stringify(peerKeys)}`)
        t.expect(hostKeys.length === 2 && peerKeys.length === 2 && hostKeys[1] !== peerKeys[1], 'apart, each sees its own strokes only')
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 2, 10_000, 'the host’s file holds its two')
        await t.within(peer, async () => pathKeys(await fileOf(peer, file)).length === 2, 10_000, 'the peer’s copy holds its two')
        await t.shots('apart')

        t.step('the link back')
        link.on()
        const union = [...new Set([...hostKeys, ...peerKeys])].sort()
        await t.within(host, async () => (await firstDoodle(host))?.strokes.length === 3, 20_000, 'the host shows the three')
        for (const [side, page] of [['host', host], ['peer', peer]]) t.log(`${side}: file ${JSON.stringify(pathKeys(await fileOf(page, file)))}, note on disk ${JSON.stringify(pathKeys(await fileOf(page, name)))}`)
        await t.within(peer, async () => (await firstDoodle(peer))?.strokes.length === 3, 20_000, 'the peer shows the three')
        await idle(host)
        await idle(peer)
        t.eq([...((await firstDoodle(host))?.strokes ?? [])].sort(), union, 'the host’s drawing is the union')
        t.eq((await firstDoodle(peer))?.strokes, (await firstDoodle(host))?.strokes, 'the same strokes, in the same order, on both')
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 3, 10_000, 'the host’s file holds the three')
        await t.within(peer, async () => pathKeys(await fileOf(peer, file)).length === 3, 10_000, 'the peer’s copy holds the three')
        const copy = /\((conflict|[^)]*\d{4}-\d\d-\d\d \d\d\.\d\d)/
        const copies = [...(await filesLike(host, copy)), ...(await filesLike(peer, copy))]
        t.eq(copies, [], 'no conflict copy, of the drawing or the note, on either side')
        t.eq(pathKeys(await fileOf(host, name)), pathKeys(await fileOf(host, file)), 'the note’s fence holds the merged drawing too')
        t.eq(pathKeys(await markdownOf(peer)), pathKeys(await fileOf(host, file)), 'the peer’s note shows it')
        await t.shots('merged')
    },
})

// The same, for a doodle made while live (after the note was shared). Open:
// its file is outside the share's paths (a share's closure is taken when
// it is made; the live writer writes a fence's new file to the sharer's
// vault alone), so once live stops the joiner's window on it is read-only
// (`outsideShare()` in extensions/codeblock.ts: "This drawing is only shown
// here") and neither side's strokes reach the other. The fix belongs to
// the share's scope (a share following the files its notes come to name),
// not to the doodle.
scenarios.push({
    name: 'doodle-2-off-line-made-live',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-3', 'share'],
    open: 'a doodle made while live names a file outside the share: read-only to the joiner once live stops (m5-doodle-2.md, Open)',
    async run(t) {
        const host = await t.host()
        const peerContext = await t.newContext()
        const link = await partition(peerContext)
        const peer = await t.openIn(peerContext, '?join&ws', 'peer')
        const { shareNote, joinByToolbar } = await import('./lib.mjs')
        const url = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, url)
        await liveOn(t, host)
        await liveOn(t, peer)
        t.step('a doodle made live, a stroke')
        await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), '')
        await host.keyboard.press('Enter')
        await makeDoodle(t, host)
        await t.within(peer, async () => (await doodlesOf(peer)).length === 1, 10_000, 'the peer shows the doodle')
        await stroke(host, [0.1, 0.15], [0.4, 0.15])
        await strokesShown(t, peer, 1, 'the peer shows the host’s stroke')
        await t.settled([host, peer])
        t.step('both stop editing live, apart, each draws')
        await runCommand(peer, 'Stop editing live')
        await runCommand(host, 'Stop editing live')
        await t.within(peer, async () => !(await stateOf(peer))?.live?.on, 8000, 'the peer not live')
        await idle(host)
        await idle(peer)
        link.off()
        await stroke(host, [0.1, 0.3], [0.4, 0.45])
        await stroke(peer, [0.6, 0.3], [0.9, 0.45])
        t.eq((await firstDoodle(peer))?.refused ?? null, null, 'the peer may draw on the shared note’s doodle')
        link.on()
        await t.within(host, async () => (await firstDoodle(host))?.strokes.length === 3, 15_000, 'the host shows the three')
        await t.within(peer, async () => (await firstDoodle(peer))?.strokes.length === 3, 15_000, 'the peer shows the three')
    },
})

// ------------------------------------------------------------------------------
// The critic's cases
// ------------------------------------------------------------------------------

scenarios.push({
    // The critic: the colour input is laid unseen (opacity 0) over its
    // swatch, so the browser's own focus ring on it is unseen too. A
    // keyboard user who Tabs onto the picker must see where the focus is,
    // as on the inks beside it.
    name: 'doodle-2-critic-picker-focus',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-1', 'critic'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `focus-${id}.md`, `# Focus ${id}`)
        await makeDoodle(t, host)
        const look = () =>
            host.evaluate(() => {
                const label = document.querySelector('.ezco-mde-doodle-picker')
                const input = label.querySelector('input')
                const s = getComputedStyle(label)
                const i = getComputedStyle(input)
                return { focused: document.activeElement === input, ring: [s.outlineStyle, s.outlineWidth, s.boxShadow, i.opacity === '0' ? 'unseen' : `${i.outlineStyle} ${i.outlineWidth}`].join(' | ') }
            })
        const before = await look()
        t.step('Tab from the last ink onto the picker')
        await host.locator('.ezco-mde-doodle-ink[data-ink="amber"]').first().focus()
        await host.keyboard.press('Shift+Tab')
        await host.keyboard.press('Tab')
        const ink = await host.evaluate(() => { const s = getComputedStyle(document.activeElement); return `${document.activeElement.dataset.ink}: ${s.outlineStyle} ${s.outlineWidth}` })
        t.log(`an ink focused by Tab: ${ink}`)
        for (let i = 0; i < 6 && !(await look()).focused; i++) await host.keyboard.press('Tab')
        const after = await look()
        t.log(`unfocused: ${before.ring}; focused: ${after.ring}`)
        // Seen at the critique (wip/doodle-2 19042c25): the ink shows the
        // browser's ring (outline auto); the picker's label and input show
        // nothing different focused or not, in both browsers.
        t.expect(after.focused, 'the picker’s input takes the focus by Tab')
        await t.shots('picker-focused')
        t.expect(after.ring !== before.ring, 'the picker shows the focus (a ring, as the inks do)')
    },
})

// ------------------------------------------------------------------------------
// The acceptance pass's neighbours (2026-11-07): what a maintainer tries
// next after each item. docs/agent-2026-10-26/m5-acceptance.md has the record.
// ------------------------------------------------------------------------------

/** The rgb() of the sheet's strokes as drawn (stroke for lines, fill for outlines). */
const drawnColours = (page) =>
    page.evaluate(() => [...document.querySelectorAll('.ezco-mde-doodle-sheet g > path')].map((p) => { const s = getComputedStyle(p); return p.dataset.tip ? s.fill : s.stroke }))

// Item 1, neighbour: a picked colour drawn live reaches the peer in that
// colour, and a theme ink stays the theme's ink on each side.
scenarios.push({
    name: 'doodle-2-accept-colour-live',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-1', 'live', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, host)
        await liveOn(t, peer)
        await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), '')
        await host.keyboard.press('Enter')
        await makeDoodle(t, host)
        await t.within(peer, async () => (await doodlesOf(peer)).length === 1, 10_000, 'the peer shows the doodle')
        t.step('the host picks a colour and draws; the peer draws in the chrome ink')
        await host.locator('.ezco-mde-doodle-picker input[type="color"]').first().fill('#8a2be2')
        await t.within(host, async () => (await brushOf(host))?.colour === '#8a2be2', 5000, 'the picked colour')
        await stroke(host, [0.1, 0.3], [0.5, 0.6])
        await strokesShown(t, peer, 1, 'the peer shows the host’s stroke')
        await peer.locator('.ezco-mde-doodle-ink[data-ink="ink"]').first().click()
        await stroke(peer, [0.55, 0.3], [0.9, 0.6])
        await strokesShown(t, host, 2, 'the host shows the peer’s stroke')
        await t.settled([host, peer])
        const [h, p] = [await drawnColours(host), await drawnColours(peer)]
        t.log(`host ${JSON.stringify(h)} peer ${JSON.stringify(p)}`)
        t.eq(h[0], 'rgb(138, 43, 226)', 'the host draws its stroke in the picked colour')
        t.eq(p[0], 'rgb(138, 43, 226)', 'the peer draws the host’s stroke in the picked colour')
        const fg = await host.evaluate(() => getComputedStyle(document.querySelector('.ezco-mde-body')).color)
        t.eq(h[1], fg, 'the ink stroke in the chrome’s ink on the host')
        await t.shots('colour-live')
    },
})

// Item 1, neighbour: four colours picked in turn: the three latest offered,
// newest first, and the picker still the last option.
scenarios.push({
    name: 'doodle-2-accept-recent-four',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-1', 'acceptance'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `recent-${id}.md`, `# Recent ${id}`)
        await makeDoodle(t, host)
        for (const c of ['#111199', '#119911', '#991111', '#999911']) {
            await host.locator('.ezco-mde-doodle-picker input[type="color"]').first().fill(c)
            await t.within(host, async () => (await brushOf(host))?.colour === c, 5000, `${c} chosen`)
            await stroke(host, [0.1, 0.5], [0.9, 0.5])
        }
        await strokesShown(t, host, 4)
        const recent = () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-doodle-recent:not([hidden])')].map((el) => el.dataset.colour))
        await t.within(host, async () => (await recent()).length === 3, 5000, 'three recent swatches')
        const shown = await recent()
        t.log(`recent ${JSON.stringify(shown)}`)
        t.eq([...shown].sort(), ['#119911', '#991111', '#999911'].sort(), 'the three latest kept, the first dropped')
        const last = await host.evaluate(() => [...document.querySelector('.ezco-mde-doodle-tools [role="radiogroup"]').children].filter((el) => !el.hidden).at(-1).className)
        t.expect(last.includes('ezco-mde-doodle-picker'), 'the picker still last')
        await t.shots('recent-four')
    },
})

// Item 2, neighbour: one's own tip is still there after a reload, and is
// offered in another note's new doodle, whose file then declares it.
scenarios.push({
    name: 'doodle-2-accept-own-tip-elsewhere',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-2', 'acceptance'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `own-${id}.md`, `# Own ${id}`)
        await makeDoodle(t, host)
        await openBrush(t, host)
        await host.locator('.ezco-mde-doodle-pad').first().scrollIntoViewIfNeeded()
        const pad = await host.locator('.ezco-mde-doodle-pad').first().boundingBox()
        const at = ([fx, fy]) => [pad.x + fx * pad.width, pad.y + fy * pad.height]
        t.step('a flat, wide bar drawn as the tip (a chisel)')
        await host.mouse.move(...at([0.1, 0.45]))
        await host.mouse.down()
        for (const p of [[0.9, 0.45], [0.9, 0.55], [0.1, 0.55], [0.1, 0.45]]) await host.mouse.move(...at(p), { steps: 4 })
        await host.mouse.up()
        await t.within(host, async () => /^c[a-z0-9]+$/.test((await brushOf(host))?.tip ?? ''), 5000, 'the drawn tip chosen')
        const tip = (await brushOf(host)).tip
        t.step('a reload, a second note, a new doodle')
        // The tip is a setting written to the vault (`settings.writing`,
        // part of `idle`): the reload once came before the write landed.
        await idle(host)
        await host.reload({ waitUntil: 'domcontentloaded' })
        await idle(host)
        await newNote(t, host, `own2-${id}.md`, `# Own two ${id}`)
        const file = await makeDoodle(t, host)
        await openBrush(t, host)
        const tips = (await firstDoodle(host))?.tips ?? []
        t.log(`tips offered ${JSON.stringify(tips)}`)
        t.expect(tips.includes(tip), 'one’s own tip still offered after the reload, in another note')
        await host.locator(`.ezco-mde-doodle-tip[data-tip="${tip}"]`).first().click()
        await setRange(host, 'Size', 30)
        await stroke(host, [0.1, 0.2], [0.9, 0.8])
        await strokesShown(t, host, 1)
        await idle(host)
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 1, 10_000, 'in the file')
        const svg = await fileOf(host, file)
        t.expect(svg.includes(`id="tip-${tip}"`), 'the new file declares the tip')
        await t.shots('own-tip-elsewhere')
    },
})

// Tips as data, neighbour (security): a doodle file from someone else whose
// tip and stroke carry script (an `onload`, a `<script>`, a quote in the
// tip's name). Opening it, offering its tip and drawing with it must run
// nothing and write none of it back.
scenarios.push({
    name: 'doodle-2-accept-hostile-tip',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-2', 'security', 'acceptance'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const note = `hostile-${id}.md`
        const file = `doodle-h${id}.svg`
        const svg = [
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400" data-doodle="1">',
            `<defs><path id="tip-evil" data-tip="evil&quot; onmouseover=&quot;window.__pwned=1" d="M-1 -1L1 -1 1 1 -1 1Z" onload="window.__pwned=2"/></defs>`,
            '<script>window.__pwned=3</script>',
            '<path data-author="zzzz" data-t="1" data-tip="evil&quot; onmouseover=&quot;window.__pwned=1" fill="#1e1e1e" d="M10 10L60 10 60 60 10 60Z" onload="window.__pwned=4"/>',
            '<image href="x" onerror="window.__pwned=5"/>',
            '</svg>',
        ].join('\n')
        await host.evaluate(async ([n, f, s]) => {
            const fs = window.editor.storage.persistence.options.fs
            await fs.writeFile(f, s)
            await fs.writeFile(n, `# Hostile\n\n\`\`\`doodle ${f}\n${s}\n\`\`\`\n`)
        }, [note, file, svg])
        await openFile(host, note)
        await fileOpen(host, note)
        await idle(host)
        await t.within(host, async () => (await doodlesOf(host)).length === 1, 10_000, 'the doodle drawn')
        const sheet = host.locator('.ezco-mde-doodle-sheet').first()
        await sheet.scrollIntoViewIfNeeded()
        const box = await sheet.boundingBox()
        await host.mouse.move(box.x + 20, box.y + 20)
        await openBrush(t, host)
        const tips = (await firstDoodle(host))?.tips ?? []
        t.log(`tips ${JSON.stringify(tips)}`)
        // The last tip offered (the file's bad tip, were it offered; the nib if not).
        const lastTip = host.locator(".ezco-mde-doodle-tip").last()
        await lastTip.hover()
        await lastTip.click()
        await stroke(host, [0.3, 0.3], [0.8, 0.7])
        await idle(host)
        const dom = await host.evaluate(() => {
            const root = document.querySelector('.ezco-mde-doodle')?.closest('.cm-editor, .ezco-mde-codeblock') ?? document
            const bad = [...document.querySelectorAll('.ezco-mde-doodle-sheet *, .ezco-mde-doodle-tip, .ezco-mde-doodle-tip *')]
                .flatMap((el) => [...el.attributes].filter((a) => /^on/i.test(a.name)).map((a) => `${el.tagName}.${a.name}`))
            const scripts = document.querySelectorAll('.ezco-mde-doodle-sheet script').length
            return { pwned: window.__pwned ?? null, bad, scripts, root: !!root }
        })
        t.log(JSON.stringify(dom))
        t.eq(dom.pwned, null, 'no script from the file ran')
        t.eq(dom.bad, [], 'no on* attribute in the drawn sheet or the tips')
        t.eq(dom.scripts, 0, 'no script element in the sheet')
        const after = await fileOf(host, file)
        t.log(after.split('\n').map((l) => l.slice(0, 200)).join('\n'))
        t.expect(!/onload|onmouseover|onerror|<script/i.test(after.split('\n').filter((l) => !svg.includes(l)).join('\n')), 'nothing hostile in what the editor wrote')
        await t.shots('hostile')
    },
})

// Pressure, neighbour: a pen that reports no pressure (force 0 all along:
// some styluses and hovering pens) still draws a visible stroke; a pen on
// the square tip varies its width too. Chromium only: only its own input
// sends a pen (the harness's limit; see doodle-2-pen-pressure).
scenarios.push({
    name: 'doodle-2-accept-pen-zero-square',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-2', 'acceptance'],
    browsers: ['chromium'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `pen0-${id}.md`, `# Pen zero ${id}`)
        const file = await makeDoodle(t, host)
        const sheet = host.locator('.ezco-mde-doodle-sheet').first()
        await sheet.scrollIntoViewIfNeeded()
        const box = await sheet.boundingBox()
        const cdp = await host.context().newCDPSession(host)
        const pen = (type, f, y, force) =>
            cdp.send('Input.dispatchMouseEvent', { type, x: box.x + box.width * (0.1 + 0.8 * f), y: box.y + box.height * y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force })
        t.step('a pen with no pressure')
        await pen('mouseMoved', 0, 0.3, 0)
        await pen('mousePressed', 0, 0.3, 0)
        for (let i = 1; i <= 10; i++) await pen('mouseMoved', i / 10, 0.3, 0)
        await pen('mouseReleased', 1, 0.3, 0)
        t.step('a pen on the square tip, lightly then hard')
        await openBrush(t, host)
        await host.locator('.ezco-mde-doodle-tip[data-tip="square"]').first().click()
        await setRange(host, 'Size', 20)
        await pen('mouseMoved', 0, 0.7, 0)
        await pen('mousePressed', 0, 0.7, 0.1)
        for (let i = 1; i <= 12; i++) await pen('mouseMoved', i / 12, 0.7, 0.1 + (0.9 * i) / 12)
        await pen('mouseReleased', 1, 0.7, 0)
        await strokesShown(t, host, 2, 'both pen strokes')
        await idle(host)
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 2, 10_000, 'in the file')
        const svg = await fileOf(host, file)
        const [zero, square] = (await firstDoodle(host)).strokes.map((k) => strokeAttrs(svg, k))
        t.log(`zero ${JSON.stringify(zero).slice(0, 300)}`)
        const extent = (d) => {
            const ys = (d ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number).filter((_, i) => i % 2 === 1) ?? [0]
            return Math.max(...ys) - Math.min(...ys)
        }
        t.expect(Number(zero?.['stroke-width'] ?? 0) >= 1 || extent(zero?.d) >= 1, 'the pressureless pen’s stroke has a width')
        const heights = (square?.d ?? '').split('Z').filter(Boolean).map(extent)
        t.log(`square heights ${heights.map((h) => h.toFixed(1)).join(' ')}`)
        t.eq(square?.['data-tip'], 'square', 'the square tip')
        t.expect(heights.length > 3 && heights.at(-1) > heights[0] * 1.5, 'the square stroke wider where pressed harder')
        await t.shots('pen-zero-square')
    },
})

/** Two pages sharing a note with a doodle and a stroke, both then not live,
 *  the peer's link held: the off-line set-up of doodle-2-off-line-union. */
async function apartPair(t, label) {
    const host = await t.host()
    const peerContext = await t.newContext()
    const link = await partition(peerContext)
    const peer = await t.openIn(peerContext, '?join&ws', 'peer')
    const id = fresh()
    const name = `${label}-${id}.md`
    await newNote(t, host, name, `# Apart ${id}`)
    const file = await makeDoodle(t, host)
    await stroke(host, [0.1, 0.15], [0.4, 0.15])
    await strokesShown(t, host, 1, 'the host’s first stroke')
    await idle(host)
    const { shareNote, joinByToolbar } = await import('./lib.mjs')
    const url = await shareNote(host, 'edit')
    await host.keyboard.press('Escape')
    await joinByToolbar(peer, url)
    await liveOn(t, host)
    await liveOn(t, peer)
    await strokesShown(t, peer, 1, 'the peer shows the host’s stroke')
    await t.settled([host, peer])
    await idle(peer)
    await runCommand(peer, 'Stop editing live')
    await runCommand(host, 'Stop editing live')
    await t.within(peer, async () => !(await stateOf(peer))?.live?.on, 8000, 'the peer not live')
    await t.within(host, async () => !(await stateOf(host))?.live?.on, 8000, 'the host not live')
    await idle(host)
    await idle(peer)
    link.off()
    return { host, peer, link, name, file }
}

const conflictCopies = async (pages) => {
    const copy = /\((conflict|[^)]*\d{4}-\d\d-\d\d \d\d\.\d\d)/
    return (await Promise.all(pages.map((p) => filesLike(p, copy)))).flat()
}

// Off-line merge, neighbour: apart, the host takes back the stroke both
// had, while the peer draws with the square tip. Merged: the taken-back
// stroke gone on both, the peer's square stroke and its tip on the host.
scenarios.push({
    name: 'doodle-2-accept-off-line-undo-tip',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-3', 'share', 'acceptance'],
    async run(t) {
        const { host, peer, link, file } = await apartPair(t, 'undo')
        const [first] = (await firstDoodle(host)).strokes
        t.step('apart: the host undoes its stroke, the peer draws square')
        await host.locator('.ezco-mde-doodle-sheet').first().focus()
        await host.keyboard.press('Control+KeyZ')
        await strokesShown(t, host, 0, 'the host’s stroke taken back')
        await openBrush(t, peer)
        await peer.locator('.ezco-mde-doodle-tip[data-tip="square"]').first().click()
        await stroke(peer, [0.6, 0.3], [0.9, 0.45])
        await strokesShown(t, peer, 2, 'the peer’s stroke')
        await idle(host)
        await idle(peer)
        const square = (await firstDoodle(peer)).strokes.find((k) => k !== first)
        t.step('the link back')
        link.on()
        await t.within(host, async () => (await firstDoodle(host))?.strokes.length === 1, 20_000, 'the host shows one stroke')
        await t.within(peer, async () => (await firstDoodle(peer))?.strokes.length === 1, 20_000, 'the peer shows one stroke')
        await idle(host)
        await idle(peer)
        t.eq((await firstDoodle(host)).strokes, [square], 'the host: the peer’s stroke only')
        t.eq((await firstDoodle(peer)).strokes, [square], 'the peer: the taken-back stroke gone')
        const svg = await fileOf(host, file)
        t.expect(svg.includes('id="tip-square"'), 'the host’s file declares the square tip')
        t.eq(await conflictCopies([host, peer]), [], 'no conflict copy')
        await t.shots('undo-merged')
    },
})

// Off-line merge, neighbour: apart, both also write a line in the note
// (each its own paragraph) and draw. The drawing should still be the
// union on both; what happens to the note's text is recorded.
scenarios.push({
    name: 'doodle-2-accept-off-line-text-too',
    tags: ['accept', 'doodle', 'accept-doodle-2', 'item-3', 'share', 'acceptance'],
    async run(t) {
        const { host, peer, link, name } = await apartPair(t, 'text')
        t.step('apart: each writes a line under the title and draws')
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), '')
        await host.keyboard.press('End')
        await host.keyboard.press('Enter')
        await typeKeys(host, 'Host line apart.')
        await typeAt(peer, peer.locator('.ezco-mde-body h1').first(), '')
        await peer.keyboard.press('End')
        await peer.keyboard.press('Enter')
        await typeKeys(peer, 'Peer line apart.')
        await stroke(host, [0.1, 0.3], [0.4, 0.45])
        await stroke(peer, [0.6, 0.3], [0.9, 0.45])
        await strokesShown(t, host, 2)
        await strokesShown(t, peer, 2)
        await idle(host)
        await idle(peer)
        t.step('the link back')
        link.on()
        await t.within(host, async () => (await firstDoodle(host))?.strokes.length === 3, 20_000, 'the host shows the three strokes')
        await t.within(peer, async () => (await firstDoodle(peer))?.strokes.length === 3, 20_000, 'the peer shows the three strokes')
        await idle(host)
        await idle(peer)
        const [hm, pm] = [await markdownOf(host), await markdownOf(peer)]
        t.log(`host md: ${JSON.stringify(hm.split('\n').slice(0, 5))}`)
        t.log(`peer md: ${JSON.stringify(pm.split('\n').slice(0, 5))}`)
        const copies = await conflictCopies([host, peer])
        t.log(`copies ${JSON.stringify(copies)}`)
        t.expect(hm.includes('Host line apart.') && hm.includes('Peer line apart.') || copies.length > 0, 'neither line lost (merged, or a copy kept)')
        await t.shots('text-merged')
    },
})
