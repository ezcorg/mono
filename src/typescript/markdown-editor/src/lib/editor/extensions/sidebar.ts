// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Document outline sidebar.
 *
 * Auto-generates a navigable table of contents from the document's heading
 * structure and renders it in a `<nav>` *outside* the editor body. By default
 * it's inserted as the sibling immediately **before** the editor's root element
 * (so it sits to the left when the host lays the two out in a flex row); a
 * consumer can place it anywhere via the `mount` option (mirrors the toolbar).
 *
 * Clicking an entry smoothly scrolls its heading into view and lights that
 * entry, which stays lit until the reader scrolls again (a heading near the
 * end cannot reach the top of a short document, and the entry nearest the
 * top would otherwise light instead); as the document scrolls, the entry
 * for the current section is highlighted, the last one when the end is
 * reached, and an outline longer than its column scrolls to keep the lit
 * entry in view.
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { computeHeadingSlugs } from './slug-utils'
import { mountInRail } from './rail'
import { isPageScroller, rafThrottle, scrollContainerOf, scrollerOf, type Mount } from '../ui/layout'

/** Where the sidebar DOM should be placed (same shape as `ToolbarMount`). */
export type SidebarMount = Mount

export interface SidebarOptions {
    /**
     * Where to render the outline. It always lives *outside* the editor body;
     * this controls which element it lands in:
     *  - `HTMLElement` → the sidebar is appended into it.
     *  - function → called with the editor's root element; returns the
     *    container to append into, or nothing for the default place.
     *  - `undefined` (default) → inserted as the sibling immediately *before*
     *    the editor's root element. Reads as a left column when the host lays
     *    the sidebar + editor out in a flex row.
     */
    mount?: SidebarMount
    /** Extra class(es) added to the sidebar root, for consumer theming. */
    className?: string
    /**
     * @deprecated No heading is drawn over the outline any more (m8 C4,
     * "Remove the title elements from every panel"): the panel is named
     * "Document outline" for assistive technology. Kept so a host passing
     * it still compiles; it does nothing.
     */
    title?: string
}

interface OutlineEntry {
    level: number
    /** Document position immediately before the heading node — kept fresh on
     *  every doc change so click-to-scroll + active tracking stay correct
     *  without rebuilding the list. */
    pos: number
    row: HTMLElement
    /** What the row says (`outlineSignature` of its heading alone). */
    key: string
    /** The heading's runs the row was last drawn from. */
    segments?: InlineSegment[]
}

/** A run of heading text sharing the same set of (rendered) inline marks. */
interface InlineSegment {
    text: string
    marks: string[]
}

// Mark name → the element that renders it in the outline. Anything not listed
// (notably `link`) renders as plain text — the outline navigates by scroll, so
// a nested anchor would be misleading.
const MARK_TAG: Record<string, string> = {
    code: 'code',
    bold: 'strong',
    italic: 'em',
    strike: 's',
}

/** Break a heading's inline content into mark-tagged text runs. */
function inlineSegments(node: PMNode): InlineSegment[] {
    const segments: InlineSegment[] = []
    node.descendants((child) => {
        if (child.isText && child.text) {
            segments.push({
                text: child.text,
                marks: child.marks.map((m) => m.type.name).filter((name) => name !== 'link'),
            })
        }
        return true
    })
    return segments
}

/** Build escaped DOM for a heading's inline segments (text wrapped in its mark
 *  elements). Uses text nodes, so heading content is never parsed as HTML. */
function segmentsToFragment(segments: InlineSegment[]): DocumentFragment {
    const frag = document.createDocumentFragment()
    for (const seg of segments) {
        let node: Node = document.createTextNode(seg.text)
        for (const mark of seg.marks) {
            const tag = MARK_TAG[mark]
            if (!tag) continue
            const el = document.createElement(tag)
            el.appendChild(node)
            node = el
        }
        frag.appendChild(node)
    }
    return frag
}

/** The text nodes under `el`, in order: one per segment as drawn. */
function textNodesOf(el: HTMLElement): Text[] {
    const out: Text[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text)
    return out
}

/** Stable key for a heading list, EXCLUDING positions — so editing body text
 *  (which shifts heading positions but not the outline's content) doesn't
 *  trigger a DOM rebuild, and thus no active-row flash. */
function outlineSignature(
    headings: { level: number; segments: InlineSegment[] }[],
): string {
    return headings
        .map((h) => `${h.level}|` + h.segments.map((s) => `${s.marks.join(',')}:${s.text}`).join(''))
        .join('\n')
}

class SidebarView {
    private nav: HTMLElement
    private unmount: () => void = () => {}
    private list: HTMLElement
    private entries: OutlineEntry[] = []
    private signature = ''
    private scroller: HTMLElement
    private scrollTarget: EventTarget
    /** The entry clicked, lit until the reader scrolls; and until when the
     *  scroll the click started is the one heard. */
    private pinned: number | null = null
    private pinUntil = 0
    /** Whether the reader scrolled after the click's own scroll ended. */
    private scrolledSincePin = false
    /** The active heading followed a frame at a time as the note scrolls. */
    private readonly following = rafThrottle(() => this.updateActive())
    private onScroll: () => void

    constructor(
        private view: EditorView,
        options: SidebarOptions,
    ) {
        this.nav = document.createElement('nav')
        this.nav.className = 'ezco-mde-sidebar'
        this.nav.setAttribute('aria-label', 'Document outline')
        for (const cls of (options.className ?? '').split(/\s+/).filter(Boolean)) {
            this.nav.classList.add(cls)
        }

        // No heading (`options.title` is ignored, m8 C4): the outline's rows
        // are its content, its name the `aria-label` above.
        this.list = document.createElement('ul')
        this.list.className = 'ezco-mde-sidebar-list'
        this.nav.appendChild(this.list)

        this.mount(options.mount)

        // Active-section tracking follows the editor's scroll container.
        this.scroller = scrollContainerOf((view.dom.parentElement as HTMLElement | null) ?? (view.dom as HTMLElement))
        this.scrollTarget = isPageScroller(this.scroller) ? window : this.scroller
        this.onScroll = () => {
            if (this.pinned !== null && Date.now() >= this.pinUntil) this.scrolledSincePin = true
            this.following.schedule()
        }
        this.scrollTarget.addEventListener('scroll', this.onScroll, { passive: true })

        this.rebuild()
    }

    private mount(mount: SidebarMount | undefined) {
        // In the rail beside the note, shared with the file tree.
        this.unmount = mountInRail(this.nav, mount, this.view.dom.parentElement as HTMLElement | null)
    }

    /** Collect the document's headings (in order), with their inline content. */
    private collectHeadings(): { level: number; segments: InlineSegment[]; pos: number }[] {
        const out: { level: number; segments: InlineSegment[]; pos: number }[] = []
        this.view.state.doc.descendants((node, pos) => {
            if (node.type.name === 'heading') {
                out.push({
                    level: Number(node.attrs.level) || 1,
                    segments: inlineSegments(node),
                    pos,
                })
                return false // headings have no heading descendants
            }
            return true
        })
        return out
    }

    /**
     * Reconcile the outline with the document, patching it in place: nothing
     * drawn is removed and drawn again ("nothing flashes"). Edits elsewhere
     * only shift heading positions: the stored positions are refreshed and
     * the active row re-evaluated, the DOM untouched. When the headings
     * themselves change (one added, removed, retitled, re-levelled,
     * re-styled), the rows that still say the same at the start and at the
     * end are kept as they are (their positions, anchors and depth brought
     * up to date), and only the run between is patched: row for row where
     * the counts match (a heading being typed in: its text nodes take the
     * new text), else the old rows of the run go and the new ones come.
     */
    private rebuild() {
        const headings = this.collectHeadings()
        const signature = outlineSignature(headings)

        if (signature === this.signature) {
            // Same headings → only positions moved. Update them in place (the
            // counts match, since the signature is unchanged) and re-evaluate
            // the active row; the DOM, and thus the highlight, is untouched.
            for (let i = 0; i < this.entries.length && i < headings.length; i++) {
                this.entries[i].pos = headings[i].pos
            }
            this.updateActive()
            return
        }
        this.signature = signature

        // Real header-anchor slugs (same dedup as the heading-id decorations),
        // so each outline entry links to its heading's actual `#id`. Walks
        // headings in the same order as `collectHeadings`, so indices align.
        const slugs = computeHeadingSlugs(this.view.state.doc)
        // Normalize indentation to the shallowest heading present, so a doc
        // whose top level is H2 doesn't render with a wasted leading indent.
        const minLevel = headings.reduce((m, h) => Math.min(m, h.level), 6)

        // The run that changed: what is the same at either end is kept.
        const keys = headings.map((h) => outlineSignature([h]))
        const old = this.entries
        let head = 0
        while (head < old.length && head < keys.length && old[head].key === keys[head]) head++
        let tail = 0
        while (tail < old.length - head && tail < keys.length - head && old[old.length - 1 - tail].key === keys[keys.length - 1 - tail]) tail++
        const oldRun = old.slice(head, old.length - tail)
        const newRun = headings.slice(head, headings.length - tail)
        let run: OutlineEntry[]
        if (oldRun.length === newRun.length) {
            // Row for row (a heading typed in): each row's own text patched.
            oldRun.forEach((entry, i) => this.patchRow(entry, newRun[i]))
            run = oldRun
        } else {
            const before = old[old.length - tail]?.row.parentElement ?? null
            for (const entry of oldRun) entry.row.parentElement?.remove()
            run = newRun.map((h) => {
                const entry = this.makeRow(h)
                this.list.insertBefore(entry.row.parentElement!, before)
                return entry
            })
        }
        this.entries = [...old.slice(0, head), ...run, ...old.slice(old.length - tail)]

        // Every row's place, anchor and depth, set only where it differs.
        this.entries.forEach((entry, i) => {
            const h = headings[i]
            entry.pos = h.pos
            const href = `#${slugs[i]?.slug ?? ''}`
            if (entry.row.getAttribute('href') !== href) entry.row.setAttribute('href', href)
            const depth = String(h.level - minLevel)
            const li = entry.row.parentElement as HTMLElement
            if (li.style.getPropertyValue('--depth') !== depth) li.style.setProperty('--depth', depth)
        })

        // Hide the chrome entirely when there's nothing to outline.
        this.nav.classList.toggle('ezco-mde-sidebar--empty', this.entries.length === 0)
        this.updateActive()
    }

    /** A row for heading `h` (its `<li>` the row's parent), not yet placed. */
    private makeRow(h: { level: number; segments: InlineSegment[]; pos: number }): OutlineEntry {
        const li = document.createElement('li')
        li.className = 'ezco-mde-sidebar-item'
        const a = document.createElement('a')
        a.className = 'ezco-mde-sidebar-link'
        // `entry.pos` is kept live by `rebuild`, so a click always scrolls to
        // the heading's CURRENT position even after later edits.
        const entry: OutlineEntry = { level: h.level, pos: h.pos, row: a, key: '' }
        this.patchRow(entry, h)
        a.addEventListener('mousedown', (e) => e.preventDefault())
        a.addEventListener('click', (e) => {
            e.preventDefault()
            this.pinned = this.entries.indexOf(entry)
            this.pinUntil = Date.now() + 1200
            this.scrolledSincePin = false
            this.goTo(entry.pos)
            this.updateActive()
        })
        li.appendChild(a)
        return entry
    }

    /** Row `entry` made to say heading `h`: its level, and its text, the
     *  text nodes' data changed where the marks are the same (so a heading
     *  being typed in changes characters, not elements). */
    private patchRow(entry: OutlineEntry, h: { level: number; segments: InlineSegment[] }) {
        const key = outlineSignature([h])
        if (entry.key === key) return
        const a = entry.row
        entry.level = h.level
        if (a.getAttribute('data-level') !== String(h.level)) a.setAttribute('data-level', String(h.level))
        const shape = (segments: InlineSegment[]) => segments.map((s) => s.marks.filter((m) => MARK_TAG[m]).join(',')).join('|')
        const texts = [...a.childNodes].length ? textNodesOf(a) : []
        if (entry.segments && h.segments.length && shape(entry.segments) === shape(h.segments) && texts.length === h.segments.length) {
            // Mirror the heading's own inline styling (code/bold/italic/strike);
            // links render as plain text (the outline navigates by scroll).
            h.segments.forEach((seg, i) => {
                if (texts[i].data !== seg.text) texts[i].data = seg.text
            })
        } else if (h.segments.length) {
            a.replaceChildren(segmentsToFragment(h.segments))
        } else {
            a.textContent = 'Untitled'
        }
        entry.segments = h.segments
        entry.key = key
    }

    /** Smoothly scroll the heading at `pos` into view. */
    private goTo(pos: number) {
        const dom = this.view.nodeDOM(pos) as HTMLElement | null
        if (dom && typeof dom.scrollIntoView === 'function') {
            dom.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
    }

    /** Highlight the entry for the heading currently at the top of the view;
     *  the one clicked, while its scroll lasts and until the next; the last
     *  in view when the end has been reached. */
    private updateActive() {
        if (this.entries.length === 0) return
        if (this.pinned !== null) {
            if (Date.now() < this.pinUntil || !this.scrolledSincePin) {
                this.entries.forEach((e, i) => e.row.classList.toggle('is-active', i === this.pinned))
                return
            }
            this.pinned = null
        }
        const scrollerTop = isPageScroller(this.scroller) ? 0 : this.scroller.getBoundingClientRect().top
        // The "top of the readable area" sits below any sticky chrome the consumer
        // pins over the scroll start — which is exactly the headings'
        // `scroll-margin-top` (where a clicked anchor lands). Use it so the
        // highlighted entry matches the heading scrolled to, instead of the one
        // above it. Falls back to a small default when no margin is set.
        const firstDom = this.view.nodeDOM(this.entries[0].pos) as HTMLElement | null
        const marginTop = firstDom
            ? parseFloat(getComputedStyle(firstDom).scrollMarginTop) || 0
            : 0
        const threshold = scrollerTop + (marginTop || 80)

        let activeIndex = 0
        for (let i = 0; i < this.entries.length; i++) {
            const dom = this.view.nodeDOM(this.entries[i].pos) as HTMLElement | null
            if (!dom) continue
            if (dom.getBoundingClientRect().top <= threshold + 1) activeIndex = i
            else break
        }
        // At the end of the document, the last heading in view is the one
        // being read, whether or not it reached the top.
        if (this.scroller.scrollTop + this.scroller.clientHeight >= this.scroller.scrollHeight - 2) {
            const bottom = scrollerTop + this.scroller.clientHeight
            for (let i = this.entries.length - 1; i > activeIndex; i--) {
                const dom = this.view.nodeDOM(this.entries[i].pos) as HTMLElement | null
                if (dom && dom.getBoundingClientRect().top < bottom) {
                    activeIndex = i
                    break
                }
            }
        }

        this.entries.forEach((e, i) =>
            e.row.classList.toggle('is-active', i === activeIndex),
        )
        this.keepInView(this.entries[activeIndex].row)
    }

    /** Where the outline's own smooth scroll is going, while it is. */
    private aim: number | null = null
    private aimed: ReturnType<typeof setTimeout> | undefined

    /** The lit entry in view in the outline's own scroller (the rail), when
     *  the outline is longer than it: never by moving the note. */
    private keepInView(row: HTMLElement) {
        const scroller = scrollerOf(this.nav)
        if (!scroller || scroller === this.scroller || scroller.scrollHeight <= scroller.clientHeight) return
        const frame = scroller.getBoundingClientRect()
        const now = row.getBoundingClientRect()
        // Judged by where a scroll under way will end, not by where it has
        // got to: it would carry on past an entry that is in view for now.
        const going = this.aim === null ? 0 : this.aim - scroller.scrollTop
        const box = { top: now.top - going, bottom: now.bottom - going }
        // What is pinned at the rail's top (a workspace's list of tabs,
        // `layout.tabs: side`) covers that much of the view: an entry
        // brought to the rail's own top edge would be under it.
        const pinned = scroller.querySelector<HTMLElement>(':scope > .ezco-mde-side-tabs')
        const top = frame.top + (pinned ? pinned.getBoundingClientRect().height : 0)
        const by = box.top < top ? box.top - top - 8 : box.bottom > frame.bottom ? box.bottom - frame.bottom + 8 : 0
        if (!by) return
        const end = scroller.scrollHeight - scroller.clientHeight
        this.aim = Math.max(0, Math.min(end, scroller.scrollTop + going + by))
        clearTimeout(this.aimed)
        const arrived = () => {
            clearTimeout(this.aimed)
            scroller.removeEventListener('scrollend', arrived)
            this.aim = null
        }
        scroller.addEventListener('scrollend', arrived)
        // An engine without `scrollend`, or a scroll that had nowhere to go.
        this.aimed = setTimeout(arrived, 1000)
        scroller.scrollTo({ top: this.aim, behavior: 'smooth' })
    }

    update() {
        // Cheap when unchanged: rebuild() diffs the heading signature and only
        // touches the DOM when headings were added/removed/retitled/moved.
        this.rebuild()
    }

    destroy() {
        this.following.cancel()
        this.scrollTarget.removeEventListener('scroll', this.onScroll)
        this.unmount()
    }
}

export const Sidebar = Extension.create<SidebarOptions>({
    name: 'sidebar',

    addOptions() {
        return {
            mount: undefined,
            className: undefined,
            title: undefined,
        }
    },

    addProseMirrorPlugins() {
        const extension = this
        return [
            new Plugin({
                key: new PluginKey('sidebar'),
                view: (editorView) => new SidebarView(editorView, extension.options),
            }),
        ]
    },
})
