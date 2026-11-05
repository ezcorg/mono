// SPDX-License-Identifier: AGPL-3.0-only
import Link, { type LinkOptions } from "@tiptap/extension-link";
import { InputRule } from "@tiptap/core";
import type { Mark, Node as PMNode } from "@tiptap/pm/model";
import type { MarkdownMarkSpec } from "tiptap-markdown";
import { setupOnce } from "./markdown-it";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";

/**
 * How a link was written, so it is written back the same way:
 *
 * - `bare`: a URL in the text, found by linkify (`https://example.com`);
 * - `angle`: an autolink (`<https://example.com>`);
 * - `inline`: `[text](href)`, even when the text is the URL;
 * - null: made in the editor (typed, pasted): an autolink when its text is
 *   its URL, `[text](href)` otherwise, as tiptap-markdown wrote every link.
 *
 * A bare URL used to come back as `<https://…>` on the first save, which
 * rewrote every note that had one (and a provider URL on its own line,
 * `rich-embeds.ts`, is one).
 */
export type LinkForm = "bare" | "angle" | "inline" | null;

/** The parser's markdown-it (kept by the parse setup): its linkify and its
 *  link normalization are what a written link is read back with. */
let parser: any = null;

/** Whether the link's text is the one text node it covers, and reads as
 *  its URL (prosemirror-markdown's `isPlainURL`, with linkify's own
 *  completions: `www.…` for `http://www.…`, an address for `mailto:`). The
 *  text is compared as the parser would make it a destination
 *  (`normalizeLink`), so a percent-encoded or IDN URL kept as written
 *  still counts. */
function plainUrl(mark: Mark, parent: PMNode, index: number, bare: boolean): boolean {
    if (mark.attrs.title) return false;
    const child = parent.child(index);
    // Another mark inside the link would be written inside `<…>`; a bare
    // URL has no delimiters for it to land between.
    if (!child.isText || (!bare && child.marks[child.marks.length - 1] !== mark)) return false;
    if (index < parent.childCount - 1 && mark.isInSet(parent.child(index + 1).marks)) return false;
    const href = String(mark.attrs.href ?? "");
    const text = child.text ?? "";
    const normalize = (s: string) => (parser ? parser.normalizeLink(s) : s);
    if (text === href || normalize(text) === href) return /^[a-z][a-z0-9+.-]*:/i.test(href);
    return bare && (normalize(`http://${text}`) === href || href === `mailto:${text}`);
}

/** The text written around child `index` of `parent`, as far as linkify
 *  would look: neighbouring text as it is, anything else (an image, a
 *  wikilink) as a letter, which no URL may touch. */
function around(parent: PMNode, index: number): { before: string; after: string } {
    let before = "";
    for (let i = index - 1; i >= 0; i--) {
        const node = parent.child(i);
        if (!node.isText) {
            before = "x" + before;
            break;
        }
        before = node.text + before;
    }
    let after = "";
    for (let i = index + 1; i < parent.childCount; i++) {
        const node = parent.child(i);
        if (!node.isText) {
            after += "x";
            break;
        }
        after += node.text;
    }
    return { before, after };
}

/**
 * Whether the URL, written bare among what is around it, is read back as
 * the same link: linkify finds exactly it, from its first character to
 * its last. Typing `abc` straight after it (`https://x.comabc`) or taking
 * the space before it away (`wordhttps://x.com`) would change or lose the
 * link: then it is written `<…>`.
 */
function staysBare(mark: Mark, parent: PMNode, index: number): boolean {
    const text = parent.child(index).text ?? "";
    const { before, after } = around(parent, index);
    if (!parser?.linkify) return /^$|[\s([{]$/.test(before) && /^$|^[\s)\]}]|^[.,;:!?]+(?:\s|$)/.test(after);
    const source = before + text + after;
    const matches: any[] = parser.linkify.match(source) ?? [];
    return matches.some((m) => m.index === before.length && m.lastIndex === before.length + text.length && parser.normalizeLink(m.url) === mark.attrs.href);
}

/** Marks every link token with how it was written (`data-link-form`),
 *  which the mark reads back as `form`; and keeps a link's text as
 *  written (markdown-it decodes an autolink's percent-escapes and IDN
 *  for display, which then wrote `[decoded](encoded)`). */
const rememberLinkForms = (markdownit: any) => setupOnce(markdownit, "linkForms", () => {
    parser = markdownit;
    markdownit.normalizeLinkText = (text: string) => text;
    markdownit.core.ruler.after("linkify", "ezco_link_forms", (state: any) => {
        for (const block of state.tokens) {
            if (block.type !== "inline" || !block.children) continue;
            for (const token of block.children) {
                if (token.type !== "link_open") continue;
                token.attrSet("data-link-form", token.markup === "linkify" ? "bare" : token.markup === "autolink" ? "angle" : "inline");
            }
        }
    });
});

// dumb regex which is absolutely not guaranteed to work in all cases it may have to handle
const LINK_INPUT_REGEX = /\[([^[]+)]\((\S+)\)$/;

/**
 * A URL that is all of a bracketed span's text, and the span all of the
 * link's: `[https://example.com]{.nopreview}`, the link preview's marker for
 * a link drawn plain (link-preview/extension.ts). Written bare whatever its
 * form, as it is typed: the span's text is linkified when it is read back,
 * so `[<https://…>]{.nopreview}` would only be noise (and the × on a pasted
 * link, form null, wrote it so). Only a URL linkify gives back whole (no
 * trailing punctuation, nothing that would end the span's text) is written
 * so; any other keeps its form.
 */
function bareInSpan(mark: Mark, parent: PMNode, index: number): boolean {
    const href = String(mark.attrs.href ?? "");
    const node = parent.child(index);
    if (!node.isText || node.text !== href || mark.attrs.title) return false;
    if (!/^https?:\/\/[^\s<>[\]{}\\`]+$/i.test(href) || /[.,;:!?'")*_~]$/.test(href)) return false;
    const span = node.marks.find((m) => m.type.name === "span");
    if (!span) return false;
    const shares = (other: PMNode | null) => !!other && (mark.isInSet(other.marks) || span.isInSet(other.marks));
    return !shares(index > 0 ? parent.child(index - 1) : null) && !shares(index + 1 < parent.childCount ? parent.child(index + 1) : null);
}


// ==============================================================================
// A URL's text edited in the note: its target follows
// ==============================================================================
//
// A link whose text is its URL (a bare URL, `<url>`, one pasted or typed) is
// that URL: editing the text (Backspace at the end of `https://ogp.me/`)
// edits the target with it, as the link popover's Apply edits the text with
// the target (`retargetLink`). Otherwise the line read `https://ogp.me` but
// was written `[https://ogp.me](https://ogp.me/)`, and its card kept the old
// target (m3-links, acceptance). A link written `[text](href)` keeps its
// target whatever its text says; so does one whose text was not its target
// before the edit, or is no longer a URL after it (`[https://x.co]` edited
// to `see` stays a link to the URL, written `[see](https://x.co)`).

const retargetKey = new PluginKey("ezcoLinkTextRetarget");

/** The run of text marked with `mark` around `pos` in its textblock: its
 *  range and its text. */
function runAround(state: EditorState, pos: number, mark: Mark): { from: number; to: number; text: string } | null {
    const $pos = state.doc.resolve(pos);
    const parent = $pos.parent;
    if (!parent.isTextblock) return null;
    const start = $pos.start();
    type Run = { from: number; to: number; text: string };
    let run = null as Run | null;
    let found = null as Run | null;
    parent.forEach((child, offset) => {
        const at = start + offset;
        if (found) return;
        if (child.isText && mark.isInSet(child.marks)) {
            run ??= { from: at, to: at, text: "" };
            run.to = at + child.nodeSize;
            run.text += child.text;
            return;
        }
        if (run && run.from <= pos && pos <= run.to) found = run;
        run = null;
    });
    const last = run;
    if (!found && last && last.from <= pos && pos <= last.to) found = last;
    return found;
}

/** What a link's text says its target is, when it is a URL: the text, or
 *  `http://` before a `www.` one (linkify's completion). */
function urlOf(text: string): string | null {
    if (/^[a-z][a-z0-9+.-]*:\S+$/i.test(text)) return text;
    if (/^www\.\S+$/i.test(text)) return `http://${text}`;
    return null;
}

function retargetEditedUrls(transactions: readonly Transaction[], oldState: EditorState, newState: EditorState): Transaction | null {
    if (!transactions.some((tr) => tr.docChanged) || transactions.some((tr) => tr.getMeta(retargetKey))) return null;
    const linkType = newState.schema.marks.link;
    if (!linkType) return null;
    const mapping = new Mapping();
    for (const tr of transactions) mapping.appendMapping(tr.mapping);
    // What changed, in the new document.
    const ranges: [number, number][] = [];
    mapping.maps.forEach((map, i) => {
        map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
            const rest = mapping.slice(i + 1);
            ranges.push([rest.map(newStart, -1), rest.map(newEnd, 1)]);
        });
    });
    const back = mapping.invert();
    const tr = newState.tr;
    const done = new Set<number>();
    for (const [from, to] of ranges) {
        newState.doc.nodesBetween(Math.max(0, from - 1), Math.min(newState.doc.content.size, to + 1), (node, pos) => {
            if (!node.isText) return true;
            const mark = linkType.isInSet(node.marks);
            if (!mark || mark.attrs.form === "inline" || mark.attrs.title) return false;
            const run = runAround(newState, pos, mark);
            if (!run || done.has(run.from)) return false;
            done.add(run.from);
            const href = String(mark.attrs.href ?? "");
            const target = urlOf(run.text);
            if (!target || target === href) return false;
            // Its text was its target before this edit.
            const oldPos = back.map(run.from, 1);
            const oldNode = oldState.doc.nodeAt(oldPos);
            const oldMark = oldNode ? linkType.isInSet(oldNode.marks) : undefined;
            const oldRun = oldMark && String(oldMark.attrs.href) === href ? runAround(oldState, oldPos, oldMark) : null;
            if (!oldRun || urlOf(oldRun.text) !== href) return false;
            tr.removeMark(run.from, run.to, linkType);
            tr.addMark(run.from, run.to, linkType.create({ ...mark.attrs, href: target }));
            return false;
        });
    }
    return tr.docChanged ? tr.setMeta(retargetKey, true) : null;
}

export const ExtendedLink = Link.extend({
    // Not inclusive: a link ends where its text ends. Tiptap makes the mark
    // inclusive whenever `autolink` is on, so that what is typed right after
    // a link (a pasted URL, say) goes on being the link, space and all; the
    // autolink plugin marks a URL typed as a word on its own either way.
    inclusive: false,

    addAttributes() {
        return {
            ...this.parent?.(),
            form: {
                default: null,
                parseHTML: (el: HTMLElement) => el.getAttribute("data-link-form") as LinkForm,
                renderHTML: (attrs: { form?: LinkForm }) => (attrs.form ? { "data-link-form": attrs.form } : {}),
            },
        };
    },

    addStorage() {
        return {
            markdown: {
                serialize: {
                    // A link is written as it was read (`LinkForm`). For a
                    // bare URL or an autolink the text is the URL and goes
                    // out unescaped (`state.inAutolink`, which the text
                    // node's serializer honours).
                    open(state: any, mark: Mark, parent: PMNode, index: number) {
                        if (bareInSpan(mark, parent, index)) {
                            state.ezcoLinkForm = "bare";
                            state.inAutolink = true;
                            return "";
                        }
                        const form = mark.attrs.form as LinkForm;
                        const plain = plainUrl(mark, parent, index, form === "bare");
                        const bare = plain && form === "bare" && staysBare(mark, parent, index);
                        // A bare URL that would not read back bare, and has
                        // another mark inside it, is written `[url](url)`.
                        const angle = plain && form !== "inline" && (form !== "bare" || plainUrl(mark, parent, index, false));
                        state.ezcoLinkForm = bare ? "bare" : angle ? "angle" : "inline";
                        state.inAutolink = state.ezcoLinkForm !== "inline";
                        return state.ezcoLinkForm === "bare" ? "" : state.ezcoLinkForm === "angle" ? "<" : "[";
                    },
                    close(state: any, mark: Mark) {
                        const form = state.ezcoLinkForm;
                        state.ezcoLinkForm = undefined;
                        state.inAutolink = undefined;
                        if (form === "bare") return "";
                        if (form === "angle") return ">";
                        const title = mark.attrs.title ? ` "${String(mark.attrs.title).replace(/"/g, '\\"')}"` : "";
                        return `](${String(mark.attrs.href).replace(/[()"]/g, "\\$&")}${title})`;
                    },
                    mixable: true,
                },
                parse: { setup: rememberLinkForms },
            } as MarkdownMarkSpec,
        };
    },

    addOptions() {
        return {
            ...(this.parent?.() as LinkOptions),
            // A plain click should place the caret, not navigate. Following a
            // link is a deliberate gesture (⌘/Ctrl-click, the inline popover's
            // Open button, or Mod-Enter) — see extensions/link-menu.ts.
            openOnClick: false,
        };
    },

    addProseMirrorPlugins() {
        return [
            ...(this.parent?.() ?? []),
            new Plugin({ key: retargetKey, appendTransaction: retargetEditedUrls }),
        ];
    },

    addInputRules() {
        return [
            new InputRule({   // the class, not a bare object: tiptap 3.31 added fields (undoable) it fills in itself
                find: LINK_INPUT_REGEX,
                handler: ({ range, match, chain }) => {
                    const [, text, href] = match
                    const { from, to } = range

                    // Replace the markdown link with the plain text and apply the link mark
                    chain()
                        .insertContentAt({ from, to }, text)
                        .command(({ tr, state }) => {
                            tr.addMark(
                                from,
                                from + text.length,
                                state.schema.marks.link.create({ href })
                            )
                            return true
                        })
                        .run()
                },
            }),
        ]
    },
})