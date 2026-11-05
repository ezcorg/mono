#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The scenario runner: the demo driven as the maintainer drives it
// ==============================================================================
//
//   pnpm scenarios [--browser chromium|firefox|both] [--grep <name|tag>]
//                  [--workers N] [--slow] [--acceptance] [--url http://127.0.0.1:5173/]
//                  [--out <dir>] [--keep] [--headed] [--dark] [--ff-disk]
//                  [--rerun <dir of an earlier run>]
//
// Each `scenarios/*.scenario.mjs` exports `scenarios = [{ name, tags?,
// browsers?, timeout?, slow?, solo?, timing?, run: async (t) => {} }]`. A
// scenario gets fresh contexts: `t.host()` (the page on `?ws`, the demo's
// vault) and `t.peer()` (the page on `?join&ws`, an empty vault), so the two
// sides are two browser contexts joined by the dev server's relay
// (`ws-relay.ts`), as the maintainer's two browsers are. See README.md for
// what a scenario must and must not do.
//
// How a run is laid out (operator message m8: the suite made cheap):
//
// - Both engines at once, and within an engine `--workers` workers (by
//   default a sixth of the cores each: what this VM sustains), every worker a browser of its own
//   taking scenarios off the engine's queue. Scenarios are isolated by
//   construction: fresh contexts, a device key per page (sessionStorage),
//   so the relay's connections (keyed by device identity) of two scenarios
//   never meet.
// - The longest scenarios go first (by the last run's times, read from the
//   report), so the queue does not end on one long tail.
// - `slow` scenarios (the one real-time proof of each timing window) run
//   only with `--slow` or when `--grep` names them; `solo` ones (a scenario
//   that needs the machine to itself) run after every pool has drained,
//   one at a time.
// - `open: '<why>'`: a scenario that fails on an editor bug recorded for
//   the stream that fixes it. It runs and is reported apart ("open"); its
//   failure does not fail the run, and its passing is said, so the marker
//   can go.
// - No screenshots unless `--acceptance` (every `t.shot`) or a scenario
//   fails (a last one of each side).
//
// Firefox: every context is fresh, as in Chromium. The profile Playwright
// makes for a launched Firefox lives in the system's temp directory, which
// the runner points at tmpfs (/dev/shm) where there is one: Firefox's OPFS
// syncs the disk several times per file, and on this machine's disk (about
// 22 ms an fsync) the demo's first open took 90-180 s; on tmpfs a fresh
// context opens the host page in about 2 s (measured, m3-fast-suite.md), so
// the persistent host profile the runner used to keep (and warm, and share
// between scenarios) is gone. `--ff-disk` keeps the temp directory as it is.
//
// Output: a line per scenario as it ends, then a table, the ten slowest, the
// wall and CPU time; `<out>/report.json`, and screenshots under
// `<out>/<browser>[-dark]/<scenario>/`. The exit code is 1 on any failure.
// `--out` defaults to `tmp/scenarios`.
//
// `--rerun <dir>`: only the scenarios that failed (not the `open` ones) in
// `<dir>/report.json`, each in the engine it failed in. The suite's load
// intermittents (SESSION.md) pass alone, so a failure counts once it fails
// again on its own: CI runs the suite, then `--rerun` its out dir with
// `--workers 1` (src/scripts/check-editor-scenarios.sh).

import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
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

// Workers per engine by default: a sixth of the cores (2 on this 12-core
// VM). Measured on it (m3-fast-suite.md): 4 per engine finished in 10.5
// min but the load broke 16 scenarios (the typing peer losing its own
// words, menus late: the editor under load, SESSION.md), 3 in 11.8 min with
// 7, 2 in 15.6 min with none beyond the open ones.
const DEFAULT_WORKERS = Math.max(1, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 6))

function parseArgs(argv) {
    const args = { browser: 'both', grep: null, url: 'http://127.0.0.1:5173/', keep: false, headed: false, dark: false, ffDisk: false, workers: DEFAULT_WORKERS, slow: false, acceptance: false, out: null, rerun: null }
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
        else if (a === '--workers') args.workers = Math.max(1, Number(value()) || 1)
        else if (a === '--slow') args.slow = true
        else if (a === '--acceptance') args.acceptance = true
        else if (a === '--out') args.out = value()
        else if (a === '--keep') args.keep = true
        else if (a === '--headed') args.headed = true
        else if (a === '--dark') args.dark = true
        else if (a === '--ff-disk') args.ffDisk = true
        else if (a === '--rerun') args.rerun = value()
        else if (a === '--help' || a === '-h') {
            // The usage block in the header above: the four lines from "pnpm scenarios"
            // (found by content, so a line added above it, such as the SPDX one, does not shift it).
            const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n')
            const from = lines.findIndex((l) => l.startsWith('//   pnpm scenarios'))
            console.log(lines.slice(from, from + 5).join('\n').replace(/^\/\/ ?/gm, ''))
            process.exit(0)
        } else throw new Error(`Unknown argument ${a}`)
    }
    if (!['chromium', 'firefox', 'both'].includes(args.browser)) throw new Error(`--browser is chromium, firefox or both, not ${args.browser}`)
    if (!args.url.endsWith('/')) args.url += '/'
    return args
}

const args = parseArgs(process.argv.slice(2))
const OUT = path.resolve(pkg, args.out ?? path.join('tmp', 'scenarios'))
const port = new URL(args.url).port || '80'
const started = Date.now()
console.log(`scenarios against ${args.url}, ${args.workers} worker${args.workers === 1 ? '' : 's'} per engine${args.acceptance ? ', acceptance (every step shot)' : ''}`)

// ------------------------------------------------------------------------------
// Diagnostics: what closed, crashed or grew, and when
// ------------------------------------------------------------------------------

// A suite that dies part-way leaves no trace in a scenario's own report. So
// every page, context and browser the runner makes is watched, and each
// `crash`, `close` and `disconnected` is written to `<out>/events.log` with
// the worker, scenario and step it happened in; every ten seconds a line
// there gives the machine's free memory, /dev/shm's use and the RSS and
// thread count of each browser the runner started (its process tree).
fs.mkdirSync(OUT, { recursive: true })
const EVENTS = path.join(OUT, 'events.log')
fs.writeFileSync(EVENTS, '')
function event(worker, what) {
    const where = worker ? `${worker.label} ${worker.scenario ?? '-'} [${worker.t?.steps.at(-1) ?? '-'}]` : '-'
    fs.appendFileSync(EVENTS, `${new Date().toISOString()} ${where} ${what}\n`)
}
const watched = new WeakSet()
function watchPage(worker, page, label) {
    if (watched.has(page)) return
    watched.add(page)
    const url = () => page.url().replace(args.url, '/').slice(0, 60)
    page.on('crash', () => {
        event(worker, `CRASH page ${label} ${url()}`)
        console.log(`\n    !! ${worker.label}: ${label} page crashed (${url()})`)
    })
    page.on('close', () => event(worker, `close page ${label} ${url()}`))
}
function watchContext(worker, context, label) {
    if (watched.has(context)) return context
    watched.add(context)
    for (const page of context.pages()) watchPage(worker, page, label)
    context.on('page', (page) => watchPage(worker, page, label))
    context.on('close', () => event(worker, `close context ${label}`))
    return context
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
        event(null, `sample avail ${(kb('MemAvailable') / 2 ** 20).toFixed(1)}G shm ${shmUsed.toFixed(1)}G self ${Math.round(process.memoryUsage().rss / 2 ** 20)}MB ${processTree()}`)
    } catch (error) {
        event(null, `sample failed: ${error.message}`)
    }
}
const sampler = setInterval(sample, 10_000)
sampler.unref()

/** This process's CPU time and its reaped children's (the browsers, once
 *  closed), in seconds: /proc/self/stat's utime, stime, cutime, cstime. */
function cpuSeconds() {
    try {
        const fields = fs.readFileSync('/proc/self/stat', 'utf8').replace(/^.*\) /, '').split(' ')
        const ticks = [11, 12, 13, 14].reduce((sum, i) => sum + Number(fields[i]), 0)
        return ticks / 100
    } catch {
        return null
    }
}

// ------------------------------------------------------------------------------
// Signals: a stop is a stop, not a dead browser
// ------------------------------------------------------------------------------

// A run is often wrapped in `timeout`. When it expires, the signal reaches
// this process; Playwright's own handler (`handleSIGTERM`, on by default)
// would kill the browsers and return, and the run would go on with every
// later scenario failing in 0 s. So the browsers are launched without
// Playwright's handlers and the runner takes the signal itself: it says so,
// ends the scenarios of the moment as interrupted, runs no more, writes the
// report (the rest marked not run) and exits 128 + the signal's number. A
// signal again, later, exits at once; one within two seconds is the same
// stop arriving twice (`timeout` signals the process group, and pnpm passes
// it on as well).
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }
let interrupted = null
let interruptedAt = 0
const interrupts = new Set()
for (const signal of Object.keys(SIGNALS)) {
    process.on(signal, () => {
        if (interrupted) {
            if (Date.now() - interruptedAt > 2000) process.exit(128 + SIGNALS[signal])
            return
        }
        interrupted = signal
        interruptedAt = Date.now()
        event(null, `SIGNAL ${signal}: the run stops`)
        console.log(`\n    !! ${signal}: the run stops here (a \`timeout\` expiring?); the report marks the rest not run`)
        for (const stop of interrupts) stop(signal)
    })
}
const noSignalHandlers = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }

// A scenario's stray promise must not end the suite, nor pass unseen. A
// `waitForEvent` set up before an action that then throws is left pending;
// when the runner closes that scenario's context it rejects with no one
// listening, and Node's default for an unhandled rejection is to exit: the
// whole run died so, with no report, on accept-idb's export under load
// (m4-ci.md). So the runner takes the rejection itself, and it counts:
//
// - It is charged to every scenario running at that moment (a worker keeps
//   its scenario until a turn of the event loop after its contexts closed,
//   which is when such a rejection arrives), and each of them fails, with
//   the rejection among its failures, even one that had passed. Node does
//   not say which promise chain a rejection came from, so with several
//   workers an innocent neighbour may be charged too; the rerun (one
//   engine, one worker: one scenario running) settles which.
// - One with no scenario running (between scenarios) fails the run.
// - Every one is in `report.json` (`strays`) and the summary line.
const strays = []
const running = new Set()
process.on('unhandledRejection', (error) => {
    const what = String(error?.message ?? error).split('\n')[0]
    const during = [...running]
    for (const current of during) current.strays.push(what)
    strays.push({ at: new Date().toISOString(), message: what, scenarios: during.map((c) => `${c.engine} ${c.name}`) })
    event(null, `UNHANDLED REJECTION during ${during.map((c) => `${c.engine} ${c.name}`).join(', ') || 'no scenario'}: ${what}`)
    console.log(`\n    !! a stray promise rejected (${during.length ? `charged to ${during.map((c) => `${c.engine} ${c.name}`).join(', ')}` : 'no scenario running: the run fails'}): ${what}`)
})

// ------------------------------------------------------------------------------
// The scenarios, from every `*.scenario.mjs` here
// ------------------------------------------------------------------------------

const files = fs.readdirSync(here).filter((f) => f.endsWith('.scenario.mjs')).sort()
const all = []
for (const file of files) {
    const mod = await import(pathToFileURL(path.join(here, file)).href)
    for (const s of mod.scenarios ?? []) all.push({ ...s, file, slow: !!(s.slow || s.tags?.includes('slow')), solo: !!(s.solo || s.tags?.includes('solo')) })
}
const names = new Set()
for (const s of all) {
    if (names.has(s.name)) throw new Error(`Two scenarios are named ${s.name}`)
    names.add(s.name)
}
// `--rerun`: the `<engine> <name>` pairs that failed in the earlier run.
let rerun = null
if (args.rerun) {
    const report = JSON.parse(fs.readFileSync(path.resolve(pkg, args.rerun, 'report.json'), 'utf8'))
    const earlier = report.results ?? []
    // A stray rejection outside any scenario cannot be rerun: it stands.
    const outside = (report.strays ?? []).filter((s) => !s.scenarios.length)
    if (outside.length) {
        console.log(`${args.rerun} had ${outside.length} stray rejection${outside.length === 1 ? '' : 's'} outside any scenario, which no rerun clears: ${outside.map((s) => s.message).join('; ')}`)
        process.exit(1)
    }
    // Only the engines of this run (`--browser`), so that one engine's
    // rerun of a two-engine report finds nothing to do when only the other
    // failed.
    const inRun = (browser) => args.browser === 'both' || args.browser === browser
    rerun = new Set(earlier.filter((r) => !r.ok && !r.open && inRun(r.browser)).map((r) => `${r.browser} ${r.name}`))
    if (!rerun.size) {
        console.log(`nothing failed in ${args.rerun}: nothing to rerun`)
        process.exit(0)
    }
    console.log(`rerunning ${rerun.size} failed in ${args.rerun}: ${[...rerun].join(', ')}`)
}
const rerunNames = rerun && new Set([...rerun].map((key) => key.slice(key.indexOf(' ') + 1)))
const matches = (s) => (!args.grep || s.name.includes(args.grep) || (s.tags ?? []).includes(args.grep) || s.file.includes(args.grep)) && (!rerunNames || rerunNames.has(s.name))
// A slow scenario runs with `--slow`, or when the grep names it exactly
// (or, with `--rerun`, when it failed: it ran then).
const wanted = all.filter((s) => matches(s) && (!s.slow || args.slow || s.name === args.grep || rerunNames))
const skippedSlow = all.filter((s) => matches(s) && s.slow && !wanted.includes(s))
if (!wanted.length) {
    console.error(`No scenario matches ${args.grep}${skippedSlow.length ? ` (${skippedSlow.length} slow: --slow)` : ''}`)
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

// The last run's times, to start the longest first.
const lastTimes = new Map()
try {
    for (const r of JSON.parse(fs.readFileSync(path.join(OUT, 'report.json'), 'utf8')).results ?? []) if (r.ms) lastTimes.set(`${r.browser} ${r.name}`, r.ms)
} catch {}

// ------------------------------------------------------------------------------
// Browsers: one per worker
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

// Firefox's launched profile goes to the system's temp directory, read when
// the browser is launched: tmpfs, unless `--ff-disk`.
if (!args.ffDisk && isWritableDir('/dev/shm')) process.env.TMPDIR = '/dev/shm'

/** A worker's browser: `newContext(side)` gives a fresh context, `close()`
 *  ends the browser. `gone` is set when the browser goes away while the
 *  worker still needs it (a crash, a kill from outside): the worker
 *  relaunches it before its next scenario. */
async function launchFor(worker) {
    const type = pw[worker.engine]
    const browser = await type.launch({ executablePath: executableOf(worker.engine), headless: !args.headed, ...noSignalHandlers })
    const handle = {
        gone: null,
        closing: false,
        newContext: async (side) => watchContext(worker, await browser.newContext(contextOptions(worker.engine)), side),
        close: async () => {
            handle.closing = true
            await browser.close().catch(() => {})
        },
    }
    browser.on('disconnected', () => {
        event(worker, 'DISCONNECTED browser')
        if (handle.closing) return
        handle.gone ??= `the ${worker.label} browser went away (${worker.scenario ?? 'between scenarios'})`
        console.log(`\n    !! the ${worker.label} browser is gone`)
    })
    return handle
}

// ------------------------------------------------------------------------------
// Running: a queue per engine, workers taking from it
// ------------------------------------------------------------------------------

const engines = args.browser === 'both' ? ['chromium', 'firefox'] : [args.browser]
const results = []
const notRun = (engine, s, why) => ({ browser: engine, name: s.name, file: s.file, ok: false, ms: 0, error: why, failures: [], shots: [], console: [], log: [], steps: [], worker: null })

/** One scenario in a worker's browser: its `t`, the race against its time
 *  limit and a stop, the result recorded. */
async function runOne(worker, scenario) {
    if (interrupted) {
        results.push(notRun(worker.engine, scenario, `not run: the run was stopped by ${interrupted}`))
        return
    }
    if (!worker.browser || worker.browser.gone) {
        if (worker.browser) {
            console.log(`    (relaunching ${worker.label}: ${worker.browser.gone})`)
            event(worker, `relaunch: ${worker.browser.gone}`)
            await worker.browser.close()
        }
        try {
            worker.browser = await launchFor(worker)
        } catch (error) {
            worker.browser = null
            results.push(notRun(worker.engine, scenario, `launch: ${error.message}`))
            return
        }
    }
    // Dark runs keep their pictures apart from light ones.
    const dir = path.join(OUT, args.dark ? `${worker.engine}-dark` : worker.engine, scenario.name)
    if (!args.keep) fs.rmSync(dir, { recursive: true, force: true })
    const t = makeT({ browserName: worker.engine, url: args.url, dir, browser: worker.browser, dark: args.dark, acceptance: args.acceptance, timing: scenario.timing ?? 'fast' })
    Object.assign(worker, { scenario: scenario.name, t })
    const current = { engine: worker.engine, name: scenario.name, strays: [] }
    running.add(current)
    event(worker, 'start')
    const t0 = Date.now()
    let error = null
    const limit = scenario.timeout ?? (scenario.slow ? 300_000 : worker.engine === 'firefox' ? 120_000 : 90_000)
    let stop
    try {
        let timer
        await Promise.race([
            scenario.run(t),
            new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${limit / 1000} s`)), limit))),
            new Promise((_, reject) => interrupts.add((stop = (signal) => reject(new Error(`interrupted by ${signal}: the run was stopped`))))),
        ]).finally(() => {
            clearTimeout(timer)
            interrupts.delete(stop)
        })
    } catch (e) {
        error = e
    }
    const gone = worker.browser.gone
    if (gone && error) error = new Error(`${gone}: ${error.message}`, { cause: error })
    // A failure leaves a last picture of each side.
    if (error || t.failures.length) await t.lastShots().catch(() => {})
    await t.close().catch(() => {})
    // A rejection its closed contexts caused arrives after this turn: the
    // scenario stays the current one until the next.
    await new Promise((resolve) => setImmediate(resolve))
    running.delete(current)
    for (const message of current.strays) t.failures.push({ step: 'a stray promise', message: `rejected with no one listening: ${message}` })
    const ms = Date.now() - t0
    event(worker, `end ${error ? `error ${String(error.message ?? error).split('\n')[0]}` : `${t.failures.length} failures`}`)
    const ok = !error && !t.failures.length
    const over = ok && !scenario.slow && ms > 20_000 ? '  (over 20 s)' : ''
    const lines = [`${worker.label} ${scenario.name} ${ok ? (scenario.open ? 'ok (open: passes now)' : 'ok') : scenario.open ? 'FAILED (open)' : 'FAILED'} (${(ms / 1000).toFixed(1)} s)${over}`]
    if (error) lines.push(`    error: ${String(error.stack ?? error).split('\n').slice(0, 3).join('\n    ')}`)
    for (const f of t.failures) lines.push(`    ✗ ${f.step ? `[${f.step}] ` : ''}${f.message}`)
    console.log(lines.join('\n'))
    results.push({
        browser: worker.engine,
        name: scenario.name,
        file: scenario.file,
        worker: worker.label,
        slow: scenario.slow,
        open: scenario.open ?? null,
        ok,
        ms,
        error: error ? String(error.stack ?? error) : null,
        failures: t.failures,
        steps: t.steps,
        log: t.lines,
        shots: t.shotFiles.map((s) => path.relative(pkg, s)),
        console: t.consoleErrors,
    })
    Object.assign(worker, { scenario: null, t: null })
}

/** `count` workers of `engine` taking scenarios off `queue` until it is
 *  empty; each closes its browser at the end. */
async function pool(engine, queue, count) {
    const workers = Array.from({ length: Math.min(count, queue.length) }, (_, i) => ({ engine, label: `${engine}#${i + 1}`, browser: null, scenario: null, t: null }))
    await Promise.all(
        workers.map(async (worker) => {
            for (let s = queue.shift(); s; s = queue.shift()) await runOne(worker, s)
            await worker.browser?.close()
        }),
    )
}

const byEngine = new Map(engines.map((engine) => [engine, wanted.filter((s) => (!s.browsers || s.browsers.includes(engine)) && (!rerun || rerun.has(`${engine} ${s.name}`)))]))
const longestFirst = (engine) => (a, b) => (lastTimes.get(`${engine} ${b.name}`) ?? 30_000) - (lastTimes.get(`${engine} ${a.name}`) ?? 30_000)
await Promise.all(engines.map((engine) => pool(engine, byEngine.get(engine).filter((s) => !s.solo).sort(longestFirst(engine)), args.workers)))
// The scenarios that need the machine to themselves, one at a time.
for (const engine of engines) for (const s of byEngine.get(engine).filter((s) => s.solo)) await pool(engine, [s], 1)

// ------------------------------------------------------------------------------
// Report
// ------------------------------------------------------------------------------

const wall = Date.now() - started
const cpu = cpuSeconds()
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ url: args.url, at: new Date().toISOString(), workers: args.workers, wallMs: wall, cpuS: cpu, results, strays }, null, 2))
const verdict = (r) => (r.ok ? 'ok' : r.open && !/^not run|^Error: interrupted/.test(r.error ?? '') ? 'open' : /^not run/.test(r.error ?? '') ? 'not run' : /^Error: interrupted by/.test(r.error ?? '') ? 'stopped' : 'FAILED')
const sorted = [...results].sort((a, b) => a.browser.localeCompare(b.browser) || a.file.localeCompare(b.file) || a.name.localeCompare(b.name))
const rows = sorted.map((r) => [r.browser, r.name, verdict(r), `${(r.ms / 1000).toFixed(1)} s`, r.ok ? '' : `${r.failures.length} assertion${r.failures.length === 1 ? '' : 's'}${r.error ? ', error' : ''}`])
const widths = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((row) => row[i].length), ['browser', 'scenario', 'result', 'time', 'failed'][i].length))
const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ')
console.log('')
console.log(line(['browser', 'scenario', 'result', 'time', 'failed']))
for (const row of rows) console.log(line(row))
console.log('\nthe ten slowest:')
for (const r of [...results].sort((a, b) => b.ms - a.ms).slice(0, 10)) console.log(`  ${(r.ms / 1000).toFixed(1).padStart(6)} s  ${r.browser} ${r.name}${r.slow ? ' (slow)' : ''}`)
const opens = results.filter((r) => r.open)
if (opens.length) {
    console.log('\nopen (editor bugs, not failing the run):')
    for (const r of opens) console.log(`  ${r.ok ? 'passes now' : 'fails'}  ${r.browser} ${r.name}: ${r.open}`)
}
const over = results.filter((r) => !r.slow && r.ms > 20_000)
if (over.length) console.log(`over 20 s and not marked slow: ${over.map((r) => `${r.browser} ${r.name}`).join(', ')}`)
const minutes = (ms) => `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`
const gate = results.filter((r) => !r.open)
const outside = strays.filter((s) => !s.scenarios.length)
const strayNote = strays.length ? `, ${strays.length} stray rejection${strays.length === 1 ? '' : 's'} (${outside.length} outside any scenario)` : ''
console.log(`\n${gate.filter((r) => r.ok).length}/${gate.length} passed (and ${opens.filter((r) => r.ok).length}/${opens.length} open ones)${strayNote} in ${minutes(wall)} wall, ${cpu === null ? '?' : minutes(cpu * 1000)} CPU (runner and browsers), scenarios summed ${minutes(results.reduce((s, r) => s + r.ms, 0))} · ${path.relative(process.cwd(), path.join(OUT, 'report.json'))}`)
if (skippedSlow.length) console.log(`${skippedSlow.length} slow scenario${skippedSlow.length === 1 ? '' : 's'} not run (--slow): ${skippedSlow.map((s) => s.name).join(', ')}`)
if (interrupted) console.log(`stopped by ${interrupted}: ${results.filter((r) => /^not run/.test(r.error ?? '')).length} scenarios not run`)
process.exit(interrupted ? 128 + SIGNALS[interrupted] : gate.every((r) => r.ok) && !outside.length ? 0 : 1)
