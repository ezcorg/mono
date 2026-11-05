// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { memoryVfs } from '@joinezco/storage';
import { createCodeblock } from './editor';

/**
 * An `.svg` file is previewed as an image (`renderSvgInto`): a file from a
 * share, or a fence a peer typed, runs nothing in the page that shows it
 * and loads nothing outside itself. It used to be imported as markup,
 * where an `<image onerror>` or a `<foreignObject>`'s `<img onerror>` ran.
 */
const views: EditorView[] = [];
afterEach(() => {
    for (const view of views) {
        view.destroy();
        view.dom.remove();
    }
    views.length = 0;
    delete (window as any).__pwned;
});

const HOSTILE = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.__pwned=1">',
    '<image href="x" onerror="window.__pwned=2"/>',
    '<foreignObject width="10" height="10"><img xmlns="http://www.w3.org/1999/xhtml" src="x" onerror="window.__pwned=3"/></foreignObject>',
    '<script>window.__pwned=4</script>',
    '<a href="javascript:window.__pwned=5"><rect width="10" height="10"/></a>',
    '<use href="https://example.invalid/x.svg#a"/>',
    '</svg>',
].join('\n');

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 300));

describe('The SVG preview', () => {
    it('draws a hostile SVG as an image of its bytes: nothing of it in the page, nothing run', async () => {
        const parent = document.createElement('div');
        document.body.append(parent);
        const view = createCodeblock({ parent, fs: memoryVfs({ 'evil.svg': HOSTILE }), filepath: 'evil.svg', toolbar: false });
        views.push(view);
        const deadline = Date.now() + 5000;
        while (!view.dom.querySelector('.cm-svg-preview img') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
        const img = view.dom.querySelector<HTMLImageElement>('.cm-svg-preview img')!;
        expect(img).not.toBeNull();
        expect(img.src.startsWith('blob:')).toBe(true);
        // Loaded (or failed) as an image, and a moment for any handler.
        await new Promise<void>((resolve) => (img.complete ? resolve() : (img.onload = img.onerror = () => resolve())));
        await settle();
        expect(view.dom.querySelectorAll('.cm-svg-preview svg, [onerror], [onload], script, foreignObject').length).toBe(0);
        expect((window as any).__pwned).toBeUndefined();
        // An edit draws it again, still as an image.
        view.dispatch({ changes: { from: 0, insert: ' ' } });
        await settle();
        expect(view.dom.querySelectorAll('.cm-svg-preview img').length).toBe(1);
        expect((window as any).__pwned).toBeUndefined();
    });
});
