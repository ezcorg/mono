// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The tab strip: one row holding a group's tabs, the field standing in it as
 * the shown tab, a close button on that field, and "+" after the last tab.
 * Shared by every tab strip there is: a code window's (the toolbar of a
 * block that stands in a group of blocks) and a host's own tabs around an
 * editor (the markdown editor's workspace panes), so the two cannot drift
 * apart. `ToolbarCore` holds one and gives it its field; a host draws tabs
 * by answering `ToolbarHost.tabs()`.
 *
 * What it owns:
 *
 * - The DOM. A tab drawn is kept: `update` patches a tab's name, icon and
 *   dirty dot in place and moves nothing that kept its place, so a switch, a
 *   dot coming and going or a rename puts nothing in and takes nothing out
 *   ("nothing flashes"; the editor's `watchChrome` counts it).
 * - The keys: ←/→ (mirrored right to left), Home and End move between the
 *   tabs and the field; Enter or Space shows a tab; Delete closes it.
 * - The dirty dot, in the close button's place until pointed at.
 * - The scroll: the strip scrolls sideways when the tabs outgrow it (the
 *   wheel scrolls it), and the shown tab is brought into view. While it is
 *   scrolled off an end, that end is marked (`cm-toolbar-strip-more-left`,
 *   `-more-right`, physical sides) for the look to fade it.
 * - The floors a host's look may shrink the tabs to (m8 C6): each tab's
 *   label and the field's input publish their natural width
 *   (`--cm-tab-natural`) and the rest of their tab's (`--cm-tab-rest`), so
 *   a floor can be `min(natural, N ch)` and never widen a short name.
 *   Measured when the tabs change, the strip resizes or the field is typed
 *   in; never per frame.
 * - Where "+" stands: after the last tab, inside the strip, or (a host's
 *   bar, `addAfterStrip`) right after the strip, outside what scrolls, so
 *   the tabs pass under the strip's edge and never under "+".
 * - Where the field stands, from the strip's inline-start edge, published
 *   as `--cm-toolbar-tab-start` for the dropdown to hang from (and the
 *   physical `--cm-toolbar-tab-left`).
 * - The look (`tabStripStyles`): a window's tabs, on a tint, the shown one
 *   joined to the surface under it. Written in logical properties, so a
 *   right-to-left page mirrors it.
 */
import { StyleModule } from "style-mod";
import type { ToolbarTab } from "./toolbar-core";

/** What a press in the strip asks of its host. */
export interface TabStripHost {
    activate(id: string): void;
    close(id: string): void;
    add(): void;
}

/** A tab's parts, kept for patching. */
interface DrawnTab {
    button: HTMLButtonElement;
    icon: HTMLElement;
    label: HTMLElement;
    close: HTMLElement;
}

/** Dispatched on a strip (`TabStrip.dom`) by a host that has just shown
 *  it: the floors are measured at once (`TabStrip.measure`). */
export const MEASURE_EVENT = "cm-toolbar-strip-measure";

export class TabStrip {
    /** The row (`cm-toolbar-strip`), scrolled sideways when it overflows. */
    readonly dom: HTMLElement;
    readonly tabsBefore: HTMLElement;
    readonly tabsAfter: HTMLElement;
    /** The shown tab's close button, in the field's container. */
    readonly closeButton: HTMLButtonElement;
    /** Whether the last `update` had tabs. */
    tabbed = false;
    /** Whether the field is the first thing in the strip. */
    firstActive = true;

    private activeId: string | null = null;
    private drawn = new Map<string, DrawnTab>();
    private addButton: HTMLButtonElement | null = null;
    private observer: ResizeObserver | null = null;
    private settleTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly addAfterStrip: boolean;
    /** The strip's wheel listener, while it overflows. */
    private wheeling = false;
    private readonly onWheel = (e: WheelEvent) => {
        if (this.dom.scrollWidth <= this.dom.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        e.preventDefault();
        this.dom.scrollLeft += this.rtl() ? -e.deltaY : e.deltaY;
    };

    /**
     * `fieldStart` is the field's first part (where it starts: an icon
     * column) and `fieldBox` its container (which takes the close button);
     * `placed` is told where the field stands whenever it may have moved.
     */
    constructor(
        private readonly fieldStart: HTMLElement,
        private readonly fieldBox: HTMLElement,
        private readonly host: () => TabStripHost,
        private readonly placed: (start: string, left: string) => void,
        options: { addAfterStrip?: boolean } = {},
    ) {
        this.addAfterStrip = !!options.addAfterStrip;
        this.dom = document.createElement("div");
        this.dom.className = "cm-toolbar-strip";
        this.tabsBefore = document.createElement("div");
        this.tabsBefore.className = "cm-toolbar-tabs cm-toolbar-tabs-before";
        this.tabsAfter = document.createElement("div");
        this.tabsAfter.className = "cm-toolbar-tabs cm-toolbar-tabs-after";
        this.dom.append(this.tabsBefore, fieldStart, fieldBox, this.tabsAfter);

        this.closeButton = document.createElement("button");
        this.closeButton.type = "button";
        this.closeButton.className = "cm-toolbar-tab-close";
        this.closeButton.textContent = "×";
        this.closeButton.hidden = true;
        this.closeButton.addEventListener("mousedown", (e) => e.preventDefault());
        this.closeButton.addEventListener("click", (e) => {
            e.stopPropagation();
            if (this.activeId !== null) this.host().close(this.activeId);
        });
        fieldBox.appendChild(this.closeButton);

        // Scrolled: the dropdown follows the field. The wheel's vertical turn
        // scrolls the strip sideways, toward the inline end, as a tab bar's.
        this.dom.addEventListener("scroll", () => {
            this.place();
            this.markEdges();
        }, { passive: true });
        // The wheel's turn taken for the strip's own sideways scroll: a
        // listener that cancels the wheel, so it is there only while the
        // strip overflows (`markEdges`). Always there, every code window's
        // tab bar was a region whose wheel events the page must see before
        // anything scrolls (no scrolling off the main thread over it), for
        // a strip that almost never overflows (m8 D3).
        this.dom.addEventListener("keydown", (e) => this.onKey(e));
        if (typeof ResizeObserver !== "undefined") {
            // The strip resized, or the field (grown to a name that arrived
            // after the tabs were drawn): the field kept in view.
            this.observer = new ResizeObserver(() => this.settle());
            this.observer.observe(this.dom);
            this.observer.observe(fieldBox);
        }
        // Typed in: the field's natural width changed (its floor with it).
        fieldBox.addEventListener("input", () => this.settle());
        // A host showing a strip that was hidden (a workspace's tab: its
        // tabs drawn while hidden were never measured) asks for the floors
        // at once, before it reads where the tabs stand.
        this.dom.addEventListener(MEASURE_EVENT, () => this.measure());
        mountTabStripStyles();
    }

    /** Draw `tabs` (the field is the `active` one; none: no tabs at all). */
    update(tabs: ToolbarTab[]) {
        this.tabbed = tabs.length > 0;
        this.closeButton.hidden = !this.tabbed;
        const active = Math.max(0, tabs.findIndex((tab) => tab.active));
        this.firstActive = !this.tabbed || active === 0;
        this.activeId = this.tabbed ? tabs[active].id : null;
        this.fieldBox.classList.toggle("cm-toolbar-field-struck", !!tabs[active]?.struck);
        const before: HTMLElement[] = [];
        const after: HTMLElement[] = [];
        const drawn = new Map<string, DrawnTab>();
        if (this.tabbed) {
            const shown = tabs[active];
            const closeLabel = `Close ${shown.label}`;
            if (this.closeButton.title !== closeLabel) {
                this.closeButton.title = closeLabel;
                this.closeButton.setAttribute("aria-label", closeLabel);
            }
            this.closeButton.classList.toggle("cm-toolbar-tab-dirty", !!shown.dirty);
            tabs.forEach((tab, i) => {
                if (i === active) return;
                const kept = this.drawn.get(tab.id);
                const part = kept ? this.patch(kept, tab) : this.render(tab);
                drawn.set(tab.id, part);
                (i < active ? before : after).push(part.button);
            });
            if (!this.addAfterStrip) after.push(this.add());
        }
        this.drawn = drawn;
        place(this.tabsBefore, before);
        place(this.tabsAfter, after);
        this.placeAdd();
        this.place();
        this.settle();
    }

    /** "+" after the strip, outside it (`addAfterStrip`), shown with tabs. */
    private placeAdd() {
        if (!this.addAfterStrip) return;
        const add = this.add();
        add.hidden = !this.tabbed;
        if (this.dom.parentElement && this.dom.nextElementSibling !== add) this.dom.after(add);
    }

    /** Once laid out, the shown tab brought into view: in the next frame and
     *  once more a moment later, for what lays out after it (the field grown
     *  to a name that arrives late, a block shown from hidden). Reads happen
     *  outside the resize observer's own turn, so they never queue it
     *  against itself. */
    settle() {
        requestAnimationFrame(() => {
            if (!this.dom.isConnected) return;
            this.placeAdd();
            this.measure();
            this.reveal();
            this.markEdges();
        });
        if (this.settleTimer) clearTimeout(this.settleTimer);
        this.settleTimer = setTimeout(() => {
            this.settleTimer = null;
            if (!this.dom.isConnected) return;
            this.measure();
            this.reveal();
            this.markEdges();
        }, 80);
    }

    /**
     * Each tab's natural label width and the rest of the tab, and the
     * field's, as custom properties (`--cm-tab-natural`, `--cm-tab-rest`)
     * for the look's floors. A part not drawn (a hidden tab's bar) measures
     * nothing and is left as it was. The natural width is the text's own,
     * measured exactly (not `scrollWidth`, which is rounded: a floor a
     * fraction under the text cut its last letter, and one a fraction over
     * held the strip a fraction wider than it had measured itself, which
     * cut a name with room to spare).
     */
    private measure() {
        // "+" beside the strip: the room it takes from the bar
        // (`--cm-tab-add-room` on the bar, for the field's cap).
        const panel = this.dom.parentElement;
        const add = this.addButton;
        if (this.addAfterStrip && panel && add && !add.hidden && add.getClientRects().length) {
            const c = getComputedStyle(add);
            const room = `${Math.ceil((add.getBoundingClientRect().width + parseFloat(c.marginLeft) + parseFloat(c.marginRight)) * 64) / 64}px`;
            if (panel.style.getPropertyValue("--cm-tab-add-room") !== room) panel.style.setProperty("--cm-tab-add-room", room);
        }
        const parts: [HTMLElement, HTMLElement][] = [];
        for (const { button, label } of this.drawn.values()) parts.push([button, label]);
        const input = this.fieldBox.querySelector<HTMLElement>("input");
        if (input) parts.push([this.fieldBox, input]);
        for (const [box, inner] of parts) {
            if (!box.isConnected || box.getClientRects().length === 0) continue;
            const natural = naturalWidth(inner);
            // The rest: the box's own edges and its other parts (icon,
            // close button), summed, never the box less the text (a box
            // held wider by its floor would hold itself wider still).
            const cs = getComputedStyle(box);
            let rest = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
            for (const child of box.children) {
                if (child === inner || !(child instanceof HTMLElement)) continue;
                const c = getComputedStyle(child);
                if (c.display === "none" || c.position === "absolute") continue;
                rest += child.getBoundingClientRect().width + parseFloat(c.marginLeft) + parseFloat(c.marginRight);
            }
            const ic = getComputedStyle(inner);
            rest += parseFloat(ic.marginLeft) + parseFloat(ic.marginRight);
            rest = Math.ceil(rest * 100) / 100;
            const n = `${natural}px`;
            const r = `${rest}px`;
            if (box.style.getPropertyValue("--cm-tab-natural") !== n) box.style.setProperty("--cm-tab-natural", n);
            if (box.style.getPropertyValue("--cm-tab-rest") !== r) box.style.setProperty("--cm-tab-rest", r);
        }
    }

    /** The strip's ends marked while there is more past them (physical
     *  sides, so a right-to-left strip needs nothing of its own). */
    private markEdges() {
        const strip = this.dom;
        const max = strip.scrollWidth - strip.clientWidth;
        // In a right-to-left strip `scrollLeft` runs from 0 down to -max.
        const fromLeft = this.rtl() ? max + strip.scrollLeft : strip.scrollLeft;
        // A pixel of overflow is rounding (WebKit measured the strips of
        // code windows a pixel over their content), not more to scroll to.
        const left = max > 1 && fromLeft > 0.5;
        const right = max > 1 && fromLeft < max - 0.5;
        if (strip.classList.contains("cm-toolbar-strip-more-left") !== left) strip.classList.toggle("cm-toolbar-strip-more-left", left);
        if (strip.classList.contains("cm-toolbar-strip-more-right") !== right) strip.classList.toggle("cm-toolbar-strip-more-right", right);
        // The wheel turned into the sideways scroll only while there is one.
        const overflows = max > 1;
        if (overflows !== this.wheeling) {
            this.wheeling = overflows;
            if (overflows) strip.addEventListener("wheel", this.onWheel, { passive: false });
            else strip.removeEventListener("wheel", this.onWheel);
        }
    }

    /** Where the field starts, from the strip's panel's inline-start edge
     *  (the strip's scroll taken off: the dropdown is the panel's). */
    place() {
        const panel = this.dom.parentElement;
        if (!panel) return;
        const p = panel.getBoundingClientRect();
        const f = this.fieldStart.getBoundingClientRect();
        // From the panel's padding edge, where `inset-inline-start` counts from.
        const left = f.left - p.left - panel.clientLeft;
        const start = this.rtl() ? p.left + panel.clientLeft + panel.clientWidth - f.right : left;
        this.placed(`${Math.round(start * 100) / 100}px`, `${Math.round(left * 100) / 100}px`);
    }

    destroy() {
        this.dom.removeEventListener("wheel", this.onWheel);
        this.observer?.disconnect();
        this.observer = null;
        if (this.settleTimer) clearTimeout(this.settleTimer);
        if (this.addAfterStrip) this.addButton?.remove();
    }

    // -----------------------------------------------------------------------

    private rtl(): boolean {
        return getComputedStyle(this.dom).direction === "rtl";
    }

    /** The strip scrolled so the field (the shown tab) is in view, a little
     *  clear of the edge. In rects, so either direction is the same sum. */
    private reveal() {
        const strip = this.dom;
        if (strip.scrollWidth <= strip.clientWidth) return;
        const s = strip.getBoundingClientRect();
        const a = this.fieldStart.getBoundingClientRect();
        const b = this.fieldBox.getBoundingClientRect();
        const left = Math.min(a.left, b.left);
        const right = Math.max(a.right, b.right);
        // Clear of the edge by the fade's 16px where there is room; a field
        // as wide as the strip (its floor, at a phone's width) as clear as
        // it can be, never pushed past the other end.
        const clear = Math.max(0, Math.min(16, (s.width - (right - left)) / 2));
        if (left < s.left + clear) strip.scrollLeft -= s.left + clear - left;
        else if (right > s.right - clear) strip.scrollLeft += right - (s.right - clear);
    }

    private render(tab: ToolbarTab): DrawnTab {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cm-toolbar-tab";
        const icon = document.createElement("span");
        icon.className = "cm-toolbar-tab-icon";
        const label = document.createElement("span");
        label.className = "cm-toolbar-tab-label";
        // A close button inside a button is not allowed: a span with the role.
        const close = document.createElement("span");
        close.className = "cm-toolbar-tab-close";
        close.setAttribute("role", "button");
        close.tabIndex = -1;
        close.textContent = "×";
        button.append(icon, label, close);
        button.dataset.tab = tab.id;
        button.addEventListener("mousedown", (e) => e.preventDefault());
        button.addEventListener("click", (e) => { e.stopPropagation(); this.host().activate(button.dataset.tab!); });
        close.addEventListener("click", (e) => { e.stopPropagation(); this.host().close(button.dataset.tab!); });
        return this.patch({ button, icon, label, close }, tab);
    }

    /** A drawn tab brought to what `tab` says, touching only what differs. */
    private patch(part: DrawnTab, tab: ToolbarTab): DrawnTab {
        const { button, icon, label, close } = part;
        if (button.title !== tab.label) {
            button.title = tab.label;
            close.setAttribute("aria-label", `Close ${tab.label}`);
        }
        if (label.textContent !== tab.label) label.textContent = tab.label;
        if (icon.textContent !== tab.icon) icon.textContent = tab.icon;
        if (icon.style.color !== (tab.iconColor ?? "")) icon.style.color = tab.iconColor ?? "";
        button.classList.toggle("cm-toolbar-tab-struck", !!tab.struck);
        close.classList.toggle("cm-toolbar-tab-dirty", !!tab.dirty);
        return part;
    }

    private add(): HTMLButtonElement {
        if (this.addButton) return this.addButton;
        const add = document.createElement("button");
        add.type = "button";
        add.className = "cm-toolbar-tab cm-toolbar-tab-add";
        // Drawn, not the face's "+": a plus sign's ink stands on the
        // face's math axis, over the middle of its line, so a button
        // centred in a row showed its mark 1 to 2px high (which no layout
        // measure sees: the character's box was on the line). A drawing's
        // box is its ink.
        add.innerHTML = PLUS_GLYPH;
        add.title = "Open a file in a new tab";
        add.setAttribute("aria-label", "Open a file in a new tab");
        add.addEventListener("mousedown", (e) => e.preventDefault());
        add.addEventListener("click", (e) => { e.stopPropagation(); this.host().add(); });
        // Outside the strip, its keys are not the strip's own listener's.
        if (this.addAfterStrip) add.addEventListener("keydown", (e) => this.onKey(e));
        this.addButton = add;
        return add;
    }

    /** The strip's keys, on a tab (the field's own keys are the toolbar's). */
    private onKey(e: KeyboardEvent) {
        const target = e.target as HTMLElement;
        const tab = target.closest?.<HTMLElement>(".cm-toolbar-tab");
        if (!tab || !(this.dom.contains(tab) || tab === this.addButton)) return;
        const id = tab.dataset.tab;
        // The tabs in order, the field in the shown tab's place, "+" last.
        const stops: HTMLElement[] = [...this.tabsBefore.children as HTMLCollectionOf<HTMLElement>, this.fieldBox.querySelector<HTMLElement>("input") ?? this.fieldBox, ...this.tabsAfter.children as HTMLCollectionOf<HTMLElement>, ...(this.addAfterStrip && this.addButton && !this.addButton.hidden ? [this.addButton] : [])];
        const at = stops.indexOf(tab);
        const forward = this.rtl() ? "ArrowLeft" : "ArrowRight";
        const back = this.rtl() ? "ArrowRight" : "ArrowLeft";
        let to: HTMLElement | undefined;
        if (e.key === forward) to = stops[at + 1];
        else if (e.key === back) to = stops[at - 1];
        else if (e.key === "Home") to = stops[0];
        else if (e.key === "End") to = stops[stops.length - 1];
        else if ((e.key === "Delete" || e.key === "Backspace") && id !== undefined) {
            e.preventDefault();
            e.stopPropagation();
            this.host().close(id);
            return;
        } else return;
        e.preventDefault();
        e.stopPropagation();
        to?.focus();
    }
}

/** What `inner` (a tab's label, the field's input) is wide with all its
 *  text shown: the text's width (a Range over a label's text; an input's
 *  value, or its placeholder, measured in its font), its padding and
 *  border, never under its own `min-width`; rounded up to the layout's
 *  1/64 px. */
let measuring: CanvasRenderingContext2D | null = null;
function naturalWidth(inner: HTMLElement): number {
    const cs = getComputedStyle(inner);
    let text = 0;
    if (inner instanceof HTMLInputElement) {
        measuring ??= document.createElement("canvas").getContext("2d");
        if (measuring) {
            measuring.font = cs.font;
            text = measuring.measureText(inner.value || inner.placeholder).width;
        } else text = inner.scrollWidth;
    } else {
        const range = document.createRange();
        range.selectNodeContents(inner);
        text = range.getBoundingClientRect().width;
    }
    const edges = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const min = parseFloat(cs.minWidth) || 0;
    return Math.ceil(Math.max(text + edges, min) * 64) / 64;
}

/** `parent`'s children made `children`, moving only what is out of place
 *  (an `append` of a node already in place is a removal and an insertion). */
/** "+": two strokes in a 16px box, in the current colour. */
const PLUS_GLYPH = '<svg class="cm-toolbar-tab-add-glyph" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

function place(parent: HTMLElement, children: HTMLElement[]) {
    children.forEach((child, i) => {
        if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] ?? null);
    });
    while (parent.children.length > children.length) parent.lastElementChild!.remove();
}

// ---------------------------------------------------------------------------
// The look
// ---------------------------------------------------------------------------

type Rules = Record<string, Record<string, string | number>>;

/**
 * A window's tab strip: each tab on a tint, a hairline round its top and
 * sides, the shown one (the field) on the surface under the strip and joined
 * to it, the dropdown hanging from it, "+" bare after the last. `S` is the
 * window (whatever holds the toolbar), `panel` its toolbar's panel, as
 * selectors strong enough for the host's sheet; the window sets the
 * variables the rules read:
 *
 * - `--cm-tab-border`, `--cm-tab-tint`: the hairline and the tabs' tint;
 * - `--cm-tab-col`, `--cm-tab-lineno`: a tab's icon column and the glyph's
 *   box in it (the glyph right-aligned, at the inline end);
 * - `--cm-tab-gcol`, `--cm-tab-glineno`: the first tab's, with `gutter`;
 * - `--cm-background`, `--cm-foreground`: the surface and the ink.
 * - `--cm-tab-list-bg` (optional): the dropdown's surface where it is not
 *   the tab's own; `--cm-tab-shadow` (optional): what lifts it;
 *   `--cm-tab-hover` (optional): a tab pointed at.
 *
 * `gutter` (a code window's): the first tab keeps the code's gutter column,
 * its glyph on the line numbers and its name on the code, shown or not. A
 * strip with no code under it has no gutter to keep and leaves it out, so no
 * tab moves its icon or name as it is shown.
 *
 * The shown tab's icon column stands before the field's box and under it
 * (a negative inline-start margin), and its name starts the same gap after
 * the icon column as a tab's: a tab and the field draw their parts at the
 * same places.
 */
export function tabStripStyles(S: string, panel: string, { gutter }: { gutter: boolean }): Rules {
    const rules: Rules = {
        // The bar: bare but for the tabs, the tabs standing on its bottom edge.
        [panel]: {
            position: 'relative',
            'box-sizing': 'border-box',
            'min-height': '30px',
            'padding-block': 0,
            'padding-inline': '0 8px',
        },
        // The strip the tabs stand in, on its bottom edge; the shown tab
        // reaches a pixel below it onto the surface's border, so the strip
        // (which clips, scrolling sideways) keeps that pixel inside itself.
        // The same at its inline start: the shown tab's hairline stands a
        // pixel before its icon column (where a tab's is), so a shown first
        // tab's left edge lay outside the strip and was cut off. The strip
        // reaches a pixel out and pads it back: nothing in it moves.
        [`${S} .cm-toolbar-strip`]: {
            'align-items': 'flex-end',
            'padding-bottom': '1px',
            'margin-bottom': '-1px',
            'padding-inline-start': '1px',
            'margin-inline-start': '-1px',
        },
        // The icon column over the shown tab's inline-start end.
        [`${S} .cm-toolbar-state-icon-container`]: {
            position: 'relative',
            'z-index': 3,
            'align-self': 'center',
            width: 'var(--cm-tab-col, 26px)',
            'min-width': 0,
        },
        [`${S} .cm-toolbar-state-icon`]: {
            'box-sizing': 'border-box',
            width: 'var(--cm-tab-lineno, 26px)',
            'min-width': 0,
            'padding-inline': '0 3px',
            'text-align': 'end',
        },
        // The shown tab: the field, on the surface, a hairline round its top
        // and sides, standing a pixel over the surface's edge so the two are
        // one. Its box starts under the icon column (its 1px hairline
        // outside it, as a tab's is), so its parts are where a tab's are.
        [`${S} .cm-toolbar-input-container`]: {
            position: 'relative',
            'z-index': 2,
            // Never squeezed by the other tabs: the strip scrolls instead.
            flex: 'none',
            'min-width': 0,
            'box-sizing': 'border-box',
            height: '31px',
            'margin-bottom': '-1px',
            'margin-inline-start': 'calc(-1px - var(--cm-tab-col, 26px))',
            'padding-inline': 'var(--cm-tab-col, 26px) 6px',
            border: '1px solid var(--cm-tab-border, color-mix(in srgb, var(--cm-foreground, currentColor) 18%, transparent))',
            'border-bottom': 'none',
            'border-radius': '7px 7px 0 0',
            background: 'var(--cm-background)',
        },
        [`${S} .cm-toolbar-input`]: {
            'field-sizing': 'content',
            width: 'auto',
            // As wide as its name, as a tab's is: a floor under a short name
            // (`test.md`, 7ch) made the shown tab a character wider than the
            // same tab not shown, and moved every tab after it. The floor
            // is for typing (focused) and for an empty field (its
            // placeholder).
            'min-width': 0,
            'max-width': 'min(40ch, 50vw)',
            // The gap after the icon column: a tab's name's.
            padding: 0,
            'padding-inline': 'var(--cm-tab-gap, 13px) 4px',
            'line-height': '30px',
            margin: 0,
            border: 'none',
        },
        [`${S} .cm-toolbar-input:focus, ${S} .cm-toolbar-input:placeholder-shown`]: {
            'min-width': '8ch',
        },
        // The other tabs: on a tint, a little shorter, muted until pointed at.
        [`${S} .cm-toolbar-tabs`]: {
            gap: '3px',
            'align-items': 'flex-end',
        },
        [`${S} .cm-toolbar-tabs-before`]: {
            'margin-inline-end': '3px',
        },
        [`${S} .cm-toolbar-tabs-after`]: {
            'margin-inline-start': '3px',
        },
        // A tab's icon stands in a column as wide as the field's, its name the
        // same gap after it, so a tab's icon and name do not move as it
        // becomes the shown one.
        [`${S} .cm-toolbar-tab`]: {
            gap: 0,
            height: '28px',
            margin: 0,
            padding: 0,
            'padding-inline-end': '6px',
            border: '1px solid var(--cm-tab-border, color-mix(in srgb, var(--cm-foreground, currentColor) 18%, transparent))',
            'border-bottom': 'none',
            'border-radius': '7px 7px 0 0',
            background: 'var(--cm-tab-tint, color-mix(in srgb, var(--cm-foreground, currentColor) 6%, var(--cm-background, transparent)))',
            color: 'var(--cm-foreground)',
            'box-shadow': 'none',
            opacity: 0.72,
            transition: 'opacity 120ms ease-out, background-color 120ms ease-out',
        },
        [`${S} .cm-toolbar-tab:hover, ${S} .cm-toolbar-tab:focus-visible`]: {
            opacity: 1,
            // (`--cm-tab-hover`: a host whose shown tab is not the
            // strongest tint of the strip says what a pointed-at tab is.)
            background: 'var(--cm-tab-hover, color-mix(in srgb, var(--cm-foreground) 10%, var(--cm-background)))',
            outline: 'none',
        },
        // Inset: the strip clips what is outside a tab.
        [`${S} .cm-toolbar-tab:focus-visible`]: {
            outline: '2px solid var(--cm-toolbar-focus, Highlight)',
            'outline-offset': '-2px',
        },
        // As the field lays its glyph out: at the inline end of a box the
        // column's width less its trailing room.
        [`${S} .cm-toolbar-tab > .cm-toolbar-tab-icon`]: {
            'box-sizing': 'border-box',
            width: 'var(--cm-tab-lineno, 26px)',
            'padding-inline': '0 3px',
            'text-align': 'end',
        },
        [`${S} .cm-toolbar-tab > .cm-toolbar-tab-label`]: {
            padding: 0,
            'padding-inline': 'calc(var(--cm-tab-col, 26px) - var(--cm-tab-lineno, 26px) + var(--cm-tab-gap, 13px)) 4px',
        },
        // "+": bare, no tab's hairline or tint, until pointed at.
        [`${S} .cm-toolbar-tab.cm-toolbar-tab-add`]: {
            padding: '0 8px',
            border: 'none',
            background: 'transparent',
            'border-radius': '6px',
            'margin-bottom': '1px',
            // (Its mark is a 16px drawing: the same in a pane's bar as in
            // a code window's, whatever the type's size.)
            'justify-content': 'center',
        },
        [`${S} .cm-toolbar-tab.cm-toolbar-tab-add > .cm-toolbar-tab-add-glyph`]: {
            display: 'block',
            flex: 'none',
        },
        [`${S} .cm-toolbar-tab.cm-toolbar-tab-add:hover`]: {
            background: 'var(--cm-tab-tint, color-mix(in srgb, var(--cm-foreground, currentColor) 6%, var(--cm-background, transparent)))',
        },
        // The dropdown: the shown tab opened. It hangs from the tab's own
        // edges with no gap, square at the corner the tab stands on, in the
        // tab's own hairline, so tab and list read as one piece.
        [`${panel} .cm-search-results`]: {
            left: 'auto',
            right: 'auto',
            'inset-inline-start': 'var(--cm-toolbar-tab-start, 0px)',
            width: 'max-content',
            'min-width': '260px',
            'max-width': 'min(560px, calc(100% - var(--cm-toolbar-tab-start, 0px)))',
            'margin-top': 0,
            padding: '4px',
            'box-sizing': 'border-box',
            // (`--cm-tab-list-bg`: a host that draws the list as a menu of
            // its own surface, not as the tab opened.)
            background: 'var(--cm-tab-list-bg, var(--cm-background))',
            border: '1px solid var(--cm-tab-border, color-mix(in srgb, var(--cm-foreground, currentColor) 18%, transparent))',
            'border-radius': '8px',
            'border-start-start-radius': 0,
            'box-shadow': 'var(--cm-tab-shadow, none)',
            'max-height': `calc(1.4em * 12)`,
        },
        [`${panel} .cm-search-result`]: {
            'border-radius': '4px',
            padding: '2px 0',
            'padding-inline-end': '6px',
        },
        // The rows' icon columns: the tab's less the list's own hairline and
        // padding (5px), so the icons end under the tab's and the labels start
        // where its name does.
        [`${panel} .cm-search-result > .cm-search-result-icon-container`]: {
            width: 'calc(var(--cm-tab-col, 26px) - 5px)',
            'min-width': 0,
        },
        [`${panel} .cm-search-result > .cm-search-result-icon-container > .cm-search-result-icon`]: {
            width: 'calc(var(--cm-tab-lineno, 26px) - 5px)',
            'min-width': 0,
            'padding-inline': '0 3px',
            'text-align': 'end',
        },
        [`${panel} .cm-search-result > .cm-search-result-label`]: {
            padding: 0,
            'padding-inline': 'var(--cm-tab-gap, 13px) 2px',
        },
        [`${panel} .cm-search-separator`]: {
            margin: '3px 6px',
        },
    };
    if (!gutter) return rules;
    return {
        ...rules,
        // The first tab, on the gutter's column (a code window's: its glyph on
        // the line numbers, its name on the code). The shown tab is first
        // when no tab stands before it (`cm-toolbar-first-active` on the
        // panel); the dropdown then follows the gutter too, since it hangs
        // from that tab.
        [`${panel}.cm-toolbar-first-active .cm-toolbar-state-icon-container`]: {
            width: 'var(--cm-tab-gcol, max(var(--cm-gutter-width, 2em), var(--cm-icon-col-width, 2em)))',
        },
        [`${panel}.cm-toolbar-first-active .cm-toolbar-state-icon-container > .cm-toolbar-state-icon`]: {
            width: 'var(--cm-tab-glineno, max(var(--cm-gutter-lineno-width, 2em), var(--cm-icon-col-width, 2em)))',
        },
        [`${panel}.cm-toolbar-first-active .cm-toolbar-state-icon-container + .cm-toolbar-input-container`]: {
            'margin-inline-start': 'calc(0px - var(--cm-tab-gcol, max(var(--cm-gutter-width, 2em), var(--cm-icon-col-width, 2em))))',
            'padding-inline-start': 'var(--cm-tab-gcol, max(var(--cm-gutter-width, 2em), var(--cm-icon-col-width, 2em)))',
        },
        [`${panel}.cm-toolbar-first-active .cm-toolbar-state-icon-container + .cm-toolbar-input-container > .cm-toolbar-input`]: {
            'padding-inline-start': '6px',
        },
        [`${panel}.cm-toolbar-first-active .cm-search-results .cm-search-result > .cm-search-result-icon-container`]: {
            width: 'calc(var(--cm-tab-gcol, max(var(--cm-gutter-width, 2em), var(--cm-icon-col-width, 2em))) - 5px)',
        },
        [`${panel}.cm-toolbar-first-active .cm-search-results .cm-search-result > .cm-search-result-icon-container > .cm-search-result-icon`]: {
            width: 'calc(var(--cm-tab-glineno, max(var(--cm-gutter-lineno-width, 2em), var(--cm-icon-col-width, 2em))) - 5px)',
        },
        [`${panel}.cm-toolbar-first-active .cm-search-results .cm-search-result > .cm-search-result-label`]: {
            'padding-inline-start': '6px',
        },
        // The first tab when another is shown: the same column, as a tab.
        [`${S} .cm-toolbar-tabs-before > .cm-toolbar-tab:first-child > .cm-toolbar-tab-icon`]: {
            width: 'var(--cm-tab-glineno, max(var(--cm-gutter-lineno-width, 2em), var(--cm-icon-col-width, 2em)))',
        },
        [`${S} .cm-toolbar-tabs-before > .cm-toolbar-tab:first-child > .cm-toolbar-tab-label`]: {
            'padding-inline-start': 'calc(var(--cm-tab-gcol, max(var(--cm-gutter-width, 2em), var(--cm-icon-col-width, 2em))) - var(--cm-tab-glineno, max(var(--cm-gutter-lineno-width, 2em), var(--cm-icon-col-width, 2em))) + 6px)',
        },
    };
}

/** The toolbar's type: 3px under the code's (`--cm-toolbar-font-size`). */
const TFS = 'var(--cm-toolbar-font-size, var(--cm-font-size, 16px))';

/**
 * What every strip has, whatever its look: the row that scrolls sideways
 * (its scrollbar hidden), the tab groups, a tab's box and type, its close
 * button, the dirty dot in the close button's place until pointed at, the
 * struck name of a block proposed for removal. Everything in the row is
 * `flex: none`: flex items shrink before a container overflows.
 */
const TAB_BASE = {
    '.cm-toolbar-strip': {
        display: 'flex',
        alignItems: 'center',
        flex: '1 1 auto',
        minWidth: 0,
        overflowX: 'auto',
        overflowY: 'hidden',
        scrollbarWidth: 'none',
    },
    '.cm-toolbar-strip::-webkit-scrollbar': {
        display: 'none',
    },
    // An end with more past it fades over 16px (TabStrip marks it; the
    // mask's colour is only its alpha).
    '.cm-toolbar-strip.cm-toolbar-strip-more-left': {
        maskImage: 'linear-gradient(to right, transparent, currentColor 16px)',
    },
    '.cm-toolbar-strip.cm-toolbar-strip-more-right': {
        maskImage: 'linear-gradient(to left, transparent, currentColor 16px)',
    },
    '.cm-toolbar-strip.cm-toolbar-strip-more-left.cm-toolbar-strip-more-right': {
        maskImage: 'linear-gradient(to right, transparent, currentColor 16px, currentColor calc(100% - 16px), transparent)',
    },
    '.cm-toolbar-tab.cm-toolbar-tab-add[hidden]': {
        display: 'none',
    },
    '.cm-toolbar-tabs': {
        display: 'flex',
        alignItems: 'stretch',
        flex: 'none',
        minWidth: 0,
    },
    '.cm-toolbar-tabs:empty': {
        display: 'none',
    },
    '.cm-toolbar-tab': {
        display: 'inline-flex',
        alignItems: 'center',
        maxWidth: '28ch',
        border: 'none',
        background: 'transparent',
        fontFamily: 'var(--cm-font-family)',
        fontSize: TFS,
        lineHeight: 1.4,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
    },
    '.cm-toolbar-tab-icon': {
        fontFamily: 'var(--cm-icon-font-family)',
        flex: 'none',
    },
    '.cm-toolbar-tab-label': {
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
    },
    '.cm-toolbar-tab-close': {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        width: '16px',
        height: '16px',
        margin: 0,
        marginInlineStart: '2px',
        padding: 0,
        border: 'none',
        borderRadius: '4px',
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: 1,
        cursor: 'pointer',
        opacity: 0.6,
    },
    '.cm-toolbar-tab-close:hover, .cm-toolbar-tab-close:focus-visible': {
        opacity: 1,
        background: 'color-mix(in srgb, currentColor 15%, transparent)',
    },
    '.cm-toolbar-tab-close[hidden]': {
        display: 'none',
    },
    // Unsaved: a dot in the close button's place until it is pointed at
    // (the tab, or the button itself), when the × is back.
    '.cm-toolbar-tab-close.cm-toolbar-tab-dirty': {
        fontSize: 0,
        opacity: 0.8,
    },
    '.cm-toolbar-tab-close.cm-toolbar-tab-dirty::before': {
        content: '""',
        width: '7px',
        height: '7px',
        borderRadius: '50%',
        background: 'currentColor',
    },
    '.cm-toolbar-tab:hover > .cm-toolbar-tab-close.cm-toolbar-tab-dirty, .cm-toolbar-input-container:hover > .cm-toolbar-tab-close.cm-toolbar-tab-dirty, .cm-toolbar-tab-close.cm-toolbar-tab-dirty:focus-visible': {
        fontSize: '13px',
    },
    '.cm-toolbar-tab:hover > .cm-toolbar-tab-close.cm-toolbar-tab-dirty::before, .cm-toolbar-input-container:hover > .cm-toolbar-tab-close.cm-toolbar-tab-dirty::before, .cm-toolbar-tab-close.cm-toolbar-tab-dirty:focus-visible::before': {
        display: 'none',
    },
    '.cm-toolbar-tab-struck .cm-toolbar-tab-label, .cm-toolbar-field-struck .cm-toolbar-input': {
        textDecoration: 'line-through',
    },
};

/** A code view's tabbed toolbar (codeblock on its own): the gutter kept. */
const CODE_PANEL = '.cm-editor .cm-toolbar-panel.cm-toolbar-tabbed';
/** A toolbar with tabs away from any code (a host's, detached). */
const PLAIN_PANEL = '.cm-toolbar-panel.cm-toolbar-tabbed';

let tabStylesMounted = false;
/** The strip's base, and codeblock's own look for a strip (a host restyling
 *  it calls `tabStripStyles` with its own, stronger, scope): inside a code
 *  view the first tab keeps the gutter's column, as the maintainer asked
 *  of code windows; a strip with no code under it does not. */
function mountTabStripStyles() {
    if (tabStylesMounted || typeof document === "undefined") return;
    tabStylesMounted = true;
    StyleModule.mount(document, new StyleModule({
        ...TAB_BASE,
        ...tabStripStyles(PLAIN_PANEL, PLAIN_PANEL, { gutter: false }),
        ...tabStripStyles(CODE_PANEL, CODE_PANEL, { gutter: true }),
    }));
}
