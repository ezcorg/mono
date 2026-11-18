// SPDX-License-Identifier: AGPL-3.0-only
// Measurements read from the DOM, not judged by eye: for a pane and its
// rows, each row's box, where its text starts (the first glyph's left edge,
// by a Range, so padding and icons are counted as drawn), its type, and
// the pane's hover, selected and focus looks as computed styles.

/** In the page: the pane `pane`'s rows `row` (the first `limit`). */
export function readPane(page, { pane, row, label = null, selected = null, limit = 14 }) {
    return page.evaluate(
        ({ pane, row, label, selected, limit }) => {
            // The first match that is drawn (a hidden tab's or pane's twin
            // may come first in the DOM).
            const root = [...document.querySelectorAll(pane)].find((el) => !el.hidden && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0)
            if (!root) return null
            const box = root.getBoundingClientRect()
            const firstText = (el) => {
                // A field (the shown tab's name): its text starts at its
                // content box's left edge.
                if (el.tagName === 'INPUT') {
                    const r = el.getBoundingClientRect()
                    const cs = getComputedStyle(el)
                    return { node: { textContent: el.value }, left: r.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth), top: r.top, bottom: r.bottom, parent: el }
                }
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) })
                const node = walker.nextNode()
                if (!node) return null
                const range = document.createRange()
                const start = node.textContent.search(/\S/)
                range.setStart(node, start)
                range.setEnd(node, start + 1)
                const r = range.getBoundingClientRect()
                return { node, left: r.left, top: r.top, bottom: r.bottom, parent: node.parentElement }
            }
            const style = (el) => getComputedStyle(el)
            const rows = [...root.querySelectorAll(row)].filter((el) => el.getBoundingClientRect().height > 0).slice(0, limit).map((el) => {
                const r = el.getBoundingClientRect()
                const t = firstText((label && el.querySelector(label)) || el)
                const ts = t ? style(t.parent) : style(el)
                return {
                    text: (t?.node.textContent ?? el.textContent ?? '').trim().slice(0, 40),
                    top: Math.round(r.top - box.top),
                    height: +r.height.toFixed(1),
                    boxLeft: Math.round(r.left - box.left),
                    textLeft: t ? +(t.left - box.left).toFixed(1) : null,
                    fontSize: ts.fontSize,
                    fontFamily: ts.fontFamily.split(',')[0].replace(/"/g, ''),
                    fontWeight: ts.fontWeight,
                    lineHeight: ts.lineHeight,
                    color: ts.color,
                    background: style(el).backgroundColor,
                    depth: el.getAttribute('aria-level') ?? el.style.getPropertyValue('--depth') ?? el.parentElement?.style.getPropertyValue('--depth') ?? null,
                }
            })
            let paneBg = 'rgba(0, 0, 0, 0)'
            for (let el = root; el && paneBg === 'rgba(0, 0, 0, 0)'; el = el.parentElement) paneBg = style(el).backgroundColor
            if (paneBg === 'rgba(0, 0, 0, 0)') paneBg = style(document.body).backgroundColor
            const sel = selected ? root.querySelector(selected) : null
            return {
                rect: { left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) },
                background: paneBg,
                ariaLabel: root.getAttribute('aria-label'),
                heading: !!root.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]'),
                rows,
                selected: sel ? { text: sel.textContent.trim().slice(0, 40), background: style(sel).backgroundColor, color: style(sel).color } : null,
            }
        },
        { pane, row, label, selected, limit },
    )
}

/** Hover the first row that is not the selected one; read its looks. */
export async function readHover(page, { pane, row, selected }) {
    const rows = page.locator(`${pane} ${row}`)
    const n = await rows.count()
    for (let i = 0; i < n; i++) {
        const el = rows.nth(i)
        if (!(await el.isVisible())) continue
        if (selected && (await el.evaluate((e, s) => e.matches(s) || !!e.querySelector(s), selected))) continue
        const before = await el.evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, color: getComputedStyle(e).color, cursor: getComputedStyle(e).cursor }))
        await el.hover()
        await page.waitForTimeout(250)
        const after = await el.evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, color: getComputedStyle(e).color, cursor: getComputedStyle(e).cursor, text: e.textContent.trim().slice(0, 30) }))
        await page.mouse.move(1, 899)
        return { before, after }
    }
    return null
}

/** Focus the pane's first focusable row by script, as Tab or an arrow would
 *  leave it (`:focus-visible` follows a key press first), and read the ring. */
export async function readFocus(page, { pane, row }) {
    return page.evaluate(
        ({ pane, row }) => {
            const root = document.querySelector(pane)
            if (!root) return null
            const candidates = [...root.querySelectorAll(`${row}, ${row} a, ${row} button, ${row} [tabindex]`)]
            const el = candidates.find((e) => e.tabIndex >= 0 || e.getAttribute('tabindex') === '-1')
            if (!el) return { focusable: false }
            el.focus()
            const s = getComputedStyle(el)
            return { focusable: true, tabIndex: el.tabIndex, tag: el.tagName.toLowerCase(), outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`, outlineOffset: s.outlineOffset, boxShadow: s.boxShadow, background: s.backgroundColor }
        },
        { pane, row },
    )
}

/** What has the focus, said in a few words. */
export function describeFocus(page) {
    return page.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body) return 'body'
        const label = el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent?.trim().slice(0, 30) || ''
        const cls = [...el.classList].find((c) => c.startsWith('ezco-') || c.startsWith('cm-')) ?? ''
        const where = el.closest('[aria-label]')?.getAttribute('aria-label') ?? ''
        return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${label ? ` "${label.replace(/\s+/g, ' ')}"` : ''}${where && where !== label ? ` in ${where}` : ''}`
    })
}

// ------------------------------------------------------------------------
// Contrast (WCAG 2.x), for the colours the page reads and the ones the
// proposals introduce. A colour with alpha is laid over its background
// first, as it is drawn.
// ------------------------------------------------------------------------

export function parseColor(text) {
    if (!text) return null
    let m = /rgba?\(([^)]+)\)/.exec(text)
    if (m) {
        const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number)
        return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }
    }
    m = /color\(srgb ([^)]+)\)/.exec(text)
    if (m) {
        const p = m[1].split(/[ /]+/).filter(Boolean).map(Number)
        return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p[3] ?? 1 }
    }
    m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text.trim())
    if (m) return { r: parseInt(m[1] + m[1], 16), g: parseInt(m[2] + m[2], 16), b: parseInt(m[3] + m[3], 16), a: 1 }
    m = /^#([0-9a-f]{6})$/i.exec(text.trim())
    if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1 }
    return null
}

const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 })
const lum = ({ r, g, b }) => {
    const c = [r, g, b].map((v) => {
        v /= 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

/** The contrast ratio of `fg` drawn on `bg` (over `base` if `bg` has alpha). */
export function contrast(fg, bg, base = '#ffffff') {
    const b0 = parseColor(base)
    const b = over(parseColor(bg) ?? b0, b0)
    const f = over(parseColor(fg), b)
    const [l1, l2] = [lum(f), lum(b)].sort((x, y) => y - x)
    return +((l1 + 0.05) / (l2 + 0.05)).toFixed(2)
}
