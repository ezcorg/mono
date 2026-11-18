// SPDX-License-Identifier: AGPL-3.0-only
// The page's words: the critique of each pane, the shared system, the
// proposals. build-page.mjs lays them out with the shots and the tables
// made from the measurements. Plain HTML in template strings.

export const STAGE = 'Stage 1 of 4: the critique of the first six panes. The system page and the mock-ups follow in later stages of the same page.'

export const intro = ({ esc }) => `
<h1>eznote's panes: what is wrong, and what to do instead</h1>
<p class="lede">Mission 9, item P. Proposals only: nothing here changes the editor's or eznote's shipped code or styles. Made on 2026-11-18 from <code>agent/icanhaz-2026-11-13</code> at 8bf0991b, on branch <code>wip/m9-p</code>.</p>
<p class="status">${esc(STAGE)}</p>
<div class="note"><p><b>How the shots were made.</b> eznote is the markdown editor's library in a Tauri window, with <code>createWorkspace({ chrome: 'window' })</code>: the panes' heads of tabs are the window's title row. The library's demo in its workspace mode (<code>?tabs</code>) is built the same way (<code>chrome: 'window'</code>, the same options for the rail, comments, history, settings), so it stands for eznote here; it was run in Chromium, not in WebKitGTK. The demo's page around its window (its header, the rounded frame) is hidden by a capture-only style sheet so the window fills the viewport as eznote's does; nothing else is changed. One difference: eznote passes no <code>history</code> option, only <code>versions</code>, so its history panel reads the vault's version log directly; the demo's panel is drawn by the same code.</p>
<p>The vault is the capture's own: forty notes in nested folders (a garden, a book in progress, a journal), written through the demo's vault so the indexes take them in. The main note, <i>garden/Pruning plan.md</i>, has headings six deep, links out to notes that exist and to two that do not, five notes linking to it, two comment threads (one with a reply) with reactions, and a day of saved versions (written under Playwright's clock, 08:05 to 17:10 on 17 November). <i>Scratch.md</i> has none of these: the empty states. Light and dark; wide is 1440×900, narrow is 700×900 (the outline is not drawn under 720px, so its narrow shot shows its absence). Every number in the tables is read from the DOM by the capture script (<code>capture/capture.mjs</code>, <code>capture/measure.mjs</code>), not judged by eye; a click on a shot opens it at full size.</p>
<p><b>To remake it</b> (from <code>docs/agent-2026-11-13/designs-9/capture/</code>, the demo served by <code>pnpm dev --port 5191 --strictPort</code> in <code>src/typescript/markdown-editor</code>, Chromium by <code>/work/bin/pw-chromium</code> or <code>PW_CHROMIUM_BIN</code>): <code>node seed.mjs</code> (a fresh profile under the worktree's <code>tmp/</code>, the vault written), <code>node capture.mjs</code> (the current shots and <code>shots/measurements.json</code>), <code>node render.mjs</code> (the mock-ups), <code>node build-page.mjs</code> (this page; <code>--to &lt;dir&gt;</code> for a copy with every PNG beside it).</p></div>
`

// ------------------------------------------------------------------------------
// The consistency table's hand-filled columns (what the DOM cannot say)
// ------------------------------------------------------------------------------

export const consistency = [
    ['Pane bar (one tab)', 'panebar', { header: 'is the head', icons: 'Nerd Font file glyph; magnifier while the field has the focus', empty: 'an empty tab (a field)', error: 'not seen' }],
    ['Tab strip (8 tabs, 2 panes)', 'tabs8', { header: 'is the head', icons: 'Nerd Font file glyph per tab', empty: '–', error: 'not seen' }],
    ['File tree', 'files', { header: 'none (C4)', icons: 'Nerd Font: folder, open folder, file by type', empty: 'one quiet line (C5)', error: 'not seen' }],
    ['Outline', 'outline', { header: 'none (C4)', icons: 'none', empty: 'nothing: the column stays, empty', error: '–' }],
    ['Links and backlinks', 'links', { header: 'none (C4); a hairline between the lists', icons: 'none', empty: '“No notes link here yet.”', error: 'not seen' }],
    ['Comments panel', 'comments', { header: 'none', icons: 'initials discs', empty: 'nothing: the panel does not open', error: 'not seen' }],
    ['History panel', 'history', { header: 'none', icons: 'initials discs', empty: 'one entry, “Created the note”', error: 'not seen' }],
]

// ------------------------------------------------------------------------------
// The sections
// ------------------------------------------------------------------------------

export const sections = (h) => [
    {
        id: 'critique',
        title: '1. Critique: each pane as it is',
        html: `<p>Each pane in the four conditions, then what is wrong with it, said plainly. The consistency table across the panes and the keyboard walk come after the panes.</p>`,
        children: [
            {
                id: 'c-panebar',
                title: '1.1 The pane bar and the tab strip',
                html: `
<h4>One tab</h4>${h.fourShots('panebar')}
<h4>Eight tabs in two panes (five and three)</h4>${h.fourShots('tabs8')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Tabs name paths, not notes.</b> A tab's label is the vault path with its extension: <i>garden/varieties/App…</i>, <i>writing/Notes from R…</i>. The folder comes first, so when tabs shrink every tab in a folder reads the same: at 1440 with two panes the left pane's tabs are <i>gard…</i>, <i>Inbo…</i>, <i>gard…</i>, <i>Read…</i>; at 700 only the shown tab has a name at all. The note's own name, the part that tells tabs apart, is the part cut off.</li>
<li><b>Monospace for names.</b> The labels are set in Menlo 13px (the code windows' strip, shared since tabs-2), so a pane head reads as a code editor's, and a name takes about a fifth more width than in the chrome's Inter at the same size.</li>
<li><b>The Markdown glyph reads as “download”.</b> Every note's tab carries the Nerd Font Markdown mark (a down arrow) in a teal, the one colour in the head; eight tabs, eight arrows, no information (every tab is a note).</li>
<li><b>The shown tab is also the search field</b> (the palette). Its name is an editable input; the glyph turns into a magnifier while it has the focus. Nothing says so at rest: a click to “select the tab” puts a caret in its name.</li>
<li><b>Which pane has the focus is not drawn.</b> With two panes, both shown tabs look the same; the only cue is the caret.</li>
<li><b>Every tab carries its ×</b>, always drawn, 8 of them for 8 tabs: the close button is as loud as the name it closes.</li>
<li><b>Tab heights differ</b>: the shown tab is 31px, the others 28px (measured), a 3px step on the shared baseline that reads as misalignment rather than as “raised”.</li>
<li><b>Each pane repeats “+”</b>, and in a narrow pane the strip's fade and the “+” leave room for one name.</li>
</ul></div>
${h.rowsTable('tabs8')}`,
            },
            {
                id: 'c-files',
                title: '1.2 The file tree',
                html: `${h.fourShots('files')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Two faces in one column.</b> The tree's rows are Inter 13px; the outline above it is Source Serif (the note's face) at 16px. The rail reads as two widgets stacked, not one column; the hairline between them (H10) is the only thing that says where one ends.</li>
<li><b>The rows are menu rows (31px, C5), twice the outline's density.</b> Forty files fill the window at 1440×900 with two folders open; the sidebars of Finder and of most note apps run nearer 24 to 28px.</li>
<li><b>The internal <code>comments</code> folder is listed</b> first, as a folder of the person's notes. It holds the comment documents the comments panel draws; a person never browses it. So is <code>orchard-map.svg</code>, the doodle's file, as a sibling of the notes.</li>
<li><b>“.md” on every note.</b> In a vault of notes the extension is noise; it costs 25px a row and pushes long names into the ellipsis.</li>
<li><b>Muted rows fail contrast in light.</b> Names at rest are <code>rgba(0,0,0,.5)</code> on white: 3.95:1, under AA's 4.5 for 13px text (see the table). The open note is filled with the accent at full strength: the loudest thing on screen is “where you are”, which you already know.</li>
<li><b>The add button sits on the first row.</b> The “+” (H10) appears on hover at the tree's top right, over the <code>comments</code> row, beside the rail's fold chevron: two small controls in the corner, neither labelled at rest.</li>
<li><b>Folder glyphs in grey, file glyphs in teal or purple by type</b>: the colour says “Markdown” or “SVG”, which the name says already.</li>
</ul></div>
${h.rowsTable('files')}`,
            },
            {
                id: 'c-outline',
                title: '1.3 The outline',
                html: `${h.fourShots('outline')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>The current section is wrong in eznote's layout.</b> In every shot the mark sits on <i>Spur thinning on the north side</i> (H6), the last heading on the first screen, whether the note is at its top or scrolled to <i>The old Bramley</i>: in the workspace the pane's body scrolls, and the outline does not follow it. (A bug, not a design point; noted here because the proposals rely on the mark being right.)</li>
<li><b>The mark is a solid accent block.</b> White on the accent, the loudest thing in the rail, on a 220px column of quiet grey serif. A reader scanning the outline sees the block first and the structure second.</li>
<li><b>Six levels in 12px steps</b>, and the H1 row (the note's title, which the tab already names) bold in full ink: the deepest level starts 60px in, leaving 140px for “Spur thinning o…”.</li>
<li><b>Serif 16px, 27.6px rows</b>: the outline speaks in the note's voice, the tree under it in the chrome's. Either can be right; both in one column is not.</li>
<li><b>Gone under 720px</b> (by design, a pane's container query), with no way to see it then: no key brings it back while the tree can be.</li>
<li><b>No keyboard model.</b> Each heading is a link and a Tab stop (12 stops for this note); ↑/↓ do nothing (keyboard walk below). The tree beside it has a roving focus with arrows, Home and End.</li>
</ul></div>
${h.rowsTable('outline')}`,
            },
            {
                id: 'c-links',
                title: '1.4 Links and backlinks',
                html: `${h.fourShots('links')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Comments are listed as notes that link here.</b> Two of the seven “linked from” rows are <i>marek 2026-11-17 14.05</i> and <i>ruth 2026-11-17 09.12</i> in <i>comments/garden/Pruning plan</i>: the comment documents, whose first line embeds the passage. They are the note's own threads, not other notes.</li>
<li><b>Two lists with nothing to tell them apart but a hairline.</b> C4 removed “Linked from” and “Not written yet”; the second list is set in a paler blue with “create” after each name, and nothing else says these two notes do not exist.</li>
<li><b>The row says the wrong things.</b> <i>line 4</i>, <i>line 3</i>: a line number in a rendered note means nothing to its reader; the sentence that holds the link would. The folder is a second grey word between the name and the line.</li>
<li><b>It is far from where it is needed</b>: under the note's last line, 760px wide, a scroll of the whole note away. On a short note it stands at the window's bottom edge.</li>
<li><b>Links in blue, chrome type</b>: the panel is the only list in the app set as hyperlinks; the tree and the outline are set as rows.</li>
</ul></div>
${h.rowsTable('links')}`,
            },
            {
                id: 'c-comments',
                title: '1.5 Comments',
                html: `${h.fourShots('comments')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Cards at their text, in a column that scrolls with the note</b>: good when a thread is on screen; when none is, the panel is an empty 360px band (the pane measures 360×2194, most of it blank).</li>
<li><b>“[–]” is the fold control</b>: ASCII brackets beside the time, the only control drawn as text in the app.</li>
<li><b>The quote and the comment compete.</b> The quoted passage is italic serif in amber's rule, the comment upright serif at the same size; the author is Inter 600 12px with an “@”. Three type treatments in a 240px card.</li>
<li><b>Initials discs</b> (“RU” orange, “MA” blue) beside a handle that says the same name: two identity cues per card.</li>
<li><b>No reactions on the cards.</b> The vault holds a 🌱 on Marek's comment and two 👍 on Theo's reply; neither card's text has them (read from the DOM). Either the panel draws reactions only when a thread is open, or it did not take the seeded file in: not looked into, a question for the comments' owner.</li>
<li><b>Nothing for no comments</b>: the panel simply does not open on Scratch.md (its command, ⌘⇧M's, draws nothing).</li>
</ul></div>
${h.rowsTable('comments')}`,
            },
            {
                id: 'c-history',
                title: '1.6 History',
                html: `${h.fourShots('history')}
<h4>An entry shown (↓, Enter)</h4>${h.fourShots('history-shown')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Every entry is a bordered card with the same disc and the same name</b> (“You”, five times): a single writer's day reads as a chat with oneself. The byline takes a third of each card and says nothing that varies.</li>
<li><b>The quote is the raw Markdown</b>: “## Open questions Is it worth…”, “- Secateurs, cleaned and sharpened - The long-handl…”. The history quotes source the note never shows.</li>
<li><b>Times in two formats</b>: “17 Nov, 17:10” for yesterday, “06:10:27” (with seconds) for today; no day headings, so a day's work is one undivided list.</li>
<li><b>Selection is only a blue border</b> 1px on one card of five identical cards; in dark it is close to invisible.</li>
<li><b>The shown version has no frame of its own.</b> The note is swapped for a read-only copy with the change in green, but nothing over the note says “17 Nov, 14:35, read only”: the panel's card is the only place that says it, and at 700 it covers the note.</li>
<li><b>Empty is not empty</b>: a note with no saved history shows one entry, “Created the note”, stamped with the time it was opened.</li>
</ul></div>
${h.rowsTable('history')}`,
            },
        ],
    },
    {
        id: 'across',
        title: '2. Across the panes',
        html: `
<h3>Consistency, measured</h3>
<p>One row per pane, light at 1440 unless said. Row height and type are the rows' boxes and their label's computed style; “text inset” is the first glyph's left edge from the pane's box (by a Range, so icons and padding count as drawn). Contrast is the worst row's text against the pane, light / dark, after alpha; under 4.5 is marked.</p>
${h.consistencyTable()}
<div class="wrong"><h4>What the table says</h4><ul>
<li><b>Four row heights for one idea</b> (a row in a list beside the note): 27.6 (outline), 30.9 (tree), 26.2 (links), and cards of 56 to 190 (history, comments).</li>
<li><b>Three faces and four sizes</b>: Source Serif 16 (outline), Inter 13 (tree, links, history, comments' author), Menlo 13 (tabs), and Inter 9px 600 for the discs' initials.</li>
<li><b>Three selected looks</b>: the accent filled (tree, outline), a 1px accent border (history), and nothing (links, comments).</li>
<li><b>Three focus looks</b>: an inset accent ring (tree), a faint fill and no ring (outline, links), the browser's outline (tabs' buttons), none drawn at all (history entries, which are reached by arrows and look the same focused as selected).</li>
<li><b>Hover is a fill in the lists, nothing in the cards.</b></li>
<li><b>Contrast fails AA in three places</b>, all colours of the system rather than of one pane: white on the accent fill (the tree's open file, the outline's current heading) is 3.36:1 in light and 2.87:1 in dark; the accent as text (the links panel, links in the note) is 3.36:1 on white; the muted row ink <code>rgba(0,0,0,.5)</code> is 3.95:1 on white. Each needs 4.5:1 at 13 to 16px.</li>
<li><b>No pane has a header (C4), and nothing else tells them apart</b> where two meet: the outline and the tree share a column with a hairline; history and comments share a side.</li>
</ul></div>
<h3 id="keys">The keyboard, tried</h3>
<p>Pressed in Chromium on the main note with the tree and the links open; what had the focus after each key.</p>
${h.keyboard()}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Tab from the note goes down, then to the top, then left</b>: first the nine backlinks under the note, then <i>body</i> (a stop on nothing), the theme switch as three separate stops (it is a radio group: one stop and arrows), the tab's field, its ×, “+”, then every outline heading as its own stop, and only then the tree (one stop, roving). Thirty stops before the tree.</li>
<li><b>Shift+Tab from the note walks the block handles</b> one block at a time (“Block actions” seven times in twelve presses): every block's handle is a Tab stop.</li>
<li><b>The tree is the one pane with a keyboard model</b> (↑↓, Home, End work). ← on a closed folder does not go to its parent; → on a file does nothing (both as WAI-ARIA's tree pattern would have it do something).</li>
<li><b>The outline has none</b>: ↓ leaves the focus where it was; Tab is the only way down, Enter follows the link.</li>
<li><b>Tabbing into the tab's field opens the palette's list</b> over the note, and it stayed drawn after Tab moved on: the capture's next click on the note's first heading was blocked by it.</li>
</ul></div>
<h3 id="empty">Empty states</h3>
<p>Scratch.md: no heading, no link either way, no comment, no saved version.</p>
<div class="grid g4">
${h.figure('empty-outline-light-wide.png', 'outline: nothing drawn, the column kept')}
${h.figure('empty-links-light-wide.png', 'links: “No notes link here yet.” at the window\'s foot')}
${h.figure('empty-comments-dark-wide.png', 'comments: ⌘⇧M, nothing opens')}
${h.figure('empty-history-dark-wide.png', 'history: one entry, “Created the note”')}
</div>
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Four empties, four behaviours</b>: blank column, a sentence, nothing at all, a misleading entry. A person who opened a pane by its key and sees nothing cannot tell “empty” from “broken” from “the key did not work”.</li>
<li>The empty vault and a failed load are not shot yet (stage 2).</li>
</ul></div>`,
    },
    {
        id: 'later',
        title: 'Not reached yet',
        html: `<p>Stage 1 covers the first six panes. Still to come on this page, in order: the shared system (tokens, type, rows, focus, empty and error states, contrast); mock-ups for each pane beside its current shot, with what each costs to build; then settings, the overview, the doodle surface, the selection and block menus, and the dialogs (share, AI, confirm, the palette), each with its own critique.</p>`,
    },
]
