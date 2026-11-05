// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Tables as GFM writes them: tiptap-markdown's serializer, except that every
 * cell is written and nothing is ever lost. Its version skipped a cell with
 * no text of its own, so a cell holding only a footnote reference or an
 * image without alt text came back empty, and wrote a table it could not
 * express (a cell holding two blocks, which Enter in a cell makes; a table
 * whose first row is not all headers; a spanning cell) as the text
 * `[table]`, which is where the table went on the next save.
 *
 * GFM has one line a cell, a header row and no spans. A cell's blocks are
 * written on that line separated by spaces; a table without a header row
 * gets an empty one, so its rows all stay rows; a span is written as the
 * cell's text, its reach given up. What the syntax cannot say is lost, the
 * words never are.
 *
 * A table also comes back as it was typed: each row keeps the line it was
 * read from (`source`), and the table its delimiter row (`delimiter`), and
 * a row whose cells are still what that line says is written as that line,
 * its padding and pipes as they were. The delimiter row says each column's
 * alignment (`:---`, `:---:`, `---:`), which the cells carry as `align`.
 */
import { getHTMLFromFragment } from '@tiptap/core'
import { Table, TableRow } from '@tiptap/extension-table'
import { Fragment, type Node as PMNode } from '@tiptap/pm/model'
import type { MarkdownNodeSpec } from 'tiptap-markdown'
import { setupOnce } from './markdown-it'

// ==============================================================================
// The lines a table was read from
// ==============================================================================

/**
 * Wraps markdown-it's table rule so each row's token carries its line
 * (`data-md-row`) and the table's its delimiter row (`data-md-delimiter`),
 * which the nodes read back as `source` and `delimiter`. A block rule, not a
 * core rule: only the block state knows where a line's content starts inside
 * a quote or a list item (`bMarks` + `tShift`), past the `> ` and the indent.
 */
const rememberTableLines = (md: any) => setupOnce(md, 'tableLines', () => {
    const rule = md.block.ruler.__rules__.find((r: any) => r.name === 'table')
    if (!rule) return
    const original = rule.fn
    const line = (state: any, n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
    md.block.ruler.at('table', (state: any, startLine: number, endLine: number, silent: boolean) => {
        const from = state.tokens.length
        const ok = original(state, startLine, endLine, silent)
        if (!ok || silent) return ok
        for (let i = from; i < state.tokens.length; i++) {
            const token = state.tokens[i]
            if (!token.map) continue
            if (token.type === 'table_open') token.attrSet('data-md-delimiter', line(state, token.map[0] + 1))
            else if (token.type === 'tr_open') token.attrSet('data-md-row', line(state, token.map[0]))
        }
        return ok
    }, { alt: rule.alt })
})

/** A row's cells as GFM splits them: the outer pipes dropped, split on the
 *  pipes not escaped, each cell trimmed. */
function cellsOf(line: string): string[] {
    let text = line.trim()
    if (text.startsWith('|')) text = text.slice(1)
    if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
    return text.split(/(?<!\\)\|/).map((cell) => cell.trim())
}

type Align = 'left' | 'center' | 'right' | null

/** A delimiter cell's alignment: `:---` left, `:---:` centre, `---:` right. */
function alignOf(cell: string): Align {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    return left && right ? 'center' : left ? 'left' : right ? 'right' : null
}

/** A delimiter cell for an alignment, written the shortest way. */
const delimiterFor = (align: Align) =>
    align === 'center' ? ':---:' : align === 'left' ? ':---' : align === 'right' ? '---:' : '---'

const hasSpan = (cell: PMNode) => cell.attrs.colspan > 1 || cell.attrs.rowspan > 1

/** A header row of header cells, body rows of plain cells, one paragraph a
 *  cell and no spans: what GFM can express as it is. */
function isMarkdownSerializable(table: PMNode): boolean {
    let ok = true
    table.forEach((row, _, r) => {
        row.forEach((cell) => {
            const header = cell.type.name === 'tableHeader'
            if (header !== (r === 0) || hasSpan(cell) || cell.childCount > 1) ok = false
        })
    })
    return ok
}

/** Whether the first row is all header cells. */
const hasHeaderRow = (table: PMNode) => {
    const first = table.firstChild
    if (!first) return false
    let headers = true
    first.forEach((cell) => {
        if (cell.type.name !== 'tableHeader') headers = false
    })
    return headers
}

/** A cell's blocks on one line: inline content as it is, anything else as
 *  its text, blocks separated by a space. Every `|` written in it is
 *  escaped, code and URLs included: GFM splits a row on any `|` with no `\`
 *  right before it, and drops that `\` before reading the cell, so `\|` is
 *  a `|` wherever it stands. A `|` written with a `\` before it already (an
 *  image's alt, `![pic\|200](…)`) is left as it is.
 *  TODO: text holding `\|` (written `\\|`) reads back as `|`; it would need
 *  `\\\|`, which the image's own escaping would then double. */
function renderCell(state: any, cell: PMNode) {
    const start = state.out.length
    cell.forEach((block, _, i) => {
        if (i) state.write(' ')
        if (block.isTextblock) state.renderInline(block)
        else state.text(block.textContent)
    })
    state.out = state.out.slice(0, start) + state.out.slice(start).replace(/(?<!\\)\|/g, '\\|')
}

/** The row as tiptap-extension-table makes it, with the line it was read
 *  from. Not rendered: it is the Markdown's, not the page's. */
export const MarkdownTableRow = TableRow.extend({
    addAttributes() {
        return {
            ...this.parent?.(),
            source: {
                default: null,
                rendered: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-md-row'),
            },
        }
    },
})

export const MarkdownTable = Table.extend({
    addAttributes() {
        return {
            ...this.parent?.(),
            delimiter: {
                default: null,
                rendered: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-md-delimiter'),
            },
        }
    },

    addStorage() {
        return {
            ...this.parent?.(),
            markdown: {
                serialize(this: { editor: { storage: any } }, state: any, node: PMNode) {
                    if (!isMarkdownSerializable(node) && this.editor.storage.markdown?.options?.html) {
                        // HTML says all of it, where HTML is allowed.
                        state.write(getHTMLFromFragment(Fragment.from(node), node.type.schema))
                        state.closeBlock(node)
                        return
                    }
                    state.inTable = true
                    const columns = Math.max(...Array.from({ length: node.childCount }, (_, i) => node.child(i).childCount), 1)
                    // Each column's alignment is its first row's cell's (markdown-it
                    // gives every cell of a column the same; a column added in
                    // the editor has none). The delimiter row read is written
                    // again while it still says the same alignments for the
                    // same number of columns; otherwise one is made.
                    const aligns: Align[] = Array.from({ length: columns }, (_, j) =>
                        (node.firstChild && j < node.firstChild.childCount ? node.firstChild.child(j).attrs.align : null) ?? null)
                    const read: string | null = node.attrs.delimiter
                    const readAligns = read == null ? null : cellsOf(read).map(alignOf)
                    const keepsRead = readAligns != null && readAligns.length === columns
                        && readAligns.every((align, j) => align === aligns[j])
                    const separator = (more: boolean) => {
                        state.write(keepsRead ? read!.trim() : `| ${aligns.map(delimiterFor).join(' | ')} |`)
                        if (more) state.ensureNewLine()
                    }
                    if (!hasHeaderRow(node)) {
                        // No header row to write: an empty one keeps every
                        // row a row.
                        state.write(`| ${Array.from({ length: columns }, () => '').join(' | ')} |`)
                        state.ensureNewLine()
                        separator(true)
                    }
                    node.forEach((row, _, i) => {
                        // Written the editor's way first, then swapped for the
                        // line read when the two say the same cells: the
                        // difference is then only padding and outer pipes.
                        // (`write('')` puts down a quote's `> ` first, so
                        // `start` is where the row's own text begins.)
                        state.write('')
                        const start = state.out.length
                        state.write('| ')
                        row.forEach((cell, __, j) => {
                            if (j) state.write(' | ')
                            renderCell(state, cell)
                        })
                        state.write(' |')
                        const source: string | null = row.attrs.source
                        if (source != null) {
                            const written = cellsOf(state.out.slice(start))
                            // A body row read with fewer cells than the header
                            // is read with empty ones for the rest: counted so.
                            // Never the header row, whose cells are the table's
                            // columns (one fewer than the delimiter row's, and
                            // it is no table).
                            const was = cellsOf(source)
                            const short = i > 0 && written.length > was.length
                            if ((written.length === was.length || short) && written.every((cell, j) => cell === (was[j] ?? ''))) {
                                state.out = state.out.slice(0, start) + source.trim()
                            }
                        }
                        // No newline after the last row: `closeBlock` separates
                        // the next block, and a table ending the note would
                        // otherwise end it with a newline it was not read with.
                        if (i < node.childCount - 1 || (!i && hasHeaderRow(node))) state.ensureNewLine()
                        if (!i && hasHeaderRow(node)) separator(node.childCount > 1)
                    })
                    state.closeBlock(node)
                    state.inTable = false
                },
                parse: { setup: rememberTableLines },
            } as MarkdownNodeSpec,
        }
    },
})
