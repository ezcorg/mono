// SPDX-License-Identifier: AGPL-3.0-only
// What draws a visible line on the page, and which of those lines the
// borderless design keeps (`appearance.borders: none`, docs/borderless.md).
//
// One definition for the two things that count lines: the census
// (docs/agent-2026-11-13/shots-11/B-census.mjs, through Playwright's
// `page.evaluate`) and the browser suite (`borderless.test.ts`, which
// calls it in the page it runs in). So `visibleLines` is self-contained:
// it closes over nothing, and takes the kept list as its argument.

/**
 * The lines `none` keeps, each with its reason. An element is kept when it
 * matches `match` (a pseudo-element's line belongs to its element) and, if
 * `kind` is given, the line is of that kind. Anything else that draws a
 * line in `none` is a finding: the test fails on it.
 *
 * A focus ring is not in this list by name: an `outline` on the element
 * holding the focus (or holding what does), or a ring drawn as a shadow
 * on that element, is a focus ring by definition and is counted under
 * "focus ring".
 */
export const KEPT = [
    // ---- Content: lines the writer made, or that mean something in the note.
    { match: '.ezco-mde-body table, .ezco-mde-body table *', reason: 'a table’s grid is the writer’s content' },
    { match: '.ezco-mde-body hr, .ezco-mde-comment-text hr', reason: 'a divider the writer typed (`---`)' },
    { match: '.ezco-mde-body blockquote, .ezco-mde-comment-text blockquote, .ezco-mde-embed blockquote', reason: 'a block quote’s rule is content' },
    { match: '.ezco-mde-callout', reason: 'a callout’s rule is content: its colour says its kind' },
    { match: '.ezco-mde-comment-quoted', reason: 'a comment’s quoted words: a quote’s rule, in the comments’ amber' },
    { match: '.ezco-mde-suggestion-ins, .ezco-mde-suggestion-del, .ezco-mde-suggestion-pending, .cm-suggestion-ins, .ezco-mde-suggestion-controls, .ezco-mde-file-proposal-controls, .ezco-mde-suggestion-withdraw', reason: 'a suggestion’s underline, bar and controls carry its writer’s colour: content' },
    { match: '.ezco-mde-comment, [class*="ezco-mde-comment-range"]', reason: 'commented text’s mark is content' },
    { match: '.ezco-mde-conflict, .ezco-mde-comment-orphan', reason: 'a conflict’s or an orphaned comment’s bar: a warning, as a callout’s' },
    { match: '.ezco-mde-presence-bar, .ezco-mde-presence, .cm-peer-caret', reason: 'another writer’s caret' },
    { match: '.ezco-mde-body a, .ezco-mde-comment-text a, .ezco-mde-body u, .ezco-mde-body s, .ezco-mde-footnote-ref', reason: 'a link’s or the text’s own underline' },
    { match: 'input[type="checkbox"], .ezco-mde-body li[data-checked] > label, .ezco-mde-task-checkbox', reason: 'a checkbox’s box is the control' },
    // ---- Marks of state: what is chosen, shown, or where the pointer is.
    { match: '.ezco-mde-block-action-btn', reason: 'the block mark in the margin: the 2px bar says which block the menu is for' },
    { match: '.ezco-mde-sidebar-link.is-active, .ezco-mde-files-item.is-current, .ezco-mde-settings-tab[aria-selected="true"]', kind: 'ring', reason: 'a panel’s current row that is not its one solid row (the outline’s heading, the open file beside the tabs’ list, the settings’ chosen section): a 2px accent bar beside a pale tint' },
    { match: '.ezco-mde-comment-bubble.is-anchor', reason: 'the thread looked at in the comments panel: an accent edge on the one card' },
    { match: '.ezco-mde-history-entry.is-shown > .ezco-mde-history-bubble', kind: 'ring', reason: 'the version shown in place of the note: a 2px accent bar beside a tint, as a panel’s current row' },
    { match: '.ezco-mde-history-entry:focus-visible > .ezco-mde-history-bubble', reason: 'the history entry holding the keyboard’s focus: its ring, drawn as its edge' },
    { match: '.ezco-mde-comment-reaction[aria-pressed="true"]', reason: 'a reaction you gave: the accent ring on its chip' },
    { match: '.ezco-mde-comment-avatar, .ezco-mde-live-avatar, .ezco-mde-live-dot, .ezco-mde-comment-tag', reason: 'a status ring on a disc (unread, waiting, a draft): the glyph itself' },
    // ---- Controls whose line is the control.
    { match: '.ezco-mde-doodle-ink', reason: 'a colour swatch’s edge (a white ink must show) and the chosen swatch’s ring' },
    { match: '.ezco-mde-switch, .ezco-mde-context-menu-switch, .ezco-mde-range', reason: 'a switch’s track and thumb, a slider’s thumb: the control' },
    { match: '.ezco-mde-comment-input, .ezco-mde-ai-ask, .ezco-mde-link-popover-input, .ezco-mde-files-rename, .ezco-mde-share-link, .ezco-mde-emoji-search, .ezco-mde-settings-field, .ezco-mde-doodle-name-field', kind: 'ring', reason: 'the field being written in: its ring' },
    { match: '.ezco-mde-comment-reply-field.is-composing:focus-within, .ezco-mde-share-link:focus, .ezco-mde-files-rename, .ezco-mde-comment-input:focus-within, .ezco-mde-ai-ask:focus', reason: 'the field being written in: its ring (drawn as its edge, in the ink or the accent)' },
    // ---- Code: the code theme's own.
    { match: '.cm-content *, .cm-cursor, .cm-activeLine, .cm-selectionBackground, .cm-foldPlaceholder, .cm-gutterElement', reason: 'inside code: the caret, a selection, a fold’s mark (the code theme’s own)' },
    // ---- The host page around the window (the demo's own).
    { match: '.mac-light, .dev-page *:not(.mac-window *), .dev-header *', reason: 'the demo page’s own dressing, not the editor’s' },
]

/**
 * Every element under `root` that draws a visible line, as
 * `{ component, kind, kept, where }`:
 *
 * - `kind`: `border` (a side with width, a style and a colour that shows
 *   against both the element's own ground and what is behind it),
 *   `ring` (an `outline`, or a `box-shadow` with no blur used as a line:
 *   inset or spread), `rule` (an `<hr>`, or an element a pixel tall or
 *   wide with a ground of its own);
 * - `component`: the element's first class of the editor's (`ezco-mde-…`,
 *   `cm-…`), `::before`/`::after` appended for a pseudo-element;
 * - `kept`: the reason from `kept` it is allowed in `none`, `focus ring`
 *   for an outline on what holds the focus, or null.
 *
 * Not seen: a line painted by a background image or an SVG stroke (icons
 * are drawings), a `text-decoration`, and anything inside an iframe.
 */
export function visibleLines(kept, root = document.body) {
    const parse = (value) => {
        const m = /rgba?\(([^)]+)\)/.exec(value) || /color\(srgb ([^)]+)\)/.exec(value)
        if (!m) return null
        const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
        if (value.startsWith('color(')) return { r: parts[0] * 255, g: parts[1] * 255, b: parts[2] * 255, a: parts[3] ?? 1 }
        return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 }
    }
    const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 })
    const far = (one, two) => Math.max(Math.abs(one.r - two.r), Math.abs(one.g - two.g), Math.abs(one.b - two.b)) >= 4
    const grounds = new WeakMap()
    /** The colour painted behind `el`'s own box: its ancestors' grounds, composited. */
    const behind = (el) => {
        const parent = el.parentElement
        if (!parent) return { r: 255, g: 255, b: 255, a: 1 }
        return ground(parent)
    }
    /** The colour `el`'s box is filled with (its own ground over what is behind). */
    const ground = (el) => {
        if (grounds.has(el)) return grounds.get(el)
        const own = parse(getComputedStyle(el).backgroundColor)
        const under = behind(el)
        const result = own && own.a > 0 ? over(own, under) : under
        grounds.set(el, result)
        return result
    }
    const shown = (el) => {
        const rect = el.getBoundingClientRect()
        if (!rect.width || !rect.height) return false
        for (let at = el; at; at = at.parentElement) {
            const cs = getComputedStyle(at)
            if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return false
        }
        return true
    }
    const componentOf = (el) => {
        const own = [...el.classList].find((name) => /^(ezco-mde|cm)-/.test(name))
        if (own) return `.${own}`
        const holder = el.closest('[class*="ezco-mde-"], [class*="cm-"]')
        const held = holder && [...holder.classList].find((name) => /^(ezco-mde|cm)-/.test(name))
        return `${held ? `.${held} ` : ''}${el.tagName.toLowerCase()}`
    }
    const focus = document.activeElement
    const reasonFor = (el, kind, outline) => {
        // A ring on what holds the focus is its focus ring, however it is
        // drawn (an outline, or an inset shadow as a list's rows have).
        if (focus && focus !== document.body && (outline ? el === focus || el.contains(focus) || focus.contains(el) : kind === 'ring' && el === focus)) return 'focus ring'
        for (const entry of kept) {
            if (entry.kind && entry.kind !== kind) continue
            if (el.matches(entry.match)) return entry.reason
        }
        return null
    }
    /** The lines one box draws, from its computed style. */
    const linesOf = (cs, own, under, rect, isRule) => {
        const kinds = []
        for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
            const width = parseFloat(cs[`border${side}Width`])
            const style = cs[`border${side}Style`]
            const color = parse(cs[`border${side}Color`])
            if (!(width > 0) || style === 'none' || style === 'hidden' || !color || color.a < 0.02) continue
            // A border is painted over the element's own ground (the
            // ground runs under it): a line when it shows against that
            // ground and against what is outside the box.
            const drawn = over(color, own)
            if (far(drawn, own) && far(drawn, under)) { kinds.push('border'); break }
        }
        if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) {
            const color = parse(cs.outlineColor)
            if (color && color.a >= 0.02 && far(over(color, under), under)) kinds.push('outline')
        }
        if (cs.boxShadow && cs.boxShadow !== 'none') {
            // Chromium serialises each shadow as `<color> <x> <y> <blur> <spread> [inset]`.
            for (const shadow of cs.boxShadow.split(/,(?![^(]*\))/)) {
                const color = parse(shadow)
                const lengths = shadow.replace(/(rgba?|color)\([^)]*\)/, '').match(/-?[\d.]+px/g)?.map(parseFloat) ?? []
                const [x = 0, y = 0, blur = 0, spread = 0] = lengths
                const inset = /inset/.test(shadow)
                if (!color || color.a < 0.02 || blur > 0.5) continue
                const thin = inset ? Math.max(Math.abs(x), Math.abs(y), spread) <= 3 && Math.max(Math.abs(x), Math.abs(y), spread) > 0 : spread > 0 && spread <= 3 && Math.abs(x) + Math.abs(y) === 0
                // A ring drawn in the colour behind it is a gap, not a line.
                if (thin && far(over(color, inset ? own : under), inset ? own : under)) { kinds.push('ring'); break }
            }
        }
        if (isRule) kinds.push('rule')
        else if (rect && (rect.height <= 1.5 || rect.width <= 1.5) && Math.max(rect.width, rect.height) >= 6) {
            const fill = parse(cs.backgroundColor)
            if (fill && fill.a >= 0.02 && far(over(fill, under), under)) kinds.push('rule')
        }
        return kinds
    }
    const found = []
    const note = (el, component, kinds) => {
        for (const kind of new Set(kinds)) {
            const reported = kind === 'outline' ? 'ring' : kind
            const rect = el.getBoundingClientRect()
            found.push({ component, kind: reported, kept: reasonFor(el, reported, kind === 'outline'), where: `${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)}` })
        }
    }
    for (const el of [root, ...root.querySelectorAll('*')]) {
        if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue
        if (!shown(el)) continue
        const cs = getComputedStyle(el)
        note(el, componentOf(el), linesOf(cs, ground(el), behind(el), el.getBoundingClientRect(), el.tagName === 'HR'))
        for (const pseudo of ['::before', '::after']) {
            const ps = getComputedStyle(el, pseudo)
            if (ps.content === 'none' || ps.content === 'normal' || ps.display === 'none') continue
            const width = parseFloat(ps.width)
            const height = parseFloat(ps.height)
            const box = Number.isFinite(width) && Number.isFinite(height) ? { width, height } : null
            const fill = parse(ps.backgroundColor)
            const base = ground(el)
            note(el, `${componentOf(el)}${pseudo}`, linesOf(ps, fill && fill.a > 0 ? over(fill, base) : base, base, box, false))
        }
    }
    return found
}
