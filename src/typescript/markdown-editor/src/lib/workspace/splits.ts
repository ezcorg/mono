// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Splits: the workspace's panes laid out as a tree of halvings (`Splits`),
 * the default drawn by `createSplits`. A host with a docking library of its
 * own implements `Splits` over it (`createWorkspace`'s `splits` option): the
 * workspace only ever hands it a pane's element and says where it goes.
 *
 * ## How the default draws
 *
 * Every pane is a child of the one container, placed by `inset-inline-start`,
 * `top`, `inline-size` and `block-size` in percentages of it, worked out
 * from the tree; a handle stands on each split's seam. A split or a resize
 * changes those four numbers and adds or takes away elements; it never moves
 * a pane in the DOM. Re-parented, a pane's element would be taken down and
 * put back: its scroll lost, and every iframe in it (an embed's player)
 * loaded again ("nothing flashes"). The logical properties mirror the panes
 * in a right-to-left page: the pane after a `row` split is inline-end, the
 * right in LTR and the left in RTL.
 */

/** `row`: side by side, along the inline axis; `column`: stacked. */
export type SplitDirection = 'row' | 'column'

export type LayoutNode =
    | { type: 'group'; group: string }
    | {
          type: 'split'
          id: string
          direction: SplitDirection
          /** The first child's share of the split, 0-1. */
          fraction: number
          children: [LayoutNode, LayoutNode]
      }

export type SplitEvent = { type: 'split' | 'remove' | 'resize'; layout: LayoutNode | null }

export interface Splits {
    /** The tree as it is now (null before the first pane). */
    layout(): LayoutNode | null
    /** Place a pane: the first fills the container; with `beside`, the pane
     *  of `beside.group` is halved (or cut at `fraction`, its share) and
     *  this one takes the room after it. */
    add(group: string, element: HTMLElement, beside?: { group: string; direction: SplitDirection; fraction?: number }): void
    /** Take a pane out; its sibling takes the split's room. */
    remove(group: string): void
    /** Whether a handle is being dragged now (the test surface's `resizing`). */
    resizing?(): boolean
    /** Set a split's first share (`fraction`, kept within the bounds). */
    resize(split: string, fraction: number): void
    subscribe(listener: (event: SplitEvent) => void): () => void
    destroy(): void
}

/** How far a handle may go: neither pane under 15 % of its split. */
const LEAST = 0.15

let splits = 0

/** The default `Splits`, drawn in `container` (which the panes fill). */
export function createSplits(container: HTMLElement): Splits {
    let root: LayoutNode | null = null
    const panes = new Map<string, HTMLElement>()
    const handles = new Map<string, HTMLElement>()
    const listeners = new Set<(event: SplitEvent) => void>()
    const say = (type: SplitEvent['type']) => {
        for (const listener of [...listeners]) listener({ type, layout: root })
    }
    container.classList.add('ezco-mde-splits')

    // ==========================================================================
    // Drawing: the tree to boxes, in fractions of the container
    // ==========================================================================

    type Box = { x: number; y: number; w: number; h: number }
    const pct = (n: number) => `${+(n * 100).toFixed(4)}%`
    const place = (element: HTMLElement, box: Box) => {
        element.style.insetInlineStart = pct(box.x)
        element.style.top = pct(box.y)
        element.style.inlineSize = pct(box.w)
        element.style.blockSize = pct(box.h)
        // Which of the container's edges the pane stands on (`top`, `bottom`,
        // `start`, `end`, logical): a host styles by it what meets its own
        // chrome there (the demo's title bar: its lights before the tabs of
        // the pane at the top's start, its theme switch after those of the
        // pane at the top's end). Written only when it changes.
        const near = (n: number) => Math.abs(n) < 1e-6
        const edges = [near(box.y) && 'top', near(box.y + box.h - 1) && 'bottom', near(box.x) && 'start', near(box.x + box.w - 1) && 'end'].filter(Boolean).join(' ')
        if (element.dataset.edges !== edges) element.dataset.edges = edges
    }
    /** Where each split's box is, for the handle's drag. */
    const boxes = new Map<string, Box>()

    function draw() {
        boxes.clear()
        const seen = new Set<string>()
        const walk = (node: LayoutNode, box: Box) => {
            if (node.type === 'group') {
                const pane = panes.get(node.group)
                if (pane) place(pane, box)
                return
            }
            seen.add(node.id)
            boxes.set(node.id, box)
            const f = node.fraction
            const [a, b]: [Box, Box] = node.direction === 'row'
                ? [{ ...box, w: box.w * f }, { ...box, x: box.x + box.w * f, w: box.w * (1 - f) }]
                : [{ ...box, h: box.h * f }, { ...box, y: box.y + box.h * f, h: box.h * (1 - f) }]
            walk(node.children[0], a)
            walk(node.children[1], b)
            // The handle on the seam: a line between the two panes, its
            // grip wider than it is drawn (styles.ts).
            const handle = handles.get(node.id) ?? makeHandle(node.id)
            handle.dataset.direction = node.direction
            place(handle, node.direction === 'row' ? { x: b.x, y: box.y, w: 0, h: box.h } : { x: box.x, y: b.y, w: box.w, h: 0 })
        }
        if (root) walk(root, { x: 0, y: 0, w: 1, h: 1 })
        for (const [id, handle] of handles) {
            if (seen.has(id)) continue
            handle.remove()
            handles.delete(id)
        }
    }

    // ==========================================================================
    // The handle: drag to resize, double-click for halves again
    // ==========================================================================

    function makeHandle(id: string): HTMLElement {
        const handle = document.createElement('div')
        handle.className = 'ezco-mde-split-handle'
        handle.setAttribute('role', 'separator')
        handle.title = 'Drag to resize; double-click for halves'
        handle.dataset.split = id
        handle.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return
            const node = findSplit(id)
            const box = boxes.get(id)
            if (!node || !box) return
            event.preventDefault()
            handle.setPointerCapture(event.pointerId)
            handle.classList.add('is-held')
            container.classList.add('is-resizing')
            // In a right-to-left page the inline axis runs from the right:
            // the pointer is measured from the split's inline-start edge.
            const rtl = getComputedStyle(container).direction === 'rtl'
            const move = (e: PointerEvent) => {
                const rect = container.getBoundingClientRect()
                const fraction = node.direction === 'row'
                    ? ((rtl ? rect.right - e.clientX : e.clientX - rect.left) / rect.width - box.x) / box.w
                    : ((e.clientY - rect.top) / rect.height - box.y) / box.h
                setFraction(node, fraction)
            }
            const up = () => {
                handle.removeEventListener('pointermove', move)
                handle.removeEventListener('pointerup', up)
                handle.removeEventListener('pointercancel', up)
                handle.classList.remove('is-held')
                container.classList.remove('is-resizing')
                say('resize')
            }
            handle.addEventListener('pointermove', move)
            handle.addEventListener('pointerup', up)
            handle.addEventListener('pointercancel', up)
        })
        handle.addEventListener('dblclick', () => {
            const node = findSplit(id)
            if (!node) return
            setFraction(node, 0.5)
            say('resize')
        })
        container.appendChild(handle)
        handles.set(id, handle)
        return handle
    }

    function setFraction(node: Extract<LayoutNode, { type: 'split' }>, fraction: number) {
        if (!Number.isFinite(fraction)) return
        const kept = Math.max(LEAST, Math.min(1 - LEAST, fraction))
        if (kept === node.fraction) return
        node.fraction = kept
        draw()
    }

    // ==========================================================================
    // The tree
    // ==========================================================================

    function findSplit(id: string, node: LayoutNode | null = root): Extract<LayoutNode, { type: 'split' }> | null {
        if (!node || node.type === 'group') return null
        if (node.id === id) return node
        return findSplit(id, node.children[0]) ?? findSplit(id, node.children[1])
    }

    /** Put `next` where the node satisfying `match` is; true when found. */
    function replace(match: (node: LayoutNode) => boolean, next: (node: LayoutNode) => LayoutNode): boolean {
        if (!root) return false
        if (match(root)) {
            root = next(root)
            return true
        }
        const walk = (node: LayoutNode): boolean => {
            if (node.type === 'group') return false
            for (const i of [0, 1] as const) {
                if (match(node.children[i])) {
                    node.children[i] = next(node.children[i])
                    return true
                }
                if (walk(node.children[i])) return true
            }
            return false
        }
        return walk(root)
    }

    const isGroup = (group: string) => (node: LayoutNode) => node.type === 'group' && node.group === group

    return {
        layout: () => root,
        resizing: () => container.classList.contains('is-resizing'),
        add(group, element, beside) {
            element.classList.add('ezco-mde-split-pane')
            panes.set(group, element)
            container.appendChild(element)
            const leaf: LayoutNode = { type: 'group', group }
            const halved = !!root && !!beside && replace(isGroup(beside.group), (node) => ({
                type: 'split',
                id: `split-${++splits}`,
                direction: beside.direction,
                fraction: Math.max(LEAST, Math.min(1 - LEAST, beside.fraction ?? 0.5)),
                children: [node, leaf],
            }))
            // No pane to halve (the first, or `beside` names none): the
            // first fills the room, any other halves the whole along a row.
            if (!halved) root = root ? { type: 'split', id: `split-${++splits}`, direction: beside?.direction ?? 'row', fraction: 0.5, children: [root, leaf] } : leaf
            draw()
            say('split')
        },
        remove(group) {
            const pane = panes.get(group)
            panes.delete(group)
            pane?.remove()
            if (!root) return
            if (isGroup(group)(root)) root = null
            else
                replace(
                    (node) => node.type === 'split' && node.children.some(isGroup(group)),
                    (node) => (node as Extract<LayoutNode, { type: 'split' }>).children.find((child) => !isGroup(group)(child))!,
                )
            draw()
            say('remove')
        },
        resize(split, fraction) {
            const node = findSplit(split)
            if (!node) return
            setFraction(node, fraction)
            say('resize')
        },
        subscribe(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        destroy() {
            for (const handle of handles.values()) handle.remove()
            handles.clear()
            listeners.clear()
            container.classList.remove('ezco-mde-splits')
        },
    }
}
