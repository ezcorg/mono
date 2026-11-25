// SPDX-License-Identifier: AGPL-3.0-only
import { SlashCommand } from '../extensions/slash-commands'
import type { Transaction } from '@tiptap/pm/state'
import { keepApartFromCodeAbove } from '../extensions/code-tabs'
import { TERMINAL_LANGUAGE } from '../extensions/terminal'
import { openEmbedPrompt } from '../extensions/embed-command'
import { DOODLE_LANGUAGE, doodleFileName, emptyDoodle } from '../extensions/doodle'
import { NAMED_HERE } from '../extensions/code-inner'
import { persistenceOf } from '../extensions/filesystem'

/**
 * Default slash-command palette for the markdown editor.
 *
 * Each command first deletes the typed "/query" range, then runs an
 * editor command chain. Everything here drives built-in editor commands
 * (no app-specific UI), so the palette ships with the library and works
 * for any consumer. Every one puts something into the note, so all are
 * `kind: 'insert'`: the `/` menu's, not the palette's Commands.
 */
export const defaultSlashCommands: SlashCommand[] = ([
    {
        title: 'Heading 1',
        description: 'Large section heading',
        icon: 'H1',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).setHeading({ level: 1 }).run(),
    },
    {
        title: 'Heading 2',
        description: 'Medium section heading',
        icon: 'H2',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).setHeading({ level: 2 }).run(),
    },
    {
        title: 'Heading 3',
        description: 'Small section heading',
        icon: 'H3',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).setHeading({ level: 3 }).run(),
    },
    // Levels 4 to 6 (mission 11, A3: every menu that makes a heading
    // offers the six levels Markdown has; this one stopped at three, and
    // "/h4" found nothing).
    ...([4, 5, 6] as const).map((level): SlashCommand => ({
        title: `Heading ${level}`,
        description: level === 4 ? 'A heading under a small section' : level === 5 ? 'A fifth-level heading' : 'The smallest heading',
        icon: `H${level}`,
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).setHeading({ level }).run(),
    })),
    {
        title: 'Bullet list',
        description: 'An unordered list',
        icon: '•',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).toggleBulletList().run(),
    },
    {
        title: 'Numbered list',
        description: 'An ordered list',
        icon: '1.',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
    },
    {
        title: 'Task list',
        description: 'A checklist of to-dos',
        icon: '☐',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).toggleTaskList().run(),
    },
    {
        title: 'Code block',
        description: 'A formatted block of code',
        icon: '</>',
        // Apart from a code block above it: the block's own "+" joins its
        // group (code-tabs.ts).
        command: ({ editor, range }) =>
            editor
                .chain()
                .focus()
                .deleteRange(range)
                .insertContent({ type: 'ezcodeBlock', attrs: { language: '' } })
                .command(({ tr }: { tr: Transaction }) => {
                    keepApartFromCodeAbove(tr)
                    return true
                })
                .run(),
    },
    {
        title: 'Terminal',
        description: 'A shell in the note, in a code window',
        icon: '>_',
        // A ```terminal fence (extensions/terminal.ts): a code block like
        // the one above, its window drawing a shell. Kept apart from a
        // group above it, as a fence is.
        command: ({ editor, range }) =>
            editor
                .chain()
                .focus()
                .deleteRange(range)
                .insertContent({ type: 'ezcodeBlock', attrs: { language: TERMINAL_LANGUAGE } })
                .command(({ tr }: { tr: Transaction }) => {
                    keepApartFromCodeAbove(tr)
                    return true
                })
                .run(),
    },
    {
        title: 'Doodle',
        description: 'A drawing anyone in the note can draw on, kept as an SVG file',
        icon: '✎',
        // A ```doodle <file> fence (extensions/doodle.ts): a code block
        // naming a new SVG file, its window drawing the file. The file is
        // written from the fence's sheet when the block opens it (off
        // line), or by live mode's writer (live, named here: the writer's
        // own new file). "draw" finds it too (the description's "drawing").
        command: ({ editor, range }) => insertDoodle(editor, range),
    },
    {
        title: 'Quote',
        description: 'Capture a quotation',
        icon: '“',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
    },
    {
        title: 'Callout',
        description: 'A note, tip, warning… of a kind you choose next',
        icon: '!',
        // The kinds are asked for in a menu of their own under the caret
        // (callout.ts, `chooseCalloutKind`), typed to filter: `/callout`,
        // `war`, Enter writes a warning.
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).chooseCalloutKind().run(),
    },
    {
        title: 'Math block',
        description: 'A typeset formula (TeX)',
        icon: '∑',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).setNode('mathBlock').run(),
    },
    {
        title: 'Footnote',
        description: 'A numbered note at the end',
        icon: '¹',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).insertFootnote().run(),
    },
    {
        title: 'Embed',
        description: 'A player or page from YouTube, Spotify, Vimeo, SoundCloud… loaded when pressed',
        icon: '▶',
        // A prompt under the caret for a link or a platform's embed code
        // (extensions/embed-command.ts): Enter puts `![](url)` in the note,
        // drawn as the provider's card; nothing is written before that.
        command: ({ editor, range }) => {
            editor.chain().focus().deleteRange(range).run()
            openEmbedPrompt(editor, editor.state.selection.from)
        },
    },
    {
        title: 'Table',
        description: 'Insert a 3×3 table',
        icon: '⊞',
        command: ({ editor, range }) =>
            editor
                .chain()
                .focus()
                .deleteRange(range)
                .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                .run(),
    },
    {
        title: 'Divider',
        description: 'A horizontal rule',
        icon: '—',
        command: ({ editor, range }) =>
            editor.chain().focus().deleteRange(range).setHorizontalRule().run(),
    },
    {
        title: 'Front matter',
        description: 'The note’s properties, as YAML at its top',
        icon: '---',
        // Made at the top of the note (or opened, when the note has some
        // already), wherever the slash was typed. Nothing, in an editor
        // whose front matter is turned off (`frontMatter: false`).
        command: ({ editor, range }) => {
            const chain = editor.chain().focus().deleteRange(range)
            if (editor.schema.nodes.frontMatter) chain.insertFrontMatter()
            chain.run()
        },
    },
] satisfies SlashCommand[]).map((command) => ({ ...command, kind: 'insert' as const }))

/** `/doodle`: a doodle fence after the caret's block, naming a new file
 *  beside the note's attachments, its body the empty sheet. Named here
 *  (`NAMED_HERE`), so a live writer takes the file for its person's own
 *  (fence-files.ts) as a file named in a fence's field is. */
function insertDoodle(editor: any, range: any): void {
    const file = doodleFileName(persistenceOf(editor)?.options.filepath)
    editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({ type: 'ezcodeBlock', attrs: { language: DOODLE_LANGUAGE, file }, content: [{ type: 'text', text: emptyDoodle() }] })
        .command(({ tr }: { tr: Transaction }) => {
            keepApartFromCodeAbove(tr)
            tr.setMeta(NAMED_HERE, file)
            return true
        })
        .run()
}
