# Mission 4: acceptance passes

Each stream's items taken verbatim and tried as the maintainer would (real
keys, clicks, typing; Chromium and Firefox; `--acceptance` shots), with at
most three neighbouring things per item, by someone who had not read the
stream's code. Cases live in the stream's matrix,
`src/typescript/markdown-editor/scenarios/accept-<stream>.scenario.mjs`.

## tabs-splits (2026-11-04)

The earlier pass (at f10bded6, before the critique and the fix round) is
superseded by this one; its cases (`accept-ts-*`) stay in the matrix and
its record is in git history.

Branch `wip/tabs-splits` at c0d78101 (after the fix round), the demo's
`?tabs` on a dev server of its own (port 5218), Linux, the README's web
keys (Ctrl+Alt+N / W / . / ,, Ctrl+\, Ctrl+Shift+\). New cases
`accept2-ts-*` in `scenarios/accept-tabs-splits.scenario.mjs`. Final run:
`--grep accept2-ts --browser both --workers 2 --acceptance`: 14/20 pass;
3 cases fail in both engines (6 runs). Chromium and Firefox agree
everywhere. Shots `docs/agent-2026-10-26/shots/m4-accept-tabs-splits-2-*.png`
(50 %). A `--dark` run of the split cases: Firefox's shots used; two
Chromium runs ended in "Target crashed" with 5 GB free on the machine
(load from the other streams, not the editor).

The fix round's two `open` cases, re-run: both still fail in both
engines, as recorded (`open-ts-narrow-pane-outline`: the note 108 px in
a 30 % pane; `open-ts-rtl-strip`: 2 assertions).

### Item 1: editor tabs

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Ctrl+Alt+N from the note: an empty tab, field focused, dropdown open, typing goes into it, Enter opens example.ts there; the note gets no stray character | pass | pass | `accept2-ts-tabs-as-asked` | `three-tabs-light-chromium` |
| The empty new tab shows nothing of the tab left | **fail**: test.md's comment stays beside the empty tab, flagged "no longer in the note" with "Anchor to selection" | **fail** | `accept2-ts-tabs-as-asked` | `empty-tab-comments-light-{chromium,firefox}` |
| The title bar: field clicked, a name, Ctrl+Enter: a third tab; strip reads test.md, example.ts, embeds.md, + | pass | pass | `accept2-ts-tabs-as-asked` | `three-tabs-light-chromium` |
| Switch by a click on a tab, Ctrl+Alt+. and Ctrl+Alt+, (focus stays in the pane) | pass | pass | `accept2-ts-tabs-as-asked` | |
| Dirty: the dot while unsaved, gone once saved; typed then switched at once by key and back: the words kept | pass | pass | `accept2-ts-tabs-as-asked` | |
| Close a tab not shown by its ×, the shown one by Ctrl+Alt+W (focus stays in the pane) | pass | pass | `accept2-ts-tabs-as-asked` | `closed-light-firefox` |
| A file's name typed in the new tab, Enter, with the pointer resting where the dropdown opens | **fail**: the row under the still pointer becomes the selected one as the list redraws; Enter runs "Import folder" / "Import file(s)", or asks `Delete "sharing.md"?` | **fail** | `accept2-ts-tabs-exact-name-enter` | `pointer-selects-delete-light-chromium`, `pointer-selects-import-light-firefox` |
| Neighbour: looks like a code window's strip (same note, measured) | pass: 31 px strip and tab, 13px Menlo, same background, "+" and × | pass | `accept2-ts-tabs-look-like-code-window` | `pane-and-fence-strips-light-firefox` |
| Neighbour: seven tabs at 1000 px: the strip scrolls sideways, the shown tab in view, the wheel scrolls it, a click on the first shows it | pass (the "+" is squeezed to a sliver against the save dot) | pass | `accept2-ts-tabs-overflow` | `overflow-light-chromium` |
| Neighbour: a wikilink Ctrl+clicked in the right pane opens in that pane's shown tab; the left pane untouched; the field names it | pass | pass | `accept2-ts-tabs-link-in-a-pane` | `link-in-pane-light-firefox` |

### Item 2: horizontal and vertical splits

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Ctrl+\: a pane on the right, halves, one empty tab, dropdown open; "emb" typed lands in its field only; Enter opens embeds.md there; typing in it stays in its file | pass | pass | `accept2-ts-splits-as-asked` | `split-right-typed-light-chromium`, `split-right-typed-dark-firefox` |
| Ctrl+Shift+\ from the left note: the left pane halved, the new one below it, dropdown open, example.ts opened there | pass | pass | `accept2-ts-splits-as-asked` | `three-panes-code-field-focus-light-chromium` |
| After Enter on a code file (example.ts) in a pane's dropdown, the focus is in the code | **fail**: the focus stays in the field (search glyph on the tab); the single editor's title bar puts it in the code; a Markdown file (embeds.md) gets the note | **fail** | `accept2-ts-splits-as-asked` | `three-panes-code-field-focus-light-chromium` |
| Drag the side-by-side handle to 65 % (both stacked panes follow), the stacked one to 35 % | pass | pass | `accept2-ts-splits-as-asked` | `resized-light-chromium`, `resized-dark-firefox` |
| Close the split: the lower pane by its tab's ×, the right by Ctrl+Alt+W; the pane left fills the room, focus in it | pass | pass | `accept2-ts-splits-as-asked` | `closed-split-light-firefox` |
| Neighbour: Ctrl+\ again from the new pane's open dropdown: that pane halved (50/25/25), the newest rightmost; window 1400 to 1000: fractions and shares kept, handles on the seams | pass (looks: at 1000 px a plain half is 480 px and test.md's H1 breaks 2-3 letters per line; the right pane's outline is clipped at its inline-start edge) | pass | `accept2-ts-splits-twice-and-window-resize` | `three-across-1000-light-firefox` |
| Neighbour: from an empty pane: Escape, Ctrl+Shift+\ splits it; Ctrl+Alt+W with the dropdown open closes the empty pane; a click in the other empty pane's field, Ctrl+Alt+W closes it | pass | pass | `accept2-ts-splits-keys-from-an-empty-pane` | `empty-split-down-light-chromium` |
| Neighbour: tabs per pane: "+" in the right pane adds there; Ctrl+Alt+. in the right pane cycles its tabs only | pass | pass | `accept2-ts-splits-tabs-per-pane` | |

### The rest of the brief's list

| What was done | Result | Case / how |
|---|---|---|
| The keys the README says, on this platform | pass: all six web defaults act in both engines; Ctrl+Alt+N types nothing into the note (Linux desktop bindings not testable under Xvfb) | every case above |
| The demo shows both | pass: the plain demo's header reads "TABS AND SPLITS"; it opens `?tabs`, and Ctrl+\ splits there | `accept2-ts-demo-shows-both` (`demo-header-light-chromium`, `demo-linked-split-light-firefox`) |
| eznote's frontend builds with them | pass: the editor's `build` (tsc) then `vite build` of `src/apps/eznote`, exit 0; the bundle holds `ezco-mde-workspace`. `tauri dev` and the native keys not tried | `systemd-run` unit `wt-tabs-splits-accept-build` |

### What failed or looked wrong, ranked

1. **An empty new tab shows the previous file's comments** (item 1
   itself, and every split's new pane opened from a note with comments).
   Ctrl+Alt+N from test.md: the note is blank, the comments margin still
   holds test.md's comment, flagged "“travels with the file” is no longer
   in the note" with *Anchor to selection* (which would anchor test.md's
   comment in another file). It stays (waited 3 s). The fix round says
   this passes; its case (`accept-ts-splits-escape-and-focus`) checks the
   field's label, not the margin. Repro: `?tabs`, click into test.md,
   Ctrl+Alt+N. Case: `accept2-ts-tabs-as-asked`; shots
   `empty-tab-comments-light-{chromium,firefox}`.
2. **The pointer at rest picks the dropdown's row** (item 1 and 2
   themselves: the new tab's and the new split's dropdown open by key,
   right where the pointer was left by the click into the note). As the
   list redraws while typing, the row that comes under the still pointer
   becomes the selected one; Enter then runs it: "Import folder" (a
   folder picker), or `Delete "sharing.md"? (Enter to confirm…)`. Typing
   `README.md` or `sharing.md`, the name's row seen, Enter: the file does
   not open. The single editor's title bar does the same with the pointer
   under its field (the control fails too), so the cause is codeblock's
   dropdown (hover read as selection without a pointer move), older than
   this stream; the workspace makes it likely, since its dropdowns open
   by key under a resting pointer. Repro: `?tabs`, click in the note
   around the middle at 1000 px, Ctrl+Alt+N, type `sharing.md`, Enter.
   Case: `accept2-ts-tabs-exact-name-enter`; shots
   `pointer-selects-delete-light-chromium`, `pointer-selects-import-light-firefox`.
3. **The focus stays in the field after opening a code file in a pane**
   (item 2: "open a file there"). Enter on example.ts in a new pane's
   dropdown loads it but leaves the focus in the field (the tab keeps the
   search glyph), so typing goes to the field, not the code. The single
   editor puts the focus in the code; a Markdown file in a pane gets the
   note. Repro: `?tabs`, Ctrl+Shift+\, type `example.ts`, Enter, type.
   Case: `accept2-ts-splits-as-asked`; shot
   `three-panes-code-field-focus-light-chromium`.
4. **A plain half split is already too narrow** (the fix round's open
   `open-ts-narrow-pane-outline`, at a commoner size). At a 1000 px
   window, Ctrl+\ gives 480 px panes and the outline keeps ~250 px of
   them: test.md's H1 breaks two or three letters per line; in three
   panes the right pane's outline is clipped at its inline-start edge
   ("ment", "eds"). Case: `accept2-ts-splits-twice-and-window-resize`
   (looks only); shot `three-across-1000-light-firefox`.
5. Minor: with seven tabs at 1000 px the "+" is squeezed to a sliver
   against the save dot (`overflow-light-chromium`). The test surface's
   `workspace.groups[].file` says a code file before its tab's `path`
   does (a case must wait for both; the builder's cases do).

### Verdicts

- **Item 1, editor tabs: fails** on the empty new tab showing the last
  file's comments (rank 1), and the new tab's dropdown taking a command
  under a resting pointer (rank 2, codeblock's, older); opening, switching,
  closing and the dot pass, and the strip matches a code window's.
- **Item 2, splits: passes with a failure in "open a file there"** (a
  code file leaves the focus in the field, rank 3); both directions,
  the dropdown taking typing, resize by drag and closing pass; neighbours
  pass (the narrow look, rank 4, is the recorded open case).
- The demo shows both: passes. eznote's frontend builds: passes.

### The builder's note, checked against this

Holds: the keys (new web defaults, none typing into the note, a key that
does nothing left alone); the field naming the shown tab (Ctrl+Enter, a
link followed); Ctrl+Alt+W closing an empty pane from its field
(open or clicked); the shared strip; the two open cases fail
as described. Does not hold: "the empty tab showing test.md's comments
... pass[es]" (rank 1: it shows them right after Ctrl+Alt+N). Not in the
note: ranks 2, 3 and the 1000 px half (4).
## comments (2026-11-04)

The acceptance pass for stream `comments` (`wip/comments` at `eb721ada`),
by a subagent who had not seen the code. The items were taken verbatim,
with at most three neighbours each. The cases are in
`src/typescript/markdown-editor/scenarios/accept-comments.scenario.mjs`
(prefixed `accept-cm-`). The suite ran with `--acceptance` in Chromium and
Firefox at 2 workers, three times: twice light (one run to settle the
cases) and once `--dark`. The builder's note was read after the attempts.
The study's shots were taken from `file:///work/handoff/comments-design.html`
(`#s1`). The composites below put the study on the left and the demo on
the right, at 50%. The dark panel composite
(`m4-accept-comments-2-panel-dark-1400-ref-vs-chromium.png`) shows
failure 2 instead of the panel: Escape left the card open, and ⌘⇧M then
did nothing.

### Item 1: a comment in a live editor on a shared document reaches the other peer (and attachments)

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Host and peer share `sharing.md` (edit grant). The host double-clicks "together", presses ⌘⌥M, types, and presses ⌘↵. The peer's pane draws the amber words and the tag, and the peer's tag opens the host's thread. The peer then comments on "Share", and the host draws it with a blue (unread) tag. | pass (3/3) | pass (3/3) | `accept-cm-1-live-comment-renders-on-peer` | `m4-accept-comments-1-comment-host-peer-{chromium,firefox}.png`, `m4-accept-comments-1-unread-host-peer-dark-firefox.png` |
| Attachments: while the note is shared, the host pastes `![[test]]` on a new line. The embed's text reaches the peer, but the embedded file does not. The peer shows "test · not in this share". | **fail** (3/3) | **fail** (3/3) | `accept-cm-1-attachment-added-while-shared-renders-on-peer` | `m4-accept-comments-1-attachment-host-peer-chromium.png` |
| Neighbour: the peer (comment grant) replies to the host's comment with "Reply…" and ⌘↵. The host's card shows the reply. On the peer, the card closes as soon as the reply is posted, so the peer never sees its own reply in the open thread. | **fail** on the peer side (3/3) | **fail** on the peer side (3/3) | `accept-cm-1n-reply-crosses` | `m4-accept-comments-1n-reply-peer-host-firefox.png` |
| Neighbour: reactions across the share. The peer (comment grant) is offered no React at all. The host reacts 🎉, and the peer never sees it. | **fail** (3/3) | **fail** (3/3) | `accept-cm-1n-reaction-crosses` | `m4-accept-comments-1n-reaction-peer-host-chromium.png` |
| Neighbour: the peer reloads its page and still has the comment, marked. | pass | pass | `accept-cm-1n-peer-reload-keeps-comment` | (no shot cited) |

### Item 2: the redesign after study 01 "In the line"

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Study and demo compared side by side, light and dark, 1400 and 1000 wide. On `test.md`, at rest: amber words, the tag right after them, no card. A press on the tag opens a card under the range's last line, within the text's right edge, with the tag in ink and the rest of the note receding. Escape closes it. ⌘⇧M shows the panel's margin cards, which should sit level with their text and beside it. | 1400 light pass. 1000: the panel **fails** (it is laid over the text as a list). Dark: Escape **fails** (see failure 2). | same | `accept-cm-2-study-look-{1400,1000}` | `m4-accept-comments-2-{rest,open,panel}-light-{1400,1000}-ref-vs-*.png`, `m4-accept-comments-2-{open-dark-1400,open-dark-1000,rest-dark-1400,panel-dark-1400}-ref-vs-*.png` |
| Our features married to the card: "Reply…" with `A **bold** reply with \`code\``, posted with ⌘↵, is drawn with bold and code. React 🎉 shows on the card. ⌥↓ from the note's start opens the thread. After the reaction, Escape does **not** close the card (the focus is on `BODY`), and neither does a later Escape. | reply and react pass, Escape **fails** (3/3) | same (3/3) | `accept-cm-2-reply-markdown-react-keys` | `m4-accept-comments-2-escape-after-react-chromium.png` |
| Neighbour: a comment on "palette" in a numbered-list item. The tag comes after the word and the card opens under it. | pass 2 of 3; once the press on the tag did nothing | pass (3/3) | `accept-cm-2n-list-item` | (no shot cited) |
| Neighbour: a range from "Share" into the next list item (Shift+↓ ×3). The tag sits on the last line and the card under it. | pass 1 of 3; twice the press did nothing or hit a detached tag | pass (3/3) | `accept-cm-2n-two-blocks` | (no shot cited) |
| Neighbour: a comment on "Sharing" in the H1. The tag comes after the word and the card opens under it. | pass 1 of 3; twice the press did nothing or hit a detached tag | pass (3/3) | `accept-cm-2n-heading` | (no shot cited) |

What the shots show against the study:

- **Close, at rest and open.** The amber tint is for the highlight alone.
  The tag is a pill in the line with its count past one, and it turns to
  ink when open (light in dark). The card hangs under the last line from
  the tag, with an initials disc, name and time. The rest of the note
  recedes. Reply… and Resolve sit at the card's foot. The dark palette
  follows the study's.
- **The card is busier than the study's.** It is 320 px against 284 px.
  The replies sit in a blue-bordered frame. Each message carries a
  reactions row and a reply-count pill. This is the marriage with our
  nesting and reactions that the item asked for, but the frame's blue
  reads as "unread" in the study's language (the builder noted this as a
  TODO).
- **Panel at 1400 matches the study.** The margin cards are bare, grey at
  rest and level with their text. The study's card also quotes the
  commented words under the byline, and ours does not.
- **Panel at 1000 does not match.** The study makes room: the text column
  narrows and the cards stand beside it. The demo lays the panel over the
  note's right half as a list. The card sits at the top rather than level
  with its words, and it covers the text. The README documents this
  behaviour ("slides over the note's right edge"), but it is not the
  study's layout.

### Item 3: a broader "social" or "collaboration" panel

This item was checked in the note, not built. `m4-comments.md` §3
decides **not now**: the panel's head (title and menu) can later become
tabs (Comments, People, Activity) without moving the cards. It costs
People at about half a day and Activity at two or three days, because it
needs an event feed. The decision is recorded with reasons, which is
what the item asked for.

### What failed or looked wrong, ranked

1. **An attachment added while the note is shared never reaches the peer.**
   This is item 1 itself: the maintainer asked for attachments explicitly.
   To reproduce: share `sharing.md` with edit rights, join, then paste
   `![[test]]` on a new line on the host. The peer shows "test · not in
   this share". Case: `accept-cm-1-attachment-added-while-shared-renders-on-peer`,
   both browsers. The builder records this as open (the share's signed
   `paths` are fixed at creation, and a fix needs the admin to re-sign),
   in `c1-open-attachment-added-after-sharing`. Attachments embedded
   *before* sharing do travel (the builder's `c1-attachment-at-share-time`).
2. **Escape does not close an open thread unless the focus is in the note
   or the card.** The study closes on Escape document-wide. To reproduce:
   open the thread, React, and pick 🎉. The focus lands on `BODY`, and
   Escape (pressed twice) leaves the card open. Likewise, after clicking
   the title bar's ☾, a press on a tag leaves the focus on the button and
   Escape does nothing. Then ⌘⇧M does nothing either.
   Cases: `accept-cm-2-reply-markdown-react-keys` (light and dark), and
   `accept-cm-2-study-look-*` under `--dark`. Both browsers. This is
   item 2 itself (the keys).
3. **Reactions do not cross a share, and a joiner cannot react.** To
   reproduce: host and peer with a comment grant, and a comment from the
   host. The peer's card has no React control. The host's 🎉 never
   appears on the peer. Case: `accept-cm-1n-reaction-crosses` (a
   neighbour), both browsers. The builder records this as open (a vault
   decision: reactions live in `.vault/state`). With the maintainer's
   "keep our ... reaction support", it is the most visible gap on a
   share.
4. **On the peer, posting a reply closes the thread.** To reproduce: the
   host comments, the peer opens it from the tag, presses Reply…, types,
   and presses ⌘↵. The peer's card disappears, while the host shows the
   reply. On a single page (`test.md`) the card stays open after a reply.
   Case: `accept-cm-1n-reply-crosses` (a neighbour), both browsers. The
   builder's note does not mention it.
5. **The panel at 1000 wide is laid over the text instead of making
   room.** To reproduce: open `test.md` at 1000 wide, scroll to the
   comment, and press ⌘⇧M. The card sits at the top of a list covering
   the text's right half. Case: `accept-cm-2-study-look-1000`, both
   browsers. This is item 2's layout: the behaviour is documented, but it
   diverges from the study.
6. **In Chromium, the first press on a just-posted comment's tag is
   unreliable.** To reproduce: post a comment (⌘⌥M, ⌘↵), press Escape,
   then click its tag right away. In 5 of 9 Chromium runs, the press did
   nothing (the selection menu's "…" shows instead) or the tag was
   replaced under the press ("element is not attached"). Firefox never
   showed it. Cases: `accept-cm-2n-{heading,list-item,two-blocks}`
   (neighbours). The builder's note says the press redraws the tag, which
   fits.

### Verdicts

- **Item 1: passes with a neighbour failing, and fails on attachments.**
  The comment decoration now renders in the other pane, both ways, both
  browsers, unread in blue. Attachments added while the note is shared do
  not cross (recorded open). Reactions do not cross and a joiner's reply
  closes its card (neighbours).
- **Item 2: passes with failures.** The layout, aesthetic, tag, card, ink
  and amber at 1400 follow the study, in light and dark, and the nested
  replies, Markdown composer and reactions are married in. Escape is not
  document-wide (the item's keys), and the panel at 1000 departs from the
  study.
- **Item 3: passes as asked.** It was a decision, recorded with its
  reasons and costs.
## files-collab (2026-11-04)

Acceptance pass on `wip/files-collab` at 06661b5e, done without reading
the stream's code. Own dev server on 5216; two browsers on one share
(`t.host()` / `t.peer()` through the relay; the link pasted into the
title bar); real keys and clicks. Cases are `accept-fc-*` in
`scenarios/accept-files-collab.scenario.mjs`. Final full run: both browsers,
2 workers, `--acceptance`: 30 of 32 non-open passed. The 2 failures
were in my test code, not the editor (below); after fixing them, both
cases passed when re-run in both browsers. The 3 cases marked `open`
fail in both browsers on the findings below. Shots are light only, at 50%, in
`shots/m4-accept-files-collab-*.png`.

The caret checks measure the drawing independently: the x of the
character's edge comes from my own DOM `Range` over the owner's drawn
`.cm-line`, not from the test surface's `charX`. In every case that
reached that check, the bar stood within 1.5 px of the edge.

### Item 1: suggested files (`hello.md`, `test.py`, by a commenter)

| what was done | Chromium | Firefox | case | shots |
|---|---|---|---|---|
| As reported: the guest types ```` ``` ```` `hello.md`, its text, "+" `test.py`, its text (straight after naming each). Both sides show one window with tabs `hello.md` \| `test.py`, and the owner's is marked suggested (no card). The guest's caret is checked at the end of test.py and 6 to the left (14): the owner reports the same path, line and column, and draws it on the character's edge. The owner presses ✓ (one ✓ for the group). Both notes hold both fences. Each tab pressed on each side keeps `hello.md` \| `test.py`. Both files are in the vault. | pass | pass | `accept-fc-1-hello-test` | `1-owner-caret-light-chromium`, `1-guest-caret-light-chromium`, `1-accepted-light-firefox` |
| Neighbour: the guest presses `hello.md` and puts the caret at 2:10 (column read off the guest's DOM). The owner shows hello.md and draws the caret at 2:10, on the edge. | pass | pass | `accept-fc-1n-caret-other-tab` | |
| Neighbour: the owner presses × on the two files. Fences leave both notes, no file is written, no window is left. | pass | pass | `accept-fc-1n-reject-both` | |
| Neighbour: the first file made with `/code`, then "+" `test.py`. The tabs, the caret, ✓, the files and the tab names are as above. | pass | pass | `accept-fc-1n-slash-command` | |

The "text" | "text" names did not reproduce with the exact names, at the
maintainer's pace, in either browser (the builder's note also records
item 1.3 as not reproduced).

### Item 2: a removed file reference gets ✓ and ×

| what was done | Chromium | Firefox | case | shots |
|---|---|---|---|---|
| As reported: the owner writes a named fence. The commenter clicks into its code, Ctrl+A, Backspace, Backspace, which removes the fence. The owner sees the fence's code and name struck, with one ✓/× after the code. The commenter sees no ✓/×. ✓ removes the fence from both notes and leaves the file in the vault. | pass | pass | `accept-fc-2-remove-fence` | `2-removal-light-chromium` |
| Neighbour: in a two-file group, the commenter presses × on the second tab. The commenter's note keeps only the first. The owner gets ✓/× and the struck code, and ✓ keeps only the first. But the owner's bar strikes the kept file's tab too (see failures, 3). | open (fails) | open (fails) | `accept-fc-2n-tab-close` | `2n-tab-close-light-chromium`, `2n-tab-close-light-firefox` |
| Neighbour: the removal (field emptied, Backspace) is rejected. The fence comes back in the commenter's note and window, and the file is untouched. | pass | pass | `accept-fc-2n-reject-removal` | |

Not tried: an embed line (`![[file]]`) as the "file reference". I could
not type an embed into the shared note. `keyboard.insertText` gave
literal escaped text (`!\[\[…\]\]`), and typing `![[` opened no menu
within 5 s. I dropped that case rather than spend the budget on it. It
is unclear whether that is the harness or the editor.

### Item 3: the owner's new file in a live note is created, nothing asked

| what was done | Chromium | Firefox | case | shots |
|---|---|---|---|---|
| As reported: live with an editor, the owner types ```` ``` ```` + a new name + text. No proposal or ✓/× is shown on either side. The file is created in the owner's vault, the editor has the fence, and nothing is written in the peer's vault. | pass | pass | `accept-fc-3-owner-new-file` | `3-peer-light-firefox` |
| Neighbour: the same with a commenter joined instead | pass | pass | `accept-fc-3n-with-commenter` | |
| Neighbour: the new file as the second tab ("+") | pass | pass | `accept-fc-3n-plus-tab` | |
| Neighbour: the new file by `/code` | pass | pass | `accept-fc-3n-slash` | |

### Item 4: a peer's caret and selection in a code block

| what was done | Chromium | Firefox | case | shots |
|---|---|---|---|---|
| As reported, both directions (edit link). The peer's caret at the end of line 2 is drawn on the owner at 2:16, on the edge. The peer's Ctrl+Shift+← selection of `alpha` has the same range on the owner and is drawn over "alpha". The owner's Shift+Ctrl+→ selection of `alpha` on line 1 is drawn on the peer the same way. | pass | pass | `accept-fc-4-caret-selection` | `4-selection-light-chromium` |
| Neighbour: a selection across two lines (Shift+↓). It is drawn over `e = 1` / `tw`. | pass | pass | `accept-fc-4n-two-line-selection` | `4n-two-lines-light-firefox` |
| Neighbour: a fence inside a list item. Carets both ways and a selection to the line's end are drawn there. | pass | pass | `accept-fc-4n-fence-in-list` | |
| Neighbour: the peer's caret in a tab the owner does not show. Nothing is drawn in the shown tab. When the owner presses that tab, the caret is drawn at 1:10, on the edge. | pass | pass | `accept-fc-4n-hidden-tab` | |

### Item 5: a suggester's edits in a named fence reach the owner

| what was done | Chromium | Firefox | case | shots |
|---|---|---|---|---|
| As reported: the commenter types " green" inside "red blue", then Enter and "yellow". The owner sees both insertions and ✓/×. ✓ writes `red green blue\nyellow` to the file and both notes. However, the new line is drawn inline on line 1, and the commenter's caret is placed at the base text and not drawn (see failures, 1 and 2). | open (the edits pass, the caret and line checks fail) | same | `accept-fc-5-suggest-in-fence` | `5-owner-inline-line-light-firefox` |
| Neighbour: a deletion (4× Backspace). The owner draws " cut" struck, and ✓ writes "keep". | pass | pass | `accept-fc-5n-delete-in-fence` | |
| Neighbour: the owner rejects " plus". The commenter's text leaves and the file is unchanged. Before the rejection, the caret check fails (failure 1). | open (fails on the caret) | same | `accept-fc-5n-reject` | `5n-caret-owner-light-chromium`, `5n-caret-guest-light-chromium` |
| Neighbour: an edit in the second tab of a group. "0" is drawn in that tab on the owner, ✓ writes it, and the first file is untouched. | pass | pass | `accept-fc-5n-second-tab` | |

### What failed or looked wrong, ranked

1. **The suggester's caret inside a fence with its own pending text is
   misplaced on the owner and not drawn** (the cursor API, inside a
   fence; the same symptom as the report's 1(2), "several characters to
   the left"). Steps: the owner writes a named fence `as is`. The
   commenter clicks into it, presses End and types ` plus`. The commenter
   reports `self.fence` 1:10. The owner's `live.carets` places the
   commenter at **1:5** (before the pending ` plus`), and `drawnCarets`
   is `[]`: no bar is drawn for the commenter at all. Likewise after a
   suggested new line: the commenter is at 2:6 and the owner places it
   at 1:8. Seen in both browsers, every run. Cases:
   `accept-fc-5n-reject` (neighbour), `accept-fc-5-suggest-in-fence`
   (the item's own case). The builder's 1.2 fix (`showHeldCaret` by
   character count) covers carets in a suggested *new* file. It does not
   cover a suggestion inside an existing fence. The note's claim that
   the two sides report the same line and column holds only without
   pending text.
2. **A suggested new line inside a fence is drawn inline.** On the
   owner, "yellow" typed on a new line appears on line 1 after "blue".
   The window has one line (the gutter shows 1 only), so the owner
   cannot see that it is a new line. The accepted text is right. The
   ✓/× pill also sits mid-line after "green", which splits "red green |
   blue". Case: `accept-fc-5-suggest-in-fence` (the item's own case),
   both browsers. Shot: `5-owner-inline-line-light-firefox`.
3. **Removing one tab of a group strikes the whole bar on the owner.**
   Steps: the owner makes a group `keep.md` + `drop.py`, and the
   commenter presses × on `drop.py`'s tab. On the owner, the kept tab's
   label is struck too. Computed `line-through` reaches both labels. In
   Firefox the shown tab's field (an `<input>`) is not drawn struck, so
   only the kept file looks removed. The result after ✓ is right. Case:
   `accept-fc-2n-tab-close` (neighbour). Shots: `2n-tab-close-*`.
4. Low: once in Chromium (the first run of `accept-fc-1-hello-test`),
   the ✓ was detached between being found and being pressed. It looked
   like a redraw under the press. It did not recur in 4 later runs.
   `pressAgain` now retries and logs it; no retry was logged since.
5. Observation, not a failure: the owner's suggested window switches to
   the tab the guest is typing in, with no press by the owner. This is
   the builder's documented decision ("the window shows the fence being
   typed in").

Two failures on the test side, fixed in my cases and not the editor's:
a `[0].accept` read racing the last ✓, and the selection text read one
frame early (Firefox).

### Verdicts

- Item 1: **passes as asked**. The exact report (`hello.md`, `test.py`)
  did not reproduce, and all three neighbours pass.
- Item 2: **passes with a neighbour failing**: the kept tab is struck
  when one tab is removed (3).
- Item 3: **passes as asked**, and all three neighbours pass.
- Item 4: **passes as asked**, and all three neighbours pass.
- Item 5: **passes as asked for the edits** (they appear, ✓ and × work).
  The same case fails on the drawing of a new line (2) and on the cursor
  API (1). The cursor API is part of the items' requirement, so the
  stream as a whole has 1 as its top open finding.

## text-and-chrome (2026-11-04)

Acceptance pass on `wip/text-and-chrome` at 47df482e, own dev server
(port 5219), cases `accept-tc-*` appended to
`scenarios/accept-text-and-chrome.scenario.mjs` (13 cases), run with
`--acceptance --browser both --workers 2`. Result: 11/13 pass in each
browser (after a case fix rerun of the toolbar neighbours); the 2
failing cases fail on neighbours only, the same way in
both. The flash cases use their own `MutationObserver` and a per-frame
row count, not the test surface's `watchChrome`. Shots:
`shots/m4-accept-text-and-chrome-*.png` (50%, all under 100 KB).

### Item 1: `--` and `...`, configurable, undo sticks

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Both on in the settings file; `one -- ` made a dash on the space; Ctrl+Z gave `one -- ` back; typing on kept it | pass | pass | `accept-tc-typography-as-asked` | `typography-on-light-chromium` |
| `wait...` made `…`; Ctrl+Z, typing on: dots kept | pass | pass | same | same |
| Inline code `` `x... -- y` ``: untouched (on and off) | pass | pass | same | same |
| Both off: `off -- and... done` as typed | pass | pass | same | `typography-off-light-firefox` |
| n1: after an undo, a later `--` is still replaced | pass | pass | `accept-tc-typography-neighbours` | |
| n2: Backspace right after the dash gives the hyphens back, kept | pass | pass | same | |
| n3: `a --> b and <!-- c` with the dash on | **fails** (`a —> b and <!— c`) | **fails** | same | `typography-arrow-light-chromium` |
| (n3b) a dash in a list item and a heading | pass | pass | same | |

### Item 2: no emoji icons

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Selection menu, block menu (Ctrl+/), every slash row, callout kinds, palette commands, link popover: no emoji (regex over the whole menu text) | pass | pass | `accept-tc-icons-every-menu` | `icons-selection-light-chromium`, `icons-slash-light-firefox`, `icons-callout-light-chromium`, `icons-palette-light-chromium` |
| n1 file tree, n2 code block toolbar, n3 table block menu | pass | pass | same | `icons-table-light-firefox` |

Seen: monochrome glyphs throughout; callout kinds are glyphs on tinted
squares, not emoji.

### Item 3: a nested list's type, the parent kept

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Nested numbered list under item 1; caret in it; the gutter's block-action button clicked; "Nested list to bullets" clicked: nested is bullets, parent still 1-2-3 | pass | pass | `accept-tc-nested-kind-by-mouse` | `nested-menu-light-chromium` |
| The selection menu on the nested item: no list-kind row (the block menu is the mechanism; the item asks for either) | as built | as built | same | |
| n1: a task sublist (test.md) to numbers, parent tasks kept | pass | pass | `accept-tc-nested-kind-neighbours` | |
| n2: three levels, the middle one to tasks: the bottom one turns to tasks too | **fails** | **fails** | same | `nested-three-levels-light-firefox` |
| n3: `> - quoted` / `- deeper` in a quote: Ctrl+/ offers only quote actions (Unwrap quote, Callout, Paragraph...), no list kind at all | **fails** | **fails** | same | `nested-quote-light-firefox` |

### Item 4: `editor.css`, a vault file

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| `styles/look.css` made in the title bar, typed in the code view, saved; `editor: css: styles/look.css` in the settings file: the title turns blue, list text spaced | pass | pass | `accept-tc-css-as-asked` | `css-styled-light-chromium` |
| n1: a reload keeps it | pass | pass | same | |
| n2: a missing path: the note as before, the save dot says "styles/nothing-here.css not found" | pass | pass | same | `css-missing-light-firefox` |
| n3: the setting emptied: styles gone without a reload | pass | pass | same | |

### Item 5: the player bar gone

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| YouTube card pressed: loaded, no `.ezco-mde-player-bar`; Escape gives the card back (stop) | pass | pass | `accept-tc-player-bar-gone` | `player-loaded-light-firefox` |
| ↓ into the card, Backspace: the line removed, the next kept | pass | pass | same | |
| n1: the explicit `![title](url)` form loaded: no bar | pass | pass | same | |
| n2: a player made by `/embed`: no bar | pass | pass | same | |

### Item 6: "Show player" an icon on the input's line

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Spotify player removed by its ×; caret in the link: popover has no words, a framed-play icon titled "Show the Spotify player in the note again" on the input's line; clicked: player back | pass | pass | `accept-tc-popover-player-icon` | `popover-icon-light-chromium` |
| n1: a google.com link: no player icon shown | pass | pass | same | |
| n2: the youtu.be link in a sentence: no player icon (Chromium); no popover reached by the arrows (Firefox, the case's caret walk) | looked | looked | same | |
| n3: dark: the icon drawn | pass | pass | same | `popover-icon-dark-firefox` |

### Item 7: toolbar confirmations in the dropdown

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Ctrl+P, a long file name, the `Delete "…"` row clicked: field says "Delete?", rows `Delete "<whole name>"` (selected) and "Keep it", focus in the field, rows read whole; "Keep it" clicked keeps; Enter deletes | pass | pass | `accept-tc-toolbar-confirm-as-asked` | `toolbar-asked-light-chromium` |
| n1: 600 px wide: the row wraps, whole, inside the window | pass | pass | `accept-tc-toolbar-confirm-neighbours` | `toolbar-narrow-light-firefox` |
| n2: "Clear vault": asked in the list, focused, with the counts; Escape keeps it (its "no" is "Cancel", a delete's is "Keep it") | pass | pass | same | `toolbar-clear-light-chromium` |
| n3: a `?tabs` pane's field asks in its own list | pass | pass | same | |

### Item 8: no flash in the outline (or any panel)

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| test.md, outline, file tree (Ctrl+Shift+E) and comments (Ctrl+Shift+M) open; typing and Backspace in a heading: 0 elements removed in any panel, every outline element the same one, never fewer than 14 rows in any frame (~70-120 frames) | pass | pass | `accept-tc-outline-no-flash-as-asked` | `outline-typed-light-chromium` |
| The same in a `?tabs` pane | pass | pass | `accept-tc-outline-no-flash-in-tabs` | |
| n1: a new `## ` heading typed: nothing re-created; Backspace at its start (merging it into the heading before): its row and the merged row re-created, no frame with fewer rows | pass (note) | pass (note) | same | `outline-tabs-light-firefox` |
| n2: the peer types in the shared note's title: host and peer outlines patched in place | pass | pass | `accept-tc-outline-no-flash-peer-types` | `outline-peer-light-firefox` |

### What failed or looked wrong, ranked

1. **Neighbour, item 3: a list inside a quote has no list kind in the
   block menu.** sharing.md, a fresh line, type `> - quoted`, Enter,
   Tab, `deeper`, Ctrl+/: the menu is the quote's (Unwrap quote,
   Callout, Paragraph, Comment, Fold, Delete); neither the nested list
   nor the quoted list can change type. Both browsers.
   `accept-tc-nested-kind-neighbours` (n3).
2. **Neighbour, item 3: converting the middle level converts the levels
   under it.** `- top` / `  - middle` / `    - bottom`, caret in
   "middle", Ctrl+/, "Nested list to tasks": written
   `  * [ ] middle\n    * [ ] bottom`. The builder's note says this is
   by design ("converted with the lists inside it"); a reader asking for
   one level gets two. For the lead to decide.
   `accept-tc-nested-kind-neighbours` (n2).
3. **Neighbour, item 1: with the dash on, `-->` and `<!--` are
   replaced** (`a —> b`, `<!— c`). Off by default, so only for those
   who turn it on; the docs list these as the reason for the default,
   but an arrow or an HTML comment typed with the setting on still
   breaks. `accept-tc-typography-neighbours` (n3).
4. Minor, item 7: the "no" row is "Keep it" for a delete and "Cancel"
   for Clear vault (README says the act and its "no"; the words
   differ).
5. Minor, item 8: merging a heading into the one before re-creates two
   outline rows (same frame, no visible gap). Not a flash; recorded.
6. Incidental (not this stream's): Chromium's OPFS `*.crswap` file of a
   just-made note shows as a file in the title bar's results
   (`accept-notes/….md.crswap`). And in test.md, Enter after the title
   (which ends in inline code) carries the code mark into the new line:
   `- top` typed there became `` `- top` ``.

### Verdicts

- **Item 1: passes with a neighbour failing** (rank 3).
- **Item 2: passes as asked.**
- **Item 3: passes with neighbours failing** (ranks 1, 2).
- **Item 4: passes as asked.**
- **Item 5: passes as asked.**
- **Item 6: passes as asked.**
- **Item 7: passes as asked** (rank 4 cosmetic).
- **Item 8: passes as asked.**

### The builder's note, checked against this

Holds: replacements off by default, never in inline code, undo and
Backspace stick; no emoji in the menus; the block menu as the nested
mechanism, parent kept; the sheet applied, followed on save, a missing
file said on the save dot; no bar, the × and Escape kept; the popover's
icon on the input's line with a title; questions as rows with the act
selected; outline patched in place, panels still. Stale: "Open, and for
the lead" still says the replacements "are on", but 7b5fb6a5 and
docs/settings.md make them off. Not in the note: rank 1 (lists in a
quote), rank 3 (`-->`).
## finish (2026-11-04)

Branch `wip/finish` at 1bbe4157, dev server on 5215, 2 workers, both
browsers, `--acceptance`. Cases: `scenarios/accept-finish.scenario.mjs`,
`accept-fn-*`. Shots: `docs/agent-2026-10-26/shots/m4-accept-finish-*.png`
(light, 50%).

### Item 1: a selection made while a joined note starts; the twin press

| What was done | Chromium | Firefox | Case | Shot |
|---|---|---|---|---|
| Joiner (edit) pastes the link, Enter; at the first frame (input held) double-clicks a word and types a new one | pass | pass | `accept-fn-select-at-join-dblclick` | `item1-dblclick-peer-light-firefox` |
| Host turns task A's text into B's while the joiner presses B's box (x4 runs each) | pass 4/4 (nothing ticks) | pass 4/4 (nothing ticks) | `accept-fn-twin-press` | `item1-twin-peer-light-chromium` |
| Neighbour: the same double-click as a commenter | pass (host: one suggestion, word struck + new; commenter shows it once) | pass | `accept-fn-select-at-join-comment` | - |
| Neighbour: word selected by keys during the hold (click, End, ←, Ctrl+Shift+←, type) | FAIL | FAIL | `accept-fn-select-at-join-keys` | `item1-keys-selection-lost-light-chromium` |
| (control for the above: the same keys once live and idle) | pass | pass | `accept-fn-select-at-join-keys-settled` | - |

### Item 2: several concurrent shares per editor

| What was done | Chromium | Firefox | Case | Shot |
|---|---|---|---|---|
| Host shares sharing.md to A, opens test.md, shares it to B (`t.side('peer-b')`). A keeps its note and session, sees the host "owner · elsewhere in the share"; B sees the host here. Host and B type in test.md. Host back on sharing.md: live, A sees it here, B "elsewhere"; host and A type. From each peer's side, after each step: none of the other note's words (nor its seed text). Host detail: "Also shared: test.md · 1 peer · live, away". Host reload (seeds kept, as a real reload): two shares, live on sharing.md, A gets new words; test.md live with B's earlier words, B gets new words; nothing crossed | pass (3/3 runs) | pass (3/3) | `accept-fn-two-shares-asked` | `item2-peer-a-elsewhere-light-chromium`, `item2-host-also-shared-light-firefox`, `item2-host-after-reload-light-firefox`, `item2-peer-b-after-reload-light-chromium` |
| Neighbour: peer A a commenter, suggesting while the host is on test.md; the host back sees it; B never | pass | pass | `accept-fn-two-shares-commenter-a` | - |
| Neighbour: peer A reloads while the host is on test.md: back on sharing.md, live, its words kept; nothing of test.md | pass | pass | `accept-fn-two-shares-reload-a` | - |
| Neighbour: a joiner holding two links (sharing.md, then test.md where peer B already is, host on test.md) | FAIL 3/3 (1 more run stopped early: the host's `idle` held by `comments`) | FAIL 2/3 | `accept-fn-two-shares-joiner-two-links` | `item2-joiner-two-links-light-firefox` |

### Item 3: blind keys after Enter on a share link

| What was done | Chromium | Firefox | Case | Shot |
|---|---|---|---|---|
| Commenter pastes the link, Enter, types at once: field says "Joined as a commenter: click into the note to suggest"; no keys in either note | pass | pass | `accept-fn-blind-keys-comment` | `item3-commenter-word-light-chromium` |
| Editor pastes the link, Enter, types at once: keys in the note once on both sides | FAIL | FAIL | `accept-fn-blind-keys-edit` | `item3-editor-keys-lost-light-firefox` |
| Neighbour: read link, the same: "Joined to read: the note takes no typing" | pass | pass | `accept-fn-blind-keys-read` | - |
| Neighbour: commenter then clicks into the note and types: one suggestion on the host | pass | pass | `accept-fn-blind-keys-comment-click` | - |
| Neighbour: editor's blind keys hold an Enter (two paragraphs) | FAIL | FAIL | `accept-fn-blind-keys-edit-enter` | - |

### Item 4: the preview target; a peer typing a URL

| What was done | Chromium | Firefox | Case | Shot |
|---|---|---|---|---|
| Host types a `https://preview.example.com/…` URL on its own line: the card ("ezco harness · The harness's own page") | pass | pass | `accept-fn-preview-fixture-card` | - |
| Peer types such a URL live, 6 keys per live change: host asked once, for the whole URL; both draw the card | pass | pass | `accept-fn-preview-peer-typed` | `item4-host-card-light-chromium` |
| Neighbour: peer pastes the URL | pass (asked once) | pass | `accept-fn-preview-peer-pasted` | - |
| Neighbour: peer types a wrong ending, Backspace x5, types the right one | pass (asked only for the final URL) | pass | `accept-fn-preview-peer-retyped` | - |

### What failed or looked wrong, ranked

1. **An editor's keys typed at once after Enter on a share link are lost**
   (item 3 itself, both browsers, every run). Steps: host shares sharing.md
   with edit rights; peer clicks the title bar's field, pastes the link,
   presses Enter, types `blindxxxx` right away. Result: nothing in the peer's
   note, nothing on the host, the field shows `sharing.md`, no word in it
   (`toolbar.status` null), focus ends in the note. Typing a moment later
   (at the first frame) works, which is what the stream's own case
   `finish-blind-keys-edit-first-frame` tests. The commenter half works.
   Cases: `accept-fn-blind-keys-edit`, `accept-fn-blind-keys-edit-enter`.
2. **A joiner holding two links does not go live on the second when that
   share already has a peer** (item 2 neighbour, 5 of 6 runs). Steps: host
   shares sharing.md, joiner J joins; host opens test.md, shares it; peer B
   joins (live); J pastes the test.md link. J shows test.md and holds two
   shares, but `live.on` stays false, `people` empty, for 10 s and more
   (once it went live just after 10 s); J's words in test.md never reach B.
   With the host on test.md this is not the "host away" case the note
   lists as open. In one of the three Chromium failures it was peer B
   (joining test.md, the host there) that did not go live within 10 s, and
   J then did. Case: `accept-fn-two-shares-joiner-two-links`.
3. **A selection made with keys while the joined note starts is lost**
   (item 1 neighbour, both browsers, every run). Steps: joiner (edit)
   joins; at the first frame, while its input is held, clicks past the end
   of `Before zebraX after.`, End, ← x7, Ctrl+Shift+←, types `lionY`.
   Result on both sides: `Before zebraXlionY after.` (the caret moves are
   kept, the selection is not). The same keys once live give
   `Before lionY after.` (`-keys-settled`). The double-click selection
   works. Case: `accept-fn-select-at-join-keys`.
4. **Seen once, not reproduced (Chromium):** after the host's reload, the
   words the host typed into test.md's first paragraph (click its last
   line, End, type) landed at the paragraph's start on both sides; the
   host's own caret was drawn at the end. 4 later runs (with an assertion
   added) put them at the end. Shot: `item2-peer-b-after-reload-light-chromium`.
   Case: `accept-fn-two-shares-asked`.
5. **Harness, not the editor:** with `t.host()`, whose seeds are written
   again on every load, test.md comes back from a reload as another live
   note (no peer B words, B gets nothing). The stream's note lists this.
   `accept-fn-two-shares-asked` uses a host whose seeds are written once.
6. Minor: in `accept-fn-twin-press` the joiner's press on B's box never
   ticked it (4/4 runs, both browsers). The item allows "ticks or nothing";
   a person may still find a press that does nothing odd.

### Verdicts

- **Item 1: passes with a neighbour failing.** The double-click typed over
  at the join and the twin press pass; a keyboard selection made during
  the hold is lost (failure 3).
- **Item 2: passes with a neighbour failing.** Everything the item asks
  passes in both browsers, including nothing of either note reaching the
  other share's peer and the host's reload. A joiner taking a second link
  into a share that already has a peer does not go live (failure 2).
- **Item 3: fails.** The commenter's word in the field is there; an
  editor's keys typed at once after Enter are dropped silently (failure 1).
- **Item 4: passes as asked**, neighbours included.

Builder's note checked against this: its item 3 verification covers the
editor only at the first frame, which is why failure 1 was not caught; its
item 2 "open" list does not cover failure 2 (the host was on the note).
## presence-selection (2026-11-04)

Acceptance pass at `ac90b468`. Own dev server on port 5220. Two
browsers on one share (`t.host()` on `?ws`, `t.peer()` on `?join&ws`,
the link pasted into the title bar), plus a third person for one
neighbour. Cases are in `scenarios/accept-presence-selection.scenario.mjs`
under "Acceptance pass", names `accept-ps-*`. Final run, both browsers,
2 workers (`tmp/accept-ps/final`): 20 ok, 2 open (both Chromium), 0
failed. Each case checks the other side's `live.drawnSelections`
against the mover's own selection (same `from`/`to`, same text, drawn in
boxes), the mover's caret drawn at the head, the tint visible and in the
same rgb as the mover's caret, and the drawing gone after the mover
collapses. Shots are in `shots/m4-accept-presence-selection-*` (50 %).

### Item 1: peers' selected ranges

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Paragraph: peer Shift+→ over a word, host drags over two words, host Shift+← backwards, peer drags backwards; each collapsed | ok | ok | `accept-ps-1-paragraph` | `1-paragraph-{chromium,firefox}` |
| List items: host Shift+→ in item 1, peer drags in item 2, peer Shift+← in item 3, host drags backwards in item 3 | ok | ok | `accept-ps-1-list-item` | |
| Across blocks: host Shift+↓ ×3 from item 1, peer drags from item 3 up into the heading, peer Shift+↓ ×2 from the heading, host drags heading → item 2 | ok | ok | `accept-ps-1-across-blocks` | `1-across-blocks-{chromium,firefox}` |
| Fence (peer wrote it, 3 lines): host Shift+→ over a word, then Shift+↓ onto the next line; peer drags on line 3 | ok | ok | `accept-ps-1-fence` | `1-fence-{chromium,firefox}` |
| Through a fence by a drag (paragraph above → below) | ok | ok | `accept-ps-1-fence` | `1-through-fence-drag-chromium` |
| Through a fence by keys: peer Shift+↑ ×5 from below, host Shift+↓ ×5 from above | **fails**: the selection stops at the fence | ok | `accept-ps-1-fence` (open) | `1-through-fence-keys-stuck-chromium`, `1-through-fence-keys-firefox` |
| Neighbour: double-click a word, triple-click an item, Ctrl+Shift+→ ×3 | ok | ok | `accept-ps-1n-click-selections` | |
| Neighbour: host holds a selection while the peer types before it, then inside it | ok (the range moves with the text and grows to take in what was typed) | ok | `accept-ps-1n-held-while-other-types` | `1n-held-while-typing-chromium` |
| Neighbour: three people. Host and peer select at once; carol sees both | both are drawn; **same colour in 4 of 12 runs** | same | `accept-ps-1n-three-people` (open) | `1n-three-people-one-colour-firefox` |

### Item 2: Footnote in the selection menu

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| New note. Drag over "according to the almanac of 1890", click the selection button, click Footnote. Checked the Markdown and the demo's "Live Markdown output" (they match), then reopened the note from the vault (same bytes; drawn as reference 1 and note 1) | ok | ok | `accept-ps-2-footnote` | `2-footnote-menu-firefox`, `2-footnote-reopened-{chromium,firefox}` |
| Neighbour: a footnote in paragraph 2 first, then one in paragraph 1 | ok (labels are distinct, drawn refs are 1, 2 by first use, round-trips) | ok | `accept-ps-2n-second-footnote-before` | `2n-two-footnotes-chromium` |
| Neighbour: selection holding **bold** and *italic*, plus the space before it (selected by keys) | ok (`[^1]: see **Smith** and *Jones* for more`, the reference on the word before, round-trips) | ok | `accept-ps-2n-marks-kept` | |
| Neighbour: live, the peer makes a footnote in list item 1 | ok (both sides hold `in [^1], unless` and the definition; the list is intact; the host's Live Markdown output has it) | ok | `accept-ps-2n-list-item-live` | `2n-list-item-live-peer-chromium` |

The note's decision on Citation is that it is not offered. A footnote
is a syntax the editor reads. A citation (Pandoc's `[@key]`) needs a
bibliography source, which the editor does not have, so a "Citation"
item would just be a footnote under another name. This is reasoned and
matches what I saw: the menu offers Footnote and Comment under "More",
and no Citation.

### What failed or looked wrong, ranked

1. **Chromium: Shift+↑/↓ cannot extend a selection through a fence**
   (item 1 itself, "Shift+arrows … through one"). Steps: put a
   paragraph, a 3-line fence and a paragraph in the shared note. Put the
   caret mid-paragraph below the fence and press Shift+↑ five times. The
   selection stops at the start of that paragraph ("After … "). Pressing
   Shift+↓ from the paragraph above stops at the fence too (the range is
   606-617, "the code.\n"). In Firefox both directions run through the
   fence. A drag through it works in both browsers. The other side draws
   whatever is selected, so this is the editor's keyboard selection
   around a fence in Chromium, not the drawing. One small mismatch
   comes with it: a range ending at the fence's first position (617) is
   drawn as ending at the paragraph's end (615), with the caret at 617.
   Case: `accept-ps-1-fence` (open, Chromium).
2. **A third person often sees two people in one colour** (neighbour).
   Steps: host shares and peer and carol join. Host drags over "command
   palette" and peer drags over "Show who wrote what". On carol's page
   both carets, both tags and both tints were the same colour (blue in
   Firefox, orange in Chromium) in 4 of 12 runs. In other runs the two
   colours were close (orange next to brown-orange). The item asks for
   "the range in the peer's colour", and with three people that colour
   does not say whose range it is. The cause looks like presence's hue
   assignment from a small palette, which is older than this stream.
   Case: `accept-ps-1n-three-people` (open).
3. **The footnote reference sits after a space when the selection did
   not include it** (item 2, looks wrong). If a drag selects the words
   but not the space before them, the result is `day [^1] and falls.`,
   drawn as "day ¹ and falls". This follows the README's rule ("a space
   selected before it goes with it, one after it stays"). But a drag or a
   double-click almost never includes the leading space, so the common
   result has a detached superscript. Case: `accept-ps-2-footnote` (log),
   shot `2-footnote-reopened-*`.
4. **Footnote definitions listed in creation order, not number order**
   (neighbour, cosmetic). Make paragraph 2's footnote first, then
   paragraph 1's. The note ends with "2. late…" above "1. early…"
   (`[^1]` is paragraph 2's label, `[^2]` paragraph 1's). It is valid
   Markdown and round-trips, and matches the README's "definitions kept
   where written". Still, the editor's list reads 2, 1. Case:
   `accept-ps-2n-second-footnote-before`, shot `2n-two-footnotes-chromium`.
5. Incidental, not this stream's: (a) in a fence, a peer's name tag sits
   over the next line's code (shot `1-fence-firefox`: "OP_H44kY" over
   line 3's "= beta"). (b) In Firefox, Shift+← across an italic's edge
   takes one extra press (6 presses for 5 characters, logged in
   `accept-ps-1-list-item`). (c) In Firefox, a drag starting on a space
   before plain text that runs into bold stopped at the bold's edge (the
   selection was " see"); the case now selects by keys.

### Verdicts

- Item 1: **passes as asked in Firefox. In Chromium it passes for
  everything except Shift+arrows through a fence (1)**, where the
  keyboard selection, not the drawing, fails. Of the neighbours, click
  selections and a range held while the other side types pass; the
  three-person case fails on colours (2).
- Item 2: **passes as asked** in both browsers: the menu item, the
  Markdown, the Live Markdown output, the round-trip, and Citation's
  decision written down. All three neighbours pass. (3) and (4) look
  wrong but follow the documented rules.

Time: about 1 h.

## self-reference (2026-11-04)

Branch `wip/self-reference` at ee839433 (after the fix round), the demo's
`?ws` on a dev server of its own (port 5222), Linux. The rule tried is the
README's ("A fence naming its own note" row under "What it understands"):
a read-only window on the note's own Markdown, its body never shown nor
filled, keys dropped, the name following Save as and Rename, each side's
own copy live. New cases `accept-sr-*` in
`scenarios/accept-self-reference.scenario.mjs`. Final run:
`--grep accept-sr- --browser both --workers 2 --acceptance`: 16/20 pass;
2 cases fail in both engines (4 runs), Chromium and Firefox agree
everywhere. Shots `docs/agent-2026-10-26/shots/m4-accept-self-reference-*.png`
(50 %, light).

### The item: a note naming itself in a fence

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Under the list, "```" typed, `shar` in the field: the note is offered (first row, `sharing.md` with its line-2 match); Enter. The window shows the note's source, read-only, its own fence one line of it; the note's fence empty | pass | pass | `accept-sr-search-follow-drop-reopen` | `search-light-chromium` |
| Typed in a list item of the note: the window shows the words | pass | pass | same | `follows-light-firefox` |
| In the window: letters, Enter, Ctrl+A Delete, a paste, Ctrl+Z twice: the note unchanged, the window still the note | pass | pass | same | `keys-dropped-light-chromium` |
| Saved, opened three times from the title bar: the file the same size each time, the fence empty | pass | pass | same | |
| Pasted: a paragraph, a self-fence with two body lines (one `# not a heading`), a paragraph: the body dropped, the paragraphs kept; two opens, the size kept | pass | pass | `accept-sr-paste-chunk-with-body` | |
| Loaded from a file with a stale body (another tool's write), then the heading edited: the body written back once as read, one self-fence, two opens keep the size | pass | pass | `accept-sr-loaded-body-then-edited` | `loaded-light-firefox` |
| The same: the stale body is not shown in the window (README: "never shown") | **fail** | **fail** | same | |
| A region typed in the field, `sharing.md#L5-L7`: three lines from the heading, read-only, the field naming them; typing in the heading shows in the region's first line; keys in it dropped; an open keeps the size and the three lines | pass | pass | `accept-sr-region-typed-in-field` | `region-light-firefox` |
| A self-fence named in the field, then Rename (title bar), typed in the heading (the window follows), then Save as: each time the fence names the new path, the window is the note's own; the renamed note still names itself; nothing made at `sharing.md`; opening each leaves both sizes as they were | pass | pass | `accept-sr-rename-then-save-as` | `saved-as-light-chromium` |
| A live share joined after the self-fence was made: the peer's window shows its copy; the peer's keys in its window reach neither side; the host types in the heading and the peer in item 1: both windows show both words; the host's file has both words and one self-fence | pass | pass | `accept-sr-live-joined-with-self-fence` | `live-host-light-chromium`, `live-peer-light-firefox` |
| Nesting: a self-fence typed in a quote (`> ` then "```"), another in a new list item: two windows, both the note's own and read-only; two opens keep the size and both windows | pass | pass | `accept-sr-nested-in-quote-and-item` | `nested-light-chromium` |
| The same: both written empty | **fail** | **fail** | same | |

### Neighbours (three)

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Two notes naming each other (`ping` holds a fence of `pong`, `pong` of `ping`), each opened three times in turn: `pong` grows once (47 to 227 chars: `ping` read into it, two levels), then neither changes | pass | pass | `accept-sr-n-two-notes-name-each-other` | `ping-pong-light-firefox` |
| "+" on a self-fence's tab bar, `sharing.md#L5-L7` in the new tab: one window, two tabs, both self, both empty in the note; saved and opened, the size kept | pass | pass | `accept-sr-n-plus-tab-second-window` | `plus-tab-light-chromium` |
| `./sharing.md` pasted with a body: recognised as the note's own (read-only window on the source), three opens the same size | pass | pass | `accept-sr-n-dot-slash-path` | `dot-slash-light-chromium` |

### What failed or looked wrong, ranked

1. **A self-fence inside a quote or a list item is written with a blank
   body line** (the item, nesting). Under the list, `> ` and "```", the
   field `sharing.md`, Enter; then a new list item, "```", the field
   `sharing.md`, Enter. The Markdown (and the file) says

       > ```sharing.md
       > 
       > ```

   and `   ```sharing.md` / `   ` / `   ```` in the item, where the
   top-level one is "```sharing.md" then "```" on the next line. It does
   not grow (two opens keep the size), so it is cosmetic in the file, but
   it is not "written empty". Not checked whether any empty fence in a
   container does the same (the serializer) or only a self-fence.
   `accept-sr-nested-in-quote-and-item`, both engines.
2. **A stale body read from the file shows in the window** (the item,
   load). A file whose self-fence holds text (another tool's, an older
   editor's): the body is kept as read (right, nothing rewritten), and the
   window, which shows the note's Markdown as the editor holds it, shows
   that body inside its own fence's lines. The README says the body is
   "never shown"; either the window should draw the fence's own lines
   empty, or the README should say a read body is shown as part of the
   source. `accept-sr-loaded-body-then-edited`, both engines.
3. Looked odd, not about this stream: "```" typed in a new, empty list
   item leaves an empty paragraph (`4.  ` then the fence) in the item
   (`nested-light-chromium`); and a Ctrl+A selection made in a window
   stays drawn full-strength after the focus leaves it
   (`live-peer-light-firefox`, the peer's window after the keys step).

### Verdict

- **A note naming itself: passes as asked**, with two small departures
  from the README's rule (ranked 1 and 2: a blank body line written for a
  self-fence in a quote or item; a read body visible in the window). No
  case found the note eating itself or the file growing, in either
  engine, on either side of a share, through Rename and Save as, or
  through the three neighbours.

The builder's note checked after the attempts: its claims (search offers
the path, pasted bodies emptied, read bodies kept as read, keys dropped,
one level of nesting, the name following Save as and Rename, each side's
own copy live) match what was seen, except "its body is never shown" for
a read body (2) and "one made in this editor is empty" inside a container
(1).

## eznote (2026-11-04)

Branch `wip/eznote` at 6430c180 (after the fix round). The Tauri app, not
the demo, so no scenario matrix: each case below is a command line run by
hand on display :1 against the Linux release build
(`/work/wt/deps/target/release/eznote`, rebuilt from 6430c180 by the
item 2 build), with a fresh `HOME` and a private D-Bus session bus, judged
by exit status, stderr, the `--verbose` log of the running app, window
titles (`xdotool`), the files on disk, and screenshots (`import`, the
window raised). WebKitGTK 2.52.5 only: macOS and Windows untested here.
The code was not read. Shots: `docs/agent-2026-10-26/shots/m4-accept-eznote-*.png` (50 %).

### Item 1: "why the release build took 1 GB"

Vault: the demo's content (the markdown-editor package minus the
snapshot's excludes: 313 files, 7.7 MB) in `~/Documents/eznote`;
`eznote -v Documents/eznote/README.md`; PSS/RSS per process from
`/proc/<pid>/smaps_rollup` (scripts/memory.sh, cross-checked by hand),
sampled every 10 s for a minute after each step.

| What was done | Linux release build | Case | Shots |
|---|---|---|---|
| README open, nothing clicked, 1 min | pass: 3 processes; PSS 368 MiB (app 81, network 27, web 260), RSS 559. The note claims 364 / 543 | `accept-ez-mem-at-rest` | `mem-fence-at-rest` |
| A click into the first ```` ```ts ```` fence, 1 min | as the note says: a 4th process (the TS SharedWorker, 312 PSS) appears at once; total PSS 689, RSS 972 (note: 677 / 954). Diagnostics drawn | `accept-ez-mem-fence-focused` | `mem-fence-focused` |
| Neighbour: a second note with a ts fence (corpus `code.md`) opened by hand-over, its fence clicked | pass: the same worker serves it, no growth (678 PSS) | `accept-ez-mem-second-note` | |
| Neighbour: both tabs closed (no note open at all) | **fails as a user would hope**: the worker stays (296 PSS) and the page grows (312); 721 MiB PSS, 997 RSS with nothing open, for the rest of the session | `accept-ez-mem-all-closed` | `mem-all-closed` |
| Neighbour: `--new-window` on the same vault, a fence clicked there | pass: one more web process (163 PSS), the worker shared; 869 PSS, 1292 RSS for two windows | `accept-ez-mem-second-window` | |
| The Mac plan read as the maintainer: is it five minutes? | partly: steps 1-5 are about five minutes **on the build that showed 1 GB**; "then on this branch's" needs a Mac build of this branch (pnpm install + `tauri build`, tens of minutes) or a release from item 2, which does not exist yet. `pgrep -f 'eznote\|com.apple.WebKit'` also catches every other app's WebKit processes (Activity Monitor's names are the way to tell which are eznote's) | (reading) | |

### Item 2: "Publish signed releases from `mono`"

| What was done | Result | Case |
|---|---|---|
| Read the workflow: secrets, how obtained, what runs where | clear: header lists 2 Tauri + 6 Apple + 3 Azure secrets and 3 variables; the note's "The secrets" says how to get each, step by step (Apple: CSR, Developer ID Application, .p12 base64, app-specific password; Azure: Trusted Signing account, identity validation, profile, app registration, role). macOS on `macos-latest` (universal), Windows on `windows-latest`, Linux on `ubuntu-22.04`; `meta`/`draft`/`publish` on `ubuntu-latest`. The throwaway updater pubkey is called out in the header | `accept-ez-rel-read` |
| Pinned actions exist at the tags they claim | pass: `git ls-remote`: checkout 3d3c42e5 = v7.0.1, tauri-action 1deb371b = action-v1.0.0; every `with:` input the workflow passes is in that tauri-action's action.yml | `accept-ez-rel-pins` |
| `actionlint` 1.7.12 (shellcheck on PATH) | pass: 0 findings on release-eznote.yml | `accept-ez-rel-actionlint` |
| The Linux job's steps locally, under systemd (`pnpm --filter "eznote^..." run build`, then `pnpm tauri build --bundles deb,rpm,appimage --config src-tauri/tauri.release.conf.json` with a fresh `tauri signer generate` key in `TAURI_SIGNING_PRIVATE_KEY`) | partial, as the note says: frontend and release binary built (2 min 10 s compile), deb and rpm bundled, **AppImage failed** (`xdg-open binary not found /usr/bin/xdg-open`: NixOS; the workflow installs `xdg-utils` on Ubuntu, so CI is expected to pass) and the run exited 1 before signing | `accept-ez-rel-linux-build` |
| Neighbour: the same with `--bundles deb,rpm`, then the `.sig`s checked with `minisign -V` against the key's public half | pass: both signatures and trusted comments verified | `accept-ez-rel-sig-verify` |
| Neighbour: what "signed" means on Linux | the deb/rpm/AppImage carry only updater (minisign) signatures; no GPG signature on the deb/rpm. Fine for the updater, but not "signed packages" to apt/dnf. Not stated in the note | (reading) |
| Neighbour: three matrix jobs each with `uploadUpdaterJson: true` into one release | untested and a likely race: each job reads, merges and re-uploads `latest.json`; two jobs finishing together can drop a platform. `publish` then copies whatever is left to `eznote-latest`. Worth a check on the first real run (or merge `latest.json` in `publish`) | (reading) |

### Item 3: the CLI

`scripts/test-cli.sh` against the build: 14 cases, 37 checks, all passed
(exit 0), matching the note. Then by hand (HOME with `notes/` (a vault:
`.vault/`), `notes/sub/deep.md`, `loose/`, `other/x.md`, `stray.md`):

| What was done | Result | Case | Shots |
|---|---|---|---|
| `--version`, `-V`, `-h`, `--help` | pass: exit 0, clap's texts; also without DISPLAY | `accept-ez-cli-help` | |
| Exists, inside a vault: `eznote -v notes/plan.md` (first launch), then `notes/sub/deep.md` (hand-over) | pass: window "eznote — notes", then a new tab `sub/deep.md` in it | `accept-ez-cli-inside` | `cli-inside-notes` |
| Exists, outside any vault: `loose` (folder), `other/x.md` (file), `stray.md` (in HOME) | pass: new windows "eznote — loose" / "— other", `.vault/` written; `stray.md` refused with the `--vault` hint (as documented) | `accept-ez-cli-outside` | |
| Missing, inside: `notes/new-idea`, `notes/v1.2` | the files are made right (`new-idea.md`, `v1.2.md`) in the notes window, **but every other window opens a tab for it too** (below, failure 1) | `accept-ez-cli-missing-inside` | `cli-foreign-tabs-loose` |
| Missing, outside: `nowhere/y.md`; `--create nowhere/y.md` | pass: refused, exit 1, with the `--create` hint; then a new vault and window | `accept-ez-cli-missing-outside` | |
| `--vault notes sub/deep.md`, `--vault notes`, `--vault other notes/plan.md` | pass as documented (PATH is relative to the shell, not the vault, so the first is refused: "…/sub/deep.md is not inside the vault"); a user may expect PATH inside `--vault` | `accept-ez-cli-vault` | |
| `--no-create`, `--create --no-create`, `--no-create --create` (`notes/zz.md`) | pass: refused / refused / created (the last wins). The last one also produced `zz (conflict, … 191440).md` beside `zz.md` (failure 1) | `accept-ez-cli-create-flags` | |
| `--new-window notes/plan.md` | pass: a second "eznote — notes" window | `accept-ez-cli-new-window` | |
| `--read-only notes/plan.md` | pass: window "eznote — notes (read-only)", plan.md byte-identical after; but it later took a tab for `zz.md` sent to another window | `accept-ez-cli-read-only` | `cli-foreign-tab-readonly` |
| Neighbour: `..`: `notes/sub/../plan.md`, `notes/../other/x.md`, `../plan.md` from `notes/sub`, `../notes/sub/deep.md` from `loose` | pass: resolved against the caller's directory, the right vault and note. `notes/missingdir/../plan.md` is accepted too (lexical, where `ls` would fail): harmless | `accept-ez-cli-dotdot` | |
| Neighbour: trailing slash: `notes/`, `notes/plan.md/`, `notes/newdir/`, `--create brandnew/` | pass: folder opened; `plan.md/` accepted as plan.md (lenient); missing folder refused with the `--create` hint; `--create` made a vault with `Untitled-….md` | `accept-ez-cli-trailing-slash` | |
| Neighbour: two launches at once: cold (`notes/plan.md` and `loose/a.md` together, nothing running), then three hand-overs together (`notes/race.md` twice, `loose/race2.md`) | pass on the race itself: one app, the loser handed over; one `race.md`, no conflict file. Failure 1 again: the notes window got a `race2.md` tab, which, clicked, turns into a second `race.md` tab (tooltip `race2.md`) | `accept-ez-cli-race` | `cli-race-foreign-tab` |
| The proposal (m4-eznote-cli.md) | six commands (`new`, `append`, `search`, `links`, `mv`, `export`), each with a use case and why it belongs in a CLI, a "not proposed" list, and how the binary would reach the TS vault code; nothing built beyond `--help`/`--version`. Meets the ask | (reading) | |

### What failed or looked wrong, ranked

1. **A hand-over is opened by every window, not just the one it was for**
   (item 3 itself: "missing, inside a vault", and every option that
   opens a note while other windows exist). Steps: `eznote notes/plan.md`;
   `eznote loose`; `eznote other/x.md`; then `eznote notes/new-idea`.
   The log says "vault …/notes, note new-idea.md in the window main",
   then "the window main-1 shows new-idea.md in a new tab", "the window
   main-2 shows …": the loose and other windows (other vaults) get a
   `new-idea.md` tab, and a note they cannot find there shows as a
   duplicate tab of their own note (`a.md` twice, `y.md` twice). The
   read-only window takes them too. With two windows on the same vault
   (`--new-window`), both open a just-created note and both give it an
   `id:` in the same second: `notes/zz (conflict, 2026-11-04 21.43 191440).md`
   was left in the vault (a stray file in the user's notes). Likely the
   page's open event is emitted to all windows (the fix round's
   `openNote`/`note_shown`). test-cli.sh does not catch it: it never
   looks at the other windows' tabs. Cases `accept-ez-cli-missing-inside`,
   `accept-ez-cli-create-flags`, `accept-ez-cli-race`; shots
   `cli-foreign-tabs-loose`, `cli-foreign-tab-readonly`,
   `cli-race-foreign-tab`.
2. **The TypeScript server never goes away once started** (item 1,
   neighbour). Steps: open README.md, click a ts fence, close every tab:
   721 MiB PSS / 997 RSS with no note open (vs 368 at rest). The fix
   defers the cost; a user who clicks one fence pays the full ~320 MiB
   for the rest of the session, and the vault's `tsconfig.json` still
   makes it the configured project's (open in the note). Case
   `accept-ez-mem-all-closed`; shot `mem-all-closed`.
3. **The AppImage does not build locally, so no Linux updater artifact
   was proved** (item 2): `failed to bundle project: xdg-open binary not
   found /usr/bin/xdg-open`. The note says so; CI installs xdg-utils, so
   this is expected to pass there, but the one updater artifact Linux
   ships is untested. Case `accept-ez-rel-linux-build`.
4. **`latest.json` written by three parallel jobs** (item 2, reading):
   a possible lost update; unproved either way. Case (reading).
5. **The Mac plan is five minutes only for the old build** (item 1):
   measuring "this branch's" build on the Mac needs a build there first,
   and `pgrep -f 'com.apple.WebKit'` sweeps in other apps' WebKit
   processes.
6. Small, the CLI: `--vault DIR PATH` resolves PATH against the shell,
   not DIR (documented, but `eznote --vault ~/notes plan.md` is what a
   user types); `eznote notes/plan.md/` is accepted; without a display
   `eznote notes/plan.md` panics with tao's "Failed to initialize gtk
   backend!" (exit 101) instead of a one-line error.

Incidental, not in the items: opening corpus `code.md` put the caret in
the ts fence's language field (its tab turned into a search box), and
README's paragraphs show their source line breaks as breaks.

### Verdicts

- **Item 1**: passes as asked (the cause is found, measured and matches
  the note within 2 %; the deferral works), with a neighbour failing:
  the server stays for the session once one fence is focused. The Mac
  plan is clear but needs a Mac build of the branch for its second half.
- **Item 2**: passes as asked for what can be proved here (workflow
  readable, secrets and how to get each, pins real, actionlint clean, the
  Linux build and updater signatures verified for deb and rpm); AppImage,
  macOS, Windows, uploads and `latest.json` untested, as the note says.
- **Item 3**: fails: every case resolves and exits correctly, and the
  three neighbours (`..`, trailing slash, two at once) pass, but a note
  opened through the CLI also opens in every other window (other vaults,
  the read-only one), and with two windows on one vault it leaves a
  conflict copy in the user's notes.

### The builder's note, checked against this

The memory table (364 -> 677 MiB), the Linux build's limits (no
AppImage on NixOS), actionlint, test-cli.sh's 14 cases / 37 checks, the
CLI's refusals and their messages: all as claimed. Not in the note: the
worker outliving every fence, the hand-over reaching every window, the
updater-only meaning of "signed" on Linux.

## peer-and-loading (2026-11-04)

Branch `wip/peer-and-loading` at b6508dba, dev server on 5223, codeblock's
demo (`pnpm dev` in `src/typescript/codeblock`) on 5224, 2 workers, both
browsers, `--acceptance`. Cases: `scenarios/accept-peer-and-loading.scenario.mjs`,
`accept-pl-*`. Shots: `docs/agent-2026-10-26/shots/m4-accept-peer-and-loading-*.png`
(light, 50%). Codeblock's snapshot: the editor's own `public/snapshot.bin`
from 5223 (`?snapshot=http://127.0.0.1:5223/snapshot.bin`; CORS allows it).

### Item 1: `?peer=3`, flex-wrapped; 1400 and 1000 wide, typing in each, the carets

| What was done | Chromium | Firefox | Case | Shot |
|---|---|---|---|---|
| Fresh context, `?peer=3` at 1400: three windows in one row (443 px each), all live. Type a sentence at the end of the last paragraph in window 1, 2, 3 in turn (real click and keys); after each, the words once in all three. In each window the two others' carets drawn, inside the window, on their character (`drawnCarets` `rect` vs `charX`, within 1 px). Resize to 1000x1300: two across (472 px) and the third under them (960 px); carets redrawn in place; type again in 3, 2, 1; same checks | pass | pass | `accept-pl-peer3-type-in-each` | `1-peer3-1400-light-{chromium,firefox}`, `1-peer3-1000-light-{chromium,firefox}` |
| Neighbour: `?peer=6` (the most) at 1400x1300: six windows in two rows of three, all live, each hears five; the sixth types, words once in all six; five carets drawn in each | pass | pass | `accept-pl-peer6-the-most` | `1-peer6-1400-light-chromium` |
| Neighbour: `?peer=3`, click the third window's "Peer 2 ×": two windows left side by side, the host hears one peer, the remaining peer's words reach the host | pass | pass | `accept-pl-peer3-close-one` | `1-peer3-closed-one-light-firefox` |
| Neighbour: `?peer=3`, a peer types, reload the page: three windows again, live, the same note in all three, a new sentence typed in the third reaches all once (the earlier words are not kept: the room is made afresh, as the note says) | pass | pass | `accept-pl-peer3-reload` | - |

Seen in the shots: three title bars each with the file field, the others'
avatars and the save dot, "Peer 1 ×", "Peer 2 ×" on the peers, the theme
switch on the first only. Carets at the same spot stack and only the top
label reads (two people at the end of one paragraph; in the six-window shot
four carets stand at the heading's start under one label). After closing a
peer, the one left is renamed "Peer ×".

### Item 2: a visible loading state for the first restore, in the demo and in codeblock alone

| What was done | Chromium | Firefox | Case | Shot |
|---|---|---|---|---|
| Fresh context's first open of the demo: the title bar's line under the field reads "Preparing the vault… 0/339", 25/339 … 339/339 (14-15 distinct counts, only rising, never past the total), then the note; line gone | pass | pass | `accept-pl-first-open-shows-progress` | `2-first-open-preparing-light-{chromium,firefox}` |
| Codeblock's demo alone, fresh context, `?snapshot=<url>`: its toolbar's line counts 0/339 … 339/339 (13-15 counts), then `example.ts` shown; the same link reloaded says nothing | pass | pass | `accept-pl-codeblock-snapshot-shows-progress` | `2-codeblock-preparing-light-{chromium,firefox}`, `2-codeblock-opened-light-chromium` |
| Neighbour: reload the demo part way through the first restore (at 25/339): the next open restores again with its count, to 339/339, and opens `test.md` | pass | pass | `accept-pl-reload-mid-restore` | - |
| Neighbour: codeblock alone with a `?snapshot=` that is not one (a 404 URL) | FAIL (open) | FAIL (open) | `accept-pl-codeblock-bad-snapshot` | `2-codeblock-bad-snapshot-light-{chromium,firefox}` |
| Neighbour: a fresh browser's first open is `?peer=3`: the count shows in the first window, then the room of three opens, live; line gone | pass | pass | `accept-pl-peer3-first-open` | - |

Seen: in the demo the line is the title bar's dropdown row under `test.md`
over an empty note (outline's "DOCUMENT" and the ¶ gutter only); in
codeblock it is a second row of the toolbar under `example.ts`, no editor
lines yet. Both plain, in the chrome's own type.

### What failed or looked wrong, ranked

1. **Codeblock with a bad `?snapshot=` shows an empty file and says
   nothing** (item 2 neighbour, both browsers, every run). Steps: fresh
   context, open `http://127.0.0.1:5224/?snapshot=http%3A%2F%2F127.0.0.1%3A5223%2Fno-such-snapshot.bin`.
   Result: no progress line ever, an uncaught `CBOR: bad length 28` on the
   page ("Failed to open file" in the console), and `example.ts` drawn
   empty (one empty line), with nothing in the toolbar to say the vault
   failed. Expected: the file opens (the restore skipped) or the toolbar
   says the preparation failed. Case: `accept-pl-codeblock-bad-snapshot`,
   marked `open`. (The demo was not tried with a bad snapshot.)
2. **Stacked carets show one label** (item 1, cosmetic, both browsers):
   carets at one position (everyone at the end of the paragraph they
   typed, or at the heading for those who never clicked) draw their labels
   on top of each other, so only one name reads, and the label covers the
   words of the line above. Not asserted; seen in
   `1-peer3-1400-light-chromium` and `1-peer6-1400-light-chromium`.

### Verdicts

- **Item 1: passes as asked**, neighbours included.
- **Item 2: passes with a neighbour failing** (a bad snapshot URL in
  codeblock: failure 1).

Builder's note checked against this: the layout numbers (443 px at 1400;
472 + 960 at 1000) and the counts (12-14 steps, about 2 s, no line on a
later open) are as seen; the snapshot is now 339 files, not 323. The note
does not cover a snapshot that fails to load.

## doodle (2026-11-04)

Acceptance pass for `wip/doodle` at 0252f6d3. My own dev server on
5225, both browsers, 2 workers, `--acceptance`. Cases are
`accept-dd-*` in `scenarios/accept-doodle.scenario.mjs`. Final run:
11/12 (the one failure is a neighbour, Chromium only). Shots are
under `shots/m4-accept-doodle-*.png`, at 50%.

The item: "A `/doodle` or `/draw` component (a simple collaborative
drawing canvas, where content is synchronized to a file …)". Try:
`/doodle` and `/draw`, draw, undo, reload, the file in the vault (open
it from the title bar), two peers drawing at the same time on a share,
a commenter drawing.

### The item

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| New note, `/doodle`, three strokes (ink, blue, red). Undo by the button under the sheet, a new stroke, then Ctrl+Z. The vault file holds the 2 strokes left. Reload: the same 2 strokes. The SVG opened from the title bar (typed its name, pressed its row): a picture of both strokes. Back to the note: still 2 | pass | pass | `accept-dd-doodle-draw-undo-reload-open` | `undo-chromium`, `reloaded-firefox`, `file-opened-chromium` |
| New note, `/draw` makes the doodle. Shared to edit; the peer joins by pasting the link. Both draw twice. In Chromium both buttons are held at once and released together. In Firefox the strokes go one after the other with no wait between, because Playwright's Firefox has one pointer across pages (the harness's limit). Both sides show the same 4 strokes in the same order, from 2 authors; the host's file holds all 4. The host's Ctrl+Z takes only its own last stroke, on both sides | pass | pass (one after the other) | `accept-dd-draw-two-peers-at-once` | `two-peers-host-chromium`, `two-peers-peer-firefox` |
| Shared to comment; the commenter sees no inks and no Undo. It draws anyway and gets "Drawing needs edit rights: you may comment on this note" under the sheet. Its Ctrl+Z takes nothing. Both sides and the file are unchanged | pass | pass | `accept-dd-commenter-draws` | `commenter-chromium`, `commenter-firefox` |

### Neighbours (three)

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Two doodles in one note: a stroke in the first, a press under it to keep writing, a line, `/draw`. Each doodle gets its own file. Ctrl+Z in the second leaves the first alone. Each file holds 1 stroke, and both come back after a reload | **fails**: the press under the doodle puts the focus in the doodle's file-name field (below) | pass | `accept-dd-n-two-doodles-one-note` | `press-under-chromium`, `two-doodles-firefox` |
| The peer (edit link) opens the doodle's SVG from its own title bar: a picture of the host's 2 strokes | pass | pass | `accept-dd-n-peer-opens-file` | `peer-file-firefox` |
| Dark theme by the title bar's ☾ after drawing: the sheet turns dark (rgb 30,30,30), the ink stroke turns light (rgb 228,228,231), amber is the theme's warning colour | pass | pass | `accept-dd-n-dark-ink` | `dark-firefox` |

### What failed or looked wrong, ranked

1. **Chromium: a press under a doodle that ends the note focuses the
   doodle's file-name field, not the note** (neighbour,
   `accept-dd-n-two-doodles-one-note`). Steps: new note, `# Title`,
   Enter, `/doodle`, draw a stroke. Then click about 30 px below the
   sheet and type `Second one:`. Seen: the text goes into the tab's
   field (`…doodle-gycaf.svgSecond one:draw`), and its dropdown offers
   *Save as* / *Rename to* that name. One Enter would rename or copy
   the drawing's file. In Firefox the same press adds a paragraph after
   the doodle, and typing lands there. The note ends with the fence
   (no paragraph after it). Not checked: whether any code fence that
   ends a note does this too, or only the doodle.
2. **Typing the doodle's file name whole into the title bar and
   pressing Enter creates an empty file instead of opening the
   doodle's file** (the item's "open it from the title bar";
   neighbouring behaviour, title bar). Steps: type
   `dd-sketch-…-doodle-….svg` (the name without `attachments/`) and
   press Enter. The first row is "Create new file", so you get an
   empty `.svg` at the root, shown as the bare text "SVG parse error".
   The real file is the fourth row. Pressing that row works, which is
   what the case does now. A person reading the tab's name would type
   it like this.
3. Minor, cosmetic: the tab's name is cut mid-extension with no
   ellipsis (`attachments/dd-pair-z9ndo-doodle-xd2tn.s`). The generated
   name repeats the note's and the kind's words
   (`attachments/doodle-hy0h5-doodle-7oqee.svg` for `doodle-hy0h5.md`).
   The opened SVG is drawn at a fixed size in the top-left corner with
   no edge for the sheet (`file-opened-chromium`).

The builder's note (m4-doodle.md) matches what I saw: the format, the
commenter's refusal and its wording, the Firefox pointer limit, and
inks that follow the theme.

### Verdicts

- `/doodle` and `/draw`, draw, undo, reload, the file opened from the
  title bar: **passes as asked**. A neighbour fails in Chromium (1); an
  Enter on the typed name creates a file (2).
- Two peers drawing at the same time on a share: **passes as asked**.
  Truly at once in Chromium, one after the other in Firefox (harness).
- A commenter drawing: **passes as asked** (refused with a word).

Time: about 0.6 h.
## comments-2 (2026-11-04)

Branch `wip/comments-2` at `b7506819`, my own dev server on port 5226, 2
workers. Cases: `accept-c2-*` in
`src/typescript/markdown-editor/scenarios/accept-comments-2.scenario.mjs`
(17 cases, both browsers, light and `--dark`, `--acceptance`). Last full
run: 29/34 (light); the dark run had the same failures plus one flake.
Study 01 of `comments-design.html` was opened in light and dark and
compared. Shots: `docs/agent-2026-10-26/shots/m4-accept-comments-2-*.png`
(50%).

### Item 1: redesign the expanded foot row

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Open the demo thread by its tag; no foot row, no control doubled; Reply… at the foot, says whom it answers; post; React by the byline; a nested reply by my reply's Reply; drawn at depth 2 | fails (one assertion: the composer's buttons fall 31 px below the note's frame) | fails (same, 32 px) | `accept-c2-1-reply-react-nested` | `1-open-light-chromium`, `1-composer-clipped-light-firefox`, `1-nested-{light,dark}-chromium` |
| Neighbour: two browsers on one share; peer replies, host answers nested, peer sees it | pass | pass | `accept-c2-1n-shared-reply-nested` | `1-shared-peer-light-firefox` |
| Neighbour: a reaction chip clicked again is taken back | pass | pass (one dark run: the tag click did not open the card, 1 of 6 runs) | `accept-c2-1n-reaction-toggles` | |
| Neighbour: a reply three deep, three indents | pass | pass | `accept-c2-1n-three-deep` | `1-three-deep-light-chromium` |

Seen: close to study 01 (flat messages, a disc, the handle, the time,
"Reply…" with my disc); React/Reply/menu show only on the message
pointed at; the reply-to composer is framed in the accent with "Reply
to @name", distinct in light and dark. Looked wrong: nested bylines
truncate the time ("Nov 4, 11:41 …", "Nov 4, 11…") with room to spare in
the card; at 1400×900 the whole demo page scrolls ~10 px when the card
opens near the frame's foot (the title bar moves up).

### Item 2: no Resolve button

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| Card open: no Resolve/Reopen control, nor any `ezco-mde-comment-action`, with each message pointed at; the menu's Resolve resolves | pass | pass | `accept-c2-2-no-resolve-button` | `2-no-resolve-light-chromium` |
| Neighbour: the panel's cards, pointed at and clicked | pass | pass | `accept-c2-2n-panel-no-resolve` | |
| Neighbour: a resolved card shows no Reopen button; the menu's Reopen works | pass | pass | `accept-c2-2n-resolved-no-reopen-button` | |

### Item 3: no panel head

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| ⌘⇧M: no `ezco-mde-comment-margin-head`, no title; ⌘⇧M again puts it away | pass | pass | `accept-c2-3-panel-no-head` | `3-panel-{light,dark}-chromium` |
| Neighbour: the palette shows and hides it | pass | pass | `accept-c2-3n-palette-toggles` | |
| Neighbour: a note with no comments (`sharing.md`): no head, nothing shown | pass | pass | `accept-c2-3n-empty-note` | |

### Item 4: no sliding panel

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| 800 and 600 wide: a tag, a posted comment, the pointer at the right edge bring no panel; ⌘⇧M puts it beside the note (800) or not at all (600) | pass | pass | `accept-c2-4-narrow-{800,600}` | `4-narrow-800-asked-light-chromium`, `4-narrow-600-asked-light-firefox` |
| Neighbour: panel out, window 1000 → 700 → 1000 → 520 → 1400 | fails | fails | `accept-c2-4n-resize-with-panel` | `4-resize-1400-panel-lost-light-chromium` |
| Neighbour: ⌘⇧M, reload (1400, 800); put away, reload | intermittent (3 of 6 runs fail) | pass (6 of 6) | `accept-c2-4n-reload-keeps-choice` | |

Nothing ever went over the note or slid, in any case or width.

### Item 5: the card in view at full strength

| What was done | Chromium | Firefox | Case | Shots |
|---|---|---|---|---|
| A second comment at the top, ⌘⇧M, the wheel only, down to the demo's comment and back up: the card in view opaque, the other faded, each way | pass | pass | `accept-c2-5-wheel-{1400,1000}` | `5-wheel-1000-scrolled-dark-chromium`, `5-wheel-1400-scrolled-light-firefox` |
| Neighbour: Ctrl+End then Ctrl+Home | pass (once: card 750 px off its words) | fails | `accept-c2-5n-keyboard-scroll` | `5-ctrl-end-blank-light-firefox` |

### What failed or looked wrong, ranked

1. **The panel never comes back after a narrow window** (item 4,
   neighbour; both browsers, every run). `accept-c2-4n-resize-with-panel`:
   demo at 1400, ⌘⇧M, resize to 1000 (panel beside, fine), 700 (no
   panel, as the README says for too little room), back to 1000: no
   panel; 1400: no panel. The README and the builder's note say "the
   panel is back when the window widens". Also, the reading place is
   lost on the way (Comments → Link previews; the builder's open
   `cm2-critic-resize-keeps-place`).
2. **Composer buttons below the note's frame** (item 1 itself; both
   browsers). `accept-c2-1-reply-react-nested`: 1400×900, open the demo's
   thread, click Reply…, type: Cancel and the filled button sit at
   y 786 vs the frame's bottom 755 (Chromium; 798 vs 766 in Firefox);
   the nested composer is clipped the same way. README: "A card never
   runs past the note's frame". ⌘↵ still posts.
3. **⌘⇧M is not always kept over a reload in Chromium** (item 4,
   neighbour; Chromium only, 3 of 6 runs). `accept-c2-4n-reload-keeps-choice`:
   fresh browser, ⌘⇧M, wait for `idle`, reload: no panel within 5 s
   (twice at both 1400 and 800, once the opposite: put away, reloaded,
   back out). Firefox 6/6. Looks like a write that `idle` does not cover
   or that races the reload.
4. **Ctrl+End with the panel out: the card and the note disagree**
   (item 5, neighbour; Firefox 3 of 3 runs with the check, Chromium once).
   `accept-c2-5n-keyboard-scroll`: two comments, ⌘⇧M, click in the note,
   Ctrl+End. Firefox: the note's scroll stands still, the frame shows
   blank with the caret at its top, the commented words are at y −89,
   yet the demo's card stays at y 657 at full strength. Chromium once:
   card at y 1411, its words at 657.
5. Minor: times truncated in nested bylines and in the 188 px panel
   ("Sep 2…", "Se…", "@theo N."); the demo page scrolls ~10 px when a
   card opens near the frame's foot; a tag click once did not open its
   card (Firefox dark, `accept-c2-1n-reaction-toggles`, 1 of 6);
   `selectWord`'s double click once selected nothing (Chromium, a
   harness flake in `accept-c2-5n-keyboard-scroll`'s setup).

### Verdicts

1. Foot row redesign: **fails** on the composer running out of the
   frame (#2); replying, reacting, nested replies and their rendering
   (also across a share) otherwise pass.
2. No Resolve button: **passes as asked**.
3. No panel head: **passes as asked**.
4. No sliding panel: **passes, with a neighbour failing** (#1, #3).
5. Full strength in view: **passes, with a neighbour failing** (#4).

## load (2026-11-05): the original reproduction

The stream's item is the maintainer's report as mission 3 recorded it:
at four scenario workers per engine the typing peer's own note lost
words and 16 scenarios broke. The pass is that run, on the branch after
every landing (85ec4182), the machine otherwise quiet: `pnpm scenarios
--browser both --workers 4`, 27 min wall.

| Run | Result |
|---|---|
| whole suite, 4 workers per engine | 1058/1076 passed, 4 of 16 open cases passing |
| the 18 failures (14 names; the two `accept-pl-codeblock-*` need codeblock's own demo on 5224, not started: harness) rerun alone, one engine at a time | 21 of 24 pass; `acc3-caret-commenter-p2-item1` Chromium (mission 3's known intermittent); `commands-actions` both browsers: the scenario's list of insertions predated `/doodle` (fixed in the scenario, d69c9dc2, 2/2) |

Verdict: passes. No scenario lost a peer's own words at four workers;
what failed under that load passes alone, as at two workers.

## The final pass (2026-11-05, on e1fdb478)

The maintainer's items of every stream, taken again on the tip that ends
the mission (`e1fdb478`; the branch's later `9dac655b` is docs only), by
a pass that has not read the code. Worktree `wip/final-pass`, its own
dev server on 5227 (codeblock's demo on 5228 for B7), 2 workers, both
browsers, real keys, clicks, drags and pastes, two contexts for anything
shared. Cases: `final-m4-*` in
`src/typescript/markdown-editor/scenarios/accept-final-m4.scenario.mjs`
(36 item cases, 14 neighbours: at most one per item, chosen for loss,
leaks and holes). Whole matrix run: **94/100** (`--acceptance`, 3 min 43
s wall); the six failures are four findings, below, each rerun. Shots:
`docs/agent-2026-10-26/shots/m4-final-*.png` (50%).

| Item | What was done | Chromium | Firefox | Case | Shot |
|---|---|---|---|---|---|
| A1 keys at a join | Peer pastes the link, Enter, double-clicks a word in the first frame and types over it | pass | pass | `final-m4-a1-dblclick-at-join` | `a1-replaced-light-chromium` |
| A1 twin press | Host retypes task A into B's text (Shift+Home) while the joiner presses B's box | **fails** 4/4 | **fails** 4/4 | `final-m4-a1-twin-press` | `a1-twin-merged-light-{chromium,firefox}` |
| A1 neighbour | The same double-click as a commenter: one suggestion, the old word kept until accepted | pass 7/8 (once: the last letter apart, 2) | pass 8/9 (same) | `final-m4-n-a1-commenter-dblclick-at-join` | `n-a1-pill-inside-word-light-firefox` |
| A2 two shares | Peer A on sharing.md, test.md to peer B; peer A keeps note and session; "elsewhere in the share" each way; host live again on sharing.md; no words cross either way; host reload reopens both, live, the share's copies | pass | pass | `final-m4-a2-two-shares` | `a2-peer-a-host-elsewhere-light-chromium`, `a2-host-reloaded-light-firefox` |
| A2 neighbour | Peer A a commenter suggesting while the host is on test.md: host gets it back on sharing.md, peer B never | pass | pass | `final-m4-n-a2-commenter-while-away` | |
| A3 blind keys | Commenter: Enter on the link and typing at once: "Joined as a commenter: click into the note to suggest" in the field, nothing in either note; editor: keys in the note once, both sides | pass | pass | `final-m4-a3-blind-keys-{comment,edit}` | `a3-commenter-word-light-firefox` |
| A3 neighbour | The commenter then clicks into the note and types: one suggestion each side | pass | pass | `final-m4-n-a3-commenter-then-clicks` | |
| A4 previews | The fixture target's card; a peer types a URL six keys a time, each piece live on the host: the host asks once, for the final URL | pass | pass | `final-m4-a4-preview-peer-types` | `a4-card-light-chromium` |
| A4 neighbour | A pasted URL: asked once | pass | pass | `final-m4-n-a4-preview-peer-pastes` | |
| B1.1 suggested files | Commenter types ```` ```hello.md ````, + and `test.py`: owner sees one tabbed code window (no card), both names, the caret reported where it is and drawn on its character; accepted: both names on both sides, each tab pressed; both files in the vault | pass | pass | `final-m4-b1-1-hello-and-test` | `b1-1-owner-tabs-light-chromium`, `b1-1-accepted-light-firefox` |
| B1.1 neighbour | A suggested file rejected: nothing in either note, no file | pass | pass | `final-m4-n-b1-1-reject-files` | |
| B1.2 removal | Commenter removes a fence: ✓ and × in its window; × keeps it | pass | pass | `final-m4-b1-2-remove-fence` | `b1-2-removal-pills-light-chromium` |
| B1.2 neighbour | The removal accepted: gone from both notes; the file stays in the vault | pass | pass | `final-m4-n-b1-2-accept-removal` | |
| B1.3 owner's file | Owner, live, types a fence: created, nothing asks | pass | pass | `final-m4-b1-3-owner-new-file` | |
| B1.4 caret in a fence | Owner's caret drawn in the peer's fence; peer's Shift+End selection drawn on the owner over the line; cleared on collapse | pass | pass | `final-m4-b1-4-caret-selection-in-fence` | `b1-4-selection-light-firefox` |
| B1.5 suggested edit | Commenter types in a fence: owner sees it marked with ✓/×; accepted, the file has it | pass | pass | `final-m4-b1-5-suggested-edit-in-fence` | `b1-5-suggested-light-chromium` |
| B1.5 neighbour | A line deleted in the fence, accepted: the file without it | pass | pass | `final-m4-n-b1-5-delete-in-fence` | |
| B2.1 comment on peer | Host comments (⌘⌥M): the peer marks it, its tag opens the thread; the peer's comment back is unread (blue) on the host | pass | pass | `final-m4-b2-1-live-comment-on-peer` | `b2-1-peer-thread-light-firefox` |
| B2.1 neighbour | A reader gets no composer and writes nothing; a comment on an unshared note never reaches it | pass | pass | `final-m4-n-b2-1-reader-and-other-share` | |
| B2.2 study 01 | Tag at the end of the words; the card under the range's last line; Esc closes; ⌥↓/⌥↑ one thread at a time; light and dark | pass (card from the tag, not flush right: below) | pass (same) | `final-m4-b2-2-in-the-line-{light,dark}` | `b2-2-card-dark-chromium`, `b2-2-card-light-firefox` |
| B2.3 social panel | A decision, no demo behaviour: not tried | — | — | — | |
| C2.1 foot row | Card: no foot row, React/Reply once per message; a reply, a reaction, a nested reply under mine, drawn nested | pass | pass | `final-m4-c2-1-3-card-and-panel` | `c2-1-nested-light-chromium` |
| C2.2 no Resolve | No Resolve action on the card | pass | pass | same | |
| C2.3 no panel head | ⌘⇧M: cards, no head | pass | pass | same | `c2-3-panel-light-firefox` |
| C2.4 no sliding panel | 800 wide: a tag, a posted comment, the pointer at the edge open nothing; ⌘⇧M puts it beside the note | pass | pass (1 of 4 runs: the tag's click opened no card, below) | `final-m4-c2-4-narrow-no-slide` | `c2-4-asked-800-light-chromium` |
| C2.4 neighbour | 600 wide: no panel by itself; ⌘⇧M: nothing over the note | pass | pass | `final-m4-n-c2-4-600-wide` | |
| C2.5 opaque in view | Two comments, the panel, the wheel: the card whose words are in view at 1, the other 0.55, swapped when scrolled | pass | pass | `final-m4-c2-5-in-view-opaque` | `c2-5-scrolled-light-firefox` |
| B3.1 selections in prose | Shift+arrows in a paragraph, a drag in a list item, a drag across blocks: the same range drawn on the other side, the caret at its head, tinted; gone when collapsed; both directions | pass | pass | `final-m4-b3-1-selection-prose` | `b3-1-range-light-firefox` |
| B3.1 in fences | Shift+arrows inside a fence (host), a drag through it (peer) | pass | pass | `final-m4-b3-1-selection-fence` | `b3-1-through-fence-light-chromium` |
| B3.2 Footnote | New note, drag a phrase, the selection menu's Footnote: `[^1]` and the definition holding the text, the same in the Live Markdown output; round-trips through the file | pass, but the case fails on its one extra check: **the title bar's "Creating …" row stays open** over the new note | same | `final-m4-b3-2-footnote` | `b3-2-creating-row-stuck-light-chromium`, `b3-2-footnote-light-firefox` |
| B3.2 neighbour | A footnote made live in a list item: the peer's note the same | pass | pass | `final-m4-n-b3-2-footnote-live` | |
| B4 tabs | Ctrl+Alt+N (dropdown open, a name, Enter), the title bar's Ctrl+Enter, a click and Ctrl+Alt+. , to switch, the dirty dot and its going, × and Ctrl+Alt+W | pass | pass | `final-m4-b4-tabs` | `b4-tabs-light-chromium` |
| B4 splits | Ctrl+\ (halves, dropdown open taking typing), Ctrl+Shift+\ in the left pane, a file in each, the handle dragged to 65 %, closed by × and Ctrl+Alt+W back to one pane; eznote's frontend builds (`vite build`, the editor's dist built first) | pass | pass | `final-m4-b4-splits` | `b4-splits-light-chromium`, `b4-resized-light-firefox` |
| B4 neighbour | The same note in two panes, typed in each: both show both, the file holds both | pass | pass | `final-m4-n-b4-same-note-two-panes` | |
| B5.1 typography | On: `--` and `...` replaced, Ctrl+Z, typing on keeps the hyphens/dots; off: nothing replaced | pass | pass | `final-m4-b5-1-typography` | `b5-1-on-light-firefox` |
| B5.2 icons | Selection, block, slash, callout, palette, link popover: no emoji | pass (text glyphs remain, below) | pass (`</>` wraps in the slash menu) | `final-m4-b5-2-icons` | `b5-2-selection-light-chromium`, `b5-2-slash-code-icon-wraps-light-firefox` |
| B5.3 nested list kind | The block button beside a nested item: "Nested list to bullets", parent still numbered | pass | pass | `final-m4-b5-3-nested-list-kind` | `b5-3-menu-light-chromium` |
| B5.4 editor.css | A new vault file, named by `editor.css`: the title takes its colour; the file edited, the note follows | pass | pass | `final-m4-b5-4-editor-css` | `b5-4-css-light-firefox` |
| B5.5 player bar | A YouTube player loaded and pointed at: no bar | pass | pass | `final-m4-b5-5-6-player` | |
| B5.6 popover icon | Spotify card removed, caret in the link: an SVG icon titled for the player on the input's line, no words; it gives the player back | pass | pass | same | `b5-6-popover-light-chromium` |
| B5.7 confirm in dropdown | Delete on a long name: the question and Cancel as rows, focused, the act selected, read whole; Enter deletes | pass | pass | `final-m4-b5-7-delete-asks-in-dropdown` | `b5-7-asked-light-firefox` |
| B5.7 neighbour | Cancel keeps the file | pass | pass | `final-m4-n-b5-7-cancel-keeps` | |
| B5.8 no flash | Outline, file tree, comments panel open; typing and Backspace in a heading: nothing removed in any panel, the outline's elements the same, never empty | pass | pass | `final-m4-b5-8-outline-no-flash` | `b5-8-typed-light-chromium` |
| B6 self-reference | Made by the field's search: read-only window of the note, one level; follows typing; keys in it dropped; saved, reopened twice, the file never grows | pass | pass | `final-m4-b6-search-follow-drop-reopen` | `b6-self-window-light-chromium` |
| B6 pasted, live | Pasted with a body (dropped, the paragraphs kept); shared: the peer's window, its keys dropped, both follow; one self-fence in the host's file | pass | pass | `final-m4-b6-pasted-body-then-live` | `b6-peer-live-light-firefox` |
| B6 neighbour | Rename by the title bar: the fence names the new path; no growth | pass | pass | `final-m4-n-b6-rename` | |
| B7.1 `?peer=3` | 1400: three across; 1000: two and one under, none past the edge; typed in each, once in every editor; carets inside their window on their character | pass | pass | `final-m4-b7-1-peer3` | `b7-1-peer3-1000-light-chromium`, `b7-1-peer3-1400-light-firefox` |
| B7.2 loading state | Fresh browser: "Preparing the vault… n/335" counting up, gone once open; codeblock's own demo with `?snapshot=`: the same | pass | pass | `final-m4-b7-2-first-open-progress` | `b7-2-demo-preparing-light-chromium`, `b7-2-codeblock-preparing-light-firefox` |
| B8 doodle | `/draw` offers Doodle; `/doodle`, two strokes, Ctrl+Z, the vault SVG holds one; reload; the file opened from the title bar as a picture | pass | pass | `final-m4-b8-doodle-draw-undo-reload-file` | `b8-file-light-chromium` |
| B8 two peers | Shared, both draw twice at once (Firefox: back to back, the harness's one pointer): four strokes, same order, two authors, in the file | pass | pass | `final-m4-b8-two-peers-at-once` | `b8-two-peers-light-firefox` |
| B8 commenter | A commenter draws: "Drawing needs edit rights: you may comment on this note", nothing changes anywhere | pass | pass | `final-m4-b8-commenter-draws` | `b8-commenter-refused-light-chromium` |
| B8 neighbour | Two doodles in one note: two files, the first keeps its stroke | pass | pass | `final-m4-n-b8-two-doodles` | |

### What failed or looked wrong, ranked

None of these is a confirmed data loss, leak across a share or security
hole (2 is unconfirmed, below). The neighbours aimed at those (a
commenter's suggestion while the host is away, a reader writing, a comment on an unshared note, two panes on
one note, rejected files, Cancel on Delete, a removal accepted) all
passed in both browsers.

1. **The twin press merges two tasks** (A1, the item itself; both
   browsers, 4 of 4 each, and the stream's own `accept-fn-twin-press`
   fails the same on this tip, though the finish pass saw it pass 4/4).
   Steps: host types `- [ ] Alpha u`, Enter, `Bravo u`; shares (edit);
   puts the caret at the end of task A; the peer pastes the link and
   presses Enter; while the peer's note starts the host presses
   Shift+Home and types `Bravo u`; the peer presses task B's box at its
   first frame. Both sides end with `* [x] u` holding a second paragraph
   `Bravo u`, and an unticked task `Bravo` above it: two paragraphs in
   one task, task A's text torn across two items, the ticked box on the
   merged one. Every word is still there: no loss; the structure is
   wrong. (`finish-twin-concurrent-none` passes: the press is needed.)
   Label: none of the three.
2. **A commenter's last letter drawn apart from its suggestion, on the
   host** (A1's neighbour, the commenter's double-click at the join; 2 of
   17 runs, once in each browser). The host drew `liony4zw`, the
   commenter's caret and name, the ✓/×, then `s` (Firefox), and
   `lion5w0j`, the caret, then `f` with no ✓/× after it (Chromium); the
   new word was then not whole in what the host marks as suggested. The
   commenter's own note was right. Whether that last letter was held as
   part of the suggestion or reached the host's note as its own text is
   not known: those runs did not log the host's Markdown; the eight runs
   since, which log it, all passed (the host's Markdown untouched, one
   suggestion held). Label: none confirmed; if the letter is the note's
   own text it is a commenter writing to the owner's note (a hole), so
   worth a look. Steps: host writes `Before zebraX after.`, shares
   (comment); the peer pastes the link, Enter, double-clicks `zebraX` at
   the first frame and types a word at once.
3. **"Creating <name>…" stays open over a new note** (seen in B3.2's
   case, which fails on that one assertion; logged in B5.4's too). The
   title bar's Create new file (by a click or by Enter) opens the note and focuses it, and the dropdown row
   "Creating fn-….md…" stays drawn over the note's first line while one
   types; a drag there selects the row's text, not the note's (the first
   run of the footnote case failed on exactly that). Both browsers,
   every run. Label: none.
4. **A tag's click opened no card, once** (C2.4, Firefox, 1 of 4 runs of
   the case, and C2.1-3's once in its first runs; the comments-2 pass saw
   the same 1 in 6). The tag stood at the frame's foot after the note's
   late code window drew; likely the click landing as the layout moved.
   Label: none.
5. Looked at, not failing: B2.2's card opens from the tag (320 px, left
   edge at the tag), not flush with the text's right edge as the brief
   reads study 01; the comments stream chose "from the tag, or flush
   right where it would run past" (m4-comments.md, "The card"). B5.2:
   no emoji anywhere, but the menus' icons are still Unicode text glyphs
   (`B I S ⌫ ⇤ ¹`, `• – ☐ ❝ ▸ ✕`, `✎ ▶ ⊞ ∑`, callout `⚠︎ ℹ ✦`), only
   Link, Comment and the popover's are drawn SVG icons; in Firefox the
   slash menu's `</>` for Code block wraps onto two lines.

### Verdicts

- A1: fails (the twin press, 1); the join's double-click passes; its
  commenter neighbour is intermittent (2).
- A2, A3, A4: pass as asked, neighbours too.
- B1.1-B1.5: pass as asked, neighbours too.
- B2.1: passes; B2.2: passes (the card's placement is the stream's
  documented choice); B2.3: a decision, not tried.
- comments-2 1, 2, 3, 5: pass. 4: passes (one intermittent tag click,
  4).
- B3.1: passes; B3.2: passes, with the stuck "Creating" row (3) seen on
  the way.
- B4: passes (tabs, splits, the eznote build), the neighbour too.
- B5.1-B5.8: pass; B5.2 with text glyphs left (looked at, 5).
- B6: passes, the neighbour too.
- B7.1, B7.2: pass.
- B8: passes (draw, undo, reload, file, two peers, a commenter), the
  neighbour too.
