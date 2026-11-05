// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The syntax every editor built here shares, and the lean setup made of it:
 * the note's editor (`markdownSetup`) adds its chrome on top, a comment's
 * composer takes it as it is. Kept apart from the entry point so a piece of
 * chrome can build a small editor without importing the whole.
 */
import { AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Document from '@tiptap/extension-document';
import { TableKit } from '@tiptap/extension-table'
import { MarkdownTable, MarkdownTableRow } from './extensions/table'
import { Markdown } from 'tiptap-markdown';
import { ExtendedLink } from './extensions/link';
import { InlineCodeExit } from './extensions/inline-code';
import { WrapSelection } from './extensions/wrap-selection';
import { MarkdownBlockPaste } from './extensions/markdown-paste';
import { BulletList, OrderedList, OrderedListStart, DashListKeymap, TaskList } from './extensions/lists';
import { Paragraph } from './extensions/paragraph';
import { HeadingAnchors } from './extensions/heading-anchors';
import { Wikilink, WikilinkKeys, WikilinkOptions } from './extensions/wikilink';
import { FrontMatter, FrontMatterDocument, FrontMatterOptions } from './extensions/front-matter';
import { Mathematics, MathOptions } from './extensions/math';
import { FootnoteReference, FootnoteDefinition } from './extensions/footnote';
import { Callout, CalloutTitle } from './extensions/callout';
import { SourceView } from './extensions/source-view';
import { Image, ImageOptions } from './extensions/image';
import { Embed } from './extensions/embed';
import { RichEmbeds } from './extensions/rich-embeds';
import { DEFAULT_EMBED_PROVIDERS, type EmbedProvider } from './extensions/embed-providers';
import { ExtendedTaskItem } from './extensions/taskitem';
import { MarkdownText } from './extensions/text';
import { MarkdownHardBreak } from './extensions/hard-break';
import { MarkdownBlockquote } from './extensions/blockquote';
import { Span } from './extensions/span';
import { MARKDOWN_OPTIONS } from './extensions/markdown-options';

/** The syntax options both setups take. */
export interface SyntaxOptions {
    links?: Pick<WikilinkOptions, 'resolver' | 'open'>;
    frontMatter?: FrontMatterOptions | false;
    math?: Partial<MathOptions> | false;
    footnotes?: boolean;
    callouts?: boolean;
    images?: Partial<ImageOptions>;
    /** Embeds (`![[note]]`): `render` gives the extensions an embedded
     *  note's text is shown with (the note's own, without its chrome);
     *  `providers` the players a URL on its own line shows as. */
    embeds?: { render?: () => AnyExtension[]; providers?: readonly EmbedProvider[] };
}

/** The document and its syntax beyond CommonMark: the nodes both setups share. */
export function syntaxExtensions(options: SyntaxOptions): AnyExtension[] {
    return [
        // The document admits front matter before its blocks; the text node
        // escapes what would otherwise read back as syntax.
        options.frontMatter !== false ? FrontMatterDocument : Document,
        MarkdownText,
        MarkdownHardBreak,
        MarkdownBlockquote,
        Wikilink.configure({ resolver: options.links?.resolver, open: options.links?.open }),
        WikilinkKeys,
        Embed.configure({ render: options.embeds?.render }),
        Image.configure(options.images ?? {}),
        // Video, audio, PDFs and providers' players, over the image and
        // embed nodes and under URLs on their own lines (rich-embeds.ts).
        RichEmbeds.configure({ providers: options.embeds?.providers ?? DEFAULT_EMBED_PROVIDERS }),
        ...(options.frontMatter !== false ? [FrontMatter.configure(options.frontMatter ?? {})] : []),
        ...(options.math !== false ? [Mathematics.configure(options.math ?? {})] : []),
        ...(options.footnotes !== false ? [FootnoteReference, FootnoteDefinition] : []),
        ...(options.callouts !== false ? [CalloutTitle, Callout] : []),
        // Bracketed spans (a comment's pin) round-trip in every editor,
        // whether or not it shows comments.
        Span,
        // Front matter and math show rendered until the caret is in them.
        SourceView,
    ];
}

/**
 * A lean, text-only extension set: the markdown document model + I/O, basic
 * marks, links, lists, tasks, and tables — but none of the heavier chrome (no
 * CodeMirror code blocks, file search, outline, slash/emoji/selection menus, or
 * block actions). Code fences fall back to StarterKit's lightweight code block.
 * The CodeMirror-`minimalSetup` analog; add features back by importing the
 * individual extensions you want.
 */
export function minimalSetup(
    options: { extensions?: AnyExtension[] } & SyntaxOptions = {},
): AnyExtension[] {
    return [
        ExtendedLink.configure({}),
        ...syntaxExtensions(options),
        StarterKit.configure({
            // Keep StarterKit's lightweight code block here (no CodeMirror).
            bulletList: false,
            orderedList: false,
            paragraph: false,
            link: false,
            document: false,
            text: false,
            // Ours (extensions/hard-break.ts) keeps how a break was typed.
            hardBreak: false,
            // Ours (extensions/blockquote.ts) keeps a quote under its paragraph.
            blockquote: false,
        }),
        Paragraph,
        BulletList,
        OrderedList,
        OrderedListStart,
        DashListKeymap,
        HeadingAnchors,
        InlineCodeExit,
        WrapSelection,
        MarkdownBlockPaste,
        Markdown.configure(MARKDOWN_OPTIONS),
        TaskList,
        ExtendedTaskItem.configure({ nested: true }),
        TableKit.configure({ table: false, tableRow: false }),
        MarkdownTableRow,
        // Columns are not resizable: Markdown keeps no widths, and the
        // resizing plugin's own table node view makes Tiptap build every
        // node view (each fence's CodeMirror) a second time when it adds
        // its plugins after the view is made.
        MarkdownTable.configure({ resizable: false, allowTableNodeSelection: true }),
        ...(options.extensions || []),
    ];
}

