// SPDX-License-Identifier: AGPL-3.0-only
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'

// ==============================================================================
// A note at its top stays at its top
// ==============================================================================
//
// In eznote's real window (WebKitGTK) every note longer than the window
// opened scrolled: its first heading half under the title row (mission 11,
// A fix 12; in the browser harness and the demo, Chromium, never).
//
// What scrolled it is ProseMirror's own stand-in for scroll anchoring. In
// an engine without CSS `overflow-anchor` (WebKit: the view checks
// `dom.style.overflowAnchor == null`), on every change of the document
// that does not ask to scroll to the selection it notes the first element
// in view and where it stands (`storeScrollPos`), draws, and then adds to
// the scroll of every ancestor however far that element moved
// (`resetScrollPos`), so a change above what is being read does not push
// it down the window. An engine's own anchoring never acts on a scroller
// that is at its top: there, what comes in above is meant to be seen.
// ProseMirror's stand-in has no such exception, and a load is two such
// changes:
//
// - the file's text replaces the empty note. The view keeps the empty
//   paragraph's element and makes it the note's first paragraph, which
//   now stands under the first heading: the scroll went down by the
//   heading's height;
// - the note is given its `id:` (front-matter.ts), a line of front matter
//   above everything: down again by that line's height.
//
// So: when a change that does not ask to scroll finds a scroller at its
// top, it is at its top after it. Only where the view falls back (nothing
// here runs in an engine that anchors by itself), only for scrollers that
// were at 0, and in a microtask, after the view's own correction and
// before anything is painted. A reader who has scrolled keeps the view's
// anchoring as it is: what they read stays put under changes above it.

const steadyTopKey = new PluginKey<boolean>('steadyTop')

export const SteadyTop = Extension.create({
    name: 'steadyTop',

    addProseMirrorPlugins() {
        return [
            new Plugin<boolean>({
                key: steadyTopKey,
                // Whether the last transaction asked for its selection to
                // be scrolled to (typing, a command that moves the caret):
                // then the scroll is the view's to set.
                state: {
                    init: () => false,
                    apply: (tr) => tr.scrolledIntoView,
                },
                view: () => ({
                    // (Called before the view corrects the scroll: what is
                    // read here is the scroll as it was.)
                    update: (view, prev) => {
                        if (prev.doc === view.state.doc || steadyTopKey.getState(view.state)) return
                        if ((view.dom as HTMLElement).style.overflowAnchor != null) return
                        const atTop: Element[] = []
                        for (let el = view.dom.parentElement; el; el = el.parentElement) {
                            if (el.scrollTop === 0) atTop.push(el)
                        }
                        if (!atTop.length) return
                        queueMicrotask(() => {
                            for (const el of atTop) if (el.scrollTop !== 0) el.scrollTop = 0
                        })
                    },
                }),
            }),
        ]
    },
})
