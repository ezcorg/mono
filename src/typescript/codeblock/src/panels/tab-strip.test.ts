// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { TabStrip, tabStripStyles } from './tab-strip';
import type { ToolbarTab } from './toolbar-core';

/** A strip in a panel, as `ToolbarCore` makes it, and what was pressed. */
function strip() {
    const panel = document.createElement('div');
    const icon = document.createElement('div');
    const field = document.createElement('div');
    field.appendChild(document.createElement('input'));
    const pressed: string[] = [];
    const tabs = new TabStrip(icon, field, () => ({
        activate: (id) => pressed.push(`activate ${id}`),
        close: (id) => pressed.push(`close ${id}`),
        add: () => pressed.push('add'),
    }), () => {});
    panel.appendChild(tabs.dom);
    document.body.appendChild(panel);
    return { tabs, field, pressed };
}

const tab = (id: string, active = false, dirty = false): ToolbarTab => ({ id, label: `${id}.md`, icon: 'x', active, dirty });
const labels = (s: TabStrip) => [...s.dom.querySelectorAll('.cm-toolbar-tab')].map((t) => t.querySelector('.cm-toolbar-tab-label')?.textContent ?? '+');

describe('The tab strip', () => {
    it('draws the tabs around the field, "+" last, and nothing without tabs', () => {
        const { tabs } = strip();
        tabs.update([]);
        expect(tabs.tabbed).toBe(false);
        expect(tabs.closeButton.hidden).toBe(true);
        tabs.update([tab('a'), tab('b', true), tab('c')]);
        expect(tabs.firstActive).toBe(false);
        expect([...tabs.tabsBefore.children].map((t) => t.textContent)).toEqual(['xa.md×']);
        expect(labels(tabs)).toEqual(['a.md', 'c.md', '+']);
        expect(tabs.closeButton.hidden).toBe(false);
    });

    it('keeps every drawn tab on a switch, a dirty dot or a rename: patched, never drawn again', () => {
        const { tabs } = strip();
        tabs.update([tab('a', true), tab('b'), tab('c')]);
        const b = tabs.dom.querySelector('[data-tab="b"]')!;
        const c = tabs.dom.querySelector('[data-tab="c"]')!;
        const added: Node[] = [];
        const removed: Node[] = [];
        const watch = new MutationObserver((records) => {
            for (const r of records) {
                added.push(...r.addedNodes);
                removed.push(...r.removedNodes);
            }
        });
        watch.observe(tabs.dom, { subtree: true, childList: true });
        // b dirty, then renamed: the same element, its dot and its name.
        tabs.update([tab('a', true), tab('b', false, true), tab('c')]);
        expect(tabs.dom.querySelector('[data-tab="b"]')).toBe(b);
        expect(b.querySelector('.cm-toolbar-tab-close')!.classList.contains('cm-toolbar-tab-dirty')).toBe(true);
        tabs.update([tab('a', true), { ...tab('b', false, true), label: 'renamed.md' }, tab('c')]);
        expect(b.querySelector('.cm-toolbar-tab-label')!.textContent).toBe('renamed.md');
        // The field's own dot.
        tabs.update([tab('a', true, true), tab('b'), tab('c')]);
        expect(tabs.closeButton.classList.contains('cm-toolbar-tab-dirty')).toBe(true);
        watch.takeRecords();
        // Only the label's text was swapped: no element went in or out.
        expect([...added, ...removed].filter((n) => n.nodeType === 1)).toEqual([]);
        expect(tabs.dom.querySelector('[data-tab="c"]')).toBe(c);
        watch.disconnect();
    });

    it('takes the keys on a tab: arrows between the tabs and the field, Delete closes', () => {
        const { tabs, field, pressed } = strip();
        tabs.update([tab('a'), tab('b', true), tab('c')]);
        const a = tabs.dom.querySelector<HTMLElement>('[data-tab="a"]')!;
        const c = tabs.dom.querySelector<HTMLElement>('[data-tab="c"]')!;
        a.focus();
        a.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(document.activeElement).toBe(field.querySelector('input'));
        c.focus();
        c.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        expect(document.activeElement?.classList.contains('cm-toolbar-tab-add')).toBe(true);
        c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        a.click();
        expect(pressed).toEqual(['close c', 'activate a']);
    });

    it('lays a strip out in logical properties, and the gutter column only where asked', () => {
        const plain = tabStripStyles('.w', '.w .p', { gutter: false });
        const code = tabStripStyles('.w', '.w .p', { gutter: true });
        const text = JSON.stringify(plain);
        // Nothing physical on the inline axis (a right-to-left page mirrors it).
        expect(text).not.toMatch(/"(margin|padding)-(left|right)"|"left":"var|"text-align":"(left|right)"/);
        expect(Object.keys(plain).some((k) => k.includes('first-active'))).toBe(false);
        expect(Object.keys(code).some((k) => k.includes('first-active'))).toBe(true);
    });
});
