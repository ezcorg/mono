// SPDX-License-Identifier: AGPL-3.0-only
// The page's words: the critique of each pane, the shared system, the
// proposals. build-page.mjs lays them out with the shots and the tables
// made from the measurements. Plain HTML in template strings.

const STAGE = 'Stage 3 of 4: every pane critiqued and proposed for. Waiting on the fresh reader\'s criticism of the set (section 5).'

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
    ['Settings (the palette\'s mode)', 'settings', { header: 'the field says settings/', icons: 'mixed: ⭮ ≡ Aa # ✓', empty: '–', error: 'a repair notice in mono (shot)' }],
    ['Palette', 'palette', { header: 'none', icons: 'Nerd Font per row', empty: 'a new tab: five commands', error: 'not seen' }],
    ['Selection menu', 'selection-menu', { header: 'none', icons: 'letters (B, I, S) and glyphs', empty: '–', error: '–' }],
    ['Block menu', 'block-menu', { header: 'none', icons: 'letters (H1) and glyphs', empty: '–', error: '–' }],
]

// ------------------------------------------------------------------------------
// The sections
// ------------------------------------------------------------------------------

const parts = (h) => [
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
<li><b>The current-section mark is not the section being read.</b> At the note's top it sits on <i>Spur thinning on the north side</i> (the sixth heading, at the window's foot); scrolled by the wheel to <i>The old Bramley</i> it stayed there in one shot and moved to <i>Ashmead's Kernel</i>, off screen below, in another (the block menu's); scrolled to the list under <i>Tools and timing</i> it was on <i>Open questions</i>, the heading after. In eznote's layout (the workspace, whose pane body scrolls) the mark is not to be trusted. A bug more than a design point; the proposals rely on it being right, and its fix is costed with them.</li>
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
<li><b>Nothing for no comments</b>: the panel simply does not open on Scratch.md (its command, Ctrl+Shift+M's, draws nothing).</li>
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
            {
                id: 'c-settings',
                title: '1.7 Settings',
                html: `${h.fourShots('settings')}
<h4>An error a person can meet: the settings file broken (a bracket left open), then the settings asked for</h4>
<div class="grid g2">${h.figure('settings-broken-light-wide.png', 'light, 1440')}${h.figure('settings-broken-dark-wide.png', 'dark, 1440')}</div>
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Settings are a mode of the search field</b>: the palette's dropdown, 218px tall, nine rows visible of more, over the note and the outline. There is no place to see all settings at once, or to read what one does.</li>
<li><b>The rows are keys, not choices</b>: “The note › Font: default”, “Typing › Em dash: on”, in Menlo, the current value glued after a colon. Nothing says what “Measure: 38” means or what else it could be; a toggle is a row whose text says “on”.</li>
<li><b>Mixed glyphs</b> in the icon column: ⭮, ≡, Aa, #, ✓ (text characters, not the Nerd Font set the rest uses).</li>
<li><b>File paths as interface</b>: the second row is “Open the settings file (.settings/theo/devices/4cddeacb.yaml)”, a device id included, wrapping to two lines at 700.</li>
<li><b>The scope is a row like the others</b> (“Change settings for: this device”), the first row, selected in the accent, though it is not a setting.</li>
<li><b>The error is a file's, not the reader's.</b> With the file broken, asking for the settings shows only a notice, in mono: “Repaired .settings/theo/devices/4cddeacb.yaml: what did not parse was taken out; the file as it was is in ….yaml.bak”. Which setting changed (the measure went back to its default) is not said; the settings themselves are not shown; there is no act to open the old file.</li>
</ul></div>
${h.rowsTable('settings')}`,
            },
            {
                id: 'c-overview',
                title: '1.8 The overview',
                html: `<div class="note"><p><b>No pane is called “the overview”</b> in the editor or in eznote (searched in the sources and every brief). Read here as the vault seen whole, which today is two things: the palette browsing at <code>/</code>, and what a new tab shows. If the maintainer meant something else, the page should be told and this section redone.</p></div>
<h4>The vault browsed (Ctrl P, then /)</h4>${h.fourShots('overview')}
<h4>A new tab (“+”)</h4><div class="grid g2">${h.figure('newtab-light-wide.png', 'light, 1440')}${h.figure('newtab-dark-wide.png', 'dark, 1440')}</div>
<h4>An empty vault, the tree asked for</h4><div class="grid g2">${h.figure('emptyvault-light-wide.png', 'light, 1440')}${h.figure('emptyvault-dark-wide.png', 'dark, 1440')}</div>
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>There is no overview.</b> Browsing at <code>/</code> is the palette's 260px dropdown of folder names with slashes (<i>garden/</i>), in mono, <i>comments/</i> first, ten rows visible; it says nothing about what is in a folder or what was written lately.</li>
<li><b>A new tab is a blank page with a menu</b>: the window is empty and the dropdown offers Create new file, Open file, Import file(s), Import folder, Settings. No recent notes, nothing of the vault.</li>
<li><b>An empty vault is a blank window</b>: an empty tab, and (with the tree asked for) “No files yet.” beside a “+”, under a hairline that separates it from nothing. Nothing in the note's place says how to begin.</li>
</ul></div>`,
            },
            {
                id: 'c-doodle',
                title: '1.9 The doodle surface',
                html: `${h.fourShots('doodle')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>A doodle wears a code window's chrome</b>: a tab with the file's name and a × (closing what?), a “+” for another tab, the <code>&lt;/&gt;</code> mark in the gutter, and the code window's bar on the left. It is a drawing in a note, not a file being edited.</li>
<li><b>The tools are good and slightly mixed</b>: five swatches (the picker's ring the fifth), three widths as bars, “Brush” as a word among icons, Undo. Sizes and spacing do not follow the menus'.</li>
<li><b>The sheet does not say it can be drawn on</b> at rest: a blank rectangle with a hairline, no grid or hint. (Its ink follows the theme: strokes drawn in light show white in dark, as they should.)</li>
<li><b>The note's column moves on this note</b>: its heading starts at 532px from the window's edge, against 352px on <i>Scratch.md</i> and 292px on the main note with its comments (read from the shots at 1440). m5's rule was that the column keeps its place across notes; a doodle note, or the comments' room, moves it.</li>
<li><b>The outline's H1 fills with the accent here too</b>, a note with one heading: the block of colour for a one-row outline.</li>
</ul></div>`,
            },
            {
                id: 'c-menus',
                title: '1.10 The selection and block menus',
                html: `<h4>The selection menu: a selection over the nested list, Shift+F10</h4>${h.fourShots('selection-menu')}
<h4>The block menu: a press on a paragraph's handle</h4>${h.fourShots('block-menu')}
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>The selection menu covers the selection</b>: opened by its key it stands over the selected lines; the words you are about to format are hidden behind the menu that formats them.</li>
<li><b>One long list for two kinds of act</b>: thirteen rows mixing marks (Bold, Italic, Strike, Inline code, Link, Clear), structure (Indent, Outdent, the four “Nested list to …”) and Comment. The common acts (bold, a link, a comment) cost the same travel as the rare (nested list to letters).</li>
<li><b>No keys shown</b>: Bold has Ctrl B, Link has a key, Comment has Ctrl Alt M; the menu teaches none of them.</li>
<li><b>The glyph column is letters and pictures</b>: B, I, S, H1, H2, “1.”, “a.” beside Nerd Font glyphs and a ¶-like mark; different weights and baselines in one column.</li>
<li><b>The block menu's Delete is a plain row</b> with an ×, no danger colour, two rows under Fold. The first row (Heading 1) is drawn chosen in the accent before anything is pressed.</li>
<li><b>Rows are 31px</b>: the block menu is 421px tall for 13 rows.</li>
</ul></div>
${h.rowsTable('selection-menu')}`,
            },
            {
                id: 'c-dialogs',
                title: '1.11 Dialogs: the palette, a confirmation, sharing, AI',
                html: `<h4>The palette with a query (Ctrl P, “prun”)</h4>${h.fourShots('palette')}
<h4>A question in the list: Delete on a file's row</h4><div class="grid g2">${h.figure('confirm-light-wide.png', 'light, 1440')}${h.figure('confirm-dark-wide.png', 'dark, 1440')}</div>
<h4>Share this note (the demo's <code>?ws</code>: sharing is off in eznote, which has no transport)</h4><div class="grid g2">${h.figure('share-light-wide.png', 'light, 1440 (no note open in this mode)')}${h.figure('share-dark-wide.png', 'dark, 1440')}</div>
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>The palette speaks in paths and Markdown</b>: “garden/Pruning plan.md” with “1: # Pruning plan, winter 2026” under it (a line number and a heading's hash), then a comment document's full path (<i>comments/garden/Pruning plan/marek 2026-11-17 14.05.md</i>) as a result. All in mono.</li>
<li><b>Results and commands in one list</b> with a hairline between them, no word saying which is which; “Show 9 more results” is a row like a result.</li>
<li><b>The list is 218px tall</b> whatever the window: three notes and the start of the commands.</li>
<li><b>The chosen row is white on the accent</b> (3.36:1 light, 2.87:1 dark).</li>
<li><b>The delete question pre-selects Delete</b>: the act is the selected row (Enter deletes), in the accent, not the danger colour; the field shows the file's path with a trash glyph in place of the tab's name; nothing says what links to the note.</li>
<li><b>Sharing</b> keeps its title (C4 left dialogs' titles) and draws the chosen option twice (the accent fill and a ✓), so the keyboard's place and the choice look the same; “Enter makes the link · Esc closes” is the only button. Not in eznote today.</li>
<li><b>AI</b> (prose actions) is off in eznote (no model host), and the demo has no model either: not shot. Its panel (<code>prose-ai.ts</code>: a title, a field, the answer, Discard / Try again / Replace) would take the system's rows and buttons as the share proposal does.</li>
</ul></div>`,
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
${h.figure('empty-comments-dark-wide.png', 'comments: Ctrl+Shift+M, nothing opens')}
${h.figure('empty-history-dark-wide.png', 'history: one entry, “Created the note”')}
</div>
<div class="wrong"><h4>What is wrong</h4><ul>
<li><b>Four empties, four behaviours</b>: blank column, a sentence, nothing at all, a misleading entry. A person who opened a pane by its key and sees nothing cannot tell “empty” from “broken” from “the key did not work”.</li>
<li>The empty vault is shot in 2.8 (the overview); a failed note load could not be provoked (section 6).</li>
</ul></div>`,
    },

    {
        id: 'system',
        title: '3. One system for every pane',
        html: `
<p>The proposals are one design. This is what they share, built from the app's own tokens (<code>--ezco-mde-*</code> in <code>src/typescript/markdown-editor/src/lib/editor/styles.ts</code>, copied as computed into the mock-ups' <code>mockups/tokens.css</code> by <code>capture/build-tokens.mjs</code>) and nine new ones. Every mock-up loads <code>tokens.css</code>, then <code>mockups/system.css</code> (this section as CSS), then its own few rules.</p>

<h3>Principles</h3>
<ul>
<li><b>The text first.</b> The note is the only thing in full ink at rest. Panes speak in the chrome's face, one size smaller than the note's quoted words, in ink or the muted ink, never in colour unless the colour means something (the accent is "here" and "go", amber is comments, green and red are added and taken out).</li>
<li><b>One idiom for a list.</b> The tree, the outline, the links, the history and every menu are rows: the same height, padding, corner, hover, current mark and focus ring. Cards (a comment, a version's words) are for people's words only.</li>
<li><b>Sides mean something.</b> The start side (the rail) holds what takes you elsewhere: the outline, the files, the links. The end side holds what is said about this note: comments, history. One pane a side at a time by default.</li>
<li><b>No pane headings</b> (C4 stands). A pane is told from its neighbour by its <i>place</i> (the side), its <i>surface</i> (the rail is a faint surface of its own; the end side is the note's), and the <i>shape</i> of its rows (chevrons are files; indented plain names are the outline; names with a sentence under them are links). Where two panes must share the rail, a 12px gap and a hairline divide them; where a person must choose among them, a control does it (below), not a title. Every label that might read as a heading is listed with its decision in section 5, finding 8.</li>
<li><b>Dark is designed, not inverted.</b> Every colour below has a dark value chosen for its own ratio on the dark surfaces.</li>
</ul>

<h3>How a pane is told from its neighbour without a heading</h3>
<p>Two ways to choose which pane fills the rail. They differ in kind: words against icons. Either replaces the stack of outline-over-tree (H10's hairline), which reads as one list.</p>
<div class="grid g2">${h.figure('mock-rail-switcher-light-wide.png', '<b>A single switcher</b>: Outline · Files · Links at the rail\'s top; the links count shown')}${h.figure('mock-rail-icons-light-wide.png', '<b>A column of icons</b> at the window\'s edge: the Nerd Font set, a tooltip with the key')}</div>
<div class="grid g2">${h.figure('mock-rail-switcher-dark-wide.png', 'the switcher, dark')}${h.figure('mock-rail-icons-dark-wide.png', 'the icons, dark')}</div>
<div class="why"><h4>Which, and what each gives up</h4><ul>
<li><b>The switcher</b> names the panes in words a first-time reader understands, costs one 28px row, and is not a heading (it is a control: it does something). It gives up the outline and the tree seen together, which no one has asked for.</li>
<li><b>The icons</b> cost 40px of width at all times (or appear only on hover, which hides them from someone who does not know they are there), and need tooltips to be learnt. They leave room for more panes later (comments and history could sit at the column's foot, as drawn).</li>
<li><b>I would build the switcher.</b> eznote is a writing tool; words over pictograms, and nothing at rest that is not information.</li>
</ul></div>

<h3>Spacing</h3>
<p>One 4px scale: <code>--ezco-mde-space-1</code> to <code>-7</code> = 2, 4, 8, 12, 16, 24, 32px. A row's inner gap is 8, a pane's inset 4 (the existing <code>--ezco-mde-row-inset</code>), the gap between two groups 12, the rail's gap to the gutter unchanged.</p>

<h3>Type</h3>
<table class="measure"><thead><tr><th>role</th><th>face</th><th>size / line</th><th>weight</th><th>where</th></tr></thead><tbody>
<tr><td>row</td><td><code>--ezco-mde-chrome-font</code></td><td>13 / 18</td><td>400; 600 for a name that leads a two-line row</td><td>every list and menu, tabs</td></tr>
<tr><td>meta</td><td>the chrome's</td><td>12 / 16</td><td>400</td><td>times, folders, counts, keys</td></tr>
<tr><td>a note's words quoted</td><td><code>--ezco-mde-font</code></td><td>14–16 / 20–24</td><td>400</td><td>a comment's passage and body, a version's words, a backlink's sentence</td></tr>
<tr><td>code</td><td><code>--cm-font-family</code></td><td>13</td><td>400</td><td>code windows only: not tabs, not the palette's names</td></tr>
<tr><td>icons</td><td><code>--cm-icon-font-family</code> (Ubuntu Mono Nerd Font, shipped)</td><td>14</td><td>–</td><td>only where a glyph tells kinds apart</td></tr>
</tbody></table>
<div class="note"><p><b>Inter is named and not shipped.</b> <code>--ezco-mde-chrome-font</code> begins with Inter, but the package ships only Source Serif 4 and the Nerd Font; on this VM (no Inter installed) the chrome renders in the system's sans, and on the maintainer's desktop it will be whatever his system has. Either ship Inter (OFL, about 300 KB as one variable file, as Source Serif is shipped) or name <code>system-ui</code> first and design for it. Every shot and mock-up here is in the fallback.</p></div>

<h3>Rows</h3>
<p>Every row is <code>--ezco-mde-row-height</code> (28px, new), 8px padding at each end, the existing <code>--ezco-mde-row-radius</code> (4px). The dense tree alternative uses <code>--ezco-mde-row-height-compact</code> (24px, new). Today's rows are 26.2 (links), 27.6 (outline), 30.9 (tree and menus, C5): 28 is the middle, and two 28px rows fit where today's menu fits fewer than two of its own. Indent is 12px a level (16 in the tree, where the chevron needs it), at most three steps.</p>

<h3>States</h3>
<table class="measure"><thead><tr><th>state</th><th>look</th><th>tokens</th></tr></thead><tbody>
<tr><td>rest</td><td>ink, or the muted ink for secondary rows</td><td><code>--ezco-mde-fg</code>, <code>--ezco-mde-ink-muted</code> (new)</td></tr>
<tr><td>hover</td><td>a faint fill, 120ms</td><td><code>--ezco-mde-context-menu-item-bg-hover</code>, <code>--ezco-mde-motion</code> (new)</td></tr>
<tr><td>current ("you are here": the open note, the section in view, the shown version)</td><td>a tint and a 3px bar at the row's start (4.4:1 or more on the tint); the ink unchanged; it outranks hover, which is a grey fill with no bar</td><td><code>--ezco-mde-row-current-bg</code>, <code>--ezco-mde-row-current-bar</code> (new)</td></tr>
<tr><td>focus (the keyboard's place)</td><td>a 2px accent ring inside the row, in every pane and menu, on <code>:focus-visible</code></td><td><code>--ezco-mde-focus-ring</code> (new)</td></tr>
<tr><td>active (a menu's or the palette's chosen row)</td><td>the strong accent under white</td><td><code>--ezco-mde-accent-strong</code> (new)</td></tr>
<tr><td>destructive</td><td>the danger ink on the row, never pre-selected</td><td><code>--ezco-mde-danger</code></td></tr>
</tbody></table>
<div class="grid g2">${h.figure('mock-states-light-wide.png', 'the states, light (the only picture with hover in it)')}${h.figure('mock-states-dark-wide.png', 'the states, dark')}</div>
<p>Current and focus are different things and look different: today the tree draws both and the outline draws neither as a ring, and the accent fill means "here" in the tree and "chosen" in a menu.</p>

<h3>Icons</h3>
<p>From the Nerd Font the app ships, monochrome in the muted ink, 14px in a 16px box, and only where they tell kinds apart: a chevron for a folder, a file-type glyph for a file that is not a note (an SVG, a PDF), none for a note (most rows are notes; a glyph on each says nothing). No colour by file type. Menus keep a glyph column only when most rows have one.</p>

<h3>Empty and error states</h3>
<p>Every pane opens when asked, even with nothing in it, and says so in one muted sentence where its first row would be: what would appear here, and how to make it. An error is one line in ink with a 2px danger rule at its start, what failed in plain words, and the one act that helps (Repair, Try again), never a modal.</p>
<table class="measure"><tbody>
<tr><td>outline</td><td>No headings yet. A line starting with # makes one.</td></tr>
<tr><td>files</td><td>No notes yet. Ctrl N makes one; or drop files here.</td></tr>
<tr><td>links</td><td>No note links here yet. [[Pruning plan]] in another note makes one.</td></tr>
<tr><td>comments</td><td>No comments. Select text and press Ctrl Alt M to start one.</td></tr>
<tr><td>history</td><td>No saved versions yet; one is kept each time the note is saved.</td></tr>
<tr><td>an error</td><td>The settings file could not be read (line 2: a bracket is not closed). <b>Repair</b> · <b>Open the file</b></td></tr>
</tbody></table>

<h3>Motion</h3>
<p>Hover and current fills fade in 120ms ease-out (<code>--ezco-mde-motion</code>); a pane appears and goes without sliding (the note never moves because a pane opened: the rail's room is already kept, m5); a menu appears at once. The existing <code>prefers-reduced-motion</code> rule takes the fades away.</p>

<h3>Colour, and the new tokens</h3>
<p>The tokens the system uses, unchanged: <code>--ezco-mde-bg</code>, <code>-fg</code>, <code>-divider</code>, <code>-accent</code>, <code>-chrome-font</code>, <code>-font</code>, <code>-chrome-shadow</code>, <code>-bubble-shadow</code>, <code>-context-menu-bg</code>, <code>-context-menu-border</code>, <code>-context-menu-item-bg-hover</code>, <code>-row-radius</code>, <code>-row-inset</code>, <code>-danger</code>, <code>-comment-color</code>, <code>-comment-highlight</code>, <code>-suggestion-color</code>, <code>-link-color</code>, <code>--cm-icon-font-family</code>, <code>--cm-font-family</code>. Retired by the system: <code>--ezco-mde-context-menu-item-color-muted</code> as a text colour (it is the 3.95:1 grey; <code>-ink-muted</code> replaces it). The new ones, with every ratio computed (WCAG 2; text needs 4.5, a ring or bar 3):</p>
${h.tokenTable([
    ['--ezco-mde-ink-muted', '#6b6b70', '#a1a1aa', 'secondary text that passes AA: today\'s muted grey is a 50% alpha black, 3.95:1', [['on the note', '#6b6b70', '#ffffff', '#a1a1aa', '#1e1e1e', 4.5],  ['on a current row', '#6b6b70', '#e3effc', '#a1a1aa', '#1f3347', 4.5]]],
    ['--ezco-mde-accent-ink', '#1a6fbf', '#54a8f2', 'the accent used as text (links, a menu\'s act): #2490e9 on white is 3.36:1. The light value is today\'s link hover, the dark today\'s link colour', [['on the note', '#1a6fbf', '#ffffff', '#54a8f2', '#1e1e1e', 4.5]]],
    ['--ezco-mde-accent-strong', '#1a6fbf', '#1d6fd0', 'a fill under white text (a menu\'s chosen row, the one primary button): white on #2490e9 is 3.36:1, on #3b9eef 2.87:1', [['white on it', '#ffffff', '#1a6fbf', '#ffffff', '#1d6fd0', 4.5]]],
    ['--ezco-mde-row-current-bg', '#e3effc', '#1f3347', '"you are here" without a block of colour; ink stays legible on it', [['ink on it', '#1d1d1f', '#e3effc', '#e4e4e7', '#1f3347', 4.5]]],
    ['--ezco-mde-rail-bg', '#f4f4f6', '#29292d', 'the start side\'s surface, from the window\'s edge to the gutter: how the rail is told from the note without a heading (1.11:1 and 1.15:1 against the note: a surface, not a line)', [['ink on it', '#1d1d1f', '#f4f4f6', '#e4e4e7', '#29292d', 4.5], ['muted ink on it', '#6b6b70', '#f4f4f6', '#a1a1aa', '#29292d', 4.5], ['the focus ring on it', '#2490e9', '#f4f4f6', '#3b9eef', '#29292d', 3]]],
    ['--ezco-mde-row-current-bar', '#1a6fbf', '#3b9eef', 'the current mark\'s 3px bar: the accent is 2.89:1 on the tint, under 3:1 for a mark that must outrank hover', [['on the tint', '#1a6fbf', '#e3effc', '#3b9eef', '#1f3347', 3], ['on the rail', '#1a6fbf', '#f4f4f6', '#3b9eef', '#29292d', 3]]],
    ['--ezco-mde-focus-ring', '0 0 0 2px accent', '0 0 0 2px accent', 'one focus ring for every pane and menu (today: four looks)', [['ring on the note', '#2490e9', '#ffffff', '#3b9eef', '#1e1e1e', 3]]],
    ['--ezco-mde-row-height / -compact', '28px / 24px', '28px / 24px', 'one row height for every list and menu (today: 26.2, 27.6, 30.9)', []],
    ['--ezco-mde-space-1…7, --ezco-mde-motion', '2–32px; 120ms ease-out', 'same', 'the spacing scale and the one transition', []],
])}
<p>Also proposed, without a new token: the note's link colour in light from <code>#2490e9</code> to <code>#1a6fbf</code> (3.36 to 5.16:1), and the history's and suggestions' added words drawn as ink with a green underline and tint rather than green text (<code>#1f9d55</code> on white is 3.49:1).</p>
<div class="cost"><h4>What it costs</h4><ul>
<li>The tokens, both themes, in <code>styles.ts</code>, and the contrast fixes where the accent is text or a fill under white (links, the palette's chosen row via codeblock's <code>--cm-search-result-select-bg</code>, menus, the tree, the outline): <b>about 3 h</b>. A test that reads the computed colours of each pane's rows and a menu's chosen row in both themes and asserts 4.5:1 (the capture's <code>contrast()</code> is that test's core).</li>
<li>Shipping Inter: <b>about 0.5 h</b> (the font file, <code>fonts.css</code>, eznote's import).</li>
<li>The rail switcher: <b>medium, about 3 h</b>: <code>extensions/rail.ts</code> (one panel at a time, the switcher, Ctrl+Shift+E and the links key select a panel rather than stack one), <code>links-panel.ts</code> mounted in the rail, styles; tests in <code>nav-layout.test.ts</code>/<code>rail.test.ts</code> that the right panel shows for each key, the note's column does not move, and the switcher's buttons are one Tab stop with arrows.</li>
</ul></div>`,
    },
    {
        id: 'proposals',
        title: '4. Proposals, pane by pane',
        html: `<p>Each pane: the current shot beside one or two alternatives, rendered by Chromium from static HTML and CSS on the app's tokens, at the same sizes and themes (1440 and 700; light and dark). Every mock-up is drawn in the system above, so the pane bar is pane bar A's in all of them. Under each: which critique points it answers, what it gives up, and what it would cost (files, builder-hours as missions 6 to 8 went: a C5-sized redesign of one panel was about an hour with its tests, and what the tests would measure).</p>`,
        children: [
            {
                id: 'p-panebar',
                title: '4.1 The pane bar and the tab strip',
                html: `${h.compare('tabs8', [['panebar-a', 'A: names, not paths'], ['panebar-b', 'B: a title and a switcher']])}
<div class="proposal">
<h4>A: names, not paths</h4>
<div class="why"><ul>
<li>A tab says the note's name: no folder, no <code>.md</code>, no glyph (a glyph returns only for a file that is not a note). Two tabs with one name show their folders, muted, before it (<i>journal / 2026-11-17</i>). Answers: paths, the cut-off names, the Markdown arrow.</li>
<li>The chrome's face at 13px, not Menlo. Answers: monospace for names.</li>
<li><b>Narrow:</b> when a pane is narrower than its tabs' floors (two panes at 700), the other tabs fold into a count, “4 more ▾”, which opens them as B's list; the shown tab keeps its whole name. So A covers 700px with B's list as its fallback, without B's model change.</li>
<li>Tabs at rest are text on the bar, the shown tab a raised box joined to its note (one height, 28px, the shown one reaching the note's edge); the focused pane's shown tab carries a 2px accent line on top. Answers: which pane has the focus; the 28/31px step.</li>
<li>× only on the shown tab and on hover. Answers: eight loud ×.</li>
<li>Kept: the field is still the shown tab (a click on its name still searches); C6's three stages (natural width, shrink with an ellipsis to a floor, scroll) are unchanged, and the floor now holds a name's start, not a folder's.</li>
<li>Gives up: the path at a glance (it is in the tooltip and in the palette); the per-type colour.</li></ul></div>
<div class="cost"><ul><li><b>About 4 h</b> (the shared strip is the risk). codeblock's <code>panels/tab-strip.ts</code> (the strip is shared with code fences, which keep their file names and mono: the pane head opts in), <code>workspace/tabs.ts</code> (a label of the base name, disambiguated by the shortest distinct folder suffix), the pane head's rules in <code>styles.ts</code>. Tests in <code>pane-bar.test.ts</code>: C6's five widths and no-overlap rules again; labels are base names; two same-named notes show folders; the focused pane's line is on its shown tab only and moves with the focus; the × of a tab at rest is hidden and shows on hover and focus. eznote's <code>title-row.browser.tsx</code> suite again.</li></ul></div>
<h4>B: a title and a switcher</h4>
<div class="why"><ul>
<li>A pane's head is one centred title (the folder muted before the name, in the chrome's face) and, at its start, a count of its tabs that opens them as a list (the menu's rows: current, focus ring, folders as meta, New tab with its key). The window's title row becomes a title row again; nothing is cut off at any width, because only one name is drawn a pane.</li>
<li>Answers every point A answers, and the narrow pane's problem entirely.</li>
<li>Gives up: seeing the other tabs at a glance and switching by one click (it takes two, or Ctrl Tab); dragging tabs to reorder or between panes. It changes the workspace's model as people use it, which A does not.</li></ul></div>
<div class="cost"><ul><li><b>About 6 h.</b> A new head in <code>workspace/workspace.ts</code> (the title, the count, the list as the context menu's rows), the field moved out of the tab (the palette would open from a key or the title), drag and drop of tabs removed or moved into the list. Tests: the list's keyboard (arrows, Enter, Escape back to the note), the title's centring against the toggle (C2's centre line), a long name's ellipsis at 360px.</li></ul></div>
<p><b>I would build A.</b> It fixes what is wrong without changing how the workspace works.</p>
</div>`,
            },
            {
                id: 'p-files',
                title: '4.2 The file tree',
                html: `${h.compare('files', [['files-a', 'A: a dense list'], ['files-b', 'B: a calmer list, a line of each note']])}
<div class="proposal">
<h4>A: a dense list</h4>
<div class="why"><ul>
<li>24px rows (<code>-row-height-compact</code>), the chrome's 13px, a chevron for a folder and nothing for a note; a file that is not a note keeps a muted type glyph and its extension as meta (<i>orchard-map.svg</i>). Forty files take two thirds of today's height. Answers: density, glyphs, colour by type, <code>.md</code>.</li>
<li>The vault's own folders are not listed: <code>comments/</code> (and dot-folders, already hidden). A setting can show them. Answers: the internal folder as a folder of notes.</li>
<li>The open note: the current tint and bar, ink unchanged (14.4:1). Hover: the faint fill. Focus: the one ring. Answers: the loud accent block, its 3.36:1 white text.</li>
<li>The rail's surface says "this is the rail" without a heading; the "+" stays where H10 put it (the tree's top, on hover and focus), and New note and New folder are also offered by the empty line.</li>
<li>Gives up: the folder glyphs some people scan by; seeing comment documents as files (they remain in the palette).</li></ul></div>
<div class="cost"><ul><li><b>About 2 h.</b> <code>extensions/file-tree.ts</code> (a filter for the vault's own folders, the extension dropped for notes, the glyph only for non-notes), its rules in <code>styles.ts</code>. Tests in <code>file-tree.test.ts</code>: rows 24px; no <code>comments</code> row; the current row's computed background and bar; the names' contrast in both themes; the arrows and Home/End unchanged; ← on a closed folder goes to its parent (the tree pattern, missing today).</li></ul></div>
<h4>B: a calmer list with a line of each note</h4>
<div class="why"><ul>
<li>Notes as two-line rows: the name in 600, under it when it was last edited and how long it is, or its first line; folders as plain chevron rows. The rail is 260px. The tree becomes a place to find a note by what it says, not by a name you must remember.</li>
<li>Answers: density (by being deliberate about it), "where am I" (the current row), glyph noise.</li>
<li>Gives up: about half as many rows a screen as A; needs each note's first line and time from the vault's index, which the tree does not read today.</li></ul></div>
<div class="cost"><ul><li><b>About 4 h.</b> <code>file-tree.ts</code> rows of two lines, the excerpt and time from <code>@joinezco/vault</code>'s search or files index (a field to add if it is not there), the rail's width token for this mode. Tests: the row's two lines never wrap (ellipsis), the excerpt updates after a save, keyboard as A.</li></ul></div>
<p><b>I would build A</b> (drawn with outline A over it in 2.3, as it builds without the switcher), and keep B's excerpt for the palette.</p>
</div>`,
            },
            {
                id: 'p-outline',
                title: '4.3 The outline',
                html: `${h.compare('outline', [['outline-a', 'A: a list in the chrome'], ['outline-b', 'B: a ruler, opened when pointed at']])}
<div class="proposal">
<h4>A: a list in the chrome</h4>
<div class="why"><ul>
<li>The chrome's 13px rows at 28px, on the rail's surface; the note's title (H1, the tab names it) left out; second-level headings in ink, deeper ones in the muted ink; at most three steps of 12px, deeper levels at the third step behind a dot. Answers: two faces in one column, six steps of indent, the bold H1.</li>
<li>The section in view: the current tint and bar, not a white-on-accent block; and computed from the pane's own scroll (the bug above). Answers: the loud and wrong mark.</li>
<li>↑/↓ move a roving focus, Enter goes to the heading, Escape back to the note: one Tab stop instead of twelve. Answers: the keyboard.</li>
<li>Gives up: the serif's echo of the note's headings.</li></ul></div>
<div class="cost"><ul><li><b>About 4 h: 1 h for the look, 2 h for the current-section fix (the scroll source in a workspace pane body is the risk), 1 h for the keys.</b> <code>extensions/sidebar.ts</code> (H1 left out, the indent cap, the scroll source: the nearest scrolling ancestor, not the window; a roving tabindex), its rules in <code>styles.ts</code>. Tests: the current row is the last heading above the pane's top third after a wheel scroll in the workspace (in a pane body that scrolls, not the window); one Tab stop; ↓ moves the focus; rows 28px and Inter.</li></ul></div>
<h4>B: a ruler, opened when pointed at</h4>
<div class="why"><ul>
<li>At rest, a 40px column of short ticks at the note's start edge, one a heading, longer for higher levels, the section in view in the accent; pointed at (or by a key), the list A describes opens over it. The note gets the rail's 180px back.</li>
<li>Answers: the outline's weight at rest ("nothing shows beside the note until asked for" is the owner's rule); still shows the note's shape.</li>
<li>Gives up: reading the headings without pointing; touch (needs a tap to open); it is another hover-revealed control, which the critique counts against the tree's "+".</li></ul></div>
<div class="cost"><ul><li><b>About 4 h.</b> A ruler view in <code>sidebar.ts</code>, the popover on the context menu's surface, its key; the rail's reserve rule (m5's column that does not move) re-derived for a 40px rail. Tests: ticks a heading, the current tick, the popover's rows and keys, the note's column unmoved.</li></ul></div>
<h4>As pick 3 builds it: outline A over tree A in one rail, no switcher</h4>
<div class="grid g2">${h.pic ? '' : ''}${h.figure('mock-rail-stack-light-wide.png', 'outline A over tree A, light, 1440')}${h.figure('mock-rail-stack-dark-wide.png', 'dark, 1440')}</div>
<p><b>I would build A</b>, stacked over tree A as drawn here, and the switcher after; B is the better answer if the maintainer wants the rail gone at rest.</p>
</div>`,
            },
            {
                id: 'p-links',
                title: '4.4 Links and backlinks',
                html: `${h.compare('links', [['links-a', 'A: beside the note, with sentences'], ['links-b', 'B: one line under the note, opened']])}
<div class="proposal">
<h4>A: beside the note, each with its sentence</h4>
<div class="why"><ul>
<li>The links are a rail pane (the switcher's third, with their count). Each backlink: the note's name, its folder as meta, and under it the sentence that links here, in the note's face, the link in bold. Answers: "line 4", far from the text, links styled as hyperlinks.</li>
<li>Comment documents are not backlinks (they are the note's own threads: the comments pane has them). Answers: comments listed as notes.</li>
<li>Links that lead nowhere: rows with a dashed ring and "not written"; Enter makes the note. Answers: two lists told apart only by a hairline.</li>
<li>Gives up: seeing the outline and the links at once.</li></ul></div>
<div class="cost"><ul><li><b>About 4 h</b> (after the switcher). <code>extensions/links-panel.ts</code> rows of two lines, the sentence from the link index (it has the line; the line's text is read from the file, or kept in the index), comment documents filtered by the vault's comments folder. Tests: no row from <code>comments/</code>; the sentence contains the link's text; Enter on a not-written row creates the note in the note's folder (as "create" does now).</li></ul></div>
<h4>B: one line under the note, opened</h4>
<div class="why"><ul>
<li>Under the note, where it is now, but as one line at rest: "Linked from 5 notes · 2 links lead nowhere yet"; opened, two columns of backlinks with their sentences, and the unwritten ones as links behind a dashed ring with “not written” (no label over them).</li>
<li>Answers: the noise at rest, comments as notes, "line 4", the unlabelled second list.</li>
<li>Gives up: the links beside the text while writing; still a scroll away.</li></ul></div>
<div class="cost"><ul><li><b>About 2.5 h.</b> <code>links-panel.ts</code> (a summary row that toggles, kept open per reader), the same sentence and filter as A. Tests: the summary's counts, opened and closed by Enter and click, no comment documents.</li></ul></div>
<p><b>I would build A</b> once the switcher exists; B alone if it does not.</p>
</div>`,
            },
            {
                id: 'p-comments',
                title: '4.5 Comments',
                html: `${h.compare('comments', [['comments-a', 'A: quieter cards at their text'], ['comments-b', 'B: one list of threads']])}
<div class="proposal">
<h4>A: quieter cards at their text</h4>
<div class="why"><ul>
<li>A card's byline is the name in 600 and the time as meta: no disc, no "@". The fold is a chevron button, not "[–]". The passage quote is dropped when the card stands level with its text (the amber highlight shows it) and kept when the card has had to move (Marek's). Replies sit under a rule, inside the card. Reactions show at rest as chips, with one quiet chip to add.</li>
<li>The open thread's card carries the comments' amber in its border; the others are hairline cards. Answers: three type treatments, two identity cues, the ASCII control, reactions hidden.</li>
<li>Gives up: the discs' colour as a way to spot one person's comments down a long note.</li></ul></div>
<div class="cost"><ul><li><b>About 3 h.</b> <code>extensions/comment-margin.ts</code> (the card's markup: byline, fold button, chips at rest, the quote's condition), <code>comment-render.ts</code>, styles. Tests in <code>comment-margin.test.ts</code>: a card level with its text has no quote, a moved one has; the fold is a button with a name; reaction chips present with counts; card heights do not overlap (the existing layout checks).</li></ul></div>
<h4>B: one list of threads</h4>
<div class="why"><ul>
<li>The end side lists threads, one row each: the first comment's words (two lines, the note's face), who, on which words, when, replies, reactions. The thread whose words are on screen is current. A filter row: open, resolved, all notes. A thread opens in place (not drawn).</li>
<li>Answers: the empty 360px band when no thread is on screen; gives one place to read all of a note's discussion, and the vault's.</li>
<li>Gives up: the card beside its words; a second step to reply.</li></ul></div>
<div class="cost"><ul><li><b>About 6 h.</b> A list mode in <code>comment-margin.ts</code> beside the anchored one, a filter, the thread opened in place with the existing card. Tests: the list's order by position, current follows the scroll, the filter, the keys.</li></ul></div>
<p><b>I would build A.</b></p>
</div>`,
            },
            {
                id: 'p-history',
                title: '4.6 History',
                html: `${h.compare('history-shown', [['history-a', 'A: a day of rows, the shown version framed'], ['history-b', 'B: a scrubber over the note']], { conds: ['light-wide', 'dark-wide'] })}
${h.compare('history', [['history-a', 'A'], ['history-b', 'B']], { conds: ['light-narrow'] })}
<div class="proposal">
<h4>A: a day of rows, and a frame over the shown version</h4>
<div class="why"><ul>
<li>Entries are rows, not cards; a day's first row carries the day as meta at its end (“yesterday”), so no day line stands over them like a heading. A row: the time as meta, what changed in words ("Added 26 words under “Open questions”"), and under it the words themselves as the note shows them (no <code>##</code>, no <code>-</code>): added as ink with a green underline, taken out struck through in red. With one writer there is no disc and no name; with several, the name leads the row. Answers: five identical "You" cards, raw Markdown, two time formats, no days.</li>
<li>The shown version: the current tint and bar on its row, and a banner over the note: when, "read only", Undo this change, Restore this version (the one primary), Esc. Answers: no frame for the shown version.</li>
<li>Empty: "No saved versions yet; one is kept each time the note is saved." Answers: "Created the note".</li>
<li>Gives up: the bordered card's separation (the rows' rhythm does it) and a day's count at a glance.</li></ul></div>
<div class="cost"><ul><li><b>About 6 h</b> (the summaries without Markdown's syntax are the risk: the diff is of source). <code>extensions/history-panel.ts</code> (entries grouped by day, a row's markup, the passage rendered without Markdown's syntax: the diff's words through the inline renderer, or the syntax stripped), the preview's head (<code>.ezco-mde-history-preview-head</code>, which exists) restyled as the banner with the acts moved into it. Tests in <code>history.test.ts</code>: no <code>#</code> or list marker in a row's passage; the day on a day's first row; one time format; the banner's acts work by keyboard; Esc restores the note.</li></ul></div>
<h4>B: a scrubber over the note</h4>
<div class="why"><ul>
<li>No list. A line of the day's versions across the note's top, a stop each, the shown one in the accent; ← and → step through them, the note redrawn as it was with the change marked, the banner naming the step and its acts.</li>
<li>Answers: the same points as A, and puts the history in the note's place rather than beside it (the end side stays the comments').</li>
<li>Gives up: reading the day's summary as a list; many versions crowd the line (it would need zoom by day).</li></ul></div>
<div class="cost"><ul><li><b>About 6 h.</b> A scrubber view in place of the panel, its keys, crowding rules. Tests: stops a version, ←/→ step and redraw, the banner.</li></ul></div>
<p><b>I would build A.</b></p>
</div>`,
            },
            {
                id: 'p-settings',
                title: '4.7 Settings',
                html: `${h.compare('settings', [['settings-a', 'A: a pane of its own']])}
<h4>The error, in the same pane</h4><div class="grid g2">${h.figure('settings-broken-light-wide.png', '<b>now</b>: the repair notice')}${h.figure('mock-settings-error-a-light-wide.png', '<b>A</b>: the error line over the settings')}</div>
<div class="proposal">
<div class="why"><ul>
<li>Settings open as a pane on the end side (where the comments and the history are), the note still beside them. The scope is a segmented control at the top (This device, All my devices, The vault), not a row. No group labels: groups are told by a gap, and each setting's name carries its group (“Notes' font”, “Em dash as you type”); each has a line saying what it does, and its control (a switch, a choice). It takes the end side's 280px, so the note does not move. The file is named once, at the foot, with “Open the file”. At 700 the pane takes the window. Answers: settings as a search mode, keys not choices, mono, file paths, the scope as a row.</li>
<li>The error: an error line at the pane's top in the reader's terms (“a line that could not be read … the measure is back to its default”), with Open the old file and Dismiss; the settings stay visible under it. Answers: the file's error.</li>
<li>Kept: <code>settings/</code> in the palette still finds a setting by name (and opens this pane at it); the settings stay files.</li>
<li>Gives up: changing a setting without leaving the keyboard's field (the pane is keyboard-reachable instead: Tab through, Space toggles).</li></ul></div>
<div class="cost"><ul><li><b>About 6 h.</b> A settings pane (new, beside <code>history-panel.ts</code>, the end side's second tenant), built from the settings schema the palette already reads (<code>settings.ts</code>: names, descriptions if the schema has them, kinds), the scope switch, the repair notice routed to the pane. Tests: every setting in the schema has a row; a switch writes the file in the chosen scope; the error line names the setting that fell back; keyboard order.</li></ul></div>
<p>No second alternative: a better palette mode (the system's rows, a taller list) is the cheaper half of A and is in 2.11's palette.</p>
</div>`,
            },
            {
                id: 'p-overview',
                title: '4.8 The overview',
                html: `<div class="grid g3">${h.figure('newtab-light-wide.png', '<b>now</b>: a new tab')}${h.figure('mock-overview-a-light-wide.png', '<b>A</b>: a new tab shows the vault')}${h.figure('mock-overview-a-dark-wide.png', 'A, dark')}</div>
<div class="grid g3">${h.figure('overview-light-narrow.png', '<b>now</b>: browsing at /, 700')}${h.figure('mock-overview-a-light-narrow.png', 'A, 700')}${h.figure('mock-overview-a-dark-narrow.png', 'A, dark, 700')}</div>
<div class="proposal"><div class="why"><ul>
<li>A new tab (and an empty window) shows the vault in the note's place: the find field, focused; the recent notes, newest first, each with its folder, when, and its first line in the note's face; the folders with their counts; three ways to start. No labels over the three groups: their shapes differ (two-line rows, chips, rows with keys) and a gap divides them. An empty vault shows the field and “Start” alone. Answers: the blank tab, the blank empty vault, the folder list in mono.</li>
<li>Gives up: nothing the menu offered (its five acts are here or in the palette).</li></ul></div>
<div class="cost"><ul><li><b>About 4 h.</b> A new-tab view in <code>workspace/workspace.ts</code> for a tab with no file (today an empty editor and the dropdown), recent notes from the vault (versions or modified times), counts from the files index. Tests: a new tab shows it and takes the focus in the field; Enter on a recent row opens the note in that tab; the empty vault's version.</li></ul></div>
<p>No second alternative: the other kind (a vault map, a graph) is a feature, not a redesign.</p></div>`,
            },
            {
                id: 'p-doodle',
                title: '4.9 The doodle surface',
                html: `${h.compare('doodle', [['doodle-a', 'A: the sheet first, the tools in one row']], { conds: ['light-wide', 'dark-wide', 'light-narrow'] })}
<div class="proposal"><div class="why"><ul>
<li>A doodle is framed as a drawing, not a code window: no tab, no ×, no “+”, no <code>&lt;/&gt;</code>; the file's name moves to the tools' row as meta. A faint dot grid says the sheet is for drawing (exported without it). The tools: round swatches with the chosen one ringed, “+” for another colour, three widths as dots, the brush as a pencil glyph, Undo; one 36px row in the system's sizes. In dark the default ink is the theme's ink. Answers: the code window's chrome, the mixed tools, the blank sheet.</li>
<li>Gives up: the code window's tab menu for a doodle (rename the file from the palette instead).</li></ul></div>
<div class="cost"><ul><li><b>About 2.5 h.</b> <code>extensions/doodle.ts</code> (the fence's chrome off for <code>doodle</code>, the tools' markup), styles. Tests: no tab strip on a doodle fence; the grid not in the written SVG; the tools' row height; keyboard reach of every tool.</li></ul></div></div>`,
            },
            {
                id: 'p-menus',
                title: '4.10 The selection and block menus',
                html: `${h.compare('selection-menu', [['selection-a', 'A: a bar above the selection']], { conds: ['light-wide', 'dark-wide', 'light-narrow'] })}
${h.compare('block-menu', [['blockmenu-a', 'A: the system list beside the block']], { conds: ['light-wide', 'dark-wide'] })}
<div class="proposal">
<h4>The selection menu A: a bar above the selection</h4>
<div class="why"><ul>
<li>The common marks as a row of icon buttons above the selection (never over it): Bold, Italic, Strike, Code, Link, then “Nested list ▾” when the selection is in a list, then Comment, then ⋯ for the rest. Each button's tooltip names its key. Shift+F10 opens it with the focus on the first button (the ring), ←/→ move. The list kinds open as a short menu of the system's rows beside the selection (to its right, as drawn), never over it.</li>
<li>Answers: covering the selection, one long list, no keys, the mixed glyph column.</li>
<li>Gives up: labels at rest for the marks (icons need learning; the tooltips teach); a second press for the list kinds.</li></ul></div>
<div class="cost"><ul><li><b>About 4 h.</b> <code>extensions/selection-menu.ts</code> (a bar mode on <code>ui/context-menu.ts</code>'s keyboard model, placed above the selection's rect, the list kinds as its submenu). Tests: the bar's rect does not intersect the selection's; ←/→ and Escape; every act reachable by key; C3/H1's nested-list conversions still offered.</li></ul></div>
<h4>The block menu A: the system list, beside the block</h4>
<div class="why"><ul>
<li>Opened by a press on the block's handle (drawn pressed), beside it in the gutter's side, not over the block. Three “Turn into …” rows with submenus replace nine conversion rows; Comment with its key; Fold; Copy link to block; Delete block last, in the danger ink with its key. Nothing is chosen before a key is pressed (the focus ring marks the first row when opened by key). 28px rows: 9 rows, about 270px against 421.</li>
<li>Gives up: one-press conversion to a list kind (two presses now).</li></ul></div>
<div class="cost"><ul><li><b>About 2.5 h.</b> <code>extensions/block-actions.ts</code> (the entries regrouped, submenus from <code>ui/context-menu.ts</code>, Delete's class), styles. Tests: the menu's rect does not cover its block's text; Delete has the danger colour and is last; no row is active on a pointer open.</li></ul></div>
</div>`,
            },
            {
                id: 'p-dialogs',
                title: '4.11 Dialogs: the palette, a confirmation, sharing',
                html: `${h.compare('palette', [['palette-a', 'A: names and what they say']], { conds: ['light-wide', 'dark-wide', 'light-narrow'] })}
<div class="grid g3">${h.figure('confirm-light-wide.png', '<b>now</b>: Delete chosen')}${h.figure('mock-confirm-a-light-wide.png', '<b>A</b>: the act in red, Keep first')}${h.figure('mock-confirm-a-dark-wide.png', 'A, dark')}</div>
<div class="grid g3">${h.figure('share-light-wide.png', '<b>now</b>: sharing')}${h.figure('mock-share-a-light-wide.png', '<b>A</b>: the rows of the system, one button')}${h.figure('mock-share-a-dark-wide.png', 'A, dark')}</div>
<div class="proposal">
<h4>The palette A</h4>
<div class="why"><ul>
<li>Results are notes, by name: the name in 600, its folder as meta, and the line that matched in the note's face with the match in bold, Markdown's syntax left out. Comment documents are not results. A note that does not exist yet but is linked to is offered (“not written · Enter makes it”). “6 more notes mention …” as a quiet row. Commands after a hairline (as today), each with its glyph: no label. The chosen row in the strong accent (5.16:1). The list as tall as it needs, up to 60% of the window.</li>
<li>Answers: paths, Markdown, comment documents, mono, the short list, the failing contrast.</li>
<li>Gives up: the path at a glance for files of the same name (the folder is meta).</li></ul></div>
<div class="cost"><ul><li><b>About 4 h</b>, most of it in codeblock's toolbar (<code>ToolbarCore</code>'s result rows are shared with code windows' search: the editor's palette opts in to two-line rows), the match line rendered without syntax, comment documents filtered. Tests: no result under <code>comments/</code>; no <code>#</code> in a result's line; the list's height; the chosen row's contrast.</li></ul></div>
<h4>A confirmation A</h4>
<div class="why"><ul><li>Asked in the same list, as today (the README's design: no modal), but the question is a sentence naming the note and what links to it; “Keep it” first and focused (Esc); the act last, in the danger ink, by Ctrl Enter or its row. Gives up: deleting by a bare Enter. <b>About 1.5 h</b> (<code>askInList</code>'s order and the danger class in codeblock, the sentence in the editor). Tests: Enter alone does not delete; the act's colour; the count of links.</li></ul></div>
<h4>Sharing A</h4>
<div class="why"><ul><li>The title names the note; the options are radio rows with a line saying what each covers (counts from the link graph); the keyboard's place is the ring, the choice the radio, never the same mark; one primary button, Make the link, and Cancel. Gives up: nothing. <b>About 2 h</b> (<code>live/share-dialog.ts</code> markup and styles). Tests: the radios' roles and arrow keys (as today), the ring and the choice drawn differently, the counts. Not in eznote until sharing is.</li></ul></div>
</div>`,
            },
        ],
    },
    {
        id: 'later',
        title: '5. What to build first, and what is not here',
        html: `<h3>The three I would build first</h3>
<ol>
<li><b>The system's colours and rows</b> (section 1): the nine tokens, the contrast fixes, one row height, one current mark, one focus ring. About 2 h. Every pane gets better at once, it fixes the AA failures (white on the accent, the accent as text, the muted grey), and every later proposal is cheaper on top of it.</li>
<li><b>Pane bar A</b> (2.1): names, not paths. About 2–3 h. The tab strip is the first thing seen and the most broken by use: with a few tabs open its names are unreadable today.</li>
<li><b>The outline A with its current-section fix, and the tree A</b> (2.3, 2.2): about 4 h and 2 h, drawn together as they build without the switcher. The rail is beside every note; one face, one row, a mark that is right, and the internal folder gone.</li>
</ol>
<p>Then the rail switcher with links A, history A, comments A, the palette A and the confirmation; settings and the overview are the largest and the most new.</p>
<h3>Not here</h3>
<ul>
<li>The AI panel: not in eznote and not in the demo without a model; described, not shot or drawn.</li>
<li>WebKitGTK: every shot is Chromium's. eznote's engine draws fonts and focus rings a little differently; the measurements would move by a pixel or so.</li>
<li>Touch and right-to-left layouts: not shot, not drawn.</li>
<li>A failed note load: not provoked (a missing path through the workspace's API was ignored without a word, which is not a person's way there); the broken settings file is the error state shot.</li>
<li>Second alternatives for settings, the overview, the doodle, the two menus and the dialogs: one each, with the reason in each section.</li>
</ul>`,
    },
]

// ------------------------------------------------------------------------------
// The top of the page: the answer first (finding 6)
// ------------------------------------------------------------------------------

/** What each proposal would cost, and the risk in it (finding 12). The
 *  first column says whether it is in the set I would build. */
export const COSTS = [
    // [build, item, hours, risk]
    ['first', 'The system: the sheet (2 h) and what 0.5 shows it needs in code: the menus\' hover class (1), the rail\'s surface and the + and fold placed (1), codeblock\'s palette rows (1.5), the title heading and the outline\'s and links\' one Tab stop (1.5), the comments\' room (1) (1)', 8, 'codeblock\'s rows and colours are shared with code windows; every pane\'s tests see new computed colours; the column\'s balance is m5\'s'],
    ['first', 'Pane bar A: names, not paths, and its narrow fold (2.1)', 4, 'the tab strip is shared with code fences (they must keep paths and mono); C6\'s width stages and their tests'],
    ['first', 'Outline A: the chrome list, the current-section fix, the keys (2.3)', 4, 'the scroll source: a workspace pane\'s body, not the window, with a sticky rail; the m5 column rule re-tested'],
    ['first', 'Tree A: the dense list, the vault\'s own folders hidden (2.2)', 2, 'hiding comments/ needs the vault to say which folders are its own (a setting to show them)'],
    ['then', 'Shipping Inter (1)', 0.5, 'none: a font file and an import'],
    ['then', 'The rail switcher (1)', 3, 'keys that today stack a panel now choose one; nav-layout and rail tests'],
    ['other', 'Links A beside the note, with sentences (2.4)', 4, 'the sentence is read from each linking file, or kept in the link index'],
    ['then', 'Comments A: quieter cards, the list\'s keys (2.5, 0.6)', 6.5, 'comment-margin.ts\'s layout (cards level with their words, an orphan last, under 600px in the flow) and its layout tests all move'],
    ['then', 'History A: rows, the banner (2.6)', 6, 'summaries without Markdown\'s syntax: the diff is of source text'],
    ['then', 'Settings A: a pane of its own (2.7)', 6, 'descriptions for each setting may not exist in the schema yet'],
    ['then', 'The overview A: a new tab shows the vault (2.8)', 4, 'recent notes need a modified time per note from the vault'],
    ['then', 'Doodle A (2.9)', 2.5, 'the fence\'s chrome is the code window\'s; a doodle must opt out of it without losing its file'],
    ['then', 'Selection menu A: the bar (2.10, 0.6)', 5, 'placement against long, multi-line and near-edge selections; the submenu beside the selection'],
    ['then', 'Block menu A and the shared menu\'s hover and submenus (2.10, 0.6)', 3, 'ui/context-menu.ts is every menu\'s: the hover class and no focus on pointing change them all'],
    ['then', 'Palette A (2.11)', 4, 'codeblock\'s result rows are shared with code windows\' search'],
    ['then', 'Confirmation A (2.11)', 1.5, 'askInList is codeblock\'s; its order changes for code windows too'],
    ['then', 'Sharing A (2.11)', 2, 'not in eznote until sharing is'],
    ['other', 'Pane bar B (2.1)', 6, 'changes how the workspace is used (no visible tabs, no drag)'],
    ['other', 'Tree B (2.2)', 4, 'an excerpt and a time per note from the index'],
    ['other', 'Outline B (2.3)', 4, 'hover-revealed; touch'],
    ['then', 'Links B: the summary as a control (2.4, 0.6)', 4.5, 'the sentence of each backlink from the link index; comment documents filtered'],
    ['other', 'Comments B (2.5)', 6, 'a second mode of the margin'],
    ['other', 'History B (2.6)', 6, 'crowding on a busy day'],
]
const sum = (rows) => rows.reduce((a, r) => a + r[2], 0)

export const intro = () => {
    const first = COSTS.filter((r) => r[0] === 'first')
    const mine = COSTS.filter((r) => r[0] !== 'other')
    return `
<h1>eznote's panes: what is wrong, and what to do instead</h1>
<p class="lede">Mission 9, item P: proposals only; nothing here changes shipped code. <b>One question for you first:</b> your list names “the overview”, and no pane in the editor or eznote has that name. I read it as <i>the vault seen whole</i> (what a new tab, browsing at <code>/</code> and an empty vault show) and proposed for that in 2.8; if you meant something else, say what, and that section is redone.</p>
<p class="lede"><b>If you say “build it”:</b> <a href="build-brief.md" target="_blank" rel="noopener">build-brief.md</a> turns the picks into items in order, each with its files, the rules a test can measure, the tests to write first in which suite, what must not regress, the shots, the hours (18 for the first three) and the questions that block it.</p>
<p class="lede"><b>Third round</b> (<a href="#r3-protos">0.6</a>): comments A, links B and the two menus as working prototypes, each walked by script with its log on the page; the menus show the pointer's row and the keyboard's told apart, with the code that needs. <b>Second round</b> (<a href="#round2">section 0</a>): pick 1 written as one style sheet and shot <b>in the real app</b> beside today's, and measured: rows 28px in the outline, the tree, the links and both menus (not yet in history, the palette or the tabs), every pane's text AA in both themes, a ring on every key of the walk; of the eight “done when” checks it passes three and part of two, and the rest need the code listed in 0.5; the system as a spec a builder can build from, with real renders of each state; and pane bar A, the rail and history A as <b>working prototypes</b>, walked by the keys. The first round follows below it.</p>
<div class="answer"><h2 style="margin-top:0;border:0;padding:0">What I would build first</h2>
<ol>
<li><b>The system's colours and rows</b> (section 1), <b>${first[0][2]} h</b>. White on the accent fails AA (3.36:1 light, 2.87:1 dark), so do the accent as text (3.36:1) and the muted grey (3.95:1). One row height, one current mark, one focus ring for every pane, and every later proposal is cheaper on top of it.</li>
<li><b>Pane bar A: names, not paths</b> (2.1), <b>${first[1][2]} h</b>. Today a tab shows its folder first, so with two panes every tab reads “gard…”; at 700px A folds the other tabs into a count.</li>
<li><b>The rail: outline A over tree A</b> (2.3, 2.2), <b>${first[2][2]} + ${first[3][2]} h</b>, drawn as it builds without the switcher. One face, one row height, a current mark that is right (today's is wrong in eznote's layout), the internal <code>comments/</code> folder gone.</li>
</ol>
<p><b>Together about ${sum(first)} h</b> of builder time as missions 6 to 8 went; everything I would build (the A's, the switcher, Inter) about <b>${sum(mine)} h</b>; every alternative on the page about <b>${sum(COSTS)} h</b>. The table with a risk per item is <a href="#costs">section 4</a>; the reader's thirteen findings and what changed are <a href="#findings">section 5</a>; how the shots and mock-ups were made is <a href="#how">section 7</a>.</p></div>
`
}


// ------------------------------------------------------------------------------
// The second round (the operator's word): the system in the real app, the
// spec, three panes as prototypes
// ------------------------------------------------------------------------------

export const NEEDS_CODE = [
    ['Leaving out only the note\'s title heading', '<code>extensions/sidebar.ts</code>: skip the first heading when it is the note\'s title (the tab names it). CSS cannot tell the title from another H1: the first override hid every H1 (a note with “Part one / Part two” lost both); removed'],
    ['A note\'s name without “.md” in the tree', '<code>extensions/file-tree.ts</code>: the row\'s name from the base name less the extension for notes (the path stays in <code>data-path</code> and the title)'],
    ['Comment documents out of the links panel and the palette', '<code>extensions/links-panel.ts</code> (skip backlinks whose source is under the vault\'s comments folder) and the palette\'s search source (<code>commands/palette.ts</code> or the vault\'s search): the same filter'],
    ['The outline\'s current section from the pane\'s scroll', '<code>extensions/sidebar.ts</code>: observe the nearest scrolling ancestor (the workspace\'s <code>.ezco-mde-pane-body</code>), not the window; mark the last heading above a reading line'],
    ['Tabs named by the note, not the path', '<code>workspace/tabs.ts</code> (the label) and codeblock\'s <code>panels/tab-strip.ts</code> (the pane head opts in to the chrome\'s face; code fences keep paths and mono)'],
    ['History\'s words without Markdown\'s syntax; rows grouped by day', '<code>extensions/history-panel.ts</code> (the passage from the rendered text; the day on a day\'s first row)'],
    ['Hover and the keyboard\'s place told apart in menus', '<code>ui/context-menu.ts</code>: a hover class on pointing, the focus moved only by keys. Tried in CSS (<code>:focus</code> against <code>:focus-visible</code>): Chromium keeps a pointed-at row <code>:focus-visible</code>, so it does not hold (0.3\'s render)'],
    ['The tree\'s “+” and the rail\'s fold off the rows', '<code>styles.ts</code> (<code>.ezco-mde-files-add</code>, <code>.ezco-mde-rail-toggle</code>): their places are fixed against the old row height'],
    ['One Tab stop for the outline and the links', '<code>extensions/sidebar.ts</code> and <code>links-panel.ts</code>: a roving tabindex and the arrows (check 4)'],
    ['The comments\' room no longer moving the note', '<code>extensions/comment-margin.ts</code> and the row\'s balance in <code>styles.ts</code> (check 7)'],
    ['The rail\'s surface over the pane\'s whole height', 'approximated here with <code>min-height: var(--ezco-mde-rail-height)</code> and a clipped shadow to the window\'s edge; exactly: a pane-level background in <code>styles.ts</code> behind the rail\'s column'],
    ['The palette\'s and settings\' rows (mono, 22px)', 'codeblock\'s <code>ToolbarCore</code> styles (<code>--cm-font-family</code> on result rows): the editor\'s palette opts in to the chrome\'s face and the row height'],
    ['The tree\'s vault folders hidden', 'hidden here by CSS (<code>[data-path="comments"]</code>), but the tree\'s keys still count the hidden rows (Home landed on the row after it): the filter belongs in <code>file-tree.ts</code>, before the rows are made'],
    ['The comment card\'s byline, fold and reactions', '<code>extensions/comment-margin.ts</code> markup (comments A); the override leaves the cards as they are'],
]

export const round2 = (h) => ({
    id: 'round2',
    title: '0. Second round: the system in the real app, and three panes as prototypes',
    html: `<p>The operator asked for the strongest proposals at higher fidelity. First, pick 1 (the system's colours, one row, the current mark, the focus ring) written as <b>one style sheet</b>, <code>system/override.css</code>, injected into the <b>real demo</b> by the capture script (<code>page.addStyleTag</code>; no product file touched) and shot beside today's same panes, with what it changes measured in the DOM. Then the spec a builder can build from, and three panes as working prototypes.</p>`,
    children: [
        {
            id: 'r2-real',
            title: '0.1 The override in the real app',
            html: `<p>The same vault, the same scenes and the same scripts as section 2's shots; the only difference is the injected sheet. Today's on the left. Run: <code>DESIGNS_OVERRIDE=../system/override.css DESIGNS_PREFIX=sys- node capture.mjs &lt;scenes&gt;</code>.</p>
<h4>The outline</h4>${h.sysCompare('outline')}<p class="status"><b>Better</b>: one face, 28px rows, AA, a quiet current mark. Still wrong: the mark is not the section in view (code), and H4 to H6 share the third step (a dot says deeper).</p>
<h4>The file tree</h4>${h.sysCompare('files')}<p class="status"><b>Better</b>: ink names, 28px, no note glyphs, no <code>comments/</code>. New problem: the tree's “+” and the rail's fold chevron now sit over its first rows, which moved up (their places are in <code>styles.ts</code>: code).</p>
<h4>Links and backlinks</h4>${h.sysCompare('links')}<p class="status"><b>Better than the first override</b>, which had taken the links' colour away (they read as disabled): now the accent as text at 5.16:1, a link to make dotted. Still listed: the comment documents and “line 4” (code).</p>
<h4>Comments</h4>${h.sysCompare('comments')}<p class="status"><b>Unchanged</b> except the focus ring: the cards are comments A's work, all code.</p>
<h4>History, an entry shown</h4>${h.sysCompare('history-shown')}<p class="status"><b>Different, not better yet</b>: rows instead of cards, the current mark on the shown one; still five “You” bylines and raw “##” in the words (code).</p>
<h4>The selection menu</h4>${h.sysCompare('selection-menu')}<p class="status"><b>Better contrast, same layout</b>: 28px rows, the chosen row 5.16:1. A pointed-at row still looks like the keyboard's (code). Still over the selection, still thirteen rows (selection A is code).</p>
<h4>The block menu</h4>${h.sysCompare('block-menu')}<p class="status"><b>Better contrast, same layout.</b></p>
<h4>The palette</h4>${h.sysCompare('palette')}<p class="status"><b>Better contrast only</b>: the chosen row is 5.16:1 now; the rows are still codeblock's mono at 22px (code).</p>`,
        },
        {
            id: 'r2-measured',
            title: '0.2 Measured: what the override claims, read from the DOM',
            html: `<p>Each pane's rows (their label's box and computed style), light and dark at 1440, today against the override. Contrast is the worst row's text against what it is drawn on (its own fill if it has one), WCAG 2; 4.5 is AA for this size. The focus ring is checked by the keyboard walk below (a script's <code>focus()</code> does not set <code>:focus-visible</code>, keys do).</p>
${h.sysTable([['Outline', 'outline'], ['File tree', 'files'], ['Links', 'links'], ['History (entry shown)', 'history-shown'], ['Selection menu', 'selection-menu'], ['Block menu', 'block-menu'], ['Palette', 'palette'], ['Tab strip (8 tabs)', 'tabs8']])}
<h4>The eight “done when” checks (0.3), with the override</h4>
<table class="measure"><thead><tr><th>check</th><th>with the override</th><th>what fails, and why</th></tr></thead><tbody>
<tr><td>1. every row 28px</td><td class="bad">in part</td><td>outline, tree, links, both menus: 28. History's entries 51 to 128px (rows of several lines, in history-panel.ts), the palette 22/38 (codeblock), the tabs 28/31: code.</td></tr>
<tr><td>2. every text 4.5:1</td><td class="ok">passes</td><td>both themes, the palette's and menus' chosen rows included (the table above).</td></tr>
<tr><td>3. the current bar 3:1 on its tint; current unlike hover</td><td class="ok">passes</td><td>4.43:1 light, 3.72:1 dark.</td></tr>
<tr><td>4. each pane one Tab stop, arrows inside</td><td class="bad">fails</td><td>the tree passes; the outline is a stop a heading and ↓ does not move; the links take nine stops (sidebar.ts, links-panel.ts: code).</td></tr>
<tr><td>5. no heading</td><td class="ok">passes</td><td>(today too).</td></tr>
<tr><td>6. no row in the note's face or mono</td><td class="bad">in part</td><td>the outline is now the chrome's face; the palette and the tabs are still mono (codeblock: code).</td></tr>
<tr><td>7. the note's first line keeps its place</td><td class="bad">fails</td><td>352px today and with the override (the first override gave the rail 4px of padding and moved it to 356px: removed), 292px when the comments open: the comments' room moves the column (comment-margin.ts and the row's balance in styles.ts: code).</td></tr>
<tr><td>8. an empty pane says so</td><td class="bad">fails</td><td>the comments panel does not open on a note without comments, history invents “Created the note” (code).</td></tr>
</tbody></table>
<h4>The keyboard walked with the override: does what has the focus draw a ring?</h4>
<p class="status">A ring is a 2px box-shadow, inset or outside (the first test counted inset rings only, and wrongly marked the comment cards' buttons “no ring”; re-run).</p>
${h.sysKeys()}`,
        },
        {
            id: 'r2-spec',
            title: '0.3 The system as a spec',
            html: `<p>What a builder builds pick 1 from. Every value is in <code>system/override.css</code>, which is this spec as CSS; every picture in this section is a render of the real demo with that sheet injected (<code>capture/states.mjs</code>), not a mock-up.</p>
<h3>Tokens</h3>
<p>New, and the existing ones whose values change. Ratios computed (WCAG 2; text 4.5, a ring or bar 3).</p>
${h.tokenTable([
    ['--ezco-mde-ink-muted (new)', '#6b6b70', '#a1a1aa', 'secondary text; also the new value of <code>--ezco-mde-context-menu-item-color-muted</code>, which was a 50% alpha (3.95:1)', [['on the note', '#6b6b70', '#ffffff', '#a1a1aa', '#1e1e1e', 4.5], ['on the rail', '#6b6b70', '#f4f4f6', '#a1a1aa', '#29292d', 4.5], ['on a current row', '#6b6b70', '#e3effc', '#a1a1aa', '#1f3347', 4.5]]],
    ['--ezco-mde-accent-ink (new); --ezco-mde-link-color (changed in light)', '#1a6fbf', '#54a8f2', 'the accent as text', [['on the note', '#1a6fbf', '#ffffff', '#54a8f2', '#1e1e1e', 4.5]]],
    ['--ezco-mde-accent-strong (new); menus\' and the palette\'s chosen row', '#1a6fbf', '#1d6fd0', 'a fill under white text', [['white on it', '#ffffff', '#1a6fbf', '#ffffff', '#1d6fd0', 4.5]]],
    ['--ezco-mde-row-current-bg (new)', '#e3effc', '#24405e', '“you are here”; dark was #1f3347, 1.12:1 against the rail, now 1.36:1', [['ink on it', '#1d1d1f', '#e3effc', '#e4e4e7', '#24405e', 4.5]]],
    ['--ezco-mde-row-current-bar (new)', '#1a6fbf', '#3b9eef', 'the current mark\'s 3px bar', [['on the tint', '#1a6fbf', '#e3effc', '#3b9eef', '#24405e', 3], ['on the rail', '#1a6fbf', '#f4f4f6', '#3b9eef', '#29292d', 3]]],
    ['--ezco-mde-rail-bg (new)', '#f4f4f6', '#29292d', 'the start side\'s surface', [['ink on it', '#1d1d1f', '#f4f4f6', '#e4e4e7', '#29292d', 4.5]]],
    ['--ezco-mde-focus-color, --ezco-mde-focus-ring (new)', '#1a6fbf', '#3b9eef', 'the one focus ring, 2px, in a colour that passes 3:1 on the note, the rail and the current tint (the accent was 2.89:1 on the tint)', [['on the note', '#1a6fbf', '#ffffff', '#3b9eef', '#1e1e1e', 3], ['on the rail', '#1a6fbf', '#f4f4f6', '#3b9eef', '#29292d', 3], ['on the current tint', '#1a6fbf', '#e3effc', '#3b9eef', '#24405e', 3]]],
    ['--ezco-mde-row-height, -row-line (new); -row-pad-y, -row-pad-x (changed)', '28, 18; 5, 8 px', 'same', 'one row: 5 + 18 + 5 (pad-y was 7, pad-x 10)', []],
    ['--ezco-mde-motion (new)', '120ms ease-out', 'same', 'the one transition (hover and current fills)', []],
])}
<h3>The row's anatomy</h3>
<div class="pair"><div>${h.figure('state-current-light.png', 'the open note in the tree, real, 1×')}${h.figure('state-focus-light.png', 'the next row with the keyboard on it')}</div>
<table class="measure"><tbody>${(() => { const a = h.anatomy; return a ? [['height', `${a.height}px`], ['padding top / bottom', `${a.padTop} / ${a.padBottom}`], ['line height, type', `${a.lineHeight}, ${a.fontSize} the chrome's face`], ['padding end', a.padEnd], ['padding start', `${a.padStart} (8 + 16 a level)`], ['icon column', `${a.iconWidth}px wide, at ${Math.round(a.iconLeft)}px`], ['gap icon → name', a.gap + ' (the tree\'s own; menus 10px: one value, 8px, is the spec)'], ['name starts at', `${Math.round(a.nameLeft)}px`], ['corner', a.radius], ['current bar', '3px, inset, at the row\'s start'], ['focus ring', '2px, inset, the accent']].map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('') : '<tr><td>not measured</td></tr>' })()}</tbody></table></div>
<h3>The states</h3>
<table class="measure"><thead><tr><th>state</th><th>light</th><th>dark</th><th>the rule</th></tr></thead><tbody>
${[['rest', 'ink (or the muted ink for secondary rows), no fill'], ['hover', 'the faint fill (<code>--ezco-mde-context-menu-item-bg-hover</code>), 120ms; never a bar'], ['current', 'the tint and the 3px bar; ink unchanged; outranks hover'], ['currentfocus', 'current with the keyboard on it: the tint stays, the ring on it (4.43:1 light, 3.72:1 dark on the tint)'], ['selected (a menu\'s row the keys are on: Enter acts on it)', 'the strong accent under white'], ['menuhover (a menu\'s row pointed at)', '<b>should be</b> the faint fill, as hover everywhere, not the keyboard\'s row. <span class="bad">Not reached by CSS:</span> the menu moves the focus to the row under the pointer and Chromium keeps it <code>:focus-visible</code>, so the render takes the strong fill. Code (0.5)'], ['focus (by a key)', 'the 2px ring alone, inside the row'], ['disabled', 'faded to 40%, no hover, the default cursor: unlike a secondary row, which is the muted ink at full strength (WCAG excepts an inactive control from the contrast rule)']].map(([st, rule]) => `<tr><th>${st}</th><td>${h.figure(`state-${st.split(' ')[0]}-light.png`, st)}</td><td>${h.figure(`state-${st.split(' ')[0]}-dark.png`, st)}</td><td>${rule}</td></tr>`).join('')}
</tbody></table>
<p class="status">The sheet tries to tell a pointed-at menu row from the keyboard's by <code>:focus</code> against <code>:focus-visible</code>; the render above shows it does not hold (a menu opened by the pointer, a row pointed at: still the strong fill). Only a hover class in <code>ui/context-menu.ts</code> separates them (0.5). Selected and disabled are rows of the real block menu; disabled was set on one by the script (no row is disabled in this note), and drawn by the sheet.</p>
<h3>Empty and error states</h3>
<p>One muted sentence where the first row would be: what would appear and how to make it. An error: one line in ink after a 2px danger rule, what failed in the reader's words, the one act that helps. The sentences are section 1's table; drawn in the prototypes:</p>
<div class="grid g3">${h.pic('proto-rail-empty-light-wide.png', 'the rail: an empty vault, no headings')}${h.pic('proto-history-empty-light-wide.png', 'history: no saved versions')}${h.figure('mock-settings-error-a-light-wide.png', 'an error (settings A, a mock-up)')}</div>
<h3>What a pane must not do</h3>
<ul>
<li>Draw a heading (C4); a control that chooses or filters may name its choices.</li>
<li>Use the note's face for its own words, or mono for anything but code.</li>
<li>Fill a row with the accent to say “here”; white on the accent (3.36:1) is for nothing.</li>
<li>Show hover and focus the same way, or focus without a ring.</li>
<li>Draw a row of another height than 28px (24px in a list that says it is dense).</li>
<li>Colour a glyph by file type, or show a glyph on every row.</li>
<li>Move the note's column when it opens, closes or fills.</li>
<li>Show nothing when asked for and empty; invent an entry (today's empty history shows “Created the note”, stamped with the time it was opened; a real first version is named for what it saved).</li>
<li>Be more than one Tab stop (a list is one stop; the arrows move inside it).</li>
</ul>
<h3>How to tell it is done (each could be a test)</h3>
<ol>
<li>Every row in the outline, the tree, the links, history and every menu is 28px tall (bounding box, both themes).</li>
<li>Every text colour in those panes is 4.5:1 or more on what it is drawn on (computed, alpha laid over), both themes; the palette's and menus' chosen rows included.</li>
<li>The current row's bar is 3:1 or more on its tint, and the current row's background differs from the hover fill.</li>
<li>Pressing Tab from the note reaches each pane in one stop; ↑/↓ then move inside it; the focused row's computed box-shadow holds the 2px ring.</li>
<li>No pane contains a heading element or a role="heading".</li>
<li>No row's font family is the note's or the mono face (code windows excepted).</li>
<li>With each pane opened and closed, the note's first line keeps its left edge (±0.5px).</li>
<li>Each pane, asked for on an empty note or vault, shows one line of text.</li>
</ol>
<p>The capture's <code>measure.mjs</code> (rows, computed style, <code>contrast()</code>) and its keyboard walk are the core of 1, 2, 3 and 4.</p>`,
        },
        {
            id: 'r2-protos',
            title: '0.4 Three panes as working prototypes',
            html: `<p>Each is one HTML file with a little script, on the app's tokens and the system (<code>prototypes/make.mjs</code> writes them; open <code>prototypes/panebar.html</code>, <code>rail.html</code>, <code>history.html</code> from the repository, with <code>?dark</code> or <code>?empty</code>). Hover and focus are real (<code>:hover</code>, <code>:focus-visible</code>), the keys are the proposal's, and <code>capture/proto.mjs</code> drives them as a person would and shoots each state; the tables below are its walks, read from the DOM after each key.</p>
<p><b>Open them:</b> ${['panebar', 'rail', 'history'].map((n) => `<b>${n === 'panebar' ? 'pane bar A' : n === 'rail' ? 'the rail' : 'history A'}</b> <a href="prototypes/${n}.html" target="_blank" rel="noopener">light</a> · <a href="prototypes/${n}.html?dark" target="_blank" rel="noopener">dark</a> · <a href="prototypes/${n}.html?empty" target="_blank" rel="noopener">empty</a>`).join(' &nbsp;|&nbsp; ')}. They sit beside this page (<code>prototypes/</code>, with <code>mockups/</code> and <code>fonts/</code> they load); <code>capture/check-handoff.mjs</code> opens each from the hand-off's file URL and finds no failed request. Narrow the window to see their narrow layouts.</p>
<p><b>Which three.</b> Pick 2 (pane bar A) and pick 3 (the rail: outline A over tree A), and <b>history A</b>: of the other panes its critique was the strongest, every point met on first use (five identical “You” cards, raw Markdown quoted, two time formats, no frame for the version shown, a false “Created the note” when empty), and its proposal is the one with a keyboard flow worth proving (list, show, act, back).</p>

<h3>Pane bar A</h3>
<div class="grid g2">${h.pic('proto-panebar-light-wide.png', 'two panes at 1440, light')}${h.pic('proto-panebar-dark-wide.png', 'dark')}</div>
<div class="grid g4 small">${h.figure('proto-panebar-light-narrow.png', '700: folded, light')}${h.figure('proto-panebar-dark-narrow.png', '700, dark')}${h.figure('proto-panebar-hover.png', 'a tab hovered: its × appears')}${h.pic('proto-panebar-empty-light-wide.png', 'empty: no tab open')}</div>
<h4>In motion: the window narrowed, the focus moved</h4>
${h.frames(['proto-panebar-motion-1440.png', 'proto-panebar-motion-1200.png', 'proto-panebar-motion-1000.png', 'proto-panebar-motion-860.png'], ['1440', '1200: names shrink to their floor', '1000: the left pane folds', '860'])}
${h.frames(['proto-panebar-motion-700.png', 'proto-panebar-motion-2-focus.png', 'proto-panebar-fold-2.png', 'proto-panebar-fold-5.png'], ['700: both folded', 'a press in the second pane: the focus line moves', 'its count opened by the keys', 'a tab chosen from it'])}
${h.frames(['proto-panebar-light-phone.png', 'proto-panebar-dark-phone.png', 'proto-panebar-many.png'], ['480, light', '480, dark', '46 tabs: the list scrolls'])}
<div class="cols" style="grid-template-columns:1fr 1fr"><div><h4>The keys, from the window's start</h4>${h.walkTable('panebar')}</div><div><h4>At 700: the count by the keys</h4>${h.walkTable('panebar-fold')}</div></div>
<div class="why"><h4>What the prototype showed</h4><ul>
<li>The fold must come before the names go: at C6's four characters six tabs read “I…”, “A…”. The floor is eight characters of a name (a tab's minimum width is set from it, so a tab cannot shrink past it); when the tabs at their floors do not fit, the pane folds. At 1440 a pane of six tabs in 720px folds, and the frames show it.</li>
<li>Two notes of one name show the shortest end of their folders that tells them apart (<i>2025 / Plan</i>, <i>2026 / Plan</i> for <code>journal/2025</code> and <code>journal/2026</code>); the folder gives way before the name.</li>
<li>The second reader's breaks, fixed: a click on a tab keeps the focus on it; Tab and Shift+Tab go head, note, next head, pane by pane; “+” and “+ New tab” make a tab; Tab closes the count's list; closing a pane's last tab puts the focus in its note; forty-six tabs (<code>?many</code>) give a list 540px tall that scrolls; at 480 the folded shown tab ends in an ellipsis beside its count.</li>
<li>The strip as one Tab stop with ←/→, Enter, Delete and Escape back to the note works; the count is a second stop only while folded.</li>
</ul></div>

<h3>The rail: outline A over tree A, no switcher</h3>
<div class="grid g2">${h.pic('proto-rail-light-wide.png', 'light, 1440: 42 files, a long name, two levels open')}${h.pic('proto-rail-dark-wide.png', 'dark')}</div>
<div class="grid g4 small">${h.figure('proto-rail-light-narrow.png', '700: the tree alone (the outline goes under 720px)')}${h.figure('proto-rail-dark-narrow.png', '700, dark')}${h.figure('proto-rail-hover.png', 'a row hovered: the fill, under the current mark')}${h.pic('proto-rail-empty-light-wide.png', 'empty: an empty vault, a note with no headings')}</div>
${h.frames(['proto-rail-light-phone.png', 'proto-rail-dark-phone.png', 'proto-rail-type-02.png'], ['480: the tree over the note', '480, dark', 'type-ahead: “wr”'])}
<h4>The keys</h4>${h.walkTable('rail')}
<p class="status">${h.pw['rail-count'] ? `Rows drawn ${h.pw['rail-count'].tree} of ${h.pw['rail-count'].files} paths (folders closed hide the rest); a long name ends in an ellipsis: ${h.pw['rail-count'].long ? 'yes' : 'no'}.` : ''}</p>
<div class="why"><h4>What the prototype showed</h4><ul>
<li>Two lists in one rail need one Tab stop each and nothing more: Tab from the outline lands on the tree's open note, so the thirty stops of today's walk become two.</li>
<li>← on a file goes to its folder, ← again closes it, → opens it: the tree pattern, which today's tree lacks (← did nothing).</li>
<li>Enter in the outline makes that heading the section in view: the mark is the reader's place, so it must follow the scroll too (the code in 0.5).</li>
<li>The second reader's breaks, fixed: a click on an outline row keeps the focus; the outline is the shown note's (another note opened, it lists that note's title); type-ahead in the tree (“wr” finds <i>writing</i>); the outline and the tree scroll apart, so End in one leaves the other; one row height, 28px, in both; the outline goes under 720px as the app's rule says, the tree stays; under 600px the tree lies over the note's start with a shadow rather than leave the note 204px; a long name is shown whole while the keyboard is on it.</li>
</ul></div>

<h3>History A</h3>
<div class="grid g2">${h.pic('proto-history-light-wide.png', 'light, 1440')}${h.pic('proto-history-dark-wide.png', 'dark')}</div>
<div class="grid g4 small">${h.figure('proto-history-light-narrow.png', '700, light')}${h.figure('proto-history-dark-narrow.png', '700, dark')}${h.figure('proto-history-hover.png', 'a row hovered')}${h.pic('proto-history-empty-light-wide.png', 'empty: no saved versions')}</div>
${h.frames(['proto-history-light-phone.png', 'proto-history-dark-phone.png'], ['480: the list under the note', '480, dark'])}
<h4>The keys: the list, an entry shown, its acts, back</h4>${h.walkTable('history')}
${h.frames(['proto-history-key-03.png', 'proto-history-key-04.png', 'proto-history-key-05.png', 'proto-history-key-07.png'], ['↓: the next entry', 'Enter: shown, the banner over the note', 'Tab: Undo this change', 'Escape: the note back'])}
<div class="why"><h4>What the prototype showed</h4><ul>
<li>The banner's acts are reached by Tab from the shown entry and Escape from them puts the entry away: one flow, no mouse.</li>
<li>Two lines of the words are enough to tell entries apart; the clamp must cut at a word.</li>
<li>Restore and Undo need a sentence after them in the list (“Restored the text of 14:35: a new version (Ctrl Z takes it back)”), as today's panel says; pressed twice it is one line, replaced.</li>
<li>The second reader's breaks, fixed: with an entry shown, ↑/↓ show the next one, so the banner always names the row the ring is on; every banner names its day; under 600px the list stands under the note instead of over its text; the first entry is “First saved: 5 headings, 64 words”, not an invented “Created the note”.</li>
<li><b>Is history among the first things to build?</b> No: it comes after the first three (section 4: 6 h, its risk the summaries without Markdown's syntax). It was prototyped third because its critique was the strongest of the rest, not because it comes third.</li>
</ul></div>`,
        },
        {
            id: 'r3-protos',
            title: '0.6 Three more panes as working prototypes (the third round)',
            html: `<p>To the second reader's standard: each walked by script before it was called done (<code>capture/proto2.mjs</code>), the walk's whole log below, the focus never left on the body; opened from the hand-off's file URL by <code>check-handoff.mjs</code> with no failed request. Light and <code>?dark</code>, 1440, 700 and 480, <code>?empty</code>; links also <code>?many</code>.</p>

<h3>Comments A: quieter cards at their words</h3>
<p><b>Open:</b> <a href="prototypes/comments.html" target="_blank" rel="noopener">light</a> · <a href="prototypes/comments.html?dark" target="_blank" rel="noopener">dark</a> · <a href="prototypes/comments.html?empty" target="_blank" rel="noopener">empty</a>. A rather than B: B (a list of threads) changes where comments live; A fixes what is wrong with the cards where they are.</p>
<div class="grid g2">${h.pic('proto-comments-light-wide.png', 'light, 1440: five threads, one resolved, one whose words are gone (last)')}${h.pic('proto-comments-dark-wide.png', 'dark')}</div>
<div class="grid g4 small">${h.figure('proto-comments-light-narrow.png', '700')}${h.figure('proto-comments-dark-phone.png', '480: each card under its paragraph')}${h.pic('proto-comments-hover.png', 'a card hovered')}${h.pic('proto-comments-empty-light-wide.png', 'empty')}</div>
${h.frames(['proto-comments-key-04.png', 'proto-comments-key-08.png', 'proto-comments-key-17.png', 'proto-comments-key-26.png'], ['Enter: Marek\'s thread open', 'R: the reply field', 'the long thread, every reply shown', 'a click on a mark opens its thread'])}
${h.walkLog('comments')}
<div class="why"><h4>What it proves</h4><ul><li>One Tab stop for the comments; ↑/↓ between threads in the order they stand; Enter opens; R replies; Ctrl Enter sends; Tab goes through an open thread's controls (reactions, reply, Resolve); Escape goes out one level each time and ends in the note. A click on a mark in the note opens its thread and puts the keys there.</li>
<li>A resolved thread is told apart at rest (its own surface, “resolved”, its mark dotted); a comment whose words were taken out of the note goes last, with its old passage and a line saying so; a long thread shows its last two replies and “Show 4 earlier replies”; the empty state is one line. Under 600px a card stands under its paragraph.</li></ul>
<h4>What it does not</h4><ul><li>Writing a comment on a new selection (the composer), suggestions, the spotlight, live peers; a card's real height on a long body (here five short ones); a thread that has moved since its words were rewritten (only “gone”).</li></ul></div>
<div class="cost"><h4>Cost, by file (about 6.5 h)</h4><ul>
<li><code>extensions/comment-margin.ts</code>: the card's markup (byline, a fold button, reactions as buttons at rest, the quote only when the card has moved or its words are gone), the column's roving tabindex and keys, the orphan placed last, the cards in the flow under 600px: about 4 h.</li>
<li><code>extensions/comment-render.ts</code>: replies with “Show earlier replies”: 0.5 h. <code>extensions/comments.ts</code>: R and Ctrl Enter (the reply key, the send key) as settings: 0.5 h. <code>styles.ts</code>: 0.5 h.</li>
<li>Tests in <code>comment-margin.test.ts</code>: the walk above as a test (one stop, ↑/↓, Enter, R, Escape to the note), no overlap, the orphan last: 1 h.</li></ul></div>

<h3>Links B: one line under the note, a control that opens</h3>
<p><b>Open:</b> <a href="prototypes/links.html" target="_blank" rel="noopener">light</a> · <a href="prototypes/links.html?dark" target="_blank" rel="noopener">dark</a> · <a href="prototypes/links.html?empty" target="_blank" rel="noopener">none</a> · <a href="prototypes/links.html?many" target="_blank" rel="noopener">forty</a>. B rather than A here: pick 3 builds the rail without the switcher, so the links stay under the note, and B is how they are good there.</p>
<div class="grid g2">${h.pic('proto-links-key-04.png', 'open: backlinks with their sentences, this note\'s link to itself, two not written')}${h.pic('proto-links-many-key-04.png', 'forty: the list scrolls (450px)')}</div>
<div class="grid g4 small">${h.figure('proto-links-dark-narrow.png', '700, dark (closed)')}${h.figure('proto-links-light-phone.png', '480')}${h.pic('proto-links-hover.png', 'the summary hovered')}${h.pic('proto-links-empty-light-wide.png', 'none: one line, not a control')}</div>
${h.walkLog('links')}
${h.walkLog('links-many')}
<div class="why"><h4>What it proves</h4><ul><li>The summary is a button that says what it opens (“Linked from 5 notes · 2 links lead nowhere yet”); Enter or Space opens it, ↓ goes in, ↑ on the first row comes back, Escape goes back a level and then to the note. One Tab stop, as check 4 asks.</li>
<li>A link to a note not written is told apart from a link to a note that exists by a dashed ring, a dotted underline and “not written, Enter makes it”, in the link's colour (never faded like a disabled row); Enter makes the note and the row leaves the list. A note's link to itself is a row of its own, “this note, line 12”. Forty rows scroll in 450px; none is one sentence.</li></ul>
<h4>What it does not</h4><ul><li>Following a link into another note, renames, a backlink whose sentence is long or holds several links; whether the reader wants the list beside the note instead (links A).</li></ul></div>
<div class="cost"><h4>Cost, by file (about 4.5 h)</h4><ul>
<li><code>extensions/links-panel.ts</code>: the summary as a button with <code>aria-expanded</code>, the list as a listbox with a roving tabindex, the self-link row, the not-written rows and their Enter: 2 h.</li>
<li>The sentence of each backlink: <code>@joinezco/vault</code>'s link index keeps the line's text (or the panel reads it from the file): 1 h. Comment documents filtered by the vault's comments folder: 0.5 h. <code>styles.ts</code>: 0.5 h.</li>
<li>Tests in <code>links-panel.test.ts</code>: the walk, the counts, no row from <code>comments/</code>, forty rows scroll: 0.5 h.</li></ul></div>

<h3>The selection and block menus</h3>
<p><b>Open:</b> <a href="prototypes/menus.html" target="_blank" rel="noopener">light</a> · <a href="prototypes/menus.html?dark" target="_blank" rel="noopener">dark</a>. (No empty state: a menu with nothing in it is not opened.) Press a paragraph's ¶, or put the caret in one and press Ctrl /; select words and press Shift+F10, or drag over them.</p>
<div class="grid g2">${h.pic('proto-menus-key-03.png', 'opened by the pointer, nothing chosen; then ↓: the keyboard\'s row (strong) and the pointer\'s (faint) side by side')}${h.pic('proto-menus-key-27.png', 'Shift+F10 over the nested list, Nested list ▾: its submenu beside the selection')}</div>
<div class="grid g4 small">${h.pic('proto-menus-key-11.png', 'Ctrl /: the first row chosen')}${h.pic('proto-menus-key-16.png', 'Enter on Fold: disabled, says why')}${h.figure('proto-menus-open-narrow.png', '700: a submenu by →')}${h.figure('proto-menus-open-phone.png', '480: the menu under the block')}</div>
${h.walkLog('menus', true)}
<div class="why"><h4>What it proves</h4><ul><li><b>The pointer's row and the keyboard's are told apart</b>, which today's CSS could not do (0.3): pointing marks a row with the faint fill and moves nothing; the keys move the strong mark, which is the row Enter acts on. Opened by the pointer, nothing is chosen until a key is pressed; opened by the keys, the first row is. The log shows both marks after every step.</li>
<li>A submenu opens by →, Enter or a pointer's pause and goes back by ← or Escape to its row; the selection bar's submenu stands beside the selection, not over it; a disabled row (Fold, with nothing to fold) is faded and says why when pressed; Delete is last, in the danger colour, with its key; Escape or Tab closes and keeps the selection; the bar opened by a drag leaves the focus in the note, so typing goes on.</li></ul>
<h4>What it does not</h4><ul><li>The real conversions (a heading, a nested list made bullets): here they say what they would do; touch; a menu near the window's bottom edge (it is kept inside the window, not flipped up); the slash menu and the palette, which share the context menu.</li></ul></div>
<div class="cost"><h4>Cost, by file (about 8 h)</h4><ul>
<li><code>ui/context-menu.ts</code> (every menu's): a hover class on pointing and no focus moved by the pointer; no row chosen when opened by the pointer, the first when by keys; submenus (→, ←, Escape, a pointer's pause); a disabled row's reason: 3 h. This is the code the system's CSS could not stand in for.</li>
<li><code>extensions/selection-menu.ts</code>: the bar (a horizontal menubar on the same model, ←/→), placed above the selection, its submenu beside it, Shift+F10 as today: 2.5 h.</li>
<li><code>extensions/block-actions.ts</code>: the entries regrouped (three “Turn into” with submenus), Delete last and red, placed beside the block or, under 600px, under it: 1 h. <code>styles.ts</code>: 0.5 h.</li>
<li>Tests: the walk as tests in <code>block-actions.test.ts</code> and <code>selection-menu.test.ts</code> (both marks after each step; no rect of the bar or its submenu over the selection's): 1 h.</li></ul></div>`,
        },
        {
            id: 'r2-code',
            title: '0.5 What the override cannot do: the code it needs',
            html: `<table class="measure"><thead><tr><th>what</th><th>the code (file, what changes)</th></tr></thead><tbody>${NEEDS_CODE.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</tbody></table>`,
        },
    ],
})

export const sections = (h) => {
    const [crit, across, system, props, later] = parts(h)
    const strip = (t) => t.replace(/^\d+\.\d+ /, '')
    const panes = crit.children.map((c, i) => ({
        id: c.id.replace(/^c-/, 'pane-'),
        title: `2.${i + 1} ${strip(c.title)}`,
        html: `<h4 class="part">As it is</h4>${c.html}<h4 class="part">What to do instead</h4>${props.children[i].html}`,
    }))
    const costRows = COSTS.map(([b, item, hours, risk]) => `<tr${b === 'first' ? ' class="first"' : ''}><td>${b === 'first' ? 'first three' : b === 'then' ? 'then' : 'alternative'}</td><td>${item}</td><td>${hours}</td><td>${risk}</td></tr>`).join('')
    const total = (k) => sum(COSTS.filter((r) => (k === 'all' ? true : k === 'mine' ? r[0] !== 'other' : r[0] === k)))
    return [
        round2(h),
        { ...system, title: '1. One system for every pane' },
        {
            id: 'panes',
            title: '2. Pane by pane: as it is, and what to do instead',
            html: `<p>Each pane in the brief's order: the current shots (the pane's part of the window, light and dark at 1440, then 700) and what is wrong, then the alternatives beside the current one, with what each answers, gives up and costs. Every mock-up is drawn in the whole system, over the same note and its furniture (the gutter's marks, the comment's chip and card), with the note's column at one place, 352px at 1440. That is one proposal of its own, stated once: today the comments' room moves the column 60px left on a note with comments; in every mock-up the end side is 280px at 1440, so the column never moves. Each picture links to the whole window, opened in a new tab.</p>`,
            children: panes,
        },
        { ...across, title: '3. Across the panes' },
        {
            id: 'costs',
            title: '4. What it costs',
            html: `<p>Builder-hours as missions 6 to 8 went (a C5-sized redesign of one panel was about an hour with its tests), revised up after the reader's finding 12: the shared tab strip, the outline's scroll source and history's summaries are each more than first said.</p>
<div class="scroll"><table class="measure"><thead><tr><th></th><th>item (section)</th><th>hours</th><th>the risk in it</th></tr></thead><tbody>${costRows}
<tr><th></th><th>the first three</th><th>${total('first')}</th><th></th></tr><tr><th></th><th>everything I would build</th><th>${total('mine')}</th><th></th></tr><tr><th></th><th>every alternative on the page</th><th>${total('all')}</th><th></th></tr></tbody></table></div>`,
        },
        { id: 'findings', title: '5. The fresh readers\' findings, and what changed', html: FINDINGS },
        { ...later, id: 'later', title: '6. What is not here', html: later.html.replace(/<h3>The three I would build first<\/h3>[\s\S]*?<h3>Not here<\/h3>/, '') },
        { id: 'how', title: '7. How this was made', html: HOW },
    ]
}

const HOW = `<div class="note"><p><b>How the shots were made.</b> eznote is the markdown editor's library in a Tauri window, with <code>createWorkspace({ chrome: 'window' })</code>: the panes' heads of tabs are the window's title row. The library's demo in its workspace mode (<code>?tabs</code>) is built the same way (<code>chrome: 'window'</code>, the same options for the rail, comments, history, settings), so it stands for eznote here; it was run in Chromium, not in WebKitGTK. The demo's page around its window (its header, the rounded frame) is hidden by a capture-only style sheet so the window fills the viewport as eznote's does; nothing else is changed. <b>The current shots therefore show the demo's chrome</b>, its drawn macOS lights included: the demo is the one place here where the panes can be driven and measured by script. eznote on the maintainer's Hyprland runs in the <code>bare</code> mode (mission 9, E1: no window controls at all; the theme switch at the row's end with a 4px gap under it), and <b>every mock-up draws that row</b>. Keys are written as on Linux (Ctrl, not ⌘). One difference: eznote passes no <code>history</code> option, only <code>versions</code>, so its history panel reads the vault's version log directly; the demo's panel is drawn by the same code.</p>
<p>The vault is the capture's own: forty notes in nested folders (a garden, a book in progress, a journal), written through the demo's vault so the indexes take them in. The main note, <i>garden/Pruning plan.md</i>, has headings six deep, links out to notes that exist and to two that do not, five notes linking to it, two comment threads (one with a reply) with reactions, and a day of saved versions (written under Playwright's clock, 08:05 to 17:10 on 17 November). <i>Scratch.md</i> has none of these: the empty states. Light and dark; wide is 1440×900, narrow is 700×900 (the outline is not drawn under 720px, so its narrow shot shows its absence). Every number in the tables is read from the DOM by the capture script (<code>capture/capture.mjs</code>, <code>capture/measure.mjs</code>), not judged by eye; a click on a shot opens it at full size.</p>
<p><b>The demo needs its packages built first</b>: <code>pnpm --filter "@joinezco/markdown-editor^..." --filter "!@joinezco/iroh-web" run build</code> at the root (the demo reads codeblock and the others from their <code>dist/</code>; a stale <code>src/typescript/codeblock/dist</code> keeps it from loading, as the second reader found).</p>
<p><b>To remake it</b> (from <code>docs/agent-2026-11-13/designs-9/capture/</code>, the demo served by <code>pnpm dev --port 5191 --strictPort</code> in <code>src/typescript/markdown-editor</code>, Chromium by <code>/work/bin/pw-chromium</code> or <code>PW_CHROMIUM_BIN</code>): <code>node seed.mjs</code> (a fresh profile under the worktree's <code>tmp/</code>, the vault written), <code>node capture.mjs</code> (the current shots and <code>shots/measurements.json</code>), <code>node ../mockups/make.mjs &amp;&amp; node build-tokens.mjs &amp;&amp; node render.mjs</code> (the mock-ups' HTML, the app's tokens for them, their PNGs), <code>node crop.mjs</code> (the panes' crops), <code>node build-page.mjs</code> (this page; <code>--to &lt;dir&gt;</code> for a copy with every PNG beside it).</p></div>`

const FINDINGS = `<p>A fresh Opus reader looked at the page as the maintainer would. One bounded round; each finding as numbered there.</p>
<ol class="findings">
<li><b>The mock-ups won partly by removing things.</b> Changed: every mock-up now has the gutter's marks (H1–H6, ¶, the list's dash), the comment's chip and its card beside the note, over the same note; the block menu opens from a drawn, pressed paragraph handle; tree B lists every folder the vault has. What a proposal does remove is said in it (the doodle's code-window chrome and <code>&lt;/&gt;</code>; the internal <code>comments/</code> folder; the discs).</li>
<li><b>The note's column jumped from mock to mock.</b> Changed: one place in every mock-up, text at 352px at 1440 (where it is today on a note without comments), the end side 280px. Said as a proposal of its own (section 2's opening), since today the comments' room moves the column.</li>
<li><b>Pick 3 assumed the switcher.</b> Changed: pick 3 is now outline A over tree A in one rail, drawn (2.2, 2.3) and costed without the switcher; the switcher is later.</li>
<li><b>It was not his window.</b> Changed: every mock-up draws eznote's <code>bare</code> row (no window controls, the theme switch at the row's end, a 4px gap under it); the current shots are said to be the demo's chrome and why (section 7); keys are Linux's (Ctrl).</li>
<li><b>Hover baked into pictures of rest; a weak current mark.</b> Changed: no hover in any mock-up of rest; the states are drawn once, side by side (section 1). The current mark's bar is 3px in a new <code>--ezco-mde-row-current-bar</code> (4.43:1 light, 4.51:1 dark on the tint, against the accent's 2.89:1), so it outranks hover's grey fill.</li>
<li><b>The answer came last.</b> Changed: the three to build first, with hours and totals, and the question about “the overview” are the page's top; the process notes are section 7.</li>
<li><b>Section 1's evidence could not be read.</b> Changed: each pane's critique stands beside its proposals (section 2), and its shots are the pane's crop of the window, two across, linked to the whole window.</li>
<li><b>Headings back under other names.</b> Each, decided:
<ul>
<li><i>The rail switcher's words</i> (Outline · Files · Links): kept, a named exception. It is a control, not a heading: it does something (it chooses the pane), it is one row naming three choices with the current one marked, and without it the outline and the tree stack as today. If the maintainer counts it as a heading, the icon column is the alternative drawn beside it.</li>
<li><i>Links B's summary</i> (“Linked from 5 notes · 2 links lead nowhere yet”): kept as the control that opens the list (a button that says what it opens); its “Not written yet” label is gone: those links are rows behind a dashed ring.</li>
<li><i>Comments B's filter</i> (Open 2 · Resolved 1 · All notes): kept, a control (it filters), the same argument as the switcher.</li>
<li><i>History A's day lines</i>: gone; a day's first row carries the day as meta.</li>
<li><i>Settings' group names</i>: gone; groups by a gap, names that carry their group. The scope control is a control.</li>
<li><i>The overview's Recent / Folders / Start</i>: gone; the three groups differ in shape and a gap divides them.</li>
<li><i>The palette's “Commands”</i>: gone; a hairline, as today.</li>
<li><i>The share dialog's “What” and “Who may”</i>: kept. Dialogs kept their titles in C4, and your question 19 (should dialogs' titles go too) is still open; they go with it if you say so.</li>
</ul></li>
<li><b>Mock-ups contradicted their text.</b> Changed: the block menu shows nothing chosen on a pointer open; the selection bar's submenu opens beside the selection, not over it, and the selection is the current shot's four lines; the overview's recent notes are newest first; the empty-state text no longer says the empty vault is not shot. Every proposal's text was re-read against its picture (history's day, links B's unwritten, settings' groups, the palette's commands now say what the pictures show).</li>
<li><b>Pane bar A did not fix 700px.</b> Changed: A has a narrow fallback, the other tabs folded into a count that opens B's list; drawn at 700. A stays the pick: it fixes the wide case without B's change of model, and borrows B's list only where the room runs out.</li>
<li>(Part of 6.)</li>
<li><b>Costs optimistic, no total.</b> Changed: one table with a risk per item and totals (section 4); history A, the outline's current-section fix and pane bar A are raised (6, 2 and 4 h). The first three come to 13 h, not the reader's 9; everything on the page to about 85 h, of which my set is about 56.</li>
<li><b>Smaller.</b> Changed: the dark rail surface is lighter (<code>#29292d</code>, 1.15:1 against the note, was 1.06:1) and the light one a touch darker (<code>#f4f4f6</code>); the rail's surface runs from the window's edge; a pane's current shot and its mock-ups are cropped to the same region; every image opens in a new tab.</li>
</ol>
<h3 id="findings-2">The second reader (round two), and what changed</h3>
<p>A second fresh reader used section 0 as the maintainer would, opening each prototype and using it by keyboard and pointer. One bounded round; numbered as there.</p>
<ol class="findings">
<li><b>He could not open the prototypes from the deliverable.</b> Changed: they are in the hand-off beside the page (<code>prototypes/</code>, with the <code>mockups/</code> sheets and the <code>fonts/</code> they load), linked from 0.4 in light, dark and empty; <code>capture/check-handoff.mjs</code> opened all nine from the hand-off's file URL with no failed request.</li>
<li><b>The page claimed more than its tables.</b> Changed: the lede says what the tables show; 0.2 has the eight checks with the override (passes 2, 3, 5; in part 1 and 6; fails 4, 7, 8, each with its code); the ring test counts rings outside the element too, and the re-run walk has no “no ring” left.</li>
<li><b>The override hid every H1.</b> Changed: the rule is gone; every heading is listed; leaving out only the note's title heading is code, in 0.5. Three steps of indent, a dot for each level deeper.</li>
<li><b>The six states read as four or five.</b> Changed: disabled is faded (40%, no hover), unlike a muted row; links have their colour back at 5.16:1, a link to make dotted; a menu's pointed-at row and the keyboard's could not be told apart by CSS (tried, rendered, and said so: a hover class in <code>ui/context-menu.ts</code>, in 0.5); the current row keeps its tint under the ring, and the ring is a new <code>--ezco-mde-focus-color</code> that passes 3:1 on the tint (4.43 light, 3.72 dark); the dark tint is <code>#24405e</code>, 1.36:1 against the rail. Eight states re-rendered in both themes.</li>
<li><b>The pane bar prototype.</b> Changed, each: a click keeps the focus on the tab; Tab and Shift+Tab go head, note, next head; “+” and “+ New tab” make a tab; Tab closes the list; the last tab closed puts the focus in the note; forty-six tabs give a list that scrolls (540px); two notes named Plan read <i>2025 / Plan</i> and <i>2026 / Plan</i>; the floor is eight characters of a name, set as the tab's minimum, so the pane folds before names are cut (at 1440 six tabs in one pane fold, and the frames show it); at 480 the folded shown tab ends in an ellipsis beside its count.</li>
<li><b>The rail prototype.</b> Changed, each: a click on an outline row keeps the focus; the outline is the shown note's; type-ahead in the tree; the two lists scroll apart; one row height (28px); the outline goes under 720px (the app's rule; the page now says the same); under 600px the tree lies over the note; a long name shows whole while the keyboard is on it. The override's tree is 28px too: one answer.</li>
<li><b>The history prototype.</b> Changed, each: under 600px the list stands under the note; with an entry shown the arrows show the next, so the banner acts on the row the ring is on; every banner names its day; Restore twice is one line; the first entry is named for what it saved. History is not among the first three to build; said in 0.4.</li>
<li><b>The system's 3 h was not believable.</b> Changed: 8 h, counted from what 0.5 lists as code; the first three come to 18 h (the top of the page and section 4 follow).</li>
<li><b>Pane by pane, said on the page:</b> under each pair in 0.1: the tree better (its “+” and the fold now over rows: code); the outline better (deep levels share the third step, with a dot); links, worse in the first override, now with their colour; history different, not better (code); menus better contrast, same layout.</li>
</ol>
<p>Also: section 7 says the demo needs its packages built first (a stale codeblock <code>dist/</code> keeps it from loading).</p>
<p><b>What a third reader would still say:</b> the override proves the colours and rows, not the half that is code (titles, filters, the scroll source, the comments' room); the prototypes are pages beside the product, in Chromium; the mock-ups of the other panes are still pictures (a person cannot press anything), the current shots are Chromium's and the demo's, and no proposal has been tried on the maintainer's desktop.</p>`
