// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Search over a vault: every file by its path and name, and every note by
 * its title, headings and text. The index holds tokens, not text: the
 * snippet shown with a hit is read from the file when the hit is asked for,
 * so memory stays proportional to the vocabulary, not the vault.
 *
 * It is a derived, per-device index (RFC §2.2): rebuilt from the files, never
 * synced. MiniSearch serves up to the low tens of thousands of notes; past
 * that the same interface (`FileSearch`, storage's contract) can be served
 * by SQLite FTS5 or the daemon. A note's title, headings and text come from
 * the one parse every index reads.
 */
import MiniSearch, { type SearchResult } from 'minisearch'
import { basename, extname, normalizePath, type FileSearch, type SearchHit, type SearchOptions } from '@joinezco/storage'
import { parseNote, type ParsedNote } from './parse.js'

export type { FileSearch, SearchHit, SearchOptions }

interface Doc {
    id: string
    path: string
    name: string
    title: string
    headings: string
    text: string
}

const PATH_FIELDS = ['path', 'name']

/** A note's title: `title:` in its front matter, else its first heading, else its name. */
export function titleOf(path: string, note: string | ParsedNote): string {
    const parsed = typeof note === 'string' ? parseNote(note) : note
    const yaml = parsed.frontMatter?.yaml
    const fm = yaml && /^title[ \t]*:[ \t]*(.+?)[ \t]*$/m.exec(yaml)?.[1]?.replace(/^(['"])(.*)\1$/, '$2')
    if (fm) return fm
    const heading = parsed.headings[0]?.text.trim()
    if (heading) return heading
    const name = basename(path)
    return extname(name) === 'md' ? name.slice(0, -3) : name
}

function docFor(path: string, note: ParsedNote | null): Doc {
    const name = basename(path)
    if (note === null) return { id: path, path, name, title: '', headings: '', text: '' }
    const body = note.frontMatter ? note.lines.slice(note.frontMatter.to).join('\n') : note.text
    return { id: path, path, name, title: titleOf(path, note), headings: note.headings.map((h) => h.text).join('\n'), text: body }
}

export class SearchIndex {
    private index = SearchIndex.create()

    private static create() {
        return new MiniSearch<Doc>({
            fields: ['path', 'name', 'title', 'headings', 'text'],
            storeFields: ['path', 'title'],
            // A path is words too: `projects/2026/plan.md` → projects, 2026, plan, md.
            tokenize: (text) => text.split(/[\s\-_./\\:#[\](){}"'`*~|,;!?<>=+]+/u).filter(Boolean),
            searchOptions: {
                boost: { name: 3, title: 3, path: 1.5, headings: 2 },
                prefix: true,
                fuzzy: (term) => (term.length > 4 ? 0.2 : false),
                combineWith: 'AND',
            },
        })
    }

    /** Index a file: a note's parse, or null for any other file. */
    set(path: string, note: ParsedNote | null): void {
        const clean = normalizePath(path)
        const doc = docFor(clean, note)
        if (this.index.has(clean)) this.index.replace(doc)
        else this.index.add(doc)
    }

    remove(path: string): void {
        const clean = normalizePath(path)
        if (this.index.has(clean)) this.index.discard(clean)
    }

    clear(): void {
        this.index = SearchIndex.create()
    }

    /**
     * Files matching `query`, best first. `read` supplies a note's text for
     * the snippet of a content hit (the index keeps no text).
     */
    async search(query: string, options: SearchOptions & { read?: (path: string) => Promise<string> } = {}): Promise<SearchHit[]> {
        const q = query.trim()
        if (!q) return []
        const limit = options.limit ?? 50
        const needle = q.toLowerCase()
        // The file the query names outranks whatever else mentions its words:
        // MiniSearch scores `test.md` by how often "test" and "md" occur, so a
        // note that says "test" in every line would stand above the file
        // called `test.md`. A path or name that is the query comes first, one
        // that starts with it next, then the index's own order.
        const named = (r: SearchResult): number => {
            // `path` is a stored field: MiniSearch types it through its index signature.
            const path = String(r.path).toLowerCase()
            const name = basename(path)
            if (path === needle || name === needle) return 0
            if (path.startsWith(needle) || name.startsWith(needle)) return 1
            return 2
        }
        const results = this.index
            .search(q, options.content === false ? { fields: PATH_FIELDS } : undefined)
            .sort((a, b) => named(a) - named(b) || b.score - a.score)
            .slice(0, limit)
        const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
        return Promise.all(
            results.map(async (r): Promise<SearchHit> => {
                const path = r.path as string
                // A path hit when every term matched the path or name (whatever
                // else it matched too): the file is what was asked for by name.
                const onPath = Object.values(r.match).every((fields) => fields.some((f) => PATH_FIELDS.includes(f)))
                const hit: SearchHit = { path, score: r.score, match: onPath ? 'path' : 'content' }
                if (r.title) hit.title = r.title as string
                if (!onPath && options.read) {
                    const place = await options.read(path).then((text) => snippetOf(text, terms, r.terms), () => null)
                    if (place) Object.assign(hit, place)
                }
                return hit
            }),
        )
    }
}

/** The line where the query (or a term it matched as) first appears in
 *  `text`, trimmed around the match. */
export function snippetOf(text: string, query: string[], matched: string[] = []): { snippet: string; line: number } | null {
    const lower = text.toLowerCase()
    let at = -1
    for (const term of [query.join(' '), ...query, ...matched]) {
        if (!term) continue
        const i = lower.indexOf(term.toLowerCase())
        if (i >= 0 && (at < 0 || i < at)) at = i
    }
    if (at < 0) return null
    const lineStart = text.lastIndexOf('\n', at - 1) + 1
    const lineEnd = text.indexOf('\n', at)
    const lineText = text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
    const line = text.slice(0, at).split('\n').length
    const offset = at - lineStart
    const from = Math.max(0, offset - 40)
    const to = Math.min(lineText.length, offset + 80)
    const snippet = `${from > 0 ? '…' : ''}${lineText.slice(from, to).trim()}${to < lineText.length ? '…' : ''}`
    return { snippet, line }
}
