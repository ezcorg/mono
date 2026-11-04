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
