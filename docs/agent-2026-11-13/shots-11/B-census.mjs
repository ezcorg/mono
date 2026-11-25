// SPDX-License-Identifier: AGPL-3.0-only
// Item B's census: how many visible lines the chrome draws in each design
// (`lines`, today's; `none`, borderless), which of them `none` keeps and
// why (mission 11).
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node B-census.mjs --base http://127.0.0.1:5182/ \
//       [--scene menu,palette] [--narrow] [--theme dark] [--json out.json] [--jobs 4]
//
// It opens every scene of the capture script (B.mjs) in each design and
// theme, and wherever the scene would take a picture it walks the page and
// counts the elements that draw a line: a border side with a width and a
// colour that shows against the element's ground and against what is
// behind it, an outline, a blur-less box-shadow used as a line (inset or
// spread), an `<hr>`, and a separator element a pixel tall or wide. What
// counts as a line, and the list of lines `none` keeps with their reasons,
// is `src/typescript/markdown-editor/scripts/visible-lines.mjs`, which the
// browser suite (`borderless.test.ts`) uses too.
//
// The table: one row a component (an element's first class of the
// editor's), the elements that draw a line in `lines` and in `none`
// (summed over the scenes' states and the two themes), and for those still
// drawn in `none` the reason they are kept. A row with a count in `none`
// and no reason is a finding; the script exits 1 on any.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONDITIONS, NOTE, flag, launch, open, opt, wanted } from './B-lib.mjs'
import { SCENES } from './B.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const { KEPT, visibleLines } = await import(path.resolve(here, '../../../src/typescript/markdown-editor/scripts/visible-lines.mjs'))

const narrow = flag('--narrow')
const theme = opt('--theme', '')
const conditions = CONDITIONS.filter((c) => !theme || c.theme === theme)
const jobs = Number(opt('--jobs', '3'))

/** component → kind → { lines, none, kept: Set<reason>, unkept: [where] } */
const table = new Map()
const failed = []
const browser = await launch()
const work = []
// 1400 wide, and 700 for the scenes that exist only narrow (the drawer),
// or for all of them with `--narrow`.
for (const scene of SCENES.filter((s) => wanted(s.name))) for (const condition of conditions.filter((c) => narrow || c.width >= 1000 || scene.wide === false)) if ((scene.narrow !== false || condition.width >= 1000) && (scene.wide !== false || condition.width < 1000)) work.push({ scene, condition })

const one = async ({ scene, condition }) => {
    let context
    try {
        const opened = await open(browser, condition, { note: scene.note ?? NOTE, query: scene.query, screen: scene.screen })
        context = opened.context
        // Where the capture takes a picture, the census counts.
        const count = async (state) => {
            const found = await opened.page.evaluate(`(${visibleLines.toString()})(${JSON.stringify(KEPT)})`)
            for (const line of found) {
                // The demo page's own dressing (its window's three lights)
                // is no part of the editor: left out of the count.
                if (line.kept?.startsWith('the demo page')) continue
                const key = `${line.component}\t${line.kind}`
                const row = table.get(key) ?? { lines: 0, none: 0, kept: new Set(), unkept: [] }
                row[condition.design]++
                if (condition.design === 'none') {
                    if (line.kept) row.kept.add(line.kept)
                    else row.unkept.push(`${scene.name}${state ? `-${state}` : ''} ${condition.tag} at ${line.where}`)
                }
                table.set(key, row)
            }
        }
        await scene.run(opened.page, condition, count)
    } catch (error) {
        failed.push(`${scene.name} ${condition.tag}: ${String(error.message).split('\n')[0]}`)
    } finally {
        await context?.close().catch(() => {})
    }
}
await Promise.all(Array.from({ length: jobs }, async () => { while (work.length) await one(work.shift()) }))
await browser.close()

// ------------------------------------------------------------------------------
// The table
// ------------------------------------------------------------------------------

const rows = [...table.entries()].map(([key, row]) => ({ component: key.split('\t')[0], kind: key.split('\t')[1], ...row })).sort((a, b) => b.lines - a.lines || b.none - a.none || a.component.localeCompare(b.component))
const total = (design) => rows.reduce((sum, row) => sum + row[design], 0)
const out = []
out.push(`| component | line | \`lines\` | \`none\` | kept in \`none\` because |`)
out.push('|---|---|---:|---:|---|')
for (const row of rows) {
    const why = row.none === 0 ? '' : [...row.kept].join('; ') + (row.unkept.length ? `${row.kept.size ? '; ' : ''}**NOT IN THE KEPT LIST** (${row.unkept.length})` : '')
    out.push(`| \`${row.component}\` | ${row.kind} | ${row.lines} | ${row.none} | ${why} |`)
}
out.push(`| **all** | | **${total('lines')}** | **${total('none')}** | |`)
console.log(out.join('\n'))
console.log(`\nBoth themes (${[...new Set(conditions.map((c) => c.theme))].join(', ')}), ${narrow ? '1400 and 700px' : '1400px (700 for the scenes that are only narrow)'}, ${SCENES.filter((s) => wanted(s.name)).length} scenes, every state each is shot in.`)

const findings = rows.filter((row) => row.unkept.length)
if (findings.length) {
    console.log('\nLines drawn in `none` that are not in the kept list:')
    for (const row of findings) console.log(`  ${row.component} (${row.kind}): ${row.unkept.slice(0, 4).join(' | ')}${row.unkept.length > 4 ? ` … ${row.unkept.length - 4} more` : ''}`)
}
if (failed.length) console.log(`\n${failed.length} scene(s) failed:\n  ${failed.join('\n  ')}`)
const json = opt('--json', '')
if (json) fs.writeFileSync(json, JSON.stringify(rows.map((row) => ({ ...row, kept: [...row.kept] })), null, 1))
process.exitCode = findings.length || failed.length ? 1 : 0
