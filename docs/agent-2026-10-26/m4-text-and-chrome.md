# Mission 4, stream `text-and-chrome` (B5)

Built by an Opus subagent for the lead, on `wip/text-and-chrome` (reset to
4838f29a, the tip with tabs and splits). Budget 8 h. Matrix:
`scenarios/accept-text-and-chrome.scenario.mjs` (9 scenarios, `tc-*`).

## 1. The em dash and ellipsis replacements

**Problem.** `--` becomes an em dash, an undo of it comes back as one types
on, and `…` appears in inline code; the maintainer wants it configurable
and an undo that sticks.

**Reproduced?** Not as reported. `tc-typography-undo-sticks`, run first on
the base in both browsers: `Wait--` typed stayed `Wait--`. The editor
replaced nothing itself: no Tiptap Typography, no markdown-it
`typographer`, no input rule of ours. **Cause (inferred):** the platform.
macOS text substitution ("smart dashes") in a WebKit view (eznote,
Safari) replaces `--` at the next key, comes back after an undo when one
types on, and reaches inline code. That fits each part of the report,
but I could not check it here (Linux, no WebKit with smart dashes).

**Approach.** The editor does the replacements itself, as settings, and
asks the platform not to (`extensions/typography.ts`):

- `typography.emDash` and `typography.ellipsis` (two booleans, off by
  default since the fix round: the lead's decision).
  Two booleans rather than one `replacements` list: each is one choice a
  reader makes, and the toolbar's settings mode shows each as a switch.
  In `docs/settings.md` ("Typing").
- Input rules. `--` fires on the key *after* it, and only after a
  character that is not a hyphen, so `---` (a divider, the front matter)
  never matches. `...` fires on its third dot.
- **Never in code.** Tiptap's input rules already skip the `code` mark and
  code nodes (fences, the front matter). A code span still being typed
  (an unclosed backtick before the match on the line) counts as code too.
  Decided: code is never touched by typography.
- **The undo sticks.** Ctrl/⌘+Z or Backspace right after a replacement
  gives back what was typed. History's undo did not: it also took the key
  that fired the rule, so the next key fired it again. The restored
  characters become a *kept* range, mapped through every edit, where no
  rule fires again (`Wait--`, undo, `x`, Backspace twice, space: still
  `Wait--`). A second Ctrl+Z is history's again.
- **The platform's.** With a replacement off, a `beforeinput` that
  substitutes `—` for `--` (or `…` for `...`) is refused. The code mark
  carries `spellcheck="false" autocorrect="off"`. Unverified on macOS
  (SESSION.md).

**Verified.** `tc-typography-undo-sticks` (both browsers: replacement,
Ctrl+Z, typing on, Backspace and a space again, the ellipsis and its undo,
a code span typed, and the Markdown written).
`extensions/typography.test.ts` (8 cases with real keys: Ctrl+Z and
Backspace, the settings off, code, `---`): both engines. 0.2 h.

## 2. Emoji icons out

Grepped the UI sources for emoji code points. Replaced every icon a face
draws as a colour emoji:

| Where | Before | After |
|---|---|---|
| selection menu, Link | 🔗 | `LINK_ICON` (ui/icons.ts, SVG) |
| selection menu, Comment | 💬 | `COMMENT_ICON` (the comment mark's bubble, outlined) |
| block gutter and indicator, image | 🖼 | `IMAGE_ICON` (markup glyph; the indicator now takes markup too) |
| callout kinds, Warning / Danger | ⚠ ⚡ | `⚠︎` `⚡︎` (U+FE0E: text presentation) |
| missing image label (CSS) | ⚠ | `⚠︎` |
| codeblock theme (settings overlay, toolbar settings rows) | ☀️ 🌙 🌓 | Nerd Font `` `` `` |
| toolbar questions' glyph (item 7) | ✗ ⚠ | Nerd Font trash ``, warning `` |

Decided: the editor's own SVG set (`ui/icons.ts`, which the comment
cards' tools already use) for the menus. The Nerd Font is loaded only
with a toolbar or a code block, and the menus are set in the chrome's
face. For codeblock's rows I used the Nerd Font, which they already draw
in. Text symbols (✓ ✦ ☐ ⇥ ¶) are not emoji and stay. Left alone: the ✅
that resolves a comment (it is a reaction, the user's data), the emoji
picker's content, and what a user typed.

The shots show the before rows as tofu on this VM (it has no emoji face);
on a Mac they are colour emoji. Also fixed: `</>` broke over two lines in
Firefox's 20px menu icon box (`white-space: nowrap`).

Verified by `tc-icons-no-emoji-in-menus` (the selection menu, the callout
kinds, the callout's block menu: no icon with emoji presentation), both
browsers. Shots: `m4-text-and-chrome-2-selection-menu-{before,after}-{light,dark}-{chromium,firefox}.png`,
`m4-text-and-chrome-2-callout-menu-after-*`. 0.15 h.

## 3. Converting a nested list's type

Decided: the **block menu**. A list's kind is already chosen there,
Ctrl+/ opens it from the caret, and it needs no selection. The selection
menu would need one, and lists have no "kind" row in it. The gutter
knows only top-level blocks. So the top-level list's menu, opened with
the caret in a nested list, gains a section after "Turn into":

- "Nested list to bullets / dashes / numbers / letters / tasks", less the
  nested list's own kind. The labels name the nested list because the
  menu has no section headings and "Numbered list" is already there for
  the parent.
- The innermost list holding the caret is found again at the press
  (`nestedListAtCaret`). Since fix round 2 it is converted alone: its own
  items' markers, its sub-lists kept (the lead's decision).
- The parent and its other items are untouched, and the caret stays in
  its item.

Verified. `block-actions.test.ts` "A nested list's kind" covers depth 2
(to numbers, then tasks: `* one\n  1. two\n  2. three\n* four`, then
`* [ ]`), depth 3 (only the innermost list; then the middle one), and
the top level (nothing nested offered), with real keys in both engines.
`tc-nested-list-kind` types a nested list under sharing.md's first item,
then Ctrl+/, then the keyboard to "Nested list to tasks". The parent is
still numbered and typing goes on in the item. Both browsers. Shots:
`m4-text-and-chrome-3-nested-{menu,tasks}-{light,dark}-{chromium,firefox}.png`. 0.1 h.

## 4. A CSS file in the vault

**Setting.** `editor.css`, a vault path in "The note" group. One path,
not a list.

**Loader.** `extensions/user-css.ts`:

- It reads the file through the editor's filesystem when the settings
  arrive, and again on a settings change, on the vault's notice (the
  host's `subscribe`, the editor's own vault), and on the editor's own
  file events (the file saved from its code view).
- It puts the result in one `<style data-ezco-mde-user-css>` per editor,
  appended to the head after the library's sheet, and removes it on
  destroy and when the setting is unset. The same text is never put in
  twice.
- Rules are nested under `[data-ezco-mde-css="<n>"]` on the editor's
  `.ezco-mde` wrapper, so two editors on a page keep their own. `:root`,
  `html` and `body` mean that root. `@font-face`, `@keyframes` and
  `@property` stand at the top.

**Security (the addendum).** The file is parsed by the browser (a
constructed `CSSStyleSheet`, so escapes such as `\75 rl(` are resolved
and no regex decides what a URL is) and written out again:

- `@import` is dropped.
- A `url()` naming a vault path (relative to the sheet, or `/` from the
  root) becomes an object URL read from the vault.
- Any other `url()` (`https:`, `//`, `data:`, `blob:`) takes its
  declaration out, as do `image-set()`, `src()` and `cross-fade()`.
- What was refused, and a missing file, turn the save dot red. The
  words go in its title and in a disabled line of its menu, and in the
  test surface's `userCss.problems`. Nothing is thrown.

Nothing arrives from a peer: the settings file is a hidden path, which a
share never covers. This is written in `docs/settings.md` and the README.

Trade-offs:

- Declarations are written out as text, not set back through the CSSOM:
  Firefox refuses `setProperty` on a `@font-face` descriptor.
- `data:` is refused too, as the rule says (it fetches nothing, but the
  rule is simpler without exceptions).
- The menus float on `document.body`, outside the scope, so the sheet
  cannot reach them (TODO, SESSION.md).

**Verified.** `tc-css-file-colours-the-note`, both browsers: a `.css`
file made in the title bar and typed into, with a remote `url()` in it;
the device settings file opened and `editor.css` written; then
sharing.md's text in `rgb(200, 30, 40)`, the remote URL refused and said
in the dot; then the file edited, and the note follows.
`user-css.test.ts` (4 cases, both engines): colour, the `:root` variable,
the head order, following the file and the setting, removal on unset and
on destroy, scoping beside a second editor, a missing file in the dot,
and the refusals (`@import` twice, `https:`, `//`, `image-set`, a remote
font, `data:`, an escaped `url(`, and a vault image and font as `blob:`).
Shots: `m4-text-and-chrome-4-css-coloured-light-chromium.png`,
`m4-text-and-chrome-4-css-changed-light-firefox.png`. 0.35 h.

## 5. Delete the player bar

The bar (provider, Stop, Remove) is gone, with its styles. Reproduced by
`tc-player-without-bar`, which failed on the base: a bar, and no ×
on the loaded player.

The × stays on the loaded player. It stands half out of the frame's
top-right corner, a round chip that covers a quarter of itself of the
provider's controls, and shows on hover and focus. Tab from the focused
player reaches it; Enter marks the line plain and keeps the link. Escape
on the player (or on the ×) gives the card back. Backspace on the
selected block still removes it (`embed-keys.test.ts`, unchanged).

Found on the way: after a press by Enter on a selected `![](url)`, the
note sometimes took the focus back (Chromium), so Escape went to the
note. The bar's Stop had hidden this in the test. The player now takes
the focus again a frame later (`rich-embeds.ts`). An image-held player
has no pointer way back to its card now (SESSION.md).

Tests: `embed-keys.test.ts` (the loaded player: no bar, × at the corner
by measure, Tab, Enter, Escape), `visible.test.ts` (the loaded ×),
`rich-embeds.test.ts` (Escape instead of Stop), `links.scenario.mjs`
`embed-removed` updated (4/4). Shots:
`m4-text-and-chrome-5-player-{before,after}-{light,dark}-{chromium,firefox}.png`
(the frames are grey: the providers do not load through this VM's
proxy). 0.3 h.

## 6. The popover's "Show player"

Decided: **both become icons**, in one place. "Show player" (a removed
player) and the pin ("Show in note", a card put back) are one icon
button on the input's line, between the field and Apply. Its title and
aria-label say what it does ("Show the CodePen player in the note
again"). Tab from the input reaches it first. The pin used to sit at the
card's corner, a second place for the same act. The words under the
input were cut off in a narrow popover. `PLAYER_ICON` (a screen with a
play mark) and `PIN_ICON`; one button, its icon swapped. The class
`ezco-mde-link-popover-action` is kept on the player's form.

Reproduced by `tc-popover-show-player-icon`, which failed on the base
(words under the input, not on its line, Tab not reaching it first) and
passes now in both browsers: an icon with no words, its title, the same
line, Tab then Enter, the player back. Tests updated: `link-preview.test.ts`
(the pin on the line; Tab order input → pin → Apply → card),
`edited-target.test.ts`, `embed-keys.test.ts` (the icon on the input's
line, by measure), `visible.test.ts`. Shots:
`m4-text-and-chrome-6-popover-{before,after}-{light,dark}-{chromium,firefox}.png`. 0.2 h.

## 7. Toolbar confirmations in the dropdown

Found in codeblock's `ToolbarCore` (the editor's title bar and a code
window's toolbar share it; the editor's `toolbar.ts` has none of its
own):

- delete a file;
- replace a file (save as, create, rename onto an existing name);
- clear (the vault commands' `confirm`: *Clear vault*; the settings
  overlay's clear).

The storage switch asks nothing.

Each is now `askInList`. The field's placeholder is one word
("Delete?", "Replace?", "Clear vault?"). The act and its "no" are rows
(`Delete "a.md"` / `Cancel`, `Replace "x"` / `Cancel`, `Clear vault` /
`Cancel`), with the act selected: Enter stays the act's, as before, so
the question is still a second press. The arrows move between the rows,
a click takes either, and Escape or a click elsewhere is the "no".
Backspace on the empty field still leaves for the palette. A vault
command's detail (what is about to be lost) stands under the rows.

Reproduced at 1000 wide by `tc-toolbar-delete-asks-in-the-list`: on the
base the field read `Delete "tc-notes/a-rather-long-name-for-…`, cut off.
Now it passes in both browsers (rows, the act selected, the question read
whole, ↓ and Enter on "Cancel", Escape, then Enter deletes). Tests:
codeblock `toolbar-core.test.ts` (the delete case: rows, ↓ and Cancel,
Escape, then Enter), editor `palette.test.ts`, `vault-archive.test.ts`.
codeblock rebuilt. Shots:
`m4-text-and-chrome-7-delete-{before,after}-1000-{light,dark}-{chromium,firefox}.png`. 0.3 h.

## 8. The outline flashes, and the general rule

**Test surface.** `testing.watchChrome()` and `chromeMutations(reset)`
(`testing.ts`, in the README) count per chrome panel the elements added
and removed, the text changed, a root taken out, and samples of what
went. The panels are the outline, the file tree, comments, links, the
title bar's toolbar, and the indicators.

**Reproduced** (`tc-outline-patched-in-place`,
`tc-chrome-panels-still-while-typing`, on the base, both browsers):

- each key in a heading: the outline 14 added and 14 removed (every row);
- the file tree 56 and 56 on each save's vault notice (every row);
- the comments panel 2 and 2 per pass (each card taken out and put back
  by `append`).

**Causes and fixes:**

- **Outline** (`sidebar.ts`): any change of the heading signature ran
  `replaceChildren`. Now rows are reconciled. The rows that still say the
  same at either end are kept, and the run between is patched row for
  row when the counts match: a typed heading changes its text node's
  characters only. When the counts differ, only that run's rows go and
  come. Positions, anchors and depth are set only where they differ.
- **File tree** (`file-tree.ts`): `refresh` drew every row anew. Now rows
  are kept by a signature (path, name, depth, open, current, confirming)
  and the list is patched in place.
- **Comments panel** (`comment-margin.ts`): in panel mode each pass
  appended every card (a move is a remove and an add). Cards now move
  only when their order changed.

After the fixes, typing in a paragraph and in a heading with every panel
open adds and removes nothing in any panel, and no root is replaced.
Typing in a heading changes only the outline's text. A new heading adds
one row and removes none. The scenarios pass in both browsers.
`sidebar.test.ts` (new case: the same `li`s and text nodes while typing
and Backspace, a heading added beside them, one undone) and
`file-tree.test.ts`, both engines. Shot:
`m4-text-and-chrome-8-panels-light-{chromium,firefox}.png` (every panel
open: outline, files, comments, title bar). 0.4 h.

## Gates

- typecheck; `pnpm build` (editor); codeblock `tsc`.
- codeblock `pnpm test`: 88 passed, 27 skipped. The e2e files cannot
  launch here, as before.
- Matrix (`--grep accept-text-and-chrome`, both browsers, 2 workers, with
  `--acceptance`, light and `--dark`): 18/18, twice.
- `links.scenario.mjs` `embed-removed` (updated): 4/4.
- vitest, touched files and the shared surfaces (24 files: typography,
  block-actions, user-css, embed-keys, rich-embeds, visible, link-preview,
  edited-target, link-menu, palette, vault-archive, sidebar, file-tree,
  settings, layout, list-alignment, codeblock, comment-margin, rail,
  nav-layout, lists, callout, selection-menu, inline-code):
  - Chromium 336/338. The 2 failures (callout, link-preview) pass alone;
    the callout case then needed its Danger icon's expectation updated
    (U+FE0E), fixed.
  - Firefox 328/338, every failure known on the base: codeblock 3, the
    link-menu paste, rich-embeds 4 (COEP), selection-menu focus flakes
    (checked on the base, SESSION.md), and the callout case fixed since.
- `pnpm test:run` once (Chromium, under other streams' load): 1217
  passed, 6 failed in 6 files. Run alone, 5 of the files pass. The sixth,
  `rich-embeds` "is reached and pressed from the keyboard", failed alone
  too: the first ArrowDown raced Tiptap's focus a frame after
  `focus()`. The race appeared once the link popover's row gained its
  hidden icon (item 6) and changed the timing. The test now waits for
  `view.hasFocus()` and passes 4/4 runs (33/33). Not seen with a person's
  pace in the matrix's popover scenario.

## Open, and for the lead

- macOS smart dashes: the editor's side is in place, but whether WKWebView
  sends its substitution as a refusable `beforeinput` is unverified.
- The style sheet cannot reach the floating menus (TODO).
- An image-held player (`![](url)`) has no pointer way back to its card
  (Escape or Backspace only).
- Decided by the lead in the fix round: the typing replacements are off
  by default.

Hours (by the machine's clock): 18:37 to 19:52, about 1.25 h against the
8 h budget. Items 1 0.2, 2 0.15, 3 0.1, 4 0.35, 5 0.3, 6 0.2, 7 0.3, 8 0.4
(overlapping with gates and docs).

## Fix round (the critique, 20:03-20:20)

1. **Blocker, item 4: a remote `url()` through a custom property.** A
   custom property keeps its value as written, so `--bg: \75 rl(https://…)`
   was never seen, and `var(--bg)` fetched it. Now the fetch check reads
   every value with its CSS escapes resolved (`unescapeCss`). A value that
   fetches and is written with any escape is refused whole. Declarations
   after a nested rule (`CSSNestedDeclarations`) are checked as a rule's
   own, and any other rule's text is checked unescaped. A custom
   property's plain `url(…)` (unquoted, as written) was already refused.
   The critic's 4 attack cases and `tc-critic-css-var-url-not-fetched`
   pass in both engines and browsers (no request to example.org).
2. **A shorthand using `var()`** (read as empty longhands until
   substituted) is written as the shorthand (`border: 3px solid
   var(--c)`), found from the longhand's name. The critic's case passes.
3. **Item 1.**
   - The platform's substitution of `--` or `...` is always refused, the
     settings on or off.
   - `historyUndo` (an Edit menu's Undo) right after a replacement is the
     sticky undo too.
   - **The lead's decision: both settings default off**, documented in
     `docs/settings.md` and the README.
   - Covered: `typography.test.ts` (11: off by default, the platform's
     substitution refused in both states, `historyUndo`), and
     `tc-typography-undo-sticks` (off first, then on by the device
     settings file).
4. **Item 8's scenario made deterministic.**
   - In `?tabs`, so the pane head's `.cm-toolbar-panel` is watched.
   - test.md opened by name, in both flash scenarios.
   - The watch starts only after a frame in which no panel changed.
   - The bar is zero elements added or removed per key, for every panel.
   - 4/4 twice, and in both matrix runs.
5. **Notes.**
   - Codeblock `toolbar-core.test.ts` gains the replace path (create onto
     an existing name: rows, Keep leaves it, Replace empties it).
   - The file tree's inline `Delete name? Enter / Esc` is the tree's
     row, not a toolbar prompt: it stays.
   - The storage switch asks nothing.
   - Firefox `file-tree.test.ts` "goes away on Escape" fails on the base
     too (old).
   - Item 6's keyboard race in `rich-embeds.test.ts` is an intermittent
     made more frequent by the popover's row (the critic saw it 1/6 with
     the base popover), not a regression; the test waits for the focus.
   - A row removed from the file tree moves every row after it (a
     remove and an add each): not visible, counted by the watch, left as
     is.

Gates:
- Matrix (both browsers, 2 workers), twice: 20/20 each.
- vitest `user-css`, `user-css.critic`, `typography`, `settings`: 33/33 in
  Chromium and in Firefox.
- codeblock `pnpm test`: 89 passed, 27 skipped.
- typecheck.

About 0.3 h.

## Fix round 2 (the acceptance pass, 20:33-20:50)

1. **A list in a quote or a callout** (`accept-tc-nested-kind-neighbours`
   n3): the quote's (or callout's) block menu offers "Nested list to …"
   for any list holding the caret (one level is enough there).
   `block-actions.test.ts` has the quote case.
2. **The lead's decision on n2:** "Nested list to …" retypes the caret's
   list alone, its own items' markers. Its parent and its own sub-lists
   are kept (`convertList(…, deep = false)`). The depth-3 vitest
   expectation is changed accordingly, and the README's block menu line
   says so.
3. **`-->` and `<!--`** (`accept-tc-typography-neighbours` n3): the dash
   rule no longer fires after `!` or `<`, or before `>` (an HTML comment,
   an arrow `-->`, `<--`). Covered by a `typography.test.ts` case.
4. **The "no" row** is "Cancel" in every question (Delete, Replace,
   Clear). One word for the act of not acting: it reads the same
   whatever the question, and "Keep …" next to a "Replace …" row read as
   a second act. Codeblock, the editor's tests and the scenarios are
   updated.
5. The stale "on by default" lines are fixed. The two incidental
   findings are in SESSION.md.

Gates:
- `--grep accept-text-and-chrome`, both browsers, 2 workers, run three
  times (machine loaded, 8 GB free): 45/46, 44/46, then 46/46.
  - The failures were one each and different each run: Firefox
    `accept-tc-nested-kind-neighbours` n1 once, whose caret landed in a
    heading so the menu was a heading's; and Chromium "not idle within
    10 s" in two cases once (comments, save).
  - Each of the three passes alone in both browsers (2/2).
- vitest `block-actions`, `typography`, `palette`: 59/59 in each engine;
  codeblock `toolbar-core.test.ts` 14/14; typecheck; codeblock rebuilt.

About 0.3 h.
