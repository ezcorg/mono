// SPDX-License-Identifier: AGPL-3.0-only
// Seed the capture profile's vault (vault.mjs) through the demo's own vault,
// so the indexes (links, comments, search) take the files in as a person's
// would. The main note's day of edits is written under Playwright's clock,
// one version at each time of `day`, so the history panel has a day to show.
//
//   node seed.mjs            (the demo on DEMO_URL; the profile is wiped)
import fs from 'node:fs'
import { launch, openWorkspace, PROFILE, settle } from './lib.mjs'
import { files, comments, day, MAIN, DOODLE } from './vault.mjs'

fs.rmSync(PROFILE, { recursive: true, force: true })
const context = await launch()
const page = context.pages()[0] ?? (await context.newPage())
// The clock first, before the demo's scripts read `Date`: the version log
// takes `Date.now` when it is made.
await page.clock.install({ time: new Date('2026-11-17T07:30:00Z') })
await openWorkspace(context)

// The store makes no folders by itself: each parent first, one level at a
// time (one that is there already is not an error worth stopping for).
const write = (path, text) =>
    page.evaluate(async ([p, t]) => {
        const fs = window.editor.storage.persistence.options.fs
        const parts = p.split('/').slice(0, -1)
        for (let i = 1; i <= parts.length; i++) {
            const dir = parts.slice(0, i).join('/')
            if (!(await fs.exists(dir))) await fs.mkdir(dir, { recursive: false })
        }
        await fs.writeFile(p, t)
    }, [path, text])
for (const [path, text] of Object.entries(files)) if (path !== MAIN) await write(path, text)
for (const [path, text] of Object.entries(comments)) await write(path, text)
// The demo's saves do not go through the version log (it is given to the
// history alone, which records each save by asking the log for the file's
// head): so each state is written, then the head asked for, as the panel
// does after a save.
for (const [time, text] of day) {
    await page.clock.setSystemTime(new Date(`${time}Z`))
    await write(MAIN, text)
    await page.evaluate((p) => window.editor.storage.historyPanel.log.head(p), MAIN)
}
await settle(page, 1000)
const count = await page.evaluate(() => window.editor.storage.persistence.options.fs.readdir?.('') ?? null).catch(() => null)
console.log('seeded', Object.keys(files).length, 'files and', Object.keys(comments).length, 'comment files; root:', JSON.stringify(count))
await context.close()
void DOODLE
