// SPDX-License-Identifier: AGPL-3.0-only
/** A line the borderless design keeps, and why. */
export interface KeptLine {
    /** A selector the element drawing the line matches. */
    match: string
    /** Only a line of this kind, where the reason is about one. */
    kind?: 'border' | 'ring' | 'rule'
    reason: string
}
/** An element that draws a visible line. */
export interface VisibleLine {
    component: string
    kind: 'border' | 'ring' | 'rule'
    /** Why `none` keeps it, `focus ring`, or null: a finding. */
    kept: string | null
    /** `left,top widthxheight`, for a failure's message. */
    where: string
}
export const KEPT: KeptLine[]
export function visibleLines(kept: KeptLine[], root?: Element): VisibleLine[]
