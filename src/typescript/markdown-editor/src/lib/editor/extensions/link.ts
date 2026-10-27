import Link, { type LinkOptions } from "@tiptap/extension-link";
import { InputRule } from "@tiptap/core";
import type { Mark, Node as PMNode } from "@tiptap/pm/model";
import type { MarkdownMarkSpec } from "tiptap-markdown";
import { setupOnce } from "./markdown-it";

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