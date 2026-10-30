#!/usr/bin/env node
// ==============================================================================
// The scenario runner: the demo driven as the maintainer drives it
// ==============================================================================
//
//   pnpm scenarios [--browser chromium|firefox|both] [--grep <name>]
//                  [--url http://127.0.0.1:5173/] [--keep] [--headed] [--dark]
//                  [--ff-profile <dir>] [--ff-disk]
//
// Each `scenarios/*.scenario.mjs` exports `scenarios = [{ name, tags?,
// browsers?, timeout?, run: async (t) => {} }]`. A scenario gets fresh
// contexts: `t.host()` (the page on `?ws`, the demo's vault) and `t.peer()`
// (the page on `?join&ws`, an empty vault), so the two sides are two
// browser contexts joined by the dev server's relay (`ws-relay.ts`), as the
// maintainer's two browsers are. See README.md for what a scenario must and
// must not do.
//
// One browser at a time, scenarios in sequence. A failed scenario records
// its error, a last screenshot of each side and the pages' console errors,
// and the run goes on. Output: a table on stdout, `tmp/scenarios/report.json`
// and the screenshots under `tmp/scenarios/<browser>[-dark]/<scenario>/`; the exit
// code is 1 on any failure.
//
// Browsers: `CHROMIUM_BIN` and `FIREFOX_BIN` name the executables (on this
// machine the wrappers in /work/bin; Playwright's own otherwise). Firefox's
// host is a persistent profile (`--ff-profile`; by default
// `ff-profile-scn-host-<port>`, per dev server port so two worktrees' runs
// never lock one profile), warmed once per run. Its peer is a fresh context
// of a second Firefox: `?join` restores nothing.
//
// Firefox's profiles live on tmpfs (/dev/shm) where there is one: Firefox's
// OPFS syncs the disk several times per file, and on this machine's disk
// (about 22 ms an fsync) the demo's first open took 90-180 s and each
// scenario 15-30 s; on tmpfs, 1.5 s and 6-7 s, as in Chromium.
// `--ff-disk` keeps them on disk (/work, and the system's temp directory),
// to see what a slow disk does.

import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeT } from './lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = path.resolve(here, '..')
const require = createRequire(path.join(pkg, 'package.json'))
const pw = require('playwright')

// ------------------------------------------------------------------------------
// Arguments
// ------------------------------------------------------------------------------

function parseArgs(argv) {
    const args = { browser: 'chromium', grep: null, url: 'http://127.0.0.1:5173/', keep: false, headed: false, dark: false, ffProfile: null, ffDisk: false }
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        const value = () => {
            const v = argv[++i]
            if (v === undefined) throw new Error(`${a} needs a value`)
            return v
        }
        if (a === '--browser') args.browser = value()
        else if (a === '--grep') args.grep = value()
        else if (a === '--url') args.url = value()
        else if (a === '--keep') args.keep = true
        else if (a === '--headed') args.headed = true
        else if (a === '--dark') args.dark = true
        else if (a === '--ff-profile') args.ffProfile = value()
        else if (a === '--ff-disk') args.ffDisk = true
        else if (a === '--help' || a === '-h') {
            console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(4, 8).join('\n').replace(/^\/\/ ?/gm, ''))
            process.exit(0)
        } else throw new Error(`Unknown argument ${a}`)
    }
    if (!['chromium', 'firefox', 'both'].includes(args.browser)) throw new Error(`--browser is chromium, firefox or both, not ${args.browser}`)
    if (!args.url.endsWith('/')) args.url += '/'
    return args
}

const args = parseArgs(process.argv.slice(2))
const OUT = path.join(pkg, 'tmp', 'scenarios')
const port = new URL(args.url).port || '80'
console.log(`scenarios against ${args.url}`)

// ------------------------------------------------------------------------------
// Diagnostics: what closed, crashed or grew, and when
// ------------------------------------------------------------------------------

// A suite that dies part-way (every later scenario failing in 0 s, the
// browser gone) leaves no trace in a scenario's own report. So every page,
// context and browser the runner makes is watched, and each `crash`,
// `close` and `disconnected` is written to `tmp/scenarios/events.log` with
// the scenario and step it happened in; every ten seconds a line there
// gives the machine's free memory, /dev/shm's use and the RSS and thread
// count of each browser the runner started (its process tree).
fs.mkdirSync(OUT, { recursive: true })
const EVENTS = path.join(OUT, 'events.log')
fs.writeFileSync(EVENTS, '')
const now = { browser: null, scenario: null, t: null }
const where = () => `${now.browser ?? '-'} ${now.scenario ?? '-'} [${now.t?.steps.at(-1) ?? '-'}]`
function event(what) {
    fs.appendFileSync(EVENTS, `${new Date().toISOString()} ${where()} ${what}\n`)
}
const watched = new WeakSet()
function watchPage(page, label) {
    if (watched.has(page)) return
    watched.add(page)
    const url = () => page.url().replace(args.url, '/').slice(0, 60)
    page.on('crash', () => {
        event(`CRASH page ${label} ${url()}`)
        console.log(`\n    !! ${label} page crashed (${url()})`)
    })
    page.on('close', () => event(`close page ${label} ${url()}`))
}
function watchContext(context, label) {
    if (watched.has(context)) return context
    watched.add(context)
    for (const page of context.pages()) watchPage(page, label)
    context.on('page', (page) => watchPage(page, label))
    context.on('close', () => event(`close context ${label}`))
    return context
}
/** Set when a browser goes away while the runner still needs it (a
 *  crash, a kill from outside): the engine is relaunched before the next
 *  scenario rather than every later scenario failing in 0 s. */
let closing = false
let browserGone = null
function watchBrowser(browser, label) {
    browser.on('disconnected', () => {
        event(`DISCONNECTED browser ${label}`)
        if (closing) return
        browserGone ??= `the ${label} browser went away (${where()})`
        console.log(`\n    !! the ${label} browser is gone`)
    })
    return browser
}

/** The process tree under this runner: per direct child (a browser), its
 *  processes' summed RSS (MB), threads and count. */
function processTree() {
    const procs = new Map()
    for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
        try {
            const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
            const field = (k) => status.match(new RegExp(`^${k}:\\s*(\\S+)`, 'm'))?.[1]
            procs.set(Number(pid), { ppid: Number(field('PPid')), rss: Number(field('VmRSS') ?? 0) / 1024, threads: Number(field('Threads') ?? 0), name: field('Name') })
        } catch {}
    }
    const rootOf = (pid) => {
        for (let p = pid, guard = 0; p && guard < 50; guard++) {
            const parent = procs.get(p)?.ppid
            if (parent === process.pid) return p
            p = parent
        }
        return null
    }
    const groups = new Map()
    for (const [pid, info] of procs) {
        const root = pid === process.pid ? null : rootOf(pid)
        if (!root) continue
        const g = groups.get(root) ?? { name: procs.get(root)?.name, rss: 0, threads: 0, n: 0 }
        g.rss += info.rss
        g.threads += info.threads
        g.n += 1
        groups.set(root, g)
    }
    return [...groups].map(([pid, g]) => `${g.name}#${pid} ${Math.round(g.rss)}MB/${g.threads}thr/${g.n}p`).join(' ')
}
function sample() {
    try {
        const mem = fs.readFileSync('/proc/meminfo', 'utf8')
        const kb = (k) => Number(mem.match(new RegExp(`^${k}:\\s*(\\d+)`, 'm'))?.[1] ?? 0)
        const shm = fs.statfsSync('/dev/shm')
        const shmUsed = ((shm.blocks - shm.bfree) * shm.bsize) / 2 ** 30
        event(`sample avail ${(kb('MemAvailable') / 2 ** 20).toFixed(1)}G shm ${shmUsed.toFixed(1)}G self ${Math.round(process.memoryUsage().rss / 2 ** 20)}MB ${processTree()}`)
    } catch (error) {
        event(`sample failed: ${error.message}`)
    }
}
const sampler = setInterval(sample, 10_000)
sampler.unref()

// ------------------------------------------------------------------------------
// Signals: a stop is a stop, not a dead browser
// ------------------------------------------------------------------------------

// A run is often wrapped in `timeout` (the agents' shell stops a command at
// ten minutes, so `timeout 590 pnpm scenarios …`). When it expires, the
// signal reaches this process; Playwright's own handler (`handleSIGTERM`,
// on by default) then killed the browsers and returned, and the runner
// went on: the scenario of the moment failed with "Target page, context
// or browser has been closed", every later one in 0 s, and the report read
// like a browser that died part-way. So the browsers are launched without
// Playwright's handlers, and the runner takes the signal itself: it says
// so, ends the scenario of the moment as interrupted, runs no more, writes
// the report (the rest marked not run) and exits 128 + the signal's number.
// A signal again, later, exits at once; one within two seconds is the
// same stop arriving twice (`timeout` signals the process group, and pnpm
// passes it on to this process as well).
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }
let interrupted = null
let interruptedAt = 0
let interrupt = () => {}
for (const signal of Object.keys(SIGNALS)) {
    process.on(signal, () => {
        if (interrupted) {
            if (Date.now() - interruptedAt > 2000) process.exit(128 + SIGNALS[signal])
            return
        }
        interrupted = signal
        interruptedAt = Date.now()
        event(`SIGNAL ${signal}: the run stops`)
        console.log(`\n    !! ${signal}: the run stops here (a \`timeout\` expiring?); the report marks the rest not run`)
        interrupt(signal)
    })
}
const noSignalHandlers = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }

// ------------------------------------------------------------------------------
// The scenarios, from every `*.scenario.mjs` here
// ------------------------------------------------------------------------------

const files = fs.readdirSync(here).filter((f) => f.endsWith('.scenario.mjs')).sort()
const all = []
for (const file of files) {
    const mod = await import(pathToFileURL(path.join(here, file)).href)
    for (const s of mod.scenarios ?? []) all.push({ ...s, file })
}
const wanted = all.filter((s) => !args.grep || s.name.includes(args.grep) || (s.tags ?? []).includes(args.grep))
if (!wanted.length) {
    console.error(`No scenario matches ${args.grep}`)
    process.exit(1)
}

// The dev server must be up: say so plainly rather than time out in a page.
try {
    const response = await fetch(args.url)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
} catch (error) {
    console.error(`No demo at ${args.url} (${error.message}). Start the dev server first (pnpm dev --port ${port}).`)
    process.exit(1)
}

// ------------------------------------------------------------------------------
// Browsers
// ------------------------------------------------------------------------------

const VIEWPORT = { width: 1400, height: 900 }

function executableOf(name) {
    const bin = name === 'chromium' ? process.env.CHROMIUM_BIN : process.env.FIREFOX_BIN
    return bin && fs.existsSync(bin) ? bin : undefined
}

/** What a context is opened with: the clipboard granted where the engine
 *  takes the permission (Chromium), so a real paste can be made. */
function contextOptions(name) {
    return { viewport: VIEWPORT, colorScheme: args.dark ? 'dark' : 'light', ...(name === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) }
}

function isWritableDir(dir) {
    try {
        fs.accessSync(dir, fs.constants.W_OK)
        return fs.statSync(dir).isDirectory()
    } catch {
        return false
    }
}

/** The browsers for one engine: `newHost()` and `newPeer()` give a fresh
 *  context each, `close()` ends them all. */
async function engine(name) {
    const type = pw[name]
    const executablePath = executableOf(name)
    const headless = !args.headed
    const launched = []
    const launch = async () => {
        const browser = watchBrowser(await type.launch({ executablePath, headless, ...noSignalHandlers }), `${name}#${launched.length}`)
        launched.push(browser)
        return browser
    }

    if (name === 'chromium') {
        const browser = await launch()
        return {
            newHost: async () => watchContext(await browser.newContext(contextOptions(name)), 'host'),
            newPeer: async () => watchContext(await browser.newContext(contextOptions(name)), 'peer'),
            close: async () => {
                closing = true
                for (const b of launched) await b.close().catch(() => {})
                closing = false
            },
        }
    }

    // Firefox: the host's profile persists (the snapshot restored once); a
    // persistent context is the whole browser, so each scenario gets a new
    // page in it, its own `sessionStorage` (so its own device key), with
    // the demo's seed files written afresh (the init script below), and
    // the pages of the scenario before it closed.
    const tmpfs = !args.ffDisk && isWritableDir('/dev/shm')
    // The peer's throwaway profile goes where Playwright makes it, the
    // system's temp directory, read when the browser is launched.
    if (tmpfs) process.env.TMPDIR = '/dev/shm'
    const dir = args.ffProfile ?? `${tmpfs ? '/dev/shm' : '/work'}/ff-profile-scn-host-${port}`
    fs.mkdirSync(dir, { recursive: true })
    const persistent = await type.launchPersistentContext(dir, { executablePath, headless, ...noSignalHandlers, viewport: VIEWPORT, colorScheme: args.dark ? 'dark' : 'light' })
    watchContext(persistent, 'host(persistent)')
    persistent.on('close', () => {
        if (closing) return
        browserGone ??= `the persistent Firefox (the host) went away (${where()})`
        console.log('\n    !! the persistent Firefox (the host) is gone')
    })
    const peerBrowser = await launch()
    // Firefox closes a persistent context's window with its last page, and
    // refuses new pages after: one page stays open (blank) for the run.
    const keeper = persistent.pages()[0] ?? (await persistent.newPage())
    let warmed = false
    const others = () => persistent.pages().filter((page) => page !== keeper)
    return {
        newHost: async () => {
            if (!warmed) {
                warmed = true
                const t0 = Date.now()
                process.stdout.write(`firefox: warming the host profile ${dir} … `)
                await keeper.goto(`${args.url}?ws`, { waitUntil: 'domcontentloaded' })
                await keeper.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 400_000 })
                console.log(`${Math.round((Date.now() - t0) / 1000)} s`)
                await keeper.goto('about:blank')
            }
            for (const page of others()) await page.close()
            // A context-like face over the persistent one: pages made by
            // `newPage`, closed with the scenario, the profile kept.
            return {
                newPage: () => persistent.newPage(),
                addInitScript: (...a) => persistent.addInitScript(...a),
                close: async () => {
                    for (const page of others()) await page.close().catch(() => {})
                },
            }
        },
        newPeer: async () => watchContext(await peerBrowser.newContext(contextOptions(name)), 'peer'),
        close: async () => {
            closing = true
            await persistent.close().catch(() => {})
            for (const b of launched) await b.close().catch(() => {})
            closing = false
        },
    }
}

// ------------------------------------------------------------------------------
// Running
// ------------------------------------------------------------------------------

const browsers = args.browser === 'both' ? ['chromium', 'firefox'] : [args.browser]
const results = []
fs.mkdirSync(OUT, { recursive: true })

const notRun = (browser, s, why) => ({ browser, name: s.name, file: s.file, ok: false, ms: 0, error: why, failures: [], shots: [], console: [], log: [], steps: [] })

for (const browserName of browsers) {
    const runnable = wanted.filter((s) => !s.browsers || s.browsers.includes(browserName))
    if (!runnable.length) continue
    if (interrupted) {
        for (const s of runnable) results.push(notRun(browserName, s, `not run: the run was stopped by ${interrupted}`))
        continue
    }
    let browsers_
    try {
        browsers_ = await engine(browserName)
    } catch (error) {
        for (const s of runnable) results.push(notRun(browserName, s, `launch: ${error.message}`))
        continue
    }
    for (const [index, scenario] of runnable.entries()) {
        if (interrupted) {
            for (const s of runnable.slice(index)) results.push(notRun(browserName, s, `not run: the run was stopped by ${interrupted}`))
            break
        }
        // A browser that went away during the scenario before (a crash, a
        // kill from outside) is relaunched, so it costs that one scenario.
        if (browserGone) {
            console.log(`    (relaunching ${browserName}: ${browserGone})`)
            event(`relaunch: ${browserGone}`)
            await browsers_.close()
            browserGone = null
            try {
                browsers_ = await engine(browserName)
            } catch (error) {
                for (const s of runnable.slice(index)) results.push(notRun(browserName, s, `relaunch: ${error.message}`))
                break
            }
        }
        // Dark runs (`--dark`: the demo follows the system's scheme) keep
        // their pictures apart from light ones.
        const dir = path.join(OUT, args.dark ? `${browserName}-dark` : browserName, scenario.name)
        if (!args.keep) fs.rmSync(dir, { recursive: true, force: true })
        fs.mkdirSync(dir, { recursive: true })
        const t = makeT({ browserName, url: args.url, dir, engine: browsers_, dark: args.dark })
        Object.assign(now, { browser: browserName, scenario: scenario.name, t })
        event('start')
        const t0 = Date.now()
        let error = null
        const limit = scenario.timeout ?? (browserName === 'firefox' ? 600_000 : 240_000)
        process.stdout.write(`${browserName} ${scenario.name} … `)
        try {
            let timer
            await Promise.race([
                scenario.run(t),
                new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${limit / 1000} s`)), limit))),
                new Promise((_, reject) => (interrupt = (signal) => reject(new Error(`interrupted by ${signal}: the run was stopped`)))),
            ]).finally(() => {
                clearTimeout(timer)
                interrupt = () => {}
            })
        } catch (e) {
            error = e
        }
        // Say where an error came from when the browser went away under it.
        if (browserGone && error) error = new Error(`${browserGone}: ${error.message}`, { cause: error })
        // A failure leaves a last picture of each side.
        if (error || t.failures.length) await t.lastShots().catch(() => {})
        await t.close().catch(() => {})
        const ms = Date.now() - t0
        event(`end ${error ? `error ${String(error.message ?? error).split('\n')[0]}` : `${t.failures.length} failures`}`)
        const ok = !error && !t.failures.length
        console.log(`${ok ? 'ok' : 'FAILED'} (${(ms / 1000).toFixed(1)} s)`)
        if (error) console.log(`    error: ${String(error.stack ?? error).split('\n').slice(0, 3).join('\n    ')}`)
        for (const f of t.failures) console.log(`    ✗ ${f.step ? `[${f.step}] ` : ''}${f.message}`)
        results.push({
            browser: browserName,
            name: scenario.name,
            file: scenario.file,
            ok,
            ms,
            error: error ? String(error.stack ?? error) : null,
            failures: t.failures,
            steps: t.steps,
            log: t.lines,
            shots: t.shotFiles.map((s) => path.relative(pkg, s)),
            console: t.consoleErrors,
        })
    }
    await browsers_.close()
}

// ------------------------------------------------------------------------------
// Report
// ------------------------------------------------------------------------------

fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ url: args.url, at: new Date().toISOString(), results }, null, 2))
const verdict = (r) => (r.ok ? 'ok' : /^not run/.test(r.error ?? '') ? 'not run' : /^Error: interrupted by/.test(r.error ?? '') ? 'stopped' : 'FAILED')
const rows = results.map((r) => [r.browser, r.name, verdict(r), `${(r.ms / 1000).toFixed(1)} s`, r.ok ? '' : `${r.failures.length} assertion${r.failures.length === 1 ? '' : 's'}${r.error ? ', error' : ''}`])
const widths = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((row) => row[i].length), ['browser', 'scenario', 'result', 'time', 'failed'][i].length))
const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ')
console.log('')
console.log(line(['browser', 'scenario', 'result', 'time', 'failed']))
for (const row of rows) console.log(line(row))
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed · ${path.relative(process.cwd(), path.join(OUT, 'report.json'))}`)
if (interrupted) console.log(`stopped by ${interrupted}: ${results.filter((r) => /^not run/.test(r.error ?? '')).length} scenarios not run`)
process.exit(interrupted ? 128 + SIGNALS[interrupted] : results.every((r) => r.ok) ? 0 : 1)
